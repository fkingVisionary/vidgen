import type { Applied, Decision, DirectorCtx, EpisodeSnapshot, Handler } from '../director-ctx.ts';
import { applyReconcile, decideReconcile, liveStories, type ReconcileAction } from './commissioning.ts';

/**
 * SCRIPTING (docs/design/ANTHOLOGY_EPISODES.md §1.3, §3.6). The episode's accepted stories go through their story and
 * script stages under the Autopilot, each held at its approved script (memberHold) until the episode narrates. The
 * Director reconciles what their facts say (an approved architecture or script under the format's runtime floor
 * rejects the story: ledger `runtime:`), takes the episode back to COMMISSIONING when a story is out and must be
 * replaced, and moves it to ORDERING once every story the episode tells has an approved script.
 */

/** The project status a story waits at once its script is approved (memberHold). */
const SCRIPTED = 'SCRIPT_APPROVED';

export function decideScripting(snap: EpisodeSnapshot): Decision<ReconcileAction> {
  const reconcile = decideReconcile(snap);
  if (reconcile) return reconcile;
  const live = liveStories(snap);
  const target = snap.episode.storiesTarget;
  if (live.length < target) return { kind: 'status', to: 'COMMISSIONING', reason: `${live.length} of the ${target} stories are in the episode: a replacement is commissioned` };
  const members = live.map((c) => snap.members.find((m) => m.projectId === c.projectId)!);
  const waiting = members.filter((m) => m.status !== SCRIPTED || !m.script);
  if (waiting.length) return { kind: 'wait', why: `${members.length - waiting.length} of ${members.length} scripts are approved` };
  return { kind: 'status', to: 'ORDERING', reason: `Every story's script is approved (${members.length} of ${target}): the Director writes the running order, checks its estimated runtime and asks the Judge about it before any story is narrated` };
}

export async function applyScripting(ctx: DirectorCtx, _snap: EpisodeSnapshot, action: ReconcileAction): Promise<Applied> {
  return applyReconcile(ctx, action);
}

export const scripting: Handler<ReconcileAction> = { decide: decideScripting, apply: applyScripting };
