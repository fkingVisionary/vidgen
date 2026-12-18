import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { castIndex } from '../stage/inputs.ts';
import { withoutOwed } from '../stage/owed.ts';
import { CastLibrary, placeRedrawn } from './service.ts';

/**
 * A prop is asked for as the object alone (KI-848), against a real database: a description that puts it somewhere ("a
 * GPS unit on the seat") is painted without the place; an approved prop drawn from such a description is drawn again
 * once as the object alone, counted in the estimate until it is; one whose redraw fails its QA keeps the approved
 * drawing and is not tried again. A scripted vision model and a priced image provider that paints MOCK pictures.
 */

const db = useTestDatabase();
const GPS = { key: 'gps-unit-on-the-seat', name: 'GPS unit on the seat, no brand logo', description: 'a single GPS unit on the seat, no brand logo' };
const TIES = { key: 'zip-ties-on-the-seat', name: 'bundle of zip ties on the seat', description: 'a single bundle of zip ties on the seat' };
const CAKE = { key: 'cake-on-a-plate', name: 'cake on a plate', description: 'a birthday cake on a plate' };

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
