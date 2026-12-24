import type { ChannelSfx } from '@docengine/core';
import { FLAIR_LENGTH, FLAIR_PLAY_MS, FLAIR_SOUNDS, FLAIR_SPACING_MS, SPOT_LEAD_MS, SPOT_PRIORITY, WHOOSH_LEAD_MS, flairMoments, flairOf, spotFigure, wordsUnder, type SpotKind } from './flair.ts';
import { meaningless } from './meaning.ts';
import { AMBIENCE_LOOP_SECONDS, SPOT_SECONDS, type SceneSoundOutput, type SpotLength } from './prompt.ts';

/**
 * A story's sounds from the choreographer's answers (pure): an ambience bed
 * for each run of scenes in one place, and the spot effects on their words,
 * kept inside the channel's rules (docs/design/SOUND_EFFECTS.md):
 *
 * - A scene without an answer (simply staged, or not a stage scene) takes
 *   the ambience of the nearest answered scene in the same set; an answer of
 *   null is silence. Consecutive scenes of one section with the same
 *   ambience share one bed; a bed never crosses into the next section.
 * - From a section's start to its first word plus `sectionClearMs`, nothing
 *   plays: a bed starts after it, a spot effect inside it is dropped.
 * - Spot effects never overlap, at most `spot.maxPerMinute` in any minute;
 *   the later are dropped first.
 * - Beds fade in and out over a quarter of their length within `fadeMs`; a
 *   spot effect keeps its attack (20 ms) and fades out over `fadeMs.min` or
 *   a third of its length.
 *
 * Meaning first (SOUND-3, meaning.ts): a spot effect of the choreographer's
 * is kept only when its cue (the words it illustrates, or the action on
 * screen) is in its shot's words or staged action, and its description names
 * a thing; the rest are dropped with the reason (`meaning: true`).
 *
 * With SOUND-3's levels (flair.ts: a profile whose spot effects in a pause
 * are louder than SPOT_OVER_SPEECH_DB) the spot effects follow meaningSpots
 * instead: the choreographer's on (just before) their words, code's whoosh
 * on a cut to a new place or time and impact on the stressed reveal; each
 * with its own figure, quieter under the narrator's words than in a pause;
 * never two within 2 s, at most `spot.maxPerMinute` in any minute.
 */

export interface SoundScene {
  id: string;
  shotKey: string | null;
  /** On the output timeline. */
  startMs: number;
  endMs: number;
  sectionKey: string | null;
  /** Where it takes place: its set's picture (null: no set). */
  place: string | null;
  /** What the shot shows (SOUND-3): its description, objects and people's actions, and the staged props and set, as text. */
  action?: string;
  /** Its storyboard beat's purpose ('reveal', 'turn', 'transition', ...) and the beat (flair.ts). */
  purpose?: string | null;
  beat?: string | null;
}

/** A narration word on the output timeline, by the id the choreographer was given. */
export interface SoundWord {
  id: string;
  startMs: number;
  endMs: number;
  /** The word as written, with its punctuation (SOUND-3: a cue is matched against it; a sentence ends on "."). */
  text?: string;
}

export type SoundRole = 'ambience' | 'spot';
export type SoundLength = 'bed' | SpotLength;

export interface PlannedSound {
  id: string;
  role: SoundRole;
  length: SoundLength;
  /** As the choreographer wrote it (trimmed). */
  description: string;
  /** The shared library's key: one key, one request, one file. */
  key: string;
  /** What is generated: a bed's loop, a spot effect's length class. */
  seconds: number;
  loop: boolean;
  startMs: number;
  endMs: number;
  fadeInMs: number;
  fadeOutMs: number;
  sectionKey: string | null;
  scenes: string[];
  /** A spot effect's word id. */
  word: string | null;
  /** With flair only: what a spot effect is (the choreographer's action, or code's whoosh or impact). */
  kind?: SpotKind;
  /** A spot effect: the words or the action it illustrates (the choreographer's cue; code's reason for a whoosh or impact). */
  cue?: string;
  /** With SOUND-3's levels only: whether it plays over the narrator's words, and its own figure (dB below the voice). */
  underSpeech?: boolean;
  dbBelowVoice?: number;
}

export interface SoundPlan {
  sounds: PlannedSound[];
  /** Per section, the span where nothing plays (its start to its first word plus sectionClearMs). */
  clear: { sectionKey: string; startMs: number; endMs: number }[];
  /** What the rules left out, and why; `meaning`: left out as not about its shot (SOUND-3). */
  dropped: { what: string; why: string; meaning?: true }[];
  /** Scenes that took their ambience from another scene in the same set. */
  inherited: string[];
}

/** A bed shorter than this (once a section's first words are clear) is left out. */
export const MIN_BED_MS = 3000;
/** A spot effect with less room than this before its scene ends is left out. */
export const MIN_SPOT_MS = 500;
/**
 * A spot effect's fade in: long enough that a file starting off zero does not click (one that starts at its crest
 * leaves 49 dB less than itself above 2 kHz), short enough that its attack is kept (an impact's first 5 ms come out
 * 3.4 dB down and everything after whole). It was 20 ms: as a straight line, made sample by sample as the mixer now
 * makes it (its cueFades), that takes 15 dB off the first 5 ms, 9 off the next 5 and 2 off the 15 after.
 */
export const SPOT_FADE_IN_MS = 5;
/** The library key's version: a change to how a sound is asked for starts new keys. */
export const SFX_CACHE_VERSION = 'sfx-1';

/** A description as the library keys it: case, quotes, hyphens, spaces and closing punctuation do not make a new sound. */
export const normaliseSound = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\u2010-\u2012\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s.,;:!?]+$/, '');

/** The shared library's key of a sound: its kind, its length class and its normalised description. */
export const sfxCacheKey = (role: SoundRole, length: SoundLength, description: string): string => `${SFX_CACHE_VERSION}/${role}/${length}/${normaliseSound(description)}`;

/** What the provider is asked for, from the key's parts only (so one key is always one request). */
export const soundRequestText = (role: SoundRole, description: string): string =>
  role === 'ambience' ? `${normaliseSound(description)}. Steady background ambience, no music, no clear speech.` : `${normaliseSound(description)}. A single clean sound effect, no music, no speech.`;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const overlaps = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) => a.startMs < b.endMs && b.startMs < a.endMs;

export function planSounds(o: { scenes: readonly SoundScene[]; words: readonly SoundWord[]; answers: ReadonlyMap<string, SceneSoundOutput>; sfx: ChannelSfx; durationMs: number }): SoundPlan {
  const { sfx } = o;
  const scenes = [...o.scenes].sort((a, b) => a.startMs - b.startMs);
  const words = [...o.words].sort((a, b) => a.startMs - b.startMs);
  const dropped: SoundPlan['dropped'] = [];

  // Each section's clear span: from its first scene to its first word plus sectionClearMs.
  const clear: SoundPlan['clear'] = [];
  for (const key of [...new Set(scenes.map((s) => s.sectionKey).filter((k): k is string => k !== null))]) {
    const own = scenes.filter((s) => s.sectionKey === key);
    const startMs = Math.min(...own.map((s) => s.startMs));
    const endMs = Math.max(...own.map((s) => s.endMs));
    const first = words.find((w) => w.startMs >= startMs && w.startMs < endMs);
    clear.push({ sectionKey: key, startMs, endMs: Math.min(endMs, (first?.startMs ?? startMs) + sfx.sectionClearMs) });
  }
  const clearOf = (key: string | null) => clear.find((c) => c.sectionKey === key) ?? null;

  // Ambience per scene: its answer, else the nearest answered scene's in the same set.
  const inherited: string[] = [];
  const ambienceOf = (s: SoundScene): string | null => {
    if (!s.shotKey) return null;
    const own = o.answers.get(s.shotKey);
    if (own) return own.ambience;
    if (!s.place) return null;
    const donor = scenes
      .filter((d) => d.place === s.place && d.shotKey && o.answers.get(d.shotKey)?.ambience)
      .sort((a, b) => Math.abs(a.startMs - s.startMs) - Math.abs(b.startMs - s.startMs))[0];
    if (!donor) return null;
    inherited.push(s.id);
    return o.answers.get(donor.shotKey!)!.ambience;
  };
  type Run = { description: string; norm: string; sectionKey: string | null; startMs: number; endMs: number; scenes: string[] };
  const runs: Run[] = [];
  for (const s of scenes) {
    const a = ambienceOf(s);
    const norm = a ? normaliseSound(a) : '';
    const last = runs.at(-1);
    if (!a || !norm) continue;
    if (last && last.norm === norm && last.sectionKey === s.sectionKey && s.startMs <= last.endMs + 50) {
      last.endMs = Math.max(last.endMs, s.endMs);
      last.scenes.push(s.id);
    } else runs.push({ description: a.trim(), norm, sectionKey: s.sectionKey, startMs: s.startMs, endMs: s.endMs, scenes: [s.id] });
  }
  const sounds: PlannedSound[] = [];
  for (const r of runs) {
    const c = clearOf(r.sectionKey);
    const startMs = Math.max(r.startMs, c ? c.endMs : r.startMs);
    const endMs = Math.min(r.endMs, o.durationMs);
    if (endMs - startMs < MIN_BED_MS) {
      dropped.push({ what: `ambience "${r.description}"`, why: `shorter than ${MIN_BED_MS / 1000} s once the section's first words are clear` });
      continue;
    }
    const fade = Math.round(clamp((endMs - startMs) / 4, sfx.fadeMs.min, sfx.fadeMs.max));
    sounds.push({
      id: `amb-${sounds.length + 1}`,
      role: 'ambience',
      length: 'bed',
      description: r.description,
      key: sfxCacheKey('ambience', 'bed', r.description),
      seconds: AMBIENCE_LOOP_SECONDS,
      loop: true,
      startMs,
      endMs,
      fadeInMs: fade,
      fadeOutMs: fade,
      sectionKey: r.sectionKey,
      scenes: r.scenes,
      word: null,
    });
  }

  if (flairOf(sfx)) return { sounds: [...sounds, ...meaningSpots({ scenes, words, answers: o.answers, sfx, durationMs: o.durationMs, clear, dropped })], clear, dropped, inherited };

  // Spot effects on their words, inside their scenes, clear of the sections' first words, never on top of another.
  const byId = new Map(words.map((w) => [w.id, w]));
  const candidates: (Omit<PlannedSound, 'id'> & { at: number })[] = [];
  for (const s of scenes) {
    const answer = s.shotKey ? o.answers.get(s.shotKey) : undefined;
    for (const e of answer?.effects ?? []) {
      const what = `"${e.what.trim()}" on ${e.at} (${s.id})`;
      const w = byId.get(e.at);
      const mid = w ? (w.startMs + w.endMs) / 2 : NaN;
      if (!w || !(mid >= s.startMs && mid < s.endMs)) {
        dropped.push({ what, why: w ? 'its word is not in its scene' : 'its word is not in the brief' });
        continue;
      }
      const pointless = meaningless(e, shotOf(s, words));
      if (pointless) {
        dropped.push({ what, why: pointless, meaning: true });
        continue;
      }
      const startMs = Math.max(w.startMs, s.startMs);
      const endMs = Math.min(startMs + SPOT_SECONDS[e.length] * 1000, s.endMs, o.durationMs);
      if (endMs - startMs < MIN_SPOT_MS) {
        dropped.push({ what, why: 'too close to the end of its scene' });
        continue;
      }
      const c = clear.find((x) => overlaps(x, { startMs, endMs }));
      if (c) {
        dropped.push({ what, why: `over the narrator's first words of section ${c.sectionKey}` });
        continue;
      }
      candidates.push({
        role: 'spot',
        length: e.length,
        description: e.what.trim(),
        key: sfxCacheKey('spot', e.length, e.what),
        seconds: SPOT_SECONDS[e.length],
        loop: false,
        startMs,
        endMs,
        fadeInMs: SPOT_FADE_IN_MS,
        fadeOutMs: Math.min(sfx.fadeMs.min, Math.round((endMs - startMs) / 3)),
        sectionKey: s.sectionKey,
        scenes: [s.id],
        word: e.at,
        cue: e.cue.trim(),
        at: startMs,
      });
    }
  }
  candidates.sort((a, b) => a.at - b.at);
  const spots: PlannedSound[] = [];
  for (const { at: _at, ...c } of candidates) {
    const what = `"${c.description}" on ${c.word} (${c.scenes[0]})`;
    if (sfx.spot.maxPerMinute === 0) {
      dropped.push({ what, why: 'the channel has ambience only' });
      continue;
    }
    if (spots.some((p) => overlaps(p, c))) {
      dropped.push({ what, why: 'on top of another spot effect' });
      continue;
    }
    if (spots.filter((p) => p.startMs > c.startMs - 60_000).length >= sfx.spot.maxPerMinute) {
      dropped.push({ what, why: `more than ${sfx.spot.maxPerMinute} in a minute` });
      continue;
    }
    spots.push({ ...c, id: `spot-${spots.length + 1}` });
  }
  return { sounds: [...sounds, ...spots], clear, dropped, inherited };
}

type Candidate = Omit<PlannedSound, 'id'> & { kind: SpotKind; at: number; what: string };

/** A scene's words (by their midpoint) and what it shows, as the meaning rule reads them. */
export const shotOf = (s: Pick<SoundScene, 'startMs' | 'endMs' | 'action'>, words: readonly SoundWord[]) => ({
  words: words
    .filter((w) => (w.startMs + w.endMs) / 2 >= s.startMs && (w.startMs + w.endMs) / 2 < s.endMs)
    .map((w) => w.text ?? '')
    .join(' '),
  action: s.action ?? '',
});

/**
 * The spot effects with SOUND-3's levels: the choreographer's that mean something in their shot, each on (just
 * before) its word, inside its scene; a whoosh on a cut to a new place or time, ending at the cut; an impact on the
 * stressed word of a reveal. Clear of a section's first words (one that would reach them ends where they start, or is
 * left out); each with its figure: SPOT_OVER_SPEECH_DB under the voice over a word, the profile's in a pause. Never on
 * top of another nor closer than FLAIR_SPACING_MS to one; at most `spot.maxPerMinute` in any minute (a ceiling, never a
 * target): the choreographer's first, then the impact, then the whoosh, the earlier first.
 */
function meaningSpots(o: { scenes: readonly SoundScene[]; words: readonly SoundWord[]; answers: ReadonlyMap<string, SceneSoundOutput>; sfx: ChannelSfx; durationMs: number; clear: SoundPlan['clear']; dropped: SoundPlan['dropped'] }): PlannedSound[] {
  const { sfx, clear, dropped } = o;
  const byId = new Map(o.words.map((w) => [w.id, w]));
  const candidates: Candidate[] = [];
  const offer = (c: Omit<Candidate, 'startMs' | 'endMs' | 'fadeInMs' | 'fadeOutMs' | 'underSpeech' | 'dbBelowVoice'>, startMs: number, endMs: number) => {
    let span: { startMs: number; endMs: number } | null = { startMs: Math.max(0, Math.round(startMs)), endMs: Math.min(o.durationMs, Math.round(endMs)) };
    // Clear of a section's first words: one that starts before the clear span ends at it (a whoosh into a section).
    const hit = clear.find((x) => overlaps(x, span!));
    if (hit) span = hit.startMs - span.startMs >= MIN_SPOT_MS ? { startMs: span.startMs, endMs: hit.startMs } : null;
    if (!span) {
      dropped.push({ what: c.what, why: `over the narrator's first words of section ${hit!.sectionKey}` });
      return;
    }
    if (span.endMs - span.startMs < MIN_SPOT_MS) {
      dropped.push({ what: c.what, why: 'too close to the end of its scene' });
      return;
    }
    const underSpeech = wordsUnder(span, o.words).length > 0;
    candidates.push({ ...c, ...span, fadeInMs: SPOT_FADE_IN_MS, fadeOutMs: Math.min(sfx.fadeMs.min, Math.round((span.endMs - span.startMs) / 3)), underSpeech, dbBelowVoice: spotFigure(sfx, underSpeech) });
  };
  for (const s of o.scenes) {
    const answer = s.shotKey ? o.answers.get(s.shotKey) : undefined;
    for (const e of answer?.effects ?? []) {
      const what = `"${e.what.trim()}" on ${e.at} (${s.id})`;
      const w = byId.get(e.at);
      const mid = w ? (w.startMs + w.endMs) / 2 : NaN;
      if (!w || !(mid >= s.startMs && mid < s.endMs)) {
        dropped.push({ what, why: w ? 'its word is not in its scene' : 'its word is not in the brief' });
        continue;
      }
      const pointless = meaningless(e, shotOf(s, o.words));
      if (pointless) {
        dropped.push({ what, why: pointless, meaning: true });
        continue;
      }
      const startMs = Math.max(s.startMs, w.startMs - SPOT_LEAD_MS);
      offer(
        { kind: 'action', what, role: 'spot', length: e.length, description: e.what.trim(), key: sfxCacheKey('spot', e.length, e.what), seconds: SPOT_SECONDS[e.length], loop: false, sectionKey: s.sectionKey, scenes: [s.id], word: e.at, cue: e.cue.trim(), at: w.startMs },
        startMs,
        Math.min(startMs + SPOT_SECONDS[e.length] * 1000, s.endMs),
      );
    }
  }
  const sectionOf = new Map(o.scenes.map((s) => [s.id, s.sectionKey]));
  for (const m of flairMoments(o.scenes, o.words)) {
    const description = FLAIR_SOUNDS[m.kind];
    const length = FLAIR_LENGTH[m.kind];
    const startMs = m.kind === 'whoosh' ? m.atMs - WHOOSH_LEAD_MS : m.atMs - SPOT_LEAD_MS;
    offer(
      { kind: m.kind, what: `${m.kind} at ${(m.atMs / 1000).toFixed(1)} s (${m.scene})`, role: 'spot', length, description, key: sfxCacheKey('spot', length, description), seconds: SPOT_SECONDS[length], loop: false, sectionKey: sectionOf.get(m.scene) ?? null, scenes: [m.scene], word: m.word ?? null, cue: m.cue, at: m.atMs },
      startMs,
      startMs + FLAIR_PLAY_MS[m.kind],
    );
  }
  candidates.sort((a, b) => SPOT_PRIORITY[a.kind] - SPOT_PRIORITY[b.kind] || a.at - b.at);
  const kept: Candidate[] = [];
  // The most in any minute that holds c: the busiest 60 s window starts at one of the starts.
  const busiest = (set: readonly Candidate[], c: Candidate) => {
    const all = [...set, c];
    return Math.max(...all.filter((q) => q.startMs <= c.startMs && c.startMs < q.startMs + 60_000).map((q) => all.filter((x) => x.startMs >= q.startMs && x.startMs < q.startMs + 60_000).length));
  };
  for (const c of candidates) {
    if (sfx.spot.maxPerMinute === 0) dropped.push({ what: c.what, why: 'the channel has ambience only' });
    else if (kept.some((p) => overlaps(p, c))) dropped.push({ what: c.what, why: 'on top of another spot effect' });
    else if (kept.some((p) => Math.abs(p.startMs - c.startMs) < FLAIR_SPACING_MS)) dropped.push({ what: c.what, why: `closer than ${FLAIR_SPACING_MS / 1000} s to another spot effect` });
    else if (busiest(kept, c) > sfx.spot.maxPerMinute) dropped.push({ what: c.what, why: `more than ${sfx.spot.maxPerMinute} in a minute` });
    else kept.push(c);
  }
  return kept
    .sort((a, b) => a.startMs - b.startMs)
    .map(({ at: _at, what: _what, ...c }, i) => ({ id: `spot-${i + 1}`, ...c }));
}

/** Spot effects per minute and beds per minute of a plan (the density the report states). */
export const perMinute = (plan: Pick<SoundPlan, 'sounds'>, durationMs: number) => {
  const minutes = Math.max(durationMs, 1) / 60_000;
  const count = (role: SoundRole) => plan.sounds.filter((s) => s.role === role).length;
  return { spots: +(count('spot') / minutes).toFixed(2), beds: +(count('ambience') / minutes).toFixed(2) };
};

/** Sounds over a section's clear span (none in a plan; the 'sfx-levels' check holds the mix to it). */
export const overClear = (sounds: readonly Pick<PlannedSound, 'id' | 'startMs' | 'endMs'>[], clear: SoundPlan['clear']): string[] =>
  sounds.filter((s) => clear.some((c) => overlaps(c, s))).map((s) => s.id);
