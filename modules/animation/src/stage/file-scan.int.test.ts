import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnimationRenderReport, DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderScene, type RenderSpec } from '@docengine/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fileScanChecks, scanStoryFile } from './file-scan.ts';

/**
 * A story's finished file scanned on real ffmpeg (FILECHECK-1, KI-897), on small generated clips; no database is
 * read or written. A clip with one blank frame and one flash is reported by shot and time and fails the two counted
 * checks; a file that is not there, or that was cut short, is a scan that did not run (or does not count), said in
 * 'file-scan' alone, and never an exception. The render job's own use of the scan is file-scan-job.int.test.ts.
 */

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';

let dir = '';
const clip = (name: string) => join(dir, name);
/** Six seconds of a moving pattern with a tone: frame 90 drawn flat blue, frame 40 as its own negative. */
const makeClip = (name: string, extra: string[] = []) =>
  execFileSync(ffmpeg, [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', "testsrc2=size=320x180:rate=30:duration=6,drawbox=c=0x2040c0:t=fill:enable='eq(n,90)',negate=enable='eq(n,40)'",
    '-f', 'lavfi', '-i', "aevalsrc='0.2*sin(2*PI*440*t)':s=48000:d=6",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-frames:v', '180', '-c:a', 'aac', '-b:a', '128k',
    ...extra,
    clip(name),
  ]);
/** The clip's spec: two shots of three seconds, cut to cut. */
const CLIP_SPEC: RenderSpec = {
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 320,
  height: 180,
  durationMs: 6000,
  transitionMs: 400,
  style: DEFAULT_RENDER_STYLE,
  scenes: [0, 3000].map((startMs, i) => ({ id: `S${i + 1}`, shotKey: `SH00${i + 1}`, startMs, endMs: startMs + 3000, transitionIn: 'cut', transitionOut: 'cut', template: 'motion', params: { kind: 'title', text: 'x' } }) as RenderScene),
};
const live = () => new AbortController().signal;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'story-scan-'));
  makeClip('story.mp4');
  makeClip('fast.mp4', ['-movflags', '+faststart']);
  // Cut short: the first 60% of each file's bytes. One has its index at the end (lost), one at the start (kept).
  for (const name of ['story', 'fast']) {
    const bytes = await readFile(clip(`${name}.mp4`));
    await writeFile(clip(`${name}-short.mp4`), bytes.subarray(0, Math.floor(bytes.length * 0.6)));
  }
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("scanStoryFile on real ffmpeg: a story's finished file, its findings by shot, and a scan that cannot run", () => {
  it('reports the blank frame and the flash by shot, frame and time, and fails the two counted checks', async () => {
    const r = await scanStoryFile(clip('story.mp4'), CLIP_SPEC, live());
    expect(r).toMatchObject({ ran: true, frames: 180, expectedFrames: 180, dropped: 0, tally: { flash: { findings: 1, frames: 1, shots: 1 }, blank: { findings: 1, frames: 1, shots: 1 } } });
    expect(r.findings!.map((f) => [f.kind, f.severity, f.shotKey, f.fromFrame, f.frames, f.atMs, f.where, f.chunk])).toEqual([
      ['flash', 'blocking', 'SH001', 40, 1, 1333, 'inside', 0],
      ['blank', 'blocking', 'SH002', 90, 1, 3000, 'start', 0],
      // The clip's plain tone is quieter than a finished video's level: the sound's finding, of no shot.
      ['loudness', 'blocking', undefined, undefined, undefined, undefined, undefined, undefined],
    ]);
    expect(r.findings![0]!.detail).toMatch(/^SH001: the picture flashes for 1 frame at 0:01\.33 \(inside the shot\): /);
    expect(r.findings![1]!.detail).toMatch(/^SH002: 1 frame blank at 0:03\.00 \(at the shot's first frames\): \d+% of the picture one flat colour \(#[0-9a-f]{6}\)/);
    expect(r.loudness!.integratedLufs).toBeLessThan(-10);
    const checks = fileScanChecks(r);
    expect(checks.map((c) => [c.name, c.ok])).toEqual([['flash', false], ['blank', false], ['file-picture', true], ['file-sound', false], ['file-scan', true]]);
    expect(checks[3]!.detail).toBe(r.findings![2]!.detail);
    expect(checks[0]!.detail).toBe('1 flash(es) of 1 frame(s) in 1 shot(s): SH001 at 0:01.33');
    expect(checks[1]!.detail).toBe('1 blank frame(s) in 1 shot(s): SH002 at 0:03.00');
    // What the render stores is this report: it has to parse as the contract's.
    expect(AnimationRenderReport.shape.fileScan.parse(JSON.parse(JSON.stringify(r)))).toEqual(r);
  });

  it('a file that is not there is a scan that did not run, with what ffmpeg said: no exception, no counted check', async () => {
    const r = await scanStoryFile(clip('nothing.mp4'), CLIP_SPEC, live());
    expect(r).toEqual({ ran: false, reason: expect.stringMatching(/^ffmpeg exited with \d+: [\s\S]*No such file or directory/), ms: expect.any(Number) });
    expect(r.reason!.length).toBeLessThanOrEqual(300);
    expect(fileScanChecks(r)).toEqual([{ name: 'file-scan', ok: false, detail: expect.stringMatching(/^the finished file was not scanned \(ffmpeg exited with /) }]);
  });

  it('a clock set back while the scan runs costs nothing: the scan that ran still counts, and both reports fit the contract', async () => {
    // The scan's first reading of the clock is its start; every later one is ten minutes before it.
    const setBack = () => vi.spyOn(Date, 'now').mockReturnValueOnce(1_700_000_600_000).mockReturnValue(1_700_000_000_000);
    let clock = setBack();
    const ran = await scanStoryFile(clip('story.mp4'), CLIP_SPEC, live()).finally(() => clock.mockRestore());
    expect(ran).toMatchObject({ ran: true, frames: 180, ms: 0 });
    expect(fileScanChecks(ran).map((c) => [c.name, c.ok])).toEqual([['flash', false], ['blank', false], ['file-picture', true], ['file-sound', false], ['file-scan', true]]);
    expect(AnimationRenderReport.shape.fileScan.safeParse(JSON.parse(JSON.stringify(ran))).success).toBe(true);
    clock = setBack();
    const not = await scanStoryFile(clip('nothing.mp4'), CLIP_SPEC, live()).finally(() => clock.mockRestore());
    expect(not).toEqual({ ran: false, reason: expect.stringMatching(/No such file or directory/), ms: 0 });
    expect(AnimationRenderReport.shape.fileScan.safeParse(JSON.parse(JSON.stringify(not))).success).toBe(true);
  });

  it('a file cut short never counts: unreadable it did not run, readable it is frames short of its spec', async () => {
    for (const name of ['story-short.mp4', 'fast-short.mp4']) {
      const r = await scanStoryFile(clip(name), CLIP_SPEC, live());
      const checks = fileScanChecks(r);
      expect(checks.map((c) => [c.name, c.ok]), `${name}: ${JSON.stringify(r).slice(0, 300)}`).toEqual([['file-scan', false]]);
      if (r.ran) expect(r.frames!, name).toBeLessThan(179);
      else expect(r.reason, name).toEqual(expect.any(String));
    }
  });

  it("stops, as the job's own stop asks: a signal already aborted, or aborted part way, is not swallowed into a report", async () => {
    const stopped = new AbortController();
    stopped.abort();
    await expect(scanStoryFile(clip('story.mp4'), CLIP_SPEC, stopped.signal)).rejects.toThrow();
    const stop = new AbortController();
    const running = scanStoryFile(clip('story.mp4'), CLIP_SPEC, stop.signal);
    setTimeout(() => stop.abort(), 20);
    await expect(running).rejects.toThrow();
  });
});
