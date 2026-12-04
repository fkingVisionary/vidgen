import { NotFoundError } from '@docengine/pipeline';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedSayWhatChannel } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { judgeTask } from '../prompts.ts';
import { episodeBudget } from './budget.ts';
import { seedCall, seedEpisode, seedGrant, seedJob, seedJudgement, seedStory, type SeedChannel, type SeededEpisode } from './cost-fixtures.ts';
import { FRAME_LABEL, episodeCostReport, freezeCostReport, frozenCostReport } from './costs.ts';

const db = useTestDatabase();

const at = (sec: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, 0) + sec * 1000);

const ESTIMATES = {
  perStory: { RESEARCH: 3.1, 'judge.commission': 0.15, SCRIPT: 1.3 },
  perEpisode: { EPISODE_PITCH: 0.35, 'judge.episode': 0.25, 'studio.package': 0.3 },
};

describe('episodeCostReport (§11.4)', () => {
  let channel: SeedChannel;
  let ep: SeededEpisode;
  let k1: { projectId: string };
  let k2: { projectId: string };
  let k10: { projectId: string };

  beforeEach(async () => {
    channel = await seedSayWhatChannel(db);
    ep = await seedEpisode(db, channel, { stories: 3, storyCapUsd: 16, episodeCapUsd: 66, estimates: ESTIMATES, extraSettings: { note: 'keep me' } });
    k1 = await seedStory(db, ep, { key: 'K1', title: 'A Rejected Story', archived: true });
    k2 = await seedStory(db, ep, { key: 'K2', title: 'The Dancing Plague' });
    k10 = await seedStory(db, ep, { key: 'K10', title: 'The Great Stink' });

    // K2: a research job, the COMMISSION judge (one call failed before a Judgement), and a SCRIPT judge call.
    const research = await seedJob(db, k2.projectId, 'RESEARCH', { startedAt: at(0), completedAt: at(90) });
    await seedCall(db, { projectId: k2.projectId, jobId: research, actualUsd: 1.2, reported: [{ name: 'thinking-tokens', quantity: 1500 }, { name: 'character-cost', quantity: 99 }], effort: 'medium' });
    await seedCall(db, { projectId: k2.projectId, jobId: research, actualUsd: 0.8 });
    await seedCall(db, { projectId: k2.projectId, jobId: research, estimatedUsd: 0.5 });
    await seedCall(db, { projectId: k2.projectId, jobId: research, basis: 'UNPRICED' });
    const commission = await seedCall(db, { projectId: k2.projectId, task: judgeTask('COMMISSION'), actualUsd: 0.15 });
    await seedJudgement(db, k2.projectId, 'COMMISSION', commission);
    await seedCall(db, { projectId: k2.projectId, task: judgeTask('COMMISSION'), estimatedUsd: 0.05 }); // failed: no Judgement
    const inJob = await seedCall(db, { projectId: k2.projectId, jobId: research, task: 'research.something', actualUsd: 0.1 }); // a Judge call inside a job
    await seedJudgement(db, k2.projectId, 'COMMISSION', inJob);
    const script = await seedCall(db, { projectId: k2.projectId, task: 'judge.other', actualUsd: 0.12 });
    await seedJudgement(db, k2.projectId, 'SCRIPT', script);

    // K10: a script that took two attempts (jobs), and a voice job still queued.
    const scriptA = await seedJob(db, k10.projectId, 'SCRIPT', { startedAt: at(100), completedAt: at(112.5), status: 'FAILED' });
    const scriptB = await seedJob(db, k10.projectId, 'SCRIPT', { startedAt: at(120), completedAt: at(150) });
    await seedCall(db, { projectId: k10.projectId, jobId: scriptA, estimatedUsd: 0.4 });
    await seedCall(db, { projectId: k10.projectId, jobId: scriptB, estimatedUsd: 1.1 });
    await seedJob(db, k10.projectId, 'VOICE', { status: 'QUEUED' });

    // K1, archived: its research spend is real.
    const k1Research = await seedJob(db, k1.projectId, 'RESEARCH', { startedAt: at(0), completedAt: at(60.25) });
    await seedCall(db, { projectId: k1.projectId, jobId: k1Research, actualUsd: 2.3, reported: [{ name: 'thinking-tokens', quantity: 700 }], effort: 'high' });

    // The frame: the pitch, the EPISODE judge, packaging and a call with neither job nor task.
    const pitch = await seedJob(db, ep.frameProjectId, 'EPISODE_PITCH', { startedAt: at(0), completedAt: at(20) });
    await seedCall(db, { projectId: ep.frameProjectId, jobId: pitch, actualUsd: 0.3 });
    const episodeJudge = await seedCall(db, { projectId: ep.frameProjectId, task: judgeTask('EPISODE'), actualUsd: 0.25 });
    await seedJudgement(db, ep.frameProjectId, 'EPISODE', episodeJudge);
    await seedCall(db, { projectId: ep.frameProjectId, task: 'studio.package', actualUsd: 0.28 });
    await seedCall(db, { projectId: ep.frameProjectId, operation: 'embed', estimatedUsd: 0.01 });

    await seedGrant(db, ep, { projectId: k2.projectId, usd: 1, reason: 'Fix a shot (test)' });

    // Not the episode's: another episode's story.
    const other = await seedEpisode(db, channel);
    const stranger = await seedStory(db, other, { key: 'K2' });
    const strangerJob = await seedJob(db, stranger.projectId, 'RESEARCH', { startedAt: at(0), completedAt: at(1000) });
    await seedCall(db, { projectId: stranger.projectId, jobId: strangerJob, actualUsd: 9 });
  });

  it('groups the calls by story or frame and by job type, Judge gate or task', async () => {
    const report = await episodeCostReport(db, ep.episodeId);
    expect(report.lines.map((l) => [l.scope, l.candidateKey, l.label, l.stage, l.calls])).toEqual([
      ['story', 'K1', 'K1: A Rejected Story', 'RESEARCH', 1],
      ['story', 'K2', 'K2: The Dancing Plague', 'RESEARCH', 4],
      ['story', 'K2', 'K2: The Dancing Plague', 'judge.script', 1],
      ['story', 'K2', 'K2: The Dancing Plague', 'judge.commission', 3],
      ['story', 'K10', 'K10: The Great Stink', 'SCRIPT', 2],
      ['frame', null, FRAME_LABEL, 'EPISODE_PITCH', 1],
      ['frame', null, FRAME_LABEL, 'judge.episode', 1],
      ['frame', null, FRAME_LABEL, 'embed', 1],
      ['frame', null, FRAME_LABEL, 'studio.package', 1],
    ]);
    expect(report.lines.every((l) => l.projectId === (l.scope === 'frame' ? ep.frameProjectId : { K1: k1, K2: k2, K10: k10 }[l.candidateKey!]!.projectId))).toBe(true);
    expect(report.episodeId).toBe(ep.episodeId);
    expect(report.pilot).toBe(true);
    expect(report.storiesTarget).toBe(3);
    expect(report.frozenAt).toBeNull();
  });

  it('reports actual, estimated and unpriced, and totals that equal the ledger', async () => {
    const report = await episodeCostReport(db, ep.episodeId);
    const line = (key: string | null, stage: string) => report.lines.find((l) => l.candidateKey === key && l.stage === stage)!;
    expect(line('K2', 'RESEARCH')).toMatchObject({ actualUsd: 2, estimatedUsd: 0.5, unpricedCalls: 1 });
    expect(line('K2', 'judge.commission')).toMatchObject({ actualUsd: 0.25, estimatedUsd: 0.05, unpricedCalls: 0 });
    expect(line('K10', 'SCRIPT')).toMatchObject({ actualUsd: 0, estimatedUsd: 1.5, unpricedCalls: 0 });
    expect(line(null, 'embed')).toMatchObject({ actualUsd: 0, estimatedUsd: 0.01 });
    expect(report.totals).toMatchObject({ calls: 15, actualUsd: 5.5, estimatedUsd: 2.06, unpricedCalls: 1 });
    const budget = await episodeBudget(db, ep.episodeId);
    expect(report.totals.actualUsd + report.totals.estimatedUsd).toBeCloseTo(budget.spentUsd, 6);
    expect(report.budget).toEqual({ episodeCapUsd: 66, storyCapUsd: 16, grantsUsd: 1, committedUsd: budget.committedUsd, headroomUsd: budget.headroomUsd });
    expect(budget.committedUsd).toBeCloseTo(6 + 2.3 + (16 + 1) + 16, 6);
  });

  it('sets expected against actual from the snapshotted estimates', async () => {
    const report = await episodeCostReport(db, ep.episodeId);
    expect(report.lines.map((l) => [l.candidateKey ?? 'frame', l.stage, l.expectedUsd])).toEqual([
      ['K1', 'RESEARCH', 3.1],
      ['K2', 'RESEARCH', 3.1],
      ['K2', 'judge.script', null],
      ['K2', 'judge.commission', 0.15],
      ['K10', 'SCRIPT', 1.3],
      ['frame', 'EPISODE_PITCH', 0.35],
      ['frame', 'judge.episode', 0.25],
      ['frame', 'embed', null],
      ['frame', 'studio.package', 0.3],
    ]);
    expect(report.totals.expectedUsd).toBeCloseTo(3 * (3.1 + 0.15 + 1.3) + 0.35 + 0.25 + 0.3, 6);
  });

  it('expects nothing without estimates', async () => {
    const plain = await seedEpisode(db, channel);
    const k = await seedStory(db, plain, { key: 'K1' });
    await seedCall(db, { projectId: k.projectId, task: 'studio.package', actualUsd: 0.3 });
    const report = await episodeCostReport(db, plain.episodeId);
    expect(report.lines.map((l) => l.expectedUsd)).toEqual([null]);
    expect(report.totals.expectedUsd).toBeNull();
    expect(report.pilot).toBe(false);
    expect(report.thinking).toEqual([]);
    expect(report.productionTime).toEqual([]);
  });

  it('reports thinking tokens where the calls recorded them', async () => {
    const report = await episodeCostReport(db, ep.episodeId);
    expect(report.lines.map((l) => [l.candidateKey ?? 'frame', l.stage, l.thinkingTokens])).toEqual([
      ['K1', 'RESEARCH', 700],
      ['K2', 'RESEARCH', 1500],
      ['K2', 'judge.script', null],
      ['K2', 'judge.commission', null],
      ['K10', 'SCRIPT', null],
      ['frame', 'EPISODE_PITCH', null],
      ['frame', 'judge.episode', null],
      ['frame', 'embed', null],
      ['frame', 'studio.package', null],
    ]);
    expect(report.thinking).toEqual([{ stage: 'RESEARCH', tokens: 2200, expectedTokens: 4000 + 8000 }]);
  });

  it('reports production time per stage from the jobs', async () => {
    const report = await episodeCostReport(db, ep.episodeId);
    expect(report.productionTime).toEqual([
      { stage: 'RESEARCH', jobs: 2, seconds: 150.25 },
      { stage: 'SCRIPT', jobs: 2, seconds: 42.5 },
      { stage: 'EPISODE_PITCH', jobs: 1, seconds: 20 },
    ]);
  });

  it('freezes once, keeping the other settings keys, and returns the frozen report after that', async () => {
    const before = (await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).settings as Record<string, unknown>;
    expect(frozenCostReport(before)).toBeNull();

    const frozen = await freezeCostReport(db, ep.episodeId);
    expect(frozen.frozenAt).toEqual(expect.any(String));
    expect(frozen.totals.actualUsd).toBe(5.5);
    const after = (await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).settings as Record<string, unknown>;
    const { finalCost, ...rest } = after;
    expect(rest).toEqual(before);
    expect(rest.note).toBe('keep me');
    expect(finalCost).toEqual(frozen);
    expect(frozenCostReport(after)).toEqual(frozen);

    // More spend after publication changes the live report, never the frozen one.
    await seedCall(db, { projectId: k2.projectId, task: 'studio.package', actualUsd: 0.3 });
    expect(await freezeCostReport(db, ep.episodeId)).toEqual(frozen);
    expect(((await db.episode.findUniqueOrThrow({ where: { id: ep.episodeId } })).settings as Record<string, unknown>).finalCost).toEqual(frozen);
    const live = await episodeCostReport(db, ep.episodeId);
    expect(live.frozenAt).toBeNull();
    expect(live.totals.actualUsd).toBe(5.8);
  });

  it('refuses an episode that does not exist', async () => {
    await expect(episodeCostReport(db, '00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundError);
    await expect(freezeCostReport(db, '00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundError);
  });
});
