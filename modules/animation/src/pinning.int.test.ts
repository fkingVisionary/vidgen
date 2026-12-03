import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, createProviders, type ImageRequest, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { CastLibrary, CastRejectedError } from './cast/service.ts';
import { seedAnimationLibrary } from './channel/seed.ts';
import { addGuideRule, projectGuide, setProjectChannel, type EffectiveGuide } from './channel/service.ts';

/**
 * The animation side of guide pinning: a render reads (and its report
 * records) the guide version its project is pinned to, not the channel's
 * newest; and the cast library, shared by every version, never lets a
 * project pinned to an older version repaint (and overwrite) an item a newer
 * version rejected.
 */

const db = useTestDatabase();

function providers(): { set: ProviderSet; requests: ImageRequest[] } {
  const set = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = set.image;
  const recording = Object.assign(Object.create(Object.getPrototypeOf(image)), image) as typeof image;
  recording.generate = (req) => {
    requests.push(req);
    return image.generate(req);
  };
  return { set: { ...set, image: recording }, requests };
}

const PIETER = { key: 'pieter', name: 'Pieter Graanhout', description: 'a plump tulip trader', role: 'composite trader', basis: 'FICTION' as const, costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a round red face and a forked beard' };

describe('guide pinning in the animation stage', () => {
  it("renders with the project's pinned version: a newer one reaches it only when adopted", async () => {
    const { set } = providers();
    const { channelId } = await seedAnimationLibrary(db, set.storage);
    const projects = new ProjectService({ db });
    const p = await projects.createProject(tulipInput, 'test');
    const pinned = await setProjectChannel(db, p.id, channelId);
    await addGuideRule(db, HISTORY_ECONOMICS_CHANNEL.slug, { area: 'visual', text: 'Every crowd has a dog in it.' }, 'test');
    // What loadRenderInputs reads, and what the render report records as its guide { id, version }.
    const guide = (await projectGuide(db, p.id))!;
    expect({ id: guide.guideId, version: guide.version }).toEqual(pinned);
    expect(guide.content.rules.map((r) => r.text)).not.toContain('Every crowd has a dog in it.');
  });

  it('repaints a rejected cast item only for a newer guide version than the one that made it', async () => {
    const { set, requests } = providers();
    await seedAnimationLibrary(db, set.storage);
    const ref = HISTORY_ECONOMICS_CHANNEL.slug;
    const v2 = (await addGuideRule(db, ref, { area: 'visual', text: 'Hats are always black.' }, 'test')).guide;
    // An older version a project is pinned to, as the render passes it.
    const v1: EffectiveGuide = { ...v2, guideId: (await db.channelStyleGuide.findFirstOrThrow({ where: { channelId: v2.channelId, version: 1 } })).id, version: 1 };
    const library = (guide: EffectiveGuide) => CastLibrary.forChannel({ db, providers: set, guide }, ref);

    // Drawn under v2, then rejected (by a person's review, say).
    const made = await (await library(v2)).ensureCharacter(PIETER);
    expect(made.item.styleGuideId).toBe(v2.guideId);
    await db.castCharacter.update({ where: { id: made.item.id }, data: { status: 'REJECTED' } });
    const painted = requests.length;

    // Neither v2 again nor the older v1 paints it again: v1 would overwrite what v2 rejected.
    await expect((await library(v2)).ensureCharacter(PIETER)).rejects.toBeInstanceOf(CastRejectedError);
    await expect((await library(v1)).ensureCharacter(PIETER)).rejects.toBeInstanceOf(CastRejectedError);
    expect(requests).toHaveLength(painted);
    expect((await db.castCharacter.findUniqueOrThrow({ where: { id: made.item.id } })).styleGuideId).toBe(v2.guideId);

    // A newer version (v3) may try again.
    const v3 = (await addGuideRule(db, ref, { area: 'visual', text: 'Coats are always brown.' }, 'test')).guide;
    const again = await (await library(v3)).ensureCharacter(PIETER);
    expect(requests.length).toBeGreaterThan(painted);
    expect(again.item).toMatchObject({ id: made.item.id, styleGuideId: v3.guideId });
  });
});
