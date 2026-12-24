import { describe, expect, it } from 'vitest';
import { filmThumbnailWords, initialPrivacy } from './publish-plan.ts';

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

describe('a film that is out without its thumbnail (KI-930)', () => {
  // The note as the Publisher writes it: why, in its own words, then what the platform answered.
  const out = { status: 'PUBLISHED', thumbnailSet: false, error: 'the thumbnail could not be set (the platform refused it: 403 {"error":{"code":403,"errors":[{"reason":"forbidden"}]}})' };

  it('says so in one plain sentence with what to do, and why for the folded details, in the words an episode’s page uses', () => {
    const words = filmThumbnailWords(out)!;
    expect(words.sentence).toBe('Out on YouTube, but its thumbnail was not set. Set it in YouTube Studio.');
    expect(words.note).toMatch(/^YouTube did not allow a custom thumbnail for this account\./);
    // The note is put in the owner's words: what the platform said (its code, its JSON) is not shown.
    expect(words.note).not.toMatch(/403|forbidden|[{}"]|refused it/);
    expect(filmThumbnailWords({ ...out, error: 'the thumbnail could not be set (something new)' })!.note).toMatch(/^The thumbnail could not be sent to YouTube/);
  });

  it('says nothing while it is not out, when the thumbnail is on, and when none was drawn (no note: nothing failed)', () => {
    expect(filmThumbnailWords({ ...out, status: 'WAITING' })).toBeNull();
    expect(filmThumbnailWords({ ...out, status: 'FAILED' })).toBeNull();
    expect(filmThumbnailWords({ ...out, thumbnailSet: true, error: null })).toBeNull();
    expect(filmThumbnailWords({ ...out, error: null })).toBeNull();
    expect(filmThumbnailWords({ ...out, error: '  ' })).toBeNull();
    expect(filmThumbnailWords(null)).toBeNull();
    expect(filmThumbnailWords(undefined)).toBeNull();
  });
});
