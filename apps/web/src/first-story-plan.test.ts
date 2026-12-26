import { wholeEpisodeBudgetUsd } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  FIRST_STORY_WORDS as W,
  FIX_WORDS,
  cents,
  changeProblem,
  changeStart,
  chipWords,
  fill,
  firstStoryRefetchMs,
  freeWords,
  fixCost,
  fixPlan,
  makeAllLine,
  makeNextMoney,
  makeNextNote,
  makeNextPrices,
  makeRestMoney,
  makeRestNote,
  makeRestPrices,
  naming,
  nextChoice,
  notesTitle,
  otherStories,
  playable,
  sampleLimit,
  spokenTime,
  stageWords,
  termCostLine,
  verdictWords,
  type RestBudget,
} from './first-story-plan.ts';

describe('"Make one story first" on the phone (PILOT-SAFE-1)', () => {
  it('prices a name’s sample in cents, rounded up, and never sends less than it showed', () => {
    expect(cents(0.0012)).toBe('1¢');
    expect(cents(0.03)).toBe('3¢');
    expect(cents(0.0301)).toBe('4¢');
    expect(cents(1.5)).toBe('$1.50');
    expect(sampleLimit(0.0012)).toEqual({ maxCostUsd: 0.01 });
    expect(sampleLimit(0.0301)).toEqual({ maxCostUsd: 0.04 });
    for (const usd of [0.0001, 0.003, 0.07, 0.1234, 0.5]) expect(sampleLimit(usd).maxCostUsd!).toBeGreaterThanOrEqual(usd);
    expect(sampleLimit(null)).toEqual({});
    expect(sampleLimit(0)).toEqual({});
  });

  it('says what a name costs to hear, that a stand-in is a practice run and free, or why none can be played', () => {
    expect(termCostLine({ aboutUsd: 0.02, voice: 'Narrator', mock: false })).toBe('Each costs at most about 2¢ to hear, in the channel’s voice (Narrator), once: played again, it is free.');
    expect(termCostLine({ aboutUsd: 0, voice: 'Narrator', mock: true })).toBe('Played with a stand-in voice, not the channel’s voice. Practice run: nothing is spent.');
    expect(termCostLine({ aboutUsd: null, voice: 'Narrator', mock: false })).toMatch(/no price here/);
    expect(termCostLine(null)).toBeNull();
    expect(playable({ aboutUsd: 0, voice: 'N', mock: true }, 0)).toBe(true);
    expect(playable({ aboutUsd: 0.02, voice: 'N', mock: false }, 0.02)).toBe(true);
    expect(playable({ aboutUsd: null, voice: 'N', mock: false }, null)).toBe(false);
    expect(playable(null, 0.02)).toBe(false);
  });

  it('says the script’s length and how many stories "Make the rest" starts, in plain words', () => {
    expect(spokenTime(45)).toBe('45 s');
    expect(spokenTime(120)).toBe('2 min');
    expect(spokenTime(160)).toBe('2 min 40 s');
    expect(fill(W.watch.makeRestNote, { n: otherStories(2) })).toBe('Starts the other 2 stories.');
    expect(fill(W.watch.makeRestNote, { n: otherStories(1) })).toBe('Starts the other story.');
    // KI-911: an episode of one story has no other story to start, and never says "the other 0 stories".
    expect(fill(W.watch.makeRestNote, { n: otherStories(0) })).toBe('Starts the rest of the episode.');
  });

  it('says the Judge’s verdict in plain words', () => {
    expect(verdictWords('PASS')).toBe('The Judge passed it');
    expect(verdictWords('ESCALATE')).toBe('The Judge left it to you');
    expect(verdictWords('SOMETHING_NEW')).toBe('The Judge’s view');
  });

  it('needs a few words before a change is sent', () => {
    expect(changeProblem('')).toBe(W.tooShort);
    expect(changeProblem('  ok ')).toBe(W.tooShort);
    expect(changeProblem('Slower start')).toBeNull();
  });

  it('starts the box of "Fix this" with the owner\'s last words when nothing came of them (KI-968)', () => {
    const choice = (action: 'CONTINUE' | 'CHANGE', note?: string) => ({ action, label: action, aboutUsd: null, ...(note ? { note } : {}) });
    expect(changeStart([choice('CONTINUE'), choice('CHANGE', 'Move the map to the side')])).toBe('Move the map to the side');
    expect(changeStart([choice('CONTINUE'), choice('CHANGE')])).toBe('');
    expect(changeStart([])).toBe('');
  });

  it('reads the section often while story 1 is made, less while it waits for the owner, never once the rest has started', () => {
    expect(firstStoryRefetchMs(undefined)).toBe(5_000);
    expect(firstStoryRefetchMs({ stage: 'WRITING' })).toBe(5_000);
    expect(firstStoryRefetchMs({ stage: 'MAKING' })).toBe(5_000);
    expect(firstStoryRefetchMs({ stage: 'READ' })).toBe(15_000);
    expect(firstStoryRefetchMs({ stage: 'WATCH' })).toBe(15_000);
    expect(firstStoryRefetchMs({ stage: 'REST' })).toBe(false);
  });

  it('never shows a status, a gate, a hold or the Judge’s machinery by its code name', () => {
    const all = JSON.stringify(W);
    expect(all).not.toMatch(/\b(SCRIPT_APPROVED|SCRIPTING|COMMISSIONING|PRODUCING|Gate [12]|hold|escalat|Director|Autopilot|MOCK)\b/i);
  });
});

/** A three-story episode at the second stop: story 1 and the presenter's parts set aside, two stories to start. */
const budgetOf = (o: Partial<RestBudget> = {}): RestBudget => ({
  spentUsd: 12.4,
  capUsd: 66,
  committedUsd: 26,
  expectedUsd: 51.4,
  headroomUsd: 40,
  members: [
    { label: 'The presenter', story: null, spentUsd: 0.4, capUsd: 6, grantsUsd: 0 },
    { label: 'Story 1', story: 1, spentUsd: 12, capUsd: 20, grantsUsd: 0 },
  ],
  ...o,
});

describe('what "Make the rest" may spend, said before the tap (KI-909)', () => {
  const rat = { stories: 2, title: 'The Great Hanoi Rat Hunt', firstCostUsd: 12 };

  it('says what it starts, what the story made first cost, what the rest is expected to cost and the room the budget has', () => {
    expect(makeRestNote({ ...rat, budget: budgetOf() })).toBe(
      'Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $12. In all, the rest is expected to cost about $39 more (an estimate). The episode’s budget is $66, which covers that.',
    );
    // The estimate is the expected total less what is spent; the room is what the budget has not set aside. Enough:
    // $66 holds the $51.40 the episode is expected to cost, and the $26 set aside plus two shares of $20.
    expect(makeRestMoney(budgetOf())).toEqual({ moreUsd: 51.4 - 12.4, capUsd: 66, leftUsd: 40, short: false, needUsd: null });
    expect(makeRestMoney(budgetOf(), 2)).toMatchObject({ short: false, needUsd: null });
    // Without a title it is story 1, as the rest of the stop calls it; one other story is "the other story".
    expect(makeRestNote({ stories: 1, title: null, firstCostUsd: 4.371, budget: budgetOf({ expectedUsd: 20.9 }) })).toBe(
      'Starts the other story. Story 1 cost $4.37. In all, the rest is expected to cost about $8.50 more (an estimate). The episode’s budget is $66, which covers that.',
    );
  });

  it('says what the one tap starts straight away (every other story’s research, priced for them all) and about what then runs by itself', () => {
    const real = budgetOf({ spentUsd: 79, capUsd: 88, committedUsd: 85, headroomUsd: 3, expectedUsd: 177.5, members: [{ label: 'Story 1', story: 1, spentUsd: 79, capUsd: 79, grantsUsd: 63 }] });
    const heist = { stories: 3, title: 'The Heist', firstCostUsd: 79, budget: real };
    expect(makeRestNote({ ...heist, startsUsd: 13.5, laterUsd: 3.9 })).toBe(
      'Starts the research for the other 3 stories straight away: about $13.50. Later a few small steps run by themselves: about $3.90, plus up to $0.50 for the presenter’s pictures. “The Heist” cost $79. In all, the rest is expected to cost about $99 more (an estimate). The episode’s budget is $88, with $3 free. That is not enough: raise it to about $178 first with “Change budget” on this page, or the episode stops and asks you.',
    );
    // One other story; a whole-dollar price has no cents.
    expect(makeRestNote({ stories: 1, title: null, firstCostUsd: null, budget: null, startsUsd: 5, laterUsd: 3.6 })).toBe(
      'Starts the research for the other story straight away: about $5. Later a few small steps run by themselves: about $3.60, plus up to $0.50 for the presenter’s pictures.',
    );
    // No "by itself" figure (the studio runs the stories’ steps too): what it starts alone, and the estimate for it all.
    expect(makeRestNote({ ...rat, budget: budgetOf(), startsUsd: 9, laterUsd: null })).toBe(
      'Starts the research for the other 2 stories straight away: about $9. “The Great Hanoi Rat Hunt” cost $12. In all, the rest is expected to cost about $39 more (an estimate). The episode’s budget is $66, which covers that.',
    );
    // No price known, or no other story to research: the plain note, and never a "later" with nothing before it.
    for (const o of [{ startsUsd: null, laterUsd: 3.9 }, { startsUsd: 0, laterUsd: 3.9 }, {}]) expect(makeRestNote({ ...rat, firstCostUsd: null, budget: null, ...o })).toBe('Starts the other 2 stories.');
    expect(makeRestNote({ stories: 0, title: null, firstCostUsd: null, budget: null, startsUsd: 4.5, laterUsd: 3.45 })).toBe('Starts the rest of the episode.');
    // Short enough for a phone: the two new sentences together stay under 200 characters.
    expect(makeRestNote({ stories: 3, title: null, firstCostUsd: null, budget: null, startsUsd: 13.5, laterUsd: 3.9 }).length).toBeLessThan(200);
  });

  it('reads both prices from the open hold’s "Make the rest" choice, and from no other hold', () => {
    const choices = [
      { action: 'CONTINUE' as const, label: 'Make the rest', aboutUsd: 13.5, laterUsd: 3.9 },
      { action: 'CHANGE' as const, label: 'Fix this', aboutUsd: null },
    ];
    expect(makeRestPrices({ kind: 'first-watch', choices })).toEqual({ startsUsd: 13.5, laterUsd: 3.9 });
    expect(makeRestPrices({ kind: 'first-watch', choices: [{ action: 'CONTINUE', label: 'Make the rest', aboutUsd: 13.5 }] })).toEqual({ startsUsd: 13.5, laterUsd: null });
    expect(makeRestPrices({ kind: 'first-watch', choices: [{ action: 'CONTINUE', label: 'Make the rest', aboutUsd: null }] })).toEqual({ startsUsd: null, laterUsd: null });
    expect(makeRestPrices({ kind: 'budget', choices })).toEqual({ startsUsd: null, laterUsd: null });
    expect(makeRestPrices(null)).toEqual({ startsUsd: null, laterUsd: null });
  });

  it('names the budget that is enough by the rule the episode’s budget hold uses (wholeEpisodeBudgetUsd): the two never disagree', () => {
    // The pilot: $79 spent of $88, $85 set aside, three stories of a $16 share to start, about $177.50 expected in all.
    const real = budgetOf({ spentUsd: 79, capUsd: 88, committedUsd: 85, headroomUsd: 3, expectedUsd: 177.5, members: [{ label: 'Story 1', story: 1, spentUsd: 79, capUsd: 79, grantsUsd: 63 }] });
    expect(makeRestMoney(real, 3).needUsd).toBe(wholeEpisodeBudgetUsd(177.5, 85 + 3 * 16));
    // What starting them sets aside, where that is more than the estimate; and with no estimate at all.
    expect(makeRestMoney({ ...real, expectedUsd: 120 }, 3).needUsd).toBe(wholeEpisodeBudgetUsd(120, 85 + 3 * 16));
    expect(makeRestMoney({ ...real, expectedUsd: null }, 3).needUsd).toBe(wholeEpisodeBudgetUsd(null, 85 + 3 * 16));
    expect(wholeEpisodeBudgetUsd(null, 85 + 3 * 16)).toBe(133);
  });

  it('says the budget is not enough, and to raise it first, where it is under the expected total or its room is under the stories’ shares', () => {
    // $30 of room against about $39 more. KI-934: it names the budget that covers it: starting the two sets $36 + 2 x $20
    // aside, more than the $51.40 the whole episode is expected to cost.
    expect(makeRestNote({ ...rat, budget: budgetOf({ committedUsd: 36, headroomUsd: 30 }) })).toBe(
      'Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $12. In all, the rest is expected to cost about $39 more (an estimate). The episode’s budget is $66, with $30 free. That is not enough: raise it to about $76 first with “Change budget” on this page, or the episode stops and asks you.',
    );
    expect(makeRestMoney(budgetOf({ committedUsd: 36, headroomUsd: 30 }), 2)).toMatchObject({ short: true, needUsd: 76 });
    // The expected total where that is the larger: a new story costs about twice its share (KI-934).
    const real = budgetOf({ spentUsd: 79, capUsd: 88, committedUsd: 85, headroomUsd: 3, expectedUsd: 177.5, members: [{ label: 'Story 1', story: 1, spentUsd: 79, capUsd: 79, grantsUsd: 63 }] });
    expect(makeRestMoney(real, 3)).toMatchObject({ short: true, needUsd: 178 });
    expect(makeRestNote({ stories: 3, title: 'The Heist', firstCostUsd: 79, budget: real })).toBe(
      'Starts the other 3 stories. “The Heist” cost $79. In all, the rest is expected to cost about $99 more (an estimate). The episode’s budget is $88, with $3 free. That is not enough: raise it to about $178 first with “Change budget” on this page, or the episode stops and asks you.',
    );
    // Once the budget cannot be changed there is no figure to raise it to.
    expect(makeRestNote({ stories: 3, title: 'The Heist', firstCostUsd: 79, budget: real, canRaise: false })).toMatch(/with \$3 free\. That is not enough: the episode stops and asks you\.$/);
    // No estimate to hold it against, and less room than one story's share ($20, what was added to it left out).
    const tight = budgetOf({ expectedUsd: null, committedUsd: 46.01, headroomUsd: 19.99, members: [{ label: 'Story 1', story: 1, spentUsd: 12, capUsd: 25, grantsUsd: 5 }] });
    expect(makeRestMoney(tight)).toEqual({ moreUsd: null, capUsd: 66, leftUsd: 19.99, short: true, needUsd: 67 });
    expect(makeRestNote({ ...rat, budget: tight })).toBe(
      'Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $12. The episode’s budget is $66, with $19.99 free. That is not enough: raise it to about $87 first with “Change budget” on this page, or the episode stops and asks you.',
    );
    expect(makeRestMoney({ ...tight, headroomUsd: 20 }).short).toBe(false);
    // Room for one story's share is not room for two: the second could not start.
    expect(makeRestMoney({ ...tight, headroomUsd: 35 }, 1).short).toBe(false);
    expect(makeRestMoney({ ...tight, headroomUsd: 35 }, 2)).toMatchObject({ short: true, needUsd: 71 });
    expect(makeRestMoney({ ...tight, headroomUsd: 40 }, 2).short).toBe(false);
    // Once the budget cannot be changed, the note does not point at a control that is not there.
    expect(makeRestNote({ ...rat, budget: tight, canRaise: false })).toMatch(/with \$19\.99 free\. That is not enough: the episode stops and asks you\.$/);
    // Compared to the cent, so a sum that is a hair off in floating point is not "not enough".
    expect(makeRestMoney(budgetOf({ spentUsd: 0.1, capUsd: 0.4, expectedUsd: 0.1 + 0.2 + 0.1, headroomUsd: 0.3, members: [] })).short).toBe(false);
  });

  it('once the budget is raised to the figure the note named, the note no longer says "not enough" (KI-911 review)', () => {
    // Money set aside but not yet spent (story 1's own limit, the presenter's parts) is no shortfall: a budget equal to
    // the expected total is enough. Held on the room against the estimate, $99 still read "not enough" up to $104.
    const at = (capUsd: number) =>
      budgetOf({ spentUsd: 31, capUsd, committedUsd: 37, headroomUsd: capUsd - 37, expectedUsd: 98.9, members: [{ label: 'The presenter', story: null, spentUsd: 0, capUsd: 6, grantsUsd: 0 }, { label: 'Story 1', story: 1, spentUsd: 31, capUsd: 31, grantsUsd: 11 }] });
    const before = makeRestMoney(at(66), 2);
    expect(before).toMatchObject({ short: true, needUsd: 99, leftUsd: 29 });
    expect(makeRestNote({ ...rat, firstCostUsd: 31, budget: at(66) })).toMatch(/with \$29 free\. That is not enough: raise it to about \$99 first/);
    for (const capUsd of [99, 100, 104, 105, 178]) expect(makeRestMoney(at(capUsd), 2), `at $${capUsd}`).toMatchObject({ short: false, needUsd: null });
    expect(makeRestNote({ ...rat, firstCostUsd: 31, budget: at(99) })).toBe(
      'Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $31. In all, the rest is expected to cost about $68 more (an estimate). The episode’s budget is $99, which covers that.',
    );
    expect(makeRestMoney(at(98.89), 2)).toMatchObject({ short: true, needUsd: 99 });
    // The episode as it stands: told "about $178", it clears at $178.
    const real = (capUsd: number) => budgetOf({ spentUsd: 79, capUsd, committedUsd: 85, headroomUsd: capUsd - 85, expectedUsd: 177.5, members: [{ label: 'Story 1', story: 1, spentUsd: 79, capUsd: 79, grantsUsd: 63 }] });
    expect(makeRestMoney(real(88), 3)).toMatchObject({ short: true, needUsd: 178 });
    expect(makeRestMoney(real(178), 3)).toMatchObject({ short: false, needUsd: null });
    // An expected total under the budget, and room for exactly the two shares: enough.
    expect(makeRestMoney(budgetOf({ expectedUsd: 55 }), 2).short).toBe(false);
  });

  it('leaves out a part whose number cannot be read, and never promises the budget cannot be passed', () => {
    // The budget could not be read: no estimate, and the room is the budget less what is spent.
    const unread = budgetOf({ committedUsd: null, expectedUsd: null, headroomUsd: null, members: [] });
    expect(makeRestMoney(unread)).toEqual({ moreUsd: null, capUsd: 66, leftUsd: 66 - 12.4, short: false, needUsd: null });
    expect(makeRestNote({ ...rat, budget: unread })).toBe('Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $12. The episode’s budget is $66, with $53.60 free.');
    // What is set aside is read, the room is not: the budget less what is set aside.
    expect(makeRestMoney(budgetOf({ headroomUsd: null })).leftUsd).toBe(40);
    // No budget at all (the view writes 0), or none passed: only what it starts and what the first story cost.
    expect(makeRestNote({ ...rat, budget: budgetOf({ capUsd: 0, expectedUsd: null }) })).toBe('Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $12.');
    expect(makeRestNote({ stories: 2, title: 'The Great Hanoi Rat Hunt', firstCostUsd: null, budget: null })).toBe('Starts the other 2 stories.');
    // An estimate that leaves nothing more is no estimate of the rest: the part is left out, never "about $0 more".
    expect(makeRestNote({ ...rat, budget: budgetOf({ expectedUsd: 12.4 }) })).toBe('Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $12. The episode’s budget is $66, with $40 free.');
    // An expected total that is already spent is no estimate of the rest, so it is not held against the budget either.
    expect(makeRestMoney(budgetOf({ spentUsd: 70, expectedUsd: 70, committedUsd: 26 })).short).toBe(false);
    // A practice run spent nothing, and says so as a figure.
    expect(makeRestNote({ ...rat, firstCostUsd: 0, budget: null })).toBe('Starts the other 2 stories. “The Great Hanoi Rat Hunt” cost $0.');
    for (const budget of [budgetOf(), budgetOf({ committedUsd: 36, headroomUsd: 30 }), unread]) expect(makeRestNote({ ...rat, budget })).not.toMatch(/never spend|at most|cannot spend/i);
    // Never more than two decimals.
    expect(makeRestNote({ ...rat, firstCostUsd: 3.14159, budget: budgetOf({ capUsd: 66.5, headroomUsd: 40.456, expectedUsd: 18.123 }) })).not.toMatch(/\.\d{3}/);
  });
});

describe('what is free in the budget, and what is set aside (KI-1008)', () => {
  const aside = (story: number | null, asideUsd?: number) => ({ label: story === null ? 'The presenter' : `Story ${story}`, story, spentUsd: 1, capUsd: 20, grantsUsd: 0, ...(asideUsd === undefined ? {} : { asideUsd }) });
  it('says both, so the figures add up with what is spent', () => {
    expect(freeWords(66, [aside(1, 22)])).toBe('$66 free: $22 is set aside for story 1');
    expect(freeWords(3, [aside(null, 5.4), aside(1, 0.6)])).toBe('$3 free: $5.40 is set aside for the presenter’s parts and $0.60 for story 1');
    expect(freeWords(40, [aside(null, 6), aside(1), aside(2, 11.255)])).toBe('$40 free: $6 is set aside for the presenter’s parts and $11.26 for story 2');
    // Nothing set aside, or under a cent of it: only what is free.
    expect(freeWords(12.5, [])).toBe('$12.50 free');
    expect(freeWords(12.5, [aside(1), aside(2, 0.001)])).toBe('$12.50 free');
  });
  it('is what "Make the rest" says of the room too', () => {
    const budget = budgetOf({ members: [aside(null, 5.6), aside(1, 8)], headroomUsd: 30 });
    expect(makeRestNote({ stories: 2, title: 'The Heist', firstCostUsd: null, budget })).toMatch(/budget is \$66, with \$30 free: \$5\.60 is set aside for the presenter’s parts and \$8 for story 1\. That is not enough: raise it to about \$76 first/);
  });
});

describe('"Which story next?" (KI-1008)', () => {
  const option = (n: number) => ({ key: `K${n}`, title: `Story of K${n}`, pitch: `Pitch ${n}.` });
  const options = (n: number) => Array.from({ length: n }, (_, i) => option(i + 2));
  it('marks the one that comes next by itself until another is picked, and again once the picked one is gone', () => {
    expect(nextChoice(options(3), null)).toEqual({ picked: option(2), shown: options(3), folded: 0 });
    expect(nextChoice(options(3), 'K4')!.picked).toEqual(option(4));
    expect(nextChoice(options(3), 'K9')!.picked).toEqual(option(2));
    expect(nextChoice([option(4)], null)).toEqual({ picked: option(4), shown: [option(4)], folded: 0 });
    expect(nextChoice([], 'K2')).toBeNull();
  });
  it('shows a short list first, never folds one story alone, and never folds away the picked one', () => {
    expect(nextChoice(options(5), null)).toMatchObject({ folded: 0 });
    const many = nextChoice(options(11), null)!;
    expect([many.shown.length, many.folded]).toEqual([4, 7]);
    expect(nextChoice(options(11), null, true)).toMatchObject({ folded: 0 });
    const far = nextChoice(options(11), 'K12')!;
    expect(far.shown).toContain(far.picked);
    expect(nextChoice(options(11), 'K5')!.folded).toBe(7);
  });

  // The pilot as it stands: $79 spent of $88, $5.40 set aside for the presenter and $0.60 for story 1, a $16 share.
  const members = [
    { label: 'The presenter', story: null, spentUsd: 0.6, capUsd: 6, grantsUsd: 0, asideUsd: 5.4 },
    { label: 'Story 1', story: 1, spentUsd: 78.4, capUsd: 79, grantsUsd: 63, asideUsd: 0.6 },
  ];
  const pilot = (capUsd: number) => budgetOf({ spentUsd: 79, capUsd, committedUsd: 85, headroomUsd: capUsd - 85, expectedUsd: 177.5, members });
  const next = { title: 'Kellogg–Briand', last: false, watched: { title: 'The Heist', costUsd: 79 }, shareUsd: 16, startsUsd: 4.5, laterUsd: 0.3 };

  it('checks the room for the one story that starts, and never for the others', () => {
    expect(makeNextMoney(pilot(88), 16)).toEqual({ capUsd: 88, leftUsd: 3, short: true, needUsd: 101 });
    expect(makeNextMoney(pilot(101), 16)).toMatchObject({ short: false, needUsd: null });
    expect(makeNextMoney(pilot(100.99), 16)).toMatchObject({ short: true, needUsd: 101 });
    // "Make the rest" wants the whole episode's at the same budget.
    expect(makeRestMoney(pilot(101), 3)).toMatchObject({ short: true, needUsd: 178 });
    // No share or no budget to read: nothing is said to be short.
    expect(makeNextMoney(pilot(88), null).short).toBe(false);
    expect(makeNextMoney(null, 16)).toEqual({ capUsd: null, leftUsd: null, short: false, needUsd: null });
  });

  it('says whose research it starts and its price, that nothing else starts, and the room for that story alone', () => {
    expect(makeNextNote({ ...next, budget: pilot(120) })).toBe(
      'Starts the research of “Kellogg–Briand” straight away: about $4.50. No other story starts: you watch this one finished first. Its other steps cost more, and wait for you to start them. The Judge then looks at its finished video by itself: about $0.30. “The Heist” cost $79. The episode’s budget is $120, with $35 free: $5.40 is set aside for the presenter’s parts and $0.60 for story 1. That is enough to set aside this story’s share, $16. The stories after it are not counted in that.',
    );
    expect(makeNextNote({ ...next, budget: pilot(88) })).toMatch(
      /The episode’s budget is \$88, with \$3 free: .*\. This story’s share is \$16, so that is not enough: raise the budget to \$101 first with “Change budget” on this page, or the episode stops and asks you\.$/,
    );
    expect(makeNextNote({ ...next, budget: pilot(88), canRaise: false })).toMatch(/so that is not enough: the episode stops and asks you\.$/);
    // Never said as if the whole episode were covered.
    for (const capUsd of [88, 120, 400]) expect(makeNextNote({ ...next, budget: pilot(capUsd) })).not.toMatch(/covers|the rest|in all/i);
  });

  it('the last story: the episode is put together after it, and what then runs by itself is the rest of the episode’s', () => {
    const last = makeNextNote({ ...next, last: true, laterUsd: 3.6, budget: pilot(120) });
    expect(last).toContain('It is the last story: once it is made, the episode is put together.');
    expect(last).toContain('Later a few small steps run by themselves: about $3.60, plus up to $0.50 for the presenter’s pictures.');
    expect(last).not.toMatch(/No other story starts|stories after it/);
  });

  it('says what a whole story usually costs beside its first step and its share, which are less', () => {
    const said = makeNextNote({ ...next, budget: pilot(120), totalUsd: 31.27 });
    expect(said).toContain('by itself: about $0.30. A whole story usually costs about $31, its video included (an estimate). “The Heist” cost $79.');
    for (const totalUsd of [undefined, null, 0]) expect(makeNextNote({ ...next, budget: pilot(120), totalUsd })).not.toContain('A whole story');
  });

  it('leaves out what it cannot read, and claims nothing of the owner’s steps where the studio takes them', () => {
    expect(makeNextNote({ ...next, budget: null, startsUsd: null, laterUsd: null, watched: { title: null, costUsd: null } })).toBe('Starts the research of “Kellogg–Briand” straight away. No other story starts: you watch this one finished first.');
    expect(makeNextNote({ ...next, budget: null, laterUsd: null })).toBe('Starts the research of “Kellogg–Briand” straight away: about $4.50. No other story starts: you watch this one finished first. “The Heist” cost $79.');
  });

  it('where the studio takes a story’s steps itself, the tap is said to be for them all, up to its share', () => {
    const itself = { ...next, laterUsd: null, runsOn: true };
    expect(makeNextNote({ ...itself, budget: pilot(120) })).toBe(
      'Starts the research of “Kellogg–Briand” straight away: about $4.50. Its other steps cost more, and then follow by themselves, up to this story’s share of $16 in all. No other story starts: you watch this one finished first. “The Heist” cost $79. The episode’s budget is $120, with $35 free: $5.40 is set aside for the presenter’s parts and $0.60 for story 1. That is enough to set aside this story’s share, $16. The stories after it are not counted in that.',
    );
    const said = (o: Partial<Parameters<typeof makeNextNote>[0]>) => makeNextNote({ ...itself, budget: null, ...o });
    expect(said({ shareUsd: null })).toContain('and then follow by themselves. No other story starts');
    expect(said({ last: true })).toContain('share of $16 in all. It is the last story: once it is made');
    // Never both: a step waits for the owner, or follows by itself.
    expect(said({})).not.toContain('wait for you');
    expect(makeNextNote({ ...next, budget: null })).not.toContain('by themselves');
  });

  it('reads its price from the open hold of that stop, and from no other', () => {
    const choices = [{ action: 'CONTINUE' as const, label: 'Make the rest', aboutUsd: 13.5, laterUsd: 3.9, next: { aboutUsd: 4.5, laterUsd: 0.3, totalUsd: 31.27 } }];
    expect(makeNextPrices({ kind: 'first-watch', choices })).toEqual({ startsUsd: 4.5, laterUsd: 0.3, runsOn: false, totalUsd: 31.27 });
    const alone = { ...choices[0]!, next: { aboutUsd: 4.5, runsOn: true as const } };
    const itself = { kind: 'first-watch' as const, choices: [alone] };
    expect(makeNextPrices(itself)).toEqual({ startsUsd: 4.5, laterUsd: null, runsOn: true, totalUsd: null });
    const none = { startsUsd: null, laterUsd: null, runsOn: false, totalUsd: null };
    expect(makeNextPrices({ kind: 'first-watch', choices: [{ ...choices[0]!, next: undefined }] })).toEqual(none);
    expect(makeNextPrices({ kind: 'budget', choices })).toEqual(none);
    expect(makeNextPrices(null)).toEqual(none);
  });

  it('the quieter button says in a line what it starts; a title is quoted whole on the main one', () => {
    expect(makeAllLine(3, 13.5)).toBe('Starts the research for the other 3 stories straight away: about $13.50.');
    expect(makeAllLine(2, null)).toBe('Starts the other 2 stories.');
    const long = 'The Day the Whole Town of Halifax Went to the Window to Look at a Ship on Fire';
    expect(naming(W.next.make, long)).toBe(`Make “${long}” next`);
    expect(naming(W.next.ask, long)).toBe(`Make “${long}” next?`);
  });

  it('says where the story asked for stands by its title, and that stories are made one at a time', () => {
    expect(stageWords('WRITING', 'Kellogg–Briand', 2)).toBe('“Kellogg–Briand” is being researched and written. The stories after it wait: nothing is spent on them yet.');
    expect(stageWords('WRITING', null, 2)).toMatch(/^The next story is being researched and written\./);
    expect(stageWords('MAKING', 'Kellogg–Briand', 3)).toMatch(/^“Kellogg–Briand” is being recorded, drawn and animated\./);
    expect(stageWords('WATCH', 'Kellogg–Briand', 2)).toBe('“Kellogg–Briand” is finished and ready for you to watch.');
    expect(stageWords('REST', 'Kellogg–Briand', 3)).toBe('You watched “Kellogg–Briand” and chose to make the rest.');
    for (const stage of ['WRITING', 'MAKING', 'WATCH'] as const) expect(chipWords(stage, 2)).toBe('Making one story at a time');
    expect(chipWords('REST', 3)).toBeNull();
    expect(notesTitle('Kellogg–Briand', 2)).toBe('What you said about the stories so far');
  });
});

describe('the story made first, called by its title (KI-911)', () => {
  it('once the rest has started it is named by its title, never "story 1", and the chip is gone', () => {
    expect(stageWords('REST', 'The Great Hanoi Rat Hunt')).toBe('You watched “The Great Hanoi Rat Hunt” and chose to make the rest.');
    expect(stageWords('REST', null)).toBe('You watched the first story and chose to make the rest.');
    expect(notesTitle('The Great Hanoi Rat Hunt')).toBe('What you said about “The Great Hanoi Rat Hunt”');
    expect(notesTitle('  ')).toBe('What you said about the first story');
    expect(chipWords('REST')).toBeNull();
    for (const stage of ['WRITING', 'READ', 'MAKING', 'WATCH'] as const) expect(chipWords(stage)).toBe('Making one story first');
    // Before that it is the only story being made, and is still story 1.
    expect(stageWords('WATCH', 'The Great Hanoi Rat Hunt')).toBe(W.stage.WATCH);
    expect(W.stage.REST + W.notes.title).not.toMatch(/story 1/i);
  });

  it('the read and watch stops name it by its title too, and "the first story" where it has none', () => {
    const rat = 'The Great Hanoi Rat Hunt';
    expect(naming(W.read.title, rat)).toBe('Read the script of “The Great Hanoi Rat Hunt”');
    expect(naming(W.read.title, null)).toBe('Read the script of the first story');
    expect(naming(W.read.looksGoodNote, rat)).toBe('“The Great Hanoi Rat Hunt” is then recorded, drawn and animated. That can spend money. You watch it before anything else is made.');
    // Where the name starts the sentence, it starts with a capital.
    expect(naming(W.read.looksGoodNote, '  ')).toBe('The first story is then recorded, drawn and animated. That can spend money. You watch it before anything else is made.');
    expect(naming(W.watch.title, rat)).toBe('Watch “The Great Hanoi Rat Hunt”');
    expect(naming(W.watch.title, undefined)).toBe('Watch the first story');
    expect(naming(W.watch.lead, rat)).toMatch(/^“The Great Hanoi Rat Hunt” as it will be in the episode: /);
    expect(naming(W.watch.lead, null)).toMatch(/^The first story as it will be in the episode: /);
    expect(naming(W.watch.fixNote, rat)).toBe('“The Great Hanoi Rat Hunt” is animated again with your words, the Judge checks it, and it comes back here for you to watch. The new video then takes the place of this one.');
    // What could not be loaded is named the same way, also once the rest has started.
    expect(naming(W.failed, rat, { why: 'The server answered with an error (502).' })).toBe('Could not load “The Great Hanoi Rat Hunt”: The server answered with an error (502).');
    expect(naming(W.failed, null, { why: 'No signal.' })).toBe('Could not load the first story: No signal.');
    for (const words of [W.read.title, W.read.looksGoodNote, W.read.looksGoodAsk, W.watch.title, W.watch.lead, W.watch.fixNote, W.failed]) expect(naming(words, rat, { why: 'x' })).not.toMatch(/story 1|\{/i);
  });

  it('"Looks good" starts paid work: it is asked once more, saying what starts and that it can spend money, with no price it does not hold', () => {
    expect(naming(W.read.looksGoodAsk, 'The Great Hanoi Rat Hunt')).toBe('Make “The Great Hanoi Rat Hunt” now?');
    expect(naming(W.read.looksGoodAsk, null)).toBe('Make the first story now?');
    expect(W.read.looksGoodNote).toContain('That can spend money.');
    expect(W.read.looksGoodNote + W.read.looksGoodAsk).not.toMatch(/\$|\d/);
  });
});

describe('"Fix this" on a finished video says its price first (KI-984)', () => {
  const view = (over: Partial<Parameters<typeof fixCost>[0] & object> = {}) => ({ aboutUsd: 6, limitUsd: 25, shortUsd: 0, blocked: null, ...over });

  it('about how much, at most how much, that it takes hours; and asks once', () => {
    const c = fixCost(view());
    expect(c.line).toMatch(/^This makes the video again: about \$6\b.*, at most \$25\b.*, and it takes some hours\.$/);
    expect(c.ask).toBe(`${c.line} Send it now?`);
    expect(c.off).toBe(false);
    expect(fixCost(view({ limitUsd: null })).line).not.toMatch(/at most|\{/);
  });

  it('wherever it is sent from, it says that the new video takes the place of this one', () => {
    for (const next of [FIX_WORDS.next, W.watch.fixNote]) expect(next).toMatch(/new video\b.* takes the place of this one\.$/);
  });

  it('a price that cannot be read is said to be a paid step, and is still asked', () => {
    for (const none of [null, view({ aboutUsd: null })]) {
      const c = fixCost(none);
      expect(c.line).toMatch(/^This is a paid step\b/);
      expect(c.line).not.toMatch(/\$|\{/);
      expect(c.ask).toBe(`${c.line} Send it now?`);
      expect(c.off).toBe(false);
    }
  });

  it('more than the story has left is said, with what follows; a video that cannot be made again now cannot be sent', () => {
    expect(fixCost(view({ shortUsd: 6 })).line).toMatch(/pictures that have to be drawn again\. It is \$6\b.* more than this story has left: you are asked to allow that next, and nothing starts before you do\.$/);
    expect(fixCost(view({ blocked: 'A render of this story is already running.' }))).toEqual({ line: 'The video cannot be made again now. A render of this story is already running.', ask: '', off: true });
  });
});

describe('which scenes a "Fix this" is about, said under its box (KI-984, PAGES-4)', () => {
  const scenes = [
    { n: '1', key: 'SH001', startMs: 0, endMs: 60_000 },
    { n: '2', key: 'SH002', startMs: 60_000, endMs: 180_000 },
    { n: '3', key: 'SH003', startMs: 180_000, endMs: 200_000 },
  ];

  it('nothing before anything is written, and where the video’s scenes cannot be read', () => {
    expect(fixPlan('  ', scenes)).toBeNull();
    expect(fixPlan('At 1:10 the van is wrong', [])).toBeNull();
    expect(fixPlan('At 1:10 the van is wrong', undefined)).toBeNull();
  });

  it('the scene of a time or a number; every scene where none is named; and a time the video does not have', () => {
    expect(fixPlan('At 1:10 the van is wrong', scenes)).toBe('Your note is about scene 2 (1:00 to 3:00). The whole video is made again, so other scenes can change a little too.');
    expect(fixPlan('At 1:10 the van is wrong, and in scene 3 too', scenes)).toMatch(/about scene 2 \(1:00 to 3:00\) and scene 3 \(3:00 to 3:20\)\./);
    expect(fixPlan('The colours are too dark', scenes)).toBe(FIX_WORDS.every);
    expect(fixPlan('At 9:10 the van is wrong', scenes)).toMatch(/^This video has no 9:10\. Every scene is looked at again/);
  });

  it('names four scenes, and counts the rest', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ n: String(i + 1), key: `SH00${i + 1}`, startMs: i * 10_000, endMs: (i + 1) * 10_000 }));
    const said = fixPlan('scene 1, scene 2, scene 3, scene 4, scene 5, scene 6 are too dark', many)!;
    expect(said).toMatch(/scene 4 \(0:30 to 0:40\) and 2 more\./);
    expect(said).not.toMatch(/scene 5/);
  });
});
