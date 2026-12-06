import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderSpec } from '@docengine/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderVideoInChunks, type ChunkedPlanEvent, type ChunkManifest, type ChunkStore } from './chunked-render.ts';
import { planChunks } from './chunks.ts';
import { countFrames } from './episode/normalise.ts';
import { mixAudio, muxVideo, probeVideo } from './mix.ts';
import { renderVideo, type RenderVideoOptions } from './render.ts';

/**
 * A render in chunks against a single pass, on real tools (KI-23): a 6-second
 * 640×360 spec in six 1-second chunks (cut inside a moving painting, at a
 * hard cut, inside a title card and where a cross-fade starts), interrupted
 * in its third chunk, resumed by a second run that keeps the two stored
 * chunks and renders the rest. The joined picture has every frame, each
 * within the encoder's noise of the single pass's same frame (and further
 * from its neighbours), and the muxed sound is sample for sample the single
 * pass's. Then a stored chunk that is not whole, and a change to one scene,
 * re-render only what they touch.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';

let dir = '';
const lavfi = (source: string, out: string, extra: string[] = []) => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', source, ...extra, out]);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-chunks-int-'));
  await mkdir(join(dir, 'public'));
  lavfi('testsrc2=size=640x360:rate=1', join(dir, 'public', 'art-image.png'), ['-frames:v', '1']);
  lavfi('mandelbrot=size=640x360:rate=1', join(dir, 'public', 'art-other.png'), ['-frames:v', '1']);
  lavfi("nullsrc=size=640x360,geq=lum='255*Y/H':cb=128:cr=128,format=gray", join(dir, 'public', 'art-depth.png'), ['-frames:v', '1']);
  lavfi("sine=frequency=220:duration=6,volume='0.2+0.8*gt(sin(2*PI*3*t),0)':eval=frame", join(dir, 'narration.wav'));
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const painted = (image: string) => ({
  image,
  depth: 'art-depth.png',
  camera: { from: { x: -0.03, y: 0, zoom: 1.05 }, to: { x: 0.03, y: 0.01, zoom: 1.15 }, focus: 0.4, easing: 'inOut' as const },
  effects: [{ kind: 'dust' as const, intensity: 0.5 }],
});

const specWith = (title: string): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 640,
  height: 360,
  durationMs: 6000,
  transitionMs: 300,
  style: DEFAULT_RENDER_STYLE,
  scenes: [
    { id: 'first', shotKey: 'SH001', startMs: 0, endMs: 2000, transitionIn: 'dip', transitionOut: 'cut', template: 'painted', params: painted('art-image.png') },
    { id: 'title', shotKey: null, startMs: 2000, endMs: 4300, transitionIn: 'cut', transitionOut: 'fade', template: 'motion', params: { kind: 'title', text: title, subtitle: 'In chunks' } },
    { id: 'last', shotKey: 'SH002', startMs: 4000, endMs: 6000, transitionIn: 'fade', transitionOut: 'dip', template: 'painted', params: painted('art-other.png') },
  ],
  captions: {
    style: 'subtitle',
    words: [
      { text: 'One', startMs: 200, endMs: 900 },
      { text: 'render', startMs: 900, endMs: 2500 },
      { text: 'in', startMs: 2500, endMs: 3100 },
      { text: 'chunks.', startMs: 3100, endMs: 5600 },
    ],
  },
});

/** A store on local disk, as the job's storage keeps chunks: the file, then its manifest. */
class DiskStore implements ChunkStore {
  saved: string[] = [];
  constructor(readonly root: string) {}
  async fetch(digest: string, file: string): Promise<ChunkManifest | null> {
    const manifest = await readFile(join(this.root, `${digest}.json`), 'utf8').catch(() => null);
    if (!manifest) return null;
    await copyFile(join(this.root, `${digest}.mp4`), file);
    return JSON.parse(manifest) as ChunkManifest;
  }
  async save(file: string, manifest: ChunkManifest): Promise<void> {
    await mkdir(this.root, { recursive: true });
    await copyFile(file, join(this.root, `${manifest.digest}.mp4`));
    await writeFile(join(this.root, `${manifest.digest}.json`), JSON.stringify(manifest));
    this.saved.push(manifest.digest);
  }
}

/** Per-frame PSNR (dB, luma and chroma averaged; Infinity for an identical frame) of a against b. */
function psnrs(a: string, b: string): number[] {
  const stats = join(dir, `psnr-${Math.random().toString(36).slice(2)}.txt`);
  execFileSync(ffmpeg, ['-v', 'error', '-i', a, '-i', b, '-lavfi', `[0:v][1:v]psnr=stats_file=${stats}`, '-f', 'null', '-']);
  return execFileSync('cat', [stats])
    .toString()
    .trim()
    .split('\n')
    .map((l) => {
      const v = /psnr_avg:(\S+)/.exec(l)?.[1] ?? 'nan';
      return v === 'inf' ? Infinity : Number(v);
    });
}

/** Luma of every frame (gray, raw). */
function frames(file: string): Buffer[] {
  const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 256 * 1024 * 1024 });
  const size = 640 * 360;
  return Array.from({ length: raw.length / size }, (_, i) => raw.subarray(i * size, (i + 1) * size));
}
const meanDiff = (x: Buffer, y: Buffer) => x.reduce((sum, v, i) => sum + Math.abs(v - y[i]!), 0) / x.length;

/** The decoded sound, 48 kHz stereo 16-bit. */
const pcm = (file: string) => execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 's16le', '-ac', '2', '-ar', '48000', '-'], { maxBuffer: 64 * 1024 * 1024 });

describe('a render in chunks (real Remotion and ffmpeg)', () => {
  const spec = specWith('Test title');
  const opts = () => ({ publicDir: join(dir, 'public'), browserExecutable, concurrency: 2 });

  it('plans six chunks: inside the painting, at the hard cut, inside the title, where the cross-fade starts', () => {
    expect(planChunks(spec, 1000).map((c) => [c.fromFrame, c.toFrame, c.firstScene, c.atCut])).toEqual([
      [0, 29, 0, true],
      [30, 59, 0, false],
      [60, 89, 1, true],
      [90, 119, 1, false],
      [120, 149, 2, false],
      [150, 179, 2, false],
    ]);
  });

  it('is interrupted in its third chunk, resumes with the two it stored, and matches the single pass frame for frame and sample for sample', { timeout: 600_000 }, async () => {
    const whole = join(dir, 'whole.mp4');
    await renderVideo(spec, { ...opts(), outFile: whole });
    const store = new DiskStore(join(dir, 'store'));

    // The first run: aborted while it renders its third chunk.
    const abort = new AbortController();
    const firstRanges: (readonly [number, number] | undefined)[] = [];
    const interrupting = async (s: RenderSpec, o: RenderVideoOptions) => {
      firstRanges.push(o.frameRange);
      if (firstRanges.length === 3) setTimeout(() => abort.abort(new Error('shutdown')), 400);
      return renderVideo(s, o);
    };
    await expect(renderVideoInChunks(spec, { ...opts(), outFile: join(dir, 'first.mp4'), store, run: 'run-1', workDir: join(dir, 'work-1'), targetMs: 1000, render: interrupting, signal: abort.signal })).rejects.toThrow(/shutdown/);
    expect(firstRanges).toEqual([
      [0, 29],
      [30, 59],
      [60, 89],
    ]);
    // The chunk in hand was abandoned: only the two finished ones are stored.
    expect(store.saved).toHaveLength(2);
    expect(existsSync(join(dir, 'first.mp4'))).toBe(false);

    // The second run keeps them and renders the rest.
    const ranges: (readonly [number, number] | undefined)[] = [];
    let planned: ChunkedPlanEvent | null = null;
    const joined = join(dir, 'joined.mp4');
    const r = await renderVideoInChunks(spec, {
      ...opts(),
      outFile: joined,
      store,
      run: 'run-2',
      workDir: join(dir, 'work-2'),
      targetMs: 1000,
      render: (s, o) => (ranges.push(o.frameRange), renderVideo(s, o)),
      onPlan: (e) => void (planned = e),
    });
    expect(ranges).toEqual([
      [60, 89],
      [90, 119],
      [120, 149],
      [150, 179],
    ]);
    const p = planned as ChunkedPlanEvent | null;
    expect(p).toMatchObject({ scenes: 3, fromEarlierRun: 2, next: { index: 2, firstScene: 1 } });
    expect(r.chunks.map((c) => [c.reused, c.run])).toEqual([
      [true, 'run-1'],
      [true, 'run-1'],
      [false, 'run-2'],
      [false, 'run-2'],
      [false, 'run-2'],
      [false, 'run-2'],
    ]);
    expect(r).toMatchObject({ frames: 180, renderedFrames: 120, width: 640, height: 360 });

    // Every frame, none dropped or doubled, each within the encoder's noise of the single pass's.
    expect(await countFrames(joined)).toBe(180);
    const [silentA, silentB] = [await probeVideo(whole, { width: 640, height: 360, durationMs: 6000, audio: false }), await probeVideo(joined, { width: 640, height: 360, durationMs: 6000, audio: false })];
    expect(silentB.check).toEqual({ ok: true, problems: [] });
    expect([silentB.videoCodec, silentB.pixFmt, silentB.fps, silentB.videoProfile]).toEqual([silentA.videoCodec, silentA.pixFmt, silentA.fps, silentA.videoProfile]);
    const db = psnrs(joined, whole);
    expect(db).toHaveLength(180);
    const finite = db.filter((x) => Number.isFinite(x));
    expect(Math.min(...db)).toBeGreaterThan(40);
    const mean = finite.reduce((n, x) => n + x, 0) / Math.max(1, finite.length);
    expect(mean).toBeGreaterThan(45);
    console.info(`chunked against single pass: PSNR min ${Math.min(...db).toFixed(2)} dB, mean ${mean.toFixed(2)} dB over the frames that differ, ${db.length - finite.length} of ${db.length} frames identical`);
    // Aligned, not shifted: at each chunk's edge a frame is closer to the single pass's same frame than to its neighbours.
    const [fb, fa] = [frames(joined), frames(whole)];
    // Where the picture moves (the paintings' camera and dust, the cut, the cross-fade's first frame).
    for (const edge of [29, 30, 59, 60, 120, 149, 150]) {
      const same = meanDiff(fb[edge]!, fa[edge]!);
      expect(meanDiff(fb[edge]!, fa[edge - 1]!), `frame ${edge} against ${edge - 1}`).toBeGreaterThan(same);
      expect(meanDiff(fb[edge]!, fa[edge + 1]!), `frame ${edge} against ${edge + 1}`).toBeGreaterThan(same);
    }

    // The sound is mixed once and muxed over either picture: sample for sample the same, starting together.
    const mix = join(dir, 'mix.m4a');
    await mixAudio({ narration: join(dir, 'narration.wav'), out: mix, durationMs: 6000 });
    const [finalA, finalB] = [join(dir, 'final-a.mp4'), join(dir, 'final-b.mp4')];
    await muxVideo(whole, mix, finalA);
    await muxVideo(joined, mix, finalB);
    const [pa, pb] = [await probeVideo(finalA, { width: 640, height: 360, durationMs: 6000 }), await probeVideo(finalB, { width: 640, height: 360, durationMs: 6000 })];
    expect(pb.check).toEqual({ ok: true, problems: [] });
    expect([pb.startSec, pb.videoStartSec, pb.audioStartSec, pb.durationSec]).toEqual([pa.startSec, pa.videoStartSec, pa.audioStartSec, pa.durationSec]);
    expect(pcm(finalB).equals(pcm(finalA))).toBe(true);
  });

  it('renders again only a stored chunk that is not whole, and only the chunks a changed scene is on screen in', { timeout: 600_000 }, async () => {
    const store = new DiskStore(join(dir, 'store'));
    const again = async (s: RenderSpec, run: string) => {
      const ranges: (readonly [number, number] | undefined)[] = [];
      const r = await renderVideoInChunks(s, { ...opts(), outFile: join(dir, `${run}.mp4`), store, run, workDir: join(dir, `work-${run}`), targetMs: 1000, render: (x, o) => (ranges.push(o.frameRange), renderVideo(x, o)) });
      return { ranges, r };
    };
    // Everything stored by the test before: nothing is rendered.
    const all = await again(spec, 'run-3');
    expect(all.ranges).toEqual([]);
    expect(await countFrames(join(dir, 'run-3.mp4'))).toBe(180);

    // A chunk cut short (a dead attempt's partial file under the manifest) is not whole: rendered again, the rest kept.
    const fourth = all.r.chunks[3]!;
    await truncate(join(dir, 'store', `${fourth.digest}.mp4`), 2000);
    expect((await again(spec, 'run-4')).ranges).toEqual([[90, 119]]);

    // The title card's text changes: only the chunks it is on screen in (frames 60–128) are rendered again.
    const changed = await again(specWith('Another title'), 'run-5');
    expect(changed.ranges).toEqual([
      [60, 89],
      [90, 119],
      [120, 149],
    ]);
    // A file a scene shows changes on disk (same name, new bytes): the chunks that show it.
    lavfi('testsrc=size=640x360:rate=1', join(dir, 'public', 'art-other.png'), ['-frames:v', '1']);
    expect((await again(specWith('Another title'), 'run-6')).ranges).toEqual([
      [120, 149],
      [150, 179],
    ]);
  });
});
