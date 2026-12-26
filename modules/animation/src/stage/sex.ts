import type { CastCharacterSpec } from '@docengine/core';
import { noteDrawn } from '../cast/asked.ts';
import { plainCharacter } from './plan.ts';
import { plainWords, type WordsOf } from './plain-words.ts';
import type { MemberSex } from './rules.ts';
import type { CastPlanCharacter } from './types.ts';

/**
 * A reused drawing shows the man or the woman the story's person is (SEX-1, KI-842).
 *
 * The art director reuses an approved library drawing for a person of the story and says in its own words who they are
 * ("A woman, a generic unidentifiable cash-depot worker"; "Woman in her forties, brown hair in a low ponytail"). The
 * drawing was made for another story from the library's words, which may never have said ("A generic, unidentifiable
 * cash-depot worker of 2009 Stockholm"), and was approved as it came out. Story 1's narration says "a pregnant
 * employee feared a miscarriage" over a depot worker drawn as a young man (the SYS-7 cut's third reviewer said so): a
 * reused drawing kept the look it was first given, whatever the plan said of the person now.
 *
 * - Who: the plan's words say a man or a woman (personSexOf: a word for one person, "man", "woman", "lady", an age "in
 *   her forties", a beard not denied, "pregnant"); words for both, or for neither, say nothing.
 * - Asked: before any scene uses a person the plan reuses, the render's re-check of approved people
 *   (CastLibrary.recheck) is told a CLAIM about their base drawing (sexClaimOf): for a woman, that the drawing does not
 *   plainly show a woman (it reads as a man, or as nobody in particular), since a viewer reads a plain figure as a man;
 *   for a man, that it plainly shows a woman. Asked once for each drawing and sex: the answer is kept on the drawing's
 *   QA record (sexChecked) and never asked again. Not asked for a woman whose face the words hide (a mask, a balaclava,
 *   seen from behind): no drawing of her can plainly show a woman, and she would be drawn again in every render. Nor
 *   of a drawing made with its owner's note (KI-980): where they asked "make her a man", the claim is true of it, and
 *   would have it drawn back by the next render. Its own check asked whether it is the person described, told that note.
 * - Fixed: a drawing the claim holds for is marked, and drawn again in the same render from the plan's words (planSpec,
 *   which the library then keeps) told the claim; its poses go with it. Drawn again once: the new drawing is kept as
 *   checked (a redraw from words that say who the person is), so no person is drawn again render after render. Where no
 *   redraw passes its QA, the drawing it had is kept, and kept as checked: the person as they were is better than
 *   nobody (as a thing in the hands, KI-701).
 */

const DECADES = '(?:teens|twenties|thirties|forties|fifties|sixties|seventies|eighties|nineties|\\d0s)';
const AGE = `(?:early |mid-?|late )?${DECADES}`;
/** Words that make one person a man: never a pronoun or a relation ("his wife", "her husband" name someone else). */
const MAN = new RegExp(`\\b(?:man|male|boy|gentleman|mr|in his ${AGE})\\b`, 'i');
const WOMAN = new RegExp(`\\b(?:woman|female|girl|lady|mrs|ms|pregnant|in her ${AGE})\\b`, 'i');
const FACIAL_HAIR = /\b(?:beards?|bearded|moustaches?|mustaches?|stubble|whiskers|goatee|sideburns)\b/i;
/** Facial hair said NOT to be there ("no beard or moustache", which coherentMembers gives every woman of a group). */
const NO_FACIAL_HAIR = /\b(?:no|without|never)\s+(?:a\s+|any\s+)?(?:facial hair|beards?|moustaches?|mustaches?|stubble|whiskers|goatee|sideburns)(?:\s*(?:,|or|and|nor)\s*(?:a\s+|any\s+)?(?:facial hair|beards?|moustaches?|mustaches?|stubble|whiskers|goatee|sideburns))*|\bbeardless\b/gi;
/** Words that hide a person's face: no drawing of them can plainly show a woman. */
const FACE_HIDDEN = /\b(?:masks?|masked|balaclavas?|faceless|silhouettes?|silhouetted|visors?|hooded|(?:seen|shown|drawn) from behind|back to the (?:viewer|camera)|face (?:hidden|covered)|(?:hidden|covered) face)\b/i;

type Words = { name?: string | null; description?: string | null; costume?: string | null; features?: string | null; genericFigure?: string | null };

const textOf = (w: Words): string => [w.name, w.description, w.costume, w.features, w.genericFigure].filter(Boolean).join(' ; ');

/** Whom one person's words make them: a man, a woman, or null where they say both or neither. */
export function personSexOf(w: Words): MemberSex | null {
  const text = textOf(w).replace(NO_FACIAL_HAIR, ' ');
  const man = MAN.test(text) || FACIAL_HAIR.test(text);
  const woman = WOMAN.test(text);
  return man && !woman ? 'man' : woman && !man ? 'woman' : null;
}

/** Whether these words hide the person's face (a mask, a balaclava, a silhouette, seen from behind). */
export const faceHidden = (...words: Words[]): boolean => words.some((w) => FACE_HIDDEN.test(textOf(w)));

/** The claim the re-check is asked of a drawing of a person who is `want` (and what a redraw is told when it holds). */
export const SEX_CLAIMS: Readonly<Record<MemberSex, string>> = {
  woman: 'the person is a woman, but the drawing does not plainly show one (it reads as a man, or as nobody in particular)',
  man: 'the person is a man, but the drawing plainly shows a woman',
};
export const sexClaimOf = (want: MemberSex): string => SEX_CLAIMS[want];

/** The sex a drawing was checked for (seen by the re-check, or drawn again for it), from its QA record; null: never. */
export function sexCheckedOf(qa: unknown): MemberSex | null {
  const s = (qa as { sexChecked?: { sex?: unknown } } | null)?.sexChecked?.sex;
  return s === 'man' || s === 'woman' ? s : null;
}

/**
 * What a QA record keeps once a drawing was checked for a sex: `by` 'seen' (the claim did not hold), 'redrawn', or 'kept'
 * (no redraw passed its QA, so the picture it had is kept: the person as they were is better than nobody).
 */
export function withSexChecked(qa: unknown, sex: MemberSex, by: 'seen' | 'redrawn' | 'kept', at: string): Record<string, unknown> {
  return { ...((qa && typeof qa === 'object' ? qa : {}) as Record<string, unknown>), sexChecked: { sex, by, at } };
}

/** A library row as the claims read it. */
export interface SexRow extends Words {
  key: string;
  qa: unknown;
}

/**
 * The reused people whose base drawing the re-check is asked about (key → the sex the plan makes them): each person the
 * plan reuses (a person it draws new is drawn from its own words) whose words say a man or a woman and whose drawing
 * was never checked for it, but a woman whose face the plan's or the library's words hide, and a drawing made with its
 * owner's note.
 */
export function sexClaims(plan: readonly CastPlanCharacter[], rows: readonly SexRow[]): Map<string, MemberSex> {
  const out = new Map<string, MemberSex>();
  for (const row of rows) {
    const c = plan.find((x) => x.key === row.key);
    const want = c ? personSexOf(c) : null;
    if (!c?.reuse || !want || sexCheckedOf(row.qa) === want) continue;
    if (want === 'woman' && faceHidden(c, row)) continue;
    if (noteDrawn(row.qa)) continue;
    out.set(row.key, want);
  }
  return out;
}

/**
 * The spec a reused person is drawn again from when their drawing showed the wrong sex: the plan's words (what would
 * put text into the picture taken out, as for a person drawn new), the library's where the plan's are empty; the
 * library's key, basis and likeness. The library keeps these words, so the next plan's reuse reads who they are.
 * `staged` (a channel with staging rules, KI-978): only the writing goes out of them, never a clause with a cap in it.
 */
export function planSpec(c: CastPlanCharacter, row: CastCharacterSpec, staged = false): CastCharacterSpec {
  const said = { description: c.description, costume: c.costume, features: c.features, genericFigure: c.genericFigure };
  const bare = (x: string | null, of: WordsOf = 'person') => plainWords(x ?? '', of).text;
  const plain = staged
    ? {
        description: bare(said.description),
        costume: bare(said.costume, 'thing'),
        features: bare(said.features),
        genericFigure: bare(said.genericFigure),
      }
    : plainCharacter(said).character;
  const or = (mine: string | null | undefined, theirs: string | null | undefined, max: number) => ((mine ?? '').trim() || (theirs ?? '').trim()).slice(0, max);
  return {
    ...row,
    name: or(c.name, row.name, 120),
    description: or(plain.description, row.description, 800),
    role: or(c.role, row.role, 200),
    costume: or(plain.costume, row.costume, 400),
    features: or(plain.features, row.features, 300),
    ...(row.basis === 'REAL_LABELLED' && (plain.genericFigure ?? '').trim() ? { genericFigure: plain.genericFigure!.trim().slice(0, 400) } : {}),
  };
}
