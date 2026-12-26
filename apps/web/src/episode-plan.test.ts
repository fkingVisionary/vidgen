import type { EpisodeNeedView, EpisodeOpenHoldView, EpisodePageView, EpisodePickView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { NeedsYouStack, StoryPlayer } from './components/episode/EpisodeProgress.tsx';
import {
  BUDGET_WORDS,
  budgetChangedWords,
  budgetHoldHint,
  budgetInput,
  budgetLowestWords,
  budgetRefusal,
  canChangeBudget,
  JUST_ASKED_MS,
  PROGRESS_FAST_MS,
  PROGRESS_FINDING_MS,
  PROGRESS_SLOW_MS,
  boardRefetchMs,
  captionsVtt,
  cardNeeds,
  episodeRefetchMs,
  keptVideo,
  orderWidths,
  runtimeScale,
  storyCells,
  barWords,
  expectedWords,
  runMoneyWords,
  stopWords,
  canSuggestMore,
  choiceCost,
  clampSuggest,
  denialProblem,
  emptyDraft,
  findingMoreCount,
  guideMakes,
  lookingNamed,
  minutesWords,
  namedLines,
  pickLabel,
  pickNumber,
  pitchProblems,
  pitchRequest,
  placeYear,
  plainRefusal,
  prefillFrom,
  refusalField,
  sheetChannel,
  startEnabled,
  startHint,
  suggestMoreRequest,
  togglePick,
  topUpEnded,
  validationField,
  waitingNamed,
  withStories,
} from './episode-plan.ts';
import { setDisplayCurrency } from './format.ts';

afterEach(() => setDisplayCurrency(null));

const PILOT = ['Hanoi rat bounty, 1902', "Diocletian's price edict, 301 AD", 'Kipper- und Wipperzeit, 1620s'];
const WINDOW_3 = { min: 15, max: 21.5 };
const pick = (key: string, o: Partial<EpisodePickView> = {}): EpisodePickView => ({ key, title: key, hook: 'A hook.', place: 'Hanoi', year: '1902', rank: 1, status: 'PITCHED', named: null, pinned: false, ...o });

describe('step one: the request', () => {
  it('reads the named stories one per line, and sends only what was filled in', () => {
    expect(namedLines(`  ${PILOT[0]}\n\n${PILOT[1]}\r\n\t${PILOT[2]}  \n`)).toEqual(PILOT);
    expect(pitchRequest(emptyDraft(3))).toEqual({ stories: 3, suggest: 8 });
    expect(pitchRequest({ ...emptyDraft(3), suggest: 10, topic: ' Fixes that backfired ', named: PILOT.join('\n'), brief: 'Keep it light, please.', minMinutes: '16', maxMinutes: '20' })).toEqual({
      stories: 3,
      suggest: 10,
      topic: 'Fixes that backfired',
      named: PILOT,
      brief: 'Keep it light, please.',
      runtimeMinutes: { min: 16, max: 20 },
    });
  });

  it('suggests 8 stories to pick from by default, never fewer than the story count, at most 12', () => {
    expect(emptyDraft(3).suggest).toBe(8);
    expect(clampSuggest(2, 5)).toBe(5);
    expect(clampSuggest(20, 5)).toBe(12);
    expect(clampSuggest(9.4, 3)).toBe(9);
    // More stories than suggestions: the suggestions rise with them; a set length is cleared.
    const d = withStories({ ...emptyDraft(3), suggest: 4, minMinutes: '16', maxMinutes: '20' }, 6);
    expect(d).toMatchObject({ stories: 6, suggest: 6, minMinutes: '', maxMinutes: '' });
    expect(withStories({ ...emptyDraft(3), suggest: 10 }, 4).suggest).toBe(10);
    expect(pitchProblems({ ...emptyDraft(5), suggest: 4 }, WINDOW_3).suggest).toBe('To pick 5 stories, ask for at least 5 suggestions.');
    expect(pitchProblems({ ...emptyDraft(5), suggest: 13 }, WINDOW_3).suggest).toBe('At most 12 suggestions.');
    expect(pitchProblems({ ...emptyDraft(3), suggest: 12 }, WINDOW_3)).toEqual({});
  });

  it('says what is wrong under each field before it is sent', () => {
    expect(pitchProblems({ ...emptyDraft(3), named: PILOT.join('\n') }, WINDOW_3)).toEqual({});
    expect(pitchProblems({ ...emptyDraft(3), named: [...PILOT, 'The Tulip Crash'].join('\n') }, WINDOW_3).named).toBe('3 stories have room for 3 named stories: name fewer, or ask for more stories.');
    expect(pitchProblems({ ...emptyDraft(3), minMinutes: '10', maxMinutes: '20' }, WINDOW_3).length).toBe('3 stories run 15 to 21.5 minutes: set a length inside that.');
    expect(pitchProblems({ ...emptyDraft(3), minMinutes: '16' }, WINDOW_3).length).toBe('Set both ends of the length, or neither.');
    expect(pitchProblems({ ...emptyDraft(3), minMinutes: '20', maxMinutes: '16' }, WINDOW_3).length).toBe('The shorter end comes first.');
    expect(pitchProblems({ ...emptyDraft(3), topic: 'ab' }, WINDOW_3).topic).toBe('A topic is at least 3 characters.');
    expect(pitchProblems({ ...emptyDraft(3), brief: 'short' }, WINDOW_3).brief).toBe('Write at least 10 characters for the writer, or leave it empty.');
    expect(pitchProblems({ ...emptyDraft(3), named: `${PILOT[0]}\n${PILOT[0]}` }, WINDOW_3).named).toMatch(/is named twice\.$/);
  });

  it('chooses the channel by what its guide makes, and fills step one again from an episode turned down, but not its topic (set aside for 90 days)', () => {
    expect(guideMakes({ content: { profile: { editorial: { defaultFormat: 'ANTHOLOGY', formats: [{ key: 'ANTHOLOGY' }] } } } })).toBe('EPISODE');
    expect(guideMakes({ content: { profile: { editorial: { formats: [{ key: 'ANTHOLOGY' }] } } } })).toBe('FILM');
    expect(guideMakes(null)).toBe('FILM');
    const chans = [
      { slug: 'films', status: 'ACTIVE' },
      { slug: 'paused', status: 'PAUSED' },
      { slug: 'say-what', status: 'ACTIVE' },
    ];
    const makes = (slug: string) => (slug === 'say-what' ? 'EPISODE' : 'FILM') as 'EPISODE' | 'FILM';
    expect(sheetChannel(chans, null, makes)).toEqual({ channel: chans[2], unknown: false });
    expect(sheetChannel(chans, 'paused', makes)).toEqual({ channel: chans[1], unknown: false });
    expect(sheetChannel(chans, 'films', makes)).toEqual({ channel: chans[0], unknown: false });
    expect(sheetChannel(chans, 'nowhere', makes)).toEqual({ channel: chans[2], unknown: true });
    expect(prefillFrom({ status: 'DENIED', storiesTarget: 3, topic: 'Fixes that backfired', brief: null, asked: PILOT, runtimeMinutes: WINDOW_3, suggest: 10 }, WINDOW_3)).toEqual({
      stories: 3,
      suggest: 10,
      minMinutes: '',
      maxMinutes: '',
      topic: '',
      named: PILOT.join('\n'),
      brief: '',
    });
    expect(prefillFrom({ status: 'DENIED', storiesTarget: 3, topic: null, brief: 'Keep it light, please.', asked: [], runtimeMinutes: { min: 16, max: 20 }, suggest: null }, WINDOW_3)).toMatchObject({ minMinutes: '16', maxMinutes: '20', brief: 'Keep it light, please.', suggest: 8 });
    // An episode that ended otherwise keeps its topic.
    expect(prefillFrom({ status: 'CANCELLED', storiesTarget: 3, topic: 'Fixes that backfired', brief: null, asked: [], runtimeMinutes: WINDOW_3, suggest: null }, WINDOW_3).topic).toBe('Fixes that backfired');
  });
});

describe('the bottom bar', () => {
  it('says the stories, the length and what it costs at most, in the owner\'s currency beside it', () => {
    expect(minutesWords(WINDOW_3)).toBe('about 15–21 min');
    expect(minutesWords({ min: 18, max: 18 })).toBe('about 18 min');
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66 })).toEqual({ what: '3 stories · about 15–21 min', cost: 'costs at most $66' });
    setDisplayCurrency({ currency: 'AUD', rate: 1.45 });
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66 }).cost).toBe('costs at most $66 (about A$96)');
    expect(barWords({ stories: null, window: { min: 12, max: 15 }, capUsd: 15.5 })).toEqual({ what: '1 film · about 12–15 min', cost: 'costs at most $15.50 (about A$22)' });
  });

  it('says the expected cost first, in whole dollars and called an estimate, then the cap (KI-278)', () => {
    setDisplayCurrency({ currency: 'AUD', rate: 1.45 });
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: 49.65 }).cost).toBe('expected about $50 (about A$73), an estimate · costs at most $66 (about A$96)');
    expect(expectedWords(49.65)).toBe('expected about $50 (about A$73), an estimate');
    // KI-934: an estimate above the budget is never followed by "costs at most".
    const over = barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: 98.85 }).cost!;
    expect(over).toBe('expected about $99 (about A$144), an estimate · the budget is $66 (about A$96): it stops and asks you there');
    expect(over).not.toContain('at most');
    // KI-911: over by any cent is over. $66.40 against $66 is never "costs at most $66", and the estimate is said to
    // the cent, so it does not read as the budget itself ("about $66 … the budget is $66").
    const justOver = barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: 66.4 }).cost!;
    expect(justOver).toBe('expected about $66.40 (about A$96), an estimate · the budget is $66 (about A$96): it stops and asks you there');
    expect(justOver).not.toContain('at most');
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: 66.01 }).cost).toMatch(/^expected about \$66\.01 .* · the budget is \$66 /);
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: 66.49 }).cost).not.toContain('at most');
    // Exactly the budget, or under it by a cent: within it.
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: 66 }).cost).toBe('expected about $66 (about A$96), an estimate · costs at most $66 (about A$96)');
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: 65.99 }).cost).toContain('expected about $66 (about A$96), an estimate · costs at most $66');
    // A budget that is not whole dollars: compared in cents both ways, and never "about $16 … at most $15.60".
    expect(barWords({ stories: null, window: null, capUsd: 15.2, expectedUsd: 15.4 }).cost).toMatch(/^expected about \$15\.40 .* · the budget is \$15\.20 .*: it stops and asks you there$/);
    expect(barWords({ stories: null, window: null, capUsd: 15.6, expectedUsd: 15.55 }).cost).toMatch(/^expected about \$15\.55 .* · costs at most \$15\.60 /);
    expect(barWords({ stories: null, window: null, capUsd: 15.5, expectedUsd: 15.2 }).cost).toMatch(/^expected about \$15 .* · costs at most \$15\.50 /);
    // No estimate to give: the cap alone, as before.
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66, expectedUsd: null }).cost).toBe('costs at most $66 (about A$96)');
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: null, expectedUsd: null }).cost).toBeNull();
  });

  it('while it runs: what is set aside, said as the parts\' limits, and what the whole episode is expected to cost, called an estimate (KI-278, KI-515)', () => {
    expect(runMoneyWords({ committedUsd: 54, expectedTotalUsd: 49.65 })).toBe("$54 set aside (each part's limit) · expected about $50 in all, an estimate");
    setDisplayCurrency({ currency: 'AUD', rate: 1.45 });
    expect(runMoneyWords({ committedUsd: 48.3, expectedTotalUsd: 49.65 })).toBe("$48.30 set aside (each part's limit) · expected about $50 in all (about A$73), an estimate");
    expect(runMoneyWords({ committedUsd: 12, expectedTotalUsd: null })).toBe("$12 set aside (each part's limit)");
    // Over, or its budget unreadable: nothing to say.
    expect(runMoneyWords({ committedUsd: null, expectedTotalUsd: null })).toBeNull();
  });
});

describe('stopping an episode (KI-367)', () => {
  it('says what stops, that running work finishes, what it has spent and that it cannot be undone', () => {
    setDisplayCurrency({ currency: 'AUD', rate: 1.45 });
    const w = stopWords({ storiesTarget: 3, spentUsd: 12.4 });
    expect(w).toMatchObject({ button: 'Stop this episode', title: 'Stop this episode?', confirm: 'Stop this episode', why: 'optional' });
    expect(w.will).toEqual([
      'Everything waiting to start stops: the work queued for its 3 stories and its opening and ending are cancelled, and nothing new is started.',
      'Work already running is left to finish or fail on its own: it is never cut off, and what it costs counts.',
      'It has spent $12.40 (about A$18) so far. That money is spent: stopping does not give it back.',
      'Its stories are put away. A story already in your catalogue stays there.',
      'This cannot be undone. To make it after all, start a new video.',
    ]);
    expect(w.willNot).toEqual(['Nothing is published.', 'Your channel and its other videos are not touched.']);
  });
});

describe('changing the budget (BUDGET-1)', () => {
  it('reads the budget as typed, in US dollars, and says what is wrong with it before it is sent', () => {
    for (const [typed, usd] of [
      ['140', 140],
      ['140.5', 140.5],
      ['140.50', 140.5],
      ['140.', 140],
      [' $115 ', 115],
      ['US$ 1,000', 1000],
      ['us$999.99', 999.99],
      ['1,000.00', 1000],
      ['88.01', 88.01],
    ] as const) {
      expect(budgetInput(typed, 88), typed).toEqual({ capUsd: usd, problem: null });
    }
    // Nothing typed yet: no budget, and nothing wrong (Save waits).
    expect(budgetInput('  ', 88)).toEqual({ capUsd: null, problem: null });
    expect(budgetInput('$ ', 88)).toEqual({ capUsd: null, problem: null });
    for (const typed of ['abc', '140,50', '1,00', '-5', '1e3', '14 0', '.5', '$$140']) expect(budgetInput(typed, 88), typed).toEqual({ capUsd: null, problem: 'Type the budget in US dollars, like 140 or 140.50.' });
    expect(budgetInput('140.555', 88)).toEqual({ capUsd: null, problem: 'A budget is in dollars and cents: at most two decimals.' });
    expect(budgetInput('0.99', 88)).toEqual({ capUsd: null, problem: 'A budget is at least $1.' });
    expect(budgetInput('1,000.01', 88)).toEqual({ capUsd: null, problem: 'A budget is at most $1000.' });
    expect(budgetInput('88.00', 88)).toEqual({ capUsd: null, problem: 'That is its budget now.' });
    // Below what it has set aside is the server's to refuse, in its words (the page's figures may be a few seconds old).
    expect(budgetInput('10', 88)).toEqual({ capUsd: 10, problem: null });
  });

  it('says the lowest it can be, to the cent above what it has set aside', () => {
    expect(budgetLowestWords(58.51)).toBe('It can be as low as $58.51: what it has set aside already.');
    expect(budgetLowestWords(58.510001)).toBe('It can be as low as $58.52: what it has set aside already.');
    expect(budgetLowestWords(60)).toBe('It can be as low as $60: what it has set aside already.');
    expect(budgetLowestWords(null)).toBeNull();
  });

  it('says the new figures once changed, from the server’s answer, and a refusal in the server’s words', () => {
    expect(budgetChangedWords({ fromUsd: 88, toUsd: 140, committedUsd: 58.51, headroomUsd: 81.49 })).toBe("Budget raised from $88 to $140 · $58.51 set aside (each part's limit) · $81.49 left under the cap");
    expect(budgetChangedWords({ fromUsd: 140, toUsd: 115, committedUsd: 58.510001, headroomUsd: 56.489999 })).toBe("Budget lowered from $140 to $115 · $58.51 set aside (each part's limit) · $56.49 left under the cap");
    setDisplayCurrency({ currency: 'AUD', rate: 1.45 });
    expect(budgetChangedWords({ fromUsd: 88, toUsd: 140, committedUsd: 58.51, headroomUsd: 81.49 })).toMatch(/^Budget raised from \$88 to \$140 \(about A\$\d+\) · /);
    const below = 'US$50.00 is less than this episode has set aside already (US$52.89 spent, and the most its unfinished parts may still spend): the lowest its budget can be is US$58.51';
    expect(budgetRefusal({ status: 409, message: below })).toBe(below);
    expect(budgetRefusal({ status: 409, message: 'This episode was stopped: its budget can no longer be changed' })).toBe('This episode was stopped: its budget can no longer be changed');
    expect(budgetRefusal({ status: 400, message: 'Invalid request', body: { issues: [{ path: 'capUsd', message: 'a budget is at most US$1000' }] } })).toBe('A budget is at most US$1000.');
    expect(budgetRefusal({ status: 400, message: 'Invalid request', body: null })).toBe('Invalid request');
    expect(budgetRefusal(new Error('Failed to fetch'))).toBe('Failed to fetch');
  });

  it('points a budget hold to Change budget, and no other hold; never once the episode is over', () => {
    const RAISED = { action: 'CONTINUE' as const, label: 'Go on: I have raised its budget', aboutUsd: 4.5 };
    const hold = (code: string | null, choices: EpisodeOpenHoldView['choices'] = [RAISED]): EpisodeOpenHoldView => ({ kind: 'budget', code, sentence: 'There is not enough left in this episode’s budget to start the next story.', details: null, message: null, choices, at: null, atGate1: false });
    expect(budgetHoldHint({ status: 'PRODUCING', openHold: hold('budget') })).toBe(BUDGET_WORDS.holdHint);
    // A step short of its own limit is answered by its own choice, not by raising the budget: no pointer to it.
    expect(budgetHoldHint({ status: 'PRODUCING', openHold: hold('budget', [{ action: 'CONTINUE', label: 'Go on: allow $0.50 more for this step', aboutUsd: 2 }]) })).toBeNull();
    expect(budgetHoldHint({ status: 'PRODUCING', openHold: hold('budget', [{ action: 'CONTINUE', label: 'Go on', aboutUsd: null }]) })).toBeNull();
    expect(BUDGET_WORDS.holdHint).toBe('Raise the budget below, then tap “Go on”.');
    expect(budgetHoldHint({ status: 'AWAITING_APPROVAL', openHold: hold('budget') })).toBe(BUDGET_WORDS.holdHint);
    expect(budgetHoldHint({ status: 'PRODUCING', openHold: hold('story-over-share') })).toBeNull();
    expect(budgetHoldHint({ status: 'PRODUCING', openHold: null })).toBeNull();
    expect(budgetHoldHint({ status: 'CANCELLED', openHold: hold('budget') })).toBeNull();
    expect(['COMMISSIONING', 'PRODUCING', 'AWAITING_APPROVAL', 'APPROVED'].every((s) => canChangeBudget(s as 'PRODUCING'))).toBe(true);
    expect(['DENIED', 'PUBLISHED', 'REJECTED', 'CANCELLED'].some((s) => canChangeBudget(s as 'PRODUCING'))).toBe(false);
  });
});

describe('refusals', () => {
  it('are said without ids or field names', () => {
    expect(plainRefusal('Say What? already has an episode being pitched (0190a5a4-0000-7000-8000-000000000000, pitched): decide it first')).toBe('Say What? already has an episode being pitched: decide it first');
    expect(plainRefusal('Episode 0190a5a4-0000-7000-8000-000000000000 waits for your answer on a story you named')).toBe('This episode waits for your answer on a story you named');
    expect(plainRefusal("Set the episode budget: Say What?'s guide v1 has no episode cap (production.episodeCapUsd), so no episode is pitched")).toBe("Set the episode budget: Say What?'s guide v1 has no episode cap, so no episode is pitched");
    expect(plainRefusal('The hold on episode 0190a5a4-0000-7000-8000-000000000000 offers DROP named 2, not CONTINUE')).toBe('The hold on this episode offers DROP named 2, not CONTINUE');
  });

  it('go under the field they are about', () => {
    expect(refusalField('An episode on Say What? tells 3 to 6 stories: 7 is not pitched')).toBe('stories');
    expect(refusalField('An episode of 3 stories has room for 3 named stories, not 4: name fewer')).toBe('named');
    expect(refusalField('An episode of 3 stories on Say What? runs 15 to 21.5 minutes (its anthology format): 10 to 20 minutes is outside that')).toBe('length');
    expect(refusalField('The topic "Fixes that backfired" repeats a theme the owner denied in the last 90 days: ask for another topic')).toBe('topic');
    expect(refusalField('Say What? is archived: no episode is pitched for it')).toBe('general');
    expect(refusalField('to pick 5 stories, ask for at least 5 suggestions')).toBe('suggest');
    expect(validationField({ issues: [{ path: 'named.1', message: 'a named story is at least 3 characters' }] })).toEqual({ field: 'named', message: 'A named story is at least 3 characters.' });
    expect(validationField(null)).toBeNull();
  });
});

describe('picking the stories', () => {
  const picks = [pick('K5', { pinned: true, named: 1 }), pick('K3', { pinned: true, named: 3 }), pick('K1'), pick('K2'), pick('K4')];

  it('numbers them in the told order: the named first, then the picked as tapped; a tap picks while there is room, and unpicks', () => {
    let picked: string[] = [];
    picked = togglePick(picked, 'K2', 1);
    expect(picked).toEqual(['K2']);
    expect(togglePick(picked, 'K4', 1)).toEqual(['K2']);
    expect(pickNumber(picks, picked, 'K5')).toBe(1);
    expect(pickNumber(picks, picked, 'K3')).toBe(2);
    expect(pickNumber(picks, picked, 'K2')).toBe(3);
    expect(pickNumber(picks, picked, 'K1')).toBeNull();
    expect(togglePick(picked, 'K2', 1)).toEqual([]);
  });

  it('offers Start once the named and the picked make the count, at once when all were named, never while a named one waits, is looked for, more are found, or the channel is paused', () => {
    expect(startEnabled({ pinned: 2, picked: 1, count: 3, waiting: false, looking: 'Diocletian' })).toBe(false);
    expect(startHint({ pinned: 2, picked: 1, count: 3, waiting: false, looking: 'Diocletian' })).toBe('We are looking again for “Diocletian”: you can start once the look is done.');
    expect(startEnabled({ pinned: 2, picked: 1, count: 3, waiting: false, findingMore: true })).toBe(false);
    expect(startHint({ pinned: 2, picked: 1, count: 3, waiting: false, findingMore: true })).toBe("We're still finding more stories for this episode: pick once they are in");
    expect(startEnabled({ pinned: 2, picked: 1, count: 3, waiting: false, channelOff: { name: 'Say What?', status: 'PAUSED' } })).toBe(false);
    expect(startHint({ pinned: 2, picked: 1, count: 3, waiting: false, channelOff: { name: 'Say What?', status: 'PAUSED' } })).toBe('Say What? is paused: make it active again on its page to start this episode.');
    expect(startEnabled({ pinned: 2, picked: 1, count: 3, waiting: false })).toBe(true);
    expect(startEnabled({ pinned: 3, picked: 0, count: 3, waiting: false })).toBe(true);
    expect(startEnabled({ pinned: 2, picked: 0, count: 3, waiting: false })).toBe(false);
    expect(startEnabled({ pinned: 2, picked: 1, count: 3, waiting: true })).toBe(false);
    expect(startHint({ pinned: 1, picked: 0, count: 3, waiting: false })).toBe('Pick 2 more stories.');
    expect(startHint({ pinned: 2, picked: 0, count: 3, waiting: false })).toBe('Pick 1 more story.');
    expect(startHint({ pinned: 2, picked: 1, count: 3, waiting: false })).toBeNull();
    expect(startHint({ pinned: 2, picked: 0, count: 3, waiting: true })).toBe('Answer the story above first.');
    expect(placeYear(pick('K1'))).toBe('Hanoi, 1902');
    expect(placeYear(pick('K1', { place: '' }))).toBe('1902');
  });

  it("a paid choice says what it may spend; a story looked for again is not waiting for an answer; the cards' spoken names; a denial needs a reason", () => {
    expect(choiceCost(4.5)).toBe('May spend about $4.50');
    setDisplayCurrency({ currency: 'AUD', rate: 1.53 });
    expect(choiceCost(0.25)).toBe('May spend about $0.25 (about A$0.38)');
    expect(choiceCost(null)).toBeNull();
    const named = (status: 'PINNED' | 'MISSING' | 'LOOKING', looking = false) => ({ named: 1, line: PILOT[1]!, status, key: null, swapped: false, sentence: null, lookedAgain: status === 'LOOKING', looking });
    expect(waitingNamed({ named: [named('LOOKING', true)] })).toEqual([]);
    expect(lookingNamed({ named: [named('LOOKING', true)] })).toHaveLength(1);
    expect(waitingNamed({ named: [named('LOOKING', false), named('MISSING'), named('PINNED')] })).toHaveLength(2);
    expect(pickLabel('The Cobra Effect', 2, false)).toBe('The Cobra Effect, picked 2nd');
    expect(pickLabel('The Great Hanoi Rat Hunt', 1, true)).toBe('The Great Hanoi Rat Hunt, you asked for it, picked 1st');
    expect(pickLabel('The Tulip Crash', null, false)).toBe('The Tulip Crash, not picked');
    expect(denialProblem('no')).toBe('Say why in a few words (at least 10 characters): the next pitch learns from it.');
    expect(denialProblem('Too much about money')).toBeNull();
  });
});

describe('suggest more', () => {
  it('asks for 1 to 8 more, with a one-line note only when written', () => {
    expect(suggestMoreRequest(4, '')).toEqual({ count: 4 });
    expect(suggestMoreRequest(0, '  ')).toEqual({ count: 1 });
    expect(suggestMoreRequest(12, ' more from\nAsia ')).toEqual({ count: 8, note: 'more from Asia' });
    expect(suggestMoreRequest(3, 'x'.repeat(600)).note).toHaveLength(500);
  });

  it("shows the owner's ask being answered, else what was just asked for a short while, until a new story joins", () => {
    const at = 1_000_000;
    const pending = { askId: 'a1', jobId: null, status: 'ASKED' as const, count: 4, note: null, askedBy: 'owner', askedAt: '2026-12-05T00:00:00.000Z' };
    const none = { topUps: { pending: null, used: 0, left: 3, last: null } };
    expect(findingMoreCount({ topUps: { pending, used: 1, left: 2, last: null } }, null, at, 3)).toBe(4);
    expect(findingMoreCount(none, null, at, 3)).toBeNull();
    const asked = { n: 5, at, stories: 3 };
    expect(findingMoreCount(none, asked, at + 1_000, 3)).toBe(5);
    expect(findingMoreCount(none, asked, at + 1_000, 8)).toBeNull();
    expect(findingMoreCount(none, asked, at + JUST_ASKED_MS, 3)).toBeNull();
  });

  it('says how the last ask ended, and hides Suggest more once the asks are used or one is answered', () => {
    const t = (o: object) => ({ topUps: { pending: null, used: 1, left: 2, last: null, ...o } });
    expect(topUpEnded(t({ last: { askId: 'a', status: 'SUCCEEDED', added: 0, error: null } }))).toBe('That ask found no new stories.');
    expect(topUpEnded(t({ last: { askId: 'a', status: 'SUCCEEDED', added: 3, error: null } }))).toBe('That ask added 3 stories.');
    expect(topUpEnded(t({ last: { askId: 'a', status: 'FAILED', added: null, error: 'ProviderError' } }))).toBe('That ask stopped with an error. It does not count: you can ask again.');
    expect(topUpEnded(t({}))).toBeNull();
    expect(canSuggestMore(t({}))).toBe(true);
    expect(canSuggestMore(t({ left: 0 }))).toBe(false);
    expect(canSuggestMore(t({ pending: { askId: 'a', jobId: null, status: 'ASKED', count: 2, note: null, askedBy: 'o', askedAt: '' } }))).toBe(false);
    expect(canSuggestMore({ topUps: null })).toBe(false);
  });
});

// ── V4: the episode being made ───────────────────────────────────────────────

describe('episodeRefetchMs and boardRefetchMs (design §4.3)', () => {
  const page = (status: string, o: { running?: boolean; queued?: boolean; needs?: number } = {}) => ({ status, named: [], topUps: null, progress: { activity: { running: !!o.running, queued: !!o.queued }, needsYou: Array.from({ length: o.needs ?? 0 }) } });
  it('5 s while a job runs or waits to run; 30 s otherwise, also while only a card waits for the owner (KI-937); never once it ended', () => {
    expect(episodeRefetchMs(page('PRODUCING', { running: true }))).toBe(PROGRESS_FAST_MS);
    expect(episodeRefetchMs(page('PRODUCING', { queued: true }))).toBe(PROGRESS_FAST_MS);
    expect(episodeRefetchMs(page('NARRATING', { needs: 1 }))).toBe(PROGRESS_SLOW_MS);
    expect(episodeRefetchMs(page('NARRATING', { needs: 2, running: true }))).toBe(PROGRESS_FAST_MS);
    expect(episodeRefetchMs(page('NARRATING', { needs: 1, queued: true }))).toBe(PROGRESS_FAST_MS);
    expect(episodeRefetchMs(page('NARRATING'))).toBe(PROGRESS_SLOW_MS);
    for (const s of ['DENIED', 'REJECTED', 'CANCELLED', 'PUBLISHED']) expect(episodeRefetchMs(page(s, { running: true }))).toBe(false);
    expect(episodeRefetchMs(page('PITCHING'))).toBe(PROGRESS_FINDING_MS);
    expect(episodeRefetchMs(undefined)).toBe(PROGRESS_SLOW_MS);
  });
  it('the board reads fast while any open episode moves or asks', () => {
    expect(boardRefetchMs([page('PRODUCING'), page('NARRATING', { running: true })])).toBe(PROGRESS_FAST_MS);
    expect(boardRefetchMs([page('PRODUCING'), page('NARRATING', { needs: 1 })])).toBe(PROGRESS_FAST_MS);
    expect(boardRefetchMs([page('PRODUCING'), page('CANCELLED', { running: true })])).toBe(PROGRESS_SLOW_MS);
    expect(boardRefetchMs(undefined)).toBe(PROGRESS_SLOW_MS);
  });
});

describe('orderWidths', () => {
  it('each part as wide as its seconds, a short part never under the minimum, adding up to 100', () => {
    const w = orderWidths([20, 20, 300, 10, 300, 10, 300, 20]);
    expect(w.reduce((n, x) => n + x, 0)).toBeCloseTo(100, 6);
    expect(Math.min(...w)).toBeCloseTo(4, 6);
    expect(w[2]).toBeCloseTo(w[4]!, 6);
    expect(orderWidths([])).toEqual([]);
    expect(orderWidths([0, 0])).toEqual([50, 50]);
  });
});

describe('runtimeScale', () => {
  it('puts the window and the markers on one scale with room either side', () => {
    const s = runtimeScale({ minSec: 900, maxSec: 1290 }, [1060, 1400]);
    expect(s.window.left).toBeGreaterThan(0);
    expect(s.window.left + s.window.width).toBeLessThan(s.marks[1]!);
    expect(s.marks[1]).toBeLessThan(100);
    expect(s.marks[0]).toBeGreaterThan(s.window.left);
  });
});

describe('captionsVtt', () => {
  it('cuts each part into short cues, never across parts, moved by where the narration starts', () => {
    const vtt = captionsVtt(
      [
        {
          text: 'In 1902 Hanoi paid. Rats',
          words: [
            { word: 'In', startMs: 0, endMs: 200 },
            { word: '1902', startMs: 200, endMs: 800 },
            { word: 'Hanoi', startMs: 800, endMs: 1200 },
            { word: 'paid', startMs: 1200, endMs: 1500 },
            { word: 'Rats', startMs: 1600, endMs: 1900 },
          ],
        },
        { text: 'Then', words: [{ word: 'Then', startMs: 2500, endMs: 2800 }] },
      ],
      400,
    );
    const at = 'line:71% position:50% size:50% align:center';
    expect(vtt).toBe(
      [
        'WEBVTT',
        `00:00:00.400 --> 00:00:01.900 ${at}\nIn 1902 Hanoi paid.`,
        `00:00:02.000 --> 00:00:02.300 ${at}\nRats`,
        `00:00:02.900 --> 00:00:03.200 ${at}\nThen\n`,
      ].join('\n\n'),
    );
    expect(captionsVtt([{ text: '', words: [] }], 0)).toBeNull();
  });

  /** The text of each cue: its lines after the times. */
  const cueTexts = (vtt: string | null) => (vtt ?? '').trim().split('\n\n').slice(1).map((c) => c.split('\n').slice(1).join(' '));
  const part = (text: string, said: string) => ({ text, words: said.split(' ').map((word, i) => ({ word, startMs: i * 300, endMs: i * 300 + 250 })) });

  it('says the words as the script writes them: the voice times them with no marks (KI-988)', () => {
    const said = 'At 7 15 a.m the guards left No police helicopter will follow it Rats bulbs all of it was gone within the hour';
    const text = 'At 7:15 a.m. the guards left. No police helicopter will follow it. Rats & bulbs <all of it> was gone within the hour.';
    const cues = cueTexts(captionsVtt([part(text, said)], 0));
    expect(cues.slice(0, 2)).toEqual(['At 7:15 a.m. the guards left.', 'No police helicopter will follow it.']);
    // Each sentence begins a cue, none is wider than before, and a mark that WebVTT reads as a tag is escaped.
    expect(cues[2]).toMatch(/^Rats &amp; bulbs &lt;all of it&gt;/);
    for (const c of cues) expect(c.replace(/&\w+;/g, '&').length, c).toBeLessThanOrEqual(42);
  });
});

describe('a video that is open while the page is read again (KI-988)', () => {
  const captions = { timelineUrl: '/api/voice/assemblies/V1/timeline', narrationOffsetMs: 400 };
  const full = { url: '/api/media/render-1', captions };
  const copy = { url: '/api/media/copy-1', fullUrl: '/api/media/render-1', captions: null };
  const started = { of: '/api/media/render-1', video: full, key: 'blob:1' };

  it.each([
    ['not started: the newest is shown', null, copy, null],
    ['started, and its lighter copy is ready: goes on with the file it started', started, copy, started],
    ['started, and read again as it was', started, { ...full }, started],
    ['started before its captions were read: they are laid over it', { ...started, video: { ...full, captions: null } }, full, started],
    ['started on the copy, and the copy is gone', { ...started, video: copy, key: 'none' }, full, { ...started, video: copy, key: 'none' }],
    ['another render of the story: shown at once', started, { url: '/api/media/render-2', captions }, null],
    ['a copy of another render: shown at once', started, { url: '/api/media/copy-2', fullUrl: '/api/media/render-2', captions: null }, null],
  ])('%s', (_, was, video, kept) => {
    expect(keptVideo(was, video)).toEqual(kept);
  });

  const html = (video: Parameters<typeof StoryPlayer>[0]['video']) =>
    renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(StoryPlayer, { video, className: 'aspect-video' })));

  it('says a lighter copy is one, with the way to the full video, and nothing of the kind under a full one', () => {
    const out = html(copy);
    expect(out).toContain('src="/api/media/copy-1"');
    expect(out).toContain('A lighter copy for watching. The episode is made from the full-quality video.');
    expect(out).toMatch(/<a href="\/api\/media\/render-1"[^>]*>Watch the full-quality video<\/a>/);
    expect(out).not.toContain('<track');
    const plain = html(full);
    expect(plain).toContain('src="/api/media/render-1"');
    expect(plain).not.toContain('lighter copy');
    expect(plain).not.toContain('<a ');
  });
});

describe('the card: a story’s cells and what waits for the owner', () => {
  it('cells: the done steps, the one it is at as it stands, then the rest', () => {
    expect(storyCells({ done: 3, total: 7, state: 'WAIT' })).toEqual(['DONE', 'DONE', 'DONE', 'WAIT', 'TODO', 'TODO', 'TODO']);
    expect(storyCells({ done: 7, total: 7, state: 'DONE' })).toEqual(Array(7).fill('DONE'));
  });
  it('lists the hold by its sentence and every other card by its title, never a gate the now line already says, three at most', () => {
    const n = (kind: 'GATE_1' | 'HOLD' | 'NAMES' | 'STORY' | 'GATE_2', title: string, detail: string | null = null) => ({ kind, title, detail });
    expect(cardNeeds([n('GATE_2', 'Watch'), n('HOLD', 'The episode is on hold', 'Replace it or decide.'), n('NAMES', 'Check 2 names')])).toEqual({ lines: ['Replace it or decide.', 'Check 2 names'], more: 0 });
    expect(cardNeeds([n('NAMES', 'a'), n('NAMES', 'b'), n('STORY', 'c'), n('STORY', 'd'), n('STORY', 'e')])).toEqual({ lines: ['a', 'b', 'c'], more: 2 });
  });
  it('lists the stories waiting for their owner’s step at L0 by their titles (KI-656)', () => {
    const step = (title: string) => ({ kind: 'STEP' as const, title, detail: null });
    expect(cardNeeds([step('“The Edict”: approve its script'), step('“The Tulip Crash”: have it voiced')])).toEqual({ lines: ['“The Edict”: approve its script', '“The Tulip Crash”: have it voiced'], more: 0 });
  });
});

describe('Needs you on the episode page (KI-656)', () => {
  /** The stack as the server would draw it: no queries run, no effects. */
  const stack = (needsYou: EpisodeNeedView[]) =>
    renderToStaticMarkup(createElement(MemoryRouter, null, createElement(NeedsYouStack, { e: { id: 'e1', status: 'SCRIPTING', openHold: null, progress: { needsYou } } as unknown as EpisodePageView })));

  it('a story’s step at L0 is a card with its title and one big link to the page and tab where it is done', () => {
    const html = stack([
      { kind: 'STEP', title: '“The Edict”: approve its script', detail: null, story: 1, href: '/projects/p1/script', action: 'Open the script', since: null },
      { kind: 'STEP', title: '“The Tulip Crash”: have it voiced', detail: null, story: 2, href: '/projects/p2/voice?tab=generate&scope=full', action: 'Open the narration', since: null },
    ]);
    expect(html).toContain('Needs you (2)');
    expect(html.match(/data-need="STEP"/g)).toHaveLength(2);
    expect(html).toContain('“The Edict”: approve its script');
    const links = [...html.matchAll(/<a ([^>]*)>([^<]+)<\/a>/g)].map((m) => [/href="([^"]+)"/.exec(m[1]!)?.[1], m[2], /class="[^"]*\bmin-h-11\b/.test(m[1]!)]);
    expect(links).toEqual([
      ['/projects/p1/script', 'Open the script', true],
      ['/projects/p2/voice?tab=generate&amp;scope=full', 'Open the narration', true],
    ]);
  });
});
