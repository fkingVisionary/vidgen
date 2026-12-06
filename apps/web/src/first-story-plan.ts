import type { EpisodeFirstStoryView, FirstStoryStage } from '@docengine/core';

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
  stage: {
    WRITING: 'Story 1 is being researched and written. The other stories wait: nothing is spent on them yet.',
    READ: 'Story 1’s script is ready for you to read.',
    MAKING: 'Story 1 is being recorded, drawn and animated. You watch it once it is finished.',
    WATCH: 'Story 1 is finished and ready for you to watch.',
    REST: 'You watched story 1 and chose to make the rest.',
  } satisfies Record<FirstStoryStage, string>,
  read: {
    title: 'Read story 1’s script',
    lead: 'This is the script as the narrator will say it. Nothing has been recorded yet.',
    part: 'Part {n}',
    quote: 'Quoted',
    length: 'About {time} · {words} words',
    looksGood: 'Looks good',
    looksGoodNote: 'Story 1 is then recorded, drawn and animated. You watch it before anything else is made.',
    change: 'Change this',
    changeLabel: 'What should change?',
    changePlaceholder: 'e.g. The opening is too slow: start with the fire',
    changeNote: 'The script is rewritten with your words, the Judge checks it, and it comes back here for you to read.',
  },
  watch: {
    title: 'Watch story 1',
    lead: 'Story 1 as it will be in the episode: the voice, music, sound effects, captions and the narrator.',
    makeRest: 'Make the rest',
    makeRestNote: 'Starts the {n}.',
    fix: 'Fix this',
    fixLabel: 'What should change?',
    fixPlaceholder: 'e.g. The narrator covers the map in the middle',
    fixNote: 'Story 1 is animated again with your words, the Judge checks it, and it comes back here for you to watch.',
    noCaptions: 'No captions for this one.',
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
    costMock: 'Played with a stand-in voice (MOCK), not the channel’s voice. Nothing is spent.',
    costNone: 'The channel’s voice ({voice}) has no price here, so names cannot be played from this page.',
    sayAs: 'Said as {sayAs}',
  },
  send: 'Send',
  sending: 'Sending…',
  cancel: 'Cancel',
  tooShort: 'Say what to change in a few words.',
  stop: 'Stop the episode',
  notes: {
    title: 'What you said about story 1',
    carried: 'The other stories are written and drawn with these in mind.',
  },
  waiting: 'Nothing for you to do here yet.',
  failed: 'Could not load story 1: {why}',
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

/** The stories "Make the rest" starts, in words. */
export const otherStories = (n: number) => (n === 1 ? 'other story' : `other ${n} stories`);

/** What the owner's words must be before they are sent (null: fine). */
export const changeProblem = (text: string): string | null => (text.trim().length < 3 ? FIRST_STORY_WORDS.tooShort : null);

/** How often the section is read again: often while story 1 is made, never once the rest has started. */
export const firstStoryRefetchMs = (v: Pick<EpisodeFirstStoryView, 'stage'> | undefined): number | false => (!v ? 5_000 : v.stage === 'REST' ? false : v.stage === 'READ' || v.stage === 'WATCH' ? 15_000 : 5_000);

/** The line under the names: what one costs to hear, a stand-in (MOCK), or why none can be played. */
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
