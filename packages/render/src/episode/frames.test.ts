import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { contactSheets, frameArgs, frameLabel, mmss, sampleFrameTimes } from './frames.ts';
import type { SegmentTiming } from './normalise.ts';

/** A five-part episode: cold open, intro, two stories with a transition between, conclusion. */
const EPISODE: SegmentTiming[] = [
  { segmentKey: 'COLD_OPEN', role: 'COLD_OPEN', startMs: 0, durationMs: 45_000 },
  { segmentKey: 'INTRO', role: 'INTRO', startMs: 45_000, durationMs: 30_000 },
  { segmentKey: 'S1', role: 'STORY', startMs: 75_000, durationMs: 342_000 },
  { segmentKey: 'T1', role: 'TRANSITION', startMs: 417_000, durationMs: 10_000 },
  { segmentKey: 'S2', role: 'STORY', startMs: 427_000, durationMs: 300_000 },
  { segmentKey: 'CONCLUSION', role: 'CONCLUSION', startMs: 727_000, durationMs: 40_000 },
];

describe('frame sampling', () => {
  const samples = sampleFrameTimes(EPISODE);

  it('two per connective part, about one every 20 s across stories, and both sides of every join', () => {
    const count = (key: string, kind: string) => samples.filter((s) => s.segmentKey === key && s.kind === kind).length;
    for (const key of ['COLD_OPEN', 'INTRO', 'T1', 'CONCLUSION']) expect(count(key, 'third')).toBe(2);
    expect(count('S1', 'interval')).toBe(17);
    expect(count('S2', 'interval')).toBe(15);
    expect(samples.filter((s) => s.kind === 'before-join')).toHaveLength(5);
    expect(samples.filter((s) => s.kind === 'after-join')).toHaveLength(5);
    expect(samples).toHaveLength(8 + 32 + 10);
    // In time order, one per frame.
    expect(samples.map((s) => s.frame)).toEqual([...new Set(samples.map((s) => s.frame))].sort((a, b) => a - b));
  });

  it('a third and two thirds through a connective part; story frames evenly spaced', () => {
    const intro = samples.filter((s) => s.segmentKey === 'INTRO' && s.kind === 'third');
    expect(intro.map((s) => s.atMs)).toEqual([55_000, 65_000]);
    const s2 = samples.filter((s) => s.segmentKey === 'S2' && s.kind === 'interval').map((s) => s.atMs);
    expect(s2[0]).toBe(437_000);
    expect(s2.at(-1)).toBe(717_000);
    expect(s2.slice(1).map((t, i) => t - s2[i]!)).toEqual(Array.from({ length: 14 }, () => 20_000));
  });

  it('samples each join half a second out on both sides, clear of the dip to black (§7.7), each side its own part', () => {
    const atJoin = samples.filter((s) => s.kind === 'before-join' || s.kind === 'after-join').slice(4, 6);
    // The join S1 → T1 is at 417 s (frame 12 510): the samples are 15 frames before and after it.
    expect(atJoin).toEqual([
      { segmentKey: 'S1', kind: 'before-join', frame: 12_495, atMs: 416_500, seekSec: 416.483 },
      { segmentKey: 'T1', kind: 'after-join', frame: 12_525, atMs: 417_500, seekSec: 417.483 },
    ]);
    // Every join: a story fades out over 0.4 s and a connective part dips over 8 frames, so no sample is within 0.4 s of a join.
    const joins = EPISODE.slice(1).map((s) => s.startMs);
    for (const s of samples.filter((x) => x.kind === 'before-join' || x.kind === 'after-join')) {
      expect(Math.min(...joins.map((j) => Math.abs(s.atMs - j)))).toBe(500);
    }
  });

  it('keeps a join sample inside its own part when a part is shorter than half a second', () => {
    const short = sampleFrameTimes([
      { segmentKey: 'A', role: 'INTRO', startMs: 0, durationMs: 300 },
      { segmentKey: 'B', role: 'TRANSITION', startMs: 300, durationMs: 300 },
      { segmentKey: 'C', role: 'CONCLUSION', startMs: 600, durationMs: 3000 },
    ]);
    // A: frames 0–8, B: 9–17, C: 18–107. Half a second before a join is before A or B began: their first frames;
    // half a second after the first join is past B's end: its last frame.
    expect(short.filter((s) => s.kind !== 'third').map((s) => [s.segmentKey, s.kind, s.frame])).toEqual([
      ['A', 'before-join', 0],
      ['B', 'before-join', 9],
      ['B', 'after-join', 17],
      ['C', 'after-join', 33],
    ]);
  });

  it('seeks half a frame early, so the frame asked for is the one returned; never before the start', () => {
    const [first] = sampleFrameTimes([{ segmentKey: 'S1', role: 'STORY', startMs: 0, durationMs: 1000 }]);
    expect(first).toEqual({ segmentKey: 'S1', kind: 'interval', frame: 15, atMs: 500, seekSec: 0.483 });
    const tiny = sampleFrameTimes([
      { segmentKey: 'A', role: 'INTRO', startMs: 0, durationMs: 67 },
      { segmentKey: 'B', role: 'TRANSITION', startMs: 67, durationMs: 33 },
    ]);
    // Parts a few frames long: a frame wanted twice is sampled once.
    expect(tiny.map((s) => [s.segmentKey, s.kind, s.frame, s.seekSec])).toEqual([
      ['A', 'third', 0, 0],
      ['A', 'third', 1, 0.017],
      ['B', 'after-join', 2, 0.05],
    ]);
  });

  it('labels a tile segmentKey @ mm:ss', () => {
    expect(mmss(195_400)).toBe('03:15');
    expect(mmss(4_530_000)).toBe('75:30');
    expect(frameLabel({ segmentKey: 'S2', atMs: 437_000 })).toBe('S2 @ 07:17');
  });

  it('extracts one frame at 640 px wide, aspect kept', () => {
    expect(frameArgs('master.mp4', 416.95, '012509.png')).toEqual(['-hide_banner', '-v', 'error', '-y', '-ss', '416.950', '-i', 'master.mp4', '-frames:v', '1', '-vf', 'scale=640:-2', '012509.png']);
  });
});

describe('contact sheets', () => {
  const tile = async (r: number, g: number, b: number, width = 640, height = 360) =>
    new Uint8Array(await sharp({ create: { width, height, channels: 3, background: { r, g, b } } }).png().toBuffer());

  it('12 frames a sheet, 3 across and 4 down, each under its label; the last sheet only as tall as it needs', async () => {
    const tiles = await Promise.all(Array.from({ length: 14 }, async (_, i) => ({ image: await tile(i * 15, 200, 40), label: `S${i} @ 00:${String(i).padStart(2, '0')}` })));
    const sheets = await contactSheets(tiles);
    expect(sheets.map((s) => [s.width, s.height, s.labels.length])).toEqual([
      [1920, 1600, 12],
      [1920, 400, 2],
    ]);
    expect(sheets[1]!.labels).toEqual(['S12 @ 00:12', 'S13 @ 00:13']);
    const meta = await sharp(sheets[0]!.image).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 1920, height: 1600 });

    const { data, info } = await sharp(sheets[0]!.image).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3));
    // The fifth tile (row 2, column 2) shows its frame under its label band.
    const [r, g, b] = px(640 + 320, 400 + 40 + 180);
    expect(Math.abs(r! - 60)).toBeLessThan(12);
    expect(Math.abs(g! - 200)).toBeLessThan(12);
    expect(Math.abs(b! - 40)).toBeLessThan(12);
    // The label band carries white text on the dark sheet.
    let brightest = 0;
    for (let y = 400; y < 440; y++) for (let x = 640; x < 900; x++) brightest = Math.max(brightest, ...px(x, y));
    expect(brightest).toBeGreaterThan(200);
    expect(px(1900, 420).every((v) => v < 60)).toBe(true);
  });

  it('letterboxes a frame of another shape instead of stretching it', async () => {
    const [sheet] = await contactSheets([{ image: await tile(250, 250, 250, 640, 480), label: 'X @ 00:00' }]);
    const { data, info } = await sharp(sheet!.image).raw().toBuffer({ resolveWithObject: true });
    const lum = (x: number, y: number) => data[(y * info.width + x) * info.channels]!;
    expect([info.width, info.height]).toEqual([1920, 400]);
    // 640x480 fitted into 640x360 is 480x360, centred: black bars left and right.
    expect(lum(20, 40 + 180)).toBeLessThan(30);
    expect(lum(320, 40 + 180)).toBeGreaterThan(220);
  });
});
