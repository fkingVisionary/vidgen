import { RENDER_LIMITS, RenderStageParams, narratorZone, stageIssues, type AnimationRenderReport, type NarratorBleed, type NarratorBox, type StageMotion } from '@docengine/core';
import { longestStillMs } from '@docengine/render';
import { clearCaptionBand } from './captions.ts';
import { continuousFraming, framingAfter, type LastFraming } from './framing.ts';
import { ensureMotion, finalizeStage, keepActorsInFrame, withSets, type SpriteAspect } from './motion.ts';
import { clearNarratorZone, type ClearedCorner } from './narrator.ts';
import { alreadyHere, blockingAfter, faceTheAction, facingAfter, heldAtCut, keepBlocking, keepFacing, leaveBeforeCut, standingByPlaceAfter, standingIn, vehiclesThatFit, type Blocking, type Facing, type PlacesOf, type StandingByPlace } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { headPlaceOf, withHeadsKept, withPoseScales, type PoseHead } from './pose-scale.ts';
import { spaceActors } from './spacing.ts';
import type { SpecScene } from './spec.ts';
import type { LargeProps } from './scale.ts';
import { groundProps, keepInPlace, placedAfter, settleProps, type Ambient, type Placed, type SetSurfaces } from './surfaces.ts';

/**
 * The planned scenes as they are rendered, once the cast is known: the one
 * way a production render and the look bench both build them, so the bench
 * shows what a real video would.
 *
 * - No bare stage: a scene without a set borrows the nearest scene's, else
 *   the set at `anchorPath` (null: none); an insert card that holds its
 *   object stays as it is.
 * - A scene keeps only the sprites the run has (its simple staging when its
 *   own actors cannot be had).
 * - The cast is graded to its set's own light; no prop floats (each rests on
 *   a surface of its set, or lands on one, or leaves the frame); no actor is
 *   cut off, across or from head to feet, by the set's edge or the camera
 *   (with `spriteAspect`, by the real width of its widest pose); something
 *   moves at least every `maxHold` ms.
 * - The prop precheck, on every scene after settling: a prop that would still
 *   hang in mid-air is left out, and with `maxPropHeight` a prop larger than
 *   that is brought down to it and set down. What it caught is in `caught`
 *   and in the scene's notes.
 * - With `poseScale` (STAGE-1), each pose is drawn at its share of the actor's
 *   height, so a person keeps one head size whatever the pose.
 * - With `poseHead` (KI-735), each later pose is moved sideways so the head
 *   stays where the person's first pose had it (pose-scale.ts).
 * - With `spriteAspect` (STAGE-1b), people are spaced by their drawings' real
 *   widths and kept beside a large object, never in front of its middle
 *   (spacing.ts).
 * - With `places` (CUT-2, places.ts), a vehicle stands only where one can be (never in a room, never as a second one
 *   of a kind the set has painted in), and people already seen in a place stand where they stood there. At a straight
 *   cut within one place no one vanishes, moves or turns round (KI-740): whoever the next shot does not open on walks
 *   off before the cut, whoever is still there keeps their spot and the way they face (the newcomers make room), and
 *   everyone faces the action, turning round where that changes (places.ts).
 * - With `large` (PILOT-FIX-5a), a vehicle or another large object stands on
 *   the floor all the way, behind the actors, under its own cap instead of the
 *   hand-held one; the narrator's corner moves it along the floor.
 * - With `captions` (the band the channel's captions are burned over, KI-739),
 *   once the camera is final a prop under the band is set down where it is
 *   clear of it all through the shot (captions.ts), clear of the narrator's
 *   corner too where there is one; the corner's own staging does the same.
 *
 * Each step must leave a valid scene; one that would not is skipped for that
 * scene and noted (a camera key rounded 0.0001 past the set once failed a
 * whole video).
 *
 * With `narrator` (the channel's narrator on screen), each stage scene is also
 * staged with his corner clear (clearNarratorZone), in `corners`: the final
 * scenes keep their own staging, and the narrator's planner takes the cleared
 * one for the scenes he is on screen in (a scene he steps aside for plays as
 * the choreographer staged it). Without it nothing here changes.
 */
export interface BuiltScenes {
  final: SpecScene[];
  stills: AnimationRenderReport['stillCheck']['scenes'];
  /** One row per scene (its times are the spec's: filled in by the caller once the spec is assembled). */
  reports: AnimationRenderReport['scenes']['list'];
  fallbacks: AnimationRenderReport['fallbacks'];
  /** What the no-bare-stage rule changed. */
  notes: string[];
  /** What the prop precheck caught and did about it, per scene (empty: every object sits on something, at a plausible size). */
  caught: { id: string; shotKey: string | null; notes: string[] }[];
  /** With `narrator`: each stage scene staged with his corner clear, or why it cannot be (absent without one). */
  corners?: Map<string, ClearedCorner>;
}

export function buildScenes(a: {
  planned: readonly PlannedScene[];
  /** The public-dir paths the run has. */
  has: (path: string) => boolean;
  /** The last-resort set of a scene without one (null: none). */
  anchorPath: string | null;
  /** Background path → the light its sprites are graded with. */
  ambient: ReadonlyMap<string, Ambient | null>;
  /** Background path → where objects can rest in it (unknown: the floor). */
  surfaces: ReadonlyMap<string, SetSurfaces | null>;
  maxHold: number;
  motion: StageMotion;
  /** The tallest a prop in a place may be (a share of the frame); absent: sizes are not checked. */
  maxPropHeight?: number;
  /** The large objects (their sprites) and their own cap (PILOT-FIX-5a); absent: every prop is held to `maxPropHeight`. */
  large?: LargeProps;
  /**
   * The channel grounds its props (SW-031): a prop on a straight path travels on the floor or a table top, never through
   * the air, and a prop set down keeps its spot in the next shots in the same place (PILOT-FIX-4). Absent: as before.
   */
  grounded?: boolean;
  /** A sprite's width against its height by its path (absent or null: the standing figure's nominal shape). */
  spriteAspect?: SpriteAspect;
  /** A pose sprite's share of its actor's height (STAGE-1, pose-scale.ts; absent or undefined: the actor's height). */
  poseScale?: (sprite: string) => number | undefined;
  /** Where a pose sprite's head is across its picture (KI-735, pose-scale.ts; absent or undefined: the pose is drawn where its actor stands). */
  poseHead?: (sprite: string) => PoseHead | undefined;
  /** The plan's rooms and vehicles (CUT-2): vehicles only where they fit, people where they last stood in a place. Absent: as before. */
  places?: PlacesOf;
  /** The channel's narrator on screen: his height (the profile's), his scale and bleed when it has them (SW-031), and the frame's width over its height (default 16:9). */
  narrator?: { height: number; scale?: number | undefined; bleed?: NarratorBleed | undefined; aspect?: number };
  /** The band the channel's captions are burned over (its caption look's block, KI-739); absent or null: no props are moved for it. */
  captions?: NarratorBox | null;
}): BuiltScenes {
  const { has, maxHold, motion } = a;
  const stills: BuiltScenes['stills'] = [];
  const reports: BuiltScenes['reports'] = [];
  const fallbacks: BuiltScenes['fallbacks'] = [];
  const caught: BuiltScenes['caught'] = [];
  const dressed = withSets(a.planned, has, a.anchorPath);
  const corner = a.narrator ? narratorZone(a.narrator, a.narrator.aspect).reserved : null;
  const corners = corner ? new Map<string, ClearedCorner>() : undefined;
  // Background path → where its objects came to rest so far (grounded only).
  const placed = new Map<string, Placed>();
  // Background path → where each person last stood in it, and the way they faced (places only).
  const blocking = new Map<string, Blocking>();
  const facings = new Map<string, Facing>();
  // Who was still standing in each place when the story last left it (places only; a cutaway forgets no one, CUT-4).
  let standing: StandingByPlace = new Map();
  // Where the shot before left the camera, when it was staged (places only; a cut within one place carries it on, CUT-5).
  let lastFraming: LastFraming | null = null;
  // Where a pose's head is drawn from its actor's spot: a place remembers its people by their heads (KI-735).
  const headAt = a.poseHead ? headPlaceOf(a.poseHead) : undefined;
  // Each stage scene with the sprites the run has, ahead of the loop: a scene looks at the next one's (KI-740).
  const finals = dressed.scenes.map((x) => (x.template === 'stage' ? finalizeStage(x, has) : null));
  const final: SpecScene[] = dressed.scenes.map((x, i) => {
    if (x.template !== 'stage') {
      lastFraming = null;
      reports.push({ id: x.id, shotKey: x.shotKey, template: x.template, source: x.source, startMs: 0, endMs: 0, notes: x.notes });
      return { id: x.id, shotKey: x.shotKey, startMs: x.startMs, endMs: x.endMs, template: x.template, params: x.params };
    }
    const f = finals[i]!;
    const sceneMs = x.endMs - x.startMs;
    const guarded = <T extends { params: RenderStageParams }>(before: RenderStageParams, step: string, r: T): T => {
      const ok = RenderStageParams.safeParse(r.params);
      if (ok.success && !stageIssues(ok.data, sceneMs).length) return r;
      f.notes.push(`${step} skipped: it would have made the scene invalid`);
      return { ...r, params: before };
    };
    // One head size per person whatever the pose (STAGE-1): a seated or crouching pose drawn smaller.
    const scaled = a.poseScale ? guarded(f.params, 'drawing each pose at its size', { params: withPoseScales(f.params, a.poseScale) }).params : f.params;
    // One head place per person whatever the pose (KI-735): a later pose moved sideways so the head stays put.
    const sized = a.poseHead ? guarded(scaled, 'keeping each head in place at a change of pose', { params: withHeadsKept(scaled, a.poseHead) }).params : scaled;
    // The cast graded to the set's own light (a dark or warm painted set otherwise left them looking pasted on).
    const light = a.ambient.get(sized.set.background ?? '') ?? null;
    const graded = guarded(sized, 'grading the cast to the set', { params: light ? { ...sized, set: { ...sized.set, ambient: light } } : sized });
    // An object set down in this place before is where it was put (grounded).
    const kept = a.grounded ? guarded(graded.params, 'keeping the props in place', keepInPlace(graded.params, placed.get(graded.params.set.background ?? ''))) : { params: graded.params, notes: [] };
    if (kept.notes.length && kept.params !== graded.params) f.notes.push(...kept.notes);
    // A vehicle only where one can be: never in a room, never a second of a kind the set has painted in (CUT-2).
    const bg = kept.params.set.background ?? '';
    const fitting = a.places ? vehiclesThatFit(kept.params, { room: a.places.rooms.get(bg), painted: (a.surfaces.get(bg)?.keepClear ?? []).map((k) => k.label), vehicles: a.places.vehicles }) : null;
    const fit = fitting ? guarded(kept.params, 'keeping vehicles where they fit', fitting) : { params: kept.params, notes: [] };
    if (fitting && fit.params === fitting.params) f.notes.push(...fitting.notes);
    const lit = { params: fit.params };
    // No prop floats: each rests on a surface of its set, or lands on one (or leaves the frame).
    const settled = guarded(lit.params, 'settling the props', settleProps(lit.params, a.surfaces.get(lit.params.set.background ?? '') ?? null, a.grounded, a.large));
    // The precheck: nothing hangs in mid-air over the place, nothing is larger than a prop can be.
    // Every camera key keeps the actors inside the frame, before and after the punch-ins (which zoom in).
    const where = a.surfaces.get(lit.params.set.background ?? '') ?? null;
    const grounded = guarded(settled.params, 'the prop precheck', groundProps(settled.params, where, a.maxPropHeight, a.grounded, a.large));
    if (grounded.notes.length && grounded.params !== settled.params) {
      f.notes.push(...grounded.notes);
      caught.push({ id: x.id, shotKey: x.shotKey ?? null, notes: grounded.notes });
    }
    // Someone still standing here when the story last left this place is already here at the cut, not popping up
    // again (CUT-3), after a cutaway as well (CUT-4), and faces the way they faced (KI-740).
    const staying = a.places && bg ? alreadyHere(grounded.params, standingIn(standing, bg), bg) : null;
    const stayed = staying ? guarded(grounded.params, 'keeping people on at the cut', staying) : { params: grounded.params, notes: [] };
    if (staying && stayed.params === staying.params) f.notes.push(...staying.notes);
    // No one vanishes at a straight cut within one place (KI-736, KI-740): whoever the next shot of it does not open on
    // walks off before the cut.
    const leaving = a.places ? leaveBeforeCut(stayed.params, sceneMs, finals[i + 1]?.params ?? null, { has, poseScale: a.poseScale, calm: motion === 'calm' }) : null;
    const left = leaving ? guarded(stayed.params, 'walking off before the cut', leaving) : { params: stayed.params, notes: [] };
    if (leaving && left.params === leaving.params) f.notes.push(...leaving.notes);
    const hold = a.places && bg ? heldAtCut(left.params, standingIn(standing, bg), bg) : new Set<string>();
    const facingOn = hold.size ? keepFacing(left.params, hold, facings.get(bg)) : null;
    const faced = facingOn ? guarded(left.params, 'keeping the way people face at the cut', facingOn) : { params: left.params, notes: [] };
    if (facingOn && faced.params === facingOn.params) f.notes.push(...facingOn.notes);
    // Whoever was in this place before stands where they stood (CUT-2): a cut back to a place never moves its people
    // (their heads where they were, facing as they now do).
    const holding = a.places && bg ? keepBlocking(faced.params, blocking.get(bg), headAt) : null;
    const held = holding ? guarded(faced.params, 'keeping people where they stood', holding) : { params: faced.params, notes: [] };
    if (holding && held.params === holding.params) f.notes.push(...holding.notes);
    // People spaced by their drawings' real widths, beside a large object rather than in front of it (STAGE-1b); the
    // people already standing here at the cut keep their spot, and the newcomers make room (KI-740).
    const spacing = a.spriteAspect ? spaceActors(held.params, a.spriteAspect, a.large?.sprites, where?.keepClear, hold) : null;
    const spaced = spacing ? guarded(held.params, 'spacing the people', spacing) : { params: held.params, notes: [] };
    if (spacing && spaced.params === spacing.params) f.notes.push(...spacing.notes);
    // Everyone faces the action where they now stand, turning round where that changes (KI-740); each turn starts a
    // pose, whose head is kept in place (KI-735).
    const turning = a.places ? faceTheAction(spaced.params, sceneMs, hold) : null;
    const turnedRaw = turning ? guarded(spaced.params, 'facing the action', turning) : { params: spaced.params, notes: [] };
    if (turning && turnedRaw.params === turning.params) f.notes.push(...turning.notes);
    // A pose added since (standing up to walk off, a turn) keeps the head in place too.
    const turned = a.poseHead ? guarded(turnedRaw.params, 'keeping each head in place at a turn', { params: withHeadsKept(turnedRaw.params, a.poseHead) }).params : turnedRaw.params;
    // A straight cut to the same place opens on the last shot's framing unless the framing changes plainly (CUT-5,
    // KI-734): story 1's hand-made cut had to fix every small change of zoom or aim at such a cut, which read as a jump.
    const carrying = a.places ? continuousFraming(turned, lastFraming) : null;
    const carried = carrying ? guarded(turned, 'carrying the camera on', carrying) : { params: turned, notes: [] };
    if (carrying && carried.params === carrying.params) f.notes.push(...carrying.notes);
    const pre = guarded(carried.params, 'framing the actors', keepActorsInFrame(carried.params, a.spriteAspect));
    const moved = ensureMotion(pre.params, sceneMs, maxHold, motion);
    const post = guarded(moved.params, 'framing the actors', keepActorsInFrame(moved.params, a.spriteAspect));
    // Nothing that must be seen under the burned captions (KI-739): once the camera is final, a prop under the band is set
    // down clear of it all through the shot (and clear of the narrator's corner, which would only move it back).
    const banding = a.captions ? clearCaptionBand(post.params, sceneMs, a.captions, { surfaces: where, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}), avoid: corner }) : null;
    const banded = banding?.moved ? guarded(post.params, 'clearing the captions band', banding) : { params: post.params, notes: [] };
    if (banding?.moved && banded.params === banding.params) f.notes.push(...banding.notes);
    const framed = { params: banded.params, changed: pre.changed + post.changed, stoodIn: pre.params === carried.params ? 0 : pre.moved };
    const m = { ...moved, params: framed.params, longestStillMs: post.changed ? longestStillMs(post.params, x.endMs - x.startMs, motion) : moved.longestStillMs };
    stills.push({ id: x.id, longestStillMs: m.longestStillMs, ok: m.longestStillMs <= maxHold, fixed: m.fixed });
    if (a.places && m.params.set.background) standing = standingByPlaceAfter(standing, m.params, m.params.set.background);
    lastFraming = a.places ? framingAfter(m.params, sceneMs) : null;
    if (a.places && m.params.set.background) blocking.set(m.params.set.background, blockingAfter(m.params, blocking.get(m.params.set.background), headAt));
    if (a.places && m.params.set.background) facings.set(m.params.set.background, facingAfter(m.params, facings.get(m.params.set.background)));
    if (a.grounded && m.params.set.background) placed.set(m.params.set.background, placedAfter(m.params, placed.get(m.params.set.background)));
    if (corner && corners) corners.set(x.id, clearedFor(m.params, sceneMs, corner, { maxHold, motion, where, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}), band: a.captions ?? null }));
    if (f.fallbackReasons.length && f.source === 'fallback') fallbacks.push({ shotKey: x.shotKey ?? x.id, reasons: f.fallbackReasons });
    reports.push({ id: x.id, shotKey: x.shotKey, template: 'stage', source: f.source, startMs: 0, endMs: 0, notes: [...x.notes, ...f.notes, ...(m.fixed ? [`${motion === 'calm' ? 'slow camera moves' : 'camera punch-ins or idle hops'} added: the longest still stretch is now ${m.longestStillMs} ms`] : []), ...(framed.stoodIn ? [`${framed.stoodIn} actor(s) stood further in: their widest pose would have been cut off at the edge`] : []), ...(framed.changed ? [`${framed.changed} camera key(s) eased so no actor is cut off`] : [])] });
    return { id: x.id, shotKey: x.shotKey, startMs: x.startMs, endMs: x.endMs, template: 'stage', params: m.params };
  });
  return { final, stills, reports, fallbacks, notes: dressed.notes, caught, ...(corners ? { corners } : {}) };
}

/**
 * A built stage scene with the narrator's corner clear. Clearing can ease a camera punch-in away; when that leaves the
 * scene still for longer than `maxHold`, motion is added again and the corner cleared once more (kept only if clear).
 */
function clearedFor(params: RenderStageParams, sceneMs: number, corner: ReturnType<typeof narratorZone>['reserved'], o: { maxHold: number; motion: StageMotion; where: Parameters<typeof clearNarratorZone>[3]['surfaces']; aspect?: SpriteAspect; large?: ReadonlySet<string>; band?: NarratorBox | null }): ClearedCorner {
  const opts = { fps: RENDER_LIMITS.fps, surfaces: o.where ?? null, ...(o.aspect ? { aspect: o.aspect } : {}), ...(o.large ? { large: o.large } : {}), band: o.band ?? null };
  const c = clearNarratorZone(params, sceneMs, corner, opts);
  if (!c.cleared || !c.changed || longestStillMs(c.params, sceneMs, o.motion) <= o.maxHold) return c;
  const moved = ensureMotion(c.params, sceneMs, o.maxHold, o.motion);
  const again = clearNarratorZone(moved.params, sceneMs, corner, opts);
  return again.cleared ? { ...again, changed: true, notes: [...c.notes, ...again.notes, 'motion added again after the camera was eased'] } : c;
}
