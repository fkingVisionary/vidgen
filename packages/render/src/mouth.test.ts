import { decodeMouthLevels, encodeMouthLevels, MOUTH_LEVEL, RenderPresenterParams, presenterMascotFilesIn } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BlockMeter, SAMPLE_RATE } from './loudness.ts';
import { frameEnergies, MOUTH_RULE, mouthLevels, type MouthTimings, shiftTimings, timedMouthLevels } from './mouth.ts';

/**
 * The presenter's lip-sync: a narration loudness envelope (and its timings,
 * when it has them) → closed / half / open per frame, rest without speech.
 * Each rule of MOUTH_RULE has a test; the numbers are read from the rule.
 */

const { closed: CLOSED, half: HALF, open: OPEN, rest: R } = MOUTH_LEVEL;
const FRAME_MS = 1000 / 30;
const RULE = MOUTH_RULE;
const LEAD = RULE.leadFrames;
const HOLD = RULE.minHoldFrames;

/** An envelope of one block per frame from per-frame amplitudes (RMS, full scale 1). */
const envelope = (amps: number[]) => ({ energies: amps.map((a) => a * a), blockMs: FRAME_MS });
const silence = (n: number) => new Array<number>(n).fill(0);
const steady = (n: number, a: number) => new Array<number>(n).fill(a);

/** Runs of equal levels: [level, start, length][]. */
const runs = (levels: ArrayLike<number>) => {
  const out: [number, number, number][] = [];
  for (let f = 0; f < levels.length; f++) {
    const last = out[out.length - 1];
    if (last && last[0] === levels[f]) last[2]++;
    else out.push([levels[f]!, f, 1]);
  }
  return out;
};
/** The levels of frames [a, b). */
const at = (levels: Uint8Array, a: number, b: number) => [...levels.slice(a, b)];
const all = (levels: Uint8Array, a: number, b: number, level: number) => at(levels, a, b).every((l) => l === level);

/** Syllables at 4.5 Hz between pauses: speech-like amplitudes per frame, peak `peak`. */
const speechLike = (frames: number, peak: number, pauses: [number, number][] = []) =>
  Array.from({ length: frames }, (_, f) => {
    if (pauses.some(([a, b]) => f >= a && f < b)) return 0;
    const syllable = Math.max(0, Math.sin((2 * Math.PI * 4.5 * f) / 30));
    const stress = 0.6 + 0.4 * Math.abs(Math.sin((2 * Math.PI * 0.7 * f) / 30));
    return peak * (0.1 + syllable * stress);
  });

/** A seeded generator (xorshift), for reproducible noisy speech. */
const random = (seed: number) => () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return ((seed >>> 0) % 1_000_000) / 1_000_000;
};
/** Syllables of random length and loudness, with random dips and pauses, after and before silence. */
const noisySpeech = (seed: number, syllables: number) => {
  const rnd = random(seed);
  const amps = silence(12);
  for (let i = 0; i < syllables; i++) {
    const len = 3 + Math.floor(rnd() * 6);
    const peak = 0.2 + rnd() * 0.8;
    for (let k = 0; k < len; k++) amps.push(peak * (0.6 + 0.4 * Math.sin((Math.PI * (k + 0.5)) / len)) * (0.85 + 0.3 * rnd()));
    const gap = rnd() < 0.15 ? 4 + Math.floor(rnd() * 30) : Math.floor(rnd() * 3);
    for (let k = 0; k < gap; k++) amps.push(rnd() < 0.5 ? 0 : 0.02 * rnd());
  }
  return [...amps, ...silence(12)];
};

/** Plateau syllables: each `len` frames at its amplitude, `dip` frames at `between` after it. */
const syllables = (levels: number[], len: number, between: number, dip = 2) => {
  const out: number[] = [];
  const starts: number[] = [];
  for (const a of levels) {
    starts.push(out.length);
    out.push(...steady(len, a), ...steady(dip, between));
  }
  return { amps: out.slice(0, out.length - dip), starts };
};

/** Character timings for words laid end to end from `startMs`, each letter `letterMs` long, words joined without a gap. */
const timed = (text: string, startMs: number, letterMs: number): MouthTimings & { words: { word: string; startMs: number; endMs: number }[] } => {
  const words: { word: string; startMs: number; endMs: number }[] = [];
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let clock = startMs;
  for (const token of text.split(' ')) {
    if (chars.length) {
      chars.push(' ');
      starts.push(clock);
      ends.push(clock);
    }
    if (token.startsWith('[')) {
      // Markup takes no time.
      for (const ch of token) {
        chars.push(ch);
        starts.push(clock);
        ends.push(clock);
      }
      continue;
    }
    words.push({ word: token, startMs: clock, endMs: clock + token.length * letterMs });
    for (const ch of token) {
      chars.push(ch);
      starts.push(clock);
      clock += letterMs;
      ends.push(clock);
    }
  }
  return { words, characters: { chars, startMs: starts, endMs: ends } };
};
/** The frames (before the lead) whose centre lies in a letter's time. */
const letterFrames = (t: ReturnType<typeof timed>, index: number) => {
  const c = t.characters!;
  const out: number[] = [];
  for (let f = 0; f * FRAME_MS < c.endMs[index]!; f++) if ((f + 0.5) * FRAME_MS >= c.startMs[index]! && (f + 0.5) * FRAME_MS < c.endMs[index]!) out.push(f);
  return out;
};

describe('mouthLevels: rest outside speech', () => {
  it('is rest throughout silence', () => {
    expect([...mouthLevels(envelope(silence(30)), 30)]).toEqual(silence(30).fill(R));
    expect([...mouthLevels(envelope(steady(30, 1e-5)), 30)]).toEqual(silence(30).fill(R));
    expect([...mouthLevels({ energies: [], blockMs: 100 }, 12)]).toEqual(silence(12).fill(R));
  });

  it('rests before the first word and after the last, closing for edgeFrames on each side; a pause shorter than restAfterFrames is a closed mouth, a longer one rest', () => {
    const short = RULE.restAfterFrames - 1;
    const long = RULE.restAfterFrames + 2 * RULE.edgeFrames + 6;
    const amps = [...silence(20), ...steady(30, 0.5), ...silence(short), ...steady(30, 0.5), ...silence(long), ...steady(30, 0.5), ...silence(20)];
    const levels = mouthLevels(envelope(amps), amps.length);
    // The first stretch: talking from edgeFrames before its first voiced frame (the mouth leads by LEAD).
    const s1 = 20;
    expect(all(levels, 0, s1 - RULE.edgeFrames - LEAD, R)).toBe(true);
    expect(all(levels, s1 - RULE.edgeFrames - LEAD, s1 - LEAD, CLOSED)).toBe(true);
    expect(levels[s1 - LEAD]).not.toBe(R);
    // The short pause is closed throughout (no rest inside it).
    const p1 = s1 + 30;
    expect(all(levels, p1 - LEAD, p1 + short - LEAD, CLOSED)).toBe(true);
    // The long pause: closed edges, rest between.
    const p2 = p1 + short + 30;
    expect(all(levels, p2 - LEAD, p2 + RULE.edgeFrames - LEAD, CLOSED)).toBe(true);
    expect(all(levels, p2 + RULE.edgeFrames - LEAD, p2 + long - RULE.edgeFrames - LEAD, R)).toBe(true);
    expect(all(levels, p2 + long - RULE.edgeFrames - LEAD, p2 + long - LEAD, CLOSED)).toBe(true);
    // After the last word.
    const end = p2 + long + 30;
    expect(all(levels, end - LEAD, end + RULE.edgeFrames - LEAD, CLOSED)).toBe(true);
    expect(all(levels, end + RULE.edgeFrames - LEAD, amps.length, R)).toBe(true);
  });

  it('ignores a blip shorter than the minimum hold', () => {
    const amps = silence(30);
    for (let f = 12; f < 12 + HOLD - 1; f++) amps[f] = 0.5;
    expect([...mouthLevels(envelope(amps), 30)]).toEqual(silence(30).fill(R));
  });
});

describe('mouthLevels: restraint', () => {
  it(`holds every state at least minHoldFrames (${HOLD}): no chatter, on any speech`, () => {
    const cases = [
      speechLike(150, 0.3, [[50, 54], [80, 95]]),
      // Hovering at the thresholds, frame by frame.
      [...silence(10), ...steady(40, 0.5), ...Array.from({ length: 60 }, (_, f) => 0.5 * (f % 2 ? RULE.openPeak + 0.03 : RULE.closeBelow - 0.03)), ...silence(10)],
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((seed) => noisySpeech(seed, 40)),
    ];
    for (const [i, amps] of cases.entries()) {
      const levels = mouthLevels(envelope(amps), amps.length);
      expect(levels.every((l) => l <= R)).toBe(true);
      const talking = runs(levels).filter(([l]) => l !== R);
      expect(talking.length, `case ${i}`).toBeGreaterThan(0);
      for (const [l, start, n] of talking) expect(n, `case ${i}: level ${l} at frame ${start}`).toBeGreaterThanOrEqual(HOLD);
    }
  });

  it('opens only on clear peaks: a syllable under openPeak of the reference never opens, a louder one opens for at most maxOpenFrames', () => {
    // 3 loud syllables among 17 softer ones; the loud ones are the top 10% of the frames, so they are the reference.
    const pattern = [0.8, 0.8, 0.8, 1.2, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 1.2, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 1.2, 0.8, 0.8];
    const { amps, starts } = syllables(pattern, 6, 0.35);
    const lead = silence(10);
    const all_ = [...lead, ...amps, ...silence(20)];
    const levels = mouthLevels(envelope(all_), all_.length);
    const opened = (i: number) => at(levels, lead.length + starts[i]! - LEAD, lead.length + starts[i]! + 6 - LEAD).filter((l) => l === OPEN).length;
    pattern.forEach((a, i) => {
      if (a < 1.2) expect(opened(i), `soft syllable ${i}`).toBe(0);
      else expect(opened(i), `loud syllable ${i}`).toBeGreaterThanOrEqual(HOLD);
    });
    for (const [l, , n] of runs(levels)) if (l === OPEN) expect(n).toBeLessThanOrEqual(RULE.maxOpenFrames);
    // Half is the common state.
    const talking = at(levels, 0, levels.length).filter((l) => l !== R);
    expect(talking.filter((l) => l === HALF).length).toBeGreaterThan(talking.length / 2);
    // The soft syllables reach 0.8 / 1.2 of the reference: over a peak threshold of 0.6 they would open too; over 1.01 nothing does.
    expect(pattern.every((_, i) => i === 0 || at(mouthLevels(envelope(all_), all_.length, { ...RULE, openPeak: 0.6 }), 0, all_.length).includes(OPEN))).toBe(true);
    expect(mouthLevels(envelope(all_), all_.length, { ...RULE, openPeak: 1.01 }).includes(OPEN)).toBe(false);
  });

  it('closes at a pause and at a dip of closeMinFrames or more, not at a shorter dip', () => {
    const quiet = 0.5 * (RULE.closeBelow - 0.05);
    const amps = [...silence(10), ...steady(20, 0.5), ...steady(RULE.closeMinFrames - 1, quiet), ...steady(20, 0.5), ...steady(RULE.closeMinFrames, quiet), ...steady(20, 0.5), ...silence(6), ...steady(20, 0.5), ...silence(30)];
    const levels = mouthLevels(envelope(amps), amps.length);
    const short = 30;
    const long = short + RULE.closeMinFrames - 1 + 20;
    const pause = long + RULE.closeMinFrames + 20;
    expect(at(levels, short - LEAD, short + RULE.closeMinFrames - 1 - LEAD)).not.toContain(CLOSED);
    expect(all(levels, long - LEAD, long + RULE.closeMinFrames - LEAD, CLOSED)).toBe(true);
    expect(all(levels, pause - LEAD, pause + 6 - LEAD, CLOSED)).toBe(true);
  });

  it('reads the speech relative to its own level: a louder narration gives the same mouth', () => {
    const amps = speechLike(150, 0.05, [[60, 75]]);
    const quiet = mouthLevels(envelope(amps), 150);
    const loud = mouthLevels(envelope(amps.map((a) => a * 10)), 150);
    expect([...loud]).toEqual([...quiet]);
  });

  it('leads the sound by leadFrames', () => {
    const amps = noisySpeech(11, 30);
    const now = mouthLevels(envelope(amps), amps.length, { ...RULE, leadFrames: 0 });
    const led = mouthLevels(envelope(amps), amps.length);
    expect([...led.slice(0, -LEAD)]).toEqual([...now.slice(LEAD)]);
  });

  it('resamples coarser blocks onto the frame clock', () => {
    // 100 ms blocks (BlockMeter's default): 0.3 s silence, 0.6 s loud, silence.
    const energies = [0, 0, 0, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0, 0, 0];
    expect([...frameEnergies({ energies, blockMs: 100 }, 6, 30)]).toEqual([0, 0, 0, 0, 0, 0]);
    const per = frameEnergies({ energies, blockMs: 100 }, 36, 30);
    expect(per[9]).toBeCloseTo(0.25, 9);
    expect(per[26]).toBeCloseTo(0.25, 9);
    expect(per[27]).toBe(0);
    const levels = mouthLevels({ energies, blockMs: 100 }, 36);
    expect(levels[9 - RULE.edgeFrames - LEAD - 1]).toBe(R);
    expect(levels[9 - LEAD]).not.toBe(R);
    expect(levels.slice(9 - LEAD, 27 - LEAD).includes(OPEN)).toBe(true);
    expect(levels[35]).toBe(R);
  });

  it('meters a PCM narration one block per frame and fits a presenter spec', () => {
    // 2 s of 48 kHz stereo: a 220 Hz tone in syllable bursts after 0.5 s of silence.
    const seconds = 2;
    const samples = new Float32Array(SAMPLE_RATE * seconds * 2);
    for (let i = 0; i < SAMPLE_RATE * seconds; i++) {
      const t = i / SAMPLE_RATE;
      const gate = t < 0.5 ? 0 : Math.max(0, Math.sin(2 * Math.PI * 4 * t));
      const v = 0.3 * gate * Math.sin(2 * Math.PI * 220 * t);
      samples[2 * i] = v;
      samples[2 * i + 1] = v;
    }
    const meter = new BlockMeter(RULE.blockSamples);
    meter.push(samples);
    const energies = meter.energies();
    expect(energies.length).toBe(60);
    const levels = mouthLevels({ energies, blockMs: FRAME_MS }, 60);
    expect(all(levels, 0, 15 - RULE.edgeFrames - LEAD, R)).toBe(true);
    // Half through each burst, closed between them; the bursts are all alike, so none is a clear peak to open on.
    expect(levels.slice(15).includes(HALF)).toBe(true);
    expect(levels.slice(15).includes(CLOSED)).toBe(true);
    expect(levels.includes(OPEN)).toBe(false);
    const encoded = encodeMouthLevels(levels);
    expect([...decodeMouthLevels(encoded)]).toEqual([...levels]);
    const params = RenderPresenterParams.safeParse({
      backdrop: { image: 'studio.png', darken: 0, blurPx: 0 },
      placement: 'left',
      scale: 1,
      mascot: presenterMascotFilesIn('mascot'),
      track: [{ fromMs: 0, expression: 'default', pose: 'presenting' }],
      mouth: { fps: 30, levels: encoded },
    });
    expect(params.success).toBe(true);
  });
});

describe('timedMouthLevels: shapes from the narration timings', () => {
  it('closes at a gap between words where the voice drops, however short; a dip inside a word leaves the mouth half open', () => {
    // Steady speech with three short dips: one at the join of two words, one and two frames inside a word.
    const dip = 0.5 * (RULE.closeBelow - 0.05);
    const amps = [...silence(10), ...steady(60, 0.5), ...silence(20)];
    const join = 25;
    const inWord1 = 40;
    const inWord2 = 52;
    amps[join] = dip;
    amps[inWord1] = dip;
    amps[inWord2] = dip;
    amps[inWord2 + 1] = dip;
    const words = [
      { word: 'first', startMs: 10 * FRAME_MS, endMs: (join + 0.5) * FRAME_MS },
      { word: 'second', startMs: (join + 0.5) * FRAME_MS, endMs: 70 * FRAME_MS },
    ];
    const timedLevels = timedMouthLevels(envelope(amps), { words }, amps.length);
    const loud = mouthLevels(envelope(amps), amps.length);
    // The join closes, held the minimum.
    const closedAtJoin = runs(timedLevels).find(([l, s, n]) => l === CLOSED && s <= join - LEAD && s + n > join - LEAD);
    expect(closedAtJoin).toBeDefined();
    expect(closedAtJoin![2]).toBeGreaterThanOrEqual(HOLD);
    expect(loud[join - LEAD]).not.toBe(CLOSED);
    // Inside the word: neither dip closes the mouth; loudness alone closes the two-frame one.
    expect(at(timedLevels, inWord1 - 1 - LEAD, inWord2 + 3 - LEAD)).not.toContain(CLOSED);
    expect(loud[inWord2 - LEAD]).toBe(CLOSED);
  });

  it('closes on the bilabials of the character timings (m, b, p), not on a silent letter or a tag', () => {
    // Steady voiced speech: loudness alone never closes the mouth here.
    const say = (text: string) => {
      const t = timed(text, 20 * FRAME_MS, 70);
      const end = Math.ceil(t.words[t.words.length - 1]!.endMs / FRAME_MS);
      const amps = [...silence(20), ...steady(end - 20, 0.5), ...silence(20)];
      return { t, end, amps, levels: timedMouthLevels(envelope(amps), t, amps.length) };
    };
    const maybe = say('maybe');
    const chars = maybe.t.characters!.chars;
    const closedOn = (i: number) => letterFrames(maybe.t, i).some((f) => maybe.levels[f - LEAD] === CLOSED);
    expect(closedOn(chars.indexOf('m'))).toBe(true);
    expect(closedOn(chars.indexOf('b'))).toBe(true);
    for (const [l, , n] of runs(maybe.levels)) if (l !== R) expect(n).toBeGreaterThanOrEqual(HOLD);
    // Without the characters, no closure inside the word.
    const wordsOnly = timedMouthLevels(envelope(maybe.amps), { words: maybe.t.words }, maybe.amps.length);
    expect(at(wordsOnly, 20 + RULE.edgeFrames, maybe.end - LEAD)).not.toContain(CLOSED);
    // ph is an f, the p of a [pause] tag is markup, and the rest have none: the mouth never closes between the edges.
    const none = say('phone [pause] vow debt');
    expect(at(none.levels, 20 - LEAD, none.end - LEAD)).not.toContain(CLOSED);
    expect(none.levels.includes(HALF)).toBe(true);
  });

  it('opens from openVowelPeak on an open vowel (a, o) and from openPeak on any other', () => {
    // Two syllables at 0.95 of the reference (between openVowelPeak and openPeak): one on an a, one on an i.
    const x = (RULE.openVowelPeak + RULE.openPeak) / 2;
    const { amps, starts } = syllables([1, 0.6, x, 0.6, 0.6, x, 0.6, 1, 0.6, 0.6], 6, 0.35);
    const all_ = [...silence(10), ...amps, ...silence(20)];
    // One word per syllable, its vowel in the middle of it: "mmammm"-like spellings without bilabials.
    const letters = ['taa', 'tet', 'tat', 'tet', 'tet', 'tit', 'tet', 'tet', 'tet', 'tet'];
    const words: { word: string; startMs: number; endMs: number }[] = [];
    const chars: string[] = [];
    const s: number[] = [];
    const e: number[] = [];
    starts.forEach((st, i) => {
      const a = (10 + st) * FRAME_MS;
      words.push({ word: letters[i]!, startMs: a, endMs: a + 6 * FRAME_MS });
      [...letters[i]!].forEach((ch, k) => {
        chars.push(ch);
        s.push(a + k * 2 * FRAME_MS);
        e.push(a + (k + 1) * 2 * FRAME_MS);
      });
      chars.push(' ');
      s.push(a + 6 * FRAME_MS);
      e.push(a + 8 * FRAME_MS);
    });
    const timings = { words, characters: { chars, startMs: s, endMs: e } };
    const withChars = timedMouthLevels(envelope(all_), timings, all_.length);
    const withoutChars = timedMouthLevels(envelope(all_), { words }, all_.length);
    const opened = (levels: Uint8Array, i: number) => at(levels, 10 + starts[i]! - LEAD, 10 + starts[i]! + 6 - LEAD).includes(OPEN);
    expect(opened(withChars, 2)).toBe(true); // tat: an open vowel at 0.95 of the reference
    expect(opened(withChars, 5)).toBe(false); // tit: not an open vowel
    expect(opened(withoutChars, 2)).toBe(false);
    expect(opened(withoutChars, 5)).toBe(false);
    // The loudest syllables open either way.
    expect(opened(withChars, 0) && opened(withoutChars, 0)).toBe(true);
  });

  it('keeps rest outside speech and every hold, with timings as without', () => {
    for (const seed of [21, 22, 23, 24]) {
      const amps = noisySpeech(seed, 40);
      // Words over the voiced syllables, letters spread evenly, with m, b and p among them.
      const words: { word: string; startMs: number; endMs: number }[] = [];
      for (let f = 0; f < amps.length; ) {
        if (amps[f]! < 0.05) {
          f++;
          continue;
        }
        let g = f;
        while (g < amps.length && amps[g]! >= 0.05) g++;
        words.push({ word: 'bump', startMs: f * FRAME_MS, endMs: g * FRAME_MS });
        f = g;
      }
      const characters = { chars: [] as string[], startMs: [] as number[], endMs: [] as number[] };
      for (const w of words) {
        const per = (w.endMs - w.startMs) / 4;
        [...'bump'].forEach((ch, k) => {
          characters.chars.push(ch);
          characters.startMs.push(w.startMs + k * per);
          characters.endMs.push(w.startMs + (k + 1) * per);
        });
        characters.chars.push(' ');
        characters.startMs.push(w.endMs);
        characters.endMs.push(w.endMs);
      }
      const levels = timedMouthLevels(envelope(amps), { words, characters }, amps.length);
      const loud = mouthLevels(envelope(amps), amps.length);
      // Rest exactly where loudness alone rests: the audio decides where speech is.
      expect(levels.map((l) => (l === R ? 1 : 0))).toEqual(loud.map((l) => (l === R ? 1 : 0)));
      for (const [l, start, n] of runs(levels)) if (l !== R) expect(n, `seed ${seed}: level ${l} at ${start}`).toBeGreaterThanOrEqual(HOLD);
    }
  });

  it('is loudness alone without words, and takes a take’s timings onto the scene’s clock', () => {
    const amps = noisySpeech(31, 30);
    expect([...timedMouthLevels(envelope(amps), { words: [] }, amps.length)]).toEqual([...mouthLevels(envelope(amps), amps.length)]);
    const t = timed('a bat', 100, 50);
    const moved = shiftTimings(t, 400);
    expect(moved.words.map((w) => [w.startMs, w.endMs])).toEqual(t.words.map((w) => [w.startMs + 400, w.endMs + 400]));
    expect(moved.characters!.startMs).toEqual(t.characters!.startMs.map((v) => v + 400));
    expect(moved.characters!.chars).toEqual(t.characters!.chars);
    expect(shiftTimings({ words: [] }, 10).characters).toBeNull();
  });
});
