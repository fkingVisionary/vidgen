import { RenderStageParams, type StageProp, type StagePropKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { aboardIn, cabinOf, saysAboard, sentencesOver, stowedAt, type AboardOptions } from './aboard.ts';
import { buildScenes } from './build.ts';
import { closeUps, namedIn, type CloseUpOptions, type CloseUpScene, type DrawnFill, type HeardWord } from './closeups.ts';
import { continuityFlags } from './continuity.ts';
import type { PlannedScene } from './plan.ts';
import { FRAME_ASPECT } from './rules.ts';

/**
 * INSIDE-1 (KI-848): a thing the words put inside a vehicle is not set down beside it. Story 1's words over SH084 are
 * "Left inside were a GPS and zip ties": the choreographer set both on the grass by the abandoned helicopter, and the
 * later shots of the forest edge kept them there; the hand-made cut ringed the helicopter's cabin and showed the GPS in
 * a circle.
 */

const FOREST = 'cast/sets/set-forest-edge.png';
const FIELD = 'cast/sets/set-field.png';
const HELI = 'cast/props/the-abandoned-bell-206-jetranger.png';
const VAN = 'cast/props/white-van.png';
const GPS = 'cast/props/gps-unit.png';
const SEATED = 'cast/props/gps-unit-on-the-seat-no-brand-logo.png';
const TIES = 'cast/props/bundle-of-zip-ties.png';
const VEHICLES = new Map([
  [HELI, 'helicopter'],
  [VAN, 'van'],
]);
const LOOK = { ring: '#FFD700', fill: '#FFFFFF' };
const MS = 5000;

const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.84, ...o });
const prop = (id: string, sprite: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id, sprite, height: 0.02, keys: [key(0, x)], arc: 0, zIndex: 30, placement: 'rests', ...o });
const heli = (o: Partial<StageProp> = {}) => prop('h', HELI, 0.6, { height: 0.5, zIndex: 9, keys: [key(0, 0.6, { y: 0.6 })], ...o });
/** A shape for a prop to ride (a hand, a callout). */
const C1 = { id: 'c1', kind: 'ellipse', x: 0.1, y: 0.1, w: 0.05, h: 0.05, atMs: 0, rotationKeys: [], zIndex: 40 };
const scene = (props: StageProp[], background = FOREST) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors: [], props, pops: [], shapes: props.some((q) => q.attachTo === 'c1') ? [C1] : [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const shot = (id: string, p: RenderStageParams, ms = MS): CloseUpScene => ({ id, template: 'stage', startMs: 0, endMs: ms, params: p });
const said = (...words: [string, number][]): HeardWord[] => words.map(([word, ms]) => ({ word, ms }));
const opts = (o: Partial<AboardOptions> = {}): AboardOptions => ({ vehicles: VEHICLES, named: namedIn, ...o });
const aspect = (sprite: string) => (sprite === HELI ? 2 : 1);
const LEFT_INSIDE = 'Left inside were a GPS and zip ties.';
const options = (heard: Record<string, HeardWord[]>, sentences: Record<string, string[]>, o: Partial<CloseUpOptions> = {}): CloseUpOptions => ({
  heard: new Map(Object.entries(heard)),
  look: LOOK,
  motion: 'cartoon',
  aspect,
  corner: () => null,
  band: null,
  aboard: { sentences: new Map(Object.entries(sentences)), vehicles: VEHICLES },
  ok: (_i, _before, after) => after,
  ...o,
});
/** A picture drawn only where `drawn(col, row)` says, in a grid of 32. */
const fillOf = (drawn: (c: number, r: number) => boolean): DrawnFill => {
  const cells = Array.from({ length: 32 * 32 }, (_, k): number => (drawn(k % 32, Math.floor(k / 32)) ? 1 : 0));
  return { cols: 32, rows: 32, cells, total: cells.reduce((x, y) => x + y, 0) };
};

describe('what the words put inside a vehicle (KI-848)', () => {
  it('in or on a part of a vehicle, on board, or a bare "inside"', () => {
    expect(saysAboard('a single GPS unit on the seat')).toEqual({ words: 'on the seat', kind: null });
    expect(saysAboard('gps unit on the seat no brand logo')).toEqual({ words: 'on the seat', kind: null });
    expect(saysAboard(LEFT_INSIDE)).toEqual({ words: 'inside', kind: null });
    expect(saysAboard('A clean getaway with the route left on board.')).toEqual({ words: 'on board', kind: null });
    expect(saysAboard('a bag in the boot')).toEqual({ words: 'in the boot', kind: null });
    expect(saysAboard('Under the back seat was a gun')).toEqual({ words: 'Under the back seat', kind: null });
    expect(saysAboard('He climbed into the cockpit')).toEqual({ words: 'into the cockpit', kind: null });
  });

  it('in a vehicle the words name, with its kind', () => {
    expect(saysAboard('The cash was in the van.')).toEqual({ words: 'in the van', kind: 'van' });
    expect(saysAboard('the money stayed inside the helicopter')).toEqual({ words: 'inside the helicopter', kind: 'helicopter' });
    expect(saysAboard("The keys were in the car's glove box")?.kind).toBe('car');
  });

  it('not inside a place, inside a thing that is no vehicle, in a year, or on hold', () => {
    expect(saysAboard('They waited inside the hangar.')).toBeNull();
    expect(saysAboard('in the bag beside the helicopter')).toBeNull();
    expect(saysAboard('It happened in 2004.')).toBeNull();
    expect(saysAboard('Please stay on hold.')).toBeNull();
    expect(saysAboard('They left in a dash.')).toBeNull();
  });

  it('the sentences heard over each scene, as the script writes them: one heard over two shots, in both', () => {
    const words = [
      { id: 'w0', text: 'Left', startMs: 100, endMs: 300 },
      { id: 'w1', text: 'inside', startMs: 300, endMs: 600 },
      { id: 'w2', text: 'were', startMs: 600, endMs: 800 },
      { id: 'w3', text: 'GPS', written: 'GPS.', startMs: 800, endMs: 1200 },
      { id: 'w4', text: 'Zip', startMs: 4700, endMs: 4900 },
      { id: 'w5', text: 'ties', written: 'ties.', startMs: 5000, endMs: 5300 },
      { id: 'w6', text: 'Next', startMs: 6000, endMs: 6200 },
    ];
    const s = sentencesOver([{ id: 'SH084', startMs: 0, endMs: 5000 }, { id: 'SH085', startMs: 5000, endMs: 9000 }, { id: 'SH086', startMs: 9000, endMs: 9500 }], words);
    expect(s.get('SH084')).toEqual(['Left inside were GPS.', 'Zip ties.']);
    expect(s.get('SH085')).toEqual(['Zip ties.', 'Next']);
    expect(s.has('SH086')).toBe(false);
  });
});

describe('the things a shot puts inside a vehicle it stages (KI-848)', () => {
  it("by the thing's own name, a sentence that names it, or an earlier shot of the place", () => {
    expect(aboardIn(scene([prop('g', SEATED, 0.85), heli()]), opts())).toEqual([{ n: 0, vehicle: 1, by: 'name', words: 'on the seat' }]);
    expect(aboardIn(scene([prop('g', GPS, 0.85), prop('z', TIES, 0.89), heli()]), opts({ sentences: [LEFT_INSIDE] }))).toEqual([
      { n: 0, vehicle: 2, by: 'words', words: LEFT_INSIDE },
      { n: 1, vehicle: 2, by: 'words', words: LEFT_INSIDE },
    ]);
    expect(aboardIn(scene([prop('g', GPS, 0.85), heli()]), opts({ before: new Map([[GPS, HELI]]) }))).toEqual([{ n: 0, vehicle: 1, by: 'before', words: 'an earlier shot of the place' }]);
  });

  it('not one the sentence does not name, nor where the clause that names it says nothing of a vehicle', () => {
    expect(aboardIn(scene([prop('g', GPS, 0.85), heli()]), opts({ sentences: ['Left inside were zip ties.'] }))).toEqual([]);
    expect(aboardIn(scene([prop('g', GPS, 0.85), heli()]), opts({ sentences: ['The guards went inside, leaving the GPS by the door.'] }))).toEqual([]);
    // A sentence that names the vehicle puts it there across its clauses.
    expect(aboardIn(scene([prop('g', GPS, 0.85), heli()]), opts({ sentences: ['Inside the helicopter, the police found the GPS.'] }))).toHaveLength(1);
  });

  it('none where the shot stages no vehicle', () => {
    expect(aboardIn(scene([prop('g', SEATED, 0.85)]), opts())).toEqual([]);
    expect(aboardIn(scene([prop('g', SEATED, 0.85), heli({ attachTo: 'c1' })]), opts())).toEqual([]);
  });

  it('not a thing moving, flying, riding a shape, a piece of the set, or a large object', () => {
    const not = (o: Partial<StageProp>) => aboardIn(scene([prop('g', SEATED, 0.85, o), heli()]), opts());
    expect(not({ placement: 'moves' })).toEqual([]);
    expect(not({ placement: 'flies' })).toEqual([]);
    expect(not({ attachTo: 'c1' })).toEqual([]);
    expect(not({ piece: true })).toEqual([]);
    expect(aboardIn(scene([prop('g', SEATED, 0.85), heli()]), opts({ large: new Set([SEATED]) }))).toEqual([]);
  });

  it('in the vehicle of the kind the words name, else the nearest', () => {
    const p = scene([prop('g', GPS, 0.85), heli(), prop('v', VAN, 0.2, { height: 0.3 })]);
    expect(aboardIn(p, opts({ sentences: ['The GPS was in the van.'] }))[0]!.vehicle).toBe(2);
    expect(aboardIn(p, opts({ sentences: [LEFT_INSIDE] }))[0]!.vehicle).toBe(1);
    // The vehicle it was in before, wherever it stands.
    expect(aboardIn(p, opts({ before: new Map([[GPS, VAN]]) }))[0]!.vehicle).toBe(2);
  });
});

describe("where in a vehicle a thing inside it is (KI-848)", () => {
  it('the middle of the densest part of its drawing; the middle of the picture where none was read', () => {
    expect(cabinOf(undefined)).toEqual({ u: 0.5, v: 0.5 });
    // A body low on the left, thin rotor and tail elsewhere.
    const fill = fillOf((c, r) => (r >= 14 && r < 26 && c >= 4 && c < 16) || r === 4 || (r === 18 && c >= 16));
    const at = cabinOf(fill);
    expect(at.u).toBeGreaterThan(4 / 32);
    expect(at.u).toBeLessThan(16 / 32);
    expect(at.v).toBeGreaterThan(14 / 32);
    expect(at.v).toBeLessThan(26 / 32);
  });

  it("the thing staged there: the vehicle's keys moved to the spot, mirrored with it, drawn over it", () => {
    const h = heli({ keys: [key(0, 0.6, { y: 0.6 }), key(2000, 0.62, { y: 0.6, scale: 1 })] });
    const at = stowedAt(prop('g', GPS, 0.85), h, { u: 0.25, v: 0.75 }, aspect)!;
    const hw = (0.5 * 2) / FRAME_ASPECT / 2;
    expect(at.keys.map((k) => [k.atMs, k.x, k.y])).toEqual([
      [0, Math.round((0.6 - hw / 2) * 1e4) / 1e4, 0.725],
      [2000, Math.round((0.62 - hw / 2) * 1e4) / 1e4, 0.725],
    ]);
    expect(at.zIndex).toBe(10);
    expect(at.landing).toBe('none');
    const flipped = stowedAt(prop('g', GPS, 0.85), heli({ flip: true }), { u: 0.25, v: 0.75 }, aspect)!;
    expect(flipped.keys[0]!.x).toBeCloseTo(0.6 + hw / 2, 4);
  });

  it('none where the vehicle flies, turns round or is tilted', () => {
    expect(stowedAt(prop('g', GPS, 0.85), heli({ placement: 'flies' }), { u: 0.5, v: 0.5 }, aspect)).toBeNull();
    expect(stowedAt(prop('g', GPS, 0.85), heli({ turns: [1000] }), { u: 0.5, v: 0.5 }, aspect)).toBeNull();
    expect(stowedAt(prop('g', GPS, 0.85), heli({ keys: [key(0, 0.6, { y: 0.6, rotation: 8 })] }), { u: 0.5, v: 0.5 }, aspect)).toBeNull();
  });
});

describe('a thing inside a vehicle in the close-ups (KI-848)', () => {
  const sh084 = () => scene([prop('g', GPS, 0.85), prop('z', TIES, 0.89, { height: 0.06 }), heli()]);
  const sh085 = () => scene([prop('g', GPS, 0.85), heli()]);

  it('not drawn beside it; the first it names ringed on the vehicle and shown in a close-up; the rest noted', () => {
    const { moved, notes } = closeUps([shot('SH084', sh084())], options({ SH084: said(['gps', 1267], ['zip', 1500]) }, { SH084: [LEFT_INSIDE] }));
    const p = moved.get(0)!;
    expect(p.props.filter((q) => q.attachTo === undefined).map((q) => q.sprite)).toEqual([HELI]);
    const inside = p.props.find((q) => q.attachTo !== undefined)!;
    expect(inside.sprite).toBe(GPS);
    const ring = p.shapes.find((s) => s.id.endsWith('-ring'))!;
    // On the helicopter's body (its rectangle), not on the grass where the GPS was staged.
    const hw = (0.5 * 2) / FRAME_ASPECT / 2;
    expect(ring.x).toBeGreaterThan(0.6 - hw);
    expect(ring.x).toBeLessThan(0.6 + hw);
    expect(ring.y).toBeLessThan(0.84);
    expect(notes.get(0)!.join(' ')).toMatch(/gps unit is inside the abandoned bell 206 jetranger \(the words "Left inside were a GPS and zip ties\."\): not drawn beside it; named \("gps" at 1267 ms\), ringed on it/);
    expect(notes.get(0)!.join(' ')).toMatch(/bundle of zip ties is inside .*: not drawn beside it; no close-up, the shot has one already \(of gps unit\)/);
  });

  it('kept inside in the later shots of the place, not in another place', () => {
    const { moved } = closeUps([shot('SH084', sh084()), shot('SH085', sh085()), shot('SH090', scene([prop('g', GPS, 0.85), heli()], FIELD))], options({ SH084: said(['gps', 1267]) }, { SH084: [LEFT_INSIDE] }));
    expect(moved.get(1)!.props.map((q) => q.sprite)).toEqual([HELI]);
    expect(moved.has(2)).toBe(false);
  });

  it('left where it was staged, and noted, where the shot would be worse without it', () => {
    const { moved, notes } = closeUps([shot('SH084', sh084())], options({ SH084: said(['gps', 1267]) }, { SH084: [LEFT_INSIDE] }, { ok: () => null }));
    expect(moved.has(0)).toBe(false);
    expect(notes.get(0)!.join(' ')).toMatch(/gps unit is inside .*: left where it was staged/);
  });

  it('hidden with no close-up where the vehicle tilts, and noted', () => {
    const p = scene([prop('g', GPS, 0.85), heli({ keys: [key(0, 0.6, { y: 0.6, rotation: 8 })] })]);
    const { moved, notes } = closeUps([shot('SH084', p)], options({ SH084: said(['gps', 1267]) }, { SH084: [LEFT_INSIDE] }));
    expect(moved.get(0)!.props.map((q) => q.sprite)).toEqual([HELI]);
    expect(notes.get(0)!.join(' ')).toMatch(/no close-up, the vehicle flies, turns round or is tilted/);
  });

  it('without the sentences, nothing is put inside', () => {
    const { moved } = closeUps([shot('SH084', sh084())], options({ SH084: said(['gps', 1267]) }, {}, { aboard: undefined }));
    // Still staged on the grass (ringed there where there is room for its close-up).
    expect((moved.get(0) ?? sh084()).props.filter((q) => q.attachTo === undefined).map((q) => q.sprite)).toEqual([GPS, TIES, HELI]);
  });

  it('the continuity check counts a thing inside a vehicle drawn beside it (ABOARD), and not once it is inside', () => {
    const aboard = { sentences: new Map([['SH084', [LEFT_INSIDE]]]), vehicles: VEHICLES };
    const before = [shot('SH084', sh084()), shot('SH085', sh085())];
    const flags = continuityFlags(before, undefined, undefined, { aboard }).filter((f) => f.kind === 'ABOARD');
    expect(flags.map((f) => f.detail)).toEqual([
      `ABOARD SH084 gps unit: inside the abandoned bell 206 jetranger (the words "${LEFT_INSIDE}"), drawn beside it`,
      `ABOARD SH084 bundle of zip ties: inside the abandoned bell 206 jetranger (the words "${LEFT_INSIDE}"), drawn beside it`,
      'ABOARD SH085 gps unit: inside the abandoned bell 206 jetranger (it was inside in an earlier shot of the place), drawn beside it',
    ]);
    const { moved } = closeUps(before, options({ SH084: said(['gps', 1267]) }, { SH084: [LEFT_INSIDE] }));
    const after = before.map((s, i) => ({ ...s, params: moved.get(i) ?? s.params }));
    expect(continuityFlags(after, undefined, undefined, { aboard }).filter((f) => f.kind === 'ABOARD')).toEqual([]);
    // Shown inside by its close-up alone, then set down beside the vehicle in the next shot: counted.
    const back = [after[0]!, shot('SH085', sh085())];
    expect(continuityFlags(back, undefined, undefined, { aboard }).filter((f) => f.kind === 'ABOARD').map((f) => f.scene)).toEqual(['SH085']);
  });
});

describe('in the scene builder (KI-848)', () => {
  const planned = (id: string, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: 0, endMs: MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (sentences?: Map<string, string[]>) =>
    buildScenes({
      planned: [planned('SH084', scene([prop('g', GPS, 0.85), heli()]))],
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'cartoon',
      spriteAspect: aspect,
      places: { rooms: new Map(), vehicles: VEHICLES },
      closeUps: { heard: new Map([['SH084', said(['gps', 1267])]]), look: LOOK, ...(sentences ? { sentences } : {}) },
    });

  it('a thing the words put inside a vehicle is shown there, and the report says so', () => {
    const built = build(new Map([['SH084', [LEFT_INSIDE]]]));
    const p = built.final[0]!.params as RenderStageParams;
    expect(p.props.filter((q) => q.attachTo === undefined).map((q) => q.sprite)).toEqual([HELI]);
    expect(p.props.some((q) => q.sprite === GPS && q.attachTo !== undefined)).toBe(true);
    expect(built.reports[0]!.notes.filter((n) => n.includes('KI-848'))).toHaveLength(1);
  });

  it('without the sentences, it stays where it was staged', () => {
    const p = build().final[0]!.params as RenderStageParams;
    expect(p.props.some((q) => q.sprite === GPS && q.attachTo === undefined)).toBe(true);
  });
});
