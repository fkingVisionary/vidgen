import { Prisma, type PrismaClient } from './generated/prisma/client.ts';

/**
 * KI-992: which storyboards are of a whole story. A storyboard is FULL only when the project's own planning step made
 * it. One planned as a preview is stored PARTIAL for good, even when it was timed by the complete recording of the
 * whole script: every line of the story is in it, and its render is the finished story. The pilot's story 1 was made
 * that way before its recording was approved. Since KI-927 the episode looked for renders of FULL storyboards only, so
 * its finished video could not be found: nothing to watch, no segment, and its lane asked for a new storyboard.
 *
 * So a story's preview counts as whole when it was timed by a complete recording of the whole script, and the story
 * has no approved FULL storyboard (which then is the one, however new the preview). A preview of some lines never
 * counts (KI-927), nor does any preview of a film: a film's storyboard is approved at its own gate.
 */
export const WHOLE_BOARD = {
  OR: [
    { scope: 'FULL' },
    {
      scope: 'PARTIAL',
      voiceRun: { kind: 'FULL' },
      voiceAssembly: { complete: true },
      project: { kind: 'EPISODE_STORY', storyboards: { none: { scope: 'FULL', status: 'APPROVED' } } },
    },
  ],
} satisfies Prisma.StoryboardWhereInput;

/** WHOLE_BOARD and approved: the storyboard a story's segment, its owner's stop and its next render are of. */
export const APPROVED_WHOLE_BOARD = { ...WHOLE_BOARD, status: 'APPROVED' } satisfies Prisma.StoryboardWhereInput;

/** WHOLE_BOARD as SQL, on the storyboard row named by `s` (its alias in the query). */
export function wholeBoardSql(s: string): Prisma.Sql {
  const b = Prisma.raw(s);
  return Prisma.sql`(${b}.scope = 'FULL' OR (${b}.scope = 'PARTIAL'
    AND EXISTS (SELECT 1 FROM voice_runs wr WHERE wr.id = ${b}.voice_run_id AND wr.kind = 'FULL')
    AND EXISTS (SELECT 1 FROM voice_assemblies wa WHERE wa.id = ${b}.voice_assembly_id AND wa.complete)
    AND EXISTS (SELECT 1 FROM projects wp WHERE wp.id = ${b}.project_id AND wp.kind = 'EPISODE_STORY')
    AND NOT EXISTS (SELECT 1 FROM storyboards wf WHERE wf.project_id = ${b}.project_id AND wf.scope = 'FULL' AND wf.status = 'APPROVED')))`;
}

type Reader = Pick<PrismaClient, 'storyboard' | 'voiceAssembly'>;

/**
 * KI-992: these projects, each with the status it really stands at. Approving a preview leaves its project where its
 * narration left it (VOICE_COMPLETE), so a story with a whole storyboard approved and rendered that way read as one
 * still to be planned: its script could be cut to fit the episode, its Autopilot would plan it again, and once its
 * render was in the episode it looked like a story somebody had rewound. It is given as STORYBOARD_APPROVED here, while
 * that storyboard is of the story's current approved recording: once it is recorded again, it is to be planned again.
 * Only the reading changes; nothing is written.
 */
export async function atTheirBoard<T extends { id: string; status: string }>(db: Reader, projects: readonly T[]): Promise<T[]> {
  const ids = projects.filter((p) => p.status === 'VOICE_COMPLETE').map((p) => p.id);
  if (!ids.length) return [...projects];
  const boards = await db.storyboard.findMany({
    where: { projectId: { in: ids }, ...APPROVED_WHOLE_BOARD, scope: 'PARTIAL' },
    select: { projectId: true, voiceAssemblyId: true },
  });
  if (!boards.length) return [...projects];
  const recordings = await db.voiceAssembly.findMany({
    where: { projectId: { in: boards.map((b) => b.projectId) }, status: 'APPROVED', complete: true, run: { script: { status: 'APPROVED' } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, projectId: true },
  });
  const current = new Map<string, string>();
  for (const r of recordings) if (!current.has(r.projectId)) current.set(r.projectId, r.id);
  const made = new Set(boards.filter((b) => b.voiceAssemblyId !== null && b.voiceAssemblyId === current.get(b.projectId)).map((b) => b.projectId));
  return projects.map((p) => (made.has(p.id) ? { ...p, status: 'STORYBOARD_APPROVED' } : p));
}
