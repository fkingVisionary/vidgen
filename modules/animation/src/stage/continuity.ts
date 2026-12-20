import { RENDER_LIMITS, type AnimationCheck, type RenderStageParams, type StageActor, type StageMotion } from '@docengine/core';
import { actorXAt, cameraAt, facingAt, poseIndexAt, propAt, propMirroredAt, type CameraPose } from '@docengine/render';
import { FRAMING_CUT, plainChange } from './framing.ts';
import { cutOffAt, heldBox, poseShift, thingCutAt, type SpriteAspect } from './motion.ts';
import { thingName } from './framed.ts';
import { blinksIn, blinksOut, inView } from './arrivals.ts';
import { handsOn } from './reach.ts';
import { breaths, moveSize, moveSpan, openingKeepsPace, paceMs, wobbles } from './camera-pace.ts';
import { aboardIn } from './aboard.ts';
import { hasCloseUp, namedIn, smallNamed, type HeardWord } from './closeups.ts';
import { COPIES_HIDDEN, COPIES_SEEN_MS, hiddenShare } from './copies.ts';
import { aloftAt } from './flight.ts';
import { placeOfSet } from './place.ts';
import { AT_THE_CUT_MS, LEAVE_AFTER_MS, personOf, type HeadPlace } from './places.ts';
import { standingPose } from './walking.ts';
import { reframedAtCut } from './pose-pace.ts';
import { SAME_SPOT, SEEN_SCALE, TAKE_SEEN_MS, brought, inSet, stillThere, takersOf, thingItself } from './prop-cuts.ts';
import { FRAME_ASPECT, flies, isInsertCard } from './rules.ts';
import { thoughtFaultAt } from './thoughts.ts';
import { SAME_LINE } from './scale.ts';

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
 *   where they stand was in its frame; at a straight cut, so is someone who went off during the first shot and pops
 *   up where they stand within AT_THE_CUT_MS of the second's start (KI-795: story 1 rebuilt walked its crews off and
 *   popped them back 40 ms into the next shot; someone new to the place popping up is a POP, below);
 * - REFRAME (a straight cut only): the camera changed a little, neither the same framing nor a plain change (KI-734).
 * And the objects in the place (KI-766), each drawing's copies matched nearest first:
 * - VANISH: an object there when the first shot ends is not there when the second opens, though where it was is in its
 *   frame (after a cutaway, one that comes back later in the shot, or one nothing says went, KI-797: the story did
 *   not show it elsewhere meanwhile, no one in the new shot has it in hand at the cut, and no one who stood by it has
 *   gone; one someone takes up later in the shot is where it was until then, KI-809, and one someone brought on is
 *   not it);
 * - APPEAR: an object there from the second shot's first frame was not there when the first ended, though where it is
 *   was in its frame (KI-807: the scene builder brings such an object on a beat after the cut, growing in, where it can:
 *   arrivals.ts; newAtCuts says which they are);
 * - MOVE: an object there on both sides of the cut is elsewhere, by at least MOVE_MIN of the frame's width (after a
 *   cutaway, not one the story showed in a shot between: it may have been moved meanwhile);
 * - SIZE, TURN (KI-802): an object there on both sides is drawn larger or smaller, by at least OBJECT_SIZE_MIN, or (a
 *   straight cut only) mirrored. What flies is carried over a cut at its size, facing the way it faced (flight.ts);
 *   this says where anything was not. After a cutaway a thing may have turned round, and what stands on the ground on
 *   both sides is still the size it was (KI-804). What hangs in the air is not held to a cutaway: gone when the story
 *   comes back, it flew on; there when it was not, it flew in; down where it was up, it landed.
 * A dissolve between the two is time passing: it is not checked; nor is a dip through black into the second after
 * shots of other places (KI-884: a move in time, as a dip is at a straight cut).
 *
 * And within each shot (KI-726), whatever its place:
 * - POP (KI-827): someone pops up from nothing in the shot, growing in where they stand, their head in the camera's
 *   picture as they do (popsIn; not one out and back at a cut within one place, whose is an APPEAR above, nor one
 *   standing here when the place's last shot ended and back where they stand, whose is a VANISH). Story 1 as
 *   the system stages it had 57 people pop up so, 18 of them 300 ms or more into their shot; its reviewers saw them
 *   appear from nowhere. The scene builder has them there from the cut, or walk on by a side, where it can (places.ts
 *   noPopIns): this says where one still pops up.
 * - GONE (KI-828): someone shrinks away to nothing in the shot, going off where they stand before it ends, their head
 *   in the camera's picture as they do (popsAway). Story 1 as the system stages it had 11 people go so, 10 of them
 *   with a second or more of their shot left, most for want of a way off clear of the narrator's corner (KI-814). The
 *   scene builder has them walk off by a side, or stay to the shot's end, where it can (places.ts noPopAways): this
 *   says where one still goes so.
 * - GLIDE (KI-859): someone walks on or off by a side in a drawing not on the move, a standing figure slid across the
 *   floor (glideFlags). Story 1 as the system stages it had 31 so (13 on, 18 off). The scene builder walks them in a
 *   walking drawing of theirs holding what they hold (walking.ts walksInStride): this says where one still glides.
 * - GROW: someone's head is drawn larger or smaller from one pose to the next, by at least GROW_MIN (`headSize`: each
 *   drawing's head against its height, pose-scale.ts; each pose at its own scale). Poses are sized so that it is not:
 *   this says where the measures of a drawing disagree, or a pose was sized by hand.
 * - CROP (KI-801): someone standing on stage is drawn past the picture's edge, by at least CROP_MIN of the frame (the
 *   pose they show as it is drawn, `aspect`: each picture's shape). Every camera is framed to hold everyone from head
 *   to feet (motion.ts keepActorsInFrame), and no later step may cut off someone it held: this says where one did.
 *   Not someone still there at a cut whom the shot does not stage, walking off just after it (KI-792: the shot is
 *   framed without them).
 * - OVERLAP (KI-803): two large objects (`large`: a vehicle, a machine) standing still on one ground line reach into
 *   each other, by more than OVERLAP_MIN of the frame's width, when the shot opens or when it ends (`aspect`: their
 *   pictures' shapes). The staging stands them side by side (scale.ts largeApart, and largeClear once the place's
 *   objects are carried on): this says where one still stands in another. What flies, and what is on the move at that
 *   moment, is not measured.
 * - BLINK (KI-807): an object comes on in the middle of the shot, in the picture, at a size a viewer sees, from one
 *   frame to the next (arrivals.ts blinksIn): not set down by someone drawn holding one like it (no one holds a large
 *   object, KI-810), nor coming with a shape. The scene builder has such an object grow in where it can: this says where one still blinks in. Or one
 *   goes off so (KI-809, blinksOut): not into the hands of someone then drawn holding one like it.
 * - STACK (KI-808): two copies of one drawing drawn one over the other, more than COPIES_HIDDEN of one hidden behind the
 *   other while both stand still in the camera's picture, for COPIES_SEEN_MS or longer (`aspect`: their pictures'
 *   shapes): a viewer sees one where the story has two. The scene builder sets such copies side by side (copies.ts
 *   copiesApart): this says where two are still drawn as one. Large objects are OVERLAP's; what flies, rides on a
 *   shape, is part of the set or is a picture in a thought bubble is not measured.
 */

/** The most shots of other places between two shots of one place that are still checked against each other. */
export const MAX_CUTAWAYS = 2;
/** A head moved by at least this share of the frame's width at a cut is a jump (24 px of a 1920 px frame). */
export const MOVE_MIN = 0.0125;
/** A person drawn this share of their height taller or shorter at a cut has grown or shrunk (13 px of a 1080-line frame's 0.6-tall person). */
export const SIZE_MIN = 0.02;
/**
 * An object drawn this share of its size larger or smaller at a cut has grown or shrunk (KI-802). Every shot of a
 * place draws a thing one size (KI-804, set-scale.ts: its size against the set's adult), so 3% is a fault; it was 10%
 * while a thing took its own shot's scale, and a helicopter 9.8% smaller at a cut went uncounted.
 */
export const OBJECT_SIZE_MIN = 0.03;
/** ...and by at least this much of the frame's height: under it no one sees it (a coin 0.03 tall drawn 0.029). */
export const OBJECT_SIZE_SEEN = 0.002;
/** A head drawn this much larger or smaller from one pose to the next has grown or shrunk (KI-726). */
export const GROW_MIN = 0.15;
/** Someone drawn this share of the frame past its edge is cut off by it (11 px of a 1080-line frame, 19 px across it). */
export const CROP_MIN = 0.01;

export type ContinuityKind = 'VANISH' | 'APPEAR' | 'POP' | 'GONE' | 'GLIDE' | 'BLINK' | 'CROP' | 'MOVE' | 'SIZE' | 'GROW' | 'POSE' | 'TURN' | 'REFRAME' | 'OVERLAP' | 'STACK' | 'THOUGHT' | 'BREATH' | 'WOBBLE' | 'WHIP' | 'SMALL' | 'ABOARD' | 'REACH';

/** What the check may be told besides the scenes. */
export interface ContinuityOptions {
  /** A drawing's head against its picture's height (pose-scale.ts: its disc); undefined: not measured, not checked. */
  headSize?: ((sprite: string) => number | undefined) | undefined;
  /** Whether a prop's drawing is a large object (a vehicle, a machine: no one walks off with it, KI-797). */
  large?: ((sprite: string) => boolean) | undefined;
  /** Each picture's shape, its width against its height (CROP measures a pose as drawn); absent: a standing figure's. */
  aspect?: SpriteAspect | undefined;
  /**
   * The large things each scene is about, by its id (FRAME-1, KI-837, framed.ts thingsAbout): CROP also flags one
   * standing still on stage that is cut off at the frame's edge. Absent: things are not checked.
   */
  about?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  /**
   * The words heard over each scene, by its id (CLOSE-1, KI-846, closeups.ts heardOver): SMALL flags a thing a shot
   * names that is too small to read with no close-up of it. Absent: not checked.
   */
  heard?: ReadonlyMap<string, readonly HeardWord[]> | undefined;
  /**
   * The sentences heard over each scene, by its id, and each vehicle's drawing → its kind (INSIDE-1, KI-848, aboard.ts):
   * ABOARD flags a thing the words put inside a vehicle the shot stages that is drawn beside it. Absent: not checked.
   */
  aboard?: { sentences: ReadonlyMap<string, readonly string[]>; vehicles: ReadonlyMap<string, string> } | undefined;
  /** How the stage moves its things (a thing's size as it comes on); default the cartoon's. */
  motion?: StageMotion | undefined;
  /** Whether GLIDE flags someone walking on or off by a side in a drawing not on the move (KI-859). Absent: not checked. */
  glides?: boolean | undefined;
}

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
  /** How far: a MOVE's head move, a REFRAME's picture move, a CROP's reach past the edge and a THOUGHT's tail off the nearest head, shares of the frame; a SIZE's change, a share of their height; a GROW's, of their head; a REACH's, their heights from the thing. */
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
/** An object as seen at a moment: its drawing, where it is in the set, how tall it is drawn there (a share of the frame's height) and whether mirrored. */
interface SeenObject {
  /** The prop's place in its scene's props. */
  index: number;
  sprite: string;
  x: number;
  y: number;
  drawn: number;
  mirrored: boolean;
  /** In the air then (a thing that flies, off the ground). */
  aloft: boolean;
}
/**
 * The objects on the stage at a moment (a prop riding on a shape goes with the shape, an insert card is not the place, and
 * a piece of the set, KI-787, is the set), drawn at a size a viewer sees: one drawn at none was taken up (KI-809: it is
 * in someone's hands), as the scene builder has it (prop-cuts.ts objectsLeft). A thing that flies is there however far
 * off it is.
 */
const objectsAt = (p: RenderStageParams, ms: number): SeenObject[] =>
  isInsertCard(p)
    ? []
    : p.props.flatMap((prop, index) => {
        if (prop.attachTo !== undefined || prop.piece) return [];
        const s = propAt(prop, ms, 'calm');
        if (!s || (s.scale < SEEN_SCALE && !(flies(prop) && prop.flight))) return [];
        return [{ index, sprite: prop.sprite, x: s.x, y: s.y, drawn: prop.height * s.scale, mirrored: propMirroredAt(prop, ms), aloft: aloftAt(prop, s.y) }];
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
  return { who, actor: a, x: actorXAt(a, ms) + headAt({ height: a.height, flip }, pose), y: a.y - a.height * (pose.scale ?? 1) * 0.8, flip, pose: poseName(pose.sprite), sprite: pose.sprite };
}

const ORDER: readonly ContinuityKind[] = ['VANISH', 'APPEAR', 'POP', 'GONE', 'GLIDE', 'BLINK', 'REACH', 'OVERLAP', 'STACK', 'CROP', 'THOUGHT', 'ABOARD', 'SMALL', 'MOVE', 'SIZE', 'GROW', 'REFRAME', 'WHIP', 'BREATH', 'WOBBLE', 'POSE', 'TURN'];

/** The people standing on stage in a shot whom the frame's edge cuts off (CROP, KI-801): each once, at their worst. */
/** Two large objects standing in each other by more than this share of the frame's width are flagged (scale.ts LARGE_TOUCH). */
export const OVERLAP_MIN = 0.01;

/** OVERLAP: large objects standing in each other when the shot opens or ends (see the file's comment). */
function overlapFlags(s: ContinuityScene, large: (sprite: string) => boolean, aspect: SpriteAspect): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  if (isInsertCard(p)) return [];
  const last = Math.max(0, s.endMs - s.startMs - 1);
  const frame = 1000 / RENDER_LIMITS.fps;
  let worst: { by: number; names: string; at: string } | null = null;
  for (const [ms, at] of [[0, 'opens'], [last, 'ends']] as const) {
    const standing = p.props.flatMap((prop) => {
      if (!large(prop.sprite) || prop.attachTo !== undefined || prop.piece) return [];
      const here = propAt(prop, ms, 'calm');
      const near = propAt(prop, ms === 0 ? Math.min(last, frame) : Math.max(0, ms - frame), 'calm');
      if (!here || !near || aloftAt(prop, here.y) || Math.abs(here.x - near.x) > 1e-3 || here.x <= 0 || here.x >= 1) return [];
      const h = prop.height * here.scale;
      return [{ name: poseName(prop.sprite), x: here.x, feet: here.y + h / 2, w: (h * (aspect(prop.sprite) ?? 1)) / FRAME_ASPECT }];
    });
    for (let m = 0; m < standing.length; m++)
      for (let n = m + 1; n < standing.length; n++) {
        const [u, v] = [standing[m]!, standing[n]!];
        if (Math.abs(u.feet - v.feet) > SAME_LINE) continue;
        const by = Math.min(u.x + u.w / 2, v.x + v.w / 2) - Math.max(u.x - u.w / 2, v.x - v.w / 2);
        if (by > OVERLAP_MIN && (!worst || by > worst.by)) worst = { by, names: `${u.name} and ${v.name}`, at };
      }
  }
  if (!worst) return [];
  return [{ kind: 'OVERLAP', scene: s.id, from: s.id, cutaways: 0, object: worst.names, size: worst.by, detail: `OVERLAP ${s.id} objects ${worst.names}: standing in each other by ${pct(worst.by)} of the frame as the shot ${worst.at}` }];
}

/** STACK: copies of one drawing drawn one over the other (see the file's comment): each drawing once, at its worst. */
function stackFlags(s: ContinuityScene, aspect?: SpriteAspect, large?: (sprite: string) => boolean): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  if (isInsertCard(p)) return [];
  const fps = RENDER_LIMITS.fps;
  const frame = 1000 / fps;
  const last = Math.max(0, s.endMs - s.startMs - 1);
  const frames = Math.max(1, Math.round(((s.endMs - s.startMs) * fps) / 1000));
  const groups = new Map<string, RenderStageParams['props']>();
  for (const prop of p.props) {
    if (prop.attachTo !== undefined || prop.piece || large?.(prop.sprite) || !thingItself(p, prop)) continue;
    groups.set(prop.sprite, [...(groups.get(prop.sprite) ?? []), prop]);
  }
  const out: ContinuityFlag[] = [];
  for (const [sprite, props] of groups) {
    if (props.length < 2) continue;
    let worst = 0;
    let count = 0;
    let first = 0;
    for (let f = 0; f < frames; f++) {
      const ms = f * frame;
      const near = f > 0 ? ms - frame : Math.min(last, frame);
      // Each copy drawn still at this frame, at a size a viewer sees, in the set's picture and the camera's.
      const still = props.flatMap((prop) => {
        const here = propAt(prop, ms, 'calm');
        const by = propAt(prop, near, 'calm');
        if (!here || !by || here.scale < SEEN_SCALE || !inSet(here.x, here.y) || !inView(p, ms, here.x, here.y) || aloftAt(prop, here.y)) return [];
        if (Math.abs(here.x - by.x) > 1e-3 || Math.abs(here.y - by.y) > 1e-3 || Math.abs(here.scale - by.scale) > 1e-3) return [];
        const h = prop.height * here.scale;
        return [{ x: here.x, y: here.y, h, w: (h * (aspect?.(prop.sprite) ?? 1)) / FRAME_ASPECT }];
      });
      let share = 0;
      for (let m = 0; m < still.length; m++) for (let n = m + 1; n < still.length; n++) share = Math.max(share, hiddenShare(still[m]!, still[n]!));
      if (share <= COPIES_HIDDEN) continue;
      if (!count) first = ms;
      count++;
      worst = Math.max(worst, share);
    }
    const long = Math.round(count * frame);
    if (long < COPIES_SEEN_MS) continue;
    const name = poseName(sprite);
    out.push({ kind: 'STACK', scene: s.id, from: s.id, cutaways: 0, object: name, size: worst, detail: `STACK ${s.id} ${name}: two copies drawn one over the other, ${pct(worst)} of one hidden, for ${long} ms from ${Math.round(first)} ms (a viewer sees one)` });
  }
  return out;
}

function cropFlags(s: ContinuityScene, aspect?: SpriteAspect, about?: ReadonlySet<string>): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  const fps = RENDER_LIMITS.fps;
  const frames = Math.max(1, Math.round(((s.endMs - s.startMs) * fps) / 1000));
  // A large thing the shot's words name, standing still on stage, cut off at the frame's edge (FRAME-1, KI-837): once,
  // at its worst, by its drawing's name.
  const things = about?.size
    ? p.props.flatMap((prop): ContinuityFlag[] => {
        if (!about.has(prop.sprite)) return [];
        const box = heldBox(prop, aspect);
        if (!box) return [];
        let worst: NonNullable<ReturnType<typeof thingCutAt>> | null = null;
        let count = 0;
        let first = 0;
        for (let f = 0; f < frames; f++) {
          const ms = (f * 1000) / fps;
          const cut = thingCutAt(p, box, ms);
          if (!cut || cut.by < CROP_MIN) continue;
          if (!count) first = ms;
          count++;
          if (!worst || cut.by > worst.by) worst = cut;
        }
        if (!worst) return [];
        const name = thingName(prop.sprite);
        return [{ kind: 'CROP', scene: s.id, from: s.id, cutaways: 0, object: name, size: worst.by, detail: `CROP ${s.id} ${name}: the thing the shot is about cut off at the ${worst.side} of the frame, by ${pct(worst.by)} of it at most, for ${Math.round((count * 1000) / fps)} ms from ${Math.round(first)} ms` }];
      })
    : [];
  return [...p.actors.flatMap((a): ContinuityFlag[] => {
    // Still here at the cut and walking off just after it (KI-792): the shot is framed without them.
    if (a.enter.from === 'here' && a.enter.atMs === 0 && a.exit && a.exit.atMs <= LEAVE_AFTER_MS) return [];
    let worst: NonNullable<ReturnType<typeof cutOffAt>> | null = null;
    let count = 0;
    let first = 0;
    for (let f = 0; f < frames; f++) {
      const ms = (f * 1000) / fps;
      const cut = cutOffAt(p, a, ms, aspect);
      if (!cut || cut.by < CROP_MIN) continue;
      if (!count) first = ms;
      count++;
      if (!worst || cut.by > worst.by) worst = cut;
    }
    if (!worst) return [];
    const who = personOf(a) ?? a.id;
    return [{ kind: 'CROP', scene: s.id, from: s.id, cutaways: 0, who, size: worst.by, detail: `CROP ${s.id} ${who}: cut off at the ${worst.side} of the frame, by ${pct(worst.by)} of it at most, for ${Math.round((count * 1000) / fps)} ms from ${Math.round(first)} ms` }];
  }), ...things];
}

/** A thought bubble up this long trailing to no one is flagged (a frame as its thinker sets off is not seen). */
export const THOUGHT_SEEN_MS = 100;

/** THOUGHT (KI-806, thoughts.ts): a thought bubble up with no one on stage to think it, or its tail trailing to no one: each once, at its worst. */
function thoughtFlags(s: ContinuityScene): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  const fps = RENDER_LIMITS.fps;
  const frames = Math.max(1, Math.round(((s.endMs - s.startMs) * fps) / 1000));
  return p.shapes.flatMap((sh): ContinuityFlag[] => {
    if (sh.kind !== 'bubble') return [];
    let worst: { why: string; by: number } | null = null;
    let count = 0;
    let first = 0;
    for (let f = 0; f < frames; f++) {
      const ms = (f * 1000) / fps;
      const fault = thoughtFaultAt(p, sh, ms);
      if (!fault) continue;
      if (!count) first = ms;
      count++;
      if (!worst || fault.by > worst.by) worst = fault;
    }
    const long = Math.round((count * 1000) / fps);
    if (!worst || long < THOUGHT_SEEN_MS) return [];
    return [{ kind: 'THOUGHT', scene: s.id, from: s.id, cutaways: 0, size: worst.by, detail: `THOUGHT ${s.id} bubble ${sh.id}: ${worst.why}, for ${long} ms from ${Math.round(first)} ms` }];
  });
}

/** BREATH (KI-825, camera-pace.ts): the camera moving in and straight back out (or out and back in) in a shot, each once. */
function breathFlags(s: ContinuityScene): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  return breaths(p.camera.keys).map((b) => ({
    kind: 'BREATH' as const,
    scene: s.id,
    from: s.id,
    cutaways: 0,
    size: Math.min(Math.abs(b.a.change), Math.abs(b.b.change)),
    detail: `BREATH ${s.id}: the camera zooms ${b.a.change > 0 ? 'in' : 'out'} ${pct(Math.abs(b.a.change))} by ${Math.round(b.a.toMs)} ms and straight back ${b.a.change > 0 ? 'out' : 'in'} ${pct(Math.abs(b.b.change))} from ${Math.round(b.b.fromMs)} ms, ${Math.max(0, Math.round(b.holdMs))} ms between (at least ${b.leastMs})`,
  }));
}

/** WOBBLE (KI-865, camera-pace.ts): the camera panning one way and straight back in a shot, each once. */
function wobbleFlags(s: ContinuityScene): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  const ways = (by: number, axis: 'x' | 'y') => (axis === 'x' ? (by > 0 ? 'right' : 'left') : by > 0 ? 'down' : 'up');
  return wobbles(p.camera.keys).map((w) => ({
    kind: 'WOBBLE' as const,
    scene: s.id,
    from: s.id,
    cutaways: 0,
    size: Math.min(Math.abs(w.a.by), Math.abs(w.b.by)),
    detail: `WOBBLE ${s.id}: the camera pans ${ways(w.a.by, w.axis)} ${pct(Math.abs(w.a.by))} of the frame by ${Math.round(w.a.toMs)} ms and straight back ${ways(w.b.by, w.axis)} ${pct(Math.abs(w.b.by))} from ${Math.round(w.b.fromMs)} ms, ${Math.max(0, Math.round(w.holdMs))} ms between`,
  }));
}

/** BLINK (KI-807, KI-809, arrivals.ts): the objects that come on, or go off, in the middle of the shot from one frame to the next, each once. */
function blinkFlags(s: ContinuityScene, large?: (sprite: string) => boolean): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  if (isInsertCard(p)) return [];
  return p.props.flatMap((prop): ContinuityFlag[] => {
    const name = poseName(prop.sprite);
    const off = blinksOut(p, prop, s.endMs - s.startMs, large);
    return [
      ...(blinksIn(p, prop, large) ? [{ kind: 'BLINK' as const, scene: s.id, from: s.id, cutaways: 0, object: name, detail: `BLINK ${s.id} object ${name}: comes on at ${prop.keys[0]!.atMs} ms at its size, from one frame to the next` }] : []),
      ...(off !== null ? [{ kind: 'BLINK' as const, scene: s.id, from: s.id, cutaways: 0, object: name, detail: `BLINK ${s.id} object ${name}: goes off at ${off} ms, from one frame to the next, in no one's hands` }] : []),
    ];
  });
}

/**
 * REACH (TAKE-1, KI-861, reach.ts): someone taking up a thing, or setting one down, out of their reach: further than
 * TAKE_REACH of their own heights from its near edge, or wholly above or below the span their arms reach. Each once.
 */
function reachFlags(s: ContinuityScene, large?: (sprite: string) => boolean, aspect?: SpriteAspect): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  if (isInsertCard(p)) return [];
  // Copies taken up or set down together: once, the nearest.
  const once = new Set<string>();
  return handsOn(p, s.endMs - s.startMs, { large, aspect })
    .filter((h) => {
      const key = `${h.who}|${h.way}|${h.atMs}|${p.props[h.prop]!.sprite}`;
      if (!h.out || once.has(key)) return false;
      once.add(key);
      return true;
    })
    .map((h) => {
      const a = p.actors.find((x) => x.id === h.who);
      const who = (a && personOf(a)) ?? h.who;
      const name = poseName(p.props[h.prop]!.sprite);
      const upDown = h.upDown > 0 ? `, ${h.upDown.toFixed(2)} beyond their arms up or down` : '';
      return { kind: 'REACH' as const, scene: s.id, from: s.id, cutaways: 0, who, object: name, size: Math.max(h.across, h.upDown), detail: `REACH ${s.id} object ${name}: ${h.way === 'take' ? 'taken up' : 'set down'} by ${who} at ${h.atMs} ms ${h.across.toFixed(2)} of their heights from them${upDown}` };
    });
}

/** A floor of a picture drawn with several is a place of its own (KI-781). */
const placeOf = (s: ContinuityScene | undefined) => (s?.template === 'stage' ? placeOfSet((s.params as RenderStageParams).set) : null);

/** A cut within one place as the check pairs its shots: the second against the last earlier shot of its place (k), each shot's camera at the cut. */
interface PlaceCut {
  k: number;
  /** Shots of other places between the two (0: a straight cut). */
  cutaways: number;
  A: RenderStageParams;
  B: RenderStageParams;
  /** The first shot's length: it ends then. */
  tA: number;
  camA: CameraPose;
  camB: CameraPose;
}

/**
 * Scene j's cut within its place (KI-740): null where it is not checked (not a stage scene, the first of its place,
 * more than MAX_CUTAWAYS shots of other places since the last, a straight cut faded into: a fade carries what changes
 * across it; or a cut dipped into through black, after shots of other places too: a move in time, KI-765, KI-884).
 */
function placeCut(scenes: readonly ContinuityScene[], j: number): PlaceCut | null {
  const b = scenes[j]!;
  const place = placeOf(b);
  if (!place) return null;
  let k = j - 1;
  while (k >= 0 && placeOf(scenes[k]) !== place) k--;
  const cutaways = j - k - 1;
  if (k < 0 || cutaways > MAX_CUTAWAYS) return null;
  if (b.transitionIn === 'dip' || (!cutaways && b.transitionIn === 'fade')) return null;
  const a = scenes[k]!;
  const A = a.params as RenderStageParams;
  const B = b.params as RenderStageParams;
  const tA = a.endMs - a.startMs;
  return { k, cutaways, A, B, tA, camA: cameraAt(A.camera.keys, Math.max(0, tA - 1)), camB: cameraAt(B.camera.keys, 0) };
}

/**
 * How someone seen as a shot of a place ends (`p`) is seen as its next shot opens (`q`), each change where the check
 * flags it: their head moved (a share of the frame, in the new shot: MOVE), drawn taller or shorter (SIZE), in another
 * pose (POSE; after a cutaway, sitting down or getting up is not one), facing the other way (TURN).
 */
function changedAtCut(p: Seen, q: Seen, c: PlaceCut, seated?: (sprite: string) => boolean): { moved: number | null; grown: number | null; posed: boolean; turned: boolean } {
  const ratio = Math.max(c.camA.zoom, c.camB.zoom) / Math.min(c.camA.zoom, c.camB.zoom);
  const moved = (q.x - p.x) * c.camB.zoom;
  const grown = q.actor.height / p.actor.height - 1;
  const sat = c.cutaways > 0 && !!seated && seated(p.sprite) !== seated(q.sprite);
  return {
    moved: Math.abs(moved) >= (ratio < FRAMING_CUT.minRatio ? 1 : 3) * MOVE_MIN ? moved : null,
    grown: Math.abs(grown) >= SIZE_MIN ? grown : null,
    posed: p.pose !== q.pose && !sat,
    turned: p.flip !== q.flip,
  };
}

/** The objects at a cut within one place (KI-766): those left when the first shot ends against those there from the second's first frame, each drawing's copies matched nearest first. */
function objectsMet(c: PlaceCut): { left: SeenObject[]; opening: SeenObject[]; met: { i: number; m: number }[]; gotA: Set<number>; gotB: Set<number> } {
  const left = objectsAt(c.A, c.tA - 1);
  const opening = objectsAt(c.B, 0);
  const twins = left.flatMap((p, i) => opening.flatMap((q, m) => (p.sprite === q.sprite ? [{ i, m, d: Math.hypot(q.x - p.x, q.y - p.y) }] : []))).sort((u, v) => u.d - v.d);
  const gotA = new Set<number>();
  const gotB = new Set<number>();
  const met: { i: number; m: number }[] = [];
  for (const { i, m } of twins) {
    if (gotA.has(i) || gotB.has(m)) continue;
    gotA.add(i);
    gotB.add(m);
    met.push({ i, m });
  }
  return { left, opening, met, gotA, gotB };
}

/**
 * The objects there from the second shot's first frame that were not there when the first ended, though where they
 * are was in its frame (APPEAR); after a cutaway, not what hangs in the air: it may have flown in meanwhile.
 */
const appearing = (c: PlaceCut, o: ReturnType<typeof objectsMet>): SeenObject[] => o.opening.filter((q, m) => !o.gotB.has(m) && seenIn(c.camA, q.x, q.y) && !(c.cutaways && q.aloft));

/**
 * The props the check finds appearing at the cuts within one place (KI-807): by scene (its place in `scenes`), the
 * places in its props of those there from its first frame that were not there when the place's shot before ended,
 * though where they are was in its frame. The scene builder brings each on a beat after the cut instead (arrivals.ts).
 */
export function newAtCuts(scenes: readonly ContinuityScene[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  scenes.forEach((_, j) => {
    const cut = placeCut(scenes, j);
    if (!cut) return;
    const props = appearing(cut, objectsMet(cut)).map((q) => q.index);
    if (props.length) out.set(j, props);
  });
  return out;
}

/**
 * By scene (its place in `scenes`), the place in them of the shot of its place its cut is compared with (placeCut: just
 * before it, or before a short cutaway). The scene builder's arrivals reads who had what in their hands as it ended.
 */
export function lastShotsOf(scenes: readonly ContinuityScene[]): Map<number, number> {
  const out = new Map<number, number>();
  scenes.forEach((_, j) => {
    const cut = placeCut(scenes, j);
    if (cut) out.set(j, cut.k);
  });
  return out;
}

/** Who is standing in the place when the first shot of a cut ends (`elsewhere`: whoever a shot between showed elsewhere, not compared). */
const standingAtEnd = (c: PlaceCut, headAt: HeadPlace, elsewhere: ReadonlySet<string | null> = new Set()): Seen[] =>
  c.A.actors
    .filter((x) => !x.exit && x.enter.atMs <= c.tA)
    .map((x) => seenAt(x, c.tA, headAt))
    .filter((s): s is Seen => s !== null && !elsewhere.has(s.who));

/**
 * At a straight cut within one place, those of the second shot who went off during the first and pop up where they
 * stand within AT_THE_CUT_MS of its start, where the first shot's last frame showed that place (KI-795): out and back
 * at the cut. Not someone standing there when the first ended (`before`: theirs is a VANISH), nor someone new to the
 * place (an entrance). By their place in the second shot's actors, as seen as they pop up.
 */
const poppingBack = (c: PlaceCut, before: readonly Seen[], headAt: HeadPlace): { index: number; seen: Seen }[] =>
  c.cutaways
    ? []
    : c.B.actors.flatMap((x, index) => {
        if (x.enter.from !== 'none' || x.enter.atMs >= AT_THE_CUT_MS) return [];
        const q = seenAt(x, x.enter.atMs, headAt);
        if (!q || before.some((p) => p.who === q.who) || !c.A.actors.some((y) => personOf(y) === q.who) || !inFrame(c.camA, q)) return [];
        return [{ index, seen: q }];
      });

/**
 * The people the check finds out and back at the cuts within one place (KI-795, KI-812): by scene (its place in
 * `scenes`), the places in its actors of those who went off during the place's shot just before and pop up where they
 * stand as it opens (APPEAR). The scene builder walks them back on instead where it can (places.ts walkBackOn).
 */
export function backAtCuts(scenes: readonly ContinuityScene[], headAt: HeadPlace = poseShift): Map<number, number[]> {
  const out = new Map<number, number[]>();
  scenes.forEach((_, j) => {
    const cut = placeCut(scenes, j);
    if (!cut || cut.cutaways) return;
    const back = poppingBack(cut, standingAtEnd(cut, headAt), headAt).map((b) => b.index);
    if (back.length) out.set(j, back);
  });
  return out;
}

/** Someone popping up from nothing in a shot (KI-827), as the check finds them (popsIn). */
export interface PopIn {
  /** Their place in the shot's actors. */
  index: number;
  /** Within AT_THE_CUT_MS of the shot's start: an entrance timed by its first word, which being there from its first frame plays as the cut. */
  early: boolean;
  /**
   * There from the shot's first frame, they would appear at the cut (APPEAR): a cut within one place whose last shot
   * showed where they stand, they not standing there when it ended (nor seen elsewhere meanwhile).
   */
  newAtCut: boolean;
  /**
   * Someone of theirs stood here in the new shot's picture when the place's last shot ended, and is not there from its
   * first frame: the VANISH above, gone at the cut and back where they stand. Not a POP of its own; the builder has
   * them there from the cut first.
   */
  returning: boolean;
}

/**
 * Scene j's people who pop up from nothing (POP, KI-827): a person coming on where they stand ('none'), their head in
 * the camera's picture as they do; not one out and back at a cut within one place (poppingBack: an APPEAR), by their
 * place in its actors. One back where they stand after standing here at the cut (returning) is the VANISH's.
 */
function poppingIn(scenes: readonly ContinuityScene[], j: number, headAt: HeadPlace): (PopIn & { seen: Seen })[] {
  const s = scenes[j]!;
  if (s.template !== 'stage') return [];
  const p = s.params as RenderStageParams;
  if (isInsertCard(p)) return [];
  const sceneMs = s.endMs - s.startMs;
  const cut = placeCut(scenes, j);
  const elsewhere = cut ? new Set(scenes.slice(cut.k + 1, j).flatMap((x) => (x.template === 'stage' ? (x.params as RenderStageParams).actors.map(personOf) : []))) : new Set<string | null>();
  const before = cut ? standingAtEnd(cut, headAt, elsewhere) : [];
  const back = new Set(cut ? poppingBack(cut, before, headAt).map((b) => b.index) : []);
  return p.actors.flatMap((x, index) => {
    const at = x.enter.atMs;
    if (x.enter.from !== 'none' || back.has(index) || at >= sceneMs || (x.exit && x.exit.atMs <= at)) return [];
    const seen = seenAt(x, at, headAt);
    if (!seen || !inFrame(cameraAt(p.camera.keys, at), seen)) return [];
    // There from the first frame, matched at the cut as the check matches people (each copy of a person once).
    const ending = before.filter((b) => b.who === seen.who).length;
    const opening = p.actors.filter((y) => y.enter.atMs === 0 && y.enter.from === 'here' && personOf(y) === seen.who).length;
    const newAtCut = !!cut && !elsewhere.has(seen.who) && ending <= opening && inFrame(cut.camA, seen);
    const returning = !!cut && ending > opening && before.some((b) => b.who === seen.who && inFrame(cut.camB, b));
    return [{ index, early: at < AT_THE_CUT_MS, newAtCut, returning, seen }];
  });
}

/**
 * The people the check finds popping up from nothing (POP, KI-827): by scene (its place in `scenes`), each such person
 * of its actors (poppingIn). The scene builder has them there from the cut, or walk on by a side, where it can
 * (places.ts noPopIns).
 */
export function popsIn(scenes: readonly ContinuityScene[], headAt: HeadPlace = poseShift): Map<number, PopIn[]> {
  const out = new Map<number, PopIn[]>();
  scenes.forEach((_, j) => {
    const pops = poppingIn(scenes, j, headAt).map(({ index, early, newAtCut, returning }) => ({ index, early, newAtCut, returning }));
    if (pops.length) out.set(j, pops);
  });
  return out;
}

/** Someone shrinking away to nothing in a shot (KI-828), as the check finds them (popsAway). */
export interface PopAway {
  /** Their place in the shot's actors. */
  index: number;
  /** Within AT_THE_CUT_MS of the shot's end: going as it ends, which being there to its end plays as the cut. */
  late: boolean;
  /**
   * There to the shot's end, the check would flag them at the cut to the place's next shot (flaggedAtCut): vanishing at
   * it, or moved, resized, re-posed or turned round across it.
   */
  flaggedAtCut: boolean;
  /** Where flaggedAtCut: the place's next shot, whose cut flags them (its place in the scenes). */
  next?: number;
}

/**
 * Scene j's people who shrink away to nothing (GONE, KI-828): a person going off where they stand ('none') before the
 * shot ends, their head in the camera's picture as they do, by their place in its actors.
 */
function goingAway(scenes: readonly ContinuityScene[], j: number, headAt: HeadPlace, seated?: (sprite: string) => boolean): (PopAway & { seen: Seen })[] {
  const s = scenes[j]!;
  if (s.template !== 'stage') return [];
  const p = s.params as RenderStageParams;
  if (isInsertCard(p)) return [];
  const sceneMs = s.endMs - s.startMs;
  // The place's next shot, as the check cuts to it (placeCut: within MAX_CUTAWAYS, not across a dip, nor a fade
  // straight after), and who is seen in a shot between (they have been elsewhere: the check does not hold them to it).
  const place = placeOf(s);
  const n = place ? scenes.findIndex((y, m) => m > j && placeOf(y) === place) : -1;
  const cut = n > j ? placeCut(scenes, n) : null;
  const next = cut && cut.k === j ? cut : null;
  const elsewhere = new Set(next ? scenes.slice(j + 1, n).flatMap((y) => (y.template === 'stage' ? (y.params as RenderStageParams).actors.map(personOf) : [])) : []);
  return p.actors.flatMap((x, index) => {
    const off = x.exit;
    if (!off || off.to !== 'none' || off.atMs >= sceneMs || off.atMs <= x.enter.atMs) return [];
    const seen = seenAt(x, off.atMs - 1, headAt);
    if (!seen || !inFrame(cameraAt(p.camera.keys, off.atMs), seen)) return [];
    const flagged = !!next && !elsewhere.has(seen.who) && flaggedAtCut(next, seen, headAt, seated);
    return [{ index, late: off.atMs > sceneMs - AT_THE_CUT_MS, flaggedAtCut: flagged, ...(flagged ? { next: n } : {}), seen }];
  });
}

/**
 * Whether someone seen as a shot of a place ends (`p`) is flagged at its cut to the place's next shot, as the check
 * takes the people there: met by whoever of them opens it (there from its first frame, or back where they stand within
 * AT_THE_CUT_MS, whom the scene builder has there from the cut: noPopIns; as they come on, the nearest), moved,
 * resized, re-posed or turned round across it (changedAtCut); met by no one, vanishing at it where it shows where they
 * stood (VANISH; after a cutaway, only where they are back later in it).
 */
function flaggedAtCut(c: PlaceCut, p: Seen, headAt: HeadPlace, seated?: (sprite: string) => boolean): boolean {
  const opening = c.B.actors
    .filter((y) => personOf(y) === p.who && (y.enter.from === 'here' ? y.enter.atMs === 0 : y.enter.from === 'none' && y.enter.atMs < AT_THE_CUT_MS))
    .map((y) => seenAt(y, y.enter.atMs, headAt))
    .filter((q): q is Seen => q !== null)
    .sort((u, v) => Math.abs(u.x - p.x) - Math.abs(v.x - p.x));
  const q = opening[0];
  if (!q) return inFrame(c.camB, p) && (!c.cutaways || c.B.actors.some((y) => personOf(y) === p.who));
  const { moved, grown, posed, turned } = changedAtCut(p, q, c, seated);
  return moved !== null || grown !== null || posed || turned;
}

/**
 * The people the check finds shrinking away to nothing (GONE, KI-828): by scene (its place in `scenes`), each such
 * person of its actors (goingAway). The scene builder has them walk off by a side, or stay to the shot's end, where it
 * can (places.ts noPopAways).
 */
export function popsAway(scenes: readonly ContinuityScene[], headAt: HeadPlace = poseShift, seated?: (sprite: string) => boolean): Map<number, PopAway[]> {
  const out = new Map<number, PopAway[]>();
  scenes.forEach((_, j) => {
    const gone = goingAway(scenes, j, headAt, seated).map(({ index, late, flaggedAtCut: flagged, next }) => ({ index, late, flaggedAtCut: flagged, ...(next === undefined ? {} : { next }) }));
    if (gone.length) out.set(j, gone);
  });
  return out;
}

/** GONE (KI-828): the people of scene j who shrink away to nothing, each once. */
function goneFlags(scenes: readonly ContinuityScene[], j: number, headAt: HeadPlace): ContinuityFlag[] {
  const s = scenes[j]!;
  const p = s.params as RenderStageParams;
  return goingAway(scenes, j, headAt).map(({ index, seen }) => ({
    kind: 'GONE' as const,
    scene: s.id,
    from: s.id,
    cutaways: 0,
    who: seen.who,
    detail: `GONE ${s.id} ${seen.who} (${seen.pose}): shrinks away to nothing ${p.actors[index]!.exit!.atMs} ms into the shot`,
  }));
}

/**
 * GLIDE (KI-859): the people of a shot who walk on or off by a side in a drawing not on the move, each way once: a
 * standing figure slid across the floor. Not someone seated, crouching or kneeling (`seated`: in a chair, at the
 * controls), nor a drawing that is no person's.
 */
function glideFlags(s: ContinuityScene, seated?: (sprite: string) => boolean): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  return p.actors.flatMap((a) => {
    const who = personOf(a);
    if (who === null) return [];
    const ways = [
      ...(a.enter.from === 'left' || a.enter.from === 'right' ? [{ ms: a.enter.atMs, how: `walks on from the ${a.enter.from}` }] : []),
      ...(a.exit && (a.exit.to === 'left' || a.exit.to === 'right') ? [{ ms: a.exit.atMs, how: `walks off to the ${a.exit.to}` }] : []),
    ];
    return ways.flatMap(({ ms, how }) => {
      const sprite = a.poses[poseIndexAt(a.poses, ms)]!.sprite;
      if (!standingPose(sprite) || seated?.(sprite)) return [];
      return [{ kind: 'GLIDE' as const, scene: s.id, from: s.id, cutaways: 0, who, detail: `GLIDE ${s.id} ${who} (${poseName(sprite)}): ${how} at ${ms} ms in a drawing not on the move` }];
    });
  });
}

/** POP (KI-827): the people of scene j who pop up from nothing, each once (one returning is the VANISH's). */
function popFlags(scenes: readonly ContinuityScene[], j: number, headAt: HeadPlace): ContinuityFlag[] {
  const s = scenes[j]!;
  const p = s.params as RenderStageParams;
  return poppingIn(scenes, j, headAt).filter((x) => !x.returning).map(({ index, seen }) => ({
    kind: 'POP' as const,
    scene: s.id,
    from: s.id,
    cutaways: 0,
    who: seen.who,
    detail: `POP ${s.id} ${seen.who} (${seen.pose}): pops up from nothing ${p.actors[index]!.enter.atMs} ms into the shot`,
  }));
}

/** The changes of pose within a shot at which someone's head is drawn larger or smaller (GROW, KI-726). */
function growFlags(s: ContinuityScene, headSize: (sprite: string) => number | undefined): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  const sceneMs = s.endMs - s.startMs;
  return p.actors.flatMap((a) => {
    const who = personOf(a);
    if (who === null) return [];
    const on = a.enter.from === 'here' ? 0 : a.enter.atMs;
    const off = Math.min(a.exit?.atMs ?? sceneMs, sceneMs);
    return a.poses.flatMap((pose, i): ContinuityFlag[] => {
      const was = a.poses[i - 1];
      if (!was || was.sprite === pose.sprite || pose.atMs <= on || pose.atMs >= off) return [];
      const [before, after] = [headSize(was.sprite), headSize(pose.sprite)];
      if (!before || !after) return [];
      const grown = (after * (pose.scale ?? 1)) / (before * (was.scale ?? 1)) - 1;
      if (grown < GROW_MIN && 1 / (1 + grown) - 1 < GROW_MIN) return [];
      return [{ kind: 'GROW', scene: s.id, from: s.id, cutaways: 0, who, size: Math.abs(grown), detail: `GROW ${s.id} ${who}: head drawn ${pct(Math.abs(grown))} ${grown > 0 ? 'larger' : 'smaller'} at ${pose.atMs} ms (${poseName(was.sprite)} → ${poseName(pose.sprite)})` }];
    });
  });
}

/** SMALL (CLOSE-1, KI-846): each thing a shot names that is too small to read, with no close-up of it (closeups.ts), once. */
function smallFlags(s: ContinuityScene, heard: readonly HeardWord[], motion: StageMotion, large?: (sprite: string) => boolean): ContinuityFlag[] {
  const p = s.params as RenderStageParams;
  const big = large ? new Set(p.props.map((x) => x.sprite).filter(large)) : undefined;
  const seen = new Set<string>();
  return smallNamed(p, heard, s.endMs - s.startMs, { motion, large: big }).flatMap((t): ContinuityFlag[] => {
    if (seen.has(t.sprite) || hasCloseUp(p, t.sprite)) return [];
    seen.add(t.sprite);
    const object = thingName(t.sprite);
    return [{ kind: 'SMALL', scene: s.id, from: s.id, cutaways: 0, object, size: t.seen, detail: `SMALL ${s.id} ${object}: named ("${t.word}" at ${t.ms} ms) and seen ${pct(t.seen)} of the frame tall, too small to read, with no close-up` }];
  });
}

/**
 * ABOARD (INSIDE-1, KI-848): each thing the words put inside a vehicle a shot stages (aboard.ts aboardIn) that is still
 * drawn on the stage beside it, once a shot; and, after it, in the later shots of the place (what was inside stays
 * inside). A thing shown inside it by a close-up alone (the ring on the vehicle, closeups.ts) is remembered as inside.
 */
function aboardFlags(scenes: readonly ContinuityScene[], aboard: NonNullable<ContinuityOptions['aboard']>, large?: (sprite: string) => boolean): ContinuityFlag[] {
  const out: ContinuityFlag[] = [];
  const inside = new Map<string, Map<string, string>>();
  for (const s of scenes) {
    if (s.template !== 'stage') continue;
    const p = s.params as RenderStageParams;
    if (isInsertCard(p)) continue;
    const place = p.set.background ?? '';
    const kept = inside.get(place) ?? new Map<string, string>();
    inside.set(place, kept);
    const big = large ? new Set(p.props.map((x) => x.sprite).filter(large)) : undefined;
    const left = aboardIn(p, { vehicles: aboard.vehicles, large: big, sentences: aboard.sentences.get(s.id), named: namedIn, before: kept });
    const seen = new Set<string>();
    for (const x of left) {
      const thing = p.props[x.n]!.sprite;
      const vehicle = p.props[x.vehicle]!.sprite;
      kept.set(thing, vehicle);
      if (seen.has(thing)) continue;
      seen.add(thing);
      const object = thingName(thing);
      const why = x.by === 'name' ? `its name says "${x.words}"` : x.by === 'words' ? `the words "${x.words}"` : 'it was inside in an earlier shot of the place';
      out.push({ kind: 'ABOARD', scene: s.id, from: s.id, cutaways: 0, object, detail: `ABOARD ${s.id} ${object}: inside ${thingName(vehicle)} (${why}), drawn beside it` });
    }
    // A thing shown only in a close-up, with a vehicle on the stage and no copy of it standing there: inside it.
    const first = p.props.find((q) => aboard.vehicles.has(q.sprite) && q.attachTo === undefined && !q.piece);
    if (first) for (const q of p.props) if (q.attachTo !== undefined && /^close\d+$/.test(q.attachTo) && !p.props.some((r) => r.sprite === q.sprite && r.attachTo === undefined)) kept.set(q.sprite, first.sprite);
  }
  return out;
}

/** What is left of continuity at the cuts within one place and of each shot's own faults (a head's size at a change of pose, someone cut off by the frame), the most visible first (see above). */
export function continuityFlags(scenes: readonly ContinuityScene[], headAt: HeadPlace = poseShift, seated?: (sprite: string) => boolean, o: ContinuityOptions = {}): ContinuityFlag[] {
  const out: ContinuityFlag[] = [];
  if (o.headSize) for (const s of scenes) if (s.template === 'stage') out.push(...growFlags(s, o.headSize));
  for (const s of scenes) if (s.template === 'stage') out.push(...cropFlags(s, o.aspect, o.about?.get(s.id)));
  for (const s of scenes) if (s.template === 'stage') out.push(...thoughtFlags(s));
  for (const s of scenes) if (s.template === 'stage') out.push(...blinkFlags(s, o.large));
  for (const s of scenes) if (s.template === 'stage') out.push(...reachFlags(s, o.large, o.aspect));
  if (o.large && o.aspect) for (const s of scenes) if (s.template === 'stage') out.push(...overlapFlags(s, o.large, o.aspect));
  for (const s of scenes) if (s.template === 'stage') out.push(...stackFlags(s, o.aspect, o.large));
  for (const s of scenes) if (s.template === 'stage') out.push(...breathFlags(s));
  for (const s of scenes) if (s.template === 'stage') out.push(...wobbleFlags(s));
  if (o.heard) for (const s of scenes) if (s.template === 'stage' && o.heard.has(s.id)) out.push(...smallFlags(s, o.heard.get(s.id)!, o.motion ?? 'cartoon', o.large));
  if (o.aboard) out.push(...aboardFlags(scenes, o.aboard, o.large));
  scenes.forEach((_, j) => out.push(...popFlags(scenes, j, headAt)));
  scenes.forEach((_, j) => out.push(...goneFlags(scenes, j, headAt)));
  if (o.glides) for (const s of scenes) if (s.template === 'stage') out.push(...glideFlags(s, seated));
  scenes.forEach((b, j) => {
    const cut = placeCut(scenes, j);
    if (!cut) return;
    const { k, cutaways, A, B, tA, camA, camB } = cut;
    const a = scenes[k]!;
    const via = cutaways ? ` (after ${cutaways} cutaway${cutaways > 1 ? 's' : ''})` : '';
    const flag = (f: Omit<ContinuityFlag, 'scene' | 'from' | 'cutaways'>) => out.push({ scene: b.id, from: a.id, cutaways, ...f });
    const ratio = Math.max(camA.zoom, camB.zoom) / Math.min(camA.zoom, camB.zoom);
    if (!cutaways && !plainChange(camA, camB)) {
      const shift = Math.max(Math.abs(camA.x - camB.x), Math.abs(camA.y - camB.y)) * Math.max(camA.zoom, camB.zoom);
      if (ratio - 1 >= FRAMING_CUT.same || shift >= FRAMING_CUT.same) flag({ kind: 'REFRAME', size: shift, detail: `REFRAME ${a.id}→${b.id}: zoom ${camA.zoom.toFixed(2)}→${camB.zoom.toFixed(2)}, the picture moves ${pct(shift)} of the frame` });
      // The camera moving on from there faster than a camera does (KI-825): the jump a few frames after the cut.
      const keys = B.camera.keys;
      if (keys.length > 1 && (b.transitionIn ?? 'cut') === 'cut' && !openingKeepsPace(keys)) {
        const size = moveSize(keys[0]!, keys[1]!);
        const [from, to] = moveSpan(keys, 1);
        flag({ kind: 'WHIP', size, detail: `WHIP ${a.id}→${b.id}: the picture moves ${pct(size)} of the frame in ${Math.round(to - from)} ms from ${Math.round(from)} ms after the cut (at least ${paceMs(size)} ms)` });
      }
    }
    // Who is standing there when the first shot ends, and who is there from the second's first frame (not whoever was
    // seen in a shot between: they have been elsewhere).
    const elsewhere = new Set(scenes.slice(k + 1, j).flatMap((s) => (s.template === 'stage' ? (s.params as RenderStageParams).actors.map(personOf) : [])));
    const here = (s: Seen | null): s is Seen => s !== null && !elsewhere.has(s.who);
    const before = standingAtEnd(cut, headAt, elsewhere);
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
      const { moved, grown, posed, turned } = changedAtCut(p, q, cut, seated);
      if (moved !== null) flag({ kind: 'MOVE', who: p.who, size: Math.abs(moved), detail: `MOVE ${a.id}→${b.id}${via} ${p.who}: head ${moved > 0 ? '+' : '−'}${pct(Math.abs(moved))} of the frame in the new shot (${p.pose} → ${q.pose})` });
      if (grown !== null) flag({ kind: 'SIZE', who: p.who, size: Math.abs(grown), detail: `SIZE ${a.id}→${b.id}${via} ${p.who}: drawn ${pct(Math.abs(grown))} ${grown > 0 ? 'taller' : 'shorter'} (${p.actor.height} → ${q.actor.height} of the frame)` });
      // A change of pose at a straight cut that reframes them is one change with the new framing, as any cut on action
      // (HOLD-1, KI-883: the scene builder puts it there rather than a moment after the cut).
      const onAction = !cutaways && (b.transitionIn ?? 'cut') === 'cut' && reframedAtCut(camA, camB, { x: p.x, y: p.y });
      if (posed && !onAction) flag({ kind: 'POSE', who: p.who, detail: `POSE ${a.id}→${b.id}${via} ${p.who}: ${p.pose} → ${q.pose} at the cut` });
      if (turned) flag({ kind: 'TURN', who: p.who, detail: `TURN ${a.id}→${b.id}${via} ${p.who}: faces the other way (${p.pose} → ${q.pose})` });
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
    // At a straight cut, someone who went off during the shot before and pops up where they stand as this one opens
    // (KI-795): out and back at the cut (someone standing here when the shot before ended who pops up again is a VANISH
    // above). Someone new to the place popping up is an entrance.
    for (const { index, seen: q } of poppingBack(cut, before, headAt)) flag({ kind: 'APPEAR', who: q.who, detail: `APPEAR ${a.id}→${b.id} ${q.who} (${q.pose}): went off before the cut and pops up again ${B.actors[index]!.enter.atMs} ms after it` });
    // The objects (KI-766): those left when the first shot ends against those there from the second's first frame, each
    // drawing's copies nearest first.
    const objects = objectsMet(cut);
    const { left, opening, gotA } = objects;
    // An object the story showed in a shot between may have been moved meanwhile, as someone seen there has been
    // elsewhere (KI-803: the place's own helicopter shown hopping across the roof in the shot of the yard below).
    const shownBetween = new Set(scenes.slice(k + 1, j).flatMap((s) => (s.template === 'stage' ? (s.params as RenderStageParams).props.filter((x) => thingItself(s.params as RenderStageParams, x)).map((x) => x.sprite) : [])));
    for (const { i, m } of objects.met) {
      const moved = (opening[m]!.x - left[i]!.x) * camB.zoom;
      const name = poseName(left[i]!.sprite);
      if (Math.abs(moved) >= (ratio < FRAMING_CUT.minRatio ? 1 : 3) * MOVE_MIN && !shownBetween.has(left[i]!.sprite)) flag({ kind: 'MOVE', object: name, size: Math.abs(moved), detail: `MOVE ${a.id}→${b.id}${via} object ${name}: ${moved > 0 ? '+' : '−'}${pct(Math.abs(moved))} of the frame in the new shot` });
      // One frame on, the same object is the same size and faces the same way (KI-802). After a cutaway it may have
      // turned round, and what flies may have landed or taken off; what stands on the ground of the place on both
      // sides is still the size it was (KI-804).
      const grown = left[i]!.drawn > 0 ? opening[m]!.drawn / left[i]!.drawn - 1 : 0;
      if (Math.abs(grown) >= OBJECT_SIZE_MIN && Math.abs(opening[m]!.drawn - left[i]!.drawn) >= OBJECT_SIZE_SEEN && (!cutaways || (!left[i]!.aloft && !opening[m]!.aloft))) flag({ kind: 'SIZE', object: name, size: Math.abs(grown), detail: `SIZE ${a.id}→${b.id}${via} object ${name}: drawn ${pct(Math.abs(grown))} ${grown > 0 ? 'larger' : 'smaller'} at the cut` });
      if (!cutaways && opening[m]!.mirrored !== left[i]!.mirrored) flag({ kind: 'TURN', object: name, detail: `TURN ${a.id}→${b.id} object ${name}: mirrored at the cut` });
    }
    // After a cutaway (KI-797): what the story showed meanwhile, whether anyone stood here when it left, and whether one
    // of them is here again at the cut.
    const away = { between: scenes.slice(k + 1, j).flatMap((s) => (s.template === 'stage' ? [s.params as RenderStageParams] : [])), stood: A.actors.some((x) => !x.exit && x.enter.atMs <= tA && personOf(x) !== null), held: metA.size > 0, large: o.large };
    left.forEach((p, i) => {
      if (gotA.has(i) || !seenIn(camB, p.x, p.y)) return;
      // Back later in the shot where it was (a first key late: it blinked out at the cut).
      const back = B.props.find((x) => x.sprite === p.sprite && x.attachTo === undefined && x.keys[0]!.atMs > 0 && Math.abs(x.keys[0]!.x - p.x) <= SAME_SPOT);
      // What hung in the air when the story cut away may have flown on (KI-802).
      if (cutaways && p.aloft) return;
      // After a cutaway, one the story may have moved meanwhile is the new shot's to stage or not.
      // (The thing itself: its picture in a thought bubble is not one staged, KI-805.)
      // One someone takes up later in the shot is there until then (KI-809): only one in someone's hands at the cut went
      // with them, and one someone brought on is theirs, not it.
      const large = !!o.large?.(p.sprite);
      if (
        !back &&
        cutaways &&
        (!stillThere(p.sprite, away) ||
          B.props.some((x) => x.sprite === p.sprite && thingItself(B, x) && (large || !brought(B, x))) ||
          (!large && takersOf(B, { params: A, sceneMs: tA }, p.sprite).some((t) => t.atMs < TAKE_SEEN_MS)))
      )
        return;
      const name = poseName(p.sprite);
      flag({ kind: 'VANISH', object: name, detail: `VANISH ${a.id}→${b.id}${via} object ${name}${back ? `: gone at the cut, back at ${back.keys[0]!.atMs} ms` : ': not in the new shot'}` });
    });
    // (And what hangs in the air when the story comes back may have flown in meanwhile: appearing.)
    for (const q of appearing(cut, objects)) {
      const name = poseName(q.sprite);
      flag({ kind: 'APPEAR', object: name, detail: `APPEAR ${a.id}→${b.id}${via} object ${name}: there from the first frame, not there when the shot before ended` });
    }
  });
  return out.sort((u, v) => ORDER.indexOf(u.kind) - ORDER.indexOf(v.kind) || (v.size ?? 0) - (u.size ?? 0));
}

/** How many faults are named in the check's detail. */
const NAMED = 5;

/** The 'continuity' check: information (INFORMATION_CHECKS), never counted in checksPassed. */
export function continuityCheck(flags: readonly ContinuityFlag[]): AnimationCheck {
  if (!flags.length) return { name: 'continuity', ok: true, detail: 'no one moves, grows or shrinks, changes pose, turns round, vanishes or appears at a cut within one place, no object vanishes, appears or moves there, no camera jumps there, no head changes size at a change of pose, no one on stage is cut off by the frame, no one pops up from nothing or shrinks away to nothing, no one glides on or off in a standing drawing, no object blinks into the picture, no one takes up or sets down a thing out of their reach, and no thought bubble trails to no one' };
  const kinds = ORDER.map((k) => [k, flags.filter((f) => f.kind === k).length] as const)
    .filter(([, n]) => n)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');
  const named = flags.slice(0, NAMED).map((f) => f.detail).join('; ');
  return { name: 'continuity', ok: false, detail: `${flags.length} fault(s) at cuts within one place and within shots (${kinds}): ${named}${flags.length > NAMED ? '; …' : ''}` };
}
