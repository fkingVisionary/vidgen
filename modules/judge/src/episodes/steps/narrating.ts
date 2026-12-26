import type { Applied, Decision, DirectorCtx, EpisodeSnapshot } from '../director-ctx.ts';
import { loadProductionView, memberOf, narratedOrLater, recordedCheck, standbyOf, type ProductionView } from '../production-facts.ts';
import { alreadyAccepted, measuredAction, runtimeAdjustmentsUsed, runtimeCheckKey, storySec, type RuntimeStory } from '../runtime.ts';
import { applyReconcile, decideReconcile, liveStories, type ReconcileAction } from './commissioning.ts';
import { channelRefusal, cannotStartHold, resumedFor } from './common.ts';
import { applyReleaseStandby, orderedStories, standbyOut, type ReleaseStandbyStep } from './ordering.ts';
import { applyRuntime, applyTighten, notCut, notCutClause, pendingTighten, TIGHTEN_FROM, type RuntimeActionStep, type TightenStep } from './runtime-actions.ts';
import { watched } from './waiting.ts';

/**
 * NARRATING (docs/design/ANTHOLOGY_EPISODES.md §5.6, §6.6). The running order passed: the Autopilot narrates each
 * story (its pronunciation pass, its VOICE gate) and holds it at VOICE_COMPLETE (memberHold) until the measured
 * runtime is checked. The frame is written and narrated in PRODUCING, for the final order. The Director:
 *
 *   1. reconciles the stories' facts; releases a standby whose commission or research failed;
 *   2. goes back to ORDERING when a slot is open (a story replaced by the owner, say): the order is judged again;
 *   3. waits for every story at VOICE_COMPLETE (or past it: storyboarded or rendered before a replacement brought the
 *      episode back; a story rendered in the order in force is measured by its render, whatever its project's status)
 *      with an approved, complete narration of its approved script; meanwhile a story rewound for a tighten whose
 *      revision did not start has it asked again (its script unchanged: nothing narrated is thrown away by it);
 *   4. checks the measured runtime (MEASURED, keyed by the narrations' assembly ids, measured again before any tighten
 *      is asked again) and carries out its action: in the window, the standby released to reserve and PRODUCING;
 *      under it, the standby promoted or a story added (under canCommit; `budget` when it does not fit) and ORDERING;
 *      over it, the weakest dropped (a new order by code, no Judge) and PRODUCING, or the longest story that may be cut
 *      tightened (rewound to its approved script, "cut to N s"), staying here; the owner (`runtime`) when none of
 *      these can be made. None of it for a length the owner already went on at for this order (alreadyAccepted,
 *      KI-979): it is recorded and the episode goes on. A story storyboarded or rendered, or tightened once in the
 *      order version, is never cut (notCut). PRODUCING releases the stories' holds: every member is nudged with the
 *      status change (KI-122).
 */

export type NarratingAction = ReconcileAction | ReleaseStandbyStep | RuntimeActionStep | TightenStep;

export interface NarratingExtra {
  view: ProductionView;
}

const minutes = (s: number) => `${(s / 60).toFixed(1).replace(/\.0$/, '')} min`;

/** The measured check's key and its check as computed now (null: a story is not narrated yet: `waiting` says which). */
export function measuredOf(snap: EpisodeSnapshot, view: ProductionView): { key: string; check: ReturnType<typeof measuredAction> } | { waiting: string[]; narrated: number; of: number } {
  const live = liveStories(snap);
  const waiting: string[] = [];
  const stories: RuntimeStory[] = [];
  const ids: string[] = [];
  for (const c of live) {
    const m = memberOf(snap, c);
    const fact = view.stories.get(c.key);
    const fixed = !!notCut(snap, view, c);
    // Rendered in the order in force, its project rewound by hand since (rewoundStoryHold): the episode goes on with
    // its render, which is measured (its length, keyed by the render).
    const segment = view.segments.find((s) => s.role === 'STORY' && s.candidateId === c.id);
    if (m && !narratedOrLater(m) && segment?.status === 'RENDERED' && segment.animationRenderId && segment.durationMs) {
      ids.push(`render:${segment.animationRenderId}`);
      stories.push({ key: c.key, sec: storySec(segment.durationMs), commissionScore: c.commissionScore ?? 0, fixed: true });
      continue;
    }
    // Narrated: held at VOICE_COMPLETE with nothing running, or past it (storyboarded or rendered before the episode came
    // back from PRODUCING for a replacement: its narration is final).
    if (!m || !narratedOrLater(m) || (m.status === 'VOICE_COMPLETE' && m.activeJobs.length) || !fact?.voice) {
      waiting.push(c.key);
      continue;
    }
    ids.push(fact.voice.id);
    stories.push({ key: c.key, sec: storySec(fact.voice.totalDurationMs), commissionScore: c.commissionScore ?? 0, fixed });
  }
  if (waiting.length) return { waiting, narrated: stories.length, of: live.length };
  const key = runtimeCheckKey('MEASURED', snap.episode.orderVersion, ids);
  const recorded = recordedCheck(view, key);
  if (recorded) return { key, check: recorded.check };
  const settings = snap.episode.settings!;
  return {
    key,
    check: measuredAction({ settings, pitchedStories: snap.episode.pitchedStories, orderVersion: snap.episode.orderVersion, adjustmentsUsed: runtimeAdjustmentsUsed(view.checks.map((c) => ({ key: c.key, action: c.check.action })), key), standby: standbyOf(snap)?.key ?? null }, stories),
  };
}

export function decideNarrating(snap: EpisodeSnapshot, x: NarratingExtra): Decision<NarratingAction> {
  const { view } = x;
  const settings = snap.episode.settings;
  if (!settings) return { kind: 'hold', hold: { kind: 'config', code: 'config', key: 'settings-unreadable', message: "The episode's settings cannot be read, so its measured runtime cannot be checked", choices: [{ action: 'CONTINUE', label: 'Go on: the settings are repaired' }] } };
  const reconcile = decideReconcile(snap);
  if (reconcile) return reconcile;
  const out = standbyOut(snap);
  if (out) return { kind: 'act', action: { kind: 'RELEASE_STANDBY', candidateId: out.c.id, candidateKey: out.c.key, to: out.to, why: out.why, ledger: false }, why: out.why };

  const live = liveStories(snap);
  const target = snap.episode.storiesTarget;
  if (live.length < target || live.some((c) => c.status === 'RESEARCHING')) {
    return { kind: 'status', to: 'ORDERING', reason: `${live.filter((c) => c.status === 'ACCEPTED').length} of the ${target} stories are in the episode: a story is found for the open slot, and the running order is written and judged again` };
  }

  const v = snap.episode.orderVersion;
  const measured = measuredOf(snap, view);
  if ('waiting' in measured) {
    // A story rewound for a tighten whose revision did not start (refused after the rewind, or the Director stopped
    // between the two): its revision is asked again while its script is unchanged. Once it is narrated again, the
    // runtime is measured again first (a new key), and a story tightened once in this order is not cut again.
    const measuredKeys = [...new Set(view.checks.filter((c) => c.check.stage === 'MEASURED' && c.check.orderVersion === v).map((c) => c.key))].reverse();
    const again = pendingTighten(snap, view, measuredKeys, ['SCRIPT_APPROVED'], settings.format);
    if (again) return { kind: 'act', action: again, why: `${again.candidateKey}'s script is cut to ${again.sec} s for the measured runtime (its revision asked again)` };
    return { kind: 'wait', why: `${measured.narrated} of ${measured.of} stories are narrated (${measured.waiting.join(', ')} ${measured.waiting.length === 1 ? 'is' : 'are'} not yet)` };
  }
  const { key, check } = measured;
  const recorded = recordedCheck(view, key);
  const standby = standbyOf(snap);
  const release = (why: string): Decision<NarratingAction> => ({ kind: 'act', action: { kind: 'RELEASE_STANDBY', candidateId: standby!.id, candidateKey: standby!.key, to: 'RESERVE', why, ledger: true }, why });
  const produce = (how: string): Decision<NarratingAction> => ({ kind: 'status', to: 'PRODUCING', reason: `The measured runtime is ${minutes(check.totalSec)}${how}: the stories are storyboarded and rendered now, and the frame is written for running order v${v}` });

  const accepted = alreadyAccepted(snap, view, check);
  if (!recorded) {
    if (accepted) {
      return { kind: 'act', action: { kind: 'RUNTIME', key, check: { ...check, action: 'ESCALATE', target: null }, note: accepted }, why: `the measured runtime is ${minutes(check.totalSec)}: ${accepted}` };
    }
    if (check.action === 'ADD_STORY' && resumedFor(snap, `budget:runtime-add:${key}`, 'PROCEED')) {
      return { kind: 'act', action: { kind: 'RUNTIME', key, check: { ...check, action: 'ESCALATE', target: null }, wanted: 'ADD_STORY' }, why: 'the owner chose to go on without a story more' };
    }
    if (check.action === 'ADD_STORY') {
      if ('unreadable' in snap.budget) return { kind: 'wait', why: "the episode's budget cannot be read" };
      const refused = channelRefusal(snap);
      if (refused) return { kind: 'hold', hold: cannotStartHold(refused, 'a story more for the runtime') };
    }
    return { kind: 'act', action: { kind: 'RUNTIME', key, check }, why: `the measured runtime is ${minutes(check.totalSec)}: ${check.action}${check.target ? ` ${check.target}` : ''}` };
  }
  if (recorded.wanted) {
    if (standby) return release(`the owner went on at the measured ${minutes(check.totalSec)}: standby ${standby.key} is not needed`);
    return produce(` (the owner went on without ${recorded.wanted === 'ADD_STORY' ? 'a story more' : recorded.wanted})`);
  }
  switch (check.action) {
    case 'IN_WINDOW':
      if (standby) return release(`the measured runtime is ${minutes(check.totalSec)}, inside the window: standby ${standby.key} is not needed`);
      return produce(`, inside the episode's ${minutes(check.window.minSec)}–${minutes(check.window.maxSec)}`);
    case 'ESCALATE': {
      const holdKey = `runtime:${key}`;
      const answered = resumedFor(snap, holdKey, 'PROCEED');
      if (answered || accepted) {
        const how = answered ? 'the owner went on' : accepted!;
        if (standby) return release(`the measured runtime is ${minutes(check.totalSec)}, outside the window, and ${how}: standby ${standby.key} is not needed`);
        return produce(` (outside the window; ${how})`);
      }
      const over = check.totalSec > check.window.maxSec;
      return {
        kind: 'hold',
        hold: {
          kind: 'runtime',
          code: 'runtime-window',
          key: holdKey,
          message: `The stories' narration measures ${minutes(check.totalSec)} with the frame's planned parts, ${over ? 'over' : 'under'} the episode's ${minutes(check.window.minSec)}–${minutes(check.window.maxSec)}, and the Director cannot ${over ? 'cut' : 'add'} more on its own${over && notCutClause(snap, view, live) ? ` (${notCutClause(snap, view, live)})` : ''}`,
          choices: [{ action: 'PROCEED', label: `Go on at ${minutes(check.totalSec)}` }, { action: 'CONTINUE', label: 'I changed a story: measure again' }],
          numbers: { totalSec: check.totalSec, minSec: check.window.minSec, maxSec: check.window.maxSec },
        },
      };
    }
    case 'TIGHTEN': {
      // Asked once the check is recorded; asked again only while the measure it was keyed on stands (this key).
      const t = pendingTighten(snap, view, [key], TIGHTEN_FROM, settings.format);
      if (t) return { kind: 'act', action: t, why: `${t.candidateKey}'s script is cut to ${t.sec} s for the measured runtime` };
      return { kind: 'wait', why: `${check.target}'s script is being tightened for the runtime` };
    }
    default:
      // PROMOTE_STANDBY, ADD_STORY and DROP move the episode on in the transaction that records them.
      return { kind: 'wait', why: `the measured check's ${check.action} is carried out` };
  }
}

async function loadNarrating(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<NarratingExtra> {
  return { view: await loadProductionView(ctx.db, snap) };
}

export async function applyNarrating(ctx: DirectorCtx, snap: EpisodeSnapshot, action: NarratingAction, x: NarratingExtra): Promise<Applied> {
  switch (action.kind) {
    case 'RECONCILE':
      return applyReconcile(ctx, action);
    case 'RELEASE_STANDBY':
      return applyReleaseStandby(ctx, snap, action);
    case 'RUNTIME':
      return applyRuntime(ctx, snap, x.view, action, orderedStories(snap, x.view) ?? []);
    case 'TIGHTEN':
      return applyTighten(ctx, snap, action);
  }
}

/** Its waits kept for the dashboard and watched for a stall (waiting.ts). */
export const narrating = watched<NarratingAction, NarratingExtra>({ load: loadNarrating, decide: decideNarrating, apply: applyNarrating });
