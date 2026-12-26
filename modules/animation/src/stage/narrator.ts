import {
  MOUTH_LEVEL,
  NARRATOR_AWAY_REASONS,
  NARRATOR_MODES,
  NARRATOR_LAYOUT,
  NARRATOR_LIMITS,
  NARRATOR_REACTIONS,
  NARRATOR_REST_FACE,
  NARRATOR_TIMING,
  RenderStageParams,
  encodeMouthLevels,
  narratorCutMs,
  narratorModeIssues,
  narratorMomentEdges,
  narratorMouthOffFrames,
  narratorTally,
  narratorZone,
  stageIssues,
  type AnimationCheck,
  type AnimationPresenterReport,
  type BeatFunction,
  type CaptionLook,
  type ChannelNarrator,
  type ChannelNarratorModes,
  type ChannelProfile,
  type DeliveryEmotion,
  type LookSceneScore,
  type NarratorAwayReason,
  type NarratorSize,
  type NarratorBox,
  type NarratorReactionKey,
  type PresenterBeat,
  type PresenterExpression,
  type PresenterMascotFiles,
  type PresenterPose,
  type RenderNarrator,
  type RenderNarratorAction,
  type RenderNarratorModes,
  type RenderNarratorMoment,
  type RenderNarratorWindow,
  type StageActor,
  type StageCameraKey,
  type StageMotion,
  type StagePop,
  type StageProp,
} from '@docengine/core';
import { parseMp3 } from '@docengine/providers';
import {
  actorMotionAt,
  artRightBelow,
  captionBandFor,
  captionBandOf,
  cameraAt,
  clearOfBand,
  clearOfLabel,
  FIGURE_BOX,
  furthestFaceX,
  LIVELY_MOUTH_RULE,
  longestStillMs,
  modeFrames,
  modeShares,
  momentMoves,
  MOUTH_RULE,
  msToFrame,
  narratorBox,
  narratorWindowFrames,
  needsHalo,
  PEEK_PLACE,
  placeLean,
  posesOver,
  propAt,
  punchedBox,
  shiftTimings,
  specFrames,
  STAGE_MOTION,
  standingBox,
  standingHeight,
  timedMouthLevels,
  type CameraPose,
  type LoudnessEnvelope,
  type ModeBand,
  type ModeFrame,
  type MouthTimings,
  type NarratorCanvas,
} from '@docengine/render';
import sharp from 'sharp';
import type { JoinOpts, joinCut } from './build.ts';
import { clearCaptionBand } from './captions.ts';
import { CAMERA_PACE, breaths } from './camera-pace.ts';
import { copiesApart } from './copies.ts';
import { newSlivers, setThings, sliverWords, type EdgeThing } from './edges.ts';
import { leftEmpty } from './empty.ts';
import { BARE_MAP_NOTE, bareMaps } from './off-map.ts';
import { flightsWholeAt, stagesFlight } from './flight.ts';
import { surfacesAt } from './floors.ts';
import { plainChange } from './framing.ts';
import { keepLinesOff, type LinesInput } from './lines.ts';
import { actorHalfWidth, boxToHoldAt, drawnReach, heldThings, heldWorseAt, slideToHold, type SpriteAspect } from './motion.ts';
import { placeOfSet } from './place.ts';
import { FRAME_ASPECT, FLOOR_Y, flies, halfWidth, MAX_OVERLAP } from './rules.ts';
import { movedInFront, movedIntoSolids, solidsAtFeet, solidsStoodIn, spaceActors } from './spacing.ts';
import { sentencesOf, timelineCaptionWords, type AssembledSpec, type SpecScene, type SpecSentence } from './spec.ts';
import { LARGE_GAP } from './scale.ts';
import { restacked, restingPlace, type SetSurfaces } from './surfaces.ts';
import type { ShotInput, StageWord } from './types.ts';

/**
 * The narrator on screen (SW-024), planned: where a channel's profile has
 * visual.narrator, the story render's spec carries spec.narrator, which the
 * renderer draws small in the bottom-left corner over the scenes. Everything
 * here is pure code (no model call) but the corner's light, read from a set's
 * picture (cornerLumaOf).
 *
 * - The corner (clearNarratorZone): in a stage scene he is on screen in, the
 *   story's people, props and pops stand clear of his reserved corner
 *   (core's narratorZone): an actor's centre at x ≥ the corner's right edge
 *   plus its half width (about 0.27 for a 0.58 figure beside a 0.42
 *   narrator), the same for free props and for pops low enough to meet it;
 *   then every camera key looks far enough left, or zooms out toward 1, that
 *   nothing comes back into the corner on screen. A scene that still cannot
 *   be cleared is one he steps aside for ('zone'). rules.ts and motion.ts are
 *   not touched: the clamp lives here.
 * - The windows (planNarrator): he steps aside, always, for a scene that is
 *   not a stage ('template': a title card, map, document, chart, timeline,
 *   motion, painted or clip scene), whose corner cannot be cleared ('zone')
 *   or where the look judge found him in the way ('look'). Optional
 *   step-asides (the climax, an extreme wide or establishing wide shot, an
 *   insert) are taken in rank order while he is on screen more than the
 *   profile's target plus NARRATOR_TIMING.coverageSlack, never making a run
 *   away longer than the profile's maxAwayMs, and given up in reverse while
 *   he is under the target. A window lasts at least minWindowMs and a run
 *   away (made of optional step-asides only) at least minAwayMs. He never
 *   steps aside for one shot alone between two shots of its place he is on
 *   screen in (KI-757: story 1's roof, where he blinked out at one cut and
 *   back in at the next and the review read him as missing): an optional
 *   step-aside so is not taken, and a required one is held to the nearer
 *   change of place (the side that keeps him away the least), so he goes at
 *   a cut into or out of the place, when the run away stays within
 *   maxAwayMs; otherwise it stays a shot, noted (plan.blinks). Windows
 *   switch at the cuts (narratorCutMs); a window is split where the halo
 *   changes, the two halves touching ('cut' between them).
 * - The track: each on-screen shot gets a beat of NARRATOR_REACTIONS (first
 *   row that holds), at most one reaction (so one gesture) a shot, reactions
 *   at least reactionGapMs apart (the climax's return excepted), repeats
 *   dropped; his rest face is the story's (NARRATOR_REST_FACE).
 * - Living (SW-031, the profile's narrator.motion 'living'): while he is at
 *   rest between reactions his face changes at each sentence boundary to
 *   follow the line's emotion (SENTENCE_FACES, existing faces only), and the
 *   spec's narrator carries the sentence ends the renderer settles him at.
 * - The mouth: the narration's loudness and words on the video's clock
 *   (timedMouthLevels), one level per frame of the whole video.
 * - The measures: the overlaps (frames where his corner meets a story face,
 *   a pop or a name label: must be 0), the report's presenter section and
 *   the 'presenter' check.
 */

// ── The profile ──────────────────────────────────────────────────────────────

/** The profile's narrator (null: none, and nothing here runs). */
export const narratorOf = (profile: Pick<ChannelProfile, 'visual'>): ChannelNarrator | null => profile.visual.narrator ?? null;

/** His reserved corner in a frame of width × height (core's narratorZone: his height, or the profile's narrator with its scale and bleed). */
export const cornerOf = (size: NarratorSize, width: number, frameHeight: number): NarratorBox => narratorZone(size, width / frameHeight).reserved;

/**
 * Where the story's people stand clear of his corner, to two decimals (the choreographer is told it): the corner's
 * right edge plus half a standing figure of `actorHeight` (0.27 for the 0.42 narrator beside a 0.58 figure; 0.33 for
 * Say What?'s, 1.4 times larger and past the frame's edges, his corner holding his art's whole reach, SW-031).
 */
export const clearOfCornerX = (narrator: NarratorSize, actorHeight = 0.58): number => Math.round((narratorZone(narrator).reserved.x1 + halfWidth({ height: actorHeight })) * 100) / 100;

/** The look judge's issue that says he is in the way: it starts with "NARRATOR:". */
export const NARRATOR_ISSUE = /^\s*NARRATOR\s*:/i;
/** The same label written within an issue ("…the stage on the left: NARRATOR: keep him…"), in capitals as the judge is told to write it (KI-889). */
const NARRATOR_LABEL = /\bNARRATOR:/;
/** An issue that names him, */
const NAMES_HIM = /\b(narrator|mascot)\b/i;
/** says something is covered, */
const COVERS = /\b(cover(s|ed|ing)?|hid(e|es|den|ing)|overlap(s|ped|ping)?|block(s|ed|ing)?|obscur(e|es|ed|ing))\b/i;
/** and does not say he is fine as he is. */
const HE_IS_FINE = /\b(is|are|stays?) (fine|intended|allowed)\b|\bhis own\b|\bleave (it|him) (as is|alone)\b|\bno change\b|\bnot a fault\b/i;
/**
 * Under this score the look judge's rubric says a scene must be fixed ("6 = acceptable, below 6 = must be fixed"): an
 * issue of him covering something without the label counts in such a scene only (KI-889). Story 1's renders 6 to 9
 * wrote 28 such issues under 6 beside 11 labelled ones; the 10 at 6 or over say "keep the robbers clear of his
 * corner" and the like.
 */
export const NARRATOR_COVERS_BELOW = 6;

/** Whether an issue is the look judge's label for him in the way: "NARRATOR:" at its start, or in capitals within it. */
export const labelledNarratorIssue = (issue: string): boolean => NARRATOR_ISSUE.test(issue) || NARRATOR_LABEL.test(issue);

/**
 * Whether an issue says he covers something, without the label (KI-889): it names him and a covering ("the narrator
 * covers the left desk", "partly hidden behind the narrator") and does not call him fine as he is ("that is his corner,
 * so leave it as is"). Story 1's ninth render's first look wrote nine issues of him over a helicopter, a desk or a
 * door; one began with the label, so he stepped aside for one, and with the look's re-staging off (KI-632) the eight
 * others changed nothing.
 */
export const coveringNarratorIssue = (issue: string): boolean => NAMES_HIM.test(issue) && COVERS.test(issue) && !HE_IS_FINE.test(issue);

/** Whether a scene's issue is about him in the way: labelled, or a covering in a scene scored under NARRATOR_COVERS_BELOW. */
const narratorIssue = (issue: string, score: number): boolean => labelledNarratorIssue(issue) || (score < NARRATOR_COVERS_BELOW && coveringNarratorIssue(issue));

/** The scenes the look judge found him in the way in (narratorIssue). */
export const narratorIssueScenes = (scores: readonly Pick<LookSceneScore, 'id' | 'issues' | 'score'>[]): string[] =>
  scores.filter((s) => s.issues.some((i) => narratorIssue(i, s.score))).map((s) => s.id);

/** A scene's issues without the ones about him (code steps him aside for those: no re-staging fixes them). */
export const storyIssues = (issues: readonly string[], score: number): string[] => issues.filter((i) => !narratorIssue(i, score));

/**
 * What a look round has him step aside for (KI-889): the scenes it finds him in the way of that he is on screen in and
 * was not already stepped aside for. The first look and the second both: nothing is looked at a third time.
 */
export const lookAwayScenes = (
  scores: readonly Pick<LookSceneScore, 'id' | 'issues' | 'score'>[],
  onScreen: ReadonlySet<string>,
  already: ReadonlySet<string> = new Set(),
): string[] => narratorIssueScenes(scores).filter((id) => onScreen.has(id) && !already.has(id));

/** The look round's note of his step-asides: those he still presents are the shots left empty, his to present (KI-799). */
export const lookAwayNote = (away: readonly string[], onScreenAfter: ReadonlySet<string>, round: 'look' | 'second look'): string[] => {
  const aside = away.filter((id) => !onScreenAfter.has(id));
  const stays = away.filter((id) => onScreenAfter.has(id));
  const found = round === 'look' ? 'the look judge found him in the way (not re-staged)' : 'the second look found him in the way (not looked at a third time)';
  return [
    ...(aside.length ? [`the narrator steps aside for ${aside.join(', ')}: ${found}`] : []),
    ...(stays.length ? [`the narrator stays in ${stays.join(', ')} though the ${round} found him in the way: left empty, he is the one presenting it (KI-799)`] : []),
  ];
};

// ── Geometry ─────────────────────────────────────────────────────────────────

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** No picture's shape known: each person measured as a standing figure. */
const noShape: SpriteAspect = () => undefined;
/** A little more than rounding to three decimals can take back. */
const EPS = 0.002;
/** Room left on the far side of the outermost figure when the camera frames the actors (motion.ts keeps the same). */
const FRAME_MARGIN = 0.03;
/** A name label over an actor's head: its gap above the head and its height, of the frame's height; its font size in design px. */
const LABEL = { gap: 18 / 1080, height: 0.043, fontPx: 30, padPx: 36 } as const;

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const meets = (a: Box, b: Box) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** A box of the set as the camera shows it (the view centre 0.5 + x, 0.5 + y comes to the frame's centre, zoom about it). */
const onScreen = (b: Box, cam: CameraPose): Box => ({
  x0: 0.5 + cam.zoom * (b.x0 - 0.5 - cam.x),
  x1: 0.5 + cam.zoom * (b.x1 - 0.5 - cam.x),
  y0: 0.5 + cam.zoom * (b.y0 - 0.5 - cam.y),
  y1: 0.5 + cam.zoom * (b.y1 - 0.5 - cam.y),
});

/** A pop's box on the set (its text's width estimated from the font size, as the planner separates pops). */
export function popBox(p: Pick<StagePop, 'x' | 'y' | 'text' | 'size'>): Box {
  const w = (p.text.length * p.size * 0.62) / 1920;
  const h = (p.size * 1.25) / 1080;
  return { x0: p.x - w / 2, x1: p.x + w / 2, y0: p.y - h / 2, y1: p.y + h / 2 };
}

/**
 * An actor's whole figure on the set: as far each way as any of its poses is drawn (drawnReach: by the width of its
 * widest pose when the pictures' shapes are known, a pose moved sideways to keep the head in place that way, KI-819).
 */
const actorBox = (a: StageActor, aspect?: SpriteAspect): Box => {
  const q = drawnReach(a, aspect);
  return { x0: a.x - q.l, x1: a.x + q.r, y0: a.y - a.height, y1: a.y };
};

/** An actor's face: the top NARRATOR_LAYOUT.faceShare of its figure. */
const faceBox = (a: StageActor, aspect?: SpriteAspect): Box => {
  const b = actorBox(a, aspect);
  return { ...b, y1: b.y0 + a.height * NARRATOR_LAYOUT.faceShare };
};

/** An actor's name label over its head. */
const labelBox = (a: StageActor): Box | null => {
  if (!a.label) return null;
  const w = (a.label.length * LABEL.fontPx * 0.62 + LABEL.padPx) / 1920;
  const bottom = a.y - a.height - LABEL.gap;
  return { x0: a.x - w / 2, x1: a.x + w / 2, y0: bottom - LABEL.height, y1: bottom };
};

/** A prop's half width on the frame: from its picture's shape when known, else about as wide as tall. */
const propHalfWidth = (p: Pick<StageProp, 'height' | 'sprite'>, aspect?: SpriteAspect): number => (p.height * (aspect?.(p.sprite) ?? 0.8)) / FRAME_ASPECT / 2;

const propBox = (p: Pick<StageProp, 'height' | 'sprite'>, at: { x: number; y: number; scale?: number }, aspect?: SpriteAspect): Box => {
  const s = at.scale ?? 1;
  const hw = propHalfWidth(p, aspect) * s;
  const hh = (p.height * s) / 2;
  return { x0: at.x - hw, x1: at.x + hw, y0: at.y - hh, y1: at.y + hh };
};

/** Whether a prop is moving at a time (between two keys at different places): a throw or a drop crossing the frame, which may pass the corner. */
export const propMoving = (p: StageProp, ms: number): boolean => {
  const i = p.keys.findIndex((k) => k.atMs > ms);
  if (i <= 0) return false;
  const a = p.keys[i - 1]!;
  const b = p.keys[i]!;
  return a.x !== b.x || a.y !== b.y;
};

/** What the corner's checks need to hold each person where the stage draws them (KI-814): the frame rate and the motion style. */
export interface CornerDrawn {
  fps: number;
  motion: StageMotion;
}

/** A box of someone's figure where the stage draws it: slid on their way on or off a side, and scaled about their feet as they pop in or out (never past their size: a spring's overshoot stays within their place). */
const drawnBox = (b: Box, a: Pick<StageActor, 'x' | 'y'>, m: { dx: number; dy: number; scale: number }): Box => {
  const s = Math.min(1, m.scale);
  const dx = m.dx / FRAME_ASPECT;
  return { x0: a.x + (b.x0 - a.x) * s + dx, x1: a.x + (b.x1 - a.x) * s + dx, y0: a.y + (b.y0 - a.y) * s + m.dy, y1: a.y + (b.y1 - a.y) * s + m.dy };
};

/**
 * What of a stage scene meets his corner at a time of the scene: whole figures, props and pops (clearing), or faces, pops
 * and labels (the overlap count). With `drawn` (KI-814), each person where the stage draws them then (actorMotionAt),
 * from the frame they are first drawn until they no longer are: someone on their way on or off by a side meets it by
 * their whole figure in either mode (a walk is a whole figure crossing behind him: story 1 rebuilt walked 18 people on
 * or off past him in the shots he is on in, heads and shoulders showing over and beside him), someone popping in or out
 * at their size then. Without it, each person standing at their spot from the time they come on until the time they
 * go off: as the corner's clearing moves them, which can move only where people stand.
 */
function cornerHit(p: RenderStageParams, ms: number, corner: NarratorBox, sceneMs: number, mode: 'clear' | 'overlap', aspect?: SpriteAspect, drawn?: CornerDrawn): boolean {
  const cam = cameraAt(p.camera.keys, ms);
  const hit = (b: Box | null) => !!b && meets(onScreen(b, cam), corner);
  for (const a of p.actors) {
    if (drawn) {
      const m = actorMotionAt(a, msToFrame(ms, drawn.fps), drawn.fps, drawn.motion, FRAME_ASPECT, 1);
      if (!m || m.scale <= 0) continue;
      const at = (b: Box | null) => (b ? drawnBox(b, a, m) : null);
      if (mode === 'clear' || m.dx || m.dy ? hit(at(actorBox(a, aspect))) : hit(at(faceBox(a, aspect))) || hit(at(labelBox(a)))) return true;
      continue;
    }
    if (ms < a.enter.atMs || (a.exit && ms >= a.exit.atMs)) continue;
    if (mode === 'clear' ? hit(actorBox(a, aspect)) : hit(faceBox(a, aspect)) || hit(labelBox(a))) return true;
  }
  for (const pop of p.pops) {
    if (ms < pop.atMs || ms > (pop.untilMs ?? sceneMs)) continue;
    if (hit(popBox(pop))) return true;
  }
  if (mode === 'clear') {
    for (const prop of p.props) {
      // A prop riding a shape moves with it, and a throw or a drop in flight may pass the corner, as may a thing that
      // flies on its way across (KI-802). One hanging still, or standing, meets it as any prop does: it is staged clear
      // of what he keeps clear (flight.ts), and where it could not be, the corner is not clear and he is not shown in it.
      if (prop.attachTo !== undefined) continue;
      const st = propAt(prop, ms);
      if (!st || propMoving(prop, ms)) continue;
      if (hit(propBox(prop, st, aspect))) return true;
    }
  }
  return false;
}

/**
 * Whether anything the stage draws meets a box of the frame at a time of the scene (CLOSE-1, KI-846, closeups.ts): a
 * person where the stage draws them then, a pop, or a prop standing or hanging still (as his corner is cleared of them).
 */
export function stageMeets(p: RenderStageParams, ms: number, box: NarratorBox, sceneMs: number, drawn: CornerDrawn, aspect?: SpriteAspect): boolean {
  return cornerHit(p, ms, box, sceneMs, 'clear', aspect, drawn);
}

/** The scene's frames (from its start, at `fps`) where something meets his corner (see cornerHit): with `motion`, each person where the stage draws them (KI-814). */
export function cornerFrames(p: RenderStageParams, sceneMs: number, corner: NarratorBox, fps: number, mode: 'clear' | 'overlap', aspect?: SpriteAspect, motion?: StageMotion): number[] {
  const out: number[] = [];
  const frames = Math.max(1, msToFrame(sceneMs, fps));
  const drawn = motion ? { fps, motion } : undefined;
  for (let f = 0; f < frames; f++) if (cornerHit(p, (f * 1000) / fps, corner, sceneMs, mode, aspect, drawn)) out.push(f);
  return out;
}

/**
 * The frames of a scene (from its start, at `fps`) at which someone on their way on or off by a side meets his corner
 * where, standing at their spot, they do not (KI-812): cornerFrames holds each figure where it stands, and a walk on or
 * off crosses the frame. Their whole figure (as the clearing has it), slid as the stage draws the walk (actorMotionAt).
 */
export function walkCornerFrames(p: RenderStageParams, a: StageActor, sceneMs: number, corner: NarratorBox, fps: number, motion: StageMotion, aspect?: SpriteAspect): number[] {
  const out: number[] = [];
  const frames = Math.max(1, msToFrame(sceneMs, fps));
  const box = actorBox(a, aspect);
  for (let f = 0; f < frames; f++) {
    const m = actorMotionAt(a, f, fps, motion, FRAME_ASPECT, 1);
    if (!m || (!m.dx && !m.dy)) continue;
    const cam = cameraAt(p.camera.keys, (f * 1000) / fps);
    const slid = { x0: box.x0 + m.dx / FRAME_ASPECT, x1: box.x1 + m.dx / FRAME_ASPECT, y0: box.y0 + m.dy, y1: box.y1 + m.dy };
    if (meets(onScreen(slid, cam), corner) && !meets(onScreen(box, cam), corner)) out.push(f);
  }
  return out;
}

/** The set as it is: a camera key at zoom 1 (as the corner's clearing measures where people stand). */
const SET_AS_IS: readonly StageCameraKey[] = [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }];

/**
 * Whether someone's walk on (`way` 'on') or off ('off') by a side would pass his corner, or the room kept for his
 * presenter beat (`corner`), as the stage draws it (KI-814): their whole figure, slid on its spring, meets it at a frame
 * of that walk where, standing at their spot, they would not (walkCornerFrames). The scene builder decides it with the
 * ways on and off (waysClear), before the camera is final and before the corner's clearing moves whoever stands in it:
 * so it is measured where the clearing leaves them (right of it, where they stand in it), with the scene's camera as it
 * is then and with the set as it is (zoom 1), either one passing it counting. A walk on or off by the corner's side
 * passes it unless it goes by above it.
 */
export function walksPastCorner(p: RenderStageParams, a: StageActor, way: 'on' | 'off', sceneMs: number, corner: NarratorBox, fps: number, motion: StageMotion, aspect?: SpriteAspect): boolean {
  const moving = way === 'on' ? a.enter.from !== 'none' && a.enter.from !== 'here' : !!a.exit && a.exit.to !== 'none';
  if (!moving) return false;
  // Where the clearing stands them (clearActors: rounded up, so their edge is clear of it).
  const cleared = { ...a, x: Math.max(a.x, Math.ceil((corner.x1 + drawnReach(a, aspect).l) * 1000) / 1000) };
  const exitFrame = a.exit ? msToFrame(a.exit.atMs, fps) : Infinity;
  return [p.camera.keys, SET_AS_IS].some((keys) => walkCornerFrames({ ...p, camera: { keys: [...keys] } }, cleared, sceneMs, corner, fps, motion, aspect).some((f) => (f >= exitFrame) === (way === 'off')));
}

// ── Clearing the corner ──────────────────────────────────────────────────────

export interface ClearedCorner {
  /** The scene with its corner clear (its own params when nothing had to move). */
  params: RenderStageParams;
  /** Whether it is clear at every frame; false: he steps aside for it ('zone'), and the scene keeps its own staging. */
  cleared: boolean;
  /** Whether anything moved. */
  changed: boolean;
  /** What moved, or why it could not be cleared. */
  notes: string[];
}

/**
 * A stage scene as it is played where he steps aside for it, nothing else of it changed: someone still here at a cut
 * within one place who has no way off just after it clear of his corner, and so vanishes at the cut with him on screen,
 * goes by his corner instead (walking off, or popping away where they stand), or stays in it through the scene where
 * the next shot of the place has them back as it opens (KI-811) (KI-822); someone who went off in the place's shot just
 * before and has no way back on clear of his corner, and so pops up again where they stand as the scene opens with him
 * on screen, walks back on by it instead (KI-823). planNarrator steps him aside for it where that leaves him away for
 * no lone shot of its place and for no run longer than maxAwayMs.
 */
export interface CornerAside {
  /** The scene with them going by his corner, or staying in it, or walking back on by it. */
  params: RenderStageParams;
  /** Its report row's notes, in place of `replaces` (the notes saying they vanish at the cut, or pop up again). */
  notes: string[];
  replaces: string[];
  /** Why he steps aside for it: his note on its row, where he would be on screen without it. */
  why: string;
  /**
   * Where any of them stay through the scene (the next shot of its place having them back as it opens, KI-811): that
   * next scene (by id) as it is played after it, opening with them there where they stood, and its report row's note.
   */
  next?: { id: string; params: RenderStageParams; note: string };
  /**
   * Where he stays on for it all the same (the plan's KI-757 holds, KI-884): the scene as played then, his corner kept
   * clear, whoever new to the place with no way on clear of it there from its first frame, the cut into it dipping
   * through black (`dips`), and whoever with no way off clear of it staying to its end, the cut into the place's next
   * scene (`dipsNext`, by id) dipping so; its notes in place of `replaces`.
   */
  stay?: { params: RenderStageParams; notes: string[]; replaces: string[]; dips?: true; dipsNext?: string };
}

/** How much closer than they stood two people may end when the corner's clearing pushes one on (the spacing's slack). */
const PUSH_SLACK = 0.002;

/**
 * Actors clear of the corner on the set: a centre at x ≥ the corner's edge plus how far their drawings reach to their
 * left (drawnReach, as drawn: KI-819). Whoever that moves pushes the people to their right on, each kept from the one
 * before no closer than they stood (within PUSH_SLACK, so a sliver of a move pushes no one), nor closer than the overlap
 * rule allows by the two drawings' reaches (as the spacing has it) where they stood further apart; no one else moves
 * (KI-769: everyone was spread by a standing figure's width, undoing the spacing, which had measured each drawing as
 * drawn: render 4's SH068 moved a seated member of the depot's staff 0.7% of the frame into the next with no one in the
 * corner).
 */
function clearActors(actors: readonly StageActor[], corner: NarratorBox, aspect?: SpriteAspect): { actors: StageActor[]; moved: number; fits: boolean } {
  if (!actors.length) return { actors: [], moved: 0, fits: true };
  const order = actors.map((a, i) => ({ a, i })).sort((p, q) => p.a.x - q.a.x || p.i - q.i);
  const reach = order.map(({ a }) => drawnReach(a, aspect));
  // The overlap rule's allowance, as the spacing reckons it: by the further reach of the narrower drawing.
  const half = reach.map((q) => Math.max(q.l, q.r));
  const xs = order.map(({ a }, k) => Math.max(a.x, corner.x1 + reach[k]!.l));
  for (let k = 1; k < xs.length; k++) {
    if (xs[k - 1]! - order[k - 1]!.a.x < 1e-9) continue;
    const stood = order[k]!.a.x - order[k - 1]!.a.x;
    const rule = reach[k - 1]!.r + reach[k]!.l - MAX_OVERLAP * 2 * Math.min(half[k - 1]!, half[k]!);
    xs[k] = Math.max(xs[k]!, xs[k - 1]! + Math.min(stood, rule) - PUSH_SLACK);
  }
  // Too far right now: the group slides back left as far as the push took the last one, never into the corner.
  const last = order.length - 1;
  const over = Math.min(xs[last]! - order[last]!.a.x, xs[last]! + reach[last]!.r + FRAME_MARGIN - 1);
  if (over > 0) {
    const room = Math.min(...xs.map((x, k) => x - (corner.x1 + reach[k]!.l)));
    const back = Math.min(over, Math.max(0, room));
    for (let k = 0; k < xs.length; k++) xs[k] = xs[k]! - back;
  }
  const fits = xs.every((x, k) => x + reach[k]!.r <= 1 + 1e-9);
  const out = [...actors];
  let moved = 0;
  order.forEach(({ a, i }, k) => {
    if (Math.abs(xs[k]! - a.x) < 1e-9) return;
    const x = Math.ceil(xs[k]! * 1000) / 1000;
    if (Math.abs(x - a.x) < 1e-9) return;
    moved++;
    out[i] = { ...a, x: clamp(x, 0, 1) };
  });
  return { actors: out, moved, fits };
}

/**
 * A free prop's resting places clear of the corner (its last key, and any key it holds for longer than a crossing); a
 * throw in flight may pass it. A large object (its sprite in `large`, PILOT-FIX-5a) moves along the floor, never onto
 * a table, and pushes along with it the large objects it would otherwise stand in (SYS-1: the depot yard's two
 * helicopters, stood side by side, were put back into each other when the left one was moved out of the corner).
 */
function clearProps(props: readonly StageProp[], corner: NarratorBox, surfaces: SetSurfaces | null | undefined, aspect?: SpriteAspect, large?: ReadonlySet<string>): { props: StageProp[]; moved: number } {
  let moved = 0;
  const pushed = new Set<number>();
  const out = props.map((prop, index) => {
    if (prop.attachTo !== undefined || flies(prop)) return prop;
    const floorOnly = !!large?.has(prop.sprite);
    let changed = false;
    const keys = prop.keys.map((k, i) => {
      const next = prop.keys[i + 1];
      const holds = !next || next.atMs - k.atMs > NARRATOR_TIMING.crossingMs;
      const inside = k.x > 0 && k.x < 1 && k.y > 0 && k.y < 1;
      const box = propBox(prop, k, aspect);
      if (!holds || !inside || !(box.y1 > corner.y0 && box.x0 < corner.x1)) return k;
      const hw = propHalfWidth(prop, aspect) * (k.scale ?? 1);
      const x = round3(corner.x1 + hw + EPS);
      changed = true;
      // On a surface of the set there, else on the floor (a prop never hangs in the air; a large object stays on the floor).
      // As wide as it is drawn (KI-983): a wide thing was put on a table too narrow for it, or over its edge.
      const spot = restingPlace(x, prop.height, surfaces ?? null, floorOnly, 2 * hw);
      const sitsClear = !floorOnly && !meets(propBox(prop, spot, aspect), corner) && Math.abs(spot.y - k.y) > 0.01;
      const y = sitsClear ? spot.y : floorOnly || k.y >= corner.y0 ? round3((surfaces?.floorY ?? FLOOR_Y) - prop.height / 2) : k.y;
      return { ...k, x: sitsClear ? spot.x : x, y };
    });
    if (!changed) return prop;
    moved++;
    pushed.add(index);
    return { ...prop, keys };
  });
  // Left to right, each large object standing still that one moved here would stand in (or that was moved into one)
  // moves along beside it.
  const still = (prop: StageProp) => !!large?.has(prop.sprite) && prop.attachTo === undefined && !flies(prop) && prop.keys.every((k) => Math.abs(k.x - prop.keys[0]!.x) < 1e-6);
  const row = out.map((prop, index) => ({ prop, index })).filter((r) => still(r.prop)).sort((a, b) => a.prop.keys[0]!.x - b.prop.keys[0]!.x);
  for (let j = 1; j < row.length; j++) {
    const left = out[row[j - 1]!.index]!;
    const right = out[row[j]!.index]!;
    if (!pushed.has(row[j - 1]!.index) && !pushed.has(row[j]!.index)) continue;
    const need = round3(left.keys[0]!.x + propHalfWidth(left, aspect) + LARGE_GAP + propHalfWidth(right, aspect));
    if (right.keys[0]!.x >= need - 1e-6) continue;
    out[row[j]!.index] = { ...right, keys: right.keys.map((k) => ({ ...k, x: need })) };
    if (!pushed.has(row[j]!.index)) moved++;
    pushed.add(row[j]!.index);
  }
  return { props: out, moved };
}

/** Pops low enough to meet the corner moved right of it (their x lower bound becomes its edge plus their half width). */
function clearPops(pops: readonly StagePop[], corner: NarratorBox): { pops: StagePop[]; moved: number } {
  let moved = 0;
  const out = pops.map((p) => {
    const b = popBox(p);
    if (!(b.y1 > corner.y0 && b.x0 < corner.x1)) return p;
    moved++;
    return { ...p, x: round3(Math.min(1, corner.x1 + (b.x1 - b.x0) / 2 + EPS)) };
  });
  return { pops: out, moved };
}

/**
 * A camera key that shows nothing in the corner: looking far enough left that every box low enough to meet it stays
 * right of it on screen, while the frame still holds the actors on the right; where it cannot, zoomed out toward 1
 * (at 1 the camera shows the set as it is, and the set is clear). It looks down as far as the set's carried-down
 * `foot` lets it (KI-783).
 */
function clearKey(k: StageCameraKey, boxes: readonly Box[], right: number, corner: NarratorBox, below = Infinity, foot = 0): StageCameraKey {
  const fits = (zoom: number): StageCameraKey | null => {
    const room = Math.max(0, Math.floor((0.5 - 0.5 / zoom) * 1000) / 1000);
    const y = clamp(k.y, -room, Math.max(0, Math.floor((0.5 - 0.5 / zoom + foot) * 1000) / 1000));
    let hi = room;
    for (const b of boxes) {
      // Low enough on screen to meet the corner at this zoom and height.
      if (0.5 + zoom * (b.y1 - 0.5 - y) <= corner.y0) continue;
      hi = Math.min(hi, b.x0 - 0.5 + (0.5 - corner.x1) / zoom - EPS);
    }
    const lo = Math.max(-room, right - 0.5 - 0.5 / zoom + EPS);
    if (hi < lo) return null;
    // To three decimals, kept inside the bounds (EPS is wider than the rounding).
    let x = Math.round(clamp(k.x, lo, hi) * 1000) / 1000;
    if (x > hi) x = Math.floor(hi * 1000) / 1000;
    if (x < lo) x = Math.ceil(lo * 1000) / 1000;
    if (x < lo - 1e-9 || x > hi + 1e-9) return null;
    return { ...k, zoom, x, y };
  };
  if (below > k.zoom) {
    const same = fits(k.zoom);
    if (same) return same.x === k.x && same.y === k.y ? k : same;
  }
  for (let zoom = Math.floor(Math.min(k.zoom, below - 0.01) * 50) / 50; zoom > 1; zoom = round3(zoom - 0.02)) {
    const eased = fits(zoom);
    if (eased) return eased;
  }
  // A key already showing the set as it is stays as it is: nothing was eased (its note would say a camera moved).
  return k.zoom === 1 && k.x === 0 && k.y === 0 ? k : { ...k, zoom: 1, x: 0, y: 0 };
}

/**
 * A stage scene with his corner clear (see the file's comment): actors, free props and pops moved right of it on the
 * set (copies of one drawing side by side, KI-808), then each camera key eased so nothing comes back into it on
 * screen; checked at every frame. A scene that still meets it (a staging that does not fit right of the corner, an
 * object that cannot move) is not cleared: he steps aside for it, and it keeps its own staging.
 */
export function clearNarratorZone(input: RenderStageParams, sceneMs: number, corner: NarratorBox, opts: { fps: number; aspect?: SpriteAspect; surfaces?: SetSurfaces | null; large?: ReadonlySet<string>; band?: NarratorBox | null }): ClearedCorner {
  const { fps, aspect } = opts;
  if (!cornerFrames(input, sceneMs, corner, fps, 'clear', aspect).length) return { params: input, cleared: true, changed: false, notes: [] };
  const notes: string[] = [];
  const cast = clearActors(input.actors, corner, aspect);
  if (!cast.fits) return { params: input, cleared: false, changed: false, notes: [`its ${input.actors.length} actor(s) do not fit right of the narrator's corner`] };
  const props = clearProps(input.props, corner, opts.surfaces, aspect, opts.large);
  const pops = clearPops(input.pops, corner);
  let params: RenderStageParams = { ...input, actors: cast.actors, props: props.props, pops: pops.pops };
  // Copies of one drawing it set down one over the other (it sets each at the corner's edge, so two moved there are
  // drawn as one) set side by side clear of it instead (KI-808); what it did not move stays where it is.
  const apart = props.moved
    ? copiesApart(params, {
        ...(aspect ? { aspect } : {}),
        surfaces: opts.surfaces ?? null,
        ...(opts.large ? { large: (sprite: string) => opts.large!.has(sprite) } : {}),
        fixed: new Set(params.props.filter((y, n) => y === input.props[n])),
        sceneMs,
        avoid: corner,
      })
    : null;
  if (apart?.notes.length) params = { ...params, props: apart.params.props };
  // What lies on furniture moved right of him goes with it (KI-983).
  const together = restacked(input, params, opts.surfaces ?? null);
  params = together.params;
  // Every box that may be on screen during the scene, and how far right the frame must reach to hold the actors and
  // the large things the shot is about (FRAME-1, KI-837: keys eased off the corner cut off the helicopter it names).
  const boxes: Box[] = [...params.actors.map((a) => actorBox(a, aspect)), ...params.pops.map(popBox), ...params.props.filter((p) => p.attachTo === undefined).flatMap((p) => p.keys.filter((k, i) => !propMoving(p, k.atMs) || i === p.keys.length - 1).map((k) => propBox(p, k, aspect)))];
  const reach = [...params.actors.map((a) => a.x + actorHalfWidth(a, aspect)), ...heldThings(params, aspect).map((t) => t.box.r)];
  const right = reach.length ? Math.min(1, Math.max(...reach) + FRAME_MARGIN) : 0;
  const foot = params.set.foot ?? 0;
  const keys = params.camera.keys.map((k) => clearKey(k, boxes, right, corner, Infinity, foot));
  // Between two keys of different zooms the camera can still pass the corner (zoom and look move together): the
  // closer of the two keys around the first frame that meets it is eased further toward 1, until none does.
  for (let guard = 0; guard < 400; guard++) {
    const hit = cornerFrames({ ...params, camera: { keys } }, sceneMs, corner, fps, 'clear', aspect)[0];
    if (hit === undefined) break;
    const ms = (hit * 1000) / fps;
    const i = Math.max(0, keys.findLastIndex((k) => k.atMs <= ms));
    const j = [i, i + 1].filter((n) => n < keys.length).sort((a, b) => keys[b]!.zoom - keys[a]!.zoom)[0]!;
    if (keys[j]!.zoom <= 1) break;
    keys[j] = clearKey(keys[j]!, boxes, right, corner, keys[j]!.zoom, foot);
  }
  const eased = keys.filter((k, i) => k !== params.camera.keys[i]).length;
  params = { ...params, camera: { keys } };
  const parsed = RenderStageParams.safeParse(params);
  if (!parsed.success || stageIssues(parsed.data, sceneMs).length) return { params: input, cleared: false, changed: false, notes: ['keeping the narrator\'s corner clear would have made the scene invalid'] };
  params = parsed.data;
  // The captions' band (KI-739): a prop moved right of the corner lands at the band's edge, and a camera eased toward 1
  // shows the floor's middle again; what is now under the captions is set down clear of them and of the corner.
  const band = opts.band ? clearCaptionBand(params, sceneMs, opts.band, { surfaces: opts.surfaces ?? null, ...(aspect ? { aspect } : {}), ...(opts.large ? { large: opts.large } : {}), avoid: corner }) : null;
  const banded = band?.moved ? RenderStageParams.safeParse(band.params) : null;
  if (band && banded?.success && !stageIssues(banded.data, sceneMs).length) params = banded.data;
  if (cast.moved) notes.push(`${cast.moved} actor(s) moved right of the narrator's corner`);
  if (props.moved) notes.push(`${props.moved} prop(s) moved right of the narrator's corner`);
  if (apart?.notes.length) notes.push(...apart.notes);
  notes.push(...together.notes);
  if (pops.moved) notes.push(`${pops.moved} pop(s) moved right of the narrator's corner`);
  if (eased) notes.push(`${eased} camera key(s) eased so nothing comes back into the narrator's corner`);
  if (band && params === banded?.data) notes.push(...band.notes);
  const left = cornerFrames(params, sceneMs, corner, fps, 'clear', aspect);
  if (left.length) return { params: input, cleared: false, changed: false, notes: [`something still meets the narrator's corner in ${left.length} frame(s) after moving what could be moved`] };
  return { params, cleared: true, changed: true, notes };
}

// ── The corner's light ───────────────────────────────────────────────────────

/** Rec. 709 luma (0..255) of a "#rrggbb" colour. */
export function colourLuma(hex: string): number {
  const n = parseInt(hex.slice(1, 7), 16);
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
}

/**
 * The mean luma (Rec. 709, 0..255) of a set's picture inside his corner, as the stage shows it with a still camera:
 * cover-fitted to a frame of `aspect`, as ambientOf reads the set's light.
 */
export async function cornerLumaOf(bytes: Uint8Array, corner: NarratorBox, aspect = 16 / 9): Promise<number | null> {
  const W = 320;
  const H = Math.round(W / aspect);
  const frame = await sharp(bytes).resize(W, H, { fit: 'cover', position: 'centre' }).removeAlpha().raw().toBuffer();
  const x0 = Math.max(0, Math.floor(corner.x0 * W));
  const x1 = Math.min(W, Math.ceil(corner.x1 * W));
  const y0 = Math.max(0, Math.floor(corner.y0 * H));
  const y1 = Math.min(H, Math.ceil(corner.y1 * H));
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * W + x) * 3;
      sum += 0.2126 * frame[i]! + 0.7152 * frame[i + 1]! + 0.0722 * frame[i + 2]!;
      n++;
    }
  }
  return n ? sum / n : null;
}

/** Whether he needs his halo in a stage scene: the corner's luma (its set's picture, else its colour) under the scene's time-of-day tint is near-black. */
export function sceneHalo(params: RenderStageParams, lumas: ReadonlyMap<string, number | null>): boolean {
  const bg = params.set.background;
  const luma = (bg ? lumas.get(bg) : null) ?? colourLuma(params.set.colour);
  const tint = params.set.tint;
  const factor = tint ? 1 - tint.opacity + tint.opacity * (colourLuma(tint.colour) / 255) : 1;
  return needsHalo(luma * factor);
}

// ── The windows ──────────────────────────────────────────────────────────────

/** A scene of the spec as the planner reads it (on the video's timeline). */
export interface NarratorScene {
  id: string;
  shotKey?: string | null;
  startMs: number;
  endMs: number;
  template: string;
  params: unknown;
  /** How the scene comes in (the spec's): a dip or a fade is no straight cut (joinRoomCut). */
  transitionIn?: string | undefined;
}

export interface NarratorPlanInput {
  /** The spec's scenes, in order (they tile the video). */
  scenes: readonly NarratorScene[];
  durationMs: number;
  shots: readonly Pick<ShotInput, 'key' | 'spec' | 'infoClass' | 'beatFunctions' | 'beatTitle' | 'beatKey' | 'emotion' | 'opener'>[];
  narrator: Pick<ChannelNarrator, 'targetCoverage' | 'maxAwayMs'>;
  /** Stage scenes whose corner cannot be cleared ('zone'). */
  blocked?: ReadonlySet<string>;
  /** Scenes the look judge found him in the way in ('look'). */
  look?: ReadonlySet<string>;
  /** Whether he needs his halo in a scene (absent: never). */
  halo?: (sceneId: string) => boolean;
  /** The delivery emotion of each spine block (his rest face). */
  emotions?: readonly DeliveryEmotion[];
  /** Living (SW-031): the narration's sentences on the video's timeline; at rest his face follows each one's emotion. Absent: the track as it always was. */
  sentences?: readonly SpecSentence[];
  /** Stage scenes left empty (empty.ts, KI-799): a place with nobody and nothing of the story in it is his to present, so he takes no optional step-aside in one. */
  empty?: ReadonlySet<string>;
  /**
   * Stage scenes someone still here at the cut vanishes at with him on screen, for want of a way off clear of his corner,
   * and goes by it were he away (KI-822), or someone who went off in the shot before pops up again in as it opens, for
   * want of a way back on clear of it, and walks back on by it were he away (KI-823) (CornerAside): he steps aside for
   * each (as for a corner that cannot be cleared, 'zone') where that leaves him away for no lone shot of its place (held
   * to the nearer change of place as a required step-aside is) and for no run longer than maxAwayMs; else he stays and
   * they vanish at the cut, or pop up again. Never in a shot left empty (it would show nobody once they have gone).
   */
  leave?: ReadonlySet<string>;
}

/** A window of the spec, and the scenes it holds. */
export type PlannedWindow = RenderNarratorWindow & { scenes: string[] };

export interface NarratorPlan {
  /** Per scene, in order: null on screen, else why he is away. */
  states: (NarratorAwayReason | null)[];
  windows: PlannedWindow[];
  /** The report's timeline in runs (AnimationPresenterReport.windows). */
  runs: AnimationPresenterReport['windows'];
  /** Time away by reason (all six, ms). */
  away: Record<NarratorAwayReason, number>;
  track: PresenterBeat[];
  /** The reaction each on-screen scene got (its beat's start), in order. */
  reactions: { sceneId: string; key: NarratorReactionKey; fromMs: number }[];
  restFace: PresenterExpression;
  /** The climax's scene (the first shot of the story's last TURN or REVEAL beat), if any. */
  climax: string | null;
  /** The optional step-asides taken, in the order taken. */
  taken: { sceneId: string; reason: NarratorAwayReason }[];
  /** Scenes he stays aside in to the change of place, for a required step-aside of one shot within it (KI-757): that shot and its reason. */
  held: { sceneId: string; for: string; reason: NarratorAwayReason }[];
  /** Required step-asides of one shot within a run of their place that could not be held to a change of place within maxAwayMs (KI-757). */
  blinks: string[];
}

const REQUIRED = new Set<NarratorAwayReason>(['template', 'zone', 'look']);

/** His rest face for a story: the thinking face when more than NARRATOR_REST_FACE.somberShare of its spine blocks are SOMBER. */
export function restFaceOf(emotions: readonly DeliveryEmotion[]): PresenterExpression {
  const somber = emotions.filter((e) => e === 'SOMBER').length;
  return emotions.length && somber / emotions.length > NARRATOR_REST_FACE.somberShare ? NARRATOR_REST_FACE.somber : NARRATOR_REST_FACE.usual;
}

type Shot = NarratorPlanInput['shots'][number];
const beatOf = (s: Shot) => s.beatKey ?? `${s.beatTitle ?? ''}|${s.beatFunctions.join(',')}`;
const isTurn = (s: Shot) => s.beatFunctions.includes('TURN') || s.beatFunctions.includes('REVEAL');

/** The climax: the first shot of the story's last TURN or REVEAL beat (null: none). */
export function climaxShot(shots: readonly Shot[]): string | null {
  let last: string | null = null;
  shots.forEach((s, i) => {
    if (isTurn(s) && (i === 0 || beatOf(shots[i - 1]!) !== beatOf(s))) last = s.key;
  });
  return last;
}

interface Run {
  from: number;
  to: number;
  on: boolean;
}

/** The place a scene shows: a stage scene's set picture, and its floor where it names one (KI-781; null: not a stage scene, or no set picture). */
function placeOf(s: NarratorScene): string | null {
  if (s.template !== 'stage') return null;
  return placeOfSet((s.params as { set?: { background?: unknown; floor?: unknown } } | null | undefined)?.set);
}

/** Maximal runs of scenes all on screen or all away. */
function runsOf(states: readonly (NarratorAwayReason | null)[]): Run[] {
  const out: Run[] = [];
  states.forEach((s, i) => {
    const last = out[out.length - 1];
    if (last && last.on === (s === null)) last.to = i + 1;
    else out.push({ from: i, to: i + 1, on: s === null });
  });
  return out;
}

/**
 * Plans his windows over a story render (see the file's comment): who steps aside where, the windows at the cuts
 * with their halo and edges, the track of reactions, the runs and the time away by reason.
 */
export function planNarrator(a: NarratorPlanInput): NarratorPlan {
  const n = a.scenes.length;
  // The cut points: the video's start, each cut, its end.
  const at = a.scenes.map((s, i) => (i === 0 ? 0 : narratorCutMs(a.scenes[i - 1]!, s)));
  at.push(a.durationMs);
  const len = (i: number) => Math.max(0, at[i + 1]! - at[i]!);
  const spanMs = (from: number, to: number) => at[to]! - at[from]!;
  const shotOf = new Map(a.shots.map((s) => [s.key, s]));
  const shot = (i: number) => (a.scenes[i]!.shotKey ? shotOf.get(a.scenes[i]!.shotKey!) : undefined);

  // The look judge's step-aside is not taken in a shot left empty (KI-889): his to present (KI-799), it would show nobody.
  const required: (NarratorAwayReason | null)[] = a.scenes.map((s) =>
    s.template !== 'stage' ? 'template' : a.blocked?.has(s.id) ? 'zone' : a.look?.has(s.id) && !a.empty?.has(s.id) ? 'look' : null,
  );
  const climaxKey = climaxShot(a.shots);
  const climaxAt = climaxKey ? a.scenes.findIndex((s) => s.shotKey === climaxKey) : -1;

  // The optional step-asides in rank order: the climax, extreme wides then establishing wides, inserts.
  const candidates: { i: number; reason: NarratorAwayReason }[] = [];
  const add = (i: number, reason: NarratorAwayReason) => {
    // Never in a shot left empty (KI-799): full frame, it would show nobody at all.
    if (i >= 0 && required[i] === null && !a.empty?.has(a.scenes[i]!.id) && !candidates.some((c) => c.i === i)) candidates.push({ i, reason });
  };
  add(climaxAt, 'climax');
  a.scenes.forEach((_, i) => shot(i)?.spec.shotType === 'EXTREME_WIDE' && add(i, 'wide'));
  a.scenes.forEach((_, i) => shot(i)?.spec.shotType === 'WIDE' && shot(i)?.opener && add(i, 'wide'));
  a.scenes.forEach((_, i) => shot(i)?.spec.shotType === 'INSERT' && add(i, 'insert'));

  /** The states with the minimum lengths applied: a short run away of optional step-asides only is given up; a short window is merged into the runs away around it. */
  const normalize = (base: readonly (NarratorAwayReason | null)[]): (NarratorAwayReason | null)[] => {
    const s = [...base];
    for (const r of runsOf(s)) {
      if (r.on || spanMs(r.from, r.to) >= NARRATOR_TIMING.minAwayMs) continue;
      if (s.slice(r.from, r.to).every((x) => x !== null && !REQUIRED.has(x))) for (let i = r.from; i < r.to; i++) s[i] = null;
    }
    const runs = runsOf(s);
    runs.forEach((r, k) => {
      if (!r.on || spanMs(r.from, r.to) >= NARRATOR_TIMING.minWindowMs) return;
      const reason = (k > 0 ? s[r.from - 1] : null) ?? (k + 1 < runs.length ? s[r.to] : null);
      if (reason) for (let i = r.from; i < r.to; i++) s[i] = reason;
    });
    return s;
  };
  const coverage = (s: readonly (NarratorAwayReason | null)[]) => s.reduce((m, x, i) => m + (x === null ? len(i) : 0), 0) / a.durationMs;
  const longestOptional = (s: readonly (NarratorAwayReason | null)[]) =>
    runsOf(s)
      .filter((r) => !r.on && s.slice(r.from, r.to).some((x) => x !== null && !REQUIRED.has(x)))
      .reduce((m, r) => Math.max(m, spanMs(r.from, r.to)), 0);
  // A step-aside of one shot between two shots of its place he is on screen in reads as him blinking out (KI-757).
  const place = a.scenes.map(placeOf);
  const blinkAt = (s: readonly (NarratorAwayReason | null)[], i: number) =>
    i > 0 && i < n - 1 && s[i] !== null && s[i - 1] === null && s[i + 1] === null && place[i] !== null && place[i - 1] === place[i] && place[i + 1] === place[i];
  /** The run of states s holds i in. */
  const runAt = (s: readonly (NarratorAwayReason | null)[], i: number) => runsOf(s).find((r) => r.from <= i && i < r.to)!;
  // A required one is held to the nearer change of place: of the shots before it in its place and those after it, the
  // side that adds the least time away, if the run away it makes stays within maxAwayMs, and for the look judge's, takes
  // him from no shot left empty (his to present, KI-799: it would show nobody, KI-889); else it stays one shot.
  const held: { i: number; for: number; reason: NarratorAwayReason }[] = [];
  const blinks: number[] = [];
  const holdOf = (base: readonly (NarratorAwayReason | null)[], i: number) => {
    const reason = base[i]!;
    let lo = i;
    while (lo > 0 && place[lo - 1] === place[i]) lo--;
    let hi = i + 1;
    while (hi < n && place[hi] === place[i]) hi++;
    const ways = [
      [lo, i],
      [i + 1, hi],
    ]
      .map(([from, to]) => {
        const s = [...base];
        const added: number[] = [];
        for (let k = from!; k < to!; k++) if (s[k] === null) (s[k] = reason), added.push(k);
        const r = runAt(s, i);
        return { s, added, addedMs: added.reduce((m, k) => m + len(k), 0), longest: spanMs(r.from, r.to) };
      })
      .filter((w) => w.longest <= a.narrator.maxAwayMs && !(reason === 'look' && w.added.some((k) => a.empty?.has(a.scenes[k]!.id))))
      .sort((x, y) => x.addedMs - y.addedMs);
    return ways[0] ?? null;
  };
  const withHolds = normalize(required);
  for (let i = 1; i < n - 1; i++) {
    if (!blinkAt(withHolds, i)) continue;
    const way = holdOf(withHolds, i);
    if (!way) {
      blinks.push(i);
      continue;
    }
    for (const k of way.added) held.push({ i: k, for: i, reason: withHolds[i]! });
    withHolds.splice(0, n, ...way.s);
  }
  // He steps aside where someone still here at a cut can go only by his corner (KI-822), or someone back as it opens can
  // walk on only by it (KI-823) (`leave`), as for a corner that cannot be cleared, where that leaves him away for no lone
  // shot of its place (held to the nearer change of place as above) and for no run longer than maxAwayMs; else he stays,
  // and they vanish at the cut, or pop up again.
  a.scenes.forEach((x, i) => {
    if (!a.leave?.has(x.id) || withHolds[i] !== null || a.empty?.has(x.id)) return;
    const s = [...withHolds];
    s[i] = 'zone';
    let out = normalize(s);
    let added: number[] = [];
    if (blinkAt(out, i)) {
      const way = holdOf(out, i);
      if (!way) return;
      out = way.s;
      added = way.added;
    }
    const r = runAt(out, i);
    if (spanMs(r.from, r.to) > a.narrator.maxAwayMs) return;
    for (const k of added) held.push({ i: k, for: i, reason: 'zone' });
    withHolds.splice(0, n, ...out);
  });
  const withTaken = (taken: readonly { i: number; reason: NarratorAwayReason }[]) => {
    const s = [...withHolds];
    for (const c of taken) s[c.i] = c.reason;
    const out = normalize(s);
    // An optional one is not taken.
    for (let i = 1; i < n - 1; i++) if (blinkAt(out, i) && !REQUIRED.has(out[i]!)) out[i] = null;
    return out;
  };

  // Steering: optional step-asides in rank order while he is on screen more than the target plus the slack, never a
  // run away longer than maxAwayMs for them; given up in reverse while he is under the target.
  const target = a.narrator.targetCoverage;
  let taken: { i: number; reason: NarratorAwayReason }[] = [];
  let states = withTaken(taken);
  for (const c of candidates) {
    if (coverage(states) <= target + NARRATOR_TIMING.coverageSlack) break;
    const trial = withTaken([...taken, c]);
    if (trial[c.i] === null || longestOptional(trial) > a.narrator.maxAwayMs) continue;
    taken = [...taken, c];
    states = trial;
  }
  while (coverage(states) < target && taken.length) {
    taken = taken.slice(0, -1);
    states = withTaken(taken);
  }

  // The windows: each run on screen from cut to cut, split where the halo changes.
  const halo = (i: number) => a.halo?.(a.scenes[i]!.id) ?? false;
  const runs = runsOf(states);
  let windows: PlannedWindow[] = [];
  for (const r of runs.filter((x) => x.on)) {
    const parts: { from: number; to: number; halo: boolean }[] = [];
    for (let i = r.from; i < r.to; i++) {
      const last = parts[parts.length - 1];
      if (last && last.halo === halo(i)) last.to = i + 1;
      else parts.push({ from: i, to: i + 1, halo: halo(i) });
    }
    parts.forEach((p, k) =>
      windows.push({
        fromMs: at[p.from]!,
        toMs: at[p.to]!,
        halo: p.halo,
        enter: at[p.from] === 0 || k > 0 ? 'cut' : 'slide',
        exit: at[p.to] === a.durationMs || k < parts.length - 1 ? 'cut' : 'slide',
        scenes: a.scenes.slice(p.from, p.to).map((s) => s.id),
      }),
    );
  }
  windows = windows.filter((w) => w.toMs > w.fromMs);
  if (windows.length > NARRATOR_LIMITS.maxWindows) {
    // Far more cuts than any story has: one window a run, haloed where any of its scenes needs it.
    windows = runs
      .filter((x) => x.on)
      .map((r) => ({ fromMs: at[r.from]!, toMs: at[r.to]!, halo: a.scenes.slice(r.from, r.to).some((_, k) => halo(r.from + k)), enter: at[r.from] === 0 ? 'cut' : 'slide', exit: at[r.to] === a.durationMs ? 'cut' : 'slide', scenes: a.scenes.slice(r.from, r.to).map((s) => s.id) }) as PlannedWindow)
      .slice(0, NARRATOR_LIMITS.maxWindows);
  }

  // The report's runs: the windows, and the runs away split by reason.
  const reportRuns: AnimationPresenterReport['windows'] = [];
  const away = Object.fromEntries(NARRATOR_AWAY_REASONS.map((r) => [r, 0])) as Record<NarratorAwayReason, number>;
  for (const r of runs) {
    if (r.on) {
      for (const w of windows) if (w.fromMs >= at[r.from]! && w.toMs <= at[r.to]!) reportRuns.push({ fromMs: w.fromMs, toMs: w.toMs });
      continue;
    }
    for (let i = r.from; i < r.to; i++) {
      const reason = states[i]!;
      away[reason] += len(i);
      const last = reportRuns[reportRuns.length - 1];
      if (last && last.reason === reason && last.toMs === at[i]) last.toMs = at[i + 1]!;
      else reportRuns.push({ fromMs: at[i]!, toMs: at[i + 1]!, reason });
    }
  }

  // The track.
  const restFace = restFaceOf(a.emotions ?? []);
  const track = reactionTrack({ scenes: a.scenes, at, states, shot, climaxAt, restFace, durationMs: a.durationMs });
  const sceneAt = (ms: number) => {
    const i = at.findLastIndex((t, j) => j < n && t <= ms);
    return i >= 0 ? shot(i) : undefined;
  };
  const beats = a.sentences ? withSentenceFaces(track.beats, a.sentences.map((x) => ({ ...x, emotion: sceneAt(x.startMs)?.emotion ?? null })), restFace) : track.beats;
  return {
    states,
    windows,
    runs: reportRuns.filter((r) => r.toMs > r.fromMs),
    away,
    track: beats,
    reactions: track.reactions,
    restFace,
    climax: climaxAt >= 0 ? a.scenes[climaxAt]!.id : null,
    taken: taken.map((c) => ({ sceneId: a.scenes[c.i]!.id, reason: c.reason })),
    held: held.map((h) => ({ sceneId: a.scenes[h.i]!.id, for: a.scenes[h.for]!.id, reason: h.reason })),
    blinks: blinks.map((i) => a.scenes[i]!.id),
  };
}

// ── The reactions ────────────────────────────────────────────────────────────

/** Which row of the reactions table holds for an on-screen scene (the first that does). */
function reactionOf(s: Shot | undefined, ctx: { climaxReturn: boolean; firstOfBeat: boolean; windowStart: boolean }): NarratorReactionKey {
  const fn = (f: BeatFunction) => !!s?.beatFunctions.includes(f);
  const e = s?.emotion ?? null;
  if (ctx.climaxReturn) return 'climaxReturn';
  if (s && ctx.firstOfBeat && isTurn(s)) return 'turn';
  if (s && (s.infoClass === 'UNCERTAIN' || s.spec.uncertaintyDevice === 'COMPETING_VERSIONS')) return 'uncertain';
  if (s?.spec.uncertaintyDevice === 'LABELLED_LEGEND') return 'legend';
  if (fn('INVESTIGATION')) return 'investigation';
  if (e === 'EXCITED' || fn('ESCALATION')) return 'excited';
  if (e === 'TENSE' || fn('STAKES') || fn('CONFLICT')) return 'tense';
  if (e === 'SOMBER' || e === 'REFLECTIVE') return 'somber';
  if (ctx.windowStart) return 'handover';
  return 'rest';
}

function reactionTrack(a: {
  scenes: readonly NarratorScene[];
  at: readonly number[];
  states: readonly (NarratorAwayReason | null)[];
  shot: (i: number) => Shot | undefined;
  climaxAt: number;
  restFace: PresenterExpression;
  durationMs: number;
}): { beats: PresenterBeat[]; reactions: NarratorPlan['reactions'] } {
  const face = (e: (typeof NARRATOR_REACTIONS)[NarratorReactionKey]['expression']): PresenterExpression => (e === 'rest' ? a.restFace : e);
  const rest = { expression: a.restFace, pose: 'front' as const };
  const same = (x: { expression: string; pose: string }, y: { expression: string; pose: string }) => x.expression === y.expression && x.pose === y.pose;
  // The climax's return: the first scene on screen after the run away that holds the climax.
  let climaxReturn = -1;
  if (a.climaxAt >= 0 && a.states[a.climaxAt] !== null) {
    let j = a.climaxAt;
    while (j < a.states.length && a.states[j] !== null) j++;
    climaxReturn = j < a.states.length ? j : -1;
  }
  const beats: PresenterBeat[] = [{ fromMs: 0, ...rest }];
  const reactions: NarratorPlan['reactions'] = [];
  const push = (fromMs: number, b: { expression: PresenterExpression; pose: PresenterBeat['pose'] }) => {
    const ms = Math.round(fromMs);
    const last = beats[beats.length - 1]!;
    if (ms <= last.fromMs) beats[beats.length - 1] = { ...b, fromMs: last.fromMs };
    else beats.push({ fromMs: ms, ...b });
  };
  let cur: { expression: PresenterExpression; pose: PresenterBeat['pose'] } = rest;
  let holdUntil: number | null = null;
  let lastReaction = -Infinity;
  for (let i = 0; i < a.scenes.length; i++) {
    if (a.states[i] !== null) continue;
    const t = a.at[i]!;
    const end = a.at[i + 1]!;
    if (holdUntil !== null && holdUntil <= t) {
      push(holdUntil, rest);
      cur = rest;
      holdUntil = null;
    }
    const s = a.shot(i);
    const prev = i > 0 ? a.shot(i - 1) : undefined;
    const firstOfBeat = !!s && (!prev || beatOf(prev) !== beatOf(s));
    let key = reactionOf(s, { climaxReturn: i === climaxReturn, firstOfBeat, windowStart: i === 0 || a.states[i - 1] !== null });
    if (key !== 'rest') {
      const r = NARRATOR_REACTIONS[key];
      const b = { expression: face(r.expression), pose: r.pose };
      const until = r.holdMs === 'shot' ? end : t + r.holdMs;
      if (same(b, cur)) {
        // The same face and pose already showing: it carries on (no new reaction).
        holdUntil = same(b, rest) ? null : Math.max(holdUntil ?? 0, until);
        continue;
      }
      if (key === 'climaxReturn' || t - lastReaction >= NARRATOR_TIMING.reactionGapMs) {
        push(t, b);
        reactions.push({ sceneId: a.scenes[i]!.id, key, fromMs: Math.round(t) });
        cur = b;
        lastReaction = t;
        holdUntil = until;
        continue;
      }
      key = 'rest';
    }
    // At rest: a reaction still holding returns to rest when its time is up.
    if (holdUntil !== null && holdUntil > t) continue;
    if (!same(cur, rest)) {
      push(t, rest);
      cur = rest;
    }
    holdUntil = null;
  }
  if (holdUntil !== null && holdUntil < a.durationMs && !same(cur, rest)) push(holdUntil, rest);
  // Repeats dropped (a beat the same as the one before), at most maxBeats.
  const out = beats.filter((b, i) => i === 0 || !same(b, beats[i - 1]!));
  return { beats: out.slice(0, NARRATOR_LIMITS.maxBeats), reactions };
}

// ── Living: a face for each sentence (SW-031) ────────────────────────────────

/** His face for a line of each emotion while he is at rest ('rest': the story's rest face). Every one talks (PRESENTER_SPEAKING_EXPRESSIONS). */
export const SENTENCE_FACES = {
  NEUTRAL: 'rest',
  CURIOUS: 'investigating',
  TENSE: 'skeptical',
  SOMBER: 'thinking',
  EXCITED: 'excited',
  REFLECTIVE: 'thinking',
} as const satisfies Record<DeliveryEmotion, PresenterExpression | 'rest'>;

/** A sentence's face: its emotion's; a neutral line's question is skeptical and its exclamation excited (never a grin in a somber story). */
export function sentenceFace(emotion: DeliveryEmotion | null, mark: SpecSentence['mark'], restFace: PresenterExpression): PresenterExpression {
  const own = SENTENCE_FACES[emotion ?? 'NEUTRAL'];
  if (own !== 'rest') return own;
  if (mark === '?') return 'skeptical';
  if (mark === '!' && restFace !== NARRATOR_REST_FACE.somber) return 'excited';
  return restFace;
}

/**
 * The track with his face changing at each sentence boundary while he is at rest (the rest face, standing front):
 * from the middle of the pause between two sentences, the next one's face (sentenceFace). A reaction is never
 * changed or cut short; before the first sentence he keeps the rest face. Repeats dropped, at most maxBeats.
 */
export function withSentenceFaces(track: readonly PresenterBeat[], sentences: readonly (SpecSentence & { emotion: DeliveryEmotion | null })[], restFace: PresenterExpression): PresenterBeat[] {
  const changes = sentences.map((x, i) => ({ fromMs: i === 0 ? x.startMs : Math.round((sentences[i - 1]!.endMs + x.startMs) / 2), face: sentenceFace(x.emotion, x.mark, restFace) }));
  const faceAt = (ms: number) => changes.findLast((c) => c.fromMs <= ms)?.face ?? restFace;
  const out: PresenterBeat[] = [];
  const push = (b: PresenterBeat) => {
    const last = out[out.length - 1];
    if (last && last.expression === b.expression && last.pose === b.pose) return;
    if (last && b.fromMs <= last.fromMs) out[out.length - 1] = { ...b, fromMs: last.fromMs };
    else out.push(b);
  };
  track.forEach((b, i) => {
    const atRest = b.expression === restFace && b.pose === 'front';
    if (!atRest) return push(b);
    const to = track[i + 1]?.fromMs ?? Infinity;
    push({ ...b, expression: faceAt(b.fromMs) });
    for (const c of changes) if (c.fromMs > b.fromMs && c.fromMs < to) push({ fromMs: c.fromMs, expression: c.face, pose: 'front' });
  });
  return out.slice(0, NARRATOR_LIMITS.maxBeats);
}

// ── His modes inside a story (SW-042) ────────────────────────────────────────

/** A line of the narration on the video's clock, with its words as the captions show them. */
export interface ModeSentence extends SpecSentence {
  words: readonly { text: string; startMs: number; endMs: number }[];
}

/** The sentences with their words (timelineCaptionWords' words that start inside each). */
export const modeSentences = (sentences: readonly SpecSentence[], words: readonly { text: string; startMs: number; endMs: number }[]): ModeSentence[] =>
  sentences.map((x) => ({ ...x, words: words.filter((w) => w.startMs >= x.startMs && w.startMs < x.endMs) }));

/** A hedged line (a peek, or a shrug in his corner): the story's own words of caution. */
export const HEDGE_WORDS = /\b(allegedly|reportedly|supposedly|apparently|the story goes|legend has it|legend says|some say|it is said|they say|rumou?red|perhaps|maybe|may have|might have|according to|probably)\b/i;

/** A line that hands over or turns to what follows (a slide-in): its first words. */
export const HANDOVER_WORDS = /^\W*(meanwhile|so|then|after that|afterwards|later|soon|in the end|and so|as a result|by then|back in|elsewhere)\b/i;

/** What a sentence asks of him (SW-042's table), from its shot's beat functions and emotion, its words and its mark. */
export interface SentenceCues {
  /** The story's set-up: a COLD_OPEN or ORIENTATION beat's first line, or the story's first. */
  setup: boolean;
  /** A "?" line. */
  question: boolean;
  /** A reveal: a TURN or REVEAL beat's first line, or an excited exclamation. */
  surprise: boolean;
  /** An uncertain or hedged line. */
  hedge: boolean;
  /** A handover or a consequence: a CONSEQUENCE or TRANSITION beat's first line, or a "meanwhile" turn. */
  handover: boolean;
  tense: boolean;
  excited: boolean;
  /** A payoff: the story's last line, or the answer to a question in the same shot. */
  payoff: boolean;
  /** The last line of its beat (a settle bob). */
  beatEnd: boolean;
  /** The time of its first stressed word (STRONG before LIGHT); null: none. */
  stressMs: number | null;
  /** Its first line in a shot. */
  shotStart: boolean;
}

const bare = (t: string) => t.toLowerCase().replace(/[^a-z0-9']/g, '');

/** Each sentence's cues (see SentenceCues). */
export function sentenceCues(sentences: readonly ModeSentence[], shotAt: (ms: number) => Shot | undefined): SentenceCues[] {
  const shots = sentences.map((x) => shotAt(x.startMs + 1));
  return sentences.map((x, i) => {
    const s = shots[i];
    const fn = (f: BeatFunction) => !!s?.beatFunctions.includes(f);
    const prev = shots[i - 1];
    const next = shots[i + 1];
    const firstOfBeat = i === 0 || !s || !prev || beatOf(prev) !== beatOf(s);
    const text = x.words.map((w) => w.text).join(' ');
    const e = s?.emotion ?? null;
    const stressed = (level: 'STRONG' | 'LIGHT') => {
      for (const m of (s as Partial<ShotInput> | undefined)?.emphasis ?? []) {
        if (m.level !== level) continue;
        const head = bare(m.text.split(/\s+/)[0] ?? '');
        const w = head ? x.words.find((y) => bare(y.text) === head) : undefined;
        if (w) return w.startMs;
      }
      return null;
    };
    return {
      setup: i === 0 || (firstOfBeat && (fn('COLD_OPEN') || fn('ORIENTATION'))),
      question: x.mark === '?',
      surprise: (firstOfBeat && !!s && isTurn(s)) || (x.mark === '!' && e === 'EXCITED'),
      hedge: HEDGE_WORDS.test(text) || s?.infoClass === 'UNCERTAIN',
      handover: HANDOVER_WORDS.test(text) || (firstOfBeat && (fn('CONSEQUENCE') || fn('TRANSITION'))),
      tense: e === 'TENSE' || fn('STAKES') || fn('CONFLICT'),
      excited: e === 'EXCITED' || fn('ESCALATION'),
      payoff: i === sentences.length - 1 || (i > 0 && sentences[i - 1]!.mark === '?' && prev === s),
      beatEnd: i === sentences.length - 1 || !s || !next || beatOf(next) !== beatOf(s),
      stressMs: stressed('STRONG') ?? stressed('LIGHT'),
      shotStart: i === 0 || prev !== s,
    };
  });
}

/** How far right of the frame's left edge a presenter beat needs the shot clear (SW-042: the shot is staged right of it). */
export const PRESENTER_ROOM: NarratorBox = { x0: 0, x1: 0.36, y0: 0.1, y1: 1 };

/** The camera ease a presenter beat may fall back on (the room the camera variant had: no larger), and how long it takes. */
export const PRESENTER_CAMERA = { maxZoom: 1.16, easeMs: 500 } as const;

/** How a stage scene makes room for a presenter beat (ms on the scene's clock): its params, staged right of PRESENTER_ROOM for the whole scene, else with the camera eased for the beat; null: no room. */
export interface PresenterRoom {
  how: 'staging' | 'camera';
  params: RenderStageParams;
  notes: string[];
}

/**
 * Room for a presenter beat in a stage scene (SW-042): staging first (clearNarratorZone with PRESENTER_ROOM: the
 * people, props and pops right of it for the whole shot); where they do not fit, the fallback, the camera eased a
 * little toward the set's left over the beat (at most PRESENTER_CAMERA.maxZoom, which lets it look that far left, and
 * never wider than the shot already is) so no face, pop or label is in the room while he stands there, his corner
 * still clear while it eases. Neither leaves a thing of the set (`things`, edges.ts setThings) or a prop at rest barely
 * in the frame that was not (KI-750): the scenes' edges were kept before his beats are planned. Nor does the camera cut
 * off anyone the shot holds (KI-801): it looks down, or up, as far as whoever is on stage needs where its zoom allows,
 * and a zoom at which someone held from head to feet would no longer be is not taken. Null: neither.
 */
export function presenterRoom(input: RenderStageParams, sceneMs: number, fromMs: number, toMs: number, corner: NarratorBox, opts: { fps: number; aspect?: SpriteAspect; surfaces?: SetSurfaces | null; large?: ReadonlySet<string>; room?: ModeRoom; band?: NarratorBox | null; things?: readonly EdgeThing[]; motion?: StageMotion }): PresenterRoom | null {
  const fps = opts.fps;
  const zone = PRESENTER_ROOM;
  const aspect = opts.aspect ?? noShape;
  const slivers = (p: RenderStageParams) => (opts.things?.length ? newSlivers(input, p, sceneMs, opts.things, opts.aspect) : []);
  let why = 'no staging fits right of him';
  // Whoever walks on or off past his room while he stands in it (KI-814): staging moves only where people stand, so it
  // says so, and the scenes are built again with the room kept clear (narrate: a room staged with notes), where they
  // come on or go off where they stand instead (waysClear).
  const walksPast = (p: RenderStageParams): string[] => {
    if (!opts.motion) return [];
    const [f0, f1] = [msToFrame(fromMs, fps), msToFrame(toMs, fps)];
    const walks = (x: StageActor) => (x.enter.from !== 'none' && x.enter.from !== 'here') || (!!x.exit && x.exit.to !== 'none');
    const past = p.actors.filter((x) => walks(x) && cornerFrames({ ...p, actors: [x], props: [], pops: [] }, sceneMs, zone, fps, 'clear', opts.aspect, opts.motion).some((f) => f >= f0 && f < f1));
    return past.length ? [`${past.length} person(s) walk on or off past the narrator's room for his presenter beat while he stands in it: staging moves only where people stand (KI-814)`] : [];
  };
  if ((opts.room ?? 'staging') === 'staging') {
    const staged = clearNarratorZone(input, sceneMs, zone, opts);
    const moved = staged.cleared && staged.changed;
    // Never by standing someone in a solid thing at their feet (KI-709), nor in front of the middle of a vehicle painted
    // in the set or of a large object (KI-696, KI-750: moving people right of him undoes the spacing that kept them off
    // it): spaced right of him clear of them where there is room, else the camera, else no room here.
    const into = moved ? movedIntoSolids(input, staged.params, opts.surfaces, aspect) : [];
    const front = moved && !into.length ? movedInFront(input, staged.params, aspect, opts.large, opts.surfaces?.keepClear) : [];
    if (staged.cleared && !into.length && !front.length) {
      const edged = moved ? slivers(staged.params) : [];
      if (!edged.length) return { how: 'staging', params: staged.params, notes: [...(staged.changed ? staged.notes.map(ofBeat) : []), ...walksPast(staged.params)] };
      why = `staging right of him would leave ${sliverWords(edged)} barely in the frame (KI-750)`;
    } else if (into.length || front.length) {
      const kept = into.length
        ? `kept clear of ${into.map((k) => k.label).join(', ')}: moved right of him as usual, someone would have stood in it (KI-709)`
        : 'kept off the middle of a vehicle painted in the set or of a large object: moved right of him as usual, someone would have stood in front of it (KI-750)';
      const clear = stagedClearOf(input, sceneMs, zone, kept, opts);
      const edged = clear ? slivers(clear.params) : [];
      if (clear && !edged.length) return { ...clear, notes: [...clear.notes, ...walksPast(clear.params)] };
      why = edged.length
        ? `staging right of him with its people spaced clear of the set's solid things and painted vehicles would leave ${sliverWords(edged)} barely in the frame (KI-750)`
        : into.length
          ? `staging right of him would stand someone in ${into.map((k) => k.label).join(', ')}, with no room for them all clear of it (KI-709)`
          : 'staging right of him would stand someone in front of the middle of a vehicle painted in the set or of a large object, with no room for them all clear of it (KI-750)';
    }
  }
  const ease = PRESENTER_CAMERA.easeMs;
  // No move faster than a snap beside a cut (KI-800, as a shot's opening has it: KI-761): a beat that starts within a
  // snap of the shot's start opens the shot on its framing, and one that ends within a snap of its end holds the framing
  // to the end (render 4's newsroom eased in over the shot's first 300 ms and out over its last two frames: a jump each
  // time). The cut beside it is then joined (joinRoomCut).
  const easesIn = fromMs >= STAGE_MOTION.snapMs;
  const ownOut = sceneMs - toMs >= STAGE_MOTION.snapMs;
  const a = easesIn ? Math.max(0, fromMs - ease) : 0;
  const keys = input.camera.keys;
  const hold = (ms: number): StageCameraKey => ({ atMs: Math.round(ms), ...cameraAt(keys, ms), ease: 'smooth' });
  const inFrames = (p: RenderStageParams, box: NarratorBox, from: number, to: number) => cornerFrames(p, sceneMs, box, fps, 'overlap', opts.aspect, opts.motion).some((f) => f >= msToFrame(from, fps) && f < msToFrame(to, fps));
  const flying = stagesFlight(input);
  const foot = input.set.foot ?? 0;
  // Never wider than the shot is at the beat: a shot drawn at its set's own scale is already close in (KI-694), and
  // easing it out would show its people a fraction of their size while he speaks.
  const own = cameraAt(keys, fromMs).zoom;
  const breathing = breaths(keys).length;
  /**
   * The camera eased for his beat, eased back after it (`easesOut`) or held to the shot's end; `strict`: no move in and
   * straight back out (or out and back in) the shot did not have (KI-853).
   */
  const easedFor = (easesOut: boolean, strict: boolean): PresenterRoom | null => {
    const b = easesOut ? Math.min(sceneMs, toMs + ease) : sceneMs;
    // Whoever is on stage at a frame the camera is eased on, and what holds them all from head to feet (KI-801).
    const easedAt = Array.from({ length: Math.max(1, msToFrame(sceneMs, fps)) }, (_, f) => (f * 1000) / fps).filter((ms) => ms >= a && ms <= b);
    const boxes = easedAt.flatMap((ms) => boxToHoldAt(input, ms, opts.aspect) ?? []);
    const tall = boxes.length ? { top: Math.min(...boxes.map((x) => x.top)), bottom: Math.max(...boxes.map((x) => x.bottom)) } : null;
    /**
     * Whether a camera cuts off, at a frame it is eased on, anyone further than the shot's own does there: each person
     * by themself (one the shot's own camera has already left, walking off just after a cut, KI-792, excuses no one
     * else), by how far short of holding them it falls (heldWorseAt, KI-820: one the shot's own camera holds a hair short
     * of its margin is no licence to leave them out).
     */
    const cutsOff = (p: RenderStageParams) => easedAt.some((ms) => heldWorseAt(input, p, ms, opts.aspect));
    // Nor may it cut off anything the shot stages in the air (KI-802): the whole place is that shot's picture.
    const cutsFlight = (p: RenderStageParams) => flying && easedAt.some((ms) => flightsWholeAt(input, ms, opts.aspect) && !flightsWholeAt(p, ms, opts.aspect));
    for (let zoom = Math.max(1.02, Math.ceil(round3(own) * 50) / 50); zoom <= PRESENTER_CAMERA.maxZoom + 1e-9; zoom = round3(zoom + 0.02)) {
      const x = -Math.floor((0.5 - 0.5 / zoom) * 1000) / 1000;
      const cam = cameraAt(keys, fromMs);
      // At the shot's own height, looking down as far as the set's carried-down foot lets it (KI-783); where that would
      // cut someone off, looking down (or up) as far as whoever is on stage needs, where the zoom allows (KI-801: from
      // zoom 1.12 the shot's own height ends above the feet of people standing at the floor line).
      const ownY = clamp(cam.y, -(0.5 - 0.5 / zoom), 0.5 - 0.5 / zoom + foot);
      const heldY = tall ? slideToHold(ownY, tall.top, tall.bottom, 0.5 / zoom, Math.max(0, Math.floor((0.5 - 0.5 / zoom) * 1000) / 1000), foot) : ownY;
      for (const y of heldY === ownY ? [ownY] : [ownY, heldY]) {
        const eased: StageCameraKey = { atMs: easesIn ? Math.round(fromMs) : 0, zoom, x, y, ease: 'smooth' };
        const next: StageCameraKey[] = [
          ...(easesIn ? [...keys.filter((k) => k.atMs < a), hold(a)] : []),
          eased,
          { ...eased, atMs: Math.round(toMs) },
          ...(easesOut ? [hold(b), ...keys.filter((k) => k.atMs > b)] : []),
        ].filter((k, i, all) => i === 0 || k.atMs > all[i - 1]!.atMs);
        if (strict && breaths(next).length > breathing) continue;
        const parsed = RenderStageParams.safeParse({ ...input, camera: { keys: next } });
        if (!parsed.success || stageIssues(parsed.data, sceneMs).length) continue;
        if (inFrames(parsed.data, zone, fromMs, toMs)) continue;
        // His corner stays clear while the camera eases in and out.
        if (inFrames(parsed.data, corner, a, fromMs) || inFrames(parsed.data, corner, toMs, b)) continue;
        // No one the shot holds is cut off by it (KI-801): a closer look to the left ends short of the set's right edge,
        // and of its floor.
        if (cutsOff(parsed.data) || cutsFlight(parsed.data)) continue;
        // Nothing left barely in the frame that was not (KI-750): a closer look to the left can cut a thing at the right.
        if (slivers(parsed.data).length) continue;
        const looks = y === ownY ? '' : `, looking ${y > ownY ? 'down' : 'up'} so that no one on stage is cut off (KI-801)`;
        const held = [...(easesIn || fromMs <= 0 ? [] : ['the shot opens on it']), ...(ownOut || toMs >= sceneMs ? [] : ["it is held to the shot's end"])];
        const stays = ownOut && !easesOut ? `; it is held to the shot's end: easing back out within ${CAMERA_PACE.holdMs} ms of easing in reads as the picture breathing (KI-853)` : '';
        return { how: 'camera', params: parsed.data, notes: [`the camera eases to zoom ${zoom.toFixed(2)} for the narrator's presenter beat (${why})${looks}${held.length ? `; ${held.join(' and ')}: a move faster than a snap beside a cut reads as a jump (KI-800)` : ''}${stays}`] };
      }
    }
    return null;
  };
  // Eased back out after the beat where that is no breath, else held to the shot's end; only where neither holds,
  // eased as before (and the breath counted: BREATH, KI-825).
  const tries: [boolean, boolean][] = [[ownOut, true], ...(ownOut ? [[false, true] as [boolean, boolean]] : []), [ownOut, false]];
  for (const [out, strict] of tries) {
    const done = easedFor(out, strict);
    if (done) return done;
  }
  return null;
}

/**
 * A shot beside a cut as joinRoomCut takes it: its params and length, what the narrator needs clear in it (his corner
 * where he is on screen; null: nothing), and the spans of it (ms on its clock) his moments out of the corner are on.
 */
export interface RoomCutSide {
  params: RenderStageParams;
  sceneMs: number;
  corner: NarratorBox | null;
  under: readonly (readonly [number, number])[];
}

/** The scene builder's join of a cut (build.ts joinCut) with what each side keeps clear and the test of what holds under him; the rest of its options are the render's. */
export type RoomCutJoin = (a: { params: RenderStageParams; sceneMs: number }, b: { params: RenderStageParams; sceneMs: number }, o: Pick<JoinOpts, 'corner' | 'lastCorner' | 'holds'>) => ReturnType<typeof joinCut>;

/**
 * A straight cut within one place beside a shot given room for a presenter beat, joined where it changes the framing
 * only a little (KI-800). The scene builder leaves such a cut on one framing or on a plain change (KI-734, KI-760); the
 * camera eased for his beat (presenterRoom's fallback) then moved one side of it: render 4's newsroom cut from the whole
 * room to a picture 16% closer and back, twice in ten seconds. The cut is joined as the builder joins its own (the next
 * shot opens on the last one's framing, or the last one ends on the next one's, or both meet between), with one more
 * test: no shot's camera changes on a frame of his moments out of the corner (`under`: a beat's room and a pop-up's
 * place were measured with the camera as it is). Null: not such a cut, or no join holds (the continuity check names it).
 */
export function joinRoomCut(prev: RoomCutSide, next: RoomCutSide & { transitionIn?: string | undefined }, join: RoomCutJoin, fps: number): { prev?: { params: RenderStageParams; note: string }; next?: { params: RenderStageParams; note: string } } | null {
  const place = placeOfSet(next.params.set);
  if (!place || placeOfSet(prev.params.set) !== place || !prev.params.camera.keys.length || !next.params.camera.keys.length) return null;
  if (next.transitionIn === 'dip' || next.transitionIn === 'fade') return null;
  if (plainChange(cameraAt(prev.params.camera.keys, Math.max(0, prev.sceneMs - 1)), cameraAt(next.params.camera.keys, 0))) return null;
  const unmoved = (side: RoomCutSide, before: RenderStageParams, after: RenderStageParams) =>
    side.under.every(([from, to]) => {
      for (let f = msToFrame(from, fps); f < msToFrame(to, fps); f++) {
        const [p, q] = [cameraAt(before.camera.keys, (f * 1000) / fps), cameraAt(after.camera.keys, (f * 1000) / fps)];
        if (Math.abs(p.zoom - q.zoom) > 1e-6 || Math.abs(p.x - q.x) > 1e-6 || Math.abs(p.y - q.y) > 1e-6) return false;
      }
      return true;
    });
  const joined = join({ params: prev.params, sceneMs: prev.sceneMs }, { params: next.params, sceneMs: next.sceneMs }, { corner: next.corner, lastCorner: prev.corner, holds: (side, before, after) => unmoved(side === 'a' ? prev : next, before, after) });
  if (!joined) return null;
  return { ...(joined.a ? { prev: joined.a } : {}), ...(joined.b ? { next: joined.b } : {}) };
}

/** A note about the narrator's corner as one about his presenter beat. */
const ofBeat = (n: string) => n.replace(/the narrator(['’])s corner/g, 'the narrator$1s presenter beat');

/**
 * Room for a presenter beat staged clear of the solid things at its people's feet (KI-709) and off the middles of the
 * vehicles painted in the set and of its large objects (KI-696, KI-750), where moving them out of his room as usual
 * would stand someone in or in front of one: everyone spaced right of the room by their real widths and off those things
 * (spacing.ts), then the room cleared as usual of its props and pops (the camera eased where it must). Render 4 rebuilt
 * with the newsroom's desks kept clear pushed a reporter into the desk on the right for a beat, where there was room for
 * both reporters between the desks. `kept` says what it was kept clear of. Null: no room for them all so, or someone
 * would still stand in or in front of one.
 */
function stagedClearOf(input: RenderStageParams, sceneMs: number, zone: NarratorBox, kept: string, opts: { fps: number; aspect?: SpriteAspect; surfaces?: SetSurfaces | null; large?: ReadonlySet<string>; band?: NarratorBox | null }): PresenterRoom | null {
  const s = opts.surfaces;
  const aspect = opts.aspect ?? noShape;
  const floor = s?.stand ? ([s.stand.x0, s.stand.x1] as const) : undefined;
  // One someone already stands in gave way when the scene was built: it stays so.
  const stoodIn = new Set(solidsStoodIn(input, s, aspect));
  const spaced = spaceActors(input, aspect, opts.large, s?.keepClear, new Set(), zone.x1, undefined, false, floor, solidsAtFeet(s).filter((k) => !stoodIn.has(k)));
  if (spaced.params === input) return null;
  const staged = clearNarratorZone(spaced.params, sceneMs, zone, opts);
  if (!staged.cleared || movedIntoSolids(input, staged.params, s, aspect).length || movedInFront(input, staged.params, aspect, opts.large, s?.keepClear).length) return null;
  const ok = RenderStageParams.safeParse(staged.params);
  if (!ok.success || stageIssues(ok.data, sceneMs).length) return null;
  return { how: 'staging', params: ok.data, notes: [...spaced.notes.map(ofBeat), kept, ...staged.notes.map(ofBeat)] };
}

/** How the story makes room for a presenter beat: the profile's presenter.room. */
export type ModeRoom = ChannelNarratorModes['presenter']['room'];

/** A span of his track to hold a pose or a face (a moment's or an action's). */
interface TrackSpan {
  fromMs: number;
  toMs: number;
  pose?: PresenterPose;
  expression?: PresenterExpression;
}

/** His track with each span's pose and face held over it (the rest of the track as it was): repeats dropped, at most maxBeats. */
export function overlayTrack(track: readonly PresenterBeat[], spans: readonly TrackSpan[]): PresenterBeat[] {
  const base = (ms: number) => track.findLast((b) => b.fromMs <= ms) ?? track[0]!;
  const points = [...new Set([...track.map((b) => b.fromMs), ...spans.flatMap((x) => [Math.round(x.fromMs), Math.round(x.toMs)])])].sort((x, y) => x - y);
  const out: PresenterBeat[] = [];
  for (const t of points) {
    const b = base(t);
    const span = spans.find((x) => t >= Math.round(x.fromMs) && t < Math.round(x.toMs));
    const v: PresenterBeat = { fromMs: t, expression: span?.expression ?? b.expression, pose: span?.pose ?? b.pose };
    const last = out[out.length - 1];
    if (last && last.expression === v.expression && last.pose === v.pose) continue;
    out.push(v);
  }
  if (out[0] && out[0].fromMs > 0) out[0] = { ...out[0], fromMs: 0 };
  return out.slice(0, NARRATOR_LIMITS.maxBeats);
}

export interface ModePlanInput {
  modes: ChannelNarratorModes;
  /** planNarrator's plan: his windows, the scenes' states and his track. */
  plan: Pick<NarratorPlan, 'windows' | 'states' | 'track'>;
  /** The spec's scenes on the video's clock (their params: the corner cleared where he is on screen). */
  scenes: readonly NarratorScene[];
  shots: NarratorPlanInput['shots'];
  sentences: readonly ModeSentence[];
  size: NarratorSize;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  /**
   * Room for a presenter beat in scene i (ms on the scene's clock); null: none (the beat is not placed there). `current`:
   * the shot as the plan already has it (an earlier room of its own, or its camera joined to a room's beside it, KI-800),
   * which the room is then made in; absent: the scene's own.
   */
  room: (i: number, fromMs: number, toMs: number, current?: RenderStageParams) => PresenterRoom | null;
  aspect?: SpriteAspect;
  /** The stage's motion style: with it, each person is measured where the stage draws them, walks on and off included (KI-814). */
  motion?: StageMotion;
  /** The captions' band (captionBandOf). */
  band?: ModeBand;
  /** Stage scenes left empty (empty.ts, KI-799): he steps in large to present each, beside the profile's own presenter beats. */
  empty?: ReadonlySet<string>;
  /** Of `empty`, the map shots with nobody on them (KI-891, off-map.ts bareMaps): his notes name them as maps. */
  maps?: ReadonlySet<string>;
  /** The scene builder's join of a cut, for the cuts beside a shot given room (KI-800, joinRoomCut); absent: they stay as the room leaves them. */
  join?: RoomCutJoin;
}

export type ModeTally = NonNullable<AnimationPresenterReport['modes']>;

export interface ModePlan {
  modes: RenderNarratorModes;
  track: PresenterBeat[];
  /**
   * The stage scenes given room for a presenter beat: their params. And the shots whose cut beside such a shot was
   * joined (KI-800, joinRoomCut): theirs, `how` 'joined' where the shot has no room of its own; `joins`: a note a cut.
   */
  params: Map<string, { params: RenderStageParams; how: 'staging' | 'camera' | 'joined'; notes: string[]; joins?: string[] }>;
  tally: ModeTally;
  /** Every frame's mode (the overlaps are measured on it). */
  frames: ModeFrame[];
  notes: string[];
  /** The shots left empty he steps in to present (KI-799), by scene id. */
  presented: string[];
}

/** The frame-clock beats of a track (posesOver's). */
const trackFrames = (track: readonly PresenterBeat[], fps: number) => track.map((b) => ({ from: msToFrame(b.fromMs, fps), pose: b.pose }));

/** What he looks at or points to at a time of a stage scene: the figure or the thing a line names, else the one talking, else the tallest on screen, else the scene's centre (a point of the frame). */
function lookTarget(p: RenderStageParams | null, ms: number, words: readonly string[]): { x: number; y: number; named: boolean } {
  if (!p) return { x: 0.62, y: 0.45, named: false };
  const cam = cameraAt(p.camera.keys, ms);
  const onFrame = (x: number, y: number) => ({ x: clamp(0.5 + cam.zoom * (x - 0.5 - cam.x), 0.3, 1), y: clamp(0.5 + cam.zoom * (y - 0.5 - cam.y), 0, 1) });
  const said = new Set(words.map(bare).flatMap((w) => [w, w.replace(/s$/, '')]));
  const names = (t: string) => t.split(/[^A-Za-z]+/).filter((w) => w.length >= 4).some((w) => said.has(w.toLowerCase()));
  const up = p.actors.filter((a) => ms >= a.enter.atMs && !(a.exit && ms >= a.exit.atMs));
  const head = (a: StageActor) => onFrame(a.x, a.y - a.height * 0.85);
  const named = up.find((a) => names(a.label ?? '') || names(a.id));
  if (named) return { ...head(named), named: true };
  for (const prop of p.props) {
    const st = propAt(prop, ms);
    if (st && names(prop.id)) return { ...onFrame(st.x, st.y), named: true };
  }
  const talking = up.find((a) => a.talk.some(([s, e]) => ms >= s && ms < e));
  const tallest = [...up].sort((x, y) => y.height - x.height)[0];
  const who = talking ?? tallest;
  return who ? { ...head(who), named: false } : { x: 0.62, y: 0.45, named: false };
}

/** His beats for the shots left empty (emptyShotBeats). */
export interface EmptyShotBeats {
  /** A presenter moment a run of empty shots, in time order. */
  moments: RenderNarratorMoment[];
  /** The scenes he presents, by id. */
  presented: string[];
  /** The room made in a scene something comes into late (its params). */
  rooms: Map<string, PresenterRoom>;
  /** One for each run he does not present, with why. */
  notes: string[];
}

/**
 * His beats for the shots left empty (KI-799: a place with nobody and nothing of the story in the picture for most of
 * the shot, empty.ts). He steps in large for each run of them inside one of his windows, from its first cut to its
 * last: a spring from his corner and back where he is on screen before and after it, a slide in from the frame's left
 * edge where his window starts there and a slide out past it where it ends there. A shot something comes into late is given room as a presenter beat's shot is
 * (`room`). Not presented, with a note: a shot he is away in, a run shorter than a presenter beat may be
 * (NARRATOR_MODES.presenterMinMs), and one with no room beside what comes into it.
 */
export function emptyShotBeats(a: {
  scenes: readonly NarratorScene[];
  /** The cuts' times: the video's start, each cut, its end. */
  at: readonly number[];
  /** Per scene: null on screen, else why he is away. */
  states: readonly (NarratorAwayReason | null)[];
  windows: readonly Pick<RenderNarratorWindow, 'fromMs' | 'toMs'>[];
  empty: ReadonlySet<string>;
  /** Of `empty`, the map shots with nobody on them (KI-891): the notes name them as maps. */
  maps?: ReadonlySet<string>;
  /** His height in a presenter beat (the profile's). */
  height: number;
  /** Room for him in scene i (ms on the scene's clock); null: none. */
  room: (i: number, fromMs: number, toMs: number) => PresenterRoom | null;
}): EmptyShotBeats {
  const { at, scenes } = a;
  const n = scenes.length;
  const out: EmptyShotBeats = { moments: [], presented: [], rooms: new Map(), notes: [] };
  const emptyAt = (i: number) => scenes[i]!.template === 'stage' && a.empty.has(scenes[i]!.id);
  for (let i = 0; i < n; i++) {
    if (!emptyAt(i)) continue;
    const w = a.states[i] === null ? a.windows.find((x) => at[i]! >= x.fromMs && at[i + 1]! <= x.toMs) : undefined;
    let j = i + 1;
    while (w && j < n && emptyAt(j) && a.states[j] === null && at[j + 1]! <= w.toMs) j++;
    const ids = scenes.slice(i, j).map((s) => s.id);
    const [from, to] = [at[i]!, at[j]!];
    const rooms = new Map<string, PresenterRoom>();
    const fits = () => {
      for (let k = i; k < j; k++) {
        const p = RenderStageParams.safeParse(scenes[k]!.params);
        if (!p.success || p.data.actors.length + p.data.props.filter((x) => !x.piece).length + p.data.pops.length + p.data.shapes.length === 0) continue;
        const made = a.room(k, 0, scenes[k]!.endMs - scenes[k]!.startMs);
        if (!made) return false;
        rooms.set(scenes[k]!.id, made);
      }
      return true;
    };
    // A run of maps with nobody on them (KI-891) is named as one; any other run as left empty (KI-799).
    const map = ids.every((id) => a.maps?.has(id));
    if (!w) out.notes.push(map ? `${ids.join(', ')} a map with nobody on it while the narrator is away: nobody presents it (KI-891)` : `${ids.join(', ')} left empty (nobody and nothing of the story in the picture) while the narrator is away: nobody presents it (KI-799)`);
    else if (to - from < NARRATOR_MODES.presenterMinMs) out.notes.push(map ? `${ids.join(', ')} a map with nobody on it for ${((to - from) / 1000).toFixed(1)} s: too short for the narrator to step in (KI-891)` : `${ids.join(', ')} left empty for ${((to - from) / 1000).toFixed(1)} s: too short for the narrator to step in (KI-799)`);
    else if (!fits()) out.notes.push(map ? `${ids.join(', ')} a map with nobody on it, with no room for the narrator beside what is on it: nobody presents it (KI-891)` : `${ids.join(', ')} left empty for most of it, with no room for the narrator beside what comes into it: nobody presents it (KI-799)`);
    else {
      for (const [id, made] of rooms) out.rooms.set(id, made);
      // In from the frame's left edge and out past it where his window starts or ends there: his hand is held out to the
      // place (planModes: the presenting pose), and a rise or a drop would take it through the captions' band.
      out.moments.push({ fromMs: Math.round(from), toMs: Math.round(to), kind: 'presenter', height: a.height, enter: from === w.fromMs ? 'slide-in' : 'spring', exit: to === w.toMs ? 'slide-out' : 'spring' });
      out.presented.push(...ids);
    }
    i = j - 1;
  }
  return out;
}

/** How far an action in place keeps from a cut of the picture, before and after (planModes); a moment's moves too (KI-852). */
export const ACTION_CUT_GAP_MS = 200;
/** The step an action due where it does not fit moves on by, in its line (planModes). */
const ACTION_STEP_MS = 100;

/**
 * The cuts a moment's moves meet (KI-852): each move as the renderer draws it (momentMoves: his corner's dip or slide
 * out of the way, his way in, his way out, his corner's way back) with a cut of the picture (ms, a scene's start) inside
 * it or within ACTION_CUT_GAP_MS of it, other than on its first frame or just after its last; each with the side of the
 * moment the move is on. The picture changing while he moves reads as a jolt: render 4's SH019 opened on his corner
 * already sliding out of the way, in another pose, for a peek a fifth of a second on.
 */
export function movesAtCut(m: RenderNarratorMoment, windows: readonly Pick<RenderNarratorWindow, 'fromMs' | 'toMs'>[], cuts: readonly number[], fps: number): { side: 'enter' | 'exit'; ms: number }[] {
  const from = msToFrame(m.fromMs, fps);
  const to = msToFrame(m.toMs, fps);
  const w = windows.find((x) => m.fromMs >= x.fromMs && m.toMs <= x.toMs);
  const onBefore = !!w && from > msToFrame(w.fromMs, fps);
  const onAfter = !!w && to < msToFrame(w.toMs, fps);
  const gap = msToFrame(ACTION_CUT_GAP_MS, fps);
  const out: { side: 'enter' | 'exit'; ms: number }[] = [];
  for (const [s, e] of momentMoves({ kind: m.kind, from, to, ...narratorMomentEdges(m), onBefore, onAfter }, fps)) {
    for (const ms of cuts) {
      const c = msToFrame(ms, fps);
      if (c !== s && c !== e && c > s - gap && c < e + gap) out.push({ side: s + e < from + to ? 'enter' : 'exit', ms });
    }
  }
  return out;
}

/**
 * His modes over a story (SW-042), planned from its lines: where he steps in large (presenter beats: the set-up, a
 * turn's answer, the payoff, with room made by staging or, failing that, the camera), where he pops up (a "?" line, a
 * reveal), where he peeks in (a hedged line), how he comes back from away and leaves for it (a slide for a handover,
 * else the profile's returns) and what he does in place (a point at what a line names, a look at who talks, a lean-in
 * on a tense line, a hop on an excited one, a shrug on a hedged one, a bob at a beat's end): each entrance and exit
 * from the line's beat function, emotion and emphasis, every count, gap and share under the profile's rules (at most
 * one action a sentence, none away). The track holds each moment's pose (the front pose stands tallest in the band) and
 * each action's (a point's presenting pose, a shrug's).
 *
 * Before any of them, a shot left empty (`empty`, KI-799) is his to present: he steps in large from its cut to the
 * next (through the empty shots that follow it in his window), in the presenting pose, a hand held out to the place,
 * whatever its lines say. Such a beat is not one of the
 * profile's: its count, its share and its longest beat are for the beats he chooses, and every other moment keeps its
 * gap from these as from any.
 */
export function planModes(a: ModePlanInput): ModePlan {
  const M = a.modes;
  const { width: W, height: H, fps } = a;
  const band = a.band ?? captionBandFor(null);
  const corner = narratorBox(a.size, W, H);
  const cornerZone = narratorZone(a.size, W / H).reserved;
  const n = a.scenes.length;
  const at = a.scenes.map((x, i) => (i === 0 ? 0 : narratorCutMs(a.scenes[i - 1]!, x)));
  at.push(a.durationMs);
  const sceneAt = (ms: number) => Math.max(0, at.findLastIndex((t, j) => j < n && t <= ms));
  const shotOf = new Map(a.shots.map((x) => [x.key, x]));
  const shot = (i: number) => (a.scenes[i]?.shotKey ? shotOf.get(a.scenes[i]!.shotKey!) : undefined);
  const cues = sentenceCues(a.sentences, (ms) => shot(sceneAt(ms)));
  const windows = a.plan.windows;
  const windowOf = (from: number, to: number) => windows.find((w) => from >= w.fromMs && to <= w.toMs);
  const stageParams = (i: number): RenderStageParams | null => {
    const s = a.scenes[i];
    if (!s || s.template !== 'stage') return null;
    const p = RenderStageParams.safeParse(s.params);
    return p.success ? p.data : null;
  };
  const params: ModePlan['params'] = new Map();
  const paramsOf = (i: number) => params.get(a.scenes[i]!.id)?.params ?? stageParams(i);
  const moments: RenderNarratorMoment[] = [];
  const spans: TrackSpan[] = [];
  const notes: string[] = [];
  const room = { staging: 0, camera: 0, none: 0 };
  /** Clear of every moment out of his corner by `gap` on each side. */
  const free = (from: number, to: number, gap: number) => moments.every((m) => m.kind === 'corner' || to + gap <= m.fromMs || from >= m.toMs + gap);
  const place = (m: RenderNarratorMoment) => {
    moments.push(m);
    moments.sort((x, y) => x.fromMs - y.fromMs);
  };
  const changeGap = M.changeGapMs;
  const cornerGap = Math.max(M.minCornerMs, changeGap);
  // The picture's cuts (not the video's start or end), and a moment's span with its moves clear of them (KI-852): an
  // entrance that meets one starts on it (his corner slides or dips out of the way at the end of the shot before, and he
  // comes in with the next), ending where it did (a line's end, a window's) while its length stays within [min, max];
  // an exit that meets one ends on it. Null: none clear, or not within [min, max].
  const cuts = at.slice(1, n);
  const clearOfCuts = (make: (from: number, to: number) => RenderNarratorMoment, from0: number, to0: number, min: number, max: number): [number, number] | null => {
    let from = from0;
    let to = to0;
    for (let k = 0; k < 3; k++) {
      const hit = movesAtCut(make(from, to), windows, cuts, fps)[0];
      if (!hit) return (from === from0 && to === to0) || (to - from >= min && to - from <= max) ? [from, to] : null;
      if (hit.side === 'enter') {
        from = hit.ms;
        to = clamp(to, from + min, from + max);
      } else to = hit.ms;
    }
    return null;
  };
  /** The frames of [from, to) on which a standing box's art (from its antennae down, left of its widest reach) meets a face, a pop or a label. */
  const meetsFaces = (box: NarratorCanvas, from: number, to: number, poses: readonly PresenterPose[], lean?: ReturnType<typeof placeLean>) => {
    const zone: NarratorBox = { x0: 0, x1: Math.min(1, artRightBelow(box, 0, poses, lean) / W + 0.01), y0: Math.max(0, (box.top + FIGURE_BOX.y0 * box.unit) / H - 0.02), y1: 1 };
    for (let i = sceneAt(from); i < n && at[i]! < to; i++) {
      const p = paramsOf(i);
      if (!p) continue;
      const start = a.scenes[i]!.startMs;
      const f0 = msToFrame(Math.max(from, at[i]!) - start, fps);
      const f1 = msToFrame(Math.min(to, at[i + 1]!) - start, fps);
      if (cornerFrames(p, a.scenes[i]!.endMs - start, zone, fps, 'overlap', a.aspect, a.motion).some((f) => f >= f0 && f < f1)) return true;
    }
    return false;
  };
  const durationOf = (kind: RenderNarratorMoment['kind']) => moments.filter((m) => m.kind === kind).reduce((t, m) => t + m.toMs - m.fromMs, 0);
  // The cuts beside a shot given room, joined (KI-800, joinRoomCut): as soon as the room is made, so every moment placed
  // after it is measured with the cameras as they end up, and never by a camera changed under a moment already placed.
  const sceneMsOf = (i: number) => a.scenes[i]!.endMs - a.scenes[i]!.startMs;
  const underHim = (i: number): [number, number][] => {
    const start = a.scenes[i]!.startMs;
    return moments.filter((m) => m.kind !== 'corner' && m.fromMs < at[i + 1]! && m.toMs > at[i]!).map((m) => [Math.max(0, Math.max(m.fromMs, at[i]!) - start), Math.min(sceneMsOf(i), Math.min(m.toMs, at[i + 1]!) - start)]);
  };
  const joinAround = (i: number) => {
    if (!a.join) return;
    for (const [p, q] of [[i - 1, i], [i, i + 1]] as const) {
      const [P, Q] = [p >= 0 ? paramsOf(p) : null, q < n ? paramsOf(q) : null];
      if (!P || !Q) continue;
      const side = (k: number, shot: RenderStageParams): RoomCutSide => ({ params: shot, sceneMs: sceneMsOf(k), corner: a.plan.states[k] === null ? cornerZone : null, under: underHim(k) });
      const joined = joinRoomCut(side(p, P), { ...side(q, Q), transitionIn: a.scenes[q]!.transitionIn }, a.join, fps);
      for (const [k, j] of [[p, joined?.prev], [q, joined?.next]] as const) {
        if (!j) continue;
        const was = params.get(a.scenes[k]!.id);
        const joins = [...(was?.joins ?? []), `${j.note}: the camera eased for the narrator's presenter beat in ${k === i ? 'this shot' : a.scenes[i]!.id} had left a small change of framing at this cut (KI-800)`];
        params.set(a.scenes[k]!.id, { params: j.params, how: was?.how ?? 'joined', notes: was?.notes ?? [], joins });
      }
    }
  };

  // ── The shots left empty (KI-799) first: he steps in large to present each (emptyShotBeats).
  const forEmpty = new Set<RenderNarratorMoment>();
  const presented: string[] = [];
  if (a.empty?.size) {
    const e = emptyShotBeats({ scenes: a.scenes, at, states: a.plan.states, windows, empty: a.empty, ...(a.maps?.size ? { maps: a.maps } : {}), height: M.presenter.height, room: a.room });
    for (const [id, made] of e.rooms) params.set(id, { params: made.params, how: made.how, notes: made.notes });
    for (const m of e.moments) {
      place(m);
      forEmpty.add(m);
      // The presenting pose: a hand held out to the place he shows.
      spans.push({ fromMs: m.fromMs, toMs: m.toMs, pose: 'presenting' });
    }
    for (const id of e.rooms.keys()) joinAround(a.scenes.findIndex((s) => s.id === id));
    presented.push(...e.presented);
    notes.push(...e.notes);
  }
  /** The profile's own presenter beats (those he chooses: a set-up, a payoff, a turn), the shots left empty aside. */
  const chosen = () => moments.filter((m) => m.kind === 'presenter' && !forEmpty.has(m));

  // ── Presenter beats: the set-up and the story's last line first; the payoffs and the turns after the reactions
  // (a question's pop-up comes before its answer's beat). One shot each, with room made.
  const presenterRank = (i: number) => {
    const c = cues[i]!;
    if (c.setup) return 0;
    if (i === a.sentences.length - 1) return 1;
    if (c.payoff) return 2;
    // A turn's first line (an exclamation is a reaction's).
    if (c.surprise && !c.question && a.sentences[i]!.mark !== '!') return 3;
    return 9;
  };
  const presenterBeats = (ranks: readonly number[]) => {
    const candidates = a.sentences.map((x, i) => ({ x, i, c: cues[i]!, rank: presenterRank(i) })).filter((c) => ranks.includes(c.rank)).sort((p, q) => p.rank - q.rank || p.i - q.i);
    for (const { x, i, c } of candidates) {
      if (chosen().length >= M.presenter.perStory.max) break;
      const si = sceneAt(x.startMs + 1);
      const w = windowOf(x.startMs, x.startMs + 1);
      if (!w || a.scenes[si]!.template !== 'stage') continue;
      const s0 = Math.max(at[si]!, w.fromMs);
      const s1 = Math.min(at[si + 1]!, w.toMs);
      let from = Math.max(s0, x.startMs - 200);
      if (from - w.fromMs < 700) from = w.fromMs;
      // Whole lines inside the shot while they fit the profile's length; else the least length, ended on a word's end.
      let to = Math.min(s1, x.endMs + 300);
      for (let k = i + 1; k < a.sentences.length && to - from < M.presenter.ms.min; k++) {
        const end = a.sentences[k]!.endMs + 300;
        if (end <= s1 && end - from <= M.presenter.ms.max) to = end;
        else {
          const word = a.sentences[k]!.words.find((y) => y.endMs + 150 - from >= M.presenter.ms.min);
          to = Math.min(s1, word ? word.endMs + 150 : from + M.presenter.ms.min);
          break;
        }
      }
      if (to - from < M.presenter.ms.min) to = Math.min(s1, from + M.presenter.ms.min);
      if (w.toMs - to < 700) to = w.toMs;
      const beat = (f: number, t: number): RenderNarratorMoment => {
        const nextLine = a.sentences.findIndex((y) => y.startMs >= t);
        const enter = f === w.fromMs ? (c.handover ? 'slide-in' : 'rise') : 'spring';
        const exit = t === w.toMs ? (nextLine >= 0 && cues[nextLine]!.handover ? 'slide-out' : 'drop') : 'spring';
        return { fromMs: Math.round(f), toMs: Math.round(t), kind: 'presenter', height: M.presenter.height, enter, exit };
      };
      // Its moves clear of the cuts (KI-852).
      const clear = clearOfCuts(beat, from, to, M.presenter.ms.min, M.presenter.ms.max);
      if (!clear) {
        notes.push(`no presenter beat at ${(from / 1000).toFixed(1)} s: its moves meet a cut, and starting or ending on it leaves it off the profile's length (KI-852)`);
        continue;
      }
      [from, to] = clear;
      if (to - from < M.presenter.ms.min || to - from > M.presenter.ms.max || to > s1 + 1) continue;
      if (!free(from, to, cornerGap) || (chosen().reduce((t, m) => t + m.toMs - m.fromMs, 0) + to - from) / a.durationMs > M.shares.presenter.max) continue;
      // Made in the shot as the plan has it: a camera joined to a room's beside it stays joined where this beat leaves it
      // (KI-800: his moments placed since were measured with it), and an earlier room of the shot's own stays made.
      const was = params.get(a.scenes[si]!.id);
      const made = a.room(si, from - a.scenes[si]!.startMs, to - a.scenes[si]!.startMs, was?.params);
      if (!made) {
        room.none++;
        notes.push(`no room for a presenter beat in ${a.scenes[si]!.id}: its staging does not fit right of him, and no ease of the camera clears his room with everyone on stage still in the picture`);
        continue;
      }
      params.set(a.scenes[si]!.id, { params: made.params, how: made.how, notes: [...(was?.notes ?? []), ...made.notes], ...(was?.joins ? { joins: was.joins } : {}) });
      room[made.how]++;
      place(beat(from, to));
      spans.push({ fromMs: from, toMs: to, pose: 'front' });
      joinAround(si);
    }
  };
  presenterBeats([0, 1]);

  // ── Big reactions: a "?" line or a reveal, timed on its stressed word (a question: its last word), at most
  // maxPerStory, gapMs apart, clear of the story's faces.
  const reactionMs = clamp(1500, M.reaction.ms.min, M.reaction.ms.max);
  const popBox = standingBox(standingHeight(M.reaction.height, W, H, ['front'], band), W, H);
  const reactionCandidates = a.sentences.map((x, i) => ({ x, i, c: cues[i]! })).filter(({ c }) => c.question || c.surprise);
  for (const { x, c } of reactionCandidates) {
    const placed = moments.filter((m) => m.kind === 'pop' || m.kind === 'punch');
    if (placed.length >= M.reaction.maxPerStory) break;
    const last = x.words[x.words.length - 1];
    const start = c.question && last ? last.startMs - 100 : (c.stressMs ?? x.startMs) - 100;
    const from0 = Math.round(Math.max(x.startMs - 100, start));
    const reaction = (f: number, t: number): RenderNarratorMoment =>
      M.reaction.kind === 'pop' ? { fromMs: f, toMs: t, kind: 'pop', height: M.reaction.height, ...(c.question ? { exit: 'duck' as const } : {}) } : { fromMs: f, toMs: t, kind: 'punch', zoom: M.reaction.zoom ?? 1.2 };
    // Its moves clear of the cuts (KI-852).
    const clear = clearOfCuts(reaction, from0, Math.round(from0 + clamp(x.endMs + 500 - from0, M.reaction.ms.min, reactionMs)), M.reaction.ms.min, reactionMs);
    if (!clear) {
      notes.push(`no ${M.reaction.kind === 'pop' ? 'pop-up' : 'punch'} at ${(from0 / 1000).toFixed(1)} s: its moves meet a cut, and starting or ending on it leaves it off the profile's length (KI-852)`);
      continue;
    }
    const [from, to] = clear;
    const w = windowOf(from, to);
    if (!w || from - w.fromMs < 600 || w.toMs - to < 600) continue;
    if (placed.some((m) => Math.abs(m.fromMs - from) < M.reaction.gapMs)) continue;
    if (!free(from, to, cornerGap)) continue;
    if ((durationOf('pop') + durationOf('punch') + to - from) / a.durationMs > M.shares.reaction.max) continue;
    if (M.reaction.kind === 'pop' && meetsFaces(popBox, from, to, ['front'])) {
      notes.push(`no pop-up at ${(from / 1000).toFixed(1)} s: a face of the story is where he would stand`);
      continue;
    }
    place(reaction(from, to));
    spans.push({ fromMs: from, toMs: to, pose: 'front', expression: c.question ? 'skeptical' : 'shocked' });
  }

  presenterBeats([2, 3]);

  // ── Peeks: a hedged line, clear of the faces.
  const peekHeight = standingHeight(M.peek.height, W, H, ['front'], band, PEEK_PLACE);
  const peekBox = standingBox(peekHeight, W, H, PEEK_PLACE);
  for (const [i, x] of a.sentences.entries()) {
    if (moments.filter((m) => m.kind === 'peek').length >= M.peek.maxPerStory) break;
    if (!cues[i]!.hedge) continue;
    const from0 = Math.round(x.startMs - 150);
    const peek = (f: number, t: number): RenderNarratorMoment => ({ fromMs: f, toMs: t, kind: 'peek', height: M.peek.height, faceX: PEEK_PLACE.faceX });
    // Its moves clear of the cuts (KI-852).
    const clear = clearOfCuts(peek, from0, Math.round(from0 + clamp(x.endMs + 300 - from0, M.peek.ms.min, M.peek.ms.max)), M.peek.ms.min, M.peek.ms.max);
    if (!clear) {
      notes.push(`no peek at ${(from0 / 1000).toFixed(1)} s: its moves meet a cut, and starting or ending on it leaves it off the profile's length (KI-852)`);
      continue;
    }
    const [from, to] = clear;
    const w = windowOf(from, to);
    if (!w || from - w.fromMs < 600 || w.toMs - to < 600 || !free(from, to, cornerGap)) continue;
    if (meetsFaces(peekBox, from, to, ['front'], placeLean(peekBox, PEEK_PLACE))) continue;
    place(peek(from, to));
    spans.push({ fromMs: from, toMs: to, pose: 'front', expression: 'skeptical' });
  }

  // ── His comings and goings at the windows' edges: a slide for a handover (or for a map, a document or a card he
  // steps aside for), else the profile's returns (rise and drop) as the renderer draws them.
  const edgeMs = 1200;
  windows.forEach((w, j) => {
    const prev = windows[j - 1];
    const next = windows[j + 1];
    const afterAway = w.fromMs > 0 && !(prev && prev.toMs === w.fromMs);
    const beforeAway = w.toMs < a.durationMs && !(next && next.fromMs === w.toMs);
    const first = a.sentences.findIndex((x) => x.startMs >= w.fromMs - 300 && x.startMs < w.fromMs + 1500);
    const inn = afterAway && first >= 0 && cues[first]!.handover && !moments.some((m) => m.fromMs === w.fromMs) && free(w.fromMs, w.fromMs + edgeMs, changeGap);
    const awayAfter = beforeAway ? a.plan.states[sceneAt(w.toMs + 1)] : null;
    const out = beforeAway && awayAfter === 'template' && !moments.some((m) => m.toMs === w.toMs) && free(w.toMs - edgeMs, w.toMs, changeGap);
    if (w.toMs - w.fromMs < 2 * edgeMs + 400) return;
    // Each clear of the cuts (KI-852): else the profile's return, as the renderer draws it.
    const slideIn: RenderNarratorMoment = { fromMs: w.fromMs, toMs: w.fromMs + edgeMs, kind: 'corner', enter: 'slide-in' };
    const slideOut: RenderNarratorMoment = { fromMs: w.toMs - edgeMs, toMs: w.toMs, kind: 'corner', exit: 'slide-out' };
    if (inn && !movesAtCut(slideIn, windows, cuts, fps).length) place(slideIn);
    if (out && !movesAtCut(slideOut, windows, cuts, fps).length) place(slideOut);
  });

  // ── His actions in place: one a sentence at most, actions.gapMs apart, clear of every change of mode.
  const actions: (RenderNarratorAction & { host: RenderNarratorMoment | null })[] = [];
  const edges = () => moments.flatMap((m) => (m.kind === 'corner' ? [m.enter ? m.fromMs : null, m.exit ? m.toMs : null] : [m.fromMs, m.toMs]).filter((t): t is number => t !== null));
  for (const [i, x] of a.sentences.entries()) {
    if (actions.length >= M.actions.maxPerStory) break;
    const c = cues[i]!;
    const si = sceneAt(x.startMs + 1);
    const host = moments.find((m) => m.kind !== 'corner' && x.startMs + 1 >= m.fromMs && x.startMs + 1 < m.toMs) ?? null;
    // None while he presents a shot left empty (KI-799): he holds his hand out to the place, and a lean would take it into the captions' band.
    if (host && (host.kind !== 'presenter' || forEmpty.has(host))) continue;
    const target = lookTarget(paramsOf(si), x.startMs - a.scenes[si]!.startMs + 400, x.words.map((w) => w.text));
    const said = target.named ? x.words.find((w) => lookTargetNamed(w.text, paramsOf(si))) : undefined;
    type Pick = { kind: RenderNarratorAction['kind']; fromMs: number; toMs: number; toward?: { x: number; y: number } };
    const pick = (): Pick | null => {
      const t0 = x.startMs + 150;
      if (target.named) return { kind: host ? 'look' : 'point', fromMs: (said?.startMs ?? t0) - 100, toMs: (said?.startMs ?? t0) + 1400, toward: { x: target.x, y: target.y } };
      if (c.tense) return { kind: 'lean-in', fromMs: t0, toMs: Math.min(x.endMs, t0 + 1800) };
      if (c.excited) return { kind: 'hop', fromMs: (c.stressMs ?? t0) - 100, toMs: (c.stressMs ?? t0) + 500 };
      if (c.hedge && !host) return { kind: 'shrug', fromMs: t0, toMs: t0 + 900 };
      if (c.shotStart && a.scenes[si]!.template === 'stage') return { kind: 'look', fromMs: t0 + 200, toMs: t0 + 1700, toward: { x: target.x, y: target.y } };
      if (c.beatEnd) return { kind: 'bob', fromMs: x.endMs - 250, toMs: x.endMs + 300 };
      return null;
    };
    const p = pick();
    if (!p) continue;
    const len = Math.max(p.toMs - p.fromMs, NARRATOR_MODES.actionMs.min);
    const fits = (from: number, to: number) => {
      const w = windowOf(from, to);
      // Every change he makes (a window's edge, a moment's move, an action) at least changeGapMs from the next.
      if (!w || from - w.fromMs < changeGap || w.toMs - to < changeGap) return false;
      if (host && (from < host.fromMs + changeGap || to > host.toMs - changeGap)) return false;
      if (!host && !moments.every((m) => m.kind === 'corner' || to + changeGap <= m.fromMs || from >= m.toMs + changeGap)) return false;
      if (edges().some((e) => Math.abs(e - from) < changeGap || Math.abs(e - to) < changeGap || (e > from && e < to))) return false;
      // Never across a cut, nor within ACTION_CUT_GAP_MS of one: the picture changing while he moves reads as a jolt,
      // as though he were put back in his place (R9: his hop on SH017's cut). A word or two on, clear of it, instead.
      if (at.some((t, j) => j > 0 && j < n && t > from - ACTION_CUT_GAP_MS && t < to + ACTION_CUT_GAP_MS)) return false;
      return !actions.some((y) => from < y.toMs + M.actions.gapMs && to + M.actions.gapMs > y.fromMs);
    };
    // Where it is due, else a little later in its line (the first ACTION_STEP_MS on that fits), never past the line's
    // end: a moment moved onto a cut (KI-852) moves the changes after it a little, and a coarser step lost whole
    // actions to it.
    let from = Math.round(p.fromMs);
    while (!fits(from, from + len) && from + ACTION_STEP_MS + len <= x.endMs + 300) from += ACTION_STEP_MS;
    const to = from + Math.round(len);
    if (!fits(from, to)) continue;
    actions.push({ fromMs: from, toMs: to, kind: p.kind, ...(p.toward ? { toward: { x: round3(p.toward.x), y: round3(p.toward.y) } } : {}), host });
    if (p.kind === 'point') spans.push({ fromMs: from, toMs: to, pose: 'presenting' });
    if (p.kind === 'shrug') spans.push({ fromMs: from, toMs: to, pose: 'shrug_laugh' });
  }
  // Each action in its moment: a presenter beat's, a corner moment at a window's edge, or its own corner moment.
  for (const { host, ...x } of actions) {
    // A corner moment the action meets (a window's edge) stretches to hold it: he stays in his corner throughout.
    const own = host ?? moments.find((m) => m.kind === 'corner' && x.fromMs < m.toMs && x.toMs > m.fromMs) ?? null;
    if (own && own.kind === 'corner') {
      own.fromMs = Math.min(own.fromMs, x.fromMs);
      own.toMs = Math.max(own.toMs, x.toMs);
    }
    if (own) own.actions = [...(own.actions ?? []), x].sort((p, q) => p.fromMs - q.fromMs);
    else place({ fromMs: x.fromMs, toMs: x.toMs, kind: 'corner', actions: [x] });
  }
  // A moment's settled size (the renderer's, for the poses the track shows over it) and its place.
  const track = overlayTrack(a.plan.track, spans);
  const beats = trackFrames(track, fps);
  for (const m of moments) {
    if (m.kind !== 'presenter' && m.kind !== 'pop' && m.kind !== 'peek') continue;
    const poses = posesOver(beats, msToFrame(m.fromMs, fps), msToFrame(m.toMs, fps));
    const placeOf = m.kind === 'peek' ? PEEK_PLACE : {};
    m.height = standingHeight(m.height ?? M.presenter.height, W, H, poses, band, placeOf);
    if (m.kind !== 'peek') {
      // A little further right where his size leaves room (never past the band, the label or the faces).
      const room = furthestFaceX(m.height, W, H, poses, band);
      const k = moments.filter((y) => y.kind === m.kind).indexOf(m) % 3;
      const faceX = round3(NARRATOR_MODES.faceX.rest + ((room - NARRATOR_MODES.faceX.rest) * k) / 2);
      if (faceX > NARRATOR_MODES.faceX.rest && !meetsFaces(standingBox(m.height, W, H, { faceX }), m.fromMs, m.toMs, poses)) m.faceX = faceX;
    }
  }
  // The band he was measured against goes on the spec, so the renderer draws him with the same one.
  const modes: RenderNarratorModes = { moments: moments.slice(0, NARRATOR_MODES.maxMoments), ...(M.returns === 'pop' ? { returns: 'pop' as const } : {}), band: { x0: band.x0, x1: band.x1, y0: band.y0, y1: band.y1 } };

  // ── The tally, as planned: the shares, the counts, the moves, the room, and the band, the label and the floors on every frame.
  const frameCount = Math.round((a.durationMs * fps) / 1000);
  const fw = narratorWindowFrames(windows, fps);
  const frames = modeFrames({ modes, windows: fw, corner, width: W, height: H, fps, frames: frameCount, band, posesIn: (from, to) => posesOver(beats, from, to) });
  const shares = modeShares(frames, fw);
  let bandFrames = 0;
  let labelFrames = 0;
  frames.forEach((m, f) => {
    if (m.kind === 'corner' || !fw.some((w) => f >= w.from && f < w.to)) return;
    const box = punchedBox(m);
    const lean = m.kind === 'peek' ? placeLean(m.box, PEEK_PLACE) : undefined;
    if (!clearOfBand(box, W, H, posesOver(beats, f, f + 1), band, lean)) bandFrames++;
    if (!clearOfLabel(box, W, H)) labelFrames++;
  });
  const moves: Record<string, number> = {};
  const count = (k: string) => (moves[k] = (moves[k] ?? 0) + 1);
  for (const m of modes.moments) {
    const e = narratorMomentEdges(m);
    if (e.enter) count(`enter:${e.enter}`);
    if (e.exit) count(`exit:${e.exit}`);
    for (const x of m.actions ?? []) count(`action:${x.kind}`);
  }
  if (M.returns === 'pop') {
    windows.forEach((w, j) => {
      if (w.fromMs > 0 && !(windows[j - 1]?.toMs === w.fromMs) && !modes.moments.some((m) => m.fromMs === w.fromMs && narratorMomentEdges(m).enter)) count('enter:rise (return)');
      if (w.toMs < a.durationMs && !(windows[j + 1]?.fromMs === w.toMs) && !modes.moments.some((m) => m.toMs === w.toMs && narratorMomentEdges(m).exit)) count('exit:drop (return)');
    });
  }
  const issues = narratorModeIssues(modes, windows);
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  const tally: ModeTally = {
    shares: { corner: r4(shares.corner), presenter: r4(shares.presenter), reaction: r4(shares.pop + shares.punch), peek: r4(shares.peek), away: r4(shares.away) },
    presenter: modes.moments.filter((m) => m.kind === 'presenter').length,
    reactions: modes.moments.filter((m) => m.kind === 'pop' || m.kind === 'punch').length,
    peeks: modes.moments.filter((m) => m.kind === 'peek').length,
    actions: modes.moments.reduce((t, m) => t + (m.actions?.length ?? 0), 0),
    moves,
    room,
    band: bandFrames,
    label: labelFrames,
    short: issues.length,
    atCut: modes.moments.reduce((t, m) => t + movesAtCut(m, windows, cuts, fps).length, 0),
  };
  if (issues.length) notes.push(...issues.map((x) => `narrator modes: ${x.path.join('.')}: ${x.message}`));
  return { modes, track, params, tally, frames, notes, presented };
}

/** Whether a word names a figure or a prop of a stage scene (lookTarget's match). */
function lookTargetNamed(word: string, p: RenderStageParams | null): boolean {
  if (!p) return false;
  const w = bare(word);
  if (w.length < 4) return false;
  const names = [...p.actors.flatMap((a) => [a.label ?? '', a.id]), ...p.props.map((x) => x.id)].flatMap((t) => t.split(/[^A-Za-z]+/)).filter((t) => t.length >= 4).map((t) => t.toLowerCase());
  return names.some((t) => t === w || t === w.replace(/s$/, ''));
}

/**
 * The frames his art in a mode out of his corner meets a story face, a pop or a name label (KI-534: each mode's own
 * zone, the art's reach from his antennae down to the frame's foot), or someone on their way on or off by a side (with
 * `motion`, KI-814): must be 0. His corner's frames are narratorOverlaps'.
 */
export function modeOverlaps(scenes: readonly NarratorScene[], frames: readonly ModeFrame[], width: number, height: number, fps: number, track: readonly PresenterBeat[], aspect?: SpriteAspect, motion?: StageMotion): number {
  const beats = trackFrames(track, fps);
  let count = 0;
  const parsed = scenes.map((s) => (s.template === 'stage' ? RenderStageParams.safeParse(s.params) : null));
  // A scene's overlap frames for a zone, once per zone (a moment's zone barely changes from frame to frame).
  const memo = new Map<string, ReadonlySet<number>>();
  const overlapping = (i: number, p: RenderStageParams, zone: NarratorBox): ReadonlySet<number> => {
    const key = `${i}:${zone.x1.toFixed(4)}:${zone.y0.toFixed(4)}`;
    let hit = memo.get(key);
    if (!hit) {
      const s = scenes[i]!;
      hit = new Set(cornerFrames(p, s.endMs - s.startMs, zone, fps, 'overlap', aspect, motion));
      memo.set(key, hit);
    }
    return hit;
  };
  frames.forEach((m, f) => {
    if (m.kind === 'corner' || m.kind === 'punch') return;
    const ms = (f * 1000) / fps;
    const i = scenes.findIndex((s) => ms >= s.startMs && ms < s.endMs);
    const p = parsed[i];
    if (i < 0 || !p?.success) return;
    const box = m.box;
    const lean = m.kind === 'peek' ? placeLean(box, PEEK_PLACE) : undefined;
    const zone: NarratorBox = { x0: 0, x1: Math.min(1, artRightBelow(box, 0, posesOver(beats, f, f + 1), lean) / width + 0.01), y0: Math.max(0, (box.top + FIGURE_BOX.y0 * box.unit) / height - 0.02), y1: 1 };
    if (overlapping(i, p.data, zone).has(msToFrame(ms - scenes[i]!.startMs, fps))) count++;
  });
  return count;
}

// ── The spec, the measures, the report ───────────────────────────────────────

/** The characters of a narration as its voice timed them (NarrationAlignment's), on some clock. */
export type NarrationCharacters = NonNullable<MouthTimings['characters']>;

/**
 * The lively mouth (SW-031, the profile's narrator.mouth 'lively'): the syllabic rule, with the narration's characters
 * where the voice timed them (on the narration's clock, moved by `offsetMs` onto the video's as its words are), and
 * every timing moved onto the clock the narration is heard on (`lateMs`, narrationLateMs).
 */
export interface LivelyMouth {
  characters?: NarrationCharacters | null;
  /** Where the narration starts on the video's timeline (the assembled spec's offsetMs: the title card). */
  offsetMs: number;
  lateMs: number;
}

/**
 * The mouth over the whole video, one level a frame: the narration's loudness and words on the video's clock (none
 * metered: at rest). With `lively`, the syllabic rule on the timings as heard; without, the restrained rule as before.
 */
export function narratorMouth(envelope: LoudnessEnvelope | null, words: readonly { startMs: number; endMs: number }[], frames: number, lively?: LivelyMouth): Uint8Array {
  const n = Math.min(frames, NARRATOR_LIMITS.maxFrames);
  if (!envelope) return new Uint8Array(n).fill(MOUTH_LEVEL.rest);
  if (!lively) return timedMouthLevels(envelope, { words }, n, MOUTH_RULE).subarray(0, n);
  const characters = lively.characters ? shiftTimings({ words: [], characters: lively.characters }, lively.offsetMs).characters : null;
  const levels = timedMouthLevels(envelope, shiftTimings({ words, characters }, lively.lateMs), n, LIVELY_MOUTH_RULE);
  return levels.subarray(0, n);
}

/**
 * The samples an MP3 decoder plays before a file's first sound when the file does not say to skip them: the encoder's
 * delay (576, LAME's) and the decoder's own (529). A narration joined from MP3 takes (joinClips) carries no such
 * header, so it is heard this much after the clock its words were timed on (measured on locally encoded takes through
 * a sample's timing path: 23.9 to 25.1 ms at 44.1 kHz, SW-031).
 */
export const MP3_PRIMING_SAMPLES = 1105;

/** How long after its timings' clock a narration file is heard (ms): an MP3 without a gapless header (its priming), else 0. */
export function narrationLateMs(bytes: Uint8Array, mimeType: string): number {
  if (mimeType !== 'audio/mpeg') return 0;
  try {
    const info = parseMp3(bytes);
    // A file that keeps its own Xing/Info header tells the decoder to skip the priming.
    const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, (info.ranges[0]?.start ?? 0) + 4))).toString('latin1');
    if (/Xing|Info/.test(head)) return 0;
    return (MP3_PRIMING_SAMPLES / info.sampleRate) * 1000;
  } catch {
    return 0;
  }
}

/**
 * The frames he is drawn with his mouth open while no narration word is heard (core's narratorMouthOffFrames, the
 * Judge's own rule) over the mouth levels the spec carries; null when the narration has no word timings.
 */
export const mouthOffFrames = (levels: ArrayLike<number>, windows: readonly Pick<RenderNarratorWindow, 'fromMs' | 'toMs'>[], words: readonly { startMs: number; endMs: number }[], fps: number): number | null =>
  words.length ? narratorMouthOffFrames(levels, windows, words, fps) : null;

/**
 * The frames of the video where his corner meets a story face, a pop or a name label while he is on screen (the top
 * NARRATOR_LAYOUT.faceShare of an actor's figure; pops and labels as drawn), or someone on their way on or off by a side
 * (their whole figure, with `motion`: each person where the stage draws them, KI-814): it must be 0.
 */
export function narratorOverlaps(scenes: readonly NarratorScene[], windows: readonly Pick<RenderNarratorWindow, 'fromMs' | 'toMs'>[], corner: NarratorBox, fps: number, aspect?: SpriteAspect, motion?: StageMotion): number {
  let count = 0;
  const drawn = motion ? { fps, motion } : undefined;
  for (const s of scenes) {
    if (s.template !== 'stage') continue;
    const p = RenderStageParams.safeParse(s.params);
    if (!p.success) continue;
    const from = msToFrame(s.startMs, fps);
    const to = msToFrame(s.endMs, fps);
    for (const w of windows) {
      const a = Math.max(from, msToFrame(w.fromMs, fps));
      const b = Math.min(to, msToFrame(w.toMs, fps));
      for (let f = a; f < b; f++) if (cornerHit(p.data, (f * 1000) / fps - s.startMs, corner, s.endMs - s.startMs, 'overlap', aspect, drawn)) count++;
    }
  }
  return count;
}

/** What a run away is made of, for the check's detail ("2 maps", "the climax"). */
function awayWhat(scenes: readonly NarratorScene[], states: readonly (NarratorAwayReason | null)[], at: readonly number[], run: { fromMs: number; toMs: number }): string {
  const counts = new Map<string, number>();
  scenes.forEach((s, i) => {
    const reason = states[i];
    if (reason === null || reason === undefined || at[i]! < run.fromMs || at[i + 1]! > run.toMs) return;
    const what = reason === 'template' ? (s.id === 'title' ? 'title card' : s.template) : { zone: 'uncleared corner', look: 'look-judge step-aside', climax: 'climax', wide: 'wide shot', insert: 'insert' }[reason];
    counts.set(what, (counts.get(what) ?? 0) + 1);
  });
  return [...counts].map(([what, k]) => (what === 'climax' || what === 'title card' ? `the ${what}` : `${k} ${what}${k === 1 ? '' : what.endsWith('h') ? 'es' : 's'}`)).join(', ');
}

/** The render report's presenter section (AnimationPresenterReport): the tally of the spec's windows, the runs, the time away by reason, the overlaps. */
export function presenterReport(
  plan: Pick<NarratorPlan, 'windows' | 'runs' | 'away'>,
  narrator: Pick<ChannelNarrator, 'targetCoverage' | 'minCoverage'>,
  durationMs: number,
  overlaps: number,
  mouthOff: number | null = null,
  modes?: ModeTally,
  emptyShots?: NonNullable<AnimationPresenterReport['emptyShots']>,
): AnimationPresenterReport {
  const t = narratorTally(plan.windows, durationMs);
  return {
    coverage: Math.round(t.coverage * 10000) / 10000,
    target: narrator.targetCoverage,
    min: narrator.minCoverage,
    onMs: Math.round(t.onMs),
    awayMs: Math.round(t.awayMs),
    longestAwayMs: Math.round(t.longestAwayMs),
    windows: plan.runs,
    away: plan.away,
    overlaps,
    mouthOffFrames: mouthOff,
    ...(modes ? { modes } : {}),
    ...(emptyShots ? { emptyShots } : {}),
  };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The render's 'presenter' check: ok when he is on screen at least the profile's floor and his corner met nothing. */
export function presenterCheck(r: AnimationPresenterReport, scenes: readonly NarratorScene[], plan: Pick<NarratorPlan, 'states'>, modes?: ChannelNarratorModes): AnimationCheck {
  const ok = r.coverage >= r.min && r.overlaps === 0;
  const at = scenes.map((s, i) => (i === 0 ? 0 : narratorCutMs(scenes[i - 1]!, s)));
  at.push(r.onMs + r.awayMs);
  const tally = r.windows.length || r.onMs + r.awayMs > 0 ? narratorTally(r.windows.filter((w) => !w.reason), r.onMs + r.awayMs) : null;
  const longest = tally?.away.reduce((m, x) => (x.toMs - x.fromMs > m.toMs - m.fromMs ? x : m), { fromMs: 0, toMs: 0 });
  const what = longest && longest.toMs > longest.fromMs ? awayWhat(scenes, plan.states, at, longest) : '';
  // The shots left empty (KI-799), where there are any: how many he steps in to present.
  const e = r.emptyShots;
  const empty = e?.shots ? `; ${e.shots} shot(s) left empty (nobody and nothing of the story in the picture), ${e.presented} presented by him` : '';
  const detail = `on screen ${pct(r.coverage)} of the story (target ${pct(r.target)}, floor ${pct(r.min)}); ${r.longestAwayMs ? `longest away ${(r.longestAwayMs / 1000).toFixed(1)} s${what ? ` (${what})` : ''}` : 'never away'}; ${r.overlaps} overlap(s) of his corner${r.modes ? ' or a mode' : ''} with a face, a pop or a label`;
  if (!r.modes) return { name: 'presenter', ok, detail: detail + empty };
  // His modes (SW-042): a moment off its rules, or his art in the band or over the label, fails; a share or a count
  // outside the profile's aim is a warning in the detail.
  const m = r.modes;
  const modesOk = m.short === 0 && m.band === 0 && m.label === 0 && (m.atCut ?? 0) === 0;
  const warn: string[] = [];
  if (modes && m.presenter < modes.presenter.perStory.min) warn.push(`${m.presenter} presenter beat(s), under the ${modes.presenter.perStory.min} aimed for`);
  if (modes && m.shares.presenter < modes.shares.presenter.min) warn.push(`presenter beats ${pct(m.shares.presenter)} of the story, under ${pct(modes.shares.presenter.min)}`);
  const room = m.room ? `; room: staging ${m.room.staging}, camera ${m.room.camera}, none ${m.room.none}` : '';
  const modeDetail = `; modes: ${m.presenter} presenter beat(s) (${pct(m.shares.presenter)}), ${m.reactions} reaction(s), ${m.peeks ?? 0} peek(s), ${m.actions ?? 0} action(s)${room}; ${m.band} frame(s) in the captions' band, ${m.label} over the label, ${m.short} moment(s) off their rules, ${m.atCut ?? 0} move(s) at a cut${warn.length ? `; warning: ${warn.join('; ')}` : ''}`;
  return { name: 'presenter', ok: ok && modesOk, detail: detail + modeDetail + empty };
}

// ── The whole narrator of a build ────────────────────────────────────────────

/** The settles' times (ms, strictly increasing, at most maxBeats): where each sentence that ends with a mark ends. */
export const sentenceEnds = (sentences: readonly SpecSentence[]): number[] =>
  [...new Set(sentences.filter((x) => x.mark !== null).map((x) => Math.round(x.endMs)))].sort((x, y) => x - y).slice(0, NARRATOR_LIMITS.maxBeats);

export interface NarrateInput {
  /** The built scenes on the narration clock (buildScenes' final), their stills and report rows (changed in place where a corner was cleared). */
  final: readonly SpecScene[];
  stills: { id: string; longestStillMs: number; ok: boolean; fixed: boolean }[];
  reports: { id: string; notes: string[] }[];
  /** buildScenes' corners: each stage scene's params with the corner clear, or null where it cannot be cleared. */
  corners: ReadonlyMap<string, ClearedCorner>;
  /** buildScenes' asides: a scene as it is played where he steps aside for it, so that someone still here at its cut goes by his corner rather than vanish (KI-822), or someone back as it opens walks on by it rather than pop up again (KI-823). */
  asides?: ReadonlyMap<string, CornerAside>;
  /** The spec assembled from scenes, with or without the narrator. */
  assemble: (scenes: readonly SpecScene[], narrator?: RenderNarrator) => AssembledSpec;
  shots: NarratorPlanInput['shots'];
  narrator: ChannelNarrator;
  files: PresenterMascotFiles;
  /** Scenes the look judge found him in the way in. */
  look?: ReadonlySet<string>;
  /** buildScenes' maps: the stage scenes shown on a map (KI-891): one with nobody on it is his to present, as a shot left empty is. */
  maps?: ReadonlySet<string>;
  /** A set's picture → the mean luma of his corner in it (null: not measured). */
  lumas?: ReadonlyMap<string, number | null>;
  emotions?: readonly DeliveryEmotion[];
  /** The narration's words on the narration clock, as the script writes them: with narrator.motion 'living', his sentences (SW-031). */
  words?: readonly StageWord[];
  /** The narration's characters on the narration clock, where its voice timed them: with narrator.mouth 'lively', its bilabials close his mouth (SW-031). */
  characters?: NarrationCharacters | null;
  /** How long after its timings' clock the narration is heard (narrationLateMs): the lively mouth is timed on the sound. */
  narrationLateMs?: number;
  /** The narration metered on the video's clock (null: not metered, the mouth rests). */
  envelope: LoudnessEnvelope | null;
  maxHold: number;
  motion: StageMotion;
  aspect?: SpriteAspect;
  /** The sets' surfaces by background, as buildScenes has them (a presenter beat's staging puts a moved prop on one, SW-042); absent: the floor. */
  surfaces?: ReadonlyMap<string, SetSurfaces | null>;
  /** The sprites of the large objects (PILOT-FIX-5a), as buildScenes has them: a presenter beat's staging moves one along the floor. */
  large?: ReadonlySet<string>;
  /** The guide's caption look (visual.captionLook, SW-041): his modes keep clear of its block whether the captions are on this spec or burned over the episode's cut. */
  captionLook?: CaptionLook | null;
  /** His drawing and the sets' pictures (KI-743): with them, the cameras and his corner are moved a little to keep the sets' lines off his antennae and head (lines.ts). */
  lines?: LinesInput | null;
  /**
   * The scenes built again with the room each presenter beat needs kept clear, by the id of the scene it is in, through
   * the beat's visit to its place (buildScenes' rooms, KI-760). Absent: a beat's shot is staged on its own.
   */
  rebuild?: (rooms: ReadonlyMap<string, NarratorBox>) => { final: readonly SpecScene[]; stills: NarrateInput['stills']; reports: NarrateInput['reports']; corners?: ReadonlyMap<string, ClearedCorner>; asides?: ReadonlyMap<string, CornerAside> };
  /**
   * The scene builder's join of a cut (build.ts joinCut). With it, a cut within one place beside a shot whose camera was
   * eased for a presenter beat is joined again (KI-800, joinRoomCut). Absent: such a cut stays as the room leaves it.
   */
  join?: typeof joinCut;
}

export interface Narrated {
  /** The scenes as rendered: those he is on screen in staged with his corner clear. */
  final: SpecScene[];
  assembled: AssembledSpec;
  plan: NarratorPlan;
  report: AnimationPresenterReport;
  check: AnimationCheck;
  /** The mouth levels the spec carries (one a frame). */
  mouth: Uint8Array;
  notes: string[];
  /** His modes as planned (SW-042), when the profile has them. */
  modes?: ModePlan;
  /** The sets' lines kept off him (KI-743), where the check ran: the frames scored, the shots whose camera moved, his places, the score over its limits before and after the cameras. */
  lines?: { scored: number; cameras: number; places: number; before: number; after: number; held: number };
  /** The scenes of his presenter beats whose room was kept clear through the beat's visit to its place (KI-760, with `rebuild`). */
  rooms?: string[];
}

/** How many times the scenes are built again for his presenter beats' rooms (a beat the plan over the rebuilt scenes puts elsewhere). */
const ROOM_REBUILDS = 2;

/**
 * The spec with its narrator (narrateOnce). With `rebuild` (KI-760): where a presenter beat's shot had to be staged on
 * its own to make room for him (presenterRoom moved something in it), that shot's people and camera jumped at its cuts
 * to the shots of the same place around it. So he is planned once over copies of the rows (the sets' lines left out,
 * which only move cameras after the beats), the scenes are built again with each such beat's room kept clear through
 * its visit to the place, and he is planned again over them, where the beat's room is already clear. The scenes built
 * again are kept only where every shot he was on screen in still has his corner clear.
 */
export function narrate(a: NarrateInput): Narrated {
  let input = a;
  const rooms = new Map<string, NarratorBox>();
  for (let round = 0; a.rebuild && a.narrator.modes && round < ROOM_REBUILDS; round++) {
    const dry = narrateOnce({ ...input, stills: input.stills.map((x) => ({ ...x })), reports: input.reports.map((r) => ({ ...r, notes: [...r.notes] })), lines: null });
    const more = [...(dry.narrated.modes?.params ?? [])].filter(([id, r]) => r.how === 'staging' && r.notes.length > 0 && !rooms.has(id)).map(([id]) => id);
    if (!more.length) break;
    const next = new Map([...rooms, ...more.map((id) => [id, PRESENTER_ROOM] as const)]);
    const built = a.rebuild(next);
    const cleared = (id: string) => built.corners?.get(id)?.cleared ?? false;
    if (![...dry.on].filter((id) => input.corners.get(id)?.cleared).every(cleared)) break;
    for (const [id, room] of next) rooms.set(id, room);
    input = { ...input, final: built.final, corners: built.corners ?? new Map(), asides: built.asides ?? new Map(), stills: built.stills, reports: built.reports };
  }
  if (input !== a) {
    // The rows and stills are the caller's (the render's report): the rebuilt ones in their place.
    a.stills.splice(0, a.stills.length, ...input.stills);
    a.reports.splice(0, a.reports.length, ...input.reports);
    input = { ...input, stills: a.stills, reports: a.reports };
  }
  const { narrated } = narrateOnce(input);
  if (!rooms.size) return narrated;
  narrated.notes.push(`the narrator's room for his presenter beat in ${[...rooms.keys()].join(', ')} kept clear through the shots of its place before it (KI-760)`);
  return { ...narrated, rooms: [...rooms.keys()] };
}

/**
 * The spec with its narrator: his windows planned over the assembled scenes, the scenes he is on screen in staged
 * with his corner clear, his track and mouth, the spec assembled again with spec.narrator; then the overlaps, the
 * report's presenter section and the 'presenter' check. With it, the scenes he is on screen in.
 */
function narrateOnce(a: NarrateInput): { narrated: Narrated; on: ReadonlySet<string> } {
  const first = a.assemble(a.final);
  const living = a.narrator.motion === 'living';
  const { spec } = first;
  // His modes (SW-042) are the 16:9 frame's: a portrait layout keeps him in its own corner (KI-536).
  const M = spec.layout ? undefined : a.narrator.modes;
  // Living (SW-031) and the modes: the narration's sentences on the video's timeline, from the words as the captions show them.
  const lineWords = living || M ? timelineCaptionWords(a.words ?? [], first.offsetMs, spec.durationMs) : [];
  const sentences = living || M ? sentencesOf(lineWords) : [];
  const blocked = new Set([...a.corners].filter(([, c]) => !c.cleared).map(([id]) => id));
  const paramsOf = new Map(a.final.map((s) => [s.id, s.params]));
  // The shots left empty (KI-799: a place with nobody and nothing of the story in it): his to present.
  const empty = new Set(
    a.final
      .filter((s) => {
        const p = s.template === 'stage' ? RenderStageParams.safeParse(s.params) : null;
        return !!p?.success && leftEmpty(p.data, s.endMs - s.startMs);
      })
      .map((s) => s.id),
  );
  // And the maps with nobody on them (KI-891: MAP-2 leaves people off a map): his to present, as a presenter shows a map.
  const maps = bareMaps(a.final, a.maps);
  const his = new Set([...empty, ...maps]);
  const plan = planNarrator({
    scenes: spec.scenes,
    durationMs: spec.durationMs,
    shots: a.shots,
    narrator: a.narrator,
    blocked,
    ...(a.look ? { look: a.look } : {}),
    halo: (id) => {
      const c = a.corners.get(id);
      const p = RenderStageParams.safeParse(c?.cleared ? c.params : paramsOf.get(id));
      return p.success && sceneHalo(p.data, a.lumas ?? new Map());
    },
    ...(a.emotions ? { emotions: a.emotions } : {}),
    ...(living ? { sentences } : {}),
    empty: his,
    ...(a.asides?.size ? { leave: new Set(a.asides.keys()) } : {}),
  });
  const on = new Set(spec.scenes.filter((_, i) => plan.states[i] === null).map((s) => s.id));
  // Whom a scene he steps aside for has stay through it are there as the next scene opens (KI-822, CornerAside.next).
  const carried = new Map([...(a.asides ?? [])].flatMap(([id, x]) => (x.next && !on.has(id) ? [[x.next.id, x.next] as const] : [])));
  // Where he stays on for a scene he could step aside for, the place's next scene whose cut into it dips (KI-884).
  const dipsInto = new Map([...(a.asides ?? [])].flatMap(([id, x]) => (x.stay?.dipsNext && on.has(id) && !a.corners.get(id)?.changed ? [[x.stay.dipsNext, id] as const] : [])));
  const notes: string[] = [];
  const played = a.final.map((s) => {
    const c = a.corners.get(s.id);
    const row = a.reports.find((r) => r.id === s.id);
    const i = spec.scenes.findIndex((x) => x.id === s.id);
    const reason = i >= 0 ? plan.states[i] : null;
    const hold = plan.held.find((h) => h.sceneId === s.id);
    const aside = a.asides?.get(s.id);
    if (hold && reason !== null) row?.notes.push(`the narrator stays aside to the change of place: he steps aside for ${hold.for} (${hold.reason}), and one shot away between two of its place reads as him missing (KI-757)`);
    else if (reason === 'zone') row?.notes.push(`the narrator steps aside: ${aside && c?.cleared ? aside.why : c?.notes.join('; ') || 'his corner could not be cleared'}`);
    else if (reason === 'look') row?.notes.push('the narrator steps aside: the look judge found him in the way');
    else if (reason && reason !== 'template') row?.notes.push(`the narrator steps aside (${reason}): the shot plays full frame`);
    if (plan.blinks.includes(s.id)) row?.notes.push(`the narrator steps aside for this one shot of its place: held to a change of place he would be away longer than ${a.narrator.maxAwayMs / 1000} s (KI-757)`);
    const carry = carried.get(s.id);
    if (carry) {
      row?.notes.push(carry.note);
      const still = a.stills.find((x) => x.id === s.id);
      if (still) {
        const longest = longestStillMs(carry.params, s.endMs - s.startMs, a.motion);
        Object.assign(still, { longestStillMs: longest, ok: longest <= a.maxHold });
      }
      return { ...s, params: carry.params };
    }
    // Away from it, whoever had no way off clear of his corner goes by it (or stays in it) rather than vanish at the cut
    // (KI-822), and whoever had no way back on clear of it walks on by it rather than pop up again (KI-823): the notes
    // saying otherwise give way to the aside's, where the first of them stood.
    if (!on.has(s.id) && aside) {
      if (row) {
        const k = row.notes.findIndex((x) => aside.replaces.includes(x));
        const kept = row.notes.filter((x) => !aside.replaces.includes(x));
        kept.splice(k >= 0 ? k : kept.length, 0, ...aside.notes);
        row.notes.splice(0, row.notes.length, ...kept);
      }
      const still = a.stills.find((x) => x.id === s.id);
      if (still) {
        const longest = longestStillMs(aside.params, s.endMs - s.startMs, a.motion);
        Object.assign(still, { longestStillMs: longest, ok: longest <= a.maxHold });
      }
      return { ...s, params: aside.params };
    }
    // On for it all the same (KI-884): whoever new to the place with no way on clear of his corner is there from the
    // first frame, the cut into it dipping through black, and whoever with no way off clear of it stays to its end (the
    // cut into the place's next scene dipping so, below): the notes saying they pop up or shrink away give way to its
    // own.
    if (on.has(s.id) && aside?.stay && !c?.changed) {
      const stay = aside.stay;
      if (row) {
        const k = row.notes.findIndex((x) => stay.replaces.includes(x));
        const kept = row.notes.filter((x) => !stay.replaces.includes(x));
        kept.splice(k >= 0 ? k : kept.length, 0, ...stay.notes);
        row.notes.splice(0, row.notes.length, ...kept);
      }
      const still = a.stills.find((x) => x.id === s.id);
      if (still) {
        const longest = longestStillMs(stay.params, s.endMs - s.startMs, a.motion);
        Object.assign(still, { longestStillMs: longest, ok: longest <= a.maxHold });
      }
      return { ...s, params: stay.params, ...(stay.dips ? { transitionIn: 'dip' as const } : {}) };
    }
    if (!on.has(s.id) || !c?.cleared || !c.changed) return s;
    row?.notes.push(...c.notes);
    const still = a.stills.find((x) => x.id === s.id);
    if (still) {
      const longest = longestStillMs(c.params, s.endMs - s.startMs, a.motion);
      Object.assign(still, { longestStillMs: longest, ok: longest <= a.maxHold });
    }
    return { ...s, params: c.params };
  });
  const scenes = played.map((s) => {
    const from = dipsInto.get(s.id);
    if (!from || s.transitionIn === 'dip') return s;
    a.reports.find((r) => r.id === s.id)?.notes.push(`the cut into it dips through black, a move in time: someone in ${from} with no other way off clear of the narrator's corner stays to its end, he on there (KI-884)`);
    return { ...s, transitionIn: 'dip' as const };
  });
  // His modes (SW-042): planned over the scenes as staged for his corner; a presenter beat's shot staged (or its camera
  // eased) to make room for him, and the track holding each moment's and each action's pose.
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const cornerZone = narratorZone(a.narrator, spec.width / spec.height).reserved;
  // The band of the captions over him: the channel's caption look's block, drawn on this spec or burned over the
  // episode's cut later (a story inside an episode has none on its spec), else the spec's own.
  const band = a.captionLook ? captionBandFor(a.captionLook) : captionBandOf(spec);
  const modePlan = M
    ? planModes({
        modes: M,
        plan,
        scenes: spec.scenes.map((s) => ({ ...s, params: byId.get(s.id)?.params ?? s.params })),
        shots: a.shots,
        sentences: modeSentences(sentences, lineWords),
        size: a.narrator,
        width: spec.width,
        height: spec.height,
        fps: spec.fps,
        durationMs: spec.durationMs,
        ...(a.aspect ? { aspect: a.aspect } : {}),
        motion: a.motion,
        band,
        empty: his,
        ...(maps.size ? { maps } : {}),
        ...(a.join
          ? { join: ((x, y, o) => a.join!(x, y, { ...o, band: a.captionLook ? captionBandFor(a.captionLook) : null, maxHold: a.maxHold, motion: a.motion, ...(a.aspect ? { aspect: a.aspect } : {}), ...(a.large ? { large: a.large } : {}) })) satisfies RoomCutJoin }
          : {}),
        room: (i, fromMs, toMs, current) => {
          const s = spec.scenes[i]!;
          const p = current ? ({ success: true, data: current } as const) : RenderStageParams.safeParse(byId.get(s.id)?.params ?? s.params);
          // A prop moved right of his room is set down clear of the captions too (KI-739), where the channel's look burns them.
          // Nothing left barely in the frame that was not (KI-750): its set's things as the scenes' edges were kept.
          return p.success ? presenterRoom(p.data, s.endMs - s.startMs, fromMs, toMs, cornerZone, { fps: spec.fps, ...(a.aspect ? { aspect: a.aspect } : {}), surfaces: surfacesAt(a.surfaces, p.data.set), ...(a.large ? { large: a.large } : {}), room: M.presenter.room, ...(a.captionLook ? { band: captionBandFor(a.captionLook) } : {}), things: setThings(a.surfaces?.get(p.data.set.background ?? '')), motion: a.motion }) : null;
        },
      })
    : null;
  const staged = modePlan
    ? scenes.map((s) => {
        const room = modePlan.params.get(s.id);
        if (!room) return s;
        const row = a.reports.find((r) => r.id === s.id);
        row?.notes.push(...room.notes, ...(room.joins ?? []));
        const still = a.stills.find((x) => x.id === s.id);
        if (still) {
          const longest = longestStillMs(room.params, s.endMs - s.startMs, a.motion);
          Object.assign(still, { longestStillMs: longest, ok: longest <= a.maxHold });
        }
        return { ...s, params: room.params };
      })
    : scenes;
  if (modePlan) notes.push(...modePlan.notes);
  // Each shot left empty says so on its row, and whether he presents it (KI-799).
  const presented = new Set(modePlan?.presented ?? []);
  for (const id of empty) a.reports.find((r) => r.id === id)?.notes.push(presented.has(id) ? 'left with nobody and nothing of the story in the picture: the narrator steps in large to present it (KI-799)' : 'left with nobody and nothing of the story in the picture, and the narrator does not present it (KI-799)');
  // Each map with nobody on it too (KI-891).
  for (const id of maps) if (!empty.has(id)) a.reports.find((r) => r.id === id)?.notes.push(presented.has(id) ? BARE_MAP_NOTE.presented : BARE_MAP_NOTE.not);
  // Lively (SW-031): the syllabic rule, with the characters on the video's clock, timed on the narration as heard.
  const lively: LivelyMouth | undefined = a.narrator.mouth === 'lively' ? { characters: a.characters ?? null, offsetMs: first.offsetMs, lateMs: a.narrationLateMs ?? 0 } : undefined;
  const levels = narratorMouth(a.envelope, first.timelineWords, specFrames(spec), lively);
  const windows = plan.windows.map(({ scenes: _s, ...w }) => w);
  const narrator: RenderNarrator = {
    files: a.files,
    height: a.narrator.height,
    // Bigger and a bit off the screen (SW-031): the profile's scale and bleed, when it has them.
    ...(a.narrator.scale !== undefined ? { scale: a.narrator.scale } : {}),
    ...(a.narrator.bleed ? { bleed: a.narrator.bleed } : {}),
    windows,
    track: modePlan?.track ?? plan.track,
    mouth: { levels: encodeMouthLevels(levels) },
    // Living (SW-031): where each sentence ends, he settles.
    ...(living ? { motion: { sentenceEndsMs: sentenceEnds(sentences) } } : {}),
    ...(modePlan ? { modes: modePlan.modes } : {}),
  };
  let assembled = a.assemble(staged, narrator);
  // The sets' lines kept off him (KI-743): a few runs of shots' cameras moved a little, then his corner, shot by shot.
  let final = staged;
  let lines: Narrated['lines'];
  if (a.lines && !spec.layout && windows.length) {
    // None of its moves leaves a thing of a set or a prop at rest barely in the frame that was not (KI-750, edges.ts).
    const moved = keepLinesOff(assembled.spec, a.lines, { band, ...(a.aspect ? { aspect: a.aspect } : {}), things: (p) => setThings(a.surfaces?.get(p.set.background ?? '')) });
    for (const [id, ns] of moved.notes) a.reports.find((r) => r.id === id)?.notes.push(...ns);
    if (moved.cameras.size || moved.places.length) {
      final = staged.map((s) => {
        const keys = moved.cameras.get(s.id);
        const p = keys ? RenderStageParams.safeParse(s.params) : null;
        return p?.success ? { ...s, params: { ...p.data, camera: { ...p.data.camera, keys } } } : s;
      });
      if (moved.places.length) narrator.places = moved.places;
      assembled = a.assemble(final, narrator);
    }
    lines = { scored: moved.scored, cameras: moved.cameras.size, places: moved.places.length, before: Math.round(moved.before * 10) / 10, after: Math.round(moved.after * 10) / 10, held: moved.held };
    if (moved.scored) notes.push(`the sets' lines kept off the narrator (KI-743): ${moved.scored} frames scored; ${moved.cameras.size} shots' cameras moved (the score over its limits ${Math.round(moved.before)} → ${Math.round(moved.after)}); ${moved.places.length ? `he stands in ${moved.places.length} places in his corner` : 'his corner unmoved'}, and keeps his place at the ${moved.held} cut(s) he stands still at either side (KI-831)`);
  }
  const corner = narratorZone(a.narrator, assembled.spec.width / assembled.spec.height).reserved;
  // His corner's frames, and each mode's own (KI-534).
  const overlaps =
    narratorOverlaps(assembled.spec.scenes, windows, corner, assembled.spec.fps, a.aspect, a.motion) +
    (modePlan ? modeOverlaps(assembled.spec.scenes, modePlan.frames, assembled.spec.width, assembled.spec.height, assembled.spec.fps, narrator.track, a.aspect, a.motion) : 0);
  const report = presenterReport(plan, a.narrator, assembled.spec.durationMs, overlaps, mouthOffFrames(levels, windows, assembled.timelineWords, assembled.spec.fps), modePlan?.tally, { shots: empty.size, presented: [...empty].filter((id) => presented.has(id)).length });
  const check = presenterCheck(report, assembled.spec.scenes, plan, M);
  if (plan.taken.length) notes.push(`the narrator steps aside for ${plan.taken.map((t) => `${t.sceneId} (${t.reason})`).join(', ')} to land near his target of ${pct(a.narrator.targetCoverage)}`);
  return { narrated: { final, assembled, plan: modePlan ? { ...plan, track: modePlan.track } : plan, report, check, mouth: levels, notes, ...(modePlan ? { modes: modePlan } : {}), ...(lines ? { lines } : {}) }, on };
}
