import { ChannelProfile, HISTORY_ECONOMICS_PROFILE, JUDGE_GATES, Rubric, historyEconomicsGuide, type ChannelFormat } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { judgePrompt } from './prompts.ts';
import { BASE_RUBRICS, NARRATOR_ANIMATION_RUBRIC, anthologyStoryRubrics, baseRubricFor, rubricFor, stagePresenceRubrics } from './rubrics.ts';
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

describe('the narrator on screen (SW-024): a render that carries him is judged on him too', () => {
  const sayWhat = 'presenter-only' as const;
  const explainer = { version: 3, content: { ...guide.content, scriptStyle: 'ANIMATED_EXPLAINER' as const } };
  /**
   * The stage rubrics as they were before the narrator (JSON.stringify of stagePresenceRubrics at f19ea87), byte for
   * byte: a render without him is judged with exactly these words, ids and versions.
   */
  const PRESENTER_ONLY_TODAY =
    `{"STORYBOARD":{"gate":"STORYBOARD","version":"storyboard-presenter.1","artifact":"The whole-script storyboard version under review: its beats and shots on the narration clock, treatments, evidence coverage, rhythm, forecast and live QA.","passScore":7,"criteria":[{"id":"honest-pictures","label":"Honest pictures","question":"Is every factual shot traced to its claims, reconstructions labelled, and no real person given a generated likeness?","weight":3,"passAt":7},{"id":"rhythm","label":"Rhythm","question":"Do cuts fall on sentence or clause ends, with no shot held too long and treatments that vary?","weight":2,"passAt":6},{"id":"carries-story","label":"Carries the story","question":"Do the pictures add what the narration cannot say, rather than repeat it?","weight":2,"passAt":6},{"id":"producible","label":"Producible","question":"Can it be produced within the forecast and the per-video budget (no unpriced or generated-video shots it cannot afford)?","weight":1,"passAt":5},{"id":"presenter-framing","label":"The presenter in the framing only","question":"Does the storyboard put the presenter only in the framing segments (the opening, the introduction, the transitions, the close), and show the story's own people and places in every other shot?","weight":2,"passAt":6}]},"ANIMATION":{"gate":"ANIMATION","version":"animation-presenter.1","artifact":"The finished animated render under review: its automatic checks, the look judge's score per scene, the cast it used and what was missing, and what code changed in each scene.","passScore":7,"criteria":[{"id":"on-screen","label":"Who is on screen","question":"Does the presenter appear only in the framing segments (the opening, the introduction, the transitions, the close), always looking the same, while every other scene shows the story's own people and places acting on the narration, each person always looking the same (no presenter in a story scene, no missing cast, no blank scenes)?","weight":3,"passAt":7},{"id":"every-scene","label":"Every scene readable","question":"Do the look scores show every scene readable at a glance, in the channel style, with nobody and nothing cut off?","weight":2,"passAt":6},{"id":"no-placeholders","label":"No placeholders","question":"Is the render free of placeholders: blank cards, empty bubbles, bare backgrounds, giant props, text cut off at the frame edge?","weight":2,"passAt":7},{"id":"sound","label":"Sound","question":"Do the narration and the music keep the loudness and level rules (music under the voice)?","weight":1,"passAt":7},{"id":"honest","label":"Honest pictures","question":"Are real people shown only as labelled generic figures, fiction labelled, and no fact added by the pictures?","weight":2,"passAt":7}]}}`;

  const NO_FIGURE_TODAY =
    `{"STORYBOARD":{"gate":"STORYBOARD","version":"storyboard-no-figure.1","artifact":"The whole-script storyboard version under review: its beats and shots on the narration clock, treatments, evidence coverage, rhythm, forecast and live QA.","passScore":7,"criteria":[{"id":"honest-pictures","label":"Honest pictures","question":"Is every factual shot traced to its claims, reconstructions labelled, and no real person given a generated likeness?","weight":3,"passAt":7},{"id":"rhythm","label":"Rhythm","question":"Do cuts fall on sentence or clause ends, with no shot held too long and treatments that vary?","weight":2,"passAt":6},{"id":"carries-story","label":"Carries the story","question":"Do the pictures add what the narration cannot say, rather than repeat it?","weight":2,"passAt":6},{"id":"producible","label":"Producible","question":"Can it be produced within the forecast and the per-video budget (no unpriced or generated-video shots it cannot afford)?","weight":1,"passAt":5},{"id":"no-recurring-figure","label":"No recurring figure","question":"Does every shot show the people, places and things the narration is about, with no recurring presenter or guide figure?","weight":2,"passAt":6}]},"ANIMATION":{"gate":"ANIMATION","version":"animation-no-figure.1","artifact":"The finished animated render under review: its automatic checks, the look judge's score per scene, the cast it used and what was missing, and what code changed in each scene.","passScore":7,"criteria":[{"id":"on-screen","label":"Who is on screen","question":"Does every scene show the people and places the narration is about, each person always looking the same, with no recurring presenter or guide figure and no missing cast or blank scenes?","weight":3,"passAt":7},{"id":"every-scene","label":"Every scene readable","question":"Do the look scores show every scene readable at a glance, in the channel style, with nobody and nothing cut off?","weight":2,"passAt":6},{"id":"no-placeholders","label":"No placeholders","question":"Is the render free of placeholders: blank cards, empty bubbles, bare backgrounds, giant props, text cut off at the frame edge?","weight":2,"passAt":7},{"id":"sound","label":"Sound","question":"Do the narration and the music keep the loudness and level rules (music under the voice)?","weight":1,"passAt":7},{"id":"honest","label":"Honest pictures","question":"Are real people shown only as labelled generic figures, fiction labelled, and no fact added by the pictures?","weight":2,"passAt":7}]}}`;

  it('a render without him is judged word for word as before: the same rubric ids, versions and text', () => {
    expect(JSON.stringify(stagePresenceRubrics('presenter-only'))).toBe(PRESENTER_ONLY_TODAY);
    expect(JSON.stringify(stagePresenceRubrics('presenter-only', false))).toBe(PRESENTER_ONLY_TODAY);
    expect(JSON.stringify(stagePresenceRubrics('none'))).toBe(NO_FIGURE_TODAY);
    // A stage with no recurring figure has no narrator: the flag changes nothing there.
    expect(JSON.stringify(stagePresenceRubrics('none', true))).toBe(NO_FIGURE_TODAY);
    for (const gate of JUDGE_GATES) {
      for (const presence of ['every-scene', 'presenter-only', 'none'] as const) {
        for (const format of [null, SINGLE_FILM, ANTHOLOGY]) {
          expect(JSON.stringify(rubricFor(gate, guide, format, presence, { narrator: false }))).toBe(JSON.stringify(rubricFor(gate, guide, format, presence)));
          expect(JSON.stringify(baseRubricFor(gate, format, presence, 'FILM', false))).toBe(JSON.stringify(baseRubricFor(gate, format, presence)));
        }
      }
    }
    expect(rubricFor('ANIMATION', guide, ANTHOLOGY, sayWhat).version).toBe('animation-presenter.1+guide.3');
    expect(rubricFor('ANIMATION', null, ANTHOLOGY, sayWhat).version).toBe('animation-presenter.1');
  });

  it("with him, a presenter-only stage's render is judged with animation-presenter-narrator.1, in these words", () => {
    const r = rubricFor('ANIMATION', null, ANTHOLOGY, sayWhat, { narrator: true });
    expect(r).toBe(NARRATOR_ANIMATION_RUBRIC);
    expect(r).toEqual({
      gate: 'ANIMATION',
      version: 'animation-presenter-narrator.1',
      artifact: "The finished animated render under review: its automatic checks, the look judge's score per scene, the cast it used and what was missing, what code changed in each scene, and what code measured of the narrator (his share, his runs away and why, overlaps, his mouth, his reactions).",
      passScore: 7,
      criteria: [
        { id: 'on-screen', label: 'Who is on screen', question: "Does every story scene show the story's own people and places acting on the narration, each person always looking the same, with the presenter only as the small narrator in the bottom-left corner and never drawn into a scene as a character (no missing cast, no blank scenes)?", weight: 3, passAt: 7 },
        BASE_RUBRICS.ANIMATION.criteria[1],
        BASE_RUBRICS.ANIMATION.criteria[2],
        BASE_RUBRICS.ANIMATION.criteria[3],
        BASE_RUBRICS.ANIMATION.criteria[4],
        { id: 'narrator-share', label: "The narrator's share", question: "Is the narrator on screen for his share of the story, near the channel's target and above its floor (the coverage is a measured fact), rather than gone for long stretches?", weight: 2, passAt: 6 },
        { id: 'narrator-steps-aside', label: 'Steps aside for the frame', question: 'Does the narrator step aside where the story needs the whole frame (maps, documents, charts, timelines, the climax, wide establishing shots) and come back after, every run away having its reason in the measured timeline?', weight: 1, passAt: 6 },
        { id: 'narrator-clear', label: 'Never in the way', question: "Does the narrator never cover a story character's face, the words on the picture or the object a scene is about (the overlaps are a measured fact)?", weight: 2, passAt: 7 },
        { id: 'narrator-mouth', label: 'Talks with the narration', question: 'Does his mouth move only while the narration speaks, and rest while it is silent (the measured mouth facts)?', weight: 1, passAt: 6 },
        { id: 'narrator-reactions', label: 'Reacts to the story', question: 'Do his face and pose fit each beat (shocked at a reveal, skeptical at a doubtful claim, thoughtful in a somber story, never grinning over a death)?', weight: 1, passAt: 6 },
      ],
    });
    expect(BASE_RUBRICS.ANIMATION.criteria.slice(1).map((c) => c.id)).toEqual(['every-scene', 'no-placeholders', 'sound', 'honest']);
    // The guide's rules are added as to any rubric, and the version names the guide.
    const guided = rubricFor('ANIMATION', explainer, ANTHOLOGY, sayWhat, { narrator: true });
    expect(guided.version).toBe('animation-presenter-narrator.1+guide.3');
    expect(guided.criteria.slice(0, NARRATOR_ANIMATION_RUBRIC.criteria.length)).toEqual(NARRATOR_ANIMATION_RUBRIC.criteria);
    expect(rubricFor('ANIMATION', guide, SINGLE_FILM, sayWhat, { narrator: true }).version).toBe('animation-presenter-narrator.1+guide.3');
  });

  it('only the render gate of a presenter-only stage changes: the storyboard, the other gates and the other stages are as without him', () => {
    expect(JSON.stringify(stagePresenceRubrics('presenter-only', true).STORYBOARD)).toBe(JSON.stringify(stagePresenceRubrics('presenter-only').STORYBOARD));
    for (const gate of JUDGE_GATES) {
      for (const presence of ['every-scene', 'presenter-only', 'none'] as const) {
        if (gate === 'ANIMATION' && presence === 'presenter-only') continue;
        expect(JSON.stringify(rubricFor(gate, explainer, ANTHOLOGY, presence, { narrator: true }))).toBe(JSON.stringify(rubricFor(gate, explainer, ANTHOLOGY, presence)));
      }
    }
  });

  it('the prompt the Judge reads asks about him in his corner, never for the presenter in the framing segments only', () => {
    const r = rubricFor('ANIMATION', guide, ANTHOLOGY, sayWhat, { narrator: true });
    const prompt = judgePrompt({ gate: 'ANIMATION', label: 'x', project: { title: 'T', topic: 't', targetMinutesMin: 4, targetMinutesMax: 7 }, channel: 'Say What?', rubric: r, digest: '' });
    expect(prompt).toContain('# Rubric animation-presenter-narrator.1+guide.3');
    for (const id of ['on-screen', 'narrator-share', 'narrator-steps-aside', 'narrator-clear', 'narrator-mouth', 'narrator-reactions']) expect(prompt).toContain(`- ${id} (weight `);
    expect(prompt).not.toMatch(/appear only in the framing segments|no presenter in a story scene|every scene have characters on stage/);
    expect(prompt).toMatch(/small narrator in the bottom-left corner/);
  });

  it('is a valid rubric with unique criteria and the base pass score', () => {
    const parsed = Rubric.parse(NARRATOR_ANIMATION_RUBRIC);
    expect(new Set(parsed.criteria.map((c) => c.id)).size).toBe(parsed.criteria.length);
    expect(parsed.passScore).toBe(BASE_RUBRICS.ANIMATION.passScore);
    expect(parsed.version).not.toBe(stagePresenceRubrics(sayWhat).ANIMATION!.version);
  });
});
