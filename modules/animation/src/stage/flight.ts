import { RENDER_LIMITS, RenderStageParams, stageIssues, type AnimationCheck, type StageCameraKey, type StageProp, type StagePropKey } from '@docengine/core';
import { cameraAt, propAt } from '@docengine/render';
import type { SpriteAspect } from './motion.ts';
import { FRAME_ASPECT, flies, isInsertCard, isKept } from './rules.ts';

export { flies };

/**
 * Things that fly are staged in the sky (KI-802, SW-066).
 *
 * Every prop obeyed gravity: after story 1's second render drove a car across the sky and hung a helicopter over a
 * hangar, a prop rests on a surface, moves along the floor or is thrown in an arc, and a vehicle stands on the ground
 * (PILOT-FIX-4, PILOT-FIX-5a). That left no way to show the one thing story 1 is about. Its storyboard has the stolen
 * helicopter crossing the skyline, hanging over the depot, lifting off the roof and shrinking into an empty sky; the
 * choreographer, told that nothing travels through the air, staged none of it, and the shots came out as a place with
 * nobody and nothing in it (the owner, 2026-12-12: "a few empty scenes like this one ... it's looking really
 * strange").
 *
 * Flight is its own placement ("flies": the choreographer gives a path across the sky), with every part of it decided
 * by code:
 *
 * - WHAT flies: an aircraft, by what its name calls it (FLYING_KINDS, read as the large kinds are, scale.ts). A car
 *   or a box asked to fly stays on the ground as before.
 * - WHERE (flightsDecided): only in a set whose picture shows open sky, measured from the picture by the local depth
 *   model (skyOf, set-sky.ts; no call to pay for). Never in a room, and never where the set already has that aircraft
 *   painted in (places.ts): there it is left out. In a set that shows no sky, or whose sky was not measured, it
 *   stands on the ground where its path touches the ground, and is left out where it never does (the place without
 *   it is a picture; an aircraft hung over a ceiling is not). On an insert card it is shown still.
 * - HOW (flyProps): inside the picture's sky, above everything standing in the set and never lower than the middle of
 *   the picture, smaller than on the ground (it is further off; one size for a place) but never too small to read
 *   (KI-872: where the sky is a strip over the roofs, it flies lower, in front of them), level, behind the people,
 *   nose first on every leg of its path: mirrored where its drawing faces the other way than it goes, turned round
 *   where it goes back (a helicopter's front is read from its shape, tailFront; any other's is asked of the cast
 *   review, which sees every drawing anyway).
 *   A key on the ground is a take-off or a landing: there it stands on the floor line at its full size, and it shrinks
 *   as it climbs. Nothing comes to rest over what the narrator keeps clear, nothing comes on out of thin air, and an
 *   aeroplane never hangs still in the air: it flies through. A shot with nobody on its stage is its flight's: the
 *   flight fills it.
 * - FROM SHOT TO SHOT: where a thing is in its place is the truth every shot of the place shares. At a cut within one
 *   place it carries on exactly from where the shot before left it, at the size it was drawn, facing the way it faced
 *   (where it must turn round to set off, it turns a beat after the cut, not in the cut's own frame),
 *   its rise and fall unbroken (what hung in the air does not take off again; what stood on the ground lifts off from
 *   where it stood; what the next shot stages on the ground comes down to it, landingsOf), and one left hanging in
 *   the air is still there in the next shot that staged none (prop-cuts.ts).
 * - SEEN: the camera of a shot that stages something in the air shows the whole place (wideForFlight; set-scale.ts
 *   moves it no closer), pulling back to it where the shot opens on the framing of the shot before (pulledBack), and
 *   no later pass may cut off what flies (flightsWholeAt: the joins at cuts, the frame's edges, the narrator's
 *   presenter beats, the lines of the set; no cut-in while it is in the air, motion.ts). It is never moved or resized
 *   for a camera. A last guard puts a camera that still cuts a flight off back on the whole place (flightsKept), and
 *   what is cut off even so is counted. What hangs on from the shot before is framed as its shot frames its own
 *   staging: a close shot of the people under it may show little of it.
 *
 * The renderer moves it at an even speed with a gentle rise and fall (packages/render's flightAt). What was decided
 * is on each scene's row and counted in the render's 'flight' check (information): in the air, stood on the ground
 * instead, left out, flown as drawn for want of a known front, and cut off by the frame.
 *
 * Not yet: anything that flies but an aircraft (a rocket, a drone, a bird); a flight over a set that has the aircraft
 * painted in (KI-803); a standing aircraft as a thing the people are spaced around.
 */

/**
 * The large kinds that fly (scale.ts's kinds), each with whether it can hang still in the air, how much it rises and
 * falls there (a share of its drawn height) and whether it has a front it goes first with (a balloon has none). Each
 * is a vehicle too (places.ts): never in a room, never a second of a kind the set has painted in.
 */
export const FLYING_KINDS: ReadonlyMap<string, { hovers: boolean; bob: number; faces: boolean }> = new Map([
  ['helicopter', { hovers: true, bob: 0.03, faces: true }],
  ['aeroplane', { hovers: false, bob: 0.01, faces: true }],
  ['airship', { hovers: true, bob: 0.012, faces: true }],
  ['hot-air balloon', { hovers: true, bob: 0.015, faces: false }],
]);

export const FLIGHT = {
  /** The sky the choreographer stages a flight in (the y of its centre, 0..1 of the frame): laid onto the picture's own sky. */
  staged: { top: 0.05, bottom: 0.3 },
  /** A key with its centre at or below this is on the ground: a take-off or a landing. */
  groundFrom: 0.5,
  /** Kept clear above a thing in the air (under the frame's top) and under it (over the skyline). */
  margin: { top: 0.02, bottom: 0.01 },
  /** Its size in the air against its size standing on the ground: it is further off. */
  far: 0.6,
  /** The most of the sky's height it fills. */
  fill: 0.8,
  /**
   * The least it is drawn in the air (a share of the frame's height), where it is that tall on the ground: smaller, it
   * reads as a toy on a phone (KI-872: story 1's fifth render flew its helicopter 0.11 of the frame tall in the strip of
   * sky over the depot and the police hangar, smaller than the helicopters parked in the hangar below it; the owner:
   * "a scene with a very small helicopter"). A quarter of the picture: what fills a sky reaching a third of the way down.
   */
  seen: 0.24,
  /** The lowest the sky a thing is flown in reaches (0..1 of the frame): the people stand below, however far down the picture's sky goes. */
  lowest: 0.5,
  /** The most of the picture's width a thing in the air is drawn across. */
  across: 0.5,
  /** The shape (width over height) an aircraft of unknown shape is taken to have where it must be wholly out of the picture, or no wider than `across`. */
  shape: 2,
  /** A leg of a flight that travels further than this across (a share of the frame's width) is flown nose first. */
  heading: 0.02,
  /** A spot a drawing came to rest at is taken where a copy of it stands within this of it across (prop-cuts.ts's SAME_SPOT). */
  taken: 0.05,
  /** How long an aeroplane staged at one spot in the air takes to cross the picture, at least (where its shot is that long). */
  crossMs: 2500,
  /** How often a flight is read against what the camera shows. */
  stepMs: 100,
  /** How far past the edge of what the camera shows a thing in the air may reach and still be whole (its keys are rounded). */
  slack: 0.002,
  /** How far past its own half width beyond an edge a thing is out of the picture. */
  out: 0.03,
  /** How long the camera takes to pull back to the whole place where a flight shot opens on the framing of the shot before. */
  pullMs: 1200,
  /** An opening framing the camera leaves within this long is a reveal: what flies need not be whole in it. */
  revealMs: 1500,
  /** How long a thing standing on the ground at a cut takes to be in the air, where its shot staged it there from its start (and one in the air to come down, where its shot staged it standing). */
  climbMs: 1500,
  /** How long a thing carried over a cut holds as it was before it turns round, where it must turn to set off at once: as a person standing there at the cut does (places.ts's TURN_FROM). */
  turnMs: 300,
} as const;

const L = RENDER_LIMITS.stage;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const nameOf = (sprite: string) => sprite.split('/').pop()!.replace(/\.png$/, '');

// ── The sky of a set ─────────────────────────────────────────────────────────────────────────────────────────────

/** The open sky of a set's picture: how far down from its top it is open across most of the picture, and the share of its top edge that is sky. */
export interface SetSky {
  /** 0..1 of the picture's height: above this line most of the picture's width is sky. */
  bottom: number;
  /** The share of the picture's top edge that is sky. */
  open: number;
}

export const SKY = {
  /** How near (the depth map's 0–255, near = bright) a pixel may read and still be sky: the far plane. */
  far: 3,
  /** The columns the picture is read in. */
  columns: 240,
  /** A column is sky from the top at least this far down (a share of the height). */
  least: 0.02,
  /**
   * The sky's bottom is the line this share of the columns do not reach: a mast or a tree top standing into it is
   * flown in front of. A picture with more of its width than this closed at the top (a forest's canopy, a wall with a
   * window) has its sky's bottom at its top edge: it shows no open sky.
   */
  across: 0.35,
  /** A sky shallower than this (a share of the height) is a strip over the roofs: nothing is flown in it. */
  minBottom: 0.12,
} as const;

/**
 * The open sky of a picture, from its depth map (one value a pixel, near = bright, as packages/providers' estimateDepth
 * returns it at the picture's size). The model reads sky as the far plane, to the pixel, and nothing else: a room's
 * ceiling comes nearer than its far wall, a map and a drawing on white paper have no far plane at their top. So the sky
 * is, column by column, the unbroken run of far pixels from the picture's top edge. Null where that run is too shallow
 * across the picture (`across`, `minBottom`): story 1's roofs read 0.33 deep, its depot yard 0.18, its forest edge
 * (sky through the branches of a third of its width) and every one of its rooms none.
 */
export function skyOf(depth: Uint8Array, width: number, height: number): SetSky | null {
  if (width <= 0 || height <= 0 || depth.length < width * height) return null;
  const W = Math.min(width, SKY.columns);
  const H = Math.max(1, Math.round((height * W) / width));
  const runs: number[] = [];
  for (let c = 0; c < W; c++) {
    const x = Math.min(width - 1, Math.floor(((c + 0.5) * width) / W));
    let r = 0;
    while (r < H && depth[Math.min(height - 1, Math.floor(((r + 0.5) * height) / H)) * width + x]! <= SKY.far) r++;
    runs.push(r / H);
  }
  const open = runs.filter((r) => r >= SKY.least).length / W;
  const bottom = [...runs].sort((a, b) => a - b)[Math.floor(SKY.across * (W - 1))]!;
  return bottom >= SKY.minBottom ? { bottom: round3(bottom), open: round3(open) } : null;
}

// ── What a render knows of flight ────────────────────────────────────────────────────────────────────────────────

export interface Flight {
  /** The kind of a prop that can fly (its sprite → FLYING_KINDS' key); anything else: not an aircraft. */
  kind: (sprite: string) => string | null | undefined;
  /** The open sky of a set's picture (its background path): null, it shows none; undefined, it was not read. */
  sky: (background: string) => SetSky | null | undefined;
  /** Which way a drawing's front points ('none': it has no front, a balloon), where the cast review said. */
  front?: ((sprite: string) => 'left' | 'right' | 'none' | undefined) | undefined;
}

/** How an aircraft flies, or null for anything else. */
const flyerOf = (prop: Pick<StageProp, 'sprite'>, flight: Flight) => FLYING_KINDS.get(flight.kind(prop.sprite) ?? '') ?? null;

/** Which way an aircraft's drawing faces: 'none' for a kind with no front, undefined where nobody has said. */
const frontOf = (prop: Pick<StageProp, 'sprite'>, flight: Flight) => (flyerOf(prop, flight)?.faces === false ? 'none' : flight.front?.(prop.sprite));

export const TAIL = {
  /** A pixel at least this opaque (0–255) is drawn. */
  drawn: 128,
  /** The cabin: the heaviest unbroken run of columns that are each at least this full against the fullest. */
  cabin: 0.5,
  /** The tail's side holds at least this share of the drawing, */
  least: 0.04,
  /** and reaches this many times as far and heavy from the cabin as the other side (their moments about the cabin's ends). */
  over: 3,
} as const;

/**
 * Which way a helicopter's drawing faces, from its shape (its picture's alpha, one value a pixel): its cabin is its
 * bulk, and behind the cabin runs a long tail (the boom, the fin, the tail rotor), where ahead of it there is only
 * the nose's taper and at most the tip of a rotor blade. So the front is the side of the cabin with far less drawn far
 * beyond it. Undefined where neither side is the tail by far (drawn head on or from above, or two rotors in tandem):
 * nothing is said of it. Only a helicopter has this shape; any other aircraft's front is asked of the cast review.
 * Story 1's JetRanger, drawn three-quarters on with its nose to the left, reads 'left' eleven times over.
 */
export function tailFront(alpha: Uint8Array, width: number, height: number): 'left' | 'right' | undefined {
  if (width <= 0 || height <= 0 || alpha.length < width * height) return undefined;
  const fill = new Array<number>(width).fill(0);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (alpha[y * width + x]! >= TAIL.drawn) fill[x]!++;
  const most = Math.max(...fill);
  if (!most) return undefined;
  // The cabin is the heaviest run of full columns: a tall fin's columns are as full, and few.
  let c0 = 0;
  let c1 = -1;
  let heaviest = 0;
  for (let x = 0; x < width; x++) {
    if (fill[x]! < most * TAIL.cabin) continue;
    const from = x;
    let mass = 0;
    while (x < width && fill[x]! >= most * TAIL.cabin) mass += fill[x++]!;
    if (mass > heaviest) [heaviest, c0, c1] = [mass, from, x - 1];
  }
  let total = 0;
  const side = { left: { mass: 0, moment: 0 }, right: { mass: 0, moment: 0 } };
  fill.forEach((f, x) => {
    total += f;
    const s = x < c0 ? side.left : x > c1 ? side.right : null;
    if (!s) return;
    s.mass += f;
    s.moment += f * (x < c0 ? c0 - x : x - c1);
  });
  const tail = side.right.moment >= side.left.moment ? 'right' : 'left';
  const nose = tail === 'right' ? 'left' : 'right';
  if (side[tail].mass < total * TAIL.least || side[tail].moment < side[nose].moment * TAIL.over) return undefined;
  return nose;
}

/** A prop's half width as drawn at a height (a picture of unknown shape: `shape` wide for each unit of height). */
const halfWidth = (prop: Pick<StageProp, 'sprite'>, height: number, aspect?: SpriteAspect, shape = 0.8) => (height * (aspect?.(prop.sprite) ?? shape)) / FRAME_ASPECT / 2;

/**
 * The sky a thing is flown in: from under the frame's top to over the skyline, and never lower than `lowest` (where a
 * picture is sky most of the way down, its people still stand in its lower half). Where the picture's sky is a strip
 * over the roofs too shallow to hold it at `seen` (KI-872: story 1's depot and hangar, sky in their top sixth), it
 * reaches down as far as that needs, in front of what stands under the sky: a nearer aircraft, not a smaller one.
 */
const bandOf = (sky: SetSky) => ({ top: FLIGHT.margin.top, bottom: Math.min(Math.max(sky.bottom - FLIGHT.margin.bottom, FLIGHT.margin.top + FLIGHT.seen / FLIGHT.fill), FLIGHT.lowest) });

/**
 * How tall a thing is drawn in the air in a band: further off than on the ground (`far`), and never smaller than reads
 * (`seen`, where it is that tall on the ground; bandOf gives the band the room), always inside the band (`fill`) and no
 * wider than `across` of the picture. One size for a place: the same thing over the same set is the same size in
 * every shot.
 */
function airHeight(prop: Pick<StageProp, 'sprite' | 'height'>, band: { top: number; bottom: number }, aspect?: SpriteAspect): number {
  const most = Math.min((band.bottom - band.top) * FLIGHT.fill, (FLIGHT.across * FRAME_ASPECT) / (aspect?.(prop.sprite) ?? FLIGHT.shape));
  return round3(Math.max(Math.min(prop.height * FLIGHT.far, most), Math.min(prop.height, FLIGHT.seen, most)));
}

/** A key staged on the ground: a take-off or a landing. */
export const staysDown = (k: { y: number }) => k.y >= FLIGHT.groundFrom;

/** A prop back under gravity: it rests, or moves along the ground, as any other prop of its kind (the settling decides where). */
function grounded(prop: StageProp, keys: readonly StagePropKey[] = prop.keys): StageProp {
  const { flight: _flight, flip: _flip, turns: _turns, ...rest } = prop;
  return { ...rest, keys: keys.map(({ scale: _scale, ...k }) => k), placement: keys.length > 1 ? 'moves' : 'rests' };
}

/** Whether a placed flight is off the ground at a height (its centre's y): in the air, not standing where it takes off or lands. */
export const aloftAt = (prop: Pick<StageProp, 'placement' | 'flight'>, y: number): boolean => flies(prop) && !!prop.flight && (prop.flight.groundY === undefined || prop.flight.groundY - y > ALOFT);
const ALOFT = 0.005;

/** What became of the flights a scene was staged with. */
export interface FlightTally {
  /** Aircraft in the air in the scene. */
  flying: number;
  /** Asked to fly where they cannot: standing on the ground instead. */
  grounded: number;
  /** Asked to fly where they cannot, with no ground under their path: left out. */
  left: number;
  /** In the air as drawn: which way their drawing faces is not known. */
  unfaced: number;
  /** In the air and cut off by the frame: the camera does not show the whole of them. */
  cut: number;
}

export const NO_FLIGHTS: FlightTally = { flying: 0, grounded: 0, left: 0, unfaced: 0, cut: 0 };

/**
 * Which of a scene's flights can be flown (see the file's comment), before anything else is settled. A prop asked to
 * fly that is no aircraft, or in a render that stages no flight (`flight` absent: another look), is under gravity
 * again, and so is an aircraft that never leaves the ground in the shot (it stands, or moves along the ground, as it
 * was staged). An aircraft in a room, or one its set has painted in (`o.painted`: the kinds its picture has, or
 * whether it has that drawing's own thing: places.ts's vehicleInPicture), is left out; one in
 * a set with no open sky (or whose sky was not read) stands where its path touches the ground, and is left out where it
 * never does. The rest stay in the air for flyProps to place. Every change is noted.
 */
export function flightsDecided(
  p: RenderStageParams,
  flight: Flight | null | undefined,
  o: { room?: boolean | undefined; painted?: ReadonlySet<string> | ((sprite: string, kind: string) => boolean) | undefined } = {},
): { params: RenderStageParams; notes: string[]; grounded: number; left: number } {
  if (!p.props.some(flies)) return { params: p, notes: [], grounded: 0, left: 0 };
  const notes: string[] = [];
  let down = 0;
  let left = 0;
  const card = isInsertCard(p);
  const sky = flight && p.set.background ? flight.sky(p.set.background) : null;
  const props = p.props.flatMap((prop): StageProp[] => {
    if (!flies(prop)) return [prop];
    const who = `prop ${prop.id} (${nameOf(prop.sprite)})`;
    const kind = flight?.kind(prop.sprite) ?? null;
    if (!flight || !kind || !FLYING_KINDS.has(kind)) {
      notes.push(`${who} ${flight ? 'is no aircraft' : 'cannot be flown in this render'}: it stays on the ground (KI-802)`);
      return [grounded(prop)];
    }
    // An insert card shows its object still, where the card has it.
    if (card) return [grounded(prop, [{ ...(prop.keys.find((k) => k.x > 0 && k.x < 1 && k.y > 0 && k.y < 1) ?? prop.keys[0]!), atMs: prop.keys[0]!.atMs }])];
    const paintedIn = typeof o.painted === 'function' ? o.painted(prop.sprite, kind) : !!o.painted?.has(kind);
    const never = o.room ? `no ${kind} flies inside a room` : paintedIn ? `the set already has its ${kind} painted in` : null;
    if (never) {
      left++;
      notes.push(`${who} left out: ${never} (KI-802)`);
      return [];
    }
    if (prop.keys.every(staysDown)) {
      notes.push(`${who} never leaves the ground in this shot: it ${prop.keys.length > 1 ? 'moves along' : 'stands on'} it (KI-802)`);
      return [grounded(prop)];
    }
    const why = sky === undefined ? "its set's sky was not read" : sky === null ? 'its set shows no open sky' : null;
    if (!why) return [prop];
    const touch = [...prop.keys].reverse().find((k) => staysDown(k) && k.x > 0 && k.x < 1);
    if (touch) {
      down++;
      notes.push(`${who} cannot fly here (${why}): it stands on the ground where its path touches it (KI-802)`);
      return [grounded(prop, [{ atMs: prop.keys[0]!.atMs, x: touch.x, y: touch.y }])];
    }
    left++;
    notes.push(`${who} cannot fly here (${why}): left out (KI-802)`);
    return [];
  });
  return { params: { ...p, props }, notes, grounded: down, left };
}

/**
 * What the shot before left in the air and this shot stages on the ground comes down to it: at a straight cut within a
 * place nothing hangs in the air in one frame and stands on the ground in the next. Each such prop (an aircraft staged
 * under gravity whose drawing `aloftBefore` says hung in the air, under a set with open sky) is staged as a landing,
 * for flyProps to bring down from where it was.
 */
export function landingsOf(p: RenderStageParams, flight: Flight, aloftBefore: (sprite: string) => boolean): { params: RenderStageParams; notes: string[] } {
  if (isInsertCard(p) || !p.set.background || !flight.sky(p.set.background)) return { params: p, notes: [] };
  const notes: string[] = [];
  const props = p.props.map((prop): StageProp => {
    if (flies(prop) || prop.attachTo !== undefined || prop.piece || !flyerOf(prop, flight) || !aloftBefore(prop.sprite)) return prop;
    notes.push(`prop ${prop.id} (${nameOf(prop.sprite)}) comes down to where it is staged: the shot before left it in the air (KI-802)`);
    return { ...prop, placement: 'flies', arc: 0, landing: 'none', keys: prop.keys.map((k) => ({ atMs: k.atMs, x: k.x, y: 1 })) };
  });
  return notes.length ? { params: { ...p, props }, notes } : { params: p, notes };
}

/** The whole place: the camera of a shot with something in the air. */
const WIDE = { zoom: 1, x: 0, y: 0 } as const;
const isWide = (c: { zoom: number; x: number; y: number }) => Math.abs(c.zoom - 1) < 1e-6 && Math.abs(c.x) < 1e-6 && Math.abs(c.y) < 1e-6;

/**
 * Whether a shot stages a flight of its own: something in the air that is not carried on from the shot before
 * (prop-cuts.ts's objects kept: those hang where they were, and their shot frames what it stages).
 */
export const stagesFlight = (p: Pick<RenderStageParams, 'props'>): boolean => p.props.some((x) => flies(x) && !isKept(x));

/**
 * A flight shot is a wide shot: where a shot stages something in the air, the camera shows the whole place, its sky
 * with it (the staging's zooms and the set's own scale would frame the people and cut the sky off). As it was where
 * nothing flies.
 */
export function wideForFlight(p: RenderStageParams): { params: RenderStageParams; notes: string[] } {
  const first = p.camera.keys[0];
  if (!first || !stagesFlight(p) || p.camera.keys.every(isWide)) return { params: p, notes: [] };
  return { params: { ...p, camera: { ...p.camera, keys: [{ ...first, ...WIDE }] } }, notes: ['the camera shows the whole place: something flies in this shot (KI-802)'] };
}

/** A camera that opens on `first` and pulls back from it to the whole place. */
const pullingBack = (first: StageCameraKey, sceneMs: number, later: readonly StageCameraKey[] = []): StageCameraKey[] | null => {
  const atMs = Math.min(sceneMs, first.atMs + FLIGHT.pullMs);
  return atMs > first.atMs ? [first, { ...first, ...WIDE, atMs, ease: 'smooth' }, ...later.filter((k) => k.atMs > atMs)] : null;
};

/**
 * A flight shot that opens on another framing (the shot before's, carried on at a cut within one place, framing.ts)
 * pulls back from it to the whole place, so that what flies is seen. As it was where nothing flies or it opens wide.
 */
export function pulledBack(p: RenderStageParams, sceneMs: number): { params: RenderStageParams; notes: string[] } {
  const first = p.camera.keys[0];
  const keys = first && stagesFlight(p) && !isWide(first) ? pullingBack(first, sceneMs, p.camera.keys.slice(1)) : null;
  if (!keys) return { params: p, notes: [] };
  return { params: { ...p, camera: { ...p.camera, keys } }, notes: ['the camera pulls back to the whole place: something flies in this shot (KI-802)'] };
}

/** Where the shot before, cut straight from within the place, left a drawing (prop-cuts.ts's objects left). */
export interface FlightWas {
  x: number;
  y: number;
  /** In the air there, not standing on the ground. */
  aloft: boolean;
  /** The height it was staged at (its size standing on the ground), and how much of that it was drawn at there. */
  height: number;
  scale: number;
  /** Mirrored there. */
  flip: boolean;
  /** How far into its rise and fall it was (ms), and the ground line it rose from where its shot had one. */
  phase: number;
  ground?: number | undefined;
}

/**
 * A scene's flights placed (see the file's comment). `floorY`: the floor line its aircraft take off from and land on;
 * `rested`: where a drawing last came to rest in this place, copy by copy (a take-off starts there, and a thing flying
 * in lands there; each spot is one flyer's, and none is where a copy of the drawing stands in this shot: a second
 * helicopter does not come down on the first, nor two on one pad); `wasAt`: where the shot before,
 * cut straight from within this place, left a drawing (the one of them nearest across to where this path starts, `x`:
 * the flight carries on from there, at the size it was drawn and the way it faced); `clear`: what the narrator keeps clear (his corner, or the room for his presenter beat): nothing
 * comes to rest over it. A prop already placed (it carries `flight`) is left as it is.
 */
export function flyProps(
  p: RenderStageParams,
  flight: Flight,
  o: {
    floorY: number;
    sceneMs: number;
    aspect?: SpriteAspect | undefined;
    rested?: ((sprite: string) => number | readonly number[] | undefined) | undefined;
    wasAt?: ((sprite: string, x: number) => FlightWas | undefined) | undefined;
    clear?: { x1: number; y0: number } | null | undefined;
  },
): { params: RenderStageParams; notes: string[]; left: number } {
  if (!p.props.some((x) => flies(x) && !x.flight)) return { params: p, notes: [], left: 0 };
  const sky = p.set.background ? flight.sky(p.set.background) : null;
  const notes: string[] = [];
  let left = 0;
  // Where each drawing last came to rest here and no copy of it stands now, handed out one flyer each (KI-803).
  const spots = new Map<string, number[]>();
  const restedFor = (sprite: string): number | undefined => {
    if (!spots.has(sprite)) {
      const r = o.rested?.(sprite);
      const stands = p.props.filter((x) => x.sprite === sprite && !flies(x) && x.attachTo === undefined && !x.piece).map((x) => x.keys[0]!.x);
      spots.set(sprite, (r === undefined ? [] : typeof r === 'number' ? [r] : [...r]).filter((x) => !stands.some((at) => Math.abs(at - x) <= FLIGHT.taken)));
    }
    return spots.get(sprite)!.shift();
  };
  const alone = p.actors.length === 0;
  const props = p.props.flatMap((prop): StageProp[] => {
    if (!flies(prop) || prop.flight) return [prop];
    const who = `prop ${prop.id} (${nameOf(prop.sprite)})`;
    const kind = flyerOf(prop, flight);
    if (!kind || !sky) {
      left++;
      notes.push(`${who} left out: ${kind ? 'its set shows no open sky' : 'it is no aircraft'} (KI-802)`);
      return [];
    }
    const was = o.wasAt?.(prop.sprite, prop.keys[0]!.x);
    // At a cut within the place it is the size the shot before drew it at: on the ground, and so in the air. One in
    // the air at the cut that comes down in this shot stands on this shot's floor at the floor's size: it grows or
    // shrinks to it from the size it was drawn at as it comes down (KI-803: it took off from the yard below a roof,
    // and landed on the roof at the yard's size).
    const landsHere = !!was?.aloft && prop.keys.some((k) => staysDown(k));
    const height = landsHere ? prop.height : (was?.height ?? prop.height);
    const sized = { sprite: prop.sprite, height };
    const band = bandOf(sky);
    const air = airHeight(sized, band, o.aspect);
    const scale = round3(air / height);
    const groundY = round3(was && !was.aloft ? was.y : o.floorY - height / 2);
    const isDown = (k: { y: number }) => groundY - k.y <= ALOFT;
    // Its centre's range in the sky: its rise and fall stays inside the band with it.
    const reach = air * (0.5 + kind.bob);
    const top = band.top + reach;
    const bottom = Math.max(top, band.bottom - reach);
    // Beyond an edge it is wholly out of the picture; inside it, in the air or standing, wholly in it.
    const wide = halfWidth(sized, air, o.aspect);
    const out = halfWidth(sized, air, o.aspect, FLIGHT.shape) + FLIGHT.out;
    const stood = halfWidth(sized, height, o.aspect);
    const within = (x: number, half: number) => (half < 0.5 ? clamp(x, half, 1 - half) : 0.5);
    // Where its underside reaches down into what the narrator keeps clear, it is right of it (where the picture has the room).
    const clearOf = (x: number, half: number, under: number) => (o.clear && under > o.clear.y0 && 1 - o.clear.x1 >= 2 * half ? Math.max(x, o.clear.x1 + half) : x);
    const inAir = (k: StagePropKey): StagePropKey => {
      const t = clamp((k.y - FLIGHT.staged.top) / (FLIGHT.staged.bottom - FLIGHT.staged.top), 0, 1);
      const y = top + (bottom - top) * t;
      const x = k.x <= 0 ? Math.min(k.x, -out) : k.x >= 1 ? Math.max(k.x, 1 + out) : clearOf(within(k.x, wide), wide, y + reach);
      return { atMs: k.atMs, x: round3(clamp(x, -L.offFrame, 1 + L.offFrame)), y: round3(y), scale };
    };
    const onFloor = (k: StagePropKey, x = k.x): StagePropKey => ({ atMs: k.atMs, x: round3(clearOf(within(x, stood), stood, 1)), y: groundY });
    // The path as staged, carried on from where the shot before left the drawing at a cut within the place.
    let src = [...prop.keys];
    let carried = '';
    const up = src.findIndex((k) => !staysDown(k));
    if (was?.aloft) {
      carried = ', carrying on from where the shot before left it in the air';
      if (up > 0) src = [{ ...src[up]!, atMs: src[0]!.atMs }, ...src.slice(up + 1)];
      else if (up === -1) {
        // Staged on the ground only: it comes down to where it is staged.
        const first = src[0]!;
        const t = Math.min(first.atMs + FLIGHT.climbMs, (src[1]?.atMs ?? o.sceneMs + 1) - 1, o.sceneMs);
        if (t > first.atMs && src.length < L.maxKeys) {
          src = [{ atMs: first.atMs, x: first.x, y: FLIGHT.staged.bottom }, { ...first, atMs: t }, ...src.slice(1)];
          carried = ', coming down from where the shot before left it in the air';
        }
      }
    } else if (was && up === 0) {
      const first = src[0]!;
      const t = Math.min(first.atMs + FLIGHT.climbMs, (src[1]?.atMs ?? o.sceneMs + 1) - 1, o.sceneMs);
      if ((first.x <= 0 || first.x >= 1) && src.length > 1) {
        // Staged coming in from beyond an edge: it is here already, so it lifts off and flies on from where it stands.
        // Where its path comes straight down to the ground further along, it hops there: up from where it stands and
        // over, rather than sliding along the ground (KI-803: the place's own helicopter, parked on the roof, was
        // staged flying in to land below).
        // Where that is about where it stands already, it stays there: it has landed (no hop of a few steps).
        const next = src[1]!;
        const there = staysDown(next) && Math.abs(next.x - was.x) <= FLIGHT.taken;
        const hop = !there && staysDown(next) && Math.abs(next.x - was.x) > FLIGHT.heading && next.atMs - first.atMs > 2 && src.length < L.maxKeys ? [{ ...first, atMs: Math.round((first.atMs + next.atMs) / 2), x: (was.x + next.x) / 2 }] : [];
        src = there ? [{ ...first, x: was.x, y: 1 }, ...src.slice(1).map((k) => (staysDown(k) && Math.abs(k.x - next.x) <= FLIGHT.heading ? { ...k, x: was.x } : k))] : [{ ...first, y: 1 }, ...hop, ...src.slice(1)];
        carried = there ? ', standing where the shot before left it, about where this shot lands it' : hop.length ? ', hopping over from where the shot before left it standing' : ', lifting off from where the shot before left it standing';
      } else if (t > first.atMs && src.length < L.maxKeys) {
        src = [{ ...first, y: 1 }, { ...first, atMs: t }, ...src.slice(1)];
        carried = ', lifting off from where the shot before left it standing';
      }
    }
    // The keys that hold it on the ground where its first key has it (a beat on the pad before the lift-off): it is
    // held where it actually stands, not slid along the ground to where its shot staged it (KI-803).
    const start = src[0]!;
    const sets = staysDown(start) ? src.findIndex((k, i) => i > 0 && !(staysDown(k) && Math.abs(k.x - start.x) <= FLIGHT.heading)) : 1;
    const holds = sets === -1 ? src.length : sets;
    // An arrival (its path starts in the air) comes down where the drawing last came to rest in this place, and stays
    // there: a thing set down keeps its spot in a place (surfaces.ts's keepInPlace), and so does one that lands.
    const down = staysDown(start) ? -1 : src.findIndex((k) => staysDown(k));
    const pad = down > 0 ? restedFor(prop.sprite) : undefined;
    const onPad = (k: StagePropKey, i: number) => pad !== undefined && i >= down && Math.abs(k.x - src[down]!.x) <= FLIGHT.heading;
    const laid = (k: StagePropKey, i: number): StagePropKey => {
      // Where the shot before left it, exactly: in the air, or standing.
      if (i === 0 && was?.aloft) {
        const atCut = round3((was.scale * was.height) / height);
        return { atMs: k.atMs, x: was.x, y: was.y, ...(atCut !== 1 ? { scale: atCut } : {}) };
      }
      if (i === 0 && was && staysDown(k)) return { atMs: k.atMs, x: was.x, y: groundY };
      if (!staysDown(k)) return inAir(k);
      // A take-off starts where the drawing last came to rest in this place.
      return onFloor(k, i === 0 ? (restedFor(prop.sprite) ?? k.x) : onPad(k, i) ? pad! : k.x);
    };
    const first = laid(start, 0);
    let keys = src.map((k, i): StagePropKey => (i === 0 ? first : i < holds ? { ...first, atMs: k.atMs } : laid(k, i)));
    const front = frontOf(prop, flight);
    const faced = front === 'left' || front === 'right';
    // An aeroplane never hangs still in the air: where its path starts or ends in the air inside the picture, it comes
    // in from beyond the edge behind it and flies on out past the one ahead.
    if (!kind.hovers) {
      const first = keys[0]!;
      const last = keys[keys.length - 1]!;
      const dx = last.x - first.x;
      const drawn = front === 'left' ? 'left' : 'right';
      const facing = was?.flip ? (drawn === 'left' ? 'right' : 'left') : drawn;
      const heading = dx > FLIGHT.heading ? 'right' : dx < -FLIGHT.heading ? 'left' : facing;
      const edge = (x: number) => round3(clamp(x, -L.offFrame, 1 + L.offFrame));
      const behind = edge(heading === 'right' ? -out : 1 + out);
      const ahead = edge(heading === 'right' ? 1 + out : -out);
      const seen = (k: StagePropKey) => k.x > -out && k.x < 1 + out;
      const here = !!was?.aloft;
      if (keys.length === 1 && !isDown(first)) {
        // Staged at one spot in the air: it crosses the picture, taking `crossMs` at least where the shot is that long.
        const from = here ? first.atMs : Math.min(first.atMs, Math.max(0, o.sceneMs - FLIGHT.crossMs));
        if (from < o.sceneMs) keys = [here ? first : { ...first, atMs: from, x: behind }, { atMs: o.sceneMs, x: ahead, y: first.y, scale }];
      } else {
        if (!here && !isDown(first) && seen(first)) keys[0] = { ...first, x: behind };
        if (keys.length > 1 && !isDown(last) && seen(last)) keys[keys.length - 1] = { ...last, x: ahead };
      }
    }
    // A shot with nobody on its stage is its flight's: a path from beyond an edge sets off with the shot, and one that
    // ends beyond an edge ends with it, so the place is not left empty before it comes or after it has gone.
    if (alone && keys.length > 1) {
      const beyond = (k: StagePropKey) => k.x <= 0 || k.x >= 1;
      const t0 = keys[0]!.atMs;
      const t1 = keys[keys.length - 1]!.atMs;
      const a = beyond(keys[0]!) ? 0 : t0;
      const b = beyond(keys[keys.length - 1]!) ? o.sceneMs : t1;
      if ((a !== t0 || b !== t1) && t1 > t0 && b > a) {
        const mapped = keys.map((k) => ({ ...k, atMs: Math.round(a + ((k.atMs - t0) * (b - a)) / (t1 - t0)) }));
        if (mapped.every((k, i) => i === 0 || k.atMs > mapped[i - 1]!.atMs)) keys = mapped;
      }
    }
    // Nothing comes on out of thin air: what is inside the picture at its first key is there from the first frame.
    const opening = keys[0]!;
    if (opening.atMs > 0 && opening.x > 0 && opening.x < 1) keys = keys.length > 1 && keys.length < L.maxKeys ? [{ ...opening, atMs: 0 }, ...keys] : [{ ...opening, atMs: 0 }, ...keys.slice(1)];
    // At a cut it faces the way it faced: where it must turn round to set off at once, it holds as it was for a beat
    // and turns then (a thing mirrored in the cut's own frame reads as a jump), where its first leg is long enough.
    if (was && faced && keys.length > 1 && keys.length < L.maxKeys) {
      const [here, next] = [keys[0]!, keys[1]!];
      const dx = next.x - here.x;
      const turnsRound = Math.abs(dx) > FLIGHT.heading && ((dx > 0 ? 'right' : 'left') !== front) !== was.flip;
      if (turnsRound && here.atMs <= 0 && next.atMs - here.atMs >= 2 * FLIGHT.turnMs) keys = [here, { ...here, atMs: here.atMs + FLIGHT.turnMs }, ...keys.slice(1)];
    }
    // Nose first on every leg: mirrored where its drawing faces the other way than it goes, turned round where it
    // goes back the other way. It keeps the way it faced where the shot before left it until it travels.
    let flip = was?.flip ?? false;
    let settled = !!was;
    let goes = false;
    const turns: number[] = [];
    for (let i = 1; i < keys.length; i++) {
      const dx = keys[i]!.x - keys[i - 1]!.x;
      if (Math.abs(dx) <= FLIGHT.heading) continue;
      goes = true;
      if (!faced) continue;
      const mirrored = (dx > 0 ? 'right' : 'left') !== front;
      const now = (turns.length % 2 === 1) !== flip;
      const at = keys[i - 1]!.atMs;
      if (mirrored !== now) {
        if (!settled || (at <= 0 && !turns.length)) flip = mirrored;
        else if (!turns.length || at > turns[turns.length - 1]!) turns.push(at);
      }
      settled = true;
    }
    const touches = keys.some(isDown);
    const ground = touches ? groundY : was?.aloft ? was.ground : undefined;
    const phase = was?.aloft ? was.phase : 0;
    const { landing: _landing, attachTo: _attachTo, flip: _flip, turns: _turns, ...rest } = prop;
    notes.push(
      `${who} flies in the set's open sky (above ${round3(sky.bottom)} of the picture${band.bottom > sky.bottom - FLIGHT.margin.bottom + 1e-9 ? `; down to ${round3(band.bottom)} of it, in front of what stands under its sky, to be seen (KI-872)` : ''}), ${Math.round(scale * 100)}% of its size on the ground${touches ? ', from or to the ground' : ''}${carried}${
        flip ? ', mirrored to go nose first' : goes && front === undefined ? ', as drawn: which way its drawing faces is not known' : ''
      }${turns.length ? `, turning round ${turns.length} time(s)` : ''} (KI-802)`,
    );
    return [
      {
        ...rest,
        height,
        keys,
        arc: 0,
        landing: 'none',
        zIndex: Math.min(prop.zIndex, FLIGHT_Z),
        placement: 'flies',
        ...(flip ? { flip: true } : {}),
        ...(turns.length ? { turns } : {}),
        flight: { bob: kind.bob, ...(ground !== undefined ? { groundY: ground } : {}), ...(phase ? { phase } : {}) },
      },
    ];
  });
  return { params: { ...p, props }, notes, left };
}

/** How far forward a thing in the air is drawn at most: behind the people, as a resting prop is. */
const FLIGHT_Z = 9;

/**
 * A thing a shot left in the air (prop-cuts.ts's objects left), hanging on where it was in the next shot cut straight
 * from it within the place, the size it was drawn, the way it faced, its rise and fall carried on: only what can hang
 * in the air is ever left there (an aeroplane flies out of the picture).
 */
export function hangingOn(prop: StageProp, at: { x: number; y: number; scale: number; flip?: boolean | undefined; phase?: number | undefined }, id: string): StageProp {
  const { landing: _landing, attachTo: _attachTo, flip: _flip, turns: _turns, ...rest } = prop;
  const ground = prop.flight?.groundY;
  return {
    ...rest,
    id,
    keys: [{ atMs: 0, x: at.x, y: at.y, ...(at.scale !== 1 ? { scale: at.scale } : {}) }],
    arc: 0,
    placement: 'flies',
    ...(at.flip ? { flip: true } : {}),
    flight: { bob: prop.flight?.bob ?? 0, ...(ground !== undefined ? { groundY: ground } : {}), ...(at.phase ? { phase: at.phase } : {}) },
  };
}

// ── What a shot shows of a flight ────────────────────────────────────────────────────────────────────────────────

/** What a camera pose shows of the set: its edges (0..1 of the picture). */
const viewOf = (c: { zoom: number; x: number; y: number }) => ({ top: 0.5 + c.y - 0.5 / c.zoom, bottom: 0.5 + c.y + 0.5 / c.zoom, left: 0.5 + c.x - 0.5 / c.zoom, right: 0.5 + c.x + 0.5 / c.zoom });

/** The moments a scene is read at: every `stepMs`, and its last. */
function moments(sceneMs: number): number[] {
  const out: number[] = [];
  for (let ms = 0; ms < sceneMs; ms += FLIGHT.stepMs) out.push(ms);
  if (sceneMs > 0 && (sceneMs - 1) % FLIGHT.stepMs !== 0) out.push(sceneMs - 1);
  return out;
}

/** Where the picture holds a thing in the air at a time (its drawn box, its rise and fall with it, cut to the picture); null on the ground, before it comes on or wholly beyond the picture. */
function airBoxAt(prop: StageProp, ms: number, aspect?: SpriteAspect): { x0: number; x1: number; y0: number; y1: number } | null {
  if (!flies(prop) || !prop.flight) return null;
  const s = propAt(prop, ms, 'calm');
  if (!s || !aloftAt(prop, s.y)) return null;
  const drawn = prop.height * s.scale;
  const hw = halfWidth(prop, drawn, aspect);
  const hh = drawn * (0.5 + prop.flight.bob);
  const box = { x0: Math.max(0, s.x - hw), x1: Math.min(1, s.x + hw), y0: Math.max(0, s.y - hh), y1: Math.min(1, s.y + hh) };
  return box.x0 < box.x1 && box.y0 < box.y1 ? box : null;
}

/**
 * Until when a flight shot's opening is a reveal: it opens on another framing (the shot before's) and leaves it for
 * the whole place at once. What flies need not be whole until then.
 */
const revealEnd = (p: Pick<RenderStageParams, 'camera'>): number => {
  const [first, next] = p.camera.keys;
  return first && next && !isWide(first) && isWide(next) && next.atMs - first.atMs <= FLIGHT.revealMs ? next.atMs : 0;
};

/** Whether one of a shot's own flights is whole in what the camera shows at a time (as much of it as the picture holds). */
function wholeAt(p: RenderStageParams, prop: StageProp, ms: number, aspect?: SpriteAspect): boolean {
  if (isKept(prop) || ms < revealEnd(p)) return true;
  const box = airBoxAt(prop, ms, aspect);
  if (!box) return true;
  const view = viewOf(cameraAt(p.camera.keys, ms));
  return box.x0 >= view.left - FLIGHT.slack && box.x1 <= view.right + FLIGHT.slack && box.y0 >= view.top - FLIGHT.slack && box.y1 <= view.bottom + FLIGHT.slack;
}

/**
 * Whether everything a shot stages in the air is whole in what its camera shows at a time: a camera that shows the
 * whole place cuts nothing off, and no later move of it may. Not what hangs on from the shot before (its shot frames
 * what it stages), nor the opening reveal.
 */
export const flightsWholeAt = (p: RenderStageParams, ms: number, aspect?: SpriteAspect): boolean => p.props.every((prop) => wholeAt(p, prop, ms, aspect));

/** How many of the flights a shot stages its camera cuts off at some moment. */
export function flightsCut(p: RenderStageParams, sceneMs: number, aspect?: SpriteAspect): number {
  const own = p.props.filter((x) => flies(x) && !!x.flight && !isKept(x));
  if (!own.length || p.camera.keys.every(isWide)) return 0;
  const cut = new Set<StageProp>();
  for (const ms of moments(sceneMs)) for (const prop of own) if (!cut.has(prop) && !wholeAt(p, prop, ms, aspect)) cut.add(prop);
  return cut.size;
}

/**
 * The stretches of a scene ([from, to) ms) in which something the shot stages is in the air inside the picture: the
 * camera holds on the whole place through them (motion.ts cuts in nowhere in them).
 */
export function aloftSpans(p: RenderStageParams, sceneMs: number, aspect?: SpriteAspect): [number, number][] {
  const own = p.props.filter((x) => flies(x) && !!x.flight && !isKept(x));
  if (!own.length) return [];
  const spans: [number, number][] = [];
  let from: number | null = null;
  for (let ms = 0; ms < sceneMs; ms += FLIGHT.stepMs) {
    const up = own.some((prop) => !!airBoxAt(prop, ms, aspect));
    if (up && from === null) from = ms;
    if (!up && from !== null) {
      spans.push([from, ms]);
      from = null;
    }
  }
  if (from !== null) spans.push([from, sceneMs]);
  return spans;
}

/**
 * The stretches of a scene ([from, to) ms; read every `stepMs`) a thing that flies is seen for: its centre inside the
 * picture and, where the shot's `camera` is given, inside what the camera shows of it.
 */
export function flightSpans(prop: StageProp, sceneMs: number, camera?: readonly StageCameraKey[]): [number, number][] {
  const spans: [number, number][] = [];
  let from: number | null = null;
  for (let ms = 0; ms < sceneMs; ms += FLIGHT.stepMs) {
    const s = propAt(prop, ms, 'calm');
    const view = camera?.length ? viewOf(cameraAt(camera, ms)) : null;
    const seen = !!s && s.x > 0 && s.x < 1 && s.y > 0 && s.y < 1 && (!view || (s.x > view.left && s.x < view.right && s.y > view.top && s.y < view.bottom));
    if (seen && from === null) from = ms;
    if (!seen && from !== null) {
      spans.push([from, ms]);
      from = null;
    }
  }
  if (from !== null) spans.push([from, sceneMs]);
  return spans;
}

// ── The render's count ───────────────────────────────────────────────────────────────────────────────────────────

/** Whether a placed flight travels across the picture on some leg (it then goes nose first, where its front is known). */
const travels = (prop: StageProp) => prop.keys.some((k, i) => i > 0 && Math.abs(k.x - prop.keys[i - 1]!.x) > FLIGHT.heading);

/** What a scene as built has in the air: its aircraft there, and those of them going somewhere as drawn, their front not known. */
export function flightsIn(p: RenderStageParams, flight: Flight | null | undefined): Pick<FlightTally, 'flying' | 'unfaced'> {
  const flying = p.props.filter((x) => flies(x) && x.flight);
  return { flying: flying.length, unfaced: flying.filter((x) => travels(x) && (!flight || frontOf(x, flight) === undefined)).length };
}

/** A render's flights: every scene's tally added up, with the scenes that have something in the air. */
export function flightTotals(tallies: readonly FlightTally[]): FlightTally & { shots: number } {
  const sum = (f: (t: FlightTally) => number) => tallies.reduce((n, t) => n + f(t), 0);
  return { flying: sum((t) => t.flying), grounded: sum((t) => t.grounded), left: sum((t) => t.left), unfaced: sum((t) => t.unfaced), cut: sum((t) => t.cut), shots: tallies.filter((t) => t.flying > 0).length };
}

/** The 'flight' check: information (INFORMATION_CHECKS), never counted in checksPassed. Null where the story asked for no flight. */
export function flightCheck(tallies: readonly FlightTally[]): AnimationCheck | null {
  const t = flightTotals(tallies);
  if (!t.flying && !t.grounded && !t.left) return null;
  const parts = [
    `${t.flying} aircraft in the air in ${t.shots} shot(s)`,
    ...(t.grounded ? [`${t.grounded} asked to fly where it cannot (a set with no open sky), standing on the ground instead`] : []),
    ...(t.left ? [`${t.left} asked to fly where it cannot (a room, a set that has it painted in or shows no open sky), left out`] : []),
    ...(t.unfaced ? [`${t.unfaced} flown as drawn: which way the drawing faces is not known`] : []),
    ...(t.cut ? [`${t.cut} cut off by the frame while in the air`] : []),
  ];
  return { name: 'flight', ok: !t.left && !t.unfaced && !t.cut, detail: parts.join('; ') };
}

// ── A whole story's flights ──────────────────────────────────────────────────────────────────────────────────────

/** A scene of the spec, as far as flight looks at it. */
interface SceneOf {
  id: string;
  template: string;
  params: unknown;
  startMs: number;
  endMs: number;
}

/**
 * The last guard, once every camera is final (after the scenes are joined at their cuts and kept clear of the frame's
 * edges, and again after the narrator's presenter beats): a shot whose camera still cuts off something it stages in
 * the air has its camera put back on the whole place (its opening framing kept, as a pull back from it). No pass
 * before this may cut a flight off (each is held to flightsWholeAt), so this changes nothing in a sound build; what it
 * does change is noted. What flies is never moved or resized for the camera: where it is in its place is the truth
 * every shot of the place shares.
 */
export function flightsKept<T extends SceneOf>(scenes: readonly T[], o: { aspect?: SpriteAspect | undefined } = {}): { scenes: T[]; notes: Map<string, string[]>; changed: boolean } {
  const notes = new Map<string, string[]>();
  let changed = false;
  const out = scenes.map((x): T => {
    if (x.template !== 'stage') return x;
    const p = x.params as RenderStageParams;
    const sceneMs = x.endMs - x.startMs;
    const first = p.camera.keys[0];
    if (!first || !flightsCut(p, sceneMs, o.aspect)) return x;
    const keys = (isWide(first) ? null : pullingBack(first, sceneMs)) ?? [{ ...first, ...WIDE }];
    const ok = RenderStageParams.safeParse({ ...p, camera: { ...p.camera, keys } });
    if (!ok.success || stageIssues(ok.data, sceneMs).length) {
      notes.set(x.id, ['putting the camera back on the whole place for what flies skipped: it would have made the scene invalid']);
      return x;
    }
    changed = true;
    notes.set(x.id, ['the camera is back on the whole place: its moves had cut off what flies in this shot (KI-802)']);
    return { ...x, params: ok.data };
  });
  return { scenes: out, notes, changed };
}

/** What a build lost of the flights it was asked for, by scene: those stood on the ground, and those left out. */
export type FlightsLost = Map<string, { grounded: number; left: number }>;

/** `lost` with more of a scene's flights lost. */
export function loseFlights(lost: FlightsLost, id: string, more: { grounded?: number; left?: number }): void {
  if (!more.grounded && !more.left) return;
  const was = lost.get(id) ?? { grounded: 0, left: 0 };
  lost.set(id, { grounded: was.grounded + (more.grounded ?? 0), left: was.left + (more.left ?? 0) });
}

/**
 * Each scene's flights as rendered (what is in the air in it, what the build lost of it, what its camera cuts off),
 * for the scenes that have any, and the 'flight' check.
 */
export function flightReport(
  scenes: readonly SceneOf[],
  flight: Flight | null | undefined,
  lost: FlightsLost | null | undefined,
  o: { aspect?: SpriteAspect | undefined } = {},
): { tallies: Map<string, FlightTally>; check: AnimationCheck | null } {
  const tallies = new Map<string, FlightTally>();
  for (const x of scenes) {
    if (x.template !== 'stage') continue;
    const p = x.params as RenderStageParams;
    const t: FlightTally = { ...flightsIn(p, flight), grounded: lost?.get(x.id)?.grounded ?? 0, left: lost?.get(x.id)?.left ?? 0, cut: flightsCut(p, x.endMs - x.startMs, o.aspect) };
    if (t.flying || t.grounded || t.left) tallies.set(x.id, t);
  }
  return { tallies, check: flightCheck([...tallies.values()]) };
}
