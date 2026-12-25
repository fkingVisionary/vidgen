import { SCRIPT_STYLES, VISUAL_TREATMENTS, scriptStyleProfile, visualPreset, withScriptStyle } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SPOKEN, STAGE, STORYBOARD_PEOPLE_VERSION, beatsSystemPrompt, repairSystemPrompt, sentPrompt, shotsSystemPrompt } from './prompts.ts';

/**
 * What a channel with staging rules (visual.staging, KI-977) tells its storyboard's three calls: its people by their
 * keys, and what its stage can draw. Every other channel's prompts are held by the golden files (./golden).
 */

const HISTORY = visualPreset('cinematic-history')!.config;
const builds = { beats: beatsSystemPrompt, shots: shotsSystemPrompt, repair: repairSystemPrompt };

describe('what the stage draws, said to the planner (KI-977)', () => {
  for (const [name, build] of Object.entries(builds)) {
    it(`ends the ${name} prompt a channel with people sends, whatever its script style, and is in no other channel's`, () => {
      for (const key of SCRIPT_STYLES) {
        const style = scriptStyleProfile(key);
        const people = build(HISTORY, 'illustrated true-story documentary', true, true);
        expect(people.endsWith(`\n\n${SPOKEN}`)).toBe(true);
        expect(people).toContain('PEOPLE IN EVERY SHOT');
        const sent = sentPrompt(people, style, true);
        expect(sent, key).toBe(`${withScriptStyle(people, style, 'storyboard')}\n\n${STAGE}`);
        expect(sent.split('WHAT THE STAGE DRAWS'), key).toHaveLength(2);
        const other = build(HISTORY, 'documentary', false, true);
        expect(sentPrompt(other, style, false), key).toBe(withScriptStyle(other, style, 'storyboard'));
      }
      // Say What?'s own style asks for the document, the map or the chart: it must not have the last word.
      const curious = sentPrompt(build(HISTORY, 'documentary', true), scriptStyleProfile('CURIOSITY_DOCUMENTARY'), true);
      const asked = curious.indexOf('the document, the ledger, the map or the chart');
      expect(asked).toBeGreaterThan(-1);
      expect(curious.indexOf('WHAT THE STAGE DRAWS')).toBeGreaterThan(asked);
    });
  }

  it('says that it goes before the script style, the notes, the story and the must-shows, and what to show instead', () => {
    const first = "it goes before the channel's script style, the look's notes, the story and the script's must-shows";
    expect(STAGE).toContain(first);
    for (const said of ['a person who keeps it or reads it out, the paper in hand', 'no writing at all', 'a full cage beside a small heap', 'one thing per item, arriving as it is said', 'two people telling them, one shot each', 'left to the narrator', 'A blank paper may be held']) expect(STAGE).toContain(said);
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
