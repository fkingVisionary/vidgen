import type { ChannelSfx } from '@docengine/core';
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
}

/** A narration word on the output timeline, by the id the choreographer was given. */
export interface SoundWord {
  id: string;
  startMs: number;
  endMs: number;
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
}

export interface SoundPlan {
  sounds: PlannedSound[];
  /** Per section, the span where nothing plays (its start to its first word plus sectionClearMs). */
  clear: { sectionKey: string; startMs: number; endMs: number }[];
  dropped: { what: string; why: string }[];
  /** Scenes that took their ambience from another scene in the same set. */
  inherited: string[];
}

/** A bed shorter than this (once a section's first words are clear) is left out. */
export const MIN_BED_MS = 3000;
/** A spot effect with less room than this before its scene ends is left out. */
export const MIN_SPOT_MS = 500;
/** A spot effect's fade in: its attack is kept. */
export const SPOT_FADE_IN_MS = 20;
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

/** Sounds over a section's clear span (none in a plan; the 'sfx-levels' check holds the mix to it). */
export const overClear = (sounds: readonly Pick<PlannedSound, 'id' | 'startMs' | 'endMs'>[], clear: SoundPlan['clear']): string[] =>
  sounds.filter((s) => clear.some((c) => overlaps(c, s))).map((s) => s.id);
