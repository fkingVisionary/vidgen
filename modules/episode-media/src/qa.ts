import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectGuide } from '@docengine/animation';
import { EpisodeCutJobInput, EpisodeCutManifest, EpisodeSettings, QaFindings, type EpisodeManifestSegment, type EpisodeSegmentRole, type QaCategory } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { NonRetryableError, type StageContext, type StageHandler } from '@docengine/pipeline';
import { fileStorage } from '@docengine/providers';
import {
  DURATION_TOLERANCE_SEC,
  FRAME_WIDTH,
  TARGET_STREAM,
  assessDetections,
  contactSheets,
  detectMaster,
  extractFrames,
  frameLabel,
  mmss,
  probeVideo,
  reencodeReasons,
  sampleFrameTimes,
  type DetectFinding,
  type SegmentTiming,
  type VideoProbe,
  type VideoTarget,
} from '@docengine/render';
import { z } from 'zod';
import { CutAssemblyRecord, segmentNarrationWords } from './assemble.ts';
import { removeDir } from './tools.ts';
import { brandRulesOf, reviewFrames, segmentMapOf, type ReviewFrame, type VisionFindingKind, type VisionReviewResult } from './vision-review.ts';

/**
 * EPISODE_QA (design §9): the independent final QA of one READY cut. The
 * deterministic checks (§9.1: ffmpeg and code) are the blocking gate; the
 * frame-sample vision review (§9.2) runs on the QA model and only its brand
 * findings block. The report (§9.3) is a QaReport of the frame project, one
 * per cut and QA version; QA never changes the cut's status, it only points
 * the cut at its report. An earlier cut with the same manifest lends its
 * report (a PACKAGE-only fix costs no QA), unless that report's vision review
 * failed: a review that did not answer is never passed on, and running QA
 * again reviews afresh.
 */

export const EPISODE_QA_VERSION = 'episode-qa.1';

/** The report's six areas (§9.3) and the QaFindings categories they are scored under. */
export const QA_AREAS = ['picture', 'sound', 'sync', 'structure', 'captions', 'visuals'] as const;
export type QaArea = (typeof QA_AREAS)[number];
export const QA_AREA_CATEGORY: Record<QaArea, QaCategory> = {
  picture: 'TECHNICAL_RENDER',
  sound: 'AUDIO_QUALITY',
  sync: 'TIMING',
  structure: 'MISSING_ASSETS',
  captions: 'SUBTITLE_ALIGNMENT',
  visuals: 'VISUAL_QUALITY',
};

/** Caption words against the narration's (§9.1): more apart than this blocks, more than the warning warns. */
export const CAPTION_WORDS_TOLERANCE = { blocking: 0.02, warning: 0.005 } as const;
/** The audio of the master against its picture (ms): one frame. A segment's own sound against its picture: blocking, warning. */
export const AV_TOLERANCE_MS = { master: 40, segmentBlocking: 250, segmentWarning: 120 } as const;
/** A connective part may run this far outside its planned range before it blocks (it warns inside it). */
export const PART_LENGTH_MARGIN = 0.25;
/** A story's floor and ceiling from the format (§3.6): minutesEach.min × 60 × 0.9, minutesEach.max × 60 × 1.1. */
export const STORY_LENGTH_FACTORS = { floor: 0.9, ceiling: 1.1 } as const;

export type EpisodeQaCheck = DetectFinding['check'] | 'duration' | 'runtime' | 'av' | 'segment-av' | 'stream' | 'coverage' | 'story-length' | 'part-length' | 'captions' | 'vision' | 'vision-review';

/** One QA finding: the QaFindings item (category, message, ref) with the measurement behind it. */
export interface EpisodeQaFinding {
  check: EpisodeQaCheck;
  area: QaArea;
  severity: 'blocking' | 'warning';
  /**
   * What a fix aims at (§9.4): a segment key; ASSEMBLY for loudness, duration, A/V, stream, coverage and caption
   * findings (with the segment, where one is named, that a re-encode would touch); QA when the vision review did not
   * answer (run QA again).
   */
  target: string;
  segmentKey?: string;
  atMs?: number;
  endMs?: number;
  detail: string;
  measured: number | null;
  threshold: number | null;
  source: 'deterministic' | 'vision';
  /** A vision finding's kind. */
  kind?: VisionFindingKind;
}

const finding = (f: Omit<EpisodeQaFinding, 'source'> & { source?: EpisodeQaFinding['source'] }): EpisodeQaFinding => ({ source: 'deterministic', ...f });
const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

// ── The deterministic checks (pure) ──────────────────────────────────────────

/** The detector's findings (black, freeze, silence, loudness, true peak, no sound) as QA findings. */
export function fromDetections(found: readonly DetectFinding[]): EpisodeQaFinding[] {
  return found.map((d) => {
    const area: QaArea = d.check === 'black' || d.check === 'black-total' || d.check === 'freeze' ? 'picture' : 'sound';
    const perSegment = d.check === 'black' || d.check === 'freeze' || d.check === 'silence';
    return finding({
      check: d.check,
      area,
      severity: d.severity,
      target: perSegment && d.segmentKey ? d.segmentKey : 'ASSEMBLY',
      ...(d.segmentKey ? { segmentKey: d.segmentKey } : {}),
      ...(d.atMs !== undefined ? { atMs: d.atMs } : {}),
      ...(d.endMs !== undefined ? { endMs: d.endMs } : {}),
      detail: d.detail,
      measured: d.measured,
      threshold: d.threshold,
    });
  });
}

/** The master is the target stream (§8.1): every property that differs blocks. */
export function streamFindings(probe: VideoProbe, target: VideoTarget): EpisodeQaFinding[] {
  const out = reencodeReasons(probe, target).map((reason) => finding({ check: 'stream', area: 'picture', severity: 'blocking', target: 'ASSEMBLY', detail: `the master's picture is not the target stream: ${reason}`, measured: null, threshold: null }));
  const a = TARGET_STREAM.audio;
  if (!probe.hasAudio) out.push(finding({ check: 'stream', area: 'sound', severity: 'blocking', target: 'ASSEMBLY', detail: 'the master has no sound stream', measured: 0, threshold: 1 }));
  else {
    if (probe.audioCodec !== a.codec) out.push(finding({ check: 'stream', area: 'sound', severity: 'blocking', target: 'ASSEMBLY', detail: `the master's sound is ${probe.audioCodec ?? 'unknown'}, not ${a.codec}`, measured: null, threshold: null }));
    if (probe.sampleRate !== a.sampleRate) out.push(finding({ check: 'stream', area: 'sound', severity: 'blocking', target: 'ASSEMBLY', detail: `the master's sound is at ${probe.sampleRate ?? '?'} Hz, not ${a.sampleRate}`, measured: probe.sampleRate, threshold: a.sampleRate }));
    if (probe.audioChannels !== undefined && probe.audioChannels !== a.channels)
      out.push(finding({ check: 'stream', area: 'sound', severity: 'blocking', target: 'ASSEMBLY', detail: `the master's sound has ${probe.audioChannels} channel(s), not ${a.channels}`, measured: probe.audioChannels, threshold: a.channels }));
  }
  return out;
}

/** The master's length against its segments' (± DURATION_TOLERANCE_SEC) and the episode's runtime window (minutes). */
export function durationFindings(masterMs: number, segmentsMs: number, runtime: { min: number; max: number } | null): EpisodeQaFinding[] {
  const out: EpisodeQaFinding[] = [];
  const off = Math.abs(masterMs - segmentsMs);
  if (off > DURATION_TOLERANCE_SEC * 1000)
    out.push(finding({ check: 'duration', area: 'structure', severity: 'blocking', target: 'ASSEMBLY', detail: `the master runs ${secs(masterMs)}, its segments ${secs(segmentsMs)}: ${secs(off)} apart`, measured: off, threshold: DURATION_TOLERANCE_SEC * 1000 }));
  if (runtime && (masterMs < runtime.min * 60_000 || masterMs > runtime.max * 60_000)) {
    const below = masterMs < runtime.min * 60_000;
    out.push(
      finding({
        check: 'runtime',
        area: 'structure',
        severity: 'blocking',
        target: 'ASSEMBLY',
        detail: `the episode runs ${mmss(masterMs)}, outside its runtime window of ${runtime.min}–${runtime.max} min`,
        measured: masterMs,
        threshold: (below ? runtime.min : runtime.max) * 60_000,
      }),
    );
  }
  return out;
}

/** The sound against the picture: the master's streams (one frame), and each segment's own sound before it was cut to its picture. */
export function avFindings(probe: Pick<VideoProbe, 'videoDurationSec' | 'audioDurationSec'>, segments: readonly { key: string; durationMs: number; audioMs: number | null }[]): EpisodeQaFinding[] {
  const out: EpisodeQaFinding[] = [];
  if (probe.videoDurationSec !== undefined && probe.audioDurationSec !== undefined) {
    const off = Math.round(Math.abs(probe.audioDurationSec - probe.videoDurationSec) * 1000);
    if (off > AV_TOLERANCE_MS.master)
      out.push(finding({ check: 'av', area: 'sync', severity: 'blocking', target: 'ASSEMBLY', detail: `the master's sound and picture differ by ${off} ms`, measured: off, threshold: AV_TOLERANCE_MS.master }));
  }
  for (const s of segments) {
    if (s.audioMs === null) {
      out.push(finding({ check: 'segment-av', area: 'sync', severity: 'blocking', target: 'ASSEMBLY', segmentKey: s.key, detail: `${s.key} has no sound`, measured: null, threshold: null }));
      continue;
    }
    const off = Math.abs(s.audioMs - s.durationMs);
    if (off > AV_TOLERANCE_MS.segmentBlocking)
      out.push(finding({ check: 'segment-av', area: 'sync', severity: 'blocking', target: 'ASSEMBLY', segmentKey: s.key, detail: `${s.key}'s sound runs ${secs(s.audioMs)} against its picture's ${secs(s.durationMs)}`, measured: off, threshold: AV_TOLERANCE_MS.segmentBlocking }));
    else if (off > AV_TOLERANCE_MS.segmentWarning)
      out.push(finding({ check: 'segment-av', area: 'sync', severity: 'warning', target: 'ASSEMBLY', segmentKey: s.key, detail: `${s.key}'s sound runs ${secs(s.audioMs)} against its picture's ${secs(s.durationMs)}`, measured: off, threshold: AV_TOLERANCE_MS.segmentWarning }));
  }
  return out;
}

export interface OrderSegment {
  segmentKey: string;
  role: EpisodeSegmentRole;
  position: number;
  plannedSec: { min: number; max: number } | null;
}

/**
 * The manifest against the running order: every segment once, in order; each story within the format's floor and
 * ceiling; each connective part within its planned range (warning), or not more than 25% outside it (blocking).
 */
export function coverageFindings(manifest: readonly Pick<EpisodeManifestSegment, 'key' | 'role'>[], order: readonly OrderSegment[], durations: ReadonlyMap<string, number>, storyMinutes: { min: number; max: number } | null): EpisodeQaFinding[] {
  const out: EpisodeQaFinding[] = [];
  const keys = manifest.map((s) => s.key);
  const ordered = [...order].sort((a, b) => a.position - b.position);
  const known = new Set(ordered.map((s) => s.segmentKey));
  for (const s of ordered) if (!keys.includes(s.segmentKey)) out.push(finding({ check: 'coverage', area: 'structure', severity: 'blocking', target: 'ASSEMBLY', segmentKey: s.segmentKey, detail: `${s.segmentKey} of the running order is not in the cut`, measured: 0, threshold: 1 }));
  for (const k of new Set(keys)) {
    const n = keys.filter((x) => x === k).length;
    if (n > 1) out.push(finding({ check: 'coverage', area: 'structure', severity: 'blocking', target: 'ASSEMBLY', segmentKey: k, detail: `${k} is in the cut ${n} times`, measured: n, threshold: 1 }));
    if (!known.has(k)) out.push(finding({ check: 'coverage', area: 'structure', severity: 'blocking', target: 'ASSEMBLY', segmentKey: k, detail: `${k} is in the cut but not in the running order`, measured: null, threshold: null }));
  }
  const inCut = [...new Set(keys)].filter((k) => known.has(k));
  const expected = ordered.map((s) => s.segmentKey).filter((k) => inCut.includes(k));
  if (inCut.join(',') !== expected.join(','))
    out.push(finding({ check: 'coverage', area: 'structure', severity: 'blocking', target: 'ASSEMBLY', detail: `the cut plays ${inCut.join(', ')}; the running order is ${expected.join(', ')}`, measured: null, threshold: null }));

  for (const s of ordered) {
    const ms = durations.get(s.segmentKey);
    if (ms === undefined) continue;
    if (s.role === 'STORY') {
      if (!storyMinutes) continue;
      const floor = storyMinutes.min * 60_000 * STORY_LENGTH_FACTORS.floor;
      const ceiling = storyMinutes.max * 60_000 * STORY_LENGTH_FACTORS.ceiling;
      if (ms < floor || ms > ceiling)
        out.push(finding({ check: 'story-length', area: 'structure', severity: 'blocking', target: s.segmentKey, segmentKey: s.segmentKey, detail: `${s.segmentKey} runs ${mmss(ms)}, outside the format's ${mmss(floor)}–${mmss(ceiling)}`, measured: ms, threshold: ms < floor ? Math.round(floor) : Math.round(ceiling) }));
      continue;
    }
    if (!s.plannedSec) continue;
    const min = s.plannedSec.min * 1000;
    const max = s.plannedSec.max * 1000;
    if (ms >= min && ms <= max) continue;
    const limit = ms < min ? min * (1 - PART_LENGTH_MARGIN) : max * (1 + PART_LENGTH_MARGIN);
    const beyond = ms < min ? ms < limit : ms > limit;
    out.push(
      finding({
        check: 'part-length',
        area: 'structure',
        severity: beyond ? 'blocking' : 'warning',
        target: s.segmentKey,
        segmentKey: s.segmentKey,
        detail: `${s.segmentKey} runs ${secs(ms)}, outside its planned ${s.plannedSec.min}–${s.plannedSec.max} s${beyond ? ' by more than 25%' : ''}`,
        measured: ms,
        threshold: Math.round(beyond ? limit : ms < min ? min : max),
      }),
    );
  }
  return out;
}

export interface Cue {
  startMs: number;
  endMs: number;
  text: string;
}

const stamp = (s: string) => {
  const m = /^(\d+):(\d{2}):(\d{2})[,.](\d{3})$/.exec(s.trim());
  if (!m) return NaN;
  return ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
};

/** The cues of an SRT or WebVTT file (its numbering and header ignored). */
export function parseCues(text: string): Cue[] {
  const out: Cue[] = [];
  for (const block of text.replace(/\r\n/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n').filter((l) => l.trim().length);
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [from, to] = lines[at]!.split('-->').map((x) => x.trim().split(/\s+/)[0]!);
    out.push({ startMs: stamp(from!), endMs: stamp(to!), text: lines.slice(at + 1).join(' ').trim() });
  }
  return out;
}

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** The captions (§9.1): some cues, none past the end, none overlapping, both files alike, and the narration's words all there (± 2%; ± 0.5% warns). */
export function captionFindings(srt: readonly Cue[], vtt: readonly Cue[], durationMs: number, narrationWords: number): EpisodeQaFinding[] {
  const out: EpisodeQaFinding[] = [];
  const f = (severity: 'blocking' | 'warning', detail: string, measured: number | null, threshold: number | null, atMs?: number) =>
    out.push(finding({ check: 'captions', area: 'captions', severity, target: 'ASSEMBLY', detail, measured, threshold, ...(atMs !== undefined ? { atMs } : {}) }));
  if (!srt.length) {
    f('blocking', 'the captions have no cues', 0, 1);
    return out;
  }
  const bad = srt.filter((c) => !Number.isFinite(c.startMs) || !Number.isFinite(c.endMs) || c.endMs <= c.startMs);
  if (bad.length) f('blocking', `${bad.length} cue(s) have no valid time`, bad.length, 0);
  const past = srt.filter((c) => c.endMs > durationMs);
  if (past.length) f('blocking', `${past.length} cue(s) end after the master does (${mmss(durationMs)}): the first at ${mmss(past[0]!.startMs)}`, past.length, 0, past[0]!.startMs);
  const overlaps = srt.filter((c, i) => i > 0 && c.startMs < srt[i - 1]!.endMs);
  if (overlaps.length) f('blocking', `${overlaps.length} cue(s) start before the one before them ends: the first at ${mmss(overlaps[0]!.startMs)}`, overlaps.length, 0, overlaps[0]!.startMs);
  if (vtt.length !== srt.length || vtt.some((c, i) => c.startMs !== srt[i]!.startMs || c.endMs !== srt[i]!.endMs)) f('blocking', `the SRT (${srt.length} cues) and WebVTT (${vtt.length} cues) files disagree`, vtt.length, srt.length);
  const words = srt.reduce((n, c) => n + wordCount(c.text), 0);
  const off = narrationWords ? Math.abs(words - narrationWords) / narrationWords : words ? 1 : 0;
  const share = (x: number) => `${(x * 100).toFixed(1)}%`;
  if (off > CAPTION_WORDS_TOLERANCE.blocking) f('blocking', `the captions have ${words} words, the narration ${narrationWords}: ${share(off)} apart`, +off.toFixed(4), CAPTION_WORDS_TOLERANCE.blocking);
  else if (off > CAPTION_WORDS_TOLERANCE.warning) f('warning', `the captions have ${words} words, the narration ${narrationWords}: ${share(off)} apart`, +off.toFixed(4), CAPTION_WORDS_TOLERANCE.warning);
  return out;
}

/** The vision review's findings, and its failure, as QA findings (only a brand finding at severity blocking blocks). */
export function fromReview(review: VisionReviewResult): EpisodeQaFinding[] {
  const out: EpisodeQaFinding[] = review.findings.map((v) =>
    finding({
      check: 'vision',
      area: 'visuals',
      severity: v.blocks ? 'blocking' : 'warning',
      target: v.segmentKey ?? 'QA',
      ...(v.segmentKey ? { segmentKey: v.segmentKey } : {}),
      ...(v.atMs !== undefined ? { atMs: v.atMs } : {}),
      detail: `${v.frame}: ${v.kind}${v.severity === 'blocking' && !v.blocks ? ' (the reviewer called it blocking; only a brand rule blocks)' : ''}: ${v.detail}`,
      measured: null,
      threshold: null,
      source: 'vision',
      kind: v.kind,
    }),
  );
  if (review.status === 'failed')
    out.push(
      finding({
        check: 'vision-review',
        area: 'visuals',
        severity: 'blocking',
        target: 'QA',
        detail: `the vision review did not answer (${review.failures.length} of ${review.calls} call(s) failed), so the episode cannot pass: run QA again. ${review.failures.join('; ')}`.slice(0, 1500),
        measured: review.failures.length,
        threshold: 0,
        source: 'vision',
      }),
    );
  return out;
}

/** An area's score: 100, less 50 per blocking finding and 10 per warning (never below 0). */
export const areaScore = (findings: readonly EpisodeQaFinding[], area: QaArea) => Math.max(0, 100 - findings.filter((f) => f.area === area).reduce((n, f) => n + (f.severity === 'blocking' ? 50 : 10), 0));

/**
 * The report's findings document: the QaFindings contract (overall and category scores, warnings and blocking
 * errors as {category, message, ref}) with each finding's measurement kept on it, the areas' scores and `extra`.
 * The overall score is the areas' mean, capped at 49 while anything blocks.
 */
export function qaDocument(findings: readonly EpisodeQaFinding[], extra: Record<string, unknown>) {
  const areas = Object.fromEntries(QA_AREAS.map((a) => [a, areaScore(findings, a)])) as Record<QaArea, number>;
  const blocking = findings.filter((f) => f.severity === 'blocking');
  const mean = Math.round(QA_AREAS.reduce((n, a) => n + areas[a], 0) / QA_AREAS.length);
  const item = (f: EpisodeQaFinding) => ({ category: QA_AREA_CATEGORY[f.area], message: f.detail, ref: f.segmentKey ?? f.target, ...f });
  const doc = {
    overallScore: blocking.length ? Math.min(49, mean) : mean,
    categoryScores: Object.fromEntries(QA_AREAS.map((a) => [QA_AREA_CATEGORY[a], areas[a]])),
    warnings: findings.filter((f) => f.severity === 'warning').map(item),
    blockingErrors: blocking.map(item),
    areas,
    ...extra,
  };
  QaFindings.parse(doc);
  return doc;
}

// ── The stage ────────────────────────────────────────────────────────────────

export interface EpisodeQaDeps {
  /** QA_MODEL: the vision review's model, never a creator's (the API refuses to start with episodes on otherwise). */
  qaModel: string;
  /** Each job works in <workDir>/<cutId>/qa-<jobId>, emptied first (default: EPISODE_WORK_DIR, else /var/tmp/episodes). */
  workDir?: string;
  /** The stream the master must be (default TARGET_STREAM.video; tests assemble smaller). */
  target?: VideoTarget;
  /** The sampled frames' width (default FRAME_WIDTH, 640). */
  frameWidth?: number;
}

export function createEpisodeQaStage(deps: EpisodeQaDeps): StageHandler & { type: 'EPISODE_QA' } {
  if (!deps.qaModel?.trim()) throw new Error('The episode QA needs its own model (QA_MODEL)');
  return { type: 'EPISODE_QA', mock: false, run: (ctx) => runQa(ctx, deps) };
}

/** A schema's first failures, each named by its field ("episode.settings.runtimeMinutes.min: …"). */
const fieldIssues = (root: string, error: z.ZodError) =>
  error.issues
    .slice(0, 3)
    .map((i) => `${[root, ...i.path.map(String)].join('.')}: ${i.message}`)
    .join('; ');
const PlannedRange = z.looseObject({ min: z.number(), max: z.number() });
const ReviewState = z.looseObject({ review: z.looseObject({ status: z.enum(['done', 'failed']) }) });
const isUniqueViolation = (err: unknown): boolean => !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';
const reviewDone = (findings: unknown) => ReviewState.safeParse(findings).data?.review.status === 'done';

async function runQa(ctx: StageContext, deps: EpisodeQaDeps): Promise<Record<string, unknown>> {
  const parsed = EpisodeCutJobInput.safeParse(ctx.job.input ?? {});
  if (!parsed.success) throw new NonRetryableError(`The QA's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const input = parsed.data;
  const cut = await ctx.db.episodeCut.findUnique({ where: { id: input.cutId }, include: { episode: { select: { id: true, frameProjectId: true, settings: true } } } });
  if (!cut || cut.episodeId !== input.episodeId) throw new NonRetryableError(`Cut ${input.cutId} is not episode ${input.episodeId}'s`);
  if (cut.episode.frameProjectId !== ctx.project.id) throw new NonRetryableError(`Episode ${cut.episodeId} is not this frame project's`);
  if (cut.status !== 'READY') throw new NonRetryableError(`Cut v${cut.version} is ${cut.status}: QA reviews a READY cut`);
  if (!cut.assetId || !cut.srtAssetId || !cut.vttAssetId) throw new NonRetryableError(`Cut v${cut.version} has no master or captions`);

  // The cut's own report (a re-run): kept when its review answered; reviewed again when it did not.
  const own = await ctx.db.qaReport.findUnique({ where: { episodeCutId_qaVersion: { episodeCutId: cut.id, qaVersion: EPISODE_QA_VERSION } } });
  if (own && reviewDone(own.findings)) {
    if (cut.qaReportId !== own.id) await ctx.db.episodeCut.update({ where: { id: cut.id }, data: { qaReportId: own.id } });
    return { cutId: cut.id, reportId: own.id, reused: 'own', hasBlockingErrors: own.hasBlockingErrors, overallScore: own.overallScore };
  }

  // An earlier cut with the same manifest lends its report (one whose review answered).
  if (!own) {
    const donors = await ctx.db.episodeCut.findMany({ where: { episodeId: cut.episodeId, manifestHash: cut.manifestHash, id: { not: cut.id } }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    const lent = donors.length ? await ctx.db.qaReport.findMany({ where: { episodeCutId: { in: donors.map((d) => d.id) }, qaVersion: EPISODE_QA_VERSION }, orderBy: { createdAt: 'desc' } }) : [];
    const donor = lent.find((r) => reviewDone(r.findings));
    if (donor) {
      const from = donors.find((d) => d.id === donor.episodeCutId)!;
      const report = await saveReport(ctx, cut.id, null, {
        overallScore: donor.overallScore,
        hasBlockingErrors: donor.hasBlockingErrors,
        reviewerModel: donor.reviewerModel,
        findings: { ...(donor.findings as Record<string, unknown>), copiedFrom: { cutId: from.id, version: from.version, reportId: donor.id } },
      });
      await ctx.progress(`QA of cut v${cut.version}: the report of cut v${from.version} (the same manifest) reused`, { cutId: cut.id, reportId: report.id, copiedFrom: donor.id });
      return { cutId: cut.id, reportId: report.id, reused: donor.id, hasBlockingErrors: report.hasBlockingErrors, overallScore: report.overallScore };
    }
  }

  // The runtime window and the story lengths the episode was pitched with (snapshotted in its settings): never a default.
  const settings = EpisodeSettings.safeParse(cut.episode.settings);
  if (!settings.success) throw new NonRetryableError(`Episode ${cut.episodeId} has invalid settings (${fieldIssues('episode.settings', settings.error)}): QA holds the cut to them`);
  const manifest = EpisodeCutManifest.safeParse(cut.manifest);
  if (!manifest.success) throw new NonRetryableError(`Cut v${cut.version}'s manifest cannot be read`);
  const segs = manifest.data.segments;
  if (segs.some((s) => s.offsetMs === undefined || s.durationMs === undefined)) throw new NonRetryableError(`Cut v${cut.version}'s manifest has no timing: it was not assembled`);
  const timeline: SegmentTiming[] = segs.map((s) => ({ segmentKey: s.key, role: s.role, startMs: s.offsetMs!, durationMs: s.durationMs! }));
  const record = CutAssemblyRecord.safeParse((cut.manifest as { assembly?: unknown }).assembly);
  const target = deps.target ?? TARGET_STREAM.video;
  const storage = fileStorage(ctx.providers.storage);
  const dir = join(deps.workDir ?? process.env.EPISODE_WORK_DIR ?? '/var/tmp/episodes', cut.id, `qa-${ctx.job.id}`);
  await removeDir(dir);
  await mkdir(dir, { recursive: true });
  try {
    await ctx.progress(`QA of cut v${cut.version}: the deterministic checks`, { cutId: cut.id });
    const assets = await ctx.db.mediaAsset.findMany({ where: { id: { in: [cut.assetId, cut.srtAssetId, cut.vttAssetId] } }, select: { id: true, storageKey: true } });
    const keyOf = (id: string) => {
      const a = assets.find((x) => x.id === id);
      if (!a) throw new NonRetryableError(`Cut v${cut.version}'s asset ${id} does not exist`);
      return a.storageKey;
    };
    const master = join(dir, 'master.mp4');
    await storage.getToFile(keyOf(cut.assetId), master, { signal: ctx.signal });
    await storage.getToFile(keyOf(cut.srtAssetId), join(dir, 'captions.srt'), { signal: ctx.signal });
    await storage.getToFile(keyOf(cut.vttAssetId), join(dir, 'captions.vtt'), { signal: ctx.signal });

    // §9.1: one decode pass, the streams, the timing, the order, the captions.
    const probe = await probeVideo(master, undefined, ctx.signal);
    const masterMs = Math.round(probe.durationSec * 1000);
    const segmentsMs = timeline.reduce((n, s) => n + s.durationMs, 0);
    const detections = await detectMaster(master, masterMs, ctx.signal);
    const rows = await ctx.db.episodeSegment.findMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion }, orderBy: { position: 'asc' } });
    const order: OrderSegment[] = rows.map((r) => ({ segmentKey: r.segmentKey, role: r.role, position: r.position, plannedSec: PlannedRange.safeParse(r.plannedSec).data ?? null }));
    const rowOf = new Map(rows.map((r) => [r.segmentKey, r]));
    let narrationWords = 0;
    for (const s of segs) narrationWords += (await segmentNarrationWords(ctx.db, s, rowOf.get(s.key))).words.length;
    const srt = parseCues(await readFile(join(dir, 'captions.srt'), 'utf8'));
    const vtt = parseCues(await readFile(join(dir, 'captions.vtt'), 'utf8'));
    const findings: EpisodeQaFinding[] = [
      ...fromDetections(assessDetections(detections, timeline)),
      ...streamFindings(probe, target),
      ...durationFindings(masterMs, segmentsMs, settings.data.runtimeMinutes),
      ...avFindings(
        probe,
        timeline.flatMap((t) => {
          const r = record.success ? record.data.segments.find((x) => x.key === t.segmentKey) : undefined;
          return r ? [{ key: t.segmentKey, durationMs: t.durationMs, audioMs: r.audioMs }] : [];
        }),
      ),
      ...coverageFindings(segs, order, new Map(timeline.map((t) => [t.segmentKey, t.durationMs])), settings.data.format.stories?.minutesEach ?? null),
      ...captionFindings(srt, vtt, masterMs, narrationWords),
    ];
    if (!record.success) findings.push(finding({ check: 'segment-av', area: 'sync', severity: 'warning', target: 'ASSEMBLY', detail: "the cut records no segment sound lengths (assembled before they were recorded): each segment's sound was not checked against its picture", measured: null, threshold: null }));

    // §9.2: the frames, the sheets, the review.
    const titles: Record<string, string> = {};
    const claims: string[] = [];
    for (const s of segs) {
      const projectId = rowOf.get(s.key)?.storyProjectId;
      if (s.role !== 'STORY' || !projectId) continue;
      titles[s.key] = (await ctx.db.project.findUnique({ where: { id: projectId }, select: { title: true } }))?.title ?? s.key;
      const approved = await ctx.db.researchClaim.findMany({ where: { dossier: { projectId, status: 'APPROVED' } }, orderBy: [{ importance: 'asc' }, { sortOrder: 'asc' }], take: 5, select: { claimKey: true, statement: true } });
      claims.push(...approved.map((c) => `${s.key} ${c.claimKey}: ${c.statement.slice(0, 200)}`));
    }
    const samples = sampleFrameTimes(timeline, target.fps).filter((x) => x.atMs < masterMs);
    await ctx.progress(`QA of cut v${cut.version}: the vision review of ${samples.length} frames`, { cutId: cut.id, frames: samples.length });
    const extracted = await extractFrames(master, samples, join(dir, 'frames'), { width: deps.frameWidth ?? FRAME_WIDTH, signal: ctx.signal });
    const frames: ReviewFrame[] = extracted.map((x) => ({ sample: x, label: frameLabel(x), transcript: spokenAt(srt, x.atMs) }));
    const sheets = await contactSheets(extracted.map((x) => ({ image: x.file, label: frameLabel(x) })));
    const guide = await projectGuide(ctx.db, ctx.project.id);
    const review = await reviewFrames(ctx, {
      qaModel: deps.qaModel,
      sheets,
      frames,
      segmentMap: segmentMapOf(timeline, titles),
      claims,
      brandRules: guide ? brandRulesOf(guide.content.profile) : [],
      segmentKeys: new Set(segs.map((s) => s.key)),
      retry: ctx.job.attempts < ctx.job.maxAttempts,
    });
    findings.push(...fromReview(review));

    const doc = qaDocument(findings, {
      manifestHash: cut.manifestHash,
      measured: {
        durationMs: masterMs,
        segmentsMs,
        loudness: detections.loudness,
        black: detections.black,
        freeze: detections.freeze,
        silence: detections.silence,
        stream: { width: probe.width, height: probe.height, sar: probe.sar, videoCodec: probe.videoCodec, videoProfile: probe.videoProfile ?? null, pixFmt: probe.pixFmt, fps: probe.fps, audioCodec: probe.audioCodec, sampleRate: probe.sampleRate, audioChannels: probe.audioChannels ?? null },
        captions: { cues: srt.length, words: srt.reduce((n, c) => n + wordCount(c.text), 0), narrationWords },
      },
      review: { status: review.status, model: deps.qaModel, calls: review.calls, sheets: review.sheets, frames: review.frames, failures: review.failures },
    });
    const blocking = doc.blockingErrors.length;
    const report = await saveReport(ctx, cut.id, own?.id ?? null, { overallScore: doc.overallScore, hasBlockingErrors: blocking > 0, reviewerModel: deps.qaModel, findings: doc });
    await ctx.progress(`QA of cut v${cut.version}: ${blocking ? `${blocking} blocking finding(s)` : 'nothing blocks'}, ${doc.warnings.length} warning(s), score ${doc.overallScore}${review.status === 'failed' ? '; the vision review did not answer' : ''}`, {
      cutId: cut.id,
      reportId: report.id,
      blocking,
      warnings: doc.warnings.length,
    });
    return { cutId: cut.id, reportId: report.id, hasBlockingErrors: blocking > 0, blocking, warnings: doc.warnings.length, overallScore: doc.overallScore, review: review.status };
  } finally {
    await removeDir(dir);
  }
}

/** The words spoken at a time: the cue on screen then, else the one that ended within 1.5 s before it. */
function spokenAt(cues: readonly Cue[], atMs: number): string {
  const on = cues.find((c) => c.startMs <= atMs && atMs < c.endMs);
  if (on) return on.text;
  const before = [...cues].reverse().find((c) => c.endMs <= atMs && atMs - c.endMs <= 1500);
  return before ? `${before.text} (just before)` : '(no narration)';
}

/** The report written (or the cut's failed-review report replaced) and the cut pointed at it, in one transaction; a concurrent run's report wins. */
async function saveReport(ctx: StageContext, cutId: string, replace: string | null, r: { overallScore: number | null; hasBlockingErrors: boolean; reviewerModel: string | null; findings: Record<string, unknown> }) {
  const data = { overallScore: r.overallScore, hasBlockingErrors: r.hasBlockingErrors, reviewerModel: r.reviewerModel, findings: r.findings as Prisma.InputJsonValue };
  try {
    return await ctx.db.$transaction(async (tx) => {
      const report = replace
        ? await tx.qaReport.update({ where: { id: replace }, data })
        : await tx.qaReport.create({ data: { ...data, projectId: ctx.project.id, languageVersionId: ctx.job.languageVersionId, episodeCutId: cutId, qaVersion: EPISODE_QA_VERSION } });
      await tx.episodeCut.update({ where: { id: cutId }, data: { qaReportId: report.id } });
      return report;
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const report = await ctx.db.qaReport.findUniqueOrThrow({ where: { episodeCutId_qaVersion: { episodeCutId: cutId, qaVersion: EPISODE_QA_VERSION } } });
    await ctx.db.episodeCut.update({ where: { id: cutId }, data: { qaReportId: report.id } });
    return report;
  }
}
