import type { EpisodePickView } from '@docengine/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  barWords,
  choiceLabel,
  denialProblem,
  emptyDraft,
  minutesWords,
  namedLines,
  pickNumber,
  pitchProblems,
  pitchRequest,
  placeYear,
  plainRefusal,
  prefillFrom,
  refusalField,
  startEnabled,
  startHint,
  togglePick,
  validationField,
} from './episode-plan.ts';
import { setDisplayCurrency } from './format.ts';

afterEach(() => setDisplayCurrency(null));

const PILOT = ['Hanoi rat bounty, 1902', "Diocletian's price edict, 301 AD", 'Kipper- und Wipperzeit, 1620s'];
const WINDOW_3 = { min: 15, max: 21.5 };
const pick = (key: string, o: Partial<EpisodePickView> = {}): EpisodePickView => ({ key, title: key, hook: 'A hook.', place: 'Hanoi', year: '1902', rank: 1, status: 'PITCHED', named: null, pinned: false, ...o });

describe('step one: the request', () => {
  it('reads the named stories one per line, and sends only what was filled in', () => {
    expect(namedLines(`  ${PILOT[0]}\n\n${PILOT[1]}\r\n\t${PILOT[2]}  \n`)).toEqual(PILOT);
    expect(pitchRequest(emptyDraft(3))).toEqual({ stories: 3 });
    expect(pitchRequest({ ...emptyDraft(3), topic: ' Fixes that backfired ', named: PILOT.join('\n'), brief: 'Keep it light, please.', minMinutes: '16', maxMinutes: '20' })).toEqual({
      stories: 3,
      topic: 'Fixes that backfired',
      named: PILOT,
      brief: 'Keep it light, please.',
      runtimeMinutes: { min: 16, max: 20 },
    });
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

  it('fills step one again from an episode turned down', () => {
    const named = PILOT.map((line, i) => ({ named: i + 1, line, status: 'PINNED' as const, key: `K${i + 1}`, swapped: false, sentence: null, lookedAgain: false }));
    expect(prefillFrom({ storiesTarget: 3, topic: 'Fixes that backfired', brief: null, named, runtimeMinutes: WINDOW_3 }, WINDOW_3)).toEqual({ stories: 3, minMinutes: '', maxMinutes: '', topic: 'Fixes that backfired', named: PILOT.join('\n'), brief: '' });
    expect(prefillFrom({ storiesTarget: 3, topic: null, brief: 'Keep it light, please.', named: [], runtimeMinutes: { min: 16, max: 20 } }, WINDOW_3)).toMatchObject({ minMinutes: '16', maxMinutes: '20', brief: 'Keep it light, please.' });
  });
});

describe('the bottom bar', () => {
  it('says the stories, the length and what it costs at most, in the owner\'s currency beside it', () => {
    expect(minutesWords(WINDOW_3)).toBe('about 15–21 min');
    expect(minutesWords({ min: 18, max: 18 })).toBe('about 18 min');
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66 })).toEqual({ what: '3 stories · about 15–21 min', cost: 'Costs at most $66' });
    setDisplayCurrency({ currency: 'AUD', rate: 1.45 });
    expect(barWords({ stories: 3, window: WINDOW_3, capUsd: 66 }).cost).toBe('Costs at most $66 (about A$96)');
    expect(barWords({ stories: null, window: { min: 12, max: 15 }, capUsd: 15.5 })).toEqual({ what: '1 film · about 12–15 min', cost: 'Costs at most $15.50 (about A$22)' });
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

  it('offers Start once the named and the picked make the count, at once when all were named, never while a named one waits', () => {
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

  it('a hold\'s choices keep their words, without candidate keys; a denial needs a reason', () => {
    expect(choiceLabel({ label: `Swap in K2 "The Mississippi Bubble" for "${PILOT[1]}"` })).toBe(`Swap in "The Mississippi Bubble" for "${PILOT[1]}"`);
    expect(choiceLabel({ label: `Keep looking for "${PILOT[1]}" (one more pitch call)` })).toBe(`Keep looking for "${PILOT[1]}" (one more pitch call)`);
    expect(denialProblem('no')).toBe('Say why in a few words (at least 10 characters): the next pitch learns from it.');
    expect(denialProblem('Too much about money')).toBeNull();
  });
});
