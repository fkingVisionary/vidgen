import type { RenderStageParams, StageActor, StagePose } from '@docengine/core';
import { poseShift } from './motion.ts';
import { largeKindOf } from './scale.ts';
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
export const VEHICLE_KINDS: ReadonlySet<string> = new Set(['helicopter', 'aeroplane', 'van', 'bus or lorry', 'car', 'motorbike', 'boat', 'ship']);

/** Words naming a room or another place under a roof that no vehicle is ever parked in. */
const ROOM =
  /\b(?:offices?|rooms?|newsrooms?|courtrooms?|court ?rooms?|kitchens?|restaurants?|caf[eé]s?|canteens?|bars?|pubs?|counters?|banks?|lobb(?:y|ies)|corridors?|hallways?|classrooms?|bedrooms?|apartments?|cells?|studios?|librar(?:y|ies)|shops?|stores?|interiors?|indoors?|inside|vaults?|cutaways?|counting (?:centres?|centers?|halls?|rooms?)|wards?|churche?s?|chapels?|museums?|galler(?:y|ies)|basements?|cellars?|attics?|lifts?|elevators?|bathrooms?|toilets?|desks?)\b/i;
/** Words naming a place a vehicle can stand in or move through. */
const VEHICLE_PLACE =
  /\b(?:hangars?|garages?|workshops?|yards?|streets?|roads?|roofs?|rooftops?|car ?parks?|parking|airfields?|airports?|airstrips?|runways?|helipads?|heliports?|harbou?rs?|ports?|quays?|marinas?|forests?|woods?|fields?|countryside|maps?|sk(?:y|ies)|beach(?:es)?|motorways?|highways?|bridges?|outside|outdoors|exteriors?|aprons?|petrol stations?|gas stations?|driveways?|lanes?|squares?|car ?washes?|sea|lakes?|rivers?|coasts?)\b/i;

/**
 * Whether a place is a room, by the first word of either kind in its name and description: "a plain meeting room with an
 * open door to the yard" is a room, "a flat yard behind the depot" and "the depot roof with a glass pyramid" are not.
 * Null when neither kind is named (no rule applies).
 */
export function isRoom(text: string): boolean | null {
  const r = ROOM.exec(text);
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
}

/** The plan's rooms and vehicles (the set's key, name and description; a prop's name and description). */
export function placesOf(plan: Pick<CastPlan, 'sets' | 'props'> | null | undefined): PlacesOf {
  const rooms = new Map<string, boolean>();
  for (const s of plan?.sets ?? []) {
    const room = isRoom(`${s.name}. ${s.description}`);
    if (room !== null) rooms.set(spritePath.set(s.key), room);
  }
  const vehicles = new Map<string, string>();
  for (const p of plan?.props ?? []) {
    const kind = largeKindOf(p.name, p.description)?.kind;
    if (kind && VEHICLE_KINDS.has(kind)) vehicles.set(spritePath.prop(p.key), kind);
  }
  return { rooms, vehicles };
}

/**
 * A scene's vehicles where they can be: none in a room, and none of a kind the set already has painted in it (its
 * `painted` labels, read by the surfaces call). Every vehicle left out is noted.
 */
export function vehiclesThatFit(p: RenderStageParams, o: { room: boolean | undefined; painted: readonly string[]; vehicles: ReadonlyMap<string, string> }): { params: RenderStageParams; notes: string[] } {
  const paintedKinds = new Set(o.painted.map((l) => largeKindOf(l)?.kind).filter((k): k is string => !!k && VEHICLE_KINDS.has(k)));
  const notes: string[] = [];
  const props = p.props.filter((x) => {
    const kind = o.vehicles.get(x.sprite);
    if (!kind) return true;
    if (o.room) {
      notes.push(`prop ${x.id} left out: a ${kind} cannot be inside a room`);
      return false;
    }
    if (paintedKinds.has(kind)) {
      notes.push(`prop ${x.id} left out: the set already has its ${kind} painted in`);
      return false;
    }
    return true;
  });
  return props.length === p.props.length ? { params: p, notes: [] } : { params: { ...p, props }, notes };
}

/** The person an actor plays (the character of its first pose), or null for a sprite that is not one. */
const personOf = (a: RenderStageParams['actors'][number]): string | null => {
  const need = needOfPath(a.poses[0]?.sprite ?? '');
  if (!need || (need.kind !== 'character' && need.kind !== 'pose')) return null;
  return need.kind === 'character' ? need.key : need.key.split('/')[0]!;
};

/** Where each person stood in a place (person → x), as the story last left it. */
export type Blocking = ReadonlyMap<string, number>;

/**
 * Where a pose's head is drawn from the spot its actor stands on, a share of the frame's width (KI-735: pose-scale.ts's
 * headPlaceOf where the heads are measured). Without the measures, the picture's middle, moved with its pose.
 */
export type HeadPlace = (a: Pick<StageActor, 'height' | 'flip'>, pose: Pick<StagePose, 'sprite' | 'scale' | 'dx'>) => number;

/**
 * The people already seen in this place stand where they stood, so a cut back to a place never moves them: each
 * person's first pose is put with its head where their head was when the story last left the place (KI-735; their x,
 * where no pose moved). A newcomer keeps the spot staged for them, and the spacing that follows makes room. Unknown
 * places change nothing.
 */
export function keepBlocking(p: RenderStageParams, before: Blocking | undefined, headAt: HeadPlace = poseShift): { params: RenderStageParams; notes: string[] } {
  if (!before?.size) return { params: p, notes: [] };
  let moved = 0;
  const actors = p.actors.map((a) => {
    const who = personOf(a);
    const head = who === null ? undefined : before.get(who);
    const x = head === undefined ? undefined : head - headAt(a, a.poses[0]!);
    if (x === undefined || Math.abs(x - a.x) < 0.005) return a;
    moved += 1;
    return { ...a, x };
  });
  return moved ? { params: { ...p, actors }, notes: [`${moved} person(s) kept where they stood when the story was last in this place`] } : { params: p, notes: [] };
}

/**
 * The place's blocking after a scene: everyone in it where they now stand, the people not in it where they were. A
 * person is remembered by where their head is in their last pose (KI-735): every shot opens on the person's base
 * drawing, so the next shot of the place puts that drawing's head where this one left it, whatever pose they ended in.
 */
export function blockingAfter(p: RenderStageParams, before: Blocking | undefined, headAt: HeadPlace = poseShift): Blocking {
  const next = new Map(before ?? []);
  for (const a of p.actors) {
    const who = personOf(a);
    if (who !== null) next.set(who, a.x + headAt(a, a.poses[a.poses.length - 1]!));
  }
  return next;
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
 * No one pops up again at a cut (CUT-3): a person who was still standing in this place when the shot before it ended,
 * and who is on from this scene's first frame, is already there ('here') rather than growing in from nothing. Render
 * 4 and the hand-made cut popped every person in at every cut, so a run of shots in one room read as people jumping.
 */
export function alreadyHere(p: RenderStageParams, before: Standing | null, place: string): { params: RenderStageParams; notes: string[] } {
  if (!before || before.place !== place || !before.people.size) return { params: p, notes: [] };
  let kept = 0;
  const actors = p.actors.map((a) => {
    const who = personOf(a);
    if (who === null || !before.people.has(who) || a.enter.atMs !== 0 || a.enter.from !== 'none') return a;
    kept += 1;
    return { ...a, enter: { ...a.enter, from: 'here' as const } };
  });
  return kept ? { params: { ...p, actors }, notes: [`${kept} person(s) already standing here at the cut, as in the shot before`] } : { params: p, notes: [] };
}
