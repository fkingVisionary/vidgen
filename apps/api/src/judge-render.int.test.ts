import { HISTORY_ECONOMICS_CHANNEL, type JudgePanelView, type JudgementView } from '@docengine/core';
import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { Autopilot, PronunciationPass, RENDER_ADVICE_EVENT } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { Prisma } from '@docengine/database';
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

describe("the Judge's advice on a render is asked for with care", () => {
  const tries = async (projectId: string) => (await db.projectEvent.findMany({ where: { projectId, type: RENDER_ADVICE_EVENT }, orderBy: { createdAt: 'asc' } })).map((e) => ({ ...(e.data as { attempt: number; outcome: string }), message: e.message }));
  /** The newest try made `minutes` earlier (as if that long had passed). */
  const age = async (projectId: string, minutes: number) => {
    for (const e of await db.projectEvent.findMany({ where: { projectId, type: RENDER_ADVICE_EVENT } })) await db.projectEvent.update({ where: { id: e.id }, data: { createdAt: new Date(e.createdAt.getTime() - minutes * 60_000) } });
  };

  it('after a Judge failure: the try is recorded, not repeated on every nudge, tried once more after an hour, then never on its own', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const p = await rendered(s, 'L1');
    s.ai.judgeDown = true;
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    expect(await animationJudgements(p.id)).toEqual([]);
    expect((await tries(p.id)).map((t) => [t.attempt, t.outcome])).toEqual([[1, 'ASKED'], [1, 'FAILED']]);
    expect((await tries(p.id))[1]!.message).toMatch(/^The Judge could not advise on the animated render of storyboard v1 \(render 1\) \(try 1 of 2\): .*overloaded \(test\).*; it is asked again in an hour at the earliest$/);
    // Nudged again at once: no second paid call.
    await s.c.autopilot.advance(p.id, 'nudge');
    await s.c.autopilot.advance(p.id, 'autonomy level');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(1);
    // An hour later it is tried once more; it fails again, and then it is left to the person.
    await age(p.id, 61);
    s.ai.judgeDown = true;
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(2);
    expect((await tries(p.id)).at(-1)!.message).toMatch(/\(try 2 of 2\): .*; it is not asked again on its own: ask it about the render from the Animation page$/);
    await age(p.id, 120);
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(2);
    expect(await animationJudgements(p.id)).toEqual([]);
    // A person can still ask.
    expect((await s.call('POST', `/api/animation/renders/${p.renders[0]}/judge`)).statusCode).toBe(201);
  });

  it('a second try that works records the advice once', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const p = await rendered(s, 'L0');
    s.ai.judgeDown = true;
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    await age(p.id, 61);
    // At L0 only a finished render's own settling asks.
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    expect(await animationJudgements(p.id)).toEqual([expect.objectContaining({ artifactId: p.renders[0], advisory: true })]);
    expect((await tries(p.id)).map((t) => [t.attempt, t.outcome])).toEqual([[1, 'ASKED'], [1, 'FAILED'], [2, 'ASKED']]);
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(2);
  });

  it('at L0 a look the Judge could not give is asked again on a later nudge, an hour on (KI-910)', async () => {
    const s = await start();
    const p = await rendered(s, 'L0');
    s.ai.judgeDown = true;
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    expect((await tries(p.id)).map((t) => [t.attempt, t.outcome])).toEqual([[1, 'ASKED'], [1, 'FAILED']]);
    // Nudged at once: not asked again.
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(1);
    // An hour on, any nudge asks: the promise in the failed try's line is kept at L0 too.
    await age(p.id, 61);
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(await animationJudgements(p.id)).toEqual([expect.objectContaining({ artifactId: p.renders[0], advisory: true })]);
    expect(await actions(p.id)).toEqual([expect.objectContaining({ action: 'ADVISED', gate: 'ANIMATION' })]);
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(2);
    expect(await actions(p.id)).toHaveLength(1);
  });

  it('at L0 a plain nudge never asks about a film\'s render nobody tried, and nothing is asked while a job runs (KI-910)', async () => {
    const s = await start();
    const p = await rendered(s, 'L0');
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toBeUndefined();
    expect(await tries(p.id)).toEqual([]);
    // A look that was tried and failed is asked again an hour on, but never while a job of the project runs.
    s.ai.judgeDown = true;
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    await age(p.id, 61);
    const job = await db.job.create({ data: { projectId: p.id, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq: 9 } });
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(1);
    await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED' } });
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toHaveLength(2);
    // Asking from the Animation page writes no line for a film: the advice is on its page.
    expect(await actions(p.id)).toEqual([expect.objectContaining({ action: 'ADVISED', gate: 'ANIMATION' })]);
  });

  it('never advises on a render Gate 2 has decided', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const p = await rendered(s, 'L1');
    const channel = await db.channel.findUniqueOrThrow({ where: { slug: HISTORY_ECONOMICS_CHANNEL.slug } });
    await db.publication.create({ data: { projectId: p.id, channelId: channel.id, renderId: p.renders[0]!, title: 'The Tulip Crash', privacy: 'private', approvedBy: 'editor', status: 'SCHEDULED' } });
    await s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(s.ai.judgePrompts.ANIMATION).toBeUndefined();
    expect(await tries(p.id)).toEqual([]);
    // A publication that failed is not a decision: the render is advised on.
    await db.publication.updateMany({ where: { renderId: p.renders[0]! }, data: { status: 'FAILED' } });
    await s.c.autopilot.advance(p.id, 'nudge');
    expect(await animationJudgements(p.id)).toHaveLength(1);
  });

  it('two processes nudged at once ask the Judge once', async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const t = await start({ AUTOPILOT_ENABLED: 'false' });
    const p = await rendered(s, 'L1');
    await Promise.all([s.c.autopilot.advance(p.id, 'nudge'), t.c.autopilot.advance(p.id, 'nudge'), s.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded'), t.c.autopilot.advance(p.id, 'ANIMATION_RENDER succeeded')]);
    await Promise.all([s.c.autopilot.settled(), t.c.autopilot.settled()]);
    expect((s.ai.judgePrompts.ANIMATION?.length ?? 0) + (t.ai.judgePrompts.ANIMATION?.length ?? 0)).toBe(1);
    expect(await animationJudgements(p.id)).toHaveLength(1);
    expect((await tries(p.id)).map((x) => x.outcome)).toEqual(['ASKED']);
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

describe("a render still breaking a staging rule after its own re-staging (KI-353): never rendered again on its own, held for the owner at once (SW-049)", () => {
  /** A Say What? story render's report: SH002 still shows nobody after the render's re-staging, its sounds partly missing (information only). */
  const PEOPLE = "nobody is on screen of its 3.5 s: stage the story's people in it for most of the shot, doing what the narration says (an absence through onlookers at what is missing, a legend through a teller and listeners, a record through a clerk or a reader)";
  const STAGED = {
    ...REPORT,
    checks: [
      ...REPORT.checks,
      { name: 'sfx', ok: false, detail: '1 ambience bed(s) and 1 spot effect(s) in the mix (2 generated, 0 reused); 1 could not be had (refused): the story renders without them' },
      { name: 'people', ok: false, detail: '1 shot(s) still break it after the re-staging: SH002 (nobody is on screen of its 3.5 s)' },
      { name: 'no-pops', ok: true, detail: 'no words floating on the picture (SH002 re-staged before the render)' },
      { name: 'props-grounded', ok: true, detail: 'every prop rests on the floor or a table, or is held (SH002 re-staged before the render)' },
    ],
    staging: { problems: [{ check: 'people', sceneId: 'SH002', shotKey: 'SH002', reason: PEOPLE }] },
  };
  const LEFT = "The render fixed what it could while it was made; these are left: the people rule (the story's people on screen for most of every shot) still broken in shot SH002 (nobody is on screen of its 3.5 s). Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard";

  it('at L1: the first render is held for the owner, naming the shot and the rule; nothing is rendered again and no model is asked', async () => {
    const s = await start();
    const requested: { fixes: unknown }[] = [];
    const animation = {
      estimate: async () => ({ blocked: null, totalUsd: 1 }),
      render: async (projectId: string, _input: unknown, _actor: string, extra?: { fixes?: unknown }) => {
        requested.push({ fixes: extra?.fixes ?? null });
        await db.job.create({ data: { projectId, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 9 } });
      },
    } as unknown as AppContainer['animation'];
    const c = s.c;
    const autopilot = new Autopilot({
      db,
      projects: c.projects,
      judge: c.judge,
      voice: c.voice,
      storyboards: c.storyboards,
      animation,
      packager: c.packager,
      pronunciations: new PronunciationPass({ db, providers: c.providers, voice: c.voice }),
      config: { enabled: true, capUsd: c.env.STUDIO_MAX_VIDEO_COST_USD, animationCeilingUsd: c.env.ANIMATION_MAX_COST_USD },
    });
    const p = await rendered(s, 'L1');
    await db.animationRender.update({ where: { id: p.renders[0] }, data: { report: STAGED as unknown as Prisma.InputJsonValue, checksPassed: false } });

    // The pre-check escalates it without asking the model: what is left, shot by shot, for the owner to decide.
    await autopilot.advance(p.id, 'ANIMATION_RENDER succeeded');
    const [first] = await animationJudgements(p.id);
    expect(first).toMatchObject({ artifactId: p.renders[0], verdict: 'ESCALATE' });
    expect(first!.summary).toBe(LEFT);
    expect(s.ai.judgePrompts.ANIMATION ?? []).toHaveLength(0);
    expect(requested).toEqual([]);
    const held = (await actions(p.id)).at(-1)!;
    expect(held).toMatchObject({ action: 'ESCALATED', gate: 'ANIMATION', code: 'judge-escalated' });
    expect(held.message).toBe(`Judge escalated the animated render of storyboard v1 (render 1) to you: ${LEFT}`);
    expect((await actions(p.id)).map((a) => a.action)).not.toContain('SENT_BACK');

    // Never a loop: more looks render nothing, judge nothing again and record nothing more.
    const before = (await actions(p.id)).length;
    for (const why of ['nudge', 'nudge', 'ANIMATION_RENDER succeeded']) await autopilot.advance(p.id, why);
    expect(requested).toEqual([]);
    expect(await animationJudgements(p.id)).toHaveLength(1);
    expect(await actions(p.id)).toHaveLength(before);
    expect(s.ai.judgePrompts.ANIMATION ?? []).toHaveLength(0);
  });
});
