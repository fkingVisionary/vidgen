import type { RenderStageParams, StageCameraKey, StagePose } from '@docengine/core';
import { cameraAt, STAGE_MOTION, type CameraPose } from '@docengine/render';
import { placeOfSet } from './place.ts';
import { PROP_OPENING_MS, propsFolded } from './prop-cuts.ts';

/**
 * No jump at a cut within one place (CUT-5, KI-734).
 *
 * The choreographer frames each shot on its own, so two shots of one place that follow each other could differ by a few
 * percent of zoom or aim: on screen the whole room twitched at the cut. Story 1's hand-made cut fixed every one by hand,
 * in one of three ways: the camera carries on from where the last shot left it, the framing changes plainly (at least
 * 1.3 times wider or tighter, or aimed at another part of the place), or the shots dissolve. The scene builder now
 * does the first: a straight cut to the same place that would change the framing only a little starts on the last
 * shot's framing instead, and the shot's own camera moves (if any) carry on from there. A plain change is kept.
 */
export const FRAMING_CUT = {
  /** A cut that changes the zoom by at least this factor is a plain change of framing. */
  minRatio: 1.3,
  /** Or that moves the picture by at least this share of the frame (either way). */
  minShift: 0.25,
  /**
   * Under this (zoom factor less 1, and share of the frame) the framing is already the same: the keys' own rounding (a
   * thousandth of the set) at the closest zoom, 2 (KI-849). It was 1%: a fifth of a person's width at a cut, twenty
   * pixels of the 1080p copy and forty of the 4K one, read as the same framing, and story 1 still had four such twitches
   * at straight cuts within one place (0.3% to 0.5% of the frame, left by later steps after the framing was carried on).
   */
  same: 0.002,
} as const;

/** A cut between two framings of one place that changes them plainly: at least `minRatio` wider or tighter, or aimed `minShift` of the frame elsewhere. */
export const plainChange = (a: CameraPose, b: CameraPose): boolean => {
  const ratio = Math.max(a.zoom, b.zoom) / Math.min(a.zoom, b.zoom);
  const shift = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * Math.max(a.zoom, b.zoom);
  return ratio >= FRAMING_CUT.minRatio || shift >= FRAMING_CUT.minShift;
};

/** Where a shot of a place left the camera: the place (its set's picture, and its floor: placeOfSet) and the camera at the shot's last moment. */
export interface LastFraming {
  place: string;
  zoom: number;
  x: number;
  y: number;
}

/** The framing a scene ends on, for the next shot of the same place (null: a scene with no set picture). */
export function framingAfter(p: RenderStageParams, sceneMs: number): LastFraming | null {
  const place = placeOfSet(p.set);
  if (!place || !p.camera.keys.length) return null;
  const c = cameraAt(p.camera.keys, Math.max(0, sceneMs - 1));
  return { place, zoom: c.zoom, x: c.x, y: c.y };
}

/**
 * A scene cut straight from the shot before it: when both show the same place and this one would open on a framing
 * only a little different (under `minRatio` in zoom and `minShift` of the frame in aim), it opens on the last shot's
 * framing; its later camera keys are kept, so a move it makes starts from there. `last` is null after anything else
 * (another place, a scene that is not staged, the story's first scene).
 */
export function continuousFraming(p: RenderStageParams, last: LastFraming | null): { params: RenderStageParams; notes: string[] } {
  const first = p.camera.keys[0];
  if (!last || !first || placeOfSet(p.set) !== last.place) return { params: p, notes: [] };
  if (plainChange(first, last)) return { params: p, notes: [] };
  const ratio = Math.max(first.zoom, last.zoom) / Math.min(first.zoom, last.zoom);
  const shift = Math.max(Math.abs(first.x - last.x), Math.abs(first.y - last.y)) * Math.max(first.zoom, last.zoom);
  if (ratio - 1 < FRAMING_CUT.same && shift < FRAMING_CUT.same) return { params: p, notes: [] };
  const keys = [{ ...first, zoom: last.zoom, x: last.x, y: last.y }, ...p.camera.keys.slice(1)];
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return {
    params: { ...p, camera: { ...p.camera, keys } },
    notes: [`opens on the last shot's framing of this place: a cut to the same place that changed the zoom by ${pct(ratio - 1)} and the aim by ${pct(shift)} of the frame reads as a jump (KI-734)`],
  };
}

// ── How a shot opens (KI-761) ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The camera a shot opens on: a key that lands before a snap could arrive (`STAGE_MOTION.snapMs` after the first) is
 * the framing the shot opens on, not a move. A beat on the shot's first word, a few frames in, once made a key that
 * soon after a wide first key: one frame of the wide picture at the cut, then the jump to the beat's framing (45 of
 * render 4's shots). The first key takes the last such key's framing (keeping its own time), and those keys go.
 */
export function openingFolded<K extends StageCameraKey>(keys: readonly K[]): K[] {
  const first = keys[0];
  if (!first) return [];
  let n = 1;
  while (n < keys.length && keys[n]!.atMs - first.atMs < STAGE_MOTION.snapMs) n++;
  if (n === 1) return [...keys];
  const opening = keys[n - 1]!;
  return [{ ...first, zoom: opening.zoom, x: opening.x, y: opening.y }, ...keys.slice(n)];
}

/**
 * The pose a person comes on in: a pose that lands before a snap could arrive after they come on (at the cut for
 * someone already there) is the one they come on in, not a swap a few frames later. A pose on their first word once
 * came after the drawing's base pose at 0: a few frames of a standing figure, then the pose (97 people in render 4,
 * seated people standing up for a frame among them). The pose shown when they come on takes the last such pose (its
 * drawing, sideways move and size; its own time kept), and those poses go.
 */
export function posesFolded<P extends Pick<StagePose, 'atMs'>>(poses: readonly P[], onMs: number): P[] {
  let k = 0;
  for (let i = 1; i < poses.length; i++) if (poses[i]!.atMs <= onMs) k = i;
  let n = k + 1;
  while (n < poses.length && poses[n]!.atMs - onMs < STAGE_MOTION.snapMs) n++;
  if (n === k + 1) return [...poses];
  return [...poses.slice(0, k), { ...poses[n - 1]!, atMs: poses[k]!.atMs }, ...poses.slice(n)];
}

/**
 * A shot with its camera and its people's poses opening on their first beats (see openingFolded and posesFolded), and
 * its props there from its first frame (propsFolded, KI-776; `large`: the drawings that are large objects, KI-810).
 */
export function openingsFolded(p: RenderStageParams, large?: (sprite: string) => boolean): { params: RenderStageParams; notes: string[] } {
  const keys = openingFolded(p.camera.keys);
  let posed = 0;
  const actors = p.actors.map((a) => {
    const poses = posesFolded(a.poses, a.enter.from === 'here' ? 0 : a.enter.atMs);
    if (poses.length === a.poses.length) return a;
    posed++;
    return { ...a, poses };
  });
  const framed = keys.length !== p.camera.keys.length;
  const { params: withProps, folded } = propsFolded(p, large);
  if (!framed && !posed && !folded) return { params: p, notes: [] };
  const notes = [
    ...(framed ? [`opens on its first camera beat's framing: a key within ${STAGE_MOTION.snapMs} ms of the start made a jump one or a few frames in (KI-761)`] : []),
    ...(posed ? [`${posed} person(s) come on in their first pose: a pose within ${STAGE_MOTION.snapMs} ms of coming on made a swap a few frames in (KI-761)`] : []),
    ...(folded ? [`${folded} prop(s) there from the first frame: a first key within ${PROP_OPENING_MS} ms of the start made them pop in a few frames after the cut (KI-776)`] : []),
  ];
  return { params: { ...p, camera: { ...p.camera, keys }, actors, props: withProps.props }, notes };
}
