import {
  ARCHIVE_CLOSED_EPISODE_STATUSES,
  CHANNEL_LIST_INCLUDES,
  OPEN_PUBLICATION_STATUSES,
  STALE_IDEAS_BATCH_MS,
  SetChannelStatusInput,
  channelRefusal,
  listIncludes,
  type AutonomyLevel,
  type ChannelListItemView,
  type ChannelStatus,
  type ChannelStatusChangeView,
  type ChannelView,
} from '@docengine/core';
import type { Channel, ChannelStatusChange, Database, Prisma, Tx } from '@docengine/database';
import { ConflictError, EVENT } from '@docengine/pipeline';
import { z } from 'zod';
import { findChannel } from './service.ts';

/**
 * A channel's lifecycle (dashboard package S2): ACTIVE, PAUSED, ARCHIVED.
 *
 * - PAUSED is the brake: it has no preconditions. Nothing new starts on its
 *   own or by a tap (the refusals are asked where work is requested: see
 *   @docengine/pipeline holds.ts); work already running finishes.
 * - ARCHIVED is PAUSED, plus no new guide version and no publishing sign-in,
 *   and the channel is left out of the default lists, the pickers and the
 *   inbox. It is refused while something of the channel is still under way.
 *   Archiving a PAUSED channel cancels its queued jobs (they were held and
 *   would never run), each with an event on its film that names the archive;
 *   a job that is running is never cancelled and refuses the archive. On an
 *   ACTIVE channel a queued job refuses it too: the owner pauses first.
 * - Every change sets the autonomy level to L0 in the same transaction (a
 *   resumed channel is ACTIVE at L0: the owner raises the level on purpose)
 *   and is recorded with who, when and why. Nothing is deleted, ever. The one
 *   way back to the level before is the owner's own choice when resuming
 *   (`restoreLevel`, KI-365): the level the pause recorded, never on its own.
 *
 * An internal channel (the look bench's own) is not changed here: its tool
 * keeps it PAUSED at L0.
 */

type Db = Database | Tx;
const isClient = (db: Db): db is Database => '$transaction' in db;
const inTx = <T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> => (isClient(db) ? db.$transaction(fn) : fn(db));

/** The channel's row lock: a status change, a new guide version and a level above L0 are made one at a time. */
async function lockChannel(tx: Tx, channelId: string): Promise<void> {
  await tx.$queryRaw<{ id: string }[]>`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/**
 * What refuses an archive now, each in one plain sentence (empty: the channel can be archived). Pausing asks none of
 * this: these are the things that would still be moving, or could still publish, under an archived channel. A queued
 * job refuses the archive of an ACTIVE channel (it would be claimed and run); a PAUSED channel's queued jobs are held
 * and the archive cancels them (archiveCancels), so there only a running job refuses it.
 */
export async function archiveBlockers(db: Db, channelId: string, status: ChannelStatus = 'ACTIVE'): Promise<string[]> {
  const held = status === 'PAUSED';
  const [batch, jobs, publications, episodes, connection] = await Promise.all([
    // A batch RUNNING for longer than the Ideas agent's own limit stopped under a restart: it holds nothing.
    db.ideaBatch.findFirst({ where: { channelId, status: 'RUNNING', createdAt: { gte: new Date(Date.now() - STALE_IDEAS_BATCH_MS) } }, select: { id: true } }),
    db.job.count({ where: { status: { in: held ? ['RUNNING'] : ['QUEUED', 'RUNNING'] }, project: { channelId } } }),
    db.publication.count({ where: { channelId, status: { in: [...OPEN_PUBLICATION_STATUSES] } } }),
    db.episode.count({ where: { channelId, status: { notIn: [...ARCHIVE_CLOSED_EPISODE_STATUSES] } } }),
    db.channelConnection.findUnique({ where: { channelId }, select: { externalTitle: true } }),
  ]);
  const out: string[] = [];
  if (batch) out.push('Its Ideas agent is still working on a batch.');
  if (jobs) out.push(`${plural(jobs, 'job on its films is', 'jobs on its films are')} ${held ? 'running' : 'queued or running'}.`);
  if (publications) out.push(`${plural(publications, 'video is', 'videos are')} approved for publishing and not uploaded yet.`);
  if (episodes) out.push(`${plural(episodes, 'episode is', 'episodes are')} still open.`);
  if (connection) out.push(`A publishing account is connected (${connection.externalTitle}): disconnect it first.`);
  return out;
}

/** How many queued jobs an archive would cancel now: a PAUSED channel's (held, never claimed); none for any other status. */
export async function archiveCancels(db: Db, channelId: string, status: ChannelStatus): Promise<number> {
  return status === 'PAUSED' ? db.job.count({ where: { status: 'QUEUED', project: { channelId } } }) : 0;
}

/**
 * Cancels the queued jobs of a paused channel that is being archived, inside the archive's transaction (the channel's
 * row is locked and its status is not ACTIVE, so none of them can be claimed meanwhile). Each film gets one event per
 * job, naming the archive. The film's status is left as it is: once the channel is brought back, the job is run again
 * with a retry. A job that is running is not touched.
 */
async function cancelQueuedJobs(tx: Tx, channel: Pick<Channel, 'id' | 'name'>, actor: string, reason: string | null): Promise<number> {
  const cancelled = await tx.job.updateManyAndReturn({
    where: { status: 'QUEUED', project: { channelId: channel.id } },
    data: { status: 'CANCELLED', completedAt: new Date(), error: `Cancelled: ${channel.name} was archived` },
    select: { id: true, projectId: true, type: true },
  });
  if (cancelled.length) {
    await tx.projectEvent.createMany({
      data: cancelled.map((job) => ({
        projectId: job.projectId,
        jobId: job.id,
        type: EVENT.JOB_CANCELLED,
        message: `Queued ${job.type} job cancelled: ${channel.name} was archived by ${actor}${reason ? ` (${reason})` : ''}`,
        data: { actor, channelId: channel.id, reason, jobType: job.type },
      })),
    });
  }
  return cancelled.length;
}

export interface ChannelStatusSet {
  channel: Channel;
  /** False when the channel already had the status: nothing was changed or recorded. */
  changed: boolean;
  /** How many queued jobs the change cancelled (an archive of a paused channel; 0 otherwise). */
  cancelledJobs: number;
  /** The level the owner chose to bring back with the resume (`restoreLevel`), or null: the channel is at L0. */
  restoredLevel: AutonomyLevel | null;
}

/**
 * The level a channel had before the change that gave it its current status, when that level was above L0 (null: it
 * was at L0, or nothing recorded it). `changes` are its status changes, newest first.
 */
export function levelBeforePause(status: ChannelStatus, changes: readonly Pick<ChannelStatusChange, 'toStatus' | 'fromLevel'>[]): AutonomyLevel | null {
  if (status === 'ACTIVE') return null;
  const last = changes[0];
  return last && last.toStatus === status && last.fromLevel !== 'L0' ? last.fromLevel : null;
}

/** Why there is no level to bring back, in plain words. */
const noLevelToRestore = (name: string) => `${name} was at L0 before it was paused: there is no other level to bring back. Resume it at L0, then raise the level on its page if you want to.`;

/**
 * Pause, resume, archive or bring back a channel. Any status may follow any other. Every change leaves the autonomy
 * level at L0, in this transaction, and writes one channel_status_changes row (who, when, why, and the level it had).
 * The same status again changes and records nothing. Archiving is refused, with the reasons, while archiveBlockers
 * finds any; archiving a PAUSED channel cancels its queued jobs in this transaction; `foldedInto` (with ARCHIVED only) names the channel this one was folded into: an open, owner's channel
 * that is not this one. Bringing a channel back clears it (the change that archived it keeps it).
 *
 * `restoreLevel` (with ACTIVE only, KI-365): the owner's explicit choice to resume at the level the newest change
 * recorded (levelBeforePause), in this transaction, instead of L0. A 409 when it recorded L0, or the channel is active.
 */
export async function setChannelStatus(db: Db, ref: string, raw: SetChannelStatusInput, actor: string): Promise<ChannelStatusSet> {
  const input = SetChannelStatusInput.parse(raw);
  const found = await findChannel(db, ref);
  return inTx(db, async (tx) => {
    // Held to the end of the transaction: a project's change lock reads this row (holds.ts), so a job being queued
    // now is either counted below or refused by the new status.
    await lockChannel(tx, found.id);
    const channel = await tx.channel.findUniqueOrThrow({ where: { id: found.id } });
    if (channel.internal) throw new ConflictError(`${channel.name} is an internal channel (a tool's own): its status is not changed here`);

    let foldedIntoId: string | null = null;
    if (input.foldedInto !== undefined) {
      const target = await findChannel(tx, input.foldedInto);
      if (target.id === channel.id) throw new ConflictError(`${channel.name} cannot be folded into itself`);
      if (target.internal) throw new ConflictError(`${channel.name} cannot be folded into ${target.name}: it is an internal channel`);
      if (target.status === 'ARCHIVED') throw new ConflictError(`${channel.name} cannot be folded into ${target.name}: it is archived`);
      foldedIntoId = target.id;
    }
    if (channel.status === input.status) {
      if (input.restoreLevel) throw new ConflictError(`${channel.name} is already active: its level is set on its page`);
      return { channel, changed: false, cancelledJobs: 0, restoredLevel: null };
    }
    let restoredLevel: AutonomyLevel | null = null;
    if (input.restoreLevel) {
      const newest = await tx.channelStatusChange.findMany({ where: { channelId: channel.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1, select: { toStatus: true, fromLevel: true } });
      restoredLevel = levelBeforePause(channel.status, newest);
      if (!restoredLevel) throw new ConflictError(noLevelToRestore(channel.name));
    }

    let cancelledJobs = 0;
    if (input.status === 'ARCHIVED') {
      // Cancelled first, then asked: a job claimed just before the pause is RUNNING by the time its row is read here,
      // so it is left alone and counted below, and the refusal undoes the cancellations with the transaction.
      if (channel.status === 'PAUSED') cancelledJobs = await cancelQueuedJobs(tx, channel, actor, input.reason ?? null);
      const blockers = await archiveBlockers(tx, channel.id, channel.status);
      if (blockers.length) throw new ConflictError(`${channel.name} cannot be archived yet. ${blockers.join(' ')}`);
    }
    const updated = await tx.channel.update({ where: { id: channel.id }, data: { status: input.status, autonomyLevel: restoredLevel ?? 'L0', foldedIntoId } });
    await tx.channelStatusChange.create({
      data: { channelId: channel.id, fromStatus: channel.status, toStatus: input.status, fromLevel: channel.autonomyLevel, actor, reason: input.reason ?? null, foldedIntoId },
    });
    return { channel: updated, changed: true, cancelledJobs, restoredLevel };
  });
}

/**
 * A level above L0 is taken only by an ACTIVE channel. Called inside the transaction that sets the level, before it:
 * the channel's row is locked, so the level is not raised under a pause or an archive that is being made (L0 is
 * always taken, and asks for no lock).
 */
export async function assertAutonomyAllowed(tx: Tx, channelId: string, level: AutonomyLevel): Promise<void> {
  if (level === 'L0') return;
  await lockChannel(tx, channelId);
  const channel = await tx.channel.findUnique({ where: { id: channelId }, select: { name: true, status: true } });
  const refusal = channel ? channelRefusal(channel, 'AUTONOMY') : null;
  if (refusal) throw new ConflictError(refusal);
}

// ── Lists and views ──────────────────────────────────────────────────────────

const ListQuery = z.object({ include: listIncludes(CHANNEL_LIST_INCLUDES) });

export interface ChannelListFilter {
  /** The `where` of the list. */
  where: Prisma.ChannelWhereInput;
  /** How many channels the filter leaves out: archived ones of the owner's, and internal ones. */
  hidden: { archived: number; internal: number };
}

/**
 * The filter of GET /api/channels from its query: by default the owner's channels (not archived, not internal);
 * `?include=archived,internal` adds each kind. An unknown value is a ZodError (400).
 */
export async function channelListFilter(db: Db, query: unknown): Promise<ChannelListFilter> {
  const { include } = ListQuery.parse(query ?? {});
  const archived = include.includes('archived');
  const internal = include.includes('internal');
  const where: Prisma.ChannelWhereInput = { ...(archived ? {} : { status: { not: 'ARCHIVED' } }), ...(internal ? {} : { internal: false }) };
  const [hiddenArchived, hiddenInternal] = await Promise.all([
    archived ? 0 : db.channel.count({ where: { status: 'ARCHIVED', ...(internal ? {} : { internal: false }) } }),
    internal ? 0 : db.channel.count({ where: { internal: true } }),
  ]);
  return { where, hidden: { archived: hiddenArchived, internal: hiddenInternal } };
}

/** What a channel's list item is read with. */
export const CHANNEL_LIST_INCLUDE = { guides: { orderBy: { version: 'desc' }, take: 1, select: { version: true } }, _count: { select: { projects: true, characters: true } } } as const satisfies Prisma.ChannelInclude;
type ListedChannel = Prisma.ChannelGetPayload<{ include: typeof CHANNEL_LIST_INCLUDE }>;

export const toChannelListItem = (ch: ListedChannel): ChannelListItemView => ({
  id: ch.id,
  slug: ch.slug,
  name: ch.name,
  niche: ch.niche,
  status: ch.status,
  internal: ch.internal,
  autonomyLevel: ch.autonomyLevel,
  voiceProfileFamilyId: ch.voiceProfileFamilyId,
  targetMinutesMin: ch.targetMinutesMin,
  targetMinutesMax: ch.targetMinutesMax,
  guideVersion: ch.guides[0]?.version ?? null,
  projects: ch._count.projects,
  characters: ch._count.characters,
});

const toChange = (c: ChannelStatusChange): ChannelStatusChangeView => ({ from: c.fromStatus, to: c.toStatus, fromLevel: c.fromLevel, actor: c.actor, reason: c.reason, at: c.createdAt.toISOString() });

/** One channel, whatever its status: its list item, the channel it was folded into, its status changes (newest first) and what would refuse an archive now. */
export async function loadChannelView(db: Db, ref: string): Promise<ChannelView> {
  const { id } = await findChannel(db, ref);
  const ch = await db.channel.findUniqueOrThrow({
    where: { id },
    include: { ...CHANNEL_LIST_INCLUDE, foldedInto: { select: { id: true, slug: true, name: true } }, statusChanges: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20 } },
  });
  const changes = ch.statusChanges.map(toChange);
  return {
    ...toChannelListItem(ch),
    foldedInto: ch.foldedInto,
    lastChange: changes[0] ?? null,
    changes,
    // An internal channel is never archived, and an archived one has nothing left to refuse.
    archiveBlockers: ch.status === 'ARCHIVED' || ch.internal ? [] : await archiveBlockers(db, ch.id, ch.status),
    archiveCancels: ch.internal ? 0 : await archiveCancels(db, ch.id, ch.status),
    levelBeforePause: ch.internal ? null : levelBeforePause(ch.status, ch.statusChanges),
  };
}
