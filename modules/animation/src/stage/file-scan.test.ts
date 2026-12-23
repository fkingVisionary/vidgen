import { AnimationRenderReport, DEFAULT_RENDER_STYLE, FILE_SCAN_LIMITS, FileScanReport, RENDER_SPEC_VERSION, type RenderScene, type RenderSpec } from '@docengine/core';
import type { Detections, FrameStats } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { fileScanChecks, scanDeadlineMs, storyFileReport } from './file-scan.ts';

/**
 * The finished file's scan as a render reports it (FILECHECK-1, KI-897): each finding named by shot, time and chunk,
 * and the five checks. Pure: the frames' numbers and the detectors' runs are written here by hand.
 */

/** A three-minute story of 18 ten-second shots, cut to cut: 5,400 frames, three chunks of a minute. */
const scenes: RenderScene[] = Array.from({ length: 18 }, (_, i) => ({ id: `S${i + 1}`, shotKey: `SH${String(i + 1).padStart(3, '0')}`, startMs: i * 10_000, endMs: (i + 1) * 10_000, transitionIn: 'cut', transitionOut: 'cut', template: 'motion', params: { kind: 'title', text: 'x' } }) as RenderScene);
const SPEC: RenderSpec = { version: RENDER_SPEC_VERSION, fps: 30, width: 1920, height: 1080, durationMs: 180_000, transitionMs: 400, style: DEFAULT_RENDER_STYLE, scenes };
const FRAMES = 5400;

/** Steady frames, a fifth of each its commonest colour. */
const steady = (n = FRAMES): FrameStats => ({
  frames: n,
  d1: new Float64Array(n),
  flat: new Float64Array(n).fill(0.2),
  colour: new Uint8Array(n * 3),
  back2: new Float64Array(n).fill(NaN),
  back3: new Float64Array(n).fill(NaN),
  back4: new Float64Array(n).fill(NaN),
  backFloor: 6,
  partialBytes: 0,
});
/** One frame that is another picture: the change in and out, the picture after it as before it. */
const flashAt = (s: FrameStats, f: number, spike = 40) => {
  s.d1[f] = spike;
  s.d1[f + 1] = spike;
  s.back2[f + 1] = 0.5;
};
/** One frame that is one flat colour. */
const blankAt = (s: FrameStats, f: number, share = 0.88) => {
  flashAt(s, f);
  s.flat[f] = share;
  s.colour.set([63, 83, 151], f * 3);
};
const stats = (edit: (s: FrameStats) => void = () => undefined, n = FRAMES) => {
  const s = steady(n);
  edit(s);
  return s;
};
/** A loudness summary with these two figures (the rest are not read by the scan's report). */
const loud = (integratedLufs: number, truePeakDb: number): NonNullable<Detections['loudness']> => ({ integratedLufs, thresholdLufs: integratedLufs - 10, lra: 5, lraLowLufs: integratedLufs - 3, lraHighLufs: integratedLufs + 2, truePeakDb });
const QUIET: Detections = { black: [], freeze: [], silence: [], loudness: loud(-14.2, -1.4) };

describe('storyFileReport: what the scan found, named by shot, time and chunk', () => {
  it('a clean file: its frames, its loudness, the numbers it was held to, and nothing found', () => {
    const r = storyFileReport(SPEC, QUIET, steady(), 66_012.4);
    expect(r).toEqual({
      ran: true,
      frames: 5400,
      expectedFrames: 5400,
      ms: 66_012,
      thresholds: { flatTolerance: 20, flash: { maxFrames: 3, spikeMin: 6, roundFloor: 2, roundShare: 1 / 3 }, edge: { jumpMin: 20, steadyShare: 1 / 4, steadyFrames: 2 }, blank: { floor: 0.7, overScene: 0.25 } },
      loudness: { integratedLufs: -14.2, truePeakDb: -1.4 },
      findings: [],
      tally: {},
      dropped: 0,
    });
    expect(FileScanReport.parse(r)).toEqual(r);
  });

  it('a clock set back while the scan ran gives no time under zero: the report still fits its contract', () => {
    const r = storyFileReport(SPEC, QUIET, steady(), -600_000);
    expect(r.ms).toBe(0);
    expect(FileScanReport.safeParse(r).success).toBe(true);
    // What the contract would say of the time as measured: the whole stored render report would not parse.
    expect(FileScanReport.safeParse({ ...r, ms: -600_000 }).success).toBe(false);
    expect(AnimationRenderReport.shape.fileScan.safeParse({ ...r, ms: -600_000 }).success).toBe(false);
  });

  it('names a blank frame and a flash by scene, shot, frame, time and render chunk', () => {
    const r = storyFileReport(
      SPEC,
      QUIET,
      stats((s) => {
        blankAt(s, 3010);
        flashAt(s, 4686);
      }),
      1000,
    );
    expect(r.findings).toEqual([
      {
        kind: 'blank',
        severity: 'blocking',
        sceneId: 'S11',
        shotKey: 'SH011',
        fromFrame: 3010,
        frames: 1,
        atMs: 100_333,
        endMs: 100_367,
        where: 'inside',
        chunk: 1,
        measured: 0.88,
        threshold: 0.7,
        colour: '#3f5397',
        detail: 'SH011: 1 frame blank at 1:40.33 (inside the shot): 88% of the picture one flat colour (#3f5397), 70% or more is blank for this shot',
      },
      {
        kind: 'flash',
        severity: 'blocking',
        sceneId: 'S16',
        shotKey: 'SH016',
        fromFrame: 4686,
        frames: 1,
        atMs: 156_200,
        endMs: 156_233,
        where: 'inside',
        chunk: 2,
        measured: 40,
        threshold: 6,
        detail: 'SH016: the picture flashes for 1 frame at 2:36.20 (inside the shot): a change of 40 of 255 in a frame where the shot is steady, 6 or more is a flash',
      },
    ]);
    expect(r.tally).toEqual({ blank: { findings: 1, frames: 1, shots: 1 }, flash: { findings: 1, frames: 1, shots: 1 } });
    expect(FileScanReport.parse(r)).toEqual(r);
    // What is stored is what was reported: nothing JSON cannot hold.
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });

  it("names the detectors' findings by the shot at their middle, as the master's own assessment judges them", () => {
    const r = storyFileReport(SPEC, { ...QUIET, black: [{ startMs: 64_000, endMs: 65_200 }], freeze: [{ startMs: 20_000, endMs: 24_000 }], silence: [{ startMs: 118_800, endMs: 121_200 }], loudness: loud(-14.2, -0.7) }, steady(), 1000);
    expect(r.findings!.map((f) => [f.kind, f.severity, f.shotKey, f.chunk, f.atMs, f.endMs, f.detail])).toEqual([
      ['black', 'blocking', 'SH007', 1, 64_000, 65_200, 'SH007: 1.2 s of black at 1:04.0: 1.0 s or more anywhere'],
      ['freeze', 'warning', 'SH003', 0, 20_000, 24_000, 'SH003: the picture is still for 4.0 s at 0:20.0'],
      ['silence', 'blocking', 'SH013', 1, 118_800, 121_200, 'SH013: 2.4 s of silence at 1:58.8'],
      ['true-peak', 'warning', undefined, undefined, undefined, undefined, 'true peak -0.7 dBTP, above -1'],
    ]);
    expect(r.loudness).toEqual({ integratedLufs: -14.2, truePeakDb: -0.7 });
    expect(FileScanReport.parse(r)).toEqual(r);
  });

  it('a file with no sound, and a silent one: said in words a stored report can hold', () => {
    const none = storyFileReport(SPEC, { ...QUIET, loudness: null }, steady(), 1000);
    expect(none.loudness).toBeNull();
    expect(none.findings).toMatchObject([{ kind: 'audio', severity: 'blocking', detail: 'the video has no sound: ffmpeg measured no loudness (no ebur128 summary)' }]);
    const silent = storyFileReport(SPEC, { ...QUIET, loudness: loud(-70, -Infinity) }, steady(), 1000);
    expect(silent.loudness).toEqual({ integratedLufs: -70, truePeakDb: null });
    expect(JSON.parse(JSON.stringify(silent))).toEqual(silent);
    expect(FileScanReport.parse(silent)).toEqual(silent);
  });

  it('a broken render: the list stops at its cap, the rest are counted, and every kind keeps its whole tally', () => {
    const r = storyFileReport(
      SPEC,
      { ...QUIET, black: [{ startMs: 64_000, endMs: 65_200 }] },
      stats((s) => {
        for (let f = 100; f < 100 + 250 * 20; f += 20) blankAt(s, f);
      }),
      1000,
    );
    expect(r.findings).toHaveLength(FILE_SCAN_LIMITS.findings);
    expect(r.dropped).toBe(51);
    expect(r.tally).toEqual({ blank: { findings: 250, frames: 250, shots: 17 }, black: { findings: 1, frames: 0, shots: 1 } });
    // The detector's finding is kept: the flash and blank findings give it room.
    expect(r.findings!.filter((f) => f.kind === 'black')).toHaveLength(1);
    expect(FileScanReport.parse(r)).toEqual(r);
    const [flash, blank, , , scan] = fileScanChecks(r);
    expect(flash).toEqual({ name: 'flash', ok: true, detail: 'no flash frame in 5400 frames' });
    expect(blank).toEqual({ name: 'blank', ok: false, detail: '250 blank frame(s) in 17 shot(s): SH001 at 0:03.33, SH001 at 0:04.00, SH001 at 0:04.67, SH001 at 0:05.33, SH001 at 0:06.00, SH001 at 0:06.67, and 244 more' });
    expect(scan!.detail).toBe("5400 frames of the finished file decoded and checked in 1.0 s; 51 finding(s) past the report's 200 are counted, not listed");
  });
});

describe('fileScanChecks: two counted checks and three that inform', () => {
  it('a clean scan passes all five', () => {
    expect(fileScanChecks(storyFileReport(SPEC, QUIET, steady(), 66_012))).toEqual([
      { name: 'flash', ok: true, detail: 'no flash frame in 5400 frames' },
      { name: 'blank', ok: true, detail: 'no blank frame in 5400 frames' },
      { name: 'file-picture', ok: true, detail: 'no black or frozen stretch in the finished file' },
      { name: 'file-sound', ok: true, detail: '-14.2 LUFS, true peak -1.4 dBTP; no silent stretch in the finished file' },
      { name: 'file-scan', ok: true, detail: '5400 frames of the finished file decoded and checked in 66.0 s' },
    ]);
  });

  it('flash and blank count; the black, frozen and silent stretches and the scan itself only inform', () => {
    expect(INFORMATION_CHECKS).toEqual(expect.arrayContaining(['file-picture', 'file-sound', 'file-scan']));
    expect(INFORMATION_CHECKS).not.toContain('flash');
    expect(INFORMATION_CHECKS).not.toContain('blank');
  });

  it('names the shots of the blank frames and of the flashes, with the count', () => {
    const r = storyFileReport(
      SPEC,
      QUIET,
      stats((s) => {
        blankAt(s, 4686);
        blankAt(s, 5089);
        blankAt(s, 5300);
        flashAt(s, 526);
        flashAt(s, 1106);
        flashAt(s, 1107);
      }),
      1000,
    );
    const checks = fileScanChecks(r);
    expect(checks.map((c) => [c.name, c.ok])).toEqual([['flash', false], ['blank', false], ['file-picture', true], ['file-sound', true], ['file-scan', true]]);
    expect(checks[0]!.detail).toBe('2 flash(es) of 3 frame(s) in 2 shot(s): SH002 at 0:17.53, SH004 at 0:36.87');
    expect(checks[1]!.detail).toBe('3 blank frame(s) in 3 shot(s): SH016 at 2:36.20, SH017 at 2:49.63, SH018 at 2:56.67');
    // The render's own verdict: these two count, the three others never do.
    expect(checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).map((c) => c.name)).toEqual(['flash', 'blank']);
  });

  it("the detectors' blocking findings fail their information check; a warning is said and does not", () => {
    const r = storyFileReport(SPEC, { ...QUIET, black: [{ startMs: 64_000, endMs: 65_200 }], freeze: [{ startMs: 20_000, endMs: 24_000 }], silence: [{ startMs: 118_800, endMs: 121_200 }], loudness: loud(-14.2, -0.7) }, steady(), 1000);
    const checks = fileScanChecks(r);
    expect(checks.map((c) => [c.name, c.ok])).toEqual([['flash', true], ['blank', true], ['file-picture', false], ['file-sound', false], ['file-scan', true]]);
    expect(checks[2]!.detail).toBe('SH007: 1.2 s of black at 1:04.0: 1.0 s or more anywhere; not counted against it: SH003: the picture is still for 4.0 s at 0:20.0');
    expect(checks[3]!.detail).toBe('SH013: 2.4 s of silence at 1:58.8; not counted against it: true peak -0.7 dBTP, above -1');
    const warned = fileScanChecks(storyFileReport(SPEC, { ...QUIET, loudness: loud(-14.2, -0.7) }, steady(), 1000));
    expect(warned[3]).toEqual({ name: 'file-sound', ok: true, detail: '-14.2 LUFS, true peak -0.7 dBTP; no silent stretch in the finished file; not counted against it: true peak -0.7 dBTP, above -1' });
    const noSound = fileScanChecks(storyFileReport(SPEC, { ...QUIET, loudness: null }, steady(), 1000));
    expect(noSound[3]).toEqual({ name: 'file-sound', ok: false, detail: 'the video has no sound: ffmpeg measured no loudness (no ebur128 summary)' });
    expect(noSound.slice(0, 2).every((c) => c.ok)).toBe(true);
  });

  it("a scan that did not run is 'file-scan' alone, not ok, with its reason: no counted check is made up", () => {
    expect(fileScanChecks({ ran: false, reason: 'ffmpeg exited with 1: render.mp4: No such file or directory', ms: 40 })).toEqual([
      { name: 'file-scan', ok: false, detail: 'the finished file was not scanned (ffmpeg exited with 1: render.mp4: No such file or directory): the render stands as it is, unchecked for flash and blank frames' },
    ]);
    expect(fileScanChecks({ ran: false })).toMatchObject([{ name: 'file-scan', ok: false, detail: expect.stringContaining('no reason given') }]);
  });

  it('a file more than a frame longer or shorter than its spec keeps its findings and counts none', () => {
    const edit = (s: FrameStats) => blankAt(s, 3010);
    for (const n of [FRAMES - 1, FRAMES + 1]) expect(fileScanChecks(storyFileReport(SPEC, QUIET, stats(edit, n), 1000)).map((c) => [c.name, c.ok]), `${n} frames`).toEqual([['flash', true], ['blank', false], ['file-picture', true], ['file-sound', true], ['file-scan', true]]);
    const short = storyFileReport(SPEC, QUIET, stats(edit, FRAMES - 40), 1000);
    expect(short.findings).toHaveLength(1);
    expect(fileScanChecks(short)).toEqual([
      { name: 'file-scan', ok: false, detail: "5360 frames decoded where the spec plans 5400: the scan's findings could name the wrong shots, so its 1 flash and blank finding(s) are kept in the report and not counted" },
    ]);
  });

  it('gives the scan the length of the video to finish, and never under two minutes', () => {
    expect(scanDeadlineMs(474_475)).toBe(474_475);
    expect(scanDeadlineMs(30_000)).toBe(120_000);
  });
});

describe("the render report's contract: the scan is one optional field", () => {
  it('a report made before the scan still parses, and the scan is not required of any', () => {
    expect(AnimationRenderReport.shape.fileScan.isOptional()).toBe(true);
    expect(FileScanReport.parse({ ran: false, reason: 'the scan passed its deadline of 237 s' })).toEqual({ ran: false, reason: 'the scan passed its deadline of 237 s' });
    expect(FileScanReport.safeParse({}).success).toBe(false);
  });

  it('holds a report to its caps', () => {
    const finding = { kind: 'blank', severity: 'blocking', measured: 0.9, threshold: 0.7, detail: 'x' };
    expect(FileScanReport.safeParse({ ran: true, findings: Array.from({ length: 200 }, () => finding) }).success).toBe(true);
    expect(FileScanReport.safeParse({ ran: true, findings: Array.from({ length: 201 }, () => finding) }).success).toBe(false);
    expect(FileScanReport.safeParse({ ran: true, findings: [{ ...finding, detail: 'x'.repeat(301) }] }).success).toBe(false);
    expect(FileScanReport.safeParse({ ran: true, findings: [{ ...finding, kind: 'sparkle' }] }).success).toBe(false);
    expect(FileScanReport.safeParse({ ran: true, findings: [{ ...finding, colour: 'blue' }] }).success).toBe(false);
  });
});
