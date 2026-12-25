import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectGuide } from '@docengine/animation';
import {
  AnimationPresenterReport,
  EpisodeCutJobInput,
  EpisodeCutManifest,
  EpisodeSettings,
  QaFindings,
  type ChannelNarrator,
  type EpisodeManifestSegment,
  type EpisodeSegmentRole,
  type OpeningStyle,
  type QaCategory,
} from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ConflictError, NonRetryableError, NotFoundError, writeAgain, type StageContext, type StageHandler } from '@docengine/pipeline';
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
  type FrameSample,
  type SegmentTiming,
  type VideoProbe,
  type VideoTarget,
} from '@docengine/render';
import { z } from 'zod';
import { CutAssemblyRecord, manifestAssets, segmentNarrationWords } from './assemble.ts';
import { burnKeyOf } from './caption-burn.ts';
import { masterSizeOf, masterStreamOf, sameMasterSize } from './master.ts';
import { openingStyleOf } from './frame-render-flash.ts';
import { connectivePaddingMs, type ConnectiveRole } from './presenter-spec.ts';
import { aiCallEstimateUsd, DEFAULT_FRAME_CAP_USD, fitsUnder, ledgerSpendUsd, usd } from './spend.ts';
import { removeDir, runTimeoutMs, withDeadline } from './tools.ts';
import { DEFAULT_MAX_REVIEW_COST_USD, MAX_REVIEW_FRAMES, VisionReviewOutput, brandRulesOf, framesToReview, reviewCallKey, reviewEstimateUsd, reviewFrames, segmentMapOf, type ReviewBudget, type ReviewFrame, type VisionFindingKind, type VisionReviewResult } from './vision-review.ts';

/**
 * EPISODE_QA (design §9): the independent final QA of one READY cut. The
 * deterministic checks (§9.1: ffmpeg and code) are the blocking gate; the
 * frame-sample vision review (§9.2) runs on the QA model and only its brand
 * findings block. The report (§9.3) is a QaReport of the frame project, one
 * per cut and QA version; QA never changes the cut's status, it only points
 * the cut at its report. An earlier cut with the same manifest lends its
 * report (a PACKAGE-only fix costs no QA), unless that report's vision review
 * failed: a review that is not complete is never passed on, and running QA
 * again reviews afresh.
 *
 * The gate is `hasBlockingErrors`. The report's scores are for display only
 * (QA_SCORE_USE): the design gives no scoring rule, and nothing may compare
 * them with a pass mark.
 *
 * The vision review is the stage's only paid call. It is held to
 * `maxReviewCostUsd` for the job (every attempt of it) and to what is left of
 * the frame project's cap (`frameCapUsd`), every call estimated before the
 * first is made, and to MAX_REVIEW_SHEETS sheets (vision-review.ts). A review
 * that does not fit, or has no price, is not started; QA reports it as its
 * own blocking finding (`vision-review-budget`, aimed at EPISODE): running QA
 * again changes nothing, so it is the owner's to settle, never re-run.
 *
 * The narrator on screen (SW-024): where the channel has a narrator, the
 * report measures how much of the episode the presenter is on screen
 * (measured.presenter: full frame in his segments, as the narrator in the
 * stories and over the cold open's clips) against the profile's target and
 * floor; below the floor is a warning (`presenter-coverage`). Without a
 * narrator there is no such fact and the report is as before.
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

export type EpisodeQaCheck =
  | DetectFinding['check']
  | 'duration'
  | 'runtime'
  | 'av'
  | 'segment-av'
  | 'stream'
  | 'coverage'
  | 'story-length'
  | 'part-length'
  | 'captions'
  | 'vision'
  | 'vision-review'
  | 'vision-review-budget'
  | 'presenter-coverage';

/** One QA finding: the QaFindings item (category, message, ref) with the measurement behind it. */
export interface EpisodeQaFinding {
  check: EpisodeQaCheck;
  area: QaArea;
  severity: 'blocking' | 'warning';
  /**
   * What a fix aims at (§9.4): a segment key; ASSEMBLY for loudness, duration, A/V, stream, coverage and caption
   * findings (with the segment, where one is named, that a re-encode would touch).
   *
   * QA is the target of one finding only: check `vision-review`, the vision review that is not complete. Nothing of
   * the cut is at fault: EPISODE_QA is run again on the same READY cut (at most EPISODE_LOOPS.qaReruns times, then
   * escalated). QA is not a rejection target and never goes into one.
   *
   * EPISODE is the target of a vision warning whose frame names no segment of the episode. Such a finding never
   * blocks by itself (the review that made it is failed instead). It is also the target of the one blocking finding
   * `vision-review-budget`: the review was not made in full because it has no price or does not fit a ceiling.
   * Nothing of the cut is at fault and a re-run as it is changes nothing: it is escalated to the owner, never re-run
   * and never sent back as a rejection. And of the warning `presenter-coverage` (the narrator's time on screen over
   * the whole episode, below the profile's floor): no one segment is at fault.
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
 *
 * A title flash (the COLD_OPEN of an episode that opens on its title, SW-033) is held by its whole length, never by
 * its narration: its planned 3-5 s is the flash's own (titleFlashMs keeps the lead, the title's read and the tail
 * inside it), and its narration is the title alone, read in a second or two (KI-516: every short title failed the
 * check, and the episode was sent back for a round that could change nothing). Outside its range it is a warning at
 * most: its words are the episode's title, written by code, so no rewrite of the presenter's lines can change its
 * length.
 */
export function coverageFindings(
  manifest: readonly Pick<EpisodeManifestSegment, 'key' | 'role'>[],
  order: readonly OrderSegment[],
  durations: ReadonlyMap<string, number>,
  storyMinutes: { min: number; max: number } | null,
  /** Each connective part's narrated length (ms): what its planned range was written for. A part not in it is held to its whole length. */
  narrated?: ReadonlyMap<string, number>,
  /** How the episode opens (its settings' format, openingStyleOf): a TITLE_FLASH cold open is held by its whole length. */
  opening: OpeningStyle = 'TEASER',
): EpisodeQaFinding[] {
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
    const flash = s.role === 'COLD_OPEN' && opening === 'TITLE_FLASH';
    // The planned range budgets the narration (the script writer's words), not the lead-in and the tail the render
    // adds; a title flash's budgets the whole flash (KI-516).
    const spoken = flash ? undefined : narrated?.get(s.segmentKey);
    const len = spoken ?? ms;
    const min = s.plannedSec.min * 1000;
    const max = s.plannedSec.max * 1000;
    if (len >= min && len <= max) continue;
    const limit = len < min ? min * (1 - PART_LENGTH_MARGIN) : max * (1 + PART_LENGTH_MARGIN);
    const beyond = len < min ? len < limit : len > limit;
    const said = flash ? `the title flash runs ${secs(ms)}` : spoken === undefined ? `${s.segmentKey} runs ${secs(ms)}` : `${s.segmentKey}'s narration runs ${secs(len)} (the segment ${secs(ms)})`;
    out.push(
      finding({
        check: 'part-length',
        area: 'structure',
        severity: beyond && !flash ? 'blocking' : 'warning',
        target: s.segmentKey,
        segmentKey: s.segmentKey,
        detail: `${said}, outside its planned ${s.plannedSec.min}–${s.plannedSec.max} s${beyond ? ' by more than 25%' : ''}${flash ? ": its length is the episode's title read aloud, which only another title changes" : ''}`,
        measured: len,
        threshold: Math.round(beyond ? limit : len < min ? min : max),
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

/**
 * Captions with at least this many words and no sentence end in any cue warn (never block): the narration's
 * punctuation was lost on the way to the cues, so sentences run together on screen (PILOT-DRY D10). Fewer words may be
 * one unfinished line.
 */
export const CAPTION_SENTENCE_MIN_WORDS = 30;
/** A sentence end in a cue: a full stop, question or exclamation mark or ellipsis, then a space or the cue's end ("3.5" is none). */
const SENTENCE_END = /[.!?…]["'”’)\]]*(?=\s|$)/u;

/** The captions (§9.1): some cues, none past the end, none overlapping, both files alike, and the narration's words all there (± 2%; ± 0.5% warns); captions with no sentence end at all warn. */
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
  if (words >= CAPTION_SENTENCE_MIN_WORDS && !srt.some((c) => SENTENCE_END.test(c.text.trim())))
    f('warning', `no caption ends a sentence: none of the ${srt.length} cues has a full stop, question mark or exclamation mark, so sentences run together on screen`, 0, 1);
  return out;
}


// ── The narrator's time on screen (SW-024; pure) ────────────────────────────

/** One segment's part of the episode's presenter time: full frame (his own scenes) and as the narrator in his corner (ms). */
export interface PresenterTime {
  key: string;
  role: EpisodeSegmentRole;
  /** The segment's length in the cut. */
  durationMs: number;
  /** His full-frame scenes: a connective segment's presenter scenes (the cold open's fallbacks and closer, all of the others). */
  fullFrameMs: number;
  /** As the narrator: a story's report.presenter.onMs, the cold open's windows over its clips. */
  narratorMs: number;
  /** False: nothing records his time in it (a story whose render reports no presenter, a frame asset that records no scenes); counted as 0. */
  measured: boolean;
}

/** The episode's presenter coverage (design §5): (full-frame ms + Σ stories' narrator ms + the cold open's narrator ms) / episode ms. */
export interface PresenterCoverage {
  coverage: number;
  /** The profile's targetCoverage and minCoverage. */
  target: number;
  min: number;
  episodeMs: number;
  onMs: number;
  fullFrameMs: number;
  /** As the narrator in the stories, and over the cold open's clips. */
  storiesMs: number;
  coldOpenMs: number;
  /** Each segment's time on screen and its share of the segment. */
  segments: { key: string; role: EpisodeSegmentRole; onMs: number; share: number }[];
  /** Segments whose time on screen is recorded nowhere (counted as 0). */
  unmeasured: string[];
}

/** The episode's presenter coverage from each segment's part (each part held to its segment's length). */
export function presenterCoverage(parts: readonly PresenterTime[], narrator: Pick<ChannelNarrator, 'targetCoverage' | 'minCoverage'>): PresenterCoverage {
  const clamp = (ms: number, max: number) => Math.min(Math.max(0, Math.round(ms)), Math.max(0, max));
  const rows = parts.map((p) => {
    const full = clamp(p.fullFrameMs, p.durationMs);
    return { ...p, full, corner: clamp(p.narratorMs, p.durationMs - full) };
  });
  const episodeMs = rows.reduce((n, r) => n + Math.max(0, r.durationMs), 0);
  const fullFrameMs = rows.reduce((n, r) => n + r.full, 0);
  const storiesMs = rows.filter((r) => r.role === 'STORY').reduce((n, r) => n + r.corner, 0);
  const coldOpenMs = rows.filter((r) => r.role !== 'STORY').reduce((n, r) => n + r.corner, 0);
  const onMs = fullFrameMs + storiesMs + coldOpenMs;
  const share = (on: number, of: number) => (of > 0 ? +(on / of).toFixed(4) : 0);
  return {
    coverage: share(onMs, episodeMs),
    target: narrator.targetCoverage,
    min: narrator.minCoverage,
    episodeMs,
    onMs,
    fullFrameMs,
    storiesMs,
    coldOpenMs,
    segments: rows.map((r) => ({ key: r.key, role: r.role, onMs: r.full + r.corner, share: share(r.full + r.corner, r.durationMs) })),
    unmeasured: rows.filter((r) => !r.measured).map((r) => r.key),
  };
}

/** Below the profile's floor: a warning aimed at the episode (design §5: a warning; never blocking). At or above it: none. */
export function presenterCoverageFindings(c: PresenterCoverage): EpisodeQaFinding[] {
  if (c.coverage >= c.min) return [];
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const unmeasured = c.unmeasured.length ? `; ${c.unmeasured.join(', ')} record${c.unmeasured.length === 1 ? 's' : ''} no time on screen (counted as none)` : '';
  return [
    finding({
      check: 'presenter-coverage',
      area: 'visuals',
      severity: 'warning',
      target: 'EPISODE',
      detail: `the presenter is on screen ${pct(c.coverage)} of the episode, below the channel's floor of ${pct(c.min)} (target ${pct(c.target)})${unmeasured}`,
      measured: c.coverage,
      threshold: c.min,
    }),
  ];
}

/**
 * The vision review's findings, and its failure, as QA findings. Only a brand finding at severity blocking, placed on
 * a segment, blocks by itself. One whose frame names no segment is a warning aimed at EPISODE: nothing could be fixed
 * for it, so the review is failed instead (vision-review.ts). A failed review is the one finding aimed at QA: it
 * blocks, and running QA again is what clears it. A review that failed for its price (no price, or over a ceiling)
 * is `vision-review-budget`, aimed at EPISODE: running QA again as it is clears nothing.
 */
export function fromReview(review: VisionReviewResult): EpisodeQaFinding[] {
  const out: EpisodeQaFinding[] = review.findings.map((v) => {
    const note = !v.segmentKey ? ' (its frame names no segment of the episode)' : v.severity === 'blocking' && !v.blocks ? ' (the reviewer called it blocking; only a brand rule blocks)' : '';
    return finding({
      check: 'vision',
      area: 'visuals',
      severity: v.blocks && v.segmentKey ? 'blocking' : 'warning',
      target: v.segmentKey ?? 'EPISODE',
      ...(v.segmentKey ? { segmentKey: v.segmentKey } : {}),
      ...(v.atMs !== undefined ? { atMs: v.atMs } : {}),
      detail: `${v.frame}: ${v.kind}${note}: ${v.detail}`,
      measured: null,
      threshold: null,
      source: 'vision',
      kind: v.kind,
    });
  });
  if (review.status === 'failed')
    out.push(
      finding({
        check: review.budget ? 'vision-review-budget' : 'vision-review',
        area: 'visuals',
        severity: 'blocking',
        target: review.budget ? 'EPISODE' : 'QA',
        detail: (review.budget
          ? `the vision review was not made in full, so the episode cannot pass: ${review.failures.join('; ')}. Running QA again as it is changes nothing: the review's ceiling, the frame project's cap or the QA model has to change first`
          : `the vision review is not complete, so the episode cannot pass: ${review.failures.join('; ') || 'it did not answer'}. Run QA again`
        ).slice(0, 1500),
        measured: review.failures.length,
        threshold: 0,
        source: 'vision',
      }),
    );
  return out;
}

/** What the report's scores are for. The gate is `hasBlockingErrors`: a score is never compared with a pass mark. */
export const QA_SCORE_USE = 'display-only' as const;

/** An area's score, for display only (QA_SCORE_USE): 100, less 50 per blocking finding and 10 per warning (never below 0). */
export const areaScore = (findings: readonly EpisodeQaFinding[], area: QaArea) => Math.max(0, 100 - findings.filter((f) => f.area === area).reduce((n, f) => n + (f.severity === 'blocking' ? 50 : 10), 0));

/**
 * The report's findings document: the QaFindings contract (overall and category scores, warnings and blocking
 * errors as {category, message, ref}) with each finding's measurement kept on it, the areas' scores and `extra`.
 * The overall score is the areas' mean, capped at 49 while anything blocks. The scores are the builder's own
 * arithmetic (the design gives none) and are marked `scoreUse: 'display-only'`: the gate is `blockingErrors`.
 */
export function qaDocument(findings: readonly EpisodeQaFinding[], extra: Record<string, unknown>) {
  const areas = Object.fromEntries(QA_AREAS.map((a) => [a, areaScore(findings, a)])) as Record<QaArea, number>;
  const blocking = findings.filter((f) => f.severity === 'blocking');
  const mean = Math.round(QA_AREAS.reduce((n, a) => n + areas[a], 0) / QA_AREAS.length);
  const item = (f: EpisodeQaFinding) => ({ category: QA_AREA_CATEGORY[f.area], message: f.detail, ref: f.segmentKey ?? f.target, ...f });
  const doc = {
    overallScore: blocking.length ? Math.min(49, mean) : mean,
    scoreUse: QA_SCORE_USE,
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
  /** What the vision review of one job (every attempt of it) may cost, in USD (default DEFAULT_MAX_REVIEW_COST_USD). A call that would pass it is not made, and the review is failed. */
  maxReviewCostUsd?: number;
  /** The most frames the review looks at (default MAX_REVIEW_FRAMES: 36 sheets); a longer cut's are sampled evenly down to it. */
  maxReviewFrames?: number;
  /**
   * The frame project's whole cap in USD (design §11.1: its reserve and its grants), as the Director's budget has it and
   * as the frame render is given it; default DEFAULT_FRAME_CAP_USD, the reserve alone. The review is not started when it
   * would take the project's ledger past it.
   */
  frameCapUsd?: (ctx: StageContext) => number | Promise<number>;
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

/**
 * KI-933 (review): the QA's runs over the master, each with a deadline. They were given the job's signal alone, so
 * one that hung (a stalled read, a filter that never ends) held its job, and the master in the work directory, for
 * ever: the assembly's runs had a deadline and these did not. Each gets the job's signal joined with a deadline sized
 * from the master's length as the assembly's are (six times it, 30 minutes at least; two hours when nobody knows the
 * length), and one stopped there fails in plain words that say what it was doing. Its job is retried as before.
 */
export const masterRuns = (signal: AbortSignal | undefined) => ({
  /** The master's streams and length. `expectedMs`: the length its cut records (the probe is what measures it). */
  probe: (master: string, expectedMs: number | null | undefined) => withDeadline(signal, runTimeoutMs(expectedMs), (s) => probeVideo(master, undefined, s), 'reading the finished video'),
  /** The one decode pass over the whole master. */
  detect: (master: string, masterMs: number) => withDeadline(signal, runTimeoutMs(masterMs), (s) => detectMaster(master, masterMs, s), 'looking through the finished video'),
  /** The frames the review looks at. */
  frames: (master: string, samples: Parameters<typeof extractFrames>[1], dir: string, o: { width: number; masterMs: number }) =>
    withDeadline(signal, runTimeoutMs(o.masterMs), (s) => extractFrames(master, samples, dir, { width: o.width, signal: s }), 'taking pictures from the finished video'),
});

/**
 * What a try of the QA leaves its next one (jobs.checkpoint, KI-969): the frames it chose to look at (their places
 * among those sampled, for this cut, model and ceilings: `for`) and the reviewer's answers so far, by what was asked.
 * Written only with an answer: choosing the frames alone is no work done (giveTryBack).
 */
const SAVED_REVIEW_VERSION = 1;
const SavedReview = z.object({
  version: z.literal(SAVED_REVIEW_VERSION),
  chosen: z
    .object({ for: z.string(), frames: z.array(z.number().int().nonnegative()), forPrice: z.number() })
    .nullable(),
  answers: z.record(z.string(), VisionReviewOutput),
});
type SavedReview = z.infer<typeof SavedReview>;

async function savedReview(ctx: StageContext): Promise<SavedReview> {
  const row = await ctx.db.job.findUnique({ where: { id: ctx.job.id }, select: { checkpoint: true } });
  const saved = SavedReview.safeParse(row?.checkpoint);
  return saved.success ? saved.data : { version: SAVED_REVIEW_VERSION, chosen: null, answers: {} };
}

async function runQa(ctx: StageContext, deps: EpisodeQaDeps): Promise<Record<string, unknown>> {
  const parsed = EpisodeCutJobInput.safeParse(ctx.job.input ?? {});
  if (!parsed.success) throw new NonRetryableError(`The QA's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const input = parsed.data;
  const cut = await ctx.db.episodeCut.findUnique({ where: { id: input.cutId }, include: { episode: { select: { id: true, frameProjectId: true, settings: true } } } });
  if (!cut || cut.episodeId !== input.episodeId) throw new NonRetryableError(`Cut ${input.cutId} is not episode ${input.episodeId}'s`);
  if (cut.episode.frameProjectId !== ctx.project.id) throw new NonRetryableError(`Episode ${cut.episodeId} is not this frame project's`);
  if (cut.status !== 'READY') throw new NonRetryableError(`Cut v${cut.version} is ${cut.status}: QA reviews a READY cut`);
  if (!cut.assetId || !cut.srtAssetId || !cut.vttAssetId) throw new NonRetryableError(`Cut v${cut.version} has no master or captions`);
  // The brand rules the review holds the frames to come from the channel's guide: without one nothing could be reviewed against anything.
  const guide = await projectGuide(ctx.db, ctx.project.id).catch((err: unknown) => {
    // A channel without a guide, or a project its guide does not fit, does not mend itself on a retry.
    if (err instanceof ConflictError || err instanceof NotFoundError) throw new NonRetryableError(`The frame project's channel guide cannot be read (${err.message}): there are no brand rules to review the cut against`);
    throw err;
  });
  if (!guide) throw new NonRetryableError('The frame project belongs to no channel: there are no brand rules to review the cut against');

  // The cut's own report (a re-run): kept when its review answered; reviewed again when it did not.
  const own = await ctx.db.qaReport.findUnique({ where: { episodeCutId_qaVersion: { episodeCutId: cut.id, qaVersion: EPISODE_QA_VERSION } } });
  if (own && reviewDone(own.findings)) {
    if (cut.qaReportId !== own.id) await ctx.db.episodeCut.update({ where: { id: cut.id }, data: { qaReportId: own.id } });
    return { cutId: cut.id, reportId: own.id, reused: 'own', hasBlockingErrors: own.hasBlockingErrors, overallScore: own.overallScore };
  }

  // An earlier cut with the same manifest, its captions burned the same (SW-041) and its master the same size (SW-055),
  // lends its report (one whose review answered).
  if (!own) {
    const burned = burnKeyOf(cut.manifest);
    const size = masterSizeOf(cut.manifest);
    const donors = (await ctx.db.episodeCut.findMany({ where: { episodeId: cut.episodeId, manifestHash: cut.manifestHash, id: { not: cut.id } }, orderBy: { version: 'desc' }, select: { id: true, version: true, manifest: true } })).filter(
      (d) => burnKeyOf(d.manifest) === burned && sameMasterSize(masterSizeOf(d.manifest), size),
    );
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
  // Every segment's file is the episode's own (the frame project's, or one of its stories'): never another project's.
  const rows = await ctx.db.episodeSegment.findMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion }, orderBy: { position: 'asc' } });
  await manifestAssets(ctx.db, { frameProjectId: ctx.project.id, segments: segs, rows });
  const target = deps.target ?? TARGET_STREAM.video;
  const storage = fileStorage(ctx.providers.storage);
  const dir = join(deps.workDir ?? process.env.EPISODE_WORK_DIR ?? '/var/tmp/episodes', cut.id, `qa-${ctx.job.id}`);
  await removeDir(dir);
  await mkdir(dir, { recursive: true });
  try {
    await ctx.progress(`QA of cut v${cut.version}: the deterministic checks`, { cutId: cut.id });
    const assets = await ctx.db.mediaAsset.findMany({ where: { id: { in: [cut.assetId, cut.srtAssetId, cut.vttAssetId] } }, select: { id: true, storageKey: true, projectId: true } });
    const keyOf = (id: string) => {
      const a = assets.find((x) => x.id === id);
      if (!a) throw new NonRetryableError(`Cut v${cut.version}'s asset ${id} does not exist`);
      if (a.projectId !== ctx.project.id) throw new NonRetryableError(`Cut v${cut.version}'s asset ${id} is not the frame project's: the cut is not reviewed`);
      return a.storageKey;
    };
    const master = join(dir, 'master.mp4');
    await storage.getToFile(keyOf(cut.assetId), master, { signal: ctx.signal });
    await storage.getToFile(keyOf(cut.srtAssetId), join(dir, 'captions.srt'), { signal: ctx.signal });
    await storage.getToFile(keyOf(cut.vttAssetId), join(dir, 'captions.vtt'), { signal: ctx.signal });

    // §9.1: one decode pass, the streams, the timing, the order, the captions. Each run over the master has a deadline (KI-933).
    const runs = masterRuns(ctx.signal);
    const probe = await runs.probe(master, cut.durationMs);
    const masterMs = Math.round(probe.durationSec * 1000);
    const segmentsMs = timeline.reduce((n, s) => n + s.durationMs, 0);
    const detections = await runs.detect(master, masterMs);
    const order: OrderSegment[] = rows.map((r) => ({ segmentKey: r.segmentKey, role: r.role, position: r.position, plannedSec: PlannedRange.safeParse(r.plannedSec).data ?? null }));
    const rowOf = new Map(rows.map((r) => [r.segmentKey, r]));
    let narrationWords = 0;
    const narrated = new Map<string, number>();
    for (const [i, s] of segs.entries()) {
      const spoken = await segmentNarrationWords(ctx.db, s, rowOf.get(s.key));
      narrationWords += spoken.words.length;
      // A connective part's narrated length: as its render recorded it, else its length less the lead-in and tail the render adds.
      if (s.role !== 'STORY') narrated.set(s.key, spoken.narrationMs ?? Math.max(0, timeline[i]!.durationMs - connectivePaddingMs(s.role as ConnectiveRole)));
    }
    const srt = parseCues(await readFile(join(dir, 'captions.srt'), 'utf8'));
    const vtt = parseCues(await readFile(join(dir, 'captions.vtt'), 'utf8'));
    const soundOf = (key: string) => (record.success ? record.data.segments.find((x) => x.key === key) : undefined);
    const findings: EpisodeQaFinding[] = [
      ...fromDetections(assessDetections(detections, timeline)),
      // The master's own size (SW-055: a 2160p master is the segments' stream at twice their size), as its cut records it.
      ...streamFindings(probe, masterStreamOf(cut.manifest, target)),
      ...durationFindings(masterMs, segmentsMs, settings.data.runtimeMinutes),
      ...avFindings(
        probe,
        timeline.flatMap((t) => {
          const r = soundOf(t.segmentKey);
          return r ? [{ key: t.segmentKey, durationMs: t.durationMs, audioMs: r.audioMs }] : [];
        }),
      ),
      // A segment whose sound length the cut does not record was not checked against its picture: said, never passed over.
      ...timeline
        .filter((t) => !soundOf(t.segmentKey))
        .map((t) => finding({ check: 'segment-av', area: 'sync', severity: 'warning', target: 'ASSEMBLY', segmentKey: t.segmentKey, detail: `the cut records no sound length for ${t.segmentKey}: its sound was not checked against its picture`, measured: null, threshold: null })),
      ...coverageFindings(segs, order, new Map(timeline.map((t) => [t.segmentKey, t.durationMs])), settings.data.format.stories?.minutesEach ?? null, narrated, openingStyleOf(cut.episode.settings)),
      ...captionFindings(srt, vtt, masterMs, narrationWords),
    ];
    // The narrator on screen (SW-024): his time over the episode, a fact only where the channel has him.
    const narrator = guide.content.profile.visual.narrator;
    const presenter = narrator ? presenterCoverage(await presenterTimes(ctx.db, segs, new Map(timeline.map((t) => [t.segmentKey, t.durationMs]))), narrator) : null;
    if (presenter) findings.push(...presenterCoverageFindings(presenter));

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
    const sampled = sampleFrameTimes(timeline, target.fps).filter((x) => x.atMs < masterMs);
    const ceilingUsd = deps.maxReviewCostUsd ?? DEFAULT_MAX_REVIEW_COST_USD;
    const frameCapUsd = deps.frameCapUsd ? await deps.frameCapUsd(ctx) : DEFAULT_FRAME_CAP_USD;
    const budget: ReviewBudget & { project: NonNullable<ReviewBudget['project']> } = {
      ceilingUsd,
      spentUsd: () => ledgerSpendUsd(ctx.db, { projectId: ctx.project.id, jobId: ctx.job.id }),
      estimateUsd: (tokens) => aiCallEstimateUsd(ctx.providers.ai.info, deps.qaModel, tokens),
      project: { capUsd: frameCapUsd, spentUsd: () => ledgerSpendUsd(ctx.db, { projectId: ctx.project.id }) },
    };
    const segmentMap = segmentMapOf(timeline, titles);
    const brandRules = brandRulesOf(guide.content.profile);
    const hasNarrator = !!guide.content.profile.visual.narrator;
    // What an earlier try of this job was answered, and which frames it chose (KI-969).
    const mostFrames = deps.maxReviewFrames ?? MAX_REVIEW_FRAMES;
    const chosenFor = [cut.id, deps.qaModel, ceilingUsd, frameCapUsd, mostFrames].join('|');
    const saved = await savedReview(ctx);
    const reviewFrameOf = (x: FrameSample): ReviewFrame => ({ sample: x, label: frameLabel(x), transcript: spokenAt(srt, x.atMs) });
    // The review's size is capped, and fitted to what it may cost: a longer cut's frames are sampled evenly down to the
    // cap, and further until every call of the review fits its ceilings (a review that did not fit was not started, and
    // the episode stopped with no way on). The report says how many frames were left out.
    const [spentJob, spentProject] = [await budget.spentUsd(), await budget.project.spentUsd()];
    const answered = (system: string, content: string) => !!saved.answers[reviewCallKey(deps.qaModel, system, content)];
    const fits = (kept: readonly FrameSample[]) => {
      const asked = { segmentMap, claims, brandRules, narrator: hasNarrator, answered };
      const estimate = reviewEstimateUsd({ frames: kept.map(reviewFrameOf), ...asked, estimateUsd: budget.estimateUsd });
      // No price: nothing fits, and the review says so itself.
      return estimate === null || (fitsUnder(spentJob, estimate, ceilingUsd) && fitsUnder(spentProject, estimate, frameCapUsd));
    };
    const before = saved.chosen?.for === chosenFor ? saved.chosen : null;
    const { kept: samples, leftOut, forPrice } = framesToReview(sampled, mostFrames, before, fits);
    const chosen = { for: chosenFor, frames: samples.map((x) => sampled.indexOf(x)), forPrice };
    await ctx.progress(`QA of cut v${cut.version}: the vision review of ${samples.length} frames${leftOut ? ` (${leftOut} of the ${sampled.length} sampled were left out: the review looks at ${samples.length} at most${forPrice ? `, ${forPrice} fewer than its size allows so that it fits the ${usd(ceilingUsd)} it may cost` : ''})` : ''}`, { cutId: cut.id, frames: samples.length, framesLeftOut: leftOut });
    const extracted = await runs.frames(master, samples, join(dir, 'frames'), { width: deps.frameWidth ?? FRAME_WIDTH, masterMs });
    const frames: ReviewFrame[] = extracted.map(reviewFrameOf);
    const sheets = await contactSheets(extracted.map((x) => ({ image: x.file, label: frameLabel(x) })));
    const review = await reviewFrames(ctx, {
      qaModel: deps.qaModel,
      sheets,
      frames,
      segmentMap,
      claims,
      brandRules,
      narrator: hasNarrator,
      segmentKeys: new Set(segs.map((s) => s.key)),
      retry: ctx.job.attempts < ctx.job.maxAttempts,
      budget,
      kept: {
        of: (key) => saved.answers[key],
        keep: async (key, answer) => {
          saved.answers[key] = answer;
          const checkpoint = { version: SAVED_REVIEW_VERSION, chosen, answers: saved.answers } satisfies SavedReview;
          const write = () => ctx.db.job.update({ where: { id: ctx.job.id }, data: { checkpoint } });
          await writeAgain(write, { signal: ctx.signal });
        },
      },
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
        ...(presenter ? { presenter } : {}),
      },
      review: {
        status: review.status,
        model: deps.qaModel,
        calls: review.calls,
        sheets: review.sheets,
        frames: review.frames,
        // The cap is never silent: how many frames were sampled, and how many of them the review did not look at.
        framesSampled: sampled.length,
        framesLeftOut: leftOut,
        // Of those, the frames left out so that the review fits what it may cost (KI-937).
        framesLeftOutForPrice: forPrice,
        failures: review.failures,
        estimatedUsd: review.estimatedUsd,
        ceilingUsd,
        frameCapUsd,
        // True: the review failed for its price (no price, or over a ceiling), and a re-run as it is changes nothing.
        budgetRefused: review.budget,
      },
    });
    const blocking = doc.blockingErrors.length;
    const report = await saveReport(ctx, cut.id, own?.id ?? null, { overallScore: doc.overallScore, hasBlockingErrors: blocking > 0, reviewerModel: deps.qaModel, findings: doc });
    await ctx.progress(`QA of cut v${cut.version}: ${blocking ? `${blocking} blocking finding(s)` : 'nothing blocks'}, ${doc.warnings.length} warning(s), score ${doc.overallScore} (for display)${review.status === 'failed' ? (review.budget ? '; the vision review was not made in full (its price)' : '; the vision review is not complete') : ''}${leftOut ? `; ${leftOut} sampled frame(s) were not looked at` : ''}`, {
      cutId: cut.id,
      reportId: report.id,
      blocking,
      warnings: doc.warnings.length,
    });
    return { cutId: cut.id, reportId: report.id, hasBlockingErrors: blocking > 0, blocking, warnings: doc.warnings.length, overallScore: doc.overallScore, scoreUse: QA_SCORE_USE, review: review.status, reviewBudgetRefused: review.budget, framesLeftOut: leftOut };
  } finally {
    await removeDir(dir);
  }
}

const FrameAssetScenes = z.looseObject({
  report: z.looseObject({
    scenes: z.array(z.looseObject({ template: z.string(), startMs: z.number(), endMs: z.number() })),
    narrator: z.looseObject({ onMs: z.number() }).optional(),
  }),
});

/** The length of a set of spans' union (ms). */
const unionMs = (spans: readonly { startMs: number; endMs: number }[]) => {
  let total = 0;
  let end = -Infinity;
  for (const x of [...spans].sort((a, b) => a.startMs - b.startMs)) {
    const from = Math.max(x.startMs, end);
    if (x.endMs > from) total += x.endMs - from;
    end = Math.max(end, x.endMs);
  }
  return total;
};

/**
 * Each segment's presenter time as its render recorded it (presenterCoverage): a story's from its render's
 * report.presenter (none: a render made without him, counted as 0 and listed as unmeasured); a connective segment's
 * from its frame report, his presenter scenes full frame and the narrator's time over the cold open's clips.
 */
async function presenterTimes(db: Database, segs: readonly Pick<EpisodeManifestSegment, 'key' | 'role' | 'assetId'>[], durationOf: ReadonlyMap<string, number>): Promise<PresenterTime[]> {
  const out: PresenterTime[] = [];
  for (const s of segs) {
    const durationMs = durationOf.get(s.key) ?? 0;
    if (s.role === 'STORY') {
      const render = await db.animationRender.findFirst({ where: { assetId: s.assetId }, orderBy: { createdAt: 'desc' }, select: { report: true } });
      const presenter = AnimationPresenterReport.safeParse((render?.report as { presenter?: unknown } | null)?.presenter);
      out.push({ key: s.key, role: s.role, durationMs, fullFrameMs: 0, narratorMs: presenter.success ? presenter.data.onMs : 0, measured: presenter.success });
      continue;
    }
    const asset = await db.mediaAsset.findUnique({ where: { id: s.assetId }, select: { metadata: true } });
    const meta = FrameAssetScenes.safeParse(asset?.metadata);
    out.push({
      key: s.key,
      role: s.role,
      durationMs,
      fullFrameMs: meta.success ? unionMs(meta.data.report.scenes.filter((x) => x.template === 'presenter')) : 0,
      narratorMs: meta.data?.report.narrator?.onMs ?? 0,
      measured: meta.success,
    });
  }
  return out;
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
