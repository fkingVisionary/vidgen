import { createHash } from 'node:crypto';
import { CAST_POSE_DESCRIPTIONS, CAST_POSE_KEYS, REAL_LIKENESS_RULE, type CastBasis, type CastPoseKey, type ChannelStylePack } from '@docengine/core';
import { DEFAULT_VISUAL_POLICY, anchorIsStyleOnly, cartoonWithoutGuide, flatLook, type VisualPolicy } from '../visual-policy.ts';
import { nounPhrase, ownFaceOf, type OwnFace } from './own-face.ts';

/**
 * Cast prompts are deterministic (no model call): the channel's style pack,
 * what the item looks like, and the fixed framing that makes keying out
 * exact (full body, plain white background). A character's name is never
 * in a prompt, and a real person's description never is either: a
 * REAL_LABELLED character is drawn as the generic figure it was given (never
 * a likeness) and carries a name label on screen instead.
 */

export interface CastPrompt {
  prompt: string;
  negativePrompt: string;
}

/** Never wanted in any cast picture (text is added in the edit, never painted). */
const ALWAYS_AVOID = ['text', 'lettering', 'captions', 'watermark', 'signature'];
const SPRITE_AVOID = ['background scenery', 'ground shadow', 'frame', 'border'];
const REAL_AVOID = ['likeness of a real person', 'portrait of a famous person', 'realistic face'];

const negative = (style: ChannelStylePack, ...extra: string[][]) => [...new Set([...style.bannedLooks, ...ALWAYS_AVOID, ...extra.flat()])].join(', ');
const clean = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/[.,;\s]+$/, '');

export class CastPromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CastPromptError';
  }
}

/** The name words of a person (3+ letters) found in a text, ignoring case. */
export function nameWordsIn(name: string, text: string): string[] {
  const hay = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !['the', 'van', 'von', 'der', 'den', 'and'].includes(w))
    .filter((w) => hay.includes(` ${w} `));
}

/** The likeness rule a character carries when none is given. */
export function defaultLikenessRule(basis: CastBasis): string {
  switch (basis) {
    case 'REAL_LABELLED':
      return REAL_LIKENESS_RULE;
    case 'FICTION':
      return 'Invented character: never presented as a real person; labelled as fiction where the storyboard says so.';
    case 'RECONSTRUCTION':
      return 'A reconstruction of a kind of person from the record, not a portrait of any individual.';
    case 'GENERIC':
      return 'A generic figure (a crowd member, a role), never a specific person.';
  }
}

/**
 * Revision 2 wording (from the approved prototype): with a style anchor, every
 * prompt opens "in exactly the same cartoon drawing style as the reference
 * image: …" and the anchor goes along as a reference image; without one the
 * style pack alone describes the look (and the QA flags it). Sprites are
 * ALWAYS drawn on a plain pure white background whatever the scene's time of
 * day (a dark background defeats the key-out: black figures on black). In the
 * cut-out look (the channel's visual policy: flat even light, no shading)
 * they are drawn in flat even light, and night, dusk and candlelight are a
 * set-level tint the renderer lays over the stage, never painted. Under
 * dramatic lighting a sprite carries its own key light (cel-shaded when the
 * policy says so) but never a rim light, whose bright edge bleeds into the
 * white and defeats the key-out: it is still isolated on plain white with a
 * hard clean closed outline, no backdrop, no glow and no cast shadow, and a
 * set is painted in its own light, atmosphere and depth. Outside the cut-out
 * look what the key-out needs is said in the prompt itself, and so is a real
 * person's generic, non-portrait face: an image model run without guidance
 * ignores the negative prompt.
 */
export interface PromptStyle {
  pack: ChannelStylePack;
  /** A reference image of the approved style goes with the request. */
  anchored: boolean;
  /**
   * The channel's visual policy (absent: the cut-out cartoon of History & Economics). With its presence and
   * costume rule it also says whether the anchors are style only (see anchorIsStyleOnly); without them the
   * wording is History & Economics' own, word for word.
   */
  visual?: Pick<VisualPolicy, 'medium' | 'lighting' | 'shading'> & Partial<Pick<VisualPolicy, 'presence' | 'periodCostume'>>;
}

const policyOf = (s: PromptStyle) => s.visual ?? DEFAULT_VISUAL_POLICY;

/**
 * Whom a drawing is for (KI-980). `newStory`: its key carries its story's tag (tagOf, story-keys.ts). Where the anchors
 * are style only, such a drawing is asked for in better words: the action first and the way it faces, a thing by its
 * name, the shade of a dark coat, a place from close enough. A drawing of a story made before the tags keeps the words
 * it was asked for in: with others, each one that story had rejected would be bought again (shouldPaint compares them).
 * `view`: the place is asked for as one wide view (CastSetSpec).
 */
export interface DrawnFor {
  newStory?: boolean;
  view?: 'WIDE' | undefined;
}

/**
 * The anchor is given for its style only (2026-12-07): the first live look
 * test painted every place as the anchor's own place (the "chapel" was the
 * anchor's street under a vault, the "study" a room walled with its house
 * fronts). The prompt opened "in exactly the same drawing style as the
 * reference image", never said the reference is another place, and named the
 * place only after the style; the anchor went along whole, at the output's
 * own shape, which an image model reads as the picture to rework. On a
 * channel whose anchors are style only the prompt says what the reference is
 * for, and what must not be taken from it. History & Economics (its set
 * anchor is one of its own places, its prompts frozen) is not one.
 */
const styleOnly = (s: PromptStyle): boolean => s.anchored && anchorIsStyleOnly(policyOf(s));
/** What a character's reference is for, on a channel whose anchors are style only. */
const DIFFERENT_PERSON = 'The reference image shows ONLY the drawing style (line, proportions, colouring): this is a different person, so copy nothing of its face, hair, hat, clothes or colours';
/** What a set's reference is for, on a channel whose anchors are style only. */
/** The same for a pose, whose first reference is the character itself and whose second is the style anchor. */
const SECOND_IS_STYLE_ONLY = 'the second reference image shows ONLY the drawing style: it is another person, so copy nothing of its face, hair, hat, clothes or colours';
/**
 * A style-only set's last words (MODERN-1, KI-600): the image model at guidance 1 is sent no negative prompt, and on
 * story 1 it drew crew beside helicopters and garbled letters on a pin board, so the prompt itself says what an empty
 * place means.
 */
export const EMPTY_OF_PEOPLE_AND_WORDS = 'Nobody is in the place, not even small or far away; every sign, board, screen, page and label in it is blank, with no letters';

/**
 * A person's last words on a channel whose anchors are style only (PILOT-FIX-4): the image model at guidance 1 is sent
 * no negative prompt, and story 1's second render lost 35 people to the cast QA: "has text in it" (a name card reading
 * Air Force, newspapers, a radio marked SR, a clock's numerals) and "not a single figure" (a group's member drawn with
 * two more of the group, an officer with three more in the car). The prompt itself says the person is alone and what
 * they wear or hold is blank.
 */
export const ALONE_AND_BLANK =
  'Only this one person is in the picture, alone on the plain white page with nothing around them: nobody beside, behind or inside anything, no vehicle, building or scenery; they have exactly two arms and two hands; everything they wear or hold is plain and blank, with no letters, numbers, words or logos on it';
/**
 * A person's base drawing holds nothing (CUT-2, SW-052): story 1's masked man was described carrying the two decoy
 * boxes, so his base drawing held them and so did almost every pose drawn from it, through the whole heist. What a
 * person uses comes with the poses that use it.
 */
export const EMPTY_HANDED = 'Their hands are empty and they carry nothing: anything the words above put in their hands or on them to carry is left out here, and comes with the poses that use it';
/** A pose that sits (on a chair, a stool, a bench): not one on the floor or the ground, which needs nothing drawn. */
const SITS = /\b(?:sit|sits|sitting|seated|perched)\b/i;
const ON_THE_FLOOR = /\b(?:floor|ground|grass|kerb|curb|steps?|stairs?)\b/i;
/** A pose that works at, on or over a piece of furniture it names. */
const AT_FURNITURE = /\b(?:at|over|on|onto|behind|across|against)\s+(?:a|an|the|his|her|their|its)\s+(?:[a-z]+\s+)?(desk|table|bench|counter|workbench|lectern|podium)\b/i;
/** Where a pose says what it sits on: "perched on the edge of an old barrel". */
const SAT_ON = new RegExp(
  '\\b(?:sit|sits|sitting|seated|perched)' +
    '(?:\\s+(?:[a-z]+ly|down|back|up|still|alone|upright|astride|cross-legged|side-?saddle))*' +
    '\\s+(?:on\\s+top\\s+of|on|upon|atop|astride)\\s+' +
    '(?:(?:an?|the)\\s+(?:[a-z]+\\s+)?(?:edge|end|back|side|top|corner|rim)\\s+of\\s+)?([^,.;:()]+)',
  'i',
);
/** The floor and the ground by their other names: nothing of them is drawn under a person who sits there. */
const THE_GROUND = new RegExp(
  '\\b(?:floor|ground|grass|kerb|curb|steps?|stairs?|staircase|landing|pavement|sidewalk|roads?|street|sand|beach' +
    '|snow|earth|dirt|mud|lawn|field|hill(?:side)?|rug|carpet|mat|deck|roof(?:top)?|dock|pier|jetty|quay|platform' +
    '|shore|(?:river)?bank)$',
);
/** Things people sit on that are no seat. A seat, or a word not known here, is asked for as a chair, as ever. */
const NO_SEAT = new RegExp(
  '\\b(?:crate|box|chest|trunk|suitcase|case|barrel|drum|bucket|keg|log|stump|rock|stone|boulder|bale' +
    '|sack|bag|safe|tyre|tire|desk|table|counter|workbench|bed|bunk|mattress|cushion|pile|stack|heap)(?:e?s)?$',
);
/** Things of a place that are longer than the person: of a wall only the part under them. */
const LONG_ONE = /\b(?:wall|fence|railing|ledge|(?:window)?sill|parapet|gate|branch|balustrade)(?:e?s)?$/;
/**
 * What a new story's pose sits its person on where that is no seat (KI-980): the words that ask for it, or null for the
 * ground, and `said`, where the pose says so. Null where it names no such thing. Somebody "sitting on the horse" was
 * told to be drawn on a chair, for every sitting person was.
 */
function satOn(doing: string): { drawn: string | null; said: string } | null {
  const found = SAT_ON.exec(doing);
  if (!found) return null;
  const where = found[1]!.replace(/^(?:an?|the|his|her|their|its|some)\s+/i, '').replace(/['\u2019]s?\s+back\b/i, '');
  const next = where.split(/\s(?:next|to|an?|the|his|her|their|its)\s/i)[0]!;
  // "A pile of sacks" is sat on whole; of any other thing its own noun counts ("a crate of apples").
  const heap = /^(?:[a-z]+\s+)*(?:pile|stack|heap)\s+of\s+(?=[a-z])/i.exec(next)?.[0] ?? '';
  const on = `${heap.toLowerCase()}${nounPhrase(next.slice(heap.length))}`;
  const said = found[0];
  if (THE_GROUND.test(on)) return { drawn: null, said };
  if (LONG_ONE.test(on)) return { drawn: `the part of the ${on} they sit on is drawn under them`, said };
  const whole = `the ${on} they sit on is drawn whole under them`;
  if (ownFaceOf(on) === 'animal') return { drawn: `${whole}, its legs on the ground`, said };
  return heap || NO_SEAT.test(on) ? { drawn: whole, said } : null;
}
/**
 * What a pose must draw besides the person (CUT-2, SW-052): the seat it sits on, the desk or table it works at. Story 1's
 * drawings, told to show the person alone, sat on air at no desk (a review official, a guard, a pilot) and a judge
 * stamped down on a bench that was not there; on screen they hovered in rooms with no chair.
 *
 * In a new story (KI-980) somebody who sits on a horse, a crate or a wall is drawn on that and not on a chair, and on
 * the ground on nothing (satOn). An older story's words stay as they are: a pose its check rejected is bought again
 * only where its words change.
 */
export function furnitureOf(doing: string, newStory = false): string | null {
  const parts: string[] = [];
  // "A sack of cash sitting on its ledge": the sack sits there, and not the person.
  const words = newStory ? doing.replace(/\bsit(?:s|ting)\s+on\s+its\b/gi, 'on its') : doing;
  const own = newStory ? satOn(words) : null;
  if (own?.drawn) parts.push(`${own.drawn}: nobody sits on air`);
  if (!own && SITS.test(words) && !ON_THE_FLOOR.test(words)) parts.push('the chair (or the stool or bench the pose names) they sit on is drawn whole under them, its legs on the ground: nobody sits on air');
  const at = AT_FURNITURE.exec(own ? words.replace(own.said, ' ') : words);
  if (at) parts.push(`the ${at[1]!.toLowerCase()} they use is drawn whole in front of them`);
  return parts.length ? `${parts.join('; ')}; this is the only thing drawn besides the person` : null;
}
/** A vehicle's seat: at its wheel or its controls, in its cockpit or saddle (the vehicle is drawn around the person). */
const AT_THE_CONTROLS = /\b(?:wheel|steering|controls?|cockpit|joystick|saddle|handlebars?|reins)\b/i;
/** A thing that sits somewhere ("a small tied sack of cash sitting on its ledge"): not the person. */
const THING_SITS = /\b(?:sits|sitting)\s+(?:on|in|atop)\s+(?:its|top of)\b/gi;
/** The scene things that are places, not vehicles (a person may sit in a hangar's office). */
const PLACE_THING = /^(?:hangars?|garages?|runways?|airports?|airfields?|helipads?|heliports?)$/i;
/**
 * Whether a pose's words sit the person on a seat: a chair, a stool, a bench (SYS-1g). Not on the floor or the ground,
 * nor in a vehicle or at its controls (the vehicle is drawn around them, and drives), nor a thing "sitting on its
 * ledge". The stage keeps such a person in one seated drawing for their whole time in a place (seated.ts): each
 * drawing has its own seat, or none, and a change of pose took the chair away or brought another (KI-714).
 */
export function sitsOnASeat(words: string): boolean {
  const own = words.replace(THING_SITS, '');
  return SITS.test(own) && !ON_THE_FLOOR.test(own) && !AT_THE_CONTROLS.test(own) && !sceneThings(own).some((m) => !PLACE_THING.test(m[0]));
}
/** The table, the desk or the counter a pose is drawn with (furnitureOf), by its noun, or null. */
export const tableDrawnWith = (doing: string): string | null =>
  /\bthe ([a-z]+) they use is drawn whole in front of them\b/.exec(furnitureOf(doing) ?? '')?.[1] ?? null;
/**
 * What lies on the table a new story's pose is drawn with (KI-983): the letter he writes is in that drawing, for no
 * other drawing can be laid on a table inside it. The painter was told that the table is all there is besides him.
 */
export const ON_THEIR_TABLE = 'on it lie the things the words of the pose put there, touching it, and nothing else';
/** The channels whose people are drawn with ALONE_AND_BLANK: anchors that are style only (Say What?). */
const aloneAndBlank = (s: PromptStyle): boolean => anchorIsStyleOnly(policyOf(s));

/**
 * Vehicles and the places they stand in (FIX-AT-SOURCE, SW-049). The image model draws every thing a person's words
 * name: story 1's crew, described as "crew figures for Stockholm's two police helicopters, standing by their grounded
 * aircraft", came back with small helicopters beside their heads, and the asset QA of the time passed them. "van" is
 * matched in lower case only (a capitalised Van is a name).
 */
const SCENE_WORD = '(?:helicopters?|choppers?|aircraft|aeroplanes?|airplanes?|planes?|jets?|airliners?|cars?|buses|bus|lorry|lorries|trucks?|taxis?|cabs?|tractors?|trams?|trains?|carriages?|wagons?|carts?|boats?|ships?|ferry|ferries|yachts?|bicycles?|bikes?|motorbikes?|motorcycles?|scooters?|vehicles?|hangars?|garages?|runways?|airports?|airfields?|helipads?|heliports?)';
/** Every scene thing in a text ("Van" and "van Gogh" are names, never a vehicle). */
const sceneThings = (text: string): RegExpExecArray[] =>
  [...text.matchAll(new RegExp(`(?<![\\w-])(?:${SCENE_WORD}|vans?)(?![\\w-])`, 'gi'))].filter((m) => !/^vans?$/i.test(m[0]) || (/^vans?$/.test(m[0]) && !/^\s+\p{Lu}/u.test(text.slice(m.index + m[0].length))));
/** Whether a text names a vehicle, an aircraft or a hangar (the words personOnly keeps out of a person's picture). */
export const namesSceneThing = (text: string): boolean => sceneThings(text).length > 0;
/** A scene thing that is the head of its phrase (not a word naming a job, as "helicopter" in "helicopter crews"). */
const HEAD_FOLLOWERS = /^(?:\s*$|\s*[^\sa-z]|\s+(?:and|or|but|is|was|are|were|has|had|have|been|being|that|which|who|where|whose|from|by|in|on|at|to|with|for|of|after|before|near|beside|behind|under|into|onto|over|around|outside|inside|parked|grounded|kept|standing|waiting|nearby|itself|themselves)\b)/i;
/**
 * The phrase a scene thing ends: its preposition, with a verb that only places the person ("standing by", "kept at").
 * A verb that is the pose itself stays ("pointing at the helicopter" is drawn "pointing").
 */
const PLACING =
  /\b(?:(?:standing|waiting|parked|posing|posed|working|seen|shown|pictured|redirected|sent|kept)\s+)?(?:by|beside|next to|in front of|near|alongside|against|inside|aboard|behind|under|at|on|in|outside|among|beneath|before|for|from|after|toward|towards|into|onto|out of|off|over|around|with|of|to)\b/gi;
const RELATIVE = /\b(?:who|which|that|where)\b/i;

/** One clause of a person's words without the scene things it names (personOnly). */
function personClause(clause: string): string {
  let c = clause;
  // A relative clause naming one ("who notices the abandoned helicopter from a distance") goes from its relative word.
  const rel = RELATIVE.exec(c);
  if (rel && sceneThings(c.slice(rel.index)).length) c = c.slice(0, rel.index);
  // A phrase ending in one ("standing by their grounded aircraft", "for the two police helicopters") goes from its
  // preposition, with the verb that places the person.
  const head = sceneThings(c).find((m) => HEAD_FOLLOWERS.test(c.slice(m.index + m[0].length)));
  if (head) {
    const before = [...c.slice(0, head.index).matchAll(PLACING)].at(-1);
    if (before) c = c.slice(0, before.index);
  }
  // One that names a job ("helicopter crews", "a bus driver", "a hangar worker") goes, the job stays.
  for (const m of sceneThings(c).reverse()) {
    const after = /^(?:'s|’s)?\s+(?=[a-z])/.exec(c.slice(m.index + m[0].length));
    if (after) c = c.slice(0, m.index) + c.slice(m.index + m[0].length + after[0].length);
  }
  // A clause that still names one goes whole.
  return sceneThings(c).length ? '' : c;
}

/**
 * A person's words without the vehicles and places they would put into the picture (FIX-AT-SOURCE, SW-049): a person
 * is drawn alone on white, and a shot's props and sets show the rest. Clause by clause: a relative clause or a phrase
 * that ends in a vehicle, an aircraft or a hangar goes; a vehicle word naming a job ("helicopter crews") goes and the job
 * stays; a clause still naming one goes. Empty when nothing of the person is left (the caller says "one single person"
 * and the clothes). Only where the anchors are style only (Say What?): History & Economics' prompts are frozen.
 */
export function personOnly(text: string | null | undefined): string {
  const parts = (text ?? '').split(/([,;.])/);
  const out: { text: string; stop: string }[] = [];
  const strength = (stop: string) => ['', ',', ';', '.'].indexOf(stop);
  for (let i = 0; i < parts.length; i += 2) {
    const stop = parts[i + 1] ?? '';
    const kept = personClause(parts[i] ?? '')
      .replace(/\s+/g, ' ')
      .replace(/\b([Aa]) (?=[aeiouAEIOU])/g, '$1n ')
      .trim();
    if (kept) out.push({ text: kept, stop });
    // A clause that went keeps the stronger of its stop and the one before it ("…figures. No individual…").
    else if (out.length && strength(stop) > strength(out.at(-1)!.stop)) out.at(-1)!.stop = stop;
  }
  return clean(out.map((x) => `${x.text}${x.stop}`).join(' '));
}

/** What a style-only set is never drawn as (CUTAWAY-1). */
const CUTAWAY_AVOID = ['cutaway', 'cross-section', 'doll house view', 'isometric view', 'building on a patch of ground'];

const DIFFERENT_PLACE =
  'The reference image is a DIFFERENT place, given ONLY for its drawing style (line, colouring, level of detail): copy none of its room, buildings, furniture, objects, colours of walls or composition';

/**
 * A set fills its picture (CUT-4): story 1's depot cutaway was painted on a sheet of blank white paper, and the stage
 * showed the paper round the building as part of the place (the paper check, paperChecks, now fails such a picture).
 */
export const TO_EVERY_EDGE =
  'The place fills the whole picture to every edge: no border, frame, margin or blank paper around it, and never a cutaway, a cross-section or a doll house (a building is drawn from inside, or from the ground in front of it, never as a block standing on a patch of ground)';

/**
 * A set is never painted as a cutaway (CUTAWAY-1, KI-878): story 1's sixth render asked for one of the depot's places as
 * a cutaway, and its pictures came back a cut-open block on sandy ground, with text, blank signs or a white margin, which
 * the asset QA rejected three times; the render stopped on it (KI-876). The words that ask for one (a cutaway, a
 * cross-section, an isometric view, "like a doll house") are taken out of a set's description, and the place is drawn
 * from within, as the one space it names. The painter and the asset QA read the same words (cast service), so a picture
 * of the inside is not failed for not being a cutaway.
 */
const CUT = String.raw`cut-?aways?|cross[- ]?sections?(?:al)?|isometric`;
/** Words that ask for a cutaway only as a way of drawing ("like a doll house", "a dollhouse view"); a doll house in a room stays. */
const AS_A_MODEL = String.raw`dolls?'?[- ]?houses?|dioramas?`;
const VERB = String.raw`(?:(?:drawn|shown|seen|painted|rendered|viewed|cut\s+away|cut\s+open)\s+)?`;
const HOW = String.raw`(?:as|in|like)\s+`;
const ART = String.raw`(?:an?\s+)?`;
const STYLED = String.raw`(?:-like|[- ]style|\s+(?:view|drawing|section|diagram|model|layout|cut-?aways?|cross[- ]?sections?(?:al)?))`;
const TAIL = String.raw`(?:-like|[- ]style)?(?:\s+(?:view|drawing|section|diagram|model|style|layout|dioramas?))?(?:\s+(?:of|showing|through))?\b`;
const CUTAWAY_WORDS = new RegExp(
  String.raw`(?:,\s*|\s+)?(?:${VERB}(?:${HOW})?${ART}(?:${CUT})${TAIL}|${VERB}${HOW}${ART}(?:${AS_A_MODEL})${TAIL}|${ART}(?:${AS_A_MODEL})${STYLED}${TAIL})`,
  'gi',
);
/** What a set asked for as a cutaway is told instead. */
export const SEEN_FROM_WITHIN =
  "drawn at a person's eye level from within the place it names, as one space that fills the picture to every edge (inside a building: its floor, walls and ceiling; outdoors: the ground and the sky), never a cutaway, a cross-section or a building standing on a patch of ground";
/** The longest description a set may have (CastSetSpec). */
const SET_DESCRIPTION_MAX = 800;

/** A set's description without the words that ask for a cutaway, told to be drawn from inside; any other, as it is. */
export function seenFromWithin(description: string): string {
  if (description.endsWith(SEEN_FROM_WITHIN) || !new RegExp(CUTAWAY_WORDS.source, 'i').test(description)) return description;
  const kept = description
    .replace(CUTAWAY_WORDS, (m) => (m.startsWith(',') ? ', ' : ' '))
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/([,;:])\s*(?=[,.;:])/g, '')
    .replace(/^[\s,.;:]+|[\s,;:]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const tail = `; ${SEEN_FROM_WITHIN}`;
  const base = (kept || 'the place').slice(0, SET_DESCRIPTION_MAX - tail.length).replace(/[\s,;:]+$/, '');
  return `${base}${tail}`;
}

/**
 * The cut-out cartoon that acts without a stand-in (Say What?): its figures
 * are built as its anchor's is, said in the prompt itself. The look's words
 * alone ("giant round heads, stick-thin arms and legs") drew a chunkier cast
 * than the anchor in the second live look test: thick arms, heavy faces.
 * History & Economics (a guide in every scene) is not one: its prompts are
 * frozen.
 */
const stickFigures = (s: PromptStyle): boolean => {
  const v = policyOf(s);
  return v.presence !== undefined && cartoonWithoutGuide({ lighting: v.lighting, shading: v.shading, presence: v.presence });
};
/** How such a figure is built, in the order the eye reads it. */
export const STICK_BUILD =
  'a giant round head about as tall as all the rest of the figure, a small simple body, arms and legs as thin as sticks (each one thin line of even width, never thick, rounded, muscular or realistically shaped), small simple hands and feet, a face of very few lines with small dot eyes';
/** How this channel's figures are built, where its prompts say so (KI-980: a retry says it again), else null. */
export const buildOf = (s: PromptStyle): string | null => (stickFigures(s) ? STICK_BUILD : null);
/** What such a figure is never drawn as. */
const STICK_AVOID = ['thick arms', 'thick legs', 'muscular limbs', 'realistic anatomy', 'realistic body proportions', 'small head', 'detailed realistic face'];
/**
 * A pose on this look: whatever the person holds or wears is drawn in the hand or on the body. The live run's drum
 * hung in the air beside the musician and the physician's paper beside his hands.
 */
export const HELD_IN_HAND =
  'anything the person holds is gripped in the hand with the fingers closed around it, anything worn or carried hangs from a strap or belt and touches the body: no object floats in the air beside the figure, and no object is added that the pose does not name';

const styleOpening = (s: PromptStyle, plural = false) =>
  s.anchored ? `in exactly the same ${flatLook(policyOf(s)) ? 'cartoon ' : ''}drawing style as the reference image${plural ? 's' : ''}: ${clean(s.pack.promptFragment)}` : clean(s.pack.promptFragment);

export const SPRITE_FRAMING = 'flat even lighting, plain pure white background, nothing else in the picture';
/** What a sprite never shows (the dark backgrounds of the first production render). */
const SPRITE_LIGHT_AVOID = ['dark background', 'night', 'shadows', 'dramatic lighting', 'black background', 'gradient background'];

/**
 * How a sprite is lit and framed: the cut-out look's flat even light, else
 * its own key light and shading (never a rim light), always isolated on plain
 * pure white with a hard clean closed outline, no backdrop, no glow and no
 * cast shadow (what the edge key-out needs, said in the prompt itself).
 */
export function spriteFraming(v: Pick<VisualPolicy, 'lighting' | 'shading'> = DEFAULT_VISUAL_POLICY): string {
  if (flatLook(v)) return SPRITE_FRAMING;
  const light = v.lighting === 'dramatic' ? (v.shading === 'cel' ? 'cel-shaded with a dramatic key light' : 'lit by a dramatic key light') : 'cel-shaded, flat even lighting';
  return `${light}, a hard clean bold outline closed all around, isolated on a plain pure white background, no backdrop, no glow, no cast shadow, nothing else in the picture`;
}

/** What a sprite never shows: anything that would defeat the key-out (and, in the cut-out look, any light at all). */
export function spriteLightAvoid(v: Pick<VisualPolicy, 'lighting' | 'shading'> = DEFAULT_VISUAL_POLICY): string[] {
  if (flatLook(v)) return SPRITE_LIGHT_AVOID;
  return ['dark background', 'black background', 'gradient background', 'cast shadow', 'backdrop', 'glow', ...(v.lighting === 'dramatic' ? ['night sky', 'soft blurry edges', 'rim light'] : ['night', 'dramatic lighting'])];
}

/** A real person's face in a sprite outside the cut-out look: said in the prompt, since a negative prompt may be ignored. */
const GENERIC_FACE = 'a generic, non-portrait face';

/** Time-of-day and lighting words are taken out of a sprite's or set's description: light is the renderer's tint. */
const LIGHTING = /\b(?:at\s+)?(?:night(?:time)?|midnight|dusk|twilight|dawn|sunset|sunrise|evening|moonlit|moonlight|candle-?lit|candlelight|lamplight|torchlight|lantern-?lit|darkness|in the dark|dark|dim(?:ly)?(?:\s+lit)?|shadowy|gloomy|silhouetted?|backlit|chiaroscuro)\b/gi;
export function withoutLighting(text: string): string {
  return clean(text.replace(LIGHTING, ' ').replace(/\s+,/g, ',').replace(/,\s*,+/g, ',').replace(/\b(?:and|with|in|under|by)\s*(?=[,.;]|$)/gi, '')) || clean(text);
}

const wordsOf = (...lines: string[]) => `(?:${lines.join(' ').replaceAll(' ', '|').replaceAll('_', '\\s+')})`;
/** A time of day, and a light to see by. */
const TIME = wordsOf(
  'night(?:-?time|fall)? midnight dusk twilight dawn daybreak sun(?:set|rise|down) (?:first|last)_light',
);
const GLOW = wordsOf('(?:moon|star|street|lamp|fire|torch|candle-?|lantern-?|half-?)light darkness gloom shadows?');
/** A time of day before "light", "glow" or "sky" ("the evening light"): clothes are never called so. */
const OF_DAY = `(?:${TIME}|morning|evening)\\s+`;
/** What may stand before "light", "glow" or "sky". */
const TONE = `(?:${wordsOf(
  'soft dim low cold cool warm pale blue golden orange red fading failing early late dark deep harsh bright grey',
  'morning evening',
)}|${TIME})\\s+`;
const AFTER_LIGHT = wordsOf(
  'with without while as in on at by under near beside behind against from to toward towards for over through across',
  'into around after before holding carrying wearing looking standing walking running sitting waiting pointing leaning',
  'reaching crouching kneeling talking watching',
);
/** Where a phrase of light ends. Before a noun it is none: "in the dark coat", "at midnight blue". */
const LIGHT_ENDS = `(?=\\s*(?:$|[,.;:!?)])|\\s+(?:and|or|but|${AFTER_LIGHT})\\b)`;
/**
 * The same for "dark" and "light", which are colours of clothes and hair too. A comma or an "and" goes on with those
 * as often as it ends the phrase ("in the dark, heavy coat", "framed by dark and curly hair"), so after one they are
 * light only where something else plainly begins: "in the dark, a torch in his hand", "in the dark and holding a lamp".
 */
const SHADE_ENDS =
  `(?=\\s*(?:$|[.;:!?)])|\\s+${AFTER_LIGHT}(?![\\w-])` +
  '|(?:\\s*,(?:\\s*and)?|\\s+(?:and|but))\\s+' +
  `(?:an?|the|his|her|their|its|one|two|both|no|${AFTER_LIGHT})(?![\\w-])` +
  '|\\s*,\\s*[a-z]+\\s*(?:$|[.;:!?)]))';
/** What a light is the light of ("of a lantern"). */
const OF_ONE = '\\s+of\\s+(?:an?|the|one|his|her|their)\\s+(?:[a-z-]+\\s+)?[a-z-]+';
const OF_IT = `(?:${OF_ONE})?`;
const LIGHT_PHRASES = new RegExp(
  [
    // "at night", "late at night", "by moonlight", "after dark", "through the night".
    `(?:\\b(?:late|early)\\s+)?\\b${wordsOf('at by around before after until till during through throughout')}` +
      `\\s+(?:the\\s+)?(?:(?:middle|dead)\\s+of\\s+(?:the\\s+)?)?(?:${TIME}|${GLOW}|evening)${LIGHT_ENDS}`,
    `\\b(?:before|after|until|till)\\s+dark${LIGHT_ENDS}`,
    `\\b(?:by|around|through|throughout)\\s+(?:the\\s+)?dark${SHADE_ENDS}`,
    // "in the evening light", "in the glow of a lantern", "early in the morning".
    `(?:\\b(?:late|early)\\s+)?\\bin\\s+(?:the|an?)\\s+` +
      `(?:(?:${TONE}){0,2}${OF_DAY}(?:light|glow)|(?:${TONE}){0,3}glow|(?:${TONE}){1,3}(?:${TIME}|${GLOW}))` +
      `${OF_IT}${LIGHT_ENDS}`,
    `(?:\\b(?:late|early)\\s+)?\\bin\\s+the\\s+(?:evening|morning|${TIME}|${GLOW})${OF_IT}${LIGHT_ENDS}`,
    // "in the light of a lamp", "in the dark", "in a soft light"; never "in a dark, hooded jacket".
    `\\bin\\s+(?:the|an?)\\s+(?:${TONE}){0,3}(?:light|dark)${OF_ONE}${LIGHT_ENDS}`,
    `\\bin\\s+(?:the\\s+(?:${TONE}){0,3}(?:light|dark)|an?\\s+(?:${TONE}){1,3}light)${SHADE_ENDS}`,
    // "in dim light", "in darkness".
    `\\bin\\s+(?:(?:${TONE}){0,2}${OF_DAY}(?:light|glow)|(?:${TONE}){1,3}glow|(?:${TONE}){0,2}${GLOW})${LIGHT_ENDS}`,
    `\\bin\\s+(?:${TONE}){1,3}light${SHADE_ENDS}`,
    // "under the stars", "against the evening sky".
    `\\b(?:under|beneath|against)\\s+(?:(?:the|a)\\s+)?` +
      `(?:(?:${TONE}){1,2}sky|(?:${TONE})?(?:moon|stars|${GLOW}))${LIGHT_ENDS}`,
    // "dimly lit by a lantern", "silhouetted against the window".
    `(?:\\b(?:only|dimly|softly|brightly|warmly|barely|half|back)[\\s-]+)?` +
      `\\blit\\s+(?:only\\s+)?(?:by|from)\\s+[^,.;]+?${LIGHT_ENDS}`,
    `\\bsilhouetted\\s+against\\s+[^,.;]+?${LIGHT_ENDS}`,
    // The words that say nothing but light, wherever they stand.
    '\\b(?:(?:dimly|softly|poorly|barely|half)[\\s-]+lit|(?:moon|star|back|lamp-?|candle-?|torch-?|lantern-?)lit)\\b',
    '\\b(?:in\\s+silhouette|silhouetted|shadowy|chiaroscuro)\\b',
    // A clause that is a time of day and nothing else ("a guard, night").
    `(?<=[,;.]\\s*)(?:(?:late|early)\\s+)?(?:${TIME}|${GLOW}|evening|morning)(?=\\s*(?:$|[,.;]))`,
  ].join('|'),
  'gi',
);

/**
 * What a new story's person or thing is told to be, without the phrases that only say what light or what time of day
 * they are in (KI-980). withoutLighting takes the words themselves out wherever they stand, and the shade of the
 * clothes, the hair and the skin went with them: "a dark suit" was painted "a suit", "a man with dark skin" "a man
 * with skin", "a midnight blue uniform" "a blue uniform" and "a night watchman" "a watchman", while the check was told
 * the whole words and failed what came of it. Places keep withoutLighting: their light is the renderer's tint.
 */
export function withoutLightPhrases(text: string): string {
  const kept = text.replace(LIGHT_PHRASES, ' ');
  if (kept === text) return clean(text);
  const tidy = kept
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/\b(?:and|with|in|under|by)\s*(?=[,.;]|$)/gi, '')
    .replace(/^[\s,;:.]+/, '');
  return clean(tidy) || clean(text);
}

export interface CharacterLook {
  name: string;
  description: string;
  basis: CastBasis;
  genericFigure?: string | null;
  /** Revision 2: mandatory for new characters (a figure without one comes out as a bare blob). */
  costume?: string | null;
  features?: string | null;
}

/**
 * How a person painted without the style anchor as its reference opens (PILOT-FIX-5b): the clothes first, as the
 * clothes it wears and no others. On Say What?, whose modern figure anchor wears a light blue shirt and grey trousers,
 * a prosecutor and the appeal court's people, asked for in plain suits, came back in that shirt and those trousers
 * attempt after attempt, whatever the words said after the style: the image model drew the reference's clothes.
 * Painted without it, the words are all it has, and the clothes come before anything else about the person.
 */
export const CLOTHES_FIRST = 'one single person dressed in exactly these clothes, in these colours, and no others';

/**
 * A mask over the whole face, and how it is drawn (KI-980): its dark colour now reaches the painter, and a dark mask
 * drawn with pale lips or rings round the eyes reads as blackface, which the check fails (CARICATURE_RULE, KI-705).
 * Said as what to draw, in the check's own words.
 */
const FACE_MASK = /\b(?:balaclavas?|(?:ski|stocking)[ -]masks?)\b/i;
export const MASK_PLAIN = 'the mask is one plain colour, its eye and mouth holes plain openings';

/** A person's words as a new story's drawing says them: no phrase of light, and a mask over the face drawn plainly. */
const newWords = (text: string): string => {
  const said = withoutLightPhrases(text);
  return FACE_MASK.test(said) ? `${said} (${MASK_PLAIN})` : said;
};

/**
 * The look part of a character's prompt: one person, the costume, the distinguishing features (`clothesFirst`: the
 * costume before the person). `alone` (ALONE_AND_BLANK's channels): each of them without the vehicles and places it
 * names (personOnly). `newStory`: in a new story's words (newWords).
 */
function lookOf(
  c: CharacterLook,
  v: Pick<VisualPolicy, 'lighting' | 'shading'>,
  { clothesFirst = false, alone = false, newStory = false },
): string {
  const words = newStory ? newWords : withoutLighting;
  const own = (text: string | null | undefined) => (alone ? personOnly(text) : (text ?? ''));
  const generic = newStory ? newWords(own(c.genericFigure)) : own(c.genericFigure);
  const said = c.basis === 'REAL_LABELLED' ? null : words(own(c.description));
  const body = c.basis === 'REAL_LABELLED' ? (flatLook(v) ? `a generic cartoon figure${generic ? `: ${clean(generic)}` : ''}, not a likeness of any real person` : `a generic illustrated figure with ${GENERIC_FACE}: ${clean(c.genericFigure!)}, not a likeness of any real person`) : said;
  const costume = own(c.costume).trim();
  const features = own(c.features).trim();
  if (clothesFirst && costume) {
    return [`${CLOTHES_FIRST}: ${words(costume)}`, body ? `the person: ${body}` : null, features ? `distinguishing features: ${words(features)}` : null].filter(Boolean).join('; ');
  }
  return [body ? `one single person: ${body}` : 'one single person', costume ? `wearing ${words(costume)}` : null, features ? `distinguishing features: ${words(features)}` : null].filter(Boolean).join('; ');
}

const SINGLE_AVOID = ['two people', 'several people', 'crowd', 'group', 'extra heads', 'merged figures', 'scattered eyes', 'floating eyes'];

/**
 * A character's base drawing. `clothesFirst` (a person painted without the style anchor as its reference, PILOT-FIX-5b):
 * its costume is said before anything else about it (CLOTHES_FIRST).
 */
export function characterPrompt(style: ChannelStylePack | PromptStyle, c: CharacterLook, o: { clothesFirst?: boolean } & DrawnFor = {}): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  const alone = aloneAndBlank(s);
  const look = lookOf(c, policyOf(s), { clothesFirst: o.clothesFirst, alone, newStory: alone && o.newStory });
  if (c.basis === 'REAL_LABELLED') {
    if (!c.genericFigure) throw new CastPromptError(`${c.name} is a real person: a generic figure to draw instead of a likeness is required`);
    const named = nameWordsIn(c.name, `${c.genericFigure} ${c.costume ?? ''} ${c.features ?? ''}`);
    if (named.length) throw new CastPromptError(`The generic figure for ${c.name} names them (${named.join(', ')}): describe a generic figure, never the person`);
  }
  return {
    prompt: `${styleOpening(s)}. ${look}. ${alone ? `${ALONE_AND_BLANK}. ${EMPTY_HANDED}. ` : ''}${styleOnly(s) ? `${DIFFERENT_PERSON}. ` : ''}${stickFigures(s) ? `The body is built ${s.anchored ? "exactly as the reference's figure is" : 'like this'}: ${STICK_BUILD}. ` : ''}Full body from head to feet, standing, facing the viewer, ${spriteFraming(policyOf(s))}`,
    negativePrompt: negative(s.pack, SPRITE_AVOID, spriteLightAvoid(policyOf(s)), SINGLE_AVOID, stickFigures(s) ? STICK_AVOID : [], c.basis === 'REAL_LABELLED' ? REAL_AVOID : []),
  };
}

export const isCorePose = (key: string): key is CastPoseKey => (CAST_POSE_KEYS as readonly string[]).includes(key);

/** A pose's description: the core one, else the one given, else the key in words. */
export function poseDescription(poseKey: string, given?: string | null): string {
  if (given?.trim()) return clean(given);
  return isCorePose(poseKey) ? CAST_POSE_DESCRIPTIONS[poseKey] : poseKey.replace(/-/g, ' ');
}

/**
 * How a pose that is about something beside the person is turned (KI-980): the stage takes every drawing to face right
 * and mirrors it for the other way, and nothing had said so to the painter. A pose of someone pointing came back
 * pointing left, or facing the viewer as the reference stands, and on screen they pointed away from the thing.
 */
export const TURNED_RIGHT = 'body and face turned three-quarters toward the RIGHT side of the picture';

/** The words between a look, a reach or a shout and what it is about. */
const AT = '(?:at|to|toward|towards|into|through|across|over|off|out|ahead|sideways|down at|up at)';
/**
 * Looking, in any form: a pose nobody described is asked for in the words of its key, "look toward door"
 * (poseDescription), and with "looking" and "looks" alone such a pose was turned any way. A look is no way: "a look of
 * horror over his face".
 */
const LOOKS =
  '(?:(?:look|peer|peek|squint)(?:s|ing)|(?:glanc|gaz|star)(?:es|ing)' +
  '|(?<!\\b(?:an?|the|his|her|their|one)\\s+(?:[a-z-]+\\s+)?)(?:look|peer|peek|squint|glance|gaze|stare))';
/** What is looked round, and not merely round about: "peeking round the corner". */
const ROUND = '(?:a?round)\\s+(?:the\\s+|an?\\s+)?(?:corner|door(?:way|frame)?|edge|curtain|pillar|wall|tree|side)';
/** What a hand is laid over: "hand over mouth" hands nothing over. */
const BODY = '(?:mouth|face|eyes?|ears?|nose|head|heart|chest|stomach|belly|forehead|chin|brow|lips|shoulder)';
/** The poses that are about something beside the person: they point, look, reach, hand over or lean. */
const ACTS_ON = new RegExp(
  `\\b(?:${[
    'pointing',
    `points?\\s+${AT}`,
    `${LOOKS}(?:\\s+[a-z]+){0,2}\\s+(?:${AT}|${ROUND})`,
    `(?:points?|${LOOKS}|fac(?:e|es|ing)|turn(?:s|ed|ing)?)\\s+(?:to\\s+)?(?:the\\s+)?(?:side|left|right)`,
    'watching',
    `(?:gestur(?:e|es|ing)|(?:aim|shout|yell)(?:s|ing)?)\\s+(?:[a-z]+\\s+){0,3}${AT}`,
    'handing',
    'hands\\s+(?:over\\s+)?(?:an?|some|something|it)',
    // As a key says it ("hand over bag"), and never "his hand over a cup".
    `(?<!\\b(?:an?|the|one|his|her|their|left|right|other|free)\\s)` +
      `hand\\s+(?:over(?!\\s+(?:(?:his|her|their|the)\\s+)?${BODY}\\b)|an?|some|something|it)`,
    '(?:pass|offer)(?:es|s|ing)?\\s+(?:an?|the|some|something|it|his|her|their)',
    // "Giving a folder to a judge", "showing him a card".
    '(?:giv(?:e|es|ing)|show(?:s|ing)?|pass(?:es|ing)?|offer(?:s|ing)?|present(?:s|ing)?)\\s+' +
      '(?:(?:[a-z]+\\s+){1,4}to|(?:someone|somebody|him|her|them)\\s+(?:an?|the|some|something|it|his|her|their))',
    'hold(?:s|ing)?\\s+(?:out|(?!(?:both|his|her|their)\\s+(?:arms|hands))(?:[a-z]+\\s+){1,4}out(?!\\s+of))',
    'reach(?:es|ing)?\\s+(?:[a-z]+\\s+){0,2}(?:for|to|toward|towards|out|across|over)',
    'shak(?:e|es|ing)\\s+hands',
    'lean(?:s|ing)(?!\\s+back)',
    'lean\\s+(?:on|against|over|across|forwards?|in|into|out|to|toward|towards)',
    'push(?:es|ing)?(?!\\s+ups?\\b)',
  ].join('|')})\\b`,
  'i',
);
/** ... unless it is at the viewer, up, round about or away, at the person's own watch or feet, or seen from behind. */
const NOT_BESIDE = new RegExp(
  `\\b(?:${[
    "(?:at|to|toward|towards|into|facing)\\s+(?:the\\s+)?(?:viewer|camera|audience|reader|lens|us)\\b(?!['’]s)",
    '(?:facing|straight|directly)\\s+(?:front|forward|forwards|ahead)',
    `(?:point(?:s|ing)?|${LOOKS})\\s+(?:straight\\s+)?(?:up|upward|upwards|skyward)\\b(?!\\s+at)`,
    '(?:at|to|toward)\\s+(?:the\\s+)?(?:sky|ceiling|stars|clouds|himself|herself|themselves|itself)',
    '(?:at|to)\\s+(?:his|her|their|its)\\s+(?:own\\s+)?(?:[a-z]+\\s+)?' +
      '(?:watch|wristwatch|wrist|hands?|palms?|feet|shoes|chest|head|face|nose|temple)',
    '(?:at|to)\\s+(?:watch|wristwatch|wrist|hands|palms|feet|shoes)',
    `${LOOKS}\\s+(?!${ROUND}\\b)(?:all\\s+)?(?:around|round|about|back|backward|backwards|away)`,
    '(?:over|across)\\s+(?:(?:the|his|her|their|one)\\s+)?shoulder',
    '(?:facing|turned)\\s+away|from\\s+(?:behind|the\\s+back)|back\\s+to\\s+the\\s+viewer',
    'left\\s+(?:and|or|to|then)\\s+(?:the\\s+)?right|right\\s+(?:and|or|to|then)\\s+(?:the\\s+)?left|both\\s+(?:ways|sides)',
  ].join('|')})\\b`,
  'i',
);
/** A pose drawn from the side, to the right, says its way already ("side view facing right"). */
const SIDE_ON = /\b(?:side view|side-on|profile)\b.*\bright\b|\bright\b.*\b(?:side view|side-on|profile)\b/i;

/** "Left" where it is a way or a side, never a hand, an arm or a lapel, nor "left and right". */
const LEFT = `left(wards?|(?:[- ]hand)?\\s+side)?(?=${[
  '\\s*(?:$|[.;:)])',
  '\\s*,(?!\\s*(?:then\\s+)?right)',
  '\\s+(?:with|while|as|at|in|on|to\\s+(?:an?|his|her|their))\\b',
  '\\s+and\\b(?!\\s+(?:then\\s+)?(?:the\\s+)?right)',
  '\\s+of\\s+the\\s+(?:picture|frame|scene|screen|image|stage)\\b',
].join('|')})`;
/**
 * What a person does to the left, by its words and never by an "-ing": "nothing left in the sack", "the last thing
 * left" and "having left with the bag" say no way, and came out as "nothing right in the sack".
 */
const GOES = [
  'point|look|glanc|gaz|star|peer|peek|squint|fac|turn|lean|reach|push|pull|aim|gestur|wav|nod|shout|yell',
  'walk|run|step|head|mov|go|rush|dash|sprint|strid|march|creep|crawl|sneak|jump|leap|div|lung|dodg|duck|climb|driv',
  'stand|sit|kneel|crouch|bend|bow|twist|tilt|swing|throw|kick|slid|veer|swerv|edg|shift',
].join('|');
const TO_THE_LEFT = new RegExp(
  `\\b((?:(?:to|toward|towards|on|at|from|facing)\\s+(?:the|(?:the\\s+)?viewer['’]s)\\s+(?:far\\s+)?)` +
    `|(?:${GOES})(?:[a-z]?ing|e?s|[a-z]?ed|e)?\\s+(?:to\\s+)?)${LEFT}`,
  'gi',
);
/** "To his left" is the picture's right of someone facing the viewer, and nobody reads it so: TURNED_RIGHT says it. */
const TO_THEIR_SIDE = new RegExp(
  `\\s*\\b(?:to|toward|towards|on)\\s+(?:his|her|their|its)\\s+(?:own\\s+)?(?:right(?=\\s*(?:$|[,.;]))|${LEFT})`,
  'gi',
);

/**
 * A new story's pose in the words it is drawn and checked with (KI-980): the person alone (personOnly), no phrase of
 * light, and, where the pose is about something beside them, the way they are turned, with any "to the left" of the
 * request put right. Read off the whole request, before the thing it is about goes out of it ("looking at the
 * helicopter" is drawn "looking"); the words never say where that thing is, or it would be drawn too.
 */
export function poseWords(description: string): string {
  const aside = description.replace(TO_THEIR_SIDE, '');
  const turned = aside !== description || (ACTS_ON.test(description) && !NOT_BESIDE.test(description));
  const righted = aside.replace(TO_THE_LEFT, (_, before: string, side?: string) => `${before}right${side ?? ''}`);
  const doing = withoutLightPhrases(personOnly(righted)).replace(/[\s,;.]+$/, '');
  if (!doing) return CAST_POSE_DESCRIPTIONS.neutral;
  return turned && !SIDE_ON.test(righted) ? `${doing}, ${TURNED_RIGHT}` : doing;
}

/**
 * A pose from the character's base image as the first reference (and the
 * style anchor as the second): the same character, same costume, a new pose.
 *
 * For a new story (`o.newStory`, KI-980) the words begin with what the person does. Told first, and at length, to be
 * the same as the reference, the image model drew the reference again: the pose was a few words after some two hundred.
 */
export function posePrompt(style: ChannelStylePack | PromptStyle, c: { basis: CastBasis; costume?: string | null; features?: string | null }, description: string, o: DrawnFor = {}): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  const face = c.basis === 'REAL_LABELLED' && !flatLook(policyOf(s)) ? `same face (${GENERIC_FACE})` : 'same face';
  const stick = stickFigures(s);
  // Where people are drawn alone, the words keep no vehicle or place they name (personOnly): "pointing at the
  // helicopter" is drawn "pointing", and the shot's props show the helicopter.
  const alone = aloneAndBlank(s);
  const own = (text: string | null | undefined) => (alone ? personOnly(text) : (text ?? '').trim());
  const features = own(c.features);
  const costume = own(c.costume);
  // A pose that was nothing but where the person stands ("beside the helicopter") is drawn standing relaxed.
  const newStory = alone && !!o.newStory;
  const doing = newStory ? poseWords(description) : alone ? personOnly(description) || CAST_POSE_DESCRIPTIONS.neutral : description;
  // A pose drawn alone still has the seat it sits on and the desk it works at (CUT-2).
  const furniture = alone ? furnitureOf(doing, newStory) : null;
  // The face is the identity: a pose that only carried the costume lost the guide's beard in every pose.
  const words = newStory ? newWords : withoutLighting;
  const same = `${face}, same facial hair and hair${features ? ` (${words(features)})` : ''}, same clothes${costume ? ` (${words(costume)})` : ''}, same colours, same proportions${stick ? ` (${STICK_BUILD})` : ''}`;
  const style2 = `${styleOpening(s, true)}${styleOnly(s) ? ` (${SECOND_IS_STYLE_ONLY})` : ''}`;
  const held = stick ? ` (${HELD_IN_HAND})` : '';
  const who = newStory
    ? `${doing}${held}. This is what the character of the first reference image does now, in place of how they stand there: the same character, ${same}, ${style2}`
    : `the same character as the first reference image, ${same}, ${style2}, now ${withoutLighting(doing)}${held}`;
  const onIt = newStory && tableDrawnWith(doing) ? `; ${ON_THEIR_TABLE}` : '';
  return {
    prompt: `${who}, one single person${alone ? ` (${ALONE_AND_BLANK})` : ''}${furniture ? ` (${furniture}${onIt})` : ''}, full body, ${spriteFraming(policyOf(s))}`,
    negativePrompt: negative(s.pack, SPRITE_AVOID, spriteLightAvoid(policyOf(s)), SINGLE_AVOID, stick ? [...STICK_AVOID, 'floating object', 'object hanging in the air'] : [], c.basis === 'REAL_LABELLED' ? REAL_AVOID : []),
  };
}

/** The look's words that describe figures (heads, limbs, eyes): never in an object's prompt, where they turn the object into a character. */
const FIGURE_WORDS = /\b(?:heads?|arms?|legs?|eyes?|faces?|bod(?:y|ies)|figures?|characters?|people|person|limbs?|hands?|feet)\b/i;

/** The channel's look as it applies to an object: its line, colours and shading, without its figure words. */
export function objectStyle(fragment: string, v: Pick<VisualPolicy, 'medium' | 'lighting' | 'shading'> = DEFAULT_VISUAL_POLICY): string {
  const kept = fragment
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !FIGURE_WORDS.test(x));
  if (kept.length) return kept.join(', ');
  return flatLook(v) ? 'simple 2D cartoon, flat colours, bold outline' : `${clean(v.medium)}, bold closed outline${v.shading === 'cel' ? ', cel shading' : ''}`;
}

/** How a thing with a face or legs of its own is asked for (own-face.ts, KI-980). */
const LIVING = {
  animal: {
    a: 'a single animal',
    the: 'The animal',
    // No word of legs: a shark or a snake asked for "with the legs such an animal has" is given some.
    just: 'Just the animal itself, whole, with the face and the body such an animal has',
  },
  likeness: {
    a: 'a single inanimate object',
    the: 'The object',
    just: 'Just the object, with the face or figure such an object has',
  },
  // Asked for as "just the animal, nothing else" its cart was left out; as an object with no legs, its horse was.
  harness: {
    a: 'an animal in harness together with what it pulls or carries,',
    the: 'The animal and what it pulls or carries',
    just:
      'Draw both, each whole and joined to the other as they belong, seen from the side: the animal with the face, ' +
      'the body and the legs it has, and all of what it pulls or carries; nothing else',
  },
} as const satisfies Record<OwnFace, unknown>;

/** What an object is never drawn with (the window and the door that grew faces and legs in the first quality render). */
const OBJECT_AVOID = ['face', 'eyes', 'mouth', 'arms', 'legs', 'feet', 'anthropomorphic object', 'cartoon character', 'mascot'];

/**
 * A prop: one inanimate object. Its reference is the SET anchor (line and
 * colours), never the character anchor: with a character as the reference
 * the image model draws the object as a character (a face, arms and legs).
 *
 * For a new story (`o.newStory`, KI-980) an animal, a statue or a mask is asked for with the face and legs it has
 * (`ownFace`, ownFaceOf), and the shade of a thing's own colour stays in its words (withoutLightPhrases).
 */
export function propPrompt(style: ChannelStylePack | PromptStyle, description: string, o: DrawnFor & { ownFace?: OwnFace | null } = {}): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  const v = policyOf(s);
  const newStory = !!o.newStory && aloneAndBlank(s);
  const living = newStory && o.ownFace ? LIVING[o.ownFace] : null;
  return {
    prompt: `${living?.a ?? 'a single inanimate object'} drawn as ${flatLook(v) ? 'a simple 2D cartoon prop' : 'an illustrated prop'}${s.anchored ? (styleOnly(s) ? ', matching the line and the way of colouring of the reference image (the reference is another picture, given only for its drawing style: draw nothing that is in it)' : ', matching the line and colours of the reference image') : ''}: ${objectStyle(s.pack.promptFragment, v)}. ${living?.the ?? 'The object'}: ${newStory ? withoutLightPhrases(description) : withoutLighting(description)}. ${living?.just ?? 'Just the object, it is not a character: no face, no eyes, no mouth, no arms, no legs'}. No people, ${living ? '' : 'no hands, '}no text, isolated, ${spriteFraming(v)}`,
    negativePrompt: negative(s.pack, SPRITE_AVOID, spriteLightAvoid(v), living ? ['people'] : ['people', 'hands', ...OBJECT_AVOID]),
  };
}

/**
 * How near a new story's place is seen from (KI-980). As a "wide shot" a room was painted from its far corner, its
 * doors, desks and chairs small, and the people drawn at their own height over it stood as giants on a strip of floor.
 * It names nobody: a person in a place's words is drawn into the place.
 */
export const NEAR_VIEW =
  'a medium view at standing eye level, from a few steps away, the floor or ground across the whole front of the picture, its doors, furniture and fittings drawn large';
/** A place asked for from far or from above is that view, and no view from a few steps away at eye level. */
const FAR_VIEW = new RegExp(
  '\\b(?:(?:seen|viewed|shown|drawn|view)\\s+from\\s+(?:high|far|above|afar|the\\s+air|(?:a|some)\\s+(?:height|distance)' +
    "|(?:a|the)\\s+(?:helicopter|plane))|aerial\\s+view|bird['’]?s?[- ]eye|looking\\s+straight\\s+down|panorama)\\b",
  'i',
);
/** The size of shot a place is asked for in: a new story's near view, else today's words. */
const shotOf = (description: string, o: DrawnFor): string =>
  o.newStory && o.view !== 'WIDE' && !FAR_VIEW.test(description) ? NEAR_VIEW : 'wide shot';

/**
 * A set: the set anchor's style, no people, characters or text. In flat even
 * light it is daylight (night is the renderer's tint, so its light words are
 * taken out); under dramatic lighting it is painted in the light its
 * description names, with atmosphere, depth and perspective. A new story's
 * place is seen from near where the anchors are style only (`o`, KI-980).
 */
export function setPrompt(style: ChannelStylePack | PromptStyle, description: string, o: DrawnFor = {}): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  const v = policyOf(s);
  const dramatic = v.lighting === 'dramatic';
  const shot = styleOnly(s) ? shotOf(description, o) : 'wide shot';
  const look = dramatic
    ? `an illustrated environment with dramatic lighting, atmosphere, depth and perspective${v.shading === 'cel' ? ', cel-shaded' : ''}, ${shot}, an empty stage for the characters`
    : `simple flat background, ${shot}, flat even lighting${v.shading === 'cel' ? ', cel shading' : ''}, empty stage for cartoon characters`;
  const place = dramatic ? clean(description) : withoutLighting(description);
  // Style only: the place first and in full, what the reference is for, then the look in the words that describe a
  // picture (never its figure words, which draw people into a set).
  if (styleOnly(s)) {
    return {
      prompt: `background scene of ONE place: ${place}. Draw this place and only this place, with its own architecture, furniture and layout exactly as described. ${TO_EVERY_EDGE}. ${DIFFERENT_PLACE}. Drawn in the reference's ${flatLook(v) ? 'cartoon ' : ''}drawing style: ${objectStyle(s.pack.promptFragment, v)}, ${look}, no characters, no people, no text. ${EMPTY_OF_PEOPLE_AND_WORDS}`,
      negativePrompt: negative(s.pack, ['people', 'characters', 'figures', 'animals in the foreground', 'lettering on signs', ...(dramatic ? [] : ['dark night scene']), ...CUTAWAY_AVOID]),
    };
  }
  return {
    prompt: `${styleOpening(s)}, background scene: ${place}, ${look}, no characters, no people, no text`,
    negativePrompt: negative(s.pack, ['people', 'characters', 'figures', 'animals in the foreground', 'lettering on signs', ...(dramatic ? [] : ['dark night scene'])]),
  };
}

/**
 * What a picture of a place as the story left it is told of its reference (KI-836): the reference is the place's own
 * picture before the change, never a style swatch, and the new picture is that one painted again with the change.
 */
export const SAME_PLACE_AGAIN =
  'The reference image is THIS VERY PLACE before the change: paint the same picture again, exactly as it is there (the same view, layout, architecture, furniture, objects, colours, drawing style and light; nothing added, moved or taken away)';

/**
 * A place as the story left it (KI-836, stage/state.ts), painted from its own picture before the change (the
 * reference): the same place in the same words as setPrompt's, told to keep the reference picture and change only
 * what `change` says ("its glass broken; its steel door blown open"). A new story's names no size of shot (KI-980): the
 * picture it is painted from has one, and "wide shot" beside "the same view" asked for two.
 */
export function afterSetPrompt(style: ChannelStylePack | PromptStyle, description: string, change: string, o: DrawnFor = {}): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  const v = policyOf(s);
  const dramatic = v.lighting === 'dramatic';
  const shot = o.newStory && aloneAndBlank(s) ? '' : 'wide shot, ';
  const look = dramatic ? `an illustrated environment, ${shot}an empty stage for the characters` : `simple flat background, ${shot}flat even lighting, empty stage for cartoon characters`;
  const place = dramatic ? clean(description) : withoutLighting(description);
  const changed = clean(change).replace(/[.\s]+$/, '');
  return {
    prompt: `background scene of ONE place: ${place}. ${SAME_PLACE_AGAIN}, changed ONLY so: ${changed}. Show the change plainly, where the place's words put it. ${TO_EVERY_EDGE}. Drawn in the reference's own drawing style: ${look}, no characters, no people, no text. ${EMPTY_OF_PEOPLE_AND_WORDS}`,
    negativePrompt: setPrompt(style, description).negativePrompt,
  };
}

/**
 * The light of a time of day, in the order its words are looked for, with the tint the flat look lays over the stage,
 * and the grade: the same thing strong enough to be seen at a glance. The second live look test rendered "night" and
 * "dusk" as plain daylight: the dusk tint multiplied the picture by about 0.85, which nobody reads as a time of day.
 * A grade multiplies it down to about 0.4 to 0.7 for night (deep blue) and 0.6 to 0.9 for dusk (a low red sun).
 *
 * Pre-dawn is the dark before sunrise (KI-765): story 1's storyboard asked for "a pre-dawn blue wash" over the robbery
 * and got the warm dawn light, its words read as "dawn". Its grade is the one story 1's hand-made cut gave those
 * scenes: the night's blue, lighter, so the people still read.
 */
const LIGHTS = [
  { light: 'pre-dawn', words: /\b(pre-?dawn|before (?:dawn|sunrise|first light)|small hours|wee hours|early hours)\b/g, tint: { colour: '#1d2b5c', opacity: 0.3 }, grade: { colour: '#3d4f9e', opacity: 0.55 } },
  { light: 'night', words: /\b(night|night-?time|midnight|moonlit|moonlight|darkness|in the dark)\b/g, tint: { colour: '#1d2b5c', opacity: 0.42 }, grade: { colour: '#3d4f9e', opacity: 0.8 } },
  { light: 'dusk', words: /\b(dusk|twilight|sunset|evening|late[- ]day|late afternoon|golden hour)\b/g, tint: { colour: '#8a4f7d', opacity: 0.28 }, grade: { colour: '#d9705f', opacity: 0.62 } },
  { light: 'candlelight', words: /\b(candle-?lit|candlelight|lamplight|torchlight|lanterns?|firelight)\b/g, tint: { colour: '#ffb15e', opacity: 0.24 }, grade: { colour: '#e89a4a', opacity: 0.6 } },
  { light: 'dawn', words: /\b(dawn|sunrise|early[- ]morning)\b/g, tint: { colour: '#ffcfa3', opacity: 0.18 }, grade: { colour: '#ffc08f', opacity: 0.45 } },
] as const;
export type TimeOfDayLight = (typeof LIGHTS)[number]['light'];
/** A light a shot's words name: a time of day, or daylight named as such (midday, afternoon, a neutral daytime wash). */
export type NamedLight = TimeOfDayLight | 'day';
/**
 * Daylight named (no tint): a shot that names it keeps it, never taking its place's other light (KI-765). A wash named
 * by its colour alone ("a warm cream wash", "a muted cream wash") names no light: story 1's storyboard gives it to
 * shots of every time, the counting centre's first shot before the pre-dawn robbery among them.
 */
const DAYLIGHT = /\b(midday|mid-day|noon|afternoon|day-?time|daylight|broad day|sunny|sunlit|morning|neutral (?:daytime )?(?:wash|light))\b/g;
/** Where a light named is where a change of light starts ("shifts from night blue to", "dawn to midday"), not where it settles. */
const FROM_BEFORE = /\bfrom\s+(?:[a-z-]+\s+)?$/;
const TO_AFTER = /^(?:\s+[a-z-]+)?\s+to\b/;
/**
 * A wash or sky the words call dark blue (GRADE-1, KI-845): "early morning" so named is the dark before sunrise, not its
 * warm light. Story 1's storyboard put the roof at "five twenty-one in the morning" under "a dark blue early-morning
 * wash" and got the warm dawn grade, lighter than the hangar's pre-dawn half an hour later. "Dawn" and "sunrise" named
 * outright keep their light, as does a dark blue the light changes from ("from night blue to warm cream").
 */
const DARK_BLUE = /\b(?:dark|deep|night|navy|midnight|inky|steel)[- ]blue\b|\bblue[- ]black\b/g;
const EARLY_MORNING = /^early[- ]morning$/;
/** A set's time-of-day tint as the stage draws it. */
export interface StageTint {
  colour: string;
  opacity: number;
  /** A grade: laid under the pops, which keep their own colours. */
  keepPops?: boolean;
}

/**
 * The light a shot's words name (null: none), from its lighting/environment/mood words, the first in LIGHTS' order and
 * daylight last. Words inside a longer light's ("dawn" in "pre-dawn", "morning" in "early morning") are that light's.
 * Where the words name a change of light, the light it starts from is passed over for the one it settles in ("the
 * wash shifts from night blue to warm cream ... at sunrise": dawn; "a wash shifting dawn to midday": daylight), unless
 * that is all they name.
 * "Early morning" the same words call dark blue is the dark before sunrise (DARK_BLUE).
 */
export function namedLight(text: string): NamedLight | null {
  const t = text.toLowerCase();
  const found: { light: NamedLight; from: number; to: number }[] = [];
  const darkBlue = [...t.matchAll(DARK_BLUE)].some((m) => !FROM_BEFORE.test(t.slice(0, m.index)) && !TO_AFTER.test(t.slice(m.index + m[0].length)));
  for (const [light, words] of [...LIGHTS.map((l) => [l.light, l.words] as const), ['day', DAYLIGHT] as const]) {
    for (const m of t.matchAll(words)) found.push({ light: light === 'dawn' && darkBlue && EARLY_MORNING.test(m[0]) ? 'pre-dawn' : light, from: m.index, to: m.index + m[0].length });
  }
  const own = found.filter((f) => !found.some((g) => g !== f && g.from <= f.from && g.to >= f.to && g.to - g.from > f.to - f.from));
  const settled = own.filter((f) => !FROM_BEFORE.test(t.slice(0, f.from)) && !TO_AFTER.test(t.slice(f.to)));
  const named = new Set((settled.length ? settled : own).map((f) => f.light));
  return [...LIGHTS.map((l) => l.light), 'day' as const].find((l) => named.has(l)) ?? null;
}

/** The time-of-day light a shot's words name (null: daylight, none), from its lighting/environment/mood words. */
export function lightOf(text: string): TimeOfDayLight | null {
  const light = namedLight(text);
  return light === 'day' ? null : light;
}

/** A light's tint (null: daylight, none); `graded`: its grade (seen at a glance, under the pops). */
export function tintOfLight(light: NamedLight | null, graded = false): StageTint | null {
  const found = LIGHTS.find((l) => l.light === light);
  if (!found) return null;
  return graded ? { ...found.grade, keepPops: true } : { ...found.tint };
}

/**
 * The tint a shot's light asks for (null: daylight, none), from its lighting/environment/mood words. `graded`: the
 * grade instead (seen at a glance, under the pops); the plain tint is History & Economics', as it always was.
 */
export function tintOf(text: string, graded = false): StageTint | null {
  return tintOfLight(lightOf(text), graded);
}

/** The time of day a tint is the grade or the plain tint of (null: none of them). */
export function lightOfTint(tint: { colour: string; opacity: number } | null | undefined): TimeOfDayLight | null {
  if (!tint) return null;
  const same = (a: { colour: string; opacity: number }) => a.colour.toLowerCase() === tint.colour.toLowerCase() && Math.abs(a.opacity - tint.opacity) < 1e-6;
  return LIGHTS.find((l) => same(l.grade) || same(l.tint))?.light ?? null;
}

/** A stable seed per library item (same channel, item and pose → same seed), a positive 31-bit integer. */
export function castSeed(...parts: string[]): number {
  return createHash('sha256').update(parts.join('\u0000')).digest().readUInt32BE(0) & 0x7fffffff;
}
