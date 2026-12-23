import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { brandRoot, renderLookOf } from '@docengine/animation';
import { sayWhatGuide, SAY_WHAT_PROFILE } from '@docengine/channel';
import {
  ChannelStyleGuideContent,
  CONNECTIVE_BOUNDARY,
  encodeMouthLevels,
  presenterMascotFilesIn,
  RENDER_LIMITS,
  RENDER_SPEC_VERSION,
  RenderSpec,
  TRANSITION_MS,
  type CaptionLook,
  type ChannelFormat,
  type PresenterExpression,
  type PresenterPose,
  type RenderCaptionWord,
  type RenderNarrator,
  type RenderScene,
  type RenderStageParams,
  type RenderStylePack,
} from '@docengine/core';
import { connectiveMidpointsSec } from '@docengine/judge';
import {
  concatFiles,
  detectMaster,
  masterLoudness,
  mixAudio,
  mouthLevels,
  muxMaster,
  muxVideo,
  normaliseSegment,
  probeVideo,
  renderVideo,
  scanFile,
  TARGET_STREAM,
  type NormalisedSegment,
  type RenderVideoProgress,
} from '@docengine/render';
import sharp from 'sharp';

/**
 * The render-speed probe (IMPLEMENTATION_PLAN Stage 4 item 7: render
 * throughput is measured on the production instance first). It spends
 * nothing and calls no provider: it renders built-in synthetic content made
 * from files the image already carries, on this machine's CPU, at the
 * production settings, and times it.
 *
 *  1. STAGE: N seconds of a Say What? story as the animation job builds one
 *     (the member variant: a fade in from black and out to it), one stage
 *     scene every ~5 s: the cartoon look's set picture (the approved set
 *     anchor, at the 1920×1080 a painted set has) in three variants, three
 *     cut-out figures (the approved figure anchor keyed out of its white,
 *     two poses each) that enter, talk, hop and swap poses, a thrown and a
 *     resting prop, pops, a shape, a camera that pushes in and punches, the
 *     honesty label's tag, the set's warm light on the cast, a night grade
 *     and a candle in some scenes, captions throughout, and the narrator in
 *     his corner (his windows, slides, halo, face and pose beats and mouth),
 *     in Say What?'s render style, at ANIMATION_RENDER_CONCURRENCY tabs (the
 *     CPU count when unset), as the story render does.
 *  2. PRESENTER: N seconds of a connective segment as the frame render
 *     builds one: the full-frame presenter talking on a painted backdrop,
 *     with face and pose beats, his mouth, a lower third and the segment's
 *     fade in and dip out, at the CPU count's tabs (the frame render is
 *     given no concurrency setting).
 *  3. FFMPEG: the two renders given a synthetic narration (the per-segment
 *     mix to −14 LUFS and the mux, timed on their own), then assembly's
 *     pass over them (normalise, join, the master loudness pass, the mux and
 *     its probe), then QA's detectors over the master (timed on their own).
 *
 * Each part's wall time, frames per second, seconds of work per minute of
 * video, the peak memory of this process and its children, and the CPU count
 * and concurrency it ran with; and from them how long a story and the pilot
 * episode take to render (extrapolate, a pure function).
 *
 * It lives in the API, not in packages/render: it needs the API's settings
 * (ANIMATION_RENDER_CONCURRENCY), the image's file layout (the brand set and
 * the cartoon look's anchors), the Say What? channel's look and anthology
 * format (modules/channel) and the Director's connective budget
 * (modules/judge), none of which the render package depends on.
 */

/** What a route may ask for (seconds of each rendered part). */
export const PROBE_SECONDS = { min: 10, max: 120, default: 30 } as const;
/** The pilot episode (§5.7 of the anthology design): three stories. */
export const PILOT_STORIES = 3;
/** The story length the plain-words estimate is given for (minutes); the range uses the format's own. */
export const TYPICAL_STORY_MINUTES = 5;
/** A stage scene every this long (a Say What? shot runs up to 8 s: maxShotMs). */
const SHOT_MS = 5000;
const NARRATOR_HEIGHT = 0.42;
/** How often the memory of the process tree is sampled. */
const SAMPLE_MS = 500;

export interface RenderProbeOptions {
  /** Seconds of each rendered part (the route allows PROBE_SECONDS; tests render less). */
  seconds: number;
  /** Tabs for the stage render: ANIMATION_RENDER_CONCURRENCY (undefined: the CPU count, as the story render). */
  stageConcurrency?: number;
  /** Tabs for the presenter render (undefined: the CPU count, as the frame render). */
  presenterConcurrency?: number;
  /** Default: env REMOTION_BROWSER_EXECUTABLE, else the browser the image carries (as every render). */
  browserExecutable?: string;
  /** Where the probe's temp dir is made (default: the OS temp dir). */
  tmpRoot?: string;
  /** Keep the temp dir (its pictures and videos) instead of removing it; its path is in the result. */
  keepFiles?: boolean;
  signal?: AbortSignal;
  /** A line about what the probe is doing (the route's progress). */
  onProgress?: (line: string) => void;
}

export interface ProbeMachine {
  /** The CPUs the renderer counts (min of Node's availableParallelism and nproc): what "the CPU count" means above. */
  cpuCount: number;
  availableParallelism: number;
  /** os.cpus().length (may be the host's). */
  cpus: number;
  /** The container's CPU quota in CPUs (cgroup cpu.max), null when there is none or it cannot be read. */
  cpuQuota: number | null;
  /** The container's memory limit (cgroup), null when there is none or it cannot be read. */
  memoryLimitMb: number | null;
  totalMemoryMb: number;
  ffmpeg: string | null;
}

export interface ProbePart {
  name: 'stage' | 'presenter' | 'ffmpeg';
  what: string;
  /** Seconds of video the part made or processed. */
  videoSeconds: number;
  frames: number;
  /** Wall time of the part (a render: browser start, composition, frames and encode; the bundle is reported once, apart). */
  wallSeconds: number;
  framesPerSecond: number;
  /** Seconds of wall time per minute of video: the rate the estimate scales. */
  secondsPerVideoMinute: number;
  /** The highest memory of this process and its children while the part ran (the sum of their resident sets; shared pages counted in each, so an upper bound). */
  peakRssMb: number | null;
  cpuCount: number;
  /** Browser tabs at once (null for ffmpeg: one process at a time, its own threads). */
  concurrency: number | null;
  /** Where the concurrency came from. */
  concurrencySource: string;
  /** ffmpeg only: each step's wall seconds. */
  steps?: Record<string, number>;
  /** ffmpeg only: how each segment reached the target stream (copy, or re-encode with why). */
  segments?: { name: string; video: 'copy' | 'reencode'; reasons: string[] }[];
}

/** Work timed beside a part, scaled in the estimate too. */
export interface ProbeExtra {
  name: 'mix and mux' | 'QA detectors';
  what: string;
  videoSeconds: number;
  wallSeconds: number;
  secondsPerVideoMinute: number;
}

export interface RenderProbeResult {
  seconds: number;
  settings: { width: number; height: number; fps: number };
  machine: ProbeMachine;
  /** The renderer's bundle (built once per process, at its first render; reused: 0). */
  bundle: { seconds: number; reused: boolean };
  /** Making the synthetic pictures (not scaled). */
  prepareSeconds: number;
  parts: ProbePart[];
  extras: ProbeExtra[];
  /**
   * A story render's scan of its finished file (FILECHECK-1, KI-897), timed over the probe's master: what that step
   * costs on this machine, for no spend. Not in the estimate; null: the scan failed here (a note says why).
   */
  fileScanMs?: number | null;
  extrapolation: Extrapolation;
  notes: string[];
  /** keepFiles: where the files are. */
  dir?: string;
}

// ── The extrapolation (pure) ─────────────────────────────────────────────────

/** Seconds of wall time per minute of video, as measured. */
export interface ProbeRates {
  stage: number;
  presenter: number;
  /** A segment's mix and mux (each story and each connective segment has one). */
  mixMux: number;
  /** The episode's assembly over its whole length. */
  assembly: number;
  /** QA's detectors over the whole master. */
  detectors: number;
  /** The renderer's bundle, once after a deploy (seconds; 0 when it was reused). */
  bundleSeconds: number;
}

/** The pilot's shape: its story count, story lengths and the frame's length (the format's connective budget). */
export interface PilotPlan {
  stories: number;
  storyMinutes: { min: number; typical: number; max: number };
  frameSeconds: { min: number; mid: number; max: number };
  /** The connective parts as the format gives them, for the plain words ("cold open 30-60 s, …"). */
  frameParts: string;
}

export interface EpisodeEstimate {
  storyMinutes: number;
  frameSeconds: number;
  /** Minutes of video in the episode. */
  videoMinutes: number;
  /** Minutes of wall time to render it, one job at a time. */
  renderMinutes: number;
  breakdown: { storiesMinutes: number; frameMinutes: number; assemblyMinutes: number; detectorsMinutes: number; bundleMinutes: number };
}

export interface Extrapolation {
  /** "a 5-minute story renders in about X min; the 3-story pilot with its frame in about Y min" */
  summary: string;
  lines: string[];
  numbersUsed: string[];
  rates: ProbeRates;
  story: { minutes: number; renderMinutes: number };
  pilot: EpisodeEstimate;
  range: { low: EpisodeEstimate; high: EpisodeEstimate };
}

const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;

/** A duration in plain words: "about 4.5 min" under 10 minutes, "about 42 min" under two hours, else "about 3.4 h (205 min)". */
export function aboutMinutes(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 0) return 'an unknown time';
  if (minutes < 10) return `about ${round(minutes)} min`;
  if (minutes < 120) return `about ${Math.round(minutes)} min`;
  return `about ${round(minutes / 60)} h (${Math.round(minutes)} min)`;
}

/**
 * The connective parts' length for an episode of `stories` stories (seconds): every part but STORY once, a TRANSITION
 * between every two stories; at the shortest, at the midpoints (the Director's connectiveMidpointsSec) and at the
 * longest of each part's seconds range.
 */
export function connectiveSeconds(format: Pick<ChannelFormat, 'parts'>, stories: number): { min: number; mid: number; max: number } {
  const sum = (end: 'min' | 'max') => format.parts.reduce((s, p) => s + (p.part === 'STORY' || !p.seconds ? 0 : p.seconds[end] * (p.part === 'TRANSITION' ? stories - 1 : 1)), 0);
  return { min: sum('min'), mid: connectiveMidpointsSec(format, stories), max: sum('max') };
}

/** The pilot as the anthology format shapes it: its story count, the format's story minutes and the frame's connective budget. */
export function pilotPlan(format: Pick<ChannelFormat, 'parts' | 'stories'>, stories = PILOT_STORIES, typicalStoryMinutes = TYPICAL_STORY_MINUTES): PilotPlan {
  const each = format.stories?.minutesEach ?? { min: typicalStoryMinutes, max: typicalStoryMinutes };
  const frameParts = format.parts
    .filter((p) => p.part !== 'STORY' && p.seconds)
    .map((p) => {
      const n = p.part === 'TRANSITION' ? stories - 1 : 1;
      const label = p.part.toLowerCase().replace('_', ' ');
      return `${n === 1 ? label : `${n} ${label}s`} ${p.seconds!.min}-${p.seconds!.max} s${n === 1 ? '' : ' each'}`;
    })
    .join(', ');
  return { stories, storyMinutes: { min: each.min, typical: typicalStoryMinutes, max: each.max }, frameSeconds: connectiveSeconds(format, stories), frameParts };
}

/** Say What?'s anthology format (the only anthology channel): what the pilot is shaped by. */
export function sayWhatAnthology(): Pick<ChannelFormat, 'parts' | 'stories'> {
  const f = SAY_WHAT_PROFILE.editorial?.formats?.find((x) => x.key === 'ANTHOLOGY');
  if (!f || !f.stories) throw new Error("Say What?'s profile has no anthology format");
  return { parts: f.parts.map((p) => ({ part: p.part, seconds: p.seconds ? { min: p.seconds.min, max: p.seconds.max } : null })), stories: { min: f.stories.min, max: f.stories.max, minutesEach: { min: f.stories.minutesEach.min, max: f.stories.minutesEach.max } } };
}

/** One episode's render time at the measured rates: each story rendered, mixed and muxed; the frame likewise; the assembly and QA's detectors over the whole; the bundle once. */
function episodeAt(rates: ProbeRates, stories: number, storyMinutes: number, frameSeconds: number): EpisodeEstimate {
  const frameMin = frameSeconds / 60;
  const videoMinutes = stories * storyMinutes + frameMin;
  const breakdown = {
    storiesMinutes: (stories * storyMinutes * (rates.stage + rates.mixMux)) / 60,
    frameMinutes: (frameMin * (rates.presenter + rates.mixMux)) / 60,
    assemblyMinutes: (videoMinutes * rates.assembly) / 60,
    detectorsMinutes: (videoMinutes * rates.detectors) / 60,
    bundleMinutes: rates.bundleSeconds / 60,
  };
  const renderMinutes = breakdown.storiesMinutes + breakdown.frameMinutes + breakdown.assemblyMinutes + breakdown.detectorsMinutes + breakdown.bundleMinutes;
  return { storyMinutes, frameSeconds, videoMinutes, renderMinutes, breakdown };
}

/**
 * How long a story and the pilot take to render at the measured rates, in plain words and in numbers. Scaled
 * linearly from the probe's parts; one job at a time (WORKER_CONCURRENCY 1); render time only.
 */
export function extrapolate(rates: ProbeRates, plan: PilotPlan): Extrapolation {
  const s = plan.storyMinutes;
  const story = { minutes: s.typical, renderMinutes: (s.typical * (rates.stage + rates.mixMux)) / 60 };
  const pilot = episodeAt(rates, plan.stories, s.typical, plan.frameSeconds.mid);
  const low = episodeAt(rates, plan.stories, s.min, plan.frameSeconds.min);
  const high = episodeAt(rates, plan.stories, s.max, plan.frameSeconds.max);
  const b = pilot.breakdown;
  const summary = `a ${s.typical}-minute story renders in ${aboutMinutes(story.renderMinutes)}; the ${plan.stories}-story pilot with its frame in ${aboutMinutes(pilot.renderMinutes)}`;
  const lines = [
    `${summary[0]!.toUpperCase()}${summary.slice(1)} (${round(pilot.videoMinutes)} min of video: ${plan.stories} stories of ${s.typical} min and a frame of ${plan.frameSeconds.mid} s).`,
    `Range: from ${aboutMinutes(low.renderMinutes)} (${plan.stories} stories of ${s.min} min, the frame at its shortest ${plan.frameSeconds.min} s: ${round(low.videoMinutes)} min of video) to ${aboutMinutes(high.renderMinutes)} (${plan.stories} stories of ${s.max} min, the frame at its longest ${plan.frameSeconds.max} s: ${round(high.videoMinutes)} min of video).`,
    `The pilot's ${aboutMinutes(pilot.renderMinutes).replace('about ', '')}: the stories ${aboutMinutes(b.storiesMinutes)}, the frame ${aboutMinutes(b.frameMinutes)}, the assembly ${aboutMinutes(b.assemblyMinutes)}, QA's detectors ${aboutMinutes(b.detectorsMinutes)}${b.bundleMinutes > 0 ? `, and the renderer's bundle ${aboutMinutes(b.bundleMinutes)} once after a deploy` : ''}.`,
    `A story the look review re-stages is rendered a second time: up to ${aboutMinutes(2 * story.renderMinutes)} for that story.`,
    'Render time only, one job at a time: the paid steps (research, scripts, narration, pictures, the look review, the Judge, QA\'s vision review) and the waits at the gates are not in it.',
  ];
  const numbersUsed = [
    `${plan.stories} stories (the pilot)`,
    `each story ${s.typical} min (the range: the format's ${s.min}-${s.max} min a story)`,
    `the frame ${plan.frameSeconds.mid} s: the midpoints of the anthology format's connective parts for ${plan.stories} stories (${plan.frameParts}); the range ${plan.frameSeconds.min}-${plan.frameSeconds.max} s`,
    "the frame's cold open is counted at the presenter's rate (its story clips were not probed)",
    `rates, seconds of wall time per minute of video: stage ${round(rates.stage)}, presenter ${round(rates.presenter)}, mix and mux ${round(rates.mixMux)}, assembly ${round(rates.assembly)}, QA's detectors ${round(rates.detectors)}; the bundle ${round(rates.bundleSeconds)} s once`,
  ];
  return { summary, lines, numbersUsed, rates, story, pilot, range: { low, high } };
}

// ── The machine ──────────────────────────────────────────────────────────────

const readText = (file: string) => readFile(file, 'utf8').then((s) => s.trim()).catch(() => null);

const nproc = () =>
  new Promise<number | null>((resolve) => {
    execFile('nproc', (err, stdout) => {
      const n = err ? NaN : parseInt(String(stdout).trim(), 10);
      resolve(Number.isFinite(n) && n > 0 ? n : null);
    });
  });

const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';

/** What the probe ran on: the CPU count as the renderer counts it (Remotion: min of availableParallelism and nproc), the container's limits where cgroup says. */
export async function probeMachine(): Promise<ProbeMachine> {
  const parallel = availableParallelism();
  const n = await nproc();
  // cgroup v2 ("max 100000" or "<quota> <period>"), else v1.
  let cpuQuota: number | null = null;
  const v2 = await readText('/sys/fs/cgroup/cpu.max');
  if (v2) {
    const [quota, period] = v2.split(/\s+/);
    if (quota && quota !== 'max' && Number(period) > 0) cpuQuota = round(Number(quota) / Number(period), 2);
  } else {
    const quota = Number(await readText('/sys/fs/cgroup/cpu/cpu.cfs_quota_us'));
    const period = Number(await readText('/sys/fs/cgroup/cpu/cpu.cfs_period_us'));
    if (quota > 0 && period > 0) cpuQuota = round(quota / period, 2);
  }
  let memoryLimitMb: number | null = null;
  const mem = (await readText('/sys/fs/cgroup/memory.max')) ?? (await readText('/sys/fs/cgroup/memory/memory.limit_in_bytes'));
  // cgroup v1 writes "no limit" as a huge number.
  if (mem && mem !== 'max' && Number(mem) > 0 && Number(mem) < 2 ** 60) memoryLimitMb = Math.round(Number(mem) / 2 ** 20);
  const ffmpeg = await new Promise<string | null>((resolve) => execFile(ffmpegBin(), ['-hide_banner', '-version'], (err, stdout) => resolve(err ? null : (/^ffmpeg version (\S+)/.exec(String(stdout))?.[1] ?? null))));
  return { cpuCount: n === null ? parallel : Math.min(parallel, n), availableParallelism: parallel, cpus: cpus().length, cpuQuota, memoryLimitMb, totalMemoryMb: Math.round(totalmem() / 2 ** 20), ffmpeg };
}

/** The resident set of `root` and every process under it (bytes), from /proc; null where there is no /proc. */
async function treeRssBytes(root: number): Promise<number | null> {
  let entries: string[];
  try {
    entries = await readdir('/proc');
  } catch {
    return null;
  }
  const children = new Map<number, number[]>();
  await Promise.all(
    entries
      .filter((e) => /^\d+$/.test(e))
      .map(async (e) => {
        const stat = await readText(`/proc/${e}/stat`);
        if (!stat) return;
        // "pid (comm) state ppid …": the comm may hold spaces and parentheses.
        const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
        if (!Number.isInteger(ppid)) return;
        children.set(ppid, [...(children.get(ppid) ?? []), Number(e)]);
      }),
  );
  const pids: number[] = [];
  for (const queue = [root]; queue.length; ) {
    const pid = queue.pop()!;
    pids.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  let bytes = 0;
  for (const pid of pids) {
    const kb = /VmRSS:\s+(\d+)\s+kB/.exec((await readText(`/proc/${pid}/status`)) ?? '')?.[1];
    if (kb) bytes += Number(kb) * 1024;
  }
  return bytes;
}

/** Samples the memory of this process and its children until stopped; the peak in MB (this process alone where there is no /proc). */
function memorySampler(): { stop: () => Promise<number | null> } {
  let peak = 0;
  let busy: Promise<void> | null = null;
  const sample = () => {
    busy ??= treeRssBytes(process.pid)
      .then((b) => {
        peak = Math.max(peak, b ?? process.memoryUsage().rss);
      })
      .catch(() => undefined)
      .finally(() => (busy = null));
    return busy;
  };
  void sample();
  const timer = setInterval(() => void sample(), SAMPLE_MS);
  timer.unref();
  return {
    stop: async () => {
      clearInterval(timer);
      await busy;
      await sample();
      return peak ? Math.round(peak / 2 ** 20) : null;
    },
  };
}

// ── The synthetic pictures ───────────────────────────────────────────────────

/** The files the probe draws from, all in the image: the brand set's mascot and the cartoon look's two approved anchors. */
export function probeSources(root = brandRoot()): { mascotDir: string; setPicture: string; figurePicture: string } {
  const anchors = join(root, 'modules/animation/assets/history-economics');
  const out = { mascotDir: join(root, 'brand/say-what/mascot'), setPicture: join(anchors, 'set-anchor.png'), figurePicture: join(anchors, 'character-anchor.png') };
  for (const f of [join(out.mascotDir, 'mascot_front.svg'), out.setPicture, out.figurePicture]) if (!existsSync(f)) throw new Error(`The render probe needs ${f}, which is not here`);
  return out;
}

/** The figure anchor as a cut-out: its white background (reached from the edges) made transparent, trimmed, at a painted sprite's height. */
async function cutOut(file: string, height: number): Promise<Buffer> {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const seen = new Uint8Array(w * h);
  const white = (i: number) => data[i * 4]! > 232 && data[i * 4 + 1]! > 232 && data[i * 4 + 2]! > 232;
  const stack: number[] = [];
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
  while (stack.length) {
    const i = stack.pop()!;
    if (seen[i] || !white(i)) continue;
    seen[i] = 1;
    data[i * 4 + 3] = 0;
    const x = i % w;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (i >= w) stack.push(i - w);
    if (i < (h - 1) * w) stack.push(i + w);
  }
  const trimmed = await sharp(data, { raw: { width: w, height: h, channels: 4 } }).trim({ threshold: 1 }).png().toBuffer();
  return sharp(trimmed).resize({ height, kernel: 'lanczos3' }).png().toBuffer();
}

const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const COIN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><circle cx="128" cy="128" r="112" fill="#f2c14e" stroke="#111" stroke-width="12"/><circle cx="128" cy="128" r="70" fill="none" stroke="#b8860b" stroke-width="10"/><path d="M128 78 V178 M100 100 H156 M100 156 H156" stroke="#111" stroke-width="12" stroke-linecap="round"/></svg>`;
const BAG_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="300" viewBox="0 0 256 300"><path d="M90 60 Q128 20 166 60 L150 90 Q230 150 210 250 Q200 285 128 285 Q56 285 46 250 Q26 150 106 90 Z" fill="#c49a6c" stroke="#111" stroke-width="12" stroke-linejoin="round"/><path d="M100 92 H156" stroke="#7a4e2a" stroke-width="12" stroke-linecap="round"/></svg>`;

/** The public directory both renders read: three sets, three figures in two poses each, two props, the mascot's vector set (linked). */
async function preparePublicDir(dir: string, src: ReturnType<typeof probeSources>, width: number, height: number): Promise<void> {
  await mkdir(dir, { recursive: true });
  const set = sharp(src.setPicture).resize(width, height, { fit: 'cover', kernel: 'lanczos3' });
  await set.clone().png().toFile(join(dir, 'set-a.png'));
  await set.clone().flop().png().toFile(join(dir, 'set-b.png'));
  await set.clone().modulate({ hue: 200, brightness: 0.9 }).png().toFile(join(dir, 'set-c.png'));
  const figure = await cutOut(src.figurePicture, 1000);
  const variants: [string, ReturnType<typeof sharp>][] = [
    ['fig-1', sharp(figure)],
    ['fig-2', sharp(figure).modulate({ hue: 150 })],
    ['fig-3', sharp(figure).modulate({ hue: 260, saturation: 1.2 }).flop()],
  ];
  for (const [name, img] of variants) {
    const base = await img.png().toBuffer();
    await writeFile(join(dir, `${name}-a.png`), base);
    await sharp(base).rotate(7, { background: CLEAR }).png().toFile(join(dir, `${name}-b.png`));
  }
  await sharp(Buffer.from(COIN_SVG)).png().toFile(join(dir, 'coin.png'));
  await sharp(Buffer.from(BAG_SVG)).png().toFile(join(dir, 'bag.png'));
  // Served in place through a linked folder (the render server refuses a file that is itself a link).
  await symlink(src.mascotDir, join(dir, 'mascot'));
}

// ── The specs ────────────────────────────────────────────────────────────────

const FPS = RENDER_LIMITS.fps;
const NARRATION =
  'In the winter of sixteen thirty six a single tulip bulb sold for more than a house on the finest canal in Amsterdam and nobody could say why until the market simply stopped one morning and the buyers were gone'.split(
    ' ',
  );

/** Narration-like loudness per frame: syllables at 4.5 Hz, every third stressed, a breath every four seconds. */
function speechEnergies(frames: number): number[] {
  return Array.from({ length: frames }, (_, f) => {
    const t = f / FPS;
    if (t < 0.3 || t % 4 > 3.4) return 0;
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 4.5 * t));
    const stressed = Math.floor(4.5 * t) % 3 === 0;
    return (0.02 + (stressed ? 0.3 : 0.2) * syllable) ** 2;
  });
}

const mouthOf = (frames: number) => encodeMouthLevels(mouthLevels({ energies: speechEnergies(frames), blockMs: 1000 / FPS }, frames));

/** Caption words at 150 words a minute from 0.3 s to the end. */
function captionWords(durationMs: number): RenderCaptionWord[] {
  const out: RenderCaptionWord[] = [];
  for (let i = 0, t = 300; t + 380 <= durationMs - 100; i++, t += 400) out.push({ text: NARRATION[i % NARRATION.length]!, startMs: t, endMs: t + 380 });
  return out;
}

/** Scene spans of about SHOT_MS each that tile the clock. */
function sceneSpans(durationMs: number): { startMs: number; endMs: number }[] {
  const n = Math.max(1, Math.round(durationMs / SHOT_MS));
  return Array.from({ length: n }, (_, i) => ({ startMs: Math.round((i * durationMs) / n), endMs: Math.round(((i + 1) * durationMs) / n) }));
}

/** One stage scene of `ms`, scene `i` of the story: times as shares of its length, so any length from 2 s is valid. */
function stageParams(i: number, ms: number): RenderStageParams {
  const at = (share: number) => Math.round(share * ms);
  const set = ['set-a.png', 'set-b.png', 'set-c.png'][i % 3]!;
  const actor = (n: number, x: number, from: 'left' | 'right' | 'none', o: { flip?: boolean; label?: string } = {}) => ({
    id: `fig${n}`,
    poses: [
      { atMs: 0, sprite: `fig-${n}-a.png` },
      { atMs: at(0.35 + 0.1 * n), sprite: `fig-${n}-b.png` },
    ],
    x,
    y: 0.93,
    height: 0.5 + 0.04 * n,
    enter: { atMs: at(0.04 * (n - 1)), from },
    hops: [at(0.6 + 0.05 * n)],
    talk: [
      [at(0.1), at(0.3)],
      [at(0.5), at(0.85)],
    ] as [number, number][],
    zIndex: n,
    ...(o.flip ? { flip: true } : {}),
    ...(o.label ? { label: o.label } : {}),
  });
  return {
    set: {
      background: set,
      colour: '#f2d9a6',
      pattern: 'none',
      // The tavern's warm light on the cast (the job measures it from the picture).
      ambient: { r: 1, g: 0.9, b: 0.78 },
      ...(i % 4 === 3 ? { tint: { colour: '#3d4f9e', opacity: 0.45, keepPops: true } } : {}),
    },
    actors: [actor(1, 0.34, 'left', { label: 'A merchant' }), actor(2, 0.58, 'right', { flip: true }), actor(3, 0.8, 'none')],
    props: [
      { id: 'coin', sprite: 'coin.png', height: 0.08, keys: [{ atMs: at(0.15), x: 0.95, y: 0.2, rotation: 0 }, { atMs: at(0.45), x: 0.5, y: 0.78, rotation: 540 }], arc: 220, landing: 'bounce', zIndex: 5, placement: 'moves' },
      { id: 'bag', sprite: 'bag.png', height: 0.12, keys: [{ atMs: 0, x: 0.68, y: 0.86 }], arc: 0, zIndex: 0, placement: 'rests' },
    ],
    pops: [
      { atMs: at(0.25), untilMs: at(0.6), x: 0.62, y: 0.25, text: '?!', size: 140, colour: '#ffd447', rotation: -8 },
      { atMs: at(0.65), x: 0.45, y: 0.18, text: 'SAY WHAT?', size: 96, colour: '#ffffff', rotation: 4 },
    ],
    shapes: [{ id: 'thought', kind: 'bubble', x: 0.82, y: 0.3, w: 0.18, h: 0.2, tail: { x: 0.76, y: 0.48 }, atMs: at(0.3), untilMs: at(0.75), rotationKeys: [], zIndex: 6 }],
    camera: {
      keys: [
        { atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' },
        { atMs: at(0.5), zoom: 1.2, x: 0.05, y: -0.03, ease: 'smooth' },
        { atMs: at(0.85), zoom: 1.35, x: -0.06, y: 0.04, ease: 'snap' },
      ],
    },
    effects: i % 3 === 1 ? [{ kind: 'candle', intensity: 0.6, position: { x: 0.5, y: 0.55 }, variant: 'cartoon' }] : [],
    label: 'Illustration',
    labelStyle: 'tag',
  };
}

const BEATS: [PresenterExpression, PresenterPose][] = [
  ['default', 'front'],
  ['excited', 'presenting'],
  ['thinking', 'reading_question'],
  ['investigating', 'investigating'],
  ['shocked', 'shocked'],
  ['skeptical', 'shrug_laugh'],
];
const beatsEvery = (durationMs: number, everyMs: number) => Array.from({ length: Math.max(1, Math.ceil(durationMs / everyMs)) }, (_, i) => ({ fromMs: i * everyMs, expression: BEATS[i % BEATS.length]![0], pose: BEATS[i % BEATS.length]![1] }));

/** The narrator over the story: on for two shots in three (windows switch at the cuts, sliding in and out), his halo in every other window, a beat every 3 s, his mouth from the narration. */
function narratorOf(spans: readonly { startMs: number; endMs: number }[], durationMs: number): RenderNarrator {
  const windows: RenderNarrator['windows'] = [];
  spans.forEach((s, i) => {
    if (i % 3 === 2 && spans.length > 1) return;
    const last = windows.at(-1);
    if (last && last.toMs === s.startMs) last.toMs = s.endMs;
    else windows.push({ fromMs: s.startMs, toMs: s.endMs, halo: windows.length % 2 === 1, enter: 'slide', exit: 'slide' });
  });
  for (const w of windows) {
    if (w.fromMs === 0) w.enter = 'cut';
    if (w.toMs === durationMs) w.exit = 'cut';
  }
  return { files: presenterMascotFilesIn('mascot'), height: NARRATOR_HEIGHT, windows, track: beatsEvery(durationMs, 3000), mouth: { levels: mouthOf(Math.round((durationMs * FPS) / 1000)) } };
}

/** N seconds of a Say What? story (the member variant: a fade in from black and out to it). */
export function stageSpec(seconds: number, width: number, height: number, look: { style: RenderStylePack; captions: 'subtitle' | 'shorts' | 'bold'; captionLook?: CaptionLook }): RenderSpec {
  const durationMs = Math.round(seconds * 1000);
  const spans = sceneSpans(durationMs);
  const scenes = spans.map(
    (s, i): RenderScene => ({
      id: `SH${String(i + 1).padStart(3, '0')}`,
      shotKey: `SH${String(i + 1).padStart(3, '0')}`,
      startMs: s.startMs,
      endMs: s.endMs,
      transitionIn: i === 0 ? 'fade' : 'cut',
      transitionOut: i === spans.length - 1 ? 'fade' : 'cut',
      template: 'stage',
      params: stageParams(i, s.endMs - s.startMs),
    }),
  );
  return RenderSpec.parse({
    version: RENDER_SPEC_VERSION,
    fps: FPS,
    width,
    height,
    durationMs,
    transitionMs: TRANSITION_MS,
    style: look.style,
    scenes,
    captions: { style: look.captions, words: captionWords(durationMs), ...(look.captionLook && width > height ? { look: look.captionLook } : {}) },
    narrator: narratorOf(spans, durationMs),
  });
}

/** N seconds of a connective segment: the presenter talking on a painted backdrop, a beat every 2.5 s, a lower third, the segment's fade in and dip out. */
export function presenterSpec(seconds: number, width: number, height: number, style: RenderStylePack): RenderSpec {
  const durationMs = Math.round(seconds * 1000);
  const frames = Math.round((durationMs * FPS) / 1000);
  const from = Math.round(durationMs * 0.15);
  return RenderSpec.parse({
    version: RENDER_SPEC_VERSION,
    fps: FPS,
    width,
    height,
    durationMs,
    transitionMs: TRANSITION_MS,
    style,
    boundary: CONNECTIVE_BOUNDARY,
    scenes: [
      {
        id: 'INTRO',
        shotKey: null,
        startMs: 0,
        endMs: durationMs,
        transitionIn: 'cut',
        transitionOut: 'cut',
        template: 'presenter',
        params: {
          backdrop: { image: 'set-a.png', darken: 0, blurPx: 0 },
          placement: 'left',
          scale: 1,
          mascot: presenterMascotFilesIn('mascot'),
          track: beatsEvery(durationMs, 2500),
          mouth: { fps: FPS, levels: mouthOf(frames) },
          lowerThird: { kicker: 'STORY 1 OF 3', title: 'The Tulip Crash', fromMs: from, toMs: Math.round(Math.min(durationMs * 0.85, from + 4500)) },
        },
      },
    ],
  });
}

/** Say What?'s render look as its guide gives it (its render style, its caption preset, its caption look: SW-041). */
export function sayWhatLook(): { style: RenderStylePack; captions: 'subtitle' | 'shorts' | 'bold'; captionLook?: CaptionLook } {
  const look = renderLookOf(ChannelStyleGuideContent.parse(sayWhatGuide()));
  return { style: look.style, captions: look.captions ?? 'bold', ...(look.captionLook ? { captionLook: look.captionLook } : {}) };
}

// ── The run ──────────────────────────────────────────────────────────────────

const secs = (ms: number) => round(ms / 1000, 2);

function runFfmpeg(args: readonly string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe'], ...(signal ? { signal } : {}) });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-3).join(' ')}`))));
  });
}

/** A narration-like WAV of `seconds`: a voiced tone at syllable rate with a breath every four seconds. */
const narrationArgs = (seconds: number, out: string) => [
  '-v', 'error', '-y',
  '-f', 'lavfi', '-i', `aevalsrc='0.25*sin(2*PI*180*t)*(0.55+0.45*sin(2*PI*4.5*t))*lt(mod(t,4),3.4)':s=48000:c=stereo:d=${seconds.toFixed(3)}`,
  '-c:a', 'pcm_s16le', out,
];

const timed = async <T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> => {
  const t0 = performance.now();
  const value = await fn();
  return { value, ms: performance.now() - t0 };
};

/** Runs the probe (see the file's comment). Throws when a part fails; its temp dir is removed either way (unless keepFiles). */
export async function runRenderProbe(opts: RenderProbeOptions): Promise<RenderProbeResult> {
  const { seconds, signal } = opts;
  if (!(seconds >= 2 && seconds <= 600)) throw new RangeError(`The probe renders 2 to 600 seconds a part, not ${seconds}`);
  const say = (line: string) => opts.onProgress?.(line);
  const { width, height } = RENDER_LIMITS.landscape;
  const machine = await probeMachine();
  const notes: string[] = [];
  const dir = await mkdtemp(join(opts.tmpRoot ?? tmpdir(), 'render-probe-'));
  try {
    say('preparing the synthetic pictures');
    const pub = join(dir, 'public');
    const prepared = await timed(() => preparePublicDir(pub, probeSources(), width, height));
    signal?.throwIfAborted();
    const look = sayWhatLook();
    const specs = { stage: stageSpec(seconds, width, height, look), presenter: presenterSpec(seconds, width, height, look.style) };

    let bundle = { seconds: 0, reused: true };
    const render = async (name: 'stage' | 'presenter', concurrency: number | undefined, source: string, what: string): Promise<ProbePart> => {
      const spec = specs[name];
      const tabs = concurrency ?? machine.cpuCount;
      const out = join(dir, `${name}.silent.mp4`);
      let shown = -1;
      const onProgress = (p: RenderVideoProgress) => {
        const pct = Math.floor(p.progress * 10) * 10;
        if (pct !== shown) say(`${name}: ${pct}% (${p.renderedFrames}/${p.totalFrames} frames)`);
        shown = pct;
      };
      say(`${name}: rendering ${seconds} s at ${width}×${height}, ${tabs} tab(s)`);
      const memory = memorySampler();
      const t0 = performance.now();
      let r: Awaited<ReturnType<typeof renderVideo>>;
      let peak: number | null;
      try {
        r = await renderVideo(spec, { outFile: out, publicDir: pub, concurrency: tabs, onProgress, ...(opts.browserExecutable ? { browserExecutable: opts.browserExecutable } : {}), ...(signal ? { signal } : {}) });
      } finally {
        peak = await memory.stop();
      }
      if (r.bundleMs > 0) bundle = { seconds: secs(r.bundleMs), reused: false };
      const wallMs = performance.now() - t0 - r.bundleMs;
      const videoSeconds = spec.durationMs / 1000;
      return {
        name,
        what,
        videoSeconds,
        frames: r.frames,
        wallSeconds: secs(wallMs),
        framesPerSecond: round(r.frames / (wallMs / 1000), 2),
        secondsPerVideoMinute: round(wallMs / 1000 / (videoSeconds / 60), 1),
        peakRssMb: peak,
        cpuCount: machine.cpuCount,
        concurrency: tabs,
        concurrencySource: source,
      };
    };

    const stage = await render(
      'stage',
      opts.stageConcurrency,
      opts.stageConcurrency ? 'ANIMATION_RENDER_CONCURRENCY' : 'the CPU count (ANIMATION_RENDER_CONCURRENCY is unset)',
      `${specs.stage.scenes.length} Say What? stage scene(s): the cartoon look's set picture, 3 cut-out figures with 2 poses each, a thrown and a resting prop, pops, a bubble, a camera move, the label's tag, captions, the narrator in ${specs.stage.narrator!.windows.length} window(s) with his mouth`,
    );
    signal?.throwIfAborted();
    const presenter = await render(
      'presenter',
      opts.presenterConcurrency,
      opts.presenterConcurrency ? 'given' : 'the CPU count (the frame render is given no concurrency setting)',
      'a connective segment: the full-frame presenter talking on a painted backdrop, with face and pose beats, his mouth, a lower third, the fade in and dip out',
    );
    signal?.throwIfAborted();

    // The segments as they reach the assembler: each render with its mix (a synthetic narration to −14 LUFS) muxed in.
    say('ffmpeg: the mix and mux of each segment');
    const segments = [
      { name: 'stage', silent: join(dir, 'stage.silent.mp4') },
      { name: 'presenter', silent: join(dir, 'presenter.silent.mp4') },
    ].map((s) => ({ ...s, wav: join(dir, `${s.name}.narration.wav`), mix: join(dir, `${s.name}.mix.m4a`), mp4: join(dir, `${s.name}.mp4`) }));
    for (const s of segments) await runFfmpeg(narrationArgs(seconds, s.wav), signal);
    const memory = memorySampler();
    let peak: number | null = null;
    const steps: Record<string, number> = {};
    let normalised: NormalisedSegment[] = [];
    const work = join(dir, 'assembly');
    let mixMuxMs = 0;
    let detectMs = 0;
    let fileScanMs: number | null = null;
    let assemblyMs = 0;
    try {
      mixMuxMs = (
        await timed(async () => {
          for (const s of segments) {
            await mixAudio({ narration: s.wav, out: s.mix, durationMs: Math.round(seconds * 1000), ...(signal ? { signal } : {}) });
            await muxVideo(s.silent, s.mix, s.mp4, signal);
          }
        })
      ).ms;
      say('ffmpeg: assembly (normalise, join, master loudness, mux)');
      const step = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
        const t = await timed(fn);
        steps[name] = secs(t.ms);
        assemblyMs += t.ms;
        return t.value;
      };
      const target = TARGET_STREAM.video;
      normalised = await step('normalise', async () => {
        const out: NormalisedSegment[] = [];
        for (const [i, s] of segments.entries()) out.push(await normaliseSegment(s.mp4, join(work, 'norm'), { name: `${String(i).padStart(2, '0')}-${s.name}`, target, ...(signal ? { signal } : {}) }));
        return out;
      });
      await step('join', async () => {
        await concatFiles(normalised.map((n) => ({ path: n.ts, durationSec: n.frames / target.fps })), join(work, 'video.txt'), join(work, 'video.ts'), signal);
        await concatFiles(normalised.map((n) => ({ path: n.wav })), join(work, 'audio.txt'), join(work, 'audio.wav'), signal);
      });
      const mastered = await step('masterLoudness', () => masterLoudness(join(work, 'audio.wav'), join(work, 'master.m4a'), signal ? { signal } : {}));
      const masterMs = normalised.reduce((n, s) => n + s.durationMs, 0);
      await step('mux', async () => {
        await muxMaster(join(work, 'video.ts'), join(work, 'master.m4a'), join(work, 'master.mp4'), signal);
        const probe = await probeVideo(join(work, 'master.mp4'), { width: target.width, height: target.height, durationMs: Math.round(masterMs) }, signal);
        if (!probe.check?.ok) notes.push(`The probe's master is not what its segments make: ${probe.check?.problems.join('; ') ?? 'not checked'}`);
      });
      if (!mastered.ok) notes.push(`The probe's master loudness pass missed its targets (${mastered.problems.join('; ')}); its time still counts`);
      say("ffmpeg: QA's detectors over the master");
      detectMs = (await timed(() => detectMaster(join(work, 'master.mp4'), Math.round(masterMs), signal))).ms;
      // The scan every story render makes of its finished file (FILECHECK-1, KI-897): timed here, where it spends
      // nothing, so its cost on this machine is known before a render pays it. It never fails a render, so it never
      // fails the probe.
      say("ffmpeg: a story's file scan over the master");
      try {
        fileScanMs = Math.round((await timed(() => scanFile(join(work, 'master.mp4'), Math.round(masterMs), signal))).ms);
      } catch (e) {
        if (signal?.aborted) throw e;
        notes.push(`The file scan did not run over the probe's master: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      peak = await memory.stop();
    }
    const masterSeconds = 2 * seconds;
    const ffmpeg: ProbePart = {
      name: 'ffmpeg',
      what: "assembly's pass over the two segments: normalise each to the target stream, join the pictures and the sounds, one loudness pass over the joined sound, the mux and its probe",
      videoSeconds: masterSeconds,
      frames: normalised.reduce((n, s) => n + s.frames, 0),
      wallSeconds: secs(assemblyMs),
      framesPerSecond: round(normalised.reduce((n, s) => n + s.frames, 0) / (assemblyMs / 1000), 2),
      secondsPerVideoMinute: round(assemblyMs / 1000 / (masterSeconds / 60), 1),
      peakRssMb: peak,
      cpuCount: machine.cpuCount,
      concurrency: null,
      concurrencySource: 'ffmpeg, one process at a time (its own threads)',
      steps,
      segments: normalised.map((n, i) => ({ name: segments[i]!.name, video: n.video, reasons: n.reasons })),
    };
    for (const s of ffmpeg.segments!) if (s.video === 'reencode') notes.push(`The ${s.name} render was re-encoded to reach the target stream (${s.reasons.join(', ')}): a real segment like it is re-encoded at assembly too`);
    const extras: ProbeExtra[] = [
      { name: 'mix and mux', what: "each segment's mix (a synthetic narration, no music, to −14 LUFS) and its mux with the render", videoSeconds: masterSeconds, wallSeconds: secs(mixMuxMs), secondsPerVideoMinute: round(mixMuxMs / 1000 / (masterSeconds / 60), 1) },
      { name: 'QA detectors', what: "EPISODE_QA's black, freeze, silence and loudness detectors over the master", videoSeconds: masterSeconds, wallSeconds: secs(detectMs), secondsPerVideoMinute: round(detectMs / 1000 / (masterSeconds / 60), 1) },
    ];
    const rates: ProbeRates = {
      stage: stage.secondsPerVideoMinute,
      presenter: presenter.secondsPerVideoMinute,
      mixMux: extras[0]!.secondsPerVideoMinute,
      assembly: ffmpeg.secondsPerVideoMinute,
      detectors: extras[1]!.secondsPerVideoMinute,
      bundleSeconds: bundle.seconds,
    };
    if (bundle.reused) notes.push("The renderer's bundle was already built in this process (an earlier render or probe): it is not in the estimate");
    if (machine.cpuQuota !== null && machine.cpuQuota < machine.cpuCount) {
      notes.push(`The container's CPU quota (${machine.cpuQuota} CPUs) is below the CPU count the renderer sees (${machine.cpuCount}): its tabs share fewer CPUs than it counts`);
    }
    say('done');
    return {
      seconds,
      settings: { width, height, fps: FPS },
      machine,
      bundle,
      prepareSeconds: secs(prepared.ms),
      parts: [stage, presenter, ffmpeg],
      extras,
      fileScanMs,
      extrapolation: extrapolate(rates, pilotPlan(sayWhatAnthology())),
      notes,
      ...(opts.keepFiles ? { dir } : {}),
    };
  } finally {
    if (!opts.keepFiles) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
