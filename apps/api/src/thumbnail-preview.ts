import { randomUUID } from 'node:crypto';
import { SAMPLE_BLOCKING_JOBS, SAMPLE_FIXTURES, findChannel, getEffectiveGuide, libraryCaller, sampleFixtureOf } from '@docengine/animation';
import { brandRole, costumeLibrary, type CostumeEntry } from '@docengine/channel';
import { COSTUME_KEY, THUMBNAIL_LAYOUT_WORDS, roundUsd } from '@docengine/core';
import type { Channel, Database, Prisma, Project, Tx } from '@docengine/database';
import { COSTUME_NAMES, SCENE_PAINT_CAP_USD, isCostume, composeBannerScene, composeBigReaction, paintScene, readBrandSvg, scenePriceUsd, type PaintedScene } from '@docengine/judge';
import { ConflictError, DomainError, type ProjectService } from '@docengine/pipeline';
import { buildAssetKey, type ProviderSet } from '@docengine/providers';
import { z } from 'zod';

/**
 * The thumbnail preview on a channel's Sample page (THUMB-1, SW-035): the two styles of SW-035, banner-scene and
 * big-reaction, drawn for the sample's story or a topic the owner types, before any episode exists. One painting
 * through the channel's image model (the episode Packager's own paint, task studio.package.scene), capped at
 * SCENE_PAINT_CAP_USD (US$0.30), recorded in the ledger on the channel's sample project as the title intro preview's
 * spend is; a painting that fails, is refused, or cannot be priced within the cap is a fallback (the brand's dark
 * ground), said on the page, and both styles are still drawn. The words are the owner's (or the subject's first words):
 * this preview never writes or checks words (the Packager does, for an episode).
 *
 * Drawn while the request waits (a few seconds; one at a time in this process). Refused with 409 in plain words while
 * a sample, a title preview or any render runs (they share the sample's lock), on a paused or archived channel, where
 * a real painting would be kept in memory, and where the painting is priced above the cap.
 */

type Db = Database | Tx;

const SAMPLE_LOCK = 'docengine:channel-sample';
const MAX_SUBJECT = 120;
const MAX_TOPICS = 10;

/** A costume's name for the page: a hand-made piece's own, a designed one's as it was asked for. */
const costumeName = (e: CostumeEntry): string => (isCostume(e.key) ? COSTUME_NAMES[e.key] : e.name ? `${e.name[0]!.toUpperCase()}${e.name.slice(1)} (designed)` : e.key);

export const StartThumbnailPreviewBody = z.strictObject({
  /** The subject (empty: the sample's story). */
  topic: z.string().trim().max(MAX_SUBJECT, `A topic is at most ${MAX_SUBJECT} characters`).optional(),
  /** banner-scene's words (two to four; empty: the subject's first words). */
  words: z.string().trim().max(60).optional(),
  /** big-reaction's words (one or two; empty: the longest of the banner's words). */
  bigWords: z.string().trim().max(40).optional(),
  /** A costume of the channel's library: hand-made, or designed for an episode or kept from the Costume preview (COSTUME-2). */
  costume: z.string().trim().max(60).regex(COSTUME_KEY, 'Not a costume of the library').nullable().optional(),
  maxCostUsd: z.number().positive().optional(),
});

export type ThumbnailPreviewRefusal = 'BLOCKED' | 'PREVIEW_RUNNING' | 'SAMPLE_RUNNING' | 'OVER_CAP';

export interface ThumbnailPreviewImage {
  layout: 'banner-scene' | 'big-reaction';
  name: string;
  text: string;
  url: string;
}

export interface ThumbnailPreviewRunView {
  id: string;
  subject: string;
  requestedBy: string;
  createdAt: string;
  costume: string | null;
  scene: { source: 'painted' | 'fallback'; mock: boolean; costUsd: number | null; note: string | null };
  spentUsd: number;
  maxCostUsd: number;
  thumbnails: ThumbnailPreviewImage[];
}

export interface ThumbnailPreviewView {
  channel: { id: string; slug: string; name: string };
  capUsd: number;
  /** The painting's price before it is bought (null: none known; 0 with the mock image provider). */
  estimateUsd: number | null;
  /** The sample's story: the subject when none is typed. */
  story: string;
  topics: string[];
  /** The channel's library, never a removed piece: the hand-made ones, then the designed ones (COSTUME-2). */
  costumes: { key: string; name: string }[];
  refused: string | null;
  refusedCode: ThumbnailPreviewRefusal | null;
  mock: { image: boolean; storage: boolean };
  preview: ThumbnailPreviewRunView | null;
}

export interface ThumbnailPreviewServiceDeps {
  db: Database;
  projects: ProjectService;
  providers: ProviderSet;
}

export const STYLE_NAMES = { 'banner-scene': 'Banner over the scene', 'big-reaction': 'Big reaction' } as const;

const wordsOf = (s: string) => s.replace(/\([^)]*\)/g, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’!?-]*/gu) ?? [];

/** The words each style draws: the owner's, else the subject's first two to four, and the longest of them for the big reaction. */
export function previewWords(subject: string, words?: string, bigWords?: string): { banner: string; big: string } {
  const own = (text: string | undefined, layout: 'banner-scene' | 'big-reaction') => {
    if (!text) return null;
    const n = wordsOf(text).length;
    const { min, max } = THUMBNAIL_LAYOUT_WORDS[layout]!;
    if (n < min || n > max) throw new DomainError(`The ${STYLE_NAMES[layout].toLowerCase()} takes ${min === max ? min : `${min} to ${max}`} words (it has ${n})`, 400, 'BAD_WORDS');
    return text;
  };
  const subjectWords = wordsOf(subject);
  const banner = own(words, 'banner-scene') ?? (subjectWords.length >= 2 ? subjectWords.slice(0, 4).join(' ') : [...subjectWords, 'Say what?'].join(' '));
  const longest = [...wordsOf(banner)].sort((a, b) => b.length - a.length)[0] ?? banner;
  return { banner, big: own(bigWords, 'big-reaction') ?? longest };
}

export class ThumbnailPreviewService {
  /** One preview at a time in this process (the painting and the drawing run while the request waits). */
  private running = false;

  constructor(private readonly deps: ThumbnailPreviewServiceDeps) {}

  private sampleProject(db: Db, channelId: string): Promise<Project | null> {
    return db.project.findFirst({ where: { channelId, metadata: { path: ['sample', 'channelId'], equals: channelId } }, orderBy: { createdAt: 'asc' } });
  }

  private async busy(db: Db): Promise<{ code: ThumbnailPreviewRefusal; message: string } | null> {
    if (this.running) return { code: 'PREVIEW_RUNNING', message: 'A thumbnail preview is already being drawn. Wait for it to finish: one at a time.' };
    const job = await db.job.findFirst({ where: { type: { in: [...SAMPLE_BLOCKING_JOBS] }, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } });
    return job ? { code: 'SAMPLE_RUNNING', message: 'A sample, a title preview or a video is being made right now. The thumbnail preview waits until it is done: try again in a moment.' } : null;
  }

  private blocker(channel: Channel): string | null {
    const { providers } = this.deps;
    if (channel.status === 'PAUSED') return `${channel.name} is paused: nothing is made for it, a preview included. Resume the channel first.`;
    if (channel.status === 'ARCHIVED') return `${channel.name} is archived: nothing is made for it.`;
    if (!providers.image.info.mock && providers.storage.info.mock) return 'A preview with a real painting needs durable storage, and this server keeps files in memory (they would be lost, and paid for, on a restart).';
    return null;
  }

  private price(model: string | null, capUsd: number): { estimateUsd: number | null; over: string | null } {
    const { image } = this.deps.providers;
    const estimateUsd = scenePriceUsd(image, model);
    if (estimateUsd === null && !image.info.mock) return { estimateUsd, over: 'The painting cannot be priced on the channel\'s image model: a preview whose spend cannot be bounded is not started.' };
    if (estimateUsd !== null && estimateUsd > capUsd) return { estimateUsd, over: `The painting is expected to cost about $${estimateUsd.toFixed(2)}, more than its $${capUsd.toFixed(2)} limit.` };
    return { estimateUsd, over: null };
  }

  private async topics(channelId: string): Promise<string[]> {
    const row = await this.deps.db.channelTopicIdeas.findUnique({ where: { channelId }, select: { topics: true } });
    // A channel with an era policy stores each topic with its era (ERA-1): the topic is what is read here.
    const topics = z.array(z.union([z.string(), z.object({ topic: z.string() }).transform((t) => t.topic)])).safeParse(row?.topics).data ?? [];
    return topics.filter((t) => t.trim() && t.length <= MAX_SUBJECT).slice(0, MAX_TOPICS);
  }

  /** The page's reading: the cap, the painting's price, the sample's story and the topic ideas, why a tap would be refused, the latest preview. */
  async view(channelRef: string): Promise<ThumbnailPreviewView> {
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const guide = await getEffectiveGuide(db, channel.id);
    const project = await this.sampleProject(db, channel.id);
    const { estimateUsd, over } = this.price(guide.content.profile.production.imageModel, SCENE_PAINT_CAP_USD);
    const busy = await this.busy(db);
    const blocked = this.blocker(channel);
    const refusal = blocked ? { code: 'BLOCKED' as const, message: blocked } : busy ? busy : over ? { code: 'OVER_CAP' as const, message: over } : null;
    return {
      channel: { id: channel.id, slug: channel.slug, name: channel.name },
      capUsd: SCENE_PAINT_CAP_USD,
      estimateUsd,
      story: SAMPLE_FIXTURES[sampleFixtureOf(guide)].title.text,
      topics: await this.topics(channel.id),
      costumes: (await costumeLibrary(db, channel.id)).filter((e) => e.status !== 'removed').map((e) => ({ key: e.key, name: costumeName(e) })),
      refused: refusal?.message ?? null,
      refusedCode: refusal?.code ?? null,
      mock: { image: providers.image.info.mock, storage: providers.storage.info.mock },
      preview: project ? await this.latest(project.id) : null,
    };
  }

  /** Paint once and draw both styles (while the request waits); the view with the new preview. */
  async start(channelRef: string, raw: unknown, actor: string): Promise<ThumbnailPreviewView> {
    const parsed = StartThumbnailPreviewBody.safeParse(raw ?? {});
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message ?? 'The request cannot be read', 400, 'BAD_REQUEST');
    const body = parsed.data;
    const capUsd = body.maxCostUsd ?? SCENE_PAINT_CAP_USD;
    if (capUsd > SCENE_PAINT_CAP_USD) throw new DomainError(`A thumbnail preview may spend at most $${SCENE_PAINT_CAP_USD.toFixed(2)}.`, 400, 'CAP_ABOVE_LIMIT');
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const blocked = this.blocker(channel);
    if (blocked) throw new ConflictError(blocked);
    const guide = await getEffectiveGuide(db, channel.id);
    const profile = guide.content.profile;
    const story = SAMPLE_FIXTURES[sampleFixtureOf(guide)];
    const subject = body.topic || `${story.title.text} (${story.period})`;
    const words = previewWords(body.topic || story.title.text, body.words, body.bigWords);
    const model = profile.production.imageModel;
    const { over } = this.price(model, capUsd);
    if (over) throw new DomainError(over, 409, 'OVER_CAP');

    // The presenter's art first: without it nothing is painted.
    const art = async (role: string, what: string, awaitingOk = false) => {
      const r = await readBrandSvg(db, providers.storage, channel.id, role, what, awaitingOk);
      if ('reason' in r) throw new ConflictError(`The thumbnail preview needs the presenter's art: ${r.reason}`);
      return r.svg;
    };
    const pose = await art(brandRole.mascotPose('shocked'), 'shocked pose');
    const face = await art(brandRole.mascotHead('shocked'), 'shocked head');
    let costume: string | null = null;
    if (body.costume) {
      const entry = (await costumeLibrary(db, channel.id)).find((e) => e.key === body.costume);
      if (!entry) throw new DomainError(`The library has no costume "${body.costume}"`, 404, 'NOT_FOUND');
      if (entry.status === 'removed') throw new ConflictError(`The owner removed the costume "${entry.key}": it is never drawn again`);
      costume = await art(brandRole.costume(entry.key), `${costumeName(entry)} costume`, true);
    }

    let project: Project;
    try {
      project = await db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${SAMPLE_LOCK}, 0))`;
          const busy = await this.busy(tx);
          if (busy) throw new DomainError(busy.message, 409, busy.code);
          const made = await this.ensureProject(tx, channel, actor);
          this.running = true;
          return made;
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      this.running = false;
      throw err;
    }
    try {
      const previewId = randomUUID();
      const scene: PaintedScene = await paintScene(libraryCaller(db, providers, { projectId: project.id }), providers.image, { theme: subject, story: { title: subject, moments: [] }, model, seedKey: previewId, capUsd });
      const fontFamily = profile.thumbnail.fontFamily;
      const drawn = [
        { layout: 'banner-scene' as const, text: words.banner, t: await composeBannerScene({ scene: scene.png, presenter: { pose, face }, text: words.banner, seed: `${previewId}:banner-scene`, fontFamily, background: '#1A1A22' }) },
        { layout: 'big-reaction' as const, text: words.big, t: await composeBigReaction({ scene: scene.png, presenter: { pose, face, costume }, text: words.big, seed: `${previewId}:big-reaction`, fontFamily, background: '#1A1A22' }) },
      ];
      const record = { source: scene.source, mock: scene.mock, costUsd: scene.costUsd, providerCallId: scene.providerCallId, note: scene.note, capUsd };
      for (const d of drawn) {
        const assetId = randomUUID();
        const storageKey = buildAssetKey({ projectId: project.id, kind: 'IMAGE', assetId, ext: 'png' });
        await providers.storage.put(storageKey, d.t.png, { contentType: 'image/png' });
        await db.mediaAsset.create({
          data: {
            id: assetId,
            projectId: project.id,
            kind: 'IMAGE',
            storageKey,
            mimeType: 'image/png',
            sizeBytes: BigInt(d.t.png.byteLength),
            width: 1280,
            height: 720,
            provider: 'packager',
            isMock: providers.storage.info.mock || scene.mock,
            metadata: { role: 'thumbnail-preview', thumbnailPreview: { previewId, layout: d.layout, text: d.text, subject, costume: body.costume ?? null, requestedBy: actor, scene: record } } as unknown as Prisma.InputJsonValue,
          },
        });
      }
    } finally {
      this.running = false;
    }
    return this.view(channel.id);
  }

  /** The channel's sample project (the sample service's; made here as it makes it when there is none yet). */
  private async ensureProject(tx: Tx, channel: Channel, actor: string): Promise<Project> {
    const found = await this.sampleProject(tx, channel.id);
    if (found) return found;
    const made = await this.deps.projects.createProject(
      { title: `${channel.name}: thumbnail preview`, workingTitle: 'A thumbnail preview', topic: `A thumbnail preview of ${channel.name}`, description: `Samples and previews of ${channel.name}, made from the channel page. It is not a video of the channel and needs nothing from you.`, targetMinutesMin: 1, targetMinutesMax: 1 },
      actor,
      { slug: `sample-${channel.slug}`, metadata: { sample: { channelId: channel.id, note: 'Samples and previews of the channel: made from its page, never published, need nothing from the owner' } } },
      tx,
    );
    return tx.project.update({ where: { id: made.id }, data: { channelId: channel.id, archivedAt: new Date() } });
  }

  /** The latest preview of the sample project: its two pictures, its painting and its spend from the ledger. */
  private async latest(projectId: string): Promise<ThumbnailPreviewRunView | null> {
    const { db } = this.deps;
    const rows = await db.mediaAsset.findMany({ where: { projectId, metadata: { path: ['role'], equals: 'thumbnail-preview' } }, orderBy: { createdAt: 'desc' }, take: 4 });
    const meta = (r: (typeof rows)[number]) => (r.metadata as { thumbnailPreview?: Record<string, unknown> } | null)?.thumbnailPreview ?? {};
    const first = rows[0];
    if (!first) return null;
    const id = String(meta(first).previewId ?? '');
    const mine = rows.filter((r) => meta(r).previewId === id).sort((a, b) => String(meta(a).layout).localeCompare(String(meta(b).layout)));
    const m = meta(first);
    const scene = (m.scene ?? {}) as { source?: 'painted' | 'fallback'; mock?: boolean; costUsd?: number | null; providerCallId?: string | null; note?: string | null; capUsd?: number };
    const call = scene.providerCallId ? await db.providerCall.findUnique({ where: { id: scene.providerCallId }, select: { actualCostUsd: true, estimatedCostUsd: true } }) : null;
    const spent = call ? Number(call.actualCostUsd ?? call.estimatedCostUsd ?? 0) : 0;
    return {
      id,
      subject: String(m.subject ?? ''),
      requestedBy: String(m.requestedBy ?? 'unknown'),
      createdAt: first.createdAt.toISOString(),
      costume: typeof m.costume === 'string' ? m.costume : null,
      scene: { source: scene.source ?? 'fallback', mock: scene.mock ?? false, costUsd: scene.costUsd ?? null, note: scene.note ?? null },
      spentUsd: roundUsd(spent),
      maxCostUsd: scene.capUsd ?? SCENE_PAINT_CAP_USD,
      thumbnails: mine.map((r) => {
        const layout = meta(r).layout as 'banner-scene' | 'big-reaction';
        return { layout, name: STYLE_NAMES[layout] ?? layout, text: String(meta(r).text ?? ''), url: `/api/media/${r.id}` };
      }),
    };
  }
}
