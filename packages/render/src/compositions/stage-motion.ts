import type { RenderStageParams, RenderStylePack, StageActor, StageCameraEase, StageCameraKey, StageMotion, StagePose, StageProp, StageRotationKey, StageShape } from '@docengine/core';
import { msToFrame } from './timing.ts';

/**
 * The stage template's motion as pure functions of time (ms from the scene
 * start): which pose shows, where the camera looks, where a prop is, how high
 * an actor hops. The composition (stage.tsx) adds only springs and drawing,
 * so everything here is unit-tested and every frame renders the same in any
 * order. The style pack's motion says how the stage acts: the cut-out
 * cartoon's acting, or calm (an illustrated look: no squash, bob, tilt, hops
 * or rebounds, and springs that settle without overshoot).
 */

/** How a style pack's stage acts: the cut-out cartoon's acting unless the pack says calm. */
export const stageMotionOf = (style: Pick<RenderStylePack, 'motion'>): StageMotion => style.motion ?? 'cartoon';

export const STAGE_MOTION = {
  /** A snap camera move (and a snap rotation) takes this long and arrives on its key's time. */
  snapMs: 400,
  /** A pose swap squashes the actor for this long, by this much. */
  squashMs: 250,
  squash: 0.12,
  /** A hop lasts this long and lifts the actor by this fraction of its height. */
  hopMs: 350,
  hopLift: 0.11,
  /** Idle and talking bob, fractions of the actor's height; tilt in degrees. */
  idleBob: 0.0055,
  talkBob: 0.0125,
  idleTilt: 1.2,
  talkTilt: 2.5,
  /** How long the standing sway takes to grow into the talking one, and to die back into it (KI-983: talkAt). */
  talkBlendMs: 500,
  /**
   * Someone who sits (KI-983: seatedTallAt), shares of the drawing's height, about its foot: how much a hop, or a
   * change of drawing, presses them down, and how much taller and shorter they breathe at rest and as they talk.
   */
  seatedGive: 0.02,
  seatedIdle: 0.003,
  seatedTalk: 0.006,
  /** A bounce landing: rebounds over this long, the first one this fraction of the prop's height; the squash lasts landingSquashMs. */
  landingMs: 600,
  landingBounce: 0.12,
  landingSquashMs: 200,
  landingSquash: 0.18,
  /** How long an entrance, exit, pop or appearance counts as motion for the still check (a side walk: SIDE_WALK_MS). */
  actionMs: 600,
} as const;

type SpringConfig = { damping: number; stiffness: number };

/**
 * The springs of an entrance, an exit, a pop and a shape appearing. The
 * cartoon's overshoot; a calm stage's settle without (a damping of at least
 * 2·√stiffness, mass 1, never overshoots). `enter` is a person popping in
 * where they stand (from 'none': they grow in); `arrive` is a person coming
 * in from a side or the top or bottom, which settles on their place without
 * overshoot on either stage (KI-758: the cartoon's entrance spring went an
 * eighth of the way past the place and back, about 6% of the frame for a man
 * coming in from the right of story 1's hangar, and the review read him as
 * jumping along the door).
 */
export const STAGE_SPRINGS: Record<StageMotion, Record<'enter' | 'arrive' | 'exit' | 'pop' | 'appear', SpringConfig>> = {
  cartoon: { enter: { damping: 12, stiffness: 120 }, arrive: { damping: 22, stiffness: 120 }, exit: { damping: 14, stiffness: 120 }, pop: { damping: 8, stiffness: 180 }, appear: { damping: 10, stiffness: 160 } },
  calm: { enter: { damping: 200, stiffness: 120 }, arrive: { damping: 200, stiffness: 120 }, exit: { damping: 200, stiffness: 120 }, pop: { damping: 200, stiffness: 180 }, appear: { damping: 200, stiffness: 160 } },
};

/** The spring a person's entrance moves on: a pop-in ('none') grows with the stage's entrance spring, anything else arrives without overshoot (KI-758). */
export const entranceSpring = (from: StageActor['enter']['from'], motion: StageMotion): SpringConfig => STAGE_SPRINGS[motion][from === 'none' ? 'enter' : 'arrive'];

/**
 * The spring a person's exit moves on: off the top or bottom on the stage's exit spring (a walk off a side goes at a
 * walking pace instead, KI-862: sideWalkOffAt); one going off where they stand ('none') shrinks away on the arrive
 * spring, without overshoot (KI-749): the cartoon's exit spring went past nothing, and the drawing showed upside down,
 * a fifteenth of its size, for a few frames.
 */
export const exitSpring = (to: NonNullable<StageActor['exit']>['to'], motion: StageMotion): SpringConfig => STAGE_SPRINGS[motion][to === 'none' ? 'arrive' : 'exit'];

/**
 * A stage spring's value at a frame, from 0 to 1, as Remotion's spring() gives it for that config alone (mass 1, no
 * duration, delay or clamping), without Remotion: actorMotionAt runs in the API's staging checks too, and the API
 * does not install Remotion. A damped oscillator at rest at 0 on frame 0; a damping ratio of 1 or more moves as
 * critically damped, as Remotion's does. Remotion steps it frame by frame, at most 64 ms of motion a step, each step
 * the oscillator's exact motion, so this is the oscillator at the time those steps add up to. A test holds the two
 * equal on every stage spring.
 */
export function springAt(frame: number, fps: number, config: SpringConfig): number {
  const f = Math.max(0, frame);
  const stepMs = 1000 / fps;
  const t = (Math.floor(f) * Math.min(stepMs, 64) + Math.min((f % 1) * stepMs, 64)) / 1000;
  const w0 = Math.sqrt(config.stiffness);
  const zeta = config.damping / (2 * w0);
  if (zeta >= 1) return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  const w1 = w0 * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(w1 * t) + ((zeta * w0) / w1) * Math.sin(w1 * t));
}

/** A pop's wobble (degrees) at a frame; a calm stage's pops hold still. */
export const popWobble = (frame: number, motion: StageMotion = 'cartoon'): number => (motion === 'calm' ? 0 : Math.sin(frame / 6) * 3);

// ── Easing ───────────────────────────────────────────────────────────────────

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
export const ease = {
  linear: (t: number) => clamp01(t),
  inQuad: (t: number) => clamp01(t) ** 2,
  outQuad: (t: number) => 1 - (1 - clamp01(t)) ** 2,
  inOutQuad: (t: number) => {
    const x = clamp01(t);
    return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2;
  },
  outCubic: (t: number) => 1 - (1 - clamp01(t)) ** 3,
  inOutSine: (t: number) => -(Math.cos(Math.PI * clamp01(t)) - 1) / 2,
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// ── Keyed values (camera, shape rotation) ────────────────────────────────────

/**
 * Progress 0..1 from key a to key b at a time: a smooth move eases over the
 * whole span, a snap one moves over the last snapMs before b (holding a until then).
 */
export const keyProgress = (aMs: number, bMs: number, easeKind: StageCameraEase, ms: number) => {
  if (ms >= bMs) return 1;
  if (easeKind === 'smooth') return ease.inOutSine((ms - aMs) / (bMs - aMs));
  const span = Math.min(STAGE_MOTION.snapMs, bMs - aMs);
  return ms < bMs - span ? 0 : ease.outCubic((ms - (bMs - span)) / span);
};

/** The pair of keys around a time and the progress between them (before the first: the first; after the last: the last). */
const between = <K extends { atMs: number; ease: StageCameraEase }>(keys: readonly K[], ms: number): { a: K; b: K; p: number } => {
  const first = keys[0]!;
  if (ms <= first.atMs || keys.length === 1) return { a: first, b: first, p: 1 };
  const i = keys.findIndex((k) => k.atMs > ms);
  if (i === -1) {
    const last = keys[keys.length - 1]!;
    return { a: last, b: last, p: 1 };
  }
  const a = keys[i - 1]!;
  const b = keys[i]!;
  return { a, b, p: keyProgress(a.atMs, b.atMs, b.ease, ms) };
};

export interface CameraPose {
  zoom: number;
  x: number;
  y: number;
}

/** Where the camera looks at a time. No drift: one key is a still camera. */
export const cameraAt = (keys: readonly StageCameraKey[], ms: number): CameraPose => {
  const { a, b, p } = between(keys, ms);
  return { zoom: lerp(a.zoom, b.zoom, p), x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p) };
};

/** A shape's rotation (degrees) at a time; level without keys. */
export const rotationAt = (keys: readonly StageRotationKey[], ms: number): number => {
  if (!keys.length) return 0;
  const { a, b, p } = between(keys, ms);
  return lerp(a.rotation, b.rotation, p);
};

/**
 * The camera as a CSS transform of a frame-sized layer (origin at its centre):
 * the view centre (0.5 + x, 0.5 + y) of the set comes to the frame centre.
 */
export const cameraTransform = (cam: CameraPose, width: number, height: number) =>
  `scale(${+cam.zoom.toFixed(5)}) translate(${+(-cam.x * width).toFixed(3)}px, ${+(-cam.y * height).toFixed(3)}px)`;

// ── Actors ───────────────────────────────────────────────────────────────────

/** The pose showing at a time: the last one whose time has come (the first before any). */
export const poseIndexAt = (poses: readonly StagePose[], ms: number): number => {
  let k = 0;
  poses.forEach((p, i) => {
    if (i > 0 && p.atMs <= ms) k = i;
  });
  return k;
};

/**
 * How far a pose is drawn to the side of where its actor stands (KI-735), in the unit `height` is given in (px, or a
 * share of the frame's height): its sideways move (a share of the actor's height), mirrored with the actor; 0 for a
 * pose drawn where the actor stands.
 */
export const poseShiftOf = (pose: Pick<StagePose, 'dx'>, height: number, flip: boolean | undefined): number => (pose.dx ? (flip ? -pose.dx : pose.dx) * height : 0);

/** Whether an actor faces the other way (is mirrored) at a time: its flip, turned round at each of its turns up to then (KI-740). */
export const facingAt = (a: Pick<StageActor, 'flip' | 'turns'>, ms: number): boolean => ((a.turns ?? []).filter((t) => t <= ms).length % 2 === 1) !== !!a.flip;

/** Horizontal stretch of a pose-swap squash (1: none; a calm stage swaps poses without one); the vertical is its inverse. */
export const poseSquash = (poses: readonly StagePose[], ms: number, motion: StageMotion = 'cartoon'): number => {
  const i = poseIndexAt(poses, ms);
  if (i === 0 || motion === 'calm') return 1;
  const since = ms - poses[i]!.atMs;
  return since < STAGE_MOTION.squashMs ? 1 + STAGE_MOTION.squash * Math.sin((since / STAGE_MOTION.squashMs) * Math.PI) : 1;
};

/** How high the actor is off the ground at a time, as a fraction of its height (a calm stage draws no hops). */
export const hopLift = (hops: readonly number[], ms: number, motion: StageMotion = 'cartoon'): number =>
  motion === 'calm' ? 0 : hops.reduce((acc, at) => acc + (ms >= at && ms < at + STAGE_MOTION.hopMs ? Math.sin(((ms - at) / STAGE_MOTION.hopMs) * Math.PI) * STAGE_MOTION.hopLift : 0), 0);

/**
 * How much of the talking sway someone has at a time, 0 (standing) to 1 (KI-983). A line's sway grows from nothing over
 * talkBlendMs and has died away again as the line ends (a line shorter than the two ramps: over half of it each). The
 * switch from one sway to the other moved a standing person's head by up to 40 px in one frame. Both ramps lie inside
 * the line, so nobody is mid-sway where a scene starts or ends, and a person's sway runs on over a cut with no need to
 * know what they do in the scene beside it (a piece of the video is drawn without its neighbours, chunks.ts).
 */
export const talkAt = (talk: readonly (readonly [number, number])[], ms: number): number =>
  talk.reduce((most, [a, b]) => {
    if (ms <= a || ms >= b) return most;
    const t = Math.min(ms - a, b - ms) / Math.min(STAGE_MOTION.talkBlendMs, (b - a) / 2);
    return Math.max(most, t >= 1 ? 1 : t * t * (3 - 2 * t));
  }, 0);

/**
 * Idle and talking bob (fraction of height, up positive) and tilt (degrees); `phase` keeps actors out of step. A calm
 * stage's actors hold still. The sway runs on `clockMs`, the whole video's time (KI-983), so a cut within a place does
 * not start it again; `ms`, the scene's, says when they talk.
 */
export const actorBob = (
  actor: Pick<StageActor, 'talk'>,
  ms: number,
  phase: number,
  motion: StageMotion = 'cartoon',
  clockMs: number = ms,
) => {
  if (motion === 'calm') return { lift: 0, tilt: 0 };
  const m = STAGE_MOTION;
  const talking = talkAt(actor.talk, ms);
  const mix = (idle: number, talk: number) => idle + (talk - idle) * talking;
  return {
    lift: mix(Math.sin(clockMs / 300 + phase) * m.idleBob, Math.sin(clockMs / 73 + phase) * m.talkBob),
    tilt: mix(Math.sin(clockMs / 767 + phase) * m.idleTilt, Math.sin(clockMs / 110 + phase) * m.talkTilt),
  };
};

type Swayer = Pick<StageActor, 'id' | 'x' | 'poses'>;

/**
 * Whose sway an actor has (KI-983): the person drawn (the folder of their drawings, characters/<who>), and which of
 * them where a scene draws one person more than once (left to right). An actor's id says neither: it is its place in
 * the scene's list, and the same person's sway started somewhere else at every cut.
 */
export const swayKeyOf = (actor: Swayer, actors: readonly Swayer[]): string => {
  const who = (a: Swayer) => /(?:^|\/)characters\/([^/]+)\//.exec(a.poses[0]?.sprite ?? '')?.[1] ?? a.id;
  const key = who(actor);
  const copies = actors.filter((a) => who(a) === key).sort((a, b) => a.x - b.x);
  return `${key}:${Math.max(0, copies.findIndex((a) => a.id === actor.id))}`;
};

/**
 * How tall someone who sits is drawn, a share of their drawing's height (KI-983). A seat is part of the drawing, so a
 * hop lifted the chair with its sitter and the talking tilt rocked it on the floor. Seated, nothing leaves the floor or
 * leans: a hop (its time stays, the sounds are laid on it) and a change of drawing press them down a little and let
 * them up again, and the bob is a breath of the same height, all about the drawing's foot.
 */
export const seatedTallAt = (
  actor: Pick<StageActor, 'talk' | 'hops' | 'poses'>,
  ms: number,
  phase: number,
  motion: StageMotion = 'cartoon',
  clockMs: number = ms,
): number => {
  if (motion === 'calm') return 1;
  const m = STAGE_MOTION;
  const talking = talkAt(actor.talk, ms);
  const [rest, talk] = [Math.sin(clockMs / 300 + phase) * m.seatedIdle, Math.sin(clockMs / 73 + phase) * m.seatedTalk];
  const breath = rest * (1 - talking) + talk * talking;
  const press = Math.max(hopLift(actor.hops, ms) / m.hopLift, (poseSquash(actor.poses, ms) - 1) / m.squash);
  return 1 + breath - m.seatedGive * Math.min(1, press);
};

/**
 * What an actor's body does at a time: off the floor by `lift` (a share of their height), leaning by `tilt` (degrees),
 * drawn `wide` by `tall` of its size, the last three about the foot.
 */
export interface ActorBody {
  lift: number;
  tilt: number;
  wide: number;
  tall: number;
}

/**
 * The acting of an actor as the stage draws it: the squash of a pose swap, hops and the sway; seated, only their height
 * gives (seatedTallAt).
 */
export const actorBodyAt = (
  actor: Pick<StageActor, 'talk' | 'hops' | 'poses'>,
  ms: number,
  phase: number,
  motion: StageMotion = 'cartoon',
  clockMs: number = ms,
): ActorBody => {
  if (actor.poses[poseIndexAt(actor.poses, ms)]?.seated) {
    return { lift: 0, tilt: 0, wide: 1, tall: seatedTallAt(actor, ms, phase, motion, clockMs) };
  }
  const bob = actorBob(actor, ms, phase, motion, clockMs);
  const squash = poseSquash(actor.poses, ms, motion);
  return { lift: hopLift(actor.hops, ms, motion) + bob.lift, tilt: bob.tilt, wide: squash, tall: 1 / squash };
};

/** Off-screen offset (px) an actor slides from or to on a side, given its foot point and height in px. */
export const sideOffset = (side: StageActor['enter']['from'], footX: number, footY: number, h: number, width: number, height: number) => {
  switch (side) {
    case 'left':
      return { dx: -(footX + h * 0.7), dy: 0 };
    case 'right':
      return { dx: width - footX + h * 0.7, dy: 0 };
    case 'bottom':
      return { dx: 0, dy: height - footY + h * 1.05 };
    case 'top':
      return { dx: 0, dy: -(footY + height * 0.05) };
    case 'none':
    case 'here':
      return { dx: 0, dy: 0 };
  }
};

/** How long after setting off an actor walking or shrinking off is still drawn (s): the stage draws them no longer. */
export const EXIT_DRAWN_SEC = 1.5;

/** How long a walk across the floor (KI-844) takes to get up to its pace from a stand, and to come to a stop: this, at most a third of the walk. */
export const WALK_RAMP_MS = 300;

/**
 * How far along a walk across the floor an actor is at a time (KI-844), 0 to 1: an even pace, speeding up from a stand
 * at its start and slowing to one at its end over WALK_RAMP_MS each.
 */
export function walkDoneAt(walk: { atMs: number; ms: number }, ms: number): number {
  const t = ms - walk.atMs;
  if (t <= 0) return 0;
  if (t >= walk.ms) return 1;
  const ramp = Math.min(WALK_RAMP_MS, walk.ms / 3);
  // The even pace (a share of the walk per ms) that covers it all with the two ramps.
  const pace = 1 / (walk.ms - ramp);
  if (t < ramp) return (pace * t * t) / (2 * ramp);
  const left = walk.ms - t;
  if (left < ramp) return 1 - (pace * left * left) / (2 * ramp);
  return pace * (t - ramp / 2);
}

/**
 * How long a walk on or off by a side takes (KI-862): from setting off to their spot, or from their spot to beyond the
 * frame's edge (sideOffset), on a cartoon stage and a calm one alike. Story 1 walked 21 people off a side on the exit
 * spring and 18 on on the arrive spring: across half the frame in a fifth of a second (150-240 ms in sight, 5 to 7
 * frames), and its reviewers read each as a vanish or a pop. At this pace one walking off is in sight for 0.45 to 0.65 s
 * (from near a side, or from the middle; tall in the frame, or small), setting off from a stand as they go.
 */
export const SIDE_WALK_MS = 700;

/** Whether an entrance or exit is a walk on or off by a side (KI-862: at a walking pace). */
export const bySide = (side: StageActor['enter']['from'] | undefined): side is 'left' | 'right' => side === 'left' || side === 'right';

/**
 * How far along a walk off by a side someone is `t` ms after setting off, 0 to 1 (KI-862): from a stand, speeding up
 * over WALK_RAMP_MS, then on at an even pace beyond the frame's edge, all of it in SIDE_WALK_MS.
 */
export function sideWalkOffAt(t: number): number {
  if (t <= 0) return 0;
  if (t >= SIDE_WALK_MS) return 1;
  const pace = 1 / (SIDE_WALK_MS - WALK_RAMP_MS / 2);
  return t < WALK_RAMP_MS ? (pace * t * t) / (2 * WALK_RAMP_MS) : pace * (t - WALK_RAMP_MS / 2);
}

/**
 * How far along a walk on by a side someone is `t` ms after setting off, 0 to 1 (KI-862): a walk off backwards, at an
 * even pace from beyond the frame's edge, slowing to a stand at their spot.
 */
export const sideWalkOnAt = (t: number): number => 1 - sideWalkOffAt(SIDE_WALK_MS - t);

/** Where an actor's feet are across the frame at a time (KI-844): their x, or on their way there from where a walk across the floor sets off. */
export const actorXAt = (a: Pick<StageActor, 'x' | 'walk'>, ms: number): number => (a.walk ? a.walk.from + (a.x - a.walk.from) * walkDoneAt(a.walk, ms) : a.x);

/**
 * How the stage moves an actor on and off at a frame, as stage.tsx's Actor draws them (the KI-749 check of who a walk
 * passes uses it too): the slide of a walk on or off a side at a walking pace (KI-862: sideWalkOnAt, sideWalkOffAt),
 * and of one on or off the top or bottom on its spring (px across and down, on a frame `width` by
 * `height`) and of a walk across the floor (KI-844: from where it sets off, actorXAt), and the size of a pop in or out
 * where they stand (0..1). Null while they are not drawn: before they come on, and EXIT_DRAWN_SEC after they set off.
 */
export function actorMotionAt(actor: Pick<StageActor, 'x' | 'y' | 'height' | 'enter' | 'exit' | 'walk'>, frame: number, fps: number, motion: StageMotion, width: number, height: number): { dx: number; dy: number; scale: number } | null {
  const enterFrame = msToFrame(actor.enter.atMs, fps);
  if (frame < enterFrame) return null;
  const exitFrame = actor.exit ? msToFrame(actor.exit.atMs, fps) : null;
  if (exitFrame !== null && frame > exitFrame + fps * EXIT_DRAWN_SEC) return null;
  const h = actor.height * height;
  const footX = actor.x * width;
  const footY = actor.y * height;
  const sinceMs = (from: number) => ((frame - from) * 1000) / fps;
  const enter = bySide(actor.enter.from) ? sideWalkOnAt(sinceMs(enterFrame)) : springAt(frame - enterFrame, fps, entranceSpring(actor.enter.from, motion));
  const leave = exitFrame === null || !actor.exit ? 0 : bySide(actor.exit.to) ? sideWalkOffAt(sinceMs(exitFrame)) : springAt(frame - exitFrame, fps, exitSpring(actor.exit.to, motion));
  const from = sideOffset(actor.enter.from, footX, footY, h, width, height);
  const to = actor.exit ? sideOffset(actor.exit.to, footX, footY, h, width, height) : { dx: 0, dy: 0 };
  // A shrink away never passes nothing (KI-749: the cartoon's exit spring drew the drawing upside down).
  const scale = (actor.enter.from === 'none' ? enter : 1) * (actor.exit?.to === 'none' ? Math.max(0, 1 - leave) : 1);
  const across = actor.walk ? (actorXAt(actor, (frame * 1000) / fps) - actor.x) * width : 0;
  return { dx: from.dx * (1 - enter) + to.dx * leave + across, dy: from.dy * (1 - enter) + to.dy * leave, scale };
}

// ── Props ────────────────────────────────────────────────────────────────────

export interface PropState {
  /** Centre, 0..1 of the frame (before any attachment). */
  x: number;
  y: number;
  /** Arc height over the current segment, design px. */
  lift: number;
  /** Landing rebound, a fraction of the prop's own height (for a thing that flies: its rise and fall in the air, either way). */
  bounce: number;
  rotation: number;
  scale: number;
  /** Landing squash: horizontal stretch (the vertical is its inverse). */
  squash: number;
}

/** How a thing in the air rises and falls (KI-802): one gentle swing every `bobMs`, and the height over the ground (a share of its drawn height) by which the swing is at its full size. */
export const FLIGHT_MOTION = { bobMs: 1700, clearOf: 0.6 } as const;

/** Inside the picture: where a flight that sets off or comes to a stop is seen doing so. */
const seenAt = (k: { x: number; y: number }) => k.x > 0 && k.x < 1 && k.y > 0 && k.y < 1;

/** Whether a prop is mirrored at a time: its flip, turned round at each of its turns up to then (KI-802: an aircraft goes nose first each way). */
export const propMirroredAt = (prop: Pick<StageProp, 'flip' | 'turns'>, ms: number): boolean => ((prop.turns ?? []).filter((t) => t <= ms).length % 2 === 1) !== !!prop.flip;

/**
 * How much of its rise and fall a thing that flies has at a height (0..1): whole once it is over the ground it takes
 * off from or lands on by `clearOf` of its drawn height, none standing on it; whole where the shot never has it on the
 * ground.
 */
export const flightSwingAt = (prop: Partial<Pick<StageProp, 'flight' | 'height'>>, y: number, scale: number): number => {
  const ground = prop.flight?.groundY;
  const drawn = (prop.height ?? 0) * scale;
  return ground === undefined || drawn <= 0 ? 1 : clamp01((ground - y) / (FLIGHT_MOTION.clearOf * drawn));
};

/**
 * Where a thing that flies is at a time (placement 'flies', KI-802). It travels at an even speed from key to key: a
 * prop's usual ease in and out of every key would have a helicopter crossing the sky stop and start at each. It eases
 * only where it is seen setting off from rest or coming to rest (a key inside the picture that it holds, or that its
 * path starts or ends on). In the air it rises and falls gently (`flight.bob` of its drawn height); near the ground it
 * takes off from or lands on (`flight.groundY`) the swing dies away, so it stands still there.
 */
function flightAt(prop: Pick<StageProp, 'keys'> & Partial<Pick<StageProp, 'flight' | 'height'>>, ms: number): PropState | null {
  const keys = prop.keys;
  if (ms < keys[0]!.atMs) return null;
  const moved = (i: number) => i > 0 && i < keys.length && (keys[i]!.x !== keys[i - 1]!.x || keys[i]!.y !== keys[i - 1]!.y);
  let i = keys.findIndex((k) => k.atMs > ms);
  if (i === -1) i = keys.length;
  const a = keys[Math.max(0, i - 1)]!;
  const b = keys[Math.min(keys.length - 1, i)]!;
  let state: PropState;
  if (a === b) state = { x: a.x, y: a.y, lift: 0, bounce: 0, rotation: a.rotation ?? 0, scale: a.scale ?? 1, squash: 1 };
  else {
    const t = (ms - a.atMs) / (b.atMs - a.atMs);
    const from = !moved(i - 1) && seenAt(a);
    const to = !moved(i + 1) && seenAt(b);
    const p = from && to ? ease.inOutQuad(t) : from ? ease.inQuad(t) : to ? ease.outQuad(t) : ease.linear(t);
    state = { x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p), lift: 0, bounce: 0, rotation: lerp(a.rotation ?? 0, b.rotation ?? 0, p), scale: lerp(a.scale ?? 1, b.scale ?? 1, p), squash: 1 };
  }
  const bob = prop.flight?.bob ?? 0;
  // Over the ground by `clearOf` of its drawn height, the swing is whole; standing on it, there is none. It carries on
  // from where the shot before left it (`phase`).
  if (bob > 0) state.bounce = Math.sin(((ms + (prop.flight?.phase ?? 0)) / FLIGHT_MOTION.bobMs) * 2 * Math.PI) * bob * flightSwingAt(prop, state.y, state.scale);
  return state;
}

/**
 * Where a prop is at a time; null before its first key. A calm stage lands every prop as landing 'none' (no rebound,
 * no squash). One that flies (placement 'flies') moves as flightAt has it; its `bounce` is then its rise and fall in
 * the air, up or down.
 */
export const propAt = (prop: Pick<StageProp, 'keys' | 'arc' | 'landing'> & Partial<Pick<StageProp, 'placement' | 'flight' | 'height'>>, ms: number, motion: StageMotion = 'cartoon'): PropState | null => {
  if (prop.placement === 'flies') return flightAt(prop, ms);
  const keys = prop.keys;
  const first = keys[0]!;
  if (ms < first.atMs) return null;
  const bounce = prop.landing === 'bounce' && motion !== 'calm';
  const moved = (i: number) => i > 0 && (keys[i]!.x !== keys[i - 1]!.x || keys[i]!.y !== keys[i - 1]!.y);
  let i = keys.findIndex((k) => k.atMs > ms);
  if (i === -1) i = keys.length;
  const a = keys[Math.max(0, i - 1)]!;
  const b = keys[Math.min(keys.length - 1, i)]!;
  let state: PropState;
  if (a === b) {
    state = { x: a.x, y: a.y, lift: 0, bounce: 0, rotation: a.rotation ?? 0, scale: a.scale ?? 1, squash: 1 };
  } else {
    const t = (ms - a.atMs) / (b.atMs - a.atMs);
    const p = ease.inOutQuad(t);
    const segMoves = moved(i);
    const py = bounce && segMoves ? ease.inQuad(t) : p;
    state = {
      x: lerp(a.x, b.x, p),
      y: lerp(a.y, b.y, py),
      lift: segMoves ? Math.sin(p * Math.PI) * prop.arc : 0,
      bounce: 0,
      rotation: lerp(a.rotation ?? 0, b.rotation ?? 0, p),
      scale: lerp(a.scale ?? 1, b.scale ?? 1, p),
      squash: 1,
    };
  }
  // A bounce landing after the last arrival, while the prop holds there.
  const arrived = Math.max(0, i - 1);
  const holding = a === b || !moved(i);
  if (bounce && holding && moved(arrived)) {
    const since = ms - keys[arrived]!.atMs;
    const m = STAGE_MOTION;
    if (since >= 0 && since < m.landingMs) {
      const decay = (1 - since / m.landingMs) ** 2;
      state.bounce = Math.abs(Math.sin((since / m.landingMs) * 2 * Math.PI)) * m.landingBounce * decay;
      if (since < m.landingSquashMs) state.squash = 1 + m.landingSquash * Math.sin((since / m.landingSquashMs) * Math.PI);
    }
  }
  return state;
};

/** How long a shape, and comic text, takes to shrink away once its time is over. */
export const SHRINK_OUT_MS = 120;

/**
 * How much of its size a shape or comic text is drawn at, its opening aside: 1 while it shows, shrinking to nothing
 * over SHRINK_OUT_MS once its time is over (KI-983: a thought bubble was there on one frame and gone on the next), and
 * 0 while it is not drawn.
 */
export const closingAt = (x: Pick<StageShape, 'atMs' | 'untilMs'>, ms: number): number => {
  if (ms < x.atMs) return 0;
  return x.untilMs === undefined || ms <= x.untilMs ? 1 : Math.max(0, 1 - (ms - x.untilMs) / SHRINK_OUT_MS);
};

/**
 * Where something at `v` is drawn while it shrinks away toward `to` (each across, or each down), `closing` of its size
 * left (closingAt): what rides on a shape goes to the shape's middle with it, and a close-up's line into its circle.
 */
export const shrunkToward = (v: number, to: number, closing: number): number => to + (v - to) * closing;

/**
 * Whether a prop riding on a shape is drawn at a time: only while its shape shows (a picture in a thought bubble opens
 * and ends with it, KI-806), its shrinking away included; one riding on nothing, always.
 */
export const ridesShownAt = (host: Pick<StageShape, 'atMs' | 'untilMs'> | undefined, ms: number): boolean => !host || closingAt(host, ms) > 0;

/** A point turned by `deg` about a centre (px; y down, so positive degrees turn clockwise on screen, as CSS rotate does). */
export const turnAbout = (x: number, y: number, cx: number, cy: number, deg: number) => {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: cx + (x - cx) * c - (y - cy) * s, y: cy + (x - cx) * s + (y - cy) * c };
};

// ── Colour ───────────────────────────────────────────────────────────────────

/** Mix two "#rrggbb" colours (t = 0: a, 1: b). */
export const mixColour = (a: string, b: string, t: number) => {
  const pa = parseInt(a.slice(1, 7), 16);
  const pb = parseInt(b.slice(1, 7), 16);
  const ch = (shift: number) => Math.round(lerp((pa >> shift) & 255, (pb >> shift) & 255, t));
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`;
};

/**
 * The share of a time-of-day grade the cast takes (STAGE-1): the set takes it in full, the people and their objects
 * this much of it, so they still read against a night set (story 1's fourth render lost its masked robber and its
 * staff into the dark blue of its night scenes: "dark on the dark set and hard to read").
 */
export const CAST_GRADE_SHARE = 0.45;

/** The per-channel multiply (0..1) a grade lays on the cast: the grade's colour at `share` of its opacity. */
export const castGradeOf = (tint: { colour: string; opacity: number }, share = CAST_GRADE_SHARE) => {
  const p = parseInt(mixColour('#ffffff', tint.colour, Math.max(0, Math.min(1, tint.opacity * share))).slice(1, 7), 16);
  const ch = (shift: number) => Math.round((((p >> shift) & 255) / 255) * 1000) / 1000;
  return { r: ch(16), g: ch(8), b: ch(0) };
};

// ── The still check (R6) ─────────────────────────────────────────────────────

/** How often a flight is read for the still check. */
const FLIGHT_STILL_STEP_MS = 100;

/**
 * The longest stretch (ms) of a stage scene in which nothing inside the frame
 * acts: no entrance or exit, pose swap, hop, talking, prop move or landing,
 * pop, shape appearing or turning, or camera move. Idle bob and effects do not
 * count; nor, on a calm stage, hops, talking or a landing's rebound (it draws
 * none of them). A thing that flies (KI-802) acts while it hangs in the air
 * where the camera shows it: it rises and falls there, and turns round. R6
 * wants this ≤ ~3 s.
 */
export const longestStillMs = (p: RenderStageParams, sceneMs: number, motion: StageMotion = 'cartoon'): number => {
  const m = STAGE_MOTION;
  const calm = motion === 'calm';
  const spans: [number, number][] = [];
  for (const a of p.actors) {
    if (a.enter.from !== 'here') spans.push([a.enter.atMs, a.enter.atMs + (a.enter.from === 'none' ? m.squashMs : bySide(a.enter.from) ? SIDE_WALK_MS : m.actionMs)]);
    if (a.exit) spans.push([a.exit.atMs, a.exit.atMs + (bySide(a.exit.to) ? SIDE_WALK_MS : m.actionMs)]);
    // A walk across the floor moves them all the way (KI-844).
    if (a.walk) spans.push([a.walk.atMs, a.walk.atMs + a.walk.ms]);
    a.poses.slice(1).forEach((x) => spans.push([x.atMs, x.atMs + m.squashMs]));
    (a.turns ?? []).forEach((t) => spans.push([t, t + m.squashMs]));
    if (calm) continue;
    a.hops.forEach((t) => spans.push([t, t + m.hopMs]));
    a.talk.forEach(([s, e]) => spans.push([s, e]));
  }
  for (const pr of p.props) {
    pr.keys.forEach((k, i) => {
      const prev = pr.keys[i - 1];
      if (!prev) return spans.push([k.atMs, k.atMs]);
      const changes = prev.x !== k.x || prev.y !== k.y || (prev.rotation ?? 0) !== (k.rotation ?? 0) || (prev.scale ?? 1) !== (k.scale ?? 1);
      if (changes) spans.push([prev.atMs, k.atMs + (pr.landing === 'bounce' && !calm ? m.landingMs : 0)]);
    });
    // Its picture is mirrored at each of its turns, whatever it is (the stage draws any prop's turns).
    (pr.turns ?? []).forEach((t) => spans.push([t, t + m.squashMs]));
    if (pr.placement !== 'flies' || !pr.flight?.bob) continue;
    // In the air where the camera shows it, it rises and falls (read every FLIGHT_STILL_STEP_MS).
    let from: number | null = null;
    for (let ms = 0; ms < sceneMs; ms += FLIGHT_STILL_STEP_MS) {
      const s = flightAt(pr, ms);
      const cam = cameraAt(p.camera.keys, ms);
      const sx = s ? 0.5 + cam.zoom * (s.x - 0.5 - cam.x) : -1;
      const sy = s ? 0.5 + cam.zoom * (s.y - 0.5 - cam.y) : -1;
      const swings = !!s && flightSwingAt(pr, s.y, s.scale) >= 0.5 && sx > 0 && sx < 1 && sy > 0 && sy < 1;
      if (swings && from === null) from = ms;
      if (!swings && from !== null) {
        spans.push([from, ms]);
        from = null;
      }
    }
    if (from !== null) spans.push([from, sceneMs]);
  }
  for (const pop of p.pops) spans.push([pop.atMs, pop.atMs + m.actionMs]);
  for (const s of p.shapes) {
    if (s.atMs > 0) spans.push([s.atMs, s.atMs + m.actionMs]);
    // A close-up that closes early is seen to: its line is drawn into its circle as both shrink away. What else goes
    // before the shot ends (a thought bubble) has never been counted; counting it would move finished stories' cameras.
    if (s.shrinksTo && s.untilMs !== undefined) spans.push([s.untilMs, s.untilMs + SHRINK_OUT_MS]);
    s.rotationKeys.forEach((k, i) => {
      const prev = s.rotationKeys[i - 1];
      if (prev && prev.rotation !== k.rotation) spans.push([k.ease === 'snap' ? Math.max(prev.atMs, k.atMs - m.snapMs) : prev.atMs, k.atMs]);
    });
  }
  p.camera.keys.forEach((k, i) => {
    const prev = p.camera.keys[i - 1];
    if (prev && (prev.zoom !== k.zoom || prev.x !== k.x || prev.y !== k.y)) spans.push([k.ease === 'snap' ? Math.max(prev.atMs, k.atMs - m.snapMs) : prev.atMs, k.atMs]);
  });
  spans.sort((a, b) => a[0] - b[0]);
  let longest = 0;
  let covered = 0;
  for (const [s, e] of spans) {
    if (s > covered) longest = Math.max(longest, Math.min(s, sceneMs) - covered);
    covered = Math.max(covered, e);
    if (covered >= sceneMs) break;
  }
  return Math.max(longest, sceneMs - covered);
};
