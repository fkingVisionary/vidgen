import { randomUUID } from 'node:crypto';
import { createChannel } from '@docengine/animation';
import { EpisodeSettings, historyEconomicsGuide } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { assertStudioBinding, tokenHash } from './studio-binding.ts';
import { createRehearsalChannel } from './studio-plan-sandbox.ts';

const db = useTestDatabase();
const preview = '/api/studio/engine-plan/preview';
const confirm = '/api/studio/engine-plan/import';
const owner = randomUUID();
const producer = randomUUID();
const parts = ['West pier', 'Night train', 'First frost', 'Empty cabin', 'Final signal']
  .map((title, index) => ({ title, seconds: 340 + index * 10 }));
const plan = { schema: 'studio.plan.v1', structure: 'anthology', minutes: 30, parts };
const film = { ...plan, structure: 'single', parts: [{ title: 'West pier', seconds: 1800 }] };
let app: FastifyInstance;
let c: AppContainer;
async function setup(kind = 'owner', episodes = true) {
  const env = parseEnv({
    NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL!, WEB_DIST_DIR: '/no-engine-build',
    STUDIO_AUTH: 'accounts', STUDIO_KIND: kind, STUDIO_ID: kind + '-studio',
    STUDIO_BOOTSTRAP_EMAIL: 'owner@example.test', STUDIO_BOOTSTRAP_TOKEN: randomUUID(),
    EPISODES_ENABLED: String(episodes), QA_MODEL: 'checker-model',
  });
  await assertStudioBinding(db, env);
  for (const [id, role] of [[owner, 'OWNER'], [producer, 'PRODUCER']] as const) {
    await db.studioMember.create({ data: {
      id, role, name: role, email: role.toLowerCase() + '@example.test', passwordHash: 'unused',
      sessions: { create: { expiresAt: new Date(Date.now() + 3600_000), tokenHash: tokenHash(id) } },
    } });
  }
  c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  app = await buildApp(c);
  await app.ready();
}
afterEach(async () => { await app?.close(); await c?.close(); });
const post = (url: string, payload: object, who: string = owner, member = who) => app.inject({
  method: 'POST', url, payload, headers: { cookie: 'studio=' + who, 'x-studio-action': '1', 'x-studio-member': member },
});
async function ok(url: string, payload: object) {
  const res = await post(url, payload);
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

describe('owner import from a portable plan', () => {
  it('pins one five-story draft and holds discovery even during a Director sweep until the owner acts', async () => {
    await setup();
    const { channel } = await createRehearsalChannel(db);
    const request = { plan, channelId: channel.channelId, capCents: 2000 };
    const first = await ok(preview, request);
    expect(first).toMatchObject({ plan, channel: { id: channel.channelId, guideVersion: 1 }, capCents: 1200, existing: null });
    expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(await db.project.count()).toBe(0);
    const lower = { ...request, capCents: 700 };
    const checked = await ok(preview, lower);
    expect(checked.capCents).toBe(700);
    const body = { ...request, confirm: true, digest: first.digest };
    const [one, two] = await Promise.all([ok(confirm, body), ok(confirm, body)]);
    expect(two).toEqual(one);
    expect((await post(confirm, { ...lower, digest: checked.digest, confirm: true })).statusCode).toBe(409);
    expect(one).toEqual({ kind: 'anthology', id: expect.any(String), href: '/episodes/' + one.id });
    expect((await ok(preview, request)).existing).toEqual(one);
    expect(await db.studioEngineImport.count()).toBe(1);
    const episode = await db.episode.findUniqueOrThrow({ where: { id: one.id } });
    expect(episode).toMatchObject({ status: 'PITCHING', storiesTarget: 5, channelGuideId: channel.guideId, holdReason: expect.stringContaining('imported titles') });
    expect(Number(episode.episodeCapUsd)).toBe(12);
    expect(EpisodeSettings.parse(episode.settings)).toMatchObject({
      named: parts.map(p => p.title), runtimeMinutes: { min: 30, max: 30 },
      brief: expect.stringContaining('340, 350, 360, 370, 380'),
    });
    const receipt = await db.studioEngineImport.findUniqueOrThrow({ where: { projectId: episode.frameProjectId } });
    expect(receipt.seconds).toEqual(parts.map(p => p.seconds));
    expect(await c.director!.advance(one.id, 'sweep')).toMatchObject({ outcome: 'HELD', actions: 0 });
    expect(await db.job.count()).toBe(0);
    const page = await app.inject({ url: '/api/episodes/' + one.id, headers: { cookie: 'studio=' + owner } });
    expect(page.json()).toMatchObject({
      asked: parts.map(p => p.title), openHold: { code: 'engine-plan', atGate1: false, choices: [{ action: 'CONTINUE', label: 'Start discovery' }] },
    });
    const resume = '/api/episodes/' + one.id + '/resume';
    expect((await post(resume, { action: 'CONTINUE' }, producer)).statusCode).toBe(403);
    expect((await db.episode.findUniqueOrThrow({ where: { id: one.id } })).holdReason).toBe(episode.holdReason);
    c.director!.stop();
    await ok(resume, { action: 'CONTINUE' });
    expect((await db.episode.findUniqueOrThrow({ where: { id: one.id } })).holdReason).toBeNull();
  });

  it('creates one native IDEA for a film without a job, even when episodes are disabled', async () => {
    await setup('owner', false);
    const channel = await createChannel(db, {
      slug: 'history-film', name: 'History film', niche: 'History', guide: historyEconomicsGuide('2026-12-01T00:00:00.000Z'),
    }, 'test');
    const request = { plan: film, channelId: channel.channelId };
    expect((await post(preview, { ...request, capCents: 500 })).statusCode).toBe(400);
    expect((await post(preview, { ...request, plan, capCents: 500 })).statusCode).toBe(409);
    const first = await ok(preview, request);
    expect(first.capCents).toBeNull();
    const body = { ...request, digest: first.digest, confirm: true };
    const result = await ok(confirm, body);
    expect(await ok(confirm, body)).toEqual(result);
    expect(result).toEqual({ kind: 'film', id: expect.any(String), href: '/projects/' + result.id });
    expect(await db.project.findMany()).toMatchObject([{
      id: result.id, channelGuideId: channel.guideId, kind: 'FILM', status: 'IDEA', title: 'West pier',
      targetMinutesMin: 30, targetMinutesMax: 30, targetMinutesExplicit: true,
    }]);
    expect(await db.episode.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('rejects private fields, unsupported plans, crossed sessions and outdated confirmation without writing', async () => {
    await setup();
    const { channel } = await createRehearsalChannel(db);
    const request = { plan, channelId: channel.channelId, capCents: 2000 };
    expect((await post(preview, request, producer)).statusCode).toBe(403);
    expect((await post(preview, request, owner, producer)).statusCode).toBe(403);
    for (const invalid of [
      { ...plan, script: 'Private' }, { ...plan, parts: parts.map(p => ({ ...p, narration: 'Private' })) },
      { ...plan, minutes: 31 }, { ...plan, structure: 'chapters' },
    ]) {
      const res = await post(preview, { ...request, plan: invalid });
      expect(res.statusCode, res.body).toBe(400);
      expect(res.body).not.toContain('Private');
    }
    expect((await post(preview, { plan, channelId: channel.channelId })).statusCode).toBe(400);
    expect((await post(preview, { plan: film, channelId: channel.channelId })).statusCode).toBe(409);
    const { digest } = await ok(preview, request);
    const body = { ...request, digest, confirm: true };
    expect((await post(confirm, { ...body, confirm: false })).statusCode).toBe(400);
    expect((await post(confirm, { ...body, capCents: 1900 })).statusCode).toBe(409);
    expect((await post(confirm, { ...body, plan: { ...plan, parts: [...parts].reverse() } })).statusCode).toBe(409);
    await db.channel.update({ where: { id: channel.channelId }, data: { name: 'Changed channel' } });
    expect((await post(confirm, body)).statusCode).toBe(409);
    await db.studioBinding.update({ where: { slot: 1 }, data: { kind: 'customer' } });
    expect((await post(preview, request)).statusCode).toBe(403);
    expect(await db.project.count()).toBe(0);
    expect(await db.studioEngineImport.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });

  it('does not register either endpoint in a customer workspace, even for the owner', async () => {
    await setup('customer', false);
    for (const url of [preview, confirm]) expect((await post(url, { plan })).statusCode).toBe(404);
  });
});
