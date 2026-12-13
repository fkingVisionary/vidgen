import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide, type RenderStageParams } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { plainCharacter, routeOf, routeOfShot, withoutTextClauses } from './plan.ts';
import { choreographySystemPrompt } from './prompts.ts';
import { memberOf, singularOf, splitGroup } from './rules.ts';
import { onTheFloor } from './scale.ts';
import { facedAfter, groundProps, keepInPlace, placedAfter, propIssues, settleProps } from './surfaces.ts';

/**
 * Story 1's second render (PILOT-FIX-4). 35 people were rejected: name cards reading "Air Force" or "The review",
 * newspapers with headlines, a clock face's numerals (text in the sprite), and members of a group drawn as a crowd
 * ("one of the bomb technicians" drew three). Shots whose cast was missing played empty, and a TRANSITION's beat
 * title played as a chapter card on black ("RECORD SCRATCH", "LET'S REWIND") on a channel that draws no words.
 */

describe('a clause that would put text into the sprite goes, the person stays', () => {
  it('drops the lettered clause and keeps the rest of the words', () => {
    expect(withoutTextClauses("a flight suit, a name card reading 'Air Force'; a green cap")).toBe('a flight suit; a green cap');
    expect(withoutTextClauses('a grey suit, holding a newspaper with headlines')).toBe('a grey suit');
    expect(withoutTextClauses('a wall clock showing 04:43, a tired face')).toBe('a tired face');
    expect(withoutTextClauses('a press badge; round glasses')).toBe('round glasses');
    expect(withoutTextClauses('a plain blue uniform')).toBe('a plain blue uniform');
  });

  it('says when something was taken out; a field that is nothing but text stays as it was (the character is refused as before)', () => {
    const pilot = { description: 'a helicopter pilot', costume: "a flight suit, a name card reading 'Air Force'", features: 'a moustache', genericFigure: null };
    expect(plainCharacter(pilot)).toEqual({ character: { ...pilot, costume: 'a flight suit' }, stripped: true });
    const plain = { description: 'a guard', costume: 'a grey uniform', features: 'tall', genericFigure: null };
    expect(plainCharacter(plain)).toEqual({ character: plain, stripped: false });
    // History & Economics' sign painter: the whole description is the lettering, so nothing would be left.
    const painter = { description: 'a painter of signs with lettering', costume: 'an apron', features: 'a brush', genericFigure: null };
    expect(plainCharacter(painter)).toEqual({ character: painter, stripped: false });
  });
});

describe("a group's member is drawn as ONE person", () => {
  it("names the member in the singular, or where they are from; never words that would draw a crowd or text", () => {
    expect(memberOf('The bomb technicians', singularOf('The bomb technicians'))).toBe('a bomb technician');
    expect(memberOf('the listeners at the market', singularOf('the listeners at the market'))).toBe('a listener at the market');
    expect(memberOf('The night officers', singularOf('The night officers'))).toBe('a night officer');
    expect(memberOf('Swedish Air Force', 'onlooker')).toBe('from Swedish Air Force');
    expect(memberOf('The newspaper reporters', singularOf('The newspaper reporters'))).toBeNull();
  });

  it("a member's description, clothes and marks say nothing of several people", () => {
    const members = splitGroup({ key: 'bomb-squad', name: 'The bomb technicians', description: 'three technicians working together; calm and careful', costume: 'heavy green padded suits, two of them in helmets; thick gloves', features: 'serious faces', role: 'the bomb squad', subjectKey: null, basis: 'GENERIC' }, 3, false, true);
    expect(members).toHaveLength(3);
    for (const m of members) {
      expect(m.description).toMatch(/^one single technician, a (man|woman), .*, a bomb technician; calm and careful$/);
      expect(m.costume).toBe('heavy green padded suits; thick gloves');
      expect(`${m.description} ${m.costume} ${m.features}`).not.toMatch(/\b(three|two|together|technicians)\b/i);
    }
  });
});

describe('a channel that draws no words on the picture gets no text card', () => {
  it('a TRANSITION or an opener is staged instead of a card; with cards it is the card it always was', () => {
    expect(routeOf('TRANSITION', false, true)).toBe('motion');
    expect(routeOf('TRANSITION', false, false)).toBe('stage');
    expect(routeOf('TEXT_ON_SCREEN', true, true)).toBe('motion');
    expect(routeOf('TEXT_ON_SCREEN', true, false)).toBe('stage');
    expect(routeOfShot({ treatment: 'TRANSITION', opener: false })).toBe('motion');
    expect(routeOfShot({ treatment: 'TRANSITION', opener: false, cards: false })).toBe('stage');
    // Maps, charts and documents are not cards: they keep their routes.
    expect(routeOf('MAP_ANIMATION', false, false)).toBe('map');
  });
});

const hangar = { floorY: 0.9, surfaces: [{ label: 'workbench', y: 0.62, x0: 0.6, x1: 0.85 }] };
const prop = (id: string, keys: { atMs: number; x: number; y: number }[], placement: 'rests' | 'moves', arc = 0, height = 0.2) => ({ id, sprite: `cast/props/${id}.png`, height, keys: keys.map((k) => ({ ...k, rotation: 0 })), arc, zIndex: 31, placement });
const scene = (props: (ReturnType<typeof prop> & { flip?: boolean })[]) => ({ set: { colour: '#000', background: 'cast/sets/hangar.png' }, actors: [], props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] }, effects: [] }) as unknown as RenderStageParams;

describe('nothing travels through the air where the channel grounds its props', () => {
  it('a car driven across the sky is left out; as before where props are not grounded', () => {
    const car = prop('car', [{ atMs: 0, x: 1.1, y: 0.12 }, { atMs: 2000, x: 0.7, y: 0.12 }, { atMs: 4000, x: -0.2, y: 0.12 }], 'moves');
    const out = groundProps(settleProps(scene([car]), hangar, true).params, hangar, undefined, true);
    expect(out.params.props).toEqual([]);
    expect(out.notes[0]).toMatch(/prop car left out: it would travel through the air/);
    expect(propIssues(scene([car]), hangar)).toEqual([]);
    expect(settleProps(scene([car]), hangar).params.props[0]!.keys).toEqual(car.keys);
  });

  it('a car driven at floor level is set on the floor (given by its centre or by its bottom) and kept', () => {
    for (const y of [0.78, 0.9]) {
      const car = prop('car', [{ atMs: 0, x: 1.1, y }, { atMs: 4000, x: -0.2, y }], 'moves');
      const settled = settleProps(scene([car]), hangar, true).params;
      expect(settled.props[0]!.keys.map((k) => k.y)).toEqual([0.8, 0.8]);
      expect(groundProps(settled, hangar, undefined, true).params.props).toHaveLength(1);
    }
  });

  it('boxes carried beside a hand, then put down, are left out; a thrown object (an arc) and a drop from above keep their paths', () => {
    const carried = prop('box', [{ atMs: 0, x: 0.3, y: 0.55 }, { atMs: 1500, x: 0.45, y: 0.55 }, { atMs: 2500, x: 0.5, y: 0.8 }], 'moves');
    expect(groundProps(settleProps(scene([carried]), hangar, true).params, hangar, undefined, true).params.props).toEqual([]);
    const thrown = prop('stone', [{ atMs: 0, x: 0.3, y: 0.5 }, { atMs: 900, x: 1.2, y: 0.4 }], 'moves', 60);
    expect(groundProps(settleProps(scene([thrown]), hangar, true).params, hangar, undefined, true).params.props).toHaveLength(1);
    const dropped = prop('sack', [{ atMs: 0, x: 0.2, y: -0.3 }, { atMs: 700, x: 0.2, y: 0.5 }], 'moves');
    const landed = groundProps(settleProps(scene([dropped]), hangar, true).params, hangar, undefined, true).params.props;
    expect(landed[0]!.keys.map((k) => k.y)).toEqual([-0.3, 0.8]);
    expect(landed[0]!.keys[1]!.x).toBe(0.2);
  });
});

describe('an object set down stays where it was put, shot after shot, in the same place', () => {
  it('two boxes put down at the door rest at the same spots in the next shot; another place is its own', () => {
    const first = scene([prop('box', [{ atMs: 0, x: 0.2, y: 0.8 }], 'rests'), prop('box', [{ atMs: 0, x: 0.3, y: 0.8 }], 'rests')]);
    const placed = placedAfter(settleProps(first, hangar, true).params, undefined);
    expect(placed.get('cast/props/box.png')).toEqual([0.2, 0.3]);
    const next = scene([prop('box', [{ atMs: 0, x: 0.7, y: 0.8 }], 'rests'), prop('box', [{ atMs: 0, x: 0.15, y: 0.8 }], 'rests'), prop('bag', [{ atMs: 0, x: 0.5, y: 0.8 }], 'rests')]);
    const kept = keepInPlace(next, placed);
    expect(kept.params.props.map((p) => p.keys[0]!.x)).toEqual([0.2, 0.3, 0.5]);
    expect(kept.notes).toHaveLength(2);
    expect(keepInPlace(next, undefined).params).toBe(next);
  });

  it('staged a hair beside where it was put, it is exactly where it was: no twitch at the cut, and nothing to report (KI-804)', () => {
    const placed = new Map([['cast/props/box.png', [0.552]]]);
    const near = scene([prop('box', [{ atMs: 0, x: 0.559, y: 0.8 }], 'rests')]);
    const kept = keepInPlace(near, placed);
    expect(kept.params.props[0]!.keys[0]!.x).toBe(0.552);
    expect(kept.notes).toEqual([]);
    // Exactly there already: the scene itself.
    const there = scene([prop('box', [{ atMs: 0, x: 0.552, y: 0.8 }], 'rests')]);
    expect(keepInPlace(there, placed).params).toBe(there);
  });

  it('where an object on the move stops is remembered; one the place saw leave has no spot in it any more (KI-803)', () => {
    const slid = scene([prop('box', [{ atMs: 0, x: 0.2, y: 0.8 }, { atMs: 900, x: 0.55, y: 0.8 }], 'moves'), prop('car', [{ atMs: 0, x: 0.5, y: 0.8 }, { atMs: 900, x: 1.3, y: 0.8 }], 'moves')]);
    const placed = placedAfter(slid, new Map([['cast/props/car.png', [0.5]]]));
    expect(placed.get('cast/props/box.png')).toEqual([0.55]);
    // The car drove out of the picture: when it comes back it is put down where its shot stages it, not on its old spot.
    expect(placed.get('cast/props/car.png')).toBeUndefined();
    expect(facedAfter(slid, 4000, new Map([['cast/props/car.png', [true]]])).get('cast/props/car.png')).toBeUndefined();
    // A shot that does not show it changes nothing: it is still where it was. One of two that stays keeps its spot.
    const without = scene([prop('box', [{ atMs: 0, x: 0.2, y: 0.8 }], 'rests')]);
    expect(placedAfter(without, new Map([['cast/props/car.png', [0.5]]])).get('cast/props/car.png')).toEqual([0.5]);
    const two = scene([prop('car', [{ atMs: 0, x: 0.3, y: 0.8 }], 'rests'), prop('car', [{ atMs: 0, x: 0.5, y: 0.8 }, { atMs: 900, x: 1.3, y: 0.8 }], 'moves')]);
    expect(placedAfter(two, new Map([['cast/props/car.png', [0.3, 0.5]]])).get('cast/props/car.png')).toEqual([0.3]);
  });

  it('boxes someone brings on and sets down are theirs: where the shot puts them, and the place keeps its spots for its own (KI-809)', () => {
    const placed = new Map([['cast/props/box.png', [0.2, 0.3]]]);
    // Story 1's mechanic comes on crouching with two boxes and sets them down 2.8 s in, beside the two left at the door.
    const mechanic = { id: 'm1', poses: [{ atMs: 0, sprite: 'cast/characters/mechanic/crouch-setting-boxes.png' }], x: 0.8, y: 0.95, height: 0.5, enter: { atMs: 133, from: 'none' }, hops: [], talk: [], zIndex: 10 };
    const his = { ...scene([prop('box', [{ atMs: 2826, x: 0.6, y: 0.8 }], 'rests'), prop('box', [{ atMs: 2826, x: 0.7, y: 0.8 }], 'rests')]), actors: [mechanic] } as RenderStageParams;
    expect(keepInPlace(his, placed).params).toBe(his);
    // Without him the shot's boxes are the place's, on its spots.
    expect(keepInPlace({ ...his, actors: [] }, placed).params.props.map((p) => p.keys[0]!.x)).toEqual([0.2, 0.3]);
    // One of the place's own beside one of his: the place's takes its first spot.
    const mixed = { ...scene([prop('box', [{ atMs: 2826, x: 0.6, y: 0.8 }], 'rests'), prop('box', [{ atMs: 0, x: 0.5, y: 0.8 }], 'rests')]), actors: [mechanic] } as RenderStageParams;
    expect(keepInPlace(mixed, placed).params.props.map((p) => p.keys[0]!.x)).toEqual([0.6, 0.2]);
    // A large object is the place's, whoever is drawn with one like it.
    expect(keepInPlace(his, placed, { large: (sprite) => sprite === 'cast/props/box.png' }).params.props.map((p) => p.keys[0]!.x)).toEqual([0.2, 0.3]);
  });

  it('one taken up, drawn at no size when the shot ends, did not come to rest there (KI-809)', () => {
    const gone = { ...prop('box', [{ atMs: 0, x: 0.2, y: 0.8 }], 'rests'), keys: [{ atMs: 0, x: 0.2, y: 0.8, rotation: 0 }, { atMs: 1499, x: 0.2, y: 0.8, rotation: 0 }, { atMs: 1500, x: 0.2, y: 0.8, rotation: 0, scale: 0 }] };
    expect(placedAfter(scene([gone, prop('box', [{ atMs: 0, x: 0.3, y: 0.8 }], 'rests')]), undefined).get('cast/props/box.png')).toEqual([0.3]);
    expect(placedAfter(scene([gone]), new Map([['cast/props/box.png', [0.2]]])).get('cast/props/box.png')).toBeUndefined();
    expect(facedAfter(scene([gone]), 4000, new Map([['cast/props/box.png', [true]]])).get('cast/props/box.png')).toBeUndefined();
  });

  it('it faces the way it faced there, copy by copy (KI-803)', () => {
    const mirrored = { ...prop('car', [{ atMs: 0, x: 0.3, y: 0.8 }], 'rests'), flip: true };
    const first = scene([mirrored, prop('car', [{ atMs: 0, x: 0.7, y: 0.8 }], 'rests')]);
    const placed = placedAfter(first, undefined);
    const faced = facedAfter(first, 4000, undefined);
    expect(faced.get('cast/props/car.png')).toEqual([true, false]);
    // Staged the other way round in the next shot of the place: each faces as it did, where it stood.
    const next = scene([prop('car', [{ atMs: 0, x: 0.3, y: 0.8 }], 'rests'), { ...prop('car', [{ atMs: 0, x: 0.7, y: 0.8 }], 'rests'), flip: true }]);
    const kept = keepInPlace(next, placed, { faced });
    expect(kept.params.props.map((p) => [p.keys[0]!.x, !!(p as { flip?: boolean }).flip])).toEqual([
      [0.3, true],
      [0.7, false],
    ]);
    expect(kept.notes).toEqual(['prop car faces the way it faced in this place before', 'prop car faces the way it faced in this place before']);
    // Facing as it did already: the scene itself. Without the memory of how it faced, as staged.
    const same = scene([mirrored, prop('car', [{ atMs: 0, x: 0.7, y: 0.8 }], 'rests')]);
    expect(keepInPlace(same, placed, { faced }).params).toBe(same);
    expect(keepInPlace(next, placed).params).toBe(next);
    // Standing a large object on the floor keeps the way it faces.
    expect(onTheFloor({ ...mirrored, keys: [{ atMs: 0, x: 0.3, y: 0.5, rotation: 0 }] }, 0.9).flip).toBe(true);
    expect('flip' in onTheFloor(prop('car', [{ atMs: 0, x: 0.3, y: 0.5 }], 'rests'), 0.9)).toBe(false);
  });

  it('a large object that drives off sets off from where the place has it, not from where its shot staged it (KI-803)', () => {
    const placed = new Map([['cast/props/van.png', [0.43]]]);
    const large = (sprite: string) => sprite === 'cast/props/van.png';
    const off = scene([prop('van', [{ atMs: 0, x: 0.61, y: 0.8 }, { atMs: 600, x: 0.61, y: 0.8 }, { atMs: 3000, x: 1.3, y: 0.8 }], 'moves')]);
    const kept = keepInPlace(off, placed, { large });
    // The keys that hold it where it starts move with it; the rest of its way is as staged.
    expect(kept.params.props[0]!.keys.map((k) => [k.atMs, k.x])).toEqual([
      [0, 0.43],
      [600, 0.43],
      [3000, 1.3],
    ]);
    expect(kept.notes).toEqual(['prop van sets off from where it stood in this place']);
    // One driving in from beyond the edge is arriving: as staged. So is a small thing pushed across, and a large one where the large are not named.
    const arriving = scene([prop('van', [{ atMs: 0, x: -0.3, y: 0.8 }, { atMs: 3000, x: 0.6, y: 0.8 }], 'moves')]);
    expect(keepInPlace(arriving, placed, { large }).params).toBe(arriving);
    const cart = scene([prop('cart', [{ atMs: 0, x: 0.61, y: 0.8 }, { atMs: 3000, x: 0.9, y: 0.8 }], 'moves')]);
    expect(keepInPlace(cart, new Map([['cast/props/cart.png', [0.43]]]), { large }).params).toBe(cart);
    expect(keepInPlace(off, placed).params).toBe(off);
    // Standing and driving off share the place's spots in the order the shot has them: the second van is the second spot's.
    const both = scene([prop('van', [{ atMs: 0, x: 0.2, y: 0.8 }], 'rests'), prop('van', [{ atMs: 0, x: 0.61, y: 0.8 }, { atMs: 3000, x: 1.3, y: 0.8 }], 'moves')]);
    expect(keepInPlace(both, new Map([['cast/props/van.png', [0.25, 0.7]]]), { large }).params.props.map((p) => p.keys[0]!.x)).toEqual([0.25, 0.7]);
  });
});

describe("the stager's rules on Say What?: count as the narration does, and a transition is a turn in the scene", () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  it('Say What? is told; History & Economics is not', () => {
    const p = choreographySystemPrompt(sayWhat);
    expect(p).toContain('COUNT AS THE NARRATION DOES: show as many of an object as the words say (two boxes are two, never four)');
    expect(p).toContain('An object set down stays where it was put');
    expect(p).toContain('NOTHING TRAVELS THROUGH THE AIR');
    expect(p).toContain('A TRANSITION SHOT IS A TURN IN THE STORY, NEVER A CARD');
    const h = choreographySystemPrompt(history);
    for (const x of ['COUNT AS THE NARRATION DOES', 'NOTHING TRAVELS', 'A TRANSITION SHOT IS']) expect(h).not.toContain(x);
  });
});
