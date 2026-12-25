import { HISTORY_ECONOMICS_CHANNEL, QualityReport, historyEconomicsGuide, packSelectionLimits, type JudgePanelView, type ProjectDetailView } from '@docengine/core';
import { createChannel, seedAnimationLibrary, setProjectChannel } from '@docengine/animation';
import { STEP_ESTIMATES_USD, VOICE_ACCOUNT_AGAIN_MS, factCheckEstimateUsd, spentUsd } from '@docengine/judge';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, MockStorageProvider, MockVoiceProvider, ProviderError, createProviders, type NarrationRequest, type NarrationResult, type VoiceLicence } from '@docengine/providers';
import { seedFakeDossier } from '@docengine/story/testing';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { truncateAll } from '@docengine/database/testing';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The Judge and the L1 autopilot on the production wiring, with a scripted
 * model (every stage's calls and the Judge's), a voice and storage that pass
 * for real (in memory, priced, nothing paid) and MOCK images: a project of a
 * channel at L1 walks from an approved dossier through story mining, the
 * architecture (sent back once by the Judge, revised, approved), the script,
 * the whole narration (its takes approved as passing voice QA), the
 * storyboard and the animated render request, the Judge approving each gate;
 * an escalated script waits for the person; a step
 * over the per-video budget escalates; with the kill switch off the Judge
 * only advises; at L0 nothing happens.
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

/** The MOCK voice's audio and timings, as a priced provider that is not a mock would report them. */
class PricedVoice extends MockVoiceProvider {
  override readonly info = { kind: 'VOICE' as const, name: 'test-voice', mock: false, rates: [{ provider: 'test-voice', unit: 'CHARACTERS' as const, usdPerUnit: 0.00001 }] };
  /** The first take asked for fails: once (its new take works), or every time. */
  failFirst: 'once' | 'always' | null = null;
  private failing: string | null = null;
  private failed = 0;
  /** The voice account as the provider would answer for it (KI-913); unset: a provider that cannot be asked. */
  licence?: () => Promise<VoiceLicence>;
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

/** In-memory storage that passes for durable (real narration is refused on storage that is not). */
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

/** A Tulip-shaped project of the history channel at `level`, its dossier approved (RESEARCH_COMPLETE). */
async function approvedDossier(s: Studio, level: 'L0' | 'L1' = 'L1'): Promise<string> {
  const { channelId } = await seedAnimationLibrary(db);
  const set = await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level });
  expect(set.statusCode).toBe(200);
  const p = await s.c.projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await setProjectChannel(db, p.id, channelId);
  return p.id;
}

/** Runs queued jobs (each followed by the autopilot) until nothing is queued but the animated render (left for the render tests). */
async function drive(c: AppContainer, maxJobs = 60): Promise<void> {
  for (let n = 0; n < maxJobs; n++) {
    await c.autopilot.settled();
    const next = await db.job.findFirst({ where: { status: 'QUEUED' }, orderBy: { createdAt: 'asc' }, select: { type: true } });
    if (!next || next.type === 'ANIMATION_RENDER') return;
    await c.runner.runOnce();
  }
  throw new Error('drive: too many jobs');
}

/**
 * A project at L0 the person takes to its script's review (v1): the first draft's fact checker flags the second block
 * of the first section that has one as critically wrong; every later fact check finds nothing.
 */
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
  expect(await status(id)).toBe('SCRIPT_REVIEW');
  expect(flagged).not.toBeNull();
  return { id, flagged: flagged! };
}

/** The ids of a script version's failing checks. */
const failingChecks = async (projectId: string, version: number) => QualityReport.parse((await db.script.findFirstOrThrow({ where: { projectId, version } })).qualityReport).checks.filter((c) => c.status === 'FAIL').map((c) => c.id);
/** Model calls of the script stage since `before`. */
const scriptCalls = (ai: FakeStudioAI, before: Record<string, number>) => Object.fromEntries(Object.entries(ai.calls).filter(([k]) => k.startsWith('script.')).map(([k, n]) => [k, n - (before[k] ?? 0)]).filter(([, n]) => n !== 0));

const truncate = () => truncateAll(db);
const status = async (id: string) => (await db.project.findUniqueOrThrow({ where: { id } })).status;
const actions = async (id: string) => (await db.projectEvent.findMany({ where: { projectId: id, type: 'AUTOPILOT_ACTION' }, orderBy: { createdAt: 'asc' } })).map((e) => ({ ...(e.data as { action: string; gate: string | null }), message: e.message }));

describe('the Judge and the L1 autopilot (scripted model, nothing paid, real database)', () => {
  it('KI-913: a narration the voice account blocks is one card per kind of block; the autopilot plans it again by itself and starts it once the account allows it', { timeout: 180_000 }, async () => {
    const s = await start();
    const id = await approvedDossier(s);
    const paid = (creditsLeft: number | null): VoiceLicence => ({ commercial: true, plan: 'creator', detail: 'creator (test)', creditsLeft });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      // The story, the script and their gates need no voice: the walk stops where the narration would start.
      s.voice.licence = async () => ({ commercial: false, plan: 'free', detail: 'free (test)' });
      const cards = async () => (await actions(id)).filter((a) => a.action === 'ESCALATED' && a.gate === 'VOICE');
      await s.c.autopilot.advance(id);
      await drive(s.c);
      expect(await status(id)).toBe('SCRIPT_APPROVED');
      expect(await db.voiceRun.count({ where: { projectId: id } })).toBe(0);
      const first = await cards();
      expect(first).toHaveLength(1);
      expect(first[0]!.message).toBe(
        'The whole-script narration cannot start: The voice account is on the Free plan, which cannot be used for a published video. Upgrade the plan, then start the narration. The Autopilot also looks again by itself every 10 minutes.',
      );
      // Looked at again while nothing changed: no second card.
      await s.c.autopilot.advance(id);
      await s.c.autopilot.settled();
      expect(await cards()).toHaveLength(1);

      // A paid plan with too few credits is another kind of block: one more card, and not one per count.
      s.voice.licence = async () => paid(3);
      await s.c.autopilot.advance(id);
      await s.c.autopilot.settled();
      s.voice.licence = async () => paid(7);
      await s.c.autopilot.advance(id);
      await s.c.autopilot.settled();
      const second = await cards();
      expect(second).toHaveLength(2);
      expect(second[1]!.message).toMatch(/^The whole-script narration cannot start: The voice account has 3 credits left; this narration needs about [\d,]+\. Add credits, then start the narration\. The Autopilot also looks again by itself every 10 minutes\.$/);
      expect(await db.voiceRun.count({ where: { projectId: id } })).toBe(0);

      // The look it owes itself: one timer for the project, and when it fires on an account that can narrate, the narration starts.
      const owed = timers.mock.calls.filter((c) => c[1] === VOICE_ACCOUNT_AGAIN_MS);
      expect(owed).toHaveLength(1);
      s.voice.licence = async () => paid(null);
      (owed[0]![0] as () => void)();
      await s.c.autopilot.settled();
      expect(await status(id)).toBe('VOICE_GENERATING');
      expect((await actions(id)).at(-1)!.message).toMatch(/^Autopilot started the whole-script narration \(voice run 1, /);
    } finally {
      timers.mockRestore();
    }
  });

  it('walks an approved dossier to the animated render request: the Judge approves every gate and sends the architecture back once', { timeout: 240_000 }, async () => {
    const s = await start();
    s.ai.judgements.STORY = [{ verdict: 'SEND_BACK', summary: 'The cold open buries the question (test).', fixes: [{ instruction: 'Open on the Proefman court case and pose the central question in the first sequence (test).', target: '1' }], score: 6 }];
    const id = await approvedDossier(s);
    // The narration's first take has a guessed reading by the time its takes are approved (KI-973).
    const approveAll = s.c.voice.approveAll.bind(s.c.voice);
    vi.spyOn(s.c.voice, 'approveAll').mockImplementation(async (runId, actor) => {
      const chunk = await db.voiceChunk.findFirstOrThrow({ where: { runId, chunkIndex: 0 } });
      const detail = '"1637" was read as "one thousand six hundred and thirty-seven" — check it';
      const guess = { kind: 'SPOKEN_FORM_CHECK', severity: 'WARNING', ref: '#1', detail };
      await db.voiceGeneration.update({ where: { id: chunk.currentGenerationId! }, data: { qa: [guess] } });
      return approveAll(runId, actor);
    });

    // The nudge: story mining starts; from there every settled job hands over to the autopilot.
    await s.call('POST', `/api/projects/${id}/autopilot/run`);
    await drive(s.c);

    // The render request is queued for the approved storyboard; Gate 2 (the finished video) stays the person's.
    expect(await status(id)).toBe('STORYBOARD_APPROVED');
    const render = await db.animationRender.findFirstOrThrow({ where: { projectId: id } });
    expect(render).toMatchObject({ status: 'QUEUED', createdBy: 'autopilot' });
    expect(Number(render.maxCostUsd)).toBeLessThanOrEqual(3);
    expect((await db.job.findUniqueOrThrow({ where: { id: render.jobId! } })).status).toBe('QUEUED');

    // Every gate between the two human ones was the Judge's, with its summary as notes.
    const approvals = await db.approval.findMany({ where: { projectId: id }, orderBy: { createdAt: 'asc' } });
    expect(approvals.map((a) => [a.gate, a.decision, a.decidedBy])).toEqual([
      ['STORY', 'APPROVED', 'judge'],
      ['SCRIPT', 'APPROVED', 'judge'],
      ['VOICE', 'APPROVED', 'judge'],
      ['STORYBOARD', 'APPROVED', 'judge'],
    ]);
    expect(approvals.every((a) => a.notes?.startsWith('Judge ('))).toBe(true);

    // The judgements: append-only, one per artifact version; the architecture's v1 sent back, v2 passed.
    const panel = (await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>();
    const judged = [...panel.judgements].reverse().map((j) => [j.gate, j.artifactVersion, j.verdict]);
    expect(judged).toEqual([
      ['STORY_SELECTION', 1, 'PASS'],
      ['STORY', 1, 'SEND_BACK'],
      ['STORY', 2, 'PASS'],
      ['SCRIPT', 1, 'PASS'],
      ['VOICE', 1, 'PASS'],
      ['STORYBOARD', 1, 'PASS'],
    ]);
    const story1 = panel.judgements.find((j) => j.gate === 'STORY' && j.artifactVersion === 1)!;
    expect(story1).toMatchObject({ precheck: false, advisory: false, model: 'fake-judge', fixes: [{ target: '1' }] });
    expect(story1.costUsd).toBeGreaterThan(0);
    expect(story1.scores.length).toBeGreaterThanOrEqual(4);
    // The channel guide's rules extend the rubric (the history guide's writing rules for the script; its visual and music rules for the storyboard and narration).
    const board = panel.judgements.find((j) => j.gate === 'STORYBOARD')!;
    expect(board.rubricVersion).toMatch(/^storyboard\.1\+guide\.1$/);
    expect(board.scores.some((x) => x.criterion.startsWith('rule-'))).toBe(true);
    // The revision carried the Judge's fix as its brief.
    const v2 = await db.storyArchitecture.findUniqueOrThrow({ where: { projectId_version: { projectId: id, version: 2 } } });
    expect(v2.notes).toContain('Open on the Proefman court case');
    // Each Judge call is in the ledger, with the project.
    const judgeCalls = await db.providerCall.findMany({ where: { projectId: id, request: { path: ['task'], string_starts_with: 'judge.' } } });
    expect(judgeCalls).toHaveLength(6);

    // One event per action, each a sentence ("Judge approved the script v1: …").
    const log = await actions(id);
    expect(log.map((a) => a.action)).toEqual(expect.arrayContaining(['STARTED', 'APPROVED', 'SENT_BACK']));
    expect(log.filter((a) => a.action === 'ESCALATED')).toEqual([]);
    expect(log.find((a) => a.action === 'SENT_BACK')!.message).toMatch(/^Judge sent the story architecture v1 back \(1 of 2\): Open on the Proefman/);
    expect(log.some((a) => /^Judge approved the script v1 \(8\.0\/10\): /.test(a.message))).toBe(true);
    // Nobody has heard the takes, so the line says which are worth it (KI-973).
    const listed = log.find((a) => /^Judge approved \d+ take\(s\) of voice run \d+ that pass voice QA/.test(a.message));
    expect(listed?.message).toMatch(/\. Worth a listen: "1637" was read as "[^"]+" \(#1/);
    expect(log.some((a) => a.action === 'STARTED' && /animated render of storyboard v1/.test(a.message))).toBe(true);
    // The whole narration's takes are all approved by the Judge.
    const takes = await db.voiceGeneration.findMany({ where: { projectId: id, status: 'APPROVED' } });
    expect(takes.length).toBeGreaterThan(0);
    expect(takes.every((t) => t.decidedBy === 'judge')).toBe(true);

    // While the render is queued, the autopilot is working on the animation; the budget is far from spent.
    expect(panel.autopilot).toMatchObject({ state: 'WORKING', stage: 'animation', budget: { capUsd: 15 } });
    expect(panel.autopilot.budget.spentUsd).toBeLessThan(15);
    await db.job.update({ where: { id: render.jobId! }, data: { status: 'CANCELLED' } });
  });

  it('an escalation waits for the person, with the Judge’s reasons; their approval hands back to the autopilot', { timeout: 120_000 }, async () => {
    const s = await start();
    s.ai.judgements.SCRIPT = [{ verdict: 'ESCALATE', summary: 'The death toll in section 2 cannot be settled from the dossier (test).', risks: [{ flag: 'FACTUAL_UNCERTAINTY', severity: 'HIGH', detail: 'Sources disagree on the figure (test).' }] }];
    const id = await approvedDossier(s);
    await s.c.autopilot.advance(id);
    await drive(s.c);
    expect(await status(id)).toBe('SCRIPT_REVIEW');
    const detail = (await s.call('GET', `/api/projects/${id}`)).json<ProjectDetailView>();
    expect(detail.autopilot).toMatchObject({ state: 'WAITING', stage: 'the script' });
    expect(detail.autopilot.reason).toMatch(/^Judge escalated the script v1 to you: The death toll/);
    const j = (await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>().judgements[0]!;
    expect(j).toMatchObject({ gate: 'SCRIPT', verdict: 'ESCALATE', risks: [{ flag: 'FACTUAL_UNCERTAINTY', severity: 'HIGH' }] });
    // A nudge changes nothing: the judgement stands, no second call.
    await s.call('POST', `/api/projects/${id}/autopilot/run`);
    expect(s.ai.judgePrompts.SCRIPT).toHaveLength(1);
    expect(await status(id)).toBe('SCRIPT_REVIEW');

    // The person approves the script: the autopilot moves on to the whole narration.
    const approved = await s.call('POST', `/api/projects/${id}/approvals`, { gate: 'SCRIPT', decision: 'APPROVED', notes: 'Checked the figure myself (test).' });
    expect(approved.statusCode).toBe(201);
    await s.c.autopilot.settled();
    expect(await status(id)).toBe('VOICE_GENERATING');
    expect((await db.approval.findFirstOrThrow({ where: { projectId: id, gate: 'SCRIPT' } })).decidedBy).toBe('dashboard');
    expect((await actions(id)).at(-1)!.message).toMatch(/^Autopilot started the whole-script narration \(voice run 1, /);
    expect((await s.call('GET', `/api/projects/${id}`)).json<ProjectDetailView>().autopilot).toMatchObject({ state: 'WORKING', stage: 'voice' });
  });

  it('the narration: a chunk that fails voice QA is taken again once, then the Judge passes it; one whose new take fails too is left to the person', { timeout: 120_000 }, async () => {
    // One take at a time, so the first take asked for is always chunk 1's (two at once race for "first").
    const s = await start({ VOICE_CONCURRENCY: '1' });
    s.voice.failFirst = 'once';
    const id = await approvedDossier(s);
    await s.c.autopilot.advance(id);
    await drive(s.c);
    const log = await actions(id);
    const regenerated = log.find((a) => a.action === 'REGENERATED')!;
    expect(regenerated.message).toMatch(/^Autopilot asked for new takes of chunk\(s\) 1 of the narration \(voice run 1, assembly v\d+\)/);
    expect(log.find((a) => a.action === 'SENT_BACK' && a.gate === 'VOICE')!.message).toMatch(/^Judge sent the narration .* back \(1 of 1\): Regenerate chunk #1/);
    const voice = (await db.judgement.findMany({ where: { projectId: id, gate: 'VOICE' }, orderBy: { createdAt: 'asc' } })).map((j) => [j.verdict, j.precheck]);
    expect(voice).toEqual([['SEND_BACK', true], ['PASS', false]]);
    expect(await status(id)).toBe('STORYBOARD_APPROVED');

    const t = await start({ VOICE_CONCURRENCY: '1' });
    t.voice.failFirst = 'always';
    await truncate();
    const again = await approvedDossier(t);
    await t.c.autopilot.advance(again);
    await drive(t.c);
    // Its new take failed too: the job that made it failed, and the autopilot leaves it to the person.
    expect(await status(again)).toBe('FAILED');
    const last = (await actions(again)).at(-1)!;
    expect(last).toMatchObject({ action: 'ESCALATED' });
    expect(last.message).toMatch(/^VOICE failed in VOICE_GENERATING: .*Retry it or rewind the project\.$/);
    expect((await actions(again)).filter((a) => a.action === 'REGENERATED')).toHaveLength(1);
    expect((await t.call('GET', `/api/projects/${again}`)).json<ProjectDetailView>().autopilot).toMatchObject({ state: 'WAITING', stage: 'voice' });
  });

  it('refuses a paid step over the per-video budget: spent so far + its estimate', async () => {
    const s = await start({ STUDIO_MAX_VIDEO_COST_USD: '2' });
    const id = await approvedDossier(s);
    await db.providerCall.create({ data: { projectId: id, kind: 'AI', provider: 'earlier', operation: 'generateObject', status: 'SUCCEEDED', estimatedCostUsd: 0.9, costBasis: 'ESTIMATED' } });
    await s.c.autopilot.advance(id);
    expect(await db.job.count({ where: { projectId: id } })).toBe(0);
    const [escalation] = await actions(id);
    expect(escalation).toMatchObject({ action: 'ESCALATED' });
    expect(escalation!.message).toMatch(/^Cost overrun: story mining \(about \$1\.50\) would take this video to \$2\.40, over its budget of \$2\.00 \(STUDIO_MAX_VIDEO_COST_USD; \$0\.90 spent so far\)/);
    const state = (await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>().autopilot;
    expect(state).toMatchObject({ state: 'WAITING', budget: { spentUsd: 0.9, capUsd: 2 } });
    // The same refusal is not logged twice.
    await s.c.autopilot.advance(id);
    expect(await actions(id)).toHaveLength(1);
  });

  it('with the kill switch off the Judge only advises; at L0 nothing is judged', { timeout: 120_000 }, async () => {
    const s = await start({ AUTOPILOT_ENABLED: 'false' });
    const id = await approvedDossier(s);
    await s.c.autopilot.advance(id);
    expect(await db.job.count({ where: { projectId: id } })).toBe(0);
    // The person starts mining; at the story-mining gate the Judge's opinion is recorded and shown, nothing more.
    await s.c.projects.enqueueJob(id, { type: 'STORY_MINING' }, 'editor');
    await drive(s.c);
    expect(await status(id)).toBe('STORY_SELECTION');
    expect(await db.job.count({ where: { projectId: id, type: 'STORY_ARCHITECTURE' } })).toBe(0);
    const panel = (await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>();
    expect(panel.judgements).toEqual([expect.objectContaining({ gate: 'STORY_SELECTION', verdict: 'PASS', advisory: true })]);
    expect(panel.actions).toEqual([expect.objectContaining({ action: 'ADVISED', gate: 'STORY_SELECTION' })]);
    expect(panel.autopilot).toMatchObject({ enabled: false, state: 'WAITING', stage: 'the story selection' });
    // Asked again by a person: a new judgement (advice), never an action.
    const asked = await s.call('POST', `/api/projects/${id}/judge`, {});
    expect(asked.statusCode).toBe(201);
    expect(await db.judgement.count({ where: { projectId: id } })).toBe(2);
    expect(await db.job.count({ where: { projectId: id, type: 'STORY_ARCHITECTURE' } })).toBe(0);

    // At L0 the autopilot never looks.
    await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L0' });
    await db.project.update({ where: { id }, data: { status: 'STORY_SELECTION' } });
    await s.c.autopilot.advance(id);
    expect(await db.judgement.count({ where: { projectId: id } })).toBe(2);
    expect((await s.call('GET', `/api/projects/${id}/judge`)).json<JudgePanelView>().autopilot.state).toBe('OFF');
    const channels = (await s.call('GET', '/api/channels')).json<{ slug: string; autonomyLevel: string }[]>();
    expect(channels.find((ch) => ch.slug === HISTORY_ECONOMICS_CHANNEL.slug)!.autonomyLevel).toBe('L0');
  });

  it('KI-910: an opinion a person asked for is never the verdict the autopilot acts on; it judges the same artifact again for its decision', { timeout: 120_000 }, async () => {
    const s = await start();
    const id = await approvedDossier(s, 'L0');
    // At L0 the person starts mining and asks what the Judge thinks of the selection: advice, nothing moves.
    await s.c.projects.enqueueJob(id, { type: 'STORY_MINING' }, 'editor');
    await drive(s.c);
    expect(await status(id)).toBe('STORY_SELECTION');
    expect(await db.judgement.count({ where: { projectId: id } })).toBe(0);
    const asked = await s.call('POST', `/api/projects/${id}/judge`, {});
    expect(asked.statusCode).toBe(201);
    const advice = await db.judgement.findFirstOrThrow({ where: { projectId: id } });
    expect(advice).toMatchObject({ gate: 'STORY_SELECTION', verdict: 'PASS', advisory: true });
    await s.c.autopilot.settled();
    expect(await status(id)).toBe('STORY_SELECTION');

    // The channel goes to L1: the autopilot decides the gate on a verdict of its own, not on the advice.
    expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    await s.c.autopilot.advance(id);
    await s.c.autopilot.settled();
    const judged = await db.judgement.findMany({ where: { projectId: id, gate: 'STORY_SELECTION' }, orderBy: { createdAt: 'asc' } });
    expect(judged.map((j) => j.advisory)).toEqual([true, false]);
    expect(judged[1]!.artifactId).toBe(advice.artifactId);
    const approved = (await db.projectEvent.findMany({ where: { projectId: id, type: 'AUTOPILOT_ACTION' }, orderBy: { createdAt: 'asc' } })).map((e) => e.data as { action: string; judgementId?: string }).filter((a) => a.action === 'APPROVED');
    expect(approved.map((a) => a.judgementId)).toEqual([judged[1]!.id]);
    expect(await status(id)).not.toBe('STORY_SELECTION');
  });

  it("sends a script back for a fact check of it as it stands when all it lacks is the fact checker's verdict on changed narration, priced as a fact check", { timeout: 120_000 }, async () => {
    const s = await start();
    const { id, flagged } = await flaggedScript(s);
    expect(await failingChecks(id, 1)).toEqual(['fact_check']);
    // The person changes the flagged narration: the gate now waits only for a fact check of the new words.
    const v1 = await db.script.findFirstOrThrow({ where: { projectId: id, version: 1 } });
    const block = await db.scriptBlock.findFirstOrThrow({ where: { scriptId: v1.id, blockKey: flagged } });
    await s.c.scripts.editBlock(block.id, { text: 'The record shows what happened next (edited, test).' }, 'editor');
    expect(await failingChecks(id, 1)).toEqual(['fact_check']);
    expect(QualityReport.parse((await db.script.findUniqueOrThrow({ where: { id: v1.id } })).qualityReport).checks.find((c) => c.id === 'fact_check')!.detail).toMatch(/its narration changed after the fact checker found/);

    // A fact check is priced as one (its default, or the last fact check's spend when more), not as a revision of the script.
    const estimate = await factCheckEstimateUsd(db, id);
    expect(estimate).toBe(STEP_ESTIMATES_USD.FACT_CHECK);
    expect(estimate).toBeLessThan(STEP_ESTIMATES_USD.SCRIPT);
    // $1 of the video's budget is left: the fact check fits, a revision of the script would not.
    await db.providerCall.create({ data: { projectId: id, kind: 'AI', provider: 'earlier', operation: 'generateObject', status: 'SUCCEEDED', estimatedCostUsd: 14 - (await spentUsd(db, id)), costBasis: 'ESTIMATED' } });

    expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    const before = { ...s.ai.calls };
    await s.c.autopilot.advance(id);
    await s.c.autopilot.settled();
    const judged = await db.judgement.findFirstOrThrow({ where: { projectId: id, gate: 'SCRIPT' } });
    expect(judged).toMatchObject({ artifactVersion: 1, verdict: 'SEND_BACK', precheck: true });
    const log = await actions(id);
    expect(log.filter((a) => a.action === 'ESCALATED')).toEqual([]);
    const job = await db.job.findFirstOrThrow({ where: { projectId: id, type: 'SCRIPT', status: 'QUEUED' } });
    expect(job.input).toEqual({ revise: { baseVersion: 1, sections: [], factCheck: true } });
    // The activity says which path the send-back took.
    const sent = log.find((a) => a.action === 'SENT_BACK')!;
    expect(sent).toMatchObject({ gate: 'SCRIPT', revision: 'FACT_CHECK' });
    expect(sent.message).toMatch(new RegExp(`^Judge sent the script v1 back \\(1 of 2\\) for a fact check of v1 as it stands: The fact checker's critical issues are fixed: Block ${flagged.replace('.', '\\.')}: its narration changed`));

    // The fact checker's call alone; the new version passes, and the Judge approves it.
    await s.c.runner.runOnce();
    await s.c.autopilot.settled();
    expect(scriptCalls(s.ai, before)).toEqual({ 'script.factCheck': 1 });
    const v2 = await db.script.findFirstOrThrow({ where: { projectId: id, version: 2 } });
    expect(v2).toMatchObject({ status: 'APPROVED', qualityPassed: true });
    expect(await db.approval.findFirstOrThrow({ where: { projectId: id, gate: 'SCRIPT' } })).toMatchObject({ decision: 'APPROVED', decidedBy: 'judge', scriptId: v2.id });
  });

  it('sends a script back for a revision when the words the fact checker found wrong are still spoken', { timeout: 120_000 }, async () => {
    const s = await start();
    const { id, flagged } = await flaggedScript(s);
    expect(await failingChecks(id, 1)).toEqual(['fact_check']);
    expect((await s.call('PUT', `/api/channels/${HISTORY_ECONOMICS_CHANNEL.slug}/autonomy`, { level: 'L1' })).statusCode).toBe(200);
    await s.c.autopilot.advance(id);
    await s.c.autopilot.settled();
    const job = await db.job.findFirstOrThrow({ where: { projectId: id, type: 'SCRIPT', status: 'QUEUED' } });
    expect(job.input).toMatchObject({ revise: { baseVersion: 1, sections: [] } });
    expect((job.input as { revise: { factCheck?: boolean } }).revise.factCheck).toBeUndefined();
    const sent = (await actions(id)).find((a) => a.action === 'SENT_BACK')!;
    expect(sent).toMatchObject({ gate: 'SCRIPT', revision: 'REVISION' });
    expect(sent.message).toMatch(new RegExp(`^Judge sent the script v1 back \\(1 of 2\\) for a revision of the whole script: The fact checker's critical issues are fixed: Block ${flagged.replace('.', '\\.')}: the fact checker found .* and it is not fixed`));
  });

  it("prices a fact check of a script at its default, or at the project's latest fact check when that cost more", async () => {
    const s = await start();
    const id = await approvedDossier(s, 'L0');
    expect(await factCheckEstimateUsd(db, id)).toBe(STEP_ESTIMATES_USD.FACT_CHECK);
    const job = async () => (await db.job.create({ data: { projectId: id, type: 'SCRIPT', status: 'SUCCEEDED', phaseSeq: 2 } })).id;
    const call = (jobId: string, task: string, usd: number) => db.providerCall.create({ data: { projectId: id, jobId, kind: 'AI', provider: 'test', operation: 'generateObject', status: 'SUCCEEDED', request: { task, step: 'test' }, estimatedCostUsd: usd, costBasis: 'ESTIMATED' } });
    const draft = await job();
    // The writer's spend is not the fact checker's.
    await call(draft, 'script.write', 3);
    await call(draft, 'script.factCheck', 0.3);
    expect(await factCheckEstimateUsd(db, id)).toBe(STEP_ESTIMATES_USD.FACT_CHECK);
    // The fact checker's calls of one job count together (a call tried again).
    await call(draft, 'script.factCheck', 0.6);
    expect(await factCheckEstimateUsd(db, id)).toBeCloseTo(0.9, 6);
    // The latest fact check is the one that counts.
    await call(await job(), 'script.factCheck', 0.2);
    expect(await factCheckEstimateUsd(db, id)).toBe(STEP_ESTIMATES_USD.FACT_CHECK);
  });

  it("approves a short story's selection by its pack's own limits: three units of a 4–7 minute Say What? story go on to the architecture", { timeout: 120_000 }, async () => {
    const s = await start();
    const channel = await createChannel(db, { slug: 'say-what', name: 'Say What?', niche: 'True stories too strange to be made up', guide: { ...historyEconomicsGuide(new Date().toISOString()), profile: SAY_WHAT_PROFILE_V1 } }, 'test');
    const p = await s.c.projects.createProject(tulipInput, 'test');
    const id = p.id;
    await db.project.update({ where: { id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
    await seedFakeDossier(db, id);
    await setProjectChannel(db, id, channel.channelId);

    // At L0 the person mines; the pack is sized for one anthology story: 2–5 units are told.
    await s.c.projects.enqueueJob(id, { type: 'STORY_MINING' }, 'editor');
    await drive(s.c);
    expect(await status(id)).toBe('STORY_SELECTION');
    const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: id }, orderBy: { version: 'desc' } });
    expect(packSelectionLimits(pack.stats)).toEqual({ min: 2, max: 5 });
    // They narrow the selection to three units: enough for the pack, under a full film's five.
    const selected = await db.storyCandidate.findMany({ where: { packId: pack.id, selected: true }, orderBy: { candidateKey: 'asc' } });
    expect(selected.length).toBeGreaterThan(3);
    for (const c of selected.slice(3)) await s.c.projects.editStoryCandidate(c.id, { selected: false }, 'editor');

    // At L1 the Judge passes the selection and the autopilot approves it: the architecture is asked for.
    expect((await s.call('PUT', '/api/channels/say-what/autonomy', { level: 'L1' })).statusCode).toBe(200);
    await s.c.autopilot.advance(id);
    await s.c.autopilot.settled();
    expect((await db.judgement.findFirstOrThrow({ where: { projectId: id, gate: 'STORY_SELECTION' } })).verdict).toBe('PASS');
    const log = await actions(id);
    expect(log.filter((a) => a.action === 'ESCALATED')).toEqual([]);
    expect(log).toContainEqual(expect.objectContaining({ action: 'APPROVED', gate: 'STORY_SELECTION' }));
    expect(await db.job.count({ where: { projectId: id, type: 'STORY_ARCHITECTURE', status: 'QUEUED' } })).toBe(1);
  });

  it('raises nothing when the owner rewinds the film between the autopilot\'s look and its start: the step it tried no longer applies', { timeout: 60_000 }, async () => {
    const s = await start();
    const id = await approvedDossier(s);
    // The owner's rewind lands after the autopilot read RESEARCH_COMPLETE and before its start reaches the database.
    const enqueue = s.c.projects.enqueueJob.bind(s.c.projects);
    let raced = 0;
    s.c.projects.enqueueJob = (async (...args: Parameters<typeof enqueue>) => {
      if (args[0] === id && raced++ === 0) await db.project.update({ where: { id }, data: { status: 'RESEARCHING', phaseSeq: { increment: 1 }, statusChangedAt: new Date() } });
      return enqueue(...args);
    }) as typeof s.c.projects.enqueueJob;
    await s.c.autopilot.advance(id, 'test: the race');
    await s.c.autopilot.settled();
    expect(raced).toBe(1);
    expect((await db.project.findUniqueOrThrow({ where: { id } })).status).toBe('RESEARCHING');
    expect(await db.job.count({ where: { projectId: id, status: { in: ['QUEUED', 'RUNNING'] } } })).toBe(0);
    expect((await actions(id)).filter((a) => a.action === 'ESCALATED')).toEqual([]);
  });
});
