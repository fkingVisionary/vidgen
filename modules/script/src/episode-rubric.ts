import type { Rubric, RubricCriterion } from '@docengine/core';

/**
 * The SCRIPT gate's rubric for an anthology episode's frame script (docs/design/ANTHOLOGY_EPISODES.md §7.4): the cold
 * open, the introduction, the transitions and the conclusion the presenter speaks. Data only: the Judge's rubric
 * resolution returns it for frame projects. The digest lists the parts as numbered sections ("3. T1 (S1 → S2)") and
 * the rubric asks for fixes by section number, so a send-back reads them like any script's.
 *
 * The code pre-checks that decide the gate without a model call (a word budget missed by more than 15%, an unresolved
 * claim key, a payoff before its story, a framing line with a figure, a part no fact check has covered) are
 * `framePrechecks` in episode.ts.
 */

const c = (id: string, label: string, question: string, weight: number, passAt: number): RubricCriterion => ({ id, label, question, weight, passAt });

export const EPISODE_SCRIPT_RUBRIC: Rubric & { gate: 'SCRIPT' } = {
  gate: 'SCRIPT',
  version: 'episode-script.1',
  artifact:
    "The episode's frame script under review: the cold open, the introduction, each transition (between which stories) and the conclusion as numbered sections, each block with the story claims it cites and their verdicts; the quality gate and the fact check. Name every fix by its section number.",
  passScore: 7.5,
  criteria: [
    c('cold-open-tease', 'Cold open tease', "Does the cold open tease the episode's most arresting verified moments, so the viewer must stay, without spoiling any payoff?", 2, 7),
    c('intro', 'Introduction', "Is the intro short and in the presenter's voice, with the tagline and a clear promise of what is coming?", 1, 6),
    c('transitions', 'Transitions', 'Does each transition carry the last story\'s payoff into the next story\'s hook, naturally and without "next up" clichés?', 2, 6),
    c('conclusion', 'Conclusion', 'Does the conclusion tie the theme together, add a last surprise and sign off?', 1.5, 6),
    c('accuracy', 'Accuracy', "Is every fact a story's approved claim, worded as its verdict allows, with nothing new?", 3, 7),
    c('presenter-voice', 'Presenter voice', 'First person, conversational, curious, occasionally cheeky, never mocking victims?', 1.5, 6),
  ],
};
