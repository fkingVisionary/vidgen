import { randomUUID } from 'node:crypto';
import { EPISODE_CAP_CHANGED, EPISODE_ESCALATED, EPISODE_RESUMED, EpisodeCapChangedData, EpisodeEscalatedData, holdReasonOf, type EpisodeCapChange, type EpisodePageView, type EpisodeStatus } from '@docengine/core';
import { CountingSearch, FakePitchAI } from '@docengine/judge/episodes/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { seedCall, seedEpisode, seedStory, type SeededEpisode } from '../../../../modules/judge/src/episodes/cost-fixtures.ts';
import { seedSayWhatChannel } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * POST /api/episodes/:id/cap (BUDGET-1: the owner changes an episode's budget) on the production wiring and a real
 * database: raised, or lowered as far as what the episode has committed, the cap written and EPISODE_CAP_CHANGED
 * recorded on its frame; a budget below what is committed, the one it has, or any change once the episode is over are
 * 409s in plain words, and nothing is written; a body the contract refuses is a 400; behind the dashboard's credential
 * like every route; with EPISODES_ENABLED off, a plain 404. A budget hold stays open: the owner still answers it.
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

async function start(extra: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model', ...extra });
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai: new FakePitchAI(), research: new CountingSearch() } });
  const app = await buildApp(c);
  open.push({ app, c });
  return { app, c };
}

/**
 * The pilot as it stood when its budget ran short, made small: a US$88 budget and US$16 a story, three stories (K1 has
 * spent US$3.25) and the frame (US$0.40 of its US$6): US$3.65 spent, US$54 committed (each open part's limit).
 */
async function pilot(status?: EpisodeStatus): Promise<SeededEpisode> {
  const ep = await seedEpisode(db, await seedSayWhatChannel(db), { stories: 3, storyCapUsd: 16, episodeCapUsd: 88 });
  await seedCall(db, { projectId: ep.frameProjectId, task: 'episode.pitch', actualUsd: 0.4 });
  const k1 = await seedStory(db, ep, { key: 'K1' });
  await seedCall(db, { projectId: k1.projectId, actualUsd: 3.25 });
  await seedStory(db, ep, { key: 'K2' });
  await seedStory(db, ep, { key: 'K3' });
  if (status) await db.episode.update({ where: { id: ep.episodeId }, data: { status } });
  return ep;
}

const cap = (app: FastifyInstance, id: string, payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: `/api/episodes/${id}/cap`, payload: payload as object, headers });
const capOf = async (ep: SeededEpisode) => Number((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId }, select: { episodeCapUsd: true } })).episodeCapUsd);
const changes = () => db.projectEvent.count({ where: { type: EPISODE_CAP_CHANGED } });

describe('POST /api/episodes/:id/cap', () => {
  it('raises the budget: 200 with the new figures, the cap written, EPISODE_CAP_CHANGED on the frame, and the page reads it', async () => {
    const s = await start();
    const ep = await pilot();
    const res = await cap(s.app, ep.episodeId, { capUsd: 140, reason: '  Four stories need more than US$88.  ' });
    expect(res.statusCode, res.body.slice(0, 400)).toBe(200);
    const changed = res.json<EpisodeCapChange>();
    expect(changed).toEqual({
      episodeId: ep.episodeId,
      fromUsd: 88,
      toUsd: 140,
      spentUsd: 3.65,
      committedUsd: 54,
      headroomUsd: 86,
      reason: 'Four stories need more than US$88.',
      changedBy: 'dashboard',
      changedAt: expect.any(String),
      eventId: expect.any(String),
    });
    expect(await capOf(ep)).toBe(140);

    const events = await db.projectEvent.findMany({ where: { type: EPISODE_CAP_CHANGED } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: changed.eventId, projectId: ep.frameProjectId, message: "dashboard raised the episode's budget from US$88.00 to US$140.00 (US$3.65 spent, US$54.00 committed): Four stories need more than US$88." });
    expect(events[0]!.createdAt.toISOString()).toBe(changed.changedAt);
    expect(EpisodeCapChangedData.parse(events[0]!.data)).toEqual({ episodeId: ep.episodeId, fromUsd: 88, toUsd: 140, actor: 'dashboard', reason: 'Four stories need more than US$88.', spentUsd: 3.65, committedUsd: 54 });

    // The Director, nudged, has looked; the episode's page says the new budget.
    await s.c.director!.settled();
    const page = await s.app.inject({ method: 'GET', url: `/api/episodes/${ep.episodeId}` });
    expect(page.statusCode, page.body.slice(0, 400)).toBe(200);
    expect(page.json<EpisodePageView>()).toMatchObject({ episodeCapUsd: 140, progress: { budget: { capUsd: 140 } } });
  });

  it('lowers it as far as what is committed and no lower; the budget it has already is no change: 409s in plain words, nothing written', async () => {
    const s = await start();
    const ep = await pilot();
    const below = await cap(s.app, ep.episodeId, { capUsd: 53.99 });
    expect(below.statusCode).toBe(409);
    expect(below.json()).toEqual({
      error: 'CONFLICT',
      message: 'US$53.99 is less than this episode has set aside already (US$3.65 spent, and the most its unfinished parts may still spend): the lowest its budget can be is US$54.00',
    });
    const same = await cap(s.app, ep.episodeId, { capUsd: 88 });
    expect(same.statusCode).toBe(409);
    expect(same.json()).toEqual({ error: 'CONFLICT', message: "This episode's budget is US$88.00 already: nothing was changed" });
    expect(await capOf(ep)).toBe(88);
    expect(await changes()).toBe(0);

    const lowered = await cap(s.app, ep.episodeId, { capUsd: 54 });
    expect(lowered.statusCode, lowered.body.slice(0, 400)).toBe(200);
    expect(lowered.json()).toMatchObject({ fromUsd: 88, toUsd: 54, spentUsd: 3.65, committedUsd: 54, headroomUsd: 0, reason: null });
    expect(await capOf(ep)).toBe(54);
    const event = await db.projectEvent.findFirstOrThrow({ where: { type: EPISODE_CAP_CHANGED } });
    expect(event.message).toBe("dashboard lowered the episode's budget from US$88.00 to US$54.00 (US$3.65 spent, US$54.00 committed)");
    expect(EpisodeCapChangedData.parse(event.data)).toMatchObject({ fromUsd: 88, toUsd: 54, reason: null });
    await s.c.director!.settled();
  });

  it('is refused once the episode is over (stopped, published, rejected, turned down), and still changed at Gate 2', async () => {
    const s = await start();
    const stopped = await pilot();
    const cancel = await s.app.inject({ method: 'POST', url: `/api/episodes/${stopped.episodeId}/cancel`, payload: { reason: 'Not this one after all.' } });
    expect(cancel.statusCode, cancel.body.slice(0, 400)).toBe(200);
    const refused = await cap(s.app, stopped.episodeId, { capUsd: 140 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'CONFLICT', message: 'This episode was stopped: its budget can no longer be changed' });
    expect(await capOf(stopped)).toBe(88);

    const over: [EpisodeStatus, string][] = [
      ['PUBLISHED', 'This episode is published: its budget can no longer be changed'],
      ['REJECTED', 'This episode was rejected at the final check: its budget can no longer be changed'],
      ['DENIED', 'This episode is over (its theme was turned down): its budget can no longer be changed'],
    ];
    for (const [status, message] of over) {
      const ep = await pilot(status);
      const res = await cap(s.app, ep.episodeId, { capUsd: 140 });
      expect(res.statusCode, status).toBe(409);
      expect(res.json(), status).toEqual({ error: 'CONFLICT', message });
      expect(await capOf(ep)).toBe(88);
    }
    expect(await changes()).toBe(0);

    // At Gate 2 the cut can still be sent back, and its fix may need more.
    const gate2 = await pilot('AWAITING_APPROVAL');
    const raised = await cap(s.app, gate2.episodeId, { capUsd: 100 });
    expect(raised.statusCode, raised.body.slice(0, 400)).toBe(200);
    expect(await capOf(gate2)).toBe(100);
    await s.c.director!.settled();
  });

  it('a 400 for a budget the contract refuses; a 404 for no such episode', async () => {
    const s = await start();
    const ep = await pilot();
    const issues = async (payload: unknown) => {
      const res = await cap(s.app, ep.episodeId, payload);
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
      return (res.json() as { issues: { message: string }[] }).issues.map((i) => i.message);
    };
    expect(await issues({ capUsd: 140.555 })).toEqual(['a budget is in dollars and cents: at most two decimals']);
    expect(await issues({ capUsd: 0 })).toEqual(['a budget is at least US$1']);
    expect(await issues({ capUsd: 1001 })).toEqual(['a budget is at most US$1000']);
    expect(await issues({})).toEqual(['say the new budget in US dollars (capUsd)']);
    expect(await issues({ capUsd: '140' })).toEqual(['say the new budget in US dollars (capUsd)']);
    expect(await issues({ capUsd: 140, reason: 'x'.repeat(301) })).toEqual(['a reason is at most 300 characters']);
    expect((await issues({ capUsd: 140, by: 'admin' })).length).toBe(1);

    expect((await cap(s.app, randomUUID(), { capUsd: 140 })).statusCode).toBe(404);
    expect((await cap(s.app, 'not-an-id', { capUsd: 140 })).statusCode).toBe(404);
    expect(await capOf(ep)).toBe(88);
    expect(await changes()).toBe(0);
  });

  it('answers no hold: a budget hold stays open for its own "Go on", which the owner then answers', async () => {
    const s = await start();
    const ep = await pilot();
    // The Director's budget hold, as it writes it (a story the budget does not cover).
    const message = `The episode's budget does not cover K4 "The Mouse Utopia": committing 16 USD would take the episode over its cap (54 of 66 USD committed)`;
    const data = EpisodeEscalatedData.parse({ episodeId: ep.episodeId, kind: 'budget', code: 'budget', key: 'budget:commission:K4', status: 'COMMISSIONING', message, choices: [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }] });
    const escalation = await db.projectEvent.create({ data: { projectId: ep.frameProjectId, type: EPISODE_ESCALATED, message: `The Director needs you (budget): ${message}`, data: JSON.parse(JSON.stringify(data)) as object } });
    await db.episode.update({ where: { id: ep.episodeId }, data: { holdReason: holdReasonOf('budget', message), heldAt: escalation.createdAt } });
    const pageOf = async () => (await s.app.inject({ method: 'GET', url: `/api/episodes/${ep.episodeId}` })).json<EpisodePageView>();
    expect((await pageOf()).openHold).toMatchObject({ code: 'budget', choices: [{ action: 'CONTINUE', label: 'Go on: I have raised its budget' }] });

    expect((await cap(s.app, ep.episodeId, { capUsd: 140 })).statusCode).toBe(200);
    await s.c.director!.settled();
    const held = await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } });
    expect(held.holdReason).toBe(holdReasonOf('budget', message));
    expect(Number(held.episodeCapUsd)).toBe(140);
    expect(await db.projectEvent.count({ where: { type: EPISODE_RESUMED } })).toBe(0);
    expect((await pageOf()).openHold).toMatchObject({ code: 'budget' });

    // The owner goes on.
    const resumed = await s.app.inject({ method: 'POST', url: `/api/episodes/${ep.episodeId}/resume`, payload: { action: 'CONTINUE' } });
    expect(resumed.statusCode, resumed.body.slice(0, 400)).toBe(200);
    expect((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).holdReason).toBeNull();
    await s.c.director!.settled();
  });

  it("is behind the dashboard's credential like every route; who changed it is the signed-in user", async () => {
    const s = await start({ DASHBOARD_PASSWORD: 'a-long-enough-secret' });
    const ep = await pilot();
    expect((await cap(s.app, ep.episodeId, { capUsd: 140 })).statusCode).toBe(401);
    const wrong = Buffer.from('admin:not-the-secret').toString('base64');
    expect((await cap(s.app, ep.episodeId, { capUsd: 140 }, { authorization: `Basic ${wrong}` })).statusCode).toBe(401);
    expect(await capOf(ep)).toBe(88);
    expect(await changes()).toBe(0);

    const right = Buffer.from('admin:a-long-enough-secret').toString('base64');
    // KI-917: the right password alone is not enough for a write; it must come from the studio page.
    expect((await cap(s.app, ep.episodeId, { capUsd: 140 }, { authorization: `Basic ${right}` })).statusCode).toBe(403);
    expect(await capOf(ep)).toBe(88);
    const res = await cap(s.app, ep.episodeId, { capUsd: 140 }, { authorization: `Basic ${right}`, 'x-studio-action': '1' });
    expect(res.statusCode, res.body.slice(0, 400)).toBe(200);
    expect(res.json()).toMatchObject({ changedBy: 'admin', toUsd: 140 });
    const event = await db.projectEvent.findFirstOrThrow({ where: { type: EPISODE_CAP_CHANGED } });
    expect(EpisodeCapChangedData.parse(event.data).actor).toBe('admin');
    await s.c.director!.settled();
  });

  it('with EPISODES_ENABLED off: a plain 404 "Episodes are switched off"', async () => {
    const s = await start({ EPISODES_ENABLED: 'false' });
    expect(s.c.episodes).toBeNull();
    const res = await cap(s.app, randomUUID(), { capUsd: 140 });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'NOT_FOUND', message: 'Episodes are switched off' });
  });
});
