import { describe, expect, it } from 'vitest';
import { EPISODE_FINAL_WORDS, THUMBNAIL_FAILURE_WORDS, UPLOAD_FAILURE_WORDS, UPLOAD_WAIT_WORDS, aboutIn, thumbnailFailureDetails, uploadFailureDetails, uploadWaitWords } from './episode-final.ts';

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
  // KI-989: the studio's own key was refused. The platform client says it as it says every 401.
  ['the sign-in no longer works ({"error":"invalid_client","error_description":"Unauthorized"}): reconnect the channel', 'studioKey'],
  ['the sign-in no longer works ({"error":"deleted_client","error_description":"The OAuth client was deleted."}): reconnect the channel', 'studioKey'],
  // Review: the sign-in was given to another key than the studio's of now. Here connecting again is what helps.
  ['the sign-in no longer works ({"error":"unauthorized_client"}): reconnect the channel', 'keyChanged'],
  ['the channel is now connected to another account ("The new account") than the one this episode was approved for ("Say What?"): approve the episode again to publish it there', 'otherAccount'],
  ['Publishing is not set up on this server', 'notSetUp'],
  // KI-919: the stored sign-in can no longer be decrypted.
  ["The YouTube connection can no longer be read (the studio's password or key changed). Reconnect the channel, then approve again.", 'signIn'],
  // The same as the Publisher says it now: when the wait for it is over, or it became unreadable after the claim.
  ['The saved YouTube sign-in can no longer be read, so nothing was sent. Connect YouTube again on the channel page, then approve the video again.', 'signIn'],
  // KI-110: the last of its tries was interrupted while the video was only being fetched.
  ['The upload was tried several times without getting through. At the last try the server restarted while the video was still being fetched, and nothing was sent to YouTube. Approve it again to try once more.', 'interrupted'],
  // KI-930: text the platform would refuse, refused before anything is sent (an episode's, and a title of any video).
  ['The description is longer than YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again, with a description that fits.', 'description'],
  ['The title has nothing in it that YouTube can show, so nothing was sent. Write another title, then approve it again.', 'title'],
  // Review: a title over the platform's limit, refused before anything is sent (it was cut as it was sent).
  ['The title is longer than the hundred characters YouTube allows, so nothing was sent. Send the title and thumbnail back with “Not this one”: they are made again.', 'titleLong'],
  // KI-922: a film's upload whose answer was lost.
  ['the whole video was sent, and the platform\'s answer was lost (fetch failed). The platform may already hold a copy of this video: look at the channel in YouTube Studio. Once it holds no copy (or you removed it), approve the video again', 'copy'],
  ['the account\'s upload limit for now ({"error":{"errors":[{"reason":"uploadLimitExceeded"}]}})', 'limit'],
  ['the platform refused it: 403 {"error":{"code":403,"errors":[{"reason":"forbidden","message":"Forbidden"}]}}', 'refused'],
  ['the platform answered 503 (<html>Service Unavailable</html>)', 'busy'],
  // KI-989: no answer at all, twelve times (it read "Something went wrong while it was uploading").
  ['YouTube could not be reached (fetch failed)', 'busy'],
  ['Withdrawn before it was uploaded: the owner stopped the episode', 'withdrawn'],
  ["the master's stored file is not the file Gate 2 approved (its checksum differs): nothing is sent: an episode is uploaded only as its cut approved at Gate 2", 'mismatch'],
  ['cut v1 has no Gate 2 approval: an episode is uploaded only as its cut approved at Gate 2', 'mismatch'],
];

describe("Gate 2's failed upload, in plain words (KI-383)", () => {
  it('says each stored failure as the owner reads it, and where its text is kept', () => {
    for (const [error, key] of STORED) expect(uploadFailureDetails(error), error).toBe(said(key));
  });

  it('says that connecting the channel again helps where it does, and does not where it does not (KI-989, review)', () => {
    const refused = (error: string) => [
      uploadFailureDetails(`the sign-in no longer works ({"error":"${error}"}): reconnect the channel`),
      thumbnailFailureDetails(`the thumbnail could not be set (the sign-in no longer works ({"error":"${error}"}): reconnect the channel)`),
    ];
    for (const error of ['invalid_client', 'disabled_client', 'deleted_client']) for (const out of refused(error)) expect(out, error).toMatch(/connecting the channel again does not help/);
    for (const error of ['unauthorized_client', 'invalid_grant']) {
      for (const out of refused(error)) {
        expect(out, error).toMatch(/[Cc]onnect (?:the channel|it) again on (?:its|the channel’s) page/);
        expect(out, error).not.toMatch(/does not help/);
      }
    }
  });

  it('never shows the stored text: no status codes, payloads, ids, links or field names', () => {
    for (const [error] of STORED) {
      const out = uploadFailureDetails(error);
      expect(out, error).not.toMatch(/\d{3}|[{}"]|https?:|checkedNoCopy|invalid_grant|abc123|Gate 2|\bv\d+\b/);
    }
  });

  it('reads as the sign-in only what the Publisher or the platform client says of one (review)', () => {
    const other = `${UPLOAD_FAILURE_WORDS.other} ${KEPT}`;
    // A socket's error is not the channel's sign-in: "not connected" alone read as one, and the owner was sent to
    // reconnect.
    for (const error of ['write ENOTCONN: socket is not connected', 'The database client is not connected', 'TypeError: the stream is not connected to a reader']) {
      expect(uploadFailureDetails(error), error).toBe(other);
    }
    // What is said of the channel's connection still reads as the sign-in.
    for (const error of ['The channel is not connected', 'the channel is not connected to its publishing account any more: connect it on the channel page, then approve the video again']) {
      expect(uploadFailureDetails(error), error).toBe(said('signIn'));
    }
  });

  it('says something plain for a failure it does not know, and nothing about a record that has none', () => {
    expect(uploadFailureDetails('TypeError: Cannot read properties of undefined (reading "id")')).toBe(`Something went wrong while it was uploading. ${KEPT}`);
    expect(uploadFailureDetails(null)).toBe('Something went wrong while it was uploading.');
  });

  it('says nothing of "several times in a row": the tries are counted whatever stopped each (review)', () => {
    const words = UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'interrupted')!.words;
    expect(words).toBe('The upload was tried several times without getting through. At the last try the server restarted while it was getting the video ready, and nothing was sent to YouTube. Approve it again to try once more.');
    expect(words).not.toMatch(/in a row/);
  });

  it('never says that nothing was sent of a failed publication that holds a video (review)', () => {
    const OUT = `The video went up to YouTube, but the last steps of its upload were not finished, so its thumbnail may not be set. Look at the channel: keep that video and set its thumbnail in YouTube Studio, or remove it before you approve the episode again. ${KEPT}`;
    // Refused at Gate 2's look when it was taken up again for its thumbnail: the same errors that mean "nothing was sent" of a publication with no video.
    for (const [error, key] of STORED) {
      const out = uploadFailureDetails(error, { videoOut: true });
      expect(out, error).toBe(key === 'unsaved' ? said('unsaved') : OUT);
      expect(out, error).not.toMatch(/nothing was sent|did not go through/i);
    }
    expect(uploadFailureDetails('Connection terminated unexpectedly', { videoOut: true })).toBe(OUT);
    expect(uploadFailureDetails(null, { videoOut: true })).toBe(UPLOAD_FAILURE_WORDS.videoOut);
    expect(UPLOAD_FAILURE_WORDS.videoOutSentence).toBe('The video went up to YouTube, but its upload did not finish here');
    // Without a video nothing changes.
    expect(uploadFailureDetails('cut v1 has no Gate 2 approval: an episode is uploaded only as its cut approved at Gate 2', { videoOut: false })).toBe(said('mismatch'));
  });
});

describe('an upload that waits, in plain words (review)', () => {
  const NOW = new Date('2026-12-01T10:00:00Z');
  const inMinutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

  it('says when the next try is due from its time, and nothing of a time that is not known or has come', () => {
    expect(aboutIn(inMinutes(360), NOW)).toBe(' in about 6 hours');
    expect(aboutIn(inMinutes(120), NOW)).toBe(' in about 2 hours');
    expect(aboutIn(inMinutes(119), NOW)).toBe(' in about 2 hours');
    // Review: said to the half hour from an hour and a half on (90 to 104 minutes read "in about 2 hours").
    expect(aboutIn(inMinutes(105), NOW)).toBe(' in about 2 hours');
    expect(aboutIn(inMinutes(104), NOW)).toBe(' in about an hour and a half');
    expect(aboutIn(inMinutes(90), NOW)).toBe(' in about an hour and a half');
    expect(aboutIn(inMinutes(150), NOW)).toBe(' in about 2 and a half hours');
    expect(aboutIn(inMinutes(330), NOW)).toBe(' in about 5 and a half hours');
    expect(aboutIn(inMinutes(346), NOW)).toBe(' in about 6 hours');
    // What is said is never more than a quarter of an hour away from the time left.
    for (let minutes = 90; minutes <= 720; minutes++) {
      const words = aboutIn(inMinutes(minutes), NOW);
      const m = / in about (?:(an) hour and a half|(\d+) and a half hours|(\d+) hours)$/.exec(words);
      expect(m, `${minutes}: "${words}"`).not.toBeNull();
      const saidMinutes = m![1] ? 90 : m![2] ? Number(m![2]) * 60 + 30 : Number(m![3]) * 60;
      expect(Math.abs(saidMinutes - minutes), `${minutes}: "${words}"`).toBeLessThanOrEqual(15);
    }
    expect(aboutIn(inMinutes(89), NOW)).toBe(' in about 89 minutes');
    expect(aboutIn(inMinutes(15), NOW)).toBe(' in about 15 minutes');
    expect(aboutIn(inMinutes(14.6), NOW)).toBe(' in about 15 minutes');
    expect(aboutIn(inMinutes(1), NOW)).toBe(' in about a minute');
    expect(aboutIn(inMinutes(360).toISOString(), NOW)).toBe(' in about 6 hours');
    for (const at of [null, undefined, NOW, inMinutes(-5), 'not a date']) expect(aboutIn(at, NOW)).toBe('');
  });

  /** Notes as the Publisher and the platform client leave them on a waiting publication with no video out. */
  const WAITS: [string, string, string][] = [
    ['the account\'s upload limit for now ({"error":{"errors":[{"reason":"uploadLimitExceeded"}]}})', 'limit', 'YouTube asked us to wait: the upload is tried again by itself in about 2 hours'],
    ['the API quota for today ({"error":{"code":403,"errors":[{"reason":"quotaExceeded"}]}})', 'limit', 'YouTube asked us to wait: the upload is tried again by itself in about 2 hours'],
    ['the platform answered 503 (<html>Service Unavailable</html>)', 'other', 'The upload did not go through yet: it is tried again by itself in about 2 hours'],
    ['The database is away', 'other', 'The upload did not go through yet: it is tried again by itself in about 2 hours'],
    // A storage error that happens to name a limit is no word from YouTube.
    ['SlowDown: the bucket reached its API quota for today', 'other', 'The upload did not go through yet: it is tried again by itself in about 2 hours'],
    ['The server restarted while the video was still being fetched, before anything was sent to YouTube. The upload starts again by itself.', 'interrupted', 'The upload was interrupted and starts again by itself'],
    // KI-989: a stop part of the way (the Publisher's STOPPED_WHILE_SENDING). It is no fetch that was interrupted.
    ['The server restarted while the video was being sent, before YouTube had all of it, so YouTube holds no video. The upload is tried again by itself.', 'stoppedSending', 'The upload was interrupted: the video is sent again by itself'],
    ['The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself once the sign-in can be read again. If it stays like this, connect YouTube again on the channel page.', 'signIn', 'The saved YouTube sign-in could not be read: the upload waits'],
    // As the Publisher says it now: the wait has an end.
    ['The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself as soon as the sign-in can be read again. Connecting YouTube again on the channel page puts it right too. If the sign-in still cannot be read after about an hour, the upload stops and has to be approved again.', 'signIn', 'The saved YouTube sign-in could not be read: the upload waits'],
  ];

  it('says what each wait is, never "YouTube asked us to wait" of one YouTube did not ask for, and never the stored text', () => {
    for (const [error, key, sentence] of WAITS) {
      const out = uploadWaitWords({ error, videoOut: false, when: ' in about 2 hours' });
      expect(out, error).toMatchObject({ key, sentence });
      expect(`${out.sentence} ${out.details}`, error).not.toMatch(/shortly|\d{3}|[{}"<>]|https?:|quotaExceeded|database|bucket/);
      // With no time known the sentence still reads whole.
      const bare = uploadWaitWords({ error, videoOut: false, when: '' });
      expect(`${bare.sentence} ${bare.details}`, error).not.toMatch(/\{when\}|  | [.,:]/);
    }
    expect(uploadWaitWords({ error: null, videoOut: false, when: '' })).toEqual({ key: 'other', sentence: 'The upload did not go through yet: it is tried again by itself', details: 'The upload did not go through at this try. It is tried again by itself.' });
    expect(UPLOAD_WAIT_WORDS.rules.find((r) => r.key === 'limit')!.details).toBe('The channel reached YouTube’s limit for now, so YouTube did not take the video. The upload is tried again by itself{when}.');
    // Review: the wait for a sign-in has an end, and its details say what happens then (they said it goes on waiting).
    expect(UPLOAD_WAIT_WORDS.rules.find((r) => r.key === 'signIn')!.details).toBe(
      'The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself as soon as the sign-in can be read again. Connecting YouTube again on the channel’s page puts it right too. If the sign-in still cannot be read after about an hour, the upload stops and has to be approved again.',
    );
  });

  it("tells a thumbnail's next try from the other last steps of a video that is out (KI-931)", () => {
    const thumbnail = 'The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself later, and the video is not sent again. (the API quota for today ({"error":{"code":403}}))';
    expect(uploadWaitWords({ error: thumbnail, videoOut: true, when: ' in about 6 hours' })).toEqual({
      key: 'thumbnail',
      sentence: 'The video is on YouTube: its thumbnail is still being set',
      details: 'The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself in about 6 hours, and the video is not sent again.',
    });
    // An upload interrupted after the platform stored the video; a write that failed after the video went up; no note.
    for (const error of ['The upload was interrupted after the platform stored the video: it is finished without sending the video again', 'Connection terminated unexpectedly', null]) {
      expect(uploadWaitWords({ error, videoOut: true, when: '' }), String(error)).toEqual({
        key: 'out',
        sentence: 'The video is on YouTube: the last steps of its upload are being finished',
        details: 'The video is on YouTube, but the last steps of its upload are not finished. They are tried again by themselves, and the video is not sent again.',
      });
    }
    // The thumbnail's words are said of no publication without a video out.
    expect(uploadWaitWords({ error: thumbnail, videoOut: false, when: '' }).key).toBe('other');
    // The page's own headline for a wait is true of every one of them.
    expect(EPISODE_FINAL_WORDS.publication.WAITING).toBe('Publishing to YouTube is not finished yet: it is tried again by itself');
    expect(`${EPISODE_FINAL_WORDS.publication.WAITING} ${EPISODE_FINAL_WORDS.thumbnail.pendingDetails}`).not.toMatch(/shortly|asked us to wait/);
  });
});

describe('a video that went out without its thumbnail, in plain words (KI-931)', () => {
  const told = (key: (typeof THUMBNAIL_FAILURE_WORDS.rules)[number]['key']) => `${THUMBNAIL_FAILURE_WORDS.rules.find((r) => r.key === key)!.words} ${KEPT}`;
  /** Notes as the Publisher leaves them on a published publication whose thumbnail could not be set. */
  const NOTES: [string, Parameters<typeof told>[0] | null][] = [
    ['the thumbnail could not be set (the platform refused it: 403 {"error":{"code":403,"errors":[{"reason":"forbidden"}],"message":"The authenticated user does not have permission to upload and set custom video thumbnails"}})', 'notAllowed'],
    ['the thumbnail could not be set (the platform refused it: 400 {"error":{"errors":[{"reason":"invalidImage"}]}})', 'picture'],
    ['the thumbnail could not be set (the API quota for today ({"error":{"code":403,"errors":[{"reason":"quotaExceeded"}]}}))', 'limit'],
    ['the thumbnail could not be set (the sign-in no longer works ({"error":"invalid_grant"}): reconnect the channel)', 'signIn'],
    // KI-989 (review): a refusal of the studio's own key, which the platform client words as it words every 401.
    ['the thumbnail could not be set (the sign-in no longer works ({"error":"invalid_client","error_description":"Unauthorized"}): reconnect the channel)', 'studioKey'],
    ['the thumbnail could not be set, even after trying again (the sign-in no longer works ({\n "error": "unauthorized_client"\n}): reconnect the channel)', 'keyChanged'],
    ['the thumbnail could not be set (the channel is not connected to its publishing account any more: connect it on the channel page, then approve the episode again)', 'signIn'],
    ['the thumbnail could not be set (the platform answered 503 (<html>Service Unavailable</html>))', null],
    ['the thumbnail could not be set (fetch failed)', null],
    // KI-919: the stored sign-in could not be decrypted when the thumbnail was to be set.
    ["the thumbnail could not be set, even after trying again (The YouTube connection can no longer be read (the studio's password or key changed). Reconnect the channel, then approve again.)", 'unreadable'],
    // The same as the Publisher notes it now: only what is true of a video that is out.
    ['the thumbnail could not be set, even after trying again (the saved YouTube sign-in could not be read)', 'unreadable'],
    ['the thumbnail could not be set (the saved YouTube sign-in could not be read)', 'unreadable'],
    ['the thumbnail could not be set (the channel is now connected to another account ("The new account") than the one this episode was approved for ("Say What?"): approve the episode again to publish it there)', 'otherAccount'],
    // Review: a 403 that does not say the account may not set custom thumbnails is not said to be the unverified
    // account.
    ['the thumbnail could not be set, even after trying again (the platform refused it: 403 {"error":{"code":403,"errors":[{"reason":"forbidden"}]}})', 'forbidden'],
    ['the thumbnail could not be set (the platform refused it: 403 {"error":{"code":403,"message":"The thumbnail can\'t be set for the specified video. The request might not be properly authorized.","errors":[{"reason":"forbidden"}]}})', 'forbidden'],
    ['the thumbnail could not be set (the platform refused it: 403 {"error":{"code":403,"message":"Request had insufficient authentication scopes.","errors":[{"reason":"insufficientPermissions"}]}})', 'forbidden'],
    // The platform's own answer for an account that may not, as it comes (over several lines, with its apostrophe).
    ['the thumbnail could not be set (the platform refused it: 403 {\n "error": {\n  "code": 403,\n  "message": "The authenticated user doesn\'t have permissions to upload and set custom video thumbnails.",\n  "errors": [{ "reason": "forbidden" }]\n }\n})', 'notAllowed'],
    // Notes of before the reason was told apart: every one ended with the same words about the phone, whatever had failed.
    ['the thumbnail could not be set (the platform answered 500 (x)): a custom thumbnail needs a phone-verified account', null],
    ['the thumbnail could not be set (the platform refused it: 403 {"error":{"errors":[{"reason":"forbidden"}]}}): a custom thumbnail needs a phone-verified account', 'forbidden'],
    // Review: a failure that only happens to carry one of the words is not the account's (the storage's, the platform's own text).
    ['the thumbnail could not be set (AccessDenied: 403 Forbidden, the key has no permission to read images/thumb.png)', null],
    ['the thumbnail could not be set (the platform answered 503 (try another account, or verify by phone))', null],
    ['the thumbnail could not be set (the platform refused it: 404 {"error":{"errors":[{"reason":"videoNotFound","message":"forbidden"}]}})', null],
    ['the thumbnail could not be set (No MediaAsset found: the sign-in no longer works for another account)', null],
    // The permission's words in a failure that is not the platform's 403 are not the account's either.
    ['the thumbnail could not be set (the platform answered 503 (the user does not have permission to upload and set custom video thumbnails))', null],
    ['the thumbnail could not be set (AccessDenied: no permissions to upload and set custom video thumbnails in images/)', null],
  ];

  it('says each stored note as the owner reads it, with what to do in YouTube Studio', () => {
    for (const [note, key] of NOTES) expect(thumbnailFailureDetails(note), note).toBe(key ? told(key) : `${THUMBNAIL_FAILURE_WORDS.other} ${KEPT}`);
    for (const words of [...THUMBNAIL_FAILURE_WORDS.rules.map((r) => r.words), THUMBNAIL_FAILURE_WORDS.other, THUMBNAIL_FAILURE_WORDS.otherAgain]) expect(words).toMatch(/YouTube Studio/);
  });

  it('tells the owner to verify the account by phone only where the refusal says the account may not set thumbnails (review)', () => {
    const rule = (key: string) => THUMBNAIL_FAILURE_WORDS.rules.find((r) => r.key === key)!.words;
    expect(rule('notAllowed')).toBe('YouTube did not allow a custom thumbnail for this account. Verify the account by phone in YouTube Studio, then set the thumbnail there.');
    expect(rule('forbidden')).toBe('YouTube did not allow a custom thumbnail for this account. Try to set it in YouTube Studio. If YouTube Studio does not offer a custom thumbnail either, the account may have to be verified by phone first.');
    // The other refusal gives no order to verify: it says when that may be needed.
    expect(rule('forbidden')).not.toMatch(/^.*\. Verify the account/);
    expect(rule('unreadable')).toBe('The saved YouTube sign-in could not be read when the thumbnail was to be set. Set the thumbnail in YouTube Studio.');
  });

  it('says "even after trying again" only where the note says that an earlier try had failed too (review)', () => {
    expect(thumbnailFailureDetails(null)).toBe('The thumbnail could not be sent to YouTube. Set it in YouTube Studio.');
    expect(thumbnailFailureDetails('the thumbnail could not be set (the platform answered 503 (busy))')).toBe(`The thumbnail could not be sent to YouTube. Set it in YouTube Studio. ${KEPT}`);
    expect(thumbnailFailureDetails('the thumbnail could not be set, even after trying again (the platform answered 503 (busy))')).toBe(`The thumbnail could not be sent to YouTube, even after trying again. Set it in YouTube Studio. ${KEPT}`);
    // No rule's own words say it: each is true of a first try too.
    for (const r of THUMBNAIL_FAILURE_WORDS.rules) expect(r.words).not.toMatch(/trying again|tried again/);
  });

  it('never shows the stored text', () => {
    for (const [note] of NOTES) expect(thumbnailFailureDetails(note), note).not.toMatch(/\d{3}|[{}"<>]|https?:|invalid_grant|quotaExceeded/);
  });
});
