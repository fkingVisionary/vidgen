import type { OpeningStyle, Rubric, RubricCriterion } from '@docengine/core';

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

/**
 * What a transition is judged on, as the writer's prompt asks for it (KI-979: it ends on the question or turn the next
 * story's first line answers, never on the line itself). The versions below were raised with these words.
 */
const TRANSITIONS_QUESTION =
  'Does each transition carry the last story\'s payoff to the question the next story\'s first line answers, without saying that line itself, naturally and without "next up" clichés?';

const c = (id: string, label: string, question: string, weight: number, passAt: number): RubricCriterion => ({ id, label, question, weight, passAt });

export const EPISODE_SCRIPT_RUBRIC: Rubric & { gate: 'SCRIPT' } = {
  gate: 'SCRIPT',
  version: 'episode-script.3',
  artifact:
    "The episode's frame script under review: the cold open, the introduction, each transition (between which stories) and the conclusion as numbered sections, each block with the story claims it cites and their verdicts; the quality gate and the fact check. Name every fix by its section number.",
  passScore: 7.5,
  criteria: [
    c('cold-open-tease', 'Cold open tease', "Does the cold open tease the episode's most arresting verified moments, so the viewer must stay, without spoiling any payoff?", 2, 7),
    c('intro', 'Introduction', "Is the intro short and in the presenter's voice, with the tagline and a clear promise of what is coming?", 1, 6),
    c('transitions', 'Transitions', TRANSITIONS_QUESTION, 2, 6),
    c('conclusion', 'Conclusion', 'Does the conclusion tie the theme together, add a last surprise and sign off?', 1.5, 6),
    c('accuracy', 'Accuracy', "Is every fact a story's approved claim, worded as its verdict allows, with nothing new?", 3, 7),
    c('presenter-voice', 'Presenter voice', 'First person, conversational, curious, occasionally cheeky, never mocking victims?', 1.5, 6),
  ],
};

/**
 * The SCRIPT gate's rubric for the frame of an episode that opens on its title (SW-033): the cold open is the title
 * alone, written by code and held to it by the pre-checks, so it is not judged as a tease; the intro is judged on its
 * new job, a spoiler failing it. Every other criterion is EPISODE_SCRIPT_RUBRIC's, word for word.
 */
export const EPISODE_SCRIPT_TITLE_FLASH_RUBRIC: Rubric & { gate: 'SCRIPT' } = {
  gate: 'SCRIPT',
  version: 'episode-script.4-title-flash',
  artifact:
    "The frame script: the title flash (the episode's title alone, written by code), the introduction, each transition (between which stories) and the conclusion as numbered sections, each block with its cited claims and verdicts; the quality gate and the fact check. Name every fix by section number.",
  passScore: 7.5,
  criteria: [
    c(
      'intro',
      'Introduction',
      "Straight after the title, does the intro (about twenty seconds) greet in the presenter's first person, say the tagline, and say what the video is about and why its stories belong together — the theme and the promise only? It must spoil and explain no story: a story's person, place, date, figure, event or outcome in it fails this criterion.",
      3,
      7,
    ),
    ...EPISODE_SCRIPT_RUBRIC.criteria.filter((x) => x.id !== 'cold-open-tease' && x.id !== 'intro'),
  ],
};

/**
 * The transitions question of a frame whose first transition opens with the episode's one ask to subscribe (SW-055):
 * the channel asks for that line, so it is judged on being short, warm and the presenter's own, never as a cliché.
 */
export const SUBSCRIBE_TRANSITIONS_QUESTION = `${TRANSITIONS_QUESTION} The first transition opens with the episode's one short ask to subscribe, which the channel asks for: judge that line on being brief, warm and in the presenter's voice, not as a cliché; an ask anywhere else, or a second one, fails this criterion.`;

/**
 * The frame's SCRIPT rubric by how its episode opens: a teaser (EPISODE_SCRIPT_RUBRIC, as it always was) or a title
 * flash. `subscribeAsk` (the frame was written with the episode's one ask to subscribe, SW-055): the same rubric with
 * the transitions question that expects it (version "+subscribe"); without it the rubric is returned as it always was.
 */
export const episodeScriptRubric = (opening: OpeningStyle = 'TEASER', o: { subscribeAsk?: boolean } = {}): Rubric & { gate: 'SCRIPT' } => {
  const base = opening === 'TITLE_FLASH' ? EPISODE_SCRIPT_TITLE_FLASH_RUBRIC : EPISODE_SCRIPT_RUBRIC;
  if (!o.subscribeAsk) return base;
  return { ...base, version: `${base.version}+subscribe`, criteria: base.criteria.map((x) => (x.id === 'transitions' ? { ...x, question: SUBSCRIBE_TRANSITIONS_QUESTION } : x)) };
};
