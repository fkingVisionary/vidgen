import { RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { FRAMING_CUT, continuousFraming, framingAfter, plainCut, type LastFraming } from './framing.ts';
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

  it('a plain change of framing is kept: 1.3 times the zoom or more, or another part of the place', () => {
    const tighter = scene(HANGAR, [key(0, 1.3)]);
    expect(continuousFraming(tighter, last(HANGAR, 1))).toEqual({ params: tighter, notes: [] });
    // One end of the hangar close, then the other: a fifth of the picture in common.
    const across = scene(HANGAR, [key(0, 2, 0.2)]);
    expect(continuousFraming(across, last(HANGAR, 2, -0.2))).toEqual({ params: across, notes: [] });
    expect(FRAMING_CUT.minRatio).toBe(1.3);
    expect(FRAMING_CUT.maxShared).toBe(0.5);
  });

  it('the same picture slid across the frame at nearly the same size is a jump: it cuts in or out where that changes the shot less (KI-854)', () => {
    // Story 1: the court slid 30% of the frame down at 1.12 times (SH089 to SH090), the judge 27% across (SH092 to
    // SH093). A quarter of the frame once counted as another part of the place, with three quarters of it the same.
    // Carried on, the shot would pan 30% of the frame; cut in at 1.4 times the last zoom, it opens 25% tighter.
    const slid = continuousFraming(scene(HANGAR, [key(0, 1.513, 0.132, -0.097), key(2500, 1.6, 0.132, -0.097)]), last(HANGAR, 1.35, 0.078, 0.099));
    expect(slid.how).toBe('cut');
    expect(slid.params.camera.keys[0]).toMatchObject({ zoom: 1.89, x: 0.132, y: -0.097 });
    expect(slid.params.camera.keys[1]).toMatchObject({ atMs: 2500, zoom: 1.6, x: 0.132, y: -0.097 });
    expect(slid.notes.join(' ')).toMatch(/cuts in from the last shot's framing.*showing 75% of the same picture again, reads as a jump, and its own opening 25% tighter is a plain change of size \(KI-734, KI-854\)/);
    // Story 1's SH001 to SH002: the hangar at 2 on its right helicopter, then at 1.6 centred (42% of the frame across).
    // The camera closes no further than 2, so the cut is out, 12% wider than the shot's own (aimed as low as the set
    // allows there); the keys that only held its opening framing go with it.
    const out = continuousFraming(scene(HANGAR, [key(0, 1.6, 0, 0.153), key(500, 1.6, 0, 0.153), key(2080, 1.84, 0, 0.161)]), last(HANGAR, 2, 0.212, 0.157));
    expect(out.params.camera.keys.map((k) => [k.atMs, k.zoom, k.x, k.y])).toEqual([[0, 1.429, 0, 0.15], [500, 1.429, 0, 0.15], [2080, 1.84, 0, 0.161]]);
    expect(out.notes.join(' ')).toMatch(/cuts out .* its own opening 12% wider/);
    // Where the slide is smaller than the cut's change of size, it is carried on as before.
    const small = continuousFraming(scene(HANGAR, [key(0, 1.5, 0.08)]), last(HANGAR, 1.4, -0.03));
    expect(small.how).toBe('carried');
    expect(small.params.camera.keys[0]).toMatchObject({ zoom: 1.4, x: -0.03, y: 0 });
  });

  it('a change of zoom of most of the plain change cuts in or out; a small one is carried on (KI-854)', () => {
    // 1.2 times: carried on, the shot would zoom 20%; cut in at 1.4 times, it opens 17% tighter. The two are alike at
    // about 1.18 times (1.4 is that squared).
    const most = continuousFraming(scene(HANGAR, [key(0, 1.2)]), last(HANGAR, 1));
    expect(most).toMatchObject({ how: 'cut' });
    expect(most.params.camera.keys[0]).toMatchObject({ zoom: 1.4, x: 0, y: 0 });
    expect(continuousFraming(scene(HANGAR, [key(0, 1.17)]), last(HANGAR, 1)).params.camera.keys[0]).toMatchObject({ zoom: 1 });
    expect(FRAMING_CUT.cutRatio).toBe(1.4);
    // Its aim kept as far as the set allows at the new zoom (the set's foot below it counts).
    const low = plainCut({ zoom: 1.6, x: 0, y: 0.3 }, { zoom: 2, x: 0, y: 0.3 }, 0.1)!;
    expect(low).toMatchObject({ zoom: 1.429, y: 0.25 });
    expect(plainCut({ zoom: 1.6, x: 0, y: 0.3 }, { zoom: 2, x: 0, y: 0.3 })).toMatchObject({ zoom: 1.429, y: 0.15 });
    // Only the one in the camera's range (1 to 2): from 1.6, 1.4 times tighter is past its closest.
    expect(plainCut({ zoom: 1.7, x: 0, y: 0 }, { zoom: 1.6, x: 0, y: 0 })).toMatchObject({ zoom: 1.143 });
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

/**
 * SHORT-1 (KI-879), the owner on story 1's seventh render: "The characters seem to randomly flicked sometimes 5:18 the
 * grandma is a good example". A shot seen for under 2 s (a dip in, a push in) and a plain cut of size out of it to the
 * same place reads as its people flicking, not as a cut: out of a short shot, the next shot of the place opens on its
 * framing and moves on from it.
 */
describe('SHORT-1: out of a shot seen for under 2 s, the next shot of the place opens on its framing (KI-879)', () => {
  it('a shot seen for under 2 s says so in the framing it leaves; one seen for longer, or of unknown length, does not', () => {
    const p = scene(HANGAR, [key(0, 1.1), key(800, 1.4, 0.05)]);
    expect(framingAfter(p, 1500, 940)).toEqual({ place: HANGAR, zoom: 1.4, x: 0.05, y: 0, short: true });
    expect(framingAfter(p, 3000, 2000)).toEqual({ place: HANGAR, zoom: 1.4, x: 0.05, y: 0 });
    expect(framingAfter(p, 3000)).toEqual({ place: HANGAR, zoom: 1.4, x: 0.05, y: 0 });
    expect(FRAMING_CUT.shortSeenMs).toBe(2000);
  });

  it('a plain change of size out of it is carried on instead, and the shot moves on from there to its own framing', () => {
    // Story 1's 5:17: a seated woman pushed in on for 0.94 s, then the next shot of the place 1.43 times wider.
    const p = scene(HANGAR, [key(0, 1.4, 0.06), key(2259, 1.4, 0.06), key(4299, 1.2, 0.08)]);
    const out = continuousFraming(p, { ...last(HANGAR, 2, -0.048, 0.319), short: true });
    expect(out.how).toBe('carried');
    expect(out.params.camera.keys.map((k) => [k.atMs, k.zoom, k.x, k.y])).toEqual([
      [0, 2, -0.048, 0.319],
      [2259, 1.4, 0.06, 0],
      [4299, 1.2, 0.08, 0],
    ]);
    expect(out.notes).toEqual([expect.stringMatching(/^opens on the last shot's framing of this place and moves on from it: that shot was seen for under 2 s, .*\(SHORT-1, KI-879\)$/)]);
    // Out of a shot seen for longer, the same plain change stands (KI-854).
    expect(continuousFraming(p, last(HANGAR, 2, -0.048, 0.319))).toEqual({ params: p, notes: [] });
    // A shot with no move of its own holds the framing it opens on, and says only that.
    const held = continuousFraming(scene(HANGAR, [key(0, 1.4, 0.06)]), { ...last(HANGAR, 2), short: true });
    expect(held.params.camera.keys[0]).toMatchObject({ zoom: 2, x: 0, y: 0 });
    expect(held.notes[0]).toMatch(/^opens on the last shot's framing of this place: that shot was seen for under 2 s/);
    // Another place: a cut, as ever.
    expect(continuousFraming(p, { ...last(OFFICE, 2), short: true })).toEqual({ params: p, notes: [] });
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
