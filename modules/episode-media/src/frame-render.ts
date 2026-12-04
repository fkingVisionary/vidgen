import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CastLibrary, eligibleTracks, planMusicCues, projectGuide, renderLookOf, type CueScene, type EffectiveGuide } from '@docengine/animation';
import { BrandRegistryError, brandRole, channelBrandAssets, presenterMascotAssets, type RegisteredBrandAsset } from '@docengine/channel';
import {
  EpisodeFrameRenderJobInput,
  EpisodeScriptMeta,
  NarrationTimelineEntry,
  RENDER_LIMITS,
  type EpisodeSegmentRole,
  type MusicCue as PlannedMusicCue,
  type RenderSpec,
  type RenderStylePack,
} from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { NonRetryableError, isRetryable, type StageContext, type StageHandler } from '@docengine/pipeline';
import { buildAssetKey, fileStorage, type FileStorageProvider } from '@docengine/providers';
import { mixAudio, muxVideo, probeVideo, renderVideo, type MusicCue as MixCue, type RenderVideoOptions, type RenderVideoResult } from '@docengine/render';
import { loadFrameById, type LoadedFrame } from '@docengine/script';
import { z } from 'zod';
import {
  clipExtractArgs,
  clipKeyOf,
  clipNameOf,
  coldOpenScenesOf,
  firstShotMidMs,
  selectColdOpenClips,
  spoilerShotKeys,
  stillArgs,
  type ColdOpenSelection,
  type ColdOpenStory,
} from './cold-open.ts';
import {
  CONNECTIVE_TIMING,
  FRAME_PUBLIC,
  FRAME_RENDER_VERSION,
  PRESENTER_SETS,
  TRANSITION_BACKDROP,
  backdropSetOf,
  buildColdOpenSpec,
  buildPresenterSpec,
  coldOpenSceneSpans,
  lowerThirdOf,
  parseFrameFixes,
  presenterSegmentMs,
  type ColdOpenSceneClip,
  type ConnectiveRole,
  type ConnectiveSpec,
  type FrameBlockTiming,
  type FrameOverrides,
  type PartNarration,
  type PresenterBackdrop,
  type PresenterSetName,
} from './presenter-spec.ts';
import { fileSha256, hashOf, meterFrames, removeDir, rendererVersion, runFfmpeg, secs } from './tools.ts';

/**
 * EPISODE_FRAME_RENDER (design §7.9): the connective segments of one running
 * order (the cold open, the introduction, each transition, the conclusion),
 * each rendered from the frame's approved script and narration as an MP4 the
 * assembler joins by stream copy.
 *
 * For each connective segment, in position order:
 *  1. gather its inputs: the part's narration (its blocks, words and takes
 *     on the frame's approved assembly), its blocks' presenter directions,
 *     its backdrop (a channel presenter set, or for a transition a still of
 *     the next story's first shot), the cold open's clips, its music cues,
 *     the rig (the brand files' checksums), the renderer's version and
 *     limits, the size and style, and the segment's fixes;
 *  2. skip it when its row already has that input hash, an asset and status
 *     RENDERED: the job is idempotent and resumes after any crash;
 *  3. build its RenderSpec (buildPresenterSpec, buildColdOpenSpec);
 *  4. render it silent, mix the narration slice (and music) to −14 LUFS,
 *     mux, probe against the spec;
 *  5. store it (putFile) as a VIDEO_CLIP of the frame project, then mark the
 *     segment RENDERED with its asset, hash, length and narration offset
 *     (never a SUPERSEDED row), and checkpoint it on the job.
 *
 * A cold-open clip (VIDEO_CLIP) and a transition's still (IMAGE) are stored
 * on the frame project keyed by their source range, so a re-run reuses them.
 * Each segment asset records its caption words (on the narration slice's
 * clock) and its narration offset in its metadata: the assembler's captions
 * read them.
 */

export interface EpisodeFrameRenderDeps {
  /** The frame's assembled narration as one audio file (the voice engine's assembled audio). */
  narrationAudio: (assemblyId: string) => Promise<{ bytes: Uint8Array; mimeType: string; mock: boolean }>;
  /** Production 1920×1080 (TARGET_STREAM); tests render smaller. */
  width?: number;
  height?: number;
  /** Renderer tabs at once (default: the CPU count). */
  concurrency?: number;
  browserExecutable?: string;
  /** The silent render (default renderVideo). Tests pass a scripted fake. */
  render?: (spec: RenderSpec, opts: RenderVideoOptions) => Promise<Pick<RenderVideoResult, 'frames' | 'framesPerSecond' | 'renderMs' | 'bundleMs'>>;
  /** The vision model of a presenter set's asset QA (ANIMATION_QA_MODEL; the provider's default when unset). */
  qaModel?: string;
  /** Where the job's scratch directory is made (default: the OS temp directory). */
  workDir?: string;
}

export function createEpisodeFrameRenderStage(deps: EpisodeFrameRenderDeps): StageHandler & { type: 'EPISODE_FRAME_RENDER' } {
  return { type: 'EPISODE_FRAME_RENDER', mock: false, run: (ctx) => new FrameRenderRun(ctx, deps).run() };
}

/** The brand roles the outlined wordmark of the logo sting is read from, in order of preference. */
export const STING_LOGO_ROLES = [brandRole.logoOutlined('horizontal'), brandRole.logoOutlined('stacked')] as const;

const CONNECTIVE_ROLES = new Set<EpisodeSegmentRole>(['COLD_OPEN', 'INTRO', 'TRANSITION', 'CONCLUSION']);
const AUDIO_EXT: Record<string, string> = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' };

/** A caption word on the narration slice's clock (the segment's narrationOffsetMs places it in the MP4). */
export interface SegmentWord {
  text: string;
  startMs: number;
  endMs: number;
}

/** What a segment asset's metadata records (the assembler's captions and a person's report read it). */
export const FrameSegmentAssetMeta = z.looseObject({
  episodeId: z.string(),
  orderVersion: z.number(),
  segmentKey: z.string(),
  role: z.string(),
  inputHash: z.string(),
  narrationOffsetMs: z.number(),
  words: z.array(z.object({ text: z.string(), startMs: z.number(), endMs: z.number() })),
});
export type FrameSegmentAssetMeta = z.infer<typeof FrameSegmentAssetMeta>;

/** One connective part of the frame on the frame narration's clock. */
export interface FramePart extends PartNarration {
  key: string;
  role: ConnectiveRole;
  blocks: (FrameBlockTiming & { claimKeys: string[] })[];
  words: SegmentWord[];
  /** The takes heard and where (the narration slice's identity). */
  takes: { generationId: string; startMs: number; endMs: number }[];
}

/**
 * The frame's connective parts from its loaded script and its assembly's
 * timeline: each section (keyed by its part) with its blocks' timings,
 * presenter directions and claims, its words and takes. A block the
 * narration does not cover is an error: the frame is not fully narrated.
 */
export function framePartsOf(frame: Pick<LoadedFrame, 'draft'>, timeline: readonly NarrationTimelineEntry[], roleOf: (key: string) => ConnectiveRole | null): Map<string, FramePart> {
  const parts = new Map<string, FramePart>();
  for (const section of frame.draft.sections) {
    const role = roleOf(section.key);
    if (!role) continue;
    const blocks: FramePart['blocks'] = [];
    const words: SegmentWord[] = [];
    const takes: FramePart['takes'] = [];
    for (const b of section.blocks) {
      const entries = timeline.filter((e) => e.scriptBlock.key === b.key);
      if (!entries.length) throw new NonRetryableError(`The frame's narration does not cover block ${b.key} of ${section.key}: narrate the frame again`);
      const startMs = Math.min(...entries.map((e) => e.startMs));
      const endMs = Math.max(...entries.map((e) => e.endMs));
      blocks.push({ key: b.key, startMs, endMs, presenter: b.visual.presenter ?? null, claimKeys: [...b.claimKeys] });
      for (const e of entries) {
        takes.push({ generationId: e.audioChunk.generationId, startMs: e.startMs, endMs: e.endMs });
        for (const w of e.words) words.push({ text: w.word, startMs: w.startMs, endMs: w.endMs });
      }
    }
    if (!blocks.length) throw new NonRetryableError(`The frame's ${section.key} has no narrated block`);
    blocks.sort((x, y) => x.startMs - y.startMs);
    words.sort((x, y) => x.startMs - y.startMs);
    const startMs = blocks[0]!.startMs;
    const endMs = Math.max(...blocks.map((b) => b.endMs));
    parts.set(section.key, { key: section.key, role, startMs, endMs, blocks, words, takes: dedupeTakes(takes), timings: { words: words.map((w) => ({ startMs: w.startMs, endMs: w.endMs })), characters: null } });
  }
  return parts;
}

const dedupeTakes = (takes: FramePart['takes']) => [...new Map(takes.map((t) => [`${t.generationId}@${t.startMs}`, t])).values()].sort((a, b) => a.startMs - b.startMs);

/** The music scenes of a connective segment: what the cue planner scores (a sting where the intro and each transition end). */
export function connectiveCueScenes(role: ConnectiveRole, durationMs: number, lastWordEndMs: number, closerStartMs?: number): CueScene[] {
  const scenes: CueScene[] =
    role === 'COLD_OPEN'
      ? [
          { id: 'cold-open', startMs: 0, endMs: closerStartMs ?? durationMs, purpose: 'cold-open' },
          { id: 'logo', startMs: closerStartMs ?? durationMs, endMs: durationMs, purpose: 'title' },
        ]
      : role === 'CONCLUSION'
        ? [{ id: 'conclusion', startMs: 0, endMs: durationMs, purpose: 'ending' }]
        : [
            { id: role === 'INTRO' ? 'intro' : 'bridge', startMs: 0, endMs: lastWordEndMs, purpose: role === 'INTRO' ? 'title' : 'section-start' },
            { id: 'sting', startMs: lastWordEndMs, endMs: durationMs, purpose: 'turn' },
          ];
  return scenes.filter((s) => s.endMs > s.startMs);
}

/** The narration slice of a part on the segment's clock: cut from the assembly's audio, placed at the lead, padded to the segment's length. */
export const sliceArgs = (src: string, out: string, o: { startMs: number; endMs: number; leadMs: number; durationMs: number }) => {
  const len = Math.max(0, o.endMs - o.startMs);
  const chain = [`atrim=start=${secs(o.startMs)}:end=${secs(o.endMs)}`, 'asetpts=N/SR/TB', 'afade=t=in:d=0.01', `afade=t=out:st=${secs(Math.max(0, len - 10))}:d=0.01`, `adelay=delays=${Math.round(o.leadMs)}:all=1`, 'apad'].join(',');
  return ['-hide_banner', '-v', 'error', '-y', '-i', src, '-af', chain, '-t', secs(o.durationMs), '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', '-fflags', '+bitexact', out];
};

interface StoryRender {
  key: string;
  /** Its place in the running order. */
  position: number;
  title: string;
  /** 1-based among the stories, in playback order. */
  index: number;
  renderId: string;
  storageKey: string;
  durationMs: number;
  scenes: { id: string; shotKey: string | null; startMs: number; endMs: number }[];
  storyboardId: string;
  voiceAssemblyId: string | null;
}

const RenderedSpec = z.looseObject({
  durationMs: z.number(),
  scenes: z.array(z.looseObject({ id: z.string(), shotKey: z.string().nullable().optional(), startMs: z.number(), endMs: z.number() })),
});

interface SegmentRow {
  id: string;
  position: number;
  role: EpisodeSegmentRole;
  segmentKey: string;
  /** The frame script's part that narrates it (its segment key when unset). */
  sceneKey: string | null;
  storyProjectId: string | null;
  animationRenderId: string | null;
  assetId: string | null;
  inputHash: string | null;
  status: string;
}

/** What a connective segment is made from, before it is hashed. */
interface Prepared {
  segment: SegmentRow;
  part: FramePart;
  role: ConnectiveRole;
  durationMs: number;
  overrides: FrameOverrides;
  unapplied: string[];
  fixes: string[];
  backdrop: { set: PresenterSetName; imageAssetId: string; storageKey: string } | { still: { renderId: string; atMs: number; storyKey: string } };
  lowerThird: { kicker: string; title: string } | null;
  selection: ColdOpenSelection | null;
  spans: ReturnType<typeof coldOpenSceneSpans> | null;
  cues: PlannedMusicCue[];
  inputs: Record<string, unknown>;
  hash: string;
}

/** The frame script's part that narrates a connective segment. */
const partKeyOf = (s: Pick<SegmentRow, 'sceneKey' | 'segmentKey'>) => s.sceneKey ?? s.segmentKey;

class FrameRenderRun {
  private input!: EpisodeFrameRenderJobInput;
  private storage!: FileStorageProvider;
  private dir = '';
  private readonly width: number;
  private readonly height: number;
  private readonly rendered: string[] = [];
  private readonly skipped: string[] = [];
  private narrationSource: string | null = null;
  private narrationMock = false;
  private readonly storyFiles = new Map<string, string>();
  private readonly sets = new Map<PresenterSetName, { imageAssetId: string; storageKey: string }>();
  private library: CastLibrary | null = null;

  constructor(
    private readonly ctx: StageContext,
    private readonly deps: EpisodeFrameRenderDeps,
  ) {
    this.width = deps.width ?? 1920;
    this.height = deps.height ?? 1080;
  }

  async run(): Promise<Record<string, unknown>> {
    const { ctx } = this;
    const parsed = EpisodeFrameRenderJobInput.safeParse(ctx.job.input ?? {});
    if (!parsed.success) throw new NonRetryableError(`The frame render's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    this.input = parsed.data;
    this.storage = fileStorage(ctx.providers.storage);
    const episode = await ctx.db.episode.findUnique({ where: { id: this.input.episodeId }, include: { channel: { select: { name: true } } } });
    if (!episode || episode.frameProjectId !== ctx.project.id) throw new NonRetryableError(`Episode ${this.input.episodeId} is not this frame project's`);
    const segments: SegmentRow[] = await ctx.db.episodeSegment.findMany({ where: { episodeId: episode.id, orderVersion: this.input.orderVersion }, orderBy: { position: 'asc' } });
    if (!segments.length) throw new NonRetryableError(`Episode ${episode.id} has no running order v${this.input.orderVersion}`);
    if (segments.some((s) => s.status === 'SUPERSEDED')) throw new NonRetryableError(`Running order v${this.input.orderVersion} was superseded: nothing of it is rendered`);
    const unready = segments.filter((s) => s.role === 'STORY' && (s.status !== 'RENDERED' || !s.assetId || !s.animationRenderId));
    if (unready.length) throw new NonRetryableError(`The stories must be rendered first: ${unready.map((s) => s.segmentKey).join(', ')} ${unready.length === 1 ? 'is' : 'are'} not`);

    const guide = await projectGuide(ctx.db, ctx.project.id);
    if (!guide) throw new NonRetryableError('The frame project belongs to no channel');
    const frame = await this.loadFrame(episode.id);
    const assembly = await ctx.db.voiceAssembly.findFirst({ where: { projectId: ctx.project.id, scriptId: frame.row.id, status: 'APPROVED' }, orderBy: { createdAt: 'desc' } });
    if (!assembly || !assembly.complete) throw new NonRetryableError(`The frame's script v${frame.row.version} has no approved, complete narration`);
    const timeline = z.array(NarrationTimelineEntry).safeParse(assembly.timeline);
    if (!timeline.success) throw new NonRetryableError(`The frame's narration timeline cannot be read: ${timeline.error.issues[0]?.message ?? ''}`);
    const roles = new Map(segments.filter((s) => CONNECTIVE_ROLES.has(s.role)).map((s) => [partKeyOf(s), s.role as ConnectiveRole] as const));
    const parts = framePartsOf(frame, timeline.data, (key) => roles.get(key) ?? null);
    const missing = [...roles.keys()].filter((k) => !parts.has(k));
    if (missing.length) throw new NonRetryableError(`The frame's script has no part for ${missing.join(', ')}`);

    const brand = await this.brand(guide.channelId);
    const stories = await this.stories(segments);
    const look = renderLookOf(guide.content);
    const tracks = await eligibleTracks(ctx.db, guide);
    const renderer = await rendererVersion();
    const common = {
      version: FRAME_RENDER_VERSION,
      renderer,
      limits: RENDER_LIMITS,
      size: { width: this.width, height: this.height },
      style: look.style,
      rig: brand.rigVersion,
      voiceProfileId: assembly.profileId,
    };
    await ctx.progress(`Frame render of running order v${this.input.orderVersion}: ${roles.size} connective segment(s), narration from script v${frame.row.version}`, { episodeId: episode.id, orderVersion: this.input.orderVersion, scriptVersion: frame.row.version, assemblyId: assembly.id });

    this.dir = await mkdtemp(join(this.deps.workDir ?? tmpdir(), 'docengine-episode-frame-'));
    try {
      const pub = join(this.dir, 'public');
      let brandFetched = false;
      for (const segment of segments) {
        const role = CONNECTIVE_ROLES.has(segment.role) ? roles.get(partKeyOf(segment)) : undefined;
        if (!role) continue;
        const part = parts.get(partKeyOf(segment))!;
        const prepared = await this.prepare(segment, role, part, { common, guide, episode: { theme: episode.theme, channelName: episode.channel.name }, stories, tracks });
        if (segment.inputHash === prepared.hash && segment.assetId && segment.status === 'RENDERED' && (await ctx.db.mediaAsset.count({ where: { id: segment.assetId } }))) {
          this.skipped.push(segment.segmentKey);
          await ctx.progress(`${segment.segmentKey}: unchanged, not rendered again`, { segmentKey: segment.segmentKey, inputHash: prepared.hash, reused: true });
          continue;
        }
        if (!brandFetched) {
          await this.fetchBrand(brand, pub);
          brandFetched = true;
        }
        try {
          const done = await this.renderSegment(prepared, { pub, style: look.style, assemblyId: assembly.id, stories, tracks, episodeId: episode.id });
          if (!done) return this.summary(episode.id, true);
        } catch (err) {
          const final = !isRetryable(err) || ctx.job.attempts >= ctx.job.maxAttempts;
          if (final) await ctx.db.episodeSegment.updateMany({ where: { id: segment.id, status: { not: 'SUPERSEDED' } }, data: { status: 'FAILED', error: err instanceof Error ? err.message.slice(0, 2000) : String(err) } });
          throw err;
        }
      }
      return this.summary(episode.id, false);
    } finally {
      await removeDir(this.dir);
    }
  }

  private summary(episodeId: string, superseded: boolean) {
    const line = `Frame render of order v${this.input.orderVersion}: ${this.rendered.length} rendered (${this.rendered.join(', ') || 'none'}), ${this.skipped.length} unchanged${superseded ? '; stopped: the order was superseded' : ''}`;
    this.ctx.logger.info({ rendered: this.rendered, skipped: this.skipped }, line);
    return { episodeId, orderVersion: this.input.orderVersion, rendered: this.rendered, skipped: this.skipped, superseded };
  }

  /** The newest approved frame script written for this order. */
  private async loadFrame(episodeId: string): Promise<LoadedFrame> {
    const rows = await this.ctx.db.script.findMany({ where: { projectId: this.ctx.project.id, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, content: true } });
    for (const row of rows) {
      const meta = EpisodeScriptMeta.safeParse((row.content as { episode?: unknown } | null)?.episode);
      if (!meta.success || meta.data.episodeId !== episodeId || meta.data.orderVersion !== this.input.orderVersion) continue;
      const loaded = await loadFrameById(this.ctx.db, row.id);
      if (loaded) return loaded;
    }
    throw new NonRetryableError(`The frame has no approved script for running order v${this.input.orderVersion}`);
  }

  /** The presenter's vector set and the sting's wordmark from the channel's brand registry, and their version (checksums). */
  private async brand(channelId: string) {
    const registry = await channelBrandAssets(this.ctx.db, channelId);
    let mascot;
    try {
      mascot = presenterMascotAssets(registry);
    } catch (err) {
      if (err instanceof BrandRegistryError) throw new NonRetryableError(err.message);
      throw err;
    }
    const files: { path: string; ref: { assetId: string; storageKey: string; awaitingApproval: boolean } }[] = [
      { path: 'mascot_front.svg', ref: mascot.master },
      ...Object.entries(mascot.heads).map(([e, ref]) => ({ path: `heads/head_${e}.svg`, ref })),
      ...Object.entries(mascot.poses).map(([p, ref]) => ({ path: `poses/pose_${p}.svg`, ref })),
      ...Object.entries(mascot.mouths).map(([k, ref]) => ({ path: `mouths/${k}.svg`, ref })),
    ];
    const awaiting = files.filter((f) => f.ref.awaitingApproval);
    if (awaiting.length) throw new NonRetryableError(`The presenter's files ${awaiting.map((f) => f.path).join(', ')} await the owner's approval: they are not used as approved art`);
    const logo: RegisteredBrandAsset | undefined = STING_LOGO_ROLES.map((r) => registry.get(r)).find((a) => !!a && !a.awaitingApproval);
    if (!logo) throw new NonRetryableError(`The brand registry has no approved outlined wordmark for the logo sting (${STING_LOGO_ROLES.join(' or ')})`);
    const checksum = (assetId: string) => [...registry.values()].find((a) => a.assetId === assetId)?.checksumSha256 ?? assetId;
    const rigVersion = hashOf({ files: files.map((f) => [f.path, checksum(f.ref.assetId)]).sort(), logo: logo.checksumSha256 ?? logo.assetId });
    return { files, logo, rigVersion };
  }

  private async fetchBrand(brand: Awaited<ReturnType<FrameRenderRun['brand']>>, pub: string) {
    for (const f of brand.files) await this.storage.getToFile(f.ref.storageKey, join(pub, FRAME_PUBLIC.mascotDir, f.path), { signal: this.ctx.signal });
    await this.storage.getToFile(brand.logo.storageKey, join(pub, FRAME_PUBLIC.logo), { signal: this.ctx.signal });
  }

  /** Every story of the order with its member render: where its file is, its scenes on the render's clock. */
  private async stories(segments: readonly SegmentRow[]): Promise<StoryRender[]> {
    const out: StoryRender[] = [];
    const storySegments = segments.filter((s) => s.role === 'STORY');
    for (const [i, s] of storySegments.entries()) {
      const render = await this.ctx.db.animationRender.findUnique({ where: { id: s.animationRenderId! }, include: { asset: { select: { storageKey: true } }, project: { select: { title: true } } } });
      if (!render?.asset) throw new NonRetryableError(`${s.segmentKey}'s render ${s.animationRenderId} has no video`);
      const spec = RenderedSpec.safeParse(render.spec);
      if (!spec.success) throw new NonRetryableError(`${s.segmentKey}'s render ${render.id} has no readable spec`);
      out.push({
        key: s.segmentKey,
        position: s.position,
        title: render.project.title,
        index: i + 1,
        renderId: render.id,
        storageKey: render.asset.storageKey,
        durationMs: spec.data.durationMs,
        scenes: spec.data.scenes.map((x) => ({ id: x.id, shotKey: x.shotKey ?? null, startMs: x.startMs, endMs: x.endMs })),
        storyboardId: render.storyboardId,
        voiceAssemblyId: render.voiceAssemblyId,
      });
    }
    return out;
  }

  /** The stories as the cold open's selection reads them: their shots on the render's clock, claims and spoiler flags. */
  private async coldOpenStories(stories: readonly StoryRender[]): Promise<ColdOpenStory[]> {
    const out: ColdOpenStory[] = [];
    for (const s of stories) {
      const shots = await this.ctx.db.shot.findMany({
        where: { storyboardId: s.storyboardId, shotKey: { not: null } },
        orderBy: { sortOrder: 'asc' },
        select: { shotKey: true, startMs: true, endMs: true, claims: { select: { claim: { select: { claimKey: true } } } } },
      });
      const narrationMs = s.voiceAssemblyId ? ((await this.ctx.db.voiceAssembly.findUnique({ where: { id: s.voiceAssemblyId }, select: { totalDurationMs: true } }))?.totalDurationMs ?? null) : null;
      const timed = shots.filter((x) => x.startMs !== null && x.endMs !== null);
      const total = narrationMs ?? Math.max(0, ...timed.map((x) => x.endMs!));
      const spoilers = spoilerShotKeys(timed.map((x) => ({ shotKey: x.shotKey!, endMs: x.endMs! })), total);
      out.push({
        key: s.key,
        title: s.title,
        renderId: s.renderId,
        durationMs: s.durationMs,
        shots: timed.flatMap((x) => {
          const scenes = s.scenes.filter((sc) => sc.shotKey === x.shotKey);
          if (!scenes.length) return [];
          return [{ shotKey: x.shotKey!, startMs: Math.min(...scenes.map((sc) => sc.startMs)), endMs: Math.max(...scenes.map((sc) => sc.endMs)), claimKeys: [...new Set(x.claims.map((c) => c.claim.claimKey))], spoiler: spoilers.has(x.shotKey!) }];
        }),
      });
    }
    return out;
  }

  /** A presenter set of the channel's library (painted once per channel through the cast-set pipeline). */
  private async presenterSet(name: PresenterSetName, guide: EffectiveGuide) {
    const known = this.sets.get(name);
    if (known) return known;
    const { ctx } = this;
    this.library ??= await CastLibrary.forChannel(
      { db: ctx.db, providers: ctx.providers, callProvider: ctx.callProvider.bind(ctx), projectId: ctx.project.id, signal: ctx.signal, guide, ...(this.deps.qaModel ? { qaModel: this.deps.qaModel } : {}) },
      guide.channelId,
    );
    let ensured;
    try {
      ensured = await this.library.ensureSet(PRESENTER_SETS[name]);
    } catch (err) {
      throw err instanceof Error && !isRetryable(err) ? new NonRetryableError(`The presenter set ${PRESENTER_SETS[name].key} could not be had: ${err.message}`) : err;
    }
    if (ensured.item.status === 'REJECTED' || !ensured.item.imageAssetId) throw new NonRetryableError(`The presenter set ${PRESENTER_SETS[name].key} failed its asset QA`);
    const asset = await ctx.db.mediaAsset.findUniqueOrThrow({ where: { id: ensured.item.imageAssetId }, select: { id: true, storageKey: true } });
    const set = { imageAssetId: asset.id, storageKey: asset.storageKey };
    this.sets.set(name, set);
    return set;
  }

  private async prepare(
    segment: SegmentRow,
    role: ConnectiveRole,
    part: FramePart,
    a: { common: Record<string, unknown>; guide: EffectiveGuide; episode: { theme: string; channelName: string }; stories: StoryRender[]; tracks: Awaited<ReturnType<typeof eligibleTracks>> },
  ): Promise<Prepared> {
    const fixes = this.input.fixes?.[segment.segmentKey] ?? [];
    const { overrides, unapplied } = parseFrameFixes(fixes);
    const lead = CONNECTIVE_TIMING.leadMs;
    const rel = (ms: number) => ms - part.startMs;
    let durationMs: number;
    let selection: ColdOpenSelection | null = null;
    let spans: Prepared['spans'] = null;
    let lowerThird: Prepared['lowerThird'] = null;
    let backdrop: Prepared['backdrop'];
    if (role === 'COLD_OPEN') {
      spans = coldOpenSceneSpans(part);
      durationMs = spans.closer.endMs;
      const claimsOf = new Map(part.blocks.map((b) => [b.key, b.claimKeys] as const));
      selection = selectColdOpenClips(coldOpenScenesOf(spans.spans, (k) => claimsOf.get(k) ?? []), await this.coldOpenStories(a.stories));
      const name = backdropSetOf(role, overrides)!;
      backdrop = { set: name, ...(await this.presenterSet(name, a.guide)) };
    } else {
      durationMs = presenterSegmentMs(role, part);
      if (role === 'TRANSITION') {
        const next = a.stories.find((s) => s.position > segment.position);
        if (!next) throw new NonRetryableError(`${segment.segmentKey} has no story after it`);
        lowerThird = lowerThirdOf('TRANSITION', { channelName: a.episode.channelName, tagline: null, theme: a.episode.theme, story: { index: next.index, count: a.stories.length, title: next.title } });
        const name = backdropSetOf(role, overrides);
        backdrop = name ? { set: name, ...(await this.presenterSet(name, a.guide)) } : { still: { renderId: next.renderId, atMs: firstShotMidMs(next.scenes), storyKey: next.key } };
      } else {
        lowerThird = lowerThirdOf(role, { channelName: a.episode.channelName, tagline: a.guide.content.profile.identity.tagline ?? null, theme: a.episode.theme });
        const name = backdropSetOf(role, overrides)!;
        backdrop = { set: name, ...(await this.presenterSet(name, a.guide)) };
      }
    }
    const lastWordEnd = part.words.length ? lead + rel(Math.max(...part.words.map((w) => w.endMs))) : lead + rel(part.endMs);
    const words = part.words.map((w) => ({ startMs: lead + rel(w.startMs), endMs: lead + rel(w.endMs) }));
    const plan = planMusicCues({
      scenes: connectiveCueScenes(role, durationMs, Math.min(durationMs, lastWordEnd), spans?.closer.startMs),
      words,
      profile: a.guide.content.musicTone,
      tracks: a.tracks.map((t) => ({ id: t.id, tones: t.tones, energy: t.energy, durationMs: t.durationMs, enabled: t.enabled, claimStatus: t.claimStatus })),
      options: { maxCoverage: 1, minCueMs: 1000 },
    });
    const inputs = {
      ...a.common,
      segment: { key: segment.segmentKey, role },
      narration: {
        blocks: part.blocks.map((b) => ({ key: b.key, startMs: rel(b.startMs), endMs: rel(b.endMs), presenter: b.presenter, claimKeys: b.claimKeys })),
        words: part.words.map((w) => ({ text: w.text, startMs: rel(w.startMs), endMs: rel(w.endMs) })),
        takes: part.takes.map((t) => ({ generationId: t.generationId, startMs: rel(t.startMs), endMs: rel(t.endMs) })),
        lengthMs: part.endMs - part.startMs,
      },
      backdrop: 'set' in backdrop ? { set: backdrop.set, imageAssetId: backdrop.imageAssetId } : { still: { renderId: backdrop.still.renderId, atMs: backdrop.still.atMs } },
      lowerThird,
      clips: selection ? { clips: selection.clips.map((c) => ({ sceneKey: c.sceneKey, renderId: c.renderId, shotKey: c.shotKey, inMs: c.inMs, outMs: c.outMs, title: c.storyTitle })), fallbacks: selection.fallbacks.map((f) => f.sceneKey) } : null,
      music: plan.cues.map((c) => ({ trackId: c.trackId, assetId: a.tracks.find((t) => t.id === c.trackId)?.assetId ?? null, startMs: c.startMs, endMs: c.endMs, offsetMs: c.offsetMs, fadeInMs: c.fadeInMs, fadeOutMs: c.fadeOutMs, role: c.role })),
      fixes,
    };
    return { segment, part, role, durationMs, overrides, unapplied, fixes, backdrop, lowerThird, selection, spans, cues: plan.cues, inputs, hash: hashOf(inputs) };
  }

  private async storyFile(story: Pick<StoryRender, 'renderId' | 'storageKey'>): Promise<string> {
    const known = this.storyFiles.get(story.renderId);
    if (known) return known;
    const file = join(this.dir, 'stories', `${story.renderId}.mp4`);
    await this.storage.getToFile(story.storageKey, file, { signal: this.ctx.signal });
    this.storyFiles.set(story.renderId, file);
    return file;
  }

  /** A derived file of the frame project (a cold-open clip, a transition's still), reused by its key or made and stored. */
  private async derived(o: { kind: 'VIDEO_CLIP' | 'IMAGE'; key: string; file: string; mimeType: string; ext: string; make: () => Promise<void>; metadata: Record<string, unknown> }): Promise<string> {
    const { ctx } = this;
    const field = o.kind === 'VIDEO_CLIP' ? 'clipKey' : 'stillKey';
    const existing = await ctx.db.mediaAsset.findFirst({ where: { projectId: ctx.project.id, kind: o.kind, metadata: { path: [field], equals: o.key } }, orderBy: { createdAt: 'desc' }, select: { id: true, storageKey: true } });
    if (existing) {
      await this.storage.getToFile(existing.storageKey, o.file, { signal: ctx.signal });
      return existing.id;
    }
    await mkdir(dirname(o.file), { recursive: true });
    await o.make();
    const assetId = randomUUID();
    const storageKey = buildAssetKey({ projectId: ctx.project.id, kind: o.kind, assetId, ext: o.ext });
    await this.storage.putFile(storageKey, o.file, { contentType: o.mimeType, metadata: { [field]: o.key }, signal: ctx.signal });
    const size = (await stat(o.file)).size;
    await ctx.db.mediaAsset.create({
      data: {
        id: assetId,
        projectId: ctx.project.id,
        languageVersionId: ctx.job.languageVersionId,
        kind: o.kind,
        storageKey,
        mimeType: o.mimeType,
        sizeBytes: BigInt(size),
        checksumSha256: await fileSha256(o.file),
        provider: 'episode-frame-render',
        isMock: ctx.providers.storage.info.mock,
        metadata: { [field]: o.key, ...o.metadata } as Prisma.InputJsonValue,
      },
    });
    return assetId;
  }

  /** Steps 3–5 for one segment; false when the order was superseded meanwhile (nothing written). */
  private async renderSegment(p: Prepared, a: { pub: string; style: RenderStylePack; assemblyId: string; stories: StoryRender[]; tracks: Awaited<ReturnType<typeof eligibleTracks>>; episodeId: string }): Promise<boolean> {
    const { ctx } = this;
    const key = p.segment.segmentKey;
    const lead = CONNECTIVE_TIMING.leadMs;
    await ctx.progress(`${key}: rendering (${(p.durationMs / 1000).toFixed(1)} s)${p.fixes.length ? ` with ${p.fixes.length} fix(es)` : ''}`, { segmentKey: key, inputHash: p.hash });

    // The narration slice on the segment's clock, and its loudness one block per frame (the presenter's mouth).
    const narration = join(a.pub, FRAME_PUBLIC.narration(key));
    await mkdir(dirname(narration), { recursive: true });
    await runFfmpeg(sliceArgs(await this.narrationFile(a.assemblyId), narration, { startMs: p.part.startMs, endMs: p.part.endMs, leadMs: lead, durationMs: p.durationMs }), ctx.signal);
    const envelope = await meterFrames(narration, ctx.signal);

    // The backdrop.
    let backdrop: PresenterBackdrop;
    if ('set' in p.backdrop) {
      const image = FRAME_PUBLIC.backdrop(PRESENTER_SETS[p.backdrop.set].key);
      await this.storage.getToFile(p.backdrop.storageKey, join(a.pub, image), { signal: ctx.signal });
      backdrop = { image, darken: p.role === 'TRANSITION' ? TRANSITION_BACKDROP.darken : 0, blurPx: p.role === 'TRANSITION' ? TRANSITION_BACKDROP.blurPx : 0 };
    } else {
      const still = p.backdrop.still;
      const story = a.stories.find((s) => s.renderId === still.renderId)!;
      const image = FRAME_PUBLIC.still(key);
      const file = join(a.pub, image);
      await this.derived({
        kind: 'IMAGE',
        key: `${still.renderId}@${still.atMs}`,
        file,
        mimeType: 'image/png',
        ext: 'png',
        make: async () => void (await runFfmpeg(stillArgs(await this.storyFile(story), file, still.atMs), ctx.signal)),
        metadata: { role: 'transition-still', renderId: still.renderId, atMs: still.atMs, storyKey: still.storyKey },
      });
      backdrop = { image, ...TRANSITION_BACKDROP };
    }

    // The spec.
    const common = { segmentKey: key, narration: p.part, envelope, style: a.style, width: this.width, height: this.height, overrides: p.overrides };
    let built: ConnectiveSpec;
    const clipIds: string[] = [];
    if (p.role === 'COLD_OPEN') {
      const clips = new Map<string, ColdOpenSceneClip>();
      for (const c of p.selection!.clips) {
        const story = a.stories.find((s) => s.renderId === c.renderId)!;
        const video = FRAME_PUBLIC.clip(clipNameOf(c));
        const file = join(a.pub, video);
        clipIds.push(
          await this.derived({
            kind: 'VIDEO_CLIP',
            key: clipKeyOf(c),
            file,
            mimeType: 'video/mp4',
            ext: 'mp4',
            make: async () => void (await runFfmpeg(clipExtractArgs(await this.storyFile(story), file, c.inMs, c.outMs), ctx.signal)),
            metadata: { role: 'cold-open-clip', renderId: c.renderId, storyKey: c.storyKey, shotKey: c.shotKey, inMs: c.inMs, outMs: c.outMs },
          }),
        );
        clips.set(c.sceneKey, { video, inMs: 0, outMs: c.outMs - c.inMs, storyTitle: c.storyTitle });
      }
      built = buildColdOpenSpec({ ...common, clips, backdrop });
    } else {
      built = buildPresenterSpec({ ...common, role: p.role, backdrop, lowerThird: p.lowerThird });
    }
    const spec = built.spec;

    // Render (silent), mix, mux, probe.
    const silent = join(this.dir, 'out', `${key}.silent.mp4`);
    const mixed = join(this.dir, 'out', `${key}.mix.m4a`);
    const out = join(this.dir, 'out', `${key}.mp4`);
    await mkdir(dirname(silent), { recursive: true });
    const render = this.deps.render ?? renderVideo;
    const r = await render(spec, {
      outFile: silent,
      publicDir: a.pub,
      signal: ctx.signal,
      ...(this.deps.concurrency ? { concurrency: this.deps.concurrency } : {}),
      ...(this.deps.browserExecutable ? { browserExecutable: this.deps.browserExecutable } : {}),
    });
    const cues: MixCue[] = [];
    for (const c of p.cues) {
      const track = a.tracks.find((t) => t.id === c.trackId)!;
      const asset = await ctx.db.mediaAsset.findUniqueOrThrow({ where: { id: track.assetId }, select: { storageKey: true, mimeType: true } });
      const file = join(this.dir, 'music', `${track.id}.${AUDIO_EXT[asset.mimeType] ?? 'bin'}`);
      await this.storage.getToFile(asset.storageKey, file, { signal: ctx.signal });
      cues.push({ file, startMs: c.startMs, endMs: c.endMs, offsetMs: c.offsetMs, fadeInMs: c.fadeInMs, fadeOutMs: c.fadeOutMs, role: c.role, id: c.trackId });
    }
    const mix = await mixAudio({ narration, cues, words: built.words, out: mixed, durationMs: spec.durationMs, signal: ctx.signal });
    await muxVideo(silent, mixed, out, ctx.signal);
    const probe = await probeVideo(out, { width: spec.width, height: spec.height, durationMs: spec.durationMs }, ctx.signal);
    if (!probe.check?.ok) throw new Error(`${key}'s render is not what its spec asks for: ${probe.check?.problems.join('; ') ?? 'not checked'}`);

    // Store, then mark the segment (never a superseded one).
    const assetId = randomUUID();
    const storageKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
    await this.storage.putFile(storageKey, out, { contentType: 'video/mp4', metadata: { episode: a.episodeId, segment: key }, signal: ctx.signal });
    const durationMs = Math.round(probe.durationSec * 1000);
    const meta: FrameSegmentAssetMeta = {
      episodeId: a.episodeId,
      orderVersion: this.input.orderVersion,
      segmentKey: key,
      role: p.role,
      inputHash: p.hash,
      narrationOffsetMs: lead,
      words: p.part.words.map((w) => ({ text: w.text, startMs: w.startMs - p.part.startMs, endMs: w.endMs - p.part.startMs })),
    };
    const report = {
      frameRenderVersion: FRAME_RENDER_VERSION,
      voiceAssemblyId: a.assemblyId,
      narrationStartMs: p.part.startMs,
      narrationEndMs: p.part.endMs,
      specDurationMs: spec.durationMs,
      scenes: built.scenes,
      backdrop: p.inputs.backdrop,
      lowerThird: p.lowerThird,
      clips: p.selection?.clips ?? [],
      clipAssetIds: clipIds,
      fallbacks: p.selection?.fallbacks ?? [],
      fixes: p.fixes,
      unappliedFixes: p.unapplied,
      music: { cues: p.cues.map((c) => ({ trackId: c.trackId, startMs: c.startMs, endMs: c.endMs, role: c.role, tone: c.tone })), levels: mix.music, loudness: { integratedLufs: mix.loudness.integratedLufs, truePeakDb: mix.loudness.truePeakDb } },
      render: { frames: r.frames, framesPerSecond: r.framesPerSecond, renderMs: Math.round(r.renderMs), bundleMs: Math.round(r.bundleMs) },
    };
    const mock = ctx.usedMockProvider() || ctx.providers.storage.info.mock || this.narrationMock;
    const sizeBytes = BigInt((await stat(out)).size);
    const checksumSha256 = await fileSha256(out);
    const updated = await ctx.db.$transaction(async (tx) => {
      await tx.mediaAsset.create({
        data: {
          id: assetId,
          projectId: ctx.project.id,
          languageVersionId: ctx.job.languageVersionId,
          kind: 'VIDEO_CLIP',
          storageKey,
          mimeType: 'video/mp4',
          sizeBytes,
          durationMs,
          width: probe.width,
          height: probe.height,
          checksumSha256,
          provider: 'episode-frame-render',
          isMock: mock,
          metadata: { ...meta, report } as unknown as Prisma.InputJsonValue,
        },
      });
      const r = await tx.episodeSegment.updateMany({
        where: { id: p.segment.id, status: { not: 'SUPERSEDED' } },
        data: { assetId, inputHash: p.hash, durationMs, narrationOffsetMs: lead, status: 'RENDERED', error: null },
      });
      if (r.count === 0) throw new SupersededError();
      return r.count;
    }).catch((err: unknown) => {
      if (err instanceof SupersededError) return 0;
      throw err;
    });
    if (!updated) {
      await this.storage.delete(storageKey).catch(() => undefined);
      await ctx.progress(`${key}: the running order was superseded while it rendered; nothing was saved`, { segmentKey: key });
      return false;
    }
    await this.checkpoint(key, { inputHash: p.hash, assetId, durationMs });
    this.rendered.push(key);
    await ctx.progress(`${key}: rendered, ${(durationMs / 1000).toFixed(1)} s${p.selection ? `, ${p.selection.clips.length} clip(s), ${p.selection.fallbacks.length} presenter fallback(s)` : ''}${p.unapplied.length ? `; ${p.unapplied.length} fix(es) named nothing the builder changes` : ''}`, {
      segmentKey: key,
      assetId,
      inputHash: p.hash,
      unappliedFixes: p.unapplied,
    });
    return true;
  }

  /** The frame's assembled narration, written once per job. */
  private async narrationFile(assemblyId: string): Promise<string> {
    if (this.narrationSource) return this.narrationSource;
    const audio = await this.deps.narrationAudio(assemblyId);
    const file = join(this.dir, `narration-source.${AUDIO_EXT[audio.mimeType] ?? 'bin'}`);
    await writeFile(file, audio.bytes);
    this.narrationMock = audio.mock;
    this.narrationSource = file;
    return file;
  }

  /** jobs.checkpoint.segments[key]: what this job rendered (informative; the segment rows are what resumes). */
  private async checkpoint(key: string, value: { inputHash: string; assetId: string; durationMs: number }) {
    const row = await this.ctx.db.job.findUnique({ where: { id: this.ctx.job.id }, select: { checkpoint: true } });
    const saved = (row?.checkpoint && typeof row.checkpoint === 'object' && !Array.isArray(row.checkpoint) ? row.checkpoint : {}) as { segments?: Record<string, unknown> };
    await this.ctx.db.job.update({ where: { id: this.ctx.job.id }, data: { checkpoint: { ...saved, segments: { ...(saved.segments ?? {}), [key]: value } } as Prisma.InputJsonValue } });
  }
}

class SupersededError extends Error {}
