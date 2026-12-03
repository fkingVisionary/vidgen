import { parseSilences, type Span } from '../loudness.ts';
import { ffmpegBin, run } from '../mix.ts';
import type { SegmentTiming } from './normalise.ts';

/**
 * The deterministic QA pass over a master (design §9.1): one decode with
 * blackdetect and freezedetect on the picture, silencedetect and ebur128 on
 * the sound; the log is parsed into spans and the integrated loudness and
 * true peak, then held against the thresholds. Black and silence near a join
 * between segments are judged more leniently than the same anywhere else.
 */

export const DETECT_FILTERS = {
  black: 'blackdetect=d=0.5:pix_th=0.10',
  freeze: 'freezedetect=n=-60dB:d=3',
  silence: 'silencedetect=n=-50dB:d=1.2',
  /** framelog=verbose keeps the per-100 ms lines out of the log at the default level; the summary is still printed. */
  loudness: 'ebur128=peak=true:framelog=verbose',
} as const;

/** The one-pass detector over a master: everything it finds is in the stderr log. */
export const detectArgs = (input: string) => [
  '-hide_banner',
  '-nostats',
  '-i',
  input,
  '-vf',
  `${DETECT_FILTERS.black},${DETECT_FILTERS.freeze}`,
  '-af',
  `${DETECT_FILTERS.silence},${DETECT_FILTERS.loudness}`,
  '-f',
  'null',
  '-',
];

const ms = (sec: string) => Math.max(0, Math.round(Number(sec) * 1000));
/** A number as ffmpeg prints it (no capture group). */
const NUM = String.raw`-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?`;

/** blackdetect's runs (`black_start:4 black_end:6 black_duration:2`). At the end of the input it reports the last frame's time as the end. */
export const parseBlackdetect = (stderr: string): Span[] =>
  [...stderr.matchAll(new RegExp(String.raw`black_start:\s*(${NUM})\s+black_end:\s*(${NUM})`, 'g'))].map((m) => ({ startMs: ms(m[1]!), endMs: ms(m[2]!) }));

/** freezedetect's runs; one still frozen when the input ends is reported without an end, and runs to `durationMs`. */
export const parseFreezedetect = (stderr: string, durationMs: number): Span[] => {
  const out: Span[] = [];
  let open: number | null = null;
  for (const m of stderr.matchAll(new RegExp(String.raw`lavfi\.freezedetect\.freeze_(start|end):\s*(${NUM})`, 'g'))) {
    if (m[1] === 'start') open = ms(m[2]!);
    else if (open !== null) {
      out.push({ startMs: open, endMs: Math.min(ms(m[2]!), durationMs) });
      open = null;
    }
  }
  if (open !== null && open < durationMs) out.push({ startMs: open, endMs: durationMs });
  return out;
};

export interface Ebur128Summary {
  integratedLufs: number;
  /** The relative gate of the integrated measurement. */
  thresholdLufs: number;
  lra: number;
  lraLowLufs: number;
  lraHighLufs: number;
  /** −Infinity for digital silence. */
  truePeakDb: number;
}

/** ebur128's closing summary (the last one in the log). Silence reads −70 LUFS and a −inf peak. */
export const parseEbur128 = (stderr: string): Ebur128Summary => {
  const at = stderr.lastIndexOf('Summary:');
  if (at < 0) throw new Error('ffmpeg printed no loudness summary (ebur128)');
  const summary = stderr.slice(at);
  const value = (section: string, label: string) => {
    const s = summary.indexOf(section);
    if (s < 0) throw new Error(`The loudness summary has no "${section}" section`);
    const m = new RegExp(String.raw`${label}:\s*(-?inf|${NUM})\s*(?:LUFS|LU|dBFS)`).exec(summary.slice(s));
    if (!m) throw new Error(`The loudness summary has no "${label}" under "${section}"`);
    return /inf$/.test(m[1]!) ? (m[1]!.startsWith('-') ? -Infinity : Infinity) : Number(m[1]);
  };
  return {
    integratedLufs: value('Integrated loudness:', 'I'),
    thresholdLufs: value('Integrated loudness:', 'Threshold'),
    lra: value('Loudness range:', 'LRA'),
    lraLowLufs: value('Loudness range:', 'LRA low'),
    lraHighLufs: value('Loudness range:', 'LRA high'),
    truePeakDb: value('True peak:', 'Peak'),
  };
};

export interface Detections {
  black: Span[];
  freeze: Span[];
  silence: Span[];
  loudness: Ebur128Summary;
}

/** Everything one detector log says (durationMs: the master's, for runs still open when it ends). */
export const parseDetections = (stderr: string, durationMs: number): Detections => ({
  black: parseBlackdetect(stderr),
  freeze: parseFreezedetect(stderr, durationMs),
  silence: parseSilences(stderr, durationMs),
  loudness: parseEbur128(stderr),
});

/** Run the one-pass detector over a master. */
export const detectMaster = async (input: string, durationMs: number, signal?: AbortSignal): Promise<Detections> =>
  parseDetections((await run(ffmpegBin(), detectArgs(input), signal)).stderr, durationMs);

// ── Thresholds ───────────────────────────────────────────────────────────────

/** The §9.1 thresholds for what the detector finds (ms, LUFS, LU, dBTP). */
export const DETECT_THRESHOLDS = {
  /** ± this much around each join between two segments. */
  joinWindowMs: 600,
  black: { blockingMs: 1000, outsideJoinMs: 500, totalMs: 3000 },
  freeze: { blockingMs: 6000, warningMs: 3000 },
  silence: { blockingMs: 2000, warningMs: 1200 },
  loudness: { targetLufs: -14, blockingLu: 1, warningLu: 0.5 },
  truePeak: { blockingDb: -0.5, warningDb: -1 },
} as const;

/** The joins of a timeline: where one segment ends and the next begins (not the start or end of the master). */
export const joinPoints = (segments: readonly Pick<SegmentTiming, 'startMs'>[]): number[] =>
  segments
    .slice(1)
    .map((s) => s.startMs)
    .sort((a, b) => a - b);

/** The join windows: ± joinWindowMs around each join. */
export const joinWindows = (segments: readonly Pick<SegmentTiming, 'startMs'>[], windowMs: number = DETECT_THRESHOLDS.joinWindowMs): Span[] =>
  joinPoints(segments).map((j) => ({ startMs: j - windowMs, endMs: j + windowMs }));

/** A run is at a join when it overlaps a join window (a dip or pause across, or next to, the cut). */
export const atJoin = (run: Span, windows: readonly Span[]) => windows.some((w) => run.startMs < w.endMs && run.endMs > w.startMs);

export type DetectCheck = 'black' | 'black-total' | 'freeze' | 'silence' | 'loudness' | 'true-peak';

export interface DetectFinding {
  check: DetectCheck;
  severity: 'blocking' | 'warning';
  /** The segment the run lies (mostly) in; absent for whole-master checks (loudness, true peak, total black). */
  segmentKey?: string;
  atMs?: number;
  endMs?: number;
  /** Whether the run overlaps a join window. */
  atJoin?: boolean;
  detail: string;
  /** What was measured: ms for runs, LU from the target for loudness, dBTP for the peak. */
  measured: number;
  /** The limit it broke, in the same unit. */
  threshold: number;
}

/** m:ss.s on the master. */
const clock = (t: number) => {
  const tenths = Math.round(Math.max(0, t) / 100);
  const m = Math.floor(tenths / 600);
  const rest = tenths - m * 600;
  return `${m}:${String(Math.floor(rest / 10)).padStart(2, '0')}.${rest % 10}`;
};
const secs = (t: number) => `${(t / 1000).toFixed(1)} s`;

/** The segment holding a time (the last one starting at or before it). */
const segmentAt = (segments: readonly SegmentTiming[], t: number) => {
  let found: SegmentTiming | undefined;
  for (const s of segments) if (s.startMs <= t) found = s;
  return found;
};

/**
 * Holds the detections against the §9.1 thresholds. `segments`: the master's
 * timeline in playback order (their starts give the joins; each run is
 * attributed to the segment its midpoint lies in).
 * - Black: a run ≥ 1.0 s anywhere, or ≥ 0.5 s not at a join, blocks; 0.5–1.0 s at a join warns; more than 3 s in all blocks.
 * - Frozen picture: ≥ 6 s blocks; 3–6 s warns (an illustrated still with a slow camera can be legitimately still).
 * - Silence: ≥ 2.0 s blocks; 1.2–2.0 s warns unless it is at a join.
 * - Integrated loudness: outside −14 ± 1.0 LUFS blocks, outside ± 0.5 warns.
 * - True peak: above −0.5 dBTP blocks, above −1.0 dBTP warns.
 */
export const assessDetections = (d: Detections, segments: readonly SegmentTiming[], t = DETECT_THRESHOLDS): DetectFinding[] => {
  const windows = joinWindows(segments, t.joinWindowMs);
  const findings: DetectFinding[] = [];
  const span = (run: Span) => {
    const seg = segmentAt(segments, (run.startMs + run.endMs) / 2);
    return { ...(seg ? { segmentKey: seg.segmentKey } : {}), atMs: run.startMs, endMs: run.endMs, atJoin: atJoin(run, windows) };
  };

  for (const run of d.black) {
    const len = run.endMs - run.startMs;
    const where = span(run);
    const at = `${secs(len)} of black at ${clock(run.startMs)}`;
    if (len >= t.black.blockingMs) findings.push({ check: 'black', severity: 'blocking', ...where, detail: `${at}: ${secs(t.black.blockingMs)} or more anywhere`, measured: len, threshold: t.black.blockingMs });
    else if (len >= t.black.outsideJoinMs && !where.atJoin)
      findings.push({ check: 'black', severity: 'blocking', ...where, detail: `${at}, away from any join`, measured: len, threshold: t.black.outsideJoinMs });
    else if (len >= t.black.outsideJoinMs) findings.push({ check: 'black', severity: 'warning', ...where, detail: `${at}, at a join`, measured: len, threshold: t.black.outsideJoinMs });
  }
  const totalBlack = d.black.reduce((n, r) => n + (r.endMs - r.startMs), 0);
  if (totalBlack > t.black.totalMs)
    findings.push({ check: 'black-total', severity: 'blocking', detail: `${secs(totalBlack)} of black in all, more than ${secs(t.black.totalMs)}`, measured: totalBlack, threshold: t.black.totalMs });

  for (const run of d.freeze) {
    const len = run.endMs - run.startMs;
    const where = span(run);
    if (len >= t.freeze.blockingMs) findings.push({ check: 'freeze', severity: 'blocking', ...where, detail: `the picture is frozen for ${secs(len)} at ${clock(run.startMs)}`, measured: len, threshold: t.freeze.blockingMs });
    else if (len >= t.freeze.warningMs) findings.push({ check: 'freeze', severity: 'warning', ...where, detail: `the picture is still for ${secs(len)} at ${clock(run.startMs)}`, measured: len, threshold: t.freeze.warningMs });
  }

  for (const run of d.silence) {
    const len = run.endMs - run.startMs;
    const where = span(run);
    if (len >= t.silence.blockingMs) findings.push({ check: 'silence', severity: 'blocking', ...where, detail: `${secs(len)} of silence at ${clock(run.startMs)}`, measured: len, threshold: t.silence.blockingMs });
    else if (len >= t.silence.warningMs && !where.atJoin)
      findings.push({ check: 'silence', severity: 'warning', ...where, detail: `${secs(len)} of silence at ${clock(run.startMs)}, away from any join`, measured: len, threshold: t.silence.warningMs });
  }

  // Loudness: measured and threshold are the distance from the target in LU.
  const { integratedLufs, truePeakDb } = d.loudness;
  const off = +Math.abs(integratedLufs - t.loudness.targetLufs).toFixed(2);
  const level = `integrated loudness ${integratedLufs} LUFS`;
  if (!(off <= t.loudness.blockingLu))
    findings.push({ check: 'loudness', severity: 'blocking', detail: `${level}, outside ${t.loudness.targetLufs} ± ${t.loudness.blockingLu}`, measured: off, threshold: t.loudness.blockingLu });
  else if (off > t.loudness.warningLu)
    findings.push({ check: 'loudness', severity: 'warning', detail: `${level}, outside ${t.loudness.targetLufs} ± ${t.loudness.warningLu}`, measured: off, threshold: t.loudness.warningLu });

  if (truePeakDb > t.truePeak.blockingDb)
    findings.push({ check: 'true-peak', severity: 'blocking', detail: `true peak ${truePeakDb} dBTP, above ${t.truePeak.blockingDb}`, measured: truePeakDb, threshold: t.truePeak.blockingDb });
  else if (truePeakDb > t.truePeak.warningDb)
    findings.push({ check: 'true-peak', severity: 'warning', detail: `true peak ${truePeakDb} dBTP, above ${t.truePeak.warningDb}`, measured: truePeakDb, threshold: t.truePeak.warningDb });

  return findings;
};
