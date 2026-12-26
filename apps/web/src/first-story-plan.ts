import {
  aimWords,
  wholeEpisodeBudgetUsd,
  type EpisodeBudgetView,
  type EpisodeFirstStoryView,
  type EpisodeOpenHoldView,
  type FirstStoryStage,
  type NextStoryOption,
  type RenderAgainView,
  type WatchedScene,
} from '@docengine/core';
import { BUDGET_WORDS, dollars } from './episode-plan.ts';
import { formatLength, withLocal } from './format.ts';

/**
 * "Make one story first" (PILOT-SAFE-1, SW-040) on the phone: every word the option and its two stops show, and the
 * little the page works out (the price of a name's sample in cents, the script's length). The owner never reads a gate,
 * a hold or a status name here.
 */
export const FIRST_STORY_WORDS = {
  option: {
    label: 'Make one story first',
    on: 'Story 1 is made alone first. You read its script before anything is recorded, and watch it finished before the other stories start. Nothing is spent on them until you say so.',
    off: 'All the stories are made at once, as usual.',
    firstTime: 'On for a channel’s first episodes, until one is finished.',
  },
  chip: 'Making one story first',
  /** KI-1008: from the second story on, once its owner asked for one story next instead of all the rest. */
  chipNext: 'Making one story at a time',
  /** KI-1008: where a story asked for next stands, by its title ("the next story" where it is not known yet). */
  nextStage: {
    WRITING: '{Story} is being researched and written. The stories after it wait: nothing is spent on them yet.',
    MAKING: '{Story} is being recorded, drawn and animated. You watch it once it is finished.',
    WATCH: '{Story} is finished and ready for you to watch.',
  } as Partial<Record<FirstStoryStage, string>>,
  untitledNext: 'the next story',
  stage: {
    WRITING: 'Story 1 is being researched and written. The other stories wait: nothing is spent on them yet.',
    READ: 'Story 1’s script is ready for you to read.',
    MAKING: 'Story 1 is being recorded, drawn and animated. You watch it once it is finished.',
    WATCH: 'Story 1 is finished and ready for you to watch.',
    REST: 'You watched {story} and chose to make the rest.',
  } satisfies Record<FirstStoryStage, string>,
  /** KI-911: the story made first where it has no title to be called by. */
  untitled: 'the first story',
  /** KI-911: the two stops name the story by its title ("{story}"; "{Story}" to start a sentence), see naming(). */
  read: {
    title: 'Read the script of {story}',
    lead: 'This is the script as the narrator will say it. Nothing has been recorded yet.',
    part: 'Part {n}',
    quote: 'Quoted',
    length: 'About {time} · {words} words',
    looksGood: 'Looks good',
    looksGoodNote: '{Story} is then recorded, drawn and animated. That can spend money. You watch it before anything else is made.',
    /** KI-911: "Looks good" starts paid work, so it is asked once more, as "Make the rest" is. No price is known. */
    looksGoodAsk: 'Make {story} now?',
    change: 'Change this',
    changeLabel: 'What should change?',
    changePlaceholder: 'e.g. The opening is too slow: start with the fire',
    changeNote: 'The script is rewritten with your words, the Judge checks it, and it comes back here for you to read.',
  },
  watch: {
    title: 'Watch {story}',
    lead: '{Story} as it will be in the episode: the voice, music, sound effects, captions and the narrator.',
    makeRest: 'Make the rest',
    makeRestNote: 'Starts the {n}.',
    /** What the tap starts with no other tap: the research of every other story, priced for them all. */
    makeRestStarts: 'Starts the research for the {n} straight away: about {usd}.',
    /**
     * What the studio then runs with no tap at all, said where every other step waits for the owner. KI-937: with what
     * the presenter's pictures may add where the channel does not have them yet (PRESENTER_PICTURES_UP_TO_USD), which
     * the estimate leaves out. Kept short: with the sentence before it, under 200 characters.
     */
    makeRestLater: 'Later a few small steps run by themselves: about {usd}, plus up to {pictures} for the presenter’s pictures.',
    /** KI-909: what the tap may spend, said before it and again in its one question. */
    makeRestAsk: 'Make the rest?',
    makeRestCost: '{story} cost {usd}.',
    makeRestFirst: 'Story 1',
    /** "In all": the research and the small steps named before it are part of this figure, not on top of it. */
    makeRestMore: 'In all, the rest is expected to cost about {usd} more (an estimate).',
    makeRestBudget: 'The episode’s budget is {cap}, with {free}.',
    /** Where there is an estimate and the budget is enough: said against the estimate, not as a second figure to compare. */
    makeRestCovers: 'The episode’s budget is {cap}, which covers that.',
    makeRestShort: 'The episode’s budget is {cap}, with {free}. That is not enough: raise it first with “{change}” on this page, or the episode stops and asks you.',
    makeRestShortTo: 'The episode’s budget is {cap}, with {free}. That is not enough: raise it to about {need} first with “{change}” on this page, or the episode stops and asks you.',
    makeRestShortFixed: 'The episode’s budget is {cap}, with {free}. That is not enough: the episode stops and asks you.',
    fix: 'Fix this',
    fixLabel: 'What should change?',
    fixPlaceholder: 'e.g. The narrator covers the map in the middle',
    fixNote: '{Story} is animated again with your words, the Judge checks it, and it comes back here for you to watch. The new video then takes the place of this one.',
    noCaptions: 'No captions for this one.',
  },
  /** KI-1008: the same stop where one story can be asked for next, with "Make the rest" as the second, quieter answer. */
  next: {
    title: 'Which story next?',
    /** Only one story is left to ask for. */
    only: 'The next story',
    more: 'Show {n} more',
    make: 'Make {story} next',
    ask: 'Make {story} next?',
    /** What the tap starts: the research of that one story, and nothing else. */
    starts: 'Starts the research of {story} straight away: about {usd}.',
    startsUnpriced: 'Starts the research of {story} straight away.',
    alone: 'No other story starts: you watch this one finished first.',
    last: 'It is the last story: once it is made, the episode is put together.',
    /** Where only the owner starts a story's paid steps. */
    steps: 'Its other steps cost more, and wait for you to start them.',
    /** Where the studio starts them itself: the tap is for them all, up to the share its own steps are held to. */
    runsOn: 'Its other steps cost more, and then follow by themselves, up to this story’s share of {share} in all.',
    runsOnUnpriced: 'Its other steps cost more, and then follow by themselves.',
    judge: 'The Judge then looks at its finished video by itself: about {usd}.',
    /** What the one story comes to in all: never its share, which is only what is set aside as it starts. */
    total: 'A whole story usually costs about {usd}, its video included (an estimate).',
    /** The room for this one story: never said as if it were enough for the whole episode. */
    room: 'The episode’s budget is {cap}, with {free}.',
    covers: 'That is enough to set aside this story’s share, {share}.',
    after: 'The stories after it are not counted in that.',
    shortTo: 'This story’s share is {share}, so that is not enough: raise the budget to {need} first with “{change}” on this page, or the episode stops and asks you.',
    shortFixed: 'This story’s share is {share}, so that is not enough: the episode stops and asks you.',
    all: 'Make all the others now',
    allAsk: 'Make all the others now?',
  },
  judge: {
    title: 'What the Judge thought',
    passed: 'The Judge passed it',
    verdicts: { PASS: 'The Judge passed it', SEND_BACK: 'The Judge asked for changes', ESCALATE: 'The Judge left it to you', REJECT: 'The Judge turned it down' } as Record<string, string>,
    other: 'The Judge’s view',
    score: '{score} out of 10',
    notes: 'The Judge’s notes',
    noNotes: 'No notes.',
    scores: 'Scores',
  },
  terms: {
    title: 'Names the narrator says',
    none: 'No names the narrator could get wrong.',
    play: 'Hear {term}',
    playing: 'Making…',
    cost: 'Each costs at most about {cents} to hear, in the channel’s voice ({voice}), once: played again, it is free.',
    costMock: 'Played with a stand-in voice, not the channel’s voice. Practice run: nothing is spent.',
    costNone: 'The channel’s voice ({voice}) has no price here, so names cannot be played from this page.',
    sayAs: 'Said as {sayAs}',
  },
  send: 'Send',
  sending: 'Sending…',
  cancel: 'Cancel',
  tooShort: 'Say what to change in a few words.',
  stop: 'Stop the episode',
  notes: {
    title: 'What you said about {story}',
    /** KI-1008: from the second story on, the list holds what was said about each of them. */
    titleAll: 'What you said about the stories so far',
    /** KI-972: by who is told what. A note on the finished video never reaches a writer. */
    carried:
      'The other stories are drawn with these in mind. Their writers are told what you said about the script, ' +
      'not what you said about the video: for how a story is told, say it when you read its script.',
  },
  waiting: 'Nothing for you to do here yet.',
  failed: 'Could not load {story}: {why}',
} as const;

/** "{n}" and friends. */
export const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));

/** A price in cents, rounded up ("about 1¢"), or in dollars from a dollar up. */
export function cents(usd: number): string {
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  return `${Math.max(1, Math.ceil(Math.round(usd * 10_000) / 100))}¢`;
}

/** The script's length as the owner reads it: "2 min 40 s", "45 s". */
export function spokenTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m ? `${m} min${s ? ` ${s} s` : ''}` : `${s} s`;
}

/**
 * The stories "Make the rest" starts, in words. KI-911: with no other story (an episode of one) it starts what is left
 * of the episode, never "the other 0 stories".
 */
export const otherStories = (n: number) => (n < 1 ? 'rest of the episode' : n === 1 ? 'other story' : `other ${n} stories`);

/**
 * KI-911: the story made first, called by its title in quotes. Once the rest has started it may be told second or
 * third, so "story 1" would point at another story.
 */
const storyName = (title: string | null | undefined) => (title?.trim() ? `“${title.trim()}”` : FIRST_STORY_WORDS.untitled);

/**
 * KI-911: a sentence of the read or watch stop that names the story made first, by its title where it has one:
 * "{story}" inside the sentence, "{Story}" at its start ("The first story …" where it has no title).
 */
export function naming(words: string, title: string | null | undefined, vars: Record<string, string | number> = {}): string {
  const story = storyName(title);
  return fill(words, { ...vars, story, Story: story.charAt(0).toUpperCase() + story.slice(1) });
}

/** Where the story being made stands, in one sentence. `n`: its number (KI-1008: from 2 on it is said by its title). */
export function stageWords(stage: FirstStoryStage, title: string | null | undefined, n = 1): string {
  const later = n > 1 ? FIRST_STORY_WORDS.nextStage[stage] : undefined;
  if (!later) return fill(FIRST_STORY_WORDS.stage[stage], { story: storyName(title) });
  const story = title?.trim() ? storyName(title) : FIRST_STORY_WORDS.untitledNext;
  return fill(later, { Story: story.charAt(0).toUpperCase() + story.slice(1) });
}

/** The heading over the owner's notes: "What you said about “The Great Hanoi Rat Hunt”". */
export const notesTitle = (title: string | null | undefined, n = 1): string => (n > 1 ? FIRST_STORY_WORDS.notes.titleAll : fill(FIRST_STORY_WORDS.notes.title, { story: storyName(title) }));

/**
 * KI-911: "Making one story first" is said until the rest has started; after that the episode is made as any other.
 * KI-1008: "Making one story at a time" from the second story on (null: nothing is said).
 */
export const chipWords = (stage: FirstStoryStage, n = 1): string | null => (stage === 'REST' ? null : n > 1 ? FIRST_STORY_WORDS.chipNext : FIRST_STORY_WORDS.chip);

/** What "Make the rest" reads of the episode's budget (EpisodePageView.progress.budget). */
export type RestBudget = Pick<EpisodeBudgetView, 'spentUsd' | 'capUsd' | 'committedUsd' | 'expectedUsd' | 'headroomUsd' | 'members'>;

/** An amount as the note writes it: to the cent, never more ("$4.37", "$66"). */
const money = (usd: number) => dollars(Math.round(usd * 100) / 100);
/** An estimate: whole dollars from $10 up ("about $39"), to the cent under it. */
const roughly = (usd: number) => (usd >= 10 ? dollars(Math.round(usd)) : money(usd));
const inCents = (usd: number) => Math.round(usd * 100);

/**
 * KI-1008: what is free in the budget and, beside it, what is set aside and for what: "$66 free: $22 is set aside for
 * story 1". Said alone ("$66 left"), it did not add up with what is spent: the money set aside was named nowhere.
 */
export function freeWords(freeUsd: number, members: RestBudget['members']): string {
  const aside = members.filter((m) => inCents(m.asideUsd ?? 0) > 0);
  const free = `${money(freeUsd)} free`;
  if (!aside.length) return free;
  const parts = aside.map((m, i) => `${money(m.asideUsd!)}${i === 0 ? ' is set aside' : ''} for ${m.story !== null ? `story ${m.story}` : 'the presenter’s parts'}`);
  return `${free}: ${listed(parts)}`;
}

/**
 * KI-909: the money "Make the rest" is about, from the budget the page already holds. `moreUsd`: what the rest is
 * expected to cost on top of what is spent (the expected total less the spend; null: no estimate). `leftUsd`: the
 * budget's room, the most exact the view has (what is not set aside; else the budget less what is set aside or spent).
 * `short`: the budget is under the expected total, or its room is under what starting the `stories` sets aside (each
 * sets its share aside as it starts: without the room the episode stops and asks). Both are held on totals. Held on
 * the room against the estimate instead, money set aside but not yet spent counted on one side only: the note said
 * "not enough" of a budget that was enough, and named a figure that did not clear it.
 * KI-934, `needUsd`: where it is short, the budget that is enough, in whole dollars rounded up: the expected total,
 * and never less than what is set aside once the stories have started. Null where it is not short. The figure is
 * wholeEpisodeBudgetUsd's, which the episode's budget hold says too: the two never name different budgets.
 */
export function makeRestMoney(budget: RestBudget | null | undefined, stories = 1): { moreUsd: number | null; capUsd: number | null; leftUsd: number | null; short: boolean; needUsd: number | null } {
  if (!budget) return { moreUsd: null, capUsd: null, leftUsd: null, short: false, needUsd: null };
  const more = budget.expectedUsd === null ? 0 : budget.expectedUsd - budget.spentUsd;
  const moreUsd = inCents(more) > 0 ? more : null;
  // A budget of 0 is one that could not be read (the view writes 0 for none).
  const capUsd = budget.capUsd > 0 ? budget.capUsd : null;
  const leftUsd = capUsd === null ? null : Math.max(0, budget.headroomUsd ?? capUsd - (budget.committedUsd ?? budget.spentUsd));
  if (capUsd === null || leftUsd === null) return { moreUsd, capUsd, leftUsd, short: false, needUsd: null };
  // One story's share: what a story's own limit was before anything was added to it.
  const story = budget.members.find((m) => m.story !== null);
  const share = story && story.capUsd - story.grantsUsd > 0 ? story.capUsd - story.grantsUsd : null;
  const starts = share === null ? 0 : share * Math.max(1, Math.floor(stories));
  // What the budget must hold: the whole episode at its estimate, and what is set aside once the stories have started.
  const need = Math.max(moreUsd === null ? 0 : (budget.expectedUsd ?? 0), capUsd - leftUsd + starts);
  const short = inCents(need) > inCents(capUsd);
  return { moreUsd, capUsd, leftUsd, short, needUsd: short ? wholeEpisodeBudgetUsd(moreUsd === null ? null : budget.expectedUsd, capUsd - leftUsd + starts) : null };
}

/**
 * What "Make the rest" starts straight away (the research of every other story) and about what the studio then runs
 * by itself, as the episode's open hold prices its choice (the API works both out from the studio's own estimates;
 * null: not known, or not said for this episode).
 */
export function makeRestPrices(hold: Pick<EpisodeOpenHoldView, 'kind' | 'choices'> | null | undefined): { startsUsd: number | null; laterUsd: number | null } {
  const choice = hold?.kind === 'first-watch' ? hold.choices.find((c) => c.action === 'CONTINUE') : undefined;
  return { startsUsd: choice?.aboutUsd ?? null, laterUsd: choice?.laterUsd ?? null };
}

/**
 * KI-937: the most the render of the presenter's parts may spend on presenter pictures the channel does not have yet
 * (the Director's FRAME_RENDER_SETS_CEILING_USD; its tests read that the two agree). Not part of `laterUsd`.
 */
export const PRESENTER_PICTURES_UP_TO_USD = 0.5;

/**
 * KI-909: the note under "Make the rest", and its question's: what the tap starts, what the story made first cost, what
 * the rest is expected to cost, and the budget's room, with what to do first where the room is not enough. A part whose
 * number cannot be read is left out. Never "it can never spend more than its budget": the budget decides whether a new
 * story may start, and stops nothing the owner runs on a story's own page.
 * `startsUsd`: the research of the other stories, which this one tap starts for them all at once; `laterUsd`: about
 * what then runs with no tap (makeRestPrices). The owner taps once and is told both before the tap, not after.
 */
export function makeRestNote(o: {
  stories: number;
  title: string | null | undefined;
  firstCostUsd: number | null | undefined;
  budget: RestBudget | null | undefined;
  canRaise?: boolean;
  startsUsd?: number | null;
  laterUsd?: number | null;
}): string {
  const w = FIRST_STORY_WORDS.watch;
  const m = makeRestMoney(o.budget, o.stories);
  const room = m.capUsd === null || m.leftUsd === null ? null : { cap: money(m.capUsd), free: freeWords(m.leftUsd, o.budget!.members), change: BUDGET_WORDS.open, need: m.needUsd === null ? '' : dollars(m.needUsd) };
  const priced = o.stories >= 1 && inCents(o.startsUsd ?? 0) > 0;
  return [
    priced ? fill(w.makeRestStarts, { n: otherStories(o.stories), usd: money(o.startsUsd!) }) : fill(w.makeRestNote, { n: otherStories(o.stories) }),
    priced && inCents(o.laterUsd ?? 0) > 0 ? fill(w.makeRestLater, { usd: money(o.laterUsd!), pictures: money(PRESENTER_PICTURES_UP_TO_USD) }) : null,
    o.firstCostUsd === null || o.firstCostUsd === undefined ? null : fill(w.makeRestCost, { story: o.title?.trim() ? `“${o.title.trim()}”` : w.makeRestFirst, usd: money(o.firstCostUsd) }),
    m.moreUsd === null ? null : fill(w.makeRestMore, { usd: roughly(m.moreUsd) }),
    room === null ? null : fill(!m.short ? (m.moreUsd === null ? w.makeRestBudget : w.makeRestCovers) : o.canRaise === false ? w.makeRestShortFixed : m.needUsd !== null ? w.makeRestShortTo : w.makeRestShort, room),
  ]
    .filter(Boolean)
    .join(' ');
}

// ── Which story next (KI-1008) ───────────────────────────────────────────────

/** How many stories the list shows before "Show n more". */
const NEXT_SHOWN = 4;

/**
 * The list of "Which story next?": the stories that can be asked for, with the one picked (the first, the one that
 * comes next by itself, until another is picked, and again once the picked one cannot be asked for any more), and how
 * many are folded away. The picked one is never among those. Null: no story can be asked for.
 */
export function nextChoice(options: readonly NextStoryOption[], picked: string | null, all = false): { picked: NextStoryOption; shown: NextStoryOption[]; folded: number } | null {
  const chosen = options.find((o) => o.key === picked) ?? options[0];
  if (!chosen) return null;
  // One story alone is not folded: its row takes no more room than the button that would show it.
  const open = all || options.length <= NEXT_SHOWN + 1 || options.indexOf(chosen) >= NEXT_SHOWN;
  const shown = open ? [...options] : options.slice(0, NEXT_SHOWN);
  return { picked: chosen, shown, folded: options.length - shown.length };
}

/**
 * The room for the one story that starts: what is set aside as it starts is its share (`shareUsd`, the episode's own
 * per story), checked against what is free. `needUsd`: where it is short, the budget that is enough for this one story,
 * in whole dollars rounded up, as the episode's budget hold names it; never the whole episode's.
 */
export function makeNextMoney(budget: RestBudget | null | undefined, shareUsd: number | null | undefined): { capUsd: number | null; leftUsd: number | null; short: boolean; needUsd: number | null } {
  const { capUsd, leftUsd } = makeRestMoney(budget);
  if (capUsd === null || leftUsd === null || !shareUsd) return { capUsd, leftUsd, short: false, needUsd: null };
  const short = inCents(shareUsd) > inCents(leftUsd);
  return { capUsd, leftUsd, short, needUsd: short ? wholeEpisodeBudgetUsd(null, capUsd - leftUsd + shareUsd) : null };
}

/**
 * What asking for one story next starts (its research), and about what then runs by itself for it: as the open hold
 * prices it. `runsOn`: all its other steps do, for the studio starts them itself (else its owner does). `totalUsd`: what
 * a whole story usually costs.
 */
export function makeNextPrices(hold: Pick<EpisodeOpenHoldView, 'kind' | 'choices'> | null | undefined): {
  startsUsd: number | null;
  laterUsd: number | null;
  runsOn: boolean;
  totalUsd: number | null;
} {
  const next = hold?.kind === 'first-watch' ? hold.choices.find((c) => c.action === 'CONTINUE')?.next : undefined;
  return { startsUsd: next?.aboutUsd ?? null, laterUsd: next?.laterUsd ?? null, runsOn: next?.runsOn ?? false, totalUsd: next?.totalUsd ?? null };
}

/**
 * The note under 'Make “…” next', and its question's: what the tap starts and what it does not, what waits for the owner
 * after it, or what follows with no other tap (`runsOn`), what the story just watched cost, and the room for this one
 * story alone, with what to do first where it is not enough. A part whose number cannot be read is left out. `last`: no
 * story is left after it.
 */
export function makeNextNote(o: {
  title: string;
  last: boolean;
  watched: { title: string | null | undefined; costUsd: number | null | undefined };
  budget: RestBudget | null | undefined;
  shareUsd: number | null | undefined;
  canRaise?: boolean;
  startsUsd?: number | null;
  laterUsd?: number | null;
  runsOn?: boolean;
  totalUsd?: number | null;
}): string {
  const w = FIRST_STORY_WORDS.next;
  const watch = FIRST_STORY_WORDS.watch;
  const m = makeNextMoney(o.budget, o.shareUsd);
  const said = (words: string, vars: Record<string, string> = {}) => naming(words, o.title, vars);
  const room = m.capUsd === null || m.leftUsd === null ? null : { cap: money(m.capUsd), free: freeWords(m.leftUsd, o.budget!.members) };
  const share = o.shareUsd ? { share: money(o.shareUsd), change: BUDGET_WORDS.open, need: m.needUsd === null ? '' : dollars(m.needUsd) } : null;
  const later = inCents(o.laterUsd ?? 0) > 0 ? money(o.laterUsd!) : null;
  return [
    inCents(o.startsUsd ?? 0) > 0 ? said(w.starts, { usd: money(o.startsUsd!) }) : said(w.startsUnpriced),
    !o.runsOn ? null : share === null ? w.runsOnUnpriced : fill(w.runsOn, share),
    o.last ? w.last : w.alone,
    later === null ? null : w.steps,
    later === null ? null : o.last ? fill(watch.makeRestLater, { usd: later, pictures: money(PRESENTER_PICTURES_UP_TO_USD) }) : fill(w.judge, { usd: later }),
    inCents(o.totalUsd ?? 0) > 0 ? fill(w.total, { usd: roughly(o.totalUsd!) }) : null,
    o.watched.costUsd === null || o.watched.costUsd === undefined ? null : fill(watch.makeRestCost, { story: o.watched.title?.trim() ? `“${o.watched.title.trim()}”` : watch.makeRestFirst, usd: money(o.watched.costUsd) }),
    room === null ? null : fill(w.room, room),
    room === null || share === null ? null : m.short ? fill(o.canRaise === false ? w.shortFixed : w.shortTo, share) : [fill(w.covers, share), o.last ? null : w.after].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(' ');
}

/** The one line under "Make all the others now", before its question says the rest (makeRestNote). */
export const makeAllLine = (stories: number, startsUsd: number | null): string =>
  inCents(startsUsd ?? 0) > 0 ? fill(FIRST_STORY_WORDS.watch.makeRestStarts, { n: otherStories(stories), usd: money(startsUsd!) }) : fill(FIRST_STORY_WORDS.watch.makeRestNote, { n: otherStories(stories) });

/** What the owner's words must be before they are sent (null: fine). */
export const changeProblem = (text: string): string | null => (text.trim().length < 3 ? FIRST_STORY_WORDS.tooShort : null);

// ── "Fix this" on a finished video (KI-984) ──────────────────────────────────

/**
 * What the form says before "Send": what the video again costs, and which scenes the note is about. The same on a
 * story's hold, at the stop of the story made first and on the Animation page.
 */
export const FIX_WORDS = {
  label: 'What should change?',
  placeholder: 'e.g. At 3:12 the guard covers the map. In scene 18 the van is too small',
  pricing: 'Working out what it costs…',
  cost: 'This makes the video again: about {usd}, at most {limit}, and it takes some hours.',
  costOnly: 'This makes the video again: about {usd}, and it takes some hours.',
  /** Its price or its limit cannot be read: that it is paid for is said all the same. */
  unpriced: 'This is a paid step: it makes the video again, and it takes some hours. What it costs cannot be read just now.',
  /** The limit is above the estimate for the pictures that fail their check: "that" would be read as the estimate. */
  short: 'The most it may come to counts the pictures that have to be drawn again. It is {short} more than this story has left: you are asked to allow that next, and nothing starts before you do.',
  blocked: 'The video cannot be made again now. {why}.',
  ask: 'Send it now?',
  next: 'The story is animated again with your words, and the Judge checks it. Once the new video is finished, it takes the place of this one.',
  every: 'Every scene is looked at again with your words. To point at one, write its time or its number: “at 3:12”, “scene 18”.',
  some: 'Your note is about {scenes}. The whole video is made again, so other scenes can change a little too.',
  unknown: 'This video has no {what}.',
} as const;

/** "about A$45" beside each amount, as every price is said. */
const amount = (usd: number) => withLocal(dollars(usd), usd);

/**
 * What a "Fix this" costs, as said before it is sent (null: it could not be read). `ask`: the one question "Send" asks
 * with it; `off`: it cannot be made again now, so there is nothing to send (`blocked` is said as it is given: plain).
 */
export function fixCost(v: Pick<RenderAgainView, 'aboutUsd' | 'limitUsd' | 'shortUsd' | 'blocked'> | null): { line: string; ask: string; off: boolean } {
  const w = FIX_WORDS;
  if (v?.blocked) return { line: fill(w.blocked, { why: v.blocked.replace(/\.$/, '') }), ask: '', off: true };
  const about = v?.aboutUsd ?? null;
  const limit = v?.limitUsd ?? null;
  const cost = about === null ? w.unpriced : fill(limit === null ? w.costOnly : w.cost, { usd: amount(about), limit: limit === null ? '' : amount(limit) });
  const line = [cost, v && v.shortUsd > 0 ? fill(w.short, { short: amount(v.shortUsd) }) : null].filter(Boolean).join(' ');
  return { line, ask: `${line} ${w.ask}`, off: false };
}

/** How many scenes the line under the box names. */
const SCENES_SAID = 4;
const listed = (all: readonly string[]) => (all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : (all[0] ?? ''));

/**
 * Which scenes a note is about, as said under the box before it is sent (PAGES-4): by the same reading the render is
 * told it with (core aimWords). Null: nothing is written yet, or the video's scenes cannot be read.
 */
export function fixPlan(note: string, scenes: readonly WatchedScene[] | null | undefined): string | null {
  if (!note.trim() || !scenes?.length) return null;
  const { scenes: about, unknown } = aimWords(note, scenes);
  const named = about.slice(0, SCENES_SAID).map((s) => `scene ${s.n} (${formatLength(s.startMs)} to ${formatLength(s.endMs)})`);
  const more = about.length - named.length;
  const said = about.length ? fill(FIX_WORDS.some, { scenes: listed(more > 0 ? [...named, `${more} more`] : named) }) : FIX_WORDS.every;
  return [unknown.length ? fill(FIX_WORDS.unknown, { what: listed(unknown) }) : null, said].filter(Boolean).join(' ');
}

/** KI-968: what the box of a stop's change starts with: the owner's last words, when nothing came of them. */
export const changeStart = (choices: EpisodeFirstStoryView['choices']): string =>
  choices.find((c) => c.action === 'CHANGE')?.note ?? '';

/** How often the section is read again: often while story 1 is made, never once the rest has started. */
export const firstStoryRefetchMs = (v: Pick<EpisodeFirstStoryView, 'stage'> | undefined): number | false => (!v ? 5_000 : v.stage === 'REST' ? false : v.stage === 'READ' || v.stage === 'WATCH' ? 15_000 : 5_000);

/** The line under the names: what one costs to hear, a stand-in (a practice run), or why none can be played. */
export function termCostLine(price: EpisodeFirstStoryView['termSample']): string | null {
  if (!price) return null;
  if (price.mock) return FIRST_STORY_WORDS.terms.costMock;
  if (price.aboutUsd === null) return fill(FIRST_STORY_WORDS.terms.costNone, { voice: price.voice });
  return fill(FIRST_STORY_WORDS.terms.cost, { cents: cents(price.aboutUsd), voice: price.voice });
}

/** A name can be played: with a stand-in voice (free), or priced. */
export const playable = (price: EpisodeFirstStoryView['termSample'], aboutUsd: number | null): boolean => !!price && (price.mock || aboutUsd !== null);

/** The most a name's sample may cost, as sent with it: the price shown, rounded up to the cent (nothing for a stand-in voice). */
export const sampleLimit = (aboutUsd: number | null): { maxCostUsd?: number } => (aboutUsd ? { maxCostUsd: Math.min(1, Math.max(aboutUsd, 0.01, Math.ceil(aboutUsd * 100) / 100)) } : {});

/** The Judge's verdict in plain words (never its code). */
export const verdictWords = (verdict: string): string => FIRST_STORY_WORDS.judge.verdicts[verdict] ?? FIRST_STORY_WORDS.judge.other;
