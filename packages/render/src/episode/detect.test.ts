import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSilences } from '../loudness.ts';
import {
  assessDetections,
  atJoin,
  type DetectFinding,
  type Detections,
  detectArgs,
  type Ebur128Summary,
  fileScanArgs,
  joinPoints,
  joinWindows,
  parseBlackdetect,
  parseDetections,
  parseEbur128,
  parseFreezedetect,
  storySegments,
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
    expect(d.loudness!.integratedLufs).toBe(-14.9);
  });
});

describe('join windows', () => {
  it('are ±0.6 s around each segment boundary: every join, and the start and end of the master', () => {
    expect(joinPoints(SEGMENTS)).toEqual([6000, 12_000, 20_000]);
    expect(joinWindows(SEGMENTS)).toEqual([
      { startMs: -600, endMs: 600, atMs: 0, kind: 'start' },
      { startMs: 5400, endMs: 6600, atMs: 6000, kind: 'join' },
      { startMs: 11_400, endMs: 12_600, atMs: 12_000, kind: 'join' },
      { startMs: 19_400, endMs: 20_600, atMs: 20_000, kind: 'join' },
      { startMs: 23_400, endMs: 24_600, atMs: 24_000, kind: 'end' },
    ]);
    expect(joinWindows(SEGMENTS.slice(0, 1)).map((w) => w.kind)).toEqual(['start', 'end']);
    expect(joinWindows([])).toEqual([]);
  });

  it('a run is at a join only when it lies inside a window, not when it merely touches one', () => {
    const w = joinWindows(SEGMENTS);
    expect(atJoin({ startMs: 11_700, endMs: 12_400 }, w)).toBe(true);
    expect(atJoin({ startMs: 5400, endMs: 6600 }, w)).toBe(true);
    expect(atJoin({ startMs: 4000, endMs: 5401 }, w)).toBe(false);
    expect(atJoin({ startMs: 6590, endMs: 7490 }, w)).toBe(false);
    expect(atJoin({ startMs: 7000, endMs: 8500 }, w)).toBe(false);
    // The master's start and end are boundaries too.
    expect(atJoin({ startMs: 0, endMs: 550 }, w)).toBe(true);
    expect(atJoin({ startMs: 23_450, endMs: 24_000 }, w)).toBe(true);
  });
});

const only = (f: DetectFinding[], check: DetectFinding['check']) => f.filter((x) => x.check === check).map(({ check: _, detail: __, ...rest }) => rest);

describe('the §9.1 thresholds', () => {
  it('on the recorded master: blocking and warnings where the table puts them', () => {
    const f = assessDetections(parseDetections(MASTER, 24_000), SEGMENTS);
    expect(only(f, 'black')).toEqual([
      // 2.5 s: ≥ 1.0 s blocks anywhere (it touches the window of the join at 6 s, but is not inside it).
      { severity: 'blocking', segmentKey: 'COLD_OPEN', atMs: 3000, endMs: 5500, atJoin: false, measured: 2500, threshold: 1000 },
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

  const level: Ebur128Summary = { integratedLufs: -14, thresholdLufs: -24, lra: 4, lraLowLufs: -18, lraHighLufs: -13, truePeakDb: -1.2 };
  const quiet: Detections & { loudness: Ebur128Summary } = { black: [], freeze: [], silence: [], loudness: level };
  const assess = (d: Partial<Detections>, loud: Partial<Ebur128Summary> = {}) =>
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

  it('black is excused only inside a join window: a run that starts just inside one and runs on blocks', () => {
    // 0.9 s from 0.59 s after the join at 6 s: it touches the window, but it is the next part's own black.
    const late = assessDetections({ ...quiet, black: [{ startMs: 6590, endMs: 7490 }] }, SEGMENTS);
    expect(late.map((x) => [x.check, x.severity, x.atJoin, x.detail])).toEqual([['black', 'blocking', false, '0.9 s of black at 0:06.6, away from any join']]);
    // The same 0.9 s across the join is the join's dip, long: a warning.
    expect(assess({ black: [{ startMs: 5500, endMs: 6400 }] })).toEqual(['black:warning']);
  });

  it('silence is excused at a join only when it runs across the boundary, not when it starts just after it', () => {
    expect(assess({ silence: [{ startMs: 5200, endMs: 6700 }] })).toEqual([]);
    // The outgoing part's tail silence up to the join (its 15 ms fade-in aside) counts as the join's pause.
    expect(assess({ silence: [{ startMs: 4500, endMs: 5980 }] })).toEqual([]);
    expect(assess({ silence: [{ startMs: 6590, endMs: 8090 }] })).toEqual(['silence:warning']);
    expect(assess({ silence: [{ startMs: 4000, endMs: 5500 }] })).toEqual(['silence:warning']);
  });

  it('the start and the end of the master are boundaries: a fade from or to black and a quiet tail are judged as at a join', () => {
    const at = (d: Partial<Detections>) => assessDetections({ ...quiet, ...d }, SEGMENTS).map((x) => `${x.check}:${x.severity}:${x.detail}`);
    expect(at({ black: [{ startMs: 0, endMs: 550 }] })).toEqual(['black:warning:0.6 s of black at 0:00.0, at the start of the master']);
    expect(at({ black: [{ startMs: 23_400, endMs: 24_000 }] })).toEqual(['black:warning:0.6 s of black at 0:23.4, at the end of the master']);
    expect(at({ silence: [{ startMs: 0, endMs: 1500 }] })).toEqual([]);
    expect(at({ silence: [{ startMs: 22_500, endMs: 24_000 }] })).toEqual([]);
    // Still blocking: 1 s of black, 2 s of silence.
    expect(at({ black: [{ startMs: 0, endMs: 1000 }], silence: [{ startMs: 22_000, endMs: 24_000 }] }).map((x) => x.split(':').slice(0, 2).join(':'))).toEqual(['black:blocking', 'silence:blocking']);
  });

  it('a master without sound is a blocking finding, not an exception', () => {
    // The detector's log for a picture-only master: ffmpeg ignores the audio filters, so ebur128 prints no summary.
    const log = 'frame=   90 fps=0.0 q=-0.0 Lsize=N/A time=00:00:02.96 bitrate=N/A speed=68.4x\n';
    const d = parseDetections(log, 3000);
    expect(d.loudness).toBeNull();
    expect(assessDetections(d, [{ segmentKey: 'S1', role: 'STORY', startMs: 0, durationMs: 3000 }]).map((x) => [x.check, x.severity, x.detail])).toEqual([
      ['audio', 'blocking', 'the master has no sound: ffmpeg measured no loudness (no ebur128 summary)'],
    ]);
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

describe("a finished story file's scan (FILECHECK-1, KI-897): its one command, and its timeline for the detectors", () => {
  it('decodes once: the four detectors at full size to the null muxer, every frame as a small picture to the pipe', () => {
    expect(fileScanArgs('/tmp/render.mp4')).toEqual([
      '-hide_banner',
      '-nostats',
      '-i',
      '/tmp/render.mp4',
      '-filter_complex',
      '[0:v:0]split=2[full][small];[full]blackdetect=d=0.5:pix_th=0.10,freezedetect=n=-60dB:d=3[v0];[small]scale=96:54:flags=area,format=rgb24[v1]',
      '-map',
      '[v0]',
      '-map',
      '0:a:0?',
      '-af',
      'silencedetect=n=-50dB:d=1.2,ebur128=peak=true:framelog=verbose',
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
    ]);
    // The detectors are the master's own, so their findings mean what they mean there.
    const master = detectArgs('/tmp/render.mp4');
    const scan = fileScanArgs('/tmp/render.mp4');
    for (const filter of [...master[master.indexOf('-vf') + 1]!.split(','), ...master[master.indexOf('-af') + 1]!.split(',')]) expect(scan.join(' ')).toContain(filter);
  });

  type Scenes = Parameters<typeof storySegments>[0]['scenes'];
  const scene = (id: string, startMs: number, endMs: number, transitionIn: string, transitionOut: string, shotKey: string | null = id) => ({ id, shotKey, startMs, endMs, transitionIn, transitionOut, template: 'stage', params: {} });
  const story = (scenes: ReturnType<typeof scene>[]) => ({ durationMs: scenes.at(-1)!.endMs, fps: 30 as const, transitionMs: 400, scenes: scenes as unknown as Scenes });

  it('starts a segment at each scene entered through the background, and at no cut or cross-fade', () => {
    const s = story([
      scene('SH001', 0, 10_000, 'cut', 'dip'),
      scene('SH002', 10_000, 20_000, 'dip', 'cut'),
      scene('SH003', 20_000, 30_000, 'cut', 'fade'),
      scene('SH004', 29_600, 40_000, 'fade', 'fade'),
      // A fade that meets no overlap goes through the background as a dip does.
      scene('S5', 40_000, 50_000, 'fade', 'cut', null),
    ]);
    expect(storySegments(s)).toEqual([
      { segmentKey: 'SH001', role: 'STORY', startMs: 0, durationMs: 10_000 },
      { segmentKey: 'SH002', role: 'STORY', startMs: 10_000, durationMs: 30_000 },
      { segmentKey: 'S5', role: 'STORY', startMs: 40_000, durationMs: 10_000 },
    ]);
    // A story of cuts alone is one segment, from its first frame whatever its first scene's start says.
    expect(storySegments(story([scene('SH001', 0, 5000, 'cut', 'cut'), scene('SH002', 5000, 9000, 'cut', 'cut')]))).toEqual([{ segmentKey: 'SH001', role: 'STORY', startMs: 0, durationMs: 9000 }]);
  });

  it('black at a planned dip is at a join; the same black inside a shot blocks; over a second blocks anywhere', () => {
    const segments = storySegments(story([scene('SH001', 0, 10_000, 'cut', 'dip'), scene('SH002', 10_000, 20_000, 'dip', 'cut'), scene('SH003', 20_000, 30_000, 'cut', 'cut')]));
    const quiet: Detections = { black: [], freeze: [], silence: [], loudness: { integratedLufs: -14, thresholdLufs: -24, lra: 5, lraLowLufs: -17, lraHighLufs: -12, truePeakDb: -1.5 } };
    const black = (startMs: number, endMs: number) => assessDetections({ ...quiet, black: [{ startMs, endMs }] }, segments).map((x) => [x.check, x.severity, x.segmentKey, x.detail]);
    expect(black(9700, 10_300)).toEqual([['black', 'warning', 'SH002', '0.6 s of black at 0:09.7, at a join']]);
    expect(black(15_000, 15_600)).toEqual([['black', 'blocking', 'SH002', '0.6 s of black at 0:15.0, away from any join']]);
    // The cut at 20 s is no join: black there is not excused.
    expect(black(19_700, 20_300)).toEqual([['black', 'blocking', 'SH002', '0.6 s of black at 0:19.7, away from any join']]);
    expect(black(9400, 10_600)).toEqual([['black', 'blocking', 'SH002', '1.2 s of black at 0:09.4: 1.0 s or more anywhere']]);
    expect(assessDetections(quiet, segments)).toEqual([]);
  });
});
