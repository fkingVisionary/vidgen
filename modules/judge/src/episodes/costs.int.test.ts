import type { EpisodeCostReport, EpisodeStatus } from '@docengine/core';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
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

  describe('freezeCostReport', () => {
    const settingsOf = async (episodeId = ep.episodeId) => (await db.episode.findUniqueOrThrow({ where: { id: episodeId } })).settings as Record<string, unknown>;
    const setStatus = (status: EpisodeStatus) => db.episode.update({ where: { id: ep.episodeId }, data: { status } });

    it('freezes once, keeping the other settings keys, and returns the frozen report after that', async () => {
      await setStatus('PUBLISHED');
      const before = await settingsOf();
      expect(frozenCostReport(before, ep.episodeId)).toBeNull();

      const frozen = await freezeCostReport(db, ep.episodeId);
      expect(frozen.frozenAt).toEqual(expect.any(String));
      expect(frozen.totals.actualUsd).toBe(5.5);
      const after = await settingsOf();
      const { finalCost, ...rest } = after;
      expect(rest).toEqual(before);
      expect(rest.note).toBe('keep me');
      expect(finalCost).toEqual(frozen);
      expect(frozenCostReport(after, ep.episodeId)).toEqual(frozen);

      // More spend after publication changes the live report, never the frozen one.
      await seedCall(db, { projectId: k2.projectId, task: 'studio.package', actualUsd: 0.3 });
      expect(await freezeCostReport(db, ep.episodeId)).toEqual(frozen);
      expect((await settingsOf()).finalCost).toEqual(frozen);
      const live = await episodeCostReport(db, ep.episodeId);
      expect(live.frozenAt).toBeNull();
      expect(live.totals.actualUsd).toBe(5.8);
    });

    it.each(['COMMISSIONING', 'AWAITING_APPROVAL', 'APPROVED', 'REJECTED'] as const)('freezes only a published episode, not one that is %s', async (status) => {
      await setStatus(status);
      const before = await settingsOf();
      const refusal = freezeCostReport(db, ep.episodeId);
      await expect(refusal).rejects.toBeInstanceOf(ConflictError);
      await expect(refusal).rejects.toThrow(`The cost report of episode ${ep.episodeId} is frozen when the episode is published: it is ${status}`);
      expect(await settingsOf()).toEqual(before);
      // The live report is there at any status; the freeze waits for publication.
      expect((await episodeCostReport(db, ep.episodeId)).totals.actualUsd).toBe(5.5);
      await setStatus('PUBLISHED');
      expect((await freezeCostReport(db, ep.episodeId)).totals.actualUsd).toBe(5.5);
    });

    it('freezes one report when two calls come at once, and both return it', async () => {
      await setStatus('PUBLISHED');
      const [a, b] = await Promise.all([freezeCostReport(db, ep.episodeId), freezeCostReport(db, ep.episodeId)]);
      const stored = (await settingsOf()).finalCost;
      expect(a).toEqual(stored);
      expect(b).toEqual(stored);
      expect(a.frozenAt).toEqual(expect.any(String));
      // And more at once, after it is frozen and before: still the one report.
      const more = await Promise.all([1, 2, 3, 4].map(() => freezeCostReport(db, ep.episodeId)));
      for (const report of more) expect(report).toEqual(stored);
      expect((await settingsOf()).finalCost).toEqual(stored);
    });

    it('returns the report another call froze in the meantime, and overwrites nothing', async () => {
      await setStatus('PUBLISHED');
      let winner: EpisodeCostReport | undefined;
      // A client whose guarded UPDATE runs only after another call froze the report. This call read the episode
      // unfrozen and computed its own report (5.50 spent); the other one froze a later one (5.80).
      const late = new Proxy(db, {
        get(target, property) {
          if (property !== '$queryRaw') return Reflect.get(target, property);
          return (strings: TemplateStringsArray, ...values: unknown[]) => {
            if (winner || !strings.join('').includes('UPDATE episodes')) return target.$queryRaw(strings, ...values);
            return (async () => {
              await seedCall(db, { projectId: k2.projectId, task: 'studio.package', actualUsd: 0.3 });
              winner = await freezeCostReport(db, ep.episodeId);
              return target.$queryRaw(strings, ...values);
            })();
          };
        },
      });
      const loser = await freezeCostReport(late, ep.episodeId);
      expect(winner?.totals.actualUsd).toBe(5.8);
      expect(loser).toEqual(winner);
      expect((await settingsOf()).finalCost).toEqual(winner);
    });

    it('does not take another episode’s report for its own, nor overwrite it', async () => {
      await setStatus('PUBLISHED');
      const other = await seedEpisode(db, channel);
      await db.episode.update({ where: { id: other.episodeId }, data: { status: 'PUBLISHED' } });
      const theirs = await freezeCostReport(db, other.episodeId);
      const mine = await settingsOf();
      await db.episode.update({ where: { id: ep.episodeId }, data: { settings: { ...mine, finalCost: JSON.parse(JSON.stringify(theirs)) as object } } });

      const message = `settings.finalCost of episode ${ep.episodeId} holds the cost report of episode ${other.episodeId}`;
      expect(() => frozenCostReport({ finalCost: theirs }, ep.episodeId)).toThrow(message);
      expect(frozenCostReport({ finalCost: theirs }, other.episodeId)).toEqual(theirs);
      await expect(freezeCostReport(db, ep.episodeId)).rejects.toThrow(message);
      expect((await settingsOf()).finalCost).toEqual(theirs);
    });

    it.each([
      ['the stored id, then the id in capitals', (id: string): [string, string] => [id, id.toUpperCase()]],
      ['the id in capitals, then the stored id', (id: string): [string, string] => [id.toUpperCase(), id]],
    ] as const)('freezes and finds one report however the id is written: %s', async (_, ids) => {
      const upper = ep.episodeId.toUpperCase();
      expect(upper).not.toBe(ep.episodeId);
      const [first, second] = ids(ep.episodeId);

      // The live report, the budget and a refusal name the episode row's own id.
      const live = await episodeCostReport(db, upper);
      expect(live.episodeId).toBe(ep.episodeId);
      expect({ ...live, generatedAt: null }).toEqual({ ...(await episodeCostReport(db, ep.episodeId)), generatedAt: null });
      expect((await episodeBudget(db, upper)).episodeId).toBe(ep.episodeId);
      await setStatus('APPROVED');
      await expect(freezeCostReport(db, upper)).rejects.toThrow(`The cost report of episode ${ep.episodeId} is frozen when the episode is published: it is APPROVED`);

      await setStatus('PUBLISHED');
      const frozen = await freezeCostReport(db, first);
      expect(frozen.episodeId).toBe(ep.episodeId);
      expect(frozen.totals.actualUsd).toBe(5.5);
      // The other spelling finds that report: it neither throws "holds the cost report of episode …" nor freezes again.
      await seedCall(db, { projectId: k2.projectId, task: 'studio.package', actualUsd: 0.3 });
      expect(await freezeCostReport(db, second)).toEqual(frozen);
      expect(await freezeCostReport(db, first)).toEqual(frozen);
      const stored = await settingsOf();
      expect(stored.finalCost).toEqual(frozen);
      expect(frozenCostReport(stored, upper)).toEqual(frozen);
      expect(frozenCostReport(stored, ep.episodeId)).toEqual(frozen);
    });

    it('takes a stored report that names the episode in capitals as this episode’s', async () => {
      // A report frozen before the report carried the row's own id: one uuid, two spellings.
      await setStatus('PUBLISHED');
      const old = { ...(await episodeCostReport(db, ep.episodeId)), episodeId: ep.episodeId.toUpperCase(), frozenAt: at(0).toISOString() };
      const mine = await settingsOf();
      await db.episode.update({ where: { id: ep.episodeId }, data: { settings: { ...mine, finalCost: JSON.parse(JSON.stringify(old)) as object } } });
      expect(await freezeCostReport(db, ep.episodeId)).toEqual(old);
      expect((await settingsOf()).finalCost).toEqual(old);
    });

    it('refuses to freeze over something that is not a cost report', async () => {
      await setStatus('PUBLISHED');
      const mine = await settingsOf();
      await db.episode.update({ where: { id: ep.episodeId }, data: { settings: { ...mine, finalCost: { total: 12 } } } });
      expect(frozenCostReport(await settingsOf(), ep.episodeId)).toBeNull();
      await expect(freezeCostReport(db, ep.episodeId)).rejects.toThrow(`The cost report of episode ${ep.episodeId} could not be frozen`);
      expect((await settingsOf()).finalCost).toEqual({ total: 12 });
    });
  });

  it('refuses an episode that does not exist', async () => {
    await expect(episodeCostReport(db, '00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundError);
    await expect(freezeCostReport(db, '00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundError);
  });
});
