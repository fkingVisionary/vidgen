import type { RenderStageParams } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { FLOORS_LINE, KEEP_CLEAR_LINE, SOLIDS_LINE, STAND_LINE, SURFACES_CLEAR_PROMPT_VERSION, SurfacesOutput, cleanSurfaces, restingPlace, settleProps, settleReachOf, storedSurfaces, surfacesClearSystemPrompt, surfacesSystemPrompt } from './surfaces.ts';
import { popRange } from './plan.ts';
import { STAGED_ADULT } from './set-scale.ts';
import { FIXTURE } from './direction.ts';

const tavern = { floorY: 0.95, surfaces: [{ label: 'long table', y: 0.6, x0: 0.3, x1: 0.75 }, { label: 'mantel', y: 0.4, x0: 0.8, x1: 0.95 }] };
const prop = (id: string, keys: { atMs: number; x: number; y: number; rotation?: number }[], placement: 'rests' | 'moves') => ({ id, sprite: 'cast/props/x.png', height: 0.1, keys, arc: 40, zIndex: 31, placement });
const scene = (props: ReturnType<typeof prop>[]) => ({ set: { colour: '#000', background: 'cast/sets/tavern.png' }, actors: [], props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] }, effects: [] }) as unknown as RenderStageParams;

describe('props obey gravity', () => {
  it('a resting prop sits on the surface under it, its bottom on the top edge, behind the actors', () => {
    const r = settleProps(scene([prop('pipe', [{ atMs: 0, x: 0.5, y: 0.35 }], 'rests')]), tavern);
    const p = r.params.props[0]!;
    expect(p.keys).toEqual([{ atMs: 0, x: 0.5, y: 0.55, rotation: 0 }]);
    expect(p.zIndex).toBeLessThan(10);
    expect(r.notes[0]).toMatch(/rests on long table/);
  });

  it('a prop beside a surface slides onto it; with no surface near it rests on the floor', () => {
    expect(restingPlace(0.25, 0.1, tavern)).toMatchObject({ on: 'long table', y: 0.55 });
    expect(restingPlace(0.05, 0.1, { floorY: 0.95, surfaces: [] })).toMatchObject({ on: 'the floor', y: 0.9 });
    expect(restingPlace(0.5, 0.1, null)).toMatchObject({ on: 'the floor' });
  });

  it('is moved onto a table no further aside than a quarter of the frame, and less where people are drawn smaller (KI-983)', () => {
    const room = { floorY: 0.95, surfaces: [{ label: 'desk', y: 0.6, x0: 0.6, x1: 0.8 }], stand: { y: 0.95, x0: 0, x1: 1, person: STAGED_ADULT } };
    const wide = { ...room, stand: { y: 0.95, x0: 0, x1: 1, person: STAGED_ADULT / 3 } };
    expect([settleReachOf(null), settleReachOf(room), settleReachOf({ ...room, stand: { y: 0.95, x0: 0, x1: 1, person: 0.9 } })]).toEqual([0.25, 0.25, 0.25]);
    expect(settleReachOf(wide)).toBeCloseTo(0.25 / 3, 9);
    // 0.18 of the frame to the desk: near in a room, two people away on a wide place.
    expect(restingPlace(0.45, 0.1, room)).toMatchObject({ on: 'desk' });
    expect(restingPlace(0.45, 0.1, wide)).toEqual({ x: 0.45, y: 0.9, on: 'the floor' });
    // Beside it, and over it, in the wide place too.
    expect(restingPlace(0.58, 0.1, wide)).toMatchObject({ on: 'desk' });
    expect(restingPlace(0.61, 0.1, wide)).toMatchObject({ on: 'desk' });
    // Never more than the quarter, measured to where it lies.
    expect(restingPlace(0.36, 0.1, room)).toMatchObject({ on: 'the floor' });
  });

  it('goes by how wide its drawing is, not by its height (KI-983)', () => {
    const room = { floorY: 0.95, surfaces: [{ label: 'side table', y: 0.6, x0: 0.6, x1: 0.72 }] };
    const settle = (shape: number | null) => settleProps(scene([prop('p1', [{ atMs: 0, x: 0.66, y: 0.3 }], 'rests')]), room, false, undefined, () => shape).params.props[0]!.keys[0]!;
    // 0.1 tall: three times as wide as tall is 0.169 of the frame, and the table is 0.12.
    expect(settle(3)).toMatchObject({ x: 0.66, y: 0.9 });
    expect(settle(1)).toMatchObject({ x: 0.66, y: 0.55 });
    // A drawing whose shape is not known: as before.
    expect(settle(null)).toEqual(settleProps(scene([prop('p1', [{ atMs: 0, x: 0.66, y: 0.3 }], 'rests')]), room).params.props[0]!.keys[0]!);
    // A wide thing at the frame's edge lies inside it; a tall narrow one is not stood on a table too small for its height.
    expect(restingPlace(0.02, 0.1, null, false, 0.3).x).toBe(0.15);
    expect(restingPlace(0.66, 0.6, room, false, 0.05)).toMatchObject({ on: 'the floor' });
  });

  it('says so where a thing was moved aside by more than half a person (KI-983)', () => {
    const room = { floorY: 0.95, surfaces: [{ label: 'desk', y: 0.6, x0: 0.6, x1: 0.8 }], stand: { y: 0.95, x0: 0, x1: 1, person: STAGED_ADULT } };
    const note = (x: number) => settleProps(scene([prop('p1', [{ atMs: 0, x, y: 0.35 }], 'rests')]), room).notes[0];
    expect(note(0.59)).toBe('prop p1 rests on desk');
    expect(note(0.45)).toBe('prop p1 rests on desk, 0.172 of the frame to the side of where it was staged (more than half a person)');
  });

  it('a thrown prop that stops in the frame lands on a surface; one that flies out keeps its path', () => {
    const landed = settleProps(scene([prop('chalk', [{ atMs: 0, x: 0.1, y: -0.2 }, { atMs: 900, x: 0.5, y: 0.3, rotation: 170 }], 'moves')]), tavern).params.props[0]!;
    expect(landed.keys[1]).toMatchObject({ x: 0.5, y: 0.55, rotation: 180 });
    const gone = prop('coin', [{ atMs: 0, x: 0.5, y: 0.5 }, { atMs: 900, x: 1.2, y: 0.4 }], 'moves');
    expect(settleProps(scene([gone]), tavern).params.props[0]!.keys).toEqual(gone.keys);
  });

  it('keeps only plausible surfaces from the vision answer', () => {
    const c = cleanSurfaces({ floorY: 0.2, surfaces: [{ label: 'sky', y: 0.1, x0: 0, x1: 1 }, { label: 'table', y: 0.62, x0: 0.7, x1: 0.3 }, { label: 'crumb', y: 0.7, x0: 0.5, x1: 0.52 }] });
    expect(c.floorY).toBe(0.95);
    expect(c.surfaces).toEqual([{ label: 'table', y: 0.62, x0: 0.3, x1: 0.7 }]);
  });

  it('parts of a place are never props; long pops stay inside the frame', () => {
    expect(FIXTURE.test('frosted-leaded-window-pane')).toBe(true);
    expect(FIXTURE.test('tavern door')).toBe(true);
    expect(FIXTURE.test('clay-pipe')).toBe(false);
    const [lo, hi] = popRange('THIJS (INVENTED)', 90);
    expect(lo).toBeGreaterThan(0.15);
    expect(hi).toBeLessThan(0.85);
  });
});

describe('pops never print over each other', () => {
  it('moves a later overlapping pop down, drops it when there is no room', async () => {
    const { separatePops } = await import('./plan.ts');
    const pop = (text: string, atMs: number, x: number, y: number) => ({ atMs, x, y, text, size: 90, colour: '#fff', rotation: 0 });
    const notes: string[] = [];
    const r = separatePops([pop('A TAVERN', 0, 0.6, 0.2), pop('CREDIT: 1637 SATIRE', 500, 0.65, 0.2), pop('LATER', 6000, 0.6, 0.2)], 5000, notes);
    expect(r.map((p) => p.text)).toEqual(['A TAVERN', 'CREDIT: 1637 SATIRE', 'LATER']);
    expect(r[1]!.y).toBeGreaterThan(0.25);
    expect(r[2]!.y).toBe(0.2);
    const full = separatePops([pop('ONE', 0, 0.5, 0.7), pop('TWO', 0, 0.5, 0.7)], 5000, []);
    expect(full.map((p) => p.text)).toEqual(['ONE']);
  });
});

describe('the cast takes the set light', () => {
  it('dims and tints the sprites like a dark or warm set, leaves a bright neutral set alone', async () => {
    const { ambientFromMean } = await import('./surfaces.ts');
    const night = ambientFromMean({ r: 0.25, g: 0.3, b: 0.42 })!;
    expect(night.b).toBeGreaterThan(night.r);
    expect(Math.max(night.r, night.g, night.b)).toBeLessThan(0.9);
    const fire = ambientFromMean({ r: 0.6, g: 0.4, b: 0.25 })!;
    expect(fire.r).toBeGreaterThan(fire.b);
    expect(ambientFromMean({ r: 0.62, g: 0.6, b: 0.6 })).toBeNull();
    // Never darker than 0.35 of daylight in any channel.
    const black = ambientFromMean({ r: 0, g: 0, b: 0 })!;
    expect(Math.min(black.r, black.g, black.b)).toBeGreaterThanOrEqual(0.35);
  });
});

describe('the vehicles painted in a set are mapped, so people are not stood in front of them (STAGE-1b)', () => {
  it('the cut-out cartoon asks for them in one more line (and where its people stand, KI-694, its other floors, KI-781, and its solid things, KI-709); the call without it is word for word as it was', () => {
    expect(surfacesClearSystemPrompt()).toBe(`${surfacesSystemPrompt()}\n${KEEP_CLEAR_LINE}\n${STAND_LINE}\n${FLOORS_LINE}\n${SOLIDS_LINE}`);
    expect(surfacesSystemPrompt()).not.toContain('keepClear');
    expect(KEEP_CLEAR_LINE).toMatch(/helicopters/);
    expect(SurfacesOutput.safeParse({ floorY: 0.9, surfaces: [] }).success).toBe(true);
    expect(SurfacesOutput.safeParse({ floorY: 0.9, surfaces: [], keepClear: [{ label: 'helicopter', x0: 0.1, x1: 0.4 }] }).success).toBe(true);
  });

  it('each one by its body across and all of it as drawn, its blades and wings included (KI-748: a blade tip barely in a frame)', () => {
    expect(KEEP_CLEAR_LINE).toContain('x0–x1 of its body across (its rotor blades, wings and anything else sticking out of it left out), and box: x0, y0, x1, y1 around all of it as drawn, its rotor blades, wings and anything else sticking out of it included.');
    expect(SURFACES_CLEAR_PROMPT_VERSION).toMatch(/-1\.4-/);
    const heli = { label: 'helicopter', x0: 0.183, x1: 0.36, box: { x0: 0.15, y0: 0.505, x1: 0.418, y1: 0.75 } };
    expect(SurfacesOutput.safeParse({ floorY: 0.9, surfaces: [], keepClear: [heli] }).success).toBe(true);
    expect(SurfacesOutput.safeParse({ floorY: 0.9, surfaces: [], keepClear: [{ ...heli, box: { x0: 0.15, x1: 0.418 } }] }).success).toBe(false);
    const clean = (box: { x0: number; y0: number; x1: number; y1: number }, x0 = 0.183, x1 = 0.36) => cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [{ label: 'helicopter', x0, x1, box }] }).keepClear![0]!.box;
    expect(clean(heli.box)).toEqual(heli.box);
    // Inside the picture and ordered.
    expect(clean({ x0: 0.418, y0: 0.75, x1: -0.1, y1: 0.505 })).toEqual({ x0: 0, y0: 0.505, x1: 0.418, y1: 0.75 });
    // A little short of its body (within 0.05): it holds the body all the same.
    expect(clean({ x0: 0.2, y0: 0.5, x1: 0.4, y1: 0.75 })).toEqual({ x0: 0.183, y0: 0.5, x1: 0.4, y1: 0.75 });
    // Not around its body, or a speck: its body's stretch and the picture's whole height.
    expect(clean({ x0: 0.5, y0: 0.5, x1: 0.7, y1: 0.75 })).toEqual({ x0: 0.183, y0: 0, x1: 0.36, y1: 1 });
    expect(clean({ x0: 0.15, y0: 0.5, x1: 0.418, y1: 0.51 })).toEqual({ x0: 0.183, y0: 0, x1: 0.36, y1: 1 });
    // Not given: the same.
    expect(cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [{ label: 'van', x0: 0.6, x1: 0.9 }] }).keepClear).toEqual([{ label: 'van', x0: 0.6, x1: 0.9, box: { x0: 0.6, y0: 0, x1: 0.9, y1: 1 } }]);
  });

  it('keeps plausible spans only: inside the picture, ordered, neither a speck nor the whole place', () => {
    const c = cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [{ label: 'helicopter', x0: 0.45, x1: -0.05 }, { label: 'bolt', x0: 0.5, x1: 0.52 }, { label: 'hangar', x0: 0, x1: 1 }, { label: 'van', x0: 0.6, x1: 0.9 }] });
    expect(c.keepClear).toEqual([
      { label: 'helicopter', x0: 0, x1: 0.45, box: { x0: 0, y0: 0, x1: 0.45, y1: 1 } },
      { label: 'van', x0: 0.6, x1: 0.9, box: { x0: 0.6, y0: 0, x1: 0.9, y1: 1 } },
    ]);
    expect(cleanSurfaces({ floorY: 0.9, surfaces: [], keepClear: [] }).keepClear).toEqual([]);
    expect('keepClear' in cleanSurfaces({ floorY: 0.9, surfaces: [] })).toBe(false);
  });

  it('a set mapped before is mapped again once for its vehicles; one mapped with them (none, too), where its people stand (KI-694), its other floors (KI-781) and its solid things (KI-709) is reused', () => {
    const before = { floorY: 0.9, surfaces: [] };
    expect(storedSurfaces(before, false)).toEqual(before);
    expect(storedSurfaces(before, true)).toBeNull();
    expect(storedSurfaces({ ...before, keepClear: [] }, true)).toBeNull();
    expect(storedSurfaces({ ...before, keepClear: [], stand: null }, true)).toBeNull();
    expect(storedSurfaces({ ...before, keepClear: [], stand: null, floors: [] }, true)).toBeNull();
    expect(storedSurfaces({ ...before, keepClear: [], stand: null, floors: [], solids: [] }, true)).toEqual({ ...before, keepClear: [], stand: null, floors: [], solids: [] });
    expect(storedSurfaces(null, false)).toBeNull();
    // A vehicle mapped before all of it was asked (KI-748): read again once.
    const all = { ...before, stand: null, floors: [], solids: [] };
    expect(storedSurfaces({ ...all, keepClear: [{ label: 'van', x0: 0.6, x1: 0.9 }] }, true)).toBeNull();
    const van = { label: 'van', x0: 0.6, x1: 0.9, box: { x0: 0.58, y0: 0.5, x1: 0.92, y1: 0.8 } };
    expect(storedSurfaces({ ...all, keepClear: [van] }, true)).toEqual({ ...all, keepClear: [van] });
  });

  it('a set painted again is read again: a reading is reused only for the picture it was read from (KI-788)', () => {
    const read = { floorY: 0.9, surfaces: [], keepClear: [], stand: null, floors: [], solids: [] };
    const key = 'library/channels/c1/sets/court-v2.png';
    expect(storedSurfaces({ ...read, from: key }, true, key)).toEqual({ ...read, from: key });
    // Read from the picture it had before, or before the picture was kept with it: read again.
    expect(storedSurfaces({ ...read, from: 'library/channels/c1/sets/court-v1.png' }, true, key)).toBeNull();
    expect(storedSurfaces(read, true, key)).toBeNull();
    // Not asked (the set anchor, read each render): as it was.
    expect(storedSurfaces({ ...read, from: 'library/channels/c1/sets/court-v1.png' }, true)).toEqual({ ...read, from: 'library/channels/c1/sets/court-v1.png' });
  });
});
