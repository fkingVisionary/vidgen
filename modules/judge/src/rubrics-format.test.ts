import { JUDGE_GATES, Rubric, historyEconomicsGuide, type ChannelFormat } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { judgePrompt } from './prompts.ts';
import { BASE_RUBRICS, anthologyStoryRubrics, baseRubricFor, rubricFor } from './rubrics.ts';
import { DEFAULT_PROFILE_SNAPSHOT as snapshot } from './fixtures/snapshot.ts';

/**
 * Format-aware rubrics (Stage 2B): a single film (History & Economics, every
 * project without a channel) is judged exactly as before; a story of an
 * anthology is judged on a story's criteria, never on the single film's.
 */

const guide = { version: 3, content: historyEconomicsGuide('2026-11-30T00:00:00.000Z') };
const SINGLE_FILM: Pick<ChannelFormat, 'key' | 'stories'> = { key: 'SINGLE_FILM', stories: null };
const ANTHOLOGY: Pick<ChannelFormat, 'key' | 'stories'> = { key: 'ANTHOLOGY', stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } } };
/** The single film's criteria an anthology's story is never judged on. */
const SINGLE_FILM_WORDING = /one documentary with a single central question|one clear central question|follow the money|carry a long documentary|central question/i;

describe('a single film is judged exactly as before profiles', () => {
  it('keeps the base rubrics word for word', () => {
    expect(JSON.parse(JSON.stringify(BASE_RUBRICS))).toEqual(snapshot.baseRubrics);
  });

  it('gives the same rubric with no format or the single-film format', () => {
    for (const gate of JUDGE_GATES) {
      expect(baseRubricFor(gate)).toBe(BASE_RUBRICS[gate]);
      expect(baseRubricFor(gate, SINGLE_FILM)).toBe(BASE_RUBRICS[gate]);
      expect(rubricFor(gate, guide, SINGLE_FILM)).toEqual(rubricFor(gate, guide));
      expect(rubricFor(gate, null, SINGLE_FILM)).toBe(BASE_RUBRICS[gate]);
    }
  });
});

describe('a story of an anthology is judged as a story', () => {
  it('replaces the single-film criteria with a story’s: hook, beginning to payoff, evidence-led, its length without padding', () => {
    const story = rubricFor('STORY', guide, ANTHOLOGY);
    expect(story.version).toBe('anthology-story.1+guide.3');
    expect(story.criteria.map((c) => c.id).slice(0, 4)).toEqual(['story-hook', 'story-arc', 'evidence-led', 'story-length']);
    expect(story.criteria.find((c) => c.id === 'story-length')!.question).toMatch(/4–7 minutes on its own evidence and turns, without padding/);
    expect(rubricFor('STORY_SELECTION', null, ANTHOLOGY).criteria.map((c) => c.id)).toEqual(['one-story', 'human-stakes', 'evidence-fit', 'variety']);
    expect(rubricFor('RESEARCH', null, ANTHOLOGY).criteria.find((c) => c.id === 'evidence-depth')!.question).toMatch(/to tell this story for 4–7 minutes/);
    const script = rubricFor('SCRIPT', null, ANTHOLOGY);
    expect(script.criteria.map((c) => c.id)).toEqual(['opening-hook', 'momentum', 'accuracy', 'spoken-flow', 'house-voice', 'clarity', 'payoff']);
  });

  it('never asks the single film’s questions of a story', () => {
    for (const gate of ['RESEARCH', 'STORY_SELECTION', 'STORY', 'SCRIPT'] as const) {
      const r = rubricFor(gate, guide, ANTHOLOGY);
      for (const c of r.criteria) expect(`${c.label} ${c.question}`).not.toMatch(SINGLE_FILM_WORDING);
      expect(r.version).toMatch(/^anthology-/);
      // The prompt the Judge reads carries the story's criteria only.
      const prompt = judgePrompt({ gate, label: 'x', project: { title: 'T', topic: 't', targetMinutesMin: 4, targetMinutesMax: 7 }, channel: 'Say What?', rubric: r, digest: '' });
      expect(prompt).not.toMatch(SINGLE_FILM_WORDING);
    }
  });

  it('judges the narration, storyboard and render of a story as those of a film', () => {
    for (const gate of ['VOICE', 'STORYBOARD', 'ANIMATION'] as const) expect(baseRubricFor(gate, ANTHOLOGY)).toBe(BASE_RUBRICS[gate]);
  });

  it('every story rubric is a valid rubric with unique criteria', () => {
    for (const r of Object.values(anthologyStoryRubrics({ min: 4, max: 7 }))) {
      const parsed = Rubric.parse(r);
      expect(new Set(parsed.criteria.map((c) => c.id)).size).toBe(parsed.criteria.length);
      expect(parsed.passScore).toBe(BASE_RUBRICS[parsed.gate].passScore);
    }
  });
});
