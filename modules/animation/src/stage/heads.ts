import type { AnimationCheck, RenderStageParams, StageActor } from '@docengine/core';
import { facingAt } from '@docengine/render';
import { figureAt } from './captions.ts';
import type { SpriteAspect } from './motion.ts';
import { personOf } from './places.ts';
import { AIR, onTogether } from './spacing.ts';
import { HEAD_RAYS, headRayAngle, type HeadShape } from './pose-scale.ts';
import { EDGE_ALONG, LINES, type EdgeField } from './tangents.ts';

/**
 * People's heads kept off the set's painted lines (KI-829).
 *
 * People are drawn over the set's picture, which has its own things painted in: a helicopter's tail boom and rotor, a
 * cash register on a counter, a corkboard on the wall, a skylight's frame. Where a person stands so that the outline of
 * such a thing runs along the top of their head or ends at it, the two read as one: story 1's reviewers saw the hangar
 * crew in a "propeller hat" (the tail rotor sitting on the bald worker's crown, SH001 to SH025), the register on the
 * cashier's cap (SH080) and a corkboard framing an officer's head (SH098). A line passing behind the head reads as
 * behind it; one that stops at it or follows its outline just outside reads as part of it, as a tangent does.
 *
 * So each person's head is checked against the set's picture as the stage draws it (the whole set at the working
 * screen's size, tangents.ts's edgeField with the camera at rest: where a person stands against the set does not
 * depend on the camera): just outside the head's outline (HeadShape, measured from the drawing: its head's disc and
 * the figure's outline round it on rays from straight up to well down either side), a band `zone` of the head's radius
 * deep. Round the crown any edge in the band counts; down the sides, only an edge running along the outline (the
 * set's gradient within LINES.alongCos of the ray). The head's contact is the share of the band on such edges, through
 * the person's time on stage (each pose they hold long enough, by how long; the band stops where the figure comes back,
 * a raised arm or a shoulder).
 *
 * Someone new to the place whose head is on the set's lines (`over`) is moved sideways where that takes most of it off
 * (`gain`), the least move that does so best, a move priced against what it takes off (`price`), up to 6% of the frame;
 * the people beside them on that side make room where the move needs it (in steps of `push`, up to `most` of them, the
 * nearer never moving less than the further; their room priced at half), never pushed onto the set's lines themselves.
 * Each move must keep what the spacing keeps (movesKept: no one overlapping, in front of a large object, in the
 * narrator's corner or in a solid thing more than before, the left to right order kept, on the floor's stretch), nor
 * bring anyone nearer someone on stage with them, or whoever stood here at the end of the place's shot before, than AIR
 * (the place's later shots had no way on or off clear of them); the scene builder makes none where the spacing squeezed
 * them or found no room for them all (its next shot may space them again). No one already standing here at the cut
 * is moved (a jump at the cut, KI-815), nor anyone a later shot of the place needs where they stand (KI-774), nor anyone
 * seated (their seat is painted where it is). The place keeps them where they now stand (keepBlocking).
 *
 * Story 1's hangar crew are not moved: the tail rotor stands over the floor's right end, and the stretch clear of it and
 * of the hangar door's frame is narrower than the two of them, the floor ending at the wall just past it. They are
 * counted (below), as is anyone else no move clears.
 *
 * What is left is counted on the scenes as rendered: each head on the set's lines on its scene's row and in the
 * render's 'heads' check, which is information only.
 */
export const HEAD_LINES = {
  /** Px just outside the outline not looked at (the drawing's own edge, its antialiasing). */
  near: 1.5,
  /** The band looked at: this share of the head's radius deep, at least `minZone` px. */
  zone: 0.45,
  minZone: 3,
  /** The crown: rays within this of straight up (radians), where any edge counts. */
  crown: (7 * Math.PI) / 18,
  /** A head is on the set's lines where this share of its band is. */
  over: 0.12,
  /** A move must take at least this share of the contact off. */
  gain: 0.5,
  /** The moves tried (shares of the frame's width, each way). */
  moves: [0.01, 0.02, 0.03, 0.04, 0.05, 0.06],
  /** Those beside them make room in steps of this (shares of the frame's width), never more than the move. */
  push: 0.005,
  /** At most this many beside them make room. */
  most: 3,
  /** A move's price, per share of the frame's width, against the contact it takes off (half for those making room). */
  price: 1,
  /** A pose held shorter than this (ms) is not counted. */
  minSpanMs: 300,
  /** A head smaller than this (px of radius on the working screen) is not checked. */
  minRadius: 2,
} as const;

const SW = LINES.screen.width;
const SH = LINES.screen.height;

/** A direction's angle, a half turn in 256 steps (tangents.ts's, for the edge field's gradients). */
const halfTurn = (x: number, y: number): number => {
  let a = Math.atan2(y, x);
  if (a < 0) a += Math.PI;
  return Math.round((a / Math.PI) * 256) & 255;
};

/** Whether two directions (halfTurn's) run together: within LINES.alongCos of each other. */
const RUNS = (() => {
  const out = new Uint8Array(256);
  for (let d = 0; d < 256; d++) out[d] = Math.abs(Math.cos((d / 256) * Math.PI)) > LINES.alongCos ? 1 : 0;
  return out;
})();

/** A drawn figure's box on the working screen (px). */
export interface PxRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The share of a head's band on the set's lines (see above): the drawing's head `shape`, drawn over `box` of the working
 * screen (mirrored with `flip`), against the set's edges `field`. Null where the head is too small to tell or the band
 * is off the field.
 */
export function headContact(field: EdgeField, shape: HeadShape, box: PxRect, flip: boolean): number | null {
  const bh = box.y1 - box.y0;
  const bw = box.x1 - box.x0;
  const r = shape.r * bh;
  if (!(r >= HEAD_LINES.minRadius)) return null;
  const cx = box.x0 + (flip ? 1 - shape.x : shape.x) * bw;
  const cy = box.y0 + shape.y * bh;
  const zone = Math.max(HEAD_LINES.minZone, HEAD_LINES.zone * r);
  let hits = 0;
  let n = 0;
  for (let k = 0; k < HEAD_RAYS.count; k++) {
    const t = flip ? -headRayAngle(k) : headRayAngle(k);
    const dx = Math.sin(t);
    const dy = -Math.cos(t);
    const out = shape.out[k]! * bh;
    const back = shape.back[k]! * bh;
    const crown = Math.abs(t) <= HEAD_LINES.crown;
    const radial = halfTurn(dx, dy);
    for (let d = out + HEAD_LINES.near; d <= out + zone && d < back - 1; d += 1) {
      const fx = Math.floor(cx + dx * d) - field.x0;
      const fy = Math.floor(cy + dy * d) - field.y0;
      if (fx < 0 || fy < 0 || fx >= field.w || fy >= field.h) continue;
      n++;
      const i = fy * field.w + fx;
      const code = field.code[i]!;
      if (!code) continue;
      if (crown || (code & EDGE_ALONG && RUNS[(field.ang[i]! - radial) & 255])) hits++;
    }
  }
  return n ? hits / n : null;
}

/** What a head is checked against: the set's edges, each drawing's head, its shape. */
export interface HeadsOpts {
  /** The set's edges over the working screen, the camera at rest (tangents.ts's edgeField). */
  field: EdgeField;
  /** A drawing's head (pose-scale.ts); undefined: no head told apart from its body (lying, flying, a pose with none). */
  shape: (sprite: string) => HeadShape | undefined;
  aspect?: SpriteAspect;
}

/**
 * A person's head contact through their time on stage in a scene of `sceneMs` (see above): each pose they hold at least
 * minSpanMs, at its middle, by how long. Null where no pose of theirs is checked.
 */
export function personContact(a: StageActor, sceneMs: number, o: HeadsOpts): number | null {
  const from = Math.max(0, a.enter.atMs);
  const to = Math.min(sceneMs, a.exit?.atMs ?? sceneMs);
  let sum = 0;
  let len = 0;
  for (let i = 0; i < a.poses.length; i++) {
    const pose = a.poses[i]!;
    const s = Math.max(from, pose.atMs);
    const e = Math.min(to, a.poses[i + 1]?.atMs ?? sceneMs);
    if (e - s < HEAD_LINES.minSpanMs) continue;
    const shape = o.shape(pose.sprite);
    if (!shape) continue;
    const ms = (s + e) / 2;
    const b = figureAt(a, ms, o.aspect);
    const c = headContact(o.field, shape, { x0: b.x0 * SW, y0: b.y0 * SH, x1: b.x1 * SW, y1: b.y1 * SH }, facingAt(a, ms));
    if (c === null) continue;
    sum += c * (e - s);
    len += e - s;
  }
  return len ? sum / len : null;
}

/** headsClear's result: the scene, who moved, and what is said of it. */
export interface HeadsCleared {
  params: RenderStageParams;
  moved: string[];
  notes: string[];
}

/**
 * Who in a scene is not moved off the set's lines: those standing here at the cut (`hold`, by who they are in the
 * scene), those a later shot of the place needs where they stand (`needed`, by person: KI-774's spots) and anyone in a
 * seated drawing.
 */
export function keptForHeads(p: Pick<RenderStageParams, 'actors'>, hold: ReadonlySet<string>, needed: ReadonlyMap<string, number> | undefined, seated?: (sprite: string) => boolean): Set<string> {
  const out = new Set<string>(hold);
  for (const a of p.actors) {
    const who = personOf(a);
    if ((who !== null && needed?.has(who)) || a.poses.some((q) => seated?.(q.sprite))) out.add(a.id);
  }
  return out;
}

/** A share as a whole per cent. */
const pc = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Each person whose head is on the set's lines moved sideways off them where they may be (see above): never one of
 * `keep`; each move checked with `ok` (the scene before and after). The worst head first.
 */
export function headsClear(p: RenderStageParams, sceneMs: number, o: HeadsOpts & { keep: ReadonlySet<string>; ok: (before: RenderStageParams, after: RenderStageParams) => boolean }): HeadsCleared {
  // Each person's contact where they stand, by where that is (a move tries the same spots again and again).
  const known = new Map<string, number | null>();
  const contactAt = (a: StageActor, x: number) => {
    const key = `${a.id}@${x}`;
    if (!known.has(key)) known.set(key, personContact(a.x === x ? a : { ...a, x }, sceneMs, o));
    return known.get(key)!;
  };
  const at = (x: number) => Math.round(x * 1000) / 1000;
  const worst = p.actors
    .filter((a) => !o.keep.has(a.id))
    .map((a) => ({ id: a.id, c: contactAt(a, a.x) }))
    .filter((x): x is { id: string; c: number } => x.c !== null && x.c >= HEAD_LINES.over)
    .sort((u, v) => v.c - u.c || u.id.localeCompare(v.id));
  let params = p;
  const moved = new Set<string>();
  const notes: string[] = [];
  for (const { id } of worst) {
    const a = params.actors.find((x) => x.id === id)!;
    // Their contact where they stand now (an earlier move of a group may have moved them already).
    const c = contactAt(a, a.x);
    if (c === null || c < HEAD_LINES.over) continue;
    let best: { dx: number; c: number; cost: number; params: RenderStageParams; group: string[] } | null = null;
    for (const step of HEAD_LINES.moves) {
      for (const dx of [step, -step]) {
        const c2 = contactAt(a, at(a.x + dx));
        if (c2 === null || c2 > c * (1 - HEAD_LINES.gain)) continue;
        // Moved alone, else with the nearest people on the side they move to making room, one more at a time (never
        // past someone kept where they stand), each by the least the scene allows and no more than the one before
        // them: the first that the scene allows.
        const side = params.actors.filter((y) => y.id !== id && (dx > 0 ? y.x >= a.x : y.x <= a.x)).sort((u, v) => Math.abs(u.x - a.x) - Math.abs(v.x - a.x) || u.id.localeCompare(v.id));
        const stop = side.findIndex((y) => o.keep.has(y.id));
        const movable = (stop < 0 ? side : side.slice(0, stop)).slice(0, HEAD_LINES.most);
        let found = false;
        for (let k = 0; k <= movable.length && !found; k++) {
          for (const room of roomsOf(k, Math.abs(dx))) {
            const by = new Map<string, number>([[id, dx], ...movable.slice(0, k).map((y, j): [string, number] => [y.id, Math.sign(dx) * room[j]!])]);
            // What making room does to them: never a head put on the lines, nor one made worse there.
            let worse = 0;
            let spoils = false;
            for (const y of movable.slice(0, k)) {
              const was = contactAt(y, y.x) ?? 0;
              const now = contactAt(y, at(y.x + by.get(y.id)!)) ?? 0;
              if (now >= HEAD_LINES.over && now > was) spoils = true;
              worse += Math.max(0, now - was);
            }
            if (spoils) continue;
            const cost = c2 + worse + HEAD_LINES.price * (Math.abs(dx) + room.reduce((n, r) => n + r, 0) / 2);
            if (cost >= c || (best && cost >= best.cost)) continue;
            const after = { ...params, actors: params.actors.map((y) => (by.has(y.id) ? { ...y, x: at(y.x + by.get(y.id)!) } : y)) };
            if (!o.ok(params, after)) continue;
            best = { dx, c: c2, cost, params: after, group: [id, ...movable.slice(0, k).map((y) => y.id)] };
            found = true;
            break;
          }
        }
      }
    }
    if (!best) continue;
    params = best.params;
    for (const g of best.group) moved.add(g);
    const along = best.group.slice(1).map((g) => personOf(params.actors.find((y) => y.id === g)!) ?? g);
    notes.push(`${personOf(a) ?? id}'s head moved off the set's painted lines: ${pc(Math.abs(best.dx))} of the frame to the ${best.dx > 0 ? 'right' : 'left'}${along.length ? `, ${along.join(', ')} making room` : ''}, its band on them ${pc(c)} to ${pc(best.c)} (KI-829)`);
  }
  return { params, moved: [...moved], notes };
}

/** What a move off the lines keeps, as the spacing keeps its own (KI-829). */
export interface MoveRules {
  /** The stretch of floor their middles stand on: no one moved further out past it than they were. */
  lo: number;
  hi: number;
  /** Half the widest of someone's drawings in the shot, as a share of the frame's width. */
  halfOf: (q: StageActor) => number;
  /**
   * Whoever stood here at the end of the place's shot just before and is not in this one: they may stay on to walk off
   * after the cut (KI-792).
   */
  stillHere: readonly StageActor[];
  /** The spacing's count of what is wrong where they stand. */
  faultsOf: (p: RenderStageParams) => { overlaps: number; inFront: number; inCorner: number; inSolid: number; atEnds?: number };
}

/**
 * Whether a move off the lines keeps what the spacing keeps: the left to right order, the floor's stretch, no one more
 * overlapping, in front of a large object (its middle, or all of it but its tips: FRONT-1), in the narrator's corner or
 * in a solid thing; and no one brought nearer someone on stage with them, nor whoever stood here at the cut
 * (`stillHere`), where that leaves less than AIR between their drawings' edges (crowded so, the place's later shots had
 * no way on or off clear of them).
 */
export function movesKept(before: RenderStageParams, after: RenderStageParams, r: MoveRules): boolean {
  const order = (q: RenderStageParams) => [...q.actors].sort((u, v) => u.x - v.x || u.id.localeCompare(v.id)).map((u) => u.id).join('|');
  if (order(after) !== order(before)) return false;
  const was = new Map(before.actors.map((q) => [q.id, q]));
  for (const q of after.actors) {
    const x = was.get(q.id)!.x;
    if (q.x === x) continue;
    if ((q.x < r.lo && q.x < x) || (q.x > r.hi && q.x > x)) return false;
  }
  const gap = (u: StageActor, v: StageActor) => Math.abs(u.x - v.x) - r.halfOf(u) - r.halfOf(v);
  const pairs = after.actors.map((q) => [was.get(q.id)!, q] as const);
  for (let m = 0; m < pairs.length; m++) {
    const [u0, u1] = pairs[m]!;
    const nearer = (v0: StageActor, v1: StageActor) => gap(u1, v1) < gap(u0, v0) - 1e-9 && gap(u1, v1) < AIR;
    for (let n = m + 1; n < pairs.length; n++) if (onTogether(u1, pairs[n]![1]) && nearer(pairs[n]![0], pairs[n]![1])) return false;
    for (const v of r.stillHere) if (nearer(v, v)) return false;
  }
  const [u, v] = [r.faultsOf(before), r.faultsOf(after)];
  return v.overlaps <= u.overlaps && v.inFront <= u.inFront && v.inCorner <= u.inCorner && v.inSolid <= u.inSolid && (v.atEnds ?? 0) <= (u.atEnds ?? 0);
}

/**
 * The ways `k` people beside someone moving `move` can make room: each moved a whole number of HEAD_LINES.push steps,
 * at least one, never more than the move nor the one before them; the least room first (by its sum, then the nearest
 * moving least).
 */
export function roomsOf(k: number, move: number): number[][] {
  if (k === 0) return [[]];
  const steps = Math.max(1, Math.round(move / HEAD_LINES.push));
  const out: number[][] = [];
  const grow = (sofar: number[], most: number) => {
    if (sofar.length === k) {
      out.push(sofar.map((n) => Math.min(move, n * HEAD_LINES.push)));
      return;
    }
    for (let n = 1; n <= most; n++) grow([...sofar, n], n);
  };
  grow([], steps);
  const sum = (r: readonly number[]) => r.reduce((n, x) => n + x, 0);
  return out.sort((u, v) => sum(u) - sum(v) || u.reduce((d, x, j) => d || x - v[j]!, 0));
}

/** A head left on the set's lines in a scene as rendered. */
export interface HeadOnLines {
  scene: string;
  who: string;
  /** The share of the head's band on the set's lines. */
  contact: number;
  detail: string;
}

/** How many are named in the check's detail. */
const NAMED = 5;

/**
 * Each head on its set's lines in the stage scenes as rendered (see above): `field` gives a set's edges by its picture
 * (undefined: its picture was not read). Null where no stage scene's set was read: there is nothing to count.
 */
export function headsOnLines(scenes: readonly { id: string; template: string; startMs: number; endMs: number; params: unknown }[], field: (background: string) => EdgeField | undefined, shape: HeadsOpts['shape'], aspect?: SpriteAspect): HeadOnLines[] | null {
  let read = false;
  const out: HeadOnLines[] = [];
  for (const s of scenes) {
    if (s.template !== 'stage') continue;
    const p = s.params as RenderStageParams;
    const f = p.set.background ? field(p.set.background) : undefined;
    if (!f) continue;
    read = true;
    for (const a of p.actors) {
      const c = personContact(a, s.endMs - s.startMs, { field: f, shape, ...(aspect ? { aspect } : {}) });
      if (c === null || c < HEAD_LINES.over) continue;
      const who = personOf(a) ?? a.id;
      out.push({ scene: s.id, who, contact: Math.round(c * 100) / 100, detail: `${s.id}: ${who}'s head on the set's painted lines (${pc(c)} of the band round it)` });
    }
  }
  return read ? out : null;
}

/** The 'heads' check: information (INFORMATION_CHECKS), never counted in checksPassed. */
export function headsCheck(found: readonly HeadOnLines[]): AnimationCheck {
  if (!found.length) return { name: 'heads', ok: true, detail: "no one's head is on the set's painted lines (a thing's outline along it or ending at it) in any shot" };
  const shots = new Set(found.map((f) => f.scene)).size;
  const named = found.slice(0, NAMED).map((f) => f.detail).join('; ');
  return { name: 'heads', ok: false, detail: `${found.length} head(s) left on the set's painted lines, in ${shots} shot(s): ${named}${found.length > NAMED ? '; …' : ''}` };
}
