import { ChannelProfile, HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { getEffectiveGuide, type EffectiveGuide } from '../channel/service.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { castIndex } from '../stage/inputs.ts';
import { withoutOwed } from '../stage/owed.ts';
import { CastLibrary } from './service.ts';

/**
 * A change of the channel's image model (MODEL-2, SW-050) against a real database: an approved picture drawn with
 * another model is drawn again with the new one the first time it is asked for, its QA record naming the model; one
 * whose redraw fails its QA keeps the approved picture and is not tried again for that model; one the budget or the
 * provider refuses keeps it and is tried again next time; MOCK pictures never are. A scripted vision model and a
 * priced image provider that paints MOCK pictures.
 */

const db = useTestDatabase();
const PIETER = { key: 'pieter', name: 'Pieter Graanhout', description: 'a plump tulip trader', role: 'composite trader', basis: 'FICTION' as const, costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a round red face and a forked beard' };
const JAN = { ...PIETER, key: 'jan', name: 'Jan Steen' };
const KEES = { ...PIETER, key: 'kees', name: 'Kees de Wit' };
const TAVERN = { key: 'tavern', name: 'The tavern', description: 'a Haarlem tavern with a long wooden table' };

/** Answers the asset QA with a verdict (passing unless told otherwise). */
class Vision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  verdict: Record<string, unknown> = {};
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...this.verdict }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 6000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

/** A priced, non-MOCK image provider (default model "old-model") that paints MOCK pictures, recording each request; `fail`: the provider errs. */
function providers(ai: AIProvider, opts: { mock?: boolean } = {}) {
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const state = { fail: false };
  const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
  if (!opts.mock) {
    Object.assign(image, {
      info: { ...base.image.info, name: 'priced-image', mock: false },
      defaults: { ...base.image.defaults, model: 'old-model' },
      estimateCostUsd: () => ({ usd: 0.01, source: 'the test price' }),
    });
  }
  image.generate = (req) => {
    if (state.fail) throw new ProviderError('priced-image', 'the provider is down', true);
    requests.push(req);
    return base.image.generate(req);
  };
  const set: ProviderSet = { ...base, storage: new MockStorageProvider(), ai, image };
  return { set, requests, state };
}

describe("a change of the channel's image model", () => {
  it('draws an approved picture made with another model again with the new one, once, and keeps one whose redraw fails or cannot be made', async () => {
    await seedAnimationLibrary(db);
    const he = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const withModel = (imageModel: string | null): EffectiveGuide => ({ ...he, content: { ...he.content, profile: ChannelProfile.parse({ ...he.content.profile, production: { ...he.content.profile.production, imageModel } }) } });
    const ai = new Vision();
    const { set, requests, state } = providers(ai);
    const library = (imageModel: string | null, budget: () => Promise<boolean> = async () => true) => CastLibrary.forChannel({ db, providers: set, guide: withModel(imageModel), budget }, HISTORY_ECONOMICS_CHANNEL.slug);

    // Drawn with the provider's default model: the QA record names it.
    const before = await library(null);
    const pieter = await before.ensureCharacter(PIETER);
    const pose = await before.ensurePose(pieter.item.id, 'point');
    const jan = await before.ensureCharacter(JAN);
    const kees = await before.ensureCharacter(KEES);
    const tavern = await before.ensureSet(TAVERN);
    expect([pieter, pose, jan, kees, tavern].map((x) => x.item.status)).toEqual(['APPROVED', 'APPROVED', 'APPROVED', 'APPROVED', 'APPROVED']);
    expect(pieter.qa!.model).toBe('old-model');
    // A picture drawn before the model was stored: its guide version's model (none named: the provider's default).
    const { model: _m, ...legacy } = pieter.qa!;
    await db.castCharacter.update({ where: { id: pieter.item.id }, data: { qa: legacy } });
    // Asked again under the same model: nothing is drawn.
    requests.length = 0;
    expect((await (await library(null)).ensureCharacter(PIETER)).created).toBe(false);
    expect(requests).toHaveLength(0);

    // The channel now names "new-model": Pieter, his pose and the tavern are drawn again with it, once.
    const after = await library('new-model');
    expect(await after.owesModel(await db.castCharacter.findUniqueOrThrow({ where: { id: pieter.item.id } }))).toBe(true);
    const redrawn = await after.ensureCharacter(PIETER);
    expect(redrawn).toMatchObject({ created: true, item: { id: pieter.item.id, status: 'APPROVED' } });
    expect(redrawn.item.baseAssetId).not.toBe(pieter.item.baseAssetId);
    expect(redrawn.qa!.model).toBe('new-model');
    const posed = await after.ensurePose(pieter.item.id, 'point');
    expect(posed).toMatchObject({ created: true, item: { id: pose.item.id, status: 'APPROVED' } });
    const set2 = await after.ensureSet(TAVERN);
    expect(set2).toMatchObject({ created: true, item: { id: tavern.item.id, status: 'APPROVED' } });
    expect(requests.map((r) => r.model)).toEqual(['new-model', 'new-model', 'new-model']);
    requests.length = 0;
    expect((await after.ensureCharacter(PIETER)).created).toBe(false);
    expect((await after.ensurePose(pieter.item.id, 'point')).created).toBe(false);
    expect((await after.ensureSet(TAVERN)).created).toBe(false);
    expect(requests).toHaveLength(0);

    // Jan's redraw fails its QA every time: his approved picture is kept, marked, and not tried again for this model.
    ai.verdict = { singleFigure: false };
    const kept = await after.ensureCharacter(JAN);
    expect(kept).toMatchObject({ created: false, item: { id: jan.item.id, status: 'APPROVED', baseAssetId: jan.item.baseAssetId } });
    expect(kept.qa!.attempts.every((a) => !a.passed)).toBe(true);
    expect((kept.item.qa as { modelRedraw?: unknown }).modelRedraw).toMatchObject({ model: 'new-model', passed: false });
    expect(requests.length).toBeGreaterThan(0);
    requests.length = 0;
    expect(await after.ensureCharacter(JAN)).toMatchObject({ created: false, item: { id: jan.item.id, baseAssetId: jan.item.baseAssetId } });
    expect(requests).toHaveLength(0);
    // Another model change would try it again.
    expect(await (await library('newer-model')).owesModel(kept.item)).toBe(true);
    ai.verdict = {};

    // Kees: the budget refuses, then the provider errs: kept as he is, unmarked, and drawn again when a picture can be made.
    const refused = await (await library('new-model', async () => false)).ensureCharacter(KEES);
    expect(refused).toMatchObject({ created: false, item: { id: kees.item.id, baseAssetId: kees.item.baseAssetId } });
    state.fail = true;
    const down = await after.ensureCharacter(KEES);
    expect(down).toMatchObject({ created: false, item: { id: kees.item.id, baseAssetId: kees.item.baseAssetId } });
    expect((down.item.qa as { modelRedraw?: unknown }).modelRedraw).toBeUndefined();
    state.fail = false;
    expect(await after.ensureCharacter(KEES)).toMatchObject({ created: true, item: { id: kees.item.id }, qa: { model: 'new-model' } });
  });

  it('never draws MOCK pictures again for a model', async () => {
    await seedAnimationLibrary(db);
    const he = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const { set, requests } = providers(new Vision(), { mock: true });
    const first = await CastLibrary.forChannel({ db, providers: set }, HISTORY_ECONOMICS_CHANNEL.slug);
    const pieter = await first.ensureCharacter(PIETER);
    const guide: EffectiveGuide = { ...he, content: { ...he.content, profile: ChannelProfile.parse({ ...he.content.profile, production: { ...he.content.profile.production, imageModel: 'new-model' } }) } };
    const lib = await CastLibrary.forChannel({ db, providers: set, guide }, HISTORY_ECONOMICS_CHANNEL.slug);
    requests.length = 0;
    expect(await lib.owesModel(pieter.item)).toBe(false);
    expect((await lib.ensureCharacter(PIETER)).created).toBe(false);
    expect(requests).toHaveLength(0);
  });

  it("leaves out of the estimate's library what a render draws again for the model, so it is counted (KI-680)", async () => {
    await seedAnimationLibrary(db);
    const he = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const withModel = (imageModel: string | null): EffectiveGuide => ({ ...he, content: { ...he.content, profile: ChannelProfile.parse({ ...he.content.profile, production: { ...he.content.profile.production, imageModel } }) } });
    const { set } = providers(new Vision());
    const library = (imageModel: string | null) => CastLibrary.forChannel({ db, providers: set, guide: withModel(imageModel) }, HISTORY_ECONOMICS_CHANNEL.slug);
    const before = await library(null);
    const pieter = await before.ensureCharacter(PIETER);
    await before.ensurePose(pieter.item.id, 'point');
    const jan = await before.ensureCharacter(JAN);
    await before.ensurePose(jan.item.id, 'point');
    await before.ensureSet(TAVERN);
    const index = await castIndex(db, he.channelId);
    expect(index.characters.find((c) => c.key === 'jan')!.poses).toContain('point');
    // Under the model they were drawn with, nothing owes it: the library is counted as it is.
    expect(await withoutOwed(db, before, he.channelId, index)).toEqual({ cast: index, owed: 0 });

    // The channel now names "new-model"; Jan alone is drawn again with it. His poses, drawn from his old picture, were
    // retired with it (missing from the library: counted as new already). One drawn after it with the old model owes it.
    const after = await library('new-model');
    expect((await after.ensureCharacter(JAN)).created).toBe(true);
    expect((await before.ensurePose(jan.item.id, 'shrug')).created).toBe(true);
    const now = await castIndex(db, he.channelId);
    expect(now.characters.find((c) => c.key === 'jan')!.poses).toEqual(['shrug']);
    const { cast, owed } = await withoutOwed(db, after, he.channelId, now);
    // Pieter (and every pose of his) and the tavern are missing, so counted as new; Jan stays, without the old-model pose.
    const pieterPoses = now.characters.find((c) => c.key === 'pieter')!.poses;
    expect(pieterPoses).toContain('point');
    expect(cast.characters.map((c) => c.key)).toEqual(now.characters.map((c) => c.key).filter((k) => k !== 'pieter'));
    expect(cast.characters.find((c) => c.key === 'jan')!.poses).toEqual([]);
    expect(cast.sets.map((s) => s.key)).toEqual(now.sets.map((s) => s.key).filter((k) => k !== 'tavern'));
    expect(owed).toBe(1 + pieterPoses.length + 1 + 1);
    // A MOCK image provider owes nothing, whatever model is named.
    const mock = providers(new Vision(), { mock: true });
    const placeholder = await CastLibrary.forChannel({ db, providers: mock.set, guide: withModel('newer-model') }, HISTORY_ECONOMICS_CHANNEL.slug);
    expect((await withoutOwed(db, placeholder, he.channelId, now)).owed).toBe(0);
  });
});
