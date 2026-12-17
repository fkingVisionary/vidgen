import { RENDER_LIMITS, type RenderStageParams, type StageCameraKey, type StageProp } from '@docengine/core';
import { ACTOR_HEIGHT, FLOOR_Y, flies, halfWidth, isInsertCard, pictured } from './rules.ts';
import type { SetSurfaces, Stand } from './surfaces.ts';

/**
 * People at the set's own scale (KI-694).
 *
 * The choreographer stages every shot alike whatever its set: everyone on one floor line near the bottom of the frame
 * (FLOOR_Y), about half the frame tall (ACTOR_HEIGHT). That suits a room seen from the front; on a wide set it draws
 * giants. Story 1's fourth render stood its people 0.55 of the frame tall in a hangar whose painted helicopters are
 * about a third of it, on a depot's roof seen from high above and in the depot drawn cut open, where a person is drawn
 * about a seventh of the frame tall. The hand-made cut drew them at each set's own scale and took the camera in:
 * about 0.15 of the frame at zoom 2 in the cut-open depot, 0.13 at zoom 1.3–1.6 in the hangar, 0.14–0.19 at 1.2–1.9
 * on the roof, 0.3–0.4 at 1–2 in the courtroom.
 *
 * - The set's reading (surfaces.ts, the cut-out cartoon's) says where its people stand: their feet line, the stretch
 *   of floor they can use, and how tall a standing adult is drawn there (judged against a door, a table, a car, a
 *   helicopter painted beside them).
 * - The staging as a whole (its people, objects, pops and shapes) is laid on that floor at that scale: shrunk about
 *   the middle of its people by the set's adult over the staging's own (the median of its people's heights, leaving
 *   out a size gag; never grown), its feet line on the set's, its people's middle moved only as far as keeps them all
 *   on the stretch of floor. A piece of the set (cut from it) stays where it is; a key off the frame (a throw or a drop
 *   coming in) stays off it. On a set drawn at the staging's own scale it only stands the people on the set's floor
 *   line.
 * - A thing is its size against a person (KI-804): the plan sizes every prop as a share of a standing person's height
 *   (plan.ts's PERSON_HEIGHT, the staging's adult), so at the set's scale it is that share of the set's adult, the
 *   same in every shot of the place. Shrunk with its shot's people it was not: the staging draws its people anything
 *   from 0.45 to 0.65 of the frame tall, and a helicopter standing on story 1's roof came out 0.35, 0.31, 0.29 and
 *   0.30 of the frame tall in four shots of it (10% smaller at one cut). Its foot goes where the staging's scale puts
 *   it; never grown.
 * - The camera shows the staging as it was composed: as much closer as the staging shrank, as far as the zoom allows
 *   (RENDER_LIMITS.maxZoom, its zooms in proportion), looking where the staging went, inside the set. Where the zoom
 *   runs out, the people are drawn smaller than composed and nearer the middle of the picture. A shot with nobody in
 *   it keeps its zoom (an establishing shot shows the whole place), and so does a shot with something in the air
 *   (KI-802, flight.ts): its camera shows the whole place, sky and all, and what flies is at the set's size, its path
 *   left to the flight pass.
 *
 * Everything after (the spacing, keeping people where they stood in a place, the narrator's corner, the captions)
 * works on the staging at the set's scale. A set with several floors (a building drawn cut open, a raised bench) lays
 * each scene on the floor its staging named, at that floor's scale (floors.ts, KI-781). Within a scene everyone stands
 * on that one floor: a judge at a raised bench with the clerk below them is not yet staged (KI-781's rest).
 */

/** A standing adult as the staging draws one where it has nobody to go by (the middle of ACTOR_HEIGHT). */
export const STAGED_ADULT = (ACTOR_HEIGHT.min + ACTOR_HEIGHT.max) / 2;

/**
 * How much of its staged size a thing is drawn at on a set whose adult is `stand.person` tall (KI-804): the set's adult
 * over the person every prop is sized against (STAGED_ADULT, plan.ts's PERSON_HEIGHT); never grown.
 */
export const propScaleOf = (stand: Pick<Stand, 'person'>): number => Math.min(1, stand.person / STAGED_ADULT);

/**
 * People on a map (KI-840, MAP-1). A map set (the land seen from high above, PILOT-FIX-5a) has no floor: its reading says
 * nobody could stand in it, so the staging's people stood there at the staging's size, about half the frame tall, on
 * its fields and roofs: giants over the town (story 1's SH083, a man 0.55 of the frame tall over houses about 0.05).
 * On a map they are drawn as an illustrated map draws its people: small figures standing on it, about a fifth of the
 * frame tall (the hand-made cut's people on its wide sets were 0.17 to 0.3 of the frame as seen), their feet on one
 * line above the captions, and the camera as the staging composed it: never taken in to them, which would draw them
 * as large against the map as before.
 */
export const MAP_STAND: Stand = { y: 0.66, x0: 0.06, x1: 0.94, person: 0.18, map: true };

/**
 * The sets' readings with each map's people on it as small figures (KI-840): `maps`, the background paths of the plan's
 * map sets (set-vehicles.ts placesWith). One whose picture was read with a floor and a person at least a map figure's
 * height (a map room, its people drawn in it) keeps its reading; any other is read as a map: MAP_STAND its one floor,
 * nothing to rest a thing on but that line, nothing painted to keep clear, nothing cut from it.
 */
export function withMaps(surfaces: ReadonlyMap<string, SetSurfaces | null>, maps: ReadonlySet<string> | undefined): ReadonlyMap<string, SetSurfaces | null> {
  if (!maps?.size) return surfaces;
  const out = new Map(surfaces);
  for (const background of maps) {
    const read = surfaces.get(background) ?? null;
    if (read?.stand && read.stand.person >= MAP_STAND.person) continue;
    out.set(background, { floorY: MAP_STAND.y, surfaces: [], keepClear: [], stand: MAP_STAND, floors: [], solids: [], ...(read?.from ? { from: read.from } : {}) });
  }
  return out;
}

/** Less than this is no change: a scale this near 1 with the feet line and the people's middle this near (shares of the frame). */
export const SET_SCALE_STILL = { scale: 0.98, move: 0.005 } as const;

const L = RENDER_LIMITS.stage;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const round2 = (v: number) => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * How tall the staging draws a standing adult: the middle of its people's heights within the staging's range
 * (ACTOR_HEIGHT; a size gag, a child drawn smaller than it, is not one, so a child alone in a shot is not drawn an
 * adult's size); nobody in it: STAGED_ADULT.
 */
export function stagedAdult(actors: readonly { height: number }[]): number {
  const adults = actors.map((a) => a.height).filter((h) => h >= ACTOR_HEIGHT.min - 1e-6 && h <= ACTOR_HEIGHT.max + 1e-6);
  return adults.length ? median(adults) : STAGED_ADULT;
}

/** How a staging is laid on its set (toSetScale): x ↦ to.x + (x − from.x)·scale, y alike; the camera `zoom` times closer. */
export interface SetScale {
  scale: number;
  zoom: number;
  from: { x: number; y: number };
  to: { x: number; y: number };
}

/** How a staging is laid on its set's floor at its scale (see above); null: it stands there already. */
export function setScaleOf(p: Pick<RenderStageParams, 'actors' | 'camera'>, stand: Stand): SetScale | null {
  const staged = stagedAdult(p.actors);
  const scale = Math.min(1, stand.person / staged);
  const from = { x: p.actors.length ? p.actors.reduce((n, a) => n + a.x, 0) / p.actors.length : 0.5, y: FLOOR_Y };
  // The people's half-width at the set's scale: how far the outermost stands from their middle, and half of a person.
  const reach = p.actors.length ? Math.max(...p.actors.map((a) => Math.abs(a.x - from.x))) * scale + halfWidth({ height: stand.person }) : 0;
  const x = stand.x1 - stand.x0 >= 2 * reach ? clamp(from.x, stand.x0 + reach, stand.x1 - reach) : (stand.x0 + stand.x1) / 2;
  const to = { x, y: stand.y };
  if (scale >= SET_SCALE_STILL.scale && Math.abs(to.y - from.y) < SET_SCALE_STILL.move && Math.abs(to.x - from.x) < SET_SCALE_STILL.move) return null;
  // As much closer as the staging shrank, as far as the zoom allows, every key in proportion; nobody in it, or on a map
  // (KI-840): no closer.
  const zoom = p.actors.length && !stand.map ? Math.max(1, Math.min(1 / scale, RENDER_LIMITS.maxZoom / Math.max(...p.camera.keys.map((k) => k.zoom)))) : 1;
  return { scale, zoom, from, to };
}

/**
 * The scene's staging laid on its set's floor at the set's own scale (see above), with a note saying so; as it was
 * where it stands there already, on an insert card, where nothing is staged and on a map with nobody on it (KI-840).
 *
 * The camera looks down as far as the set's carried-down foot allows (StageSet.foot, KI-783). `past`: how far below
 * its picture's foot the camera would have looked to show the staging as composed (0: never), whatever the set
 * carries down: a floor drawn near the foot of its picture (a basement drawn cut open) needs it, or its people are
 * framed low, under the captions.
 */
export function toSetScale(p: RenderStageParams, stand: Stand): { params: RenderStageParams; notes: string[]; past: number } {
  // A map with nobody on it (KI-840) is as staged: what it shows is where the staging put it on the map.
  if (isInsertCard(p) || (stand.map && !p.actors.length)) return { params: p, notes: [], past: 0 };
  const staged = p.actors.length || p.props.some((x) => !x.piece) || p.pops.length || p.shapes.length;
  const s = staged ? setScaleOf(p, stand) : null;
  // One rule for every shot of the place (KI-804): a set that draws its people within a whisker of the staging's size
  // leaves the things their size (a coin 0.03 tall was 0.029 in a shot whose people were moved and 0.03 in the next).
  const kp = propScaleOf(stand) >= SET_SCALE_STILL.scale ? 1 : propScaleOf(stand);
  const sized = (x: StageProp) => (kp === 1 ? x.height : round3(Math.max(0.02, x.height * kp)));
  // A thought bubble's picture of a thing (KI-805) is not drawn its size against a person: it is its bubble's size.
  const things = p.props.filter((x) => !x.piece && !pictured(p, x)).length;
  const thingsNote = (k: number) => `${things} thing(s) drawn their size against a person here (${Math.round(kp * 100)}% of the staging's, not ${Math.round(k * 100)}%), the same in every shot of the place (KI-804)`;
  if (!s) {
    // Standing there already: its things are still their size against the set's adult, each on the foot it had.
    if (!things || kp === 1) return { params: p, notes: [], past: 0 };
    const props = p.props.map((x) => {
      if (x.piece || pictured(p, x)) return x;
      const height = sized(x);
      if (flies(x)) return { ...x, height };
      return { ...x, height, keys: x.keys.map((key) => (key.y < 0 || key.y > 1 ? key : { ...key, y: round3(key.y + (x.height - height) / 2) })) };
    });
    return { params: { ...p, props }, notes: [thingsNote(1)], past: 0 };
  }
  const k = s.scale;
  const X = (x: number) => s.to.x + (x - s.from.x) * k;
  const Y = (y: number) => s.to.y + (y - s.from.y) * k;
  // A key off the frame (a throw or a drop coming in, a walk out) stays off it along that axis.
  const offX = (x: number) => (x < 0 || x > 1 ? x : clamp(X(x), -L.offFrame, 1 + L.offFrame));
  const offY = (y: number) => (y < 0 || y > 1 ? y : clamp(Y(y), -L.offFrame, 1 + L.offFrame));
  const unit = (v: number) => clamp(v, 0, 1);
  const actors = p.actors.map((a) => ({
    ...a,
    x: round3(unit(X(a.x))),
    y: round3(clamp(Y(a.y), L.actorY.min, L.actorY.max)),
    height: round3(clamp(a.height * k, L.actorHeight.min, L.actorHeight.max)),
  }));
  // Shrunk as much as its shot's people are (nobody in it, or people the staging's adult tall): the staging's own mapping.
  const same = Math.abs(kp - k) < 1e-9;
  const props = p.props.map((x) => {
    // A piece of the set is cut from it where it is: it stays there, at its size. A thing in the air (KI-802) is at the
    // set's size, its path the flight pass's to lay in the set's sky. A thought bubble's picture of a thing (KI-805) is
    // laid on the set with its bubble, where it is in the bubble and as large against it.
    if (x.piece) return x;
    if (pictured(p, x)) return { ...x, height: round3(Math.max(0.02, x.height * k)), keys: x.keys.map((key) => ({ ...key, x: round3(offX(key.x)), y: round3(offY(key.y)) })) };
    // Its size against the set's adult (KI-804), its foot where the staging's scale puts it.
    const height = sized(x);
    if (flies(x)) return { ...x, height };
    const footY = (y: number) => (same ? offY(y) : y < 0 || y > 1 ? y : clamp(Y(y + x.height / 2) - (x.height * kp) / 2, -L.offFrame, 1 + L.offFrame));
    return { ...x, height, arc: Math.round(x.arc * k), keys: x.keys.map((key) => ({ ...key, x: round3(offX(key.x)), y: round3(footY(key.y)) })) };
  });
  // A flight shot's camera shows the whole place (flight.ts): it is not taken in to the people.
  const flying = p.props.some(flies);
  const pops = p.pops.map((x) => ({ ...x, x: round3(unit(X(x.x))), y: round3(unit(Y(x.y))), size: Math.max(L.popSize.min, Math.round(x.size * k)) }));
  const shrunk = k < SET_SCALE_STILL.scale;
  const shapes = p.shapes.map((x) => ({
    ...x,
    x: round3(offX(x.x)),
    y: round3(offY(x.y)),
    w: round3(x.w * k),
    h: round3(x.h * k),
    ...(shrunk && x.strokeWidth !== 0 ? { strokeWidth: Math.max(1, Math.round((x.strokeWidth ?? 6) * k * 10) / 10) } : {}),
    ...(x.tail ? { tail: { x: round3(offX(x.tail.x)), y: round3(offY(x.tail.y)) } } : {}),
  }));
  let past = 0;
  const keys = flying ? p.camera.keys : p.camera.keys.map((c): StageCameraKey => {
    const zoom = round3(Math.min(RENDER_LIMITS.maxZoom, c.zoom * s.zoom));
    // Inside the room the zoom leaves, rounded toward the middle (rounding out once looked 0.0001 past the set), and
    // down as far as the set's foot is carried (KI-783).
    const room = Math.max(0, Math.floor((0.5 - 0.5 / zoom) * 1000) / 1000);
    const down = Math.max(0, Math.floor((0.5 - 0.5 / zoom + (p.set.foot ?? 0)) * 1000) / 1000);
    const x = clamp(Math.trunc((X(0.5 + c.x) - 0.5) * 1000) / 1000, -room, room);
    const y = Math.trunc((Y(0.5 + c.y) - 0.5) * 1000) / 1000;
    past = Math.max(past, y - room);
    return { ...c, zoom, x, y: clamp(y, -room, down) };
  });
  const people = p.actors.length ? `a standing adult is drawn ${round2(stand.person)} of the frame tall here, the staging drew ${round2(stagedAdult(p.actors))}: ` : '';
  const how = stand.map
    ? `the staging shrunk to ${Math.round(k * 100)}%, its people small figures on the map (feet at ${round2(stand.y)}, above the captions)`
    : shrunk
      ? `the staging shrunk to ${Math.round(k * 100)}% and stood on the set's floor (feet at ${round2(stand.y)})`
      : `the people stood on the set's floor (feet at ${round2(stand.y)})`;
  const camera = flying ? ', the camera on the whole place (something flies in the shot)' : stand.map ? ', the camera as composed, never taken in to them' : s.zoom > 1.001 ? `, the camera ${round2(s.zoom)} times closer` : '';
  const notes = [`${stand.map ? 'on the map (KI-840)' : "at the set's own scale (KI-694)"}: ${people}${how}${camera}`, ...(things && Math.abs(kp - k) >= 0.005 ? [thingsNote(k)] : [])];
  return { params: { ...p, actors, props, pops, shapes, camera: { keys } }, notes, past: round3(Math.max(0, past)) };
}
