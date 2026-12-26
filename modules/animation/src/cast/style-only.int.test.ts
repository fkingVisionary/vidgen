import { readFile } from 'node:fs/promises';
import { SAY_WHAT_CHANNEL } from '@docengine/channel';
import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { CARTOON_ANCHOR_FILES } from '../channel/anchor-files.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { styleSwatch } from './anchors.ts';
import { askRedraw, askedOf, triedOf } from './asked.ts';
import { NEAR_VIEW, SAME_PLACE_AGAIN, TURNED_RIGHT } from './prompts.ts';
import { WRONG_THING_REASON } from './qa.ts';
import { CastLibrary, CastRejectedError } from './service.ts';

/**
 * The anchor gives style, not content, in the cast library (MOCK images and
 * storage, a scripted vision model, the seeded channels). Say What? and
 * History & Economics share the cartoon look's anchor drawings (a Dutch
 * merchant, a tavern): for Say What? they are style only.
 */

const db = useTestDatabase();
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };
const CHAPEL = { key: 'chapel', name: 'Chapel', description: 'a small stone chapel with a vaulted ceiling and a carved wooden altar' };

/** A scripted verdict: as it is, an error to throw, or read off what the check is told. */
type Verdict = Record<string, unknown> | ProviderError | ((user: string) => Record<string, unknown>);

/** Answers the asset QA from a queue of verdicts (the last repeats; an error is thrown), recording what it was asked. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  seen: { system: string; user: string; labels: string[]; bytes: number[] }[] = [];
  constructor(public verdicts: Verdict[]) {}
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const images = req.messages[0]?.images ?? [];
    this.seen.push({ system: req.system ?? '', user: String(req.messages[0]?.content ?? ''), labels: images.map((i) => i.label ?? ''), bytes: images.map((i) => (i.data as Uint8Array).byteLength) });
    const script = this.verdicts.length > 1 ? this.verdicts.shift()! : this.verdicts[0]!;
    const v = typeof script === 'function' ? script(String(req.messages[0]?.content ?? '')) : script;
    if (v instanceof ProviderError) throw v;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, matchesProportions: null, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...v }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 5000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

function providers(ai: AIProvider): { set: ProviderSet; requests: ImageRequest[] } {
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
  image.generate = (req) => {
    requests.push(req);
    return base.image.generate(req);
  };
  return { set: { ...base, storage: new MockStorageProvider(), ai, image }, requests };
}

const sameBytes = (a: unknown, b: Uint8Array) => Buffer.from(a as Uint8Array).equals(Buffer.from(b));

describe('the anchor gives style, not content', () => {
  it("Say What?: a set is asked for as its own place with a style swatch of the anchor, and one that repeats the anchor's place is rejected and painted again, told so", async () => {
    const ai = new ScriptedVision([{ resemblesPresenter: false, rightPlace: false, issues: ['it is the tavern of the reference with an altar in it'] }, { resemblesPresenter: false, rightPlace: true }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    const anchor = new Uint8Array(await readFile(CARTOON_ANCHOR_FILES.set));

    const made = await cast.ensureSet(CHAPEL);
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.attempts.map((a) => a.passed)).toEqual([false, true]);
    expect(made.qa!.attempts[0]!.reasons).toEqual(["shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described", 'it is the tavern of the reference with an altar in it']);
    expect(requests).toHaveLength(2);
    // The place first, what the reference is for, and never "exactly the same" picture.
    expect(requests[0]!.prompt.startsWith('background scene of ONE place: a small stone chapel with a vaulted ceiling and a carved wooden altar. Draw this place and only this place')).toBe(true);
    expect(requests[0]!.prompt).toContain('The reference image is a DIFFERENT place, given ONLY for its drawing style');
    expect(requests[0]!.prompt).not.toContain('exactly the same');
    // The repaint is told what the picture is to be, never the other place it showed, nor the check's remark (KI-980).
    expect(requests[1]!.prompt).toBe(`${requests[0]!.prompt}. This time: draw the place described and no other, with its own architecture, furniture and layout`);
    // The reference is one picture: the anchor's central square, never the whole anchor.
    const swatch = await styleSwatch(anchor);
    for (const r of requests) {
      expect(r.referenceImages).toHaveLength(1);
      expect(sameBytes(r.referenceImages![0], swatch)).toBe(true);
      expect(sameBytes(r.referenceImages![0], anchor)).toBe(false);
    }
    // The QA is asked the right-place check and sees the anchor next to the candidate.
    expect(ai.seen[0]!.system).toContain('- rightPlace (SETS ONLY, else null)');
    expect(ai.seen[0]!.labels).toEqual(['STYLE ANCHOR', 'CANDIDATE']);

    // A character is told the reference is another person; a prop that nothing in the reference is to be drawn.
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: null }];
    await cast.ensureCharacter({ key: 'physician', name: 'The physician', description: 'an elderly town physician', role: 'physician', basis: 'GENERIC', costume: "a long black scholar's gown and a flat black cap", features: 'a long grey beard and round spectacles' });
    expect(requests[2]!.prompt).toContain('this is a different person, so copy nothing of its face, hair, hat, clothes or colours');
    expect(sameBytes(requests[2]!.referenceImages![0], new Uint8Array(await readFile(CARTOON_ANCHOR_FILES.character)))).toBe(true);
    await cast.ensureProp({ key: 'red-shoes', name: 'Red shoes', description: 'a pair of small red shoes' });
    expect(requests[3]!.prompt).toContain('given only for its drawing style: draw nothing that is in it');
  });

  it('Say What? (never blank): a set an earlier run left rejected is painted again, told why, in one more bounded round; ensureSet still refuses it', async () => {
    const WHY = 'the walls are house fronts from the reference street';
    const WRONG = "shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described";
    const ai = new ScriptedVision([{ resemblesPresenter: false, rightPlace: false, issues: [WHY] }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    const TOLD = 'draw the place described and no other, with its own architecture, furniture and layout';
    const STUDY = { key: 'study', name: 'Study', description: "a physician's study with a desk and shelves of jars" };
    // Run 1: three attempts, the second and third told what the one before was rejected for.
    const first = await cast.ensureSetAgain(STUDY);
    expect(first.item.status).toBe('REJECTED');
    expect(first.qa!.attempts).toHaveLength(3);
    expect(requests).toHaveLength(3);
    expect(requests[0]!.prompt).not.toContain('rejected because');
    for (const r of requests.slice(1)) expect(r.prompt).toBe(`${requests[0]!.prompt}. This time: ${TOLD}`);
    // ensureSet (what every other caller uses) still does not paint it again under the same guide.
    await expect(cast.ensureSet(STUDY)).rejects.toMatchObject({ name: 'CastRejectedError', reasons: [WRONG, WHY] });
    expect(requests).toHaveLength(3);
    // Run 2: one more bounded round, its first attempt told the stored reasons; still rejected, it stays REJECTED with its record.
    // The library as a render asked for after the rejection has it (NS-3): its round more is for people, poses and things.
    // A place is not painted again in the same words, told nothing: ensureSet refuses it, and this round is told why.
    const later = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518', rejectedBefore: new Date(Date.now() + 60_000) }, SAY_WHAT_CHANNEL.slug);
    await expect(later.ensureSet(STUDY)).rejects.toBeInstanceOf(CastRejectedError);
    expect(requests).toHaveLength(3);
    const second = await later.ensureSetAgain(STUDY);
    expect(second.item).toMatchObject({ id: first.item.id, status: 'REJECTED' });
    expect(requests).toHaveLength(6);
    expect(requests[3]!.prompt).toBe(`${requests[0]!.prompt}. Fix: ${TOLD}`);
    expect(second.qa!.reviewNotes).toEqual([TOLD]);
    // Run 3: the QA passes the second attempt: APPROVED, the same row, and nothing is painted after that.
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: false, issues: ['still a street'] }, { resemblesPresenter: false, rightPlace: true }];
    const third = await cast.ensureSetAgain(STUDY);
    expect(third.item).toMatchObject({ id: first.item.id, status: 'APPROVED' });
    expect(requests).toHaveLength(8);
    expect((await cast.ensureSetAgain(STUDY)).created).toBe(false);
    expect(requests).toHaveLength(8);
  });

  it('Say What?: a set whose right-place check got no answer is unchecked (DRAFT), never used as passed; the next run paints and checks it again', async () => {
    const ai = new ScriptedVision([{ resemblesPresenter: false, rightPlace: null }]);
    const { set, requests } = providers(ai);
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Strasbourg, 1518' }, SAY_WHAT_CHANNEL.slug);
    // Everything else about the picture is fine, but the QA did not say it shows the chapel: one picture, not approved.
    const made = await cast.ensureSet(CHAPEL);
    expect(made.item.status).toBe('DRAFT');
    expect(made.qa).toMatchObject({ status: 'UNCHECKED', attempts: [{ passed: true, reasons: [], vision: { rightPlace: null } }] });
    expect(requests).toHaveLength(1);
    // A sprite is not asked the question: null is its answer, and it passes.
    const prop = await cast.ensureProp({ key: 'red-shoes', name: 'Red shoes', description: 'a pair of small red shoes' });
    expect(prop.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(2);
    // The next run does not reuse the unchecked set: it is painted again, and passes once the QA answers true.
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: true }];
    const again = await cast.ensureSetAgain(CHAPEL);
    expect(again.item).toMatchObject({ id: made.item.id, status: 'APPROVED' });
    expect(requests).toHaveLength(3);
  });

  it('History & Economics: the same anchors, asked and checked exactly as before (the whole set anchor, its frozen wording, no right-place check)', async () => {
    const ai = new ScriptedVision([{}]);
    const { set, requests } = providers(ai);
    await seedAnimationLibrary(db, set.storage);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Haarlem, 1637' }, HISTORY_ECONOMICS_CHANNEL.slug);
    const made = await cast.ensureSet(CHAPEL);
    expect(made.item.status).toBe('APPROVED');
    expect(requests[0]!.prompt).toBe(
      'in exactly the same cartoon drawing style as the reference image: simple 2D cartoon, giant round heads, stick-thin arms and legs, dot eyes, flat colours, no shading, wobbly black outline, comedic history web animation, background scene: a small stone chapel with a vaulted ceiling and a carved wooden altar, simple flat background, wide shot, flat even lighting, empty stage for cartoon characters, no characters, no people, no text',
    );
    expect(sameBytes(requests[0]!.referenceImages![0], new Uint8Array(await readFile(CARTOON_ANCHOR_FILES.set)))).toBe(true);
    expect(ai.seen[0]!.system).not.toContain('rightPlace');
  });
});

// A drawing whose key carries a story's tag is a new story's; any other is one made before the tags (KEYGUARD-1).
describe("Say What?: a new story's drawings are asked for in better words, and none is bought twice for it (KI-980)", () => {
  const TAG = 'sab12cd';
  const JETRANGER = { key: `jetranger-${TAG}`, name: 'The abandoned Bell 206 JetRanger', description: 'white with a blue stripe, on the ground' };
  const OTHER = { resemblesPresenter: false, rightPlace: null, rightThing: false, issues: ['it is a white car'] };
  const FINE = { resemblesPresenter: false, rightPlace: null, sameCharacter: true, matchesProportions: true };
  const CLERK = { name: 'Clerk', description: 'a bank clerk, a man in his forties, late at night', role: 'clerk', basis: 'GENERIC' as const, costume: 'a dark navy suit', features: 'short dark hair' };

  /**
   * Say What?'s library with a priced image provider. `painted`: its MOCK pictures passed off as painted ones (a run that
   * paints for real keeps no MOCK placeholder, and checks only its own pictures again).
   */
  const library = async (verdicts: Verdict[], painted = false) => {
    const ai = new ScriptedVision(verdicts);
    const { set, requests } = providers(ai);
    Object.assign(set.image, { info: { ...set.image.info, name: 'priced-image', mock: false }, estimateCostUsd: () => ({ usd: 0.01, source: 'the test price' }) });
    if (painted) {
      Object.assign(set.image, { defaults: { ...set.image.defaults, model: 'the-model' } });
      const paint = set.image.generate;
      set.image.generate = async (req) => {
        const made = await paint(req);
        return { ...made, meta: { ...made.meta, mock: false } };
      };
    }
    const seeded = await seedSayWhat(db, set.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const cast = await CastLibrary.forChannel({ db, providers: set, period: 'Stockholm, 2009' }, SAY_WHAT_CHANNEL.slug);
    return { ai, requests, cast };
  };

  it('a prop that comes out as another thing is drawn again once, told what it is; a second one is kept, marked, and never bought again', async () => {
    const { ai, requests, cast } = await library([OTHER]);
    const made = await cast.ensureProp(JETRANGER);
    // Painted from what it is, and checked against the same words; kept in the library as it was asked for.
    expect(requests[0]!.prompt).toContain('The object: a helicopter: white with a blue stripe. Just the object');
    expect(ai.seen[0]!.user).toContain('ITEM: a prop — a helicopter: white with a blue stripe\n');
    expect(made.item).toMatchObject({ status: 'APPROVED', description: 'white with a blue stripe' });
    // One more try, not two: told what the thing is, never what it wrongly was, nor the check's remark.
    expect(requests).toHaveLength(2);
    expect(requests[1]!.prompt).toBe(`${requests[0]!.prompt}. This time: the one thing in the picture is a helicopter`);
    expect(made.qa).toMatchObject({ status: 'APPROVED', wrongThing: true });
    expect(made.qa!.attempts.map((a) => [a.passed, a.reasons])).toEqual([
      [false, [WRONG_THING_REASON, 'it is a white car']],
      [true, []],
    ]);
    // The second picture is the one kept.
    expect(made.item.seed).toBe(requests[1]!.seed);
    expect((await cast.ensureProp(JETRANGER)).created).toBe(false);
    expect(requests).toHaveLength(2);
  });

  it('described by its looks first, it is named by its noun in the retry', async () => {
    const { requests, cast } = await library([OTHER, FINE]);
    const safe = { key: `safe-${TAG}`, name: 'The safe', description: 'heavy, old steel safe with a dial' };
    expect((await cast.ensureProp(safe)).item.status).toBe('APPROVED');
    expect(requests[1]!.prompt).toBe(`${requests[0]!.prompt}. This time: the one thing in the picture is the safe`);
  });

  it('one whose next picture is the right thing has no mark; one nothing better came of keeps the picture whose only fault it was', async () => {
    const { ai, requests, cast } = await library([OTHER, FINE]);
    const right = await cast.ensureProp(JETRANGER);
    expect(right.item.status).toBe('APPROVED');
    expect(right.qa).not.toHaveProperty('wrongThing');
    expect(requests).toHaveLength(2);

    ai.verdicts = [{ ...FINE, noText: false }, OTHER, { ...FINE, noText: false }];
    const kept = await cast.ensureProp({ ...JETRANGER, key: `helicopter-2-${TAG}` });
    expect(requests).toHaveLength(5);
    expect(kept.item).toMatchObject({ status: 'APPROVED', seed: requests[3]!.seed });
    expect(kept.qa).toMatchObject({ wrongThing: true });
    // Its attempt is the record's last, as the picture kept always is; the text the others had is told.
    expect(kept.qa!.attempts.map((a) => a.seed)).toEqual([requests[2]!.seed, requests[4]!.seed, requests[3]!.seed]);
    expect(kept.qa!.attempts.map((a) => a.passed)).toEqual([false, false, true]);
    expect(requests[3]!.prompt).toContain('. This time: draw every surface of it plain and blank');
  });

  it('it never takes the place of an approved drawing, and one whose check was owed goes on the same way', async () => {
    const { ai, requests, cast } = await library([FINE], true);
    const first = await cast.ensureProp(JETRANGER);
    ai.verdicts = [OTHER];
    const redrawn = await cast.ensureProp(JETRANGER, { force: true, notes: ['draw it larger'] });
    expect(redrawn).toMatchObject({ created: false, item: { id: first.item.id, status: 'APPROVED', seed: first.item.seed } });
    expect(redrawn.item.qa).not.toHaveProperty('wrongThing');

    // The check of the first picture gave no answer: made the next time, on the picture there is.
    const down = new ProviderError('fake-vision', 'HTTP 503: busy', true, { status: 503 });
    const later = { ...JETRANGER, key: `helicopter-3-${TAG}` };
    ai.verdicts = [down];
    expect((await cast.ensureProp(later)).item.status).toBe('DRAFT');
    const painted = requests.length;
    ai.verdicts = [OTHER];
    const kept = await cast.ensureProp(later);
    expect(requests).toHaveLength(painted + 1);
    expect(kept).toMatchObject({ item: { status: 'APPROVED', seed: requests.at(-1)!.seed }, qa: { wrongThing: true } });

    // The last picture of its round, owed its check: kept as it is, marked, with nothing more painted.
    const last = { ...JETRANGER, key: `helicopter-4-${TAG}` };
    ai.verdicts = [OTHER, down];
    expect((await cast.ensureProp(last)).item.status).toBe('DRAFT');
    const all = requests.length;
    ai.verdicts = [OTHER];
    expect(await cast.ensureProp(last)).toMatchObject({ created: false, item: { status: 'APPROVED' }, qa: { wrongThing: true, attempts: [{ passed: false }, { passed: true, reasons: [] }] } });
    expect(requests).toHaveLength(all);
  });

  // The owner's request was paid for (two pictures, two checks) and thrown away, and the next one again.
  const TOLD_SO = '%s: its owner asks for another thing: the check is told so, and the drawing gives way to it';
  it.each([`crowbar-${TAG}`, 'crowbar'])(TOLD_SO, async (key) => {
    const { ai, requests, cast } = await library([FINE]);
    const crowbar = { key, name: 'The crowbar', description: 'a long black steel crowbar' };
    const first = await cast.ensureProp(crowbar);
    expect(first.item.status).toBe('APPROVED');
    const note = 'it should be a sledgehammer, not a crowbar';
    const ask = () => askRedraw(db, SAY_WHAT_CHANNEL.slug, { kind: 'prop', id: first.item.id, note }, 'the owner');
    const again = () => cast.ensureProp(crowbar, { force: true, notes: [] });

    // The painter draws the sledgehammer; a check that goes by what it is told takes it for the thing asked for.
    await ask();
    ai.verdicts = [(user) => ({ ...FINE, rightThing: user.includes('sledgehammer') })];
    const made = await again();
    expect(made.created).toBe(true);
    expect(made.item).toMatchObject({ id: first.item.id, status: 'APPROVED', seed: requests[1]!.seed });
    expect(requests).toHaveLength(2);
    expect(requests[1]!.prompt).toBe(`${requests[0]!.prompt}. Fix: ${note}`);
    expect(ai.seen[1]!.user).toContain(`Its owner had it drawn again and said: "${note}".`);
    expect(ai.seen[0]!.user).not.toContain('Its owner');
    expect(made.item.qa).not.toHaveProperty('wrongThing');
    expect(askedOf(made.item.qa)).toBeNull();
    expect(triedOf(made.item.qa)).toMatchObject({ note, drawn: true });

    // One that will not have it: drawn once more, never told to be the crowbar, and the last one kept, marked.
    await ask();
    ai.verdicts = [OTHER];
    const kept = await again();
    expect(requests).toHaveLength(4);
    expect(requests[2]!.prompt).toBe(requests[1]!.prompt);
    expect(requests[3]!.prompt).toBe(
      `${requests[2]!.prompt}. This time: draw the one thing described, changed as the fix says`,
    );
    expect(kept).toMatchObject({ created: true, qa: { wrongThing: true } });
    expect(kept.item).toMatchObject({ status: 'APPROVED', seed: requests[3]!.seed });
    expect(triedOf(kept.item.qa)).toMatchObject({ note, drawn: true });
  });

  it('a place its owner asks to be another is that place to its check, and no retry takes it back', async () => {
    const { ai, requests, cast } = await library([{ resemblesPresenter: false, rightPlace: true }]);
    const square = { key: `square-${TAG}`, name: 'The square', description: 'a town square with a stone fountain' };
    const { item } = await cast.ensureSet(square);
    const note = 'it should be a harbour with fishing boats';
    const ask = () => askRedraw(db, SAY_WHAT_CHANNEL.slug, { kind: 'set', id: item.id, note }, 'the owner');

    // The painter draws the harbour; a check that goes by what it is told takes it for the place asked for.
    await ask();
    ai.verdicts = [(user) => ({ resemblesPresenter: false, rightPlace: user.includes('harbour') })];
    const made = await cast.ensureSet(square, { force: true, notes: [] });
    expect(made).toMatchObject({ created: true, item: { id: item.id, status: 'APPROVED', seed: requests[1]!.seed } });
    expect(requests).toHaveLength(2);
    expect(requests[1]!.prompt).toBe(`${requests[0]!.prompt}. Fix: ${note}`);
    expect(ai.seen[0]!.user).not.toContain('Its owner');
    expect(ai.seen[1]!.user).toContain(`Its owner had it drawn again and said: "${note}".`);
    expect(triedOf(made.item.qa)).toMatchObject({ note, drawn: true });

    // One that shows the anchor's own place fails all the same: the drawing they have stays.
    await ask();
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: false }];
    const kept = await cast.ensureSet(square, { force: true, notes: [] });
    expect(kept).toMatchObject({ created: false, item: { status: 'APPROVED', seed: made.item.seed } });
    expect(requests).toHaveLength(5);
    const TOLD = 'draw the place described and no other, changed as the fix says, with its own architecture, furniture';
    for (const r of requests.slice(3)) expect(r.prompt).toBe(`${requests[1]!.prompt}. This time: ${TOLD} and layout`);
  });

  it('a person their owner asks to be another is that person to their check, and to their poses’', async () => {
    const { ai, requests, cast } = await library([FINE], true);
    const judge = {
      key: `judge-${TAG}`,
      name: 'The judge',
      description: 'a stern woman in her fifties',
      role: 'judge',
      basis: 'GENERIC' as const,
      costume: 'a plain black robe',
      features: 'grey hair in a bun',
    };
    const { item } = await cast.ensureCharacter(judge);
    await cast.ensurePose(item.id, 'point');
    expect(ai.seen.every((s) => !s.user.includes('Its owner'))).toBe(true);
    const note = 'make her a man';
    const ask = () => askRedraw(db, SAY_WHAT_CHANNEL.slug, { kind: 'character', id: item.id, note }, 'the owner');
    /** The painter draws a man: to a check that goes by what it is told he is in the note, or off the brief. */
    const aMan = (user: string) => ({
      ...FINE,
      offBrief: user.includes(note) ? [] : ['a man where the brief says a woman'],
    });

    await ask();
    ai.verdicts = [aMan];
    const made = await cast.ensureCharacter(judge, { force: true, notes: [] });
    expect(made).toMatchObject({ created: true, item: { id: item.id, status: 'APPROVED', seed: requests[2]!.seed } });
    expect(requests).toHaveLength(3);
    expect(ai.seen.at(-1)!.user).toContain(`Its owner had it drawn again and said: "${note}".`);
    expect(triedOf(made.item.qa)).toMatchObject({ note, drawn: true });

    // His poses are drawn from the new drawing, and their check is told why he is not the woman of the words.
    const pose = await cast.ensurePose(item.id, 'point');
    expect(pose.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(4);
    expect(ai.seen.at(-1)!.user).toContain(
      `Its owner had the person of the BASE DRAWING drawn again and said: "${note}".`,
    );
    // So is a check made later, of a pose whose own gave no answer.
    ai.verdicts = [new ProviderError('fake-vision', 'HTTP 503: busy', true, { status: 503 })];
    expect((await cast.ensurePose(item.id, 'nod', { description: 'nodding' })).item.status).toBe('DRAFT');
    ai.verdicts = [aMan];
    expect((await cast.ensurePose(item.id, 'nod', { description: 'nodding' })).item.status).toBe('APPROVED');
    expect(requests).toHaveLength(5);

    // One that comes out as the woman again is refused, and no retry tells the painter to draw her.
    await ask();
    ai.verdicts = [{ ...FINE, offBrief: ['a woman where their owner asked for a man'] }];
    const kept = await cast.ensureCharacter(judge, { force: true, notes: [] });
    expect(kept).toMatchObject({ created: false, item: { status: 'APPROVED', seed: made.item.seed } });
    expect(requests).toHaveLength(8);
    for (const r of requests.slice(6)) {
      expect(r.prompt).toBe(
        `${requests[5]!.prompt}. This time: draw the person described, changed as the fix says`,
      );
    }
  });

  it('once its owner has had it, a redraw nobody asked for that comes out as another thing leaves it', async () => {
    const { ai, requests, cast } = await library([FINE]);
    const car = { key: `police-car-${TAG}`, name: 'Police car', description: 'a white police car' };
    const { item } = await cast.ensureProp(car);
    await askRedraw(db, SAY_WHAT_CHANNEL.slug, { kind: 'prop', id: item.id, note: 'it has three wheels' }, 'the owner');
    const drawn = await cast.ensureProp(car, { force: true });
    expect(drawn.created).toBe(true);
    ai.verdicts = [OTHER];
    const review = await cast.ensureProp(car, { force: true, notes: ['the wrong blue'] });
    expect(requests).toHaveLength(4);
    expect(review).toMatchObject({ created: false, item: { seed: drawn.item.seed } });
    expect(review.item.qa).not.toHaveProperty('wrongThing');

    // Not had yet (its picture failed for something else): the next one that is only called another thing is kept.
    await askRedraw(db, SAY_WHAT_CHANNEL.slug, { kind: 'prop', id: item.id, note: 'make it a van' }, 'the owner');
    ai.verdicts = [{ ...FINE, noText: false }];
    expect((await cast.ensureProp(car, { force: true })).created).toBe(false);
    const stayed = await db.castProp.findUniqueOrThrow({ where: { id: item.id } });
    expect(askedOf(stayed.qa)).toBeNull();
    expect(triedOf(stayed.qa)).toMatchObject({ note: 'make it a van', drawn: false });
    ai.verdicts = [OTHER];
    const van = await cast.ensureProp(car, { force: true, notes: ['the wrong blue'] });
    expect(van).toMatchObject({ created: true, qa: { wrongThing: true } });
    expect(triedOf(van.item.qa)).toMatchObject({ note: 'make it a van', drawn: true });
  });

  it('one kept though it may be another thing gives way to the next: its owner’s, the review’s, a defect’s', async () => {
    const { ai, requests, cast } = await library([OTHER]);
    const caltrop = { key: `caltrop-${TAG}`, name: 'The caltrop', description: 'a small steel star of four spikes' };
    let now = await cast.ensureProp(caltrop);
    expect(now.item.qa).toMatchObject({ wrongThing: true });
    const redrawn = async (opts?: { force: true; notes: string[] }) => {
      const [painted, before] = [requests.length, now.item.seed];
      now = await cast.ensureProp(caltrop, opts);
      // Two pictures as in any round, and the last of them is the drawing now.
      expect(requests).toHaveLength(painted + 2);
      expect(now).toMatchObject({ created: true, qa: { wrongThing: true } });
      expect(now.item).toMatchObject({ status: 'APPROVED', seed: requests.at(-1)!.seed });
      expect(now.item.seed).not.toBe(before);
    };
    for (const note of ['the spikes are bent', 'the spikes are still bent']) {
      await askRedraw(db, SAY_WHAT_CHANNEL.slug, { kind: 'prop', id: now.item.id, note }, 'the owner');
      await redrawn({ force: true, notes: [] });
      expect(triedOf(now.item.qa)).toMatchObject({ note, drawn: true });
    }
    await redrawn({ force: true, notes: ['a spike is missing'] });
    expect(await cast.markDefect({ kind: 'prop', key: caltrop.key }, ['a fifth spike'])).toBe(true);
    await redrawn();
    expect(now.item.qa).not.toHaveProperty('lookDefects');
    // One the check takes for the thing has no mark any more, and stands like any other.
    ai.verdicts = [FINE];
    now = await cast.ensureProp(caltrop, { force: true, notes: ['a spike is missing'] });
    expect(now.item.qa).not.toHaveProperty('wrongThing');
    ai.verdicts = [OTHER];
    expect((await cast.ensureProp(caltrop, { force: true, notes: ['a spike is missing'] })).created).toBe(false);
  });

  it('an animal is painted and checked with its own face and legs; an older story’s prop is asked for in its own words', async () => {
    const { ai, requests, cast } = await library([FINE]);
    await cast.ensureProp({ key: `rex-${TAG}`, name: 'Rex', description: 'a large dark guard dog' });
    expect(requests[0]!.prompt).toContain('The animal: a large dark guard dog.');
    expect(requests[0]!.prompt).not.toMatch(/no face|not a character/);
    expect(ai.seen[0]!.user).toContain('they are expected and never a fault');
    await cast.ensureProp({ key: 'rex', name: 'Rex', description: 'a large dark guard dog' });
    expect(requests[1]!.prompt).toContain('The object: a large guard dog. Just the object, it is not a character: no face');
    expect(ai.seen[1]!.user).not.toContain('never a fault');
    await cast.ensureProp({ ...JETRANGER, key: 'jetranger' });
    expect(requests[2]!.prompt).toContain('The object: white with a blue stripe. Just the object');
  });

  it('a horse and cart are painted and checked as both; an older story’s is asked for in its own words', async () => {
    const { ai, requests, cast } = await library([{ ...FINE, singleFigure: false }, FINE]);
    const cart = { name: 'Cart', description: 'a small wooden cart pulled by a brown horse' };
    const made = await cast.ensureProp({ ...cart, key: `cart-${TAG}` });
    expect(made.item.status).toBe('APPROVED');
    expect(requests).toHaveLength(2);
    expect(requests[0]!.prompt).toContain(`The animal and what it pulls or carries: ${cart.description}. Draw both, each`);
    expect(requests[0]!.prompt).not.toMatch(/no face|not a character|a single animal/);
    expect(requests[1]!.prompt).toContain('draw the animal and what it pulls or carries, joined as one, both whole');
    expect(requests[1]!.prompt).not.toMatch(/lifeless|exactly one of it/);
    expect(ai.seen[0]!.user).toContain('This prop is an animal in harness');
    await cast.ensureProp({ ...cart, key: 'cart' });
    expect(requests[2]!.prompt).toContain('Just the object, it is not a character: no face');
    expect(ai.seen[2]!.user).not.toContain('in harness');
  });

  it('a pose begins with its action, turned the way the stage takes it, is checked for the same, and its record says the way it faces', async () => {
    const { ai, requests, cast } = await library([FINE]);
    const clerk = await cast.ensureCharacter({ key: `clerk-${TAG}`, ...CLERK });
    expect(requests[0]!.prompt).toContain('one single person: a bank clerk, a man in his forties; wearing a dark navy suit; distinguishing features: short dark hair.');
    expect(ai.seen[0]!.user).toContain('costume: a dark navy suit; features: short dark hair');
    expect(clerk.item).toMatchObject({ description: CLERK.description, costume: CLERK.costume });

    ai.verdicts = [{ ...FINE, faces: 'left', standsAsReference: false }];
    const pose = await cast.ensurePose(clerk.item.id, 'point-left', { description: 'pointing to the left at the safe' });
    const doing = `pointing to the right at the safe, ${TURNED_RIGHT}`;
    expect(requests[1]!.prompt.startsWith(`${doing} (`)).toBe(true);
    expect(ai.seen[1]!.user).toContain(`; pose: ${doing}\n`);
    // Recorded, never a fault: one picture, approved; the stage reads the way it faces from its check record.
    expect(pose.item).toMatchObject({ status: 'APPROVED', description: 'pointing to the left at the safe', qa: { faces: 'left' } });
    expect(pose.qa!.attempts[0]!.vision).toMatchObject({ faces: 'left', standsAsReference: false });
    expect(requests).toHaveLength(2);
    // An answer that says nothing of it leaves the record as it always was.
    ai.verdicts = [FINE];
    const plain = await cast.ensurePose(clerk.item.id, 'nod', { description: 'nodding' });
    expect(plain.item.status).toBe('APPROVED');
    expect(plain.item.qa).not.toHaveProperty('faces');
  });

  it('a place is seen from near, a WIDE one as a wide shot; approved, neither is painted again, nor its picture after a change', async () => {
    const { ai, requests, cast } = await library([{ resemblesPresenter: false, rightPlace: true }]);
    const vault = { key: `vault-${TAG}`, name: 'The vault', description: 'a bank vault with steel shelves and a round steel door' };
    const airfield = { key: `airfield-${TAG}`, name: 'The airfield', description: 'an airfield with a long runway and a hangar', view: 'WIDE' as const };
    expect((await cast.ensureSet(vault)).item.status).toBe('APPROVED');
    expect((await cast.ensureSet(airfield)).item.status).toBe('APPROVED');
    expect(requests[0]!.prompt).toContain(`simple flat background, ${NEAR_VIEW}, flat even lighting`);
    expect(requests[0]!.prompt).not.toContain('wide shot');
    expect(requests[1]!.prompt).toContain('simple flat background, wide shot, flat even lighting');

    // The place after a change: no size of shot of its own (these MOCK pictures of one seed's place are not compared).
    const after = { key: `vault-after-${TAG}`, name: 'The vault after', description: `${vault.description}; as it is after: its door blown open`, after: { of: vault.key, change: 'its door blown open' } };
    const changed = await cast.ensureSet(after).catch((err: unknown) => err);
    expect(changed).not.toBeInstanceOf(CastRejectedError);
    const asked = requests.filter((r) => r.prompt.includes(SAME_PLACE_AGAIN));
    expect(asked.length).toBeGreaterThan(0);
    for (const r of asked) expect(r.prompt).not.toMatch(/wide shot|medium view/);

    // Approved pictures stand, whatever words they would be asked for in now.
    const painted = requests.length;
    await db.castSet.updateMany({ where: { key: { in: [vault.key, airfield.key, after.key] } }, data: { status: 'APPROVED', prompt: 'the words of an older version' } });
    for (const s of [vault, airfield, after]) expect((await cast.ensureSet(s)).created).toBe(false);
    expect((await cast.ensureSet({ ...vault, view: 'WIDE' })).created).toBe(false);
    expect(requests).toHaveLength(painted);
    expect(ai.seen.length).toBeGreaterThan(0);
  });

  it('a story made before the tags is asked for in the words it was: what it had rejected is not bought again', async () => {
    const { ai, requests, cast } = await library([{ resemblesPresenter: false, rightPlace: true, sameCharacter: true, noText: false }]);
    const office = { key: 'office', name: 'Office', description: 'a police office at night with two desks' };
    const holdall = { key: 'holdall', name: 'The holdall', description: 'large, dark green canvas' };
    expect((await cast.ensureCharacter({ key: 'clerk', ...CLERK })).item.status).toBe('REJECTED');
    expect((await cast.ensureProp(holdall)).item.status).toBe('REJECTED');
    expect((await cast.ensureSet(office)).item.status).toBe('REJECTED');
    // Its words: the ones before KI-980 (an older rejection's stored prompt is compared with them).
    expect(requests.find((r) => r.prompt.includes('bank clerk'))!.prompt).toContain('wearing a navy suit; distinguishing features: short hair.');
    expect(requests.find((r) => r.prompt.includes('canvas'))!.prompt).toContain('The object: large, green canvas. Just the object');
    expect(requests.find((r) => r.prompt.includes('police office'))!.prompt).toContain('a police office with two desks. Draw this place');
    expect(requests.find((r) => r.prompt.includes('police office'))!.prompt).toContain('simple flat background, wide shot');
    const painted = requests.length;
    ai.verdicts = [{ resemblesPresenter: false, rightPlace: true }];
    await expect(cast.ensureCharacter({ key: 'clerk', ...CLERK })).rejects.toBeInstanceOf(CastRejectedError);
    await expect(cast.ensureProp(holdall)).rejects.toBeInstanceOf(CastRejectedError);
    await expect(cast.ensureSet(office)).rejects.toBeInstanceOf(CastRejectedError);
    expect(requests).toHaveLength(painted);
  });
});
