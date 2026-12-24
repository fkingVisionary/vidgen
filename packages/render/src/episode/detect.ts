import type { RenderSpec } from '@docengine/core';
import { pictureCover, sceneTimings } from '../compositions/timing.ts';
import { FFMPEG_NUMBER as NUM, parseSilences, type Span } from '../loudness.ts';
import { ffmpegBin, run, RUN_BACKSTOP_MS, spawnWithin } from '../mix.ts';
import { FRAME_SCAN, FrameReducer, type FrameStats } from './frame-scan.ts';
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

/**
 * The one decode of a finished file (FILECHECK-1, KI-897): the master's four detectors at full size, unchanged, so
 * black, frozen, silence and loudness mean what they mean for a master (their findings are in the stderr log), and
 * beside them every frame as one small rgb24 picture on stdout, in order, none dropped or doubled (passthrough), for
 * the flash and blank rules (frame-scan.ts). A file with no sound still scans (the optional map). Every option here
 * exists in ffmpeg 5.1, the production image's.
 */
export const fileScanArgs = (input: string): string[] => [
  '-hide_banner',
  '-nostats',
  '-i',
  input,
  '-filter_complex',
  `[0:v:0]split=2[full][small];[full]${DETECT_FILTERS.black},${DETECT_FILTERS.freeze}[v0];[small]scale=${FRAME_SCAN.width}:${FRAME_SCAN.height}:flags=area,format=rgb24[v1]`,
  '-map',
  '[v0]',
  '-map',
  '0:a:0?',
  '-af',
  `${DETECT_FILTERS.silence},${DETECT_FILTERS.loudness}`,
  '-f',
  'null',
  '/dev/null',
  '-map',
  '[v1]',
  '-fps_mode',
  'passthrough',
  '-f',
  'rawvideo',
  'pipe:1',
];

const ms = (sec: string) => Math.max(0, Math.round(Number(sec) * 1000));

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
  /** Null when ebur128 printed no summary: the master has no sound (ffmpeg ignores the audio filters then). */
  loudness: Ebur128Summary | null;
}

/** Everything one detector log says (durationMs: the master's, for runs still open when it ends). */
export const parseDetections = (stderr: string, durationMs: number): Detections => ({
  black: parseBlackdetect(stderr),
  freeze: parseFreezedetect(stderr, durationMs),
  silence: parseSilences(stderr, durationMs),
  // A summary that is there but unreadable still throws: that is a log this parser does not know.
  loudness: stderr.includes('Summary:') ? parseEbur128(stderr) : null,
});

/** What a pass over a finished file is called when it is stopped at its deadline. */
const SCANNING = 'looking through the finished video';

/** Run the one-pass detector over a master. */
export const detectMaster = async (input: string, durationMs: number, signal?: AbortSignal): Promise<Detections> =>
  parseDetections((await run(ffmpegBin(), detectArgs(input), signal, RUN_BACKSTOP_MS, SCANNING)).stderr, durationMs);

/** What one scan of a finished file reads: the detectors' log parsed, and a few numbers of every frame. */
export interface FileScan {
  detections: Detections;
  stats: FrameStats;
}

/**
 * Scan a finished file once (fileScanArgs). Both pipes are read as they fill: the pictures go straight into the
 * reducer (some 220 MB for an 8-minute video, never held), the log is kept for parseDetections. Not run(): it holds
 * stdout as one string, and a pipe nobody reads stalls ffmpeg until the deadline. Rejects on a spawn error, a
 * non-zero exit, an abort or a log that will not parse. `backFloor`: the reducer's (the calibration test lowers it).
 */
export const scanFile = (input: string, durationMs: number, signal?: AbortSignal, backFloor?: number) =>
  new Promise<FileScan>((res, rej) => {
    // KI-933: under the package's deadline, and killed outright when stopped (spawnWithin).
    const { child, ended, done } = spawnWithin(ffmpegBin(), fileScanArgs(input), signal, RUN_BACKSTOP_MS, SCANNING);
    const frames = new FrameReducer(backFloor);
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => frames.push(d));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', (err) => rej(ended(err)));
    child.on('close', (code) => {
      if (code !== 0) return rej(ended(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-6).join('\n')}`)));
      done();
      try {
        res({ detections: parseDetections(stderr, durationMs), stats: frames.end() });
      } catch (e) {
        rej(e);
      }
    });
  });

/**
 * A story's own timeline for assessDetections: one segment from its first frame, and a new one at each scene entered
 * through the background (a dip, or a fade that meets no overlap: the picture is not fully covered at its first
 * frame), so black at a planned dip is 'at a join' exactly as a master's joins are. A cut or a cross-fade starts none.
 */
export const storySegments = (spec: Pick<RenderSpec, 'durationMs' | 'fps' | 'transitionMs' | 'scenes'>): SegmentTiming[] => {
  const timings = sceneTimings(spec);
  const starts = spec.scenes.filter((_, i) => i === 0 || pictureCover(timings, timings[i]!.from) < 1);
  return starts.map((scene, i) => {
    const startMs = i === 0 ? 0 : scene.startMs;
    return { segmentKey: scene.shotKey ?? scene.id, role: 'STORY', startMs, durationMs: (starts[i + 1]?.startMs ?? spec.durationMs) - startMs };
  });
};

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

/** A segment boundary: the start of the master, a join between two segments, or the end of the master. */
export type BoundaryKind = 'start' | 'join' | 'end';

/** ± joinWindowMs around a segment boundary (design §9.1's "join window"). */
export interface JoinWindow extends Span {
  atMs: number;
  kind: BoundaryKind;
}

/**
 * The join windows: ± joinWindowMs around every segment boundary, the
 * master's start and end included (a fade in from black at the start, or a
 * fade out or a quiet tail at the end, is the same kind of edge as a join).
 */
export const joinWindows = (segments: readonly Pick<SegmentTiming, 'startMs' | 'durationMs'>[], windowMs: number = DETECT_THRESHOLDS.joinWindowMs): JoinWindow[] => {
  if (!segments.length) return [];
  const sorted = [...segments].sort((a, b) => a.startMs - b.startMs);
  const last = sorted.at(-1)!;
  const points: { atMs: number; kind: BoundaryKind }[] = [
    { atMs: sorted[0]!.startMs, kind: 'start' },
    ...joinPoints(sorted).map((atMs) => ({ atMs, kind: 'join' as const })),
    { atMs: last.startMs + last.durationMs, kind: 'end' },
  ];
  return points.map((p) => ({ startMs: p.atMs - windowMs, endMs: p.atMs + windowMs, ...p }));
};

/** The window a run lies inside, if any: a dip at a boundary. A run that only reaches into a window is not one. */
export const windowAround = (run: Span, windows: readonly JoinWindow[]): JoinWindow | undefined => windows.find((w) => run.startMs >= w.startMs && run.endMs <= w.endMs);

/** A run is at a join when it lies inside a join window (see windowAround). */
export const atJoin = (run: Span, windows: readonly JoinWindow[]) => windowAround(run, windows) !== undefined;

/** How close (ms) a silence must come to a boundary to run across it: a frame, for the detector's resolution and the 15 ms fades. */
export const BOUNDARY_REACH_MS = 40;

/**
 * The boundary a silence runs across, if any: one it starts no later than
 * and ends no earlier than (within BOUNDARY_REACH_MS). A pause at a join is
 * the end of one part and the start of the next, so it can be longer than a
 * window; a pause that starts after the boundary belongs to the next part.
 */
export const boundaryAcross = (run: Span, windows: readonly JoinWindow[]): JoinWindow | undefined =>
  windows.find((w) => run.startMs <= w.atMs + BOUNDARY_REACH_MS && run.endMs >= w.atMs - BOUNDARY_REACH_MS);

/** 'audio': the master has no sound at all (measured 0 audio streams, threshold 1). */
export type DetectCheck = 'black' | 'black-total' | 'freeze' | 'silence' | 'loudness' | 'true-peak' | 'audio';

export interface DetectFinding {
  check: DetectCheck;
  severity: 'blocking' | 'warning';
  /** The segment the run lies (mostly) in; absent for whole-master checks (loudness, true peak, total black). */
  segmentKey?: string;
  atMs?: number;
  endMs?: number;
  /** Whether the run is excused as part of a segment boundary: black inside a join window, silence across a boundary. */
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

/** Where a boundary is, in a finding's words. */
const AT_BOUNDARY: Record<BoundaryKind, string> = { start: 'at the start of the master', join: 'at a join', end: 'at the end of the master' };

/**
 * Holds the detections against the §9.1 thresholds. `segments`: the master's
 * timeline in playback order (their starts give the joins, the first start
 * and the last end the master's own edges; each run is attributed to the
 * segment its midpoint lies in).
 * - Black: a run ≥ 1.0 s anywhere, or ≥ 0.5 s not inside a join window, blocks; 0.5–1.0 s inside one warns; more than 3 s in all blocks.
 * - Frozen picture: ≥ 6 s blocks; 3–6 s warns (an illustrated still with a slow camera can be legitimately still).
 * - Silence: ≥ 2.0 s blocks; 1.2–2.0 s warns unless it runs across a boundary (a pause at a join).
 * - Integrated loudness: outside −14 ± 1.0 LUFS blocks, outside ± 0.5 warns.
 * - True peak: above −0.5 dBTP blocks, above −1.0 dBTP warns.
 * - No sound at all blocks.
 * The master's start and end are boundaries like the joins.
 */
export const assessDetections = (d: Detections, segments: readonly SegmentTiming[], t = DETECT_THRESHOLDS): DetectFinding[] => {
  const windows = joinWindows(segments, t.joinWindowMs);
  const findings: DetectFinding[] = [];
  const span = (run: Span, boundary: JoinWindow | undefined) => {
    const seg = segmentAt(segments, (run.startMs + run.endMs) / 2);
    return { ...(seg ? { segmentKey: seg.segmentKey } : {}), atMs: run.startMs, endMs: run.endMs, atJoin: boundary !== undefined };
  };

  for (const run of d.black) {
    const len = run.endMs - run.startMs;
    const boundary = windowAround(run, windows);
    const where = span(run, boundary);
    const at = `${secs(len)} of black at ${clock(run.startMs)}`;
    if (len >= t.black.blockingMs) findings.push({ check: 'black', severity: 'blocking', ...where, detail: `${at}: ${secs(t.black.blockingMs)} or more anywhere`, measured: len, threshold: t.black.blockingMs });
    else if (len >= t.black.outsideJoinMs && !boundary)
      findings.push({ check: 'black', severity: 'blocking', ...where, detail: `${at}, away from any join`, measured: len, threshold: t.black.outsideJoinMs });
    else if (len >= t.black.outsideJoinMs && boundary)
      findings.push({ check: 'black', severity: 'warning', ...where, detail: `${at}, ${AT_BOUNDARY[boundary.kind]}`, measured: len, threshold: t.black.outsideJoinMs });
  }
  const totalBlack = d.black.reduce((n, r) => n + (r.endMs - r.startMs), 0);
  if (totalBlack > t.black.totalMs)
    findings.push({ check: 'black-total', severity: 'blocking', detail: `${secs(totalBlack)} of black in all, more than ${secs(t.black.totalMs)}`, measured: totalBlack, threshold: t.black.totalMs });

  for (const run of d.freeze) {
    const len = run.endMs - run.startMs;
    const where = span(run, windowAround(run, windows));
    if (len >= t.freeze.blockingMs) findings.push({ check: 'freeze', severity: 'blocking', ...where, detail: `the picture is frozen for ${secs(len)} at ${clock(run.startMs)}`, measured: len, threshold: t.freeze.blockingMs });
    else if (len >= t.freeze.warningMs) findings.push({ check: 'freeze', severity: 'warning', ...where, detail: `the picture is still for ${secs(len)} at ${clock(run.startMs)}`, measured: len, threshold: t.freeze.warningMs });
  }

  for (const run of d.silence) {
    const len = run.endMs - run.startMs;
    const where = span(run, boundaryAcross(run, windows));
    if (len >= t.silence.blockingMs) findings.push({ check: 'silence', severity: 'blocking', ...where, detail: `${secs(len)} of silence at ${clock(run.startMs)}`, measured: len, threshold: t.silence.blockingMs });
    else if (len >= t.silence.warningMs && !where.atJoin)
      findings.push({ check: 'silence', severity: 'warning', ...where, detail: `${secs(len)} of silence at ${clock(run.startMs)}, away from any join`, measured: len, threshold: t.silence.warningMs });
  }

  if (!d.loudness) {
    findings.push({ check: 'audio', severity: 'blocking', detail: 'the master has no sound: ffmpeg measured no loudness (no ebur128 summary)', measured: 0, threshold: 1 });
    return findings;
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
