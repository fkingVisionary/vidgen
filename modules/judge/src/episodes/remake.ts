import type { EpisodeRemakeFigure, EpisodeRemakeFigures, ProgressUnit, UnitDurations } from '@docengine/core';
import { Prisma, wholeBoardSql, type Database } from '@docengine/database';
import { EVENT } from '@docengine/pipeline';
import { DURATION_MIN_RUN_SECONDS, PARTIAL_RUNS } from '../progress/durations.ts';
import { PROGRESS_UNIT_COSTS_USD } from '../progress/loader.ts';
import { EPISODE_PACKAGING_ESTIMATE_USD } from './fix-routes.ts';

/**
 * KI-989: what making one part of a finished episode again costs and takes, for the owner to read before "Send it back
 * to be fixed" (one tap started a story's script, voice, storyboard and render again, with no price and no time named).
 *
 * A story's figures are its own last ones where every step of the work has been done for it before, else the studio's
 * typical ones. The presenter's parts have no typical figures, so without a record they are unknown, and said to be.
 * Read only: what a fix is granted is fix-routes.ts's, and is not changed by anything here.
 */

/** One finished run of a step for a project: what it spent and how long it worked, its failed tries included. */
export interface StepRun {
  projectId: string;
  type: 'SCRIPT' | 'VOICE' | 'VISUAL_PLAN' | 'ANIMATION_RENDER' | 'EPISODE_FRAME_RENDER';
  usd: number;
  /** Null: the work was interrupted, and only its last stretch was timed. */
  minutes: number | null;
  /**
   * A render that made only a part again: one that took scenes of the render before as they were staged (KI-896), or
   * one of the presenter's parts that were sent back. What it cost is not what the whole costs.
   */
  partial: boolean;
}

/** One ended job of a step, as it stands on record (stepRuns). */
export interface StepJob {
  projectId: string;
  type: StepRun['type'];
  /** What it worked on: the storyboard of a render, else what the job was asked. A retry's is the failed job's. */
  work: string;
  status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  usd: number;
  /** False: a stand-in's run, or one with a call nobody could price. */
  priced: boolean;
  minutes: number | null;
  partial: boolean;
}

/**
 * The runs on record, newest first, from the ended jobs, oldest first. A retry is a job of its own that goes on from
 * what the failed one had saved, and a render asked for again takes the pictures the failed one drew. So a run is all
 * its tries since the same work was last finished (review: a render that failed after $20 and was finished for $1.50
 * more read "about $1.50"). A run with a try nobody could price is no record, nor is one so short that it only took
 * up saved work, as with the measured run times (DURATION_MIN_RUN_SECONDS).
 */
export function stepRuns(jobs: readonly StepJob[]): StepRun[] {
  const tried = new Map<string, StepJob[]>();
  const runs: StepRun[] = [];
  for (const j of jobs) {
    const key = [j.projectId, j.type, j.work].join(' ');
    const tries = [...(tried.get(key) ?? []), j];
    if (j.status !== 'SUCCEEDED') {
      tried.set(key, tries);
      continue;
    }
    tried.delete(key);
    if (!tries.every((t) => t.priced)) continue;
    const minutes = tries.every((t) => t.minutes !== null) ? tries.reduce((n, t) => n + t.minutes!, 0) : null;
    if (minutes !== null && minutes * 60 < DURATION_MIN_RUN_SECONDS) continue;
    const usd = tries.reduce((n, t) => n + t.usd, 0);
    runs.push({ projectId: j.projectId, type: j.type, usd, minutes, partial: j.partial });
  }
  return runs.reverse();
}

export const UNKNOWN_REMAKE: EpisodeRemakeFigure = { basis: 'UNKNOWN', usd: null, minutes: null };

/** The steps of a story made again, as the typical figures name them (fix-routes: STORY_VISUAL and STORY_WORDS). */
const STORY_UNITS: Readonly<Record<'words' | 'visual', readonly ProgressUnit[]>> = {
  visual: ['RENDER', 'RENDER_GATE'],
  words: ['SCRIPT', 'SCRIPT_GATE', 'NARRATION', 'VOICE_GATE', 'STORYBOARD', 'STORYBOARD_GATE', 'RENDER', 'RENDER_GATE'],
};

const cents = (usd: number) => Math.round(usd * 100) / 100;
const recorded = (runs: readonly (StepRun | undefined)[]): EpisodeRemakeFigure | null => {
  const all = runs.filter((r) => r !== undefined);
  if (all.length < runs.length) return null;
  const minutes = all.every((r) => r.minutes !== null) ? Math.round(all.reduce((n, r) => n + r.minutes!, 0)) : null;
  return { basis: 'RECORDED', usd: cents(all.reduce((n, r) => n + r.usd, 0)), minutes };
};
const usual = (units: readonly ProgressUnit[], durations: UnitDurations): EpisodeRemakeFigure => ({
  basis: 'USUAL',
  usd: units.some((u) => PROGRESS_UNIT_COSTS_USD[u] === undefined) ? null : cents(units.reduce((n, u) => n + PROGRESS_UNIT_COSTS_USD[u]!, 0)),
  minutes: Math.round(units.reduce((n, u) => n + durations[u].midSec, 0) / 60),
});

/**
 * The figures of one project's runs (newest first). What is shown is mended by one more render of the same storyboard,
 * and it stages every scene again: the owner's note goes out for the whole story (fix-routes' '*'), and with one that
 * names no shot no staging is kept, while the pictures drawn before are used again. So the newest render of the whole
 * stands for it, never one of a part (review: it was the newest one, whatever it had made).
 * What is said starts at the script and gets a new storyboard, so nothing of the earlier renders is kept: the dearest
 * render stands for it, never a cheap last touch.
 */
function figuresOf(runs: readonly StepRun[], render: 'ANIMATION_RENDER' | 'EPISODE_FRAME_RENDER', before: readonly StepRun['type'][]) {
  const newest = (type: StepRun['type']) => runs.find((r) => r.type === type);
  const renders = runs.filter((r) => r.type === render);
  const dearest = renders.length ? renders.reduce((a, b) => (b.usd > a.usd ? b : a)) : undefined;
  return { visual: recorded([renders.find((r) => !r.partial)]), words: recorded([...before.map(newest), dearest]) };
}

/**
 * A story's figures: its own runs, else the typical ones. Where its own work was interrupted, so that only the money
 * is on record, the typical time stands beside it and is said to be that.
 */
export function storyRemake(runs: readonly StepRun[], durations: UnitDurations): EpisodeRemakeFigures {
  const own = figuresOf(runs, 'ANIMATION_RENDER', ['SCRIPT', 'VOICE', 'VISUAL_PLAN']);
  const figure = (k: 'words' | 'visual'): EpisodeRemakeFigure => {
    const typical = usual(STORY_UNITS[k], durations);
    const mine = own[k];
    return !mine ? typical : mine.minutes === null ? { ...mine, minutes: typical.minutes, usualMinutes: true } : mine;
  };
  return { visual: figure('visual'), words: figure('words') };
}

/**
 * The presenter's parts: the frame project's own runs, else unknown. New words are recorded and shown again for all of
 * them; of what is shown only the parts named are made again, so for one or two of them that figure is the most it is.
 */
export function presenterRemake(runs: readonly StepRun[]): EpisodeRemakeFigures {
  const own = figuresOf(runs, 'EPISODE_FRAME_RENDER', ['SCRIPT', 'VOICE']);
  return { visual: own.visual ?? UNKNOWN_REMAKE, words: own.words ?? UNKNOWN_REMAKE };
}

/** The title, the thumbnail and the description made again: what an episode's packaging is held to. */
export function packageRemake(durations: UnitDurations): EpisodeRemakeFigures {
  const figure: EpisodeRemakeFigure = { ...usual(['PACKAGE'], durations), usd: EPISODE_PACKAGING_ESTIMATE_USD };
  return { words: figure, visual: figure };
}

/**
 * Whether the job `j` had been worked on before its present start, so that its two times cover only the last stretch:
 * a job keeps the start of its newest claim. The rule of the running jobs' pages (KI-976, JOB_STARTED_AGAIN in the
 * API), with its five seconds for two clocks: a shutdown hands the try back, so the count of tries alone does not tell.
 */
const INTERRUPTED = Prisma.sql`(j.attempts > 1
  OR EXISTS (SELECT 1 FROM project_events said
              WHERE said.job_id = j.id AND said.type = ${EVENT.JOB_PROGRESS}
                AND said.created_at < j.started_at - interval '5 seconds')
  OR EXISTS (SELECT 1 FROM provider_calls called
              WHERE called.job_id = j.id AND called.started_at < j.started_at - interval '5 seconds'))`;

interface StepJobRow {
  project_id: string;
  type: StepRun['type'];
  work: string;
  status: StepJob['status'];
  usd: number;
  priced: boolean;
  seconds: number | null;
  partial: boolean;
}

/**
 * The runs of these projects that did the whole of their step, newest first (stepRuns), from their ended jobs in one
 * statement. Jobs that did a part of a step are left out as they are of the measured run times (PARTIAL_RUNS,
 * auditions, previews of a part of a story). A job that was cancelled after it had started has no time: it may have
 * waited in the queue for most of it.
 */
export async function loadStepRuns(db: Pick<Database, '$queryRaw'>, projectIds: readonly string[]): Promise<StepRun[]> {
  if (!projectIds.length) return [];
  const partial = Prisma.join(PARTIAL_RUNS.map((p) => Prisma.sql`(j.type::text = ${p.type} AND COALESCE(${p.is}, false))`), ' OR ');
  const rows = await db.$queryRaw<StepJobRow[]>`
    SELECT j.project_id::text AS project_id, j.type::text AS type, j.status::text AS status,
           COALESCE(r.storyboard_id::text, md5(j.input::text)) AS work,
           c.usd, NOT (j.is_mock OR c.unknown) AS priced,
           (COALESCE(r.kept, 0) > 0 OR (j.type = 'EPISODE_FRAME_RENDER' AND (jsonb_exists(j.input, 'fixes')
             -- asked for again after a story changed, it makes only the parts that are not as they were
             OR COALESCE(jsonb_path_exists(j.result, '$.skipped[0]'), false)))) AS partial,
           CASE WHEN j.started_at IS NULL THEN 0
                WHEN j.status = 'CANCELLED' OR ${INTERRUPTED} THEN NULL
                ELSE extract(epoch FROM j.completed_at - j.started_at) END::float8 AS seconds
      FROM jobs j
      LEFT JOIN LATERAL (
        SELECT ar.storyboard_id, (ar.report #>> '{stagingKept,kept}')::int AS kept
          FROM animation_renders ar JOIN storyboards s ON s.id = ar.storyboard_id
         WHERE j.type = 'ANIMATION_RENDER' AND ar.project_id = j.project_id AND ${wholeBoardSql('s')}
           AND (ar.job_id = j.id OR ar.id::text = j.input ->> 'renderId') -- a retry's job takes the row's job_id
         LIMIT 1
      ) r ON true
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd)), 0)::float8 AS usd,
               COALESCE(bool_or(pc.is_mock OR pc.cost_basis = 'UNPRICED'), false) AS unknown
          FROM provider_calls pc WHERE pc.job_id = j.id
      ) c
     WHERE j.project_id = ANY(${[...projectIds]}::uuid[])
       AND j.type IN ('SCRIPT', 'VOICE', 'VISUAL_PLAN', 'ANIMATION_RENDER', 'EPISODE_FRAME_RENDER')
       AND j.status IN ('SUCCEEDED', 'FAILED', 'CANCELLED') AND j.completed_at IS NOT NULL
       AND (j.type <> 'ANIMATION_RENDER' OR r.storyboard_id IS NOT NULL)
       AND (j.type <> 'VOICE' OR EXISTS (SELECT 1 FROM voice_runs v WHERE v.project_id = j.project_id AND v.kind = 'FULL' AND jsonb_exists(j.input -> 'runIds', v.id::text)))
       AND NOT (${partial})
     ORDER BY j.created_at, j.completed_at, j.id`;
  const minutes = (seconds: number | null) => (seconds === null ? null : seconds / 60);
  return stepRuns(rows.map(({ project_id: projectId, seconds, ...r }) => ({ ...r, projectId, minutes: minutes(seconds) })));
}
