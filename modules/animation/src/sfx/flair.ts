import type { ChannelSfx } from '@docengine/core';
import type { SpotLength } from './prompt.ts';

/**
 * "A little more flair" (SOUND-2, the owner on 2026-12-06: "maybe a little
 * more flair sound effects and music and it's finished"): small cartoon
 * accents on the editing itself, on top of SW-030's ambience and actions, for
 * the cut-out look (docs/design/SOUND_EFFECTS.md, "Flair"):
 *
 * - a whoosh on a scene change, where the place changes (a cut to another set);
 * - a small comic impact on a reveal, where the camera punches in (a snap key that zooms in);
 * - a soft pop where a prop appears in the middle of a shot.
 *
 * They are code's, from the scenes as staged (no prompt, no answer field):
 * three fixed sounds, generated once a render (or once ever with
 * SFX_REUSE_ACROSS_VIDEOS) and reused for every whoosh, impact and pop.
 *
 * It is on for a profile whose spot effects are louder than the figure a
 * sound over the narrator's words keeps (`spot.dbBelowVoice` under
 * SPOT_OVER_SPEECH_DB): a louder spot must sit in a pause, so with flair every
 * spot effect (the choreographer's actions too) is placed in the narrator's
 * pauses and ends before the next word starts. A profile at 20 dB or quieter
 * (SW-030's) keeps SFX-1's plan exactly.
 */

/** A spot effect over the narrator's spoken words stays at least this far under the voice (SW-030's spot figure). */
export const SPOT_OVER_SPEECH_DB = 20;
/** With flair, the choreographer's action effects keep SW-030's density (the prompt says so); flair fills the rest of `maxPerMinute`. */
export const ACTION_SPOTS_PER_MINUTE = 4;
/** With flair, two spot effects never start closer than this. */
export const FLAIR_SPACING_MS = 2000;
/** A spot effect placed in a pause needs at least this much of it. */
export const MIN_PAUSE_SPOT_MS = 250;
/** How far after its moment a spot effect may move to reach the pause after a word (the beat after it). */
export const BEAT_REACH_MS = 1200;
/** A whoosh leads into its cut by this much. */
export const WHOOSH_LEAD_MS = 200;
/** A spot effect starts this far into its pause (never on the last word's tail). */
const PAUSE_EDGE_MS = 20;
/** A word overlapped by less than this is not "under" a spot effect (timings are not that exact). */
export const OVER_WORD_TOLERANCE_MS = 30;

export const FLAIR_KINDS = ['whoosh', 'impact', 'pop'] as const;
export type FlairKind = (typeof FLAIR_KINDS)[number];
export type SpotKind = 'action' | FlairKind;

/** What each flair sound is asked for (the shared library's key: one request each, the cut-out cartoon look). */
export const FLAIR_SOUNDS: Readonly<Record<FlairKind, string>> = {
  whoosh: 'a quick soft whoosh, a paper cut-out sliding past',
  impact: 'a small soft cartoon impact, a light cardboard thump',
  pop: 'a soft cartoon pop, a paper cut-out appearing',
};
/** Each is generated as a short sound; the mix plays this much of it at most (less when its pause is shorter). */
export const FLAIR_LENGTH: Readonly<Record<FlairKind, SpotLength>> = { whoosh: 'short', impact: 'short', pop: 'short' };
export const FLAIR_PLAY_MS: Readonly<Record<FlairKind, number>> = { whoosh: 600, impact: 700, pop: 300 };
/** When more want a place than the density allows, this order keeps them (then the earlier). */
export const SPOT_PRIORITY: Readonly<Record<SpotKind, number>> = { action: 0, whoosh: 1, impact: 2, pop: 3 };

/** A punch-in zooms in by at least this much over the camera's previous key. */
export const PUNCH_IN_ZOOM = 0.15;
/** A prop that shows up at least this far into its shot appears in it (one there from the start does not). */
export const PROP_APPEARS_AFTER_MS = 300;

/** Whether a channel's sound effects have flair: spot effects louder than a sound may be over the narrator's words. */
export const flairOf = (sfx: Pick<ChannelSfx, 'spot'>): boolean => sfx.spot.dbBelowVoice < SPOT_OVER_SPEECH_DB;

export interface Span {
  startMs: number;
  endMs: number;
}

/** The narrator's pauses: before the first word, between words, after the last (empty spans left out). */
export function pausesOf(words: readonly Span[], durationMs: number): Span[] {
  const sorted = [...words].sort((a, b) => a.startMs - b.startMs);
  const out: Span[] = [];
  let at = 0;
  for (const w of sorted) {
    if (w.startMs > at) out.push({ startMs: at, endMs: w.startMs });
    at = Math.max(at, w.endMs);
  }
  if (durationMs > at) out.push({ startMs: at, endMs: durationMs });
  return out;
}

/** How far before its moment a spot effect may move back, to the end of the pause before it (a whoosh into its cut). */
export const BEAT_BACK_MS = 400;

/** The pauses a spot effect can sit in (room for MIN_PAUSE_SPOT_MS after the edge). */
const usable = (pauses: readonly Span[]) => pauses.filter((p) => p.endMs - p.startMs >= MIN_PAUSE_SPOT_MS + PAUSE_EDGE_MS);

/**
 * Where a spot effect for a moment plays: in the pause the moment is in (from the moment; a whoosh `leadMs` before
 * it), else in the next pause within BEAT_REACH_MS (from its start: the beat after), else at the end of a pause that
 * ended within BEAT_BACK_MS before the moment (just before it). A whoosh tries the pause before ahead of the one after.
 * It plays for at most `playMs` and ends by the next word; null: no pause near with room for MIN_PAUSE_SPOT_MS.
 */
export function placeInPause(pauses: readonly Span[], t: number, playMs: number, o: { leadMs?: number; before?: boolean } = {}): Span | null {
  const lead = o.leadMs ?? 0;
  const room = usable(pauses);
  const fits = (x: Span | null) => (x && x.endMs - x.startMs >= MIN_PAUSE_SPOT_MS ? { startMs: Math.round(x.startMs), endMs: Math.round(x.endMs) } : null);
  const inside = () => {
    const p = room.find((q) => t >= q.startMs && t < q.endMs);
    if (!p) return null;
    const startMs = Math.max(p.startMs + PAUSE_EDGE_MS, t - lead);
    return fits({ startMs, endMs: Math.min(p.endMs, startMs + playMs) });
  };
  const after = () => {
    const p = room.find((q) => q.startMs >= t && q.startMs - t <= BEAT_REACH_MS);
    return p ? fits({ startMs: p.startMs + PAUSE_EDGE_MS, endMs: Math.min(p.endMs, p.startMs + PAUSE_EDGE_MS + playMs) }) : null;
  };
  const before = () => {
    const p = [...room].reverse().find((q) => q.endMs <= t && t - q.endMs <= BEAT_BACK_MS);
    return p ? fits({ startMs: Math.max(p.startMs + PAUSE_EDGE_MS, p.endMs - playMs), endMs: p.endMs }) : null;
  };
  return inside() ?? (o.before ? (before() ?? after()) : (after() ?? before()));
}

/** The scenes' flair moments on the output timeline: cuts to another place, punch-ins, props that appear. */
export interface FlairScene {
  id: string;
  startMs: number;
  endMs: number;
  place: string | null;
  /** Camera keys (on the output timeline) and their zoom, in time order: the first is where the shot starts. */
  camera?: readonly { atMs: number; zoom: number; ease: string }[];
  /** When each prop shows up (on the output timeline). */
  propsAt?: readonly number[];
}

export interface FlairMoment {
  kind: FlairKind;
  atMs: number;
  scene: string;
}

export function flairMoments(scenes: readonly FlairScene[]): FlairMoment[] {
  const sorted = [...scenes].sort((a, b) => a.startMs - b.startMs);
  const out: FlairMoment[] = [];
  sorted.forEach((s, i) => {
    const prev = sorted[i - 1];
    if (prev && s.place && prev.place !== s.place) out.push({ kind: 'whoosh', atMs: s.startMs, scene: s.id });
    const keys = s.camera ?? [];
    for (let k = 1; k < keys.length; k++) {
      const key = keys[k]!;
      if (key.ease === 'snap' && key.zoom - keys[k - 1]!.zoom >= PUNCH_IN_ZOOM && key.atMs > s.startMs && key.atMs < s.endMs) out.push({ kind: 'impact', atMs: key.atMs, scene: s.id });
    }
    for (const at of new Set(s.propsAt ?? [])) if (at >= s.startMs + PROP_APPEARS_AFTER_MS && at < s.endMs) out.push({ kind: 'pop', atMs: at, scene: s.id });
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
 * upper bound of its loudness there (it assumes the sound is at its peak all along), before the mixer's duck under the
 * voice, which lowers it further.
 */
export function spotsOverSpeech(cues: readonly (Span & { id: string; role: string; fadeInMs: number; fadeOutMs: number })[], peakRatio: (id: string) => number | null, words: readonly Span[]): OverSpeech[] {
  const out: OverSpeech[] = [];
  for (const c of cues) {
    if (c.role !== 'spot') continue;
    const under = words.filter((w) => Math.min(c.endMs, w.endMs) - Math.max(c.startMs, w.startMs) > OVER_WORD_TOLERANCE_MS);
    if (!under.length) continue;
    const overlapMs = under.reduce((n, w) => n + Math.min(c.endMs, w.endMs) - Math.max(c.startMs, w.startMs), 0);
    const amp = Math.max(...under.map((w) => envelopePeak(c, w)));
    const peak = peakRatio(c.id);
    out.push({ id: c.id, overlapMs, ratioDb: peak === null ? null : amp <= 0 ? null : +(peak - 20 * Math.log10(amp)).toFixed(1) });
  }
  return out;
}
