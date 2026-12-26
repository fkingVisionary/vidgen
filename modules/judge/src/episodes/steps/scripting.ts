import { statusIndex } from '@docengine/core';
import type { Applied, Decision, DirectorCtx, EpisodeSnapshot, Handler, MemberSnap } from '../director-ctx.ts';
import { applyReconcile, decideReconcile, liveStories, type ReconcileAction } from './commissioning.ts';
import { applyFirstStory, askedNext, decideFirstStory, loadFirstStory, storiesTargetNow, type FirstStoryAction, type FirstStoryLoad } from './first-story.ts';

/**
 * SCRIPTING (docs/design/ANTHOLOGY_EPISODES.md §1.3, §3.6). The episode's accepted stories go through their story and
 * script stages under the Autopilot, each held at its approved script (memberHold) until the episode narrates. The
 * Director reconciles what their facts say (an approved architecture or script under the format's runtime floor
 * rejects the story: ledger `runtime:`; never one a person approved, KI-968), takes the episode back to COMMISSIONING when a story is out and must be
 * replaced, and moves it to ORDERING once every story the episode tells has an approved script.
 *
 * An episode made one story first (PILOT-SAFE-1, steps/first-story.ts) tells one story until the owner taps "Make the
 * rest": SCRIPTING holds it for the owner's two stops on that story, then sends the episode back to COMMISSIONING for
 * the others. The story made first is past its approved script by then (rendered): it counts as scripted. KI-1008: where
 * the owner asks for one story next, it goes back for that one alone, and holds the episode for them again once it is made.
 */

/** The project status a story waits at once its script is approved (memberHold). */
const SCRIPTED = 'SCRIPT_APPROVED';

export type ScriptingAction = ReconcileAction | FirstStoryAction;

/**
 * A story with its approved script: at SCRIPT_APPROVED, or anywhere past it: the story an episode made first, and
 * (L0-EP) a story its owner had voiced on its own page before the episode narrates (at L0 they make every step).
 */
function scripted(_snap: EpisodeSnapshot, m: MemberSnap): boolean {
  if (!m.script) return false;
  return m.status !== 'FAILED' && statusIndex(m.status) >= statusIndex(SCRIPTED);
}

export function decideScripting(snap: EpisodeSnapshot, first: FirstStoryLoad | null = null): Decision<ScriptingAction> {
  const reconcile = decideReconcile(snap);
  if (reconcile) return reconcile;
  const live = liveStories(snap);
  const target = storiesTargetNow(snap);
  if (live.length < target) {
    const next = askedNext(snap);
    const released = snap.episode.oneStoryFirst && (snap.episode.firstCommissions ?? 0) < target;
    const reason = next
      ? `The owner watched story ${live.length} and asked for ${next.key} "${next.title}" next: it is commissioned on its own`
      : released
        ? `The owner watched ${live.length > 1 ? `story ${live.length}` : 'the first story'} and chose to make the rest: the other ${target - live.length} stories are commissioned`
        : `${live.length} of the ${target} stories are in the episode: a replacement is commissioned`;
    return { kind: 'status', to: 'COMMISSIONING', reason };
  }
  const firstStory = decideFirstStory(snap, live, first);
  if (firstStory) return firstStory;
  const members = live.map((c) => snap.members.find((m) => m.projectId === c.projectId)!);
  const waiting = members.filter((m) => !scripted(snap, m));
  if (waiting.length) return { kind: 'wait', why: `${members.length - waiting.length} of ${members.length} scripts are approved` };
  return { kind: 'status', to: 'ORDERING', reason: `Every story's script is approved (${members.length} of ${target}): the Director writes the running order, checks its estimated runtime and asks the Judge about it before any story is narrated` };
}

export async function applyScripting(ctx: DirectorCtx, snap: EpisodeSnapshot, action: ScriptingAction): Promise<Applied> {
  return action.kind === 'RECONCILE' ? applyReconcile(ctx, action) : applyFirstStory(ctx, snap, action);
}

/** The script, render and asks of the story being made while the option waits (null otherwise: one look reads nothing more). */
export const loadScripting = (ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<FirstStoryLoad | null> => loadFirstStory(ctx, snap, liveStories(snap));

export const scripting: Handler<ScriptingAction, FirstStoryLoad | null> = { load: loadScripting, decide: decideScripting, apply: applyScripting };
