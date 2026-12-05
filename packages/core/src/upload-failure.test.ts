import { describe, expect, it } from 'vitest';
import { UPLOAD_FAILURE_WORDS, uploadFailureDetails } from './episode-final.ts';

const KEPT = 'What the platform said is kept with the episode’s record, for whoever looks into it.';
const said = (key: (typeof UPLOAD_FAILURE_WORDS.rules)[number]['key']) => `${UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === key)!.words} ${KEPT}`;

/** Errors as the Publisher and the platform client store them on a failed publication. */
const STORED: [string, Parameters<typeof said>[0]][] = [
  ['The upload was interrupted: the server stopped or restarted while it ran, and nothing was heard from it for over 30 minutes. The platform may already hold a copy of this video: look at the channel. Once it holds no copy (or you removed it), approve the episode again and confirm that the channel holds no copy of it (checkedNoCopy)', 'copy'],
  ['the whole video was sent, and no answer named a video. The platform may already hold a copy of this video: look at the channel.', 'copy'],
  ['The video was uploaded, and its id could not be saved (connection reset): the platform holds it as abc123 (https://example.test/watch?v=abc123). Look at it: keep that video, or remove it', 'unsaved'],
  ['The upload went through after its publication was failed (refused): the platform holds the video as abc123 (https://example.test/watch?v=abc123)', 'unsaved'],
  ['the sign-in no longer works ({"error":"invalid_grant","error_description":"Token has been expired or revoked."}): reconnect the channel', 'signIn'],
  ['the channel is not connected to its publishing account any more: connect it on the channel page, then approve the episode again', 'signIn'],
  ['the channel is now connected to another account ("The new account") than the one this episode was approved for ("Say What?"): approve the episode again to publish it there', 'otherAccount'],
  ['Publishing is not set up on this server', 'notSetUp'],
  ['the account\'s upload limit for now ({"error":{"errors":[{"reason":"uploadLimitExceeded"}]}})', 'limit'],
  ['the platform refused it: 403 {"error":{"code":403,"errors":[{"reason":"forbidden","message":"Forbidden"}]}}', 'refused'],
  ['the platform answered 503 (<html>Service Unavailable</html>)', 'busy'],
  ['Withdrawn before it was uploaded: the owner stopped the episode', 'withdrawn'],
  ["the master's stored file is not the file Gate 2 approved (its checksum differs): nothing is sent: an episode is uploaded only as its cut approved at Gate 2", 'mismatch'],
  ['cut v1 has no Gate 2 approval: an episode is uploaded only as its cut approved at Gate 2', 'mismatch'],
];

describe("Gate 2's failed upload, in plain words (KI-383)", () => {
  it('says each stored failure as the owner reads it, and where its text is kept', () => {
    for (const [error, key] of STORED) expect(uploadFailureDetails(error), error).toBe(said(key));
  });

  it('never shows the stored text: no status codes, payloads, ids, links or field names', () => {
    for (const [error] of STORED) {
      const out = uploadFailureDetails(error);
      expect(out, error).not.toMatch(/\d{3}|[{}"]|https?:|checkedNoCopy|invalid_grant|abc123|Gate 2|\bv\d+\b/);
    }
  });

  it('says something plain for a failure it does not know, and nothing about a record that has none', () => {
    expect(uploadFailureDetails('TypeError: Cannot read properties of undefined (reading "id")')).toBe(`Something went wrong while it was uploading. ${KEPT}`);
    expect(uploadFailureDetails(null)).toBe('Something went wrong while it was uploading.');
  });
});
