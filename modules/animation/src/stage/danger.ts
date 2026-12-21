import type { AnimationCheck, RenderStageParams, StageActor, StageProp } from '@docengine/core';
import { SIDE_WALK_MS } from '@docengine/render';
import { personOf } from './places.ts';
import { PROP_OPENING_MS } from './prop-cuts.ts';
import { FRAME_ASPECT, MAX_OVERLAP, halfWidth } from './rules.ts';
import { STAGED_ADULT } from './set-scale.ts';
import { needOfPath, spritePath } from './types.ts';
import { movingAs } from './walking.ts';

/**
 * No one stands calmly beside a danger (THREAT-1, KI-835, SW-096).
 *
 * The owner rejected story 1's first scene because a robber crouched over two calm hangar workers; story 1 in full as
 * the system staged it after that (SYS-7) still stood the two helicopter crews idle, arms folded, a few steps from the
 * fake bombs in the hangar. Three of four independent reviewers flagged it, two as a blocker in nine shots; the third
 * heard "the crews judged it too dangerous to fetch the aircraft" while they stood by its tail. Nothing in the
 * staging knew that a thing on the floor was something people keep back from, so nothing kept them back.
 *
 * A danger is a thing the people of the story fear or keep back from: a bomb, one they took for a bomb, an explosive, a
 * gas leak, something on fire. The choreographer marks it where it stages it (PropOutput.danger: true; false where the
 * people in that shot do not know of it, so it sits unnoticed), and a thing its name or description calls a bomb or an
 * explosive (DANGER_WORDS) is one wherever it is not marked false. A mark in one scene makes the thing a danger in
 * every scene of the render that stages it and does not mark it false.
 *
 * In a scene with a danger on stage, everyone not handling one (the one who brings one on, carries or sets one down,
 * and anyone HANDLER_WORDS names: a bomb technician, a firefighter) stands at least clearOf(it) from it, on their side
 * (the other where theirs has no room), side by side with room between them; where neither side has room, a danger no
 * one handles is moved aside instead (all the scene's dangers by the same amount, kept in the frame). From when it is
 * on stage they hold a wary pose they have (peering, pointing, stepping back) instead of a calm one (standing idle,
 * arms folded, waiting, shrugging), and face it. What could not be done is noted on the scene's row, and the render's
 * 'danger' check (information only) counts who was kept back or made wary and who is left near or calm beside one as
 * built.
 *
 * As built (DANGER-2, KI-850): the scene builder carries a thing set down in a place on into the place's next shots
 * (KI-766, KI-797), so story 1's fake bombs lay on the hangar floor through shots the plan staged without them, and no
 * rule there knew them for a danger: the crews stood in their base drawings, arms folded, and the 'danger' check
 * counted nothing. A copy of a render's danger carried into a scene is one there too (dangerAsBuilt), unless the plan
 * staged that thing in the scene itself and did not call it one (marked false: after the bomb squad, the cracked boxes
 * are harmless). And a pose is what its drawing shows: the picture model drew the crews "peering" and with "eyebrows
 * up" as their base drawing again, arms folded, so a pose drawn within LIKE_BASE of its person's base drawing
 * (pose-scale.ts outlinesApart) reads as the way they stand, calm, whatever its name; the build makes each watcher's
 * calm pose the most telling wary one they have drawn that is not (waryAsBuilt), and the check counts one left so.
 *
 * People leave a danger's place (DANGER-4, KI-863): kept two and a half of their heights back, wary and facing the fake
 * bombs, story 1's hangar crews still stood in the hangar with them through 13 shots, and the independent reviewers
 * still saw them idle beside a bomb ("the crews judged it too dangerous" while they stand there): viewers want them out.
 * In a scene with a danger lying in its place from the opening, the scene builder leaves out each person not handling
 * it whom the shot does not need (clearedOut): the plan says whom it needs (PlannedScene.named), those the shot's
 * narration names by their name's words (nameWords: the crews, Johansson) and those who speak in it. Those it needs stay,
 * kept back and wary. The builder's walks at a cut take the others off and bring back those a later shot needs; the
 * check counts who was left out.
 */

/**
 * How far a drawing must depart from its person's base drawing (pose-scale.ts outlinesApart) to show anything but the
 * way they stand (DANGER-2): story 1's hangar crew "peering" and "eyebrows up" with arms folded as in their base drawing
 * were 0.006 to 0.05 from it, a step back with arms still folded 0.12; pointing, peeking, flinching and stepping back
 * with arms flung out 0.23 to 0.36.
 */
export const LIKE_BASE = 0.15;

/**
 * How much wider than the widest drawing someone shows in a scene a wary drawing of theirs may be (DANGER-2): story 1's
 * hangar crew have wary drawings 5-13% wider than their own (flinching, staring down), and 29-57% wider (a pointing arm,
 * arms flung out), which moved them.
 */
export const WARY_ROOM = 1.15;

/**
 * How far (of the frame's width, a person's middle to the thing's, at the staging's size) someone not handling a danger
 * stands from it as the scene builder draws it, at the set's own size (dangerScale): about two and a half of their own
 * heights (KI-860). At 0.3, about one of their heights, story 1's hangar crews stood a few steps from the fake bombs, and
 * three of four reviewers saw them calm beside them.
 */
export const DANGER_CLEAR = 0.75;

/**
 * How far the plan stands them (keptFromDanger), at the staging's size, a few steps (KI-860): a frame of people drawn
 * that large holds no more (at DANGER_CLEAR, a fake bomb anywhere in it left no room either side), and the scene builder
 * lays the staging on its set at the set's own size, where it stands them DANGER_CLEAR back (keptBackAsBuilt).
 */
export const STAGING_CLEAR = 0.3;

/** How near (of the frame's width) the nearest person to a danger's key stands to be the one moving it. */
export const HANDLER_REACH = 0.15;

/** How far apart (a share of a person's width) two people kept back stand: their boxes overlap by no more than the rule. */
const SIDE_BY_SIDE = 1 - MAX_OVERLAP;

/** Where a danger may be moved to (its middle, a share of the frame's width). */
export const DANGER_SAFE_X = [0.08, 0.92] as const;

/**
 * A danger by its name or description: a bomb (real, suspected, or a fake taken for one), an explosive, a grenade, a
 * mine, a gas leak, something on fire. Never what is named for one (a bomb disposal robot, a bomb shelter, an
 * explosives detector, a fire engine, a fireplace, a campfire): those are not dangers, and fire is a danger only
 * where something is said to be on fire or ablaze.
 */
export const DANGER_WORDS =
  /\b(?:bombs?(?![- ](?:disposal|squad|technicians?|techs?|experts?|suits?|robots?|shelters?|proof|sniffing|sniffer|detectors?|units?|teams?|bays?|doors?|bayed|threats?|scare|hoax(?:es)?|warnings?|calls?|alerts?))|explosives?(?![- ](?:detectors?|experts?|technicians?|officers?|sniffing|sniffer|dogs?|units?|teams?))|explosive (?:devices?|charges?)|grenades?|dynamite|detonators?|land ?mines?|IEDs?|molotov|unexploded|gas leaks?|leaking gas|toxic (?:gas|fumes|spill)|radioactive (?:waste|material|source)s?|on fire|ablaze|in flames|burning (?:cars?|houses?|buildings?|wrecks?|vehicles?|trucks?|barrels?|oil))\b/i;

/** Who handles a danger by their name or description: a bomb technician, a bomb squad, a firefighter. */
export const HANDLER_WORDS = /\b(?:bomb[- ](?:technicians?|techs?|squads?|disposal|experts?|teams?|units?)|bomb-disposal|EOD|sappers?|deminers?|fire ?fighters?|fire ?(?:men|man)|fire brigade|hazmat|explosives? (?:experts?|technicians?|officers?))\b/i;

/** A calm pose by its words: standing idle, arms folded, waiting, shrugging, chatting, smiling. */
export const CALM_POSE = /(?:^|-)(?:base|neutral|idle|arms-folded|arms-crossed|folded|crossed|waiting|wait|relaxed|relax|smiling|smile|chatting|chat|laughing|laugh|leaning|lean|shrug|shrugging|yawn|yawning|hands-in-pockets|pockets|thumbs-up|waving|wave|nodding|nod|bored|chill|casual|sipping|sip)(?:-|$)/;

/** A wary pose by its words, the most telling first: peering, peeking, pointing, stepping back, flinching. */
export const WARY_POSES: readonly RegExp[] = [
  /(?:^|-)peer(?:ing|s)?(?:-|$)/,
  /(?:^|-)peek(?:ing|s)?(?:-|$)/,
  /(?:^|-)point(?:ing|s)?(?:-|$)/,
  /(?:^|-)step(?:s|ping)?-back(?:-|$)|(?:^|-)back(?:ing)?-away(?:-|$)|(?:^|-)walking-backward(?:-|$)/,
  /(?:^|-)(?:flinch(?:ing|es)?|recoil(?:ing|s)?|cower(?:ing|s)?|startled|alarmed|afraid|scared|fear(?:ful)?|shock(?:ed)?|worried|nervous|tense|gasp(?:ing)?|hands-up)(?:-|$)/,
  /(?:^|-)(?:frozen|freeze|eyebrows-up|surprised|staring|stare|warn(?:ing)?|stop)(?:-|$)/,
];

/** The rank of a pose among the wary ones (0 is the most telling), or null for one that is not. */
export const waryRank = (pose: string): number | null => {
  const i = WARY_POSES.findIndex((r) => r.test(pose));
  return i < 0 ? null : i;
};

/** The pose of a sprite ("neutral" for a base drawing), or null for a sprite that is not a person's. */
export const poseOfSprite = (sprite: string): string | null => {
  const need = needOfPath(sprite);
  if (!need) return null;
  return need.kind === 'character' ? 'neutral' : need.kind === 'pose' ? need.key.split('/')[1]! : null;
};

/** A calm pose: one CALM_POSE names (the base drawing is one), never one that is wary. */
export const calmPose = (pose: string): boolean => waryRank(pose) === null && CALM_POSE.test(pose);

/**
 * How far someone not handling a danger stands from its middle: DANGER_CLEAR (the plan's: STAGING_CLEAR), more for a big
 * thing (a car on fire), at the staging's size; `scale` times that where the scene is drawn smaller (dangerScale).
 */
export const clearOf = (prop: Pick<StageProp, 'height'>, scale = 1, clear = DANGER_CLEAR): number => clear * scale + Math.max(0, prop.height - 0.15 * scale) / FRAME_ASPECT;

/**
 * How large a scene's people are drawn against the staging's (its standing adult, STAGED_ADULT), never more than 1: the
 * scene builder lays a staging on its set at the set's own scale (KI-694), so story 1's hangar crews, staged 0.55 of
 * the frame tall, are drawn 0.13 of the set's picture tall, the camera closer; a clearance of the staging's frame is
 * that much less of the set's. The middle of the people's heights; nobody: 1.
 */
export function dangerScale(actors: readonly Pick<StageActor, 'height'>[]): number {
  if (!actors.length) return 1;
  const hs = actors.map((a) => a.height).sort((m, n) => m - n);
  const mid = hs.length % 2 ? hs[(hs.length - 1) / 2]! : (hs[hs.length / 2 - 1]! + hs[hs.length / 2]!) / 2;
  return Math.min(1, mid / STAGED_ADULT);
}

/** A danger staged in a scene: the prop, its key, where it comes to rest, and from when it is on stage. */
interface Staged {
  prop: StageProp;
  key: string;
  x: number;
  fromMs: number;
  clear: number;
}

const stagedDangers = (props: readonly StageProp[], danger: (p: StageProp, key: string) => boolean, scale = 1, clear = DANGER_CLEAR): Staged[] =>
  props.flatMap((p) => {
    const key = needOfPath(p.sprite)?.key;
    const last = p.keys.at(-1)!;
    // Off the frame at its rest (thrown out, carried away): it is not standing there.
    if (!key || !danger(p, key) || last.x < 0 || last.x > 1) return [];
    return [{ prop: p, key, x: last.x, fromMs: p.keys[0]!.atMs, clear: clearOf(p, scale, clear) }];
  });

const onStageAt = (a: StageActor, t: number, sceneMs: number): boolean => a.enter.atMs <= t && (a.exit?.atMs ?? sceneMs) > t;
const onStageWith = (a: StageActor, fromMs: number, sceneMs: number): boolean => a.enter.atMs < sceneMs && (a.exit?.atMs ?? sceneMs) > fromMs;
const moves = (p: StageProp): boolean => p.keys.some((k, i) => i > 0 && (Math.abs(k.x - p.keys[i - 1]!.x) > 0.01 || Math.abs(k.y - p.keys[i - 1]!.y) > 0.01));

/**
 * The actors who handle a danger: anyone HANDLER_WORDS names (by the character they play), and the one nearest each of
 * its keys within HANDLER_REACH where it is moved (carried, set down, thrown), or where it is brought on after the
 * scene opens (at its first key, a beat after the first thing on stage: what is there as the scene opens was there
 * before it).
 */
function handlersOf(actors: readonly StageActor[], d: Staged, sceneMs: number, opening: number, handler: (character: string) => boolean): Set<string> {
  const out = new Set(
    actors.filter((a) => {
      const who = personOf(a);
      return !!who && handler(who);
    }).map((a) => a.id),
  );
  const keys = d.prop.keys;
  const at = moves(d.prop) ? keys : keys[0]!.atMs >= opening + PROP_OPENING_MS ? [keys[0]!] : [];
  for (const k of at) {
    const near = actors.filter((a) => onStageAt(a, k.atMs, sceneMs) && Math.abs(a.x - k.x) <= HANDLER_REACH).sort((m, n) => Math.abs(m.x - k.x) - Math.abs(n.x - k.x))[0];
    if (near) out.add(near.id);
  }
  return out;
}

export interface KeptBack {
  params: Pick<RenderStageParams, 'actors' | 'props'>;
  /** The scene's dangers on stage (their prop keys). */
  dangers: string[];
  /** Actor ids of those not handling one (each faces the nearest as built). */
  watchers: string[];
  /** Actor ids moved away from a danger. */
  moved: string[];
  /** Actor ids given a wary pose for a calm one. */
  wary: string[];
  /** Prop ids of dangers moved aside, where the people had no room. */
  shifted: string[];
  /** Actor ids left near a danger (no room) or calm beside it (no wary drawing). */
  left: string[];
  /** The wary poses given that are requested in this render rather than drawn already (character/pose). */
  asked: string[];
  notes: string[];
}

export interface DangerOpts {
  sceneMs: number;
  /** Whether a prop (by its key, as staged) is a danger in this scene. */
  danger: (prop: StageProp, key: string) => boolean;
  /** Whether a character (by its key) handles a danger (HANDLER_WORDS on its name or description). */
  handler: (character: string) => boolean;
  /** The poses a character has or may be drawn in in this render (by pose key, without "neutral"). */
  poses: (character: string) => readonly string[];
  /** Whether a pose of a character is drawn already (else it is one requested in this render). */
  drawn: (character: string, pose: string) => boolean;
  /** Where people may stand across the frame. */
  safe: readonly [number, number];
}

/** The words a scene's row carries for someone left near or calm beside a danger. */
export const DANGER_LEFT_NOTE = 'is left near or calm beside';

/**
 * Spots for people on one side of the dangers, in their order from the nearest to the farthest: each at least `edge`
 * away (where the dangers' clearance ends), side by side with the one before, and where they stand when that is
 * already so; those who would run past the frame's safe edge are packed back toward the dangers (never nearer than
 * `edge`). Null where they do not fit. Someone already standing past the safe edge may stay there.
 */
function sideSpots(people: readonly StageActor[], edge: number, dir: 1 | -1, safe: readonly [number, number]): Map<string, number> | null {
  const order = [...people].sort((m, n) => dir * (m.x - n.x));
  // Distances out from the dangers' middle, along this side: u = dir × x.
  const own = order.map((a) => dir * a.x);
  const gap = order.map((a, i) => (i ? (halfWidth(order[i - 1]!) + halfWidth(a)) * SIDE_BY_SIDE : 0));
  const far = dir > 0 ? safe[1] : -safe[0];
  const u: number[] = [];
  for (let i = 0; i < order.length; i++) u.push(Math.max(own[i]!, i ? u[i - 1]! + gap[i]! : dir * edge));
  for (let i = order.length - 1; i >= 0; i--) {
    const cap = i === order.length - 1 ? Math.max(far, own[i]!) : u[i + 1]! - gap[i + 1]!;
    u[i] = Math.min(u[i]!, cap);
  }
  if (order.some((_, i) => u[i]! < (i ? u[i - 1]! + gap[i]! : dir * edge) - 1e-9 || (u[i]! > far + 1e-9 && u[i] !== own[i]))) return null;
  return new Map(order.map((a, i) => [a.id, Math.round(dir * u[i]! * 1000) / 1000]));
}

/** Where the dangers keep people from: each one's clearance on both sides, those that touch merged into one block. */
function blocksOf(dangers: readonly Staged[]): { lo: number; hi: number; mid: number }[] {
  const spans = dangers.map((d) => ({ lo: d.x - d.clear, hi: d.x + d.clear, xs: [d.x] })).sort((m, n) => m.lo - n.lo);
  const out: { lo: number; hi: number; xs: number[] }[] = [];
  for (const s of spans) {
    const last = out.at(-1);
    if (last && s.lo < last.hi) {
      last.hi = Math.max(last.hi, s.hi);
      last.xs.push(...s.xs);
    } else out.push({ ...s, xs: [...s.xs] });
  }
  return out.map((b) => ({ lo: b.lo, hi: b.hi, mid: (Math.min(...b.xs) + Math.max(...b.xs)) / 2 }));
}

/**
 * Stands the watchers clear of the dangers: each with the block of clearance nearest them, those on each side of it (by
 * where they stand against its dangers' middle) at that side's edge, side by side, and those that do not fit on theirs
 * on the other, never past the next block or the frame's safe edge. Returns the spots and who could not be placed.
 */
function standClear(watchers: readonly StageActor[], dangers: readonly Staged[], safe: readonly [number, number]): { spots: Map<string, number>; unplaced: string[] } {
  const blocks = blocksOf(dangers);
  const spots = new Map<string, number>();
  const unplaced: string[] = [];
  const nearest = (a: StageActor) => blocks.reduce((m, b, j) => (Math.max(0, b.lo - a.x, a.x - b.hi) < Math.max(0, blocks[m]!.lo - a.x, a.x - blocks[m]!.hi) ? j : m), 0);
  blocks.forEach((b, j) => {
    const mine = watchers.filter((a) => nearest(a) === j);
    if (!mine.length) return;
    const leftSafe = [Math.max(safe[0], blocks[j - 1]?.hi ?? -Infinity), safe[1]] as const;
    const rightSafe = [safe[0], Math.min(safe[1], blocks[j + 1]?.lo ?? Infinity)] as const;
    const left = mine.filter((a) => a.x < b.mid);
    const right = mine.filter((a) => a.x >= b.mid);
    // As many as fit stay on their side, the nearest the dangers first; as many of the rest as fit go to the other
    // side, the nearest the dangers first, beside those there (so a side without room sends its farthest over); the
    // rest are left where they are (with the narrator's corner on screen, story 1's hangar had room for one crew
    // beyond the boxes and none before them).
    const sides = { [-1]: { edge: b.lo, bounds: leftSafe, people: [] as StageActor[] }, [1]: { edge: b.hi, bounds: rightSafe, people: [] as StageActor[] } };
    const rest: StageActor[] = [];
    for (const [side, dir] of [
      [left, -1],
      [right, 1],
    ] as const) {
      const order = [...side].sort((m, n) => dir * (m.x - n.x));
      // The nearest first; else the farthest (someone already out past the frame's safe edge may stay there while the
      // one nearer has no room).
      let stay: StageActor[] = [];
      for (let k = order.length; k > 0 && !stay.length; k--) {
        for (const group of [order.slice(0, k), order.slice(order.length - k)]) {
          const fit = sideSpots(group, sides[dir].edge, dir, sides[dir].bounds);
          if (!fit) continue;
          for (const [id, x] of fit) spots.set(id, x);
          stay = group;
          break;
        }
      }
      sides[dir].people.push(...stay);
      rest.push(...order.filter((a) => !stay.includes(a)));
    }
    // Each side's rest, the nearest first (those of one side only ever go to the other).
    for (const a of rest) {
      const other = sides[a.x < b.mid ? 1 : -1];
      const fit = sideSpots([...other.people, a], other.edge, a.x < b.mid ? 1 : -1, other.bounds);
      if (!fit) {
        unplaced.push(a.id);
        continue;
      }
      other.people.push(a);
      for (const [id, x] of fit) spots.set(id, x);
    }
  });
  return { spots, unplaced };
}

/**
 * Keeps everyone not handling a danger back from it and wary while it is on stage (see above). The actors and any
 * danger moved aside are new objects; everything else is as it was.
 */
export function keptFromDanger(p: Pick<RenderStageParams, 'actors' | 'props'>, o: DangerOpts): KeptBack {
  let dangers = stagedDangers(p.props, o.danger, 1, STAGING_CLEAR);
  const out: KeptBack = { params: p, dangers: [...new Set(dangers.map((d) => d.key))], watchers: [], moved: [], wary: [], shifted: [], left: [], asked: [], notes: [] };
  if (!dangers.length) return out;
  // The scene opens with the first thing on stage (the first word heard over it).
  const opening = Math.min(...p.actors.map((a) => a.enter.atMs), ...p.props.map((x) => x.keys[0]!.atMs));
  // Whoever handles one of the scene's dangers handles them all (the one who sets down a pair of bombs is not kept
  // back from the second).
  const handlers = new Set(dangers.flatMap((d) => [...handlersOf(p.actors, d, o.sceneMs, opening, o.handler)]));
  const watching = (a: StageActor, ds: readonly Staged[]) => (handlers.has(a.id) ? [] : ds.filter((d) => onStageWith(a, d.fromMs, o.sceneMs)));
  const watchers = p.actors.filter((a) => watching(a, dangers).length > 0);
  out.watchers = watchers.map((a) => a.id);
  if (!watchers.length) return out;
  const tooNear = (x: number, ds: readonly Staged[]) => ds.some((d) => Math.abs(x - d.x) < d.clear - 1e-9);
  let { spots, unplaced } = standClear(watchers, dangers, o.safe);
  let props = p.props;
  // No room for everyone: dangers no one handles and that stay put are moved aside (all by the same amount, the least
  // that gives everyone room, kept in the frame), away from the side the people stand on.
  if (unplaced.length && blocksOf(dangers).length === 1 && handlers.size === 0 && dangers.every((d) => !moves(d.prop))) {
    const mid = (Math.min(...dangers.map((d) => d.x)) + Math.max(...dangers.map((d) => d.x))) / 2;
    const rightward = watchers.filter((a) => a.x >= mid).length;
    const dir = rightward >= watchers.length - rightward ? -1 : 1;
    const room = dir < 0 ? Math.min(...dangers.map((d) => d.x)) - DANGER_SAFE_X[0] : DANGER_SAFE_X[1] - Math.max(...dangers.map((d) => d.x));
    for (let step = 0.01; step <= room + 1e-9; step += 0.01) {
      const by = Math.round(dir * step * 1000) / 1000;
      const moved = dangers.map((d) => ({ ...d, x: Math.round((d.x + by) * 1000) / 1000 }));
      const tried = standClear(watchers, moved, o.safe);
      if (tried.unplaced.length) continue;
      dangers = moved;
      ({ spots, unplaced } = tried);
      const ids = new Set(moved.map((d) => d.prop.id));
      props = p.props.map((x) => (ids.has(x.id) ? { ...x, keys: x.keys.map((k) => ({ ...k, x: Math.round((k.x + by) * 1000) / 1000 })) } : x));
      out.shifted = [...ids];
      out.notes.push(`${out.dangers.join(', ')} moved aside ${Math.abs(by)} of the frame (a danger, and no room for the people not handling it to stand back from it otherwise)`);
      break;
    }
  }
  const actors = p.actors.map((a) => {
    const near = watching(a, dangers);
    if (!near.length) return a;
    const who = personOf(a) ?? a.id;
    const names = [...new Set(near.map((d) => d.key))].join(', ');
    const x = spots.get(a.id) ?? a.x;
    const left = tooNear(x, near);
    if (x !== a.x) {
      out.moved.push(a.id);
      out.notes.push(`actor "${a.id}" (${who}) kept back from ${names} (a danger they do not handle): x ${a.x} → ${x}`);
    }
    // Wary while it is there: each calm pose from when the first danger is on stage becomes the most telling wary pose
    // the person has (one they take in this scene first), the same one throughout.
    const from = Math.min(...near.map((d) => d.fromMs));
    const character = personOf(a);
    const own = a.poses.map((q) => poseOfSprite(q.sprite)).filter((q): q is string => !!q && waryRank(q) !== null);
    const all = character ? o.poses(character).filter((q) => waryRank(q) !== null) : [];
    // A step on the spot (stepping back, frozen mid-step) is drawn mid-stride and held only as a beat (KI-860): a pose
    // they stand in first.
    const step = (q: string) => Number(movingAs(spritePath.pose(character!, q)) !== null);
    const best = (xs: readonly string[]) => [...xs].sort((m, n) => step(m) - step(n) || waryRank(m)! - waryRank(n)! || Number(!o.drawn(character!, m)) - Number(!o.drawn(character!, n)))[0];
    const pick = character ? (best(own) ?? best(all)) : undefined;
    let calm = false;
    const poses = a.poses.map((q, i) => {
      const end = a.poses[i + 1]?.atMs ?? o.sceneMs;
      const pose = poseOfSprite(q.sprite);
      if (end <= from || !pose || !calmPose(pose)) return q;
      if (!pick || !character) {
        calm = true;
        return q;
      }
      return { ...q, sprite: spritePath.pose(character, pick) };
    });
    const changed = poses.some((q, i) => q !== a.poses[i]);
    if (changed) {
      out.wary.push(a.id);
      if (character && pick && !o.drawn(character, pick)) out.asked.push(`${character}/${pick}`);
      out.notes.push(`actor "${a.id}" (${who}) wary while ${names} is on stage: calm pose(s) → "${pick}"`);
    }
    if (left || calm) {
      out.left.push(a.id);
      out.notes.push(`actor "${a.id}" (${who}) ${DANGER_LEFT_NOTE} ${names}: ${[left ? 'no room to stand back' : '', calm ? 'no wary drawing' : ''].filter(Boolean).join(', ')}`);
    }
    // Facing it: the nearest danger, where it rests.
    const toward = near.reduce((m, d) => (Math.abs(d.x - x) < Math.abs(m.x - x) ? d : m)).x;
    const flip = Math.abs(toward - x) > 0.02 ? x > toward : !!a.flip;
    if (x === a.x && !changed && flip === !!a.flip) return a;
    const { flip: _was, ...rest } = a;
    return { ...rest, x, poses, ...(flip ? { flip: true } : {}) };
  });
  out.asked = [...new Set(out.asked)];
  return { ...out, params: { ...p, actors, props } };
}

/** A scene's dangers and who watches them, as the plan staged it (PlannedScene.danger). */
export interface SceneDanger {
  /** The dangers' prop keys. */
  keys: string[];
  /** The actor ids of those not handling one. */
  watchers: string[];
  /** How many of them the plan moved back, how many it made wary, and how many dangers it moved aside. */
  moved: number;
  wary: number;
  shifted: number;
  /** DANGER-4 (KI-863): how many of the scene's people the build left out of the danger's place; absent: none. */
  cleared?: number;
}

/**
 * Whether someone's walk on from a side, or off by one, goes past a danger lying in their scene (DANGER-4, KI-863): one
 * of its watchers walking between the frame's edge and where they stand, the danger resting between, on stage by the
 * time they are there. Those not handling a danger keep away from it (DANGER-2..4), so a way on or off that takes one
 * past it is no way for them (comingOn's `fits`: story 1's bomb room, a crew member coming on by the far side walked past
 * the bombs to stand beyond them).
 */
export function walksPastDanger(p: Pick<RenderStageParams, 'props'>, d: SceneDanger | undefined, a: StageActor): boolean {
  if (!d?.keys.length || !d.watchers.includes(a.id)) return false;
  const ways = [
    ...(a.enter.from === 'left' || a.enter.from === 'right' ? [{ side: a.enter.from, until: a.enter.atMs + SIDE_WALK_MS }] : []),
    ...(a.exit && (a.exit.to === 'left' || a.exit.to === 'right') ? [{ side: a.exit.to, until: a.exit.atMs + SIDE_WALK_MS }] : []),
  ];
  if (!ways.length) return false;
  const dangers = stagedDangers(
    p.props.filter((q) => q.attachTo === undefined),
    (_q, k) => d.keys.includes(k),
  );
  return ways.some((w) => dangers.some((x) => x.fromMs < w.until && (w.side === 'left' ? x.x < a.x : x.x > a.x)));
}

/** The x each watcher faces in a scene as built: the nearest danger's middle where it rests (absent: none on stage). */
export function facingDanger(p: Pick<RenderStageParams, 'actors' | 'props'>, d: SceneDanger | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!d?.keys.length) return out;
  const at = p.props.flatMap((x) => {
    const key = needOfPath(x.sprite)?.key;
    const last = x.keys.at(-1)!;
    return key && d.keys.includes(key) && last.x >= 0 && last.x <= 1 && x.attachTo === undefined ? [last.x] : [];
  });
  if (!at.length) return out;
  for (const a of p.actors) {
    if (!d.watchers.includes(a.id)) continue;
    const x = at.reduce((m, n) => (Math.abs(n - a.x) < Math.abs(m - a.x) ? n : m));
    if (Math.abs(x - a.x) > 0.02) out.set(a.id, x);
  }
  return out;
}

/**
 * Where people kept back may stand as built (their middles): inside the frame by the widest of them, on the set's
 * stretch of floor, and clear of the narrator's corner (on whichever side it is) where he is on screen.
 */
export function dangerSafe(p: Pick<RenderStageParams, 'actors'>, floor?: { x0: number; x1: number } | null, corner?: { x0: number; x1: number } | null): readonly [number, number] {
  const half = Math.max(0, ...p.actors.map(halfWidth));
  let lo = Math.max(SAFE_EDGE + half, (floor?.x0 ?? 0) + half);
  let hi = Math.min(1 - SAFE_EDGE - half, (floor?.x1 ?? 1) - half);
  if (corner && corner.x0 + corner.x1 < 1) lo = Math.max(lo, corner.x1 + half);
  else if (corner) hi = Math.min(hi, corner.x0 - half);
  return [lo, hi];
}

/** How far in from the frame's edge (of its width) a kept-back person's drawing ends, as the spacing keeps it. */
const SAFE_EDGE = 0.04;

/**
 * The plan's keep-back again on a scene as the builder has it (THREAT-1, KI-835): the builder stands people where they
 * stood in the place before (CUT-2), and each danger lies where it was set down (KI-766), so the plan's spots alone
 * left story 1's crews where they stood by the hangar's helicopter from the first shot, a quarter of the frame from
 * the boxes the masked man set down at his feet. The watchers the plan found (`d.watchers`: never whoever handles a
 * danger) are stood clear of the dangers where they now rest, at the scene's size (dangerScale), within `safe`
 * (dangerSafe), as standClear stands them;
 * nothing else changes (the plan made them wary; a danger stays where the place left it). The spacing that follows keeps
 * them apart, the place's next shots keep them where they stand, and the story's next build stands them there from
 * their first shot of the place (KI-774), so no cut moves them.
 */
export function keptBackAsBuilt(p: RenderStageParams, d: SceneDanger | undefined, o: { sceneMs: number; safe: readonly [number, number] }): { params: RenderStageParams; notes: string[] } {
  const same = { params: p, notes: [] as string[] };
  if (!d?.keys.length || !d.watchers.length) return same;
  const dangers = stagedDangers(
    p.props.filter((q) => q.attachTo === undefined),
    (_q, k) => d.keys.includes(k),
    dangerScale(p.actors),
  );
  const near = (a: StageActor) => dangers.filter((x) => onStageWith(a, x.fromMs, o.sceneMs));
  const watchers = p.actors.filter((a) => d.watchers.includes(a.id) && near(a).length > 0);
  if (!watchers.some((a) => near(a).some((x) => Math.abs(a.x - x.x) < x.clear - 1e-9))) return same;
  const { spots } = standClear(watchers, dangers, o.safe);
  const notes: string[] = [];
  const actors = p.actors.map((a) => {
    const x = spots.get(a.id);
    if (x === undefined || Math.abs(x - a.x) < 1e-6) return a;
    notes.push(`actor "${a.id}" (${personOf(a) ?? a.id}) kept back from ${[...new Set(near(a).map((n) => n.key))].join(', ')} where it lies as built (a danger they do not handle): x ${Math.round(a.x * 1000) / 1000} → ${x}`);
    return { ...a, x };
  });
  return notes.length ? { params: { ...p, actors }, notes } : same;
}

/**
 * Each danger's clearance where it lies as built, for the spacing after the keep-back (KI-860): the spacing moves people
 * by their drawings' real widths, with room for the poses they take in the place's later shots, and knew nothing of the
 * dangers, so where story 1's two hangar crews had no room beside each other clear of the fake bombs, it moved one back
 * beside them (1.1 of their heights away). A stretch either side of each danger a watcher is on stage with, as far as its
 * clearance (clearOf, at the scene's size: dangerScale), named for it, for the spacing to keep people out of as it keeps
 * them out of a solid thing at their feet (KI-709; `y`: where it rests). It gives way where anyone not among its watchers
 * stands (`except`: whoever handles it), as far as their drawings reach there (spacing.ts), and only there. `share`: that
 * share of the clearance (the spacing's fallback where there is no room for them all clear of it).
 */
export function dangerZones(p: Pick<RenderStageParams, 'actors' | 'props'>, d: SceneDanger | undefined, sceneMs: number, share = 1): { x0: number; x1: number; y: number; label: string; except: ReadonlySet<string> }[] {
  if (!d?.keys.length || !d.watchers.length) return [];
  const dangers = stagedDangers(
    p.props.filter((q) => q.attachTo === undefined),
    (_q, k) => d.keys.includes(k),
    dangerScale(p.actors),
  );
  const except = new Set(p.actors.filter((a) => !d.watchers.includes(a.id)).map((a) => a.id));
  return dangers
    .filter((x) => p.actors.some((a) => d.watchers.includes(a.id) && onStageWith(a, x.fromMs, sceneMs)))
    .map((x) => ({ x0: x.x - x.clear * share, x1: x.x + x.clear * share, y: x.prop.keys.at(-1)!.y, label: `the room kept clear around ${x.key}, a danger`, except }));
}

/**
 * The characters (by key) who handle a danger in the plan's scenes (DANGER-2): on stage with one there and not among
 * its watchers (the one who set it down, a bomb technician), or named a handler (HANDLER_WORDS on their key's words).
 */
export function handlersPlanned(planned: readonly { template: string; params: unknown; startMs: number; endMs: number; danger?: SceneDanger }[]): Set<string> {
  const out = new Set<string>();
  for (const s of planned) {
    const d = s.danger;
    if (s.template !== 'stage' || !d?.keys.length) continue;
    const p = s.params as RenderStageParams;
    const staged = stagedDangers(p.props, (_q, k) => d.keys.includes(k));
    for (const a of p.actors) {
      const who = personOf(a);
      if (who && !d.watchers.includes(a.id) && staged.some((x) => onStageWith(a, x.fromMs, s.endMs - s.startMs))) out.add(who);
    }
  }
  return out;
}

/** Whether a character (by key) is named a handler of dangers by their key's words (a bomb technician, a firefighter). */
export const handlerByName = (who: string): boolean => HANDLER_WORDS.test(who.replace(/-\d+$/, '').replace(/-/g, ' '));

/**
 * A scene's dangers as built (DANGER-2, KI-850): the plan's, and each copy of one of the render's dangers (`keys`) the
 * builder carried into it from an earlier shot of the place (a prop not among the plan's own for the scene, `own`),
 * resting in the frame, unless the plan staged that thing here itself and did not call it a danger; its watchers,
 * everyone on stage with it but those who handle dangers (`handles`, by character). The plan's counts are kept.
 */
export function dangerAsBuilt(
  p: Pick<RenderStageParams, 'actors' | 'props'>,
  planned: SceneDanger | undefined,
  o: { keys: ReadonlySet<string>; own: ReadonlySet<string>; ownKeys: ReadonlySet<string>; sceneMs: number; handles: (who: string) => boolean },
): SceneDanger | undefined {
  const carried = stagedDangers(
    p.props.filter((q) => q.attachTo === undefined && !o.own.has(q.id)),
    (_q, k) => o.keys.has(k) && (!o.ownKeys.has(k) || !!planned?.keys.includes(k)),
  );
  if (!carried.length) return planned;
  const watchers = p.actors.filter((a) => {
    const who = personOf(a);
    return !(who && o.handles(who)) && carried.some((x) => onStageWith(a, x.fromMs, o.sceneMs));
  });
  const keys = [...new Set([...(planned?.keys ?? []), ...carried.map((x) => x.key)])];
  const ids = [...new Set([...(planned?.watchers ?? []), ...watchers.map((a) => a.id)])];
  if (planned && keys.length === planned.keys.length && ids.length === planned.watchers.length) return planned;
  return { keys, watchers: ids, moved: planned?.moved ?? 0, wary: planned?.wary ?? 0, shifted: planned?.shifted ?? 0 };
}

/** Where a person's or group's name stops saying who they are ("crews at Myttinge", "a man in a balaclava"). */
const NAME_STOPS = /\s(?:at|of|in|on|from|for|with|by|near|inside|outside|under|behind|beside|who|whom|that|which|carrying|holding|wearing|during|after|before)\s/i;

/** Plurals no ending gives back their singular. */
const IRREGULAR: Readonly<Record<string, string>> = { men: 'man', women: 'woman', people: 'person', children: 'child', staff: 'staff', police: 'police' };

/** A word's singular form, near enough to match a name ("crews" to "crew", "technicians" to "technician"). */
function singularWord(word: string): string {
  const w = word.toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w]!;
  if (w.length <= 3 || /(?:ss|us|is)$/.test(w)) return w;
  if (/(?:ss|ch|sh|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

const wordsIn = (text: string): string[] => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * The words a person or group is called by in their name (DANGER-4): the last word before where the name stops saying
 * who they are, singular ("the police helicopter crews at Myttinge" → crew, "Rikspolisstyrelsen's reviewers" →
 * reviewer), and any word written with a capital there (a person's or a body's own name: Johansson, Rikspolisstyrelsen).
 */
export function nameWords(name: string): Set<string> {
  const stop = NAME_STOPS.exec(` ${name} `);
  const who = wordsIn(stop && stop.index > 0 ? ` ${name} `.slice(0, stop.index) : name).map((w) => w.replace(/['’]s$/i, ''));
  const out = new Set(who.filter((w, i) => i > 0 && /^\p{Lu}/u.test(w)).map(singularWord));
  if (who.length && /^\p{Lu}/u.test(who[0]!) && !/^(?:the|a|an)$/i.test(who[0]!)) out.add(singularWord(who[0]!));
  const head = who.at(-1);
  if (head) out.add(singularWord(head));
  return out;
}

/** Whether words heard over a shot name a person or group by their name's words (nameWords). */
export function namedIn(heard: readonly string[], name: string): boolean {
  const words = nameWords(name);
  return heard.some((w) => wordsIn(w).some((x) => words.has(singularWord(x))));
}

/** The words a scene's row carries for someone left out of a danger's place. */
export const CLEARED_NOTE = 'left out: they keep away from';

/** The words a scene's row carries for watchers kept in a danger's place because without them it would be empty (KI-887). */
export const STAYED_NOTE = 'stay, kept back and wary: left out, the shot would be without the story\'s people for most of it';

/**
 * People leave a danger's place (DANGER-4, KI-863; see above). In a scene with a danger lying in it from its opening,
 * each of its watchers whom the shot does not need (`kept`, by character: the shot's narration names them, or they
 * speak in it) is left out of the scene, with any thought bubble of theirs and what it holds; the rest stay, kept back
 * and wary as before. A danger brought on later in the scene leaves its watchers there (they see it come); the place's
 * next shots leave them out. The scene builder's walks at a cut take them off and bring back those a later shot needs.
 * `kept` absent: the plan did not say whom the shot needs, and no one is left out.
 *
 * Never the last of the story's people (KI-887). With `enough` (the channel's people rule: whether a scene shows the
 * story's people for most of it), watchers whose leaving would break it all stay, kept back and wary, noted. Story 1's
 * ninth render left the hangar crews out of every hangar shot whose words do not name them: eleven shots with nobody
 * in them, sent back to the choreographer twice, staged with the crews again, and emptied again each time.
 */
export function clearedOut(
  p: RenderStageParams,
  d: SceneDanger | undefined,
  o: { sceneMs: number; kept?: (who: string) => boolean; enough?: (p: RenderStageParams) => boolean },
): { params: RenderStageParams; danger: SceneDanger | undefined; out: string[]; notes: string[] } {
  const same = { params: p, danger: d, out: [] as string[], notes: [] as string[] };
  if (!o.kept || !d?.keys.length || !d.watchers.length) return same;
  const dangers = stagedDangers(
    p.props.filter((q) => q.attachTo === undefined),
    (_q, k) => d.keys.includes(k),
  );
  // The scene opens with the first thing on stage; what lies there by then was there before it.
  const opening = Math.min(...p.actors.map((a) => a.enter.atMs), ...p.props.map((x) => x.keys[0]!.atMs));
  const lying = dangers.filter((x) => x.fromMs < opening + PROP_OPENING_MS);
  if (!lying.length) return same;
  const out = p.actors.filter((a) => {
    const who = personOf(a);
    return !!who && d.watchers.includes(a.id) && !o.kept!(who) && lying.some((x) => onStageWith(a, x.fromMs, o.sceneMs));
  });
  if (!out.length) return same;
  const ids = new Set(out.map((a) => a.id));
  const actors = p.actors.filter((a) => !ids.has(a.id));
  const names = [...new Set(lying.map((x) => x.key))].join(', ');
  if (o.enough && !o.enough({ ...p, actors })) return { ...same, notes: [`${out.map((a) => `actor "${a.id}" (${personOf(a)})`).join(', ')} ${STAYED_NOTE} (by ${names}, KI-887)`] };
  // A thought bubble trails to the person nearest its tail: one of those left out takes it with them.
  const theirs = new Set(
    p.shapes
      .filter((s) => s.kind === 'bubble' && s.tail)
      .filter((s) => {
        const nearest = p.actors.reduce((m, a) => (Math.abs(a.x - s.tail!.x) < Math.abs(m.x - s.tail!.x) ? a : m));
        return ids.has(nearest.id);
      })
      .map((s) => s.id),
  );
  const shapes = p.shapes.filter((s) => !theirs.has(s.id));
  const props = p.props.filter((x) => x.attachTo === undefined || !theirs.has(x.attachTo));
  const notes = out.map((a) => `actor "${a.id}" (${personOf(a)}) ${CLEARED_NOTE} ${names} (a danger they do not handle, and the shot does not name them)`);
  if (theirs.size) notes.push(`${theirs.size} thought bubble(s) of theirs left out with them`);
  // With none of its watchers left, none is kept back from it or made wary for it: the plan's counts go with them.
  const watchers = d.watchers.filter((w) => !ids.has(w));
  const danger = { ...d, watchers, cleared: (d.cleared ?? 0) + out.length, ...(watchers.length ? {} : { moved: 0, wary: 0 }) };
  return { params: { ...p, actors, shapes, props }, danger, out: [...ids], notes };
}

/** Whether a person's drawing reads calm (DANGER-2): a calm pose by its name, or one drawn within LIKE_BASE of their base drawing (`apart`). */
export function calmAsDrawn(sprite: string, apart?: (sprite: string) => number | undefined): boolean {
  const pose = poseOfSprite(sprite);
  if (!pose) return false;
  if (calmPose(pose)) return true;
  const by = apart?.(sprite);
  return by !== undefined && by < LIKE_BASE;
}

/**
 * The scene's watchers wary as built (DANGER-2, KI-850): from when a danger is on stage with them, each standing pose
 * of theirs that reads calm (calmAsDrawn) becomes the most telling wary pose they have drawn (`drawn`: the sprites of
 * theirs the story shows, `standing`: one they stand in) that is not drawn as their base drawing, one of this scene's
 * first, the same one throughout. Never a pose on the move or seated. Who has none is noted, and left.
 * With `width` (a drawing's width for its height, at its size), one that takes no more room than WARY_ROOM times the
 * widest drawing they show in the scene, where they have one: a wider one moved them at the cut and the place stood
 * them there from their first shot of it (story 1's hangar crew, a pointing arm and arms flung out, stood 14% of the
 * frame nearer the bombs in every shot of the hangar). Theirs in the scene first, then the story's, then any the cast
 * has of them (`cast`: drawn and checked for the story, shown or not); else the narrowest of all. The pose is drawn
 * afresh (no size or sideways move of the calm one's): the scene builder draws it at its size, its head kept.
 */
export interface WaryOpts {
  /** How far a drawing is from its person's base drawing (pose-scale.ts outlinesApart). */
  apart?: (sprite: string) => number | undefined;
  /** The sprites of a person's the story shows. */
  drawn: (who: string) => Iterable<string>;
  /** Whether one stands in a drawing. */
  standing: (sprite: string) => boolean;
  /** A drawing's width for its height, at its size. */
  width?: (sprite: string) => number | undefined;
  /** The drawings the cast has of a person, drawn and checked for the story, shown or not. */
  cast?: (who: string) => Iterable<string>;
}

/**
 * The wary drawing a watcher holds beside a danger (waryAsBuilt): the most telling wary standing drawing of theirs
 * that is not drawn as their base drawing, no wider than WARY_ROOM times the widest they show in the scene where they
 * have one: theirs in the scene first, then the story's, then the cast's; else the narrowest of all. None: undefined.
 */
export function waryPick(a: StageActor, o: WaryOpts): string | undefined {
  const shows = (sprite: string) => {
    const pose = poseOfSprite(sprite);
    return !!pose && waryRank(pose) !== null && !calmAsDrawn(sprite, o.apart) && o.standing(sprite);
  };
  const byRank = (m: string, n: string) => waryRank(poseOfSprite(m)!)! - waryRank(poseOfSprite(n)!)! || (o.apart?.(n) ?? 0) - (o.apart?.(m) ?? 0);
  const best = (xs: Iterable<string>) => [...new Set(xs)].filter(shows).sort(byRank)[0];
  const wide = (sprite: string) => o.width?.(sprite) ?? 0;
  const narrowest = (xs: Iterable<string>) => [...new Set(xs)].filter(shows).sort((m, n) => wide(m) - wide(n) || byRank(m, n))[0];
  const own = a.poses.map((q) => q.sprite);
  const who = personOf(a);
  const theirs = who ? [...o.drawn(who)] : [];
  const cast = who && o.cast ? [...o.cast(who)] : [];
  const room = Math.max(0, ...own.map(wide));
  const fits = (sprite: string) => !room || !wide(sprite) || wide(sprite) <= room * WARY_ROOM;
  return best(own.filter(fits)) ?? best(theirs.filter(fits)) ?? best(cast.filter(fits)) ?? narrowest([...own, ...theirs, ...cast]);
}

export function waryAsBuilt(
  p: RenderStageParams,
  d: SceneDanger | undefined,
  o: WaryOpts & { sceneMs: number },
): { params: RenderStageParams; notes: string[]; wary: string[] } {
  const same = { params: p, notes: [] as string[], wary: [] as string[] };
  if (!d?.keys.length || !d.watchers.length) return same;
  const dangers = stagedDangers(
    p.props.filter((q) => q.attachTo === undefined),
    (_q, k) => d.keys.includes(k),
  );
  if (!dangers.length) return same;
  const notes: string[] = [];
  const wary: string[] = [];
  const actors = p.actors.map((a) => {
    if (!d.watchers.includes(a.id)) return a;
    const near = dangers.filter((x) => onStageWith(a, x.fromMs, o.sceneMs));
    if (!near.length) return a;
    const from = Math.min(...near.map((x) => x.fromMs));
    const who = personOf(a) ?? a.id;
    const pick = waryPick(a, o);
    let left = false;
    const poses = a.poses.map((q, i) => {
      const end = a.poses[i + 1]?.atMs ?? o.sceneMs;
      // A standing pose, or a step on the spot held as a beat (KI-860: story 1's crew stepping back in a drawing drawn
      // as their base drawing, calm beside the fake bombs).
      if (end <= from || !(o.standing(q.sprite) || movingAs(q.sprite) === 'freeze') || !calmAsDrawn(q.sprite, o.apart)) return q;
      if (!pick) {
        left = true;
        return q;
      }
      return { atMs: q.atMs, sprite: pick };
    });
    const names = [...new Set(near.map((x) => x.key))].join(', ');
    if (left) notes.push(`actor "${a.id}" (${who}) ${DANGER_LEFT_NOTE} ${names}: no wary drawing that shows it (DANGER-2)`);
    if (!poses.some((q, i) => q !== a.poses[i])) return a;
    wary.push(a.id);
    notes.push(`actor "${a.id}" (${who}) wary while ${names} is on stage as built: calm pose(s) → "${poseOfSprite(pick!)}" (DANGER-2, KI-850: a calm pose, or one drawn as their base drawing)`);
    return { ...a, poses };
  });
  return wary.length ? { params: { ...p, actors }, notes, wary } : { ...same, notes };
}

/**
 * The drawing each watcher of a scene stands in to walk on, or off, while a danger is on stage with them (WALKON-1,
 * KI-851), by person (personOf). One low as they come on walks on standing and takes the low pose as they arrive
 * (KI-827), and one low as they go stands up to walk off (KI-828), in a standing drawing of theirs: their base drawing,
 * arms folded, the way they stand. Story 1's hangar crew, crouched to peek at the fake bombs and flinching from them,
 * walked on so for half a second beside them. Beside a danger they stand in the wary drawing they hold there instead
 * (waryPick), where they have one the run can draw (`usable`: the run has it, and not on a seat); else they are left
 * out (their base drawing, as before).
 */
export function waryStandIns(p: Pick<RenderStageParams, 'actors' | 'props'>, d: SceneDanger | undefined, o: WaryOpts & { sceneMs: number; usable?: (sprite: string) => boolean }): Map<string, string> {
  const out = new Map<string, string>();
  if (!d?.keys.length || !d.watchers.length) return out;
  const dangers = stagedDangers(
    p.props.filter((q) => q.attachTo === undefined),
    (_q, k) => d.keys.includes(k),
  );
  for (const a of p.actors) {
    const who = personOf(a);
    if (!who || out.has(who) || !d.watchers.includes(a.id) || !dangers.some((x) => onStageWith(a, x.fromMs, o.sceneMs))) continue;
    const pick = waryPick(a, o);
    if (pick && (o.usable?.(pick) ?? true)) out.set(who, pick);
  }
  return out;
}

/** Someone left near or calm beside a danger in a scene as built. */
export interface NearDanger {
  /** The scene (its id). */
  scene: string;
  /** The person (the character they play, else the actor's id). */
  who: string;
  /** The danger (its prop key). */
  danger: string;
  near: boolean;
  calm: boolean;
  detail: string;
}

/**
 * How much nearer than its clearance someone may stand once the scene builder has spaced them, before it counts (at the
 * staging's size).
 */
const NEAR_SLACK = 0.03;

/**
 * Who is left near or calm beside a danger in the scenes as built (see above): the scene builder keeps people where
 * they stood in a place and spaces them by their drawings, so what the plan did is measured again on what is drawn, at
 * the scene's size (dangerScale). `dangers` is each scene's dangers and watchers, as the plan staged them. One entry per
 * person: near where they stand within any danger's clearance, calm where a calm pose of theirs shows while one is on
 * stage, named by the nearest; how far from it at the staging's size.
 */
export function dangersLeft(scenes: readonly { id: string; template: string; params: unknown; startMs: number; endMs: number }[], dangers: ReadonlyMap<string, SceneDanger>, apart?: (sprite: string) => number | undefined): NearDanger[] {
  const out: NearDanger[] = [];
  for (const s of scenes) {
    const d = dangers.get(s.id);
    if (s.template !== 'stage' || !d?.keys.length || !d.watchers.length) continue;
    const p = s.params as RenderStageParams;
    const sceneMs = s.endMs - s.startMs;
    const scale = dangerScale(p.actors);
    const staged = stagedDangers(
      p.props.filter((q) => q.attachTo === undefined),
      (_q, k) => d.keys.includes(k),
      scale,
    );
    for (const a of p.actors) {
      const onWith = d.watchers.includes(a.id) ? staged.filter((x) => onStageWith(a, x.fromMs, sceneMs)) : [];
      if (!onWith.length) continue;
      const nearest = onWith.reduce((m, x) => (Math.abs(a.x - x.x) < Math.abs(a.x - m.x) ? x : m));
      const near = onWith.some((x) => Math.abs(a.x - x.x) < x.clear - NEAR_SLACK * scale);
      const from = Math.min(...onWith.map((x) => x.fromMs));
      // A calm pose seen while it is on stage (not one held before they come on: render 4's crew drawn in their base
      // pose until they pop up at 320 ms).
      const gone = a.exit?.atMs ?? sceneMs;
      // Calm by its name, or drawn as their base drawing whatever its name (DANGER-2).
      const calm = a.poses.some((q, i) => Math.min(a.poses[i + 1]?.atMs ?? sceneMs, gone) > Math.max(q.atMs, a.enter.atMs, from) && calmAsDrawn(q.sprite, apart));
      if (!near && !calm) continue;
      const who = personOf(a) ?? a.id;
      const far = Math.round((Math.abs(a.x - nearest.x) / scale) * 100);
      out.push({ scene: s.id, who, danger: nearest.key, near, calm, detail: `${s.id}: ${who} ${[near ? `stands ${far}% of the frame from` : '', calm ? 'is calm beside' : ''].filter(Boolean).join(' and ')} ${nearest.key}` });
    }
  }
  return out;
}

/** How many are named in the check's detail. */
const NAMED = 5;

/**
 * The render's 'danger' check (information only, INFORMATION_CHECKS): the scenes with a danger on stage, who the plan
 * kept back or made wary, and who is left near or calm beside one as built.
 */
export function dangerCheck(found: readonly NearDanger[], planned: readonly { danger?: SceneDanger }[]): AnimationCheck {
  const staged = planned.flatMap((x) => (x.danger?.keys.length ? [x.danger] : []));
  const o = { scenes: staged.length, moved: staged.reduce((n, d) => n + d.moved, 0), wary: staged.reduce((n, d) => n + d.wary, 0), shifted: staged.reduce((n, d) => n + d.shifted, 0), cleared: staged.reduce((n, d) => n + (d.cleared ?? 0), 0) };
  const named = found.slice(0, NAMED).map((f) => f.detail).join('; ');
  return {
    name: 'danger',
    ok: found.length === 0,
    detail: `${o.scenes} scene(s) with a danger on stage; ${o.cleared} person(s) left out of its place, ${o.moved} kept back from one, ${o.wary} made wary and ${o.shifted} danger(s) moved aside at staging; ${found.length} left near or calm beside one${found.length ? `: ${named}${found.length > NAMED ? `; … (${found.length - NAMED} more)` : ''}` : ''}`,
  };
}
