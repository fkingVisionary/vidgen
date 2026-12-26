/**
 * Sound effect levels (SW-030, docs/design/SOUND_EFFECTS.md), as maths on
 * measured stems: the same 100 ms K-weighted blocks as the music's
 * (loudness.ts), so a window's loudness is a mean of block energies.
 *
 * - An ambience bed: in every short-term (3 s) window under speech, at least
 *   `ambience.underSpeechDbBelowVoice` under the voice in the same window
 *   (a window the voice is silent in, or more than VOICE_PAUSE_DB under its
 *   level, is a pause: measured against the voice's level); in the speech
 *   gaps, at least `ambience.betweenSpeechDbBelowVoice` under the voice's
 *   level (its loudness over all speech). It rises in a gap and drops back
 *   before speech, as a music cue does.
 * - A spot effect: its loudest momentary (400 ms) window at least
 *   `spot.dbBelowVoice` under the voice's level.
 * - All effects together: under speech at least the smaller of the two
 *   speech figures under the voice, in the gaps the smaller of the two gap
 *   figures; and wherever music plays (inside a cue, between its fades),
 *   never above the music bus in any short-term window, a rest in the music
 *   aside (KI-983: musicRests; only the voice's figures hold there).
 *
 * The mixer aims every effect at its figure; a measure more than
 * `toleranceDb` short of it fails (the render's 'sfx-levels' check), and
 * the effects bus must never be above the music at all. Measured before the
 * side-chain duck, which lowers the music and the effects alike.
 *
 * As heard (SOUND-3, `heard`): spot effects play without the duck (their
 * level is set against the voice already), the beds keep it, and every
 * figure is measured after it. The duck's gain depends on the voice alone
 * (a side-chain compressor keyed by it), so it is one power factor per block
 * (`duck`) that multiplies a bed's energies and the music bus's before they
 * are measured: what is set and checked is what is heard. The beds stay under
 * the ducked music; a spot effect, unducked and set against the voice, stands
 * over the ducked music under the words by design and is not held to it.
 */

import {
  type BlockWindow,
  type CueGains,
  type CueRatios,
  correctGains,
  MUSIC_GAIN_LIMITS,
  MUSIC_LEVEL_RULE,
  type Span,
  regionWindows,
  windowLufs,
  median,
  prefixSums,
  ratiosPass,
} from './loudness.ts';

export type EffectRole = 'ambience' | 'spot';

/** A sound effect placed on the output timeline. */
export interface EffectCue {
  /** Local audio file (any format ffmpeg reads). */
  file: string;
  startMs: number;
  endMs: number;
  role: EffectRole;
  /** Loop the file to fill the cue (an ambience bed); a spot effect plays once. */
  loop: boolean;
  fadeInMs: number;
  fadeOutMs: number;
  /** Echoed in the report. */
  id?: string;
  /**
   * A spot effect's own figure (dB below the voice), in place of the rule's `spot.dbBelowVoice`: SOUND-3 puts a spot
   * under the narrator's words further down than one in a pause. Absent: the rule's figure (the level rule as it was).
   */
  dbBelowVoice?: number;
}

/** The level figures (dB below the voice): a channel's `sfx` profile setting satisfies it. */
export interface EffectLevelRule {
  ambience: { underSpeechDbBelowVoice: number; betweenSpeechDbBelowVoice: number };
  spot: { dbBelowVoice: number };
  toleranceDb: number;
}

/** An effect with its levels and the gaps its envelope rises in (a spot effect has one level and none). */
export interface PlannedEffect extends EffectCue, CueGains {
  gaps: Span[];
  /** Played without the voice's duck (a spot effect, as heard: SOUND-3). Absent: ducked with the rest. */
  unducked?: true;
}

/** A spot effect's loudness window (momentary loudness). */
export const MOMENTARY_MS = 400;
/** How far under the music the effects bus is aimed (it fails only above it). */
export const UNDER_MUSIC_MARGIN_DB = 1;
/** Music more than this under the middle of its cue rests there (KI-983: a quiet bar): the effects are not held under it. */
export const MUSIC_REST_DB = 6;
/** An effect this far under all of them together in a window is not what is too loud in it. */
const NOT_ITS_DOING_DB = 10;
/**
 * A window under speech whose voice is this far under the voice's level is a
 * pause in it (the words' timings say speech, the voice says next to nothing:
 * a filter's tail, a breath): the effects there are measured against the
 * voice's level, as in a gap, not against the pause's near-silence.
 */
export const VOICE_PAUSE_DB = 20;
/** Measure → correct rounds after the first setting. */
export const MAX_EFFECT_PASSES = 3;
/** A correction lowers by the shortfall plus this. */
const CORRECTION_MARGIN_DB = 0.3;
/** An effect within this of its figure is on it (no further correction). */
const AIM_SLACK_DB = 0.1;

export interface EffectReport {
  index: number;
  id: string | null;
  file: string;
  role: EffectRole;
  startMs: number;
  endMs: number;
  speechGainDb: number;
  gapGainDb: number;
  /** An ambience bed: dB under the voice under speech (short-term) and under the voice's level in the gaps; null where it plays in neither. */
  speechRatioDb: number | null;
  gapRatioDb: number | null;
  /** A spot effect: dB its loudest 400 ms is under the voice's level (null for a bed, or silent). */
  peakRatioDb: number | null;
  ok: boolean;
  /** Measure-and-set rounds taken. */
  passes: number;
  /** A spot effect with its own figure (SOUND-3): that figure (dB below the voice). Absent: the rule's. */
  targetDb?: number;
}

export interface EffectLevelReport {
  rule: EffectLevelRule & { busSpeechDb: number; busGapDb: number; momentaryMs: number; windowMs: number; gapMinMs: number };
  /** The voice's loudness over all speech; null if the narration is silent. */
  voiceLufs: number | null;
  effects: EffectReport[];
  /**
   * All effects together (before the duck; as heard, after it): under the voice, and the smallest margin under the music bus where music plays (as heard: the beds', which the duck takes down with the music; null: they never sound together).
   * `restsBelowMusicDb`: the same where the music rests (musicRests), which no rule holds: below 0, they are heard over
   * a quiet bar. Absent: it never rests under them.
   */
  bus: CueRatios & { belowMusicDb: number | null; restsBelowMusicDb?: number; ok: boolean };
  ok: boolean;
  /** Measured as heard (SOUND-3): after the voice's duck, spot effects unducked. Absent: before the duck. */
  heard?: true;
}

/** The figures all effects together keep: the smaller of the beds' and the spot effects' (they may sound at once). */
export const busTargets = (rule: EffectLevelRule) => ({
  speechDb: Math.min(rule.ambience.underSpeechDbBelowVoice, rule.spot.dbBelowVoice),
  gapDb: Math.min(rule.ambience.betweenSpeechDbBelowVoice, rule.spot.dbBelowVoice),
});

const minFinite = (xs: readonly number[]) => {
  const f = xs.filter(Number.isFinite);
  return f.length ? Math.min(...f) : null;
};

/**
 * An effect's (or the effects bus's) ratios to the voice inside a span, from
 * prefixSums of block energies: under speech, the smallest of voice − effect
 * over the short-term windows (a pause measured against the voice's level);
 * in the gaps, the smallest of the voice's level − effect.
 */
export const effectRatios = (voice: Float64Array, fx: Float64Array, voiceLevel: number | null, speech: readonly Span[], gaps: readonly Span[], span: Span): CueRatios => {
  const sp: number[] = [];
  for (const r of speech) {
    for (const [a, b] of regionWindows(r, span)) {
      const m = windowLufs(fx, a, b);
      if (m === -Infinity) continue;
      const v = windowLufs(voice, a, b);
      const heard = voiceLevel !== null && (v === -Infinity || v < voiceLevel - VOICE_PAUSE_DB) ? voiceLevel : v;
      sp.push(heard - m);
    }
  }
  const gp: number[] = [];
  if (voiceLevel !== null) {
    for (const r of gaps) {
      for (const [a, b] of regionWindows(r, span)) {
        const m = windowLufs(fx, a, b);
        if (m !== -Infinity) gp.push(voiceLevel - m);
      }
    }
  }
  return { speechRatioDb: minFinite(sp), gapRatioDb: minFinite(gp) };
};

/** Effect checks: inside the timeline, fades fit. */
export const effectProblems = (cues: readonly EffectCue[], durationMs: number): string[] =>
  cues.flatMap((c, i) => {
    const name = `Sound effect ${c.id ?? i}`;
    const p: string[] = [];
    if (!(c.startMs >= 0 && c.endMs > c.startMs && c.endMs <= durationMs)) p.push(`${name} must lie inside 0..${durationMs} ms`);
    if (c.fadeInMs < 0 || c.fadeOutMs < 0) p.push(`${name} has a negative fade`);
    if (c.fadeInMs + c.fadeOutMs > c.endMs - c.startMs) p.push(`${name}'s fades are longer than the effect`);
    return p;
  });

/** The loudest momentary (400 ms) loudness of a stem around a span, from prefixSums of its block energies (-Infinity: silent). */
export const peakMomentaryLufs = (fx: Float64Array, span: Span, blockMs: number = MUSIC_LEVEL_RULE.blockMs): number => {
  const len = Math.max(1, Math.round(MOMENTARY_MS / blockMs));
  const from = Math.max(0, Math.floor(span.startMs / blockMs) - len + 1);
  const to = Math.ceil(span.endMs / blockMs);
  let peak = -Infinity;
  for (let a = from; a < to; a++) peak = Math.max(peak, windowLufs(fx, a, a + len));
  return peak;
};

/** A spot effect's ratio: the voice's level less its loudest 400 ms (null: no voice level, or silent). */
export const spotRatio = (fx: Float64Array, voiceLevel: number | null, span: Span): number | null => {
  const peak = peakMomentaryLufs(fx, span);
  return voiceLevel === null || peak === -Infinity ? null : voiceLevel - peak;
};

const clampGain = (g: number) => +Math.min(MUSIC_GAIN_LIMITS.max, Math.max(MUSIC_GAIN_LIMITS.min, g)).toFixed(2);

/**
 * A bed's gains from its ratios measured at 0 dB (a ratio grows by exactly the gain taken off): on its figures, never
 * louder under speech than in the gaps. As heard (`heard`), the duck already takes it down under speech, so its
 * speech gain may be above its gap gain: what is heard there is still on its figure, quieter than in the gaps.
 */
export const bedGains = (raw: CueRatios, rule: EffectLevelRule, heard = false): CueGains => {
  const speech = raw.speechRatioDb === null ? null : clampGain(raw.speechRatioDb - rule.ambience.underSpeechDbBelowVoice);
  const gap = raw.gapRatioDb === null ? null : clampGain(raw.gapRatioDb - rule.ambience.betweenSpeechDbBelowVoice);
  const s = speech ?? gap ?? 0;
  const g = gap ?? s;
  return { speechGainDb: heard ? s : Math.min(s, g), gapGainDb: g };
};

/** A spot effect's gain from its ratio at 0 dB. */
export const spotGains = (raw: number | null, rule: EffectLevelRule): CueGains => {
  const g = raw === null ? 0 : clampGain(raw - rule.spot.dbBelowVoice);
  return { speechGainDb: g, gapGainDb: g };
};

/** What an effect measured: a bed's two ratios, a spot effect's peak ratio. */
export interface EffectMeasure {
  ratios: CueRatios;
  peakRatioDb: number | null;
}

const bedRule = (rule: EffectLevelRule, slackDb: number) => ({ speechDb: rule.ambience.underSpeechDbBelowVoice - slackDb, gapDb: rule.ambience.betweenSpeechDbBelowVoice - slackDb });

/** Whether an effect is within `slackDb` of its figures (the tolerance: the check; a small slack: on target). */
export const effectPasses = (role: EffectRole, m: EffectMeasure, rule: EffectLevelRule, slackDb: number = rule.toleranceDb): boolean =>
  role === 'ambience' ? ratiosPass(m.ratios, bedRule(rule, slackDb)) : m.peakRatioDb === null || m.peakRatioDb >= rule.spot.dbBelowVoice - slackDb;

/** Gains lowered onto the figures from a measure short of them (never raised). */
export const correctEffect = (role: EffectRole, g: CueGains, m: EffectMeasure, rule: EffectLevelRule): CueGains => {
  if (role === 'ambience') return correctGains(g, m.ratios, CORRECTION_MARGIN_DB, bedRule(rule, 0));
  const short = m.peakRatioDb !== null && m.peakRatioDb < rule.spot.dbBelowVoice ? rule.spot.dbBelowVoice - m.peakRatioDb + CORRECTION_MARGIN_DB : 0;
  const v = clampGain(g.speechGainDb - short);
  return { speechGainDb: v, gapGainDb: v };
};

/** The short-term windows inside each music cue's body (between its fades): where the effects must stay under the music. */
export const musicWindows = (music: readonly { startMs: number; endMs: number; fadeInMs: number; fadeOutMs: number }[]): BlockWindow[] => {
  const out = new Map<string, BlockWindow>();
  for (const m of music) {
    const body = { startMs: m.startMs + m.fadeInMs, endMs: m.endMs - m.fadeOutMs };
    if (body.endMs - body.startMs < MUSIC_LEVEL_RULE.blockMs) continue;
    for (const w of regionWindows(body, body)) out.set(`${w[0]}:${w[1]}`, w);
  }
  return [...out.values()].sort((a, b) => a[0] - b[0]);
};

/**
 * Those windows (musicWindows), told apart by how loud the music is in them (KI-983): `held`, and `rests`, where it is
 * more than MUSIC_REST_DB under the middle of its own cue (each section plays another track). One quiet bar pushed a
 * bed down under it from its first second to its last (27 dB under its figure in a run on test sounds), where nobody
 * hears it. A cue is set lower under the words than in the voice's pauses, so each kind of window has its own middle:
 * the music under the words is no rest. A pause's is never under the words': where the music rests in the only pause of
 * its cue, the middle of the pauses is that rest. `musicBus`: prefixSums of its block energies as they are measured.
 */
export const musicRests = (
  musicBus: Float64Array,
  music: Parameters<typeof musicWindows>[0],
  gaps: readonly Span[],
): { held: BlockWindow[]; rests: BlockWindow[] } => {
  const { blockMs } = MUSIC_LEVEL_RULE;
  // Whether at least half of a window lies in the voice's pauses.
  const pause = ([a, b]: BlockWindow) => {
    const inGap = (g: Span) => Math.max(0, Math.min(g.endMs, b * blockMs) - Math.max(g.startMs, a * blockMs));
    return 2 * gaps.reduce((ms, g) => ms + inGap(g), 0) >= (b - a) * blockMs;
  };
  const loud = new Set<string>();
  for (const m of music) {
    const own = musicWindows([m]).map((w) => ({ w, level: windowLufs(musicBus, w[0], w[1]), pause: pause(w) }));
    const middle = (inPause: boolean) => median(own.filter((x) => x.pause === inPause).map((x) => x.level)) ?? -Infinity;
    const words = middle(false);
    const pauses = Math.max(words, middle(true));
    for (const x of own) if (x.level >= (x.pause ? pauses : words) - MUSIC_REST_DB) loud.add(`${x.w[0]}:${x.w[1]}`);
  }
  const all = musicWindows(music);
  const isLoud = (w: BlockWindow) => loud.has(`${w[0]}:${w[1]}`);
  return { held: all.filter(isLoud), rests: all.filter((w) => !isLoud(w)) };
};

/**
 * The smallest music − effects (dB) over windows where both sound, null when they never do; and each window short of
 * the margin, with its own.
 */
export const belowMusic = (
  musicBus: Float64Array,
  fxBus: Float64Array,
  windows: readonly BlockWindow[],
): { db: number | null; short: { window: BlockWindow; db: number }[] } => {
  let db: number | null = null;
  const short: { window: BlockWindow; db: number }[] = [];
  for (const w of windows) {
    const fx = windowLufs(fxBus, w[0], w[1]);
    const music = windowLufs(musicBus, w[0], w[1]);
    if (fx === -Infinity || music === -Infinity) continue;
    const d = music - fx;
    db = db === null ? d : Math.min(db, d);
    if (d < UNDER_MUSIC_MARGIN_DB) short.push({ window: w, db: d });
  }
  return { db, short };
};

/** Energies summed (different sounds are uncorrelated, so energies add). */
const sumEnergies = (stems: readonly Float64Array[], blocks: number) => {
  const out = new Float64Array(blocks);
  for (const e of stems) for (let i = 0; i < blocks && i < e.length; i++) out[i]! += e[i]!;
  return out;
};

export interface EffectLevelInput {
  cues: readonly EffectCue[];
  rule: EffectLevelRule;
  durationMs: number;
  /** prefixSums of the voice's block energies on the timeline, and its speech and gaps. */
  voice: Float64Array;
  voiceLufs: number | null;
  speech: readonly Span[];
  gaps: readonly Span[];
  /** The music bus's block energies (before the duck) and its cues, when there is music. As heard, the beds stay under it after the duck (spot effects, unducked, are set against the voice). */
  music?: {
    energies: Float64Array;
    cues: readonly { startMs: number; endMs: number; fadeInMs: number; fadeOutMs: number }[];
    /** false: the music plays without the voice's duck (MUSIC-2, its levels as heard), so its energies are what is heard. */
    ducked?: boolean;
  };
  /**
   * As heard (SOUND-3): the voice duck's power factor per 100 ms block on the timeline (1: nothing taken off), which
   * multiplies the beds' and the music bus's energies before they are measured; spot effects are planned unducked.
   * Absent: every effect is measured before the duck, and ducked in the mix (as before).
   */
  heard?: { duck: Float64Array };
  /** An effect's block energies on the output timeline at the given gains (an ffmpeg decode in the mixer; scripted in tests). */
  meter: (e: PlannedEffect) => Promise<Float64Array>;
}

/**
 * Sets every effect's levels by measurement and reports the measured ratios:
 * each effect measured at 0 dB and put on its figures, re-measured and
 * lowered while short; then all together under the voice and under the
 * music, lowering the effects that sound where the sum is short.
 */
/** The rule an effect keeps: a spot effect with its own figure keeps that one (SOUND-3); every other effect, the mix's rule. */
export const ruleOf = (cue: Pick<EffectCue, 'role' | 'dbBelowVoice'>, rule: EffectLevelRule): EffectLevelRule =>
  cue.role === 'spot' && cue.dbBelowVoice !== undefined ? { ...rule, spot: { dbBelowVoice: cue.dbBelowVoice } } : rule;

export const levelEffects = async (o: EffectLevelInput): Promise<{ planned: PlannedEffect[]; report: EffectLevelReport }> => {
  const problems = effectProblems(o.cues, o.durationMs);
  if (problems.length) throw new Error(problems.join('; '));
  const { rule } = o;
  const blocks = Math.ceil(o.durationMs / MUSIC_LEVEL_RULE.blockMs);
  const round = (n: number | null) => (n === null ? null : +n.toFixed(1) + 0);
  const gapsIn = (c: Span) => o.gaps.filter((g) => g.endMs > c.startMs && g.startMs < c.endMs);

  const heard = o.heard ?? null;
  /** What the duck leaves of an effect's energies (as heard; the identity before the duck). */
  const ducked = (e: Float64Array) => (heard ? e.map((x, i) => x * (heard.duck[i] ?? 1)) : e);
  const plan = async (cue: EffectCue) => {
    const own = ruleOf(cue, rule);
    // As heard, a spot effect plays without the duck: its energies are what is heard. A bed is ducked.
    const base: Omit<PlannedEffect, keyof CueGains> = { ...cue, gaps: cue.role === 'ambience' ? gapsIn(cue) : [], ...(heard && cue.role === 'spot' ? { unducked: true as const } : {}) };
    const measure = async (g: CueGains) => {
      const metered = await o.meter({ ...base, ...g });
      const energies = cue.role === 'ambience' ? ducked(metered) : metered;
      const fx = prefixSums(energies);
      const m: EffectMeasure =
        cue.role === 'ambience' ? { ratios: effectRatios(o.voice, fx, o.voiceLufs, o.speech, o.gaps, cue), peakRatioDb: null } : { ratios: { speechRatioDb: null, gapRatioDb: null }, peakRatioDb: spotRatio(fx, o.voiceLufs, cue) };
      return { energies, m };
    };
    const raw = (await measure({ speechGainDb: 0, gapGainDb: 0 })).m;
    let gains = cue.role === 'ambience' ? bedGains(raw.ratios, own, !!heard) : spotGains(raw.peakRatioDb, own);
    let got = await measure(gains);
    let passes = 1;
    while (!effectPasses(cue.role, got.m, own, AIM_SLACK_DB) && passes < MAX_EFFECT_PASSES) {
      gains = correctEffect(cue.role, gains, got.m, own);
      got = await measure(gains);
      passes++;
    }
    return { base, gains, measure, ...got, passes };
  };
  // One effect at a time: each measurement is an ffmpeg decode.
  const states: Awaited<ReturnType<typeof plan>>[] = [];
  for (const cue of o.cues) states.push(await plan(cue));

  // All together: under the voice, and under the music where it plays.
  const targets = busTargets(rule);
  // Under the music: the effects the duck takes down with it. As heard that is the beds against the ducked music; a
  // spot effect plays unducked, set against the voice, and stands over the ducked music under the words by design.
  const music = o.music ? prefixSums(o.music.ducked === false ? o.music.energies : ducked(o.music.energies)) : null;
  const windows = o.music && music ? musicRests(music, o.music.cues, o.gaps) : { held: [], rests: [] };
  const measureBus = () => {
    const bus = sumEnergies(states.map((s) => s.energies), blocks);
    const ratios = effectRatios(o.voice, prefixSums(bus), o.voiceLufs, o.speech, o.gaps, { startMs: 0, endMs: o.durationMs });
    const beds = prefixSums(sumEnergies(states.filter((s) => !s.base.unducked).map((s) => s.energies), blocks));
    const under = music ? belowMusic(music, beds, windows.held) : { db: null, short: [] };
    return { ratios, beds, under };
  };
  let bus = measureBus();
  // What an effect is lowered by for the music: the most they are all short by in a window it is heard in (KI-983: the
  // story's worst window lowered every effect with any window short, one a minute away from it as much).
  const musicCut = (st: (typeof states)[number]): number => {
    if (st.base.unducked || !bus.under.short.length) return 0;
    const own = prefixSums(st.energies);
    const heardIn = ([a, b]: BlockWindow) => windowLufs(own, a, b) > windowLufs(bus.beds, a, b) - NOT_ITS_DOING_DB;
    const short = bus.under.short.filter((x) => heardIn(x.window)).map((x) => UNDER_MUSIC_MARGIN_DB - x.db);
    return short.length ? Math.max(...short) + CORRECTION_MARGIN_DB : 0;
  };
  for (let pass = 1; pass < MAX_EFFECT_PASSES; pass++) {
    const voiceShort = !ratiosPass(bus.ratios, { speechDb: targets.speechDb - AIM_SLACK_DB, gapDb: targets.gapDb - AIM_SLACK_DB });
    if (!voiceShort && !bus.under.short.length) break;
    const voiceCut = (r: number | null, t: number) => (r !== null && r < t ? t - r + CORRECTION_MARGIN_DB : 0);
    const cutDb = Math.max(voiceCut(bus.ratios.speechRatioDb, targets.speechDb), voiceCut(bus.ratios.gapRatioDb, targets.gapDb));
    for (const st of states) {
      // Lowered: every effect when the sum is too loud for the voice, and each by its own where it is above the music.
      const cut = Math.max(voiceShort ? cutDb : 0, musicCut(st));
      if (cut <= 0) continue;
      st.gains = { speechGainDb: clampGain(st.gains.speechGainDb - cut), gapGainDb: clampGain(st.gains.gapGainDb - cut) };
      Object.assign(st, await st.measure(st.gains));
      st.passes++;
    }
    bus = measureBus();
  }

  const planned: PlannedEffect[] = states.map((st) => ({ ...st.base, ...st.gains }));
  const effects: EffectReport[] = states.map((st, i) => ({
    index: i,
    id: st.base.id ?? null,
    file: st.base.file,
    role: st.base.role,
    startMs: st.base.startMs,
    endMs: st.base.endMs,
    ...st.gains,
    speechRatioDb: round(st.m.ratios.speechRatioDb),
    gapRatioDb: round(st.m.ratios.gapRatioDb),
    peakRatioDb: round(st.m.peakRatioDb),
    ok: effectPasses(st.base.role, st.m, ruleOf(st.base, rule)),
    passes: st.passes,
    ...(st.base.role === 'spot' && st.base.dbBelowVoice !== undefined ? { targetDb: st.base.dbBelowVoice } : {}),
  }));
  const resting = music && windows.rests.length ? round(belowMusic(music, bus.beds, windows.rests).db) : null;
  const busOk = ratiosPass(bus.ratios, { speechDb: targets.speechDb - rule.toleranceDb, gapDb: targets.gapDb - rule.toleranceDb }) && (bus.under.db === null || bus.under.db >= 0);
  return {
    planned,
    report: {
      rule: {
        ambience: { underSpeechDbBelowVoice: rule.ambience.underSpeechDbBelowVoice, betweenSpeechDbBelowVoice: rule.ambience.betweenSpeechDbBelowVoice },
        spot: { dbBelowVoice: rule.spot.dbBelowVoice },
        toleranceDb: rule.toleranceDb,
        busSpeechDb: targets.speechDb,
        busGapDb: targets.gapDb,
        momentaryMs: MOMENTARY_MS,
        windowMs: MUSIC_LEVEL_RULE.windowMs,
        gapMinMs: MUSIC_LEVEL_RULE.gapMinMs,
      },
      voiceLufs: o.voiceLufs === null ? null : +o.voiceLufs.toFixed(2),
      effects,
      bus: { speechRatioDb: round(bus.ratios.speechRatioDb), gapRatioDb: round(bus.ratios.gapRatioDb), belowMusicDb: round(bus.under.db), ...(resting !== null ? { restsBelowMusicDb: resting } : {}), ok: busOk },
      ok: effects.every((e) => e.ok) && busOk,
      ...(heard ? { heard: true as const } : {}),
    },
  };
};
