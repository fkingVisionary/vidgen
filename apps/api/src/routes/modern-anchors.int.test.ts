import type { ModernAnchorsPage, ModernAnchorsPickedView } from '@docengine/core';
import { MODERN_FIGURES, MODERN_PLACES, getEffectiveGuide, seedSayWhat } from '@docengine/animation';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * The channel page's modern samples (MODERN-1, SW-043) against a real
 * database and the MOCK providers: a seeded Say What? draws its people and
 * places of today in the background (kept as library images of the channel),
 * one draw at a time; the owner's pick of one person and one place is a new
 * guide version that a story in progress on the version before moves to, and
 * a story already approved does not; a pick of the wrong kind, of another
 * channel's picture, or of the pair already in use is refused.
 */

const db = useTestDatabase();

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  const r = await seedSayWhat(db, c.providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
  if (r.skipped) throw new Error(`The seed was skipped: ${r.reason}`);
  return { c, app: await buildApp(c) };
}

type App = Awaited<ReturnType<typeof start>>['app'];

const read = async (app: App): Promise<ModernAnchorsPage> => {
  const res = await app.inject({ method: 'GET', url: '/api/channels/say-what/modern-anchors' });
  expect(res.statusCode).toBe(200);
  return res.json<ModernAnchorsPage>();
};

/** Waits for the running draw to end (MOCK pictures take no time). */
async function drawn(app: App): Promise<ModernAnchorsPage> {
  for (let i = 0; i < 200; i++) {
    const page = await read(app);
    if (!page.drawing) return page;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('The draw did not end');
}

describe('modern samples', () => {
  it('draws people and places of today, one draw at a time, and keeps them as the channel’s library images', async () => {
    const { app } = await start();
    const before = await read(app);
    expect(before).toMatchObject({ hasAnchors: true, recentYears: 50, chosen: { character: null, set: null }, candidates: [], drawing: null, last: null });
    const started = await app.inject({ method: 'POST', url: '/api/channels/say-what/modern-anchors/draw' });
    expect(started.statusCode).toBe(202);
    expect(started.json<ModernAnchorsPage>().drawing).not.toBeNull();
    const again = await app.inject({ method: 'POST', url: '/api/channels/say-what/modern-anchors/draw' });
    expect(again.statusCode).toBe(409);
    const page = await drawn(app);
    expect(page.last?.error).toBeNull();
    expect(page.last?.result?.kept).toHaveLength(MODERN_FIGURES.length + MODERN_PLACES.length);
    expect(page.candidates.filter((x) => x.anchor === 'character').map((x) => x.label).sort()).toEqual(MODERN_FIGURES.map((f) => f.label).sort());
    expect(page.candidates.filter((x) => x.anchor === 'set').map((x) => x.label).sort()).toEqual(MODERN_PLACES.map((f) => f.label).sort());
    for (const x of page.candidates) {
      expect(x).toMatchObject({ url: `/api/media/${x.assetId}`, mock: true, chosen: false });
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: x.assetId } });
      expect(asset).toMatchObject({ channelId: page.channel.id, projectId: null, kind: 'IMAGE', mimeType: 'image/png' });
      const served = await app.inject({ method: 'GET', url: x.url });
      expect(served.statusCode).toBe(200);
    }
    // A place is asked for as a story's set is (KI-607): the place first, in the style-only words that say nobody is
    // in it, never the look's figure words ("giant round heads"), which drew a person into every modern place.
    for (const x of page.candidates.filter((c) => c.anchor === 'set')) {
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: x.assetId } });
      const prompt = String((asset.metadata as { prompt?: unknown }).prompt);
      expect(prompt).toMatch(/^background scene of ONE place: /);
      expect(prompt).toContain('Nobody is in the place, not even small or far away');
      expect(prompt).toContain('Drawn in the reference');
      expect(prompt).not.toMatch(/round heads|stick-thin/i);
    }
    // Nothing is chosen by a draw, and the guide is as it was.
    expect(page.chosen).toEqual({ character: null, set: null });
    expect(page.guideVersion).toBe(before.guideVersion);
    await app.close();
  });

  it('makes the pick a new guide version that the stories in progress move to', async () => {
    const { app } = await start();
    await app.inject({ method: 'POST', url: '/api/channels/say-what/modern-anchors/draw' });
    const page = await drawn(app);
    const person = page.candidates.find((x) => x.anchor === 'character')!;
    const place = page.candidates.find((x) => x.anchor === 'set')!;
    const guide = await getEffectiveGuide(db, 'say-what');
    const pin = { channelId: guide.channelId, channelGuideId: guide.guideId };
    const inProgress = await db.project.create({ data: { slug: 'stockholm-2009', title: 'Stockholm, 2009', topic: 'Stockholm, September 2009', status: 'STORYBOARD_APPROVED', ...pin } });
    const approved = await db.project.create({ data: { slug: 'done-story', title: 'Done', topic: 'Paris, 1999', status: 'APPROVED', ...pin } });

    const wrongKind = await app.inject({ method: 'PUT', url: '/api/channels/say-what/modern-anchors', payload: { character: place.assetId, set: place.assetId } });
    expect(wrongKind.statusCode).toBe(409);
    const notASample = await app.inject({ method: 'PUT', url: '/api/channels/say-what/modern-anchors', payload: { character: guide.content.visualStyle.anchors.character, set: place.assetId } });
    expect(notASample.statusCode).toBe(409);

    const res = await app.inject({ method: 'PUT', url: '/api/channels/say-what/modern-anchors', payload: { character: person.assetId, set: place.assetId } });
    expect(res.statusCode).toBe(200);
    const picked = res.json<ModernAnchorsPickedView>();
    expect(picked).toMatchObject({ guideVersion: guide.version + 1, projects: 1, episodes: 0 });
    expect(picked.page.chosen).toEqual({ character: person.assetId, set: place.assetId });
    expect(picked.page.candidates.filter((x) => x.chosen).map((x) => x.assetId).sort()).toEqual([person.assetId, place.assetId].sort());

    const newest = await getEffectiveGuide(db, 'say-what');
    expect(newest.version).toBe(guide.version + 1);
    expect(newest.content.visualStyle.modernAnchors).toEqual({ character: person.assetId, set: place.assetId });
    // The channel's own anchors, and everything else of the version, are as they were.
    expect({ ...newest.content, visualStyle: { ...newest.content.visualStyle, modernAnchors: guide.content.visualStyle.modernAnchors } }).toEqual(guide.content);
    expect((await db.project.findUniqueOrThrow({ where: { id: inProgress.id } })).channelGuideId).toBe(newest.guideId);
    expect((await db.project.findUniqueOrThrow({ where: { id: approved.id } })).channelGuideId).toBe(guide.guideId);
    const event = await db.projectEvent.findFirst({ where: { projectId: inProgress.id }, orderBy: { createdAt: 'desc' } });
    expect(event?.message).toContain(`to v${newest.version}`);

    const same = await app.inject({ method: 'PUT', url: '/api/channels/say-what/modern-anchors', payload: { character: person.assetId, set: place.assetId } });
    expect(same.statusCode).toBe(409);
    await app.close();
  });

  it('answers 404 for an unknown channel', async () => {
    const { app } = await start();
    expect((await app.inject({ method: 'GET', url: '/api/channels/no-such-channel/modern-anchors' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/channels/no-such-channel/modern-anchors/draw' })).statusCode).toBe(404);
    await app.close();
  });
});
