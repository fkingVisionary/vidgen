import { describe, expect, it } from 'vitest';
import type { Decision, DirectorCtx, EpisodeSnapshot, ResumeSnap } from '../director-ctx.ts';
import { currentRendersOf, decideWatched, loadOwnerWaits, ownerWaitsOf, STALL_LOOKS, STALL_MIN_MS, waitFingerprint, type WaitingFact } from './waiting.ts';

/** The fields of a snapshot the watch reads: an episode at ORDERING whose story K1 waits (KI-286's refused revision, say). */
function snapAt(now: Date, o: { jobs?: string[]; status?: string; resumes?: ResumeSnap[] } = {}): EpisodeSnapshot {
  return {
    now,
    episode: { status: 'ORDERING', orderVersion: 2 },
    frame: { status: 'IDEA', archived: false, activeJobs: [] },
    members: [{ projectId: 'p1', candidateKey: 'K1', title: 'K1', status: o.status ?? 'SCRIPT_APPROVED', phaseSeq: 3, archived: false, activeJobs: o.jobs ?? [], autopilotBusy: false, segmentStatus: 'PLANNED', script: { version: 1, estimatedSec: 300 } }],
    candidates: [{ key: 'K1', status: 'ACCEPTED' }],
    resumes: o.resumes ?? [],
  } as unknown as EpisodeSnapshot;
}

const WHY = "K1's script is being tightened for the runtime";
const waits = (): Decision<never> => ({ kind: 'wait', why: WHY });
const at = (min: number) => new Date(Date.UTC(2026, 11, 5, 10, min));
const fact = (snap: EpisodeSnapshot, o: Partial<WaitingFact>): WaitingFact => ({ status: 'ORDERING', why: WHY, fingerprint: waitFingerprint(snap, WHY), looks: 1, idle: true, since: at(0), at: at(0), ...o });

describe('a step\'s waits, kept and watched (stalls)', () => {
  it('passes any decision but a wait through', () => {
    const act: Decision<{ kind: 'X' }> = { kind: 'act', action: { kind: 'X' }, why: 'x' };
    expect(decideWatched(() => act, snapAt(at(0)), { inner: undefined, last: null })).toBe(act);
  });

  it('keeps the sentence once while something is in progress, and counts nothing', () => {
    const busy = snapAt(at(0), { jobs: ['SCRIPT'] });
    expect(decideWatched(waits, busy, { inner: undefined, last: null })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', why: WHY, looks: 0, idle: false } });
    // Kept already, nothing changed: a plain wait (no event).
    expect(decideWatched(waits, busy, { inner: undefined, last: fact(busy, { looks: 0, idle: false }) })).toEqual({ kind: 'wait', why: WHY });
  });

  it(`counts the looks with nothing in progress, and holds (stalled) after ${STALL_LOOKS} looks and ${STALL_MIN_MS / 60_000} min`, () => {
    const s0 = snapAt(at(0));
    expect(decideWatched(waits, s0, { inner: undefined, last: null })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 1, idle: true, since: at(0).toISOString() } });
    const s1 = snapAt(at(1));
    expect(decideWatched(waits, s1, { inner: undefined, last: fact(s1, { looks: 3 }) })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 4, since: at(0).toISOString() } });
    // Enough looks, not long enough: nothing more is kept.
    expect(decideWatched(waits, s1, { inner: undefined, last: fact(s1, { looks: STALL_LOOKS }) })).toEqual({ kind: 'wait', why: WHY });
    // Enough of both: the owner is told what the step waits for.
    const s5 = snapAt(at(5));
    const d = decideWatched(waits, s5, { inner: undefined, last: fact(s5, { looks: STALL_LOOKS }) });
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', code: 'stalled', numbers: { looks: STALL_LOOKS + 1, minutes: 5 } } });
    expect((d as { hold: { message: string } }).hold.message).toBe(`The episode has waited 5 min in ORDERING (${STALL_LOOKS + 1} looks) with nothing running and nothing changed: ${WHY}. Look at what it waits for (a hold or a stopped job on that project), then go on`);
  });

  it('starts the count again when the facts change, and after the owner goes on from a stalled hold', () => {
    const before = snapAt(at(5));
    const moved = snapAt(at(5), { status: 'SCRIPT_DRAFT' });
    expect(decideWatched(waits, moved, { inner: undefined, last: fact(before, { looks: STALL_LOOKS }) })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 1, since: at(5).toISOString() } });
    const resumed = snapAt(at(6), { resumes: [{ id: 'r', action: 'CONTINUE', escalationKey: 'director-stalled:x', candidateKey: null, kind: 'job-failed', code: 'stalled', createdAt: at(5) } as ResumeSnap] });
    expect(decideWatched(waits, resumed, { inner: undefined, last: fact(resumed, { looks: STALL_LOOKS, at: at(4) }) })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 1, since: at(6).toISOString() } });
  });
});

/** A story of the episode, in one of its slots (accepted), with nothing of its own running and no Autopilot acting. */
const story = (key: string, status: string, o: Record<string, unknown> = {}) => ({ projectId: `p-${key}`, candidateId: `c-${key}`, candidateKey: key, title: key, status, failedFromStatus: null, phaseSeq: 1, archived: false, activeJobs: [] as string[], autopilotBusy: false, segmentStatus: null as string | null, ...o });

/** An episode at `status` with these stories (`standby`: keys whose candidate waits on standby; `first`: the story made one story first). */
function episodeAt(status: string, members: ReturnType<typeof story>[], o: { now?: Date; standby?: string[]; first?: string; rest?: boolean } = {}): EpisodeSnapshot {
  return {
    now: o.now ?? at(0),
    episode: { status, orderVersion: 1, channelId: 'ch', oneStoryFirst: o.first !== undefined, firstStoryProjectId: o.first ?? null, restStartedAt: o.rest ? at(0) : null },
    frame: { status: 'IDEA', archived: false, activeJobs: [] },
    members,
    candidates: members.map((m) => ({ id: m.candidateId, key: m.candidateKey, status: o.standby?.includes(m.candidateKey) ? 'STANDBY' : 'ACCEPTED' })),
    resumes: [],
  } as unknown as EpisodeSnapshot;
}

/** A Director's context whose channel reads so (null: none), with these newest-first renders (of an approved storyboard unless they say). */
function ctxOf(channel: { status: string; autonomyLevel: string } | null, o: { renders?: { projectId: string; status: string; storyboard?: { status: string } }[]; autopilotEnabled?: boolean } = {}): DirectorCtx {
  return {
    deps: { autopilotEnabled: o.autopilotEnabled },
    db: { channel: { findUnique: async () => channel }, animationRender: { findMany: async () => (o.renders ?? []).map((r) => ({ storyboard: { status: 'APPROVED' }, ...r })) } },
  } as unknown as DirectorCtx;
}

describe("KI-656: a story waiting for its owner's step is theirs, never a stall", () => {
  it("reads the stories whose lane says their owner's step, as the episode's page says it", () => {
    const narrating = episodeAt(
      'NARRATING',
      [
        story('K1', 'VOICE_REVIEW', { segmentStatus: 'PLANNED' }),
        story('K2', 'SCRIPT_APPROVED', { segmentStatus: 'PLANNED' }),
        story('K3', 'VOICE_GENERATING', { segmentStatus: 'PLANNED', activeJobs: ['VOICE'] }),
        story('K4', 'VOICE_COMPLETE', { segmentStatus: 'PLANNED' }),
        story('K5', 'FAILED', { failedFromStatus: 'VOICE_GENERATING', segmentStatus: 'PLANNED' }),
        story('K6', 'VOICE_REVIEW', { segmentStatus: 'PLANNED', archived: true }),
        story('K7', 'VOICE_REVIEW', { segmentStatus: 'PLANNED', autopilotBusy: true }),
        story('K8', 'VOICE_REVIEW', { segmentStatus: 'PLANNED' }),
      ],
      { standby: ['K8'] },
    );
    // Its narration to approve, its narration to start, a failed narration to try again (KI-658); not one being voiced,
    // one waiting for the running time check, an archived one, one its Autopilot acts on, or one on standby.
    expect(ownerWaitsOf(narrating)).toEqual(['K1', 'K2', 'K5']);
    // The episode's planned waits stay: an approved script waits for the running order, unless it is the story made
    // ahead of the others (one story first), until "Make the rest".
    const ordering = (o: { first?: string; rest?: boolean }) => episodeAt('ORDERING', [story('K1', 'SCRIPT_APPROVED'), story('K2', 'SCRIPT_REVIEW')], o);
    expect(ownerWaitsOf(ordering({}))).toEqual(['K2']);
    expect(ownerWaitsOf(ordering({ first: 'p-K1' }))).toEqual(['K1', 'K2']);
    expect(ownerWaitsOf(ordering({ first: 'p-K1', rest: true }))).toEqual(['K2']);
  });

  it('reads a story at its approved storyboard by its newest render, one render at a time', () => {
    const producing = episodeAt('PRODUCING', [story('K1', 'STORYBOARD_APPROVED', { segmentStatus: 'PLANNED' }), story('K2', 'STORYBOARD_REVIEW', { segmentStatus: 'PLANNED' })]);
    // No render yet: its animation to start; its storyboard to approve.
    expect(ownerWaitsOf(producing)).toEqual(['K1', 'K2']);
    // Rendered: the Judge has it, then the episode's hold asks the owner. Failed: theirs to start again (KI-658).
    expect(ownerWaitsOf(producing, new Map([['p-K1', 'SUCCEEDED']]))).toEqual(['K2']);
    expect(ownerWaitsOf(producing, new Map([['p-K1', 'FAILED']]))).toEqual(['K1', 'K2']);
    // KI-937: another story animated now does not take the owner's step away (theirs is not refused: it waits in the queue).
    const two = episodeAt('PRODUCING', [story('K1', 'STORYBOARD_APPROVED', { segmentStatus: 'PLANNED' }), story('K2', 'STORYBOARD_APPROVED', { segmentStatus: 'PLANNED' })]);
    expect(ownerWaitsOf(two, new Map([['p-K2', 'RUNNING']]))).toEqual(['K1']);
    expect(ownerWaitsOf(two, new Map([['p-K2', 'RUNNING'], ['p-K1', 'QUEUED']]))).toEqual([]);
  });

  it('keeps the wait while a story waits for its owner, for hours, and never holds the episode as stalled', () => {
    const s0 = episodeAt('NARRATING', [story('K1', 'VOICE_REVIEW', { segmentStatus: 'PLANNED' })]);
    const owner = ownerWaitsOf(s0);
    expect(decideWatched(waits, s0, { inner: undefined, last: null, owner })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', why: WHY, looks: 0, idle: false, owner: ['K1'] } });
    // Kept already, nothing changed: a plain wait.
    expect(decideWatched(waits, s0, { inner: undefined, last: fact(s0, { status: 'NARRATING', looks: 0, idle: false }), owner })).toEqual({ kind: 'wait', why: WHY });
    // Hours on, after a count that holds the episode where the Autopilot moves the stories (L1): no hold, no count.
    const late = episodeAt('NARRATING', [story('K1', 'VOICE_REVIEW', { segmentStatus: 'PLANNED' })], { now: at(300) });
    const counted = fact(late, { status: 'NARRATING', looks: STALL_LOOKS });
    expect(decideWatched(waits, late, { inner: undefined, last: counted, owner })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 0, idle: false, owner: ['K1'] } });
    expect(decideWatched(waits, late, { inner: undefined, last: counted })).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', code: 'stalled' } });
    expect(decideWatched(waits, late, { inner: undefined, last: counted, owner: [] })).toMatchObject({ kind: 'hold', hold: { code: 'stalled' } });
    // Its step taken and nothing in progress: the count starts from one.
    const taken = episodeAt('NARRATING', [story('K1', 'VOICE_COMPLETE', { segmentStatus: 'PLANNED' })], { now: at(301) });
    expect(ownerWaitsOf(taken)).toEqual([]);
    expect(decideWatched(waits, taken, { inner: undefined, last: fact(late, { status: 'NARRATING', looks: 0, idle: false }), owner: [] })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 1, idle: true, since: at(301).toISOString() } });
  });

  it('reads them only where nobody but the owner moves the stories on: the channel active at L0, or the Autopilot off', async () => {
    const s = episodeAt('PRODUCING', [story('K1', 'STORYBOARD_APPROVED', { segmentStatus: 'PLANNED' }), story('K2', 'VISUAL_PLANNING', { segmentStatus: 'PLANNED' })]);
    expect(await loadOwnerWaits(ctxOf({ status: 'ACTIVE', autonomyLevel: 'L0' }), s)).toEqual(['K1', 'K2']);
    expect(await loadOwnerWaits(ctxOf({ status: 'ACTIVE', autonomyLevel: 'L0' }, { autopilotEnabled: true }), s)).toEqual(['K1', 'K2']);
    for (const level of ['L1', 'L2', 'L3']) expect(await loadOwnerWaits(ctxOf({ status: 'ACTIVE', autonomyLevel: level }), s)).toEqual([]);
    expect(await loadOwnerWaits(ctxOf({ status: 'ACTIVE', autonomyLevel: 'L1' }, { autopilotEnabled: false }), s)).toEqual(['K1', 'K2']);
    expect(await loadOwnerWaits(ctxOf({ status: 'PAUSED', autonomyLevel: 'L0' }), s)).toEqual([]);
    expect(await loadOwnerWaits(ctxOf(null), s)).toEqual([]);
    // The newest render counts (they come newest first).
    const renders = [
      { projectId: 'p-K1', status: 'SUCCEEDED' },
      { projectId: 'p-K1', status: 'FAILED' },
    ];
    expect(await loadOwnerWaits(ctxOf({ status: 'ACTIVE', autonomyLevel: 'L0' }, { renders }), s)).toEqual(['K2']);
  });

  it("KI-659: a render of a storyboard since replaced is not the story's: the story waits for its owner to start the new one", async () => {
    const L0 = { status: 'ACTIVE', autonomyLevel: 'L0' };
    // The pilot's story 1: made first, rendered, then voiced and planned again; the new storyboard approved (the one
    // its render was made of superseded), nothing rendered of it yet.
    const s = episodeAt('SCRIPTING', [story('K1', 'STORYBOARD_APPROVED')], { first: 'p-K1' });
    const old = { projectId: 'p-K1', status: 'SUCCEEDED', storyboard: { status: 'SUPERSEDED' } };
    expect(await loadOwnerWaits(ctxOf(L0, { renders: [old] }), s)).toEqual(['K1']);
    // Before KI-659 the old render counted: the Judge seemed to have it, and the wait was counted towards a stall.
    expect(ownerWaitsOf(s, new Map([['p-K1', 'SUCCEEDED']]))).toEqual([]);
    // The new render queued, running or finished is the story's own again; one that failed is its owner's to start
    // again (KI-658).
    for (const status of ['QUEUED', 'RUNNING', 'SUCCEEDED']) expect(await loadOwnerWaits(ctxOf(L0, { renders: [{ projectId: 'p-K1', status }, old] }), s)).toEqual([]);
    expect(await loadOwnerWaits(ctxOf(L0, { renders: [{ projectId: 'p-K1', status: 'FAILED' }, old] }), s)).toEqual(['K1']);
    // In production, with a story still being planned beside it.
    const p = episodeAt('PRODUCING', [story('K1', 'STORYBOARD_APPROVED', { segmentStatus: 'PLANNED' }), story('K2', 'VISUAL_PLANNING', { segmentStatus: 'PLANNED' })]);
    expect(await loadOwnerWaits(ctxOf(L0, { renders: [old] }), p)).toEqual(['K1', 'K2']);
    // Each story's newest render counts, while its storyboard is still approved.
    expect(
      currentRendersOf([
        { projectId: 'a', status: 'SUCCEEDED', approved: false },
        { projectId: 'a', status: 'FAILED', approved: true },
        { projectId: 'b', status: 'RUNNING', approved: true },
        { projectId: 'b', status: 'SUCCEEDED', approved: true },
      ]),
    ).toEqual(new Map([['b', 'RUNNING']]));
  });
});
