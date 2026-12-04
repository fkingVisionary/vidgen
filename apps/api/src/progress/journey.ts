import { deriveJourney, type ProductionProgress, type ProductionWithJourney } from '@docengine/core';
import { Prisma, type Database } from '@docengine/database';
import { mediaUrl } from '../media.ts';

/** What the frames read: one raw statement, like the progress loader's reads. */
export type FramesDb = Pick<Database, '$queryRaw'>;

/**
 * Each film's newest picture, the one the Making board shows beside its card: the newest still of the film that the
 * media route serves (an IMAGE asset of the project stored as an image). A film gets its first one when its render
 * stages the cast (the contact sheet) and its newest when it is packaged (the thumbnails). Films with none are absent.
 * One statement for any number of films.
 */
export async function newestFrames(db: FramesDb, projectIds: readonly string[]): Promise<Map<string, string>> {
  if (projectIds.length === 0) return new Map();
  const ids = Prisma.join(projectIds.map((id) => Prisma.sql`${id}::uuid`));
  const rows = await db.$queryRaw<{ project_id: string; id: string }[]>`
    SELECT DISTINCT ON (a.project_id) a.project_id, a.id
    FROM media_assets a
    WHERE a.project_id IN (${ids}) AND a.kind = 'IMAGE' AND a.mime_type LIKE 'image/%'
    ORDER BY a.project_id, a.created_at DESC, a.id DESC`;
  return new Map(rows.map((r) => [r.project_id, mediaUrl(r.id)]));
}

/** The cards with the journey (six steps and Out, the lanes, the "now" sentence) and the newest frame added. Additive: every field of a card stays as it was. */
export async function withJourney(db: FramesDb, cards: readonly ProductionProgress[]): Promise<ProductionWithJourney[]> {
  const frames = await newestFrames(
    db,
    cards.map((p) => p.id),
  );
  return cards.map((p) => ({ ...p, journey: deriveJourney(p), frameUrl: frames.get(p.id) ?? null }));
}
