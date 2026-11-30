import { ChannelStyleGuideContent, MusicToneProfile, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { GuideRuleConflictError, guideContent, ruleIdFor, tonesAllowed, trackEligible, withRule } from './guide.ts';

const AT = '2026-11-30T00:00:00.000Z';
const guide = historyEconomicsGuide(AT);

describe('style guide content', () => {
  it('reads a stored version strictly and names it when it cannot', () => {
    const row = { ...guide, version: 3 };
    expect(guideContent(row)).toEqual(guide);
    expect(() => guideContent({ ...row, musicTone: { allowedTones: [] } })).toThrow(/Style guide v3/);
  });

  it('defaults the music levels and pacing to the R4 / R6 numbers', () => {
    const p = MusicToneProfile.parse({ allowedTones: ['serious'], bannedTones: [] });
    expect(p).toMatchObject({ underSpeechDbBelowVoice: 20, betweenSpeechDbBelowVoice: 8, wallToWall: false });
    expect(guide.pacing.maxStaticHoldMs).toBe(3000);
  });

  it('refuses a tone both allowed and banned', () => {
    expect(MusicToneProfile.safeParse({ allowedTones: ['serious', 'playful'], bannedTones: ['playful'] }).success).toBe(false);
  });

  it('adds a rule as new content, with an id made from its text', () => {
    const { content, rule } = withRule(guide, { area: 'pacing', text: 'Never hold a static frame over 3 s.', source: 'review-note' }, new Date(AT));
    expect(rule.id).toBe('pacing-never-hold-a-static-frame-over');
    expect(content.rules).toHaveLength(guide.rules.length + 1);
    expect(guide.rules).toHaveLength(2); // the old content is untouched
    expect(ChannelStyleGuideContent.parse(content)).toEqual(content);
    expect(() => withRule(content, { id: rule.id, area: 'pacing', text: 'again', source: 'manual' }, new Date(AT))).toThrow(GuideRuleConflictError);
    expect(ruleIdFor('pacing', 'Never hold a static frame over 3 s.', [rule.id])).toBe(`${rule.id}-2`);
  });

  it('decides tone eligibility from the profile', () => {
    const p = guide.musicTone;
    expect(tonesAllowed(p, ['serious', 'curious'])).toBe(true);
    expect(tonesAllowed(p, ['wonder', 'playful'])).toBe(false); // one banned tone is enough
    expect(tonesAllowed(p, ['uplifting'])).toBe(false); // nothing allowed
    const track = { enabled: true, claimStatus: 'NONE', tones: ['dramatic', 'tense'] as const };
    expect(trackEligible({ ...track, tones: [...track.tones] }, p)).toBe(true);
    expect(trackEligible({ ...track, tones: [...track.tones] }, p, 'tense')).toBe(true);
    expect(trackEligible({ ...track, tones: [...track.tones] }, p, 'wonder')).toBe(false);
    expect(trackEligible({ ...track, tones: [...track.tones], claimStatus: 'CLAIMED' }, p)).toBe(false);
    expect(trackEligible({ ...track, tones: [...track.tones], enabled: false }, p)).toBe(false);
  });
});
