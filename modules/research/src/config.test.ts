import { HISTORY_ECONOMICS_PROFILE } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_FOCUS_AREAS } from './config.ts';

describe('research focus areas', () => {
  it('are the default channel profile\'s, word for word what the research plan always covered', () => {
    expect(DEFAULT_FOCUS_AREAS).toBe(HISTORY_ECONOMICS_PROFILE.editorial.researchFocusAreas);
    expect(DEFAULT_FOCUS_AREAS).toEqual([
      'What actually happened, separated from later retellings',
      'Chronology: a dated sequence of events, with uncertain dates flagged',
      'The thing being traded or valued: what it was, why it was valued, supply and rarity',
      'Economic and social context of the place and period',
      'Participants: who took part, their social background, the scale of participation',
      'Mechanisms: how trading actually worked (venues, contracts, credit, settlement)',
      'Price and quantitative evidence, and where each famous number comes from',
      'The best-known stories and anecdotes: their origin and reliability',
      'The turning point or collapse: what happened, when, and why',
      'Consequences: what changed, what did not, short and long term',
      'Interpretation: what historians and economists dispute; whether common labels (e.g. "bubble", "mania") are deserved',
      'The later narrative: how the story was retold, how myths formed, and claims of modern relevance',
    ]);
  });
});
