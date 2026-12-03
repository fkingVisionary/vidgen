import { HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_PROFILE, type InboxView } from '@docengine/core';
import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Publishing from the channel's profile (Stage 2B): Gate 2 offers the
 * channel's default privacy first and uses it when the person names none;
 * the default profile's is public, as before.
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
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai: new FakeStudioAI() } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, app, call };
}
type Studio = Awaited<ReturnType<typeof start>>;

/** The history channel (connected, its profile's default privacy `privacy` when given) and a packaged finished video of it. */
async function finished(s: Studio, privacy?: 'public' | 'unlisted' | 'private') {
  const { channelId } = await seedAnimationLibrary(db);
  if (privacy) {
    const profile = { ...HISTORY_ECONOMICS_PROFILE, publishing: { ...HISTORY_ECONOMICS_PROFILE.publishing, defaultPrivacy: privacy } };
    expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/profile`, { profile })).statusCode).toBe(200);
  }
  await db.channelConnection.upsert({ where: { channelId }, create: { channelId, provider: 'youtube', externalChannelId: 'UC1', externalTitle: 'History', refreshTokenEnc: 'sealed', scopes: 'upload' }, update: {} });
  const p = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await setProjectChannel(db, p.id, channelId);
  await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const asset = await db.mediaAsset.create({ data: { projectId: p.id, kind: 'RENDER', storageKey: `test/${p.id}.mp4`, mimeType: 'video/mp4', durationMs: 240_000 } });
  const render = await db.animationRender.create({ data: { projectId: p.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, maxCostUsd: 3, checksPassed: true } });
  await db.videoPackage.create({ data: { projectId: p.id, renderId: render.id, titles: ['The Tulip Crash That Never Happened'], description: 'd', chapters: [], tags: [] } });
  return p.id;
}

describe("Gate 2 offers and uses the channel's default privacy", () => {
  it('approves with the default profile’s privacy (public) when the person names none, as before', async () => {
    const s = await start();
    const id = await finished(s);
    const inbox = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inbox.videos.find((v) => v.projectId === id)!.defaultPrivacy).toBe('public');
    const res = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(res.statusCode).toBe(201);
    expect(res.json<{ privacy: string }>().privacy).toBe('public');
  });

  it("approves with the channel's default privacy when the person names none", async () => {
    const s = await start();
    const id = await finished(s, 'unlisted');
    const inbox = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inbox.videos.find((v) => v.projectId === id)!.defaultPrivacy).toBe('unlisted');
    const res = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(res.statusCode).toBe(201);
    expect(res.json<{ privacy: string }>().privacy).toBe('unlisted');
    expect((await db.publication.findFirstOrThrow({ where: { projectId: id } })).privacy).toBe('unlisted');
  });

  it('keeps the privacy the person chose', async () => {
    const s = await start();
    const id = await finished(s, 'private');
    const res = await s.call('POST', `/api/projects/${id}/publish`, { privacy: 'public' });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ privacy: string }>().privacy).toBe('public');
  });
});
