import { copyFile, link, mkdir, mkdtemp, readdir, rm, stat, symlink } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { RenderSpec } from '@docengine/core';
import { bundle } from '@remotion/bundler';
import { ensureBrowser, type HeadlessBrowser, makeCancelSignal, openBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { EPISODE_COMPOSITION_ID, specFrames } from './compositions/timing.ts';
import { renderEntryPoint } from './entry-point.ts';

export { renderEntryPoint };

/**
 * The render runner: a RenderSpec → a silent H.264 MP4 (CRF 18, yuv420p) of
 * all its frames or of a stretch of them (frameRange), or chosen frames as
 * PNG stills (renderStills). Chrome Headless Shell with software WebGL
 * (swangle; no GPU on the server). The Remotion bundle is built once per
 * process; each render serves it with its own public directory linked in, so
 * assets are never copied.
 */

export interface RenderVideoProgress {
  renderedFrames: number;
  encodedFrames: number;
  totalFrames: number;
  /** 0..1 over rendering and encoding. */
  progress: number;
}

export interface RenderVideoOptions {
  outFile: string;
  /** Where the spec's relative asset paths live (served in place; its files must not be symlinks themselves). */
  publicDir?: string;
  /** Browser tabs rendering at once (default: the CPU count). */
  concurrency?: number;
  /**
   * Only frames a..b of the spec's clock (0-based, both included): the file
   * holds b − a + 1 frames, frame a first, each drawn exactly as in the whole
   * render (a stretch re-made on its own). Default: every frame.
   */
  frameRange?: readonly [number, number];
  /** Chrome Headless Shell (default: env REMOTION_BROWSER_EXECUTABLE, else the one Remotion downloads). */
  browserExecutable?: string;
  onProgress?: (p: RenderVideoProgress) => void;
  signal?: AbortSignal;
}

export interface RenderVideoResult {
  outFile: string;
  width: number;
  height: number;
  /** Frames in the file: the spec's, or frameRange's. */
  frames: number;
  /** Wall time of bundling (0 when the process's bundle was reused). */
  bundleMs: number;
  /** Wall time of rendering and encoding. */
  renderMs: number;
  /** Frames rendered and encoded per second of wall time. */
  framesPerSecond: number;
}

const TIMEOUT_MS = 120_000;
/** How every frame is captured and encoded (a chunk's identity includes it: a change here re-renders every stored chunk). */
export const VIDEO_ENCODING = { codec: 'h264', crf: 18, pixelFormat: 'yuv420p', colorSpace: 'bt709', imageFormat: 'jpeg', jpegQuality: 92 } as const;
/** Software WebGL: the server has no GPU. */
const CHROMIUM_OPTIONS = { gl: 'swangle' as const };

let bundled: Promise<string> | null = null;

/** The process's bundle (built on first use; a failed build is retried next time). */
const getBundle = (): Promise<string> => {
  bundled ??= (async () => {
    const emptyPublic = await mkdtemp(join(tmpdir(), 'docengine-render-public-'));
    return bundle({ entryPoint: renderEntryPoint(), publicDir: emptyPublic, onProgress: () => undefined });
  })().catch((err: unknown) => {
    bundled = null;
    throw err;
  });
  return bundled;
};

/**
 * A serve directory: the bundle's files hard-linked (copied across devices),
 * its folders and `public` (→ the render's public directory) symlinked.
 * Remotion's server refuses a file that is itself a symlink, not one reached
 * through a symlinked folder.
 */
const serveDir = async (bundleDir: string, publicDir: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'docengine-render-serve-'));
  for (const entry of await readdir(bundleDir, { withFileTypes: true })) {
    if (entry.name === 'public') continue;
    const from = join(bundleDir, entry.name);
    const to = join(dir, entry.name);
    if (entry.isDirectory()) await symlink(from, to);
    else await link(from, to).catch(() => copyFile(from, to));
  }
  await symlink(resolve(publicDir), join(dir, 'public'));
  return dir;
};

/** The browser a render draws with: its path and size (a new build is a new file), or Remotion's own download (pinned by its version). */
export const browserIdentity = async (explicit: string | undefined): Promise<string> => {
  const path = explicit ?? process.env.REMOTION_BROWSER_EXECUTABLE ?? null;
  if (!path) return 'remotion-download';
  const st = await stat(path).catch(() => null);
  return `${path}:${st?.size ?? 'missing'}`;
};

const resolveBrowser = async (explicit: string | undefined) => {
  const path = explicit ?? process.env.REMOTION_BROWSER_EXECUTABLE ?? null;
  if (!path) await ensureBrowser();
  return path;
};

/** Why a frame range cannot be rendered from a video of `total` frames (null: it can). */
export const frameRangeProblem = (range: readonly [number, number], total: number): string | null => {
  const [a, b] = range;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < a || b >= total) return `Frames ${a}..${b} are not a range of the spec's ${total} frames (0..${total - 1})`;
  return null;
};

/**
 * Remotion's page that never answered (KI-631): the browser asked the bundle's local server for the page and got nothing
 * back. Seen twice in story 1's renders (the third, and the fifth at 20% of its video), each time failing the whole job
 * attempt, whose retry starts the render over from its checkpoints. The same render tried again at once has always worked.
 */
export const NO_RESPONSE = /but got no response/;
/** How many more times a render whose page never answered is tried, before its error goes to the job. */
export const NO_RESPONSE_RETRIES = 2;

/** `run`, tried again (up to `retries` more times, `waitMs` apart) only when its page never answered; any other error, or a cancelled render, at once. */
export const retryNoResponse = async <T>(run: () => Promise<T>, o: { signal?: AbortSignal; retries?: number; waitMs?: number; onRetry?: (err: Error, retry: number) => void } = {}): Promise<T> => {
  const retries = o.retries ?? NO_RESPONSE_RETRIES;
  for (let retry = 1; ; retry++) {
    try {
      return await run();
    } catch (err) {
      if (o.signal?.aborted || retry > retries || !(err instanceof Error) || !NO_RESPONSE.test(err.message)) throw err;
      o.onRetry?.(err, retry);
      await new Promise((r) => setTimeout(r, o.waitMs ?? 3000));
      o.signal?.throwIfAborted();
    }
  }
};

/** The spec as a video file; a render whose page never answered is tried again (KI-631). */
export const renderVideo = (input: RenderSpec, opts: RenderVideoOptions): Promise<RenderVideoResult> => retryNoResponse(() => renderVideoOnce(input, opts), opts.signal ? { signal: opts.signal } : {});

const renderVideoOnce = async (input: RenderSpec, opts: RenderVideoOptions): Promise<RenderVideoResult> => {
  const spec = RenderSpec.parse(input);
  const range = opts.frameRange ? ([opts.frameRange[0], opts.frameRange[1]] as [number, number]) : null;
  const rangeProblem = range && frameRangeProblem(range, specFrames(spec));
  if (rangeProblem) throw new Error(rangeProblem);
  opts.signal?.throwIfAborted();
  const t0 = Date.now();
  const reused = bundled !== null;
  const bundleDir = await getBundle();
  const bundleMs = reused ? 0 : Date.now() - t0;
  opts.signal?.throwIfAborted();
  const serveUrl = opts.publicDir ? await serveDir(bundleDir, opts.publicDir) : bundleDir;
  const { cancelSignal, cancel } = makeCancelSignal();
  const onAbort = () => cancel();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const browserExecutable = await resolveBrowser(opts.browserExecutable);
    const chromiumOptions = CHROMIUM_OPTIONS;
    const inputProps = spec as unknown as Record<string, unknown>;
    const composition = await selectComposition({ serveUrl, id: EPISODE_COMPOSITION_ID, inputProps, browserExecutable, chromiumOptions, timeoutInMilliseconds: TIMEOUT_MS, logLevel: 'error' });
    await mkdir(dirname(resolve(opts.outFile)), { recursive: true });
    const frames = range ? range[1] - range[0] + 1 : composition.durationInFrames;
    const t1 = Date.now();
    await renderMedia({
      composition,
      serveUrl,
      inputProps,
      frameRange: range,
      ...VIDEO_ENCODING,
      muted: true,
      enforceAudioTrack: false,
      outputLocation: opts.outFile,
      overwrite: true,
      browserExecutable,
      chromiumOptions,
      concurrency: opts.concurrency ?? availableParallelism(),
      timeoutInMilliseconds: TIMEOUT_MS,
      cancelSignal,
      logLevel: 'error',
      onProgress: (p) => opts.onProgress?.({ renderedFrames: p.renderedFrames, encodedFrames: p.encodedFrames, totalFrames: frames, progress: p.progress }),
    });
    const renderMs = Date.now() - t1;
    return { outFile: opts.outFile, width: composition.width, height: composition.height, frames, bundleMs, renderMs, framesPerSecond: +(frames / Math.max(0.001, renderMs / 1000)).toFixed(2) };
  } catch (err) {
    if (opts.signal?.aborted) throw opts.signal.reason;
    throw err;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    if (serveUrl !== bundleDir) await rm(serveUrl, { recursive: true, force: true });
  }
};

export interface RenderStillsOptions {
  /** The frames to draw, 0-based on the spec's clock. */
  frames: readonly number[];
  /** Each still is written here as frame-<n>.png (n zero-padded to five digits). */
  outDir: string;
  /** As renderVideo. */
  publicDir?: string;
  browserExecutable?: string;
  signal?: AbortSignal;
  /** Each still at this multiple of the spec's size (default 1): below 1 the same picture, drawn smaller. */
  scale?: number;
}

/**
 * Chosen frames of a RenderSpec as PNG stills: the same bundle, composition,
 * browser and settings as renderVideo, captured losslessly (no JPEG frames and
 * no H.264), so a still is exactly what the browser drew. For pixel checks and
 * review stills. Returns the files in the order of `frames`.
 */
export const renderStills = (input: RenderSpec, opts: RenderStillsOptions): Promise<string[]> => retryNoResponse(() => renderStillsOnce(input, opts), opts.signal ? { signal: opts.signal } : {});

const renderStillsOnce = async (input: RenderSpec, opts: RenderStillsOptions): Promise<string[]> => {
  const spec = RenderSpec.parse(input);
  opts.signal?.throwIfAborted();
  const bundleDir = await getBundle();
  opts.signal?.throwIfAborted();
  const serveUrl = opts.publicDir ? await serveDir(bundleDir, opts.publicDir) : bundleDir;
  const { cancelSignal, cancel } = makeCancelSignal();
  const onAbort = () => cancel();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  let browser: HeadlessBrowser | null = null;
  try {
    const browserExecutable = await resolveBrowser(opts.browserExecutable);
    const chromiumOptions = CHROMIUM_OPTIONS;
    const inputProps = spec as unknown as Record<string, unknown>;
    browser = await openBrowser('chrome', { browserExecutable, chromiumOptions, logLevel: 'error' });
    const composition = await selectComposition({
      serveUrl,
      id: EPISODE_COMPOSITION_ID,
      inputProps,
      browserExecutable,
      chromiumOptions,
      puppeteerInstance: browser,
      timeoutInMilliseconds: TIMEOUT_MS,
      logLevel: 'error',
    });
    for (const frame of opts.frames) {
      if (!Number.isInteger(frame) || frame < 0 || frame >= composition.durationInFrames) throw new Error(`Frame ${frame} is not one of the spec's ${composition.durationInFrames} frames`);
    }
    await mkdir(opts.outDir, { recursive: true });
    const files: string[] = [];
    for (const frame of opts.frames) {
      const output = join(opts.outDir, `frame-${String(frame).padStart(5, '0')}.png`);
      await renderStill({
        composition,
        serveUrl,
        inputProps,
        frame,
        output,
        imageFormat: 'png',
        overwrite: true,
        ...(opts.scale ? { scale: opts.scale } : {}),
        puppeteerInstance: browser,
        browserExecutable,
        chromiumOptions,
        timeoutInMilliseconds: TIMEOUT_MS,
        cancelSignal,
        logLevel: 'error',
      });
      files.push(output);
    }
    return files;
  } catch (err) {
    if (opts.signal?.aborted) throw opts.signal.reason;
    throw err;
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    await browser?.close({ silent: true }).catch(() => undefined);
    if (serveUrl !== bundleDir) await rm(serveUrl, { recursive: true, force: true });
  }
};
