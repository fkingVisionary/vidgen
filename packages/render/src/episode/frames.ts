import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import sharp, { type OverlayOptions } from 'sharp';
import { ffmpegBin, run } from '../mix.ts';
import { type SegmentTiming, TARGET_STREAM } from './normalise.ts';

/**
 * Frames for the final QA's vision review (design §9.2): which frames of the
 * master to look at, extracted by ffmpeg at 640 px wide (the look judge's
 * approach), and composed with sharp into contact sheets of 12 (3 across, 4
 * down), each frame labelled `segmentKey @ mm:ss`.
 */

export const FRAME_WIDTH = 640;
/** One story frame about every this long. */
export const STORY_SAMPLE_EVERY_MS = 20_000;
/**
 * How far from each join its two samples sit. Every join is a dip to black
 * (§7.7: a story fades over 0.4 s, a connective part dips over 8 frames), so
 * the frames right at a join are the darkest of all; half a second out the
 * picture is back, and the sample after the cut is still inside the first
 * GOP of its part (a short seek).
 */
export const JOIN_SAMPLE_OFFSET_MS = 500;

export const CONTACT_SHEET = {
  columns: 3,
  rows: 4,
  tileWidth: FRAME_WIDTH,
  tileHeight: 360,
  /** The label sits in a band above its frame, so it never covers a lower third. */
  labelHeight: 40,
  jpegQuality: 85,
} as const;

export type FrameSampleKind = 'third' | 'interval' | 'before-join' | 'after-join';

export interface FrameSample {
  segmentKey: string;
  kind: FrameSampleKind;
  /** Frame index on the master. */
  frame: number;
  /** The frame's time on the master. */
  atMs: number;
  /** Where to seek for exactly this frame (half a frame before it, so rounding never lands on a neighbour). */
  seekSec: number;
}

/**
 * The frames to sample, in time order (one per frame index):
 * - two per connective segment, a third and two thirds of the way through;
 * - across each story, one about every 20 s (evenly spaced, at least one);
 * - around every join, the frame half a second before it (in the earlier
 *   part) and the one half a second after it (in the later part), each kept
 *   inside its own part when the part is shorter than that.
 */
export const sampleFrameTimes = (segments: readonly SegmentTiming[], fps: number = TARGET_STREAM.video.fps): FrameSample[] => {
  const toFrame = (ms: number) => Math.round((ms * fps) / 1000);
  const picked = new Map<number, Omit<FrameSample, 'atMs' | 'seekSec'>>();
  const pick = (frame: number, segmentKey: string, kind: FrameSampleKind) => {
    if (frame >= 0 && !picked.has(frame)) picked.set(frame, { frame, segmentKey, kind });
  };
  for (const [i, s] of segments.entries()) {
    const first = toFrame(s.startMs);
    const frames = Math.max(1, toFrame(s.startMs + s.durationMs) - first);
    if (i > 0) {
      const before = segments[i - 1]!;
      pick(Math.max(toFrame(before.startMs), toFrame(s.startMs - JOIN_SAMPLE_OFFSET_MS)), before.segmentKey, 'before-join');
      pick(Math.min(first + frames - 1, toFrame(s.startMs + JOIN_SAMPLE_OFFSET_MS)), s.segmentKey, 'after-join');
    }
    if (s.role === 'STORY') {
      const count = Math.max(1, Math.round(s.durationMs / STORY_SAMPLE_EVERY_MS));
      for (let k = 0; k < count; k++) pick(first + Math.floor(((k + 0.5) * frames) / count), s.segmentKey, 'interval');
    } else {
      pick(first + Math.floor(frames / 3), s.segmentKey, 'third');
      pick(first + Math.floor((2 * frames) / 3), s.segmentKey, 'third');
    }
  }
  return [...picked.values()]
    .sort((a, b) => a.frame - b.frame)
    .map((p) => ({ ...p, atMs: Math.round((p.frame * 1000) / fps), seekSec: +(Math.max(0, p.frame - 0.5) / fps).toFixed(3) }));
};

/** mm:ss of a time (minutes keep counting past the hour). */
export const mmss = (ms: number) => {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** A tile's label: `segmentKey @ mm:ss`. */
export const frameLabel = (s: Pick<FrameSample, 'segmentKey' | 'atMs'>) => `${s.segmentKey} @ ${mmss(s.atMs)}`;

/** One frame at a time, scaled to `width` (height even, aspect kept), as a PNG. */
export const frameArgs = (input: string, seekSec: number, out: string, width: number = FRAME_WIDTH) => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-ss',
  seekSec.toFixed(3),
  '-i',
  input,
  '-frames:v',
  '1',
  '-vf',
  `scale=${width}:-2`,
  out,
];

/**
 * Extracts each sampled frame of `input` into `dir` as `<frame>.png`, a few
 * ffmpeg processes at a time (each seeks to its own frame). Every file is
 * checked: ffmpeg asked for a frame past the end exits 0 having written
 * nothing, which is an error here. After the first failure no further
 * ffmpeg is started and those still running are stopped; the promise
 * settles (with that first error) only once all of them have exited.
 */
export const extractFrames = async (
  input: string,
  samples: readonly FrameSample[],
  dir: string,
  opts: { width?: number; concurrency?: number; signal?: AbortSignal } = {},
): Promise<(FrameSample & { file: string })[]> => {
  await mkdir(dir, { recursive: true });
  const out = samples.map((s) => ({ ...s, file: join(dir, `${String(s.frame).padStart(6, '0')}.png`) }));
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, stop.signal]) : stop.signal;
  let failure: { error: unknown } | null = null;
  let next = 0;
  const extract = async (s: (typeof out)[number]) => {
    // A file left by an earlier run must not pass for this one.
    await rm(s.file, { force: true });
    await run(ffmpegBin(), frameArgs(input, s.seekSec, s.file, opts.width ?? FRAME_WIDTH), signal);
    const size = await stat(s.file).then(
      (st) => st.size,
      () => 0,
    );
    if (size === 0) throw new Error(`ffmpeg wrote no frame ${s.frame} (${s.seekSec.toFixed(3)} s) of ${input}: is it past the end?`);
  };
  const worker = async () => {
    while (!failure && next < out.length) {
      const s = out[next++]!;
      try {
        await extract(s);
      } catch (err) {
        if (!failure) {
          failure = { error: err };
          stop.abort(err);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 4, out.length)) }, worker));
  if (failure) throw (failure as { error: unknown }).error;
  return out;
};

export interface ContactTile {
  /** A file path or encoded image bytes. */
  image: string | Uint8Array;
  label: string;
}

export interface ContactSheet {
  /** JPEG. */
  image: Uint8Array;
  width: number;
  height: number;
  /** The tiles' labels in reading order (left to right, top to bottom). */
  labels: string[];
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Contact sheets of `columns × rows` tiles, in order, each frame fitted into
 * its tile (letterboxed on black) under a band with its label. The last sheet
 * has only the rows it needs.
 */
export const contactSheets = async (tiles: readonly ContactTile[], opts: Partial<typeof CONTACT_SHEET> = {}): Promise<ContactSheet[]> => {
  const o = { ...CONTACT_SHEET, ...opts };
  const perSheet = o.columns * o.rows;
  const cellHeight = o.labelHeight + o.tileHeight;
  const sheets: ContactSheet[] = [];
  for (let first = 0; first < tiles.length; first += perSheet) {
    const group = tiles.slice(first, first + perSheet);
    const width = o.columns * o.tileWidth;
    const height = Math.ceil(group.length / o.columns) * cellHeight;
    const layers: OverlayOptions[] = [];
    const labels: string[] = [];
    for (const [i, tile] of group.entries()) {
      const left = (i % o.columns) * o.tileWidth;
      const top = Math.floor(i / o.columns) * cellHeight;
      const source = typeof tile.image === 'string' ? tile.image : Buffer.from(tile.image);
      const frame = await sharp(source).resize(o.tileWidth, o.tileHeight, { fit: 'contain', background: '#000000' }).png().toBuffer();
      layers.push({ input: frame, left, top: top + o.labelHeight });
      labels.push(`<text x="${left + 12}" y="${top + Math.round(o.labelHeight * 0.72)}" font-family="DejaVu Sans, sans-serif" font-weight="bold" font-size="${Math.round(o.labelHeight * 0.6)}" fill="#ffffff">${xml(tile.label)}</text>`);
    }
    const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">${labels.join('')}</svg>`;
    layers.push({ input: Buffer.from(svg), left: 0, top: 0 });
    const image = await sharp({ create: { width, height, channels: 3, background: '#1a1a1a' } })
      .composite(layers)
      .jpeg({ quality: o.jpegQuality })
      .toBuffer();
    sheets.push({ image: new Uint8Array(image), width, height, labels: group.map((t) => t.label) });
  }
  return sheets;
};
