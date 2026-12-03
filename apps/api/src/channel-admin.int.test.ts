import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type ProjectDetailView } from '@docengine/core';
import { resolveChannelConfig } from '@docengine/channel';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Channel administration (Stage 2B): a channel is created from its profile
 * with every creative field stated (validated: nothing inherited from
 * History & Economics), and a project can be created for a channel, pinned
 * to its newest guide version from the start.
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

/** A new channel's guide: the history guide's look and rules, its own identity, every creative field stated. */
function sayWhatGuide() {
  const profile = {
    ...HISTORY_ECONOMICS_PROFILE,
    identity: { ...HISTORY_ECONOMICS_PROFILE.identity, descriptor: 'quick-fire illustrated story channel', tagline: 'Say what?!', audience: 'curious adults' },
    publishing: { ...HISTORY_ECONOMICS_PROFILE.publishing, categoryId: '24', defaultPrivacy: 'unlisted' as const, disclosureLine: 'Illustrated with AI-assisted tools; every story is sourced below.' },
  };
  return { ...historyEconomicsGuide('2026-12-01T00:00:00.000Z'), profile };
}

describe('POST /api/channels', () => {
  it('creates a channel with its first guide version, its profile as stated', async () => {
    const s = await start();
    const res = await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Say What?', niche: 'Strange true stories', guide: sayWhatGuide() });
    expect(res.statusCode).toBe(201);
    const created = res.json<{ channelSlug: string; version: number; content: { profile: typeof HISTORY_ECONOMICS_PROFILE } }>();
    expect(created).toMatchObject({ channelSlug: 'say-what', version: 1 });
    expect(created.content.profile.identity.descriptor).toBe('quick-fire illustrated story channel');
    expect(created.content.profile.publishing).toMatchObject({ categoryId: '24', defaultPrivacy: 'unlisted' });
    const channels = (await s.call('GET', '/api/channels')).json<{ slug: string; guideVersion: number | null; niche: string | null }[]>();
    expect(channels.find((ch) => ch.slug === 'say-what')).toMatchObject({ guideVersion: 1, niche: 'Strange true stories' });
  });

  it('refuses a profile whose creative fields are not all stated, a bad slug, and a slug taken', async () => {
    const s = await start();
    const guide = sayWhatGuide();
    const { disclosureLine: _omitted, ...publishing } = guide.profile.publishing;
    const unstated = await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Say What?', guide: { ...guide, profile: { ...guide.profile, publishing } } });
    expect(unstated.statusCode).toBe(400);
    expect(unstated.body).toMatch(/disclosureLine/);
    expect((await s.call('POST', '/api/channels', { slug: 'Say What', name: 'Say What?', guide })).statusCode).toBe(400);
    expect((await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Say What?', guide })).statusCode).toBe(201);
    const again = await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Another', guide });
    expect(again.statusCode).toBe(409);
    expect(await db.channel.count({ where: { slug: 'say-what' } })).toBe(1);
  });

  it('the same slug asked for at once: one channel, the others a conflict (never a server error)', async () => {
    const s = await start();
    const guide = sayWhatGuide();
    const all = await Promise.all([1, 2, 3, 4].map((n) => s.call('POST', '/api/channels', { slug: 'say-what', name: `Say What? ${n}`, guide })));
    expect(all.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409]);
    for (const r of all.filter((x) => x.statusCode === 409)) expect(r.json<{ message: string }>().message).toBe('A channel "say-what" already exists');
    expect(await db.channel.count({ where: { slug: 'say-what' } })).toBe(1);
  });
});

describe('a project created for a channel', () => {
  it('is in the channel and pinned to its newest guide version from the start', async () => {
    const s = await start();
    expect((await s.call('POST', '/api/channels', { slug: 'say-what', name: 'Say What?', guide: sayWhatGuide() })).statusCode).toBe(201);
    const res = await s.call('POST', '/api/projects', { ...tulipInput, channel: 'say-what' });
    expect(res.statusCode).toBe(201);
    const project = res.json<ProjectDetailView>();
    const row = await db.project.findUniqueOrThrow({ where: { id: project.id }, include: { channel: true } });
    expect(row.channel?.slug).toBe('say-what');
    expect(row.channelGuideId).not.toBeNull();
    const config = await resolveChannelConfig(db, project.id);
    expect(config).toMatchObject({ pinned: true, guide: { version: 1 } });
    expect(config.profile.identity.descriptor).toBe('quick-fire illustrated story channel');
    // A guide version made later does not move it: it was pinned at creation.
    const next = { profile: { ...sayWhatGuide().profile, identity: { ...sayWhatGuide().profile.identity, descriptor: 'a later descriptor' } } };
    expect((await s.call('PUT', '/api/channels/say-what/profile', next)).statusCode).toBe(200);
    expect((await resolveChannelConfig(db, project.id)).guide?.version).toBe(1);
  });

  it('is not created at all for a channel that does not exist; one without a channel is as before', async () => {
    const s = await start();
    const missing = await s.call('POST', '/api/projects', { ...tulipInput, channel: 'nowhere' });
    expect(missing.statusCode).toBe(404);
    expect(await db.project.count()).toBe(0);
    const plain = await s.call('POST', '/api/projects', tulipInput);
    expect(plain.statusCode).toBe(201);
    const row = await db.project.findUniqueOrThrow({ where: { id: plain.json<{ id: string }>().id } });
    expect(row).toMatchObject({ channelId: null, channelGuideId: null });
  });
});
