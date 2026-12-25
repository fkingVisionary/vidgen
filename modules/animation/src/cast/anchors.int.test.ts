import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { loadAnchors } from './anchors.ts';
import { CastLibrary } from './service.ts';

/**
 * KI-970, against a real database, with MOCK pictures and storage: a render reads its style anchors before anything is
 * painted, and its first drawing asks for the same ones. A storage that stopped answering in between was taken there
 * for a fault of the drawing.
 */

const db = useTestDatabase();
const CAKE = { key: 'cake', name: 'cake', description: 'a birthday cake on a plate' };

describe('the style anchors of a drawing', () => {
  it('are the ones the render read before it: the storage is not asked again', async () => {
    const base = createProviders(ALL_MOCK);
    const storage = new MockStorageProvider();
    let painted = 0;
    const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)) as typeof base.image, base.image);
    image.generate = (req) => {
      painted++;
      return base.image.generate(req);
    };
    const set: ProviderSet = { ...base, storage, image };
    await seedAnimationLibrary(db, storage);
    const guide = await getEffectiveGuide(db, HISTORY_ECONOMICS_CHANNEL.slug);
    const { anchors } = guide.content.visualStyle;
    const ids = [anchors.character, anchors.set].filter((id): id is string => !!id);
    expect(ids.length).toBeGreaterThan(0);
    const files = (await db.mediaAsset.findMany({ where: { id: { in: ids } } })).map((a) => a.storageKey);

    const down = new ProviderError('mock', 'GET an anchor: HTTP 503', true, { status: 503 });
    const { get } = MockStorageProvider.prototype;
    const away = () => {
      storage.get = async (key) => {
        if (files.includes(key)) throw down;
        return get.call(storage, key);
      };
    };
    const library = () => CastLibrary.forChannel({ db, providers: set, guide }, HISTORY_ECONOMICS_CHANNEL.slug);

    // Not read yet: the drawing fails with the storage's own error, and nothing is painted from words only.
    away();
    const early = await library();
    await expect(early.ensureProp(CAKE)).rejects.toBe(down);
    expect(painted).toBe(0);

    // Read as the render reads them, and then the storage is away: the drawing is made, with its reference.
    storage.get = get;
    expect((await loadAnchors(db, storage, anchors)).problems).toEqual([]);
    away();
    const cake = await (await library()).ensureProp(CAKE);
    expect(cake.created).toBe(true);
    expect(painted).toBe(1);
  });
});
