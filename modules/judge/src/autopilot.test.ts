import { EPISODE_CANDIDATE_STATUSES, EPISODE_STATUSES, JUDGE_GATES, PROJECT_STATUSES, type EpisodeCandidateStatus, type EpisodeStatus, type ProjectStatus } from '@docengine/core';
import type { Judgement, Project } from '@docengine/database';
import { describe, expect, it, vi } from 'vitest';
import { APPROVAL_GATE_OF, AUTOPILOT_LEASE_SECONDS, Autopilot, ESCALATION_CODES, GATE_OF_STATUS, HUMAN_GATES, escalationSaid, gateOf, memberCapUsd, memberHold, memberOut, renderFaultsMessage, reusesAdvice, type AutopilotDeps, type MemberState } from './autopilot.ts';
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
    expect(ESCALATION_CODES).toEqual(expect.arrayContaining(['budget', 'config', 'judge-unavailable', 'rounds-exhausted', 'render-faults', 'hold', 'pronunciation']));
  });
});

describe('a finished render is never rendered again on its own (the channel owner, 2026-12-07)', () => {
  const FIXES = [
    { instruction: "PEOPLE: nobody is on screen of its 3.5 s: stage the story's people in it", target: 'SH002' },
    { instruction: 'Ground the clog in SH005 on the table', target: 'SH005' },
    { instruction: 'The mix breaks the level rule: a cue is too loud', target: '*' },
  ];
  const SHOTS = 'Watch those shots and decide whether to keep the render or re-plan them in the storyboard';

  it('tells the owner what the Judge found, each fix with its shot, and what to decide', () => {
    const label = 'the animated render of storyboard v3 (render 1)';
    expect(renderFaultsMessage(label, FIXES, 'not used')).toBe(
      `Judge found faults in ${label}. A finished render is not rendered again on its own, so they are yours to decide: SH002: PEOPLE: nobody is on screen of its 3.5 s: stage the story's people in it · Ground the clog in SH005 on the table · The mix breaks the level rule: a cue is too loud. ${SHOTS}`,
    );
    // No fixes: the judgement's summary (its own full stop not doubled), and the render as a whole.
    expect(renderFaultsMessage(label, [], 'The pacing drags in the middle.')).toBe(
      `Judge found faults in ${label}. A finished render is not rendered again on its own, so they are yours to decide: The pacing drags in the middle. Watch the render and decide whether to keep it or re-plan it in the storyboard`,
    );
    // Within what the episode's hold shows of it, the decision whole.
    const long = renderFaultsMessage(label, Array.from({ length: 20 }, (_, i) => ({ instruction: 'y'.repeat(1500), target: `SH${100 + i}` })), '');
    expect(long.length).toBeLessThanOrEqual(1200);
    expect(long.endsWith(`…. ${SHOTS}`)).toBe(true);
    expect(long).not.toMatch(/rendered it again|the limit is/);
  });

  /** A project at its render: one finished render of storyboard v3, a stand-in database that records what is written. */
  function standIn(project: Partial<Project>, stored: Partial<Judgement> | null, judged: Partial<Judgement> | null = null) {
    const events: { data: Record<string, unknown>; message: string }[] = [];
    // The Judge records what it decides: the next look finds it.
    let saved = stored;
    const db = {
      storyboard: { findFirst: async () => ({ id: 'sb-1', version: 3 }) },
      animationRender: {
        findMany: async () => [{ id: 'r-1', status: 'SUCCEEDED', job: { status: 'SUCCEEDED', error: null, attempts: 1, input: {} } }],
        findFirst: async () => ({ id: 'r-1', storyboardId: 'sb-1', storyboardVersion: 3, createdAt: new Date('2026-12-07T10:00:00Z'), report: {}, spec: {} }),
        count: async () => 1,
      },
      judgement: { findFirst: async () => saved },
      projectEvent: {
        findMany: async ({ where }: { where: { data: { equals: string } } }) => events.filter((e) => e.data.judgementId === where.data.equals).map((e) => ({ data: e.data })),
        create: async ({ data }: { data: { data: Record<string, unknown>; message: string } }) => {
          events.push(data);
          return { id: `ev-${events.length}` };
        },
      },
    };
    const animation = { render: vi.fn(async () => Promise.reject(new Error('no new render'))), estimate: vi.fn(async () => Promise.reject(new Error('no new render'))) };
    const judge = {
      judge: vi.fn(async () => {
        saved = judged;
        return { judgement: judged };
      }),
    };
    const autopilot = new Autopilot({ db, judge, animation, projects: {}, voice: {}, storyboards: {}, config: { enabled: true, capUsd: 15, animationCeilingUsd: 5 } } as unknown as AutopilotDeps);
    const ctx = { project: { id: 'p-1', slug: 'film', kind: 'FILM', status: 'STORYBOARD_APPROVED', episodeId: null, phaseSeq: 1, statusChangedAt: new Date('2026-12-07T09:00:00Z'), ...project }, channel: null, level: 'L1', episode: null, candidate: null };
    // The render step as the Autopilot takes it at every look (private: the focused path, no lease or project to load).
    const look = () => (autopilot as unknown as { startRender(c: typeof ctx): Promise<false> }).startRender(ctx);
    return { events, animation, judge, look };
  }
  const sendBack = (id: string): Partial<Judgement> => ({ id, projectId: 'p-1', gate: 'ANIMATION', artifactId: 'r-1', verdict: 'SEND_BACK', summary: 'Two shots break the staging rules', score: 5.2, fixes: FIXES, risks: [] });

  it("a send-back the model gives: escalated to the owner with its fixes listed (render-faults), never animation.render", async () => {
    const { events, animation, judge, look } = standIn({}, null, sendBack('j-model'));
    expect(await look()).toBe(false);
    expect(judge.judge).toHaveBeenCalledTimes(1);
    expect(animation.render).not.toHaveBeenCalled();
    expect(animation.estimate).not.toHaveBeenCalled();
    expect(events).toHaveLength(1);
    expect(events[0]!.data).toMatchObject({ action: 'ESCALATED', gate: 'ANIMATION', judgementId: 'j-model', code: 'render-faults', level: 'L1' });
    expect(events[0]!.message).toBe(renderFaultsMessage('the animated render of storyboard v3 (render 1)', FIXES, 'Two shots break the staging rules'));
    expect(events[0]!.message).toContain("SH002: PEOPLE: nobody is on screen of its 3.5 s: stage the story's people in it");
    expect(events[0]!.message).toContain('Ground the clog in SH005 on the table');
    // Looked at again: the judgement is acted on, nothing more is written and nothing is rendered.
    expect(await look()).toBe(false);
    expect(events).toHaveLength(1);
    expect(judge.judge).toHaveBeenCalledTimes(1);
    expect(animation.render).not.toHaveBeenCalled();
  });

  it("a send-back stored before the owner's decision, a story's too: escalated the same way, the episode's render turn never taken", async () => {
    for (const project of [{}, { kind: 'EPISODE_STORY', episodeId: 'ep-1' }] as Partial<Project>[]) {
      const { events, animation, judge, look } = standIn(project, sendBack('j-stored'));
      expect(await look()).toBe(false);
      expect(judge.judge).not.toHaveBeenCalled();
      expect(animation.render).not.toHaveBeenCalled();
      expect(animation.estimate).not.toHaveBeenCalled();
      expect(events.map((e) => [e.data.action, e.data.code])).toEqual([['ESCALATED', 'render-faults']]);
      expect(events.map((e) => e.data.action)).not.toContain('SENT_BACK');
    }
  });
});

describe('reusesAdvice: a verdict that only advised is never the one the Autopilot acts on (KI-910)', () => {
  it('while the Autopilot decides, advice is judged again at every gate but a finished render', () => {
    for (const gate of JUDGE_GATES) expect(reusesAdvice(gate, true), gate).toBe(gate === 'ANIMATION');
  });

  it('with the kill switch off it acts on nothing, so the advice already given is not asked for twice', () => {
    for (const gate of JUDGE_GATES) expect(reusesAdvice(gate, false), gate).toBe(true);
  });
});

describe("escalationSaid: an escalation's reason on the activity line (KI-910)", () => {
  it("a pre-check's list of what the render left is said whole; the model's own prose keeps its 600 characters", () => {
    const faults = Array.from({ length: 14 }, (_, i) => `the people rule still broken in shot SH${String(i + 1).padStart(3, '0')} (nobody is on screen of its 3.5 s)`);
    const summary = `The render fixed what it could while it was made; these are left: ${faults.join('; ')}. Watch those shots and decide whether to keep the render or re-plan them in the storyboard`;
    expect(summary.length).toBeGreaterThan(1200);
    expect(summary.length).toBeLessThanOrEqual(1800);
    expect(escalationSaid({ summary, precheck: true })).toBe(summary);
    const cut = escalationSaid({ summary, precheck: false });
    expect(cut).toHaveLength(600);
    expect(cut.endsWith('…')).toBe(true);
    // A pre-check's summary is never longer than its own bound; one that were is still bounded here.
    expect(escalationSaid({ summary: 'x'.repeat(4000), precheck: true })).toHaveLength(1800);
  });
});
