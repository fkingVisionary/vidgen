import { RENDER_LIMITS, type RenderStageParams, type StageCameraKey, type StagePose } from '@docengine/core';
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
 *
 * Aimed at another part of the place means showing mostly another part of the picture (KI-854): a cut that slid the
 * same picture a quarter to two fifths of the frame at nearly the same size counted as a plain change, and on screen
 * the same judge, staffer or bench jumped across the frame (story 1: five such cuts, sharing 70% to 83% of the picture).
 * Carried on, each became a pan of as much in the shot (sweeping the court's dock and the hangar's helicopter out of the
 * frame at the edge); where making the cut a plain change of size changes the shot's own opening less (its zoom
 * `cutRatio` times the last one's, wider or tighter), the builder does that instead: a cut in or out, as an editor would.
 */
export const FRAMING_CUT = {
  /** A cut that changes the zoom by at least this factor is a plain change of framing. */
  minRatio: 1.3,
  /**
   * A cut made a plain change of size changes the zoom by this factor (KI-854), with room to spare over `minRatio` for
   * the later steps that ease the camera: story 1's court cut at 1.3 times was brought back to 1.26 by a judge's key
   * eased 3% to hold them at their raised floor, and the fix for things barely in the frame comes up to 8% closer.
   */
  cutRatio: 1.4,
  /**
   * Or that shows at most this share of its picture again (of the tighter framing's): aimed at another part of the
   * place. It was a move of a quarter of the frame either way, at which three quarters of the picture is the same.
   */
  maxShared: 0.5,
  /**
   * Under this (zoom factor less 1, and share of the frame) the framing is already the same: the keys' own rounding (a
   * thousandth of the set) at the closest zoom, 2 (KI-849). It was 1%: a fifth of a person's width at a cut, twenty
   * pixels of the 1080p copy and forty of the 4K one, read as the same framing, and story 1 still had four such twitches
   * at straight cuts within one place (0.3% to 0.5% of the frame, left by later steps after the framing was carried on).
   */
  same: 0.002,
  /**
   * A shot seen for less than this (its length less a dip's fade through black at either end) is short (SHORT-1,
   * KI-879): a cut out of it to the same place keeps its framing and moves on from it, however plainly the next shot's
   * own opening would change it. Story 1's render 7 dipped through black into a staff member sat waiting (0.94 s seen,
   * the camera pushing in) and cut wide 1.3 s after the dip began: the person jumped across the frame and shrank a
   * third at once, and the owner saw them flick.
   */
  shortSeenMs: 2000,
} as const;

/** How much of the tighter framing's picture the other shows too (0 to 1): the share of it the two framings have in common. */
export const sharedPicture = (a: CameraPose, b: CameraPose): number => {
  const span = (c: CameraPose, at: number) => [0.5 + at - 0.5 / c.zoom, 0.5 + at + 0.5 / c.zoom] as const;
  const common = (p: readonly [number, number], q: readonly [number, number]) => Math.max(0, Math.min(p[1], q[1]) - Math.max(p[0], q[0]));
  const across = common(span(a, a.x), span(b, b.x));
  const down = common(span(a, a.y), span(b, b.y));
  const tighter = 1 / Math.max(a.zoom, b.zoom);
  return (across * down) / (tighter * tighter);
};

/** A cut between two framings of one place that changes them plainly: at least `minRatio` wider or tighter, or showing at most `maxShared` of the same picture. */
export const plainChange = (a: CameraPose, b: CameraPose): boolean => {
  const ratio = Math.max(a.zoom, b.zoom) / Math.min(a.zoom, b.zoom);
  return ratio >= FRAMING_CUT.minRatio || sharedPicture(a, b) <= FRAMING_CUT.maxShared;
};

/** How much changing one framing into another changes it: the larger of its change of zoom (factor less 1) and of aim (as a share of the frame, at the closer zoom). */
export const framingChange = (a: CameraPose, b: CameraPose): number =>
  Math.max(Math.max(a.zoom, b.zoom) / Math.min(a.zoom, b.zoom) - 1, Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * Math.max(a.zoom, b.zoom));

/**
 * A shot's opening framing made a plain change of size from the last shot's (KI-854): the zoom nearest its own that is
 * `cutRatio` wider or tighter than the last one (within the camera's range), its aim kept as far as the set allows
 * (`foot`: how far the set carries down below its picture, StageSet.foot); `change`: how much that changes its own
 * opening (framingChange). Null where neither is in the camera's range.
 */
export function plainCut(first: CameraPose, last: CameraPose, foot = 0): (CameraPose & { change: number }) | null {
  // To the thousandth the keys are rounded to, and plainly so (a thousandth more where floating point falls short).
  const plain = (zoom: number, step: number) => {
    let z = Math.round(zoom * 1000) / 1000;
    while (Math.max(z, last.zoom) / Math.min(z, last.zoom) < FRAMING_CUT.minRatio) z = Math.round((z + step) * 1000) / 1000;
    return z;
  };
  const wider = plain(last.zoom / FRAMING_CUT.cutRatio, -0.001);
  const tighter = plain(last.zoom * FRAMING_CUT.cutRatio, 0.001);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const tries = [wider, tighter]
    .filter((zoom) => zoom >= 1 && zoom <= RENDER_LIMITS.maxZoom)
    .map((zoom) => {
      const room = Math.max(0, Math.floor((0.5 - 0.5 / zoom) * 1000) / 1000);
      const pose = { zoom, x: clamp(first.x, -room, room), y: clamp(first.y, -room, Math.max(0, Math.floor((0.5 - 0.5 / zoom + foot) * 1000) / 1000)) };
      return { ...pose, change: framingChange(first, pose) };
    })
    .sort((a, b) => a.change - b.change);
  return tries[0] ?? null;
}

/** Where a shot of a place left the camera: the place (its set's picture, and its floor: placeOfSet) and the camera at the shot's last moment. */
export interface LastFraming {
  place: string;
  zoom: number;
  x: number;
  y: number;
  /** The shot it ends was seen for less than `FRAMING_CUT.shortSeenMs` (SHORT-1): a cut out of it is never a plain change. */
  short?: boolean;
}

/**
 * The framing a scene ends on, for the next shot of the same place (null: a scene with no set picture). `seenMs`: how
 * long the shot is seen (its length less a dip's fade at either end); under `FRAMING_CUT.shortSeenMs` it is short.
 */
export function framingAfter(p: RenderStageParams, sceneMs: number, seenMs?: number): LastFraming | null {
  const place = placeOfSet(p.set);
  if (!place || !p.camera.keys.length) return null;
  const c = cameraAt(p.camera.keys, Math.max(0, sceneMs - 1));
  return { place, zoom: c.zoom, x: c.x, y: c.y, ...(seenMs !== undefined && seenMs < FRAMING_CUT.shortSeenMs ? { short: true } : {}) };
}

/**
 * A scene cut straight from the shot before it: when both show the same place and this one would open on a framing
 * only a little different (under `minRatio` in zoom, and showing more than `maxShared` of the same picture), it opens
 * on the last shot's framing (`how` 'carried'); its later camera keys are kept, so a move it makes starts from there.
 * Where making the cut a plain change of size (plainCut) changes its own opening less than that would (KI-854: a
 * slide of the same picture across the frame, or a change of zoom of most of `minRatio`), it opens on that instead,
 * with the keys that only held its opening framing (`how` 'cut'). `last` is null after anything else (another place, a
 * scene that is not staged, the story's first scene).
 */
export function continuousFraming(p: RenderStageParams, last: LastFraming | null): { params: RenderStageParams; notes: string[]; how?: 'carried' | 'cut' } {
  const first = p.camera.keys[0];
  if (!last || !first || placeOfSet(p.set) !== last.place) return { params: p, notes: [] };
  // Out of a short shot (SHORT-1, KI-879) not even a plain change: the framing is carried on and moved on from.
  if (plainChange(first, last) && !last.short) return { params: p, notes: [] };
  const ratio = Math.max(first.zoom, last.zoom) / Math.min(first.zoom, last.zoom);
  const shift = Math.max(Math.abs(first.x - last.x), Math.abs(first.y - last.y)) * Math.max(first.zoom, last.zoom);
  if (ratio - 1 < FRAMING_CUT.same && shift < FRAMING_CUT.same) return { params: p, notes: [] };
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  // A slide of most of the same picture (KI-854) says how much of it the cut would have shown again.
  const shared = sharedPicture(first, last);
  const slid = shared < 0.9 ? `, showing ${pct(shared)} of the same picture again,` : '';
  const cut = last.short ? null : plainCut(first, last, p.set.foot ?? 0);
  if (cut && cut.change < framingChange(first, last)) {
    const pose = { zoom: cut.zoom, x: cut.x, y: cut.y };
    const holds = (k: CameraPose) => framingChange(k, first) < FRAMING_CUT.same;
    let n = 1;
    while (n < p.camera.keys.length && holds(p.camera.keys[n]!)) n++;
    const keys = p.camera.keys.map((k, i) => (i < n ? { ...k, ...pose } : k));
    return {
      params: { ...p, camera: { ...p.camera, keys } },
      notes: [`cuts ${cut.zoom > last.zoom ? 'in' : 'out'} from the last shot's framing of this place: a cut to the same place that changed the zoom by ${pct(ratio - 1)} and the aim by ${pct(shift)} of the frame${slid} reads as a jump, and its own opening ${pct(cut.change)} ${cut.zoom > first.zoom ? 'tighter' : 'wider'} is a plain change of size (KI-734, KI-854)`],
      how: 'cut',
    };
  }
  const keys = [{ ...first, zoom: last.zoom, x: last.x, y: last.y }, ...p.camera.keys.slice(1)];
  return {
    params: { ...p, camera: { ...p.camera, keys } },
    how: 'carried',
    notes: [
      last.short
        ? `opens on the last shot's framing of this place${keys.length > 1 ? ' and moves on from it' : ''}: that shot was seen for under ${FRAMING_CUT.shortSeenMs / 1000} s, and a cut out of it that changed the zoom by ${pct(ratio - 1)} and the aim by ${pct(shift)} of the frame reads as its people flicking (SHORT-1, KI-879)`
        : `opens on the last shot's framing of this place: a cut to the same place that changed the zoom by ${pct(ratio - 1)} and the aim by ${pct(shift)} of the frame${slid} reads as a jump (KI-734${slid ? ', KI-854' : ''})`,
    ],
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
