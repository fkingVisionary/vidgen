import { MOUTH_LEVEL, RENDER_LIMITS } from '@docengine/core';
import { SAMPLE_RATE } from './loudness.ts';

/**
 * The presenter's lip-sync as pure maths: the narration's loudness envelope
 * (BlockMeter energies, ideally one block per video frame) and, when the
 * narration has them, its word and character timings → one mouth level per
 * frame for `mouth.levels` (encode with encodeMouthLevels).
 *
 * Talking is a temporary state over the approved art (SW-014): wherever the
 * narration is not speaking the level is rest, and the face shows its
 * approved mouth exactly as drawn (none for neutral and skeptical). While it
 * speaks the mouth uses the three approved states, with restraint:
 *
 * - half is the common talking state;
 * - open only on clear peaks: a syllable at least `openPeak` of the speech's
 *   reference level (its stressed syllables), held while the voice stays
 *   within `openKeep` of that peak, for at most `maxOpenFrames`;
 * - closed briefly between words and at pauses, and on m, b and p when the
 *   character timings show them;
 * - every state holds at least `minHoldFrames`, so the mouth never changes
 *   faster than the syllables do;
 * - closed for `edgeFrames` before and after each stretch of speech, so the
 *   mouth forms before the first word and settles after the last;
 * - rest in silences of `restAfterFrames` or longer; a shorter pause is a
 *   closed mouth;
 * - the mouth leads the sound by `leadFrames` (the shape forms before the
 *   syllable is heard).
 *
 * mouthLevels reads loudness alone: a dip of `closeMinFrames` or more below
 * `closeBelow` is a closed mouth. timedMouthLevels adds the narration's
 * timings: a dip closes the mouth only between words (however short), a dip
 * inside a word leaves it half open, a bilabial closes it (character
 * timings), and a peak on an open vowel (a, o) opens it from `openVowelPeak`.
 * The audio still decides where speech is: a word the alignment could not
 * time is spoken as loudness alone.
 *
 * The numbers were tuned on narration-shaped speech: 161 s of sentences in
 * the channel's register, synthesised locally in four voices with their
 * phone, syllable, stress and word timings known, and metered exactly as the
 * render meters the narration. There the previous rule (open from 0.55 of the
 * reference, a two-frame hold) had the mouth open on 46% of the talking
 * frames and change 8.6 times a second, with 309 one- or two-frame flickers;
 * this one has it open on 9–10%, half on 58–71%, closed on 20–32%, changing
 * 4.2 to 5.3 times a second (loudness alone, with words, with characters),
 * never for less than three frames, and closed on every bilabial when the
 * characters are timed. See mouths/README.md ("Choosing a state").
 *
 * A rule with `syllables` (LIVELY_MOUTH_RULE, Say What?'s narrator, SW-031)
 * follows the syllables instead: open on a loud nucleus, closed at a deep dip
 * between two, at a join between words where the voice falls (at every join
 * with words alone) and on every bilabial. MOUTH_RULE has none, and its
 * levels are what they were (mouth.test.ts).
 *
 * An episode's frame render skips a connective segment by a hash of its data,
 * not of this code. A change here that a viewer could see needs a bump of
 * FRAME_RENDER_VERSION (modules/episode-media/src/presenter-spec.ts), or
 * segments already rendered keep the old picture.
 */
export interface MouthRule {
  /** Frames per second of the levels. */
  fps: number;
  /** BlockMeter blocks of one video frame at 48 kHz. */
  blockSamples: number;
  /** The speech's reference amplitude: this quantile of the audible frames' amplitudes. */
  referenceQuantile: number;
  /** Frames quieter than this (fraction of the reference amplitude) are silent. */
  silence: number;
  /** Absolute floor (RMS, full scale 1): quieter frames never count as voiced. */
  floor: number;
  /** A voiced frame quieter than this (fraction of the reference) is a dip: a consonant, or a join between words. */
  closeBelow: number;
  /** Loudness alone: a dip (or silence) at least this many frames long closes the mouth. */
  closeMinFrames: number;
  /** A syllable peaking at this fraction of the reference or more is a clear peak: the mouth opens. */
  openPeak: number;
  /** With character timings: the same for a peak on an open vowel (a, o). */
  openVowelPeak: number;
  /** An open mouth lasts while the voice stays within this fraction of its peak... */
  openKeep: number;
  /** ...and at most this many frames: a peak, not a held shout. */
  maxOpenFrames: number;
  /** Peaks are read on the amplitude averaged over this many frames (odd). */
  smoothFrames: number;
  /** Every state holds at least this many frames. */
  minHoldFrames: number;
  /** Silence this long (frames) or longer is rest; a shorter pause is a closed mouth. */
  restAfterFrames: number;
  /** Closed frames before and after each stretch of speech, taken from the silence around it. */
  edgeFrames: number;
  /** The mouth leads the sound by this many frames. */
  leadFrames: number;
  /** A livelier rule (SW-031): the mouth opens and closes with the syllables. Absent: the restrained rule above. */
  syllables?: SyllableRule;
}

/**
 * The syllabic rule (SW-031, Say What?'s narrator: "his lips weren't animated enough like they weren't lining up with
 * the words"). Each syllable is found as a peak of the speech's loudness (its nucleus, the vowel) between two dips:
 * the mouth opens on a loud nucleus and is half open on a quiet one, and it closes at the dip between two syllables
 * when the voice falls far enough there, at every join between two words, and on every bilabial (character timings).
 * The rule's holds, edges, rest and lead stay as they are.
 */
export interface SyllableRule {
  /** A local peak of the smoothed amplitude at least this loud (fraction of the reference) is a syllable's nucleus. */
  nucleus: number;
  /** Two nuclei are two syllables when each stands at least this many times above the dip between them; else one. */
  prominence: number;
  /** A nucleus at least this loud (fraction of the reference) opens the mouth; a quieter one leaves it half open. */
  openFrom: number;
  /** The open mouth lasts while the voice stays within this fraction of its nucleus, at most maxOpenFrames. */
  openKeep: number;
  /** The dip between two syllables closes the mouth when it falls to this fraction of the quieter nucleus or lower. */
  closeDepth: number;
  /** With word timings: a join between two words closes the mouth (without joinDepth, however little the voice falls). */
  closeAtJoins: boolean;
  /**
   * With closeAtJoins and the characters timed: a join closes the mouth only on its frames, and the frame either side,
   * where the voice falls to this fraction of the quieter of the two words' loudest frames or lower. Where the voice runs
   * on through the join (a vowel into a vowel, an l, r, w or n), the mouth goes on as the syllables have it; the timed
   * bilabials close it wherever they fall. With words alone every join still closes: it is where a word's m, b or p
   * would be. Absent: every join closes.
   */
  joinDepth?: number;
}

export const MOUTH_RULE: Readonly<MouthRule> = {
  fps: RENDER_LIMITS.fps,
  blockSamples: SAMPLE_RATE / RENDER_LIMITS.fps,
  // The loudest tenth of the speech's frames: its stressed syllables.
  referenceQuantile: 0.9,
  // About −26 dB: under any voiced sound of the narration, over its noise floor.
  silence: 0.05,
  floor: 1e-4,
  // −14 dB for at least 67 ms: a consonant's closure or a join where the voice drops, not a syllable's own dip.
  closeBelow: 0.2,
  closeMinFrames: 2,
  // A clear peak reaches the reference itself: 32% of the accented syllables of the tuning speech do, against 13% of
  // the others, about 0.8 opens a second (one every 1.3 s). On a and o, where the jaw drops furthest, one step lower.
  openPeak: 1,
  openVowelPeak: 0.9,
  // An open lasts the loud core of its syllable, 3.4 frames on average (the median accented vowel is 120 ms), and at
  // most 200 ms (their 75th percentile is 156 ms).
  openKeep: 0.85,
  maxOpenFrames: 6,
  smoothFrames: 3,
  // 100 ms: no state flashes, the mouth changes no faster than the syllables (4.3 a second in the tuning speech), and a
  // closure lasts about as long as a spoken m, b or p (47–128 ms, 10th to 90th percentile).
  minHoldFrames: 3,
  // 0.8 s, between the script's short pause (0.6 s) and its medium one (1.2 s): a micro or short pause is a breath
  // inside the thought and the mouth stays closed; a medium or long pause is a beat, and the face is at rest.
  restAfterFrames: 24,
  edgeFrames: 3,
  // One frame (33 ms): the shape forms before the sound, well inside what viewers accept of sound after picture.
  leadFrames: 1,
};

/**
 * Say What?'s narrator (SW-031): the syllabic rule. Tuned on local narration-shaped speech (the two sample stories'
 * lines and two more, 267 s in four voices with their word, phoneme and character timings known), carried through a
 * sample's own timing path (MP3 takes, joined, placed after the title card, metered): with word and character timings
 * the mouth is open on 32–34% of the talking frames, half on 17–19%, closed on 48–50% (34–37% of the voiced frames;
 * the rest are the pauses inside a stretch), changes 6.2 to 6.6 times a second, opens on 84–92% of the syllables'
 * nuclei, closes at 87–91% of the joins between words and on every bilabial. MOUTH_RULE there: open 5–8%, half 61–64%,
 * 4.1 to 4.4 changes a second, open on 15–22% of the nuclei. Every state still holds three frames (no flicker), and
 * the shapes are timed on the sound with no lead: with the timings on the clock the narration is heard on, no lead
 * closes on every heard bilabial (one frame: 92%, two: 60–72%), and the frame grid already shows each shape up to a
 * frame before its sound.
 *
 * LIPS-1 (joinDepth 0.6): on story 1's real narration (an ElevenLabs voice, 7:54) a join between words is timed as the
 * space between them (80 ms at the median), and on a quarter of the joins the voice runs on at more than 0.6 of the
 * quieter word's loudest frame. Closing every join held the mouth shut on 35% of the loud frames there (29% with words
 * alone). With the characters timed, a join now closes only where the voice falls: shut on 16% of the loud frames
 * (characters spread evenly over each word, the takes' own not being to hand), open or half on 91% of the loudest
 * syllables (73% before), every word-initial m, b and p still closed. On the tuning speech: open 32–35%, half 17–20%,
 * 6.3–6.6 changes a second, open on 86–96% of the nuclei, closed at 84–88% of the joins and on every bilabial, shut on
 * 2.7–5.1% of the loud frames (4.4–7.8% before). With words alone every join still closes, as before.
 */
export const LIVELY_MOUTH_RULE: Readonly<MouthRule> = {
  ...MOUTH_RULE,
  maxOpenFrames: 5,
  leadFrames: 0,
  syllables: { nucleus: 0.22, prominence: 1.25, openFrom: 0.45, openKeep: 0.7, closeDepth: 0.3, closeAtJoins: true, joinDepth: 0.6 },
};

export interface LoudnessEnvelope {
  /** Mean-square energies of consecutive blocks from the narration's start (BlockMeter.energies()). */
  energies: ArrayLike<number>;
  /** Each block's length, ms. */
  blockMs: number;
}

/**
 * When the narration's words are heard, and its characters if the provider
 * timed them: a NarrationAlignment's `words` and `characters` (or a timeline
 * entry's words), in ms on the envelope's clock (shiftTimings moves a take's
 * alignment there).
 */
export interface MouthTimings {
  words: readonly { startMs: number; endMs: number }[];
  characters?: { chars: readonly string[]; startMs: readonly number[]; endMs: readonly number[] } | null;
}

/** Timings moved by `offsetMs` (a take's clock → the scene's: the clip's start in the narration minus the scene's). */
export const shiftTimings = (timings: MouthTimings, offsetMs: number): MouthTimings => ({
  words: timings.words.map((w) => ({ ...w, startMs: w.startMs + offsetMs, endMs: w.endMs + offsetMs })),
  characters: timings.characters
    ? { chars: timings.characters.chars, startMs: timings.characters.startMs.map((t) => t + offsetMs), endMs: timings.characters.endMs.map((t) => t + offsetMs) }
    : null,
});

/** The envelope's mean energy over each video frame (blocks weighted by their overlap; past the end: silence). */
export const frameEnergies = (envelope: LoudnessEnvelope, frames: number, fps: number = MOUTH_RULE.fps): Float64Array => {
  const out = new Float64Array(frames);
  const { energies, blockMs } = envelope;
  if (!(blockMs > 0)) throw new Error(`A block lasts more than 0 ms (got ${blockMs})`);
  const frameMs = 1000 / fps;
  for (let f = 0; f < frames; f++) {
    const a = f * frameMs;
    const b = a + frameMs;
    let sum = 0;
    for (let k = Math.floor(a / blockMs); k * blockMs < b && k < energies.length; k++) {
      const overlap = Math.min(b, (k + 1) * blockMs) - Math.max(a, k * blockMs);
      if (overlap > 0) sum += energies[k]! * overlap;
    }
    out[f] = sum / frameMs;
  }
  return out;
};

const quantile = (values: number[], q: number) => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]!;
};

/** Runs of equal values in a[from, to): [start, end) pairs. */
const runsIn = (a: ArrayLike<unknown>, from: number, to: number): [number, number][] => {
  const out: [number, number][] = [];
  for (let s = from; s < to; ) {
    let e = s;
    while (e < to && a[e] === a[s]) e++;
    out.push([s, e]);
    s = e;
  }
  return out;
};

const { closed: CLOSED, half: HALF, open: OPEN, rest: REST } = MOUTH_LEVEL;

/** A letter m, b or p that is not a bilabial: ph (f), initial pn / ps / pt, a final mb or bt (lamb, debt), initial mn. */
const silentBilabial = (word: string, i: number): boolean => {
  const c = word[i];
  const next = word[i + 1] ?? '';
  const rest = word.slice(i + 1);
  if (c === 'p') return next === 'h' || (i === 0 && ['n', 's', 't'].includes(next));
  if (c === 'b') return (word[i - 1] === 'm' && /^s?$/.test(rest)) || /^ts?$/.test(rest);
  return c === 'm' && i === 0 && next === 'n';
};

/** What the narration's timings say about each frame. */
interface FrameCues {
  /** Inside a word: a dip here does not close the mouth. */
  inWord: boolean[];
  /** Between two words (a gap, or the frame of a join). */
  gap: boolean[];
  /** A bilabial (m, b, p) is heard. */
  bilabial: boolean[];
  /** An open vowel (a, o; not oo) is heard. */
  openVowel: boolean[];
  /** The provider timed the narration's characters (its bilabials are known, not guessed from the joins). */
  timedCharacters: boolean;
}

/** The frames whose centre lies in [a, b), or the one frame holding (a + b) / 2 when none does. */
const framesOver = (a: number, b: number, frameMs: number, frames: number): number[] => {
  const out: number[] = [];
  for (let f = Math.max(0, Math.ceil(a / frameMs - 0.5)); f < frames && (f + 0.5) * frameMs < b; f++) out.push(f);
  if (!out.length) {
    const f = Math.floor((a + b) / 2 / frameMs);
    if (f >= 0 && f < frames) out.push(f);
  }
  return out;
};

function cuesFor(timings: MouthTimings, frames: number, frameMs: number): FrameCues {
  const cues: FrameCues = {
    inWord: new Array<boolean>(frames).fill(false),
    gap: new Array<boolean>(frames).fill(false),
    bilabial: new Array<boolean>(frames).fill(false),
    openVowel: new Array<boolean>(frames).fill(false),
    timedCharacters: false,
  };
  const words = [...timings.words].filter((w) => w.endMs >= w.startMs).sort((a, b) => a.startMs - b.startMs);
  for (const w of words) for (const f of framesOver(w.startMs, w.endMs, frameMs, frames)) cues.inWord[f] = true;
  for (let i = 1; i < words.length; i++) {
    const a = words[i - 1]!.endMs;
    const b = words[i]!.startMs;
    for (const f of framesOver(Math.min(a, b), Math.max(a, b), frameMs, frames)) cues.gap[f] = true;
  }
  const c = timings.characters;
  if (c) {
    cues.timedCharacters = c.chars.some((ch) => /^\p{L}$/u.test(ch));
    // The spoken letters, word by word; markup ([tag], <tag>) is skipped.
    const spoken = (ms: number) => words.some((w) => ms >= w.startMs && ms <= w.endMs);
    let word: number[] = [];
    const flush = () => {
      const text = word.map((k) => c.chars[k]!.toLowerCase()).join('');
      word.forEach((k, i) => {
        const ch = text[i]!;
        const a = c.startMs[k]!;
        const b = Math.max(a, c.endMs[k]!);
        if (!spoken((a + b) / 2)) return;
        if ('mbp'.includes(ch) && !silentBilabial(text, i)) for (const f of framesOver(a, b, frameMs, frames)) cues.bilabial[f] = true;
        const isO = ch === 'o' && text[i - 1] !== 'o' && text[i + 1] !== 'o';
        if (ch === 'a' || isO) for (const f of framesOver(a, b, frameMs, frames)) cues.openVowel[f] = true;
      });
      word = [];
    };
    let markup = '';
    for (let k = 0; k < c.chars.length; k++) {
      const ch = c.chars[k] ?? '';
      if (markup) {
        if (ch.includes(markup)) markup = '';
        continue;
      }
      if (ch === '[' || ch === '<') {
        flush();
        markup = ch === '[' ? ']' : '>';
        continue;
      }
      if (/^\p{L}$/u.test(ch)) word.push(k);
      else flush();
    }
    flush();
  }
  return cues;
}

/** How much a frame wants its target: a strong target (a closure or an open peak) outweighs this many plain frames. */
const STRONG_WEIGHT = 4;
/** The syllabic rule's bilabials (strong 2): a closure the holds keep whatever it costs its neighbours. */
const MUST_WEIGHT = 50;
/** A small cost per change, so that of equally good sequences the calmer one wins... */
const CHANGE_COST = 0.1;
/** ...and per open frame no rule asked for, so that of two equal fixes the more restrained one wins. */
const UNASKED_OPEN_COST = 0.25;

/**
 * Holds every state at least `hold` frames in levels[from, to) (one stretch of
 * talking, its edges included), changing the targets as little as possible:
 * the sequence of closed / half / open with every run at least `hold` frames
 * long that is nearest the targets, a frame's distance being how far its level
 * is from its target (closed to open is two steps), times STRONG_WEIGHT for a
 * strong target, plus a little for every change and every unasked-for open
 * frame. Dynamic programming over (level, length of its run so far).
 */
function holdStates(levels: Uint8Array, strong: Uint8Array, from: number, to: number, hold: number) {
  const n = to - from;
  if (n <= 0) return;
  const H = Math.min(hold, n);
  const L = 3;
  const at = (f: number, l: number, k: number) => (f * L + l) * H + (k - 1);
  const cost = new Float64Array(n * L * H).fill(Number.POSITIVE_INFINITY);
  const back = new Int32Array(n * L * H).fill(-1);
  const miss = (f: number, l: number) => {
    const target = levels[from + f]!;
    const weight = strong[from + f] === 2 ? MUST_WEIGHT : strong[from + f] ? STRONG_WEIGHT : 1;
    return Math.abs(l - target) * weight + (l === OPEN && target !== OPEN ? UNASKED_OPEN_COST : 0);
  };
  for (let l = 0; l < L; l++) cost[at(0, l, 1)] = miss(0, l);
  for (let f = 1; f < n; f++) {
    for (let l = 0; l < L; l++) {
      const m = miss(f, l);
      // Stay: the run grows (lengths from H on count as H).
      for (let k = 1; k <= H; k++) {
        const c = cost[at(f - 1, l, k)]!;
        const k2 = Math.min(H, k + 1);
        if (c + m < cost[at(f, l, k2)]!) {
          cost[at(f, l, k2)] = c + m;
          back[at(f, l, k2)] = at(f - 1, l, k);
        }
      }
      // Change: only from a run that has held.
      for (let p = 0; p < L; p++) {
        if (p === l) continue;
        const c = cost[at(f - 1, p, H)]! + CHANGE_COST;
        if (c + m < cost[at(f, l, 1)]!) {
          cost[at(f, l, 1)] = c + m;
          back[at(f, l, 1)] = at(f - 1, p, H);
        }
      }
    }
  }
  // The last run holds too.
  let best = -1;
  for (let l = 0; l < L; l++) if (best === -1 || cost[at(n - 1, l, H)]! < cost[best]!) best = at(n - 1, l, H);
  for (let f = n - 1, i = best; f >= 0; f--, i = back[i]!) levels[from + f] = Math.floor(i / H) % L;
}

function levelsFor(envelope: LoudnessEnvelope, frames: number, rule: Readonly<MouthRule>, timings: MouthTimings | null): Uint8Array {
  const out = new Uint8Array(frames).fill(REST);
  const energy = frameEnergies(envelope, frames, rule.fps);
  const amp = Array.from(energy, (e) => Math.sqrt(Math.max(0, e)));
  const audible = amp.filter((a) => a > rule.floor);
  if (!audible.length) return out;
  const ref = quantile(audible, rule.referenceQuantile);
  const x = amp.map((a) => (a > rule.floor ? a / ref : 0));
  const frameMs = 1000 / rule.fps;
  const cues = timings ? cuesFor(timings, frames, frameMs) : null;
  const hold = Math.max(1, rule.minHoldFrames);

  // Voiced frames, without blips shorter than the hold.
  const voiced = x.map((v) => v >= rule.silence);
  for (const [s, e] of runsIn(voiced, 0, frames)) if (voiced[s] && e - s < hold) voiced.fill(false, s, e);

  // Stretches of speech: voiced frames joined across silences shorter than restAfterFrames.
  const stretches: [number, number][] = [];
  for (const [s, e] of runsIn(voiced, 0, frames)) {
    if (!voiced[s]) continue;
    const last = stretches[stretches.length - 1];
    if (last && s - last[1] < rule.restAfterFrames) last[1] = e;
    else stretches.push([s, e]);
  }
  if (!stretches.length) return out;

  const levels = new Uint8Array(frames).fill(REST);
  const strong = new Uint8Array(frames);
  const r = Math.max(0, Math.floor(rule.smoothFrames / 2));
  const loud = x.map((v, f) => voiced[f]! && v >= rule.closeBelow);
  for (const [s, e] of stretches) {
    if (rule.syllables) {
      // The syllabic rule (SW-031): its own targets, then the same edges, holds and lead.
      syllableTargets(levels, strong, s, e, x, voiced, cues, rule, rule.syllables);
      formEdges(levels, strong, s, e, frames, rule.edgeFrames);
      continue;
    }
    // Half by default; closed at dips (pauses included).
    levels.fill(HALF, s, e);
    for (const [a, b] of runsIn(loud, s, e)) {
      if (loud[a]) continue;
      for (let f = a; f < b; f++) {
        // Timed: only between words (the voice drops at a join, within a frame of it, or outside any word), however short.
        // Loudness alone: a dip of closeMinFrames or more.
        const closes = cues ? cues.gap[f] || cues.gap[f - 1] || cues.gap[f + 1] || !cues.inWord[f] : b - a >= rule.closeMinFrames;
        if (closes) {
          levels[f] = CLOSED;
          strong[f] = 1;
        }
      }
    }
    // Timed: bilabials close the mouth.
    if (cues) {
      for (let f = s; f < e; f++) {
        if (cues.bilabial[f]) {
          levels[f] = CLOSED;
          strong[f] = 1;
        }
      }
    }
    // Clear peaks: the amplitude, smoothed, reaches openPeak (openVowelPeak on an open vowel); open while it stays within
    // openKeep of the peak, never over a closure.
    const sm = new Float64Array(e - s);
    for (let f = s; f < e; f++) {
      let sum = 0;
      let n = 0;
      for (let k = f - r; k <= f + r; k++) {
        if (k < s || k >= e) continue;
        sum += voiced[k] ? x[k]! : 0;
        n++;
      }
      sm[f - s] = sum / n;
    }
    const used = new Uint8Array(e - s);
    const order = Array.from(sm.keys()).sort((p, q) => sm[q]! - sm[p]!);
    for (const p of order) {
      if (used[p]) continue;
      const peak = sm[p]!;
      const threshold = cues?.openVowel[s + p] ? rule.openVowelPeak : rule.openPeak;
      // A peak on a closure (a bilabial, say) does not open the mouth; the syllable's vowel may.
      if (peak < threshold || levels[s + p] === CLOSED) continue;
      let a = p;
      let b = p + 1;
      // Grow from the peak towards the louder side first, at most maxOpenFrames, and a hold away from another peak's open
      // (two peaks that close together are one).
      const apart = (f: number) => !used.subarray(Math.max(0, f - hold), Math.min(e - s, f + hold + 1)).some((u) => u === 1);
      if (!apart(p)) continue;
      const keep = (f: number) => f >= 0 && f < e - s && apart(f) && sm[f]! >= rule.openKeep * peak && levels[s + f] !== CLOSED;
      while (b - a < rule.maxOpenFrames) {
        const left = keep(a - 1) ? sm[a - 1]! : -1;
        const right = keep(b) ? sm[b]! : -1;
        if (left < 0 && right < 0) break;
        if (right >= left) b++;
        else a--;
      }
      used.fill(1, a, b);
      levels.fill(OPEN, s + a, s + b);
      strong.fill(1, s + a, s + b);
    }
    // The mouth forms before the first word and settles after the last.
    for (let f = Math.max(0, s - rule.edgeFrames); f < s; f++) {
      if (levels[f] === REST) {
        levels[f] = CLOSED;
        strong[f] = 1;
      }
    }
    for (let f = e; f < Math.min(frames, e + rule.edgeFrames); f++) {
      if (levels[f] === REST) {
        levels[f] = CLOSED;
        strong[f] = 1;
      }
    }
  }
  // Holds, stretch by stretch (edges included).
  for (const [s, e] of runsIn(Uint8Array.from(levels, (l) => (l === REST ? 0 : 1)), 0, frames)) if (levels[s] !== REST) holdStates(levels, strong, s, e, hold);

  // The mouth leads the sound.
  for (let f = 0; f < frames; f++) out[f] = levels[Math.min(frames - 1, f + rule.leadFrames)]!;
  return out;
}

/** The mouth forms before the first word and settles after the last: closed for `edge` frames of the silence on each side. */
function formEdges(levels: Uint8Array, strong: Uint8Array, s: number, e: number, frames: number, edge: number) {
  for (let f = Math.max(0, s - edge); f < s; f++) {
    if (levels[f] === REST) {
      levels[f] = CLOSED;
      strong[f] = 1;
    }
  }
  for (let f = e; f < Math.min(frames, e + edge); f++) {
    if (levels[f] === REST) {
      levels[f] = CLOSED;
      strong[f] = 1;
    }
  }
}

/**
 * The syllabic rule's targets over one stretch of speech [s, e): the nuclei (peaks of the amplitude smoothed over
 * smoothFrames, merged where the dip between two is too shallow to part them), open on a loud nucleus and half on a
 * quiet one; closed at a deep dip between two nuclei, at every join between two words (closeAtJoins) and on every
 * bilabial; half elsewhere. Closures and opens are strong targets for the holds.
 */
function syllableTargets(levels: Uint8Array, strong: Uint8Array, s: number, e: number, x: readonly number[], voiced: readonly boolean[], cues: FrameCues | null, rule: Readonly<MouthRule>, syl: SyllableRule) {
  const n = e - s;
  const r = Math.max(0, Math.floor(rule.smoothFrames / 2));
  const sm = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let k = 0;
    for (let j = i - r; j <= i + r; j++) {
      if (j < 0 || j >= n) continue;
      sum += voiced[s + j] ? x[s + j]! : 0;
      k++;
    }
    sm[i] = sum / k;
  }
  // Nuclei: local peaks (the first frame of a plateau) loud enough to be a syllable.
  let peaks: number[] = [];
  for (let i = 0; i < n; i++) {
    const before = i > 0 ? sm[i - 1]! : 0;
    const after = i + 1 < n ? sm[i + 1]! : 0;
    if (sm[i]! >= syl.nucleus && sm[i]! > before && sm[i]! >= after) peaks.push(i);
  }
  const dipBetween = (a: number, b: number) => {
    let at = a;
    for (let i = a; i <= b; i++) if (sm[i]! < sm[at]!) at = i;
    return at;
  };
  // Two peaks the voice barely dips between are one syllable: the louder stays.
  for (let merged = true; merged && peaks.length > 1; ) {
    merged = false;
    let worst = -1;
    let worstRatio = Infinity;
    for (let k = 1; k < peaks.length; k++) {
      const a = peaks[k - 1]!;
      const b = peaks[k]!;
      const dip = Math.max(1e-9, sm[dipBetween(a, b)]!);
      const ratio = Math.min(sm[a]!, sm[b]!) / dip;
      if (ratio < syl.prominence && ratio < worstRatio) {
        worstRatio = ratio;
        worst = k;
      }
    }
    if (worst > 0) {
      const a = peaks[worst - 1]!;
      const b = peaks[worst]!;
      peaks = peaks.filter((p) => p !== (sm[a]! >= sm[b]! ? b : a));
      merged = true;
    }
  }
  levels.fill(HALF, s, e);
  const close = (f: number) => {
    levels[f] = CLOSED;
    strong[f] = 1;
  };
  // A pause inside the stretch (silence shorter than the rest) is closed.
  for (let f = s; f < e; f++) if (!voiced[f]) close(f);
  // The dip between two syllables, when the voice falls far enough there.
  for (let k = 1; k < peaks.length; k++) {
    const a = peaks[k - 1]!;
    const b = peaks[k]!;
    const d = dipBetween(a, b);
    if (sm[d]! <= syl.closeDepth * Math.min(sm[a]!, sm[b]!)) close(s + d);
  }
  if (cues) {
    // The joins between two words: every one, or (joinDepth) where the voice falls there.
    if (syl.closeAtJoins) {
      for (const [a, b] of runsIn(cues.gap, s, e)) {
        if (!cues.gap[a]) continue;
        const depth = cues.timedCharacters ? syl.joinDepth : undefined;
        if (depth === undefined) {
          for (let f = a; f < b; f++) close(f);
          continue;
        }
        const loudest = (from: number, step: number) => {
          let top = 0;
          for (let f = from; f >= s && f < e && cues.inWord[f] && !cues.gap[f]; f += step) top = Math.max(top, voiced[f] ? x[f]! : 0);
          return top;
        };
        const quieter = Math.min(loudest(a - 1, -1), loudest(b, 1));
        const at = (f: number) => (voiced[f] ? x[f]! : 0);
        // A join with no word heard on one side (the stretch's edge) closes as before.
        if (quieter <= 0) {
          for (let f = a; f < b; f++) close(f);
          continue;
        }
        let shut = false;
        for (let f = a; f < b; f++) {
          if (at(f) > depth * quieter) continue;
          close(f);
          shut = true;
        }
        // The timings a frame off the sound: the voice's lowest frame beside the join, when it falls far enough.
        if (!shut) {
          let low = -1;
          for (const f of [a - 1, b]) if (f >= s && f < e && (low < 0 || at(f) < at(low))) low = f;
          if (low >= 0 && at(low) <= depth * quieter) close(low);
        }
      }
    }
    for (let f = s; f < e; f++) {
      // Every bilabial, which the holds always keep.
      if (cues.bilabial[f]) {
        close(f);
        strong[f] = 2;
      }
    }
  }
  // Open on a loud nucleus, while the voice stays near it, never over a closure.
  for (const p of peaks) {
    const peak = sm[p]!;
    if (peak < syl.openFrom || levels[s + p] === CLOSED) continue;
    let a = p;
    let b = p + 1;
    const keep = (i: number) => i >= 0 && i < n && sm[i]! >= syl.openKeep * peak && levels[s + i] !== CLOSED;
    while (b - a < rule.maxOpenFrames) {
      const left = keep(a - 1) ? sm[a - 1]! : -1;
      const right = keep(b) ? sm[b]! : -1;
      if (left < 0 && right < 0) break;
      if (right >= left) b++;
      else a--;
    }
    levels.fill(OPEN, s + a, s + b);
    strong.fill(1, s + a, s + b);
  }
}

/** One mouth level (MOUTH_LEVEL) per frame of a scene `frames` long, from the narration's loudness alone. */
export function mouthLevels(envelope: LoudnessEnvelope, frames: number, rule: Readonly<MouthRule> = MOUTH_RULE): Uint8Array {
  return levelsFor(envelope, frames, rule, null);
}

/**
 * One mouth level per frame from the loudness and the narration's timings
 * (on the envelope's clock): closed between words and on bilabials, open
 * from a lower peak on open vowels, a dip inside a word left half open.
 * Without words it is mouthLevels.
 */
export function timedMouthLevels(envelope: LoudnessEnvelope, timings: MouthTimings, frames: number, rule: Readonly<MouthRule> = MOUTH_RULE): Uint8Array {
  return levelsFor(envelope, frames, rule, timings.words.length ? timings : null);
}
