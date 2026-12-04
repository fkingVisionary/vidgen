import { mkdtemp, readdir, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelConfigError, resolveChannelConfig, type ChannelConfig } from '@docengine/channel';
import { EpisodeApproveInput, type VideoPackageView } from '@docengine/core';
import type { Database, EpisodeCut, Prisma, Publication, VideoPackage } from '@docengine/database';
import { ConflictError, NotFoundError, silentLogger, type Logger } from '@docengine/pipeline';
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
 * approve(). An upload that was interrupted, or whose answer was lost, is failed
 * for the owner with a warning to look for a copy; it is never sent twice by
 * itself.
 */

/** Over this an account must be allowed long uploads, or the platform removes the video within the hour. */
const LONG_UPLOAD_MS = 15 * 60_000;
const LIMIT_WAIT_MS = 2 * 3_600_000;
const QUOTA_WAIT_MS = 6 * 3_600_000;
const RETRY_WAIT_MS = 15 * 60_000;
const MAX_ATTEMPTS = 4;
/** A publication that is in flight or done: one per render (a film) or per cut (an episode). */
const OPEN_PUBLICATION = ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED'];
/**
 * An episode's upload that has given no sign of life for this long was interrupted (the server stopped or restarted
 * while it ran): its publication is failed for the owner, who approves again; nothing is sent again by itself.
 */
export const UPLOAD_STALE_MS = 30 * 60_000;
/** How often a running episode upload gives its sign of life: its publication's updated_at and its temporary directory's time. */
const UPLOAD_HEARTBEAT_MS = 60_000;
/** An episode upload's temporary directory (the master's local copy) under the system's temporary folder. */
const UPLOAD_DIR_PREFIX = 'episode-upload-';
/** What the owner is told when an episode's video may be on the platform without the system knowing its id. */
export const CHECK_FOR_A_COPY = 'The platform may already hold a copy of this video: look at the channel in YouTube Studio, and remove the copy, before approving the episode again';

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
});
export type ApprovedEpisodePublication = z.infer<typeof ApprovedEpisodePublication>;

/** The record of what Gate 2 approved for an episode's publication (null: none, so nothing is uploaded for it). */
export async function approvedEpisodePublication(db: Database, publication: { id: string; projectId: string }): Promise<ApprovedEpisodePublication | null> {
  const event = await db.projectEvent.findFirst({ where: { projectId: publication.projectId, type: EPISODE_PUBLICATION_APPROVED, data: { path: ['publicationId'], equals: publication.id } }, orderBy: { createdAt: 'desc' }, select: { data: true } });
  const parsed = ApprovedEpisodePublication.safeParse(event?.data);
  return parsed.success ? parsed.data : null;
}

/** An episode's cut approved at Gate 2, with its master's storage key, and what was approved for the publication. */
interface ApprovedEpisode {
  cut: EpisodeCut & { asset: { storageKey: string } | null };
  approved: ApprovedEpisodePublication;
}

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
    if (!this.deps.youtube) throw new ConflictError('Publishing is not set up on this server: set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET (a Google Cloud OAuth client with the YouTube Data API enabled)');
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
    const channel = await this.channel(channelRef);
    return this.yt().consentUrl(redirectUri, signState(this.deps.key, { channelId: channel.id, redirectUri, at: Date.now() }));
  }

  /** The sign-in came back: the account it picked is this channel's from now on. Returns the channel's slug. */
  async completeConnect(code: string, state: string, actor: string): Promise<string> {
    const { db, key } = this.deps;
    const s = readState(key, state);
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
    const open = await db.publication.findFirst({ where: { renderId: render.id, status: { in: OPEN_PUBLICATION } } });
    if (open) throw new ConflictError(`This render is already ${open.status === 'PUBLISHED' ? 'published' : 'approved for publishing'}`);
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
    const row = await db.publication.create({ data: { projectId, channelId: project.channelId, renderId: render.id, packageId: pkg.id, title, privacy, publishAt, approvedBy: actor, notBefore: new Date() } });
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
   * saw (input.cutId), which must be the episode's newest. The cut is READY, with its master and its FINAL judgement,
   * and packaged; the channel is connected (an episode runs over 15 minutes, so the account must be allowed long
   * uploads). The title is the owner's, else the package's chosen or first (every title it offers paid off); the
   * thumbnail is the variant the owner picks by its layout, else the package's default, and never one the pays-off
   * check dropped. Without a publish time the episode uploads now and is as its privacy says once the upload ends.
   *
   * In one transaction: the Gate 2 approval (FINAL_VIDEO on the frame project, keyed by the cut), the publication
   * (render_id and episode_cut_id: the cut), the record of what was approved for it (the upload sends exactly that),
   * the cut and the episode APPROVED; then the upload loop runs. A second decision on the cut is a 409. A cut already
   * approved whose every publication failed (a sign-in that lapsed, a refused or interrupted upload) is published
   * again by approving it again: no second decision is recorded.
   */
  async approveEpisode(episodeId: string, raw: EpisodeApproveInput, actor: string): Promise<PublicationView> {
    const input = EpisodeApproveInput.parse(raw);
    const { db } = this.deps;
    const episode = await db.episode.findUnique({ where: { id: episodeId }, include: { frame: true } });
    if (!episode) throw new NotFoundError('Episode', episodeId);
    const frame = episode.frame;
    if (frame.kind !== 'EPISODE_FRAME') throw new ConflictError("The episode's frame project is not a frame project");
    const cut = await db.episodeCut.findFirst({ where: { episodeId }, orderBy: { version: 'desc' }, include: { asset: { select: { durationMs: true } } } });
    if (!cut) throw new ConflictError('The episode has no cut to approve');
    // The approval is of the cut the owner saw: a newer cut made meanwhile is never approved unseen.
    if (input.cutId !== cut.id) {
      const seen = await db.episodeCut.findFirst({ where: { id: input.cutId, episodeId }, select: { version: true } });
      throw new ConflictError(seen ? `Cut v${seen.version} is no longer the episode's newest (v${cut.version} is): look at cut v${cut.version} and decide on that` : `The approval names a cut that is not this episode's: its newest is cut v${cut.version}`);
    }
    const decision = await db.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' } });
    if (decision && decision.decision !== 'APPROVED') throw new ConflictError(`Gate 2 has already decided on cut v${cut.version} (${decision.decision.toLowerCase()})`);
    // Approved already: an approval whose every publication failed (approving again publishes it again), or the owner's
    // decision recorded just before by the Gate 2 service. No second decision is recorded.
    const approved = decision?.decision === 'APPROVED';
    if (cut.status !== 'READY' && !(approved && cut.status === 'APPROVED')) throw new ConflictError(`Cut v${cut.version} is ${cut.status}: only a READY cut goes to Gate 2`);
    if (episode.status !== 'AWAITING_APPROVAL' && !(approved && episode.status === 'APPROVED')) throw new ConflictError(`The episode is ${episode.status}, not awaiting approval`);
    // An upload of this cut that was interrupted no longer blocks the owner.
    await this.releaseInterrupted({ episodeCutId: cut.id });
    const open = await db.publication.findFirst({ where: this.standing(cut.id) });
    if (open) throw new ConflictError(this.standingMessage(cut.version, open));
    if (!cut.assetId) throw new ConflictError(`Cut v${cut.version} has no master`);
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
    const words = `Approved for publishing: "${title}"${variant ? `, the ${variant.layout} thumbnail` : ''}, ${privacy}, ${when}`;

    const row = await db.$transaction(async (tx) => {
      // The cut's row is locked while the decision is made: of two approvals at once, the second sees the first's.
      await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${cut.id}::uuid FOR UPDATE`;
      const now = await tx.episodeCut.findUniqueOrThrow({ where: { id: cut.id }, select: { status: true } });
      if (now.status !== cut.status) throw new ConflictError(`Cut v${cut.version} changed while it was approved (now ${now.status})`);
      if (await tx.episodeCut.findFirst({ where: { episodeId, version: { gt: cut.version } }, select: { id: true } })) throw new ConflictError(`Cut v${cut.version} is no longer the episode's newest`);
      const standing = await tx.publication.findFirst({ where: this.standing(cut.id) });
      if (standing) throw new ConflictError(this.standingMessage(cut.version, standing));
      const last = await tx.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      if ((last?.id ?? null) !== (decision?.id ?? null)) throw new ConflictError(`Gate 2 has already decided on cut v${cut.version}`);
      if (!approved) await tx.approval.create({ data: { projectId: frame.id, gate: 'FINAL_VIDEO', decision: 'APPROVED', notes: words, decidedBy: actor, projectStatus: frame.status, episodeCutId: cut.id } });
      if (cut.status === 'READY') await tx.episodeCut.update({ where: { id: cut.id }, data: { status: 'APPROVED' } });
      if (episode.status === 'AWAITING_APPROVAL') {
        const moved = await tx.episode.updateMany({ where: { id: episodeId, status: 'AWAITING_APPROVAL' }, data: { status: 'APPROVED' } });
        if (!moved.count) throw new ConflictError('The episode is no longer awaiting approval');
      }
      if (variant && pkg.chosenThumbnail !== variant.layout) await tx.videoPackage.update({ where: { id: pkg.id }, data: { chosenThumbnail: variant.layout, thumbnailAssetId: variant.assetId, thumbnailText: variant.text } });
      const publication = await tx.publication.create({ data: { projectId: frame.id, channelId: episode.channelId, renderId: cut.id, episodeCutId: cut.id, packageId: pkg.id, title, privacy, publishAt, approvedBy: actor, notBefore: new Date() } });
      // Exactly what was approved, as the package is now: the upload sends this, whatever the package becomes later.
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
      };
      await tx.projectEvent.create({ data: { projectId: frame.id, type: EPISODE_PUBLICATION_APPROVED, message: `Cut v${cut.version}: ${words}`.slice(0, 2000), data: record as unknown as Prisma.InputJsonValue } });
      return publication;
    });
    this.logger.info({ episodeId, cutId: cut.id, publicationId: row.id, publishAt, privacy, decided: !approved }, 'episode approved for publishing');
    void this.tick();
    return toPublicationView(row);
  }

  /** The publications of a cut that stand in the way of another: one in flight or done, or one whose video the platform holds. */
  private standing(cutId: string): Prisma.PublicationWhereInput {
    return { episodeCutId: cutId, OR: [{ status: { in: OPEN_PUBLICATION } }, { externalVideoId: { not: null } }] };
  }

  private standingMessage(version: number, p: Publication): string {
    if (p.status === 'PUBLISHED') return `Cut v${version} is already published`;
    if (OPEN_PUBLICATION.includes(p.status)) return `Cut v${version} is already approved for publishing`;
    return `Cut v${version} is already on the platform (video ${p.externalVideoId}), though its publication failed (${(p.error ?? 'no reason on record').slice(0, 300)}): look at it in YouTube Studio; it is never uploaded a second time`;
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
          const due = await this.deps.db.publication.findFirst({ where: { status: { in: ['SCHEDULED', 'WAITING'] }, OR: [{ notBefore: null }, { notBefore: { lte: new Date() } }] }, orderBy: { createdAt: 'asc' } });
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
   * video id on record the platform may or may not hold the video: the publication is FAILED, saying so, and the owner
   * approves again after looking (no second decision is recorded). With the video's id on record nothing is in doubt:
   * the loop finishes it (its thumbnail), sending no video again. A film's publication is left as it always was.
   */
  private async releaseInterrupted(where: { episodeCutId?: string } = {}, now = Date.now()): Promise<void> {
    const { db } = this.deps;
    const stale = await db.publication.findMany({ where: { status: 'UPLOADING', episodeCutId: where.episodeCutId ?? { not: null }, updatedAt: { lt: new Date(now - UPLOAD_STALE_MS) } }, select: { id: true, updatedAt: true, externalVideoId: true } });
    for (const p of stale) {
      const data = p.externalVideoId
        ? { status: 'WAITING', notBefore: new Date(now), error: 'The upload was interrupted after the platform stored the video: it is finished without sending the video again' }
        : { status: 'FAILED', notBefore: null, error: `The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over ${Math.round(UPLOAD_STALE_MS / 60_000)} minutes. ${CHECK_FOR_A_COPY}` };
      // Only as it was read: an upload that gave a sign of life meanwhile is left alone.
      const moved = await db.publication.updateMany({ where: { id: p.id, status: 'UPLOADING', updatedAt: p.updatedAt }, data });
      if (moved.count) this.logger.warn({ publicationId: p.id, videoId: p.externalVideoId }, p.externalVideoId ? 'an interrupted upload is finished' : 'an interrupted upload is failed for the owner');
    }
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

  /** A running episode upload's sign of life, until the returned function is called: its publication's updated_at and its temporary directory's time. */
  private heartbeat(publicationId: string, at: { dir: string | null }): () => void {
    const timer = setInterval(() => {
      const now = new Date();
      void this.deps.db.publication.updateMany({ where: { id: publicationId, status: 'UPLOADING' }, data: { updatedAt: now } }).catch(() => undefined);
      if (at.dir) void utimes(at.dir, now, now).catch(() => undefined);
    }, this.deps.uploadHeartbeatMs ?? UPLOAD_HEARTBEAT_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  private async upload(p: Publication): Promise<void> {
    const { db, providers, key } = this.deps;
    const claimed = await db.publication.updateMany({ where: { id: p.id, status: p.status }, data: { status: 'UPLOADING', attempts: { increment: 1 } } });
    if (!claimed.count) return;
    const attempts = p.attempts + 1;
    let stopHeartbeat: (() => void) | null = null;
    try {
      // Gate 2 is absolute: an episode's publication goes out only as the owner approved it at Gate 2 (else nothing is sent).
      const episode = await this.approvedEpisode(p);
      const yt = this.yt();
      const conn = await db.channelConnection.findUnique({ where: { channelId: p.channelId } });
      if (!conn || conn.status !== 'CONNECTED') throw new PublishError('AUTH', 'the channel is not connected');
      const token = () => yt.accessToken(unseal(key, conn.refreshTokenEnc));
      // A film's access token is fetched first, as always. An episode's is fetched when it is used: after the master's
      // download for the upload, and again for the thumbnail (an upload can outlast a token).
      let access: string | null = null;
      let videoId: string;
      let thumbnailAssetId: string | null;
      if (episode) {
        const at = { dir: null as string | null };
        stopHeartbeat = this.heartbeat(p.id, at);
        videoId = await this.uploadEpisode(p, episode, yt, token, at);
        thumbnailAssetId = episode.approved.thumbnail?.assetId ?? null;
      } else {
        access = await token();
        const render = await db.animationRender.findUniqueOrThrow({ where: { id: p.renderId }, include: { asset: true } });
        if (!render.asset) throw new PublishError('REJECTED', 'the render has no video file');
        const pkg = p.packageId ? await db.videoPackage.findUnique({ where: { id: p.packageId } }) : null;
        const bytes = await providers.storage.get(render.asset.storageKey);
        const tags = Array.isArray(pkg?.tags) ? (pkg!.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [];
        // The channel's publishing settings, from the guide version the video was made with.
        const profile = (await channelProfile(db, p.projectId)).profile;
        const channel = { categoryId: profile.publishing.categoryId, language: profile.identity.language, madeForKids: profile.publishing.madeForKids };
        videoId = p.externalVideoId ?? (await yt.upload(access, { bytes, title: p.title, description: pkg?.description ?? '', tags, privacy: p.privacy as 'public' | 'unlisted' | 'private', publishAt: p.publishAt, ...channel }));
        thumbnailAssetId = pkg?.thumbnailAssetId ?? null;
      }
      await db.publication.update({ where: { id: p.id }, data: { externalVideoId: videoId, url: `https://www.youtube.com/watch?v=${videoId}` } });
      let thumbnailSet = false;
      let note: string | null = null;
      if (thumbnailAssetId) {
        try {
          const thumb = await db.mediaAsset.findUniqueOrThrow({ where: { id: thumbnailAssetId } });
          await yt.setThumbnail(access ?? (await token()), videoId, await providers.storage.get(thumb.storageKey));
          thumbnailSet = true;
        } catch (err) {
          note = `the thumbnail could not be set (${err instanceof Error ? err.message.slice(0, 300) : String(err)}): a custom thumbnail needs a phone-verified account`;
        }
      }
      await db.publication.update({ where: { id: p.id }, data: { status: 'PUBLISHED', uploadedAt: new Date(), thumbnailSet, error: note } });
      this.logger.info({ publicationId: p.id, videoId, thumbnailSet }, 'video uploaded');
    } catch (err) {
      const e = err instanceof PublishError ? err : new PublishError('TRANSIENT', err instanceof Error ? err.message : String(err));
      const wait = e.kind === 'LIMIT' ? LIMIT_WAIT_MS : e.kind === 'QUOTA' ? QUOTA_WAIT_MS : RETRY_WAIT_MS;
      // UNCONFIRMED (the whole video was sent, the answer lost): never tried again by itself, a second copy would follow.
      const failed = e.kind === 'AUTH' || e.kind === 'REJECTED' || e.kind === 'UNCONFIRMED' || (e.kind === 'TRANSIENT' && attempts >= MAX_ATTEMPTS);
      const message = e.kind === 'UNCONFIRMED' ? `${e.message}. ${CHECK_FOR_A_COPY}` : e.message;
      await db.publication.update({ where: { id: p.id }, data: { status: failed ? 'FAILED' : 'WAITING', notBefore: failed ? null : new Date(Date.now() + wait), error: message.slice(0, 2000) } });
      if (e.kind === 'AUTH') await db.channelConnection.updateMany({ where: { channelId: p.channelId }, data: { status: 'ERROR', lastError: e.message.slice(0, 2000) } });
      this.logger.warn({ publicationId: p.id, kind: e.kind, attempts, err: e.message }, failed ? 'publication failed' : 'publication waits');
    } finally {
      stopHeartbeat?.();
    }
  }

  /**
   * Gate 2 at the upload (absolute), before anything is sent. A film's publication passes (null) when its render is its
   * own project's. One on an anthology episode's project, or one naming an episode cut, is the owner's decision on
   * exactly one cut, and is refused unless all of this holds: the cut is its episode's, on the episode's frame project
   * and the episode's channel; the cut is APPROVED and its newest Gate 2 decision is APPROVED; the episode is still
   * APPROVED and its frame project not archived; the cut is the episode's newest; Gate 2's record of what was approved
   * for this publication exists and the publication still says the same (cut, package, title, privacy, time); and no
   * other publication of the cut is uploading, published or holds a video on the platform.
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
      include: { asset: { select: { storageKey: true } }, episode: { select: { status: true, channelId: true, frameProjectId: true, frame: { select: { archivedAt: true } } } } },
    });
    if (!cut || cut.episode.frameProjectId !== p.projectId || p.renderId !== cut.id) throw refuse("the publication's cut is not a cut of its episode");
    if (p.channelId !== cut.episode.channelId) throw refuse("the publication names another channel than the episode's");
    const approval = await db.approval.findFirst({ where: { projectId: p.projectId, episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' } });
    if (cut.status !== 'APPROVED' || approval?.decision !== 'APPROVED') throw refuse(`cut v${cut.version} has no Gate 2 approval`);
    if (cut.episode.status !== 'APPROVED') throw refuse(`the episode is ${cut.episode.status}, no longer approved for publishing`);
    if (cut.episode.frame.archivedAt) throw refuse("the episode's frame project is archived");
    const newer = await db.episodeCut.findFirst({ where: { episodeId: cut.episodeId, version: { gt: cut.version } }, orderBy: { version: 'desc' }, select: { version: true } });
    if (newer) throw refuse(`cut v${cut.version} is no longer the episode's newest (v${newer.version} is)`);
    const approved = await approvedEpisodePublication(db, p);
    if (!approved) throw refuse('Gate 2 has no record of what was approved for this publication');
    const same = approved.episodeCutId === cut.id && approved.packageId === p.packageId && approved.title === p.title && approved.privacy === p.privacy && (approved.publishAt ? new Date(approved.publishAt).getTime() : null) === (p.publishAt?.getTime() ?? null);
    if (!same) throw refuse('the publication no longer says what Gate 2 approved for it (its cut, package, title, privacy or time changed)');
    const other = await db.publication.findFirst({ where: { episodeCutId: cut.id, id: { not: p.id }, OR: [{ status: { in: ['UPLOADING', 'PUBLISHED'] } }, { externalVideoId: { not: null } }] }, select: { status: true, externalVideoId: true } });
    if (other) throw refuse(`another publication of cut v${cut.version} ${other.status === 'UPLOADING' ? 'is uploading' : other.status === 'PUBLISHED' ? 'is published' : `holds a video on the platform (${other.externalVideoId})`}`);
    return { cut, approved };
  }

  /**
   * An episode's upload (§10.6): the master streamed from storage to a temporary file, then from the file to the
   * platform in the resumable session's one PUT (never held in memory); the title, the description, the tags, the
   * privacy and the time as Gate 2 approved them; the rest of the metadata from the channel's profile.
   */
  private async uploadEpisode(p: Publication, { cut, approved }: ApprovedEpisode, yt: YouTubeClient, token: () => Promise<string>, at: { dir: string | null }): Promise<string> {
    const { db, providers } = this.deps;
    if (p.externalVideoId) return p.externalVideoId;
    if (!cut.asset) throw new PublishError('REJECTED', `cut v${cut.version} has no master`);
    const profile = (await channelProfile(db, p.projectId)).profile;
    const channel = { categoryId: profile.publishing.categoryId, language: profile.identity.language, madeForKids: profile.publishing.madeForKids };
    const dir = await mkdtemp(join(tmpdir(), UPLOAD_DIR_PREFIX));
    at.dir = dir;
    try {
      const path = join(dir, 'master.mp4');
      await fileStorage(providers.storage).getToFile(cut.asset.storageKey, path);
      const { size } = await stat(path);
      // The access token only now: the download can take long, and the session is opened with a token just made.
      return await yt.upload(await token(), { file: { path, size }, title: approved.title, description: approved.description, tags: approved.tags, privacy: approved.privacy, publishAt: approved.publishAt ? new Date(approved.publishAt) : null, ...channel });
    } finally {
      at.dir = null;
      // A copy that cannot be removed never fails an upload that went through (its video id would be lost); the sweep at start removes it.
      await rm(dir, { recursive: true, force: true }).catch((err: unknown) => this.logger.warn({ dir, err: err instanceof Error ? err.message : String(err) }, "the upload's temporary copy could not be removed"));
    }
  }
}
