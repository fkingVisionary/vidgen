import { archivedFilmRefusal, channelRefusal, type ChannelHeldAction, type ChannelStatus, type FilmHeldAction, type ProjectKind } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { ConflictError } from './errors.ts';

/**
 * The holds of the channel lifecycle (dashboard package S2), as the services
 * ask them: a channel that is not ACTIVE starts nothing new, and an archived
 * film starts nothing. Each refusal is a ConflictError (409) with the one
 * sentence @docengine/core words it in.
 *
 * A hold is asked where work is *requested*: a job that was already running
 * when its channel was paused finishes and stores its result, because the
 * job runner's completion (ProjectService.onJobSucceeded, onJobFailed) never
 * asks here.
 */

type Db = Database | Tx;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The project columns a hold is decided on. */
export interface HeldProject {
  title: string;
  kind: ProjectKind;
  archivedAt: Date | null;
  channelId: string | null;
}

interface ChannelRow {
  name: string;
  status: ChannelStatus;
}

/**
 * The channel's name and status. With `lock` (inside a transaction that has locked a project of the channel) the row
 * is read under a key-share lock: a status change, which holds the row for update, waits for this transaction and
 * then counts the job it queued; and this read waits for a status change in flight and sees the new status. A
 * key-share lock is what a foreign key takes: it never waits for an ordinary update of the channel.
 */
async function channelRow(db: Db, channelId: string, lock: boolean): Promise<ChannelRow | null> {
  if (!lock) return db.channel.findUnique({ where: { id: channelId }, select: { name: true, status: true } });
  const rows = await db.$queryRaw<ChannelRow[]>`SELECT name, status::text AS status FROM channels WHERE id = ${channelId}::uuid FOR KEY SHARE`;
  return rows[0] ?? null;
}

/** Refuses `action` on the channel (by id or slug) unless its status allows it. A channel that does not exist is left to the caller's own 404. */
export async function assertChannelAllows(db: Db, channelRef: string, action: ChannelHeldAction, opts: { lock?: boolean } = {}): Promise<void> {
  const channel = UUID.test(channelRef) ? await channelRow(db, channelRef, opts.lock === true) : await db.channel.findUnique({ where: { slug: channelRef }, select: { name: true, status: true } });
  const refusal = channel ? channelRefusal(channel, action) : null;
  if (refusal) throw new ConflictError(refusal);
}

/** Refuses `action` on a project that is an archived film, or whose channel is not ACTIVE (the film's own archive is said first). */
export async function assertProjectAllows(db: Db, project: HeldProject, action: FilmHeldAction, opts: { lock?: boolean } = {}): Promise<void> {
  const archived = archivedFilmRefusal(project, action);
  if (archived) throw new ConflictError(archived);
  if (project.channelId) await assertChannelAllows(db, project.channelId, action, opts);
}

/**
 * The same, for a paid path that does not take the project's change lock (a package, the Judge's opinion asked by a
 * tap, a video approved for publishing): the project by id. One that does not exist is left to the caller's own 404.
 *
 * With `lock` (inside a transaction that then writes what the hold forbids) the project's row is locked for update
 * first, which is the lock an archive of the film takes, and its channel is read under the key-share lock: an archive
 * or a pause that was in flight is seen, and one that comes after waits and then sees what this transaction wrote.
 */
export async function assertProjectOpen(db: Db, projectId: string, action: FilmHeldAction, opts: { lock?: boolean } = {}): Promise<void> {
  if (!UUID.test(projectId)) return;
  if (opts.lock) await db.$queryRaw`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
  const project = await db.project.findUnique({ where: { id: projectId }, select: { title: true, kind: true, archivedAt: true, channelId: true } });
  if (project) await assertProjectAllows(db, project, action, opts);
}

/**
 * Why the project is held now, in the sentence assertProjectOpen would refuse with; null when nothing holds it. For a
 * caller that skips a step of its own rather than refuse a request (the job runner's nudge of the Autopilot).
 */
export async function projectHold(db: Db, projectId: string, action: FilmHeldAction): Promise<string | null> {
  try {
    await assertProjectOpen(db, projectId, action);
    return null;
  } catch (err) {
    if (err instanceof ConflictError) return err.message;
    throw err;
  }
}
