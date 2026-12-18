import { RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { FRAMING_CUT, continuousFraming, framingAfter, type LastFraming } from './framing.ts';
import type { PlannedScene } from './plan.ts';

/**
 * CUT-5 (KI-734): story 1's hand-made cut first changed the zoom or the aim by a few percent at cuts between shots of
 * one place (the hangar, the office, the depot, the court), so the room twitched at the cut. The cut carried the camera
 * on, changed the framing plainly, or dissolved; the scene builder now carries the camera on.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const OFFICE = 'cast/sets/set-simple-rkp-office-desk.png';

const actor = (id: string, character: string, x: number): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${character}/base.png` }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'here' },
  hops: [],
  talk: [],
  zIndex: 10,
});
const key = (atMs: number, zoom: number, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const scene = (background: string, keys: StageCameraKey[], actors: StageActor[] = [actor('a1', 'crew-1', 0.5)]) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys }, effects: [] });
const last = (place: string, zoom: number, x = 0, y = 0): LastFraming => ({ place, zoom, x, y });

describe('a cut within one place carries the camera on (KI-734)', () => {
  it('a shot that would open 10% tighter on the same place opens on the last framing; its own move is kept', () => {
    const p = scene(HANGAR, [key(0, 1.1), key(2000, 1.25, 0.05)]);
    const r = continuousFraming(p, last(HANGAR, 1));
    expect(r.params.camera.keys[0]).toMatchObject({ atMs: 0, zoom: 1, x: 0, y: 0 });
    expect(r.params.camera.keys[1]).toEqual(p.camera.keys[1]);
    expect(r.notes.join(' ')).toMatch(/last shot's framing.*10%.*jump \(KI-734\)/);
  });

  it('a small change of aim alone is a jump too', () => {
    const r = continuousFraming(scene(HANGAR, [key(0, 1.2, 0.05, 0)]), last(HANGAR, 1.2, 0, 0));
    expect(r.params.camera.keys[0]).toMatchObject({ zoom: 1.2, x: 0, y: 0 });
  });

  it('half a percent of the frame is a jump too; under the keys\' rounding at the closest zoom is the same (KI-849)', () => {
    // Story 1: 0.3% to 0.5% of the frame at four straight cuts within one place, once read as the same framing (1%).
    const r = continuousFraming(scene(HANGAR, [key(0, 1.68, 0.114, 0.161)]), last(HANGAR, 1.68, 0.111, 0.161));
    expect(r.params.camera.keys[0]).toMatchObject({ zoom: 1.68, x: 0.111, y: 0.161 });
    const rounded = scene(HANGAR, [key(0, 2, 0.1)]);
    expect(continuousFraming(rounded, last(HANGAR, 2, 0.1009))).toEqual({ params: rounded, notes: [] });
    expect(FRAMING_CUT.same).toBe(0.002);
  });

  it('a plain change of framing is kept: 1.3 times the zoom or more, or a quarter of the frame across', () => {
    const tighter = scene(HANGAR, [key(0, 1.3)]);
    expect(continuousFraming(tighter, last(HANGAR, 1))).toEqual({ params: tighter, notes: [] });
    const across = scene(HANGAR, [key(0, 1.5, 0.15)]);
    expect(continuousFraming(across, last(HANGAR, 1.4, -0.03))).toEqual({ params: across, notes: [] });
    expect(FRAMING_CUT.minRatio).toBe(1.3);
  });

  it('the same framing, another place, or no shot before: unchanged', () => {
    const same = scene(HANGAR, [key(0, 1.2, 0.02)]);
    expect(continuousFraming(same, last(HANGAR, 1.2, 0.02))).toEqual({ params: same, notes: [] });
    const p = scene(HANGAR, [key(0, 1.1)]);
    expect(continuousFraming(p, last(OFFICE, 1))).toEqual({ params: p, notes: [] });
    expect(continuousFraming(p, null)).toEqual({ params: p, notes: [] });
  });

  it('a shot ends where its camera ends', () => {
    expect(framingAfter(scene(HANGAR, [key(0, 1), key(2000, 1.2, 0.08)]), 3000)).toEqual({ place: HANGAR, zoom: 1.2, x: 0.08, y: 0 });
    expect(framingAfter(RenderStageParams.parse({ set: { colour: '#ffffff' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [key(0, 1)] }, effects: [] }), 3000)).toBeNull();
  });
});

describe('the scene builder carries the camera on between shots of one place (with places)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + 3000, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const scenes = [
    planned('SH001', 0, scene(HANGAR, [key(0, 1.1)])),
    planned('SH002', 3000, scene(HANGAR, [key(0, 1.18)])),
    planned('SH003', 6000, scene(OFFICE, [key(0, 1.1)], [actor('a1', 'officer', 0.5)])),
    planned('SH004', 9000, scene(HANGAR, [key(0, 1.15)])),
  ];
  const all = new Set(scenes.flatMap((s) => [(s.params as RenderStageParams).set.background!, ...(s.params as RenderStageParams).actors.map((a) => a.poses[0]!.sprite)]));
  const places = { rooms: new Map([[OFFICE, true], [HANGAR, false]]), vehicles: new Map<string, string>() };
  const build = (withPlaces: boolean) => buildScenes({ planned: scenes, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', ...(withPlaces ? { places } : {}) });
  const firstZoom = (b: ReturnType<typeof build>, i: number) => (b.final[i]!.params as RenderStageParams).camera.keys[0]!.zoom;
  const lastZoom = (b: ReturnType<typeof build>, i: number) => framingAfter(b.final[i]!.params as RenderStageParams, 3000)!.zoom;

  it('the second hangar shot opens where the first ended; after the office the hangar may open anew', () => {
    const built = build(true);
    expect(firstZoom(built, 1)).toBeCloseTo(lastZoom(built, 0), 6);
    expect(built.reports[1]!.notes.join(' ')).toMatch(/KI-734/);
    expect(built.reports[3]!.notes.join(' ')).not.toMatch(/KI-734/);
  });

  it('without places, every shot keeps its own framing', () => {
    const built = build(false);
    expect(built.reports.map((r) => r.notes.join(' ')).join(' ')).not.toMatch(/KI-734/);
  });
});
