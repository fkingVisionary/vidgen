import { HISTORY_ECONOMICS_CHANNEL, type JudgePanelView, type JudgementView } from '@docengine/core';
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
 * Every finished render is judged (KI-03): at L0 and at L1 with the kill
 * switch off as advice (nothing is rendered again, nothing is approved); a
 * person can ask the Judge about any finished render of a project, whatever
 * the level and the kill switch.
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
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true', ...extra });
  const ai = new FakeStudioAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, app, call };
}
type Studio = Awaited<ReturnType<typeof start>>;

const REPORT = { durationMs: 4000, checks: [{ name: 'probe', ok: true, detail: '320×180, 4.00 s' }], costs: { spentUsd: 0.03, ceilingUsd: 3 } };

/** A project of the history channel at `level` with an approved storyboard and `renders` finished renders of it (oldest first). */
async function rendered(s: Studio, level: 'L0' | 'L1', renders = 1) {
  const { channelId } = await seedAnimationLibrary(db);
  expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level })).statusCode).toBe(200);
  const p = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await setProjectChannel(db, p.id, channelId);
  await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const ids: string[] = [];
  for (let i = 0; i < renders; i++) {
    const r = await db.animationRender.create({
      data: { projectId: p.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', report: REPORT, maxCostUsd: 3, costUsd: 0.03, checksPassed: true, createdBy: 'editor', createdAt: new Date(Date.now() - (renders - i) * 60_000), finishedAt: new Date() },
    });
    ids.push(r.id);
  }
  return { id: p.id, renders: ids, boardId: board.id };
}

const animationJudgements = (projectId: string) => db.judgement.findMany({ where: { projectId, gate: 'ANIMATION' }, orderBy: { createdAt: 'asc' } });
const actions = async (id: string) => (await db.projectEvent.findMany({ where: { projectId: id, type: 'AUTOPILOT_ACTION' }, orderBy: { createdAt: 'asc' } })).map((e) => ({ ...(e.data as { action: string; gate: string | null }), message: e.message }));

describe('every finished render is judged (KI-03)', () => {
  it('at L1 with the kill switch off: the Judge advises on the finished render, and nothing else happens', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const p = await rendered(s, 'L1');
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    await s.c.autopilot.settled();
    const judged = await animationJudgements(p.id);
    expect(judged).toHaveLength(1);
    expect(judged[0]).toMatchObject({ artifactId: p.renders[0], verdict: 'PASS', advisory: true, autonomyLevel: 'L1' });
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(1);
    expect(await actions(p.id)).toEqual([expect.objectContaining({ action: 'ADVISED', gate: 'ANIMATION' })]);
    // Advice only: nothing rendered again, nothing packaged, nothing approved.
    expect(await db.animationRender.count({ where: { projectId: p.id } })).toBe(1);
    expect(await db.job.count({ where: { projectId: p.id } })).toBe(0);
    expect(await db.videoPackage.count({ where: { projectId: p.id } })).toBe(0);
    // Once per render: a nudge does not judge it again.
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(await animationJudgements(p.id)).toHaveLength(1);
  });

  it('at L1 with the kill switch off, a nudge judges a finished render nobody judged yet', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const p = await rendered(s, 'L1');
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(await animationJudgements(p.id)).toEqual([expect.objectContaining({ artifactId: p.renders[0], advisory: true })]);
  });

  it('at L0 the Judge advises on a finished render, as before', async () => {
    const s = await start();
    const p = await rendered(s, 'L0');
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    expect(await animationJudgements(p.id)).toEqual([expect.objectContaining({ artifactId: p.renders[0], advisory: true, autonomyLevel: 'L0' })]);
    expect(await db.job.count({ where: { projectId: p.id } })).toBe(0);
  });

  it('at L1 with the autopilot on, the ANIMATION gate judges the render and acts on it (not advice)', async () => {
    const s = await start();
    const p = await rendered(s, 'L1');
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    const judged = await animationJudgements(p.id);
    expect(judged).toEqual([expect.objectContaining({ artifactId: p.renders[0], advisory: false, verdict: 'PASS' })]);
    expect((await actions(p.id)).map((a) => a.action)).toContain('APPROVED');
  });
});

describe('asking the Judge about a render', () => {
  it('judges the render named (an older one too), as advice, whatever the level', async () => {
    const s = await start();
    const p = await rendered(s, 'L1', 2);
    const older = p.renders[0]!;
    const res = await s.call('POST', `/api/animation/renders/${older}/judge`);
    expect(res.statusCode).toBe(201);
    const body = res.json<{ judgement: JudgementView; panel: JudgePanelView }>();
    expect(body.judgement).toMatchObject({ gate: 'ANIMATION', artifactId: older, artifactVersion: 1, advisory: true });
    expect(body.panel.judgements.map((j) => j.artifactId)).toContain(older);
    // The newest render's judgement is a separate one.
    const newest = await s.call('POST', `/api/animation/renders/${p.renders[1]}/judge`);
    expect(newest.json<{ judgement: JudgementView }>().judgement).toMatchObject({ artifactId: p.renders[1], artifactVersion: 2 });
    // Asking is advice: the autopilot does not act on it.
    expect(await actions(p.id)).toEqual([]);
    expect(await db.job.count({ where: { projectId: p.id } })).toBe(0);
  });

  it('refuses a render that has not finished, and one that does not exist', async () => {
    const s = await start();
    const p = await rendered(s, 'L0');
    const queued = await db.animationRender.create({ data: { projectId: p.id, storyboardId: p.boardId, storyboardVersion: 1, status: 'QUEUED', maxCostUsd: 3 } });
    const notYet = await s.call('POST', `/api/animation/renders/${queued.id}/judge`);
    expect(notYet.statusCode).toBe(409);
    expect(notYet.json<{ message: string }>().message).toMatch(/only a finished render can be judged/);
    expect((await s.call('POST', '/api/animation/renders/018f0000-0000-7000-8000-000000000000/judge')).statusCode).toBe(404);
    expect(await animationJudgements(p.id)).toHaveLength(0);
  });

  it('asks about the newest finished video through the project route too', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const p = await rendered(s, 'L0', 2);
    const res = await s.call('POST', `/api/projects/${p.id}/judge`, { gate: 'ANIMATION' });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ judgement: JudgementView }>().judgement).toMatchObject({ artifactId: p.renders[1], advisory: true });
  });
});
