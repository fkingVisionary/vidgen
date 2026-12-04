import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChannelConfigError, resolveChannelConfig, type ChannelConfig } from '@docengine/channel';
import { EpisodeApproveInput, type VideoPackageView } from '@docengine/core';
import type { Database, EpisodeCut, Publication, VideoPackage } from '@docengine/database';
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
 * approveEpisode: its READY cut with a FINAL judgement and a package, the Gate 2
 * approval written with the publication; its master is streamed from storage
 * to a temporary file and from there to the platform, never held in memory.
 * The loop uploads an episode's publication only with that approval on its cut,
 * and nothing of an episode's projects through the film's approve().
 */

/** Over this an account must be allowed long uploads, or the platform removes the video within the hour. */
const LONG_UPLOAD_MS = 15 * 60_000;
const LIMIT_WAIT_MS = 2 * 3_600_000;
const QUOTA_WAIT_MS = 6 * 3_600_000;
const RETRY_WAIT_MS = 15 * 60_000;
const MAX_ATTEMPTS = 4;
/** A publication that is in flight or done: one per render (a film) or per cut (an episode). */
const OPEN_PUBLICATION = ['SCHEDULED', 'UPLOADING', 'WAITING', 'PUBLISHED'];

/** An episode's cut approved at Gate 2, with its master's storage key. */
type ApprovedCut = EpisodeCut & { asset: { storageKey: string } | null };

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
   * Gate 2 for an anthology episode (ANTHOLOGY_EPISODES §10.6): the owner approves the episode's newest cut for
   * publishing. The cut is READY, with its master and its FINAL judgement, and packaged; the channel is connected (an
   * episode runs over 15 minutes, so the account must be allowed long uploads). The title is the owner's, else the
   * package's chosen or first (every title it offers paid off); the thumbnail is the variant the owner picks by its
   * layout, else the package's default, and never one the pays-off check dropped. In one transaction: the Gate 2
   * approval (FINAL_VIDEO on the frame project, keyed by the cut), the publication (render_id and episode_cut_id: the
   * cut), the cut and the episode APPROVED; then the upload loop runs. A second decision on the cut is a 409. A cut
   * already approved whose every publication failed (a sign-in that lapsed, a refused upload) is published again by
   * approving it again: no second decision is recorded.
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
    const decision = await db.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' } });
    if (decision && decision.decision !== 'APPROVED') throw new ConflictError(`Gate 2 has already decided on cut v${cut.version} (${decision.decision.toLowerCase()})`);
    // Approved already: an approval whose every publication failed (approving again publishes it again), or the owner's
    // decision recorded just before by the Gate 2 service. No second decision is recorded.
    const approved = decision?.decision === 'APPROVED';
    if (cut.status !== 'READY' && !(approved && cut.status === 'APPROVED')) throw new ConflictError(`Cut v${cut.version} is ${cut.status}: only a READY cut goes to Gate 2`);
    if (episode.status !== 'AWAITING_APPROVAL' && !(approved && episode.status === 'APPROVED')) throw new ConflictError(`The episode is ${episode.status}, not awaiting approval`);
    const open = await db.publication.findFirst({ where: { episodeCutId: cut.id, status: { in: OPEN_PUBLICATION } } });
    if (open) throw new ConflictError(`Cut v${cut.version} is already ${open.status === 'PUBLISHED' ? 'published' : 'approved for publishing'}`);
    if (!cut.assetId) throw new ConflictError(`Cut v${cut.version} has no master`);
    const judged = cut.finalJudgementId ?? (await db.judgement.findFirst({ where: { projectId: frame.id, gate: 'EPISODE_FINAL', artifactId: cut.id }, select: { id: true } }))?.id;
    if (!judged) throw new ConflictError(`Cut v${cut.version} has no FINAL judgement yet`);
    const conn = await db.channelConnection.findUnique({ where: { channelId: episode.channelId } });
    if (!conn || conn.status !== 'CONNECTED') throw new ConflictError('The channel is not connected to its publishing account: connect it on the channel page first');
    if ((cut.durationMs ?? cut.asset?.durationMs ?? 0) > LONG_UPLOAD_MS && conn.longUploads !== 'allowed') throw new ConflictError('The episode is over 15 minutes and the account is not allowed long uploads (verify it by phone in YouTube Studio), or the platform removes it');
    const pkg = await db.videoPackage.findFirst({ where: { episodeCutId: cut.id }, orderBy: { createdAt: 'desc' } });
    if (!pkg) throw new ConflictError(`Cut v${cut.version} is not packaged yet`);
    const titles = Array.isArray(pkg.titles) ? pkg.titles.filter((t): t is string => typeof t === 'string') : [];
    const title = input.title ?? pkg.chosenTitle ?? titles[0];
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

    const row = await db.$transaction(async (tx) => {
      // The cut's row is locked while the decision is made: of two approvals at once, the second sees the first's.
      await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${cut.id}::uuid FOR UPDATE`;
      const now = await tx.episodeCut.findUniqueOrThrow({ where: { id: cut.id }, select: { status: true } });
      if (now.status !== cut.status) throw new ConflictError(`Cut v${cut.version} changed while it was approved (now ${now.status})`);
      if (await tx.publication.findFirst({ where: { episodeCutId: cut.id, status: { in: OPEN_PUBLICATION } }, select: { id: true } })) throw new ConflictError(`Cut v${cut.version} is already approved for publishing`);
      const last = await tx.approval.findFirst({ where: { episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      if ((last?.id ?? null) !== (decision?.id ?? null)) throw new ConflictError(`Gate 2 has already decided on cut v${cut.version}`);
      if (!approved) await tx.approval.create({ data: { projectId: frame.id, gate: 'FINAL_VIDEO', decision: 'APPROVED', notes: `Approved for publishing: "${title}"${variant ? `, the ${variant.layout} thumbnail` : ''}, ${privacy}${publishAt ? `, public at ${publishAt.toISOString()}` : ', as soon as it is uploaded'}`, decidedBy: actor, projectStatus: frame.status, episodeCutId: cut.id } });
      if (cut.status === 'READY') await tx.episodeCut.update({ where: { id: cut.id }, data: { status: 'APPROVED' } });
      if (episode.status === 'AWAITING_APPROVAL') {
        const moved = await tx.episode.updateMany({ where: { id: episodeId, status: 'AWAITING_APPROVAL' }, data: { status: 'APPROVED' } });
        if (!moved.count) throw new ConflictError('The episode is no longer awaiting approval');
      }
      if (variant && pkg.chosenThumbnail !== variant.layout) await tx.videoPackage.update({ where: { id: pkg.id }, data: { chosenThumbnail: variant.layout, thumbnailAssetId: variant.assetId, thumbnailText: variant.text } });
      return tx.publication.create({ data: { projectId: frame.id, channelId: episode.channelId, renderId: cut.id, episodeCutId: cut.id, packageId: pkg.id, title, privacy, publishAt, approvedBy: actor, notBefore: new Date() } });
    });
    this.logger.info({ episodeId, cutId: cut.id, publicationId: row.id, publishAt, privacy, decided: !approved }, 'episode approved for publishing');
    void this.tick();
    return toPublicationView(row);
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

  private async upload(p: Publication): Promise<void> {
    const { db, providers, key } = this.deps;
    const claimed = await db.publication.updateMany({ where: { id: p.id, status: p.status }, data: { status: 'UPLOADING', attempts: { increment: 1 } } });
    if (!claimed.count) return;
    const attempts = p.attempts + 1;
    try {
      // Gate 2 is absolute: an episode's publication goes out only as its cut approved at Gate 2 (else nothing is sent).
      const episodeCut = await this.approvedCut(p);
      const yt = this.yt();
      const conn = await db.channelConnection.findUnique({ where: { channelId: p.channelId } });
      if (!conn || conn.status !== 'CONNECTED') throw new PublishError('AUTH', 'the channel is not connected');
      const access = await yt.accessToken(unseal(key, conn.refreshTokenEnc));
      let videoId: string;
      let pkg: VideoPackage | null;
      if (episodeCut) ({ videoId, pkg } = await this.uploadEpisode(p, episodeCut, yt, access));
      else {
        const render = await db.animationRender.findUniqueOrThrow({ where: { id: p.renderId }, include: { asset: true } });
        if (!render.asset) throw new PublishError('REJECTED', 'the render has no video file');
        pkg = p.packageId ? await db.videoPackage.findUnique({ where: { id: p.packageId } }) : null;
        const bytes = await providers.storage.get(render.asset.storageKey);
        const tags = Array.isArray(pkg?.tags) ? (pkg!.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [];
        // The channel's publishing settings, from the guide version the video was made with.
        const profile = (await channelProfile(db, p.projectId)).profile;
        const channel = { categoryId: profile.publishing.categoryId, language: profile.identity.language, madeForKids: profile.publishing.madeForKids };
        videoId = p.externalVideoId ?? (await yt.upload(access, { bytes, title: p.title, description: pkg?.description ?? '', tags, privacy: p.privacy as 'public' | 'unlisted' | 'private', publishAt: p.publishAt, ...channel }));
      }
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

  /**
   * Gate 2 at the upload (absolute): a film's publication passes (null). One on an anthology episode's project, or one
   * naming an episode cut, must be that episode's cut, approved at Gate 2 (approveEpisode: the cut APPROVED and its
   * FINAL_VIDEO approval APPROVED): anything else is refused before anything is sent.
   */
  private async approvedCut(p: Publication): Promise<ApprovedCut | null> {
    const { db } = this.deps;
    const project = await db.project.findUnique({ where: { id: p.projectId }, select: { kind: true } });
    if (!p.episodeCutId && (project?.kind ?? 'FILM') === 'FILM') return null;
    const refuse = (why: string) => new PublishError('REJECTED', `${why}: an episode is uploaded only as its cut approved at Gate 2`);
    if (!p.episodeCutId) throw refuse("this publication is on one of an episode's projects and names no cut");
    const cut = await db.episodeCut.findUnique({ where: { id: p.episodeCutId }, include: { asset: { select: { storageKey: true } }, episode: { select: { frameProjectId: true } } } });
    if (!cut || cut.episode.frameProjectId !== p.projectId || p.renderId !== cut.id) throw refuse("the publication's cut is not a cut of its episode");
    const approval = await db.approval.findFirst({ where: { projectId: p.projectId, episodeCutId: cut.id, gate: 'FINAL_VIDEO' }, orderBy: { createdAt: 'desc' } });
    if (cut.status !== 'APPROVED' || approval?.decision !== 'APPROVED') throw refuse(`cut v${cut.version} has no Gate 2 approval`);
    return cut;
  }

  /**
   * An episode's upload (§10.6): the master streamed from storage to a temporary file, then from the file to the
   * platform in the resumable session's one PUT (never held in memory); the metadata from the channel's profile.
   */
  private async uploadEpisode(p: Publication, cut: ApprovedCut, yt: YouTubeClient, access: string): Promise<{ videoId: string; pkg: VideoPackage | null }> {
    const { db, providers } = this.deps;
    const pkg = p.packageId ? await db.videoPackage.findUnique({ where: { id: p.packageId } }) : null;
    if (p.externalVideoId) return { videoId: p.externalVideoId, pkg };
    if (!cut.asset) throw new PublishError('REJECTED', `cut v${cut.version} has no master`);
    const tags = Array.isArray(pkg?.tags) ? (pkg!.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [];
    const profile = (await channelProfile(db, p.projectId)).profile;
    const channel = { categoryId: profile.publishing.categoryId, language: profile.identity.language, madeForKids: profile.publishing.madeForKids };
    const dir = await mkdtemp(join(tmpdir(), 'episode-upload-'));
    try {
      const path = join(dir, 'master.mp4');
      await fileStorage(providers.storage).getToFile(cut.asset.storageKey, path);
      const { size } = await stat(path);
      const videoId = await yt.upload(access, { file: { path, size }, title: p.title, description: pkg?.description ?? '', tags, privacy: p.privacy as 'public' | 'unlisted' | 'private', publishAt: p.publishAt, ...channel });
      return { videoId, pkg };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
