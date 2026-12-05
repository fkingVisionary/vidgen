import { describe, expect, it } from 'vitest';
import { SHEET_WORDS, chosenIdea, freshCostWords, ideaOption, ideasRow, pitchRequest, emptyDraft } from './episode-plan.ts';

/** The New video sheet's topic ideas (TOPICS-1): the dropdown's choice, what the row shows, and the cost words. */

const IDEAS = ['Fixes that made things worse', 'Hoaxes that fooled the world', 'Lost ships found long after'];

describe('the dropdown', () => {
  it('shows as chosen the idea the topic field holds word for word, else "Pick a topic…"', () => {
    expect(chosenIdea(IDEAS, 'Hoaxes that fooled the world')).toBe('Hoaxes that fooled the world');
    expect(chosenIdea(IDEAS, '  Hoaxes that fooled the world ')).toBe('Hoaxes that fooled the world');
    // The owner edited it: their own topic now, the dropdown back to its prompt.
    expect(chosenIdea(IDEAS, 'Hoaxes that fooled Europe')).toBe('');
    expect(chosenIdea(IDEAS, '')).toBe('');
    expect(chosenIdea([], 'Hoaxes that fooled the world')).toBe('');
    expect(SHEET_WORDS.pickTopic).toBe('Pick a topic…');
  });

  it('shows each idea with its era span beside it for a channel with an era policy (ERA-1), the topic alone otherwise', () => {
    const eras = { [IDEAS[0]!]: '2010s', [IDEAS[1]!]: '301 AD and 2008', [IDEAS[2]!]: ' ' };
    expect(ideaOption(IDEAS[0]!, eras)).toBe('Fixes that made things worse · 2010s');
    expect(ideaOption(IDEAS[1]!, eras)).toBe('Hoaxes that fooled the world · 301 AD and 2008');
    // No era for it (blank, missing) or no era policy at all: the topic as before, word for word.
    expect(ideaOption(IDEAS[2]!, eras)).toBe(IDEAS[2]);
    expect(ideaOption('Lost cities', eras)).toBe('Lost cities');
    expect(ideaOption(IDEAS[0]!, undefined)).toBe(IDEAS[0]);
    // The value picked is the topic alone: the field and the request never carry the era.
    expect(chosenIdea(IDEAS, IDEAS[1]!)).toBe(IDEAS[1]);
  });

  it('a picked idea is sent as the topic, as the owner typed it would be (nothing else changes)', () => {
    expect(pitchRequest({ ...emptyDraft(3), topic: IDEAS[0]! })).toEqual({ stories: 3, suggest: 8, topic: IDEAS[0] });
  });
});

describe('the row', () => {
  const v = (o: { topics?: string[]; making?: boolean; failed?: boolean } = {}) => ({ topics: [], making: false, failed: false, ...o });
  const idle = { freshPending: false, freshFailed: false };

  it('the first set being made: "Getting topic ideas…", no list, no Fresh ideas', () => {
    expect(ideasRow(v({ making: true }), idle)).toEqual({ list: false, making: true, failed: false, fresh: 'hidden' });
  });

  it('ideas to pick: the list and Fresh ideas; while a set is made (a refill, or the owner tap) Fresh ideas waits', () => {
    expect(ideasRow(v({ topics: IDEAS }), idle)).toEqual({ list: true, making: false, failed: false, fresh: 'offered' });
    expect(ideasRow(v({ topics: IDEAS, making: true }), idle)).toEqual({ list: true, making: false, failed: false, fresh: 'busy' });
    expect(ideasRow(v({ topics: IDEAS }), { freshPending: true, freshFailed: false })).toMatchObject({ list: true, fresh: 'busy' });
  });

  it('none could be made: the failure line (and Fresh ideas to try again); a failed tap keeps the list and says so', () => {
    expect(ideasRow(v({ failed: true }), idle)).toEqual({ list: false, making: false, failed: true, fresh: 'offered' });
    expect(ideasRow(v({ topics: IDEAS, failed: true }), idle)).toMatchObject({ list: true, failed: false });
    expect(ideasRow(v({ topics: IDEAS }), { freshPending: false, freshFailed: true })).toMatchObject({ list: true, failed: true, fresh: 'offered' });
    expect(SHEET_WORDS.ideasFailed).toBe("Couldn't get topic ideas just now. Type your own, or leave it empty.");
  });
});

describe('the cost of Fresh ideas', () => {
  it('in plain words, from the price table only: never for MOCK, never when unpriced or nothing', () => {
    expect(freshCostWords(0.018, false)).toBe('about 2¢');
    expect(freshCostWords(0.0104, false)).toBe('about 1¢');
    expect(freshCostWords(0.003, false)).toBe('less than 1¢');
    expect(freshCostWords(1.204, false)).toBe('about $1.20');
    expect(freshCostWords(0.018, true)).toBeNull();
    expect(freshCostWords(0, false)).toBeNull();
    expect(freshCostWords(null, false)).toBeNull();
  });
});
