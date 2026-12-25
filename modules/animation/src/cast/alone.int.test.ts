import { HISTORY_ECONOMICS_CHANNEL, type CastQaRecord } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { castIndex } from '../stage/inputs.ts';
import { withoutOwed } from '../stage/owed.ts';
import { answerAgain, isPassing } from '../stage/service-wait.ts';
import { CastLibrary, placeRedrawn } from './service.ts';

/**
 * A prop is asked for as the object alone (KI-848), against a real database: a description that puts it somewhere ("a
 * GPS unit on the seat") is painted without the place; an approved prop drawn from such a description is drawn again
 * once as the object alone, counted in the estimate until it is; one whose redraw fails its QA keeps the approved
 * drawing and is not tried again. A scripted vision model and a priced image provider that paints MOCK pictures.
 *
 * And what a service that does not answer costs the library (KI-969): a check is asked for again on its own, a picture
 * whose check gave no answer is checked the next time and not painted again, and a picture that could not be painted
 * at once is painted later with what the tries before it taught. Nothing here waits.
 */

const db = useTestDatabase();
const GPS = { key: 'gps-unit-on-the-seat', name: 'GPS unit on the seat, no brand logo', description: 'a single GPS unit on the seat, no brand logo' };
const TIES = { key: 'zip-ties-on-the-seat', name: 'bundle of zip ties on the seat', description: 'a single bundle of zip ties on the seat' };
const CAKE = { key: 'cake-on-a-plate', name: 'cake on a plate', description: 'a birthday cake on a plate' };

/** Answers the asset QA with a verdict (passing unless told otherwise). */
class Vision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  verdict: Record<string, unknown> = {};
  /** The checks' failures, in turn, before they answer; and each check's words as asked. */
  faults: ProviderError[] = [];
  asked: string[] = [];
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.asked.push(String(req.messages[0]?.content ?? ''));
    const fault = this.faults.shift();
    if (fault) throw fault;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...this.verdict }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 6000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

/** A priced, non-MOCK image provider (model "the-model") that paints MOCK pictures, recording each request. */
function providers(ai: AIProvider) {
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
  Object.assign(image, { info: { ...base.image.info, name: 'priced-image', mock: false }, defaults: { ...base.image.defaults, model: 'the-model' }, estimateCostUsd: () => ({ usd: 0.01, source: 'the test price' }) });
  image.generate = (req) => {
    requests.push(req);
    return base.image.generate(req);
  };
  const set: ProviderSet = { ...base, storage: new MockStorageProvider(), ai, image };
  return { set, requests };
}

describe('a prop asked for as the object alone (KI-848)', () => {
  it('paints the object without the place its description puts it in, and draws a prop drawn with one again, once', async () => {
    await seedAnimationLibrary(db);
    const he = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const ai = new Vision();
    const { set, requests } = providers(ai);
    const lib = await CastLibrary.forChannel({ db, providers: set, guide: he, budget: async () => true }, HISTORY_ECONOMICS_CHANNEL.slug);

    // A new prop: asked for as the object alone, and stored so; what holds it as part of it stays.
    const gps = await lib.ensureProp(GPS);
    expect(gps.created).toBe(true);
    expect(requests.at(-1)!.prompt).toContain('The object: a single GPS unit, no brand logo. Just the object');
    expect(gps.item.description).toBe('a single GPS unit, no brand logo');
    const cake = await lib.ensureProp(CAKE);
    expect(requests.at(-1)!.prompt).toContain('The object: a birthday cake on a plate.');
    expect(cake.item.description).toBe(CAKE.description);
    const ties = await lib.ensureProp(TIES);
    expect([gps, cake, ties].map((x) => x.item.status)).toEqual(['APPROVED', 'APPROVED', 'APPROVED']);
    const index = await castIndex(db, he.channelId);
    expect((await withoutOwed(db, lib, he.channelId, index)).owed).toBe(0);

    // Props drawn before (stored with the descriptions that put them on the seat): owed a redraw, counted as new props.
    await db.castProp.update({ where: { id: gps.item.id }, data: { description: GPS.description } });
    await db.castProp.update({ where: { id: ties.item.id }, data: { description: TIES.description } });
    const owed = await withoutOwed(db, lib, he.channelId, index);
    expect(owed.owed).toBe(2);
    expect(owed.cast.props.map((p) => p.key)).not.toContain(GPS.key);
    expect(owed.cast.props.map((p) => p.key)).toContain(CAKE.key);

    // Drawn again as the object alone, told so; then owed nothing.
    const asked = requests.length;
    const again = await lib.ensureProp(GPS);
    expect(again.created).toBe(true);
    expect(requests.length).toBe(asked + 1);
    expect(requests.at(-1)!.prompt).toContain('The object: a single GPS unit, no brand logo.');
    expect(requests.at(-1)!.prompt).toContain('Fix: draw the object alone, with nothing under, behind or around it');
    expect(again.item.description).toBe('a single GPS unit, no brand logo');
    expect((await lib.ensureProp(GPS)).created).toBe(false);

    // A redraw that fails its QA keeps the approved drawing, marked as tried: never tried again.
    ai.verdict = { singleFigure: false };
    const failed = await lib.ensureProp(TIES);
    expect(failed.created).toBe(false);
    expect(failed.item.spriteAssetId).toBe(ties.item.spriteAssetId);
    expect(failed.item.status).toBe('APPROVED');
    expect(placeRedrawn(failed.item.qa)).toBe(true);
    const tried = requests.length;
    ai.verdict = {};
    expect((await lib.ensureProp(TIES)).created).toBe(false);
    expect(requests.length).toBe(tried);
    expect((await withoutOwed(db, lib, he.channelId, index)).owed).toBe(0);
  });
});

describe('a service that does not answer costs no picture (KI-969)', () => {
  const busy = (provider: string) => new ProviderError(provider, 'HTTP 503: overloaded (test)', true, { status: 503 });
  const mismatch = () => new ProviderError('fake-vision', 'animation.cast-qa: output did not match CastQaVision', true);
  const KETTLE = { key: 'copper-kettle', name: 'copper kettle', description: 'a copper kettle with a black handle' };
  const YARD = { key: 'brick-yard', name: 'Brick yard', description: 'an empty brick yard with a green gate' };
  const attemptsOf = (qa: unknown) => (qa as CastQaRecord).attempts;

  /**
   * The provider above with its MOCK pictures passed off as painted ones (a run that paints for real keeps no MOCK
   * placeholder); `faults`: its failures by request number (from 0), each instead of a picture.
   */
  function painter(ai: AIProvider, faults: Record<number, ProviderError> = {}) {
    const { set, requests } = providers(ai);
    const paint = set.image.generate;
    set.image.generate = async (req) => {
      const made = await paint(req);
      const fault = faults[requests.length - 1];
      if (fault) throw fault;
      return { ...made, meta: { ...made.meta, mock: false } };
    };
    return { set, requests };
  }

  /** History & Economics' library over these services; `outlast` as a render gives it, its waits left out. */
  async function lib(o: {
    ai: Vision;
    set: ProviderSet;
    outlast?: boolean;
    budget?: (slot: 'image' | 'ai') => boolean;
  }): Promise<CastLibrary> {
    await seedAnimationLibrary(db);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const again = async <T>(call: () => Promise<T>): Promise<T> => {
      for (;;) {
        try {
          return await call();
        } catch (err) {
          if (!isPassing(err)) throw err;
        }
      }
    };
    const budget = async (slot: 'image' | 'ai') => o.budget?.(slot) ?? true;
    const deps = { db, providers: o.set, guide, budget, ...(o.outlast ? { outlast: again } : {}) };
    return CastLibrary.forChannel(deps, HISTORY_ECONOMICS_CHANNEL.slug);
  }

  it('a check with no usable answer twice is asked for again, told why: the picture is painted once', async () => {
    const ai = new Vision();
    const { set, requests } = painter(ai);
    ai.faults = [mismatch(), mismatch()];
    const made = await (await lib({ ai, set })).ensureProp(KETTLE);
    expect(made).toMatchObject({ created: true, item: { status: 'APPROVED' } });
    expect(made.noAnswer).toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(ai.asked).toHaveLength(3);
    expect(ai.asked[0]).not.toContain('YOUR PREVIOUS ANSWER WAS REJECTED');
    expect(ai.asked[1]).toBe(`${ai.asked[0]}\n\n${answerAgain(mismatch().message)}`);

    // The service itself not answering is waited for, however often, where the caller waits (a render).
    ai.faults = [busy('fake-vision'), busy('fake-vision'), busy('fake-vision'), busy('fake-vision')];
    const waited = await (await lib({ ai, set, outlast: true })).ensureProp(CAKE);
    expect(waited.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(2);
  });

  it('a picture whose check gave no answer is kept, checked the next time and never painted again for it', async () => {
    const ai = new Vision();
    const { set, requests } = painter(ai);
    const down = busy('fake-vision');
    const kettle = () => db.castProp.findFirstOrThrow({ where: { key: KETTLE.key } });
    const yard = () => db.castSet.findFirstOrThrow({ where: { key: YARD.key } });
    for (const [what, ensure, find] of [
      ['prop', (l: CastLibrary) => l.ensureProp(KETTLE), kettle],
      ['set', (l: CastLibrary) => l.ensureSet(YARD), yard],
    ] as const) {
      const painted = requests.length;
      ai.faults = [down];
      const first = await ensure(await lib({ ai, set }));
      // Unchecked, never rejected: nobody found anything wrong with it.
      expect(first, what).toMatchObject({ created: true, noAnswer: down, item: { status: 'DRAFT' } });
      expect(requests).toHaveLength(painted + 1);
      const drawn = await find();

      // Still no answer, then no room for the check under the ceiling: it stays as it is, and nothing is painted.
      ai.faults = [down];
      const still = await ensure(await lib({ ai, set }));
      expect(still, what).toMatchObject({ created: false, noAnswer: down, item: { status: 'DRAFT' } });
      const asked = ai.asked.length;
      const broke = await ensure(await lib({ ai, set, budget: () => false }));
      expect(broke).toMatchObject({ created: false, item: { status: 'DRAFT' } });
      expect(broke.noAnswer).toBeUndefined();
      expect(ai.asked).toHaveLength(asked);

      // The service answers: the picture is approved as it is, at the cost of its check alone.
      const checked = await ensure(await lib({ ai, set }));
      expect(checked).toMatchObject({ created: false, item: { status: 'APPROVED', id: drawn.id, seed: drawn.seed } });
      expect(checked.qa).toMatchObject({ status: 'APPROVED', attempts: [{ passed: true, reasons: [] }] });
      expect(attemptsOf((await find()).qa)[0]!.vision).not.toBeNull();
      expect((await find()).originalAssetId).toBe(drawn.originalAssetId);
      expect(requests).toHaveLength(painted + 1);
      expect((await ensure(await lib({ ai, set }))).created).toBe(false);
      expect(ai.asked).toHaveLength(asked + 1);
    }

    // A MOCK placeholder an earlier run left unchecked is no picture to keep: painted, as ever.
    const mock = providers(ai);
    ai.faults = [down];
    expect((await (await lib({ ai, set: mock.set })).ensureProp(CAKE)).item.status).toBe('DRAFT');
    const real = await (await lib({ ai, set })).ensureProp(CAKE);
    expect(real).toMatchObject({ created: true, item: { status: 'APPROVED' } });
  });

  it('one that fails the check it was owed goes on from there; asked for in other words it is drawn anew', async () => {
    const ai = new Vision();
    const { set, requests } = painter(ai);
    ai.faults = [busy('fake-vision')];
    await (await lib({ ai, set })).ensureProp(KETTLE);
    ai.verdict = { noText: false };
    const failed = await (await lib({ ai, set })).ensureProp(KETTLE);
    // The picture it had was the first of its round of three; the two after it are painted, and no fourth.
    expect(failed).toMatchObject({ created: true, item: { status: 'REJECTED' } });
    expect(attemptsOf(failed.item.qa)).toHaveLength(3);
    expect(requests).toHaveLength(3);
    expect(requests[1]!.prompt).toContain('The previous attempt was rejected because: ');
    expect(new Set(requests.map((r) => r.seed)).size).toBe(3);

    ai.verdict = {};
    ai.faults = [busy('fake-vision')];
    await (await lib({ ai, set })).ensureProp(CAKE);
    const before = requests.length;
    const pink = { ...CAKE, description: 'a tall pink cake with one candle' };
    const other = await (await lib({ ai, set })).ensureProp(pink);
    expect(other).toMatchObject({ created: true, item: { status: 'APPROVED' } });
    expect(requests).toHaveLength(before + 1);
    expect(requests.at(-1)!.prompt).not.toContain('The previous attempt');
  });

  it('a picture the service fails to paint is asked for again, the tries before it kept, none paid twice', async () => {
    const ai = new Vision();
    // The first picture fails its check; the second is asked for three times, the service answering only the third.
    const { set, requests } = painter(ai, { 1: busy('priced-image'), 2: busy('priced-image') });
    const verdicts = [{ noText: false }, {}];
    const answer = ai.generateObject.bind(ai);
    ai.generateObject = async (req) => {
      ai.verdict = verdicts.shift()!;
      return answer(req);
    };
    const asked: string[] = [];
    const budget = (slot: 'image' | 'ai') => {
      asked.push(slot);
      return true;
    };
    const made = await (await lib({ ai, set, outlast: true, budget })).ensureProp(KETTLE);
    expect(made.item.status).toBe('APPROVED');
    expect(attemptsOf(made.item.qa).map((a) => a.passed)).toEqual([false, true]);
    expect(requests).toHaveLength(4);
    // The same picture each time, still told what the first was rejected for; the ceiling asked before each request.
    expect(new Set(requests.slice(1).map((r) => `${r.seed} ${r.prompt}`)).size).toBe(1);
    expect(requests[1]!.prompt).toContain('The previous attempt was rejected because: ');
    expect(asked).toEqual(['image', 'ai', 'image', 'image', 'image', 'ai']);
  });

  it('a new picture whose check gave no answer never takes an approved one’s place; nothing is marked', async () => {
    const ai = new Vision();
    const { set } = painter(ai);
    const had = await (await lib({ ai, set })).ensureProp(KETTLE);
    ai.faults = [busy('fake-vision')];
    const redrawn = await (await lib({ ai, set })).ensureProp(KETTLE, { force: true, notes: ['make it rounder'] });
    const { spriteAssetId } = had.item;
    expect(redrawn).toMatchObject({ created: false, item: { status: 'APPROVED', spriteAssetId } });
    expect(redrawn.noAnswer).toBeInstanceOf(ProviderError);
    expect((await db.castProp.findUniqueOrThrow({ where: { id: had.item.id } })).qa).toEqual(had.item.qa);
  });
});
