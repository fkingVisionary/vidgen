import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelConfigError, resolveChannelConfig, type ChannelConfig } from '@docengine/channel';
import { CONFIRM_NO_COPY, EpisodeApproveInput, type VideoPackageView } from '@docengine/core';
import type { ChannelConnection, Database, EpisodeCut, Prisma, Publication, VideoPackage } from '@docengine/database';
import { ConflictError, NotFoundError, assertChannelAllows, assertProjectOpen, captureFact, silentLogger, type Logger } from '@docengine/pipeline';
import { fileStorage, type ProviderSet } from '@docengine/providers';
import { z } from 'zod';
import { packagingBudget } from './budget.ts';
import type { Packager } from './packaging.ts';
import { fitThumbnail } from './thumbnails/fit.ts';
import { PublishError, READ_SCOPE, STATISTICS_SCOPE, UPLOAD_SCOPE, YouTubeClient, readState, seal, signInEnded, signState, studioChanged, studioRefused, unseal, uploadTextProblem, type UploadDetails } from './youtube.ts';

/**
 * The Publisher (STUDIO_PLAN §2–§3, Gate 2): each channel connects its
 * publishing account once (OAuth, the refresh token sealed at rest); the
 * person approves a finished, packaged video at Gate 2 with its privacy and
 * time; a loop uploads what is due, one at a time, sets the thumbnail where the
 * account may, and waits out the platform's limits (an account's upload limit
 * two hours, the API quota six) instead of failing. Nothing is ever uploaded
 * that a person did not approve.
 *
 * An anthology episode (ANTHOLOGY_EPISODES §10.6) is approved at its own Gate 2,
 * approveEpisode: the cut the owner saw (the episode's newest, READY, with a
 * FINAL judgement and a package), the Gate 2 approval written with the
 * publication and a record of exactly what was approved (the package, the title,
 * the thumbnail, the description, the tags, the privacy and the time). Its
 * master is streamed from storage to a temporary file and from there to the
 * platform, never held in memory. The loop uploads an episode's publication
 * only as that record says, only while the owner's decision still stands on
 * that one cut, and nothing of an episode's projects through the film's
 * approve(). Everything is looked at again after the master's download, before
 * the first request to the platform; from that request on the upload cannot be
 * recalled (UPLOADING is the point of no return: withdrawEpisodePublication
 * refuses it). An upload that was interrupted, or that ended without the
 * platform naming a video, is failed for the owner with a warning to look for
 * a copy; it is never sent twice by itself, and the cut is approved again only
 * with the owner's word that the channel holds no copy.
 *
 * A film's upload goes the same way (KI-922): streamed from a temporary file,
 * with the same signs of life, the same retried write of the video's id, and
 * the same end when the platform's answer is lost or the upload is interrupted
 * (FAILED with the warning to look for a copy, never sent again by itself).
 *
 * KI-990: a stop of the server is told to the upload (stop()): what had not gone out whole waits and starts again by
 * itself. A platform fault is waited out for hours, a limit for days, anything else for four tries, and what an earlier
 * cut of the same episode may have left on the platform is asked about before the next cut goes out.
 */

/** Over this an account must be allowed long uploads, or the platform removes the video within the hour. */
const LONG_UPLOAD_MS = 15 * 60_000;
const LIMIT_WAIT_MS = 2 * 3_600_000;
const QUOTA_WAIT_MS = 6 * 3_600_000;
const RETRY_WAIT_MS = 15 * 60_000;
/** The tries for a fault that waiting does not cure by itself (the disk, the storage, the database), and a thumbnail's. */
const MAX_ATTEMPTS = 4;
/**
 * KI-990: the waits while the platform itself is at fault or out of reach. Nothing is wrong with the video then and none
 * of it is left there, so a fault of a night is waited out (about 14 hours in all) instead of ending after 45 minutes.
 */
const PLATFORM_WAITS_MS: readonly number[] = [15, 15, 15, 30, 60].map((minutes) => minutes * 60_000);
const PLATFORM_WAIT_AFTER_MS = 2 * 3_600_000;
const MAX_PLATFORM_ATTEMPTS = 12;
/**
 * KI-990 (review): how often one publication may meet a limit or the quota before it is a person's to look at: about a
 * day of an account's upload limit, close to three of the quota. The quota is another project's too, so it may never
 * come back in time; each try fetches the whole video again, and while the publication waits the owner can neither
 * approve the episode again nor send it back.
 */
const MAX_LIMIT_ATTEMPTS = 12;
/**
 * KI-990: how long a video on its way when the server is told to stop may go on, and how long the platform's answer to a
 * video sent whole is waited for, both from the stop. The server ends itself 25 seconds after it (apps/api/src/server.ts),
 * and what became of the upload has to be written before that.
 */
const STOP_GRACE_MS = { send: 15_000, answer: 22_000 };
/** A publication that is in flight or done: one per render (a film) or per cut (an episode). */
const OPEN_PUBLICATION = ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED'];

/** An episode's publication on a server with no publishing client (KI-371): FAILED with these words, for a person to set it up. */
export const PUBLISHING_NOT_SET_UP = 'Publishing is not set up on this server';
/**
 * An episode's upload that has given no sign of life for this long was interrupted (the server stopped or restarted
 * while it ran): its publication is failed for the owner, who approves again; nothing is sent again by itself.
 */
export const UPLOAD_STALE_MS = 30 * 60_000;
/** How often a running episode upload gives its sign of life: its publication's updated_at and its temporary directory's time. */
const UPLOAD_HEARTBEAT_MS = 60_000;
/** An episode upload's temporary directory (the master's local copy) under the system's temporary folder. */
const UPLOAD_DIR_PREFIX = 'episode-upload-';
/** How long the write of an uploaded video's id waits before each further try (the video is on the platform: its id must not be lost). */
const SAVE_RETRY_MS: readonly number[] = [500, 2000, 5000];
/** The words every warning of a possible copy starts with: a failed publication whose error carries them ended with the platform's state in doubt. */
const MAY_HOLD_A_COPY = 'The platform may already hold a copy of this video';
/** What the owner is told when an episode's video may be on the platform without the system knowing its id. */
export const CHECK_FOR_A_COPY = `${MAY_HOLD_A_COPY}: look at the channel in YouTube Studio. Once it holds no copy (or you removed it), ${CONFIRM_NO_COPY}`;
/** A film's (KI-922): its Gate 2 has nothing to confirm, so the owner is told to look before approving it again. */
const APPROVE_FILM_AGAIN = 'approve the video again';
export const CHECK_FOR_A_COPY_FILM = `${MAY_HOLD_A_COPY}: look at the channel in YouTube Studio. Once it holds no copy (or you removed it), ${APPROVE_FILM_AGAIN}`;
/**
 * How long a publication waits for a stored sign-in that cannot be read (review: it waited for ever, with no try
 * counted and the connection never marked, so nobody was told). A wrong key during a deploy is put right well within
 * this and is waited out. One that is still wrong after it is not coming back by itself: the publication is claimed and
 * fails for a person as it did before the wait existed (FAILED, the connection marked, CONNECTION_UNREADABLE).
 */
export const SIGN_IN_WAIT_MAX_MS = 60 * 60_000;
/** How the wait's words begin. A publication that waits with them is in that wait: its updated_at is when it began. */
const SIGN_IN_WAIT_STARTS = 'The saved YouTube sign-in could not be read';
/**
 * What a publication says while the stored sign-in cannot be decrypted with this server's key (KI-919, review): it
 * waits, with nothing claimed, fetched or sent, and goes on by itself once the sign-in can be read again (the key it
 * was sealed with is back, or the channel was connected again). The wait ends after SIGN_IN_WAIT_MAX_MS, and the
 * words say so.
 */
export const SIGN_IN_UNREADABLE = `${SIGN_IN_WAIT_STARTS}, so nothing was sent. The upload waits, and goes on by itself as soon as the sign-in can be read again. Connecting YouTube again on the channel page puts it right too. If the sign-in still cannot be read after about an hour, the upload stops and has to be approved again.`;
/**
 * The same, found once a publication is claimed (KI-919): the wait above is over, or the sign-in became unreadable
 * between the look before the claim and the upload. The sign-in's failure, for a person; nothing was sent. Review: it
 * named "the studio's password or key", which is nothing the owner can act on. A video that is already out never
 * carries these words (they tell the owner to approve again): its thumbnail's note has its own, below.
 */
export const CONNECTION_UNREADABLE = 'The saved YouTube sign-in can no longer be read, so nothing was sent. Connect YouTube again on the channel page, then approve the video again.';
/** Why a thumbnail was not set when the stored sign-in could not be read. The video is out: only what is true then. */
export const THUMBNAIL_SIGN_IN_UNREADABLE = 'the saved YouTube sign-in could not be read';

/**
 * The stored sign-in could not be decrypted with this server's key (KI-919): the sign-in's failure, of its own kind so
 * that a thumbnail's try can tell it from an account that refuses the sign-in.
 */
export class SignInUnreadableError extends PublishError {
  constructor() {
    super('AUTH', CONNECTION_UNREADABLE);
    this.name = 'SignInUnreadableError';
  }
}

/**
 * How far an upload attempt got (KI-110), as events on the publication's project: 'fetching' when the attempt starts to
 * fetch the video from storage, 'sending' just before the first request that can carry it to the platform. A restart
 * while the video was only being fetched then leaves proof that nothing was sent, and the upload starts again by itself
 * instead of ending as "may already hold a copy". Each names its publication and attempt under `upload` (never at the
 * top level, where Gate 2's record names its publication).
 */
export const PUBLICATION_UPLOAD_STEP = 'PUBLICATION_UPLOAD_STEP';
const UploadStepRecord = z.object({ upload: z.object({ publication: z.string(), attempt: z.number().int(), step: z.enum(['fetching', 'sending']) }) });
/**
 * KI-990: a try that did not get through and is not the publication's end, as an event on its project: whether it was
 * the video's or its thumbnail's, and what its wait is for. `attempts` counts every claim and is never lowered (it is
 * part of the claim), so this says which of them used a try: a wait for a limit and a stop of the server use none, and a
 * fault of the platform is counted apart from everything else. A kind of event of its own, not a further step of
 * PUBLICATION_UPLOAD_STEP: a version from before it reads a step it does not know as "in doubt", and never reads this.
 */
export const PUBLICATION_UPLOAD_WAIT = 'PUBLICATION_UPLOAD_WAIT';
const UploadWaitRecord = z.object({
  wait: z.object({ publication: z.string(), attempt: z.number().int(), of: z.enum(['video', 'thumbnail']), why: z.enum(['limit', 'platform', 'stopped', 'other']) }),
});
export type UploadWait = z.infer<typeof UploadWaitRecord>['wait'];
/** The words of a publication whose upload was stopped with the server before its send had begun (KI-990). */
export const STOPPED_BEFORE_SENDING = 'The server restarted before anything was sent to YouTube. The upload starts again by itself.';
/**
 * What a publication says while its interrupted fetch starts again (KI-110), and when it was the last of its tries.
 * Review: the second said "several times in a row", which is only what happened when every try was interrupted. The
 * tries it counts are the interrupted ones and those that failed on this side (the storage, the database): since
 * KI-990 a wait for a limit or for a busy platform is counted apart (triesUsed). So it says what is true of them all.
 */
export const INTERRUPTED_BEFORE_SENDING = 'The server restarted while the video was still being fetched, before anything was sent to YouTube. The upload starts again by itself.';
export const INTERRUPTED_TOO_OFTEN = 'The upload was tried several times without getting through. At the last try the server restarted while the video was still being fetched, and nothing was sent to YouTube. Approve it again to try once more.';
/** What a publication says while an interrupted upload whose video the platform stored is finished (its thumbnail, its record). */
export const INTERRUPTED_AFTER_VIDEO = 'The upload was interrupted after the platform stored the video: it is finished without sending the video again';
/**
 * What a publication says while its video is out and its thumbnail waits for another try (KI-931). Review: it said
 * "shortly" of a wait that is two hours for an upload limit and six for the quota; when the next try is due is the
 * publication's not_before, and the owner's view says it from that.
 */
const THUMBNAIL_NOT_SET_YET = 'The video is on YouTube, but its thumbnail could not be set yet.';
export const THUMBNAIL_TRIED_AGAIN = `${THUMBNAIL_NOT_SET_YET} That is tried again by itself later, and the video is not sent again.`;
/** The note a publication is published with when its thumbnail could not be set; `again`: an earlier run had tried it too. */
export const thumbnailNote = (why: string, again: boolean): string => `the thumbnail could not be set${again ? ', even after trying again' : ''} (${why})`;

/**
 * What Gate 2 approved for one publication of an episode: a project event on the frame project, written in the
 * approval's transaction, naming the publication. The upload sends exactly this, never a package made or changed later.
 */
export const EPISODE_PUBLICATION_APPROVED = 'EPISODE_PUBLICATION_APPROVED';
export const ApprovedEpisodePublication = z.object({
  publicationId: z.string(),
  episodeCutId: z.string(),
  packageId: z.string(),
  title: z.string(),
  /** The thumbnail variant approved (null: the package drew none, and the video keeps the platform's own). */
  thumbnail: z.object({ layout: z.string(), assetId: z.string(), text: z.string() }).nullable(),
  description: z.string(),
  tags: z.array(z.string()),
  privacy: z.enum(['public', 'unlisted', 'private']),
  /** ISO time it goes public; null: it uploads now, and is as its privacy says once the upload ends. */
  publishAt: z.string().nullable(),
  approvedBy: z.string(),
  /** The master approved: the cut's file, with its size in bytes and its checksum where the file's row has them. */
  master: z.object({ assetId: z.string(), sizeBytes: z.number().int().nonnegative().nullable(), checksumSha256: z.string().nullable() }),
  /** The platform account the channel was connected to at the approval: the upload goes to that account or not at all. */
  account: z.object({ externalChannelId: z.string(), externalTitle: z.string() }),
  /**
   * Set when the cut was approved again after an upload whose end was in doubt: who confirmed that the channel holds no
   * copy, when, and of which earlier publications (with the video id where one was known).
   */
  checkedNoCopy: z.object({ by: z.string(), at: z.string(), publications: z.array(z.object({ id: z.string(), videoId: z.string().nullable() })) }).nullable(),
});
export type ApprovedEpisodePublication = z.infer<typeof ApprovedEpisodePublication>;

/**
 * Gate 2's record for a publication, or why there is none to go by. Gate 2 writes exactly one with the publication, in
 * its transaction: a publication that two records name has none (the newer one is never trusted over the older).
 */
async function approvalRecord(db: Database, publication: { id: string; projectId: string }): Promise<{ record: ApprovedEpisodePublication } | { why: string }> {
  const events = await db.projectEvent.findMany({ where: { projectId: publication.projectId, type: EPISODE_PUBLICATION_APPROVED, data: { path: ['publicationId'], equals: publication.id } }, select: { data: true }, take: 3 });
  if (!events.length) return { why: 'Gate 2 has no record of what was approved for this publication' };
  if (events.length > 1) return { why: 'more than one record says what was approved for this publication (Gate 2 writes exactly one), so none is trusted' };
  const parsed = ApprovedEpisodePublication.safeParse(events[0]!.data);
  return parsed.success ? { record: parsed.data } : { why: "Gate 2's record of what was approved for this publication cannot be read" };
}

/** The record of what Gate 2 approved for an episode's publication (null: none, more than one or an unreadable one, so nothing is uploaded for it). */
export async function approvedEpisodePublication(db: Database, publication: { id: string; projectId: string }): Promise<ApprovedEpisodePublication | null> {
  const found = await approvalRecord(db, publication);
  return 'record' in found ? found.record : null;
}

/** The sha256 of a file, read as a stream (a master is never held in memory). `signal` ends it early (KI-990). */
async function fileSha256(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * A thumbnail that could not be set (KI-931): tried again on a later run when the platform was busy or over a limit, or
 * when it was not the platform that failed (the network, the storage, the database); given up, with the real reason,
 * when the platform refused it. A later run never sends the video again: its id is on the publication by then.
 *
 * Review: a stored sign-in that could not be read was given up at once like a refused sign-in, so a wrong key during a
 * deploy published a video without its thumbnail. It is tried again like a passing failure (the key may be back by
 * then), within the same tries. Its reason is the thumbnail's own: the upload's words say that nothing was sent and to
 * approve again, and neither is true of a video that is out.
 */
export function thumbnailFailure(err: unknown): { retry: boolean; waitMs: number; why: string } {
  if (err instanceof SignInUnreadableError) return { retry: true, waitMs: RETRY_WAIT_MS, why: THUMBNAIL_SIGN_IN_UNREADABLE };
  const why = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  if (!(err instanceof PublishError) || err.kind === 'TRANSIENT') return { retry: true, waitMs: RETRY_WAIT_MS, why };
  if (err.kind === 'QUOTA') return { retry: true, waitMs: QUOTA_WAIT_MS, why };
  if (err.kind === 'LIMIT') return { retry: true, waitMs: LIMIT_WAIT_MS, why };
  // KI-990: the server stopped before the thumbnail was set; the next one sets it.
  if (err.kind === 'STOPPED') return { retry: true, waitMs: 0, why };
  return { retry: false, waitMs: 0, why };
}

/**
 * KI-990: how many tries of its own sort a publication has used at attempt `attempt`, that one included. An attempt that
 * left no record of a wait (one a kill cut off, or one from before these records) counts as a video's of the sort
 * 'other', which gets the fewest tries.
 */
function triesUsed(of: UploadWait['of'], why: UploadWait['why'], attempt: number, waits: readonly UploadWait[]): number {
  const same = (w: UploadWait) => w.of === of && w.why === why;
  const before = waits.filter((w) => w.attempt < attempt);
  if (of === 'video' && why === 'other') return attempt - new Set(before.filter((w) => !same(w)).map((w) => w.attempt)).size;
  return before.filter(same).length + 1;
}

/**
 * KI-990: what follows a try of the video that did not get through: what its wait is for and how long it is, or null when
 * the publication fails for a person. A stop always waits, whatever came before. The platform's own faults get twelve
 * tries, everything that is not the platform's gets four. A limit uses none of either; the twelfth one met is the end
 * (review: it had none). Nothing was sent then, so approving again starts it afresh and asks nothing about a copy.
 */
export function nextUploadTry(err: unknown, attempt: number, waits: readonly UploadWait[]): { why: UploadWait['why']; waitMs: number } | null {
  switch (err instanceof PublishError ? err.kind : null) {
    case 'STOPPED':
      return { why: 'stopped', waitMs: 0 };
    case 'LIMIT':
    case 'QUOTA': {
      const waitMs = (err as PublishError).kind === 'LIMIT' ? LIMIT_WAIT_MS : QUOTA_WAIT_MS;
      return triesUsed('video', 'limit', attempt, waits) >= MAX_LIMIT_ATTEMPTS ? null : { why: 'limit', waitMs };
    }
    case 'TRANSIENT': {
      const tries = triesUsed('video', 'platform', attempt, waits);
      return tries >= MAX_PLATFORM_ATTEMPTS ? null : { why: 'platform', waitMs: PLATFORM_WAITS_MS[tries - 1] ?? PLATFORM_WAIT_AFTER_MS };
    }
    case null:
      return triesUsed('video', 'other', attempt, waits) >= MAX_ATTEMPTS ? null : { why: 'other', waitMs: RETRY_WAIT_MS };
    // AUTH, REJECTED and UNCONFIRMED: a person has to look, and nothing is sent again by itself.
    default:
      return null;
  }
}

/**
 * KI-990: the same for a thumbnail: four tries of its own, however many its video took. A limit uses none of them, and
 * ends it at the twelfth like its video's.
 */
export function nextThumbnailTry(err: unknown, attempt: number, waits: readonly UploadWait[]): { why: UploadWait['why']; waitMs: number } | null {
  const { retry, waitMs } = thumbnailFailure(err);
  if (!retry) return null;
  const kind = err instanceof PublishError ? err.kind : null;
  if (kind === 'STOPPED') return { why: 'stopped', waitMs };
  const why = kind === 'LIMIT' || kind === 'QUOTA' ? 'limit' : 'other';
  const most = why === 'limit' ? MAX_LIMIT_ATTEMPTS : MAX_ATTEMPTS;
  return triesUsed('thumbnail', why, attempt, waits) >= most ? null : { why, waitMs };
}

/** An episode's cut approved at Gate 2, with its master's storage key, and what was approved for the publication. */
interface ApprovedEpisode {
  cut: EpisodeCut & { asset: { storageKey: string } | null };
  approved: ApprovedEpisodePublication;
}

/** An upload's claim on its publication: the row as this run left it when it took it (UPLOADING, at this attempt). */
interface UploadClaim {
  id: string;
  status: 'UPLOADING';
  attempts: number;
}

/** A database client: the database itself, or a transaction of the caller's. */
type DbClient = Database | Prisma.TransactionClient;

/** A failed publication whose upload may have left a video on the platform, with its cut's version where it is an earlier cut's. */
type DoubtfulUpload = Publication & { version?: number | undefined };

/** An earlier cut of the episode in the owner's words ("cut v1" is said of the cut being decided on, on the page). */
const olderVersion = (version: number | undefined): string => `An earlier version of this episode${version === undefined ? '' : ` (v${version})`}`;

/** What a sent video leaves for the rest of its upload: its id, how a token is asked for, the thumbnail to set. */
interface SentVideo {
  videoId: string;
  token: () => Promise<string>;
  thumbnailAssetId: string | null;
}

/** What goes with a video, as it was approved (the rest of the metadata is the channel's). */
type ApprovedDetails = Pick<UploadDetails, 'title' | 'description' | 'tags' | 'privacy' | 'publishAt'>;

/** A video's channel configuration for its upload; one that cannot be resolved stops the upload for a person (it does not fix itself). */
async function channelProfile(db: Database, projectId: string): Promise<ChannelConfig> {
  try {
    return await resolveChannelConfig(db, projectId);
  } catch (err) {
    if (err instanceof ChannelConfigError) throw new PublishError('REJECTED', `the channel's configuration cannot be read: ${err.message}`);
    throw err;
  }
}

export const ApprovePublishInput = z
  .object({
    title: z.string().trim().min(3).max(100).optional(),
    /** Not given: the channel's default privacy (its profile's publishing section; 'public' for the default profile). */
    privacy: z.enum(['public', 'unlisted', 'private']).default('public'),
    /** ISO time it goes public (absent: as soon as it is uploaded). */
    publishAt: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();
export type ApprovePublishInput = z.input<typeof ApprovePublishInput>;

export interface ConnectionView {
  connected: boolean;
  externalChannelId: string | null;
  externalTitle: string | null;
  status: string | null;
  lastError: string | null;
  longUploads: string | null;
  connectedAt: string | null;
  /** Whether the server has publishing credentials at all (YOUTUBE_CLIENT_ID / _SECRET). */
  configured: boolean;
}

/** What a fresh look at a connected account found (KI-990). */
export interface ConnectionCheck {
  /** Whether the account may upload videos over 15 minutes; null: the platform has not said. */
  longUploads: boolean | null;
  /** When the platform last answered. Unchanged after a look that failed, or one that came too soon after another. */
  checkedAt: Date;
  /**
   * Why the last look left what is stored (KI-989, review: every one read "YouTube could not be asked", also where
   * Google had refused the studio's key, and where YouTube had answered). Absent when it found the answer.
   * STUDIO_KEY: Google does not take the studio's own key. KEY_CHANGED: the sign-in was given to another key.
   * NOT_STATED: it answered, and not whether this channel's account may upload long videos. NO_ANSWER: anything else.
   */
  unread?: 'STUDIO_KEY' | 'KEY_CHANGED' | 'NOT_STATED' | 'NO_ANSWER';
}

/** One look at a channel's account: when it began, its answer while it is on its way, and what it came to. */
interface AccountLook {
  at: number;
  under: Promise<ConnectionCheck> | null;
  unread?: ConnectionCheck['unread'];
}

/** The least time between two looks at one account (KI-990): a page read again and again asks the platform once a minute. */
export const CONNECTION_CHECK_MIN_MS = 60_000;
/** How long one look may take: a page waits for it. */
const CONNECTION_CHECK_TIMEOUT_MS = 10_000;

/** The platform's word on long uploads as yes, no, or not said. Only 'allowed' lets an episode through Gate 2. */
const longUploadsAllowed = (status: string | null): boolean | null => (status === 'allowed' ? true : status === 'eligible' || status === 'disallowed' ? false : null);

/** What the owner reads when Google's consent page came back without a permission the uploads need (KI-990). */
const TICK_EVERY_BOX = 'Connect again and tick every box Google shows.';
export const CONNECTED_WITHOUT_UPLOAD = `YouTube was connected without permission to upload. ${TICK_EVERY_BOX}`;
export const CONNECTED_WITHOUT_READING = `YouTube was connected without permission to see your channel. ${TICK_EVERY_BOX}`;

export interface PublicationView {
  id: string;
  projectId: string;
  channelId: string;
  renderId: string;
  status: string;
  privacy: string;
  title: string;
  publishAt: string | null;
  notBefore: string | null;
  externalVideoId: string | null;
  url: string | null;
  thumbnailSet: boolean;
  attempts: number;
  error: string | null;
  approvedBy: string;
  createdAt: string;
  uploadedAt: string | null;
  /** An episode's publication: the cut it publishes (renderId is the cut too). Absent on a film's. */
  episodeCutId?: string;
}

export function toPublicationView(p: Publication): PublicationView {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return { id: p.id, projectId: p.projectId, channelId: p.channelId, renderId: p.renderId, status: p.status, privacy: p.privacy, title: p.title, publishAt: iso(p.publishAt), notBefore: iso(p.notBefore), externalVideoId: p.externalVideoId, url: p.url, thumbnailSet: p.thumbnailSet, attempts: p.attempts, error: p.error, approvedBy: p.approvedBy, createdAt: p.createdAt.toISOString(), uploadedAt: iso(p.uploadedAt), ...(p.episodeCutId ? { episodeCutId: p.episodeCutId } : {}) };
}

export interface PublisherDeps {
  db: Database;
  providers: Pick<ProviderSet, 'storage'>;
  packager: Pick<Packager, 'package' | 'forRender'>;
  /** The platform's cap per video (STUDIO_MAX_VIDEO_COST_USD): packaging at Gate 2 stays within it (or the channel's lower one). */
  videoCapUsd: number;
  key: Buffer;
  youtube: YouTubeClient | null;
  logger?: Logger;
  intervalMs?: number;
  /** How often a running episode upload gives its sign of life (default: every minute). */
  uploadHeartbeatMs?: number;
  /** How long the write of an uploaded video's id waits before each further try (default: 0.5 s, 2 s, 5 s). */
  saveRetryMs?: readonly number[];
  /** How long after a stop a video on its way goes on, and its answer is waited for (default: 15 s and 22 s). */
  stopGraceMs?: { send: number; answer: number };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class Publisher {
  private readonly logger: Logger;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  /** Aborted by stop() (KI-990), for good: a stopped Publisher starts nothing any more. */
  private readonly halt = new AbortController();
  /** The last look at each channel's account by this process, and the one under way (KI-990). */
  private readonly looks = new Map<string, AccountLook>();

  constructor(private readonly deps: PublisherDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  private yt(): YouTubeClient {
    if (!this.deps.youtube) throw new ConflictError('Publishing is not set up on this server: set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET, or YT_CLIENT_ID and YT_CLIENT_SECRET (a Google Cloud OAuth client with the YouTube Data API enabled)');
    return this.deps.youtube;
  }

  private async channel(ref: string) {
    const { db } = this.deps;
    const c = UUID.test(ref) ? await db.channel.findUnique({ where: { id: ref } }) : await db.channel.findUnique({ where: { slug: ref } });
    if (!c) throw new NotFoundError('Channel', ref);
    return c;
  }

  // ── The connection ────────────────────────────────────────────────────────

  async connectUrl(channelRef: string, redirectUri: string): Promise<string> {
    await assertChannelAllows(this.deps.db, channelRef, 'SIGN_IN'); // an archived channel connects no account
    const channel = await this.channel(channelRef);
    return this.yt().consentUrl(redirectUri, signState(this.deps.key, { channelId: channel.id, redirectUri, at: Date.now() }));
  }

  /**
   * The sign-in came back: the account it picked is this channel's from now on. Returns the channel's slug.
   *
   * KI-990: Google lets the person leave any box of its consent page unticked and signs them in all the same. Without the
   * permission to upload every upload would be refused after the approval, so nothing is stored and the owner is told what
   * to tick; a connection the channel already had stays as it is. Without the statistics everything still works.
   */
  async completeConnect(code: string, state: string, actor: string): Promise<string> {
    const { db, key } = this.deps;
    const s = readState(key, state);
    await assertChannelAllows(db, s.channelId, 'SIGN_IN'); // archived since the sign-in was started
    const yt = this.yt();
    const t = await yt.exchangeCode(code, s.redirectUri);
    const granted = new Set(t.scope.split(/\s+/));
    if (!granted.has(UPLOAD_SCOPE)) throw new PublishError('AUTH', CONNECTED_WITHOUT_UPLOAD);
    if (!granted.has(READ_SCOPE)) throw new PublishError('AUTH', CONNECTED_WITHOUT_READING);
    if (!granted.has(STATISTICS_SCOPE)) this.logger.warn({ channelId: s.channelId }, 'the channel is connected without permission to read its statistics: uploads work');
    const me = await yt.myChannel(t.accessToken);
    const channel = await db.channel.findUniqueOrThrow({ where: { id: s.channelId } });
    const data = { externalChannelId: me.id, externalTitle: me.title, refreshTokenEnc: seal(key, t.refreshToken), scopes: t.scope, status: 'CONNECTED', lastError: null, longUploads: me.longUploads, connectedBy: actor, connectedAt: new Date(), checkedAt: new Date() };
    await db.channelConnection.upsert({ where: { channelId: channel.id }, create: { channelId: channel.id, provider: 'youtube', ...data }, update: data });
    this.logger.info({ channel: channel.slug, account: me.title, longUploads: me.longUploads }, 'channel connected to its publishing account');
    return channel.slug;
  }

  async connection(channelRef: string): Promise<ConnectionView> {
    const channel = await this.channel(channelRef);
    const c = await this.deps.db.channelConnection.findUnique({ where: { channelId: channel.id } });
    return { connected: !!c && c.status === 'CONNECTED', externalChannelId: c?.externalChannelId ?? null, externalTitle: c?.externalTitle ?? null, status: c?.status ?? null, lastError: c?.lastError ?? null, longUploads: c?.longUploads ?? null, connectedAt: c?.connectedAt.toISOString() ?? null, configured: !!this.deps.youtube };
  }

  /**
   * KI-990: reads the channel's account again (whether it may upload over 15 minutes), so that an account verified by
   * phone after it was connected is seen without connecting it again. At most once a minute for one channel; looks asked
   * for at the same time share one answer. A look that fails, or whose answer does not say, keeps what is stored, and
   * `checkedAt` then stays when the platform last answered; `unread` says why, also to one that asks again within the
   * minute. It throws only when there is nothing to look at: no such channel, no publishing on this server, or a
   * channel that is not connected.
   *
   * A sign-in that Google says has ended is marked as the upload would mark it: the owner is asked to connect again now,
   * not after the approval. One this server cannot decrypt is left alone (KI-919: the key may come back). So is one of
   * which Google refused the studio and not the sign-in (KI-989: a changed client secret): a mere look at a page would
   * have broken the channel's connection for good, and connecting again would not have mended it.
   */
  async refreshConnection(channelRef: string): Promise<ConnectionCheck> {
    const yt = this.yt();
    const channel = await this.channel(channelRef);
    const conn = await this.deps.db.channelConnection.findUnique({ where: { channelId: channel.id } });
    if (!conn || conn.status !== 'CONNECTED') throw new ConflictError('The channel is not connected to its publishing account: connect it on the channel page first');
    const stored: ConnectionCheck = { longUploads: longUploadsAllowed(conn.longUploads), checkedAt: conn.checkedAt ?? conn.connectedAt };
    const last = this.looks.get(channel.id);
    if (last?.under) return last.under;
    if (Date.now() - Math.max(last?.at ?? 0, stored.checkedAt.getTime()) < CONNECTION_CHECK_MIN_MS) {
      // Why the last look found nothing holds until the platform has answered again (another process, a new connection).
      return last?.unread && last.at > stored.checkedAt.getTime() ? { ...stored, unread: last.unread } : stored;
    }
    const look: AccountLook = { at: Date.now(), under: null };
    this.looks.set(channel.id, look);
    look.under = this.lookAtAccount(yt, conn, stored)
      .then((found) => {
        look.unread = found.unread;
        return found;
      })
      .finally(() => void (look.under = null));
    return look.under;
  }

  /** One look at a connected account, written only while the connection is the one it looked at. `stored`: what a failed look leaves. */
  private async lookAtAccount(yt: YouTubeClient, conn: ChannelConnection, stored: ConnectionCheck): Promise<ConnectionCheck> {
    const { db, key } = this.deps;
    const signal = AbortSignal.any([AbortSignal.timeout(CONNECTION_CHECK_TIMEOUT_MS), this.halt.signal]);
    const same = { channelId: conn.channelId, status: 'CONNECTED', refreshTokenEnc: conn.refreshTokenEnc };
    const kept = (unread: NonNullable<ConnectionCheck['unread']>, why: string): ConnectionCheck => {
      this.logger.warn({ channelId: conn.channelId, unread, why }, "the channel's publishing account could not be read again: what is stored stays");
      return { ...stored, unread };
    };
    const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));
    try {
      const refreshToken = unseal(key, conn.refreshTokenEnc);
      const access = await yt.accessToken(refreshToken, signal).catch(async (err: unknown) => {
        if (signInEnded(err)) await db.channelConnection.updateMany({ where: same, data: { status: 'ERROR', lastError: err.message.slice(0, 2000) } });
        throw err;
      });
      const me = await yt.myChannel(access, signal);
      if (me.id !== conn.externalChannelId) return kept('NOT_STATED', 'the sign-in answers for another channel than the one connected');
      const longUploads = longUploadsAllowed(me.longUploads);
      if (longUploads === null) return kept('NOT_STATED', 'the platform did not say whether the account may upload long videos');
      const checkedAt = new Date();
      const saved = await db.channelConnection.updateMany({ where: same, data: { longUploads: me.longUploads, checkedAt } });
      return saved.count ? { longUploads, checkedAt } : stored;
    } catch (err) {
      return kept(studioChanged(err) ? 'KEY_CHANGED' : studioRefused(err) ? 'STUDIO_KEY' : 'NO_ANSWER', reason(err));
    }
  }

  async disconnect(channelRef: string): Promise<void> {
    const channel = await this.channel(channelRef);
    await this.deps.db.channelConnection.deleteMany({ where: { channelId: channel.id } });
  }

  // ── Gate 2 ────────────────────────────────────────────────────────────────

  /**
   * Gate 2: the person approves the project's newest finished render for publishing. It is packaged first if it is
   * not; its channel must be connected; a video over 15 minutes needs an account allowed long uploads.
   */
  async approve(projectId: string, raw: ApprovePublishInput, actor: string): Promise<PublicationView> {
    const input = ApprovePublishInput.parse(raw ?? {});
    const { db } = this.deps;
    await assertProjectOpen(db, projectId, 'PUBLISH'); // not an archived film, nor one of a paused or archived channel
    const project = await db.project.findUnique({ where: { id: projectId } });
    if (!project) throw new NotFoundError('Project', projectId);
    // Gate 2 is absolute: an anthology episode's story or frame is published only as the whole episode, at its own Gate 2.
    if (project.kind !== 'FILM') throw new ConflictError("This project is part of an anthology episode: it is published only as the whole episode, approved at the episode's Gate 2");
    if (!project.channelId) throw new ConflictError('The project belongs to no channel: nothing to publish it to');
    // The privacy the person chose, else the channel's default (its profile's publishing section).
    let privacy = input.privacy;
    if (raw?.privacy === undefined) {
      try {
        privacy = (await resolveChannelConfig(db, projectId)).profile.publishing.defaultPrivacy;
      } catch (err) {
        if (err instanceof ChannelConfigError) throw new ConflictError(`The channel's configuration cannot be read: ${err.message}`);
        throw err;
      }
    }
    // KI-927: the whole film's render. A preview rendered since is never what goes out.
    const render = await db.animationRender.findFirst({ where: { projectId, status: 'SUCCEEDED', storyboard: { scope: 'FULL' } }, orderBy: { createdAt: 'desc' }, include: { asset: { select: { durationMs: true } } } });
    if (!render?.assetId) throw new ConflictError('The project has no finished render to publish');
    const assertUnpublished = async (client: DbClient) => {
      const open = await client.publication.findFirst({ where: { renderId: render.id, status: { in: OPEN_PUBLICATION } }, select: { status: true } });
      if (open) throw new ConflictError(`This render is already ${open.status === 'PUBLISHED' ? 'published' : 'approved for publishing'}`);
    };
    await assertUnpublished(db);
    const conn = await db.channelConnection.findUnique({ where: { channelId: project.channelId } });
    if (!conn || conn.status !== 'CONNECTED') throw new ConflictError('The channel is not connected to its publishing account: connect it on the channel page first');
    if ((render.asset?.durationMs ?? 0) > LONG_UPLOAD_MS && conn.longUploads !== 'allowed') throw new ConflictError('The video is over 15 minutes and the account is not allowed long uploads (verify it by phone in YouTube Studio), or the platform removes it');
    const pkg = (await this.deps.packager.forRender(render.id)) ?? (await this.packageWithinBudget(projectId));
    // The title: the person's, else the default (the first; with a pays-off check, the first that pays off, never a flagged one).
    const title = input.title ?? pkg.chosenTitle ?? pkg.defaultTitle ?? (pkg.payOffCheck ? null : project.title);
    if (!title) throw new ConflictError(pkg.payOffCheck?.status === 'FAILED' ? 'The pays-off check could not run, so no title is used by default: choose or write one' : 'Every title failed the pays-off check: choose or write one');
    // KI-930 (review): text the platform would refuse (a description over its limit, a title with nothing in it) is
    // refused here, before anything is approved: no publication is made, and the upload could only have failed on it.
    const unsendable = uploadTextProblem({ title, description: pkg.description ?? '' });
    if (unsendable) throw new ConflictError(unsendable);
    // A package with thumbnails but none in use: its words were flagged (or not checked), so the person picks one.
    if (pkg.thumbnails.length && !pkg.thumbnailUrl) throw new ConflictError(pkg.payOffCheck?.status === 'FAILED' ? 'The pays-off check could not run, so no thumbnail is used by default: choose one' : "The thumbnail's words failed the pays-off check: choose a thumbnail anyway, or package again");
    const publishAt = input.publishAt ? new Date(input.publishAt) : null;
    if (publishAt && publishAt.getTime() < Date.now() + 60_000) throw new ConflictError('The publish time is in the past');
    // Asked again with the write, under the project's row lock (the lock an archive takes): an archive or a pause that
    // landed while the video was being packaged refuses here, and one that comes after sees this publication.
    const channelId = project.channelId;
    const row = await db.$transaction(async (tx) => {
      await assertProjectOpen(tx, projectId, 'PUBLISH', { lock: true });
      // Two approvals may have passed the early check before either had a
      // package. Only the first under the project lock creates a publication.
      await assertUnpublished(tx);
      return tx.publication.create({ data: { projectId, channelId, renderId: render.id, packageId: pkg.id, title, privacy, publishAt, approvedBy: actor, notBefore: new Date() } });
    });
    this.logger.info({ projectId, publicationId: row.id, publishAt, privacy }, 'video approved for publishing');
    void this.tick();
    return toPublicationView(row);
  }

  /** Packages the render at Gate 2 (paid: one call, two with honest titles) when that fits the per-video budget; else the person packages it on purpose from the Inbox. */
  private async packageWithinBudget(projectId: string): Promise<VideoPackageView> {
    const check = await packagingBudget(this.deps.db, projectId, this.deps.videoCapUsd).catch((err: unknown) => {
      if (err instanceof ChannelConfigError) throw new ConflictError(`The channel's configuration cannot be read: ${err.message}`);
      throw err;
    });
    if (!check.ok) throw new ConflictError(`The video is not packaged yet, and ${check.reason}: package it from the Inbox if you choose to spend it, then approve it again`);
    return this.deps.packager.package(projectId);
  }

  /**
   * Gate 2 for an anthology episode (ANTHOLOGY_EPISODES §10.6): the owner approves one cut for publishing, the cut they
   * saw (input.cutId), which must be the episode's newest. The frame project is not archived; the cut is READY, with
   * its master and its FINAL judgement, and packaged; the channel is connected (an episode runs over 15 minutes, so the
   * account must be allowed long uploads). The title is the owner's, else the package's chosen or first (every title it
   * offers paid off); the thumbnail is the variant the owner picks by its layout, else the package's default, and never
   * one the pays-off check dropped. Without a publish time the episode uploads now and is as its privacy says once the
   * upload ends.
   *
   * In one transaction: the Gate 2 approval (FINAL_VIDEO on the frame project, keyed by the cut), the publication
   * (render_id and episode_cut_id: the cut), the record of what was approved for it (the upload sends exactly that: the
   * package, the title, the thumbnail, the description, the tags, the privacy, the time, the master's file and the
   * account), the cut and the episode APPROVED; then the upload loop runs. A second decision on the cut is a 409.
   *
   * A cut already approved whose every publication failed before anything was sent (a sign-in that lapsed, a refused
   * upload) is published again by approving it again: no second decision is recorded. A cut whose earlier upload may
   * have left a video on the platform (it was interrupted, it ended without the platform naming a video, or its
   * publication failed holding a video id) is approved again only with the owner's word that the channel holds no copy
   * (input.checkedNoCopy): without it a 409 saying why, with the video id where one is known; with it a new
   * publication, a new decision and a new record, each saying who confirmed it.
   *
   * KI-990: all of this is asked of the whole episode, not of this cut alone. A cut sent back after an upload whose end
   * was in doubt left its question behind, and the next cut went up beside whatever the platform held. An earlier cut's
   * upload that an approval already carries the owner's word about is not asked about again.
   *
   * `opts.privacyNote` says why the privacy is what it is, after it in the approval's words (the Gate 2 service's
   * "the pilot, SW-028": a channel's first episode goes out private, whatever the owner sent).
   */
  async approveEpisode(episodeId: string, raw: EpisodeApproveInput, actor: string, opts: { privacyNote?: string } = {}): Promise<PublicationView> {
    const input = EpisodeApproveInput.parse(raw);
    const { db } = this.deps;
    const episode = await db.episode.findUnique({ where: { id: episodeId }, include: { frame: true } });
    if (!episode) throw new NotFoundError('Episode', episodeId);
    const frame = episode.frame;
    if (frame.kind !== 'EPISODE_FRAME') throw new ConflictError("The episode's frame project is not a frame project");
    if (frame.archivedAt) throw new ConflictError("The episode's frame project is archived: an archived episode is not approved for publishing (restore it first)");
    const cut = await db.episodeCut.findFirst({ where: { episodeId }, orderBy: { version: 'desc' }, include: { asset: { select: { durationMs: true, sizeBytes: true, checksumSha256: true } } } });
    if (!cut) throw new ConflictError('The episode has no cut to approve');
    // The approval is of the cut the owner saw: a newer cut made meanwhile is never approved unseen. (An id is the same
    // id in capitals.)
    const seenId = input.cutId.toLowerCase();
    if (seenId !== cut.id.toLowerCase()) {
      const seen = await db.episodeCut.findFirst({ where: { id: seenId, episodeId }, select: { version: true } });
      throw new ConflictError(seen ? `Cut v${seen.version} is no longer the episode's newest (v${cut.version} is): look at cut v${cut.version} and decide on that` : `The approval names a cut that is not this episode's: its newest is cut v${cut.version}`);
    }
    const decision = await db.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' } });
    if (decision && decision.decision !== 'APPROVED') throw new ConflictError(`Gate 2 has already decided on cut v${cut.version} (${decision.decision.toLowerCase()})`);
    // Approved already: an approval whose every publication failed (approving again publishes it again), or the owner's
    // decision recorded just before by the Gate 2 service.
    const approved = decision?.decision === 'APPROVED';
    if (cut.status !== 'READY' && !(approved && cut.status === 'APPROVED')) throw new ConflictError(`Cut v${cut.version} is ${cut.status}: only a READY cut goes to Gate 2`);
    if (episode.status !== 'AWAITING_APPROVAL' && !(approved && episode.status === 'APPROVED')) throw new ConflictError(`The episode is ${episode.status}, not awaiting approval`);
    // An upload of the episode that was interrupted no longer stands in the way (it is failed, its end in doubt).
    await this.releaseInterrupted({ projectId: frame.id });
    await this.assertNoneStands(db, frame.id, cut);
    // A second upload of the same episode needs a person's eyes on the channel first.
    const doubt = await this.inDoubt(db, frame.id, cut.id);
    if (doubt.length && input.checkedNoCopy !== true) throw new ConflictError(this.inDoubtMessage(cut, doubt));
    if (!cut.assetId) throw new ConflictError(`Cut v${cut.version} has no master`);
    // The approval pins the master by its size and checksum: a master without them could be swapped unseen.
    if (cut.asset?.sizeBytes == null || !cut.asset.checksumSha256) {
      throw new ConflictError(`Cut v${cut.version}'s master has no ${cut.asset?.sizeBytes == null ? (cut.asset?.checksumSha256 ? 'size' : 'size and no checksum') : 'checksum'} on record, so the file that is approved could not be told from another: assemble the cut again`);
    }
    const judged = cut.finalJudgementId ?? (await db.judgement.findFirst({ where: { projectId: frame.id, gate: 'EPISODE_FINAL', artifactId: cut.id }, select: { id: true } }))?.id;
    if (!judged) throw new ConflictError(`Cut v${cut.version} has no FINAL judgement yet`);
    const conn = await db.channelConnection.findUnique({ where: { channelId: episode.channelId } });
    if (!conn || conn.status !== 'CONNECTED') throw new ConflictError('The channel is not connected to its publishing account: connect it on the channel page first');
    // A cut whose duration is not on record counts as long: an episode always runs over 15 minutes.
    const durationMs = cut.durationMs ?? cut.asset?.durationMs ?? null;
    if ((durationMs === null || durationMs > LONG_UPLOAD_MS) && conn.longUploads !== 'allowed') {
      throw new ConflictError(`${durationMs === null ? "The episode's duration is not on record (an episode runs over 15 minutes)" : 'The episode is over 15 minutes'} and the account is not allowed long uploads (verify it by phone in YouTube Studio), or the platform removes it`);
    }
    const pkg = await db.videoPackage.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' } });
    if (!pkg) throw new ConflictError(`Cut v${cut.version} is not packaged yet`);
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []);
    const title = input.title ?? pkg.chosenTitle ?? strings(pkg.titles)[0];
    if (!title) throw new ConflictError('No title paid off: write one, or send the package back');
    // KI-930 (review): text the platform would refuse is refused here, before the decision is recorded (the record
    // freezes the description: the upload sends it whole or not at all, never cut).
    const unsendable = uploadTextProblem({ title, description: pkg.description }, true);
    if (unsendable) throw new ConflictError(unsendable);
    const variant = this.episodeThumbnail(pkg, input.thumbnail);
    let privacy = input.privacy;
    if (!privacy) {
      try {
        privacy = (await resolveChannelConfig(db, frame.id)).profile.publishing.defaultPrivacy;
      } catch (err) {
        if (err instanceof ChannelConfigError) throw new ConflictError(`The channel's configuration cannot be read: ${err.message}`);
        throw err;
      }
    }
    const publishAt = input.publishAt ? new Date(input.publishAt) : null;
    if (publishAt && publishAt.getTime() < Date.now() + 60_000) throw new ConflictError('The publish time is in the past');
    // What was approved, in words: the Gate 2 approval's note and the record's message. No publish time: it uploads now.
    const when = publishAt ? `public at ${publishAt.toISOString()}` : `no publish time given: it uploads now and is ${privacy} as soon as the upload ends`;
    const approvedWords = `Approved for publishing: "${title}"${variant ? `, the ${variant.layout} thumbnail` : ''}, ${privacy}${opts.privacyNote ? ` (${opts.privacyNote})` : ''}, ${when}`;

    const row = await db.$transaction(async (tx) => {
      // The cut's row is locked while the decision is made: of two approvals at once, the second sees the first's.
      await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${cut.id}::uuid FOR UPDATE`;
      // Asked under the frame project's row lock (the lock an archive or a pause takes): neither slips past an approval.
      await assertProjectOpen(tx, frame.id, 'PUBLISH', { lock: true });
      const now = await tx.episodeCut.findUniqueOrThrow({ where: { id: cut.id }, select: { status: true } });
      if (now.status !== cut.status) throw new ConflictError(`Cut v${cut.version} changed while it was approved (now ${now.status})`);
      if (await tx.episodeCut.findFirst({ where: { episodeId, version: { gt: cut.version } }, select: { id: true } })) throw new ConflictError(`Cut v${cut.version} is no longer the episode's newest`);
      await this.assertNoneStands(tx, frame.id, cut);
      // The earlier uploads whose end is in doubt, as they are now: each is named in what the owner confirms.
      const doubtful = await this.inDoubt(tx, frame.id, cut.id);
      if (doubtful.length && input.checkedNoCopy !== true) throw new ConflictError(this.inDoubtMessage(cut, doubtful));
      const checkedNoCopy = doubtful.length ? { by: actor, at: new Date().toISOString(), publications: doubtful.map((d) => ({ id: d.id, videoId: d.externalVideoId })) } : null;
      const words = checkedNoCopy
        ? `${approvedWords}. Approved again after an upload whose end was in doubt: ${actor} confirmed that the channel holds no copy of it (${doubtful.map((d) => `publication ${d.id}${d.episodeCutId === cut.id ? '' : ` of cut v${d.version}`}${d.externalVideoId ? `, video ${d.externalVideoId}` : ''}`).join('; ')})`
        : approvedWords;
      const last = await tx.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      if ((last?.id ?? null) !== (decision?.id ?? null)) throw new ConflictError(`Gate 2 has already decided on cut v${cut.version}`);
      // One decision per cut, except a second upload: that is a decision of its own, with the owner's confirmation.
      const approval = !approved || checkedNoCopy ? await tx.approval.create({ data: { projectId: frame.id, gate: 'FINAL_VIDEO', decision: 'APPROVED', notes: words.slice(0, 4000), decidedBy: actor, projectStatus: frame.status, episodeCutId: cut.id }, select: { id: true } }) : null;
      if (cut.status === 'READY') await tx.episodeCut.update({ where: { id: cut.id }, data: { status: 'APPROVED' } });
      if (episode.status === 'AWAITING_APPROVAL') {
        const moved = await tx.episode.updateMany({ where: { id: episodeId, status: 'AWAITING_APPROVAL' }, data: { status: 'APPROVED' } });
        if (!moved.count) throw new ConflictError('The episode is no longer awaiting approval');
      }
      if (variant && pkg.chosenThumbnail !== variant.layout) await tx.videoPackage.update({ where: { id: pkg.id }, data: { chosenThumbnail: variant.layout, thumbnailAssetId: variant.assetId, thumbnailText: variant.text } });
      const publication = await tx.publication.create({ data: { projectId: frame.id, channelId: episode.channelId, renderId: cut.id, episodeCutId: cut.id, packageId: pkg.id, title, privacy, publishAt, approvedBy: actor, notBefore: new Date() } });
      // Exactly what was approved, as the package, the master and the account are now: the upload sends this to that
      // account, whatever any of them becomes later.
      const record: ApprovedEpisodePublication = {
        publicationId: publication.id,
        episodeCutId: cut.id,
        packageId: pkg.id,
        title,
        thumbnail: variant ? { layout: variant.layout, assetId: variant.assetId, text: variant.text } : null,
        description: pkg.description,
        tags: strings(pkg.tags),
        privacy,
        publishAt: publishAt ? publishAt.toISOString() : null,
        approvedBy: actor,
        master: { assetId: cut.assetId!, sizeBytes: cut.asset?.sizeBytes == null ? null : Number(cut.asset.sizeBytes), checksumSha256: cut.asset?.checksumSha256 ?? null },
        account: { externalChannelId: conn.externalChannelId, externalTitle: conn.externalTitle },
        checkedNoCopy,
      };
      await tx.projectEvent.create({ data: { projectId: frame.id, type: EPISODE_PUBLICATION_APPROVED, message: `Cut v${cut.version}: ${words}`.slice(0, 2000), data: record as unknown as Prisma.InputJsonValue } });
      // The learning loop's record (LEARNING_LOOP.md §3.2): GATE2_APPROVE with the title and thumbnail picked.
      if (approval) await captureFact(tx, { approval: approval.id }, { live: true, logger: this.logger });
      return publication;
    });
    this.logger.info({ episodeId, cutId: cut.id, publicationId: row.id, publishAt, privacy, decided: !approved }, 'episode approved for publishing');
    void this.tick();
    return toPublicationView(row);
  }

  /**
   * Refuses while a publication of the episode is in flight or out: any of this cut (one that waits included), and one of
   * an earlier cut whose video is on its way or on the platform (KI-990: only this cut's were looked at).
   */
  private async assertNoneStands(client: DbClient, frameProjectId: string, cut: Pick<EpisodeCut, 'id' | 'version'>): Promise<void> {
    const own = await client.publication.findFirst({ where: { episodeCutId: cut.id, status: { in: OPEN_PUBLICATION } } });
    if (own) throw new ConflictError(own.status === 'PUBLISHED' ? `Cut v${cut.version} is already published` : `Cut v${cut.version} is already approved for publishing`);
    const older = await client.publication.findFirst({
      where: { projectId: frameProjectId, episodeCutId: { not: cut.id }, OR: [{ status: { in: ['UPLOADING', 'PUBLISHED'] } }, { status: { in: ['SCHEDULED', 'WAITING'] }, externalVideoId: { not: null } }] },
    });
    if (!older?.episodeCutId) return;
    const which = olderVersion((await this.cutVersions(client, [older.episodeCutId])).get(older.episodeCutId));
    const video = older.externalVideoId ? ` (video ${older.externalVideoId})` : '';
    throw new ConflictError(
      older.status === 'PUBLISHED'
        ? `${which} is already published${video}: this one is not uploaded beside it`
        : older.externalVideoId
          ? `${which} is already on the platform${video}, and the last steps of its upload are being finished: this one is not uploaded beside it`
          : `${which} is being uploaded right now, and an upload cannot be recalled: wait until it has ended`,
    );
  }

  private async cutVersions(client: DbClient, cutIds: readonly string[]): Promise<Map<string, number>> {
    const cuts = await client.episodeCut.findMany({ where: { id: { in: [...new Set(cutIds)] } }, select: { id: true, version: true } });
    return new Map(cuts.map((c) => [c.id, c.version]));
  }

  /**
   * The failed publications of an episode whose upload may have left a video on the platform: one that holds a video id,
   * and one that ended in doubt (interrupted, or the platform named no video: its error carries the warning). All of
   * them for the cut being approved; of an earlier cut's only those no approval carries the owner's word about yet.
   */
  private async inDoubt(client: DbClient, frameProjectId: string, cutId: string): Promise<DoubtfulUpload[]> {
    const rows = await client.publication.findMany({ where: { projectId: frameProjectId, episodeCutId: { not: null }, status: 'FAILED', OR: [{ externalVideoId: { not: null } }, { error: { contains: MAY_HOLD_A_COPY } }] }, orderBy: { createdAt: 'asc' } });
    if (!rows.some((r) => r.episodeCutId !== cutId)) return rows;
    const cleared = await this.clearedCopies(client, frameProjectId);
    const asked = rows.filter((r) => r.episodeCutId === cutId || !cleared(r));
    const versions = await this.cutVersions(client, asked.map((r) => r.episodeCutId!));
    return asked.map((r) => ({ ...r, version: versions.get(r.episodeCutId!) }));
  }

  /**
   * KI-990: whether an approval of the episode already carries the owner's word that the channel holds no copy of an
   * upload, as that upload is now (one that gained a video since is not cleared by it). Only records Gate 2's own rule
   * trusts count: readable, and the only one of their publication.
   */
  private async clearedCopies(client: DbClient, frameProjectId: string): Promise<(p: Pick<Publication, 'id' | 'externalVideoId'>) => boolean> {
    const events = await client.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_PUBLICATION_APPROVED }, select: { data: true } });
    const named = (data: unknown) => (data as { publicationId?: unknown } | null)?.publicationId;
    const words = events.flatMap((e) => {
      const read = ApprovedEpisodePublication.safeParse(e.data);
      if (!read.success || events.filter((o) => named(o.data) === read.data.publicationId).length !== 1) return [];
      return read.data.checkedNoCopy?.publications ?? [];
    });
    return (p) => words.some((w) => w.id === p.id && w.videoId === p.externalVideoId);
  }

  /** Why an episode with an upload in doubt is not approved without the owner's confirmation. */
  private inDoubtMessage(cut: Pick<EpisodeCut, 'id' | 'version'>, doubtful: readonly DoubtfulUpload[]): string {
    const known = doubtful.find((d) => d.externalVideoId);
    const shown = known ?? doubtful.at(-1)!;
    // The failure as it was recorded, without the warning these words repeat.
    const why = ((shown.error ?? '').split(MAY_HOLD_A_COPY)[0] ?? '').trim().replace(/[.:]$/, '').slice(0, 300) || 'no reason on record';
    const own = shown.episodeCutId === cut.id;
    return known
      ? `${own ? `Cut v${cut.version}` : olderVersion(shown.version)} is already on the platform (video ${known.externalVideoId}), though its publication failed (${why}). Look at it in YouTube Studio: keep that video, or remove it and ${CONFIRM_NO_COPY}`
      : `${own ? `An earlier upload of cut v${cut.version}` : `${olderVersion(shown.version)} was being uploaded before, and that upload`} ended without the platform saying whether it kept the video (${why}). Look at the channel in YouTube Studio: once it holds no copy (or you removed it), ${CONFIRM_NO_COPY}`;
  }

  /** The thumbnail variant of an episode's package to publish: the one picked by its layout, else the package's default; never one the pays-off check dropped. */
  private episodeThumbnail(pkg: VideoPackage, layout: string | undefined): { layout: string; assetId: string; text: string } | null {
    const variants = (Array.isArray(pkg.thumbnails) ? pkg.thumbnails : []).flatMap((x) => {
      const v = (x ?? {}) as Record<string, unknown>;
      return typeof v.layout === 'string' && typeof v.assetId === 'string' ? [{ layout: v.layout, assetId: v.assetId, text: typeof v.text === 'string' ? v.text : '', paysOff: v.paysOff === true }] : [];
    });
    if (layout) {
      const v = variants.find((x) => x.layout === layout);
      if (!v) throw new ConflictError(`The package has no "${layout}" thumbnail (${variants.length ? `its thumbnails: ${variants.map((x) => x.layout).join(', ')}` : 'it has none'})`);
      if (!v.paysOff) throw new ConflictError(`The "${layout}" thumbnail's words failed the pays-off check: choose another, or send the package back`);
      return v;
    }
    // None drawn (no layout could be): published without a custom thumbnail, as a film's package without one.
    if (!variants.length) return null;
    const v = variants.find((x) => x.assetId === pkg.thumbnailAssetId && x.paysOff);
    if (!v) throw new ConflictError('No thumbnail paid off: send the package back');
    return v;
  }

  async list(filter: { projectId?: string } = {}): Promise<PublicationView[]> {
    const rows = await this.deps.db.publication.findMany({ where: filter.projectId ? { projectId: filter.projectId } : {}, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map(toPublicationView);
  }

  // ── The loop ──────────────────────────────────────────────────────────────

  start(): void {
    if (this.timer || !this.deps.youtube || this.halt.signal.aborted) return;
    // What an interrupted episode upload of an earlier run left on disk (a copy as large as its master).
    void this.sweepUploadDirs().catch((err: unknown) => this.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the leftover upload copies could not be removed'));
    this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? 60_000);
    this.timer.unref?.();
  }

  /**
   * The server is stopping (KI-990): nothing new is taken up, a fetch from storage ends at once, no upload session is
   * opened, and a video on its way gets a short while to go out whole (STOP_GRACE_MS). What had not gone out whole is
   * left waiting and starts again by itself. `settled()` then says when the upload has ended and is written down. It is
   * for good: a restart is another process.
   */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!this.halt.signal.aborted) this.halt.abort(new PublishError('STOPPED', STOPPED_BEFORE_SENDING));
  }

  async settled(): Promise<void> {
    while (this.busy) await this.busy;
  }

  /** Uploads what is due, one at a time (never two at once in this process). */
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    if (this.halt.signal.aborted) return Promise.resolve();
    this.busy = (async () => {
      try {
        // An interrupted upload is released first; a failure to look for one never stops what is due.
        await this.releaseInterrupted().catch((err: unknown) => this.logger.error({ err: err instanceof Error ? err.message : String(err) }, 'the interrupted uploads could not be looked for'));
        for (let i = 0; i < 5 && !this.halt.signal.aborted; i++) {
          // An upload not started yet waits while its channel is paused or its film is archived (one in progress finishes); it goes out once the channel is active again and the film is brought back.
          const due = await this.deps.db.publication.findFirst({ where: { status: { in: ['SCHEDULED', 'WAITING'] }, channel: { status: 'ACTIVE' }, project: { archivedAt: null }, OR: [{ notBefore: null }, { notBefore: { lte: new Date() } }] }, orderBy: { createdAt: 'asc' } });
          if (!due) break;
          await this.upload(due);
        }
      } catch (err) {
        this.logger.error({ err: err instanceof Error ? err.message : String(err) }, 'publisher tick failed');
      } finally {
        this.busy = null;
      }
    })();
    return this.busy;
  }

  /**
   * An upload that was interrupted (its publication UPLOADING with no sign of life for UPLOAD_STALE_MS: the server
   * stopped or restarted while it ran) no longer blocks the owner, and is never sent again by itself. With no video id
   * on record the platform may or may not hold the video: the publication is FAILED, saying so, and an episode's cut is
   * approved again only with the owner's word that the channel holds no copy. With the video's id on record nothing is
   * in doubt: the loop finishes it (its thumbnail), sending no video again. A film's is released the same way (KI-922:
   * it stayed UPLOADING for ever).
   *
   * KI-110: an attempt that recorded that it started to fetch its video, and never that it started to send it, sent
   * nothing. Its publication goes back to waiting and starts again by itself (after MAX_ATTEMPTS tries it is failed,
   * without the warning: nothing was sent; KI-990: a wait for a limit or for the platform is none of them). In any doubt
   * the attempt counts as sent.
   */
  private async releaseInterrupted(where: { episodeCutId?: string; projectId?: string } = {}, now = Date.now(), client: DbClient = this.deps.db): Promise<void> {
    const stale = await client.publication.findMany({
      where: { status: 'UPLOADING', ...where, updatedAt: { lt: new Date(now - UPLOAD_STALE_MS) } },
      select: { id: true, projectId: true, episodeCutId: true, attempts: true, updatedAt: true, externalVideoId: true },
    });
    for (const p of stale) {
      const unsent = !p.externalVideoId && (await this.sentNothing(client, p));
      const data = p.externalVideoId
        ? { status: 'WAITING', notBefore: new Date(now), error: INTERRUPTED_AFTER_VIDEO }
        : unsent
          ? triesUsed('video', 'other', p.attempts, await this.waitsOf(client, p)) < MAX_ATTEMPTS
            ? { status: 'WAITING', notBefore: new Date(now), error: INTERRUPTED_BEFORE_SENDING }
            : { status: 'FAILED', notBefore: null, error: INTERRUPTED_TOO_OFTEN }
          : { status: 'FAILED', notBefore: null, error: `The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over ${Math.round(UPLOAD_STALE_MS / 60_000)} minutes. ${p.episodeCutId ? CHECK_FOR_A_COPY : CHECK_FOR_A_COPY_FILM}` };
      // Only as it was read: an upload that gave a sign of life meanwhile is left alone (one that starts to send writes
      // the row first, markSending, so it can never be released as unsent and send as well).
      const moved = await client.publication.updateMany({ where: { id: p.id, status: 'UPLOADING', updatedAt: p.updatedAt }, data });
      if (moved.count) this.logger.warn({ publicationId: p.id, videoId: p.externalVideoId, unsent }, p.externalVideoId ? 'an interrupted upload is finished' : data.status === 'WAITING' ? 'an upload interrupted before anything was sent starts again' : 'an interrupted upload is failed for the owner');
    }
  }

  /**
   * KI-110: whether an interrupted attempt is known to have sent nothing. It must have recorded that it began to fetch
   * its video, and nothing may say that it, or any later attempt, started to send. Anything else counts as sent: an
   * attempt of before these records, a record that cannot be read.
   */
  private async sentNothing(client: DbClient, p: { id: string; projectId: string; attempts: number }): Promise<boolean> {
    const events = await client.projectEvent.findMany({ where: { projectId: p.projectId, type: PUBLICATION_UPLOAD_STEP, data: { path: ['upload', 'publication'], equals: p.id } }, select: { data: true } });
    const records = events.map((e) => UploadStepRecord.safeParse(e.data));
    if (records.some((r) => !r.success)) return false;
    const steps = records.flatMap((r) => (r.success ? [r.data.upload] : [])).filter((u) => u.attempt >= p.attempts);
    return steps.some((u) => u.attempt === p.attempts && u.step === 'fetching') && !steps.some((u) => u.step === 'sending');
  }

  /** KI-990: the waits of a publication so far. One that cannot be read is left out: its try counts as an 'other'. */
  private async waitsOf(client: DbClient, p: { id: string; projectId: string }): Promise<UploadWait[]> {
    const events = await client.projectEvent.findMany({ where: { projectId: p.projectId, type: PUBLICATION_UPLOAD_WAIT, data: { path: ['wait', 'publication'], equals: p.id } }, select: { data: true } });
    return events.flatMap((e) => {
      const read = UploadWaitRecord.safeParse(e.data);
      return read.success ? [read.data.wait] : [];
    });
  }

  /**
   * KI-990: a try that did not get through leaves its publication waiting for the next one, with the record of what the
   * wait is for, in one transaction. False: the publication is no longer this run's claim, and nothing is written.
   */
  private leaveWaiting(p: Pick<Publication, 'id' | 'projectId'>, mine: UploadClaim, of: UploadWait['of'], next: { why: UploadWait['why']; waitMs: number }, error: string): Promise<boolean> {
    return this.deps.db.$transaction(async (tx) => {
      const waits = await tx.publication.updateMany({ where: mine, data: { status: 'WAITING', notBefore: new Date(Date.now() + next.waitMs), error: error.slice(0, 2000) } });
      if (!waits.count) return false;
      const wait: UploadWait = { publication: p.id, attempt: mine.attempts, of, why: next.why };
      await tx.projectEvent.create({ data: { projectId: p.projectId, type: PUBLICATION_UPLOAD_WAIT, message: `${of === 'video' ? 'The upload to YouTube' : "The video's thumbnail"} did not go through at try ${mine.attempts}: it is tried again by itself.`, data: { wait } } });
      return true;
    });
  }

  /** KI-110: this attempt is about to fetch its video; nothing of it has gone to the platform. */
  private async markFetching(p: Pick<Publication, 'id' | 'projectId'>, mine: UploadClaim): Promise<void> {
    const data = { upload: { publication: p.id, attempt: mine.attempts, step: 'fetching' } };
    await this.deps.db.projectEvent.create({ data: { projectId: p.projectId, type: PUBLICATION_UPLOAD_STEP, message: `The upload to YouTube started: the sign-in is checked and the video fetched from storage (try ${mine.attempts}).`, data } });
  }

  /**
   * KI-110: the point of no return, recorded before the first request that can carry the video to the platform, in one
   * transaction with a last look at the claim. False: the publication is no longer this run's (failed, withdrawn, or
   * released as interrupted), or it holds a video already, so nothing is sent. The look writes the row: of a release
   * of this row as "nothing was sent" and the start of a send, only one can happen. A record that cannot be written
   * throws, and nothing is sent.
   */
  private markSending(p: Pick<Publication, 'id' | 'projectId'>, mine: UploadClaim): Promise<boolean> {
    return this.deps.db.$transaction(async (tx) => {
      const still = await tx.publication.updateMany({ where: { ...mine, externalVideoId: null }, data: { updatedAt: new Date() } });
      if (!still.count) return false;
      const data = { upload: { publication: p.id, attempt: mine.attempts, step: 'sending' } };
      await tx.projectEvent.create({ data: { projectId: p.projectId, type: PUBLICATION_UPLOAD_STEP, message: `The video is being sent to YouTube (try ${mine.attempts}).`, data } });
      return true;
    });
  }

  /**
   * Withdraws what has not gone out yet of a cut's publishing. The Gate 2 service calls it before it records a
   * rejection of an approved cut, or withdraws its approval, in the same transaction (`tx`; without one it runs in its
   * own). A publication that is SCHEDULED or WAITING is failed with the reason, and nothing of it is sent afterwards.
   * UPLOADING is the point of no return: while a publication of the cut is uploading the call is refused with a 409
   * (an upload cannot be recalled; once it has ended the owner can set the video private or remove it), and nothing is
   * changed. A cut already published, and one that waits with its video already on the platform, is refused the same
   * way, with the video named. Returns the publications it failed.
   */
  async withdrawEpisodePublication(episodeCutId: string, reason: string, tx?: Prisma.TransactionClient): Promise<PublicationView[]> {
    if (!tx) return this.deps.db.$transaction((own) => this.withdrawEpisodePublication(episodeCutId, reason, own));
    const cut = await tx.episodeCut.findUnique({ where: { id: episodeCutId }, select: { version: true } });
    if (!cut) throw new NotFoundError('EpisodeCut', episodeCutId);
    // An upload that stopped long ago is no upload in flight.
    await this.releaseInterrupted({ episodeCutId }, Date.now(), tx);
    const NOT_STARTED = ['SCHEDULED', 'WAITING'];
    const waiting = await tx.publication.findMany({ where: { episodeCutId, status: { in: NOT_STARTED } }, select: { id: true, externalVideoId: true } });
    // A publication that waits with its video already on the platform is past the point of no return too: only its
    // last steps are left (the thumbnail, the record).
    const sent = waiting.find((w) => w.externalVideoId);
    if (sent) throw new ConflictError(`Cut v${cut.version} is already on the platform (video ${sent.externalVideoId}): its upload went through, and only its last steps are waiting, so it cannot be withdrawn here. Set the video private or remove it in YouTube Studio`);
    // The write first, then the look: an upload that claims a row at this moment either finds it FAILED (and sends
    // nothing), or its claim is seen below.
    for (const w of waiting) {
      await tx.publication.updateMany({ where: { id: w.id, status: { in: NOT_STARTED }, externalVideoId: null }, data: { status: 'FAILED', notBefore: null, error: `Withdrawn before it was uploaded: ${reason}`.slice(0, 2000) } });
    }
    const standing = await tx.publication.findFirst({ where: { episodeCutId, status: { in: OPEN_PUBLICATION } }, orderBy: { createdAt: 'desc' } });
    if (standing?.status === 'PUBLISHED') throw new ConflictError(`Cut v${cut.version} is already published${standing.externalVideoId ? ` (video ${standing.externalVideoId})` : ''}: a published episode is not withdrawn here. Set the video private or remove it in YouTube Studio`);
    if (standing?.status === 'UPLOADING') throw new ConflictError(`Cut v${cut.version} is being uploaded right now, and an upload cannot be recalled once it has started. Wait until it has ended: the video can then be set private or removed in YouTube Studio`);
    if (standing) throw new ConflictError(`Cut v${cut.version} was approved for publishing again while it was being withdrawn: try again`);
    const failed = await tx.publication.findMany({ where: { id: { in: waiting.map((w) => w.id) }, status: 'FAILED' }, orderBy: { createdAt: 'asc' } });
    if (failed.length) this.logger.warn({ episodeCutId, publications: failed.map((f) => f.id) }, "an episode's publication is withdrawn before its upload");
    return failed.map(toPublicationView);
  }

  /**
   * Removes the temporary copies interrupted episode uploads left behind (each as large as a master): directories of
   * the upload's name under the system's temporary folder that gave no sign of life for UPLOAD_STALE_MS (a running
   * upload touches its own every minute). Returns how many were removed.
   */
  async sweepUploadDirs(now = Date.now()): Promise<number> {
    let removed = 0;
    for (const name of await readdir(tmpdir())) {
      if (!name.startsWith(UPLOAD_DIR_PREFIX)) continue;
      const dir = join(tmpdir(), name);
      const info = await stat(dir).catch(() => null);
      if (!info?.isDirectory() || info.mtimeMs > now - UPLOAD_STALE_MS) continue;
      await rm(dir, { recursive: true, force: true }).then(
        () => removed++,
        () => undefined,
      );
    }
    if (removed) this.logger.warn({ removed }, 'leftover copies of interrupted episode uploads removed');
    return removed;
  }

  /**
   * A running upload's sign of life, until the returned function is called: its publication's updated_at (while the
   * row is still its claim) and its temporary directory's time.
   */
  private heartbeat(mine: UploadClaim, at: { dir: string | null }): () => void {
    const timer = setInterval(() => {
      const now = new Date();
      void this.deps.db.publication.updateMany({ where: mine, data: { updatedAt: now } }).catch(() => undefined);
      if (at.dir) void utimes(at.dir, now, now).catch(() => undefined);
    }, this.deps.uploadHeartbeatMs ?? UPLOAD_HEARTBEAT_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /**
   * KI-919 (review): a stored sign-in that cannot be decrypted with this server's key (a deploy with another
   * TOKEN_ENCRYPTION_KEY, or another password where the key is derived from it) is not the account's failure. It failed
   * every due publication at once and marked the connection, which then needed a reconnect even after the key was back.
   * It is looked at before the publication is claimed: the publication waits, as it was read, with nothing claimed,
   * fetched or sent and no try counted, and the connection is left as it is. Once the sign-in can be read again the next
   * look uploads it as usual. True: the publication waits, and this look does nothing more with it.
   *
   * Review: the wait had no end. It is bounded by SIGN_IN_WAIT_MAX_MS, counted from the first look that could not read
   * the sign-in, not from the approval (a publication that had waited hours for the platform's quota would fail at
   * once under a wrong key, the very case the wait is for). The row itself says when that look was: the first look
   * writes the wait's words and the row's updated_at is then set by the database; every later look finds those words
   * and writes the row with the updated_at it read, so the time stays the first look's. Nothing else writes a waiting
   * row. After the bound this answers false, and the claim that follows fails the publication for a person.
   */
  private async waitsForSignIn(p: Publication): Promise<boolean> {
    const { db, key } = this.deps;
    const conn = await db.channelConnection.findUnique({ where: { channelId: p.channelId } });
    // No connection, or one that is not connected: the upload itself says so, as before.
    if (!conn || conn.status !== 'CONNECTED') return false;
    try {
      unseal(key, conn.refreshTokenEnc);
      return false;
    } catch {
      const now = Date.now();
      // When this wait began, or null at its first look (whatever the publication waited for before is not counted).
      const since = p.status === 'WAITING' && (p.error ?? '').startsWith(SIGN_IN_WAIT_STARTS) ? p.updatedAt.getTime() : null;
      if (since !== null && now - since >= SIGN_IN_WAIT_MAX_MS) {
        this.logger.error({ publicationId: p.id, channelId: p.channelId, waitedMs: now - since }, "THE CHANNEL'S STORED SIGN-IN STILL CANNOT BE DECRYPTED WITH THIS SERVER'S KEY: the publication is no longer held back and fails for a person; connect the channel again");
        return false;
      }
      // The next look, and never later than the end of the wait.
      const next = since === null ? now + RETRY_WAIT_MS : Math.min(now + RETRY_WAIT_MS, since + SIGN_IN_WAIT_MAX_MS);
      // Only as it was read (the claim's own condition): a row another run took or changed is left to that run.
      const waits = await db.publication.updateMany({
        where: { id: p.id, status: p.status, attempts: p.attempts, notBefore: p.notBefore, externalVideoId: null },
        data: { status: 'WAITING', notBefore: new Date(next), error: SIGN_IN_UNREADABLE, ...(since === null ? {} : { updatedAt: p.updatedAt }) },
      });
      this.logger.error({ publicationId: p.id, channelId: p.channelId, written: waits.count > 0 }, "THE CHANNEL'S STORED SIGN-IN CANNOT BE DECRYPTED WITH THIS SERVER'S KEY (TOKEN_ENCRYPTION_KEY, or the password it is derived from): the publication waits and nothing is sent; restore the key, or connect the channel again");
      return true;
    }
  }

  private async upload(p: Publication): Promise<void> {
    const { db } = this.deps;
    // KI-919 (review): asked before the claim, and only where a video would be sent (a publication whose video is out
    // has only its thumbnail left, and a server with no publishing client fails for a person: KI-371).
    if (this.deps.youtube && !p.externalVideoId && (await this.waitsForSignIn(p))) return;
    // KI-990: told to stop since the loop looked: the publication is left as it is, for the next process.
    if (this.halt.signal.aborted) return;
    // A stale poll can see WAITING again after another worker tried the
    // upload. Claim only the exact attempt and schedule the poll observed.
    const claimed = await db.publication.updateMany({
      where: {
        id: p.id, status: p.status, attempts: p.attempts, notBefore: p.notBefore, externalVideoId: p.externalVideoId,
        channel: { status: 'ACTIVE' }, project: { archivedAt: null },
      },
      data: { status: 'UPLOADING', attempts: { increment: 1 } },
    });
    if (!claimed.count) return;
    const mine: UploadClaim = { id: p.id, status: 'UPLOADING', attempts: p.attempts + 1 };
    let episode: ApprovedEpisode | null;
    try {
      // Gate 2 is absolute: an episode's publication goes out only as the owner approved it at Gate 2 (else nothing is sent).
      episode = await this.approvedEpisode(p);
    } catch (err) {
      await this.failedOrWaits(p, mine, err);
      return;
    }
    // An upload deals with its own failures: none of them may ever lead to a second send (KI-922: a film's too).
    await this.publish(p, episode, mine);
  }

  /**
   * An upload that did not go through, written only while the publication is still this run's claim: failed for a
   * person (the sign-in, a refusal, an answer that was lost, or too many tries), else waiting for its next try
   * (nextUploadTry, KI-990).
   */
  private async failedOrWaits(p: Publication, mine: UploadClaim, err: unknown): Promise<void> {
    const { db } = this.deps;
    const kind = err instanceof PublishError ? err.kind : 'OTHER';
    const why = err instanceof Error ? err.message : String(err);
    const next = nextUploadTry(err, mine.attempts, await this.waitsOf(db, p));
    // UNCONFIRMED (the whole video was sent, and no answer named a video): never tried again by itself (a second copy).
    const message = kind === 'UNCONFIRMED' ? `${why}. ${p.episodeCutId ? CHECK_FOR_A_COPY : CHECK_FOR_A_COPY_FILM}` : why;
    const written = next
      ? await this.leaveWaiting(p, mine, 'video', next, message)
      : (await db.publication.updateMany({ where: mine, data: { status: 'FAILED', notBefore: null, error: message.slice(0, 2000) } })).count > 0;
    // KI-989: a refusal of the studio itself (its client secret) fails this upload, and leaves the channel connected:
    // its sign-in has not ended, and works again once the same client is put right (studioRefused).
    if (kind === 'AUTH' && !studioRefused(err)) await db.channelConnection.updateMany({ where: { channelId: p.channelId }, data: { status: 'ERROR', lastError: why.slice(0, 2000) } });
    this.logger.warn({ publicationId: p.id, kind, attempts: mine.attempts, err: why, written, waitMs: next?.waitMs ?? null }, !written ? 'an upload failed after its publication was taken from it: nothing is written' : next ? 'publication waits' : 'publication failed');
  }

  /**
   * Gate 2 at the upload (absolute), before anything is sent. A film's publication passes (null) when its render is its
   * own project's. One on an anthology episode's project, or one naming an episode cut, is the owner's decision on
   * exactly one cut, and is refused unless all of this holds: the cut is its episode's, on the episode's frame project
   * and the episode's channel; the cut is APPROVED and its newest Gate 2 decision is APPROVED; the episode is still
   * APPROVED and its frame project not archived; the cut is the episode's newest; exactly one record of Gate 2 says
   * what was approved for this publication, and the publication still says the same (cut, package, title, privacy,
   * time); the cut's master is the file that record names (its asset, and its size and checksum where on record); the
   * record's thumbnail is one of its package's that passed the pays-off check; and no other publication of the episode,
   * of this cut or an earlier one (KI-990), is uploading, published, or may have left a video on the platform (unless
   * this approval, or for an earlier cut any approval before it, carries the owner's word that the channel holds no copy
   * of that one).
   */
  private async approvedEpisode(p: Publication): Promise<ApprovedEpisode | null> {
    const { db } = this.deps;
    const project = await db.project.findUnique({ where: { id: p.projectId }, select: { kind: true } });
    if (!p.episodeCutId && (project?.kind ?? 'FILM') === 'FILM') {
      // A film publishes a render of its own: never another project's (a story of an episode has renders too).
      const render = await db.animationRender.findUnique({ where: { id: p.renderId }, select: { projectId: true } });
      if (render && render.projectId !== p.projectId) throw new PublishError('REJECTED', "the publication's render is not a render of its project: a video is uploaded only for the project it was approved on");
      return null;
    }
    const refuse = (why: string) => new PublishError('REJECTED', `${why}: an episode is uploaded only as its cut approved at Gate 2`);
    if (!p.episodeCutId) throw refuse("this publication is on one of an episode's projects and names no cut");
    const cut = await db.episodeCut.findUnique({
      where: { id: p.episodeCutId },
      include: { asset: { select: { storageKey: true, sizeBytes: true, checksumSha256: true } }, episode: { select: { status: true, channelId: true, frameProjectId: true, frame: { select: { archivedAt: true } } } } },
    });
    if (!cut || cut.episode.frameProjectId !== p.projectId || p.renderId !== cut.id) throw refuse("the publication's cut is not a cut of its episode");
    if (p.channelId !== cut.episode.channelId) throw refuse("the publication names another channel than the episode's");
    const approval = await db.approval.findFirst({ where: { projectId: p.projectId, episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' } });
    if (cut.status !== 'APPROVED' || approval?.decision !== 'APPROVED') throw refuse(`cut v${cut.version} has no Gate 2 approval`);
    if (cut.episode.status !== 'APPROVED') throw refuse(`the episode is ${cut.episode.status}, no longer approved for publishing`);
    if (cut.episode.frame.archivedAt) throw refuse("the episode's frame project is archived");
    const newer = await db.episodeCut.findFirst({ where: { episodeId: cut.episodeId, version: { gt: cut.version } }, orderBy: { version: 'desc' }, select: { version: true } });
    if (newer) throw refuse(`cut v${cut.version} is no longer the episode's newest (v${newer.version} is)`);
    const found = await approvalRecord(db, p);
    if (!('record' in found)) throw refuse(found.why);
    const approved = found.record;
    const same = approved.episodeCutId === cut.id && approved.packageId === p.packageId && approved.title === p.title && approved.privacy === p.privacy && (approved.publishAt ? new Date(approved.publishAt).getTime() : null) === (p.publishAt?.getTime() ?? null);
    if (!same) throw refuse('the publication no longer says what Gate 2 approved for it (its cut, package, title, privacy or time changed)');
    // The master: the file the record names, as that file was when it was approved.
    const master = approved.master;
    const sameMaster = !!cut.asset && cut.assetId === master.assetId && (master.sizeBytes === null || (cut.asset.sizeBytes !== null && Number(cut.asset.sizeBytes) === master.sizeBytes)) && (master.checksumSha256 === null || cut.asset.checksumSha256 === master.checksumSha256);
    if (!sameMaster) throw refuse(`cut v${cut.version}'s master is no longer the file Gate 2 approved (another file, or its size or checksum changed)`);
    // The thumbnail: one of the approved package's own that passed the pays-off check.
    if (approved.thumbnail) {
      const chosen = approved.thumbnail;
      const pkg = await db.videoPackage.findUnique({ where: { id: approved.packageId }, select: { episodeCutId: true, thumbnails: true } });
      const variant = (Array.isArray(pkg?.thumbnails) ? pkg.thumbnails : []).map((x) => (x ?? {}) as Record<string, unknown>).find((v) => v.assetId === chosen.assetId && v.layout === chosen.layout);
      if (pkg?.episodeCutId !== cut.id || variant?.paysOff !== true) throw refuse("the thumbnail on record is not one of the approved package's that passed the pays-off check");
    }
    // One upload per episode (KI-990: it was one per cut, so a cut made after an upload in doubt went up unasked): no
    // other publication of any of its cuts is in flight or out, and none may have left a video on the platform that the
    // owner has not confirmed is gone.
    const word = approved.checkedNoCopy?.publications ?? [];
    const confirmed = word.map((x) => x.id);
    const looked = { id: true, episodeCutId: true, status: true, externalVideoId: true } as const;
    const others = await db.publication.findMany({
      where: { projectId: p.projectId, episodeCutId: { not: null }, id: { notIn: [p.id, ...confirmed] }, OR: [{ status: { in: ['UPLOADING', 'PUBLISHED'] } }, { externalVideoId: { not: null } }, { status: 'FAILED', error: { contains: MAY_HOLD_A_COPY } }] },
      select: looked,
    });
    const earlier = others.some((o) => o.episodeCutId !== cut.id) ? await this.clearedCopies(db, p.projectId) : () => false;
    const other = others.find((o) => o.episodeCutId === cut.id || o.status !== 'FAILED' || !earlier(o));
    // The owner's word covers a publication as it was when they gave it: one that is in flight or out, or that has
    // gained a video since (its upload ended after they looked), is not cleared by it.
    const cleared = confirmed.length ? await db.publication.findMany({ where: { projectId: p.projectId, id: { in: confirmed } }, select: looked }) : [];
    const live = cleared.find((c) => c.status === 'UPLOADING' || c.status === 'PUBLISHED');
    const since = cleared.find((c) => c.externalVideoId !== (word.find((x) => x.id === c.id)?.videoId ?? null));
    const stands = other ?? live ?? since;
    if (!stands) return { cut, approved };
    const version = stands.episodeCutId && stands.episodeCutId !== cut.id ? ((await this.cutVersions(db, [stands.episodeCutId])).get(stands.episodeCutId) ?? '?') : cut.version;
    if (other) {
      throw refuse(
        other.status === 'UPLOADING'
          ? `another publication of cut v${version} is uploading`
          : other.status === 'PUBLISHED'
            ? `another publication of cut v${version} is published`
            : other.externalVideoId
              ? `another publication of cut v${version} holds a video on the platform (${other.externalVideoId})`
              : `an earlier upload of cut v${version} may have left a video on the platform, and this approval does not say that the owner looked`,
      );
    }
    if (live) throw refuse(`another publication of cut v${version} is ${live.status === 'UPLOADING' ? 'uploading' : 'published'}`);
    throw refuse(
      stands.externalVideoId
        ? `an earlier upload of cut v${version} left a video on the platform (${stands.externalVideoId}) after the owner had confirmed that the channel held no copy`
        : `an earlier publication of cut v${version} is no longer as it was when the owner confirmed that the channel held no copy`,
    );
  }

  /**
   * The channel's publishing account as it is connected now: for an episode the account it was approved for, or nothing
   * is sent (a channel disconnected, or connected to another account, since the approval). Returns how its access token
   * is asked for (when it is used: an upload can outlast a token). A stop of the server ends that request (KI-990).
   *
   * KI-919: the stored sign-in is decrypted here, before anything is fetched or sent. One that cannot be read (the key
   * it was sealed with changed) is the sign-in's failure, for a person: it was retried four times as a passing error.
   * A publication with no video out is not claimed while it waits for a sign-in that cannot be read (waitsForSignIn):
   * it reaches this only once that wait is over, or when the sign-in became unreadable after that look.
   */
  private async accountToken(p: Pick<Publication, 'channelId'>, approved: ApprovedEpisodePublication | null, yt: YouTubeClient): Promise<() => Promise<string>> {
    const { db, key } = this.deps;
    const conn = await db.channelConnection.findUnique({ where: { channelId: p.channelId } });
    if (!conn || conn.status !== 'CONNECTED') throw new PublishError('AUTH', `the channel is not connected to its publishing account any more: connect it on the channel page, then approve the ${approved ? 'episode' : 'video'} again`);
    if (approved && conn.externalChannelId !== approved.account.externalChannelId) {
      throw new PublishError('REJECTED', `the channel is now connected to another account ("${conn.externalTitle}") than the one this episode was approved for ("${approved.account.externalTitle}"): approve the episode again to publish it there`);
    }
    let refreshToken: string;
    try {
      refreshToken = unseal(key, conn.refreshTokenEnc);
    } catch {
      throw new SignInUnreadableError();
    }
    return () => yt.accessToken(refreshToken, this.halt.signal);
  }

  /** A write that must not be lost (an uploaded video's id): tried again after each wait of the backoff, then given up with the last error. */
  private async persisted<T>(write: () => Promise<T>): Promise<T> {
    const waits = this.deps.saveRetryMs ?? SAVE_RETRY_MS;
    for (let i = 0; ; i++) {
      try {
        return await write();
      } catch (err) {
        if (i >= waits.length) throw err;
        this.logger.warn({ err: err instanceof Error ? err.message : String(err), tryAgainInMs: waits[i] }, "a write of an uploaded video's id failed: it is tried again");
        await sleep(waits[i]!);
      }
    }
  }

  /**
   * An upload, from its claim to its end: an episode's (§10.6) and, the same way, a film's (KI-922: a film's whole
   * file was held in memory, a lost answer sent it again, and nothing released one left UPLOADING). The video is
   * streamed from storage to a temporary file; then, before anything of the video is sent, everything is looked at
   * again (sendVideo); then the file goes to the platform in the resumable session's one PUT, never held in memory,
   * with the title, the description, the tags, the privacy and the time as Gate 2 approved them and the rest of the
   * metadata from the channel's profile.
   *
   * Every write is made only while the publication is still this run's claim (UPLOADING, at this attempt). Once the
   * platform has returned a video's id no error leads to another send: the id's write is tried again; if it cannot be
   * written the id is logged and the publication can only end FAILED, with the warning; if the publication was taken
   * from this run meanwhile (failed as interrupted, or withdrawn), the id and what to do are recorded on it and its
   * status is left as it is.
   *
   * KI-931: a thumbnail that could not be set for a passing reason leaves the publication waiting, its video's id on
   * it. The run that takes it up again comes here with that id, so it sends no video: it sets the thumbnail only.
   */
  private async publish(p: Publication, episode: ApprovedEpisode | null, mine: UploadClaim): Promise<void> {
    const { db, providers } = this.deps;
    const at = { dir: null as string | null };
    const stopHeartbeat = this.heartbeat(mine, at);
    /** The video the platform returned in this run, until its id is on the publication. */
    let unsaved: string | null = null;
    try {
      // No publishing client on this server (KI-371): a failure for a person to fix, never a wait for the platform.
      if (!this.deps.youtube) throw new PublishError('REJECTED', PUBLISHING_NOT_SET_UP);
      const yt = this.deps.youtube;
      let sent: SentVideo | null = null;
      let videoId = p.externalVideoId;
      // The only way to a send: a publication with no video's id on it, as it was read when it was claimed.
      if (!videoId) {
        // The account as it is now, before the download: no video is downloaded for a channel that cannot publish it.
        const account = await this.accountToken(p, episode?.approved ?? null, yt);
        sent = await this.sendVideo(p, episode, mine, yt, at, account);
        // The publication was taken from this run before anything was sent: nothing is sent, nothing is written.
        if (!sent) return;
        unsaved = videoId = sent.videoId;
        const url = `https://www.youtube.com/watch?v=${videoId}`;
        const saved = await this.persisted(() => db.publication.updateMany({ where: mine, data: { externalVideoId: videoId, url } }));
        unsaved = null;
        if (!saved.count) return await this.strayVideo(p, videoId);
      }
      let thumbnailSet = false;
      let note: string | null = null;
      try {
        // A film's thumbnail is its package's; an episode's is the one Gate 2's record names.
        const assetId = sent ? sent.thumbnailAssetId : episode ? (episode.approved.thumbnail?.assetId ?? null) : await this.filmThumbnail(p);
        if (assetId) {
          // KI-990: the server is stopping: the thumbnail is the next process's to set (the video is not sent again).
          this.halt.signal.throwIfAborted();
          const thumb = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
          // KI-931: never over the platform's 2 MB (a thumbnail stored before that was looked at may be).
          const file = await fitThumbnail(await providers.storage.get(thumb.storageKey), thumb.mimeType);
          // A publication taken up again with its video already out asks for the account only here: whatever is wrong
          // with it now is the thumbnail's failure, never the upload's (the video is on the platform).
          const token = sent ? sent.token : await this.accountToken(p, episode?.approved ?? null, yt);
          await yt.setThumbnail(await token(), videoId, file.bytes, file.mimeType, this.halt.signal);
          thumbnailSet = true;
        }
      } catch (err) {
        const failure = thumbnailFailure(err);
        const next = nextThumbnailTry(err, mine.attempts, await this.waitsOf(db, p));
        if (next) {
          const waits = await this.leaveWaiting(p, mine, 'thumbnail', next, next.why === 'stopped' ? INTERRUPTED_AFTER_VIDEO : `${THUMBNAIL_TRIED_AGAIN} (${failure.why})`);
          if (!waits) return await this.strayVideo(p, videoId);
          this.logger.warn({ publicationId: p.id, videoId, attempts: mine.attempts, err: failure.why }, 'the thumbnail could not be set yet: the publication waits, and no video is sent again');
          return;
        }
        // The real reason, as the platform (or what failed) gave it. "Even after trying again" only where that is what
        // happened (review): this publication was taken up with an earlier run's failed try on it.
        note = thumbnailNote(failure.why, (p.error ?? '').startsWith(THUMBNAIL_NOT_SET_YET));
      }
      const done = await db.publication.updateMany({ where: mine, data: { status: 'PUBLISHED', uploadedAt: new Date(), thumbnailSet, error: note } });
      if (!done.count) return await this.strayVideo(p, videoId);
      this.logger.info({ publicationId: p.id, videoId, thumbnailSet }, 'video uploaded');
    } catch (err) {
      if (unsaved) return await this.unsavedVideo(p, mine, unsaved, err);
      await this.failedOrWaits(p, mine, err);
    } finally {
      stopHeartbeat();
    }
  }

  /** KI-930 (review): a title and a description the platform takes as they are, or the upload stops for the owner (not tried again by itself). */
  private assertSendable(text: { title: string; description: string }, episode: boolean): void {
    const problem = uploadTextProblem(text, episode);
    if (problem) throw new PublishError('REJECTED', problem);
  }

  /** A film's video and what goes with it: its publication's render, title, privacy, time; its package's text, tags. */
  private async filmVideo(p: Publication): Promise<{ storageKey: string; details: ApprovedDetails }> {
    const { db } = this.deps;
    const render = await db.animationRender.findUniqueOrThrow({ where: { id: p.renderId }, include: { asset: true } });
    if (!render.asset) throw new PublishError('REJECTED', 'the render has no video file');
    const pkg = p.packageId ? await db.videoPackage.findUnique({ where: { id: p.packageId } }) : null;
    const tags = Array.isArray(pkg?.tags) ? (pkg!.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [];
    return { storageKey: render.asset.storageKey, details: { title: p.title, description: pkg?.description ?? '', tags, privacy: p.privacy as ApprovedDetails['privacy'], publishAt: p.publishAt } };
  }

  /** A film's thumbnail: its package's (null: it has none, and the video keeps the platform's own). */
  private async filmThumbnail(p: Pick<Publication, 'packageId'>): Promise<string | null> {
    if (!p.packageId) return null;
    return (await this.deps.db.videoPackage.findUnique({ where: { id: p.packageId }, select: { thumbnailAssetId: true } }))?.thumbnailAssetId ?? null;
  }

  /**
   * The video's way to the platform. It is downloaded to a temporary file first, which can take long; then, before
   * anything of the video is sent, everything is looked at again: the publication is still this run's claim (else
   * null: nothing is sent), Gate 2's guard holds as it did at the claim, the file downloaded is the file approved (an
   * episode's master, by its size and checksum), and the channel's account is the one connected now and, for an
   * episode, the one approved for. Any failure: nothing is sent. From the first request that can carry the video on the
   * upload cannot be recalled; that moment is recorded first (markSending, KI-110).
   *
   * KI-990: the platform is asked for a token before the file is fetched (`account`), so a sign-in that lapsed and a
   * platform that is down are found at once, not after a file of several GB. A stop of the server ends everything up to
   * the send at once, and the send as UploadStop says.
   */
  private async sendVideo(p: Publication, episode: ApprovedEpisode | null, mine: UploadClaim, yt: YouTubeClient, at: { dir: string | null }, account: () => Promise<string>): Promise<SentVideo | null> {
    const { db, providers } = this.deps;
    const cut = episode?.cut ?? null;
    if (cut && !cut.asset) throw new PublishError('REJECTED', `cut v${cut.version} has no master`);
    const film = cut ? null : await this.filmVideo(p);
    const storageKey = cut ? cut.asset!.storageKey : film!.storageKey;
    // KI-930 (review): text the platform would refuse (a description over its limit, a title with nothing in it) stops
    // the upload here, before the video is fetched. It is never cut to fit, and it is not tried again by itself (the text
    // is frozen at the approval): the publication fails for the owner, saying what to do, and nothing was sent.
    this.assertSendable(episode ? episode.approved : film!.details, !!episode);
    // The channel's publishing settings, from the guide version the video was made with.
    const profile = (await channelProfile(db, p.projectId)).profile;
    const channel = { categoryId: profile.publishing.categoryId, language: profile.identity.language, madeForKids: profile.publishing.madeForKids };
    const { signal } = this.halt;
    const dir = await mkdtemp(join(tmpdir(), UPLOAD_DIR_PREFIX));
    at.dir = dir;
    let sending = false;
    try {
      const path = join(dir, cut ? 'master.mp4' : 'film.mp4');
      // Recorded before the first question to the platform: a restart during that one proves that nothing was sent too.
      await this.markFetching(p, mine);
      signal.throwIfAborted();
      await account();
      await fileStorage(providers.storage).getToFile(storageKey, path, { signal });
      signal.throwIfAborted();
      const { size } = await stat(path);
      const now = await db.publication.findUnique({ where: { id: p.id } });
      if (!now || now.status !== mine.status || now.attempts !== mine.attempts) {
        this.logger.warn({ publicationId: p.id, status: now?.status ?? null }, "a publication was taken from its upload before anything was sent: nothing is sent");
        return null;
      }
      const again = await this.approvedEpisode(now);
      let details: ApprovedDetails;
      let thumbnailAssetId: string | null;
      if (cut) {
        if (!again) throw new PublishError('REJECTED', "the publication is no longer an episode's: an episode is uploaded only as its cut approved at Gate 2");
        const approved = again.approved;
        if (again.cut.asset?.storageKey !== storageKey) throw new PublishError('REJECTED', `cut v${cut.version}'s master changed while it was downloaded: nothing is sent`);
        if (approved.master.sizeBytes !== null && size !== approved.master.sizeBytes) throw new PublishError('REJECTED', `the master's stored file (${size} bytes) is not the file Gate 2 approved (${approved.master.sizeBytes} bytes): nothing is sent`);
        if (approved.master.checksumSha256 !== null && (await fileSha256(path, signal)) !== approved.master.checksumSha256) throw new PublishError('REJECTED', "the master's stored file is not the file Gate 2 approved (its checksum differs): nothing is sent");
        details = { title: approved.title, description: approved.description, tags: approved.tags, privacy: approved.privacy, publishAt: approved.publishAt ? new Date(approved.publishAt) : null };
        thumbnailAssetId = approved.thumbnail?.assetId ?? null;
      } else {
        // A publication that names an episode's cut now is no film's any more: it goes out at the episode's Gate 2.
        if (again) throw new PublishError('REJECTED', "the publication became an episode's while its video was downloaded: an episode is uploaded only as its cut approved at Gate 2");
        const film = await this.filmVideo(now);
        if (film.storageKey !== storageKey) throw new PublishError('REJECTED', "the film's video changed while it was downloaded: nothing is sent");
        details = film.details;
        thumbnailAssetId = await this.filmThumbnail(now);
      }
      // The text as it is now (a film's package may have changed while the video was fetched): asked again before any request.
      this.assertSendable(details, !!cut);
      const token = await this.accountToken(now, again?.approved ?? null, yt);
      // The access token again only now: the session is opened with a token just made (a fetch can outlast one).
      const access = await token();
      signal.throwIfAborted();
      if (!(await this.markSending(p, mine))) {
        this.logger.warn({ publicationId: p.id }, 'a publication was taken from its upload just before its video was sent: nothing is sent');
        return null;
      }
      sending = true;
      const grace = this.deps.stopGraceMs ?? STOP_GRACE_MS;
      const videoId = await yt.upload(access, { file: { path, size }, ...details, ...channel }, { signal, sendMs: grace.send, answerMs: grace.answer });
      return { videoId, token, thumbnailAssetId };
    } catch (err) {
      // What a stop cut short before the send (the fetch, a checksum) fails in words of its own: it is the stop's.
      if (!sending && !(err instanceof PublishError)) signal.throwIfAborted();
      throw err;
    } finally {
      at.dir = null;
      // A copy that cannot be removed never fails an upload that went through (its video id would be lost); the sweep at start removes it.
      await rm(dir, { recursive: true, force: true }).catch((err: unknown) => this.logger.warn({ dir, err: err instanceof Error ? err.message : String(err) }, "the upload's temporary copy could not be removed"));
    }
  }

  /**
   * The platform returned a video and its id could not be written on the publication (the database failed at each try).
   * The id is logged, loudly; one last write tries to fail the publication with the id on it. If that fails too the
   * publication stays UPLOADING with no sign of life, and is failed as interrupted, with the warning. Either way it
   * ends FAILED: never WAITING, never sent again.
   */
  private async unsavedVideo(p: Publication, mine: UploadClaim, videoId: string, err: unknown): Promise<void> {
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const why = err instanceof Error ? err.message : String(err);
    const what = p.episodeCutId ? 'AN EPISODE' : 'A FILM';
    this.logger.error({ publicationId: p.id, episodeCutId: p.episodeCutId, videoId, url, err: why }, `${what} WAS UPLOADED AND ITS VIDEO ID COULD NOT BE SAVED: the video is on the platform under this id; the publication is failed and is never uploaded again by itself`);
    const error = `The video was uploaded, and its id could not be saved (${why.slice(0, 300)}): the platform holds it as ${videoId} (${url}). Look at it in YouTube Studio: keep that video, or remove it and ${p.episodeCutId ? CONFIRM_NO_COPY : APPROVE_FILM_AGAIN}`;
    await this.deps.db.publication.updateMany({ where: mine, data: { status: 'FAILED', notBefore: null, externalVideoId: videoId, url, error: error.slice(0, 2000) } }).catch((last: unknown) => {
      this.logger.error({ publicationId: p.id, videoId, url, err: last instanceof Error ? last.message : String(last) }, `THE PUBLICATION OF ${p.episodeCutId ? 'AN UPLOADED EPISODE' : 'AN UPLOADED FILM'} COULD NOT BE WRITTEN AT ALL: it stays UPLOADING and is failed as interrupted in ${Math.round(UPLOAD_STALE_MS / 60_000)} minutes; the video is on the platform as ${videoId}`);
    });
  }

  /**
   * An upload ended with a video on the platform after its publication had been taken from it (failed as interrupted
   * while it still ran, or withdrawn past the point of no return). The publication's status is left as it is (a FAILED
   * one is never turned back into PUBLISHED): the video's id and what the owner can do are recorded on it.
   */
  private async strayVideo(p: Publication, videoId: string): Promise<void> {
    const { db } = this.deps;
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    this.logger.error({ publicationId: p.id, episodeCutId: p.episodeCutId, videoId, url }, `${p.episodeCutId ? "an episode's" : "a film's"} upload ended after its publication was taken from it: the video is on the platform under this id`);
    try {
      await this.persisted(async () => {
        const row = await db.publication.findUnique({ where: { id: p.id } });
        // Another run finished the same video: nothing to tell.
        if (!row || (row.externalVideoId === videoId && row.status !== 'FAILED')) return;
        const before = ((row.error ?? '').split(MAY_HOLD_A_COPY)[0] ?? '').trim().replace(/[.:]$/, '').slice(0, 600) || 'no reason on record';
        const error = `The upload went through after its publication was ${row.status === 'FAILED' ? 'failed' : `set ${row.status}`} (${before}): the platform holds the video as ${videoId} (${url}). Look at it in YouTube Studio: keep that video, or set it private or remove it`;
        await db.publication.updateMany({ where: { id: row.id, status: row.status }, data: { ...(row.externalVideoId ? {} : { externalVideoId: videoId, url }), error: error.slice(0, 2000) } });
      });
    } catch (err) {
      this.logger.error({ publicationId: p.id, videoId, url, err: err instanceof Error ? err.message : String(err) }, 'THE ID OF A VIDEO UPLOADED AFTER ITS PUBLICATION WAS TAKEN FROM IT COULD NOT BE SAVED: the video is on the platform under this id');
    }
  }
}
