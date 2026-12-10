import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { PAPER_RETRY } from './qa.ts';
import { CastLibrary } from './service.ts';

/**
 * A set is a place drawn to every edge (CUT-4) against a real database: story 1's cash depot was painted as a cutaway on
 * a sheet of blank paper, approved, and shown with the paper round it. A set painted on paper is painted again without
 * its vision check, told to fill the picture (never told "paper", which the image model would draw); an approved set
 * on paper is painted again the next time it is asked for; a redraw that fails its QA keeps the approved picture and
 * is not tried again. A scripted vision model and an image provider that paints paper when told to.
 */

const db = useTestDatabase();
const DEPOT = { key: 'depot', name: 'The depot cutaway', description: 'a cash depot cut away like a doll house: the counting centre over the vault' };

/** Answers the asset QA with a passing verdict unless told otherwise, counting its calls. */
class Vision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  verdict: Record<string, unknown> = {};
  calls = 0;
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.calls++;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...this.verdict }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 6000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

/** A building in the middle of a sheet of white paper, the size asked for. */
async function onPaper(width: number, height: number): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#ffffff"/><rect x="${width * 0.25}" y="${height * 0.2}" width="${width * 0.5}" height="${height * 0.6}" fill="#7a8f6a" stroke="#000" stroke-width="6"/></svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

/** MOCK pictures (full scenes), except for as many as `paper` says: those are drawn on paper. */
function providers(ai: AIProvider) {
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const state = { paper: 0 };
  const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
  image.generate = async (req) => {
    requests.push(req);
    const made = await base.image.generate(req);
    if (state.paper <= 0) return made;
    state.paper--;
    return { ...made, bytes: await onPaper(req.width, req.height) };
  };
  const set: ProviderSet = { ...base, storage: new MockStorageProvider(), ai, image };
  return { set, requests, state };
}

describe('a set is a place drawn to every edge, never on blank paper (CUT-4)', () => {
  it('paints a set on paper again told to fill the picture, without its vision check; reuses one that fills it', async () => {
    await seedAnimationLibrary(db);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const ai = new Vision();
    const { set, requests, state } = providers(ai);
    const library = await CastLibrary.forChannel({ db, providers: set, guide, budget: async () => true }, HISTORY_ECONOMICS_CHANNEL.slug);

    state.paper = 1;
    const depot = await library.ensureSet(DEPOT);
    expect(depot.item.status).toBe('APPROVED');
    const attempts = depot.qa!.attempts;
    expect(attempts).toHaveLength(2);
    expect(attempts[0]!.passed).toBe(false);
    expect(attempts[0]!.vision).toBeNull();
    expect(attempts[0]!.reasons).toEqual([expect.stringMatching(/^blank paper round the place \(\d+% of the picture, 100% of its edge\)/)]);
    expect(attempts[1]!.passed).toBe(true);
    // Only the picture that filled its frame was judged, and the retry was told what to draw, never the paper.
    expect(ai.calls).toBe(1);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.prompt).toContain(PAPER_RETRY);
    expect(requests[1]!.prompt).not.toMatch(/paper/i);

    // Asked again: it fills its picture, so nothing is painted.
    requests.length = 0;
    expect((await library.ensureSet(DEPOT)).created).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it('paints an approved set on paper again when it is next asked for; one whose redraw fails is kept and not tried again', async () => {
    await seedAnimationLibrary(db);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const ai = new Vision();
    const { set, requests, state } = providers(ai);
    const library = await CastLibrary.forChannel({ db, providers: set, guide, budget: async () => true }, HISTORY_ECONOMICS_CHANNEL.slug);
    const made = await library.ensureSet(DEPOT);
    expect(made.item.status).toBe('APPROVED');
    // Approved before the paper check existed: its stored picture (as the stage shows it) stands on paper.
    const onStage = async (imageAssetId: string) => (await db.mediaAsset.findUniqueOrThrow({ where: { id: imageAssetId } })).storageKey;
    await set.storage.put(await onStage(made.item.imageAssetId), await onPaper(1920, 1080), { contentType: 'image/png' });

    requests.length = 0;
    const redrawn = await library.ensureSet(DEPOT);
    expect(redrawn).toMatchObject({ created: true, item: { id: made.item.id, status: 'APPROVED' } });
    expect(redrawn.item.imageAssetId).not.toBe(made.item.imageAssetId);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.prompt).toContain(`Fix: ${PAPER_RETRY}`);

    // On paper again, and every redraw fails its QA: the approved picture is kept, marked, and never painted for it again.
    await set.storage.put(await onStage(redrawn.item.imageAssetId), await onPaper(1920, 1080), { contentType: 'image/png' });
    ai.verdict = { singleFigure: false };
    requests.length = 0;
    const kept = await library.ensureSet(DEPOT);
    expect(kept).toMatchObject({ created: false, item: { id: made.item.id, status: 'APPROVED', imageAssetId: redrawn.item.imageAssetId } });
    expect((kept.item.qa as { paperRedraw?: unknown }).paperRedraw).toMatchObject({ passed: false });
    expect(requests.length).toBeGreaterThan(0);
    requests.length = 0;
    expect((await library.ensureSet(DEPOT)).created).toBe(false);
    expect(requests).toHaveLength(0);

    // The budget refusing the redraw keeps the approved picture too.
    const other = await CastLibrary.forChannel({ db, providers: set, guide, budget: async () => false }, HISTORY_ECONOMICS_CHANNEL.slug);
    await db.castSet.update({ where: { id: made.item.id }, data: { qa: made.qa as never } });
    state.paper = 0;
    const refused = await other.ensureSet(DEPOT);
    expect(refused).toMatchObject({ created: false, item: { id: made.item.id, status: 'APPROVED' } });
  });
});
