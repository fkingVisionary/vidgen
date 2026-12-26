import { RENDER_LIMITS, type RenderStageParams, type StageActor, type StageMotion, type StagePose } from '@docengine/core';
import { EXIT_DRAWN_SEC, SIDE_WALK_MS, STAGE_MOTION, actorMotionAt, actorXAt, bySide, cameraAt, facingAt, poseIndexAt, poseShiftOf } from '@docengine/render';
import { FLYING_KINDS } from './flight.ts';
import { posesFolded } from './framing.ts';
import { cutOffAt, heldShortAt, poseShift, type SpriteAspect } from './motion.ts';
import { MAX_POSE_SHIFT, SHIFT_NOISE } from './pose-scale.ts';
import { placeOfSet } from './place.ts';
import { SEEN_SCALE, heldBetween, thingItself, turnedTo } from './prop-cuts.ts';
import { ACTOR_HEIGHT, FRAME_ASPECT, flies, halfWidth, pictured } from './rules.ts';
import { anyThing, largeKindOf, largeThingOf } from './scale.ts';
import { NEAR_SPOT_WALK_MS, nearSpotMs, spacingFaults } from './spacing.ts';
import { needOfPath, spritePath, type CastPlan } from './types.ts';

/**
 * Where things can be, and where people stand when the story comes back to a place (CUT-2, SW-052).
 *
 * Story 1's render 4 put the robbers' helicopter inside the task force's meeting room, used it again as the police's
 * helicopters in front of the hangar that already had them painted in, and moved the same people to new spots every
 * time a place came back. A hand-directed cut of the same drawings showed what the system must do itself:
 *
 * - a vehicle stands only where one can be (never in an office, a newsroom, a courtroom, a meeting room);
 * - a set that has a vehicle of a kind painted in it already has that vehicle: a prop of the same kind is not added;
 * - whoever was in a place keeps their spot there when the story returns to it (the crews always left and right in
 *   their hangar), so nobody jumps about between shots of one place.
 */

/** The large kinds that are vehicles: a place must be able to hold one (largeKindOf's kinds). */
export const VEHICLE_KINDS: ReadonlySet<string> = new Set(['helicopter', 'aeroplane', 'airship', 'hot-air balloon', 'van', 'bus or lorry', 'car', 'motorbike', 'boat', 'ship']);

/** The kind of vehicle a prop is by its name and description (VEHICLE_KINDS), or null: it is none. */
export const vehicleKindOf = (name: string, description?: string | null): string | null => {
  const kind = largeKindOf(name, description)?.kind;
  return kind && VEHICLE_KINDS.has(kind) ? kind : null;
};

/** The kind of aircraft a prop is by its name and description (flight.ts FLYING_KINDS), or null: it never flies. */
export const flyingKindOf = (name: string, description?: string | null): string | null => {
  const kind = largeKindOf(name, description)?.kind;
  return kind && FLYING_KINDS.has(kind) ? kind : null;
};

/** The vehicle kinds a set has painted in it, by its things' labels (the surfaces call's keepClear): it already has those vehicles. */
export const paintedVehicles = (labels: readonly string[]): Set<string> => new Set(labels.map((l) => largeKindOf(l)?.kind).filter((k): k is string => !!k && VEHICLE_KINDS.has(k)));

/**
 * Whether a set's picture already has a vehicle prop's thing in it (KI-803). The picture's reading says, where it was
 * read for its vehicles (`painted`: the kinds the labels of the vehicles it found name; absent: it was not read for
 * them): the picture is what was painted, whatever its words asked for (a painter can leave a thing out, and words can
 * be read wrong: "the roof after the helicopter left"). The words it is painted from (`described`: the one thing of
 * each kind they have standing in it, set-vehicles.ts's setsDescribed) say which thing of the kind it is, so another
 * thing of the kind is not it (a platform painted with a train has no fire engine on it), and say it is there where
 * the picture was not read. Words that name it as any of its kind ("a boat", "a ship": scale.ts's anyThing), or a prop
 * named so, do not say it is another: the picture's reading decides, as for one thing.
 */
export function vehicleInPicture(kind: string, thing: string | undefined, o: { painted: ReadonlySet<string> | undefined; described?: ReadonlyMap<string, string> | undefined }): boolean {
  const theirs = o.described?.get(kind);
  if (theirs !== undefined && thing !== undefined && theirs !== thing && !anyThing(kind, theirs) && !anyThing(kind, thing)) return false;
  if (o.painted) return o.painted.has(kind);
  return theirs !== undefined && thing !== undefined;
}

/** Words naming a room or another place under a roof that no vehicle is ever parked in. */
const ROOM =
  /\b(?:offices?|rooms?|newsrooms?|courtrooms?|court ?rooms?|kitchens?|restaurants?|caf[eé]s?|canteens?|bars?|pubs?|counters?|banks?|lobb(?:y|ies)|corridors?|hallways?|classrooms?|bedrooms?|apartments?|cells?|studios?|librar(?:y|ies)|shops?|stores?|interiors?|indoors?|inside|vaults?|cutaways?|counting (?:centres?|centers?|halls?|rooms?)|wards?|churche?s?|chapels?|museums?|galler(?:y|ies)|basements?|cellars?|attics?|lifts?|elevators?|bathrooms?|toilets?|desks?)\b/i;
/** Words naming a place a vehicle can stand in or move through. */
const VEHICLE_PLACE =
  /\b(?:hangars?|garages?|workshops?|yards?|streets?|roads?|roofs?|rooftops?|car ?parks?|parking|airfields?|airports?|airstrips?|runways?|helipads?|heliports?|harbou?rs?|ports?|quays?|marinas?|forests?|woods?|fields?|countryside|maps?|sk(?:y|ies)|beach(?:es)?|motorways?|highways?|bridges?|outside|outdoors|exteriors?|aprons?|petrol stations?|gas stations?|driveways?|lanes?|squares?|car ?washes?|sea|lakes?|rivers?|coasts?)\b/i;

/** The word "bank" where it is the ground beside water: "the left bank of the river", "a canal bank". */
const WATER_BANK = new RegExp(
  '\\bbanks? of (?:(?:the|an?|this|that|its|their) )?' +
    // "The bank of a town by the river" is one with a counter.
    "(?:(?!(?:on|by|near|in|at|beside|along|over|and|with|next)\\b)[\\w'\u2019-]+ ){0,3}?(?:rivers?|canals?|lakes?|streams?)\\b" +
    '|\\b(?:rivers?|canals?|lakes?|streams?|left|right|far|grassy|muddy|sandy|reedy|steep)[ -]banks?\\b',
  'gi',
);

/**
 * Whether a place is a room, by the first word of either kind in its name and description: "a plain meeting room with an
 * open door to the yard" is a room, "a flat yard behind the depot" and "the depot roof with a glass pyramid" are not.
 * Null when neither kind is named (no rule applies). The bank of a river is no room (KI-981): read as the place with
 * the counter, it had the boat of a shot on "the left bank of the river" drawn, paid for and left out of the shot.
 */
export function isRoom(text: string): boolean | null {
  // Only the word goes: the river it names still says that the place is out in the open.
  const r = ROOM.exec(text.replace(WATER_BANK, (said) => said.replace(/banks?/i, (bank) => ' '.repeat(bank.length))));
  const v = VEHICLE_PLACE.exec(text);
  if (!r && !v) return null;
  if (r && v) return r.index < v.index;
  return r !== null;
}

/** What the scene builder knows of the plan's places and vehicles. */
export interface PlacesOf {
  /** A set's background path → whether it is a room (absent: unknown). */
  rooms: ReadonlyMap<string, boolean>;
  /** A prop sprite's path → its vehicle kind (absent: not a vehicle). */
  vehicles: ReadonlyMap<string, string>;
  /** A prop sprite's path → the thing it is (scale.ts's largeThingOf: a train and a fire engine are one kind by size, and two things). */
  things?: ReadonlyMap<string, string>;
  /**
   * A set's background path → the story's props (their sprites' paths) that are the vehicles its picture was made
   * without (KI-803, set-vehicles.ts): there they are the place's own, standing in it as the painted one did.
   */
  parked?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * A set's background path → the one thing of each vehicle kind its words have standing in its picture (KI-803,
   * set-vehicles.ts's setsDescribed): a vehicle of that kind that is another thing may stand there too.
   */
  described?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /**
   * The background paths of the plan's sets whose pictures are maps (KI-840, plan.ts isMapPicture): their people are
   * drawn on them as small figures (set-scale.ts withMaps). Absent: none.
   */
  maps?: ReadonlySet<string>;
}

/** The plan's rooms and vehicles (the set's key, name and description; a prop's name and description). */
export function placesOf(plan: Pick<CastPlan, 'sets' | 'props'> | null | undefined): PlacesOf {
  const rooms = new Map<string, boolean>();
  for (const s of plan?.sets ?? []) {
    const room = isRoom(`${s.name}. ${s.description}`);
    if (room !== null) rooms.set(spritePath.set(s.key), room);
  }
  const vehicles = new Map<string, string>();
  const things = new Map<string, string>();
  for (const p of plan?.props ?? []) {
    const kind = vehicleKindOf(p.name, p.description);
    if (!kind) continue;
    vehicles.set(spritePath.prop(p.key), kind);
    things.set(spritePath.prop(p.key), largeThingOf(p.name, p.description) ?? kind);
  }
  return { rooms, vehicles, things };
}

/**
 * A scene's vehicles where they can be: none in a room, and none the set's picture already has in it
 * (vehicleInPicture: by its `painted` labels, the vehicles the surfaces call found in it, absent where it was not read
 * for them, else by the words the picture is painted from, `described`). Every vehicle left out is noted. Not left
 * out: a vehicle that is another thing than the one of its kind the set's words have in its picture (`things`: the
 * props'; `described`: the set's, KI-803): a platform painted with a train has no fire engine on it. Nor a thought
 * bubble's picture of a vehicle (KI-805): someone in an office may think of a helicopter.
 */
export function vehiclesThatFit(
  p: RenderStageParams,
  o: { room: boolean | undefined; painted: readonly string[] | undefined; vehicles: ReadonlyMap<string, string>; things?: ReadonlyMap<string, string> | undefined; described?: ReadonlyMap<string, string> | undefined },
): { params: RenderStageParams; notes: string[] } {
  const paintedKinds = o.painted ? paintedVehicles(o.painted) : undefined;
  const notes: string[] = [];
  const props = p.props.filter((x) => {
    const kind = o.vehicles.get(x.sprite);
    if (!kind || pictured(p, x)) return true;
    if (o.room) {
      notes.push(`prop ${x.id} left out: a ${kind} cannot be inside a room`);
      return false;
    }
    if (vehicleInPicture(kind, o.things?.get(x.sprite), { painted: paintedKinds, described: o.described })) {
      notes.push(`prop ${x.id} left out: the set already has its ${kind} painted in`);
      return false;
    }
    return true;
  });
  return props.length === p.props.length ? { params: p, notes: [] } : { params: { ...p, props }, notes };
}

/** The person an actor plays (the character of its first pose), or null for a sprite that is not one. */
export const personOf = (a: RenderStageParams['actors'][number]): string | null => personOfSprite(a.poses[0]?.sprite ?? '');

/** The character a drawing is of (a character's, or a pose of theirs); null: none. */
export const personOfSprite = (sprite: string): string | null => {
  const need = needOfPath(sprite);
  if (!need || (need.kind !== 'character' && need.kind !== 'pose')) return null;
  return need.kind === 'character' ? need.key : need.key.split('/')[0]!;
};

/** Where one of a person's copies stood in a place: its spot, and where its head was (KI-735). */
export interface Spot {
  x: number;
  head: number;
}

/**
 * Where each person stood in a place, as the story last left it (person → a spot for each copy of their drawing in the
 * shot that left it, left to right: one for a person drawn once).
 */
export type Blocking = ReadonlyMap<string, readonly Spot[]>;

/**
 * Which of a shot's copies of each person is which of those a place remembers (KI-767): the copies of one drawing (two
 * of a crew drawn alike: render 4's masked men, its G4S staff) are told apart by where they stand. A person's copies,
 * left to right as staged, are matched to the place's spots for them, left to right, the order-keeping way that moves
 * them least (actor id → the index of its spot); a copy left over is new to the place, and a spot left over was left by
 * one who is not in the shot. One copy and one spot always match.
 */
export function copiesMatched(p: RenderStageParams, before: ReadonlyMap<string, readonly { x: number }[]> | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!before?.size) return out;
  const copies = new Map<string, StageActor[]>();
  for (const a of p.actors) {
    const who = personOf(a);
    if (who !== null && before.get(who)?.length) copies.set(who, [...(copies.get(who) ?? []), a]);
  }
  for (const [who, as] of copies) {
    const order = [...as].sort((a, b) => a.x - b.x);
    matchInOrder(
      order.map((a) => a.x),
      before.get(who)!.map((s) => s.x),
    ).forEach((j, i) => {
      if (j !== null) out.set(order[i]!.id, j);
    });
  }
  return out;
}

/**
 * Each of `xs` (in order) matched to one of `ys` (in order) or to none: as many pairs as the shorter list has, the
 * order kept, the sum of the distances the least (an earlier `ys` wins a tie).
 */
function matchInOrder(xs: readonly number[], ys: readonly number[]): (number | null)[] {
  const swap = xs.length > ys.length;
  const [a, b] = swap ? [ys, xs] : [xs, ys];
  // least[i][j]: the least cost of a's first i matched into b's first j.
  const least = a.map(() => new Array<number>(b.length + 1).fill(Number.POSITIVE_INFINITY));
  least.unshift(new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = i; j <= b.length; j++) least[i]![j] = Math.min(least[i]![j - 1]!, least[i - 1]![j - 1]! + Math.abs(a[i - 1]! - b[j - 1]!));
  }
  const pairs: [number, number][] = [];
  for (let i = a.length, j = b.length; i > 0; j--) {
    if (j > i && least[i]![j] === least[i]![j - 1]) continue;
    pairs.push([i - 1, j - 1]);
    i--;
  }
  const out: (number | null)[] = xs.map(() => null);
  for (const [i, j] of pairs) {
    if (swap) out[j] = i;
    else out[i] = j;
  }
  return out;
}

/**
 * The copies of a person that a shot draws more often than the place remembers them (KI-767): new to the place,
 * whoever else of their drawing stood there. They come on as newcomers do (alreadyHere, heldAtCut), so the spacing
 * moves them rather than the people kept.
 */
export function copiesNew(p: RenderStageParams, before: ReadonlyMap<string, readonly { x: number }[]> | undefined): ReadonlySet<string> {
  if (!before?.size) return new Set();
  const matched = copiesMatched(p, before);
  return new Set(p.actors.filter((a) => before.get(personOf(a) ?? '')?.length && !matched.has(a.id)).map((a) => a.id));
}

/**
 * Where a pose's head is drawn from the spot its actor stands on, a share of the frame's width (KI-735: pose-scale.ts's
 * headPlaceOf where the heads are measured). Without the measures, the picture's middle, moved with its pose.
 */
export type HeadPlace = (a: Pick<StageActor, 'height' | 'flip'>, pose: Pick<StagePose, 'sprite' | 'scale' | 'dx'>) => number;

/**
 * The people already seen in this place stand where they stood, so a cut back to a place never moves them: each
 * person's first pose is put with its head where their head was when the story last left the place (KI-735; their x,
 * where no pose moved). A newcomer keeps the spot staged for them, and the spacing that follows makes room. Each copy
 * of a person drawn more than once goes to the spot of the copy it is (copiesMatched): put on one spot, render 4's two
 * G4S staff stood on top of each other (KI-767). Unknown places change nothing.
 */
export function keepBlocking(p: RenderStageParams, before: Blocking | undefined, headAt: HeadPlace = poseShift): { params: RenderStageParams; notes: string[] } {
  if (!before?.size) return { params: p, notes: [] };
  let moved = 0;
  const match = copiesMatched(p, before);
  const actors = p.actors.map((a) => {
    const who = personOf(a);
    const j = match.get(a.id);
    const head = who === null || j === undefined ? undefined : before.get(who)![j]!.head;
    // The way they face at the cut (KI-740: keepFacing sets it first for whoever stood here when the shot before ended).
    const x = head === undefined ? undefined : head - headAt({ height: a.height, flip: facingAt(a, 0) }, a.poses[0]!);
    if (x === undefined || Math.abs(x - a.x) < 0.005) return a;
    moved += 1;
    return { ...a, x };
  });
  return moved ? { params: { ...p, actors }, notes: [`${moved} person(s) kept where they stood when the story was last in this place`] } : { params: p, notes: [] };
}

/**
 * The place's blocking after a scene: everyone in it where they now stand, the people not in it where they were. A
 * person is remembered by where their head is in their last pose (KI-735), facing the way they face at the end
 * (KI-740): every shot opens on the person's base drawing, so the next shot of the place puts that drawing's head where
 * this one left it, whatever pose they ended in. A person drawn more than once is remembered by every copy (KI-767).
 */
export function blockingAfter(p: RenderStageParams, before: Blocking | undefined, headAt: HeadPlace = poseShift): Blocking {
  const next = new Map(before ?? []);
  for (const [who, as] of copiesOf(p)) next.set(who, as.map((a) => ({ x: a.x, head: a.x + headAt({ height: a.height, flip: facingAt(a, Number.POSITIVE_INFINITY) }, a.poses[a.poses.length - 1]!) })));
  return next;
}

// ── Standing where a later shot needs them (KI-774) ──────────────────────────────────────────────────────────────────

/**
 * Where a later shot of a place needs people to stand (KI-774): place → person → where their head is to be there. A
 * shot that has to move someone already seen in its place (to make room for the people who join them, to keep them
 * clear of the narrator's corner) moves them at its cut; standing there from their first shot of the place, they are
 * never moved at all. Found by building the story once (buildScenes' first pass) and used in the next.
 */
export type Spots = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** A head moved by this share of the frame's width or more at a cut has moved (KI-774). */
export const SPOT_MOVED = 0.002;

/** The people a shot draws once (a person drawn more than once is told apart by where they stand, KI-767). */
function drawnOnce(p: RenderStageParams): Set<string> {
  const n = new Map<string, number>();
  for (const a of p.actors) {
    const who = personOf(a);
    if (who !== null) n.set(who, (n.get(who) ?? 0) + 1);
  }
  return new Set([...n].filter(([, k]) => k === 1).map(([who]) => who));
}

/**
 * The people a shot of a place moved at its cut (KI-774): each person drawn once in it who was standing there when the
 * shot opened (`held`: the actors heldAtCut found, by id) and whom the place remembers by one spot, whose first pose's
 * head is SPOT_MOVED or more from where the place left it (person → where that head now is). Someone who walked off
 * and comes back later may come back anywhere: no one saw them stand still.
 */
export function movedHere(p: RenderStageParams, before: Blocking | undefined, held: ReadonlySet<string>, headAt: HeadPlace = poseShift): Map<string, number> {
  const out = new Map<string, number>();
  if (!before?.size || !held.size) return out;
  const once = drawnOnce(p);
  for (const a of p.actors) {
    const who = personOf(a);
    const spots = who === null ? undefined : before.get(who);
    if (who === null || !held.has(a.id) || !once.has(who) || spots?.length !== 1) continue;
    // Where they stand at the cut: someone walking across the floor (KI-844) sets off from there.
    const head = actorXAt(a, 0) + headAt({ height: a.height, flip: facingAt(a, 0) }, a.poses[0]!);
    if (Math.abs(head - spots[0]!.head) >= SPOT_MOVED) out.set(who, head);
  }
  return out;
}

/**
 * Someone new to a place stands where a later shot of it needs them (KI-774: `need`, person → their head there), their
 * first pose's head on that spot, so the later shot does not move them at its cut: render 4's phone analyst stood
 * alone in the middle of his office for two shots, and the third, with two masked men walking on beside him, had no
 * room for them. A person drawn more than once is left as staged.
 */
export function standWhereNeeded(p: RenderStageParams, before: Blocking | undefined, need: ReadonlyMap<string, number>, headAt: HeadPlace = poseShift): { params: RenderStageParams; notes: string[] } {
  const once = drawnOnce(p);
  let moved = 0;
  const actors = p.actors.map((a) => {
    const who = personOf(a);
    const head = who === null || before?.has(who) || !once.has(who) ? undefined : need.get(who);
    if (head === undefined) return a;
    const x = head - headAt({ height: a.height, flip: facingAt(a, 0) }, a.poses[0]!);
    if (Math.abs(x - a.x) < 1e-6) return a;
    moved += 1;
    return { ...a, x };
  });
  return moved ? { params: { ...p, actors }, notes: [`${moved} person(s) stand where a later shot of this place needs them, so it does not move them at its cut (KI-774)`] } : { params: p, notes: [] };
}

/**
 * A scene's people (person → their copies, left to right). Of a person drawn more than once, only the copies still
 * there at its end, where any is: one who walks off has left, and the place keeps no spot for them (KI-767).
 */
export function copiesOf(p: RenderStageParams): Map<string, StageActor[]> {
  const out = new Map<string, StageActor[]>();
  for (const a of [...p.actors].sort((s, t) => s.x - t.x)) {
    const who = personOf(a);
    if (who !== null) out.set(who, [...(out.get(who) ?? []), a]);
  }
  for (const [who, as] of out) {
    const staying = as.filter((a) => !a.exit);
    if (staying.length && staying.length < as.length) out.set(who, staying);
  }
  return out;
}

/** Who is still standing in a place when its scene ends (no exit): the people the next shot of that place cuts to. */
export interface Standing {
  place: string;
  people: ReadonlySet<string>;
}

export function standingAfter(p: RenderStageParams, place: string): Standing {
  return { place, people: new Set(p.actors.filter((a) => !a.exit).map(personOf).filter((w): w is string => w !== null)) };
}

/** Who is standing in each place when the story last left it (place → people). */
export type StandingByPlace = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Who stands where after a scene (CUT-4): everyone still standing in its place is remembered there until the story
 * comes back, however many shots of other places come between (a cutaway to a radio listener, a map, an evidence
 * bag), and everyone seen in it has left every other place. The shot before alone forgot them at the first cutaway,
 * so the court's judge, prosecutor and clerk popped in again when the story cut back to the court.
 */
export function standingByPlaceAfter(before: StandingByPlace, p: RenderStageParams, place: string): StandingByPlace {
  const seen = new Set(p.actors.map(personOf).filter((w): w is string => w !== null));
  const next = new Map<string, ReadonlySet<string>>();
  for (const [where, people] of before) if (where !== place) next.set(where, new Set([...people].filter((w) => !seen.has(w))));
  next.set(place, standingAfter(p, place).people);
  return next;
}

/** The people standing in a place when the story last left it, as the rule below takes them. */
export const standingIn = (by: StandingByPlace, place: string): Standing | null => {
  const people = by.get(place);
  return people?.size ? { place, people } : null;
};

/**
 * An entrance this soon after the cut is timed by the shot's first word (KI-740): render 4's people entered 40 to 360 ms
 * in. Someone already standing in the place who enters that soon is there from the first frame.
 */
export const AT_THE_CUT_MS = 600;

/** Whether an actor is in a scene from its first frame once alreadyHere has run, if they were standing here: there, popping up, or entering at the cut. */
const opensOn = (a: StageActor): boolean => a.enter.from === 'here' || a.enter.from === 'none' || a.enter.atMs < AT_THE_CUT_MS;

/**
 * Someone kept on from the cut's first frame who was staged to come on later (alreadyHere): what the shot staged for them
 * before their entrance was never seen, so they open in the pose they came on in, facing the way they came on, with no
 * hop from before it (KI-815: a robber staged to walk on 1.1 s in opened holding a phone the shot had never shown them
 * with). Their lines stay: they are here, talking. keepPosing and keepFacing then open them as they were last seen here,
 * keepPosing until the time the shot has them come on (alreadyHere's `cues`, KI-818).
 */
export function onFromTheCut(a: StageActor): StageActor {
  const at = a.enter.atMs;
  const out: StageActor = { ...a, enter: { atMs: 0, from: 'here' } };
  if (at <= 0) return out;
  const i = poseIndexAt(a.poses, at);
  if (i > 0) out.poses = [{ ...a.poses[i]!, atMs: 0 }, ...a.poses.slice(i + 1)];
  if (a.hops.some((t) => t < at)) out.hops = a.hops.filter((t) => t >= at);
  if ((a.turns ?? []).some((t) => t <= at)) {
    const flip = facingAt(a, at);
    const turns = a.turns!.filter((t) => t > at);
    delete out.flip;
    delete out.turns;
    if (flip) out.flip = true;
    if (turns.length) out.turns = turns;
  }
  return out;
}

/**
 * No one pops up again at a cut (CUT-3): a person who was still standing in this place when the shot before it ended,
 * and who pops up in this scene, is already there ('here') from its first frame rather than growing in from nothing.
 * Render 4 and the hand-made cut popped every person in at every cut, so a run of shots in one room read as people
 * jumping. A pop-up later in the shot is one too, and so is an entrance from a side at the cut (KI-740): the
 * choreographer times an entrance by a word, so render 4's people blinked out at the cut and popped back, or walked
 * on again, at the shot's first word, 40 to 360 ms in. So is a walk-on later in the shot (KI-815): leaveBeforeCut walks
 * whoever the next shot of the place does not open on off before the cut, so someone still standing here at it had no
 * time to (an action until the shot's end), and walking on again later would be vanishing at the cut and coming back
 * (31 of 72 such VANISH flags in 300 random stories). Whoever walked off has gone (an exit: not standing here) and
 * keeps their walk-on. A copy of a person new to the place (`fresh`: copiesNew) keeps its entrance, as a newcomer does.
 * `cues`: when the shot has each of those kept on from after its first frame come on (actor id → their entrance's time):
 * keepPosing takes the pose they come on in then (KI-818), a beat the choreographer timed by a word.
 */
export function alreadyHere(p: RenderStageParams, before: Standing | null, place: string, fresh: ReadonlySet<string> = new Set()): { params: RenderStageParams; notes: string[]; cues: ReadonlyMap<string, number> } {
  const cues = new Map<string, number>();
  if (!before || before.place !== place || !before.people.size) return { params: p, notes: [], cues };
  let kept = 0;
  let later = 0;
  const actors = p.actors.map((a) => {
    const who = personOf(a);
    if (who === null || !before.people.has(who) || fresh.has(a.id) || a.enter.from === 'here') return a;
    kept += 1;
    if (!opensOn(a)) later += 1;
    if (a.enter.atMs > 0) cues.set(a.id, a.enter.atMs);
    return onFromTheCut(a);
  });
  if (!kept) return { params: p, notes: [], cues };
  const notes = [`${kept} person(s) already standing here at the cut, as in the shot before`];
  if (later) notes.push(`${later} of them staged to come on ${AT_THE_CUT_MS} ms or more into the shot: still standing here at the cut (no time to walk off in the shot before), so there from its first frame (KI-815)`);
  return { params: { ...p, actors }, notes, cues };
}

/**
 * The actors already standing here at the cut (KI-740): there from the first frame, people who were still standing in
 * this place when the story last left it. The spacing keeps them where they stand and moves the newcomers, a copy of a
 * person new to the place among them (`fresh`: copiesNew, KI-767).
 */
export function heldAtCut(p: RenderStageParams, before: Standing | null, place: string, fresh: ReadonlySet<string> = new Set()): ReadonlySet<string> {
  if (!before || before.place !== place || !before.people.size) return new Set();
  return new Set(p.actors.filter((a) => a.enter.atMs === 0 && a.enter.from === 'here' && !fresh.has(a.id) && before.people.has(personOf(a) ?? '')).map((a) => a.id));
}

// ── No one vanishes or turns round at a cut (KI-740) ──────────────────────────────────────────────────────────────

/** How long before a straight cut someone not in the next shot of the place sets off, at best. */
export const LEAVE_MS = 950;
/** The latest they may set off: the walk off is over in SIDE_WALK_MS (KI-862: at a walking pace), and a beat to spare. */
export const LEAVE_MIN_MS = SIDE_WALK_MS + 100;
/** The least time someone is seen after their last action (a change of pose, a hop, a line, their entrance) before they walk off. */
export const SEEN_MS = 400;
/** A pose drawn at less than this share of its actor's height is seated or crouching: the person stands up to walk off. */
export const SEATED = 0.9;
/** A pose named for sitting, kneeling, crouching or lying (its key in the cast plan) is one too, whatever its size. */
export const SEATED_POSE = /(?:^|[-_])(?:seated|sitting|sits?|kneel(?:s|ing)?|knelt|crouch(?:ed|es|ing)?|squat(?:s|ting)?|lying|lies|slumped|at-(?:the-)?controls|driving)(?:$|[-_])/;

/** Whether an actor sits on a seat all through its shot (each of its poses seated, SYS-1g): it turns round no more. */
export const sitsThrough = (a: Pick<StageActor, 'poses'>, seated: ((sprite: string) => boolean) | undefined): boolean => !!seated && a.poses.every((x) => seated(x.sprite));

/** Whether an actor is on the stage at a time: on by then and not yet gone. */
const onAt = (a: StageActor, ms: number): boolean => a.enter.atMs <= ms && (!a.exit || a.exit.atMs > ms);

/**
 * When an actor last does something: a change of pose or a turn, the end of their entrance, and where the stage draws
 * them (not a calm one), a hop or the end of a line.
 */
const lastActionOf = (a: StageActor, calm: boolean): number =>
  Math.max(
    a.enter.from === 'here' ? 0 : a.enter.atMs + (bySide(a.enter.from) ? SIDE_WALK_MS : STAGE_MOTION.actionMs),
    ...a.poses.slice(1).map((x) => x.atMs),
    ...(a.turns ?? []),
    ...(calm ? [] : [...a.hops.map((t) => t + STAGE_MOTION.hopMs), ...a.talk.map(([, e]) => e)]),
  );

/**
 * The people a scene opens on: there from its first frame, popping up in it or entering at the cut (which alreadyHere
 * makes there from its first frame for whoever was standing in the place when the shot before it ended). Not whoever
 * walks on later.
 */
export const openingPeople = (p: RenderStageParams): ReadonlySet<string> => new Set(p.actors.filter(opensOn).map(personOf).filter((w): w is string => w !== null));

/** The pose's key (its file's name): `cast/characters/<who>/<key>.png`. */
const poseKey = (sprite: string): string => /\/([^/]+)\.png$/.exec(sprite)?.[1] ?? '';

/** The poses with one starting at a time: a copy of the one showing then, where none starts then (null: no room for one more). */
function poseStartAt(poses: readonly StagePose[], ms: number): StagePose[] | null {
  if (poses.some((x) => x.atMs === ms)) return [...poses];
  if (poses.length >= RENDER_LIMITS.stage.maxPoses) return null;
  return [...poses, { ...poses[poseIndexAt(poses, ms)]!, atMs: ms }].sort((x, y) => x.atMs - y.atMs);
}

/** Whether someone is in the way of a walk-off setting off at a time: on the stage then, or setting off then too. */
const inTheWayAt = (a: StageActor, ms: number): boolean => a.enter.atMs <= ms && (!a.exit || a.exit.atMs >= ms);

/**
 * The side someone walks off by at a time: the one with fewer people in the way (on the stage then, or setting off then
 * too: two who set off together go off one each side), else the nearer.
 */
function sideOut(a: StageActor, all: readonly StageActor[], ms: number): 'left' | 'right' {
  const others = all.filter((o) => o !== a && inTheWayAt(o, ms));
  const toLeft = others.filter((o) => o.x < a.x).length;
  const toRight = others.filter((o) => o.x > a.x).length;
  if (toLeft !== toRight) return toLeft < toRight ? 'left' : 'right';
  return a.x < 0.5 ? 'left' : 'right';
}

/**
 * No one vanishes at a straight cut (KI-736, KI-740): someone still standing in this place when its shot ends, whom the
 * next shot of the same place does not open on (they are not in it, or walk on later), walks off before the cut:
 * LEAVE_MS before it, or as soon as SEEN_MS after their last action but at least LEAVE_MIN_MS before the cut, out the
 * side with fewer people in the way (else the nearer), standing up first from a seated, kneeling or crouching pose
 * (their base drawing, where the render has it). Someone sitting on a seat (`seated`: its drawing has the chair) pops
 * away where they sit instead (SYS-1g): standing up took the chair away. Render 4 cut from a room with someone in it
 * to the same room without them 19 times. An exit the choreographer timed too late to be over by the cut is brought
 * forward the same way (KI-729). Someone with no time to walk off stays, and a note says so. And no one goes off only
 * to be back at the cut (KI-795): someone the choreographer sends off whom the next shot of the place opens on stays to
 * the cut instead (story 1 rebuilt walked its crews off and had them standing there again a frame later). `next` is the
 * next scene's staging when it is a stage (null: anything else follows); on a calm stage hops and lines are not drawn,
 * so they do not hold anyone. Of a person drawn more than once, the copies the next shot does not open on (by where they
 * stand, copiesMatched) walk off (KI-767).
 */
export function leaveBeforeCut(
  p: RenderStageParams,
  sceneMs: number,
  next: RenderStageParams | null,
  o: { has: (path: string) => boolean; poseScale?: ((sprite: string) => number | undefined) | undefined; calm?: boolean; seated?: (sprite: string) => boolean },
): { params: RenderStageParams; notes: string[] } {
  // The next shot of the same place (a floor of a picture drawn with several is a place of its own, KI-781).
  const place = placeOfSet(p.set);
  if (!next || !place || placeOfSet(next.set) !== place) return { params: p, notes: [] };
  // Who of this shot the next one opens on: each of its people there from its first frame, matched to this shot's copies.
  const here = new Map([...copiesOf(p)].map(([who, as]) => [who, as.map((a) => ({ x: a.x, id: a.id }))]));
  const opens = new Set<string>();
  for (const [id, j] of copiesMatched({ ...next, actors: next.actors.filter(opensOn) }, here)) {
    const who = personOf(next.actors.find((a) => a.id === id)!);
    if (who !== null) opens.add(here.get(who)![j]!.id);
  }
  const latest = sceneMs - LEAVE_MIN_MS;
  const notes: string[] = [];
  let left = 0;
  let popped = 0;
  let early = 0;
  let back = 0;
  const actors = p.actors.map((a) => {
    const who = personOf(a);
    if (who === null) return a;
    // The next shot of this place opens on them: they stay to the cut, rather than go and be back at it (KI-795).
    if (opens.has(a.id)) {
      if (!a.exit) return a;
      back += 1;
      const { exit: _exit, ...stays } = a;
      return stays;
    }
    const late = !!a.exit && (a.exit.to === 'left' || a.exit.to === 'right') && a.exit.atMs > latest;
    if (a.exit && !late) return a;
    const at = Math.max(sceneMs - LEAVE_MS, lastActionOf(a, !!o.calm) + SEEN_MS);
    if (at > latest || at <= a.enter.atMs) {
      notes.push(`${a.id} is still ${late ? 'on the way out' : 'here'} at the cut though the next shot of this place opens without them: no time to walk off after their last action`);
      return a;
    }
    if (late) {
      early += 1;
      return { ...a, exit: { atMs: at, to: a.exit!.to } };
    }
    // Standing up first from a seated, kneeling or crouching pose; popping away from a seat (SYS-1g).
    const showing = a.poses[poseIndexAt(a.poses, at)]!;
    if (o.seated?.(showing.sprite)) {
      popped += 1;
      return { ...a, exit: { atMs: at, to: 'none' as const } };
    }
    const base = spritePath.base(who);
    const low = (showing.scale ?? o.poseScale?.(showing.sprite) ?? 1) < SEATED || SEATED_POSE.test(poseKey(showing.sprite));
    const poses = low && showing.sprite !== base && o.has(base) ? poseStartAt(a.poses, at)?.map((x) => (x.atMs === at ? { atMs: at, sprite: base } : x)) : undefined;
    left += 1;
    return { ...a, ...(poses ? { poses } : {}), exit: { atMs: at, to: sideOut(a, p.actors, at) } };
  });
  if (!left && !popped && !early && !back) return { params: p, notes };
  const said = [
    back ? `${back} person(s) stay to the cut rather than go off and be back at it: the next shot of this place opens on them (KI-795)` : null,
    left ? `${left} person(s) walk off before the cut: the next shot of this place opens without them` : null,
    popped ? `${popped} person(s) seated pop away where they sit before the cut: the next shot of this place opens without them (SYS-1g)` : null,
    early ? `${early} exit(s) brought forward to be over by the cut: the next shot of this place opens without them` : null,
  ].filter((n): n is string => n !== null);
  return { params: { ...p, actors }, notes: [...said, ...notes] };
}

/** Someone still here at a straight cut whom the shot does not stage sets off within this long after it, at the latest. */
export const LEAVE_AFTER_MS = 1000;
/** The most people still here at a cut whose orders of leaving are each tried (KI-815): 4! = 24 orders. */
export const MAX_ORDERED = 4;

/** Every order of `xs`, the given one first. */
export function orderings<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  return xs.flatMap((x, i) => orderings([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}
/** Back where they stood (KI-811): their head, feet and height within this share of the frame (of their height) of where they were. */
const SAME_PLACE = 0.001;
/**
 * How near where the shot had their head someone coming on or going another way keeps it, at each change of pose and
 * their last frame (comingOn's headKept, KI-884): within SAME_PLACE, or the drawings' own noise where more. The scene
 * builder leaves a pose's head where it is drawn within SHIFT_NOISE of the person's height (withHeadsKept), so the same
 * poses kept by another first one (there from the first frame, in the pose they came on in) can differ by that much
 * either way: story 1's review official, there from the cut in the pose they pushed the door in, was 0.12% of the
 * frame off at a later pose (2 pixels at 1080p) and so popped up instead.
 */
const keptWithin = (height: number) => Math.max(SAME_PLACE, (2 * SHIFT_NOISE * height) / FRAME_ASPECT);
/** The times such a walk off may set off at are tried this far apart, the first this long after the cut at the soonest (the cut is their cue: an exit comes after the entrance). */
export const LEAVE_STEP_MS = 100;

/**
 * A walk off the build added just after a cut (leaveAfterCut): the soonest it may set off (SEEN_MS after the person's
 * last action, LEAVE_STEP_MS after the cut at the soonest), the latest, and whether the person stands up as they set off.
 */
export type AfterCut = { readonly from: number; readonly until: number; readonly standsUp: boolean };

/**
 * The ways such a walk off may go, in the order they are tried: by the nearer side, then the other, each as soon as it
 * may, then a beat later and later, to the latest. Not a turn or standing up at the cut, where it would read as a jump
 * (KI-740, KI-762): those TURN_FROM after it at the soonest, as someone standing here at the cut turns to the group.
 */
export function afterCutWays(a: StageActor, w: AfterCut): { atMs: number; to: 'left' | 'right' }[] {
  const near = a.x < 0.5 ? 'left' : 'right';
  const faced = facingAt(a, 0) ? 'left' : 'right';
  const out: { atMs: number; to: 'left' | 'right' }[] = [];
  for (const to of [near, near === 'left' ? 'right' : 'left'] as const) {
    for (let t = to === faced && !w.standsUp ? w.from : Math.max(w.from, TURN_FROM); t <= w.until; t += LEAVE_STEP_MS) out.push({ atMs: t, to });
  }
  return out;
}

/** A person's number of copies in a scene (person → how many actors play them), of those `on` if given. */
const countOf = (p: RenderStageParams, on: (a: StageActor) => boolean = () => true): Map<string, number> => {
  const out = new Map<string, number>();
  for (const a of p.actors.filter(on)) {
    const who = personOf(a);
    if (who !== null) out.set(who, (out.get(who) ?? 0) + 1);
  }
  return out;
};

/**
 * No one vanishes at a straight cut for want of time to walk off before it (SYS-1, KI-792): someone still standing in
 * the place when the shot just before ended, for whom leaveBeforeCut found no time to walk off after their last action
 * (a shrug or a hop on that shot's last words), and whom this shot does not stage at all, is still here at the cut as
 * they were (facing the way they faced, in the pose they ended in, their head where it was: the pose drawn on its own,
 * with no sideways move, stands that much further over, KI-817) and walks off just after it: as soon as they have been
 * seen SEEN_MS after their last action (across the cut; a beat after it at the soonest), within LEAVE_AFTER_MS of it,
 * standing up first from a seated, kneeling or crouching pose (their base drawing, where the render has it), turning to
 * the way they go as they set off; someone sitting on a seat (`seated`) pops away where they sit instead (SYS-1g).
 * Story 1 rebuilt from render 4's choreography cut from a room to the same room without someone this way 6 times.
 *
 * `p` is the shot as staged, its camera final: they are fitted in last and change nothing of it. Staged with the
 * shot's own people, they had the spacing move those people away from them, the place's newcomers drawn at their size
 * and the camera hold them at every key: story 1 rebuilt so lost the camera's push-in on the masked man in the hangar
 * (SH002) and on the officers in the police office (SH015), and changed the people or the camera of 16 more shots.
 *
 * - Only where the shot shows them: their head inside the frame as it opens (as the continuity check has it). Out of
 *   it, the shot's framing has left them, and no one is seen to vanish.
 * - By the first of their ways that is clear (afterCutWays): standing no closer to anyone on with them than the overlap
 *   rule allows (spacingFaults), the two drawn as they are at each moment both stand at their spots (KI-817: the
 *   spacing's own measure counts a pose's sideways move both ways, which left people with room to walk off popping away
 *   or vanishing), not counting one who stood as close at the cut (there from its first frame as the shot before left
 *   them: its spacing stood them so), their walk passing no one (passes), no one's walk on or off passing them, and
 *   clear of what the shot keeps clear for the narrator (`clear`: the narrator's corner, the room for a presenter beat,
 *   the walk off seen as the stage draws it: KI-814). One with no clear way pops away where they stand as soon as they
 *   may, as one seated does, where that is clear (story 1's newspaper reader in the police office, SH015, would
 *   otherwise walk off behind the narrator); one for whom even that is not clear vanishes at the cut.
 * - In the order that lets most of them go (KI-815): one walking off can be in another's way, so each order of up to
 *   MAX_ORDERED of them is tried (fewest left without a way off, then fewest popped away, then fewest newcomers made to
 *   wait). Where someone this shot brings on stands where they would walk, or walks on past them, the newcomer comes on
 *   a moment later instead, once they have gone (the soonest time, LEAVE_STEP_MS apart, up to LEAVE_AFTER_MS +
 *   NEAR_SPOT_WALK_MS): only where nothing of the shot is timed by the newcomer's coming on (waitsFor: on for
 *   LEAVE_MIN_MS at least, no pose but the one they come on in, turn, hop or line of theirs, no thought shown, no
 *   shape, word or object coming on or moving and no camera move until their entrance is done), someone of the shot
 *   before only within AT_THE_CUT_MS of the cut, and a walk on that passes no one and keeps clear of the narrator's
 *   corner where it did as staged. Their walks off come first, clear as the shot has it and then with its newcomers
 *   waiting, and only then the pop, clear and then with them waiting (KI-862: with the slower walk off, trying the pop
 *   before any wait popped 55 people away at a cut in 300 random stories, where the quicker walk had 42; this order,
 *   37). 300 random stories vanished 72 people at a cut within one place this way or for want of time (alreadyHere); 11
 *   now, each with no way off clear of the narrator's corner.
 * - Not a person drawn more than once at the cut (copies of one drawing, which the plan no longer stages: STAGE-1), nor
 *   one this shot draws at all (a walk off here would draw them twice in it), nor where this shot is too short for the
 *   walk (over LEAVE_MIN_MS before its end) or already draws as many people as a stage can.
 * - Nor one the next shot of this place has pop up as it opens (within AT_THE_CUT_MS) with their head where it was at
 *   the cut, on the same floor line, at the same size (`next`: the shot just after this one, joined to it by a cut, and
 *   its length; KI-811): walked off, they were out and back at the next cut (the continuity check's APPEAR). They stay
 *   through this shot instead, as they were, their head where it was, where that is clear of everyone and of the
 *   narrator's corner (as a walk off must be) and its camera never cuts them off; and the next shot has them there from
 *   its first frame (`next` in the result, entering 'here') as they stand at the cut, taking its own pose and facing as
 *   it had them pop up, a snap after the cut at the soonest (thereFrom), where no one there walks on or off past them
 *   or stands closer to them than the overlap rule allows, and its camera does not cut them off, where none of that was
 *   so of them popping up. Where it is not, they walk off as above. KI-807's randomized check found 4 of 200 random
 *   stories walking someone off so and popping them up again at the next cut.
 *
 * `last` is the shot just before, when it is a stage of this place joined to this one by a straight cut (null:
 * anything else); on a calm stage hops and lines are not drawn, so they are not actions. `dress` draws each pose at its
 * size with the head kept in place (the build's), before the ways are measured. `blocked`: how many of them vanish at the
 * cut for want of a way off (or of room to pop away) clear of the people here and of `clear` (KI-822 offers the shot
 * again without `clear`, the narrator stepping aside for it).
 */
export function leaveAfterCut(
  p: RenderStageParams,
  sceneMs: number,
  last: { params: RenderStageParams; sceneMs: number } | null,
  o: {
    has: (path: string) => boolean;
    motion: StageMotion;
    aspect?: SpriteAspect;
    poseScale?: ((sprite: string) => number | undefined) | undefined;
    seated?: (sprite: string) => boolean;
    dress?: (actors: StageActor[]) => StageActor[];
    headAt?: HeadPlace;
    clear?: (a: StageActor) => boolean;
    next?: { params: RenderStageParams; sceneMs: number } | undefined;
  },
): { params: RenderStageParams; notes: string[]; next?: RenderStageParams; blocked?: number } {
  const none = { params: p, notes: [] };
  const place = placeOfSet(p.set);
  if (!last || !place || placeOfSet(last.params.set) !== place) return none;
  const end = last.sceneMs;
  // On the stage at the cut: a copy of them that walked off before it has left (copiesOf).
  const atCut = (a: StageActor) => a.enter.atMs < end && (!a.exit || a.exit.atMs >= end);
  const before = countOf(last.params, atCut);
  const here = countOf(p);
  const staying = last.params.actors.filter((a) => {
    const who = personOf(a);
    return who !== null && atCut(a) && before.get(who) === 1 && !here.has(who);
  });
  if (!staying.length) return none;
  // Shown as the shot opens: the head inside the frame, a little past its sides (continuity.ts's check).
  const cam = cameraAt(p.camera.keys, 0);
  const headAt = o.headAt ?? poseShift;
  const shown = (a: StageActor): boolean => {
    const pose = a.poses[poseIndexAt(a.poses, end)]!;
    const x = 0.5 + cam.zoom * (a.x + headAt({ height: a.height, flip: facingAt(a, end) }, pose) - 0.5 - cam.x);
    const y = 0.5 + cam.zoom * (a.y - a.height * (pose.scale ?? 1) * 0.8 - 0.5 - cam.y);
    return x >= -0.02 && x <= 1.02 && y >= 0 && y <= 1;
  };
  const notes: string[] = [];
  const unseen = staying.filter((a) => !shown(a)).length;
  if (unseen) notes.push(`${unseen} person(s) still here at the cut not drawn: this shot opens framed away from where they stand`);
  const until = Math.min(LEAVE_AFTER_MS, sceneMs - LEAVE_MIN_MS);
  const timed = staying.filter(shown).map((a) => ({ a, from: Math.max(LEAVE_STEP_MS, lastActionOf(a, o.motion === 'calm') + SEEN_MS - end) }));
  const look = { motion: o.motion, ...(o.aspect ? { aspect: o.aspect } : {}) };
  const walksOn = (b: StageActor) => b.enter.from === 'left' || b.enter.from === 'right';
  const walksOff = (b: StageActor) => b.exit?.to === 'left' || b.exit?.to === 'right';
  // Someone's drawing at a moment, on their own: the pose they show then drawn where it is (its move in where they
  // stand), facing as they do then.
  const drawnAt = (x: StageActor, ms: number): StageActor => {
    const { turns: _turns, exit: _exit, ...rest } = x;
    const shown = x.poses[poseIndexAt(x.poses, ms)]!;
    const { dx: _dx, ...pose } = shown;
    const flip = facingAt(x, ms);
    return { ...rest, x: x.x + poseShift({ height: x.height, flip }, shown), poses: [{ ...pose, atMs: 0 }], enter: { atMs: 0, from: 'here' }, flip };
  };
  // When someone stands at (or about) their spot (spacing.ts): from coming on, once there if they walk on, until a little after they set off.
  const spot = (x: StageActor): [number, number] => [x.enter.atMs + (walksOn(x) ? nearSpotMs(x.enter.from) : 0), x.exit ? x.exit.atMs + nearSpotMs(x.exit.to) : Number.POSITIVE_INFINITY];
  const tooClose = (c: StageActor, b: StageActor) => spacingFaults({ actors: [c, b], props: [] }, o.aspect!).overlaps > 0;
  // Each person of the shot before (drawn once) as they stood at the cut.
  const stoodAtCut = new Map(last.params.actors.filter((x) => atCut(x) && before.get(personOf(x) ?? '') === 1).map((x) => [personOf(x)!, drawnAt(x, end - 1)]));
  // Stood on: closer to someone than the overlap rule allows (the spacing's), the two drawn as they are at each moment
  // both stand at their spots (a pose's sideways move one way only: the spacing counts it both ways), unless they stood
  // as close at the cut (KI-817): there from the first frame as the shot before left them (`c` is, where its head was),
  // the shot before's spacing stood them so.
  const stoodOn = (c: StageActor, b: StageActor): boolean => {
    if (!o.aspect) return false;
    const [c0, c1] = spot(c);
    const [b0, b1] = spot(b);
    const from = Math.max(c0, b0);
    const to = Math.min(c1, b1);
    if (from >= to) return false;
    const was = b.enter.from === 'here' && b.enter.atMs === 0 ? stoodAtCut.get(personOf(b) ?? '') : undefined;
    if (was && tooClose(drawnAt(c, 0), was)) return false;
    const changes = [...c.poses, ...b.poses].map((x) => x.atMs).concat(c.turns ?? [], b.turns ?? []);
    return [from, ...changes.filter((t) => t > from && t < to)].some((t) => tooClose(drawnAt(c, t), drawnAt(b, t)));
  };
  // Clear of everyone on the stage: no one stood on, walked past, or walking past them.
  const clearOf = (c: StageActor, all: readonly StageActor[]): boolean =>
    (!o.clear || o.clear(c)) && all.every((b) => !stoodOn(c, b) && !passes(c, b, 'off', look) && !(walksOn(b) && passes(b, c, 'on', look)) && !(walksOff(b) && passes(b, c, 'off', look)));
  const taken = new Set(p.actors.map((a) => a.id));
  const fresh = (id: string): string => {
    for (let k = 1; ; k++) {
      const next = `${id}-out${k > 1 ? k : ''}`.slice(-64);
      if (!taken.has(next)) {
        taken.add(next);
        return next;
      }
    }
  };
  const actors = [...p.actors];
  // Back where they stand as the next shot of the place opens (KI-811): they stay through this one.
  const next = o.next && placeOfSet(o.next.params.set) === place ? o.next : null;
  const inNext = next ? countOf(next.params) : new Map<string, number>();
  const framesOf = (ms: number) => Math.max(1, Math.round((ms * RENDER_LIMITS.fps) / 1000));
  const headOf = (x: StageActor, ms: number) => x.x + headAt({ height: x.height, flip: facingAt(x, ms) }, x.poses[poseIndexAt(x.poses, ms)]!);
  const crosses = (x: StageActor, b: StageActor) => (walksOn(x) && passes(x, b, 'on', look)) || (walksOff(x) && passes(x, b, 'off', look));
  const close = (b: StageActor, x: StageActor) => !!o.aspect && spacingFaults({ actors: [b, x], props: [] }, o.aspect).overlaps > 0;
  const stayFor = (a: StageActor): { actor: StageActor; back: number; there: StageActor } | null => {
    const who = personOf(a)!;
    if (!next || inNext.get(who) !== 1 || actors.length >= RENDER_LIMITS.stage.maxActors) return null;
    const showing = a.poses[poseIndexAt(a.poses, end - 1)]!;
    const flip = facingAt(a, end);
    const plain: StageActor = { id: a.id, poses: [{ atMs: 0, sprite: showing.sprite }], x: a.x, y: a.y, height: a.height, enter: { atMs: 0, from: 'here' }, ...(flip ? { flip: true } : {}), hops: [], talk: [], zIndex: a.zIndex, ...(a.label ? { label: a.label } : {}) };
    const dressed = o.dress?.([plain])[0] ?? plain;
    // Their head where it was at the cut (the pose they show drawn on its own, with no sideways move).
    const head = headOf(a, end - 1);
    const shift = head - headOf(dressed, 0);
    const c = Math.abs(shift) < 1e-9 ? dressed : { ...dressed, x: dressed.x + shift };
    const back = next.params.actors.findIndex((b) => personOf(b) === who && b.enter.from === 'none' && b.enter.atMs < AT_THE_CUT_MS && Math.abs(headOf(b, b.enter.atMs) - head) <= SAME_PLACE && Math.abs(b.y - a.y) <= SAME_PLACE && Math.abs(b.height / a.height - 1) <= SAME_PLACE);
    if (back < 0 || !clearOf(c, actors)) return null;
    for (let f = 0; f < framesOf(sceneMs); f++) if (cutOffAt(p, c, (f * 1000) / RENDER_LIMITS.fps, o.aspect)) return null;
    const was = next.params.actors[back]!;
    const plainThere = thereFrom(was, c, next.sceneMs, o.seated);
    if (!plainThere) return null;
    const there = drawnAsWas(o.dress?.([plainThere])[0] ?? plainThere, was);
    if (!there) return null;
    // In the next shot as good as popping up in all else: no one there walks on or off past them, or stands closer to
    // them than the overlap rule allows, nor its camera cuts them off, where none of that was so of them popping up.
    const others = next.params.actors.filter((_, k) => k !== back);
    if (others.some((x) => (crosses(x, there) && !crosses(x, was)) || (close(there, x) && !close(was, x)))) return null;
    for (let f = 0; f < framesOf(next.sceneMs); f++) {
      const ms = (f * 1000) / RENDER_LIMITS.fps;
      if (cutOffAt(next.params, there, ms, o.aspect) && !cutOffAt(next.params, was, ms, o.aspect)) return null;
    }
    return { actor: { ...c, id: fresh(a.id) }, back, there };
  };
  const stayed = new Map<number, StageActor>();
  const stayers = new Set<StageActor>();
  for (const { a } of timed) {
    const s = stayFor(a);
    if (!s) continue;
    actors.push(s.actor);
    stayed.set(s.back, s.there);
    stayers.add(a);
  }
  const short = timed.filter((t) => !stayers.has(t.a) && t.from > until).length;
  if (short) notes.push(`${short} person(s) still here at the cut vanish at it: the shot before had no time for them to walk off, nor has this one`);
  // Who leaves just after the cut, each drawn under one id whatever the order they are fitted in.
  const leaving = timed.filter((t) => !stayers.has(t.a) && t.from <= until);
  const outIds = new Map(leaving.map((t) => [t.a, fresh(t.a.id)]));
  // KI-815: someone this shot brings on as it opens where one of them stands, or past them (the choreographer, not
  // knowing they are still here, staged a newcomer on their spot or walking on past it), comes on once they have gone,
  // where nothing of the shot may be timed by their coming on: on for long enough after (LEAVE_MIN_MS), with no pose,
  // turn, hop or line of theirs, no thought shown, no shape, word or object coming on or moving and no camera move
  // until their entrance is done (actionMs). Someone of the shot before (who went off during it: walkBackOn's) only so
  // long as they still come on at the cut (within AT_THE_CUT_MS), as the continuity check and walkBackOn take them; a
  // walk on passing no one, nor the narrator's corner (`clear`), it did not pass as staged.
  const inLast = new Set(last.params.actors.map(personOf).filter((x): x is string => x !== null));
  // What the shot times as it goes, any of which its coming on may cue: a thought shown (from the first frame as well:
  // it points at someone), a shape, word or object coming on or moving, the camera moving.
  const timedOn = [
    ...p.shapes.filter((x) => x.kind === 'bubble').map((x) => x.atMs),
    ...[...p.shapes.flatMap((x) => [x.atMs, ...x.rotationKeys.map((k) => k.atMs)]), ...p.pops.map((x) => x.atMs), ...p.props.flatMap((y) => y.keys.map((k) => k.atMs)), ...p.camera.keys.map((k) => k.atMs)].filter((t) => t > 0),
  ];
  const waitsFor = (b: StageActor, atMs: number, all: readonly StageActor[]): StageActor | null => {
    if (b.enter.from === 'here' || (inLast.has(personOf(b) ?? '') && atMs >= AT_THE_CUT_MS) || atMs + LEAVE_MIN_MS > Math.min(b.exit?.atMs ?? sceneMs, sceneMs)) return null;
    const by = atMs + (walksOn(b) ? SIDE_WALK_MS : STAGE_MOTION.actionMs);
    // A pose from their entrance on (the one they come on in shows when they do: it comes on with them).
    const own = [...b.poses.slice(1).filter((x) => x.atMs > b.enter.atMs).map((x) => x.atMs), ...(b.turns ?? []), ...b.hops, ...b.talk.map(([t]) => t)];
    if (own.some((t) => t < by) || timedOn.some((t) => t < by)) return null;
    const d: StageActor = { ...b, enter: { atMs, from: b.enter.from } };
    if (!walksOn(b)) return d;
    if (o.clear && o.clear(b) && !o.clear(d)) return null;
    const worse = (now: boolean, was: boolean) => now && !was;
    for (const x of all) {
      if (x === b) continue;
      if (worse(passes(d, x, 'on', look), passes(b, x, 'on', look))) return null;
      if (walksOn(x) && worse(passes(x, d, 'on', look), passes(x, b, 'on', look))) return null;
      if (walksOff(x) && worse(passes(x, d, 'off', look), passes(x, b, 'off', look))) return null;
    }
    return d;
  };
  // The people in the way of `c` (by index in `all`): only this shot's own (up to p.actors.length) and coming on in it.
  const inWayOf = (c: StageActor, all: readonly StageActor[]): number[] | null => {
    if (o.clear && !o.clear(c)) return null;
    const inWay = all.flatMap((b, k) => (clearOf(c, [b]) ? [] : [k]));
    return inWay.length && inWay.every((k) => k < p.actors.length && all[k]!.enter.from !== 'here') ? inWay : null;
  };
  // Those of them coming on before `t` come on at it instead (by index): null, not all may, or `c` is not clear so.
  const roomAt = (c: StageActor, inWay: readonly number[], all: readonly StageActor[], t: number): Map<number, StageActor> | null => {
    const later = new Map<number, StageActor>();
    for (const k of inWay) {
      const b = all[k]!;
      if (b.enter.atMs >= t) continue;
      const d = waitsFor(b, t, all);
      if (!d) return null;
      later.set(k, d);
    }
    return later.size && clearOf(c, all.map((b, k) => later.get(k) ?? b)) ? later : null;
  };
  // One of them, by the first of their ways clear of everyone on the stage so far (`on`): null, none is.
  const leaveOne = (a: StageActor, from: number, on: readonly StageActor[]): { actor: StageActor; popped: boolean; later: Map<number, StageActor> } | null => {
    const who = personOf(a)!;
    // The pose they ended in (drawn at its size, the head kept: `dress`).
    const showing = a.poses[poseIndexAt(a.poses, end - 1)]!;
    const base = spritePath.base(who);
    const low = (showing.scale ?? o.poseScale?.(showing.sprite) ?? 1) < SEATED || SEATED_POSE.test(poseKey(showing.sprite));
    // Standing up takes a moment after the cut (afterCutWays): in a shot too short for it, they walk off as they are.
    const w: AfterCut = { from, until, standsUp: low && showing.sprite !== base && o.has(base) && Math.max(from, TURN_FROM) <= until };
    const flip = facingAt(a, end);
    const plain: StageActor = {
      id: outIds.get(a)!,
      poses: [{ atMs: 0, sprite: showing.sprite }],
      x: a.x,
      y: a.y,
      height: a.height,
      enter: { atMs: 0, from: 'here' },
      ...(flip ? { flip: true } : {}),
      hops: [],
      talk: [],
      zIndex: a.zIndex,
      ...(a.label ? { label: a.label } : {}),
    };
    // Their head where it was at the cut (KI-817): the pose they show drawn on its own, with no sideways move, stands
    // that much further over (as one staying through the shot does: stayFor).
    const shift = headOf(a, end - 1) - headOf(o.dress?.([plain])[0] ?? plain, 0);
    const out = Math.abs(shift) < 1e-9 ? plain : { ...plain, x: plain.x + shift };
    // Setting off one way: standing up, and turning to the way they go, as they set off.
    const setOff = (way: { atMs: number; to: 'left' | 'right' }): StageActor => {
      let poses: StagePose[] = [...out.poses, ...(w.standsUp ? [{ atMs: way.atMs, sprite: base }] : [])];
      const turns = (way.to === 'left') !== flip ? [way.atMs] : [];
      for (const t of turns) poses = poseStartAt(poses, t) ?? poses;
      const c: StageActor = { ...facingFrom({ ...out, poses }, flip, turns), exit: way };
      return o.dress?.([c])[0] ?? c;
    };
    // From a seat, popping away where they sit (SYS-1g): as soon as they may, the chair with them.
    const sits = !!o.seated?.(showing.sprite);
    const popAway = (atMs: number): StageActor => {
      const c: StageActor = { ...out, exit: { atMs, to: 'none' } };
      return o.dress?.([c])[0] ?? c;
    };
    const ways = (sits ? [{ atMs: from, to: 'none' as const }] : afterCutWays(out, w)).map((way) => (way.to === 'none' ? popAway(way.atMs) : setOff(way)));
    for (const c of ways) if (clearOf(c, on)) return { actor: c, popped: false, later: new Map() };
    // The newcomers in their way come on once they have gone (KI-815), as soon as a walk off leaves them room (by the
    // first way that does then), within LEAVE_AFTER_MS and a near-spot's time (spacing.ts) of the cut.
    const waitFor = (tries: readonly StageActor[]): { c: StageActor; later: Map<number, StageActor> } | null => {
      const blocking = tries.map((c) => ({ c, inWay: inWayOf(c, on) })).filter((x): x is { c: StageActor; inWay: number[] } => x.inWay !== null);
      for (let t = LEAVE_STEP_MS; blocking.length && t <= LEAVE_AFTER_MS + NEAR_SPOT_WALK_MS; t += LEAVE_STEP_MS) {
        for (const { c, inWay } of blocking) {
          const later = roomAt(c, inWay, on, t);
          if (later) return { c, later };
        }
      }
      return null;
    };
    const walked = waitFor(ways);
    if (walked) return { actor: walked.c, popped: false, later: walked.later };
    // No way off clear, nor one the newcomers can wait for (someone in the way, or the narrator's corner on it, seen
    // now as the walk passes it: KI-814): they pop away where they stand as soon as they may, as one seated does, the
    // newcomers in the way of that waiting for it, rather than vanish at the cut.
    const pop = sits ? null : popAway(from);
    if (!pop) return null;
    if (clearOf(pop, on)) return { actor: pop, popped: true, later: new Map() };
    const popped = waitFor([pop]);
    return popped ? { actor: pop, popped: true, later: popped.later } : null;
  };
  // Each in turn, by the first of their ways clear of everyone so far (the one before them walking off among them).
  const fit = (order: readonly { a: StageActor; from: number }[]) => {
    const all = [...actors];
    let full = 0;
    let blocked = 0;
    let popped = 0;
    const waited = new Set<number>();
    for (const { a, from } of order) {
      if (all.length >= RENDER_LIMITS.stage.maxActors) {
        full++;
        continue;
      }
      const gone = leaveOne(a, from, all);
      if (!gone) {
        blocked++;
        continue;
      }
      for (const [k, b] of gone.later) {
        all[k] = b;
        waited.add(k);
      }
      all.push(gone.actor);
      if (gone.popped) popped++;
    }
    return { all, full, blocked, popped, waited };
  };
  // In the order that lets the most of them go (KI-815): one's walk off can pass another still standing, whose every way
  // off is then blocked, where the other way round both go. Fewest vanishing, then fewest popping away, then fewest
  // newcomers made to wait (KI-862); the order they stood in where those tie. Up to MAX_ORDERED people (24 orders).
  const orders = leaving.length > 1 && leaving.length <= MAX_ORDERED ? orderings(leaving) : [leaving];
  const score = (r: ReturnType<typeof fit>) => [r.full + r.blocked, r.popped, r.waited.size];
  let best = fit(orders[0]!);
  for (const order of orders.slice(1)) {
    if (score(best).every((n) => n === 0)) break;
    const r = fit(order);
    const [u, v] = [score(r), score(best)];
    const k = u.findIndex((n, j) => n !== v[j]);
    if (k >= 0 && u[k]! < v[k]!) best = r;
  }
  const { full, blocked, popped, waited } = best;
  if (full) notes.push(`${full} person(s) still here at the cut vanish at it: this shot already draws as many people as a stage can`);
  if (blocked) notes.push(`${blocked} person(s) still here at the cut vanish at it: no way off just after it is clear of the people here${o.clear ? " and of the narrator's corner" : ''}`);
  const going = best.all.length - p.actors.length - stayed.size;
  if (!going && !stayed.size) return { params: p, notes, ...(blocked ? { blocked } : {}) };
  const walking = going - popped;
  // Counted (KI-821): those of them the shot's camera, framed without them, does not hold inside its margin while they
  // are still here (cut at the frame's edge, or nearer it than the margin), for a moment before they go.
  const atEdge = best.all.slice(p.actors.length).filter((a) => {
    if (!a.exit) return false;
    for (let f = 0; (f * 1000) / RENDER_LIMITS.fps < a.exit.atMs; f++) if (heldShortAt({ ...p, actors: [a] }, (f * 1000) / RENDER_LIMITS.fps, o.aspect) > 0) return true;
    return false;
  }).length;
  return {
    params: { ...p, actors: best.all },
    notes: [
      ...(walking ? [`${walking} person(s) still here at the cut walk off just after it: the shot before had no time for them to walk off before it, and this shot does not stage them (KI-792)`] : []),
      ...(atEdge ? [`${atEdge} person(s) still here at the cut stand at the frame's edge until they go, cut or inside its margin: the shot is framed without them (KI-821)`] : []),
      ...(popped ? [`${popped} person(s) still here at the cut pop away where they stand just after it: no way off is clear of the people here${o.clear ? " and of the narrator's corner" : ''} (KI-814)`] : []),
      ...(waited.size ? [`${waited.size} person(s) this shot brings on where someone still here at the cut stands, or past them, come on a moment later, once they have gone (KI-815)`] : []),
      ...(stayed.size ? [`${stayed.size} person(s) still here at the cut stay through this shot: the next shot of this place has them where they stand as it opens (KI-811)`] : []),
      ...notes,
    ],
    ...(next && stayed.size ? { next: { ...next.params, actors: next.params.actors.map((b, n) => stayed.get(n) ?? b) } } : {}),
    ...(blocked ? { blocked } : {}),
  };
}

/**
 * Someone the next shot of a place has pop up as it opens, there from its first frame instead, as the one who stayed
 * through the shot before stands at the cut (`stayer`: where, in the pose they show, facing as they face; KI-811). They
 * take the shot's own pose and facing as it had them pop up, a snap after the cut at the soonest, as keepPosing has
 * whoever is already here come on (KI-762): the drawing's base pose is the plan's placeholder (they keep theirs), and one
 * seated all through sits on in the drawing they sat in, but they end the shot in the drawing it had them end it in
 * where they are still here then (the shots of the place after it were built so). Null: a change with no room before
 * their next pose, turn or walk off, or the shot's end (MOVED_POSE_MS), or a seat for standing or the other way round
 * (their chair would come or go), or more poses or turns than a stage takes.
 */
function thereFrom(was: StageActor, stayer: StageActor, sceneMs: number, seated?: (sprite: string) => boolean): StageActor | null {
  const sprite = stayer.poses[0]!.sprite;
  const flip = facingAt(stayer, 0);
  const at = Math.max(was.enter.atMs, STAGE_MOTION.snapMs);
  const { dx: _dx, scale: _scale, ...planned } = was.poses[poseIndexAt(was.poses, at)]!;
  const later = was.poses.filter((x) => x.atMs > at);
  const turns = (was.turns ?? []).filter((t) => t > at);
  const turned = facingAt(was, at) !== flip;
  let moved = false;
  const taken = (): StagePose[] => {
    moved = true;
    return [{ ...planned, sprite, atMs: 0 }, { ...planned, atMs: at }, ...later];
  };
  let poses: StagePose[];
  if (planned.sprite === sprite) poses = [{ ...planned, atMs: 0 }, ...later];
  else if (seated && seated(sprite) !== seated(planned.sprite)) return null;
  else if (seated?.(sprite) && sitsThrough({ poses: [planned, ...later] }, seated)) poses = [{ ...planned, sprite, atMs: 0 }];
  else if (planned.sprite === spritePath.base(personOf(was)!)) poses = [{ ...planned, sprite, atMs: 0 }, ...later];
  else poses = taken();
  // Still here at its end, they end it in the drawing it had them end it in: the shots of the place after it were built
  // so (what the place remembers of them: the pose they come on in at its next cut, KI-762).
  const endsIn = was.exit && was.exit.atMs < sceneMs ? null : was.poses[poseIndexAt(was.poses, sceneMs - 1)]!.sprite;
  if (!moved && endsIn !== null && poses[poses.length - 1]!.sprite !== endsIn) poses = taken();
  if ((moved || turned) && [later[0]?.atMs, turns[0], was.exit?.atMs, sceneMs].some((t) => t !== undefined && t - at < MOVED_POSE_MS)) return null;
  if (poses.length > RENDER_LIMITS.stage.maxPoses || turns.length + (turned ? 1 : 0) > RENDER_LIMITS.stage.maxKeys) return null;
  return facingFrom({ ...was, x: stayer.x, enter: { atMs: 0, from: 'here' }, poses }, flip, turned ? [at, ...turns] : turns);
}

/**
 * Someone the next shot of a place has there from its first frame (KI-811: thereFrom, dressed), each pose after their
 * first drawn where that shot drew it (`was`, KI-819): they stand where the one who stayed stood, for the pose shown at
 * the cut, and the shots of the place built after it put them where it left them (keepBlocking), by where it drew
 * them. A pose with no head to keep (lying down) was drawn where they stand: a clerk who stayed through a shot pointing
 * lay down in the next 0.8% of the frame from where that shot had them lie, and the shot after it, built with them
 * where they had lain, moved them at its cut. Null: a pose would be moved further than a pose is (MAX_POSE_SHIFT).
 */
function drawnAsWas(there: StageActor, was: StageActor): StageActor | null {
  let far = false;
  const poses = there.poses.map((q, i) => {
    if (i === 0) return q;
    const w = was.poses[poseIndexAt(was.poses, q.atMs)]!;
    const middle = was.x + poseShiftOf(w, was.height, facingAt(was, q.atMs)) / FRAME_ASPECT;
    const dx = Math.round((((facingAt(there, q.atMs) ? -1 : 1) * (middle - there.x) * FRAME_ASPECT) / there.height) * 1000) / 1000;
    if (Math.abs(dx) > MAX_POSE_SHIFT) far = true;
    if (dx === (q.dx ?? 0)) return q;
    if (dx) return { ...q, dx };
    const { dx: _gone, ...kept } = q;
    return kept;
  });
  return far ? null : poses.every((q, i) => q === there.poses[i]) ? there : { ...there, poses };
}

// ── No one out and back at a cut (KI-812) ─────────────────────────────────────────────────────────────────────────

/**
 * No one pops up again just after a cut within one place where they went off just before it (KI-812): someone the
 * continuity check finds out and back at a straight cut (`back`: their places in this shot's actors, continuity.ts
 * backAtCuts: they went off during the place's shot just before, `last`, and pop up where they stand within
 * AT_THE_CUT_MS of this one's start) walks back on instead, setting off as they popped up: by the side they went off by
 * (their last walk off by a side in the shot before; else the nearer side), else by the other. They face the way they
 * walk and turn to the way the shot had them face as they arrive (with a change of pose there if one comes soon after,
 * as faceTheAction turns a newcomer); their head is where the shot had it all through (`dress`: each pose drawn at its
 * size with the head kept in place, the build's: they stand that much further over until they turn, and as the shot had
 * them from then on). KI-811 keeps someone standing through the shot before where it can; this is for where it cannot
 * (that shot's camera cuts them off, someone walks past them, this one has them a little elsewhere): KI-811's randomized
 * check still found 55 out and back in 900 random stories.
 *
 * - Not one seated, kneeling, crouching or lying (a chair would walk on with them, SYS-1g; no one walks on so).
 * - With room for it: no change of pose, nor a hop (on a stage that draws them), while they walk on; arrived
 *   MOVED_POSE_MS before they go off or the shot ends; their turn MOVED_POSE_MS before their next change of pose or
 *   turn and TURN_GAP before they go off or the shot ends; no more poses or turns than a stage takes.
 * - By a way clear of everyone: their walk on passing no one (passedBy), no one's walk on or off passing them where it
 *   did not pass them popping up, standing no closer to anyone than the overlap rule allows where they did not; clear
 *   of what the shot keeps clear for the narrator (`clear`: their walk, against them popping up); cut off by the frame
 *   nowhere they were not.
 * - The shot as good in all else (`ok`: the build's: still for no longer, nothing new under the captions or in the
 *   narrator's corner, everyone held).
 * Where none of that holds, they pop up as before, and a note says why.
 */
export function walkBackOn(p: RenderStageParams, sceneMs: number, last: RenderStageParams, back: readonly number[], o: ComeOnOpts): { params: RenderStageParams; notes: string[] } {
  const way = comingOn(p, sceneMs, o);
  const walksOff = (b: StageActor) => b.exit?.to === 'left' || b.exit?.to === 'right';
  const actors = [...p.actors];
  const said = { on: 0, low: 0, room: 0, blocked: 0, past: 0, corner: 0, worse: 0 };
  for (const i of back) {
    const was = actors[i];
    const who = was ? personOf(was) : null;
    if (!was || who === null || was.enter.from !== 'none') continue;
    if (way.low(was)) {
      said.low++;
      continue;
    }
    // By the side they went off by in the shot before (their last walk off by a side), else the nearer; then the other.
    const off = last.actors
      .filter((b) => personOf(b) === who && walksOff(b))
      .sort((u, v) => u.exit!.atMs - v.exit!.atMs)
      .pop()?.exit!.to;
    const first: Side = off === 'left' || off === 'right' ? off : was.x < 0.5 ? 'left' : 'right';
    // How far the best way got: 0 no room, 1 not clear of the people here, 2 not clear of what the shot keeps clear for
    // the narrator, 3 not as good in all else.
    let reached = 0;
    let past = false;
    let done = false;
    for (const side of [first, otherSide(first)]) {
      const c = way.walkOn(was, side);
      if (!c) continue;
      const got = way.fits(actors, i, c, was);
      reached = Math.max(reached, Math.min(got, 3));
      past ||= got === 1 && way.pastNew(c, was);
      if (got < 4) continue;
      actors[i] = c;
      done = true;
      break;
    }
    if (done) said.on++;
    else said[reached === 1 && past ? 'past' : (['room', 'blocked', 'corner', 'worse'] as const)[reached]!]++;
  }
  const gave = (n: number, why: string) => (n ? [`${n} person(s) who went off in the shot before pop up again where they stand: ${why} (KI-812)`] : []);
  const notes = [
    ...(said.on ? [`${said.on} person(s) who went off in the shot before walk back on rather than pop up again where they stand (KI-812)`] : []),
    ...gave(said.low, 'seated, kneeling or crouching there, they cannot walk on so'),
    ...gave(said.room, "no room to walk on before their next change of pose, turn or walk off, or the shot's end"),
    ...gave(said.blocked, 'no way on clear of the people here'),
    ...gave(said.past, PAST_ON),
    ...gave(said.corner, "no way on clear of the narrator's corner"),
    ...gave(said.worse, 'walking on would not have been as good in all else'),
  ];
  return said.on ? { params: { ...p, actors }, notes } : { params: p, notes };
}

/** What walkBackOn, noPopIns and noPopAways are told of the shot and the build (see walkBackOn). */
export interface ComeOnOpts {
  motion: StageMotion;
  aspect?: SpriteAspect;
  poseScale?: ((sprite: string) => number | undefined) | undefined;
  seated?: (sprite: string) => boolean;
  dress?: (actors: StageActor[]) => StageActor[];
  headAt?: HeadPlace;
  clear?: (now: StageActor, was: StageActor) => boolean;
  /** Whether a way on or off takes someone past a danger they keep away from (danger.ts walksPastDanger, KI-863). */
  past?: (a: StageActor) => boolean;
  ok?: (q: RenderStageParams) => boolean;
  /**
   * A standing drawing of the person a pose sprite is of, the run has (KI-827: one low as they come on walks on in it;
   * KI-828: one low as they go stands up in it to walk off); null: none.
   */
  stand?: (sprite: string) => string | null;
  /**
   * The cut into the shot may dip through black, a move in time (KI-884: one not dipped already, after shots of other
   * places too): noPopIns has someone new to the place with no other way on there from its first frame, saying so.
   */
  dipIn?: boolean;
  /**
   * The cut to the place's next shot may dip so (KI-884): noPopAways has someone with no other way off stay to the
   * shot's end, and says it dips.
   */
  dipOut?: boolean;
  /**
   * The narrator may step aside for the shot, giving a way blocked only by his corner, or by the shot being as good in
   * all else with it kept clear (KI-827, KI-828): no dip then, the step aside's play of the shot having that way (a
   * play of the shot for where he stays on, CornerAside.stay, has none and may dip).
   */
  aside?: boolean;
}

/** Why someone has no way on where one is blocked by a danger they keep away from (KI-863: walksPastDanger). */
const PAST_ON = 'no way on clear of the people here and of a danger they keep away from';

/** A pose's words that sit its person on something (a seat, a car's): one so walks on with it, never into it. */
const ON_A_SEAT = /(?:^|[-_])(?:seated|sitting|sits?|slumped|at-(?:the-)?controls|driving)(?:$|[-_])/;

/**
 * The ways someone a shot has pop up where they stand (`was`: coming on 'none') may come on instead, as walkBackOn and
 * noPopIns take them, or shrink away where they stand may go instead, as noPopAways takes them, by the shot's own
 * measures:
 * - low: seated, kneeling, crouching or lying as they come on (no one walks on so, a chair would come with them);
 * - walkOn: walking on by a side, with room for it, their head where the shot had it from their turn on (null: no
 *   room, or a hop of theirs during the walk; with `hopsAside`, only where one falls, that hop is put off to their
 *   arrival instead: KI-863);
 * - upright: one low as they come on, kneeling, crouching or lying (not on a seat: its seat would come with them),
 *   walking on standing in a drawing of theirs (`stand`) and taking the low pose as they arrive, held at least
 *   MOVED_POSE_MS (KI-827; null: no drawing to stand in, or no room for it), to walk on as walkOn's `was`;
 * - fromTheCut: there from the shot's first frame (KI-827), as they come on (onFromTheCut: the pose, the way they face),
 *   their head where the shot had it all through (null: it would not be);
 * - walkOff: one going off where they stand (`was`: going off 'none') walking off by a side then instead (KI-828), with
 *   room for it (LEAVE_MIN_MS before the shot's end; going later, they set off then, where they had arrived and do
 *   nothing between), turning to the way they go as they set off, one low as they go (not on a seat) standing up as
 *   they set off in a drawing of theirs (`stand`), their head where the shot had it till then (null: no room, nothing
 *   to stand up in, or a seat);
 * - toTheEnd: one going off where they stand there to the shot's end instead (KI-828), as they were as they went,
 *   their head where the shot had it till then (null: it would not be);
 * - fits: how far one of those gets in their place: 1 not clear of the people here (passing someone, a new walk off
 *   passing someone, newly passed by someone's walk, closer to someone than the overlap rule allows where they were
 *   not; or past a danger they keep away from, `past`: KI-863), 2 not clear of what the shot keeps clear for the narrator (`clear`), 3 cut off by the frame where they were
 *   not, or the shot not as good in all else (`ok`); 4 it holds.
 */
function comingOn(p: RenderStageParams, sceneMs: number, o: ComeOnOpts) {
  const look = { motion: o.motion, ...(o.aspect ? { aspect: o.aspect } : {}) };
  const headAt = o.headAt ?? poseShift;
  const headOf = (x: StageActor, ms: number) => x.x + headAt({ height: x.height, flip: facingAt(x, ms) }, x.poses[poseIndexAt(x.poses, ms)]!);
  const walksOn = (b: StageActor) => b.enter.from === 'left' || b.enter.from === 'right';
  const walksOff = (b: StageActor) => b.exit?.to === 'left' || b.exit?.to === 'right';
  const crosses = (x: StageActor, b: StageActor) => (walksOn(x) && passes(x, b, 'on', look)) || (walksOff(x) && passes(x, b, 'off', look));
  const close = (b: StageActor, x: StageActor) => !!o.aspect && spacingFaults({ actors: [b, x], props: [] }, o.aspect).overlaps > 0;
  const frames = Math.max(1, Math.round((sceneMs * RENDER_LIMITS.fps) / 1000));
  const gone = (was: StageActor) => Math.min(was.exit?.atMs ?? sceneMs, sceneMs);
  // Their head where the shot had it from `from` on, each change of pose and their last frame: c moved that much over.
  const headKept = (c: StageActor, was: StageActor, from: number): StageActor | null => {
    const shift = headOf(was, from) - headOf(c, from);
    const kept = Math.abs(shift) < 1e-9 ? c : { ...c, x: c.x + shift };
    const times = [from, ...kept.poses.map((x) => x.atMs).filter((t) => t > from && t < gone(was)), gone(was) - 1];
    return times.some((t) => Math.abs(headOf(kept, t) - headOf(was, t)) > keptWithin(was.height)) ? null : kept;
  };
  const low = (was: StageActor): boolean => {
    const showing = was.poses[poseIndexAt(was.poses, was.enter.atMs)]!;
    return !!o.seated?.(showing.sprite) || (showing.scale ?? o.poseScale?.(showing.sprite) ?? 1) < SEATED || SEATED_POSE.test(poseKey(showing.sprite));
  };
  const walkOn = (was: StageActor, side: Side, hopsAside = false): StageActor | null => {
    // Coming on too near their next change or the shot's end for the walk (KI-862): setting off as early as leaves
    // room for it, from the cut at the soonest, where they do nothing between then and when they came on.
    const late = gone(was) - MOVED_POSE_MS - ARRIVE_MS;
    const at = Math.max(0, Math.min(was.enter.atMs, late));
    if (at < was.enter.atMs && (was.poses.some((x, k) => k > 0 && x.atMs > at && x.atMs <= was.enter.atMs) || (was.turns ?? []).some((t) => t > at && t <= was.enter.atMs))) return null;
    const arrive = at + ARRIVE_MS;
    // The turn to the way the shot had them face: as they arrive, or with a change of pose soon after (null: too late).
    const turnAt = turnTime(was, arrive, sceneMs - TURN_GAP);
    const turn = turnAt ?? arrive;
    const still = !was.poses.some((x) => x.atMs > at && x.atMs < arrive) && gone(was) - arrive >= MOVED_POSE_MS;
    if (!still) return null;
    // A hop of theirs while they would walk on: no walk on (a calm stage draws no hops); with `hopsAside` (noPopIns's
    // last way, KI-863: story 1's bomb room, a crew member flinching as they came on, 150 ms in, popped up from nothing
    // for it), they hop as they arrive instead, where that runs into no hop of theirs and ends before they go, else it
    // is left out.
    const hopping = o.motion !== 'calm' && was.hops.some((t) => t >= at && t < arrive);
    // With `hopsAside` and no such hop, the way is the plain one, tried before it: none here.
    if (hopping !== hopsAside) return null;
    const others = was.hops.filter((t) => t < at || t >= arrive);
    const hopsOn = !hopping ? was.hops : others.some((t) => Math.abs(t - arrive) < STAGE_MOTION.hopMs) || gone(was) - arrive < STAGE_MOTION.hopMs ? others : [...others, arrive].sort((x, y) => x - y);
    const flip = side === 'right';
    const turning = flip !== facingAt(was, turn);
    if (turning) {
      const next = [was.poses.find((x) => x.atMs > turn)?.atMs, (was.turns ?? []).find((t) => t > turn)].filter((t): t is number => t !== undefined);
      if (turnAt === null || next.some((t) => t - turn < MOVED_POSE_MS) || gone(was) - turn < TURN_GAP) return null;
    }
    const turns = [...(turning ? [turn] : []), ...(was.turns ?? []).filter((t) => t > turn)];
    const poses = turning ? poseStartAt(was.poses, turn) : [...was.poses];
    if (!poses || turns.length > RENDER_LIMITS.stage.maxKeys) return null;
    const plain = facingFrom({ ...was, enter: { atMs: at, from: side }, poses, hops: hopsOn }, flip, turns);
    // Their head where the shot had it: they stand that much further over, and from the turn on as the shot had them.
    return headKept(o.dress?.([plain])[0] ?? plain, was, turn);
  };
  const upright = (was: StageActor): StageActor | null => {
    const at = was.enter.atMs;
    const arrive = at + ARRIVE_MS;
    const i = poseIndexAt(was.poses, at);
    const showing = was.poses[i]!;
    if (o.seated?.(showing.sprite) || ON_A_SEAT.test(poseKey(showing.sprite))) return null;
    const standing = o.stand?.(showing.sprite) ?? null;
    const later = was.poses.slice(i + 1);
    if (!standing || standing === showing.sprite || later.some((x) => x.atMs < arrive + MOVED_POSE_MS)) return null;
    const poses = [{ atMs: 0, sprite: standing }, { ...showing, atMs: arrive }, ...later];
    return poses.length > RENDER_LIMITS.stage.maxPoses ? null : { ...was, poses };
  };
  const fromTheCut = (was: StageActor): StageActor | null => {
    const plain = onFromTheCut(was);
    return headKept(o.dress?.([plain])[0] ?? plain, was, was.enter.atMs);
  };
  // Their poses, hops and turns until a time (KI-828): what the shot showed of them before they went.
  const until = (was: StageActor, at: number) => ({
    poses: was.poses.filter((x, k) => k === 0 || x.atMs < at),
    hops: was.hops.filter((t) => t < at),
    turns: (was.turns ?? []).filter((t) => t < at),
  });
  const walkOff = (was: StageActor, side: Side): StageActor | null => {
    const went = was.exit?.atMs;
    if (went === undefined) return null;
    // Going too near the shot's end for the walk: setting off as late as leaves room for it, where they do nothing
    // between then and when they went, and had arrived by then.
    const at = Math.min(went, sceneMs - LEAVE_MIN_MS);
    const arrived = was.enter.from === 'here' ? 0 : was.enter.atMs + ARRIVE_MS;
    if (at < went && (at <= arrived || was.poses.some((x, k) => k > 0 && x.atMs >= at && x.atMs < went) || (was.turns ?? []).some((t) => t >= at && t < went))) return null;
    const showing = was.poses[poseIndexAt(was.poses, at - 1)]!;
    const key = poseKey(showing.sprite);
    const sits = (showing.scale ?? o.poseScale?.(showing.sprite) ?? 1) < SEATED || SEATED_POSE.test(key) || !!o.seated?.(showing.sprite);
    // Low as they go: standing up as they set off, in a drawing of theirs (`stand`); on a seat, not at all.
    if (sits && (o.seated?.(showing.sprite) || ON_A_SEAT.test(key))) return null;
    const standing = sits ? (o.stand?.(showing.sprite) ?? null) : null;
    if (sits && (!standing || standing === showing.sprite)) return null;
    const kept = until(was, at);
    const flip = side === 'left';
    const turning = flip !== facingAt({ ...was, turns: kept.turns }, at);
    const up = [...kept.poses, ...(standing ? [{ atMs: at, sprite: standing }] : [])];
    const poses = turning ? poseStartAt(up, at) : up;
    const turns = [...kept.turns, ...(turning ? [at] : [])];
    if (!poses || poses.length > RENDER_LIMITS.stage.maxPoses || turns.length > RENDER_LIMITS.stage.maxKeys) return null;
    const plain = facingFrom({ ...was, poses, hops: kept.hops, exit: { atMs: at, to: side } }, !!was.flip, turns);
    return headKept(o.dress?.([plain])[0] ?? plain, was, Math.max(0, was.enter.atMs));
  };
  const toTheEnd = (was: StageActor): StageActor | null => {
    const at = was.exit?.atMs;
    if (at === undefined) return null;
    const { exit: _exit, ...rest } = was;
    const kept = until(was, at);
    const plain = facingFrom({ ...rest, poses: kept.poses, hops: kept.hops }, !!was.flip, kept.turns);
    return headKept(o.dress?.([plain])[0] ?? plain, was, Math.max(0, was.enter.atMs));
  };
  const pastNew = (c: StageActor, was: StageActor): boolean => !!o.past?.(c) && !o.past(was);
  const fits = (actors: readonly StageActor[], i: number, c: StageActor, was: StageActor): 1 | 2 | 3 | 4 => {
    const others = actors.filter((_, k) => k !== i);
    const newOff = walksOff(c) && (c.exit!.to !== was.exit?.to || c.exit!.atMs !== was.exit.atMs);
    if ((walksOn(c) && passedBy(c, others, 'on', look).length) || (newOff && passedBy(c, others, 'off', look).length) || others.some((b) => (crosses(b, c) && !crosses(b, was)) || (close(c, b) && !close(was, b)))) return 1;
    // Past a danger they keep away from, where they were not (KI-863): no way for them.
    if (pastNew(c, was)) return 1;
    if (o.clear && !o.clear(c, was)) return 2;
    for (let f = 0; f < frames; f++) {
      const ms = (f * 1000) / RENDER_LIMITS.fps;
      if (cutOffAt(p, c, ms, o.aspect) && !cutOffAt(p, was, ms, o.aspect)) return 3;
    }
    return o.ok && !o.ok({ ...p, actors: actors.map((b, k) => (k === i ? c : b)) }) ? 3 : 4;
  };
  return { low, walkOn, upright, fromTheCut, walkOff, toTheEnd, fits, pastNew };
}

// ── No one pops up from nothing (KI-827) ──────────────────────────────────────────────────────────────────────────

/**
 * No one pops up from nothing in a shot (KI-827): someone the continuity check finds growing in where they stand
 * (`pops`: continuity.ts popsIn, by their place in this shot's actors; not one out and back at a cut, walkBackOn's) comes
 * on another way where one holds, as walkBackOn's do: by a way clear of everyone and of what the shot keeps clear for
 * the narrator, cut off by the frame nowhere they were not, the shot as good in all else (comingOn's `fits`). Story 1 as
 * the system staged it had 57 people pop up so, 18 of them 300 ms or more into their shot (an entrance the
 * choreographer gave a word, or a walk on the builder took for passing someone), and its reviewers saw them appear from
 * nowhere.
 * - Within AT_THE_CUT_MS of the shot's start (`early`: timed by its first word), they are there from its first frame, as
 *   they come on (the cut is their entrance); else they walk on by the nearer side, else the other.
 * - Later, they walk on by the nearer side, else the other (one coming on too near their next change or the shot's end
 *   for the walk sets off as early as leaves room for it, from the cut at the soonest: KI-862); else they are there
 *   from the first frame. One of them stood here when the place's last shot ended (`returning`: the check's VANISH,
 *   gone at the cut and back): there from its first frame first, as early.
 * - Never there from the first frame where they would appear at the cut (`newAtCut`: the last shot of the place showed
 *   where they stand, without them), nor where a copy of them goes off before they come on (they would be drawn twice);
 *   never walking on seated, kneeling, crouching or lying (`low`): one kneeling, crouching or lying walks on standing
 *   and takes that pose as they arrive (comingOn's `upright`), one on a seat does not walk on.
 * - Where none of those holds for a hop of theirs during the walk on (KI-863: a flinch as they come on), they walk on as
 *   above hopping as they arrive instead, or not at all where that would run into another hop of theirs or their going.
 * - Last (KI-884), one new to the place with no way on where the narrator stepping aside would not give one (no way
 *   blocked only by his corner, or by the shot being as good in all else with it kept clear: KI-827's step aside) is
 *   there from the first frame where that holds as the rest do, and the cut into the shot dips through black, a move in
 *   time (`o.dipIn`; after shots of other places too, as KI-856 dips an owner's): `dips`, for the scene builder to
 *   set. Story 1 as production stages it had a review official seated at a desk pop up 26 ms after a straight cut in
 *   one office, and a helicopter crew member slumped in a seat 320 ms after a cutaway in the hangar.
 * Where none holds, they pop up as before, and a note says why.
 */
export function noPopIns(p: RenderStageParams, sceneMs: number, pops: readonly { index: number; early: boolean; newAtCut: boolean; returning?: boolean }[], o: ComeOnOpts): { params: RenderStageParams; notes: string[]; dips?: true } {
  const way = comingOn(p, sceneMs, o);
  const actors = [...p.actors];
  const said = { there: 0, on: 0, up: 0, dip: 0, stuck: 0, room: 0, blocked: 0, past: 0, corner: 0, worse: 0 };
  // The cut dips for one of them (KI-884): no one there from the first frame appears at it.
  let dipped = false;
  for (const pop of pops) {
    const was = actors[pop.index];
    const who = was ? personOf(was) : null;
    if (!was || who === null || was.enter.from !== 'none') continue;
    const at = was.enter.atMs;
    const low = way.low(was);
    const twin = actors.some((b, k) => k !== pop.index && personOf(b) === who && !!b.exit && b.exit.atMs <= at);
    const first: Side = was.x < 0.5 ? 'left' : 'right';
    // One low walks on standing and takes their pose as they arrive, where they have a drawing to stand in.
    const walker = low ? way.upright(was) : was;
    const walksBy = (hopsAside: boolean) => (walker ? [first, otherSide(first)].map((side) => ({ how: low ? ('up' as const) : ('on' as const), make: () => way.walkOn(walker, side, hopsAside) })) : []);
    const walks = walksBy(false);
    const newAtCut = pop.newAtCut && !dipped;
    const there = newAtCut || twin ? [] : [{ how: 'there' as const, make: () => way.fromTheCut(was) }];
    // Timed by the shot's first word, or there when the place's last shot ended: there from the cut first. Last, a walk
    // on with a hop of theirs during it put off to their arrival (KI-863).
    const tries = [...(pop.early || pop.returning ? [...there, ...walks] : [...walks, ...there]), ...walksBy(true)];
    // How far the best way got: 0 no room, 1 not clear of the people here, 2 not clear of the narrator's corner, 3 not as good in all else.
    let reached = 0;
    let past = false;
    let took: 'on' | 'up' | 'there' | 'dip' | null = null;
    for (const t of tries) {
      const c = t.make();
      if (!c) continue;
      const got = way.fits(actors, pop.index, c, was);
      reached = Math.max(reached, Math.min(got, 3));
      past ||= got === 1 && way.pastNew(c, was);
      if (got < 4) continue;
      actors[pop.index] = c;
      took = t.how;
      break;
    }
    // New to the place with no way on, where the narrator stepping aside would not give one: there from the first
    // frame, the cut dipping (KI-884).
    if (!took && newAtCut && !twin && o.dipIn && !(o.aside && reached >= 2)) {
      const c = way.fromTheCut(was);
      if (c && way.fits(actors, pop.index, c, was) === 4) {
        actors[pop.index] = c;
        took = 'dip';
        dipped = true;
      }
    }
    if (took) said[took]++;
    else if (!tries.length) said.stuck++;
    else said[reached === 1 && past ? 'past' : (['room', 'blocked', 'corner', 'worse'] as const)[reached]!]++;
  }
  const gave = (n: number, why: string) => (n ? [`${n} person(s) still pop up from nothing where they stand: ${why} (KI-827)`] : []);
  const notes = [
    ...(said.there ? [`${said.there} person(s) there from the first frame rather than pop up from nothing where they stand (KI-827)`] : []),
    ...(said.on ? [`${said.on} person(s) walk on rather than pop up from nothing where they stand (KI-827)`] : []),
    ...(said.up ? [`${said.up} person(s) walk on standing and kneel, crouch or lie as they arrive rather than pop up from nothing where they stand (KI-827)`] : []),
    ...(said.dip ? [`${said.dip} person(s) new to the place with no other way on there from the first frame, the cut into the shot dipping through black, a move in time, rather than pop up from nothing where they stand (KI-884)`] : []),
    ...gave(said.stuck, 'seated, or low with no standing drawing to walk on in or no room to take the pose after, and being there from the first frame would have them appear at the cut or drawn twice'),
    ...gave(said.room, "no room to walk on before their next change of pose, turn or walk off, or the shot's end, nor to be there from the first frame"),
    ...gave(said.blocked, 'no way on clear of the people here'),
    ...gave(said.past, PAST_ON),
    ...gave(said.corner, "no way on clear of the narrator's corner"),
    ...gave(said.worse, 'coming on another way would not have been as good in all else'),
  ];
  return said.there || said.on || said.up || said.dip ? { params: { ...p, actors }, notes, ...(dipped ? { dips: true as const } : {}) } : { params: p, notes };
}

// ── No one shrinks away to nothing (KI-828) ───────────────────────────────────────────────────────────────────────

/**
 * No one shrinks away to nothing in a shot (KI-828): someone the continuity check finds going off where they stand
 * before the shot ends (`aways`: continuity.ts popsAway, by their place in this shot's actors) goes another way where
 * one holds, as noPopIns's come on: by a way clear of everyone and of what the shot keeps clear for the narrator, cut
 * off by the frame nowhere they were not, the shot as good in all else (comingOn's `fits`). Story 1 as the system
 * staged it had 11 people shrink away so, 10 of them in the middle of their shot: walks off the builder took for
 * passing someone or the narrator's corner (waysClear), and its reviewers saw them vanish.
 * - They walk off by the nearer side, else the other (comingOn's `walkOff`: turning to the way they go, one kneeling,
 *   crouching or lying standing up as they set off); else they stay to the shot's end where they stood (`toTheEnd`).
 * - Within AT_THE_CUT_MS of the shot's end (`late`), they stay to its end first (the cut is their exit), then walk off.
 * - Never staying to the end where the cut to the place's next shot would flag them (`flaggedAtCut`: vanishing at it,
 *   where it shows where they stand without them; or moved, resized, re-posed or turned round across it, where it
 *   opens on them otherwise), nor where a copy of them comes on after they go (they would be drawn twice); never
 *   walking off from a seat (it would go with them).
 * - Last (KI-884), one with no way off where the narrator stepping aside would not give one (as noPopIns's) and who
 *   would be flagged at that cut stays to the shot's end where that holds as the rest do, and the cut to the place's
 *   next shot dips through black, a move in time (`o.dipOut`): `dips`, for the scene builder to set.
 * Where none holds, they shrink away as before, and a note says why.
 */
export function noPopAways(p: RenderStageParams, sceneMs: number, aways: readonly { index: number; late: boolean; flaggedAtCut: boolean }[], o: ComeOnOpts): { params: RenderStageParams; notes: string[]; dips?: true } {
  const way = comingOn(p, sceneMs, o);
  const actors = [...p.actors];
  const said = { off: 0, up: 0, stay: 0, dip: 0, room: 0, blocked: 0, past: 0, corner: 0, worse: 0 };
  // The cut to the place's next shot dips for one of them (KI-884): no one there to the end is flagged at it.
  let dipped = false;
  for (const away of aways) {
    const was = actors[away.index];
    const who = was ? personOf(was) : null;
    if (!was || who === null || was.exit?.to !== 'none') continue;
    const at = was.exit.atMs;
    const twin = actors.some((b, k) => k !== away.index && personOf(b) === who && b.enter.atMs >= at && b.enter.atMs < sceneMs);
    const showing = was.poses[poseIndexAt(was.poses, at - 1)]!;
    const first: Side = was.x < 0.5 ? 'left' : 'right';
    const walks = [first, otherSide(first)].map((side) => ({ how: 'off' as const, make: () => way.walkOff(was, side) }));
    const flagged = away.flaggedAtCut && !dipped;
    const stay = flagged || twin ? [] : [{ how: 'stay' as const, make: () => way.toTheEnd(was) }];
    // Going as the shot ends: there to its end first.
    const tries = away.late ? [...stay, ...walks] : [...walks, ...stay];
    // How far the best way got: 0 no room, 1 not clear of the people here, 2 not clear of the narrator's corner, 3 not as good in all else.
    let reached = 0;
    let past = false;
    let took: 'off' | 'up' | 'stay' | 'dip' | null = null;
    for (const t of tries) {
      const c = t.make();
      if (!c) continue;
      const got = way.fits(actors, away.index, c, was);
      reached = Math.max(reached, Math.min(got, 3));
      past ||= got === 1 && way.pastNew(c, was);
      if (got < 4) continue;
      actors[away.index] = c;
      took = t.how === 'off' && c.poses[poseIndexAt(c.poses, at)]!.sprite !== showing.sprite ? 'up' : t.how;
      break;
    }
    // No way off where his stepping aside would not give one: there to the end, the next cut dipping (KI-884).
    if (!took && flagged && !twin && o.dipOut && !(o.aside && reached >= 2)) {
      const c = way.toTheEnd(was);
      if (c && way.fits(actors, away.index, c, was) === 4) {
        actors[away.index] = c;
        took = 'dip';
        dipped = true;
      }
    }
    if (took) said[took]++;
    else said[reached === 1 && past ? 'past' : (['room', 'blocked', 'corner', 'worse'] as const)[reached]!]++;
  }
  const gave = (n: number, why: string) => (n ? [`${n} person(s) still shrink away to nothing where they stand: ${why} (KI-828)`] : []);
  const notes = [
    ...(said.off ? [`${said.off} person(s) walk off rather than shrink away to nothing where they stand (KI-828)`] : []),
    ...(said.up ? [`${said.up} person(s) stand up and walk off rather than shrink away to nothing where they stand (KI-828)`] : []),
    ...(said.stay ? [`${said.stay} person(s) stay to the end of the shot rather than shrink away to nothing where they stand (KI-828)`] : []),
    ...(said.dip ? [`${said.dip} person(s) with no other way off stay to the end of the shot, the cut to the place's next shot dipping through black, a move in time, rather than shrink away to nothing where they stand (KI-884)`] : []),
    ...gave(said.room, "no room to walk off before the shot's end (or on a seat, or no standing drawing to walk off in), nor to stay to its end (the cut after would flag them, or they would be drawn twice)"),
    ...gave(said.blocked, 'no way off clear of the people here'),
    ...gave(said.past, 'no way off clear of the people here and of a danger they keep away from'),
    ...gave(said.corner, "no way off clear of the narrator's corner"),
    ...gave(said.worse, 'going another way would not have been as good in all else'),
  ];
  return said.off || said.up || said.stay || said.dip ? { params: { ...p, actors }, notes, ...(dipped ? { dips: true as const } : {}) } : { params: p, notes };
}

/**
 * The walk-offs leaveBeforeCut added (`picked`: their actors' ids) go by the side picked again where everyone now
 * stands (KI-772): it picks the side before the spacing, which can then move someone past the people on that side.
 * Render 4's newspaper reader, spaced to the left of two robbers in SH064, walked off right through both of them, and
 * two people walking off together in SH022, swapped by the spacing, each walked through the other. A side the
 * choreographer chose stays as it is.
 */
export function walkOffSides(p: RenderStageParams, picked: ReadonlySet<string>): { params: RenderStageParams; notes: string[] } {
  let turned = 0;
  const actors = p.actors.map((a) => {
    const exit = a.exit;
    if (!picked.has(a.id) || !exit || (exit.to !== 'left' && exit.to !== 'right')) return a;
    const to = sideOut(a, p.actors, exit.atMs);
    if (to === exit.to) return a;
    turned += 1;
    return { ...a, exit: { atMs: exit.atMs, to } };
  });
  if (!turned) return { params: p, notes: [] };
  return { params: { ...p, actors }, notes: [`${turned} person(s) walk off by the other side: fewer people in the way (else the nearer) where everyone now stands (KI-772)`] };
}

// ── No one comes on or goes off through someone (KI-749) ──────────────────────────────────────────────────────────

/** Two drawings are at one height in the picture when they overlap up and down by more than this share of the shorter. */
const ONE_HEIGHT = 0.2;
/** A walk passes someone when it overlaps their drawing by more than this share of the narrower, beyond what the two overlap standing. */
const PASSES = 0.2;

type Side = 'left' | 'right';
const otherSide = (side: Side): Side => (side === 'left' ? 'right' : 'left');

/** How tall a person's drawing is at a time: their height at the pose then showing (a seated pose is drawn smaller). */
const drawnTall = (a: StageActor, ms: number): number => a.height * (a.poses[poseIndexAt(a.poses, ms)]!.scale ?? 1);

/** Whether two people's drawings are at one height in the picture at a time (people on two floors of a set are not). */
function atOneHeight(a: StageActor, o: StageActor, ms: number): boolean {
  const [ha, ho] = [drawnTall(a, ms), drawnTall(o, ms)];
  return Math.min(a.y, o.y) - Math.max(a.y - ha, o.y - ho) > ONE_HEIGHT * Math.min(ha, ho);
}

/**
 * Where a person's drawing is across the frame at a time, standing at their spot: its middle (the pose moved sideways
 * to keep the head in place, KI-735, mirrored the way they face then) and half its width (the pose's own shape where
 * the picture is known, else a standing figure's), shares of the frame's width.
 */
function standingSpan(a: StageActor, ms: number, aspect: SpriteAspect | undefined): { mid: number; half: number } {
  const pose = a.poses[poseIndexAt(a.poses, ms)]!;
  const shape = aspect?.(pose.sprite);
  const half = shape ? (a.height * shape * (pose.scale ?? 1)) / FRAME_ASPECT / 2 : halfWidth(a);
  return { mid: a.x + poseShiftOf(pose, a.height, facingAt(a, ms)) / FRAME_ASPECT, half };
}

/** How far two drawings overlap across the frame, as much of it as shows between `from` and `to` (shares of its width). */
const overlapOf = (p: { mid: number; half: number }, q: { mid: number; half: number }, from = -Infinity, to = Infinity) =>
  Math.max(0, Math.min(p.mid + p.half, q.mid + q.half, to) - Math.max(p.mid - p.half, q.mid - q.half, from));

/**
 * Whom someone's walk on from a side (`way` 'on') or off by one ('off') passes (KI-749): a person at one height with
 * them in the picture whose drawing theirs overlaps, frame by frame as the stage draws the two (actorMotionAt: each
 * walk, pop and shrink on its spring, the other's as well), by more than PASSES of the narrower beyond what the two
 * overlap standing at their spots, inside the frame (the camera is not final when this is decided, and may show any of
 * it; story 1's final cameras showed every such pass the frame did), or crossing their middle from one frame to the
 * next. A walk is one drawing sliding over or under whoever is on its way; two walking off by one side together slide
 * to one place beyond the frame's edge, the one behind into the one ahead.
 */
export function passedBy(a: StageActor, all: readonly StageActor[], way: 'on' | 'off', o: { motion: StageMotion; aspect?: SpriteAspect }): StageActor[] {
  return all.filter((b) => passes(a, b, way, o));
}

/** Whether someone's walk on or off passes one other person (passedBy). */
function passes(a: StageActor, b: StageActor, way: 'on' | 'off', o: { motion: StageMotion; aspect?: SpriteAspect }): boolean {
  const fps = RENDER_LIMITS.fps;
  const startMs = way === 'on' ? a.enter.atMs : (a.exit?.atMs ?? 0);
  if (b === a || b.id === a.id || !atOneHeight(a, b, startMs)) return false;
  const start = Math.round((startMs * fps) / 1000);
  const last = start + Math.ceil(fps * EXIT_DRAWN_SEC);
  const [sa, sb] = [standingSpan(a, startMs, o.aspect), standingSpan(b, startMs, o.aspect)];
  const allowed = overlapOf(sa, sb) + PASSES * 2 * Math.min(sa.half, sb.half);
  let before: { a: { mid: number; half: number }; b: { mid: number; half: number } } | null = null;
  for (let f = start; f <= last; f++) {
    const [ma, mb] = [actorMotionAt(a, f, fps, o.motion, FRAME_ASPECT, 1), actorMotionAt(b, f, fps, o.motion, FRAME_ASPECT, 1)];
    if (!ma || !mb) {
      before = null;
      continue;
    }
    const pa = { mid: sa.mid + ma.dx / FRAME_ASPECT, half: sa.half * ma.scale };
    const pb = { mid: sb.mid + mb.dx / FRAME_ASPECT, half: sb.half * mb.scale };
    if (overlapOf(pa, pb, 0, 1) > allowed + 1e-9) return true;
    // A walk can move further from one frame to the next than two narrow drawings are wide (story 1 rebuilt: a staff
    // member walking off past the reader in SH063, drawn a thirtieth of the frame wide): one whose middle crosses the
    // other's between two frames passes over or under it all the same, where they cross inside the frame.
    const [was, now] = [before ? before.a.mid - before.b.mid : 0, pa.mid - pb.mid];
    if (before && was * now < 0) {
      const at = before.a.mid + (pa.mid - before.a.mid) * (was / (was - now));
      const crossed = overlapOf({ mid: at, half: Math.min(before.a.half, pa.half) }, { mid: at, half: Math.min(before.b.half, pb.half) }, 0, 1);
      if (crossed > allowed + 1e-9) return true;
    }
    before = { a: pa, b: pb };
  }
  return false;
}

/**
 * Whom someone's walk across the floor passes (KI-844): as passedBy has a walk on or off pass someone, frame by frame
 * from setting off to stopping, beyond what the two overlap where the walk starts or ends (where they stand, the
 * spacing's to judge). A walk across is one drawing sliding over or under whoever stands on its way.
 */
export function passedAcross(a: StageActor, all: readonly StageActor[], o: { motion: StageMotion; aspect?: SpriteAspect }): StageActor[] {
  const walk = a.walk;
  if (!walk) return [];
  const fps = RENDER_LIMITS.fps;
  const [first, last] = [Math.floor((walk.atMs * fps) / 1000), Math.ceil(((walk.atMs + walk.ms) * fps) / 1000)];
  const drawnAt = (q: StageActor, f: number) => {
    const m = actorMotionAt(q, f, fps, o.motion, FRAME_ASPECT, 1);
    if (!m) return null;
    const s = standingSpan(q, (f * 1000) / fps, o.aspect);
    return { mid: s.mid + m.dx / FRAME_ASPECT, half: s.half * m.scale };
  };
  return all.filter((b) => {
    if (b === a || b.id === a.id || !atOneHeight(a, b, walk.atMs)) return false;
    const ends = [first, last].map((f) => [drawnAt(a, f), drawnAt(b, f)] as const);
    const allowed = Math.max(0, ...ends.map(([u, v]) => (u && v ? overlapOf(u, v) + PASSES * 2 * Math.min(u.half, v.half) : 0)));
    let before: { a: { mid: number; half: number }; b: { mid: number; half: number } } | null = null;
    for (let f = first; f <= last; f++) {
      const [pa, pb] = [drawnAt(a, f), drawnAt(b, f)];
      if (!pa || !pb) {
        before = null;
        continue;
      }
      if (overlapOf(pa, pb, 0, 1) > allowed + 1e-9) return true;
      const [was, now] = [before ? before.a.mid - before.b.mid : 0, pa.mid - pb.mid];
      if (before && was * now < 0) {
        const at = before.a.mid + (pa.mid - before.a.mid) * (was / (was - now));
        const crossed = overlapOf({ mid: at, half: Math.min(before.a.half, pa.half) }, { mid: at, half: Math.min(before.b.half, pb.half) }, 0, 1);
        if (crossed > allowed + 1e-9) return true;
      }
      before = { a: pa, b: pb };
    }
    return false;
  });
}

/**
 * No one comes on or goes off through someone (KI-749). A walk on or off is one drawing sliding between the frame's
 * edge and the walker's spot, over or under whoever stands on the way: render 4's young officer going off to the right
 * slid behind the man beside him, his legs showing between the other man's for a few frames (extra legs), and story 1
 * rebuilt had 12 of its 46 walks off (four of them two people walking off together) and 5 of its 19 walks on pass
 * someone. Someone whose walk on or off passes someone (passedBy) comes on or goes off where they stand instead, as
 * most people already come on (a pop: they grow in or shrink away); a walk off the build added before a cut (`picked`:
 * leaveBeforeCut's, its side picked by the build) goes by the other side where that walk passes no one. A side the
 * choreographer chose is not turned round: it may lead to a door or a vehicle the set paints there (doors are not read
 * yet, KI-727). A change can put someone in another's way (one shrinking away where they stand no longer leads the way
 * off), so the people are looked at again until none is.
 *
 * Nor past the narrator (KI-814, `past`: whether a walk on or off as it stands would pass what the shot keeps clear for
 * him, his corner or the room for his presenter beat): he is drawn over the stage, and a walk by his side slides behind
 * him, the walker's head and shoulders showing over and beside him. Story 1 rebuilt walked 18 people on or off past
 * him in the shots he is on in, and 4 in shots he is not (where he is on is planned later: the corner is kept clear in
 * every shot). Such a walk is a pop where they stand too, or, built, goes by the other side where that is clear of
 * everyone and of him.
 */
export function waysClear(p: RenderStageParams, o: { motion: StageMotion; aspect?: SpriteAspect; picked?: ReadonlySet<string>; past?: (a: StageActor, way: 'on' | 'off') => boolean }): { params: RenderStageParams; notes: string[] } {
  const picked = o.picked ?? new Set<string>();
  const look = { motion: o.motion, ...(o.aspect ? { aspect: o.aspect } : {}) };
  let actors = p.actors;
  const why = new Map<string, string>();
  const turned = new Set<string>();
  const names = (os: readonly StageActor[]) => os.map((x) => x.id).join(', ');
  // Why a way is not taken: through whom, and past the narrator; which KIs say so.
  const tags = new Set<string>();
  const through = (way: readonly StageActor[], behind: boolean): string => {
    if (way.length) tags.add('KI-749');
    if (behind) tags.add('KI-814');
    return [way.length ? `through ${names(way)}` : null, behind ? "past the narrator's corner" : null].filter((x) => x !== null).join(' and ');
  };
  const past = (a: StageActor, way: 'on' | 'off') => !!o.past?.(a, way);
  // Each person changes at most three times (a walk off turned, then where they stand; a walk on): rounds enough for all.
  for (let round = 0; round <= p.actors.length * 3; round++) {
    const now = actors;
    let changed = false;
    const moved = now.map((a) => {
      let next = a;
      const exit = a.exit;
      if (exit && (exit.to === 'left' || exit.to === 'right')) {
        const way = passedBy(a, now, 'off', look);
        const behind = past(a, 'off');
        if (way.length || behind) {
          const other = otherSide(exit.to);
          const there = { ...a, exit: { atMs: exit.atMs, to: other } };
          const turn = picked.has(a.id) && !turned.has(a.id) && !passedBy(there, now, 'off', look).length && !past(there, 'off');
          if (turn) turned.add(a.id);
          const not = through(way, behind);
          why.set(`${a.id} off`, turn ? `${a.id} walks off to the ${other}, not the ${exit.to} ${not}` : `${a.id} goes off where they stand rather than walk off to the ${exit.to} ${not}`);
          next = { ...next, exit: { atMs: exit.atMs, to: turn ? other : 'none' } };
        }
      }
      const enter = a.enter;
      if (enter.from === 'left' || enter.from === 'right') {
        const way = passedBy(a, now, 'on', look);
        const behind = past(a, 'on');
        if (way.length || behind) {
          why.set(`${a.id} on`, `${a.id} comes on where they stand rather than walk on from the ${enter.from} ${through(way, behind)}`);
          next = { ...next, enter: { atMs: enter.atMs, from: 'none' } };
        }
      }
      if (next !== a) changed = true;
      return next;
    });
    if (!changed) break;
    actors = moved;
  }
  if (actors === p.actors) return { params: p, notes: [] };
  return { params: { ...p, actors }, notes: [`${[...why.values()].join('; ')} (${[...tags].sort().join(', ')})`] };
}

/**
 * Which way each person faced in a place when the story last left it (person → for each copy of their drawing, left to
 * right, its spot and whether it was mirrored: one for a person drawn once).
 */
export type Facing = ReadonlyMap<string, readonly { x: number; flip: boolean }[]>;

/**
 * The place's facings after a scene: everyone in it the way they face at its end (every copy of a person drawn more
 * than once, KI-767), the people not in it as they were.
 */
export function facingAfter(p: RenderStageParams, before: Facing | undefined): Facing {
  const next = new Map(before ?? []);
  for (const [who, as] of copiesOf(p)) next.set(who, as.map((a) => ({ x: a.x, flip: facingAt(a, Number.POSITIVE_INFINITY) })));
  return next;
}

/** An actor facing a way from its first frame (mirrored or not), with these turns (none: no turns). */
function facingFrom(a: StageActor, flip: boolean, turns: readonly number[]): StageActor {
  const { flip: _flip, turns: _turns, ...rest } = a;
  return { ...rest, ...(flip ? { flip: true } : {}), ...(turns.length ? { turns: [...turns] } : {}) };
}

/**
 * Whoever is already standing here at the cut (`held`: heldAtCut) faces the way they faced when the story last left
 * the place (KI-740): the plan faces each person by where they stand in the group, so someone coming on beside them
 * turned them round at the cut. faceTheAction turns them to the group a moment later. Each copy of a person drawn more
 * than once faces the way the copy it is faced (copiesMatched, KI-767).
 */
export function keepFacing(p: RenderStageParams, held: ReadonlySet<string>, before: Facing | undefined): { params: RenderStageParams; notes: string[] } {
  if (!held.size || !before?.size) return { params: p, notes: [] };
  let kept = 0;
  const match = copiesMatched(p, before);
  const actors = p.actors.map((a) => {
    const who = held.has(a.id) ? personOf(a) : null;
    const j = match.get(a.id);
    const was = who === null || j === undefined ? undefined : before.get(who)![j]!.flip;
    if (was === undefined || was === facingAt(a, 0)) return a;
    kept += 1;
    return facingFrom(a, was, a.turns ?? []);
  });
  return kept ? { params: { ...p, actors }, notes: [`${kept} person(s) face the way they faced when the story last left this place`] } : { params: p, notes: [] };
}

// ── A person's size in a place (KI-763) ─────────────────────────────────────────────────────────────────────────────

/** How tall each person is drawn in a place (person → their height, a share of the frame's), as the story last left it. */
export type Sizing = ReadonlyMap<string, number>;

/** Two heights closer than this are one (the staging rounds them to three places). */
const SAME_HEIGHT = 0.0005;

/**
 * The heights people end a scene at, added to what their place remembered (KI-763). A person drawn twice at two
 * heights is forgotten: which is whose cannot be told.
 */
export function sizingAfter(p: RenderStageParams, before: Sizing | undefined): Sizing {
  const next = new Map(before ?? []);
  const heights = new Map<string, number[]>();
  for (const a of p.actors) {
    const who = personOf(a);
    if (who !== null) heights.set(who, [...(heights.get(who) ?? []), a.height]);
  }
  for (const [who, hs] of heights) {
    if (hs.every((h) => Math.abs(h - hs[0]!) < SAME_HEIGHT)) next.set(who, hs[0]!);
    else next.delete(who);
  }
  return next;
}

/**
 * Whoever was seen in this place before is drawn at the height they had there (KI-763), and whoever is new to it is
 * scaled as the people kept were (the median of their changes), within the staging rules' heights unless staged outside
 * them (a size gag): everyone stands on one floor line, so a height is a size, not a distance, and someone drawn taller
 * at a cut back to the place grew. The staging sets each shot's heights alone; story 1's render 4 changed 11 of the 48
 * people standing through a cut within one place, by up to 19%. Every copy of a person drawn twice takes their height.
 * Unknown places change nothing.
 */
export function keepSizes(p: RenderStageParams, before: Sizing | undefined): { params: RenderStageParams; notes: string[] } {
  if (!before?.size) return { params: p, notes: [] };
  const known = (a: StageActor): number | undefined => {
    const who = personOf(a);
    return who === null ? undefined : before.get(who);
  };
  const changes = p.actors.flatMap((a) => {
    const h = known(a);
    return h === undefined ? [] : [h / a.height];
  });
  if (!changes.length) return { params: p, notes: [] };
  const sorted = [...changes].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  const scale = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  let kept = 0;
  let scaled = 0;
  const actors = p.actors.map((a) => {
    const h = known(a);
    const height = h ?? Math.min(Math.max(a.height, ACTOR_HEIGHT.max), Math.max(Math.min(a.height, ACTOR_HEIGHT.min), Math.round(a.height * scale * 1000) / 1000));
    if (Math.abs(height - a.height) < SAME_HEIGHT) return a;
    if (h === undefined) scaled++;
    else kept++;
    return { ...a, height };
  });
  if (!kept && !scaled) return { params: p, notes: [] };
  const notes = [`${kept + scaled} person(s) drawn at their size in this place${kept ? `: ${kept} as tall as they were here before` : ''}${scaled ? `${kept ? ', ' : ': '}${scaled} new to it scaled with them` : ''} (KI-763)`];
  return { params: { ...p, actors }, notes };
}

// ── Room for the poses to come (KI-764) ─────────────────────────────────────────────────────────────────────────────

/**
 * The poses each person of a scene takes in the later shots of its place while they stay there (actor id → poses,
 * KI-764), for the spacing: a place's people keep their spots at its cuts (keepBlocking), so a spot is chosen once,
 * with room for every pose they take there. Laid out shot by shot, a wider pose a few shots on (a judge nodding, an
 * officer sliding a paper across a desk) spread people who stood still across the cut: they jumped. `after` is the
 * scenes after this one, in order (null: not a stage scene); the shots of other places between are cutaways, which
 * forget no one. A person not in a later shot of the place is followed one shot of it further, no more (KI-819): the
 * place keeps their spot, and someone the shot without them leaves standing there stays through it where the shot
 * after has them back where they stand (build.ts, KI-811), so that shot must not move them; one longer away walks off
 * and may come back anywhere. Each copy of a person drawn more than once is followed by where it stands, as the place
 * keeps it (copiesMatched, KI-767).
 *
 * With `headAt` (KI-819), each pose's sideways move is from the person's head in its shot, not from where they stand
 * there: a cut within the place keeps their head where it was (keepBlocking), and where they stand under it follows
 * the pose they come on in, so a later pose is drawn about the head they have here. Measured about where they stood
 * in its own shot, a later pose moved to keep a head off its picture's middle was given no room here, and the later
 * shot moved them: story 1's stress runs moved a clerk 4% of the frame at a cut, into the narrator's corner's room.
 * The head they leave a later shot with is the one the shot after keeps: where a shot changes it (one that opens on
 * someone lying, whose head is not measured, has it move as they get up), the poses after are drawn about the moved
 * head. With `headAt`, each later pose's `dx` is where its middle is drawn from the head here, as a pose's own move
 * is: a share of the height, toward the way they face at the end of this shot (someone already here: as the shot
 * faces them now, as the spacing measures them; someone new: as the staging will face them, so that turned round here
 * they have all of it mirrored). Reckoned as far from the head either way, and the head as far from where they stand
 * either way, a pose drawn later where it is drawn here was given room twice over: story 1's seated colleague in the
 * newsroom, seated in the same drawing in the shots after, was given 3% of the frame more each side, and was stood in
 * a desk.
 *
 * Each later pose is faced the way the staging will face them in its shot (`rule`: faceTheAction, which turns people
 * after the spacing, so the plan's facing is not it): someone still standing there at its cut opens it facing the way
 * they faced as the shot before ended, and turns to its group a moment in, keeping the head (KI-735). A pose shown
 * across such a turn is drawn both ways round about its head, and one after it the way they face from it: render 4's
 * officer, facing the group in the place's first shot and turning to the reader in the next, needed room here on his
 * other side.
 */
export function posesAhead(p: RenderStageParams, after: readonly (RenderStageParams | null)[], headAt?: HeadPlace, rule: FacingRule = {}): Map<string, StagePose[]> {
  const out = new Map<string, StagePose[]>();
  const place = placeOfSet(p.set);
  if (!place) return out;
  // Each person's copies followed (left to right): the spot each keeps, and the actor of this scene it is.
  // With `headAt`, how far the head has moved from the one they have here (`drift`, a share of the frame's width, to
  // the right); the way the staging will have them face as the shot followed ends (`face`, true: mirrored), and
  // whether they are still standing there at its end (`stays`); and the way each later pose's `dx` is reckoned toward
  // (`ref`: mirrored).
  type Followed = { x: number; id: string; drift: number; face: boolean; stays: boolean; ref: boolean };
  const until = (ms: number | undefined) => (ms ?? Number.POSITIVE_INFINITY) - TURN_GAP;
  const endOf = (f: { start: boolean; turns: readonly { to: boolean }[] }) => (f.turns.length ? f.turns[f.turns.length - 1]!.to : f.start);
  let follow = new Map<string, Followed[]>();
  for (const [who, as] of copiesOf(p)) {
    follow.set(
      who,
      as.map((a) => {
        const held = !!rule.held?.has(a.id);
        const face = endOf(facedBy(a, p.actors, held, rule.seated, until(rule.sceneMs)));
        // Someone already standing here keeps their head where it is, the spacing measuring them as they face now;
        // someone new, as the staging will face them here (the spacing measures them both ways round).
        return { x: a.x, id: a.id, drift: 0, face, stays: !a.exit, ref: held ? facingAt(a, Number.POSITIVE_INFINITY) : face };
      }),
    );
  }
  // Those the last shot of the place followed did not have, followed one shot further (KI-819).
  let away = new Map<string, Followed[]>();
  for (const [k, q] of after.entries()) {
    if (!follow.size && !away.size) break;
    if (!q || placeOfSet(q.set) !== place) continue;
    const both = new Map([...away, ...follow]);
    const match = copiesMatched(q, both);
    const next = new Map<string, Followed[]>();
    for (const a of [...q.actors].sort((s, t) => s.x - t.x)) {
      const who = personOf(a);
      const j = match.get(a.id);
      if (who === null || j === undefined) continue;
      const copy = both.get(who)![j]!;
      if (!headAt) {
        out.set(copy.id, [...(out.get(copy.id) ?? []), ...a.poses]);
        next.set(who, [...(next.get(who) ?? []), copy]);
        continue;
      }
      // The way the staging will face them in that shot (faceTheAction): someone still standing here at its cut opens
      // it the way they faced as the shot before ended, and turns to its group (keeping the head, KI-735).
      const held = follow.has(who) && copy.stays;
      const opened = held ? facingFrom(a, copy.face, []) : a;
      const faced = facedBy(opened, q.actors.map((o) => (o === a ? opened : o)), held, rule.seated, until(rule.lengths?.[k]));
      const staged = facingFrom(a, faced.start, faced.turns.map((t) => t.atMs));
      // The head in that shot (each of its poses keeps it where its first pose has it), from where they stand there;
      // where each pose's middle is drawn from it, and so from the head here (moved by the shots between: `drift`),
      // the way they face in it, toward `ref`: a pose shown both sides of a turn, both ways round about its head.
      const facing = (ms: number) => ({ height: a.height, flip: facingAt(a, ms) });
      const first = a.poses[0];
      const last = a.poses[a.poses.length - 1];
      const head = first ? headAt(facing(first.atMs), first) : 0;
      const toward = (copy.ref ? -1 : 1) * (FRAME_ASPECT / a.height);
      const poses = a.poses.flatMap((q, i) => {
        const drawn = facing(q.atMs);
        // As the plan faces them: the pose's head from the shot's first, and its middle from its head.
        const moved = headAt(drawn, q) - head;
        const own = poseShift(drawn, q) - headAt(drawn, q);
        const end = a.poses[i + 1]?.atMs ?? Number.POSITIVE_INFINITY;
        const at = facingAt(staged, q.atMs);
        const ways = [...new Set([at, ...faced.turns.filter((t) => t.atMs > q.atMs && t.atMs < end).map((t) => t.to)])];
        const sign = (way: boolean) => (way === drawn.flip ? 1 : -1);
        return ways.map((way) => ({ ...q, dx: toward * (sign(at) * moved + sign(way) * own + copy.drift) }));
      });
      out.set(copy.id, [...(out.get(copy.id) ?? []), ...poses]);
      const face = facingAt(staged, Number.POSITIVE_INFINITY);
      const left = last ? (face === facing(Number.POSITIVE_INFINITY).flip ? 1 : -1) * (headAt(facing(Number.POSITIVE_INFINITY), last) - head) : 0;
      next.set(who, [...(next.get(who) ?? []), { ...copy, drift: copy.drift + left, face, stays: !a.exit }]);
    }
    away = new Map([...follow].filter(([who]) => !q.actors.some((a) => personOf(a) === who)));
    follow = next;
  }
  return out;
}

/** What posesAhead needs to face people in the place's later shots as faceTheAction will (KI-819). */
export type FacingRule = {
  /** Who is already standing here at this shot's cut (heldAtCut). */
  held?: ReadonlySet<string>;
  /** Whether a drawing shows its person seated (someone seated all through a shot is not turned round in it). */
  seated?: (sprite: string) => boolean;
  /** This shot's length, and each later scene's (with `after`), in ms. */
  sceneMs?: number;
  lengths?: readonly number[];
};

// ── The pose kept at a cut (KI-762) ────────────────────────────────────────────────────────────────────────────────

/**
 * Each person's last pose in a place, as the story last left it (person → for each copy of their drawing, left to
 * right, its spot and the picture of its last pose: one for a person drawn once).
 */
export type Posing = ReadonlyMap<string, readonly { x: number; sprite: string }[]>;

/**
 * The poses people end a scene in, added to what their place remembered (KI-762): every copy of a person drawn more
 * than once, by where it stands (KI-767).
 */
export function posingAfter(p: RenderStageParams, before: Posing | undefined): Posing {
  const next = new Map(before ?? []);
  for (const [who, as] of copiesOf(p)) next.set(who, as.map((a) => ({ x: a.x, sprite: a.poses[a.poses.length - 1]!.sprite })));
  return next;
}

/** The least time a pose moved after the cut (see keepPosing) shows before the person's next pose. */
const MOVED_POSE_MS = STAGE_MOTION.snapMs / 2;

/**
 * Whoever is already standing here at the cut (`held`: heldAtCut) comes on in the pose they were last seen in here
 * (KI-762), not in their drawing's base pose: the plan's placeholder until a shot's first pose, it stood a seated judge
 * up for the opening frames of the next shot of the court, and back down a moment later. A pose of their own that this
 * shot opens them on follows a snap's time after the cut (`STAGE_MOTION.snapMs`), where their next pose leaves room: a
 * change seen happening rather than a jump at the cut. Their opening poses are folded first (posesFolded, KI-761):
 * they are on from the cut. Each copy of a person drawn more than once comes on in the pose of the copy it is
 * (copiesMatched, KI-767). Someone the shot staged to come on later (`cues`: alreadyHere) takes the pose they come on in
 * when the shot has them come on, where that is later still (KI-818): a beat the choreographer timed by a word (story 1's
 * officer pushing the door at 1.75 s came 0.4 s after the cut, and its masked man stood up 2 s before his hop).
 */
export function keepPosing(
  p: RenderStageParams,
  held: ReadonlySet<string>,
  before: Posing | undefined,
  seated?: (sprite: string) => boolean,
  cues: ReadonlyMap<string, number> = new Map(),
): { params: RenderStageParams; notes: string[] } {
  if (!held.size) return { params: p, notes: [] };
  let kept = 0;
  let moved = 0;
  let cued = 0;
  let changed = false;
  const match = copiesMatched(p, before);
  const actors = p.actors.map((a) => {
    if (!held.has(a.id)) return a;
    const poses = posesFolded(a.poses, 0);
    const out = (next: StagePose[]) => {
      changed = true;
      return { ...a, poses: next };
    };
    const folded = () => (poses.length === a.poses.length ? a : out(poses));
    const who = personOf(a);
    const j = match.get(a.id);
    const last = who === null || j === undefined ? undefined : before!.get(who)![j]!.sprite;
    const [first, next] = poses as [StagePose, StagePose | undefined];
    if (!last || first.sprite === last) return folded();
    // Seated then and standing now, or the other way round: they stood up or sat down while the story was away (SYS-1g),
    // and their chair would come or go just after the cut.
    if (seated && seated(last) !== seated(first.sprite)) return folded();
    // The pose's own size and sideways move are set again for the picture it now shows (withPoseScales, withHeadsKept).
    const { dx: _dx, scale: _scale, ...plain } = first;
    const lastPose = { ...plain, sprite: last };
    // Seated then and seated all through this shot, in another drawing: they sit on in the one they sat in, the chair
    // with them (SYS-1g).
    if (seated?.(last) && sitsThrough(a, seated)) {
      kept++;
      return out([{ ...lastPose, atMs: 0 }]);
    }
    if (first.sprite === spritePath.base(who!)) {
      kept++;
      return out([lastPose, ...poses.slice(1)]);
    }
    const snap = first.atMs + STAGE_MOTION.snapMs;
    // When the shot has them come on (KI-818), where that leaves room before their next pose and is seen before they
    // walk off (leaveBeforeCut timed that by the poses after it): else a snap after the cut, as for anyone here.
    const cue = cues.get(a.id) ?? 0;
    const fits = cue > snap && (!next || next.atMs - cue >= MOVED_POSE_MS) && (!a.exit || a.exit.atMs - cue >= SEEN_MS);
    const at = fits ? cue : snap;
    if (next && next.atMs - at < MOVED_POSE_MS) return folded();
    kept++;
    if (fits) cued++;
    else moved++;
    return out([lastPose, { ...first, atMs: at }, ...poses.slice(1)]);
  });
  if (!changed) return { params: p, notes: [] };
  const snapped = moved ? ` (${moved} of them taking this shot's first pose ${STAGE_MOTION.snapMs} ms after the cut)` : '';
  const timed = cued ? ` (${cued} of them taking the pose they come on in when the shot has them come on, KI-818)` : '';
  const notes = kept ? [`${kept} person(s) already here come on in the pose they were last seen in here${snapped}${timed} (KI-762)`] : [];
  return { params: { ...p, actors }, notes };
}

/** Someone already standing here at the cut turns to the group no sooner than this after the cut, or after the newcomer they turn to sets off. */
export const TURN_FROM = 300;
/** A change of pose this soon after that is where they turn (with it); else they turn then. */
const TURN_WINDOW = 900;
/** No turn this near the end of the shot, or just before someone sets off to walk off. */
const TURN_GAP = 300;
/** Someone walking on has arrived this long after setting off (a walk on by a side, KI-862; the arrive spring is at 99% by then). */
export const ARRIVE_MS = SIDE_WALK_MS;

/** The way the staging rules face someone (rules.ts): toward the group's centre; alone, toward the frame's (true: mirrored, facing left). */
const groupFacing = (a: StageActor, group: readonly StageActor[]): boolean => {
  const centre = group.length > 1 ? group.reduce((n, o) => n + o.x, 0) / group.length : 0.5;
  return a.x > centre + 0.01;
};

/**
 * What someone faces in place of the group, by its x: all through the shot, or (`fromMs`) from a pose of theirs on, the
 * group until then.
 */
export type Toward = number | { x: number; fromMs: number };

/** The x of it. */
const xOf = (toward: Toward): number => (typeof toward === 'number' ? toward : toward.x);

/**
 * The way faceTheAction faces someone among `all` (see it): from their first frame (`start`), and each turn round after
 * it, when and to which way (true: mirrored), none after `until`. Someone already here at the cut (`held`) starts the
 * way the shot faces them then (keepFacing's: the way they faced when the story last left the place).
 */
function facedBy(a: StageActor, all: readonly StageActor[], held: boolean, seated: ((sprite: string) => boolean) | undefined, until: number, toward?: Toward): { start: boolean; turns: { atMs: number; to: boolean }[]; walksOn: boolean; turn: number | null; out: boolean | null } {
  // Someone kept back from a danger faces it (THREAT-1), and someone looking at or pointing to a thing faces that
  // (KI-983, facingThings), alone or not; everyone else faces the group.
  const throughout = typeof toward === 'number' ? toward : undefined;
  const alone = all.length === 1 && throughout === undefined;
  const target = throughout !== undefined ? a.x > throughout : groupFacing(a, all);
  const walksOn = a.enter.from === 'left' || a.enter.from === 'right';
  let start = target;
  let turn: number | null = null;
  if (walksOn) {
    // Sprites face right: walking on from the right faces left (mirrored).
    start = a.enter.from === 'right';
    if (!alone && target !== start) turn = turnTime(a, a.enter.atMs + ARRIVE_MS, until);
  } else if (held) {
    start = facingAt(a, 0);
    // Walking across the floor (KI-844): facing the way they walk, turning to the group as they stop.
    if (a.walk) {
      if (!alone && target !== a.x < a.walk.from) turn = turnTime(a, a.walk.atMs + a.walk.ms, until);
    } else if (!alone && target !== start && !sitsThrough(a, seated)) {
      // Someone sitting on a seat all through the shot turns round no more (SYS-1g): the chair drawn with them would turn too.
      turn = turnTime(a, Math.max(TURN_FROM, turnCue(a, all, target) + TURN_FROM), until);
    }
  }
  // Walking off: facing the way they go, turning as they set off (a turn to the group just before it is left out).
  const out = a.exit?.to === 'left' ? true : a.exit?.to === 'right' ? false : null;
  const leaving = (t: number) => !!a.exit && a.exit.atMs - t < TURN_GAP;
  if (turn !== null && leaving(turn)) turn = null;
  const across = held && a.walk ? [{ atMs: a.walk.atMs, to: a.x < a.walk.from }] : [];
  // A thing they look at later in the shot only: they turn to it with the pose that does, once they stand where they
  // will. A turn to the group just before that is left out.
  let look: { atMs: number; to: boolean } | null = null;
  if (typeof toward === 'object') {
    const stood = walksOn ? a.enter.atMs + ARRIVE_MS : held ? (a.walk ? a.walk.atMs + a.walk.ms : TURN_FROM) : 0;
    const t = turnTime(a, Math.max(stood, toward.fromMs), until);
    if (t !== null && !leaving(t)) look = { atMs: t, to: a.x > toward.x };
  }
  if (look && turn !== null && look.atMs - turn < TURN_WINDOW) turn = null;
  const wants: { atMs: number; to: boolean }[] = [...across, ...(turn !== null ? [{ atMs: turn, to: target }] : []), ...(look ? [look] : []), ...(out !== null && a.exit ? [{ atMs: a.exit.atMs, to: out }] : [])];
  const turns: { atMs: number; to: boolean }[] = [];
  let now = start;
  for (const w of wants) {
    if (w.to === now) continue;
    turns.push(w);
    now = w.to;
  }
  return { start, turns, walksOn, turn, out };
}

/** When the people on stage first face someone the way the whole group does: the cut, or as a newcomer sets off on. */
function turnCue(a: StageActor, all: readonly StageActor[], want: boolean): number {
  const times = [...new Set(all.filter((o) => o !== a && o.enter.atMs > 0).map((o) => o.enter.atMs))].sort((x, y) => x - y);
  for (const t of [0, ...times]) {
    const on = all.filter((o) => o === a || onAt(o, t));
    if (groupFacing(a, on) === want) return t;
  }
  return 0;
}

/** When to turn from a time: with a change of pose in the TURN_WINDOW after it, else then; null: not before `until`. */
function turnTime(a: StageActor, from: number, until: number): number | null {
  const pose = a.poses.slice(1).find((x) => x.atMs >= from && x.atMs <= Math.min(from + TURN_WINDOW, until));
  if (pose) return pose.atMs;
  return from <= until ? from : null;
}

/** A thing this near someone (a share of the frame's width) is at them: it is on neither side of them. */
const AT_THEM = 0.08;

/**
 * The x of what someone looks at, points to or reaches for, by actor (KI-983). The rule of the group's centre (alone,
 * the frame's) turned a man alone just past the middle away from the two phones he was drawn tapping, on his other
 * side. Someone has an entry only where nothing is in doubt: no line of theirs in the shot, a drawing of theirs named
 * for it (turnedTo), and the things it can be standing in the picture all to one side of them, none of them at them.
 * The things it can be: those their own drawings name; where those name nothing, the ones the shot's words are about
 * (`about`: framed.ts thingsAbout), else, for someone alone, everything standing. A drawing that names something else
 * (someone in the shot, their watch, the camera, the sky) says it is none of these: a guard drawn pointing at the
 * robber turned his back on him for the helicopter the words named. Among others a look that names nothing may be at
 * one of them, so nobody turns their back on the group for it. A thing in someone's hands, riding on a shape, in a
 * thought bubble or in the air does not stand. Nobody with a drawing in the shot that nothing turns (`stays`) has one:
 * drawn on a seat they turn round no more in the place (facedBy), and would sit with their back to whoever talks to them
 * in its next shots; and in a drawing that looks a way nobody knows (build.ts, facingKnown) the turn is a guess.
 *
 * Among others, someone who looks at it only later in the shot faces the group until then: faced to it from the first
 * frame, a man drawn pointing in the last 0.6 s of a shot of 4 s stood with his back to the officer beside him all
 * through it. Someone alone turns their back on nobody, and faces it all through.
 */
export function facingThings(
  p: Pick<RenderStageParams, 'actors' | 'props' | 'shapes'>,
  about?: ReadonlySet<string>,
  stays?: (sprite: string) => boolean,
): Map<string, Toward> {
  const out = new Map<string, Toward>();
  const endOf = (x: RenderStageParams['props'][number]) => x.keys[x.keys.length - 1]!;
  const inside = (v: number) => v > 0 && v < 1;
  const standing = p.props.filter((x) => {
    const end = endOf(x);
    const seen = inside(end.x) && inside(end.y) && (end.scale ?? 1) >= SEEN_SCALE;
    return seen && !x.piece && !flies(x) && thingItself(p, x) && !heldBetween(p, x.sprite, 0, Infinity);
  });
  if (!standing.length) return out;
  for (const a of p.actors) {
    if (a.talk.length || a.poses.some((x) => stays?.(x.sprite))) continue;
    const looks = a.poses.flatMap((x) => turnedTo(x.sprite) ?? []);
    // Each look is at a thing standing here that it names, or names nothing.
    if (!looks.length || !looks.every((l) => l.open || standing.some((x) => l.names(x.sprite)))) continue;
    const named = standing.filter((x) => looks.some((l) => l.names(x.sprite)));
    const told = named.length ? named : standing.filter((x) => about?.has(x.sprite));
    const xs = (told.length ? told : p.actors.length === 1 ? standing : []).map((x) => endOf(x).x);
    const right = xs.filter((x) => x > a.x + AT_THEM);
    const left = xs.filter((x) => x < a.x - AT_THEM);
    if (!xs.length || Math.max(right.length, left.length) < xs.length) continue;
    const x = right.length ? Math.min(...right) : Math.max(...left);
    const fromMs = a.poses.find((y) => turnedTo(y.sprite))!.atMs;
    const opens = a.poses[poseIndexAt(a.poses, a.enter.from === 'here' ? 0 : a.enter.atMs)]!.atMs;
    out.set(a.id, p.actors.length === 1 || fromMs <= opens ? x : { x, fromMs });
  }
  return out;
}

/**
 * What facingThings did in a shot: the people it was asked about, what each was faced to (absent: the group), whom that
 * turned another way than the group's, and whom a danger turned instead.
 */
export interface FacedThings {
  people: ReadonlySet<string>;
  toward: ReadonlyMap<string, Toward>;
  turned: ReadonlySet<string>;
  dangers: ReadonlyMap<string, number>;
}

/**
 * The people of a shot faced by `did` as it was finally built, held against where the things lie by then (KI-983). The
 * captions, the narrator's corner and the place's next shot each move a thing after the people were faced: on "Say
 * What?" one staged left of a man lay on his right in the end, and he pointed at it with his back to it. `toward`: the
 * rule read again there; `right`: whom it turned, and who face the thing where it lies; `back`: who have it at their
 * back; `astray`: whom reading it again would face otherwise (they have it at their back, or it lies at them or on both
 * sides of them by now).
 */
export function facedInTheEnd(
  p: Pick<RenderStageParams, 'actors' | 'props' | 'shapes'>,
  sceneMs: number,
  did: FacedThings,
  about?: ReadonlySet<string>,
  seated?: (sprite: string) => boolean,
): { toward: Map<string, Toward>; right: string[]; back: string[]; astray: string[] } {
  // Only those asked about then: someone added since, to walk off after the cut, makes nobody less alone.
  const actors = p.actors.filter((a) => did.people.has(a.id));
  const toward = facingThings({ actors, props: p.props, shapes: p.shapes }, about, seated);
  const out = { toward, right: [] as string[], back: [] as string[], astray: [] as string[] };
  for (const a of actors) {
    if (did.dangers.has(a.id)) continue;
    const [was, now] = [did.toward.get(a.id), toward.get(a.id)];
    if (now === undefined) {
      if (did.turned.has(a.id)) out.astray.push(a.id);
      continue;
    }
    const left = a.x > xOf(now);
    if (facingAt(a, a.exit ? a.exit.atMs - 1 : sceneMs) === left) {
      if (did.turned.has(a.id)) out.right.push(a.id);
      continue;
    }
    out.back.push(a.id);
    // Faced to it as it lies already, they had no time to turn: reading the rule again changes nothing.
    if (was === undefined || a.x > xOf(was) !== left) out.astray.push(a.id);
  }
  return out;
}

/**
 * Everyone faces the action (KI-740), as the staging rules face them (toward the group's centre; alone, the frame's)
 * where they finally stand, and turns round where that changes:
 * - someone walking on faces the way they walk, and turns to the group as they arrive (render 4's people walked on
 *   backwards when they came on the far side of the group);
 * - someone already standing here at the cut (`held`) faces the way they did across it and turns to the group a moment
 *   in (TURN_FROM after the cut, or after the newcomer they turn to sets off; with a change of pose there if one comes
 *   soon after);
 * - someone walking off faces the way they go, turning as they set off;
 * - anyone else faces the group from the first frame.
 * Someone alone in the shot has no one to turn to: they keep the way they walk on or stood at the cut. `toward`: what
 * someone faces in place of the group (a danger, facingDanger; the thing they look at or point to, facingThings).
 * Each turn starts a pose (the one showing, again, where none starts there), so withHeadsKept keeps the head in its
 * place across it.
 */
export function faceTheAction(p: RenderStageParams, sceneMs: number, held: ReadonlySet<string>, seated?: (sprite: string) => boolean, toward?: ReadonlyMap<string, Toward>): { params: RenderStageParams; notes: string[] } {
  const all = p.actors;
  const until = sceneMs - TURN_GAP;
  const said = { held: 0, walkOn: 0, arrive: 0, walkOff: 0, faced: 0 };
  let changed = false;
  const actors = all.map((a) => {
    const { start, turns: ways, walksOn, turn, out } = facedBy(a, all, held.has(a.id), seated, until, toward?.get(a.id));
    if (walksOn) {
      if (start !== facingAt(a, 0)) said.walkOn += 1;
    } else if (!held.has(a.id) && start !== facingAt(a, 0)) said.faced += 1;
    const turns = ways.map((w) => w.atMs);
    if (out !== null && a.exit && turns.includes(a.exit.atMs)) said.walkOff += 1;
    if (turn !== null && turns.includes(turn)) said[walksOn ? 'arrive' : 'held'] += 1;
    const same = start === facingAt(a, 0) && turns.length === (a.turns ?? []).length && turns.every((t, k) => t === a.turns![k]);
    if (same) return a;
    changed = true;
    let poses: StagePose[] = [...a.poses];
    for (const t of turns) poses = poseStartAt(poses, t) ?? poses;
    return { ...facingFrom(a, start, turns), poses };
  });
  if (!changed) return { params: p, notes: [] };
  const notes = [
    said.faced ? `${said.faced} person(s) turned to face the group where they now stand` : null,
    said.held ? `${said.held} person(s) still facing the way they faced across the cut turn to the group a moment in` : null,
    said.walkOn ? `${said.walkOn} person(s) walk on facing the way they walk` : null,
    said.arrive ? `${said.arrive} person(s) turn to the group as they arrive` : null,
    said.walkOff ? `${said.walkOff} person(s) turn to the way they walk off` : null,
  ].filter((n): n is string => n !== null);
  return { params: { ...p, actors }, notes };
}
