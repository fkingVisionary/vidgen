import type { Database, Tx } from '@docengine/database';
import { ConflictError, EVENT, NotFoundError } from '@docengine/pipeline';
import { z } from 'zod';

/** The longest title that is whole wherever it appears: a chapter's name is cut at 100 characters. */
export const STORY_TITLE_MAX = 100;

/** PATCH /api/projects/:id/title: the new title, on one line. */
export const StoryTitleInput = z
  .object({
    title: z
      .string()
      .transform((t) => t.replace(/\s+/g, ' ').trim())
      .pipe(z.string().min(1).max(STORY_TITLE_MAX)),
  })
  .strict();

/**
 * KI-995: why the title of a story cannot be changed now, in plain words; null: it can. A story takes its title from
 * its pitch, made before any research, and it is shown on screen before the story and as its chapter. The presenter's
 * part it is drawn into is a finished video once it is rendered, so from then on it stays as it is.
 */
export async function storyTitleClosed(db: Database | Tx, projectId: string): Promise<string | null> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { kind: true, episodeId: true, archivedAt: true },
  });
  if (project?.kind !== 'EPISODE_STORY' || !project.episodeId) {
    return 'Only the title of a story in an episode can be changed here';
  }
  if (project.archivedAt) return 'This story is not part of its episode any more';
  const { episodeId } = project;
  const episode = await db.episode.findUnique({
    where: { id: episodeId },
    select: { orderVersion: true, frameProjectId: true },
  });
  if (!episode) return 'This story is not part of an episode';
  const { orderVersion, frameProjectId } = episode;
  // One read after the other: inside a transaction they share one connection.
  const made = await db.episodeSegment.count({
    where: { episodeId, orderVersion, role: { not: 'STORY' }, status: 'RENDERED' },
  });
  const being = await db.job.count({
    where: { projectId: frameProjectId, type: 'EPISODE_FRAME_RENDER', status: { in: ['QUEUED', 'RUNNING'] } },
  });
  if (!made && !being) return null;
  const state = made ? 'made already' : 'being made now';
  return `The presenter's parts are ${state}, and they show this title: it cannot be changed any more`;
}

/**
 * Changes a story's title, with who and what in its history. Its address stays, and so does the title of its pitch:
 * the check that no story is told twice reads that one.
 */
export async function changeStoryTitle(db: Database, projectId: string, title: string, actor: string): Promise<void> {
  await db.$transaction(async (tx) => {
    const closed = await storyTitleClosed(tx, projectId);
    if (closed) throw new ConflictError(closed);
    const before = await tx.project.findUnique({ where: { id: projectId }, select: { title: true } });
    if (!before) throw new NotFoundError('Project', projectId);
    if (before.title === title) return;
    await tx.project.update({ where: { id: projectId }, data: { title } });
    await tx.projectEvent.create({
      data: {
        projectId,
        type: EVENT.STORY_TITLE_CHANGED,
        message: `Its owner changed the title from "${before.title}" to "${title}"`,
        data: { from: before.title, to: title, by: actor },
      },
    });
  });
}
