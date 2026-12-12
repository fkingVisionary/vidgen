import { RenderStageParams, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { leftEmpty, STORY_MIN_SHARE, storyShare } from './empty.ts';
import { PEOPLE_MIN_SHARE } from './staging.ts';

const actor = (id: string, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: 'cast/a-mock.png' }], x: 0.5, y: 0.95, height: 0.58, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o }) as StageActor;
const prop = (id: string, atMs: number, o: Record<string, unknown> = {}) => ({ id, sprite: 'cast/p-mock.png', height: 0.2, keys: [{ atMs, x: 0.6, y: 0.9 }], arc: 0, zIndex: 5, ...o });
const stage = (o: Record<string, unknown> = {}) => RenderStageParams.parse({ set: { background: 'cast/set-mock.png', colour: '#6b4a2f' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] }, effects: [], ...o });

describe('what a shot shows of the story (KI-799)', () => {
  it('a set alone shows nothing of it: the shot is left empty', () => {
    expect(storyShare(stage(), 4000)).toBe(0);
    expect(leftEmpty(stage(), 4000)).toBe(true);
  });

  it('a person counts from their entrance to their exit, an object from its first key, words while they are up', () => {
    expect(storyShare(stage({ actors: [actor('a', { enter: { atMs: 1000, from: 'left' }, exit: { atMs: 3000, to: 'right' } })] }), 4000)).toBe(0.5);
    expect(storyShare(stage({ props: [prop('box', 3000)] }), 4000)).toBe(0.25);
    expect(storyShare(stage({ pops: [{ atMs: 0, untilMs: 1000, x: 0.5, y: 0.3, text: '1518', size: 80, colour: '#ffffff', rotation: 0 }] }), 4000)).toBe(0.25);
    // Together: the time any of them is in the picture, counted once.
    expect(storyShare(stage({ actors: [actor('a', { exit: { atMs: 2000, to: 'right' } })], props: [prop('box', 1000)] }), 4000)).toBe(1);
  });

  it('a piece cut from the set is the set itself, not something of the story', () => {
    expect(storyShare(stage({ props: [prop('counter', 0, { piece: true })] }), 4000)).toBe(0);
  });

  it('left empty: something of the story for less than half the shot, the people rule\'s "most of the shot"', () => {
    expect(STORY_MIN_SHARE).toBe(PEOPLE_MIN_SHARE);
    expect(leftEmpty(stage({ actors: [actor('late', { enter: { atMs: 2500, from: 'left' } })] }), 4000)).toBe(true);
    expect(leftEmpty(stage({ actors: [actor('soon', { enter: { atMs: 1500, from: 'left' } })] }), 4000)).toBe(false);
    expect(leftEmpty(stage({ props: [prop('helicopter', 0)] }), 4000)).toBe(false);
    expect(leftEmpty(stage(), 0)).toBe(true);
  });
});
