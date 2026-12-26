import { z } from 'zod';

/**
 * Script styles (2026-12-05, user direction): a channel chooses how its
 * videos are written, and every writing stage follows it — story mining and
 * architecture, the script (plan, write, refine, narration pass, editor,
 * performance) and the storyboard — instead of the one documentary voice the
 * pipeline was built with. A cartoon channel written as a documentary got
 * shots no cartoon can stage (macros of pages, hands, empty streets).
 *
 * DOCUMENTARY is the pipeline as it was: no block is added to any prompt and
 * no check is relaxed. Another style adds a block to each stage's system
 * prompt that REPLACES the documentary voice and format, and relaxes the
 * style warnings that would fight it. The evidence rules (claims, verdicts,
 * hedging, quotations, real people, fiction boundaries) are never relaxed by
 * any style.
 */

export const SCRIPT_STYLES = ['DOCUMENTARY', 'ANIMATED_EXPLAINER', 'CURIOSITY_DOCUMENTARY'] as const;
export type ScriptStyleKey = (typeof SCRIPT_STYLES)[number];

/** The writing stages a style speaks to. */
export const SCRIPT_STYLE_STAGES = ['story', 'script', 'performance', 'storyboard', 'judge'] as const;
export type ScriptStyleStage = (typeof SCRIPT_STYLE_STAGES)[number];

export interface ScriptStyleProfile {
  key: ScriptStyleKey;
  label: string;
  /** One line for the channel page. */
  summary: string;
  /**
   * What this style writes for: a filmed/painted documentary, or a cut-out cartoon stage. Descriptive only (nothing
   * branches on it): what a channel's pictures are is its profile's visual.medium, which the picture prompts name.
   */
  medium: 'film' | 'cartoon';
  /** Script warnings this style does not raise (they would fight the format). Never a blocking kind. */
  relaxedFindings: readonly string[];
  /** The block added to each stage's system prompt (absent: none). */
  blocks: Partial<Record<ScriptStyleStage, string>>;
  /** Extra Judge criteria for the gates of this style: [id, label, question]. */
  judgeCriteria: Partial<Record<'SCRIPT' | 'STORY' | 'STORYBOARD', readonly (readonly [string, string, string])[]>>;
}

const NEVER_OVERRIDDEN = `What this style never changes: the evidence boundary, the information classes and how each verdict must be worded, quotations (only verified ones, only for real people), never inventing what a real person thought, said or did, and fictional characters never interacting with real people. A joke may laugh at a situation, never invent a fact.`;

const EXPLAINER_VOICE = `THE CHANNEL'S SCRIPT STYLE: ANIMATED EXPLAINER — this replaces every documentary-specific instruction above about voice, tone, format and pictures.
This is a comedic cut-out cartoon history channel (think a narrator telling the story to a friend while simple cartoon characters act it out on screen), not a documentary.
- Voice: a witty, warm, slightly irreverent narrator talking straight to the viewer ("you", "we"). Conversational, quick, confident. Dry and playful, never smug or mean about real people's suffering.
- Comedy: about one light comic beat every 20–40 seconds that comes OUT of the history — an absurd price, a bad decision, the gap between what people expected and what happened, an understatement, a callback. Never a joke that adds a fact the evidence does not have.
- Direct address and signposting are welcome ("So here's the problem.", "Remember that price? It matters."). A short rhetorical question to set up a reveal is fine; a short cliffhanger line at the end of a section is fine.
- Pictures: narration is written for a cartoon stage. Everything the narrator says should be something characters can ACT OUT in a simple set: someone buying, arguing, panicking, counting coins, pointing at a chalk board. The narrator may point at the picture ("this guy", "look at that price") when it lands a joke.
- Pace: tight. Short sentences, quick turns, nothing explained twice. Each section moves the story; no atmospheric pauses.
- RETENTION IS THE JOB (watch time decides whether YouTube shows the video at all):
  - The first 15 seconds: the most surprising true thing in the story and what is at stake, straight away. No greeting, no "in this video", no slow scene-setting, no context first.
  - Open a loop early (a question or a promise: "by the end, this man will be the most hated person in Paris") and pay it off near the end; open smaller loops along the way and close each one.
  - Every section starts with a re-hook that makes the viewer need the next minute ("And that was the good news."), and ends on a turn, not a summary.
  - Never more than about 60 seconds without a reveal, a reversal, a joke or a jump in stakes. Cut anything the viewer could skip without losing the story.
  - Escalate: each section bigger, stranger or worse than the last; the peak comes late, the payoff lands, then end fast.
- A fictional guide character (an everyman of the period, clearly labelled as invented) may be the viewer's stand-in who reacts; he never speaks to or trades with real people.
${NEVER_OVERRIDDEN}`;

const EXPLAINER_STORY = `THE CHANNEL'S SCRIPT STYLE: ANIMATED EXPLAINER — this replaces every documentary- and film-specific instruction above about format, arc and pictures.
The video is a comedic cut-out cartoon history explainer, not a cinematic documentary. Structure and pick stories for it:
- Arc: a hook that is funny or absurd in the first 15 seconds → the setup (who, where, what they wanted) → escalation in clear steps (each step bigger or stranger) → the peak → the crash or twist → the consequences → a payoff that answers the question, ideally with a callback to the hook.
- Built for retention: the central question is posed in the first 30 seconds as an open loop the ending pays off; every sequence ends on a turn that makes the next one necessary; no sequence is pure context (context is fed in while something happens); the most surprising material is spread through the video, not spent at the start.
- Think in SCENES CHARACTERS CAN ACT OUT on a simple stage (a tavern, a street, a market, a council room), not in shots: no macros of documents, no hands, no textures, no empty landscapes as the subject. A document becomes a character holding up a paper; a crowd becomes three or four characters.
- Prefer stories with clear characters, a want, a bad decision and a reversal: they carry the comedy.
- Beats move fast (about 10–20 seconds each); a scene changes when the idea changes.
${NEVER_OVERRIDDEN}`;

const EXPLAINER_PERFORMANCE = `THE CHANNEL'S SCRIPT STYLE: ANIMATED EXPLAINER — this replaces the documentary delivery above.
Delivery is lively and conversational: a storyteller with comic timing. Use EXCITED and CURIOUS freely, a beat of pause before a punchline, a dry flat read for understatement; keep SOMBER for real suffering. Never a trailer voice, never a lecture.`;

const EXPLAINER_STORYBOARD = `THE CHANNEL'S SCRIPT STYLE: ANIMATED EXPLAINER — the pictures are a CUT-OUT CARTOON STAGE, not film. This replaces every camera-, lens- and film-specific instruction above.
- Every shot is a staged cartoon scene: a set (a place), one to four characters acting on the narration (pose, gesture, reaction), small hand-sized props, short comic text pops. Describe WHO is on stage, WHERE, and WHAT THEY DO on which words.
- Never plan a shot the stage cannot draw: no macro or extreme close-up of a page, text, hands, textures or objects; no over-the-shoulder, depth-of-field or lighting effects; no empty landscape or "no people" shot held as the subject (the fictional guide stands in and reacts); no sourced painting or archival photograph as a full picture.
- A document, a map or a chart may be its own graphic (map, chart, timeline treatments) when the information needs it; otherwise a character holds or points at it.
- Keep shots short and varied, a new action at least every few seconds.
${NEVER_OVERRIDDEN}`;

const CURIOSITY_VOICE = `THE CHANNEL'S SCRIPT STYLE: CURIOSITY DOCUMENTARY — this replaces every instruction above about the narrator's voice, tone and format where the two differ.
This is curiosity-driven documentary entertainment: true stories so surprising the viewer says "say what?" — told by a narrator who is clearly delighted by them, not a solemn voice-over and not a lecture.
- Voice: conversational, intelligent, curious and clear, talking to ONE viewer ("you"), the way a well-read friend tells you the strangest true thing they learned this week. Warm and confident; occasionally cheeky — a dry aside or an understatement where the material earns it — never smug, never mocking real people's suffering, never a joke that adds a fact.
- Evidence-led: the narration says how we know once, where it is part of the story ("a letter from that winter says…"), and after that one plain word carries the doubt ("probably", "reportedly", as the claim's verdict allows). Never footnote a sentence: a source named again and again is a list of sources, not a story. Where the record runs out or splits, say so in plain spoken words: "the records show…", "historians disagree about why…", "nobody knows what happened next", "the numbers are shaky, but…". A gap in the record is part of the story, not something to paper over. Never more certain than the class and the verdict of the block allow.
- Dramatic structure in every story: a beginning (who, where, what they wanted or expected), development (how it unfolds), escalation (each step bigger, stranger or riskier), and the payoff — the "say what?" moment: the true, sourced fact or turn that makes the story worth telling, placed late and landed cleanly. Then out, fast.
- Curiosity drives the telling: pose the question the viewer is already asking, then answer it with evidence. A question is a promise; keep every one you make, and do not stack them.
- RETENTION IS THE JOB:
  - The opening lines: the most surprising true thing and what is at stake, straight away. No greeting, no "in this video", no throat-clearing, no context first.
  - Open a loop early and pay it off at the "say what?" moment; open smaller loops along the way and close each one.
  - Each section opens with a reason to keep watching and ends on a turn, not a summary.
  - Never a minute without a reveal, a reversal or a rise in stakes. Cut anything the viewer could skip without losing the story; never pad.
- Never read facts as a list: every fact is there because the story needs it, attached to a person, a decision or a consequence.
${NEVER_OVERRIDDEN}`;

const CURIOSITY_STORY = `THE CHANNEL'S SCRIPT STYLE: CURIOSITY DOCUMENTARY — this replaces every instruction above about the shape and choice of stories where the two differ.
The video is curiosity-driven documentary entertainment: an extraordinary true story with an unexpected truth at its heart. Choose and shape stories for it:
- Choose stories with a genuine "say what?" moment: a sourced fact, outcome or reversal that makes a viewer stop and repeat it to someone else. A story without one, however worthy, is not this channel's.
- Every story has four movements: a beginning (who, where, what they wanted or expected), development (how it unfolds), escalation (each step bigger, stranger or riskier than the last) and the payoff — the "say what?" moment, placed late, then a short landing on what it means.
- The evidence is part of the story: what the records show, where the sources disagree, and what nobody knows are told, not hidden; a story whose payoff the evidence cannot support is dropped.
- Built for retention: the central question is posed in the opening seconds as an open loop the payoff answers; every sequence ends on a turn that makes the next necessary; no sequence is pure context (context is fed in while something happens).
- Never pad a story to fill time: a story is as long as its material sustains.
${NEVER_OVERRIDDEN}`;

const CURIOSITY_PERFORMANCE = `THE CHANNEL'S SCRIPT STYLE: CURIOSITY DOCUMENTARY — this replaces the documentary delivery above where the two differ.
Delivery is conversational and engaged: one person telling another a story they find genuinely astonishing. CURIOUS is the home register; lean in (EXCITED, never shouting) as a story escalates; give the "say what?" moment a beat of pause before it and let it land flat and clear; read a cheeky aside dry; keep SOMBER for real suffering. Never a trailer voice, never a lecture.`;

const CURIOSITY_STORYBOARD = `THE CHANNEL'S SCRIPT STYLE: CURIOSITY DOCUMENTARY — the pictures follow the story's four movements and serve its payoff.
- Every shot shows what the narration needs the viewer to see now: the people, the place, the object or the record the words are about.
- Where the narration cites evidence ("the records show", "a letter says"), show the evidence: the document, the ledger, the map or the chart, as a picture or its own graphic.
- The "say what?" moment gets its own shot, built for it: one clear focal subject, held long enough to land.
- A reconstruction looks like one and shows only what the evidence supports; nobody is shown saying or doing what the sources do not record.
- Escalation reads in the pictures: as the stakes rise, the shots tighten and change more often; the landing after the payoff is calmer.
${NEVER_OVERRIDDEN}`;

export const SCRIPT_STYLE_PROFILES: Readonly<Record<ScriptStyleKey, ScriptStyleProfile>> = {
  DOCUMENTARY: {
    key: 'DOCUMENTARY',
    label: 'Documentary',
    summary: 'A premium historical documentary: a restrained, trustworthy narrator, cinematic reconstruction, archival material.',
    medium: 'film',
    relaxedFindings: [],
    blocks: {},
    judgeCriteria: {},
  },
  ANIMATED_EXPLAINER: {
    key: 'ANIMATED_EXPLAINER',
    label: 'Animated explainer',
    summary: 'A comedic cut-out cartoon explainer: a witty narrator talking to the viewer while characters act the story out.',
    medium: 'cartoon',
    // Direct address, a set-up question, a section cliffhanger and pointing at the picture are the format, not faults.
    relaxedFindings: ['META_NARRATION', 'MICRO_HOOK', 'RHETORICAL_QUESTIONS', 'VISUAL_IN_NARRATION'],
    blocks: { story: EXPLAINER_STORY, script: EXPLAINER_VOICE, performance: EXPLAINER_PERFORMANCE, storyboard: EXPLAINER_STORYBOARD },
    judgeCriteria: {
      STORY: [
        ['actable', 'Actable on a cartoon stage', 'Can every beat be acted out by cartoon characters in a simple set (no macros of documents, hands, textures or empty landscapes as the subject)?'],
        ['retention-shape', 'Shaped for watch time', 'Is the central question an open loop posed in the first 30 seconds and paid off at the end; does every sequence end on a turn that makes the next necessary; is the surprising material spread through the video rather than spent up front?'],
      ],
      SCRIPT: [
        ['comic-beats', 'Comic beats', 'Does the narration land a light comic beat about every 20–40 seconds that comes out of the history, without adding a fact?'],
        ['talks-to-viewer', 'Talks to the viewer', 'Does the narrator sound like a witty person talking to the viewer, not a documentary voice-over?'],
        ['retention', 'Built for retention', 'Does the first 15 seconds land the most surprising true thing and the stakes (no greeting, no context first); does an open loop set up early pay off at the end; does every section open with a re-hook and end on a turn; is there never a minute without a reveal, reversal, joke or rise in stakes?'],
      ],
      STORYBOARD: [['stageable', 'Stageable as a cartoon', 'Is every shot a cartoon scene with characters acting in a set, with no shot the stage cannot draw (macro of a page, hands, textures, an empty landscape as the subject, a full-frame painting)?']],
    },
  },
  CURIOSITY_DOCUMENTARY: {
    key: 'CURIOSITY_DOCUMENTARY',
    label: 'Curiosity documentary',
    summary: 'Curiosity-driven documentary entertainment: a conversational, evidence-led narrator telling one viewer a true story that builds to a "say what?" moment.',
    // Descriptive only: what the pictures are (illustrated, filmed…) is the channel profile's visual.medium.
    medium: 'film',
    // Talking to the viewer ("let's go back", "you'll see") and asking the question the viewer is asking are the format, not faults.
    relaxedFindings: ['META_NARRATION', 'RHETORICAL_QUESTIONS'],
    blocks: { story: CURIOSITY_STORY, script: CURIOSITY_VOICE, performance: CURIOSITY_PERFORMANCE, storyboard: CURIOSITY_STORYBOARD },
    judgeCriteria: {
      STORY: [
        ['say-what-moment', 'A "say what?" moment', 'Does every story build to a payoff — a sourced fact, outcome or reversal surprising enough that a viewer would repeat it — that the evidence actually supports?'],
        ['four-movements', 'Beginning, development, escalation, payoff', 'Does every story have a clear beginning, a development, an escalation in which each step is bigger or riskier, and a payoff placed late, without padding?'],
        ['retention-shape', 'Shaped for watch time', 'Is the central question an open loop posed in the opening seconds and paid off by the "say what?" moment; does every sequence end on a turn that makes the next necessary; is no sequence pure context?'],
      ],
      SCRIPT: [
        ['talks-to-one-viewer', 'Talks to one viewer', 'Does the narrator sound like a curious, well-read person telling one viewer a story they find astonishing — conversational, clear, occasionally cheeky, never a lecture or a solemn voice-over, and never a list of facts?'],
        // KI-999: once, then a plain word: asked only whether the evidence is heard, a name in every sentence passes.
        ['evidence-language', 'Says how we know, once', 'Does the narration say how we know once, where it is part of the story, and then let one plain word carry the doubt ("probably", "reportedly", "historians disagree"), never more certain than the evidence and never footnoting sentence after sentence with the name of a source?'],
        ['payoff-lands', 'The payoff lands', 'Does each story build through escalation to its "say what?" moment, land it cleanly, and get out fast?'],
        ['retention', 'Built for retention', 'Do the opening lines land the most surprising true thing and the stakes (no greeting, no context first); does an open loop set up early pay off at the end; does every section open with a reason to keep watching and end on a turn; is there never a minute without a reveal, reversal or rise in stakes?'],
      ],
      STORYBOARD: [
        // KI-977: a stage that draws no writing shows a record by the thing, or by who holds it: that is showing it too.
        ['shows-the-evidence', 'Shows the evidence', 'Where the narration cites a record, does the picture show it: the thing itself (the letter, the ledger, the map), a person holding it or reading it out, or its own graphic?'],
        ['payoff-shot', 'A shot for the payoff', 'Does each "say what?" moment get its own clear shot with one focal subject, held long enough to land?'],
      ],
    },
  },
};

export const ScriptStyleKeySchema = z.enum(SCRIPT_STYLES);

/**
 * A script style profile by key, leniently (unknown or absent: DOCUMENTARY).
 * Only for a key already validated, or none; a stored or received key goes
 * through parseScriptStyle, where an unknown key is an error.
 */
export function scriptStyleProfile(key: string | null | undefined): ScriptStyleProfile {
  return (key && (SCRIPT_STYLE_PROFILES as Record<string, ScriptStyleProfile>)[key]) || SCRIPT_STYLE_PROFILES.DOCUMENTARY;
}

/**
 * A script style profile by key, strictly: absent is DOCUMENTARY (a project in
 * no channel is written as the pipeline always was), an unknown key is an
 * error. A misconfigured channel must fail where it is read, not be written
 * silently as a documentary.
 */
export function parseScriptStyle(key: string | null | undefined): ScriptStyleProfile {
  if (key === null || key === undefined) return SCRIPT_STYLE_PROFILES.DOCUMENTARY;
  const parsed = ScriptStyleKeySchema.safeParse(key);
  if (!parsed.success) throw new Error(`Unknown script style "${key}" (known: ${SCRIPT_STYLES.join(', ')})`);
  return SCRIPT_STYLE_PROFILES[parsed.data];
}

/** A stage's system prompt with the style's block appended (unchanged for DOCUMENTARY or a stage the style does not speak to). */
export function withScriptStyle(system: string, style: ScriptStyleProfile | ScriptStyleKey | null | undefined, stage: ScriptStyleStage): string {
  const profile = typeof style === 'string' || style === null || style === undefined ? parseScriptStyle(style) : style;
  const block = profile.blocks[stage];
  return block ? `${system}\n\n${block}` : system;
}
