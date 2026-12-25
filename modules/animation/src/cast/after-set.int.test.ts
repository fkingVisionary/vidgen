import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { SAME_PLACE_AGAIN, seenFromWithin } from './prompts.ts';
import { CastLibrary } from './service.ts';

/**
 * A place as the story left it (KI-836, STATE-1) against a real database: story 1's depot, its steel door blown open,
 * is painted from the depot's own approved picture with only that change. A picture that is not that place (painted
 * afresh: another view, another layout) is painted again, told so; without the place's picture there is nothing to
 * paint it from, and it is not painted. A scripted vision model and an image provider that paints a room.
 */

const db = useTestDatabase();
const DEPOT = { key: 'depot', name: 'The depot cutaway', description: 'a cash depot cut away like a doll house: the counting centre with a steel door and a bulletproof office window' };
const AFTER = { key: 'depot-after', name: 'The depot cutaway (after: its steel door blown open)', description: `${DEPOT.description}; as it is after: its steel door blown open`, after: { of: 'depot', change: 'its steel door blown open' } };

/** Answers the asset QA with a passing verdict, counting its calls. */
class Vision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  calls = 0;
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.calls++;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse(pass), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 6000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

/** The room: walls, a floor, a steel door, an office window, a cage. */
const ROOM = '<rect width="960" height="540" fill="#c9b48a"/><rect y="380" width="960" height="160" fill="#6b4f3a"/><rect x="80" y="120" width="180" height="260" fill="#7d8790"/><rect x="420" y="80" width="220" height="140" fill="#9fd3e6"/><rect x="700" y="250" width="160" height="130" fill="#8a2f2f"/><circle cx="530" cy="300" r="40" fill="#f0e0a0"/>';
/** Its steel door blown open: a black doorway, the door's slab fallen on the floor. */
const BLOWN = '<rect x="80" y="120" width="180" height="260" fill="#111"/><polygon points="40,520 260,470 280,500 60,540" fill="#7d8790"/>';
/** Another place painted afresh. */
const ELSEWHERE = '<rect width="960" height="540" fill="#3d5a80"/><rect x="600" y="60" width="300" height="420" fill="#e0c068"/><rect x="40" y="300" width="400" height="200" fill="#98c1d9"/><circle cx="250" cy="150" r="90" fill="#ee6c4d"/>';
const scene = async (width: number, height: number, body: string) => new Uint8Array(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 960 540" preserveAspectRatio="none">${body}</svg>`)).png().toBuffer());

/**
 * A priced image provider (not MOCK: its pictures are checked as paintings) that paints the room, or, asked for the
 * place as it is after, the room with its door blown open: painted afresh elsewhere for as many as `afresh` says.
 */
function providers(ai: AIProvider, mock = false) {
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const state = { afresh: 0, down: false };
  const image: ImageProvider = mock
    ? Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image, { generate: async (req: ImageRequest) => (requests.push(req), base.image.generate(req)) })
    : {
        info: { kind: 'IMAGE', name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES', usdPerUnit: 0.001 }] },
        defaults: { model: 'fake' },
        estimateCostUsd: () => ({ usd: 0.001, source: 'the test price' }),
        check: () => base.image.check(),
        generate: async (req) => {
          requests.push(req);
          const after = req.prompt.includes(SAME_PLACE_AGAIN);
          if (after && state.down) throw new ProviderError('fake-images', 'HTTP 503: busy', true, { status: 503 });
          const made = await base.image.generate(req);
          const body = !after ? ROOM : state.afresh-- > 0 ? ELSEWHERE : `${ROOM}${BLOWN}`;
          return { ...made, bytes: await scene(req.width, req.height, body), costUsd: 0.001, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: 0.001 } };
        },
      };
  const set: ProviderSet = { ...base, storage: new MockStorageProvider(), ai, image };
  return { set, requests, state };
}

const pictureOf = async (set: ProviderSet, imageAssetId: string) => set.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: imageAssetId } })).storageKey);

describe('a place as the story left it is painted from its own picture (KI-836)', () => {
  it('paints it from the approved picture of the place, told to change only that; one painted afresh elsewhere is painted again, told so', async () => {
    await seedAnimationLibrary(db);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const ai = new Vision();
    const { set, requests, state } = providers(ai);
    const library = await CastLibrary.forChannel({ db, providers: set, guide, budget: async () => true }, HISTORY_ECONOMICS_CHANNEL.slug);
    const depot = await library.ensureSet(DEPOT);
    expect(depot.item.status).toBe('APPROVED');
    // Asked for as a cutaway, it is drawn from within (CUTAWAY-1): the painter and the asset QA are told the same words.
    expect(depot.item.description).toBe(seenFromWithin(DEPOT.description));
    expect(depot.item.description).not.toMatch(/doll house|cut away/);
    const before = await pictureOf(set, depot.item.imageAssetId);

    requests.length = 0;
    const calls = ai.calls;
    state.afresh = 1;
    const after = await library.ensureSet(AFTER);
    expect(after.item).toMatchObject({ status: 'APPROVED', key: AFTER.key, description: seenFromWithin(AFTER.description) });
    // Both paintings were asked for the place again, changed only so, with its own picture as their one reference.
    expect(requests).toHaveLength(2);
    for (const r of requests) {
      expect(r.prompt).toContain(`${SAME_PLACE_AGAIN}, changed ONLY so: its steel door blown open`);
      expect(r.prompt).not.toContain('cut away like a doll house');
      expect(r.referenceImages).toHaveLength(1);
      expect(Buffer.from(r.referenceImages![0] as Uint8Array).equals(Buffer.from(before))).toBe(true);
    }
    // The first was another place: painted again without its vision check, told to paint the very same place.
    const attempts = after.qa!.attempts;
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ passed: false, vision: null });
    expect(attempts[0]!.reasons).toEqual([expect.stringMatching(/^the picture is not the place in the reference picture \(likeness -?\d\.\d\d, at least 0\.5 wanted\)/)]);
    expect(requests[1]!.prompt).toContain('paint the very same view, layout, colours and light again, changed only as told');
    expect(attempts[1]!.passed).toBe(true);
    expect(ai.calls - calls).toBe(1);
    // The place before the change is as it was, for the shots before it.
    expect(await db.castSet.findFirstOrThrow({ where: { key: DEPOT.key } })).toMatchObject({ status: 'APPROVED', imageAssetId: depot.item.imageAssetId });

    // Asked again, it is the library's: nothing is painted.
    requests.length = 0;
    expect((await library.ensureSet(AFTER)).created).toBe(false);
    expect(requests).toHaveLength(0);
  });

  // KI-969: the two are drawn one after the other. A service that went down between them left the depot as it was drawn
  // new before its door is blown open, and the old room after it, in every later video too.
  it('is owed again once its place has a new picture, until it is painted from that one', async () => {
    await seedAnimationLibrary(db);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const { set, requests, state } = providers(new Vision());
    const deps = { db, providers: set, guide, budget: async () => true };
    const library = await CastLibrary.forChannel(deps, HISTORY_ECONOMICS_CHANNEL.slug);
    const row = () => db.castSet.findFirstOrThrow({ where: { key: AFTER.key } });
    const from = async () => ((await row()).qa as { paintedFrom?: string }).paintedFrom;
    const first = await library.ensureSet(DEPOT);
    await library.ensureSet(AFTER);
    expect(await from()).toBe(first.item.imageAssetId);
    expect(await library.owesPlace(await row(), DEPOT.key)).toBe(false);

    // One approved before its record named that picture owes nothing until the picture is noted, which is done before
    // its place is drawn again.
    const { paintedFrom: _none, ...qa } = (await row()).qa as Record<string, unknown>;
    await db.castSet.update({ where: { id: (await row()).id }, data: { qa: qa as never } });
    expect(await library.owesPlace(await row(), DEPOT.key)).toBe(false);
    await library.notePlace(AFTER.key, DEPOT.key);
    expect(await from()).toBe(first.item.imageAssetId);

    const second = await library.ensureSet(DEPOT, { force: true, notes: [] });
    expect(second.item.imageAssetId).not.toBe(first.item.imageAssetId);
    await library.notePlace(AFTER.key, DEPOT.key);
    expect(await library.owesPlace(await row(), DEPOT.key)).toBe(true);

    // The service down: the failure is given on, the picture kept and still owed.
    const old = (await row()).imageAssetId;
    state.down = true;
    await expect(library.ensureSet(AFTER)).rejects.toMatchObject({ status: 503 });
    expect(await row()).toMatchObject({ status: 'APPROVED', imageAssetId: old });
    expect(await library.owesPlace(await row(), DEPOT.key)).toBe(true);
    // Back: painted from the depot's new picture, once.
    state.down = false;
    requests.length = 0;
    expect((await library.ensureSet(AFTER)).created).toBe(true);
    expect((await row()).imageAssetId).not.toBe(old);
    expect(await from()).toBe(second.item.imageAssetId);
    const before = await pictureOf(set, second.item.imageAssetId);
    expect(Buffer.from(requests[0]!.referenceImages![0] as Uint8Array).equals(Buffer.from(before))).toBe(true);
    expect((await library.ensureSet(AFTER)).created).toBe(false);
    expect(requests).toHaveLength(1);

    // One whose new pictures all fail their checks keeps the picture it has, and is not paid for again.
    await library.ensureSet(DEPOT, { force: true, notes: [] });
    state.afresh = 9;
    const kept = (await row()).imageAssetId;
    expect((await library.ensureSet(AFTER)).created).toBe(false);
    expect(await row()).toMatchObject({ status: 'APPROVED', imageAssetId: kept });
    expect(await library.owesPlace(await row(), DEPOT.key)).toBe(false);
    requests.length = 0;
    expect((await library.ensureSet(AFTER)).created).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it("is not painted without the place's picture before the change: there is nothing to paint it from", async () => {
    await seedAnimationLibrary(db);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const { set, requests } = providers(new Vision());
    const library = await CastLibrary.forChannel({ db, providers: set, guide, budget: async () => true }, HISTORY_ECONOMICS_CHANNEL.slug);
    await expect(library.ensureSet(AFTER)).rejects.toThrow("set depot-after failed its asset QA: its place's picture before the change (set depot) has not been had");
    expect(requests).toHaveLength(0);
    expect(await db.castSet.findFirst({ where: { key: AFTER.key } })).toBeNull();
  });

  it('a MOCK picture is no painting of anything: it is not compared', async () => {
    await seedAnimationLibrary(db);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const { set, requests } = providers(new Vision(), true);
    const library = await CastLibrary.forChannel({ db, providers: set, guide, budget: async () => true }, HISTORY_ECONOMICS_CHANNEL.slug);
    const depot = await library.ensureSet(DEPOT);
    expect(depot.item.status).toBe('APPROVED');
    // Even where its place's picture is another place altogether.
    const stored = await db.mediaAsset.findUniqueOrThrow({ where: { id: depot.item.imageAssetId! } });
    await set.storage.put(stored.storageKey, await scene(960, 540, ELSEWHERE), { contentType: 'image/png' });
    const after = await library.ensureSet(AFTER);
    expect(after.item.status).toBe('APPROVED');
    expect(after.qa!.attempts).toHaveLength(1);
    expect(requests.at(-1)!.prompt).toContain(SAME_PLACE_AGAIN);
  });
});
