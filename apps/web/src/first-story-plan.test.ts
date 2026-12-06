import { describe, expect, it } from 'vitest';
import { FIRST_STORY_WORDS as W, cents, changeProblem, fill, firstStoryRefetchMs, otherStories, playable, sampleLimit, spokenTime, termCostLine, verdictWords } from './first-story-plan.ts';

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

  it('says what a name costs to hear, that a stand-in is MOCK and free, or why none can be played', () => {
    expect(termCostLine({ aboutUsd: 0.02, voice: 'Narrator', mock: false })).toBe('Each costs at most about 2¢ to hear, in the channel’s voice (Narrator), once: played again, it is free.');
    expect(termCostLine({ aboutUsd: 0, voice: 'Narrator', mock: true })).toBe(W.terms.costMock);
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
    expect(all).not.toMatch(/\b(SCRIPT_APPROVED|SCRIPTING|COMMISSIONING|PRODUCING|Gate [12]|hold|escalat|Director|Autopilot)\b/i);
  });
});
