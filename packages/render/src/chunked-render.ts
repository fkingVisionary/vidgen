import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { RenderSpec } from '@docengine/core';
import { CHUNK_FORMAT, CHUNK_TARGET_MS, chunkDigest, drawingIdentity, fileSha256, planChunks, sliceFiles, specSlice, type ChunkPlan, type DrawingIdentity } from './chunks.ts';
import { concatFiles } from './episode/concat.ts';
import { countFrames } from './episode/normalise.ts';
import { browserIdentity, renderVideo, VIDEO_ENCODING, type RenderVideoOptions, type RenderVideoProgress, type RenderVideoResult } from './render.ts';

/**
 * The silent render in chunks (docs/design/RENDER_RESUME.md): the spec's
 * chunks (planChunks), each found in the store by its digest and checked
 * whole, or rendered from the whole spec with its frame range and stored,
 * then joined by stream copy into one file that must count every frame. A
 * video of one chunk is rendered exactly as renderVideo renders it, with no
 * store and no join. An abort stops the chunk in hand: nothing of it is
 * stored, every chunk before it is.
 */

/** What is stored beside a chunk's file, after it: its completeness is checked against this. */
export interface ChunkManifest {
  format: string;
  digest: string;
  fromFrame: number;
  toFrame: number;
  frames: number;
  bytes: number;
  sha256: string;
  /** The attempt (a run id) that rendered it. */
  run: string;
}

/** Where chunks are kept between attempts (the job's storage, by render). */
export interface ChunkStore {
  /**
   * The stored chunk of `digest` downloaded to `file`, with its manifest; null when none is stored, or its manifest is
   * broken. Throws where the store does not answer: the chunk may well be there (KI-970).
   */
  fetch(digest: string, file: string, signal?: AbortSignal): Promise<ChunkManifest | null>;
  /** Store a rendered chunk: its file first, then its manifest. */
  save(file: string, manifest: ChunkManifest, signal?: AbortSignal): Promise<void>;
}

/** A chunk of the plan, with its digest and where it came from this time. */
export interface ChunkState extends ChunkPlan {
  digest: string;
  /** Found stored and whole (not rendered this time). */
  reused: boolean;
  /** The run that rendered it (this run's id when rendered now). */
  run: string;
}

/** The plan as it stands before anything is rendered: what is kept, where the render starts. */
export interface ChunkedPlanEvent {
  chunks: readonly ChunkState[];
  scenes: number;
  /** The first chunk to render (null: every chunk is stored). */
  next: ChunkState | null;
  /** Chunks reused that an earlier run (another attempt) rendered. */
  fromEarlierRun: number;
}

export interface ChunkedRenderOptions extends Omit<RenderVideoOptions, 'frameRange'> {
  store: ChunkStore;
  /** This attempt's id (recorded on the chunks it renders). */
  run: string;
  /** Where chunk files are written and downloaded (made; emptied after). */
  workDir: string;
  /** About this much video per chunk (default CHUNK_TARGET_MS). */
  targetMs?: number;
  /** The renderer (default renderVideo). Tests wrap it. */
  render?: (spec: RenderSpec, opts: RenderVideoOptions) => Promise<RenderVideoResult>;
  /** Called once the stored chunks are known, before anything is rendered. */
  onPlan?: (e: ChunkedPlanEvent) => void | Promise<void>;
}

export interface ChunkedRenderResult extends RenderVideoResult {
  chunks: ChunkState[];
  /** Frames rendered this time (the rest were reused). */
  renderedFrames: number;
}

let identity: Promise<DrawingIdentity> | null = null;
/** The drawing code's identity, read once per process (a failed read is tried again next time). */
const drawing = (): Promise<DrawingIdentity> => {
  identity ??= drawingIdentity().catch((err: unknown) => {
    identity = null;
    throw err;
  });
  return identity;
};

/** The identity a chunk is drawn and encoded with: the drawing code, the encoder settings and the browser. */
export async function renderIdentity(browserExecutable: string | undefined): Promise<DrawingIdentity> {
  const d = await drawing();
  const extra = JSON.stringify({ encoding: VIDEO_ENCODING, browser: await browserIdentity(browserExecutable) });
  return { shared: `${d.shared}+${extra}`, templates: d.templates };
}

/** Whether a fetched chunk is the one asked for and whole: its manifest, its bytes and its frame count. */
async function wholeChunk(chunk: ChunkPlan & { digest: string }, manifest: ChunkManifest | null, file: string, signal?: AbortSignal): Promise<boolean> {
  if (!manifest) return false;
  if (manifest.format !== CHUNK_FORMAT || manifest.digest !== chunk.digest || manifest.fromFrame !== chunk.fromFrame || manifest.toFrame !== chunk.toFrame || manifest.frames !== chunk.frames) return false;
  const st = await stat(file).catch(() => null);
  if (!st?.isFile() || st.size !== manifest.bytes) return false;
  if ((await fileSha256(file)) !== manifest.sha256) return false;
  return (await countFrames(file, signal).catch(() => -1)) === chunk.frames;
}

export async function renderVideoInChunks(input: RenderSpec, opts: ChunkedRenderOptions): Promise<ChunkedRenderResult> {
  const spec = RenderSpec.parse(input);
  const { store, run, workDir, targetMs = CHUNK_TARGET_MS, onPlan, render: renderWith, ...renderOpts } = opts;
  const render = renderWith ?? renderVideo;
  const plan = planChunks(spec, targetMs);
  // One chunk: the render as it always was (no frame range, no store, no join).
  if (plan.length === 1) {
    const only = plan[0]!;
    await onPlan?.({ chunks: [{ ...only, digest: '', reused: false, run }], scenes: spec.scenes.length, next: { ...only, digest: '', reused: false, run }, fromEarlierRun: 0 });
    const r = await render(spec, renderOpts);
    return { ...r, chunks: [{ ...only, digest: '', reused: false, run }], renderedFrames: r.frames };
  }
  await mkdir(workDir, { recursive: true });
  try {
    const id = await renderIdentity(opts.browserExecutable);
    const hashes = new Map<string, string | null>();
    const fileOf = (c: ChunkPlan) => join(workDir, `chunk-${String(c.index).padStart(4, '0')}.mp4`);
    // Each chunk's digest, and whether it is stored whole.
    const chunks: ChunkState[] = [];
    for (const c of plan) {
      opts.signal?.throwIfAborted();
      const digest = chunkDigest({ identity: id, chunk: c, spec, files: await sliceFiles(specSlice(spec, c), opts.publicDir, hashes) });
      const file = fileOf(c);
      const manifest = await store.fetch(digest, file, opts.signal);
      const whole = await wholeChunk({ ...c, digest }, manifest, file, opts.signal);
      if (!whole) await rm(file, { force: true });
      chunks.push({ ...c, digest, reused: whole, run: whole ? manifest!.run : run });
    }
    const next = chunks.find((c) => !c.reused) ?? null;
    await onPlan?.({ chunks, scenes: spec.scenes.length, next, fromEarlierRun: chunks.filter((c) => c.reused && c.run !== run).length });

    // The chunks not stored, in order: each rendered, checked, stored; an abort leaves the one in hand unstored.
    const toRender = chunks.filter((c) => !c.reused);
    const totalToRender = toRender.reduce((n, c) => n + c.frames, 0);
    let before = 0;
    let renderMs = 0;
    let bundleMs = 0;
    let size: { width: number; height: number } = { width: spec.width, height: spec.height };
    for (const c of toRender) {
      const file = fileOf(c);
      const r = await render(spec, {
        ...renderOpts,
        outFile: file,
        frameRange: [c.fromFrame, c.toFrame],
        ...(renderOpts.onProgress
          ? {
              onProgress: (p: RenderVideoProgress) =>
                renderOpts.onProgress!({
                  renderedFrames: before + p.renderedFrames,
                  encodedFrames: before + p.encodedFrames,
                  totalFrames: totalToRender,
                  progress: (before + p.progress * c.frames) / Math.max(1, totalToRender),
                }),
            }
          : {}),
      });
      renderMs += r.renderMs;
      bundleMs += r.bundleMs;
      size = { width: r.width, height: r.height };
      const frames = await countFrames(file, opts.signal);
      if (frames !== c.frames) throw new Error(`Chunk ${c.index + 1} (frames ${c.fromFrame}..${c.toFrame}) was rendered with ${frames} frame(s), not ${c.frames}`);
      const st = await stat(file);
      await store.save(file, { format: CHUNK_FORMAT, digest: c.digest, fromFrame: c.fromFrame, toFrame: c.toFrame, frames: c.frames, bytes: st.size, sha256: await fileSha256(file), run }, opts.signal);
      before += c.frames;
    }

    // The join: stream copy, each chunk its exact length; the result counts every frame.
    opts.signal?.throwIfAborted();
    await mkdir(dirname(resolve(opts.outFile)), { recursive: true });
    await concatFiles(
      chunks.map((c) => ({ path: fileOf(c), durationSec: c.frames / spec.fps })),
      join(workDir, 'chunks.ffconcat'),
      opts.outFile,
      opts.signal,
    );
    const total = plan.reduce((n, c) => n + c.frames, 0);
    const joined = await countFrames(opts.outFile, opts.signal);
    if (joined !== total) throw new Error(`The joined render counts ${joined} frame(s), not ${total}`);
    return {
      outFile: opts.outFile,
      width: size.width,
      height: size.height,
      frames: total,
      bundleMs,
      renderMs,
      framesPerSecond: +(totalToRender / Math.max(0.001, renderMs / 1000)).toFixed(2),
      chunks,
      renderedFrames: totalToRender,
    };
  } catch (err) {
    if (opts.signal?.aborted) throw opts.signal.reason;
    throw err;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
