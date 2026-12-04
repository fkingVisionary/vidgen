import { CastQaVision, type CastQaKeyout, type ChannelStyleGuideContent } from '@docengine/core';
import type { ChatImage } from '@docengine/providers';
import sharp from 'sharp';
import { z } from 'zod';
import { anchorIsStyleOnly, flatLook, lookWords, presenterDescribed, visualPolicy, withArticle } from '../visual-policy.ts';

/**
 * Asset QA (Revision 2, Q3): every newly generated cast picture is checked
 * before it may be reused. Two halves:
 *
 * - deterministic key-out checks on the keyed sprite (no model): the canvas
 *   border keyed out transparent (a dark or busy background is not), the
 *   subject a sensible part of the canvas (3–80 %), and a clean edge (not
 *   too many half-transparent pixels: speckle, a background that half
 *   keyed out);
 * - one cheap vision call (ANIMATION_QA_MODEL, default the provider's
 *   default) on the original and the keyed sprite next to the channel's style
 *   anchor: one figure, full body, plain white background, the anchor's
 *   style, period-appropriate, no text, a clean key-out.
 *
 * A failure is regenerated with a new seed (at most twice), then the item is
 * REJECTED and staging avoids it.
 *
 * On a channel with a presenter the vision call also says whether the
 * picture could pass for the presenter (CastQaVisionWithPresenter): a
 * generated look-alike fails, since the presenter is drawn only from its own
 * master. On a channel whose anchors are style only (anchorIsStyleOnly) it
 * also says whether a SET shows the place it was asked for and not the
 * anchor's own place (rightPlace: a copy of the anchor's room fails). History
 * & Economics, which has neither, is asked exactly what it always was.
 */

export const QA_TASK = 'animation.cast-qa';
export const QA_PROMPT_VERSION = 'animation-cast-qa-1.4-2026-12-07';

export const KEYOUT_LIMITS = {
  /** At least this share of the canvas border must be transparent. */
  minBorderTransparent: 0.97,
  minSubjectArea: 0.03,
  maxSubjectArea: 0.8,
  /** At most this share of the subject's pixels may be half transparent. */
  maxPartialAlpha: 0.2,
} as const;

/** The key-out checks of a keyed sprite (its trimmed PNG, where it sat, the canvas size). */
export async function keyoutChecks(sprite: Uint8Array, bbox: { x: number; y: number; width: number; height: number }, canvas: { width: number; height: number }): Promise<CastQaKeyout> {
  const { data, info } = await sharp(sprite).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = canvas.width;
  const H = canvas.height;
  // The border of the canvas: outside the bbox is transparent by construction; the bbox's own pixels that lie on the
  // canvas border are read from the sprite.
  let border = 0;
  let clear = 0;
  const alphaAt = (cx: number, cy: number): number => {
    const x = cx - bbox.x;
    const y = cy - bbox.y;
    if (x < 0 || y < 0 || x >= info.width || y >= info.height) return 0;
    return data[(y * info.width + x) * 4 + 3]!;
  };
  const visit = (x: number, y: number) => {
    border++;
    if (alphaAt(x, y) === 0) clear++;
  };
  for (let x = 0; x < W; x++) {
    visit(x, 0);
    visit(x, H - 1);
  }
  for (let y = 1; y < H - 1; y++) {
    visit(0, y);
    visit(W - 1, y);
  }
  let opaque = 0;
  let partial = 0;
  for (let i = 3; i < data.length; i += 4) {
    const a = data[i]!;
    if (a === 0) continue;
    opaque++;
    if (a < 255) partial++;
  }
  const borderTransparent = border ? clear / border : 1;
  const subjectArea = opaque / (W * H);
  const partialAlpha = opaque ? partial / opaque : 0;
  const problems: string[] = [];
  if (borderTransparent < KEYOUT_LIMITS.minBorderTransparent) problems.push(`the background did not key out at the canvas edge (${Math.round(borderTransparent * 100)}% of the border transparent): not a plain white background, or the subject is cut off`);
  if (subjectArea < KEYOUT_LIMITS.minSubjectArea) problems.push(`the subject is tiny or blank (${(subjectArea * 100).toFixed(1)}% of the canvas)`);
  if (subjectArea > KEYOUT_LIMITS.maxSubjectArea) problems.push(`the subject fills ${Math.round(subjectArea * 100)}% of the canvas: the background did not key out`);
  if (partialAlpha > KEYOUT_LIMITS.maxPartialAlpha) problems.push(`a dirty key-out: ${Math.round(partialAlpha * 100)}% of the subject is half transparent`);
  const round = (v: number) => Math.round(v * 10_000) / 10_000;
  return { ok: problems.length === 0, borderTransparent: round(borderTransparent), subjectArea: round(subjectArea), partialAlpha: round(partialAlpha), problems };
}

export type QaKind = 'character' | 'pose' | 'prop' | 'set';

/** The vision verdict on a channel with a presenter: also whether the picture could pass for it. */
export const CastQaVisionWithPresenter = CastQaVision.extend({ resemblesPresenter: z.boolean() });

/** A verdict as judged: resemblesPresenter only on a channel with a presenter, rightPlace only where the anchors are style only. */
export type QaVerdict = CastQaVision & { resemblesPresenter?: boolean; rightPlace?: boolean | null };

/** What a set is also asked where the anchors are style only: the place asked for, never the anchor's own (null for other kinds). */
const RIGHT_PLACE = { rightPlace: z.boolean().nullable() };

/** The schema the vision call answers in: with the look-alike check on a channel with a presenter, and the right-place check where the anchors are style only. */
export const qaVisionSchema = (guide: Pick<ChannelStyleGuideContent, 'profile'>): z.ZodType<QaVerdict> => {
  const v = visualPolicy(guide.profile);
  const base = v.presenter ? CastQaVisionWithPresenter : CastQaVision;
  return anchorIsStyleOnly(v) ? base.extend(RIGHT_PLACE) : base;
};

/** The QA's system prompt: the channel's look and visual policy (the guide version's profile) are what each check judges against. */
export function qaSystemPrompt(guide: ChannelStyleGuideContent): string {
  const v = visualPolicy(guide.profile);
  const background =
    v.lighting === 'dramatic'
      ? `sprites stand on a plain, pure white background (no scenery, no dark or coloured background, no floor shadow); the figure's own ${lookWords(v)} are this channel's look, never a fault; sets: true (a set carries dramatic light, atmosphere, depth and perspective).`
      : 'sprites stand on a plain, pure white, evenly lit background (no scenery, no dark or coloured background, no floor shadow); sets: true when the scene is flat and evenly lit.';
  const style = flatLook(v) ? 'line weight, wobbly outline, head-to-body proportions, flat colours' : `line weight, bold closed outline, proportions, ${lookWords(v)}`;
  const period = v.periodCostume
    ? 'clothes, objects and setting fit the period given; a figure must wear a recognisable period costume (a bare, unclothed blob is false).'
    : 'clothes, objects and setting fit the time and place given; a figure must be clothed for them (a bare, unclothed blob is false).';
  // The presenter is drawn only from its own master: a generated picture that could pass for it is never stored.
  const presenterCheck = v.presenter
    ? `\n- resemblesPresenter: true when the picture shows the channel's presenter, ${presenterDescribed(v.presenter)}, or any figure or object that could pass for it (its defining traits together, a copy or a variation of it); the presenter is never generated, so true fails the picture.`
    : '';
  // The anchors show how the channel draws, never what a picture shows: a set that repeats the anchor's place fails.
  const placeCheck = anchorIsStyleOnly(v)
    ? `\n- rightPlace (SETS ONLY, else null): the CANDIDATE shows the place the ITEM describes, with its own architecture, furniture and layout. The STYLE ANCHOR is a DIFFERENT place, shown only for its drawing style: a candidate that repeats the anchor's room, buildings, furniture or composition instead of the place asked for (a "chapel" that is the anchor's room with an altar in it, a "study" walled with the anchor's house fronts) is false, and so is one that is not recognisably the place described.`
    : '';
  return `You are the art QA of ${withArticle(v.descriptor)}. You check ONE newly generated picture before it enters the cast library.

THE CHANNEL'S LOOK: ${guide.visualStyle.promptFragment}. Banned looks: ${guide.visualStyle.bannedLooks.join(', ') || 'none'}.

Judge real defects strictly and small details loosely: a different moustache, hair length or shade of a colour than the brief is FINE (true). A false "false" leaves a scene empty, a false "true" puts a broken picture in every later video.
Judge each check for the ITEM'S KIND: a SET is a full background scene (scenery, sky, floor and walls are expected; only people make it fail); a sprite (character, pose, prop) is one figure or object on white.
- singleFigure: exactly one person (characters and poses), or exactly one object (props); for a set: no people at all. Three heads on one body, two people, a crowd, or eyes scattered off the face are false. A PROP with a face, eyes, a mouth, arms or legs (an object drawn as a character) is false.
- fullBody: the whole figure or object is in the picture, head to feet, nothing cropped (sets: true).
- plainWhiteBackground: ${background}
- matchesStyleAnchor: drawn in the same style as the STYLE ANCHOR image (${style}). If no anchor is shown, judge against the channel's look.
- periodAppropriate: ${period}
- sameCharacter (POSES ONLY, else null): the CANDIDATE is the same person as the BASE DRAWING: same face shape, same facial hair (a beard stays a beard), same hair, same hat and costume colours. A new pose, expression or gesture is expected; a different face or a lost beard is false.
- noText: no letters, words, numbers or signatures anywhere in the picture.
- keyoutClean: in the KEYED SPRITE (shown flattened on mid-grey: the grey IS the transparency, never a fault), no parts of the figure are missing and no white patches remain around it; sets: true.${presenterCheck}${placeCheck}
- issues: short, concrete problems that would look wrong on screen (empty when none).`;
}

export function qaPrompt(a: { kind: QaKind; description: string; period: string | null; anchored: boolean }): string {
  return [
    `ITEM: a ${a.kind} — ${a.description}`,
    ...(a.kind === 'pose' ? ['The BASE DRAWING image is this character as already approved: the pose must be the same person.'] : []),
    `PERIOD: ${a.period ?? 'as the description says'}`,
    a.anchored ? 'Images: STYLE ANCHOR (the approved style), then CANDIDATE (as generated), then KEYED SPRITE (cut out, on a checker of transparency shown as grey).' : 'Images: CANDIDATE (as generated), then KEYED SPRITE. No style anchor is set for this channel yet: judge the style against the channel look.',
    'Return the checks.',
  ].join('\n');
}

/** The keyed sprite flattened onto a mid-grey, so the model can see the cut (transparency as grey, not as white). */
export async function onGrey(sprite: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await sharp(sprite).flatten({ background: '#8a8a8a' }).resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).png().toBuffer());
}

/** An image shrunk for a vision call (cheap: ≤ 512 px on its long side). */
export async function forVision(bytes: Uint8Array, side = 512): Promise<ChatImage['data']> {
  return new Uint8Array(await sharp(bytes).resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true }).png().toBuffer());
}

/**
 * Whether a verdict passes. Only real defects fail a picture: the wrong number
 * of figures (for a set: any person in it; for a prop: a face or limbs), text,
 * and for a sprite a cropped figure. Style, period, the brief's small details
 * and the cut-out are advisory: the strict version rejected 19 of 52 good
 * pictures (a background judged by the sprite rules, a keyed sprite shown on
 * grey called "a grey background", a thick moustache instead of a thin one),
 * which left scenes empty. The key-out itself is checked by code, the style by
 * the contact-sheet review and the look judge.
 */
/**
 * A set whose right-place check got no answer (null, or the key missing) where
 * the anchors are style only: the one guard against the anchor's place being
 * copied was not made, so the set is unchecked (DRAFT), never used as passed.
 * Only `true` passes; `false` rejects (visionPassed).
 */
export function placeUnanswered(v: QaVerdict, kind: QaKind, guide: Pick<ChannelStyleGuideContent, 'profile'>): boolean {
  return kind === 'set' && anchorIsStyleOnly(visualPolicy(guide.profile)) && v.rightPlace !== true && v.rightPlace !== false;
}

export function visionPassed(v: QaVerdict, kind: QaKind = 'character'): boolean {
  // A generated look-alike of the channel's presenter (drawn only from its own master) fails whatever its kind.
  if (v.resemblesPresenter === true) return false;
  // A set that shows the style anchor's place instead of its own is another place on screen (where the anchors are style only).
  // No answer at all is not a pass either: placeUnanswered leaves such a set unchecked.
  if (kind === 'set') return v.singleFigure && v.noText && v.rightPlace !== false;
  // A pose of a different-looking person is a different character on screen (the guide lost his beard between poses).
  if (kind === 'pose' && v.sameCharacter === false) return false;
  return v.singleFigure && v.noText && v.fullBody;
}

/** The failed checks of a verdict, in words. */
export function visionReasons(v: QaVerdict, kind: QaKind = 'character'): string[] {
  const out: string[] = [];
  const named: [keyof CastQaVision, string][] = [
    ['singleFigure', 'not a single figure'],
    ['fullBody', 'not full body'],
    ['plainWhiteBackground', 'not on a plain white background'],
    ['matchesStyleAnchor', 'does not match the style anchor'],
    ['periodAppropriate', 'not period-appropriate'],
    ['noText', 'has text in it'],
    ['keyoutClean', 'the key-out is not clean'],
  ];
  const hard: (keyof CastQaVision)[] = kind === 'set' ? ['singleFigure', 'noText'] : ['singleFigure', 'noText', 'fullBody'];
  for (const [k, words] of named) if (v[k] === false && hard.includes(k)) out.push(kind === 'set' && k === 'singleFigure' ? 'has people in it' : words);
  if (kind === 'pose' && v.sameCharacter === false) out.push('not the same person as the base drawing');
  if (kind === 'set' && v.rightPlace === false) out.push("shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described");
  if (v.resemblesPresenter === true) out.push("looks like the channel's presenter (drawn only from its own master, never generated)");
  return [...out, ...v.issues];
}

export { CastQaVision };
