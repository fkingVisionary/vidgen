import { RENDER_LIMITS, type RenderStageParams, type StageProp } from '@docengine/core';
import { FLIGHT_MOTION, STAGE_MOTION, poseIndexAt, propAt, propMirroredAt } from '@docengine/render';
import type { SpriteAspect } from './motion.ts';
import { aloftAt, hangingOn } from './flight.ts';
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
 * - Neither where someone in the shot is drawn holding the object (a pose named for it: carrying the boxes, setting them
 *   down, offering the tray): it comes on when they put it down. Someone who comes on already holding one brings their
 *   own (the robbers' empty sacks), as does someone who was holding one when the last shot ended: the one left stays.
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

/** The words of a name that can name a thing. A prop's name loses where it lies and what it lacks ("on the table", "no brand logo"). */
function thingWords(name: string, prop: boolean): string[] {
  const what = prop ? name.split(/-(?:on|at|in|under|by|beside|with|no|without)-/)[0]! : name;
  return what.split(/[^a-z]+/).filter((w) => w.length >= 3 && !DESCRIBING.has(w));
}

/** Two words for the same thing: one is the other with at most two more letters (box and boxes, phone and phones). */
const sameThing = (a: string, b: string) => {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  return l.startsWith(s) && l.length - s.length <= 2;
};

/** Whether a pose's drawing is named for the thing (`thing`: a prop's thing words). */
const holding = (pose: string, thing: readonly string[]) => thingWords(nameOf(pose), false).some((w) => thing.some((t) => sameThing(w, t)));

/** The drawing a person is drawn from: their poses' folder. */
const drawingOf = (a: RenderStageParams['actors'][number]) => a.poses[0]!.sprite.split('/').slice(-2, -1)[0] ?? '';

/**
 * Whether someone in the new shot has the object a place's last shot left in it in their hands at some time (a pose
 * named for one like it): not one who comes on after the cut already holding one (the robbers tumbling in with their
 * empty sacks), nor one already here of a drawing someone was holding one of when the last shot ended (theirs, still in
 * their hands). Someone here at the cut who takes one up (the officer offering the tray 1.6 s in) has the one left.
 */
export function taken(p: Pick<RenderStageParams, 'actors'>, last: { params: Pick<RenderStageParams, 'actors'>; sceneMs: number }, sprite: string): boolean {
  const thing = thingWords(nameOf(sprite), true);
  if (!thing.length) return false;
  const end = Math.max(0, last.sceneMs - 1);
  const had = new Set(
    last.params.actors
      .filter((a) => (a.enter.from === 'here' || a.enter.atMs <= end) && (!a.exit || a.exit.atMs > end) && holding(a.poses[poseIndexAt(a.poses, end)]!.sprite, thing))
      .map(drawingOf),
  );
  return p.actors.some((a) => {
    if (!heldBetween({ actors: [a] }, sprite, 0, Infinity)) return false;
    const own = a.enter.from === 'here' ? had.has(drawingOf(a)) : holding(a.poses[poseIndexAt(a.poses, a.enter.atMs)]!.sprite, thing);
    return !own;
  });
}

/**
 * Whether someone on the stage at some time from `fromMs` until `toMs` is drawn in a pose named for an object of this
 * drawing (carrying two boxes, setting the boxes down, offering the tray): the object is in their hands then.
 */
export function heldBetween(p: Pick<RenderStageParams, 'actors'>, sprite: string, fromMs: number, toMs: number): boolean {
  const thing = thingWords(nameOf(sprite), true);
  if (!thing.length) return false;
  return p.actors.some((a) => {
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
 * machine).
 */
export interface Away {
  between: readonly Pick<RenderStageParams, 'actors' | 'props'>[];
  stood: boolean;
  held: boolean;
  large?: ((sprite: string) => boolean) | undefined;
}

/**
 * Whether an object left in a place is still there after a cutaway (KI-797). Not one the story showed elsewhere
 * meanwhile (a prop of its drawing staged in a shot between, or someone there drawn holding one like it): it was
 * taken. Otherwise it is where it was left when no one could have walked off with it unseen: no one stood in the place
 * when the story left (the boxes alone at the door), or someone who did is there again at the cut (the scene goes on),
 * or it is a large object (the helicopter on the roof while its crew is inside: a vehicle that leaves is shown leaving).
 * Where the people who stood by it have gone and it could be carried, the new shot decides.
 */
export function stillThere(sprite: string, away: Away): boolean {
  if (away.between.some((s) => s.props.some((x) => x.sprite === sprite) || heldBetween(s, sprite, 0, Infinity))) return false;
  return !away.stood || away.held || !!away.large?.(sprite);
}

/** Whether a point lies in a shape that only comes on later in the shot (a thought bubble springing open): what is in it comes with it. */
const inLaterShape = (p: Pick<RenderStageParams, 'shapes'>, x: number, y: number) => p.shapes.some((sh) => sh.atMs > 0 && Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2);

/** Whether a point lies in a shape on the stage at a moment (a thought bubble still open): what is in it is the shape's picture. */
const inShapeAt = (p: Pick<RenderStageParams, 'shapes'>, x: number, y: number, ms: number) =>
  p.shapes.some((sh) => sh.atMs <= ms && (sh.untilMs === undefined || sh.untilMs > ms) && Math.abs(x - sh.x) <= sh.w / 2 && Math.abs(y - sh.y) <= sh.h / 2);

/** A prop drawn smaller than this is going, not left (the captions' check does not count it on screen either). */
const SEEN_SCALE = 0.2;

/** Inside the set's picture (a prop thrown in from outside the frame is not seen until it comes in). */
const inSet = (x: number, y: number) => x > 0 && x < 1 && y > 0 && y < 1;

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
 * in from outside the frame (nothing is seen until it comes in).
 */
export function propsFolded(p: RenderStageParams): { params: RenderStageParams; folded: number } {
  let folded = 0;
  const props = p.props.map((prop) => {
    const first = prop.keys[0]!;
    if (first.atMs <= 0 || first.atMs >= PROP_OPENING_MS || prop.attachTo !== undefined || !inSet(first.x, first.y)) return prop;
    if (inLaterShape(p, first.x, first.y) || heldBetween(p, prop.sprite, 0, first.atMs)) return prop;
    folded++;
    return fromTheStart(prop);
  });
  return folded ? { params: { ...p, props }, folded } : { params: p, folded };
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
 *   frame, however late its first key (render 4's boxes at the hangar door came back 2.8 s into one shot), unless
 *   someone is drawn holding it until then or it comes with a shape.
 * - At a straight cut, an object the new shot does not stage at all is carried on where it was left, from the first
 *   frame to the last (`kept1`, `kept2`…), unless someone in the shot takes it up (taken: they have it in their hands),
 *   or the shot stages one like it elsewhere (it may have been moved: the new shot decides), or it would not rest
 *   there. A part of the set (`piece`) is not carried: it is drawn over whoever stands behind it, and the new shot did
 *   not stage anyone there. Carried on, it is drawn behind the shot's own props, or in front of those much larger
 *   set down over it (drawnAt). A thing left hanging in the air (KI-802: a helicopter over the yard) hangs on where
 *   it was; one that landed stands where it landed, as any object left.
 * - After a short cutaway (`away`), the same for each object still there (stillThere); what was in the air then may
 *   have flown on, and is the new shot's to stage.
 */
export function objectsKept(
  p: RenderStageParams,
  last: { params: RenderStageParams; sceneMs: number } | null | undefined,
  straight: boolean,
  o: { rests?: (prop: StageProp) => boolean; aspect?: SpriteAspect; away?: Away | undefined } = {},
): { params: RenderStageParams; notes: string[] } {
  if (!last || isInsertCard(p)) return { params: p, notes: [] };
  const left = objectsLeft(last.params, last.sceneMs);
  if (!left.length) return { params: p, notes: [] };
  const pairs = matched(left, p.props);
  const opened: number[] = [];
  const props = p.props.map((prop, n) => {
    const first = prop.keys[0]!;
    if (!pairs.has(n) || first.atMs <= 0 || inLaterShape(p, first.x, first.y) || heldBetween(p, prop.sprite, 0, first.atMs)) return prop;
    opened.push(first.atMs);
    return fromTheStart(prop);
  });
  const notes: string[] = [];
  if (opened.length) notes.push(`${opened.length} object(s) where the last shot of this place left them, there from the first frame rather than coming on ${opened.join(', ')} ms in (KI-766)`);
  const away = straight ? null : (o.away ?? null);
  if (straight || away) {
    const paired = new Set(pairs.values());
    const staged = (sprite: string) => p.props.some((prop, n) => prop.sprite === sprite && !pairs.has(n));
    const room = RENDER_LIMITS.stage.maxProps - props.length;
    const ids = new Set(props.map((x) => x.id));
    // Appended after the shot's own props (whose order is kept: a place remembers its objects by their order, keepInPlace).
    const own = props.filter((x) => x.attachTo === undefined);
    const behind = own.length ? Math.min(...own.map((x) => x.zIndex)) - 1 : Infinity;
    const carried = left
      .filter((l, i) => !paired.has(i) && !l.prop.piece && !staged(l.prop.sprite) && !taken(p, last, l.prop.sprite) && (!away || (stillThere(l.prop.sprite, away) && !aloftAt(l.prop, l.y))))
      .map((l): StageProp => {
        if (aloftAt(l.prop, l.y)) return { ...hangingOn(l.prop, l, 'kept'), zIndex: drawnAt(l, own, behind, o.aspect) };
        // It faces the way it faced at the last shot's end (a landed aircraft that had turned round stays turned).
        const { landing: _landing, attachTo: _attachTo, flight: _flight, flip: _flip, turns: _turns, ...rest } = l.prop;
        const keys = [{ atMs: 0, x: l.x, y: l.y, rotation: l.rotation, ...(l.scale !== 1 ? { scale: l.scale } : {}) }];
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
        away
          ? `${carried.length} object(s) left here when the story cut away still here where they were: ${carried.map((x) => nameOf(x.sprite)).join(', ')} (KI-797)`
          : `${carried.length} object(s) left here by the shot before carried on where they were: ${carried.map((x) => nameOf(x.sprite)).join(', ')} (KI-766)`,
      );
    }
  }
  return notes.length ? { params: { ...p, props }, notes } : { params: p, notes };
}
