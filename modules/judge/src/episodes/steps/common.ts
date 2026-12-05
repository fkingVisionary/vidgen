import { JUDGE_GATE_LABELS, statusIndex, type EpisodeHoldChoice, type EpisodeHoldKind, type EpisodeResumeAction, type EpisodeStatus } from '@docengine/core';
import type { AutopilotEscalationSnap, EpisodeSnapshot, HoldSpec, MemberSnap, ResumeSnap } from '../director-ctx.ts';

/**
 * What the handlers share: the holds every status can need (nothing can start, the budget cannot be read) and the
 * owner's answers to them.
 */

/** The owner's "go on as things stand" (after a fix made elsewhere). */
export const CONTINUE: EpisodeHoldChoice = { action: 'CONTINUE', label: 'Go on: I have fixed it' };

/** Nothing new can start on the episode's projects (a channel paused or archived, a project archived): the owner's. */
export function cannotStartHold(why: string, what: string): HoldSpec {
  return { kind: 'config', code: 'cannot-start', key: `cannot-start:${what}:${why.slice(0, 120)}`, message: `The Director cannot start ${what}: ${why}`, choices: [{ action: 'CONTINUE', label: 'Go on: it can start now' }] };
}

/** The episode's budget cannot be read (a grant on its frame project does not read as one): nothing is committed until it is repaired. */
export function unreadableBudgetHold(problem: string): HoldSpec {
  return { kind: 'config', code: 'config', key: `budget-unreadable:${problem.slice(0, 200)}`, message: `The episode's budget cannot be read (${problem}): nothing is committed until the grant is repaired`, choices: [{ action: 'CONTINUE', label: 'Go on: the grant is repaired' }] };
}

/** The channel's status, when it is not active: nothing new starts on the episode (null: it is active). */
export function channelRefusal(snap: Pick<EpisodeSnapshot, 'episode'>): string | null {
  const { channel } = snap.episode;
  return channel.status === 'ACTIVE' ? null : `${channel.name} is ${channel.status.toLowerCase()}: nothing new starts in it until it is active again`;
}

/**
 * The owner's newest answer to the hold escalated with `key` (null: that hold was never answered), and with `action`
 * only that choice. An answer to another hold never counts: "hold until the owner says go on, then act" asks about
 * its own key.
 */
export function resumedFor(snap: Pick<EpisodeSnapshot, 'resumes'>, key: string, action?: EpisodeResumeAction): ResumeSnap | null {
  return snap.resumes.filter((r) => r.escalationKey === key && (!action || r.action === action)).at(-1) ?? null;
}

/** Where a rendered story's project is at least (its render's status): one in a RENDERED segment earlier than this was rewound by hand. */
const RENDERED_AT = statusIndex('STORYBOARD_APPROVED');

/**
 * A story finished for its episode (its STORY segment in the running order in force is RENDERED) whose own project was
 * rewound by hand to before its render, not reopened by its Director (episodes/budget.ts reopenStory takes the segment
 * out of RENDERED first). The Autopilot starts nothing on it (finishedStory) and tells the Director; the episode is
 * held so the owner sees it (kind order, code hold), once per rewind (the project's phase run). Their "go on" leaves
 * the story as it was rendered: the episode uses its render, and nothing starts on the story until its Director
 * reopens it. Their REOPEN (KI-207; not offered once the episode is approved for publishing) reopens it through
 * reopenStory (EpisodeService.resume): its fix is granted, its segment leaves RENDERED, and its render is made again
 * from where it was rewound.
 */
export function rewoundStoryHold(snap: Pick<EpisodeSnapshot, 'members' | 'resumes'> & { episode?: Pick<EpisodeSnapshot['episode'], 'status'> }): HoldSpec | null {
  for (const m of snap.members) {
    if (m.archived || m.segmentStatus !== 'RENDERED' || m.status === 'FAILED' || statusIndex(m.status) >= RENDERED_AT) continue;
    const key = `story-rewound:${m.projectId}:${m.phaseSeq}`;
    if (resumedFor(snap, key)) continue;
    return {
      kind: 'order',
      code: 'hold',
      key,
      message: `Story ${m.candidateKey ? `${m.candidateKey} ` : ''}"${m.title}" was rewound by hand on its own project to before its render, but it is rendered in the episode's running order: nothing starts on it until its Director reopens it, and the episode goes on with its render`,
      choices: [
        { action: 'CONTINUE', label: 'Go on with the story as it was rendered' },
        ...(snap.episode && snap.episode.status === 'APPROVED' ? [] : [{ action: 'REOPEN' as const, label: 'Reopen the story: make its render again from where it was rewound' }]),
      ],
    };
  }
  return null;
}

/** How many sweeps in a row may find the episode's step ending in the same error before the episode is held (stuckHold). */
export const DIRECTOR_STUCK_AFTER = 5;

/** The Director's step for the status failed the same way on DIRECTOR_STUCK_AFTER sweeps in a row: the owner is told (kind job-failed, code stuck). */
export function stuckHold(status: EpisodeStatus, error: string, times: number): HoldSpec {
  return {
    kind: 'job-failed',
    code: 'stuck',
    key: `director-stuck:${status}:${error.slice(0, 200)}`,
    message: `The Director's ${status} step ended the same way ${times} times in a row, so it is no longer tried on its own: ${error.slice(0, 600)}`,
    choices: [{ action: 'CONTINUE', label: 'Go on: try the step again' }],
  };
}

/** The key of the hold a member's Autopilot escalation sets: `member-escalated:<projectId>:<AUTOPILOT_ACTION id>`. */
export const MEMBER_ESCALATED = 'member-escalated:';

/** Where a story can still be replaced from its hold (the Director commissions the replacement from there). */
const REPLACEABLE_IN: readonly EpisodeStatus[] = ['COMMISSIONING', 'SCRIPTING', 'ORDERING'];

/** The hold's kind by what the Autopilot escalated: its budget, its configuration, its research, else a step that stopped. */
function escalationKind(x: AutopilotEscalationSnap): EpisodeHoldKind {
  if (x.code === 'budget') return 'budget';
  if (x.code === 'config') return 'config';
  if (x.gate === 'RESEARCH' || x.gate === 'COMMISSION') return 'research';
  return 'job-failed';
}

/** A member's escalation the Director surfaces: it stands, nothing runs on the project, and no other rule of the Director's holds for it. */
function surfaced(m: MemberSnap): AutopilotEscalationSnap | null {
  const x = m.escalated;
  if (!x || m.archived || m.activeJobs.length || m.autopilotBusy) return null;
  // A commission the Judge did not decide is COMMISSIONING's own hold (undecidedHold); a story whose research failed is the Director's to decide.
  if (m.undecidedCommission && m.status === 'RESEARCH_REVIEW') return null;
  if (m.status === 'FAILED' && m.failedFromStatus === 'RESEARCHING') return null;
  return x;
}

/**
 * A story (or the frame) its Autopilot escalated to a person, waiting there (PILOT-DRY). The Autopilot of a member writes
 * its escalation on the member's own project ("it is yours now": a script sent back as often as it may be, a step over
 * the story's cap, a job that failed after its retries), and nothing on the owner's screens reads a member's project:
 * the Needs-you cards and the episode's page read the episode's hold. Without this the episode waited for ever with
 * "nothing needs you". The episode is held (code member-escalated, once per escalation) with the story by its key and
 * title and the Autopilot's own sentence; the owner decides the story on its own page (CONTINUE), or replaces it while
 * the episode can still commission a replacement. When the story moves on (a person decided it there, or the Autopilot
 * acted on it again) the facts have answered the hold and the Director clears it itself (memberEscalationAnswered).
 */
export function memberEscalationHold(snap: Pick<EpisodeSnapshot, 'members' | 'frame' | 'resumes' | 'candidates'> & { episode: Pick<EpisodeSnapshot['episode'], 'status' | 'frameProjectId'> }): HoldSpec | null {
  for (const m of snap.members) {
    const x = surfaced(m);
    if (!x) continue;
    const key = `${MEMBER_ESCALATED}${m.projectId}:${x.eventId}`;
    if (resumedFor(snap, key)) continue;
    const label = m.candidateKey ? `${m.candidateKey} "${m.title}"` : `"${m.title}"`;
    const candidate = snap.candidates.find((c) => c.projectId === m.projectId);
    const replace = m.candidateKey && candidate && ['ACCEPTED', 'RESEARCHING', 'STANDBY'].includes(candidate.status) && REPLACEABLE_IN.includes(snap.episode.status);
    return {
      kind: escalationKind(x),
      code: 'member-escalated',
      key,
      message: `Story ${label} waits for you${x.gate ? ` at ${JUDGE_GATE_LABELS[x.gate] ?? x.gate}` : ''}: its Autopilot escalated it (${x.code}). ${x.message.slice(0, 700)}`,
      choices: [{ action: 'CONTINUE', label: `Go on: I decide ${m.candidateKey ?? 'the story'} on its own page` }, ...(replace ? [{ action: 'REPLACE' as const, label: `Replace ${m.candidateKey}`, candidateKey: m.candidateKey! }] : [])],
    };
  }
  const f = snap.frame;
  const x = f.escalated;
  if (x && !f.archived && !f.activeJobs.length && f.status !== 'FAILED') {
    const key = `${MEMBER_ESCALATED}${snap.episode.frameProjectId}:${x.eventId}`;
    if (!resumedFor(snap, key)) {
      return {
        kind: escalationKind(x),
        code: 'member-escalated',
        key,
        message: `The episode's frame waits for you${x.gate ? ` at ${JUDGE_GATE_LABELS[x.gate] ?? x.gate}` : ''}: its Autopilot escalated it (${x.code}). ${x.message.slice(0, 700)}`,
        choices: [{ action: 'CONTINUE', label: "Go on: I decide it on the frame's own page" }],
      };
    }
  }
  return null;
}

/**
 * The member escalation the episode is held for, when the facts have answered it since (null: they have not): its
 * project moved on (a person decided it on its page, a job started, the Autopilot acted again) or left the episode.
 * The Director clears such a hold itself (DirectorCtx.clearAnsweredHold), as it does a commission decided by a person.
 */
export function memberEscalationAnswered(snap: Pick<EpisodeSnapshot, 'members' | 'frame' | 'escalations' | 'episode'>): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  if (!escalation?.key.startsWith(MEMBER_ESCALATED)) return null;
  const [projectId, eventId] = escalation.key.slice(MEMBER_ESCALATED.length).split(':');
  if (projectId === snap.episode.frameProjectId) {
    const f = snap.frame;
    if (!f.archived && f.escalated?.eventId === eventId && !f.activeJobs.length) return null;
    return { escalationId: escalation.id, heldAt, why: `the frame moved on since its Autopilot escalated it (it is ${f.status}${f.activeJobs.length ? `, ${f.activeJobs.join(', ')} running` : ''})` };
  }
  const m = snap.members.find((x) => x.projectId === projectId);
  if (m && !m.archived && m.escalated?.eventId === eventId && !m.activeJobs.length) return null;
  const who = m ? (m.candidateKey ?? `"${m.title}"`) : 'the story';
  return { escalationId: escalation.id, heldAt, why: m?.archived ? `${who} is out of the episode` : `${who} moved on since its Autopilot escalated it (it is ${m?.status ?? 'gone'}${m?.activeJobs.length ? `, ${m.activeJobs.join(', ')} running` : ''})` };
}
