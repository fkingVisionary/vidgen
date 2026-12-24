import { describe, expect, it } from 'vitest';
import {
  BLOCK_SAMPLES,
  BlockMeter,
  correctGains,
  cueGains,
  cueRatios,
  energyToLufs,
  gapsFromWords,
  gatedLufs,
  median,
  MUSIC_LEVEL_RULE,
  MUSIC_ROLE_TARGETS,
  musicRoleTargets,
  parseSilences,
  prefixSums,
  ratiosPass,
  regionWindows,
  SAMPLE_RATE,
  speechFromGaps,
  speechRatioMiddle,
  speechSpread,
  speechStretches,
  SPREAD_RULE,
  voiceLevelLufs,
  windowLufs,
} from './loudness.ts';

/** Interleaved stereo sine, both channels. */
const sine = (hz: number, amp: number, sec: number) => {
  const n = Math.round(sec * SAMPLE_RATE);
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) out[2 * i] = out[2 * i + 1] = amp * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE);
  return out;
};

/** Block energies giving a constant loudness per block. */
const blocks = (lufs: (i: number) => number, n: number) => Float64Array.from({ length: n }, (_, i) => (Number.isFinite(lufs(i)) ? 10 ** ((lufs(i) + 0.691) / 10) : 0));

describe('K-weighted block meter', () => {
  it('reads a 1 kHz stereo sine at its BS.1770 loudness, in 100 ms blocks, across chunk borders', () => {
    const m = new BlockMeter();
    const s = sine(997, 0.5, 2);
    m.push(s.subarray(0, 12_345 * 2));
    m.push(s.subarray(12_345 * 2));
    const e = m.energies();
    expect(e.length).toBe(20);
    expect(BLOCK_SAMPLES).toBe(4800);
    // Full scale on both channels ≈ 0 LUFS; half amplitude ≈ −6.02 (filter settling in the first block aside).
    const p = prefixSums(e);
    expect(windowLufs(p, 1, 20)).toBeCloseTo(-6.02, 1);
    expect(energyToLufs(0)).toBe(-Infinity);
  });

  it('weights lows down and highs up (the K curve)', () => {
    const level = (hz: number) => {
      const m = new BlockMeter();
      m.push(sine(hz, 0.5, 1));
      return windowLufs(prefixSums(m.energies()), 2, 10);
    };
    expect(level(30)).toBeLessThan(level(997) - 1);
    expect(level(4000)).toBeGreaterThan(level(997) + 2);
  });

  it('averages windows and treats blocks past the end as silence', () => {
    const p = prefixSums(blocks(() => -20, 10));
    expect(windowLufs(p, 0, 10)).toBeCloseTo(-20, 6);
    expect(windowLufs(p, 0, 20)).toBeCloseTo(-20 - 10 * Math.log10(2), 6);
    expect(windowLufs(p, 5, 5)).toBe(-Infinity);
  });
});

describe('speech and gaps', () => {
  it('finds gaps longer than 1.5 s from word timings, leading and trailing silence included', () => {
    const words = [
      { startMs: 2000, endMs: 2400 },
      { startMs: 2500, endMs: 3000 },
      { startMs: 4400, endMs: 5000 }, // 1.4 s pause: still speech
      { startMs: 7000, endMs: 7500 }, // 2 s pause: a gap
    ];
    const gaps = gapsFromWords(words, 10_000);
    expect(gaps).toEqual([
      { startMs: 0, endMs: 2000 },
      { startMs: 5000, endMs: 7000 },
      { startMs: 7500, endMs: 10_000 },
    ]);
    expect(speechFromGaps(gaps, 10_000)).toEqual([
      { startMs: 2000, endMs: 5000 },
      { startMs: 7000, endMs: 7500 },
    ]);
    expect(gapsFromWords([], 1000)).toEqual([]);
    expect(gapsFromWords([], 4000)).toEqual([{ startMs: 0, endMs: 4000 }]);
  });

  it('a pause of exactly 1.5 s is a gap (the figure is where a gap begins), one a millisecond shorter is speech', () => {
    // The presenter's take ends on its last word and the segment leaves 1500 ms for the sting: that tail is a gap.
    expect(gapsFromWords([{ startMs: 400, endMs: 4000 }], 5500)).toEqual([{ startMs: 4000, endMs: 5500 }]);
    expect(gapsFromWords([{ startMs: 400, endMs: 4000 }], 5499)).toEqual([]);
    // Likewise before the first word and between two words.
    expect(gapsFromWords([{ startMs: 1500, endMs: 2000 }, { startMs: 3500, endMs: 4000 }], 4100)).toEqual([
      { startMs: 0, endMs: 1500 },
      { startMs: 2000, endMs: 3500 },
    ]);
    expect(gapsFromWords([{ startMs: 1499, endMs: 2000 }, { startMs: 3499, endMs: 4000 }], 4100)).toEqual([]);
  });

  it('cuts speech into stretches of about 3 s, none from a run under 1.5 s', () => {
    expect(SPREAD_RULE).toEqual({ stretchMs: 3000, minMs: 1500, gateDb: 10, minBlocks: 5, apartDb: 3 });
    expect(speechStretches([{ startMs: 1000, endMs: 10_000 }])).toEqual([
      { startMs: 1000, endMs: 4000 },
      { startMs: 4000, endMs: 7000 },
      { startMs: 7000, endMs: 10_000 },
    ]);
    // 7.4 s: two stretches of 3.7 s; 4.4 s: one; 1.4 s: none.
    expect(speechStretches([{ startMs: 0, endMs: 7400 }, { startMs: 10_000, endMs: 14_400 }, { startMs: 20_000, endMs: 21_400 }])).toEqual([
      { startMs: 0, endMs: 3700 },
      { startMs: 3700, endMs: 7400 },
      { startMs: 10_000, endMs: 14_400 },
    ]);
  });

  it("reads a stretch's loudness without its pauses, and nothing from one with too little left", () => {
    // 3 s at −20 LUFS with a second of near silence in it: the pause does not pull the figure down.
    const p = prefixSums(blocks((i) => (i >= 10 && i < 20 ? -60 : -20), 30));
    expect(windowLufs(p, 0, 30)).toBeCloseTo(-21.76, 1);
    expect(gatedLufs(p, { startMs: 0, endMs: 3000 })).toBeCloseTo(-20, 6);
    // Silence, or four blocks of sound: not a level.
    expect(gatedLufs(prefixSums(blocks(() => -Infinity, 30)), { startMs: 0, endMs: 3000 })).toBe(-Infinity);
    expect(gatedLufs(prefixSums(blocks((i) => (i < 4 ? -20 : -Infinity), 30)), { startMs: 0, endMs: 3000 })).toBe(-Infinity);
    expect(gatedLufs(prefixSums(blocks((i) => (i < 5 ? -20 : -Infinity), 30)), { startMs: 0, endMs: 3000 })).toBeCloseTo(-20, 6);
  });

  it('says how even the narration is: two takes 6 dB apart are read 6 dB apart', () => {
    const speech = [{ startMs: 0, endMs: 30_000 }];
    // Ten stretches: seven at −20, one take 6 dB down (two stretches), one stretch 2 dB up.
    const level = (i: number) => (i >= 90 && i < 150 ? -26 : i >= 270 ? -18 : -20);
    expect(speechSpread(prefixSums(blocks(level, 300)), speech)).toEqual({ stretches: 10, middleLufs: -20, quietestDb: 6, loudestDb: 2, apart: 2 });
    // An even narration: nothing apart. Its pauses change nothing.
    expect(speechSpread(prefixSums(blocks((i) => (i % 10 === 0 ? -70 : -20), 300)), speech)).toEqual({ stretches: 10, middleLufs: -20, quietestDb: 0, loudestDb: 0, apart: 0 });
    // Exactly 3 dB from the middle is not apart; no speech, or silence: nothing to say.
    expect(speechSpread(prefixSums(blocks((i) => (i < 30 ? -23 : -20), 300)), speech)).toMatchObject({ quietestDb: 3, apart: 0 });
    expect(speechSpread(prefixSums(blocks(() => -20, 300)), [])).toBeNull();
    expect(speechSpread(prefixSums(blocks(() => -Infinity, 300)), speech)).toBeNull();
  });

  it('parses silencedetect, an open silence running to the end', () => {
    const log = `[silencedetect @ 0x1] silence_start: 3.5\n[silencedetect @ 0x1] silence_end: 6.25 | silence_duration: 2.75\n[silencedetect @ 0x1] silence_start: 9.1\n`;
    expect(parseSilences(log, 12_000)).toEqual([
      { startMs: 3500, endMs: 6250 },
      { startMs: 9100, endMs: 12_000 },
    ]);
  });

  it('reads the times silencedetect prints in exponent form (%.6g), so a silence from the first samples is found', () => {
    // Recorded from ffmpeg 6.1.1: two loud samples, silence to 3 s, a tone, silence again from 6 s to the end (8 s).
    const log = [
      '[silencedetect @ 0x5582845b2cc0] silence_start: 4.16667e-05',
      '[silencedetect @ 0x5582845b2cc0] silence_end: 3.00002 | silence_duration: 2.99998',
      '[silencedetect @ 0x5582845b2cc0] silence_start: 6',
      '[silencedetect @ 0x5582845b2cc0] silence_end: 8 | silence_duration: 2',
      '',
    ].join('\n');
    expect(parseSilences(log, 8000)).toEqual([
      { startMs: 0, endMs: 3000 },
      { startMs: 6000, endMs: 8000 },
    ]);
    // Exponents either way and in either case, and a negative start (clamped to 0).
    expect(parseSilences('silence_start: -2.1e-02\nsilence_end: 1.5E+00 | silence_duration: 1.521\nsilence_start: 1e1\n', 12_000)).toEqual([
      { startMs: 0, endMs: 1500 },
      { startMs: 10_000, endMs: 12_000 },
    ]);
  });

  it('drops a span that does not end after it starts', () => {
    expect(parseSilences('silence_start: 5\nsilence_end: 4.9 | silence_duration: -0.1\nsilence_start: 7\nsilence_end: 7 | silence_duration: 0\n', 10_000)).toEqual([]);
    // An open silence starting at or after the end of the timeline is nothing.
    expect(parseSilences('silence_start: 10\n', 10_000)).toEqual([]);
  });
});

describe('windows and ratios', () => {
  it('slides 3 s windows inside a region where they touch the cue; a short region is one window', () => {
    expect(regionWindows({ startMs: 0, endMs: 2000 }, { startMs: 500, endMs: 900 })).toEqual([[0, 20]]);
    const w = regionWindows({ startMs: 0, endMs: 10_000 }, { startMs: 6000, endMs: 7000 });
    expect(w[0]).toEqual([31, 61]);
    expect(w.at(-1)).toEqual([69, 99]);
    expect(w.every(([a, b]) => b - a === 30)).toBe(true);
    expect(regionWindows({ startMs: 0, endMs: 2000 }, { startMs: 3000, endMs: 4000 })).toEqual([]);
  });

  // Timeline 10 s: speech 0–4 s and 7–10 s (voice −20 LUFS), gap 4–7 s.
  const speech = [
    { startMs: 0, endMs: 4000 },
    { startMs: 7000, endMs: 10_000 },
  ];
  const gaps = [{ startMs: 4000, endMs: 7000 }];
  const voice = prefixSums(blocks((i) => (i >= 40 && i < 70 ? -Infinity : -20), 100));

  it('takes the voice level over speech only', () => {
    expect(voiceLevelLufs(voice, speech)).toBeCloseTo(-20, 6);
    expect(voiceLevelLufs(prefixSums(new Float64Array(100)), speech)).toBeNull();
  });

  it('measures the smallest margin under speech and in gaps', () => {
    // Music −30 under speech, −15 in the gap (louder than the voice: a negative margin).
    const music = prefixSums(blocks((i) => (i >= 40 && i < 70 ? -15 : -30), 100));
    const r = cueRatios(voice, music, -20, speech, gaps, { startMs: 0, endMs: 10_000 });
    expect(r.speechRatioDb).toBeCloseTo(10, 6);
    expect(r.gapRatioDb).toBeCloseTo(-5, 6);
    expect(ratiosPass(r)).toBe(false);
    // A cue only in the gap has no speech ratio; a silent cue has none at all.
    expect(cueRatios(voice, music, -20, speech, gaps, { startMs: 4500, endMs: 6500 }).speechRatioDb).toBeNull();
    expect(cueRatios(voice, prefixSums(new Float64Array(100)), -20, speech, gaps, { startMs: 0, endMs: 10_000 })).toEqual({ speechRatioDb: null, gapRatioDb: null });
  });

  it('reads the middle of the music under the voice beside its loudest (information: a track that swells)', () => {
    // Speech 0–20 s at −20 LUFS. The music swells: −60 for 12 s, then −42 for 8 s. Its loudest 3 s window sets its gain.
    const all = [{ startMs: 0, endMs: 20_000 }];
    const v = prefixSums(blocks(() => -20, 200));
    const swell = prefixSums(blocks((i) => (i < 120 ? -60 : -42), 200));
    const whole = { startMs: 0, endMs: 20_000 };
    expect(cueRatios(v, swell, -20, all, [], whole).speechRatioDb).toBeCloseTo(22, 6);
    expect(speechRatioMiddle(v, swell, -20, all, whole)).toBeCloseTo(40, 6);
    // A steady track: the middle is its loudest. No music under speech: nothing to say.
    expect(speechRatioMiddle(v, prefixSums(blocks(() => -42, 200)), -20, all, whole)).toBeCloseTo(22, 6);
    expect(speechRatioMiddle(v, prefixSums(new Float64Array(200)), -20, all, whole)).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });

  it('sets gains to the role targets, never louder under speech than in gaps, within the ceiling', () => {
    const raw = { speechRatioDb: 10, gapRatioDb: 5 };
    expect(cueGains(raw, 'bed')).toEqual({ speechGainDb: -14, gapGainDb: -9 });
    expect(cueGains(raw, 'feature')).toEqual({ speechGainDb: -11, gapGainDb: -4 });
    expect(cueGains({ speechRatioDb: 10, gapRatioDb: 30 }, 'bed', -20)).toEqual({ speechGainDb: -20, gapGainDb: -20 });
    expect(cueGains({ speechRatioDb: 40, gapRatioDb: 5 }, 'bed')).toEqual({ speechGainDb: -9, gapGainDb: -9 });
    expect(cueGains({ speechRatioDb: null, gapRatioDb: 20 }, 'feature')).toEqual({ speechGainDb: 11, gapGainDb: 11 });
    // Applying the gains to the raw ratios lands on the targets, which keep the rule.
    const g = cueGains(raw, 'feature');
    expect(ratiosPass({ speechRatioDb: raw.speechRatioDb - g.speechGainDb, gapRatioDb: raw.gapRatioDb - g.gapGainDb })).toBe(true);
  });

  it("moves the role targets with another rule (a guide's figures, MUSIC-2), each keeping its margin inside it", () => {
    expect(musicRoleTargets()).toEqual(MUSIC_ROLE_TARGETS);
    expect(musicRoleTargets({ speechDb: 18, gapDb: 8 })).toEqual({ bed: { speechDb: 22, gapDb: 14 }, feature: { speechDb: 19, gapDb: 9 } });
    // The bed 2 dB louder under speech than under the mixer's own rule; its gap level as it was.
    const raw = { speechRatioDb: 10, gapRatioDb: 5 };
    expect(cueGains(raw, 'bed', undefined, musicRoleTargets({ speechDb: 18, gapDb: 8 }).bed)).toEqual({ speechGainDb: -12, gapGainDb: -9 });
    expect(cueGains(raw, 'bed', undefined, musicRoleTargets().bed)).toEqual(cueGains(raw, 'bed'));
    // A rule of 18 passes what the mixer's own 20 does not.
    expect(ratiosPass({ speechRatioDb: 19, gapRatioDb: 9 }, { speechDb: 18, gapDb: 8 })).toBe(true);
    expect(ratiosPass({ speechRatioDb: 19, gapRatioDb: 9 })).toBe(false);
  });

  it('lowers a cue that still breaks the rule by the shortfall plus a margin', () => {
    expect(correctGains({ speechGainDb: -20, gapGainDb: -10 }, { speechRatioDb: 19, gapRatioDb: 9 })).toEqual({ speechGainDb: -21.5, gapGainDb: -10 });
    expect(correctGains({ speechGainDb: -20, gapGainDb: -10 }, { speechRatioDb: 25, gapRatioDb: 6 })).toEqual({ speechGainDb: -20, gapGainDb: -12.5 });
    expect(MUSIC_LEVEL_RULE).toMatchObject({ speechDb: 20, gapDb: 8, gapMinMs: 1500 });
  });
});
