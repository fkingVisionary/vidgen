import { AUTONOMY_LABELS, type AutonomyLevel } from '@docengine/core';
import { verdictWords } from './first-story-plan.ts';

/**
 * The Judge in the owner's words wherever a page shows it (KI-911): its verdict as a sentence, never its code
 * ("escalate", "send back"), and what one of its fixes is about, never "(*)" or a key ("SH004").
 */

/** "The Judge passed it", "The Judge asked for changes", "The Judge left it to you", "The Judge turned it down". */
export { verdictWords };

const SCENE = /^SH(\d+)([a-z]?)$/i;
const BEAT = /^VB(\d+)([a-z]?)$/i;
const NUMBER = /^\d+$/;

/** A key's number as it is said: no leading zeros, a letter after it kept ("004" → "4", "012" and "b" → "12b"). */
const said = (digits: string, letter = '') => `${Number(digits)}${letter.toLowerCase()}`;

/**
 * KI-911: one place a fix names, in plain words: a scene of the video by its number ("SH004" → "scene 4", "SH012b" →
 * "scene 12b"), a part of the narration ("VB04" → "narration part 4"), a part of the script by its number ("3" →
 * "part 3"). Null for anything else: it is shown as the Judge named it.
 */
export function placeWords(key: string): string | null {
  const k = key.trim();
  const scene = SCENE.exec(k);
  if (scene) return `scene ${said(scene[1]!, scene[2])}`;
  const beat = BEAT.exec(k);
  if (beat) return `narration part ${said(beat[1]!, beat[2])}`;
  return NUMBER.test(k) ? `part ${said(k)}` : null;
}

/** Any text with each scene or narration key in it said plainly ("the map in SH004" → "the map in scene 4"). */
export const keysSaid = (text: string): string => text.replace(/\b(?:(?:shot|scene)s? (?=SH\d))?((?:SH|VB)\d+[a-z]?)\b/gi, (said, key: string) => placeWords(key) ?? said);

/** A scene by its key, where it starts a line: "SH012" → "Scene 12". A key of another shape is kept ("Scene 7-alt"). */
export function sceneName(key: string): string {
  const place = placeWords(key);
  return place?.startsWith('scene ') ? `Scene ${place.slice('scene '.length)}` : `Scene ${key.trim()}`;
}

/**
 * What is folded under "Details", as lines to read on a phone: a list the server joined with " · " (a render's
 * faults, one a scene) is one line each, every scene or narration key is said plainly, and a line that starts with one
 * starts with a capital ("SH004: the map" → "Scene 4: the map"). A text with no such list is one line, as it was.
 */
export function detailLines(text: string): string[] {
  return text
    .split(' · ')
    .map((line) => keysSaid(line.trim()).replace(/^(?:scene|narration part) \d/, (start) => start.charAt(0).toUpperCase() + start.slice(1)))
    .filter((line) => line !== '');
}

/**
 * What a fix is about, in words: nothing when it is about the whole thing ("*", or no target); each place it names by
 * its plain name (placeWords), several of one kind said once ("scenes 4, 10"); and anything else as the Judge named it.
 */
export function fixTargetWords(target: string | null | undefined): string | null {
  const t = target?.trim() ?? '';
  if (!t || t === '*') return null;
  const parts = t.split(/[\s,;]+/).filter((x) => x && !/^(?:and|&)$/i.test(x));
  const places = parts.map(placeWords);
  // Words of the Judge's own around a key ("the map in SH004"): kept, with each scene or narration key said plainly.
  if (!parts.length || places.some((p) => p === null)) return keysSaid(t);
  const named = places as string[];
  if (named.length === 1) return named[0]!;
  // "scenes 4, 10", "narration parts 4, 5", "parts 2, 3": the kind once, in the plural, where they are all of one kind.
  const kinds = new Set(named.map((p) => p.replace(/ [^ ]+$/, '')));
  if (kinds.size > 1) return named.join(', ');
  const kind = [...kinds][0]!;
  return `${kind}s ${named.map((p) => p.slice(kind.length + 1)).join(', ')}`;
}

/** A score beside the verdict: "The Judge passed it · 8.4/10". */
export const verdictLine = (verdict: string, score: number | null | undefined): string => `${verdictWords(verdict)}${score === null || score === undefined ? '' : ` · ${score.toFixed(1)}/10`}`;

/**
 * KI-911: where the studio's own checking stands, as the server names it, without the server's label for the step in
 * front ("Gate 1: the research dossier" → "the research dossier"). Null when it names none.
 */
export function stageSaid(stage: string | null | undefined): string | null {
  const s = stage?.replace(/^\s*Gate \d+:\s*/i, '').trim() ?? '';
  return s || null;
}

/** KI-911: a channel's level as the server labels it, without its code ("L1 Two gates: …" → "Two gates: …"). */
export const levelSaid = (label: string): string => label.replace(/^\s*L\d+\s+/, '');

/** PH-5: a channel's level by its name alone ("Manual", "Two gates"), as its page's list names it: never its code. */
export const levelName = (level: AutonomyLevel): string => levelSaid(AUTONOMY_LABELS[level]).split(/[:(]/)[0]!.trim();

/**
 * What the studio's own checker did with a step, in the owner's words (KI-911: never "escalated" or "sent back"). A
 * word the page does not know is said as it came, in lower case.
 */
const ACTION_WORDS: Readonly<Record<string, string>> = {
  APPROVED: 'approved',
  SENT_BACK: 'asked for a fix',
  ESCALATED: 'left it to you',
  STARTED: 'started',
  REGENERATED: 'new takes',
  ADVISED: 'advised',
  REJECTED: 'not commissioned',
};
export const actionWords = (action: string): string => ACTION_WORDS[action] ?? action.toLowerCase().replace(/_/g, ' ');
