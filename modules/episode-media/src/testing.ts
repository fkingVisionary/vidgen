import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { brandRoot } from '@docengine/animation';
import { BRAND_REGISTRY, SAY_WHAT_BRAND_FILES } from '@docengine/channel';
import { NarrationTimelineEntry, RENDER_LIMITS, type RenderSpec } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { buildAssetKey, fileStorage, type StorageProvider } from '@docengine/providers';
import { loadFrameById } from '@docengine/script';
import type { EpisodeFrameRenderDeps } from './frame-render.ts';
import { runFfmpeg, secs, sha256 } from './tools.ts';

/**
 * Test support for the episode stages (not exported from the package): a
 * scripted renderer, the presenter's brand files registered on a channel,
 * story renders and the frame's narration seeded straight into the database
 * as the animation and voice stages would leave them, and the media files
 * made by ffmpeg from test patterns and tones. Nothing here calls a provider.
 */

const json = (v: unknown) => v as Prisma.InputJsonValue;

/** The size the tests render at (production is 1920×1080): small, so a render takes a fraction of a second. */
export const TEST_SIZE = { width: 320, height: 180 } as const;

const FILE_EXT = /\.(svg|png|jpe?g|webp|mp4|webm|mov|wav|mp3|m4a|ttf|otf)$/i;

/** The relative file paths a spec names (its public files), found by walking it. */
export function specFiles(spec: unknown): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') {
      if (FILE_EXT.test(v) && !v.startsWith('/') && !/^[a-z]+:/i.test(v)) out.add(v);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(spec);
  return [...out].sort();
}

/** ffmpeg arguments for a test-pattern video of `ms` (30 fps CFR, H.264 High, yuv420p), with a tone or silent. */
export function testVideoArgs(out: string, ms: number, o: { width: number; height: number; tone?: number | null; pattern?: 'testsrc2' | 'smptebars' | 'black' }): string[] {
  const t = secs(Math.round((Math.round((ms * RENDER_LIMITS.fps) / 1000) * 1000) / RENDER_LIMITS.fps));
  const pattern = o.pattern ?? 'testsrc2';
  const video = pattern === 'black' ? `color=c=black:size=${o.width}x${o.height}:rate=30` : `${pattern}=size=${o.width}x${o.height}:rate=30`;
  const audio = o.tone === undefined || o.tone === null ? [] : ['-f', 'lavfi', '-i', `sine=frequency=${o.tone}:sample_rate=48000`];
  return [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', video,
    ...audio,
    '-t', t,
    '-map', '0:v:0', ...(audio.length ? ['-map', '1:a:0'] : []),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30', '-fps_mode', 'cfr', '-video_track_timescale', '15360',
    ...(audio.length ? ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-af', 'volume=-12dB'] : ['-an']),
    '-bsf:v', 'h264_metadata=sample_aspect_ratio=1/1',
    '-fflags', '+bitexact', '-movflags', '+faststart',
    out,
  ];
}

/** A tone as a 48 kHz stereo WAV of `ms` (the narration stand-in). */
export async function toneWav(out: string, ms: number, frequency = 220): Promise<string> {
  await runFfmpeg(['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=48000`, '-t', secs(ms), '-af', 'volume=-14dB', '-ac', '2', '-c:a', 'pcm_s16le', '-fflags', '+bitexact', out]);
  return out;
}

export interface FakeRenderer {
  render: NonNullable<EpisodeFrameRenderDeps['render']>;
  /** Every spec rendered, in order. */
  specs: RenderSpec[];
}

/**
 * The renderer's stand-in: it checks that every file the spec names is in the
 * public directory as a real file (the renderer serves it in place: no
 * symlink), then encodes a silent test pattern of the spec's size and frame
 * count, as the renderer's silent H.264 would be.
 */
export function fakeRenderer(): FakeRenderer {
  const specs: RenderSpec[] = [];
  const render: FakeRenderer['render'] = async (spec, opts) => {
    specs.push(spec);
    for (const rel of specFiles(spec.scenes)) {
      const st = await lstat(join(opts.publicDir ?? '.', rel)).catch(() => null);
      if (!st) throw new Error(`The spec names ${rel}, which is not in the public directory`);
      if (st.isSymbolicLink()) throw new Error(`${rel} is a symlink: the renderer serves files in place`);
    }
    const frames = Math.round((spec.durationMs * spec.fps) / 1000);
    await runFfmpeg(testVideoArgs(opts.outFile, (frames * 1000) / spec.fps, { width: spec.width, height: spec.height }), opts.signal);
    return { frames, framesPerSecond: 999, renderMs: 1, bundleMs: 0 };
  };
  return { render, specs };
}

/** The presenter's vector set and the outlined logos registered on a channel, from the repository's brand files, as the Say What? seed registers them. */
export async function registerPresenterBrand(db: Database, storage: StorageProvider, channelId: string): Promise<number> {
  const root = brandRoot();
  const files = SAY_WHAT_BRAND_FILES.filter((f) => f.role.startsWith('mascot.') || f.role.startsWith('logo.outlined.'));
  for (const f of files) {
    const bytes = new Uint8Array(await readFile(join(root, f.path)));
    const storageKey = `library/brand/test/${channelId}/${f.role}.svg`;
    await storage.put(storageKey, bytes, { contentType: f.mimeType });
    await db.mediaAsset.create({
      data: {
        channelId,
        projectId: null,
        kind: f.kind,
        storageKey,
        mimeType: f.mimeType,
        sizeBytes: BigInt(bytes.byteLength),
        checksumSha256: sha256(bytes),
        provider: 'brand',
        isMock: true,
        metadata: json({ registry: BRAND_REGISTRY, role: f.role, brandSet: 'say-what', version: 1, licence: f.licence, source: f.path, approval: f.approval }),
      },
    });
  }
  return files.length;
}

/** What seedStoryRenders needs of a seeded story (test/fixtures/episode-frame.ts SeededStory). */
export interface StoryForRender {
  key: string;
  projectId: string;
  languageVersionId: string;
  scriptId: string;
  claimIds: Record<string, string>;
  voiceAssemblyId: string | null;
  story: { blocks: readonly { key: string; claimKeys: readonly string[] }[] };
}

export interface SeededRender {
  renderId: string;
  assetId: string;
  storyboardId: string;
  durationMs: number;
  /** The render's scenes on its own clock: one per shot. */
  scenes: { id: string; shotKey: string; startMs: number; endMs: number }[];
}

/**
 * Each story's member render, as ANIMATION_RENDER would leave it: an APPROVED
 * storyboard with one shot per block (SH001…, timed on the story's narration
 * clock and linked to the block's claims), a render whose spec gives each shot
 * `shotMs` on the render's clock, its MP4 (a test pattern with a tone) stored
 * as a VIDEO_CLIP, and the story's segment RENDERED with it.
 */
export async function seedStoryRenders(
  db: Database,
  storage: StorageProvider,
  a: { episodeId: string; orderVersion: number; stories: readonly StoryForRender[]; dir: string; shotMs?: number; size?: { width: number; height: number }; blockMs?: number },
): Promise<Record<string, SeededRender>> {
  const shotMs = a.shotMs ?? 2_000;
  const blockMs = a.blockMs ?? 50_000;
  const size = a.size ?? TEST_SIZE;
  const out: Record<string, SeededRender> = {};
  await mkdir(a.dir, { recursive: true });
  for (const [n, s] of a.stories.entries()) {
    const scenes = await db.scene.findMany({ where: { scriptId: s.scriptId }, select: { id: true, sequenceNumber: true } });
    const sceneOf = (blockKey: string) => scenes.find((x) => x.sequenceNumber === Number(blockKey.split('.')[0]))!.id;
    const storyboard = await db.storyboard.create({ data: { projectId: s.projectId, scriptId: s.scriptId, version: 1, status: 'APPROVED', voiceAssemblyId: s.voiceAssemblyId, languageVersionId: s.languageVersionId, shotCount: s.story.blocks.length } });
    const specScenes: SeededRender['scenes'] = [];
    for (const [i, b] of s.story.blocks.entries()) {
      const shotKey = `SH${String(i + 1).padStart(3, '0')}`;
      const shot = await db.shot.create({ data: { storyboardId: storyboard.id, sceneId: sceneOf(b.key), sortOrder: i, durationSec: blockMs / 1000, shotKey, startMs: i * blockMs, endMs: (i + 1) * blockMs } });
      if (b.claimKeys.length) await db.shotClaim.createMany({ data: b.claimKeys.map((k) => ({ shotId: shot.id, claimId: s.claimIds[k]!, role: 'DEPICTS' as const })) });
      specScenes.push({ id: `scene-${shotKey}`, shotKey, startMs: i * shotMs, endMs: (i + 1) * shotMs });
    }
    const durationMs = s.story.blocks.length * shotMs;
    const file = join(a.dir, `${s.key}.mp4`);
    await runFfmpeg(testVideoArgs(file, durationMs, { ...size, tone: 330 + 110 * n }));
    const assetId = randomUUID();
    const storageKey = buildAssetKey({ projectId: s.projectId, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
    await fileStorage(storage).putFile(storageKey, file, { contentType: 'video/mp4' });
    const bytes = new Uint8Array(await readFile(file));
    await db.mediaAsset.create({ data: { id: assetId, projectId: s.projectId, languageVersionId: s.languageVersionId, kind: 'VIDEO_CLIP', storageKey, mimeType: 'video/mp4', sizeBytes: BigInt(bytes.byteLength), durationMs, width: size.width, height: size.height, checksumSha256: sha256(bytes), provider: 'animation-render', isMock: true } });
    const spec = { version: 1, fps: 30, width: size.width, height: size.height, durationMs, scenes: specScenes.map((x) => ({ ...x, template: 'still' })) };
    const render = await db.animationRender.create({
      data: { projectId: s.projectId, storyboardId: storyboard.id, storyboardVersion: 1, voiceAssemblyId: s.voiceAssemblyId, status: 'SUCCEEDED', spec: json(spec), report: json({ variant: 'EPISODE_MEMBER', narrationOffsetMs: 0 }), assetId, maxCostUsd: 0, checksPassed: true },
    });
    await db.episodeSegment.update({
      where: { episodeId_orderVersion_segmentKey: { episodeId: a.episodeId, orderVersion: a.orderVersion, segmentKey: s.key } },
      data: { animationRenderId: render.id, assetId, durationMs, narrationOffsetMs: 0, inputHash: sha256(`${render.id}:${assetId}`), status: 'RENDERED' },
    });
    out[s.key] = { renderId: render.id, assetId, storyboardId: storyboard.id, durationMs, scenes: specScenes };
  }
  return out;
}

export interface SeededFrameNarration {
  assemblyId: string;
  totalDurationMs: number;
  /** Each block's range on the frame narration's clock. */
  blocks: Record<string, { startMs: number; endMs: number; words: number }>;
  /** The narration's audio (a tone of its length). */
  file: string;
}

/**
 * The frame's narration, APPROVED and complete, as VOICE would leave it: each
 * block of the frame script `blockMs` long (its words spread over all but the
 * last `pauseMs`), one take per block, in playback order; and its audio, a tone
 * of the narration's length.
 */
export async function seedFrameNarration(
  db: Database,
  a: { frameProjectId: string; frameLanguageVersionId: string; scriptId: string; voiceProfileId: string; dir: string; blockMs?: number | ((key: string) => number); pauseMs?: number },
): Promise<SeededFrameNarration> {
  const frame = await loadFrameById(db, a.scriptId);
  if (!frame) throw new Error(`No frame script ${a.scriptId}`);
  const rows = await db.scriptBlock.findMany({ where: { scriptId: a.scriptId }, select: { id: true, blockKey: true } });
  const idOf = new Map(rows.map((r) => [r.blockKey, r.id]));
  const pauseMs = a.pauseMs ?? 200;
  const lengthOf = (key: string) => (typeof a.blockMs === 'function' ? a.blockMs(key) : (a.blockMs ?? 1_500));
  const timeline: NarrationTimelineEntry[] = [];
  const blocks: SeededFrameNarration['blocks'] = {};
  let t = 0;
  let i = 0;
  for (const section of frame.draft.sections) {
    for (const b of section.blocks) {
      const ms = lengthOf(b.key);
      const tokens = b.text.split(/\s+/).filter(Boolean);
      const speak = ms - pauseMs;
      const step = speak / Math.max(1, tokens.length);
      timeline.push(
        NarrationTimelineEntry.parse({
          scriptBlock: { id: idOf.get(b.key)!, key: b.key, sectionKey: section.key },
          audioChunk: { id: `chunk-frame-${b.key}`, index: i, generationId: `generation-frame-${b.key}`, generation: 1 },
          startMs: t,
          endMs: t + ms,
          durationMs: ms,
          text: b.text,
          words: tokens.map((word, j) => ({ word, startMs: t + Math.round(j * step), endMs: t + Math.round((j + 1) * step) })),
          performance: { pace: 'NORMAL', energy: 'MEDIUM', emotion: 'NEUTRAL' },
          visualHints: { intent: 'NONE', priority: 'NORMAL', mustShow: [], fictional: false },
        }),
      );
      blocks[b.key] = { startMs: t, endMs: t + ms, words: tokens.length };
      t += ms;
      i++;
    }
  }
  const run = await db.voiceRun.create({ data: { projectId: a.frameProjectId, languageVersionId: a.frameLanguageVersionId, scriptId: a.scriptId, profileId: a.voiceProfileId, number: 1, kind: 'FULL', scope: { kind: 'FULL' }, strategy: 'RESTRAINED', settings: {} } });
  const assembly = await db.voiceAssembly.create({
    data: { runId: run.id, projectId: a.frameProjectId, scriptId: a.scriptId, profileId: a.voiceProfileId, version: 1, status: 'APPROVED', entries: [], timeline: json(timeline), totalDurationMs: t, complete: true, qa: {} },
  });
  await mkdir(a.dir, { recursive: true });
  const file = await toneWav(join(a.dir, 'frame-narration.wav'), t);
  return { assemblyId: assembly.id, totalDurationMs: t, blocks, file };
}

/** deps.narrationAudio over one file (the frame's narration stand-in). */
export const narrationFrom = (file: string, mock = true): EpisodeFrameRenderDeps['narrationAudio'] => async () => ({ bytes: new Uint8Array(await readFile(file)), mimeType: 'audio/wav', mock });
