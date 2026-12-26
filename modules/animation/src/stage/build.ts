import { RENDER_LIMITS, RenderStageParams, TRANSITION_MS, narratorZone, stageIssues, type AnimationRenderReport, type NarratorBleed, type NarratorBox, type StageActor, type StageCameraKey, type StageMotion, type StageProp } from '@docengine/core';
import { STAGE_MOTION, cameraAt, longestStillMs, msToFrame, type CameraPose } from '@docengine/render';
import { arrivals } from './arrivals.ts';
import { closeUps, type CloseUpLook, type FillOf, type HeardWord } from './closeups.ts';
import { clearedOut, dangerAsBuilt, dangerSafe, walksPastDanger, dangerZones, facingDanger, handlerByName, handlersPlanned, keptBackAsBuilt, waryAsBuilt, waryPick, waryStandIns, type SceneDanger, type WaryOpts } from './danger.ts';
import { breaths, moveSize, moveSpan, openingKeepsPace, paceFaults, paceMs, steadyCamera, wobbles, type PaceLeft } from './camera-pace.ts';
import { captionHits, clearCaptionBand } from './captions.ts';
import { facesClear, peopleRank, rankLess, underMoments } from './captions-camera.ts';
import { MAX_CUTAWAYS, MOVE_MIN, backAtCuts, lastShotsOf, newAtCuts, popsAway, popsIn } from './continuity.ts';
import { keepEdges, setThings } from './edges.ts';
import { aloftAt, flightsDecided, flightsKept, flightsWholeAt, flyProps, landingsOf, loseFlights, pulledBack, stagesFlight, staysDown, wideForFlight, type Flight, type FlightWas, type FlightsLost } from './flight.ts';
import { floorNamed, onFloor, restsInPicture, surfacesAt } from './floors.ts';
import { FRAMING_CUT, continuousFraming, framingAfter, openingsFolded, plainChange, type LastFraming } from './framing.ts';
import { ensureMotion, finalizeStage, heldWorseAt, keepActorsInFrame, poseShift, withSets, type SpriteAspect } from './motion.ts';
import { posesAtCuts, posesHeld, sameHands } from './pose-pace.ts';
import { markHeld, thingName } from './framed.ts';
import { clearNarratorZone, cornerFrames, walkCornerFrames, walksPastCorner, type ClearedCorner, type CornerAside } from './narrator.ts';
import { SEATED_POSE, alreadyHere, blockingAfter, copiesNew, faceTheAction, facedInTheEnd, facingAfter, facingThings, heldAtCut, keepBlocking, keepFacing, keepPosing, keepSizes, leaveAfterCut, leaveBeforeCut, movedHere, personOf, personOfSprite, posesAhead, posingAfter, sizingAfter, standWhereNeeded, standingAfter, standingByPlaceAfter, standingIn, paintedVehicles, vehicleInPicture, vehiclesThatFit, noPopAways, noPopIns, passedAcross, walkBackOn, walkOffSides, waysClear, type Blocking, type ComeOnOpts, type Facing, type PlacesOf, type Posing, type Sizing, type Spots, type FacedThings, type StandingByPlace, type Toward } from './places.ts';
import { placeOfSet } from './place.ts';
import type { PlannedScene } from './plan.ts';
import { basePathOf, headPlaceOf, withHeadsKept, withPoseScales, withoutOffModel, type HeadShape, type PoseHead } from './pose-scale.ts';
import { offTheMap } from './off-map.ts';
import { toSetScale, withMaps } from './set-scale.ts';
import { EDGE as STAND_EDGE, solidsAtFeet, spaceActors, spacingFaults, turnsKeptClear } from './spacing.ts';
import { HEAD_LINES, headsClear, keptForHeads, movesKept, personContact } from './heads.ts';
import type { EdgeField } from './tangents.ts';
import type { SpecScene } from './spec.ts';
import { topsOf } from './prop-tops.ts';
import { largeApart, largeClear, type LargeProps } from './scale.ts';
import { copiesApart } from './copies.ts';
import { seatedThrough, withSeats } from './seated.ts';
import { SAME_SPOT, holdsStanding, objectsBefore, objectsKept, objectsLeft, restedWhereBuilt, restingBefore, stillThere, thingItself, turnedTo, type Away, type LeftObject } from './prop-cuts.ts';
import { FLOOR_Y, FRAME_ASPECT, flies, picturesIn } from './rules.ts';
import { PEOPLE_MIN_SHARE, presentShare } from './staging.ts';
import { lightsKept } from './light.ts';
import { thinkersOf, thoughtsFollow } from './thoughts.ts';
import { GLIDE_NOTE, posesDrawn, standingPose, stillWhenStanding, walkFor, walksAcross, walksInStride, walksOnAndOff, whoOf } from './walking.ts';
import { leftOutOfReach, walksToTake } from './reach.ts';
import { needOfPath } from './types.ts';
import { facedAfter, groundProps, keepInPlace, keptTogether, ontoCarried, placedAfter, propIssues, restacked, settleProps, tablesOnce, withTops, type Ambient, type Faced, type Placed, type SetSurfaces, type Solid, type Stand } from './surfaces.ts';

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
 * - Where its set says where its people stand (the cut-out cartoon's reading,
 *   KI-694), the scene is laid on that floor at the set's own scale, the camera
 *   as much closer as the zoom allows (set-scale.ts), before anything else here:
 *   the spacing keeps its people on that stretch of floor.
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
 *   off before the cut (by the side with fewer people in the way where everyone stands once spaced, KI-772), whoever
 *   is still there keeps their spot and the way they face (the newcomers make room), and everyone faces the action,
 *   turning round where that changes (places.ts).
 * - With `large` (PILOT-FIX-5a), a vehicle or another large object stands on
 *   the floor all the way, behind the actors, under its own cap instead of the
 *   hand-held one; the narrator's corner moves it along the floor. With
 *   `spriteAspect` too, two large objects stand side by side, never in each
 *   other, the plan's last ones left out where the frame has no room (SYS-1).
 * - With `captions` (the band the channel's captions are burned over, KI-739),
 *   once the camera is final a prop under the band is set down where it is
 *   clear of it all through the shot (captions.ts), clear of the narrator's
 *   corner too where there is one; the corner's own staging does the same.
 *
 * Each step must leave a valid scene; one that would not is skipped for that
 * scene and noted (a camera key rounded 0.0001 past the set once failed a
 * whole video).
 *
 * With `narrator` (the channel's narrator on screen), each stage scene is
 * staged with his corner clear (KI-760): the spacing keeps people out of it
 * (as the choreographer is told), and once the camera is final the corner is
 * cleared of what is left (clearNarratorZone: props, pops, the camera eased),
 * before the place remembers where its people stood and where the camera
 * was, so the next shot of the place starts from the cleared one. Clearing it
 * later, only in the shots he is on screen in and each on its own, moved a
 * person or the camera at the cuts within a place. `corners` says, per stage
 * scene, whether the corner is clear: one it could not be cleared in keeps
 * its own staging, and he steps aside for it ('zone'). Without it nothing
 * here changes.
 *
 * With `rooms` (narrate's presenter beats, SW-042), the room a beat needs is
 * kept clear as well, in the beat's shot and in every shot of its visit to
 * the place before it (visitBoxes), the same way: the people spaced right of
 * it, then whatever still meets it moved, the camera eased. Staging the beat's
 * shot on its own, after the place had remembered it, moved its people and
 * its camera at the cuts on either side (KI-760). A shot the room cannot be
 * cleared in keeps his corner only, and says so.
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
  /**
   * With `narrator`: whether each stage scene's corner is clear (its final params, nothing left to move), or why it
   * cannot be (absent without one).
   */
  corners?: Map<string, ClearedCorner>;
  /**
   * With `narrator` (KI-822): each stage scene in which someone still here at a cut within one place vanishes at it for
   * want of a way off clear of his corner, as it is played where he steps aside for it (planNarrator's `leave`): the
   * same scene, with them going by his corner just after the cut.
   */
  asides?: Map<string, CornerAside>;
  /** What the build lost of the flights it was asked for (KI-802), by scene: those stood on the ground, and those left out. */
  flights: FlightsLost;
  /**
   * Each stage scene's dangers as built (THREAT-1, DANGER-2, KI-850), by its id: the plan's, with any carried into it
   * from an earlier shot of the place, and how many people the build kept back or made wary as well. Absent: none.
   */
  dangers?: Map<string, SceneDanger>;
  /**
   * The stage scenes shown on a set read as a map (MAP_STAND, withMaps), by id: their people are left off it (MAP-2,
   * off-map.ts), so one with nobody on it is the narrator's to present (KI-891, bareMaps). Absent: none.
   */
  maps?: Set<string>;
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
  /**
   * Background path → the colour of its picture's foot where it is plain (surfaces.ts footOf, KI-783); absent or null:
   * nothing is carried down under the picture.
   */
  feet?: ReadonlyMap<string, string | null>;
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
  /**
   * The channel's people rule (SW-031): its shots show the story's people for most of them. A danger's watchers are
   * then never all left out of a shot they alone fill (KI-887). Absent: no such rule.
   */
  people?: boolean;
  /** A sprite's width against its height by its path (absent or null: the standing figure's nominal shape). */
  spriteAspect?: SpriteAspect;
  /** A pose sprite's share of its actor's height (STAGE-1, pose-scale.ts; absent or undefined: the actor's height). */
  poseScale?: (sprite: string) => number | undefined;
  /** Where a pose sprite's head is across its picture (KI-735, pose-scale.ts; absent or undefined: the pose is drawn where its actor stands). */
  poseHead?: (sprite: string) => PoseHead | undefined;
  /**
   * How far a pose sprite's drawing departs from its person's base drawing (DANGER-2, KI-850, pose-scale.ts
   * outlinesApart; undefined: not measured). A pose drawn as the base drawing reads calm beside a danger, whatever its
   * name. Absent: poses are read by their names.
   */
  poseApart?: (sprite: string) => number | undefined;
  /**
   * Every drawing of each person the cast has, by the person's key (walking.ts drawingsOf), shown in the story or not:
   * one wary drawing of theirs the story does not show may stand in for a calm one beside a danger where it takes no
   * more room than theirs (DANGER-2, KI-850; never one off their model). Absent: only those the story shows.
   */
  drawings?: ReadonlyMap<string, readonly string[]>;
  /**
   * Whether a pose sprite is drawn off its person's model (KI-796, pose-scale.ts: a head far too large, or too small,
   * for its body). Such a drawing is not shown where another drawing of its person in the shot, on the model and
   * holding them the same way (standing, or seated or low), can stand in for it. Absent: every drawing is shown.
   */
  offModel?: (sprite: string) => boolean;
  /** A person's reference drawing where it is not their base drawing (KI-796, pose-scale.ts referenceOf), by any sprite of theirs; undefined: the base. */
  poseReference?: (sprite: string) => string | undefined;
  /**
   * Whether a pose sprite sits its person on a seat (SYS-1g: sitsOnASeat of the pose's words). With `places`, a person
   * who sits in a place sits in one drawing all through their visit to it, and pops on and off rather than standing up
   * (seated.ts); one who mostly stands there stands throughout. Absent: as before.
   */
  seated?: (sprite: string) => boolean;
  /**
   * Whether it is known which way a pose sprite looks as the stage draws it (KI-982: its check recorded it, heading.ts
   * facingKnown). With `places`, someone who looks at a thing or points to it is turned to it (KI-983) only in drawings
   * of which it is. The turn takes each to look right: story 1's man tapping at his phones is drawn looking left, with
   * no record of it, and was turned away from them. Absent: it is known of every drawing (a new story's are asked for
   * looking right).
   */
  facingKnown?: (sprite: string) => boolean;
  /** The plan's rooms and vehicles (CUT-2): vehicles only where they fit, people where they last stood in a place. Absent: as before. */
  places?: PlacesOf;
  /** The channel's narrator on screen: his height (the profile's), his scale and bleed when it has them (SW-031), and the frame's width over its height (default 16:9). */
  narrator?: { height: number; scale?: number | undefined; bleed?: NarratorBleed | undefined; aspect?: number };
  /** The band the channel's captions are burned over (its caption look's block, KI-739); absent or null: no props are moved for it. */
  captions?: NarratorBox | null;
  /** With `narrator`: the room each of his presenter beats needs, by the id of the stage scene it is in (KI-760); absent: none. */
  rooms?: ReadonlyMap<string, NarratorBox>;
  /**
   * What the render knows of flight (KI-802, flight.ts): which props are aircraft, each set's open sky, which way a
   * drawing faces. With it an aircraft staged in the air flies in its set's sky; absent (every other look), whatever
   * was staged in the air is set back on the ground.
   */
  flight?: Flight;
  /**
   * The sets' painted lines and each drawing's head (KI-829, heads.ts): with `places`, someone new to a place whose head
   * is on its set's lines stands a little aside, off them. Absent: no one is moved for them.
   */
  heads?: { field: (background: string) => EdgeField | undefined; shape: (sprite: string) => HeadShape | undefined };
  /**
   * The large things each scene is about, by its id (FRAME-1, KI-837, framed.ts thingsAbout): the drawings of what its
   * shot's words name. The camera holds each standing on stage whole, as it holds its people. Absent: none is held.
   */
  about?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * The words heard over each scene, by its id (CLOSE-1, KI-846, closeups.ts heardOver), and the channel's colours a
   * close-up is drawn in: the first small thing a shot names that is too small to read gets a ring and a close-up
   * circle showing it large; `fill`, what each prop's picture draws, so a prop is in its way by that, not its rectangle
   * (CLOSE-2, KI-847); `sentences`, those heard over each scene (aboard.ts sentencesOver), so a thing they put inside a
   * vehicle the shot stages is shown there, not beside it (INSIDE-1, KI-848). Absent: none.
   */
  closeUps?: { heard: ReadonlyMap<string, readonly HeardWord[]>; look: CloseUpLook; fill?: FillOf | undefined; sentences?: ReadonlyMap<string, readonly string[]> | undefined };
  /**
   * The sentences heard over each scene, by its id (aboard.ts sentencesOver): the clock times they name light one
   * moment of the story alike across places (KI-778, light.ts). Absent: none is read.
   */
  sentences?: ReadonlyMap<string, readonly string[]>;
}, facesOff?: FacesOff): BuiltScenes {
  // Faces above the captions never cost a person popping up from nothing or shrinking away to nothing (KI-894, second
  // step). Once the camera pass has re-framed a shot, a later step that lets someone with no way off stay to the shot's
  // end, or be there from its first frame (KI-884, KI-827, KI-828), can refuse: staying would put them back under the
  // captions. They then blink in or out, which is the worse fault of the two. So the story is never worse in that for
  // the pass, by construction. It is built as ever, and where the pass kept no re-framing, or no one pops in it at all,
  // that is the story: nothing more is built. Otherwise it is built once more without the pass (`facesOff` 'all') and
  // the two are compared by who pops up or shrinks away in each shot, as the continuity check reports them (popsShown):
  // in the story as built, and as it is played where the narrator steps aside for a shot or stays on for it all the
  // same (the build's asides), for the pass can cost such a play of a shot and leave the shot as built untouched.
  // Where the story with the pass has one the story without it lacks, the pass gives way and the story is built again,
  // and compared again: up to GIVE_WAY_ROUNDS times, and then, or with no re-framing of that shot's place left to give
  // way, the story without the pass is the one shown. So no rule for where it gives way is trusted: only a build seen
  // to have no such pop is ever returned. Each shot the pass gave way in says so.
  // With `facesOff` (tests only) the story is built once as told, unguarded.
  if (facesOff !== undefined) return storyBuilt(a, facesOff).built;
  const first = storyBuilt(a, NO_SHOTS);
  if (!first.refaced.size) return first.built;
  const headAt = a.poseHead ? headPlaceOf(a.poseHead) : undefined;
  const shown = (b: BuiltScenes, plays: readonly string[]) => popsShown(b, plays, headAt, a.seated);
  let cur = first;
  if (!shown(first.built, playsOf(first.built)).size) return first.built;
  const plain = storyBuilt(a, 'all');
  const said = (f: { up: string[]; away: string[] }) => [...(f.up.length ? [`pop up from nothing in ${f.up.join(', ')}`] : []), ...(f.away.length ? [`shrink away to nothing in ${f.away.join(', ')}`] : [])].join(' and someone ');
  // The shots the pass gave way in, each with its note, and every shot some build of the story had re-framed.
  const gave = new Map<string, string>();
  const tried = new Set(first.refaced);
  // The places whose own popping shots have given way already.
  const narrowed = new Set<string>();
  const noted = (b: BuiltScenes): BuiltScenes => {
    for (const [id, note] of gave) b.reports.find((r) => r.id === id)?.notes.push(note);
    return b;
  };
  for (let round = 0; ; round++) {
    // Who pops in this build more often than in the story without the pass: by place, the shots they pop up in and
    // those they shrink away in.
    const plays = playsOf(cur.built, plain.built);
    const without = shown(plain.built, plays);
    const fresh = new Map<string, { up: string[]; away: string[] }>();
    for (const [key, p] of shown(cur.built, plays)) {
      if (p.n <= (without.get(key)?.n ?? 0)) continue;
      const place = placeIn(cur.built, p.id);
      const at = fresh.get(place) ?? { up: [], away: [] };
      const ids = p.away ? at.away : at.up;
      if (!ids.includes(p.id)) ids.push(p.id);
      fresh.set(place, at);
    }
    if (!fresh.size) return noted(cur.built);
    // Where it gives way: the first time a place has such a pop, in the shots they pop in that the pass re-framed (the
    // step that would have kept them there refused for that shot's own framing: one shot's faces for one pop); the
    // next time, or where it re-framed none of those, in every shot of the place it re-framed (a re-framing carries on
    // into the shots cut to after it and moves the end of the shot cut from, so any of the place's can be the cause).
    const more = new Map<string, string>();
    for (const [place, f] of round < GIVE_WAY_ROUNDS ? fresh : []) {
      const left = [...cur.refaced].filter((id) => !gave.has(id) && placeIn(cur.built, id) === place);
      const own = narrowed.has(place) ? [] : left.filter((id) => f.up.includes(id) || f.away.includes(id));
      narrowed.add(place);
      // A shot that gives way for a pop of its own says so. Where every re-framing of the place gives way, which of
      // them would have cost the person is not known, and each says that.
      for (const id of own.length ? own : left) more.set(id, own.length ? `re-framing for the captions left out: it would have had someone ${said(f)} (KI-739, KI-894)` : `re-framing for the captions left out: the re-framings of its place together would have had someone ${said(f)}, and which of them would is not known (KI-739, KI-894)`);
    }
    if (!more.size) {
      // No build kept a re-framing without it: the story without the pass, every shot a build had re-framed saying so.
      const all = { up: [...fresh.values()].flatMap((f) => f.up), away: [...fresh.values()].flatMap((f) => f.away) };
      for (const id of tried) gave.set(id, `re-framing for the captions left out: the story would still have had someone ${said(all)}, so none is kept in it (KI-739, KI-894)`);
      return noted(plain.built);
    }
    for (const [id, note] of more) gave.set(id, note);
    cur = storyBuilt(a, new Set(gave.keys()));
    for (const id of cur.refaced) tried.add(id);
  }
}

/**
 * The shots a story is built in without the camera's captions pass (KI-894), by their ids; 'all': every shot. Internal
 * to the build (the whole-story guard's own builds in buildScenes, and its tests): not a setting, and no part of any
 * stored config or contract.
 */
export type FacesOff = ReadonlySet<string> | 'all';
const NO_SHOTS: ReadonlySet<string> = new Set();

/**
 * How many times at most the captions pass gives way and the story is built again (KI-894) before the story without
 * the pass is the one shown: once in the shots that had someone pop, once more in every shot of their place.
 */
const GIVE_WAY_ROUNDS = 2;

/**
 * The shots any of these builds has another play of than the one built. Two builds are read over the plays of both:
 * one that lacks a play the other has shows that shot as built, and that is what its play is held against.
 */
const playsOf = (...bs: BuiltScenes[]) => [...new Set(bs.flatMap((b) => [...(b.asides?.keys() ?? [])]))];
/** A shot's place (its own id where its set shows none: it gives way alone). */
const placeIn = (b: BuiltScenes, id: string): string => ((x) => (x?.template === 'stage' ? placeOfSet((x.params as RenderStageParams).set) : null) ?? id)(b.final.find((s) => s.id === id));

/**
 * Who a viewer is shown popping up from nothing or shrinking away to nothing (KI-894), as the continuity check reports
 * them: its POP and its GONE (KI-827, KI-828), found by the check's own finders with the heads the render gives it
 * (popsIn, less whoever is back where they stood at the cut, who is the check's VANISH; popsAway). In the story as
 * built, and in each other way a viewer can be shown it (narrator.ts narrate, CornerAside): with the narrator away for
 * one of the shots `plays` names (the build's aside for it, the next shot as the aside carries into it), and with him
 * on for it all the same (its stay, the cuts it names dipping through black). A build with no such play of a shot
 * shows it as built, and is read so. By play, shot, way and person: the shot's id, whether they go away, and how many
 * times.
 */
function popsShown(b: BuiltScenes, plays: readonly string[], headAt: ReturnType<typeof headPlaceOf> | undefined, seated?: (sprite: string) => boolean): Map<string, { id: string; away: boolean; n: number }> {
  const out = new Map<string, { id: string; away: boolean; n: number }>();
  const found = (scenes: readonly SpecScene[]): { id: string; away: boolean; who: string | null }[] => {
    const at = (j: number, index: number, away: boolean) => ({ id: scenes[j]!.id, away, who: personOf((scenes[j]!.params as RenderStageParams).actors[index]!) });
    return [...[...popsIn(scenes, headAt)].flatMap(([j, ps]) => ps.filter((p) => !p.returning).map((p) => at(j, p.index, false))), ...[...popsAway(scenes, headAt, seated)].flatMap(([j, ws]) => ws.map((w) => at(j, w.index, true)))];
  };
  const built = found(b.final);
  const count = (play: string, pops: readonly { id: string; away: boolean; who: string | null }[]): void => {
    for (const p of pops) {
      const key = JSON.stringify([play, p.id, p.away, p.who]);
      out.set(key, { id: p.id, away: p.away, n: (out.get(key)?.n ?? 0) + 1 });
    }
  };
  count('', built);
  for (const id of plays) {
    const aside = b.asides?.get(id);
    const stay = aside?.stay;
    count(`away for ${id}`, aside ? found(b.final.map((s) => (s.id === id ? { ...s, params: aside.params } : s.id === aside.next?.id ? { ...s, params: aside.next.params } : s))) : built);
    count(`on for ${id}`, stay ? found(b.final.map((s) => (s.id === id ? { ...s, params: stay.params, ...(stay.dips ? { transitionIn: 'dip' as const } : {}) } : s.id === stay.dipsNext ? { ...s, transitionIn: 'dip' as const } : s))) : built);
  }
  return out;
}

/**
 * The story built once (buildScenes), the camera's captions pass left out of the shots `facesOff` names (KI-894), and
 * the shots whose re-framing for the captions any of its builds kept (`refaced`): with none, the story is the very one
 * built with the pass off everywhere, but for the pass's own notes.
 */
function storyBuilt(a: Parameters<typeof buildScenes>[0], facesOff: FacesOff): { built: BuiltScenes; refaced: Set<string> } {
  // With places, people stand from their first shot of a place where a later shot of it needs them (KI-774): the story
  // is built again with the spots the last build moved someone to at a cut within a place, as long as that moves people
  // less at those cuts, up to SPOT_PASSES builds. A spot found once is kept (the first shot to need it decides).
  // A map's people are drawn on it as small figures (KI-840): every step reads a map set as a map.
  const m = a.places?.maps?.size ? { ...a, surfaces: withMaps(a.surfaces, a.places.maps) } : a;
  let run = buildPass(m, new Map(), facesOff);
  const refaced = new Set(run.refaced);
  let spots: Spots = new Map();
  for (let pass = 1; pass < SPOT_PASSES && run.needs.size; pass++) {
    const more = new Map<string, Map<string, number>>([...spots].map(([place, need]) => [place, new Map(need)]));
    let added = 0;
    for (const [place, need] of run.needs) {
      const into = more.get(place) ?? new Map<string, number>();
      for (const [who, head] of need) {
        if (into.has(who)) continue;
        into.set(who, head);
        added += 1;
      }
      more.set(place, into);
    }
    if (!added) break;
    const next = buildPass(m, more, facesOff);
    for (const id of next.refaced) refaced.add(id);
    if (next.jumps >= run.jumps - 1e-9) break;
    spots = more;
    run = next;
  }
  // Whoever looks at a thing or points to it was faced to where it was staged, and the captions, the narrator's corner
  // or the place's next shot may have moved it to their other side since (KI-983): the story is built again with them
  // facing where it came to lie, as long as fewer of them then have it at their back (or as many do, and fewer face by
  // where it no longer lies). A place where that has someone pop up, shrink away or move at a cut, the worse faults,
  // keeps its people as they were.
  let told: Told = new Map();
  const keeps = new Set<string>();
  for (let pass = 0; pass < FACING_PASSES; pass++) {
    const wrong = () => [...run.told].filter(([id]) => !keeps.has(placeIn(run.built, id)));
    const facing = (): Told => new Map([...told, ...wrong()]);
    const again = () => {
      const next = buildPass(m, spots, facesOff, facing());
      for (const id of next.refaced) refaced.add(id);
      return next;
    };
    if (!wrong().length) break;
    let next = again();
    const costs = costlier(run, next, a);
    if (costs.size) {
      for (const place of costs) keeps.add(place);
      if (!wrong().length) break;
      next = again();
      if (costlier(run, next, a).size) break;
    }
    if (next.back > run.back || (next.back === run.back && next.astray >= run.astray)) break;
    told = facing();
    run = next;
  }
  return { built: seatsMarked(run.built, a.seated), refaced };
}

/** What one build of the story found (buildPass). */
type Pass = ReturnType<typeof buildPass>;

/**
 * The places where the story as built `now` has more people pop up from nothing or shrink away to nothing than as it
 * `was` (KI-894), or moves people at its cuts by more than the continuity check lets pass (KI-774).
 */
function costlier(was: Pass, now: Pass, a: Pick<Parameters<typeof buildScenes>[0], 'poseHead' | 'seated'>): Set<string> {
  const headAt = a.poseHead ? headPlaceOf(a.poseHead) : undefined;
  const plays = playsOf(was.built, now.built);
  const popsAt = (b: BuiltScenes) => {
    const out = new Map<string, number>();
    for (const p of popsShown(b, plays, headAt, a.seated).values()) out.set(placeIn(b, p.id), (out.get(placeIn(b, p.id)) ?? 0) + p.n);
    return out;
  };
  const more = (x: ReadonlyMap<string, number>, y: ReadonlyMap<string, number>, by: number) => [...y].flatMap(([place, n]) => (n - (x.get(place) ?? 0) > by ? [place] : []));
  return new Set([...more(popsAt(was.built), popsAt(now.built), 0), ...more(was.jumpsAt, now.jumpsAt, MOVE_MIN)]);
}

/**
 * A story as built, each pose drawn on a seat marked for the renderer (KI-983, withSeats), in every play of a shot.
 * Last of all: the steps before it make poses of their own, and tell a changed person by the object they are.
 */
function seatsMarked(b: BuiltScenes, seated: ((sprite: string) => boolean) | undefined): BuiltScenes {
  if (!seated) return b;
  // A shot's params are held in several places at once (its corner's too): each stays one object.
  const done = new Map<RenderStageParams, RenderStageParams>();
  const mark = (p: RenderStageParams): RenderStageParams => {
    const now = done.get(p) ?? withSeats(p, seated);
    done.set(p, now);
    return now;
  };
  const on = <T extends { params: RenderStageParams }>(x: T): T => ({ ...x, params: mark(x.params) });
  const aside = (y: CornerAside): CornerAside => ({ ...on(y), ...(y.next ? { next: on(y.next) } : {}), ...(y.stay ? { stay: on(y.stay) } : {}) });
  return {
    ...b,
    final: b.final.map((x) => (x.template === 'stage' ? { ...x, params: mark(x.params as RenderStageParams) } : x)),
    ...(b.corners ? { corners: new Map([...b.corners].map(([id, c]) => [id, on(c)] as const)) } : {}),
    ...(b.asides ? { asides: new Map([...b.asides].map(([id, y]) => [id, aside(y)] as const)) } : {}),
  };
}

/** By a shot's id, what each of its people faces in place of the group, where the things lie as built (KI-983). */
type Told = ReadonlyMap<string, ReadonlyMap<string, Toward>>;
/**
 * How many times at most storyBuilt reads the things people look at again where they came to lie, to face people to them
 * (KI-983): one more build of the story each time, two where a place has to keep its people as they were.
 */
const FACING_PASSES = 2;

/** How many times at most buildScenes builds the story to stand people where a later shot needs them (KI-774). */
const SPOT_PASSES = 3;

/**
 * A scene on the floor of its set its staging named (KI-781): its set keeps that floor's own label, or none on the main
 * floor, with a note where the staging's name was not the label or meant no floor of the set.
 */
function onItsFloor<T extends { params: RenderStageParams; notes: string[] }>(f: T, read: SetSurfaces | null): T {
  const asked = f.params.set.floor;
  if (asked === undefined) return f;
  const named = floorNamed(read, asked);
  const label = named && named !== 'main' ? named.label : undefined;
  if (label === asked) return f;
  const { floor: _named, ...set } = f.params.set;
  const params = { ...f.params, set: label ? { ...set, floor: label } : set };
  const note = label
    ? `on the set's floor "${label}", which the staging named "${asked}" (KI-781)`
    : named === 'main'
      ? `on the set's main floor, which the staging named "${asked}" (KI-781)`
      : `on the set's main floor: none of its floors is the staging's "${asked}" (KI-781)`;
  return { ...f, params, notes: [...f.notes, note] };
}

/**
 * How much more of a picture's plain foot a place carries down than its shots looked past it at their sets' own scale:
 * room for a camera moved after (to frame everyone, to clear the narrator's corner) to look as far (KI-783).
 */
const FOOT_SPARE = 0.02;
/** Less than this past a picture's foot is not looking past it (a camera key's aim is kept to three decimals). */
const FOOT_NEED = 0.005;
/**
 * A person already standing here at the cut moved by less than this share of the frame's width, keeping a solid thing
 * clear (KI-709), is not moved: the spacing keeps spots to three decimals, and a held person is pulled by well under a
 * pixel where a newcomer is pulled far (spacing.ts's HOLD_WEIGHT).
 */
const HELD_STILL = 0.002;

/** A stage scene on its floor, before it is drawn at its set's own scale: what feetOf and atSetScale need of it. */
interface Floored<T> {
  f: T;
  stand: Stand | null | undefined;
  sceneMs: number;
}

/**
 * How far each place carries its picture's plain foot down, and in what colour (KI-783): a place whose shots would
 * look below its picture's foot to show their people as composed, at their sets' own scale, where that foot is plain
 * (story 1's depot drawn cut open on white paper, its basement on the picture's bottom edge). Every shot of the place
 * carries it alike: a cut within a place carries the camera on as it was (framing.ts).
 */
export function feetOf<T extends { params: RenderStageParams }>(scenes: readonly (Floored<T> | null)[], plain: ReadonlyMap<string, string | null> | undefined): Map<string, { foot: number; colour: string }> {
  const out = new Map<string, { foot: number; colour: string }>();
  if (!plain?.size) return out;
  for (const g of scenes) {
    const colour = g?.stand ? plain.get(g.f.params.set.background ?? '') : null;
    if (!g?.stand || !colour) continue;
    const past = toSetScale(g.f.params, g.stand).past;
    if (past < FOOT_NEED) continue;
    const place = placeOfSet(g.f.params.set)!;
    const foot = Math.min(RENDER_LIMITS.stage.maxFoot, Math.ceil((past + FOOT_SPARE) * 100) / 100);
    out.set(place, { foot: Math.max(out.get(place)?.foot ?? 0, foot), colour });
  }
  return out;
}

/** A stage scene whose place carries its picture's foot down (feetOf), carrying it, drawn in the foot's colour (KI-783). */
function withFoot<T extends { params: RenderStageParams; notes: string[] }>(f: T, feet: ReadonlyMap<string, { foot: number; colour: string }>): T {
  const carried = feet.get(placeOfSet(f.params.set) ?? '');
  if (!carried) return f;
  const set = { ...f.params.set, foot: carried.foot, colour: carried.colour };
  return { ...f, params: { ...f.params, set }, notes: [...f.notes, `the picture's plain foot carried ${carried.foot} of the frame down under it, so the camera can look below the picture at this floor and frame its people above the captions (KI-783)`] };
}

/**
 * A finalized stage scene laid on its set's floor at the set's own scale (KI-694, set-scale.ts), where its set says
 * where its people stand; as it was where that would make it invalid (and a note says so).
 */
function atSetScale<T extends { params: RenderStageParams; notes: string[] }>(f: T, stand: Stand | null | undefined, sceneMs: number): T {
  if (!stand) return f;
  const s = toSetScale(f.params, stand);
  if (s.params === f.params) return f;
  const ok = RenderStageParams.safeParse(s.params);
  if (!ok.success || stageIssues(ok.data, sceneMs).length) return { ...f, notes: [...f.notes, "drawing the scene at its set's own scale skipped: it would have made the scene invalid"] };
  return { ...f, params: ok.data, notes: [...f.notes, ...s.notes] };
}

/**
 * A stage scene with what its thought bubbles hold drawn in them as their pictures of the things (KI-805, picturesIn),
 * each as wide as its drawing; as it was where that would make it invalid (and a note says so).
 */
function withPictures<T extends { params: RenderStageParams; notes: string[] }>(f: T, aspect: SpriteAspect | undefined, sceneMs: number): T {
  const laid = picturesIn(f.params, aspect);
  if (laid.props.every((x, i) => x === f.params.props[i])) return f;
  const ok = RenderStageParams.safeParse({ ...f.params, props: laid.props });
  if (!ok.success || stageIssues(ok.data, sceneMs).length) return { ...f, notes: [...f.notes, "drawing what the thought bubbles hold in them skipped: it would have made the scene invalid"] };
  return { ...f, params: ok.data, notes: [...f.notes, ...laid.notes] };
}

/** What a scene says of its drawings of someone holding a large thing it shows standing (KI-843): those not shown, and those shown for want of a stand-in. */
const heldTwiceNotes = (swapped: readonly string[], kept: readonly string[]): string[] => {
  const named = (xs: readonly string[]) => [...new Set(xs)].map((x) => /([^/]+\/[^/]+)\.png$/.exec(x)?.[1] ?? x);
  const [gone, stay] = [named(swapped), named(kept)];
  return [
    ...(gone.length ? [`${gone.length} drawing(s) of someone with a large thing in their hands that the shot shows standing not shown (${gone.join(', ')}): the person holds another drawing of theirs in the shot (KI-843)`] : []),
    ...(stay.length ? [`${stay.length} drawing(s) of someone with a large thing in their hands that the shot shows standing shown as drawn, no other drawing of the person in the shot to stand in (${stay.join(', ')}): the thing is on screen twice (KI-843)`] : []),
  ];
};

/** What a scene says of its drawings off their person's model (KI-796): those not shown, and those shown for want of a stand-in. */
const offModelNotes = (swapped: readonly string[], kept: readonly string[]): string[] => {
  const named = (xs: readonly string[]) => [...new Set(xs)].map((x) => /([^/]+\/[^/]+)\.png$/.exec(x)?.[1] ?? x);
  const [gone, stay] = [named(swapped), named(kept)];
  return [
    ...(gone.length ? [`${gone.length} drawing(s) off their person's model not shown (a head far too large or too small for the body: ${gone.join(', ')}): the person holds another drawing of theirs in the shot (KI-796)`] : []),
    ...(stay.length ? [`${stay.length} drawing(s) off their person's model shown as drawn, no other drawing of the person in the shot holding them the same way (${stay.join(', ')}): each wants drawing again (KI-796)`] : []),
  ];
};

/** Each scene seatedThrough changed, where it is still a valid scene; else the scene as it was, with a note saying so. */
function seatedKept<T extends { params: RenderStageParams; notes: string[] }>(was: readonly (T | null)[], now: readonly (T | null)[], sceneMs: readonly number[]): (T | null)[] {
  return now.map((f, i) => {
    const before = was[i];
    if (!f || !before || f.params === before.params) return f;
    const ok = RenderStageParams.safeParse(f.params);
    if (ok.success && !stageIssues(ok.data, sceneMs[i]!).length) return { ...f, params: ok.data };
    return { ...before, notes: [...before.notes, 'keeping a seated person in one drawing through their visit skipped: it would have made the scene invalid'] };
  });
}

/**
 * One build of the story (buildScenes), with people new to a place standing where `spots` says a later shot of it needs
 * them (KI-774). Also what it found: where a shot moved someone already seen in its place at its cut (`needs`: place →
 * person → their head there, the first shot to move them deciding) and by how much in all (`jumps`, a share of the
 * frame's width). With `facesOff` (KI-894, internal: buildScenes' whole-story guard), the camera's captions pass is
 * left out of those shots; `refaced`: the shots whose re-framing for the captions this build kept, by their ids.
 * With `told` (KI-983), whoever looks at a thing in those shots faces it where the last build found it to lie in the
 * end; `told` of the result: the same of this one, for each shot whose people it would face otherwise, how many they
 * are (`astray`), and how many people have such a thing at their back (`back`).
 */
function buildPass(a: Parameters<typeof buildScenes>[0], spots: Spots, facesOff: FacesOff = NO_SHOTS, told: Told = new Map()): { built: BuiltScenes; needs: Map<string, Map<string, number>>; jumps: number; jumpsAt: Map<string, number>; refaced: string[]; told: Told; astray: number; back: number } {
  const { has, maxHold, motion } = a;
  const needs = new Map<string, Map<string, number>>();
  let jumps = 0;
  // ...and by place.
  const jumpsAt = new Map<string, number>();
  const refaced: string[] = [];
  // By shot, whom the things they look at or point to turned (KI-983).
  const facedAt = new Map<string, FacedThings>();
  const stills: BuiltScenes['stills'] = [];
  const reports: BuiltScenes['reports'] = [];
  const fallbacks: BuiltScenes['fallbacks'] = [];
  const caught: BuiltScenes['caught'] = [];
  const flights: FlightsLost = new Map();
  // A scene with what was staged in the air decided (flightsDecided), its camera on the whole place where something
  // flies; as it was where that would make it invalid.
  const flightsOf = <T extends { params: RenderStageParams; notes: string[] }>(f: T, id: string, sceneMs: number, read: SetSurfaces | null): T => {
    const bg = f.params.set.background ?? '';
    // An aircraft its set's picture already has is left out, by the picture's reading or, where it was not read for its vehicles, the words it is painted from (KI-803).
    const labelled = read?.keepClear ? paintedVehicles(read.keepClear.map((k) => k.label)) : undefined;
    const described = a.places?.described?.get(bg);
    const painted = (sprite: string, kind: string) => vehicleInPicture(kind, a.places?.things?.get(sprite), { painted: labelled, described });
    const decided = flightsDecided(f.params, a.flight, { room: a.places?.rooms.get(bg), painted });
    const widened = wideForFlight(decided.params);
    const ok = RenderStageParams.safeParse(widened.params);
    if (!ok.success || stageIssues(ok.data, sceneMs).length) return { ...f, notes: [...f.notes, 'deciding what flies skipped: it would have made the scene invalid'] };
    loseFlights(flights, id, decided);
    return { ...f, params: ok.data, notes: [...f.notes, ...decided.notes, ...widened.notes] };
  };
  // Each visit to a place lit with one light, a move in time within one place marked with a dip (KI-765), by the sets
  // the scenes stand in once dressed.
  const sets = withSets(a.planned, has, a.anchorPath);
  const lit = lightsKept(sets.scenes, a.sentences);
  const dressed = { scenes: lit.scenes, notes: [...sets.notes, ...lit.notes] };
  const corner = a.narrator ? narratorZone(a.narrator, a.narrator.aspect).reserved : null;
  const corners = corner ? new Map<string, ClearedCorner>() : undefined;
  // Each map below is by place: a set's picture, and its floor where the picture has several (placeOfSet, KI-781).
  // Place → where its objects came to rest so far (grounded only).
  const placed = new Map<string, Placed>();
  // Place → the way each of them faced there (KI-803), copy by copy as `placed` has their spots.
  const propsFaced = new Map<string, Faced>();
  // Place → the last shot of it, as built: the objects it left there (places only, KI-766).
  const lastShots = new Map<string, { index: number; params: RenderStageParams; sceneMs: number }>();
  // Picture → each of the place's own vehicles (KI-803; such places only) → the last shot of the picture that had it on
  // stage, whatever its floor: where it was left standing, or that it left. A shot without it changes nothing: it is
  // still where it was (a shot on another floor of the picture, one it could not be kept in).
  const ownSeen = new Map<string, Map<string, { index: number; params: RenderStageParams; sceneMs: number }>>();
  // Each stage scene as built so far, by its index: what the story showed while it was away from a place (KI-797).
  const shown: (RenderStageParams | undefined)[] = [];
  // Place → where each person last stood in it, and the way they faced (places only).
  const blocking = new Map<string, Blocking>();
  const facings = new Map<string, Facing>();
  // Place → the pose each person was last seen in there (places only, KI-762).
  const posings = new Map<string, Posing>();
  // Place → how tall each person is drawn there (places only, KI-763).
  const sizings = new Map<string, Sizing>();
  // Who was still standing in each place when the story last left it (places only; a cutaway forgets no one, CUT-4).
  let standing: StandingByPlace = new Map();
  // Where the shot before left the camera, when it was staged (places only; a cut within one place carries it on, CUT-5).
  let lastFraming: LastFraming | null = null;
  // The shot before, while the next can be joined to it at the cut (KI-760), and shots whose end was moved to do so.
  let lastStage: { index: number; params: RenderStageParams; sceneMs: number } | null = null;
  const rejoined = new Map<number, { params: RenderStageParams; note: string }>();
  // Where a pose's head is drawn from its actor's spot: a place remembers its people by their heads (KI-735).
  const headAt = a.poseHead ? headPlaceOf(a.poseHead) : undefined;
  // Whom nothing they look at turns (KI-983, facingThings): someone on a seat, or looking a way nobody knows.
  const unturned = (sprite: string): boolean =>
    !!a.seated?.(sprite) || (!!a.facingKnown && !a.facingKnown(sprite) && turnedTo(sprite) !== null);
  // Whether a drawing shows its person seated or low (KI-796: a stand-in holds the person the same way), by its words:
  // a drawing's size does not say (one off the model is drawn at no size that tells, and a standing one with a large
  // head measures small).
  const lowDrawn = (sprite: string): boolean => SEATED_POSE.test(/\/([^/]+)\.png$/.exec(sprite)?.[1] ?? '') || !!a.seated?.(sprite);
  // A person's reference drawing, where the run has it: what stands in for a standing pose with no stand-in in its shot.
  const referenceDrawn = (sprite: string): string | null => {
    const reference = a.poseReference?.(sprite) ?? basePathOf(sprite);
    return reference && has(reference) ? reference : null;
  };
  // Each stage scene with the sprites the run has, ahead of the loop: a scene looks at the next one's (KI-740). Its
  // camera and its people's poses open on their first beats, never a jump a few frames in (KI-761).
  // Each at its set's own scale where the set says where its people stand (KI-694), on the floor of it the staging named
  // where the set has several (KI-781), its picture's plain foot carried down where its place's shots need it (KI-783).
  const floored = dressed.scenes.map((x): Floored<ReturnType<typeof finalizeStage>> | null => {
    if (x.template !== 'stage') return null;
    // What a thought bubble holds is its picture of the thing, by its drawing's width (KI-805): before anything is set
    // on a floor, spaced, sized to its place or flown.
    const whole = withPictures(finalizeStage(x, has), a.spriteAspect, x.endMs - x.startMs);
    // A drawing off its person's model is not shown where another of theirs in the shot can stand in (KI-796).
    const model = a.offModel ? withoutOffModel(whole.params, a.offModel, { low: lowDrawn, reference: referenceDrawn }) : null;
    const modelled = model?.swapped.length ? RenderStageParams.safeParse(model.params) : null;
    const stoodIn = !!modelled?.success && !stageIssues(modelled.data, x.endMs - x.startMs).length;
    const f = model && (model.swapped.length || model.kept.length) ? { ...whole, params: stoodIn ? modelled!.data! : whole.params, notes: [...whole.notes, ...(stoodIn ? offModelNotes(model.swapped, model.kept) : offModelNotes([], [...model.kept, ...model.swapped]))] } : whole;
    const o = openingsFolded(f.params, a.large ? (sprite) => a.large!.sprites.has(sprite) : undefined);
    const ok = o.notes.length ? RenderStageParams.safeParse(o.params) : null;
    const folded = ok?.success && !stageIssues(ok.data, x.endMs - x.startMs).length ? { ...f, params: ok.data, notes: [...f.notes, ...o.notes] } : f;
    const read = a.surfaces.get(folded.params.set.background ?? '') ?? null;
    // What was staged in the air (KI-802): an aircraft under its set's open sky stays there for the flight pass, the
    // camera on the whole place; anything else is back under gravity, or left out where it cannot be.
    const opened = folded.params.props.some(flies) ? flightsOf(folded, x.id, x.endMs - x.startMs, read) : folded;
    const on = onItsFloor(opened, read);
    const stand = onFloor(read, on.params.set.floor)?.stand;
    // Nobody on a map (MAP-2, KI-864): its people, and what is theirs, are left off it; what marks the place stays.
    const off = stand?.map ? offTheMap(on.params, x.endMs - x.startMs) : null;
    const bare = off?.out.length ? RenderStageParams.safeParse(off.params) : null;
    const offOk = !!bare?.success && !stageIssues(bare.data, x.endMs - x.startMs).length;
    const shown = !off?.out.length
      ? on
      : { ...on, params: offOk ? bare!.data! : on.params, notes: [...on.notes, ...(offOk ? off.notes : ['leaving people off the map skipped: it would have made the scene invalid'])] };
    return { f: shown, stand, sceneMs: x.endMs - x.startMs };
  });
  // The scenes shown on a map (KI-891): their people are left off it, so the narrator presents one with nobody on it.
  const maps = new Set(dressed.scenes.flatMap((x, i) => (floored[i]?.stand?.map ? [x.id] : [])));
  // A flight shot's camera is on the whole place from here on (a framing carried into it at a cut pulls back to it).
  const wide = floored.map((g) => !!g && g.f.params.props.some(flies));
  const feet = feetOf(floored, a.feet);
  const scaled = floored.map((g) => (g ? atSetScale(withFoot(g.f, feet), g.stand, g.sceneMs) : null));
  // A person who sits in a place sits in one drawing there, its chair with them, from the first frame of their visit to
  // the last; one who mostly stands there stands throughout (SYS-1g, KI-714). A scene it would make invalid keeps its
  // own staging, and says so.
  const lengths = floored.map((g) => g?.sceneMs ?? 0);
  const sat = a.places && a.seated ? seatedKept(scaled, seatedThrough(scaled, lengths, dressed.scenes.map((x) => x.transitionIn === 'dip'), { seated: a.seated, has, poseScale: a.poseScale }), lengths) : scaled;
  // A large object a later shot of a visit to a place opens on stood there since the story came to the place (KI-803,
  // prop-cuts.ts): no vehicle pops in at a cut within one place, and a take-off starts from where the thing stood.
  // Added before anything is settled, so each shot then rests it where the place has it. A scene it would make
  // invalid is as it was, and says so.
  const placeAt = (i: number): string => (sat[i] ? (placeOfSet(sat[i]!.params.set) ?? '') : '');
  const namesOf = (props: readonly StageProp[]) => props.map((x) => /([^/]+)\.png$/.exec(x.sprite)?.[1] ?? x.sprite).join(', ');
  const joinedAt = (i: number) => dressed.scenes[i]!.transitionIn !== 'dip' && placeAt(i) !== '' && placeAt(i) === placeAt(i - 1);
  const parked =
    a.large && a.places
      ? objectsBefore(sat.map((f) => f?.params ?? null), {
          joined: joinedAt,
          large: (sprite) => a.large!.sprites.has(sprite),
          fits: (p) => vehiclesThatFit(p, { room: a.places!.rooms.get(p.set.background ?? ''), painted: a.surfaces.get(p.set.background ?? '')?.keepClear?.map((k) => k.label), vehicles: a.places!.vehicles, things: a.places!.things, described: a.places!.described?.get(p.set.background ?? '') }).params.props,
        })
      : null;
  const stood = parked?.size
    ? sat.map((f, i) => {
        const more = parked.get(i);
        if (!f || !more) return f;
        const ok = RenderStageParams.safeParse(more.params);
        if (!ok.success || stageIssues(ok.data, lengths[i]!).length) return { ...f, notes: [...f.notes, 'standing a large object here ahead of the shot that opens on it skipped: it would have made the scene invalid'] };
        return { ...f, params: ok.data, notes: [...f.notes, `${more.added.length} large object(s) a later shot of this visit to the place opens on, standing here from the start: ${namesOf(more.added)} (KI-803)`] };
      })
    : sat;
  // Any object a later shot of a visit to a place opens on resting there rested there since the story came to the place
  // (PROPS-2, KI-880, prop-cuts.ts): no sack or phone grows in a beat after a cut within one place where the shot before
  // it, the same moment, did not have it. Added before anything is settled, as a large one is. A scene it would make
  // invalid is as it was, and says so.
  const resting = a.places ? restingBefore(stood.map((f) => f?.params ?? null), { joined: joinedAt, lengths, large: (sprite) => !!a.large?.sprites.has(sprite) }) : null;
  // By scene, each object rested in it and the scene and prop it rests ahead of: once built, it rests where that has it.
  const restedFrom = new Map<number, { id: string; scene: number; prop: string }[]>();
  const rested = resting?.size
    ? stood.map((f, i) => {
        const more = resting.get(i);
        if (!f || !more) return f;
        const ok = RenderStageParams.safeParse(more.params);
        if (!ok.success || stageIssues(ok.data, lengths[i]!).length) return { ...f, notes: [...f.notes, 'resting an object here ahead of the shot that opens on it skipped: it would have made the scene invalid'] };
        restedFrom.set(i, more.added.map((x, n) => ({ id: x.id, ...more.from[n]! })));
        return { ...f, params: ok.data, notes: [...f.notes, `${more.added.length} object(s) a later shot of this visit to the place opens on, resting here from the start: ${namesOf(more.added)} (PROPS-2, KI-880)`] };
      })
    : stood;
  // A drawing of someone with a large thing in their hands where the shot shows it standing (KI-843) has the thing twice,
  // once at a hand's size: the person holds another drawing of theirs in the shot in its place, as for one off their
  // model (KI-796); with none to stand in, it is shown as drawn and the scene's notes say so.
  const finals = a.large
    ? rested.map((f, i) => {
        if (!f) return f;
        const r = withoutOffModel(f.params, holdsStanding(f.params, (sprite) => a.large!.sprites.has(sprite)), { low: lowDrawn, reference: referenceDrawn });
        if (!r.swapped.length && !r.kept.length) return f;
        const ok = r.swapped.length ? RenderStageParams.safeParse(r.params) : null;
        const swapped = !!ok?.success && !stageIssues(ok.data, lengths[i]!).length;
        return { ...f, params: swapped ? ok!.data! : f.params, notes: [...f.notes, ...heldTwiceNotes(swapped ? r.swapped : [], swapped ? r.kept : [...r.kept, ...r.swapped])] };
      })
    : rested;
  // The same scenes with each pose drawn at its size and the head kept, as the loop will have them: a place's people are
  // spaced with room for the poses they take in its later shots (KI-764).
  const prepared = (p: RenderStageParams): RenderStageParams => {
    const scaled = a.poseScale ? withPoseScales(p, a.poseScale) : p;
    return a.poseHead ? withHeadsKept(scaled, a.poseHead) : scaled;
  };
  const ahead = a.places && a.spriteAspect ? finals.map((f) => (f ? prepared(f.params) : null)) : [];
  // Each person's drawings the story uses: what someone drawn on the move stands in instead (SYS-1).
  const drawn = a.places ? posesDrawn(finals.map((g) => g?.params ?? null)) : null;
  // What each stage scene keeps clear for the narrator: his corner, and the room for a presenter beat of his in its visit to
  // the place (KI-760); and what it did keep clear, once staged (his corner only where the room could not be).
  const boxes = corner ? visitBoxes(dressed.scenes.map((x) => x.id), finals.map((f) => (f ? (placeOfSet(f.params.set) ?? '') : null)), corner, a.rooms) : [];
  const keptBoxes: (NarratorBox | null)[] = [];
  // The dangers the plan found on stage and who watches them, by scene (THREAT-1).
  const dangerOf = new Map(a.planned.flatMap((p) => (p.danger ? [[p.id, p.danger] as const] : [])));
  // A thing that is a danger anywhere in the render is one wherever the place carries it on (DANGER-2, KI-850), kept
  // from by everyone but those who handle dangers: who handled one in the plan's scenes, whose name says so, or who
  // plays the shot's bomb technicians (PlannedScene.handlers).
  const dangerKeys = new Set([...dangerOf.values()].flatMap((d) => d.keys));
  const handlers = dangerKeys.size ? handlersPlanned(a.planned) : new Set<string>();
  const handlersHere = new Map(a.planned.flatMap((p) => (p.handlers?.length ? [[p.id, new Set(p.handlers)] as const] : [])));
  const handles = (id: string) => (who: string) => handlers.has(who) || handlerByName(who) || !!handlersHere.get(id)?.has(who);
  // Whom each shot needs (PlannedScene.named, DANGER-4): the rest not handling a danger lying in its place are left out.
  const namedHere = new Map(a.planned.flatMap((p) => (p.named ? [[p.id, new Set(p.named)] as const] : [])));
  const keeps = (id: string) => {
    const named = namedHere.get(id);
    return named ? (who: string) => named.has(who) || named.has(who.replace(/-\d+$/, '')) : undefined;
  };
  const dangers = new Map<string, SceneDanger>();
  // Each wary drawing as wide as it is drawn, and drawn at its size (DANGER-2): the drawings a watcher's wary one is
  // picked from (waryPick), in the build and as they walk on or off beside a danger (WALKON-1).
  const width = a.spriteAspect ? (sprite: string) => { const k = a.spriteAspect!(sprite); return k ? k * Math.max(1, a.poseScale?.(sprite) ?? 1) : undefined; } : undefined;
  const waryOpts: WaryOpts = {
    ...(a.poseApart ? { apart: a.poseApart } : {}),
    drawn: (who) => [...(drawn?.get(who)?.keys() ?? [])],
    standing: (sprite) => standingPose(sprite, a.poseScale),
    ...(width ? { width } : {}),
    ...(a.drawings ? { cast: (who: string) => (a.drawings!.get(who) ?? []).filter((s) => !a.offModel?.(s)) } : {}),
  };
  const final: SpecScene[] = dressed.scenes.map((x, i) => {
    if (x.template !== 'stage') {
      lastFraming = null;
      lastStage = null;
      reports.push({ id: x.id, shotKey: x.shotKey, template: x.template, source: x.source, startMs: 0, endMs: 0, notes: x.notes });
      return { id: x.id, shotKey: x.shotKey, startMs: x.startMs, endMs: x.endMs, template: x.template, params: x.params };
    }
    const f = finals[i]!;
    const sceneMs = x.endMs - x.startMs;
    // Each thought bubble's thinker as the shot comes here, before anyone is moved (KI-806).
    const thinkers = thinkersOf(f.params);
    // A move in time within one place dips through black at its cut (KI-765): neither the camera nor the cut is carried
    // on into it, nor need anyone walk off before it. What was left lying in the place is still there (KI-766): story 1's
    // decoy boxes wait at the hangar door from before dawn until the water cannon at one in the afternoon.
    const dip = x.transitionIn === 'dip';
    if (dip) lastFraming = null;
    const box = boxes[i] ?? null;
    const roomy = !!box && box !== corner;
    // A note about his corner, where the room for his presenter beat is kept clear with it.
    const ofBox = (notes: readonly string[]) => (roomy ? notes.map((n) => n.replace(/the narrator(['’])s corner/g, "the narrator$1s corner and the room for his presenter beat")) : [...notes]);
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
    // An object set down in this place before is where it was put, facing as it faced; a large one that drives off
    // sets off from there (grounded).
    const isLarge = a.large ? (sprite: string) => a.large!.sprites.has(sprite) : undefined;
    const putIn = placeOfSet(graded.params.set) ?? '';
    const inPlace = a.grounded
      ? guarded(graded.params, 'keeping the props in place', keepInPlace(graded.params, placed.get(putIn), { ...(propsFaced.get(putIn) ? { faced: propsFaced.get(putIn)! } : {}), ...(isLarge ? { large: isLarge } : {}) }))
      : { params: graded.params, notes: [] };
    if (inPlace.notes.length && inPlace.params !== graded.params) f.notes.push(...inPlace.notes);
    // A thing staged on a table the place keeps elsewhere goes there with it (KI-983).
    const putAt = surfacesAt(a.surfaces, inPlace.params.set);
    const kept = putAt?.tops
      ? guarded(inPlace.params, 'keeping things on the furniture kept in place', { params: keptTogether(graded.params, inPlace.params, putAt, a.large, a.spriteAspect) })
      : { params: inPlace.params };
    // A vehicle only where one can be: never in a room, never a second of a kind the set has painted in (CUT-2).
    const bg = kept.params.set.background ?? '';
    // The place: the set's picture, and its floor where the picture has several (KI-781): who stood where, the objects
    // left lying, the camera carried on at a cut are each a floor's.
    const place = placeOfSet(kept.params.set) ?? '';
    const fitting = a.places ? vehiclesThatFit(kept.params, { room: a.places.rooms.get(bg), painted: a.surfaces.get(bg)?.keepClear?.map((k) => k.label), vehicles: a.places.vehicles, things: a.places.things, described: a.places.described?.get(bg) }) : null;
    const fit = fitting ? guarded(kept.params, 'keeping vehicles where they fit', fitting) : { params: kept.params, notes: [] };
    if (fitting && fit.params === fitting.params) f.notes.push(...fitting.notes);
    // What flies is laid in its set's open sky (KI-802): exactly from where the shot before left it at a straight cut
    // within the place (its size, the way it faced and its rise and fall with it), or where its drawing last came to
    // rest here; never at rest over what the narrator keeps clear through this visit.
    const before = a.flight && a.places && place && !dip ? lastShots.get(place) : undefined;
    const leftHere = before && before.index === i - 1 && (fit.params.props.some(flies) || before.params.props.some((y) => flies(y) && !!y.flight)) ? objectsLeft(before.params, before.sceneMs) : [];
    // What the shot before left in the air and this one stages on the ground comes down to it, the camera on the whole place.
    const hung = leftHere.filter((l) => aloftAt(l.prop, l.y));
    const landing = a.flight && hung.length ? landingsOf(fit.params, a.flight, (sprite) => hung.some((l) => l.prop.sprite === sprite)) : null;
    const landed = landing?.notes.length ? guarded(fit.params, 'bringing down what was left in the air', { params: wideForFlight(landing.params).params }) : { params: fit.params };
    if (landing?.notes.length && landed.params !== fit.params) {
      f.notes.push(...landing.notes);
      wide[i] = true;
    }
    // Each object left is one prop's: two aircraft of one drawing each carry on from their own, the nearer across.
    // One left standing where this shot stages a copy of the drawing standing is that copy's (KI-803): a second
    // helicopter flying in does not lift off from under the first.
    const taken = new Set<LeftObject>();
    const stands = (l: LeftObject) => !aloftAt(l.prop, l.y) && landed.params.props.some((y) => y.sprite === l.prop.sprite && !flies(y) && y.attachTo === undefined && !y.piece && Math.abs(y.keys[0]!.x - l.x) <= SAME_SPOT);
    // The place's own vehicle (KI-803) is where its picture has it, whatever floor this shot is on and however long the
    // story was away (unless it showed it elsewhere meanwhile): a lift-off staged in the shot of the yard below starts
    // on the roof where it stands, at its size there and facing the way it faced (the second review found it lift off
    // from the yard, half as large again). A copy this shot stages standing is the one parked there.
    const ownPicture = landed.params.set.background ?? '';
    const ownSprites = a.flight && ownPicture ? a.places?.parked?.get(ownPicture) : undefined;
    const ownTaken = new Set<LeftObject>();
    const ownWas = (sprite: string, near: number): FlightWas | undefined => {
      const last = ownSprites?.has(sprite) ? ownSeen.get(ownPicture)?.get(sprite) : undefined;
      if (!last || landed.params.props.some((y) => y.sprite === sprite && !flies(y) && y.attachTo === undefined && !y.piece)) return undefined;
      const away: Away = { between: shown.slice(last.index + 1, i).filter((s): s is RenderStageParams => !!s), stood: false, held: false, only: (s) => s === sprite };
      // Staged flying in from beyond an edge once the story has been elsewhere: it is that one coming back (it left
      // unseen), and comes down on its spot. Only where the story stayed in the picture is it here still to lift off.
      const comesIn = landed.params.props.some((y) => y.sprite === sprite && flies(y) && (y.keys[0]!.x <= 0 || y.keys[0]!.x >= 1) && !staysDown(y.keys[0]!));
      if (comesIn && away.between.some((s) => (s.set?.background ?? '') !== ownPicture)) return undefined;
      if (!stillThere(sprite, away)) return undefined;
      const l = objectsLeft(last.params, last.sceneMs)
        .filter((y) => y.prop.sprite === sprite && !ownTaken.has(y) && !aloftAt(y.prop, y.y))
        .sort((u, v) => Math.abs(u.x - near) - Math.abs(v.x - near))[0];
      if (!l) return undefined;
      ownTaken.add(l);
      return { x: l.x, y: l.y, aloft: false, height: l.prop.height, scale: l.scale, flip: l.flip, phase: 0, ground: l.prop.flight?.groundY };
    };
    const wasAt = (sprite: string, near: number): FlightWas | undefined => {
      const l = leftHere.filter((y) => y.prop.sprite === sprite && !taken.has(y) && !stands(y)).sort((u, v) => Math.abs(u.x - near) - Math.abs(v.x - near))[0];
      if (!l) return ownWas(sprite, near);
      taken.add(l);
      return { x: l.x, y: l.y, aloft: aloftAt(l.prop, l.y), height: l.prop.height, scale: l.scale, flip: l.flip, phase: l.phase, ground: l.prop.flight?.groundY };
    };
    const flown = a.flight && landed.params.props.some(flies) ? flyProps(landed.params, a.flight, { floorY: surfacesAt(a.surfaces, landed.params.set)?.floorY ?? FLOOR_Y, sceneMs, aspect: a.spriteAspect, rested: (sprite) => placed.get(place)?.get(sprite), wasAt, clear: box }) : null;
    const flying = flown ? guarded(landed.params, 'placing what flies', flown) : { params: landed.params, notes: [] };
    if (flown && flying.params === flown.params) {
      f.notes.push(...flown.notes);
      loseFlights(flights, x.id, flown);
    }
    // Nothing staged in the air is left there unplaced: it would hang wherever its keys put it.
    const unflown = flying.params.props.filter((y) => flies(y) && !y.flight);
    if (unflown.length) {
      f.notes.push(`${unflown.map((y) => `prop ${y.id}`).join(', ')} left out: staged in the air, and not placed there (KI-802)`);
      loseFlights(flights, x.id, { left: unflown.length });
    }
    const lit = { params: unflown.length ? { ...flying.params, props: flying.params.props.filter((y) => !unflown.includes(y)) } : flying.params };
    // No prop floats: each rests on a surface of its set, or lands on one (or leaves the frame).
    // On the floor of the set its people stand on (KI-781): its own floor line and the tables standing on it.
    const settled = guarded(lit.params, 'settling the props', settleProps(lit.params, surfacesAt(a.surfaces, lit.params.set), a.grounded, a.large, a.spriteAspect));
    // The precheck: nothing hangs in mid-air over the place, nothing is larger than a prop can be.
    // Every camera key keeps the actors inside the frame, before and after the punch-ins (which zoom in).
    const where = surfacesAt(a.surfaces, lit.params.set);
    const grounded = guarded(settled.params, 'the prop precheck', groundProps(settled.params, where, a.maxPropHeight, a.grounded, a.large, a.spriteAspect));
    if (grounded.notes.length && grounded.params !== settled.params) {
      f.notes.push(...grounded.notes);
      caught.push({ id: x.id, shotKey: x.shotKey ?? null, notes: grounded.notes });
    }
    // Large objects side by side, never one standing in another (SYS-1): two copies of the one helicopter drawn as one.
    // Right of the narrator's corner (or the room for his presenter beat), which would otherwise push them together.
    const apart = a.large && a.spriteAspect ? largeApart(grounded.params, a.spriteAspect, a.large, box?.x1 ?? 0) : null;
    const spread = apart ? guarded(grounded.params, 'standing the large objects side by side', apart) : { params: grounded.params, notes: [] };
    if (apart && spread.params === apart.params) f.notes.push(...apart.notes);
    // What lies on a prop goes with it (KI-983), here and after each later step that moves one.
    const lyingOn = (from: RenderStageParams, to: RenderStageParams): RenderStageParams => {
      if (!where?.tops) return to;
      const lying = restacked(from, to, where);
      const lies = guarded(to, 'keeping things on the furniture they lie on', lying);
      if (lies.params === lying.params) f.notes.push(...lying.notes);
      return lies.params;
    };
    const sideBySide = { params: lyingOn(grounded.params, spread.params) };
    // Someone still standing here when the story last left this place is already here at the cut, not popping up
    // again (CUT-3), after a cutaway as well (CUT-4), and faces the way they faced (KI-740).
    // A copy of a person this shot draws more often than the place remembers them is new to it (KI-767).
    const fresh = a.places && place ? copiesNew(sideBySide.params, blocking.get(place)) : new Set<string>();
    const staying = a.places && place ? alreadyHere(sideBySide.params, standingIn(standing, place), place, fresh) : null;
    const stayed = staying ? guarded(sideBySide.params, 'keeping people on at the cut', staying) : { params: sideBySide.params, notes: [] };
    if (staying && stayed.params === staying.params) f.notes.push(...staying.notes);
    // No one vanishes at a straight cut within one place (KI-736, KI-740): whoever the next shot of it does not open on
    // walks off before the cut.
    const leaving = a.places ? leaveBeforeCut(stayed.params, sceneMs, dressed.scenes[i + 1]?.transitionIn === 'dip' ? null : (finals[i + 1]?.params ?? null), { has, poseScale: a.poseScale, calm: motion === 'calm', ...(a.seated ? { seated: a.seated } : {}) }) : null;
    const left = leaving ? guarded(stayed.params, 'walking off before the cut', leaving) : { params: stayed.params, notes: [] };
    if (leaving && left.params === leaving.params) f.notes.push(...leaving.notes);
    const hold = a.places && place ? heldAtCut(left.params, standingIn(standing, place), place, fresh) : new Set<string>();
    const facingOn = hold.size ? keepFacing(left.params, hold, facings.get(place)) : null;
    const faced = facingOn ? guarded(left.params, 'keeping the way people face at the cut', facingOn) : { params: left.params, notes: [] };
    if (facingOn && faced.params === facingOn.params) f.notes.push(...facingOn.notes);
    // ...and comes on in the pose they were last seen in here (KI-762), each pose drawn at its size, the head kept: one
    // the shot staged to come on later takes the pose they come on in when it has them come on (KI-818: alreadyHere's
    // cues; were its change skipped, no one they name would be held).
    const posingOn = hold.size ? keepPosing(faced.params, hold, posings.get(place), a.seated, staying?.cues) : null;
    const posing = posingOn && posingOn.params !== faced.params ? { ...posingOn, params: a.poseHead ? withHeadsKept(a.poseScale ? withPoseScales(posingOn.params, a.poseScale) : posingOn.params, a.poseHead) : a.poseScale ? withPoseScales(posingOn.params, a.poseScale) : posingOn.params } : null;
    const posed = posing ? guarded(faced.params, 'keeping the pose people had at the cut', posing) : { params: faced.params, notes: [] };
    if (posing && posed.params === posing.params) f.notes.push(...posing.notes);
    // The objects the last shot of this place left in it (KI-766), with the people as they now come on (who is already
    // here at the cut, in the pose they had): one where it was left is there from the first frame, and at a straight cut
    // one this shot does not stage is carried on where it was (where it passes the precheck here), before anyone is
    // spaced beside it. After a short cutaway too, where nothing says it went (KI-797): the story did not show it
    // elsewhere meanwhile, and no one who stood by it has gone (or no one did, or it is too large to walk off with).
    const lastShot = a.places && place ? lastShots.get(place) : undefined;
    // One left lying on a prop of that shot rests on it here too (KI-983): both are carried on, or this shot has it.
    const lastLeft = where?.tops && lastShot ? objectsLeft(lastShot.params, lastShot.sceneMs) : [];
    const leftTops = topsOf({ props: lastLeft.map(standingLeft), shapes: [] }, where?.tops);
    const tops = withTops(where, posed.params);
    const lain = tops && leftTops.length ? { ...tops, surfaces: [...tops.surfaces, ...leftTops] } : tops;
    const rests = a.grounded ? (prop: StageProp) => !propIssues({ ...posed.params, props: [prop] }, lain, a.maxPropHeight, true, a.large).length : undefined;
    const gone = lastShot ? i - lastShot.index - 1 : 0;
    const away: Away | undefined =
      lastShot && gone > 0 && gone <= MAX_CUTAWAYS
        ? { between: shown.slice(lastShot.index + 1, i).filter((s): s is RenderStageParams => !!s), stood: standingAfter(lastShot.params, place).people.size > 0, held: hold.size > 0, ...(a.large ? { large: (sprite: string) => a.large!.sprites.has(sprite) } : {}) }
        : undefined;
    const keeping = lastShot ? objectsKept(posed.params, lastShot, gone === 0, { ...(rests ? { rests } : {}), ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(away ? { away } : {}), ...(isLarge ? { large: isLarge } : {}) }) : null;
    const objects = keeping ? guarded(posed.params, 'keeping the objects left here', keeping) : { params: posed.params, notes: [] };
    if (keeping && objects.params === keeping.params) f.notes.push(...keeping.notes);
    // In a place made without a vehicle its picture had (KI-803, set-vehicles.ts) the story's prop that is that vehicle
    // is the place's own, as the painted one was: where the last shot of the picture that had it left it standing it
    // stands still, however long the story was away and whatever floor of the picture this shot's people stand on (on
    // the roof, in the shot of the yard below: it rests on any floor of the picture), unless the story showed it
    // elsewhere meanwhile (it left) or this shot stages it on the move. Each vehicle from its own last shot.
    const picture = objects.params.set.background ?? '';
    const ownProps = picture ? a.places?.parked?.get(picture) : undefined;
    const ownShots = new Map<number, { last: { index: number; params: RenderStageParams; sceneMs: number }; sprites: Set<string> }>();
    for (const [sprite, last] of (ownProps?.size ? ownSeen.get(picture) : undefined) ?? []) {
      if (!ownProps!.has(sprite)) continue;
      const of = ownShots.get(last.index) ?? { last, sprites: new Set<string>() };
      of.sprites.add(sprite);
      ownShots.set(last.index, of);
    }
    const restsOwn = a.grounded ? (prop: StageProp) => restsInPicture(objects.params, prop, where, a.surfaces.get(picture), a.maxPropHeight, a.large) : undefined;
    let owned: { params: RenderStageParams } = { params: objects.params };
    for (const { last, sprites } of [...ownShots.values()].sort((u, v) => u.last.index - v.last.index)) {
      const ownAway: Away = { between: shown.slice(last.index + 1, i).filter((s): s is RenderStageParams => !!s), stood: false, held: false, only: (sprite) => sprites.has(sprite) };
      const owning = objectsKept(owned.params, last, false, { ...(restsOwn ? { rests: restsOwn } : {}), ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), away: ownAway });
      const next = guarded(owned.params, "keeping the place's own vehicle", owning);
      if (next.params === owning.params) f.notes.push(...owning.notes);
      owned = { params: next.params };
    }
    // Large objects side by side once more, with what the place carried on standing where it was left (KI-803):
    // largeApart stood the shot's own staging side by side before the carry, and a helicopter carried on where it was
    // left stood in the van the shot staged there. The shot's own large objects stand beside it, never in it.
    const carriedOn = new Set(owned.params.props.filter((y) => !sideBySide.params.props.includes(y)));
    // Two carried on as the shot before left them, one reaching into the other, stay so: the cut shows them as they were.
    const leftThere = lastShot && lastShot.index === i - 1 ? objectsLeft(lastShot.params, lastShot.sceneMs) : [];
    const leftAt = (y: StageProp) => leftThere.findIndex((l) => l.prop.sprite === y.sprite && Math.abs(l.x - y.keys[y.keys.length - 1]!.x) <= SAME_SPOT);
    const together = (u: StageProp, v: StageProp) => {
      const at = leftAt(u);
      const other = leftAt(v);
      return at >= 0 && other >= 0 && at !== other;
    };
    const unstacking = a.large && a.spriteAspect && carriedOn.size ? largeClear(owned.params, a.spriteAspect, a.large, box?.x1 ?? 0, carriedOn, together) : null;
    const unstacked = unstacking ? guarded(owned.params, 'standing the large objects clear of what was carried on', unstacking) : { params: owned.params, notes: [] };
    if (unstacking && unstacked.params === unstacking.params) f.notes.push(...unstacking.notes);
    owned = { params: unstacked.params };
    if (where?.tops) {
      // What lies on a prop the place moved or left out goes with it, and what this shot stages over a table the last
      // shot left standing here lies on that table (KI-983).
      const ids = new Set([...carriedOn].map((y) => y.id));
      const onLeft = ontoCarried(lyingOn(posed.params, owned.params), lit.params, ids, where, a.large);
      const put = guarded(owned.params, 'putting things on what was left here', onLeft);
      if (put.params === onLeft.params) f.notes.push(...onLeft.notes);
      owned = { params: put.params };
      carriedOn.clear();
      for (const y of owned.params.props) if (ids.has(y.id)) carriedOn.add(y);
    }
    const restsNow = where?.tops && a.grounded ? (prop: StageProp) => !propIssues({ ...owned.params, props: [prop] }, withTops(where, owned.params), a.maxPropHeight, true, a.large).length : rests;
    // Copies of one drawing side by side, never one over the other (KI-808): the plan's two sacks of cash on one spot
    // were one sack, and the place carried them on so. What the place carried on stays where it was left; a copy set
    // beside the others keeps to the line it rests on, in the camera's picture, where the shot is as good as before in all else.
    const copying = copiesApart(owned.params, {
      ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
      surfaces: where,
      ...(isLarge ? { large: isLarge } : {}),
      fixed: carriedOn,
      fixedWhy: 'the two are where the place left them at the cut',
      sceneMs,
      ...(restsNow ? { rests: restsNow } : {}),
      avoid: box,
      ok: (before, after) => !!asGood(before, after, sceneMs, 0, sceneMs, { corner: box, band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) }),
    });
    const copied = guarded(owned.params, 'setting copies of one drawing side by side', copying);
    if (copied.params === copying.params) f.notes.push(...copying.notes);
    owned = { params: copied.params };
    // Whoever was in this place before is drawn at their size there (KI-763), whoever is new to it scaled with them...
    const sizing = a.places && place ? keepSizes(owned.params, sizings.get(place)) : null;
    const atSize = sizing ? guarded(owned.params, 'keeping people at their size', sizing) : { params: owned.params, notes: [] };
    if (sizing && atSize.params === sizing.params) f.notes.push(...sizing.notes);
    // ...and stands where they stood (CUT-2): a cut back to a place never moves its people (their heads where they were,
    // facing as they now do).
    const holding = a.places && place ? keepBlocking(atSize.params, blocking.get(place), headAt) : null;
    const held = holding ? guarded(atSize.params, 'keeping people where they stood', holding) : { params: atSize.params, notes: [] };
    if (holding && held.params === holding.params) f.notes.push(...holding.notes);
    // Someone new to this place stands where a later shot of it needs them (KI-774), so that shot does not move them.
    const spotting = a.places && place && spots.get(place)?.size ? standWhereNeeded(held.params, blocking.get(place), spots.get(place)!, headAt) : null;
    const atSpots = spotting ? guarded(held.params, 'putting people where a later shot of the place needs them', spotting) : { params: held.params, notes: [] };
    if (spotting && atSpots.params === spotting.params) f.notes.push(...spotting.notes);
    // Everyone not handling a danger stands clear of it where it lies (THREAT-1, KI-835): the plan kept them back from
    // where it staged it, but here they stand where they stood in the place, and it lies where it was set down.
    // A danger the place carried on into this shot is one here too (DANGER-2, KI-850).
    const danger = a.places && dangerKeys.size
      ? dangerAsBuilt(atSpots.params, dangerOf.get(x.id), {
          keys: dangerKeys,
          own: new Set(f.params.props.map((y) => y.id)),
          ownKeys: new Set(f.params.props.flatMap((y) => (y.attachTo === undefined ? [needOfPath(y.sprite)?.key ?? ''] : []))),
          sceneMs,
          handles: handles(x.id),
        })
      : dangerOf.get(x.id);
    // People leave a danger's place (DANGER-4, KI-863): with it lying there from the shot's opening, each of its
    // watchers the shot does not need is left out (the walks at a cut take them off); those it needs stay, kept back.
    const needsHere = keeps(x.id);
    // Never the last of the story's people where the channel wants them in every shot (KI-887): they stay, kept back.
    const enough = a.people ? (q: RenderStageParams) => presentShare(q, sceneMs) >= PEOPLE_MIN_SHARE : undefined;
    const dangerLeave = a.places && danger ? clearedOut(atSpots.params, danger, { sceneMs, ...(needsHere ? { kept: needsHere } : {}), ...(enough ? { enough } : {}) }) : null;
    const leftOut = dangerLeave && dangerLeave.params !== atSpots.params ? guarded(atSpots.params, "leaving people out of a danger's place", dangerLeave) : atSpots;
    const wentOut = !!dangerLeave && leftOut.params === dangerLeave.params && dangerLeave.params !== atSpots.params;
    if (wentOut || dangerLeave?.params === atSpots.params) f.notes.push(...(dangerLeave?.notes ?? []));
    const dangerHere = wentOut ? dangerLeave.danger : danger;
    const backing = a.places && dangerHere ? keptBackAsBuilt(leftOut.params, dangerHere, { sceneMs, safe: dangerSafe(leftOut.params, where?.stand, box) }) : null;
    const backed = backing && backing.params !== leftOut.params ? guarded(leftOut.params, 'keeping people back from a danger', backing) : { params: leftOut.params };
    if (backing && backed.params === backing.params) f.notes.push(...backing.notes);
    // Wary while it is there, as drawn (DANGER-2): a calm pose, or one drawn as their base drawing, becomes the most
    // telling wary drawing of theirs the story shows that is not.
    // Each wary drawing drawn at its size, its head kept, as a pose kept at a cut is.
    const waryAt = a.places && dangerHere ? waryAsBuilt(backed.params, dangerHere, { sceneMs, ...waryOpts }) : null;
    const resized = (q: RenderStageParams) => { const scaled = a.poseScale ? withPoseScales(q, a.poseScale) : q; return a.poseHead ? withHeadsKept(scaled, a.poseHead) : scaled; };
    const waring = waryAt && waryAt.params !== backed.params ? { ...waryAt, params: resized(waryAt.params) } : waryAt;
    const spotted = waring && waring.params !== backed.params ? guarded(backed.params, 'making people wary beside a danger', waring) : backed;
    if (waring && (spotted.params === waring.params || !waring.wary.length)) f.notes.push(...waring.notes);
    if (dangerHere) {
      const moved = backing && backed.params === backing.params ? backing.notes.length : 0;
      const wary = waring && spotted.params === waring.params ? waring.wary.length : 0;
      dangers.set(x.id, { ...dangerHere, moved: dangerHere.moved + moved, wary: dangerHere.wary + wary });
    }
    // People spaced by their drawings' real widths, beside a large object rather than in front of it (STAGE-1b); the
    // people already standing here at the cut keep their spot, and the newcomers make room (KI-740).
    // With the narrator on screen, no one stands in his corner (KI-760), nor in the room for a presenter beat of his.
    // With room for the poses they take in the place's later shots, so that none of those shots moves them (KI-764).
    // Each later pose about the person's head (KI-819): a cut within the place keeps the head where it is; each the way
    // the staging will face them in its shot, turning to its group.
    const later = a.places ? posesAhead(spotted.params, ahead.slice(i + 1), headAt, { held: hold, seated: a.seated, sceneMs, lengths: lengths.slice(i + 1) }) : undefined;
    // On the stretch of floor the set's people can stand on, where it says (KI-694), clear of the solid things standing at
    // their feet (KI-709).
    const floor = where?.stand ? ([where.stand.x0, where.stand.x1] as const) : undefined;
    const spaceFrom = (edge: number | undefined, solids: readonly (Solid & { except?: ReadonlySet<string> })[], withLater = true, squeeze = false, front = false) => (a.spriteAspect ? spaceActors(spotted.params, a.spriteAspect, a.large?.sprites, where?.keepClear, hold, edge, withLater ? later : undefined, squeeze, floor, solids, headAt, front) : null);
    // The spacing found no room for them all: it says so and moves no one.
    const noRoom = (s: ReturnType<typeof spaceFrom>) => !!s && s.notes.length > 0 && s.params === spotted.params;
    // The ways of spacing them, from the one that keeps the most (`level`): with room for the poses they take in the
    // place's later shots (0), by this shot's own poses (1), squeezed (2); squeezed in front of the large objects where
    // two would else be left in each other (`front`, KI-892).
    const spaceAll = (solids: readonly (Solid & { except?: ReadonlySet<string> })[], level: 0 | 1 | 2, front = false) => {
      const roomSpacing = spaceFrom(box?.x1, solids);
      // No room for them all beside the room for his presenter beat: this shot keeps his corner clear only, and its
      // people are spaced beside that.
      const crowded = roomy && noRoom(roomSpacing);
      const edge = crowded ? corner!.x1 : box?.x1;
      const spacedAhead = crowded ? spaceFrom(edge, solids) : roomSpacing;
      // No room for them all with the poses they take in the place's later shots as well: spaced by this shot's own
      // poses, so that no one stands on anyone here (a later shot of the place may move them): render 4's pilot and two
      // masked men back on the roof (SH040) were left overlapping.
      const ownPoses = level >= 1 && later?.size && noRoom(spacedAhead) ? spaceFrom(edge, solids, false) : null;
      const fitted = ownPoses && !noRoom(ownPoses) ? ownPoses : spacedAhead;
      // Still no room for them all within the overlap rule: squeezed evenly a little past it, by this shot's own poses,
      // rather than left where they stand (KI-774): render 4's SH044 left a phone analyst and two masked men walking on
      // beside him 4.9% and 10.4% of the frame into each other.
      const squeezing = level >= 2 && noRoom(fitted) ? spaceFrom(edge, solids, false, true, front) : null;
      return { spacing: squeezing && !noRoom(squeezing) ? squeezing : fitted, roomSpacing, crowded, ownPoses, squeezing };
    };
    // Clear of every solid thing at their feet (KI-709), the solid things giving way before anything else does: where
    // there is no room for them all clear of them, the one standing furthest back gives way, then the next, before the
    // room for the poses of the place's later shots does (that would move them at the next cut: render 4's fast-food
    // counter, rebuilt with its tables kept clear, moved three people by up to 14% of the frame at its cut). Nor does a
    // solid thing move someone already standing here at the cut: one that would gives way.
    const atFeet = solidsAtFeet(where);
    const xsOf = (s: ReturnType<typeof spaceFrom>) => new Map((s?.params ?? spotted.params).actors.map((q) => [q.id, q.x]));
    const heldStill = (s: ReturnType<typeof spaceFrom>, base: ReturnType<typeof spaceFrom>) => {
      const [xs, was] = [xsOf(s), xsOf(base)];
      return [...hold].every((id) => Math.abs((xs.get(id) ?? 0) - (was.get(id) ?? 0)) < HELD_STILL);
    };
    // Clear of each danger a watcher is on stage with, too (KI-860): its watchers kept out of its clearance as out of a
    // solid thing at their feet, whoever handles it standing where they do. The dangers give way last: only where there
    // is no room for them all clear of them at all, squeezed or not; then half as far back, before not at all (a crowd
    // spread evenly across the frame would stand someone on it).
    const zones = a.places && dangerHere ? dangerZones(spotted.params, dangerHere, sceneMs) : [];
    const tiers = zones.length && dangerHere ? [zones, dangerZones(spotted.params, dangerHere, sceneMs, 0.5), []] : [[]];
    // Whether a solid thing gave way so as not to move someone already standing here at the cut (not only for want of room).
    let forHeld = false;
    const search = (front: boolean): { run: ReturnType<typeof spaceAll>; k: number; z: (typeof zones)[number][] } | null => {
      for (const z of tiers) {
        for (const level of front ? ([2] as const) : later?.size ? ([0, 1, 2] as const) : ([0, 2] as const)) {
          const base = spaceAll(z, level, front);
          for (let k = atFeet.length; k >= 0; k--) {
            const r = k ? spaceAll([...z, ...atFeet.slice(0, k)], level, front) : base;
            if (noRoom(r.spacing)) continue;
            if (k && hold.size && !heldStill(r.spacing, base.spacing)) {
              forHeld = true;
              continue;
            }
            return { run: r, k, z };
          }
        }
      }
      return null;
    };
    let found = search(false);
    // No room for them all beside the large objects at all, the solid things and dangers given way and squeezed, and two
    // of them standing in each other: in front of the large objects, the same ways given way in the same order (KI-892),
    // only once nothing else has room, so that every shot that had it is spaced as before.
    if (!found) {
      forHeld = false;
      found = search(true);
    }
    const keptClear = found?.k ?? atFeet.length;
    const zonesKept: (typeof zones)[number][] = found?.z ?? [];
    // No room for them all at all: left as they stand, the note saying what is wrong where.
    const run = found?.run ?? spaceAll(atFeet, 2);
    const gaveWay = atFeet.slice(keptClear).map((k) => k.label);
    // The solid things (and dangers) the spacing kept people out of.
    const keptSolids = [...zonesKept, ...atFeet.slice(0, keptClear)];
    const { spacing, roomSpacing, crowded, ownPoses, squeezing } = run;
    const spaced = spacing ? guarded(spotted.params, 'spacing the people', spacing) : { params: spotted.params, notes: [] };
    if (spacing && spaced.params === spacing.params) {
      if (spacing === ownPoses || (spacing === squeezing && later?.size)) f.notes.push("no room for them all beside each other with the poses they take in this place's later shots: spaced by this shot's own poses (KI-764)");
      f.notes.push(...(crowded ? spacing.notes : ofBox(spacing.notes)));
    }
    if (gaveWay.length && !noRoom(spacing)) f.notes.push(`no room for them all clear of ${gaveWay.join(', ')}${forHeld ? ' without moving whoever is already standing here at the cut' : ''}: not kept clear in this shot (KI-709)`);
    if (zones.length && zonesKept !== zones && !noRoom(spacing)) f.notes.push(`no room for them all clear of ${[...new Set(zones.map((z) => z.label))].join(', ')}: ${zonesKept.length ? 'kept half as far back' : 'not kept clear'} in this shot (KI-860)`);
    // People drawn on the move walk on and off (SYS-1): someone popping up or shrinking away mid-stride walks on or off by
    // the nearer side (the other where the narrator's corner is), where the way is clear (below).
    const strolling = a.places ? walksOnAndOff(spaced.params, { hold, narrator: corner ? (corner.x0 + corner.x1 < 1 ? 'left' : 'right') : null }) : null;
    const strolled = strolling && strolling.params !== spaced.params ? guarded(spaced.params, 'walking on and off the people drawn on the move', strolling) : { params: spaced.params, notes: [] };
    const strolledOff = strolling && strolled.params === strolling.params ? strolling.off : new Set<string>();
    if (strolling && strolled.params === strolling.params) f.notes.push(...strolling.notes);
    // The walk-offs added before the cut go by the side with fewer people in the way where everyone now stands (KI-772):
    // the side was picked before the spacing moved anyone.
    const picked = new Set(left.params.actors.filter((x) => x.exit && !stayed.params.actors.some((y) => y.id === x.id && y.exit)).map((x) => x.id));
    const siding = picked.size ? walkOffSides(strolled.params, picked) : null;
    const walked = siding ? guarded(strolled.params, 'picking the side people walk off by', siding) : { params: strolled.params, notes: [] };
    if (siding && walked.params === siding.params) f.notes.push(...siding.notes);
    // No one comes on or goes off through someone (KI-749): where everyone now stands, a walk on or off that would slide
    // across someone is a pop where they stand instead (a walk off the build added goes by the other side where that is
    // clear). The spacing and the narrator's corner keep everyone's left to right order, so who is in whose way holds.
    // (The walks off the build chose for people drawn on the move may go by the other side too.) Nor past what the shot
    // keeps clear for the narrator (KI-814): he is drawn over the stage, and a walk by his side slides behind him. Decided
    // here, before anyone stands up, turns or is given a pose for the way they come on or go off, where they will stand
    // once his corner is cleared (walksPastCorner).
    const past = box ? (q: StageActor, way: 'on' | 'off') => walksPastCorner(walked.params, q, way, sceneMs, box, RENDER_LIMITS.fps, motion, a.spriteAspect) : undefined;
    const ways = waysClear(walked.params, { motion, picked: strolledOff.size ? new Set([...picked, ...strolledOff]) : picked, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(past ? { past } : {}) });
    const sided = ways.params !== walked.params ? guarded(walked.params, 'keeping the ways on and off clear of people', ways) : walked;
    if (ways.params !== walked.params && sided.params === ways.params) f.notes.push(...ofBox(ways.notes));
    // Someone already standing here at the cut whom the plan has walk across the place, drawn walking, walks there from
    // where they stood (KI-844), where the walk passes no one and the shot is as good with it in all else the spacing
    // checks (no one more overlapping, in the narrator's corner, in front of a large object or in a solid thing, nor off
    // the floor; with room for the poses of the place's later shots where the spacing kept it), and no walker's head put
    // on the set's painted lines or made worse there (KI-829: they stand there on into the place's later shots, where
    // nothing moves them off, story 1's robber at the glass roof 13-17% on them in eight shots); else the nearest spot to
    // the plan's where it is. Not where the spacing had to squeeze them or found no room for them all, nor beside a danger
    // (where everyone stands was kept back from it).
    // In front of all of a large object but its tips, too (FRONT-1, KI-888), its ends giving way where people stood at
    // the cut: story 1 rebuilt on render 4's sets walked a helicopter crewman back across the hangar to stand in front of
    // a helicopter after the spacing had stood him beside it, and the hangar's later shots kept him there.
    const walkFaults = (q: RenderStageParams) => spacingFaults(q, a.spriteAspect!, a.large?.sprites, where?.keepClear, crowded ? corner!.x1 : box?.x1, spacing === ownPoses ? undefined : later, keptSolids, hold, headAt, sided.params);
    const onFloor = (q: StageActor) => q.x >= Math.max(STAND_EDGE, floor?.[0] ?? 0) && q.x <= Math.min(1 - STAND_EDGE, floor?.[1] ?? 1);
    const walkField = a.heads && a.spriteAspect && sided.params.set.background ? a.heads.field(sided.params.set.background) : undefined;
    const headOf = (q: StageActor) => (walkField ? personContact(q, sceneMs, { field: walkField, shape: a.heads!.shape, aspect: a.spriteAspect! }) : null);
    const walkOk = (before: RenderStageParams, after: RenderStageParams) => {
      if (!after.actors.every((q) => !q.walk || onFloor(q))) return false;
      const [u, v] = [walkFaults(before), walkFaults(after)];
      if (v.overlaps > u.overlaps || v.inFront > u.inFront || v.inCorner > u.inCorner || v.inSolid > u.inSolid || v.atEnds > u.atEnds) return false;
      for (const q of after.actors) {
        const was = before.actors.find((y) => y.id === q.id);
        if (!q.walk || !was || was.walk) continue;
        // Where they stand once there, as on into the place's later shots (the walk itself is a moment).
        const c = headOf({ ...q, walk: undefined });
        if (c !== null && c >= HEAD_LINES.over && c > (headOf(was) ?? 0)) return false;
      }
      return true;
    };
    const crossing = a.places && place && a.spriteAspect && hold.size && !danger && spacing !== squeezing && !noRoom(spacing) ? walksAcross(sided.params, atSize.params, sceneMs, { hold, ok: walkOk, passes: (q, all) => passedAcross(q, all, { motion, aspect: a.spriteAspect! }) }) : null;
    const across = crossing && crossing.params !== sided.params ? guarded(sided.params, 'walking people across the place', crossing) : { params: sided.params, notes: [] };
    if (crossing && crossing.params !== sided.params && across.params === crossing.params) f.notes.push(...crossing.notes);
    // Someone taking up a thing out of reach walks over to it first, where there is time and a walking drawing of theirs
    // holding what they hold, each walk kept as KI-844's are (KI-861): story 1's masked man took up the sack of cash from
    // the table 2.2 of his heights away, the sack vanishing as his drawing changed. Not where the spacing had to squeeze
    // them or found no room for them all, nor beside a danger.
    const takeHas = (sprite: string) => has(sprite) && !a.offModel?.(sprite);
    const taking =
      a.places && place && a.spriteAspect && drawn && !danger && spacing !== squeezing && !noRoom(spacing)
        ? walksToTake(across.params, sceneMs, {
            walking: (sprite) => {
              const who = whoOf(sprite);
              return who ? walkFor(sprite, drawn.get(who) ?? new Map<string, number>(), takeHas) : null;
            },
            ok: walkOk,
            passes: (q, all) => passedAcross(q, all, { motion, aspect: a.spriteAspect! }),
            poseScale: a.poseScale,
            large: isLarge,
            aspect: a.spriteAspect,
          })
        : null;
    const takeParams = taking && taking.params !== across.params ? (a.poseScale ? withPoseScales(taking.params, a.poseScale) : taking.params) : null;
    const toTake = taking && takeParams ? guarded(across.params, 'walking people over to what they take up', { ...taking, params: takeParams }) : { params: across.params, notes: [] };
    if (taking && takeParams && toTake.params === takeParams) f.notes.push(...taking.notes);
    // No one walks on the spot (SYS-1): a pose drawn on the move shows while its person moves, walking on, across or off;
    // held while they stand it gives way to a standing pose of theirs holding the same things, drawn at its size;
    // beside a danger, with none to stand in in the shot, the wary drawing they hold there (KI-860).
    const watching = dangerHere?.watchers.length ? new Set(dangerHere.watchers) : null;
    const standIn = watching ? (y: StageActor) => (watching.has(y.id) ? waryPick(y, waryOpts) : undefined) : undefined;
    const stilling = drawn ? stillWhenStanding(toTake.params, sceneMs, { drawn, has, poseScale: a.poseScale, standIn }) : null;
    const stillParams = stilling && stilling.params !== toTake.params ? (a.poseScale ? withPoseScales(stilling.params, a.poseScale) : stilling.params) : null;
    const stood = stilling && stillParams ? guarded(toTake.params, 'standing the people drawn on the move', { ...stilling, params: stillParams }) : { params: toTake.params, notes: [] };
    if (stilling && (stillParams ? stood.params === stillParams : true)) f.notes.push(...stilling.notes);
    // ...and someone walking on or off by a side in a standing drawing walks in a drawing of theirs on the move holding
    // what it holds, while they move (KI-859), drawn at its size; one with none such still glides, and a note says so.
    const striding = drawn ? walksInStride(stood.params, sceneMs, { drawn, has: (sprite) => has(sprite) && !a.offModel?.(sprite), poseScale: a.poseScale }) : null;
    const strideParams = striding && striding.params !== stood.params ? (a.poseScale ? withPoseScales(striding.params, a.poseScale) : striding.params) : null;
    const strode = striding && strideParams ? guarded(stood.params, 'walking people on and off in a walking drawing', { ...striding, params: strideParams }) : { params: stood.params, notes: [] };
    if (striding && (strideParams ? strode.params === strideParams : true)) f.notes.push(...striding.notes);
    // Everyone faces the action where they now stand, turning round where that changes (KI-740); each turn starts a
    // pose, whose head is kept in place (KI-735).
    // ...and anyone kept back from a danger faces it (THREAT-1, KI-835).
    // Someone looking at a thing, or pointing to it, faces it (KI-983), where the last build of the story found it to
    // lie in the end, if it built this shot (`told`); a danger beside them wins.
    const things = a.places ? (told.get(x.id) ?? facingThings(strode.params, a.about?.get(x.id), unturned)) : new Map<string, Toward>();
    const dangersAt = facingDanger(strode.params, dangerHere);
    const faceWith = (toward: Map<string, Toward>) => faceTheAction(strode.params, sceneMs, hold, a.seated, toward);
    const turning = a.places ? faceWith(new Map([...things, ...dangersAt])) : null;
    const turnedRaw = turning ? guarded(strode.params, 'facing the action', turning) : { params: strode.params, notes: [] };
    if (turning && turnedRaw.params === turning.params) f.notes.push(...turning.notes);
    // Whom the thing turns another way than they would face without it. The note waits until everything lies where it
    // will (below): the captions and the narrator's corner may still move the thing to their other side.
    const byThings = things.size > 0 && turnedRaw.params === turning?.params;
    const byGroup = byThings ? faceWith(dangersAt).params.actors : null;
    const faces = (y: StageActor) => `${!!y.flip}:${y.turns ?? []}`;
    const toThings = byGroup ? turnedRaw.params.actors.filter((y, k) => faces(y) !== faces(byGroup[k]!)) : [];
    if (a.places) facedAt.set(x.id, { people: new Set(strode.params.actors.map((y) => y.id)), toward: things, turned: new Set(toThings.map((y) => y.id)), dangers: dangersAt });
    // A pose added since (standing up to walk off, a turn) keeps the head in place too...
    const headsKept = a.poseHead ? guarded(turnedRaw.params, 'keeping each head in place at a turn', { params: withHeadsKept(turnedRaw.params, a.poseHead) }).params : turnedRaw.params;
    // ...as far as the people beside them allow (KI-768): a turn swings the drawing under the head, which the spacing did
    // not measure, so it pivots between the head and the drawing's middle where it stays within the overlap rule.
    const turnRoom = a.places && a.poseHead && a.spriteAspect ? turnsKeptClear(headsKept, a.spriteAspect, later, headAt) : null;
    const roomTurned = turnRoom ? guarded(headsKept, 'keeping the turns clear of the people beside them', turnRoom) : { params: headsKept, notes: [] };
    if (turnRoom && roomTurned.params === turnRoom.params) f.notes.push(...turnRoom.notes);
    // Heads off the set's painted lines (KI-829), now that everyone stands and faces where they will: someone new to the
    // place whose head the outline of a thing painted in the set runs along or ends at (the hangar's tail rotor on the
    // crew's crowns) stands a little aside, alone or with the people beside them, each move checked as the spacing
    // checks its own (no one more overlapping, in front of a large object, in the narrator's corner or in a solid thing,
    // the left to right order kept, on the floor's stretch). Not someone already standing here at the cut, nor one a
    // later shot of the place needs where they stand, nor one seated; nor where the spacing had to squeeze them or found
    // no room for them all: the place's next shot may space them again, undoing the move at its cut (story 1's bank,
    // SH038: two masked men left overlapping, the right one moved 2% of the frame off the cash cage's bars, squeezed back
    // at the next cut, his head jumping 3.5% of the frame). Nor does a move bring anyone nearer someone on stage with them
    // where that leaves less than AIR between their drawings, counting whoever stood here at the end of the place's shot
    // just before and is not in this one (they may stay on to walk off after the cut, KI-792): crowded so, the place's
    // later shots had no way on or off clear of them (775 random stories: 5 more people popping up, shrinking away or out
    // and back at a cut).
    const facedAll = roomTurned.params;
    const headField = a.heads && a.places && a.spriteAspect && facedAll.set.background ? a.heads.field(facedAll.set.background) : undefined;
    const heading = headField && spacing !== squeezing && !noRoom(spacing)
      ? (() => {
          const usedLater = spacing === ownPoses ? undefined : later;
          const usedEdge = crowded ? corner!.x1 : box?.x1;
          const usedSolids = keptSolids;
          const faultsOf = (q: RenderStageParams) => spacingFaults(q, a.spriteAspect!, a.large?.sprites, where?.keepClear, usedEdge, usedLater, usedSolids, hold, headAt, facedAll);
          const lo = Math.max(STAND_EDGE, floor?.[0] ?? 0);
          const hi = Math.min(1 - STAND_EDGE, floor?.[1] ?? 1);
          const keep = keptForHeads(facedAll, hold, spots.get(place), a.seated);
          const halfOf = (q: StageActor) => Math.max(0, ...q.poses.map((y) => (q.height * (a.spriteAspect!(y.sprite) ?? 0)) / FRAME_ASPECT / 2));
          const here = new Set(facedAll.actors.map(personOf));
          const stillHere = !dip && lastStage && placeOfSet(lastStage.params.set) === place ? lastStage.params.actors.filter((q) => !q.exit && !here.has(personOf(q))) : [];
          return headsClear(facedAll, sceneMs, {
            field: headField,
            shape: a.heads!.shape,
            aspect: a.spriteAspect!,
            keep,
            ok: (before, after) => movesKept(before, after, { lo, hi, halfOf, stillHere, faultsOf }),
          });
        })()
      : null;
    const headed = heading?.moved.length ? guarded(facedAll, "keeping heads off the set's painted lines", heading) : { params: facedAll, notes: [] };
    if (heading?.moved.length && headed.params === heading.params) f.notes.push(...heading.notes);
    const turned = headed.params;
    // A straight cut to the same place opens on the last shot's framing unless the framing changes plainly (CUT-5,
    // KI-734): story 1's hand-made cut had to fix every small change of zoom or aim at such a cut, which read as a jump.
    // Or it cuts in or out from it, where that changes the shot's own opening less (KI-854).
    const carrying = a.places ? continuousFraming(turned, lastFraming) : null;
    const carried = carrying ? guarded(turned, 'carrying the camera on', carrying) : { params: turned, notes: [] };
    if (carrying && carried.params === carrying.params) f.notes.push(...carrying.notes);
    // A flight shot that opens on the last shot's framing pulls back from it to the whole place (KI-802).
    const pulling = wide[i] && carrying?.how === 'carried' && carried.params === carrying.params && carried.params !== turned ? pulledBack(carried.params, sceneMs) : null;
    const pulled = pulling && pulling.params !== carried.params ? guarded(carried.params, 'pulling the camera back for what flies', pulling) : { params: carried.params, notes: [] };
    if (pulling && pulling.params !== carried.params && pulled.params === pulling.params) f.notes.push(...pulling.notes);
    // The large things the shot is about (its words name what they are) marked held: the camera holds them whole with its
    // people, here and in every later change of camera (FRAME-1, KI-837). Absent: the scene as it was.
    const marked = a.about ? markHeld(pulled.params, a.about.get(x.id), a.spriteAspect) : pulled.params;
    const pre = guarded(pulled.params, 'framing the actors', keepActorsInFrame(marked, a.spriteAspect));
    const moved = ensureMotion(pre.params, sceneMs, maxHold, motion, a.spriteAspect);
    const post = guarded(moved.params, 'framing the actors', keepActorsInFrame(moved.params, a.spriteAspect));
    const heldThere = post.params.props.filter((q) => q.held);
    if (heldThere.length) {
      // Said where holding them changed the framing the people alone would have had.
      const keysOf = (q: RenderStageParams) => JSON.stringify(q.camera.keys);
      const alone = keepActorsInFrame(markHeld(moved.params, undefined), a.spriteAspect).params;
      if (keysOf(pre.params) !== keysOf(keepActorsInFrame(markHeld(pulled.params, undefined), a.spriteAspect).params) || keysOf(post.params) !== keysOf(alone)) {
        const held = [...new Set(heldThere.map((q) => thingName(q.sprite)))];
        f.notes.push(`the camera holds ${held.join(' and ')} whole: the shot is about ${held.length > 1 ? 'them' : 'it'} (FRAME-1, KI-837)`);
      }
    }
    // Nothing that must be seen under the burned captions (KI-739): once the camera is final, a prop under the band is set
    // down clear of it all through the shot (and clear of the narrator's corner, which would only move it back).
    const banding = a.captions ? clearCaptionBand(post.params, sceneMs, a.captions, { surfaces: where, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}), avoid: box }) : null;
    const banded = banding?.moved ? guarded(post.params, 'clearing the captions band', banding) : { params: post.params, notes: [] };
    if (banding?.moved && banded.params === banding.params) f.notes.push(...banding.notes);
    // His corner kept clear here, once the camera is final and before the place remembers anything (KI-760): whatever
    // still meets it (a prop, a pop, a camera key showing a person in it) moved, in every shot alike, so the next shot of
    // the place carries on from the cleared one. Where the room for his presenter beat cannot be kept clear too, his corner
    // alone is.
    const clearOpts = { maxHold, motion, where, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}), band: a.captions ?? null };
    const roomed = box && !crowded ? clearedFor(banded.params, sceneMs, box, clearOpts) : null;
    const cornerOnly = crowded || (roomy && !!roomed && !roomed.cleared);
    const clearing = cornerOnly ? clearedFor(banded.params, sceneMs, corner!, clearOpts) : roomed;
    const why = crowded ? roomSpacing!.notes : cornerOnly ? roomed!.notes : null;
    if (why) f.notes.push(`the room for the narrator's presenter beat could not be kept clear here (${ofBox(why).join('; ')}): his corner only (KI-760)`);
    const clearBox = cornerOnly ? corner : box;
    keptBoxes[i] = clearBox;
    const cornered = clearing?.cleared && clearing.changed ? guarded(banded.params, clearBox === corner ? "keeping the narrator's corner clear" : "keeping the narrator's corner and the room for his presenter beat clear", clearing) : { params: banded.params, notes: [] };
    const clearedHere = !!clearing?.cleared && clearing.changed && cornered.params === clearing.params;
    if (clearedHere) f.notes.push(...(clearBox === corner ? clearing!.notes : ofBox(clearing!.notes)));
    // A thing someone takes up still out of reach, now that everyone and everything stands where they will (KI-861), stays
    // where it is: they have their own (no time, or no room, to walk over to it).
    const reaching = a.places ? leftOutOfReach(cornered.params, sceneMs, { large: isLarge, aspect: a.spriteAspect }) : null;
    const reached = reaching && reaching.params !== cornered.params ? guarded(cornered.params, 'leaving what is out of reach where it is', reaching) : { params: cornered.params, notes: [] };
    if (reaching && reaching.params !== cornered.params && reached.params === reaching.params) f.notes.push(...reaching.notes);
    // Each thought bubble kept with its thinker, now that everyone has moved and the camera is final (KI-806): as far as
    // they moved, in view and clear of what the shot keeps clear on screen, up only while they are on.
    const thinking = thinkers.size ? thoughtsFollow(reached.params, { thinkers, sceneMs, avoid: [clearBox, a.captions] }) : null;
    const thought = thinking?.changed ? guarded(reached.params, 'keeping each thought bubble with its thinker', thinking) : { params: reached.params, notes: [] };
    const thoughtHere = !!thinking?.changed && thought.params === thinking.params;
    if (thoughtHere) f.notes.push(...thinking!.notes);
    // The camera at a camera's pace, now that it is final (KI-825): a shot opening on the last one's framing of its place
    // moves on from it no faster than a camera does, and the camera never moves in and straight back out (or out and back
    // in). Each change is checked as a join is (asGood): no one cut off more, nothing into the narrator's corner or under
    // the captions, no longer still.
    const paceOpts: JoinOpts = { corner: clearBox, band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const openedOnLast = !!lastFraming && placeOfSet(thought.params.set) === lastFraming.place && !!thought.params.camera.keys[0] && sameFraming(thought.params.camera.keys[0], lastFraming);
    // Or cuts in or out from it (KI-854): its first move sets off from the framing the cut chose, at a camera's pace too.
    const cutOpened = !openedOnLast && carrying?.how === 'cut' && carried.params === carrying.params && !!thought.params.camera.keys[0] && sameFraming(thought.params.camera.keys[0], carrying.params.camera.keys[0]!);
    const keysHold = (keys: StageCameraKey[]) => !!asGood(thought.params, { ...thought.params, camera: { keys } }, sceneMs, 0, sceneMs, paceOpts);
    // The next shot of this place opening on a small change from where this one ends runs on from it (KI-760, KI-841):
    // mending a breath here keeps that framing where any way does (KI-853).
    const next = finals[i + 1];
    const ends = framingAfter(thought.params, sceneMs);
    // How long this shot is seen (its length less a dip's fade at either end): out of a short one, the next shot of the
    // place carries its framing on however plainly its own opening changes it (SHORT-1, KI-879).
    const seenMs = sceneMs - (x.transitionIn === 'dip' ? TRANSITION_MS : 0) - (dressed.scenes[i + 1]?.transitionIn === 'dip' ? TRANSITION_MS : 0);
    const shortHere = seenMs < FRAMING_CUT.shortSeenMs;
    const runsOn = !!a.places && !!next && !!ends && dressed.scenes[i + 1]?.transitionIn !== 'dip' && placeOfSet(next.params.set) === ends.place && !!next.params.camera.keys[0] && (shortHere || !plainChange(next.params.camera.keys[0], ends));
    const steadying = steadyCamera(thought.params.camera.keys, sceneMs, openedOnLast || cutOpened, keysHold, runsOn, cutOpened);
    // Cut straight to the framing its first move went to (a plain change at the cut): no join brings the slide back.
    const cutIn = openedOnLast && !steadying.opened;
    f.notes.push(...steadying.notes);
    f.notes.push(...paceLeftNotes(steadying.left));
    const paced = steadying.notes.length ? { ...thought.params, camera: { keys: steadying.keys } } : thought.params;
    const framed = { params: paced, changed: pre.changed + post.changed, stoodIn: pre.params === pulled.params ? 0 : pre.moved };
    // Faces and hands above the captions, by the camera (KI-894): once the camera is final for the shot (everyone
    // framed, the narrator's corner cleared, at a camera's pace) and before its cut is joined, a shot with a face or
    // hands under the band is re-framed by the smallest change that clears them (captions-camera.ts). Only the camera
    // moves. A candidate holds when it is as good as the shot was (asGood, without its captions test: the pass has its
    // own, stricter, test of the people) and, beyond that: nothing new in the narrator's own corner where the shot
    // keeps the larger room for his presenter beat clear, no new wobble, still a framing that keeping everyone in frame
    // leaves alone (so no later framing of the actors undoes it), a plain cut-in still plain or the very framing cut
    // from, and every thought bubble still with its thinker.
    const look = { ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const thoughtsKept = (q: RenderStageParams) => !thinkers.size || !thoughtsFollow(q, { thinkers, sceneMs, avoid: [clearBox, a.captions] }).changed;
    const facesOk = (before: RenderStageParams, after: RenderStageParams): boolean => {
      const q = asGood(before, after, sceneMs, 0, sceneMs, { corner: clearBox, band: null, maxHold, motion, ...look });
      if (!q) return false;
      if (corner && clearBox !== corner) {
        const was = new Set(cornerFrames(before, sceneMs, corner, RENDER_LIMITS.fps, 'clear', a.spriteAspect, motion));
        if (cornerFrames(q, sceneMs, corner, RENDER_LIMITS.fps, 'clear', a.spriteAspect, motion).some((frame) => !was.has(frame))) return false;
      }
      if (wobbles(q.camera.keys).length > wobbles(before.camera.keys).length) return false;
      if (!keepActorsInFrame(before, a.spriteAspect).changed && keepActorsInFrame(q, a.spriteAspect).changed) return false;
      const [k0, q0] = [before.camera.keys[0]!, q.camera.keys[0]!];
      if (lastFraming && placeOfSet(before.set) === lastFraming.place && !lastFraming.short && plainChange(k0, lastFraming) && !plainChange(q0, lastFraming) && !sameFraming(q0, lastFraming)) return false;
      return thoughtsKept(after) || !thoughtsKept(before);
    };
    // A shot pulled wide for a flight is not touched, nor one the whole-story guard has the pass give way in
    // (`facesOff`, buildScenes). After a straight cut within the place, opening on the last shot's framing is one of
    // the ways tried.
    const facing = a.captions && !wide[i] && !(facesOff === 'all' || facesOff.has(x.id)) ? facesClear(paced, sceneMs, a.captions, { ...look, carry: lastFraming && !lastFraming.short && placeOfSet(paced.set) === lastFraming.place && x.transitionIn !== 'dip' ? lastFraming : null, ok: facesOk }) : null;
    const facesKept = facing?.changed ? guarded(paced, 'keeping faces and hands above the captions', facing) : null;
    // A cut within one place joined (KI-760): when keeping everyone in frame or the corner clear eased the carried
    // framing again, this shot opens on the last one's all the same and moves on from it, or the last one ends on this
    // one's opening framing. So is a cut whose plain change of framing was eased into a small one since (KI-800: a cut-in
    // brought most of the way back by keeping everyone in frame reads as a jump as much as one staged that way).
    // Its opening as carried on or cut in or out (KI-854: a cut made a plain change of size is not joined back).
    const opening = carried.params.camera.keys[0];
    const small = (k: StageCameraKey | undefined) => !!k && !!lastFraming && (!!lastFraming.short || !plainChange(k, lastFraming));
    const joinOpts = (): JoinOpts => ({ corner: clearBox, lastCorner: keptBoxes[lastStage!.index] ?? null, band: a.captions ?? null, maxHold, motion, ...look });
    // The shot finished from a camera (as paced, or as re-framed for the captions): its stillness measured and its cut
    // joined, with what the choice between the two goes by. Joining writes nothing but what it returns, so both can be
    // finished and only the chosen one's end of the last shot is kept.
    const finished = (params: RenderStageParams, refaced: boolean) => {
      const built = { ...moved, params, longestStillMs: post.changed || clearedHere || thoughtHere || params !== thought.params ? longestStillMs(params, x.endMs - x.startMs, motion) : moved.longestStillMs };
      const opened = built.params.camera.keys[0];
      const joinable = a.places && lastStage && lastFraming && opening && placeOfSet(turned.set) === lastFraming.place && !cutIn && (small(opening) || small(opened));
      // A shot the pass re-framed is joined first so that no face or hands come back under the captions for a moment,
      // then as any cut is.
      const strict = joinable && refaced ? joinCut(lastStage!, { params: built.params, sceneMs }, { ...joinOpts(), holds: (side, before, after) => side !== 'b' || underMoments(after, sceneMs, a.captions!, a.spriteAspect) <= underMoments(before, sceneMs, a.captions!, a.spriteAspect) }) : null;
      const joining = strict ?? (joinable ? joinCut(lastStage!, { params: built.params, sceneMs }, joinOpts()) : null);
      const m = joining?.b ? { ...built, params: joining.b.params, longestStillMs: longestStillMs(joining.b.params, sceneMs, motion) } : built;
      // Whether the cut into it is left a small jump: neither the same framing nor a plain change of it.
      const end = joining?.a ? framingAfter(joining.a.params, lastStage!.sceneMs) : lastFraming;
      const first = m.params.camera.keys[0];
      const jump = !!(a.places && lastFraming && end && first && placeOfSet(turned.set) === lastFraming.place && !sameFraming(first, end) && (!!lastFraming.short || !plainChange(first, end)));
      // The shot as it will be shown (after the join) and the last shot's end as the join leaves it, by the captions
      // rule's own test.
      const rank = a.captions ? peopleRank(m.params, sceneMs, a.captions, look) : ([0, 0, 0, 0] as [number, number, number, number]);
      const lastUnder = a.captions && lastStage ? underMoments(joining?.a ? joining.a.params : lastStage.params, lastStage.sceneMs, a.captions, a.spriteAspect) : 0;
      // A first move too fast for a camera that comes straight on from the framing cut from (no plain change of framing
      // at the cut) is the whip a few frames after the cut (KI-825): one more fault of pace. After a plain change of
      // framing the same move is the shot's own, so the two finishes can differ in this where their keys' pace is level:
      // it is compared apart from the keys' pace, as the jump is.
      const whip = !!(a.places && lastFraming && end && first && placeOfSet(turned.set) === lastFraming.place && (x.transitionIn ?? 'cut') === 'cut' && !plainChange(first, end) && !openingKeepsPace(m.params.camera.keys));
      return { joining, m, jump, rank, lastUnder, wob: wobbles(m.params.camera.keys).length + (joining?.a ? wobbles(joining.a.params.camera.keys).length : 0), pace: paceFaults(m.params.camera.keys, true), whip };
    };
    const asPaced = finished(paced, false);
    const withFaces = facesKept && facesKept.params === facing!.params ? finished(facesKept.params, true) : null;
    // The re-framing is left out where it would leave the cut worse than the shot as it was does (a jump, a wobble, a
    // move faster than a camera's pace)...
    const cutWorse = !!withFaces && ((withFaces.jump && !asPaced.jump) || withFaces.wob > asPaced.wob || withFaces.pace > asPaced.pace || (withFaces.whip && !asPaced.whip));
    // ...or where, once the cut is joined, the people are no better off under the captions than in the shot as it was
    // (the join itself can clear them), or the last shot's end is worse off.
    const noGain = !!withFaces && (!rankLess(withFaces.rank, asPaced.rank) || withFaces.lastUnder > asPaced.lastUnder);
    const done = withFaces && !cutWorse && !noGain ? withFaces : asPaced;
    if (withFaces && done === withFaces) f.notes.push(...facing!.notes);
    if (withFaces && done === withFaces) refaced.push(x.id);
    if (facing && !facing.changed) f.notes.push(...facing.notes);
    // The note names what the cut would have been left with: a jump, a wobble, a move off the camera's pace.
    const worse = withFaces && cutWorse ? [...(withFaces.jump && !asPaced.jump ? ['a jump at the cut'] : []), ...(withFaces.wob > asPaced.wob ? ['a wobble of the camera'] : []), ...(withFaces.pace > asPaced.pace || (withFaces.whip && !asPaced.whip) ? ["a move off the camera's pace"] : [])] : [];
    if (withFaces && done !== withFaces) f.notes.push(cutWorse ? `re-framing for the captions left out: it would have left ${worse.join(' and ')} that the shot as it was does not have (KI-739, KI-894)` : 're-framing for the captions left out: once the cut is joined the shot as it was is as clear of the captions (KI-739, KI-894)');
    const { joining, m } = done;
    if (joining?.b) f.notes.push(joining.b.note);
    if (joining?.a) rejoined.set(lastStage!.index, joining.a);
    stills.push({ id: x.id, longestStillMs: m.longestStillMs, ok: m.longestStillMs <= maxHold, fixed: m.fixed });
    const here = placeOfSet(m.params.set);
    if (a.places && here) standing = standingByPlaceAfter(standing, m.params, here);
    lastFraming = a.places ? framingAfter(m.params, sceneMs, seenMs) : null;
    lastStage = a.places ? { index: i, params: m.params, sceneMs } : null;
    // Whoever was standing here at the cut and this shot moved (KI-774): the next build has them stand there from their
    // first shot of the place.
    if (a.places && here) {
      const remembered = blocking.get(here);
      for (const [who, head] of movedHere(m.params, remembered, hold, headAt)) {
        const by = Math.abs(head - remembered!.get(who)![0]!.head);
        jumps += by;
        jumpsAt.set(here, (jumpsAt.get(here) ?? 0) + by);
        const need = needs.get(here) ?? new Map<string, number>();
        if (!need.has(who)) need.set(who, head);
        needs.set(here, need);
      }
    }
    if (a.places && here) blocking.set(here, blockingAfter(m.params, blocking.get(here), headAt));
    if (a.places && here) facings.set(here, facingAfter(m.params, facings.get(here)));
    if (a.places && here) posings.set(here, posingAfter(m.params, posings.get(here)));
    if (a.places && here) sizings.set(here, sizingAfter(m.params, sizings.get(here)));
    if (a.grounded && here) placed.set(here, placedAfter(m.params, placed.get(here)));
    if (a.grounded && here) propsFaced.set(here, facedAfter(m.params, sceneMs, propsFaced.get(here)));
    if (a.places && here) lastShots.set(here, { index: i, params: m.params, sceneMs });
    const ownHere = m.params.set.background ? a.places?.parked?.get(m.params.set.background) : undefined;
    if (ownHere?.size) {
      const seen = ownSeen.get(m.params.set.background!) ?? new Map<string, { index: number; params: RenderStageParams; sceneMs: number }>();
      for (const sprite of ownHere) if (m.params.props.some((y) => y.sprite === sprite && thingItself(m.params, y))) seen.set(sprite, { index: i, params: m.params, sceneMs });
      ownSeen.set(m.params.set.background!, seen);
    }
    shown[i] = m.params;
    if (corners && clearing) {
      const clear = clearing.cleared && (!clearing.changed || clearedHere);
      corners.set(x.id, clear ? { params: m.params, cleared: true, changed: false, notes: [] } : { params: m.params, cleared: false, changed: false, notes: clearing.cleared ? ["keeping the narrator's corner clear would have made the scene invalid"] : clearing.notes });
    }
    if (f.fallbackReasons.length && f.source === 'fallback') fallbacks.push({ shotKey: x.shotKey ?? x.id, reasons: f.fallbackReasons });
    reports.push({ id: x.id, shotKey: x.shotKey, template: 'stage', source: f.source, startMs: 0, endMs: 0, notes: [...x.notes, ...f.notes, ...(m.fixed ? [`${motion === 'calm' ? 'slow camera moves' : 'camera punch-ins or idle hops'} added: the longest still stretch is now ${m.longestStillMs} ms`] : []), ...(framed.stoodIn ? [`${framed.stoodIn} actor(s) stood further in: their widest pose would have been cut off at the edge`] : []), ...(framed.changed ? [`${framed.changed} camera key(s) eased so no actor is cut off`] : [])] });
    return { id: x.id, shotKey: x.shotKey, startMs: x.startMs, endMs: x.endMs, template: 'stage', params: m.params, ...(x.transitionIn ? { transitionIn: x.transitionIn } : {}) };
  });
  // The shots whose end moved onto the next one's opening framing (KI-760).
  for (const [i, r] of rejoined) {
    const x = final[i]!;
    final[i] = { ...x, params: r.params };
    const still = stills.find((s) => s.id === x.id);
    if (still) {
      still.longestStillMs = longestStillMs(r.params as RenderStageParams, x.endMs - x.startMs, motion);
      still.ok = still.longestStillMs <= maxHold;
    }
    reports.find((s) => s.id === x.id)?.notes.push(r.note);
    const c = corners?.get(x.id);
    if (c) corners!.set(x.id, { ...c, params: r.params as RenderStageParams });
  }
  // Nothing barely in the frame (KI-748), once every camera is final: a run of shots of one place joined at their cuts,
  // with a thing of its set or a prop at rest a sliver at the frame's edge, moved as one by the smallest move that brings
  // it in or out, each shot of it as good as before in all else (asGood: the narrator's corner as it keeps it, the
  // captions, everyone held, the stillness).
  if (a.places) {
    const look = { ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const edges = keepEdges({
      scenes: final,
      thingsOf: (p) => setThings(a.surfaces.get(p.set.background ?? '')),
      ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
      ok: (i, before, after) => {
        const sceneMs = final[i]!.endMs - final[i]!.startMs;
        return asGood(before, after, sceneMs, 0, sceneMs, { corner: keptBoxes[i] ?? null, band: a.captions ?? null, maxHold, motion, ...look });
      },
    });
    for (const [i, params] of edges.moved) {
      const x = final[i]!;
      final[i] = { ...x, params };
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(params, x.endMs - x.startMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params });
    }
    for (const [i, ns] of edges.notes) reports.find((s) => s.id === final[i]!.id)?.notes.push(...ns);
  }
  // No one vanishes at a straight cut for want of time to walk off before it (KI-792): whoever the shot just before
  // left standing here, and this shot does not stage, is still here at the cut where it shows them and walks off just
  // after it, by a way clear of everyone and of what it keeps clear for the narrator. Once every shot is final, so that
  // they change nothing of it: not its people, its camera, nor what the place remembers.
  // Whether staying through shot i (KI-811: `staying`, with the next shot of the place as it has them back as it opens)
  // is as good as `going` (walking off) in all else: both shots still for no longer, nothing new under the captions or
  // in the narrator's corner (`box` for this shot, none where he is away for it), no one cut off; everyone else who
  // walked off still does (none vanishes, or pops away where they stand, for want of a way off clear of them: KI-814),
  // and every object that came on after the cut, growing in (KI-807) or set down by the one who had it (KI-813), still
  // does (none is left there whole from the cut). Shots i - 1, i and i + 1 as `final` has them now.
  const stayKept = (i: number, going: RenderStageParams, staying: { params: RenderStageParams; next: RenderStageParams }, box: NarratorBox | null): boolean => {
    const w = final[i - 1]!;
    const x = final[i]!;
    const following = final[i + 1]!;
    const p = x.params as RenderStageParams;
    const sceneMs = x.endMs - x.startMs;
    const nextShot = { params: following.params as RenderStageParams, sceneMs: following.endMs - following.startMs };
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    // Who walks off or stays just after the cut (the people the shot did not have), who of them walks off by a side,
    // and who stays.
    const off = (q: RenderStageParams) => new Set(q.actors.slice(p.actors.length).map(personOf));
    const walks = (q: RenderStageParams) => new Set(q.actors.slice(p.actors.length).filter((b) => b.exit?.to === 'left' || b.exit?.to === 'right').map(personOf));
    const stay = new Set(staying.params.actors.slice(p.actors.length).filter((b) => !b.exit).map(personOf));
    // The objects of this shot and the next that come on after the cut, growing in or set down (the arrivals as the
    // last pass makes them).
    const grown = (here: RenderStageParams, there: RenderStageParams): Set<string> => {
      const three = [w, { ...x, params: here }, { ...following, params: there }];
      const came = arrivals(three, {
        appearing: newAtCuts(three),
        before: lastShotsOf(three),
        motion,
        ...(a.large ? { large: (sprite: string) => a.large!.sprites.has(sprite) } : {}),
        ok: (j, before, after) => {
          const ms = three[j]!.endMs - three[j]!.startMs;
          return asGood(before, after, ms, 0, ms, { corner: j === 1 ? box : (keptBoxes[i - 1 + j] ?? null), ...look });
        },
      });
      return new Set([...came.grown].flatMap(([j, ns]) => (j ? ns.map((n) => `${j} ${n}`) : [])));
    };
    return (
      !!asGood(going, staying.params, sceneMs, 0, sceneMs, { corner: box, ...look }) &&
      !!asGood(nextShot.params, staying.next, nextShot.sceneMs, 0, nextShot.sceneMs, { corner: keptBoxes[i + 1] ?? null, ...look }) &&
      [...off(going)].every((who) => off(staying.params).has(who)) &&
      [...walks(going)].every((who) => stay.has(who) || walks(staying.params).has(who)) &&
      ((was, now) => [...was].every((k) => now.has(k)))(grown(going, nextShot.params), grown(staying.params, staying.next))
    );
  };
  const cornered = new Map<number, number>();
  if (a.places) {
    for (let i = 1; i < final.length; i++) {
      const x = final[i]!;
      const w = final[i - 1]!;
      if (x.template !== 'stage' || w.template !== 'stage' || x.transitionIn === 'dip') continue;
      const p = x.params as RenderStageParams;
      const sceneMs = x.endMs - x.startMs;
      const box = keptBoxes[i] ?? null;
      // Clear of it as the stage draws them, the walk off too (KI-814).
      const clear = box ? (q: StageActor) => !cornerFrames({ ...p, actors: [q], props: [], pops: [] }, sceneMs, box, RENDER_LIMITS.fps, 'clear', a.spriteAspect, motion).length : undefined;
      const leave = (next?: { params: RenderStageParams; sceneMs: number }) =>
        leaveAfterCut(p, sceneMs, { params: w.params as RenderStageParams, sceneMs: w.endMs - w.startMs }, { has, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), poseScale: a.poseScale, ...(a.seated ? { seated: a.seated } : {}), dress: (actors) => prepared({ ...p, actors }).actors, ...(headAt ? { headAt } : {}), ...(clear ? { clear } : {}), ...(next ? { next } : {}) });
      let going = leave();
      // Whom the next shot of the place has back where they stand as it opens stay through this one instead (KI-811),
      // where both shots are as good as with the walk off in all else: still for no longer, nothing new under the
      // captions or in the narrator's corner, no one cut off. Nor at another's cost: everyone else who walked off still
      // does (none vanishes, or pops away where they stand, for want of a way off clear of them: KI-814), and every object
      // that came on after the cut, growing in (KI-807) or set down by the one who had it (KI-813), still does (none is
      // left there whole from the cut). Not into a dip (a move in time).
      const following = final[i + 1];
      const nextShot = following && following.template === 'stage' && following.transitionIn !== 'dip' ? { params: following.params as RenderStageParams, sceneMs: following.endMs - following.startMs } : null;
      const staying = nextShot ? leave(nextShot) : null;
      if (staying?.next && nextShot && following) {
        const kept = stayKept(i, going.params, { params: staying.params, next: staying.next }, box);
        const n = staying.next.actors.filter((b, k) => b !== nextShot.params.actors[k]).length;
        if (kept) going = staying;
        else going = { ...going, notes: [...going.notes, `${n} person(s) still here at the cut walk off though the next shot of this place has them back as it opens: staying would not have been as good in all else (KI-811)`] };
      }
      const report = reports.find((r) => r.id === x.id);
      // Whom it leaves with no way off clear of his corner (KI-822: offered again with him away, once every shot is final).
      if (box && going.blocked) cornered.set(i, going.blocked);
      if (going.params === p) {
        report?.notes.push(...going.notes);
        continue;
      }
      const ok = RenderStageParams.safeParse(going.params);
      if (!ok.success || stageIssues(ok.data, sceneMs).length) {
        cornered.delete(i);
        report?.notes.push('walking off just after the cut skipped: it would have made the scene invalid');
        continue;
      }
      report?.notes.push(...going.notes);
      final[i] = { ...x, params: going.params };
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(going.params, sceneMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params: going.params });
      // Whom it stayed for are there as the next shot opens (KI-811).
      if (going.next && following && nextShot) {
        const n = going.next.actors.filter((b, k) => b !== nextShot.params.actors[k]).length;
        final[i + 1] = { ...following, params: going.next };
        reports.find((r) => r.id === following.id)?.notes.push(`${n} person(s) there as the shot opens, not popping up: they stayed through the shot before (KI-811)`);
        const stillNext = stills.find((s) => s.id === following.id);
        if (stillNext) {
          stillNext.longestStillMs = longestStillMs(going.next, nextShot.sceneMs, motion);
          stillNext.ok = stillNext.longestStillMs <= maxHold;
        }
        const cn = corners?.get(following.id);
        if (cn) corners!.set(following.id, { ...cn, params: going.next });
      }
    }
  }
  // No one out and back at a cut within one place (KI-812), once every shot is final: whoever went off during the
  // place's shot just before and pops up where they stand as this one opens (the continuity check's APPEAR: KI-811 could
  // not keep them there through it) walks back on instead, by a way clear of everyone and of what the shot keeps clear
  // for the narrator, the shot as good as before in all else (asGood).
  // Of the shots with a corner kept clear where someone of them still pops up for want of a way on clear of it, or one
  // as good in all else, the notes saying who pops up there (KI-823, below).
  // A way on or off past a danger lying in the shot is none for those keeping away from it (KI-863).
  const pastOf = (id: string, p: RenderStageParams): Pick<ComeOnOpts, 'past'> => {
    const d = dangers.get(id);
    return d ? { past: (q: StageActor) => walksPastDanger(p, d, q) } : {};
  };
  const poppedBack = new Map<number, string[]>();
  if (a.places) {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    for (const [i, back] of backAtCuts(final, headAt)) {
      const x = final[i]!;
      const p = x.params as RenderStageParams;
      const sceneMs = x.endMs - x.startMs;
      const box = keptBoxes[i] ?? null;
      const walks = (q: StageActor) => new Set(box ? walkCornerFrames(p, q, sceneMs, box, RENDER_LIMITS.fps, motion, a.spriteAspect) : []);
      const on = walkBackOn(p, sceneMs, final[i - 1]!.params as RenderStageParams, back, {
        motion,
        ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
        poseScale: a.poseScale,
        ...(a.seated ? { seated: a.seated } : {}),
        dress: (actors) => prepared({ ...p, actors }).actors,
        ...(headAt ? { headAt } : {}),
        ...(box ? { clear: (now: StageActor, was: StageActor) => ((before) => [...walks(now)].every((f) => before.has(f)))(walks(was)) } : {}),
        ...pastOf(x.id, p),
        ok: (q) => !!asGood(p, q, sceneMs, 0, sceneMs, { corner: box, ...look }),
      });
      const report = reports.find((r) => r.id === x.id);
      report?.notes.push(...on.notes);
      const popped = on.notes.filter((y) => y.includes(' pop up again where they stand: '));
      if (box && popped.some((y) => y.includes("the narrator's corner") || y.includes('as good in all else'))) poppedBack.set(i, popped);
      if (on.params === p) continue;
      final[i] = { ...x, params: on.params };
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(on.params, sceneMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params: on.params });
    }
  }
  // One kneeling or crouching walks on, or off, in their base drawing, where it stands (KI-827, KI-828).
  const standIn = (sprite: string): string | null => ((base) => (base && has(base) && standingPose(base, a.poseScale) && !a.seated?.(base) ? base : null))(basePathOf(sprite));
  // Beside a danger, a watcher of it in the wary drawing they hold there instead (WALKON-1, KI-851).
  const standFor = (i: number): ((sprite: string) => string | null) => {
    const x = final[i]!;
    const d = x.template === 'stage' ? dangers.get(x.id) : undefined;
    const wary = d ? waryStandIns(x.params as RenderStageParams, d, { sceneMs: x.endMs - x.startMs, ...waryOpts, usable: (s) => has(s) && !a.seated?.(s) }) : null;
    return wary?.size ? (sprite) => ((who) => (who && wary.get(who)) || standIn(sprite))(personOfSprite(sprite)) : standIn;
  };
  // No one pops up from nothing (KI-827), once every shot is final and the out and back above is done: whoever the
  // continuity check finds growing in where they stand (its POP: an entrance the choreographer gave a word, or a walk on
  // the builder took for passing someone) is there from the cut, or walks on by a side, where that holds as walkBackOn's
  // ways do (clear of everyone and of what the shot keeps clear for the narrator, the shot as good as before in all
  // else: asGood); never there from the cut where they would appear at it.
  // Of the shots with a corner kept clear where someone still pops up for want of a way on clear of it, or one as good
  // in all else, the notes saying who pops up there (KI-827's step aside, below).
  const poppedIn = new Map<number, string[]>();
  const comeOn = (i: number, pops: Parameters<typeof noPopIns>[2]): void => {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    {
      const x = final[i]!;
      const p = x.params as RenderStageParams;
      const sceneMs = x.endMs - x.startMs;
      const box = keptBoxes[i] ?? null;
      const walks = (q: StageActor) => new Set(box ? walkCornerFrames(p, q, sceneMs, box, RENDER_LIMITS.fps, motion, a.spriteAspect) : []);
      const on = noPopIns(p, sceneMs, pops, {
        motion,
        ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
        poseScale: a.poseScale,
        ...(a.seated ? { seated: a.seated } : {}),
        dress: (actors) => prepared({ ...p, actors }).actors,
        ...(headAt ? { headAt } : {}),
        ...(box ? { clear: (now: StageActor, was: StageActor) => ((before) => [...walks(now)].every((f) => before.has(f)))(walks(was)) } : {}),
        ...pastOf(x.id, p),
        ok: (q) => !!asGood(p, q, sceneMs, 0, sceneMs, { corner: box, ...look }),
        stand: standFor(i),
        // Someone new to the place with no other way on is there from the first frame, the cut dipping (KI-884).
        ...(x.transitionIn !== 'dip' ? { dipIn: true } : {}),
        ...(box ? { aside: true } : {}),
      });
      reports.find((r) => r.id === x.id)?.notes.push(...on.notes);
      const popped = on.notes.filter((y) => y.includes(' still pop up from nothing where they stand: '));
      if (box && popped.some((y) => y.includes("the narrator's corner") || y.includes('as good in all else'))) poppedIn.set(i, [...(poppedIn.get(i) ?? []), ...popped]);
      if (on.params === p) return;
      final[i] = { ...x, params: on.params, ...(on.dips ? { transitionIn: 'dip' as const } : {}) };
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(on.params, sceneMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params: on.params });
    }
  };
  for (const [i, pops] of popsIn(final, headAt)) comeOn(i, pops);
  // No one shrinks away to nothing (KI-828), once every shot is final and the pop-ins above are done: whoever the
  // continuity check finds going off where they stand before their shot ends (its GONE: a walk off the builder took for
  // passing someone or the narrator's corner) walks off by a side, or stays to the shot's end, where that holds as
  // noPopIns's ways do (clear of everyone and of what the shot keeps clear for the narrator, the shot as good as before
  // in all else: asGood); never staying where the cut to the place's next shot would flag them.
  // Of the shots with a corner kept clear where someone still shrinks away for want of a way off clear of it, or one as
  // good in all else, the notes saying who shrinks away there (the step aside, below).
  const wentAway = new Map<number, string[]>();
  // The shots the cut into now dips (below), each a move in time.
  const dippedInto = new Set<number>();
  {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    for (const [i, aways] of popsAway(final, headAt, a.seated)) {
      const x = final[i]!;
      const p = x.params as RenderStageParams;
      const sceneMs = x.endMs - x.startMs;
      const box = keptBoxes[i] ?? null;
      const walks = (q: StageActor) => new Set(box ? walkCornerFrames(p, q, sceneMs, box, RENDER_LIMITS.fps, motion, a.spriteAspect) : []);
      // The place's next shot, whose cut flags someone there to the end: it may dip (KI-884).
      const next = aways.find((w) => w.next !== undefined)?.next;
      const dipOut = next !== undefined && final[next]!.transitionIn !== 'dip';
      const off = noPopAways(p, sceneMs, aways, {
        motion,
        ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
        poseScale: a.poseScale,
        ...(a.seated ? { seated: a.seated } : {}),
        dress: (actors) => prepared({ ...p, actors }).actors,
        ...(headAt ? { headAt } : {}),
        ...(box ? { clear: (now: StageActor, was: StageActor) => ((before) => [...walks(now)].every((f) => before.has(f)))(walks(was)) } : {}),
        ...pastOf(x.id, p),
        ok: (q) => !!asGood(p, q, sceneMs, 0, sceneMs, { corner: box, ...look }),
        stand: standFor(i),
        ...(dipOut ? { dipOut: true } : {}),
        ...(box ? { aside: true } : {}),
      });
      reports.find((r) => r.id === x.id)?.notes.push(...off.notes);
      const gone = off.notes.filter((y) => y.includes(' still shrink away to nothing where they stand: '));
      if (box && gone.some((y) => y.includes("the narrator's corner") || y.includes('as good in all else'))) wentAway.set(i, gone);
      if (off.params === p) continue;
      final[i] = { ...x, params: off.params };
      if (off.dips && next !== undefined) {
        final[next] = { ...final[next]!, transitionIn: 'dip' };
        dippedInto.add(next);
        reports.find((r) => r.id === final[next]!.id)?.notes.push(`the cut into it dips through black, a move in time: someone in ${x.id} with no other way off stays to its end (KI-884)`);
      }
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(off.params, sceneMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params: off.params });
    }
    // A shot the cut into now dips (KI-884): a move in time, so whoever pops up in it, as it opens or later, has the
    // ways on of anyone not new at the cut (there from its first frame among them), as above.
    if (dippedInto.size) {
      const found = popsIn(final, headAt);
      for (const j of [...dippedInto].sort((m, n) => m - n)) {
        const pops = found.get(j);
        if (!pops) continue;
        comeOn(j, pops);
        // No one left popping up there: the notes saying who popped up again at the cut (KI-812) no longer hold.
        if (popsIn(final, headAt).has(j)) continue;
        const row = reports.find((r) => r.id === final[j]!.id);
        if (row) row.notes = row.notes.filter((y) => !y.includes(' who went off in the shot before pop up again where they stand: '));
      }
    }
  }
  // Each object rested ahead of the shot that opens on it (PROPS-2, KI-880) rests where that shot, as built, has it from
  // its first frame: that shot may have set its own down clear of the captions since (KI-739), and the place's copy
  // goes with it, so nothing moves at the cut. A scene it would make invalid is as it was, and says so.
  if (restedFrom.size) {
    const moved = restedWhereBuilt(final.map((x) => (x.template === 'stage' ? (x.params as RenderStageParams) : null)), restedFrom);
    for (const [k, at] of moved) {
      const x = final[k]!;
      // What lies on it goes with it, and where this shot has nothing for it to lie on it is on the floor (KI-983).
      const lying = restacked(x.params as RenderStageParams, at.params, surfacesAt(a.surfaces, at.params.set));
      const m = { params: lying.params, notes: [...at.notes, ...lying.notes] };
      const ok = RenderStageParams.safeParse(m.params);
      const report = reports.find((r) => r.id === x.id);
      if (!ok.success || stageIssues(ok.data, x.endMs - x.startMs).length) {
        report?.notes.push('resting an object where the shot it rests ahead of has it skipped: it would have made the scene invalid (PROPS-2, KI-880)');
        continue;
      }
      final[k] = { ...x, params: ok.data };
      report?.notes.push(...m.notes);
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params: ok.data });
    }
  }
  // The last guard of what flies (KI-802), once every camera is final: a camera that cuts off something its shot stages
  // in the air is put back on the whole place. No pass above may cut one off, so in a sound build this changes nothing.
  if (a.flight) {
    const kept = flightsKept(final, { aspect: a.spriteAspect });
    for (const [id, ns] of kept.notes) reports.find((r) => r.id === id)?.notes.push(...ns);
    if (kept.changed) {
      kept.scenes.forEach((x, i) => {
        if (x === final[i]) return;
        final[i] = x;
        const still = stills.find((s) => s.id === x.id);
        if (still) {
          still.longestStillMs = longestStillMs(x.params as RenderStageParams, x.endMs - x.startMs, motion);
          still.ok = still.longestStillMs <= maxHold;
        }
        const c = corners?.get(x.id);
        if (c) corners!.set(x.id, { ...c, params: x.params as RenderStageParams });
      });
    }
  }
  // No object blinks into the picture (KI-807), once every camera is final (what is new at a cut is what the camera
  // showed): one new at a cut within one place comes on a beat after it, growing in, and one that comes on in the middle
  // of a shot grows in where it comes on, each where the shot is as good as before in all else. Nothing that flies is
  // touched, nor any camera: the guard of what flies above still holds.
  {
    const look = { ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const came = arrivals(final, {
      appearing: a.places ? newAtCuts(final) : new Map(),
      before: a.places ? lastShotsOf(final) : new Map(),
      motion,
      ...(a.large ? { large: (sprite: string) => a.large!.sprites.has(sprite) } : {}),
      ok: (i, before, after) => {
        const sceneMs = final[i]!.endMs - final[i]!.startMs;
        return asGood(before, after, sceneMs, 0, sceneMs, { corner: keptBoxes[i] ?? null, band: a.captions ?? null, maxHold, motion, ...look });
      },
    });
    for (const [i, ns] of came.notes) reports.find((r) => r.id === final[i]!.id)?.notes.push(...ns);
    for (const [i, params] of came.moved) {
      const x = final[i]!;
      final[i] = { ...x, params };
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(params, x.endMs - x.startMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params });
    }
  }
  // A table drawn with who uses it stands there once (KI-983). After what is new at a cut has come on (above): the
  // table back in the next shot of the place, where nobody sits at one, was there all along.
  for (const [i, x] of final.entries()) {
    if (x.template !== 'stage') continue;
    const once = tablesOnce(x.params as RenderStageParams, surfacesAt(a.surfaces, (x.params as RenderStageParams).set));
    if (!once.notes.length) continue;
    final[i] = { ...x, params: once.params };
    reports.find((r) => r.id === x.id)?.notes.push(...once.notes);
    const c = corners?.get(x.id);
    if (c) corners!.set(x.id, { ...c, params: once.params });
  }
  // A close-up of a small thing a shot names (CLOSE-1, KI-846), once every camera is final and everything has come on:
  // a ring round it, a line and a circle showing it large, clear of everyone, the narrator's corner and the captions,
  // where the shot is as good as before in all else. Before his steps aside below, which play the shot as it is now.
  if (a.closeUps) {
    const look = { ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const close = closeUps(final, {
      heard: a.closeUps.heard,
      look: a.closeUps.look,
      ...(a.closeUps.fill ? { fill: a.closeUps.fill } : {}),
      // What the words put inside a vehicle is shown there, not beside it (INSIDE-1, KI-848).
      ...(a.closeUps.sentences && a.places ? { aboard: { sentences: a.closeUps.sentences, vehicles: a.places.vehicles } } : {}),
      motion,
      ...look,
      corner: (i) => keptBoxes[i] ?? null,
      band: a.captions ?? null,
      ok: (i, before, after) => {
        const sceneMs = final[i]!.endMs - final[i]!.startMs;
        return asGood(before, after, sceneMs, 0, sceneMs, { corner: keptBoxes[i] ?? null, band: a.captions ?? null, maxHold, motion, ...look });
      },
    });
    for (const [i, ns] of close.notes) reports.find((r) => r.id === final[i]!.id)?.notes.push(...ns);
    for (const [i, params] of close.moved) {
      const x = final[i]!;
      final[i] = { ...x, params };
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(params, x.endMs - x.startMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params });
    }
  }
  // Where he steps aside (KI-822): a shot in which someone still here at the cut vanishes at it for want of a way off
  // clear of his corner, as it is played with him away from it. The shot as it is now (every pass above done), with
  // them no longer kept from his corner: whom the next shot of the place has back where they stand as it opens stay
  // through this one (KI-811, the next shot then opening with them there), where that is as good in all else as going
  // (stayKept, his corner not this shot's to keep clear); the rest go just after the cut, by the first way clear of
  // everyone (else popping away where they stand), none of them popping up again as the next shot opens (an out and
  // back at the cut: they vanish at it rather). Nothing else of the shot changed: no one made to wait, every one of them
  // gone or staying. Not where the next shot is one of these itself (which of the two plays would hang on the other),
  // nor into anything but a straight cut (a dip or a fade, a move in time: no one is seen to vanish across it, as the
  // continuity check takes it; a dip is never recorded above, and the plan makes no fade but a story's first). The
  // narrator plan steps him aside for it where that leaves him away for no lone shot of its place, and for no run
  // longer than he may be away.
  const asides = new Map<string, CornerAside>();
  for (const [i, n] of cornered) {
    const x = final[i]!;
    const w = final[i - 1]!;
    if (x.template !== 'stage' || w.template !== 'stage' || ![undefined, 'cut'].includes(x.transitionIn as string | undefined)) continue;
    const p = x.params as RenderStageParams;
    const sceneMs = x.endMs - x.startMs;
    const away = (next?: { params: RenderStageParams; sceneMs: number }) =>
      leaveAfterCut(p, sceneMs, { params: w.params as RenderStageParams, sceneMs: w.endMs - w.startMs }, { has, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), poseScale: a.poseScale, ...(a.seated ? { seated: a.seated } : {}), dress: (actors) => prepared({ ...p, actors }).actors, ...(headAt ? { headAt } : {}), ...(next ? { next } : {}) });
    const following = final[i + 1];
    const nextShot = following && following.template === 'stage' && following.transitionIn !== 'dip' && !cornered.has(i + 1) ? { params: following.params as RenderStageParams, sceneMs: following.endMs - following.startMs } : null;
    let going = away();
    const staying = nextShot ? away(nextShot) : null;
    if (staying?.next && !staying.blocked && stayKept(i, going.params, { params: staying.params, next: staying.next }, null)) going = staying;
    const gone = going.params.actors.slice(p.actors.length);
    if (going.blocked || gone.length !== n || !p.actors.every((b, k) => going.params.actors[k] === b)) continue;
    const ok = RenderStageParams.safeParse(going.params);
    if (!ok.success || stageIssues(ok.data, sceneMs).length) continue;
    // None of those going pops up again as the next shot of the place opens (KI-812's out and back), where none did.
    if (!going.next && following && (backAtCuts([{ ...x, params: going.params }, following], headAt).get(1)?.length ?? 0) > (backAtCuts([x, following], headAt).get(1)?.length ?? 0)) continue;
    const stays = gone.filter((b) => !b.exit).length;
    const popping = gone.filter((b) => b.exit?.to === 'none').length;
    const walking = gone.length - stays - popping;
    const how = [
      ...(walking ? [`${walking} walking off`] : []),
      ...(popping ? [`${popping} popping away where they stand`] : []),
      ...(stays ? [`${stays} staying through it where they stand, the next shot of this place having them back as it opens`] : []),
    ].join(', ');
    const there = going.next && following ? going.next.actors.filter((b, k) => b !== (following.params as RenderStageParams).actors[k]).length : 0;
    asides.set(x.id, {
      params: going.params,
      notes: [`${n} person(s) still here at the cut, with no way off clear of the narrator's corner, no longer vanish at it, he stepping aside for this shot (${how}) (KI-822)`],
      replaces: [`${n} person(s) still here at the cut vanish at it: no way off just after it is clear of the people here and of the narrator's corner`],
      why: 'someone still here at the cut has no way off clear of his corner (KI-822)',
      ...(going.next && following ? { next: { id: following.id, params: going.next, note: `${there} person(s) there as the shot opens, not popping up: they stayed through the shot before, the narrator stepping aside for it (KI-822)` } } : {}),
    });
  }
  // Where he steps aside (KI-823): a shot in which someone who went off in the place's shot just before pops up again
  // where they stand as it opens, for want of a way back on clear of his corner (or one as good in all else with his
  // corner kept clear), as it is played with him away from it. The shot as it is now (every pass above done), whoever of
  // them can walk back on with his corner no longer kept clear doing so as above (walkBackOn: by a way clear of the
  // people here, with room, cut off by the frame nowhere they were not, the shot as good in all else), the rest popping
  // up as before; nothing else of the shot changed. Not where it is one of the shots above (KI-822), nor the next shot of
  // one that has someone stay through it (which of the two plays would hang on the other). The cut is a straight one
  // within one place (backAtCuts: never across a dip or a fade). The narrator plan steps him aside for it as above.
  if (poppedBack.size) {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const carriedTo = new Set([...asides.values()].flatMap((y) => (y.next ? [y.next.id] : [])));
    for (const [i, popped] of poppedBack) {
      const x = final[i]!;
      const w = final[i - 1]!;
      if (asides.has(x.id) || carriedTo.has(x.id)) continue;
      const back = backAtCuts([w, x], headAt).get(1);
      if (!back?.length) continue;
      const p = x.params as RenderStageParams;
      const sceneMs = x.endMs - x.startMs;
      const on = walkBackOn(p, sceneMs, w.params as RenderStageParams, back, {
        motion,
        ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
        poseScale: a.poseScale,
        ...(a.seated ? { seated: a.seated } : {}),
        dress: (actors) => prepared({ ...p, actors }).actors,
        ...(headAt ? { headAt } : {}),
        ...pastOf(x.id, p),
        ok: (q) => !!asGood(p, q, sceneMs, 0, sceneMs, { corner: null, ...look }),
      });
      if (on.params === p) continue;
      const n = on.params.actors.filter((b, k) => b !== p.actors[k]).length;
      asides.set(x.id, {
        params: on.params,
        notes: [
          `${n} person(s) who went off in the shot before, with no way back on clear of the narrator's corner, walk back on rather than pop up again where they stand, he stepping aside for this shot (KI-823)`,
          ...on.notes.filter((y) => y.includes(' pop up again where they stand: ')),
        ],
        replaces: popped,
        why: 'someone who went off in the shot before has no way back on clear of his corner (KI-823)',
      });
    }
  }
  // Where he steps aside (KI-827, KI-828): a shot in which someone still pops up from nothing, or shrinks away to
  // nothing, where they stand for want of a way on or off clear of his corner (or one as good in all else with his
  // corner kept clear), as it is played with him away from it. The shot as it is now (every pass above done), whoever of
  // them can go another way with his corner no longer kept clear doing so as above (noPopIns: there from the cut, or
  // walking on; then noPopAways: walking off, or there to the shot's end; each by a way clear of the people here, the
  // shot as good in all else), the rest as before; nothing else of the shot changed. Not where it is one of the shots above
  // (KI-822, KI-823), nor the next shot of one that has someone stay through it. The narrator plan steps him aside for
  // it as above.
  if (poppedIn.size || wentAway.size) {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const carriedTo = new Set([...asides.values()].flatMap((y) => (y.next ? [y.next.id] : [])));
    const foundIn = popsIn(final, headAt);
    const foundAway = popsAway(final, headAt, a.seated);
    for (const i of [...new Set([...poppedIn.keys(), ...wentAway.keys()])].sort((m, n) => m - n)) {
      const x = final[i]!;
      const pops = poppedIn.has(i) ? (foundIn.get(i) ?? []) : [];
      const aways = wentAway.has(i) ? (foundAway.get(i) ?? []) : [];
      if (asides.has(x.id) || carriedTo.has(x.id) || (!pops.length && !aways.length)) continue;
      const p = x.params as RenderStageParams;
      const sceneMs = x.endMs - x.startMs;
      const opts = (q: RenderStageParams): ComeOnOpts => ({
        motion,
        ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
        poseScale: a.poseScale,
        ...(a.seated ? { seated: a.seated } : {}),
        dress: (actors) => prepared({ ...q, actors }).actors,
        ...(headAt ? { headAt } : {}),
        ...pastOf(x.id, q),
        ok: (r) => !!asGood(p, r, sceneMs, 0, sceneMs, { corner: null, ...look }),
        stand: standFor(i),
      });
      const on = pops.length ? noPopIns(p, sceneMs, pops, opts(p)) : { params: p, notes: [] };
      const q = on.params;
      const off = aways.length ? noPopAways(q, sceneMs, aways, opts(q)) : { params: q, notes: [] };
      if (off.params === p) continue;
      const came = q.actors.filter((b, k) => b !== p.actors[k]).length;
      const went = off.params.actors.filter((b, k) => b !== q.actors[k]).length;
      asides.set(x.id, {
        params: off.params,
        notes: [
          ...(came
            ? [
                `${came} person(s) with no way on clear of the narrator's corner come on rather than pop up from nothing where they stand, he stepping aside for this shot (KI-827)`,
                ...on.notes.filter((y) => y.includes(' still pop up from nothing where they stand: ')),
              ]
            : []),
          ...(went
            ? [
                `${went} person(s) with no way off clear of the narrator's corner walk off, or stay to the end of the shot, rather than shrink away to nothing where they stand, he stepping aside for this shot (KI-828)`,
                ...off.notes.filter((y) => y.includes(' still shrink away to nothing where they stand: ')),
              ]
            : []),
        ],
        replaces: [...(came ? (poppedIn.get(i) ?? []) : []), ...(went ? (wentAway.get(i) ?? []) : [])],
        why: [
          ...(came ? ['someone has no way on clear of his corner and would pop up from nothing (KI-827)'] : []),
          ...(went ? ['someone has no way off clear of his corner and would shrink away to nothing (KI-828)'] : []),
        ].join('; '),
      });
    }
  }
  // Walking on and off in a walking drawing (KI-859), once every way on and off is final: the passes above (a way on for
  // someone who would pop up from nothing, a way off for someone who would vanish at the cut or shrink away, a way back
  // on, and the plays of his steps aside) send people on and off by a side after each shot's own staging walked its
  // people in stride, so whoever they send in a standing drawing walks in one of theirs on the move as above, each pose
  // so changed drawn at its size with the head kept in place, where the shot is as good as before in all else (a play of
  // his step aside as he is away for it: his corner not kept). Nothing else changes; a note names anyone left gliding.
  if (drawn) {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const strideOn = (p: RenderStageParams, sceneMs: number, box: NarratorBox | null, noted: readonly string[]): { params: RenderStageParams; notes: string[] } => {
      const r = walksInStride(p, sceneMs, { drawn, has: (sprite) => has(sprite) && !a.offModel?.(sprite), poseScale: a.poseScale });
      // Whom a note already names as gliding (the shot's own staging): named once.
      const named = new Set(noted.filter((n) => n.endsWith(GLIDE_NOTE)).flatMap((n) => n.slice(0, -GLIDE_NOTE.length).split(', ')));
      const gliding = r.glides.filter((id) => !named.has(id));
      const glideNotes = gliding.length ? [`${gliding.join(', ')}${GLIDE_NOTE}`] : [];
      if (r.params === p) return { params: p, notes: glideNotes };
      const sized = prepared(r.params);
      const q = { ...r.params, actors: r.params.actors.map((b, k) => (b === p.actors[k] ? b : sized.actors[k]!)) };
      const ok = asGood(p, q, sceneMs, 0, sceneMs, { corner: box, ...look });
      if (!ok) return { params: p, notes: ['walking people on and off in a walking drawing skipped: the shot would not be as good in all else (KI-859)', ...glideNotes] };
      return { params: ok, notes: [...r.notes.filter((n) => !n.endsWith(GLIDE_NOTE)), ...glideNotes] };
    };
    final.forEach((x, i) => {
      if (x.template !== 'stage') return;
      const report = reports.find((r) => r.id === x.id);
      const sceneMs = x.endMs - x.startMs;
      const on = strideOn(x.params as RenderStageParams, sceneMs, keptBoxes[i] ?? null, report?.notes ?? []);
      report?.notes.push(...on.notes);
      if (on.params === x.params) return;
      final[i] = { ...x, params: on.params };
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(on.params, sceneMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params: on.params });
    });
    const at = new Map(final.map((x, i) => [x.id, i] as const));
    for (const [id, y] of asides) {
      const i = at.get(id);
      const x = i === undefined ? undefined : final[i];
      if (!x) continue;
      const on = strideOn(y.params, x.endMs - x.startMs, null, [...(reports.find((r) => r.id === id)?.notes ?? []), ...y.notes]);
      const following = y.next ? final[at.get(y.next.id) ?? -1] : undefined;
      const next = y.next && following ? strideOn(y.next.params, following.endMs - following.startMs, keptBoxes[at.get(y.next.id)!] ?? null, []) : null;
      if (on.params === y.params && on.notes.length === 0 && (!next || next.params === y.next!.params)) continue;
      asides.set(id, {
        ...y,
        params: on.params,
        notes: [...y.notes, ...on.notes],
        ...(y.next && next ? { next: { ...y.next, params: next.params } } : {}),
      });
    }
  }
  // Poses at a viewer's pace (HOLD-1, KI-883), once every camera and every way on and off is final: someone a cut within
  // one place reframes takes the shot's own pose at the cut, not a moment after it (two changes 0.4 s apart read as a
  // flicker), and no pose shows for less than POSE_PACE.seenMs between two others, each where the shot is as good as
  // before in all else, its takes and set-downs the same. The plays of his steps aside too (no corner kept: he is away).
  {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const settle = (i: number, params: RenderStageParams, notes: readonly string[]) => {
      const x = final[i]!;
      final[i] = { ...x, params };
      reports.find((r) => r.id === x.id)?.notes.push(...notes);
      const still = stills.find((s) => s.id === x.id);
      if (still) {
        still.longestStillMs = longestStillMs(params, x.endMs - x.startMs, motion);
        still.ok = still.longestStillMs <= maxHold;
      }
      const c = corners?.get(x.id);
      if (c) corners!.set(x.id, { ...c, params });
    };
    if (a.places) {
      const atCuts = posesAtCuts(final, {
        headAt: headAt ?? poseShift,
        ok: (i, before, after) => {
          const sceneMs = final[i]!.endMs - final[i]!.startMs;
          return sameHands(before, after, sceneMs) ? asGood(before, after, sceneMs, 0, sceneMs, { corner: keptBoxes[i] ?? null, ...look }) : null;
        },
      });
      for (const [i, m] of atCuts) settle(i, m.params, m.notes);
    }
    final.forEach((x, i) => {
      if (x.template !== 'stage') return;
      const sceneMs = x.endMs - x.startMs;
      const held = posesHeld(x.params as RenderStageParams, sceneMs, (before, after) => asGood(before, after, sceneMs, 0, sceneMs, { corner: keptBoxes[i] ?? null, ...look }));
      if (held.params !== x.params) settle(i, held.params, held.notes);
    });
    const at = new Map(final.map((x, i) => [x.id, i] as const));
    const lengthOf = (id: string) => {
      const x = final[at.get(id) ?? -1];
      return x ? x.endMs - x.startMs : null;
    };
    for (const [id, y] of asides) {
      const sceneMs = lengthOf(id);
      if (sceneMs === null) continue;
      const own = posesHeld(y.params, sceneMs, (before, after) => asGood(before, after, sceneMs, 0, sceneMs, { corner: null, ...look }));
      const nextMs = y.next ? lengthOf(y.next.id) : null;
      const next = y.next && nextMs !== null ? posesHeld(y.next.params, nextMs, (before, after) => asGood(before, after, nextMs, 0, nextMs, { corner: keptBoxes[at.get(y.next!.id)!] ?? null, ...look })) : null;
      if (own.params === y.params && (!next || next.params === y.next!.params)) continue;
      asides.set(id, {
        ...y,
        params: own.params,
        notes: [...y.notes, ...own.notes],
        ...(y.next && next ? { next: { ...y.next, params: next.params } } : {}),
      });
    }
  }
  // Where he stays on for a shot he could step aside for (KI-884): the plan keeps him on where a step aside would leave
  // him away for one shot of a place, or away too long (KI-757), and the shot as played with his corner kept clear
  // still has someone pop up from nothing, or shrink away to nothing, for want of a way clear of his corner. Its play
  // for then (CornerAside.stay): whoever is new to the place there from the first frame, the cut into the shot dipping
  // through black, and whoever the cut to the place's next shot would flag staying to the end, that cut dipping; as
  // noPopIns and noPopAways have it with no step aside to wait for, the shot as good in all else, nothing else of it
  // changed.
  if (asides.size) {
    const look = { band: a.captions ?? null, maxHold, motion, ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}), ...(a.large ? { large: a.large.sprites } : {}) };
    const at = new Map(final.map((x, i) => [x.id, i] as const));
    const foundIn = popsIn(final, headAt);
    const foundAway = popsAway(final, headAt, a.seated);
    for (const [id, y] of asides) {
      const i = at.get(id);
      const x = i === undefined ? undefined : final[i];
      if (i === undefined || !x || x.template !== 'stage') continue;
      const pops = poppedIn.has(i) && x.transitionIn !== 'dip' ? (foundIn.get(i) ?? []) : [];
      const aways = wentAway.has(i) ? (foundAway.get(i) ?? []) : [];
      const next = aways.find((w) => w.next !== undefined)?.next;
      const dipOut = next !== undefined && final[next]!.transitionIn !== 'dip';
      if (!pops.length && !dipOut) continue;
      const p = x.params as RenderStageParams;
      const sceneMs = x.endMs - x.startMs;
      const box = keptBoxes[i] ?? null;
      const opts = (q: RenderStageParams, dip: Pick<ComeOnOpts, 'dipIn' | 'dipOut'>): ComeOnOpts => {
        const walks = (r: StageActor) => new Set(box ? walkCornerFrames(q, r, sceneMs, box, RENDER_LIMITS.fps, motion, a.spriteAspect) : []);
        return {
          motion,
          ...(a.spriteAspect ? { aspect: a.spriteAspect } : {}),
          poseScale: a.poseScale,
          ...(a.seated ? { seated: a.seated } : {}),
          dress: (actors) => prepared({ ...q, actors }).actors,
          ...(headAt ? { headAt } : {}),
          ...(box ? { clear: (now: StageActor, was: StageActor) => ((before) => [...walks(now)].every((f) => before.has(f)))(walks(was)) } : {}),
          ...pastOf(x.id, q),
          ok: (r) => !!asGood(p, r, sceneMs, 0, sceneMs, { corner: box, ...look }),
          stand: standFor(i),
          ...dip,
        };
      };
      const on = pops.length ? noPopIns(p, sceneMs, pops, opts(p, { dipIn: true })) : null;
      const q = on?.dips ? on.params : p;
      const off = dipOut ? noPopAways(q, sceneMs, aways, opts(q, { dipOut: true })) : null;
      if (!on?.dips && !off?.dips) continue;
      asides.set(id, {
        ...y,
        stay: {
          params: off?.dips ? off.params : q,
          notes: [...(on?.dips ? on.notes : []), ...(off?.dips ? off.notes : [])],
          replaces: [...(on?.dips ? (poppedIn.get(i) ?? []) : []), ...(off?.dips ? (wentAway.get(i) ?? []) : [])],
          ...(on?.dips ? { dips: true as const } : {}),
          ...(off?.dips && next !== undefined ? { dipsNext: final[next]!.id } : {}),
        },
      });
    }
  }
  // Everything lies where it will (KI-983): whom the things they look at or point to did turn, and who has one at their
  // back all the same, by where it lies now; and the shots whose people would face otherwise by it.
  const toldNext = new Map<string, ReadonlyMap<string, Toward>>();
  let [astray, back] = [0, 0];
  for (const x of final) {
    const did = facedAt.get(x.id);
    if (!did) continue;
    const end = facedInTheEnd(x.params as RenderStageParams, x.endMs - x.startMs, did, a.about?.get(x.id), unturned);
    const notes = reports.find((r) => r.id === x.id)?.notes;
    if (end.right.length) notes?.push(`${end.right.length} person(s) face the thing they look at or point to, not the group's middle (KI-983)`);
    if (end.back.length) notes?.push(`${end.back.length} person(s) have their back to the thing they look at or point to (KI-983)`);
    back += end.back.length;
    if (!end.astray.length) continue;
    astray += end.astray.length;
    toldNext.set(x.id, end.toward);
  }
  return { built: { final, stills, reports, fallbacks, notes: dressed.notes, caught, ...(corners ? { corners } : {}), ...(asides.size ? { asides } : {}), flights, ...(dangers.size ? { dangers } : {}), ...(maps.size ? { maps } : {}) }, needs, jumps, jumpsAt, refaced, told: toldNext, astray, back };
}

/** How long the camera takes to move into a joined framing (KI-760), the calmer first; never faster than a snap. */
const JOIN_EASES_MS = [800, STAGE_MOTION.snapMs] as const;

/**
 * The eases a join tries for a move of this size beside a cut, in order (KI-825): none faster than a camera moves that
 * far (paceMs). The join's own 800 ms (or the least that pace allows, where that is longer), then longer ones, then
 * the quickest a small move may take.
 */
function joinEases(size: number): number[] {
  const least = paceMs(size);
  return [...new Set([Math.max(JOIN_EASES_MS[0], least), 1200, 1600, ...JOIN_EASES_MS, least].filter((ms) => ms >= least))];
}

/** What the camera's pace left in a shot (KI-825), as its notes; a join with the last shot of its place may still mend it. */
function paceLeftNotes(left: PaceLeft): string[] {
  const why = 'no way to mend it held everyone in frame and his corner and the captions clear (KI-825)';
  return [
    ...(left.opening ? [`the camera still moves on from the last shot's framing of this place faster than a camera does: ${why}`] : []),
    ...(left.breaths ? [`the camera still moves in and straight back out (or out and back in) ${left.breaths} time(s): ${why}`] : []),
  ];
}

const framesOf = (sceneMs: number) => Math.max(1, msToFrame(sceneMs, RENDER_LIMITS.fps));
const frameMs = (frame: number) => (frame * 1000) / RENDER_LIMITS.fps;

/** Two framings that read as one at a cut: under `FRAMING_CUT.same` apart in zoom and in aim (as the continuity check has it). */
function sameFraming(a: CameraPose, b: CameraPose): boolean {
  const ratio = Math.max(a.zoom, b.zoom) / Math.min(a.zoom, b.zoom);
  const shift = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * Math.max(a.zoom, b.zoom);
  return ratio - 1 < FRAMING_CUT.same && shift < FRAMING_CUT.same;
}

export interface JoinOpts {
  /** What the narrator needs clear in the shot cut to: his corner (and a presenter beat's room, KI-760); null: nothing. */
  corner: NarratorBox | null;
  /** What he needs clear in the shot cut from, where that is not `corner` (absent: `corner`). */
  lastCorner?: NarratorBox | null;
  /** The band the channel's captions are burned over (KI-739; absent or null: none). */
  band?: NarratorBox | null;
  aspect?: SpriteAspect;
  /** The large objects' sprites (a vehicle): not checked against the captions. */
  large?: ReadonlySet<string>;
  maxHold: number;
  motion: StageMotion;
  /**
   * A further test of a shot's camera changed for the join ('a': the shot cut from, 'b': the one cut to), false where
   * the change does not hold (KI-800: the narrator's moments out of his corner were placed with the camera as it was).
   * Absent: none.
   */
  holds?: (side: 'a' | 'b', before: RenderStageParams, after: RenderStageParams) => boolean;
}

/**
 * `after` (a scene's camera changed from `fromMs` to `toMs`) when it is as good as `before`: valid, nothing in the
 * narrator's corner in a frame where nothing was, no one further out of the picture than they were (heldWorseAt, KI-820:
 * a frame a hair short of holding everyone once let through a framing that left someone out), nothing the shot stages in
 * the air cut off in a frame where it was whole (KI-802), nothing under the captions that was not (KI-739: a prop, a
 * face or hands, by the cut's check), still for no longer, and holding by the caller's own test (`o.holds`) of that
 * side of the cut.
 */
function asGood(before: RenderStageParams, after: RenderStageParams, sceneMs: number, fromMs: number, toMs: number, o: JoinOpts, side: 'a' | 'b' = 'b'): RenderStageParams | null {
  const parsed = RenderStageParams.safeParse(after);
  if (!parsed.success || stageIssues(parsed.data, sceneMs).length) return null;
  const q = parsed.data;
  if (o.holds && !o.holds(side, before, q)) return null;
  // At a camera's pace (KI-825): no move in and straight back out that was not there, and a shot moving on from its
  // opening framing no faster than a camera does (where it did).
  if (breaths(q.camera.keys).length > breaths(before.camera.keys).length) return null;
  if (!openingKeepsPace(q.camera.keys) && openingKeepsPace(before.camera.keys)) return null;
  if (o.corner) {
    // As the stage draws everyone, walks on and off included (KI-814).
    const was = new Set(cornerFrames(before, sceneMs, o.corner, RENDER_LIMITS.fps, 'clear', o.aspect, o.motion));
    if (cornerFrames(q, sceneMs, o.corner, RENDER_LIMITS.fps, 'clear', o.aspect, o.motion).some((frame) => !was.has(frame))) return null;
  }
  const flying = stagesFlight(q);
  for (let frame = 0; frame < framesOf(sceneMs); frame++) {
    const ms = frameMs(frame);
    if (ms >= fromMs && ms <= toMs && heldWorseAt(before, q, ms, o.aspect)) return null;
    if (flying && ms >= fromMs && ms <= toMs && !flightsWholeAt(q, ms, o.aspect) && flightsWholeAt(before, ms, o.aspect)) return null;
  }
  if (o.band) {
    const look = { ...(o.aspect ? { aspect: o.aspect } : {}), ...(o.large ? { large: o.large } : {}) };
    const under = (p: RenderStageParams) => captionHits(p, sceneMs, o.band!, look).map((h) => `${h.kind} ${h.id}`);
    const was = new Set(under(before));
    if (under(q).some((h) => !was.has(h))) return null;
  }
  return longestStillMs(q, sceneMs, o.motion) > Math.max(o.maxHold, longestStillMs(before, sceneMs, o.motion)) ? null : q;
}

/**
 * A shot opening on `from`, then on to its own camera: its next key's move starting from there (when that is not
 * faster than a snap), or an eased move into its own first framing first.
 */
function openingsOn(keys: readonly StageCameraKey[], from: CameraPose): { keys: StageCameraKey[]; toMs: number; how: string }[] {
  const first = keys[0]!;
  const next = keys[1];
  const on = { ...first, zoom: from.zoom, x: from.x, y: from.y };
  const out: { keys: StageCameraKey[]; toMs: number; how: string }[] = [];
  if (!next || next.atMs - first.atMs >= STAGE_MOTION.snapMs) out.push({ keys: [on, ...keys.slice(1)], toMs: next?.atMs ?? Infinity, how: 'its own camera moves on from there' });
  // At a camera's pace (KI-825): an ease into its own framing no faster than a camera moves that far.
  for (const ease of joinEases(moveSize(from, first))) {
    const at = first.atMs + ease;
    if (next && next.atMs - at < STAGE_MOTION.snapMs) continue;
    out.push({ keys: [on, { ...first, atMs: at, ease: 'smooth' }, ...keys.slice(1)], toMs: at, how: `the camera eases into its own framing over ${ease} ms` });
  }
  return out;
}

/**
 * A shot ending on `to`: its camera, at rest since its last move, moving there over its last moments. A key that only
 * holds the framing the camera already has is no move (KI-800: three such keys once left the newsroom's camera the
 * 400 ms move alone, with seconds of rest before it for the calmer one); those after the move's start go. `hurried`:
 * the last resort before a jump at the cut (KI-825), its last move eased on to its end however far, then the join's
 * own eases however fast. A way that pans the camera straight back on its own last move, where the shot did not, is
 * tried last (KI-865: render 4's SH094 panned 7% across and, 0.8 s later, 7% straight back to the next shot's framing,
 * which two reviews read as the camera wobbling, when its last move could go there instead): better than a jump at
 * the cut, not than a way without it.
 */
function closingsOn(keys: readonly StageCameraKey[], to: CameraPose, sceneMs: number, hurried = false): { keys: StageCameraKey[]; fromMs: number; how: string }[] {
  const last = keys[keys.length - 1]!;
  let rest = keys.length - 1;
  while (rest > 0 && keys[rest - 1]!.zoom === last.zoom && keys[rest - 1]!.x === last.x && keys[rest - 1]!.y === last.y) rest--;
  const end = Math.floor(frameMs(framesOf(sceneMs) - 1));
  const out: { keys: StageCameraKey[]; fromMs: number; how: string }[] = [];
  const prev = keys[rest - 1];
  const easedOn = (k: StageCameraKey) => ({ keys: [...keys.slice(0, rest), { ...last, atMs: end, zoom: to.zoom, x: to.x, y: to.y, ease: 'smooth' as const }], fromMs: k.atMs, how: 'its last move goes there instead, eased on to its end' });
  if (hurried && prev && end > prev.atMs) out.push(easedOn(prev));
  for (const ease of hurried ? JOIN_EASES_MS : joinEases(moveSize(last, to))) {
    const at = end - ease;
    // A closing that starts during the last move cuts it short where the camera then is (KI-825: a short shot's own
    // last move can leave no room at its end otherwise).
    if (at < keys[rest]!.atMs && !(prev && at > prev.atMs)) continue;
    const kept = keys.filter((k) => k.atMs <= at);
    const hold = kept[kept.length - 1]!.atMs < at ? [{ ...last, ...(at < keys[rest]!.atMs ? poseOf(cameraAt(keys, at)) : {}), atMs: at, ease: 'smooth' as const }] : [];
    out.push({ keys: [...kept, ...hold, { ...last, atMs: end, zoom: to.zoom, x: to.x, y: to.y, ease: 'smooth' }], fromMs: at < keys[rest]!.atMs ? prev!.atMs : at, how: `the camera moves there over its last ${ease} ms` });
  }
  // Or its last move goes there instead, as it was timed or eased on to the shot's end, no faster than it was or than a
  // camera moves that far (KI-825: a move back held off to keep the camera from breathing, or a short shot's own last
  // move, can leave no room at the end for one more).
  if (prev && !hurried) {
    const size = moveSize(prev, to);
    const paced = (ms: number) => size <= moveSize(prev, last) || ms >= paceMs(size);
    const [fromMs, toMs] = moveSpan(keys, rest);
    if (paced(toMs - fromMs)) out.push({ keys: [...keys.slice(0, rest), ...keys.slice(rest).map((k) => ({ ...k, zoom: to.zoom, x: to.x, y: to.y }))], fromMs, how: 'its last move goes there instead' });
    if (end - prev.atMs > toMs - fromMs && paced(end - prev.atMs)) out.push(easedOn(prev));
  }
  const had = wobbles(keys).length;
  const wobbly = (c: { keys: StageCameraKey[] }) => wobbles(c.keys).length > had;
  return [...out.filter((c) => !wobbly(c)), ...out.filter(wobbly)];
}

/**
 * Where both shots meet when neither can take the other's framing (KI-760): between the two, the middle first; then,
 * where the one keeps the corner clear only by aiming one way and the other holds everyone only by aiming the other,
 * wider, halfway out from the middle and then the whole set (which holds everyone clear of the corner: spaceActors).
 */
const MEETS = [0.5, 0.25, 0.75] as const;
const WIDER = [0.5, 1] as const;
const WHOLE_SET: CameraPose = { zoom: 1, x: 0, y: 0 };

const round3 = (v: number) => Math.round(v * 1000) / 1000;
const between = (a: CameraPose, b: CameraPose, t: number): CameraPose => ({ zoom: round3(a.zoom + (b.zoom - a.zoom) * t), x: round3(a.x + (b.x - a.x) * t), y: round3(a.y + (b.y - a.y) * t) });

/**
 * A straight cut within one place joined (KI-760). The framing is carried on at such a cut (continuousFraming), but
 * keeping everyone in frame and the narrator's corner clear (both reckoned over the whole shot) could ease the carried
 * first key again, for someone who only comes on later or a corner that only fills later: the picture moved at the cut.
 * Now the shot opens on the last one's framing all the same and moves on to its own; or, where that does not hold, the
 * last shot ends on this one's opening framing, moving there over its last moments; or, where neither holds (the last
 * framing shows the corner filled in this shot, this one cuts off someone at the end of the last), both meet on a
 * framing between the two. Each is checked frame by frame (see asGood: the corner, everyone held, the captions, the
 * stillness) and the first that holds is kept; when none does, the cut stays as it was (the continuity check names it).
 */
export function joinCut(a: { params: RenderStageParams; sceneMs: number }, b: { params: RenderStageParams; sceneMs: number }, o: JoinOpts): { b?: { params: RenderStageParams; note: string }; a?: { params: RenderStageParams; note: string } } | null {
  const end = cameraAt(a.params.camera.keys, Math.max(0, a.sceneMs - 1));
  const start = cameraAt(b.params.camera.keys, 0);
  if (!b.params.camera.keys.length || !a.params.camera.keys.length || sameFraming(end, start)) return null;
  // The last shot is checked against what it keeps clear itself.
  const oa: JoinOpts = o.lastCorner === undefined ? o : { ...o, corner: o.lastCorner };
  const opens = (to: CameraPose) => firstHolding(openingsOn(b.params.camera.keys, to), (c) => steadied('b', b, c.keys, 0, c.toMs, o));
  const closes = (to: CameraPose, hurried = false) => firstHolding(closingsOn(a.params.camera.keys, to, a.sceneMs, hurried), (c) => steadied('a', a, c.keys, c.fromMs, a.sceneMs, oa));
  // Once the last shot ends on this one's opening framing, this one opens on the last one's: its first move is then
  // one after a cut within one place, at a camera's pace where that holds (KI-825).
  const closed = (r: { c: { how: string }; r: { q: RenderStageParams; also: string } }) => {
    const settled = paceFaults(b.params.camera.keys, true) ? steadied('b', b, b.params.camera.keys, 0, 0, o) : null;
    return {
      a: { params: r.r.q, note: `ends on the next shot's framing of this place: ${r.c.how} (KI-760)${r.r.also}` },
      ...(settled?.also ? { b: { params: settled.q, note: settled.also.slice(2) } } : {}),
    };
  };
  const opening = opens(end);
  if (opening) return { b: { params: opening.r.q, note: `opens on the last shot's framing of this place and ${opening.c.how} (KI-760)${opening.r.also}` } };
  const closing = closes(start);
  if (closing) return closed(closing);
  const middle = between(end, start, 0.5);
  const meets = [...MEETS.map((t) => ({ meet: between(end, start, t), how: 'between the two' })), ...WIDER.map((t) => ({ meet: between(middle, WHOLE_SET, t), how: 'wider than either' }))];
  for (const { meet, how } of meets) {
    const closing = closes(meet);
    if (!closing) continue;
    const opening = opens(meet);
    if (!opening) continue;
    return {
      a: { params: closing.r.q, note: `ends on a framing ${how} (its own and the next shot's of this place), which that shot opens on: ${closing.c.how} (KI-760)${closing.r.also}` },
      b: { params: opening.r.q, note: `opens on the framing the last shot of this place ends on, ${how} (that one's and its own), and ${opening.c.how} (KI-760)${opening.r.also}` },
    };
  }
  // Else the last shot hurries there rather than leave a jump at the cut (KI-825: a move faster than a camera's pace,
  // ending at the cut, reads better than the picture jumping); else both meet as above, the last shot hurrying.
  const hurried = closes(start, true);
  if (hurried) return closed(hurried);
  for (const { meet, how } of meets) {
    const closing = closes(meet, true);
    if (!closing) continue;
    const opening = opens(meet);
    if (!opening) continue;
    return {
      a: { params: closing.r.q, note: `ends on a framing ${how} (its own and the next shot's of this place), which that shot opens on: ${closing.c.how} (KI-760)${closing.r.also}` },
      b: { params: opening.r.q, note: `opens on the framing the last shot of this place ends on, ${how} (that one's and its own), and ${opening.c.how} (KI-760)${opening.r.also}` },
    };
  }
  return null;
}

const poseOf = (p: CameraPose): CameraPose => ({ zoom: round3(p.zoom), x: round3(p.x), y: round3(p.y) });

/** The first of `ways` that holds (`test` not null), with what the test gave; null: none. */
function firstHolding<T, R>(ways: readonly T[], test: (way: T) => R | null): { c: T; r: R } | null {
  for (const c of ways) {
    const r = test(c);
    if (r) return { c, r };
  }
  return null;
}

/**
 * One side of a join with its camera `keys`, brought to a camera's pace first (KI-825): a join whose carried framing
 * moves on too fast, or in and straight back out, is steadied as a shot's own camera is (steadyCamera), each change
 * checked as the join is (asGood, over the whole shot) and keeping the framing the join meets on (the first key cut
 * to, the last cut from). The params when that holds, with the steadying's notes (`also`); else null.
 */
function steadied(side: 'a' | 'b', s: { params: RenderStageParams; sceneMs: number }, keys: StageCameraKey[], fromMs: number, toMs: number, o: JoinOpts): { q: RenderStageParams; also: string } | null {
  const test = (k: StageCameraKey[], f: number, t: number) => asGood(s.params, { ...s.params, camera: { keys: k } }, s.sceneMs, f, t, o, side);
  const meets = (k: StageCameraKey[]) => {
    const [p, q] = side === 'b' ? [k[0], keys[0]] : [k[k.length - 1], keys[keys.length - 1]];
    return !!p && !!q && p.zoom === q.zoom && p.x === q.x && p.y === q.y;
  };
  const steady = steadyCamera(keys, s.sceneMs, side === 'b', (k) => meets(k) && !!test(k, 0, s.sceneMs));
  const q = steady.notes.length ? test(steady.keys, 0, s.sceneMs) : test(keys, fromMs, toMs);
  return q ? { q, also: steady.notes.map((n) => `; ${n}`).join('') } : null;
}

/** The smallest box holding both. */
const unionBox = (p: NarratorBox, q: NarratorBox): NarratorBox => ({ x0: Math.min(p.x0, q.x0), x1: Math.max(p.x1, q.x1), y0: Math.min(p.y0, q.y0), y1: Math.max(p.y1, q.y1) });

/**
 * What each scene keeps clear for the narrator (KI-760), by its id and its place (null: not a stage scene; '': a stage
 * scene without a set): his corner, and where he has a presenter beat (`rooms`, by scene id), the beat's room as well, in
 * the beat's shot and in every shot of its visit to the place before it (the shots of the place with no more than
 * MAX_CUTAWAYS shots of other places between each, as the continuity check pairs them), so none of them moves anyone for
 * it. A shot after the beat needs no more than his corner: its people stand where they stood (places.ts).
 */
export function visitBoxes(ids: readonly string[], places: readonly (string | null)[], corner: NarratorBox, rooms?: ReadonlyMap<string, NarratorBox>): (NarratorBox | null)[] {
  const out = places.map((p) => (p === null ? null : corner));
  if (!rooms?.size) return out;
  ids.forEach((id, j) => {
    const room = rooms.get(id);
    const place = places[j];
    if (!room || out[j] === null) return;
    for (let k = j; ; ) {
      out[k] = unionBox(out[k]!, room);
      if (!place) break;
      let i = k - 1;
      while (i >= 0 && places[i] !== place) i--;
      if (i < 0 || k - i - 1 > MAX_CUTAWAYS) break;
      k = i;
    }
  });
  return out;
}

/** An object as the last shot left it, standing there from the first frame. */
const standingLeft = (l: LeftObject): StageProp => {
  const { turns: _turns, flip: _flip, ...prop } = l.prop;
  const key = { atMs: 0, x: l.x, y: l.y, rotation: l.rotation, scale: l.scale };
  return { ...prop, keys: [key], placement: l.prop.placement === 'flies' ? 'flies' : 'rests', ...(l.flip ? { flip: true } : {}) };
};

/**
 * A built stage scene with the narrator's corner clear. Clearing can ease a camera punch-in away; when that leaves the
 * scene still for longer than `maxHold`, motion is added again and the corner cleared once more (kept only if clear).
 */
function clearedFor(params: RenderStageParams, sceneMs: number, corner: ReturnType<typeof narratorZone>['reserved'], o: { maxHold: number; motion: StageMotion; where: Parameters<typeof clearNarratorZone>[3]['surfaces']; aspect?: SpriteAspect; large?: ReadonlySet<string>; band?: NarratorBox | null }): ClearedCorner {
  const opts = { fps: RENDER_LIMITS.fps, surfaces: o.where ?? null, ...(o.aspect ? { aspect: o.aspect } : {}), ...(o.large ? { large: o.large } : {}), band: o.band ?? null };
  const c = clearNarratorZone(params, sceneMs, corner, opts);
  if (!c.cleared || !c.changed || longestStillMs(c.params, sceneMs, o.motion) <= o.maxHold) return c;
  const moved = ensureMotion(c.params, sceneMs, o.maxHold, o.motion, o.aspect);
  const again = clearNarratorZone(moved.params, sceneMs, corner, opts);
  return again.cleared ? { ...again, changed: true, notes: [...c.notes, ...again.notes, 'motion added again after the camera was eased'] } : c;
}
