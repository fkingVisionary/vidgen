import type { Database, Prisma } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';

/**
 * A single film: what Home's "Videos to watch", the board's Gate 2 card and the film routes ("Package it", "Approve and
 * publish") may offer to package and publish on its own. A project that belongs to an anthology episode never is,
 * however that is recorded: its kind (a story or the frame), its episode, or an episode naming it as its frame. An
 * episode is packaged and published whole, at its own Gate 2 (KI-377).
 */
export const SINGLE_FILM = { kind: 'FILM', episodeId: null, frameOf: { is: null } } as const satisfies Prisma.ProjectWhereInput;

/** The same, as SQL on a `projects` row aliased `p` (the board's loader). */
export const SINGLE_FILM_SQL = `p.kind = 'FILM' AND p.episode_id IS NULL AND NOT EXISTS (SELECT 1 FROM episodes ep WHERE ep.frame_project_id = p.id)`;

/** What a film route answers for a project of an episode, in the owner's words. */
export const EPISODE_PART_REFUSAL = {
  STORY: 'This story is part of an episode; it is approved with the episode',
  FRAME: "This is the episode's own part (its presenter and its finished video); it is approved with the episode",
} as const;

/** Which part of an episode the project is, or null: a single film, or no such project (the route's own 404 stays). */
export async function episodePartOf(db: Database, projectId: string): Promise<'STORY' | 'FRAME' | null> {
  const p = await db.project.findUnique({ where: { id: projectId }, select: { kind: true, episodeId: true, frameOf: { select: { id: true } } } });
  if (!p) return null;
  if (p.kind === 'EPISODE_FRAME' || p.frameOf) return 'FRAME';
  if (p.kind === 'EPISODE_STORY' || p.episodeId) return 'STORY';
  return null;
}

/** Refuses (409) a single-film action on a project of an episode, before anything is paid or decided. */
export async function refuseEpisodePart(db: Database, projectId: string): Promise<void> {
  const part = await episodePartOf(db, projectId);
  if (part) throw new ConflictError(EPISODE_PART_REFUSAL[part]);
}

/**
 * Refuses (409) choosing a title or thumbnail on a package of one part of an episode. An episode's own package (of
 * its cut) is chosen at its Gate 2 and is left to the episode's checks.
 */
export async function refuseEpisodePartPackage(db: Database, packageId: string): Promise<void> {
  const pkg = await db.videoPackage.findUnique({ where: { id: packageId }, select: { projectId: true, episodeCutId: true } });
  if (!pkg || pkg.episodeCutId) return;
  await refuseEpisodePart(db, pkg.projectId);
}
