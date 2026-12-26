import { CastQaVision, type CastQaKeyout, type ChannelStyleGuideContent } from '@docengine/core';
import type { ChatImage } from '@docengine/providers';
import sharp from 'sharp';
import { z } from 'zod';
import { anchorIsStyleOnly, flatLook, lookWords, presenterDescribed, visualPolicy, withArticle } from '../visual-policy.ts';
import type { OwnFace } from './own-face.ts';
import { namesSceneThing } from './prompts.ts';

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
 * anchor's own place (rightPlace: a copy of the anchor's room fails), and of a
 * CHARACTER or a POSE two more things: whether the body is built like the
 * anchor's figure (matchesProportions: a clear difference fails), and every
 * drawing defect it can see (drawingDefects: two pupils in one eye, a third
 * arm, a melted outline, a held object hanging in the air; any one fails).
 * For those it is shown one more image, the face enlarged (faceCloseUp):
 * small features cannot be judged at sprite scale. Since QA 1.9 (FIX-AT-SOURCE, SW-049) a figure there is also alone
 * (otherThings: a helicopter beside the head, a building behind the legs; any one fails), its hands are counted arm by
 * arm, and it is shown one image more, its arms, hands and legs enlarged (bodyCloseUp): story 1's third render showed
 * crew drawn with helicopters around them and poses with a third hand that the QA of the time passed. Since LABEL-1 a figure there is also held to its brief
 * (offBrief): clothes that are not the brief's (a skirt and a bodice for "a jerkin and hose") and a face that
 * contradicts the clothes or the brief (a thick moustache on a figure dressed as a woman) are listed, and any entry
 * fails; a shade, a hat brim or a moustache's length stays a small detail. Since QA 1.12 (CUT-4) a figure there with blood,
 * wounds or gore its brief does not ask for, or a pose that raises or uses a thing with an empty hand (story 1's
 * "stamp raised" was an empty raised fist), has a drawing defect; and a PROP or a SET is searched for its own defects
 * (objectDefects: red drips on a box, a place standing on blank paper; any one fails), told to the retry without
 * naming them (toldReasons). A failure is a rejection
 * with its reason, so the next attempt is told what to avoid. History &
 * Economics, which has none of this, is asked exactly what it always was (its
 * prompts are frozen by its golden file).
 */

export const QA_TASK = 'animation.cast-qa';
export const QA_PROMPT_VERSION = 'animation-cast-qa-1.13-2026-12-25';

/**
 * A face or a mask drawn as a racial caricature is a drawing defect whatever the brief says (CUT-3, KI-705): story 1's
 * fourth render drew a robber's balaclava as a black face with big pale lips and pale rings round the eyes, which reads
 * as blackface, and both checks of the time passed it. A mask is one plain colour with plain holes.
 */
export const CARICATURE_RULE =
  'A face or a mask drawn as a racial caricature is a defect whatever the ITEM says: dark skin or a dark mask drawn with big pale, white, pink or red lips, or with pale rings round the eyes, reads as blackface ("a black mask with big pale lips reads as blackface"), and so does any feature exaggerated as racist cartoons do; a balaclava or a stocking mask is one plain colour, its eye and mouth holes plain openings';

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

/**
 * A set is a place drawn to every edge of the picture (CUT-4): story 1's cash depot was painted as a cutaway on a sheet
 * of blank white paper, and the stage showed the paper round the building as part of the place. Paper is near white
 * reached from the picture's edge. On story 1's twelve sets the depot's covered 25% of the picture and all of its edge;
 * every other set's at most 0.8% of the picture and 4.3% of the edge (a pale sky or a white wall meeting the edge is a
 * little of it, never most of it).
 */
export const PAPER_LIMITS = {
  /** Near white: every channel at least this… */
  white: 236,
  /** …and the channels at most this far apart (a pale colour is not paper). */
  grey: 18,
  /** The picture is measured this many pixels wide. */
  side: 400,
  /** Paper: the near white reached from the edge covers at least this share of the edge… */
  minBorder: 0.6,
  /** …and at least this share of the picture. */
  minArea: 0.1,
} as const;

/** A place asked for as white or blank (a white backdrop, a snowfield, fog): white at its edges is the place itself. */
export const WHITE_PLACE = /\b(?:white|blank|empty|plain|bare|pale)\s+(?:back(?:drop|ground)s?|screens?|stages?|paper|pages?|cards?|void|fields?|studios?|rooms?|walls?|space|sky)\b|\bsnow|\bblizzard|\bwhite-?out\b|\bfog|\bmist/i;

/** What the paper check measured on a set's picture (the picture as the stage shows it, cropped to the frame). */
export interface CastQaPaper {
  ok: boolean;
  /** The share of the picture's edge that is paper. */
  border: number;
  /** The share of the picture that is paper. */
  area: number;
  problems: string[];
}

/**
 * The paper check of a set's picture (CUT-4, PAPER_LIMITS): near white flooded in from the edge, failed when it covers
 * most of the edge and a tenth of the picture. Made on every set painted, before its vision check (a picture on paper
 * is painted again, told so, without paying for the check), and on an approved set when it is used again. A place
 * asked for as white or blank (WHITE_PLACE) is not checked.
 */
export async function paperChecks(picture: Uint8Array, description = ''): Promise<CastQaPaper> {
  if (WHITE_PLACE.test(description)) return { ok: true, border: 0, area: 0, problems: [] };
  const { data, info } = await sharp(picture).flatten({ background: '#ffffff' }).resize({ width: PAPER_LIMITS.side }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const C = info.channels;
  const pale = (i: number) => {
    const r = data[i * C]!;
    const g = data[i * C + 1]!;
    const b = data[i * C + 2]!;
    const lo = Math.min(r, g, b);
    return lo >= PAPER_LIMITS.white && Math.max(r, g, b) - lo <= PAPER_LIMITS.grey;
  };
  const seen = new Uint8Array(W * H);
  const queue = new Int32Array(W * H);
  let tail = 0;
  const reach = (i: number) => {
    if (seen[i] || !pale(i)) return;
    seen[i] = 1;
    queue[tail++] = i;
  };
  const edge: number[] = [];
  for (let x = 0; x < W; x++) edge.push(x, (H - 1) * W + x);
  for (let y = 1; y < H - 1; y++) edge.push(y * W, y * W + W - 1);
  for (const i of edge) reach(i);
  for (let head = 0; head < tail; head++) {
    const i = queue[head]!;
    const x = i % W;
    if (x > 0) reach(i - 1);
    if (x < W - 1) reach(i + 1);
    if (i >= W) reach(i - W);
    if (i < (H - 1) * W) reach(i + W);
  }
  const border = edge.filter((i) => seen[i]).length / edge.length;
  const area = tail / (W * H);
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const paper = border >= PAPER_LIMITS.minBorder && area >= PAPER_LIMITS.minArea;
  return {
    ok: !paper,
    border: round(border),
    area: round(area),
    problems: paper ? [`blank paper round the place (${Math.round(area * 100)}% of the picture, ${Math.round(border * 100)}% of its edge): draw the place to every edge of the picture, with no white margin, border or paper around it`] : [],
  };
}

export type QaKind = 'character' | 'pose' | 'prop' | 'set';

/** The vision verdict on a channel with a presenter: also whether the picture could pass for it. */
export const CastQaVisionWithPresenter = CastQaVision.extend({ resemblesPresenter: z.boolean() });

/** A verdict as judged: resemblesPresenter only on a channel with a presenter; rightPlace, matchesProportions and drawingDefects only where the anchors are style only. */
export type QaVerdict = CastQaVision & { resemblesPresenter?: boolean; rightPlace?: boolean | null; matchesProportions?: boolean | null; drawingDefects?: string[]; offBrief?: string[]; parts?: FigureParts | null; otherThings?: string[]; objectDefects?: string[]; rightThing?: boolean | null; faces?: PoseFaces | null; standsAsReference?: boolean | null };

/** What a set is also asked where the anchors are style only: the place asked for, never the anchor's own (null for other kinds). */
const RIGHT_PLACE = { rightPlace: z.boolean().nullable() };

/**
 * What a character or a pose is also asked where the anchors are style only: the anchor's build (null for other
 * kinds, and with no anchor), its drawing defects, and where it contradicts its brief (clothes not the brief's, a face
 * at odds with the clothes), each in a few words ([] when clean, and for other kinds). All are required keys: an
 * answer without them is no answer.
 */
const PART = z.number().int().min(0).max(20);

/**
 * What the QA counts of a figure, as it sees them (PILOT-FIX-4): story 1's second render showed extra limbs and odd
 * eyes the open list of defects let through. More than one head, or more than two arms, hands, legs or eyes, fails
 * the picture whatever else the answer says; fewer is a part the pose hides.
 */
export const FigureParts = z.object({ heads: PART, arms: PART, hands: PART, legs: PART, eyes: PART });
export type FigureParts = z.infer<typeof FigureParts>;

/** The parts a figure has too many of, in words ("3 arms"); none when it was not counted. */
export function extraParts(p: FigureParts | null | undefined): string[] {
  if (!p) return [];
  const most = { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 } as const;
  return (Object.keys(most) as (keyof typeof most)[]).filter((k) => p[k] > most[k]).map((k) => `${p[k]} ${k} (one person has ${most[k] === 1 ? 'one head' : `two ${k}`})`);
}

const FIGURE_CHECKS = {
  matchesProportions: z.boolean().nullable(),
  drawingDefects: z.array(z.string().trim().min(1).max(200)).max(8),
  offBrief: z.array(z.string().trim().min(1).max(200)).max(6),
  parts: FigureParts.nullable(),
  otherThings: z.array(z.string().trim().min(1).max(200)).max(6),
  objectDefects: z.array(z.string().trim().min(1).max(200)).max(6),
};

/** Which way a pose's figure is drawn facing: an edge of the picture, or the viewer (when in doubt too). */
export const PoseFaces = z.enum(['left', 'right', 'viewer']);
export type PoseFaces = z.infer<typeof PoseFaces>;

/**
 * What QA 1.13 also asks where the anchors are style only (KI-980): of a prop, whether it is the thing asked for; of a
 * pose, which way it faces and whether it only stands as the base drawing does, both recorded and never a fault. Each
 * may be left out or null: an answer without them reads as before.
 */
const NEW_CHECKS = {
  rightThing: z.boolean().nullable().optional(),
  faces: PoseFaces.nullable().optional(),
  standsAsReference: z.boolean().nullable().optional(),
};

/** A figure: the kinds whose build and drawing defects are checked. */
const isFigure = (kind: QaKind): boolean => kind === 'character' || kind === 'pose';

/** An object or a place: the kinds whose own defects (objectDefects) are checked where the anchors are style only. */
const isThing = (kind: QaKind): boolean => kind === 'prop' || kind === 'set';

/** Whether this guide's figures get the build and defect checks, and the face close-up. */
export const checksFigures = (guide: Pick<ChannelStyleGuideContent, 'profile'>, kind: QaKind): boolean => isFigure(kind) && anchorIsStyleOnly(visualPolicy(guide.profile));

/** Why a figure built unlike the anchor's is rejected (the next attempt reads it). */
export const PROPORTIONS_REASON = "the body is not built like the style reference's figure: draw the same size of head against the body and arms and legs as thin as the reference's";

/** The schema the vision call answers in: with the look-alike check on a channel with a presenter, and the right-place check where the anchors are style only. */
export const qaVisionSchema = (guide: Pick<ChannelStyleGuideContent, 'profile'>): z.ZodType<QaVerdict> => {
  const v = visualPolicy(guide.profile);
  const base = v.presenter ? CastQaVisionWithPresenter : CastQaVision;
  return anchorIsStyleOnly(v) ? base.extend(RIGHT_PLACE).extend(FIGURE_CHECKS).extend(NEW_CHECKS) : base;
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
    ? `\n- rightPlace (SETS ONLY, else null): the CANDIDATE shows the place the ITEM describes, with its own architecture, furniture and layout. The STYLE ANCHOR is a DIFFERENT place, shown only for its drawing style: a candidate that repeats the anchor's room, buildings, furniture or composition instead of the place asked for (a "chapel" that is the anchor's room with an altar in it, a "study" walled with the anchor's house fronts) is false, and so is one that is not recognisably the place described. Answer true or false for EVERY set, never null: an ITEM that describes a plain or abstract backdrop (a colour field, a split or blank stage, a simple surface with a few objects) is true when the CANDIDATE is that backdrop with nothing of the anchor's place, false when it shows the anchor's room or some other place.`
    : '';
  // Where the anchors are style only, a figure is also held to the anchor's build, and searched for drawing defects.
  const figureChecks = anchorIsStyleOnly(v)
    ? `\n- matchesProportions (CHARACTERS AND POSES ONLY, else null): the CANDIDATE's body is built like the figure in the STYLE ANCHOR: the same size of head against the body, the same thickness of arms and legs, the same simple hands and feet. Judge the build only, never the person (another face, hair and costume are expected). false only for a difference anyone sees at a glance: thick, muscular or realistically shaped arms or legs where the anchor's are thin, a small head where the anchor's is large, a tall realistic body where the anchor's is small, a heavy detailed face where the anchor's is a few lines. null when no STYLE ANCHOR is shown.
- drawingDefects (CHARACTERS AND POSES ONLY, else []): every drawing defect plainly in the picture, each in a few words that name the part ("two pupils in the left eye", "a third arm", "the right hand has seven fingers", "the drum floats beside the hip"); [] when the drawing is clean. Look at the FACE CLOSE-UP for the face. Check each of these: every eye has exactly one pupil; two eyes, one nose and one mouth, as far as the style draws them; two arms, two legs, two hands, and a believable number of fingers on each hand; no doubled or merged features, no stray or extra limbs, no extra head; no broken, open or melted outlines; anything held or worn touches the hand or the body it belongs to (nothing hangs in the air); no text, signature or watermark. A person sitting, or bent over a desk, a table, a bench or a counter, has that seat or that furniture drawn under or before them: one sitting on air with no chair, or stamping on a table that is not there, is a defect ("sits on air with no chair"); sitting on the floor or the ground needs nothing. A CHARACTER (the base drawing, not a pose) holds and carries nothing: a thing in its hands or carried on it is a defect ("carries two boxes"), because whatever it holds would stay in every pose drawn from it. A POSE the ITEM says raises, holds, uses or shows a thing has that thing in the hand: an empty raised fist where the ITEM says the person raises a stamp is a defect ("raises an empty fist: no stamp"). Blood, wounds or gore the ITEM does not ask for are a defect ("blood on the shirt"). ${CARICATURE_RULE}. The style's own simplifications are NOT defects where the STYLE ANCHOR draws the same way (dot eyes, a face with no nose, mitten hands), and a part hidden by the pose (the far eye of a profile, an arm behind the back, closed eyes) is not missing. List only what you can plainly see: a guess is not a defect. Any entry fails the picture, which is then drawn again and told what you wrote.
- parts (CHARACTERS AND POSES ONLY, else null): COUNT what you see of the figure, one by one: heads, arms, hands, legs and eyes (an eye behind glasses counts; an eye or a limb the pose, a mask or a held thing hides does not). Count the hands arm by arm: trace each arm from its shoulder to its end, where its hand is; then look for any other hand anywhere (on a hip, at the side, behind the back, beside the head, resting on a folded arm): a hand that is not at the end of one of the two arms counts too, so folded arms with a hand also on the hip are three hands. Use the BODY CLOSE-UP for the arms and hands. One person has one head and at most two of each of the others: more fails the picture, whatever else you answer.
- otherThings (CHARACTERS AND POSES ONLY, else []): everything drawn in the picture that is neither the person nor something they wear or hold, each in a few words with where it is ("a small blue helicopter beside the head", "a car cut off at the right edge", "a building behind the legs"); [] when the person stands alone on the white. Look at every edge and corner and around the head: a small, faint or half-hidden thing counts. Something the ITEM's pose names as what the person sits on, leans on or holds is not an entry; whatever else the ITEM says about where they are, what they stand by or what their story is, the picture holds nothing but the person. Any entry fails the picture, which is then drawn again.
- offBrief (CHARACTERS AND POSES ONLY, else []): where the figure plainly is not the person the ITEM describes, each in a few words ("a skirt and a laced bodice where the brief says a jerkin and hose", "a thick moustache on a figure dressed as a woman"); [] when it is. Check two things. THE CLOTHES are the brief's garments, of the kind the brief names: a jerkin is not a bodice, hose are not a skirt, a felt hat is not a bonnet, a basket or an apron the brief never mentions is not its costume. THE FACE AND THE CLOTHES agree with each other and with the brief (a man, a woman, as the brief says or its clothes show): a beard or a moustache on a figure dressed as a woman, or a woman's dress, bodice or bonnet on a figure the brief makes a man, is an entry unless the brief asks for it. Judge real contradictions strictly and small details loosely: another shade of a colour, a different hat brim, hair length, a thicker or thinner moustache on a man, a missing button are never entries. Any entry fails the picture, which is then drawn again and told what you wrote.
- objectDefects (PROPS AND SETS ONLY, else []): every defect plainly in the object or the place, each in a few words ("red drips run down the right box", "the place stands on blank white paper"); [] when it is clean. Check: no blood, wounds, gore, or red drips or splashes the ITEM does not ask for (a cracked box is not a bleeding one); a SET is a full scene that fills the whole picture to every edge, so a place drawn on a sheet of blank paper, with a white margin or border round it (a cutaway standing on white), is an entry; white the place itself has (a white sky, a white wall, snow) is not. List only what you can plainly see: a guess is not a defect. Any entry fails the picture, which is then drawn again.
- rightThing (PROPS ONLY, else null): false only when the CANDIDATE is plainly another KIND of thing than the one the ITEM names (a car where the ITEM is a helicopter, a chair where it is a safe). true when it is that kind of thing, however simply it is drawn and whatever its shade, size, make or small parts. null when the ITEM does not plainly say what kind of thing it is, or you cannot tell.
- faces (POSES ONLY, else null): the way the person's face and body are turned, by the edges of the CANDIDATE as you look at it, never by the person's own left and right: 'right' when plainly turned toward its right edge, 'left' when plainly turned toward its left edge, 'viewer' when they face you, when the face and the body are turned different ways, or when you are in doubt. This is a record, never a fault: whichever way they face, name it in no other check and in no issue, whatever the ITEM says.
- standsAsReference (POSES ONLY, else null): true when the CANDIDATE only stands as the BASE DRAWING does and does nothing of what the ITEM's pose says; false when it does it. This is a record, never a fault: name it in no other check and in no issue.`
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
- keyoutClean: in the KEYED SPRITE (shown flattened on mid-grey: the grey IS the transparency, never a fault), no parts of the figure are missing and no white patches remain around it; sets: true.${presenterCheck}${placeCheck}${figureChecks}
- issues: short, concrete problems that would look wrong on screen (empty when none).`;
}

const expected = (what: string): string =>
  `This prop is ${what}: they are expected and never a fault (singleFigure is true for exactly one of it).`;
/** What the check of a thing with a face or legs of its own is told of them (ownFaceOf, KI-980). */
const ITS_OWN_FACE: Record<OwnFace, string> = {
  // A shark, told of "the legs such an animal has", could come with legs and not fail for them.
  animal: expected(
    'an animal, with the face, the mouth and the limbs its kind has (a dog has four legs, a fish or a snake has none)',
  ),
  likeness: expected('a thing made with a face or a figure of its own'),
  // A right drawing of a horse and cart failed twice over: for the horse's legs, and as two things (KI-981).
  harness:
    'This prop is an animal in harness: an animal, with the face, the mouth and the legs its kind has, and what it ' +
    'pulls or carries. Both are expected and never a fault: singleFigure is true for the animal (or the team of them ' +
    'the ITEM names) together with the one thing it pulls or carries, and fullBody is false where either of them is ' +
    'missing or cut off.',
};

/**
 * Where an owner's note counts, by what it is of: whether the picture is the thing, the place or the person asked for.
 * Every other check is as it was. What is said of a person or a place is often a complaint ("her collar is torn"),
 * which asks for no torn collar.
 */
const STILL_A_FAULT = 'and a fault they complain of is still a fault';
const ASKED_FOR: Record<QaKind, string> = {
  prop: 'kind of thing than the ITEM names, it is the thing asked for (rightThing)',
  set:
    "place than the ITEM describes, it is the place asked for (rightPlace), but never the STYLE ANCHOR's own place, " +
    STILL_A_FAULT,
  character:
    'person, face or costume than the ITEM describes, it is the one asked for and no entry of offBrief, ' +
    STILL_A_FAULT,
  // Said of the one pose: its person may be without the hat they have in every other.
  pose:
    'face, hair or costume than the ITEM describes or the BASE DRAWING shows, it is the one asked for: no entry of ' +
    `offBrief, and no reason for sameCharacter to be false, ${STILL_A_FAULT}`,
};

/**
 * What the check of a drawing made again is told of its owner's note (KI-980): the painter is told it, and the check,
 * told only what the thing was first called, took the sledgehammer its owner asked for to be a wrong crowbar; a street
 * asked for in place of a square, or a man in place of a woman, fails the same way untold, each try of it paid for.
 * `what`: the drawing it was said of.
 */
const askedByOwner = (note: string, kind: QaKind, what = 'it'): string =>
  `Its owner had ${what} drawn again and said: "${note.trim().replace(/\s+/g, ' ')}". Where that asks for another ` +
  `${ASKED_FOR[kind]}; it changes no other check.`;

/**
 * `note`: what the owner of the drawing it is painted over says of it. `personNote`: a pose's, the note the drawing of
 * its person was made with (noteDrawn).
 */
export function qaPrompt(a: {
  kind: QaKind;
  description: string;
  period: string | null;
  anchored: boolean;
  closeUp?: boolean;
  bodyCloseUp?: boolean;
  ownFace?: OwnFace | null;
  note?: string;
  personNote?: string;
}): string {
  return [
    `ITEM: a ${a.kind} — ${a.description}`,
    ...(a.personNote ? [askedByOwner(a.personNote, 'character', 'the person of the BASE DRAWING')] : []),
    ...(a.note ? [askedByOwner(a.note, a.kind)] : []),
    ...(a.ownFace ? [ITS_OWN_FACE[a.ownFace]] : []),
    // "Only the cart, please": the horse that is gone is no fault then.
    ...(a.ownFace === 'harness' && a.note ? ['Where its owner asks for one of the two alone, that one is enough.'] : []),
    ...(a.kind === 'pose' ? ['The BASE DRAWING image is this character as already approved: the pose must be the same person.'] : []),
    `PERIOD: ${a.period ?? 'as the description says'}`,
    a.anchored ? 'Images: STYLE ANCHOR (the approved style), then CANDIDATE (as generated), then KEYED SPRITE (cut out, on a checker of transparency shown as grey).' : 'Images: CANDIDATE (as generated), then KEYED SPRITE. No style anchor is set for this channel yet: judge the style against the channel look.',
    ...(a.closeUp ? ['The FACE CLOSE-UP image is the top of the same figure enlarged on white: look there for the small defects of the face (pupils, eyes, mouth) that cannot be seen at the size of the whole figure.'] : []),
    ...(a.bodyCloseUp ? ['The BODY CLOSE-UP image is the rest of the same figure enlarged on white (its arms, hands and legs): count the arms and hands there, one by one.'] : []),
    'Return the checks.',
  ].join('\n');
}

/** The keyed sprite flattened onto a mid-grey, so the model can see the cut (transparency as grey, not as white). */
export async function onGrey(sprite: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await sharp(sprite).flatten({ background: '#8a8a8a' }).resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).png().toBuffer());
}

/** The face close-up: the top half of the figure, at most 1.2 times as wide as it is tall, enlarged to 768 px on its long side. */
export const FACE_CLOSE_UP = { share: 0.5, aspect: 1.2, side: 768 } as const;

/**
 * The top of a keyed sprite enlarged on white, for the QA to judge the face in: at the size of the whole figure
 * (512 px for a 1024 canvas) an eye is a dozen pixels, and two pupils in one eye went through every check. A simple
 * top-of-figure crop: the upper half of the figure's own height (the head, on any look this code draws; on the
 * giant-headed cartoon all of it), centred on where its pixels are. Null when the sprite is empty.
 */
export async function faceCloseUp(sprite: Uint8Array): Promise<Uint8Array | null> {
  const { data, info } = await sharp(sprite).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const opaque = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]! > 0;
  const rowHas = (y: number) => {
    for (let x = 0; x < info.width; x++) if (opaque(x, y)) return true;
    return false;
  };
  let top = 0;
  while (top < info.height && !rowHas(top)) top++;
  if (top >= info.height) return null;
  let bottom = info.height - 1;
  while (bottom > top && !rowHas(bottom)) bottom--;
  const height = Math.max(1, Math.round((bottom - top + 1) * FACE_CLOSE_UP.share));
  let sum = 0;
  let n = 0;
  for (let y = top; y < top + height; y++) {
    for (let x = 0; x < info.width; x++) {
      if (!opaque(x, y)) continue;
      sum += x;
      n++;
    }
  }
  if (!n) return null;
  const width = Math.min(info.width, Math.max(1, Math.round(height * FACE_CLOSE_UP.aspect)));
  const left = Math.min(info.width - width, Math.max(0, Math.round(sum / n - width / 2)));
  const cut = await sharp(sprite).extract({ left, top, width, height }).flatten({ background: '#ffffff' }).png().toBuffer();
  return new Uint8Array(await sharp(cut).resize({ width: FACE_CLOSE_UP.side, height: FACE_CLOSE_UP.side, fit: 'inside', kernel: 'lanczos3' }).png().toBuffer());
}

/** The body close-up: the figure from this share of its height down, enlarged to 768 px on its long side. */
export const BODY_CLOSE_UP = { from: 0.35, side: 768 } as const;

/**
 * The arms, hands and legs of a keyed sprite enlarged on white (QA 1.9): the figure from BODY_CLOSE_UP.from of its own
 * height to its feet, as wide as its pixels reach there. On the giant-headed cartoon the body is the lower half of the
 * figure, a few dozen pixels wide at the size of the whole figure, and a third hand on a hip went through every
 * check. Null when the sprite is empty.
 */
export async function bodyCloseUp(sprite: Uint8Array): Promise<Uint8Array | null> {
  const { data, info } = await sharp(sprite).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const opaque = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]! > 0;
  const rowHas = (y: number) => {
    for (let x = 0; x < info.width; x++) if (opaque(x, y)) return true;
    return false;
  };
  let top = 0;
  while (top < info.height && !rowHas(top)) top++;
  if (top >= info.height) return null;
  let bottom = info.height - 1;
  while (bottom > top && !rowHas(bottom)) bottom--;
  const from = top + Math.floor((bottom - top + 1) * BODY_CLOSE_UP.from);
  let left = info.width;
  let right = -1;
  for (let y = from; y <= bottom; y++) {
    for (let x = 0; x < info.width; x++) {
      if (!opaque(x, y)) continue;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  if (right < left) return null;
  const cut = await sharp(sprite).extract({ left, top: from, width: right - left + 1, height: bottom - from + 1 }).flatten({ background: '#ffffff' }).png().toBuffer();
  return new Uint8Array(await sharp(cut).resize({ width: BODY_CLOSE_UP.side, height: BODY_CLOSE_UP.side, fit: 'inside', kernel: 'lanczos3' }).png().toBuffer());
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
  // A set or a prop with a defect of its own (QA 1.12: gore not asked for, a place on blank paper).
  if (kind === 'set') return v.singleFigure && v.noText && v.rightPlace !== false && !v.objectDefects?.length;
  if (isThing(kind) && v.objectDefects?.length) return false;
  // A prop that is plainly another thing than the one asked for (QA 1.13: a car for a helicopter); no answer passes.
  if (kind === 'prop' && v.rightThing === false) return false;
  // A pose of a different-looking person is a different character on screen (the guide lost his beard between poses).
  if (kind === 'pose' && v.sameCharacter === false) return false;
  // A figure built unlike the anchor's, or with a drawing defect (where the anchors are style only: else the keys are absent).
  // A figure that is not the brief's person (clothes not the brief's, a face at odds with them): another person on screen.
  // A figure that is not alone in its picture (QA 1.9): anything drawn besides the person and what they wear or hold.
  if (isFigure(kind) && (v.matchesProportions === false || !!v.drawingDefects?.length || !!v.offBrief?.length || extraParts(v.parts).length > 0 || !!v.otherThings?.length)) return false;
  return v.singleFigure && v.noText && v.fullBody;
}

/** How a drawing defect reads among an attempt's reasons. */
export const DEFECT_PREFIX = 'drawing defect: ';
/** How a contradiction of the brief reads among an attempt's reasons (the next attempt is told it). */
export const OFF_BRIEF_PREFIX = 'not the brief: ';
/** How a thing drawn besides the person reads among an attempt's reasons (QA 1.9). */
export const NOT_ALONE_PREFIX = 'not alone in the picture: ';
/**
 * How a retry is told about those things: never by name (the image model draws every thing it is told of, so "a
 * helicopter beside the head" would draw it again), only that the person is drawn alone.
 */
export const NOT_ALONE_RETRY = 'something besides the person was drawn in the picture: draw only the person, alone on plain white, with nothing beside, behind or around them';
/** How a thing a base drawing holds or carries reads among a re-check's reasons (KI-701): asked of a BASE drawing only. */
export const CARRIES_PREFIX = 'holds or carries: ';
/**
 * How a base drawing's retry is told about a thing it held or carried (KI-701): never by name, which draws it again
 * ("Fix: carries two boxes" gave the masked man his boxes back), only that the hands are empty.
 */
export const CARRIES_RETRY = 'the person was drawn holding or carrying something: draw them with both hands empty, holding and carrying nothing';
/** A base drawing's reason about a thing it holds or carries: the re-check's (CARRIES_PREFIX) or the asset QA's ("carries two boxes"). */
const CARRY_WORDS = /^(?:drawing defect: )?(?:carr(?:y|ies|ying)|hold(?:s|ing)?)\b/i;
/** A reason that is about a thing the base drawing holds or carries (told as CARRIES_RETRY, kept rather than lost on a failed redraw). */
export const carryReason = (r: string): boolean => r.startsWith(CARRIES_PREFIX) || CARRY_WORDS.test(r);

/** Why a prop that is plainly another kind of thing than the one asked for is drawn again (KI-980). */
export const WRONG_THING_REASON = 'plainly another kind of thing than the one asked for';
/**
 * Whether the only thing wrong with a prop is that it is another thing than the one asked for (KI-980). Such a picture
 * is drawn again once; the check may be the one that is wrong, and a shot without its thing is worse than a shot with
 * an odd one, so after a second "no" the picture is kept, marked (wrongThing in service.ts).
 */
export const onlyWrongThing = (v: QaVerdict | null): boolean =>
  v?.rightThing === false && visionPassed({ ...v, rightThing: null }, 'prop');

/** How a retry is told about blood, wounds or drips it was not asked for (QA 1.12): never by name, which draws them again. */
export const GORE_RETRY = 'marks of injury or mess were drawn that the description does not ask for: draw everything clean and whole, exactly as described';
/** How a set's retry is told about blank paper round the place (CUT-4): as what to draw, never the paper by name. */
export const PAPER_RETRY = 'the place did not fill the picture: draw it as a full scene that fills the whole picture, its ground, walls and sky drawn right out to every edge and corner';
const GORE_WORDS = /\b(?:blood\w*|bleed\w*|gore|gory|wounds?|wounded|injur\w*|drips?|dripping|splatter\w*|guts)\b/i;
const PAPER_WORDS = /\b(?:paper|margins?)\b|\bwhite (?:borders?|edges?|space)\b/i;

/**
 * An attempt's reasons (or a redraw's notes) as the image model is told them, for a picture of this kind: the image
 * model draws every thing it is told of. For a person, a thing drawn besides the person, and any reason that names a
 * vehicle, an aircraft or a hangar ("a helicopter floats beside the face"), becomes NOT_ALONE_RETRY (never for a prop
 * or a set, which may be that very thing: a helicopter prop's retry was told to draw a person). A thing a base drawing
 * holds or carries, whatever it is, becomes CARRIES_RETRY (KI-701; never for a pose, which may hold what its action
 * needs). Blood or drips not asked for become GORE_RETRY, and a set's blank paper PAPER_RETRY (QA 1.12, CUT-4).
 */
export function toldReasons(reasons: readonly string[], kind: QaKind = 'character'): string[] {
  const told = (r: string): string =>
    kind === 'character' && carryReason(r)
      ? CARRIES_RETRY
      : isFigure(kind) && (r.startsWith(NOT_ALONE_PREFIX) || namesSceneThing(r))
        ? NOT_ALONE_RETRY
        : GORE_WORDS.test(r)
          ? GORE_RETRY
          : kind === 'set' && PAPER_WORDS.test(r)
            ? PAPER_RETRY
            : r;
  return [...new Set(reasons.map(told))];
}

// ── What the next try is told, where the anchors are style only (KI-980) ────────

/**
 * What a drawing is to be, in the words of its request: a retry says it again instead of naming what came out wrong.
 * Given only where the anchors are style only; without it a retry is told as ever (retryPrompt).
 */
export interface RetryWords {
  /** Who the person is ("a stern woman in her fifties"). */
  person?: string | null;
  costume?: string | null;
  features?: string | null;
  /** The seat or the desk a pose needs (furnitureOf). */
  furniture?: string | null;
  /** How this channel's figures are built (STICK_BUILD), where its prompts say so. */
  build?: string | null;
  /** What a prop is, by its own noun ("a helicopter"); none where nothing names it (plainThing). */
  thing?: string | null;
  /** Its owner asked for it again: their note is in the request, as its fix. */
  asked?: boolean;
  /**
   * A pose of a person their owner had drawn again: the base drawing (its first reference) shows them as asked, and the
   * words here may still say how they were.
   */
  changed?: boolean;
  /** The thing has a face or legs of its own (own-face.ts). */
  ownFace?: boolean;
  /** It is an animal with what it pulls or carries, which is never to be drawn as one of the two (harness.ts). */
  inHarness?: boolean;
}

/** What a picture is told to be where writing was found in it: never "no text", which is text in its words. */
const plainSurfaces = (kind: QaKind): string =>
  isFigure(kind)
    ? 'draw everything the person wears or holds with a plain, blank surface'
    : kind === 'set'
      ? 'draw every sign, board, screen, page and label in the place as a plain blank shape'
      : 'draw every surface of it plain and blank';
const NAMES_WRITING =
  /\b(?:text|letters?|lettering|words?|writing|written|numbers?(?!\s+of\b)|numerals?|digits?|logos?|signature|watermark)\b/i;
const FURNITURE = '(?:chair|seat|stool|bench|desk|table|counter)';
const NAMES_SEAT = new RegExp(
  `\\bon (?:thin )?air\\b|\\bmid-?air\\b|\\b(?:no|without an?|without|missing) ${FURNITURE}\\b` +
    `|\\b${FURNITURE}\\b.*\\b(?:not there|missing|absent)\\b`,
  'i',
);
const NAMES_EMPTY_HAND = /\bempty (?:raised )?(?:fist|hand)s?\b/i;
const NAMES_FLOATING = /\b(?:float\w*|hover\w*|hang(?:s|ing)? in (?:the )?air|not touching)\b/i;
/** A part of the body too many, which may be said to float as well. */
const NAMES_EXTRA = /\b(?:extra|third|second|fourth|another|stray|spare|\d)\b/i;
const NAMES_CARICATURE = /\b(?:blackface|caricature\w*|racist|lips?|rings? (?:a?round|about))\b/i;
const NAMES_MASK = /\b(?:masks?|balaclavas?)\b/i;
const NAMES_OUTLINE = /\b(?:outlines?|unfinished|uncolou?red|melt\w*|smudg\w*|left white|(?:broken|open) lines?)\b/i;
const NAMES_FACE = /\b(?:faces?|eyes?|mouths?|smil\w*|character)\b/i;
/** Words for a man or a woman; a German or a human is neither. */
const MAN_OR_WOMAN =
  '(?!(?:hu|ger|ro)m[ae]n)[a-z]*m[ae]n|females?|males?|girls?|boys?|lad(?:y|ies)|beard\\w*|mou?stach\\w*|stubble';
const CHILDREN = 'child(?:ren)?|kids?|teen\\w*|bab(?:y|ies)|girls?|boys?';
const AGED = 'elderly|aged|adults?|(?:old|young)(?:er)?|(?:twen|thir|for|fif|six|seven|eigh|nine)ties';
/**
 * What can be wrong with who a person is, whatever they wear: a man for a woman, a child for a man, an old man for a
 * young one. Beside each, the words of a request that say how it is right ("a judge in her fifties").
 */
const WHO_THEY_ARE: readonly { fault: RegExp; said: RegExp }[] = [
  {
    fault: new RegExp(`\\b(?:${MAN_OR_WOMAN})\\b`, 'i'),
    said: new RegExp(
      `\\b(?:${MAN_OR_WOMAN}|he|him|his|she|hers?|clean-shaven|(?:grand)?(?:mother|father|son|daughter)|wife|husband` +
        '|widow(?:er)?|sister|brother|nun|monk|queen|king|waitress|actress|hostess|stewardess)\\b',
      'i',
    ),
  },
  {
    fault: new RegExp(`\\b(?:${CHILDREN})\\b`, 'i'),
    said: new RegExp(`\\b(?:${CHILDREN}|${AGED}|${MAN_OR_WOMAN})\\b`, 'i'),
  },
  {
    // An old man, and never an old coat.
    fault: /\b(?:elderly|ages?|aged|adults?|(?:old|young)(?:er)?\s+(?:wo)?m[ae]n|years old)\b/i,
    said: new RegExp(`\\b(?:${CHILDREN}|${AGED})\\b`, 'i'),
  },
];

/** A part of a figure, and how it is right (partTold). */
const PARTS: readonly [RegExp, string][] = [
  [/\bheads?\b/i, 'draw one head, whole, on one body'],
  [/\b(?:eyes?|pupils?|eyebrows?)\b/i, 'draw a simple face, its eyes alike and each with exactly one pupil'],
  [
    /\b(?:arms?|hands?|fingers?|thumbs?|fists?|elbows?)\b/i,
    'draw exactly two arms, each whole and ending in one simple hand',
  ],
  [/\b(?:legs?|foot|feet|knees?|shoes?)\b/i, 'draw exactly two legs, each whole and ending in one foot'],
  [/\b(?:mouths?|noses?|ears?|faces?)\b/i, 'draw one simple face, each part of it once'],
];

/**
 * How the part a defect is about is right: the one it calls extra or a third, else the first it names. "A third hand
 * beside the head" is a hand too many, and was told "draw one head", its hand never spoken of.
 */
function partTold(d: string): string | null {
  const first = (text: string) =>
    PARTS.map(([re, todo]) => ({ at: text.search(re), todo }))
      .filter((x) => x.at >= 0)
      .sort((a, b) => a.at - b.at)[0]?.todo ?? null;
  return first(d.slice(NAMES_EXTRA.exec(d)?.index ?? 0)) ?? first(d);
}

/** A drawing defect of a person as what to draw instead, or null where there is no better wording than its own. */
function defectTold(d: string, w: RetryWords): string | null {
  if (NAMES_CARICATURE.test(d)) {
    return NAMES_MASK.test(d)
      ? 'draw the mask in one plain colour, its eye and mouth holes plain openings'
      : 'draw a plain simple face with small eyes and a small mouth of one thin line';
  }
  if (NAMES_WRITING.test(d)) return plainSurfaces('pose');
  if (NAMES_SEAT.test(d)) {
    return (
      w.furniture ??
      'draw the seat or the desk the pose uses whole, under or before the person, its legs on the ground'
    );
  }
  if (NAMES_EMPTY_HAND.test(d)) return 'draw the thing the pose names held in the hand, the fingers closed around it';
  if (NAMES_FLOATING.test(d) && !NAMES_EXTRA.test(d)) {
    return 'draw what the person holds gripped in the hand, and what they wear touching the body';
  }
  if (NAMES_OUTLINE.test(d)) return 'draw every outline clean and closed, and colour every part in';
  return partTold(d);
}

/**
 * One reason as an instruction for the next try (KI-980), or null where there is no better wording than the reason's
 * own. The image model draws every thing it is told of: "rejected because: a third arm" is a third arm in its words,
 * and "has text in it" is text. So the retry says how the picture is to be, in the words of its request.
 */
function instruction(r: string, kind: QaKind, w: RetryWords): string | null {
  const figure = isFigure(kind);
  if (kind === 'character' && carryReason(r)) {
    return 'draw the person with both hands empty, holding and carrying nothing';
  }
  if (figure && (r.startsWith(NOT_ALONE_PREFIX) || namesSceneThing(r))) {
    return 'draw only the person, alone on plain white, with nothing beside, behind or around them';
  }
  if (GORE_WORDS.test(r)) return 'draw everything clean and whole, exactly as described';
  if (kind === 'set' && PAPER_WORDS.test(r)) {
    return 'draw a full scene, its ground, walls and sky right out to every edge and corner of the picture';
  }
  if (r === WRONG_THING_REASON) {
    // Never the thing by the name it had, which took back what its owner asked for ("a sledgehammer, not a crowbar").
    if (w.asked) return 'draw the one thing described, changed as the fix says';
    return w.thing ? `the one thing in the picture is ${w.thing}` : null;
  }
  if (r === PROPORTIONS_REASON) {
    return w.build
      ? `build the figure so: ${w.build}`
      : "build the figure as the style reference's is: the same size of head, arms and legs as thin";
  }
  if (r.startsWith(OFF_BRIEF_PREFIX) && (w.asked || w.changed)) {
    // Never the words they had: those take back what their owner asked for ("make her a man", KI-980).
    const who = w.changed ? 'the very same person as in the first reference image' : 'the person described';
    return `draw ${who}${w.asked ? ', changed as the fix says' : ''}`;
  }
  if (r.startsWith(OFF_BRIEF_PREFIX)) {
    // "A man where the brief says a woman" is no fault of the clothes: who they are is said too. Where the request says
    // nothing of it, the reason's own words are all there is.
    const who = [w.person, w.features].filter(Boolean).join(', ');
    if (WHO_THEY_ARE.some(({ fault, said }) => fault.test(r) && !said.test(who))) return null;
    const as = [
      w.person && `described: ${w.person}`,
      w.costume && `wearing exactly this and nothing else: ${w.costume}`,
      w.features && `with ${w.features}`,
    ];
    const said = as.filter(Boolean).join('; ');
    return said ? `draw the person ${said}` : null;
  }
  if (r.startsWith("looks like the channel's presenter")) {
    return figure
      ? 'draw the person described, with a face, hair and clothes of their own'
      : 'draw only what is described';
  }
  if (r === 'not the same person as the base drawing') {
    const features = w.features && !w.changed ? ` (${w.features})` : '';
    return (
      `draw the very same person as in the first reference image: the same face, hair and facial hair${features}, ` +
      `the same clothes${w.asked ? ', changed only as the fix says' : ''}`
    );
  }
  if (r === 'has text in it') return plainSurfaces(kind);
  if (r === 'has people in it') return 'draw the place empty: only its own architecture, furniture and things';
  if (w.inHarness && (r === 'not a single figure' || r === 'not full body')) {
    const both = `the animal and what it pulls or carries${w.asked ? ', changed as the fix says' : ''}`;
    return `draw ${both}, joined as one, both whole, with white left free on every side`;
  }
  if (r === 'not a single figure') {
    if (figure) return 'draw one person only, with one head and one body';
    return `draw exactly one of it, on its own${w.ownFace ? '' : ', as the plain lifeless thing it is'}`;
  }
  if (r === 'not full body') return 'draw the whole of it inside the picture, with white left free on every side';
  if (/\bkey(?:ed)?[- ]?out\b|did not key/i.test(r)) {
    return 'draw it whole, in clean closed outlines, on a plain pure white background with white on every side';
  }
  if (/^the subject is tiny/.test(r)) return 'draw it large in the picture, on a plain pure white background';
  if (r.startsWith("shows the style reference's own place")) {
    const fixed = w.asked ? ', changed as the fix says' : '';
    return `draw the place described and no other${fixed}, with its own architecture, furniture and layout`;
  }
  if (r.startsWith('the picture is not the place in the reference picture')) {
    return 'paint the reference picture again, the very same view, layout, colours and light, changed only as told';
  }
  if (r === STYLE_MISMATCH_REASON) {
    return 'keep to the drawing style described: its line, its colours, its simple shapes';
  }
  if (!r.startsWith(DEFECT_PREFIX)) return null;
  const defect = r.slice(DEFECT_PREFIX.length);
  if (figure) return defectTold(defect, w);
  if (NAMES_WRITING.test(defect)) return plainSurfaces(kind);
  return kind === 'prop' && !w.ownFace && NAMES_FACE.test(defect) ? 'draw it as the plain lifeless thing it is' : null;
}

/**
 * What the next try is told, where the anchors are style only: how the picture is to be, once each, and the reasons
 * nothing better can be said for, in their own words. At most six in all, the first of them.
 */
export function retryTold(
  reasons: readonly string[],
  kind: QaKind,
  w: RetryWords,
): { todo: string[]; rejected: string[] } {
  const told = new Map<string, boolean>();
  for (const reason of reasons) {
    const r = reason.trim();
    const todo = instruction(r, kind, w);
    const words = (todo ?? r).replace(/[.;\s]+$/, '');
    if (words && !told.has(words)) told.set(words, todo !== null);
  }
  const kept = [...told].slice(0, 6);
  const of = (instructed: boolean) => kept.filter(([, x]) => x === instructed).map(([words]) => words);
  return { todo: of(true), rejected: of(false) };
}

/** How a picture not in the style anchor's drawing style reads (advisory, except for a picture painted without the anchor as its reference). */
export const STYLE_MISMATCH_REASON = 'does not match the style anchor';

/**
 * What a failed attempt's reason was about, in one word or two (COST-3): a render's summary counts its new pictures by
 * the faults they were drawn again for, so the commonest cause of paid redraws is named on every render. Only a failed
 * attempt has reasons (a passed one has none), so every reason a picture's QA record holds is one it was redrawn for.
 */
export function faultClass(reason: string): string {
  if (reason.startsWith(NOT_ALONE_PREFIX)) return 'not alone';
  if (reason.startsWith(OFF_BRIEF_PREFIX)) return 'off brief';
  if (carryReason(reason)) return 'holds something';
  if (reason.startsWith(DEFECT_PREFIX)) return 'drawing defect';
  if (reason === PROPORTIONS_REASON) return 'build';
  if (reason === WRONG_THING_REASON) return 'wrong thing';
  if (reason === 'not the same person as the base drawing') return 'another person';
  if (reason === STYLE_MISMATCH_REASON || reason.startsWith('painted without the style reference')) return 'style';
  if (reason.startsWith('blank paper')) return 'paper';
  if (reason.startsWith('the picture is not the place in the reference picture')) return 'not the same place';
  if (reason.startsWith("shows the style reference's own place")) return 'wrong place';
  if (/\bkey[- ]out\b|subject is tiny/i.test(reason)) return 'key-out';
  if (reason.startsWith("looks like the channel's presenter")) return 'presenter';
  if (['not a single figure', 'has people in it', 'not full body', 'has text in it'].includes(reason)) return 'framing';
  return 'other';
}

/** The failed checks of a verdict, in words. */
export function visionReasons(v: QaVerdict, kind: QaKind = 'character'): string[] {
  const out: string[] = [];
  const named: [keyof CastQaVision, string][] = [
    ['singleFigure', 'not a single figure'],
    ['fullBody', 'not full body'],
    ['plainWhiteBackground', 'not on a plain white background'],
    ['matchesStyleAnchor', STYLE_MISMATCH_REASON],
    ['periodAppropriate', 'not period-appropriate'],
    ['noText', 'has text in it'],
    ['keyoutClean', 'the key-out is not clean'],
  ];
  const hard: (keyof CastQaVision)[] = kind === 'set' ? ['singleFigure', 'noText'] : ['singleFigure', 'noText', 'fullBody'];
  for (const [k, words] of named) if (v[k] === false && hard.includes(k)) out.push(kind === 'set' && k === 'singleFigure' ? 'has people in it' : words);
  if (kind === 'pose' && v.sameCharacter === false) out.push('not the same person as the base drawing');
  if (isFigure(kind) && v.matchesProportions === false) out.push(PROPORTIONS_REASON);
  if (isFigure(kind)) for (const d of v.drawingDefects ?? []) out.push(`${DEFECT_PREFIX}${d}`);
  if (isFigure(kind)) for (const d of extraParts(v.parts)) out.push(`${DEFECT_PREFIX}${d}`);
  if (isFigure(kind)) for (const d of v.offBrief ?? []) out.push(`${OFF_BRIEF_PREFIX}${d}`);
  if (isFigure(kind)) for (const d of v.otherThings ?? []) out.push(`${NOT_ALONE_PREFIX}${d}`);
  if (isThing(kind)) for (const d of v.objectDefects ?? []) out.push(`${DEFECT_PREFIX}${d}`);
  if (kind === 'prop' && v.rightThing === false) out.push(WRONG_THING_REASON);
  if (kind === 'set' && v.rightPlace === false) out.push("shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described");
  if (v.resemblesPresenter === true) out.push("looks like the channel's presenter (drawn only from its own master, never generated)");
  return [...out, ...v.issues];
}

export { CastQaVision };

// ── The re-check of approved people (FIX-AT-SOURCE, SW-049) ─────────────────────

/**
 * An approved person's picture is checked again once under each re-check version before a render shows it: story 1's
 * third render reused crew drawn with helicopters beside their heads and poses with a third hand, approved before the
 * checks that catch them existed (QA 1.9). Only what those checks look for is asked: the person alone, the parts
 * counted arm by arm, the drawing defects; never the style, the brief or the build, which the picture passed already.
 * A picture painted and passed under QA 1.9 or later is stamped with the current version and not checked again.
 * 1.1 asked for a seat under a seated person (KI-699), 1.2 for a caricature (KI-705). 1.3 (KI-701) asks a BASE drawing
 * what it holds or carries: story 1's masked man was drawn before CUT-2 holding the two decoy boxes, and every pose
 * drawn from him held them, on the roof and down the ladder; a pose is asked nothing new (RECHECK_POSES_SAME).
 */
export const RECHECK_VERSION = 'animation-cast-recheck-1.3-2026-12-11';
/** Earlier versions that asked a pose all the current one does: a pose checked under one of them is not checked again. */
export const RECHECK_POSES_SAME: readonly string[] = ['animation-cast-recheck-1.2-2026-12-09'];
export const RECHECK_TASK = 'animation.cast-recheck';
/** Drawings judged in one re-check call: a call costs about a cent, so a render of a hundred people pays about a quarter of a dollar at the cheap rates. */
export const RECHECK_SHEET = 4;
/** The labels of a call's drawings, in order. */
export const RECHECK_LABELS = ['A', 'B', 'C', 'D'] as const;

const RecheckDrawing = z.object({
  drawing: z.enum(RECHECK_LABELS),
  otherThings: z.array(z.string().trim().min(1).max(200)).max(6),
  parts: FigureParts,
  drawingDefects: z.array(z.string().trim().min(1).max(200)).max(8),
  /** A BASE drawing only (else []): each thing in its hands or carried on it (KI-701). */
  carries: z.array(z.string().trim().min(1).max(200)).max(6),
  /** Only where a CLAIM is given for the drawing: whether it is plainly in the drawing itself (else null). */
  seen: z.boolean().nullable(),
});
export type RecheckDrawing = z.infer<typeof RecheckDrawing>;
export const RecheckAnswer = z.object({ drawings: z.array(RecheckDrawing).min(1).max(RECHECK_SHEET) });
export type RecheckAnswer = z.infer<typeof RecheckAnswer>;

/** The re-check's system prompt (the same rules QA 1.9 paints by, for pictures that were approved before them). */
export function recheckSystemPrompt(guide: Pick<ChannelStyleGuideContent, 'profile'>): string {
  const v = visualPolicy(guide.profile);
  return `You are the art QA of ${withArticle(v.descriptor)}. Each DRAWING shown is one person's cut-out picture, approved for the cast library earlier under older checks: a BASE drawing (the person as first drawn, which every pose of them is drawn from) or a POSE (the person doing something). Check each drawing again, on its own, for these things only; never judge its style, its clothes or its build.
- otherThings: everything drawn in the picture that is neither the person nor something they wear or hold, each in a few words with where it is ("a small blue helicopter beside the head", "a car cut off at the right edge", "a building behind the legs"); [] when the person stands alone on the white. Look at every edge and corner and around the head: a small, faint or half-hidden thing counts. Something the person plainly sits on, leans on or holds is not an entry.
- parts: COUNT what you see of the figure, one by one: heads, arms, hands, legs and eyes (an eye behind glasses counts; an eye or a limb the pose, a mask or a held thing hides does not). Count the hands arm by arm: trace each arm from its shoulder to its end, where its hand is; then look for any other hand anywhere (on a hip, at the side, behind the back, beside the head, resting on a folded arm): a hand that is not at the end of one of the two arms counts too, so folded arms with a hand also on the hip are three hands. One person has one head and at most two of each of the others.
- drawingDefects: every drawing defect plainly in the picture, each in a few words that name the part ("two pupils in the left eye", "a third arm", "a leg left white and unfinished", "the cup floats beside the hand"); [] when the drawing is clean. Check: two arms, two legs and two hands, no extra or stray limbs, no extra head, no doubled or merged features, no broken, open or melted outlines, no part left unfinished or uncoloured where the rest is coloured, and anything held or worn touches the hand or body it belongs to. A person sitting, or bent over a desk, a table, a bench or a counter, has that seat or that furniture drawn under or before them: one sitting on air with no chair, or stamping on a table that is not there, is a defect ("sits on air with no chair"); sitting on the floor or the ground needs nothing. ${CARICATURE_RULE}. The style's own simplifications are never defects (giant round heads, dot eyes, a face with no nose, mitten hands, arms and legs as thin as sticks), and a part the pose hides is not missing. List only what you can plainly see: a guess is not a defect.
- carries (only for a BASE drawing, else []): a BASE drawing holds and carries nothing, because whatever it holds stays in every pose drawn from it. List each thing in its hands or carried on it, each in a few words with where it is ("two boxes in the arms", "a briefcase in the right hand", "papers under the left arm", "a stopwatch hanging from the hand"); [] when both hands are empty and it carries nothing. A thing a BASE drawing holds is listed here and nowhere else (not under drawingDefects). What the person wears is not an entry: their clothes, a hat, a helmet, a mask, glasses, gloves, a badge, a belt and what is clipped or holstered on it, a bag or a pack worn on the back or over a shoulder. A POSE may hold what its action needs: [] for every POSE.
- seen (only for a drawing given a CLAIM, else null): the look judge saw the claim on screen, where other people and things stood around this figure; true only when the claim is plainly in THIS drawing on its own, false when it is not.
Judge real defects strictly: a missed one puts the drawing into every later video. Answer for every DRAWING, by its letter.`;
}

/** The re-check's request: the drawings by letter, which are BASE drawings and which POSES, each with the look judge's claims about it, if any. */
export function recheckPrompt(drawings: readonly { label: string; kind: 'character' | 'pose'; claims: readonly string[] }[]): string {
  const of = (kind: 'character' | 'pose') => drawings.filter((d) => d.kind === kind).map((d) => `DRAWING ${d.label}`);
  return [
    `Images: ${drawings.map((d) => `DRAWING ${d.label}`).join(', ')}, each one cut-out person shown on white.`,
    ...(of('character').length ? [`BASE drawings: ${of('character').join(', ')}.`] : []),
    ...(of('pose').length ? [`POSES: ${of('pose').join(', ')}.`] : []),
    ...drawings.flatMap((d) => (d.claims.length ? [`CLAIM for DRAWING ${d.label}: ${d.claims.join('; ')}`] : [])),
    `Return one entry for each of ${drawings.map((d) => d.label).join(', ')}.`,
  ].join('\n');
}

/**
 * What a re-checked drawing was found with (empty: it passed). A claim counts only where `seen` says it is in the
 * drawing; what it holds or carries only for a base drawing (`kind` 'character', KI-701): a pose may hold what its
 * action needs.
 */
export function recheckReasons(d: RecheckDrawing, claims: readonly string[] = [], kind: 'character' | 'pose' = 'pose'): string[] {
  return [
    ...d.otherThings.map((x) => `${NOT_ALONE_PREFIX}${x}`),
    ...extraParts(d.parts).map((x) => `${DEFECT_PREFIX}${x}`),
    ...d.drawingDefects.map((x) => `${DEFECT_PREFIX}${x}`),
    ...(kind === 'character' ? d.carries.map((x) => `${CARRIES_PREFIX}${x}`) : []),
    ...(claims.length && d.seen === true ? claims.map((x) => `${DEFECT_PREFIX}${x}`) : []),
  ];
}
