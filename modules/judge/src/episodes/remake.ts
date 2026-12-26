import type { EpisodeRemakeFigure, EpisodeRemakeFigures, ProgressUnit, UnitDurations } from '@docengine/core';
import { Prisma, wholeBoardSql, type Database } from '@docengine/database';
import { PARTIAL_RUNS } from '../progress/durations.ts';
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

/** One finished run of a step for a project: what its job spent, and how long it ran. */
export interface StepRun {
  projectId: string;
  type: 'SCRIPT' | 'VOICE' | 'VISUAL_PLAN' | 'ANIMATION_RENDER' | 'EPISODE_FRAME_RENDER';
  usd: number;
  minutes: number;
}

export const UNKNOWN_REMAKE: EpisodeRemakeFigure = { basis: 'UNKNOWN', usd: null, minutes: null };

/** The steps of a story made again, as the typical figures name them (fix-routes: STORY_VISUAL and STORY_WORDS). */
const STORY_UNITS: Readonly<Record<'words' | 'visual', readonly ProgressUnit[]>> = {
  visual: ['RENDER', 'RENDER_GATE'],
  words: ['SCRIPT', 'SCRIPT_GATE', 'NARRATION', 'VOICE_GATE', 'STORYBOARD', 'STORYBOARD_GATE', 'RENDER', 'RENDER_GATE'],
};

const cents = (usd: number) => Math.round(usd * 100) / 100;
const recorded = (runs: readonly (StepRun | undefined)[]): EpisodeRemakeFigure | null =>
  runs.every((r) => r !== undefined) ? { basis: 'RECORDED', usd: cents(runs.reduce((n, r) => n + r!.usd, 0)), minutes: Math.round(runs.reduce((n, r) => n + r!.minutes, 0)) } : null;
const usual = (units: readonly ProgressUnit[], durations: UnitDurations): EpisodeRemakeFigure => ({
  basis: 'USUAL',
  usd: units.some((u) => PROGRESS_UNIT_COSTS_USD[u] === undefined) ? null : cents(units.reduce((n, u) => n + PROGRESS_UNIT_COSTS_USD[u]!, 0)),
  minutes: Math.round(units.reduce((n, u) => n + durations[u].midSec, 0) / 60),
});

/**
 * The figures of one project's runs (newest first). What is shown is mended by one more render, which keeps the scenes
 * nothing was said of: the last render's figures. What is said starts at the script and gets a new storyboard, so
 * nothing of the earlier renders is kept: the dearest render stands for it, never a cheap last touch.
 */
function figuresOf(runs: readonly StepRun[], render: 'ANIMATION_RENDER' | 'EPISODE_FRAME_RENDER', before: readonly StepRun['type'][]) {
  const newest = (type: StepRun['type']) => runs.find((r) => r.type === type);
  const renders = runs.filter((r) => r.type === render);
  const dearest = renders.length ? renders.reduce((a, b) => (b.usd > a.usd ? b : a)) : undefined;
  return { visual: recorded([renders[0]]), words: recorded([...before.map(newest), dearest]) };
}

/** A story's figures: its own runs, else the typical ones. */
export function storyRemake(runs: readonly StepRun[], durations: UnitDurations): EpisodeRemakeFigures {
  const own = figuresOf(runs, 'ANIMATION_RENDER', ['SCRIPT', 'VOICE', 'VISUAL_PLAN']);
  return { visual: own.visual ?? usual(STORY_UNITS.visual, durations), words: own.words ?? usual(STORY_UNITS.words, durations) };
}

/** The presenter's parts, which are made again together: the frame project's own runs, else unknown. */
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
 * The finished runs of these projects that did the whole of their step, newest first, in one statement: what is left
 * out of the measured run times is left out here (PARTIAL_RUNS, auditions, previews of a part of a story). A run on
 * stand-ins, and one with a call nobody could price, is no record of a cost.
 */
export async function loadStepRuns(db: Pick<Database, '$queryRaw'>, projectIds: readonly string[]): Promise<StepRun[]> {
  if (!projectIds.length) return [];
  const partial = Prisma.join(PARTIAL_RUNS.map((p) => Prisma.sql`(j.type::text = ${p.type} AND COALESCE(${p.is}, false))`), ' OR ');
  const rows = await db.$queryRaw<{ project_id: string; type: StepRun['type']; usd: number; seconds: number }[]>`
    SELECT j.project_id::text AS project_id, j.type::text AS type, c.usd, extract(epoch FROM j.completed_at - j.started_at)::float8 AS seconds
      FROM jobs j
      CROSS JOIN LATERAL (
        SELECT COALESCE(SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd)), 0)::float8 AS usd,
               COALESCE(bool_or(pc.is_mock OR pc.cost_basis = 'UNPRICED'), false) AS unknown
          FROM provider_calls pc WHERE pc.job_id = j.id
      ) c
     WHERE j.project_id = ANY(${[...projectIds]}::uuid[])
       AND j.type IN ('SCRIPT', 'VOICE', 'VISUAL_PLAN', 'ANIMATION_RENDER', 'EPISODE_FRAME_RENDER')
       AND j.status = 'SUCCEEDED' AND NOT j.is_mock AND NOT c.unknown AND j.started_at IS NOT NULL AND j.completed_at IS NOT NULL
       AND (j.type <> 'ANIMATION_RENDER' OR EXISTS (SELECT 1 FROM animation_renders r JOIN storyboards s ON s.id = r.storyboard_id WHERE r.job_id = j.id AND ${wholeBoardSql('s')}))
       AND (j.type <> 'VOICE' OR EXISTS (SELECT 1 FROM voice_runs v WHERE v.project_id = j.project_id AND v.kind = 'FULL' AND jsonb_exists(j.input -> 'runIds', v.id::text)))
       AND NOT (${partial})
     ORDER BY j.completed_at DESC, j.id DESC`;
  return rows.map((r) => ({ projectId: r.project_id, type: r.type, usd: r.usd, minutes: r.seconds / 60 }));
}
