import type { RenderStageParams, StageActor, StagePose } from '@docengine/core';
import { actorXAt, cameraAt, facingAt, poseIndexAt, type CameraPose } from '@docengine/render';
import { placeOfSet } from './place.ts';
import { personOf, type HeadPlace } from './places.ts';
import { handsOn } from './reach.ts';
import { onTheMove } from './walking.ts';

/**
 * Poses at a viewer's pace (HOLD-1, KI-883).
 *
 * The owner saw story 1's seventh render's people "randomly flicker". The flicker meter (frame by frame, each person
 * on screen) found two kinds of pose change too quick to read. At a cut within one place, whoever is already here comes
 * on in the pose they were last seen in (KI-762) and takes the shot's own first pose a snap (`STAGE_MOTION.snapMs`)
 * after it: where the cut also reframed them (a cut in or out, or to another part of the place) that was two changes
 * 0.4 s apart, the new framing and then the new pose (story 1: SH026's two crews, SH044's analyst, SH059's staffer).
 * And within a shot a pose could show for under half a second between two others (SH003's crouch placing the boxes,
 * SH065's look up).
 *
 * So, once every camera is final: where a cut within one place reframes someone (the new camera shows their head `move`
 * of the frame from where the last one did, or shows them `size` larger or smaller) and the pose they were last seen in
 * gives way to the shot's own within `seenMs` of it, they take the shot's pose at the cut, with the new framing
 * (posesAtCuts): one change, as any cut on action. Where the framing carries on across the cut, the pose they had
 * carries on too, as before (a pose changed at such a cut is a pop in a still picture). And a pose shown for less than
 * `seenMs` between two others is held that long, the next change put back where the pose after it still shows as long,
 * or else left out, the one before showing until the one after (posesHeld). A repeated action (a hammer swung and hit
 * again, a flinch and back) keeps its beat, and a walk its steps. Each change is kept only where the shot is as good as
 * before in all else, with the same takes and set-downs done in the same drawings.
 */
export const POSE_PACE = {
  /** A pose shown for less than this between two others reads as a flicker (the meter counted changes under 0.5 s). */
  seenMs: 800,
  /** A cut whose camera shows someone's head this share of the frame from where the last one did reframes them. */
  move: 0.04,
  /** Or that shows them this much larger or smaller (a share of their height on screen). */
  size: 0.12,
} as const;

/** Where someone's head is on the stage at a time, in the pose they show then (as the continuity check sees it). */
function headOf(a: StageActor, ms: number, headAt: HeadPlace): { x: number; y: number } {
  const pose = a.poses[poseIndexAt(a.poses, ms)]!;
  const flip = facingAt(a, ms);
  return { x: actorXAt(a, ms) + headAt({ height: a.height, flip }, pose), y: a.y - a.height * (pose.scale ?? 1) * 0.8 };
}

/**
 * Whether a cut reframes someone whose head is at `head` on the stage as one shot ends: the camera opening the next
 * (`camB`) shows it `POSE_PACE.move` of the frame or more from where the last one (`camA`) did, or shows them
 * `POSE_PACE.size` larger or smaller. The camera's change alone: someone who moves or changes size at the cut is the
 * continuity check's MOVE or SIZE, and a pose's own change of head (sitting down) is no reframing.
 */
export function reframedAtCut(camA: CameraPose, camB: CameraPose, head: { x: number; y: number }): boolean {
  const ax = 0.5 + camA.zoom * (head.x - 0.5 - camA.x);
  const ay = 0.5 + camA.zoom * (head.y - 0.5 - camA.y);
  const bx = 0.5 + camB.zoom * (head.x - 0.5 - camB.x);
  const by = 0.5 + camB.zoom * (head.y - 0.5 - camB.y);
  return Math.hypot(bx - ax, by - ay) >= POSE_PACE.move || Math.abs(camB.zoom / camA.zoom - 1) >= POSE_PACE.size;
}

/** The drawing someone shows at a time, or '' where there is no one of that id. */
const drawnAt = (p: RenderStageParams, who: string, ms: number): string => {
  const a = p.actors.find((x) => x.id === who);
  return a ? a.poses[poseIndexAt(a.poses, Math.max(0, ms))]!.sprite : '';
};

/**
 * The takes and set-downs of a shot (reach.ts handsOn), each as who, which way, what and when, and the drawings they
 * show just before and as they do it.
 */
const handsOf = (p: RenderStageParams, sceneMs: number): string[] =>
  handsOn(p, sceneMs)
    .map((h) => `${h.who}|${h.way}|${p.props[h.prop]!.sprite}|${h.atMs}|${h.out ? 'out' : 'in'}|${drawnAt(p, h.who, h.atMs - 1)}|${drawnAt(p, h.who, h.atMs)}`)
    .sort();

/**
 * Whether a shot's poses changed so it has the same takes and set-downs as before (none further out of reach), each
 * done in the same drawings as before: a pose held or left out never moves a change of drawing off the moment a thing
 * is taken up or set down.
 */
export function sameHands(before: RenderStageParams, after: RenderStageParams, sceneMs: number): boolean {
  const was = handsOf(before, sceneMs);
  const now = handsOf(after, sceneMs);
  return was.length === now.length && was.every((h, i) => h === now[i]);
}

/** The scenes the pass reads: a stage scene's params, its length and how it is cut into. */
export interface PacedScene {
  template: string;
  params: unknown;
  startMs: number;
  endMs: number;
  transitionIn?: string | undefined;
}

/** Whether a scene is a stage scene, with its params. */
const stageOf = (s: PacedScene | undefined): RenderStageParams | null => (s?.template === 'stage' ? (s.params as RenderStageParams) : null);

/**
 * The pose changes moved onto the cuts that reframe people (see the file's comment): by scene (its place in `scenes`),
 * the scene so changed and a note, where `ok` (the caller's test that the shot is as good as before in all else) keeps
 * it. Only a straight cut from the shot before, of the same place: after a fade, a dip or a cutaway the pose they had
 * is not carried on (KI-762 keeps it at a straight cut only).
 */
export function posesAtCuts(
  scenes: readonly PacedScene[],
  o: { headAt: HeadPlace; ok: (index: number, before: RenderStageParams, after: RenderStageParams) => RenderStageParams | null },
): Map<number, { params: RenderStageParams; notes: string[] }> {
  const out = new Map<number, { params: RenderStageParams; notes: string[] }>();
  scenes.forEach((s, j) => {
    const B = stageOf(s);
    const A = stageOf(scenes[j - 1]);
    if (!A || !B || (s.transitionIn && s.transitionIn !== 'cut')) return;
    const place = placeOfSet(B.set);
    if (!place || placeOfSet(A.set) !== place) return;
    const prev = scenes[j - 1]!;
    const tA = Math.max(0, prev.endMs - prev.startMs - 1);
    const camA = cameraAt(A.camera.keys, tA);
    const camB = cameraAt(B.camera.keys, 0);
    // Each person standing in the shot before as it ends, met once by the nearest of theirs here from the first frame.
    const before = A.actors.filter((a) => (a.enter.from === 'here' || a.enter.atMs <= tA) && (!a.exit || a.exit.atMs > tA) && personOf(a) !== null);
    const used = new Set<StageActor>();
    let moved = 0;
    const actors = B.actors.map((b) => {
      if (b.enter.from !== 'here' || b.enter.atMs !== 0 || b.poses.length < 2) return b;
      const [kept, own] = b.poses as [StagePose, StagePose];
      if (own.sprite === kept.sprite || own.atMs > kept.atMs + POSE_PACE.seenMs || onTheMove(own.sprite) || onTheMove(kept.sprite)) return b;
      const who = personOf(b);
      const there = before
        .filter((a) => !used.has(a) && personOf(a) === who && a.poses[poseIndexAt(a.poses, tA)]!.sprite === kept.sprite)
        .sort((u, v) => Math.abs(actorXAt(u, tA) - b.x) - Math.abs(actorXAt(v, tA) - b.x))[0];
      if (!there) return b;
      used.add(there);
      if (!reframedAtCut(camA, camB, headOf(there, tA, o.headAt))) return b;
      moved++;
      return { ...b, poses: [{ ...own, atMs: kept.atMs }, ...b.poses.slice(2)] };
    });
    if (!moved) return;
    const ok = o.ok(j, B, { ...B, actors });
    if (!ok) return;
    out.set(j, {
      params: ok,
      notes: [`${moved} person(s) take this shot's pose at the cut, which reframes them: a change of pose a moment after it read as a flicker (HOLD-1, KI-883)`],
    });
  });
  return out;
}

/** The times a person shows each pose: from its own time (or their coming on) to the next one's (or their going, or the shot's end). */
function shownSpans(a: StageActor, sceneMs: number): { from: number; to: number }[] {
  const on = a.enter.from === 'here' ? 0 : a.enter.atMs;
  const off = Math.min(sceneMs, a.exit?.atMs ?? sceneMs);
  return a.poses.map((pose, k) => ({ from: Math.max(on, pose.atMs), to: Math.min(off, a.poses[k + 1]?.atMs ?? off) }));
}

/**
 * Whether pose `k` of a person is shown too briefly to read (see the file's comment): between two other poses, all
 * three standing (no walk), for less than `POSE_PACE.seenMs`, and not a beat of a repeated action (the one after it
 * the one before it again, or a drawing they show more than once in the shot).
 */
function tooBrief(a: StageActor, k: number, sceneMs: number): boolean {
  const poses = a.poses;
  if (k < 1 || k >= poses.length - 1) return false;
  const [prev, here, next] = [poses[k - 1]!, poses[k]!, poses[k + 1]!];
  if (prev.sprite === here.sprite || here.sprite === next.sprite || prev.sprite === next.sprite) return false;
  if (onTheMove(prev.sprite) || onTheMove(here.sprite) || onTheMove(next.sprite)) return false;
  const repeated = (sprite: string) => poses.filter((x) => x.sprite === sprite).length > 1;
  if (repeated(here.sprite) || repeated(next.sprite)) return false;
  const span = shownSpans(a, sceneMs)[k]!;
  if (span.from !== here.atMs || span.to !== next.atMs) return false;
  return span.to - span.from < POSE_PACE.seenMs;
}

/**
 * A shot's poses each shown long enough to read (see the file's comment): every pose too brief is held
 * `POSE_PACE.seenMs`, the next change put back where the pose after it still shows as long before its own next change
 * (or the person's going, or the shot's end) and a walk does not start sooner; else left out, the one before showing
 * until the one after. `ok` is the caller's test that the shot is as good as before in all else.
 */
export function posesHeld(p: RenderStageParams, sceneMs: number, ok: (before: RenderStageParams, after: RenderStageParams) => RenderStageParams | null): { params: RenderStageParams; notes: string[] } {
  let now = p;
  let held = 0;
  let dropped = 0;
  for (let n = 0; n < now.actors.length; n++) {
    for (let k = 1; k < now.actors[n]!.poses.length - 1; k++) {
      const a = now.actors[n]!;
      if (!tooBrief(a, k, sceneMs)) continue;
      const poses = a.poses;
      const at = poses[k]!.atMs + POSE_PACE.seenMs;
      const ends = Math.min(sceneMs, a.exit?.atMs ?? sceneMs, poses[k + 2]?.atMs ?? sceneMs);
      const walkFrom = a.walk && a.walk.atMs >= poses[k + 1]!.atMs ? a.walk.atMs : Infinity;
      const tries: { poses: StagePose[]; how: 'held' | 'dropped' }[] = [];
      if (ends - at >= POSE_PACE.seenMs && at <= walkFrom) tries.push({ poses: poses.map((x, i) => (i === k + 1 ? { ...x, atMs: at } : x)), how: 'held' });
      tries.push({ poses: poses.filter((_, i) => i !== k), how: 'dropped' });
      for (const t of tries) {
        const next = { ...now, actors: now.actors.map((x, i) => (i === n ? { ...x, poses: t.poses } : x)) };
        if (!sameHands(now, next, sceneMs)) continue;
        const good = ok(now, next);
        if (!good) continue;
        now = good;
        if (t.how === 'held') held++;
        else {
          dropped++;
          k--;
        }
        break;
      }
    }
  }
  if (now === p) return { params: p, notes: [] };
  const notes = [
    ...(held ? [`${held} pose(s) held ${POSE_PACE.seenMs} ms: shown for less between two others they read as a flicker (HOLD-1, KI-883)`] : []),
    ...(dropped ? [`${dropped} pose(s) shown for under ${POSE_PACE.seenMs} ms between two others left out, with no room to hold them: they read as a flicker (HOLD-1, KI-883)`] : []),
  ];
  return { params: now, notes };
}
