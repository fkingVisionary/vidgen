import { ideaScore } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { ideasPrompt, repeats } from './ideas.ts';

describe('the Ideas agent', () => {
  it('drops an idea that repeats the channel history, keeps a new angle', () => {
    expect(repeats('When Holland Banned the Coffee', ['When Holland banned coffee'])).toBe('When Holland banned coffee');
    expect(repeats('Tulip Mania: How It Crashed', ['Tulip Mania'])).toBe('Tulip Mania');
    // Same subject, another angle: code leaves it (the agent is told the history and judges subjects itself).
    expect(repeats('The Tulip Crash of 1637', ['Tulip Mania: The Opening'])).toBeNull();
    expect(repeats('The Mississippi Bubble', ['The South Sea Bubble'])).toBeNull();
  });

  it('weights interest, evidence, fit and novelty', () => {
    expect(ideaScore({ interest: 10, evidence: 0, fit: 0, novelty: 0 })).toBe(3.5);
    expect(ideaScore({ interest: 8, evidence: 8, fit: 8, novelty: 8 })).toBe(8);
  });

  it('shows the agent every denial with its reason, the approvals and what is waiting', () => {
    const p = ideasPrompt({
      channel: { name: 'History & Economics', niche: 'economic history' },
      style: { label: 'Animated explainer', summary: 'a comedic cut-out cartoon explainer' },
      minutes: { min: 8, max: 12 },
      rules: ['Never mock real victims.'],
      count: 5,
      history: [
        { title: 'The Coffee Ban', status: 'DENIED', reason: 'too small' },
        { title: 'The Mississippi Bubble', status: 'STARTED', reason: null },
        { title: 'The Great Stink', status: 'PITCHED', reason: null },
      ],
      made: ['Tulip Mania'],
    });
    expect(p).toMatch(/IDEAS THE OWNER DENIED[^\n]*\n- The Coffee Ban — reason: too small/);
    expect(p).toMatch(/IDEAS THE OWNER APPROVED[^\n]*\n- The Mississippi Bubble/);
    expect(p).toMatch(/ALREADY WAITING[^\n]*\n- The Great Stink/);
    expect(p).toMatch(/VIDEOS THE CHANNEL HAS MADE[^\n]*\n- Tulip Mania/);
    expect(p).toMatch(/SCRIPT STYLE: Animated explainer/);
    expect(p).toMatch(/Pitch 5 new ideas/);
  });
});
