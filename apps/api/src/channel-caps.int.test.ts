import { HISTORY_ECONOMICS_CHANNEL, HISTORY_ECONOMICS_PROFILE, type AnimationEstimateView, type JudgePanelView, type JudgementView } from '@docengine/core';
import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { seedFakeDossier } from '@docengine/story/testing';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * Per-channel budgets (Stage 2B): the caps of a channel's profile
 * (production.videoCapUsd, production.animationCapUsd) hold its projects,
 * bounded above by the platform's (STUDIO_MAX_VIDEO_COST_USD,
 * ANIMATION_MAX_COST_USD); every refusal and the Judge panel say which cap
 * applied. A channel that sets none is held to the platform's, as before.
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

/** The history channel at L1 with these production caps (a new guide version; honest titles when asked), and a project pinned to it with `spent` already spent. */
async function capped(s: Studio, caps: { videoCapUsd?: number | null; animationCapUsd?: number | null }, spent = 0, honestTitles = false) {
  const { channelId } = await seedAnimationLibrary(db);
  expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
  const profile = { ...HISTORY_ECONOMICS_PROFILE, production: { ...HISTORY_ECONOMICS_PROFILE.production, ...caps }, ...(honestTitles ? { publishing: { ...HISTORY_ECONOMICS_PROFILE.publishing, honestTitles: true } } : {}) };
  const set = await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/profile`, { profile });
  expect(set.statusCode).toBe(200);
  const p = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await setProjectChannel(db, p.id, channelId);
  if (spent) await db.providerCall.create({ data: { projectId: p.id, kind: 'AI', provider: 'earlier', operation: 'generateObject', status: 'SUCCEEDED', estimatedCostUsd: spent, costBasis: 'ESTIMATED' } });
  return p.id;
}

/** An approved storyboard and a finished render of it (STORYBOARD_APPROVED). */
async function withRender(projectId: string) {
  await db.project.update({ where: { id: projectId }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  await db.animationRender.create({ data: { projectId, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', report: { durationMs: 4000, checks: [] }, maxCostUsd: 3, checksPassed: true } });
  return board;
}

const actions = async (id: string) => (await db.projectEvent.findMany({ where: { projectId: id, type: 'AUTOPILOT_ACTION' }, orderBy: { createdAt: 'asc' } })).map((e) => ({ ...(e.data as { action: string }), message: e.message }));

describe('per-channel budgets', () => {
  it("holds the autopilot to the channel's lower video cap, and says it is the channel's", async () => {
    const s = await start();
    const id = await capped(s, { videoCapUsd: 2 }, 0.9);
    await db.project.update({ where: { id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
    await seedFakeDossier(db, id);
    await s.c.autopilot.advance(id);
    expect(await db.job.count({ where: { projectId: id } })).toBe(0);
    const [escalation] = await actions(id);
    expect(escalation!.message).toMatch(/^Cost overrun: story mining \(about \$1\.50\) would take this video to \$2\.40, over its budget of \$2\.00 \(the channel's video cap; \$0\.90 spent so far\)/);
    const state = (await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>().autopilot;
    expect(state.budget).toEqual({ spentUsd: 0.9, capUsd: 2, capSource: 'channel' });
  });

  it("never lets the channel's cap rise above the platform's: the environment's ceiling applies, named as before", async () => {
    const s = await start({ STUDIO_MAX_VIDEO_COST_USD: '2' });
    const id = await capped(s, { videoCapUsd: 20 }, 0.9);
    await db.project.update({ where: { id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
    await seedFakeDossier(db, id);
    await s.c.autopilot.advance(id);
    const [escalation] = await actions(id);
    expect(escalation!.message).toMatch(/over its budget of \$2\.00 \(STUDIO_MAX_VIDEO_COST_USD; \$0\.90 spent so far\)/);
    expect((await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>().autopilot.budget).toEqual({ spentUsd: 0.9, capUsd: 2, capSource: 'platform' });
  });

  it("checks the Judge's own call against the channel's cap", async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const id = await capped(s, { videoCapUsd: 1 }, 0.95);
    await withRender(id);
    const res = await s.call('POST', `/api/projects/${id}/judge`, { gate: 'ANIMATION' });
    expect(res.statusCode).toBe(201);
    const j = res.json<{ judgement: JudgementView }>().judgement;
    expect(j).toMatchObject({ verdict: 'ESCALATE', precheck: true, risks: [{ flag: 'COST_OVERRUN' }] });
    expect(j.summary).toMatch(/over its budget of \$1\.00 \(the channel's video cap; \$0\.95 spent so far\)/);
    expect(s.ai.judgePrompts.ANIMATION ?? []).toHaveLength(0);
  });

  it("offers and enforces the channel's lower cap per render", async () => {
    const s = await start({ ANIMATION_MAX_COST_USD: '3' });
    const id = await capped(s, { animationCapUsd: 0.5 });
    const board = await withRender(id);
    // The estimate itself is the animation stage's (stubbed: the fixture storyboard has no plan to price); the route applies the cap.
    vi.spyOn(s.c.animation, 'estimate').mockResolvedValue({ ...ESTIMATE, storyboardId: board.id, totalUsd: 0.8 });
    const estimate = (await s.call('GET', `/api/projects/${id}/animation/estimate`)).json<AnimationEstimateView>();
    expect(estimate).toMatchObject({ ceilingUsd: 0.5, blocked: "This render is estimated at $0.80, more than the most one render may cost on this channel ($0.50): shorten the storyboard, or raise the channel's limit for one render" });
    const refused = await s.call('POST', `/api/projects/${id}/animation/renders`, { storyboardId: board.id, version: 1, confirm: true, maxCostUsd: 2 });
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toBe("The limit set for this render ($2) is more than the most one render may cost on this channel ($0.50): set it to $0.50 or less");
  });

  it("the autopilot gives a render at most the channel's cap per render, and escalates an estimate above it", async () => {
    const s = await start({ ANIMATION_MAX_COST_USD: '3' });
    const id = await capped(s, { animationCapUsd: 0.5 });
    await db.project.update({ where: { id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
    const script = await db.script.create({ data: { projectId: id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    vi.spyOn(s.c.animation, 'estimate').mockResolvedValue({ ...ESTIMATE, storyboardId: board.id, totalUsd: 0.8 });
    const render = vi.spyOn(s.c.animation, 'render');
    await s.c.autopilot.advance(id);
    expect(render).not.toHaveBeenCalled();
    expect((await actions(id)).at(-1)!.message).toBe("Cost overrun: the animated render (about $0.80) is above the cap per render of $0.50 (the channel's cap per render)");
  });

  it("gives a render the channel's fractional cap per render rounded down to the cent, never above it", async () => {
    const s = await start({ ANIMATION_MAX_COST_USD: '3' });
    const id = await capped(s, { animationCapUsd: 0.555 });
    await db.project.update({ where: { id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
    const script = await db.script.create({ data: { projectId: id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    vi.spyOn(s.c.animation, 'estimate').mockResolvedValue({ ...ESTIMATE, storyboardId: board.id, totalUsd: 0.4 });
    const render = vi.spyOn(s.c.animation, 'render').mockResolvedValue({} as never);
    await s.c.autopilot.advance(id);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0]![1]).toMatchObject({ storyboardId: board.id, version: 1, confirm: true, maxCostUsd: 0.55 });
    expect((await actions(id)).at(-1)).toMatchObject({ action: 'STARTED', message: "Autopilot requested the animated render of storyboard v1 (ceiling $0.55, the channel's cap per render) (about $0.40)" });
  });

  it("a channel configuration that cannot be read: nothing paid starts, the escalation says so (not a cost overrun), and the panel shows why instead of a cap", async () => {
    const s = await start();
    const id = await capped(s, { videoCapUsd: 2 }, 0.9);
    const { channelGuideId } = await db.project.findUniqueOrThrow({ where: { id }, select: { channelGuideId: true } });
    // A version edited outside the services into something that is not a profile.
    await db.channelStyleGuide.update({ where: { id: channelGuideId! }, data: { profile: { identity: { descripter: 'misspelt' } } } });
    await db.project.update({ where: { id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
    await seedFakeDossier(db, id);
    await s.c.autopilot.advance(id);
    expect(await db.job.count({ where: { projectId: id } })).toBe(0);
    const [escalation, ...more] = await actions(id);
    expect(more).toHaveLength(0);
    expect(escalation).toMatchObject({ action: 'ESCALATED', gate: null });
    expect(escalation!.message).toMatch(/^The channel's configuration cannot be read \(Style guide v\d+: it cannot be read \(profile\.identity: Unrecognized key/);
    expect(escalation!.message).toMatch(/\): nothing paid starts until the project's channel guide is fixed$/);
    const panel = (await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>().autopilot;
    expect(panel.budget).toEqual({ spentUsd: 0.9, capUsd: null, capError: escalation!.message });
    expect(panel.reason).toBe(escalation!.message);
  });

  it('keeps the platform ceiling per render for a channel that sets no cap', async () => {
    const s = await start({ ANIMATION_MAX_COST_USD: '3' });
    const id = await capped(s, {});
    const board = await withRender(id);
    vi.spyOn(s.c.animation, 'estimate').mockResolvedValue({ ...ESTIMATE, storyboardId: board.id, totalUsd: 0.8 });
    expect((await s.call('GET', `/api/projects/${id}/animation/estimate`)).json<AnimationEstimateView>()).toMatchObject({ ceilingUsd: 3, blocked: null });
  });
});

/** A finished video waiting at Gate 2, not packaged: its render's file stored, the channel connected to its publishing account. */
async function atGate2(projectId: string) {
  const { channelId } = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { channelId: true } });
  await db.channelConnection.upsert({ where: { channelId: channelId! }, create: { channelId: channelId!, provider: 'youtube', externalChannelId: 'UC1', externalTitle: 'History', refreshTokenEnc: 'sealed', scopes: 'upload' }, update: {} });
  await db.project.update({ where: { id: projectId }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const asset = await db.mediaAsset.create({ data: { projectId, kind: 'RENDER', storageKey: `test/${projectId}.mp4`, mimeType: 'video/mp4', durationMs: 240_000 } });
  await db.animationRender.create({ data: { projectId, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', assetId: asset.id, report: { durationMs: 240_000, checks: [] }, maxCostUsd: 3, checksPassed: true } });
}

describe('packaging is paid: within the per-video budget', () => {
  it('the autopilot packages a render the Judge passed only when packaging fits: with honest titles, its two calls are counted', async () => {
    const s = await start();
    // $0.60 spent of the channel's $1: packaging's call (about $0.30) would fit; with the pays-off check (about $0.45) it does not.
    const id = await capped(s, { videoCapUsd: 1 }, 0.6, true);
    await withRender(id);
    await s.c.autopilot.advance(id, 'ANIMATION_RENDER succeeded');
    expect(await db.videoPackage.count({ where: { projectId: id } })).toBe(0);
    expect(s.ai.packagePrompts).toHaveLength(0);
    const [escalation, passed, ...more] = await actions(id);
    expect(more).toHaveLength(0);
    expect(escalation).toMatchObject({ action: 'ESCALATED', message: "Cost overrun: packaging (about $0.45) would take this video to $1.05, over its budget of $1.00 (the channel's video cap; $0.60 spent so far)" });
    expect(passed!.action).toBe('APPROVED');
    expect(passed!.message).toMatch(/^Judge passed .+; not packaged: packaging \(about \$0\.45\) would take this video to \$1\.05, over its budget of \$1\.00 \(the channel's video cap; \$0\.60 spent so far\); package it from the Inbox if you choose to spend it: it is ready for you to watch \(Gate 2\)/);
  });

  it('the autopilot packages a render the Judge passed when packaging fits', async () => {
    const s = await start();
    const id = await capped(s, { videoCapUsd: 1 }, 0.6);
    await withRender(id);
    await s.c.autopilot.advance(id, 'ANIMATION_RENDER succeeded');
    expect(await db.videoPackage.count({ where: { projectId: id } })).toBe(1);
    expect((await actions(id)).map((a) => [a.action, a.message.includes(', packaged (titles, description, thumbnail)')])).toEqual([['APPROVED', true]]);
  });

  it('Gate 2 packages an unpackaged video only when packaging fits: else the person packages it on purpose, then approves', async () => {
    const s = await start();
    const id = await capped(s, { videoCapUsd: 1 }, 0.9);
    await atGate2(id);
    const refused = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ message: string }>().message).toBe(
      "The video is not packaged yet, and packaging (about $0.30) would take this video to $1.20, over its budget of $1.00 (the channel's video cap; $0.90 spent so far): package it from the Inbox if you choose to spend it, then approve it again",
    );
    expect(s.ai.packagePrompts).toHaveLength(0);
    expect(await db.publication.count({ where: { projectId: id } })).toBe(0);
    // The person packages it on purpose (their decision to spend), then approves it.
    expect((await s.call('POST', `/api/projects/${id}/package`)).statusCode).toBe(201);
    const approved = await s.call('POST', `/api/projects/${id}/publish`, {});
    expect(approved.statusCode).toBe(201);
    expect(s.ai.packagePrompts).toHaveLength(1);
  });

  it('Gate 2 packages an unpackaged video within the budget, as before', async () => {
    const s = await start();
    const id = await capped(s, {});
    await atGate2(id);
    expect((await s.call('POST', `/api/projects/${id}/publish`, {})).statusCode).toBe(201);
    expect(await db.videoPackage.count({ where: { projectId: id } })).toBe(1);
  });
});

const ESTIMATE: AnimationEstimateView = {
  storyboardId: '',
  version: 1,
  status: 'APPROVED',
  shots: 4,
  stageShots: 3,
  mappedShots: 1,
  sections: 1,
  aiCalls: 3,
  aiUsd: 0.3,
  newImages: 2,
  imageUsdEach: 0.25,
  imagesUsd: 0.5,
  totalUsd: 0.8,
  ceilingUsd: 3,
  channel: null,
  eligibleTracks: 0,
  blocked: null,
  mock: { ai: false, image: false, storage: false },
};
