import { EPISODE_ESCALATED, EPISODE_STATUS_CHANGED, EPISODE_STORY_REOPENED, EpisodeEscalatedData, EpisodeStatusChangedData } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { afterEach, describe, expect, it } from 'vitest';
import type { EpisodeFrameFixture } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { DIGEST_MAX_CHARS } from '../artifacts.ts';
import { Judge } from '../judge.ts';
import { Publisher } from '../publisher.ts';
import { FakeStudioAI } from '../testing.ts';
import { EPISODE_BUDGET_GRANTED, EpisodeBudgetGrantData, episodeBudget } from './budget.ts';
import { seedCall } from './cost-fixtures.ts';
import { episodeCostReport } from './costs.ts';
import { EpisodeDirector, type AdvanceResult } from './director.ts';
import { FINAL_TARGET_RULE, TOO_LARGE_PREFIX } from './final-artifact.ts';
import { approvedStoryboard, assembled, fakeAnimation, fakePackager, PRODUCING_STAND_IN, qaDone, renderedEpisode, segmentRendered } from './finish-fixtures.ts';
import { loadFinish } from './steps/assembling.ts';
import { EPISODE_DIRECTOR_WAITING, STALL_LOOKS, STALL_MIN_MS } from './steps/waiting.ts';
import { loadSnapshot } from './director-ctx.ts';
import { EPISODE_FIX_ROUTED, EPISODE_PACKAGING_ESTIMATE_USD, EpisodeFixRoutedData, FIX_ROUTE_ESTIMATES_USD, FIX_TAIL_USD, GATE2_REJECTED, NEW_CUT_FRAME_USD, RENDER_AGAIN_IS_YOURS, routeBrief, routedFix, sendBacksUsed } from './fix-routes.ts';
import { EpisodeService, STALE_CUT } from './service.ts';

/**
 * QA → FINAL → Gate 2 in the EpisodeDirector on a real database (A5b3), with the real Judge on a scripted AI, a
 * scripted Packager and animation service, the jobs simulated as their stages end them, and a stand-in for production
 * (A5b2's PRODUCING). A PASS waits at Gate 2; the Judge's send-back of a story's pictures reopens it (its grant) and
 * asks for one render again, and the next cut reuses every other segment; a digest too large to judge is a FINAL
 * judgement of the Director's own and a hold; the owner's rejection at Gate 2 is refused while the cut uploads, and
 * otherwise routed to a new cut; a finished story rewound by hand can be reopened by its owner. After every look the
 * episode's committed cost stays within its cap; each cut has one FINAL judgement; the cost report adds up to the
 * provider calls. Nothing is paid.
 */

const db = useTestDatabase();
let directors: EpisodeDirector[] = [];

afterEach(async () => {
  for (const d of directors) {
    d.stop();
    await d.settled();
  }
  directors = [];
});

const unused = () => {
  throw new Error('not used by the FINAL gate (test)');
};

function studio(o: { renderUsd?: number; clock?: () => Date } = {}) {
  const ai = new FakeStudioAI();
  const judge = new Judge({ db, providers: { ai }, voice: { qaOf: unused }, storyboards: { view: unused } });
  const { packager, calls: packaged } = fakePackager();
  const { animation, renders } = fakeAnimation(db, o.renderUsd === undefined ? {} : { totalUsd: o.renderUsd });
  const projects = new ProjectService({ db });
  const nudged: string[] = [];
  const d = new EpisodeDirector({ db, projects, judge, packager, fixes: { projects, animation, renderCeilingUsd: 10 }, videoCeilingUsd: 20, handlers: { PRODUCING: PRODUCING_STAND_IN }, nudgeMember: () => undefined, ...(o.clock ? { clock: o.clock } : {}) });
  directors.push(d);
  const publisher = new Publisher({ db, providers: { storage: {} as never }, packager: {} as never, videoCapUsd: 20, key: Buffer.alloc(32, 7), youtube: null });
  const service = new EpisodeService({ db, projects, videoCeilingUsd: 20, publisher, nudgeMember: (id) => void nudged.push(id) });
  return { ai, d, packaged, renders, service, nudged };
}
type Studio = ReturnType<typeof studio>;

/** An advance, then the budget rule: what the episode has committed never passes its cap. */
async function look(s: Studio, episodeId: string): Promise<AdvanceResult> {
  const r = await s.d.advance(episodeId, 'test');
  const b = await episodeBudget(db, episodeId);
  expect(b.committedUsd).toBeLessThanOrEqual(b.episodeCapUsd);
  return r;
}

const cuts = (episodeId: string) => db.episodeCut.findMany({ where: { episodeId }, orderBy: { version: 'asc' } });
const eventsOf = (projectId: string, type: string) => db.projectEvent.findMany({ where: { projectId, type }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const finalJudgements = (frameProjectId: string) => db.judgement.findMany({ where: { projectId: frameProjectId, gate: 'EPISODE_FINAL' }, orderBy: { createdAt: 'asc' } });
const statusEvents = async (frameProjectId: string) => (await eventsOf(frameProjectId, EPISODE_STATUS_CHANGED)).map((e) => EpisodeStatusChangedData.parse(e.data));
const escalations = async (frameProjectId: string) => (await eventsOf(frameProjectId, EPISODE_ESCALATED)).map((e) => EpisodeEscalatedData.parse(e.data));
const grants = async (frameProjectId: string) => (await eventsOf(frameProjectId, EPISODE_BUDGET_GRANTED)).map((e) => EpisodeBudgetGrantData.parse(e.data));
const episodeRow = (id: string) => db.episode.findUniqueOrThrow({ where: { id } });

/** The newest cut through assembly, QA (clean, or with the given warnings) and on: the look that packages and judges it. */
async function throughQa(s: Studio, f: EpisodeFrameFixture, warnings: { ref: string; message: string }[] = []) {
  await look(s, f.episodeId);
  const cut = (await cuts(f.episodeId)).at(-1)!;
  await assembled(db, f, cut.id);
  expect(await look(s, f.episodeId)).toMatchObject({ status: 'QA', waiting: `QA reviews cut v${cut.version}` });
  await qaDone(db, f, cut.id, [], warnings);
  return { r: await look(s, f.episodeId), cut };
}

/**
 * SW-049: the Judge's send-back of a story's pictures is never routed by the Director (a finished video is never
 * rendered again on its own): the cut waits at Gate 2 with it, nothing rendered. The owner's rejection there routes it.
 */
async function ownerSendsBack(s: Studio, f: EpisodeFrameFixture, judged: AdvanceResult, cut: { id: string; version: number }, reason: string) {
  expect(judged).toMatchObject({ outcome: 'ADVANCED', status: 'AWAITING_APPROVAL', waiting: `cut v${cut.version} waits for the owner's decision at Gate 2` });
  expect((await statusEvents(f.frameProjectId)).at(-1)!.reason).toContain(`The Judge would send cut v${cut.version} back`);
  expect((await statusEvents(f.frameProjectId)).at(-1)!.reason).toContain(RENDER_AGAIN_IS_YOURS);
  expect(await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).toMatchObject({ status: 'READY', rejectedBy: null });
  expect(await eventsOf(f.frameProjectId, EPISODE_FIX_ROUTED)).toHaveLength(0);
  expect(s.renders).toHaveLength(0);
  await s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: cut.id, reason, target: ['S1'], kind: 'visual' }, 'owner');
}

/** Every cut has one FINAL judgement at most (one per gate and artifact). */
async function oneJudgementPerCut(f: EpisodeFrameFixture) {
  const rows = await finalJudgements(f.frameProjectId);
  const byCut = new Map<string, number>();
  for (const j of rows) byCut.set(j.artifactId, (byCut.get(j.artifactId) ?? 0) + 1);
  expect([...byCut.values()].every((n) => n === 1)).toBe(true);
  return rows;
}

/** The episode's cost report totals what the ledger holds for its projects. */
async function costsAddUp(f: EpisodeFrameFixture) {
  const ids = [f.frameProjectId, ...f.stories.map((s) => s.projectId)];
  const [ledger] = await db.$queryRaw<{ calls: number; actual: string; estimated: string }[]>`
    SELECT COUNT(*)::int AS calls, COALESCE(SUM(actual_cost_usd), 0)::text AS actual,
           COALESCE(SUM(estimated_cost_usd) FILTER (WHERE actual_cost_usd IS NULL), 0)::text AS estimated
      FROM provider_calls WHERE project_id = ANY(${ids}::uuid[])`;
  const report = await episodeCostReport(db, f.episodeId);
  expect(report.totals.calls).toBe(ledger!.calls);
  expect(report.totals.actualUsd).toBeCloseTo(Number(ledger!.actual), 6);
  expect(report.totals.estimatedUsd).toBeCloseTo(Number(ledger!.estimated), 6);
  return report;
}

describe('FINAL', () => {
  it('PASS: the cut is packaged, judged once at EPISODE_FINAL under its own identity, and waits at Gate 2', async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const { r, cut } = await throughQa(s, f);
    expect(r).toMatchObject({ outcome: 'ADVANCED', status: 'AWAITING_APPROVAL', waiting: "cut v1 waits for the owner's decision at Gate 2" });
    expect(s.packaged).toEqual([cut.id]);

    const [j, ...more] = await oneJudgementPerCut(f);
    expect(more).toHaveLength(0);
    expect(j).toMatchObject({ projectId: f.frameProjectId, gate: 'EPISODE_FINAL', artifactKind: 'episode_final', artifactId: cut.id, artifactVersion: 1, verdict: 'PASS', advisory: false, precheck: false });
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).finalJudgementId).toBe(j!.id);
    const prompt = s.ai.judgePrompts.EPISODE_FINAL ?? [];
    expect(prompt).toHaveLength(1);
    expect(prompt[0]).toContain(FINAL_TARGET_RULE);
    expect(prompt[0]).toContain('## Running order');
    expect((await statusEvents(f.frameProjectId)).at(-1)).toMatchObject({ from: 'QA', to: 'AWAITING_APPROVAL', by: 'director' });
    expect((await statusEvents(f.frameProjectId)).at(-1)!.reason).toMatch(/^The Judge passed cut v1 .*It waits for your decision at Gate 2$/);

    // Looked at again: nothing is judged or packaged twice.
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect(s.ai.judgePrompts.EPISODE_FINAL).toHaveLength(1);
    expect(s.packaged).toHaveLength(1);
    const report = await costsAddUp(f);
    expect(report.totals.calls).toBeGreaterThan(0);
  });

  it("STORY fix (SW-049): the Judge's send-back of a story's pictures waits at Gate 2; the owner's rejection reopens the story with its grant, asks for one render again, and the next cut reuses every other segment", async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const s1 = f.stories[0]!;
    await approvedStoryboard(db, s1);
    const instruction = 'The picture of the clock tower in the second shot is blurred: render that shot sharper.';
    s.ai.judgements.EPISODE_FINAL = [{ verdict: 'SEND_BACK', summary: 'One story shot lets the episode down (test).', fixes: [{ target: 'S1', instruction }] }];

    const { r: judged, cut: v1 } = await throughQa(s, f);
    await ownerSendsBack(s, f, judged, v1, instruction);
    const r = await look(s, f.episodeId);
    expect(r).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING', waiting: 'production renders S1 (test stand-in)' });
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: v1.id } })).toMatchObject({ status: 'REJECTED', rejectedBy: 'owner' });
    const [routed] = await eventsOf(f.frameProjectId, EPISODE_FIX_ROUTED);
    const fix = EpisodeFixRoutedData.parse(routed!.data);
    expect(fix).toMatchObject({ cutId: v1.id, cutVersion: 1, source: 'owner', by: 'owner' });
    expect(fix.routes).toEqual([expect.objectContaining({ kind: 'STORY_VISUAL', segments: ['S1'], projectId: s1.projectId })]);
    const storyGrant = FIX_ROUTE_ESTIMATES_USD.STORY_VISUAL - FIX_TAIL_USD;
    expect(fix.grants).toEqual(
      expect.arrayContaining([
        { projectId: s1.projectId, usd: storyGrant, reopened: true },
        { projectId: f.frameProjectId, usd: FIX_TAIL_USD, reopened: false },
      ]),
    );
    expect((await grants(f.frameProjectId)).map((g) => [g.projectId, g.usd])).toEqual(
      expect.arrayContaining([
        [s1.projectId, storyGrant],
        [f.frameProjectId, FIX_TAIL_USD],
      ]),
    );
    expect(await eventsOf(f.frameProjectId, EPISODE_STORY_REOPENED)).toHaveLength(1);
    expect(s.renders).toEqual([expect.objectContaining({ projectId: s1.projectId, fixes: { '*': [instruction] } })]);

    // Looked at again while it renders: one render, nothing else asked for.
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(s.renders).toHaveLength(1);

    // Rendered again: a new cut, every other segment as it was.
    await segmentRendered(db, f.episodeId, 'S1', s1.projectId);
    const { r: after, cut: v2 } = await throughQa(s, f);
    expect(v2.version).toBe(2);
    const segs = (c: { manifest: unknown }) => (c.manifest as { segments: { key: string; assetId: string; inputHash: string }[] }).segments;
    const [m1, m2] = [segs(v1), segs(v2)];
    expect(m2.map((x) => x.key)).toEqual(m1.map((x) => x.key));
    for (const x of m2) {
      const before = m1.find((y) => y.key === x.key)!;
      if (x.key === 'S1') expect(x.assetId).not.toBe(before.assetId);
      else expect([x.assetId, x.inputHash]).toEqual([before.assetId, before.inputHash]);
    }
    expect(after).toMatchObject({ status: 'AWAITING_APPROVAL', waiting: "cut v2 waits for the owner's decision at Gate 2" });
    expect(s.renders).toHaveLength(1);
    expect(await db.job.count({ where: { projectId: f.frameProjectId, type: 'EPISODE_FRAME_RENDER' } })).toBe(0);
    expect(s.packaged).toEqual([v1.id, v2.id]);
    expect((await oneJudgementPerCut(f)).map((j) => [j.artifactVersion, j.verdict])).toEqual([
      [1, 'SEND_BACK'],
      [2, 'PASS'],
    ]);
    await costsAddUp(f);
  });

  it("a story's render again over what the story has left: the owner's answer grants the story the shortfall once; over the render ceiling, a grant changes nothing (review SHOULD-FIX 2)", async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const s1 = f.stories[0]!;
    await approvedStoryboard(db, s1);
    // S1 has spent most of its cap: after the fix's grant it has $0.70 left. Its render again is
    // estimated at $1.50, and what a render needs is asked for: $2 over that (renderNeedUsd, KI-984).
    const cap = (await episodeBudget(db, f.episodeId)).members.find((m) => m.projectId === s1.projectId)!.capUsd;
    await seedCall(db, { projectId: s1.projectId, task: 'animation.render', actualUsd: cap + (FIX_ROUTE_ESTIMATES_USD.STORY_VISUAL - FIX_TAIL_USD) - 0.7 });
    s.ai.judgements.EPISODE_FINAL = [{ verdict: 'SEND_BACK', summary: 'One story shot lets the episode down (test).', fixes: [{ target: 'S1', instruction: 'The second shot is blurred: render it sharper.' }] }];
    const { r: judged, cut: v1 } = await throughQa(s, f);
    await ownerSendsBack(s, f, judged, v1, 'The second shot is blurred: render it sharper.');
    const r = await look(s, f.episodeId);
    expect(r).toMatchObject({ outcome: 'HELD', status: 'AWAITING_APPROVAL' });
    const key = `fix-render-budget:${v1.id}:${s1.projectId}`;
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'budget', code: 'budget', key, choices: [{ action: 'CONTINUE', label: 'Grant the story $2.80 and render it again' }] });
    expect(s.renders).toHaveLength(0);
    await s.service.resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(s.renders).toHaveLength(1);
    const forKey = (await grants(f.frameProjectId)).filter((g) => (g as { holdKey?: string }).holdKey === key);
    expect(forKey.map((g) => [g.projectId, g.usd])).toEqual([[s1.projectId, 2.8]]);
    await look(s, f.episodeId);
    expect((await grants(f.frameProjectId)).filter((g) => (g as { holdKey?: string }).holdKey === key)).toHaveLength(1);

    // Over the most one render may cost: the hold says so, and its answer grants nothing.
    const t = studio({ renderUsd: 11 });
    const g = await renderedEpisode(db);
    await approvedStoryboard(db, g.stories[0]!);
    t.ai.judgements.EPISODE_FINAL = [{ verdict: 'SEND_BACK', summary: 'One story shot (test).', fixes: [{ target: 'S1', instruction: 'The second shot is blurred: render it sharper.' }] }];
    const { r: judgedG, cut: g1 } = await throughQa(t, g);
    await ownerSendsBack(t, g, judgedG, g1, 'The second shot is blurred: render it sharper.');
    const held = await look(t, g.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD' });
    expect(held.waiting).toContain('a grant changes nothing');
    const before = (await grants(g.frameProjectId)).length;
    await t.service.resume(g.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(t, g.episodeId)).toMatchObject({ outcome: 'HELD' });
    expect(await grants(g.frameProjectId)).toHaveLength(before);
    expect(t.renders).toHaveLength(0);
  });

  it('KI-984: a story far over its share, sent back: the owner is asked for its render, the grant books what is overspent too, and one render is asked for', async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    await db.episode.update({ where: { id: f.episodeId }, data: { episodeCapUsd: 200 } });
    const s1 = f.stories[0]!;
    await approvedStoryboard(db, s1);
    const member = async () => (await episodeBudget(db, f.episodeId)).members.find((m) => m.projectId === s1.projectId)!;
    // As story 1 was: about five times its share is spent on it.
    await seedCall(db, { projectId: s1.projectId, task: 'animation.render', actualUsd: (await member()).capUsd * 5 });
    const { r: judged, cut } = await throughQa(s, f);
    expect(judged).toMatchObject({ status: 'AWAITING_APPROVAL' });
    await s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: cut.id, reason: 'The second shot is blurred: render it sharper.', target: ['S1'], kind: 'visual' }, 'owner');
    expect(await look(s, f.episodeId)).toMatchObject({ outcome: 'HELD' });
    const key = `fix-render-budget:${cut.id}:${s1.projectId}`;
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'budget', key, choices: [{ action: 'CONTINUE', label: 'Grant the story $3.50 and render it again' }], numbers: { estimateUsd: 1.5, grantUsd: 3.5 } });
    const before = { committed: (await episodeBudget(db, f.episodeId)).committedUsd, over: (await member()).spentUsd - (await member()).capUsd };
    expect(before.over).toBeGreaterThan(20);
    await s.service.resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(s.renders).toHaveLength(1);
    const mine = (await grants(f.frameProjectId)).filter((g) => (g as { holdKey?: string }).holdKey === key);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.usd).toBeCloseTo(before.over + 3.5, 2);
    expect((await episodeBudget(db, f.episodeId)).committedUsd - before.committed).toBeCloseTo(3.5, 2);
    await costsAddUp(f);
  });

  it(`a story sent back that production never takes up is held by the one stall watch: ${STALL_LOOKS} looks over ${STALL_MIN_MS / 60_000} min or more with nothing in progress (review SHOULD-FIX 8)`, async () => {
    let now = Date.now();
    const s = studio({ clock: () => new Date(now) });
    const f = await renderedEpisode(db);
    const s1 = f.stories[0]!;
    await approvedStoryboard(db, s1);
    s.ai.judgements.EPISODE_FINAL = [{ verdict: 'SEND_BACK', summary: 'One story shot lets the episode down (test).', fixes: [{ target: 'S1', instruction: 'The second shot is blurred: render it sharper.' }] }];
    const { r: judged, cut: v1 } = await throughQa(s, f);
    await ownerSendsBack(s, f, judged, v1, 'The second shot is blurred: render it sharper.');
    const r = await look(s, f.episodeId);
    expect(r).toMatchObject({ status: 'PRODUCING', waiting: 'production renders S1 (test stand-in)' });
    // The render ends, and S1 is never made again from it: nothing runs or changes for it. A look a minute.
    await db.animationRender.update({ where: { id: s.renders[0]!.renderId }, data: { status: 'SUCCEEDED' } });
    const waits: AdvanceResult[] = [];
    let held: AdvanceResult | null = null;
    for (let i = 0; i < 2 * STALL_LOOKS && !held; i++) {
      now += 60_000;
      const l = await look(s, f.episodeId);
      if (l.outcome === 'HELD') held = l;
      else waits.push(l);
    }
    // The look that moved the episode to PRODUCING was the first: STALL_LOOKS in all, the last STALL_MIN_MS after it.
    expect(waits).toHaveLength(STALL_LOOKS - 2);
    expect(waits.every((w) => w.outcome === 'ADVANCED' && w.status === 'PRODUCING' && w.waiting === 'production renders S1 (test stand-in)')).toBe(true);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    expect(held!.waiting).toMatch(new RegExp(`^The episode has waited ${STALL_MIN_MS / 60_000} min in PRODUCING \\(${STALL_LOOKS} looks\\) with nothing running and nothing changed: production renders S1 \\(test stand-in\\)`));
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'job-failed', code: 'stalled' });
    const kept = await db.projectEvent.findMany({ where: { projectId: f.frameProjectId, type: EPISODE_DIRECTOR_WAITING }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { data: true } });
    expect(kept.at(-1)?.data).toMatchObject({ episodeId: f.episodeId, status: 'PRODUCING', why: 'production renders S1 (test stand-in)', idle: true, looks: STALL_LOOKS - 1 });
    expect(s.renders).toHaveLength(1);
  });

  it('a digest too large to judge: a FINAL judgement of the Director\'s own and a hold; the owner takes it to Gate 2 unjudged', async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const warnings = Array.from({ length: Math.ceil(DIGEST_MAX_CHARS / 100) + 20 }, (_, i) => ({ ref: `S${(i % 2) + 1}`, message: `Frame ${i}: the caption sits a little low over the picture and could move up a line (test).` }));
    // KI-910: QA's warnings alone no longer make a digest too large (the first of them are listed, the rest counted),
    // so what is too long here is the episode's own text, which the digest carries whole.
    await db.episode.update({ where: { id: f.episodeId }, data: { logline: 'A line the Judge reads whole (test). '.repeat(Math.ceil(DIGEST_MAX_CHARS / 36) + 1) } });
    const { r, cut } = await throughQa(s, f, warnings);
    expect(r).toMatchObject({ outcome: 'HELD', status: 'QA' });
    expect(r.waiting).toContain(TOO_LARGE_PREFIX);
    const [j, ...more] = await oneJudgementPerCut(f);
    expect(more).toHaveLength(0);
    expect(j).toMatchObject({ artifactId: cut.id, artifactVersion: 1, verdict: 'ESCALATE', precheck: true, advisory: false, providerCallId: null });
    expect(j!.summary.startsWith(TOO_LARGE_PREFIX)).toBe(true);
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).finalJudgementId).toBe(j!.id);
    expect(s.ai.judgePrompts.EPISODE_FINAL ?? []).toHaveLength(0);
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'final', code: 'judge-escalated', key: `final-digest:${cut.id}` });

    await s.service.resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'AWAITING_APPROVAL' });
    expect((await statusEvents(f.frameProjectId)).at(-1)!.reason).toContain('goes to Gate 2 unjudged');
    expect(await finalJudgements(f.frameProjectId)).toHaveLength(1);
    expect(s.ai.judgePrompts.EPISODE_FINAL ?? []).toHaveLength(0);
  });
});

describe('Gate 2', () => {
  it('refuses a rejection while the approved cut uploads (409), and nothing is changed', async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const { cut } = await throughQa(s, f);
    // Approved at Gate 2, its upload running (as the Publisher leaves them).
    await db.$transaction(async (tx) => {
      await tx.approval.create({ data: { projectId: f.frameProjectId, gate: 'FINAL_VIDEO', decision: 'APPROVED', notes: 'Publish it (test).', decidedBy: 'owner', projectStatus: 'VOICE_COMPLETE', episodeCutId: cut.id } });
      await tx.episodeCut.update({ where: { id: cut.id }, data: { status: 'APPROVED' } });
      await tx.episode.update({ where: { id: f.episodeId }, data: { status: 'APPROVED' } });
      await tx.publication.create({ data: { projectId: f.frameProjectId, channelId: f.channel.channelId, renderId: cut.id, episodeCutId: cut.id, title: 'Things That Refused to Behave (test)', status: 'UPLOADING', approvedBy: 'owner', attempts: 1 } });
    });
    const before = { cut: await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } }), episode: await episodeRow(f.episodeId) };

    await expect(s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: cut.id, reason: 'The clock tower shot is blurred (test).', target: ['S1'], kind: 'visual' }, 'owner')).rejects.toThrow(/being uploaded right now/);
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).toEqual(before.cut);
    expect(await episodeRow(f.episodeId)).toEqual(before.episode);
    expect((await db.approval.findMany({ where: { episodeCutId: cut.id } })).map((a) => a.decision)).toEqual(['APPROVED']);
    expect(await eventsOf(f.frameProjectId, GATE2_REJECTED)).toHaveLength(0);
    expect((await db.publication.findFirstOrThrow({ where: { episodeCutId: cut.id } })).status).toBe('UPLOADING');

    // The Director records the approval and waits for the upload.
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'APPROVED', waiting: 'the publication of cut v1 is uploading' });
    expect((await statusEvents(f.frameProjectId)).at(-1)).toMatchObject({ from: 'AWAITING_APPROVAL', to: 'APPROVED', by: 'owner' });
  });

  it("routes the owner's rejection under the Director's lease and makes a new cut", async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const { cut: v1 } = await throughQa(s, f);
    const reason = 'The titles promise a ghost story, and it is not one (test).';
    expect(await s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: v1.id, reason, target: ['PACKAGE'] }, 'owner')).toMatchObject({ decision: 'REJECT', cutId: v1.id, status: 'AWAITING_APPROVAL', withdrawn: 0 });
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: v1.id } })).toMatchObject({ status: 'REJECTED', rejectedBy: 'owner', rejectionReason: reason, rejectionTarget: ['PACKAGE'] });
    expect(await eventsOf(f.frameProjectId, GATE2_REJECTED)).toHaveLength(1);

    expect(await look(s, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v2 is being assembled' });
    const fix = EpisodeFixRoutedData.parse((await eventsOf(f.frameProjectId, EPISODE_FIX_ROUTED))[0]!.data);
    expect(fix).toMatchObject({ cutId: v1.id, source: 'owner', by: 'owner' });
    expect(fix.routes.map((r) => r.kind)).toEqual(['PACKAGE']);
    expect(fix.grants).toEqual([{ projectId: f.frameProjectId, usd: FIX_ROUTE_ESTIMATES_USD.PACKAGE, reopened: false }]);
    expect((await statusEvents(f.frameProjectId)).at(-1)).toMatchObject({ from: 'AWAITING_APPROVAL', to: 'ASSEMBLING' });
    // The same segments: the new cut's hash is the rejected one's (its master is reused by the assembler).
    const [, v2] = await cuts(f.episodeId);
    expect(v2!.manifestHash).toBe(v1.manifestHash);

    // The new cut through QA, packaged again and judged: back at Gate 2.
    await assembled(db, f, v2!.id);
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'QA', waiting: 'QA reviews cut v2' });
    await qaDone(db, f, v2!.id);
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'AWAITING_APPROVAL', waiting: "cut v2 waits for the owner's decision at Gate 2" });
    expect(s.packaged).toEqual([v1.id, v2!.id]);
    // A rejection that names the cut the owner saw before (v1) is refused, and nothing is changed: v2 waits now.
    await expect(s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: v1.id, reason, target: ['PACKAGE'] }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: STALE_CUT });
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: v2!.id } })).toMatchObject({ status: 'READY', rejectedBy: null });
    expect(await eventsOf(f.frameProjectId, GATE2_REJECTED)).toHaveLength(1);
    await oneJudgementPerCut(f);
    await costsAddUp(f);
  });

  it("an owner whose name is 'judge' is the owner: their rejection is routed as theirs and spends no send-back (review nit)", async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const { cut: v1 } = await throughQa(s, f);
    await s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: v1.id, reason: 'The titles promise a ghost story, and it is not one (test).', target: ['PACKAGE'] }, 'judge');
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'ASSEMBLING' });
    const fix = EpisodeFixRoutedData.parse((await eventsOf(f.frameProjectId, EPISODE_FIX_ROUTED))[0]!.data);
    expect(fix).toMatchObject({ cutId: v1.id, source: 'owner', by: 'judge' });
    const snap = (await loadSnapshot(db, f.episodeId))!;
    const state = await loadFinish(db, snap);
    expect(state.cuts.map((c) => [c.version, c.status, c.rejectedBy, c.rejectedSource])).toEqual([
      [1, 'REJECTED', 'judge', 'owner'],
      [2, 'ASSEMBLING', null, null],
    ]);
    expect(sendBacksUsed(state.cuts)).toBe(0);
  });

  it("a story's and a connective segment's pictures rejected together: the frame's fix is rendered once the story is made again; a failed render is asked again once, then the owner is told (review MUST-FIX 3)", async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const s1 = f.stories[0]!;
    await approvedStoryboard(db, s1);
    const { cut: v1 } = await throughQa(s, f);
    const coldOpenBefore = (await db.episodeSegment.findFirstOrThrow({ where: { episodeId: f.episodeId, segmentKey: 'COLD_OPEN' } })).assetId;
    await s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: v1.id, reason: 'The clock tower is blurred and the cold open is too dark (test).', target: ['S1', 'COLD_OPEN'], kind: 'visual' }, 'owner');
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'PRODUCING', waiting: 'production renders S1 (test stand-in)' });
    const fix = EpisodeFixRoutedData.parse((await eventsOf(f.frameProjectId, EPISODE_FIX_ROUTED))[0]!.data);
    expect(fix.routes.map((r) => [r.kind, r.segments])).toEqual([
      ['STORY_VISUAL', ['S1']],
      ['FRAME_VISUAL', ['COLD_OPEN']],
    ]);
    const frameRenders = () => db.job.findMany({ where: { projectId: f.frameProjectId, type: 'EPISODE_FRAME_RENDER' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    // The frame's render refuses to start while S1 is not rendered: it is not asked for yet.
    expect(s.renders).toHaveLength(1);
    expect(await frameRenders()).toHaveLength(0);
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect(await frameRenders()).toHaveLength(0);

    // S1 made again: production hands over to assembly, which asks for the frame's fix and waits for its render.
    await segmentRendered(db, f.episodeId, 'S1', s1.projectId);
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: "the presenter's parts are being rendered: the cut is made once they are" });
    const [first] = await frameRenders();
    expect(first!.input).toMatchObject({ episodeId: f.episodeId, orderVersion: 1, fixes: { COLD_OPEN: [expect.stringContaining('too dark')] } });
    expect(await cuts(f.episodeId)).toHaveLength(1);
    // It fails: asked for once more. It fails again: the owner is told, and their answer allows one more.
    const fail = (id: string) => db.job.update({ where: { id }, data: { status: 'FAILED', error: 'the presenter render stopped (test)', completedAt: new Date() } });
    await fail(first!.id);
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: "the presenter's parts are being rendered: the cut is made once they are" });
    const [, second] = await frameRenders();
    await fail(second!.id);
    const held = await look(s, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'ASSEMBLING' });
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'job-failed', code: 'job-failed', key: `fix-failed:${v1.id}:1:2` });
    expect(held.waiting).toBe("Cut v1's fix could not be made (COLD_OPEN: the presenter's parts rendered again with the fixes): it failed 2 times, the last: the presenter render stopped (test)");
    expect(await frameRenders()).toHaveLength(2);
    expect(await cuts(f.episodeId)).toHaveLength(1);
    await s.service.resume(f.episodeId, { action: 'CONTINUE' }, 'owner');
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'ASSEMBLING' });
    const third = (await frameRenders())[2]!;
    expect(await frameRenders()).toHaveLength(3);

    // The render ends as the stage ends it (the cold open made again): the next cut carries the new cold open.
    await segmentRendered(db, f.episodeId, 'COLD_OPEN', f.frameProjectId, 20_000);
    await db.job.update({ where: { id: third.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'ASSEMBLING', waiting: 'cut v2 is being assembled' });
    const v2 = (await cuts(f.episodeId)).at(-1)!;
    const m2 = (v2.manifest as { segments: { key: string; assetId: string }[] }).segments;
    expect(m2.find((x) => x.key === 'COLD_OPEN')!.assetId).not.toBe(coldOpenBefore);
    expect(await frameRenders()).toHaveLength(3);
    expect(s.renders).toHaveLength(1);
  });

  it("a route counts only this fix's own request, live or done: not a failed render, nor the Autopilot's own, nor another revision of the frame (review MUST-FIX 3)", async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const s1 = f.stories[0]!;
    await approvedStoryboard(db, s1);
    const { cut: v1 } = await throughQa(s, f);
    await s.service.decideFinal(f.episodeId, { decision: 'REJECT', cutId: v1.id, reason: 'The clock tower is blurred (test).', target: ['S1'], kind: 'visual' }, 'owner');
    expect(await look(s, f.episodeId)).toMatchObject({ status: 'PRODUCING' });
    expect((await routedFix(db, f.frameProjectId, v1.id))!.requested).toEqual([true]);
    // The Director's render failed, and the Autopilot renders the story on its own: the fix's render is not made.
    await db.animationRender.update({ where: { id: s.renders[0]!.renderId }, data: { status: 'FAILED', error: 'the render stopped (test)' } });
    await db.animationRender.create({ data: { projectId: s1.projectId, storyboardId: s.renders[0]!.storyboardId, storyboardVersion: 1, maxCostUsd: 1, createdBy: 'autopilot' } });
    expect(await routedFix(db, f.frameProjectId, v1.id)).toMatchObject({ requested: [false], failed: [{ count: 1, lastError: 'the render stopped (test)' }] });
    // The next look asks for it again (once): the Director's second render.
    await look(s, f.episodeId);
    expect(s.renders).toHaveLength(2);
    expect((await routedFix(db, f.frameProjectId, v1.id))!.requested).toEqual([true]);

    // The frame's words: only this fix's revision of its sections, made after the fix started, counts (the fixture's
    // frame has no script to revise, so the Director's request is refused and the revisions are written here).
    const t = studio();
    const g = await renderedEpisode(db);
    const { cut: w1 } = await throughQa(t, g);
    await t.service.decideFinal(g.episodeId, { decision: 'REJECT', cutId: w1.id, reason: 'The intro says the wrong town name (test).', target: ['INTRO'], kind: 'words' }, 'owner');
    expect((await look(t, g.episodeId)).waiting).toBe('refused: The frame has no approved script for running order v1 to revise');
    const fixed = (await routedFix(db, g.frameProjectId, w1.id))!;
    expect(fixed.data.routes.map((r) => r.kind)).toEqual(['FRAME_WORDS']);
    expect(fixed).toMatchObject({ requested: [false], failed: [{ count: 0, lastError: null }] });
    const { phaseSeq } = await db.project.findUniqueOrThrow({ where: { id: g.frameProjectId } });
    const brief = routeBrief(fixed.data, fixed.data.routes[0]!);
    const revision = (notes: string, o: { status?: 'QUEUED' | 'FAILED'; createdAt?: Date } = {}) =>
      db.job.create({ data: { projectId: g.frameProjectId, type: 'SCRIPT', phaseSeq, status: o.status ?? 'QUEUED', error: o.status === 'FAILED' ? 'the writer stopped (test)' : null, input: { notes, revise: { baseVersion: 1, sections: [2] } }, ...(o.createdAt ? { createdAt: o.createdAt } : {}) } });
    await revision(brief, { createdAt: new Date(fixed.at.getTime() - 1000) });
    await revision('Tighten the conclusion (an edit of its own, test).');
    await revision(brief, { status: 'FAILED' });
    expect(await routedFix(db, g.frameProjectId, w1.id)).toMatchObject({ requested: [false], failed: [{ count: 1, lastError: 'the writer stopped (test)' }] });
    await revision(brief);
    expect(await routedFix(db, g.frameProjectId, w1.id)).toMatchObject({ requested: [true], failed: [{ count: 1 }] });
  });

  it('offers REOPEN for a finished story rewound by hand: its grant and the new cut\'s, its segment open again, its Autopilot nudged, the episode back to production at once (review SHOULD-FIX 4)', async () => {
    const s = studio();
    const f = await renderedEpisode(db);
    const { cut: v1 } = await throughQa(s, f);
    const s2 = f.stories[1]!;
    const rewound = await db.project.update({ where: { id: s2.projectId }, data: { status: 'SCRIPT_APPROVED', phaseSeq: { increment: 1 } } });

    const held = await look(s, f.episodeId);
    expect(held).toMatchObject({ outcome: 'HELD', status: 'AWAITING_APPROVAL' });
    expect((await escalations(f.frameProjectId)).at(-1)).toMatchObject({ kind: 'order', code: 'hold', key: `story-rewound:${s2.projectId}:${rewound.phaseSeq}`, choices: [{ action: 'CONTINUE' }, { action: 'REOPEN' }] });

    const resumed = await s.service.resume(f.episodeId, { action: 'REOPEN', note: 'Its script needs the new ending (test).' }, 'owner');
    expect(resumed).toMatchObject({ action: 'REOPEN', reopened: s2.projectId, status: 'PRODUCING' });
    expect(s.nudged).toEqual([s2.projectId]);
    expect((await db.episodeSegment.findFirstOrThrow({ where: { episodeId: f.episodeId, segmentKey: 'S2' } })).status).toBe('PLANNED');
    // The story its fix, the frame the new cut's QA, packaging and final review.
    expect((await grants(f.frameProjectId)).map((g) => [g.projectId, g.usd])).toEqual([
      [s2.projectId, FIX_ROUTE_ESTIMATES_USD.STORY_WORDS - FIX_TAIL_USD],
      [f.frameProjectId, NEW_CUT_FRAME_USD],
    ]);
    expect(NEW_CUT_FRAME_USD).toBeCloseTo(FIX_TAIL_USD + EPISODE_PACKAGING_ESTIMATE_USD, 9);
    expect(await eventsOf(f.frameProjectId, EPISODE_STORY_REOPENED)).toHaveLength(1);
    // Out of Gate 2 in the same transaction: the cut made before is no longer approved.
    expect(await episodeRow(f.episodeId)).toMatchObject({ status: 'PRODUCING', holdReason: null });
    expect((await statusEvents(f.frameProjectId)).at(-1)).toMatchObject({ from: 'AWAITING_APPROVAL', to: 'PRODUCING', by: 'owner' });
    expect((await statusEvents(f.frameProjectId)).at(-1)!.reason).toMatch(/^owner reopened ".*": the cut waiting for your decision can no longer be approved, and the episode goes back to production/);
    await expect(s.service.decideFinal(f.episodeId, { decision: 'APPROVE', cutId: v1.id, privacy: 'private' }, 'owner')).rejects.toMatchObject({ httpStatus: 409, message: 'The episode is PRODUCING, not awaiting approval' });

    expect(await look(s, f.episodeId)).toMatchObject({ outcome: 'ADVANCED', status: 'PRODUCING', waiting: 'production renders S2 (test stand-in)' });
  });
});
