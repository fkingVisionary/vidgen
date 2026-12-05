import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { EPISODE_ESCALATED, type AttentionSummary, type InboxView } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The "Needs you" queue's episode cards (V3) on a real database, through GET /api/inbox and its badge: a pitched
 * episode waiting for its stories to be picked is one card, a held one is one card with its sentence, a closed episode
 * or one of an archived channel makes none, and the badge counts them like any other card. Off without EPISODES_ENABLED.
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

async function start(episodes = true) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', EPISODES_ENABLED: episodes ? 'true' : 'false', QA_MODEL: 'checker-model' });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  const app = await buildApp(c);
  open.push({ app, c });
  const get = async <T>(url: string) => {
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return res.json<T>();
  };
  return { c, get };
}

const json = (v: unknown) => v as Prisma.InputJsonValue;

/** An episode of its own Say What? channel, made by the service and set to `status` (pitched by hand: no job runs). */
async function episode(c: AppContainer, slug: string, status: 'PITCHED' | 'COMMISSIONING' | 'DENIED', theme: string) {
  await createChannel(db, { slug, name: `Say What? (${slug})`, niche: 'True stories', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  const ep = await c.episodes!.pitch(slug, 'owner', { stories: 3 });
  await db.episode.update({ where: { id: ep.id }, data: { status, theme } });
  return ep;
}

/** Holds the episode as the Director does: its hold_reason, and the EPISODE_ESCALATED event at the same moment. */
async function hold(ep: { id: string; frameProjectId: string }, reason: string, choices: { action: string; label: string }[]) {
  const at = new Date();
  await db.episode.update({ where: { id: ep.id }, data: { holdReason: reason, heldAt: at } });
  await db.projectEvent.create({
    data: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED, message: reason, createdAt: at, data: json({ episodeId: ep.id, kind: 'budget', code: 'budget', key: `budget:${ep.id}`, status: 'COMMISSIONING', message: reason, choices }) },
  });
}

describe('the episode cards of the Needs-you queue', () => {
  it('one for a pitched episode, one for a held one, none for a closed one or one of an archived channel; the badge counts them', async () => {
    const s = await start();
    const pitched = await episode(s.c, 'say-what', 'PITCHED', 'Fixes that backfired');
    const held = await episode(s.c, 'say-what-held', 'COMMISSIONING', 'Money that stopped working');
    await hold(held, 'budget: The next story would pass the episode cap of $66', [{ action: 'CONTINUE', label: 'Go on (after raising the cap)' }]);
    await episode(s.c, 'say-what-denied', 'DENIED', 'Inventions nobody wanted');
    const archived = await episode(s.c, 'say-what-archived', 'PITCHED', 'Laws that backfired');
    await db.channel.update({ where: { id: archived.channelId }, data: { status: 'ARCHIVED' } });
    // Moving along on its own: nothing waits on the owner.
    await episode(s.c, 'say-what-working', 'COMMISSIONING', 'Maps that lied');

    const inbox = await s.get<InboxView>('/api/inbox');
    const cards = (inbox.cards ?? []).filter((c) => c.kind === 'GATE_1_EPISODE' || c.kind === 'EPISODE_HOLD');
    expect(cards.map((c) => [c.kind, c.subject.id, c.sentence, c.actions[0]?.href])).toEqual([
      ['EPISODE_HOLD', held.id, 'The next story would pass the episode cap of $66', `/episodes/${held.id}`],
      ['GATE_1_EPISODE', pitched.id, 'Your stories are ready to pick', `/episodes/${pitched.id}`],
    ]);
    expect(cards[1]).toMatchObject({ subject: { title: 'Fixes that backfired', href: `/episodes/${pitched.id}` }, channel: { slug: 'say-what' }, actions: [{ label: 'Pick the stories' }] });
    expect(inbox.attention?.count).toBe(inbox.cards?.length);
    const badge = await s.get<AttentionSummary>('/api/inbox/count');
    expect(badge.count).toBe(inbox.cards?.length);
    expect(badge.count).toBeGreaterThanOrEqual(2);
  });

  it('none while episodes are switched off', async () => {
    const on = await start();
    await episode(on.c, 'say-what', 'PITCHED', 'Fixes that backfired');
    const s = await start(false);
    const inbox = await s.get<InboxView>('/api/inbox');
    expect((inbox.cards ?? []).filter((c) => c.kind === 'GATE_1_EPISODE' || c.kind === 'EPISODE_HOLD')).toEqual([]);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe(inbox.cards?.length);
  });
});
