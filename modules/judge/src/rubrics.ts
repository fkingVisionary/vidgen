import { Rubric, parseScriptStyle, type ChannelFormat, type ChannelStyleGuideContent, type GuideRuleArea, type JudgeGate, type MinuteRange, type RubricCriterion } from '@docengine/core';

/**
 * The Judge's rubrics, one per gate: data, versioned (a change of a
 * criterion is a new version, so every judgement keeps the rubric it was
 * scored against). A channel's guide extends a rubric with its rules: each
 * rule of an area the gate governs becomes a criterion of its own, so a
 * review note that became a rule is checked on every later video.
 */

const c = (id: string, label: string, question: string, weight = 1, passAt = 5): RubricCriterion => ({ id, label, question, weight, passAt });

export const BASE_RUBRICS: Readonly<Record<JudgeGate, Rubric>> = {
  RESEARCH: {
    gate: 'RESEARCH',
    version: 'research.1',
    artifact: 'The research dossier under review: its summary, claim counts by verdict and its automated quality report.',
    passScore: 7,
    criteria: [
      c('evidence-depth', 'Evidence depth', 'Is there enough verified, high-tier evidence (primary, academic, archival) to carry a long documentary?', 2, 6),
      c('claims-separated', 'Known vs claimed', 'Does the dossier keep what is established apart from what is commonly claimed, disputed or myth?', 2, 6),
      c('open-questions', 'Open questions', 'Are the open questions and contested points named, so the story cannot present them as fact?'),
      c('coherence', 'Coherence', 'Do the timeline, prices and claims agree with each other (no unresolved coherence issue)?', 1, 6),
    ],
  },
  STORY_SELECTION: {
    gate: 'STORY_SELECTION',
    version: 'story-selection.1',
    artifact: 'The story pack open for selection: the proposed selection of story units, its premise and central question, and the mining quality report.',
    passScore: 7,
    criteria: [
      c('one-film', 'One film', 'Do the selected units make one documentary with a single central question, rather than a list of anecdotes?', 2, 6),
      c('human-stakes', 'Human stakes', 'Do the selected units carry people with desire, conflict and stakes, not only facts?', 2, 5),
      c('evidence-fit', 'Evidence fit', 'Is each selected unit supported by the dossier, with uncertain ones flagged as such?', 2, 6),
      c('variety', 'Variety', 'Do the units differ in kind (turning points, reveals, context), so the film does not repeat one beat?'),
    ],
  },
  STORY: {
    gate: 'STORY',
    version: 'story.1',
    artifact: 'The story architecture under review: its central question, sequences and beats with their evidence, and its quality report.',
    passScore: 7,
    criteria: [
      c('central-question', 'Central question', 'Is there one clear central question the film answers, set up early and paid off at the end?', 2, 6),
      c('structure', 'Structure and escalation', 'Do the sequences escalate and turn, with a cold open that earns attention and an ending that lands?', 2, 6),
      c('evidence-bound', 'Evidence-bound', 'Does every factual beat rest on dossier claims, with fictional devices labelled and never touching real people?', 3, 7),
      c('runtime', 'Runtime', 'Does the planned runtime fit the target range?', 1, 5),
    ],
  },
  SCRIPT: {
    gate: 'SCRIPT',
    version: 'script.2',
    artifact: 'The script version under review: its narration by section, the script editor’s scores, the quality gate and the fact check.',
    passScore: 7,
    criteria: [
      c('opening-hook', 'Opening hook', 'Do the first 30 seconds give the viewer a reason to stay (the most surprising true thing, the stakes or the question), with no slow scene-setting, greeting or context first?', 2, 6),
      c('momentum', 'Momentum', 'Does every section move the story and end on a turn that pulls the viewer into the next, with no stretch the viewer could skip without losing the story?', 2, 6),
      c('accuracy', 'Accuracy and hedging', 'Is every claim worded as its verdict allows (established stated, uncertain hedged, myths investigated), with nothing invented?', 3, 7),
      c('spoken-flow', 'Spoken flow', 'Does it read aloud naturally: varied sentence lengths, clear transitions, no screenplay description of the picture?', 2, 6),
      c('house-voice', 'House voice', 'Is it free of machine-written habits (stock phrases, fake dramatic beats, hype adverbs, micro-hooks)?', 2, 6),
      c('clarity', 'Clarity', 'Can a listener follow the money, the dates and the people without seeing the screen?', 1, 6),
      c('ending', 'Ending', 'Does the ending answer the central question and leave a thought, without a summary or a tease?', 1, 5),
    ],
  },
  VOICE: {
    gate: 'VOICE',
    version: 'voice.1',
    artifact: 'The whole-script narration under review: its voice QA findings, takes, durations and pronunciations.',
    passScore: 7,
    criteria: [
      c('complete', 'Complete', 'Does the narration cover the whole approved script, every chunk with an approved take?', 3, 8),
      c('clean-audio', 'Clean audio', 'Are there no failed, silent, truncated or anomalous takes (durations, silences, alignment)?', 2, 7),
      c('pronunciation', 'Pronunciation', 'Are names, places and foreign terms resolved and said as decided?', 2, 7),
      c('pacing', 'Pacing', 'Is the runtime within the target, without rushed or dragging stretches?', 1, 5),
    ],
  },
  STORYBOARD: {
    gate: 'STORYBOARD',
    version: 'storyboard.1',
    artifact: 'The whole-script storyboard version under review: its beats and shots on the narration clock, treatments, evidence coverage, rhythm, forecast and live QA.',
    passScore: 7,
    criteria: [
      c('honest-pictures', 'Honest pictures', 'Is every factual shot traced to its claims, reconstructions labelled, and no real person given a generated likeness?', 3, 7),
      c('rhythm', 'Rhythm', 'Do cuts fall on sentence or clause ends, with no shot held too long and treatments that vary?', 2, 6),
      c('carries-story', 'Carries the story', 'Do the pictures add what the narration cannot say, rather than repeat it?', 2, 6),
      c('producible', 'Producible', 'Can it be produced within the forecast and the per-video budget (no unpriced or generated-video shots it cannot afford)?', 1, 5),
    ],
  },
  ANIMATION: {
    gate: 'ANIMATION',
    version: 'animation.1',
    artifact: 'The finished animated render under review: its automatic checks, the look judge\'s score per scene, the cast it used and what was missing, and what code changed in each scene.',
    passScore: 7,
    criteria: [
      c('characters', 'Characters on screen', 'Does every scene have characters on stage acting on the narration, each character always looking the same (no missing cast, no empty scenes)?', 3, 7),
      c('every-scene', 'Every scene readable', 'Do the look scores show every scene readable at a glance, in the channel style, with nobody and nothing cut off?', 2, 6),
      c('no-placeholders', 'No placeholders', 'Is the render free of placeholders: blank cards, empty bubbles, bare backgrounds, giant props, text cut off at the frame edge?', 2, 7),
      c('sound', 'Sound', 'Do the narration and the music keep the loudness and level rules (music under the voice)?', 1, 7),
      c('honest', 'Honest pictures', 'Are real people shown only as labelled generic figures, fiction labelled, and no fact added by the pictures?', 2, 7),
    ],
  },
};

const minutes = (m: MinuteRange) => `${m.min}–${m.max} minutes`;

/**
 * The rubrics of one story of an anthology (a STORY project of an ANTHOLOGY
 * format): the single film's criteria that assume one long film with one
 * central question (one film, the central question, following the money,
 * carrying a long documentary) give way to a story's — a hook; a beginning,
 * a development, an escalation and a payoff; evidence-led; the story's own
 * length without padding. The other criteria are the single film's. The gates
 * after the script (narration, storyboard, render) judge a story as they
 * judge a film. `length` is the story's (the format's minutes per story).
 */
export function anthologyStoryRubrics(length: MinuteRange): Readonly<Partial<Record<JudgeGate, Rubric>>> {
  const base = BASE_RUBRICS;
  const keep = (gate: JudgeGate, id: string) => base[gate].criteria.find((x) => x.id === id)!;
  const hook = c('story-hook', 'Hook', 'Does the story open on something a viewer feels at once (the most surprising true thing, the stakes or the question), set up so the payoff answers it?', 2, 6);
  const arc = c('story-arc', 'Beginning to payoff', 'Does the story have a beginning (the hook and the setup), a development, an escalation and a payoff that resolves it, rather than a list of facts?', 2, 6);
  const led = c('evidence-led', 'Evidence-led', 'Does every factual beat rest on the evidence (interpretations attributed, fictional devices labelled and never touching real people), with nothing invented to make it more dramatic?', 3, 7);
  const fits = c('story-length', 'Length without padding', `Can the story hold ${minutes(length)} on its own evidence and turns, without padding or repetition?`, 1, 5);
  return {
    RESEARCH: {
      ...base.RESEARCH,
      version: 'anthology-research.1',
      criteria: [
        c('evidence-depth', 'Evidence depth', `Is there enough verified, high-tier evidence (primary, academic, archival) to tell this story for ${minutes(length)} without guessing?`, 2, 6),
        keep('RESEARCH', 'claims-separated'),
        keep('RESEARCH', 'open-questions'),
        c('coherence', 'Coherence', 'Do the timeline, the figures and the claims agree with each other (no unresolved coherence issue)?', 1, 6),
      ],
    },
    STORY_SELECTION: {
      ...base.STORY_SELECTION,
      version: 'anthology-story-selection.1',
      artifact: 'The story pack open for selection: the proposed selection of story units, its premise and the question the story raises, and the mining quality report.',
      criteria: [
        c('one-story', 'One story', 'Do the selected units make one story with a hook, a development, an escalation and a payoff, rather than a list of anecdotes?', 2, 6),
        keep('STORY_SELECTION', 'human-stakes'),
        keep('STORY_SELECTION', 'evidence-fit'),
        keep('STORY_SELECTION', 'variety'),
      ],
    },
    STORY: { ...base.STORY, version: 'anthology-story.1', artifact: 'The story architecture under review: the question the story raises, its sequences and beats with their evidence, and its quality report.', criteria: [hook, arc, led, fits] },
    SCRIPT: {
      ...base.SCRIPT,
      version: 'anthology-script.1',
      criteria: [
        ...base.SCRIPT.criteria.filter((x) => !['clarity', 'ending'].includes(x.id)),
        c('clarity', 'Clarity', 'Can a listener follow the people, the places, the dates and the figures without seeing the screen?', 1, 6),
        c('payoff', 'Payoff', 'Does the story end on its payoff, the hook answered and the escalation resolved, without a summary or a tease?', 1, 5),
      ],
    },
  };
}

/** The base rubric of a gate for a production's format: an anthology's story is judged as a story, everything else as a single film. */
export function baseRubricFor(gate: JudgeGate, format: Pick<ChannelFormat, 'key' | 'stories'> | null = null): Rubric {
  if (format?.key === 'ANTHOLOGY' && format.stories) return anthologyStoryRubrics(format.stories.minutesEach)[gate] ?? BASE_RUBRICS[gate];
  return BASE_RUBRICS[gate];
}

/** The guide rule areas each gate is judged against (every gate: 'other'). */
const GATE_AREAS: Readonly<Record<JudgeGate, readonly GuideRuleArea[]>> = {
  RESEARCH: ['other'],
  STORY_SELECTION: ['writing', 'other'],
  STORY: ['writing', 'other'],
  SCRIPT: ['writing', 'other'],
  VOICE: ['music', 'other'],
  STORYBOARD: ['visual', 'pacing', 'captions', 'other'],
  ANIMATION: ['visual', 'pacing', 'captions', 'music', 'other'],
};

/**
 * The rubric a gate is judged with: its base rubric for the production's
 * format (baseRubricFor: a single film's, or a story's of an anthology), plus
 * one criterion per rule of the channel's guide in an area the gate governs
 * (weight 1, pass at 6). The version names the guide version too
 * ("script.1+guide.3").
 */
export function rubricFor(gate: JudgeGate, guide: { version: number; content: Pick<ChannelStyleGuideContent, 'rules'> & { scriptStyle?: string } } | null, format: Pick<ChannelFormat, 'key' | 'stories'> | null = null): Rubric {
  const base = baseRubricFor(gate, format);
  if (!guide) return base;
  const areas = GATE_AREAS[gate];
  const rules = guide.content.rules.filter((r) => areas.includes(r.area));
  const taken = new Set(base.criteria.map((x) => x.id));
  // The channel's script style adds its own criteria (an animated explainer: comic beats, actable on a cartoon stage). An unknown style is an error.
  const style = parseScriptStyle(guide.content.scriptStyle);
  const styled = (style.judgeCriteria[gate as 'SCRIPT' | 'STORY' | 'STORYBOARD'] ?? []).map(([id, label, question]) => c(`style-${id}`, label, question, 2, 6));
  const extra = [
    ...styled,
    ...rules.map((r) => c(`rule-${r.id}`.slice(0, 80), `Channel rule: ${r.id}`.slice(0, 120), `Does the work keep this rule of the channel's guide: "${r.text}"?`.slice(0, 1200), 1, 6)),
  ].filter((x) => !taken.has(x.id));
  return Rubric.parse({ ...base, version: `${base.version}+guide.${guide.version}${styled.length ? `+${style.key.toLowerCase()}` : ''}`, criteria: [...base.criteria, ...extra].slice(0, 60) });
}
