import { JUDGE_GATE_LABELS, RENDER_WORDS_MAX, type EpisodeHoldChoice, type EpisodeHoldKind, type EpisodeResumeAction, type EpisodeStatus } from '@docengine/core';
import { createHash } from 'node:crypto';
import type { AutopilotEscalationSnap, EpisodeSnapshot, HoldSpec, MemberSnap, PendingNameSnap, ResumeSnap } from '../director-ctx.ts';
import { alreadyMade, atItsRender } from './made.ts';
import { STALL_MIN_MS } from './waiting.ts';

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

/** The Director's name on a hold it cleared itself (director-ctx.ts DIRECTOR_ACTOR). */
const DIRECTOR_RESUMER = 'director';

/**
 * The owner's own newest answer to the hold escalated with `key`: what a grant of money is read from. The Director
 * clears a hold itself when the facts have answered it (DirectorCtx.clearAnsweredHold), under its own name and with the
 * same "go on"; that clearing is nobody's tap on a priced choice, and it never grants anything.
 */
export function ownerAnswer(snap: Pick<EpisodeSnapshot, 'resumes'>, key: string, action?: EpisodeResumeAction): ResumeSnap | null {
  return snap.resumes.filter((r) => r.escalationKey === key && (!action || r.action === action) && r.by !== DIRECTOR_RESUMER).at(-1) ?? null;
}

/**
 * Whether a finished render nobody kept is offered to its owner again (KI-968), by the newest answer its hold got (null:
 * none yet). Asked only of the story's newest finished render. A finished render stays its owner's to keep until it is
 * kept, so an answer hides it only for as long as something comes of that answer:
 *
 *   - never while something runs on the story (a newer render, a new plan), nor while its storyboard is planned or
 *     reviewed again. A newer storyboard is one of the two, or it is approved and this render is not of it any more;
 *   - an answer of the Director's (it cleared the hold because the story moved on) hides nothing after that;
 *   - the owner's "I will re-plan it" hides it for STALL_MIN_MS after the tap: time to start on the storyboard's page,
 *     and no longer than the episode may wait with nothing running before it is said to be stalled;
 *   - their "Fix this" (KI-984) hides it while the render they asked for is asked for and made, and no longer than that
 *     render lasts: once it came to nothing (`unmade`) the finished one is theirs to keep again;
 *   - a render the owner kept is never asked about again.
 */
export function offerAgain(
  answer: Pick<ResumeSnap, 'action' | 'by' | 'createdAt'> | null,
  f: { now: Date; running: boolean; atRender: boolean; unmade?: boolean },
): boolean {
  if (f.running || !f.atRender) return false;
  if (!answer || answer.by === DIRECTOR_RESUMER || (answer.action === 'CHANGE' && f.unmade)) return true;
  return answer.action === 'CONTINUE' && f.now.getTime() - answer.createdAt.getTime() >= STALL_MIN_MS;
}

/** What the owner's CONTINUE of a render's hold says it does (the words on the page: core episode-hold.ts). */
export const replanLabel = (who: string): string => `I will re-plan ${who} on its storyboard page`;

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
    if (m.archived || m.segmentStatus !== 'RENDERED' || m.status === 'FAILED' || atItsRender(m.status)) continue;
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

/**
 * The ProjectEvent on the episode's frame project the owner's ACCEPT writes (KI-360): the story's render the Judge
 * would not pass is kept as it is, as the story's segment. Its data: episodeId, projectId, renderId, judgementId, by.
 */
export const EPISODE_RENDER_ACCEPTED = 'EPISODE_RENDER_ACCEPTED';

/**
 * KI-984: the keys of the two holds a story's render again may end in, asked for with "Fix this" on its finished render:
 * it cannot be rendered now, or it needs more than the story's share has left. Each names the story, the event its
 * finished render is kept from (as MEMBER_ESCALATED does, so "Keep it as it is" keeps that render), and the owner's
 * answer it is about, so that a yes to the price of one change never pays for the next.
 */
export const STORY_RENDER = 'story-render:';
export const STORY_RENDER_BUDGET = 'story-render-budget:';

/**
 * KI-984: the hold that asks for what story 1's share is short of for the render its owner asked for at Stop 2, keyed by
 * that answer (first-story.ts firstWatchBudgetKey).
 */
export const FIRST_WATCH_BUDGET = 'first-watch-budget:';

/**
 * The key of the hold that follows a yes to more money (`budgetKey`) the episode's own budget has no room for
 * (fix-routes.ts grantFor). On a render its owner asked for again it offers "Keep it as it is" as the first one does.
 */
export const episodeShortKey = (budgetKey: string): string => `${budgetKey}:episode`;

/**
 * KI-984: the reason EPISODE_STORY_REOPENED carries when a story's owner asked for its new video to be the one in the
 * episode (EpisodeService.useNewVideo), by which PRODUCING tells it from a story reopened for a fix: when that video is
 * not made, the earlier one is offered back.
 */
export const NEW_VIDEO_MEANT = 'its owner asked for the new video of it to be the one in the episode';

/** The key of that offer: `story-earlier:<projectId>:<the EPISODE_STORY_REOPENED event>`. */
export const STORY_EARLIER = 'story-earlier:';

/** The project and the Autopilot's event a hold about a story's render or its escalation is keyed by (null: another hold). */
export function escalationOfKey(key: string): { projectId: string; eventId: string } | null {
  const prefix = [MEMBER_ESCALATED, STORY_RENDER, STORY_RENDER_BUDGET].find((p) => key.startsWith(p));
  if (!prefix) return null;
  const [projectId, eventId] = key.slice(prefix.length).split(':');
  return projectId && eventId ? { projectId, eventId } : null;
}

/** What came of the owner's "Fix this" on a story's finished render, and that answer. */
export interface StoryFix {
  change: ResumeSnap;
  /** Nothing is asked for yet; the render it asked for is made (or is being decided); or it ended without a video. */
  state: 'ASK' | 'RENDERING' | 'FAILED';
}

/**
 * The owner's "Fix this" that stands on a story's finished render (KI-984; null: none). Theirs only, and only while it is
 * their newest answer about that render: a later "Keep it", there or on a hold about the price of the fix, ends it. One
 * answer asks for one render: a render of the story asked for after it, whoever asked, is what came of it.
 */
export function storyFix(snap: Pick<EpisodeSnapshot, 'resumes'>, m: Pick<MemberSnap, 'projectId' | 'keepable' | 'lastRender'>): StoryFix | null {
  if (!m.keepable) return null;
  const of = `${m.projectId}:${m.keepable}`;
  const change = ownerAnswer(snap, `${MEMBER_ESCALATED}${of}`);
  if (change?.action !== 'CHANGE') return null;
  const budgetKey = `${STORY_RENDER_BUDGET}${of}:${change.id}`;
  const asked = [`${STORY_RENDER}${of}:${change.id}`, budgetKey, episodeShortKey(budgetKey)];
  if (asked.some((key) => ownerAnswer(snap, key, 'ACCEPT'))) return null;
  const last = m.lastRender;
  if (!last || last.at.getTime() <= change.createdAt.getTime()) return { change, state: 'ASK' };
  return { change, state: last.failed ? 'FAILED' : 'RENDERING' };
}

/** What the hold on a finished render says of a fix that came to nothing (core episode-hold.ts reads it). */
export const FIX_UNMADE = 'The fix asked for on it was not made (its new render failed), so this render is still the one to keep.';

/** "Fix this" on the hold of a story's finished render, its box holding the words of a fix that came to nothing. */
export const fixThis = (who: string, words?: string | null): EpisodeHoldChoice => {
  const note = words?.slice(0, RENDER_WORDS_MAX).trim();
  return { action: 'CHANGE', label: `Fix this: render ${who} again as I say`, ...(note ? { note } : {}) };
};

/**
 * Whether "Fix this" is offered on a story's finished render (KI-984): its render again is asked for by PRODUCING alone,
 * for a story of the order in force that the episode has not taken yet. Story 1 has its own at the stop to watch it.
 */
const canFix = (snap: { episode: Pick<EpisodeSnapshot['episode'], 'status'> }, m: Pick<MemberSnap, 'segmentStatus'>): boolean =>
  snap.episode.status === 'PRODUCING' && m.segmentStatus !== null && m.segmentStatus !== 'RENDERED' && m.segmentStatus !== 'SUPERSEDED';

/** Where a story can still be replaced from its hold (the Director commissions the replacement from there). */
const REPLACEABLE_IN: readonly EpisodeStatus[] = ['COMMISSIONING', 'SCRIPTING', 'ORDERING'];

/** The Autopilot's codes for a step that stopped with an error after its retries (the owner reads "stopped with an error"). */
const FAILED_CODES: ReadonlySet<string> = new Set(['job-failed', 'render-failed', 'judge-unavailable']);

/**
 * The hold's kind by what the Autopilot escalated: its budget, its research, a step that stopped with an error, else
 * something to fix or decide (a send-back used up, the Judge's own escalation, names, a step that cannot start: the
 * owner reads "Something needs fixing", never "stopped with an error" for what did not fail).
 */
export function escalationKind(x: Pick<AutopilotEscalationSnap, 'code' | 'gate'>): EpisodeHoldKind {
  if (x.code === 'budget') return 'budget';
  if (x.gate === 'RESEARCH' || x.gate === 'COMMISSION') return 'research';
  if (FAILED_CODES.has(x.code)) return 'job-failed';
  return 'config';
}

/** The overrun a story's budget escalation names, in the Autopilot's words (budgetCheck): the step, where it would take the story, its cap. Null: other words. */
export function overshareOf(message: string): { what: string; toUsd: number; capUsd: number } | null {
  const m = /Cost overrun: (.+?) would take this video to \$(\d+(?:\.\d+)?), over its budget of \$(\d+(?:\.\d+)?)/.exec(message);
  return m ? { what: m[1]!, toUsd: Number(m[2]), capUsd: Number(m[3]) } : null;
}

/** What the step is short of its story's share by, in whole dollars (at least one). */
const overrunUsd = (over: { toUsd: number; capUsd: number }) => Math.max(1, Math.ceil(over.toUsd - over.capUsd - 1e-9));

/**
 * What the owner may give a story over its share (GRANT, PILOT-DRY): the overrun in whole dollars (at least one), and a
 * quarter of the story's share on top so that the steps after it fit, within what the episode has not committed
 * (whole dollars). Null: the episode's headroom is under the overrun itself.
 */
export function overshareGrantUsd(over: { toUsd: number; capUsd: number }, storyCapUsd: number, headroomUsd: number): number | null {
  const need = overrunUsd(over);
  const room = Math.floor(headroomUsd + 1e-9);
  if (room < need) return null;
  return Math.min(need + Math.ceil(storyCapUsd / 4 - 1e-9), room);
}

type EscalatedWords = Pick<AutopilotEscalationSnap, 'code' | 'message'>;

/** The step that would take a story over its share, as its Autopilot escalated it (null: another escalation). */
const overshareIn = (x: EscalatedWords) => (x.code === 'budget' ? overshareOf(x.message) : null);

/** What the owner may give that story now (null: not over its share, no room in the budget, or it cannot be read). */
function grantNow(budget: EpisodeSnapshot['budget'] | undefined, x: EscalatedWords): number | null {
  const over = overshareIn(x);
  if (!over || !budget || 'unreadable' in budget) return null;
  return overshareGrantUsd(over, budget.storyCapUsd, budget.headroomUsd);
}

/**
 * Whether the owner is asked again about a story still over its share (KI-968), by the newest answer that question got.
 * "Go on" alone moves nothing there: the step is refused again, and its Autopilot says so only once. So:
 *
 *   - an answer of the Director's hides nothing: it cleared the question to ask it afresh (memberEscalationAnswered);
 *   - after "Go on" to a question with nothing to give (`offered` false) it is asked at once when there is (`grant`);
 *   - after any other "Go on" it is asked again STALL_MIN_MS later: time for the step to start, if it can;
 *   - a story its owner gave more, or replaced, is not asked about again for that refusal.
 */
export function shareAskedAgain(
  answer: Pick<ResumeSnap, 'action' | 'by' | 'createdAt'>,
  f: { now: Date; offered: boolean; grant: number | null },
): boolean {
  if (answer.by === DIRECTOR_RESUMER) return true;
  if (answer.action !== 'CONTINUE') return false;
  return (!f.offered && f.grant !== null) || f.now.getTime() - answer.createdAt.getTime() >= STALL_MIN_MS;
}

/**
 * The codes of a story's render the Judge would not pass (it judged it, and a person decides it now): render-faults is
 * a send-back of a finished render, which is never rendered again on its own.
 */
const RENDER_HELD_CODES: ReadonlySet<string> = new Set(['judge-escalated', 'rounds-exhausted', 'render-faults']);

/** A story's render escalation the owner can answer by keeping the render as it is (the judgement it acted on is known). */
export function isRenderHeld(x: Pick<AutopilotEscalationSnap, 'gate' | 'code' | 'judgementId'>): boolean {
  return x.gate === 'ANIMATION' && RENDER_HELD_CODES.has(x.code) && !!x.judgementId;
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
 * title and the Autopilot's own sentence; the owner fixes what stopped it, or decides the story on its own page, and goes
 * on (CONTINUE: its Autopilot is nudged to look again, EpisodeService.resume), or replaces it while the episode can still
 * commission a replacement. When the story moves on (a person decided it there, or the Autopilot
 * acted on it again) the facts have answered the hold and the Director clears it itself (memberEscalationAnswered).
 */
export function memberEscalationHold(snap: Pick<EpisodeSnapshot, 'now' | 'members' | 'frame' | 'resumes' | 'candidates'> & Partial<Pick<EpisodeSnapshot, 'budget' | 'escalations'>> & { episode: Pick<EpisodeSnapshot['episode'], 'status' | 'frameProjectId'> }): HoldSpec | null {
  for (const m of snap.members) {
    const x = surfaced(m);
    if (!x) continue;
    // KI-984: the render the owner asked for with "Fix this" failed, above L0, where the story's Autopilot escalates
    // that failure: the finished render is theirs to decide again, and that is asked in place of the failed one.
    const finished = `${MEMBER_ESCALATED}${m.projectId}:${m.keepable}`;
    if (x.code === 'render-failed' && m.keepable && canFix(snap, m) && ownerAnswer(snap, finished, 'CHANGE')) {
      const fix = storyFix(snap, m);
      const facts = { now: snap.now, running: false, atRender: atItsRender(m.status), unmade: fix?.state === 'FAILED' };
      if (offerAgain(resumedFor(snap, finished), facts)) return unmadeHold(m, fix?.change.note);
      continue;
    }
    const key = `${MEMBER_ESCALATED}${m.projectId}:${x.eventId}`;
    const answer = resumedFor(snap, key);
    // KI-968: a render the owner has not kept is asked about again while it is the story's newest finished one, and so
    // is a story still over its share; any other escalation is asked about once.
    const over = overshareIn(x);
    const grant = grantNow(snap.budget, x);
    if (answer) {
      const offered = (snap.escalations ?? []).filter((e) => e.key === key).at(-1)?.offersGrant === true;
      const facts = { now: snap.now, running: false, atRender: atItsRender(m.status) };
      const render = isRenderHeld(x) && m.keepable === x.eventId && offerAgain(answer, facts);
      const share = !!over && shareAskedAgain(answer, { now: snap.now, offered, grant });
      if (!render && !share) continue;
    }
    const label = m.candidateKey ? `${m.candidateKey} "${m.title}"` : `"${m.title}"`;
    if (isRenderHeld(x)) {
      // KI-360: the Judge would not pass the story's render (a staging rule still broken after it was rendered again,
      // or its send-backs used up): the owner keeps it as it is (ACCEPT, the story's segment) or re-plans the shot on
      // its storyboard page (the story moves on, and the hold is answered by the facts). KI-984: or says what to fix,
      // and it is rendered again with those words (steps/producing.ts).
      const who = m.candidateKey ?? 'the story';
      return {
        kind: 'config',
        code: 'render-escalated',
        key,
        // KI-910: the Autopilot's line whole (a pre-check's list of what the render left runs to 1,800 characters):
        // cut at 1,200 the owner's sentence lost the faults it names.
        message: `Story ${label} waits for you at ${JUDGE_GATE_LABELS.ANIMATION}: its Autopilot escalated it (${x.code}). ${m.missing ? `${m.missing} ` : ''}${x.message}`.slice(0, 2200),
        choices: [
          { action: 'ACCEPT', label: `Accept ${who}'s render as it is` },
          ...(canFix(snap, m) ? [fixThis(who)] : []),
          { action: 'CONTINUE', label: replanLabel(who) },
        ],
      };
    }
    const candidate = snap.candidates.find((c) => c.projectId === m.projectId);
    // KI-968: never a story already made (EpisodeService.resume refuses it as well).
    const inPlay = candidate && ['ACCEPTED', 'RESEARCHING', 'STANDBY'].includes(candidate.status);
    const replace = m.candidateKey && inPlay && REPLACEABLE_IN.includes(snap.episode.status) && !alreadyMade(snap, candidate);
    if (over) {
      // PILOT-DRY: a story over its share. "Go on" alone tried the step again and was refused again, silently (the
      // Autopilot escalates a refusal once), so the episode waited for ever: the owner gives the story more from what
      // the episode has not committed (GRANT), when that fits, or replaces it.
      const who = m.candidateKey ?? 'the story';
      const b = snap.budget && !('unreadable' in snap.budget) ? snap.budget : null;
      const room = b ? `the episode has $${b.headroomUsd.toFixed(2)} of its $${b.capUsd.toFixed(2)} not yet committed` : "the episode's budget cannot be read";
      // KI-968: with nothing to give, the budget that would do: its owner raises it first, and is asked again then.
      const enough = b ? `: a budget of $${Math.ceil(b.committedUsd + overrunUsd(over) - 1e-9)} would be` : '';
      const orReplace = replace ? ', or replace it' : '';
      const give = grant ? `: give it $${grant.toFixed(2)} more${orReplace}` : `, not enough to give it more${enough}`;
      return {
        kind: 'budget',
        code: 'story-over-share',
        key,
        message: `Story ${label} would go over its share of the episode's budget: ${over.what} would take it to $${over.toUsd.toFixed(2)} of its $${over.capUsd.toFixed(2)}; ${room}${give}`.slice(0, 1900),
        choices: [
          ...(grant ? [{ action: 'GRANT' as const, label: `Give ${who} $${grant.toFixed(2)} more from the episode's budget` }] : []),
          { action: 'CONTINUE', label: `Try ${who}'s step again` },
          ...(replace ? [{ action: 'REPLACE' as const, label: `Replace ${m.candidateKey}`, candidateKey: m.candidateKey! }] : []),
        ],
      };
    }
    // KI-510: a story whose render failed. "Go on" alone never rendered it again (its Autopilot escalates a failed render
    // once, and waits): the owner's CONTINUE here is "Render it again", and the story's Autopilot renders it once more
    // (Autopilot.renderAgainAsked), with what the failed render was estimated at, as the Autopilot said it.
    const about = x.code === 'render-failed' ? renderAgainUsd(x.message) : null;
    const go =
      x.code === 'render-failed'
        ? { action: 'CONTINUE' as const, label: `Render ${m.candidateKey ?? 'the story'} again${about !== null ? ` (about $${about.toFixed(2)})` : ''}` }
        : { action: 'CONTINUE' as const, label: `Go on: ${m.candidateKey ?? 'the story'} is fixed, or I decide it on its own page` };
    return {
      kind: escalationKind(x),
      code: 'member-escalated',
      key,
      message: `Story ${label} waits for you${x.gate ? ` at ${JUDGE_GATE_LABELS[x.gate] ?? x.gate}` : ''}: its Autopilot escalated it (${x.code}). ${x.message.slice(0, 700)}`,
      choices: [go, ...(replace ? [{ action: 'REPLACE' as const, label: `Replace ${m.candidateKey}`, candidateKey: m.candidateKey! }] : [])],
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
        choices: [{ action: 'CONTINUE', label: "Go on: the frame is fixed, or I decide it on its own page" }],
      };
    }
  }
  return null;
}

/**
 * KI-984: a story's finished render, offered to its owner again once the render they asked for with "Fix this" came to
 * nothing: keep it, ask for the change again, or re-plan it. Under the key the finished render is kept from.
 */
export function unmadeHold(m: Pick<MemberSnap, 'projectId' | 'candidateKey' | 'title' | 'keepable'>, words?: string | null): HoldSpec {
  const who = m.candidateKey ?? 'the story';
  return {
    kind: 'config',
    code: 'render-escalated',
    key: `${MEMBER_ESCALATED}${m.projectId}:${m.keepable}`,
    message: `Story ${m.candidateKey ? `${m.candidateKey} ` : ''}"${m.title}" has its finished render, and nobody kept it yet. ${FIX_UNMADE}`,
    choices: [
      { action: 'ACCEPT', label: `Keep ${who}'s render as it is` },
      fixThis(who, words),
      { action: 'CONTINUE', label: replanLabel(who) },
    ],
  };
}

/** What rendering a failed story again costs, as its Autopilot said it ("Rendering it again costs about $0.56."); null: not said. */
export function renderAgainUsd(message: string): number | null {
  const m = /Rendering it again costs about \$(\d+(?:\.\d+)?)\./.exec(message);
  const usd = m ? Number(m[1]) : NaN;
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}

/**
 * A story whose render failed and whose owner asked for it again on the episode's hold (KI-510: the CONTINUE of its
 * member-escalated hold, never one the Director wrote itself): its Autopilot renders it again at its next look, so it
 * is not the owner's any more, and it waits for the episode's render turn like a story that has not rendered yet.
 */
export function renderAgainAsked(snap: Pick<EpisodeSnapshot, 'resumes'>, m: Pick<MemberSnap, 'projectId' | 'escalated'>): boolean {
  const x = m.escalated;
  if (!x || x.code !== 'render-failed') return false;
  return snap.resumes.some((r) => r.escalationKey === `${MEMBER_ESCALATED}${m.projectId}:${x.eventId}` && r.action === 'CONTINUE' && r.by !== DIRECTOR_RESUMER);
}

/**
 * The member escalation the episode is held for, when the facts have answered it since (null: they have not): its
 * project moved on (a person decided it on its page, a job started, the Autopilot acted again) or left the episode.
 * The Director clears such a hold itself (DirectorCtx.clearAnsweredHold), as it does a commission decided by a person.
 * KI-968: so it does the hold over a story over its share that had nothing to give it, once the episode's budget has
 * the room (its owner raised it): the next look asks again with what there is to give (shareAskedAgain).
 */
export function memberEscalationAnswered(snap: Pick<EpisodeSnapshot, 'members' | 'frame' | 'escalations' | 'episode'> & Partial<Pick<EpisodeSnapshot, 'budget'>>): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  if (escalation?.key.startsWith(STORY_EARLIER)) {
    // KI-984: the earlier video offered back stands until a render of the story runs, or the story is in the episode.
    const m = snap.members.find((x) => escalation.key.startsWith(`${STORY_EARLIER}${x.projectId}:`));
    if (m && !m.archived && !m.activeJobs.length && m.segmentStatus !== 'RENDERED') return null;
    return { escalationId: escalation.id, heldAt, why: 'the story whose earlier video was offered back moved on' };
  }
  // KI-984: the holds about a story's render again stand on the same facts as the hold on its finished render.
  const of = escalation ? escalationOfKey(escalation.key) : null;
  if (!escalation || !of) return null;
  const { projectId, eventId } = of;
  if (projectId === snap.episode.frameProjectId) {
    const f = snap.frame;
    if (!f.archived && f.escalated?.eventId === eventId && !f.activeJobs.length) return null;
    return { escalationId: escalation.id, heldAt, why: `the frame moved on since its Autopilot escalated it (it is ${f.status}${f.activeJobs.length ? `, ${f.activeJobs.join(', ')} running` : ''})` };
  }
  const m = snap.members.find((x) => x.projectId === projectId);
  // The escalation, or (L0-EP) the Judge's advice on its render the hold is about (PRODUCING's render hold), still
  // stands. KI-968: that advice stands too while the render is the story's newest finished one, whatever was written
  // after it (its gate opened and closed again, a later render that failed), as PRODUCING reads it.
  const stands = m && [m.escalated?.eventId, m.advised?.eventId, m.keepable].includes(eventId);
  const who = m ? (m.candidateKey ?? `"${m.title}"`) : 'the story';
  if (m && !m.archived && stands && !m.activeJobs.length) {
    const x = m.escalated?.eventId === eventId ? m.escalated : null;
    const grant = x && !escalation.offersGrant ? grantNow(snap.budget, x) : null;
    if (grant === null) return null;
    const why = `the episode's budget now has room to give ${who} $${grant.toFixed(2)} more, so its owner is asked again`;
    return { escalationId: escalation.id, heldAt, why };
  }
  return { escalationId: escalation.id, heldAt, why: m?.archived ? `${who} is out of the episode` : `${who} moved on since its Autopilot escalated it (it is ${m?.status ?? 'gone'}${m?.activeJobs.length ? `, ${m.activeJobs.join(', ')} running` : ''})` };
}

/** The key prefix of a hold for the names the pronunciation pass left (its set's hash follows). */
export const NAMES_PENDING = 'names:';

/** The names whose member waits for them: nothing runs on it and its Autopilot is not acting (its narration waits for them). */
function waitingNames(snap: Pick<EpisodeSnapshot, 'members' | 'frame' | 'names'> & { episode: Pick<EpisodeSnapshot['episode'], 'frameProjectId'> }): PendingNameSnap[] {
  return (snap.names ?? []).filter((n) => {
    if (n.projectId === snap.episode.frameProjectId) return !snap.frame.archived && !snap.frame.activeJobs.length;
    const m = snap.members.find((x) => x.projectId === n.projectId);
    return !!m && !m.archived && !m.activeJobs.length && !m.autopilotBusy;
  });
}

const namesKey = (names: readonly PendingNameSnap[]) =>
  `${NAMES_PENDING}${createHash('sha256')
    .update(names.map((n) => `${n.projectId}|${n.term}`).sort().join('\n'))
    .digest('hex')
    .slice(0, 32)}`;

/**
 * Names the pronunciation pass left for the owner, that a member's narration waits for (PILOT-DRY). The pass approves
 * the names it is sure of and leaves the rest on the episode's frame (EPISODE_PRONUNCIATIONS_NEEDED), and the member's
 * Autopilot then waits without an escalation; nothing on the owner's screens read that, so the episode waited with
 * "nothing needs you" (the stall watch said later that "a step stopped with an error"). The episode is held (code
 * names, once per set of names) with every name, its project and why the pass left it; the owner decides each on its
 * project's voice page. When none of them is left the facts have answered the hold (namesAnswered) and the Director
 * clears it and has the Autopilots look again; CONTINUE has them look again too (EpisodeService.resume).
 */
export function namesHold(snap: Pick<EpisodeSnapshot, 'members' | 'frame' | 'names' | 'resumes'> & { episode: Pick<EpisodeSnapshot['episode'], 'frameProjectId'> }): HoldSpec | null {
  const names = waitingNames(snap);
  if (!names.length) return null;
  const key = namesKey(names);
  if (resumedFor(snap, key)) return null;
  const by = new Map<string, { label: string; page: string; terms: string[] }>();
  for (const n of names) {
    // A story by its key and title ("K1 "…""), as the owner's sentence finds the story it is about.
    const key = snap.members.find((m) => m.projectId === n.projectId)?.candidateKey;
    const entry = by.get(n.projectId) ?? { label: n.role === 'FRAME' ? "the episode's frame (the presenter's lines)" : key ? `${key} "${n.title}"` : `"${n.title}"`, page: `/projects/${n.projectId}/voice`, terms: [] };
    entry.terms.push(`${n.term} (${n.reason})`);
    by.set(n.projectId, entry);
  }
  const list = [...by.values()].map((e) => `${e.label}: ${e.terms.join(', ')}; decide on ${e.page}`).join('. ');
  return {
    kind: 'config',
    code: 'names',
    key,
    message: `${names.length === 1 ? '1 name waits' : `${names.length} names wait`} for you to decide how the narrator says ${names.length === 1 ? 'it' : 'them'}, and the narration starts when none is left. ${list}`.slice(0, 1900),
    choices: [{ action: 'CONTINUE', label: 'Go on: the names are decided' }],
  };
}

/** The names hold the episode is held for, when none of its names waits any more (null: some still do, or another hold). */
export function namesAnswered(snap: Pick<EpisodeSnapshot, 'members' | 'frame' | 'names' | 'escalations' | 'episode'>): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt || snap.names === undefined) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  if (!escalation?.key.startsWith(NAMES_PENDING)) return null;
  const names = waitingNames(snap);
  if (names.length && namesKey(names) === escalation.key) return null;
  return { escalationId: escalation.id, heldAt, why: names.length ? `the names to decide changed (${names.length} now wait)` : 'every name it waited for is decided' };
}
