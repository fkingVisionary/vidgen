import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelConfigError, resolveChannelConfig, type ChannelConfig } from '@docengine/channel';
import { EpisodeApproveInput, type VideoPackageView } from '@docengine/core';
import type { Database, EpisodeCut, Prisma, Publication, VideoPackage } from '@docengine/database';
import { ConflictError, NotFoundError, assertChannelAllows, assertProjectOpen, captureFact, silentLogger, type Logger } from '@docengine/pipeline';
import { fileStorage, type ProviderSet } from '@docengine/providers';
import { z } from 'zod';
import { packagingBudget } from './budget.ts';
import type { Packager } from './packaging.ts';
import { PublishError, YouTubeClient, readState, seal, signState, unseal } from './youtube.ts';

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
 */

/** Over this an account must be allowed long uploads, or the platform removes the video within the hour. */
const LONG_UPLOAD_MS = 15 * 60_000;
const LIMIT_WAIT_MS = 2 * 3_600_000;
const QUOTA_WAIT_MS = 6 * 3_600_000;
const RETRY_WAIT_MS = 15 * 60_000;
const MAX_ATTEMPTS = 4;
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
/** What the owner is asked to confirm before a cut is uploaded a second time (EpisodeApproveInput.checkedNoCopy). */
const CONFIRM_NO_COPY = 'approve the episode again and confirm that the channel holds no copy of it (checkedNoCopy)';
/** What the owner is told when an episode's video may be on the platform without the system knowing its id. */
export const CHECK_FOR_A_COPY = `${MAY_HOLD_A_COPY}: look at the channel in YouTube Studio. Once it holds no copy (or you removed it), ${CONFIRM_NO_COPY}`;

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

/** The sha256 of a file, read as a stream (a master is never held in memory). */
async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class Publisher {
  private readonly logger: Logger;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;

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

  /** The sign-in came back: the account it picked is this channel's from now on. Returns the channel's slug. */
  async completeConnect(code: string, state: string, actor: string): Promise<string> {
    const { db, key } = this.deps;
    const s = readState(key, state);
    await assertChannelAllows(db, s.channelId, 'SIGN_IN'); // archived since the sign-in was started
    const yt = this.yt();
    const t = await yt.exchangeCode(code, s.redirectUri);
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
    const render = await db.animationRender.findFirst({ where: { projectId, status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, include: { asset: { select: { durationMs: true } } } });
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
    // An upload of this cut that was interrupted no longer stands in the way (it is failed, its end in doubt).
    await this.releaseInterrupted({ episodeCutId: cut.id });
    const open = await db.publication.findFirst({ where: { episodeCutId: cut.id, status: { in: OPEN_PUBLICATION } } });
    if (open) throw new ConflictError(this.standingMessage(cut.version, open));
    // A second upload of the same cut needs a person's eyes on the channel first.
    const doubt = await this.inDoubt(db, cut.id);
    if (doubt.length && input.checkedNoCopy !== true) throw new ConflictError(this.inDoubtMessage(cut.version, doubt));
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
      const standing = await tx.publication.findFirst({ where: { episodeCutId: cut.id, status: { in: OPEN_PUBLICATION } } });
      if (standing) throw new ConflictError(this.standingMessage(cut.version, standing));
      // The earlier uploads whose end is in doubt, as they are now: each is named in what the owner confirms.
      const doubtful = await this.inDoubt(tx, cut.id);
      if (doubtful.length && input.checkedNoCopy !== true) throw new ConflictError(this.inDoubtMessage(cut.version, doubtful));
      const checkedNoCopy = doubtful.length ? { by: actor, at: new Date().toISOString(), publications: doubtful.map((d) => ({ id: d.id, videoId: d.externalVideoId })) } : null;
      const words = checkedNoCopy
        ? `${approvedWords}. Approved again after an upload whose end was in doubt: ${actor} confirmed that the channel holds no copy of it (${doubtful.map((d) => `publication ${d.id}${d.externalVideoId ? `, video ${d.externalVideoId}` : ''}`).join('; ')})`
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

  private standingMessage(version: number, p: Publication): string {
    return p.status === 'PUBLISHED' ? `Cut v${version} is already published` : `Cut v${version} is already approved for publishing`;
  }

  /**
   * The failed publications of a cut whose upload may have left a video on the platform: one that holds a video id, and
   * one that ended in doubt (interrupted, or the platform named no video: its error carries the warning).
   */
  private inDoubt(client: DbClient, cutId: string): Promise<Publication[]> {
    return client.publication.findMany({ where: { episodeCutId: cutId, status: 'FAILED', OR: [{ externalVideoId: { not: null } }, { error: { contains: MAY_HOLD_A_COPY } }] }, orderBy: { createdAt: 'asc' } });
  }

  /** Why a cut with an upload in doubt is not approved again without the owner's confirmation. */
  private inDoubtMessage(version: number, doubtful: readonly Publication[]): string {
    const known = doubtful.find((d) => d.externalVideoId);
    // The failure as it was recorded, without the warning these words repeat.
    const why = (((known ?? doubtful.at(-1)!).error ?? '').split(MAY_HOLD_A_COPY)[0] ?? '').trim().replace(/[.:]$/, '').slice(0, 300) || 'no reason on record';
    return known
      ? `Cut v${version} is already on the platform (video ${known.externalVideoId}), though its publication failed (${why}). Look at it in YouTube Studio: keep that video, or remove it and ${CONFIRM_NO_COPY}`
      : `An earlier upload of cut v${version} ended without the platform saying whether it kept the video (${why}). Look at the channel in YouTube Studio: once it holds no copy (or you removed it), ${CONFIRM_NO_COPY}`;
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
    if (this.timer || !this.deps.youtube) return;
    // What an interrupted episode upload of an earlier run left on disk (a copy as large as its master).
    void this.sweepUploadDirs().catch((err: unknown) => this.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the leftover upload copies could not be removed'));
    this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async settled(): Promise<void> {
    while (this.busy) await this.busy;
  }

  /** Uploads what is due, one at a time (never two at once in this process). */
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = (async () => {
      try {
        // An interrupted upload is released first; a failure to look for one never stops what is due.
        await this.releaseInterrupted().catch((err: unknown) => this.logger.error({ err: err instanceof Error ? err.message : String(err) }, 'the interrupted uploads could not be looked for'));
        for (let i = 0; i < 5; i++) {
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
   * An episode's upload that was interrupted (its publication UPLOADING with no sign of life for UPLOAD_STALE_MS: the
   * server stopped or restarted while it ran) no longer blocks the owner, and is never sent again by itself. With no
   * video id on record the platform may or may not hold the video: the publication is FAILED, saying so, and the cut is
   * approved again only with the owner's word that the channel holds no copy. With the video's id on record nothing is
   * in doubt: the loop finishes it (its thumbnail), sending no video again. A film's publication is left as it always
   * was.
   */
  private async releaseInterrupted(where: { episodeCutId?: string } = {}, now = Date.now(), client: DbClient = this.deps.db): Promise<void> {
    const stale = await client.publication.findMany({ where: { status: 'UPLOADING', episodeCutId: where.episodeCutId ?? { not: null }, updatedAt: { lt: new Date(now - UPLOAD_STALE_MS) } }, select: { id: true, updatedAt: true, externalVideoId: true } });
    for (const p of stale) {
      const data = p.externalVideoId
        ? { status: 'WAITING', notBefore: new Date(now), error: 'The upload was interrupted after the platform stored the video: it is finished without sending the video again' }
        : { status: 'FAILED', notBefore: null, error: `The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over ${Math.round(UPLOAD_STALE_MS / 60_000)} minutes. ${CHECK_FOR_A_COPY}` };
      // Only as it was read: an upload that gave a sign of life meanwhile is left alone.
      const moved = await client.publication.updateMany({ where: { id: p.id, status: 'UPLOADING', updatedAt: p.updatedAt }, data });
      if (moved.count) this.logger.warn({ publicationId: p.id, videoId: p.externalVideoId }, p.externalVideoId ? 'an interrupted upload is finished' : 'an interrupted upload is failed for the owner');
    }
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

  /** A running episode upload's sign of life, until the returned function is called: its publication's updated_at (while the row is still its claim) and its temporary directory's time. */
  private heartbeat(mine: UploadClaim, at: { dir: string | null }): () => void {
    const timer = setInterval(() => {
      const now = new Date();
      void this.deps.db.publication.updateMany({ where: mine, data: { updatedAt: now } }).catch(() => undefined);
      if (at.dir) void utimes(at.dir, now, now).catch(() => undefined);
    }, this.deps.uploadHeartbeatMs ?? UPLOAD_HEARTBEAT_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  private async upload(p: Publication): Promise<void> {
    const { db, providers, key } = this.deps;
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
    const attempts = p.attempts + 1;
    const mine: UploadClaim = { id: p.id, status: 'UPLOADING', attempts };
    let episode: ApprovedEpisode | null = null;
    // A film's publication is written as it always was; one refused below, only while it is still this run's claim.
    let film = false;
    try {
      // Gate 2 is absolute: an episode's publication goes out only as the owner approved it at Gate 2 (else nothing is sent).
      episode = await this.approvedEpisode(p);
      if (!episode) {
        film = true;
        const yt = this.yt();
        const conn = await db.channelConnection.findUnique({ where: { channelId: p.channelId } });
        if (!conn || conn.status !== 'CONNECTED') throw new PublishError('AUTH', 'the channel is not connected');
        const access = await yt.accessToken(unseal(key, conn.refreshTokenEnc));
        const render = await db.animationRender.findUniqueOrThrow({ where: { id: p.renderId }, include: { asset: true } });
        if (!render.asset) throw new PublishError('REJECTED', 'the render has no video file');
        const pkg = p.packageId ? await db.videoPackage.findUnique({ where: { id: p.packageId } }) : null;
        const bytes = await providers.storage.get(render.asset.storageKey);
        const tags = Array.isArray(pkg?.tags) ? (pkg!.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [];
        // The channel's publishing settings, from the guide version the video was made with.
        const profile = (await channelProfile(db, p.projectId)).profile;
        const channel = { categoryId: profile.publishing.categoryId, language: profile.identity.language, madeForKids: profile.publishing.madeForKids };
        const videoId = p.externalVideoId ?? (await yt.upload(access, { bytes, title: p.title, description: pkg?.description ?? '', tags, privacy: p.privacy as 'public' | 'unlisted' | 'private', publishAt: p.publishAt, ...channel }));
        await db.publication.update({ where: { id: p.id }, data: { externalVideoId: videoId, url: `https://www.youtube.com/watch?v=${videoId}` } });
        let thumbnailSet = false;
        let note: string | null = null;
        if (pkg?.thumbnailAssetId) {
          try {
            const thumb = await db.mediaAsset.findUniqueOrThrow({ where: { id: pkg.thumbnailAssetId } });
            await yt.setThumbnail(access, videoId, await providers.storage.get(thumb.storageKey));
            thumbnailSet = true;
          } catch (err) {
            note = `the thumbnail could not be set (${err instanceof Error ? err.message.slice(0, 300) : String(err)}): a custom thumbnail needs a phone-verified account`;
          }
        }
        await db.publication.update({ where: { id: p.id }, data: { status: 'PUBLISHED', uploadedAt: new Date(), thumbnailSet, error: note } });
        this.logger.info({ publicationId: p.id, videoId, thumbnailSet }, 'video uploaded');
      }
    } catch (err) {
      const e = err instanceof PublishError ? err : new PublishError('TRANSIENT', err instanceof Error ? err.message : String(err));
      const wait = e.kind === 'LIMIT' ? LIMIT_WAIT_MS : e.kind === 'QUOTA' ? QUOTA_WAIT_MS : RETRY_WAIT_MS;
      const failed = e.kind === 'AUTH' || e.kind === 'REJECTED' || (e.kind === 'TRANSIENT' && attempts >= MAX_ATTEMPTS);
      const data = { status: failed ? 'FAILED' : 'WAITING', notBefore: failed ? null : new Date(Date.now() + wait), error: e.message.slice(0, 2000) };
      if (film) await db.publication.update({ where: { id: p.id }, data });
      else await db.publication.updateMany({ where: mine, data });
      if (e.kind === 'AUTH') await db.channelConnection.updateMany({ where: { channelId: p.channelId }, data: { status: 'ERROR', lastError: e.message.slice(0, 2000) } });
      this.logger.warn({ publicationId: p.id, kind: e.kind, attempts, err: e.message }, failed ? 'publication failed' : 'publication waits');
      return;
    }
    // An episode's upload deals with its own failures: none of them may ever lead to a second send.
    if (episode) await this.publishEpisode(p, episode, mine);
  }

  /**
   * Gate 2 at the upload (absolute), before anything is sent. A film's publication passes (null) when its render is its
   * own project's. One on an anthology episode's project, or one naming an episode cut, is the owner's decision on
   * exactly one cut, and is refused unless all of this holds: the cut is its episode's, on the episode's frame project
   * and the episode's channel; the cut is APPROVED and its newest Gate 2 decision is APPROVED; the episode is still
   * APPROVED and its frame project not archived; the cut is the episode's newest; exactly one record of Gate 2 says
   * what was approved for this publication, and the publication still says the same (cut, package, title, privacy,
   * time); the cut's master is the file that record names (its asset, and its size and checksum where on record); the
   * record's thumbnail is one of its package's that passed the pays-off check; and no other publication of the cut is
   * uploading, published, or may have left a video on the platform (unless this approval carries the owner's word that
   * the channel holds no copy of that one).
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
    // One upload per cut: no other publication of it is in flight or out, and none may have left a video on the
    // platform that the owner has not confirmed is gone.
    const word = approved.checkedNoCopy?.publications ?? [];
    const confirmed = word.map((x) => x.id);
    const other = await db.publication.findFirst({
      where: { episodeCutId: cut.id, id: { notIn: [p.id, ...confirmed] }, OR: [{ status: { in: ['UPLOADING', 'PUBLISHED'] } }, { externalVideoId: { not: null } }, { status: 'FAILED', error: { contains: MAY_HOLD_A_COPY } }] },
      select: { status: true, externalVideoId: true },
    });
    if (other) {
      throw refuse(
        other.status === 'UPLOADING'
          ? `another publication of cut v${cut.version} is uploading`
          : other.status === 'PUBLISHED'
            ? `another publication of cut v${cut.version} is published`
            : other.externalVideoId
              ? `another publication of cut v${cut.version} holds a video on the platform (${other.externalVideoId})`
              : `an earlier upload of cut v${cut.version} may have left a video on the platform, and this approval does not say that the owner looked`,
      );
    }
    // The owner's word covers a publication as it was when they gave it: one that is in flight or out, or that has
    // gained a video since (its upload ended after they looked), is not cleared by it.
    const cleared = confirmed.length ? await db.publication.findMany({ where: { episodeCutId: cut.id, id: { in: confirmed } }, select: { id: true, status: true, externalVideoId: true } }) : [];
    const live = cleared.find((c) => c.status === 'UPLOADING' || c.status === 'PUBLISHED');
    if (live) throw refuse(`another publication of cut v${cut.version} is ${live.status === 'UPLOADING' ? 'uploading' : 'published'}`);
    const since = cleared.find((c) => c.externalVideoId !== (word.find((x) => x.id === c.id)?.videoId ?? null));
    if (since) {
      throw refuse(
        since.externalVideoId
          ? `an earlier upload of cut v${cut.version} left a video on the platform (${since.externalVideoId}) after the owner had confirmed that the channel held no copy`
          : `an earlier publication of cut v${cut.version} is no longer as it was when the owner confirmed that the channel held no copy`,
      );
    }
    return { cut, approved };
  }

  /**
   * The channel's publishing account as it is connected now: the account the episode was approved for, or nothing is
   * sent (a channel disconnected, or connected to another account, since the approval). Returns how its access token is
   * asked for (when it is used: an upload can outlast a token).
   */
  private async accountToken(p: Pick<Publication, 'channelId'>, approved: ApprovedEpisodePublication, yt: YouTubeClient): Promise<() => Promise<string>> {
    const { db, key } = this.deps;
    const conn = await db.channelConnection.findUnique({ where: { channelId: p.channelId } });
    if (!conn || conn.status !== 'CONNECTED') throw new PublishError('AUTH', 'the channel is not connected to its publishing account any more: connect it on the channel page, then approve the episode again');
    if (conn.externalChannelId !== approved.account.externalChannelId) {
      throw new PublishError('REJECTED', `the channel is now connected to another account ("${conn.externalTitle}") than the one this episode was approved for ("${approved.account.externalTitle}"): approve the episode again to publish it there`);
    }
    return () => yt.accessToken(unseal(key, conn.refreshTokenEnc));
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
   * An episode's upload (§10.6), from its claim to its end. The master is streamed from storage to a temporary file;
   * then, before the first request to the platform, everything is looked at again (sendMaster); then the file goes to
   * the platform in the resumable session's one PUT, never held in memory, with the title, the description, the tags,
   * the privacy and the time as Gate 2 approved them and the rest of the metadata from the channel's profile.
   *
   * Every write is made only while the publication is still this run's claim (UPLOADING, at this attempt). Once the
   * platform has returned a video's id no error leads to another send: the id's write is tried again; if it cannot be
   * written the id is logged and the publication can only end FAILED, with the warning; if the publication was taken
   * from this run meanwhile (failed as interrupted, or withdrawn), the id and what to do are recorded on it and its
   * status is left as it is.
   */
  private async publishEpisode(p: Publication, episode: ApprovedEpisode, mine: UploadClaim): Promise<void> {
    const { db, providers } = this.deps;
    const at = { dir: null as string | null };
    const stopHeartbeat = this.heartbeat(mine, at);
    /** The video the platform returned in this run, until its id is on the publication. */
    let unsaved: string | null = null;
    try {
      // No publishing client on this server (KI-371): a failure for a person to fix, never a wait for the platform.
      if (!this.deps.youtube) throw new PublishError('REJECTED', PUBLISHING_NOT_SET_UP);
      const yt = this.deps.youtube;
      let approved = episode.approved;
      // The account as it is now, before the download: a master is not downloaded for a channel that cannot publish it.
      let token = await this.accountToken(p, approved, yt);
      let videoId = p.externalVideoId;
      if (!videoId) {
        const sent = await this.sendMaster(p, episode, mine, yt, at);
        // The publication was taken from this run before anything was sent: nothing is sent, nothing is written.
        if (!sent) return;
        unsaved = videoId = sent.videoId;
        approved = sent.approved;
        token = sent.token;
        const url = `https://www.youtube.com/watch?v=${videoId}`;
        const saved = await this.persisted(() => db.publication.updateMany({ where: mine, data: { externalVideoId: sent.videoId, url } }));
        unsaved = null;
        if (!saved.count) return await this.strayVideo(p, videoId);
      }
      let thumbnailSet = false;
      let note: string | null = null;
      if (approved.thumbnail) {
        try {
          const thumb = await db.mediaAsset.findUniqueOrThrow({ where: { id: approved.thumbnail.assetId } });
          await yt.setThumbnail(await token(), videoId, await providers.storage.get(thumb.storageKey));
          thumbnailSet = true;
        } catch (err) {
          note = `the thumbnail could not be set (${err instanceof Error ? err.message.slice(0, 300) : String(err)}): a custom thumbnail needs a phone-verified account`;
        }
      }
      const done = await db.publication.updateMany({ where: mine, data: { status: 'PUBLISHED', uploadedAt: new Date(), thumbnailSet, error: note } });
      if (!done.count) return await this.strayVideo(p, videoId);
      this.logger.info({ publicationId: p.id, videoId, thumbnailSet }, 'video uploaded');
    } catch (err) {
      if (unsaved) return await this.unsavedVideo(p, mine, unsaved, err);
      const e = err instanceof PublishError ? err : new PublishError('TRANSIENT', err instanceof Error ? err.message : String(err));
      const wait = e.kind === 'LIMIT' ? LIMIT_WAIT_MS : e.kind === 'QUOTA' ? QUOTA_WAIT_MS : RETRY_WAIT_MS;
      // UNCONFIRMED (the whole video was sent, and no answer named a video): never tried again by itself, a second copy would follow.
      const failed = e.kind === 'AUTH' || e.kind === 'REJECTED' || e.kind === 'UNCONFIRMED' || (e.kind === 'TRANSIENT' && mine.attempts >= MAX_ATTEMPTS);
      const message = e.kind === 'UNCONFIRMED' ? `${e.message}. ${CHECK_FOR_A_COPY}` : e.message;
      const moved = await db.publication.updateMany({ where: mine, data: { status: failed ? 'FAILED' : 'WAITING', notBefore: failed ? null : new Date(Date.now() + wait), error: message.slice(0, 2000) } });
      if (e.kind === 'AUTH') await db.channelConnection.updateMany({ where: { channelId: p.channelId }, data: { status: 'ERROR', lastError: e.message.slice(0, 2000) } });
      this.logger.warn({ publicationId: p.id, kind: e.kind, attempts: mine.attempts, err: e.message, written: moved.count > 0 }, !moved.count ? 'an upload failed after its publication was taken from it: nothing is written' : failed ? 'publication failed' : 'publication waits');
    } finally {
      stopHeartbeat();
    }
  }

  /**
   * The master's way to the platform. It is downloaded to a temporary file first, which can take long; then, before
   * the first request to the platform, everything is looked at again: the publication is still this run's claim (else
   * null: nothing is sent), Gate 2's guard holds as it did at the claim, the file downloaded is the file approved, and
   * the channel's account is the one connected now and the one approved for. Any failure: no request is made. From the
   * first request on the upload cannot be recalled.
   */
  private async sendMaster(p: Publication, { cut }: ApprovedEpisode, mine: UploadClaim, yt: YouTubeClient, at: { dir: string | null }): Promise<{ videoId: string; approved: ApprovedEpisodePublication; token: () => Promise<string> } | null> {
    const { db, providers } = this.deps;
    if (!cut.asset) throw new PublishError('REJECTED', `cut v${cut.version} has no master`);
    const profile = (await channelProfile(db, p.projectId)).profile;
    const channel = { categoryId: profile.publishing.categoryId, language: profile.identity.language, madeForKids: profile.publishing.madeForKids };
    const dir = await mkdtemp(join(tmpdir(), UPLOAD_DIR_PREFIX));
    at.dir = dir;
    try {
      const path = join(dir, 'master.mp4');
      await fileStorage(providers.storage).getToFile(cut.asset.storageKey, path);
      const { size } = await stat(path);
      const now = await db.publication.findUnique({ where: { id: p.id } });
      if (!now || now.status !== mine.status || now.attempts !== mine.attempts) {
        this.logger.warn({ publicationId: p.id, status: now?.status ?? null }, "an episode's publication was taken from its upload before anything was sent: nothing is sent");
        return null;
      }
      const again = await this.approvedEpisode(now);
      if (!again) throw new PublishError('REJECTED', "the publication is no longer an episode's: an episode is uploaded only as its cut approved at Gate 2");
      const approved = again.approved;
      if (again.cut.asset?.storageKey !== cut.asset.storageKey) throw new PublishError('REJECTED', `cut v${cut.version}'s master changed while it was downloaded: nothing is sent`);
      if (approved.master.sizeBytes !== null && size !== approved.master.sizeBytes) throw new PublishError('REJECTED', `the master's stored file (${size} bytes) is not the file Gate 2 approved (${approved.master.sizeBytes} bytes): nothing is sent`);
      if (approved.master.checksumSha256 !== null && (await fileSha256(path)) !== approved.master.checksumSha256) throw new PublishError('REJECTED', "the master's stored file is not the file Gate 2 approved (its checksum differs): nothing is sent");
      const token = await this.accountToken(now, approved, yt);
      // The access token only now: the session is opened with a token just made.
      const videoId = await yt.upload(await token(), { file: { path, size }, title: approved.title, description: approved.description, tags: approved.tags, privacy: approved.privacy, publishAt: approved.publishAt ? new Date(approved.publishAt) : null, ...channel });
      return { videoId, approved, token };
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
    this.logger.error({ publicationId: p.id, episodeCutId: p.episodeCutId, videoId, url, err: why }, 'AN EPISODE WAS UPLOADED AND ITS VIDEO ID COULD NOT BE SAVED: the video is on the platform under this id; the publication is failed and is never uploaded again by itself');
    const error = `The video was uploaded, and its id could not be saved (${why.slice(0, 300)}): the platform holds it as ${videoId} (${url}). Look at it in YouTube Studio: keep that video, or remove it and ${CONFIRM_NO_COPY}`;
    await this.deps.db.publication.updateMany({ where: mine, data: { status: 'FAILED', notBefore: null, externalVideoId: videoId, url, error: error.slice(0, 2000) } }).catch((last: unknown) => {
      this.logger.error({ publicationId: p.id, videoId, url, err: last instanceof Error ? last.message : String(last) }, `THE PUBLICATION OF AN UPLOADED EPISODE COULD NOT BE WRITTEN AT ALL: it stays UPLOADING and is failed as interrupted in ${Math.round(UPLOAD_STALE_MS / 60_000)} minutes; the video is on the platform as ${videoId}`);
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
    this.logger.error({ publicationId: p.id, episodeCutId: p.episodeCutId, videoId, url }, "an episode's upload ended after its publication was taken from it: the video is on the platform under this id");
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
