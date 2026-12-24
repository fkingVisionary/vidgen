import { type RenderStageParams } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { callGroups } from './inputs.ts';
import { ANCHOR_SET_PATH, bareScenes, keepActorsInFrame, withSets } from './motion.ts';
import type { PlannedScene } from './plan.ts';
import type { ShotInput } from './types.ts';
import { retryPrompt } from '../cast/service.ts';

const stage = (background?: string, pattern?: 'sunburst' | 'none'): RenderStageParams => ({
  set: { colour: '#9a9086', ...(background ? { background } : {}), ...(pattern ? { pattern } : {}) },
  actors: [],
  props: [],
  pops: [],
  shapes: [],
  camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] },
  effects: [],
}) as unknown as RenderStageParams;

const scene = (id: string, params: unknown, template: PlannedScene['template'] = 'stage'): PlannedScene => ({ id, shotKey: id, startMs: 0, endMs: 3000, template, params, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });

describe('no bare stage', () => {
  const has = (p: string) => p !== 'cast/sets/missing.png';

  it('a scene whose set could not be had borrows the nearest scene\'s set', () => {
    const r = withSets([scene('a', stage('cast/sets/tavern.png')), scene('b', stage('cast/sets/missing.png')), scene('c', stage()), scene('d', stage('cast/sets/canal.png'))], has, null);
    const bg = (i: number) => (r.scenes[i]!.params as RenderStageParams).set.background;
    expect(bg(0)).toBe('cast/sets/tavern.png');
    expect(bg(1)).toBe('cast/sets/tavern.png');
    expect(bg(2)).toBe('cast/sets/canal.png');
    expect(bg(3)).toBe('cast/sets/canal.png');
    expect(r.notes).toHaveLength(2);
    expect(bareScenes(r.scenes)).toEqual([]);
  });

  it('falls back to the channel\'s set anchor; a sunburst stage gets a set too', () => {
    const r = withSets([scene('a', stage(undefined, 'sunburst')), scene('b', stage('cast/sets/missing.png'))], has, ANCHOR_SET_PATH);
    expect((r.scenes[0]!.params as RenderStageParams).set.background).toBe(ANCHOR_SET_PATH);
    expect((r.scenes[1]!.params as RenderStageParams).set.background).toBe(ANCHOR_SET_PATH);
    expect(bareScenes(r.scenes)).toEqual([]);
  });

  it('with nothing to borrow the scene is reported bare', () => {
    const r = withSets([scene('a', stage())], has, null);
    expect(bareScenes(r.scenes)).toEqual(['a']);
  });
});

describe('choreographer calls', () => {
  it('splits a long section into runs of at most five shots', () => {
    const shots = Array.from({ length: 18 }, (_, i) => ({ key: `s${i}`, sectionKey: 'A' })) as unknown as ShotInput[];
    const groups = callGroups(shots);
    expect(groups.map((g) => g.key)).toEqual(['A.1', 'A.2', 'A.3', 'A.4']);
    expect(groups.map((g) => g.shots.length)).toEqual([5, 5, 5, 3]);
    expect(groups.flatMap((g) => g.shots)).toEqual(shots);
    expect(callGroups(shots.slice(0, 4)).map((g) => g.key)).toEqual(['A']);
  });
});

describe('a retry is told what went wrong', () => {
  it('adds the QA reasons of the previous attempt to the prompt', () => {
    const p = retryPrompt({ prompt: 'a tavern', negativePrompt: 'text' }, ['has text in it', 'has text in it.', 'not full body']);
    expect(p.prompt).toBe('a tavern. The previous attempt was rejected because: has text in it; not full body. Avoid that this time');
    expect(retryPrompt({ prompt: 'x', negativePrompt: '' }, []).prompt).toBe('x');
  });
});

describe('nobody is cut off by the camera', () => {
  const actor = (x: number) => ({ id: `a${x}`, poses: [{ atMs: 0, sprite: 'cast/characters/x/base.png' }], x, y: 0.95, height: 0.55, enter: { atMs: 0, from: 'left' }, hops: [], talk: [], zIndex: 10 });
  const withCam = (xs: number[], keys: { zoom: number; x: number }[]) =>
    ({ ...stage('cast/sets/tavern.png'), actors: xs.map(actor), camera: { keys: keys.map((k, i) => ({ atMs: i * 1000, y: 0, ease: 'snap', ...k })) } }) as unknown as RenderStageParams;

  it('slides a punch-in so an actor at the edge stays in view', () => {
    const r = keepActorsInFrame(withCam([0.8], [{ zoom: 1.25, x: -0.1 }]));
    const k = r.params.camera.keys[0]!;
    const half = 0.5 / k.zoom;
    expect(0.5 + k.x + half).toBeGreaterThanOrEqual(0.8 + 0.08);
    expect(r.changed).toBe(1);
  });

  it('lowers the zoom when the actors are spread wider than the window', () => {
    const r = keepActorsInFrame(withCam([0.15, 0.85], [{ zoom: 1.4, x: 0 }]));
    expect(r.params.camera.keys[0]!.zoom).toBeLessThan(1.4);
    expect(r.params.camera.keys[0]!.zoom).toBeGreaterThanOrEqual(1);
  });

  it('leaves a camera that already frames everyone alone', () => {
    const whole = withCam([0.45, 0.55], [{ zoom: 1, x: 0 }]);
    expect(keepActorsInFrame(whole)).toEqual({ params: whole, changed: 0, moved: 0 });
    // A push-in that already looks down far enough to keep the feet.
    const p = { ...withCam([0.45, 0.55], [{ zoom: 1.2, x: 0 }]) } as RenderStageParams;
    p.camera.keys[0]!.y = 0.06;
    expect(keepActorsInFrame(p)).toEqual({ params: p, changed: 0, moved: 0 });
  });

  // The second live look test: a push-in to 1.15 about the centre cut the seamstress's feet (the feet stand at 0.95,
  // the window's bottom was 0.935), and nothing looked at the height.
  const windowOf = (k: { zoom: number; x: number; y: number }) => ({ left: 0.5 + k.x - 0.5 / k.zoom, right: 0.5 + k.x + 0.5 / k.zoom, top: 0.5 + k.y - 0.5 / k.zoom, bottom: 0.5 + k.y + 0.5 / k.zoom });

  it('a push-in looks down so the feet stay in the frame (the live run cut them at the bottom edge)', () => {
    const p = withCam([0.32, 0.68], [{ zoom: 1, x: 0 }, { zoom: 1.15, x: 0 }, { zoom: 1, x: 0 }]);
    const r = keepActorsInFrame(p);
    const [a, b, c] = r.params.camera.keys;
    expect(a).toEqual(p.camera.keys[0]);
    expect(c).toEqual(p.camera.keys[2]);
    expect(b!.zoom).toBe(1.15);
    expect(windowOf(b!).bottom).toBeGreaterThanOrEqual(0.95 + 0.015);
    expect(windowOf(b!).bottom).toBeLessThanOrEqual(1);
    // The heads stay in too (0.95 − 0.55 = 0.4).
    expect(windowOf(b!).top).toBeLessThanOrEqual(0.4 - 0.015);
    expect(r.changed).toBe(1);
  });

  it('lowers a close-up that cannot hold a figure from head to feet, hops and a name label included', () => {
    const one = (o: Record<string, unknown> = {}) => ({ ...stage('cast/sets/tavern.png'), actors: [{ ...actor(0.5), height: 0.6, ...o }], camera: { keys: [{ atMs: 0, zoom: 1.6, x: 0, y: 0, ease: 'snap' }] } }) as unknown as RenderStageParams;
    const zoomOf = (p: RenderStageParams) => keepActorsInFrame(p).params.camera.keys[0]!;
    const plain = zoomOf(one());
    // Head 0.35 to feet 0.95, a margin above and below: 0.64 of the set's height, so a zoom of 1.56 at most.
    expect(plain.zoom).toBeCloseTo(1 / 0.64, 2);
    expect(windowOf(plain).top).toBeLessThanOrEqual(0.35 - 0.015);
    expect(windowOf(plain).bottom).toBeGreaterThanOrEqual(0.95 + 0.015);
    // An actor who hops needs the height of the hop over its head; one with a name label, the label.
    const hopping = zoomOf(one({ hops: [500] }));
    expect(hopping.zoom).toBeLessThan(plain.zoom);
    expect(windowOf(hopping).top).toBeLessThanOrEqual(0.95 - 0.6 * 1.11);
    expect(zoomOf(one({ label: 'A notary' })).zoom).toBeLessThan(plain.zoom);
  });

  it('looking down never pushes a pop or a thought bubble over the actors out at the top', () => {
    const p = { ...withCam([0.4], [{ zoom: 1.25, x: 0 }]), pops: [{ atMs: 0, x: 0.7, y: 0.17, text: 'HOT BLOOD?', size: 96, colour: '#ffd447', rotation: 0 }] } as unknown as RenderStageParams;
    const k = keepActorsInFrame(p).params.camera.keys[0]!;
    // From the pop's top (0.17 − 0.053) to the feet is more than a zoom of 1.25 can hold: the zoom is lowered, both stay in.
    expect(k.zoom).toBeLessThan(1.25);
    expect(windowOf(k).top).toBeLessThanOrEqual(0.17 - (96 / 1080) * 0.6);
    expect(windowOf(k).bottom).toBeGreaterThanOrEqual(0.95 + 0.015);
    const bubbled = { ...p, pops: [], shapes: [{ id: 's1', kind: 'bubble', x: 0.66, y: 0.24, w: 0.34, h: 0.24, atMs: 0, rotationKeys: [], zIndex: 5 }] } as unknown as RenderStageParams;
    const b = keepActorsInFrame(bubbled).params.camera.keys[0]!;
    expect(windowOf(b).top).toBeLessThanOrEqual(0.12);
    expect(windowOf(b).bottom).toBeGreaterThanOrEqual(0.95 + 0.015);
  });

  it("frames an actor by its widest pose when the pictures' shapes are known: a dancer with arms flung wide at the edge stands further in", () => {
    // The live run: the seamstress at x 0.16, her dancing pose as wide as tall; the staging rules reckoned 0.55 of her height.
    const dancer = { ...actor(0.16), height: 0.58, poses: [{ atMs: 0, sprite: 'cast/characters/s/base.png' }, { atMs: 200, sprite: 'cast/characters/s/dancing.png' }] };
    const p = { ...stage('cast/sets/square.png'), actors: [dancer, { ...actor(0.85), height: 0.58 }], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }, { atMs: 2000, zoom: 1.08, x: 0.005, y: 0, ease: 'snap' }] } } as unknown as RenderStageParams;
    const aspect = (path: string) => (path.endsWith('dancing.png') ? 1.05 : path.endsWith('base.png') ? 0.5 : null);
    // Without the shapes nothing is known to be cut off at zoom 1 (as before).
    expect(keepActorsInFrame(p).moved).toBe(0);
    const r = keepActorsInFrame(p, aspect);
    const half = (0.58 * 1.05) / (16 / 9) / 2;
    expect(half).toBeGreaterThan(0.16);
    expect(r.moved).toBe(1);
    expect(r.params.actors[0]!.x).toBeCloseTo(half + 0.03, 3);
    expect(r.params.actors[0]!.x - half).toBeGreaterThanOrEqual(0.029);
    // The other actor (shape unknown: a standing figure) stays where it was.
    expect(r.params.actors[1]!.x).toBe(0.85);
    // She now reaches from the left margin, the other to 0.94: the push-in to 1.08 has room for 1.03 across.
    expect(r.params.camera.keys[1]!.zoom).toBeLessThan(1.04);
    for (const k of r.params.camera.keys) expect(windowOf(k).left).toBeLessThanOrEqual(r.params.actors[0]!.x - half + 1e-9);
  });
});

describe('a malformed answer never fails the render', () => {
  it('recognises a schema mismatch and asks again with its errors', async () => {
    const { isSchemaMismatch, schemaCorrection } = await import('./job.ts');
    const { ProviderError } = await import('@docengine/providers');
    const err = new ProviderError('anthropic', 'animation.choreograph: output did not match AnimationChoreography (scenes.1.actors.0.hops.0: Invalid input: expected string, received object)', true);
    expect(isSchemaMismatch(err)).toBe(true);
    expect(isSchemaMismatch(new ProviderError('anthropic', 'overloaded', true))).toBe(false);
    expect(schemaCorrection(err.message)).toMatch(/a word reference is a plain string id/);
  });

  it('asks again for an answer that is not JSON at all, as the provider words it (KI-904)', async () => {
    const { isSchemaMismatch, schemaCorrection } = await import('./job.ts');
    const { ProviderError } = await import('@docengine/providers');
    // The two messages the provider throws (retryable): each used up one of the render's three attempts.
    const plain = new ProviderError('anthropic', 'animation.choreograph: output was not valid JSON', true);
    const structured = new ProviderError('anthropic', 'animation.choreograph: structured output was not valid JSON', true);
    expect(isSchemaMismatch(plain)).toBe(true);
    expect(isSchemaMismatch(structured)).toBe(true);
    expect(schemaCorrection(structured.message)).toContain('structured output was not valid JSON');
    // Nothing else retryable is read as a malformed answer: it is still thrown, for the job's own retry.
    expect(isSchemaMismatch(new ProviderError('anthropic', 'animation.choreograph: HTTP 529 overloaded', true))).toBe(false);
    expect(isSchemaMismatch(new ProviderError('anthropic', 'animation.choreograph: output truncated at max_tokens=32000', false))).toBe(false);
  });
});

describe('framing always leaves a valid scene', () => {
  it('never puts a camera key past the set, whatever the actors and keys (randomised)', async () => {
    const { RenderStageParams: Schema, stageIssues } = await import('@docengine/core');
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let n = 0; n < 500; n++) {
      const actors = Array.from({ length: 1 + Math.floor(rnd() * 4) }, (_, i) => ({ id: `a${i}`, poses: [{ atMs: 0, sprite: 'cast/characters/x/base.png' }], x: 0.15 + rnd() * 0.7, y: 0.95, height: 0.45 + rnd() * 0.2, enter: { atMs: 0, from: 'left' }, hops: [], talk: [], zIndex: 10 + i }));
      const keys = Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, i) => {
        const zoom = Math.round((1 + rnd() * 0.6) * 1000) / 1000;
        const room = 0.5 - 0.5 / zoom;
        return { atMs: i * 700, zoom, x: Math.trunc((rnd() * 2 - 1) * room * 1000) / 1000, y: Math.trunc((rnd() * 2 - 1) * room * 1000) / 1000, ease: 'snap' };
      });
      const p = Schema.parse({ ...stage('cast/sets/tavern.png'), actors, camera: { keys } });
      for (const aspect of [undefined, () => 0.4 + rnd() * 0.9]) {
        const r = keepActorsInFrame(p, aspect).params;
        expect(Schema.safeParse(r).success).toBe(true);
        expect(stageIssues(r, 5000)).toEqual([]);
        // Every key holds every figure from head to feet (a margin's rounding aside).
        for (const k of r.camera.keys) {
          expect(0.5 + k.y + 0.5 / k.zoom).toBeGreaterThanOrEqual(0.95 + 0.015);
          expect(0.5 + k.y - 0.5 / k.zoom).toBeLessThanOrEqual(Math.min(...r.actors.map((a) => a.y - a.height)) - 0.015);
        }
      }
    }
  });
});
