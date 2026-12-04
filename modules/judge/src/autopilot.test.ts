import { EPISODE_CANDIDATE_STATUSES, EPISODE_STATUSES, JUDGE_GATES, PROJECT_STATUSES, type EpisodeCandidateStatus, type EpisodeStatus, type ProjectStatus } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { APPROVAL_GATE_OF, AUTOPILOT_LEASE_SECONDS, ESCALATION_CODES, GATE_OF_STATUS, HUMAN_GATES, gateOf, memberCapUsd, memberHold, memberOut, type MemberState } from './autopilot.ts';
import { belowFloor, runtimeFloorSec } from './episodes/runtime.ts';

/**
 * The Autopilot's episode rules, the pure part (docs/design/ANTHOLOGY_EPISODES.md §6.4): which gate a status is
 * decided at, which approval a PASS records, when a member of an episode waits, the runtime floor, a member's cap.
 * What the Autopilot does with them is tested against the database (apps/api/src/autopilot-episode.int.test.ts).
 */

/** Say What?'s format, as far as the floor reads it: stories of 4 to 6 minutes. */
const ANTHOLOGY = { stories: { min: 4, max: 6, minutesEach: { min: 4, max: 6 } }, totalMinutes: { min: 22, max: 26 } };

describe('gateOf: the gate a status is decided at', () => {
  it('is the single film\'s table for a film and for an episode\'s frame, status by status', () => {
    for (const status of PROJECT_STATUSES) {
      expect(gateOf(status, 'FILM'), status).toBe(GATE_OF_STATUS[status]);
      expect(gateOf(status, 'EPISODE_FRAME'), status).toBe(GATE_OF_STATUS[status]);
    }
    // The table itself, frozen: a film's gates are what they were before episodes.
    expect(GATE_OF_STATUS).toEqual({ RESEARCH_REVIEW: 'RESEARCH', STORY_SELECTION: 'STORY_SELECTION', STORY_REVIEW: 'STORY', SCRIPT_REVIEW: 'SCRIPT', VOICE_REVIEW: 'VOICE', STORYBOARD_REVIEW: 'STORYBOARD' });
    expect(HUMAN_GATES).toEqual(['RESEARCH']);
  });

  it("decides a story's research at COMMISSION, and every other status of a story as a film's", () => {
    expect(gateOf('RESEARCH_REVIEW', 'EPISODE_STORY')).toBe('COMMISSION');
    for (const status of PROJECT_STATUSES.filter((s) => s !== 'RESEARCH_REVIEW')) expect(gateOf(status, 'EPISODE_STORY'), status).toBe(GATE_OF_STATUS[status]);
    // COMMISSION is the Judge's, never a person's gate at L1.
    expect(HUMAN_GATES).not.toContain('COMMISSION');
  });
});

describe('APPROVAL_GATE_OF: the approval a PASS records', () => {
  it("maps every gate a film had to the approval it always recorded, a commission to the story's research approval, and the rest to none", () => {
    expect(APPROVAL_GATE_OF).toEqual({
      // As before (the cast `gate as ApprovalGate` did the same for these five).
      RESEARCH: 'RESEARCH',
      STORY: 'STORY',
      SCRIPT: 'SCRIPT',
      VOICE: 'VOICE',
      STORYBOARD: 'STORYBOARD',
      // The selection starts the architecture; a finished render is Gate 2.
      STORY_SELECTION: null,
      ANIMATION: null,
      // New with episodes.
      COMMISSION: 'RESEARCH',
      EPISODE: null,
      EPISODE_FINAL: null,
    });
    expect(Object.keys(APPROVAL_GATE_OF).sort()).toEqual([...JUDGE_GATES].sort());
  });
});

describe('memberHold: when a member of an episode starts nothing', () => {
  const member = (o: Partial<MemberState> & { status: ProjectStatus }): MemberState => ({ kind: 'EPISODE_STORY', episode: { status: 'SCRIPTING' }, candidate: { status: 'ACCEPTED' }, ...o });
  const BEFORE_NARRATING: EpisodeStatus[] = ['PITCHING', 'PITCHED', 'COMMISSIONING', 'SCRIPTING', 'ORDERING'];
  const OVER: EpisodeStatus[] = ['DENIED', 'REJECTED', 'CANCELLED'];

  it('never holds a single film, whatever its status', () => {
    for (const status of PROJECT_STATUSES) expect(memberHold({ kind: 'FILM', status, episode: null, candidate: null }), status).toBeNull();
  });

  it("holds a story's approved script until the running order has passed (the episode narrates)", () => {
    for (const status of BEFORE_NARRATING) {
      expect(memberHold(member({ status: 'SCRIPT_APPROVED', episode: { status } })), status).toMatch(/stories are narrated once the running order has passed/);
    }
    for (const status of EPISODE_STATUSES.filter((s) => !BEFORE_NARRATING.includes(s) && !OVER.includes(s))) {
      expect(memberHold(member({ status: 'SCRIPT_APPROVED', episode: { status } })), status).toBeNull();
    }
  });

  it('holds a standby at its approved script even while the episode narrates: it is narrated only if the episode needs it', () => {
    expect(memberHold(member({ status: 'SCRIPT_APPROVED', episode: { status: 'NARRATING' }, candidate: { status: 'STANDBY' } }))).toMatch(/standby/);
    expect(memberHold(member({ status: 'SCRIPT_APPROVED', episode: { status: 'PRODUCING' }, candidate: { status: 'STANDBY' } }))).toMatch(/standby/);
    // A standby is researched, architected and scripted like any commissioned story.
    for (const status of ['RESEARCH_COMPLETE', 'STORY_APPROVED'] as const) expect(memberHold(member({ status, candidate: { status: 'STANDBY' } }))).toBeNull();
  });

  it('holds a narrated story until the measured runtime is checked (the episode produces): no storyboard or render money before', () => {
    for (const status of [...BEFORE_NARRATING, 'NARRATING'] as EpisodeStatus[]) {
      expect(memberHold(member({ status: 'VOICE_COMPLETE', episode: { status } })), status).toMatch(/the storyboard waits for the measured runtime/);
    }
    expect(memberHold(member({ status: 'VOICE_COMPLETE', episode: { status: 'PRODUCING' } }))).toBeNull();
    expect(memberHold(member({ status: 'STORYBOARD_APPROVED', episode: { status: 'PRODUCING' } }))).toBeNull();
  });

  it('holds nothing before the script is approved: research, mining, architecture and script run while the episode commissions', () => {
    for (const status of ['RESEARCH_COMPLETE', 'STORY_APPROVED'] as const) {
      for (const episode of ['COMMISSIONING', 'SCRIPTING', 'ORDERING'] as const) expect(memberHold(member({ status, episode: { status: episode } })), `${status} in ${episode}`).toBeNull();
    }
  });

  it('holds every member of an episode that is over, and a story whose candidate is not in the episode any more', () => {
    for (const status of OVER) {
      expect(memberHold(member({ status: 'STORY_APPROVED', episode: { status } }))).toBe(`its episode is ${status.toLowerCase()}`);
      expect(memberHold({ kind: 'EPISODE_FRAME', status: 'SCRIPT_APPROVED', episode: { status }, candidate: null })).toBe(`its episode is ${status.toLowerCase()}`);
    }
    const out: EpisodeCandidateStatus[] = ['RESERVE', 'REJECTED', 'DROPPED', 'UNUSED'];
    for (const status of out) expect(memberHold(member({ status: 'STORY_APPROVED', candidate: { status } })), status).toMatch(/not in the episode$/);
    for (const status of EPISODE_CANDIDATE_STATUSES.filter((s) => !out.includes(s))) expect(memberHold(member({ status: 'STORY_APPROVED', candidate: { status } })), status).toBeNull();
  });

  it('memberOut is the part that holds everywhere, at a gate too: an episode that is gone or over, a candidate that is out; never a status', () => {
    expect(memberOut({ kind: 'FILM', episode: null, candidate: null })).toBeNull();
    expect(memberOut({ kind: 'EPISODE_STORY', episode: null, candidate: null })).toBe('its episode cannot be found');
    for (const status of OVER) {
      expect(memberOut({ kind: 'EPISODE_STORY', episode: { status }, candidate: { status: 'ACCEPTED' } })).toBe(`its episode is ${status.toLowerCase()}`);
      expect(memberOut({ kind: 'EPISODE_FRAME', episode: { status }, candidate: null })).toBe(`its episode is ${status.toLowerCase()}`);
    }
    expect(memberOut({ kind: 'EPISODE_STORY', episode: { status: 'COMMISSIONING' }, candidate: { status: 'RESERVE' } })).toBe('its candidate is in reserve, not in the episode');
    expect(memberOut({ kind: 'EPISODE_STORY', episode: { status: 'COMMISSIONING' }, candidate: { status: 'DROPPED' } })).toBe('its candidate is dropped, not in the episode');
    // What waits for its episode is not out: it is judged at its gates like any story.
    for (const status of EPISODE_STATUSES.filter((x) => !OVER.includes(x))) expect(memberOut({ kind: 'EPISODE_STORY', episode: { status }, candidate: { status: 'STANDBY' } }), status).toBeNull();
    // memberHold says the same wherever the member stands.
    for (const status of PROJECT_STATUSES) expect(memberHold(member({ status, episode: { status: 'CANCELLED' } })), status).toBe('its episode is cancelled');
  });

  it("never holds the frame for its stories' reasons: its script is narrated as soon as it is approved", () => {
    for (const episode of ['ORDERING', 'NARRATING', 'PRODUCING', 'ASSEMBLING'] as const) {
      expect(memberHold({ kind: 'EPISODE_FRAME', status: 'SCRIPT_APPROVED', episode: { status: episode }, candidate: null })).toBeNull();
      expect(memberHold({ kind: 'EPISODE_FRAME', status: 'VOICE_COMPLETE', episode: { status: episode }, candidate: null })).toBeNull();
    }
  });

  it('holds a member whose episode cannot be found (the one hold a person is told of)', () => {
    expect(memberHold({ kind: 'EPISODE_STORY', status: 'STORY_APPROVED', episode: null, candidate: null })).toBe('its episode cannot be found');
    expect(memberHold({ kind: 'EPISODE_FRAME', status: 'SCRIPT_APPROVED', episode: null, candidate: null })).toBe('its episode cannot be found');
  });
});

describe('belowFloor: a story estimated under 90% of the format\'s shortest story', () => {
  it('puts the floor at 216 seconds for stories of 4 to 6 minutes', () => {
    expect(runtimeFloorSec(ANTHOLOGY)).toBe(216);
    expect(runtimeFloorSec({ stories: { min: 3, max: 5, minutesEach: { min: 5, max: 7 } }, totalMinutes: { min: 22, max: 30 } })).toBe(270);
  });

  it('is true under the floor, false at it and above', () => {
    const story = { kind: 'EPISODE_STORY' as const };
    expect(belowFloor(story, { estimatedDurationSec: 215.9 }, ANTHOLOGY)).toBe(true);
    expect(belowFloor(story, { estimatedDurationSec: 180 }, ANTHOLOGY)).toBe(true);
    expect(belowFloor(story, { estimatedDurationSec: 216 }, ANTHOLOGY)).toBe(false);
    expect(belowFloor(story, { estimatedDurationSec: 300 }, ANTHOLOGY)).toBe(false);
  });

  it('is never true for a film or the frame, or for an artifact with no estimate', () => {
    expect(belowFloor({ kind: 'FILM' }, { estimatedDurationSec: 10 }, ANTHOLOGY)).toBe(false);
    expect(belowFloor({ kind: 'EPISODE_FRAME' }, { estimatedDurationSec: 10 }, ANTHOLOGY)).toBe(false);
    expect(belowFloor({ kind: 'EPISODE_STORY' }, { estimatedDurationSec: null }, ANTHOLOGY)).toBe(false);
  });
});

describe("a member's cap, the lease and the escalation codes", () => {
  it("is the episode's snapshotted cap per story for a story, and the frame's reserve of $6 for the frame", () => {
    expect(memberCapUsd('EPISODE_STORY', { storyCapUsd: 6.5 })).toBe(6.5);
    expect(memberCapUsd('EPISODE_FRAME', { storyCapUsd: 6.5 })).toBe(6);
  });

  it('holds a lease for ten minutes without renewal', () => {
    expect(AUTOPILOT_LEASE_SECONDS).toBe(600);
  });

  it('gives every escalation one of a closed list of short, stable codes', () => {
    expect(new Set(ESCALATION_CODES).size).toBe(ESCALATION_CODES.length);
    for (const code of ESCALATION_CODES) expect(code).toMatch(/^[a-z]+(-[a-z]+)*$/);
    expect(ESCALATION_CODES).toEqual(expect.arrayContaining(['budget', 'config', 'judge-unavailable', 'rounds-exhausted', 'hold', 'pronunciation']));
  });
});
