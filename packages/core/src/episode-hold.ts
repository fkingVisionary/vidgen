import { holdKindOf, holdSentenceOf, type EpisodeHoldChoice, type EpisodeHoldKind, type EpisodeResumeAction } from './contracts/episode.ts';
import type { JobType } from './enums.ts';

/**
 * An episode's hold in the owner's words (V3, and V5 after it): the one place that turns a hold the Director set (its
 * kind, its code, its message, its choices) into the sentence the owner reads, the raw reason kept for a "Details"
 * fold, and each choice labelled with what it does and to which story. The owner's sentence never carries a candidate
 * key, a status name, a provider's error, the Director, a mock stage or "Gate 1": the stories are named by their
 * titles, and a hold this file does not know is said by its kind alone (the raw reason is still in the details).
 *
 * The Needs-you card (modules/judge attention.ts), the episode cards on Making and Home and the episode's page
 * (apps/api episode-views.ts) all read it from here.
 */

/** One more pitch call (design §11): the writer's call (about $0.22) and its probe searches (about $0.13). */
export const PITCH_ESTIMATE_USD = 0.35;
/** The owner's "Suggest more" for `n` stories (PITCH-1's estimate): one writer call (up to about $0.22) and two searches a story. */
export const topUpEstimateUsd = (n: number) => Math.round((0.22 + 0.016 * n) * 100) / 100;
/** One more look for a story the owner named: one writer call for it and its few searches. */
export const LOOK_AGAIN_ESTIMATE_USD = 0.25;

/** What a paid choice may spend, by what it starts (the callers pass the Autopilot's research estimate). */
export interface HoldChoiceEstimates {
  /** A story's research: a retry, a replacement, or a commission the choice lets go on. */
  researchUsd: number;
  /** A pitch: finding stories again, or more of them. */
  pitchUsd: number;
  /** One more look for a story the owner named. */
  lookUsd: number;
}

/** A hold as it was set: its escalation's kind, code, message and choices (the hold reason alone when it has none). */
export interface OwnerHoldInput {
  kind: EpisodeHoldKind | null;
  /** The escalation's code (null: none, as a weak pitch's hold set by the pitch itself). */
  code: string | null;
  /** The escalation's message, else the hold reason (with or without its kind). */
  message: string;
  choices: readonly EpisodeHoldChoice[];
  /** The episode's stories, by candidate key: their titles. */
  titles: Readonly<Record<string, string>>;
  /** The stories the owner named, by number: their lines. */
  named?: Readonly<Record<number, string>>;
}

/** One choice, labelled for the owner; resume takes its action, candidateKey and named. */
export interface OwnerHoldChoice {
  action: EpisodeResumeAction;
  candidateKey?: string;
  named?: number;
  /** What it does, and to which story. */
  label: string;
  /** About what it may spend (null: it starts nothing paid by itself). */
  aboutUsd: number | null;
}

/** A hold in the owner's words. */
export interface OwnerHold {
  /** What happened and what the owner can do, naming each story by its title. */
  sentence: string;
  /** The raw reason, as it was written (for the "Details" fold; null: nothing more than the sentence). */
  details: string | null;
  choices: OwnerHoldChoice[];
}

/** Every sentence and label this file writes. */
export const OWNER_HOLD_WORDS = {
  byKind: {
    budget: 'This episode has reached its budget, so nothing more starts on it.',
    runtime: 'This episode is longer or shorter than the channel allows.',
    order: 'The order of the stories needs you.',
    research: "A story's research needs you.",
    qa: 'A check on the finished episode needs you.',
    final: 'The finished episode needs your look.',
    config: 'Something needs fixing before this episode can go on.',
    'job-failed': 'A step of this episode stopped with an error, even after trying again.',
    pitch: 'The stories for this episode need you.',
    'first-script': 'The first story’s script is ready for you to read before anything is recorded.',
    'first-watch': 'The first story is finished: watch it before the other stories are made.',
    frame: 'The presenter’s lines need you before this episode can go on.',
  } satisfies Record<EpisodeHoldKind, string>,
  unknownKind: 'This episode is on hold and needs you.',
  /** "It is about "…"." after a sentence by kind alone, when the hold names a story. */
  about: 'It is about {story}.',
  budget: 'There is not enough left in this episode’s budget to start {what}.',
  researchFailed: 'The research of {story} stopped with an error, even after trying again.',
  undecided: 'The studio could not decide on its own whether to keep {story}. Look at its research and approve it to keep it, or replace it.',
  pitchFailed: 'Finding stories for this episode stopped with an error, even after trying again.',
  repitchFailed: 'Finding more stories for this episode stopped with an error, even after trying again.',
  pitchEmpty: 'Finding stories ended without any stories for this episode.',
  exhausted: 'This episode has {live} of the {target} stories it needs, and it has tried all the replacements it may on its own.',
  exhaustedShort: 'This episode has fewer stories than it needs, and it has tried all the replacements it may on its own.',
  channelOff: '{channel} is {state}, so {what} cannot start. Make the channel active again, then go on.',
  cannotStart: '{What} cannot start yet.',
  budgetUnreadable: 'This episode’s budget could not be read, so nothing more is spent on it until it is fixed.',
  rewound: '{story} was moved back by hand on its own page, but the episode already has it finished. The episode goes on with the finished version.',
  stuck: 'The next step of this episode keeps stopping with the same error, so it is not tried again on its own.',
  /**
   * A step that failed, named (KI-369): "Assembling the video stopped with an error, even after trying again." The
   * error itself is never in what the owner reads (an ffmpeg log, a list of validation issues): it stays in the hold's
   * stored message, the job and the logs.
   */
  stepFailed: '{Step} stopped with an error, even after trying again.',
  /** A step that failed at its first try, not tried again (a non-retryable error, KI-512): no retry is claimed. */
  stepFailedOnce: '{Step} stopped with an error.',
  /**
   * A story whose render failed (KI-510): what its "Render it again" does, after the step's sentence. The render starts
   * over (no part of the failed one is kept), waits for the episode's render turn, and the episode carries on after it.
   */
  renderAgain: 'Render it again here: it starts over, and the episode carries on once it is done.',
  stepStopped: '{Step} was stopped before it finished.',
  stepStuck: '{Step} keeps stopping with the same error, so it is not tried again on its own.',
  stepMissing: '{Step} finished, but some of them are still not rendered.',
  /** The details of a failed step's hold: where the error went (never the error itself). */
  errorKept: 'What the error said is kept with the episode’s record, for whoever looks into it.',
  /** Each step by what failed: the episode's own (by the hold's words), a story's or the frame's (by its job). */
  steps: {
    assemble: 'assembling the video',
    fix: 'making the change you asked for',
    qa: 'the final check of the video',
    package: 'packaging the video (its titles and thumbnails)',
    frameScript: 'writing the presenter’s lines',
    frameNarration: 'recording the presenter’s lines',
    frameRender: 'rendering the presenter’s parts',
    judge: 'the Judge’s check of {story}',
    byJob: {
      RESEARCH: 'the research of {story}',
      STORY_MINING: 'finding the story in the research of {story}',
      STORY_ARCHITECTURE: 'shaping {story}',
      STORY_ANGLES: 'finding other angles for {story}',
      SCRIPT: 'writing the script of {story}',
      VOICE: 'recording the narration of {story}',
      VISUAL_PLAN: 'planning the pictures of {story}',
      STORYBOARD_PREVIEW: 'drawing the storyboard of {story}',
      ANIMATION_RENDER: 'rendering {story}',
      VISUAL_GENERATION: 'making the pictures of {story}',
      INFOGRAPHIC: 'making the charts of {story}',
      EDIT: 'editing {story}',
      RENDER: 'rendering {story}',
      QA: 'the check of {story}',
      PUBLISH: 'publishing',
      EPISODE_PITCH: 'finding stories',
      EPISODE_FRAME_RENDER: 'rendering the presenter’s parts',
      EPISODE_ASSEMBLE: 'assembling the video',
      EPISODE_QA: 'the final check of the video',
    } as Readonly<Record<string, string>>,
    /** The frame's own jobs (the presenter's lines and parts). */
    frameJob: { SCRIPT: 'writing the presenter’s lines', VOICE: 'recording the presenter’s lines', ANIMATION_RENDER: 'rendering the presenter’s parts', EPISODE_FRAME_RENDER: 'rendering the presenter’s parts' } as Readonly<Record<string, string>>,
    /** A step the Director kept ending the same way in, by the episode's status. */
    byStatus: {
      PITCHING: 'finding stories',
      PITCHED: 'finding stories',
      COMMISSIONING: 'commissioning the stories',
      SCRIPTING: 'writing the stories',
      ORDERING: 'putting the stories in order',
      NARRATING: 'narrating the stories',
      PRODUCING: 'making the pictures and the presenter’s parts',
      ASSEMBLING: 'assembling the video',
      QA: 'the final check of the video',
    } as Readonly<Record<string, string>>,
    some: 'a step of this episode',
    aStory: 'a story',
  },
  /**
   * A story's render the Judge would not pass (render-escalated, KI-360): what is still wrong, in the Judge's plain
   * words. A finished render is never rendered again on its own (SW-049): what was left after the render fixed what it
   * could while it was made is the owner's.
   */
  renderHeld: '{Story} has faults its render could not fix while it was made: {what}. Watch it, then keep the render as it is or re-plan the shot on its storyboard page.',
  renderHeldShort: '{Story} has faults its render could not fix while it was made. Watch it, then keep the render as it is or re-plan the shot on its storyboard page.',
  /** L0-EP: a story's render the Judge only advised on (the channel at L0): its owner keeps it, or re-plans it. */
  renderAdvised: '{Story} is rendered, and {judge}. Watch it, then keep it as the story in the episode, or re-plan it on its storyboard page and render it again.',
  judgeLikedIt: 'the Judge would pass it',
  judgeFoundProblems: 'the Judge found problems with it (its notes are on the story’s Animation page)',
  /** A story over its share of the episode's budget (story-over-share, PILOT-DRY): the step it cannot start. */
  overShare: '{Story} needs more than its share of the episode’s budget to start {what}. Give it more from the episode’s budget, or replace it.',
  overShareNoRoom: '{Story} needs more than its share of the episode’s budget to start {what}, and the episode’s budget has no room left to give it more.',
  /**
   * A step that waited with nothing running (stalled, PILOT-DRY): nothing failed, so not job-failed's "stopped with an
   * error"; the owner's "Go on" makes every open project of the episode look again.
   */
  stalled: 'Nothing has moved on this episode for {time}, and nothing is running. Go on, and it looks again and starts what comes next.',
  stalledShort: 'Nothing has moved on this episode for a while, and nothing is running. Go on, and it looks again and starts what comes next.',
  /** Names the pronunciation pass left for the owner (names, PILOT-DRY): the narration waits for them. */
  namesOne: 'The narrator needs you to decide how to say {term} in {story}. Decide it on its voice page; the narration starts once it is decided.',
  namesMany: 'The narrator needs you to decide how to say {count} names: {terms}. Decide them on the voice pages; the narration starts once none is left.',
  namedOne: 'We could not confirm {line}. Choose what to do with it, then pick the stories.',
  namedMany: 'We could not confirm {count} of the stories you asked for: {lines}. Choose what to do with each, then pick the stories.',
  weak: 'A note on these stories: they are less varied than usual. You can still pick them, or turn them down and pitch again.',
  themeRepeat: 'A note on these stories: the theme is close to another episode’s, open or turned down lately.',
  topicRepeat: 'A note on these stories: the topic you asked for ({topic}) is close to another episode’s, open or turned down lately.',
  pitchNote: 'A note on these stories before you pick them.',
  /** "Make one story first" (PILOT-SAFE-1, SW-040): the two stops, by the story's title. */
  firstScript: 'Read the script of {story}, the first story, before anything is recorded. Nothing has been spent on the other stories yet.',
  firstWatch: 'Watch {story}, the first story, finished. The other stories start when you say so.',
  firstRefused: 'The change you asked for to the first story could not be made from here. Make it on the story’s own page; the first story comes back to you once the Judge passes it.',
  /**
   * L0-FRAME (KI-640): at L0 nobody but the owner moves the presenter’s lines on. Each sentence says the step and where
   * it is done; the hold offers no choice, and goes by itself once the step is done there.
   */
  frameScript: 'The presenter’s lines are written and wait for your approval. Read them on the presenter’s script page and approve them: the episode goes on by itself once you have.',
  frameScriptFix: 'The presenter’s lines are written, and their checks found something to fix. Fix it on the presenter’s script page, then approve them: the episode goes on by itself once you have.',
  frameVoice: 'The presenter’s lines are approved and wait to be voiced. Have them voiced on the presenter’s voice page, then approve the narration: the episode goes on by itself once you have.',
  frameVoicePart: 'Only part of the presenter’s lines is voiced. Have all of them voiced on the presenter’s voice page, then approve the narration: the episode goes on by itself once you have.',
  frameVoiceReview: 'The presenter’s lines are voiced, and the narration waits for your approval. Listen to it on the presenter’s voice page and approve it: the episode goes on by itself once you have.',
  what: { pitch: 'finding stories', repitch: 'finding more stories', look: 'the second look for {line}', story: '{story}', unknown: 'the next step' },
  states: { paused: 'paused', archived: 'archived' },
  choice: {
    raiseCap: 'Go on: I have raised its budget',
    proceed: 'Make it with the {n} stories it has',
    proceedAny: 'Make it with the stories it has',
    retryResearch: 'Retry the research of {story}',
    replace: 'Replace {story} with another story',
    decideOnPage: 'I will decide {story} on its own page',
    pitchAgain: 'Try finding stories again',
    repitchAgain: 'Try finding more stories again',
    moreStories: 'Find more stories',
    morePitched: 'Try the stories already suggested, then find more',
    channelActive: 'Go on: the channel is active again',
    fixed: 'Go on: it is fixed',
    keepRendered: 'Keep the finished {story}',
    tryAgain: 'Try that step again',
    lookAgain: 'Look again for {line}',
    drop: 'Drop {line}',
    swap: 'Use {story} instead of {line}',
    goOn: 'Go on',
    acceptRender: 'Keep {story} as it is',
    replanned: 'Go on: I re-planned the shot on its storyboard page',
    namesDecided: 'Go on: the names are decided',
    grant: 'Give {story} more from the episode’s budget',
    lookAgainNow: 'Go on: look again',
    renderAgain: 'Render {story} again',
    looksGood: 'Looks good',
    changeThis: 'Change this',
    makeTheRest: 'Make the rest',
    fixThis: 'Fix this',
    changedThere: 'Go on: I made the change on the story’s page',
  },
  named: {
    missing: 'We could not confirm {line}: {why}.',
    missingWhy: 'the pitch did not include it',
    looking: 'Looking again for {line}…',
    lookFailed: 'We looked again for {line}, but the look stopped with an error.',
    lookEmpty: 'We looked again for {line} and found nothing we could use.',
  },
} as const;

/**
 * L0-FRAME (KI-640): the step of the presenter's lines (the episode's frame) an L0 frame hold (kind `frame`) waits for,
 * by its code: its script read and approved, its lines voiced, its narration approved.
 */
export const FRAME_HOLD_STEPS = { 'frame-script': 'SCRIPT', 'frame-voice': 'VOICE', 'frame-voice-review': 'VOICE_REVIEW' } as const;
export type FrameHoldCode = keyof typeof FRAME_HOLD_STEPS;
export type FrameHoldStep = (typeof FRAME_HOLD_STEPS)[FrameHoldCode];

/** The frame's step a hold's code asks the owner for (null: not a frame hold). */
export function frameHoldStepOf(code: string | null | undefined): FrameHoldStep | null {
  return code && Object.hasOwn(FRAME_HOLD_STEPS, code) ? FRAME_HOLD_STEPS[code as FrameHoldCode] : null;
}

/**
 * Where the owner does a frame hold's step, as a story's own steps are linked: the frame's script page; its voice page
 * on Generate, the whole script chosen (VOICE: an audition is not the narration); its voice page at the narration's
 * approval (`narration-gate`, VOICE_REVIEW). The hold's own page (the episode's) only links there.
 */
export function frameHoldHref(step: FrameHoldStep, frameProjectId: string): string {
  const base = `/projects/${frameProjectId}`;
  return step === 'SCRIPT' ? `${base}/script` : step === 'VOICE' ? `${base}/voice?tab=generate&scope=full` : `${base}/voice#narration-gate`;
}

const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
const upper = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
/** "The people rule …" inside a sentence: "the people rule …" (a word in capitals, a shot key, is left as it is). */
const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);
/** A title or a line in quotes, shortened like the Director's own labels (60 characters). */
export const quoted = (s: string) => `“${s.length > 60 ? `${s.slice(0, 59)}…` : s}”`;

const KEY = /\bK([1-9]\d?)\b/;

/** The story a text names by candidate key (its title from the episode's stories; null: none it can name). */
function storyIn(text: string, titles: OwnerHoldInput['titles']): string | null {
  const m = KEY.exec(text);
  if (m) {
    const title = titles[`K${m[1]}`];
    if (title) return quoted(title);
    // The key with its title in quotes right after it, as the Director writes it.
    const q = new RegExp(`K${m[1]} "([^"]+)"`).exec(text);
    if (q) return quoted(q[1]!);
  }
  return null;
}

/** "The Director cannot start <what>": what, in the owner's words. */
function whatOf(what: string, titles: OwnerHoldInput['titles']): string {
  const w = OWNER_HOLD_WORDS.what;
  if (/^the episode's repitch$/.test(what)) return w.repitch;
  if (/^the episode's pitch$/.test(what)) return w.pitch;
  const look = /^the second look for "(.+)"$/.exec(what);
  if (look) return fill(w.look, { line: quoted(look[1]!) });
  const story = storyIn(what, titles);
  return story ?? w.unknown;
}

/** A label that names a story: the choice's own, else the one the hold names, else a plain "it". */
function nameOf(c: Pick<EpisodeHoldChoice, 'candidateKey' | 'label'>, titles: OwnerHoldInput['titles'], fallback: string | null): string {
  return (c.candidateKey && titles[c.candidateKey] ? quoted(titles[c.candidateKey]!) : null) ?? storyIn(c.label, titles) ?? fallback ?? 'it';
}

const proceedLabel = (label: string) => {
  const n = /Go on with the (\d+) stor/.exec(label)?.[1];
  return n ? fill(OWNER_HOLD_WORDS.choice.proceed, { n }) : OWNER_HOLD_WORDS.choice.proceedAny;
};

/** The pitch's own hold (no choice: the stories are picked or turned down), by its words. */
function pitchNote(message: string): string {
  const s = holdSentenceOf(message);
  if (/not enough distinct candidates/.test(s)) return OWNER_HOLD_WORDS.weak;
  const topic = /the topic you asked for \("(.+?)"\)/.exec(s);
  if (topic) return fill(OWNER_HOLD_WORDS.topicRepeat, { topic: quoted(topic[1]!) });
  if (/theme repeats/.test(s)) return OWNER_HOLD_WORDS.themeRepeat;
  return OWNER_HOLD_WORDS.pitchNote;
}

/**
 * A hold in the owner's words: the sentence by its code (a known one) or its kind, each choice labelled with what it
 * does and to which story, and what a paid one may spend (with `estimates`).
 */
export function ownerHold(input: OwnerHoldInput, estimates?: HoldChoiceEstimates): OwnerHold {
  const W = OWNER_HOLD_WORDS;
  const C = W.choice;
  const raw = holdSentenceOf(input.message);
  const kind = input.kind ?? holdKindOf(input.message);
  const story = storyIn(raw, input.titles);
  const named = input.named ?? {};
  const lineOf = (n: number | undefined) => (n !== undefined && named[n] ? quoted(named[n]!) : 'the story you named');
  const research = estimates?.researchUsd ?? null;
  const pitch = estimates?.pitchUsd ?? null;
  const look = estimates?.lookUsd ?? null;
  const choice = (c: EpisodeHoldChoice, label: string, aboutUsd: number | null): OwnerHoldChoice => ({
    action: c.action,
    ...(c.candidateKey ? { candidateKey: c.candidateKey } : {}),
    ...(c.named !== undefined ? { named: c.named } : {}),
    label,
    aboutUsd,
  });
  // A choice no code below labels: by what it does.
  const generic = (c: EpisodeHoldChoice): OwnerHoldChoice => {
    switch (c.action) {
      case 'REPLACE':
        return choice(c, fill(C.replace, { story: nameOf(c, input.titles, story) }), research);
      case 'PROCEED':
        return choice(c, proceedLabel(c.label), null);
      case 'REPITCH':
        return choice(c, C.moreStories, pitch);
      case 'KEEP_LOOKING':
        return choice(c, fill(C.lookAgain, { line: lineOf(c.named) }), look);
      case 'DROP':
        return choice(c, fill(C.drop, { line: lineOf(c.named) }), null);
      case 'SWAP':
        return choice(c, fill(C.swap, { story: nameOf(c, input.titles, null), line: lineOf(c.named) }), null);
      default:
        return choice(c, C.goOn, null);
    }
  };
  let sentence: string | null = null;
  let choices: OwnerHoldChoice[] | null = null;

  switch (input.code) {
    case 'engine-plan':
      sentence = 'Review the imported story titles and budget before starting discovery. Starting can use paid providers.';
      choices = input.choices.map(c => c.action === 'CONTINUE' ? choice(c, 'Start discovery', pitch) : generic(c));
      break;
    case 'budget': {
      const what = /does not cover (.+?): /.exec(raw)?.[1];
      sentence = fill(W.budget, { what: what ? whatOf(what, input.titles) : 'the next story' });
      const starts = what && storyIn(what, input.titles) ? research : null;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.raiseCap, starts) : generic(c)));
      break;
    }
    case 'job-failed': {
      if (kind === 'pitch') {
        const repitch = /^The episode's repitch/.test(raw);
        sentence = repitch ? W.repitchFailed : W.pitchFailed;
        choices = input.choices.map((c) =>
          c.action === 'CONTINUE' ? choice(c, C.pitchAgain, pitch) : c.action === 'REPITCH' ? choice(c, repitch ? C.repitchAgain : C.pitchAgain, pitch) : generic(c),
        );
      } else if (story && /^The research of /.test(raw)) {
        sentence = fill(W.researchFailed, { story });
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, fill(C.retryResearch, { story }), research) : generic(c)));
      } else {
        // The episode's own step (KI-369): assembling, the fix, the final check, packaging, the presenter's lines and parts.
        const step = episodeStepOf(raw);
        if (step) sentence = fill(/ finished, and .+ still not rendered/.test(raw) ? W.stepMissing : / was (?:cancelled|stopped)\b/.test(raw) ? W.stepStopped : W.stepFailed, { Step: upper(step) });
      }
      break;
    }
    case 'judge-escalated': {
      const s = story ?? 'a story';
      sentence = fill(W.undecided, { story: s });
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, fill(C.decideOnPage, { story: s }), null) : generic(c)));
      break;
    }
    case 'rounds-exhausted': {
      const m = /has (\d+) of the (\d+) stories/.exec(raw);
      sentence = m ? fill(W.exhausted, { live: m[1]!, target: m[2]! }) : W.exhaustedShort;
      // "More replacements": the stories already suggested are researched first (a story's research), then more are found.
      choices = input.choices.map((c) => (c.action === 'REPITCH' ? (/pitched stor/.test(c.label) ? choice(c, C.morePitched, research) : choice(c, C.moreStories, pitch)) : generic(c)));
      break;
    }
    case 'cannot-start': {
      const m = /cannot start (.+?): (.+)$/s.exec(raw);
      const what = m ? whatOf(m[1]!, input.titles) : W.what.unknown;
      const off = m ? /^(.+?) is (paused|archived)\b/.exec(m[2]!) : null;
      sentence = off ? fill(W.channelOff, { channel: off[1]!, state: W.states[off[2] as 'paused' | 'archived'], what }) : fill(W.cannotStart, { What: upper(what) });
      const starts = what === W.what.pitch || what === W.what.repitch ? pitch : what.startsWith('the second look') ? look : what === W.what.unknown ? null : research;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.channelActive, starts) : generic(c)));
      break;
    }
    case 'render-escalated': {
      // The Judge's own words for the rule and the shot: "…these are left: <what>. Watch …" (a pre-check, SW-049), "…so
      // they are yours to decide: <what>. Watch …" (render-faults), or a render's before it: "…to you: <what>. The render
      // re-staged …".
      const s = story ?? 'A story';
      const what = (/(?:these are left|so they are yours to decide): (.+?)\. Watch (?:the|those) /s.exec(raw) ?? /to you: (.+?)\.(?: The render re-staged| A new render would also fix|$)/s.exec(raw))?.[1]?.trim();
      // L0-EP: "… The Judge only advised on it (VERDICT): …": a render nobody but its owner decides.
      const advised = /The Judge only advised on it \(([A-Z_]+)\)/.exec(raw)?.[1];
      sentence = advised
        ? fill(W.renderAdvised, { Story: upper(s), judge: advised === 'PASS' ? W.judgeLikedIt : W.judgeFoundProblems })
        : what
          ? fill(W.renderHeld, { Story: upper(s), what: lowerFirst(what) })
          : fill(W.renderHeldShort, { Story: upper(s) });
      choices = input.choices.map((c) => (c.action === 'ACCEPT' ? choice(c, fill(C.acceptRender, { story: s }), null) : c.action === 'CONTINUE' ? choice(c, C.replanned, null) : generic(c)));
      break;
    }
    case 'story-over-share': {
      // "Story K2 "…" would go over its share of the episode's budget: the script (about $2.00) would take it to …"
      const s = story ?? 'A story';
      const what = /would go over its share of the episode's budget: (.+?)(?: \(about \$[\d.]+\))? would take it to/.exec(raw)?.[1];
      const grant = input.choices.find((c) => c.action === 'GRANT');
      sentence = fill(grant ? W.overShare : W.overShareNoRoom, { Story: upper(s), what: what ?? W.what.unknown });
      choices = input.choices.map((c) => {
        if (c.action === 'GRANT') {
          const usd = Number(/\$(\d+(?:\.\d+)?)/.exec(c.label)?.[1]);
          return choice(c, fill(C.grant, { story: s }), Number.isFinite(usd) ? usd : null);
        }
        return c.action === 'CONTINUE' ? choice(c, C.tryAgain, null) : generic(c);
      });
      break;
    }
    case 'stalled': {
      // "The episode has waited 4 min in PRODUCING (6 looks) with nothing running and nothing changed: …"
      const n = Number(/has waited (\d+) min/.exec(raw)?.[1]);
      sentence = Number.isFinite(n) && n > 0 ? fill(W.stalled, { time: n === 1 ? 'a minute' : `${n} minutes` }) : W.stalledShort;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.lookAgainNow, null) : generic(c)));
      break;
    }
    case 'names': {
      // "N names wait …. K1 "…": Alkmaar (the pass is 60% sure, …), Haarlem (…); decide on /projects/…/voice. …"
      const terms = [...raw.matchAll(/: (.+?); decide on \S+/g)].flatMap((m) => [...m[1]!.matchAll(/(?:^|\), )([^()]+?) \(/g)].map((t) => quoted(t[1]!.trim())));
      const where = story ?? (/the episode's frame/.test(raw) ? 'the presenter’s lines' : 'a story');
      if (terms.length === 1) sentence = fill(W.namesOne, { term: terms[0]!, story: where });
      else if (terms.length > 1) sentence = fill(W.namesMany, { count: terms.length, terms: `${terms.slice(0, -1).join(', ')} and ${terms.at(-1)}` });
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.namesDecided, null) : generic(c)));
      break;
    }
    case 'first-script':
    case 'first-watch': {
      // "Make one story first" (PILOT-SAFE-1): "Story K1 "…"'s script passed …" / "Story K1 "…" is finished …".
      const s = story ?? (/^Story K\d+ "([^"]+)"/.exec(raw)?.[1] ? quoted(/^Story K\d+ "([^"]+)"/.exec(raw)![1]!) : 'the first story');
      const script = input.code === 'first-script';
      sentence = fill(script ? W.firstScript : W.firstWatch, { story: s });
      choices = input.choices.map((c) =>
        c.action === 'CONTINUE' ? choice(c, script ? C.looksGood : C.makeTheRest, null) : c.action === 'CHANGE' ? choice(c, script ? C.changeThis : C.fixThis, null) : generic(c),
      );
      break;
    }
    case 'first-refused': {
      sentence = W.firstRefused;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.changedThere, null) : generic(c)));
      break;
    }
    // L0-FRAME (KI-640): the presenter's lines wait for the owner's step on the frame's own page (no choice here).
    case 'frame-script':
      sentence = /once what its checks found is fixed/.test(raw) ? W.frameScriptFix : W.frameScript;
      break;
    case 'frame-voice':
      sentence = /only part of them is voiced/.test(raw) ? W.frameVoicePart : W.frameVoice;
      break;
    case 'frame-voice-review':
      sentence = W.frameVoiceReview;
      break;
    case 'config': {
      sentence = W.budgetUnreadable;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.fixed, null) : generic(c)));
      break;
    }
    case 'hold': {
      if (kind === 'order') {
        const s = story ?? (/^Story "([^"]+)"/.exec(raw)?.[1] ? quoted(/^Story "([^"]+)"/.exec(raw)![1]!) : 'A story');
        sentence = fill(W.rewound, { story: upper(s) });
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, fill(C.keepRendered, { story: s }), null) : generic(c)));
      }
      break;
    }
    case 'stuck': {
      if (kind === 'pitch') {
        sentence = W.pitchEmpty;
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.pitchAgain, pitch) : generic(c)));
      } else {
        const status = /^The Director's ([A-Z_]+) step/.exec(raw)?.[1];
        const step = status ? W.steps.byStatus[status] : undefined;
        sentence = step ? fill(W.stepStuck, { Step: upper(step) }) : W.stuck;
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.tryAgain, null) : generic(c)));
      }
      break;
    }
    case 'member-escalated': {
      // A story's (or the frame's) Autopilot escalated a step that failed: the step, named (with "even after trying
      // again" only when it was tried again, KI-512).
      if (kind === 'job-failed') {
        const failed = failedStepOf(raw, story);
        if (failed) sentence = fill(triedAgain(raw) ? W.stepFailed : W.stepFailedOnce, { Step: upper(failed) });
        // KI-510: a story's failed render is rendered again from here, at about what the failed one was estimated at.
        // A hold written before it offered this (its CONTINUE "Go on: … is fixed") keeps its own words.
        if (/\(render-failed\)/.test(raw) && story && input.choices.some((c) => c.action === 'CONTINUE' && /^Render\b/.test(c.label))) {
          if (sentence) sentence = `${sentence} ${W.renderAgain}`;
          choices = input.choices.map((c) => {
            if (c.action !== 'CONTINUE' || !/^Render\b/.test(c.label)) return generic(c);
            const usd = Number(/\(about \$(\d+(?:\.\d+)?)\)/.exec(c.label)?.[1]);
            return choice(c, fill(C.renderAgain, { story }), Number.isFinite(usd) && usd > 0 ? usd : null);
          });
        }
      }
      break;
    }
    case 'named-missing': {
      const numbers = [...new Set(input.choices.map((c) => c.named).filter((n): n is number => n !== undefined))];
      const lines = numbers.map((n) => lineOf(n));
      sentence = lines.length <= 1 ? fill(W.namedOne, { line: lines[0] ?? 'a story you named' }) : fill(W.namedMany, { count: lines.length, lines: `${lines.slice(0, -1).join(', ')} and ${lines.at(-1)}` });
      choices = input.choices.map(generic);
      break;
    }
    default:
      break;
  }
  if (sentence === null && kind === 'pitch' && input.choices.length === 0) sentence = pitchNote(raw);
  if (sentence === null) {
    const byKind = kind ? W.byKind[kind] : W.unknownKind;
    sentence = story ? `${byKind} ${fill(W.about, { story })}` : byKind;
  }
  // A failed step's error (an ffmpeg log, a provider's message, a list of validation issues) is never shown (KI-369).
  const failedStep = kind === 'job-failed' && (input.code === 'job-failed' || input.code === 'stuck' || input.code === 'member-escalated');
  const failedPitch = kind === 'pitch' && input.code === 'job-failed';
  const details = failedStep || failedPitch ? W.errorKept : raw && raw !== sentence ? raw : null;
  return { sentence, details, choices: choices ?? input.choices.map(generic) };
}

/**
 * Whether a failed step was tried again before it was escalated (KI-512): the Autopilot says "at its first try" of a job
 * that was not (a non-retryable error), "after N tries" of one that was. A message that says neither (written before
 * the count was said, or by the Director) keeps "even after trying again", as it always did.
 */
export const triedAgain = (message: string): boolean => !/ failed(?: in [A-Za-z_ ]+?)? at its first try\b/.test(message);

/** "Rendering “…” stopped with an error, even after trying again.": a story's or the frame's failed step, said for the owner (KI-369). */
export function failedStepSentence(message: string, story: string | null, frame?: boolean): string {
  const step = failedStepOf(message, story, frame) ?? OWNER_HOLD_WORDS.steps.some;
  return fill(triedAgain(message) ? OWNER_HOLD_WORDS.stepFailed : OWNER_HOLD_WORDS.stepFailedOnce, { Step: upper(step) });
}

/**
 * KI-658: a story's own step that failed, named by its job as an escalation names it (KI-369), the error never said:
 * "Recording the narration of “<title>” stopped with an error." `story`: its title as the owner reads it.
 */
export function storyStepFailedSentence(job: JobType, story: string): string {
  const S = OWNER_HOLD_WORDS.steps;
  const words = S.byJob[job];
  return fill(OWNER_HOLD_WORDS.stepFailedOnce, { Step: upper(words ? fill(words, { story }) : S.some) });
}

/** The episode's own step a job-failed hold is about, from the Director's words (null: not one it names). */
function episodeStepOf(raw: string): string | null {
  const S = OWNER_HOLD_WORDS.steps;
  if (/^Cut v\d+ of the episode could not be assembled/.test(raw)) return S.assemble;
  if (/^Cut v\d+'s fix could not be made/.test(raw)) return S.fix;
  if (/^The QA of cut v\d+/.test(raw)) return S.qa;
  if (/^Cut v\d+ could not be packaged/.test(raw)) return S.package;
  if (/^The frame's script/.test(raw)) return S.frameScript;
  if (/^The frame's narration/.test(raw)) return S.frameNarration;
  if (/^The frame render/.test(raw)) return S.frameRender;
  return null;
}

/**
 * The step a story's or the frame's Autopilot escalated as failed (KI-369), in the owner's words, from its message:
 * "ANIMATION_RENDER failed in …" (the job's type), "The animated render of storyboard v2 failed: …", or the Judge that
 * could not answer. `story` is the story's title as the owner reads it (null: the frame, or none named). Null: a
 * message these words do not know.
 */
export function failedStepOf(message: string, story: string | null, frame: boolean = story === null && /\bframe\b/.test(message)): string | null {
  const S = OWNER_HOLD_WORDS.steps;
  const who = story ?? S.aStory;
  const inner = /its Autopilot escalated it \([a-z-]+\)\. (.*)$/s.exec(message)?.[1] ?? message;
  const job = /^([A-Z][A-Z_]+) failed in /.exec(inner)?.[1];
  if (job) {
    if (frame && S.frameJob[job]) return S.frameJob[job]!;
    const words = S.byJob[job];
    return words ? fill(words, { story: who }) : S.some;
  }
  if (/^The animated render of storyboard v\d+ failed/.test(inner)) return frame ? S.frameRender : fill(S.byJob.ANIMATION_RENDER!, { story: who });
  if (/\(judge-unavailable\)/.test(message)) return fill(S.judge, { story: frame ? 'the presenter’s parts' : who });
  return null;
}

/** A story the owner named, as it stands, for the sentence the page shows beside it. */
export interface OwnerNamedInput {
  line: string;
  status: 'PINNED' | 'MISSING' | 'LOOKING' | 'DROPPED';
  /** Why it could not be confirmed (the pitch's plain words). */
  why: string | null;
}

/**
 * The sentence beside a story the owner named (null: it is in, or dropped): being looked for again (LOOKING, while
 * the hold does not ask about it: its look has not ended), or why it could not be confirmed, with how the second look
 * ended when it did (from the hold's message: a failed look's error stays in the hold's details).
 */
export function ownerNamedSentence(s: OwnerNamedInput, hold: { message: string | null; asks: boolean }): string | null {
  const N = OWNER_HOLD_WORDS.named;
  const line = quoted(s.line);
  if (s.status === 'PINNED' || s.status === 'DROPPED') return null;
  if (s.status === 'LOOKING' && !hold.asks) return fill(N.looking, { line });
  const start = `We could not confirm "${s.line}": the second look `;
  if (hold.message?.includes(`${start}failed`)) return fill(N.lookFailed, { line });
  if (hold.message?.includes(`${start}found nothing`)) return fill(N.lookEmpty, { line });
  return fill(N.missing, { line, why: (s.why ?? N.missingWhy).replace(/\.$/, '') });
}
