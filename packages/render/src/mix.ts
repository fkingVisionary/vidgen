import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  BlockMeter,
  type CueGains,
  type CueRatios,
  correctGains,
  cueGains,
  cueRatios,
  gapsFromWords,
  type LevelFigures,
  MUSIC_LEVEL_RULE,
  musicRoleTargets,
  type MusicRole,
  parseSilences,
  prefixSums,
  ratiosPass,
  SAMPLE_RATE,
  type Span,
  speechFromGaps,
  voiceLevelLufs,
} from './loudness.ts';
import { levelEffects, type EffectCue, type EffectLevelReport, type EffectLevelRule, type PlannedEffect } from './effects.ts';

/**
 * Audio mix, mux and the post-render check, on ffmpeg/ffprobe (spawned with
 * argument arrays, never a shell). Binaries: env FFMPEG_PATH / FFPROBE_PATH,
 * else `ffmpeg` / `ffprobe` on PATH.
 *
 * Mix: narration + music cues (each a window of a track placed on the
 * output timeline, looped as needed, faded in and out). Levels are enforced
 * by measurement (R4, loudness.ts): the speech gaps come from the word
 * timings (else silencedetect); each cue is measured against the voice at
 * 0 dB, given a speech gain and a (higher) gap gain that put it on its role's
 * target, re-measured, and lowered again if it still breaks the rule. The
 * music bus is then sidechain-ducked under the voice (only ever lower), and
 * the mix brought to loudness: measure (loudnorm), apply the linear gain to
 * the target through an oversampled limiter at the true-peak ceiling,
 * measure the result and correct the gain until it is within
 * LOUDNESS_TOLERANCE_LU. Output: 48 kHz stereo AAC 192k.
 *
 * Sound effects (effects.ts), when given: ambience beds and spot effects,
 * each set by measurement under the voice and the music the same way, on
 * their own bus, side-chain-ducked under the voice with the music's own
 * settings and mixed in. Without them the graph is exactly the one above.
 */

export const LOUDNESS_TOLERANCE_LU = 0.3;
const MAX_GAIN_PASSES = 4;
/** Headroom under the true-peak ceiling for AAC overshoot. */
const LIMITER_MARGIN_DB = 0.5;
/** Measure → correct rounds per cue after the first setting. */
const MAX_LEVEL_PASSES = 3;
/** A gap's music rises over this long after the gap starts and is back down this long plus GAP_LEAD before speech resumes. */
const GAP_RAMP_SEC = 0.4;
const GAP_LEAD_SEC = 0.1;
/** silencedetect level for "no narration" (TTS narration is clean). */
const SILENCE_NOISE_DB = -45;

export const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';
export const ffprobeBin = () => process.env.FFPROBE_PATH ?? 'ffprobe';

export interface MusicSegment {
  startMs: number;
  endMs: number;
}

/** The V1 single bed. Still accepted: each segment becomes a 'bed' cue (track time = timeline time, looped) with gainDb as its ceiling. */
export interface MusicBed {
  file: string;
  /** Gain on the bed before ducking, e.g. -14 — now a ceiling; the level rule may set it lower. */
  gainDb: number;
  /** Output-timeline windows where the bed plays (default: the whole timeline); the track loops as needed. */
  segments?: MusicSegment[];
}

/** A piece of a track placed on the output timeline. */
export interface MusicCue {
  /** Local audio file (any format ffmpeg reads). */
  file: string;
  /** Where it plays on the output timeline. */
  startMs: number;
  endMs: number;
  /** Where in the track playing starts (wraps: the track loops). */
  offsetMs: number;
  fadeInMs: number;
  fadeOutMs: number;
  /** bed: under narration, kept low; feature: music in its own right (cold open, title, a turn), up to the rule's limits. */
  role: MusicRole;
  /** Never louder than this gain (dB), whatever the rule would allow. Default MUSIC_GAIN_LIMITS.max. */
  maxGainDb?: number;
  /** Echoed in the report. */
  id?: string;
}

/**
 * A channel's music levels (MUSIC-2): its guide's two figures, and whether they are what is heard. Absent: the
 * mixer's own rule (MUSIC_LEVEL_RULE), set before the duck, as before.
 */
export interface MusicLevels {
  /** dB below the voice under speech: the rule every cue and the bus keep (MUSIC_LEVEL_RULE's is 20). */
  speechDb: number;
  /** dB below the voice's level in the gaps (MUSIC_LEVEL_RULE's is 8). */
  gapDb: number;
  /**
   * As heard: the music plays without the voice's duck, its envelope alone lowering it under the words, so what is
   * set and checked is what is heard. Off: the figures are set before the duck, which takes the music down further
   * wherever he talks (a narrator's speech: about 10 dB more).
   */
  heard: boolean;
}

/** A cue with its levels and the gaps its envelope rises in (what the filter graph needs). */
export interface PlannedCue extends MusicCue, CueGains {
  /** Speech gaps on the output timeline that overlap the cue. */
  gaps: Span[];
}

export interface MusicCueReport {
  index: number;
  id: string | null;
  file: string;
  role: MusicRole;
  startMs: number;
  endMs: number;
  speechGainDb: number;
  gapGainDb: number;
  /** Measured on the final cue stem before the sidechain duck (which only lowers music): dB below the voice under speech / in gaps; null where the cue plays in neither. */
  speechRatioDb: number | null;
  gapRatioDb: number | null;
  ok: boolean;
  /** Measure-and-set rounds taken. */
  passes: number;
}

export interface MusicLevelReport {
  rule: { speechDb: number; gapDb: number; gapMinMs: number; windowMs: number };
  /** Where the speech gaps came from. */
  speechSource: 'words' | 'silencedetect';
  /** The voice's loudness over all speech (the gap reference); null if the narration is silent. */
  voiceLufs: number | null;
  gaps: Span[];
  cues: MusicCueReport[];
  /** All cues together (the music bus before the duck), over the whole timeline. */
  bus: CueRatios & { ok: boolean };
  /** Every cue and the bus keep the rule. */
  ok: boolean;
  /** As heard (MUSIC-2): the music played without the voice's duck, so its figures are what is heard. */
  heard?: true;
}

/** The sound effects of a mix and the figures they keep (a channel's `sfx` setting). */
export interface MixEffects {
  cues: readonly EffectCue[];
  rule: EffectLevelRule;
  /**
   * As heard (SOUND-3): spot effects play without the voice's duck, the beds keep it, and every figure is measured
   * after it (effects.ts `heard`). Absent: every effect ducked and measured before the duck (as before).
   */
  heard?: boolean;
}

export interface MixAudioOptions {
  narration: string;
  /** V1 single bed (see MusicBed); combined with `cues` when both are given. */
  music?: MusicBed;
  cues?: readonly MusicCue[];
  /** Narration word timings on the output timeline (the speech gaps); without them silencedetect finds the gaps. */
  words?: readonly Span[];
  out: string;
  targetLufs?: number;
  truePeak?: number;
  /** Length of the mix (default: the narration's); the narration is padded with silence or cut to it. */
  durationMs?: number;
  /** Sound effects (absent: the mix is exactly as without them). */
  effects?: MixEffects;
  /** The channel's music levels (MUSIC-2; absent: MUSIC_LEVEL_RULE, set before the duck, as before). */
  musicLevels?: MusicLevels;
  signal?: AbortSignal;
}

export interface Loudness {
  integratedLufs: number;
  truePeakDb: number;
  lra: number;
  thresholdLufs: number;
}

export interface MixAudioResult {
  out: string;
  durationSec: number;
  /** Measured on the encoded output. */
  loudness: Loudness;
  gainDb: number;
  passes: number;
  /** Null without music. */
  music: MusicLevelReport | null;
  /** Present only when effects were asked for: their levels (null when there were none to place). */
  effects?: EffectLevelReport | null;
}

// ── Process helper ───────────────────────────────────────────────────────────

/** Runs a binary with an argument array (never a shell); resolves with its output, rejects with the last lines of stderr. */
export const run = (bin: string, args: readonly string[], signal?: AbortSignal) =>
  new Promise<{ stdout: string; stderr: string }>((res, rej) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => {
      if (code === 0) res({ stdout, stderr });
      else rej(new Error(`${bin} exited with ${code}: ${stderr.trim().split('\n').slice(-6).join('\n')}`));
    });
  });

/** Run ffmpeg writing f32le stereo 48 kHz to stdout and meter it into K-weighted 100 ms block energies. */
const meter = (args: readonly string[], signal?: AbortSignal) =>
  new Promise<Float64Array>((res, rej) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'pipe', 'pipe'], signal });
    const m = new BlockMeter();
    let rest = Buffer.alloc(0);
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      const buf = rest.length ? Buffer.concat([rest, d]) : d;
      const whole = buf.length - (buf.length % 8);
      const aligned = Buffer.from(buf.subarray(0, whole));
      m.push(new Float32Array(aligned.buffer, aligned.byteOffset, whole / 4));
      rest = Buffer.from(buf.subarray(whole));
    });
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => {
      if (code === 0) res(m.energies());
      else rej(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-6).join('\n')}`));
    });
  });

// ── Argument construction (pure) ─────────────────────────────────────────────

const sec = (ms: number) => +(ms / 1000).toFixed(3);
const num = (n: number) => String(+n.toFixed(4));
const STEREO = `aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`;

/** A cue's length in seconds. */
const cueLen = (c: Pick<MusicCue, 'startMs' | 'endMs'>) => sec(c.endMs - c.startMs);

/**
 * A cue's gain over its own time t (s from the cue start), linear: fades in
 * and out, the speech gain, rising to the gap gain inside each gap (up over
 * GAP_RAMP_SEC after it starts, back down GAP_LEAD_SEC before it ends).
 */
export const cueEnvelope = (c: Pick<PlannedCue, 'startMs' | 'endMs' | 'fadeInMs' | 'fadeOutMs' | 'speechGainDb' | 'gapGainDb' | 'gaps'>) => {
  const len = cueLen(c);
  const fades = [
    ...(c.fadeInMs > 0 ? [`clip(t/${num(sec(c.fadeInMs))},0,1)`] : []),
    ...(c.fadeOutMs > 0 ? [`clip((${num(len)}-t)/${num(sec(c.fadeOutMs))},0,1)`] : []),
  ];
  const gs = 10 ** (c.speechGainDb / 20);
  const gg = 10 ** (c.gapGainDb / 20);
  const rises = c.gaps
    .map((g) => {
      const a = sec(g.startMs - c.startMs);
      const b = sec(g.endMs - c.startMs) - GAP_LEAD_SEC;
      return b - a > 2 * GAP_RAMP_SEC ? `clip((t-${num(a)})/${GAP_RAMP_SEC},0,1)*clip((${num(b)}-t)/${GAP_RAMP_SEC},0,1)` : null;
    })
    .filter((x): x is string => x !== null);
  const level = rises.length && Math.abs(gg - gs) > 1e-9 ? `(${num6(gs)}+${num6(gg - gs)}*(${rises.join('+')}))` : num6(gs);
  return [...fades, level].join('*');
};

const num6 = (n: number) => String(+n.toPrecision(6));

/**
 * One cue's chain from its input to a stem placed on the timeline: from the
 * track offset (looped input), cut to the cue, enveloped, delayed to its
 * start (relative to `originMs`) and padded to `padSec`.
 */
export const cueChain = (input: number, c: Pick<PlannedCue, 'startMs' | 'endMs' | 'fadeInMs' | 'fadeOutMs' | 'speechGainDb' | 'gapGainDb' | 'gaps'>, offsetSec: number, originMs: number, padSec: number, label: string) => {
  const delay = Math.max(0, c.startMs - originMs);
  return (
    `[${input}:a]${STEREO},atrim=start=${num(offsetSec)}:duration=${num(cueLen(c))},asetpts=N/SR/TB,` +
    `volume='${cueEnvelope(c)}':eval=frame` +
    (delay > 0 ? `,adelay=delays=${delay}:all=1` : '') +
    `,apad=whole_dur=${num(padSec)}[${label}]`
  );
};

const voiceChain = (d: string) => `[0:a]${STEREO},apad,atrim=0:${d},asetpts=N/SR/TB`;

/** The duck under the voice: the music bus's, and the effects bus's (the same, so it lowers both alike). */
const DUCK = 'sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400';

/** The effects' chains (inputs from `first`), summed into [label]: a bed from its loop, a spot effect once. */
const effectBus = (effects: readonly PlannedEffect[], first: number, durationSec: number, label: string) => {
  const chains = effects.map((e, j) => cueChain(first + j, e, 0, 0, durationSec, `e${j}`));
  if (effects.length === 1) return { parts: chains, label: 'e0' };
  return { parts: [...chains, `${effects.map((_, j) => `[e${j}]`).join('')}amix=inputs=${effects.length}:normalize=0:duration=longest[${label}]`], label };
};

/** Some effects' chains (by their index among all the effects, inputs from `first`), summed into [label] (null: none). */
const someBus = (effects: readonly PlannedEffect[], keep: (e: PlannedEffect) => boolean, first: number, durationSec: number, label: string) => {
  const own = effects.map((e, j) => ({ e, j })).filter(({ e }) => keep(e));
  if (!own.length) return null;
  const chains = own.map(({ e, j }) => cueChain(first + j, e, 0, 0, durationSec, `e${j}`));
  if (own.length === 1) return { parts: chains, label: `e${own[0]!.j}` };
  return { parts: [...chains, `${own.map(({ j }) => `[e${j}]`).join('')}amix=inputs=${own.length}:normalize=0:duration=longest[${label}]`], label };
};

/**
 * The graph when some effects play without the duck (SOUND-3, as heard): the beds on the ducked bus [x] as before,
 * the spot effects on their own bus [y] mixed in as they are.
 */
const heardGraph = (durationSec: number, cues: readonly PlannedCue[], offsetsSec: readonly number[], effects: readonly PlannedEffect[], musicDucked: boolean) => {
  const d = num(durationSec);
  const first = cues.length + 1;
  const ducked = someBus(effects, (e) => !e.unducked, first, durationSec, 'x');
  const dry = someBus(effects, (e) => !!e.unducked, first, durationSec, 'y')!;
  const chains = cues.map((c, i) => cueChain(i + 1, c, offsetsSec[i] ?? sec(c.offsetMs), 0, durationSec, `c${i}`));
  const bus = cues.length > 1 ? [`${cues.map((_, i) => `[c${i}]`).join('')}amix=inputs=${cues.length}:normalize=0:duration=longest[m]`] : [];
  const busLabel = cues.length > 1 ? 'm' : 'c0';
  // As heard (MUSIC-2), the music bus is mixed in as it is: its envelope already lowers it under the words.
  const duckMusic = cues.length > 0 && musicDucked;
  const keys = [...(duckMusic ? ['sc'] : []), ...(ducked ? ['sx'] : [])];
  const mixed = ['v', ...(cues.length ? [duckMusic ? 'md' : busLabel] : []), ...(ducked ? ['xd'] : []), dry.label];
  return [
    keys.length ? `${voiceChain(d)},asplit=${keys.length + 1}[v]${keys.map((k) => `[${k}]`).join('')}` : `${voiceChain(d)}[v]`,
    ...chains,
    ...bus,
    ...(ducked ? ducked.parts : []),
    ...dry.parts,
    ...(duckMusic ? [`[${busLabel}][sc]${DUCK}[md]`] : []),
    ...(ducked ? [`[${ducked.label}][sx]${DUCK}[xd]`] : []),
    `${mixed.map((l) => `[${l}]`).join('')}amix=inputs=${mixed.length}:normalize=0:duration=first[mix]`,
  ].join(';');
};

/**
 * The filter graph up to [mix]: narration (input 0) fitted to the duration,
 * plus each cue (input i + 1, offsets in seconds already wrapped to the
 * track), summed, sidechain-ducked under the voice and mixed in; then the
 * sound effects (inputs after the cues), likewise on their own bus. Music as
 * heard (`musicDucked` false, MUSIC-2): its bus is mixed in without the duck.
 */
export const mixGraph = (durationSec: number, cues: readonly PlannedCue[] = [], offsetsSec: readonly number[] = [], effects: readonly PlannedEffect[] = [], musicDucked = true) => {
  const d = num(durationSec);
  if (!cues.length && !effects.length) return `${voiceChain(d)}[mix]`;
  if (effects.some((e) => e.unducked)) return heardGraph(durationSec, cues, offsetsSec, effects, musicDucked);
  if (!effects.length) {
    const chains = cues.map((c, i) => cueChain(i + 1, c, offsetsSec[i] ?? sec(c.offsetMs), 0, durationSec, `c${i}`));
    const bus = cues.length > 1 ? [`${cues.map((_, i) => `[c${i}]`).join('')}amix=inputs=${cues.length}:normalize=0:duration=longest[m]`] : [];
    const busLabel = cues.length > 1 ? 'm' : 'c0';
    return [
      musicDucked ? `${voiceChain(d)},asplit=2[v][sc]` : `${voiceChain(d)}[v]`,
      ...chains,
      ...bus,
      ...(musicDucked ? [`[${busLabel}][sc]${DUCK}[md]`] : []),
      `[v][${musicDucked ? 'md' : busLabel}]amix=inputs=2:normalize=0:duration=first[mix]`,
    ].join(';');
  }
  const fx = effectBus(effects, cues.length + 1, durationSec, 'x');
  if (!cues.length) return [`${voiceChain(d)},asplit=2[v][sx]`, ...fx.parts, `[${fx.label}][sx]${DUCK}[xd]`, `[v][xd]amix=inputs=2:normalize=0:duration=first[mix]`].join(';');
  const chains = cues.map((c, i) => cueChain(i + 1, c, offsetsSec[i] ?? sec(c.offsetMs), 0, durationSec, `c${i}`));
  const bus = cues.length > 1 ? [`${cues.map((_, i) => `[c${i}]`).join('')}amix=inputs=${cues.length}:normalize=0:duration=longest[m]`] : [];
  const busLabel = cues.length > 1 ? 'm' : 'c0';
  return [
    musicDucked ? `${voiceChain(d)},asplit=3[v][sc][sx]` : `${voiceChain(d)},asplit=2[v][sx]`,
    ...chains,
    ...bus,
    ...fx.parts,
    ...(musicDucked ? [`[${busLabel}][sc]${DUCK}[md]`] : []),
    `[${fx.label}][sx]${DUCK}[xd]`,
    `[v][${musicDucked ? 'md' : busLabel}][xd]amix=inputs=3:normalize=0:duration=first[mix]`,
  ].join(';');
};

/** An effect's input: a bed looped, a spot effect once. */
const effectInput = (e: Pick<EffectCue, 'file' | 'loop'>) => (e.loop ? ['-stream_loop', '-1', '-i', e.file] : ['-i', e.file]);

const inputs = (narration: string, cues: readonly Pick<MusicCue, 'file'>[], effects: readonly Pick<EffectCue, 'file' | 'loop'>[] = []) => [
  '-i',
  narration,
  ...cues.flatMap((c) => ['-stream_loop', '-1', '-i', c.file]),
  ...effects.flatMap(effectInput),
];

const loudnormJson = (targetLufs: number, truePeak: number) => `loudnorm=I=${num(targetLufs)}:TP=${num(truePeak)}:LRA=11:print_format=json`;

interface MixArgsBase {
  narration: string;
  cues?: readonly PlannedCue[];
  /** Per cue: the track offset in seconds, wrapped to the track's length. */
  offsetsSec?: readonly number[];
  effects?: readonly PlannedEffect[];
  durationSec: number;
  /** false: the music as heard, without the voice's duck (MUSIC-2). Default true. */
  musicDucked?: boolean;
}

/** Pass 1: measure the mix. */
export const measureMixArgs = (o: MixArgsBase & { targetLufs: number; truePeak: number }) => [
  '-hide_banner',
  '-nostats',
  ...inputs(o.narration, o.cues ?? [], o.effects),
  '-filter_complex',
  `${mixGraph(o.durationSec, o.cues, o.offsetsSec, o.effects, o.musicDucked ?? true)};[mix]${loudnormJson(o.targetLufs, o.truePeak)}[out]`,
  '-map',
  '[out]',
  '-f',
  'null',
  '-',
];

/** A linear gain through an oversampled (≈ true-peak) limiter at the ceiling less the AAC margin, back at 48 kHz. */
export const limiterChain = (gainDb: number, truePeak: number) => {
  const limit = num(Math.min(1, 10 ** ((truePeak - LIMITER_MARGIN_DB) / 20)));
  return `volume=${num(gainDb)}dB,aresample=192000,alimiter=limit=${limit}:attack=1:release=60:level=false:latency=true,aresample=${SAMPLE_RATE}`;
};

/** Pass 2: the mix at a linear gain through an oversampled (≈ true-peak) limiter, encoded. */
export const renderMixArgs = (o: MixArgsBase & { gainDb: number; truePeak: number; out: string }) => {
  const chain = limiterChain(o.gainDb, o.truePeak);
  return [
    '-hide_banner',
    '-v',
    'error',
    '-y',
    ...inputs(o.narration, o.cues ?? [], o.effects),
    '-filter_complex',
    `${mixGraph(o.durationSec, o.cues, o.offsetsSec, o.effects, o.musicDucked ?? true)};[mix]${chain}[out]`,
    '-map',
    '[out]',
    '-t',
    num(o.durationSec),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    String(SAMPLE_RATE),
    o.out,
  ];
};

const RAW_PCM = ['-f', 'f32le', '-acodec', 'pcm_f32le', '-ar', String(SAMPLE_RATE), '-ac', '2', '-'];

/** The narration fitted to the duration, as raw PCM for metering. */
export const voicePcmArgs = (narration: string, durationSec: number) => [
  '-hide_banner',
  '-v',
  'error',
  '-i',
  narration,
  '-filter_complex',
  `${voiceChain(num(durationSec))}[out]`,
  '-map',
  '[out]',
  ...RAW_PCM,
];

/**
 * The duck's work alone (SOUND-3, as heard): a steady tone (input 1) through the duck keyed by the narration, as raw
 * PCM; metered beside the tone undisturbed (`duckFactors`), it gives what the duck leaves of anything under it, block
 * by block (its gain depends on the voice alone).
 */
export const duckPcmArgs = (narration: string, durationSec: number, ducked: boolean) => [
  '-hide_banner',
  '-v',
  'error',
  '-i',
  narration,
  '-f',
  'lavfi',
  '-i',
  `sine=frequency=1000:sample_rate=${SAMPLE_RATE}:duration=${num(durationSec + 1)}`,
  '-filter_complex',
  ducked
    ? `${voiceChain(num(durationSec))}[sc];[1:a]${STEREO},atrim=0:${num(durationSec)},asetpts=N/SR/TB[t];[t][sc]${DUCK}[out]`
    : `[1:a]${STEREO},atrim=0:${num(durationSec)},asetpts=N/SR/TB[out]`,
  '-map',
  '[out]',
  ...RAW_PCM,
];

/** What the voice's duck leaves of anything under it, as a power factor per 100 ms block on the timeline (1: nothing taken off). */
export const duckFactors = async (narration: string, durationMs: number, signal?: AbortSignal): Promise<Float64Array> => {
  const blocks = Math.ceil(durationMs / MUSIC_LEVEL_RULE.blockMs);
  const [ducked, plain] = await Promise.all([meter(duckPcmArgs(narration, durationMs / 1000, true), signal), meter(duckPcmArgs(narration, durationMs / 1000, false), signal)]);
  const out = new Float64Array(blocks).fill(1);
  for (let i = 0; i < blocks; i++) {
    const a = ducked[i];
    const b = plain[i];
    if (a !== undefined && b !== undefined && b > 0) out[i] = Math.min(1, Math.max(0, a / b));
  }
  return out;
};

/** Silences (gaps) in the narration fitted to the duration. */
export const silenceArgs = (narration: string, durationSec: number, minMs: number = MUSIC_LEVEL_RULE.gapMinMs) => [
  '-hide_banner',
  '-nostats',
  '-i',
  narration,
  '-filter_complex',
  `${voiceChain(num(durationSec))},silencedetect=noise=${SILENCE_NOISE_DB}dB:d=${num(sec(minMs))}[out]`,
  '-map',
  '[out]',
  '-f',
  'null',
  '-',
];

/** One cue alone as raw PCM, from the 100 ms block its start falls in (so its blocks line up with the voice's). */
export const cuePcmArgs = (c: PlannedCue, offsetSec: number) => {
  const origin = Math.floor(c.startMs / MUSIC_LEVEL_RULE.blockMs) * MUSIC_LEVEL_RULE.blockMs;
  return [
    '-hide_banner',
    '-v',
    'error',
    '-stream_loop',
    '-1',
    '-i',
    c.file,
    '-filter_complex',
    cueChain(0, c, offsetSec, origin, sec(c.endMs - origin), 'out'),
    '-map',
    '[out]',
    ...RAW_PCM,
  ];
};

/** One effect alone as raw PCM, from the 100 ms block its start falls in (so its blocks line up with the voice's). */
export const effectPcmArgs = (e: PlannedEffect) => {
  const origin = Math.floor(e.startMs / MUSIC_LEVEL_RULE.blockMs) * MUSIC_LEVEL_RULE.blockMs;
  return ['-hide_banner', '-v', 'error', ...effectInput(e), '-filter_complex', cueChain(0, e, 0, origin, sec(e.endMs - origin), 'out'), '-map', '[out]', ...RAW_PCM];
};

/** The V1 bed as cues: one per segment, track time = timeline time (looped), V1's fades, gainDb as the ceiling. */
export const bedCues = (bed: MusicBed, durationMs: number): MusicCue[] =>
  (bed.segments?.length ? bed.segments : [{ startMs: 0, endMs: durationMs }]).map((seg) => {
    const len = seg.endMs - seg.startMs;
    return {
      file: bed.file,
      startMs: seg.startMs,
      endMs: seg.endMs,
      offsetMs: seg.startMs,
      fadeInMs: Math.round(Math.max(50, Math.min(1500, len / 4))),
      fadeOutMs: Math.round(Math.max(50, Math.min(2500, len / 4))),
      role: 'bed',
      maxGainDb: bed.gainDb,
    };
  });

/** Cue checks: inside the timeline, fades fit, offset not negative. */
export const cueProblems = (cues: readonly MusicCue[], durationMs: number): string[] =>
  cues.flatMap((c, i) => {
    const name = `Music cue ${c.id ?? i}`;
    const p: string[] = [];
    if (!(c.startMs >= 0 && c.endMs > c.startMs && c.endMs <= durationMs)) p.push(`${name} must lie inside 0..${durationMs} ms`);
    if (c.offsetMs < 0 || c.fadeInMs < 0 || c.fadeOutMs < 0) p.push(`${name} has a negative offset or fade`);
    if (c.fadeInMs + c.fadeOutMs > c.endMs - c.startMs) p.push(`${name}'s fades are longer than the cue`);
    return p;
  });

/** Gaps on the timeline that overlap a cue. */
export const gapsIn = (gaps: readonly Span[], c: Span) => gaps.filter((g) => g.endMs > c.startMs && g.startMs < c.endMs);

/** Measure a file's loudness. */
export const measureFileArgs = (file: string, targetLufs: number, truePeak: number) => ['-hide_banner', '-nostats', '-i', file, '-af', loudnormJson(targetLufs, truePeak), '-f', 'null', '-'];

/** Mux the silent render with the mix: streams copied, SAR stamped 1:1, moov atom first. */
export const muxArgs = (video: string, audio: string, out: string) => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-i',
  video,
  '-i',
  audio,
  '-map',
  '0:v:0',
  '-map',
  '1:a:0',
  '-c:v',
  'copy',
  '-bsf:v',
  'h264_metadata=sample_aspect_ratio=1/1',
  '-c:a',
  'copy',
  '-movflags',
  '+faststart',
  out,
];

export const probeArgs = (file: string) => [
  '-v',
  'error',
  '-show_entries',
  'stream=codec_type,codec_name,profile,width,height,sample_aspect_ratio,pix_fmt,r_frame_rate,sample_rate,channels,duration,start_time:format=duration,start_time',
  '-of',
  'json',
  file,
];

/** loudnorm's measurement JSON, the last {...} block of ffmpeg's log. */
export const parseLoudnorm = (stderr: string): Loudness => {
  const start = stderr.lastIndexOf('{');
  const end = stderr.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('ffmpeg printed no loudness measurement');
  const j = JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
  const n = (k: string) => {
    const v = Number(j[k]);
    if (!Number.isFinite(v)) throw new Error(`Loudness measurement "${k}" is ${j[k]} (silent input?)`);
    return v;
  };
  return { integratedLufs: n('input_i'), truePeakDb: n('input_tp'), lra: n('input_lra'), thresholdLufs: n('input_thresh') };
};

// ── Mix, mux, probe ──────────────────────────────────────────────────────────

const mediaDuration = async (file: string, signal?: AbortSignal) => {
  const { stdout } = await run(ffprobeBin(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], signal);
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`Cannot read the duration of ${file}`);
  return d;
};

/** A stem's block energies (metered from the block its start falls in) placed on the output timeline (zeros before and after it). */
const onTimeline = (e: Float64Array, startMs: number, durationMs: number) => {
  const blocks = Math.ceil(durationMs / MUSIC_LEVEL_RULE.blockMs);
  const lead = Math.floor(startMs / MUSIC_LEVEL_RULE.blockMs);
  const full = new Float64Array(blocks);
  full.set(e.subarray(0, Math.max(0, blocks - lead)), lead);
  return full;
};

/** A cue's block energies on the output timeline (zeros before and after it). */
const meterCue = async (c: PlannedCue, offsetSec: number, durationMs: number, signal?: AbortSignal) => onTimeline(await meter(cuePcmArgs(c, offsetSec), signal), c.startMs, durationMs);

/** The narration measured: its speech gaps, speech, block energies (prefix sums) and level. */
export interface VoiceAnalysis {
  gaps: Span[];
  speech: Span[];
  voice: Float64Array;
  voiceLufs: number | null;
  speechSource: 'words' | 'silencedetect';
}

const analyseVoice = async (o: { narration: string; durationMs: number; words?: readonly Span[] | undefined; signal?: AbortSignal | undefined }): Promise<VoiceAnalysis> => {
  const durationSec = o.durationMs / 1000;
  const gaps = o.words
    ? gapsFromWords(o.words, o.durationMs)
    : parseSilences((await run(ffmpegBin(), silenceArgs(o.narration, durationSec), o.signal)).stderr, o.durationMs).filter((g) => g.endMs - g.startMs > MUSIC_LEVEL_RULE.gapMinMs - 50);
  const speech = speechFromGaps(gaps, o.durationMs);
  const voice = prefixSums(await meter(voicePcmArgs(o.narration, durationSec), o.signal));
  return { gaps, speech, voice, voiceLufs: voiceLevelLufs(voice, speech), speechSource: o.words ? 'words' : 'silencedetect' };
};

/** The music bus's block energies: the cues' summed (different tracks are uncorrelated, so energies add). */
export const busEnergies = (cues: readonly Float64Array[], blocks: number) => {
  const bus = new Float64Array(blocks);
  for (const e of cues) for (let i = 0; i < blocks && i < e.length; i++) bus[i]! += e[i]!;
  return bus;
};

/** Cues that can add up with another inside one short-term window (they overlap or lie closer than windowMs). */
export const neighbourCues = (cues: readonly Span[], windowMs: number = MUSIC_LEVEL_RULE.windowMs) =>
  cues.map((c, i) => cues.some((o, j) => j !== i && o.startMs < c.endMs + windowMs && o.endMs > c.startMs - windowMs));

/**
 * Sets every cue's levels by measurement (see the file comment) and reports
 * the measured ratios. Exported for the render report and tests; mixAudio
 * runs it.
 */
export const planMusicLevels = async (o: {
  narration: string;
  cues: readonly MusicCue[];
  durationMs: number;
  words?: readonly Span[];
  /** The narration already measured (the mixer measures it once for the music and the effects). */
  voice?: VoiceAnalysis;
  /** The channel's music levels (absent: MUSIC_LEVEL_RULE). As heard, nothing ducks the music, so what is measured here is heard. */
  levels?: MusicLevels;
  signal?: AbortSignal;
}): Promise<{ planned: PlannedCue[]; offsetsSec: number[]; report: MusicLevelReport; energies: Float64Array }> => {
  const problems = cueProblems(o.cues, o.durationMs);
  if (problems.length) throw new Error(problems.join('; '));
  const rule: LevelFigures = o.levels ? { speechDb: o.levels.speechDb, gapDb: o.levels.gapDb } : MUSIC_LEVEL_RULE;
  const targets = musicRoleTargets(rule);
  const { gaps, speech, voice, voiceLufs } = o.voice ?? (await analyseVoice(o));
  const trackSec = new Map<string, number>();
  for (const c of o.cues) if (!trackSec.has(c.file)) trackSec.set(c.file, await mediaDuration(c.file, o.signal));
  const offsetsSec = o.cues.map((c) => +(sec(c.offsetMs) % trackSec.get(c.file)!).toFixed(3));

  const round = (n: number | null) => (n === null ? null : +n.toFixed(1));
  const blocks = Math.ceil(o.durationMs / MUSIC_LEVEL_RULE.blockMs);
  const planCue = async (cue: MusicCue, i: number) => {
    const base = { ...cue, gaps: gapsIn(gaps, cue) };
    const measure = async (g: CueGains) => {
      const energies = await meterCue({ ...base, ...g }, offsetsSec[i]!, o.durationMs, o.signal);
      return { energies, ratios: cueRatios(voice, prefixSums(energies), voiceLufs, speech, gaps, cue) };
    };
    // At 0 dB every ratio moves 1:1 with the gain, so one measurement sets both levels.
    let gains = cueGains((await measure({ speechGainDb: 0, gapGainDb: 0 })).ratios, cue.role, cue.maxGainDb, targets[cue.role]);
    let m = await measure(gains);
    let passes = 1;
    while (!ratiosPass(m.ratios, rule) && passes < MAX_LEVEL_PASSES) {
      gains = correctGains(gains, m.ratios, undefined, rule);
      m = await measure(gains);
      passes++;
    }
    return { base, gains, measure, ...m, passes };
  };
  // One cue at a time: each measurement is an ffmpeg decode.
  const states: Awaited<ReturnType<typeof planCue>>[] = [];
  for (const [i, cue] of o.cues.entries()) states.push(await planCue(cue, i));
  // The bus: cues that sound together (overlapping, or within one window) must keep the rule as a sum too.
  const near = neighbourCues(o.cues);
  const busRatios = () => cueRatios(voice, prefixSums(busEnergies(states.map((s) => s.energies), blocks)), voiceLufs, speech, gaps, { startMs: 0, endMs: o.durationMs });
  let bus = busRatios();
  for (let pass = 1; !ratiosPass(bus, rule) && pass < MAX_LEVEL_PASSES; pass++) {
    const lower = near.some(Boolean) ? near : o.cues.map(() => true);
    for (const [i, st] of states.entries()) {
      if (!lower[i]) continue;
      st.gains = correctGains(st.gains, bus, undefined, rule);
      Object.assign(st, await st.measure(st.gains));
      st.passes++;
    }
    bus = busRatios();
  }
  const planned: PlannedCue[] = states.map((st) => ({ ...st.base, ...st.gains }));
  const energies = busEnergies(states.map((s) => s.energies), blocks);
  const reports: MusicCueReport[] = states.map((st, i) => ({
    index: i,
    id: st.base.id ?? null,
    file: st.base.file,
    role: st.base.role,
    startMs: st.base.startMs,
    endMs: st.base.endMs,
    ...st.gains,
    speechRatioDb: round(st.ratios.speechRatioDb),
    gapRatioDb: round(st.ratios.gapRatioDb),
    ok: ratiosPass(st.ratios, rule),
    passes: st.passes,
  }));
  const { gapMinMs, windowMs } = MUSIC_LEVEL_RULE;
  return {
    planned,
    offsetsSec,
    report: {
      rule: { speechDb: rule.speechDb, gapDb: rule.gapDb, gapMinMs, windowMs },
      speechSource: o.words ? 'words' : 'silencedetect',
      voiceLufs: voiceLufs === null ? null : +voiceLufs.toFixed(2),
      gaps,
      cues: reports,
      bus: { speechRatioDb: round(bus.speechRatioDb), gapRatioDb: round(bus.gapRatioDb), ok: ratiosPass(bus, rule) },
      ok: reports.every((r) => r.ok) && ratiosPass(bus, rule),
      ...(o.levels?.heard ? { heard: true as const } : {}),
    },
    energies,
  };
};

/** Sets every sound effect's levels by measurement against the voice and the music (effects.ts). */
export const planEffectLevels = async (o: {
  narration: string;
  effects: MixEffects;
  durationMs: number;
  words?: readonly Span[];
  voice?: VoiceAnalysis;
  /** The music's planned cues and bus energies; `ducked` false: it plays without the voice's duck (MUSIC-2). */
  music?: { planned: readonly PlannedCue[]; energies: Float64Array; ducked?: boolean } | null;
  signal?: AbortSignal;
}): Promise<{ planned: PlannedEffect[]; report: EffectLevelReport }> => {
  const v = o.voice ?? (await analyseVoice(o));
  const heard = o.effects.heard ? { duck: await duckFactors(o.narration, o.durationMs, o.signal) } : null;
  return levelEffects({
    ...(heard ? { heard } : {}),
    cues: o.effects.cues,
    rule: o.effects.rule,
    durationMs: o.durationMs,
    voice: v.voice,
    voiceLufs: v.voiceLufs,
    speech: v.speech,
    gaps: v.gaps,
    ...(o.music?.planned.length ? { music: { energies: o.music.energies, cues: o.music.planned, ...(o.music.ducked === false ? { ducked: false } : {}) } } : {}),
    meter: async (e) => onTimeline(await meter(effectPcmArgs(e), o.signal), e.startMs, o.durationMs),
  });
};

export const mixAudio = async (opts: MixAudioOptions): Promise<MixAudioResult> => {
  const targetLufs = opts.targetLufs ?? -14;
  const truePeak = opts.truePeak ?? -1;
  const durationSec = opts.durationMs !== undefined ? opts.durationMs / 1000 : await mediaDuration(opts.narration, opts.signal);
  const durationMs = Math.round(durationSec * 1000);
  await mkdir(dirname(resolve(opts.out)), { recursive: true });
  const cues = [...(opts.music ? bedCues(opts.music, durationMs) : []), ...(opts.cues ?? [])];
  const fxCues = opts.effects?.cues ?? [];
  // With effects the narration is measured once for both; without, exactly as before.
  const voice = fxCues.length ? await analyseVoice({ narration: opts.narration, durationMs, words: opts.words, signal: opts.signal }) : undefined;
  // As heard (MUSIC-2), nothing ducks the music: its figures are set, checked and heard as they are.
  const musicDucked = !opts.musicLevels?.heard;
  const levels = cues.length ? await planMusicLevels({ narration: opts.narration, cues, durationMs, words: opts.words, ...(voice ? { voice } : {}), ...(opts.musicLevels ? { levels: opts.musicLevels } : {}), signal: opts.signal }) : null;
  const fx = fxCues.length && opts.effects ? await planEffectLevels({ narration: opts.narration, effects: opts.effects, durationMs, words: opts.words, voice, music: levels ? { ...levels, ducked: musicDucked } : null, signal: opts.signal }) : null;
  const base = { narration: opts.narration, cues: levels?.planned ?? [], offsetsSec: levels?.offsetsSec ?? [], ...(fx ? { effects: fx.planned } : {}), durationSec, musicDucked };
  const measured = parseLoudnorm((await run(ffmpegBin(), measureMixArgs({ ...base, targetLufs, truePeak }), opts.signal)).stderr);
  let gainDb = targetLufs - measured.integratedLufs;
  let loudness = measured;
  let passes = 0;
  while (passes < MAX_GAIN_PASSES) {
    passes++;
    await run(ffmpegBin(), renderMixArgs({ ...base, gainDb, truePeak, out: opts.out }), opts.signal);
    loudness = parseLoudnorm((await run(ffmpegBin(), measureFileArgs(opts.out, targetLufs, truePeak), opts.signal)).stderr);
    const miss = targetLufs - loudness.integratedLufs;
    if (Math.abs(miss) <= LOUDNESS_TOLERANCE_LU) break;
    gainDb += miss;
  }
  return { out: opts.out, durationSec, loudness, gainDb: +gainDb.toFixed(2), passes, music: levels?.report ?? null, ...(opts.effects ? { effects: fx?.report ?? null } : {}) };
};

export const muxVideo = async (video: string, audio: string, out: string, signal?: AbortSignal): Promise<void> => {
  await mkdir(dirname(resolve(out)), { recursive: true });
  await run(ffmpegBin(), muxArgs(video, audio, out), signal);
};

export interface VideoProbe {
  width: number;
  height: number;
  /** As ffprobe reports it, e.g. "1:1" ("" when absent). */
  sar: string;
  durationSec: number;
  videoCodec: string;
  pixFmt: string;
  fps: number;
  hasAudio: boolean;
  audioCodec: string | null;
  sampleRate: number | null;
  /** The video codec's profile as ffprobe names it, e.g. "High" (absent when ffprobe reports none). */
  videoProfile?: string;
  /** Audio channels (absent without audio or when ffprobe reports none). */
  audioChannels?: number;
  /** Each stream's own duration (absent when the container does not give one). */
  videoDurationSec?: number;
  audioDurationSec?: number;
  /** Where each stream, and the file, starts on the file's clock (absent when ffprobe gives none). */
  videoStartSec?: number;
  audioStartSec?: number;
  startSec?: number;
}

export interface VideoExpectation {
  width: number;
  height: number;
  durationMs: number;
  /** Default true. */
  audio?: boolean;
}

export interface VideoCheck {
  ok: boolean;
  problems: string[];
}

export const DURATION_TOLERANCE_SEC = 0.15;

interface FfprobeJson {
  streams?: {
    codec_type?: string;
    codec_name?: string;
    profile?: string;
    width?: number;
    height?: number;
    sample_aspect_ratio?: string;
    pix_fmt?: string;
    r_frame_rate?: string;
    sample_rate?: string;
    channels?: number;
    duration?: string;
    start_time?: string;
  }[];
  format?: { duration?: string; start_time?: string };
}

/** A stream duration or start as a number, or nothing when ffprobe gave none ("N/A"). */
const streamSec = (d: string | undefined) => (d !== undefined && Number.isFinite(Number(d)) ? Number(d) : undefined);

export const parseProbe = (json: string): VideoProbe => {
  const p = JSON.parse(json) as FfprobeJson;
  const v = p.streams?.find((s) => s.codec_type === 'video');
  const a = p.streams?.find((s) => s.codec_type === 'audio');
  if (!v) throw new Error('The file has no video stream');
  const [fn, fd] = (v.r_frame_rate ?? '0/1').split('/').map(Number);
  return {
    width: v.width ?? 0,
    height: v.height ?? 0,
    sar: v.sample_aspect_ratio ?? '',
    durationSec: Number(p.format?.duration ?? 0),
    videoCodec: v.codec_name ?? '',
    pixFmt: v.pix_fmt ?? '',
    fps: fd ? +((fn ?? 0) / fd).toFixed(3) : 0,
    hasAudio: a !== undefined,
    audioCodec: a?.codec_name ?? null,
    sampleRate: a?.sample_rate ? Number(a.sample_rate) : null,
    // Reported only when ffprobe gave them, so a probe without them reads exactly as before.
    ...(v.profile ? { videoProfile: v.profile } : {}),
    ...(a?.channels ? { audioChannels: a.channels } : {}),
    ...(streamSec(v.duration) !== undefined ? { videoDurationSec: streamSec(v.duration) } : {}),
    ...(a && streamSec(a.duration) !== undefined ? { audioDurationSec: streamSec(a.duration) } : {}),
    ...(streamSec(v.start_time) !== undefined ? { videoStartSec: streamSec(v.start_time) } : {}),
    ...(a && streamSec(a.start_time) !== undefined ? { audioStartSec: streamSec(a.start_time) } : {}),
    ...(streamSec(p.format?.start_time) !== undefined ? { startSec: streamSec(p.format?.start_time) } : {}),
  };
};

/** The post-render check: exact size, SAR 1:1, duration within 0.15 s, audio present (unless not expected). */
export const checkVideo = (probe: VideoProbe, expect: VideoExpectation): VideoCheck => {
  const problems: string[] = [];
  if (probe.width !== expect.width || probe.height !== expect.height) problems.push(`size ${probe.width}x${probe.height}, expected ${expect.width}x${expect.height}`);
  if (probe.sar !== '1:1') problems.push(`sample aspect ratio ${probe.sar || 'unset'}, expected 1:1`);
  const want = expect.durationMs / 1000;
  if (Math.abs(probe.durationSec - want) > DURATION_TOLERANCE_SEC) problems.push(`duration ${probe.durationSec.toFixed(3)} s, expected ${want.toFixed(3)} s ± ${DURATION_TOLERANCE_SEC}`);
  if ((expect.audio ?? true) && !probe.hasAudio) problems.push('no audio stream');
  return { ok: problems.length === 0, problems };
};

/** ffprobe a file; with an expectation, the post-render check too (null without one). */
export const probeVideo = async (file: string, expect?: VideoExpectation, signal?: AbortSignal): Promise<VideoProbe & { check: VideoCheck | null }> => {
  const probe = parseProbe((await run(ffprobeBin(), probeArgs(file), signal)).stdout);
  return { ...probe, check: expect ? checkVideo(probe, expect) : null };
};
