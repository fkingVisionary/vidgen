import { RENDER_LIMITS, type RenderStageParams, type StageProp, type StagePropKey } from '@docengine/core';
import { FLIGHT_MOTION, STAGE_MOTION, poseIndexAt, propAt, propMirroredAt } from '@docengine/render';
import type { SpriteAspect } from './motion.ts';
import { FLIGHT, aloftAt, hangingOn, staysDown } from './flight.ts';
import { FRAME_ASPECT, flies, isInsertCard, isKept } from './rules.ts';

export { isKept };

/**
 * Props at a cut (KI-776, KI-766).
 *
 * The choreographer times a prop's keys by words, as it does everything else, so a prop keyed on a shot's first word
 * came on a few frames after the cut: on story 1's render 4, 58 of its 63 props popped in 26 to 385 ms into their shot
 * and none was there at the cut. Where the shot before showed the same place with the object already there, it blinked
 * out at the cut and back (the decoy boxes at the hangar door, the robbers' helicopter on the roof). And each shot's
 * props were staged on their own, so an object left in a place was gone in the next shot of it: the boxes outside the
 * hangar door were missing from the shot of its crews peeking at them, the sledgehammer's bag from the roof.
 *
 * - A prop whose first key comes before a snap could arrive is there from the shot's first frame, as the shot's camera
 *   and its people's poses are (KI-761): propsFolded.
 * - A place remembers the objects left in it when a shot of it ends. In its next shot, one at the spot where that object
 *   was left is there from the first frame however late its first key, and at a straight cut an object the new shot does
 *   not stage at all is carried on where it was left: objectsKept.
 * - Someone in the shot drawn holding the object (a pose named for it: carrying the boxes, offering the tray) takes it
 *   up when first drawn so (KI-809): until then it is where it was left, from then it is in their hands; each takes the
 *   copy nearest them, or every copy where their pose names the thing as more than one. One someone has in their hands
 *   until the shot sets it down is where it was left until they take it up. Someone who comes on already holding one
 *   brings their own (the robbers' empty sacks, the mechanic crouching with the boxes he sets down), as does someone who
 *   was holding one when the last shot ended: the one left stays where it was, and theirs goes where the shot puts it.
 *
 * A straight cut within one place is the same moment (KI-740), so whatever is in the place stays there. After a short
 * cutaway it stays too, unless the story shows or allows that it went (KI-797, stillThere): story 1 rebuilt cut from the
 * decoy boxes at the hangar door to the newsroom and back, and the boxes were gone with no one having touched them.
 *
 * An object carried on is the place's, not the shot's: never moved out from under the captions nor counted there (the
 * shot did not stage it, and staging the shot again could not move it), never in the way of a prop of the shot's that
 * is (captions.ts), and carried only where it rests in the place as the shot has it. It is drawn behind the shot's own
 * props, except in front of one much larger set down over it (as a smaller thing in front of a larger one reads in a
 * flat picture), and always behind the people.
 */

/** A first key at least this far into a shot is a beat of the shot rather than its opening (a snap's length, KI-761). */
export const PROP_OPENING_MS = STAGE_MOTION.snapMs;
/** A prop this near, across (a share of the frame's width), to where an object of its drawing was left is that object. */
export const SAME_SPOT = 0.05;
/** And this near up and down (a prop's resting line can differ from the choreographer's y before it is settled). */
const SAME_SPOT_Y = 0.15;
/** A resting prop is drawn no further forward than this: behind everyone on the stage (surfaces.ts's settled props; people from 10). */
const RESTING_Z = 9;
/** A prop of the shot's this many times the drawn area of an object carried on, or more, set down over it is behind it. */
const MUCH_LARGER = 1.5;
/** And over it means covering more than this share of it. */
const OVER = 0.05;

/** Words that only say what a thing is like, not what it is (a plain drawn magazine is a magazine). */
const DESCRIBING = new Set(
  'the and with from for one two three four its his her their this that very '
    .concat('plain drawn long short small big large tiny little old new open closed empty full blank cracked broken wet dry dripping ')
    .concat('red blue green black white yellow grey gray brown orange pink purple dark light bright flat round square simple generic cartoon ')
    .concat('plastic wooden metal steel canvas leather cardboard abandoned base neutral pose left right front back side up down')
    .split(/\s+/)
    .filter(Boolean),
);

/** A drawing's name: its file's name in lower case. */
const nameOf = (sprite: string) => (/([^/]+)\.png$/.exec(sprite)?.[1] ?? sprite).toLowerCase();

/** The words of a prop's name that can name a thing: it loses where it lies and what it lacks ("on the table", "no brand logo"). */
function thingWords(name: string): string[] {
  const what = name.split(/-(?:on|at|in|under|by|beside|with|no|without)-/)[0]!;
  return what.split(/[^a-z]+/).filter((w) => w.length >= 3 && !DESCRIBING.has(w));
}

/** Words of where someone is, or which way they look, go or point: the thing a pose names next is not in their hands (KI-810). */
const PLACING = new Set('at to toward towards into onto on in inside outside behind beside by near past through across around against under beneath below above over off from for along beyond upon'.split(' '));
/** Doing words whose thing is looked at, pointed at, or gone onto or into, not held ("watching the helicopter", "climbing the ladder"). */
export const NOT_IN_HAND: ReadonlySet<string> = new Set(
  'look looks looking point points pointing stare stares staring peer peering glance glancing gaze gazing eyeing watching gesturing nodding guarding admiring climb climbing riding driving boarding entering approaching kicking jumping facing mounting straddling'.split(' '),
);
/** Doing words whose thing is in hand ("hold the tray", "grab the bag"); any other word ending in -ing is another doing word too. */
const IN_HAND = new Set('hold holds carry carries grab grabs grip grips lift lifts clutch clutches hug hugs take takes pick picks raise raises swing swings offer offers pass passes'.split(' '));
/** A thing a pose's name starts with is where they are when one of these follows it ("ladder top": at the top of the ladder). */
const POSITION = new Set(['top', 'bottom', 'edge', 'corner', 'rim']);

/**
 * The words of a pose's name that name a thing in their hands (KI-810): not one after a word of where they are or which
 * way they look or go ("pointing-at-sacks", "seated-hand-on-paper", "stepping-out-of-van"), nor one after a doing word
 * whose thing is looked at, pointed at, or gone onto or into ("climbing-ladder", "watching-helicopter"), until "with"
 * or another doing word ("seated-at-desk-holding-phone", "running-to-van-with-bag"); nor the thing the name starts with
 * where a word of position follows it ("ladder-top-hammer-shoulder"). "On" first is the phone's ("on-phone-listening":
 * on the phone, it is in their hand).
 */
function heldWords(name: string): string[] {
  const words = name.split(/[^a-z]+/).filter(Boolean);
  const out: { word: string; held: boolean }[] = [];
  let placed = false;
  words.forEach((w, i) => {
    if ((w === 'out' && words[i + 1] === 'of') || (PLACING.has(w) && (i > 0 || w !== 'on'))) {
      placed = true;
      return;
    }
    if (w === 'with') {
      placed = false;
      return;
    }
    if (w.length < 3 || DESCRIBING.has(w)) return;
    if (POSITION.has(w) && out.length === 1) out[0]!.held = false;
    out.push({ word: w, held: !placed });
    if (NOT_IN_HAND.has(w)) placed = true;
    else if (IN_HAND.has(w) || w.endsWith('ing')) placed = false;
  });
  return out.flatMap((x) => (x.held ? [x.word] : []));
}

/** Two words for the same thing: one is the other with at most two more letters (box and boxes, phone and phones). */
const sameThing = (a: string, b: string) => {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return l.startsWith(s) && l.length - s.length <= 2;
};

/** Whether a pose's drawing is named for the thing in their hands (`thing`: a prop's thing words; heldWords, KI-810). */
const holding = (pose: string, thing: readonly string[]) => heldWords(nameOf(pose)).some((w) => thing.some((t) => sameThing(w, t)));

/** The words of NOT_IN_HAND of someone on, up or by a thing, or with none: they do not say which way it is. */
const NO_WAY = new Set('nodding guarding climb climbing riding driving jumping mounting straddling'.split(' '));
/** The words of someone turned to a thing: looking at it, pointing to it, reaching for it, showing it (KI-983). */
export const TURNED_TO: ReadonlySet<string> = new Set([
  ...[...NOT_IN_HAND].filter((w) => !NO_WAY.has(w)),
  ...'tap taps tapping reach reaches reaching show shows showing present presents presenting'.split(' '),
]);
/** After one of those: they look about them, or behind them, not at the thing before them. */
const ABOUT_THEM = new Set('about around round away back'.split(' '));
/** After one of those: what follows is in their hands, not what they are turned to ("pointing-with-stick")... */
const IN_THEIR_HANDS = new Set('with holding carrying gripping clutching'.split(' '));
/** ...until one of these ("pointing-with-stick-at-map"). */
const TOWARDS = new Set('at to toward towards'.split(' '));
/**
 * After one of those: words that name nothing they are turned to, nor another way than before them ("up", "left" and
 * "side" do say another way). Any word not here is taken for a name: read as one, a word for how they look ("deflated")
 * only leaves them facing the group, and a name read as no name turned them away from whom they point at.
 */
const NAMES_NOTHING = new Set(
  'a an the on it this that these those something thing things down out ahead forward forwards'
    .concat(' quietly closely carefully calmly nervously angrily sadly proudly')
    .split(' '),
);

/**
 * Whether a pose's drawing is named for someone turned to a thing (KI-983: "pointing", "tapping-domino", not
 * "looking-around"), or null. `names`: whether it names a prop of the scene as that thing ("pointing-at-sacks" and the
 * sacks); `open`: it names nothing at all ("pointing", "looking-down"), so what it is turned to is anyone's guess.
 */
export function turnedTo(pose: string): { names: (prop: string) => boolean; open: boolean } | null {
  const words = nameOf(pose).split(/[^a-z]+/).filter((w) => w.length > 1);
  const at = words.findIndex((w) => TURNED_TO.has(w));
  const after = words.slice(at + 1);
  if (at < 0 || after.some((w) => ABOUT_THEM.has(w))) return null;
  let inHand = false;
  const told = after.filter((w) => {
    if (IN_THEIR_HANDS.has(w)) inHand = true;
    else if (TOWARDS.has(w) || TURNED_TO.has(w)) inHand = false;
    else return !inHand && !NAMES_NOTHING.has(w);
    return false;
  });
  const things = told.filter((w) => w.length > 2);
  const names = (prop: string) => thingWords(nameOf(prop)).some((t) => things.some((w) => sameThing(w, t)));
  return { names, open: !told.length };
}

/**
 * Whether a pose's drawing has in hand a large thing the shot shows standing (KI-843): the thing drawn twice, once at
 * a hand's size in the drawing beside itself at its own (story 1's robber `feeding-ladder` beside the long ladder on
 * the roof). A large thing riding something, a piece of the set or one flying is not standing (as `largeApart` has it).
 */
export function holdsStanding(p: Pick<RenderStageParams, 'props'>, large: (sprite: string) => boolean): (pose: string) => boolean {
  const things = p.props
    .filter((x) => large(x.sprite) && !x.piece && x.attachTo === undefined && !flies(x))
    .map((x) => thingWords(nameOf(x.sprite)))
    .filter((t) => t.length);
  return (pose) => things.some((t) => holding(pose, t));
}

/** The drawing a person is drawn from: their poses' folder. */
const drawingOf = (a: RenderStageParams['actors'][number]) => a.poses[0]!.sprite.split('/').slice(-2, -1)[0] ?? '';

/** Whether a pose's drawing names the thing as more than one (carrying the boxes, where the thing is a box): it holds every copy there is. */
const holdsMany = (pose: string, thing: readonly string[]) => heldWords(nameOf(pose)).some((w) => thing.some((t) => sameThing(w, t) && w.length > t.length && w.endsWith('s')));

/** The first moment someone on the stage is drawn holding one like the thing (a pose named for it), and that pose's drawing; null: never. */
function firstHeld(a: RenderStageParams['actors'][number], thing: readonly string[]): { atMs: number; sprite: string } | null {
  const on = a.enter.from === 'here' ? 0 : a.enter.atMs;
  const off = a.exit ? a.exit.atMs : Infinity;
  if (on >= off) return null;
  const now = a.poses[poseIndexAt(a.poses, on)]!;
  if (holding(now.sprite, thing)) return { atMs: on, sprite: now.sprite };
  const later = a.poses.find((x) => x.atMs > on && x.atMs < off && holding(x.sprite, thing));
  return later ? { atMs: later.atMs, sprite: later.sprite } : null;
}

/** Someone in a shot who takes up an object a place's last shot left in it (KI-809). */
export interface Taker {
  id: string;
  /** When they are first drawn holding one like it. */
  atMs: number;
  /** Where they stand. */
  x: number;
  /** Their pose names the thing as more than one: they take every copy there. */
  all: boolean;
}

/** An object taken up this soon after the cut was taken up at the cut (KI-809): seen for less, it would flash. */
export const TAKE_SEEN_MS = 100;

/**
 * Who in the new shot takes up the object a place's last shot left in it, the earliest first: someone drawn holding one
 * like it at some time (a pose named for it), not one who comes on after the cut already holding one (the robbers
 * tumbling in with their empty sacks), nor one already here of a drawing someone was holding one of when the last shot
 * ended (theirs, still in their hands). Someone here at the cut who takes one up (the officer offering the tray 1.6 s
 * in) has the one left from then (KI-809: until then it is where it was).
 */
export function takersOf(p: Pick<RenderStageParams, 'actors'>, last: { params: Pick<RenderStageParams, 'actors'>; sceneMs: number }, sprite: string): Taker[] {
  const thing = thingWords(nameOf(sprite));
  if (!thing.length) return [];
  const had = hadAtEnd(last, thing);
  return p.actors
    .flatMap((a): Taker[] => {
      const held = firstHeld(a, thing);
      if (!held) return [];
      const own = a.enter.from === 'here' ? had.has(drawingOf(a)) : holding(a.poses[poseIndexAt(a.poses, a.enter.atMs)]!.sprite, thing);
      return own ? [] : [{ id: a.id, atMs: held.atMs, x: a.x, all: holdsMany(held.sprite, thing) }];
    })
    .sort((u, v) => u.atMs - v.atMs);
}

/** The drawings of those drawn holding one like the thing as a place's last shot ended (KI-809): theirs, still in their hands at the cut. */
function hadAtEnd(last: { params: Pick<RenderStageParams, 'actors'>; sceneMs: number }, thing: readonly string[]): Set<string> {
  const end = Math.max(0, last.sceneMs - 1);
  return new Set(
    last.params.actors
      .filter((a) => (a.enter.from === 'here' || a.enter.atMs <= end) && (!a.exit || a.exit.atMs > end) && holding(a.poses[poseIndexAt(a.poses, end)]!.sprite, thing))
      .map(drawingOf),
  );
}

/** Those here at the cut whose drawing held one like the thing as the place's last shot ended (KI-815): theirs is the one in their hands. */
export function ownAtCut(p: Pick<RenderStageParams, 'actors'>, last: { params: Pick<RenderStageParams, 'actors'>; sceneMs: number }, sprite: string): Set<string> {
  const thing = thingWords(nameOf(sprite));
  if (!thing.length) return new Set();
  const had = hadAtEnd(last, thing);
  return new Set(p.actors.filter((a) => a.enter.from === 'here' && had.has(drawingOf(a))).map((a) => a.id));
}

/**
 * Those here at the cut with their own one like the thing in their hands (their drawing held one as the place's last
 * shot ended) who never let go of it from the cut until a prop of it comes on (`atMs`), or until they go: that prop is
 * not theirs set down, they still have theirs (KI-815: a robber kept on from the cut with their phone, and the phone
 * the last shot left on the floor beside them read as theirs, set down 1.5 s in, so it vanished at the cut). Not one
 * carrying several (carrying the boxes): they may set one down and keep the rest.
 */
export function keepingTheirs(p: Pick<RenderStageParams, 'actors'>, last: { params: Pick<RenderStageParams, 'actors'>; sceneMs: number }, sprite: string, atMs: number): Set<string> {
  const thing = thingWords(nameOf(sprite));
  const own = ownAtCut(p, last, sprite);
  return new Set(
    p.actors
      .filter((a) => {
        if (!own.has(a.id)) return false;
        const off = a.exit ? a.exit.atMs : Infinity;
        const shown = a.poses.filter((x, i) => i === poseIndexAt(a.poses, 0) || (x.atMs > 0 && x.atMs < off && x.atMs <= atMs));
        return shown.every((x) => holding(x.sprite, thing) && !holdsMany(x.sprite, thing));
      })
      .map((a) => a.id),
  );
}

/** Whether someone in the new shot takes up the object a place's last shot left in it at some time (takersOf). */
export const taken = (p: Pick<RenderStageParams, 'actors'>, last: { params: Pick<RenderStageParams, 'actors'>; sceneMs: number }, sprite: string): boolean => takersOf(p, last, sprite).length > 0;

/**
 * When each copy of a drawing a place's last shot left in it is taken up in the new shot (KI-809), by its place in
 * `copies`; null where no one takes it. The takers in turn, the earliest first: each takes the copy nearest them of
 * those still there, or every copy still there where their pose names the thing as more than one.
 */
export function takenTimes(copies: readonly { x: number }[], takers: readonly Taker[]): (number | null)[] {
  const out: (number | null)[] = copies.map(() => null);
  for (const t of takers) {
    const free = out.flatMap((at, i) => (at === null ? [i] : []));
    if (!free.length) break;
    if (t.all) {
      for (const i of free) out[i] = t.atMs;
      continue;
    }
    const near = free.reduce((b, i) => (Math.abs(copies[i]!.x - t.x) < Math.abs(copies[b]!.x - t.x) ? i : b));
    out[near] = t.atMs;
  }
  return out;
}

/**
 * Whether a prop is one someone brought on (KI-809): it comes on in the middle of the shot, and until then it is in the
 * hands of someone who holds one like it from the moment they come on (the mechanic who crouches with the boxes and sets
 * them down 2.8 s in, the robbers tumbling in with their sacks). It is theirs, not the place's: the place's own stay
 * where they are, and it goes where the shot puts it.
 */
export function brought(p: Pick<RenderStageParams, 'actors'>, prop: StageProp): boolean {
  const first = prop.keys[0]!;
  const thing = thingWords(nameOf(prop.sprite));
  if (first.atMs <= 0 || !thing.length) return false;
  return p.actors.some((a) => {
    const on = firstSeen(a);
    return on !== null && on < first.atMs && holding(a.poses[poseIndexAt(a.poses, on)]!.sprite, thing);
  });
}

/** Someone's first moment in a shot: its first frame for one here at the cut, else as they come on; null where they are never in it. */
const firstSeen = (a: RenderStageParams['actors'][number]): number | null => {
  const on = a.enter.from === 'here' ? 0 : a.enter.atMs;
  return a.exit && a.exit.atMs <= on ? null : on;
};

/** Someone in a shot who has one like a thing from the moment they are first seen in it (KI-813). */
export interface Holder {
  /** Where they stand. */
  x: number;
  /** When they are first seen: 0 for one here at the cut. */
  on: number;
  /** When they set it down: their first later pose not named for it, before they go off; null where they keep it. */
  down: number | null;
}

/**
 * Those in a shot who have one like the thing from the moment they are first seen in it (KI-813): here at the cut and
 * drawn holding one in its first frame (as the place's shot before left them), or coming on drawn holding one (they
 * bring theirs); and when each sets it down, before `beforeMs` (the shot's end). Not someone first drawn holding one
 * later, who takes one up in the shot. A large object (`large`) is in no one's hands.
 */
export function holdersOf(p: Pick<RenderStageParams, 'actors'>, sprite: string, beforeMs: number, large?: (sprite: string) => boolean): Holder[] {
  const thing = large?.(sprite) ? [] : thingWords(nameOf(sprite));
  if (!thing.length) return [];
  return p.actors.flatMap((a) => {
    const on = firstSeen(a);
    if (on === null || !holding(a.poses[poseIndexAt(a.poses, on)]!.sprite, thing)) return [];
    const off = Math.min(beforeMs, a.exit ? a.exit.atMs : Infinity);
    const down = a.poses.find((x) => x.atMs > on && x.atMs < off && !holding(x.sprite, thing));
    return [{ x: a.x, on, down: down ? down.atMs : null }];
  });
}

/**
 * A prop of the new shot someone takes up at `atMs` and sets down where its first key has it (KI-809): where that key
 * has it from the first frame until they take it up, in their hands (drawn at no size) until it comes on, then on as
 * staged. Null where there is no key to spare.
 */
function takenUntil(prop: StageProp, atMs: number): StagePropKey[] | null {
  const first = prop.keys[0]!;
  const keys: StagePropKey[] = [
    { ...first, atMs: 0 },
    ...(atMs - 1 > 0 ? [{ ...first, atMs: atMs - 1 }] : []),
    { ...first, atMs, scale: 0 },
    ...(first.atMs - 1 > atMs ? [{ ...first, atMs: first.atMs - 1, scale: 0 }] : []),
    ...prop.keys,
  ];
  return keys.length <= RENDER_LIMITS.stage.maxKeys ? keys : null;
}

/**
 * Whether someone on the stage at some time from `fromMs` until `toMs` is drawn in a pose named for an object of this
 * drawing (carrying two boxes, setting the boxes down, offering the tray): the object is in their hands then. A large
 * object (`large`: a vehicle, a machine) is in no one's hands (KI-810): a pose named for it has them at it, in it or by it.
 * Not those in `except`.
 */
export function heldBetween(p: Pick<RenderStageParams, 'actors'>, sprite: string, fromMs: number, toMs: number, large?: (sprite: string) => boolean, except: ReadonlySet<string> = new Set()): boolean {
  const thing = large?.(sprite) ? [] : thingWords(nameOf(sprite));
  if (!thing.length) return false;
  return p.actors.some((a) => {
    if (except.has(a.id)) return false;
    const on = Math.max(fromMs, a.enter.from === 'here' ? 0 : a.enter.atMs);
    const off = Math.min(toMs, a.exit ? a.exit.atMs : Infinity);
    if (on >= off) return false;
    const shown = a.poses.filter((x, i) => i === poseIndexAt(a.poses, on) || (x.atMs > on && x.atMs < off));
    return shown.some((x) => holding(x.sprite, thing));
  });
}

/**
 * What says whether an object left in a place is still there when the story comes back to it after a cutaway (KI-797):
 * the stage scenes of other places shown meanwhile, whether anyone stood in the place when the story left it, whether
 * one of them is there again from the new shot's first frame, and which drawings are large objects (a vehicle, a
 * machine). `only` (KI-803): the story was away for longer than a cutaway, and only those drawings are in question:
 * the place's own vehicles, which stand in it as the ones painted into its picture did.
 */
export interface Away {
  between: readonly (Pick<RenderStageParams, 'actors' | 'props'> & Partial<Pick<RenderStageParams, 'set' | 'shapes'>>)[];
  stood: boolean;
  held: boolean;
  large?: ((sprite: string) => boolean) | undefined;
  only?: ((sprite: string) => boolean) | undefined;
}

/** Where a large object stood in a place, for it to set off from there (KI-803). */
export interface StoodAt {
  x: number;
  /** Its centre's height, drawn height and scale there, where they are its picture's rather than the shot's floor's (the place's own vehicle standing on another floor of its picture); absent: as staged. */
  y?: number | undefined;
  height?: number | undefined;
  scale?: number | undefined;
  /** Mirrored there; absent: not known. */
  flip?: boolean | undefined;
}

/**
 * A large object on the move set off from where it stood (KI-803): the keys that hold it at its start are moved
 * there, and the rest of its way is as staged, along the line it stood on and at its size there where `at` has them.
 * It faces the way it faced there when the shot opens, and goes nose first as staged: where its way now runs the other
 * way from the way it was staged to go (it stood further along than the staging thought), it turns round as it sets
 * off. The second review found a van parked nose to the left mirrored at the cut as it drove off, and one drive off
 * backwards from where it stood.
 */
/** How long a vehicle that turns round to set off stands first, facing the way it stood (ms): as a thing carried over a cut holds before it turns round (flight.ts). */
export const TURN_BEAT_MS = FLIGHT.turnMs;

export function setOffFrom(prop: StageProp, at: StoodAt): StageProp {
  const from = prop.keys[0]!.x;
  const held = prop.keys.findIndex((k) => Math.abs(k.x - from) > 0.01);
  const scale = at.scale !== undefined && Math.abs(at.scale - 1) > 1e-6 ? at.scale : undefined;
  const keys = prop.keys.map((k, i): StagePropKey => {
    const { scale: _scale, ...plain } = k;
    const along = at.y === undefined ? k : { ...plain, y: at.y, ...(scale !== undefined ? { scale } : {}) };
    return held === -1 || i < held ? { ...along, x: at.x } : along;
  });
  // The way it goes as staged and as it now sets off; turned round where they differ.
  const way = (x: number) => (held === -1 ? 0 : Math.sign(prop.keys[held]!.x - x));
  const reversed = way(from) !== 0 && way(at.x) !== 0 && way(from) !== way(at.x);
  const opens = at.flip ?? propMirroredAt(prop, 0) !== reversed;
  const turns = [...(prop.turns ?? [])];
  // Facing as staged (turned round where reversed) from the moment it sets off. One that sets off at once stands a
  // beat first, facing the way it stood, and turns there: a turn on the shot's first frames reads as a flicker.
  if (held !== -1 && opens !== (!!prop.flip !== reversed)) {
    const stood = keys[held - 1]!.atMs;
    const beat = Math.min(TURN_BEAT_MS, stood + Math.floor((keys[held]!.atMs - stood) / 3));
    const t = stood < TURN_BEAT_MS && beat > stood + 1 && keys.length < RENDER_LIMITS.stage.maxKeys ? beat : Math.max(1, stood);
    if (t !== Math.max(1, stood)) keys.splice(held, 0, { ...keys[held - 1]!, atMs: t });
    const same = turns.indexOf(t);
    if (same >= 0) turns.splice(same, 1);
    else turns.push(t);
    turns.sort((u, v) => u - v);
  }
  const { flip: _flip, turns: _turns, ...rest } = prop;
  return { ...rest, ...(at.height !== undefined ? { height: at.height } : {}), keys, ...(opens ? { flip: true } : {}), ...(turns.length ? { turns } : {}) };
}

/** Whether a prop of a scene is the thing itself in the scene's place: not riding on a shape, nor in one (a thing in a thought bubble is the bubble's picture of it). */
export const thingItself = (p: Partial<Pick<RenderStageParams, 'shapes'>>, prop: StageProp): boolean =>
  prop.attachTo === undefined && !(p.shapes ?? []).some((sh) => prop.keys.every((k) => Math.abs(k.x - sh.x) <= sh.w / 2 && Math.abs(k.y - sh.y) <= sh.h / 2));

/**
 * Whether an object left in a place is still there after a cutaway (KI-797). Not one the story showed elsewhere
 * meanwhile (a prop of its drawing staged in a shot between, or someone there drawn holding one like it): it was
 * taken. Otherwise it is where it was left when no one could have walked off with it unseen: no one stood in the place
 * when the story left (the boxes alone at the door), or someone who did is there again at the cut (the scene goes on),
 * or it is a large object (the helicopter on the roof while its crew is inside: a vehicle that leaves is shown leaving).
 * Where the people who stood by it have gone and it could be carried, the new shot decides.
 *
 * Shown elsewhere is the thing itself in another place (KI-803): not its insert card (a close look at it, wherever it
 * is), not its picture in someone's thought bubble, and for a large object not a pose named for it (no one holds a
 * helicopter: "pointing at the helicopter" is not it).
 */
export function stillThere(sprite: string, away: Away): boolean {
  const large = !!away.large?.(sprite) || !!away.only?.(sprite);
  const elsewhere = away.between.some((s) => {
    if (s.set && isInsertCard({ set: s.set, actors: s.actors, props: s.props })) return false;
    return s.props.some((x) => x.sprite === sprite && thingItself(s, x)) || (!large && heldBetween(s, sprite, 0, Infinity));
  });
  return !elsewhere && (!away.stood || away.held || large);
}

/** Whether a point lies in a shape that only comes on later in the shot (a thought bubble springing open): what is in it comes with it. */
export const inLaterShape = (p: Pick<RenderStageParams, 'shapes'>, x: number, y: number) => p.shapes.some((sh) => sh.atMs > 0 && Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2);

/** Whether a point lies in a shape on the stage at a moment (a thought bubble still open): what is in it is the shape's picture. */
const inShapeAt = (p: Pick<RenderStageParams, 'shapes'>, x: number, y: number, ms: number) =>
  p.shapes.some((sh) => sh.atMs <= ms && (sh.untilMs === undefined || sh.untilMs > ms) && Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2);

/** A prop drawn smaller than this is going, not left (the captions' check does not count it on screen either). */
export const SEEN_SCALE = 0.2;

/** Inside the set's picture (a prop thrown in from outside the frame is not seen until it comes in). */
export const inSet = (x: number, y: number) => x > 0 && x < 1 && y > 0 && y < 1;

/** The prop shown from the shot's first frame where its first key is: held there until then, then on as before. */
function fromTheStart(prop: StageProp): StageProp {
  const [first, ...rest] = prop.keys;
  const opening = { ...first!, atMs: 0 };
  const next = rest[0];
  // Where its next key moves it on, it waits at its first key until then (no key to spare: it sets off from the start).
  const waits = next && (next.x !== first!.x || next.y !== first!.y || (next.rotation ?? 0) !== (first!.rotation ?? 0) || (next.scale ?? 1) !== (first!.scale ?? 1));
  return { ...prop, keys: waits && prop.keys.length < RENDER_LIMITS.stage.maxKeys ? [opening, ...prop.keys] : [opening, ...rest] };
}

/**
 * A shot's props open with it (KI-776): a prop whose first key comes within PROP_OPENING_MS of the start is there from
 * the first frame, where that key has it. Not one riding on a shape, nor one in a shape that only comes on later (it
 * comes with the shape), nor one somebody is drawn holding until its first key (they set it down then), nor one thrown
 * in from outside the frame (nothing is seen until it comes in). `large`: the drawings that are large objects, which no
 * one holds (KI-810).
 */
export function propsFolded(p: RenderStageParams, large?: (sprite: string) => boolean): { params: RenderStageParams; folded: number } {
  let folded = 0;
  const props = p.props.map((prop) => {
    const first = prop.keys[0]!;
    if (first.atMs <= 0 || first.atMs >= PROP_OPENING_MS || prop.attachTo !== undefined || !inSet(first.x, first.y)) return prop;
    if (inLaterShape(p, first.x, first.y) || heldBetween(p, prop.sprite, 0, first.atMs, large)) return prop;
    folded++;
    return fromTheStart(prop);
  });
  return folded ? { params: { ...p, props }, folded } : { params: p, folded };
}

/** Whether a prop stands on the ground inside the set's picture at its shot's first frame: it rests there, or sets off or lifts off from there. */
const standsAtStart = (p: Pick<RenderStageParams, 'shapes'>, prop: StageProp): boolean => {
  const first = prop.keys[0]!;
  if (prop.attachTo !== undefined || prop.piece || first.atMs > 0 || !inSet(first.x, first.y) || inShapeAt(p, first.x, first.y, 0)) return false;
  return !flies(prop) || (prop.flight ? !aloftAt(prop, first.y) : staysDown(first));
};

/**
 * A scene with objects standing in it from its first frame to its last (`kept1`, `kept2`…: not the shot's own
 * staging; drawn behind the shot's own props), each where `at` has it: as many as the scene has room for. Null where
 * it has room for none.
 */
function withStanding(p: RenderStageParams, list: readonly { prop: StageProp; at: StagePropKey }[]): { params: RenderStageParams; added: StageProp[] } | null {
  const ids = new Set(p.props.map((x) => x.id));
  const own = p.props.filter((x) => x.attachTo === undefined);
  const behind = own.length ? Math.min(...own.map((x) => x.zIndex)) - 1 : Infinity;
  const added = list.slice(0, Math.max(0, RENDER_LIMITS.stage.maxProps - p.props.length)).map(({ prop, at }): StageProp => {
    const { landing: _landing, attachTo: _attachTo, flight: _flight, flip: _flip, turns: _turns, ...rest } = prop;
    let n = 1;
    while (ids.has(`kept${n}`)) n++;
    ids.add(`kept${n}`);
    const keys = [{ atMs: 0, x: at.x, y: at.y, rotation: at.rotation ?? 0, ...(at.scale !== undefined && at.scale !== 1 ? { scale: at.scale } : {}) }];
    return { ...rest, id: `kept${n}`, keys, arc: 0, placement: 'rests', ...(prop.flip ? { flip: true } : {}), zIndex: Math.max(-100, Math.min(prop.zIndex, behind)) };
  });
  return added.length ? { params: { ...p, props: [...p.props, ...added] }, added } : null;
}

/**
 * A large object standing in a place when a shot of it opens stood there before that shot (KI-803).
 *
 * A vehicle does not pop into a place at a cut within it. Where a run of shots of one place, each cut straight from
 * the one before, first shows a large object standing on the ground at the very start of one of them (it rests there,
 * or sets off or lifts off from there), it stood there since the story came to the place: story 1's roof shows the
 * robbers climbing out of their helicopter and only two shots on the helicopter itself, and a take-off staged two
 * shots into a visit would start from an empty roof. So it is added to every earlier shot of the run, standing where
 * that shot has it from the first frame to the last, as an object carried on is (`kept1`, `kept2`…: the place's, not
 * the shot's own staging; drawn behind the shot's own props). Not one an earlier shot of the run stages at all (the
 * story shows where it was: arriving, or standing elsewhere; its picture in someone's thought bubble shows nothing of
 * where it is, KI-805), not one in a shape or on an insert card, and never across a cutaway or a move in time: only
 * cuts that are one moment in one place.
 *
 * `scenes`: the story's scenes as staged, in order (null: no stage scene); `joined(i)`: scene i is cut straight from
 * scene i - 1 within one place; `large`: the drawings that are large objects; `fits`: the props of a scene that can be
 * in its place at all (a vehicle in a room, or of a kind its set has painted in, is left out of the scene later).
 * Returns each scene it adds to, by index, with what it added; everything after (where the object rests, how large it
 * may be, what stands beside it) is the scene's own staging to settle.
 */
export function objectsBefore(
  scenes: readonly (RenderStageParams | null)[],
  o: { joined: (i: number) => boolean; large: (sprite: string) => boolean; fits?: ((p: RenderStageParams, i: number) => readonly StageProp[]) | undefined },
): Map<number, { params: RenderStageParams; added: StageProp[] }> {
  // Scene → the objects later shots of its run open on.
  const ahead = new Map<number, StageProp[]>();
  let start = -1;
  let seen = new Set<string>();
  scenes.forEach((p, i) => {
    if (!p || isInsertCard(p)) {
      start = -1;
      return;
    }
    if (start < 0 || !o.joined(i)) {
      start = i;
      seen = new Set();
    }
    if (i > start) {
      for (const prop of o.fits?.(p, i) ?? p.props) {
        if (!o.large(prop.sprite) || seen.has(prop.sprite) || !standsAtStart(p, prop)) continue;
        for (let k = start; k < i; k++) ahead.set(k, [...(ahead.get(k) ?? []), prop]);
      }
    }
    for (const prop of p.props) if (thingItself(p, prop)) seen.add(prop.sprite);
  });
  const out = new Map<number, { params: RenderStageParams; added: StageProp[] }>();
  for (const [k, list] of ahead) {
    const more = withStanding(scenes[k]!, list.map((prop) => ({ prop, at: prop.keys[0]! })));
    if (more) out.set(k, more);
  }
  return out;
}

/**
 * Whether a small object rests in its shot's place from the cut (PROPS-2, KI-880): its first key comes before a snap
 * could arrive (it is there from the first frame, KI-776), inside the set's picture at a size a viewer sees, not riding
 * on a shape nor in one (now or later: a thing in a thought bubble is the bubble's), not a part of the set, not a thing
 * that flies, and no one in the shot is ever drawn with one like it in their hands (they brought it, or take it up).
 */
function restsAtCut(p: RenderStageParams, prop: StageProp, sceneMs: number, large: (sprite: string) => boolean): boolean {
  const first = prop.keys[0]!;
  if (large(prop.sprite) || prop.attachTo !== undefined || prop.piece || flies(prop) || first.atMs >= PROP_OPENING_MS) return false;
  if ((first.scale ?? 1) < SEEN_SCALE || !inSet(first.x, first.y) || inShapeAt(p, first.x, first.y, 0) || inLaterShape(p, first.x, first.y)) return false;
  return !heldBetween(p, prop.sprite, 0, Math.max(sceneMs, first.atMs + 1), large);
}

/**
 * A small object resting in a place when a later shot of it opens was there before that shot (PROPS-2, KI-880).
 *
 * The choreographer stages each shot's props on its own, so a sack of cash, a phone or a ladder resting on the floor
 * from the first frame of a shot was missing from the shot of the same place just before it, at the same moment: it
 * came on a beat after the cut, growing in (KI-807), and to a viewer the place's things switched in and out (the
 * owner, of story 1's render 7 around 3:00: "props especially switching in and out"). KI-803 already stood a large
 * object there ahead of the shot that opens on it; now any object does: where a run of shots of one place, each cut
 * straight from the one before, first shows an object resting there at the very start of one of them, it rested there
 * since the story came to the place, and it is added to every earlier shot of the run, from the first frame to the
 * last, as an object carried on is (`kept1`, `kept2`…: the place's, not the shot's own staging; drawn behind the
 * shot's own props and the people). Not one an earlier shot of the run stages at all, or has in someone's hands (the
 * story shows where it was), not one someone in the shot it rests in brings or takes up, not one in a shape or on an
 * insert card, and never across a cutaway or a move in time.
 *
 * `scenes`: the story's scenes as staged, in order (null: no stage scene); `joined(i)`: scene i is cut straight from
 * scene i - 1 within one place; `lengths`: each scene's length; `large`: the drawings that are large objects (those
 * are objectsBefore's). Returns each scene it adds to, by index, with what it added.
 */
export function restingBefore(
  scenes: readonly (RenderStageParams | null)[],
  o: { joined: (i: number) => boolean; lengths: readonly number[]; large: (sprite: string) => boolean },
): Map<number, { params: RenderStageParams; added: StageProp[]; from: { scene: number; prop: string }[] }> {
  const ahead = new Map<number, { prop: StageProp; scene: number }[]>();
  let start = -1;
  let seen = new Set<string>();
  scenes.forEach((p, i) => {
    if (!p || isInsertCard(p)) {
      start = -1;
      return;
    }
    if (start < 0 || !o.joined(i)) {
      start = i;
      seen = new Set();
    }
    if (i > start) {
      for (const prop of p.props) {
        if (seen.has(prop.sprite) || !restsAtCut(p, prop, o.lengths[i] ?? 0, o.large)) continue;
        let held = false;
        for (let k = start; k < i && !held; k++) held = heldBetween(scenes[k]!, prop.sprite, 0, Infinity, o.large);
        if (held) continue;
        for (let k = start; k < i; k++) ahead.set(k, [...(ahead.get(k) ?? []), { prop, scene: i }]);
      }
    }
    for (const prop of p.props) if (thingItself(p, prop)) seen.add(prop.sprite);
  });
  // `from`: by its place in `added`, the scene and the prop of it each object rests ahead of.
  const out = new Map<number, { params: RenderStageParams; added: StageProp[]; from: { scene: number; prop: string }[] }>();
  for (const [k, list] of ahead) {
    const more = withStanding(scenes[k]!, list.map(({ prop }) => ({ prop, at: prop.keys[0]! })));
    if (more) out.set(k, { ...more, from: list.slice(0, more.added.length).map(({ prop, scene }) => ({ scene, prop: prop.id })) });
  }
  return out;
}

/**
 * The objects rested ahead of the shot that opens on them (restingBefore, PROPS-2) where that shot, as built, has each
 * from its first frame: it may have set its own down elsewhere since (clear of the burned captions, KI-739; beside
 * another copy, KI-808), and the place's copy in the shots before it rests where it does, so nothing moves at the cut.
 * `rested`: by scene, each object rested in it (its id) and the scene and prop it rests ahead of. Returns the scenes
 * changed, by index, with a note on each object moved.
 */
export function restedWhereBuilt(
  scenes: readonly (RenderStageParams | null)[],
  rested: ReadonlyMap<number, readonly { id: string; scene: number; prop: string }[]>,
): Map<number, { params: RenderStageParams; notes: string[] }> {
  const out = new Map<number, { params: RenderStageParams; notes: string[] }>();
  for (const [k, list] of rested) {
    let p = scenes[k];
    if (!p) continue;
    const notes: string[] = [];
    for (const r of list) {
      const at = scenes[r.scene]?.props.find((q) => q.id === r.prop)?.keys[0];
      const own = p.props.find((q) => q.id === r.id);
      if (!at || !own || at.atMs > 0 || own.sprite !== scenes[r.scene]!.props.find((q) => q.id === r.prop)!.sprite) continue;
      const was = own.keys[0]!;
      if (Math.abs(at.x - was.x) < 1e-4 && Math.abs(at.y - was.y) < 1e-4 && (at.rotation ?? 0) === (was.rotation ?? 0) && (at.scale ?? 1) === (was.scale ?? 1)) continue;
      const key: StagePropKey = { atMs: 0, x: at.x, y: at.y, rotation: at.rotation ?? 0, ...(at.scale !== undefined && at.scale !== 1 ? { scale: at.scale } : {}) };
      p = { ...p, props: p.props.map((q) => (q.id === r.id ? { ...q, keys: [key] } : q)) };
      notes.push(`${nameOf(own.sprite)} (${r.id}) rests where the shot it rests ahead of has it from its first frame, x ${was.x.toFixed(3)} to ${at.x.toFixed(3)}, y ${was.y.toFixed(3)} to ${at.y.toFixed(3)} (PROPS-2, KI-880)`);
    }
    if (notes.length) out.set(k, { params: p, notes });
  }
  return out;
}

/** An object as a shot of a place leaves it: the prop, and where and how it is at the shot's last moment. */
export interface LeftObject {
  prop: StageProp;
  x: number;
  y: number;
  rotation: number;
  scale: number;
  /** Mirrored then (its flip, turned round at each of its turns: a thing that flies goes nose first each way). */
  flip: boolean;
  /** How far into its rise and fall a thing that flies is then (ms), for the next shot to carry it on. */
  phase: number;
}

/**
 * The objects a shot leaves in its place: every prop on the stage at its last moment, inside the set's picture, not
 * riding on a shape (a load on a plank goes with the plank) nor in one (a thing in a thought bubble is the bubble's),
 * nor shrunk away (a thing that flies is drawn small because it is far off: it is left however small). An insert card
 * leaves nothing: it is not the place.
 */
export function objectsLeft(p: RenderStageParams, sceneMs: number): LeftObject[] {
  if (isInsertCard(p)) return [];
  const last = Math.max(0, sceneMs - 1);
  return p.props.flatMap((prop) => {
    if (prop.attachTo !== undefined) return [];
    const s = propAt(prop, last, 'calm');
    const flown = flies(prop) && !!prop.flight;
    if (!s || (!flown && s.scale < SEEN_SCALE) || !inSet(s.x, s.y) || inShapeAt(p, s.x, s.y, last)) return [];
    return [{ prop, x: s.x, y: s.y, rotation: s.rotation, scale: s.scale, flip: propMirroredAt(prop, last), phase: flown ? ((prop.flight?.phase ?? 0) + sceneMs) % FLIGHT_MOTION.bobMs : 0 }];
  });
}

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);

/** A prop's drawn box with its centre at `at` (captions.ts's propBox: a picture of unknown shape about as wide as tall). */
function boxOf(prop: Pick<StageProp, 'height' | 'sprite'>, at: { x: number; y: number; scale?: number | undefined }, aspect?: SpriteAspect): Box {
  const s = at.scale ?? 1;
  const hw = (prop.height * s * (aspect?.(prop.sprite) ?? 0.8)) / FRAME_ASPECT / 2;
  const hh = (prop.height * s) / 2;
  return { x0: at.x - hw, x1: at.x + hw, y0: at.y - hh, y1: at.y + hh };
}

/**
 * How far forward an object carried on is drawn among the shot's own props (`own`; `behind`: just behind all of them).
 * In front of the props of the shot's set down over it when each is much larger: the decoy boxes left at render 4's
 * hangar door, still there when the bomb technicians wheel a water cannon up to them, were hidden behind it. Otherwise
 * behind them, as before (a long bag of the shot's in front of the helicopter left on the roof). Never in front of the
 * people: no further forward than a resting prop.
 */
function drawnAt(l: LeftObject, own: readonly StageProp[], behind: number, aspect?: SpriteAspect): number {
  const at = boxOf(l.prop, l, aspect);
  const size = area(at);
  const over = own.filter((o) => {
    if (o.attachTo !== undefined) return false;
    const b = boxOf(o, o.keys[0]!, aspect);
    const share = size > 0 ? area({ x0: Math.max(b.x0, at.x0), x1: Math.min(b.x1, at.x1), y0: Math.max(b.y0, at.y0), y1: Math.min(b.y1, at.y1) }) / size : 0;
    return share > OVER;
  });
  const larger = over.length > 0 && over.every((o) => area(boxOf(o, o.keys[0]!, aspect)) >= MUCH_LARGER * size);
  // Level with the frontmost of them: drawn after the shot's own props, it is in front of them.
  const front = larger ? Math.max(...over.map((o) => o.zIndex)) : null;
  return front !== null && front <= RESTING_Z ? front : Math.max(-100, Math.min(l.prop.zIndex, behind));
}

/** Each object left matched to a prop of the new shot of its drawing at its spot (nearest first): index in `props` → index in `left`. */
function matched(left: readonly LeftObject[], props: readonly StageProp[]): Map<number, number> {
  const pairs = props
    .flatMap((prop, n) =>
      prop.attachTo !== undefined
        ? []
        : left.flatMap((l, i) => {
            const k = prop.keys[0]!;
            const dx = Math.abs(k.x - l.x);
            return l.prop.sprite === prop.sprite && dx <= SAME_SPOT && Math.abs(k.y - l.y) <= SAME_SPOT_Y ? [{ n, i, d: dx }] : [];
          }),
    )
    .sort((a, b) => a.d - b.d);
  const out = new Map<number, number>();
  const used = new Set<number>();
  for (const { n, i } of pairs) {
    if (out.has(n) || used.has(i)) continue;
    out.set(n, i);
    used.add(i);
  }
  return out;
}

/**
 * The objects a place's last shot left in it, in its next shot (KI-766; `last`: that shot as built, `straight`: cut to
 * from it, nothing between; `rests`: whether a prop rests in the place as this shot has it, where the channel grounds
 * its props; `aspect`: the pictures' shapes, to tell what a prop of the shot covers; `away`: the story came back after
 * a short cutaway, with what says which objects are still there, KI-797).
 *
 * - A prop of the new shot at the spot where an object of its drawing was left is that object: there from the first
 *   frame, however late its first key (render 4's boxes at the hangar door came back 2.8 s into one shot), unless it
 *   comes with a shape. Where someone has one like it in their hands until then, it is where it was left until someone
 *   takes it up, then in their hands until it is set down where the shot puts it (KI-809); taken up at the cut, it is
 *   as staged. Where the one with it in their hands brought their own (brought), it is theirs, not the one left. Not
 *   someone who has their own from the last shot in their hands all the while it is not on (keepingTheirs, KI-815): they
 *   set nothing down, and it is the one left.
 * - At a straight cut, an object the new shot does not stage at all is carried on where it was left, from the first
 *   frame to the last (`kept1`, `kept2`…), or until someone in the shot takes it up (KI-809, takersOf: from then it is
 *   in their hands; each takes the copy nearest them; taken up at the cut, it is not carried on), unless the shot
 *   stages one like it elsewhere (it may have been moved: the new shot decides; its picture in someone's thought bubble
 *   is not one, KI-805, nor is one someone brought on, KI-809), or it would not rest
 *   there. A part of the set (`piece`) is not carried: it is drawn over whoever stands behind it, and the new shot did
 *   not stage anyone there. Carried on, it is drawn behind the shot's own props, or in front of those much larger
 *   set down over it (drawnAt). A thing left hanging in the air (KI-802: a helicopter over the yard) hangs on where
 *   it was; one that landed stands where it landed, as any object left.
 * - After a short cutaway (`away`), the same for each object still there (stillThere); what was in the air then may
 *   have flown on, and is the new shot's to stage.
 * - A place's own vehicle (KI-803, `away.only`; `last`: the last shot of the place's picture that had it on stage,
 *   whatever floor of the picture its people stood on): a set made without a vehicle its words had in it
 *   (set-vehicles.ts) showed that vehicle in every shot, as part of its picture; now the story's prop plays it. So
 *   where that shot left it standing, it stands there still, however long the story was away and whichever floor of
 *   the picture this shot is on, unless the story showed it elsewhere meanwhile (it left) or this shot stages it on
 *   the move. A copy this shot stages standing somewhere else in the picture is that vehicle: it stands where the
 *   picture has it, at the size and facing the way it had there (a shot down in the yard that staged the helicopter
 *   stood it in the yard, and the roof above was bare). Where that shot's end had it gone (in the air, or off the
 *   picture), the place is without it until a shot brings it back.
 *
 * `large`: the drawings that are large objects (a vehicle, a machine). No one takes one up: a pose named for it
 * ("climbing into the helicopter") does not carry it off.
 */
export function objectsKept(
  p: RenderStageParams,
  last: { params: RenderStageParams; sceneMs: number } | null | undefined,
  straight: boolean,
  o: { rests?: (prop: StageProp) => boolean; aspect?: SpriteAspect; away?: Away | undefined; large?: ((sprite: string) => boolean) | undefined } = {},
): { params: RenderStageParams; notes: string[] } {
  if (!last || isInsertCard(p)) return { params: p, notes: [] };
  // A place's own vehicles (KI-803): nothing else the last shot of its picture left is in question.
  const only = straight ? undefined : o.away?.only;
  const big = (sprite: string) => !!o.large?.(sprite) || !!o.away?.large?.(sprite) || !!only?.(sprite);
  const left = objectsLeft(last.params, last.sceneMs).filter((l) => !only || only(l.prop.sprite));
  if (!left.length) return { params: p, notes: [] };
  const pairs = matched(left, p.props);
  const opened: number[] = [];
  // Who takes up which of what was left (KI-809), each once: one who takes up one the shot sets down again has theirs.
  const used = new Set<string>();
  const takersFor = (sprite: string) => (big(sprite) ? [] : takersOf(p, last, sprite).filter((t) => !used.has(`${sprite}|${t.id}`)));
  const putBack: string[] = [];
  let props = p.props.map((prop, n) => {
    const first = prop.keys[0]!;
    if (!pairs.has(n) || first.atMs <= 0 || inLaterShape(p, first.x, first.y)) return prop;
    if (!heldBetween(p, prop.sprite, 0, first.atMs, big, keepingTheirs(p, last, prop.sprite, first.atMs))) {
      opened.push(first.atMs);
      return fromTheStart(prop);
    }
    // Someone has one like it in their hands until then (KI-809). Taken up in the meantime, it is where it was left
    // until then, and in their hands until they set it down where it comes on.
    const by = takersFor(prop.sprite).find((t) => t.atMs < first.atMs);
    if (by && by.atMs >= TAKE_SEEN_MS) {
      const keys = takenUntil(prop, by.atMs);
      if (!keys) return prop;
      if (!by.all) used.add(`${prop.sprite}|${by.id}`);
      putBack.push(`${nameOf(prop.sprite)} (taken up at ${by.atMs} ms, set down at ${first.atMs} ms)`);
      return { ...prop, keys };
    }
    // Brought on by the one with it in their hands, it is theirs: the one left stays where it was (carried on below).
    if (!by && !big(prop.sprite) && brought(p, prop)) pairs.delete(n);
    return prop;
  });
  const notes: string[] = [];
  if (opened.length) notes.push(`${opened.length} object(s) where the last shot of this place left them, there from the first frame rather than coming on ${opened.join(', ')} ms in (KI-766)`);
  if (putBack.length) notes.push(`${putBack.length} object(s) where the last shot of this place left them until someone takes them up, then in their hands until set down where the shot puts them: ${putBack.join(', ')} (KI-809)`);
  const away = straight ? null : (o.away ?? null);
  if (only && away) {
    // A copy the shot stages standing elsewhere in the picture is the place's vehicle, where the picture has it.
    const free = left.map((l, i) => ({ l, i })).filter(({ l, i }) => ![...pairs.values()].includes(i) && !aloftAt(l.prop, l.y) && stillThere(l.prop.sprite, away));
    const stood: string[] = [];
    props = props.map((prop, n): StageProp => {
      if (pairs.has(n) || (prop.placement ?? 'rests') !== 'rests' || prop.piece || !thingItself(p, prop)) return prop;
      const at = free.findIndex(({ l }) => l.prop.sprite === prop.sprite);
      if (at === -1) return prop;
      const { l, i } = free[at]!;
      const { flip: _flip, turns: _turns, landing: _landing, ...rest } = prop;
      const there: StageProp = { ...rest, height: l.prop.height, keys: [{ atMs: 0, x: l.x, y: l.y, rotation: l.rotation, ...(l.scale !== 1 ? { scale: l.scale } : {}) }], arc: 0, placement: 'rests', ...(l.flip ? { flip: true } : {}) };
      if (o.rests && !o.rests(there)) return prop;
      free.splice(at, 1);
      pairs.set(n, i);
      stood.push(nameOf(prop.sprite));
      return there;
    });
    if (stood.length) notes.push(`${stood.length} vehicle(s) of this place standing where its picture has them, not where the shot staged them: ${stood.join(', ')} (KI-803)`);
    // One the shot stages setting off from inside the picture is that vehicle driving off from where the picture has
    // it: on the line it stands on and at its size there, whatever floor this shot's people stand on (the second review
    // found one parked on the roof drive off from the yard below at half as large again), facing the way it faced, and
    // turning round to go nose first where its way now runs the other way.
    const set: string[] = [];
    props = props.map((prop, n): StageProp => {
      if (pairs.has(n) || prop.placement !== 'moves' || prop.piece || prop.keys.length < 2 || !thingItself(p, prop) || !inSet(prop.keys[0]!.x, prop.keys[0]!.y)) return prop;
      const at = free.findIndex(({ l }) => l.prop.sprite === prop.sprite);
      if (at === -1) return prop;
      const { l, i } = free[at]!;
      const off = setOffFrom(prop, { x: l.x, y: l.y, height: l.prop.height, scale: l.scale, flip: l.flip });
      if (o.rests && !o.rests(off)) return prop;
      free.splice(at, 1);
      pairs.set(n, i);
      set.push(nameOf(prop.sprite));
      return off;
    });
    if (set.length) notes.push(`${set.length} vehicle(s) of this place setting off from where its picture has them, at their size there and facing the way they faced: ${set.join(', ')} (KI-803)`);
  }
  if (straight || away) {
    const paired = new Set(pairs.values());
    // The thing itself staged elsewhere: its picture in a thought bubble is not it (KI-805), nor one someone brought on (KI-809).
    const staged = (sprite: string) => p.props.some((prop, n) => prop.sprite === sprite && !pairs.has(n) && thingItself(p, prop) && (big(sprite) || !brought(p, prop)));
    const room = RENDER_LIMITS.stage.maxProps - props.length;
    const ids = new Set(props.map((x) => x.id));
    // Appended after the shot's own props (whose order is kept: a place remembers its objects by their order, keepInPlace).
    const own = props.filter((x) => x.attachTo === undefined);
    const behind = own.length ? Math.min(...own.map((x) => x.zIndex)) - 1 : Infinity;
    const free = left.flatMap((l, i) => (!paired.has(i) && !l.prop.piece && !staged(l.prop.sprite) && (!away || (stillThere(l.prop.sprite, away) && !aloftAt(l.prop, l.y))) ? [{ l, i }] : []));
    // When each is taken up (KI-809), by drawing: each taker the copy nearest them. Taken up at the cut it is not carried
    // on; later, it is where it was until then. One hanging in the air that anyone takes up is gone.
    const takenAt = new Map<number, number | null>();
    for (const sprite of new Set(free.map(({ l }) => l.prop.sprite))) {
      const copies = free.filter(({ l }) => l.prop.sprite === sprite);
      const times = takenTimes(
        copies.map(({ l }) => l),
        takersFor(sprite),
      );
      copies.forEach(({ l, i }, k) => takenAt.set(i, times[k] !== null && aloftAt(l.prop, l.y) ? 0 : times[k]!));
    }
    const carried = free
      .filter(({ i }) => (takenAt.get(i) ?? TAKE_SEEN_MS) >= TAKE_SEEN_MS)
      .map(({ l, i }): StageProp => {
        if (aloftAt(l.prop, l.y)) return { ...hangingOn(l.prop, l, 'kept'), zIndex: drawnAt(l, own, behind, o.aspect) };
        // It faces the way it faced at the last shot's end (a landed aircraft that had turned round stays turned).
        const { landing: _landing, attachTo: _attachTo, flight: _flight, flip: _flip, turns: _turns, ...rest } = l.prop;
        const at = { atMs: 0, x: l.x, y: l.y, rotation: l.rotation, ...(l.scale !== 1 ? { scale: l.scale } : {}) };
        // Taken up (KI-809): in their hands from then, drawn at no size.
        const t = takenAt.get(i) ?? null;
        const keys = t === null ? [at] : [at, ...(t - 1 > 0 ? [{ ...at, atMs: t - 1 }] : []), { ...at, atMs: t, scale: 0 }];
        return { ...rest, id: 'kept', keys, arc: 0, placement: 'rests', ...(l.flip ? { flip: true } : {}), zIndex: drawnAt(l, own, behind, o.aspect) };
      })
      .filter((x) => !o.rests || o.rests(x))
      .slice(0, Math.max(0, room))
      .map((x): StageProp => {
        let k = 1;
        while (ids.has(`kept${k}`)) k++;
        ids.add(`kept${k}`);
        return { ...x, id: `kept${k}` };
      });
    if (carried.length) {
      props.push(...carried);
      notes.push(
        away?.only
          ? `${carried.length} vehicle(s) of this place standing here still, where its last shot left them: ${carried.map((x) => nameOf(x.sprite)).join(', ')} (KI-803)`
          : away
          ? `${carried.length} object(s) left here when the story cut away still here where they were: ${carried.map((x) => nameOf(x.sprite)).join(', ')} (KI-797)`
          : `${carried.length} object(s) left here by the shot before carried on where they were: ${carried.map((x) => nameOf(x.sprite)).join(', ')} (KI-766)`,
      );
      const until = carried.flatMap((x) => {
        const end = x.keys[x.keys.length - 1]!;
        return x.keys.length > 1 && end.scale === 0 ? [`${nameOf(x.sprite)} until ${end.atMs} ms`] : [];
      });
      if (until.length) notes.push(`${until.length} of them where they were until someone takes them up: ${until.join(', ')} (KI-809)`);
    }
  }
  return notes.length ? { params: { ...p, props }, notes } : { params: p, notes };
}
