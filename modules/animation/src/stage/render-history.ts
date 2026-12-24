import type { AnimationEstimateView } from '@docengine/core';
import type { Database } from '@docengine/database';

/** How many of the channel's most recent finished renders are looked at for one like the render estimated now. */
export const RENDERS_LOOKED_AT = 12;

/**
 * How many new pictures a past render must have drawn to count as like one expected to draw `newImages`: from half as
 * many to twice as many, and never a band narrower than ten. So a story's first render (a cast of its own, hundreds of
 * pictures) is set beside another first render, and a later render of a finished story (a handful) beside another
 * such: the two cost very different sums, and each says nothing of the other.
 */
export function likeBand(newImages: number): { least: number; most: number } {
  const n = Math.max(0, Math.floor(newImages));
  return { least: Math.floor(n / 2), most: Math.max(2 * n, n + 10) };
}

/**
 * What the channel's last render like this one really cost (NS-4), for the page to show beside the estimate. The
 * estimate counts every new picture once and one round of fixes; a render draws again each picture that fails its
 * check and may stage a scene more than once, so one that draws a story's whole cast has cost about twice its estimate
 * (it cannot pass its limit: near it, the last drawings are left out). The one figure that tells an owner what to
 * expect is what the last such render cost, and that is in the database already.
 *
 * Information only: no check reads it, and a render is admitted against its estimate and its limit exactly as before.
 * The reports are not read: the database counts each one's new pictures, for the few most recent renders only. Null
 * where the channel has no finished, priced render like this one (a first story's first render, a MOCK studio).
 */
export async function lastRenderLike(db: Database, channelId: string, newImages: number): Promise<NonNullable<AnimationEstimateView['lastLike']> | null> {
  const { least, most } = likeBand(newImages);
  const rows = await db.$queryRaw<{ estimateUsd: number; spentUsd: number; limitUsd: number; newImages: number; finishedAt: Date }[]>`
    WITH recent AS MATERIALIZED (
      SELECT r.id
        FROM animation_renders r JOIN projects p ON p.id = r.project_id
       WHERE p.channel_id = ${channelId}::uuid AND r.status = 'SUCCEEDED' AND r.finished_at IS NOT NULL
         AND r.estimated_cost_usd > 0 AND r.cost_usd > 0
       ORDER BY r.finished_at DESC, r.id DESC
       LIMIT ${RENDERS_LOOKED_AT}
    ), counted AS MATERIALIZED (
      SELECT r.estimated_cost_usd::float8 AS "estimateUsd", r.cost_usd::float8 AS "spentUsd", r.max_cost_usd::float8 AS "limitUsd", r.finished_at AS "finishedAt", r.id,
             CASE WHEN jsonb_typeof(r.report->'newCast') = 'array' THEN jsonb_array_length(r.report->'newCast') END AS "newImages"
        FROM animation_renders r JOIN recent USING (id)
    )
    SELECT "estimateUsd", "spentUsd", "limitUsd", "newImages", "finishedAt"
      FROM counted
     WHERE "newImages" BETWEEN ${least} AND ${most}
     ORDER BY "finishedAt" DESC, id DESC
     LIMIT 1`;
  const row = rows[0];
  if (!row) return null;
  return { estimateUsd: row.estimateUsd, spentUsd: row.spentUsd, limitUsd: row.limitUsd, newImages: Number(row.newImages), finishedAt: row.finishedAt.toISOString() };
}
