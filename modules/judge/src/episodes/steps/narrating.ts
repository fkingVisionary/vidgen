import { PROJECT_STATUSES } from '@docengine/core';
import type { Applied, Decision, DirectorCtx, EpisodeSnapshot, Handler } from '../director-ctx.ts';
import { loadProductionView, memberOf, narratedOrLater, recordedCheck, standbyOf, type ProductionView } from '../production-facts.ts';
import { measuredAction, runtimeAdjustmentsUsed, runtimeCheckKey, storySec } from '../runtime.ts';
import { applyReconcile, decideReconcile, liveStories, type ReconcileAction } from './commissioning.ts';
import { channelRefusal, cannotStartHold, resumedFor } from './common.ts';
import { applyReleaseStandby, orderedStories, standbyOut, type ReleaseStandbyStep } from './ordering.ts';
import { applyRuntime, applyTighten, pendingTighten, type RuntimeActionStep, type TightenStep } from './runtime-actions.ts';

/**
 * NARRATING (docs/design/ANTHOLOGY_EPISODES.md §5.6, §6.6). The running order passed: the Autopilot narrates each
 * story (its pronunciation pass, its VOICE gate) and holds it at VOICE_COMPLETE (memberHold) until the measured
 * runtime is checked. The frame is written and narrated in PRODUCING, for the final order. The Director:
 *
 *   1. reconciles the stories' facts; releases a standby whose commission or research failed;
 *   2. goes back to ORDERING when a slot is open (a story replaced by the owner, say): the order is judged again;
 *   3. asks again for a tighten a measured check recorded and that did not happen (its story's script is unchanged);
 *   4. waits for every story at VOICE_COMPLETE (or past it: rendered before a replacement brought the episode back)
 *      with an approved, complete narration of its approved script;
 *   5. checks the measured runtime (MEASURED, keyed by the narrations' assembly ids) and carries out its action:
 *      in the window, the standby released to reserve and PRODUCING; under it, the standby promoted or a story added
 *      (under canCommit; `budget` when it does not fit) and ORDERING; over it, the weakest dropped (a new order by
 *      code, no Judge) and PRODUCING, or the longest tightened (rewound to its approved script, "cut to N s"),
 *      staying here; the owner (`runtime`) when none of these can be made. PRODUCING releases the stories' holds:
 *      every member is nudged with the status change (KI-122).
 */

export type NarratingAction = ReconcileAction | ReleaseStandbyStep | RuntimeActionStep | TightenStep;

export interface NarratingExtra {
  view: ProductionView;
}

const minutes = (s: number) => `${(s / 60).toFixed(1).replace(/\.0$/, '')} min`;

/**
 * Where a story's tighten can start from: its approved script, or narrated or later (a story already storyboarded or
 * rendered when the episode came back from PRODUCING for a replacement is rewound to its approved script first).
 */
const TIGHTEN_FROM: readonly string[] = PROJECT_STATUSES.filter((s) => s === 'SCRIPT_APPROVED' || narratedOrLater({ status: s }));

/** The measured check's key and its check as computed now (null: a story is not narrated yet: `waiting` says which). */
export function measuredOf(snap: EpisodeSnapshot, view: ProductionView): { key: string; check: ReturnType<typeof measuredAction> } | { waiting: string[]; narrated: number; of: number } {
  const live = liveStories(snap);
  const waiting: string[] = [];
  const stories: { key: string; sec: number; commissionScore: number }[] = [];
  const ids: string[] = [];
  for (const c of live) {
    const m = memberOf(snap, c);
    const fact = view.stories.get(c.key);
    // Narrated: held at VOICE_COMPLETE with nothing running, or past it (storyboarded or rendered before the episode came
    // back from PRODUCING for a replacement: its narration is final).
    if (!m || !narratedOrLater(m) || (m.status === 'VOICE_COMPLETE' && m.activeJobs.length) || !fact?.voice) {
      waiting.push(c.key);
      continue;
    }
    ids.push(fact.voice.id);
    stories.push({ key: c.key, sec: storySec(fact.voice.totalDurationMs), commissionScore: c.commissionScore ?? 0 });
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
  const measuredKeys = view.checks.filter((c) => c.check.stage === 'MEASURED' && c.check.orderVersion === v).map((c) => c.key);
  const tighten = pendingTighten(snap, view, [...new Set(measuredKeys)].reverse(), TIGHTEN_FROM, settings.format);
  if (tighten) return { kind: 'act', action: tighten, why: `${tighten.candidateKey}'s script is cut to ${tighten.sec} s for the measured runtime` };

  const measured = measuredOf(snap, view);
  if ('waiting' in measured) return { kind: 'wait', why: `${measured.narrated} of ${measured.of} stories are narrated (${measured.waiting.join(', ')} ${measured.waiting.length === 1 ? 'is' : 'are'} not yet)` };
  const { key, check } = measured;
  const recorded = recordedCheck(view, key);
  const standby = standbyOf(snap);
  const release = (why: string): Decision<NarratingAction> => ({ kind: 'act', action: { kind: 'RELEASE_STANDBY', candidateId: standby!.id, candidateKey: standby!.key, to: 'RESERVE', why, ledger: true }, why });
  const produce = (how: string): Decision<NarratingAction> => ({ kind: 'status', to: 'PRODUCING', reason: `The measured runtime is ${minutes(check.totalSec)}${how}: the stories are storyboarded and rendered now, and the frame is written for running order v${v}` });

  if (!recorded) {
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
      if (resumedFor(snap, holdKey, 'PROCEED')) {
        if (standby) return release(`the owner went on at the measured ${minutes(check.totalSec)}: standby ${standby.key} is not needed`);
        return produce(` (outside the window; the owner went on)`);
      }
      const over = check.totalSec > check.window.maxSec;
      return {
        kind: 'hold',
        hold: {
          kind: 'runtime',
          code: 'runtime-window',
          key: holdKey,
          message: `The stories' narration measures ${minutes(check.totalSec)} with the frame's planned parts, ${over ? 'over' : 'under'} the episode's ${minutes(check.window.minSec)}–${minutes(check.window.maxSec)}, and the Director cannot ${over ? 'cut' : 'add'} more on its own`,
          choices: [{ action: 'PROCEED', label: `Go on at ${minutes(check.totalSec)}` }, { action: 'CONTINUE', label: 'I changed a story: measure again' }],
          numbers: { totalSec: check.totalSec, minSec: check.window.minSec, maxSec: check.window.maxSec },
        },
      };
    }
    case 'TIGHTEN':
      return { kind: 'wait', why: `${check.target}'s script is being tightened for the runtime` };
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

export const narrating: Handler<NarratingAction, NarratingExtra> = { load: loadNarrating, decide: decideNarrating, apply: applyNarrating };
