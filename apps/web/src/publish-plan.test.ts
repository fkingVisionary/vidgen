import { describe, expect, it } from 'vitest';
import { initialPrivacy } from './publish-plan.ts';

describe('the privacy Gate 2 offers first', () => {
  it("is the channel's default", () => {
    expect(initialPrivacy('public')).toEqual({ privacy: 'public', note: null });
    expect(initialPrivacy('unlisted')).toEqual({ privacy: 'unlisted', note: null });
    expect(initialPrivacy('private')).toEqual({ privacy: 'private', note: null });
  });

  it('is private, saying why, when the default cannot be read or is not given', () => {
    for (const unknown of [null, undefined]) {
      const offered = initialPrivacy(unknown);
      expect(offered.privacy).toBe('private');
      expect(offered.note).toMatch(/could not be read/);
    }
  });
});
