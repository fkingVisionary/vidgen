import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { spentUsd } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, MockStorageProvider, MockVoiceProvider, ProviderError, createProviders, type NarrationRequest, type NarrationResult } from '@docengine/providers';
import { seedFakeDossier } from '@docengine/story/testing';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * What the L1 autopilot does to a single film (kind FILM), frozen: every AUTOPILOT_ACTION event it writes on the
 * film fixtures of autopilot.int.test.ts and judge-render.int.test.ts (the walk from an approved dossier to the render
 * request, an escalation handed back, the narration's new takes, a budget refusal, the kill switch, both ways a script
 * is sent back, a finished render judged), in order, with its action, gate, status, level, extras and sentence. The
 * episode rules (docs/design/ANTHOLOGY_EPISODES.md §6.4) are guarded by the project's kind: a film's actions stay
 * exactly these. Ids are replaced by <id>; nothing else is normalised.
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

class PricedVoice extends MockVoiceProvider {
  override readonly info = { kind: 'VOICE' as const, name: 'test-voice', mock: false, rates: [{ provider: 'test-voice', unit: 'CHARACTERS' as const, usdPerUnit: 0.00001 }] };
  failFirst: 'once' | 'always' | null = null;
  private failing: string | null = null;
  private failed = 0;
  override async generateNarration(req: NarrationRequest): Promise<NarrationResult> {
    if (this.failFirst && (this.failing === null || this.failing === req.text) && (this.failFirst === 'always' || this.failed === 0)) {
      this.failing = req.text;
      this.failed++;
      throw new ProviderError('test-voice', 'garbled audio (test)', false);
    }
    const r = await super.generateNarration(req);
    return { ...r, meta: { ...r.meta, provider: 'test-voice', mock: false } };
  }
}

class DurableStorage extends MockStorageProvider {
  override readonly info = { ...new MockStorageProvider().info, name: 'durable-test', mock: false };
}

async function start(extra: Record<string, string> = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true', ...extra });
  const ai = new FakeStudioAI();
  ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  const voice = new PricedVoice();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai, voice, storage: new DurableStorage() } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { c, ai, voice, app, call };
}
type Studio = Awaited<ReturnType<typeof start>>;

async function approvedDossier(s: Studio, level: 'L0' | 'L1' = 'L1'): Promise<string> {
  const { channelId } = await seedAnimationLibrary(db);
  expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level })).statusCode).toBe(200);
  const p = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await setProjectChannel(db, p.id, channelId);
  return p.id;
}

async function drive(c: AppContainer, maxJobs = 60): Promise<void> {
  for (let n = 0; n < maxJobs; n++) {
    await c.autopilot.settled();
    const next = await db.job.findFirst({ where: { status: 'QUEUED' }, orderBy: { createdAt: 'asc' }, select: { type: true } });
    if (!next || next.type === 'ANIMATION_RENDER') return;
    await c.runner.runOnce();
  }
  throw new Error('drive: too many jobs');
}

/** A project at L0 the person takes to its script's review (v1), the first draft's fact checker flagging one block as critically wrong. */
async function flaggedScript(s: Studio): Promise<{ id: string; flagged: string }> {
  let flagged: string | null = null;
  s.ai.factChecker = (prompt) => {
    const key = flagged === null ? /^\[(\d+\.2)\] /m.exec(prompt)?.[1] : undefined;
    if (!key) return { verdict: 'Every block matches its evidence (test).', issues: [], edits: [], removals: [], insertions: [] };
    flagged = key;
    return { verdict: 'One date is wrong (test).', issues: [{ ref: key, severity: 'CRITICAL', kind: 'WRONG_DATE', note: 'The block misstates the claim (test).' }], edits: [], removals: [], insertions: [] };
  };
  const id = await approvedDossier(s, 'L0');
  await s.c.projects.enqueueJob(id, { type: 'STORY_MINING' }, 'editor');
  await drive(s.c);
  await s.c.projects.enqueueJob(id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await drive(s.c);
  await s.c.projects.recordApproval(id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await s.c.projects.generateScript(id, {}, 'editor');
  await drive(s.c);
  expect(flagged).not.toBeNull();
  return { id, flagged: flagged! };
}

const REPORT = { durationMs: 4000, checks: [{ name: 'probe', ok: true, detail: '320×180, 4.00 s' }], costs: { spentUsd: 0.03, ceilingUsd: 3 } };

/** A project of the history channel at L1 with an approved storyboard and one finished render of it. */
async function rendered(s: Studio): Promise<string> {
  const { channelId } = await seedAnimationLibrary(db);
  expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
  const p = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await setProjectChannel(db, p.id, channelId);
  await db.project.update({ where: { id: p.id }, data: { status: 'STORYBOARD_APPROVED', phaseSeq: 9 } });
  const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  await db.animationRender.create({ data: { projectId: p.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', report: REPORT, maxCostUsd: 3, costUsd: 0.03, checksPassed: true, createdBy: 'editor', createdAt: new Date(Date.now() - 60_000), finishedAt: new Date() } });
  return p.id;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const plain = (v: unknown): unknown => (typeof v === 'string' ? v.replace(UUID, '<id>') : Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v);

/** Every action the autopilot recorded on the project, oldest first, as the snapshot keeps it. */
async function actions(projectId: string): Promise<unknown[]> {
  const events = await db.projectEvent.findMany({ where: { projectId, type: 'AUTOPILOT_ACTION' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  return events.map((e) => {
    const { judgementId, ...data } = e.data as Record<string, unknown>;
    return plain({ ...data, judged: judgementId !== null && judgementId !== undefined, message: e.message });
  });
}

const frozen = (name: string, log: unknown) => expect(`${JSON.stringify(log, null, 2)}\n`).toMatchFileSnapshot(`./__snapshots__/autopilot-film/${name}.json`);

describe("a single film's autopilot actions are frozen (kind FILM)", () => {
  it('the walk from an approved dossier to the render request, the architecture sent back once', { timeout: 240_000 }, async () => {
    const s = await start();
    s.ai.judgements.STORY = [{ verdict: 'SEND_BACK', summary: 'The cold open buries the question (test).', fixes: [{ instruction: 'Open on the Proefman court case and pose the central question in the first sequence (test).', target: '1' }], score: 6 }];
    const id = await approvedDossier(s);
    await s.call('POST', `/api/projects/${id}/autopilot/run`);
    await drive(s.c);
    expect((await db.project.findUniqueOrThrow({ where: { id } })).status).toBe('STORYBOARD_APPROVED');
    const approvals = await db.approval.findMany({ where: { projectId: id }, orderBy: { createdAt: 'asc' } });
    await frozen('walk', { actions: await actions(id), approvals: approvals.map((a) => [a.gate, a.decision, a.decidedBy, a.notes?.slice(0, 40)]) });
    const render = await db.animationRender.findFirstOrThrow({ where: { projectId: id } });
    await db.job.update({ where: { id: render.jobId! }, data: { status: 'CANCELLED' } });
  });

  it('an escalated script, a nudge that changes nothing, and the person handing back', { timeout: 120_000 }, async () => {
    const s = await start();
    s.ai.judgements.SCRIPT = [{ verdict: 'ESCALATE', summary: 'The death toll in section 2 cannot be settled from the dossier (test).', risks: [{ flag: 'FACTUAL_UNCERTAINTY', severity: 'HIGH', detail: 'Sources disagree on the figure (test).' }] }];
    const id = await approvedDossier(s);
    await s.c.autopilot.advance(id);
    await drive(s.c);
    await s.call('POST', `/api/projects/${id}/autopilot/run`);
    await s.c.autopilot.settled();
    const before = await actions(id);
    expect((await s.call('POST', `/api/projects/${id}/approvals`, { gate: 'SCRIPT', decision: 'APPROVED', notes: 'Checked the figure myself (test).' })).statusCode).toBe(201);
    await s.c.autopilot.settled();
    await frozen('escalation', { escalated: before, handedBack: (await actions(id)).slice(before.length) });
  });

  it('the narration: new takes once, and a take that fails again left to the person', { timeout: 180_000 }, async () => {
    const s = await start({ VOICE_CONCURRENCY: '1' });
    s.voice.failFirst = 'once';
    const id = await approvedDossier(s);
    await s.c.autopilot.advance(id);
    await drive(s.c);
    const once = (await actions(id)).filter((a) => ['VOICE', null].includes((a as { gate: string | null }).gate) && (a as { status: string }).status.startsWith('VOICE'));
    const render = await db.animationRender.findFirst({ where: { projectId: id } });
    if (render?.jobId) await db.job.update({ where: { id: render.jobId }, data: { status: 'CANCELLED' } });

    const t = await start({ VOICE_CONCURRENCY: '1' });
    t.voice.failFirst = 'always';
    const again = (await t.c.projects.createProject({ ...tulipInput, title: 'The Tulip Mania, again', targetMinutesMin: 2, targetMinutesMax: 4 }, 'test')).id;
    await db.project.update({ where: { id: again }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
    await seedFakeDossier(db, again);
    await setProjectChannel(db, again, (await db.project.findUniqueOrThrow({ where: { id } })).channelId!);
    await t.c.autopilot.advance(again);
    await drive(t.c);
    expect((await db.project.findUniqueOrThrow({ where: { id: again } })).status).toBe('FAILED');
    // A nudge on the failed project writes nothing more.
    await t.c.autopilot.advance(again);
    const always = (await actions(again)).filter((a) => (a as { status: string }).status.startsWith('VOICE') || (a as { status: string }).status === 'FAILED');
    await frozen('narration', { once, always });
  });

  it('a step over the per-video budget, refused once', async () => {
    const s = await start({ STUDIO_MAX_VIDEO_COST_USD: '2' });
    const id = await approvedDossier(s);
    await db.providerCall.create({ data: { projectId: id, kind: 'AI', provider: 'earlier', operation: 'generateObject', status: 'SUCCEEDED', estimatedCostUsd: 0.9, costBasis: 'ESTIMATED' } });
    await s.c.autopilot.advance(id);
    await s.c.autopilot.advance(id);
    expect(await db.job.count({ where: { projectId: id } })).toBe(0);
    await frozen('budget', await actions(id));
  });

  it('the kill switch off: advice only; at L0 nothing', { timeout: 120_000 }, async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const id = await approvedDossier(s);
    await s.c.autopilot.advance(id);
    await s.c.projects.enqueueJob(id, { type: 'STORY_MINING' }, 'editor');
    await drive(s.c);
    await s.c.autopilot.advance(id);
    const advised = await actions(id);
    await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L0' });
    await s.c.autopilot.advance(id);
    expect(await actions(id)).toEqual(advised);
    await frozen('kill-switch', advised);
  });

  it("a script sent back for a fact check of it as it stands, and the new version's approval", { timeout: 180_000 }, async () => {
    const s = await start();
    const { id, flagged } = await flaggedScript(s);
    const v1 = await db.script.findFirstOrThrow({ where: { projectId: id, version: 1 } });
    const block = await db.scriptBlock.findFirstOrThrow({ where: { scriptId: v1.id, blockKey: flagged } });
    await s.c.scripts.editBlock(block.id, { text: 'The record shows what happened next (edited, test).' }, 'editor');
    await db.providerCall.create({ data: { projectId: id, kind: 'AI', provider: 'earlier', operation: 'generateObject', status: 'SUCCEEDED', estimatedCostUsd: 14 - (await spentUsd(db, id)), costBasis: 'ESTIMATED' } });
    expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    await s.c.autopilot.advance(id);
    await s.c.autopilot.settled();
    expect((await db.job.findFirstOrThrow({ where: { projectId: id, type: 'SCRIPT', status: 'QUEUED' } })).input).toEqual({ revise: { baseVersion: 1, sections: [], factCheck: true } });
    await s.c.runner.runOnce();
    await s.c.autopilot.settled();
    await frozen('script-fact-check', await actions(id));
  });

  it('a script sent back for a revision when the words found wrong are still spoken', { timeout: 180_000 }, async () => {
    const s = await start();
    const { id } = await flaggedScript(s);
    expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    await s.c.autopilot.advance(id);
    await s.c.autopilot.settled();
    const job = await db.job.findFirstOrThrow({ where: { projectId: id, type: 'SCRIPT', status: 'QUEUED' } });
    expect((job.input as { revise: { factCheck?: boolean } }).revise.factCheck).toBeUndefined();
    await frozen('script-revision', await actions(id));
  });

  it('a finished render: judged, packaged and handed to the person (Gate 2), once', { timeout: 120_000 }, async () => {
    const s = await start();
    const id = await rendered(s);
    await s.c.autopilot.advance(id, 'ANIMATION_RENDER succeeded');
    await s.c.autopilot.advance(id);
    expect(await db.judgement.count({ where: { projectId: id, gate: 'ANIMATION' } })).toBe(1);
    await frozen('render', { actions: await actions(id), packages: await db.videoPackage.count({ where: { projectId: id } }) });
  });
});
