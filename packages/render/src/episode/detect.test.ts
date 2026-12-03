import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSilences } from '../loudness.ts';
import {
  assessDetections,
  atJoin,
  type DetectFinding,
  type Detections,
  detectArgs,
  joinPoints,
  joinWindows,
  parseBlackdetect,
  parseDetections,
  parseEbur128,
  parseFreezedetect,
} from './detect.ts';
import type { SegmentTiming } from './normalise.ts';

/**
 * The detector's parsers on stderr recorded from ffmpeg 6.1.1, and the §9.1
 * thresholds. Fixtures (fixtures/*.stderr.txt), made with testsrc 320x180 at
 * 30 fps and x264/AAC, then the detector command of detectArgs:
 * - detect-master: 24 s; black 3–5.5 s, 11.7–12.4 s and from 23 s to the end;
 *   frames 390–509 frozen (13–17 s); a 0.2-amplitude 440 Hz tone silent at
 *   7–8.5 s, 15–17.5 s and 19.3–20.8 s.
 * - detect-eof: 12 s; black (so frozen too) from 8 s to the end, the tone
 *   silent from 9 s to the end: runs still open when the input ends.
 * - ebur128-framelog: `ebur128=peak=true` with its default per-100 ms lines.
 * - ebur128-silent: digital silence.
 */

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.stderr.txt`, import.meta.url), 'utf8');
const MASTER = fixture('detect-master');
const EOF = fixture('detect-eof');

/** The master fixture as an episode: joins at 6, 12 and 20 s. */
const SEGMENTS: SegmentTiming[] = [
  { segmentKey: 'COLD_OPEN', role: 'COLD_OPEN', startMs: 0, durationMs: 6000 },
  { segmentKey: 'INTRO', role: 'INTRO', startMs: 6000, durationMs: 6000 },
  { segmentKey: 'S1', role: 'STORY', startMs: 12_000, durationMs: 8000 },
  { segmentKey: 'CONCLUSION', role: 'CONCLUSION', startMs: 20_000, durationMs: 4000 },
];

describe('the detector command', () => {
  it('decodes the master once with the four detectors (ebur128 without its per-frame lines)', () => {
    expect(detectArgs('master.mp4')).toEqual([
      '-hide_banner', '-nostats', '-i', 'master.mp4',
      '-vf', 'blackdetect=d=0.5:pix_th=0.10,freezedetect=n=-60dB:d=3',
      '-af', 'silencedetect=n=-50dB:d=1.2,ebur128=peak=true:framelog=verbose',
      '-f', 'null', '-',
    ]);
  });
});

describe('parsing recorded detector logs', () => {
  it('blackdetect: every run; at the end of the input the end is the last frame', () => {
    expect(parseBlackdetect(MASTER)).toEqual([
      { startMs: 3000, endMs: 5500 },
      { startMs: 11_700, endMs: 12_400 },
      { startMs: 23_000, endMs: 23_967 },
    ]);
    expect(parseBlackdetect(EOF)).toEqual([{ startMs: 8000, endMs: 11_967 }]);
    expect(parseBlackdetect('no black here')).toEqual([]);
  });

  it('freezedetect: start and end; a freeze still open at the end runs to the duration', () => {
    expect(parseFreezedetect(MASTER, 24_000)).toEqual([{ startMs: 13_000, endMs: 17_000 }]);
    expect(parseFreezedetect(EOF, 12_000)).toEqual([{ startMs: 8000, endMs: 12_000 }]);
  });

  it('silencedetect (the existing parser): ends past the duration are clamped', () => {
    expect(parseSilences(MASTER, 24_000)).toEqual([
      { startMs: 7000, endMs: 8500 },
      { startMs: 15_000, endMs: 17_500 },
      { startMs: 19_300, endMs: 20_800 },
    ]);
    expect(parseSilences(EOF, 12_000)).toEqual([{ startMs: 9000, endMs: 12_000 }]);
  });

  it('ebur128: the closing summary, never the per-frame lines', () => {
    expect(parseEbur128(MASTER)).toEqual({ integratedLufs: -14.9, thresholdLufs: -24.9, lra: 3.6, lraLowLufs: -18.3, lraHighLufs: -14.7, truePeakDb: -13.6 });
    const framelog = fixture('ebur128-framelog');
    expect(framelog).toMatch(/t: 0\.0999792 .* I: -70\.0 LUFS/);
    expect(parseEbur128(framelog)).toEqual({ integratedLufs: -21.1, thresholdLufs: -31.1, lra: 0, lraLowLufs: 0, lraHighLufs: 0, truePeakDb: -18.1 });
    expect(parseEbur128(fixture('ebur128-silent'))).toEqual({ integratedLufs: -70, thresholdLufs: 0, lra: 0, lraLowLufs: 0, lraHighLufs: 0, truePeakDb: -Infinity });
    expect(() => parseEbur128('frame=  300 fps=0.0')).toThrow(/no loudness summary/);
    expect(() => parseEbur128('Summary:\n  Integrated loudness:\n    I: -14.0 LUFS\n')).toThrow(/Threshold/);
  });

  it('reads one log into all four', () => {
    const d = parseDetections(MASTER, 24_000);
    expect(d.black).toHaveLength(3);
    expect(d.freeze).toEqual([{ startMs: 13_000, endMs: 17_000 }]);
    expect(d.silence).toHaveLength(3);
    expect(d.loudness.integratedLufs).toBe(-14.9);
  });
});

describe('join windows', () => {
  it('are ±0.6 s around each join between two segments, not the start or end of the master', () => {
    expect(joinPoints(SEGMENTS)).toEqual([6000, 12_000, 20_000]);
    expect(joinWindows(SEGMENTS)).toEqual([
      { startMs: 5400, endMs: 6600 },
      { startMs: 11_400, endMs: 12_600 },
      { startMs: 19_400, endMs: 20_600 },
    ]);
    expect(joinWindows(SEGMENTS.slice(0, 1))).toEqual([]);
  });

  it('a run is at a join when it overlaps a window', () => {
    const w = joinWindows(SEGMENTS);
    expect(atJoin({ startMs: 11_700, endMs: 12_400 }, w)).toBe(true);
    expect(atJoin({ startMs: 4000, endMs: 5401 }, w)).toBe(true);
    expect(atJoin({ startMs: 4000, endMs: 5400 }, w)).toBe(false);
    expect(atJoin({ startMs: 7000, endMs: 8500 }, w)).toBe(false);
  });
});

const only = (f: DetectFinding[], check: DetectFinding['check']) => f.filter((x) => x.check === check).map(({ check: _, detail: __, ...rest }) => rest);

describe('the §9.1 thresholds', () => {
  it('on the recorded master: blocking and warnings where the table puts them', () => {
    const f = assessDetections(parseDetections(MASTER, 24_000), SEGMENTS);
    expect(only(f, 'black')).toEqual([
      // 2.5 s: ≥ 1.0 s blocks anywhere (it also touches the join at 6 s).
      { severity: 'blocking', segmentKey: 'COLD_OPEN', atMs: 3000, endMs: 5500, atJoin: true, measured: 2500, threshold: 1000 },
      // 0.7 s across the join at 12 s: a warning.
      { severity: 'warning', segmentKey: 'S1', atMs: 11_700, endMs: 12_400, atJoin: true, measured: 700, threshold: 500 },
      // 0.97 s at the end, away from any join: blocks.
      { severity: 'blocking', segmentKey: 'CONCLUSION', atMs: 23_000, endMs: 23_967, atJoin: false, measured: 967, threshold: 500 },
    ]);
    expect(only(f, 'black-total')).toEqual([{ severity: 'blocking', measured: 4167, threshold: 3000 }]);
    expect(only(f, 'freeze')).toEqual([{ severity: 'warning', segmentKey: 'S1', atMs: 13_000, endMs: 17_000, atJoin: false, measured: 4000, threshold: 3000 }]);
    // 1.5 s away from a join warns, 2.5 s blocks, 1.5 s across the join at 20 s is nothing.
    expect(only(f, 'silence')).toEqual([
      { severity: 'warning', segmentKey: 'INTRO', atMs: 7000, endMs: 8500, atJoin: false, measured: 1500, threshold: 1200 },
      { severity: 'blocking', segmentKey: 'S1', atMs: 15_000, endMs: 17_500, atJoin: false, measured: 2500, threshold: 2000 },
    ]);
    expect(only(f, 'loudness')).toEqual([{ severity: 'warning', measured: 0.9, threshold: 0.5 }]);
    expect(only(f, 'true-peak')).toEqual([]);
    expect(f.find((x) => x.check === 'silence' && x.severity === 'blocking')!.detail).toBe('2.5 s of silence at 0:15.0');
    expect(f.find((x) => x.check === 'black' && x.severity === 'warning')!.detail).toBe('0.7 s of black at 0:11.7, at a join');
  });

  it('on runs still open at the end of the input', () => {
    const f = assessDetections(parseDetections(EOF, 12_000), [{ segmentKey: 'S1', role: 'STORY', startMs: 0, durationMs: 12_000 }]);
    expect(f.map((x) => [x.check, x.severity, x.measured])).toEqual([
      ['black', 'blocking', 3967],
      ['black-total', 'blocking', 3967],
      ['freeze', 'warning', 4000],
      ['silence', 'blocking', 3000],
      ['loudness', 'blocking', 1.1],
    ]);
  });

  const quiet: Detections = { black: [], freeze: [], silence: [], loudness: { integratedLufs: -14, thresholdLufs: -24, lra: 4, lraLowLufs: -18, lraHighLufs: -13, truePeakDb: -1.2 } };
  const assess = (d: Partial<Detections>, loud: Partial<Detections['loudness']> = {}) =>
    assessDetections({ ...quiet, ...d, loudness: { ...quiet.loudness, ...loud } }, SEGMENTS).map((x) => `${x.check}:${x.severity}`);

  it('a clean master has no findings', () => {
    expect(assess({})).toEqual([]);
  });

  it('black: ≥ 0.5 s away from a join or ≥ 1.0 s anywhere blocks; under 1.0 s at a join warns; over 3 s in all blocks', () => {
    expect(assess({ black: [{ startMs: 8000, endMs: 8500 }] })).toEqual(['black:blocking']);
    expect(assess({ black: [{ startMs: 8000, endMs: 8499 }] })).toEqual([]);
    expect(assess({ black: [{ startMs: 5500, endMs: 6490 }] })).toEqual(['black:warning']);
    expect(assess({ black: [{ startMs: 5500, endMs: 6500 }] })).toEqual(['black:blocking']);
    // Three 0.99 s dips at the joins and a 0.1 s flash: each allowed, 3.07 s in all is not.
    expect(assess({ black: [{ startMs: 5500, endMs: 6490 }, { startMs: 11_500, endMs: 12_490 }, { startMs: 19_500, endMs: 20_490 }, { startMs: 9000, endMs: 9100 }] })).toEqual([
      'black:warning',
      'black:warning',
      'black:warning',
      'black-total:blocking',
    ]);
  });

  it('frozen picture: 3–6 s warns, 6 s blocks', () => {
    expect(assess({ freeze: [{ startMs: 1000, endMs: 3999 }] })).toEqual([]);
    expect(assess({ freeze: [{ startMs: 1000, endMs: 4000 }] })).toEqual(['freeze:warning']);
    expect(assess({ freeze: [{ startMs: 1000, endMs: 6999 }] })).toEqual(['freeze:warning']);
    expect(assess({ freeze: [{ startMs: 1000, endMs: 7000 }] })).toEqual(['freeze:blocking']);
  });

  it('silence: 1.2–2.0 s warns away from a join and is allowed at one; 2.0 s blocks anywhere', () => {
    expect(assess({ silence: [{ startMs: 8000, endMs: 9199 }] })).toEqual([]);
    expect(assess({ silence: [{ startMs: 8000, endMs: 9200 }] })).toEqual(['silence:warning']);
    expect(assess({ silence: [{ startMs: 11_000, endMs: 12_990 }] })).toEqual([]);
    expect(assess({ silence: [{ startMs: 11_000, endMs: 13_000 }] })).toEqual(['silence:blocking']);
  });

  it('loudness: outside −14 ± 0.5 warns, outside ± 1.0 blocks; silence (−70 LUFS) blocks', () => {
    expect(assess({}, { integratedLufs: -14.5 })).toEqual([]);
    expect(assess({}, { integratedLufs: -13.4 })).toEqual(['loudness:warning']);
    expect(assess({}, { integratedLufs: -15 })).toEqual(['loudness:warning']);
    expect(assess({}, { integratedLufs: -15.1 })).toEqual(['loudness:blocking']);
    expect(assess({}, { integratedLufs: -70, truePeakDb: -Infinity })).toEqual(['loudness:blocking']);
  });

  it('true peak: above −1.0 dBTP warns, above −0.5 blocks', () => {
    expect(assess({}, { truePeakDb: -1 })).toEqual([]);
    expect(assess({}, { truePeakDb: -0.9 })).toEqual(['true-peak:warning']);
    expect(assess({}, { truePeakDb: -0.5 })).toEqual(['true-peak:warning']);
    expect(assess({}, { truePeakDb: -0.4 })).toEqual(['true-peak:blocking']);
  });
});
