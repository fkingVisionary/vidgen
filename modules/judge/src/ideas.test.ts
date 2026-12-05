import { EraPolicy, HISTORY_ECONOMICS_PROFILE, ideaScore } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { IDEAS_ERA_PROMPT_VERSION, IDEAS_PROMPT_VERSION, ideasPrompt, ideasSystemPrompt, repeats } from './ideas.ts';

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

describe("the Ideas agent and the channel's era policy (ERA-1)", () => {
  const withEra = (era: unknown) => ({ ...HISTORY_ECONOMICS_PROFILE, editorial: { ...HISTORY_ECONOMICS_PROFILE.editorial, commissioning: { ...HISTORY_ECONOMICS_PROFILE.editorial.commissioning, era: EraPolicy.parse(era) } } });

  it('without one: word for word as before', () => {
    expect(ideasSystemPrompt(HISTORY_ECONOMICS_PROFILE)).toBe(ideasSystemPrompt());
    expect(ideasSystemPrompt()).toContain('Enough documented history to tell it honestly');
    expect(ideasSystemPrompt()).not.toContain('The channel tells');
  });

  it("each mode: the channel's times and the same evidence; a modern or mixed channel's record is not only a historian's", () => {
    const year = new Date().getUTCFullYear();
    const historic = ideasSystemPrompt(withEra({ mix: 'historic', years: { from: null, to: 1899 } }));
    expect(historic).toContain('- The channel tells historic stories only, up to 1899: every idea from those times. A recent story needs the same evidence as an old one');
    expect(historic).toContain('Enough documented history to tell it honestly');
    const modern = ideasSystemPrompt(withEra({ mix: 'modern' }));
    expect(modern).toContain(`- The channel tells modern stories only, from ${year - 50} to today, very recent ones included: every idea from those times.`);
    expect(modern).toContain('Enough documented record to tell it honestly at the channel\'s length: primary records, solid scholarship, reporting by a named outlet on a stated date.');
    expect(ideasSystemPrompt(withEra({ mix: 'mixed' }))).toContain('- The channel tells modern and historic stories alike: every idea from those times.');
    expect(IDEAS_ERA_PROMPT_VERSION).not.toBe(IDEAS_PROMPT_VERSION);
  });
});
