import type { AnimationCheck, RenderStageParams, StageActor } from '@docengine/core';
import { cameraAt, facingAt, poseIndexAt, propAt, type CameraPose } from '@docengine/render';
import { FRAMING_CUT, plainChange } from './framing.ts';
import { poseShift } from './motion.ts';
import { placeOfSet } from './place.ts';
import { personOf, type HeadPlace } from './places.ts';
import { SAME_SPOT } from './prop-cuts.ts';
import { isInsertCard } from './rules.ts';

/**
 * Continuity at the cuts within one place (KI-740), measured on the scenes as they are rendered: each stage scene
 * against the last earlier one of the same place, cut to straight or across at most MAX_CUTAWAYS shots of other places
 * (a cutaway forgets no one, CUT-4; someone seen in a shot between has been elsewhere, and is not compared). Story 1's
 * render 4 had 187 such faults as it was rendered; the staging now fixes them where it can
 * (places.ts, framing.ts), and this says what is left, on each scene's report row and in the 'continuity' check. It is
 * information only: the check never fails a render and is never a staging problem (re-staging is a paid call, and the
 * choreographer cannot see across a cut).
 *
 * - MOVE: someone there on both sides of the cut has their head elsewhere in the place, by at least MOVE_MIN of the
 *   frame's width in the new shot (three times that where the zoom changes plainly);
 * - SIZE: they are drawn taller or shorter, by at least SIZE_MIN of their height (KI-763: everyone stands on one floor
 *   line, so that is growing or shrinking);
 * - POSE: they are in another pose (KI-762); after a cutaway, not one who sat down or stood up meanwhile (`seated`: a
 *   pose drawn sitting on a seat, SYS-1g), which the staging lets them do while the story is away;
 * - TURN: they face the other way;
 * - VANISH: someone standing there when the first shot ends is not there when the second opens, though where they
 *   stood is in its frame (after a cutaway, only someone who comes back later in the shot: a cutaway covers someone
 *   leaving, not someone blinking out and back);
 * - APPEAR: someone there from the second shot's first frame was not standing there when the first ended, though
 *   where they stand was in its frame;
 * - REFRAME (a straight cut only): the camera changed a little, neither the same framing nor a plain change (KI-734).
 * And the objects in the place (KI-766), each drawing's copies matched nearest first:
 * - VANISH: an object there when the first shot ends is not there when the second opens, though where it was is in its
 *   frame (after a cutaway, only one that comes back later in the shot: someone may have taken it meanwhile);
 * - APPEAR: an object there from the second shot's first frame was not there when the first ended, though where it is
 *   was in its frame;
 * - MOVE: an object there on both sides of the cut is elsewhere, by at least MOVE_MIN of the frame's width.
 * A dissolve between the two is time passing: it is not checked.
 */

/** The most shots of other places between two shots of one place that are still checked against each other. */
export const MAX_CUTAWAYS = 2;
/** A head moved by at least this share of the frame's width at a cut is a jump (24 px of a 1920 px frame). */
export const MOVE_MIN = 0.0125;
/** A person drawn this share of their height taller or shorter at a cut has grown or shrunk (13 px of a 1080-line frame's 0.6-tall person). */
export const SIZE_MIN = 0.02;

export type ContinuityKind = 'VANISH' | 'APPEAR' | 'MOVE' | 'SIZE' | 'POSE' | 'TURN' | 'REFRAME';

export interface ContinuityFlag {
  kind: ContinuityKind;
  /** The scene cut to (its id), and the earlier shot of the same place it is measured against. */
  scene: string;
  from: string;
  /** Shots of other places between the two (0: a straight cut). */
  cutaways: number;
  /** The person (absent for REFRAME and for an object). */
  who?: string;
  /** The object: its drawing's name (absent for a person and for REFRAME). */
  object?: string;
  /** How far: a MOVE's head move and a REFRAME's picture move, shares of the frame; a SIZE's change, a share of their height. */
  size?: number;
  detail: string;
}

/** What the check reads of a scene: the render spec's scenes in their order. */
export interface ContinuityScene {
  id: string;
  template: string;
  startMs: number;
  endMs: number;
  params: unknown;
  transitionIn?: string;
}

/** A person as seen at a moment: their head's place in the set (x across, y down), the way they face and their pose. */
interface Seen {
  who: string;
  actor: StageActor;
  x: number;
  y: number;
  flip: boolean;
  pose: string;
  /** The pose's drawing. */
  sprite: string;
}

/** Where a point of the set is on screen through a camera (0..1 of the frame). */
const onScreen = (cam: CameraPose, x: number, y: number) => ({ x: 0.5 + cam.zoom * (x - 0.5 - cam.x), y: 0.5 + cam.zoom * (y - 0.5 - cam.y) });
const inFrame = (cam: CameraPose, s: Seen) => {
  const p = onScreen(cam, s.x, s.y);
  return p.x >= -0.02 && p.x <= 1.02 && p.y >= 0 && p.y <= 1;
};
const poseName = (sprite: string) => sprite.split('/').pop()!.replace(/\.png$/, '');
/** An object as seen at a moment: its drawing and where it is in the set. */
interface SeenObject {
  sprite: string;
  x: number;
  y: number;
}
/** The objects on the stage at a moment (a prop riding on a shape goes with the shape, an insert card is not the place, and a piece of the set, KI-787, is the set). */
const objectsAt = (p: RenderStageParams, ms: number): SeenObject[] =>
  isInsertCard(p)
    ? []
    : p.props.flatMap((prop) => {
        if (prop.attachTo !== undefined || prop.piece) return [];
        const s = propAt(prop, ms, 'calm');
        return s ? [{ sprite: prop.sprite, x: s.x, y: s.y }] : [];
      });
const seenIn = (cam: CameraPose, x: number, y: number) => {
  const p = onScreen(cam, x, y);
  return p.x >= -0.02 && p.x <= 1.02 && p.y >= 0 && p.y <= 1;
};
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

function seenAt(a: StageActor, ms: number, headAt: HeadPlace): Seen | null {
  const who = personOf(a);
  if (who === null) return null;
  const pose = a.poses[poseIndexAt(a.poses, ms)]!;
  const flip = facingAt(a, ms);
  return { who, actor: a, x: a.x + headAt({ height: a.height, flip }, pose), y: a.y - a.height * (pose.scale ?? 1) * 0.8, flip, pose: poseName(pose.sprite), sprite: pose.sprite };
}

const ORDER: readonly ContinuityKind[] = ['VANISH', 'APPEAR', 'MOVE', 'SIZE', 'REFRAME', 'POSE', 'TURN'];

/** What is left of continuity at the cuts within one place, the most visible first (see above). */
export function continuityFlags(scenes: readonly ContinuityScene[], headAt: HeadPlace = poseShift, seated?: (sprite: string) => boolean): ContinuityFlag[] {
  const out: ContinuityFlag[] = [];
  // A floor of a picture drawn with several is a place of its own (KI-781).
  const placeOf = (s: ContinuityScene | undefined) => (s?.template === 'stage' ? placeOfSet((s.params as RenderStageParams).set) : null);
  scenes.forEach((b, j) => {
    const place = placeOf(b);
    if (!place) return;
    let k = j - 1;
    while (k >= 0 && placeOf(scenes[k]) !== place) k--;
    const cutaways = j - k - 1;
    if (k < 0 || cutaways > MAX_CUTAWAYS) return;
    if (!cutaways && (b.transitionIn === 'fade' || b.transitionIn === 'dip')) return;
    const a = scenes[k]!;
    const A = a.params as RenderStageParams;
    const B = b.params as RenderStageParams;
    const tA = a.endMs - a.startMs;
    const camA = cameraAt(A.camera.keys, Math.max(0, tA - 1));
    const camB = cameraAt(B.camera.keys, 0);
    const via = cutaways ? ` (after ${cutaways} cutaway${cutaways > 1 ? 's' : ''})` : '';
    const flag = (f: Omit<ContinuityFlag, 'scene' | 'from' | 'cutaways'>) => out.push({ scene: b.id, from: a.id, cutaways, ...f });
    const ratio = Math.max(camA.zoom, camB.zoom) / Math.min(camA.zoom, camB.zoom);
    if (!cutaways && !plainChange(camA, camB)) {
      const shift = Math.max(Math.abs(camA.x - camB.x), Math.abs(camA.y - camB.y)) * Math.max(camA.zoom, camB.zoom);
      if (ratio - 1 >= FRAMING_CUT.same || shift >= FRAMING_CUT.same) flag({ kind: 'REFRAME', size: shift, detail: `REFRAME ${a.id}→${b.id}: zoom ${camA.zoom.toFixed(2)}→${camB.zoom.toFixed(2)}, the picture moves ${pct(shift)} of the frame` });
    }
    // Who is standing there when the first shot ends, and who is there from the second's first frame (not whoever was
    // seen in a shot between: they have been elsewhere).
    const elsewhere = new Set(scenes.slice(k + 1, j).flatMap((s) => (s.template === 'stage' ? (s.params as RenderStageParams).actors.map(personOf) : [])));
    const here = (s: Seen | null): s is Seen => s !== null && !elsewhere.has(s.who);
    const before = A.actors.filter((x) => !x.exit && x.enter.atMs <= tA).map((x) => seenAt(x, tA, headAt)).filter(here);
    const after = B.actors.filter((x) => x.enter.atMs === 0 && x.enter.from === 'here').map((x) => seenAt(x, 0, headAt)).filter(here);
    // The same person on both sides, nearest first (a person drawn twice is matched once).
    const pairs = before.flatMap((p, i) => after.flatMap((q, m) => (p.who === q.who ? [{ i, m, d: Math.abs(q.x - p.x) }] : []))).sort((u, v) => u.d - v.d);
    const metA = new Set<number>();
    const metB = new Set<number>();
    for (const { i, m } of pairs) {
      if (metA.has(i) || metB.has(m)) continue;
      metA.add(i);
      metB.add(m);
      const p = before[i]!;
      const q = after[m]!;
      const moved = (q.x - p.x) * camB.zoom;
      if (Math.abs(moved) >= (ratio < FRAMING_CUT.minRatio ? 1 : 3) * MOVE_MIN) flag({ kind: 'MOVE', who: p.who, size: Math.abs(moved), detail: `MOVE ${a.id}→${b.id}${via} ${p.who}: head ${moved > 0 ? '+' : '−'}${pct(Math.abs(moved))} of the frame in the new shot (${p.pose} → ${q.pose})` });
      const grown = q.actor.height / p.actor.height - 1;
      if (Math.abs(grown) >= SIZE_MIN) flag({ kind: 'SIZE', who: p.who, size: Math.abs(grown), detail: `SIZE ${a.id}→${b.id}${via} ${p.who}: drawn ${pct(Math.abs(grown))} ${grown > 0 ? 'taller' : 'shorter'} (${p.actor.height} → ${q.actor.height} of the frame)` });
      const sat = cutaways > 0 && !!seated && seated(p.sprite) !== seated(q.sprite);
      if (p.pose !== q.pose && !sat) flag({ kind: 'POSE', who: p.who, detail: `POSE ${a.id}→${b.id}${via} ${p.who}: ${p.pose} → ${q.pose} at the cut` });
      if (p.flip !== q.flip) flag({ kind: 'TURN', who: p.who, detail: `TURN ${a.id}→${b.id}${via} ${p.who}: faces the other way (${p.pose} → ${q.pose})` });
    }
    before.forEach((p, i) => {
      if (metA.has(i) || !inFrame(camB, p)) return;
      const back = B.actors.find((x) => personOf(x) === p.who);
      if (!back && cutaways) return;
      flag({ kind: 'VANISH', who: p.who, detail: `VANISH ${a.id}→${b.id}${via} ${p.who} (${p.pose})${back ? `: gone at the cut, back at ${back.enter.atMs} ms (${back.enter.from})` : ': not in the new shot'}` });
    });
    after.forEach((q, m) => {
      if (metB.has(m) || !inFrame(camA, q)) return;
      flag({ kind: 'APPEAR', who: q.who, detail: `APPEAR ${a.id}→${b.id}${via} ${q.who} (${q.pose}): there from the first frame, not there when the shot before ended` });
    });
    // The objects (KI-766): those left when the first shot ends against those there from the second's first frame, each
    // drawing's copies nearest first.
    const left = objectsAt(A, tA - 1);
    const opening = objectsAt(B, 0);
    const twins = left.flatMap((p, i) => opening.flatMap((q, m) => (p.sprite === q.sprite ? [{ i, m, d: Math.hypot(q.x - p.x, q.y - p.y) }] : []))).sort((u, v) => u.d - v.d);
    const gotA = new Set<number>();
    const gotB = new Set<number>();
    for (const { i, m } of twins) {
      if (gotA.has(i) || gotB.has(m)) continue;
      gotA.add(i);
      gotB.add(m);
      const moved = (opening[m]!.x - left[i]!.x) * camB.zoom;
      const name = poseName(left[i]!.sprite);
      if (Math.abs(moved) >= (ratio < FRAMING_CUT.minRatio ? 1 : 3) * MOVE_MIN) flag({ kind: 'MOVE', object: name, size: Math.abs(moved), detail: `MOVE ${a.id}→${b.id}${via} object ${name}: ${moved > 0 ? '+' : '−'}${pct(Math.abs(moved))} of the frame in the new shot` });
    }
    left.forEach((p, i) => {
      if (gotA.has(i) || !seenIn(camB, p.x, p.y)) return;
      // Back later in the shot where it was (a first key late: it blinked out at the cut).
      const back = B.props.find((x) => x.sprite === p.sprite && x.attachTo === undefined && x.keys[0]!.atMs > 0 && Math.abs(x.keys[0]!.x - p.x) <= SAME_SPOT);
      if (!back && cutaways) return;
      const name = poseName(p.sprite);
      flag({ kind: 'VANISH', object: name, detail: `VANISH ${a.id}→${b.id}${via} object ${name}${back ? `: gone at the cut, back at ${back.keys[0]!.atMs} ms` : ': not in the new shot'}` });
    });
    opening.forEach((q, m) => {
      if (gotB.has(m) || !seenIn(camA, q.x, q.y)) return;
      const name = poseName(q.sprite);
      flag({ kind: 'APPEAR', object: name, detail: `APPEAR ${a.id}→${b.id}${via} object ${name}: there from the first frame, not there when the shot before ended` });
    });
  });
  return out.sort((u, v) => ORDER.indexOf(u.kind) - ORDER.indexOf(v.kind) || (v.size ?? 0) - (u.size ?? 0));
}

/** How many faults are named in the check's detail. */
const NAMED = 5;

/** The 'continuity' check: information (INFORMATION_CHECKS), never counted in checksPassed. */
export function continuityCheck(flags: readonly ContinuityFlag[]): AnimationCheck {
  if (!flags.length) return { name: 'continuity', ok: true, detail: 'no one moves, grows or shrinks, changes pose, turns round, vanishes or appears at a cut within one place, no object vanishes, appears or moves there, and no camera jumps there' };
  const kinds = ORDER.map((k) => [k, flags.filter((f) => f.kind === k).length] as const)
    .filter(([, n]) => n)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  const named = flags.slice(0, NAMED).map((f) => f.detail).join('; ');
  return { name: 'continuity', ok: false, detail: `${flags.length} fault(s) at cuts within one place (${kinds}): ${named}${flags.length > NAMED ? '; …' : ''}` };
}
