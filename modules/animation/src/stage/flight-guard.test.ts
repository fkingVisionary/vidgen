import { RenderStageParams, type StageCameraKey, type StageProp, type StagePropKey } from '@docengine/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * KI-802's last guard, through the scene builder. No pass of the build may cut off a flight its shot stages (each is
 * held to flightsWholeAt), so in a sound build the guard changes nothing and no other test can see it work. Here one
 * pass is made to break that promise: the camera's motion (motion.ts's ensureMotion), which runs after the flight is
 * placed and the camera is on the whole place, is wrapped to cut in on the middle of the picture as a pass that knew
 * nothing of flight would. The guard must put the camera back, say so, and leave the flight itself alone.
 */

const cutIn = vi.hoisted(() => ({ on: false }));
/** The framing the broken pass leaves: the lower middle of the place, its sky out of the frame. */
const CLOSE = { zoom: 1.6, x: 0, y: 0.15 };

vi.mock('./motion.ts', async (original) => {
  const real = await original<typeof import('./motion.ts')>();
  return {
    ...real,
    ensureMotion: (...args: Parameters<typeof real.ensureMotion>) => {
      const out = real.ensureMotion(...args);
      if (!cutIn.on) return out;
      const first = out.params.camera.keys[0]!;
      return { ...out, params: { ...out.params, camera: { ...out.params.camera, keys: [{ ...first, ...CLOSE }] } }, fixed: true };
    },
  };
});

const { buildScenes } = await import('./build.ts');
const { FLIGHT, flightReport, flightsCut } = await import('./flight.ts');
type Flight = import('./flight.ts').Flight;
type PlannedScene = import('./plan.ts').PlannedScene;

const YARD = 'cast/sets/set-depot-yard.png';
const HELI = 'cast/props/helicopter.png';
const flight: Flight = { kind: (sprite) => (sprite === HELI ? 'helicopter' : undefined), sky: (bg) => (bg === YARD ? { bottom: 0.33, open: 1 } : undefined), front: () => 'left' };
const ASPECT = (p: string) => (p === HELI ? 1.5 : 0.5);
const MS = 4000;
const key = (atMs: number, x: number, y: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y, ...o });
const cam = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const heli = (keys: StagePropKey[]): StageProp => ({ id: 'p1', sprite: HELI, height: 0.5, keys, arc: 0, zIndex: 9, placement: 'flies' });
const scene = (props: StageProp[]) => RenderStageParams.parse({ set: { background: YARD, colour: '#ffffff' }, actors: [], props, pops: [], shapes: [], camera: { keys: [cam(0)] }, effects: [] });
const planned = (p: RenderStageParams): PlannedScene => ({ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
const build = (p: RenderStageParams) =>
  buildScenes({
    planned: [planned(p)],
    has: () => true,
    anchorPath: null,
    ambient: new Map(),
    surfaces: new Map(),
    maxHold: 60_000,
    motion: 'calm',
    grounded: true,
    spriteAspect: ASPECT,
    places: { rooms: new Map([[YARD, false]]), vehicles: new Map([[HELI, 'helicopter']]) },
    flight,
  });
const ACROSS = [key(0, -0.2, 0.1), key(MS, 1.2, 0.1)];
const BACK = 'the camera is back on the whole place: its moves had cut off what flies in this shot (KI-802)';

describe('the last guard of what flies, in the scene builder (KI-802)', () => {
  beforeEach(() => {
    cutIn.on = false;
  });

  it('changes nothing in a sound build', () => {
    const b = build(scene([heli(ACROSS)]));
    expect((b.final[0]!.params as RenderStageParams).camera.keys).toEqual([cam(0)]);
    expect(b.reports[0]!.notes).not.toContain(BACK);
  });

  it('puts a camera that a later pass turned from the sky back on the whole place, and says so', () => {
    const sound = build(scene([heli(ACROSS)]));
    cutIn.on = true;
    const b = build(scene([heli(ACROSS)]));
    const p = b.final[0]!.params as RenderStageParams;
    // It opens on the framing the pass left (a cut is not moved under the viewer) and pulls back from it at once.
    expect(p.camera.keys).toEqual([cam(0, CLOSE.zoom, CLOSE.x, CLOSE.y), cam(FLIGHT.pullMs)]);
    expect(b.reports[0]!.notes).toContain(BACK);
    // What flies is never moved or resized for the camera: it is as the sound build has it.
    expect(p.props).toEqual((sound.final[0]!.params as RenderStageParams).props);
    // Whole in the frame from the pull back on, and reported so.
    expect(flightsCut(p, MS, ASPECT)).toBe(0);
    expect(flightReport(b.final, flight, b.flights, { aspect: ASPECT }).check).toEqual({ name: 'flight', ok: true, detail: '1 aircraft in the air in 1 shot(s)' });
    // The scene's stillness is measured on the camera it ends with.
    expect(b.stills.find((s) => s.id === 'SH001')).toMatchObject({ ok: true });
  });

  it('is what stands between that pass and a flight cut off: the broken framing alone would have cut it', () => {
    const sound = build(scene([heli(ACROSS)]));
    const p = sound.final[0]!.params as RenderStageParams;
    expect(flightsCut({ ...p, camera: { ...p.camera, keys: [cam(0, CLOSE.zoom, CLOSE.x, CLOSE.y)] } }, MS, ASPECT)).toBe(1);
  });
});
