import { HISTORY_ECONOMICS_PROFILE, Rubric, openingStyleOf, parseScriptStyle, type ChannelFormat, type ChannelStyleGuideContent, type ChannelVisual, type CommissioningProfile, type GuideRuleArea, type JudgeGate, type MinuteRange, type ProjectKind, type RubricCriterion } from '@docengine/core';
import { EPISODE_SCRIPT_RUBRIC, episodeScriptRubric } from '@docengine/script';
import { commissionRubric } from './commissioning.ts';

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
  // The anthology episode's gates (docs/design/ANTHOLOGY_EPISODES.md §3.2, §5.3, §9.4). A story is commissioned on
  // its channel's own criteria and bands (its profile's commissioning section, with floors: commissionRubric): this
  // base is the default profile's, used only where no channel profile applies.
  COMMISSION: commissionRubric(HISTORY_ECONOMICS_PROFILE.editorial.commissioning, null),
  EPISODE: {
    gate: 'EPISODE',
    version: 'episode.1',
    artifact: 'The running order under review: the theme and logline, each story in order with its subject, era, region, tone, commission score, hook and payoff, the computed runtime and the order penalties.',
    passScore: 7,
    criteria: [
      c('cohesion', 'Cohesion', 'Do the stories belong under the theme, so the theme promises something each one delivers?', 2, 6),
      c('variety', 'Variety', 'Do subject, era, geography and tone vary from story to story, with no two similar stories adjacent?', 1.5, 6),
      c('ordering', 'Ordering', 'Does it open with a strong, broadly appealing story and keep a top story for the end, with an escalating middle?', 1.5, 6),
      c('cold-open', 'Cold open material', 'Are there at least three arresting, verified moments across the stories that can be teased without spoiling a payoff?', 1.5, 6),
      c('transitions', 'Transitions', "Does each story's payoff offer a natural bridge to the next story's hook?", 1, 5),
      c('ending', 'Ending', 'Does the last story land, and can the conclusion tie the episode together with a last surprise?', 1.5, 6),
      c('runtime', 'Runtime', "Does the total fit the episode's runtime window without stretching any story (computed by code and shown as a fact)?", 1, 6),
      c('appeal', 'Appeal', "Would the channel's audience click this episode and stay to the end?", 2, 6),
    ],
  },
  EPISODE_FINAL: {
    gate: 'EPISODE_FINAL',
    version: 'episode-final.1',
    artifact: 'The assembled episode and its package under review: the connective script, each story in summary with its scores, the running order and chapters, the QA and vision findings, the cold-open teases and the package.',
    passScore: 7.5,
    criteria: [
      c('viewer-experience', 'Viewer experience', 'Is the pacing right across the whole episode, with no dead stretches and no abrupt joins (from the durations, the QA and the connective script)?', 2, 6),
      c('pays-off', 'Pays off', 'Is every word of each title and every thumbnail element paid off by an approved claim spoken in the video?', 3, 7),
      c('cold-open-payoff', 'Cold-open payoff', 'Does every teased moment appear later in the episode, unspoiled?', 2, 7),
      c('joins', 'Joins', 'Do the transitions land, and do the presenter segments sit naturally between the stories?', 1.5, 6),
      c('brand-and-presenter', 'Brand and presenter', 'Is the presenter on-model, the universe illustrated and every lower-third right (from the vision findings)?', 1.5, 6),
      c('accuracy-at-the-joins', 'Accuracy at the joins', "Does the connective text add no fact the stories' approved claims do not support?", 2, 7),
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

/** Who is on the channel's stage (its profile's visual.presence): characters in every scene (the default), only the presenter, or no recurring figure. */
export type StagePresence = ChannelVisual['presence'];

const FRAMING = 'the framing segments (the opening, the introduction, the transitions, the close)';

/**
 * The render rubric of a presenter-only channel's story render that carries the narrator on screen (SW-024,
 * contracts/narrator.ts): the presenter stands small in the bottom-left corner of the story's scenes as its narrator,
 * talking with the narration and reacting to it, and steps aside where a shot needs the whole frame. Who is on screen
 * is the story's own people with him only in his corner (he is never drawn into a scene as a character), and he is
 * judged on his share of the story, his step-asides, keeping clear of faces, words and the scene's object, his mouth
 * and his reactions. What code measured of him (coverage against the channel's target and floor, his timeline with the
 * reason for every run away, overlaps, his mouth against the narration, his reactions) is in the digest as facts; a
 * render below the floor, over a face or with a mouth out of time never reaches the model (renderPrecheck). A render
 * without him keeps 'animation-presenter.1' word for word.
 */
export const NARRATOR_ANIMATION_RUBRIC: Rubric = {
  ...BASE_RUBRICS.ANIMATION,
  version: 'animation-presenter-narrator.1',
  artifact: "The finished animated render under review: its automatic checks, the look judge's score per scene, the cast it used and what was missing, what code changed in each scene, and what code measured of the narrator (his share, his runs away and why, overlaps, his mouth, his reactions).",
  criteria: [
    ...BASE_RUBRICS.ANIMATION.criteria.map((x) =>
      x.id === 'characters'
        ? c('on-screen', 'Who is on screen', "Does every story scene show the story's own people and places acting on the narration, each person always looking the same, with the presenter only as the small narrator in the bottom-left corner and never drawn into a scene as a character (no missing cast, no blank scenes)?", 3, 7)
        : x,
    ),
    c('narrator-share', "The narrator's share", "Is the narrator on screen for his share of the story, near the channel's target and above its floor (the coverage is a measured fact), rather than gone for long stretches?", 2, 6),
    c('narrator-steps-aside', 'Steps aside for the frame', 'Does the narrator step aside where the story needs the whole frame (maps, documents, charts, timelines, the climax, wide establishing shots) and come back after, every run away having its reason in the measured timeline?', 1, 6),
    c('narrator-clear', 'Never in the way', "Does the narrator never cover a story character's face, the words on the picture or the object a scene is about (the overlaps are a measured fact)?", 2, 7),
    c('narrator-mouth', 'Talks with the narration', 'Does his mouth move only while the narration speaks, and rest while it is silent (the measured mouth facts)?', 1, 6),
    c('narrator-reactions', 'Reacts to the story', 'Do his face and pose fit each beat (shocked at a reveal, skeptical at a doubtful claim, thoughtful in a somber story, never grinning over a death)?', 1, 6),
  ],
};

/**
 * The picture gates' rubrics (STORYBOARD, ANIMATION) for a channel whose stage is not filled with characters in
 * every scene. Presenter-only (Say What?): the presenter appears only in the framing segments and the story's scenes
 * show the story's own people and places; no recurring figure: the scenes show the story's people and places, with
 * no presenter or guide. The render's "characters on stage in every scene" gives way to who is on screen, and the
 * storyboard is judged on it too. Every scene filled with characters (the default) keeps the base rubrics.
 * `narrator`: the render under review carries the narrator on screen; presenter-only, its render rubric is
 * NARRATOR_ANIMATION_RUBRIC (the storyboard's is unchanged: he is never planned into a shot). No recurring figure has
 * no narrator, and ignores it.
 */
export function stagePresenceRubrics(presence: Exclude<StagePresence, 'every-scene'>, narrator = false): Readonly<Partial<Record<JudgeGate, Rubric>>> {
  const base = BASE_RUBRICS;
  const presenter = presence === 'presenter-only';
  const tag = presenter ? 'presenter' : 'no-figure';
  const onScreen = presenter
    ? c('on-screen', 'Who is on screen', `Does the presenter appear only in ${FRAMING}, always looking the same, while every other scene shows the story's own people and places acting on the narration, each person always looking the same (no presenter in a story scene, no missing cast, no blank scenes)?`, 3, 7)
    : c('on-screen', 'Who is on screen', 'Does every scene show the people and places the narration is about, each person always looking the same, with no recurring presenter or guide figure and no missing cast or blank scenes?', 3, 7);
  const planned = presenter
    ? c('presenter-framing', 'The presenter in the framing only', `Does the storyboard put the presenter only in ${FRAMING}, and show the story's own people and places in every other shot?`, 2, 6)
    : c('no-recurring-figure', 'No recurring figure', 'Does every shot show the people, places and things the narration is about, with no recurring presenter or guide figure?', 2, 6);
  return {
    STORYBOARD: { ...base.STORYBOARD, version: `storyboard-${tag}.1`, criteria: [...base.STORYBOARD.criteria, planned] },
    ANIMATION: presenter && narrator ? NARRATOR_ANIMATION_RUBRIC : { ...base.ANIMATION, version: `animation-${tag}.1`, criteria: base.ANIMATION.criteria.map((x) => (x.id === 'characters' ? onScreen : x)) },
  };
}

/** A script style's criterion that assumes characters in every shot, as a stage with only the presenter (or no recurring figure) asks it. */
const STAGED_STYLE_QUESTIONS: Readonly<Record<Exclude<StagePresence, 'every-scene'>, Readonly<Record<string, string>>>> = {
  'presenter-only': {
    stageable: `Is every shot a scene the stage can draw, the story's own people and places in a set and the presenter only in ${FRAMING}, with no shot the stage cannot draw (macro of a page, hands, textures, a full-frame painting)?`,
  },
  none: {
    stageable: 'Is every shot a scene the stage can draw, the people and places of the story in a set with no recurring figure, with no shot the stage cannot draw (macro of a page, hands, textures, a full-frame painting)?',
  },
};

/**
 * The SCRIPT rubric of an anthology episode's frame (§7.4: the cold open, the introduction, the transitions and the
 * conclusion): the episode script writer's EPISODE_SCRIPT_RUBRIC (modules/script/src/episode-rubric.ts), data it owns.
 */
export const FRAME_SCRIPT_RUBRIC: Rubric = EPISODE_SCRIPT_RUBRIC;

/**
 * The base rubric of a gate for a production's format and its channel's stage: an anthology's story is judged as a
 * story, everything else as a single film; a stage with only the presenter, or no recurring figure, is judged on who
 * is on screen (stagePresenceRubrics) rather than on characters in every scene. An episode's frame (kind
 * EPISODE_FRAME) has a SCRIPT rubric of its own (FRAME_SCRIPT_RUBRIC; SW-033: a format that opens on a title flash
 * judges the intro on giving nothing away instead of the cold open's tease). `narrator`: the render under review carries
 * the narrator on screen (a presenter-only stage's render is judged on him too).
 */
export function baseRubricFor(gate: JudgeGate, format: (Pick<ChannelFormat, 'key' | 'stories'> & Partial<Pick<ChannelFormat, 'parts'>>) | null = null, presence: StagePresence = 'every-scene', kind: ProjectKind = 'FILM', narrator = false, subscribeAsk = false): Rubric {
  if (gate === 'SCRIPT' && kind === 'EPISODE_FRAME') return format?.parts || subscribeAsk ? episodeScriptRubric(format?.parts ? openingStyleOf({ parts: format.parts }) : 'TEASER', { subscribeAsk }) : FRAME_SCRIPT_RUBRIC;
  const story = format?.key === 'ANTHOLOGY' && format.stories ? anthologyStoryRubrics(format.stories.minutesEach)[gate] : undefined;
  const staged = presence !== 'every-scene' ? stagePresenceRubrics(presence, narrator)[gate] : undefined;
  return story ?? staged ?? BASE_RUBRICS[gate];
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
  COMMISSION: ['other'],
  EPISODE: ['writing', 'pacing', 'other'],
  EPISODE_FINAL: ['visual', 'pacing', 'captions', 'music', 'writing', 'other'],
};

/** The commissioning a COMMISSION rubric is built from: a profile and the guide version it is from (null: the defaults). */
export interface CommissioningSource {
  profile: Pick<CommissioningProfile, 'criteria' | 'reviewAt'>;
  guideVersion: number | null;
}

export interface RubricOptions {
  /** The project's kind: an episode's frame has a SCRIPT rubric of its own (FILM when not given). */
  kind?: ProjectKind;
  /**
   * COMMISSION: the commissioning that applies (an episode's snapshot of its guide's profile); else the guide's own
   * profile, else the defaults (BASE_RUBRICS.COMMISSION).
   */
  commissioning?: CommissioningSource | null;
  /**
   * ANIMATION: the render under review carries the narrator on screen (SW-024: its stored spec's `narrator`, what the
   * renderer drew; never the channel's profile, so a render made before the channel turned him on is judged as it was
   * made). With a presenter-only stage it is judged with NARRATOR_ANIMATION_RUBRIC; false or absent: as before.
   */
  narrator?: boolean;
  /**
   * SCRIPT of an episode's frame: the frame was written with the episode's one ask to subscribe (SW-055; its saved
   * meta, never the channel's profile, so a frame written before the channel asked is judged as it was written).
   */
  subscribeAsk?: boolean;
}

/** The most criteria a rubric holds (the Rubric contract, and the Judge's answer). */
export const RUBRIC_MAX_CRITERIA = 60;

/**
 * The rubric a gate is judged with: its base rubric for the production's
 * format and the channel's stage (baseRubricFor: a single film's, or a story's
 * of an anthology; who is on screen), plus one criterion per rule of the
 * channel's guide in an area the gate governs (weight 1, pass at 6). The
 * version names the guide version too ("script.1+guide.3"). COMMISSION is
 * judged on the channel's commissioning criteria alone (commissionRubric:
 * code decides on them, so no rule is added): "commission.1+guide.3".
 */
export function rubricFor(
  gate: JudgeGate,
  guide: { version: number; content: Pick<ChannelStyleGuideContent, 'rules'> & { scriptStyle?: string; profile?: { editorial: { commissioning: CommissioningSource['profile'] } } } } | null,
  format: (Pick<ChannelFormat, 'key' | 'stories'> & Partial<Pick<ChannelFormat, 'parts'>>) | null = null,
  presence: StagePresence = 'every-scene',
  opts: RubricOptions = {},
): Rubric {
  if (gate === 'COMMISSION') {
    const own = opts.commissioning ?? (guide?.content.profile ? { profile: guide.content.profile.editorial.commissioning, guideVersion: guide.version } : null);
    return own ? commissionRubric(own.profile, own.guideVersion) : BASE_RUBRICS.COMMISSION;
  }
  const base = baseRubricFor(gate, format, presence, opts.kind, opts.narrator, opts.subscribeAsk);
  if (!guide) return base;
  const areas = GATE_AREAS[gate];
  const rules = guide.content.rules.filter((r) => areas.includes(r.area));
  const taken = new Set(base.criteria.map((x) => x.id));
  // The channel's script style adds its own criteria (an animated explainer: comic beats, actable on a cartoon stage). An unknown style is an error.
  const style = parseScriptStyle(guide.content.scriptStyle);
  const staged = presence === 'every-scene' ? {} : STAGED_STYLE_QUESTIONS[presence];
  const styled = (style.judgeCriteria[gate as 'SCRIPT' | 'STORY' | 'STORYBOARD'] ?? []).map(([id, label, question]) => c(`style-${id}`, label, staged[id] ?? question, 2, 6));
  const extra = [
    ...styled,
    ...rules.map((r) => c(`rule-${r.id}`.slice(0, 80), `Channel rule: ${r.id}`.slice(0, 120), `Does the work keep this rule of the channel's guide: "${r.text}"?`.slice(0, 1200), 1, 6)),
  ].filter((x) => !taken.has(x.id) && Boolean(taken.add(x.id)));
  // KI-910 (J10): one criterion an id (two rules whose ids cut to the same 80 characters were one id twice), and where
  // the guide's rules do not all fit the rubric's 60, its version says how many were left unjudged.
  const room = Math.max(0, RUBRIC_MAX_CRITERIA - base.criteria.length);
  const cut = extra.length > room ? `+cut.${extra.length - room}` : '';
  return Rubric.parse({ ...base, version: `${base.version}+guide.${guide.version}${styled.length ? `+${style.key.toLowerCase()}` : ''}${cut}`, criteria: [...base.criteria, ...extra.slice(0, room)] });
}
