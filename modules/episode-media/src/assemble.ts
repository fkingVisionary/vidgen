import { randomUUID } from 'node:crypto';
import { mkdir, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  CAPTION_LOOK_CUE_STYLE,
  EpisodeChapter,
  EpisodeCutJobInput,
  EpisodeCutManifest,
  NarrationTimelineEntry,
  type EpisodeLoudness,
  type EpisodeManifestSegment,
  type EpisodeSegmentRole,
  type RenderCaptionWord,
} from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { NonRetryableError, isRetryable, type StageContext, type StageHandler } from '@docengine/pipeline';
import { fileStorage } from '@docengine/providers';
import {
  TARGET_STREAM,
  burnCaptions,
  scalePicture,
  shrinkPicture,
  concatFiles,
  countFrames,
  episodeChapters,
  episodeCues,
  masterLoudness,
  muxMaster,
  normaliseSegment,
  probeVideo,
  reencodeArgs,
  CAPTION_BURN_VERSION,
  samplesForFrames,
  segmentTimeline,
  soundAlignment,
  toSrt,
  toVtt,
  tsArgs,
  wavArgs,
  type NormalisedSegment,
  type SegmentTiming,
  type VideoTarget,
} from '@docengine/render';
import { z } from 'zod';
import { burnKeyOf, burnedParts, captionBurnOf, type CutCaptionBurn } from './caption-burn.ts';
import { WATCH_CRF, WATCH_MAX_KBPS, cutMasterOf, cutWatchOf, masterFor, masterResolutionFor, masterResolutionRecorded, masterUpscaled, type CutWatch } from './master.ts';
import { FrameSegmentAssetMeta } from './frame-render.ts';
import { ffmpegBin, fileSha256, hashOf, removeDir, run, runFfmpeg } from './tools.ts';

/**
 * EPISODE_ASSEMBLE (design §8): one cut's master, its sidecar captions and
 * its chapters, in one job, from scratch, keyed on the cut's manifest.
 *
 *  1. An earlier cut of the episode with the same manifest hash that has a
 *     master and both caption files lends them (with its chapters, loudness
 *     and length): nothing is encoded (a PACKAGE-only rejection costs none).
 *  2. Otherwise, in a fresh work directory: each segment fetched with
 *     getToFile (streamed), brought to the target stream (§8.2: stream copy
 *     to a video-only MPEG-TS, a re-encode only where it differs or the
 *     manifest's `reencode` names it), its sound as PCM of exactly its
 *     picture's length (§8.3); the pictures and the sounds joined by stream
 *     copy; one loudness pass over the joined sound; the mux; the check of
 *     the master; the captions and chapters (§8.4); the uploads with putFile
 *     under `episodes/<episode>/cuts/<cut>/<job>/`. A channel with a caption
 *     look (SW-041) has it burned over the joined picture before the mux
 *     (caption-burn.ts); its key is on the manifest, and a donor (1.) lends
 *     its master only when its key is the same.
 *  3. One conditional final write: the asset rows and the cut READY, only
 *     while the cut is still this job's and ASSEMBLING. A stale run writes no
 *     row, and deletes the files it has just uploaded.
 *
 * Nothing is uploaded before the end and nothing is checkpointed: a crash
 * costs one clean re-run. ffmpeg writes with +bitexact, so the same inputs
 * make the same bytes on the same machine. Each attempt works in a directory
 * of its own and uploads under a prefix of its own.
 *
 * A cut's status is the signal the Director keys on. A job that fails for
 * good (an error that is not retried, or its last attempt) sets its cut
 * FAILED, under the final write's guard (the cut is still this job's and
 * ASSEMBLING). A FAILED cut is never assembled again: a retry is a new cut.
 * Two cases leave a cut ASSEMBLING with a job that will not finish it, and a
 * new job that names the cut takes it over (claimCut): the job was CANCELLED,
 * or its worker died on its last attempt before it could say so.
 *
 * Every file a manifest names must be the episode's own (the frame project's
 * or one of its stories'): manifestAssets refuses any other.
 */

/** Bumped whenever the assembler changes what a master is made of: an input of the cut's manifest hash. */
export const EPISODE_ASSEMBLER_VERSION = 'episode-assemble.1';

/**
 * A cut's manifest hash (§8.6): sha256 of the assembler version and each segment's key, asset and input hash, in
 * playback order, plus the segments an ASSEMBLY fix re-encodes (when any: a forced re-encode makes another master).
 * The Director writes it on the cut; equal hashes reuse a master and its QA.
 */
export function cutManifestHash(m: { assemblerVersion: string; segments: readonly Pick<EpisodeManifestSegment, 'key' | 'assetId' | 'inputHash'>[]; reencode?: readonly string[] | undefined }): string {
  return hashOf({
    assemblerVersion: m.assemblerVersion,
    segments: m.segments.map((s) => [s.key, s.assetId, s.inputHash]),
    ...(m.reencode?.length ? { reencode: [...new Set(m.reencode)].sort() } : {}),
  });
}

/** The steps of a from-scratch assembly, in order (onStep is called after each). */
export const ASSEMBLE_STEPS = ['fetched', 'normalised', 'joined', 'mastered', 'muxed', 'captioned', 'uploaded'] as const;
export type AssembleStep = (typeof ASSEMBLE_STEPS)[number];

export interface EpisodeAssembleDeps {
  /** EPISODE_WORK_DIR: each attempt of a job works in <workDir>/<cutId>/<jobId>/a<attempt>, emptied first (default: the variable, else /var/tmp/episodes). */
  workDir?: string;
  /** The stream every segment is brought to (default TARGET_STREAM.video, 1920×1080; tests assemble smaller). */
  target?: VideoTarget;
  /** Called after each step of a from-scratch assembly (tests stop a job there). */
  onStep?: (step: AssembleStep, ctx: StageContext) => Promise<void> | void;
}

export function createEpisodeAssembleStage(deps: EpisodeAssembleDeps = {}): StageHandler & { type: 'EPISODE_ASSEMBLE' } {
  return {
    type: 'EPISODE_ASSEMBLE',
    mock: false,
    run: async (ctx) => {
      try {
        return await assemble(ctx, deps);
      } catch (err) {
        await failCut(ctx, err);
        throw err;
      }
    },
  };
}

/**
 * A failure that is final is written on the cut: FAILED, under the final write's guard (the cut is this job's and
 * ASSEMBLING), so a cut another job holds, or one already READY, is never touched. Not final: a failure the job will
 * retry, and an interruption by a shutdown (the job is handed back and runs again). An attempt that is no longer the
 * job's current one (its lock was lost and the job runs again elsewhere) does not speak for the job.
 */
async function failCut(ctx: StageContext, err: unknown): Promise<void> {
  if (ctx.signal.aborted || (isRetryable(err) && ctx.job.attempts < ctx.job.maxAttempts)) return;
  const cutId = EpisodeCutJobInput.safeParse(ctx.job.input ?? {}).data?.cutId;
  if (!cutId) return;
  try {
    const job = await ctx.db.job.findUnique({ where: { id: ctx.job.id }, select: { status: true, attempts: true } });
    if (!job || job.status !== 'RUNNING' || job.attempts !== ctx.job.attempts) return;
    const failed = await ctx.db.episodeCut.updateMany({ where: { id: cutId, assembleJobId: ctx.job.id, status: 'ASSEMBLING' }, data: { status: 'FAILED', finishedAt: new Date() } });
    if (failed.count) await ctx.progress('The assembly failed for good: its cut is FAILED', { cutId, error: err instanceof Error ? err.message.slice(0, 500) : String(err) });
  } catch {
    // The job's own error is what is reported; a cut left ASSEMBLING by a failed job is taken over by the next job that names it.
  }
}

/** What the assembly records beyond the contract's manifest fields (the manifest is a loose object): what QA's A/V and coverage checks read. */
export const CutAssemblyRecord = z.looseObject({
  jobId: z.string(),
  segments: z.array(
    z.looseObject({
      key: z.string(),
      frames: z.number(),
      /** The segment sound's own length before it was padded or cut to the picture (null: no sound). */
      audioMs: z.number().nullable(),
      /** The sound's start against the picture's first frame, when more than a frame apart. */
      soundOffsetMs: z.number().nullable(),
      reasons: z.array(z.string()),
      words: z.number(),
    }),
  ),
  concatWarnings: z.array(z.string()),
  loudness: z.looseObject({ ok: z.boolean(), problems: z.array(z.string()), ceilingDb: z.number() }),
});
export type CutAssemblyRecord = z.infer<typeof CutAssemblyRecord>;

/** A segment's caption words on its MP4's clock, from its narration (§8.4), and where the narration starts in the MP4. */
export interface SegmentNarrationWords {
  words: RenderCaptionWord[];
  narrationOffsetMs: number;
  /** A connective segment's narrated length (its part's range on the frame narration), when its render recorded it. */
  narrationMs?: number;
}

const CONNECTIVE = new Set<EpisodeSegmentRole>(['COLD_OPEN', 'INTRO', 'TRANSITION', 'CONCLUSION']);
const captionText = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 80);
const RenderReport = z.looseObject({ narrationOffsetMs: z.number().optional() });
/** What a frame part's render report says of the narration it was cut from. */
const FramePartReport = z.looseObject({ voiceAssemblyId: z.string().nullish(), narrationStartMs: z.number().optional() });

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const wordKey = (startMs: number, word: string) => `${startMs}|${word}`;

/** Where `word` stands as a whole word in `text` from `from` on (not inside a longer word), or -1. */
function findWord(text: string, word: string, from: number): number {
  for (let at = text.indexOf(word, from); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = at > 0 ? text[at - 1]! : ' ';
    const after = at + word.length < text.length ? text[at + word.length]! : ' ';
    if (!LETTER_OR_DIGIT.test(before) && !LETTER_OR_DIGIT.test(after)) return at;
  }
  return -1;
}

/**
 * The narration's words as written in their sentences, punctuation included (PILOT-DRY). The voice's timed words carry
 * none ("up" for "up,"), so an episode's captions ran its sentences together with no full stop or comma, and the cue
 * builder, which breaks a cue at a sentence end or a clause, never could. Each word takes the marks next to it up to
 * the next space or word ("“Alkmaar”,", "time—"); a mark standing alone (" — ") goes on the word before it, or on the
 * first word when none is before it; performance tags are left out. A word not found in its entry's text keeps its
 * own form. Keyed by the word's start on the timeline's clock and the word.
 */
export function punctuatedWords(entries: readonly { text: string; words: readonly { word: string; startMs: number }[] }[]): Map<string, string> {
  const out = new Map<string, string>();
  const marksOnly = (piece: string) => piece.length > 0 && !LETTER_OR_DIGIT.test(piece);
  for (const e of entries) {
    // Tags blanked in place, so every word's offset stands.
    const text = e.text.replace(/\[[^\]]*\]/g, (m) => ' '.repeat(m.length));
    const placed: { key: string; start: number; end: number }[] = [];
    let cursor = 0;
    for (const w of e.words) {
      const at = findWord(text, w.word, cursor);
      if (at < 0) continue;
      placed.push({ key: wordKey(w.startMs, w.word), start: at, end: at + w.word.length });
      cursor = at + w.word.length;
    }
    if (!placed.length) continue;
    const lead = placed.map(() => '');
    const tail = placed.map(() => '');
    for (let i = 0; i <= placed.length; i++) {
      const gap = text.slice(i === 0 ? 0 : placed[i - 1]!.end, i < placed.length ? placed[i]!.start : text.length);
      const pieces = gap.split(/\s+/);
      if (i === 0) {
        // Before the first word: everything goes on it.
        lead[0] = pieces.filter(marksOnly).join('');
      } else if (i === placed.length) {
        tail[i - 1] += pieces.filter(marksOnly).join('');
      } else if (pieces.length === 1) {
        // No space between two words ("time—and"): the marks go on the word before.
        if (marksOnly(pieces[0]!)) tail[i - 1] += pieces[0]!;
      } else {
        // The piece touching the word before, and any standing alone, go on it; the piece touching this word, on this one.
        const last = pieces.at(-1)!;
        tail[i - 1] += pieces.slice(0, -1).filter(marksOnly).join('');
        if (marksOnly(last)) lead[i] += last;
      }
    }
    placed.forEach((p, i) => out.set(p.key, `${lead[i]}${text.slice(p.start, p.end)}${tail[i]}`));
  }
  return out;
}

/**
 * A manifest segment's narration words (§8.4): a story's from its render's narration (the render's voice assembly,
 * placed at the render's narration offset), a connective segment's from its asset (the frame render records the
 * part's words and their offset).
 */
export async function segmentNarrationWords(db: Database, s: Pick<EpisodeManifestSegment, 'key' | 'role' | 'assetId'>, row?: { narrationOffsetMs: number | null } | null): Promise<SegmentNarrationWords> {
  const tidy = (ws: { text: string; startMs: number; endMs: number }[]) =>
    ws
      .map((w) => ({ text: captionText(w.text), startMs: Math.max(0, Math.round(w.startMs)), endMs: Math.max(0, Math.round(w.endMs)) }))
      .filter((w) => w.text.length > 0 && w.endMs >= w.startMs)
      .sort((a, b) => a.startMs - b.startMs);
  if (CONNECTIVE.has(s.role)) {
    const asset = await db.mediaAsset.findUnique({ where: { id: s.assetId }, select: { metadata: true } });
    const meta = FrameSegmentAssetMeta.safeParse(asset?.metadata);
    if (!meta.success) throw new NonRetryableError(`${s.key}'s asset ${s.assetId} records no narration words: render the frame again`);
    // The part's words are on its own clock: on the frame narration's they start at the part's narration start.
    const report = FramePartReport.safeParse((asset?.metadata as { report?: unknown } | null)?.report);
    const frameAssembly = report.success && report.data.voiceAssemblyId ? await db.voiceAssembly.findUnique({ where: { id: report.data.voiceAssemblyId }, select: { timeline: true } }) : null;
    const frameTimeline = z.array(NarrationTimelineEntry).safeParse(frameAssembly?.timeline);
    const marks = frameTimeline.success ? punctuatedWords(frameTimeline.data) : new Map<string, string>();
    const at = report.success ? (report.data.narrationStartMs ?? 0) : 0;
    const words = meta.data.words.map((w) => ({ ...w, text: marks.get(wordKey(w.startMs + at, w.text)) ?? w.text }));
    return { words: tidy(words), narrationOffsetMs: meta.data.narrationOffsetMs, ...(meta.data.narrationMs !== undefined ? { narrationMs: meta.data.narrationMs } : {}) };
  }
  const render = await db.animationRender.findFirst({ where: { assetId: s.assetId }, orderBy: { createdAt: 'desc' }, select: { id: true, voiceAssemblyId: true, report: true } });
  if (!render?.voiceAssemblyId) throw new NonRetryableError(`${s.key}'s asset ${s.assetId} is no render's with a narration`);
  const assembly = await db.voiceAssembly.findUnique({ where: { id: render.voiceAssemblyId }, select: { timeline: true } });
  const timeline = z.array(NarrationTimelineEntry).safeParse(assembly?.timeline);
  if (!timeline.success) throw new NonRetryableError(`${s.key}'s narration timeline cannot be read`);
  const offset = row?.narrationOffsetMs ?? RenderReport.safeParse(render.report).data?.narrationOffsetMs ?? 0;
  const marks = punctuatedWords(timeline.data);
  return { words: tidy(timeline.data.flatMap((e) => e.words.map((w) => ({ text: marks.get(wordKey(w.startMs, w.word)) ?? w.word, startMs: w.startMs, endMs: w.endMs })))), narrationOffsetMs: offset };
}

/**
 * The manifest's files, by asset id, each checked to be the episode's own: a file of the frame project or of one of
 * the order's story projects. A manifest that names a file of any other project (or of none) is refused: nothing of
 * another project, let alone another channel, is ever cut into an episode.
 */
export async function manifestAssets(
  db: Database,
  a: { frameProjectId: string; segments: readonly Pick<EpisodeManifestSegment, 'key' | 'assetId'>[]; rows: readonly { storyProjectId: string | null }[] },
): Promise<Map<string, { storageKey: string }>> {
  const own = new Set([a.frameProjectId, ...a.rows.flatMap((r) => (r.storyProjectId ? [r.storyProjectId] : []))]);
  const assets = await db.mediaAsset.findMany({ where: { id: { in: [...new Set(a.segments.map((s) => s.assetId))] } }, select: { id: true, storageKey: true, projectId: true } });
  const byId = new Map(assets.map((x) => [x.id, x]));
  for (const s of a.segments) {
    const asset = byId.get(s.assetId);
    if (!asset) throw new NonRetryableError(`${s.key}'s asset ${s.assetId} does not exist`);
    if (!asset.projectId || !own.has(asset.projectId)) throw new NonRetryableError(`${s.key}'s asset ${s.assetId} is not this episode's (it is ${asset.projectId ? 'another project' : 'no project'}'s): the manifest is refused`);
  }
  return new Map(assets.map((x) => [x.id, { storageKey: x.storageKey }]));
}

class StaleCutError extends Error {}

/** The storage prefix one job's uploads of a cut go under (the weekly sweep removes a prefix no asset row points into). */
export const cutJobPrefix = (c: { episodeId: string; cutId: string; jobId: string }) => `episodes/${c.episodeId}/cuts/${c.cutId}/${c.jobId}/`;

async function assemble(ctx: StageContext, deps: EpisodeAssembleDeps): Promise<Record<string, unknown>> {
  const parsed = EpisodeCutJobInput.safeParse(ctx.job.input ?? {});
  if (!parsed.success) throw new NonRetryableError(`The assembly's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const input = parsed.data;
  const cut = await ctx.db.episodeCut.findUnique({ where: { id: input.cutId }, include: { episode: { select: { id: true, frameProjectId: true, settings: true } } } });
  if (!cut || cut.episodeId !== input.episodeId) throw new NonRetryableError(`Cut ${input.cutId} is not episode ${input.episodeId}'s`);
  if (cut.episode.frameProjectId !== ctx.project.id) throw new NonRetryableError(`Episode ${cut.episodeId} is not this frame project's`);
  if (cut.status !== 'ASSEMBLING') {
    // Finished by this job already (it stopped after its final write): nothing to do again.
    if (cut.status === 'READY' && cut.assembleJobId === ctx.job.id) return { cutId: cut.id, version: cut.version, written: true, alreadyDone: true, durationMs: cut.durationMs };
    throw new NonRetryableError(`Cut v${cut.version} is ${cut.status}: there is nothing to assemble`);
  }
  await claimCut(ctx, cut);
  const manifest = EpisodeCutManifest.safeParse(cut.manifest);
  if (!manifest.success) throw new NonRetryableError(`Cut v${cut.version}'s manifest cannot be read: ${manifest.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);

  // The caption look burned over the whole cut, if its guide version has one (SW-041), and the resolution it is
  // mastered at (SW-055): part of what the master is.
  const target = deps.target ?? TARGET_STREAM.video;
  const burn = await captionBurnOf(ctx.db, { frameProjectId: ctx.project.id, settings: cut.episode.settings, target });
  const resolution = await masterResolutionFor(ctx.db, ctx.project.id);

  // 1. An earlier cut with the same manifest, burned the same (or neither burned) and mastered at the same resolution, lends its
  // master (and its copy to watch: an upscaled master without one, made before KI-751 or whose copy failed, lends nothing).
  const donors = await ctx.db.episodeCut.findMany({
    where: { episodeId: cut.episodeId, manifestHash: cut.manifestHash, id: { not: cut.id }, assetId: { not: null }, srtAssetId: { not: null }, vttAssetId: { not: null } },
    orderBy: { version: 'desc' },
  });
  const donor = donors.find((d) => burnKeyOf(d.manifest) === (burn?.key ?? null) && masterResolutionRecorded(d.manifest) === resolution && (!masterUpscaled(d.manifest) || cutWatchOf(d.manifest) !== null));
  if (donor) {
    const written = await finalWrite(ctx, cut.id, async () => ({
      assetId: donor.assetId,
      srtAssetId: donor.srtAssetId,
      vttAssetId: donor.vttAssetId,
      chapters: donor.chapters as Prisma.InputJsonValue,
      loudness: (donor.loudness ?? undefined) as Prisma.InputJsonValue | undefined,
      durationMs: donor.durationMs,
      manifest: { ...(donor.manifest as Record<string, unknown>), ...manifest.data, segments: (EpisodeCutManifest.safeParse(donor.manifest).data?.segments ?? manifest.data.segments), reusedFrom: { cutId: donor.id, version: donor.version } } as Prisma.InputJsonValue,
    }));
    await ctx.progress(written ? `Cut v${cut.version}: the master, captions and chapters of cut v${donor.version} (the same manifest) reused; nothing encoded` : `Cut v${cut.version} is no longer this job's: nothing was written`, { cutId: cut.id, reusedFrom: donor.id });
    return { cutId: cut.id, version: cut.version, written, reusedFrom: donor.id, durationMs: donor.durationMs };
  }

  // 2. From scratch, in a fresh work directory.
  const storage = fileStorage(ctx.providers.storage);
  // An attempt's own directory: an earlier attempt of the job that is still running (its lock lost) shares nothing with this one.
  const dir = join(deps.workDir ?? process.env.EPISODE_WORK_DIR ?? '/var/tmp/episodes', cut.id, ctx.job.id, `a${ctx.job.attempts}`);
  await removeDir(dir);
  await mkdir(dir, { recursive: true });
  const step = async (s: AssembleStep) => {
    if (deps.onStep) await deps.onStep(s, ctx);
  };
  try {
    const segs = manifest.data.segments;
    const forced = new Set(manifest.data.reencode ?? []);
    const rows = await ctx.db.episodeSegment.findMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion }, select: { segmentKey: true, narrationOffsetMs: true, storyProjectId: true } });
    const rowOf = new Map(rows.map((r) => [r.segmentKey, r]));
    await ctx.progress(`Cut v${cut.version}: assembling ${segs.length} segment(s) from scratch${forced.size ? `, re-encoding ${[...forced].join(', ')}` : ''}`, { cutId: cut.id, segments: segs.length });

    const inputs: string[] = [];
    const own = await manifestAssets(ctx.db, { frameProjectId: ctx.project.id, segments: segs, rows });
    for (const [i, s] of segs.entries()) {
      const file = join(dir, 'src', `${String(i).padStart(2, '0')}-${s.key}.mp4`);
      await storage.getToFile(own.get(s.assetId)!.storageKey, file, { signal: ctx.signal });
      inputs.push(file);
    }
    await step('fetched');

    const normalised: NormalisedSegment[] = [];
    for (const [i, s] of segs.entries()) {
      const name = `${String(i).padStart(2, '0')}-${s.key}`;
      normalised.push(forced.has(s.key) ? await reencodeSegment(inputs[i]!, join(dir, 'norm'), name, target, ctx.signal) : await normaliseSegment(inputs[i]!, join(dir, 'norm'), { name, target, signal: ctx.signal }));
    }
    const timeline: SegmentTiming[] = segmentTimeline(
      segs.map((s, i) => ({ segmentKey: s.key, role: s.role, frames: normalised[i]!.frames })),
      target.fps,
    );
    await step('normalised');

    const video = await concatFiles(
      normalised.map((n) => ({ path: n.ts, durationSec: n.frames / target.fps })),
      join(dir, 'video.txt'),
      join(dir, 'video.ts'),
      ctx.signal,
    );
    const audio = await concatFiles(
      normalised.map((n) => ({ path: n.wav })),
      join(dir, 'audio.txt'),
      join(dir, 'audio.wav'),
      ctx.signal,
    );
    await step('joined');

    const mastered = await masterLoudness(join(dir, 'audio.wav'), join(dir, 'master.m4a'), { signal: ctx.signal });
    await step('mastered');

    // The captions' words (§8.4), and the look burned over the joined picture (SW-041) before the mux, at the master's
    // size (SW-055: a 2160p master is upscaled first, so its captions are drawn at 2160p).
    const words: SegmentNarrationWords[] = [];
    for (const s of segs) words.push(await segmentNarrationWords(ctx.db, s, rowOf.get(s.key)));
    const parts = timeline.map((t, i) => ({ startMs: t.startMs, durationMs: t.durationMs, narrationOffsetMs: words[i]!.narrationOffsetMs, words: words[i]!.words }));
    const cues = episodeCues(parts);
    if (!cues.length) throw new NonRetryableError(`Cut v${cut.version} has no narration words to caption`);
    const totalMs = timeline.length ? timeline.at(-1)!.startMs + timeline.at(-1)!.durationMs : 0;
    const mastering = masterFor(target, resolution, totalMs);
    const encode = { ...(mastering.scale > 1 ? { scale: true } : {}), ...(mastering.crf !== undefined ? { crf: mastering.crf } : {}), ...(mastering.maxrateKbps !== undefined ? { maxrateKbps: mastering.maxrateKbps } : {}) };
    const size = `${mastering.video.width}×${mastering.video.height}`;
    if (mastering.note) await ctx.progress(`Cut v${cut.version}: ${mastering.note}`, { cutId: cut.id, resolution });
    let picture = join(dir, 'video.ts');
    let captionBurn: CutCaptionBurn | null = null;
    if (burn) {
      const shown = episodeCues(burnedParts(parts, segs.map((s) => s.role), burn.skipRoles), CAPTION_LOOK_CUE_STYLE);
      const burned = await burnCaptions({ input: picture, out: join(dir, 'burned.ts'), cues: shown, look: burn.look, target: mastering.video, ass: join(dir, 'captions.ass'), signal: ctx.signal, ...encode });
      picture = join(dir, 'burned.ts');
      captionBurn = { key: burn.key, version: CAPTION_BURN_VERSION, cues: shown.length, events: burned.events, ms: burned.ms, skipRoles: burn.skipRoles };
      await ctx.progress(`Cut v${cut.version}: ${shown.length} caption cue(s) burned in${mastering.scale > 1 ? ` at ${size}` : ''}, in ${(burned.ms / 1000).toFixed(1)} s`, { cutId: cut.id, captionBurn });
    } else if (mastering.scale > 1) {
      // Nothing to burn: the joined picture is upscaled alone.
      const scaled = await scalePicture({ input: picture, out: join(dir, 'scaled.ts'), target: mastering.video, signal: ctx.signal, ...(mastering.crf !== undefined ? { crf: mastering.crf } : {}), ...(mastering.maxrateKbps !== undefined ? { maxrateKbps: mastering.maxrateKbps } : {}) });
      picture = join(dir, 'scaled.ts');
      await ctx.progress(`Cut v${cut.version}: the picture upscaled to ${size}, in ${(scaled.ms / 1000).toFixed(1)} s`, { cutId: cut.id, master: cutMasterOf(mastering) });
    }
    const master = join(dir, 'master.mp4');
    await muxMaster(picture, join(dir, 'master.m4a'), master, ctx.signal);
    const probe = await probeVideo(master, { width: mastering.video.width, height: mastering.video.height, durationMs: totalMs }, ctx.signal);
    if (!probe.check?.ok) throw new NonRetryableError(`Cut v${cut.version}'s master is not what its segments make: ${probe.check?.problems.join('; ') ?? 'not checked'}`);
    // An upscaled master's copy to watch (KI-751): the master's own picture brought back to the segments' size, with its
    // sound, for the pages that play the cut on a phone. A copy that cannot be made is said and left out (the pages then
    // play the master); what is uploaded is the master either way.
    let watch: { file: string; width: number; height: number; durationMs: number } | null = null;
    if (mastering.scale > 1) {
      try {
        const shrunk = await shrinkPicture({ input: picture, out: join(dir, 'watch.ts'), target, crf: WATCH_CRF, maxrateKbps: WATCH_MAX_KBPS, signal: ctx.signal });
        const file = await muxMaster(join(dir, 'watch.ts'), join(dir, 'master.m4a'), join(dir, 'watch.mp4'), ctx.signal);
        const seen = await probeVideo(file, { width: target.width, height: target.height, durationMs: totalMs }, ctx.signal);
        if (!seen.check?.ok) throw new Error(`it is not the master at ${target.width}×${target.height}: ${seen.check?.problems.join('; ') ?? 'not checked'}`);
        watch = { file, width: seen.width, height: seen.height, durationMs: Math.round(seen.durationSec * 1000) };
        await ctx.progress(`Cut v${cut.version}: a ${target.width}×${target.height} copy to watch on a phone made, in ${(shrunk.ms / 1000).toFixed(1)} s`, { cutId: cut.id });
      } catch (err) {
        if (ctx.signal?.aborted) throw err;
        await ctx.progress(`Cut v${cut.version}: no copy to watch was made (${err instanceof Error ? err.message : String(err)}): the pages play the ${size} master`, { cutId: cut.id });
      }
    }
    await step('muxed');

    // The sidecar captions and the chapters (§8.4).
    await writeFile(join(dir, 'captions.srt'), toSrt(cues));
    await writeFile(join(dir, 'captions.vtt'), toVtt(cues));
    const titles: Record<string, string> = {};
    for (const s of segs) {
      const projectId = rowOf.get(s.key)?.storyProjectId;
      if (s.role === 'STORY' && projectId) titles[s.key] = (await ctx.db.project.findUnique({ where: { id: projectId }, select: { title: true } }))?.title ?? s.key;
    }
    const chapters = episodeChapters(timeline, titles).map((c) => EpisodeChapter.parse({ startMs: Math.round(c.startMs), title: c.title.slice(0, 100), segmentKey: c.segmentKey }));
    await step('captioned');

    // Uploads, under this attempt's own prefix (an attempt never overwrites another's files).
    const prefix = `${cutJobPrefix({ episodeId: cut.episodeId, cutId: cut.id, jobId: ctx.job.id })}a${ctx.job.attempts}`;
    const files = {
      master: { file: master, key: `${prefix}/master.mp4`, kind: 'RENDER' as const, mimeType: 'video/mp4' },
      srt: { file: join(dir, 'captions.srt'), key: `${prefix}/captions.srt`, kind: 'SUBTITLE' as const, mimeType: 'application/x-subrip' },
      vtt: { file: join(dir, 'captions.vtt'), key: `${prefix}/captions.vtt`, kind: 'SUBTITLE' as const, mimeType: 'text/vtt' },
      ...(watch ? { watch: { file: watch.file, key: `${prefix}/watch.mp4`, kind: 'RENDER' as const, mimeType: 'video/mp4' } } : {}),
    };
    for (const f of Object.values(files)) await storage.putFile(f.key, f.file, { contentType: f.mimeType, metadata: { episode: cut.episodeId, cut: cut.id, job: ctx.job.id }, signal: ctx.signal });
    await step('uploaded');

    const durationMs = Math.round(probe.durationSec * 1000);
    const loudness: EpisodeLoudness = {
      integratedLufs: mastered.loudness.integratedLufs,
      truePeakDb: mastered.loudness.truePeakDb,
      lra: mastered.loudness.lra,
      passes: mastered.passes,
      gainDb: mastered.gainDb,
    };
    const record: CutAssemblyRecord = {
      jobId: ctx.job.id,
      segments: segs.map((s, i) => ({
        key: s.key,
        frames: normalised[i]!.frames,
        audioMs: normalised[i]!.audioSec === null ? null : Math.round(normalised[i]!.audioSec! * 1000),
        soundOffsetMs: normalised[i]!.soundOffsetSec === null ? null : Math.round(normalised[i]!.soundOffsetSec! * 1000),
        reasons: normalised[i]!.reasons,
        words: words[i]!.words.length,
      })),
      concatWarnings: [...video.warnings, ...audio.warnings],
      loudness: { ok: mastered.ok, problems: mastered.problems, ceilingDb: mastered.ceilingDb },
    };
    const filled: EpisodeCutManifest = {
      ...manifest.data,
      segments: segs.map((s, i) => ({ ...s, offsetMs: timeline[i]!.startMs, durationMs: timeline[i]!.durationMs, video: normalised[i]!.video, audioGainDb: +mastered.gainDb.toFixed(2) })),
      target: { video: target, audio: TARGET_STREAM.audio },
      master: cutMasterOf(mastering),
      encoderVersion: await encoderVersion(ctx.signal),
    };
    const sized = async (f: { file: string }) => ({ size: BigInt((await stat(f.file)).size), sha: await fileSha256(f.file) });
    const meta = { master: await sized(files.master), srt: await sized(files.srt), vtt: await sized(files.vtt), watch: files.watch ? await sized(files.watch) : null };
    const ids = { master: randomUUID(), srt: randomUUID(), vtt: randomUUID(), watch: randomUUID() };
    const watchRecord: CutWatch | null = watch ? { assetId: ids.watch, width: watch.width, height: watch.height, crf: WATCH_CRF, maxrateKbps: WATCH_MAX_KBPS } : null;
    const isMock = ctx.providers.storage.info.mock;
    const written = await finalWrite(
      ctx,
      cut.id,
      async () => ({
        assetId: ids.master,
        srtAssetId: ids.srt,
        vttAssetId: ids.vtt,
        chapters: chapters as unknown as Prisma.InputJsonValue,
        loudness: loudness as unknown as Prisma.InputJsonValue,
        durationMs,
        manifest: { ...filled, assembly: record, captionBurn, ...(watchRecord ? { watch: watchRecord } : {}) } as unknown as Prisma.InputJsonValue,
      }),
      async (tx) => {
        const common = { projectId: ctx.project.id, languageVersionId: ctx.job.languageVersionId, provider: 'episode-assemble', isMock };
        await tx.mediaAsset.create({ data: { ...common, id: ids.master, kind: 'RENDER', storageKey: files.master.key, mimeType: files.master.mimeType, sizeBytes: meta.master.size, checksumSha256: meta.master.sha, durationMs, width: probe.width, height: probe.height, metadata: { episodeId: cut.episodeId, cutId: cut.id, version: cut.version, role: 'episode-master', jobId: ctx.job.id } } });
        await tx.mediaAsset.create({ data: { ...common, id: ids.srt, kind: 'SUBTITLE', storageKey: files.srt.key, mimeType: files.srt.mimeType, sizeBytes: meta.srt.size, checksumSha256: meta.srt.sha, metadata: { episodeId: cut.episodeId, cutId: cut.id, format: 'srt', cues: cues.length, jobId: ctx.job.id } } });
        await tx.mediaAsset.create({ data: { ...common, id: ids.vtt, kind: 'SUBTITLE', storageKey: files.vtt.key, mimeType: files.vtt.mimeType, sizeBytes: meta.vtt.size, checksumSha256: meta.vtt.sha, metadata: { episodeId: cut.episodeId, cutId: cut.id, format: 'vtt', cues: cues.length, jobId: ctx.job.id } } });
        if (watch && files.watch && meta.watch) await tx.mediaAsset.create({ data: { ...common, id: ids.watch, kind: 'RENDER', storageKey: files.watch.key, mimeType: files.watch.mimeType, sizeBytes: meta.watch.size, checksumSha256: meta.watch.sha, durationMs: watch.durationMs, width: watch.width, height: watch.height, metadata: { episodeId: cut.episodeId, cutId: cut.id, version: cut.version, role: 'episode-watch', masterAssetId: ids.master, crf: WATCH_CRF, maxrateKbps: WATCH_MAX_KBPS, jobId: ctx.job.id } } });
      },
    );
    // A lost write saved no row: nothing points at this attempt's uploads, so they are deleted (what cannot be is left to the sweep).
    const orphans: string[] = [];
    if (!written) for (const f of Object.values(files)) await storage.delete(f.key).catch(() => void orphans.push(f.key));
    const line = written
      ? `Cut v${cut.version} assembled: ${(durationMs / 60_000).toFixed(1)} min, ${loudness.integratedLufs.toFixed(1)} LUFS, ${cues.length} caption cue(s), ${chapters.length} chapter(s)${watch ? `, a ${watch.width}×${watch.height} copy to watch` : ''}${record.segments.some((s) => s.reasons.length) ? `; re-encoded ${record.segments.filter((s) => s.reasons.length).map((s) => s.key).join(', ')}` : ''}`
      : `Cut v${cut.version} is no longer this job's: its master was not saved, and its uploads under ${prefix}/ were deleted${orphans.length ? ` (${orphans.length} could not be: orphans)` : ''}`;
    await ctx.progress(line, { cutId: cut.id, written, ...(orphans.length ? { orphans } : {}) });
    return { cutId: cut.id, version: cut.version, written, durationMs, loudness, loudnessOk: mastered.ok, cues: cues.length, chapters: chapters.length, watch: !!watch, reencoded: record.segments.filter((s) => s.reasons.length).map((s) => s.key), concatWarnings: record.concatWarnings.length };
  } finally {
    await removeDir(dir);
    // The job's and the cut's directories go with their last attempt's (a directory another attempt still works in stays).
    await rmdir(dirname(dir))
      .then(() => rmdir(dirname(dirname(dir))))
      .catch(() => undefined);
  }
}

/**
 * The cut is this job's to write: it names this job, or no job yet (it is claimed), or a job that can no longer write
 * it (failed or cancelled: a retry that runs as a new job takes it over). A cut another live job holds is refused.
 */
async function claimCut(ctx: StageContext, cut: { id: string; version: number; assembleJobId: string | null }) {
  if (cut.assembleJobId === ctx.job.id) return;
  if (cut.assembleJobId) {
    const owner = await ctx.db.job.findUnique({ where: { id: cut.assembleJobId }, select: { status: true } });
    if (owner && owner.status !== 'FAILED' && owner.status !== 'CANCELLED') throw new NonRetryableError(`Cut v${cut.version} is job ${cut.assembleJobId}'s to assemble (${owner.status}), not this job's`);
  }
  const taken = await ctx.db.episodeCut.updateMany({ where: { id: cut.id, status: 'ASSEMBLING', assembleJobId: cut.assembleJobId }, data: { assembleJobId: ctx.job.id } });
  if (taken.count === 0) throw new NonRetryableError(`Cut v${cut.version} was taken by another job meanwhile`);
}

/**
 * The one conditional final write (§8.6): the asset rows (`before`) and the cut READY, in one transaction, only while
 * the cut is this job's and ASSEMBLING. False: a stale run, nothing written.
 */
async function finalWrite(
  ctx: StageContext,
  cutId: string,
  data: () => Promise<{ assetId: string | null; srtAssetId: string | null; vttAssetId: string | null; chapters: Prisma.InputJsonValue; loudness: Prisma.InputJsonValue | undefined; durationMs: number | null; manifest: Prisma.InputJsonValue }>,
  before?: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<boolean> {
  const d = await data();
  try {
    await ctx.db.$transaction(async (tx) => {
      if (before) await before(tx);
      const r = await tx.episodeCut.updateMany({
        where: { id: cutId, assembleJobId: ctx.job.id, status: 'ASSEMBLING' },
        data: { assetId: d.assetId, srtAssetId: d.srtAssetId, vttAssetId: d.vttAssetId, chapters: d.chapters, ...(d.loudness !== undefined ? { loudness: d.loudness } : {}), durationMs: d.durationMs, manifest: d.manifest, status: 'READY', finishedAt: new Date() },
      });
      if (r.count === 0) throw new StaleCutError();
    });
    return true;
  } catch (err) {
    if (err instanceof StaleCutError) return false;
    throw err;
  }
}

/** A segment the manifest names in `reencode` (an ASSEMBLY fix): its picture re-encoded to the target whatever it is, its sound as normaliseSegment makes it. */
async function reencodeSegment(input: string, dir: string, name: string, target: VideoTarget, signal?: AbortSignal): Promise<NormalisedSegment> {
  await mkdir(dir, { recursive: true });
  const probe = await probeVideo(input, undefined, signal);
  const picture = join(dir, `${name}.reencoded.mp4`);
  await runFfmpeg(reencodeArgs(input, picture, target), signal);
  const ts = join(dir, `${name}.ts`);
  await runFfmpeg(tsArgs(picture, ts), signal);
  const frames = await countFrames(ts, signal);
  const samples = samplesForFrames(frames, target.fps, TARGET_STREAM.audio.sampleRate);
  const audioSec = probe.hasAudio ? (probe.audioDurationSec ?? null) : null;
  const align = soundAlignment(probe, target.fps);
  const wav = join(dir, `${name}.wav`);
  await runFfmpeg(wavArgs(input, wav, { samples, hasAudio: probe.hasAudio, ...(audioSec !== null ? { audioSec } : {}), ...(align ? { align } : {}) }), signal);
  return {
    ts,
    wav,
    frames,
    samples,
    durationMs: (frames * 1000) / target.fps,
    video: 'reencode',
    reasons: ['the cut asks for it (an assembly fix)'],
    audioSec,
    soundOffsetSec: align ? +(align.audioStartSec - align.startSec).toFixed(6) : null,
    probe,
  };
}

/** ffmpeg's version line (the manifest's encoder version). */
async function encoderVersion(signal?: AbortSignal): Promise<string> {
  try {
    return (await run(ffmpegBin(), ['-hide_banner', '-version'], signal)).stdout.split('\n')[0]!.trim().slice(0, 200);
  } catch {
    return 'unknown';
  }
}
