import { RENDER_LIMITS, RenderStageParams, type NarratorBox, type StageActor, type StageProp, type StageShape } from '@docengine/core';
import { propAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { captionHits, clearCaptionBand } from './captions.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import { openingsFolded } from './framing.ts';
import type { PlannedScene } from './plan.ts';
import { PROP_OPENING_MS, heldBetween, isKept, objectsKept, objectsLeft, propsFolded, stillThere, type Away } from './prop-cuts.ts';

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

  it('not one someone in the shot takes up: only someone who comes on holding their own, or still has the one they held', () => {
    const tray = scene([actor('o1', 'air-force-officer', 0.6, { poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'shrug') }] })], [prop('p1', TRAY, 0.75)]);
    // Render 4's officer, there at the cut, offers the tray 1.6 s in: it is in his hands.
    const offers = scene([actor('o1', 'air-force-officer', 0.6, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('air-force-officer', 'shrug') }, { atMs: 1560, sprite: sprite('air-force-officer', 'offering-tray') }] })], []);
    expect(objectsKept(offers, last(tray), true).params.props).toEqual([]);
    expect(heldBetween(offers, TRAY, 0, 1000)).toBe(false);
    expect(heldBetween(offers, TRAY, 0, Infinity)).toBe(true);
    const sacks = scene([], [prop('p1', SACK, 0.8)]);
    // Render 4's robbers tumble in with their empty sacks: the sack of cash stays where it was.
    const tumbling = scene([actor('r1', 'masked-man', 0.4, { enter: { atMs: 760, from: 'right' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 760, sprite: sprite('masked-man', 'tumbling-in-with-sack') }] })], []);
    expect(ids(objectsKept(tumbling, last(sacks), true).params)).toEqual(['kept1']);
    // Someone who comes on empty-handed and then holds one has picked it up.
    const picks = scene([actor('r1', 'masked-man', 0.4, { enter: { atMs: 500, from: 'none' }, poses: [{ atMs: 0, sprite: sprite('masked-man') }, { atMs: 1500, sprite: sprite('masked-man', 'picking-up-sack') }] })], []);
    expect(objectsKept(picks, last(sacks), true).params.props).toEqual([]);
    // Someone here who was holding one when the last shot ended still has theirs.
    const craning = (o: Partial<StageActor> = {}) => actor('r1', 'masked-man', 0.4, { poses: [{ atMs: 0, sprite: sprite('masked-man', 'crane-up-open-sack') }], ...o });
    const holdingOne = scene([craning()], [prop('p1', SACK, 0.8)]);
    expect(ids(objectsKept(scene([craning({ enter: { atMs: 0, from: 'here' } })], []), last(holdingOne), true).params)).toEqual(['kept1']);
    // A look at the table is not a sack.
    expect(heldBetween(scene([actor('r1', 'masked-man', 0.4, { poses: [{ atMs: 0, sprite: sprite('masked-man', 'look-down-at-table') }] })], []), SACK, 0, Infinity)).toBe(false);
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
    // As at a straight cut: not one someone in the shot takes up, one the shot stages elsewhere, or a part of the set.
    const lifts = scene([actor('t1', 'bomb-technician', 0.3, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('bomb-technician') }, { atMs: 1500, sprite: sprite('bomb-technician', 'lifting-the-boxes') }] })], []);
    expect(objectsKept(lifts, last(before), false, { away: away() }).params.props.map((x) => x.sprite)).toEqual([SACK]);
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
    expect(flags(left, scene([], [prop('p1', BOXES, 0.71, 2000)]))).toEqual(['VANISH SH001→SH002 object decoy-plastic-box: gone at the cut, back at 2000 ms']);
    expect(flags(left, scene([], [prop('p1', BOXES, 0.4)]))).toEqual(['MOVE SH001→SH002 object decoy-plastic-box: −30.0% of the frame in the new shot']);
    expect(flags(left, scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.3)]))).toEqual(['APPEAR SH001→SH002 object sack-of-cash: there from the first frame, not there when the shot before ended']);
    expect(flags(left, scene([], [prop('kept1', BOXES, 0.7)]))).toEqual([]);
  });

  it('after a short cutaway, one nothing says went is still a fault; one someone may have taken is the new shot’s to stage (KI-797)', () => {
    const office = (actors: StageActor[] = [], props: StageProp[] = []) => scene(actors, props, { set: { background: OFFICE, colour: '#ffffff' } });
    const back = (a: RenderStageParams, b: RenderStageParams, between = office(), large?: (sprite: string) => boolean) =>
      continuityFlags([shot('SH001', 0, a), shot('SH002', 1, between), shot('SH003', 2, b)], undefined, undefined, large ? { large } : {}).map((f) => f.detail);
    // Story 1 rebuilt: the boxes alone at the hangar door, the newsroom, and the door again without them.
    expect(back(left, scene([], []))).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: not in the new shot']);
    expect(back(left, scene([], [prop('p1', BOXES, 0.71, 2000)]))).toEqual(['VANISH SH001→SH003 (after 1 cutaway) object decoy-plastic-box: gone at the cut, back at 2000 ms']);
    // The story showed it elsewhere meanwhile, in the picture or in someone's hands: it was taken.
    expect(back(left, scene([], []), office([], [prop('p1', BOXES, 0.3)]))).toEqual([]);
    expect(back(left, scene([], []), office([actor('t1', 'bomb-technician', 0.3, { poses: [{ atMs: 0, sprite: sprite('bomb-technician', 'carrying-two-boxes') }] })]))).toEqual([]);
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
    // The new shot stages one like it elsewhere later, or someone who walks on in it takes it up: it decides.
    expect(back(left, scene([], [prop('p1', BOXES, 0.2, 2000)]))).toEqual([]);
    expect(back(left, scene([actor('t1', 'bomb-technician', 0.3, { enter: { atMs: 500, from: 'left' }, poses: [{ atMs: 0, sprite: sprite('bomb-technician') }, { atMs: 1500, sprite: sprite('bomb-technician', 'lifting-the-boxes') }] })], []))).toEqual([]);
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
    // Without places, the builder knows no room: the box (and the crewman, there again 300 ms in) blink out at the cut.
    expect(continuityFlags(checked(build(false))).map((f) => f.detail)).toEqual(['VANISH SH001→SH002 crew-1 (base): gone at the cut, back at 300 ms (none)', 'VANISH SH001→SH002 object decoy-plastic-box: not in the new shot']);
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

  it('the continuity check: SIZE and TURN, the same object drawn larger or smaller or mirrored one frame on; not after a cutaway', () => {
    const left = scene([], [prop('p1', BOXES, 0.7)]);
    const larger = scene([], [prop('p1', BOXES, 0.7, 0, { height: 0.12 })]);
    const smaller = scene([], [prop('p1', BOXES, 0.7, 0, { keys: [{ atMs: 0, x: 0.7, y: 0.9, rotation: 0, scale: 0.5 }] })]);
    const mirrored = scene([], [prop('p1', BOXES, 0.7, 0, { flip: true })]);
    expect(flags(left, larger)).toEqual(['SIZE SH001→SH002 object decoy-plastic-box: drawn 20.0% larger at the cut']);
    expect(flags(left, smaller)).toEqual(['SIZE SH001→SH002 object decoy-plastic-box: drawn 50.0% smaller at the cut']);
    expect(flags(left, mirrored)).toEqual(['TURN SH001→SH002 object decoy-plastic-box: mirrored at the cut']);
    // Under a tenth it is the same size.
    expect(flags(left, scene([], [prop('p1', BOXES, 0.7, 0, { height: 0.108 })]))).toEqual([]);
    // After a cutaway it may have been turned round, or set down nearer.
    for (const b of [larger, smaller, mirrored]) expect(back(left, b)).toEqual([]);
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
