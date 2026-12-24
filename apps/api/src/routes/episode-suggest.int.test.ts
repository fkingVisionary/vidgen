import { randomUUID } from 'node:crypto';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { EPISODE_MORE_ASKED, EpisodeMoreAskedData } from '@docengine/core';
import { ownerTopUps, pendingTopUp } from '@docengine/judge';
import { CountingSearch, FakePitchAI, experimentsPitch } from '@docengine/judge/episodes/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * POST /api/episodes/:id/suggest ("Suggest more" while an episode's pitch waits for Gate 1) on the production wiring and
 * a real database: 202 {episodeId, asked}, and the Director, nudged, queues the ask's TOP_UP pitch job; a double tap
 * and an ask after Gate 1 are 409s in plain words; a body the contract refuses is a 400; behind the dashboard's
 * credential like every route; with EPISODES_ENABLED off, a plain 404. A scripted writer and search: nothing is paid.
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
  const pitch = new FakePitchAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai: pitch, research: new CountingSearch() } });
  const app = await buildApp(c);
  open.push({ app, c });
  return { app, c, pitch };
}

/** An episode of Say What? pitched by its job (the Director queues it, the runner runs it): PITCHED, at Gate 1. */
async function pitchedEpisode(s: Awaited<ReturnType<typeof start>>) {
  await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  const ep = await s.c.episodes!.pitch('say-what', 'owner');
  await s.c.director!.advance(ep.id, 'test');
  s.pitch.queue(experimentsPitch());
  await s.c.runner.drain();
  await s.c.director!.settled();
  expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('PITCHED');
  return ep;
}

const suggest = (app: FastifyInstance, id: string, payload: unknown, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: `/api/episodes/${id}/suggest`, payload: payload as object, headers });

describe('POST /api/episodes/:id/suggest', () => {
  it('202 {episodeId, asked}: the ask is recorded and the Director queues its TOP_UP job; a double tap and an ask after Gate 1 are 409s', async () => {
    const s = await start();
    const ep = await pitchedEpisode(s);

    const res = await suggest(s.app, ep.id, { count: 2, note: 'Something from the 1800s, please' });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ episodeId: ep.id, asked: 2 });
    const ask = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_MORE_ASKED } });
    expect(EpisodeMoreAskedData.parse(ask.data)).toMatchObject({ episodeId: ep.id, count: 2, note: 'Something from the 1800s, please', by: 'dashboard' });

    // The nudge: the Director queues the ask's job, and a reader sees it being answered.
    await s.c.director!.settled();
    const jobs = await db.job.findMany({ where: { projectId: ep.frameProjectId, type: 'EPISODE_PITCH', status: 'QUEUED' }, select: { id: true, input: true } });
    expect(jobs).toEqual([{ id: expect.any(String), input: { episodeId: ep.id, mode: 'TOP_UP', want: 2, ask: ask.id, note: 'Something from the 1800s, please' } }]);
    expect(await pendingTopUp(db, ep.id)).toMatchObject({ askId: ask.id, jobId: jobs[0]!.id, status: 'QUEUED', count: 2 });

    // A double tap.
    const again = await suggest(s.app, ep.id, { count: 2 });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ error: 'CONFLICT', message: "We're already finding more stories: they will appear here" });

    // The stories are in; Gate 1 is decided; then an ask is refused.
    s.pitch.queue({ candidates: [experimentsPitch().candidates[0]!, { ...experimentsPitch().candidates[1]!, title: 'The Rainmaker', subjectKey: 'Charles Hatfield San Diego flood, 1916', era: '1910s', region: 'United States, San Diego' }] });
    await s.c.runner.drain();
    await s.c.director!.settled();
    expect(await ownerTopUps(db, ep.id)).toMatchObject({ pending: null, used: 1, left: 2, last: { askId: ask.id, status: 'SUCCEEDED', added: 1 } });
    await s.c.episodes!.decide(ep.id, { decision: 'APPROVE' }, 'owner');
    const late = await suggest(s.app, ep.id, { count: 1 });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toEqual({ error: 'CONFLICT', message: `The theme of episode ${ep.id} was already decided (the episode is commissioning): more stories are suggested only while the pitch waits for Gate 1` });
  });

  it('a 409 while the episode is still being pitched; a 404 for no episode; a 400 for a body or an id the contract refuses', async () => {
    const s = await start();
    await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    const ep = await s.c.episodes!.pitch('say-what', 'owner');
    const pitching = await suggest(s.app, ep.id, { count: 2 });
    expect(pitching.statusCode).toBe(409);
    expect(pitching.json().message).toBe(`Episode ${ep.id} is still being pitched: ask for more stories once its first suggestions are in`);

    expect((await suggest(s.app, randomUUID(), { count: 2 })).statusCode).toBe(404);
    const issues = async (payload: unknown, id = ep.id) => {
      const res = await suggest(s.app, id, payload);
      expect(res.statusCode).toBe(400);
      return (res.json() as { issues: { message: string }[] }).issues.map((i) => i.message);
    };
    expect(await issues({})).toEqual(['say how many more stories to suggest (count: 1 to 8)']);
    expect(await issues({ count: 0 })).toEqual(['ask for at least 1 more story']);
    expect(await issues({ count: 9 })).toEqual(['ask for at most 8 more stories at a time']);
    expect(await issues({ count: 2.5 })).toEqual(['a count of stories is a whole number']);
    expect(await issues({ count: 2, note: 'x'.repeat(501) })).toEqual(['a note is at most 500 characters']);
    expect((await issues({ count: 2, first: ['K1'] })).length).toBe(1);
    expect((await issues({ count: 2 }, 'not-an-id')).length).toBe(1);
    expect(await db.projectEvent.count({ where: { type: EPISODE_MORE_ASKED } })).toBe(0);
  });

  it("is behind the dashboard's credential like every route; who asked is the signed-in user", async () => {
    const s = await start({ DASHBOARD_PASSWORD: 'a-long-enough-secret' });
    const ep = await pitchedEpisode(s);
    expect((await suggest(s.app, ep.id, { count: 1 })).statusCode).toBe(401);
    const right = Buffer.from('admin:a-long-enough-secret').toString('base64');
    const res = await suggest(s.app, ep.id, { count: 1 }, { authorization: `Basic ${right}`, 'x-studio-action': '1' });
    expect(res.statusCode).toBe(202);
    const ask = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: EPISODE_MORE_ASKED } });
    expect(EpisodeMoreAskedData.parse(ask.data).by).toBe('admin');
  });

  it('with EPISODES_ENABLED off: a plain 404 "Episodes are switched off"', async () => {
    const s = await start({ EPISODES_ENABLED: 'false' });
    expect(s.c.episodes).toBeNull();
    const res = await suggest(s.app, randomUUID(), { count: 2 });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'NOT_FOUND', message: 'Episodes are switched off' });
  });
});
