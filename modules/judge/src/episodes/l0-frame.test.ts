import { readFileSync } from 'node:fs';
import { OWNER_HOLD_WORDS, PRESENTER_SET_KEYS, frameHoldStepOf, ownerHold, type AutonomyLevel, type ProjectStatus, type RuntimeCheck } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import { DIRECTOR_ACTOR, DIRECTOR_HOLD_CODES, type EpisodeSnapshot, type HoldSpec, type ResumeSnap } from './director-ctx.ts';
import type { ProductionView } from './production-facts.ts';
import { runtimeCheckKey } from './runtime.ts';
import type { FinishState, GrantSeen } from './steps/assembling.ts';
import { frameStepAnswered, frameStepKey, frameStepMovedOn, frameStepOfKey, type FrameNarration } from './steps/frame-l0.ts';
import { FRAME_RENDER_SETS_CEILING_USD, advisedRenderHold, decideFrame, decideProducing, frameFactsAnswered, type AdvisedRender, type FrameFacts, type FrameJobFact, type ProducingExtra, type StaleFact } from './steps/producing.ts';

/**
 * L0-FRAME (KI-640): at L0 nothing moves the presenter's lines (the episode's frame) on but the owner. PRODUCING's frame
 * lane holds the episode for the owner's step (the script approved, the lines voiced, the narration approved) where it
 * waited in silence, and the Director clears each hold itself once the frame moved on from it. At L1 nothing changes.
 */

const FRAME = '00000000-0000-7000-8000-0000000000c0';
const P1 = '00000000-0000-7000-8000-0000000000a1';
const REVIEW = '00000000-0000-7000-8000-0000000000b2';
const APPROVED = '00000000-0000-7000-8000-0000000000b1';
const ASSEMBLY = '00000000-0000-7000-8000-0000000000d2';
const at = (iso: string) => new Date(iso);
const job = (type: FrameJobFact['type'], status: FrameJobFact['status']): FrameJobFact => ({
  id: `job-${type.toLowerCase()}-${status.toLowerCase()}`,
  type,
  status,
  orderVersion: type === 'SCRIPT' ? 1 : null,
  error: null,
  createdAt: at('2026-12-07T10:00:00.000Z'),
});
const approved = { id: APPROVED, version: 1 };
const firstReview = { id: REVIEW, version: 1, qualityPassed: true };

interface FrameState {
  status: ProjectStatus;
  level?: AutonomyLevel;
  phaseSeq?: number;
  activeJobs?: EpisodeSnapshot['frame']['activeJobs'];
  jobs?: FrameJobFact[];
  /** The approved frame script of the order in force (absent: none yet). */
  approved?: { id: string; version: number };
  review?: FrameFacts['review'];
  narration?: FrameNarration;
  voice?: FrameFacts['voice'];
}

/** An episode producing running order v1 of one story (K1, rendered not yet), its frame as `s` says. */
function producing(s: FrameState): { snap: EpisodeSnapshot; x: ProducingExtra } {
  const level = s.level ?? 'L0';
  const base = snapshotOf({ episode: { status: 'PRODUCING', storiesTarget: 1, pitchedStories: 1, orderVersion: 1, frameProjectId: FRAME } });
  const candidates = base.candidates.map((c, i) => (i === 0 ? { ...c, status: 'ACCEPTED' as const, projectId: P1 } : c));
  const members = [memberSnap(1, { projectId: P1, status: 'VOICE_COMPLETE', activeJobs: [], lastResearchJob: null, script: { version: 1, estimatedSec: 300 } })];
  const snap: EpisodeSnapshot = { ...base, candidates, members, frame: { status: s.status, archived: false, activeJobs: s.activeJobs ?? [], phaseSeq: s.phaseSeq ?? 4 } };
  const view: ProductionView = {
    level,
    segments: [{ id: 'seg-1', orderVersion: 1, position: 1, role: 'STORY', segmentKey: 'S1', candidateId: candidates[0]!.id, storyProjectId: P1, status: 'PLANNED', assetId: null, animationRenderId: null, inputHash: null, durationMs: null, narrationOffsetMs: null }],
    checks: [],
    sentBacks: [],
    stories: new Map(),
  };
  const frame: FrameFacts = {
    failedFromStatus: null,
    jobs: s.jobs ?? [job('SCRIPT', 'SUCCEEDED')],
    script: s.approved ? { ...s.approved, meta: {} as never } : null,
    voice: s.voice ?? null,
    stale: [],
    checkedStale: [],
    spentUsd: 0.4,
    scriptEstimateUsd: 0.5,
    storyMarkedAt: new Map(),
    capUsd: 6,
    capProblem: null,
    level,
    // As loadFrameFacts reads them: at L0 only.
    ...(level === 'L0' ? { review: s.review ?? null, narration: s.narration ?? null } : {}),
  };
  return { snap, x: { view, marks: [], advised: [], catalogue: [], frame } };
}

const decided = (s: FrameState) => {
  const { snap, x } = producing(s);
  return decideFrame(snap, x);
};

const holdOf = (s: FrameState): HoldSpec => {
  const d = decided(s);
  if (d?.kind !== 'hold') throw new Error(`expected a hold, got ${JSON.stringify(d)}`);
  return d.hold;
};

const HELD_AT = at('2026-12-07T11:00:00.000Z');

/** The episode as `s` says, held by `hold` (escalated when it was held), its frame then changed by `frame`. */
function heldBy(hold: HoldSpec, s: FrameState, frame: Partial<EpisodeSnapshot['frame']> = {}): EpisodeSnapshot {
  const { snap } = producing(s);
  return {
    ...snap,
    episode: { ...snap.episode, holdReason: `${hold.kind}: ${hold.message}`, heldAt: HELD_AT },
    frame: { ...snap.frame, ...frame },
    escalations: [{ id: 'esc-frame', key: hold.key, kind: hold.kind, code: hold.code, createdAt: HELD_AT }],
  };
}

const said = (hold: HoldSpec) => ownerHold({ kind: hold.kind, code: hold.code, message: hold.message, choices: hold.choices, titles: {} });

describe('PRODUCING at L0: the frame lane asks the owner for the step nobody else takes', () => {
  it("its first script under review: held for the owner to read and approve it on the frame's script page (at L1 it waits for the Judge, as before)", () => {
    const state: FrameState = { status: 'SCRIPT_REVIEW', review: firstReview };
    const hold = holdOf(state);
    expect(hold).toEqual({
      kind: 'frame',
      code: 'frame-script',
      key: `frame-script:${FRAME}:${REVIEW}:4:SCRIPT_REVIEW`,
      message: `The frame's script v1 for running order v1 is written and waits for the owner's approval (at L0 nothing judges or approves it on its own): read the presenter's lines on /projects/${FRAME}/script and approve them; the episode goes on by itself once they are approved`,
      choices: [],
      numbers: { orderVersion: 1, scriptVersion: 1 },
    });
    expect(DIRECTOR_HOLD_CODES).toContain(hold.code);
    // Its stored reason names a level, versions and a page's address: none of it is shown under "Details".
    expect(said(hold)).toEqual({ sentence: OWNER_HOLD_WORDS.frameScript, details: null, choices: [] });
    expect(decided({ ...state, level: 'L1' })).toEqual({ kind: 'wait', why: "the frame's script for running order v1 is with the Judge (its SCRIPT gate) or being revised" });
  });

  it('a script whose checks found something to fix: the owner fixes it first, then approves it', () => {
    const hold = holdOf({ status: 'SCRIPT_REVIEW', review: { id: REVIEW, version: 2, qualityPassed: false } });
    expect(hold.message).toMatch(/and approve them, once what its checks found is fixed; the episode goes on/);
    expect(said(hold).sentence).toBe(OWNER_HOLD_WORDS.frameScriptFix);
  });

  it('a revision under review (a script approved for the order stands): held for the revision, as the first script is', () => {
    const state: FrameState = { status: 'SCRIPT_REVIEW', approved, review: { id: REVIEW, version: 2, qualityPassed: true } };
    expect(holdOf(state)).toMatchObject({ code: 'frame-script', key: `frame-script:${FRAME}:${REVIEW}:4:SCRIPT_REVIEW`, message: expect.stringMatching(/^The frame's script v2 for running order v1 is written/) });
    expect(decided({ ...state, level: 'L1' })).toEqual({ kind: 'wait', why: "the frame's script v1 for running order v1 is approved: its narration is under way" });
  });

  it("its approved script not voiced: held for the owner to have it voiced on the frame's voice page (at L1 it waits for its narration)", () => {
    const state: FrameState = { status: 'SCRIPT_APPROVED', approved, narration: { state: 'NONE' } };
    const hold = holdOf(state);
    expect(hold).toEqual({
      kind: 'frame',
      code: 'frame-voice',
      key: `frame-voice:${FRAME}:${APPROVED}:4:SCRIPT_APPROVED`,
      message: `The frame's script v1 for running order v1 is approved and waits to be voiced (at L0 nothing voices it on its own): have the presenter's lines voiced on /projects/${FRAME}/voice?tab=generate&scope=full, then approve their narration; the episode goes on by itself once it is approved`,
      choices: [],
      numbers: { orderVersion: 1, scriptVersion: 1 },
    });
    expect(said(hold).sentence).toBe(OWNER_HOLD_WORDS.frameVoice);
    expect(decided({ ...state, level: 'L1' })).toEqual({ kind: 'wait', why: "the frame's script v1 for running order v1 is approved: its narration is under way" });
  });

  it('only part of it voiced (an audition, a section) and nothing running: held to have the whole of it voiced', () => {
    for (const status of ['VOICE_GENERATING', 'VOICE_REVIEW'] as const) {
      const hold = holdOf({ status, approved, narration: { state: 'PART' }, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'SUCCEEDED')] });
      expect(hold).toMatchObject({ code: 'frame-voice', key: `frame-voice:${FRAME}:${APPROVED}:4:${status}` });
      expect(hold.message).toMatch(/voiced on \S+ \(only part of them is voiced so far\), then approve/);
      expect(said(hold).sentence).toBe(OWNER_HOLD_WORDS.frameVoicePart);
    }
  });

  it("its whole narration recorded: held for the owner to listen to it and approve it at the voice page's gate (at L1 it waits)", () => {
    const state: FrameState = { status: 'VOICE_REVIEW', approved, narration: { state: 'RECORDED', assemblyId: ASSEMBLY }, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'SUCCEEDED')] };
    const hold = holdOf(state);
    expect(hold).toEqual({
      kind: 'frame',
      code: 'frame-voice-review',
      key: `frame-voice-review:${FRAME}:${ASSEMBLY}:4:VOICE_REVIEW`,
      message: `The frame's narration of its script v1 for running order v1 is recorded and waits for the owner's approval (at L0 nothing approves it on its own): listen to it on /projects/${FRAME}/voice#narration-gate and approve it; the episode goes on by itself once it is approved`,
      choices: [],
      numbers: { orderVersion: 1, scriptVersion: 1 },
    });
    expect(said(hold).sentence).toBe(OWNER_HOLD_WORDS.frameVoiceReview);
    expect(decided({ ...state, level: 'L1' })).toEqual({ kind: 'wait', why: "the frame's script v1 for running order v1 is approved: its narration is under way" });
  });

  it('never while a step runs on the frame, it failed, or it is somewhere the owner has nothing to do there', () => {
    // Its script being written; its lines being voiced (seen by the snapshot, or by the frame's jobs).
    expect(decided({ status: 'SCRIPT_DRAFT', jobs: [job('SCRIPT', 'RUNNING')], activeJobs: ['SCRIPT'] })).toEqual({ kind: 'wait', why: "the frame's script for running order v1 is being written" });
    expect(decided({ status: 'SCRIPT_REVIEW', review: firstReview, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'QUEUED')] })?.kind).toBe('wait');
    expect(decided({ status: 'VOICE_GENERATING', approved, narration: { state: 'PART' }, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'RUNNING')], activeJobs: ['VOICE'] })?.kind).toBe('wait');
    expect(decided({ status: 'VOICE_GENERATING', approved, narration: { state: 'NONE' }, activeJobs: ['VOICE'] })?.kind).toBe('wait');
    // Sent back (SCRIPT_DRAFT, nothing running), or under review with no script of this order under review: as before.
    expect(decided({ status: 'SCRIPT_DRAFT' })?.kind).toBe('wait');
    expect(decided({ status: 'SCRIPT_REVIEW', review: null })?.kind).toBe('wait');
    // Failed: its own hold, as before.
    const failed = producing({ status: 'FAILED', approved, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'FAILED')] });
    expect(decideFrame(failed.snap, { ...failed.x, frame: { ...failed.x.frame, failedFromStatus: 'VOICE_GENERATING' } })).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', key: 'frame-failed:VOICE_GENERATING:job-voice-failed' } });
  });

  it("comes before a story's render the Judge only advised on: one hold at a time, the render's once the frame's step runs", () => {
    const owed: AdvisedRender = { projectId: P1, candidateKey: 'K1', title: 'The Robbers (test)', segmentKey: 'S1', renderId: 'render-1', eventId: 'event-1', judgementId: 'judgement-1', verdict: 'ESCALATE', summary: 'Two props float (test).' };
    const waiting = producing({ status: 'SCRIPT_APPROVED', approved, narration: { state: 'NONE' } });
    expect(decideProducing(waiting.snap, { ...waiting.x, advised: [owed] })).toMatchObject({ kind: 'hold', hold: { code: 'frame-voice' } });
    const voicing = producing({ status: 'VOICE_GENERATING', approved, narration: { state: 'NONE' }, activeJobs: ['VOICE'], jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'RUNNING')] });
    expect(decideProducing(voicing.snap, { ...voicing.x, advised: [owed] })).toEqual({ kind: 'hold', hold: advisedRenderHold(owed) });
  });
});

describe('each frame hold clears itself once the frame moved on (frameStepAnswered)', () => {
  it('stands while the frame is where the hold found it: the same look never raises and clears it in turn', () => {
    const states: FrameState[] = [
      { status: 'SCRIPT_REVIEW', review: firstReview },
      { status: 'SCRIPT_REVIEW', approved, review: { id: REVIEW, version: 2, qualityPassed: false } },
      { status: 'SCRIPT_APPROVED', approved, narration: { state: 'NONE' } },
      { status: 'VOICE_REVIEW', approved, narration: { state: 'PART' } },
      { status: 'VOICE_REVIEW', approved, narration: { state: 'RECORDED', assemblyId: ASSEMBLY } },
    ];
    for (const s of states) expect(frameStepAnswered(heldBy(holdOf(s), s))).toBeNull();
  });

  it('the script hold: cleared once the owner approved the script or sent it back, a new one was written, or the frame failed', () => {
    const state: FrameState = { status: 'SCRIPT_REVIEW', review: firstReview };
    const hold = holdOf(state);
    const answered = (frame: Partial<EpisodeSnapshot['frame']>) => frameStepAnswered(heldBy(hold, state, frame));
    expect(answered({ status: 'SCRIPT_APPROVED' })).toEqual({ escalationId: 'esc-frame', heldAt: HELD_AT, why: "the presenter's lines moved on since its script waited for the owner's approval (it is at SCRIPT_APPROVED now)" });
    expect(answered({ status: 'SCRIPT_DRAFT' })).toMatchObject({ why: expect.stringMatching(/\(it is at SCRIPT_DRAFT now\)$/) });
    expect(answered({ status: 'SCRIPT_DRAFT', activeJobs: ['SCRIPT'] })).toMatchObject({ why: expect.stringMatching(/\(SCRIPT running on it\)$/) });
    // Sent back and written again between two looks: under review again, in a new run of its step.
    expect(answered({ phaseSeq: 5 })).toMatchObject({ why: expect.stringMatching(/\(a new run of its step started\)$/) });
    expect(answered({ status: 'FAILED' })).toMatchObject({ why: expect.stringMatching(/\(a step on it failed\)$/) });
    expect(answered({ archived: true })).toMatchObject({ why: expect.stringMatching(/\(it is archived\)$/) });
  });

  it("the narration hold: cleared once a VOICE job started on the frame's page, or its narration was recorded meanwhile", () => {
    const state: FrameState = { status: 'SCRIPT_APPROVED', approved, narration: { state: 'NONE' } };
    const hold = holdOf(state);
    const answered = (frame: Partial<EpisodeSnapshot['frame']>) => frameStepAnswered(heldBy(hold, state, frame));
    expect(answered({ status: 'VOICE_GENERATING', activeJobs: ['VOICE'], phaseSeq: 5 })).toMatchObject({ why: "the presenter's lines moved on since its lines waited to be voiced (VOICE running on it)" });
    expect(answered({ status: 'VOICE_REVIEW', phaseSeq: 5 })).toMatchObject({ why: expect.stringMatching(/\(it is at VOICE_REVIEW now\)$/) });
    // A job of another kind on the frame (its render) does not answer it.
    expect(answered({ activeJobs: ['EPISODE_FRAME_RENDER'] })).toBeNull();
    // Part of it voiced at VOICE_REVIEW, then voiced again (a new run of the step) between two looks.
    const partState: FrameState = { status: 'VOICE_REVIEW', approved, narration: { state: 'PART' } };
    expect(frameStepAnswered(heldBy(holdOf(partState), partState, { phaseSeq: 5 }))).toMatchObject({ why: expect.stringMatching(/\(a new run of its step started\)$/) });
  });

  it('the narration approval hold: cleared once the owner approved the narration, or sent it back', () => {
    const state: FrameState = { status: 'VOICE_REVIEW', approved, narration: { state: 'RECORDED', assemblyId: ASSEMBLY } };
    const hold = holdOf(state);
    const answered = (frame: Partial<EpisodeSnapshot['frame']>) => frameStepAnswered(heldBy(hold, state, frame));
    expect(answered({ status: 'VOICE_COMPLETE' })).toMatchObject({ why: "the presenter's lines moved on since its narration waited for the owner's approval (it is at VOICE_COMPLETE now)" });
    expect(answered({ status: 'VOICE_GENERATING', phaseSeq: 5 })).toMatchObject({ why: expect.stringMatching(/\(it is at VOICE_GENERATING now\)$/) });
  });

  it("answers frame holds alone, of this episode's frame alone", () => {
    const state: FrameState = { status: 'SCRIPT_REVIEW', review: firstReview };
    const hold = holdOf(state);
    const other: HoldSpec = { ...hold, kind: 'first-script', code: 'first-script', key: 'first-script:p1:pass-1' };
    expect(frameStepAnswered(heldBy(other, state, { status: 'SCRIPT_APPROVED' }))).toBeNull();
    expect(frameStepAnswered(heldBy({ ...hold, key: hold.key.replace(FRAME, 'another-frame') }, state))).toMatchObject({ why: expect.stringMatching(/\(it is not this episode's frame\)$/) });
    // Not held: nothing to clear.
    expect(frameStepAnswered(producing({ status: 'SCRIPT_APPROVED' }).snap)).toBeNull();
  });
});

describe('a step done never asks again', () => {
  it('walks the owner through the steps once each: approved, voiced, narration approved, then the lane goes on', () => {
    // 1. The script under review: held for it.
    const review: FrameState = { status: 'SCRIPT_REVIEW', review: firstReview };
    const scriptHold = holdOf(review);
    // 2. The owner approved it (the script reviewed is the approved one now): the script hold is answered, and the next
    // look asks for the narration, never for the script again.
    const voice: FrameState = { status: 'SCRIPT_APPROVED', approved: { id: REVIEW, version: 1 }, narration: { state: 'NONE' } };
    expect(frameStepAnswered(heldBy(scriptHold, voice))).not.toBeNull();
    const voiceHold = holdOf(voice);
    expect(voiceHold).toMatchObject({ code: 'frame-voice', key: `frame-voice:${FRAME}:${REVIEW}:4:SCRIPT_APPROVED` });
    expect(frameStepAnswered(heldBy(voiceHold, voice))).toBeNull();
    // 3. The owner had it voiced: answered, and nothing is asked while it is voiced.
    const voicing: FrameState = { status: 'VOICE_GENERATING', phaseSeq: 5, activeJobs: ['VOICE'], approved: { id: REVIEW, version: 1 }, narration: { state: 'NONE' }, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'RUNNING')] };
    expect(frameStepAnswered(heldBy(voiceHold, voicing))).not.toBeNull();
    expect(decided(voicing)?.kind).toBe('wait');
    // 4. Recorded: held for the narration's approval.
    const recorded: FrameState = { status: 'VOICE_REVIEW', phaseSeq: 5, approved: { id: REVIEW, version: 1 }, narration: { state: 'RECORDED', assemblyId: ASSEMBLY }, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'SUCCEEDED')] };
    const reviewHold = holdOf(recorded);
    expect(reviewHold.code).toBe('frame-voice-review');
    // 5. Approved: answered, and the lane goes past the frame (to the stories' narration it checks the runtime with).
    const done: FrameState = { ...recorded, status: 'VOICE_COMPLETE', voice: { id: ASSEMBLY, totalDurationMs: 160_000, createdAt: at('2026-12-07T10:30:00.000Z') } };
    expect(frameStepAnswered(heldBy(reviewHold, done))).not.toBeNull();
    expect(decided(done)).toEqual({ kind: 'wait', why: "S1's approved narration cannot be found: the frame's runtime is checked once it is" });
    // Every hold was about its own step: none of them is raised again by the steps after it.
    expect(new Set([scriptHold.key, voiceHold.key, reviewHold.key]).size).toBe(3);
  });
});

describe("a frame hold's key and words", () => {
  it('reads back what its key says, and nothing else', () => {
    const key = frameStepKey('VOICE_REVIEW', FRAME, ASSEMBLY, { status: 'VOICE_REVIEW', phaseSeq: 7 });
    expect(key).toBe(`frame-voice-review:${FRAME}:${ASSEMBLY}:7:VOICE_REVIEW`);
    expect(frameStepOfKey(key)).toEqual({ step: 'VOICE_REVIEW', frameProjectId: FRAME, id: ASSEMBLY, phaseSeq: 7, status: 'VOICE_REVIEW' });
    expect(frameStepKey('SCRIPT', FRAME, REVIEW, { status: 'SCRIPT_REVIEW' })).toBe(`frame-script:${FRAME}:${REVIEW}:0:SCRIPT_REVIEW`);
    expect(frameStepOfKey('first-script:p1:pass-1')).toBeNull();
    expect(frameStepOfKey(`frame-script:${FRAME}:${REVIEW}`)).toBeNull();
    expect(frameStepOfKey(`frame-script:${FRAME}:${REVIEW}:x:SCRIPT_REVIEW`)).toBeNull();
    expect(frameHoldStepOf('frame-voice')).toBe('VOICE');
    expect(frameHoldStepOf('names')).toBeNull();
  });

  it('moves on by the frame alone: archived, failed, a SCRIPT or VOICE job running, another status, another phase run', () => {
    const frame = { status: 'SCRIPT_APPROVED' as const, archived: false, activeJobs: [], phaseSeq: 3 };
    const of = { status: 'SCRIPT_APPROVED', phaseSeq: 3 };
    expect(frameStepMovedOn(frame, of)).toBeNull();
    expect(frameStepMovedOn({ ...frame, activeJobs: ['VOICE', 'VOICE', 'EPISODE_FRAME_RENDER'] }, of)).toBe('VOICE running on it');
    expect(frameStepMovedOn({ status: 'SCRIPT_APPROVED', archived: false, activeJobs: [] }, { ...of, phaseSeq: 0 })).toBeNull();
  });

  it('says each step plainly to the owner: what waits, on which page it is done, that the episode goes on by itself', () => {
    const holds = [
      holdOf({ status: 'SCRIPT_REVIEW', review: firstReview }),
      holdOf({ status: 'SCRIPT_REVIEW', review: { ...firstReview, qualityPassed: false } }),
      holdOf({ status: 'SCRIPT_APPROVED', approved, narration: { state: 'NONE' } }),
      holdOf({ status: 'VOICE_REVIEW', approved, narration: { state: 'PART' } }),
      holdOf({ status: 'VOICE_REVIEW', approved, narration: { state: 'RECORDED', assemblyId: ASSEMBLY } }),
    ];
    expect(new Set(holds.map((h) => said(h).sentence)).size).toBe(5);
    for (const h of holds) {
      const { sentence, choices } = said(h);
      expect(choices).toEqual([]);
      expect(sentence).toMatch(/the presenter’s (script|voice) page/);
      expect(sentence).toMatch(/the episode goes on by itself once you have\.$/);
      expect(sentence).not.toMatch(/L0|v\d|SCRIPT|VOICE|frame|Judge|running order|\/projects/);
    }
  });
});

/**
 * A step of the frame its own money does not cover (its script, a revision, its render) holds the episode. Nothing but
 * a grant raises the frame's cap, and "go on" granted nothing: every look after it found the same shortfall and raised
 * the same hold again. The hold's choice names what the step is short of now, and the owner's "go on" grants the frame
 * exactly that, once (as QA's budget holds).
 */
describe("a frame step its own money does not cover: “go on” allows the amount its choice names, once", () => {
  const ANSWERED_AT = at('2026-12-07T11:05:00.000Z');
  const STORY_VOICE = '00000000-0000-7000-8000-0000000000e1';
  const goOn = (key: string): ResumeSnap => ({ id: `resume-${key}`, action: 'CONTINUE', escalationKey: key, candidateKey: null, kind: 'budget', code: 'budget', createdAt: ANSWERED_AT });
  const granted = (holdKey: string, usd: number, createdAt = at('2026-12-07T11:06:00.000Z')): GrantSeen => ({ projectId: FRAME, usd, holdKey, createdAt });
  const finish = (grants: GrantSeen[]): FinishState => ({ segments: [], cuts: [], jobs: [], fix: null, gate2: null, grants });
  /** The episode as `s` says, its frame's money as `money` says, with the owner's answers and the grants booked. */
  const withMoney = (s: FrameState, money: Partial<FrameFacts>, resumes: ResumeSnap[] = [], grants: GrantSeen[] = []) => {
    const { snap, x } = producing(s);
    return { snap: { ...snap, resumes }, x: { ...x, frame: { ...x.frame, ...money }, fix: finish(grants) } };
  };
  const frameOf = (...a: Parameters<typeof withMoney>) => {
    const { snap, x } = withMoney(...a);
    return decideFrame(snap, x);
  };
  const heldAs = (d: ReturnType<typeof decideFrame>): HoldSpec => {
    if (d?.kind !== 'hold') throw new Error(`expected a hold, got ${JSON.stringify(d)}`);
    return d.hold;
  };
  const ALLOWS = (usd: string) => `“Go on” allows ${usd} more for this one step, out of the episode’s budget, and starts it.`;

  it("the presenter's lines: held with what they are short of; “go on” starts them with exactly that granted, where it brought the same hold back", () => {
    // No script yet for the order and nothing running; $4.50 of the frame's $6 spent, and the script reckoned at $2.
    const none: FrameState = { status: 'STORY_APPROVED', jobs: [] };
    const money = { spentUsd: 4.5, scriptEstimateUsd: 2, capUsd: 6 };
    const hold = heldAs(frameOf(none, money));
    expect(hold).toEqual({
      kind: 'budget',
      code: 'budget',
      key: 'frame-grant:script:v1:6',
      message: "Writing the frame's script for running order v1 (about $2.00) would take the frame's spend to $6.50, over its cap of $6.00 (its reserve and grants; $4.50 spent so far). Grant the frame more to write it",
      choices: [{ action: 'CONTINUE', label: 'Grant the frame $0.50 and write it' }],
      numbers: { spentUsd: 4.5, estimateUsd: 2, capUsd: 6, grantUsd: 0.5 },
    });
    expect(said(hold)).toEqual({
      sentence: `Writing the presenter’s lines costs about $2, which is $0.50 more than is left of the money set aside for the presenter’s parts. ${ALLOWS('$0.50')}`,
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: allow $0.50 more for this step', aboutUsd: 2 }],
    });
    // The owner's "go on": the script is asked for, the amount granted to the frame first (applyFrameScript, grantFor).
    expect(frameOf(none, money, [goOn(hold.key)])).toMatchObject({ kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: 1, grantUsd: 0.5, holdKey: hold.key } });
    // An answer to another hold is not this one's.
    expect(frameOf(none, money, [goOn('frame-grant:script:v2:6')])).toEqual({ kind: 'hold', hold });
    // One answer, one grant: booked, it is not granted again by the same answer...
    expect(frameOf(none, money, [goOn(hold.key)], [granted(hold.key, 0.5)])).toEqual({ kind: 'hold', hold });
    // ...the script fits the raised cap and starts with no grant...
    const fits = frameOf(none, { ...money, capUsd: 6.5 }, [goOn(hold.key)], [granted(hold.key, 0.5)]);
    expect(fits).toMatchObject({ kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: 1 } });
    expect(fits?.kind === 'act' && 'grantUsd' in fits.action).toBe(false);
    // ...and a later shortfall asks again, by its own key and amount.
    const again = heldAs(frameOf(none, { ...money, spentUsd: 5.25, capUsd: 6.5 }, [goOn(hold.key)], [granted(hold.key, 0.5)]));
    expect(again).toMatchObject({ key: 'frame-grant:script:v1:6.5', choices: [{ label: 'Grant the frame $0.75 and write it' }], numbers: { grantUsd: 0.75 } });
    // A grant booked for another hold does not spend this answer.
    expect(frameOf(none, money, [goOn(hold.key)], [granted('package-budget:cut-1', 0.5)])).toMatchObject({ kind: 'act', action: { grantUsd: 0.5 } });
  });

  it("the lines rewritten for a story's new script: the same, by the change's own key; a change that does not touch the frame costs nothing and is never held", () => {
    const stale: StaleFact = { key: 'stale:s1:v2', segmentKey: 'S1', candidateKey: 'K1', projectId: P1, fromVersion: 1, toVersion: 2, stale: true, reasons: ["cold open quotes K1's old hook"], sections: [1] };
    const state: FrameState = { status: 'SCRIPT_APPROVED', approved };
    const money = { spentUsd: 4.9, scriptEstimateUsd: 2.1, capUsd: 6, stale: [stale] };
    const hold = heldAs(frameOf(state, money));
    expect(hold).toMatchObject({ kind: 'budget', code: 'budget', key: 'frame-grant:stale:stale:s1:v2:6', choices: [{ action: 'CONTINUE', label: 'Grant the frame $1.00 and revise it' }], numbers: { grantUsd: 1 } });
    expect(hold.message).toMatch(/^Revising the frame's script for K1's new script \(about \$2\.10\) would take the frame's spend to \$7\.00, over its cap of \$6\.00/);
    const words = said(hold);
    expect(words.sentence).toMatch(/^Rewriting the presenter’s lines for the new script of .+ costs about \$2\.10, which is \$1 more than is left of the money set aside for the presenter’s parts\. “Go on” allows \$1 more for this one step/);
    expect(words.sentence).not.toMatch(/K1|frame|\bcap\b/);
    expect(words.choices).toEqual([{ action: 'CONTINUE', label: 'Go on: allow $1 more for this step', aboutUsd: 2.1 }]);
    expect(frameOf(state, money, [goOn(hold.key)])).toMatchObject({ kind: 'act', action: { kind: 'FRAME_STALENESS', fact: stale, frameScriptId: APPROVED, baseVersion: 1, grantUsd: 1, holdKey: hold.key } });
    expect(frameOf(state, money, [goOn(hold.key)], [granted(hold.key, 1)])).toEqual({ kind: 'hold', hold });
    // The frame is not affected: the check is recorded, nothing is paid, nothing is granted.
    const untouched = frameOf(state, { ...money, stale: [{ ...stale, stale: false, reasons: [], sections: [] }] });
    expect(untouched).toMatchObject({ kind: 'act', action: { kind: 'FRAME_STALENESS' } });
    expect(untouched?.kind === 'act' && 'grantUsd' in untouched.action).toBe(false);
  });

  it("their render with the frame's money used up: “go on” allows what its presenter pictures may cost at most, and the render starts", () => {
    // Every story rendered, the frame narrated and its runtime checked: the frame render is next.
    const rendering = (money: Partial<FrameFacts>, resumes: ResumeSnap[] = [], grants: GrantSeen[] = []) => {
      const voice = { id: ASSEMBLY, totalDurationMs: 160_000, createdAt: at('2026-12-07T10:30:00.000Z') };
      const { snap, x } = withMoney({ status: 'VOICE_COMPLETE', approved, voice, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'SUCCEEDED')] }, money, resumes, grants);
      const c = snap.candidates[0]!;
      const check: RuntimeCheck = { stage: 'FRAME', orderVersion: 1, window: { minSec: 300, maxSec: 900 }, totalSec: 460, stories: [{ key: c.key, sec: 300 }], frameSec: 160, action: 'IN_WINDOW', target: null };
      const story = { ...x.view.segments[0]!, status: 'RENDERED' as const };
      const view: ProductionView = {
        ...x.view,
        segments: [{ ...story, id: 'seg-0', position: 0, role: 'INTRO', segmentKey: 'INTRO', candidateId: null, storyProjectId: null, status: 'PLANNED' }, story],
        stories: new Map([[c.key, { candidateKey: c.key, candidateId: c.id, projectId: P1, tone: 'wry', preferredHits: 0, script: { id: 'script-1', version: 1, estimatedSec: 300 }, voice: { id: STORY_VOICE, totalDurationMs: 300_000 } }]]),
        checks: [{ id: 'check-1', key: runtimeCheckKey('FRAME', 1, [STORY_VOICE, ASSEMBLY]), check, standby: null, wanted: null, tighten: null, createdAt: at('2026-12-07T10:40:00.000Z') }],
      };
      return decideProducing(snap, { ...x, view });
    };
    // With money left the render starts, and nothing is granted.
    const starts = rendering({ spentUsd: 5.2, capUsd: 6 });
    expect(starts).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RENDER', orderVersion: 1 } });
    expect(starts.kind === 'act' && 'grantUsd' in starts.action).toBe(false);
    // KI-937 (M3): a presenter picture the channel does not have yet is paid for in this render, which fails for good
    // where it does not fit the frame's money. With less left than the pictures may cost it is held first, for what is short.
    const owed = { spentUsd: 5.7, capUsd: 6, setsOwed: 1 };
    const pictures = heldAs(rendering(owed));
    expect(pictures).toEqual({
      kind: 'budget',
      code: 'budget',
      key: 'frame-grant:render:v1:6',
      message: 'The frame has spent $5.70 of its $6.00 cap, and its render may spend up to $0.50 on presenter pictures the channel does not have yet: grant the frame more to render it',
      choices: [{ action: 'CONTINUE', label: 'Grant the frame $0.20 and render it' }],
      numbers: { spentUsd: 5.7, capUsd: 6, ceilingUsd: FRAME_RENDER_SETS_CEILING_USD, grantUsd: 0.2 },
    });
    expect(said(pictures)).toEqual({
      sentence: `Rendering the presenter’s parts may cost up to $0.50, which is $0.20 more than is left of the money set aside for the presenter’s parts. ${ALLOWS('$0.20')}`,
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: allow $0.20 more for this step', aboutUsd: 0.5 }],
    });
    expect(rendering(owed, [goOn(pictures.key)])).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RENDER', orderVersion: 1, grantUsd: 0.2, holdKey: pictures.key } });
    // Every set is in the channel's library (the render pays for none), or the pictures fit what is left: it starts.
    expect(rendering({ spentUsd: 5.7, capUsd: 6, setsOwed: 0 })).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RENDER' } });
    expect(rendering({ spentUsd: 5.5, capUsd: 6, setsOwed: 3 })).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RENDER' } });
    // Spent to its cap and over (the cap is checked before a call, by its estimate): held, with what the render may cost.
    const money = { spentUsd: 6.1, capUsd: 6 };
    const d = rendering(money);
    const hold = heldAs(d);
    expect(hold).toEqual({
      kind: 'budget',
      code: 'budget',
      key: 'frame-grant:render:v1:6',
      message: 'The frame has spent $6.10 of its $6.00 cap, so its render cannot start: grant the frame more to render it (it may spend up to $0.50 on its presenter pictures)',
      choices: [{ action: 'CONTINUE', label: 'Grant the frame $0.60 and render it' }],
      numbers: { spentUsd: 6.1, capUsd: 6, ceilingUsd: FRAME_RENDER_SETS_CEILING_USD, grantUsd: 0.6 },
    });
    expect(said(hold)).toEqual({
      sentence: `Rendering the presenter’s parts may cost up to $0.50, and the money set aside for the presenter’s parts is used up. ${ALLOWS('$0.60')}`,
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: allow $0.60 more for this step', aboutUsd: 0.5 }],
    });
    expect(rendering(money, [goOn(hold.key)])).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RENDER', orderVersion: 1, grantUsd: 0.6, holdKey: hold.key } });
    expect(rendering(money, [goOn(hold.key)], [granted(hold.key, 0.6)])).toEqual({ kind: 'hold', hold });
    // Granted: the cap is $6.60, the frame has $0.50 left, and the render starts as any other.
    const after = rendering({ spentUsd: 6.1, capUsd: 6.6 }, [goOn(hold.key)], [granted(hold.key, 0.6)]);
    expect(after).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RENDER' } });
    expect(after.kind === 'act' && 'grantUsd' in after.action).toBe(false);
    // KI-937 (M6): a render that failed is rendered again at the owner's tap, and the tap says what that may cost: up to
    // the presenter pictures still owed (nothing where the channel has them all).
    const failedRender: FrameJobFact = { ...job('EPISODE_FRAME_RENDER', 'FAILED'), orderVersion: 1, error: 'the renderer stopped (test)' };
    const jobs = [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'SUCCEEDED'), failedRender];
    const again = heldAs(rendering({ spentUsd: 5.2, capUsd: 6, setsOwed: 2, jobs }));
    expect(again).toMatchObject({ kind: 'job-failed', key: `frame-render-failed:${failedRender.id}`, choices: [{ action: 'CONTINUE', label: 'Render it again (up to $0.50)' }] });
    expect(said(again).choices).toEqual([{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: 0.5 }]);
    const free = heldAs(rendering({ spentUsd: 5.2, capUsd: 6, setsOwed: 0, jobs }));
    expect(free.choices).toEqual([{ action: 'CONTINUE', label: 'Render it again' }]);
    expect(said(free).choices).toEqual([{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: null }]);
  });

  it('KI-979: the narrated frame asks nothing about a length the owner went on at before it was written', () => {
    // The window is 5–15 minutes; the owner went on at 16:00 when the scripts were estimated.
    const measured = (storySeconds: number, o: { orderVersion?: number; answered?: boolean; recordedToo?: boolean } = {}) => {
      const voice = { id: ASSEMBLY, totalDurationMs: 100_000, createdAt: at('2026-12-07T10:30:00.000Z') };
      const { snap, x } = withMoney({ status: 'VOICE_COMPLETE', approved, voice, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'SUCCEEDED')] }, { spentUsd: 5.2, capUsd: 6 }, [], []);
      const c = snap.candidates[0]!;
      const window = { minSec: 300, maxSec: 900 };
      const asked: RuntimeCheck = { stage: 'ESTIMATE', orderVersion: o.orderVersion ?? 1, window, totalSec: 960, stories: [{ key: c.key, sec: 860 }], frameSec: 100, action: 'ESCALATE', target: null };
      const row = { standby: null, wanted: null, tighten: null, createdAt: at('2026-12-07T09:00:00.000Z') };
      const askedKey = runtimeCheckKey('ESTIMATE', asked.orderVersion, ['script-1']);
      const view: ProductionView = {
        ...x.view,
        stories: new Map([[c.key, { candidateKey: c.key, candidateId: c.id, projectId: P1, tone: 'wry', preferredHits: 0, script: { id: 'script-1', version: 1, estimatedSec: 860 }, voice: { id: STORY_VOICE, totalDurationMs: storySeconds * 1000 - 800 } }]]),
        checks: [{ ...row, id: 'check-asked', key: askedKey, check: asked }],
      };
      const held: EpisodeSnapshot = {
        ...snap,
        episode: { ...snap.episode, settings: { ...snap.episode.settings!, runtimeMinutes: { min: 5, max: 15 } } },
        resumes: o.answered === false ? [] : [{ ...goOn(`runtime:${askedKey}`), action: 'PROCEED' as const }],
      };
      const first = decideFrame(held, { ...x, view });
      if (!o.recordedToo) return first;
      const { key, check } = (first as { action: { key: string; check: RuntimeCheck } }).action;
      return decideFrame(held, { ...x, view: { ...view, checks: [...view.checks, { ...row, id: 'check-frame', key, check }] } });
    };
    // 30 s longer: recorded with its real numbers and the reason, then the lane goes on (null: nothing to decide here).
    const said30 = measured(890);
    expect(said30).toMatchObject({ kind: 'act', action: { kind: 'RUNTIME', check: { stage: 'FRAME', action: 'ESCALATE', target: null, totalSec: 990 }, note: 'the owner already went on at 16 min' } });
    expect(said30 && 'why' in said30 ? said30.why : '').toBe('the frame is narrated: the episode measures 16.5 min: the owner already went on at 16 min');
    expect(measured(890, { recordedToo: true })).toBeNull();
    // Two minutes longer, no answer, an answer about another running order, or too short instead: asked as before.
    for (const ask of [measured(980, { recordedToo: true }), measured(890, { recordedToo: true, answered: false }), measured(890, { recordedToo: true, orderVersion: 2 }), measured(180, { recordedToo: true })]) {
      expect(ask).toMatchObject({ kind: 'hold', hold: { kind: 'runtime', code: 'runtime-window' } });
    }
    expect((measured(980) as { action: object }).action).not.toHaveProperty('note');
  });

  it("what a frame render may spend on presenter pictures is the render stage's own ceiling", () => {
    // The judge package does not depend on episode-media: the figure is kept here too, and read against its source.
    const source = readFileSync(new URL('../../../episode-media/src/frame-render.ts', import.meta.url), 'utf8');
    const ceiling = /^export const DEFAULT_MAX_SET_COST_USD = ([\d.]+);$/m.exec(source)?.[1];
    expect(Number(ceiling)).toBe(FRAME_RENDER_SETS_CEILING_USD);
  });

  it('KI-937: what "Make the rest" says the presenter\'s pictures may add is that ceiling', () => {
    const source = readFileSync(new URL('../../../../apps/web/src/first-story-plan.ts', import.meta.url), 'utf8');
    expect(Number(/^export const PRESENTER_PICTURES_UP_TO_USD = ([\d.]+);$/m.exec(source)?.[1])).toBe(FRAME_RENDER_SETS_CEILING_USD);
  });

  it("KI-937: the presenter's sets a render may have to pay for are the library's own", () => {
    const source = readFileSync(new URL('../../../episode-media/src/presenter-spec.ts', import.meta.url), 'utf8');
    const sets = /^export const PRESENTER_SETS = \{$([\s\S]*?)^\} as const/m.exec(source)?.[1] ?? /^export const PRESENTER_SETS = \{$([\s\S]*?)^\};?$/m.exec(source)?.[1] ?? '';
    expect([...sets.matchAll(/^\s+key: '([a-z-]+)',$/gm)].map((m) => m[1])).toEqual([...PRESENTER_SET_KEYS]);
  });
});

/**
 * KI-937: no stop of the presenter's own strands the episode. Lines the owner turned down are written again when they
 * ask (H1); a failed step is tried again from the episode's own hold (H2); a narration that waits for the owner while
 * the running order changes is set aside (M4). Each paid tap says its price, and none is taken without the owner.
 */
describe("KI-937: the presenter's stops say what happened and offer a way on that works", () => {
  const ANSWERED_AT = at('2026-12-07T11:05:00.000Z');
  const tap = (key: string, by: string = 'owner', createdAt = ANSWERED_AT): ResumeSnap => ({ id: `resume-${key}-${by}`, action: 'CONTINUE', escalationKey: key, candidateKey: null, kind: null, code: null, createdAt, by });
  const frameOf = (s: FrameState, facts: Partial<FrameFacts> = {}, resumes: ResumeSnap[] = [], grants: GrantSeen[] = []) => {
    const { snap, x } = producing(s);
    const fix: FinishState = { segments: [], cuts: [], jobs: [], fix: null, gate2: null, grants };
    return decideFrame({ ...snap, resumes }, { ...x, frame: { ...x.frame, ...facts }, fix });
  };
  const heldAs = (d: ReturnType<typeof decideFrame>): HoldSpec => {
    if (d?.kind !== 'hold') throw new Error(`expected a hold, got ${JSON.stringify(d)}`);
    return d.hold;
  };

  it("H1: lines the owner turned down hold the episode, saying so; “Write them again” writes them anew with the owner's notes, and nothing does before it", () => {
    const rejected = { id: REVIEW, version: 1, notes: 'Too stiff: let him joke.' };
    const state: FrameState = { status: 'SCRIPT_DRAFT' };
    const hold = heldAs(frameOf(state, { rejected }));
    expect(hold).toEqual({
      kind: 'config',
      code: 'frame-script-rejected',
      key: `frame-script-rejected:${REVIEW}`,
      message: "The frame's script v1 for running order v1 was rejected (with notes), and nothing was started since: it is written again only when the owner asks",
      choices: [{ action: 'CONTINUE', label: 'Write them again (about $0.50)' }],
      numbers: { estimateUsd: 0.5 },
    });
    expect(DIRECTOR_HOLD_CODES).toContain('frame-script-rejected');
    expect(said(hold)).toEqual({
      sentence: 'The presenter’s lines were turned down, so the episode waits for new ones. “Write them again” has them written anew, with the notes left when they were turned down.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Write them again', aboutUsd: 0.5 }],
    });
    // Never without the owner's tap: an answer to another hold, or the Director's own clearing of this one, is not it.
    expect(frameOf(state, { rejected }, [tap('frame-script-rejected:another')])).toEqual({ kind: 'hold', hold });
    expect(frameOf(state, { rejected }, [tap(hold.key, DIRECTOR_ACTOR)])).toEqual({ kind: 'hold', hold });
    // The tap: written for the order in force, the notes as the writer's brief.
    expect(frameOf(state, { rejected }, [tap(hold.key)])).toMatchObject({ kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: 1, notes: 'Too stiff: let him joke.' } });
    const bare = frameOf(state, { rejected: { ...rejected, notes: null } }, [tap(hold.key)]);
    expect(bare).toMatchObject({ kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: 1 } });
    expect(bare?.kind === 'act' && ('notes' in bare.action || 'grantUsd' in bare.action)).toBe(false);
    expect(said(heldAs(frameOf(state, { rejected: { ...rejected, notes: null } }))).sentence).toBe('The presenter’s lines were turned down, so the episode waits for new ones. “Write them again” has them written anew.');
    // Short of the presenter's money: the amount is asked for as for any writing of them, and granted by that tap alone.
    const money = { spentUsd: 5.8, scriptEstimateUsd: 0.5, capUsd: 6 };
    const short = heldAs(frameOf(state, { rejected, ...money }, [tap(hold.key)]));
    expect(short).toMatchObject({ kind: 'budget', code: 'budget', key: 'frame-grant:script:v1:6', choices: [{ action: 'CONTINUE', label: 'Grant the frame $0.30 and write it' }], numbers: { grantUsd: 0.3 } });
    expect(frameOf(state, { rejected, ...money }, [tap(hold.key), tap(short.key, 'owner', at('2026-12-07T11:07:00.000Z'))])).toMatchObject({
      kind: 'act',
      action: { kind: 'FRAME_SCRIPT', orderVersion: 1, notes: 'Too stiff: let him joke.', grantUsd: 0.3, holdKey: short.key },
    });
    // A revision turned down while an approved script stands is held the same; one being written is only waited for.
    expect(heldAs(frameOf({ status: 'SCRIPT_DRAFT', approved }, { rejected: { ...rejected, version: 2 } }))).toMatchObject({ code: 'frame-script-rejected', key: hold.key });
    expect(frameOf({ status: 'SCRIPT_DRAFT', approved }, { rejected }, [tap(hold.key)])).toMatchObject({ kind: 'act', action: { kind: 'FRAME_SCRIPT', notes: 'Too stiff: let him joke.' } });
    expect(frameOf({ status: 'SCRIPT_DRAFT', jobs: [job('SCRIPT', 'SUCCEEDED'), job('SCRIPT', 'RUNNING')], activeJobs: ['SCRIPT'] }, { rejected })?.kind).toBe('wait');
    // Not turned down (sent back by the Judge above L0, being revised): the wait, as before.
    expect(frameOf(state)?.kind).toBe('wait');
    expect(frameOf({ status: 'SCRIPT_REVIEW', review: firstReview }, { rejected })).toMatchObject({ kind: 'hold', hold: { code: 'frame-script' } });
  });

  it("H2: a failed step of the presenter's: “Try it again” retries the failed job, at its price and within the presenter's money; nothing retries it without the tap", () => {
    const state: FrameState = { status: 'FAILED', approved, jobs: [job('SCRIPT', 'SUCCEEDED'), job('VOICE', 'FAILED')] };
    const facts = { failedFromStatus: 'VOICE_GENERATING' as const, voiceEstimateUsd: 2 };
    const hold = heldAs(frameOf(state, facts));
    expect(hold).toEqual({ kind: 'job-failed', code: 'job-failed', key: 'frame-failed:VOICE_GENERATING:job-voice-failed', message: "The frame's narration failed", choices: [{ action: 'CONTINUE', label: 'Try it again (about $2.00)' }] });
    expect(said(hold)).toMatchObject({ sentence: 'Recording the presenter’s lines stopped with an error.', choices: [{ action: 'CONTINUE', label: 'Try that step again', aboutUsd: 2 }] });
    expect(frameOf(state, facts, [tap(hold.key, DIRECTOR_ACTOR)])).toEqual({ kind: 'hold', hold });
    expect(frameOf(state, facts, [tap(hold.key)])).toEqual({ kind: 'act', action: { kind: 'FRAME_RETRY', jobId: 'job-voice-failed', step: 'narration' }, why: "the owner asked for the frame's narration to be tried again" });
    // The presenter's money is short of it ($5.20 of $6 spent, the narration reckoned at $2): the amount, then the retry.
    const money = { ...facts, spentUsd: 5.2, capUsd: 6 };
    const short = heldAs(frameOf(state, money, [tap(hold.key)]));
    expect(short).toMatchObject({ kind: 'budget', code: 'budget', key: 'frame-grant:retry:job-voice-failed:6', choices: [{ action: 'CONTINUE', label: 'Grant the frame $1.20 and try it again' }], numbers: { grantUsd: 1.2 } });
    expect(short.message).toMatch(/^Trying the frame's narration again \(about \$2\.00\) would take the frame's spend to \$7\.20, over its cap of \$6\.00/);
    expect(said(short)).toEqual({
      sentence: 'Recording the presenter’s lines costs about $2, which is $1.20 more than is left of the money set aside for the presenter’s parts. “Go on” allows $1.20 more for this one step, out of the episode’s budget, and starts it.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: allow $1.20 more for this step', aboutUsd: 2 }],
    });
    const granted = frameOf(state, money, [tap(hold.key), tap(short.key, 'owner', at('2026-12-07T11:07:00.000Z'))]);
    expect(granted).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RETRY', jobId: 'job-voice-failed', step: 'narration', grantUsd: 1.2, holdKey: short.key } });
    // A revision of the lines that failed: the SCRIPT job, at what a script is reckoned to cost.
    const revision: FrameState = { status: 'FAILED', approved, jobs: [job('SCRIPT', 'SUCCEEDED'), { ...job('SCRIPT', 'FAILED'), id: 'job-revision', error: 'boom' }] };
    const script = heldAs(frameOf(revision, { failedFromStatus: 'SCRIPT_DRAFT' }));
    expect(script).toMatchObject({ key: 'frame-failed:SCRIPT_DRAFT:job-revision', message: "The frame's script for running order v1 failed: boom", choices: [{ action: 'CONTINUE', label: 'Try it again (about $0.50)' }] });
    expect(frameOf(revision, { failedFromStatus: 'SCRIPT_DRAFT' }, [tap(script.key)])).toMatchObject({ kind: 'act', action: { kind: 'FRAME_RETRY', jobId: 'job-revision', step: 'script' } });
    // No failed job to try again: the hold stays, sends the owner to the presenter's page, and names no price.
    const none: FrameState = { status: 'FAILED', approved, jobs: [job('SCRIPT', 'SUCCEEDED')] };
    const there = heldAs(frameOf(none, facts));
    expect(there).toMatchObject({ key: 'frame-failed:VOICE_GENERATING:none', choices: [{ action: 'CONTINUE', label: 'Go on: I tried it again on its page' }] });
    expect(said(there).choices).toEqual([{ action: 'CONTINUE', label: 'Go on: I tried it again on the presenter’s page', aboutUsd: null }]);
    expect(frameOf(none, facts, [tap(there.key)])).toEqual({ kind: 'hold', hold: there });
    expect(DIRECTOR_HOLD_CODES).toContain('frame-retry-refused');
  });

  it("the holds about a failed step or turned-down lines clear themselves once the presenter's own page moved it on (frameFactsAnswered)", () => {
    const failed: HoldSpec = { kind: 'job-failed', code: 'job-failed', key: 'frame-failed:VOICE_GENERATING:job-voice-failed', message: "The frame's narration failed", choices: [] };
    const refused: HoldSpec = { kind: 'job-failed', code: 'frame-retry-refused', key: 'frame-retry-refused:job-voice-failed', message: "The frame's narration could not be tried again from here: no", choices: [] };
    const rejected: HoldSpec = { kind: 'config', code: 'frame-script-rejected', key: `frame-script-rejected:${REVIEW}`, message: 'm', choices: [] };
    for (const hold of [failed, refused]) {
      expect(frameFactsAnswered(heldBy(hold, { status: 'FAILED' }))).toBeNull();
      expect(frameFactsAnswered(heldBy(hold, { status: 'FAILED' }, { status: 'VOICE_GENERATING', activeJobs: ['VOICE'] }))).toMatchObject({ escalationId: 'esc-frame', heldAt: HELD_AT });
    }
    expect(frameFactsAnswered(heldBy(rejected, { status: 'SCRIPT_DRAFT' }))).toBeNull();
    expect(frameFactsAnswered(heldBy(rejected, { status: 'SCRIPT_DRAFT' }, { activeJobs: ['SCRIPT'] }))).toMatchObject({ escalationId: 'esc-frame' });
    expect(frameFactsAnswered(heldBy(rejected, { status: 'SCRIPT_DRAFT' }, { status: 'SCRIPT_REVIEW' }))).toMatchObject({ escalationId: 'esc-frame' });
    // Any other hold is not theirs to clear, and an episode that is not held has none.
    expect(frameFactsAnswered(heldBy({ ...failed, key: 'frame-render-failed:job-1' }, { status: 'FAILED' }, { status: 'VOICE_COMPLETE' }))).toBeNull();
    expect(frameFactsAnswered(producing({ status: 'VOICE_COMPLETE' }).snap)).toBeNull();
  });

  it('M4: the running order changed while the narration of the earlier lines waited for the owner: it is set aside and the lines are written for the new order', () => {
    // No script for the order in force and no job for one; the frame at its narration, nothing recording.
    const earlier = [{ ...job('SCRIPT', 'SUCCEEDED'), orderVersion: 0 }, job('VOICE', 'SUCCEEDED')];
    for (const status of ['VOICE_REVIEW', 'VOICE_GENERATING'] as const) {
      expect(frameOf({ status, jobs: earlier })).toMatchObject({ kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: 1, rewind: true } });
      // Above L0 the presenter's own Autopilot finishes the narration first, as before.
      expect(frameOf({ status, jobs: earlier, level: 'L1' })).toEqual({ kind: 'wait', why: "the frame's narration of its earlier script finishes before its script is written for running order v1" });
    }
    // While its lines are being recorded nothing is taken from under the recording.
    expect(frameOf({ status: 'VOICE_GENERATING', jobs: [...earlier, job('VOICE', 'RUNNING')], activeJobs: ['VOICE'] })?.kind).toBe('wait');
    // From any other status the script is written with nothing to set aside.
    const plain = frameOf({ status: 'SCRIPT_APPROVED', jobs: earlier });
    expect(plain).toMatchObject({ kind: 'act', action: { kind: 'FRAME_SCRIPT', orderVersion: 1 } });
    expect(plain?.kind === 'act' && 'rewind' in plain.action).toBe(false);
  });
});
