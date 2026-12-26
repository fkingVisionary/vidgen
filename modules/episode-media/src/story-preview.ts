import { createHash, randomUUID } from 'node:crypto';
import { mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getEffectiveGuide, projectGuide } from '@docengine/animation';
import { CAPTION_LOOK_CUE_STYLE, type CaptionLook } from '@docengine/core';
import { WHOLE_BOARD, type Database, type Prisma } from '@docengine/database';
import { NotFoundError } from '@docengine/pipeline';
import { buildAssetKey, fileStorage, type StorageProvider } from '@docengine/providers';
import { CAPTION_BURN_VERSION, burnCaptions, episodeCues, probeVideo, TARGET_STREAM } from '@docengine/render';
import { segmentNarrationWords } from './assemble.ts';
import { captionBurnKey } from './caption-burn.ts';
import { WATCH_CRF, WATCH_MAX_KBPS } from './master.ts';
import { fileSha256, hashOf, removeDir } from './tools.ts';

/**
 * A story's render with its own captions burned in (CAPS-1, SW-041): what one story of an episode will look like in
 * the episode, before the episode is assembled. The story's newest finished render (an episode member: no title card,
 * no captions of its own), its narration's words cut and drawn exactly as the episode's burn cuts and draws them (the
 * channel's caption look, libass, the same ASS), over its own clock. The story's sound is copied; the picture is
 * re-encoded as a cut's copy to watch is (PREVIEW_ENCODE, KI-988): a lighter file for a phone, and only that. The
 * episode is assembled, judged and published from the render itself. Nothing is called. previewStoryCaptions writes it
 * to a file and stores nothing (the caller keeps or serves `out`); storyCaptionPreviewAsset stores it once per render
 * and look, on demand, as a MediaAsset of the story project, and returns that asset to every later call.
 */
export interface StoryCaptionPreview {
  /** The MP4 written. */
  out: string;
  /** The render previewed, and its MP4's asset. */
  renderId: string;
  assetId: string;
  /** The look drawn, and the burn's key (what a cached preview of the same render is valid for). */
  look: CaptionLook;
  /**
   * Whose look it is: the caller's, the guide version the story is pinned to, or (that version has none: a story
   * pinned before the channel had its look) the channel's newest version, which the story's episode burns only once
   * its frame project is on a version with the look (KI-521).
   */
  lookFrom: 'given' | 'pinned' | 'newest';
  key: string;
  /** The cues burned, the ASS events, the encode's wall time. */
  cues: number;
  events: number;
  ms: number;
  durationMs: number;
  width: number;
  height: number;
}

/** Which story render to preview: a story project's newest finished render, or a render by id (with or without its project). */
export interface StoryPreviewSource {
  /** The story project: its newest SUCCEEDED render with an MP4 (or `renderId`'s, which must be the project's). */
  storyProjectId?: string;
  /** The render to preview (enough alone). */
  renderId?: string;
  /** The look to draw (default: the story's pinned guide version's, else its channel's newest version's; none is refused). */
  look?: CaptionLook;
  signal?: AbortSignal;
}

interface ResolvedPreview {
  render: { id: string; assetId: string; projectId: string };
  source: { storageKey: string; isMock: boolean };
  look: CaptionLook;
  lookFrom: StoryCaptionPreview['lookFrom'];
  key: string;
}

/** How a preview's picture is encoded (KI-988): as a cut's copy to watch is (KI-751). */
export const PREVIEW_ENCODE = { crf: WATCH_CRF, maxrateKbps: WATCH_MAX_KBPS } as const;
/** The most threads a preview is made with, as it is made beside other work. Not in its key: the picture is as good. */
const PREVIEW_THREADS = 4;

/**
 * The key of a story's preview in `look`: the episode's burn of it (its cues, their look, the ASS) and how the copy is
 * encoded, so that a preview made another way is made again. The one place it is worked out.
 */
export const storyPreviewKey = (
  look: CaptionLook,
  encode: { crf: number; maxrateKbps: number } = PREVIEW_ENCODE,
): string => hashOf({ burn: captionBurnKey(look, []), crf: encode.crf, maxrateKbps: encode.maxrateKbps });

/** The look a story's preview draws and whose it is (StoryCaptionPreview.lookFrom); null: its channel has none. */
async function storyLook(db: Database, projectId: string): Promise<Pick<ResolvedPreview, 'look' | 'lookFrom'> | null> {
  const pinned = await projectGuide(db, projectId);
  const own = pinned?.content.profile.visual.captionLook;
  if (own) return { look: own, lookFrom: 'pinned' };
  const newest = pinned ? (await getEffectiveGuide(db, pinned.channelId)).content.profile.visual.captionLook : undefined;
  return newest ? { look: newest, lookFrom: 'newest' } : null;
}

/** The render, its MP4 and the look a preview draws. */
async function resolvePreview(db: Database, a: StoryPreviewSource): Promise<ResolvedPreview> {
  if (!a.storyProjectId && !a.renderId) throw new NotFoundError('Finished story render', 'neither a story project nor a render was named');
  const render = await db.animationRender.findFirst({
    // KI-927: a story named without a render is its whole render, as the episode shows it; a render named is that one.
    where: { status: 'SUCCEEDED', assetId: { not: null }, ...(a.storyProjectId ? { projectId: a.storyProjectId } : {}), ...(a.renderId ? { id: a.renderId } : { storyboard: WHOLE_BOARD }) },
    orderBy: { createdAt: 'desc' },
    select: { id: true, assetId: true, projectId: true },
  });
  if (!render?.assetId) throw new NotFoundError('Finished story render', a.renderId ?? a.storyProjectId!);
  const source = await db.mediaAsset.findUniqueOrThrow({ where: { id: render.assetId }, select: { storageKey: true, isMock: true } });
  const drawn = a.look ? { look: a.look, lookFrom: 'given' as const } : await storyLook(db, render.projectId);
  if (!drawn) throw new NotFoundError("Caption look of the story's channel", render.projectId);
  return { render: { id: render.id, assetId: render.assetId, projectId: render.projectId }, source, ...drawn, key: storyPreviewKey(drawn.look) };
}

/** Burns a resolved preview into `out`. */
async function burnPreview(db: Database, storage: StorageProvider, r: ResolvedPreview, out: string, signal?: AbortSignal): Promise<StoryCaptionPreview> {
  const work = join(dirname(out), `.preview-${r.render.id}`);
  await removeDir(work);
  await mkdir(work, { recursive: true });
  try {
    const source = join(work, 'story.mp4');
    await fileStorage(storage).getToFile(r.source.storageKey, source, signal ? { signal } : {});
    const probe = await probeVideo(source, undefined, signal);
    const durationMs = Math.round(probe.durationSec * 1000);
    // The story's words as the episode's assembly reads them (its render's narration at its narration offset).
    const words = await segmentNarrationWords(db, { key: 'STORY', role: 'STORY', assetId: r.render.assetId });
    const cues = episodeCues([{ startMs: 0, durationMs, narrationOffsetMs: words.narrationOffsetMs, words: words.words }], CAPTION_LOOK_CUE_STYLE, { look: r.look });
    const target = { ...TARGET_STREAM.video, width: probe.width, height: probe.height, fps: Math.round(probe.fps) || TARGET_STREAM.video.fps };
    await mkdir(dirname(out), { recursive: true });
    const burned = await burnCaptions({ input: source, out, cues, look: r.look, target, ass: join(work, 'captions.ass'), audio: true, ...PREVIEW_ENCODE, threads: PREVIEW_THREADS, ...(signal ? { signal } : {}) });
    return { out, renderId: r.render.id, assetId: r.render.assetId, look: r.look, lookFrom: r.lookFrom, key: r.key, cues: cues.length, events: burned.events, ms: burned.ms, durationMs, width: probe.width, height: probe.height };
  } finally {
    await removeDir(work);
  }
}

/** Writes the preview of a story's render to `out` (nothing stored). */
export async function previewStoryCaptions(db: Database, storage: StorageProvider, a: StoryPreviewSource & { out: string }): Promise<StoryCaptionPreview> {
  return burnPreview(db, storage, await resolvePreview(db, a), a.out, a.signal);
}

/** The stored preview of a story render (storyCaptionPreviewAsset). */
export interface StoryCaptionPreviewAsset {
  /** The preview's MP4 (kind RENDER, role 'story-caption-preview'): what a player streams (/api/media/<assetId>). */
  assetId: string;
  /** The render previewed, and its own MP4. */
  renderId: string;
  sourceAssetId: string;
  durationMs: number;
  look: CaptionLook;
  lookFrom: StoryCaptionPreview['lookFrom'];
  key: string;
  /** Made by an earlier call (nothing burned now). */
  reused: boolean;
  /** The burn's wall time (ms), when burned now; the stored one's, when reused. */
  ms: number;
  /** The render it shows is MOCK, or the storage is. */
  isMock: boolean;
}

/** The preview asset's id: one per render and burn key, so two calls at once make one asset. */
export const storyPreviewAssetId = (renderId: string, key: string): string => {
  const h = createHash('sha256').update(`story-caption-preview:${renderId}:${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
};

/**
 * The stored preview of a story render, if one is made (nothing is burned or stored): what a page can play at once,
 * null until storyCaptionPreviewAsset has made it (or when the story's channel has no caption look).
 */
export async function findStoryCaptionPreview(db: Database, a: Omit<StoryPreviewSource, 'signal'>): Promise<StoryCaptionPreviewAsset | null> {
  let r: ResolvedPreview;
  try {
    r = await resolvePreview(db, a);
  } catch (err) {
    if (err instanceof NotFoundError) return null;
    throw err;
  }
  const asset = await db.mediaAsset.findUnique({ where: { id: storyPreviewAssetId(r.render.id, r.key) }, select: { durationMs: true, metadata: true, isMock: true } });
  if (!asset) return null;
  return { assetId: storyPreviewAssetId(r.render.id, r.key), renderId: r.render.id, sourceAssetId: r.render.assetId, durationMs: asset.durationMs ?? 0, look: r.look, lookFrom: r.lookFrom, key: r.key, reused: true, ms: (asset.metadata as { captionBurn?: { ms?: number } } | null)?.captionBurn?.ms ?? 0, isMock: asset.isMock };
}

/** What a page plays of its stories' finished renders (storyCaptionPreviews). */
export interface StoryPreviews {
  /** By render: the asset of its stored preview. */
  stored: Map<string, { assetId: string; isMock: boolean }>;
  /** The renders that could have a preview (their channel has a caption look) and have none stored. */
  missing: { renderId: string; projectId: string }[];
}

/**
 * The stored previews of several finished renders (KI-988), for a page that shows every story of an episode and is read
 * every few seconds: one query for the previews, and each guide read once however many stories are on it. Nothing is
 * made here. A story whose look cannot be read is in neither list: the page plays its render, as without a look.
 */
export async function storyCaptionPreviews(
  db: Database,
  renders: readonly { renderId: string; projectId: string }[],
): Promise<StoryPreviews> {
  const found: StoryPreviews = { stored: new Map(), missing: [] };
  if (!renders.length) return found;
  const pins = await db.project.findMany({
    where: { id: { in: renders.map((r) => r.projectId) } },
    select: { id: true, channelId: true, channelGuideId: true },
  });
  const guideOf = new Map(pins.map((p) => [p.id, `${p.channelId}:${p.channelGuideId}`]));
  const looks = new Map<string, Awaited<ReturnType<typeof storyLook>>>();
  const wanted: { renderId: string; projectId: string; assetId: string }[] = [];
  for (const { renderId, projectId } of renders) {
    const guide = guideOf.get(projectId);
    if (!guide) continue;
    if (!looks.has(guide)) looks.set(guide, await storyLook(db, projectId).catch(() => null));
    const look = looks.get(guide)?.look;
    if (look) wanted.push({ renderId, projectId, assetId: storyPreviewAssetId(renderId, storyPreviewKey(look)) });
  }
  if (!wanted.length) return found;
  const assets = await db.mediaAsset.findMany({
    where: { id: { in: wanted.map((w) => w.assetId) } },
    select: { id: true, isMock: true },
  });
  const mockOf = new Map(assets.map((x) => [x.id, x.isMock]));
  for (const { renderId, projectId, assetId } of wanted) {
    const isMock = mockOf.get(assetId);
    if (isMock === undefined) found.missing.push({ renderId, projectId });
    else found.stored.set(renderId, { assetId, isMock });
  }
  return found;
}

const isUniqueViolation = (err: unknown): boolean => !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';

/**
 * A story render's captioned preview as a stored MediaAsset, made on demand (CAPS-1, SW-041): the first call for a
 * render and look burns it (previewStoryCaptions' MP4) and stores it in the story project; every later call returns
 * that asset at once. Two calls at once burn twice and store one. `workDir`: where the burn works (default: the
 * system's temporary directory); it is removed after.
 */
export async function storyCaptionPreviewAsset(db: Database, storage: StorageProvider, a: StoryPreviewSource & { workDir?: string }): Promise<StoryCaptionPreviewAsset> {
  const r = await resolvePreview(db, a);
  const id = storyPreviewAssetId(r.render.id, r.key);
  const of = (asset: { durationMs: number | null; metadata: unknown; isMock: boolean }, reused: boolean, ms?: number): StoryCaptionPreviewAsset => ({
    assetId: id,
    renderId: r.render.id,
    sourceAssetId: r.render.assetId,
    durationMs: asset.durationMs ?? 0,
    look: r.look,
    lookFrom: r.lookFrom,
    key: r.key,
    reused,
    ms: ms ?? ((asset.metadata as { captionBurn?: { ms?: number } } | null)?.captionBurn?.ms ?? 0),
    isMock: asset.isMock,
  });
  const existing = await db.mediaAsset.findUnique({ where: { id }, select: { durationMs: true, metadata: true, isMock: true } });
  if (existing) return of(existing, true);

  const work = join(a.workDir ?? tmpdir(), `story-preview-${randomUUID()}`);
  try {
    const preview = await burnPreview(db, storage, r, join(work, 'preview.mp4'), a.signal);
    const storageKey = buildAssetKey({ projectId: r.render.projectId, kind: 'RENDER', assetId: id, ext: 'mp4' });
    await fileStorage(storage).putFile(storageKey, preview.out, { contentType: 'video/mp4', metadata: { render: r.render.id, role: 'story-caption-preview' }, ...(a.signal ? { signal: a.signal } : {}) });
    const isMock = r.source.isMock || storage.info.mock;
    const metadata = { role: 'story-caption-preview', renderId: r.render.id, sourceAssetId: r.render.assetId, lookFrom: r.lookFrom, captionBurn: { key: r.key, version: CAPTION_BURN_VERSION, cues: preview.cues, events: preview.events, ms: preview.ms } };
    try {
      await db.mediaAsset.create({
        data: { id, projectId: r.render.projectId, kind: 'RENDER', storageKey, mimeType: 'video/mp4', sizeBytes: BigInt((await stat(preview.out)).size), checksumSha256: await fileSha256(preview.out), durationMs: preview.durationMs, width: preview.width, height: preview.height, provider: 'story-caption-preview', isMock, metadata: metadata as Prisma.InputJsonValue },
      });
    } catch (err) {
      // Made by another call meanwhile (the same id and key): theirs is the asset.
      if (!isUniqueViolation(err)) throw err;
      return of(await db.mediaAsset.findUniqueOrThrow({ where: { id }, select: { durationMs: true, metadata: true, isMock: true } }), true);
    }
    return of({ durationMs: preview.durationMs, metadata, isMock }, false, preview.ms);
  } finally {
    await removeDir(work);
  }
}
