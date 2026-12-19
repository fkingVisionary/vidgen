import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, type StageActor, type StageCameraKey, type StageProp, type StagePropKey } from '@docengine/core';
import { FLIGHT_MOTION, cameraAt, propAt, propMirroredAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { continuityFlags } from './continuity.ts';
import { CastReviewOutput, FLIGHT_OBJECTS_RULE, FRONTS_REVIEW_LINE, LARGE_OBJECTS_RULE, artDirectionSystemPrompt, castReviewPrompt, checkCastPlan, type ArtDirectionOutput, type ReviewProp, type SheetItem } from './direction.ts';
import { FLIGHT, aloftSpans, flightReport, flightsCut, type Flight, type SetSky } from './flight.ts';
import { FLIGHT_LOOK_LINE, SCALE_LOOK_LINE, castOnScreen, lookSystemPrompt } from './look.ts';
import { VEHICLE_KINDS, flyingKindOf } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { FLIGHT_STAGING_RULE, LARGE_STAGING_RULE, choreographySystemPrompt, planBrief } from './prompts.ts';
import { SCALE_PROMPT_SUFFIX } from './scale.ts';
import { PEOPLE_MIN_SHARE, presentShare, stagingProblems, type CheckedScene } from './staging.ts';
import type { CastIndex } from './types.ts';

/**
 * KI-802 (SW-066) through the scene builder, the staging rules and the prompts: an aircraft the choreographer stages
 * in the air is flown in its set's open sky, carried from shot to shot exactly as it was (its place, its size, the way
 * it faced, its rise and fall), kept whole by every camera, counted as the story's people being in the shot, and asked
 * for in words only on the cut-out cartoon without a guide.
 */

const YARD = 'cast/sets/set-depot-yard.png';
/** A strip of sky over low roofs: what flies in it is drawn very small. */
const STRIP = 'cast/sets/set-low-roofs.png';
const FOREST = 'cast/sets/set-forest-edge.png';
const OFFICE = 'cast/sets/set-office.png';
const HELI = 'cast/props/helicopter.png';
const CAR = 'cast/props/car.png';
const OPEN: SetSky = { bottom: 0.33, open: 1 };
const SHALLOW: SetSky = { bottom: 0.13, open: 1 };
const flight: Flight = { kind: (sprite) => (sprite === HELI ? 'helicopter' : undefined), sky: (bg) => (bg === YARD ? OPEN : bg === STRIP ? SHALLOW : bg === FOREST || bg === OFFICE ? null : undefined), front: () => 'left' };
const ASPECT = (p: string) => (p === HELI ? 1.5 : p === CAR ? 2 : 0.5);
const MS = 4000;
/** How the helicopter is drawn in the yard's sky: 48% of its size on the ground. */
const AIR = { scale: 0.48 };
const key = (atMs: number, x: number, y: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y, ...o });
const heli = (id: string, keys: StagePropKey[], o: Partial<StageProp> = {}): StageProp => ({ id, sprite: HELI, height: 0.5, keys, arc: 0, zIndex: 9, placement: 'flies', ...o });
const cam = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const scene = (props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: YARD, colour: '#ffffff' }, actors: [], props, pops: [], shapes: [], camera: { keys: [cam(0)] }, effects: [], ...o });
const PAST = [key(0, -0.2, 0.1), key(MS, 1.2, 0.1)];
/** Hanging over the yard. */
const HANGS = [key(0, 0.6, 0.1)];
const robber = () => [actor('robber', 0.3)];
const two = () => [actor('robber', 0.42), actor('guard', 0.6)];
const planned = (id: string, startMs: number, endMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
/** The scenes built, each `ms` long. */
const build = (scenes: RenderStageParams[], o: Partial<Parameters<typeof buildScenes>[0]> = {}, ms = MS) =>
  buildScenes({
    planned: scenes.map((p, i) => planned(`SH00${i + 1}`, i * ms, (i + 1) * ms, p)),
    has: () => true,
    anchorPath: null,
    ambient: new Map(),
    surfaces: new Map(),
    maxHold: 60_000,
    motion: 'calm',
    grounded: true,
    spriteAspect: ASPECT,
    places: { rooms: new Map([[YARD, false], [STRIP, false], [FOREST, false], [OFFICE, true]]), vehicles: new Map([[HELI, 'helicopter'], [CAR, 'car']]) },
    flight,
    ...o,
  });
type Built = ReturnType<typeof build>;
const paramsOf = (b: Built, i: number) => b.final[i]!.params as RenderStageParams;
const propsOf = (b: Built, i: number) => paramsOf(b, i).props;
const notesOf = (b: Built, i: number) => b.reports[i]!.notes.join(' | ');
const report = (b: Built) => flightReport(b.final, flight, b.flights, { aspect: ASPECT });

describe('an aircraft staged in the air, through the scene builder (KI-802)', () => {
  it("is flown across its set's open sky, nose first, the camera on the whole place", () => {
    const b = build([scene([heli('p1', PAST)], { camera: { keys: [cam(0, 1.3, 0.1, 0.05)] } })]);
    expect(propsOf(b, 0)).toEqual([heli('p1', [key(0, -0.2, 0.156, AIR), key(MS, 1.2, 0.156, AIR)], { landing: 'none', flip: true, flight: { bob: 0.03 } })]);
    expect(paramsOf(b, 0).camera.keys).toEqual([cam(0)]);
    expect(b.reports[0]!.notes).toEqual(expect.arrayContaining(['the camera shows the whole place: something flies in this shot (KI-802)', expect.stringMatching(/^prop p1 \(helicopter\) flies in the set's open sky .*, mirrored to go nose first \(KI-802\)$/)]));
    expect([...b.flights]).toEqual([]);
    // What the render reports of it: one aircraft in the air, nose first, whole in the frame.
    expect(report(b).check).toEqual({ name: 'flight', ok: true, detail: '1 aircraft in the air in 1 shot(s)' });
    // In the picture's sky all the way across, its rise and fall with it.
    for (let ms = 700; ms <= 3400; ms += 300) {
      const at = propAt(propsOf(b, 0)[0]!, ms, 'calm')!;
      expect(at.x).toBeGreaterThan(0);
      expect(at.x).toBeLessThan(1);
      expect(at.y + 0.5 * at.scale * (0.5 + 0.03)).toBeLessThanOrEqual(OPEN.bottom);
    }
  });

  it('where it cannot fly it stands on the ground or is left out, and the render says how many', () => {
    // A room: left out.
    const room = build([scene([heli('p1', PAST)], { set: { background: OFFICE, colour: '#ffffff' }, actors: [actor('clerk', 0.5)] })]);
    expect(propsOf(room, 0)).toEqual([]);
    expect([...room.flights]).toEqual([['SH001', { grounded: 0, left: 1 }]]);
    expect(room.reports[0]!.notes).toEqual(expect.arrayContaining(['prop p1 (helicopter) left out: no helicopter flies inside a room (KI-802)']));
    // Outdoors under the trees, a take-off: it stands where it would have lifted off from.
    const forest = build([scene([heli('p1', [key(0, 0.6, 0.85), key(3000, 1.2, 0.1)])], { set: { background: FOREST, colour: '#ffffff' } })]);
    expect(propsOf(forest, 0)).toHaveLength(1);
    expect(propsOf(forest, 0)[0]).toMatchObject({ placement: 'rests', keys: [{ atMs: 0, x: 0.6, y: 0.7 }] });
    expect(propsOf(forest, 0)[0]!.flight).toBeUndefined();
    expect([...forest.flights]).toEqual([['SH001', { grounded: 1, left: 0 }]]);
    expect(report(forest).check).toMatchObject({ ok: true, detail: '0 aircraft in the air in 0 shot(s); 1 asked to fly where it cannot (a set with no open sky), standing on the ground instead' });
    expect(report(room).check).toMatchObject({ ok: false });
  });

  it('a render that knows nothing of flight (no sky read) puts it back under gravity: nothing is left hanging', () => {
    const b = build([scene([heli('p1', HANGS)])], { flight: undefined });
    const all = propsOf(b, 0);
    expect(all.every((p) => p.placement !== 'flies' && !p.flight)).toBe(true);
    // On the floor line, or out of the picture: never in the air.
    for (const p of all) expect(p.keys.at(-1)!.y + p.height / 2).toBeCloseTo(0.95, 2);
  });
});

// ── From shot to shot ────────────────────────────────────────────────────────────────────────────────────────────

describe('at a cut within one place, what flies carries on exactly as it was (KI-802)', () => {
  it('left hanging over a place, it hangs on in the next shot of it: its place, its size, its rise and fall unbroken', () => {
    const b = build([scene([heli('p1', HANGS)], { actors: robber() }), scene([], { actors: robber() })]);
    const first = propsOf(b, 0)[0]!;
    expect(first.keys).toEqual([key(0, 0.6, 0.156, AIR)]);
    const phase = MS % FLIGHT_MOTION.bobMs;
    expect(propsOf(b, 1)).toEqual([{ id: 'kept1', sprite: HELI, height: 0.5, keys: [key(0, 0.6, 0.156, AIR)], arc: 0, zIndex: 9, placement: 'flies', flight: { bob: 0.03, phase } }]);
    // One frame on it is where it was, as far into its rise and fall (which would start again without the phase).
    const [end, start] = [propAt(first, MS - 1, 'calm')!, propAt(propsOf(b, 1)[0]!, 0, 'calm')!];
    expect(start).toMatchObject({ x: end.x, y: end.y, scale: end.scale });
    expect(Math.abs(end.bounce)).toBeGreaterThan(0.01);
    expect(start.bounce).toBeCloseTo(end.bounce, 3);
    expect(continuityFlags(b.final)).toEqual([]);
    // Counted in both shots.
    expect(report(b).check).toMatchObject({ ok: true, detail: '2 aircraft in the air in 2 shot(s)' });
  });

  it('a hover over a strip of sky, flown lower to be seen (KI-872), is still there in the next shot', () => {
    const set = { background: STRIP, colour: '#ffffff' };
    const b = build([scene([heli('p1', HANGS)], { set, actors: robber() }), scene([], { set, actors: robber() })]);
    // As large as over an open sky (story 1's fifth render drew it 0.11 of the frame tall over such a strip), in front
    // of the roofs under it; carried on exactly so.
    expect(propsOf(b, 0)[0]!.keys).toEqual([key(0, 0.6, 0.156, AIR)]);
    expect(propsOf(b, 1)).toMatchObject([{ id: 'kept1', placement: 'flies', keys: [key(0, 0.6, 0.156, AIR)] }]);
    expect(continuityFlags(b.final)).toEqual([]);
  });

  it('what hangs on is framed as its shot frames its own staging: a close shot of the people under it stays close', () => {
    const close = [cam(0, 1.4, 0, 0.14)];
    const b = build([scene([heli('p1', HANGS)], { actors: two() }), scene([], { actors: two(), camera: { keys: close } })]);
    expect(propsOf(b, 1)).toMatchObject([{ id: 'kept1', keys: [key(0, 0.6, 0.156, AIR)] }]);
    expect(paramsOf(b, 1).camera.keys).toEqual(close);
    // Not a flight the shot staged: nothing of it is counted as cut off.
    expect(report(b).check).toMatchObject({ ok: true });
  });

  it('left standing in a place, it lifts off from there when the next shot flies it: it stands a beat, turns and goes', () => {
    const rest = heli('p1', [key(0, 0.6, 0.9)], { placement: 'rests' });
    const b = build([scene([rest], { actors: robber() }), scene([heli('p1', PAST)], { actors: robber() })]);
    const stood = propsOf(b, 0)[0]!.keys[0]!;
    expect(stood).toMatchObject({ x: 0.6, y: 0.7 });
    const [flown, ...more] = propsOf(b, 1);
    expect(more).toEqual([]);
    // Its drawing faces left and it leaves to the right: as it stood in the cut's own frame, turned round a beat later.
    expect(flown!.keys).toEqual([key(0, 0.6, 0.7), key(FLIGHT.turnMs, 0.6, 0.7), key(MS, 1.2, 0.156, AIR)]);
    expect(flown!.flip).toBeUndefined();
    expect(flown!.turns).toEqual([FLIGHT.turnMs]);
    expect(flown!.flight).toEqual({ bob: 0.03, groundY: 0.7 });
    expect(notesOf(b, 1)).toContain('lifting off from where the shot before left it standing');
    expect(continuityFlags(b.final)).toEqual([]);
  });

  it('left hanging, it flies on from there in the shot that stages it: no jump, no second take-off, nose first each way', () => {
    // Staged to hang at another spot for a second and then leave to the right.
    const b = build([scene([heli('p1', HANGS)], { actors: robber() }), scene([heli('p1', [key(0, 0.3, 0.2), key(1000, 0.3, 0.2), key(MS, 1.2, 0.1)])], { actors: robber() })]);
    const [on, ...more] = propsOf(b, 1);
    // The one helicopter: not also carried on as an object left.
    expect(more).toEqual([]);
    // From exactly where it hung to where it is staged (to the left: the way its drawing faces), then round and away.
    expect(on!.keys).toEqual([key(0, 0.6, 0.156, AIR), key(1000, 0.3, 0.175, AIR), key(MS, 1.2, 0.156, AIR)]);
    expect(on!.flip).toBeUndefined();
    expect(on!.turns).toEqual([1000]);
    expect(on!.flight).toEqual({ bob: 0.03, phase: MS % FLIGHT_MOTION.bobMs });
    expect(notesOf(b, 1)).toContain('carrying on from where the shot before left it in the air');
    expect(continuityFlags(b.final)).toEqual([]);
    expect(report(b).check).toMatchObject({ ok: true, detail: '2 aircraft in the air in 2 shot(s)' });
  });

  it('what flew in mirrored is mirrored still at the cut, and turns round as it flies back', () => {
    const b = build([scene([heli('p1', [key(0, -0.2, 0.1), key(3000, 0.6, 0.1)])], { actors: robber() }), scene([heli('p1', [key(0, 0.6, 0.1), key(1000, 0.6, 0.1), key(MS, -0.2, 0.1)])], { actors: robber() })]);
    expect(propsOf(b, 0)[0]!.flip).toBe(true);
    const back = propsOf(b, 1)[0]!;
    expect(back.keys).toEqual([key(0, 0.6, 0.156, AIR), key(1000, 0.6, 0.156, AIR), key(MS, -0.2, 0.156, AIR)]);
    expect([0, 999, 1000, MS - 1].map((ms) => propMirroredAt(back, ms))).toEqual([true, true, false, false]);
    expect(continuityFlags(b.final)).toEqual([]);
  });

  it('left hanging and staged standing in the next shot, it comes down to where it is staged, the camera on the whole place', () => {
    const down = heli('p1', [key(0, 0.6, 0.9)], { placement: 'rests' });
    const b = build([scene([heli('p1', HANGS)], { actors: two() }), scene([down], { actors: two(), camera: { keys: [cam(0, 1.4, 0, 0.14)] } })]);
    const [landing, ...more] = propsOf(b, 1);
    expect(more).toEqual([]);
    // From where it hung, at the size it was drawn there, down to the floor line at its full size.
    expect(landing!.keys).toEqual([key(0, 0.6, 0.156, AIR), key(FLIGHT.climbMs, 0.6, 0.7)]);
    expect(landing).toMatchObject({ placement: 'flies', flight: { bob: 0.03, groundY: 0.7, phase: MS % FLIGHT_MOTION.bobMs } });
    expect(paramsOf(b, 1).camera.keys).toEqual([cam(0)]);
    expect(notesOf(b, 1)).toContain('prop p1 (helicopter) comes down to where it is staged: the shot before left it in the air (KI-802)');
    expect(continuityFlags(b.final)).toEqual([]);
    // Staged standing further along: it turns that way a beat after the cut, and comes down there.
    const along = build([scene([heli('p1', HANGS)], { actors: robber() }), scene([heli('p1', [key(0, 0.75, 0.9)], { placement: 'rests' })], { actors: robber() })]);
    expect(propsOf(along, 1)[0]).toMatchObject({ keys: [key(0, 0.6, 0.156, AIR), key(FLIGHT.turnMs, 0.6, 0.156, AIR), key(FLIGHT.climbMs, 0.75, 0.7)], turns: [FLIGHT.turnMs] });
    expect(continuityFlags(along.final)).toEqual([]);
  });

  it('one that lands is left standing where it landed, facing the way it came in', () => {
    const b = build([scene([heli('p1', [key(0, -0.2, 0.1), key(3000, 0.6, 0.9)])], { actors: robber() }), scene([], { actors: robber() })]);
    expect(propsOf(b, 0)[0]).toMatchObject({ keys: [key(0, -0.2, 0.156, AIR), key(3000, 0.6, 0.7)], flip: true, flight: { bob: 0.03, groundY: 0.7 } });
    expect(propsOf(b, 1)).toMatchObject([{ id: 'kept1', placement: 'rests', flip: true, keys: [{ atMs: 0, x: 0.6, y: 0.7 }] }]);
    expect(propsOf(b, 1)[0]!.flight).toBeUndefined();
    expect(continuityFlags(b.final)).toEqual([]);
  });

  it('two aircraft of one drawing each carry on from their own place, whichever the next shot lists first', () => {
    const b = build([
      scene([heli('p1', [key(0, 0.25, 0.1)]), heli('p2', [key(0, 0.75, 0.25)])], { actors: [actor('robber', 0.5)] }),
      // The one on the right is listed first here, leaving to the right; the one on the left leaves to the left.
      scene([heli('p1', [key(0, 0.8, 0.1), key(MS, 1.2, 0.1)]), heli('p2', [key(0, 0.2, 0.1), key(MS, -0.2, 0.1)])], { actors: [actor('robber', 0.5)] }),
    ]);
    expect(propsOf(b, 0).map((p) => p.keys[0])).toEqual([key(0, 0.25, 0.156, AIR), key(0, 0.75, 0.184, AIR)]);
    expect(propsOf(b, 1).map((p) => p.keys[0])).toEqual([key(0, 0.75, 0.184, AIR), key(0, 0.25, 0.156, AIR)]);
    expect(propsOf(b, 1).map((p) => p.keys.at(-1)!.x)).toEqual([1.2, -0.2]);
    expect(continuityFlags(b.final)).toEqual([]);
  });

  it('after a cutaway, what hung in the air may have flown on: the new shot stages it or not, and the cut is no fault', () => {
    const b = build([scene([heli('p1', HANGS)], { actors: two() }), scene([], { set: { background: OFFICE, colour: '#ffffff' }, actors: [actor('clerk', 0.5)] }), scene([], { actors: two() })]);
    expect(propsOf(b, 2)).toEqual([]);
    expect(continuityFlags(b.final)).toEqual([]);
  });
});

// ── The camera ───────────────────────────────────────────────────────────────────────────────────────────────────

describe('every camera of a shot that stages a flight shows it whole (KI-802)', () => {
  it('a flight shot that opens on the framing of the shot before pulls back from it to the whole place', () => {
    const b = build([scene([], { actors: two(), camera: { keys: [cam(0, 1.1, 0, 0.04)] } }), scene([heli('p1', PAST)], { actors: two(), camera: { keys: [cam(0, 1.12, 0, 0.04)] } })]);
    expect(paramsOf(b, 1).camera.keys).toEqual([cam(0, 1.1, 0, 0.04), cam(FLIGHT.pullMs)]);
    expect(notesOf(b, 1)).toContain('the camera pulls back to the whole place: something flies in this shot (KI-802)');
    expect(flightsCut(paramsOf(b, 1), MS, ASPECT)).toBe(0);
    expect(report(b).check).toEqual({ name: 'flight', ok: true, detail: '1 aircraft in the air in 1 shot(s)' });
    expect(continuityFlags(b.final)).toEqual([]);
  });

  it('no cut-in while it is in the air: the camera holds on the whole place through the flight, and cuts in before and after', () => {
    // The cartoon's camera cuts in every two seconds. The helicopter stands for four, takes off and is gone by eight.
    const takeoff = [key(0, 0.6, 0.9), key(4000, 0.6, 0.9), key(8000, 1.2, 0.1)];
    const lively = { motion: 'cartoon', maxHold: 2000 } as const;
    const p = paramsOf(build([scene([heli('p1', takeoff)], { actors: robber() })], lively, 12_000), 0);
    expect(aloftSpans(p, 12_000, ASPECT)).toEqual([[4400, 7800]]);
    for (let ms = 4400; ms < 7800; ms += 100) expect(cameraAt(p.camera.keys, ms), `${ms} ms`).toMatchObject({ zoom: 1, x: 0, y: 0 });
    expect(p.camera.keys.filter((k) => k.zoom > 1).map((k) => k.atMs)).toEqual([1500, 9000]);
    expect(flightsCut(p, 12_000, ASPECT)).toBe(0);
    // The same shot with a car that drives off instead: the camera cuts in through that stretch as in any shot.
    const car: StageProp = { id: 'c1', sprite: CAR, height: 0.3, keys: [key(0, 0.6, 0.8), key(4000, 0.6, 0.8), key(8000, 1.2, 0.8)], arc: 0, zIndex: 9, placement: 'moves' };
    const driven = paramsOf(build([scene([car], { actors: robber() })], lively, 12_000), 0);
    expect(driven.camera.keys.some((k) => k.zoom > 1 && k.atMs > 4400 && k.atMs < 7800)).toBe(true);
  });
});

// ── The people rule ──────────────────────────────────────────────────────────────────────────────────────────────

describe("the story's people are in a shot of their aircraft in flight (KI-802)", () => {
  const shots = SAY_WHAT_FIXTURE.shots.map((s) => ({ ...s }));
  const ALL = { people: true, pops: false, grounded: true };
  const checked = (id: string, p: RenderStageParams): CheckedScene => ({ id, shotKey: id, startMs: 0, endMs: MS, template: 'stage', params: p });
  const flown = (keys: StagePropKey[]) => propsOf(build([scene([heli('p1', keys)])]), 0);
  /** In from the left, a nose into the picture, and out again: its centre inside the picture for a third of the shot. */
  const CLIP = [key(0, -0.2, 0.1), key(2000, 0.05, 0.1), key(MS, -0.2, 0.1)];

  it('an aircraft placed in flight counts while it is inside the picture; one not placed, or standing, does not', () => {
    const across = flown(PAST);
    const share = presentShare({ actors: [], props: across }, MS);
    expect(share).toBeGreaterThan(0.65);
    expect(share).toBeLessThan(0.8);
    expect(presentShare({ actors: [], props: flown(HANGS) }, MS)).toBe(1);
    // As the choreographer staged it (not yet placed in a sky), and a helicopter standing on the ground: nobody is seen.
    expect(presentShare({ actors: [], props: [heli('p1', PAST)] }, MS)).toBe(0);
    expect(presentShare({ actors: [], props: [heli('p1', [key(0, 0.5, 0.7)], { placement: 'rests' })] }, MS)).toBe(0);
    // With people on the ground too, each stretch counts once.
    expect(presentShare({ actors: [actor('late', 0.5, { enter: { atMs: 3000, from: 'left' } })], props: across }, MS)).toBeGreaterThan(share);
  });

  it('it counts where the camera shows it: one flying over a shot framed on the ground below is not seen', () => {
    const across = flown(PAST);
    // The lower half of the picture: the sky it flies in is out of the frame.
    expect(presentShare({ actors: [], props: across, camera: { keys: [cam(0, 2, 0, 0.25)] } }, MS)).toBe(0);
    expect(presentShare({ actors: [], props: across, camera: { keys: [cam(0)] } }, MS)).toBe(presentShare({ actors: [], props: across }, MS));
  });

  it('so a flight shot with nobody on the ground is not sent back for people; one it only clips through still is', () => {
    const across = scene(flown(PAST));
    expect(stagingProblems({ rules: ALL, scenes: [checked('SH002', across)], shots }).filter((p) => p.check === 'people')).toEqual([]);
    // Inside the picture for under half the shot.
    const clip = scene(flown(CLIP));
    expect(presentShare(clip, MS)).toBeGreaterThan(0.25);
    expect(presentShare(clip, MS)).toBeLessThan(PEOPLE_MIN_SHARE);
    expect(stagingProblems({ rules: ALL, scenes: [checked('SH002', clip)], shots }).map((p) => p.check)).toContain('people');
    // An empty yard is still an empty yard.
    expect(stagingProblems({ rules: ALL, scenes: [checked('SH002', scene([]))], shots }).map((p) => p.check)).toContain('people');
  });

  it('a shot sent back for people whose flight could not be flown is told so: the same flight is not staged again', () => {
    // A helicopter staged across a room: left out, and nobody else is in the shot.
    const b = build([scene([heli('p1', PAST)], { set: { background: OFFICE, colour: '#ffffff' } })]);
    const lost = report(b).tallies;
    expect([...lost]).toEqual([['SH001', { flying: 0, unfaced: 0, grounded: 0, left: 1, cut: 0 }]]);
    const empty = checked('SH001', paramsOf(b, 0));
    const told = stagingProblems({ rules: ALL, scenes: [empty], shots: [{ ...shots[0]!, key: 'SH001' }], flights: lost }).find((p) => p.check === 'people');
    expect(told?.reason).toContain("Nothing can be flown in this shot's set (it shows no open sky an aircraft can fly in, or has the aircraft painted in): do not stage a flight here again, stage the story's people on the ground.");
    // Without it (an empty shot that staged no flight) the reason says nothing of flight.
    const plain = stagingProblems({ rules: ALL, scenes: [empty], shots: [{ ...shots[0]!, key: 'SH001' }] }).find((p) => p.check === 'people');
    expect(plain?.reason).toBeDefined();
    expect(plain?.reason).not.toContain('Nothing can be flown');
  });

  it('the look judge is told of an aircraft only while it is inside the picture', () => {
    const b = build([scene([heli('p1', PAST)], { actors: robber() })]);
    const s = b.final[0]!;
    // It comes on from beyond the left edge and leaves past the right one.
    expect(castOnScreen(s, 0)).toEqual(['character robber']);
    expect(castOnScreen(s, 2000)).toEqual(['character robber', 'prop helicopter']);
    expect(castOnScreen(s, MS - 1)).toEqual(['character robber']);
  });
});

// ── What the models are told ─────────────────────────────────────────────────────────────────────────────────────

describe('the art director, the choreographer, the look judge and the cast review are told what flies (Say What? only)', () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  const fx = SAY_WHAT_FIXTURE;
  const empty: CastIndex = { characters: [], props: [], sets: [] };
  const ad = (props: ArtDirectionOutput['props']): ArtDirectionOutput => ({ period: 'today', characters: [], props, sets: [], unseen: [], notes: [] });
  const plan = (out: ArtDirectionOutput) => checkCastPlan(out, { shots: fx.shots, subjects: fx.subjects, cast: empty, visual: visualPolicy(sayWhat.profile), people: true });

  it('an aircraft is known by its name: a helicopter, an aeroplane, an airship, a hot-air balloon', () => {
    expect(flyingKindOf('The abandoned Bell 206 JetRanger')).toBe('helicopter');
    expect(flyingKindOf('a white police helicopter')).toBe('helicopter');
    expect(flyingKindOf('Getaway aircraft', 'a red biplane with two open seats')).toBe('aeroplane');
    expect(flyingKindOf('a silver zeppelin')).toBe('airship');
    expect(flyingKindOf('a striped hot air balloon')).toBe('hot-air balloon');
    for (const name of ['a dark blue estate car', 'a toy helicopter', "a helicopter's rotor blade", 'a red party balloon', 'a paper aeroplane', 'a sack of cash', 'a fishing boat']) expect(flyingKindOf(name), name).toBeNull();
    // Nor what is carried, or has no fixed shape to fly by: a hang glider is its pilot's, a "flying machine" may be anything, a gas balloon may be a toy.
    for (const name of ['a hang glider', 'a flying machine', 'a gas balloon']) expect(flyingKindOf(name), name).toBeNull();
    // Each is a vehicle too: a place must be able to hold it.
    for (const kind of ['helicopter', 'aeroplane', 'airship', 'hot-air balloon']) expect(VEHICLE_KINDS.has(kind), kind).toBe(true);
  });

  it('the choreographer: the one exception to gravity, after the rule it is the exception to; the cast list marks it FLIES', () => {
    const p = choreographySystemPrompt(sayWhat);
    expect(p).toContain(`${LARGE_STAGING_RULE}\n${FLIGHT_STAGING_RULE}`);
    expect(p.indexOf('PROPS OBEY GRAVITY')).toBeLessThan(p.indexOf(FLIGHT_STAGING_RULE));
    expect(p.indexOf('NOTHING TRAVELS THROUGH THE AIR')).toBeLessThan(p.indexOf(FLIGHT_STAGING_RULE));
    for (const x of [
      'It is the one exception to the rules above that nothing hangs in the air or travels through it and that a LARGE object stays on the ground.',
      'give it placement "flies"',
      // The heights it is asked for are the ones code lays onto the sky (FLIGHT.staged).
      `each y between ${FLIGHT.staged.top} (high) and ${FLIGHT.staged.bottom} (low over the roofs)`,
      'an aeroplane always flies through',
      'never inside a room, and never where the set already has that aircraft painted in',
      'A shot of an aircraft in flight needs nobody on the ground: its people are aboard.',
      'No other prop ever has placement "flies".',
    ])
      expect(FLIGHT_STAGING_RULE, x).toContain(x);
    expect(choreographySystemPrompt(history)).not.toContain('THE ONE THING THAT FLIES');
    const cast = plan(ad([
      { key: 'police-helicopter', name: 'Police helicopter', description: 'a white police helicopter', reuse: false, sizeVsPerson: 1.5 },
      { key: 'police-car', name: 'Police car', description: 'a white police car', reuse: false, sizeVsPerson: 0.8 },
    ]));
    const brief = planBrief(cast, empty);
    expect(brief).toContain('- prop police-helicopter — Police helicopter (about 150% of a person\'s height; LARGE: it stands on the floor behind or beside the people, never held; FLIES: in the air it has placement "flies"): a white police helicopter');
    expect(brief).toContain("- prop police-car — Police car (about 80% of a person's height; LARGE: it stands on the floor behind or beside the people, never held): a white police car");
  });

  it('the art director: one prop for it on the ground and in the air, and no moving vehicle painted into a set', () => {
    const p = artDirectionSystemPrompt(sayWhat, { character: true, set: true });
    expect(p).toContain(`${LARGE_OBJECTS_RULE}\n${FLIGHT_OBJECTS_RULE}`);
    for (const x of ['(the one exception to "never flying" above)', 'is the same one prop it is on the ground', "is always a prop and never part of a set's picture: describe the set it stands in without it"]) expect(FLIGHT_OBJECTS_RULE, x).toContain(x);
    expect(artDirectionSystemPrompt(history, { character: true, set: true })).not.toContain('THE ONE THING THAT FLIES');
  });

  it('the look judge: an aircraft in the open sky is flying, not floating, and its shot is not empty', () => {
    const p = lookSystemPrompt(sayWhat, true);
    expect(p).toContain(`${SCALE_LOOK_LINE}${FLIGHT_LOOK_LINE}`);
    for (const x of ["(the one exception to 'never in the air' above)", 'never a floating object', "never a 'SCALE:' issue for being small up there", 'nobody on the ground is not empty', 'in the air inside a room or in front of a face']) expect(FLIGHT_LOOK_LINE, x).toContain(x);
    expect(lookSystemPrompt(history, true)).not.toContain('WHAT FLIES');
  });

  it('the cast review says which way an aircraft faces, asked only where the cast has one', () => {
    const items: SheetItem[] = [];
    const car: ReviewProp = { key: 'police-car', name: 'Police car', description: 'a white police car', drawnAs: null };
    const helicopter: ReviewProp = { key: 'jetranger', name: 'The abandoned Bell 206 JetRanger', description: 'red and white', drawnAs: 'helicopter', flies: true };
    const asked = castReviewPrompt({ period: 'today', items, anchored: true, props: [car, helicopter] }).split('\n');
    expect(asked).toContain('- prop jetranger: The abandoned Bell 206 JetRanger (a helicopter): red and white [FLIES]');
    expect(asked).toContain('- prop police-car: Police car');
    expect(asked.at(-1)).toBe(FRONTS_REVIEW_LINE);
    const plain = castReviewPrompt({ period: 'today', items, anchored: true, props: [car] });
    expect(plain).not.toContain('FRONTS');
    expect(plain).not.toContain('[FLIES]');
    // Its answer: optional, so an answer without it (every other cast's, and a model that leaves it out) is whole.
    const answer = { consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] };
    expect(CastReviewOutput.safeParse(answer).success).toBe(true);
    expect(CastReviewOutput.parse({ ...answer, fronts: [{ item: 2, front: 'left' }] }).fronts).toEqual([{ item: 2, front: 'left' }]);
    expect(CastReviewOutput.safeParse({ ...answer, fronts: [{ item: 2, front: 'up' }] }).success).toBe(false);
  });

  it('a render under these prompts records it: the checkpoints of a render before them are not resumed into it', () => {
    // 4 (KI-803): a set painted with a vehicle the story casts is staged in a picture of the place without it.
    expect(SCALE_PROMPT_SUFFIX).toBe('scale-4');
  });
});
