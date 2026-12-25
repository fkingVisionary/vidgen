import { DECISION_KEYS, EPISODE_LOOPS, type RuntimeCheck } from '@docengine/core';
import type { Judgement } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { commissionSnap, memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import { DIGEST_MAX_CHARS } from '../artifacts.ts';
import type { EpisodeSnapshot, ResumeSnap } from './director-ctx.ts';
import type { ProductionView, RecordedCheck, SegmentFact, StoryFact } from './production-facts.ts';
import { proposeRunningOrder, type OrderStory } from './running-order.ts';
import { runtimeCheckKey } from './runtime.ts';
import { decideNarrating } from './steps/narrating.ts';
import { decideOrdering, droppedBy, orderArtifact, precheckOrder, roundsUsed, type OrderingExtra, type StoryContent } from './steps/ordering.ts';

/**
 * The ORDERING step's pure parts (A5b2): the code pre-check (Q1: an order problem another order avoids is sent back by
 * code; one no order avoids is stated to the Judge), the ESTIMATE check's action in, over and under the window, a
 * standby that does not fit the budget (Q2: skipped and recorded, the order goes on to the Judge), the send-backs
 * counted against EPISODE_LOOPS.episodeSendBacks, and the EPISODE digest within DIGEST_MAX_CHARS. No database.
 */

const at = (iso: string) => new Date(iso);
const PILOT = (() => {
  const s = snapshotOf().episode.settings!;
  return { ...s, pilot: true, runtimeMinutes: { min: 15, max: 21.5 } };
})();

interface Story {
  n: number;
  sec?: number;
  subject?: string;
  era?: string;
  region?: string;
  tone?: string;
}

/** An episode at ORDERING telling `stories` (candidates K<n>, accepted, scripts approved at `sec`). */
function ordering(stories: readonly Story[], o: { pilot?: boolean; over?: Partial<EpisodeSnapshot> } = {}): EpisodeSnapshot {
  const base = snapshotOf({ episode: { status: 'ORDERING', storiesTarget: stories.length, pitchedStories: stories.length, ...(o.pilot ? { settings: PILOT } : {}) } });
  const told = new Map(stories.map((s) => [s.n, s]));
  const candidates = base.candidates.map((c, i) => {
    const s = told.get(i + 1);
    return s ? { ...c, status: 'ACCEPTED' as const, projectId: `proj-${i + 1}`, commissionScore: 8.6 - i * 0.1, band: 'STRONG', ...(s.subject ? { subject: s.subject } : {}), ...(s.era ? { era: s.era } : {}), ...(s.region ? { region: s.region } : {}) } : c;
  });
  const members = stories.map((s) =>
    memberSnap(s.n, {
      status: 'SCRIPT_APPROVED',
      activeJobs: [],
      lastResearchJob: { id: `job-${s.n}`, status: 'SUCCEEDED', error: null, completedAt: at('2026-12-04T10:00:00.000Z') },
      commissions: [commissionSnap('ACCEPTED', { judgementId: `j-K${s.n}` })],
      architecture: { version: 1, estimatedSec: s.sec ?? 330 },
      script: { version: 1, estimatedSec: s.sec ?? 330 },
    }),
  );
  return { ...base, candidates, members, ledgerKeys: stories.map((s) => DECISION_KEYS.commission(`j-K${s.n}`)), ...o.over };
}

const TONES = ['TRAGEDY', 'ABSURD', 'MYSTERY', 'WONDER', 'MYSTERY', 'TRAGEDY', 'SCANDAL', 'MYSTERY'];

/** The facts the step reads (no order yet, or `order`'s keys as order v`orderVersion`). */
function viewOf(snap: EpisodeSnapshot, stories: readonly Story[], o: { order?: readonly string[]; checks?: RecordedCheck[]; sentBacks?: ProductionView['sentBacks'] } = {}): ProductionView {
  const facts = new Map<string, StoryFact>(
    stories.map((s) => [`K${s.n}`, { candidateKey: `K${s.n}`, candidateId: `cand-${s.n}`, projectId: `proj-${s.n}`, tone: s.tone ?? TONES[(s.n - 1) % TONES.length]!, preferredHits: 0, script: { id: `script-${s.n}`, version: 1, estimatedSec: s.sec ?? 330 }, voice: null }]),
  );
  const segments: SegmentFact[] = [];
  if (o.order) {
    o.order.forEach((key, i) => {
      const n = Number(key.slice(1));
      segments.push({ id: `seg-${i}`, orderVersion: snap.episode.orderVersion, position: i, role: 'STORY', segmentKey: `S${i + 1}`, candidateId: `cand-${n}`, storyProjectId: `proj-${n}`, status: 'PLANNED', assetId: null, animationRenderId: null, inputHash: null, durationMs: null, narrationOffsetMs: null });
    });
  }
  return { level: 'L1', segments, checks: o.checks ?? [], sentBacks: o.sentBacks ?? [], stories: facts };
}

const extra = (view: ProductionView, o: Partial<OrderingExtra> = {}): OrderingExtra => ({ view, content: new Map(), artifact: null, judgement: null, ...o });

/** The ESTIMATE check as recorded for order v`v` of these stories. */
function recorded(snap: EpisodeSnapshot, stories: readonly Story[], check: Partial<RuntimeCheck>, o: Partial<RecordedCheck> = {}): RecordedCheck {
  const key = runtimeCheckKey('ESTIMATE', snap.episode.orderVersion, stories.map((s) => `script-${s.n}`));
  return {
    id: `check-${key}`,
    key,
    check: { stage: 'ESTIMATE', orderVersion: snap.episode.orderVersion, window: { minSec: 1500, maxSec: 2160 }, totalSec: 1832.5, stories: stories.map((s) => ({ key: `K${s.n}`, sec: s.sec ?? 330 })), frameSec: 182.5, action: 'IN_WINDOW', target: null, ...check } as RuntimeCheck,
    standby: null,
    wanted: null,
    tighten: null,
    createdAt: at('2026-12-04T11:00:00.000Z'),
    ...o,
  };
}

const FIVE: Story[] = [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5 }];

/** Code's own running order of the stories (no order problem among them): what v1 tells in these tests. */
function codeOrder(stories: readonly Story[]): string[] {
  const s = ordering(stories);
  const d = decideOrdering(s, extra(viewOf(s, stories)));
  return (d as { action: { order: { segments: { candidateKey: string | null }[] } } }).action.order.segments.flatMap((x) => (x.candidateKey ? [x.candidateKey] : []));
}
const ORDER5 = codeOrder(FIVE);
const content = (keys: readonly string[], text = 'A sentence of the story as narrated (test).'): Map<string, StoryContent> =>
  new Map(keys.map((k) => [k, { centralQuestion: `Why did ${k} happen? (test)`, opening: [text, text], closing: [text, text], claims: [{ statement: text, verdict: 'SUPPORTED' }] }]));

describe('ORDERING: the running order and the ESTIMATE check', () => {
  it('writes running order v1 of the accepted stories when there is none, and again when the stories changed', () => {
    const s = ordering(FIVE);
    const d = decideOrdering(s, extra(viewOf(s, FIVE)));
    expect(d).toMatchObject({ kind: 'act', action: { kind: 'WRITE_ORDER', from: 0, order: { orderVersion: 1 }, sentBack: null } });
    const keys = (d as { action: { order: { segments: { candidateKey: string | null }[] } } }).action.order.segments.flatMap((x) => (x.candidateKey ? [x.candidateKey] : []));
    expect([...keys].sort()).toEqual(['K1', 'K2', 'K3', 'K4', 'K5']);
    // Order v1 tells K1..K4 and K6: K5 replaced K6, so v2 is written.
    const v1 = { ...s, episode: { ...s.episode, orderVersion: 1 } };
    expect(decideOrdering(v1, extra(viewOf(v1, FIVE, { order: ['K1', 'K2', 'K3', 'K4', 'K6'] })))).toMatchObject({ kind: 'act', action: { kind: 'WRITE_ORDER', from: 1, reason: 'the stories changed (K1, K2, K3, K4, K5)' } });
  });

  it('checks the estimated runtime in, under and over the window (the action as runtime.ts computes it)', () => {
    const at5 = (sec: number) => {
      const stories = FIVE.map((x) => ({ ...x, sec }));
      const s = ordering(stories, { over: {} });
      const v1 = { ...s, episode: { ...s.episode, orderVersion: 1 } };
      return decideOrdering(v1, extra(viewOf(v1, stories, { order: ORDER5 })));
    };
    // Window 25–36 min (1500–2160 s); the five-story frame's midpoints are 182.5 s; the standby band ends at 1665 s.
    expect(at5(330)).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', check: { stage: 'ESTIMATE', action: 'IN_WINDOW', totalSec: 1832.5 } } });
    expect(at5(280)).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', check: { action: 'STANDBY', totalSec: 1582.5 } } });
    expect(at5(250)).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', check: { action: 'ADD_STORY', totalSec: 1432.5 } } });
    expect(at5(400)).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', check: { action: 'TIGHTEN', target: 'K5', totalSec: 2182.5 } } });
  });

  it('goes on to the Judge after a standby that did not fit the budget (Q2: skipped and recorded, no escalation)', () => {
    const stories = FIVE.map((x) => ({ ...x, sec: 280 }));
    const s0 = ordering(stories);
    const s = { ...s0, episode: { ...s0.episode, orderVersion: 1 } };
    const view = viewOf(s, stories, { order: ORDER5, checks: [] });
    view.checks.push(recorded(s, stories, { action: 'STANDBY', totalSec: 1582.5 }, { standby: 'budget' }));
    const artifact = orderArtifact(s, view, content(['K1', 'K2', 'K3', 'K4', 'K5']));
    expect(artifact).toMatchObject({ ok: true });
    expect(decideOrdering(s, extra(view, { artifact }))).toMatchObject({ kind: 'act', action: { kind: 'JUDGE' } });
    expect((artifact as { artifact: { digest: string } }).artifact.digest).toMatch(/the runtime check found STANDBY/);
  });

  it('holds the episode (runtime) when the estimate is outside the window and no adjustment is left, until the owner goes on', () => {
    const s0 = ordering(FIVE);
    const s = { ...s0, episode: { ...s0.episode, orderVersion: 1 } };
    const view = viewOf(s, FIVE, { order: ORDER5 });
    view.checks.push(recorded(s, FIVE, { action: 'ESCALATE', totalSec: 2400 }));
    const d = decideOrdering(s, extra(view));
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'runtime', code: 'runtime-window', key: `runtime:${view.checks[0]!.key}` } });
    expect((d as { hold: { message: string } }).hold.message).toBe("The stories' scripts are estimated at 40 min, over the episode's 25 min–36 min, and the Director cannot cut more on its own");
    const resumed: ResumeSnap = { id: 'r1', action: 'PROCEED', escalationKey: `runtime:${view.checks[0]!.key}`, candidateKey: null, kind: 'runtime', code: 'runtime-window', createdAt: at('2026-12-04T11:30:00.000Z') };
    expect(decideOrdering({ ...s, resumes: [resumed] }, extra(view))).toMatchObject({ kind: 'wait', why: 'the running order is not ready to be judged' });
  });
});

/** The owner's “go on” to a runtime check's hold. */
const wentOn = (key: string): ResumeSnap => ({ id: 'r-went-on', action: 'PROCEED', escalationKey: `runtime:${key}`, candidateKey: null, kind: 'runtime', code: 'runtime-window', createdAt: at('2026-12-04T11:30:00.000Z'), by: 'owner' });

/** A check the owner was asked about, under a key of its own (the scripts or narrations it read are older ones). */
const askedAt = (totalSec: number, o: { orderVersion?: number; stage?: RuntimeCheck['stage'] } = {}): RecordedCheck => {
  const orderVersion = o.orderVersion ?? 1;
  const stage = o.stage ?? 'ESTIMATE';
  return {
    id: 'check-asked',
    key: runtimeCheckKey(stage, orderVersion, ['an-older-script']),
    check: { stage, orderVersion, window: { minSec: 1500, maxSec: 2160 }, totalSec, stories: FIVE.map((s) => ({ key: `K${s.n}`, sec: 400 })), frameSec: 182.5, action: 'ESCALATE', target: null },
    standby: null,
    wanted: null,
    tighten: null,
    createdAt: at('2026-12-04T11:00:00.000Z'),
  };
};

describe('ORDERING: a length the owner went on at already (KI-979)', () => {
  /** Order v1 of five stories of `sec` each (182.5 s of frame), the owner having gone on at 2182.5 s before. */
  const at5 = (sec: number, o: { asked?: RecordedCheck; resumes?: ResumeSnap[]; also?: (s: EpisodeSnapshot, stories: Story[]) => RecordedCheck[] } = {}) => {
    const stories = FIVE.map((x) => ({ ...x, sec }));
    const s0 = ordering(stories);
    const asked = o.asked ?? askedAt(2182.5);
    const s: EpisodeSnapshot = { ...s0, episode: { ...s0.episode, orderVersion: 1 }, resumes: o.resumes ?? [wentOn(asked.key)] };
    return decideOrdering(s, extra(viewOf(s, stories, { order: ORDER5, checks: [asked, ...(o.also?.(s, stories) ?? [])] })));
  };

  it('records a length up to 5% further out with its real numbers, cuts nothing and goes on without asking', () => {
    // 30 s longer than what the owner took: without the answer the Director would cut K5's script.
    expect(at5(406, { resumes: [] })).toMatchObject({ action: { kind: 'RUNTIME', check: { action: 'TIGHTEN', target: 'K5', totalSec: 2212.5 } } });
    const d = at5(406);
    expect(d).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', check: { stage: 'ESTIMATE', action: 'ESCALATE', target: null, totalSec: 2212.5 }, note: 'the owner already went on at 36.4 min' }, why: 'the estimated runtime is 36.9 min: the owner already went on at 36.4 min' });
    // Once recorded, the order goes on to be judged: no hold.
    const recordedToo = (s: EpisodeSnapshot, stories: Story[]) => [recorded(s, stories, { action: 'ESCALATE', totalSec: 2212.5 })];
    expect(at5(406, { also: recordedToo })).toMatchObject({ kind: 'wait', why: 'the running order is not ready to be judged' });
    expect(at5(406, { also: recordedToo, resumes: [] })).toMatchObject({ kind: 'hold', hold: { code: 'runtime-window' } });
  });

  it('acts and asks as before two minutes further out, in another running order, and when the length flips to too short', () => {
    expect(at5(424)).toMatchObject({ action: { kind: 'RUNTIME', check: { action: 'TIGHTEN', totalSec: 2302.5 } } });
    expect(at5(406, { asked: askedAt(2182.5, { orderVersion: 2 }) })).toMatchObject({ action: { check: { action: 'TIGHTEN' } } });
    expect(at5(260)).toMatchObject({ action: { check: { action: 'ADD_STORY', totalSec: 1482.5 } } });
    const farther = (s: EpisodeSnapshot, stories: Story[]) => [recorded(s, stories, { action: 'ESCALATE', totalSec: 2302.5 })];
    expect(at5(424, { also: farther })).toMatchObject({ kind: 'hold', hold: { code: 'runtime-window' } });
    // Inside the window nothing is carried: the check reads as it always did.
    const inside = at5(330);
    expect(inside).toMatchObject({ action: { kind: 'RUNTIME', check: { action: 'IN_WINDOW' } } });
    expect((inside as { action: object }).action).not.toHaveProperty('note');
  });
});

describe('ORDERING: the code pre-check (§5.4, Q1)', () => {
  const STORY: Omit<OrderStory, 'candidateKey'> = { curiosity: 7, preferredHits: 0, commissionScore: 8, estimatedSec: 330, subject: 'science', era: '1980s', region: 'Cameroon', tone: 'MYSTERY' };
  const format = snapshotOf().episode.settings!.format;

  it('sends back an order with two similar stories side by side that another order keeps apart (avoidable)', () => {
    const ordered: OrderStory[] = [
      { ...STORY, candidateKey: 'K2', subject: 'history', era: '1910s', region: 'Boston', tone: 'ABSURD' },
      { ...STORY, candidateKey: 'K1' },
      { ...STORY, candidateKey: 'K6' },
      { ...STORY, candidateKey: 'K3', subject: 'nature', era: '1960s', region: 'Maryland', tone: 'WONDER' },
      { ...STORY, candidateKey: 'K4', subject: 'geography', era: '1970s', region: 'Turkmenistan', tone: 'SCANDAL' },
    ];
    const pre = precheckOrder(ordered, format, { orderVersion: 1, forbiddenPairs: [] });
    expect(pre).toMatchObject({ kind: 'avoidable', pairs: [['K1', 'K6']], order: { orderVersion: 2, orderProblems: [] } });
    expect((pre as { problems: string[] }).problems[0]).toMatch(/^S2 \(K1\) and S3 \(K6\) are two similar stories side by side \(\+9: same subject \(science\), same era/);
    const keys = (pre as { order: { segments: { candidateKey: string | null }[] } }).order.segments.flatMap((s) => (s.candidateKey ? [s.candidateKey] : []));
    expect(Math.abs(keys.indexOf('K1') - keys.indexOf('K6'))).toBeGreaterThan(1);
  });

  it('states a problem no order avoids to the Judge as a fact, and counts no send-back (unavoidable: the pilot, one subject)', () => {
    const pilot: Story[] = [
      { n: 1, subject: 'economics', era: '20th century', region: 'Vietnam, Hanoi', tone: 'ABSURD' },
      { n: 2, subject: 'economics', era: '4th century', region: 'Roman Empire', tone: 'SCANDAL' },
      { n: 3, subject: 'economics', era: '17th century', region: 'Holy Roman Empire', tone: 'ABSURD' },
    ];
    const ordered: OrderStory[] = pilot.map((p) => ({ ...STORY, candidateKey: `K${p.n}`, subject: p.subject!, era: p.era!, region: p.region!, tone: p.tone! }));
    const pre = precheckOrder(ordered, format, { orderVersion: 1, forbiddenPairs: [] });
    expect(pre.kind).toBe('unavoidable');
    expect((pre as { problems: string[] }).problems.every((p) => p.endsWith('no order the opener and closer rules allow keeps them apart'))).toBe(true);

    const s0 = ordering(pilot, { pilot: true });
    const s = { ...s0, episode: { ...s0.episode, orderVersion: 1 } };
    const view = viewOf(s, pilot, { order: ['K1', 'K2', 'K3'] });
    view.checks.push(recorded(s, pilot, { window: { minSec: 900, maxSec: 1290 }, totalSec: 1152.5, frameSec: 162.5 }));
    const artifact = orderArtifact(s, view, content(['K1', 'K2', 'K3']));
    expect(decideOrdering(s, extra(view, { artifact }))).toMatchObject({ kind: 'act', action: { kind: 'JUDGE' } });
    const digest = (artifact as { artifact: { digest: string } }).artifact.digest;
    expect(digest).toMatch(/Order problems no order the opener and closer rules allow can avoid \(facts: weigh them, do not send the order back for them alone\): S1 \(K1\) and S2 \(K2\) are two similar stories side by side/);
    expect(roundsUsed(s, view)).toBe(0);
  });

  it('writes the order code proposes again (a send-back by code) while rounds are left, then holds the episode (order, rounds-exhausted)', () => {
    const stories: Story[] = [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 6 }];
    const s0 = ordering(stories);
    const s = { ...s0, episode: { ...s0.episode, orderVersion: 1 } };
    const fresh = viewOf(s, stories, { order: ['K2', 'K1', 'K6', 'K3', 'K4'] });
    fresh.checks.push(recorded(s, stories, {}));
    expect(decideOrdering(s, extra(fresh))).toMatchObject({ kind: 'act', action: { kind: 'WRITE_ORDER', from: 1, order: { orderVersion: 2 }, sentBack: { by: 'code', forbiddenPairs: [['K1', 'K6']] } } });

    const spent = viewOf(s, stories, { order: ['K2', 'K1', 'K6', 'K3', 'K4'], sentBacks: [0, 1].map((i) => ({ orderVersion: i, by: 'judge' as const, judgementId: `jb-${i}`, forbiddenPairs: [], judged: null, createdAt: at(`2026-12-04T10:0${i}:00.000Z`) })) });
    spent.checks.push(recorded(s, stories, {}));
    const d = decideOrdering(s, extra(spent));
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'order', code: 'rounds-exhausted', key: 'order-rounds:v1', numbers: { roundsUsed: 2, rounds: EPISODE_LOOPS.episodeSendBacks } } });
    expect((d as { hold: { choices: { action: string }[] } }).hold.choices.map((c) => c.action)).toEqual(['PROCEED', 'REPLACE', 'REPLACE', 'REPLACE', 'REPLACE', 'REPLACE']);
    // The owner goes on with it: the order is overridden (EPISODE_ORDER_OVERRIDDEN, then NARRATING).
    const resumed: ResumeSnap = { id: 'r-go', action: 'PROCEED', escalationKey: 'order-rounds:v1', candidateKey: null, kind: 'order', code: 'rounds-exhausted', createdAt: at('2026-12-04T11:30:00.000Z') };
    expect(decideOrdering({ ...s, resumes: [resumed] }, extra(spent))).toMatchObject({ kind: 'act', action: { kind: 'OVERRIDE', orderVersion: 1, resumeId: 'r-go', judgementId: null } });
  });
});

describe('ORDERING: the Judge and its send-backs', () => {
  const judgement = (o: Partial<Judgement>): Judgement => ({ id: 'jud-1', projectId: 'frame', gate: 'EPISODE', artifactKind: 'episode', artifactId: 'x', artifactVersion: 1, verdict: 'PASS', summary: 'A strong order (test).', score: 8, fixes: [], ...o }) as unknown as Judgement;

  it('counts the send-backs since the owner last answered a rounds or Judge hold', () => {
    const sb = (i: number) => ({ orderVersion: i, by: 'judge' as const, judgementId: `jb-${i}`, forbiddenPairs: [], judged: null, createdAt: at(`2026-12-04T10:0${i}:00.000Z`) });
    const view = { sentBacks: [sb(1), sb(2), sb(3)] };
    expect(roundsUsed({ resumes: [] }, view)).toBe(3);
    const reset: ResumeSnap = { id: 'r', action: 'PROCEED', escalationKey: 'order-rounds:x', candidateKey: null, kind: 'order', code: 'rounds-exhausted', createdAt: at('2026-12-04T10:02:30.000Z') };
    expect(roundsUsed({ resumes: [reset] }, view)).toBe(1);
    // A resume of another kind of hold resets nothing.
    expect(roundsUsed({ resumes: [{ ...reset, kind: 'runtime', code: 'runtime-window' }] }, view)).toBe(3);
  });

  it('passes to NARRATING on PASS; on SEND_BACK writes the Judge\'s order (or drops the story it names) while rounds are left', () => {
    const s0 = ordering(FIVE);
    const s = { ...s0, episode: { ...s0.episode, orderVersion: 1 } };
    const view = viewOf(s, FIVE, { order: ORDER5 });
    view.checks.push(recorded(s, FIVE, {}));
    const artifact = orderArtifact(s, view, content(['K1', 'K2', 'K3', 'K4', 'K5']))!;
    const id = (artifact as { artifact: { id: string } }).artifact.id;
    expect(decideOrdering(s, extra(view, { artifact, judgement: judgement({ artifactId: id }) }))).toEqual({ kind: 'status', to: 'NARRATING', reason: 'The Judge passed running order v1 (8.0/10): the 5 stories are narrated now' });
    const sentBack = judgement({ artifactId: id, verdict: 'SEND_BACK', fixes: [{ instruction: 'S3,S1,S2,S4,S5', target: 'order' }] as never });
    expect(decideOrdering(s, extra(view, { artifact, judgement: sentBack }))).toMatchObject({ kind: 'act', action: { kind: 'WRITE_ORDER', from: 1, sentBack: { by: 'judge', judgementId: 'jud-1' } } });
    const drop = judgement({ artifactId: id, verdict: 'SEND_BACK', fixes: [{ instruction: 'It repeats the opener (test).', target: 'story:S2' }] as never });
    expect(decideOrdering(s, extra(view, { artifact, judgement: drop }))).toMatchObject({ kind: 'act', action: { kind: 'DROP_FOR_JUDGE', candidateKey: ORDER5[1] } });
    expect(droppedBy([{ instruction: 'x', target: 'story:S9' }], ['K1', 'K2'])).toBeNull();
  });

  describe('a drop of a story that stays (KI-968)', () => {
    const DROP_S2 = { instruction: 'It repeats the opener (test).', target: 'story:S2' };
    const second = ORDER5[1]!;

    /** The five stories at order v1, sent back by the Judge with `fixes`; `made`: what the story told second shows. */
    function sentBack(fixes: { instruction: string; target: string }[], o: { level?: 'L0' | 'L1'; made?: Partial<EpisodeSnapshot['members'][number]>} = {}) {
      const s0 = ordering(FIVE);
      const members = s0.members.map((m) => (o.made && m.candidateKey === second ? { ...m, ...o.made } : m));
      const s: EpisodeSnapshot = { ...s0, episode: { ...s0.episode, orderVersion: 1 }, members };
      const view: ProductionView = { ...viewOf(s, FIVE, { order: ORDER5 }), level: o.level ?? 'L1' };
      view.checks.push(recorded(s, FIVE, {}));
      const artifact = orderArtifact(s, view, content(ORDER5))!;
      if (!artifact.ok) throw new Error(artifact.why);
      const j = judgement({ artifactId: artifact.artifact.id, verdict: 'SEND_BACK', summary: 'S2 repeats the opener (test).', fixes: fixes as never });
      return { s, view, artifact, decide: (over: Partial<EpisodeSnapshot> = {}) => decideOrdering({ ...s, ...over }, extra(view, { artifact, judgement: j })) };
    }

    it.each([
      ['its narration finished', { status: 'VOICE_COMPLETE' as const }],
      ['its render finished', { status: 'STORYBOARD_APPROVED' as const, made: true }],
      ['its segment in the episode', { segmentStatus: 'RENDERED' as const }],
      ['finished once, being made again', { status: 'SCRIPT_APPROVED' as const, made: true }],
    ])('asks the owner instead of dropping a story already made, above L0 too: %s', (_name, made) => {
      const { decide } = sentBack([DROP_S2], { made });
      const d = decide();
      expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'order', code: 'judge-escalated', key: 'order-rounds:jud-1', numbers: { roundsUsed: 0 } } });
      const hold = (d as { hold: { message: string; choices: { action: string; candidateKey?: string }[] } }).hold;
      expect(hold.message).toMatch(new RegExp(`^The Judge asked to drop ${second} ".+" from running order v1\\. It is already made, so it stays\\. What it said: S2 repeats the opener \\(test\\)\\. Go on with this order, or replace a story$`));
      // The other stories can be replaced; the made one cannot.
      expect(hold.choices.map((c) => c.candidateKey ?? c.action)).toEqual(['PROCEED', ...ORDER5.filter((k) => k !== second)]);
    });

    it('drops no story at all at L0, where the owner decides every one of them', () => {
      const d = sentBack([DROP_S2], { level: 'L0' }).decide();
      expect(d).toMatchObject({ kind: 'hold', hold: { code: 'judge-escalated', key: 'order-rounds:jud-1' } });
      expect((d as { hold: { message: string } }).hold.message).toContain('On this channel only its owner takes a story out, so it stays');
      // Above L0 the same story, not made, is dropped as before.
      expect(sentBack([DROP_S2]).decide()).toMatchObject({ kind: 'act', action: { kind: 'DROP_FOR_JUDGE', candidateKey: second } });
    });

    it('goes on with the order on the owner\'s PROCEED, and asks the same thing at every look until then', () => {
      const { decide } = sentBack([DROP_S2], { level: 'L0', made: { status: 'VOICE_COMPLETE' } });
      const first = decide();
      expect(decide()).toEqual(first);
      const go: ResumeSnap = { id: 'r-go', action: 'PROCEED', escalationKey: 'order-rounds:jud-1', candidateKey: null, kind: 'order', code: 'judge-escalated', createdAt: at('2026-12-04T11:30:00.000Z') };
      expect(decide({ resumes: [go] })).toMatchObject({ kind: 'act', action: { kind: 'OVERRIDE', orderVersion: 1, resumeId: 'r-go', judgementId: 'jud-1' } });
    });

    it('takes the new order the Judge gave with it', () => {
      const d = sentBack([DROP_S2, { instruction: 'S3,S1,S2,S4,S5', target: 'order' }], { made: { status: 'VOICE_COMPLETE' } }).decide();
      expect(d).toMatchObject({ kind: 'act', action: { kind: 'WRITE_ORDER', from: 1, sentBack: { by: 'judge', judgementId: 'jud-1' } } });
    });

    it('still drops the other story the Judge names, above L0, and offers nothing to replace when every story is made', () => {
      const other = ORDER5[3]!;
      expect(sentBack([DROP_S2, { instruction: 'Weak (test).', target: 'story:S4' }], { made: { made: true } }).decide()).toMatchObject({ kind: 'act', action: { kind: 'DROP_FOR_JUDGE', candidateKey: other } });
      const { s, decide } = sentBack([DROP_S2], { made: { made: true } });
      const hold = (decide({ members: s.members.map((m) => ({ ...m, made: true })) }) as { hold: { message: string; choices: { action: string }[] } }).hold;
      expect(hold.choices.map((c) => c.action)).toEqual(['PROCEED']);
      expect(hold.message).toMatch(/Go on with this order: every story in it is already made$/);
    });

    it('tells the Judge which stories are made, and the judgement still stands when one finishes meanwhile', () => {
      const none = sentBack([DROP_S2]).artifact;
      const one = sentBack([DROP_S2], { made: { made: true } }).artifact;
      const l0 = sentBack([DROP_S2], { level: 'L0', made: { made: true } }).artifact;
      expect(none.artifact.digest).toContain('a fix with target "story:S2" drops that story from this episode.');
      expect(none.artifact.digest).not.toMatch(/already made/i);
      expect(one.artifact.digest).toContain(`Already made and paid for: S2 (${second}).`);
      expect(one.artifact.digest).toContain('  Already made: it stays in the episode; only its place in the order may change.');
      expect(l0.artifact.digest).toContain('No story may be dropped from this episode: only its owner takes one out.');
      expect(l0.artifact.digest).not.toContain('target "story:');
      // One order, one artifact: the hold's key is the judgement's, and the Judge is not paid to look twice.
      expect(new Set([none, one, l0].map((a) => a.artifact.id)).size).toBe(1);
    });
  });
});

describe('the EPISODE digest (episode-artifact.ts)', () => {
  it('fits within DIGEST_MAX_CHARS with twelve stories of long texts, each story cut to its share', () => {
    const n = 12;
    const eight: Story[] = Array.from({ length: 8 }, (_, i) => ({ n: i + 1 }));
    const all: Story[] = Array.from({ length: n }, (_, i) => ({ n: i + 1 }));
    const s1 = ordering(eight);
    // K9..K12: four more candidates made from the first four specs.
    const more = Array.from({ length: 4 }, (_, i) => ({ ...s1.candidates[i]!, id: `cand-${9 + i}`, key: `K${9 + i}`, rank: 9 + i, projectId: `proj-${9 + i}`, commissionScore: 7.5 }));
    const s: EpisodeSnapshot = {
      ...s1,
      episode: { ...s1.episode, orderVersion: 1, storiesTarget: n, pitchedStories: n },
      candidates: [...s1.candidates, ...more],
      members: [...s1.members, ...more.map((c) => memberSnap(Number(c.key.slice(1)), { status: 'SCRIPT_APPROVED', activeJobs: [], architecture: { version: 1, estimatedSec: 330 }, script: { version: 1, estimatedSec: 330 } }))],
    };
    const keys = all.map((x) => `K${x.n}`);
    const view = viewOf(s, all, { order: keys });
    const long = 'A very long sentence of narration that goes on and on. '.repeat(200);
    const result = orderArtifact(s, view, content(keys, long), 'L'.repeat(5000));
    expect(result).toMatchObject({ ok: true });
    const digest = (result as { artifact: { digest: string } }).artifact.digest;
    expect(digest.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    for (let i = 1; i <= n; i++) expect(digest).toContain(`S${i} · K`);
  });
});

describe('NARRATING: the measured check', () => {
  it('waits until every story is narrated, then checks the measured runtime keyed by the narrations', () => {
    const s0 = ordering(FIVE);
    const s: EpisodeSnapshot = { ...s0, episode: { ...s0.episode, status: 'NARRATING', orderVersion: 1 }, members: s0.members.map((m, i) => ({ ...m, status: i < 3 ? 'VOICE_COMPLETE' : 'VOICE_GENERATING', activeJobs: i < 3 ? [] : ['VOICE'] })) };
    const view = viewOf(s, FIVE, { order: ORDER5 });
    for (const [k, f] of view.stories) view.stories.set(k, { ...f, voice: { id: `voice-${k}`, totalDurationMs: 329_200 } });
    expect(decideNarrating(s, { view })).toEqual({ kind: 'wait', why: '3 of 5 stories are narrated (K4, K5 are not yet)' });
    const all = { ...s, members: s.members.map((m) => ({ ...m, status: 'VOICE_COMPLETE' as const, activeJobs: [] })) };
    const d = decideNarrating(all, { view });
    expect(d).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', key: runtimeCheckKey('MEASURED', 1, FIVE.map((x) => `voice-K${x.n}`)), check: { stage: 'MEASURED', action: 'IN_WINDOW', totalSec: 1832.5 } } });
  });

  describe('a length the owner went on at already (KI-979)', () => {
    /** Order v1 narrated at `sec` a story (fades included), the owner having gone on at the scripts' 2182.5 s. */
    const measuredAt = (sec: number, o: { asked?: RecordedCheck; resumes?: ResumeSnap[]; recorded?: RuntimeCheck['action']; standby?: boolean } = {}) => {
      const s0 = ordering(FIVE);
      const asked = o.asked ?? askedAt(2182.5);
      const standby = { ...s0.candidates[5]!, status: 'STANDBY' as const, projectId: 'proj-6' };
      const s: EpisodeSnapshot = {
        ...s0,
        episode: { ...s0.episode, status: 'NARRATING', orderVersion: 1 },
        candidates: o.standby ? s0.candidates.map((c, i) => (i === 5 ? standby : c)) : s0.candidates,
        members: s0.members.map((m) => ({ ...m, status: 'VOICE_COMPLETE' as const, activeJobs: [] })),
        resumes: o.resumes ?? [wentOn(asked.key)],
      };
      const view = viewOf(s, FIVE, { order: ORDER5, checks: [asked] });
      for (const [k, f] of view.stories) view.stories.set(k, { ...f, voice: { id: `voice-${k}`, totalDurationMs: sec * 1000 - 800 } });
      const first = decideNarrating(s, { view });
      if (!o.recorded) return first;
      const { key, check } = (first as { action: { key: string; check: RuntimeCheck } }).action;
      view.checks.push({ ...asked, id: 'check-measured', key, check: { ...check, action: o.recorded, target: null } });
      return decideNarrating(s, { view });
    };

    it('records a length 30 s further out, tightens and drops nothing, and goes on to PRODUCING', () => {
      expect(measuredAt(406, { resumes: [] })).toMatchObject({ action: { kind: 'RUNTIME', check: { action: 'TIGHTEN', totalSec: 2212.5 } } });
      expect(measuredAt(406)).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', check: { stage: 'MEASURED', action: 'ESCALATE', target: null, totalSec: 2212.5 }, note: 'the owner already went on at 36.4 min' }, why: 'the measured runtime is 36.9 min: the owner already went on at 36.4 min' });
      const on = measuredAt(406, { recorded: 'ESCALATE' });
      expect(on).toMatchObject({ kind: 'status', to: 'PRODUCING' });
      expect((on as { reason: string }).reason).toMatch(/^The measured runtime is 36\.9 min \(outside the window; the owner already went on at 36\.4 min\): the stories are storyboarded/);
      // A standby still held is released first: the episode goes on without it.
      expect(measuredAt(406, { recorded: 'ESCALATE', standby: true })).toMatchObject({ kind: 'act', action: { kind: 'RELEASE_STANDBY', candidateKey: 'K6', to: 'RESERVE' } });
      expect(measuredAt(406, { recorded: 'ESCALATE', resumes: [] })).toMatchObject({ kind: 'hold', hold: { code: 'runtime-window' } });
    });

    it('acts and asks as before two minutes further out, in another running order, and when the length flips to too short', () => {
      expect(measuredAt(424)).toMatchObject({ action: { kind: 'RUNTIME', check: { action: 'TIGHTEN', totalSec: 2302.5 } } });
      expect(measuredAt(424, { recorded: 'ESCALATE' })).toMatchObject({ kind: 'hold', hold: { code: 'runtime-window' } });
      expect(measuredAt(406, { asked: askedAt(2182.5, { orderVersion: 2 }) })).toMatchObject({ action: { check: { action: 'TIGHTEN' } } });
      expect(measuredAt(260)).toMatchObject({ action: { check: { action: 'ADD_STORY', totalSec: 1482.5 } } });
      expect(measuredAt(330)).toMatchObject({ action: { check: { action: 'IN_WINDOW' } } });
    });
  });
});
