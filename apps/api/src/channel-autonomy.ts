import type { ChannelAutonomyView } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';

/**
 * The projects of a channel its autonomy level acts on (KI-975): none that is published, and none with an archive date,
 * of any kind (an archived film, a story its episode archived). One rule, used by the raise of the level (PUT
 * …/autonomy), by a resume at the level the pause recorded (PUT …/status), and by the counts the channel's page words
 * its question with, so that the question is about the same projects as the act. The autopilot is sent to look at each
 * of them; it starts nothing on one that is finished, or that waits its turn or for its owner.
 */
export const LEVEL_MOVES = { status: { notIn: ['PUBLISHED'] }, archivedAt: null } satisfies Prisma.ProjectWhereInput;

/** Those projects of one channel, by id: the ones the autopilot is sent to look at. */
export const levelMoves = (db: Database, channelId: string) =>
  db.project.findMany({ where: { channelId, ...LEVEL_MOVES }, select: { id: true } });

/** What a raise of the channel's level would have the autopilot look at now. Two counts: nothing starts or is paid. */
export async function channelAutonomy(
  db: Database,
  channelId: string,
  autopilotOn: boolean,
): Promise<ChannelAutonomyView> {
  const [wouldMove, films] = await Promise.all([
    db.project.count({ where: { channelId, ...LEVEL_MOVES } }),
    db.project.count({ where: { channelId, ...LEVEL_MOVES, kind: 'FILM' } }),
  ]);
  return { autopilotOn, wouldMove, films };
}
