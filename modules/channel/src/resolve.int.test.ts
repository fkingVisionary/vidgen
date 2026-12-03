import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { ChannelConfigError } from './errors.ts';
import { CHANNEL_GUIDE_EVENTS, adoptLatestGuide, channelConfigById, configScriptStyle, pinProjectGuide, projectGuideStatus, resolveChannelConfig } from './resolve.ts';

/**
 * The resolver against a real database: a project in no channel reads the
 * defaults; a project put in its channel before pinning reads the newest
 * version; a pinned project keeps its version and its format through newer
 * ones until it adopts the newest, which is recorded; nothing unreadable or
 * inconsistent is ever read as a default, and a bind that could only fail
 * later fails when it is made.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const content = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

const ANTHOLOGY = {
  key: 'ANTHOLOGY',
  label: 'Five-story anthology',
  totalMinutes: { min: 25, max: 36 },
  stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } },
  parts: [
    { part: 'COLD_OPEN', seconds: { min: 30, max: 60 } },
    { part: 'INTRO', seconds: { min: 20, max: 40 } },
    { part: 'STORY', seconds: null },
    { part: 'TRANSITION', seconds: { min: 5, max: 15 } },
    { part: 'CONCLUSION', seconds: { min: 45, max: 90 } },
  ],
};
const SINGLE_FILM = HISTORY_ECONOMICS_PROFILE.editorial.formats[0]!;

async function channel(slug: string, name: string) {
  return db.channel.create({ data: { slug, name, niche: null } });
}

/** A stored guide version, as the channel service writes one (profile {}: a version stored before profiles). */
async function version(channelId: string, n: number, over: { profile?: unknown; scriptStyle?: string } = {}) {
  return db.channelStyleGuide.create({
    data: { channelId, version: n, visualStyle: json(content.visualStyle), captionStyle: json(content.captionStyle), musicTone: json(content.musicTone), pacing: json(content.pacing), rules: json(content.rules), scriptStyle: over.scriptStyle ?? 'DOCUMENTARY', profile: json(over.profile ?? {}) },
  });
}

async function project(slug: string, data: Omit<Prisma.ProjectUncheckedCreateInput, 'slug' | 'title' | 'topic'> = {}) {
  return db.project.create({ data: { slug, title: slug, topic: 'A topic', ...data } });
}

async function rejection(p: Promise<unknown>): Promise<ChannelConfigError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ChannelConfigError);
  return err as ChannelConfigError;
}

describe('resolving a production\'s channel configuration', () => {
  it('a project in no channel reads the defaults (and its format must be one of theirs)', async () => {
    const p = await project('no-channel');
    const config = await resolveChannelConfig(db, p.id);
    expect(config).toMatchObject({ channel: null, guide: null, pinned: false, format: { key: 'SINGLE_FILM', totalMinutes: { min: 8, max: 15 } }, minutes: { min: 8, max: 15 } });
    expect(config.profile).toEqual(HISTORY_ECONOMICS_PROFILE);
    expect(configScriptStyle(config).key).toBe('DOCUMENTARY');
    expect(await pinProjectGuide(db, p.id)).toBeNull();
    expect(await projectGuideStatus(db, p.id)).toEqual({ projectId: p.id, channel: null, pinned: null, effective: null, latest: null, adoptable: false });
    expect((await rejection(adoptLatestGuide(db, p.id, 'tester'))).message).toMatch(/in no channel/);

    const anthology = await project('anthology-no-channel', { format: 'ANTHOLOGY' });
    expect((await rejection(resolveChannelConfig(db, anthology.id))).message).toMatch(/format "ANTHOLOGY" is not one of the guide's formats \(SINGLE_FILM\)/);
    expect(await rejection(resolveChannelConfig(db, '01900000-0000-7000-8000-000000000000'))).toMatchObject({ httpStatus: 404, code: 'NOT_FOUND' });
  });

  it('a project put in its channel before pinning reads the newest version, as it always did', async () => {
    const he = await channel('history-economics', 'History & Economics');
    const v1 = await version(he.id, 1);
    const p = await project('legacy', { channelId: he.id });
    const first = await resolveChannelConfig(db, p.id);
    expect(first).toMatchObject({ channel: { id: he.id, slug: 'history-economics', autonomyLevel: 'L0', targetMinutesMin: 8, targetMinutesMax: 15 }, guide: { id: v1.id, version: 1 }, pinned: false });
    expect(first.guide!.content).toEqual(content);
    expect(first.profile).toEqual(HISTORY_ECONOMICS_PROFILE);
    const v2 = await version(he.id, 2, { scriptStyle: 'ANIMATED_EXPLAINER' });
    const later = await resolveChannelConfig(db, p.id);
    expect(later).toMatchObject({ guide: { id: v2.id, version: 2 }, pinned: false });
    expect(configScriptStyle(later).key).toBe('ANIMATED_EXPLAINER');
    expect(await projectGuideStatus(db, p.id)).toMatchObject({ pinned: null, effective: { id: v2.id, version: 2 }, latest: { id: v2.id, version: 2 }, adoptable: true });
    // Adopting pins it where it already reads, and fixes its format there.
    expect(await adoptLatestGuide(db, p.id, 'tester')).toEqual({ previous: null, guide: { id: v2.id, version: 2 }, changed: true });
    expect(await resolveChannelConfig(db, p.id)).toMatchObject({ guide: { version: 2 }, pinned: true });
    expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).format).toBe('SINGLE_FILM');
  });

  it('a pinned project keeps its version through newer ones until it adopts the newest, which is recorded', async () => {
    const he = await channel('history-economics', 'History & Economics');
    const v1 = await version(he.id, 1);
    const p = await project('pinned', { channelId: he.id });
    expect(await pinProjectGuide(db, p.id)).toEqual({ id: v1.id, version: 1 });
    expect(await pinProjectGuide(db, p.id)).toEqual({ id: v1.id, version: 1 }); // no change, no second event
    const pins = await db.projectEvent.findMany({ where: { projectId: p.id, type: CHANNEL_GUIDE_EVENTS.PINNED } });
    expect(pins.map((e) => [e.message, e.data])).toEqual([["Made with History & Economics's guide v1 as a single film (pinned when the channel was set)", { channel: 'history-economics', guideId: v1.id, version: 1, format: 'SINGLE_FILM' }]]);
    expect((await db.project.findUniqueOrThrow({ where: { id: p.id } })).format).toBe('SINGLE_FILM');

    const v2 = await version(he.id, 2, { scriptStyle: 'ANIMATED_EXPLAINER', profile: { identity: { tagline: 'Newer' } } });
    // Pinning again never moves a pinned project on (that is adopting).
    expect(await pinProjectGuide(db, p.id)).toEqual({ id: v1.id, version: 1 });
    const still = await resolveChannelConfig(db, p.id);
    expect(still).toMatchObject({ guide: { id: v1.id, version: 1 }, pinned: true });
    expect(configScriptStyle(still).key).toBe('DOCUMENTARY');
    expect(still.profile.identity.tagline).toBeNull();
    expect(await projectGuideStatus(db, p.id)).toMatchObject({ pinned: { id: v1.id, version: 1 }, effective: { id: v1.id, version: 1 }, latest: { id: v2.id, version: 2 }, adoptable: true });

    expect(await adoptLatestGuide(db, p.id, 'editor@example.com')).toEqual({ previous: { id: v1.id, version: 1 }, guide: { id: v2.id, version: 2 }, changed: true });
    const moved = await resolveChannelConfig(db, p.id);
    expect(moved).toMatchObject({ guide: { id: v2.id, version: 2 }, pinned: true });
    expect(configScriptStyle(moved).key).toBe('ANIMATED_EXPLAINER');
    expect(moved.profile.identity.tagline).toBe('Newer');
    expect(await adoptLatestGuide(db, p.id, 'editor@example.com')).toEqual({ previous: { id: v2.id, version: 2 }, guide: { id: v2.id, version: 2 }, changed: false });
    const adopted = await db.projectEvent.findMany({ where: { projectId: p.id, type: CHANNEL_GUIDE_EVENTS.ADOPTED } });
    expect(adopted).toHaveLength(1);
    expect(adopted[0]).toMatchObject({ message: "Moved from History & Economics's guide v1 to v2", data: { actor: 'editor@example.com', channel: 'history-economics', from: { id: v1.id, version: 1 }, to: { id: v2.id, version: 2 } } });
    expect(await projectGuideStatus(db, p.id)).toMatchObject({ adoptable: false });
  });

  it('reads the profile of the version, and never reads a version that cannot be read as a default', async () => {
    const sw = await channel('say-what', 'Say What?');
    const v1 = await version(sw.id, 1, { profile: { identity: { tagline: 'That Actually Happened.' }, editorial: { formats: [ANTHOLOGY], defaultFormat: 'ANTHOLOGY' } } });
    const pinned = await project('pinned-anthology', { channelId: sw.id });
    await pinProjectGuide(db, pinned.id);
    const config = await resolveChannelConfig(db, pinned.id);
    expect(config.profile.identity.tagline).toBe('That Actually Happened.');
    expect(config.format).toMatchObject({ key: 'ANTHOLOGY', stories: { min: 5, max: 6 } });
    // A project is one story of the episode: its own length is a story's, not the episode's.
    expect(config.minutes).toEqual({ min: 4, max: 7 });
    expect((await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).format).toBe('ANTHOLOGY');

    // A newer version that cannot be read: the pinned project is untouched and cannot adopt it; an unpinned one fails loudly.
    await version(sw.id, 2, { profile: { identity: { descripter: 'misspelt' } } });
    expect(await resolveChannelConfig(db, pinned.id)).toMatchObject({ guide: { id: v1.id }, pinned: true });
    const refused = await rejection(adoptLatestGuide(db, pinned.id, 'tester'));
    expect(refused).toMatchObject({ httpStatus: 409, retryable: false });
    expect(refused.message).toMatch(/^Style guide v2: it cannot be read \(profile\.identity: Unrecognized key/);
    expect((await db.project.findUniqueOrThrow({ where: { id: pinned.id } })).channelGuideId).toBe(v1.id);
    const legacy = await project('legacy-say-what', { channelId: sw.id });
    expect((await rejection(resolveChannelConfig(db, legacy.id))).message).toMatch(/^Style guide v2: it cannot be read/);
    // Binding a project to the channel now is refused at once, not at its first stage.
    expect((await rejection(pinProjectGuide(db, legacy.id))).message).toMatch(/^Style guide v2: it cannot be read/);
    expect((await db.project.findUniqueOrThrow({ where: { id: legacy.id } })).channelGuideId).toBeNull();
  });

  it("a project keeps its format: a newer default format does not change it, a version without it cannot be adopted, a channel without it cannot be bound", async () => {
    const sw = await channel('say-what', 'Say What?');
    await version(sw.id, 1, { profile: { editorial: { formats: [ANTHOLOGY], defaultFormat: 'ANTHOLOGY' } } });
    const p = await project('anthology', { channelId: sw.id });
    await pinProjectGuide(db, p.id);
    // v2 makes single films the default but keeps the anthology: the project stays an anthology story.
    const v2 = await version(sw.id, 2, { profile: { editorial: { formats: [SINGLE_FILM, ANTHOLOGY], defaultFormat: 'SINGLE_FILM' } } });
    expect(await adoptLatestGuide(db, p.id, 'tester')).toMatchObject({ guide: { id: v2.id }, changed: true });
    expect(await resolveChannelConfig(db, p.id)).toMatchObject({ guide: { version: 2 }, format: { key: 'ANTHOLOGY' }, minutes: { min: 4, max: 7 } });
    // v3 drops the anthology: the project cannot adopt it.
    await version(sw.id, 3);
    expect((await rejection(adoptLatestGuide(db, p.id, 'tester'))).message).toMatch(/cannot adopt Say What\?'s guide v3: its format "ANTHOLOGY" is not one of the guide's formats \(SINGLE_FILM\)/);
    expect(await resolveChannelConfig(db, p.id)).toMatchObject({ guide: { version: 2 }, format: { key: 'ANTHOLOGY' } });

    // A project whose format the channel's newest version does not have cannot be bound to the channel.
    const he = await channel('history-economics', 'History & Economics');
    await version(he.id, 1);
    const story = await project('anthology-story', { channelId: he.id, format: 'ANTHOLOGY' });
    expect((await rejection(pinProjectGuide(db, story.id))).message).toMatch(/^Project anthology-story cannot be pinned to History & Economics's guide v1: its format "ANTHOLOGY" is not one of the guide's formats \(SINGLE_FILM\)/);
  });

  it("a pin must be one of the project's own channel's versions; a channel's configuration is its newest version unless one is named", async () => {
    const he = await channel('history-economics', 'History & Economics');
    const sw = await channel('say-what', 'Say What?');
    const heV1 = await version(he.id, 1);
    const swV1 = await version(sw.id, 1, { profile: { identity: { tagline: 'That Actually Happened.' } } });
    const crossed = await project('crossed', { channelId: he.id, channelGuideId: swV1.id });
    expect((await rejection(resolveChannelConfig(db, crossed.id))).message).toMatch(/pinned to a guide version that is not one of History & Economics's/);
    const orphan = await project('orphan', { channelGuideId: heV1.id });
    expect((await rejection(resolveChannelConfig(db, orphan.id))).message).toMatch(/belongs to no channel/);

    const swV2 = await version(sw.id, 2, { profile: { identity: { tagline: 'Newer' } } });
    expect(await channelConfigById(db, sw.id)).toMatchObject({ channel: { slug: 'say-what' }, guide: { id: swV2.id, version: 2 }, pinned: false, profile: { identity: { tagline: 'Newer' } } });
    expect(await rejection(channelConfigById(db, '01900000-0000-7000-8000-000000000000'))).toMatchObject({ httpStatus: 404 });
    // A channel without any guide version: no guide, the defaults (a render refuses it elsewhere).
    const bare = await channel('bare', 'Bare');
    expect(await channelConfigById(db, bare.id)).toMatchObject({ guide: null, profile: HISTORY_ECONOMICS_PROFILE });
  });
});
