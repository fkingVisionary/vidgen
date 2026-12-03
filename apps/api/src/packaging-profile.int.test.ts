import { randomUUID } from 'node:crypto';
import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type VideoPackageView } from '@docengine/core';
import { seedAnimationLibrary } from '@docengine/animation';
import { PACKAGE_CHECK_TASK, PACKAGE_TASK, packageSystemPrompt } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Packaging from the channel's profile (Stage 2B) on the production wiring:
 * a channel with honest titles gets the honest-curiosity rules and an
 * independent pays-off check — a flagged title or thumbnail is never used by
 * default, and Gate 2 will not publish one the person did not pick; one
 * thumbnail per layout it allows (the mascot's only with its image), and the
 * person picks one. History & Economics packages as before: one call, one
 * thumbnail, the first title.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent' });
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, call };
}
type Studio = Awaited<ReturnType<typeof start>>;

const MASCOT_ASSET = randomUUID();

/** A channel with honest titles, three layouts (the mascot's from its brand asset) in its own colours. */
async function honestChannel(s: Studio) {
  const profile = {
    ...HISTORY_ECONOMICS_PROFILE,
    identity: { ...HISTORY_ECONOMICS_PROFILE.identity, descriptor: 'illustrated documentary entertainment channel of extraordinary true stories', tagline: 'That Actually Happened.', presenter: { castKey: 'say-what-presenter', name: 'The Say What? presenter' } },
    brand: { ...HISTORY_ECONOMICS_PROFILE.brand, assets: [{ role: 'mascot-master', key: 'mascot-master', assetId: MASCOT_ASSET, version: 1, licence: 'Owned by the channel', source: 'The brand pack (test)' }] },
    thumbnail: { layouts: ['subject-dominant', 'mascot-reaction', 'character-side'], background: '#0B0B0E', textFill: '#FFD700', textStroke: '#0B0B0E', accent: '#E53935', fontFamily: 'DejaVu Sans, sans-serif', maxWords: 4, mascot: 'optional' },
    publishing: { ...HISTORY_ECONOMICS_PROFILE.publishing, honestTitles: true },
  };
  const created = await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Say What?', niche: 'Extraordinary true stories', guide: { ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile } });
  expect(created.statusCode).toBe(201);
  return (await db.channel.findUniqueOrThrow({ where: { slug: 'say-what' } })).id;
}

/** The mascot's image, stored as the channel's brand asset names it. */
async function storeMascot(s: Studio, channelId: string) {
  const png = new Uint8Array(await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><circle cx="150" cy="120" r="100" fill="#FFD700"/><rect x="60" y="220" width="180" height="180" fill="#ffffff"/></svg>')).png().toBuffer());
  const storageKey = `channels/${channelId}/brand/mascot-master.png`;
  await s.c.providers.storage.put(storageKey, png, { contentType: 'image/png' });
  await db.mediaAsset.create({ data: { id: MASCOT_ASSET, channelId, kind: 'IMAGE', storageKey, mimeType: 'image/png', width: 300, height: 400 } });
}

/** A connected channel's finished video (no package yet). */
async function finished(s: Studio, channel: string, channelId: string) {
  await db.channelConnection.upsert({ where: { channelId }, create: { channelId, provider: 'youtube', externalChannelId: `UC-${channel}`, externalTitle: channel, refreshTokenEnc: 'sealed', scopes: 'upload' }, update: {} });
  const p = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4, channel }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const asset = await db.mediaAsset.create({ data: { projectId: p.id, kind: 'RENDER', storageKey: `test/${p.id}.mp4`, mimeType: 'video/mp4', durationMs: 240_000 } });
  await db.animationRender.create({ data: { projectId: p.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 3, checksPassed: true, report: { durationMs: 240_000, chapters: [{ sectionKey: '1', startMs: 0, firstWords: 'In 1637' }, { sectionKey: '2', startMs: 80_000, firstWords: 'Then' }, { sectionKey: '3', startMs: 160_000, firstWords: 'Today' }] } } });
  return p.id;
}

async function packaged(s: Studio, projectId: string) {
  const res = await s.call('POST', `/api/projects/${projectId}/package`);
  expect(res.statusCode).toBe(201);
  return res.json<VideoPackageView>();
}

describe("packaging from the channel's profile", () => {
  it('checks every title and the thumbnail against the script, never uses a flagged title, and offers a thumbnail per layout', async () => {
    const s = await start();
    const channelId = await honestChannel(s);
    const id = await finished(s, 'say-what', channelId);
    s.ai.payOffFailing = { T1: 'The video says the crash happened, only smaller than the legend.' };

    // Without the mascot's image stored, its layout is not drawn, and why is recorded.
    const first = await packaged(s, id);
    expect(first.thumbnails.map((t) => t.layout)).toEqual(['subject-dominant', 'character-side']);
    expect(first.skippedLayouts).toEqual([{ layout: 'mascot-reaction', reason: 'The mascot\'s brand asset "mascot-master" names an image that is not stored' }]);

    // The Packager was framed by the channel and given the honest-curiosity rules; the check was its own call.
    expect(s.ai.packageSystems[0]).toContain('THE CHANNEL\n- What it is: illustrated documentary entertainment channel of extraordinary true stories');
    expect(s.ai.packageSystems[0]).toContain('honest curiosity');
    expect(s.ai.payOffSystems[0]).toMatch(/^You check a YouTube video's packaging/);
    expect(s.ai.payOffPrompts[0]).toContain('- T1 (title): "The Tulip Crash That Never Happened"');
    expect(s.ai.calls[PACKAGE_CHECK_TASK]).toBe(1);

    await storeMascot(s, channelId);
    const pkg = await packaged(s, id);
    expect(pkg.thumbnails.map((t) => t.layout)).toEqual(['subject-dominant', 'mascot-reaction', 'character-side']);
    expect(pkg.skippedLayouts).toEqual([]);
    expect(pkg.payOffCheck).toMatchObject({ status: 'RAN', error: null });
    expect(pkg.payOffCheck!.items.map((i) => [i.kind, i.paysOff])).toEqual([
      ['title', false],
      ['title', true],
      ['title', true],
      ['thumbnail', true],
    ]);
    expect(pkg.payOffCheck!.items[0]!.reason).toBe('The video says the crash happened, only smaller than the legend.');
    // The flagged title is never the default; the first thumbnail is used until the person picks another.
    expect(pkg.defaultTitle).toBe('One Bulb for a Canal House');
    expect(pkg.thumbnailUrl).toBe(pkg.thumbnails[0]!.url);
    const image = await s.call('GET', pkg.thumbnails[1]!.url);
    expect([image.statusCode, image.headers['content-type']]).toEqual([200, 'image/png']);
    expect((await sharp(image.rawPayload).metadata()).width).toBe(1280);

    // The person picks the mascot's thumbnail; an unknown layout is refused.
    const picked = await s.call('PUT', `/api/packages/${pkg.id}/thumbnail`, { layout: 'mascot-reaction' });
    expect(picked.statusCode).toBe(200);
    expect(picked.json<VideoPackageView>()).toMatchObject({ chosenThumbnail: 'mascot-reaction', thumbnailUrl: pkg.thumbnails[1]!.url });
    expect((await s.call('PUT', `/api/packages/${pkg.id}/thumbnail`, { layout: 'nope' })).statusCode).toBe(409);
    expect((await s.call('PUT', `/api/packages/${randomUUID()}/thumbnail`, { layout: 'mascot-reaction' })).statusCode).toBe(404);

    // Gate 2 publishes with the first title that pays off, and the picked thumbnail.
    const published = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(published.statusCode).toBe(201);
    expect(published.json<{ title: string }>().title).toBe('One Bulb for a Canal House');
    const row = await db.videoPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    expect(row.thumbnailAssetId).toBe(pkg.thumbnails[1]!.url.split('/').pop());
  });

  it("draws the mascot only from a picture in the channel's own library; the check's own call is linked from the package", async () => {
    const s = await start();
    const channelId = await honestChannel(s);
    const id = await finished(s, 'say-what', channelId);
    // The asset the profile names is another channel's.
    const { channelId: other } = await seedAnimationLibrary(db);
    await storeMascot(s, other);
    const elsewhere = await packaged(s, id);
    expect(elsewhere.thumbnails.map((t) => t.layout)).toEqual(['subject-dominant', 'character-side']);
    expect(elsewhere.skippedLayouts).toEqual([{ layout: 'mascot-reaction', reason: 'The mascot\'s brand asset "mascot-master" names an asset that is not in the channel\'s library' }]);
    // The channel's own, but not a picture.
    await db.mediaAsset.update({ where: { id: MASCOT_ASSET }, data: { channelId, mimeType: 'video/mp4' } });
    const video = await packaged(s, id);
    expect(video.skippedLayouts).toEqual([{ layout: 'mascot-reaction', reason: 'The mascot\'s brand asset "mascot-master" is not a picture the thumbnail can use (video/mp4)' }]);
    // The pays-off check is its own ledger call, linked from the package's check (the package's providerCallId is the Packager's).
    const checkCall = await db.providerCall.findUniqueOrThrow({ where: { id: video.payOffCheck!.providerCallId! } });
    expect(checkCall.request).toMatchObject({ task: PACKAGE_CHECK_TASK });
    const row = await db.videoPackage.findUniqueOrThrow({ where: { id: video.id } });
    expect(row.providerCallId).not.toBe(checkCall.id);
  });

  it('when every title and the thumbnail are flagged, nothing is used by default and Gate 2 waits for the person to pick', async () => {
    const s = await start();
    const channelId = await honestChannel(s);
    await storeMascot(s, channelId);
    const id = await finished(s, 'say-what', channelId);
    s.ai.payOffFailing = { T1: 'Not in the video.', T2: 'The narration never gives the price.', T3: 'Nobody vanished.', TH: 'The video says it was not a scam.' };
    const pkg = await packaged(s, id);
    expect(pkg).toMatchObject({ defaultTitle: null, thumbnailUrl: null, chosenThumbnail: null });
    expect(pkg.thumbnails.every((t) => t.paysOff === false && t.reason === 'The video says it was not a scam.')).toBe(true);

    const refused = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect([refused.statusCode, refused.json<{ message: string }>().message]).toEqual([409, 'Every title failed the pays-off check: choose or write one']);
    // The person's own title is theirs to use; the thumbnail still waits for a pick.
    expect((await s.call('PUT', `/api/packages/${pkg.id}/title`, { title: 'The Tulip Trade, Told Straight' })).statusCode).toBe(200);
    const noThumb = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect([noThumb.statusCode, noThumb.json<{ message: string }>().message]).toEqual([409, "The thumbnail's words failed the pays-off check: choose a thumbnail anyway, or package again"]);
    expect((await s.call('PUT', `/api/packages/${pkg.id}/thumbnail`, { layout: 'character-side' })).statusCode).toBe(200);
    const ok = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(ok.statusCode).toBe(201);
    expect(ok.json<{ title: string }>().title).toBe('The Tulip Trade, Told Straight');
  });

  it('when the check cannot run, nothing is used by default (and the package is still made)', async () => {
    const s = await start();
    const channelId = await honestChannel(s);
    await storeMascot(s, channelId);
    const id = await finished(s, 'say-what', channelId);
    s.ai.payOffDown = true;
    const pkg = await packaged(s, id);
    expect(pkg.payOffCheck).toMatchObject({ status: 'FAILED', items: [] });
    expect(pkg.payOffCheck!.error).toMatch(/^The pays-off check could not run \(overloaded \(test\)\)/);
    expect(pkg).toMatchObject({ defaultTitle: null, thumbnailUrl: null });
    expect(pkg.thumbnails).toHaveLength(3);
    const refused = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(refused.json<{ message: string }>().message).toBe('The pays-off check could not run, so no title is used by default: choose or write one');
  });

  it('History & Economics packages as before: one call with the same instructions, one thumbnail, the first title', async () => {
    const s = await start();
    const { channelId } = await seedAnimationLibrary(db);
    const ref = (await db.channel.findUniqueOrThrow({ where: { id: channelId } })).slug;
    const id = await finished(s, ref, channelId);
    const pkg = await packaged(s, id);
    expect(s.ai.calls[PACKAGE_TASK]).toBe(1);
    expect(s.ai.calls[PACKAGE_CHECK_TASK]).toBeUndefined();
    expect(s.ai.packageSystems).toEqual([packageSystemPrompt()]);
    expect(s.ai.packagePrompts[0]).not.toContain('VERIFIED FACTS');
    expect(pkg).toMatchObject({ payOffCheck: null, defaultTitle: 'The Tulip Crash That Never Happened', chosenThumbnail: null, skippedLayouts: [] });
    expect(pkg.thumbnails).toEqual([{ layout: 'character-side', url: pkg.thumbnailUrl, text: 'IT WAS A SCAM', paysOff: null, reason: null }]);
    expect(pkg.chapters.map((c) => c.title)).toEqual(['Part 1', 'Part 2', 'Part 3']);
    const published = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(published.statusCode).toBe(201);
    expect(published.json<{ title: string }>().title).toBe('The Tulip Crash That Never Happened');
  });
});
