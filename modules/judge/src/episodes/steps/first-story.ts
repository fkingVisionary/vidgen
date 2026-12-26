import { RENDER_WORDS_MAX, aimWords, keptStoriesOf, ownerFixes, statusIndex } from '@docengine/core';
import { APPROVED_WHOLE_BOARD, WHOLE_BOARD } from '@docengine/database';
import { ConflictError, EVENT } from '@docengine/pipeline';
import { budgetCheck, stepEstimateUsd } from '../../budget.ts';
import { episodeBudget } from '../budget.ts';
import { DIRECTOR_ACTOR, lockEpisode, startRefusal, type Applied, type CandidateSnap, type Decision, type DirectorCtx, type EpisodeSnapshot, type HoldSpec, type MemberSnap, type ResumeSnap } from '../director-ctx.ts';
import { askForRender } from '../fix-routes.ts';
import { EPISODE_RENDER_ACCEPTED, FIRST_WATCH_BUDGET, cannotStartHold, episodeShortKey, resumedFor } from './common.ts';
import { endedWithout, renderAdvice, scenesOf } from './made.ts';
import { scriptsMissingHold } from './runtime-actions.ts';

/**
 * "Make one story first" (PILOT-SAFE-1, SW-040). The owner's words (2026-12-06): "I wanna get the system as perfect as
 * possible before wasting 100$ on a full video". An episode started with the option (episodes.one_story_first, chosen
 * at Gate 1's Start) makes its first story alone, and stops twice for its owner before anything is spent on the others:
 *
 * - the first story is the first by the pitch's stored rank (the order Gate 1 lists them in, the owner's "first" picks
 *   first): the one the Director commissions first on any episode. While the option waits (no "Make the rest" yet) the
 *   episode tells one story: COMMISSIONING commissions that one alone, a replacement takes its place, and nothing of the
 *   others is researched. Their caps are not committed: a story's cap is committed when it is commissioned (canCommit),
 *   so the others' are committed when the owner releases them, each checked against the episode's cap as always;
 * - Stop 1, "Read story 1's script" (hold kind first-script): once the Judge passed its script (SCRIPT_APPROVED), before
 *   anything is voiced. "Looks good" (CONTINUE) lets its Autopilot take it on past the episode's waits
 *   (first_story_project_id: autopilot memberHold): voice, storyboard, render; "Change this" (CHANGE, the owner's
 *   words) revises its script with their words as the brief, the Judge checks the revision, and the stop comes back;
 * - Stop 2, "Watch story 1" (hold kind first-watch): once the Judge passed its render and its Autopilot gave it to the
 *   episode. "Make the rest" (CONTINUE: rest_started_at) lets the episode tell all its stories: SCRIPTING sends it back to
 *   COMMISSIONING for the others, and it goes on as any other; "Fix this" (CHANGE) renders story 1 again with the
 *   owner's words as its fixes (the visual fix path), and the stop comes back once the Judge passes the render. A fix
 *   that comes to nothing (KI-968: its render failed or could not be started) brings the stop back on the render
 *   already finished, which stays the owner's to keep. Above L0 the story's Autopilot asks about a failed render.
 *
 * "Stop the episode" is the episode's cancel. The stops are answered through EpisodeService.resume (captured as
 * FIRST_STORY_SCRIPT and FIRST_STORY_WATCH decisions); a CHANGE's words are kept as an episode note the other stories'
 * briefs carry.
 *
 * At L0 (L0-EP, KI-615) the owner makes story 1 step by step on its own pages, and the Judge decides nothing: it only
 * advises on a finished render (AUTOPILOT_ACTION ADVISED). So Stop 1 is passed by the facts once story 1 is past its
 * approved script (its owner had it voiced on its page: FIRST_PASSED records it as "Looks good" would), and Stop 2 comes
 * on its newest finished render with the Judge's advice in its sentence: "Make the rest" keeps that render as story 1
 * (PRODUCING marks its segment from the answer, segmentMarks).
 *
 * KI-1008, one story at a time: at Stop 2 the owner may ask for one story next instead of all the rest (CONTINUE that
 * names a story still suggested). The answer keeps the story watched (`keptStory`), empties first_story_project_id and
 * opens one more slot: COMMISSIONING starts the story asked for, alone, and it is made as story 1 was, then watched at
 * Stop 2 like it. Its script has no stop of its own: Stop 1 is story 1's alone, and the story goes on once its script is
 * approved (by its owner on its page at L0; above L0 its Autopilot voices it, told by the Director: applyPassed).
 * Asking for the last story is "Make the rest": nothing is left to choose, so the episode goes on as any other. Which
 * stories were kept is read from the answers, never stored twice.
 */

export const FIRST_SCRIPT = 'first-script';
export const FIRST_WATCH = 'first-watch';

/** The option is on and the owner has not yet tapped "Make the rest". */
export const firstStoryPending = (e: Pick<EpisodeSnapshot['episode'], 'oneStoryFirst' | 'restStartedAt'>): boolean => !!e.oneStoryFirst && !e.restStartedAt;

/** What the steps read to know which stories were kept one at a time (KI-1008). */
type OneAtATime = Pick<EpisodeSnapshot, 'episode' | 'candidates' | 'resumes'>;

/** A story in one of the episode's places. */
const inEpisode = (c: Pick<CandidateSnap, 'status' | 'projectId'>) => c.projectId !== null && (c.status === 'ACCEPTED' || c.status === 'RESEARCHING');

/** KI-1008: the projects of the stories its owner has watched and kept so far that are still in the episode. */
export function keptOf(snap: Pick<OneAtATime, 'candidates' | 'resumes'>): Set<string> {
  const still = new Set(snap.candidates.filter(inEpisode).map((c) => c.projectId));
  return new Set(keptStoriesOf(snap.resumes).map((k) => k.projectId).filter((id) => still.has(id)));
}

/**
 * KI-1008: the story its owner asked for next at the newest Stop 2, until it is commissioned (null: they asked for all
 * the others, or it was started already). A pitched story leaves the pitch only by being commissioned.
 */
export function askedNext(snap: OneAtATime): CandidateSnap | null {
  const key = snap.episode.oneStoryFirst ? keptStoriesOf(snap.resumes).at(-1)?.next : null;
  return (key && snap.candidates.find((c) => c.key === key && c.status === 'PITCHED' && c.projectId === null)) || null;
}

/** How many stories the episode tells now: while the option waits, those kept and one more; else its target. */
export const storiesTargetNow = (snap: OneAtATime): number =>
  firstStoryPending(snap.episode) ? Math.min(snap.episode.storiesTarget, keptOf(snap).size + 1) : snap.episode.storiesTarget;

/**
 * Whether a commission fills a slot again (a replacement) under the option: the slots opened so far (one while it
 * waits, one more for each story asked for, then the episode's target) are each filled once by a first commission; any
 * other is a replacement.
 */
export const firstStoryReplacement = (snap: OneAtATime): boolean => (snap.episode.firstCommissions ?? 0) >= storiesTargetNow(snap);

/** What the stops read of the story being made (null: the option does not wait, or no such story is in the episode yet). */
export interface FirstStoryLoad {
  projectId: string;
  /** Its approved script, and the Judge's SCRIPT pass on it (judgementId null: a person approved it). */
  script: { id: string; version: number; judgementId: string | null } | null;
  /**
   * Its newest render the Judge passed (or the owner kept) that its Autopilot gave the episode; or, where nobody but
   * the owner decides it (L0-EP: the Judge only advised on it), that render with the Judge's advice (`advice`).
   */
  render: { id: string; storyboardId: string; storyboardVersion: number; judgementId: string; advice?: { verdict: string; summary: string } } | null;
  /** When its script was last asked to be revised (null: never). */
  revisedAt: Date | null;
  /** When it was last asked to be rendered (its newest render of the whole story; null: never). */
  renderedAt: Date | null;
  /**
   * KI-968: that newest render ended without a video, and nobody but the owner moves the story on (the channel at L0,
   * or the Autopilot off). Above L0 the story's Autopilot asks them about it itself ("Render it again", KI-510).
   */
  renderFailed: boolean;
}

export type FirstStoryAction =
  | { kind: 'FIRST_PASSED'; projectId: string; candidateKey: string; scriptVersion: number }
  | { kind: 'FIRST_REVISE'; projectId: string; candidateKey: string; baseVersion: number; words: string }
  | { kind: 'FIRST_RENDER_AGAIN'; projectId: string; candidateKey: string; title: string; renderId: string; storyboardId: string; words: string; change: Pick<ResumeSnap, 'id' | 'createdAt'> };

const byRank = (live: readonly CandidateSnap[]) => [...live].sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key, undefined, { numeric: true }));

/**
 * The story being made while the option waits, and its number: the one story of the episode its owner has not kept yet
 * (the one whose script was passed, else the first by rank, should there be more; null: none is in yet). The number is
 * its place among the episode's stories, as the pages number them before the running order.
 */
export function storyBeingMade(snap: OneAtATime, live: readonly CandidateSnap[]): { story: CandidateSnap; n: number } | null {
  const kept = keptOf(snap);
  const stories = byRank(live);
  const open = stories.filter((c) => c.projectId !== null && !kept.has(c.projectId));
  const story = open.find((c) => c.projectId === snap.episode.firstStoryProjectId) ?? open[0];
  return story ? { story, n: stories.indexOf(story) + 1 } : null;
}

export async function loadFirstStory(ctx: DirectorCtx, snap: EpisodeSnapshot, live: readonly CandidateSnap[]): Promise<FirstStoryLoad | null> {
  if (!firstStoryPending(snap.episode)) return null;
  const projectId = storyBeingMade(snap, live)?.story.projectId;
  if (!projectId) return null;
  const { db } = ctx;
  const script = await db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
  const pass = script ? await db.judgement.findFirst({ where: { projectId, gate: 'SCRIPT', artifactId: script.id, advisory: false, verdict: 'PASS' }, orderBy: { createdAt: 'desc' }, select: { id: true } }) : null;
  const revised = await db.projectEvent.findFirst({ where: { projectId, type: EVENT.SCRIPT_REVISION_REQUESTED }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  const newest = await db.animationRender.findFirst({
    // KI-927: of the whole story's storyboard: a preview's render is not the one the owner asked for.
    where: { projectId, storyboard: WHOLE_BOARD },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { createdAt: true, status: true, job: { select: { status: true } } },
  });
  const done = await db.animationRender.findFirst({
    // KI-927: of the whole story's storyboard, as PRODUCING reads it: a render of an approved preview is not watched.
    where: { projectId, status: 'SUCCEEDED', assetId: { not: null }, storyboard: APPROVED_WHOLE_BOARD },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, storyboardId: true, voiceAssemblyId: true, storyboard: { select: { version: true } } },
  });
  // Its render is of its current narration (the approved, complete one of its approved script), as PRODUCING marks it:
  // a render of a narration made again since (L0-EP: its owner had it voiced again) is not the one to watch.
  const narration = script ? await db.voiceAssembly.findFirst({ where: { scriptId: script.id, status: 'APPROVED', complete: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } }) : null;
  let render: FirstStoryLoad['render'] = null;
  if (done && narration && done.voiceAssemblyId === narration.id) {
    // As PRODUCING marks a segment (segmentMarks): the Judge's ANIMATION pass the Autopilot gave the episode, or a render
    // the owner kept as it is (EPISODE_RENDER_ACCEPTED).
    const kept = await db.projectEvent.findMany({ where: { projectId: snap.episode.frameProjectId, type: EPISODE_RENDER_ACCEPTED }, select: { data: true } });
    const accepted = kept.map((k) => (k.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string');
    const judgements = await db.judgement.findMany({ where: { projectId, gate: 'ANIMATION', advisory: false, artifactId: done.id, OR: [{ verdict: 'PASS' }, ...(accepted.length ? [{ id: { in: accepted } }] : [])] }, select: { id: true } });
    const passes = judgements.length
      ? await db.projectEvent.findMany({ where: { projectId, type: EVENT.AUTOPILOT_ACTION, AND: [{ data: { path: ['action'], equals: 'APPROVED' } }, { data: { path: ['segment'], equals: true } }] }, select: { data: true } })
      : [];
    const given = new Set([...passes.map((p) => (p.data as { judgementId?: unknown } | null)?.judgementId).filter((id): id is string => typeof id === 'string'), ...accepted]);
    const j = judgements.find((x) => given.has(x.id));
    if (j) render = { id: done.id, storyboardId: done.storyboardId, storyboardVersion: done.storyboard.version, judgementId: j.id };
    else {
      // L0-EP: nobody decided it (the Judge only advised on it, AUTOPILOT_ACTION ADVISED): the owner does, at Stop 2.
      const advice = await renderAdvice(ctx, projectId, done.id);
      if (advice) render = { id: done.id, storyboardId: done.storyboardId, storyboardVersion: done.storyboard.version, judgementId: advice.judgementId, advice: { verdict: advice.verdict, summary: advice.summary } };
      // KI-910: nobody advised on it (its look was missed, or the line about it was never written): its Autopilot is
      // nudged, which asks the Judge within its tries or writes the line. Never for a render the Judge decided at its gate.
      else if (!(await db.judgement.findFirst({ where: { projectId, gate: 'ANIMATION', artifactId: done.id, advisory: false }, select: { id: true } }))) ctx.nudgeMembers([projectId], 'a finished render the Judge has not advised on');
    }
  }
  return {
    projectId,
    script: script ? { id: script.id, version: script.version, judgementId: pass?.id ?? null } : null,
    render,
    revisedAt: revised?.createdAt ?? null,
    renderedAt: newest?.createdAt ?? null,
    renderFailed: !!newest && endedWithout(newest) && (await ownerMovesOn(ctx, snap)),
  };
}

/** Nobody but the owner moves the episode's stories on: the channel is at L0, or the Autopilot is off. */
async function ownerMovesOn(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<boolean> {
  if (ctx.deps.autopilotEnabled === false) return true;
  const where = { id: snap.episode.channelId };
  return (await ctx.db.channel.findUnique({ where, select: { autonomyLevel: true } }))?.autonomyLevel === 'L0';
}

const quotedTitle = (c: Pick<CandidateSnap, 'key' | 'title'>) => `${c.key} "${c.title.length > 60 ? `${c.title.slice(0, 59)}…` : c.title}"`;

/** "story 2": the story by its place among the episode's stories, for a sentence about a hold it is on. */
function numberedOf(snap: Partial<Pick<EpisodeSnapshot, 'candidates'>>, projectId: string): string {
  if (!snap.candidates) return 'story 1';
  const n = byRank(snap.candidates.filter(inEpisode)).findIndex((c) => c.projectId === projectId) + 1;
  return n ? `story ${n}` : 'the story';
}

/** Stop 1's key: story 1 and the Judge's pass on the script read (its script, when a person approved it). */
export const firstScriptKey = (projectId: string, passId: string) => `${FIRST_SCRIPT}:${projectId}:${passId}`;
/** Stop 2's key: the story watched and the pass on its render. */
export const firstWatchKey = (projectId: string, judgementId: string) => `${FIRST_WATCH}:${projectId}:${judgementId}`;
const FIRST_WATCH_REFUSED = 'first-watch-refused:';
/** The key of the hold that says the story could not be rendered again as the owner asked at Stop 2. */
export const firstWatchRefusedKey = (projectId: string, storyboardId: string) =>
  `${FIRST_WATCH_REFUSED}${projectId}:${storyboardId}`;

/** The key of the hold that asks for what the story's share is short of for the render of that answer (KI-984). */
export const firstWatchBudgetKey = (projectId: string, changeId: string) => `${FIRST_WATCH_BUDGET}${projectId}:${changeId}`;

/** Story 1 and the pass (or, approved by a person, the script) a Stop 1 key is about (null: another key). */
export function firstScriptOfKey(key: string): { projectId: string; passId: string } | null {
  if (!key.startsWith(`${FIRST_SCRIPT}:`)) return null;
  const [projectId, passId] = key.slice(FIRST_SCRIPT.length + 1).split(':');
  return projectId && passId ? { projectId, passId } : null;
}

/**
 * Why story 1 is no longer at the script Stop 1 asks the owner to read, as a clause (null: it still is). L0-EP: its
 * owner had it voiced on its own page (FIRST_PASSED then records it as "Looks good" would), or it is being written
 * again (the stop comes back on its new script). Its jobs alone do not move it: a step started from its page leaves
 * SCRIPT_APPROVED in the same transaction (ProjectService.voiceJob), and nothing else runs on it there.
 */
export function firstScriptMovedOn(m: Pick<MemberSnap, 'status' | 'archived'>): string | null {
  if (m.archived) return 'it is out of the episode';
  if (m.status === 'FAILED') return 'a step on it failed';
  if (m.status === 'SCRIPT_APPROVED') return null;
  return statusIndex(m.status) > statusIndex('SCRIPT_APPROVED') ? `its owner had it voiced on its page (${m.status})` : `it is back at ${m.status}`;
}

/**
 * Stop 1, when the facts answered it since (null: they have not): story 1 left its approved script (firstScriptMovedOn).
 * The Director clears it itself (DirectorCtx.clearAnsweredHold); "Looks good" is then recorded from the facts
 * (FIRST_PASSED), or the stop comes back on its new script. Never "Make the rest".
 */
export function firstScriptAnswered(snap: Pick<EpisodeSnapshot, 'members' | 'escalations' | 'episode'>): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  const of = escalation ? firstScriptOfKey(escalation.key) : null;
  if (!escalation || !of) return null;
  const m = snap.members.find((x) => x.projectId === of.projectId);
  const moved = m ? firstScriptMovedOn(m) : 'it is out of the episode';
  return moved ? { escalationId: escalation.id, heldAt, why: `story 1 moved on since its script was approved (${moved})` } : null;
}

/** The story and the judgement of the render a Stop 2 key is about (null: another key). */
export function firstWatchOfKey(key: string): { projectId: string; judgementId: string } | null {
  if (!key.startsWith(`${FIRST_WATCH}:`)) return null;
  const [projectId, judgementId] = key.slice(FIRST_WATCH.length + 1).split(':');
  return projectId && judgementId ? { projectId, judgementId } : null;
}

/**
 * Why the story is no longer the finished one Stop 2 shows, as a clause (null: it still is). L0-EP: its owner makes it
 * again on its own pages (voiced again, storyboarded or rendered again: a job runs on it, it is back before its
 * narration, a step failed, or a newer render of it was finished and advised on), and the stop waits for the new render.
 */
export function firstMovedOn(m: Pick<MemberSnap, 'status' | 'archived' | 'activeJobs' | 'advised'>, judgementId: string): string | null {
  if (m.archived) return 'it is out of the episode';
  if (m.activeJobs.length) return `${m.activeJobs.join(', ')} running on it`;
  if (m.status === 'FAILED') return 'a step on it failed';
  if (statusIndex(m.status) < statusIndex('VOICE_COMPLETE')) return `it is back at ${m.status}`;
  if (m.advised?.judgementId && m.advised.judgementId !== judgementId) return 'a newer render of it was finished';
  return null;
}

/**
 * The story on a hold its "Fix this" came to (KI-984; null: another key): its share or the episode's budget is short of
 * the render (`changeId`: the answer the hold is about), or the render could not be asked for from here.
 */
function firstFixOfKey(key: string): { projectId: string; changeId: string | null } | null {
  const prefix = [FIRST_WATCH_BUDGET, FIRST_WATCH_REFUSED].find((p) => key.startsWith(p));
  const [projectId, of] = prefix ? key.slice(prefix.length).split(':') : [];
  return projectId ? { projectId, changeId: prefix === FIRST_WATCH_BUDGET ? (of ?? null) : null } : null;
}

/**
 * Why nothing is asked any more for the render of the story's fix, as a clause (null: it still is): the owner had the
 * story rendered on its own page meanwhile. The question stayed open beside that render, asking for money for another.
 * Only a render answers it: for as long as none was asked for since, the Director would set the same question again.
 */
function firstFixAnswered(m: Pick<MemberSnap, 'archived' | 'activeJobs' | 'lastRender'>, since: Date): string | null {
  if (m.archived) return 'it is out of the episode';
  if (m.activeJobs.includes('ANIMATION_RENDER')) return 'a render of it was started on its own page';
  return m.lastRender && m.lastRender.at.getTime() > since.getTime() ? 'it was rendered again on its own page' : null;
}

/**
 * Stop 2, when the facts answered it since (null: they have not): the story moved on (firstMovedOn), so the render it
 * shows is not the one to watch any more. The Director clears it itself (DirectorCtx.clearAnsweredHold), and the stop
 * comes back on the new render. Never "Make the rest": only the owner's answer lets the others start. So are the holds
 * that a "Fix this" there came to (KI-984, firstFixAnswered).
 */
export function firstWatchAnswered(
  snap: Pick<EpisodeSnapshot, 'members' | 'escalations' | 'episode'> & Partial<Pick<EpisodeSnapshot, 'resumes' | 'candidates'>>,
): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  const fix = escalation ? firstFixOfKey(escalation.key) : null;
  if (escalation && fix) {
    const asked = snap.resumes?.find((r) => r.id === fix.changeId)?.createdAt ?? heldAt;
    const story = snap.members.find((x) => x.projectId === fix.projectId);
    const done = story ? firstFixAnswered(story, asked) : 'it is out of the episode';
    const why = `nothing more is asked for the fix to ${numberedOf(snap, fix.projectId)} (${done})`;
    return done ? { escalationId: escalation.id, heldAt, why } : null;
  }
  const of = escalation ? firstWatchOfKey(escalation.key) : null;
  if (!escalation || !of) return null;
  const m = snap.members.find((x) => x.projectId === of.projectId);
  const moved = m ? firstMovedOn(m, of.judgementId) : 'it is out of the episode';
  return moved ? { escalationId: escalation.id, heldAt, why: `${numberedOf(snap, of.projectId)} moved on since it was finished (${moved}): it is watched again once its new render is finished` } : null;
}

/**
 * What came of the owner's newest "Fix this" on the story's finished render: nothing yet (ASK for the render again), a
 * new render (RENDERING), or nothing at all, because that render FAILED or was not started (REFUSED: its owner went on
 * from the hold that said it cannot be, or, KI-984, kept the video as it is where the hold asked for more for it).
 *
 * KI-968: the last two were read as the first two. A render that failed counted as one being made, so the episode
 * waited for it for ever; a refused one was asked for again at every "Go on", and refused again. The finished render
 * had no button to keep it either way.
 */
export function fixOutcome(
  snap: Pick<EpisodeSnapshot, 'resumes'>,
  x: Pick<FirstStoryLoad, 'projectId' | 'renderedAt' | 'renderFailed'> & { storyboardId: string },
  change: Pick<ResumeSnap, 'id' | 'createdAt'>,
): 'ASK' | 'RENDERING' | 'FAILED' | 'REFUSED' {
  const since = (at: Date | null | undefined) => !!at && at.getTime() > change.createdAt.getTime();
  if (since(x.renderedAt)) return x.renderFailed ? 'FAILED' : 'RENDERING';
  const wentOn = resumedFor(snap, firstWatchRefusedKey(x.projectId, x.storyboardId), 'CONTINUE');
  const budgetKey = firstWatchBudgetKey(x.projectId, change.id);
  const kept = [budgetKey, episodeShortKey(budgetKey)].some((key) => resumedFor(snap, key, 'ACCEPT'));
  return since(wentOn?.createdAt) || kept ? 'REFUSED' : 'ASK';
}

/** What Stop 2 says of a fix that came to nothing, before its owner is asked about the same render again. */
const FIX_CAME_TO_NOTHING = {
  FAILED: 'The fix asked for on it was not made (its new render failed), so this render is still the one to keep.',
  REFUSED: 'The fix asked for on it was not made (nothing was rendered), so this render is still the one to keep.',
} as const;

/**
 * SCRIPTING while the option waits (null: it does not): story 1 is written, read by the owner (Stop 1), made, and
 * watched (Stop 2); then each story they ask for next (KI-1008) is written, made and watched the same way, without a
 * Stop 1. A CHANGE is acted on once (a revision or a render asked for since it).
 */
export function decideFirstStory(snap: EpisodeSnapshot, live: readonly CandidateSnap[], x: FirstStoryLoad | null): Decision<FirstStoryAction> | null {
  if (!firstStoryPending(snap.episode)) return null;
  const making = storyBeingMade(snap, live);
  const c = making?.story;
  const n = making?.n ?? 1;
  const m = c ? snap.members.find((p) => p.projectId === c.projectId) : undefined;
  if (!c || !m || !x || x.projectId !== m.projectId) return { kind: 'wait', why: `the ${n > 1 ? 'next' : 'first'} story is being written; the others wait until the owner has watched it` };
  const story = quotedTitle(c);
  const numbered = `story ${n} ${story}`;
  if (snap.episode.firstStoryProjectId !== m.projectId) {
    const approved = !!x.script && !!m.script && m.status !== 'FAILED';
    // KI-1008: a story asked for next has no stop to read its script: it goes on once its script is approved.
    if (n > 1 && approved && statusIndex(m.status) >= statusIndex('SCRIPT_APPROVED')) {
      return { kind: 'act', action: { kind: 'FIRST_PASSED', projectId: m.projectId, candidateKey: c.key, scriptVersion: x.script!.version }, why: `${numbered} has its script v${x.script!.version} approved: it is made now, before the others` };
    }
    // L0-EP: its owner had it voiced on its page (past its approved script, as at L0, where they make every step): the
    // stop to read the script is passed, and recorded as "Looks good" records it.
    if (approved && statusIndex(m.status) > statusIndex('SCRIPT_APPROVED')) {
      return { kind: 'act', action: { kind: 'FIRST_PASSED', projectId: m.projectId, candidateKey: c.key, scriptVersion: x.script!.version }, why: `${numbered} was voiced on its own page after its script v${x.script!.version} was approved: the stop to read the script is passed` };
    }
    if (n > 1) return { kind: 'wait', why: `${numbered} is being written: it is made once its script is approved` };
    if (m.status !== 'SCRIPT_APPROVED' || !m.script || !x.script) return { kind: 'wait', why: `${numbered} is being written: the owner reads its script once it is approved` };
    const key = firstScriptKey(m.projectId, x.script.judgementId ?? x.script.id);
    const change = resumedFor(snap, key, 'CHANGE');
    if (change) {
      if (x.revisedAt && x.revisedAt.getTime() >= change.createdAt.getTime()) return { kind: 'wait', why: `${numbered}'s script is being changed as the owner asked` };
      return { kind: 'act', action: { kind: 'FIRST_REVISE', projectId: m.projectId, candidateKey: c.key, baseVersion: x.script.version, words: change.note ?? '' }, why: `the owner asked for a change to ${numbered}'s script` };
    }
    // "Looks good" sets first_story_project_id in the same transaction as the answer: an answer without it is not one.
    return {
      kind: 'hold',
      hold: {
        kind: 'first-script',
        code: 'first-script',
        key,
        // judgementId null: a person approved it (L0-EP: at L0 the Judge decides nothing on it).
        message: `Story ${story}'s script v${x.script.version} ${x.script.judgementId ? 'passed the Judge' : 'is approved'}: read it before anything is voiced (the other stories wait, nothing spent on them)`,
        choices: [
          { action: 'CONTINUE', label: 'Looks good: voice it, storyboard it and render it' },
          { action: 'CHANGE', label: 'Change this: revise the script as I say' },
        ],
        numbers: { scriptVersion: x.script.version },
      },
    };
  }
  if (!x.render) return { kind: 'wait', why: `${numbered} is being voiced, storyboarded and rendered: the owner watches it once its render is finished (and passed, where the Judge decides it)` };
  const key = firstWatchKey(m.projectId, x.render.judgementId);
  const change = resumedFor(snap, key, 'CHANGE');
  const fix = change ? fixOutcome(snap, { ...x, storyboardId: x.render.storyboardId }, change) : null;
  if (change && fix === 'RENDERING') {
    return { kind: 'wait', why: `${numbered} is being rendered again with the owner's fixes` };
  }
  if (change && fix === 'ASK') {
    return {
      kind: 'act',
      action: { kind: 'FIRST_RENDER_AGAIN', projectId: m.projectId, candidateKey: c.key, title: c.title, renderId: x.render.id, storyboardId: x.render.storyboardId, words: change.note ?? '', change: { id: change.id, createdAt: change.createdAt } },
      why: `the owner asked for a fix to ${numbered}`,
    };
  }
  const moved = firstMovedOn(m, x.render.judgementId);
  if (moved) {
    const until = 'the owner watches it once its new render is finished';
    return { kind: 'wait', why: `${numbered} is being made again (${moved}): ${until}` };
  }
  // KI-968: under the same key, so the owner's next "Fix this" is a new one, and "Make the rest" keeps this render.
  const unmade = fix === 'FAILED' || fix === 'REFUSED' ? FIX_CAME_TO_NOTHING[fix] : null;
  const { advice } = x.render;
  // PHONE-5: what it was made without, as the snapshot reads it of the story's newest finished render (this one).
  const said = [m.missing, unmade].filter(Boolean).join(' ');
  const others = n > 1 ? 'the next story is' : 'the other stories are';
  return {
    kind: 'hold',
    hold: {
      kind: 'first-watch',
      code: 'first-watch',
      key,
      message: advice
        ? `Story ${story} is finished: watch it before ${others} made. ${said ? `${said} ` : ''}"Make the rest" keeps this render as story ${n}. The Judge only advised on it (${advice.verdict}): ${advice.summary}`.slice(0, 1900)
        : `Story ${story} is finished and passed the Judge: watch it before ${others} made${said ? `. ${said}` : ''}`,
      choices: [
        { action: 'CONTINUE', label: 'Make the rest: start the other stories' },
        { action: 'CHANGE', label: 'Fix this: render it again as I say' },
      ],
      // KI-1008: which story it is, for whoever names it by its number (absent on a hold set before: story 1).
      numbers: { story: n },
    },
  };
}

/** The owner's words as a script brief (ReviseScriptInput's brief: at least a sentence). */
export const ownerScriptBrief = (words: string) =>
  `The owner read this script before it was voiced and asked for this change, in their words: "${words.trim().slice(0, RENDER_WORDS_MAX)}". Rewrite the script so it does what they asked. Keep every claim backed by the research, and keep the hook and the payoff.`;

async function applyRevise(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<FirstStoryAction, { kind: 'FIRST_REVISE' }>): Promise<Applied> {
  const scripts = ctx.deps.scripts;
  if (!scripts) return { hold: scriptsMissingHold(`revise ${a.candidateKey}'s script as the owner asked`) };
  const refused = await startRefusal(ctx.db, a.projectId);
  if (refused) return { hold: cannotStartHold(refused, `the change to ${a.candidateKey}'s script`) };
  const member = (await episodeBudget(ctx.db, snap.episode.id)).members.find((x) => x.projectId === a.projectId);
  const estimateUsd = await stepEstimateUsd(ctx.db, a.projectId, 'SCRIPT');
  const budget = budgetCheck(member?.spentUsd ?? 0, estimateUsd, member?.capUsd ?? snap.episode.storyCapUsd, `Changing ${a.candidateKey}'s script`, "the episode's cap per story");
  const cannot = (why: string): Applied => ({
    // A hold of its own kind (config, as a step that cannot start): the page shows it as a hold, not as the stop.
    hold: {
      kind: 'config',
      code: 'first-refused',
      key: `first-script-refused:${a.projectId}:${a.baseVersion}`,
      message: `Story ${a.candidateKey}'s script cannot be changed from here: ${why}. Change it on the story's script page; the first story's script comes back to you once the Judge passes it`,
      choices: [{ action: 'CONTINUE', label: 'Go on: I changed it on its page' }],
    },
  });
  if (!budget.ok) return cannot(budget.reason ?? "the story's budget does not cover it");
  try {
    await scripts.reviseScript(a.projectId, { baseVersion: a.baseVersion, brief: ownerScriptBrief(a.words) }, DIRECTOR_ACTOR);
  } catch (err) {
    if (err instanceof ConflictError) return cannot(err.message);
    throw err;
  }
  ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId, baseVersion: a.baseVersion }, "the Director asked for story 1's script to be changed as the owner said");
  return 'did';
}

async function applyRenderAgain(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<FirstStoryAction, { kind: 'FIRST_RENDER_AGAIN' }>): Promise<Applied> {
  if (!ctx.deps.fixes) return { hold: scriptsMissingHold(`render ${a.candidateKey} again as the owner asked`) };
  const back = 'Keep it as it is: show me the finished story again';
  const cannot = (why: string): HoldSpec => ({
    kind: 'config',
    code: 'first-refused',
    key: firstWatchRefusedKey(a.projectId, a.storyboardId),
    message:
      `Story ${a.candidateKey} cannot be rendered again from here: ${why}. Fix it on the story's storyboard page and ` +
      'render it again there, or go on: the finished story comes back to you as it is',
    choices: [{ action: 'CONTINUE', label: back }],
  });
  // The owner asked for this once: where it cannot be done (its storyboard cannot be priced or read, the renderer
  // refuses it), they are told so in the hold above, never left with a Director that fails on every look.
  try {
    const story = `Story ${quotedTitle({ key: a.candidateKey, title: a.title })}`;
    // KI-984: a story past its share is asked for the render's price, on a hold of its own. It was refused here.
    const ask = {
      projectId: a.projectId,
      story,
      // KI-968: the whole note, in lines the render job can read; each time and scene it names with its key (PAGES-4).
      fixes: ownerFixes(aimWords(a.words, await scenesOf(ctx.db, a.renderId)).words),
      what: 'its render again as its owner asked',
      key: firstWatchRefusedKey(a.projectId, a.storyboardId),
      budgetKey: firstWatchBudgetKey(a.projectId, a.change.id),
      askedAt: a.change.createdAt,
      keep: { action: 'ACCEPT' as const, label: back },
      cannot,
    };
    const done = await askForRender(ctx, snap, ask, lockEpisode);
    if (done === 'did') ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId }, 'the Director asked for the story to be rendered again as the owner said');
    return done;
  } catch (err) {
    ctx.logger.warn({ err, episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId }, "the story cannot be rendered again as the owner asked");
    return { hold: cannot(err instanceof Error ? err.message.replace(/\.$/, '') : String(err)) };
  }
}

/**
 * FIRST_PASSED (L0-EP): story 1 was voiced on its own page, past its approved script: the stop to read it is passed,
 * recorded as "Looks good" records it (first_story_project_id), under the episode's lock and only while the option
 * waits, nothing is held, and the story passed is still the one the decision saw (none; or a story that is out since,
 * whose replacement was never let through). KI-1008: so does a story asked for next, once its script is approved.
 *
 * The story's Autopilot is then told, as "Looks good" tells it. It looks before the Director does when the script's job
 * settles, and waits, for the story is not let through yet. Nothing else would have it look again: above L0 the story
 * would stand at its approved script for good, while the page asks for nothing. At L0 the look starts no step.
 */
async function applyPassed(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<FirstStoryAction, { kind: 'FIRST_PASSED' }>): Promise<Applied> {
  const done = await ctx.db.$transaction(async (tx) => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || e.status !== 'SCRIPTING' || e.holdReason !== null || !e.oneStoryFirst || e.restStartedAt) return false;
    if (e.firstStoryProjectId !== (snap.episode.firstStoryProjectId ?? null)) return false;
    await tx.episode.update({ where: { id: e.id }, data: { firstStoryProjectId: a.projectId } });
    return true;
  });
  if (!done) return { wait: 'the episode changed meanwhile' };
  ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId, scriptVersion: a.scriptVersion }, 'the story made on its own goes on past its approved script');
  ctx.nudgeMembers([a.projectId], 'the story made on its own is let through');
  return 'did';
}

export async function applyFirstStory(ctx: DirectorCtx, snap: EpisodeSnapshot, action: FirstStoryAction): Promise<Applied> {
  if (action.kind === 'FIRST_PASSED') return applyPassed(ctx, snap, action);
  return action.kind === 'FIRST_REVISE' ? applyRevise(ctx, snap, action) : applyRenderAgain(ctx, snap, action);
}
