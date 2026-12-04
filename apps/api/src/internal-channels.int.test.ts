import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HIDDEN_ARCHIVED_HEADER, HIDDEN_INTERNAL_HEADER, HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type ChannelView, type InboxView } from '@docengine/core';
import { BENCH_CHANNEL, SAY_WHAT_BENCH_CHANNEL, createChannel, runLookBench, seedAnimationLibrary } from '@docengine/animation';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Internal channels (dashboard package S2, the audit's F2): the look bench's
 * own channels are marked internal by the code that makes them, a channel
 * made before the column is marked on the bench's next run, and an internal
 * channel is never in the owner's list or inbox. A person cannot make a
 * channel internal, flip one, or change an internal channel's status.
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
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, app, call };
}

const guide = () => ({ ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile: { ...HISTORY_ECONOMICS_PROFILE, identity: { ...HISTORY_ECONOMICS_PROFILE.identity, descriptor: 'a test channel', tagline: 'Test.', audience: 'testers' } } });

/** The bench up to its cast (no render, no judge), on MOCK providers. */
async function bench(profile: 'history-economics' | 'say-what') {
  const outDir = await mkdtemp(join(tmpdir(), 'bench-internal-test-'));
  try {
    await runLookBench({ db, providers: createProviders(ALL_MOCK), outDir, profile, until: 'cast', width: 320, height: 180 });
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

describe('the look bench marks its channels internal', () => {
  it('makes them internal, paused at L0, and they are in neither the list nor the inbox', { timeout: 240_000 }, async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    await bench('history-economics');
    await bench('say-what');

    for (const slug of [BENCH_CHANNEL, SAY_WHAT_BENCH_CHANNEL]) {
      expect(await db.channel.findUniqueOrThrow({ where: { slug } })).toMatchObject({ internal: true, status: 'PAUSED', autonomyLevel: 'L0' });
    }
    // The owner's list: their channel only, with a count of the two left out.
    const list = await s.call('GET', '/api/channels');
    expect(list.json<{ slug: string }[]>().map((c) => c.slug)).toEqual([HISTORY_ECONOMICS_CHANNEL.slug]);
    expect(list.headers[HIDDEN_INTERNAL_HEADER]).toBe('2');
    expect(list.headers[HIDDEN_ARCHIVED_HEADER]).toBe('0');
    // Asked for, they are returned, and say what they are.
    const all = (await s.call('GET', '/api/channels?include=internal')).json<{ slug: string; internal: boolean }[]>();
    expect(all.map((c) => [c.slug, c.internal])).toEqual([[HISTORY_ECONOMICS_CHANNEL.slug, false], [BENCH_CHANNEL, true], [SAY_WHAT_BENCH_CHANNEL, true]]); // by name
    // One channel is read by its ref whatever it is (the bench's own page).
    expect((await s.call('GET', `/api/channels/${BENCH_CHANNEL}`)).json<ChannelView>()).toMatchObject({ internal: true, status: 'PAUSED', archiveBlockers: [] });

    // The inbox never shows an internal channel's ideas or batches.
    const benchChannel = await db.channel.findUniqueOrThrow({ where: { slug: BENCH_CHANNEL } });
    const batch = await db.ideaBatch.create({ data: { channelId: benchChannel.id, requested: 1, requestedBy: 'test', status: 'SUCCEEDED', pitched: 1 } });
    await db.channelIdea.create({ data: { channelId: benchChannel.id, batchId: batch.id, title: 'A bench idea', hook: 'A hook that is long enough.', premise: 'A premise that is long enough to be one.', angle: 'An angle', evidenceNotes: 'Notes', scores: {}, score: 9, targetMinutesMin: 8, targetMinutesMax: 15 } });
    const inbox = (await s.call('GET', '/api/inbox')).json<InboxView>();
    expect(inbox.ideas).toEqual([]);
    expect(inbox.batches).toEqual([]);
  });

  it('marks a bench channel made before the column on its next run', { timeout: 240_000 }, async () => {
    // As the bench made it before this release: its slug, paused at L0, not internal.
    const made = await createChannel(db, { slug: BENCH_CHANNEL, name: 'Look benchmark', niche: 'The look benchmark fixture (not a production channel)', guide: historyEconomicsGuide('2026-12-01T00:00:00.000Z') }, 'bench');
    await db.channel.update({ where: { id: made.channelId }, data: { status: 'PAUSED' } });
    expect((await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).internal).toBe(false);
    await bench('history-economics');
    expect(await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).toMatchObject({ internal: true, status: 'PAUSED', autonomyLevel: 'L0' });
  });
});

describe('a person', () => {
  it('cannot make a channel internal: the create route drops the key', async () => {
    const s = await start();
    const res = await s.call('POST', '/api/channels', { slug: 'sneaky', name: 'Sneaky', internal: true, guide: guide() });
    expect(res.statusCode, res.body).toBe(201);
    expect((await db.channel.findUniqueOrThrow({ where: { slug: 'sneaky' } })).internal).toBe(false);
    expect((await s.call('GET', '/api/channels')).json<{ slug: string; internal: boolean }[]>()).toEqual([expect.objectContaining({ slug: 'sneaky', internal: false })]);
  });

  it('cannot flip one: no route takes the key, and code alone makes an internal channel', async () => {
    const s = await start();
    await seedAnimationLibrary(db);
    const H = HISTORY_ECONOMICS_CHANNEL.slug;
    // The routes that write a channel's row or guide refuse the key (strict bodies) or drop it; none changes the column.
    expect((await s.call('PUT', `/api/channels/${H}/status`, { status: 'PAUSED', internal: true })).statusCode).toBe(400);
    expect((await s.call('PUT', `/api/channels/${H}/autonomy`, { level: 'L0', internal: true })).statusCode).toBe(400);
    await s.call('PUT', `/api/channels/${H}/length`, { targetMinutesMin: 9, targetMinutesMax: 11, internal: true });
    await s.call('PUT', `/api/channels/${H}/profile`, { profile: HISTORY_ECONOMICS_PROFILE, internal: true });
    expect((await db.channel.findUniqueOrThrow({ where: { slug: H } })).internal).toBe(false);

    const made = await createChannel(db, { slug: 'a-tool', name: 'A tool', guide: guide() }, 'code', { internal: true });
    expect((await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).internal).toBe(true);
    await s.call('PUT', '/api/channels/a-tool/length', { targetMinutesMin: 9, targetMinutesMax: 11, internal: false });
    expect((await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).internal).toBe(true);
  });

  it("cannot change an internal channel's status: its tool keeps it", async () => {
    const s = await start();
    const made = await createChannel(db, { slug: 'a-tool', name: 'A tool', guide: guide() }, 'code', { internal: true });
    for (const status of ['PAUSED', 'ARCHIVED']) {
      const res = await s.call('PUT', '/api/channels/a-tool/status', { status });
      expect(res.statusCode).toBe(409);
      expect(res.json<{ message: string }>().message).toBe("A tool is an internal channel (a tool's own): its status is not changed here");
    }
    expect(await db.channel.findUniqueOrThrow({ where: { id: made.channelId } })).toMatchObject({ status: 'ACTIVE', internal: true });
    expect(await db.channelStatusChange.count()).toBe(0);
    // Nor is an owner's channel folded into one.
    await seedAnimationLibrary(db);
    const fold = await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/status`, { status: 'ARCHIVED', foldedInto: 'a-tool' });
    expect(fold.statusCode).toBe(409);
    expect(fold.json<{ message: string }>().message).toBe('History & Economics cannot be folded into A tool: it is an internal channel');
  });
});
