import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { brandRoot } from '@docengine/animation';
import { BRAND_REGISTRY, SAY_WHAT_BRAND_FILES } from '@docengine/channel';
import {
  AnimationPresenterReport,
  CARTOON_RENDER_STYLE,
  NARRATOR_AWAY_REASONS,
  NarrationTimelineEntry,
  RENDER_LIMITS,
  RenderSpec,
  encodeMouthLevels,
  narratorTally,
  presenterMascotFilesIn,
  type AnimationPublicFile,
  type ChannelNarrator,
  type EpisodeCutManifest,
  type JobType,
  type NarratorSpan,
} from '@docengine/core';
import type { CaptionLook } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers, type StageHandler } from '@docengine/pipeline';
import {
  ALL_MOCK,
  MockAIProvider,
  MockImageProvider,
  ProviderError,
  buildAssetKey,
  createProviders,
  fileStorage,
  type AIProvider,
  type ImageProvider,
  type ObjectGenerationRequest,
  type ObjectGenerationResult,
  type ProviderSet,
  type StorageProvider,
} from '@docengine/providers';
import { createScriptStage, loadFrameById } from '@docengine/script';
import { frameMockFixtures, queueFrameScriptJob, seedEpisodeFrame, seedVoiceProfile, type EpisodeFrameFixture } from '../../../test/fixtures/episode-frame.ts';
import { EPISODE_ASSEMBLER_VERSION, cutManifestHash } from './assemble.ts';
import { createEpisodeFrameRenderStage, type EpisodeFrameRenderDeps } from './frame-render.ts';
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
    '-c:v', 'libx264', '-preset', 'superfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30', '-fps_mode', 'cfr', '-video_track_timescale', '15360',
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
  /** Each render's options, as `specs` (its public directory, and the frames asked for when not all). */
  options: { publicDir: string | null; frameRange: [number, number] | null; files: string[] }[];
}

/**
 * The renderer's stand-in: it checks that every file the spec names (its
 * scenes' and its narrator's) is in the public directory as a real file (the
 * renderer serves it in place: no symlink), then encodes a silent test
 * pattern of the spec's size and frame count, as the renderer's silent H.264
 * would be: the frames of `frameRange` only when it names some.
 */
export function fakeRenderer(): FakeRenderer {
  const specs: RenderSpec[] = [];
  const options: FakeRenderer['options'] = [];
  const render: FakeRenderer['render'] = async (spec, opts) => {
    specs.push(spec);
    const files = specFiles([spec.scenes, spec.narrator?.files ?? null]);
    options.push({ publicDir: opts.publicDir ?? null, frameRange: opts.frameRange ? [opts.frameRange[0], opts.frameRange[1]] : null, files });
    for (const rel of files) {
      const st = await lstat(join(opts.publicDir ?? '.', rel)).catch(() => null);
      if (!st) throw new Error(`The spec names ${rel}, which is not in the public directory`);
      if (st.isSymbolicLink()) throw new Error(`${rel} is a symlink: the renderer serves files in place`);
    }
    const all = Math.round((spec.durationMs * spec.fps) / 1000);
    if (opts.frameRange && !(opts.frameRange[0] >= 0 && opts.frameRange[1] >= opts.frameRange[0] && opts.frameRange[1] < all)) throw new Error(`Frames ${opts.frameRange[0]}..${opts.frameRange[1]} are not a range of the spec's ${all} frames`);
    const frames = opts.frameRange ? opts.frameRange[1] - opts.frameRange[0] + 1 : all;
    await runFfmpeg(testVideoArgs(opts.outFile, (frames * 1000) / spec.fps, { width: spec.width, height: spec.height }), opts.signal);
    return { frames, framesPerSecond: 999, renderMs: 1, bundleMs: 0 };
  };
  return { render, specs, options };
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
  blockIds: Record<string, string>;
  story: { slug: string; blocks: readonly { key: string; claimKeys: readonly string[]; text: string }[] };
}

export interface SeededRender {
  renderId: string;
  assetId: string;
  storyboardId: string;
  /** The render's narration (timed to the render). */
  voiceAssemblyId: string;
  durationMs: number;
  /** The render's scenes on its own clock: one per shot. */
  scenes: { id: string; shotKey: string; startMs: number; endMs: number }[];
  /** Its narration's words. */
  words: number;
}

/** The narrator the tests give a channel: SW-027's defaults (0.42 of the frame, 75% of each story, a 60% floor). */
export const TEST_NARRATOR: ChannelNarrator = { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 };

/**
 * The narrator on screen (SW-024) turned on for the frame project's channel, in a test only: its effective guide
 * version's profile given `narrator` (null takes him off), as PRES-6 will set it.
 */
export async function setFrameNarrator(db: Database, frameProjectId: string, narrator: ChannelNarrator | null): Promise<void> {
  const project = await db.project.findUniqueOrThrow({ where: { id: frameProjectId }, select: { channelId: true, channelGuideId: true } });
  const row = project.channelGuideId
    ? await db.channelStyleGuide.findUniqueOrThrow({ where: { id: project.channelGuideId } })
    : await db.channelStyleGuide.findFirstOrThrow({ where: { channelId: project.channelId! }, orderBy: { version: 'desc' } });
  const profile = row.profile as { visual?: Record<string, unknown> } & Record<string, unknown>;
  const { narrator: _old, ...visual } = profile.visual ?? {};
  await db.channelStyleGuide.update({ where: { id: row.id }, data: { profile: json({ ...profile, visual: narrator ? { ...visual, narrator } : visual }) } });
}

/**
 * The channel's caption look (SW-041) set on the frame project's guide version, in a test only (null takes it off),
 * as the seed's captions step gives it.
 */
export async function setFrameCaptionLook(db: Database, frameProjectId: string, look: CaptionLook | null): Promise<void> {
  const project = await db.project.findUniqueOrThrow({ where: { id: frameProjectId }, select: { channelId: true, channelGuideId: true } });
  const row = project.channelGuideId
    ? await db.channelStyleGuide.findUniqueOrThrow({ where: { id: project.channelGuideId } })
    : await db.channelStyleGuide.findFirstOrThrow({ where: { channelId: project.channelId! }, orderBy: { version: 'desc' } });
  const profile = row.profile as { visual?: Record<string, unknown> } & Record<string, unknown>;
  const { captionLook: _old, ...visual } = profile.visual ?? {};
  await db.channelStyleGuide.update({ where: { id: row.id }, data: { profile: json({ ...profile, visual: look ? { ...visual, captionLook: look } : visual }) } });
}

/** The frame project's guide version mastered at `resolution` (SW-055: publishing.resolution); null takes the setting off (1080p). */
export async function setFrameResolution(db: Database, frameProjectId: string, resolution: '1080p' | '2160p' | null): Promise<void> {
  const project = await db.project.findUniqueOrThrow({ where: { id: frameProjectId }, select: { channelId: true, channelGuideId: true } });
  const row = project.channelGuideId
    ? await db.channelStyleGuide.findUniqueOrThrow({ where: { id: project.channelGuideId } })
    : await db.channelStyleGuide.findFirstOrThrow({ where: { channelId: project.channelId! }, orderBy: { version: 'desc' } });
  const profile = row.profile as { publishing?: Record<string, unknown> } & Record<string, unknown>;
  const { resolution: _old, ...publishing } = profile.publishing ?? {};
  await db.channelStyleGuide.update({ where: { id: row.id }, data: { profile: json({ ...profile, publishing: resolution ? { ...publishing, resolution } : publishing }) } });
}

/** Where narrateStoryRender's spec plays a story's footage from, in its public directory. */
export const footagePath = (key: string) => `footage/${key}.mp4`;

/**
 * A seeded member render (seedStoryRenders) made into one rendered with the narrator (SW-024, as the animation job
 * leaves it): its stored spec a RenderSpec whose clip scenes play its own footage (footagePath) with `narrator` on
 * screen in `windows` (his mouth at rest), its report listing that footage as the one public file the render read
 * (report.publicFiles, from the render's stored file) and his figures for the windows against the narrator's target
 * and floor (report.presenter). Returns the spec as stored.
 */
export async function narrateStoryRender(
  db: Database,
  render: Pick<SeededRender, 'renderId' | 'assetId' | 'durationMs' | 'scenes'>,
  o: { key: string; windows: readonly NarratorSpan[]; narrator?: ChannelNarrator; size?: { width: number; height: number }; publicFiles?: AnimationPublicFile[] | null },
): Promise<RenderSpec> {
  const size = o.size ?? TEST_SIZE;
  const narrator = o.narrator ?? TEST_NARRATOR;
  const { durationMs } = render;
  const video = footagePath(o.key);
  const spec = RenderSpec.parse({
    version: 2,
    fps: RENDER_LIMITS.fps,
    ...size,
    durationMs,
    transitionMs: 0,
    style: CARTOON_RENDER_STYLE,
    scenes: render.scenes.map((x) => ({ id: x.id, shotKey: x.shotKey, startMs: x.startMs, endMs: x.endMs, transitionIn: 'cut', transitionOut: 'cut', template: 'clip', params: { video, inMs: x.startMs, outMs: x.endMs, vignette: 0 } })),
    narrator: {
      files: presenterMascotFilesIn('mascot'),
      height: narrator.height,
      windows: o.windows.map((w) => ({ fromMs: w.fromMs, toMs: w.toMs, halo: false, enter: w.fromMs === 0 ? 'cut' : 'slide', exit: w.toMs === durationMs ? 'cut' : 'slide' })),
      track: [{ fromMs: 0, expression: 'default', pose: 'front' }],
      mouth: { levels: encodeMouthLevels(new Uint8Array(Math.round((durationMs * RENDER_LIMITS.fps) / 1000))) },
    },
  });
  const tally = narratorTally(o.windows, durationMs);
  const runs = [...o.windows.map((w) => ({ fromMs: w.fromMs, toMs: w.toMs })), ...tally.away.map((w) => ({ fromMs: w.fromMs, toMs: w.toMs, reason: 'climax' as const }))].sort((a, b) => a.fromMs - b.fromMs);
  const presenter = AnimationPresenterReport.parse({
    coverage: +tally.coverage.toFixed(4),
    target: narrator.targetCoverage,
    min: narrator.minCoverage,
    onMs: tally.onMs,
    awayMs: tally.awayMs,
    longestAwayMs: tally.longestAwayMs,
    windows: runs,
    away: { ...Object.fromEntries(NARRATOR_AWAY_REASONS.map((r) => [r, 0])), climax: tally.awayMs },
    overlaps: 0,
    mouthOffFrames: 0,
  });
  const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.renderId }, select: { report: true } });
  const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: render.assetId }, select: { storageKey: true } });
  const publicFiles = o.publicFiles === undefined ? [{ path: video, storageKey: asset.storageKey }] : o.publicFiles;
  await db.animationRender.update({
    where: { id: render.renderId },
    data: { spec: json(spec), report: json({ ...(row.report as Record<string, unknown>), ...(publicFiles ? { publicFiles } : {}), presenter }) },
  });
  return spec;
}

/**
 * Each story's member render, as ANIMATION_RENDER would leave it, short: the
 * story's narration timed to `shotMs` a block (an APPROVED assembly; its words
 * spread over all but the last 200 ms of each block), an APPROVED storyboard
 * with one shot per block (SH001…, linked to the block's claims) on that
 * narration's clock, a render whose spec plays each shot at the same times (a
 * member render has no title: its narration starts at 0), its MP4 (a test
 * pattern with a tone) stored as a VIDEO_CLIP, and the story's segment
 * RENDERED with it.
 */
export async function seedStoryRenders(
  db: Database,
  storage: StorageProvider,
  a: { episodeId: string; orderVersion: number; stories: readonly StoryForRender[]; dir: string; voiceProfileId: string; shotMs?: number; size?: { width: number; height: number } },
): Promise<Record<string, SeededRender>> {
  const shotMs = a.shotMs ?? 2_000;
  const size = a.size ?? TEST_SIZE;
  const out: Record<string, SeededRender> = {};
  await mkdir(a.dir, { recursive: true });
  for (const [n, s] of a.stories.entries()) {
    const durationMs = s.story.blocks.length * shotMs;
    const timeline = s.story.blocks.map((b, i) => {
      const startMs = i * shotMs;
      const tokens = b.text.split(/\s+/).filter(Boolean);
      const step = (shotMs - 200) / tokens.length;
      return NarrationTimelineEntry.parse({
        scriptBlock: { id: s.blockIds[b.key]!, key: b.key, sectionKey: `seq-${b.key.split('.')[0]}` },
        audioChunk: { id: `chunk-render-${s.story.slug}-${b.key}`, index: i, generationId: `generation-render-${s.story.slug}-${b.key}`, generation: 1 },
        startMs,
        endMs: startMs + shotMs,
        durationMs: shotMs,
        text: b.text,
        words: tokens.map((word, j) => ({ word, startMs: startMs + Math.round(j * step), endMs: startMs + Math.round((j + 1) * step) })),
        performance: { pace: 'NORMAL', energy: 'MEDIUM', emotion: 'NEUTRAL' },
        visualHints: { intent: 'NONE', priority: 'NORMAL', mustShow: [], fictional: false },
      });
    });
    const run = await db.voiceRun.create({ data: { projectId: s.projectId, languageVersionId: s.languageVersionId, scriptId: s.scriptId, profileId: a.voiceProfileId, number: 2, kind: 'FULL', scope: { kind: 'FULL' }, strategy: 'RESTRAINED', settings: {} } });
    const assembly = await db.voiceAssembly.create({
      data: { runId: run.id, projectId: s.projectId, scriptId: s.scriptId, profileId: a.voiceProfileId, version: 2, status: 'APPROVED', entries: [], timeline: json(timeline), totalDurationMs: durationMs, complete: true, qa: {} },
    });
    const scenes = await db.scene.findMany({ where: { scriptId: s.scriptId }, select: { id: true, sequenceNumber: true } });
    const sceneOf = (blockKey: string) => scenes.find((x) => x.sequenceNumber === Number(blockKey.split('.')[0]))!.id;
    const storyboard = await db.storyboard.create({ data: { projectId: s.projectId, scriptId: s.scriptId, version: 1, status: 'APPROVED', voiceAssemblyId: assembly.id, languageVersionId: s.languageVersionId, shotCount: s.story.blocks.length } });
    const specScenes: SeededRender['scenes'] = [];
    for (const [i, b] of s.story.blocks.entries()) {
      const shotKey = `SH${String(i + 1).padStart(3, '0')}`;
      const shot = await db.shot.create({ data: { storyboardId: storyboard.id, sceneId: sceneOf(b.key), sortOrder: i, durationSec: shotMs / 1000, shotKey, startMs: i * shotMs, endMs: (i + 1) * shotMs } });
      if (b.claimKeys.length) await db.shotClaim.createMany({ data: b.claimKeys.map((k) => ({ shotId: shot.id, claimId: s.claimIds[k]!, role: 'DEPICTS' as const })) });
      specScenes.push({ id: `scene-${shotKey}`, shotKey, startMs: i * shotMs, endMs: (i + 1) * shotMs });
    }
    const file = join(a.dir, `${s.key}.mp4`);
    await runFfmpeg(testVideoArgs(file, durationMs, { ...size, tone: 330 + 110 * n }));
    const assetId = randomUUID();
    const storageKey = buildAssetKey({ projectId: s.projectId, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
    await fileStorage(storage).putFile(storageKey, file, { contentType: 'video/mp4' });
    const bytes = new Uint8Array(await readFile(file));
    await db.mediaAsset.create({ data: { id: assetId, projectId: s.projectId, languageVersionId: s.languageVersionId, kind: 'VIDEO_CLIP', storageKey, mimeType: 'video/mp4', sizeBytes: BigInt(bytes.byteLength), durationMs, width: size.width, height: size.height, checksumSha256: sha256(bytes), provider: 'animation-render', isMock: true } });
    const spec = { version: 1, fps: 30, width: size.width, height: size.height, durationMs, scenes: specScenes.map((x) => ({ ...x, template: 'still' })) };
    const render = await db.animationRender.create({
      data: { projectId: s.projectId, storyboardId: storyboard.id, storyboardVersion: 1, voiceAssemblyId: assembly.id, status: 'SUCCEEDED', spec: json(spec), report: json({ variant: 'EPISODE_MEMBER', narrationOffsetMs: 0 }), assetId, maxCostUsd: 0, checksPassed: true },
    });
    await db.episodeSegment.update({
      where: { episodeId_orderVersion_segmentKey: { episodeId: a.episodeId, orderVersion: a.orderVersion, segmentKey: s.key } },
      data: { animationRenderId: render.id, assetId, durationMs, narrationOffsetMs: 0, inputHash: sha256(`${render.id}:${assetId}`), status: 'RENDERED' },
    });
    out[s.key] = { renderId: render.id, assetId, storyboardId: storyboard.id, voiceAssemblyId: assembly.id, durationMs, scenes: specScenes, words: timeline.reduce((k, e) => k + e.words.length, 0) };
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

// ── A whole episode, ready for its media jobs ────────────────────────────────

const runnerOf = (db: Database, providers: ProviderSet, handlers: Partial<Record<JobType, StageHandler>>) =>
  new JobRunner({ db, queue: new PostgresJobQueue(db), projects: new ProjectService({ db }), providers, handlers: { ...createMockStageHandlers(), ...handlers }, retryBaseDelayMs: 0 });

export interface EpisodeMediaFixture {
  frame: EpisodeFrameFixture;
  providers: ProviderSet;
  /** The approved frame script. */
  scriptId: string;
  narration: SeededFrameNarration;
  renders: Record<string, SeededRender>;
  renderer: FakeRenderer;
  dir: string;
}

/**
 * An episode (test/fixtures/episode-frame.ts, `stories` stories) whose frame script is written by the scripted
 * episode writer and approved, whose frame is narrated, whose stories are rendered (seedStoryRenders) and whose
 * channel has the presenter's brand files: what EPISODE_FRAME_RENDER needs. Mock providers throughout.
 */
export async function seedEpisodeMedia(db: Database, o: { dir: string; stories?: number }): Promise<EpisodeMediaFixture> {
  const frame = await seedEpisodeFrame(db, { stories: o.stories ?? 2 });
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai: new MockAIProvider(frameMockFixtures(frame.stories)) };
  await queueFrameScriptJob(db, frame);
  await runnerOf(db, providers, { SCRIPT: createScriptStage() }).drain();
  const script = await db.script.findFirstOrThrow({ where: { projectId: frame.frameProjectId, version: 1 } });
  if (script.status !== 'IN_REVIEW') throw new Error(`The scripted writer's frame script is ${script.status}`);
  await db.script.update({ where: { id: script.id }, data: { status: 'APPROVED' } });
  const voiceProfileId = await seedVoiceProfile(db);
  const narration = await seedFrameNarration(db, { frameProjectId: frame.frameProjectId, frameLanguageVersionId: frame.frameLanguageVersionId, scriptId: script.id, voiceProfileId, dir: o.dir });
  const renders = await seedStoryRenders(db, providers.storage, { episodeId: frame.episodeId, orderVersion: frame.orderVersion, stories: frame.stories, dir: join(o.dir, 'stories'), voiceProfileId });
  await registerPresenterBrand(db, providers.storage, frame.channel.channelId);
  return { frame, providers, scriptId: script.id, narration, renders, renderer: fakeRenderer(), dir: o.dir };
}

/** A job of the frame project queued as the Director would queue it, run to its end by a runner with `handlers`. */
export async function runFrameJob(db: Database, f: Pick<EpisodeMediaFixture, 'frame' | 'providers'>, type: JobType, input: Record<string, unknown>, handlers: Partial<Record<JobType, StageHandler>>, o: { maxAttempts?: number; checkpoint?: unknown } = {}) {
  const project = await db.project.findUniqueOrThrow({ where: { id: f.frame.frameProjectId } });
  const job = await db.job.create({ data: { projectId: project.id, languageVersionId: f.frame.frameLanguageVersionId, type, phaseSeq: project.phaseSeq, maxAttempts: o.maxAttempts ?? 1, input: json(input), ...(o.checkpoint ? { checkpoint: json(o.checkpoint) } : {}) } });
  await runnerOf(db, f.providers, handlers).drain();
  return db.job.findUniqueOrThrow({ where: { id: job.id } });
}

/** EPISODE_FRAME_RENDER of the fixture's order with its scripted renderer, at the test size (`deps` override the stage's). */
export const renderFrame = (db: Database, f: EpisodeMediaFixture, input: Record<string, unknown> = {}, deps: Partial<EpisodeFrameRenderDeps> = {}, o: { maxAttempts?: number } = {}) =>
  runFrameJob(
    db,
    f,
    'EPISODE_FRAME_RENDER',
    { episodeId: f.frame.episodeId, orderVersion: f.frame.orderVersion, ...input },
    { EPISODE_FRAME_RENDER: createEpisodeFrameRenderStage({ narrationAudio: narrationFrom(f.narration.file), ...TEST_SIZE, render: f.renderer.render, workDir: f.dir, ...deps }) },
    o,
  );

// ── Scripted providers that are not the mock (the price path) ────────────────

/** The scripted image provider's name and model. */
export const SCRIPTED_IMAGE = { name: 'scripted-image', model: 'scripted-image-1' } as const;

/**
 * An image provider that is not the mock: the placeholder painter behind a price list, so a picture has an estimate
 * before it is made and a priced ledger row after. Nothing leaves the process. `painted()` counts its pictures.
 */
export function pricedImageProvider(usdPerImage = 0.003): { provider: ImageProvider; painted: () => number } {
  const painter = new MockImageProvider();
  let painted = 0;
  const provider: ImageProvider = {
    info: { kind: 'IMAGE', name: SCRIPTED_IMAGE.name, mock: false, rates: [{ provider: SCRIPTED_IMAGE.name, unit: 'IMAGES', usdPerUnit: usdPerImage }] },
    defaults: { model: SCRIPTED_IMAGE.model },
    estimateCostUsd: () => ({ usd: usdPerImage, source: 'the test price list' }),
    async generate(req) {
      painted++;
      const r = await painter.generate(req);
      return { ...r, costUsd: usdPerImage, meta: { provider: SCRIPTED_IMAGE.name, model: req.model ?? SCRIPTED_IMAGE.model, mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }] } };
    },
    check: () => painter.check(),
  };
  return { provider, painted: () => painted };
}

/** The scripted QA model's name, its one priced model, and what one of its calls is booked at (5,000 tokens in, 200 out). */
export const SCRIPTED_QA = { name: 'scripted-qa', model: 'scripted-qa-1', inputUsd: 1e-6, outputUsd: 5e-6, callUsd: 0.006 } as const;

/** What the scripted QA model answers a set's asset QA with: the picture passes, it fails (text in it), or the reviewer is down. */
export type SetQaAnswer = 'pass' | 'fail' | 'down' | 'credit';

/**
 * A vision model that is not the mock: it answers the cast's asset QA from a queue (the last answer repeats) and
 * records every call. Only its own model has a price, so another model is unpriced. Nothing leaves the process.
 */
export class ScriptedSetQa implements AIProvider {
  readonly info = {
    kind: 'AI' as const,
    name: SCRIPTED_QA.name,
    mock: false,
    rates: [
      { provider: SCRIPTED_QA.name, model: SCRIPTED_QA.model, unit: 'INPUT_TOKENS' as const, usdPerUnit: SCRIPTED_QA.inputUsd },
      { provider: SCRIPTED_QA.name, model: SCRIPTED_QA.model, unit: 'OUTPUT_TOKENS' as const, usdPerUnit: SCRIPTED_QA.outputUsd },
    ],
  };
  readonly calls: { task: string; model: string | undefined; answer: SetQaAnswer }[] = [];
  constructor(public answers: SetQaAnswer[]) {}
  async generateText(): Promise<never> {
    throw new ProviderError(SCRIPTED_QA.name, 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const answer = this.answers.length > 1 ? this.answers.shift()! : this.answers[0]!;
    this.calls.push({ task: req.task, model: req.model, answer });
    if (answer === 'down') throw new ProviderError(SCRIPTED_QA.name, 'the reviewer is down (test)', true);
    if (answer === 'credit') throw new ProviderError(SCRIPTED_QA.name, 'no credit left (test)', false, { status: 402 });
    const verdict = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: answer === 'pass', keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: null, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: answer === 'pass' ? [] : ['a sign with letters on the wall (test)'] };
    return { object: req.schema.parse(verdict), meta: { provider: SCRIPTED_QA.name, model: req.model ?? SCRIPTED_QA.model, mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 5000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

/** The cut the Director makes for an order whose segments are all RENDERED: the next version, ASSEMBLING, its manifest (segments in playback order) and its hash. */
export async function createCut(db: Database, f: Pick<EpisodeMediaFixture, 'frame'>, o: { reencode?: string[]; assembleJobId?: string | null } = {}) {
  const segments = await db.episodeSegment.findMany({ where: { episodeId: f.frame.episodeId, orderVersion: f.frame.orderVersion }, orderBy: { position: 'asc' } });
  const missing = segments.filter((s) => s.status !== 'RENDERED' || !s.assetId || !s.inputHash);
  if (missing.length) throw new Error(`Not rendered: ${missing.map((s) => s.segmentKey).join(', ')}`);
  const manifest: EpisodeCutManifest = {
    assemblerVersion: EPISODE_ASSEMBLER_VERSION,
    segments: segments.map((s) => ({ key: s.segmentKey, role: s.role, assetId: s.assetId!, inputHash: s.inputHash! })),
    ...(o.reencode?.length ? { reencode: o.reencode } : {}),
  };
  const last = await db.episodeCut.findFirst({ where: { episodeId: f.frame.episodeId }, orderBy: { version: 'desc' }, select: { version: true } });
  return db.episodeCut.create({
    data: { episodeId: f.frame.episodeId, version: (last?.version ?? 0) + 1, orderVersion: f.frame.orderVersion, status: 'ASSEMBLING', manifest: json(manifest), manifestHash: cutManifestHash(manifest), assembleJobId: o.assembleJobId ?? null },
  });
}

/** The target stream at the test size. */
export const TEST_TARGET = { codec: 'h264', profile: 'High', width: TEST_SIZE.width, height: TEST_SIZE.height, sar: '1:1', pixFmt: 'yuv420p', fps: 30, timescale: 15_360 } as const;
