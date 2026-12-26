import { DECISION_KEYS, EPISODE_STATUSES, holdKindOf, holdReasonOf, holdSentenceOf, type EpisodeStatus } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { candidateSnap, commissionSnap, memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import {
  DIRECTOR_ACTOR,
  type EpisodeSnapshot,
  type HoldSpec,
  type MemberSnap,
  type ResumeSnap,
} from './director-ctx.ts';
import { commissionRow, pendingGuardRows, reconcileMember } from './ledger.ts';
import { NAMED_NOT_FOUND, mapNamed, missingSentence, namedMatches, pinnedKeys, shortLine, unanswered, type NamedState, type NamedStory } from './named.ts';
import { REACTIVATE_DAYS, loopAllowance, nextByRank, pickReplacement } from './replacements.ts';
import { replacedAtStage } from './service.ts';
import { answeredByFacts, decideCommissioning, liveStories, namingReplacement, savedFor } from './steps/commissioning.ts';
import { escalationKind, escalationOfKey, isRenderHeld, memberEscalationAnswered, memberEscalationHold, namesAnswered, namesHold, overshareGrantUsd, overshareOf, renderAgainAsked, renderAgainUsd, rewoundStoryHold, stuckHold } from './steps/common.ts';
import { renderTurnWaiting } from './steps/producing.ts';
import { CLOSED_STATUSES, HANDLERS } from './steps/index.ts';
import { decidePitched, decidePitching, initialPitchWant, sparesOf } from './steps/pitching.ts';
import { decideScripting } from './steps/scripting.ts';
import { STALL_MIN_MS } from './steps/waiting.ts';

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

describe("the stories the owner named", () => {
  const PILOT = ['Hanoi rat bounty, 1902', "Diocletian's price edict, 301 AD", 'Kipper- und Wipperzeit, 1620s'];
  const c = (key: string, title: string, subjectKey: string, named: number | null = null) => ({ key, c: { title, subjectKey, named } });

  it("maps each named line to the one candidate the writer says it is, when the owner's words bear it out", () => {
    expect(namedMatches(PILOT[0]!, { title: 'The Great Hanoi Rat Hunt', subjectKey: 'Hanoi rat massacre, 1902' })).toBe(true);
    expect(namedMatches(PILOT[1]!, { title: 'The Emperor Who Fixed Every Price', subjectKey: "Diocletian's Edict on Maximum Prices, 301" })).toBe(true);
    expect(namedMatches(PILOT[2]!, { title: 'The Clipping Years', subjectKey: 'Kipper- und Wipperzeit, 1619–1623' })).toBe(true);
    expect(namedMatches(PILOT[0]!, { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637' })).toBe(false);
    const keyed = [c('K1', 'The Tulip Crash', 'Tulip mania, 1637'), c('K2', 'The Great Hanoi Rat Hunt', 'Hanoi rat massacre, 1902', 1), c('K3', 'The Tulip Crash again', 'Tulip mania, 1637', 2), c('K4', 'The Clipping Years', 'Kipper- und Wipperzeit, 1619–1623', 3), c('K5', 'Kipper und Wipper', 'Kipper- und Wipperzeit, 1620s', 3)];
    expect(mapNamed(PILOT, keyed)).toEqual([
      { key: 'K2', why: null },
      // The writer said K3 is it; its words say otherwise: not taken on trust.
      { key: null, why: 'the story the pitch gave for it ("The Tulip Crash again") is not it' },
      { key: null, why: 'the pitch gave more than one story for it' },
    ]);
    // A story the writer did not map at all, even one whose words match: not pinned (the mapping is the writer's to state).
    expect(mapNamed([PILOT[0]!], [c('K1', 'The Great Hanoi Rat Hunt', 'Hanoi rat massacre, 1902')])).toEqual([{ key: null, why: 'the pitch did not include it' }]);
  });

  it('says what became of a story in one plain sentence; the pinned are in the owner\'s order', () => {
    expect(missingSentence({ line: PILOT[1]!, why: NAMED_NOT_FOUND })).toBe(`We could not confirm "Diocletian's price edict, 301 AD": ${NAMED_NOT_FOUND}.`);
    expect(shortLine('x'.repeat(80))).toHaveLength(60);
    const story = (named: number, status: NamedStory['status'], key: string | null = null): NamedStory => ({ named, line: PILOT[named - 1] ?? `Story ${named}`, status, key, swapped: false, why: status === 'PINNED' ? null : NAMED_NOT_FOUND, lookedAgain: false });
    const stories = [story(3, 'PINNED', 'K4'), story(1, 'PINNED', 'K2'), story(2, 'MISSING'), story(4, 'LOOKING'), story(5, 'DROPPED')];
    expect(pinnedKeys(stories)).toEqual(['K2', 'K4']);
    expect(unanswered(stories).map((s) => s.named)).toEqual([2, 4]);
  });

  describe('at PITCHED', () => {
    const state = (stories: Partial<NamedStory>[]): NamedState => ({
      eventId: 'named-ev-1',
      at: at('2026-12-04T11:00:00.000Z'),
      stories: stories.map((s, i) => ({ named: i + 1, line: PILOT[i]!, status: 'PINNED', key: `K${i + 1}`, swapped: false, why: null, lookedAgain: false, ...s })),
    });
    const initial = (pendingHold: string | null = null) => ({ id: 'p1', status: 'SUCCEEDED' as const, mode: 'INITIAL' as const, error: null, createdAt: at('2026-12-04T10:00:00.000Z'), completedAt: at('2026-12-04T10:05:00.000Z'), result: { pendingHold } as never });
    const look = (named: number, status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED') => ({ id: `n${named}`, status, mode: 'NAMED' as const, named, error: status === 'FAILED' ? 'ProviderError: overloaded' : null, createdAt: at('2026-12-04T11:10:00.000Z'), completedAt: null, result: null });
    const pitched = (named: NamedState | null, over: Partial<Omit<EpisodeSnapshot, 'episode'>> = {}) => {
      const base = snapshotOf({ episode: { status: 'PITCHED', storiesTarget: 3 }, named, pitchJobs: [initial()], ...over });
      return { ...base, candidates: base.candidates.map((x) => ({ ...x, status: 'PITCHED' as const })) };
    };

    it('waits for Gate 1 when every named story is pinned (or there are none)', () => {
      expect(decidePitched(pitched(null))).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
      expect(decidePitched(pitched(state([{}, {}, {}])))).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
      expect(decidePitching(pitched(state([{}, { status: 'DROPPED', key: null }, {}])))).toMatchObject({ kind: 'wait' });
    });

    it("holds the episode for a story it could not confirm: one sentence each, KEEP_LOOKING once, DROP, and SWAP with the best spare", () => {
      const snap = pitched(state([{}, { status: 'MISSING', key: null, why: NAMED_NOT_FOUND }, { key: 'K3' }]));
      // K1 and K3 pinned; one open slot (K2); the spares are K4… by rank.
      expect(sparesOf(snap, ['K1', 'K3']).map((x) => x.key)).toEqual(['K4', 'K5', 'K6', 'K7', 'K8']);
      const d = decidePitched(snap);
      expect(d).toEqual({
        kind: 'hold',
        hold: {
          kind: 'pitch',
          code: 'named-missing',
          key: 'named-missing:named-ev-1:0',
          message: `We could not confirm "Diocletian's price edict, 301 AD": ${NAMED_NOT_FOUND}. Gate 1 waits until it is answered.`,
          choices: [
            { action: 'KEEP_LOOKING', named: 2, label: `Keep looking for "Diocletian's price edict, 301 AD" (one more pitch call)` },
            { action: 'DROP', named: 2, label: `Drop "Diocletian's price edict, 301 AD": its place goes to the next story` },
            { action: 'SWAP', named: 2, candidateKey: 'K4', label: `Swap in K4 "The Gate to Hell" for "Diocletian's price edict, 301 AD"` },
          ],
          numbers: { named: 3, pinned: 2, missing: 1, spares: 5 },
        },
      });
      // Looked for once already: no KEEP_LOOKING. No spare: no SWAP.
      const once = pitched(state([{}, { status: 'MISSING', key: null, why: NAMED_NOT_FOUND, lookedAgain: true }, {}]));
      const noSpare = { ...once, candidates: once.candidates.slice(0, 3) };
      expect((decidePitched(noSpare) as { hold: { choices: { action: string }[] } }).hold.choices.map((x) => x.action)).toEqual(['DROP']);
      // The pitch's own hold, left for this: said in the same hold.
      const weak = pitched(state([{ status: 'MISSING', key: null, why: 'the pitch did not include it' }, {}, {}]), { pitchJobs: [initial('pitch: not enough distinct candidates')] });
      expect(decidePitched(weak)).toMatchObject({ hold: { message: 'We could not confirm "Hanoi rat bounty, 1902": the pitch did not include it. Gate 1 waits until it is answered; the pitch is also held at Gate 1: not enough distinct candidates.' } });
    });

    it('keeps looking with one NAMED pitch job for the story, waits for it, and holds again (no more looks) when it ends without an answer', () => {
      const looking = (jobs: ReturnType<typeof look>[]) => pitched(state([{}, { status: 'LOOKING', key: null, why: NAMED_NOT_FOUND, lookedAgain: true }, {}]), { pitchJobs: [initial(), ...jobs] });
      expect(decidePitched(looking([]))).toEqual({ kind: 'act', action: { kind: 'ENSURE_NAMED', named: 2 }, why: `the owner asked to keep looking for "Diocletian's price edict, 301 AD"` });
      expect(decidePitched(looking([look(2, 'QUEUED')]))).toEqual({ kind: 'wait', why: `the second look for "Diocletian's price edict, 301 AD" is running` });
      const failed = decidePitched(looking([look(2, 'FAILED')]));
      expect(failed).toMatchObject({ kind: 'hold', hold: { code: 'named-missing', key: 'named-missing:named-ev-1:1', message: `We could not confirm "Diocletian's price edict, 301 AD": the second look failed (ProviderError: overloaded). Gate 1 waits until it is answered.` } });
      expect((failed as { hold: { choices: { action: string }[] } }).hold.choices.map((x) => x.action)).toEqual(['DROP', 'SWAP']);
      // A paused channel: no look starts (config, cannot-start).
      expect(decidePitched({ ...looking([]), episode: { ...looking([]).episode, channel: { name: 'Say What?', status: 'PAUSED' } } })).toMatchObject({ kind: 'hold', hold: { kind: 'config', code: 'cannot-start' } });
    });

    it("once each named story is answered, sets the pitch's own hold it left (weak-pitch, no choice: Gate 1 decides it), once", () => {
      const weak = pitched(state([{}, { status: 'DROPPED', key: null }, {}]), { pitchJobs: [initial('pitch: not enough distinct candidates')] });
      expect(decidePitched(weak)).toEqual({ kind: 'hold', hold: { kind: 'pitch', code: 'weak-pitch', key: 'pitch-held:p1', message: 'not enough distinct candidates', choices: [] } });
      expect(decidePitched({ ...weak, escalations: [{ id: 'e1', key: 'pitch-held:p1', kind: 'pitch', code: 'weak-pitch', createdAt: at('2026-12-04T11:20:00.000Z') }] })).toMatchObject({ kind: 'wait' });
    });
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

  it('KI-1008: "Replace" names the story told instead only where stories are made one at a time', () => {
    const failed = (oneStoryFirst: boolean) => {
      const s = commissioned(5);
      // Each story asked for was started once: the one after it is a replacement.
      Object.assign(s.episode, { oneStoryFirst, firstCommissions: 5 });
      s.members[2] = memberSnap(3, { status: 'FAILED', failedFromStatus: 'RESEARCHING', activeJobs: [], lastResearchJob: { id: 'job-3', status: 'FAILED', error: 'socket hang up', completedAt: at('2026-12-04T11:00:00.000Z') } });
      return s;
    };
    const replace = (s: EpisodeSnapshot) => (decideCommissioning(s) as { hold: HoldSpec }).hold.choices.find((c) => c.action === 'REPLACE');
    const one = failed(true);
    const label = `Tell K7 "${one.candidates[6]!.title}" instead of K3 (about $4.50)`;
    expect(replace(one)).toEqual({ action: 'REPLACE', label, candidateKey: 'K3' });
    expect(replace(failed(false))).toEqual({ action: 'REPLACE', label: 'Replace K3', candidateKey: 'K3' });
    // The same on a hold its Autopilot came to, and nothing else of that hold changes.
    const stopped: HoldSpec = { kind: 'config', code: 'member-escalated', key: 'k', message: 'm', choices: [{ action: 'CONTINUE', label: 'Go on' }, { action: 'REPLACE', label: 'Replace K3', candidateKey: 'K3' }] };
    expect(namingReplacement(one, stopped)).toEqual({ ...stopped, choices: [stopped.choices[0], { action: 'REPLACE', label, candidateKey: 'K3' }] });
    expect(namingReplacement(failed(false), stopped)).toEqual(stopped);
  });

  describe('KI-995: at L0 the owner is asked about a research that fell short', () => {
    const GATE = (failed: string) =>
      `NonRetryableError: Research quality gate failed: ${failed}. Dossier v1 saved as DRAFT for inspection.`;
    const SOURCES = GATE('Minimum source count (4 distinct sources cited; need ≥ 5)');
    const L0 = { name: 'Say What?', status: 'ACTIVE', autonomyLevel: 'L0' };
    const short = (error: string, o: { channel?: typeof L0; job?: string; resumes?: ResumeSnap[] } = {}) => {
      const s = commissioned(5);
      s.episode.channel = o.channel ?? L0;
      s.resumes = o.resumes ?? [];
      s.members[2] = memberSnap(3, {
        status: 'FAILED',
        failedFromStatus: 'RESEARCHING',
        activeJobs: [],
        lastResearchJob: { id: o.job ?? 'job-3', status: 'FAILED', error, completedAt: at('2026-12-04T11:00:00.000Z') },
      });
      return s;
    };
    const key = (way: string, job = 'job-3') => `research-short:${way}:proj-3:${job}`;
    const held = (s: EpisodeSnapshot) => (decideCommissioning(s) as { hold: HoldSpec }).hold;

    it('writes nothing about the story and holds the episode with what is missing and two answers', () => {
      const s = short(SOURCES);
      expect(reconcileMember(s, s.members[2]!)).toBeNull();
      // K6 repeats K1's subject, era and region: K7 is the one the Director would commission.
      const [k3, k7] = [s.candidates[2]!.title, s.candidates[6]!.title];
      expect(held(s)).toEqual({
        kind: 'research',
        code: 'job-failed',
        key: key('again'),
        message: `The research of K3 "${k3}" fell short: it rests on 4 sources, and it needs 5`,
        choices: [
          { action: 'CONTINUE', label: 'Write its facts up again from the pages already read (about $0.75)' },
          { action: 'REPLACE', label: `Tell K7 "${k7}" instead of K3 (about $4.50)`, candidateKey: 'K3' },
        ],
      });
      // No story left to tell instead: the choice names none.
      s.candidates = s.candidates.map((c) => (c.status === 'PITCHED' ? { ...c, status: 'REJECTED' as const } : c));
      expect(held(s).choices[1]).toEqual({ action: 'REPLACE', label: 'Replace K3', candidateKey: 'K3' });
    });

    it('goes on the way the owner chose for this very job, and asks with the other way when that falls short', () => {
      const chose = (way: string, job?: string) => resume('CONTINUE', key(way, job));
      const again = { kind: 'RESEARCH_AGAIN', projectId: 'proj-3', way: 'again' };
      const missing = ['it rests on 4 sources, and it needs 5'];
      const first = short(SOURCES, { resumes: [chose('again')] });
      expect(decideCommissioning(first)).toMatchObject({ action: { ...again, jobId: 'job-3', short: missing } });
      const second = short(SOURCES, { job: 'job-4', resumes: [chose('again')] });
      expect(held(second)).toMatchObject({ key: key('more', 'job-4') });
      expect(held(second).message).toContain('still falls short:');
      expect(held(second).choices[0]!.label).toBe('Look for more on it (about $4.50)');
      const looked = short(SOURCES, { job: 'job-4', resumes: [chose('again'), chose('more', 'job-4')] });
      expect(decideCommissioning(looked)).toMatchObject({ action: { ...again, way: 'more', jobId: 'job-4' } });
      const third = short(SOURCES, { job: 'job-5', resumes: [chose('again'), chose('more', 'job-4')] });
      expect(held(third).key).toBe(key('again', 'job-5'));
      // Another story's answers say nothing of this one, nor does a hold the Director cleared itself.
      const before = [resume('CONTINUE', 'research-short:again:proj-1:job-1')];
      const other = short(SOURCES, { job: 'job-4', resumes: before });
      expect(held(other).key).toBe(key('again', 'job-4'));
      const cleared = short(SOURCES, { resumes: [{ ...chose('again'), by: DIRECTOR_ACTOR }] });
      expect(held(cleared).key).toBe(key('again'));
    });

    it.each([
      ['Research plan too thin (2 usable questions)', 'more', 'too few questions could be written for it'],
      ['Discovery found no usable sources', 'more', 'no usable source was found'],
      [
        'Only 2 source documents could be retrieved; not enough to research from',
        'more',
        'only 2 of its sources could',
      ],
      [
        'No verifiable evidence was extracted from the retrieved sources',
        'more',
        'none of its sources gave a quotation',
      ],
      [
        'Research stopped: estimated spend $4.57 exceeds the per-run ceiling of $4',
        'on',
        'it reached the most one research may cost ($4)',
      ],
    ])('%s: offers "%s" first', (error, way, words) => {
      const hold = held(short(`NonRetryableError: ${error}`));
      expect(hold.key).toBe(key(way));
      expect(hold.message).toContain(`fell short: ${words}`);
      expect(hold.choices[0]!.label).toMatch(/\(about \$4\.50\)$/);
    });

    it('above L0 the story is taken out and replaced as before', () => {
      const s = short(SOURCES, { channel: { ...L0, autonomyLevel: 'L1' } });
      const taken = { candidate: { to: 'REJECTED' }, archive: true };
      expect(reconcileMember(s, s.members[2]!)).toMatchObject(taken);
      const why = 'K3: research failed (QUALITY_GATE)';
      expect(decideCommissioning(s)).toMatchObject({ action: { kind: 'RECONCILE' }, why });
    });

    it('keeps of the saved answers what each way needs', () => {
      const saved = { version: 1, plan: ['p'], retrieved: ['r'], synthesis: { claims: [] }, review: { issues: [] } };
      const pages = { version: 1, plan: ['p'], retrieved: ['r'] };
      expect(savedFor('again', saved, ['too few'])).toEqual({ ...pages, short: ['too few'] });
      expect(savedFor('on', { plan: ['p'] }, ['too few'])).toEqual({ plan: ['p'] });
      expect(savedFor('more', saved, ['too few'])).toBeNull();
      expect(savedFor('again', null, ['too few'])).toBeNull();
    });

    it('clears its own hold once the research was started again on the story’s page', () => {
      const s = short(SOURCES);
      const heldAt = at('2026-12-04T11:30:00.000Z');
      s.episode = { ...s.episode, holdReason: 'research: …', heldAt };
      s.escalations = [{ id: 'esc-1', key: key('again'), createdAt: heldAt } as EpisodeSnapshot['escalations'][number]];
      expect(answeredByFacts(s)).toBeNull();
      s.members[2]!.lastResearchJob = { id: 'job-9', status: 'QUEUED', error: null, completedAt: null };
      const why = 'the research of K3 was started again on its project';
      expect(answeredByFacts(s)).toEqual({ escalationId: 'esc-1', heldAt, why });
    });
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
    // KI-910: the wait and the hold both say the budget that covers the story (116 USD: 100 committed and its 16).
    expect(decideCommissioning(commissioned(4, { budget: short }))).toMatchObject({ kind: 'wait', why: 'the budget does not cover K5 "The Dancing Plague" yet (a budget of 116 USD covers it): 4 stories are still in research' });
    const held = decideCommissioning(accepted(4, { budget: short }));
    expect(held).toMatchObject({ kind: 'hold', hold: { kind: 'budget', code: 'budget', key: 'budget:commission:K5', numbers: { requestedUsd: 16, committedUsd: 100, capUsd: 110, headroomUsd: 10, raiseToUsd: 116 } } });
    expect((held as { hold: { message: string } }).hold.message).toBe('The episode\'s budget does not cover K5 "The Dancing Plague": committing 16 USD would take the episode over its cap (100 of 110 USD committed). A budget of 116 USD covers it');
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
    expect(decideScripting(scripting(5))).toEqual({ kind: 'status', to: 'ORDERING', reason: "Every story's script is approved (5 of 5): the Director writes the running order, checks its estimated runtime and asks the Judge about it before any story is narrated" });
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

describe("a story its owner approved short of the format's shortest is kept (KI-968)", () => {
  /** K1's versions as they were approved, in seconds, each by its owner or by the Autopilot. */
  const decided = (story: [number, boolean], script: [number, boolean] | null) => {
    const s = accepted(5, {});
    const of = ([estimatedSec, byPerson]: [number, boolean]) => ({ version: 1, estimatedSec, byPerson });
    const long = { version: 1, estimatedSec: 330 };
    const members = s.members.map((m) => ({ ...m, status: 'SCRIPT_APPROVED' as const, architecture: long, script: long }));
    members[0] = { ...members[0]!, architecture: of(story), script: script && of(script) } as (typeof members)[number];
    return decideScripting({ ...s, episode: { ...s.episode, status: 'SCRIPTING' as EpisodeStatus }, members });
  };
  const thrown = (stage: string) => ({ kind: 'act', why: `K1: under the runtime floor at ${stage}` });

  it.each([
    ['its script at 3:25, which it approved', [330, false], [205, true], { kind: 'status', to: 'ORDERING' }],
    ['its structure at 3:25, and the script is still to come', [205, true], null, { kind: 'wait' }],
    ['both, however short', [60, true], [60, true], { kind: 'status', to: 'ORDERING' }],
    ['a script nobody but the Autopilot approved is replaced as ever', [205, true], [205, false], thrown('SCRIPT')],
    ['and so is a structure', [205, false], [205, true], thrown('STORY')],
  ] as [string, [number, boolean], [number, boolean] | null, object][])('%s', (_what, story, script, d) => {
    expect(decided(story, script)).toMatchObject(d);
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

  it('routes every status to a handler, every step from ORDERING on built (A5b2, A5b3)', () => {
    expect(Object.keys(HANDLERS).sort()).toEqual([...EPISODE_STATUSES].sort());
    // Each reads its facts first (load) and acts (apply): A5b2's ORDERING, NARRATING and PRODUCING, A5b3's from ASSEMBLING on.
    for (const status of ['ORDERING', 'NARRATING', 'PRODUCING', 'ASSEMBLING', 'QA', 'AWAITING_APPROVAL', 'APPROVED', 'PUBLISHED'] as const) expect(HANDLERS[status]).toMatchObject({ load: expect.any(Function), apply: expect.any(Function) });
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
    expect(held).toMatchObject({ kind: 'order', code: 'hold', key: 'story-rewound:proj-1:4', choices: [{ action: 'CONTINUE' }, { action: 'REOPEN' }] });
    // Once the episode is approved for publishing, the story is not reopened from the hold (KI-207).
    expect(rewoundStoryHold({ members: [rendered('SCRIPT_REVIEW', { phaseSeq: 4 })], resumes: [], episode: { status: 'APPROVED' } })?.choices).toEqual([{ action: 'CONTINUE', label: 'Go on with the story as it was rendered' }]);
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

  it("holds for a story its Autopilot escalated (PILOT-DRY: the episode waited for ever with 'nothing needs you'), once per escalation, and finds it answered once the story moves on", () => {
    const base = accepted(3, { episode: { ...snapshotOf().episode, status: 'SCRIPTING', storiesTarget: 3 } });
    const escalated = { eventId: 'ev-1', code: 'rounds-exhausted', gate: 'SCRIPT' as const, message: 'Judge would send Script v3 back again, but it has been sent back 2 time(s) already (the limit is 2): it is yours now — too short', createdAt: at('2026-12-04T11:00:00.000Z') };
    const s: EpisodeSnapshot = { ...base, members: base.members.map((m, i) => ({ ...m, status: i === 1 ? 'SCRIPT_REVIEW' : 'SCRIPT_APPROVED', script: i === 1 ? null : { version: 1, estimatedSec: 330 }, escalated: i === 1 ? escalated : null })) };
    // SCRIPTING alone only waits: nothing told the owner.
    expect(decideScripting(s)).toEqual({ kind: 'wait', why: '2 of 3 scripts are approved' });
    const hold = memberEscalationHold(s);
    expect(hold).toMatchObject({ kind: 'config', code: 'member-escalated', key: 'member-escalated:proj-2:ev-1', choices: [{ action: 'CONTINUE', label: 'Go on: K2 is fixed, or I decide it on its own page' }, { action: 'REPLACE', candidateKey: 'K2' }] });
    expect(hold!.message).toBe(`Story K2 "${s.members[1]!.title}" waits for you at the script: its Autopilot escalated it (rounds-exhausted). ${escalated.message}`);
    // Not while something runs on it or its Autopilot acts, nor once the owner answered that escalation; a new one holds again.
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 1 ? { ...m, activeJobs: ['SCRIPT' as const] } : m)) })).toBeNull();
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 1 ? { ...m, autopilotBusy: true } : m)) })).toBeNull();
    expect(memberEscalationHold({ ...s, resumes: [resume('CONTINUE', 'member-escalated:proj-2:ev-1')] })).toBeNull();
    expect(memberEscalationHold({ ...s, resumes: [resume('CONTINUE', 'member-escalated:proj-2:ev-0')] })).toMatchObject({ key: 'member-escalated:proj-2:ev-1' });
    // Past ORDERING a story is no longer replaced from it; a budget refusal is a budget hold; the frame's own escalation holds too.
    expect(memberEscalationHold({ ...s, episode: { ...s.episode, status: 'PRODUCING' } })?.choices.map((c) => c.action)).toEqual(['CONTINUE']);
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 1 ? { ...m, escalated: { ...escalated, code: 'budget', gate: null } } : m)) })).toMatchObject({ kind: 'budget' });
    const frameOnly = { ...s, members: s.members.map((m) => ({ ...m, escalated: null })), frame: { status: 'SCRIPT_REVIEW' as const, archived: false, activeJobs: [], escalated: { ...escalated, eventId: 'ev-f' } } };
    expect(memberEscalationHold(frameOnly)).toMatchObject({ code: 'member-escalated', key: 'member-escalated:frame:ev-f', choices: [{ action: 'CONTINUE' }] });
    expect(memberEscalationHold({ ...frameOnly, frame: { ...frameOnly.frame, status: 'FAILED' as const } })).toBeNull();
    // A commission the Judge did not decide is COMMISSIONING's own hold, and a story whose research failed is the Director's.
    const undecided = { judgementId: 'j-2', createdAt: at('2026-12-04T10:00:00.000Z'), dossierVersion: 1, record: null, approvedBy: null };
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 1 ? { ...m, status: 'RESEARCH_REVIEW' as const, undecidedCommission: undecided } : m)) })).toBeNull();

    const heldAt = at('2026-12-04T11:01:00.000Z');
    const held: EpisodeSnapshot = { ...s, episode: { ...s.episode, holdReason: 'job-failed: Story K2 waits for you', heldAt }, escalations: [{ id: 'esc-9', key: 'member-escalated:proj-2:ev-1', kind: 'job-failed', code: 'member-escalated', createdAt: heldAt }] };
    expect(memberEscalationAnswered(held)).toBeNull();
    const approved = { ...held, members: held.members.map((m, i) => (i === 1 ? { ...m, status: 'SCRIPT_APPROVED' as const, escalated: null } : m)) };
    expect(memberEscalationAnswered(approved)).toEqual({ escalationId: 'esc-9', heldAt, why: 'K2 moved on since its Autopilot escalated it (it is SCRIPT_APPROVED)' });
    const sentBack = { ...held, members: held.members.map((m, i) => (i === 1 ? { ...m, status: 'SCRIPT_DRAFT' as const, activeJobs: ['SCRIPT' as const], escalated: null } : m)) };
    expect(memberEscalationAnswered(sentBack)?.why).toBe('K2 moved on since its Autopilot escalated it (it is SCRIPT_DRAFT, SCRIPT running)');
    // Another hold is never cleared by it.
    expect(memberEscalationAnswered({ ...approved, escalations: [{ ...approved.escalations[0]!, key: 'commission-escalated:j-1' }] })).toBeNull();
  });

  it("holds for a story over its share with a way out (PILOT-DRY: 'Go on' was refused again in silence and the episode waited for ever): give it more from the episode's budget, or replace it", () => {
    const base = accepted(3, { episode: { ...snapshotOf().episode, status: 'SCRIPTING', storiesTarget: 3 } });
    const words = "Cost overrun: the script (about $2.00) would take this video to $17.40, over its budget of $16.00 (the episode's cap per story; $15.40 spent so far)";
    const escalated = { eventId: 'ev-b', code: 'budget', gate: null, message: words, createdAt: at('2026-12-04T11:00:00.000Z') };
    const s: EpisodeSnapshot = { ...base, budget: { committedUsd: 54, capUsd: 66, headroomUsd: 12, storyCapUsd: 16 }, members: base.members.map((m, i) => ({ ...m, status: i === 1 ? 'STORY_APPROVED' : 'SCRIPT_APPROVED', escalated: i === 1 ? escalated : null })) };
    expect(overshareOf(words)).toEqual({ what: 'the script (about $2.00)', toUsd: 17.4, capUsd: 16 });
    expect(overshareOf('Judge escalated the script to you: too short')).toBeNull();
    // The overrun in whole dollars and a quarter of the share on top, within the episode's headroom; none under the overrun.
    expect(overshareGrantUsd({ toUsd: 17.4, capUsd: 16 }, 16, 12)).toBe(6);
    expect(overshareGrantUsd({ toUsd: 16.1, capUsd: 16 }, 16, 3.5)).toBe(3);
    expect(overshareGrantUsd({ toUsd: 19.5, capUsd: 16 }, 16, 3.5)).toBeNull();
    const hold = memberEscalationHold(s);
    expect(hold).toMatchObject({
      kind: 'budget',
      code: 'story-over-share',
      key: 'member-escalated:proj-2:ev-b',
      choices: [{ action: 'GRANT', label: "Give K2 $6.00 more from the episode's budget" }, { action: 'CONTINUE', label: "Try K2's step again" }, { action: 'REPLACE', candidateKey: 'K2' }],
    });
    expect(hold!.message).toBe(`Story K2 "${s.members[1]!.title}" would go over its share of the episode's budget: the script (about $2.00) would take it to $17.40 of its $16.00; the episode has $12.00 of its $66.00 not yet committed: give it $6.00 more, or replace it`);
    // No room in the episode for the overrun: no GRANT; past ORDERING, no replacement either.
    const full = memberEscalationHold({ ...s, budget: { committedUsd: 65.5, capUsd: 66, headroomUsd: 0.5, storyCapUsd: 16 }, episode: { ...s.episode, status: 'PRODUCING' } });
    expect(full?.choices.map((c) => c.action)).toEqual(['CONTINUE']);
    // KI-968: and what the budget would have to be: $65.50 committed and the $2 it is short of, in whole dollars.
    expect(full?.message).toContain('the episode has $0.50 of its $66.00 not yet committed, not enough to give it more: a budget of $68 would be');
    // Another budget refusal (a render over the cap per render, the frame) keeps the generic hold.
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 1 ? { ...m, escalated: { ...escalated, message: 'Cost overrun: the render (about $6.00) is above the cap per render of $5.00 (the platform ceiling)' } } : m)) })).toMatchObject({ code: 'member-escalated', kind: 'budget' });
  });

  it("asks again about a story over its share (KI-968: 'Go on' never answered it): once there is room to give it more, or when nothing came of it", () => {
    const base = accepted(3, { episode: { ...snapshotOf().episode, status: 'PRODUCING', storiesTarget: 3 } });
    const words = "Cost overrun: the script (about $2.00) would take this video to $17.40, over its budget of $16.00 (the episode's cap per story; $15.40 spent so far)";
    const escalated = { eventId: 'ev-b', code: 'budget', gate: null, message: words, createdAt: at('2026-12-04T11:00:00.000Z') };
    const key = 'member-escalated:proj-2:ev-b';
    const heldAt = at('2026-12-04T11:01:00.000Z');
    const room = { committedUsd: 65.5, capUsd: 78, headroomUsd: 12.5, storyCapUsd: 16 };
    const full = { ...room, capUsd: 66, headroomUsd: 0.5 };
    const members = base.members.map((m, i) => ({ ...m, status: 'STORY_APPROVED' as const, escalated: i === 1 ? escalated : null }));
    const asked = (offersGrant: boolean) => [{ id: 'esc-9', key, kind: 'budget' as const, code: 'story-over-share', createdAt: heldAt, offersGrant }];
    const answered = (action: ResumeSnap['action'], minutes: number, by = 'admin') => [{ ...resume(action, key), by, createdAt: new Date(base.now.getTime() - minutes * 60_000) }];
    const offers = (budget: typeof room, offered: boolean, resumes: ResumeSnap[]) =>
      memberEscalationHold({ ...base, members, budget, escalations: asked(offered), resumes })?.choices.map((c) => c.action) ?? null;
    // "Go on: I have raised the episode's budget": asked again at once, now with something to give.
    expect(offers(room, false, answered('CONTINUE', 0))).toEqual(['GRANT', 'CONTINUE']);
    // It was not raised: not at once, but again when nothing has come of it.
    expect(offers(full, false, answered('CONTINUE', 1))).toBeNull();
    expect(offers(full, false, answered('CONTINUE', STALL_MIN_MS / 60_000))).toEqual(['CONTINUE']);
    // "Try that step again" beside "Give it more": the step has its few minutes to start.
    expect(offers(room, true, answered('CONTINUE', 1))).toBeNull();
    expect(offers(room, true, answered('CONTINUE', STALL_MIN_MS / 60_000))).toEqual(['GRANT', 'CONTINUE']);
    // Given more: answered for good. Cleared by the Director: asked afresh.
    expect(offers(room, true, answered('GRANT', 60))).toBeNull();
    expect(offers(room, false, answered('CONTINUE', 0, 'director'))).toEqual(['GRANT', 'CONTINUE']);

    // The open question itself, once the budget is raised: the Director clears it, so the next look asks with the room.
    const held = (budget: typeof room, offered: boolean) =>
      memberEscalationAnswered({ ...base, episode: { ...base.episode, holdReason: 'budget: Story K2 would go over', heldAt }, members, budget, escalations: asked(offered) });
    expect(held(full, false)).toBeNull();
    expect(held(room, true)).toBeNull();
    expect(held(room, false)).toEqual({ escalationId: 'esc-9', heldAt, why: "the episode's budget now has room to give K2 $6.00 more, so its owner is asked again" });
  });

  it("holds at once for a story's render the Judge would not pass (KI-360): the Judge's words, keep it as it is or re-plan the shot; not for a render escalation without its judgement", () => {
    const base = accepted(3, { episode: { ...snapshotOf().episode, status: 'PRODUCING', storiesTarget: 3 } });
    const judge =
      "The render fixed what it could while it was made; these are left: the people rule (the story's people on screen for most of every shot) still broken in shot SH002 (nobody is on screen of its 3.5 s). Watch the shot and decide whether to keep the render or re-plan the shot in the storyboard";
    const escalated = { eventId: 'ev-r', code: 'judge-escalated', gate: 'ANIMATION' as const, judgementId: 'j-render-2', message: `Judge escalated Render 2 "K1 (test)" to you: ${judge}`, createdAt: at('2026-12-04T11:00:00.000Z') };
    const s: EpisodeSnapshot = { ...base, members: base.members.map((m, i) => ({ ...m, status: 'STORYBOARD_APPROVED' as const, escalated: i === 0 ? escalated : null })) };
    const hold = memberEscalationHold(s);
    expect(hold).toMatchObject({ kind: 'config', code: 'render-escalated', key: 'member-escalated:proj-1:ev-r', choices: [{ action: 'ACCEPT', label: "Accept K1's render as it is" }, { action: 'CONTINUE', label: 'I will re-plan K1 on its storyboard page' }] });
    expect(hold!.message).toBe(`Story K1 "${s.members[0]!.title}" waits for you at the finished render: its Autopilot escalated it (judge-escalated). ${escalated.message}`);
    expect(escalationOfKey(hold!.key)).toEqual({ projectId: 'proj-1', eventId: 'ev-r' });
    expect(escalationOfKey('names:abc')).toBeNull();
    // Its send-backs used up at the render is the same choice; answered once, it does not hold again.
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, escalated: { ...escalated, code: 'rounds-exhausted' } } : m)) })).toMatchObject({ code: 'render-escalated' });
    // So is a send-back of the finished render (render-faults): it is never rendered again on its own, the owner keeps it or re-plans.
    expect(isRenderHeld({ ...escalated, code: 'render-faults' })).toBe(true);
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, escalated: { ...escalated, code: 'render-faults' } } : m)) })).toMatchObject({ code: 'render-escalated', choices: [{ action: 'ACCEPT', label: "Accept K1's render as it is" }, { action: 'CONTINUE' }] });
    expect(memberEscalationHold({ ...s, resumes: [resume('ACCEPT', 'member-escalated:proj-1:ev-r')] })).toBeNull();
    // KI-968: nor after "I will re-plan it", for a few minutes; then, with nothing changed, the same render is offered
    // again under the same key, at every look, while it is the story's newest finished one.
    const kept = { ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, keepable: 'ev-r' } : m)) };
    const said = (min: number) => ({ ...resume('CONTINUE', 'member-escalated:proj-1:ev-r'), createdAt: new Date(s.now.getTime() - min * 60_000) });
    expect(memberEscalationHold({ ...kept, resumes: [said(1)] })).toBeNull();
    expect(memberEscalationHold({ ...kept, resumes: [said(5)] })).toEqual(hold);
    expect(memberEscalationHold({ ...kept, resumes: [said(5)] })).toEqual(hold);
    expect(memberEscalationHold({ ...s, resumes: [said(5)] })).toBeNull();
    expect(memberEscalationHold({ ...kept, resumes: [{ ...said(5), action: 'ACCEPT' }] })).toBeNull();
    // Its storyboard is reviewed again: that is decided first.
    expect(memberEscalationHold({ ...kept, resumes: [said(5)], members: kept.members.map((m) => ({ ...m, status: 'STORYBOARD_REVIEW' as const })) })).toBeNull();
    // Without the judgement (nothing to keep), or a render job that failed, or at another gate: the generic member hold.
    expect(isRenderHeld({ ...escalated, judgementId: null })).toBe(false);
    expect(isRenderHeld({ ...escalated, code: 'render-failed' })).toBe(false);
    expect(isRenderHeld({ ...escalated, gate: 'STORYBOARD' })).toBe(false);
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, escalated: { ...escalated, judgementId: null } } : m)) })).toMatchObject({ code: 'member-escalated', choices: [{ action: 'CONTINUE' }] });
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, escalated: { ...escalated, code: 'render-failed' } } : m)) })).toMatchObject({ kind: 'job-failed', code: 'member-escalated' });
  });

  it("offers to render a story whose render failed again, at what it was estimated at (KI-510); the owner's answer lets it take the render turn", () => {
    const base = accepted(3, { episode: { ...snapshotOf().episode, status: 'PRODUCING', storiesTarget: 3 } });
    const message = "The animated render of storyboard v1 failed at its first try: the scene has no cue (test). Render it again from its episode's hold, or from the Animation page. Rendering it again costs about $0.56.";
    const escalated = { eventId: 'ev-f', code: 'render-failed', gate: null, message, createdAt: at('2026-12-04T11:00:00.000Z') };
    const s: EpisodeSnapshot = { ...base, members: base.members.map((m, i) => ({ ...m, status: 'STORYBOARD_APPROVED' as const, activeJobs: [], escalated: i === 0 ? escalated : null })) };
    const hold = memberEscalationHold(s);
    expect(hold).toMatchObject({ kind: 'job-failed', code: 'member-escalated', key: 'member-escalated:proj-1:ev-f', choices: [{ action: 'CONTINUE', label: 'Render K1 again (about $0.56)' }] });
    expect(hold!.choices).toHaveLength(1);
    expect(renderAgainUsd(message)).toBe(0.56);
    // No estimate said: no cost in the label. Another failed step keeps "Go on".
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, escalated: { ...escalated, message: message.replace(' Rendering it again costs about $0.56.', '') } } : m)) })?.choices).toEqual([{ action: 'CONTINUE', label: 'Render K1 again' }]);
    expect(memberEscalationHold({ ...s, members: s.members.map((m, i) => (i === 0 ? { ...m, escalated: { ...escalated, code: 'job-failed' } } : m)) })?.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: K1 is fixed, or I decide it on its own page' }]);

    // The render turn: before the owner answers, the failed story is not nudged (it is the owner's); once they asked
    // for it again it waits for the turn like any story not rendered yet, and is nudged when no story renders.
    const view = { segments: s.members.map((m, i) => ({ role: 'STORY' as const, storyProjectId: m.projectId, status: 'PLANNED' as const, segmentKey: `S${i + 1}` })) } as never;
    expect(renderTurnWaiting(s, view)).toEqual(['proj-2', 'proj-3']);
    const asked = { ...s, resumes: [{ ...resume('CONTINUE', 'member-escalated:proj-1:ev-f'), by: 'owner' }] };
    expect(renderAgainAsked(asked, asked.members[0]!)).toBe(true);
    expect(renderTurnWaiting(asked, view)).toEqual(['proj-1', 'proj-2', 'proj-3']);
    // Answered, the same escalation does not hold the episode again.
    expect(memberEscalationHold(asked)).toBeNull();
    // A hold the Director cleared itself (the story moved on) is not the owner's ask; another code is not a render ask.
    const cleared = { ...s, resumes: [{ ...resume('CONTINUE', 'member-escalated:proj-1:ev-f'), by: 'director' }] };
    expect(renderAgainAsked(cleared, cleared.members[0]!)).toBe(false);
    expect(renderTurnWaiting(cleared, view)).toEqual(['proj-2', 'proj-3']);
    expect(renderAgainAsked(asked, { ...asked.members[0]!, escalated: { ...escalated, code: 'job-failed' } })).toBe(false);
    // While a story renders, nobody is nudged.
    expect(renderTurnWaiting({ ...asked, members: asked.members.map((m, i) => (i === 1 ? { ...m, activeJobs: ['ANIMATION_RENDER'] } : m)) }, view)).toEqual([]);
  });

  it('says "stopped with an error" only for what failed: a send-back used up or names are something to fix (PILOT-DRY)', () => {
    const kinds = ['job-failed', 'render-failed', 'judge-unavailable', 'rounds-exhausted', 'judge-escalated', 'pronunciation', 'cannot-start', 'budget', 'config'].map((code) => [code, escalationKind({ code, gate: 'STORYBOARD' })]);
    expect(kinds).toEqual([
      ['job-failed', 'job-failed'],
      ['render-failed', 'job-failed'],
      ['judge-unavailable', 'job-failed'],
      ['rounds-exhausted', 'config'],
      ['judge-escalated', 'config'],
      ['pronunciation', 'config'],
      ['cannot-start', 'config'],
      ['budget', 'budget'],
      ['config', 'config'],
    ]);
    expect(escalationKind({ code: 'rounds-exhausted', gate: 'COMMISSION' })).toBe('research');
  });

  it("holds for the names the pronunciation pass left (PILOT-DRY: the narration waited for them with 'nothing needs you'), once per set, and finds it answered once they are decided", () => {
    const base = accepted(3, { episode: { ...snapshotOf().episode, status: 'PRODUCING', storiesTarget: 3 } });
    const names = [
      { projectId: 'frame', role: 'FRAME' as const, title: 'Episode (pitching)', term: 'Alkmaar', reason: 'the pass is 60% sure, under the 85% it needs' },
      { projectId: 'proj-1', role: 'STORY' as const, title: base.members[0]!.title, term: 'Alkmaar', reason: 'the pass is 60% sure, under the 85% it needs' },
    ];
    const s: EpisodeSnapshot = { ...base, names };
    const hold = namesHold(s);
    expect(hold).toMatchObject({ kind: 'config', code: 'names', choices: [{ action: 'CONTINUE', label: 'Go on: the names are decided' }] });
    expect(hold!.key).toMatch(/^names:[0-9a-f]{32}$/);
    expect(hold!.message).toBe(
      `2 names wait for you to decide how the narrator says them, and the narration starts when none is left. the episode's frame (the presenter's lines): Alkmaar (the pass is 60% sure, under the 85% it needs); decide on /projects/frame/voice. ${base.members[0]!.candidateKey} "${base.members[0]!.title}": Alkmaar (the pass is 60% sure, under the 85% it needs); decide on /projects/proj-1/voice`,
    );
    // None read, none left, a member at work or out of the episode: no hold; the owner's answer to this set: none either.
    expect(namesHold({ ...s, names: undefined })).toBeNull();
    expect(namesHold({ ...s, names: [] })).toBeNull();
    expect(namesHold({ ...s, names: names.slice(1), members: s.members.map((m, i) => (i === 0 ? { ...m, activeJobs: ['VOICE' as const] } : m)) })).toBeNull();
    expect(namesHold({ ...s, names: names.slice(0, 1), frame: { ...s.frame, activeJobs: ['VOICE' as const] } })).toBeNull();
    expect(namesHold({ ...s, resumes: [resume('CONTINUE', hold!.key)] })).toBeNull();
    // A different set is a new hold.
    expect(namesHold({ ...s, names: names.slice(0, 1) })!.key).not.toBe(hold!.key);

    const heldAt = at('2026-12-05T11:01:00.000Z');
    const held: EpisodeSnapshot = { ...s, episode: { ...s.episode, holdReason: `config: ${hold!.message}`, heldAt }, escalations: [{ id: 'esc-n', key: hold!.key, kind: 'config', code: 'names', createdAt: heldAt }] };
    expect(namesAnswered(held)).toBeNull();
    expect(namesAnswered({ ...held, names: [] })).toEqual({ escalationId: 'esc-n', heldAt, why: 'every name it waited for is decided' });
    expect(namesAnswered({ ...held, names: names.slice(1) })).toEqual({ escalationId: 'esc-n', heldAt, why: 'the names to decide changed (1 now wait)' });
    // Not read, or another hold: never cleared by it.
    expect(namesAnswered({ ...held, names: undefined })).toBeNull();
    expect(namesAnswered({ ...held, names: [], escalations: [{ ...held.escalations[0]!, key: 'member-escalated:proj-2:ev-1' }] })).toBeNull();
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
