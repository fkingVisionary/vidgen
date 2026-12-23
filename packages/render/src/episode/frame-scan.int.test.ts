import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assessDetections, scanFile, storySegments } from './detect.ts';
import { assessFrames, FRAME_SCAN, plannedFrames, unplannedFrames } from './frame-scan.ts';

/**
 * The file scan on real ffmpeg (FILECHECK-1, KI-897): one small generated clip (320x180, six seconds, x264 and AAC)
 * with one frame drawn flat blue, one frame drawn as its own negative and a second and a half of silence. One
 * decode has to give every frame's numbers and the four detectors' runs, and the rules have to find exactly the two
 * planted frames, at their frame numbers.
 */

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const FRAMES = 180;
const BLANK = 90;
const FLASH = 40;

let dir = '';
const clip = (name: string) => join(dir, name);
/** The clip: a moving test pattern, the two planted frames, and a tone that stops from 2.0 s to 3.5 s. */
const make = (name: string, sound: boolean, extra: string[] = []) => {
  const picture = `testsrc2=size=320x180:rate=30:duration=6,drawbox=c=0x2040c0:t=fill:enable='eq(n,${BLANK})',negate=enable='eq(n,${FLASH})'`;
  const tone = "aevalsrc='0.2*sin(2*PI*440*t)*(1-between(t,2,3.5))':s=48000:d=6";
  execFileSync(ffmpeg, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', picture,
    ...(sound ? ['-f', 'lavfi', '-i', tone, '-c:a', 'aac', '-b:a', '128k'] : []),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-frames:v', String(FRAMES),
    ...extra,
    clip(name),
  ]);
};
/** One six-second shot, or two with a cut at 4 s (where the picture does not change). */
const story = (cutAtMs?: number) => ({
  durationMs: 6000,
  fps: 30,
  transitionMs: 400,
  scenes: (cutAtMs ? [[0, cutAtMs], [cutAtMs, 6000]] : [[0, 6000]]).map(([startMs, endMs], i) => ({ id: `S${i + 1}`, shotKey: `SH00${i + 1}`, startMs, endMs, transitionIn: 'cut', transitionOut: 'cut', template: 'motion', params: {} })),
}) as unknown as Parameters<typeof plannedFrames>[0];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'file-scan-'));
  make('story.mp4', true);
  make('mute.mp4', false);
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("a finished file's scan on real ffmpeg (FILECHECK-1, KI-897)", () => {
  it('decodes once and finds the blank frame and the flash at their frames, the silence and the loudness', async () => {
    const { stats, detections } = await scanFile(clip('story.mp4'), 6000);
    expect(stats.frames).toBe(FRAMES);
    expect(stats.partialBytes).toBe(0);
    expect(stats.d1).toHaveLength(FRAMES);

    // The planted frames read as planted: one nearly all one colour, both a large change in and out.
    expect(stats.flat[BLANK]).toBeGreaterThan(0.95);
    const [r, g, b] = stats.colour.subarray(BLANK * 3, BLANK * 3 + 3);
    expect(b!).toBeGreaterThan(150);
    expect(r!).toBeLessThan(80);
    expect(b! - g!).toBeGreaterThan(60);
    for (const f of [BLANK, BLANK + 1, FLASH, FLASH + 1]) expect(stats.d1[f]).toBeGreaterThan(FRAME_SCAN.edge.jumpMin);
    // Around them the pattern keeps moving, in places by more than a flash's spike: motion that goes on is no flash.
    const calm = [...stats.d1].filter((_, f) => f > 0 && ![BLANK, BLANK + 1, FLASH, FLASH + 1].includes(f));
    expect(Math.max(...calm)).toBeLessThan(FRAME_SCAN.edge.jumpMin / 2);
    expect(Math.max(...calm)).toBeGreaterThan(1);
    expect(Math.max(...[...stats.flat].filter((_, f) => f !== BLANK))).toBeLessThan(FRAME_SCAN.blank.floor);

    for (const spec of [story(), story(4000)]) {
      expect(assessFrames(stats, plannedFrames(spec))).toEqual([
        { kind: 'flash', where: 'inside', fromFrame: FLASH, frames: 1, scene: 0, measured: expect.any(Number), threshold: FRAME_SCAN.flash.spikeMin },
        { kind: 'blank', where: 'inside', fromFrame: BLANK, frames: 1, scene: 0, measured: expect.any(Number), threshold: FRAME_SCAN.blank.floor, colour: expect.stringMatching(/^#[0-9a-f]{6}$/) },
      ]);
    }
    // A file with no spec at all still shows both.
    expect(assessFrames(stats, unplannedFrames(stats.frames)).map((f) => [f.kind, f.fromFrame])).toEqual([['flash', FLASH], ['blank', BLANK]]);

    // The same decode's detectors: the tone's gap, a loudness, and no black or frozen stretch.
    expect(detections.black).toEqual([]);
    expect(detections.freeze).toEqual([]);
    expect(detections.silence).toHaveLength(1);
    expect(detections.silence[0]!.startMs).toBeGreaterThan(1900);
    expect(detections.silence[0]!.startMs).toBeLessThan(2100);
    expect(detections.silence[0]!.endMs).toBeGreaterThan(3400);
    expect(detections.silence[0]!.endMs).toBeLessThan(3600);
    expect(detections.loudness).not.toBeNull();
    expect(detections.loudness!.integratedLufs).toBeGreaterThan(-30);
    expect(detections.loudness!.integratedLufs).toBeLessThan(-10);
    expect(Number.isFinite(detections.loudness!.truePeakDb)).toBe(true);
    const found = assessDetections(detections, storySegments(story(4000)));
    expect(found.filter((f) => f.check === 'silence').map((f) => [f.severity, f.segmentKey])).toEqual([['warning', 'SH001']]);
    expect(found.some((f) => f.check === 'black' || f.check === 'freeze' || f.check === 'audio')).toBe(false);
  });

  it('gives the same numbers on a second scan, and for the lower floor a calibration asks for', async () => {
    const [a, b, low] = await Promise.all([scanFile(clip('story.mp4'), 6000), scanFile(clip('story.mp4'), 6000), scanFile(clip('story.mp4'), 6000, undefined, 1)]);
    expect(b.stats).toEqual(a.stats);
    expect(b.detections).toEqual(a.detections);
    expect(low.stats.d1).toEqual(a.stats.d1);
    expect(low.stats.flat).toEqual(a.stats.flat);
    expect(low.stats.backFloor).toBe(1);
    expect([...low.stats.back2].filter((x) => !Number.isNaN(x)).length).toBeGreaterThan([...a.stats.back2].filter((x) => !Number.isNaN(x)).length);
  });

  it('scans a file with no sound: the frames are checked all the same, and the missing sound is a finding', async () => {
    const { stats, detections } = await scanFile(clip('mute.mp4'), 6000);
    expect(stats.frames).toBe(FRAMES);
    expect(assessFrames(stats, plannedFrames(story())).map((f) => [f.kind, f.fromFrame])).toEqual([['flash', FLASH], ['blank', BLANK]]);
    expect(detections.loudness).toBeNull();
    expect(detections.silence).toEqual([]);
    expect(assessDetections(detections, storySegments(story())).map((f) => [f.check, f.severity])).toEqual([['audio', 'blocking']]);
  });

  it('rejects, with what ffmpeg said, for a file that is not there; and at once on a signal already aborted', async () => {
    await expect(scanFile(clip('nothing.mp4'), 6000)).rejects.toThrow(/ffmpeg exited with \d+: [\s\S]*No such file or directory/);
    const stopped = new AbortController();
    stopped.abort();
    await expect(scanFile(clip('story.mp4'), 6000, stopped.signal)).rejects.toThrow();
  });

  it('stops ffmpeg when its signal aborts part way', async () => {
    const stop = new AbortController();
    const scan = scanFile(clip('story.mp4'), 6000, stop.signal);
    setTimeout(() => stop.abort(), 20);
    await expect(scan).rejects.toThrow();
  });
});
