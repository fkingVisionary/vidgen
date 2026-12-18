import { RENDER_LIMITS, type RenderStageParams, type StageActor, type StagePose } from '@docengine/core';
import { poseIndexAt } from '@docengine/render';
import { ARRIVE_MS, SEATED, SEATED_POSE } from './places.ts';
import { FRAME_ASPECT } from './rules.ts';
import { spritePath } from './types.ts';

// ── No one walks on the spot (SYS-1) ──────────────────────────────────────────────────────────────────────────────
//
// A person on the stage stands on one spot: they move only as they walk on or off. A pose drawn on the move (walking,
// jogging, striding, hurrying) held while they stand reads as someone frozen mid-stride, or jogging on the spot. Story 1
// rebuilt held 34 such poses in 17 shots, 0.6 to 4.8 s each (48.8 s in all), and froze three crew members mid-step for
// 3.9 to 6.7 s: its reviewers saw a masked man frozen mid-stride with his boxes (SH002), helicopter crews walking on the
// spot (SH017, SH045) and a jogger running on the spot through three shots (SH082 to SH088). People drawn walking walk
// on and off instead, and stand in a standing pose of theirs. So do people drawn coming in or mid-step across the floor
// (KI-791): story 1 rebuilt held an officer `stepping-in` and a task force officer `entering-weapon-low` where they
// stood. A step on the spot (back in surprise, down from a cabin) is a beat of its own, held FREEZE_MS at most
// (KI-860).

/** A word of a pose's key that names moving across the floor: a walk, a jog, a run, a stride, a hurry... */
const MOVING_WORD = /^(?:walk(?:s|ing)?|jog(?:s|ging)?|run(?:s|ning)?|strid(?:e|es|ing)|hurr(?:y|ies|ying)|march(?:es|ing)?|sprint(?:s|ing)?|dash(?:es|ing)?|rush(?:es|ing)?|pacing|stroll(?:s|ing)?|trot(?:s|ting)?)$/;
/** A word of a pose's key that names coming in: someone drawn entering is on the move. */
const ENTERING_WORD = /^(?:enter(?:s|ing)?)$/;
/** A word of a pose's key that names a step taken. */
const STEPPING_WORD = /^(?:step|steps|stepping)$/;
/** A step on the spot (back in surprise, down from a cabin, up onto a thing, aside) is a beat, not a walk across the floor. */
const ON_THE_SPOT = /^(?:back|backward|backwards|down|up|aside)$/;
/** A pose drawn frozen mid-step on purpose (a transition's gag the choreography asks for) is a pose held, not a walk. */
const FROZEN_WORD = /^(?:frozen|freez(?:e|es|ing))$/;
/** Words of a pose's key that say the person holds or carries something. */
const HOLDING = new Set(['holding', 'holds', 'carrying', 'carries', 'armed', 'with', 'clutching', 'gripping', 'cradling']);
/** Words of a pose's key that name neither a thing held nor a way of holding it. */
const PLAIN = new Set(['and', 'the', 'a', 'an', 'to', 'from', 'at', 'on', 'in', 'of', 'into', 'out', 'off', 'up', 'down', 'over', 'away', 'left', 'right', 'back', 'forward', 'backward', 'backwards', 'low', 'high', 'quick', 'quickly', 'fast', 'slow', 'slowly', 'briskly', 'look', 'looking', 'glance', 'glancing', 'mid', 'step', 'steps', 'stepping', 'enter', 'enters', 'entering']);
/** A pose held this long or less while its person stands is the end of a step (arriving, setting off): left as it is. */
export const STEP_MS = 400;
/** A word of a pose's key that names a step: frozen mid-step, a pose is a beat (a transition's gag), not a walk. */
const STEP_WORD = /^(?:step|steps|stepping|strid(?:e|es|ing)|walk(?:s|ing)?)$/;
/**
 * A freeze mid-step, or a step on the spot, is held this long at most: held for longer it reads as a drawing stuck
 * mid-stride (render 4's SH045 held one 6.7 s), or someone walking on the spot (KI-860: story 1 held its hangar crews
 * frozen mid-step for 2 s and stepping back for whole shots of 2.9 to 4.7 s, and three of four reviewers saw them
 * walking on the spot, or walking calmly past the fake bombs).
 */
export const FREEZE_MS = 1000;

/** A pose sprite's key (its file's name, `cast/characters/<who>/<key>.png`). */
const keyOf = (sprite: string): string => /\/([^/]+)\.png$/.exec(sprite)?.[1] ?? '';
/** Whose drawing a pose sprite is (`cast/characters/<who>/...`), or null for one that is not a cast drawing. */
export const whoOf = (sprite: string): string | null => /(?:^|\/)characters\/([a-z0-9-]+)\/[^/]+\.png$/.exec(sprite)?.[1] ?? null;
const wordsOf = (sprite: string): string[] => keyOf(sprite).split('-').filter(Boolean);

/**
 * How a person's pose is drawn on the move: 'walk' where its key names a walk, a jog, a run, a stride or a hurry,
 * coming in, or a step across the floor; 'freeze' where it is frozen mid-step, or a step on the spot (back, down, up,
 * aside: drawn mid-stride, KI-860), a beat held FREEZE_MS at most; null for any other pose.
 */
export function movingAs(sprite: string): 'walk' | 'freeze' | null {
  if (!whoOf(sprite)) return null;
  const words = wordsOf(sprite);
  if (words.some((w) => FROZEN_WORD.test(w))) return words.some((w) => STEP_WORD.test(w)) ? 'freeze' : null;
  if (words.some((w) => MOVING_WORD.test(w) || ENTERING_WORD.test(w))) return 'walk';
  if (!words.some((w) => STEPPING_WORD.test(w))) return null;
  return words.some((w) => ON_THE_SPOT.test(w)) ? 'freeze' : 'walk';
}

/** Whether a person's pose is drawn walking (a walk, a jog, a run, a stride or a hurry; not a freeze mid-step). */
export const onTheMove = (sprite: string): boolean => movingAs(sprite) === 'walk';

/** Whether a pose is one a person stands in: not on the move, frozen mid-step or a step on the spot, seated, crouching or kneeling. */
export function standingPose(sprite: string, poseScale?: (sprite: string) => number | undefined): boolean {
  const words = wordsOf(sprite);
  if (!words.length || movingAs(sprite) || words.some((w) => FROZEN_WORD.test(w)) || SEATED_POSE.test(keyOf(sprite))) return false;
  return (poseScale?.(sprite) ?? 1) >= SEATED;
}

/** What a pose's key says is held (the things), and how (the holding words, `with` aside). */
function heldIn(sprite: string): { things: Set<string>; ways: Set<string>; holds: boolean } {
  const words = wordsOf(sprite);
  const things = new Set(words.filter((w) => !MOVING_WORD.test(w) && !ENTERING_WORD.test(w) && !FROZEN_WORD.test(w) && !HOLDING.has(w) && !PLAIN.has(w)));
  const ways = new Set(words.filter((w) => HOLDING.has(w) && w !== 'with'));
  return { things, ways, holds: words.some((w) => HOLDING.has(w)) };
}

/** Each person's drawings the story uses (their sprite → how many times a pose starts on it), from its stage scenes. */
export type DrawnPoses = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** Each person's drawings among `paths` (by the person's key, as posesDrawn has it), in the order given. */
export function drawingsOf(paths: Iterable<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const path of paths) {
    const who = whoOf(path);
    if (who) out.set(who, [...(out.get(who) ?? []), path]);
  }
  return out;
}

export function posesDrawn(scenes: readonly (RenderStageParams | null)[]): DrawnPoses {
  const out = new Map<string, Map<string, number>>();
  for (const p of scenes) {
    for (const a of p?.actors ?? []) {
      for (const pose of a.poses) {
        const who = whoOf(pose.sprite);
        if (!who) continue;
        const mine = out.get(who) ?? new Map<string, number>();
        mine.set(pose.sprite, (mine.get(pose.sprite) ?? 0) + 1);
        out.set(who, mine);
      }
    }
  }
  return out;
}

/** The pose a person shows at a time. */
const poseShowing = (a: Pick<StageActor, 'poses'>, ms: number): StagePose => a.poses[poseIndexAt(a.poses, ms)]!;

/**
 * People drawn on the move walk on and off (SYS-1): someone who pops up where they stand in a pose drawn on the move
 * walks on instead, and someone who shrinks away in one walks off, by the frame's nearer side (the other where the
 * narrator's corner is on the nearer side). Render 4's jogger popped up at a forest edge mid-stride and shrank away
 * five seconds later (SH082). Whoever is already standing here at the cut (`hold`) is left as they are; the build then
 * keeps the ways on and off clear of people (waysClear: one whose way passes someone pops up or shrinks away again).
 */
export function walksOnAndOff(p: RenderStageParams, o: { hold?: ReadonlySet<string>; narrator?: 'left' | 'right' | null }): { params: RenderStageParams; notes: string[]; off: Set<string> } {
  const side = (a: StageActor): 'left' | 'right' => {
    const nearer = a.x < 0.5 ? 'left' : 'right';
    return nearer === o.narrator ? (nearer === 'left' ? 'right' : 'left') : nearer;
  };
  const on: string[] = [];
  const off = new Set<string>();
  const actors = p.actors.map((a) => {
    if (o.hold?.has(a.id)) return a;
    let next = a;
    if (a.enter.from === 'none' && onTheMove(poseShowing(a, a.enter.atMs).sprite)) {
      next = { ...next, enter: { atMs: a.enter.atMs, from: side(a) } };
      on.push(a.id);
    }
    if (a.exit?.to === 'none' && onTheMove(poseShowing(a, a.exit.atMs).sprite)) {
      next = { ...next, exit: { atMs: a.exit.atMs, to: side(a) } };
      off.add(a.id);
    }
    return next;
  });
  if (!on.length && !off.size) return { params: p, notes: [], off };
  const notes = [
    on.length ? `${on.join(', ')} walk on rather than pop up mid-stride` : null,
    off.size ? `${[...off].join(', ')} walk off rather than shrink away mid-stride` : null,
  ].filter((n): n is string => n !== null);
  return { params: { ...p, actors }, notes: [`${notes.join('; ')} (SYS-1)`], off };
}

// ── Walking across the floor (KI-844) ────────────────────────────────────────────────────────────────────────────────
//
// A person already standing in a place when a shot of it starts stands where they stood (CUT-2, keepBlocking): a cut
// back to a place never moves them. The plan may have them cross it in the shot, to the thing they act on: story 1's
// plan walked the robber from the helicopter to the glass roof he breaks in by (SH124, drawn striding and then walking
// armed), and the place kept him by the helicopter, 38% of the frame away, standing (his walk stripped, SYS-1) for the
// whole break-in. Such a person walks there instead: from where they stood to where the plan stages them, while it draws
// them walking.

/** A walk across shorter than this share of the frame's width is no walk: they stand where they stood. */
export const WALK_MIN = 0.1;
/** No walk across is quicker than this (ms). */
export const WALK_MIN_MS = 600;
/** No one walks across faster than this many of their own heights a second (a brisk cartoon walk is about 1.5, a run 3). */
export const WALK_PACE = 3;
/** Where the plan's spot is not kept, the nearest of these either side of it (shares of the frame's width) that is. */
export const WALK_NEAR = [0.01, 0.02, 0.03, 0.04, 0.05, 0.06] as const;

/**
 * Where someone walks across the floor in a shot (KI-844): someone already standing here at the cut (`hold`, standing
 * from the cut) whom the plan (`staged`, the shot as planned before the place kept anyone where they stood) stands
 * WALK_MIN or more of the frame from where they stand, and draws walking (a run of poses drawn on the move, movingAs)
 * until a pose of theirs not drawn so, or to the shot's end when they do not walk off, walks there over that run: no
 * quicker than WALK_MIN_MS, nor faster than WALK_PACE. Each walk is kept where it passes no one (`passes`) and the shot
 * with it is as good as without (`ok`: no one more overlapping, in the narrator's corner, in front of a large object or
 * in a solid thing, nor off the floor, nor their head put on the set's painted lines); where the plan's spot is not
 * kept, the nearest WALK_NEAR of it that is (the shorter walk first); else they stand where they stood, as before.
 */
export function walksAcross(
  p: RenderStageParams,
  staged: RenderStageParams,
  sceneMs: number,
  o: { hold: ReadonlySet<string>; ok: (before: RenderStageParams, after: RenderStageParams) => boolean; passes: (a: StageActor, all: readonly StageActor[]) => readonly StageActor[] },
): { params: RenderStageParams; notes: string[] } {
  let q = p;
  const walked: string[] = [];
  for (const a of p.actors) {
    const plan = staged.actors.find((y) => y.id === a.id);
    if (!plan || !o.hold.has(a.id) || a.walk || a.enter.from !== 'here' || Math.abs(plan.x - a.x) < WALK_MIN) continue;
    const poses = [...a.poses].sort((x, y) => x.atMs - y.atMs);
    const first = poses.findIndex((x) => movingAs(x.sprite) === 'walk');
    if (first < 0) continue;
    const stop = poses.findIndex((x, k) => k > first && movingAs(x.sprite) !== 'walk');
    // A run of walking poses on to their walk off is the walk off, not one across.
    if (stop < 0 && a.exit) continue;
    const atMs = first === 0 ? 0 : poses[first]!.atMs;
    const endMs = stop < 0 ? sceneMs : poses[stop]!.atMs;
    const ms = Math.round(endMs - atMs);
    if (ms < WALK_MIN_MS) continue;
    const back = Math.sign(a.x - plan.x);
    const spots = [plan.x, ...WALK_NEAR.flatMap((d) => [plan.x + back * d, plan.x - back * d])].map((x) => Math.round(x * 1000) / 1000);
    for (const x of spots) {
      const heights = (Math.abs(x - a.x) * FRAME_ASPECT) / a.height;
      if (Math.abs(x - a.x) < WALK_MIN || heights / (ms / 1000) > WALK_PACE) continue;
      const walker: StageActor = { ...a, x, walk: { atMs, ms, from: a.x } };
      const next = { ...q, actors: q.actors.map((y) => (y.id === a.id ? walker : y)) };
      if (o.passes(walker, next.actors).length || !o.ok(q, next)) continue;
      q = next;
      walked.push(a.id);
      break;
    }
  }
  if (!walked.length) return { params: p, notes: [] };
  return { params: q, notes: [`${walked.join(', ')} walk across to where the shot has them rather than stand where they stood (KI-844)`] };
}

/** Where a person moves in a shot: walking on (until they arrive), across the floor (KI-844) and off (from setting off to the end). */
function movingSpans(a: StageActor, sceneMs: number): [number, number][] {
  const spans: [number, number][] = [];
  if (a.enter.from !== 'none' && a.enter.from !== 'here') spans.push([a.enter.atMs, a.enter.atMs + ARRIVE_MS]);
  if (a.walk) spans.push([a.walk.atMs, a.walk.atMs + a.walk.ms]);
  if (a.exit && a.exit.to !== 'none') spans.push([a.exit.atMs, sceneMs]);
  return spans;
}

/** A stretch of a pose's time, and whether its person moves through it. */
interface Stretch {
  from: number;
  to: number;
  moving: boolean;
}

/** The stretches of [from, to) while the person moves or stands, a stand of STEP_MS or less counted as moving (the end of a step). */
function stretchesOf(from: number, to: number, spans: readonly [number, number][]): Stretch[] {
  const cuts = [...new Set([from, to, ...spans.flat().filter((t) => t > from && t < to)])].sort((x, y) => x - y);
  const raw: Stretch[] = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const [t, u] = [cuts[k]!, cuts[k + 1]!];
    const moving = spans.some(([s, e]) => s <= t && u <= e);
    const last = raw[raw.length - 1];
    if (last && last.moving === moving) last.to = u;
    else raw.push({ from: t, to: u, moving });
  }
  const out: Stretch[] = [];
  for (const s of raw) {
    const moving = s.moving || s.to - s.from <= STEP_MS;
    const last = out[out.length - 1];
    if (last && last.moving === moving) last.to = s.to;
    else out.push({ ...s, moving });
  }
  return out;
}

/** What stillWhenStanding stands people in: the story's drawings of theirs, which ones the run has, their sizes. */
export interface StillOpts {
  drawn: DrawnPoses;
  has: (path: string) => boolean;
  poseScale?: ((sprite: string) => number | undefined) | undefined;
  /** A standing drawing for someone with none in the shot to stand in, before their base drawing (KI-860). */
  standIn?: ((a: StageActor) => string | null | undefined) | undefined;
}

/**
 * The standing pose a person takes for a pose drawn on the move: one of their drawings holding what the walk's key
 * says they hold (`walking-with-paper` → `holding-paper`, `walk-carrying` → `carrying-two-boxes`, the one they hold in
 * this shot first, else the one the story uses most); else the standing pose they last stood in before it in this
 * shot, else the next (after a freeze, the next first: what they do once it is over); else the one `standIn` gives
 * them (beside a danger, the wary drawing they hold there: KI-860); else their base drawing. Null: none they have.
 */
function standingFor(
  a: StageActor,
  index: number,
  o: StillOpts,
  after = false,
): string | null {
  const sprite = a.poses[index]!.sprite;
  const who = whoOf(sprite);
  const stands = (s: string) => whoOf(s) === who && standingPose(s, o.poseScale);
  const want = heldIn(sprite);
  if (want.holds && who) {
    const here = new Set(a.poses.map((x) => x.sprite));
    const drawn = o.drawn.get(who) ?? new Map<string, number>();
    const scored = [...drawn.keys()]
      .filter((s) => stands(s) && o.has(s))
      .map((s) => {
        const got = heldIn(s);
        const things = [...want.things].filter((w) => got.things.has(w)).length;
        const ways = [...want.ways].filter((w) => got.ways.has(w)).length;
        const fits = got.holds && (want.things.size ? things > 0 : ways > 0);
        return { s, fits, score: things * 2 + ways, here: here.has(s) ? 1 : 0, uses: drawn.get(s) ?? 0 };
      })
      .filter((c) => c.fits)
      .sort((x, y) => y.score - x.score || y.here - x.here || y.uses - x.uses || x.s.localeCompare(y.s));
    if (scored.length) return scored[0]!.s;
  }
  const before = () => a.poses.slice(0, index).reverse().find((x) => stands(x.sprite))?.sprite;
  const later = () => a.poses.slice(index + 1).find((x) => stands(x.sprite))?.sprite;
  const near = after ? (later() ?? before()) : (before() ?? later());
  if (near) return near;
  const given = o.standIn?.(a);
  if (given && stands(given) && o.has(given)) return given;
  const base = who ? spritePath.base(who) : null;
  return base && o.has(base) ? base : null;
}

/**
 * No one walks on the spot (SYS-1): a pose drawn on the move shows while its person moves (walking on, until they
 * arrive; walking off, from setting off); held while they stand it gives way to a standing pose of theirs
 * (standingFor), as they arrive, and the walk comes back as they set off. A stand of STEP_MS or less is the end of a
 * step and keeps the walk. A freeze mid-step is held FREEZE_MS at most, then they stand. The changed poses lose their
 * scale and sideways move (the build draws each pose at its size and keeps the head in place again after this).
 * Someone with none of their drawings to stand in keeps the walk, and a note says so.
 */
export function stillWhenStanding(p: RenderStageParams, sceneMs: number, o: StillOpts): { params: RenderStageParams; notes: string[] } {
  const stood: string[] = [];
  const kept: string[] = [];
  let changed = false;
  const actors = p.actors.map((a) => {
    if (!a.poses.some((x) => movingAs(x.sprite))) return a;
    const poses = [...a.poses].sort((x, y) => x.atMs - y.atMs);
    const spans = movingSpans(a, sceneMs);
    // Seen until the end, or until they start to shrink away where they stand.
    const goneAt = a.exit?.to === 'none' ? a.exit.atMs : sceneMs;
    // When the freeze a pose is part of began: a turn round in a freeze starts a copy of it, the same freeze.
    const frozeAt = (i: number): number => {
      let j = i;
      while (j > 0 && poses[j - 1]!.sprite === poses[i]!.sprite) j--;
      return Math.max(j === 0 ? 0 : poses[j]!.atMs, a.enter.atMs);
    };
    const out: StagePose[] = [];
    let mine = false;
    poses.forEach((pose, i) => {
      const from = Math.max(i === 0 ? 0 : pose.atMs, a.enter.atMs);
      const to = Math.min(poses[i + 1]?.atMs ?? sceneMs, goneAt);
      const how = movingAs(pose.sprite);
      if (!how || to <= from) return void out.push(pose);
      // A freeze mid-step is a beat: its first FREEZE_MS is held as it is.
      const parts = stretchesOf(from, to, how === 'freeze' ? [...spans, [frozeAt(i), frozeAt(i) + FREEZE_MS]] : spans);
      if (parts.every((s) => s.moving)) return void out.push(pose);
      const still = standingFor({ ...a, poses }, i, o, how === 'freeze');
      if (!still) {
        kept.push(a.id);
        return void out.push(pose);
      }
      mine = true;
      parts.forEach((s, k) => {
        const sprite = s.moving ? pose.sprite : still;
        // The first stretch keeps the pose's own start (the first pose holds from the shot's start whatever its time).
        const atMs = k === 0 ? pose.atMs : s.from;
        out.push(sprite === pose.sprite ? { ...pose, atMs } : { atMs, sprite });
      });
    });
    if (!mine) return a;
    // A pose the same as the one before it is no change of pose: dropped, unless the person turns round as it starts
    // (a turn starts a pose, whose head is kept in place on its own: pose-scale.ts withHeadsKept).
    const turnsAt = (t0: number, t1: number) => (a.turns ?? []).some((t) => t > t0 && t <= t1);
    const merged = out.filter((x, k) => k === 0 || x.sprite !== out[k - 1]!.sprite || turnsAt(out[k - 1]!.atMs, x.atMs));
    if (merged.length > RENDER_LIMITS.stage.maxPoses) {
      kept.push(a.id);
      return a;
    }
    stood.push(a.id);
    changed = true;
    return { ...a, poses: merged };
  });
  const notes = [
    stood.length ? `${stood.join(', ')} stand in a standing pose rather than walk on the spot (SYS-1)` : null,
    kept.length ? `${[...new Set(kept)].join(', ')} still walk on the spot: none of their drawings to stand in (SYS-1)` : null,
  ].filter((n): n is string => n !== null);
  return changed ? { params: { ...p, actors }, notes } : { params: p, notes };
}

// ── Walking on and off in a walking drawing (KI-859) ─────────────────────────────────────────────────────────────
//
// Someone who walks on or off by a side does so in the drawing they stand in. Story 1 rebuilt slid 31 people on or off
// in a standing drawing (13 on, 18 off), an officer standing guard or a man holding two boxes gliding across the floor
// like a piece on a board. Where the person has a drawing of theirs on the move holding what the standing one holds
// (nothing, where it holds nothing), they walk on and off in it: from setting off until they arrive (ARRIVE_MS), and
// from setting off to the shot's end, standing in their own drawing in between. A walk drawn going a way of its own
// (away, back, to one side, looking round, towards us) is drawn for its own beat and is not taken; nor is one holding
// anything the standing drawing does not, or nothing where it holds something: they would be seen to pick it up or
// drop it.

/** Words of a walking drawing's key naming a way of its own (away, back, to one side, looking round, towards us): drawn for a beat. */
const OWN_WAY = /^(?:away|back|backward|backwards|reverse|reversing|left|right|look|looking|glance|glancing|around|round|toward|towards|camera|viewer)$/;

/** The things a person is drawn holding in a pose: the things its key holds, or, where it names no holding, any of its words that is a thing held in another of their drawings (`papers` in `unfolding-papers`). */
function heldThings(sprite: string, heldWords: ReadonlySet<string>): { things: Set<string>; ways: Set<string>; holds: boolean } {
  const h = heldIn(sprite);
  const things = h.holds ? h.things : new Set([...h.things].filter((w) => heldWords.has(w)));
  return { things, ways: h.ways, holds: h.holds || things.size > 0 };
}

/**
 * The drawing on the move a person walks on or off in for a drawing they stand in (KI-859): one of their drawings on
 * the move (`drawings`, movingAs 'walk', no way of its own, `has` it) that names no thing the standing drawing does not
 * hold; holding something where it holds something (a thing of it, or held the same way where the walk names no
 * thing), nothing where it holds nothing. The one holding most alike first, then a walk or a run over a step or coming
 * in, then the one the story uses most. Null: none.
 */
export function walkFor(sprite: string, drawings: ReadonlyMap<string, number>, has: (path: string) => boolean): string | null {
  const heldWords = new Set([...drawings.keys()].flatMap((d) => (heldIn(d).holds ? [...heldIn(d).things] : [])));
  const want = heldThings(sprite, heldWords);
  const scored = [...drawings.keys()]
    .filter((d) => movingAs(d) === 'walk' && has(d) && !wordsOf(d).some((w) => OWN_WAY.test(w)))
    .map((d) => {
      const got = heldIn(d);
      const things = [...got.things].filter((w) => want.things.has(w)).length;
      const ways = [...got.ways].filter((w) => want.ways.has(w)).length;
      const names = [...got.things].every((w) => want.things.has(w));
      const fits = names && (want.holds ? got.holds && (things > 0 || (!got.things.size && ways > 0)) : !got.holds);
      return { d, fits, score: things * 2 + ways, walks: wordsOf(d).some((w) => MOVING_WORD.test(w)) ? 1 : 0, uses: drawings.get(d) ?? 0 };
    })
    .filter((c) => c.fits)
    .sort((x, y) => y.score - x.score || y.walks - x.walks || y.uses - x.uses || x.d.localeCompare(y.d));
  return scored[0]?.d ?? null;
}

/** The end of the note naming who still glides on or off (KI-859), after their ids. */
export const GLIDE_NOTE = ' still glide on or off: no walking drawing of theirs holding what they hold, or no room for more poses (KI-859)';

/**
 * People walk on and off in a walking drawing of theirs (KI-859): someone who walks on or off by a side standing in a
 * drawing not on the move (a standing one: not seated, crouching or kneeling) takes the drawing on the move walkFor
 * gives for it from setting off until they arrive (ARRIVE_MS), and from setting off to the shot's end; a stand of
 * STEP_MS or less between the two is walked through. Anyone whose poses would then be more than the render takes, or
 * with no such drawing, glides on or off as before; the notes say who walks and who still glides.
 */
export function walksInStride(
  p: RenderStageParams,
  sceneMs: number,
  o: { drawn: DrawnPoses; has: (path: string) => boolean; poseScale?: ((sprite: string) => number | undefined) | undefined },
): { params: RenderStageParams; notes: string[]; glides: string[] } {
  const walked: string[] = [];
  const glides: string[] = [];
  let changed = false;
  const side = (w: string | undefined) => w === 'left' || w === 'right';
  const actors = p.actors.map((a) => {
    const spans: [number, number][] = [];
    if (side(a.enter.from)) spans.push([a.enter.atMs, a.enter.atMs + ARRIVE_MS]);
    if (a.exit && side(a.exit.to)) spans.push([a.exit.atMs, sceneMs]);
    if (!spans.length) return a;
    // A stand of STEP_MS or less between arriving and setting off again is walked through.
    const ways = spans.reduce<[number, number][]>((m, s) => {
      const last = m[m.length - 1];
      if (last && s[0] - last[1] <= STEP_MS) last[1] = Math.max(last[1], s[1]);
      else m.push([s[0], s[1]]);
      return m;
    }, []);
    let poses = [...a.poses].sort((x, y) => x.atMs - y.atMs);
    let mine = false;
    for (const [s, e] of ways) {
      const showing = poseShowing({ poses }, s).sprite;
      const who = whoOf(showing);
      // A standing drawing (not on the move, frozen mid-step, seated, crouching or kneeling).
      if (!who || !standingPose(showing, o.poseScale)) continue;
      const walk = walkFor(showing, o.drawn.get(who) ?? new Map<string, number>(), o.has);
      if (!walk) {
        glides.push(a.id);
        continue;
      }
      const out: StagePose[] = [];
      poses.forEach((pose, i) => {
        const from = i === 0 ? 0 : pose.atMs;
        const to = poses[i + 1]?.atMs ?? Number.POSITIVE_INFINITY;
        if (pose.sprite !== showing || to <= s || from >= e) return void out.push(pose);
        if (from < s) out.push(pose);
        out.push({ atMs: from < s ? s : pose.atMs, sprite: walk });
        if (to > e && e < sceneMs) out.push({ ...pose, atMs: e });
      });
      // Every pose that started in the way keeps its start (a turn starts one, KI-740: its head is kept from there).
      poses = out;
      mine = true;
    }
    if (!mine) return a;
    if (poses.length > RENDER_LIMITS.stage.maxPoses) {
      glides.push(a.id);
      return a;
    }
    walked.push(a.id);
    changed = true;
    return { ...a, poses };
  });
  const notes = [
    walked.length ? `${walked.join(', ')} walk on or off in a walking drawing of theirs rather than glide in a standing one (KI-859)` : null,
    glides.length ? `${[...new Set(glides)].join(', ')}${GLIDE_NOTE}` : null,
  ].filter((n): n is string => n !== null);
  return { params: changed ? { ...p, actors } : p, notes, glides: [...new Set(glides)] };
}
