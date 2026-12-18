import { RENDER_LIMITS, RenderStageParams, stageIssues, type StageActor, type StageCameraKey } from '@docengine/core';
import { breaths, steadyCamera } from './camera-pace.ts';
import { namedAs, ownedFloors } from './floors.ts';
import { actorHalfWidth, keepActorsInFrame, type SpriteAspect } from './motion.ts';
import { isFront } from './pieces.ts';
import { personOf } from './places.ts';
import { isInsertCard } from './rules.ts';
import type { HeadShape } from './pose-scale.ts';
import type { Floor, SetPiece, SetSurfaces } from './surfaces.ts';

/**
 * People at their own raised floor (BENCH-1, KI-841).
 *
 * A set's reading names its raised floors (KI-781), some of them someone's: "the judge's raised bench". The staging
 * stands a scene's people on one floor, the scene's: story 1's court scenes stood the judge on the courtroom floor by
 * the dock and the table, 0.4 of the frame tall, the bench behind them empty (SH090 to SH097; the SYS-7 cut's fourth
 * reviewer said so). The hand-made cut (CUT-4) put the judge behind the bench, its front drawn over them.
 *
 * - Whose: a raised floor's label names its owner (floors.ts floorOwner, ownedFloors); a person whose character's name
 *   has that word ("Judge", "Appeal court judges") is one.
 * - Where: in a scene on the set's main floor, each owner on stage stands on their floor behind its front (a piece cut
 *   from the set's picture, pieces.ts cutFront), at that floor's scale, and no lower than with OWNER_SHOWN of them over
 *   the front: a cartoon's bench, drawn taller than a person's waist, would hide all but the head of someone standing
 *   at its feet line. Nor lower than with their whole head over it, and HEAD_CLEAR of its radius under the chin, in
 *   each drawing they are in through the set's shots (its head measured, pose-scale.ts HeadShape): a judge raising a
 *   gavel or a stamp is drawn with the head lower in the picture, and the bench hid their face (the SYS-7 cut's court
 *   at BENCH-1's first try). One height for each of them in every shot of the set, never so high that FEET_HIDDEN of
 *   them is not behind the front (they would stand on air). Across, where they stood is drawn smaller about the
 *   floor's middle, by one rule for every shot of the set, so their spacing and a head held in place across a change of
 *   drawing stay as staged; where that runs off the floor, side by side about its middle. In a scene staged on the
 *   owned floor itself, its owners stand where staged, as high.
 * - When: last, on the scenes as the camera and the narrator's corner left them (job.ts, before the pieces are drawn).
 *   The places keep their people's spots and sizes as staged on the main floor (places.ts), so every shot of the place
 *   moves its owners alike and a cut within it keeps them where they were. Whoever is cut off by the camera where they
 *   now stand is framed in, as the scene builder frames everyone (keepActorsInFrame).
 * - Not moved, and said: an owner walking on or off (the way runs across the floor), owners who do not fit side by side
 *   on their floor's stretch, and a scene the move would make invalid. A floor with no front cut (a bare stage, a
 *   picture whose front could not be cut) moves no one.
 */

/** How much of an owner standing behind their floor's front is over it, at least: a share of their height. */
export const OWNER_SHOWN = 0.5;

/** How much of a head's radius under the chin shows over the front too (the neck, the top of the shoulders). */
export const HEAD_CLEAR = 0.5;

/** How much of an owner is behind their floor's front at least, a share of their height: their feet are never seen over it. */
export const FEET_HIDDEN = 0.15;

/** The room left between owners standing side by side on their floor: a share of the frame's width. */
const SIDE_GAP = 0.01;

/** A camera key's change no larger than this is the framing's rounding, not a move. */
const ROUNDED = 0.001;

const L = RENDER_LIMITS.stage;
/**
 * Two camera keys the same but for the framing's rounding. Measured with a hair to spare (KI-849): 0.135 less 0.134 is
 * a little more than a thousandth in floating point, so two keys one rounding apart read as a move, and story 1's court
 * (SH091 to SH092) was not run on across its cut.
 */
const near = (a: { zoom: number; x: number; y: number }, b: { zoom: number; x: number; y: number }) => {
  const within = (u: number, v: number) => Math.abs(u - v) <= ROUNDED + 1e-9;
  return within(a.zoom, b.zoom) && within(a.x, b.x) && within(a.y, b.y);
};
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const SIDES = new Set(['left', 'right', 'top', 'bottom']);

/** Whether an actor walks on or off by a side of the frame. */
const walks = (a: StageActor) => SIDES.has(a.enter.from) || (!!a.exit && SIDES.has(a.exit.to));

/** The people of a scene whose character's name has the owner's word (`names`: each character's name by its key). */
const ownersIn = (p: RenderStageParams, owner: string, names: ReadonlyMap<string, string>) =>
  p.actors.filter((a) => {
    const who = personOf(a);
    return who !== null && namedAs(names.get(who) ?? who.replace(/-/g, ' '), owner);
  });

/**
 * How high an owner's feet are behind their floor's front, drawn `height` tall in `poses`: on its feet line, or higher
 * where the front would hide more than (1 - OWNER_SHOWN) of them or any of their head (see above); never higher than
 * leaves FEET_HIDDEN of them behind it. `whole`: whether each head is wholly over the front.
 */
export function feetBehind(floor: Floor, front: SetPiece, height: number, poses: readonly { sprite: string; scale?: number | undefined }[], shape?: (sprite: string) => HeadShape | undefined): { y: number; whole: boolean } {
  let y = Math.min(floor.y, front.box.y0 + OWNER_SHOWN * height);
  for (const p of poses) {
    const head = shape?.(p.sprite);
    if (head) y = Math.min(y, front.box.y0 + height * (p.scale ?? 1) * (1 - head.y - head.r * (1 + HEAD_CLEAR)));
  }
  const least = front.box.y0 + FEET_HIDDEN * height;
  return { y: round3(Math.max(y, least)), whole: y >= least - 1e-9 };
}

/** What ownersAt is told of the set beyond the scene (ownersAtTheirFloors: every shot of the set alike). */
export interface OwnersOpts {
  aspect?: SpriteAspect;
  /** Each drawing's head as measured (pose-scale.ts measurePoses): owners' heads kept whole over the front. */
  shape?: (sprite: string) => HeadShape | undefined;
  /** By floor label: the spot on the main floor whose owners go to the middle of that floor (by default the middle of the scene's owners). */
  from?: ReadonlyMap<string, number>;
  /** By floor label, then person: how high their feet are behind its front (by default by the scene's own drawings). */
  feet?: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

/**
 * A scene's owners at their raised floors (see above): `names` is each character's name by its key; `o`, what is known
 * of the set's other shots (OwnersOpts). The scene as it was, with notes, where nothing moves.
 */
export function ownersAt(p: RenderStageParams, sceneMs: number, read: SetSurfaces, names: ReadonlyMap<string, string>, o: OwnersOpts = {}): { params: RenderStageParams; notes: string[] } {
  const { aspect, from } = o;
  const main = read.stand;
  if (!main || isInsertCard(p)) return { params: p, notes: [] };
  const onFloor = read.floors?.find((f) => f.label === p.set.floor) ?? null;
  const notes: string[] = [];
  const moved = new Map<string, StageActor>();
  const used = new Set<string>();
  for (const { floor, owner } of ownedFloors(read)) {
    // A floor staged on that is not this one, or this one with no front cut: its owners stay as staged.
    if (onFloor && onFloor !== floor) continue;
    const front = (read.pieces ?? []).find((k) => isFront(k) && k.floor === floor.label);
    if (!front) continue;
    const owners = ownersIn(p, owner, names);
    if (!owners.length) continue;
    const walking = owners.filter(walks);
    if (walking.length) notes.push(`at their floor (KI-841): ${walking.map((a) => a.id).join(', ')} walk on or off across the floor: left where staged, not behind ${floor.label}`);
    const still = owners.filter((a) => !walks(a));
    if (!still.length) continue;
    // How high each stands behind it: as every shot of the set has them, else by this one's drawings.
    const feet = (a: StageActor, height: number) => {
      const f = feetBehind(floor, front, height, a.poses, o.shape);
      if (!f.whole) notes.push(`at their floor (KI-841): ${a.id}'s head is not wholly over ${floor.label} in every drawing: they would stand on air`);
      return o.feet?.get(floor.label)?.get(personOf(a) ?? '') ?? f.y;
    };
    if (onFloor) {
      // Staged on the owned floor: where staged, as high as its front leaves them seen.
      for (const a of still) {
        const y = feet(a, a.height);
        if (Math.abs(y - a.y) > 0.0005) {
          moved.set(a.id, { ...a, y });
          used.add(floor.label);
        }
      }
      continue;
    }
    // On the main floor: up on their floor, at its scale. Where they stood is drawn smaller about the floor's middle, the
    // same for every shot of the set: their spacing, and a head kept in place across a change of drawing (KI-762),
    // stay as staged. Where that runs off the floor's stretch, side by side about its middle in the order they stood.
    const ratio = floor.person / main.person;
    const sized = [...still].sort((a, b) => a.x - b.x).map((a) => ({ ...a, height: round3(a.height * ratio) }));
    if (sized.some((a) => a.height < L.actorHeight.min || a.height > L.actorHeight.max)) {
      notes.push(`at their floor (KI-841): ${sized.map((a) => a.id).join(', ')} would be drawn at no height the stage allows on ${floor.label}: left where staged`);
      continue;
    }
    const halves = sized.map((a) => actorHalfWidth(a, aspect));
    const middle = (floor.x0 + floor.x1) / 2;
    const spot = from?.get(floor.label) ?? (sized[0]!.x + sized.at(-1)!.x) / 2;
    let xs = sized.map((a) => round3(middle + (a.x - spot) * ratio));
    if (xs.some((x, i) => x - halves[i]! < floor.x0 - 1e-9 || x + halves[i]! > floor.x1 + 1e-9)) {
      const row = halves.reduce((n, h) => n + 2 * h, 0) + SIDE_GAP * (sized.length - 1);
      if (row > floor.x1 - floor.x0 + 1e-9) {
        notes.push(`at their floor (KI-841): no room for ${sized.map((a) => a.id).join(', ')} side by side on ${floor.label}: left where staged`);
        continue;
      }
      let x = middle - row / 2;
      xs = halves.map((h) => {
        const at = round3(x + h);
        x += 2 * h + SIDE_GAP;
        return at;
      });
      notes.push(`at their floor (KI-841): ${sized.map((a) => a.id).join(', ')} side by side on ${floor.label}: as they stood runs off it`);
    }
    for (const [i, a] of sized.entries()) moved.set(a.id, { ...a, x: xs[i]!, y: feet(a, a.height) });
    used.add(floor.label);
  }
  if (!moved.size) return { params: p, notes };
  const next: RenderStageParams = { ...p, actors: p.actors.map((a) => moved.get(a.id) ?? a) };
  // Framed as the scene builder frames everyone: no one cut off by the camera where they now stand. A key the framing
  // only rounds is kept as it was, so a cut to or from a shot of the place where no one moved still matches it exactly.
  const framed = keepActorsInFrame(next, aspect);
  const keys = next.camera.keys.map((k, i) => {
    const f = framed.params.camera.keys[i] ?? k;
    return near(f, k) ? k : f;
  });
  const eased = keys.filter((k, i) => k !== next.camera.keys[i]).length;
  const ok = RenderStageParams.safeParse({ ...framed.params, camera: { ...framed.params.camera, keys } });
  if (!ok.success || stageIssues(ok.data, sceneMs).length) return { params: p, notes: [...notes, `at their floor (KI-841): ${[...moved.keys()].join(', ')} left where staged: standing at their floor would have made the scene invalid`] };
  notes.push(`at their floor (KI-841): ${[...moved.keys()].join(', ')} stand behind ${[...used].join(' and ')}${onFloor ? '' : ', at its scale'}${eased ? `; ${eased} camera key(s) eased so no one is cut off` : ''}`);
  return { params: ok.data, notes };
}

/**
 * Each stage scene's owners at their raised floors (ownersAt), by its set's reading (`surfaces`, by background path,
 * with the pieces cut from its picture); `names` is each character's name by its key. A scene of a set with no such
 * floor, an insert card and a Short's band are as they were; `notes` by scene.
 */
export function ownersAtTheirFloors<S extends { id: string; template: string; params: unknown; startMs: number; endMs: number }>(
  scenes: readonly S[],
  surfaces: ReadonlyMap<string, SetSurfaces | null>,
  names: ReadonlyMap<string, string>,
  o: Pick<OwnersOpts, 'aspect' | 'shape'> = {},
): { scenes: S[]; changed: boolean; notes: Map<string, string[]> } {
  const notes = new Map<string, string[]>();
  let changed = false;
  const staged = (sc: S) => {
    if (sc.template !== 'stage') return null;
    const p = sc.params as RenderStageParams;
    if (!p.set.background || p.set.band) return null;
    const read = surfaces.get(p.set.background);
    return read?.stand && read.pieces?.some(isFront) ? { p, read, background: p.set.background } : null;
  };
  // Where each set's owners stood on its main floor, from the leftmost to the rightmost in any of its shots: the middle
  // of that is the middle of their floor, in every shot of the set alike. And how high each stands behind its front:
  // high enough for every drawing they are in through the set's shots.
  const spans = new Map<string, Map<string, [number, number]>>();
  const heights = new Map<string, Map<string, Map<string, number>>>();
  for (const sc of scenes) {
    const s = staged(sc);
    if (!s || isInsertCard(s.p) || !s.read.stand) continue;
    const onMain = !s.read.floors?.some((f) => f.label === s.p.set.floor);
    const bySet = spans.get(s.background) ?? new Map<string, [number, number]>();
    spans.set(s.background, bySet);
    const feetBySet = heights.get(s.background) ?? new Map<string, Map<string, number>>();
    heights.set(s.background, feetBySet);
    for (const { floor, owner } of ownedFloors(s.read)) {
      if (!onMain && s.p.set.floor !== floor.label) continue;
      const front = (s.read.pieces ?? []).find((k) => isFront(k) && k.floor === floor.label);
      if (!front) continue;
      const ratio = floor.person / s.read.stand.person;
      const byWho = feetBySet.get(floor.label) ?? new Map<string, number>();
      feetBySet.set(floor.label, byWho);
      for (const a of ownersIn(s.p, owner, names).filter((x) => !walks(x))) {
        if (onMain) {
          const [lo, hi] = bySet.get(floor.label) ?? [a.x, a.x];
          bySet.set(floor.label, [Math.min(lo, a.x), Math.max(hi, a.x)]);
        }
        const who = personOf(a) ?? '';
        const y = feetBehind(floor, front, onMain ? round3(a.height * ratio) : a.height, a.poses, o.shape).y;
        byWho.set(who, Math.min(byWho.get(who) ?? Infinity, y));
      }
    }
  }
  const out = scenes.map((sc) => {
    const s = staged(sc);
    if (!s) return sc;
    const { p, read } = s;
    const from = new Map([...(spans.get(s.background) ?? [])].map(([label, [lo, hi]]) => [label, (lo + hi) / 2] as const));
    const r = ownersAt(p, sc.endMs - sc.startMs, read, names, { ...o, from, feet: heights.get(s.background) ?? new Map() });
    if (r.notes.length) notes.set(sc.id, r.notes);
    if (r.params === p) return sc;
    changed = true;
    return { ...sc, params: r.params };
  });
  // A camera that ran on across a cut within one place (KI-800) runs on still: where the move eased the key on one
  // side of it and not the other's alike, both take the one that holds everyone of both shots, eased from where it was.
  for (let i = 1; i < out.length; i++) {
    const [a0, b0] = [scenes[i - 1]!, scenes[i]!];
    if ((out[i - 1] === a0 && out[i] === b0) || a0.template !== 'stage' || b0.template !== 'stage') continue;
    const [pa0, pb0] = [a0.params as RenderStageParams, b0.params as RenderStageParams];
    if (pa0.set.background !== pb0.set.background || pa0.set.floor !== pb0.set.floor || pa0.set.band || pb0.set.band) continue;
    const shared = pa0.camera.keys.at(-1)!;
    if (!near(shared, pb0.camera.keys[0]!)) continue;
    const [pa, pb] = [out[i - 1]!.params as RenderStageParams, out[i]!.params as RenderStageParams];
    const [ka, kb] = [pa.camera.keys.at(-1)!, pb.camera.keys[0]!];
    if (near(ka, kb)) continue;
    const both: RenderStageParams = { ...pb, actors: [...pa.actors.map((x) => ({ ...x, id: `before-${x.id}`, enter: { atMs: 0, from: 'none' as const }, exit: undefined })), ...pb.actors], camera: { keys: [{ ...shared, atMs: 0 }] } };
    const held = keepActorsInFrame(both, o.aspect).params.camera.keys[0]!;
    const at = { zoom: held.zoom, x: held.x, y: held.y };
    const a = { ...pa, camera: { keys: [...pa.camera.keys.slice(0, -1), { ...ka, ...at }] } };
    const b = { ...pb, camera: { keys: [{ ...kb, ...at }, ...pb.camera.keys.slice(1)] } };
    const okA = RenderStageParams.safeParse(a);
    const okB = RenderStageParams.safeParse(b);
    if (!okA.success || !okB.success || stageIssues(okA.data, a0.endMs - a0.startMs).length || stageIssues(okB.data, b0.endMs - b0.startMs).length) continue;
    out[i - 1] = { ...out[i - 1]!, params: okA.data };
    out[i] = { ...out[i]!, params: okB.data };
    for (const id of [a0.id, b0.id]) notes.set(id, [...(notes.get(id) ?? []), `at their floor (KI-841): the camera across the cut ${a0.id} to ${b0.id} runs on, eased alike on both sides`]);
  }
  // A key eased here can leave the camera moving in and straight back out where it did not (KI-855: sims 258 and 259 of
  // story 1 eased SH093's opening out with SH092's end to hold both shots' people, then pushed 9% in and straight back
  // out). Mended as the scene builder mends one (steadyCamera): its opening kept (the cut may run on from it) and, where
  // the next shot of the place runs on from its end, that end too; each change valid and cutting no one off.
  for (let i = 0; i < out.length; i++) {
    const sc = out[i]!;
    if (sc === scenes[i] || sc.template !== 'stage') continue;
    const p = sc.params as RenderStageParams;
    if (breaths(p.camera.keys).length <= breaths((scenes[i]!.params as RenderStageParams).camera.keys).length) continue;
    const sceneMs = sc.endMs - sc.startMs;
    const after = out[i + 1]?.template === 'stage' ? (out[i + 1]!.params as RenderStageParams) : null;
    const end = p.camera.keys.at(-1)!;
    const runsOn = !!after && after.set.background === p.set.background && after.set.floor === p.set.floor && near(end, after.camera.keys[0]!);
    const holds = (keys: StageCameraKey[]) => {
      if (!near(keys[0]!, p.camera.keys[0]!) || (runsOn && !near(keys.at(-1)!, end))) return false;
      const q = RenderStageParams.safeParse({ ...p, camera: { keys } });
      if (!q.success || stageIssues(q.data, sceneMs).length) return false;
      const framed = keepActorsInFrame(q.data, o.aspect).params.camera.keys;
      return framed.length === keys.length && framed.every((k, j) => near(k, keys[j]!));
    };
    const steadied = steadyCamera(p.camera.keys, sceneMs, false, holds, runsOn);
    if (!steadied.notes.length) continue;
    out[i] = { ...sc, params: { ...p, camera: { keys: steadied.keys } } };
    notes.set(sc.id, [...(notes.get(sc.id) ?? []), ...steadied.notes.map((n) => `at their floor (KI-841, KI-855): ${n}`)]);
  }
  return { scenes: out, changed, notes };
}
