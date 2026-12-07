import { OWNER_HOLD_WORDS, frameHoldStepOf, ownerHold, type AutonomyLevel, type ProjectStatus } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { memberSnap, snapshotOf } from '../../../../test/fixtures/episode-director.ts';
import { DIRECTOR_HOLD_CODES, type EpisodeSnapshot, type HoldSpec } from './director-ctx.ts';
import type { ProductionView } from './production-facts.ts';
import { frameStepAnswered, frameStepKey, frameStepMovedOn, frameStepOfKey, type FrameNarration } from './steps/frame-l0.ts';
import { advisedRenderHold, decideFrame, decideProducing, type AdvisedRender, type FrameFacts, type FrameJobFact, type ProducingExtra } from './steps/producing.ts';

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
    expect(said(hold)).toEqual({ sentence: OWNER_HOLD_WORDS.frameScript, details: hold.message, choices: [] });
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
