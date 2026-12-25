import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CastLibrary, eligibleTracks, musicLevelsOf, narrationLateMs, planMusicCues, projectGuide, renderLookOf, type CueScene, type EffectiveGuide } from '@docengine/animation';
import { BrandRegistryError, brandRole, channelBrandAssets, presenterMascotAssets, type RegisteredBrandAsset } from '@docengine/channel';
import {
  AnimationPublicFile,
  AssemblyEntry,
  EpisodeFrameRenderJobInput,
  EpisodeScriptMeta,
  CastQaRecord,
  NarrationAlignment,
  NarrationTimelineEntry,
  RENDER_LIMITS,
  RenderSpec,
  assembledCharacters,
  captionLift,
  decodeMouthLevels,
  narratorMouthOffFrames,
  narratorTally,
  narratorZone,
  type ChannelNarrator,
  type EpisodeSegmentRole,
  type MusicCue as PlannedMusicCue,
  type NarratorSize,
  type NarratorSpan,
  type OpeningStyle,
  type RenderStylePack,
  type TimedCharacters,
} from '@docengine/core';
import type { CastSet, Prisma } from '@docengine/database';
import { EVENT, NonRetryableError, isRetryable, type StageContext, type StageHandler } from '@docengine/pipeline';
import { buildAssetKey, fileStorage, type FileStorageProvider } from '@docengine/providers';
import { mixAudio, muxVideo, probeVideo, renderVideo, type EffectLevelRule, type MixEffects, type MusicCue as MixCue, type MusicLevels, type RenderVideoOptions, type RenderVideoResult } from '@docengine/render';
import { loadFrameById, type LoadedFrame } from '@docengine/script';
import { z } from 'zod';
import {
  clipExtractArgs,
  clipKeyOf,
  clipNameOf,
  clipSourceOf,
  coldOpenScenesOf,
  cornerLumaArgs,
  firstShotMidMs,
  parseCornerLuma,
  selectColdOpenClips,
  spoilerShotKeys,
  stillArgs,
  type ClipSource,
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
  coldOpenHalo,
  coldOpenNarratorOf,
  coldOpenSceneSpans,
  connectiveTailMs,
  dryTailMs,
  frameRenderVersionOf,
  lowerThirdOf,
  parseFrameFixes,
  presenterSegmentMs,
  presenterSetSpec,
  type ColdOpenNarratorSettings,
  type ColdOpenSceneClip,
  type ConnectiveRole,
  type ConnectiveSpec,
  type FrameBlockTiming,
  type FrameOverrides,
  type PartNarration,
  type PresenterBackdrop,
  type PresenterSetName,
} from './presenter-spec.ts';
import { TITLE_FLASH_SOUND_CAP_USD, flashEffectRule, flashSoundsFor, openingStyleOf, storyCastOf, type FlashFile } from './frame-render-flash.ts';
import { isTitlePreviewInput, runTitlePreview } from './frame-render-preview.ts';
import { aiCallEstimateUsd, DEFAULT_FRAME_CAP_USD, fitsUnder, ledgerSpendUsd, usd } from './spend.ts';
import { TITLE_FLASH_TIMING, buildTitleFlashSpec, chooseFlashCast, chooseTitleFlashTheme, titleFlashMs, type FlashCastChoice, type TitleFlashSpec, type TitleFlashThemeChoice } from './title-flash.ts';
import { ffmpegBin, fileSha256, hashOf, meterFrames, removeDir, rendererVersion, run, runFfmpeg, secs } from './tools.ts';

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
 *
 * The narrator on screen (SW-024). A story rendered with him carries him in
 * its corner: a clip range that meets one of his windows is not cut from the
 * render's file but rendered again, on the CPU (no provider call), from the
 * render's stored spec without `narrator`, its public directory rebuilt from
 * the render's report.publicFiles, frames a..b only (renderVideo's
 * frameRange); it is stored as a clip of its own. A transition's still taken
 * where he stands is rendered again the same way (its one frame), so the
 * presenter never stands over a second one. Where the channel has a
 * narrator, the cold open draws him over its clips (buildColdOpenSpec), his
 * halo per clip from the light in his corner of it (coldOpenHalo).
 * Each segment asset records its caption words (on the narration slice's
 * clock) and its narration offset in its metadata: the assembler's captions
 * read them.
 *
 * What it may spend (design §11). The stage's only paid calls are a presenter
 * set's: a picture and its asset QA, through the cast library. Each call is
 * estimated and asked for before it is made, against two ceilings read from
 * the ledger: `maxSetCostUsd` for this job (every attempt of it), and what is
 * left of the frame project's cap (`frameCapUsd`: its reserve and grants)
 * after everything the project has spent. A call with no price, or one that
 * would pass either ceiling, is not made, and the job fails for good with the
 * set and the figures (the Director escalates: nothing is retried into a
 * spend).
 *
 * A set the library has approved costs nothing. A DRAFT set (its picture was
 * painted, its asset QA could not be made) is never painted from the start
 * again: it is used as it stands while nothing is rendered (a run that
 * renders nothing spends nothing), and before anything is rendered with it
 * its owed QA is made (CastLibrary.resumeSet). A picture that fails is painted
 * again only while the set's row counts fewer than three attempts, across
 * every run; after the last the set is REJECTED and the job fails. Only a
 * failed last attempt rejects a set: when a ceiling refuses the next picture,
 * the set stays a DRAFT with its attempts, the job fails for good, and a later
 * run with room paints the next. A picture is counted on the set's row as
 * soon as it is painted, so a run that fails before storing it does not paint
 * that attempt again.
 */

/** What one frame render (a job, every attempt of it) may spend on presenter sets, in USD: three sets at their first attempt cost a small part of it. */
export const DEFAULT_MAX_SET_COST_USD = 0.5;

export { DEFAULT_FRAME_CAP_USD };

/** A presenter set's asset QA as the ceiling counts it: the anchor and the candidate, the prompt, and the answer's limit. */
const SET_QA_TOKENS = { input: 2 * 1600 + 2500, output: 4000 } as const;

/** The cast library's refusals that no retry changes (matched by name: the library's own error classes). */
const SET_REFUSALS = new Set(['CastBudgetError', 'CastUnpricedError', 'CastRejectedError', 'CastPresenterError']);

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
  /** What one job (every attempt of it) may spend on presenter sets, in USD (default DEFAULT_MAX_SET_COST_USD). */
  maxSetCostUsd?: number;
  /**
   * The frame project's whole cap in USD (design §11.1: its reserve and its grants), as the Director's budget has it;
   * default DEFAULT_FRAME_CAP_USD, the reserve alone. No call is made that would take the project's ledger past it.
   */
  frameCapUsd?: (ctx: StageContext) => number | Promise<number>;
  /** Where the job's scratch directory is made (default: the OS temp directory). */
  workDir?: string;
  /**
   * SFX_REUSE_ACROSS_VIDEOS (default off): a title flash's sounds are kept in the shared library and found again by
   * every later flash; off, they are the frame project's own, found again only by its later renders.
   */
  sfxReuseAcrossVideos?: boolean;
}


/** The stage. A job whose input is a title preview's (the channel page's, on its sample project) is the preview (frame-render-preview.ts). */
export function createEpisodeFrameRenderStage(deps: EpisodeFrameRenderDeps): StageHandler & { type: 'EPISODE_FRAME_RENDER' } {
  return { type: 'EPISODE_FRAME_RENDER', mock: false, run: (ctx) => (isTitlePreviewInput(ctx.job.input) ? runTitlePreview(ctx, deps, ctx.job.input) : new FrameRenderRun(ctx, deps).run()) };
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
  /** The part's narrated length (its range on the frame narration): what its planned range budgets (QA's part-length check). */
  narrationMs: z.number().optional(),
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

/**
 * A part's characters on the frame narration's clock, as the voice timed them (KI-356): the takes it hears, each
 * placed where its clip starts in the assembly (assembledCharacters), the clock the part's words are on. Read only by
 * the lively mouth (a channel whose narrator's mouth is 'lively'): MOUTH_RULE reads characters too, so another
 * channel's parts keep `characters: null`. Null when none of its takes has character timings.
 */
export function framePartCharacters(part: Pick<FramePart, 'takes'>, entries: readonly Pick<AssemblyEntry, 'generationId' | 'startMs'>[], alignmentOf: (generationId: string) => Pick<NarrationAlignment, 'characters'> | null | undefined): TimedCharacters | null {
  const heard = new Set(part.takes.map((t) => t.generationId));
  return assembledCharacters(
    entries.filter((e) => heard.has(e.generationId)),
    alignmentOf,
  );
}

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
  /** The render's stored spec as written (rendered again from it, without the narrator, for a clean clip). */
  spec: unknown;
  /** Its frame rate (the spec's). */
  fps: number;
  /** The narrator's windows in it (ms on its clock); null: rendered without him. */
  narrator: { windows: NarratorSpan[] } | null;
  /** Every stored file its silent render read from its public directory (report.publicFiles); null: the report lists none. */
  publicFiles: AnimationPublicFile[] | null;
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
  fps: z.number().optional(),
  durationMs: z.number(),
  scenes: z.array(z.looseObject({ id: z.string(), shotKey: z.string().nullable().optional(), startMs: z.number(), endMs: z.number() })),
  narrator: z.looseObject({ windows: z.array(z.looseObject({ fromMs: z.number(), toMs: z.number() })) }).optional(),
});
const RenderedPublicFiles = z.looseObject({ publicFiles: z.array(AnimationPublicFile).optional() });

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
  /** A story's: where its narration starts in its render (the lead-in the segment before it joins). */
  narrationOffsetMs: number | null;
}

/** What a segment's current asset records of the fixes it was rendered with (its report). */
const StandingFixes = z.looseObject({ report: z.looseObject({ fixes: z.array(z.string()) }) });

/** What a connective segment is made from, before it is hashed. */
interface Prepared {
  segment: SegmentRow;
  part: FramePart;
  role: ConnectiveRole;
  durationMs: number;
  /** The tail after the narration (the cold open's closing beat): the role's own, or a dry join's shortened one. */
  tailMs: number;
  /** The version it is hashed and reported with (frameRenderVersionOf). */
  version: string;
  /** The cold open's: the channel's narrator, who speaks it over its clips (his height, and his scale, bleed and motion where the profile has them); null otherwise. */
  narrator: ColdOpenNarratorSettings | null;
  /** The channel's narrator talks with the lively mouth (SW-031): the presenter's and the cold open narrator's mouth (SegmentMouth). */
  lively: boolean;
  /** How each of the selection's clips is made (in its order): cut from its render, or rendered again without the narrator. */
  sources: ClipSource[];
  overrides: FrameOverrides;
  unapplied: string[];
  fixes: string[];
  /** A transition's still: `clean` names the frame of the story's render to render again without its narrator, where he stands at atMs. A title flash has none (its own stage). */
  backdrop: { set: PresenterSetName; imageAssetId: string; storageKey: string } | { still: { renderId: string; atMs: number; storyKey: string; clean?: [number, number] } } | { flash: true };
  lowerThird: { kicker: string; title: string } | null;
  selection: ColdOpenSelection | null;
  spans: ReturnType<typeof coldOpenSceneSpans> | null;
  cues: PlannedMusicCue[];
  /** The cold open as a title flash (its format part's style TITLE_FLASH): its theme, its cast and the files they read; null otherwise. */
  flash: PreparedFlash | null;
  inputs: Record<string, unknown>;
  hash: string;
}

/** A title flash before it is hashed: the theme and the cast chosen (each recorded in the report), the files they read. */
interface PreparedFlash {
  theme: TitleFlashThemeChoice;
  cast: FlashCastChoice;
  /** The cast's sprites by their path in the public directory. */
  files: Map<string, FlashFile>;
}

/** A connective segment's built spec: a presenter or cold-open spec, or a title flash's (its one scene). */
type SegmentSpec = Omit<ConnectiveSpec, 'scenes'> & { scenes: (Omit<ConnectiveSpec['scenes'][number], 'template'> & { template: ConnectiveSpec['scenes'][number]['template'] | 'title-flash' })[] };

/** A part's narration as a segment's hash records it, on the part's own clock. */
const narrationInputs = (part: FramePart) => {
  const rel = (ms: number) => ms - part.startMs;
  return {
    blocks: part.blocks.map((b) => ({ key: b.key, startMs: rel(b.startMs), endMs: rel(b.endMs), presenter: b.presenter, claimKeys: b.claimKeys })),
    words: part.words.map((w) => ({ text: w.text, startMs: rel(w.startMs), endMs: rel(w.endMs) })),
    takes: part.takes.map((t) => ({ generationId: t.generationId, startMs: rel(t.startMs), endMs: rel(t.endMs) })),
    lengthMs: part.endMs - part.startMs,
  };
};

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
  /** How long after its timings' clock the frame narration is heard (narrationLateMs of its file): the lively mouth's shift. */
  private narrationLate = 0;
  /** The channel's narrator talks with the lively mouth (SW-031). */
  private lively = false;
  private readonly storyFiles = new Map<string, string>();
  private readonly sets = new Map<PresenterSetName, { imageAssetId: string; storageKey: string }>();
  /** The DRAFT sets used as they stand so far: their asset QA is owed before anything is rendered with them (settleSets). */
  private readonly owed = new Set<PresenterSetName>();
  /** The sets used unchecked in this run, and why their asset QA could not be made. */
  private readonly unchecked = new Map<PresenterSetName, string>();
  private library: CastLibrary | null = null;
  /** Why the last paid call of a presenter set was not made (fitsSet). */
  private refusal: string | null = null;
  /** The fixes each segment's current asset was rendered with, by segment row (fixesOf). */
  private readonly standing = new Map<string, string[]>();
  /** A story render's public directory, rebuilt from its report's publicFiles, by render id (memberPublicDir). */
  private readonly memberDirs = new Map<string, string>();
  /** The stories' casts as the library holds them, read once for a title flash (storyCastOf). */
  private flashCast: Awaited<ReturnType<typeof storyCastOf>> | null = null;
  /** A title flash's sound levels: the channel profile's `sfx` figures, or the flash's own (flashEffectRule). */
  private flashRule: EffectLevelRule = flashEffectRule(null);
  /** What this run asked to spend on a title flash's sounds (USD). */
  private flashSoundUsd = 0;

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
    // The lively mouth (SW-031) reads the voice's characters (KI-356): each part's, from its takes as they are stored.
    this.lively = guide.content.profile.visual.narrator?.mouth === 'lively';
    if (this.lively) await this.withCharacters(parts, assembly.entries);

    const brand = await this.brand(guide.channelId);
    const stories = await this.stories(segments);
    // How the episode opens (SW-033): its COLD_OPEN part's style in the format it was pitched with; absent, the teaser.
    const opening = openingStyleOf(episode.settings);
    this.flashRule = flashEffectRule(guide.content.profile.sfx);
    const look = renderLookOf(guide.content);
    // The episode's captions are burned in its caption look (SW-041): the lower thirds sit above their band (in every segment's hash).
    const captionLiftShare = look.captionLook ? captionLift(look.captionLook) : undefined;
    const tracks = await eligibleTracks(ctx.db, guide);
    // The renderer's version is an input of every segment's hash: a hash without it would skip a segment a new renderer draws differently.
    const renderer = await rendererVersion();
    if (!renderer) throw new NonRetryableError("The renderer's version cannot be read (the render package's dependencies): no segment is hashed without it");
    // The version is each segment's own (frameRenderVersionOf): prepare adds it.
    const common = {
      renderer,
      limits: RENDER_LIMITS,
      size: { width: this.width, height: this.height },
      style: look.style,
      ...(captionLiftShare !== undefined ? { captionLift: captionLiftShare } : {}),
      rig: brand.rigVersion,
      voiceProfileId: assembly.profileId,
    };
    await ctx.progress(`Frame render of running order v${this.input.orderVersion}: ${roles.size} connective segment(s), narration from script v${frame.row.version}`, { episodeId: episode.id, orderVersion: this.input.orderVersion, scriptVersion: frame.row.version, assemblyId: assembly.id });

    this.dir = await mkdtemp(join(this.deps.workDir ?? tmpdir(), 'docengine-episode-frame-'));
    try {
      const pub = join(this.dir, 'public');
      const connective = segments.flatMap((segment) => {
        const role = CONNECTIVE_ROLES.has(segment.role) ? roles.get(partKeyOf(segment)) : undefined;
        return role ? [{ segment, role, part: parts.get(partKeyOf(segment))! }] : [];
      });
      // The lead-in of the segment that follows each one (none after the last): a connective segment's own, a story's as its render recorded it.
      const nextLeadMs = (segment: SegmentRow): number | null => {
        const next = segments.find((s) => s.position > segment.position);
        if (!next) return null;
        return CONNECTIVE_ROLES.has(next.role) ? CONNECTIVE_TIMING.leadMs : Math.max(0, next.narrationOffsetMs ?? CONNECTIVE_TIMING.leadMs);
      };
      const prepareAll = async () => {
        const out: Prepared[] = [];
        for (const c of connective) out.push(await this.prepare(c.segment, c.role, c.part, { common, guide, episode: { theme: episode.theme, channelName: episode.channel.name }, stories, tracks, nextLeadMs: nextLeadMs(c.segment), opening }));
        return out;
      };
      const unchanged = async ({ segment, hash }: Prepared) => segment.inputHash === hash && !!segment.assetId && segment.status === 'RENDERED' && (await ctx.db.mediaAsset.count({ where: { id: segment.assetId } })) > 0;
      let all = await prepareAll();
      if (this.owed.size) {
        // A DRAFT set's owed QA is settled before anything is rendered with it, and only then: a run that renders nothing with it spends nothing.
        const needed = new Set<PresenterSetName>();
        for (const p of all) if ('set' in p.backdrop && this.owed.has(p.backdrop.set) && !(await unchanged(p))) needed.add(p.backdrop.set);
        if (needed.size) {
          await this.settleSets(needed, guide);
          all = await prepareAll();
        }
      }
      await this.resumeNote(episode.id, all, unchanged);
      let brandFetched = false;
      for (const prepared of all) {
        const segment = prepared.segment;
        if (await unchanged(prepared)) {
          this.skipped.push(segment.segmentKey);
          await ctx.progress(`${segment.segmentKey}: unchanged, not rendered again`, { segmentKey: segment.segmentKey, inputHash: prepared.hash, reused: true });
          continue;
        }
        if (!brandFetched) {
          await this.fetchBrand(brand, pub);
          brandFetched = true;
        }
        try {
          const done = await this.renderSegment(prepared, { pub, style: look.style, ...(captionLiftShare !== undefined ? { captionLift: captionLiftShare } : {}), assemblyId: assembly.id, stories, tracks, episodeId: episode.id, musicLevels: musicLevelsOf(guide.content.musicTone) });
          if (!done) return this.summary(episode.id, true);
        } catch (err) {
          // A shutdown (a deploy) hands the job back without using an attempt: the segment in hand is abandoned, never FAILED (KI-23).
          const final = !ctx.signal.aborted && (!isRetryable(err) || ctx.job.attempts >= ctx.job.maxAttempts);
          if (final) await ctx.db.episodeSegment.updateMany({ where: { id: segment.id, status: { not: 'SUPERSEDED' } }, data: { status: 'FAILED', error: err instanceof Error ? err.message.slice(0, 2000) : String(err) } });
          throw err;
        }
      }
      return this.summary(episode.id, false);
    } catch (err) {
      // A shutdown (a deploy): the next attempt carries on from the parts made and says where (KI-23).
      if (ctx.signal.aborted) await this.markInterrupted();
      throw err;
    } finally {
      await removeDir(this.dir);
    }
  }

  private summary(episodeId: string, superseded: boolean) {
    // Used before their asset QA could be made: asked for in this run without an answer, or a DRAFT nothing was rendered with.
    const uncheckedSets = [...new Set([...this.unchecked.keys(), ...this.owed])].map((name) => PRESENTER_SETS[name].key);
    const line = `Frame render of order v${this.input.orderVersion}: ${this.rendered.length} rendered (${this.rendered.join(', ') || 'none'}), ${this.skipped.length} unchanged${uncheckedSets.length ? `; used unchecked: ${uncheckedSets.join(', ')}` : ''}${superseded ? '; stopped: the order was superseded' : ''}`;
    this.ctx.logger.info({ rendered: this.rendered, skipped: this.skipped, uncheckedSets }, line);
    return { episodeId, orderVersion: this.input.orderVersion, rendered: this.rendered, skipped: this.skipped, superseded, uncheckedSets };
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
        spec: render.spec,
        fps: spec.data.fps ?? RENDER_LIMITS.fps,
        narrator: spec.data.narrator ? { windows: spec.data.narrator.windows.map((w) => ({ fromMs: w.fromMs, toMs: w.toMs })) } : null,
        publicFiles: RenderedPublicFiles.safeParse(render.report).data?.publicFiles ?? null,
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

  /**
   * Whether a paid call of a presenter set fits (the cast library asks before each): a picture is asked for together
   * with its asset QA, so nothing is painted that could not be checked. False: the call is not made, and `refusal` says
   * what it would have cost and which ceiling it would have passed.
   */
  private async fitsSet(slot: 'image' | 'ai', estimate: number | null): Promise<boolean> {
    const { ctx } = this;
    const check = aiCallEstimateUsd(ctx.providers.ai.info, this.deps.qaModel, SET_QA_TOKENS);
    if (estimate === null || check === null) {
      const unpriced = estimate === null && slot === 'image' ? `the picture has no price with ${ctx.providers.image.info.name}` : `its asset QA on ${this.deps.qaModel ?? "the AI provider's default model"} has no price with ${ctx.providers.ai.info.name}`;
      this.refusal = `${unpriced}, and a spend that cannot be bounded is never made`;
      return false;
    }
    const what = slot === 'image' ? 'a picture and its asset QA are' : 'its asset QA is';
    const ask = slot === 'image' ? estimate + check : Math.max(estimate, check);
    const ceiling = this.deps.maxSetCostUsd ?? DEFAULT_MAX_SET_COST_USD;
    const byJob = await ledgerSpendUsd(ctx.db, { projectId: ctx.project.id, jobId: ctx.job.id });
    if (!fitsUnder(byJob, ask, ceiling)) {
      this.refusal = `${what} estimated at ${usd(ask)}, and this frame render has spent ${usd(byJob)} of the ${usd(ceiling)} it may spend on presenter sets`;
      return false;
    }
    const cap = this.deps.frameCapUsd ? await this.deps.frameCapUsd(ctx) : DEFAULT_FRAME_CAP_USD;
    const spent = await ledgerSpendUsd(ctx.db, { projectId: ctx.project.id });
    if (!fitsUnder(spent, ask, cap)) {
      this.refusal = `${what} estimated at ${usd(ask)}, and the frame project has spent ${usd(spent)} of its cap of ${usd(cap)}`;
      return false;
    }
    return true;
  }

  /**
   * A presenter set of the channel's library. One the library has is used as it is, at no cost: an APPROVED one for
   * good, a DRAFT one until its owed asset QA is settled (settleSets). Any other is made through the library, under
   * the stage's ceilings.
   */
  private async presenterSet(name: PresenterSetName, guide: EffectiveGuide) {
    const known = this.sets.get(name);
    if (known) return known;
    const row = await this.ctx.db.castSet.findUnique({ where: { channelId_key: { channelId: guide.channelId, key: PRESENTER_SETS[name].key } }, select: { status: true, imageAsset: { select: { id: true, storageKey: true } } } });
    let set: { imageAssetId: string; storageKey: string };
    if (row && (row.status === 'APPROVED' || row.status === 'DRAFT')) {
      if (row.status === 'DRAFT') this.owed.add(name);
      set = { imageAssetId: row.imageAsset.id, storageKey: row.imageAsset.storageKey };
    } else set = await this.librarySet(name, guide);
    this.sets.set(name, set);
    return set;
  }

  /** DRAFT sets used so far, each taken up where it stopped: its owed asset QA made, and what follows from it (a new picture changes the hash of every segment that stands in the set). */
  private async settleSets(names: ReadonlySet<PresenterSetName>, guide: EffectiveGuide) {
    for (const name of names) {
      this.sets.set(name, await this.librarySet(name, guide));
      this.owed.delete(name);
    }
  }

  /**
   * A presenter set made, or taken up where it stopped, through the cast library (CastLibrary.resumeSet), every paid
   * call under the stage's ceilings. A set that cannot be had fails the job for good: a call that did not fit (with
   * what it would have cost), a set that failed its asset QA. A set whose QA call was made and did not answer is used
   * as it stands, and the run records it as unchecked.
   */
  private async librarySet(name: PresenterSetName, guide: EffectiveGuide) {
    const { ctx } = this;
    const key = PRESENTER_SETS[name].key;
    this.library ??= await CastLibrary.forChannel(
      {
        db: ctx.db,
        providers: ctx.providers,
        callProvider: ctx.callProvider.bind(ctx),
        projectId: ctx.project.id,
        signal: ctx.signal,
        guide,
        budget: (slot, estimate) => this.fitsSet(slot, estimate),
        ...(this.deps.qaModel ? { qaModel: this.deps.qaModel } : {}),
      },
      guide.channelId,
    );
    let item: CastSet;
    this.refusal = null;
    try {
      item = (await this.library.resumeSet(presenterSetSpec(name, guide.content.profile))).item;
    } catch (err) {
      if (err instanceof Error && err.name === 'CastBudgetError') throw new NonRetryableError(`The presenter set ${key} was not painted: ${this.refusal ?? err.message}`);
      throw err instanceof Error && (SET_REFUSALS.has(err.name) || !isRetryable(err)) ? new NonRetryableError(`The presenter set ${key} could not be had: ${err.message}`) : err;
    }
    const attempts = CastQaRecord.safeParse(item.qa).data?.attempts ?? [];
    const reasons = [...new Set(attempts.flatMap((a) => a.reasons))].slice(0, 3);
    if (item.status === 'REJECTED') throw new NonRetryableError(`The presenter set ${key} failed its asset QA${reasons.length ? `: ${reasons.join('; ')}` : ''}`);
    if (item.status !== 'APPROVED') {
      // A DRAFT whose last picture failed its QA is never shown: its next attempt did not fit, and a later run with room paints it.
      if (attempts.length && !attempts.at(-1)!.passed) {
        throw new NonRetryableError(`The presenter set ${key} failed its asset QA${reasons.length ? ` (${reasons.join('; ')})` : ''}, and attempt ${attempts.length + 1} was not painted${this.refusal ? `: ${this.refusal}` : ''}`);
      }
      if (this.refusal) throw new NonRetryableError(`The presenter set ${key}'s asset QA is owed and was not made: ${this.refusal}`);
      const why = 'its asset QA was asked for and did not answer';
      this.unchecked.set(name, why);
      await ctx.progress(`The presenter set ${key} is used unchecked: ${why}; the next run that renders with it asks again`, { set: key, status: item.status });
    } else this.unchecked.delete(name);
    const asset = await ctx.db.mediaAsset.findUniqueOrThrow({ where: { id: item.imageAssetId }, select: { id: true, storageKey: true } });
    return { imageAssetId: asset.id, storageKey: asset.storageKey };
  }

  /**
   * The fixes a segment is rendered with. They stand: a job that names fixes for the segment replaces them (an empty
   * list clears them); a job that names none for it carries over the ones its current asset was rendered with, so a
   * later job for another segment neither undoes them nor renders this one again.
   */
  private async fixesOf(segment: SegmentRow): Promise<string[]> {
    const named = this.input.fixes?.[segment.segmentKey];
    if (named) return named;
    if (!segment.assetId) return [];
    if (!this.standing.has(segment.id)) {
      const asset = await this.ctx.db.mediaAsset.findUnique({ where: { id: segment.assetId }, select: { metadata: true } });
      this.standing.set(segment.id, StandingFixes.safeParse(asset?.metadata).data?.report.fixes ?? []);
    }
    return this.standing.get(segment.id)!;
  }

  private async prepare(
    segment: SegmentRow,
    role: ConnectiveRole,
    part: FramePart,
    a: { common: Record<string, unknown>; guide: EffectiveGuide; episode: { theme: string; channelName: string }; stories: StoryRender[]; tracks: Awaited<ReturnType<typeof eligibleTracks>>; nextLeadMs: number | null; opening: OpeningStyle },
  ): Promise<Prepared> {
    const fixes = await this.fixesOf(segment);
    const { overrides, unapplied } = parseFrameFixes(fixes);
    if (role === 'COLD_OPEN' && a.opening === 'TITLE_FLASH') return this.prepareFlash(segment, part, { fixes, overrides, unapplied }, a);
    const lead = CONNECTIVE_TIMING.leadMs;
    const rel = (ms: number) => ms - part.startMs;
    const ownTailMs = connectiveTailMs(role);
    let tailMs = ownTailMs;
    let durationMs: number;
    let selection: ColdOpenSelection | null = null;
    let sources: ClipSource[] = [];
    let narrator: Prepared['narrator'] = null;
    let spans: Prepared['spans'] = null;
    let lowerThird: Prepared['lowerThird'] = null;
    let backdrop: Prepared['backdrop'];
    if (role === 'COLD_OPEN') {
      spans = coldOpenSceneSpans(part);
      durationMs = spans.closer.endMs;
      const claimsOf = new Map(part.blocks.map((b) => [b.key, b.claimKeys] as const));
      selection = selectColdOpenClips(coldOpenScenesOf(spans.spans, (k) => claimsOf.get(k) ?? []), await this.coldOpenStories(a.stories));
      // A range that meets a story's narrator is rendered again without him; the channel's narrator speaks the cold open.
      sources = selection.clips.map((c) => {
        const story = a.stories.find((s) => s.renderId === c.renderId)!;
        return clipSourceOf(c, story.narrator, story.fps);
      });
      const own = a.guide.content.profile.visual.narrator;
      narrator = own ? coldOpenNarratorOf(own) : null;
      const name = backdropSetOf(role, overrides)!;
      backdrop = { set: name, ...(await this.presenterSet(name, a.guide)) };
    } else {
      durationMs = presenterSegmentMs(role, part);
      if (role === 'TRANSITION') {
        const next = a.stories.find((s) => s.position > segment.position);
        if (!next) throw new NonRetryableError(`${segment.segmentKey} has no story after it`);
        lowerThird = lowerThirdOf('TRANSITION', { channelName: a.episode.channelName, tagline: null, theme: a.episode.theme, story: { index: next.index, count: a.stories.length, title: next.title } });
        const name = backdropSetOf(role, overrides);
        if (name) backdrop = { set: name, ...(await this.presenterSet(name, a.guide)) };
        else {
          // A still where the story's narrator stands is rendered again without him: the presenter never stands over a second one.
          const atMs = firstShotMidMs(next.scenes);
          const source = clipSourceOf({ inMs: atMs, outMs: atMs + 1000 / next.fps }, next.narrator, next.fps);
          backdrop = { still: { renderId: next.renderId, atMs, storyKey: next.key, ...(source.kind === 'clean' ? { clean: source.frameRange } : {}) } };
        }
      } else {
        lowerThird = lowerThirdOf(role, { channelName: a.episode.channelName, tagline: a.guide.content.profile.identity.tagline ?? null, theme: a.episode.theme });
        const name = backdropSetOf(role, overrides)!;
        backdrop = { set: name, ...(await this.presenterSet(name, a.guide)) };
      }
    }
    const lastWordEnd = part.words.length ? lead + rel(Math.max(...part.words.map((w) => w.endMs))) : lead + rel(part.endMs);
    const words = part.words.map((w) => ({ startMs: lead + rel(w.startMs), endMs: lead + rel(w.endMs) }));
    const planFor = (ms: number, closerStartMs?: number) =>
      planMusicCues({
        scenes: connectiveCueScenes(role, ms, Math.min(ms, lastWordEnd), closerStartMs),
        words,
        profile: a.guide.content.musicTone,
        tracks: a.tracks.map((t) => ({ id: t.id, tones: t.tones, energy: t.energy, durationMs: t.durationMs, enabled: t.enabled, claimStatus: t.claimStatus })),
        options: { maxCoverage: 1, minCueMs: 1000 },
      });
    let plan = planFor(durationMs, spans?.closer.startMs);
    // No join is dry for long: where no music runs to this segment's end, its tail is shortened until the quiet stretch
    // and the next segment's lead-in fit MAX_DRY_JOIN_MS (QA blocks a silence of 2.0 s). The cues are planned again for
    // the shorter segment, and it is checked again, as a shorter tail may lose its cue.
    for (let round = 0; a.nextLeadMs !== null && round < 3; round++) {
      const soundEndMs = Math.max(lead + rel(part.endMs), ...plan.cues.map((c) => Math.min(c.endMs, durationMs)));
      const shorter = dryTailMs({ tailMs, durationMs, soundEndMs, nextLeadMs: a.nextLeadMs });
      if (shorter === tailMs) break;
      tailMs = shorter;
      if (role === 'COLD_OPEN') {
        spans = coldOpenSceneSpans(part, tailMs);
        durationMs = spans.closer.endMs;
      } else durationMs = presenterSegmentMs(role, part, tailMs);
      plan = planFor(durationMs, spans?.closer.startMs);
    }
    // The version moves only where the picture can differ: his cold open, or a channel's lively mouth (FRAME_RENDER_VERSION); else a clip made without a story's narrator (episode-frame.3).
    const version = frameRenderVersionOf(sources.some((x) => x.kind === 'clean') || ('still' in backdrop && !!backdrop.still.clean), !!narrator || this.lively);
    const inputs = {
      ...a.common,
      version,
      segment: { key: segment.segmentKey, role },
      narration: narrationInputs(part),
      backdrop: 'set' in backdrop ? { set: backdrop.set, imageAssetId: backdrop.imageAssetId } : { still: { renderId: backdrop.still.renderId, atMs: backdrop.still.atMs, ...(backdrop.still.clean ? { clean: true } : {}) } },
      lowerThird,
      clips: selection
        ? {
            clips: selection.clips.map((c, i) => ({ sceneKey: c.sceneKey, renderId: c.renderId, shotKey: c.shotKey, inMs: c.inMs, outMs: c.outMs, title: c.storyTitle, ...(sources[i]?.kind === 'clean' ? { clean: true } : {}) })),
            fallbacks: selection.fallbacks.map((f) => f.sceneKey),
          }
        : null,
      // The channel's narrator over the cold open (his height, and his scale, bleed and motion where the profile has them: what of the profile's narrator the picture shows).
      ...(narrator ? { narrator } : {}),
      // The lively mouth (SW-031): the presenter's and his mouth follow the syllables and the voice's characters (part of the narration's takes).
      ...(this.lively ? { mouth: 'lively' } : {}),
      music: plan.cues.map((c) => ({ trackId: c.trackId, assetId: a.tracks.find((t) => t.id === c.trackId)?.assetId ?? null, startMs: c.startMs, endMs: c.endMs, offsetMs: c.offsetMs, fadeInMs: c.fadeInMs, fadeOutMs: c.fadeOutMs, role: c.role })),
      fixes,
      // A dry join's shortened tail makes another picture (a segment with its own tail hashes as before).
      ...(tailMs !== ownTailMs ? { tailMs } : {}),
    };
    return { segment, part, role, durationMs, tailMs, version, narrator, lively: this.lively, sources, overrides, unapplied, fixes, backdrop, lowerThird, selection, spans, cues: plan.cues, flash: null, inputs, hash: hashOf(inputs) };
  }

  /**
   * The cold open as a title flash (SW-033): the title's words as the narrator reads them, the stage themed to the
   * episode (chooseTitleFlashTheme on the words, the theme and the stories' titles), one or two of its stories'
   * people and props (chooseFlashCast on their casts as the library holds them: nothing is made). No clip, no
   * presenter set, no narrator, no music: its own sounds (whooshes, impacts, a sting). Always FRAME_RENDER_VERSION. Its
   * length is the flash's own (3 to 5 s): no dry-join shortening (the sting runs to its end).
   */
  private async prepareFlash(segment: SegmentRow, part: FramePart, f: { fixes: string[]; overrides: FrameOverrides; unapplied: string[] }, a: { common: Record<string, unknown>; guide: EffectiveGuide; episode: { theme: string }; stories: StoryRender[] }): Promise<Prepared> {
    const { durationMs, tailMs } = titleFlashMs(part.endMs - part.startMs);
    const theme = chooseTitleFlashTheme({ title: part.words.map((w) => w.text).join(' '), theme: a.episode.theme, stories: a.stories.map((s) => s.title) });
    this.flashCast ??= await storyCastOf(this.ctx.db, a.guide.channelId, a.stories.map((s) => ({ key: s.key, renderId: s.renderId })));
    const cast = chooseFlashCast(this.flashCast.groups, theme.key);
    const used = [...new Set([...cast.characters.flatMap((c) => [c.stand, c.run]), ...cast.props.map((p) => p.file)])].sort();
    const files = new Map(used.map((path) => [path, this.flashCast!.files.get(path)!] as const));
    const inputs = {
      ...a.common,
      version: FRAME_RENDER_VERSION,
      segment: { key: segment.segmentKey, role: 'COLD_OPEN' },
      narration: narrationInputs(part),
      // What of the episode the flash shows: its theme, its people (their standing pose) and props, the art's checksums.
      titleFlash: {
        theme: theme.key,
        characters: cast.characters.map((c) => ({ key: c.key, stand: c.standPose })),
        props: cast.props.map((p) => p.key),
        files: [...files].map(([path, file]) => [path, file.checksum]),
      },
      fixes: f.fixes,
    };
    return {
      segment,
      part,
      role: 'COLD_OPEN',
      durationMs,
      tailMs,
      version: FRAME_RENDER_VERSION,
      narrator: null,
      lively: false,
      sources: [],
      overrides: f.overrides,
      unapplied: f.unapplied,
      fixes: f.fixes,
      backdrop: { flash: true },
      lowerThird: null,
      selection: null,
      spans: null,
      cues: [],
      flash: { theme, cast, files },
      inputs,
      hash: hashOf(inputs),
    };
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
  private async renderSegment(p: Prepared, a: { pub: string; style: RenderStylePack; captionLift?: number; assemblyId: string; stories: StoryRender[]; tracks: Awaited<ReturnType<typeof eligibleTracks>>; episodeId: string; musicLevels: MusicLevels }): Promise<boolean> {
    const { ctx } = this;
    const key = p.segment.segmentKey;
    const lead = p.flash ? TITLE_FLASH_TIMING.leadMs : CONNECTIVE_TIMING.leadMs;
    await ctx.progress(`${key}: rendering (${(p.durationMs / 1000).toFixed(1)} s)${p.fixes.length ? ` with ${p.fixes.length} fix(es)` : ''}`, { segmentKey: key, inputHash: p.hash });

    // The narration slice on the segment's clock, and its loudness one block per frame (the presenter's mouth).
    const narration = join(a.pub, FRAME_PUBLIC.narration(key));
    await mkdir(dirname(narration), { recursive: true });
    await runFfmpeg(sliceArgs(await this.narrationFile(a.assemblyId), narration, { startMs: p.part.startMs, endMs: p.part.endMs, leadMs: lead, durationMs: p.durationMs }), ctx.signal);
    const envelope = await meterFrames(narration, ctx.signal);

    // The backdrop (a title flash draws its own stage).
    let backdrop: PresenterBackdrop | null = null;
    let cleanStill: { storyKey: string; renderId: string; atMs: number; frameRange: [number, number]; frames: number; renderMs: number } | null = null;
    if ('set' in p.backdrop) {
      const image = FRAME_PUBLIC.backdrop(PRESENTER_SETS[p.backdrop.set].key);
      await this.storage.getToFile(p.backdrop.storageKey, join(a.pub, image), { signal: ctx.signal });
      backdrop = { image, darken: p.role === 'TRANSITION' ? TRANSITION_BACKDROP.darken : 0, blurPx: p.role === 'TRANSITION' ? TRANSITION_BACKDROP.blurPx : 0 };
    } else if ('still' in p.backdrop) {
      const still = p.backdrop.still;
      const story = a.stories.find((s) => s.renderId === still.renderId)!;
      const image = FRAME_PUBLIC.still(key);
      const file = join(a.pub, image);
      const clean = still.clean;
      await this.derived({
        kind: 'IMAGE',
        key: `${still.renderId}@${still.atMs}${clean ? ':clean' : ''}`,
        file,
        mimeType: 'image/png',
        ext: 'png',
        make: clean
          ? async () => {
              // The one frame, rendered again without the narrator, then taken as the still.
              const frame = join(this.dir, 'out', `${key}.still-clean.mp4`);
              await mkdir(dirname(frame), { recursive: true });
              cleanStill = { storyKey: still.storyKey, renderId: still.renderId, atMs: still.atMs, frameRange: clean, ...(await this.cleanClip(story, clean, frame)) };
              await runFfmpeg(stillArgs(frame, file, 0), ctx.signal);
            }
          : async () => void (await runFfmpeg(stillArgs(await this.storyFile(story), file, still.atMs), ctx.signal)),
        metadata: { role: 'transition-still', renderId: still.renderId, atMs: still.atMs, storyKey: still.storyKey, ...(clean ? { clean: true, frameRange: clean } : {}) },
      });
      backdrop = { image, ...TRANSITION_BACKDROP };
    }

    // The spec.
    // The lively mouth is timed on the narration as heard: a joined MP3 is heard its priming late (narrationLateMs, as a story's is).
    const common = { segmentKey: key, narration: p.part, envelope, style: a.style, width: this.width, height: this.height, overrides: p.overrides, tailMs: p.tailMs, mouth: p.lively ? { lateMs: this.narrationLate } : null, ...(a.captionLift !== undefined ? { captionLift: a.captionLift } : {}) };
    let built: SegmentSpec;
    let flash: TitleFlashSpec | null = null;
    const clipIds: string[] = [];
    const cleanClips: { storyKey: string; renderId: string; inMs: number; outMs: number; frameRange: [number, number]; frames: number; renderMs: number }[] = [];
    if (p.flash) {
      for (const [path, file] of p.flash.files) await this.storage.getToFile(file.storageKey, join(a.pub, path), { signal: ctx.signal });
      flash = buildTitleFlashSpec({
        segmentKey: key,
        words: p.part.words.map((w) => ({ text: w.text, startMs: w.startMs - p.part.startMs, endMs: w.endMs - p.part.startMs })),
        narrationMs: p.part.endMs - p.part.startMs,
        // Each word lands as it is heard: a joined MP3 is heard its priming late (narrationLateMs).
        lateMs: this.narrationLate,
        theme: p.flash.theme.key,
        cast: p.flash.cast,
        style: a.style,
        width: this.width,
        height: this.height,
        narrationFile: FRAME_PUBLIC.narration(key),
      });
      built = { spec: flash.spec, durationMs: flash.durationMs, offsetMs: flash.offsetMs, words: flash.words, scenes: [{ id: key, template: 'title-flash', startMs: 0, endMs: flash.durationMs, blockKeys: p.part.blocks.map((b) => b.key) }] };
    } else if (p.role === 'COLD_OPEN') {
      const clips = new Map<string, ColdOpenSceneClip>();
      for (const [i, c] of p.selection!.clips.entries()) {
        const story = a.stories.find((s) => s.renderId === c.renderId)!;
        const source = p.sources[i] ?? { kind: 'cut' };
        const video = FRAME_PUBLIC.clip(clipNameOf(c, source));
        const file = join(a.pub, video);
        clipIds.push(
          await this.derived({
            kind: 'VIDEO_CLIP',
            key: clipKeyOf(c, source),
            file,
            mimeType: 'video/mp4',
            ext: 'mp4',
            make:
              source.kind === 'clean'
                ? async () => void cleanClips.push({ storyKey: c.storyKey, renderId: c.renderId, inMs: c.inMs, outMs: c.outMs, frameRange: source.frameRange, ...(await this.cleanClip(story, source.frameRange, file)) })
                : async () => void (await runFfmpeg(clipExtractArgs(await this.storyFile(story), file, c.inMs, c.outMs), ctx.signal)),
            metadata: { role: 'cold-open-clip', renderId: c.renderId, storyKey: c.storyKey, shotKey: c.shotKey, inMs: c.inMs, outMs: c.outMs, ...(source.kind === 'clean' ? { clean: true, frameRange: source.frameRange } : {}) },
          }),
        );
        // His halo over the clip: the light in his corner of it, as he will stand on it.
        const halo = p.narrator ? { halo: coldOpenHalo(await this.cornerLuma(file, p.narrator), p.narrator, this.width / this.height) } : {};
        clips.set(c.sceneKey, { video, inMs: 0, outMs: c.outMs - c.inMs, storyTitle: c.storyTitle, ...halo });
      }
      built = buildColdOpenSpec({ ...common, clips, backdrop: backdrop!, ...(p.narrator ? { narrator: p.narrator } : {}) });
    } else {
      built = buildPresenterSpec({ ...common, role: p.role, backdrop: backdrop!, lowerThird: p.lowerThird });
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
    // A title flash's sounds: a whoosh or an impact on each word (or line), the theme's sting as the people run off.
    const sounds = flash ? await this.flashSounds(flash, key, a.episodeId) : null;
    const effects: MixEffects | null = sounds?.cues.length ? { cues: sounds.cues, rule: this.flashRule } : null;
    // The voice is levelled as a story's is, by the loudness of its speech alone (levelBy): what sounds in its gaps
    // (the sting after the last word) is not counted. Counted, a segment that ends on its sting at the level a gap's
    // music has comes out with the presenter 0.4 to 1.5 dB louder than the narrator of the story beside it (2.5 dB
    // with 2.5 s of music after the last word, 4 dB with 5 s); so levelled, 0.1 dB or less.
    const mix = await mixAudio({ narration, cues, words: built.words, out: mixed, durationMs: spec.durationMs, musicLevels: a.musicLevels, levelBy: 'speech', signal: ctx.signal, ...(effects ? { effects } : {}) });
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
      narrationMs: p.part.endMs - p.part.startMs,
      words: p.part.words.map((w) => ({ text: w.text, startMs: w.startMs - p.part.startMs, endMs: w.endMs - p.part.startMs })),
    };
    const narrated = spec.narrator;
    const report = {
      frameRenderVersion: p.version,
      voiceAssemblyId: a.assemblyId,
      narrationStartMs: p.part.startMs,
      narrationEndMs: p.part.endMs,
      specDurationMs: spec.durationMs,
      scenes: built.scenes,
      backdrop: p.inputs.backdrop,
      // The title flash: its theme and why, its people and props and why, its timing (ms on the segment's clock).
      ...(p.flash && flash
        ? {
            titleFlash: {
              theme: { key: p.flash.theme.key, reason: p.flash.theme.reason, matched: p.flash.theme.matched, scores: p.flash.theme.scores },
              characters: p.flash.cast.characters.map((c) => ({ key: c.key, name: c.name, storyKey: c.storyKey, stand: c.standPose })),
              props: p.flash.cast.props.map((x) => ({ key: x.key, name: x.name, storyKey: x.storyKey })),
              castNotes: p.flash.cast.notes,
              words: flash.params.words.map((w) => ({ text: w.text, atMs: w.atMs, line: w.line, entrance: w.entrance })),
              runOffMs: flash.runOffMs,
              lateMs: this.narrationLate,
              sounds: sounds
                ? {
                    placed: sounds.placed,
                    generated: sounds.generated,
                    reused: sounds.reused,
                    missing: sounds.missing,
                    notes: sounds.notes,
                    costUsd: sounds.costUsd,
                    rule: this.flashRule,
                    // Each sound's level against the voice (the mixer's measure); null when none could be placed.
                    levels: mix.effects ? { ok: mix.effects.ok, voiceLufs: mix.effects.voiceLufs, effects: mix.effects.effects.map((e) => ({ id: e.id ?? null, ok: e.ok })) } : null,
                  }
                : null,
            },
          }
        : {}),
      // A presenter set used before its asset QA could be made (a DRAFT of the channel's library): why.
      backdropUnchecked: 'set' in p.backdrop ? (this.unchecked.get(p.backdrop.set) ?? null) : null,
      lowerThird: p.lowerThird,
      clips: p.selection?.clips ?? [],
      clipAssetIds: clipIds,
      fallbacks: p.selection?.fallbacks ?? [],
      // The fixes the segment was rendered with: they stand for later jobs that name none for it (fixesOf).
      fixes: p.fixes,
      unappliedFixes: p.unapplied,
      // The tail after the narration, and the role's own when a dry join shortened it.
      tailMs: p.tailMs,
      ...(p.tailMs !== connectiveTailMs(p.role) ? { ownTailMs: connectiveTailMs(p.role) } : {}),
      music: { cues: p.cues.map((c) => ({ trackId: c.trackId, startMs: c.startMs, endMs: c.endMs, role: c.role, tone: c.tone })), levels: mix.music, loudness: { integratedLufs: mix.loudness.integratedLufs, truePeakDb: mix.loudness.truePeakDb } },
      render: { frames: r.frames, framesPerSecond: r.framesPerSecond, renderMs: Math.round(r.renderMs), bundleMs: Math.round(r.bundleMs) },
      // The clips this job rendered again without a story's narrator (a stored one reused is not listed), and how long each took.
      ...(cleanClips.length ? { cleanClips } : {}),
      // The transition's still, rendered again without the story's narrator by this job (a stored one reused is not listed).
      ...(cleanStill ? { cleanStill } : {}),
      // The narrator over the cold open: his windows (ms on the segment's clock), his time on screen, his mouth against the words heard.
      ...(narrated
        ? {
            narrator: {
              height: narrated.height,
              ...(narrated.scale !== undefined ? { scale: narrated.scale } : {}),
              ...(narrated.bleed ? { bleed: narrated.bleed } : {}),
              ...(narrated.motion ? { living: true } : {}),
              windows: narrated.windows,
              onMs: narratorTally(narrated.windows, spec.durationMs).onMs,
              coverage: +narratorTally(narrated.windows, spec.durationMs).coverage.toFixed(4),
              mouthOffFrames: narratorMouthOffFrames(decodeMouthLevels(narrated.mouth.levels), narrated.windows, built.words, spec.fps),
            },
          }
        : {}),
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
    await ctx.progress(`${key}: rendered, ${(durationMs / 1000).toFixed(1)} s${p.selection ? `, ${p.selection.clips.length} clip(s)${cleanClips.length ? ` (${cleanClips.length} rendered again without the narrator)` : ''}, ${p.selection.fallbacks.length} presenter fallback(s)` : ''}${narrated ? `, the narrator on screen ${narrated.windows.length} time(s)` : ''}${p.unapplied.length ? `; ${p.unapplied.length} fix(es) named nothing the builder changes` : ''}`, {
      segmentKey: key,
      assetId,
      inputHash: p.hash,
      unappliedFixes: p.unapplied,
    });
    return true;
  }

  /**
   * A title flash's sounds, through the sound effects library (ensureSounds): each found again when this frame
   * project (or, with SFX_REUSE_ACROSS_VIDEOS, any video) already has it, else generated under two ceilings, the
   * flash's own (TITLE_FLASH_SOUND_CAP_USD) and what is left of the frame project's cap. A sound that
   * cannot be had is left out of the mix and said so in the report (flashSoundsFor says when it is waited for).
   */
  private async flashSounds(flash: TitleFlashSpec, key: string, episodeId: string) {
    const { ctx } = this;
    return flashSoundsFor(ctx, {
      sounds: flash.sounds,
      segmentKey: key,
      scope: { acrossVideos: this.deps.sfxReuseAcrossVideos ?? false, projectId: ctx.project.id, renderId: `title-flash:${episodeId}` },
      fits: async (usd) => {
        if (!fitsUnder(this.flashSoundUsd, usd, TITLE_FLASH_SOUND_CAP_USD)) return false;
        const cap = this.deps.frameCapUsd ? await this.deps.frameCapUsd(ctx) : DEFAULT_FRAME_CAP_USD;
        if (!fitsUnder(await ledgerSpendUsd(ctx.db, { projectId: ctx.project.id }), usd, cap)) return false;
        this.flashSoundUsd += usd;
        return true;
      },
      dir: join(this.dir, 'sfx'),
    });
  }

  /**
   * A clip rendered again without the narrator: frames a..b of a story render, from its stored spec with `narrator`
   * removed, in its own public directory (memberPublicDir). CPU only: no provider is called. Returns its frame count
   * and how long it took.
   */
  private async cleanClip(story: StoryRender, frameRange: [number, number], out: string): Promise<{ frames: number; renderMs: number }> {
    const { ctx } = this;
    const parsed = RenderSpec.safeParse(story.spec);
    if (!parsed.success) {
      const why = parsed.error.issues.slice(0, 2).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new NonRetryableError(`${story.key}'s render ${story.renderId} shows the narrator where the cold open cuts it, and its spec cannot be rendered again without him (${why})`);
    }
    const { narrator: _narrator, ...clean } = parsed.data;
    const publicDir = await this.memberPublicDir(story);
    const render = this.deps.render ?? renderVideo;
    const t0 = Date.now();
    const r = await render(clean, {
      outFile: out,
      publicDir,
      frameRange,
      signal: ctx.signal,
      ...(this.deps.concurrency ? { concurrency: this.deps.concurrency } : {}),
      ...(this.deps.browserExecutable ? { browserExecutable: this.deps.browserExecutable } : {}),
    });
    const expected = frameRange[1] - frameRange[0] + 1;
    if (r.frames !== expected) throw new Error(`${story.key}'s clip ${frameRange[0]}..${frameRange[1]} was rendered with ${r.frames} frame(s), not ${expected}`);
    return { frames: r.frames, renderMs: Math.round(Date.now() - t0) };
  }

  /** A story render's public directory, rebuilt once per job from its report's publicFiles (each to its path, from its storage key). */
  private async memberPublicDir(story: StoryRender): Promise<string> {
    const known = this.memberDirs.get(story.renderId);
    if (known) return known;
    if (!story.publicFiles?.length) throw new NonRetryableError(`${story.key}'s render ${story.renderId} shows the narrator where the cold open cuts it, but its report lists no public files: it cannot be rendered again without him (render the story again)`);
    const dir = join(this.dir, 'members', story.renderId);
    for (const f of story.publicFiles) await this.storage.getToFile(f.storageKey, join(dir, f.path), { signal: this.ctx.signal });
    this.memberDirs.set(story.renderId, dir);
    return dir;
  }

  /** A clip's mean luma inside the narrator's reserved corner (cornerLumaArgs), over every frame; null when none could be read. */
  private async cornerLuma(file: string, size: NarratorSize): Promise<number | null> {
    const { stdout } = await run(ffmpegBin(), cornerLumaArgs(file, narratorZone(size, this.width / this.height).reserved), this.ctx.signal);
    return parseCornerLuma(stdout);
  }

  /**
   * Each part's characters (framePartCharacters), from the assembly's clips and their takes' stored alignments: a take
   * whose alignment cannot be read adds none (its words still time the mouth), never a failed render.
   */
  private async withCharacters(parts: ReadonlyMap<string, FramePart>, stored: unknown): Promise<void> {
    const entries = z.array(AssemblyEntry).safeParse(stored);
    if (!entries.success) return;
    const ids = [...new Set(entries.data.map((e) => e.generationId))];
    const takes = await this.ctx.db.voiceGeneration.findMany({ where: { id: { in: ids } }, select: { id: true, alignment: true } });
    const alignments = new Map(takes.map((t) => [t.id, NarrationAlignment.safeParse(t.alignment).data ?? null]));
    for (const part of parts.values()) part.timings = { ...part.timings, characters: framePartCharacters(part, entries.data, (id) => alignments.get(id)) };
  }

  /** The frame's assembled narration, written once per job. */
  private async narrationFile(assemblyId: string): Promise<string> {
    if (this.narrationSource) return this.narrationSource;
    const audio = await this.deps.narrationAudio(assemblyId);
    const file = join(this.dir, `narration-source.${AUDIO_EXT[audio.mimeType] ?? 'bin'}`);
    await writeFile(file, audio.bytes);
    this.narrationMock = audio.mock;
    this.narrationLate = narrationLateMs(audio.bytes, audio.mimeType);
    this.narrationSource = file;
    return file;
  }

  /** This job's checkpoint as saved (an object; empty when none). */
  private async savedCheckpoint(): Promise<{ segments?: Record<string, unknown>; interrupted?: string }> {
    const row = await this.ctx.db.job.findUnique({ where: { id: this.ctx.job.id }, select: { checkpoint: true } });
    return (row?.checkpoint && typeof row.checkpoint === 'object' && !Array.isArray(row.checkpoint) ? row.checkpoint : {}) as { segments?: Record<string, unknown>; interrupted?: string };
  }

  /** jobs.checkpoint.segments[key]: what this job rendered (informative; the segment rows are what resumes). */
  private async checkpoint(key: string, value: { inputHash: string; assetId: string; durationMs: number }) {
    const saved = await this.savedCheckpoint();
    await this.ctx.db.job.update({ where: { id: this.ctx.job.id }, data: { checkpoint: { ...saved, segments: { ...(saved.segments ?? {}), [key]: value } } as Prisma.InputJsonValue } });
  }

  /**
   * jobs.checkpoint.interrupted: a shutdown stopped this attempt (KI-23). The runner hands the job back; the episode's
   * progress says it waits to carry on, and the next attempt says where it did (resumeNote). Never fails the job.
   */
  private async markInterrupted() {
    try {
      const saved = await this.savedCheckpoint();
      await this.ctx.db.job.update({ where: { id: this.ctx.job.id }, data: { checkpoint: { ...saved, interrupted: new Date().toISOString() } as Prisma.InputJsonValue } });
    } catch (err) {
      this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'could not note the shutdown on the frame render job');
    }
  }

  /**
   * After a shutdown stopped an earlier attempt: the part it carries on at, as an EPISODE_FRAME_RESUMED event the
   * episode's progress reads ("resumed at part 3 of 4 after a restart"). Said once (the note is cleared), and only when
   * parts were made and some are left; the parts made are those unchanged, which the loop skips as before.
   */
  private async resumeNote(episodeId: string, all: readonly Prepared[], unchanged: (p: Prepared) => Promise<boolean>) {
    const saved = await this.savedCheckpoint();
    if (!saved.interrupted) return;
    const { interrupted: _interrupted, ...rest } = saved;
    await this.ctx.db.job.update({ where: { id: this.ctx.job.id }, data: { checkpoint: rest as Prisma.InputJsonValue } });
    let kept = 0;
    let part: number | null = null;
    for (const [i, p] of all.entries()) {
      if (await unchanged(p)) kept++;
      else part ??= i + 1;
    }
    if (part === null || kept === 0) return;
    const message = `Resumed at part ${part} of ${all.length} after a restart (${kept} already made)`;
    const data = { episodeId, orderVersion: this.input.orderVersion, part, parts: all.length, kept };
    await this.ctx.db.projectEvent.create({ data: { projectId: this.ctx.project.id, jobId: this.ctx.job.id, type: EVENT.EPISODE_FRAME_RESUMED, message, data } });
    await this.ctx.progress(message, data);
  }
}

class SupersededError extends Error {}
