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

/** What STORY_TITLE_CHANGED carries of the title before it. */
const TitleChange = z.object({ from: z.string() });

/** A text as its words alone, for comparing: " the clock that ran backwards ". */
const words = (text: string) => ` ${(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `;

/**
 * The first of these titles that is in these lines, whatever its capitals and marks (null: none). One word alone is no
 * sign of a title: "Gold" is in many lines.
 */
export function titleSaidIn(titles: readonly string[], lines: readonly string[]): string | null {
  const said = lines.map(words);
  return titles.find((t) => words(t).trim().includes(' ') && said.some((line) => line.includes(words(t)))) ?? null;
}

/**
 * KI-995: what another title does not change, or changes beyond the title, for beside the field: nothing else says it.
 *   - The presenter may say a story's title in the lines between the stories, and those are written and recorded before
 *     the parts that close the field are made: the voice would go on saying a title the screen does not show.
 *   - With `keepsStaging` (ANIMATION_KEEP_STAGING=on) the next video of a story takes the scenes of its last one, but
 *     only while the choreographer is told the very same things, and the title is one of them (stagingTold).
 *   - The pitch keeps its own title, for the check that no story is told twice.
 */
export async function storyTitleNotes(
  db: Database,
  projectId: string,
  o: { keepsStaging: boolean },
): Promise<string[]> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { title: true, episodeId: true },
  });
  if (!project?.episodeId) return [];
  const { title, episodeId } = project;
  const [episode, pitch, changes, videos] = await Promise.all([
    db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } }),
    db.episodeCandidate.findUnique({ where: { projectId }, select: { title: true } }),
    db.projectEvent.findMany({
      where: { projectId, type: EVENT.STORY_TITLE_CHANGED },
      orderBy: { createdAt: 'desc' },
      select: { data: true },
    }),
    o.keepsStaging ? db.animationRender.count({ where: { projectId, status: 'SUCCEEDED' } }) : 0,
  ]);
  const script =
    episode &&
    (await db.script.findFirst({
      where: { projectId: episode.frameProjectId },
      orderBy: { version: 'desc' },
      select: { status: true, blocks: { select: { text: true } } },
    }));
  // Lines that were turned down are written again, and read the title as it is then.
  const lines = script && script.status !== 'REJECTED' ? script.blocks.map((b) => b.text) : [];
  const earlier = changes.flatMap((c) => TitleChange.safeParse(c.data).data?.from ?? []);
  const said = titleSaidIn([title, ...earlier], lines);
  const notes: string[] = [];
  if (said === title) {
    notes.push(
      'The presenter says this title in the lines already written. A new title here does not change those lines.',
    );
  } else if (said) {
    notes.push(`The presenter still says an earlier title, “${said}”, in the lines already written.`);
  }
  if (videos) {
    notes.push(
      'This story has a finished video, and that one stays as it is. With another title, its next video is made from ' +
        'new scenes: that costs more, and scenes you liked may change.',
    );
  }
  if (pitch && pitch.title !== title) {
    notes.push(`On the episode's page you may still see “${pitch.title}”: that is the title it was pitched with.`);
  }
  return notes;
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
