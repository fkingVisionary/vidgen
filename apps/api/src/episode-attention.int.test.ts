import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { EPISODE_ESCALATED, EPISODE_MORE_ASKED, type AttentionSummary, type InboxView } from '@docengine/core';
import { EPISODE_NAMED_STORIES } from '@docengine/judge';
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
 * episode waiting for its stories to be picked is one card, a held one is one card with its sentence in the owner's
 * words, a closed episode or one of an archived channel makes none, nor does one with work in progress (a story the
 * owner named looked for again, more stories being found), nor a paused channel's pitched one (its holds still do);
 * the badge counts them like any other card. Off without EPISODES_ENABLED.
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
async function episode(c: AppContainer, slug: string, status: 'PITCHED' | 'COMMISSIONING' | 'DENIED' | 'AWAITING_APPROVAL' | 'APPROVED' | 'PUBLISHED', theme: string) {
  await createChannel(db, { slug, name: `Say What? (${slug})`, niche: 'True stories', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  const ep = await c.episodes!.pitch(slug, 'owner', { stories: 3 });
  await db.episode.update({ where: { id: ep.id }, data: { status, theme } });
  return ep;
}

/** Holds the episode as the Director does: its hold_reason, and the EPISODE_ESCALATED event at the same moment. */
async function hold(ep: { id: string; frameProjectId: string }, message: string, choices: { action: string; label: string; candidateKey?: string }[]) {
  const at = new Date();
  await db.episode.update({ where: { id: ep.id }, data: { holdReason: `budget: ${message}`, heldAt: at } });
  await db.projectEvent.create({
    data: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED, message, createdAt: at, data: json({ episodeId: ep.id, kind: 'budget', code: 'budget', key: `budget:${ep.id}`, status: 'COMMISSIONING', message, choices }) },
  });
}

const BUDGET = 'The episode\'s budget does not cover K4 "The Paper Mark": committing 22 USD would take the episode over its cap (60 of 66 USD committed)';
const OWNER_BUDGET = 'There is not enough left in this episode’s budget to start “The Paper Mark”. It needs to be at least $82 to start it.';

describe('the episode cards of the Needs-you queue', () => {
  it('one for a pitched episode, one for a held one, none for a closed one or one of an archived channel; the badge counts them', async () => {
    const s = await start();
    const pitched = await episode(s.c, 'say-what', 'PITCHED', 'Fixes that backfired');
    const held = await episode(s.c, 'say-what-held', 'COMMISSIONING', 'Money that stopped working');
    await hold(held, BUDGET, [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }]);
    await episode(s.c, 'say-what-denied', 'DENIED', 'Inventions nobody wanted');
    const archived = await episode(s.c, 'say-what-archived', 'PITCHED', 'Laws that backfired');
    await db.channel.update({ where: { id: archived.channelId }, data: { status: 'ARCHIVED' } });
    // Moving along on its own: nothing waits on the owner.
    await episode(s.c, 'say-what-working', 'COMMISSIONING', 'Maps that lied');

    const inbox = await s.get<InboxView>('/api/inbox');
    const cards = (inbox.cards ?? []).filter((c) => c.kind === 'GATE_1_EPISODE' || c.kind === 'EPISODE_HOLD');
    expect(cards.map((c) => [c.kind, c.subject.id, c.sentence, c.actions[0]?.href])).toEqual([
      ['EPISODE_HOLD', held.id, OWNER_BUDGET, `/episodes/${held.id}`],
      ['GATE_1_EPISODE', pitched.id, 'Your stories are ready to pick', `/episodes/${pitched.id}`],
    ]);
    expect(cards[1]).toMatchObject({ label: 'A new episode: pick its stories', subject: { title: 'Fixes that backfired', href: `/episodes/${pitched.id}` }, channel: { slug: 'say-what' }, actions: [{ label: 'Pick the stories' }] });
    expect(inbox.attention?.count).toBe(inbox.cards?.length);
    const badge = await s.get<AttentionSummary>('/api/inbox/count');
    expect(badge.count).toBe(inbox.cards?.length);
    expect(badge.count).toBeGreaterThanOrEqual(2);
  });

  it("none while there is work in progress, nor for a paused channel waiting to be picked; a paused channel's hold still asks", async () => {
    const s = await start();
    // A story the owner named is looked for again: nothing to answer, nothing to pick yet.
    const looking = await episode(s.c, 'say-what-looking', 'PITCHED', 'Fixes that backfired');
    await db.projectEvent.create({
      data: {
        projectId: looking.frameProjectId,
        type: EPISODE_NAMED_STORIES,
        message: 'named stories',
        data: json({ episodeId: looking.id, stories: [{ named: 1, line: "Diocletian's price edict, 301 AD", status: 'LOOKING', key: null, swapped: false, why: 'a search for it found nothing', lookedAgain: true }] }),
      },
    });
    // More stories the owner asked for are being found (no job yet, then its job queued): Start waits for them.
    const more = await episode(s.c, 'say-what-more', 'PITCHED', 'Money that stopped working');
    const ask = await db.projectEvent.create({ data: { projectId: more.frameProjectId, type: EPISODE_MORE_ASKED, message: 'more', data: json({ episodeId: more.id, count: 4, requested: 4, note: null, held: null, by: 'owner' }) } });
    // A paused channel: its pitched episode cannot be started, its held one is asked about.
    const paused = await episode(s.c, 'say-what-paused', 'PITCHED', 'Laws that backfired');
    const pausedHeld = await episode(s.c, 'say-what-paused-held', 'COMMISSIONING', 'Inventions nobody wanted');
    await hold(pausedHeld, BUDGET, [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }]);
    await db.channel.updateMany({ where: { slug: { in: ['say-what-paused', 'say-what-paused-held'] } }, data: { status: 'PAUSED' } });

    const ids = async () =>
      ((await s.get<InboxView>('/api/inbox')).cards ?? []).filter((c) => c.kind === 'GATE_1_EPISODE' || c.kind === 'EPISODE_HOLD').map((c) => [c.kind, c.subject.id]);
    expect(await ids()).toEqual([['EPISODE_HOLD', pausedHeld.id]]);
    // The ask's job queued: still finding; once it has ended, the stories can be picked.
    const job = await db.job.create({ data: { projectId: more.frameProjectId, type: 'EPISODE_PITCH', status: 'QUEUED', phaseSeq: 0, input: { episodeId: more.id, mode: 'TOP_UP', want: 4, ask: ask.id } } });
    expect(await ids()).toEqual([['EPISODE_HOLD', pausedHeld.id]]);
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED' } });
    expect(await ids()).toEqual([
      ['EPISODE_HOLD', pausedHeld.id],
      ['GATE_1_EPISODE', more.id],
    ]);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe((await s.get<InboxView>('/api/inbox')).cards?.length);
  });

  it('one for a finished episode waiting to be watched (V5), opening its page; none once approved or out; the badge counts it', async () => {
    const s = await start();
    const ready = await episode(s.c, 'say-what', 'AWAITING_APPROVAL', 'Fixes that backfired');
    await episode(s.c, 'say-what-approved', 'APPROVED', 'Money that stopped working');
    await episode(s.c, 'say-what-out', 'PUBLISHED', 'Laws that backfired');
    const inbox = await s.get<InboxView>('/api/inbox');
    const cards = (inbox.cards ?? []).filter((c) => c.kind === 'GATE_2_EPISODE');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      id: `GATE_2_EPISODE:${ready.id}`,
      group: 'DECISION',
      label: 'A finished episode: watch it',
      sentence: 'Your episode is ready to watch',
      subject: { title: 'Fixes that backfired', href: `/episodes/${ready.id}` },
      channel: { slug: 'say-what' },
      actions: [{ key: 'WATCH_VIDEO', label: 'Watch and approve', href: `/episodes/${ready.id}` }],
    });
    expect(inbox.attention?.count).toBe(inbox.cards?.length);
    expect((await s.get<AttentionSummary>('/api/inbox/count')).count).toBe(inbox.cards?.length);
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
