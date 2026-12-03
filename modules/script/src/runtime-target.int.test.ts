import { DEFAULT_TARGET_MINUTES, NewChannelProfile, historyEconomicsGuide, runtimeFloorSec, runtimeTarget } from '@docengine/core';
import { adoptLatestGuide, pinProjectGuide, resolveChannelConfig } from '@docengine/channel';
import type { Prisma } from '@docengine/database';
import { ProjectService } from '@docengine/pipeline';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';

/**
 * A project's runtime target: its own when it was given one; without one, its
 * pinned format's minutes while it is in a channel (one story of an anthology,
 * a single film's total), and the defaults out of one. The 8-minute
 * monetisation floor holds only where the format's minimum is 8 minutes or
 * more.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const content = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

const guideVersion = (channelId: string, version: number, profile: unknown) =>
  db.channelStyleGuide.create({ data: { channelId, version, visualStyle: json(content.visualStyle), captionStyle: json(content.captionStyle), musicTone: json(content.musicTone), pacing: json(content.pacing), rules: json(content.rules), scriptStyle: 'CURIOSITY_DOCUMENTARY', profile: json(profile) } });

const target = async (id: string) => {
  const p = await db.project.findUniqueOrThrow({ where: { id }, select: { targetMinutesMin: true, targetMinutesMax: true, targetMinutesExplicit: true } });
  return [p.targetMinutesMin, p.targetMinutesMax, p.targetMinutesExplicit] as const;
};
const bind = async (projectId: string, channelId: string | null) => {
  await db.project.update({ where: { id: projectId }, data: { channelId, channelGuideId: null, format: null } });
  return pinProjectGuide(db, projectId);
};

describe("a project's runtime target and its channel's format", () => {
  it('without a target of its own, a project follows its pinned format: one story of an anthology, with no monetisation floor', async () => {
    const projects = new ProjectService({ db });
    const channel = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?' } });
    await guideVersion(channel.id, 1, SAY_WHAT_PROFILE_V1);
    const p = await projects.createProject(tulipInput, 'test');
    expect(await target(p.id)).toEqual([DEFAULT_TARGET_MINUTES.min, DEFAULT_TARGET_MINUTES.max, false]);

    await bind(p.id, channel.id);
    expect(await target(p.id)).toEqual([4, 7, false]);
    const config = await resolveChannelConfig(db, p.id);
    expect([config.format.key, config.minutes]).toEqual(['ANTHOLOGY', { min: 4, max: 7 }]);
    const row = await db.project.findUniqueOrThrow({ where: { id: p.id } });
    const t = runtimeTarget(row);
    expect(t).toEqual({ minSec: 240, maxSec: 420, targetSec: 330 });
    // A 4-minute story is not held to the 8-minute floor of a long video: the usual 20% tolerance below its minimum.
    expect(runtimeFloorSec(t)).toBe(192);

    // A newer guide version whose stories run longer: adopting it moves the target with the format.
    const sw = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    const longer = { ...sw, editorial: { ...sw.editorial, formats: sw.editorial.formats.map((f) => (f.stories ? { ...f, stories: { ...f.stories, minutesEach: { min: 5, max: 8 } } } : f)) } };
    await guideVersion(channel.id, 2, longer);
    expect((await adoptLatestGuide(db, p.id, 'editor')).changed).toBe(true);
    expect(await target(p.id)).toEqual([5, 8, false]);

    // Out of the channel, the defaults again.
    await bind(p.id, null);
    expect(await target(p.id)).toEqual([DEFAULT_TARGET_MINUTES.min, DEFAULT_TARGET_MINUTES.max, false]);
  });

  it('a target of its own is kept, in a channel or out of one, and when the project adopts a newer version', async () => {
    const projects = new ProjectService({ db });
    const channel = await db.channel.create({ data: { slug: 'say-what', name: 'Say What?' } });
    await guideVersion(channel.id, 1, SAY_WHAT_PROFILE_V1);
    const own = await projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
    const half = await projects.createProject({ ...tulipInput, targetMinutesMax: 12 }, 'test');
    for (const p of [own, half]) await bind(p.id, channel.id);
    expect(await target(own.id)).toEqual([2, 4, true]);
    expect(await target(half.id)).toEqual([10, 12, true]);
    await guideVersion(channel.id, 2, SAY_WHAT_PROFILE_V1);
    await adoptLatestGuide(db, own.id, 'editor');
    await bind(half.id, null);
    expect(await target(own.id)).toEqual([2, 4, true]);
    expect(await target(half.id)).toEqual([10, 12, true]);
  });

  it("History & Economics: a project without minutes of its own runs its format's 8–15 (intended: the channel's videos run 8 to 15 minutes, never under 8); minutes of its own are kept", async () => {
    const projects = new ProjectService({ db });
    const channel = await db.channel.create({ data: { slug: 'history-economics', name: 'History & Economics' } });
    await guideVersion(channel.id, 1, content.profile);
    const p = await projects.createProject(tulipInput, 'test');
    await bind(p.id, channel.id);
    // Not the 10–15 defaults: the single film's 8–15, by decision.
    expect(await target(p.id)).toEqual([8, 15, false]);
    const t = runtimeTarget(await db.project.findUniqueOrThrow({ where: { id: p.id } }));
    expect(t).toEqual({ minSec: 480, maxSec: 900, targetSec: 690 });
    // Held to the 8-minute monetisation floor: never under 8 minutes.
    expect(runtimeFloorSec(t)).toBe(480);
    // Minutes of its own are kept: 10–15 is the target the frozen History & Economics prompts are written with, byte for byte.
    const own = await projects.createProject({ ...tulipInput, targetMinutesMin: 10, targetMinutesMax: 15 }, 'test');
    await bind(own.id, channel.id);
    expect(await target(own.id)).toEqual([10, 15, true]);
    expect(runtimeTarget(await db.project.findUniqueOrThrow({ where: { id: own.id } }))).toEqual({ minSec: 600, maxSec: 900, targetSec: 750 });
    // A channel without a guide pins nothing: the defaults.
    const bare = await db.channel.create({ data: { slug: 'bare', name: 'Bare' } });
    await bind(p.id, bare.id);
    expect(await target(p.id)).toEqual([DEFAULT_TARGET_MINUTES.min, DEFAULT_TARGET_MINUTES.max, false]);
  });
});
