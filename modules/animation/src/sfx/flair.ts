import { sentenceEndMarks, type ChannelSfx } from '@docengine/core';
import type { EffectCue, MixEffects } from '@docengine/render';
import type { SpotLength } from './prompt.ts';

/**
 * Sound effects that MEAN something (SOUND-3, on SW-030; docs/design/SOUND_EFFECTS.md, "Meaning and levels"). The
 * owner on hearing SOUND-2's flair: "we need to make sure they make sense and fit the script and story ... they don't
 * have to take up the whole audio space yanno like it can be behind the talking aslong as it's not to loud".
 *
 * - The choreographer's effects are the story's: each illustrates the words it sits on or the action on screen, and
 *   carries a `cue` saying which (plan.ts keeps one only when its cue is in its shot).
 * - Code adds two generic accents, only where they mean something:
 *   - a soft whoosh on a cut to a place the story has not been yet, or a move the storyboard marks as one in place
 *     or time (a TRANSITION beat), at most one a section, never out of the title card;
 *   - a soft impact on the reveal the script stresses (a REVEAL or TURN beat: the twist), on the last word of its
 *     shortest sentence (the script writes reveals short), at most one a section.
 *   No pops, and nothing to fill the narrator's pauses.
 * - A spot effect may play under the narrator's words, quietly: at SPOT_OVER_SPEECH_DB (20 dB) under the voice
 *   there, and at the channel's spot figure (16 dB on Say What?'s guide v7) where it sits wholly in a pause.
 *
 * It is on for a profile whose spot effects in a pause are louder than the figure a sound over the narrator's words
 * keeps (`spot.dbBelowVoice` under SPOT_OVER_SPEECH_DB); a profile at 20 dB or quieter (SW-030's, guide v5 and v6)
 * keeps SFX-1's plan (every spot at its figure, on its word), with the same rule of meaning.
 */

/** A spot effect over the narrator's spoken words stays at least this far under the voice (SW-030's spot figure). */
export const SPOT_OVER_SPEECH_DB = 20;
/** Two spot effects never start closer than this. */
export const FLAIR_SPACING_MS = 2000;
/** A spot effect starts this much before its word: its attack lands with the word. */
export const SPOT_LEAD_MS = 60;
/** A whoosh leads into its cut by this much and ends at it. */
export const WHOOSH_LEAD_MS = 600;
/** A word overlapped by less than this is not "under" a spot effect (timings are not that exact). */
export const OVER_WORD_TOLERANCE_MS = 30;

export const FLAIR_KINDS = ['whoosh', 'impact'] as const;
export type FlairKind = (typeof FLAIR_KINDS)[number];
export type SpotKind = 'action' | FlairKind;

/** What each generic accent is asked for (one request each, the cut-out look; soft, never a cartoon smack). */
export const FLAIR_SOUNDS: Readonly<Record<FlairKind, string>> = {
  whoosh: 'a quick soft whoosh, a paper cut-out sliding past',
  impact: 'a soft low muffled thump, a heavy book set down on a wooden desk',
};
/** Each is generated as a short sound; the mix plays this much of it at most. */
export const FLAIR_LENGTH: Readonly<Record<FlairKind, SpotLength>> = { whoosh: 'short', impact: 'short' };
export const FLAIR_PLAY_MS: Readonly<Record<FlairKind, number>> = { whoosh: WHOOSH_LEAD_MS, impact: 900 };
/** When more want a place than the density allows, this order keeps them (then the earlier): what the words name first. */
export const SPOT_PRIORITY: Readonly<Record<SpotKind, number>> = { action: 0, impact: 1, whoosh: 2 };

/** Whether a channel's sound effects have SOUND-3's two levels and accents: spot effects in a pause louder than over a word. */
export const flairOf = (sfx: Pick<ChannelSfx, 'spot'>): boolean => sfx.spot.dbBelowVoice < SPOT_OVER_SPEECH_DB;
/**
 * The mixer's effects for a channel's sound: with flair (SOUND-3), as heard (spot effects without the voice's duck,
 * every figure measured after it, so a spot under the words is heard 20 dB under the voice and one in a pause 16);
 * without (SW-030's v5 and v6), measured before the duck as SFX-1 mixed them.
 */
export const mixEffectsOf = (cues: readonly EffectCue[], sfx: ChannelSfx): MixEffects => ({ cues, rule: sfx, ...(flairOf(sfx) ? { heard: true } : {}) });

/** The figure a spot effect keeps: under the narrator's words SPOT_OVER_SPEECH_DB (or the profile's, if quieter), wholly in a pause the profile's. */
export const spotFigure = (sfx: Pick<ChannelSfx, 'spot'>, underSpeech: boolean): number => (underSpeech ? Math.max(SPOT_OVER_SPEECH_DB, sfx.spot.dbBelowVoice) : sfx.spot.dbBelowVoice);

export interface Span {
  startMs: number;
  endMs: number;
}

/** The words a span plays over (each overlapped by more than OVER_WORD_TOLERANCE_MS). */
export const wordsUnder = <W extends Span>(span: Span, words: readonly W[]): W[] => words.filter((w) => Math.min(span.endMs, w.endMs) - Math.max(span.startMs, w.startMs) > OVER_WORD_TOLERANCE_MS);

/** A scene as the accents read it, on the output timeline. */
export interface FlairScene {
  id: string;
  startMs: number;
  endMs: number;
  sectionKey: string | null;
  /** Where it takes place (its set's picture; null: no set, e.g. the title card). */
  place: string | null;
  /** Its storyboard beat's purpose ('reveal', 'turn', 'transition', ...; null: not said). */
  purpose?: string | null;
  /** The storyboard beat it belongs to (a beat spans several scenes). */
  beat?: string | null;
}

export interface FlairWord extends Span {
  id: string;
  /** As written, with its punctuation (a sentence ends on ".", "!" or "?"). */
  text?: string;
}

export interface FlairMoment {
  kind: FlairKind;
  atMs: number;
  scene: string;
  /** Why it is there, in plain words (the cue sheet's "why it fits"). */
  cue: string;
  /** An impact: the stressed word it lands on. */
  word?: string;
}

/** The purposes the script stresses as its twist. */
const REVEALS: ReadonlySet<string> = new Set(['reveal', 'turn']);

/**
 * The sentence a reveal scene stresses: of the sentences wholly inside it, the shortest (the script writes its reveals
 * short: "Silence.", "Nobody bought."), the later of equals; its last word is where an impact lands. Null: no written
 * words, or no sentence ends inside the scene. Where a sentence ends is the one test the captions and the renderer
 * use (sentenceEndMarks, KI-916): the full stop of "Dr.", of an initial or of a list number ends none, so an impact
 * never lands on "Mr." as if it were the scene's shortest sentence.
 */
export function stressedSentence<W extends FlairWord>(scene: Span, words: readonly W[]): { word: W; text: string } | null {
  const own = words.filter((w) => (w.startMs + w.endMs) / 2 >= scene.startMs && (w.startMs + w.endMs) / 2 < scene.endMs).sort((a, b) => a.startMs - b.startMs);
  const sentences: W[][] = [];
  let open: W[] = [];
  // A sentence begun before the scene is not wholly inside it: the scene's words up to its first end are left out.
  const before = own.length ? [...words].filter((w) => w.startMs < own[0]!.startMs).sort((a, b) => a.startMs - b.startMs).at(-1) : undefined;
  const inOrder = [...words].sort((a, b) => a.startMs - b.startMs);
  const marks = sentenceEndMarks(inOrder.map((w) => (w.text ?? '').trim()));
  const ends = new Set(inOrder.filter((_, i) => marks[i] !== null));
  let whole = !before || ends.has(before);
  for (const w of own) {
    open.push(w);
    if (ends.has(w)) {
      if (whole) sentences.push(open);
      open = [];
      whole = true;
    }
  }
  if (!sentences.length) return null;
  const best = sentences.reduce((a, b) => (b.length <= a.length ? b : a));
  return { word: best.at(-1)!, text: best.map((w) => (w.text ?? '').trim()).join(' ') };
}

/**
 * The moments a generic accent means something: a whoosh on a cut to a new place (a set not seen yet in the story) or
 * on the cut into a TRANSITION beat (a move in place or time), never out of the title card; an impact on the stressed
 * word of a reveal or a turn. At most one of each a section.
 */
export function flairMoments(scenes: readonly FlairScene[], words: readonly FlairWord[]): FlairMoment[] {
  const sorted = [...scenes].sort((a, b) => a.startMs - b.startMs);
  const seen = new Set<string>();
  const whooshed = new Set<string>();
  const struck = new Set<string>();
  const out: FlairMoment[] = [];
  sorted.forEach((s, i) => {
    const prev = sorted[i - 1];
    const section = s.sectionKey ?? s.id;
    if (prev?.place && s.place && !whooshed.has(section)) {
      const newPlace = s.place !== prev.place && !seen.has(s.place);
      const moved = s.purpose === 'transition' && (prev.beat ?? prev.id) !== (s.beat ?? s.id);
      if (newPlace || moved) {
        out.push({ kind: 'whoosh', atMs: s.startMs, scene: s.id, cue: newPlace ? 'a cut to a new place' : 'a move in place or time' });
        whooshed.add(section);
      }
    }
    if (s.place) seen.add(s.place);
    if (s.purpose && REVEALS.has(s.purpose) && !struck.has(section)) {
      const stressed = stressedSentence(s, words);
      if (stressed) {
        out.push({ kind: 'impact', atMs: stressed.word.startMs, scene: s.id, cue: `the ${s.purpose === 'turn' ? 'turn' : 'reveal'}: "${stressed.text}"`, word: stressed.word.id });
        struck.add(section);
      }
    }
  });
  return out.sort((a, b) => a.atMs - b.atMs || SPOT_PRIORITY[a.kind] - SPOT_PRIORITY[b.kind]);
}

/** The most a spot's envelope reaches over a span (its 20 ms attack and its fade out, linear in amplitude, as the mixer makes them). */
export function envelopePeak(c: Span & { fadeInMs: number; fadeOutMs: number }, over: Span): number {
  const a = Math.max(c.startMs, over.startMs);
  const b = Math.min(c.endMs, over.endMs);
  if (b <= a) return 0;
  const env = (t: number) => (c.fadeInMs > 0 ? Math.min(1, Math.max(0, (t - c.startMs) / c.fadeInMs)) : 1) * (c.fadeOutMs > 0 ? Math.min(1, Math.max(0, (c.endMs - t) / c.fadeOutMs)) : 1);
  const points = [a, b, c.startMs + c.fadeInMs, c.endMs - c.fadeOutMs].filter((t) => t >= a && t <= b);
  return Math.max(...points.map(env));
}

/** A spot effect over the narrator's words: how long, and how far under the voice it is there at most (its peak less its fade there). */
export interface OverSpeech {
  id: string;
  overlapMs: number;
  /** dB under the voice's level where it meets a word (null: its peak was not measured). */
  ratioDb: number | null;
}

/**
 * The spot effects that play over a spoken word for more than OVER_WORD_TOLERANCE_MS, and how far under the voice they
 * are there: the measured peak ratio (its loudest 400 ms) less what its fades take off where it meets the word. An
 * upper bound of its loudness there (it assumes the sound is at its peak all along). With flair the mix is as heard: a
 * spot effect plays without the duck under the voice, so this is what is heard (KI-420, fixed).
 */
export function spotsOverSpeech(cues: readonly (Span & { id: string; role: string; fadeInMs: number; fadeOutMs: number })[], peakRatio: (id: string) => number | null, words: readonly Span[]): OverSpeech[] {
  const out: OverSpeech[] = [];
  for (const c of cues) {
    if (c.role !== 'spot') continue;
    const under = wordsUnder(c, words);
    if (!under.length) continue;
    const overlapMs = under.reduce((n, w) => n + Math.min(c.endMs, w.endMs) - Math.max(c.startMs, w.startMs), 0);
    const amp = Math.max(...under.map((w) => envelopePeak(c, w)));
    const peak = peakRatio(c.id);
    out.push({ id: c.id, overlapMs, ratioDb: peak === null ? null : amp <= 0 ? null : +(peak - 20 * Math.log10(amp)).toFixed(1) });
  }
  return out;
}
