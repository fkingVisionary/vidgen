import { ChoreographyOutput, type StageWord } from '@docengine/animation';
import { ShotKey, ShotSpec, type StudioBoard } from '@docengine/core';
import { expect, it } from 'vitest';
import { directReviewPrompt } from '../../../modules/animation/src/stage/direct-review.ts';
import { prepareOpenings } from './studio-opening.ts';

const trailer = { caption: 'Private caption', narration: 'Private trailer', visual: 'Private prompt',
  host: true, shot: 'detail', motion: 'push' } as const;
const board: StudioBoard = {
  version: 1, mode: 'director', approved: 0, research: 'Private research', title: 'Private channel',
  outro: 'Private outro', lettering: 'auto', style: 'coast', accent: 'auto', speed: 'natural', format: 'youtube',
  captions: 'off', transition: 'cut', score: 'auto', mix: 30, sfx: 'off',
  host: { name: 'Private host', face: 'tan', hair: 'wave', hairColor: 'gold', outfit: 'shirt', glasses: true, color: '#123456' },
  scenes: [trailer, { ...trailer, host: false }, trailer],
  episode: {
    structure: 'anthology', minutes: 1,
    parts: [
      { title: 'Harbour', synopsis: 'Private idea', seconds: 13, narration: 'We set sail.\nPrivate second cue.',
        shot: 'detail', motion: 'push', style: 'noir', host: false },
      { title: 'Island', synopsis: 'Private island', seconds: 22, narration: 'There is light.', host: true,
        shot: 'medium', motion: 'pan' },
      { title: 'Return', synopsis: 'Private return', seconds: 25 },
    ],
  },
};
const color = '#ffaa00';

it('prepares one native opening per part on the master clock with only its first cue', () => {
  const saved = structuredClone(board);
  const openings = prepareOpenings(board, color);
  expect(board).toEqual(saved);
  expect(openings.map(o => [o.index, o.shot.startMs, o.shot.endMs, o.shot.key])).toEqual([
    [0, 0, 6000, 'SH001'], [1, 13000, 19000, 'SH002'], [2, 35000, 41000, 'SH003'],
  ]);
  expect(JSON.stringify(openings)).not.toMatch(/Private|#123456/);
  for (const { shot, scene, prompt, words, steps } of openings) {
    ShotKey.parse(shot.key);
    ShotSpec.parse(shot.spec);
    ChoreographyOutput.parse({ scenes: [scene], newCast: { characters: [], poses: [], props: [], sets: [] } });
    expect(prompt).toBe(directReviewPrompt({
      title: shot.beatTitle!, shots: [{ shot, scene, brief: shot.spec.description }], names: new Map(), words, total: 1,
    }));
    expect(steps).toEqual(['direct.review', 'redirect']);
    expect(scene.shotKey).toBe(shot.key);
    expect(scene.colour).toBe(color);
    expect(words.every(w => w.startMs >= shot.startMs && w.startMs < w.endMs && w.endMs <= shot.endMs)).toBe(true);
    const ids = new Set(words.map(w => w.id));
    expect(scene.camera.every(c => ids.has(c.at) && c.zoom <= 1.6)).toBe(true);
    expect(scene.actors.every(a => ids.has(a.enter.at))).toBe(true);
  }
  expect(openings[0]!.prompt).toContain('Words: "We set sail."');
  expect(openings[0]!.prompt).not.toContain('There is light.');
  expect(openings[1]!.words[0]).toMatchObject({ text: 'There', startMs: 13000 });
});

it('honours host, illustration and camera settings without inheriting trailer motion or inventing words', () => {
  const cuts = prepareOpenings(board, color);
  const first = cuts[0]!, middle = cuts[1]!, last = cuts[2]!;
  expect(first.shot.spec).toMatchObject({ shotType: 'CLOSE_UP', movement: { motion: 'PUSH_IN' } });
  expect(first.prompt).toContain('noir');
  expect(first.scene.actors).toEqual([]);
  expect(first.scene.camera[1]!.zoom).toBeGreaterThan(first.scene.camera[0]!.zoom);
  expect(middle.shot.spec).toMatchObject({ shotType: 'MEDIUM', movement: { motion: 'PAN' } });
  expect(middle.scene.actors[0]!.character).toBe('presenter');
  expect(middle.style).toBe('coast');
  expect(middle.scene.camera[1]!.x).toBeLessThan(middle.scene.camera[0]!.x);
  expect(last.shot.spec).toMatchObject({ shotType: 'WIDE', movement: { motion: 'STATIC' } });
  expect(last).toMatchObject({ host: true, words: [], scene: { camera: [], actors: [] } });
  expect(prepareOpenings({ ...board, host: null }, color).every(o => !o.host)).toBe(true);
});

it('uses per-story pace for a single film and keeps all word anchors within the opening', () => {
  const film = (pace: StudioBoard['speed']): StageWord[] => prepareOpenings({ ...board, episode: {
    minutes: 45, structure: 'single', parts: [{ title: 'Dawn', seconds: 2700, synopsis: '', pace,
      narration: 'A light turns across the sea.' }],
  } }, color)[0]!.words;
  const slow = film('relaxed'), fast = film('energetic');
  expect(slow.length).toBeGreaterThan(1);
  expect(slow[1]!.startMs).toBeGreaterThan(fast[1]!.startMs);
  expect(slow.at(-1)!.endMs).toBeLessThanOrEqual(6000);
});

it('refuses malformed or absent plans and colours with a generic error', () => {
  const invalid = structuredClone(board);
  invalid.episode!.minutes = 2;
  for (const input of [{ ...board, episode: undefined }, invalid]) {
    expect(() => prepareOpenings(input, color)).toThrow(/^Check the episode, story timings and brand colour before preparing openings\.$/);
  }
  expect(() => prepareOpenings(board, 'Private colour')).toThrow(/^Check the episode, story timings and brand colour before preparing openings\.$/);
});
