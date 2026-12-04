import { DECISION_KEYS, EPISODE_STATUSES, holdKindOf, holdReasonOf, holdSentenceOf, type EpisodeStatus } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { candidateSnap, commissionSnap, memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import type { EpisodeSnapshot, MemberSnap, ResumeSnap } from './director-ctx.ts';
import { commissionRow, pendingGuardRows, reconcileMember } from './ledger.ts';
import { REACTIVATE_DAYS, loopAllowance, nextByRank, pickReplacement } from './replacements.ts';
import { replacedAtStage } from './service.ts';
import { answeredByFacts, decideCommissioning, liveStories } from './steps/commissioning.ts';
import { rewoundStoryHold, stuckHold } from './steps/common.ts';
import { CLOSED_STATUSES, HANDLERS } from './steps/index.ts';
import { decidePitching, initialPitchWant } from './steps/pitching.ts';
import { decideScripting } from './steps/scripting.ts';

/**
 * The EpisodeDirector's pure parts (A5b1): each handler's decision on a snapshot built by hand, the replacement rule,
 * the ledger's keys and rows, the hold reason's kind prefix, and the dispatch table. No database.
 */

const at = (iso: string) => new Date(iso);
/** The owner's resume of the hold escalated under `escalationKey` (null: one whose escalation is not the one asked about). */
const resume = (action: ResumeSnap['action'], escalationKey: string | null = null): ResumeSnap => ({ id: `resume-${action}`, action, escalationKey, candidateKey: null, kind: 'research', code: 'rounds-exhausted', createdAt: at('2026-12-04T11:30:00.000Z') });

/** The first `n` candidates commissioned and in research (members with research running). */
function commissioned(n: number, over: Partial<EpisodeSnapshot> = {}): EpisodeSnapshot {
  const base = snapshotOf();
  const candidates = base.candidates.map((c, i) => (i < n ? { ...c, status: 'RESEARCHING' as const, projectId: `proj-${i + 1}` } : c));
  const members = Array.from({ length: n }, (_, i) => memberSnap(i + 1));
  return { ...base, candidates, members, ...over };
}

/** `n` accepted stories (research approved), the rest pitched. */
function accepted(n: number, over: Partial<EpisodeSnapshot> = {}): EpisodeSnapshot {
  const s = commissioned(n);
  return {
    ...s,
    candidates: s.candidates.map((c, i) => (i < n ? { ...c, status: 'ACCEPTED' as const, commissionScore: 8.6, band: 'STRONG' } : c)),
    members: s.members.map((m) => ({ ...m, status: 'RESEARCH_COMPLETE' as const, activeJobs: [], lastResearchJob: { id: `job-${m.candidateKey}`, status: 'SUCCEEDED' as const, error: null, completedAt: at('2026-12-04T10:00:00.000Z') }, commissions: [commissionSnap('ACCEPTED', { judgementId: `j-${m.candidateKey}` })] })),
    ledgerKeys: s.members.map((m) => DECISION_KEYS.commission(`j-${m.candidateKey}`)),
    ...over,
  };
}

describe('PITCHING and PITCHED', () => {
  const pitching = (over: Partial<Omit<EpisodeSnapshot, 'episode'>> & { episode?: Partial<EpisodeSnapshot['episode']> } = {}) => snapshotOf({ pitchJobs: [], candidates: [], ...over, episode: { status: 'PITCHING', ...over.episode } });

  it('ensures the INITIAL pitch, asking for three more stories than the episode tells (6 to 8)', () => {
    expect(decidePitching(pitching())).toEqual({ kind: 'act', action: { kind: 'ENSURE_PITCH', want: 8 }, why: 'the episode is being pitched: start its pitch' });
    expect(decidePitching(pitching({ episode: { storiesTarget: 3 } }))).toMatchObject({ action: { want: 6 } });
    expect([3, 4, 5, 6, 7].map(initialPitchWant)).toEqual([6, 7, 8, 8, 8]);
  });

  it('waits while the pitch job runs; a pitch job that succeeded on an episode still pitching pitched nothing: held (pitch, stuck)', () => {
    const job = (status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED') => ({ id: 'p1', status, mode: 'INITIAL' as const, error: null, createdAt: at('2026-12-04T11:00:00.000Z'), completedAt: status === 'SUCCEEDED' ? at('2026-12-04T11:01:00.000Z') : null, result: null });
    expect(decidePitching(pitching({ pitchJobs: [job('QUEUED')] }))).toMatchObject({ kind: 'wait', why: 'the pitch job is running' });
    expect(decidePitching(pitching({ pitchJobs: [job('RUNNING')] }))).toMatchObject({ kind: 'wait' });
    expect(decidePitching(pitching({ pitchJobs: [job('SUCCEEDED')] }))).toMatchObject({ kind: 'hold', hold: { kind: 'pitch', code: 'stuck', key: 'pitch-empty:p1', choices: [{ action: 'CONTINUE', label: 'Pitch again' }] } });
    expect(decidePitching(pitching({ pitchJobs: [job('SUCCEEDED')], resumes: [resume('CONTINUE', 'pitch-empty:p1')] }))).toMatchObject({ kind: 'act', action: { kind: 'ENSURE_PITCH' }, why: 'the last pitch job pitched nothing: pitch again' });
  });

  it('holds a failed pitch (kind pitch, code job-failed) until the owner says go on, then pitches again', () => {
    const failed = { id: 'p1', status: 'FAILED' as const, mode: 'INITIAL' as const, error: 'ProviderError: overloaded', createdAt: at('2026-12-04T10:00:00.000Z'), completedAt: at('2026-12-04T10:05:00.000Z'), result: null };
    const held = decidePitching(pitching({ pitchJobs: [failed] }));
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'pitch', code: 'job-failed', key: 'pitch-failed:p1', choices: [{ action: 'CONTINUE', label: 'Pitch again' }] } });
    // A resume of another hold (an earlier pitch's, or one with no escalation) does not answer this one.
    expect(decidePitching(pitching({ pitchJobs: [failed], resumes: [resume('CONTINUE', 'pitch-failed:p0'), resume('CONTINUE')] }))).toMatchObject({ kind: 'hold' });
    expect(decidePitching(pitching({ pitchJobs: [failed], resumes: [resume('CONTINUE', 'pitch-failed:p1')] }))).toMatchObject({ kind: 'act', action: { kind: 'ENSURE_PITCH' }, why: 'the last pitch job is failed: pitch again' });
  });

  it('holds (config) instead of pitching in a paused channel, and waits for Gate 1 once pitched', () => {
    expect(decidePitching(pitching({ episode: { channel: { name: 'Say What?', status: 'PAUSED' } } }))).toMatchObject({ kind: 'hold', hold: { kind: 'config', code: 'cannot-start' } });
    expect(decidePitching(snapshotOf({ episode: { status: 'PITCHED' } }))).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
  });
});

describe('COMMISSIONING', () => {
  it('commissions the first stories by their stored rank (the owner may have put some first), never re-sorted by score', () => {
    expect(decideCommissioning(snapshotOf())).toMatchObject({ kind: 'act', action: { kind: 'COMMISSION', candidateKey: 'K1', replacement: false, spread: null } });
    // K7 and K4 put first at Gate 1: they hold the lowest ranks now.
    const first = snapshotOf();
    first.candidates = first.candidates.map((c) => (c.key === 'K7' ? { ...c, rank: 1 } : c.key === 'K4' ? { ...c, rank: 2 } : c.rank <= 6 ? { ...c, rank: c.rank + 2 } : c)).sort((a, b) => a.rank - b.rank);
    expect(decideCommissioning(first)).toMatchObject({ action: { candidateKey: 'K7' } });
    expect(decideCommissioning(commissioned(1))).toMatchObject({ action: { candidateKey: 'K2' } });
    expect(nextByRank(first.candidates)?.key).toBe('K7');
  });

  it('waits once the stories are commissioned and in research, then moves to SCRIPTING when every one is accepted', () => {
    expect(decideCommissioning(commissioned(5))).toEqual({ kind: 'wait', why: '5 stories are still in research' });
    const s = accepted(5);
    expect(liveStories(s)).toHaveLength(5);
    expect(decideCommissioning(s)).toEqual({ kind: 'status', to: 'SCRIPTING', reason: '5 stories are accepted: the episode tells 5' });
  });

  it("reconciles a decisive commission first: the ledger row, the candidate's status, the archive (a REJECT)", () => {
    const s = commissioned(5);
    s.members[1] = memberSnap(2, { status: 'RESEARCH_REVIEW', activeJobs: [], commissions: [commissionSnap('REJECTED', { judgementId: 'j-k2' })] });
    const d = decideCommissioning(s);
    expect(d).toMatchObject({ kind: 'act', action: { kind: 'RECONCILE' }, why: 'K2: commission rejected' });
    const [r] = (d as { action: { reconciles: ReturnType<typeof reconcileMember>[] } }).action.reconciles;
    expect(r).toMatchObject({ projectId: 'proj-2', candidateId: 'cand-2', candidate: { from: 'RESEARCHING', to: 'REJECTED', commissionScore: 5.2, band: 'REJECT' }, archive: true });
    expect(r!.rows.map((row) => [row.decisionKey, row.stage, row.outcome, row.decidedBy])).toEqual([['commission:j-k2', 'RESEARCH', 'REJECTED', 'judge']]);
  });

  it('keeps an ACCEPTED story researching until its research approval is recorded, and MORE_RESEARCH leaves it researching', () => {
    const s = commissioned(1);
    s.members[0] = memberSnap(1, { activeJobs: [], commissions: [commissionSnap('ACCEPTED', { approved: false, judgementId: 'j1' })] });
    const r = reconcileMember(s, s.members[0]!);
    expect(r).toMatchObject({ candidate: null, archive: false, rows: [{ decisionKey: 'commission:j1', outcome: 'ACCEPTED' }], why: 'commission accepted (research approval not recorded yet)' });
    s.members[0] = memberSnap(1, { commissions: [commissionSnap('MORE_RESEARCH', { judgementId: 'j2' })] });
    expect(reconcileMember(s, s.members[0]!)).toMatchObject({ candidate: null, archive: false, rows: [{ decisionKey: 'commission:j2', outcome: 'MORE_RESEARCH' }] });
    // A re-run's judgement and an advisory one write no row.
    expect(commissionRow(s, null, { projectId: 'proj-1' }, commissionSnap('ACCEPTED', { rerun: true }))).toBeNull();
  });

  it('rejects a story whose research failed for its evidence (no escalation), and replaces it', () => {
    const s = commissioned(5);
    s.members[2] = memberSnap(3, { status: 'FAILED', failedFromStatus: 'RESEARCHING', activeJobs: [], lastResearchJob: { id: 'job-3', status: 'FAILED', error: 'NonRetryableError: Discovery found no usable sources', completedAt: at('2026-12-04T11:00:00.000Z') } });
    const d = decideCommissioning(s);
    expect(d).toMatchObject({ kind: 'act', action: { kind: 'RECONCILE' }, why: 'K3: research failed (NO_SOURCES)' });
    const r = (d as { action: { reconciles: NonNullable<ReturnType<typeof reconcileMember>>[] } }).action.reconciles[0]!;
    expect(r).toMatchObject({ candidate: { from: 'RESEARCHING', to: 'REJECTED' }, archive: true });
    expect(r.rows).toEqual([expect.objectContaining({ decisionKey: 'research-failed:job-3', stage: 'RESEARCH', outcome: 'REJECTED', reason: 'The evidence is insufficient', resolvable: true, decidedBy: 'code' })]);

    // Once reconciled: the slot is open, and its replacement is commissioned (a replacement: five were commissioned).
    const after = commissioned(5, { ledgerKeys: ['research-failed:job-3'] });
    after.candidates[2] = { ...after.candidates[2]!, status: 'REJECTED' };
    after.members[2] = { ...s.members[2]!, archived: true };
    expect(decideCommissioning(after)).toMatchObject({ kind: 'act', action: { kind: 'COMMISSION', replacement: true } });
  });

  it("holds a research job that failed for another reason (an outage) for the owner, and retries it on their 'go on'", () => {
    const s = commissioned(5);
    s.members[0] = memberSnap(1, { status: 'FAILED', failedFromStatus: 'RESEARCHING', activeJobs: [], lastResearchJob: { id: 'job-1', status: 'FAILED', error: 'ProviderError: the search provider timed out', completedAt: at('2026-12-04T11:00:00.000Z') } });
    expect(decideCommissioning(s)).toMatchObject({
      kind: 'hold',
      hold: { kind: 'job-failed', code: 'job-failed', key: 'research-failed:job-1', choices: [{ action: 'CONTINUE' }, { action: 'REPLACE', candidateKey: 'K1' }] },
    });
    expect(decideCommissioning({ ...s, resumes: [resume('REPLACE', 'research-failed:job-1')] })).toMatchObject({ kind: 'hold' });
    expect(decideCommissioning({ ...s, resumes: [resume('CONTINUE', 'research-failed:job-1')] })).toMatchObject({ kind: 'act', action: { kind: 'RETRY_RESEARCH', projectId: 'proj-1', jobId: 'job-1' } });
  });

  it('ensures research for a commissioned story with none running (not while its Autopilot holds it)', () => {
    const s = commissioned(5);
    s.members[4] = memberSnap(5, { status: 'RESEARCHING', activeJobs: [], lastResearchJob: { id: 'job-5', status: 'SUCCEEDED', error: null, completedAt: at('2026-12-04T10:00:00.000Z') } });
    expect(decideCommissioning(s)).toMatchObject({ kind: 'act', action: { kind: 'ENSURE_RESEARCH', projectId: 'proj-5' } });
    s.members[4] = { ...s.members[4]!, autopilotBusy: true };
    expect(decideCommissioning(s)).toMatchObject({ kind: 'wait' });
  });

  it('replaces by the spread rule: the next pitched story by rank that does not repeat a held story’s subject, era and region', () => {
    // K1 to K5 commissioned, K2 rejected: K6 repeats K1 (science, 1980s, Cameroon), so K7 is the replacement.
    const s = commissioned(5, { ledgerKeys: [] });
    s.candidates[1] = { ...s.candidates[1]!, status: 'REJECTED' };
    s.members[1] = { ...s.members[1]!, archived: true };
    expect(decideCommissioning(s)).toMatchObject({ action: { kind: 'COMMISSION', candidateKey: 'K7', replacement: true, spread: true } });
    // K1 out too: K6 no longer repeats a held story.
    s.candidates[0] = { ...s.candidates[0]!, status: 'REJECTED' };
    expect(pickReplacement(s.candidates, new Map(), s.now)).toMatchObject({ kind: 'COMMISSION', candidate: { key: 'K6' }, spread: true });
  });

  it('waits on a budget that does not cover the next story while research is in flight, and holds (budget) once none is', () => {
    const short = { committedUsd: 100, capUsd: 110, headroomUsd: 10, storyCapUsd: 16 };
    expect(decideCommissioning(commissioned(4, { budget: short }))).toMatchObject({ kind: 'wait', why: 'the budget does not cover K5 "The Dancing Plague" yet: 4 stories are still in research' });
    const held = decideCommissioning(accepted(4, { budget: short }));
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'budget', code: 'budget', key: 'budget:commission:K5', numbers: { requestedUsd: 16, committedUsd: 100, capUsd: 110, headroomUsd: 10 } } });
    expect((held as { hold: { choices: { action: string }[] } }).hold.choices.map((c) => c.action)).toEqual(['CONTINUE', 'PROCEED']);
    expect(decideCommissioning(accepted(4, { budget: { unreadable: 'The budget grant e1 …' } }))).toMatchObject({ kind: 'hold', hold: { kind: 'config', code: 'config' } });
  });

  it('repitches once when no pitched story is left, then holds (research, rounds-exhausted) with the choices that fit', () => {
    // Four accepted and every other pitched story out: one slot is open and nothing is left to commission.
    const none = accepted(4);
    none.candidates = none.candidates.map((c, i) => (i >= 4 ? { ...c, status: 'REJECTED' as const } : c));
    expect(decideCommissioning(none)).toMatchObject({ kind: 'act', action: { kind: 'REPITCH', want: 4 } });
    const running = { ...none, pitchJobs: [...none.pitchJobs, { id: 'p2', status: 'RUNNING' as const, mode: 'TOP_UP' as const, error: null, createdAt: none.now, completedAt: null, result: null }] };
    expect(decideCommissioning(running)).toMatchObject({ kind: 'wait', why: 'the repitch is running' });
    const used = { ...none, episode: { ...none.episode, repitchesUsed: 1, replacementsUsed: 1 } };
    const held = decideCommissioning(used);
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'research', code: 'rounds-exhausted', numbers: { live: 4, target: 5, repitchesUsed: 1, repitches: 1 } } });
    expect((held as { hold: { choices: { action: string }[] } }).hold.choices.map((c) => c.action)).toEqual(['REPITCH', 'PROCEED']);
    // The owner's REPITCH: one more repitch, and a fresh round of replacements.
    expect(decideCommissioning({ ...used, resumes: [resume('REPITCH')] })).toMatchObject({ kind: 'act', action: { kind: 'REPITCH' } });
    expect(loopAllowance([resume('REPITCH'), resume('CONTINUE')])).toEqual({ replacements: 6, repitches: 2 });
    // Replacements used up: no repitch either (it could bring nothing in).
    const spent = { ...none, episode: { ...none.episode, replacementsUsed: 3 } };
    expect(decideCommissioning(spent)).toMatchObject({ kind: 'hold', hold: { code: 'rounds-exhausted' } });
  });

  it('re-activates a reserve whose commission was accepted lately, after the pitched stories', () => {
    const reserve = candidateSnap(3, { status: 'RESERVE', projectId: 'proj-3' });
    const others = [candidateSnap(1, { status: 'ACCEPTED', projectId: 'proj-1' }), candidateSnap(2, { status: 'REJECTED', projectId: 'proj-2' })];
    const now = at('2026-12-04T12:00:00.000Z');
    expect(pickReplacement([...others, reserve], new Map([[reserve.id, at('2026-12-01T00:00:00.000Z')]]), now)).toEqual({ kind: 'REACTIVATE', candidate: reserve });
    const stale = new Date(now.getTime() - (REACTIVATE_DAYS + 1) * 86_400_000);
    expect(pickReplacement([...others, reserve], new Map([[reserve.id, stale]]), now)).toBeNull();
    expect(pickReplacement([...others, reserve], new Map(), now)).toBeNull();
  });
});

describe('SCRIPTING', () => {
  const scripting = (n: number, sec = 330): EpisodeSnapshot => {
    const s = accepted(n, {});
    return { ...s, episode: { ...s.episode, status: 'SCRIPTING' as EpisodeStatus }, members: s.members.map((m) => ({ ...m, status: 'SCRIPT_APPROVED' as const, architecture: { version: 1, estimatedSec: sec }, script: { version: 1, estimatedSec: sec } })) };
  };

  it('moves to ORDERING once every story the episode tells has an approved script, and waits until then', () => {
    expect(decideScripting(scripting(5))).toEqual({ kind: 'status', to: 'ORDERING', reason: "Every story's script is approved (5); the steps after this (the running order, narration and production) are not built yet, so the episode waits here." });
    const s = scripting(5);
    s.members[3] = { ...s.members[3]!, status: 'SCRIPT_REVIEW', script: null };
    expect(decideScripting(s)).toEqual({ kind: 'wait', why: '4 of 5 scripts are approved' });
  });

  it('rejects a story under the runtime floor (ledger runtime:), and goes back to COMMISSIONING for its replacement', () => {
    const s = scripting(5);
    s.members[0] = { ...s.members[0]!, script: { version: 1, estimatedSec: 60 }, architecture: { version: 1, estimatedSec: 60 } };
    const d = decideScripting(s);
    expect(d).toMatchObject({ kind: 'act', action: { kind: 'RECONCILE' }, why: 'K1: under the runtime floor at STORY' });
    const r = (d as { action: { reconciles: NonNullable<ReturnType<typeof reconcileMember>>[] } }).action.reconciles[0]!;
    expect(r.rows).toEqual([expect.objectContaining({ decisionKey: DECISION_KEYS.runtime('proj-1', 'STORY', 1), stage: 'STORY', outcome: 'REJECTED', resolvable: true })]);
    expect(r.rows[0]!.reason).toMatch(/^The runtime would need padding: /);
    const out = scripting(5);
    out.candidates[0] = { ...out.candidates[0]!, status: 'REJECTED' };
    out.members[0] = { ...out.members[0]!, archived: true };
    out.ledgerKeys.push(DECISION_KEYS.runtime('proj-1', 'STORY', 1));
    expect(decideScripting(out)).toEqual({ kind: 'status', to: 'COMMISSIONING', reason: '4 of the 5 stories are in the episode: a replacement is commissioned' });
  });
});

describe('the ledger, the hold reason and the dispatch table', () => {
  it("writes a guard row only for a drop under a ledger rule, keyed by the episode and the candidate", () => {
    const drop = (key: string, rule: string) => ({ key, storyKey: `story-${key}`, rule, matchedStoryKey: 'old-story', matchedBy: 'KEY', matched: 'Old story', priorDecisionId: 'd1', resolvable: true, retired: false, reason: `Dropped (${rule}, test)` });
    const s = snapshotOf({ pitchJobs: [{ id: 'p1', status: 'SUCCEEDED', mode: 'INITIAL', error: null, createdAt: at('2026-12-04T10:00:00.000Z'), completedAt: at('2026-12-04T10:01:00.000Z'), result: { guardDrops: [drop('K9', 'REJECTED'), drop('K10', 'CATALOGUE'), drop('K11', 'RETIRED')] } as never }] });
    const rows = pendingGuardRows(s);
    expect(rows.map((r) => [r.decisionKey, r.stage, r.outcome, r.decidedBy, r.jobId])).toEqual([
      [`guard:${s.episode.id}:K9`, 'PITCH', 'REJECTED', 'code', 'p1'],
      [`guard:${s.episode.id}:K11`, 'PITCH', 'REJECTED', 'code', 'p1'],
    ]);
    expect(pendingGuardRows({ ...s, ledgerKeys: rows.map((r) => r.decisionKey) })).toEqual([]);
  });

  it('names every fact by its decision key', () => {
    expect(DECISION_KEYS.commission('j1')).toBe('commission:j1');
    expect(DECISION_KEYS.researchFailed('job1')).toBe('research-failed:job1');
    expect(DECISION_KEYS.runtime('p1', 'SCRIPT', 2)).toBe('runtime:p1:SCRIPT:2');
    expect(DECISION_KEYS.replace('ev1', 'K3')).toBe('replace:ev1:K3');
  });

  it('reads a hold reason back to its kind and sentence (a weak pitch’s pitch: hold included)', () => {
    const reason = holdReasonOf('budget', 'The episode’s budget does not cover K5.');
    expect(reason).toBe('budget: The episode’s budget does not cover K5.');
    expect(holdKindOf(reason)).toBe('budget');
    expect(holdSentenceOf(reason)).toBe('The episode’s budget does not cover K5.');
    expect(holdKindOf('pitch: the pitch is weak')).toBe('pitch');
    expect(holdKindOf('job-failed: research failed')).toBe('job-failed');
    expect(holdKindOf('held by hand')).toBeNull();
    expect(holdSentenceOf('held by hand')).toBe('held by hand');
    expect(holdReasonOf('qa', 'x'.repeat(2000))).toHaveLength(1000);
  });

  it('routes every status to a handler, the six later ones to stubs that wait', () => {
    expect(Object.keys(HANDLERS).sort()).toEqual([...EPISODE_STATUSES].sort());
    for (const status of ['ORDERING', 'NARRATING', 'PRODUCING', 'ASSEMBLING', 'QA', 'AWAITING_APPROVAL', 'APPROVED', 'PUBLISHED'] as const) {
      const d = HANDLERS[status].decide(snapshotOf({ episode: { status } }), undefined);
      expect(d).toMatchObject({ kind: 'wait' });
      expect((d as { why: string }).why).toMatch(/its step is not built yet \(A5b[23]\)$/);
    }
    expect(CLOSED_STATUSES).toEqual(['DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED']);
  });
});

describe('holds the facts raise or answer', () => {
  it("holds for a finished story rewound by hand (once per rewind), not for one where its render left it or a failed one", () => {
    const rendered = (status: MemberSnap['status'], o: Partial<MemberSnap> = {}) => memberSnap(1, { status, segmentStatus: 'RENDERED', activeJobs: [], ...o });
    expect(rewoundStoryHold({ members: [rendered('STORYBOARD_APPROVED')], resumes: [] })).toBeNull();
    expect(rewoundStoryHold({ members: [rendered('QA')], resumes: [] })).toBeNull();
    expect(rewoundStoryHold({ members: [rendered('FAILED')], resumes: [] })).toBeNull();
    expect(rewoundStoryHold({ members: [memberSnap(1, { status: 'SCRIPT_REVIEW', segmentStatus: 'PLANNED' })], resumes: [] })).toBeNull();
    const held = rewoundStoryHold({ members: [rendered('SCRIPT_REVIEW', { phaseSeq: 4 })], resumes: [] });
    expect(held).toMatchObject({ kind: 'order', code: 'hold', key: 'story-rewound:proj-1:4', choices: [{ action: 'CONTINUE' }] });
    expect(rewoundStoryHold({ members: [rendered('SCRIPT_REVIEW', { phaseSeq: 4 })], resumes: [resume('CONTINUE', 'story-rewound:proj-1:4')] })).toBeNull();
    expect(rewoundStoryHold({ members: [rendered('SCRIPT_REVIEW', { phaseSeq: 5 })], resumes: [resume('CONTINUE', 'story-rewound:proj-1:4')] })).toMatchObject({ key: 'story-rewound:proj-1:5' });
    expect(stuckHold('COMMISSIONING', 'failed: boom', 5)).toMatchObject({ kind: 'job-failed', code: 'stuck', key: 'director-stuck:COMMISSIONING:failed: boom' });
  });

  it('holds a commission the Judge did not decide (CONTINUE or REPLACE), and finds the hold answered once a person approved the research', () => {
    const s = commissioned(3, { episode: { ...snapshotOf().episode, storiesTarget: 3 } });
    const undecided = { judgementId: 'j-1', createdAt: at('2026-12-04T10:00:00.000Z'), dossierVersion: 1, record: null, approvedBy: null };
    s.members[0] = memberSnap(1, { status: 'RESEARCH_REVIEW', activeJobs: [], lastResearchJob: { id: 'job-1', status: 'SUCCEEDED', error: null, completedAt: at('2026-12-04T09:00:00.000Z') }, undecidedCommission: undecided });
    expect(decideCommissioning(s)).toMatchObject({ kind: 'hold', hold: { kind: 'research', code: 'judge-escalated', key: 'commission-escalated:j-1', choices: [{ action: 'CONTINUE' }, { action: 'REPLACE', candidateKey: 'K1' }] } });
    expect(decideCommissioning({ ...s, resumes: [resume('CONTINUE', 'commission-escalated:j-1')] })).toMatchObject({ kind: 'wait' });

    const heldAt = at('2026-12-04T10:05:00.000Z');
    const held = { ...s, episode: { ...s.episode, holdReason: 'research: The Judge did not decide…', heldAt }, escalations: [{ id: 'esc-1', key: 'commission-escalated:j-1', kind: 'research' as const, code: 'judge-escalated', createdAt: heldAt }] };
    expect(answeredByFacts(held)).toBeNull();
    held.members[0] = { ...held.members[0]!, undecidedCommission: { ...undecided, approvedBy: 'owner' } };
    expect(answeredByFacts(held)).toEqual({ escalationId: 'esc-1', heldAt, why: 'owner approved the research of K1 on its project: the story is in' });
    // The reconcile accepts it, decided by that person.
    const rec = reconcileMember(held, held.members[0]!);
    expect(rec).toMatchObject({ candidate: { from: 'RESEARCHING', to: 'ACCEPTED' } });
    expect(rec?.rows.map((r) => [r.decisionKey, r.stage, r.outcome, r.decidedBy])).toEqual([[DECISION_KEYS.commission('j-1'), 'RESEARCH', 'ACCEPTED', 'owner']]);
  });

  it('names the stage a replaced story was at', () => {
    const p = (status: MemberSnap['status'], failedFromStatus: MemberSnap['status'] | null = null) => ({ status, failedFromStatus });
    expect(replacedAtStage('RESEARCHING', p('RESEARCH_REVIEW'))).toBe('RESEARCH');
    expect(replacedAtStage('ACCEPTED', p('RESEARCH_COMPLETE'))).toBe('STORY');
    expect(replacedAtStage('ACCEPTED', p('STORY_REVIEW'))).toBe('STORY');
    expect(replacedAtStage('ACCEPTED', p('SCRIPT_REVIEW'))).toBe('SCRIPT');
    expect(replacedAtStage('ACCEPTED', p('FAILED', 'SCRIPT_DRAFT'))).toBe('SCRIPT');
    expect(replacedAtStage('ACCEPTED', p('VOICE_COMPLETE'))).toBe('EPISODE');
    expect(replacedAtStage('STANDBY', p('SCRIPT_APPROVED'))).toBe('EPISODE');
  });
});
