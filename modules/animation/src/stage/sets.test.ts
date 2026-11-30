import { type RenderStageParams } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { callGroups } from './inputs.ts';
import { ANCHOR_SET_PATH, bareScenes, withSets } from './motion.ts';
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
