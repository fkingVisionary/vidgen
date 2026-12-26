import { describe, expect, it } from 'vitest';
import { MUSIC_REST_DB, VOICE_PAUSE_DB, bedGains, belowMusic, busTargets, effectPasses, effectProblems, effectRatios, levelEffects, musicRests, musicWindows, peakMomentaryLufs, spotRatio, type EffectCue, type EffectLevelRule, type PlannedEffect } from './effects.ts';
import { energyToLufs, gapsFromWords, prefixSums, speechFromGaps, voiceLevelLufs, type Span } from './loudness.ts';
import { effectPcmArgs, mixGraph, renderMixArgs, type PlannedCue } from './mix.ts';

/**
 * The sound effect level rule on scripted stems (no ffmpeg): 100 ms blocks of
 * K-weighted energy, an effect's energy scaling exactly with its gain, as a
 * decode would. Say What?'s figures (SW-030): ambience 30 dB under the voice
 * under speech and 18 dB between, a spot effect 20 dB, 2 dB of tolerance.
 */

const RULE: EffectLevelRule = { ambience: { underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 20 }, toleranceDb: 2 };
const DURATION = 20_000;
const BLOCKS = DURATION / 100;
const db = (x: number) => 10 ** (x / 10);

/** Narration speaking 0-8 s and 12-20 s (words every 400 ms), at a steady -20 LUFS. */
const words: Span[] = [...Array.from({ length: 20 }, (_, i) => ({ startMs: i * 400, endMs: i * 400 + 350 })), ...Array.from({ length: 20 }, (_, i) => ({ startMs: 12_000 + i * 400, endMs: 12_000 + i * 400 + 350 }))];
const gaps = gapsFromWords(words, DURATION);
const speech = speechFromGaps(gaps, DURATION);
const VOICE_LUFS = -20;
const voiceBlocks = new Float64Array(BLOCKS).map((_, b) => (speech.some((s) => b * 100 >= s.startMs && b * 100 < s.endMs) ? db(VOICE_LUFS + 0.691) : 0));
const voice = prefixSums(voiceBlocks);

/** An effect's energies as the mixer would measure them: `raw` LUFS at 0 dB, its gain (the gap gain inside a gap), silent outside it. */
const scripted =
  (raw: Record<string, number>, opts: { ignoreGain?: string } = {}) =>
  async (e: PlannedEffect) => {
    const out = new Float64Array(BLOCKS);
    for (let b = 0; b < BLOCKS; b++) {
      const t = b * 100;
      if (t < e.startMs || t >= e.endMs) continue;
      const inGap = e.gaps.some((g) => t >= g.startMs && t < g.endMs);
      const gain = opts.ignoreGain === e.id ? 0 : inGap ? e.gapGainDb : e.speechGainDb;
      out[b] = db(raw[e.id!]! + 0.691 + gain);
    }
    return out;
  };

const bed = (o: Partial<EffectCue> = {}): EffectCue => ({ id: 'bed', file: 'bed.wav', startMs: 0, endMs: DURATION, role: 'ambience', loop: true, fadeInMs: 800, fadeOutMs: 800, ...o });
const spot = (o: Partial<EffectCue> = {}): EffectCue => ({ id: 'door', file: 'door.wav', startMs: 4000, endMs: 5500, role: 'spot', loop: false, fadeInMs: 20, fadeOutMs: 300, ...o });
const base = { rule: RULE, durationMs: DURATION, voice, voiceLufs: voiceLevelLufs(voice, speech), speech, gaps };

describe('the effect level rule', () => {
  it('reads the voice the way the music does', () => {
    expect(gaps).toEqual([{ startMs: 7950, endMs: 12_000 }]);
    expect(base.voiceLufs).toBeCloseTo(VOICE_LUFS, 1);
    expect(busTargets(RULE)).toEqual({ speechDb: 20, gapDb: 18 });
  });

  it('puts an ambience bed 30 dB under the voice under speech and 18 dB under its level between speech', async () => {
    // As delivered the bed is as loud as the voice.
    const { planned, report } = await levelEffects({ ...base, cues: [bed()], meter: scripted({ bed: -20 }) });
    expect(planned[0]).toMatchObject({ speechGainDb: -30, gapGainDb: -18, gaps });
    expect(report.effects[0]).toMatchObject({ id: 'bed', role: 'ambience', speechRatioDb: 30, gapRatioDb: 18, peakRatioDb: null, ok: true, passes: 1 });
    expect(report.bus).toMatchObject({ speechRatioDb: 30, gapRatioDb: 18, belowMusicDb: null, ok: true });
    expect(report.ok).toBe(true);
    expect(report.rule).toEqual({ ...RULE, busSpeechDb: 20, busGapDb: 18, momentaryMs: 400, windowMs: 3000, gapMinMs: 1500 });
    expect(report.voiceLufs).toBeCloseTo(-20, 1);
  });

  it("measures a pause under speech (the voice next to silent: a filter's tail) against the voice's level, not its near-silence", async () => {
    // The second speech span (12-20 s): the voice 100 dB down, as a K-weighting filter's tail after a beep is.
    const paused = new Float64Array(voiceBlocks).map((e, b) => (b >= 120 ? db(-120 + 0.691) : e));
    const pv = prefixSums(paused);
    const level = voiceLevelLufs(pv, speech)!;
    const fx = prefixSums(new Float64Array(BLOCKS).fill(db(level - 30 + 0.691)));
    // Against the pause's own near-silence the bed would have to be 120 dB down; against the voice's level it is 30.
    expect(effectRatios(pv, fx, level, speech, gaps, { startMs: 0, endMs: DURATION }).speechRatioDb).toBeCloseTo(30, 1);
    expect(VOICE_PAUSE_DB).toBe(20);
    // A window only a little quieter than the voice is speech, measured against itself.
    const softBlocks = new Float64Array(voiceBlocks).map((e, b) => (b >= 120 ? db(VOICE_LUFS - 10 + 0.691) : e));
    const soft = prefixSums(softBlocks);
    const softLevel = voiceLevelLufs(soft, speech)!;
    expect(effectRatios(soft, prefixSums(new Float64Array(BLOCKS).fill(db(softLevel - 30 + 0.691))), softLevel, speech, gaps, { startMs: 0, endMs: DURATION }).speechRatioDb!).toBeCloseTo(VOICE_LUFS - 10 - (softLevel - 30), 1);
    const { report } = await levelEffects({ ...base, voice: pv, voiceLufs: level, cues: [bed()], meter: scripted({ bed: -20 }) });
    expect(report.effects[0]).toMatchObject({ ok: true });
    expect(report.effects[0]!.speechRatioDb!).toBeCloseTo(30, 0);
  });

  it('puts a spot effect 20 dB under the voice, by its loudest 400 ms; quieter ones are raised at most 12 dB', async () => {
    const { report } = await levelEffects({ ...base, cues: [spot()], meter: scripted({ door: -6 }) });
    expect(report.effects[0]).toMatchObject({ role: 'spot', speechGainDb: -34, gapGainDb: -34, peakRatioDb: 20, speechRatioDb: null, ok: true });
    const quiet = await levelEffects({ ...base, cues: [spot()], meter: scripted({ door: -70 }) });
    expect(quiet.report.effects[0]).toMatchObject({ speechGainDb: 12, peakRatioDb: 38, ok: true });
  });

  it('keeps everything together under the voice, and never above the music where it plays', async () => {
    // Music under the whole timeline 26 dB under the voice: a spot at 20 dB under would be above it.
    const music = { energies: new Float64Array(BLOCKS).fill(db(VOICE_LUFS - 26 + 0.691)), cues: [{ startMs: 0, endMs: DURATION, fadeInMs: 1000, fadeOutMs: 1000 }] };
    const { planned, report } = await levelEffects({ ...base, cues: [bed(), spot()], music, meter: scripted({ bed: -20, door: -20 }) });
    expect(report.bus.belowMusicDb).not.toBeNull();
    expect(report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    expect(report.bus.ok).toBe(true);
    expect(report.ok).toBe(true);
    // The spot was lowered under the music (further than its own figure).
    expect(planned[1]!.speechGainDb).toBeLessThan(-20);
    expect(report.effects[1]!.peakRatioDb!).toBeGreaterThan(20);
    // Without the music, the same two keep their figures.
    const alone = await levelEffects({ ...base, cues: [bed(), spot()], meter: scripted({ bed: -20, door: -20 }) });
    expect(alone.planned.map((p) => p.speechGainDb)).toEqual([-30, -20]);
    expect(alone.report.bus.speechRatioDb!).toBeGreaterThanOrEqual(18);
  });

  it('fails a mix that breaks the rule: an effect that will not come down, and the sum above the music', async () => {
    const stuck = await levelEffects({ ...base, cues: [bed(), spot()], meter: scripted({ bed: -20, door: -20 }, { ignoreGain: 'bed' }) });
    // Three rounds of its own, two more for the sum; still as loud as the voice.
    expect(stuck.report.effects[0]).toMatchObject({ speechRatioDb: 0, ok: false, passes: 5 });
    expect(stuck.report.effects[1]!.ok).toBe(true);
    expect(stuck.report.bus.ok).toBe(false);
    expect(stuck.report.ok).toBe(false);
    // The tolerance: 2 dB short passes the check, more fails it.
    const m = (peakRatioDb: number) => ({ ratios: { speechRatioDb: null, gapRatioDb: null }, peakRatioDb });
    expect([18, 17.9].map((r) => effectPasses('spot', m(r), RULE))).toEqual([true, false]);
    const b = (speechRatioDb: number, gapRatioDb: number) => ({ ratios: { speechRatioDb, gapRatioDb }, peakRatioDb: null });
    expect([b(28, 16), b(27.9, 18), b(30, 15.9)].map((x) => effectPasses('ambience', x, RULE))).toEqual([true, false, false]);
    // Above the music in any window where both sound.
    const windows = musicWindows([{ startMs: 0, endMs: 6000, fadeInMs: 1000, fadeOutMs: 1000 }]);
    expect(windows[0]).toEqual([10, 40]);
    expect(windows.at(-1)).toEqual([20, 50]);
    const flat = (lufs: number) => prefixSums(new Float64Array(BLOCKS).fill(db(lufs + 0.691)));
    expect(belowMusic(flat(-40), flat(-40.5), windows).db).toBeCloseTo(0.5, 5);
    expect(belowMusic(flat(-40), flat(-39), windows).db).toBeCloseTo(-1, 5);
    expect(belowMusic(flat(-40), prefixSums(new Float64Array(BLOCKS)), windows)).toEqual({ db: null, short: [] });
  });

  it('measures a spot by its loudest 400 ms around it', () => {
    const e = new Float64Array(BLOCKS);
    e[50] = db(-10 + 0.691);
    const p = prefixSums(e);
    // One loud block in a four-block window: 6 dB under the block.
    expect(peakMomentaryLufs(p, { startMs: 5000, endMs: 5100 })).toBeCloseTo(-10 - 10 * Math.log10(4), 5);
    expect(spotRatio(p, -20, { startMs: 5000, endMs: 5100 })).toBeCloseTo(-20 - (-10 - 10 * Math.log10(4)), 5);
    expect(spotRatio(p, null, { startMs: 5000, endMs: 5100 })).toBeNull();
    expect(spotRatio(prefixSums(new Float64Array(BLOCKS)), -20, { startMs: 5000, endMs: 5100 })).toBeNull();
    expect(energyToLufs(db(-10 + 0.691))).toBeCloseTo(-10, 9);
  });

  it('refuses effects off the timeline or with fades longer than themselves', async () => {
    expect(effectProblems([bed(), spot()], DURATION)).toEqual([]);
    expect(effectProblems([bed({ endMs: DURATION + 1 }), spot({ fadeInMs: 1000, fadeOutMs: 600 }), spot({ id: undefined, fadeOutMs: -1 })], DURATION)).toEqual([
      'Sound effect bed must lie inside 0..20000 ms',
      "Sound effect door's fades are longer than the effect",
      'Sound effect 2 has a negative fade',
    ]);
    await expect(levelEffects({ ...base, cues: [bed({ startMs: -1 })], meter: scripted({ bed: -20 }) })).rejects.toThrow(/must lie inside/);
  });
});

describe('as heard (SOUND-3): spot effects without the duck, the beds with it, every figure after it', () => {
  // The voice's duck, a side-chain compressor keyed by the voice: 14 dB off under speech, nothing in the gap.
  const DUCK = new Float64Array(BLOCKS).map((_, b) => (speech.some((s) => b * 100 >= s.startMs && b * 100 < s.endMs) ? db(-14) : 1));
  const heard = { duck: DUCK };

  it('a bed lands on its figures after the duck (so louder than its gap level under speech); a spot plays unducked on its own figure', async () => {
    const { planned, report } = await levelEffects({ ...base, cues: [bed(), spot()], meter: scripted({ bed: -20, door: -20 }), heard });
    // 30 under the voice as heard: set 14 dB louder under speech than without the duck, above its 18-under gap level.
    expect(planned[0]).toMatchObject({ speechGainDb: -16, gapGainDb: -18 });
    expect(planned[0]!.unducked).toBeUndefined();
    expect(planned[1]).toMatchObject({ speechGainDb: -20, unducked: true });
    expect(report.effects[0]).toMatchObject({ speechRatioDb: 30, gapRatioDb: 18, ok: true });
    expect(report.effects[1]).toMatchObject({ peakRatioDb: 20, ok: true });
    expect(report).toMatchObject({ ok: true, heard: true });
    // Without `heard` the same two are measured before the duck, and both are ducked in the mix.
    const before = await levelEffects({ ...base, cues: [bed(), spot()], meter: scripted({ bed: -20, door: -20 }) });
    expect(before.planned.map((p) => [p.speechGainDb, p.unducked])).toEqual([
      [-30, undefined],
      [-20, undefined],
    ]);
    expect(before.report.heard).toBeUndefined();
    expect(bedGains({ speechRatioDb: 14, gapRatioDb: 0 }, RULE)).toEqual({ speechGainDb: -18, gapGainDb: -18 });
    expect(bedGains({ speechRatioDb: 14, gapRatioDb: 0 }, RULE, true)).toEqual({ speechGainDb: -16, gapGainDb: -18 });
  });

  it('music as heard (MUSIC-2, not ducked): the beds stay under it as it plays, not under a ducked copy of it', async () => {
    const inSpeech = (b: number) => speech.some((s) => b * 100 >= s.startMs && b * 100 < s.endMs);
    // Music 22 under the voice where he talks and 14 in his pauses, as heard: the bed (30 and 18) stays on its figures.
    const energies = new Float64Array(BLOCKS).map((_, b) => db(VOICE_LUFS - (inSpeech(b) ? 22 : 14) + 0.691));
    const cues = [{ startMs: 0, endMs: DURATION, fadeInMs: 1000, fadeOutMs: 1000 }];
    const asHeard = await levelEffects({ ...base, cues: [bed()], music: { energies, cues, ducked: false }, meter: scripted({ bed: -20 }), heard });
    expect(asHeard.report.effects[0]).toMatchObject({ speechRatioDb: 30, gapRatioDb: 18, ok: true });
    expect(asHeard.report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    expect(asHeard.report.ok).toBe(true);
    // The same music ducked (14 dB off where he talks): the bed is held under the ducked music, far below its figure.
    const underDucked = await levelEffects({ ...base, cues: [bed()], music: { energies, cues }, meter: scripted({ bed: -20 }), heard });
    expect(underDucked.report.effects[0]!.speechRatioDb!).toBeGreaterThan(35);
  });

  it('a spot louder than its band as heard fails; under the music only the beds are held (the music ducked with them)', async () => {
    // A spot stuck 16 under the voice: the duck under speech does not take it down (it is not on the duck), so it fails.
    const stuck = await levelEffects({ ...base, cues: [spot()], meter: scripted({ door: -36 }, { ignoreGain: 'door' }), heard });
    expect(stuck.report.effects[0]).toMatchObject({ peakRatioDb: 16, ok: false });
    // Music 26 under the voice before the duck: before it, the spot was lowered under the music. As heard the spot
    // keeps its 20 (it is set against the voice), and the bed stays under the ducked music.
    const music = { energies: new Float64Array(BLOCKS).fill(db(VOICE_LUFS - 26 + 0.691)), cues: [{ startMs: 0, endMs: DURATION, fadeInMs: 1000, fadeOutMs: 1000 }] };
    const { planned, report } = await levelEffects({ ...base, cues: [bed(), spot()], music, meter: scripted({ bed: -20, door: -20 }), heard });
    expect(planned[1]).toMatchObject({ speechGainDb: -20, unducked: true });
    expect(report.effects[1]).toMatchObject({ peakRatioDb: 20, ok: true });
    expect(report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    expect(report.effects[0]!.speechRatioDb!).toBeGreaterThanOrEqual(30);
    expect(report.ok).toBe(true);
  });
});

describe('ambience under music that is not even (KI-983)', () => {
  const lufs = (at: (b: number) => number) => new Float64Array(BLOCKS).map((_, b) => db(at(b) + 0.691));
  const whole = [{ startMs: 0, endMs: DURATION, fadeInMs: 0, fadeOutMs: 0 }];
  const level = (energies: Float64Array, o: { cues?: typeof whole; beds?: EffectCue[] } = {}) =>
    levelEffects({ ...base, cues: o.beds ?? [bed()], music: { energies, cues: o.cues ?? whole, ducked: false }, meter: scripted({ bed: -20, one: -20, two: -20 }) });

  it('keeps its figures through a bar where the music all but stops, and says how far over it that is', async () => {
    // Music 22 under the voice where he talks and 14 in his pause (8 and 4 over the bed), next to silent for 3 s of the first words.
    const r = await level(lufs((b) => (b >= 30 && b < 60 ? -80 : b >= 80 && b < 120 ? -34 : -42)));
    expect(r.planned[0]).toMatchObject({ speechGainDb: -30, gapGainDb: -18 });
    expect(r.report.effects[0]).toMatchObject({ speechRatioDb: 30, gapRatioDb: 18, ok: true });
    expect(r.report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    expect(r.report.bus.restsBelowMusicDb).toBe(-30);
    expect(r.report.ok).toBe(true);
  });

  it('where the music rests in the only pause of its cue too: no other music measures that pause', async () => {
    const steady = await level(lufs(() => -42));
    const energies = lufs((b) => (b >= 80 && b < 120 ? -80 : -42));
    const r = await level(energies);
    expect(musicRests(prefixSums(energies), whole, gaps).rests.length).toBeGreaterThan(0);
    // No more than a rest is told by under what the same music asks of it without the rest (it was 11 dB more).
    const [under, asked] = [r, steady].map((x) => x.report.effects[0]!.gapRatioDb!);
    expect(under! - asked!).toBeLessThan(MUSIC_REST_DB);
    expect(r.report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    expect(r.report.bus.restsBelowMusicDb!).toBeLessThan(0);
    expect(r.report.ok).toBe(true);
  });

  it('without music, or under music well over it: its figures, and nothing said of rests', async () => {
    const none = await levelEffects({ ...base, cues: [bed()], meter: scripted({ bed: -20 }) });
    const loud = await level(lufs(() => -25));
    for (const r of [none, loud]) {
      expect(r.planned[0]).toMatchObject({ speechGainDb: -30, gapGainDb: -18 });
      expect(r.report.bus).not.toHaveProperty('restsBelowMusicDb');
      expect(r.report.ok).toBe(true);
    }
  });

  it('never above music that is quiet all through: a quiet cue is no rest', async () => {
    const r = await level(lufs(() => -55));
    expect(r.report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    expect(r.report.effects[0]!.speechRatioDb!).toBeGreaterThan(35);
    expect(r.report.ok).toBe(true);
  });

  it('each bed is lowered by what it is short itself, not by the worst of the story', async () => {
    // One bed in each stretch of words, each with its own music: 0.5 dB and 8 dB too quiet for it.
    const two = [bed({ id: 'one', endMs: 8000 }), bed({ id: 'two', startMs: 12_000 })];
    const cues = [{ ...whole[0]!, endMs: 8000 }, { ...whole[0]!, startMs: 12_000 }];
    const { planned, report } = await level(lufs((b) => (b < 100 ? -50.5 : -58)), { cues, beds: two });
    const [one, other] = planned.map((p) => -30 - p.speechGainDb);
    expect(one!).toBeGreaterThan(1);
    expect(one!).toBeLessThan(3);
    expect(other!).toBeGreaterThan(8);
    expect(other!).toBeLessThan(11);
    expect(report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    expect(report.ok).toBe(true);
  });

  it('two that sound together both come down; one far under the other is left where it is', async () => {
    const quiet = scripted({ one: -20, two: -80 });
    const music = { energies: lufs(() => -53), cues: whole, ducked: false };
    const together = await level(music.energies, { beds: [bed({ id: 'one' }), bed({ id: 'two' })] });
    expect(together.planned[0]!.speechGainDb).toBe(together.planned[1]!.speechGainDb);
    expect(together.report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    // The second as delivered is next to silent, and raised at most 12 dB: far under the first where the music is short.
    const apart = await levelEffects({ ...base, cues: [bed({ id: 'one' }), bed({ id: 'two' })], music, meter: quiet });
    expect(apart.planned[0]!.gapGainDb).toBeLessThan(-30);
    expect(apart.planned[1]!.speechGainDb).toBe(12);
    expect(apart.report.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
  });

  it('a rest is told by its own cue, and by its own kind of moment: the words, or the pauses between them', () => {
    const cues = [{ startMs: 0, endMs: 12_000, fadeInMs: 0, fadeOutMs: 0 }, { startMs: 12_000, endMs: DURATION, fadeInMs: 0, fadeOutMs: 0 }];
    // Set 12 dB lower under the words than in the pause (8-12 s), and the second cue 20 dB under the first: no rests.
    const steady = prefixSums(lufs((b) => (b < 80 ? -42 : b < 120 ? -30 : -62)));
    expect(musicRests(steady, cues, gaps)).toEqual({ held: musicWindows(cues), rests: [] });
    // The second cue drops by more than MUSIC_REST_DB for its last 4 s; by less, it is still held.
    const drop = (by: number) => musicRests(prefixSums(lufs((b) => (b < 80 ? -42 : b < 120 ? -30 : b < 160 ? -62 : -62 - by))), cues, gaps).rests;
    expect(drop(MUSIC_REST_DB - 0.5)).toEqual([]);
    expect(drop(20).length).toBeGreaterThan(0);
    expect(drop(20).every(([a]) => a >= 130)).toBe(true);
  });
});

describe('effects in the mix graph', () => {
  const fx = (o: Partial<PlannedEffect> = {}): PlannedEffect => ({ ...bed(), speechGainDb: -30, gapGainDb: -18, gaps: [{ startMs: 7950, endMs: 12_000 }], ...o });
  const knock = fx({ ...spot(), speechGainDb: -20, gapGainDb: -20, gaps: [] });
  const music: PlannedCue = { id: 'm', file: 'track.mp3', startMs: 0, endMs: 20_000, offsetMs: 0, fadeInMs: 1000, fadeOutMs: 1000, role: 'bed', speechGainDb: -24, gapGainDb: -14, gaps: [] };

  it('without effects the graph is exactly as before', () => {
    expect(mixGraph(20, [music], [0], [])).toBe(mixGraph(20, [music], [0]));
    expect(mixGraph(20)).toBe(mixGraph(20, [], [], []));
  });

  it('effects only: their own bus, ducked under the voice like the music, mixed in', () => {
    const graph = mixGraph(20, [], [], [fx(), knock]).split(';');
    expect(graph[0]).toBe('[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:20,asetpts=N/SR/TB,asplit=2[v][sx]');
    expect(graph[1]).toMatch(/^\[1:a\].*atrim=start=0:duration=20,.*apad=whole_dur=20\[e0\]$/);
    expect(graph[2]).toMatch(/^\[2:a\].*atrim=start=0:duration=1\.5,.*adelay=delays=4000:all=1,apad=whole_dur=20\[e1\]$/);
    expect(graph.slice(3)).toEqual([
      '[e0][e1]amix=inputs=2:normalize=0:duration=longest[x]',
      '[x][sx]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[xd]',
      '[v][xd]amix=inputs=2:normalize=0:duration=first[mix]',
    ]);
  });

  it('with music: the voice split three ways, each bus ducked with the same settings, the effects after the cues', () => {
    const graph = mixGraph(20, [music], [0], [knock]).split(';');
    expect(graph[0]).toMatch(/asplit=3\[v\]\[sc\]\[sx\]$/);
    expect(graph[1]).toMatch(/^\[1:a\].*\[c0\]$/);
    expect(graph[2]).toMatch(/^\[2:a\].*\[e0\]$/);
    expect(graph.slice(3)).toEqual([
      '[c0][sc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[md]',
      '[e0][sx]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[xd]',
      '[v][md][xd]amix=inputs=3:normalize=0:duration=first[mix]',
    ]);
    const args = renderMixArgs({ narration: 'n.wav', cues: [music], offsetsSec: [0], effects: [fx(), knock], durationSec: 20, gainDb: 1, truePeak: -1, out: 'o.m4a' });
    // A bed loops; a spot effect plays once.
    expect(args.slice(4, 16)).toEqual(['-i', 'n.wav', '-stream_loop', '-1', '-i', 'track.mp3', '-stream_loop', '-1', '-i', 'bed.wav', '-i', 'door.wav']);
  });

  it('music as heard (MUSIC-2): its bus mixed in without the duck; the effects keep theirs', () => {
    const plain = mixGraph(20, [music], [0], [], false).split(';');
    expect(plain[0]).toMatch(/asetpts=N\/SR\/TB\[v\]$/);
    expect(plain.slice(2)).toEqual(['[v][c0]amix=inputs=2:normalize=0:duration=first[mix]']);
    const both = mixGraph(20, [music], [0], [knock], false).split(';');
    expect(both[0]).toMatch(/asplit=2\[v\]\[sx\]$/);
    expect(both.slice(3)).toEqual(['[e0][sx]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[xd]', '[v][c0][xd]amix=inputs=3:normalize=0:duration=first[mix]']);
    const dry = { ...knock, unducked: true as const };
    const heard = mixGraph(20, [music], [0], [fx(), dry], false).split(';');
    expect(heard[0]).toMatch(/asplit=2\[v\]\[sx\]$/);
    expect(heard.slice(4)).toEqual(['[e0][sx]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[xd]', '[v][c0][xd][e1]amix=inputs=4:normalize=0:duration=first[mix]']);
    // Ducked is the default, the graph as before; the mix arguments carry the choice through.
    expect(mixGraph(20, [music], [0], [knock])).toBe(mixGraph(20, [music], [0], [knock], true));
    const args = renderMixArgs({ narration: 'n.wav', cues: [music], offsetsSec: [0], durationSec: 20, gainDb: 1, truePeak: -1, out: 'o.m4a', musicDucked: false });
    expect(args[args.indexOf('-filter_complex') + 1]).not.toContain('sidechaincompress');
    expect(renderMixArgs({ narration: 'n.wav', cues: [music], offsetsSec: [0], durationSec: 20, gainDb: 1, truePeak: -1, out: 'o.m4a' })[args.indexOf('-filter_complex') + 1]).toContain('[c0][sc]sidechaincompress');
  });

  it('as heard: the beds on the ducked bus, the spot effects mixed in without the duck', () => {
    const dry = { ...knock, unducked: true as const };
    const graph = mixGraph(20, [music], [0], [fx(), dry, { ...dry, id: 'bell', file: 'bell.wav' }]).split(';');
    expect(graph[0]).toMatch(/asplit=3\[v\]\[sc\]\[sx\]$/);
    expect(graph[1]).toMatch(/^\[1:a\].*\[c0\]$/);
    expect(graph[2]).toMatch(/^\[2:a\].*\[e0\]$/);
    expect(graph[3]).toMatch(/^\[3:a\].*\[e1\]$/);
    expect(graph[4]).toMatch(/^\[4:a\].*\[e2\]$/);
    expect(graph.slice(5)).toEqual([
      '[e1][e2]amix=inputs=2:normalize=0:duration=longest[y]',
      '[c0][sc]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[md]',
      '[e0][sx]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[xd]',
      '[v][md][xd][y]amix=inputs=4:normalize=0:duration=first[mix]',
    ]);
    // Only spot effects, no music: nothing is ducked, the voice is not split.
    const only = mixGraph(20, [], [], [dry]).split(';');
    expect(only[0]).toMatch(/asetpts=N\/SR\/TB\[v\]$/);
    expect(only.slice(2)).toEqual(['[v][e0]amix=inputs=2:normalize=0:duration=first[mix]']);
    expect(only.join(';')).not.toContain('sidechaincompress');
    // A graph with no unducked effect is exactly the one before.
    expect(mixGraph(20, [music], [0], [fx(), knock])).toBe(mixGraph(20, [music], [0], [fx(), { ...knock }]));
  });

  it('meters an effect alone from the block its start falls in', () => {
    expect(effectPcmArgs(knock).slice(0, 6)).toEqual(['-hide_banner', '-v', 'error', '-i', 'door.wav', '-filter_complex']);
    expect(effectPcmArgs(fx()).slice(3, 8)).toEqual(['-stream_loop', '-1', '-i', 'bed.wav', '-filter_complex']);
    expect(effectPcmArgs(fx({ startMs: 4050, endMs: 6000 }))[8]).toMatch(/adelay=delays=50:all=1,apad=whole_dur=2\[out\]$/);
  });
});
