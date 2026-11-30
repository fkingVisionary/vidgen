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
    const p = withCam([0.45, 0.55], [{ zoom: 1.2, x: 0 }]);
    expect(keepActorsInFrame(p)).toEqual({ params: p, changed: 0 });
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
      const r = keepActorsInFrame(p).params;
      expect(Schema.safeParse(r).success).toBe(true);
      expect(stageIssues(r, 5000)).toEqual([]);
    }
  });
});
