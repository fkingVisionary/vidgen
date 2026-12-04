import { ChannelConfigError, resolveChannelConfig, type ChannelConfig } from '@docengine/channel';
import type { VideoPackageView } from '@docengine/core';
import type { Database, Publication } from '@docengine/database';
import { ConflictError, NotFoundError, assertChannelAllows, assertProjectOpen, silentLogger, type Logger } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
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
 */

/** Over this an account must be allowed long uploads, or the platform removes the video within the hour. */
const LONG_UPLOAD_MS = 15 * 60_000;
const LIMIT_WAIT_MS = 2 * 3_600_000;
const QUOTA_WAIT_MS = 6 * 3_600_000;
const RETRY_WAIT_MS = 15 * 60_000;
const MAX_ATTEMPTS = 4;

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
}

export function toPublicationView(p: Publication): PublicationView {
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return { id: p.id, projectId: p.projectId, channelId: p.channelId, renderId: p.renderId, status: p.status, privacy: p.privacy, title: p.title, publishAt: iso(p.publishAt), notBefore: iso(p.notBefore), externalVideoId: p.externalVideoId, url: p.url, thumbnailSet: p.thumbnailSet, attempts: p.attempts, error: p.error, approvedBy: p.approvedBy, createdAt: p.createdAt.toISOString(), uploadedAt: iso(p.uploadedAt) };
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
    const open = await db.publication.findFirst({ where: { renderId: render.id, status: { in: ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED'] } } });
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
    // Asked again with the write, under the project's row lock (the lock an archive takes): an archive or a pause that
    // landed while the video was being packaged refuses here, and one that comes after sees this publication.
    const channelId = project.channelId;
    const row = await db.$transaction(async (tx) => {
      await assertProjectOpen(tx, projectId, 'PUBLISH', { lock: true });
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

  async list(filter: { projectId?: string } = {}): Promise<PublicationView[]> {
    const rows = await this.deps.db.publication.findMany({ where: filter.projectId ? { projectId: filter.projectId } : {}, orderBy: { createdAt: 'desc' }, take: 100 });
    return rows.map(toPublicationView);
  }

  // ── The loop ──────────────────────────────────────────────────────────────

  start(): void {
    if (this.timer || !this.deps.youtube) return;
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

  private async upload(p: Publication): Promise<void> {
    const { db, providers, key } = this.deps;
    const claimed = await db.publication.updateMany({ where: { id: p.id, status: p.status }, data: { status: 'UPLOADING', attempts: { increment: 1 } } });
    if (!claimed.count) return;
    const attempts = p.attempts + 1;
    try {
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
    } catch (err) {
      const e = err instanceof PublishError ? err : new PublishError('TRANSIENT', err instanceof Error ? err.message : String(err));
      const wait = e.kind === 'LIMIT' ? LIMIT_WAIT_MS : e.kind === 'QUOTA' ? QUOTA_WAIT_MS : RETRY_WAIT_MS;
      const failed = e.kind === 'AUTH' || e.kind === 'REJECTED' || (e.kind === 'TRANSIENT' && attempts >= MAX_ATTEMPTS);
      await db.publication.update({ where: { id: p.id }, data: { status: failed ? 'FAILED' : 'WAITING', notBefore: failed ? null : new Date(Date.now() + wait), error: e.message.slice(0, 2000) } });
      if (e.kind === 'AUTH') await db.channelConnection.updateMany({ where: { channelId: p.channelId }, data: { status: 'ERROR', lastError: e.message.slice(0, 2000) } });
      this.logger.warn({ publicationId: p.id, kind: e.kind, attempts, err: e.message }, failed ? 'publication failed' : 'publication waits');
    }
  }
}
