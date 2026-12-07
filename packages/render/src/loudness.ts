/**
 * Music-to-voice level rules (Revision 1, R4), as pure maths on measured
 * stems. Loudness follows ITU-R BS.1770 (K-weighting, mean square over
 * channels, −0.691 offset) on 100 ms blocks of a 48 kHz stereo stem, so the
 * loudness of any window is a mean of block energies; "short-term" is a 3 s
 * window. No gating: the windows are chosen by the speech timing instead.
 *
 * The rule: wherever narration is speaking, every 3 s window of a music cue
 * is ≥ 20 dB under the voice in the same window; in gaps between narration
 * longer than 1.5 s, ≥ 8 dB under the voice's level (its loudness over all
 * speech). Music never exceeds the voice.
 */

export const MUSIC_LEVEL_RULE = {
  /** Under speech: music at least this far below the voice (dB, short-term). */
  speechDb: 20,
  /** In gaps: music at least this far below the voice's level. */
  gapDb: 8,
  /** A pause in the narration longer than this is a gap; shorter ones count as speech. */
  gapMinMs: 1500,
  /** Short-term loudness window and its step. */
  windowMs: 3000,
  blockMs: 100,
} as const;

/** What the mixer aims for per role (dB below the voice), with margin over the rule. A bed sits lower than a featured cue. */
export const MUSIC_ROLE_TARGETS = {
  bed: { speechDb: 24, gapDb: 14 },
  feature: { speechDb: 21, gapDb: 9 },
} as const;
export type MusicRole = keyof typeof MUSIC_ROLE_TARGETS;

/** Gains are kept inside these bounds (dB). */
export const MUSIC_GAIN_LIMITS = { min: -80, max: 12 } as const;

export const SAMPLE_RATE = 48_000;
export const BLOCK_SAMPLES = (SAMPLE_RATE * MUSIC_LEVEL_RULE.blockMs) / 1000;

export interface Span {
  startMs: number;
  endMs: number;
}

// ── K-weighted block energies ────────────────────────────────────────────────

/** BS.1770 K-weighting at 48 kHz: high-shelf pre-filter, then the RLB high-pass (biquads, b0 b1 b2 a1 a2). */
const K_STAGES = [
  [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585],
  [1.0, -2.0, 1.0, -1.99004745483398, 0.99007225036621],
] as const;

/**
 * Streams interleaved stereo float samples (48 kHz) into K-weighted block
 * energies (mean square summed over the two channels): 100 ms blocks by
 * default; the presenter's lip-sync meters one block per video frame
 * (MOUTH_RULE.blockSamples).
 */
export class BlockMeter {
  private readonly state = new Float64Array(2 * K_STAGES.length * 2);
  private readonly sums = [0, 0];
  private inBlock = 0;
  private readonly blocks: number[] = [];

  private readonly blockSamples: number;

  constructor(blockSamples: number = BLOCK_SAMPLES) {
    if (!Number.isInteger(blockSamples) || blockSamples < 1) throw new Error(`A block is a whole number of samples (got ${blockSamples})`);
    this.blockSamples = blockSamples;
  }

  push(samples: Float32Array): void {
    for (let i = 0; i + 1 < samples.length; i += 2) {
      for (let ch = 0; ch < 2; ch++) {
        let x = samples[i + ch]!;
        for (let s = 0; s < K_STAGES.length; s++) {
          const [b0, b1, b2, a1, a2] = K_STAGES[s]!;
          const o = (ch * K_STAGES.length + s) * 2;
          // Transposed direct form II.
          const y = b0 * x + this.state[o]!;
          this.state[o] = b1 * x - a1 * y + this.state[o + 1]!;
          this.state[o + 1] = b2 * x - a2 * y;
          x = y;
        }
        this.sums[ch]! += x * x;
      }
      if (++this.inBlock === this.blockSamples) this.flush();
    }
  }

  private flush() {
    this.blocks.push((this.sums[0]! + this.sums[1]!) / this.blockSamples);
    this.sums[0] = 0;
    this.sums[1] = 0;
    this.inBlock = 0;
  }

  /** The energies of the whole blocks seen (a trailing partial block is dropped). */
  energies(): Float64Array {
    return Float64Array.from(this.blocks);
  }
}

/** Loudness (LUFS) of a mean K-weighted energy; −Infinity for silence. */
export const energyToLufs = (energy: number) => (energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity);

/** Prefix sums of block energies, for the mean over any block range. */
export const prefixSums = (e: ArrayLike<number>) => {
  const p = new Float64Array(e.length + 1);
  for (let i = 0; i < e.length; i++) p[i + 1] = p[i]! + e[i]!;
  return p;
};

/** Loudness over blocks [from, to) (blocks past the end count as silence). */
export const windowLufs = (prefix: Float64Array, from: number, to: number) => {
  const n = prefix.length - 1;
  const a = Math.min(Math.max(0, from), n);
  const b = Math.min(Math.max(0, to), n);
  return to > from ? energyToLufs((prefix[b]! - prefix[a]!) / (to - from)) : -Infinity;
};

// ── Speech and gaps ──────────────────────────────────────────────────────────

/** Gaps in the narration longer than gapMinMs (leading and trailing silence included), from word timings. */
export const gapsFromWords = (words: readonly Span[], durationMs: number, gapMinMs: number = MUSIC_LEVEL_RULE.gapMinMs): Span[] => {
  const sorted = [...words].sort((a, b) => a.startMs - b.startMs);
  const gaps: Span[] = [];
  let cursor = 0;
  for (const w of sorted) {
    if (w.startMs - cursor > gapMinMs) gaps.push({ startMs: cursor, endMs: Math.min(w.startMs, durationMs) });
    cursor = Math.max(cursor, w.endMs);
  }
  if (durationMs - cursor > gapMinMs) gaps.push({ startMs: cursor, endMs: durationMs });
  return gaps.filter((g) => g.endMs > g.startMs);
};

/** A number as ffmpeg prints it in a log, %f or %.6g (`4.16667e-05`), without a capture group. */
export const FFMPEG_NUMBER = String.raw`-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?`;

/**
 * silencedetect's log as silent spans (an unterminated silence runs to the
 * end). Times are read whole, exponent included (silencedetect prints %.6g,
 * so a silence from the first samples starts at e.g. `4.16667e-05`); a span
 * that does not end after it starts is dropped.
 */
export const parseSilences = (stderr: string, durationMs: number): Span[] => {
  const out: Span[] = [];
  let open: number | null = null;
  for (const m of stderr.matchAll(new RegExp(String.raw`silence_(start|end): (${FFMPEG_NUMBER})`, 'g'))) {
    const ms = Math.max(0, Math.round(Number(m[2]) * 1000));
    if (m[1] === 'start') open = ms;
    else if (open !== null) {
      const endMs = Math.min(ms, durationMs);
      if (endMs > open) out.push({ startMs: open, endMs });
      open = null;
    }
  }
  if (open !== null && open < durationMs) out.push({ startMs: open, endMs: durationMs });
  return out;
};

/** Speech: the timeline minus the gaps. */
export const speechFromGaps = (gaps: readonly Span[], durationMs: number): Span[] => {
  const out: Span[] = [];
  let cursor = 0;
  for (const g of gaps) {
    if (g.startMs > cursor) out.push({ startMs: cursor, endMs: g.startMs });
    cursor = Math.max(cursor, g.endMs);
  }
  if (durationMs > cursor) out.push({ startMs: cursor, endMs: durationMs });
  return out;
};

// ── Windows and ratios ───────────────────────────────────────────────────────

/** A window in blocks [from, to). */
export type BlockWindow = [number, number];

/**
 * The short-term windows of a region that touch a cue: 3 s windows stepped
 * by 100 ms inside the region (the whole region when it is shorter), kept
 * when they overlap the cue's [startMs, endMs).
 */
export const regionWindows = (region: Span, cue: Span, rule: Pick<typeof MUSIC_LEVEL_RULE, 'windowMs' | 'blockMs'> = MUSIC_LEVEL_RULE): BlockWindow[] => {
  const b = rule.blockMs;
  const r0 = Math.ceil(region.startMs / b);
  const r1 = Math.floor(region.endMs / b);
  const c0 = Math.floor(cue.startMs / b);
  const c1 = Math.ceil(cue.endMs / b);
  if (r1 <= r0 || c1 <= r0 || c0 >= r1) return [];
  const len = Math.round(rule.windowMs / b);
  if (r1 - r0 <= len) return [[r0, r1]];
  const out: BlockWindow[] = [];
  for (let s = Math.max(r0, c0 - len + 1); s + len <= r1 && s < c1; s++) out.push([s, s + len]);
  return out;
};

export interface CueRatios {
  /** Smallest voice − music over the speech windows (dB); null when the cue never plays under speech or is silent there. */
  speechRatioDb: number | null;
  /** Smallest voice level − music over the gap windows (dB); null likewise. */
  gapRatioDb: number | null;
}

const minFinite = (xs: number[]) => {
  const f = xs.filter(Number.isFinite);
  return f.length ? Math.min(...f) : null;
};

/**
 * The ratios of a music stem against the voice (both as prefixSums of block
 * energies on the output timeline). `voiceLevel`: the voice's
 * loudness over all speech (the gap reference). A window where the music is
 * silent is skipped; one where the voice is silent under speech counts as the
 * voice level (a breath inside a sentence is still "speech").
 */
export const cueRatios = (voice: Float64Array, music: Float64Array, voiceLevel: number | null, speech: readonly Span[], gaps: readonly Span[], cue: Span): CueRatios => {
  const sp: number[] = [];
  for (const r of speech) {
    for (const [a, b] of regionWindows(r, cue)) {
      const m = windowLufs(music, a, b);
      if (m === -Infinity) continue;
      const v = windowLufs(voice, a, b);
      sp.push((v === -Infinity ? (voiceLevel ?? -Infinity) : v) - m);
    }
  }
  const gp: number[] = [];
  if (voiceLevel !== null) {
    for (const r of gaps) {
      for (const [a, b] of regionWindows(r, cue)) {
        const m = windowLufs(music, a, b);
        if (m !== -Infinity) gp.push(voiceLevel - m);
      }
    }
  }
  return { speechRatioDb: minFinite(sp), gapRatioDb: minFinite(gp) };
};

/** The voice's level (from prefixSums of its block energies): loudness over all speech blocks (null when there is no speech or it is silent). */
export const voiceLevelLufs = (voice: Float64Array, speech: readonly Span[]): number | null => {
  let sum = 0;
  let n = 0;
  for (const r of speech) {
    const a = Math.ceil(r.startMs / MUSIC_LEVEL_RULE.blockMs);
    const b = Math.min(voice.length - 1, Math.floor(r.endMs / MUSIC_LEVEL_RULE.blockMs));
    if (b <= a) continue;
    sum += voice[b]! - voice[a]!;
    n += b - a;
  }
  const l = n ? energyToLufs(sum / n) : -Infinity;
  return Number.isFinite(l) ? l : null;
};

export interface CueGains {
  speechGainDb: number;
  gapGainDb: number;
}

const clampGain = (g: number, max: number) => Math.min(max, Math.max(MUSIC_GAIN_LIMITS.min, g));

/**
 * Gains that put a cue on its role's targets (MUSIC_ROLE_TARGETS, or the
 * `targets` of another rule: musicRoleTargets), from its ratios measured at
 * 0 dB (raw): a ratio grows by exactly the gain taken off. The gap level is
 * never below the speech level (music does not get louder under speech), and
 * neither exceeds maxGainDb.
 */
export const cueGains = (raw: CueRatios, role: MusicRole, maxGainDb: number = MUSIC_GAIN_LIMITS.max, targets: LevelFigures = MUSIC_ROLE_TARGETS[role]): CueGains => {
  const t = targets;
  const max = Math.min(maxGainDb, MUSIC_GAIN_LIMITS.max);
  const speech = raw.speechRatioDb === null ? null : clampGain(raw.speechRatioDb - t.speechDb, max);
  const gap = raw.gapRatioDb === null ? null : clampGain(raw.gapRatioDb - t.gapDb, max);
  const s = speech ?? gap ?? max;
  const g = gap ?? s;
  // Under speech never louder than in the gaps.
  return { speechGainDb: +Math.min(s, g).toFixed(2), gapGainDb: +g.toFixed(2) };
};

/** dB below the voice under speech and in the gaps (the music's rule by default; sound effects bring their own). */
export interface LevelFigures {
  speechDb: number;
  gapDb: number;
}

/**
 * The role targets under another rule (a channel guide's two figures, MUSIC-2): each moves by as much as the rule
 * moves from MUSIC_LEVEL_RULE, so each role keeps its margin inside it. Under MUSIC_LEVEL_RULE: MUSIC_ROLE_TARGETS.
 */
export const musicRoleTargets = (rule: LevelFigures = MUSIC_LEVEL_RULE): Record<MusicRole, LevelFigures> => {
  const speech = rule.speechDb - MUSIC_LEVEL_RULE.speechDb;
  const gap = rule.gapDb - MUSIC_LEVEL_RULE.gapDb;
  return {
    bed: { speechDb: MUSIC_ROLE_TARGETS.bed.speechDb + speech, gapDb: MUSIC_ROLE_TARGETS.bed.gapDb + gap },
    feature: { speechDb: MUSIC_ROLE_TARGETS.feature.speechDb + speech, gapDb: MUSIC_ROLE_TARGETS.feature.gapDb + gap },
  };
};

/** Whether measured ratios keep the rule (a missing ratio has nothing to break). */
export const ratiosPass = (r: CueRatios, rule: LevelFigures = MUSIC_LEVEL_RULE) =>
  (r.speechRatioDb === null || r.speechRatioDb >= rule.speechDb) && (r.gapRatioDb === null || r.gapRatioDb >= rule.gapDb);

/** Gains lowered to fix measured ratios that break the rule (by the shortfall plus a margin). */
export const correctGains = (g: CueGains, r: CueRatios, marginDb = 0.5, rule: LevelFigures = MUSIC_LEVEL_RULE): CueGains => {
  const speechShort = r.speechRatioDb !== null && r.speechRatioDb < rule.speechDb ? rule.speechDb - r.speechRatioDb + marginDb : 0;
  const gapShort = r.gapRatioDb !== null && r.gapRatioDb < rule.gapDb ? rule.gapDb - r.gapRatioDb + marginDb : 0;
  const gapGainDb = +clampGain(g.gapGainDb - gapShort, MUSIC_GAIN_LIMITS.max).toFixed(2);
  return { speechGainDb: +Math.min(gapGainDb, clampGain(g.speechGainDb - speechShort, MUSIC_GAIN_LIMITS.max)).toFixed(2), gapGainDb };
};
