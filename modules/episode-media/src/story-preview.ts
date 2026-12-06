import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getEffectiveGuide, projectGuide } from '@docengine/animation';
import { CAPTION_LOOK_CUE_STYLE, type CaptionLook } from '@docengine/core';
import type { Database } from '@docengine/database';
import { NotFoundError } from '@docengine/pipeline';
import { fileStorage, type StorageProvider } from '@docengine/providers';
import { burnCaptions, episodeCues, probeVideo, TARGET_STREAM } from '@docengine/render';
import { segmentNarrationWords } from './assemble.ts';
import { captionBurnKey } from './caption-burn.ts';
import { removeDir } from './tools.ts';

/**
 * A story's render with its own captions burned in (CAPS-1, SW-041): what one story of an episode will look like in
 * the episode, before the episode is assembled. The story's newest finished render (an episode member: no title card,
 * no captions of its own), its narration's words cut and drawn exactly as the episode's burn cuts and draws them (the
 * channel's caption look, libass, the same ASS), over its own clock. The story's sound is copied; the picture is
 * re-encoded to the target stream. Nothing is stored and nothing is called: the caller keeps or serves `out`.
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
}

export async function previewStoryCaptions(
  db: Database,
  storage: StorageProvider,
  a: {
    /** The story project: its newest SUCCEEDED render with an MP4 is previewed (or `renderId`'s, which must be the project's). */
    storyProjectId: string;
    renderId?: string;
    /** Where the MP4 is written (its directory is made; a work directory beside it is removed after). */
    out: string;
    /** The look to draw (default: the story's pinned guide version's, else its channel's newest version's; none is refused). */
    look?: CaptionLook;
    signal?: AbortSignal;
  },
): Promise<StoryCaptionPreview> {
  const render = await db.animationRender.findFirst({
    where: { projectId: a.storyProjectId, status: 'SUCCEEDED', assetId: { not: null }, ...(a.renderId ? { id: a.renderId } : {}) },
    orderBy: { createdAt: 'desc' },
    select: { id: true, assetId: true },
  });
  if (!render?.assetId) throw new NotFoundError('Finished story render', a.renderId ?? a.storyProjectId);
  const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: render.assetId }, select: { storageKey: true } });
  const pinned = a.look ? null : await projectGuide(db, a.storyProjectId);
  const newest = a.look || !pinned || pinned.content.profile.visual.captionLook ? null : await getEffectiveGuide(db, pinned.channelId);
  const look = a.look ?? pinned?.content.profile.visual.captionLook ?? newest?.content.profile.visual.captionLook;
  if (!look) throw new NotFoundError("Caption look of the story's channel", a.storyProjectId);
  const lookFrom = a.look ? 'given' : pinned?.content.profile.visual.captionLook ? 'pinned' : 'newest';

  const work = join(dirname(a.out), `.preview-${render.id}`);
  await removeDir(work);
  await mkdir(work, { recursive: true });
  try {
    const source = join(work, 'story.mp4');
    await fileStorage(storage).getToFile(asset.storageKey, source, a.signal ? { signal: a.signal } : {});
    const probe = await probeVideo(source, undefined, a.signal);
    const durationMs = Math.round(probe.durationSec * 1000);
    // The story's words as the episode's assembly reads them (its render's narration at its narration offset).
    const words = await segmentNarrationWords(db, { key: 'STORY', role: 'STORY', assetId: render.assetId });
    const cues = episodeCues([{ startMs: 0, durationMs, narrationOffsetMs: words.narrationOffsetMs, words: words.words }], CAPTION_LOOK_CUE_STYLE);
    const target = { ...TARGET_STREAM.video, width: probe.width, height: probe.height, fps: Math.round(probe.fps) || TARGET_STREAM.video.fps };
    await mkdir(dirname(a.out), { recursive: true });
    const burned = await burnCaptions({ input: source, out: a.out, cues, look, target, ass: join(work, 'captions.ass'), audio: true, ...(a.signal ? { signal: a.signal } : {}) });
    return { out: a.out, renderId: render.id, assetId: render.assetId, look, lookFrom, key: captionBurnKey(look, []), cues: cues.length, events: burned.events, ms: burned.ms, durationMs };
  } finally {
    await removeDir(work);
  }
}
