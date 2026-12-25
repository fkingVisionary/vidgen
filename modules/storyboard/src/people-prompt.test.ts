import { VISUAL_TREATMENTS, visualPreset } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SPOKEN, STAGE, STORYBOARD_PEOPLE_VERSION, beatsSystemPrompt, repairSystemPrompt, shotsSystemPrompt } from './prompts.ts';

/**
 * What a channel with staging rules (visual.staging, KI-977) tells its storyboard's three calls: its people by their
 * keys, and what its stage can draw. Every other channel's prompts are held by the golden files (./golden).
 */

const HISTORY = visualPreset('cinematic-history')!.config;
const builds = { beats: beatsSystemPrompt, shots: shotsSystemPrompt, repair: repairSystemPrompt };

describe('what the stage draws, said to the planner (KI-977)', () => {
  for (const [name, build] of Object.entries(builds)) {
    it(`ends the ${name} prompt of a channel with people, after the people and the spoken rules, and is in no other channel's`, () => {
      const people = build(HISTORY, 'illustrated true-story documentary', true);
      expect(people.endsWith(`\n\n${STAGE}`)).toBe(true);
      expect(people.indexOf('PEOPLE IN EVERY SHOT')).toBeGreaterThan(-1);
      const spoken = build(HISTORY, 'illustrated true-story documentary', true, true);
      expect(spoken.endsWith(`\n\n${SPOKEN}\n\n${STAGE}`)).toBe(true);
      for (const other of [build(HISTORY), build(HISTORY, 'documentary'), build(HISTORY, 'documentary', false, true)]) expect(other).not.toContain('WHAT THE STAGE DRAWS');
    });
  }

  it('says that it goes before the notes, the story and the must-shows, and what to show instead of writing', () => {
    expect(STAGE).toContain("it goes before the look's notes, the story and the script's must-shows");
    for (const said of ['no writing at all', 'a full cage beside a small heap', 'one thing per item, arriving as it is said', 'two people telling them, one shot each', 'left to the narrator', 'A blank paper may be held']) expect(STAGE).toContain(said);
    // No absolute ban: a rule that asks for a label or a caption is still met in the overlays field.
    expect(STAGE).toContain('Nothing in description, objects or mustShow may be writing; the overlays field stays as the rules require');
  });

  it('names treatments by the names the answer uses', () => {
    const named = STAGE.match(/\b[A-Z]{3,}(?:_[A-Z]+)*\b/g)!.filter((w) => !['WHAT', 'THE', 'STAGE', 'DRAWS'].includes(w));
    expect(named).toEqual(['MAP_ANIMATION', 'DATA_VISUALIZATION', 'INFOGRAPHIC', 'TIMELINE', 'DIAGRAM']);
    for (const t of named) expect(VISUAL_TREATMENTS as readonly string[]).toContain(t);
  });
});

describe('the people of a shot, listed by key (KI-977)', () => {
  it('asks for the continuity key, never a cast id, and for an anonymous figure once, with the beats', () => {
    for (const build of Object.values(builds)) {
      const prompt = build(HISTORY, 'illustrated true-story documentary', true);
      expect(prompt).toContain('each by its continuity key (CS01, CS02…), never by a cast id');
      expect(prompt).toContain('is proposed once, as a continuity subject with the beats');
      expect(prompt).not.toContain('by cast id, or an anonymous figure');
    }
  });

  it('is another version of the people rule: progress planned under the old words is not taken up', () => {
    expect(STORYBOARD_PEOPLE_VERSION).toBe('people-2');
  });
});
