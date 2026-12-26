import { holdKindOf, holdSentenceOf, type EpisodeHoldChoice, type EpisodeHoldKind, type EpisodeResumeAction } from './contracts/episode.ts';
import { missingSaidIn } from './contracts/render-words.ts';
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
  /**
   * What the whole episode is expected to cost in all, an estimate (the budget view's own, as "Make the rest" reads it;
   * null or absent: none known here). A budget hold says the budget that is enough for the whole episode from it.
   */
  expectedTotalUsd?: number | null;
  /** "Make the rest" (the second stop of "Make one story first"): how many stories it starts, each with its research. */
  restStories?: number;
  /** "Make the rest": about what the steps the studio then runs by itself, with no tap, come to in all. */
  restLaterUsd?: number;
  /**
   * KI-1008: one story asked for next instead of all the rest: about what the studio then runs by itself for it, with no
   * tap (null: none is said; absent: one story cannot be asked for, so its price is not said).
   */
  nextLaterUsd?: number | null;
  /** KI-1008: the studio takes that one story's other steps by itself too (absent: its owner starts them). */
  nextRunsOn?: boolean;
  /** KI-1008: what that one story is likely to cost in all, every step of it (absent: not said). */
  nextTotalUsd?: number;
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
  /** KI-968: the owner's words at their last "Fix this" on the first story (absent or null: none, or not read here). */
  lastFix?: string | null;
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
  /** About what the studio then runs by itself because of it, with no other tap (absent: nothing it knows of). */
  laterUsd?: number;
  /**
   * KI-1008, on "Make the rest": the same two figures where one story is asked for next instead: its own research, and
   * what then runs by itself for it (absent: one story cannot be asked for). `runsOn`: every step after its research
   * does (absent: its owner starts them). `totalUsd`: what that story is likely to cost in all.
   */
  next?: { aboutUsd: number; laterUsd?: number; runsOn?: true; totalUsd?: number };
  /** KI-968: what the page asks once before it sends a choice that is easily tapped too early (absent: nothing). */
  confirm?: string;
  /** KI-968: the words the choice's box starts with: the owner's own, whose change was not made (absent: none). */
  note?: string;
}

/** A hold in the owner's words. */
export interface OwnerHold {
  /** What happened and what the owner can do, naming each story by its title. */
  sentence: string;
  /**
   * More than the sentence says, in plain words, for the "Details" fold (null: nothing more). Never the hold's stored
   * message as it was written: that names stories by their keys, statuses and verdicts by their codes.
   */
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
    // Said of a step that failed at its first try too, so it claims no retry.
    'job-failed': 'A step of this episode stopped with an error.',
    pitch: 'The stories for this episode need you.',
    'first-script': 'The first story’s script is ready for you to read before anything is recorded.',
    'first-watch': 'The first story is finished: watch it before the other stories are made.',
    frame: 'The presenter’s lines need you before this episode can go on.',
  } satisfies Record<EpisodeHoldKind, string>,
  unknownKind: 'This episode is on hold and needs you.',
  /** "It is about "…"." after a sentence by kind alone, when the hold names a story. */
  about: 'It is about {story}.',
  budget: 'There is not enough left in this episode’s budget to start {what}.',
  /** KI-910: the figure to raise the budget to (one story; all the stories still to start), never only "not enough". */
  budgetRaiseOne: 'It needs to be at least ${one} to start it.',
  /** Only where no estimate of the whole episode is known (the caller passed none): what starting them all sets aside. */
  budgetRaiseAll: 'It needs to be at least ${one} to start it, or ${all} to start all {n} stories still to come.',
  /**
   * With the estimate of the whole episode: one figure for the whole of it, after the least that starts the next story.
   * It is the figure "Make the rest" names before the tap (wholeEpisodeBudgetUsd), so the two never disagree.
   */
  budgetWholeAll: 'To start all {n} stories still to come and finish the episode, it needs to be about ${whole} (an estimate of what the whole episode costs).',
  budgetWholeOne: 'To finish the episode, it needs to be about ${whole} (an estimate of what the whole episode costs).',
  /** A step the episode's budget has no room for (a change to the finished video; more allowed for one step). */
  budgetShortFor: 'There is not enough left in this episode’s budget to {what}.',
  budgetRaiseTo: 'It needs to be at least ${one}.',
  budgetFor: {
    fix: 'fix the video',
    allow: 'allow {usd} more for one step',
    again: 'make {story} again with your change',
  },
  /** KI-984: said after them where the finished video can be kept instead of making it again. */
  budgetOrKeep: 'Or keep the finished video as it is.',
  /**
   * A step that needs more than is left of its own part of the budget (the presenter's parts, or one story's share).
   * Raising the episode's budget does not answer it: "Go on" allows the amount its choice names, for that step alone.
   */
  stepShortBy: '{Step} costs about {cost}, which is {grant} more than is left of {pot}.',
  stepShortCost: '{Step} costs about {cost}, more than is left of {pot}.',
  stepShortUsedUp: '{Step} may cost up to {cost}, and {pot} is used up.',
  /** KI-937: a step priced by a ceiling, with less than that left of its part of the budget (not used up). */
  stepShortUpTo: '{Step} may cost up to {cost}, which is {grant} more than is left of {pot}.',
  stepShort: '{Step} needs more than is left of {pot}.',
  /**
   * KI-984: a story that has spent more than its share. What it is short by is then more than the step costs (US$69
   * for a render of US$6), which is book-keeping: what the owner is asked for is the step.
   */
  stepShortGone: '{Step} costs about {cost}, and {pot} is used up.',
  /** The same two where the step is allowed more than its estimate, for the pictures that fail their check (renderNeedUsd). */
  stepShortMost: '{Step} costs about {cost}. With the pictures that have to be drawn again it can come to {most}, which is {grant} more than is left of {pot}.',
  stepShortMostGone: '{Step} costs about {cost}, or up to {most} with the pictures that have to be drawn again, and {pot} is used up.',
  /** KI-984: a render again that cannot be priced: no larger budget changes that. */
  renderUnpriced: '{Step} cannot be priced just now, so it is not started.',
  stepAllow: '“Go on” allows {grant} more for this one step, out of the episode’s budget, and starts it.',
  /** `frameShared`: a step that is not the presenter's own, paid from the same money (the final check, the packaging). */
  pots: { frame: 'the money set aside for the presenter’s parts', frameShared: 'the money set aside for the presenter’s parts, which pays for this step too', story: 'that story’s share of the budget' },
  /** A budget hold these words do not know: said without a cause it cannot be sure of. */
  budgetOther: 'A step of this episode has not started, because of a limit on what it may spend.',
  /** A limit on one step, which neither the episode's budget nor "Go on" changes: what does, then "Go on". */
  renderOverLimit: '{Step} costs about {cost}, more than the most one render may cost ({limit}). Shorten its storyboard or have that limit raised, then tap “Go on”.',
  /**
   * KI-937: the final check's look at the pictures, which has no price or does not fit the most one check may cost.
   * Neither the budget nor trying again as it is changes that, so the owner may go to approval without that look.
   */
  checkOverLimit:
    'The final check did not look at the pictures of the video: that look could not be kept within the most one check may cost ({limit}), and a bigger budget does not change that. Go to approval without it and watch the whole video yourself, or try the check again once that limit is raised.',
  /** KI-937: that look kept failing (the Director ran the check again as often as it may on its own). */
  checkNoPictures: 'The final check could not finish its look at the pictures of the video, even after trying again. Try it once more, or go to approval without it and watch the whole video yourself.',
  /** KI-937: the Judge did not answer for the finished video (kind final). */
  judgeNoAnswer: 'The Judge could not answer, so the Judge has not checked the finished video. Ask again, or watch it yourself: nothing is published until you approve it.',
  researchFailed: 'The research of {story} stopped with an error, even after trying again.',
  /**
   * KI-924: the research service's own refusal (modules/research failure.ts providerFailure) is never tried again, so
   * it is not said as tried again; and a used-up plan or credit is said as that, with what puts it right.
   */
  researchRefused: 'The research of {story} could not run: the research service refused the request.',
  researchNoCredit: 'The research of {story} could not run: the research service’s plan or credit is used up. Top it up, then try its research again.',
  undecided: 'The studio could not decide on its own whether to keep {story}. Look at its research and approve it to keep it, or replace it.',
  /**
   * KI-910: the two other holds that carry the same code as an undecided commission. The finished episode too long for
   * the studio's own final check, and the running order its check did not settle (not decided, sent back as often as
   * it may be, or not paid for by the episode's budget): each said for what it is, never as a story's research.
   */
  finalUnjudged: 'The finished episode is too long for the studio to check by itself. Watch it yourself before it goes out: nothing is published until you approve it.',
  orderUndecided: 'The studio could not settle the order of the stories on its own.',
  orderSentBack: 'The studio’s own check was not happy with the order of the stories, and it has re-ordered them as often as it may on its own.',
  orderUnchecked: 'The order of the stories was not checked: this episode’s budget could not pay for the check.',
  /** KI-968: the studio's own check asked to take a story out, which only the owner does with one made (or at L0, any). */
  orderDropMade: 'The studio’s own check of the order asked to take {story} out of this episode. It is already made, so the studio keeps it.',
  orderDropOwner: 'The studio’s own check of the order asked to take {story} out of this episode. Only you can take a story out, so it is still in.',
  /** What the owner can do about the order: the second only where the hold offers it (never for stories already made). */
  orderAsk: 'Go on with this order, or replace a story.',
  orderKeep: 'Go on with this order.',
  pitchFailed: 'Finding stories for this episode stopped with an error, even after trying again.',
  repitchFailed: 'Finding more stories for this episode stopped with an error, even after trying again.',
  pitchEmpty: 'Finding stories ended without any stories for this episode.',
  exhausted: 'This episode has {live} of the {target} stories it needs, and it has tried all the replacements it may on its own.',
  exhaustedShort: 'This episode has fewer stories than it needs, and it has tried all the replacements it may on its own.',
  channelOff: '{channel} is {state}, so {what} cannot start. Make the channel active again, then go on.',
  cannotStart: '{What} cannot start yet.',
  budgetUnreadable: 'This episode’s budget could not be read, so nothing more is spent on it until it is fixed.',
  /** KI-937: the episode's own settings, said as that (never as its budget). */
  settingsUnreadable: 'This episode’s settings could not be read, so it cannot go on until they are fixed.',
  /** KI-937: the running time outside the window, at the length the hold's own words give. */
  runtimeOver: 'This episode comes to about {length}, longer than the {min} to {max} minutes set for it. Go on at that length, or change something and have it measured again.',
  runtimeUnder: 'This episode comes to about {length}, shorter than the {min} to {max} minutes set for it. Go on at that length, or change something and have it measured again.',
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
  /** KI-937: a step that finished with no result the studio can read (the final check with no report). */
  stepUnread: '{Step} finished, but its result could not be read.',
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
    /** The steps a budget hold names (the ones paid from the presenter's parts' money, or from one story's share). */
    frameRevision: 'rewriting the presenter’s lines for the new script of {story}',
    tighten: 'shortening the script of {story} so the episode is not too long',
    tightenVoiced: 'shortening the script of {story} so the episode is not too long, and recording its narration again',
    finalJudge: 'the Judge’s check of the finished video',
    renderForFix: 'rendering {story} again for its fix',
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
  /** KI-910: a list too long for the sentence ends on this; the whole list is in the hold's details. */
  renderMore: 'and more (the whole list is under Details)',
  /** L0-EP: a story's render the Judge only advised on (the channel at L0): its owner keeps it, or re-plans it. */
  renderAdvised: '{Story} is rendered, and {judge}. Watch it, then keep it as the story in the episode, or re-plan it on its storyboard page and render it again.',
  /**
   * KI-984: the same two where the owner can also say what to fix (CHANGE): what stands of the render, what it was made
   * without (PHONE-5; nothing where nothing is missing), and the three things they can do with it.
   */
  renderAdvisedLead: '{Story} is rendered, and {judge}.',
  renderHeldLead: '{Story} has faults its render could not fix while it was made: {what}.',
  renderHeldShortLead: '{Story} has faults its render could not fix while it was made.',
  renderAsk: 'Watch it, then keep it as the story in the episode, say what to fix and have it made again, or re-plan it on its storyboard page.',
  /** KI-984: the same finished render again, once a render asked for with the owner's words came to nothing. */
  renderFixFailed: 'Making {story} again with your change did not finish. The finished video is still here to keep. To go on with the same change, open its Animation page and tap “Retry” on the failed render: that goes on from what is already paid for, unless the studio was updated since (then its planning is paid again). “Fix this” starts a new render, and pays for its planning again.',
  /** KI-984: a render again that could not be started, and why, where that can be said in plain words. */
  renderBlocked: '{Story} could not be rendered again for its fix.',
  renderBlockedWhy: '{Story} could not be rendered again for its fix: {why}.',
  renderBlockedAsk: 'Try again once that is put right.',
  renderBlockedKeep: 'Try again once that is put right, or keep the finished video as it is.',
  /** DIRECTOR-4: the new video meant for the episode came to nothing: the one the episode had is offered back. */
  renderEarlierBack: 'The new video of {story} was not made: its render did not finish. The episode can go on with the earlier video. Or open its Animation page and tap “Retry” on the failed render, and the episode waits for the new one.',
  /** KI-968: asked once before "I will re-plan it": what the owner has to do for it, and what comes back if they do not. */
  replanConfirm: 'Will you change this story on its storyboard page now? The finished video waits while you do. If you change nothing there, you are asked about it again in a few minutes.',
  judgeLikedIt: 'the Judge would pass it',
  judgeFoundProblems: 'the Judge found problems with it (its notes are on the story’s Animation page)',
  /** KI-910: the Judge's look was refused for the story's budget (its judgement is the refusal): nobody looked at it. */
  judgeDidNotLook: 'the Judge did not look at it, because the story’s budget did not cover the look',
  /** A story over its share of the episode's budget (story-over-share, PILOT-DRY): the step it cannot start. */
  overShare: '{Story} needs more than its share of the episode’s budget to start {what}. Give it more from the episode’s budget, or replace it.',
  /** The same, where the story cannot be replaced any more (it is already made, or the episode is past it). */
  overShareGive: '{Story} needs more than its share of the episode’s budget to start {what}. Give it more from the episode’s budget.',
  overShareNoRoom: '{Story} needs more than its share of the episode’s budget to start {what}, and the episode’s budget has no room left to give it more.',
  /**
   * KI-968: after that, what the owner can do. It was the bare fact, over a button that tried the step again and could
   * not help. Once the budget has the room, the Director asks again with "give it more" (steps/common.ts).
   */
  overShareRaise:
    'Raise that budget{to} with “Change budget” on the episode’s page, and you are asked here whether to give the story more.',
  overShareRaiseTo: ' to at least ${usd}',
  overShareReplace: 'Or replace the story.',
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
  /** KI-1008: the same stop after each story its owner asked for next. */
  nextWatch: 'Watch {story}, finished. The next story starts when you say so.',
  /** KI-968: the second stop again, on the same finished video, once a fix asked for there came to nothing. */
  firstWatchFailed: 'Making {story} again with your change did not finish. The finished video is still here: keep it and go on to the next story. To go on with the same change, open its Animation page and tap “Retry” on the failed render: that goes on from what is already paid for, unless the studio was updated since (then its planning is paid again). “Fix this” starts a new render, and pays for its planning again.',
  firstWatchUnmade: 'No new video of {story} was made with your change. The finished video is still here: keep it and go on to the next story, or ask for the change again with “Fix this” (your words are still in its box).',
  /** The same refusal for a finished video: going on brings that video back to be kept. KI-1008: whichever story it is. */
  firstRefusedRender: 'The change you asked for to {story} could not be made from here. The finished video is still here. Keep it as it is, and you are asked about it again with your words still in the box; or make the change on the story’s own page.',
  firstRefused: 'The change you asked for to the first story could not be made from here. Make it on the story’s own page; the first story comes back to you once the Judge passes it.',
  /**
   * L0-FRAME (KI-640): at L0 nobody but the owner moves the presenter’s lines on. Each sentence says the step and where
   * it is done; the hold offers no choice, and goes by itself once the step is done there.
   */
  frameScript: 'The presenter’s lines are written and wait for your approval. Read them on the presenter’s script page and approve them: the episode goes on by itself once you have.',
  /** KI-974: a fault in the episode's title has no button on that page, which says what to do instead. */
  frameScriptFix: 'The presenter’s lines are written, and their checks found something to fix. On the presenter’s script page, tap “Fix what the checks found”, or do what the page says if that button is not there. Then approve the new version: the episode goes on by itself once you have.',
  frameVoice: 'The presenter’s lines are approved and wait to be voiced. Have them voiced on the presenter’s voice page, then approve the narration: the episode goes on by itself once you have.',
  frameVoicePart: 'Only part of the presenter’s lines is voiced. Have all of them voiced on the presenter’s voice page, then approve the narration: the episode goes on by itself once you have.',
  frameVoiceReview: 'The presenter’s lines are voiced, and the narration waits for your approval. Listen to it on the presenter’s voice page and approve it: the episode goes on by itself once you have.',
  /**
   * KI-937: the presenter's lines turned down on their own page. Nothing is written until the owner asks here; the
   * writer gets the notes left with the rejection, where there are any.
   */
  frameRejected: 'The presenter’s lines were turned down, so the episode waits for new ones. “Write them again” has them written anew.',
  frameRejectedNotes: 'The presenter’s lines were turned down, so the episode waits for new ones. “Write them again” has them written anew, with the notes left when they were turned down.',
  /** KI-937: a failed step of the presenter's that could not be tried again from the episode's page. */
  frameRetryRefused: '{Step} stopped with an error, and it could not be tried again from here. Open the presenter’s page and tap “Retry” there: the episode goes on by itself once it runs again.',
  what: { pitch: 'finding stories', repitch: 'finding more stories', look: 'the second look for {line}', story: '{story}', oneMore: 'one more story, which the episode needs to be long enough', unknown: 'the next step' },
  states: { paused: 'paused', archived: 'archived' },
  choice: {
    raiseCap: 'Go on: I have raised its budget',
    /** KI-968: the same for a story over its share: "its budget" there would be the story's. */
    raisedEpisode: 'Go on: I have raised the episode’s budget',
    allowMore: 'Go on: allow {grant} more for this step',
    proceed: 'Make it with the {n} stories it has',
    proceedAny: 'Make it with the stories it has',
    retryResearch: 'Retry the research of {story}',
    replace: 'Replace {story} with another story',
    decideOnPage: 'I will decide {story} on its own page',
    watchMyself: 'I will watch it myself',
    keepOrder: 'Go on with this order',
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
    /** KI-984: "Keep it as it is" on story 1's render again: it brings the finished story back, and starts nothing. */
    keepAndShow: 'Keep it as it is: show me the finished story again',
    earlierVideo: 'Go on with the earlier video',
    /** KI-968: "Go on: I re-planned …" read as a plain Go on, and was tapped with nothing re-planned. */
    replanned: 'I will re-plan it on its storyboard page',
    namesDecided: 'Go on: the names are decided',
    grant: 'Give {story} more from the episode’s budget',
    lookAgainNow: 'Go on: look again',
    renderAgain: 'Render {story} again',
    looksGood: 'Looks good',
    changeThis: 'Change this',
    makeTheRest: 'Make the rest',
    fixThis: 'Fix this',
    changedThere: 'Go on: I made the change on the story’s page',
    /** KI-937 */
    writeAgain: 'Write them again',
    askJudgeAgain: 'Ask the Judge again',
    checkAgain: 'Try the check again',
    checkOnceMore: 'Try the check once more',
    approveWithout: 'Go to approval without it: I will watch the whole video myself',
    goOnAt: 'Go on at {length}',
    measureAgain: 'I changed something: measure it again',
    triedThere: 'Go on: I tried it again on the presenter’s page',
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
 * KI-974: an episode's story has no preview storyboard, and none it has is drawn. The server refuses both with these
 * words, and the Storyboard page gives them as its reason, so it never offers what is refused.
 */
export const STORY_PREVIEW_WORDS = {
  plan: 'Approve the narration first: the storyboard is planned on the approved narration.',
  render: 'This storyboard is only a preview. Plan the storyboard on the approved narration.',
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
/** An amount as the owner reads it: "$96", "$0.50". */
const money = (usd: number) => (Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`);

/**
 * The budget that is enough for the whole episode, in whole dollars rounded up: what the episode is expected to cost in
 * all (an estimate; null: none known), and never less than what is set aside once every story still to come has
 * started. "Make the rest" names it before the tap (apps/web first-story-plan.ts) and the budget hold names it after
 * (ownerHold), both from here: one rule, so the owner is never told two figures to raise the budget to.
 */
export function wholeEpisodeBudgetUsd(expectedTotalUsd: number | null | undefined, setAsideUsd: number): number {
  return Math.ceil(Math.round(Math.max(expectedTotalUsd ?? 0, setAsideUsd) * 100) / 100);
}

/**
 * A budget hold that the episode's budget does not answer: a step that needs more than is left of its own part of the
 * budget (the presenter's parts, kept apart for them; or one story's share). Its "Go on" names the amount it allows
 * ("Grant the frame $0.50 and write it"), and the Director allows exactly that for the one step. Each rule reads how the
 * Director's message begins. `exact`: the amount is the shortfall itself, so the sentence can say "which is $0.50 more
 * than is left"; `upTo`: its price is a ceiling, and the part's money is spent already; `priced`: the message says what
 * the step costs, and no more than that is known; `shared`: not the presenter's own step, paid from the same money.
 */
const GRANT_LABEL = /^Grant the (frame|story) \$(\d+(?:\.\d+)?) and /;
const GRANT_STEPS: readonly { match: RegExp; step: (m: RegExpExecArray, S: typeof OWNER_HOLD_WORDS.steps) => string; exact?: true; upTo?: true; left?: true; priced?: true; shared?: true }[] = [
  { match: /^Writing the frame's script for running order v\d+ /, step: (_, S) => S.frameScript, exact: true },
  // KI-937: the presenter's failed step tried again; and a render whose pictures do not fit what is left (`left`).
  { match: /^Trying the frame's (script|narration) again /, step: (m, S) => (m[1] === 'script' ? S.frameScript : S.frameNarration), exact: true },
  { match: /^The frame has spent \$[\d.]+ of its \$[\d.]+ cap, and its render may spend up to /, step: (_, S) => S.frameRender, upTo: true, left: true },
  { match: /^Revising the frame's script for (K\d+)'s new script /, step: (_, S) => S.frameRevision, exact: true },
  { match: /^The frame has spent \$[\d.]+ of its \$[\d.]+ cap, so its render cannot start/, step: (_, S) => S.frameRender, upTo: true },
  { match: /^(K\d+)'s script is to be cut to \d+ s for the runtime, and the story's budget does not cover it: Cutting K\d+'s script( and narrating it again)? /, step: (m, S) => (m[2] ? S.tightenVoiced : S.tighten), exact: true },
  { match: /^QA could not make the vision review of cut v\d+ in full/, step: (_, S) => S.qa, shared: true },
  { match: /^Packaging the episode /, step: (_, S) => S.package, exact: true, shared: true },
  { match: /^The Judge's final review of cut v\d+ does not fit the frame's budget/, step: (_, S) => S.finalJudge, priced: true, shared: true },
  { match: /'s render again for its fix \(about \$[\d.]+(?:, at most \$[\d.]+)?\) is over what the story has left/, step: (_, S) => S.renderForFix, exact: true },
];

/** What a step is said to cost in the Director's message: "(about $2.00)", or a ceiling's "up to $0.50" (null: neither). */
const costSaid = (raw: string): number | null => {
  const n = Number((/\(about \$(\d+(?:\.\d+)?)(?:, at most \$\d+(?:\.\d+)?)?\)/.exec(raw) ?? /\bup to \$(\d+(?:\.\d+)?)/.exec(raw))?.[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** The most it may come to, where the message says that beside its estimate: "(about $6.00, at most $12.00)" (null: it does not). */
const mostSaid = (raw: string): number | null => {
  const n = Number(/\(about \$\d+(?:\.\d+)?, at most \$(\d+(?:\.\d+)?)\)/.exec(raw)?.[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * KI-937: what a choice's own label says it may spend, as the Director wrote it: "Write it again (about $2.00)", or a
 * ceiling's "Render it again (up to $0.50)" (null: it names none, so it starts nothing paid that is known).
 */
const priceSaid = (label: string): number | null => {
  const n = Number(/\((?:about|up to) \$(\d+(?:\.\d+)?)\)/.exec(label)?.[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * What the "Details" fold may show of a hold's stored message: the same reason with its codes put in plain words (a
 * story by its title, never its key; dollars; no version numbers, verdict codes, status names or counts of looks), or
 * nothing where a code is left that these words cannot put plainly. The message itself stays in the hold's record.
 */
const DETAIL_CODES = /\bK\d+\b|\bS\d+\b|\bv\d+\b|\bUSD\b|\b[A-Z]{2,}(?:_[A-Z]+)+\b|\b(?:PITCHING|PITCHED|COMMISSIONING|SCRIPTING|ORDERING|NARRATING|PRODUCING|ASSEMBLING|ESCALATE|REJECT|PASS|MOCK|QA)\b|\b[a-z]+[A-Z][A-Za-z]*\b|\bKI-\d+|\bjobs?\b|\bledger\b|\bcheckpoint\b|[{}[\]]|\/projects\/|\b[0-9a-f]{8}-[0-9a-f]{4}-|\bDirector\b|\bAutopilot\b|\bGate [12]\b/;
function plainDetails(raw: string, titles: OwnerHoldInput['titles']): string | null {
  const title = (key: string, said?: string) => (titles[key] ? quoted(titles[key]!) : said ? quoted(said) : 'a story');
  const s = raw
    .replace(/\b(?:[Ss]tory |[Ss]tandby )?(K[1-9]\d?)\b(?: "([^"]+)")?/g, (_, key: string, said?: string) => title(key, said))
    .replace(/\bS\d+ \((“[^”]*”|a story)\)/g, '$1')
    .replace(/(\d+(?:\.\d+)?) USD\b/g, (_, n: string) => money(Number(n)))
    .replace(/ \((?:PASS|SEND_BACK|ESCALATE|REJECT)\)/g, '')
    .replace(/ in [A-Z][A-Z_]+ \(\d+ looks?\)/g, '')
    .replace(/\b([Rr])unning order v\d+/g, (_, r: string) => (r === 'R' ? 'The order of the stories' : 'the order of the stories'))
    .replace(/\b([Cc])ut v\d+/g, (_, c: string) => (c === 'C' ? 'The video' : 'the video'))
    .replace(/\b(script|storyboard|architecture) v\d+/g, '$1')
    .replace(/\b([Tt])he frame's\b/g, '$1he presenter’s')
    .replace(/\b([Tt])he frame\b/g, '$1he presenter’s parts')
    .replace(/\s+/g, ' ')
    .trim();
  return s && !DETAIL_CODES.test(s) ? s : null;
}

/**
 * The longest list of faults a render hold's sentence says; the rest is in the hold's details. PH-6: at 420 the sentence
 * ran to 629 characters and the choices under it began a screen further down; the first fault or two is what is read.
 */
const RENDER_LEFT_SAID_MAX = 220;
/** PH-6: a scene in a sentence by its number, never its key ("in shot SH002" → "in scene 2"). */
const scenesSaid = (text: string): string => text.replace(/\b(?:(?:shot|scene)s? )?SH0*(\d+)([a-z]?)\b/gi, (_, n: string, part: string) => `scene ${n}${part.toLowerCase()}`);
const RENDER_LEFT_LEAD = 'The render fixed what it could while it was made; these are left: ';

/**
 * What a render hold names (KI-910): the Judge's own words after "…to you: " (an escalation) or "…so they are yours to
 * decide: " (its faults shot by shot), without the decision they end on ("Watch the shot and decide…", "The render
 * re-staged…": the sentence has its own) and without the pre-check's lead; anything it escalated before its list
 * (the narrator, scenes nobody judged) stays, joined to the list. Read to the end of the message, so a list that was
 * cut on its way here still names its faults; a long one is said up to its last whole fault, and says there is more.
 * Undefined: the message is not the Judge's escalation (its send-backs used up, say).
 */
function renderLeftSaid(raw: string): string | undefined {
  return renderLeft(raw)?.said;
}

/** renderLeftSaid's list, as the sentence says it (`said`) and whole (`whole`: what "Details" shows of a long one). */
function renderLeft(raw: string): { said: string; whole: string } | undefined {
  const m = /(?:to you|so they are yours to decide): (.+)$/s.exec(raw);
  if (!m) return undefined;
  // The decision is the message's end: the last "Watch the…" (a fault's own words may hold one), else a render's "The
  // render re-staged…". None: the list was cut before it, and is read to its end.
  const watch = [...m[1]!.matchAll(/(?:^|\. )Watch (?:the|those|them) /g)].pop()?.index;
  const end = watch ?? /(?:^|\. )(?:The render re-staged |A new render would also fix )/.exec(m[1]!)?.index;
  let body = (end === undefined ? m[1]! : m[1]!.slice(0, end)).replace(/[\s.…]+$/, '');
  const at = body.indexOf(RENDER_LEFT_LEAD);
  if (at === 0) body = body.slice(RENDER_LEFT_LEAD.length);
  else if (at > 0) body = `${body.slice(0, at).replace(/[\s.]+$/, '')}; ${body.slice(at + RENDER_LEFT_LEAD.length)}`;
  body = body.trim();
  if (!body) return undefined;
  const plain = scenesSaid(body);
  if (plain.length <= RENDER_LEFT_SAID_MAX) return { said: plain, whole: plain };
  const cut = Math.max(plain.lastIndexOf('; ', RENDER_LEFT_SAID_MAX), plain.lastIndexOf(' · ', RENDER_LEFT_SAID_MAX));
  const head = cut > 80 ? plain.slice(0, cut) : `${plain.slice(0, RENDER_LEFT_SAID_MAX - 1).trimEnd()}…`;
  return { said: `${head}; ${OWNER_HOLD_WORDS.renderMore}`, whole: plain };
}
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
  if (/^one story more\b/.test(what)) return w.oneMore;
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
  const orderAsk = input.choices.some((c) => c.action === 'REPLACE') ? W.orderAsk : W.orderKeep;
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
      case 'REPLACE': {
        // KI-1008: where stories are made one at a time, the Director's label names the story told instead, and its price.
        const instead = /^Tell /.test(c.label) ? plainDetails(c.label.replace(/ \(about \$[\d.]+\)$/, ''), input.titles) : null;
        if (instead) return choice(c, instead, priceSaid(c.label));
        return choice(c, fill(C.replace, { story: nameOf(c, input.titles, story) }), research);
      }
      case 'PROCEED': {
        // KI-937: a PROCEED that is not about the number of stories says what it does: the length it goes on at, the
        // approval it goes to without the picture check, or the video the owner watches unjudged.
        const at = /^Go on at (\d+(?:\.\d+)? min)\b/.exec(c.label)?.[1];
        if (at) return choice(c, fill(C.goOnAt, { length: at }), null);
        if (/^Go to approval without it\b/.test(c.label)) return choice(c, C.approveWithout, null);
        if (/I'll watch it myself/.test(c.label)) return choice(c, C.watchMyself, null);
        return choice(c, proceedLabel(c.label), null);
      }
      case 'REPITCH':
        return choice(c, C.moreStories, pitch);
      case 'KEEP_LOOKING':
        return choice(c, fill(C.lookAgain, { line: lineOf(c.named) }), look);
      case 'DROP':
        return choice(c, fill(C.drop, { line: lineOf(c.named) }), null);
      case 'SWAP':
        return choice(c, fill(C.swap, { story: nameOf(c, input.titles, null), line: lineOf(c.named) }), null);
      case 'ACCEPT':
        // KI-984: beside a render again: the finished video is kept in the episode, or (story 1) shown again.
        return choice(c, /^Keep it as it is: show me\b/.test(c.label) ? C.keepAndShow : fill(C.acceptRender, { story: story ?? 'the finished video' }), null);
      default:
        return choice(c, C.goOn, null);
    }
  };
  let sentence: string | null = null;
  let choices: OwnerHoldChoice[] | null = null;
  // What "Details" shows, where a hold says it itself (undefined: the stored reason in plain words, plainDetails).
  let details: string | null | undefined;

  switch (input.code) {
    case 'budget': {
      // Nothing of a budget hold's own message is for "Details": its figures are in the sentence.
      details = null;
      // A step short of its own part of the budget: "Go on" allows the amount its choice names, for that step alone.
      const grant = input.choices.map((c) => (c.action === 'CONTINUE' ? GRANT_LABEL.exec(c.label) : null)).find((m) => m);
      if (grant) {
        const usd = Number(grant[2]);
        const rule = GRANT_STEPS.map((r) => ({ r, m: r.match.exec(raw) })).find((x) => x.m);
        const step = upper(rule ? fill(rule.r.step(rule.m!, W.steps), { story: story ?? W.steps.aStory }) : W.steps.some);
        const pot = grant[1] === 'story' ? W.pots.story : rule?.r.shared ? W.pots.frameShared : W.pots.frame;
        // What the step costs is said only where the message is known to say it of this step.
        const cost = rule && (rule.r.exact || rule.r.upTo || rule.r.priced) ? costSaid(raw) : null;
        const most = cost === null ? null : mostSaid(raw);
        const full = most ?? cost;
        // KI-984: a share spent past its end is short by more than the step costs: only the step is asked for.
        const gone = !!rule?.r.exact && full !== null && usd >= full;
        const vars = { Step: step, pot, grant: money(gone ? full : usd), cost: cost === null ? '' : money(cost), most: most === null ? '' : money(most) };
        const short = cost === null ? W.stepShort : most !== null ? (gone ? W.stepShortMostGone : W.stepShortMost) : gone ? W.stepShortGone : rule?.r.upTo ? (rule.r.left ? W.stepShortUpTo : W.stepShortUsedUp) : rule?.r.exact ? W.stepShortBy : W.stepShortCost;
        sentence = `${fill(short, vars)} ${fill(W.stepAllow, vars)}`;
        choices = input.choices.map((c) => (c.action === 'CONTINUE' && GRANT_LABEL.test(c.label) ? choice(c, fill(C.allowMore, vars), cost ?? usd) : generic(c)));
        break;
      }
      const committed = /\bit has \$(\d+(?:\.\d+)?) committed of its \$\d+(?:\.\d+)? cap\b|\bthe episode has \$(\d+(?:\.\d+)?) committed of its \$\d+(?:\.\d+)? cap\b/.exec(raw);
      const raiseTo = (more: number) => (committed && Number.isFinite(more) ? ` ${fill(W.budgetRaiseTo, { one: Math.ceil(Math.round((Number(committed[1] ?? committed[2]) + more) * 100) / 100) })}` : '');
      // The episode's budget has no room for the amount "Go on" was to allow: it is raised first, then "Go on" again.
      const afford = /^The episode cannot afford to grant .+? \$(\d+(?:\.\d+)?) for /.exec(raw);
      // …nor for a change to the finished video (a cut sent back to be fixed).
      const fix = afford ? null : /^Cut v\d+ needs .+, which commits about \$(\d+(?:\.\d+)?): /.exec(raw);
      if (afford || fix) {
        const more = Number((afford ?? fix)![1]);
        // KI-984: a story made again as its owner asked (they allowed its price already): it is said what for, and that
        // the finished video can be kept instead, where that is offered.
        const again = !!afford && / for its render again as its owner asked: /.test(raw);
        const step = again ? W.budgetFor.again : W.budgetFor.allow;
        const what = fix ? W.budgetFor.fix : fill(step, { story: story ?? 'the story', usd: money(more) });
        const orKeep = input.choices.some((c) => c.action === 'ACCEPT') ? ` ${W.budgetOrKeep}` : '';
        sentence = `${fill(W.budgetShortFor, { what })}${raiseTo(more)}${orKeep}`;
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.raiseCap, null) : generic(c)));
        break;
      }
      const what = /^The episode['’]s budget does not cover (.+?)(?:: |\.$)/.exec(raw)?.[1];
      // Not the episode's budget at all: a limit on one step that neither the budget nor "Go on" changes (the most one
      // render, or one final check, may cost). Any other budget hold these words do not know claims no cause. None of
      // them offers "I have raised its budget".
      if (!what) {
        const render = /'s render again for its fix \(about \$(\d+(?:\.\d+)?)\) is over the most one render may cost \(\$(\d+(?:\.\d+)?),/.exec(raw);
        const check = render ? null : /^QA could not make the vision review of cut v\d+ in full: .*the review's own ceiling \(\$(\d+(?:\.\d+)?) a QA run\)/s.exec(raw);
        const unpriced = /'s render again for its fix cannot be priced\b/.test(raw);
        if (unpriced) sentence = fill(W.renderUnpriced, { Step: upper(fill(W.steps.renderForFix, { story: story ?? W.steps.aStory })) });
        else if (render) sentence = fill(W.renderOverLimit, { Step: upper(fill(W.steps.renderForFix, { story: story ?? W.steps.aStory })), cost: money(Number(render[1])), limit: money(Number(render[2])) });
        else sentence = check ? fill(W.checkOverLimit, { limit: money(Number(check[1])) }) : W.budgetOther;
        // KI-937: "Go on" here runs the check again, at what its label says that may cost.
        if (check) choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.checkAgain, priceSaid(c.label)) : generic(c)));
        break;
      }
      sentence = fill(W.budget, { what: whatOf(what, input.titles) });
      // KI-910: the budget that covers it, as the Director wrote it; a hold written before it did is read from its
      // own numbers ("committing 16 USD … (54 of 66 USD committed)": 70).
      const need = /A budget of (\d+(?:\.\d+)?) USD covers it(?:, and (\d+(?:\.\d+)?) USD covers the (\d+) stories still to start)?/.exec(raw);
      const old = need ? null : /committing (\d+(?:\.\d+)?) USD would take the episode over its cap \((\d+(?:\.\d+)?) of \d+(?:\.\d+)? USD committed\)/.exec(raw);
      const one = need ? Number(need[1]) : old ? Math.ceil(Math.round((Number(old[1]) + Number(old[2])) * 100) / 100) : null;
      // The stories "Go on" starts once the budget is raised: every one still to come that it then covers.
      const n = need?.[3] ? Number(need[3]) : 1;
      if (one !== null && Number.isFinite(one)) {
        const all = need?.[2] ? Number(need[2]) : one;
        const expected = estimates?.expectedTotalUsd ?? null;
        if (expected === null) {
          sentence += ` ${n > 1 ? fill(W.budgetRaiseAll, { one, all, n }) : fill(W.budgetRaiseOne, { one })}`;
        } else {
          // One figure for the whole episode, the one "Make the rest" names: never a second one beside it.
          const whole = wholeEpisodeBudgetUsd(expected, all);
          sentence += ` ${fill(W.budgetRaiseOne, { one })}${whole > one ? ` ${fill(n > 1 ? W.budgetWholeAll : W.budgetWholeOne, { whole, n })}` : ''}`;
        }
      }
      // What "Go on" may spend: the research of every story it starts, not of one.
      const starts = research !== null && (storyIn(what, input.titles) || /^one story more\b/.test(what)) ? Math.round(research * n * 100) / 100 : null;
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
      } else if (kind === 'research') {
        // KI-995: a story's research that fell short, at L0. The Director writes it, and each choice with its price, in
        // the owner's words already (steps/commissioning.ts): only the stories' keys give way to their titles here.
        const said = (text: string) => plainDetails(text, input.titles);
        const line = said(raw);
        if (line) sentence = `${line}.`;
        details = null;
        choices = input.choices.map((c) => {
          const label = /^Replace\b/.test(c.label) ? null : said(c.label.replace(/ \(about \$[\d.]+\)$/, ''));
          return label ? choice(c, label, priceSaid(c.label)) : generic(c);
        });
      } else if (story && /^The research of /.test(raw)) {
        sentence = fill(/its plan limit or credit is used up/.test(raw) ? W.researchNoCredit : /The research provider refused the request/.test(raw) ? W.researchRefused : W.researchFailed, { story });
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, fill(C.retryResearch, { story }), research) : generic(c)));
      } else {
        // The episode's own step (KI-369): assembling, the fix, the final check, packaging, the presenter's lines and parts.
        const step = episodeStepOf(raw);
        // An assembly that stopped for a cause the owner can read (it ran out of time, or of disk space) says that cause.
        const stopped = assemblyStopOf(raw);
        if (stopped) sentence = `${stopped}.`;
        else if (step) {
          // "Even after trying again" only where the Director's words say it was tried again: a cut that failed at its
          // first try, on an error that is not tried again, is not said to have been.
          const failed = episodeStepTriedAgain(raw) ? W.stepFailed : W.stepFailedOnce;
          const unread = / finished without a report that can be read\b/.test(raw);
          sentence = fill(unread ? W.stepUnread : / finished, and .+ still not rendered/.test(raw) ? W.stepMissing : / was (?:cancelled|stopped)\b/.test(raw) ? W.stepStopped : failed, { Step: upper(step) });
        }
        // KI-937 (M6): a choice that tries the step again says so, with what its label says that may cost; one that
        // only goes on ("Go on: …") stays "Go on".
        choices = input.choices.map((c) =>
          c.action !== 'CONTINUE' ? generic(c) : /^Go on: I tried it again\b/.test(c.label) ? choice(c, C.triedThere, null) : /^Go on\b/.test(c.label) ? generic(c) : choice(c, C.tryAgain, priceSaid(c.label)),
        );
      }
      break;
    }
    case 'judge-unavailable': {
      // KI-937 (M1): asking the Judge again is paid, and at the final check the owner may watch the video instead.
      if (kind === 'final') sentence = W.judgeNoAnswer;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.askJudgeAgain, priceSaid(c.label)) : generic(c)));
      break;
    }
    case 'runtime-window': {
      // KI-937 (M5c): "… measures 21.3 min, over its 8 min–12 min …": the length, and choices that say what they do.
      const m = / (\d+(?:\.\d+)? min)(?: with the frame's planned parts)?, (over|under) (?:its|the episode's) (\d+(?:\.\d+)?) min–(\d+(?:\.\d+)?) min\b/.exec(raw);
      if (m) sentence = fill(m[2] === 'over' ? W.runtimeOver : W.runtimeUnder, { length: m[1]!, min: m[3]!, max: m[4]! });
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.measureAgain, null) : generic(c)));
      break;
    }
    case 'frame-script-rejected': {
      // KI-937 (H1): "The frame's script v2 for running order v1 was rejected (with notes), and nothing was started…"
      sentence = /\(with notes\)/.test(raw) ? W.frameRejectedNotes : W.frameRejected;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.writeAgain, priceSaid(c.label)) : generic(c)));
      details = null;
      break;
    }
    case 'frame-retry-refused': {
      // KI-937 (H2): "The frame's narration could not be tried again from here: …"
      const what = /^The frame's (script|narration)\b/.exec(raw)?.[1];
      sentence = fill(W.frameRetryRefused, { Step: upper(what === 'script' ? W.steps.frameScript : what === 'narration' ? W.steps.frameNarration : W.steps.some) });
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.triedThere, null) : generic(c)));
      details = null;
      break;
    }
    case 'judge-escalated': {
      if (kind === 'final') {
        // KI-910: only the too-long final cut holds an episode at its final check with this code.
        sentence = W.finalUnjudged;
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.watchMyself, null) : generic(c)));
        break;
      }
      if (kind === 'order') {
        const dropped = /^The Judge asked to drop K\d+ .+ from running order v\d+\. (It is already made)?/.exec(raw);
        const why = dropped
          ? fill(dropped[1] ? W.orderDropMade : W.orderDropOwner, { story: story ?? 'a story' })
          : /cannot pay for the Judge's look/.test(raw)
            ? W.orderUnchecked
            : W.orderUndecided;
        sentence = `${why} ${orderAsk}`;
        choices = input.choices.map((c) => (c.action === 'PROCEED' ? choice(c, C.keepOrder, null) : generic(c)));
        break;
      }
      const s = story ?? 'a story';
      sentence = fill(W.undecided, { story: s });
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, fill(C.decideOnPage, { story: s }), null) : generic(c)));
      break;
    }
    case 'rounds-exhausted': {
      if (kind === 'order') {
        // KI-910: the running order's send-backs are used, which is not "fewer stories than it needs".
        sentence = `${W.orderSentBack} ${orderAsk}`;
        choices = input.choices.map((c) => (c.action === 'PROCEED' ? choice(c, C.keepOrder, null) : generic(c)));
        break;
      }
      if (kind === 'qa') {
        // KI-937 (M5a): the final check's own reruns are used, which is not "fewer stories than it needs".
        sentence = W.checkNoPictures;
        choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.checkOnceMore, priceSaid(c.label)) : generic(c)));
        details = null;
        break;
      }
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
      const left = renderLeft(raw);
      const what = left?.said;
      // The whole list, in the Judge's own words, where the sentence had to cut it ("the whole list is under Details").
      details = left && left.whole !== left.said ? left.whole : null;
      // L0-EP: "… The Judge only advised on it (VERDICT): …": a render nobody but its owner decides.
      const advised = /The Judge only advised on it \(([A-Z_]+)\)/.exec(raw)?.[1];
      // KI-910: its "advice" is the budget's refusal of the look ("The Judge's call (about $0.25) would take …").
      const unseen = /The Judge only advised on it \([A-Z_]+\): The Judge's call \(about /.test(raw);
      const judge = unseen ? W.judgeDidNotLook : advised === 'PASS' ? W.judgeLikedIt : W.judgeFoundProblems;
      if (input.choices.some((c) => c.action === 'CHANGE')) {
        // KI-984: the owner can say what to fix. PHONE-5: what the video was made without, in the Director's own words.
        const lead = advised ? W.renderAdvisedLead : what ? W.renderHeldLead : W.renderHeldShortLead;
        const said = fill(lead, { Story: upper(s), judge, what: what ? lowerFirst(what) : '' });
        const failed = /\bThe fix asked for on it was not made \(its new render failed\)/.test(raw);
        sentence = failed ? fill(W.renderFixFailed, { story: story ?? 'a story' }) : [said, missingSaidIn(raw), W.renderAsk].filter(Boolean).join(' ');
      } else {
        sentence = advised
          ? fill(W.renderAdvised, { Story: upper(s), judge })
          : what
            ? fill(W.renderHeld, { Story: upper(s), what: lowerFirst(what) })
            : fill(W.renderHeldShort, { Story: upper(s) });
      }
      choices = input.choices.map((c) => {
        if (c.action === 'CHANGE') return { ...choice(c, C.fixThis, null), ...(c.note ? { note: c.note } : {}) };
        return c.action === 'CONTINUE' ? { ...choice(c, C.replanned, null), confirm: W.replanConfirm } : generic(c);
      });
      break;
    }
    case 'render-blocked': {
      // KI-984: "Story K2 "…" cannot be rendered again for its fix: <why>" (episodes/fix-routes.ts askForRender).
      const why = plainDetails(/\bcannot be rendered again for its fix: (.+)$/s.exec(raw)?.[1] ?? '', input.titles)?.replace(/\.$/, '');
      const ask = input.choices.some((c) => c.action === 'ACCEPT') ? W.renderBlockedKeep : W.renderBlockedAsk;
      sentence = `${fill(why ? W.renderBlockedWhy : W.renderBlocked, { Story: upper(story ?? 'a story'), why: why ? lowerFirst(why) : '' })} ${ask}`;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, C.tryAgain, null) : generic(c)));
      details = null;
      break;
    }
    case 'earlier-video': {
      // DIRECTOR-4: "The new video of story K2 "…" meant for the episode was not made …" (steps/producing.ts).
      sentence = fill(W.renderEarlierBack, { story: story ?? 'a story' });
      choices = input.choices.map((c) => (c.action === 'ACCEPT' ? choice(c, C.earlierVideo, null) : generic(c)));
      details = null;
      break;
    }
    case 'story-over-share': {
      // "Story K2 "…" would go over its share of the episode's budget: the script (about $2.00) would take it to …"
      const s = story ?? 'A story';
      const what = /would go over its share of the episode's budget: (.+?)(?: \(about \$[\d.]+\))? would take it to/.exec(raw)?.[1];
      const grant = input.choices.find((c) => c.action === 'GRANT');
      const replace = input.choices.some((c) => c.action === 'REPLACE');
      sentence = fill(!grant ? W.overShareNoRoom : replace ? W.overShare : W.overShareGive, { Story: upper(s), what: what ?? W.what.unknown });
      // KI-968: with nothing to give it, the budget is raised first (never where it cannot be read), and to how much:
      // the Director's own figure (steps/common.ts), left out of a hold written before it said one.
      const raise = grant ? null : /not yet committed, not enough to give it more(?:: a budget of \$(\d+) would be)?/.exec(raw);
      if (raise) {
        const to = raise[1] ? fill(W.overShareRaiseTo, { usd: raise[1] }) : '';
        sentence += ` ${fill(W.overShareRaise, { to })}${replace ? ` ${W.overShareReplace}` : ''}`;
      }
      choices = input.choices.map((c) => {
        if (c.action === 'GRANT') {
          const usd = Number(/\$(\d+(?:\.\d+)?)/.exec(c.label)?.[1]);
          return choice(c, fill(C.grant, { story: s }), Number.isFinite(usd) ? usd : null);
        }
        return c.action === 'CONTINUE' ? choice(c, raise ? C.raisedEpisode : C.tryAgain, null) : generic(c);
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
      // KI-968: "… The fix asked for on it was not made (its new render failed), so …" (steps/first-story.ts).
      const unmade = script ? null : /\bThe fix asked for on it was not made \((its new render failed)?/.exec(raw);
      // KI-1008: "… watch it before the next story is made" is said from story 2 on (steps/first-story.ts).
      const finished = /\bwatch it before the next story is made\b/.test(raw) ? W.nextWatch : W.firstWatch;
      const watch = !unmade ? finished : unmade[1] ? W.firstWatchFailed : W.firstWatchUnmade;
      sentence = [fill(script ? W.firstScript : watch, { story: s }), script ? null : missingSaidIn(raw)].filter(Boolean).join(' ');
      // "Make the rest" starts the research of every other story straight away (their sum), and the studio then runs a
      // few steps by itself (`laterUsd`): both from the caller's estimates, neither said where it passed none.
      const rest = !script && research !== null && estimates?.restStories ? Math.round(research * estimates.restStories * 100) / 100 : null;
      const later = !script && estimates?.restLaterUsd ? { laterUsd: estimates.restLaterUsd } : {};
      // KI-1008: one story asked for next starts its own research alone.
      const its = {
        aboutUsd: research!,
        ...(estimates?.nextLaterUsd ? { laterUsd: estimates.nextLaterUsd } : {}),
        ...(estimates?.nextRunsOn ? { runsOn: true as const } : {}),
        ...(estimates?.nextTotalUsd ? { totalUsd: estimates.nextTotalUsd } : {}),
      };
      const one = !script && rest !== null && estimates?.nextLaterUsd !== undefined ? { next: its } : {};
      // KI-968: a change that came to nothing is not typed again: the box of "Fix this" starts with the owner's words.
      const again = unmade && input.lastFix?.trim() ? { note: input.lastFix.trim() } : {};
      choices = input.choices.map((c) => {
        if (c.action === 'CONTINUE') return { ...choice(c, script ? C.looksGood : C.makeTheRest, rest), ...later, ...one };
        return c.action === 'CHANGE' ? { ...choice(c, script ? C.changeThis : C.fixThis, null), ...again } : generic(c);
      });
      // The stop's own page says the rest (the Judge's view is there): nothing more for "Details".
      details = null;
      break;
    }
    case 'first-refused': {
      // A script that could not be changed, or (KI-968) a finished video that could not be rendered again.
      const render = /\bcannot be rendered again from here\b/.test(raw);
      sentence = render ? fill(W.firstRefusedRender, { story: story ?? 'the finished story' }) : W.firstRefused;
      const go = render ? C.keepAndShow : C.changedThere;
      choices = input.choices.map((c) => (c.action === 'CONTINUE' ? choice(c, go, null) : generic(c)));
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
      // KI-937 (M5b): only the budget's own hold is said as the budget; the settings' as the settings; any other (a
      // part of the studio that is not set up) by its kind, claiming no cause.
      sentence = /^The episode's budget cannot be read\b/.test(raw) ? W.budgetUnreadable : /^The episode's settings cannot be read\b/.test(raw) ? W.settingsUnreadable : null;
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
  // A hold's own details where it set them; else its stored reason with its codes put in plain words, or nothing.
  const plain = details !== undefined ? details : raw && raw !== sentence ? plainDetails(raw, input.titles) : null;
  return { sentence, details: failedStep || failedPitch ? W.errorKept : plain !== sentence ? plain : null, choices: choices ?? input.choices.map(generic) };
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

/**
 * Why a cut could not be assembled, where the assembly's own last words are plain and say what happened: it ran out of
 * time ("Mixing the sound took more than 3 hours and was stopped"), or the server out of disk space. The Director keeps
 * them in its message without their full stop (steps/assembling.ts assemblySaid), after how many assemblies were tried
 * where more than one was. Null: any other failure (its error is never shown).
 */
function assemblyStopOf(raw: string): string | null {
  const m =
    /^Cut v\d+ of the episode could not be assembled \((?:\d+ assembly jobs did not finish it; the last: )?(.+ took more than [\d.]+ (?:hours|minutes|minute) and was stopped|The server does not have enough free disk space to put this episode together: .+ needed)\): a failed cut/s.exec(
      raw,
    );
  return m ? m[1]! : null;
}

/**
 * Whether the Director's words say an episode's own step was tried again before it was given to the owner: several
 * assemblies or packaging tries, or a count of retries. Words that say neither are not said to have been tried again.
 */
const episodeStepTriedAgain = (raw: string): boolean => /\b(?:[2-9]|\d{2,}) (?:assembly jobs did not finish it|tries failed)\b|\bfailed (?:[2-9]|\d{2,}) times\b|\bafter (?:its retries|\d+ tries)\b/.test(raw);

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
