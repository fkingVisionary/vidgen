import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, createProviders, sniffImage, type ImageRequest, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { CastLibrary } from '../cast/service.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { runModelTrial, type ModelTrialFixture, type ModelTrialProgress } from './models.ts';

/**
 * The drawing model comparison (MODEL-1) on MOCK providers: each model draws
 * each item as the library would, a pose from the same model's drawing of the
 * person, under one cap, and nothing is stored in the library.
 */

const db = useTestDatabase();

/** All-mock providers whose image slot records every request, priced at `usd` a picture when given. */
function providers(usd?: number): { set: ProviderSet; requests: ImageRequest[] } {
  const set = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = set.image;
  const recording = Object.assign(Object.create(Object.getPrototypeOf(image)), image) as typeof image;
  recording.generate = (req) => {
    requests.push(req);
    return image.generate(req);
  };
  if (usd !== undefined) recording.estimateCostUsd = () => ({ usd, source: 'the test price' });
  return { set: { ...set, image: recording }, requests };
}

const PIETER = { key: 'pieter', name: 'Pieter Graanhout', description: 'a plump tulip trader', role: 'composite trader', basis: 'FICTION' as const, costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a round red face and a forked beard' };
const FIXTURE: ModelTrialFixture = {
  channel: HISTORY_ECONOMICS_CHANNEL.slug,
  period: 'Haarlem, 1637',
  people: [{ key: 'pieter', label: 'Pieter', poses: [{ key: 'point', label: 'pointing' }] }],
  sets: [{ key: 'tavern', label: 'The tavern' }],
};

/** The channel's library with Pieter, his pose and the tavern, drawn as a render would. */
async function library(set: ProviderSet): Promise<void> {
  const { channelId } = await seedAnimationLibrary(db);
  const lib = await CastLibrary.forChannel({ db, providers: set }, channelId);
  const pieter = await lib.ensureCharacter(PIETER);
  await lib.ensurePose(pieter.item.id, 'point');
  await lib.ensureSet({ key: 'tavern', name: 'The tavern', description: 'a Haarlem tavern with a long wooden table' });
}

const counts = async () => ({ assets: await db.mediaAsset.count(), characters: await db.castCharacter.count(), poses: await db.castPose.count(), sets: await db.castSet.count(), rows: JSON.stringify(await db.castCharacter.findMany({ orderBy: { key: 'asc' } })) });

describe('the drawing model comparison', () => {
  it('draws every item with every model as the library does, a pose from the same model’s person, and stores nothing in the library', async () => {
    const { set, requests } = providers();
    await library(set);
    const asked = requests.splice(0);
    const before = await counts();
    const saved = new Map<string, { bytes: Uint8Array; type: string }>();
    const progress: ModelTrialProgress[] = [];
    const r = await runModelTrial({ db, providers: set, runId: 'run-1', maxCostUsd: 1, models: ['model-a', 'model-b'], fixture: FIXTURE, save: async (path, bytes, type) => void saved.set(path, { bytes, type }), onProgress: (p) => progress.push(p) });

    expect(r.cells.map((c) => [c.item, c.model, c.status])).toEqual([
      ['pieter', 'model-a', 'PASSED'],
      ['pieter', 'model-b', 'PASSED'],
      ['pieter/point', 'model-a', 'PASSED'],
      ['pieter/point', 'model-b', 'PASSED'],
      ['set:tavern', 'model-a', 'PASSED'],
      ['set:tavern', 'model-b', 'PASSED'],
    ]);
    expect(r.models).toEqual([expect.objectContaining({ model: 'model-a', pictures: 3, passed: 3, failed: 0 }), expect.objectContaining({ model: 'model-b', pictures: 3, passed: 3 })]);
    expect(r).toMatchObject({ channel: HISTORY_ECONOMICS_CHANNEL.slug, guideVersion: 1, period: 'Haarlem, 1637' });
    expect(progress).toHaveLength(6);

    // Each model was asked for each item in the library's own words, once (no retry).
    expect(requests).toHaveLength(6);
    for (const model of ['model-a', 'model-b']) {
      const own = requests.filter((q) => q.model === model);
      expect(own.map((q) => q.prompt)).toEqual(asked.map((q) => q.prompt));
      expect(own.map((q) => [q.width, q.height])).toEqual(asked.map((q) => [q.width, q.height]));
      // The pose is drawn from this model's picture of the person, not the library's.
      const [base] = own[1]!.referenceImages!;
      expect(Buffer.from(base as Uint8Array).equals(Buffer.from(saved.get(`${model}/pieter.png`)!.bytes))).toBe(true);
    }

    // The pictures are the run's: the painted one, a small JPEG and a person's keyed sprite (a place has none).
    expect([...saved.keys()].sort()).toEqual(
      ['model-a', 'model-b'].flatMap((m) => [`${m}/pieter.jpg`, `${m}/pieter.png`, `${m}/pieter-point.jpg`, `${m}/pieter-point.png`, `${m}/pieter-point-sprite.png`, `${m}/pieter-sprite.png`, `${m}/set-tavern.jpg`, `${m}/set-tavern.png`]).sort(),
    );
    expect(sniffImage(saved.get('model-a/set-tavern.jpg')!.bytes)).toMatchObject({ mimeType: 'image/jpeg', width: 512 });
    expect(r.cells.find((c) => c.item === 'pieter/point' && c.model === 'model-b')!.files).toEqual({ preview: 'model-b/pieter-point.jpg', original: 'model-b/pieter-point.png', sprite: 'model-b/pieter-point-sprite.png' });

    // Nothing in the library changed; every call is in the ledger under the run.
    expect(await counts()).toEqual(before);
    expect(await db.providerCall.count({ where: { kind: 'IMAGE', request: { path: ['modelTrial'], equals: 'run-1' } } })).toBe(6);
  });

  it('stops at its cap: what the cap refuses is left undrawn and says so; an item the library lacks is a cell with its error', async () => {
    const { set } = providers(0.01);
    await library(createProviders(ALL_MOCK));
    const fixture: ModelTrialFixture = { ...FIXTURE, people: [...FIXTURE.people, { key: 'nobody', label: 'Nobody', poses: [] }] };
    const r = await runModelTrial({ db, providers: set, runId: 'run-2', maxCostUsd: 0.025, models: ['model-a'], fixture, save: async () => undefined });
    expect(r.cells.map((c) => [c.item, c.status, c.error])).toEqual([
      ['pieter', 'PASSED', null],
      ['pieter/point', 'PASSED', null],
      ['nobody', 'ERROR', expect.stringMatching(/Cast character.*nobody/)],
      ['set:tavern', 'SKIPPED', 'the cap of US$0.025 was reached: not drawn'],
    ]);
    expect(r.spentUsd).toBe(0.02);
  });
});
