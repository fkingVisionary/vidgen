import { createHash } from 'node:crypto';
import { castHead, describesSeveral, groupWords, namesSeveral, type ContinuitySpec, type RenderStageParams, type StageActor, type StageCameraKey, type StagePop, type StageProp, type StageShape } from '@docengine/core';
import { lightOf, namedLight, tintOf, type NamedLight, type StageTint, type TimeOfDayLight } from '../cast/prompts.ts';
import type { SpriteAspect } from './motion.ts';
import type { CastPlanCharacter, ShotInput } from './types.ts';

/**
 * Staging rules (Revision 2, Q4), enforced by code on whatever the
 * choreographer (or the simple staging) wrote:
 *
 * - actors stand on one shared floor line (feet at FLOOR_Y);
 * - characters are 0.45–0.65 of the frame tall, all within ±10 % of the
 *   scene's median height (a child or a deliberate size gag is exempt);
 * - at most 4 actors;
 * - no two actors' boxes overlap by more than 15 % (they are spread out);
 * - every actor faces the action (sprites face right; an actor right of the
 *   group's centre is flipped to face left);
 * - a person comes on and goes off at a side of the frame (or is there),
 *   never through the top or the bottom, which would pass through the set
 *   drawn above or below them (CUT-4);
 * - a shot with no actors still shows something: a prop or a pop (a
 *   legend gets "THE LEGEND SAYS…" and a document, an ABSENCE shot question
 *   marks), with a camera move across the set;
 * - time of day is a tint on the set, never painted (flat even light; under
 *   dramatic light the set is drawn in its own light and gets no tint); on
 *   the cut-out cartoon without a guide it is a grade, strong enough to be
 *   seen at a glance, laid under the pops;
 * - the only scene without a set is the insert card of the cut-out cartoon
 *   without a guide: one object, large, on a sunburst.
 */

export const FLOOR_Y = 0.95;
export const ACTOR_HEIGHT = { min: 0.45, max: 0.65, spread: 0.1 } as const;
export const MAX_ACTORS = 4;
export const MAX_OVERLAP = 0.15;
/** A standing cartoon figure's width as a share of its height (giant head, stick limbs). */
const FIGURE_ASPECT = 0.55;
export const FRAME_ASPECT = 16 / 9;

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Just over a person's head (their feet less their height): where a thought bubble's tail trails to (plan.ts thoughtBubbles, KI-806). */
export const overHead = (a: Pick<StageActor, 'x' | 'y' | 'height'>): { x: number; y: number } => ({ x: a.x, y: round3(Math.max(0, a.y - a.height * 1.02)) });
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** An actor's box across the frame (x fractions). */
export const halfWidth = (a: Pick<StageActor, 'height'>) => (a.height * FIGURE_ASPECT) / FRAME_ASPECT / 2;

/** The share of the narrower box two actors' boxes overlap by. */
export function overlapOf(a: Pick<StageActor, 'x' | 'height'>, b: Pick<StageActor, 'x' | 'height'>): number {
  const [al, ar] = [a.x - halfWidth(a), a.x + halfWidth(a)];
  const [bl, br] = [b.x - halfWidth(b), b.x + halfWidth(b)];
  const inter = Math.max(0, Math.min(ar, br) - Math.max(al, bl));
  return inter / Math.min(ar - al, br - bl);
}

export type RuledActor = StageActor & { sizeGag?: boolean };

/**
 * The way the stage faces people standing at these x (true: mirrored, facing left): toward the middle of the group;
 * someone alone, toward the frame's. One rule for the staging and for what the director is told of it (KI-982): he was
 * told the choreographer's own `flip`, which is overwritten here, and could send a scene back for a facing nobody
 * would see.
 */
export function facesLeft(xs: readonly number[]): boolean[] {
  const centre = xs.length > 1 ? xs.reduce((n, x) => n + x, 0) / xs.length : 0.5;
  return xs.map((x) => x > centre + 0.01);
}

/**
 * Where the staging rules stand the people of a scene, before they are faced (what changed is noted): at most
 * MAX_ACTORS, their heights, one floor line, on and off at a side, spread out where they were crowded, all inside the
 * frame. Shared with what the director is told of a scene (KI-982): people who are crowded are spread first and faced
 * after, so a way to face read off the places the answer gave them was wrong for some of them.
 */
export function stoodByRules(input: readonly RuledActor[], notes: string[]): RuledActor[] {
  let actors = input.map((a) => ({ ...a }));
  if (actors.length > MAX_ACTORS) {
    notes.push(`${actors.length} actors: only the first ${MAX_ACTORS} are staged (a crowded frame reads as noise)`);
    actors = actors.slice(0, MAX_ACTORS);
  }
  // Heights: in range, and the same (±10 %) unless a size gag.
  const regular = actors.filter((a) => !a.sizeGag);
  if (regular.length) {
    const sorted = regular.map((a) => clamp(a.height, ACTOR_HEIGHT.min, ACTOR_HEIGHT.max)).sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    let changed = false;
    for (const a of actors) {
      if (a.sizeGag) continue;
      const h = round3(clamp(clamp(a.height, ACTOR_HEIGHT.min, ACTOR_HEIGHT.max), median * (1 - ACTOR_HEIGHT.spread), median * (1 + ACTOR_HEIGHT.spread)));
      if (Math.abs(h - a.height) > 0.001) changed = true;
      a.height = h;
    }
    if (changed) notes.push(`actor heights set to ${ACTOR_HEIGHT.min}–${ACTOR_HEIGHT.max} of the frame, within ±${ACTOR_HEIGHT.spread * 100}% of each other`);
  }
  // One floor line.
  if (actors.some((a) => a.y !== FLOOR_Y)) for (const a of actors) a.y = FLOOR_Y;
  // On and off at a side, never through the scenery (CUT-4): everyone stands on the floor line, so a person dropping in
  // from the top of the frame passes through whatever the set draws above them (a ceiling, a balcony, a cage's roof:
  // story 1's hand-made cut had two robbers fall through a cage onto a balcony), and one rising from the bottom passes
  // through the floor. A person comes on and goes off at the nearer side; things are still thrown or dropped in, as props.
  const through: string[] = [];
  for (const a of actors) {
    const side = a.x < 0.5 ? 'left' : 'right';
    if (a.enter.from === 'top' || a.enter.from === 'bottom') {
      through.push(`actor "${a.id}" comes on from the ${side}, not the ${a.enter.from}`);
      a.enter = { ...a.enter, from: side };
    }
    if (a.exit && (a.exit.to === 'top' || a.exit.to === 'bottom')) {
      through.push(`actor "${a.id}" goes off to the ${side}, not the ${a.exit.to}`);
      a.exit = { ...a.exit, to: side };
    }
  }
  if (through.length) notes.push(`${through.join('; ')}: a person never passes through the scenery`);
  // No overlap above 15 %: spread them evenly in their left-to-right order.
  const order = [...actors].sort((a, b) => a.x - b.x);
  const crowded = order.some((a, i) => i > 0 && overlapOf(order[i - 1]!, a) > MAX_OVERLAP);
  if (crowded) {
    const widest = Math.max(...order.map((a) => halfWidth(a) * 2));
    // A little air between them where the frame allows; never more overlap than the rule.
    const gap = Math.max(widest * (1 - MAX_OVERLAP * 0.5), Math.min(widest * 1.15, 0.8 / Math.max(1, order.length - 1)));
    const span = gap * (order.length - 1);
    const centre = clamp(order.reduce((n, a) => n + a.x, 0) / order.length, 0.08 + span / 2, 0.92 - span / 2);
    order.forEach((a, i) => (a.x = round3(clamp(centre - span / 2 + i * gap, 0.06, 0.94))));
    notes.push('actors spread out: their boxes overlapped by more than 15%');
  }
  // Inside the frame: a figure is never cut off at the edge (with room for a slow push-in).
  for (const a of actors) {
    const hw = halfWidth(a);
    const x = round3(clamp(a.x, hw + 0.05, 1 - hw - 0.05));
    if (x !== a.x) a.x = x;
  }
  return actors;
}

/** The actors of a scene with the staging rules applied (what changed is noted). */
export function applyStagingRules(input: readonly RuledActor[], notes: string[]): StageActor[] {
  const actors = stoodByRules(input, notes);
  // Faces toward the action: the group's centre (alone: the frame's centre).
  const left = facesLeft(actors.map((a) => a.x));
  for (const [i, a] of actors.entries()) {
    if (left[i]) a.flip = true;
    else delete a.flip;
  }
  return actors.map(({ sizeGag: _gag, ...a }) => a);
}

// ── Shots without actors ─────────────────────────────────────────────────────

const LEGEND = /\b(legend|legendary|myth|mythical|folklore|anecdote|apocryphal|the story goes|it is said|rumou?r(?:ed|s)?|tale)\b/i;

export type ShotDevice = 'legend' | 'absence' | 'competing' | 'plain';

/** What a shot without actors stands on: a legend, an absence, competing versions, or nothing in particular. */
export function deviceOf(shot: Pick<ShotInput, 'spec'>): ShotDevice {
  const spec = shot.spec;
  const text = [spec.description, spec.purpose, ...spec.overlays.map((o) => o.text), ...spec.notes].join(' ');
  if (spec.uncertaintyDevice === 'LABELLED_LEGEND' || LEGEND.test(text)) return 'legend';
  if (spec.uncertaintyDevice === 'ABSENCE') return 'absence';
  if (spec.uncertaintyDevice === 'COMPETING_VERSIONS') return 'competing';
  return 'plain';
}

export const LEGEND_POP = 'THE LEGEND SAYS…';
const POP_COLOUR = '#ffd447';

/**
 * Pops a shot without actors gets so it is never a bare picture: the sign of
 * its device, timed through the scene (so it also moves). Props come from
 * the caller (a document, the shot's object).
 */
export function devicePops(device: ShotDevice, sceneMs: number): StagePop[] {
  const at = (f: number) => Math.round(sceneMs * f);
  switch (device) {
    case 'legend':
      return [
        { atMs: at(0.08), x: 0.5, y: 0.16, text: LEGEND_POP, size: 96, colour: POP_COLOUR, rotation: -4 },
        { atMs: at(0.55), x: 0.82, y: 0.32, text: '?', size: 140, colour: '#ffffff', rotation: 10 },
      ];
    case 'absence':
      return [
        { atMs: at(0.15), x: 0.3, y: 0.3, text: '?', size: 150, colour: '#ffffff', rotation: -10 },
        { atMs: at(0.45), x: 0.68, y: 0.26, text: '?', size: 120, colour: '#ffffff', rotation: 8 },
        { atMs: at(0.72), x: 0.5, y: 0.18, text: '?', size: 180, colour: POP_COLOUR, rotation: -3 },
      ];
    case 'competing':
      return [
        { atMs: at(0.12), x: 0.28, y: 0.22, text: 'VERSION 1', size: 72, colour: POP_COLOUR, rotation: -6 },
        { atMs: at(0.5), x: 0.72, y: 0.22, text: 'VERSION 2?', size: 72, colour: '#ffffff', rotation: 6 },
      ];
    case 'plain':
      return [{ atMs: at(0.3), x: 0.78, y: 0.22, text: '!', size: 140, colour: POP_COLOUR, rotation: 8 }];
  }
}

/** A prop dropping in and settling (the shot's object, a document). */
export function droppingProp(id: string, sprite: string, sceneMs: number, x = 0.66, height = 0.4): StageProp {
  const land = Math.min(sceneMs, 700);
  return { id, sprite, height, keys: [{ atMs: 0, x, y: -0.3, rotation: -12 }, { atMs: land, x, y: 0.62, rotation: 3 }], arc: 0, landing: 'bounce', zIndex: 29 };
}

/**
 * A lone object in a set, for the cut-out cartoon without a guide: it drops in from above the frame and comes to
 * rest ON something (code lands it on the surface under it, else on the floor line), at the size the art director
 * gave it against a person. Never left hanging over the place (the first live bench run pasted a clog a third of the
 * frame tall in mid-air over a street).
 */
export function landingProp(id: string, sprite: string, sceneMs: number, x: number, height: number): StageProp {
  const land = Math.min(sceneMs, 700);
  const rest = Math.round((FLOOR_Y - height / 2) * 1000) / 1000;
  return { id, sprite, height, keys: [{ atMs: 0, x, y: -0.3, rotation: -12 }, { atMs: land, x, y: rest, rotation: 0 }], arc: 0, landing: 'bounce', zIndex: 29, placement: 'moves' };
}

/**
 * The insert card (the cut-out cartoon without a guide): one object shown
 * large in the middle of a sunburst, with a pop naming it under it. It is the
 * only stage scene without a set, and only while it holds its object: an
 * empty sunburst read as a blank card.
 */
export const INSERT_CARD = { colour: '#f6c453', x: 0.5, y: 0.44, height: 0.44, nameY: 0.72 } as const;

/** The object of an insert card: centred, large, still (the sunburst turns behind it). */
export function insertProp(id: string, sprite: string, atMs = 0): StageProp {
  return { id, sprite, height: INSERT_CARD.height, keys: [{ atMs, x: INSERT_CARD.x, y: INSERT_CARD.y, rotation: 0 }], arc: 0, zIndex: 29, placement: 'rests' };
}

/** Whether a stage scene is an insert card: no set, a sunburst, nobody on it, and an object to show. */
export function isInsertCard(p: { set: { background?: string | undefined; pattern?: string | undefined }; actors: readonly unknown[]; props: readonly unknown[] }): boolean {
  return !p.set.background && p.set.pattern === 'sunburst' && p.actors.length === 0 && p.props.length > 0;
}

/**
 * Whether a prop is in the air (KI-802, flight.ts): an aircraft kept in its set's open sky by the flight pass, and left
 * alone by everything that sets a prop on a surface.
 */
export const flies = (prop: Pick<StageProp, 'placement'>): boolean => prop.placement === 'flies';

/** An object carried on from the shot before is given an id `kept1`, `kept2`… (a choreographed prop's is `p1`, `p2`…). */
const KEPT_ID = /^kept\d+$/;

/** Whether a prop is an object carried on from the shot before (prop-cuts.ts's objectsKept): the place's, not the shot's own staging. */
export const isKept = (prop: Pick<StageProp, 'id'>): boolean => KEPT_ID.test(prop.id);

/**
 * Whether a prop is a thought bubble's picture of a thing (KI-805): it rides on a bubble of its scene (`attachTo`).
 * It is the bubble's, drawn in it at the bubble's size, never the thing itself in the place: it is not set on a floor
 * or a table, held to the floor as a large object, drawn at the place's size, left out as a vehicle the place cannot
 * have, or kept clear of as a large object people stand beside. (Riding on a shape, it is already never carried over
 * a cut, remembered where it stood, flown or moved clear of the narrator or the captions.)
 */
export const pictured = (p: Pick<RenderStageParams, 'shapes'>, prop: Pick<StageProp, 'attachTo'>): boolean => prop.attachTo !== undefined && p.shapes.some((sh) => sh.id === prop.attachTo && sh.kind === 'bubble');

/** How much of its bubble a thing pictured in it fills (KI-805): the row of the bubble's pictures inside its ellipse, clear of the outline. */
export const BUBBLE_FILL = 0.8;
/** The gap between two pictures in one bubble, as a share of their height. */
const PICTURE_GAP = 0.1;

/**
 * What a scene's thought bubbles hold, as their pictures of the things (KI-805). A prop of the shot's own staging
 * whose every key lies inside a bubble (the choreographer's "a thought bubble holding the thing itself"), or that
 * already rides on one, is that bubble's picture: it rides on the bubble (`attachTo`), still and upright from its first
 * key's time. A bubble's pictures stand in a row across its middle, in the order they were staged from left to right,
 * as large as the row fits inside the bubble's ellipse (BUBBLE_FILL of it), each as wide as its drawing (`aspect`; a
 * square drawing where it is not known): a helicopter someone thinks of is drawn in the thought, not standing in the
 * room at its real size. Returns the props (each one unchanged where it already was so) and a note for each made a
 * picture.
 */
export function picturesIn(p: Pick<RenderStageParams, 'shapes' | 'props'>, aspect?: SpriteAspect): { props: StageProp[]; notes: string[] } {
  const bubbles = p.shapes.filter((sh) => sh.kind === 'bubble');
  if (!bubbles.length) return { props: [...p.props], notes: [] };
  const inside = (sh: StageShape, k: { x: number; y: number }) => Math.abs(k.x - sh.x) <= sh.w / 2 && Math.abs(k.y - sh.y) <= sh.h / 2;
  const holder = (prop: StageProp): StageShape | undefined =>
    prop.attachTo !== undefined ? bubbles.find((sh) => sh.id === prop.attachTo) : prop.piece || isKept(prop) ? undefined : bubbles.find((sh) => prop.keys.every((k) => inside(sh, k)));
  const held = new Map<StageShape, StageProp[]>();
  for (const prop of p.props) {
    const sh = holder(prop);
    if (sh) held.set(sh, [...(held.get(sh) ?? []), prop]);
  }
  const laid = new Map<StageProp, StageProp>();
  const notes: string[] = [];
  for (const [sh, things] of held) {
    const row = [...things].sort((a, b) => a.keys[0]!.x - b.keys[0]!.x);
    const aspects = row.map((x) => aspect?.(x.sprite) || 1);
    const across = aspects.reduce((n, a) => n + a, 0) + PICTURE_GAP * (row.length - 1);
    // The row's box, `height` tall and height·across wide (height·across / FRAME_ASPECT of the frame's width), with its
    // corners on BUBBLE_FILL of the bubble's ellipse: (width / sh.w)² + (height / sh.h)² = BUBBLE_FILL².
    const height = round3(clamp(BUBBLE_FILL / Math.hypot(across / FRAME_ASPECT / sh.w, 1 / sh.h), 0.02, 1.5));
    let left = sh.x - (height * across) / FRAME_ASPECT / 2;
    for (const [i, x] of row.entries()) {
      const w = (height * aspects[i]!) / FRAME_ASPECT;
      const key = { atMs: x.keys[0]!.atMs, x: round3(left + w / 2), y: round3(sh.y), rotation: 0 };
      left += w + (height * PICTURE_GAP) / FRAME_ASPECT;
      const { landing: _landing, flight: _flight, turns: _turns, ...rest } = x;
      const picture: StageProp = { ...rest, height, keys: [key], arc: 0, placement: 'rests', attachTo: sh.id };
      laid.set(x, JSON.stringify(picture) === JSON.stringify(x) ? x : picture);
      if (x.attachTo !== sh.id) notes.push(`prop "${x.id}" is the picture in thought bubble "${sh.id}" (KI-805): drawn in the bubble, ${height} of the frame tall, never set on the floor`);
    }
  }
  return { props: p.props.map((x) => laid.get(x) ?? x), notes };
}

/** A slow pan across the set at a slight zoom: the camera move of a shot without actors. */
export function panAcross(sceneMs: number): StageCameraKey[] {
  return [
    { atMs: 0, zoom: 1.15, x: -0.06, y: 0, ease: 'snap' },
    { atMs: Math.max(1, sceneMs), zoom: 1.2, x: 0.06, y: 0, ease: 'smooth' },
  ];
}

/** The tint a shot's light asks for (night, dusk, candlelight), from its lighting, environment and mood; `graded`: as a grade seen at a glance (see tintOf). */
export function shotTint(shot: ShotInput, graded = false): StageTint | null {
  return tintOf([shot.spec.lighting, shot.spec.environment.description, shot.spec.mood].join(' '), graded);
}

/** The time-of-day light a shot names (the words shotTint reads; null: daylight). */
export function shotLight(shot: ShotInput): TimeOfDayLight | null {
  return lightOf([shot.spec.lighting, shot.spec.environment.description, shot.spec.mood].join(' '));
}

/** The light a shot's words name, daylight named as such (`day`), null where they name none (KI-765). */
export function shotNamedLight(shot: ShotInput): NamedLight | null {
  return namedLight([shot.spec.lighting, shot.spec.environment.description, shot.spec.mood].join(' '));
}

// ── Groups: one person per character ─────────────────────────────────────────

const VARIATIONS = [
  { build: 'tall and thin with a long face', mark: 'a pointed grey beard' },
  { build: 'short and round with rosy cheeks', mark: 'a bushy brown moustache' },
  { build: 'medium height with broad shoulders', mark: 'clean-shaven with thick eyebrows' },
  { build: 'stooped and elderly', mark: 'white whiskers and small spectacles' },
];
/** Words that would put text into a sprite (plan.ts's TEXT_WORDS, which characterProblem refuses), kept out of a member's description. */
const SPRITE_TEXT =
  /\b(text|texts|writing|written|words?|letters?|lettering|inscri\w*|label(?:led|ed|s)?|captions?|signs? (?:saying|reading)|reads?|reading|says|saying|titled|headlines?|logos?|numbers?|numerals?|digits?|name ?(?:cards?|tags?|plates?)|(?:press|id|identity|place|tray|time|score) ?cards?|badges?|newspapers?|papers? (?:reading|saying|with)|clock ?faces?|placards?|banners?|posters?|stickers?|marked|stamped|printed|emblazoned)\b|["“”]|(?:^|\s)'[^']+'|\b\d{1,2}:\d{2}\b/i;
/**
 * Words that put more than one person into a member's picture (PILOT-FIX-4): story 1's second render drew "one of the
 * bomb technicians" as three technicians, a police officer with three more in the car, an onlooker beside two judges.
 */
const SEVERAL =
  /\b(?:two|three|four|five|six|several|many|both|pairs?|trios?|teams?|crews|officers|men|women|people|persons|staff|colleagues|others|members|guards|pilots|technicians|judges|reporters|journalists|workers|soldiers|onlookers|crowds?|groups?|together|each other|one another|alongside|beside (?:him|her|them)|with (?:his|her|their) (?:colleagues|partners?|team|crew))\b|\b\d+\b/i;

/** A member's sex as the group's words or clothes give it (LABEL-1). */
export type MemberSex = 'man' | 'woman';

const MAN_WORDS = /\b(?:men|man|male|males|boys?|gentlem[ae]n|husbands?|fathers?|sons?|brothers?|monks?|friars?|kings?|lords?|he|his|him|beards?|bearded|moustaches?|mustaches?|whiskers|jerkins?|doublets?|breeches|codpieces?)\b/i;
const WOMAN_WORDS = /\b(?:women|woman|female|females|girls?|ladies|lady|wives|wife|mothers?|daughters?|sisters?|nuns?|queens?|she|her|hers|skirts?|bodices?|kirtles?|bonnets?|gowns?|dress|dresses|petticoats?|wimples?)\b/i;

/**
 * Whom a group's words make its people: men, women, both (each named or dressed), or null where they leave it open.
 * Its name, description, costume and features are read: "townsfolk… a brown woollen jerkin, grey woollen hose" are men.
 */
export function groupSexOf(...texts: (string | null | undefined)[]): MemberSex | 'mixed' | null {
  const text = texts.filter(Boolean).join(' ');
  const man = MAN_WORDS.test(text);
  const woman = WOMAN_WORDS.test(text);
  return man && woman ? 'mixed' : man ? 'man' : woman ? 'woman' : null;
}

/** How coherent members differ: face, build, age and hair (facial hair for a man only), never the clothes. */
const MEMBER_LOOKS: Record<MemberSex, readonly { build: string; age: string; mark: string }[]> = {
  man: [
    { build: 'tall and thin with a long face', age: 'in his forties', mark: 'a short dark beard' },
    { build: 'short and round with rosy cheeks', age: 'in his twenties', mark: 'clean-shaven with thick eyebrows' },
    { build: 'medium height with broad shoulders', age: 'in his thirties', mark: 'a bushy brown moustache' },
    { build: 'stooped and elderly', age: 'in his sixties', mark: 'grey stubble and a lined face' },
  ],
  woman: [
    { build: 'tall and thin with a long face', age: 'in her thirties', mark: 'dark hair pinned up and freckles' },
    { build: 'short and round with rosy cheeks', age: 'in her twenties', mark: 'a long fair braid' },
    { build: 'medium height with a round face', age: 'in her forties', mark: 'red hair and a wide smile' },
    { build: 'stooped and elderly', age: 'in her sixties', mark: 'grey hair and a kind lined face' },
  ],
};
/** The shade of the group's clothes each member wears (the same garments). */
const MEMBER_SHADES = [null, 'a lighter shade', 'a darker shade', 'a more faded shade'] as const;

function coherentMembers(c: Pick<CastPlanCharacter, 'key' | 'name' | 'costume' | 'features' | 'role' | 'subjectKey' | 'basis'> & Partial<Pick<CastPlanCharacter, 'description'>>, n: number, period: boolean, from = true, plain = false): CastPlanCharacter[] {
  const one = singularOf(c.name);
  const hash = createHash('sha256').update(c.key).digest();
  const h = hash[0]! % 4;
  // Who they are, from the group's name, description and clothes (its features may be code's stand-in marks, a moustache).
  const sex = groupSexOf(c.name, c.description, c.costume);
  // Open or mixed: the members alternate, starting where the key's hash says, and each is said to be one or the other.
  const first: MemberSex = sex === 'man' || sex === 'woman' ? sex : hash[1]! % 2 ? 'woman' : 'man';
  const of = (i: number): MemberSex => (sex === 'man' || sex === 'woman' ? sex : i % 2 ? (first === 'man' ? 'woman' : 'man') : first);
  // The group's own words, as a member's: what it says of who they are, never another costume. A clause that names
  // the group as a group ("townsfolk of a later year…") or would put text into the sprite is left out: the cast
  // library refuses a character described as a crowd, and one with words on it (CastCharacterSpec, characterProblem).
  // Words made plain before (KI-978) hold no writing: a "plain blank badge" in them stays.
  const texty = (x: string) => !plain && SPRITE_TEXT.test(x);
  const fits = (x: string) => !!x && !groupWords('', x).length && !texty(x) && !SEVERAL.test(x);
  const group = (c.description ?? '').split(';').map((x) => x.trim()).filter(fits).join('; ');
  // Who they are, as ONE of them (PILOT-FIX-4): "one of the bomb technicians" drew three technicians; "a bomb
  // technician" draws one. A name with no plural person in it (a force, a court, a company) is where they are from.
  const of_ = from ? memberOf(c.name, one) : null;
  // The group's clothes and marks, as one person's: a clause that counts or names several people goes.
  const single = (x: string | null | undefined) => {
    const kept = (x ?? '').split(';').map((y) => y.split(',').filter((z) => !SEVERAL.test(z) && !texty(z)).join(',').trim()).filter(Boolean).join('; ');
    return kept || (x ?? '');
  };
  const facial = /\b(?:beards?|bearded|moustaches?|mustaches?|whiskers|stubble|sideburns)\b/i;
  return Array.from({ length: Math.max(1, Math.min(4, n)) }, (_, i) => {
    const who = of(i);
    const look = MEMBER_LOOKS[who][(h + i) % 4]!;
    const shade = MEMBER_SHADES[i % MEMBER_SHADES.length];
    const name = `${one[0]!.toUpperCase()}${one.slice(1)} ${i + 1}`;
    return {
      key: `${c.key}-${i + 1}`.slice(0, 60).replace(/-+$/, '') || `person-${i + 1}`,
      name,
      subjectKey: c.subjectKey,
      basis: c.basis === 'REAL_LABELLED' ? 'GENERIC' : c.basis,
      reuse: false,
      description: `one single ${one}, a ${who}${period ? ' of the period' : ''}, ${look.age}, ${look.build}${of_ ? `, ${of_}` : ''}${group ? `; ${group}` : ''}`.slice(0, 800),
      costume: single(c.costume),
      features: [look.mark, shade ? `the same clothes in ${shade}` : null, who === 'woman' ? 'no beard or moustache' : null, ...single(c.features).split(';').map((x) => x.trim()).filter((x) => x && !facial.test(x))].filter(Boolean).join('; ').slice(0, 300),
      role: c.role.slice(0, 200),
      genericFigure: null,
      group: c.key,
    };
  });
}

const SINGULAR: Record<string, string> = { men: 'man', women: 'woman', people: 'person', persons: 'person', craftsmen: 'craftsman', townsfolk: 'townsperson', villagers: 'villager', families: 'family member', everyone: 'person', police: 'police officer', staff: 'staff member', crew: 'crew member', crews: 'crew member' };

/**
 * A member's place in the group, said of one person (PILOT-FIX-4): the group's name with its plural person made
 * singular ("The bomb technicians" → "a bomb technician", "the listeners at the market" → "a listener at the
 * market"), else where they are from ("from the Swedish Air Force"); null where the name would put text or a crowd in.
 */
export function memberOf(name: string, one: string): string | null {
  const named = name.trim().replace(/^The\b/, 'the');
  if (!named || SPRITE_TEXT.test(named) || groupWords('', named).length) return null;
  const plural = Object.entries(SINGULAR).find(([, v]) => v === one)?.[0] ?? `${one}s`;
  const at = new RegExp(`\\b${plural.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').exec(named);
  // A capitalised word is a name (Roslagens Helikopterflyg), never a plural to make singular.
  if (one !== 'onlooker' && at && at[0][0] === at[0][0]!.toLowerCase()) {
    const phrase = `${named.slice(0, at.index)}${one}${named.slice(at.index + at[0].length)}`.replace(/^the\s+/i, '').trim();
    return `${/^[aeiou]/i.test(phrase) ? 'an' : 'a'} ${phrase}`;
  }
  return SEVERAL.test(named) ? null : `from ${named}`;
}

/** The singular person of a group's name ("The florists of the tavern colleges" → "florist"), or "onlooker". */
export function singularOf(name: string): string {
  const words = name.toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/\s+/).filter(Boolean);
  for (const w of words) {
    if (SINGULAR[w]) return SINGULAR[w]!;
    if (/^(group|groups|crowd|crowds|colleges?|guilds?|council|committee|assembly|gathering|members|couple|pair|trio|family|several|many|the|of|and|a|an)$/.test(w)) continue;
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  }
  return 'onlooker';
}

/** Whether a character request is a group (a name or description naming several people). */
export const isGroup = (c: { name: string; description: string }) => groupWords(c.name, c.description).length > 0;

/**
 * KI-978 (COSTUME-1): whether the name of a cast entry is a group's. Only its noun is judged: what stands after of,
 * from, at, in, with, who, a colon or a bracket says where the person belongs, and a number at the end which of them
 * they are. "The leader of the robbers", "Officer 2" and "a guard from the depot" are one person each; "three robbers",
 * "the robbers" and "the police" are groups. The rule is the cast library's own (namesSeveral), so nobody is planned
 * whom the painter refuses. Before this any group word anywhere, in the description too, made three strangers of "a
 * lanky college student", and they took the places of the story's own people.
 */
export const isGroupEntry = (name: string): boolean => namesSeveral(name);

/**
 * What a new cast entry is drawn as where the channel has staging rules (KI-978): a group is several single people,
 * everyone else is one. The storyboard decides first: a subject it cast as anyone but a real group is one person,
 * whatever they are called, and where the entry is worded as several it is drawn as ONE of them, never as a crowd in
 * one picture. A real person is themselves by definition: "the late mr hastings" is no plural. A real group is split
 * where the entry is the group itself ("The court" for the district court), not where the art director already gave one
 * of its people ("Judge"). `description` settles only a name that may be either ("Wardens": describesSeveral).
 */
export function castAs(
  name: string,
  subject?: Pick<ContinuitySpec, 'name' | 'castKind'> | null,
  description = '',
): 'one' | 'one of them' | 'group' {
  const kind = subject?.castKind ?? null;
  if (kind === 'REAL_PERSON') return 'one';
  if (kind && kind !== 'REAL_GROUP') return isGroupEntry(name) ? 'one of them' : 'one';
  const noun = (x: string) => castHead(x).at(-1);
  const itself = !!kind && !/\d\s*$/.test(name) && noun(name) === noun(subject!.name);
  return itself || isGroupEntry(name) || describesSeveral(name, description) ? 'group' : 'one';
}

/** A description without the words it opens with where they are several people's ("two men in grey; a tall one"). */
function ofOnePerson(description: string): string {
  let said = description;
  while (said && namesSeveral('', said)) said = said.replace(/^[^;,.]*[;,.]?\s*/, '');
  return said || 'an ordinary person';
}

/**
 * A new person of the plan as the people they are drawn as (castAs): themselves, one of the group they name, or that
 * group's `n` single members. A fictional character is one person by definition, as the guide is; one named as several
 * ("The brothers") is one of them, for the painter refuses that name. Their words are plain already (plainPerson), so
 * no member loses a cap for its blank badge.
 */
export function drawnAs(
  c: CastPlanCharacter,
  subject: Pick<ContinuitySpec, 'name' | 'castKind'> | null | undefined,
  period: boolean,
  coherent: boolean,
  n = 3,
): CastPlanCharacter[] {
  const said = castAs(c.name, subject, c.description);
  const as = c.basis === 'FICTION' && said === 'group' ? 'one of them' : said;
  if (as === 'group') return splitGroup(c, n, period, coherent, true, true);
  if (as === 'one') return [{ ...c, description: ofOnePerson(c.description) }];
  const one = splitGroup(c, 1, period, coherent, true, true)[0]!;
  return [{ ...one, key: c.key, basis: c.basis, genericFigure: c.genericFigure, group: null }];
}

/**
 * A group request split into N single people with visible variations (build,
 * a beard, a colour), the costume kept. Keys: `${key}-1`…. `period` false (a
 * channel whose figures wear their own time and place, ERA-1): no "of the period".
 * `coherent` (a channel whose anchors are style only, Say What?, LABEL-1): the
 * members stay inside the group's description and differ in face, build, age,
 * hair and the shade of their clothes, never the clothes; each is said to be a
 * man or a woman (the group's own words or clothes decide; where they leave it
 * open, the members alternate); facial hair is each member's own mark (a man's only), never the group's. `from` false
 * (a second member of a person of the plan, GROUP-1): the member is not said to be from the group's name (story 1's
 * "the 21 G4S staff in the building" would put a count and a company into the picture); the first's own words say who.
 * `plain` (KI-978): the group's words were made plain before, so none of its clothes goes for a word like "badge".
 */
export function splitGroup(c: Pick<CastPlanCharacter, 'key' | 'name' | 'costume' | 'features' | 'role' | 'subjectKey' | 'basis'> & Partial<Pick<CastPlanCharacter, 'description'>>, n = 3, period = true, coherent = false, from = true, plain = false): CastPlanCharacter[] {
  if (coherent) return coherentMembers(c, n, period, from, plain);
  const one = singularOf(c.name);
  const h = createHash('sha256').update(c.key).digest()[0]! % VARIATIONS.length;
  return Array.from({ length: Math.max(1, Math.min(4, n)) }, (_, i) => {
    const v = VARIATIONS[(h + i) % VARIATIONS.length]!;
    const name = `${one[0]!.toUpperCase()}${one.slice(1)} ${i + 1}`;
    return {
      key: `${c.key}-${i + 1}`.slice(0, 60).replace(/-+$/, '') || `person-${i + 1}`,
      name,
      subjectKey: c.subjectKey,
      basis: c.basis === 'REAL_LABELLED' ? 'GENERIC' : c.basis,
      reuse: false,
      description: `one single ${one}${period ? ' of the period' : ''}, ${v.build}`,
      costume: c.costume,
      features: `${v.mark}${c.features ? `; ${c.features}` : ''}`.slice(0, 300),
      role: c.role.slice(0, 200),
      genericFigure: null,
      group: c.key,
    };
  });
}
