import { RENDER_LIMITS, RenderStageParams, type NarratorBox, type StageActor, type StageProp, type StageShape } from '@docengine/core';
import { propAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { captionHits, clearCaptionBand } from './captions.ts';
import { OBJECT_SIZE_SEEN, continuityFlags, type ContinuityScene } from './continuity.ts';
import { openingsFolded } from './framing.ts';
import type { PlannedScene } from './plan.ts';
import { PROP_OPENING_MS, TAKE_SEEN_MS, brought, heldBetween, isKept, keepingTheirs, objectsBefore, objectsKept, objectsLeft, ownAtCut, propsFolded, restedWhereBuilt, restingBefore, stillThere, takenTimes, takersOf, turnedTo, type Away } from './prop-cuts.ts';

/**
 * KI-776 and KI-766: props at a cut. Story 1's render 4 keyed 58 of its 63 props on their shot's first word, so each
 * popped in 26 to 385 ms after the cut, and staged each shot's props on its own, so an object left in a room was gone in
 * the next shot of it (the decoy boxes at the hangar door, the robbers' helicopter and the sledgehammer's bag on the
 * roof): the continuity check found 33 objects vanishing at its cuts within one place.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const BOXES = 'cast/props/decoy-plastic-box.png';
const SACK = 'cast/props/sack-of-cash.png';
const TRAY = 'cast/props/gripen-tray.png';
const HELI = 'cast/props/helicopter.png';
const OFFICE = 'cast/sets/set-office.png';
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: sprite(who) }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
/** A prop resting on the floor line (FLOOR_Y 0.95), keyed at `atMs`. */
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [{ atMs, x, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
const shape = (id: string, kind: StageShape['kind'], x: number, y: number, atMs = 0, o: Partial<StageShape> = {}): StageShape => ({ id, kind, x, y, w: 0.3, h: 0.3, atMs, rotationKeys: [], zIndex: 5, ...o });
const scene = (actors: StageActor[], props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
/** Each shot's length. */
const MS = 4000;
const last = (p: RenderStageParams) => ({ params: p, sceneMs: MS });
const ids = (p: RenderStageParams) => p.props.map((x) => x.id);

describe("a shot's props open with it (KI-776)", () => {
  it(`a prop keyed within ${PROP_OPENING_MS} ms of the start is there from the first frame, where that key has it`, () => {
    const moving = prop('p2', BOXES, 0.6, 200, { keys: [{ atMs: 200, x: 0.6, y: 0.9, rotation: 0 }, { atMs: 1500, x: 0.7, y: 0.9, rotation: 0 }], placement: 'moves' });
    const p = scene([], [prop('p1', BOXES, 0.3, 200), moving]);
    expect(propAt(p.props[0]!, 0)).toBeNull();
    const r = propsFolded(p);
    expect(r.folded).toBe(2);
    expect(r.params.props[0]!.keys).toEqual([{ atMs: 0, x: 0.3, y: 0.9, rotation: 0 }]);
    expect(propAt(r.params.props[0]!, 0)).not.toBeNull();
    // One that moves on waits at its first key until then.
    expect(r.params.props[1]!.keys.map((k) => [k.atMs, k.x])).toEqual([
      [0, 0.6],
      [200, 0.6],
      [1500, 0.7],
    ]);
    expect(openingsFolded(p).notes).toEqual([`2 prop(s) there from the first frame: a first key within ${PROP_OPENING_MS} ms of the start made them pop in a few frames after the cut (KI-776)`]);
    expect(RenderStageParams.safeParse(openingsFolded(p).params).success).toBe(true);
  });

  it('not one keyed at a beat of the shot, thrown in from outside the frame, riding a shape, in a bubble that opens later, or held until it is set down', () => {
    const p = scene(
      [actor('t1', 'bomb-technician', 0.2, { poses: [{ atMs: 0, sprite: sprite('bomb-technician', 'carrying-two-boxes') }, { atMs: 300, sprite: sprite('bomb-technician', 'crouch-setting-boxes-down') }] })],
      [
        prop('beat', SACK, 0.3, PROP_OPENING_MS),
        prop('thrown', SACK, -0.1, 100, { keys: [{ atMs: 100, x: -0.1, y: 0.5, rotation: 0 }, { atMs: 900, x: 0.4, y: 0.9, rotation: 0 }], placement: 'moves' }),
        prop('riding', SACK, 0.5, 100, { attachTo: 's1' }),
        prop('thought', TRAY, 0.8, 100, { keys: [{ atMs: 100, x: 0.8, y: 0.3, rotation: 0 }] }),
        prop('set-down', BOXES, 0.25, 300),
      ],
      { shapes: [shape('s1', 'rect', 0.5, 0.9), shape('b1', 'bubble', 0.8, 0.3, 1000)] },
    );
    const r = propsFolded(p);
    expect(r).toEqual({ params: p, folded: 0 });
  });
});

describe('what a shot leaves in its place (KI-766)', () => {
  it('every prop there at its last moment inside the picture: not one thrown out, riding a shape, in a bubble still open, or shrunk away', () => {
    const p = scene(
      [],
      [
        prop('p1', BOXES, 0.3),
        prop('out', BOXES, 0.5, 0, { keys: [{ atMs: 0, x: 0.5, y: 0.9, rotation: 0 }, { atMs: 2000, x: 1.3, y: 0.9, rotation: 0 }], placement: 'moves' }),
        prop('riding', SACK, 0.5, 0, { attachTo: 's1' }),
        prop('thought', TRAY, 0.8, 0, { keys: [{ atMs: 0, x: 0.8, y: 0.3, rotation: 0 }] }),
        prop('gone', SACK, 0.2, 0, { keys: [{ atMs: 0, x: 0.2, y: 0.9, rotation: 0 }, { atMs: 3000, x: 0.2, y: 0.9, rotation: 0, scale: 0 }] }),
      ],
      { shapes: [shape('s1', 'rect', 0.5, 0.9), shape('b1', 'bubble', 0.8, 0.3, 500)] },
    );
    expect(objectsLeft(p, MS).map((l) => [l.prop.id, l.x, l.y])).toEqual([['p1', 0.3, 0.9]]);
    // An insert card is not the place.
    const card = RenderStageParams.parse({ set: { colour: '#ffffff', pattern: 'sunburst' }, actors: [], props: [prop('p1', TRAY, 0.5)], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
    expect(objectsLeft(card, MS)).toEqual([]);
  });
});

describe('the objects a place was left with, in its next shot (KI-766)', () => {
  it('a prop where an object of its drawing was left is that object, there from the first frame however late its first key', () => {
    const before = scene([], [prop('p1', BOXES, 0.4), prop('p2', BOXES, 0.46)]);
    const p = scene([], [prop('p1', BOXES, 0.42, 2826)]);
    const r = objectsKept(p, last(before), true);
    expect(r.params.props[0]!.keys).toEqual([{ atMs: 0, x: 0.42, y: 0.9, rotation: 0 }]);
    // The other box, which this shot does not stage, is carried on where it was left.
    expect(r.params.props.map((x) => [x.id, x.keys[0]!.x])).toEqual([
      ['p1', 0.42],
      ['kept1', 0.46],
    ]);
    expect(r.notes).toEqual([
      '1 object(s) where the last shot of this place left them, there from the first frame rather than coming on 2826 ms in (KI-766)',
      '1 object(s) left here by the shot before carried on where they were: decoy-plastic-box (KI-766)',
    ]);
    // Not where someone is drawn holding it until then: they set it down then.
    const settingDown = scene([actor('t1', 'bomb-technician', 0.3, { poses: [{ atMs: 0, sprite: sprite('bomb-technician', 'crouch-setting-cracked-boxes') }] })], [prop('p1', BOXES, 0.42, 2826)]);
    expect(objectsKept(settingDown, last(before), false)).toEqual({ params: settingDown, notes: [] });
  });

  it('at a straight cut, an object the shot does not stage is carried on where it was, from the first frame, behind the shot’s own props', () => {
    const before = scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.85)]);
    const p = scene([], [prop('p1', TRAY, 0.3)]);
    const r = objectsKept(p, last(before), true);
    expect(ids(r.params)).toEqual(['p1', 'kept1', 'kept2']);
    expect(r.params.props[1]).toEqual({ id: 'kept1', sprite: BOXES, height: 0.1, keys: [{ atMs: 0, x: 0.7, y: 0.9, rotation: 0 }], arc: 0, zIndex: 8, placement: 'rests' });
    expect(r.params.props.map(isKept)).toEqual([false, true, true]);
    expect(r.notes).toEqual(['2 object(s) left here by the shot before carried on where they were: decoy-plastic-box, sack-of-cash (KI-766)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // With nothing of its own on the stage, each keeps its place in the draw order.
    expect(objectsKept(scene([], []), last(before), true).params.props.map((x) => x.zIndex)).toEqual([9, 9]);
  });

  it('in front of a much larger prop of the shot’s set down over it, behind a smaller one, and never in front of the people', () => {
    const CANNON = 'cast/props/water-cannon.png';
    const BAG = 'cast/props/long-canvas-bag.png';
    const aspect = (s: string) => (s === CANNON ? 1.4 : s === HELI ? 2 : 1);
    // Render 4's water cannon, wheeled up to where the decoy boxes were left: the boxes are still there, in front of it.
    const boxes = scene([], [prop('p1', BOXES, 0.66, 0, { height: 0.066 }), prop('p2', BOXES, 0.9, 0, { height: 0.066 })]);
    const cannon = scene([], [prop('p1', CANNON, 0.65, 0, { height: 0.275, keys: [{ atMs: 0, x: 0.65, y: 0.81, rotation: 0 }] })]);
    const r = objectsKept(cannon, last(boxes), true, { aspect });
    expect(r.params.props.map((x) => [x.id, x.zIndex])).toEqual([
      ['p1', 9],
      ['kept1', 9],
      ['kept2', 8],
    ]);
    // Without the pictures' shapes each is taken as about as wide as tall (as the captions' check takes it): the same.
    expect(objectsKept(cannon, last(boxes), true).params.props.map((x) => x.zIndex)).toEqual([9, 9, 8]);
    // The helicopter left on the roof stays behind the bag set down in front of it.
    const roof = scene([], [prop('p1', HELI, 0.8, 0, { height: 0.6, keys: [{ atMs: 0, x: 0.8, y: 0.62, rotation: 0 }] })]);
    const bag = scene([], [prop('p1', BAG, 0.72, 0, { height: 0.08 })]);
    expect(objectsKept(bag, last(roof), true, { aspect }).params.props.map((x) => [x.id, x.zIndex])).toEqual([
      ['p1', 9],
      ['kept1', 8],
    ]);
    // A prop of the shot's drawn in front of the people (thrown, z 30) puts nothing left there in front of them too.
    const thrown = scene([], [prop('p1', CANNON, 0.65, 0, { height: 0.275, zIndex: 30, keys: [{ atMs: 0, x: 0.65, y: 0.81, rotation: 0 }] })]);
    expect(objectsKept(thrown, last(boxes), true, { aspect }).params.props.filter(isKept).map((x) => x.zIndex)).toEqual([9, 9]);
  });

  it('not after a cutaway, nor one the shot stages elsewhere (it decides), a part of the set, one that would not rest there, or past the props a stage holds', () => {
    const before = scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.85), prop('p3', TRAY, 0.5, 0, { piece: true })]);
    expect(objectsKept(scene([], []), last(before), false).params.props).toEqual([]);
    expect(ids(objectsKept(scene([], [prop('p1', BOXES, 0.2)]), last(before), true).params)).toEqual(['p1', 'kept1']);
    expect(objectsKept(scene([], [prop('p1', BOXES, 0.2)]), last(before), true).params.props[1]!.sprite).toBe(SACK);
    expect(objectsKept(scene([], []), last(before), true, { rests: (x) => x.sprite !== SACK }).params.props.map((x) => x.sprite)).toEqual([BOXES]);
    const full = scene([], Array.from({ length: RENDER_LIMITS.stage.maxProps - 1 }, (_, i) => prop(`p${i + 1}`, TRAY, 0.04 * (i + 1))));
    expect(objectsKept(full, last(before), true).params.props.filter(isKept).map((x) => x.sprite)).toEqual([BOXES]);
  });

  /** Each prop's id and keys as [atMs, x, scale]. */
  const timed = (p: RenderStageParams) => p.props.map((x) => [x.id, x.keys.map((k) => [k.atMs, k.x, k.scale ?? 1])]);

  it('one someone in the shot takes up is where it was until they take it up (KI-809); one someone comes on with, or still has, is theirs', () => {
    const tray = scene([actor('o1', 'air-force-officer', 0.6, { poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'shrug') }] })], [prop('p1', TRAY, 0.75)]);
    // Render 4's officer, there at the cut, offers the tray 1.6 s in: it is where it was until then, then in his hands
    // (drawn at no size, from one frame to the next).
    const offersAt = (ms: number) =>
      scene([actor('o1', 'air-force-officer', 0.6, { enter: { atMs: 0, from: 'here' }, poses: ms > 0 ? [{ atMs: 0, sprite: sprite('air-force-officer', 'shrug') }, { atMs: ms, sprite: sprite('air-force-officer', 'offering-tray') }] : [{ atMs: 0, sprite: sprite('air-force-officer', 'offering-tray') }] })], []);
    const offered = objectsKept(offersAt(1560), last(tray), true);
    expect(timed(offered.params)).toEqual([
      [
        'kept1',
        [
          [0, 0.75, 1],
          [1559, 0.75, 1],
          [1560, 0.75, 0],
        ],
      ],
    ]);
    expect(offered.notes).toEqual(['1 object(s) left here by the shot before carried on where they were: gripen-tray (KI-766)', '1 of them where they were until someone takes them up: gripen-tray until 1560 ms (KI-809)']);
    expect(RenderStageParams.safeParse(offered.params).success).toBe(true);
    expect(propAt(offered.params.props[0]!, 1559, 'calm')!.scale).toBe(1);
    expect(propAt(offered.params.props[0]!, 1560, 'calm')!.scale).toBe(0);
    expect(heldBetween(offersAt(1560), TRAY, 0, 1000)).toBe(false);
    expect(heldBetween(offersAt(1560), TRAY, 0, Infinity)).toBe(true);
    expect(takersOf(offersAt(1560), last(tray), TRAY)).toEqual([{ id: 'o1', atMs: 1560, x: 0.6, all: false }]);
    // In his hands at the cut (or as good as: seen for less, it would flash), it went with him.
    expect(objectsKept(offersAt(0), last(tray), true).params.props).toEqual([]);
    expect(objectsKept(offersAt(TAKE_SEEN_MS - 1), last(tray), true).params.props).toEqual([]);
    expect(objectsKept(offersAt(TAKE_SEEN_MS), last(tray), true).params.props.map((x) => x.keys.map((k) => [k.atMs, k.scale ?? 1]))).toEqual([
      [
        [0, 1],
        [TAKE_SEEN_MS - 1, 1],
        [TAKE_SEEN_MS, 0],
      ],
    ]);
    const sacks = scene([], [prop('p1', SACK, 0.8)]);
    // Render 4's robbers tumble in with their empty sacks: the sack of cash stays where it was, all shot.
    const tumbling = scene([actor('r1', 'masked-man', 0.4, { enter: { atMs: 760, from: 'right' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 760, sprite: sprite('masked-man', 'tumbling-in-with-sack') }] })], []);
    expect(timed(objectsKept(tumbling, last(sacks), true).params)).toEqual([['kept1', [[0, 0.8, 1]]]]);
    expect(takersOf(tumbling, last(sacks), SACK)).toEqual([]);
    // Someone who comes on empty-handed and then holds one picks it up then.
    const picks = scene([actor('r1', 'masked-man', 0.4, { enter: { atMs: 500, from: 'none' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 1500, sprite: sprite('masked-man', 'picking-up-sack') }] })], []);
    expect(timed(objectsKept(picks, last(sacks), true).params)).toEqual([
      [
        'kept1',
        [
          [0, 0.8, 1],
          [1499, 0.8, 1],
          [1500, 0.8, 0],
        ],
      ],
    ]);
    // Someone who leaves before they would take it up does not.
    const leaves = scene([actor('r1', 'masked-man', 0.4, { enter: { atMs: 0, from: 'here' }, exit: { atMs: 1200, to: 'left' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 1500, sprite: sprite('masked-man', 'picking-up-sack') }] })], []);
    expect(timed(objectsKept(leaves, last(sacks), true).params)).toEqual([['kept1', [[0, 0.8, 1]]]]);
    // Someone here who was holding one when the last shot ended still has theirs.
    const craning = (o: Partial<StageActor> = {}) => actor('r1', 'masked-man', 0.4, { poses: [{ atMs: 0, sprite: sprite('masked-man', 'crane-up-open-sack') }], ...o });
    const holdingOne = scene([craning()], [prop('p1', SACK, 0.8)]);
    expect(timed(objectsKept(scene([craning({ enter: { atMs: 0, from: 'here' } })], []), last(holdingOne), true).params)).toEqual([['kept1', [[0, 0.8, 1]]]]);
    // A look at the table is not a sack.
    expect(heldBetween(scene([actor('r1', 'masked-man', 0.4, { poses: [{ atMs: 0, sprite: sprite('masked-man', 'look-down-at-table') }] })], []), SACK, 0, Infinity)).toBe(false);
  });

  it('copies: each who takes one up takes the one nearest them, the earliest first; a pose named for more than one takes them all (KI-809)', () => {
    const two = scene([], [prop('p1', SACK, 0.3), prop('p2', SACK, 0.8)]);
    const picker = (id: string, x: number, at: number, pose = 'picking-up-sack') => actor(id, 'masked-man', x, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: at, sprite: sprite('masked-man', pose) }] });
    const ends = (actors: StageActor[]) => objectsKept(scene(actors, []), last(two), true).params.props.map((x) => [x.id, x.keys[0]!.x, x.keys[x.keys.length - 1]!.atMs, x.keys[x.keys.length - 1]!.scale ?? 1]);
    expect(ends([picker('r1', 0.7, 1500)])).toEqual([
      ['kept1', 0.3, 0, 1],
      ['kept2', 0.8, 1500, 0],
    ]);
    expect(ends([picker('r2', 0.2, 2500), picker('r1', 0.7, 1500)])).toEqual([
      ['kept1', 0.3, 2500, 0],
      ['kept2', 0.8, 1500, 0],
    ]);
    // The first to take one up takes the one nearest them, though it is nearer the next.
    expect(ends([picker('r1', 0.4, 1500), picker('r2', 0.35, 2500)])).toEqual([
      ['kept1', 0.3, 1500, 0],
      ['kept2', 0.8, 2500, 0],
    ]);
    // In time order whatever order the shot lists them in.
    expect(ends([picker('r2', 0.35, 2500), picker('r1', 0.4, 1500)])).toEqual([
      ['kept1', 0.3, 1500, 0],
      ['kept2', 0.8, 2500, 0],
    ]);
    // Lifting the sacks: both.
    expect(ends([picker('r1', 0.5, 1500, 'lifting-the-sacks')])).toEqual([
      ['kept1', 0.3, 1500, 0],
      ['kept2', 0.8, 1500, 0],
    ]);
    expect(takersOf(scene([picker('r1', 0.5, 1500, 'lifting-the-sacks')], []), last(two), SACK)).toEqual([{ id: 'r1', atMs: 1500, x: 0.5, all: true }]);
    // takenTimes alone: no one; more takers than copies; one who takes all after one who took one.
    const at = (id: string, atMs: number, x: number, all = false) => ({ id, atMs, x, all });
    expect(takenTimes([{ x: 0.3 }, { x: 0.8 }], [])).toEqual([null, null]);
    expect(takenTimes([{ x: 0.3 }, { x: 0.8 }], [at('a', 100, 0.9), at('b', 200, 0.9), at('c', 300, 0.9)])).toEqual([200, 100]);
    expect(takenTimes([{ x: 0.3 }, { x: 0.8 }, { x: 0.5 }], [at('a', 100, 0.9), at('b', 200, 0, true)])).toEqual([200, 100, 200]);
    // One hanging in the air that someone takes up is gone with them from the cut; no one taking it, it hangs on.
    const KITE = 'cast/props/kite.png';
    const flying = scene([], [prop('p1', KITE, 0.6, 0, { placement: 'flies', landing: 'none', flight: { bob: 0.03 }, keys: [{ atMs: 0, x: 0.6, y: 0.15, rotation: 0 }] })]);
    expect(objectsKept(scene([picker('r1', 0.5, 1500, 'holding-kite')], []), last(flying), true).params.props).toEqual([]);
    expect(objectsKept(scene([picker('r1', 0.5, 1500)], []), last(flying), true).params.props.map((x) => [x.id, x.placement, x.keys.length])).toEqual([['kept1', 'flies', 1]]);
  });

  it('one the shot sets down where one was left: there until someone takes it up, in their hands until set down; one someone brought on is theirs (KI-809)', () => {
    const tray = scene([], [prop('p1', TRAY, 0.75)]);
    // The officer, here at the cut, takes the tray up 1.6 s in and the shot sets it down where it was 2.5 s in.
    const officer = actor('o1', 'air-force-officer', 0.6, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'shrug') }, { atMs: 1560, sprite: sprite('air-force-officer', 'offering-tray') }, { atMs: 2500, sprite: sprite('air-force-officer', 'shrug') }] });
    const setDown = objectsKept(scene([officer], [prop('p1', TRAY, 0.75, 2500)]), last(tray), true);
    expect(timed(setDown.params)).toEqual([
      [
        'p1',
        [
          [0, 0.75, 1],
          [1559, 0.75, 1],
          [1560, 0.75, 0],
          [2499, 0.75, 0],
          [2500, 0.75, 1],
        ],
      ],
    ]);
    expect(setDown.notes).toEqual(['1 object(s) where the last shot of this place left them until someone takes them up, then in their hands until set down where the shot puts them: gripen-tray (taken up at 1560 ms, set down at 2500 ms) (KI-809)']);
    expect(RenderStageParams.safeParse(setDown.params).success).toBe(true);
    // Taken up at the cut, it is as staged.
    const atCut = actor('o1', 'air-force-officer', 0.6, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'offering-tray') }, { atMs: 2500, sprite: sprite('air-force-officer', 'shrug') }] });
    expect(timed(objectsKept(scene([atCut], [prop('p1', TRAY, 0.75, 2500)]), last(tray), true).params)).toEqual([['p1', [[2500, 0.75, 1]]]]);
    // Someone who comes on with one and sets it down there brought their own: the one left stays where it was.
    const bringing = actor('o2', 'air-force-officer', 0.4, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'offering-tray') }, { atMs: 2500, sprite: sprite('air-force-officer', 'shrug') }] });
    const theirs = prop('p1', TRAY, 0.75, 2500);
    expect(brought(scene([bringing], [theirs]), theirs)).toBe(true);
    expect(brought(scene([officer], [theirs]), theirs)).toBe(false);
    expect(brought(scene([bringing], [prop('p1', TRAY, 0.75)]), prop('p1', TRAY, 0.75))).toBe(false);
    expect(timed(objectsKept(scene([bringing], [theirs]), last(tray), true).params)).toEqual([
      ['p1', [[2500, 0.75, 1]]],
      ['kept1', [[0, 0.75, 1]]],
    ]);
    // Set down elsewhere too: it is not the one left staged elsewhere.
    expect(timed(objectsKept(scene([bringing], [prop('p1', TRAY, 0.3, 2500)]), last(tray), true).params)).toEqual([
      ['p1', [[2500, 0.3, 1]]],
      ['kept1', [[0, 0.75, 1]]],
    ]);
    // One there before they come on is not theirs.
    const late = actor('o2', 'air-force-officer', 0.4, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'offering-tray') }] });
    expect(brought(scene([late], [prop('p1', TRAY, 0.75, 300)]), prop('p1', TRAY, 0.75, 300))).toBe(false);
    // Nor one there as they come on: it is in their hands then.
    expect(brought(scene([bringing], [prop('p1', TRAY, 0.75, 500)]), prop('p1', TRAY, 0.75, 500))).toBe(false);
    // Nor by someone gone by the time they would come on, never in the shot (the schema refuses such a scene: checked on its own).
    const never = actor('o2', 'air-force-officer', 0.4, { enter: { atMs: 500, from: 'left' }, exit: { atMs: 500, to: 'left' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'offering-tray') }, { atMs: 2500, sprite: sprite('air-force-officer', 'shrug') }] });
    expect(brought({ actors: [never] }, theirs)).toBe(false);
    // Two left: the officer takes up the one the shot sets down again, and has no hand for the other.
    const trays = scene([], [prop('p1', TRAY, 0.3), prop('p2', TRAY, 0.75)]);
    expect(timed(objectsKept(scene([officer], [prop('p1', TRAY, 0.75, 2500)]), last(trays), true).params)).toEqual([
      [
        'p1',
        [
          [0, 0.75, 1],
          [1559, 0.75, 1],
          [1560, 0.75, 0],
          [2499, 0.75, 0],
          [2500, 0.75, 1],
        ],
      ],
      ['kept1', [[0, 0.3, 1]]],
    ]);
  });

  it('someone kept on with their own in their hands all along set nothing down: one the shot brings on where one was left is that one, from the first frame (KI-815)', () => {
    const PHONE = 'cast/props/burner-phone.png';
    const robber = (id: string, poses: [number, string][], o: Partial<StageActor> = {}) => actor(id, 'robber', 0.42, { poses: poses.map(([atMs, name]) => ({ atMs, sprite: sprite('robber', name) })), ...o });
    // The last shot ended with the robber holding their phone and a phone on the floor beside them.
    const before = last(scene([robber('r0', [[0, 'base'], [3000, 'offering-phone']])], [prop('p1', PHONE, 0.45)]));
    const here = { enter: { atMs: 0, from: 'here' as const } };
    // Here from the cut with theirs still in their hands all through; the shot brings a phone on where the one left lies, 1.5 s in.
    const keeps = robber('r1', [[0, 'offering-phone']], here);
    const late = prop('p1', PHONE, 0.45, 1500);
    expect([ownAtCut(scene([keeps], [late]), before, PHONE), keepingTheirs(scene([keeps], [late]), before, PHONE, 1500)]).toEqual([new Set(['r1']), new Set(['r1'])]);
    const r = objectsKept(scene([keeps], [late]), before, true);
    expect(timed(r.params)).toEqual([['p1', [[0, 0.45, 1]]]]);
    expect(r.notes).toEqual(['1 object(s) where the last shot of this place left them, there from the first frame rather than coming on 1500 ms in (KI-766)']);
    // Gone with theirs before it comes on: the same.
    expect(keepingTheirs(scene([{ ...keeps, exit: { atMs: 1000, to: 'left' } }], [late]), before, PHONE, 1500)).toEqual(new Set(['r1']));
    // Letting go of it as it comes on, or before: theirs, set down there, as before (KI-809), and the one left carried on.
    for (const at of [1500, 1000]) {
      const setsDown = robber('r1', [[0, 'offering-phone'], [at, 'base']], here);
      expect(keepingTheirs(scene([setsDown], [late]), before, PHONE, 1500)).toEqual(new Set());
      expect(timed(objectsKept(scene([setsDown], [late]), before, true).params)).toEqual([
        ['p1', [[1500, 0.45, 1]]],
        ['kept1', [[0, 0.45, 1]]],
      ]);
    }
    // Not one carrying several: they may set one down and keep the rest.
    expect(keepingTheirs(scene([robber('r1', [[0, 'carrying-the-phones']], here)], [late]), last(scene([robber('r0', [[0, 'carrying-the-phones']])], [prop('p1', PHONE, 0.45)])), PHONE, 1500)).toEqual(new Set());
    // Nor one who had none in their hands as the last shot ended (taken up at the cut, KI-809), nor one who comes on after the cut.
    const empty = last(scene([robber('r0', [[0, 'base']])], [prop('p1', PHONE, 0.45)]));
    expect([ownAtCut(scene([keeps], [late]), empty, PHONE), keepingTheirs(scene([keeps], [late]), empty, PHONE, 1500)]).toEqual([new Set(), new Set()]);
    expect(timed(objectsKept(scene([keeps], [late]), empty, true).params)).toEqual([['p1', [[1500, 0.45, 1]]]]);
    expect(ownAtCut(scene([robber('r1', [[0, 'offering-phone']], { enter: { atMs: 300, from: 'left' } })], [late]), before, PHONE)).toEqual(new Set());
    // Nor where the thing has no name to hold it by.
    expect(ownAtCut(scene([keeps], []), before, 'cast/props/x.png')).toEqual(new Set());
  });
});

describe("a pose's name is read for what is in their hands, not what they point at, look at or stand on (KI-810)", () => {
  const ladder = 'cast/props/long-ladder.png';
  const bag = 'cast/props/long-canvas-bag.png';
  const phone = 'cast/props/burner-phone-domino.png';
  const posed = (pose: string) => scene([actor('a1', 'crew-1', 0.4, { poses: [{ atMs: 0, sprite: sprite('crew-1', pose) }] })], []);
  const holds = (pose: string, what: string) => heldBetween(posed(pose), what, 0, Infinity);

  it("story 1's poses that name a prop: in hand, but not pointing at the sacks nor at the top of the ladder", () => {
    const inHand: [string, string][] = [
      ['bag-over-shoulder-step', bag],
      ['carrying-two-boxes', BOXES],
      ['crane-up-open-sack', SACK],
      ['crouch-placing-boxes', BOXES],
      ['crouch-setting-cracked-boxes', BOXES],
      ['feeding-ladder', ladder],
      ['hauling-sack', SACK],
      ['holding-phone-neutral', phone],
      ['holding-tray-low', TRAY],
      ['holding-tray-up', TRAY],
      ['hop-out-with-bag', bag],
      ['hurrying-with-bag', bag],
      ['kneel-pulling-bag', bag],
      ['offering-tray', TRAY],
      ['on-phone-listening', phone],
      ['on-phone-shrug', phone],
      ['passing-bag-down', bag],
      ['shoving-cash', SACK],
      ['stuffing-sack', SACK],
      ['tapping-domino', phone],
      ['tumbling-in-with-sack', SACK],
      ['walk-carrying-bag', bag],
      ['walking-with-gear-bag', bag],
    ];
    expect(inHand.filter(([pose, what]) => !holds(pose, what))).toEqual([]);
    expect(holds('pointing-at-sacks', SACK)).toBe(false);
    expect(holds('ladder-top-hammer-shoulder', ladder)).toBe(false);
    expect(holds('look-down-at-table', SACK)).toBe(false);
  });

  it('what they look at, point at, stand or sit on, climb, ride or go into is not in their hands; what they have with them is', () => {
    const not: [string, string][] = [
      ['looking-at-box', BOXES],
      ['eyeing-the-sacks', SACK],
      ['watching-helicopter', HELI],
      ['guarding-sacks', SACK],
      ['point-at-tray', TRAY],
      ['sitting-on-box', BOXES],
      ['standing-by-boxes', BOXES],
      ['climbing-ladder', ladder],
      ['climbing-into-helicopter', HELI],
      ['stepping-out-of-helicopter', HELI],
      ['reaching-for-phone', phone],
      ['taking-cash-from-tray', TRAY],
      ['seated-hand-on-tray', TRAY],
      ['standing-on-ladder-holding-sack', ladder],
      ['running-to-helicopter-with-bag', HELI],
    ];
    expect(not.filter(([pose, what]) => holds(pose, what))).toEqual([]);
    const held: [string, string][] = [
      ['standing-on-ladder-holding-sack', SACK],
      ['running-to-helicopter-with-bag', bag],
      ['seated-at-desk-holding-phone', phone],
      ['box-under-arm', BOXES],
      ['handing-sack-to-guard', SACK],
      ['holding-sack-bottom', SACK],
      ['pulling-out-phone', phone],
      ['shrug-tray-in-hand', TRAY],
      ['standing-at-van-grab-bag', bag],
      ['by-the-door-hold-tray', TRAY],
    ];
    expect(held.filter(([pose, what]) => !holds(pose, what))).toEqual([]);
  });

  it('in the scene builder: sacks left are still there all shot while someone comes on and points at them, and the check says nothing', () => {
    const sacks = scene([], [prop('p1', SACK, 0.3), prop('p2', SACK, 0.8)]);
    const pointer = actor('r1', 'masked-man', 0.5, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 1500, sprite: sprite('masked-man', 'pointing-at-sacks') }] });
    const r = objectsKept(scene([pointer], []), last(sacks), true);
    expect(r.params.props.map((x) => [x.id, x.keys.length])).toEqual([
      ['kept1', 1],
      ['kept2', 1],
    ]);
    expect(takersOf(scene([pointer], []), last(sacks), SACK)).toEqual([]);
    const shots = (next: RenderStageParams): ContinuityScene[] => [
      { id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: sacks },
      { id: 'SH002', template: 'stage', startMs: MS, endMs: 2 * MS, params: next },
    ];
    expect(continuityFlags(shots(r.params)).filter((f) => f.detail.includes('sack'))).toEqual([]);
    // Built as before, the sacks went off into the hands of someone only pointing at them: the check now counts it.
    const gone = { ...r.params, props: r.params.props.map((x) => ({ ...x, keys: [...x.keys, { ...x.keys[0]!, atMs: 1499 }, { ...x.keys[0]!, atMs: 1500, scale: 0 }] })) };
    expect(continuityFlags(shots(gone)).filter((f) => f.kind === 'BLINK').map((f) => f.detail)).toEqual([
      "BLINK SH002 object sack-of-cash: goes off at 1500 ms, from one frame to the next, in no one's hands",
      "BLINK SH002 object sack-of-cash: goes off at 1500 ms, from one frame to the next, in no one's hands",
    ]);
    // Holding one while pointing at the rest, they take up only the one nearest them.
    const one = actor('r1', 'masked-man', 0.5, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 1500, sprite: sprite('masked-man', 'holding-sack-pointing-at-sacks') }] });
    expect(takersOf(scene([one], []), last(sacks), SACK).map((t) => [t.atMs, t.all])).toEqual([[1500, false]]);
    expect(objectsKept(scene([one], []), last(sacks), true).params.props.map((x) => [x.id, x.keys[x.keys.length - 1]!.atMs, x.keys[x.keys.length - 1]!.scale ?? 1])).toEqual([
      ['kept1', 1500, 0],
      ['kept2', 0, 1],
    ]);
    // Lifting them instead, they are taken up (both: the pose names more than one).
    const lifter = actor('r1', 'masked-man', 0.5, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 1500, sprite: sprite('masked-man', 'lifting-the-sacks') }] });
    expect(objectsKept(scene([lifter], []), last(sacks), true).params.props.map((x) => [x.id, x.keys[x.keys.length - 1]!.atMs, x.keys[x.keys.length - 1]!.scale ?? 1])).toEqual([
      ['kept1', 1500, 0],
      ['kept2', 1500, 0],
    ]);
  });
});

describe('a pose named for someone turned to a thing (KI-983)', () => {
  it('looking at it, pointing to it, reaching for it, tapping or showing it; not about them, nor someone on it, nor in any other doing', () => {
    for (const pose of ['pointing', 'looking-at-map', 'peering-into-bag', 'tapping', 'reaching-out', 'showing-phone', 'presenting', 'watching-the-helicopter', 'arms-crossed-staring']) expect(turnedTo(sprite('officer', pose)), pose).not.toBeNull();
    for (const pose of ['base', 'holding-phone', 'looking-around', 'looking-back', 'pointing-away', 'climbing-ladder', 'riding-helicopter', 'guarding-door', 'nodding', 'shrug', 'pointed-hat']) expect(turnedTo(sprite('officer', pose)), pose).toBeNull();
  });

  it('names the thing where its words do, after the doing word', () => {
    const names = (pose: string, thing: string) => turnedTo(sprite('officer', pose))!.names(thing);
    expect(names('looking-at-boxes', BOXES)).toBe(true);
    expect(names('pointing-at-sack', SACK)).toBe(true);
    expect(names('pointing', SACK)).toBe(false);
    expect(names('pointing-at-tray', SACK)).toBe(false);
    // The tray is in the hand that does not point.
    expect(names('tray-in-hand-pointing', TRAY)).toBe(false);
    expect(names('pointing-with-tray', TRAY)).toBe(false);
    expect(names('pointing-with-tray-at-boxes', BOXES)).toBe(true);
    // A word of two letters is no thing: "in" is not the ink.
    expect(names('peering-in', 'cast/props/ink-bottle.png')).toBe(false);
  });

  it('is open only where it names nothing at all: a person, a watch, the sky or a side is a look at that', () => {
    const open = (pose: string) => turnedTo(sprite('officer', pose))!.open;
    const nothing = 'pointing tapping pencil-tapping-down looking-down looking-at-it watching-quietly reaching-out '
      .concat('point-with-report looking-down-holding-phone holding-report-tap');
    const something = 'pointing-at-robber staring-robber looking-at-watch looking-at-camera facing-camera looking-up '
      .concat('looking-up-at-sky pointing-right glance-side looking-behind pointing-with-stick-at-robber ')
      .concat('looking-holding-phone-pointing-at-robber pointing-at-sack');
    for (const pose of nothing.split(' ')) expect(open(pose), pose).toBe(true);
    for (const pose of something.split(' ')) expect(open(pose), pose).toBe(false);
  });
});

describe("a large object is in no one's hands, whatever a pose's name says of it (KI-810)", () => {
  const pilot = () => actor('a1', 'pilot', 0.3, { poses: [{ atMs: 0, sprite: sprite('pilot', 'helicopter-pilot-wave') }] });
  const large = (s: string) => s === HELI;
  const heli = (id: string, atMs: number) => prop(id, HELI, 0.6, atMs, { height: 0.4 });

  it('a pose named for it is not it in their hands; anything else is read as before', () => {
    const p = scene([pilot()], []);
    expect(heldBetween(p, HELI, 0, Infinity)).toBe(true);
    expect(heldBetween(p, HELI, 0, Infinity, large)).toBe(false);
    const boxes = scene([actor('a1', 'crew-1', 0.3, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'carrying-two-boxes') }] })], []);
    expect(heldBetween(boxes, BOXES, 0, Infinity, large)).toBe(true);
  });

  it(`keyed within ${PROP_OPENING_MS} ms of the start, it is there from the first frame though a pose in the shot is named for it`, () => {
    const p = scene([pilot()], [heli('p1', Math.round(PROP_OPENING_MS / 2))]);
    expect(propsFolded(p).folded).toBe(0);
    expect(propsFolded(p, large).folded).toBe(1);
    expect(openingsFolded(p, large).params.props[0]!.keys[0]!.atMs).toBe(0);
  });

  it('in the scene builder: keyed in its first moments, it is there from the first frame though a pose in the shot is named for it', () => {
    const planned: PlannedScene[] = [
      { id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: MS, template: 'stage', params: scene([pilot()], [heli('p1', Math.round(PROP_OPENING_MS / 2))]), source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] },
    ];
    const build = (o: { large?: { sprites: Set<string>; maxHeight: number } }) =>
      buildScenes({ planned, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 2, ...o });
    const first = (built: ReturnType<typeof buildScenes>) => (built.final[0]!.params as RenderStageParams).props.find((x) => x.id === 'p1')!.keys[0]!.atMs;
    expect(first(build({ large: { sprites: new Set([HELI]), maxHeight: 0.9 } }))).toBe(0);
    expect(first(build({}))).toBe(Math.round(PROP_OPENING_MS / 2));
  });

  it('left in a place, it is where it was from the first frame of the next shot of it, though a pose there is named for it', () => {
    const left = scene([], [heli('p1', 0)]);
    const next = scene([pilot()], [heli('h1', 800)]);
    expect(objectsKept(next, last(left), true).params.props[0]!.keys[0]!.atMs).toBe(800);
    const kept = objectsKept(next, last(left), true, { large });
    expect(kept.params.props[0]!.keys[0]!.atMs).toBe(0);
    expect(kept.notes.join(' ')).toContain('there from the first frame');
  });

  it('the check counts one that comes on in the middle of its shot from one frame to the next, a pose named for it or not', () => {
    const shot: ContinuityScene = { id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: scene([pilot()], [heli('p1', 1000)]) };
    const blinks = (o: Parameters<typeof continuityFlags>[3]) => continuityFlags([shot], undefined, undefined, o).filter((f) => f.kind === 'BLINK');
    expect(blinks({})).toEqual([]);
    expect(blinks({ large }).map((f) => f.detail)).toEqual(['BLINK SH001 object helicopter: comes on at 1000 ms at its size, from one frame to the next']);
  });
});

describe('an object left in a place is still there after a short cutaway, unless something says it went (KI-797)', () => {
  const away = (o: Partial<Away> = {}): Away => ({ between: [], stood: false, held: false, ...o });
  const office = (actors: StageActor[] = [], props: StageProp[] = []) => scene(actors, props, { set: { background: OFFICE, colour: '#ffffff' } });
  const carrying = actor('t1', 'bomb-technician', 0.3, { poses: [{ atMs: 0, sprite: sprite('bomb-technician', 'carrying-two-boxes') }] });

  it('still there: no one stood by it when the story left, or one who did is there again, or it is too large to walk off with', () => {
    expect(stillThere(BOXES, away())).toBe(true);
    expect(stillThere(BOXES, away({ stood: true }))).toBe(false);
    expect(stillThere(BOXES, away({ stood: true, held: true }))).toBe(true);
    const large = (s: string) => s === HELI;
    expect(stillThere(HELI, away({ stood: true, large }))).toBe(true);
    expect(stillThere(BOXES, away({ stood: true, large }))).toBe(false);
  });

  it('not one the story showed elsewhere meanwhile, in the picture or in someone’s hands, however large', () => {
    expect(stillThere(BOXES, away({ between: [office(), office([], [prop('p1', BOXES, 0.3)])] }))).toBe(false);
    expect(stillThere(BOXES, away({ between: [office([carrying])] }))).toBe(false);
    expect(stillThere(HELI, away({ between: [office([], [prop('p1', HELI, 0.5)])], large: () => true }))).toBe(false);
    // Another thing shown meanwhile says nothing of this one.
    expect(stillThere(BOXES, away({ between: [office([], [prop('p1', SACK, 0.3)])] }))).toBe(true);
  });

  it('shown elsewhere is the thing itself in another place: not its insert card, its picture in a thought bubble, nor (a large object) a pose named for it (KI-803)', () => {
    const large = (s: string) => s === HELI;
    // A close look at it on a card says nothing of where it is.
    const card = scene([], [prop('p1', HELI, 0.5, 0, { height: 0.5, keys: [{ atMs: 0, x: 0.5, y: 0.5, rotation: 0 }] })], { set: { colour: '#ffcc00', pattern: 'sunburst' } });
    expect(stillThere(HELI, away({ between: [card], large }))).toBe(true);
    expect(stillThere(BOXES, away({ between: [scene([], [prop('p1', BOXES, 0.5)], { set: { colour: '#ffcc00', pattern: 'sunburst' } })] }))).toBe(true);
    // Someone in the office thinking of it: the bubble's picture, and a thing riding on a shape, are not it.
    const thought = office([actor('n1', 'reporter', 0.3)], [prop('p1', HELI, 0.7, 0, { height: 0.15, keys: [{ atMs: 0, x: 0.7, y: 0.3, rotation: 0 }] })]);
    const thinking = { ...thought, shapes: [shape('b1', 'bubble', 0.7, 0.3)] };
    expect(stillThere(HELI, away({ between: [thinking], large }))).toBe(true);
    expect(stillThere(HELI, away({ between: [thought], large }))).toBe(false);
    const riding = scene([], [prop('p1', HELI, 0.5, 0, { attachTo: 's1' })], { set: { background: OFFICE, colour: '#ffffff' }, shapes: [shape('s1', 'rect', 0.5, 0.9)] });
    expect(stillThere(HELI, away({ between: [riding], large }))).toBe(true);
    // No one holds a helicopter: "carrying the helicopter" in another place has not carried it off (it reads as in hand
    // only where it is not a large object). Pointing at it is not having it in hand at all (KI-810). A box is carried.
    const lifting = actor('c1', 'crew-1', 0.4, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'carrying-helicopter') }] });
    expect(stillThere(HELI, away({ between: [office([lifting])], large }))).toBe(true);
    expect(stillThere(HELI, away({ between: [office([lifting])] }))).toBe(false);
    expect(stillThere(HELI, away({ between: [office([lifting])], only: (s) => s === HELI }))).toBe(true);
    const pointing = actor('c1', 'crew-1', 0.4, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'pointing-at-helicopter') }] });
    expect(stillThere(HELI, away({ between: [office([pointing])] }))).toBe(true);
    expect(stillThere(BOXES, away({ between: [office([carrying])], large }))).toBe(false);
  });

  it('is carried on where it was left, as at a straight cut; one that may have gone is the new shot’s to stage', () => {
    const before = scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.85)]);
    const r = objectsKept(scene([], [prop('p1', TRAY, 0.3)]), last(before), false, { away: away() });
    expect(r.params.props.map((x) => [x.id, x.sprite, x.keys[0]!.atMs, x.keys[0]!.x])).toEqual([
      ['p1', TRAY, 0, 0.3],
      ['kept1', BOXES, 0, 0.7],
      ['kept2', SACK, 0, 0.85],
    ]);
    expect(r.notes).toEqual(['2 object(s) left here when the story cut away still here where they were: decoy-plastic-box, sack-of-cash (KI-797)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Each object answers for itself: the sack was shown elsewhere meanwhile.
    const one = objectsKept(scene([], []), last(before), false, { away: away({ between: [office([], [prop('p1', SACK, 0.3)])] }) });
    expect(one.params.props.map((x) => x.sprite)).toEqual([BOXES]);
    // The people who stood by them have gone: nothing is carried.
    const gone = scene([], []);
    expect(objectsKept(gone, last(before), false, { away: away({ stood: true }) })).toEqual({ params: gone, notes: [] });
    // As at a straight cut: one someone in the shot takes up is there until they do (KI-809); not one the shot stages
    // elsewhere, nor a part of the set.
    const lifts = scene([actor('t1', 'bomb-technician', 0.3, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('bomb-technician') }, { atMs: 1500, sprite: sprite('bomb-technician', 'lifting-the-boxes') }] })], []);
    expect(objectsKept(lifts, last(before), false, { away: away() }).params.props.map((x) => [x.sprite, x.keys[x.keys.length - 1]!.atMs, x.keys[x.keys.length - 1]!.scale ?? 1])).toEqual([
      [BOXES, 1500, 0],
      [SACK, 0, 1],
    ]);
    expect(objectsKept(scene([], [prop('p1', BOXES, 0.2)]), last(before), false, { away: away() }).params.props.map((x) => x.sprite)).toEqual([BOXES, SACK]);
    // A straight cut carries everything, whatever is said of a cutaway.
    expect(ids(objectsKept(scene([], []), last(before), true, { away: away({ stood: true }) }).params)).toEqual(['kept1', 'kept2']);
  });

  it('in the scene builder: the boxes alone at the hangar door are still there after the newsroom; not where the people who stood by them have gone', () => {
    const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const build = (first: RenderStageParams, between: RenderStageParams[], then: RenderStageParams) =>
      buildScenes({ planned: [first, ...between, then].map((p, i) => planned(`SH00${i + 1}`, i, p)), has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', grounded: true, places: { rooms: new Map(), vehicles: new Map() } });
    const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }));
    const door = scene([], [prop('p1', BOXES, 0.7)]);
    const built = build(door, [office([actor('n1', 'reporter', 0.5)])], scene([], []));
    expect((built.final[2]!.params as RenderStageParams).props.map((x) => [x.id, x.sprite, x.keys[0]!.atMs, x.keys[0]!.x])).toEqual([['kept1', BOXES, 0, 0.7]]);
    expect(built.reports[2]!.notes).toEqual(expect.arrayContaining(['1 object(s) left here when the story cut away still here where they were: decoy-plastic-box (KI-797)']));
    expect(continuityFlags(checked(built))).toEqual([]);
    // Two shots of other places between: still a short cutaway.
    const twice = build(door, [office([actor('n1', 'reporter', 0.5)]), office([actor('n1', 'reporter', 0.5)])], scene([], []));
    expect((twice.final[3]!.params as RenderStageParams).props.map((x) => x.id)).toEqual(['kept1']);
    // The newsroom shows someone carrying the boxes: they were taken.
    const taken = build(door, [office([carrying])], scene([], []));
    expect((taken.final[2]!.params as RenderStageParams).props).toEqual([]);
    expect(continuityFlags(checked(taken))).toEqual([]);
    // A crew member stood by them and is not there when the story comes back: they may have gone with them.
    const watched = build(scene([actor('a1', 'crew-1', 0.3)], [prop('p1', BOXES, 0.7)]), [office([actor('n1', 'reporter', 0.5)])], scene([], []));
    expect((watched.final[2]!.params as RenderStageParams).props).toEqual([]);
    expect(continuityFlags(checked(watched))).toEqual([]);
    // They are there again: the scene goes on, the boxes beside them.
    const goesOn = build(scene([actor('a1', 'crew-1', 0.3)], [prop('p1', BOXES, 0.7)]), [office([actor('n1', 'reporter', 0.5)])], scene([actor('b1', 'crew-1', 0.3)], []));
    expect((goesOn.final[2]!.params as RenderStageParams).props.map((x) => [x.id, x.sprite])).toEqual([['kept1', BOXES]]);
    expect(continuityFlags(checked(goesOn))).toEqual([]);
  });
});

describe("an object carried on is the place's, not the shot's (KI-766)", () => {
  const BAND: NarratorBox = { x0: 0.25, x1: 0.75, y0: 0.7135, y1: 0.9253 };
  /** Say What?'s narrator corner (narratorZone's reserved box for his height at 16:9). */
  const CORNER: NarratorBox = { x0: 0, x1: 0.242, y0: 0.45, y1: 1 };
  const aspect = (p: string) => (p === HELI ? 2 : 1);
  const floor = { floorY: 0.85, surfaces: [] };
  const box = (id: string, x: number) => prop(id, BOXES, x, 0, { keys: [{ atMs: 0, x, y: 0.8, rotation: 0 }] });
  // Render 4's robbers' helicopter on the roof: the floor right of the band all behind it.
  const heli = (id: string) => prop(id, HELI, 0.9, 0, { height: 0.6, keys: [{ atMs: 0, x: 0.9, y: 0.55, rotation: 0 }], zIndex: 8 });

  it('is not counted under the captions: the shot did not stage it, and staging the shot again could not move it', () => {
    expect(captionHits(scene([], [box('p1', 0.55)]), MS, BAND, { aspect })).toEqual([{ kind: 'prop', id: 'p1', share: 1 }]);
    expect(captionHits(scene([], [box('kept1', 0.55)]), MS, BAND, { aspect })).toEqual([]);
  });

  it("is in the way of a prop of the shot's moved out from under the captions only while a spot clear of it is left", () => {
    const own = scene([], [box('p1', 0.55), heli('p2')]);
    expect(clearCaptionBand(own, MS, BAND, { aspect, surfaces: floor, avoid: CORNER })).toMatchObject({ moved: 0, left: [{ kind: 'prop', id: 'p1' }] });
    const kept = scene([], [box('p1', 0.55), heli('kept1')]);
    const r = clearCaptionBand(kept, MS, BAND, { aspect, surfaces: floor, avoid: CORNER });
    expect(r.moved).toBe(1);
    expect(r.left).toEqual([]);
    const k = r.params.props[0]!.keys[0]!;
    // The nearest spot right of the band, in front of the helicopter.
    expect(k.x).toBeGreaterThan(BAND.x1);
    expect(k.x).toBeLessThan(0.8);
    expect(r.params.props[1]).toBe(kept.props[1]);
    // With room clear of it, the box goes there.
    const small = scene([], [box('p1', 0.55), prop('kept1', SACK, 0.95, 0, { keys: [{ atMs: 0, x: 0.95, y: 0.8, rotation: 0 }] })]);
    const s = clearCaptionBand(small, MS, BAND, { aspect, surfaces: floor, avoid: CORNER }).params.props[0]!.keys[0]!.x;
    expect(Math.abs(s - k.x)).toBeLessThan(0.02);
  });
});

describe('the continuity check sees the objects (KI-766)', () => {
  const shot = (id: string, i: number, p: RenderStageParams): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p });
  const flags = (a: RenderStageParams, b: RenderStageParams) => continuityFlags([shot('SH001', 0, a), shot('SH002', 1, b)]).map((f) => f.detail);
  const left = scene([], [prop('p1', BOXES, 0.7)]);

  it('one gone at the cut, back later, moved, or new at the first frame; none where it stays', () => {
    expect(flags(left, scene([], []))).toEqual(['VANISH SH001→SH002 object decoy-plastic-box: not in the new shot']);
    // Back at 2000 ms at its size, from one frame to the next, it also blinks into the picture (KI-807).
    expect(flags(left, scene([], [prop('p1', BOXES, 0.71, 2000)]))).toEqual([
      'VANISH SH001→SH002 object decoy-plastic-box: gone at the cut, back at 2000 ms',
      'BLINK SH002 object decoy-plastic-box: comes on at 2000 ms at its size, from one frame to the next',
    ]);
    expect(flags(left, scene([], [prop('p1', BOXES, 0.4)]))).toEqual(['MOVE SH001→SH002 object decoy-plastic-box: −30.0% of the frame in the new shot']);
    expect(flags(left, scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.3)]))).toEqual(['APPEAR SH001→SH002 object sack-of-cash: there from the first frame, not there when the shot before ended']);
    expect(flags(left, scene([], [prop('kept1', BOXES, 0.7)]))).toEqual([]);
    // A thing that flies is there however small it is drawn, far off in the sky (KI-809: only an object drawn at no
    // size a viewer sees is gone).
    const far = (id: string) => prop(id, HELI, 0.6, 0, { height: 0.5, placement: 'flies', landing: 'none', flight: { bob: 0.03 }, keys: [{ atMs: 0, x: 0.6, y: 0.15, rotation: 0, scale: 0.16 }] });
    expect(flags(scene([], [far('p1')]), scene([], []))).toEqual(['VANISH SH001→SH002 object helicopter: not in the new shot']);
    expect(flags(scene([], []), scene([], [far('p1')]))).toEqual(['APPEAR SH001→SH002 object helicopter: there from the first frame, not there when the shot before ended']);
    expect(flags(scene([], [far('p1')]), scene([], [far('kept1')]))).toEqual([]);
  });

  it('after a short cutaway, one nothing says went is still a fault; one someone may have taken is the new shot’s to stage (KI-797)', () => {
    const office = (actors: StageActor[] = [], props: StageProp[] = []) => scene(actors, props, { set: { background: OFFICE, colour: '#ffffff' } });
    // The first shot's people there from its first frame (one popping up is a POP of its own, KI-827).
    const opening = (x: StageActor): StageActor => (x.enter.from === 'none' && x.enter.atMs === 0 ? { ...x, enter: { atMs: 0, from: 'here' } } : x);
    const back = (a: RenderStageParams, b: RenderStageParams, between = office(), large?: (sprite: string) => boolean) =>
      continuityFlags([shot('SH001', 0, { ...a, actors: a.actors.map(opening) }), shot('SH002', 1, between), shot('SH003', 2, b)], undefined, undefined, large ? { large } : {}).map((f) => f.detail);
    // Story 1 rebuilt: the boxes alone at the hangar door, the newsroom, and the door again without them.
    expect(back(left, scene([], []))).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: not in the new shot']);
    expect(back(left, scene([], [prop('p1', BOXES, 0.71, 2000)]))).toEqual([
      'VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: gone at the cut, back at 2000 ms',
      'BLINK SH003 object decoy-plastic-box: comes on at 2000 ms at its size, from one frame to the next',
    ]);
    // The story showed it elsewhere meanwhile, in the picture or in someone's hands: it was taken.
    expect(back(left, scene([], []), office([], [prop('p1', BOXES, 0.3)]))).toEqual([]);
    expect(back(left, scene([], []), office([actor('t1', 'bomb-technician', 0.3, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('bomb-technician', 'carrying-two-boxes') }] })]))).toEqual([]);
    // Someone stood by it when the story left and is not there now: they may have walked off with it.
    const watched = scene([actor('a1', 'crew-1', 0.3)], [prop('p1', BOXES, 0.7)]);
    expect(back(watched, scene([], []))).toEqual([]);
    // One of them is there again at the cut: the scene goes on, and the box is gone from beside them.
    const still = scene([actor('b1', 'crew-1', 0.3, { enter: { atMs: 0, from: 'here' } })], []);
    expect(back(watched, still)).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: not in the new shot']);
    // A large object is not walked off with: the helicopter on the roof while its crew is away.
    const pad = scene([actor('a1', 'crew-1', 0.3)], [prop('p1', HELI, 0.7)]);
    expect(back(pad, scene([], []))).toEqual([]);
    expect(back(pad, scene([], []), office(), (s) => s === HELI)).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object helicopter: not in the new shot']);
    // Nor taken up (KI-809): the crewman there again at the cut, drawn holding a model of it, has not got it in hand.
    const model = scene([actor('a1', 'crew-1', 0.3, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('crew-1', 'holding-helicopter-model') }] })], []);
    expect(back(pad, model, office(), (s) => s === HELI)).toEqual([
      'VANISH SH001→SH003 (after 1 cutaway) object helicopter: not in the new shot',
      'POSE SH001→SH003 (after 1 cutaway) crew-1: base → holding-helicopter-model at the cut',
    ]);
    // The new shot stages one like it elsewhere later: it decides. (One that comes on out of nowhere later still blinks
    // into the picture, KI-807.) Not one someone brought on with them (KI-809): theirs, not the one left.
    expect(back(left, scene([], [prop('p1', BOXES, 0.2, 2000)]))).toEqual(['BLINK SH003 object decoy-plastic-box: comes on at 2000 ms at its size, from one frame to the next']);
    const bringing = actor('t1', 'bomb-technician', 0.3, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('bomb-technician', 'carrying-two-boxes') }, { atMs: 2000, sprite: sprite('bomb-technician') }] });
    expect(back(left, scene([bringing], [prop('p1', BOXES, 0.2, 2000)]))).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: not in the new shot']);
    // Someone who walks on and takes it up 1.5 s in: it is there until then (KI-809), and then in their hands (standing
    // within reach of it, KI-861).
    const lifter = actor('t1', 'bomb-technician', 0.62, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('bomb-technician') }, { atMs: 1500, sprite: sprite('bomb-technician', 'lifting-the-boxes') }] });
    expect(back(left, scene([lifter], []))).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: not in the new shot']);
    const until = prop('kept1', BOXES, 0.7, 0, { keys: [{ atMs: 0, x: 0.7, y: 0.9, rotation: 0 }, { atMs: 1499, x: 0.7, y: 0.9, rotation: 0 }, { atMs: 1500, x: 0.7, y: 0.9, rotation: 0, scale: 0 }] });
    expect(back(left, scene([lifter], [until]))).toEqual([]);
    // Gone from one frame to the next with no one taking it up: a blink.
    expect(back(left, scene([], [until]))).toEqual(["BLINK SH003 object decoy-plastic-box: goes off at 1500 ms, from one frame to the next, in no one's hands"]);
    // Someone who stood by it, there again at the cut with it in their hands: it went with them. Taking it up 1.5 s in,
    // it is there until then.
    const by = scene([actor('t1', 'bomb-technician', 0.3)], [prop('p1', BOXES, 0.7)]);
    const holdsAt = (ms: number) => actor('t1', 'bomb-technician', 0.3, { enter: { atMs: 0, from: 'here' }, poses: ms > 0 ? [{ atMs: 0, sprite: sprite('bomb-technician') }, { atMs: ms, sprite: sprite('bomb-technician', 'lifting-the-boxes') }] : [{ atMs: 0, sprite: sprite('bomb-technician', 'lifting-the-boxes') }] });
    // (Their pose jumping at the cut is a fault of its own: POSE.)
    expect(back(by, scene([holdsAt(0)], []))).toEqual(['POSE SH001→SH003 (after 1 cutaway) bomb-technician: base → lifting-the-boxes at the cut']);
    expect(back(by, scene([holdsAt(1500)], []))).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: not in the new shot']);
  });

  it('in the scene builder: an object left in the hangar is still there in its next shot', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const shots = [planned('SH001', 0, scene([actor('a1', 'crew-1', 0.3)], [prop('p1', BOXES, 0.7)])), planned('SH002', MS, scene([actor('b1', 'crew-1', 0.3, { enter: { atMs: 300, from: 'none' } })], []))];
    const build = (withPlaces: boolean) =>
      buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', grounded: true, ...(withPlaces ? { places: { rooms: new Map(), vehicles: new Map() } } : {}) });
    const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }));
    const built = build(true);
    const second = built.final[1]!.params as RenderStageParams;
    expect(second.props.map((x) => [x.id, x.sprite, x.keys[0]!.atMs, x.keys[0]!.x])).toEqual([['kept1', BOXES, 0, 0.7]]);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining(['1 object(s) left here by the shot before carried on where they were: decoy-plastic-box (KI-766)']));
    expect(continuityFlags(checked(built))).toEqual([]);
    // Without places, the builder knows no room: the box blinks out at the cut. The crewman, staged there again 300 ms
    // in, is there from the cut (KI-827), as without places too.
    const bare = build(false);
    expect(continuityFlags(checked(bare)).map((f) => f.detail)).toEqual(['VANISH SH001→SH002 object decoy-plastic-box: not in the new shot']);
    expect((bare.final[1]!.params as RenderStageParams).actors[0]!.enter).toEqual({ atMs: 0, from: 'here' });
  });

  it('in the scene builder: one someone takes up in the next shot is there until they do; boxes someone brings on are theirs, beside those left (KI-809)', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const build = (...shots: RenderStageParams[]) =>
      buildScenes({ planned: shots.map((p, i) => planned(`SH00${i + 1}`, i * MS, p)), has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', grounded: true, places: { rooms: new Map(), vehicles: new Map() } });
    const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }));
    // Render 4's officer, there at the cut, offers the tray 1.6 s in (story 1's SH117 to SH125), standing within reach of
    // it (KI-861).
    const officer = (o: Partial<StageActor> = {}) => actor('o1', 'air-force-officer', 0.6, o);
    const desk = scene([officer()], [prop('p1', TRAY, 0.7)]);
    const offers = scene([officer({ enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer') }, { atMs: 1560, sprite: sprite('air-force-officer', 'offering-tray') }] })], []);
    const offered = build(desk, offers);
    expect((offered.final[1]!.params as RenderStageParams).props.map((x) => [x.id, x.keys.map((k) => [k.atMs, k.x, k.scale ?? 1])])).toEqual([
      [
        'kept1',
        [
          [0, 0.7, 1],
          [1559, 0.7, 1],
          [1560, 0.7, 0],
        ],
      ],
    ]);
    expect(offered.reports[1]!.notes).toEqual(expect.arrayContaining(['1 of them where they were until someone takes them up: gripen-tray until 1560 ms (KI-809)']));
    expect(continuityFlags(checked(offered))).toEqual([]);
    // In the office's next shot the tray is in his hands, not on the desk: nothing was left there to vanish (SH126).
    const next = build(desk, offers, scene([officer({ enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'offering-tray') }, { atMs: 400, sprite: sprite('air-force-officer') }] })], []));
    expect((next.final[2]!.params as RenderStageParams).props).toEqual([]);
    expect(continuityFlags(checked(next))).toEqual([]);
    // Story 1's SH105 to SH106: two decoy boxes left at the hangar door, and the mechanic comes on crouching with two of
    // his own and sets them down 2.8 s in. Four boxes: his where the shot puts them, the two left where they were.
    const door = scene([], [prop('p1', BOXES, 0.2), prop('p2', BOXES, 0.3)]);
    const mechanic = actor('m1', 'mechanic', 0.8, { enter: { atMs: 133, from: 'none' }, poses: [{ atMs: 0, sprite: sprite('mechanic', 'crouch-setting-boxes') }] });
    const sets = build(door, scene([mechanic], [prop('p1', BOXES, 0.6, 2826), prop('p2', BOXES, 0.7, 2826)]));
    expect((sets.final[1]!.params as RenderStageParams).props.map((x) => [x.id, x.keys[0]!.atMs, x.keys[0]!.x])).toEqual([
      ['p1', 2826, 0.6],
      ['p2', 2826, 0.7],
      ['kept1', 0, 0.2],
      ['kept2', 0, 0.3],
    ]);
    expect(continuityFlags(checked(sets)).filter((f) => f.kind === 'VANISH' || f.kind === 'BLINK')).toEqual([]);
  });
});

describe('what flies, left in a place and carried on (KI-802)', () => {
  const shot = (id: string, i: number, p: RenderStageParams): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p });
  const flags = (a: RenderStageParams, b: RenderStageParams) => continuityFlags([shot('SH001', 0, a), shot('SH002', 1, b)]).map((f) => f.detail);
  const office = scene([], [], { set: { background: OFFICE, colour: '#ffffff' } });
  /** Across one shot of another place; the helicopter is a large object (no one walks off with it). */
  const back = (a: RenderStageParams, b: RenderStageParams) => continuityFlags([shot('SH001', 0, a), shot('SH002', 1, office), shot('SH003', 2, b)], undefined, undefined, { large: (s) => s === HELI }).map((f) => f.detail);
  const flyer = (keys: StageProp['keys'], o: Partial<StageProp> = {}): StageProp => ({ id: 'p1', sprite: HELI, height: 0.5, keys, arc: 0, zIndex: 9, placement: 'flies', landing: 'none', flight: { bob: 0.03 }, ...o });
  const HANGS = [{ atMs: 0, x: 0.6, y: 0.15, scale: 0.48 }];
  /** In from the left, mirrored to go nose first, and down onto the ground. */
  const landed = flyer([{ atMs: 0, x: -0.2, y: 0.15, scale: 0.48 }, { atMs: 3000, x: 0.6, y: 0.7 }], { flip: true, flight: { bob: 0.03, groundY: 0.7 } });

  it('is left however small it is drawn (it is far off), with the way it faced and how far into its rise and fall it was', () => {
    // A speck over a strip of sky, flown in mirrored and turned round near the end, half a second into its swing at the start.
    const hover = flyer([{ atMs: 0, x: 0.2, y: 0.07, scale: 0.16 }, { atMs: 3000, x: 0.6, y: 0.07, scale: 0.16 }], { flip: true, turns: [3500], flight: { bob: 0.03, phase: 500 } });
    const [l, ...more] = objectsLeft(scene([], [hover]), MS);
    expect(more).toEqual([]);
    expect(l).toMatchObject({ x: 0.6, y: 0.07, scale: 0.16, flip: false, phase: (500 + MS) % 1700 });
    // Any other object drawn that small has shrunk away, and nothing else rises and falls.
    expect(objectsLeft(scene([], [prop('p2', SACK, 0.4, 0, { keys: [{ atMs: 0, x: 0.4, y: 0.9, rotation: 0, scale: 0.16 }] })]), MS)).toEqual([]);
    expect(objectsLeft(scene([], [prop('p1', BOXES, 0.3, 0, { flip: true })]), MS)[0]).toMatchObject({ flip: true, phase: 0 });
  });

  it('carried on, one hanging in the air hangs on as it was; one that landed stands where it landed, facing the way it came in', () => {
    const hanging = objectsKept(scene([], []), last(scene([], [flyer(HANGS, { flip: true })])), true).params.props;
    expect(hanging).toEqual([{ id: 'kept1', sprite: HELI, height: 0.5, keys: HANGS, arc: 0, zIndex: 9, placement: 'flies', flip: true, flight: { bob: 0.03, phase: MS % 1700 } }]);
    const standing = objectsKept(scene([], []), last(scene([], [landed])), true).params.props;
    expect(standing).toEqual([{ id: 'kept1', sprite: HELI, height: 0.5, keys: [{ atMs: 0, x: 0.6, y: 0.7, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', flip: true }]);
    // After a cutaway what stood on the ground is still there; what hung in the air may have flown on.
    const away: Away = { between: [], stood: false, held: false };
    expect(ids(objectsKept(scene([], []), last(scene([], [landed])), false, { away }).params)).toEqual(['kept1']);
    expect(ids(objectsKept(scene([], []), last(scene([], [flyer(HANGS)])), false, { away }).params)).toEqual([]);
  });

  it("a place's own vehicle stands where the last shot of its picture left it, however long the story was away (KI-803)", () => {
    // The roof painted without the helicopter its picture had: the story's helicopter is the place's own (`only`).
    const only = (sprite: string) => sprite === HELI;
    const parked = prop('p1', HELI, 0.6, 0, { height: 0.3, keys: [{ atMs: 0, x: 0.6, y: 0.7, rotation: 0 }] });
    const roof = last(scene([], [parked, prop('p2', BOXES, 0.3)]));
    const long = (between: RenderStageParams[] = [office, office, office, office]): Away => ({ between, stood: false, held: false, only });
    const r = objectsKept(scene([], []), roof, false, { away: long() });
    // The helicopter only: the boxes are any object's (a short cutaway's to keep).
    expect(r.params.props).toEqual([{ id: 'kept1', sprite: HELI, height: 0.3, keys: [{ atMs: 0, x: 0.6, y: 0.7, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' }]);
    expect(r.notes).toEqual(['1 vehicle(s) of this place standing here still, where its last shot left them: helicopter (KI-803)']);
    // One that landed there stands where it landed, facing as it came in.
    expect(objectsKept(scene([], []), last(scene([], [landed])), false, { away: long() }).params.props).toEqual([{ id: 'kept1', sprite: HELI, height: 0.5, keys: [{ atMs: 0, x: 0.6, y: 0.7, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', flip: true }]);
    // The story showed it elsewhere meanwhile: it left, and the place is without it until a shot brings it back.
    expect(ids(objectsKept(scene([], []), roof, false, { away: long([office, scene([], [prop('p7', HELI, 0.2)], { set: { background: OFFICE, colour: '#ffffff' } })]) }).params)).toEqual([]);
    // Left in the air, it has gone, and a shot that then stages it decides where it is.
    expect(ids(objectsKept(scene([], []), last(scene([], [flyer(HANGS)])), false, { away: long() }).params)).toEqual([]);
    const gone = objectsKept(scene([], [prop('p1', HELI, 0.2, 0, { height: 0.3 })]), last(scene([], [flyer(HANGS)])), false, { away: long() });
    expect(gone.params.props.map((x) => [x.id, x.keys[0]!.x])).toEqual([['p1', 0.2]]);
    // A copy the shot stages standing elsewhere is that vehicle: it stands where the picture has it, at the size and
    // facing the way it had there (a shot of the yard below that stood the helicopter in the yard left the roof bare).
    const elsewhere = objectsKept(scene([], [prop('p1', HELI, 0.2, 0, { height: 0.45, flip: true, zIndex: 7 })]), roof, false, { away: long() });
    expect(elsewhere.params.props).toEqual([{ id: 'p1', sprite: HELI, height: 0.3, keys: [{ atMs: 0, x: 0.6, y: 0.7, rotation: 0 }], arc: 0, zIndex: 7, placement: 'rests' }]);
    expect(elsewhere.notes).toEqual(['1 vehicle(s) of this place standing where its picture has them, not where the shot staged them: helicopter (KI-803)']);
    expect(objectsKept(scene([], [prop('p1', HELI, 0.2, 0, { height: 0.3 })]), last(scene([], [landed])), false, { away: long() }).params.props[0]!.flip).toBe(true);
    // One the shot stages on the move sets off from where it stands, on its ground line (the second review: a drive-off
    // staged elsewhere in the picture jumped there at the cut); where it goes is the shot's.
    const driving = prop('p1', HELI, 0.2, 0, { height: 0.3, keys: [{ atMs: 0, x: 0.2, y: 0.9, rotation: 0 }, { atMs: 3000, x: 1.3, y: 0.9, rotation: 0 }], placement: 'moves' });
    expect(objectsKept(scene([], [driving]), roof, false, { away: long() }).params.props.map((x) => x.keys.map((k) => [k.atMs, k.x, k.y]))).toEqual([
      [
        [0, 0.6, 0.7],
        [3000, 1.3, 0.7],
      ],
    ]);
    // Not one that would not rest where the picture has it, nor one the story showed elsewhere meanwhile: each is as its shot staged it.
    expect(objectsKept(scene([], [prop('p1', HELI, 0.2, 0, { height: 0.3 })]), roof, false, { away: long(), rests: (x) => x.keys[0]!.x !== 0.6 }).params.props.map((x) => x.keys[0]!.x)).toEqual([0.2]);
    const shown = long([office, scene([], [prop('p7', HELI, 0.2)], { set: { background: OFFICE, colour: '#ffffff' } })]);
    expect(objectsKept(scene([], [prop('p1', HELI, 0.2, 0, { height: 0.3 })]), roof, false, { away: shown }).params.props.map((x) => x.keys[0]!.x)).toEqual([0.2]);
    // Two of them: each staged copy takes one's place, the rest stand on.
    const two = last(scene([], [parked, prop('p3', HELI, 0.2, 0, { height: 0.3, keys: [{ atMs: 0, x: 0.2, y: 0.7, rotation: 0 }] })]));
    expect(objectsKept(scene([], [prop('p1', HELI, 0.4, 0, { height: 0.3 })]), two, false, { away: long() }).params.props.map((x) => [x.id, x.keys[0]!.x])).toEqual([
      ['p1', 0.6],
      ['kept1', 0.2],
    ]);
    // A pose named for it has not taken it away (no one picks up a helicopter); as a large object at a straight cut too.
    const climbing = actor('c1', 'crew-1', 0.4, { enter: { atMs: 500, from: 'none' }, poses: [{ atMs: 0, sprite: sprite('crew-1') }, { atMs: 1500, sprite: sprite('crew-1', 'climbing-into-helicopter') }] });
    expect(ids(objectsKept(scene([climbing], []), roof, false, { away: long() }).params)).toEqual(['kept1']);
    expect(objectsKept(scene([climbing], []), roof, true, { large: (s) => s === HELI }).params.props.map((x) => [x.sprite, x.keys.length])).toEqual([
      [HELI, 1],
      [BOXES, 1],
    ]);
    // Nor without `large`: climbing into it is not having it in hand (KI-810). A pose that reads as having it in hand
    // takes it up when drawn so, where it is not a large object (KI-809: there until then).
    const end = (r: ReturnType<typeof objectsKept>) => r.params.props.map((x) => [x.sprite, x.keys[x.keys.length - 1]!.atMs, x.keys[x.keys.length - 1]!.scale ?? 1]);
    expect(end(objectsKept(scene([climbing], []), roof, true))).toEqual([
      [HELI, 0, 1],
      [BOXES, 0, 1],
    ]);
    const lifting = { ...climbing, poses: [climbing.poses[0]!, { atMs: 1500, sprite: sprite('crew-1', 'carrying-helicopter') }] };
    expect(end(objectsKept(scene([lifting], []), roof, true))).toEqual([
      [HELI, 1500, 0],
      [BOXES, 0, 1],
    ]);
    expect(end(objectsKept(scene([lifting], []), roof, true, { large: (s) => s === HELI }))).toEqual([
      [HELI, 0, 1],
      [BOXES, 0, 1],
    ]);
    // Staged where it was left, it is that helicopter: not doubled.
    expect(ids(objectsKept(scene([], [prop('p1', HELI, 0.6, 0, { height: 0.3, keys: [{ atMs: 0, x: 0.6, y: 0.7, rotation: 0 }] })]), roof, false, { away: long() }).params)).toEqual(['p1']);
    // Nothing else the last shot of the picture left is in question: boxes the new shot brings on late, where boxes
    // stood then, come on when it stages them.
    const late = objectsKept(scene([], [prop('p2', BOXES, 0.3, 1500)]), roof, false, { away: long() }).params;
    expect(late.props.map((x) => [x.id, x.keys[0]!.atMs])).toEqual([
      ['p2', 1500],
      ['kept1', 0],
    ]);
  });

  it('the continuity check: SIZE and TURN, the same object drawn larger or smaller or mirrored one frame on; its size after a cutaway too, where it stands', () => {
    const left = scene([], [prop('p1', BOXES, 0.7)]);
    const larger = scene([], [prop('p1', BOXES, 0.7, 0, { height: 0.12 })]);
    const smaller = scene([], [prop('p1', BOXES, 0.7, 0, { keys: [{ atMs: 0, x: 0.7, y: 0.9, rotation: 0, scale: 0.5 }] })]);
    const mirrored = scene([], [prop('p1', BOXES, 0.7, 0, { flip: true })]);
    expect(flags(left, larger)).toEqual(['SIZE SH001→SH002 object decoy-plastic-box: drawn 20.0% larger at the cut']);
    expect(flags(left, smaller)).toEqual(['SIZE SH001→SH002 object decoy-plastic-box: drawn 50.0% smaller at the cut']);
    expect(flags(left, mirrored)).toEqual(['TURN SH001→SH002 object decoy-plastic-box: mirrored at the cut']);
    // A thing is one size in a place (KI-804), so a change of a few hundredths shows: under 3% it is the same size.
    expect(flags(left, scene([], [prop('p1', BOXES, 0.7, 0, { height: 0.102 })]))).toEqual([]);
    expect(flags(left, scene([], [prop('p1', BOXES, 0.7, 0, { height: 0.108 })]))).toEqual(['SIZE SH001→SH002 object decoy-plastic-box: drawn 8.0% larger at the cut']);
    // A change nobody can see is none, however large a share of a tiny thing it is (a coin 0.03 tall drawn 0.031).
    const tiny = (height: number) => scene([], [prop('p1', BOXES, 0.7, 0, { height })]);
    expect(OBJECT_SIZE_SEEN).toBe(0.002);
    expect(flags(tiny(0.03), tiny(0.031))).toEqual([]);
    expect(flags(tiny(0.03), tiny(0.033))).toEqual(['SIZE SH001→SH002 object decoy-plastic-box: drawn 10.0% larger at the cut']);
    // After a cutaway it may have been turned round. Standing where it stood, it is still the size it was (KI-804).
    expect(back(left, mirrored)).toEqual([]);
    expect(back(left, larger)).toEqual(['SIZE SH001→SH003 (after 1 cutaway) object decoy-plastic-box: drawn 20.0% larger at the cut']);
    expect(back(left, smaller)).toEqual(['SIZE SH001→SH003 (after 1 cutaway) object decoy-plastic-box: drawn 50.0% smaller at the cut']);
    // What hung in the air on either side of the cutaway may be nearer or further off by now.
    expect(back(scene([], [flyer(HANGS, { flip: true })]), scene([], [flyer([{ atMs: 0, x: 0.6, y: 0.15, scale: 0.6 }], { flip: true })]))).toEqual([]);
    // A helicopter that hangs on over the cut as it was, and one that turns round a beat after it: no fault.
    const hover = scene([], [flyer(HANGS, { flip: true })]);
    expect(flags(hover, scene([], [flyer(HANGS, { id: 'kept1', flip: true, flight: { bob: 0.03, phase: MS % 1700 } })]))).toEqual([]);
    expect(flags(hover, scene([], [flyer([...HANGS, { atMs: 300, x: 0.6, y: 0.15, scale: 0.48 }, { atMs: MS, x: -0.2, y: 0.15, scale: 0.48 }], { flip: true, turns: [300] })]))).toEqual([]);
    // Mirrored in the cut's own frame, or drawn at another size there: a jump.
    expect(flags(hover, scene([], [flyer(HANGS)]))).toEqual(['TURN SH001→SH002 object helicopter: mirrored at the cut']);
    expect(flags(hover, scene([], [flyer([{ atMs: 0, x: 0.6, y: 0.15, scale: 0.6 }], { flip: true })]))).toEqual(['SIZE SH001→SH002 object helicopter: drawn 25.0% larger at the cut']);
  });

  it('the continuity check: what hung in the air when the story cut away may have flown on, and what hangs there when it comes back may have flown in', () => {
    // The crewman is there on both sides of each cut (the scene goes on).
    const crew = () => [actor('a1', 'crew-1', 0.3, { enter: { atMs: 0, from: 'here' } })];
    const under = scene(crew(), [flyer(HANGS)]);
    const without = scene(crew(), []);
    expect(back(under, without)).toEqual([]);
    expect(back(without, under)).toEqual([]);
    // One frame on it has flown nowhere: at a straight cut it is a fault either way.
    expect(flags(under, without)).toEqual(['VANISH SH001→SH002 object helicopter: not in the new shot']);
    expect(flags(without, under)).toEqual(['APPEAR SH001→SH002 object helicopter: there from the first frame, not there when the shot before ended']);
    // Standing on the ground it is held to the cutaway as any large object is.
    const stood = scene(crew(), [flyer([{ atMs: 0, x: 0.6, y: 0.7 }], { flight: { bob: 0.03, groundY: 0.7 } })]);
    expect(back(stood, without)).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object helicopter: not in the new shot']);
  });
});

describe('a large object a shot of a place opens on stood there since the story came to the place (KI-803)', () => {
  const large = (s: string) => s === HELI;
  const joined = () => true;
  const PAD = { atMs: 0, x: 0.6, y: 0.7, rotation: 0 };
  const heli = (o: Partial<StageProp> = {}) => prop('p1', HELI, 0.6, 0, { height: 0.3, keys: [PAD], ...o });
  const flyer = (keys: StageProp['keys'], o: Partial<StageProp> = {}): StageProp => ({ id: 'p1', sprite: HELI, height: 0.3, keys, arc: 0, zIndex: 9, placement: 'flies', landing: 'none', flight: { bob: 0.03, groundY: 0.7 }, ...o });
  const empty = () => scene([], []);
  const office = scene([], [], { set: { background: OFFICE, colour: '#ffffff' } });
  const added = (scenes: (RenderStageParams | null)[], o: Partial<Parameters<typeof objectsBefore>[1]> = {}) => [...objectsBefore(scenes, { joined, large, ...o })].map(([i, r]) => [i, r.added.map((x) => x.id)]);

  it("is added to every earlier shot of the visit, standing where the later shot opens on it, behind the shot's own props", () => {
    const scenes = [empty(), scene([], [prop('p1', BOXES, 0.3, 0, { zIndex: 4 })]), scene([], [heli()])];
    const r = objectsBefore(scenes, { joined, large });
    expect([...r.keys()]).toEqual([0, 1]);
    expect(r.get(0)!.params.props).toEqual([{ id: 'kept1', sprite: HELI, height: 0.3, keys: [PAD], arc: 0, zIndex: 9, placement: 'rests' }]);
    expect(r.get(0)!.added).toEqual(r.get(0)!.params.props);
    // The place's, not the shot's own staging: behind what the shot stages itself.
    expect(r.get(1)!.params.props.map((x) => [x.id, x.sprite, x.zIndex])).toEqual([
      ['p1', BOXES, 4],
      ['kept1', HELI, 3],
    ]);
    for (const x of r.values()) expect(RenderStageParams.safeParse(x.params).success).toBe(true);
    // The shot that stages it is its own.
    expect(r.has(2)).toBe(false);
  });

  it('one that lifts off from the ground at its first frame stood there; one in the air, coming on later or from beyond the picture did not', () => {
    // Story 1's roof: the robbers climb out in the first shots, and the helicopter is only staged two shots on, lifting off.
    const lifts = flyer([{ atMs: 0, x: 0.6, y: 0.7 }, { atMs: 3000, x: 1.2, y: 0.1, scale: 0.48 }], { flip: true });
    const r = objectsBefore([empty(), scene([], [lifts])], { joined, large });
    // Standing, as it is before it flies: mirrored as it is, without its flight.
    expect(r.get(0)!.params.props).toEqual([{ id: 'kept1', sprite: HELI, height: 0.3, keys: [PAD], arc: 0, zIndex: 9, placement: 'rests', flip: true }]);
    // In the air at its first frame, it came from somewhere: the story shows it arriving.
    expect(added([empty(), scene([], [flyer([{ atMs: 0, x: 0.6, y: 0.15, scale: 0.48 }])])])).toEqual([]);
    expect(added([empty(), scene([], [flyer([{ atMs: 0, x: -0.2, y: 0.15, scale: 0.48 }, { atMs: 3000, x: 0.6, y: 0.7 }])])])).toEqual([]);
    // Keyed on a later beat of its shot (it comes on then), or beyond the picture's edge.
    expect(added([empty(), scene([], [heli({ keys: [{ ...PAD, atMs: 1500 }] })])])).toEqual([]);
    expect(added([empty(), scene([], [heli({ keys: [{ ...PAD, x: -0.2 }, { ...PAD, atMs: 2000 }], placement: 'moves' })])])).toEqual([]);
    // In a thought bubble it is the bubble's picture; riding on a shape it goes with the shape; a piece is the set's.
    expect(added([empty(), scene([], [heli()], { shapes: [shape('s1', 'bubble', 0.6, 0.7)] })])).toEqual([]);
    expect(added([empty(), scene([], [heli({ attachTo: 's1' })], { shapes: [shape('s1', 'rect', 0.2, 0.2)] })])).toEqual([]);
  });

  it('not one an earlier shot of the visit stages, not a small thing, and only within one visit to the place', () => {
    // The story shows where it was: standing elsewhere, or arriving.
    expect(added([scene([], [heli({ keys: [{ ...PAD, x: 0.2 }] })]), scene([], [heli()])])).toEqual([]);
    expect(added([empty(), scene([], [flyer([{ atMs: 0, x: -0.2, y: 0.15, scale: 0.48 }, { atMs: 3000, x: 0.6, y: 0.7 }])]), scene([], [heli()])])).toEqual([]);
    // A box can be carried in between two shots; a vehicle cannot.
    expect(added([empty(), scene([], [prop('p1', BOXES, 0.6)])])).toEqual([]);
    // Only cuts that are one moment in one place: not across a cutaway or a move in time, a shot that is no stage scene, or an insert card.
    expect(added([empty(), empty(), scene([], [heli()])], { joined: (i) => i !== 2 })).toEqual([]);
    expect(added([empty(), empty(), scene([], [heli()])], { joined: (i) => i !== 1 })).toEqual([[1, ['kept1']]]);
    expect(added([empty(), null, scene([], [heli()])])).toEqual([]);
    const card = scene([], [prop('p1', SACK, 0.5)], { set: { colour: '#ffcc00', pattern: 'sunburst' } });
    expect(added([empty(), card, scene([], [heli()])])).toEqual([]);
    // What cannot be in its place at all (a vehicle in a room: left out of its own shot later) is not spread either.
    expect(added([empty(), scene([], [heli()])], { fits: () => [] })).toEqual([]);
    expect(added([empty(), scene([], [heli()])], { fits: (p) => p.props })).toEqual([[0, ['kept1']]]);
    // Another place between ends the visit where the cut to it is not one moment in one place.
    expect(added([empty(), office, scene([], [heli()])], { joined: (i) => i === 0 })).toEqual([]);
  });

  it('each of two is added, as far as the shot has room', () => {
    const VAN = 'cast/props/van.png';
    const two = scene([], [heli(), prop('p2', VAN, 0.2, 0, { height: 0.2 })]);
    const both = objectsBefore([empty(), two], { joined, large: (s) => s === HELI || s === VAN });
    expect(both.get(0)!.params.props.map((x) => [x.id, x.sprite, x.keys[0]!.x])).toEqual([
      ['kept1', HELI, 0.6],
      ['kept2', VAN, 0.2],
    ]);
    // An id of the shot's own is not taken.
    const taken = objectsBefore([scene([], [prop('kept1', BOXES, 0.3)]), scene([], [heli()])], { joined, large });
    expect(taken.get(0)!.params.props.map((x) => x.id)).toEqual(['kept1', 'kept2']);
    // A shot with no room for another prop is left as it is.
    const full = scene([], Array.from({ length: RENDER_LIMITS.stage.maxProps }, (_, k) => prop(`p${k + 1}`, BOXES, 0.05 + k * 0.01)));
    expect(added([full, scene([], [heli()])])).toEqual([]);
  });

  describe('in the scene builder', () => {
    const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const build = (scenes: RenderStageParams[], o: { parked?: boolean; large?: boolean } = {}) =>
      buildScenes({
        planned: scenes.map((p, i) => planned(`SH00${i + 1}`, i, p)),
        has: () => true,
        anchorPath: null,
        ambient: new Map(),
        surfaces: new Map(),
        maxHold: 60_000,
        motion: 'calm',
        grounded: true,
        ...(o.large ? { large: { sprites: new Set([HELI]), maxHeight: 0.9 } } : {}),
        places: { rooms: new Map(), vehicles: new Map([[HELI, 'helicopter']]), ...(o.parked ? { parked: new Map([[HANGAR, new Set([HELI])]]) } : {}) },
      });
    const props = (b: ReturnType<typeof build>, i: number) => (b.final[i]!.params as RenderStageParams).props.map((x) => [x.id, x.sprite, x.keys[0]!.x, x.keys[0]!.y, x.height]);
    const crew = (id: string, x = 0.3) => actor(id, 'crew-1', x, { enter: { atMs: 0, from: 'here' } });
    const newsroom = () => scene([actor('n1', 'reporter', 0.5)], [], { set: { background: OFFICE, colour: '#ffffff' } });

    it('a vehicle a later shot of the visit opens on is in the shots before it, on the same spot at the same size', () => {
      const built = build([scene([crew('a1')], []), scene([crew('a1')], []), scene([crew('a1')], [heli()])], { large: true });
      const [, , , y, h] = props(built, 2)[0]!;
      const x = props(built, 2)[0]![2];
      expect(props(built, 0)).toEqual([['kept1', HELI, x, y, h]]);
      expect(props(built, 1)).toEqual([['kept1', HELI, x, y, h]]);
      expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['1 large object(s) a later shot of this visit to the place opens on, standing here from the start: helicopter (KI-803)']));
      const checked: ContinuityScene[] = built.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }));
      expect(continuityFlags(checked)).toEqual([]);
      // Without the large objects named, it is not stood there as a large object (KI-803): it is an object of the shot
      // like any, and rests in the place from the start as every object a later shot of the visit opens on (PROPS-2).
      const plain = build([scene([crew('a1')], []), scene([crew('a1')], [heli()])]);
      expect(plain.reports[0]!.notes.some((n) => n.includes('KI-803'))).toBe(false);
      expect(plain.reports[0]!.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^1 object\(s\) a later shot of this visit to the place opens on, resting here from the start: .*\(PROPS-2, KI-880\)$/)]));
    });

    it("a place made without its vehicle has the story's standing in it still after any number of shots elsewhere (KI-803)", () => {
      const roof = scene([crew('a1')], [heli()]);
      const back = () => scene([crew('b1')], []);
      const long = [roof, newsroom(), newsroom(), newsroom(), newsroom(), back()];
      const built = build(long, { parked: true });
      const [, , x, y, h] = props(built, 0)[0]!;
      expect(props(built, 5)).toEqual([['kept1', HELI, x, y, h]]);
      expect(built.reports[5]!.notes).toEqual(expect.arrayContaining(['1 vehicle(s) of this place standing here still, where its last shot left them: helicopter (KI-803)']));
      // And in the shot after, by the straight cut.
      const on = build([...long, back()], { parked: true });
      expect(props(on, 6)).toEqual([['kept1', HELI, x, y, h]]);
      // A place whose picture was not made without it: beyond a short cutaway the new shot decides.
      expect(props(build(long), 5)).toEqual([]);
      // The story showed the helicopter somewhere else meanwhile: it left.
      const elsewhere = scene([actor('n1', 'reporter', 0.5)], [heli({ id: 'p4' })], { set: { background: OFFICE, colour: '#ffffff' } });
      expect(props(build([roof, newsroom(), elsewhere, newsroom(), newsroom(), back()], { parked: true }), 5)).toEqual([]);
      // Another floor of the same picture is the same picture: it stands there too.
      const upstairs = scene([crew('b1')], [], { set: { background: HANGAR, colour: '#ffffff', floor: 'gallery' } });
      expect(props(build([roof, newsroom(), newsroom(), newsroom(), upstairs], { parked: true }), 4).map((r) => r.slice(0, 2))).toEqual([['kept1', HELI]]);
      // A shot that stages it itself decides where it is.
      const staged = scene([crew('b1')], [heli({ keys: [{ ...PAD, x: 0.8 }] })]);
      expect(props(build([roof, newsroom(), newsroom(), newsroom(), staged], { parked: true }), 4).map((r) => r[0])).toEqual(['p1']);
    });
  });
});

/**
 * PROPS-2 (KI-880), the owner on story 1's seventh render: "Around 3:00 I noticed the characters seem to be doing a
 * lot of moving like we props especially switching in and out". An object a later shot of a visit to a place opens on,
 * resting, was in the place since the story came to it: it rests in every earlier shot of the visit, from their first
 * frame, where the later shot has it, and nothing about it changes at the cuts.
 */
describe('PROPS-2: what a later shot of a visit opens on rests in the place from the start (KI-880)', () => {
  const large = (s: string) => s === HELI;
  const joined = () => true;
  const lengths = [MS, MS, MS, MS];
  const empty = () => scene([], []);
  const rested = (scenes: (RenderStageParams | null)[], o: Partial<Parameters<typeof restingBefore>[1]> = {}) => [...restingBefore(scenes, { joined, lengths, large, ...o })].map(([i, r]) => [i, r.added.map((x) => [x.id, x.sprite])]);

  it("is added to every earlier shot of the visit, resting where the later shot has it, behind the shot's own props, and says which shot's prop it is", () => {
    // Story 1's 3:00: two sacks of cash on the floor of the depot from the second shot's first frame.
    const scenes = [empty(), scene([], [prop('p1', BOXES, 0.3, 0, { zIndex: 4 })]), scene([], [prop('p1', SACK, 0.6)])];
    const r = restingBefore(scenes, { joined, lengths, large });
    expect([...r.keys()]).toEqual([0, 1]);
    expect(r.get(0)!.params.props.map((x) => [x.id, x.sprite, x.keys, x.placement])).toEqual([
      ['kept1', BOXES, [{ atMs: 0, x: 0.3, y: 0.9, rotation: 0 }], 'rests'],
      ['kept2', SACK, [{ atMs: 0, x: 0.6, y: 0.9, rotation: 0 }], 'rests'],
    ]);
    expect(r.get(0)!.from).toEqual([
      { scene: 1, prop: 'p1' },
      { scene: 2, prop: 'p1' },
    ]);
    expect(r.get(1)!.params.props.map((x) => [x.id, x.sprite, x.zIndex])).toEqual([
      ['p1', BOXES, 4],
      ['kept1', SACK, 3],
    ]);
    for (const x of r.values()) expect(RenderStageParams.safeParse(x.params).success).toBe(true);
    expect(r.has(2)).toBe(false);
  });

  it('not across a cut to another place or a dip, nor one an earlier shot of the visit already stages, nor a large object (KI-803 stands those)', () => {
    const sack = () => scene([], [prop('p1', SACK, 0.6)]);
    expect(rested([empty(), sack()], { joined: () => false })).toEqual([]);
    // An earlier shot shows where it was: that shot's staging stands.
    expect(rested([scene([], [prop('p1', SACK, 0.2)]), empty(), sack()])).toEqual([]);
    expect(rested([empty(), scene([], [prop('p1', HELI, 0.6, 0, { height: 0.3 })])])).toEqual([]);
    // An insert card or a scene that is not a stage scene ends the visit.
    expect(rested([empty(), null, sack()])).toEqual([]);
  });

  it('not one that comes on later in its shot, one carried in it, or one someone held in an earlier shot of the visit', () => {
    expect(rested([empty(), scene([], [prop('p1', SACK, 0.6, PROP_OPENING_MS)])])).toEqual([]);
    expect(rested([empty(), scene([actor('a1', 'robber', 0.4, { poses: [{ atMs: 0, sprite: sprite('robber') }, { atMs: 2000, sprite: sprite('robber', 'holding-tray-up') }] })], [prop('p1', TRAY, 0.6)])])).toEqual([]);
    // Held before: it was in someone's hands, not resting in the place.
    expect(rested([scene([actor('a1', 'crew', 0.4, { poses: [{ atMs: 0, sprite: sprite('crew', 'holding-tray-low') }] })], []), scene([], [prop('p1', TRAY, 0.6)])])).toEqual([]);
    // One shot later in the visit than the holding, it rests in the shots after it only.
    expect(rested([empty(), scene([], [prop('p1', TRAY, 0.6)])])).toEqual([[0, [['kept1', TRAY]]]]);
  });

  it('where the later shot, as built, set its own down elsewhere (clear of the captions), the copy ahead of it rests there too: nothing moves at the cut', () => {
    const before = scene([], [{ ...prop('kept1', SACK, 0.6), zIndex: 3 }]);
    const after = scene([], [prop('p1', SACK, 0.792)]);
    const r = restedWhereBuilt([before, after], new Map([[0, [{ id: 'kept1', scene: 1, prop: 'p1' }]]]));
    expect(r.get(0)!.params.props[0]!.keys).toEqual([{ atMs: 0, x: 0.792, y: 0.9, rotation: 0 }]);
    expect(r.get(0)!.notes).toEqual([expect.stringMatching(/rests where the shot it rests ahead of has it from its first frame, x 0\.600 to 0\.792, y 0\.900 to 0\.900 \(PROPS-2, KI-880\)/)]);
    // Already there: nothing to say. One the later shot keys later, or that changed drawing, is left as it is.
    expect(restedWhereBuilt([before, scene([], [prop('p1', SACK, 0.6)])], new Map([[0, [{ id: 'kept1', scene: 1, prop: 'p1' }]]])).size).toBe(0);
    expect(restedWhereBuilt([before, scene([], [prop('p1', SACK, 0.792, 500)])], new Map([[0, [{ id: 'kept1', scene: 1, prop: 'p1' }]]])).size).toBe(0);
    expect(restedWhereBuilt([before, scene([], [prop('p1', BOXES, 0.792)])], new Map([[0, [{ id: 'kept1', scene: 1, prop: 'p1' }]]])).size).toBe(0);
  });
});
