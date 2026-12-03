import { ChannelProfile, HISTORY_ECONOMICS_PROFILE, JUDGE_GATES, Rubric, historyEconomicsGuide, type ChannelFormat } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { judgePrompt } from './prompts.ts';
import { BASE_RUBRICS, anthologyStoryRubrics, baseRubricFor, rubricFor, stagePresenceRubrics } from './rubrics.ts';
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
    const before = snapshot.baseRubrics as Record<string, unknown>;
    const now = JSON.parse(JSON.stringify(BASE_RUBRICS)) as Record<string, unknown>;
    expect(Object.fromEntries(Object.keys(before).map((gate) => [gate, now[gate]]))).toEqual(before);
    // The only gates added since are an anthology episode's, at which no film is ever judged.
    expect(Object.keys(now).filter((gate) => !(gate in before))).toEqual(['COMMISSION', 'EPISODE', 'EPISODE_FINAL']);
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

describe("the picture gates follow the channel's stage (profile.visual.presence)", () => {
  const explainer = { version: 3, content: { ...guide.content, scriptStyle: 'ANIMATED_EXPLAINER' as const } };
  /** The base wording that puts characters on stage in every scene. */
  const EVERY_SCENE = /every scene have characters on stage|a cartoon scene with characters acting in a set/;
  const sayWhat = ChannelProfile.parse(SAY_WHAT_PROFILE_V1).visual.presence;

  it('a stage with characters in every scene (History & Economics, the default) is judged exactly as before', () => {
    expect(HISTORY_ECONOMICS_PROFILE.visual.presence).toBe('every-scene');
    for (const gate of JUDGE_GATES) {
      expect(baseRubricFor(gate, null, 'every-scene')).toBe(BASE_RUBRICS[gate]);
      expect(baseRubricFor(gate, SINGLE_FILM, HISTORY_ECONOMICS_PROFILE.visual.presence)).toBe(BASE_RUBRICS[gate]);
      expect(rubricFor(gate, guide, null, 'every-scene')).toEqual(rubricFor(gate, guide));
      expect(rubricFor(gate, explainer, SINGLE_FILM, 'every-scene')).toEqual(rubricFor(gate, explainer));
    }
    expect(rubricFor('ANIMATION', guide).criteria.find((c) => c.id === 'characters')!.question).toMatch(EVERY_SCENE);
    expect(rubricFor('STORYBOARD', explainer).criteria.find((c) => c.id === 'style-stageable')!.question).toMatch(EVERY_SCENE);
  });

  it("a presenter-only stage (Say What?): the presenter in the framing segments only, the story's own people and places in its scenes", () => {
    expect(sayWhat).toBe('presenter-only');
    const render = rubricFor('ANIMATION', guide, ANTHOLOGY, sayWhat);
    expect(render.version).toBe('animation-presenter.1+guide.3');
    expect(render.criteria.map((c) => c.id).slice(0, 5)).toEqual(['on-screen', 'every-scene', 'no-placeholders', 'sound', 'honest']);
    expect(render.criteria[0]).toMatchObject({ weight: 3, passAt: 7 });
    expect(render.criteria[0]!.question).toMatch(/presenter appear only in the framing segments .* the story's own people and places .*no presenter in a story scene/);
    const board = rubricFor('STORYBOARD', explainer, ANTHOLOGY, sayWhat);
    expect(board.version).toBe('storyboard-presenter.1+guide.3+animated_explainer');
    expect(board.criteria.map((c) => c.id)).toEqual(expect.arrayContaining(['honest-pictures', 'rhythm', 'carries-story', 'producible', 'presenter-framing', 'style-stageable']));
    expect(board.criteria.find((c) => c.id === 'style-stageable')!.question).toMatch(/the presenter only in the framing segments/);
    for (const r of [render, board]) {
      for (const c of r.criteria) expect(c.question).not.toMatch(EVERY_SCENE);
      // The prompt the Judge reads asks who is on screen, never for characters in every scene.
      const prompt = judgePrompt({ gate: r.gate, label: 'x', project: { title: 'T', topic: 't', targetMinutesMin: 25, targetMinutesMax: 36 }, channel: 'Say What?', rubric: r, digest: '' });
      expect(prompt).not.toMatch(EVERY_SCENE);
      expect(prompt).toMatch(/presenter/);
    }
    // The gates before the pictures are the format's, whatever the stage.
    for (const gate of ['RESEARCH', 'STORY_SELECTION', 'STORY', 'SCRIPT', 'VOICE'] as const) expect(rubricFor(gate, guide, ANTHOLOGY, sayWhat)).toEqual(rubricFor(gate, guide, ANTHOLOGY));
  });

  it('a stage with no recurring figure: the story’s people and places, no presenter or guide', () => {
    const render = rubricFor('ANIMATION', null, null, 'none');
    expect(render.version).toBe('animation-no-figure.1');
    expect(render.criteria[0]!.question).toMatch(/no recurring presenter or guide figure/);
    expect(rubricFor('STORYBOARD', explainer, null, 'none').criteria.find((c) => c.id === 'style-stageable')!.question).toMatch(/no recurring figure/);
    for (const r of [render, rubricFor('STORYBOARD', explainer, null, 'none')]) for (const c of r.criteria) expect(c.question).not.toMatch(EVERY_SCENE);
  });

  it('every stage rubric is a valid rubric with unique criteria and the base pass score', () => {
    for (const presence of ['presenter-only', 'none'] as const) {
      for (const r of Object.values(stagePresenceRubrics(presence))) {
        const parsed = Rubric.parse(r);
        expect(new Set(parsed.criteria.map((c) => c.id)).size).toBe(parsed.criteria.length);
        expect(parsed.passScore).toBe(BASE_RUBRICS[parsed.gate].passScore);
        expect(parsed.version).not.toBe(BASE_RUBRICS[parsed.gate].version);
      }
    }
  });
});
