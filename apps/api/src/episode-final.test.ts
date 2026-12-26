import { EPISODE_FINAL_WORDS, THUMBNAIL_FAILURE_WORDS, UPLOAD_FAILURE_WORDS, fileSizeWords } from '@docengine/core';
import { UPLOAD_STALE_MS, type ConnectionCheck } from '@docengine/judge';
import { describe, expect, it } from 'vitest';
import { UPLOAD_QUIET_MS, accountCheckView, answerWithin, approvedWords, captionsUrlOf, publicationView, type UploadFacts } from './episode-final.ts';

type PublicationRow = Parameters<typeof publicationView>[0];

/** A publication's row as the Publisher leaves it. */
const row = (over: Partial<PublicationRow>): PublicationRow =>
  ({
    id: 'publication-1',
    projectId: 'project-1',
    channelId: 'channel-1',
    renderId: 'cut-1',
    packageId: 'package-1',
    episodeCutId: 'cut-1',
    status: 'PUBLISHED',
    privacy: 'private',
    title: 'The town that lived 41 days backwards',
    publishAt: null,
    notBefore: null,
    externalVideoId: 'video-1',
    url: 'https://www.youtube.com/watch?v=video-1',
    thumbnailSet: true,
    attempts: 1,
    error: null,
    approvedBy: 'owner',
    createdAt: new Date('2026-12-01T10:00:00Z'),
    uploadedAt: new Date('2026-12-01T10:30:00Z'),
    updatedAt: new Date('2026-12-01T10:30:00Z'),
    ...over,
  }) as PublicationRow;

describe("a publication's thumbnail in the owner's view (KI-931)", () => {
  it('carries thumbnailSet, and says nothing more when the thumbnail is on the video', () => {
    expect(publicationView(row({}))).toMatchObject({ status: 'PUBLISHED', sentence: 'Out on YouTube, private', thumbnailSet: true, thumbnailSentence: null, thumbnailNote: null, error: null });
  });

  it('says that the video is out without its thumbnail, and what to do, when the Publisher left its note', () => {
    const v = publicationView(row({ thumbnailSet: false, error: 'the thumbnail could not be set (the platform refused it: 403 {"error":{"errors":[{"reason":"forbidden"}]}})' }));
    expect(v).toMatchObject({ status: 'PUBLISHED', sentence: 'Out on YouTube, private', thumbnailSet: false, error: null });
    expect(v.thumbnailSentence).toBe('Out on YouTube, but its thumbnail was not set. Set it in YouTube Studio.');
    expect(v.thumbnailSentence).toBe(EPISODE_FINAL_WORDS.thumbnail.notSet);
    // Review: a refusal that does not say the account may not set thumbnails gives no order to verify it by phone.
    expect(v.thumbnailNote).toBe(`${THUMBNAIL_FAILURE_WORDS.rules.find((r) => r.key === 'forbidden')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
    expect(v.thumbnailNote).toMatch(/^YouTube did not allow a custom thumbnail for this account\. Try to set it in YouTube Studio\./);
    const unverified = publicationView(row({ thumbnailSet: false, error: 'the thumbnail could not be set (the platform refused it: 403 {"error":{"code":403,"message":"The authenticated user doesn\'t have permissions to upload and set custom video thumbnails."}})' }));
    expect(unverified.thumbnailNote).toBe(`YouTube did not allow a custom thumbnail for this account. Verify the account by phone in YouTube Studio, then set the thumbnail there. ${UPLOAD_FAILURE_WORDS.kept}`);
    // The platform's text is not shown.
    for (const shown of [v, unverified]) expect(`${shown.thumbnailSentence} ${shown.thumbnailNote}`).not.toMatch(/403|[{}"]/);
  });

  it('says nothing of a thumbnail when the package drew none (not set, and no note)', () => {
    expect(publicationView(row({ thumbnailSet: false, error: null }))).toMatchObject({ thumbnailSet: false, thumbnailSentence: null, thumbnailNote: null });
  });

  it('says that the video is up while only its thumbnail waits for another try, and when that try is due', () => {
    const NOW = new Date('2026-12-01T12:00:00Z');
    const error = 'The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself later, and the video is not sent again. (the API quota for today ({"error":{"code":403}}))';
    // The quota: the next try is six hours away, and the owner is told so (it said "shortly").
    const waiting = publicationView(row({ status: 'WAITING', thumbnailSet: false, uploadedAt: null, error, notBefore: new Date(NOW.getTime() + 6 * 3_600_000) }), NOW);
    expect(waiting).toMatchObject({ status: 'WAITING', sentence: 'The video is on YouTube: its thumbnail is still being set', thumbnailSet: false, thumbnailSentence: null, thumbnailNote: null });
    // What the platform said is not shown: the plain sentence alone.
    expect(waiting.error).toBe('The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself in about 6 hours, and the video is not sent again.');
    // With no time on the row the sentence says no time.
    expect(publicationView(row({ status: 'WAITING', thumbnailSet: false, uploadedAt: null, error, notBefore: null }), NOW).error).toBe('The video is on YouTube, but its thumbnail could not be set yet. That is tried again by itself, and the video is not sent again.');
  });

  it('does not say that a thumbnail is being set of a video that is out and waits for something else (review)', () => {
    const NOW = new Date('2026-12-01T12:00:00Z');
    // An upload interrupted after the platform stored the video, as the Publisher releases it; its package drew no thumbnail.
    const released = publicationView(row({ status: 'WAITING', thumbnailSet: false, uploadedAt: null, notBefore: NOW, error: 'The upload was interrupted after the platform stored the video: it is finished without sending the video again' }), NOW);
    expect(released).toMatchObject({ sentence: 'The video is on YouTube: the last steps of its upload are being finished', thumbnailSentence: null, thumbnailNote: null });
    expect(released.error).toBe('The video is on YouTube, but the last steps of its upload are not finished. They are tried again by themselves, and the video is not sent again.');
    expect(`${released.sentence} ${released.error}`).not.toMatch(/thumbnail/);
    // A write that failed after the video went up: the same, never the database's text.
    const unwritten = publicationView(row({ status: 'WAITING', thumbnailSet: false, uploadedAt: null, notBefore: new Date(NOW.getTime() + 15 * 60_000), error: 'Connection terminated unexpectedly' }), NOW);
    expect(unwritten.sentence).toBe('The video is on YouTube: the last steps of its upload are being finished');
    expect(unwritten.error).toBe('The video is on YouTube, but the last steps of its upload are not finished. They are tried again by themselves in about 15 minutes, and the video is not sent again.');
  });

  it('says what a publication with nothing out yet waits for, and until when: never "shortly", never the stored text (review)', () => {
    const NOW = new Date('2026-12-01T12:00:00Z');
    const waits = (error: string | null, minutes: number | null) =>
      publicationView(row({ status: 'WAITING', thumbnailSet: false, uploadedAt: null, externalVideoId: null, url: null, error, notBefore: minutes === null ? null : new Date(NOW.getTime() + minutes * 60_000) }), NOW);
    // The platform's limits: two hours for the account's upload limit, six for the quota.
    expect(waits('the account\'s upload limit for now ({"error":{"errors":[{"reason":"uploadLimitExceeded"}]}})', 120)).toMatchObject({
      sentence: 'YouTube asked us to wait: the upload is tried again by itself in about 2 hours',
      error: 'The channel reached YouTube’s limit for now, so YouTube did not take the video. The upload is tried again by itself in about 2 hours.',
    });
    expect(waits('the API quota for today ({"error":{"code":403,"errors":[{"reason":"quotaExceeded"}]}})', 360).sentence).toBe('YouTube asked us to wait: the upload is tried again by itself in about 6 hours');
    // A busy platform, or anything else that passes: a quarter of an hour.
    expect(waits('the platform answered 503 (<html>Service Unavailable</html>)', 15)).toMatchObject({
      sentence: 'The upload did not go through yet: it is tried again by itself in about 15 minutes',
      error: 'The upload did not go through at this try. It is tried again by itself in about 15 minutes.',
    });
    // An upload a restart interrupted while the video was fetched: nobody asked us to wait (it said "YouTube asked us to wait").
    const released = waits('The server restarted while the video was still being fetched, before anything was sent to YouTube. The upload starts again by itself.', 0);
    expect(released).toMatchObject({ sentence: 'The upload was interrupted and starts again by itself', error: 'The server restarted while the video was still being fetched, before anything was sent to YouTube. The upload starts again by itself.' });
    // KI-919: a stored sign-in that could not be read, as the Publisher says it now and as it said it before. The wait
    // has an end (review), and the owner is told what happens then.
    const signIn = waits('The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself as soon as the sign-in can be read again. Connecting YouTube again on the channel page puts it right too. If the sign-in still cannot be read after about an hour, the upload stops and has to be approved again.', 15);
    const signInBefore = waits('The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself once the sign-in can be read again. If it stays like this, connect YouTube again on the channel page.', 15);
    for (const v of [signIn, signInBefore]) {
      expect(v).toMatchObject({
        status: 'WAITING',
        sentence: 'The saved YouTube sign-in could not be read: the upload waits',
        error: 'The saved YouTube sign-in could not be read, so nothing was sent. The upload waits, and goes on by itself as soon as the sign-in can be read again. Connecting YouTube again on the channel’s page puts it right too. If the sign-in still cannot be read after about an hour, the upload stops and has to be approved again.',
      });
    }
    for (const v of [waits('the API quota for today ({"error":{"code":403}})', 360), waits('the platform answered 503 (<html>x</html>)', 15), waits('The database is away', null), released, signIn]) {
      expect(`${v.sentence} ${v.error}`).not.toMatch(/shortly|\d{3}|[{}"<>]|database|\{when\}/);
      expect(v).toMatchObject({ thumbnailSentence: null, thumbnailNote: null });
    }
    // The one sentence that is said of any wait where no row is at hand (the page's own headline).
    expect(EPISODE_FINAL_WORDS.publication.WAITING).toBe('Publishing to YouTube is not finished yet: it is tried again by itself');
  });

  it('never says that nothing was sent, or that the upload did not go through, of a failed publication that holds a video (review)', () => {
    // Taken up again for its thumbnail, and refused at Gate 2's look (a newer cut was made meanwhile).
    const failed = publicationView(row({ status: 'FAILED', thumbnailSet: false, uploadedAt: null, error: "cut v1 is no longer the episode's newest (v2 is): an episode is uploaded only as its cut approved at Gate 2" }));
    expect(failed).toMatchObject({ status: 'FAILED', sentence: 'The video went up to YouTube, but its upload did not finish here', thumbnailSentence: null, thumbnailNote: null });
    expect(failed.error).toBe(`${UPLOAD_FAILURE_WORDS.videoOut} ${UPLOAD_FAILURE_WORDS.kept}`);
    expect(`${failed.sentence} ${failed.error}`).not.toMatch(/nothing was sent|did not go through|Gate 2|\bv\d/i);
    // Its id could not be saved at first: the words that were always said of that.
    const unsaved = publicationView(row({ status: 'FAILED', thumbnailSet: false, uploadedAt: null, error: 'The video was uploaded, and its id could not be saved (connection reset): the platform holds it as video-1 (https://www.youtube.com/watch?v=video-1). Look at it in YouTube Studio: keep that video, or remove it' }));
    expect(unsaved.error).toBe(`${UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'unsaved')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
    // The same refusal with nothing out says what it always said.
    const nothing = publicationView(row({ status: 'FAILED', thumbnailSet: false, uploadedAt: null, externalVideoId: null, url: null, error: "cut v1 is no longer the episode's newest (v2 is): an episode is uploaded only as its cut approved at Gate 2" }));
    expect(nothing).toMatchObject({ sentence: 'The upload did not go through', error: `${UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'mismatch')!.words} ${UPLOAD_FAILURE_WORDS.kept}` });
  });

  it('a failed upload is not a thumbnail matter, whatever the row says', () => {
    const failed = publicationView(row({ status: 'FAILED', thumbnailSet: false, externalVideoId: null, url: null, uploadedAt: null, error: 'the platform refused it: 400 invalid title' }));
    expect(failed).toMatchObject({ status: 'FAILED', thumbnailSet: false, thumbnailSentence: null, thumbnailNote: null });
    expect(failed.error).toBe(`${UPLOAD_FAILURE_WORDS.rules.find((r) => r.key === 'refused')!.words} ${UPLOAD_FAILURE_WORDS.kept}`);
  });
});

describe('an upload in progress, in the owner\'s words (KI-989)', () => {
  const NOW = new Date('2026-12-01T12:00:00Z');
  const uploading = (o: { quietMs?: number; upload?: UploadFacts | null; videoOut?: boolean } = {}) =>
    publicationView(
      row({ status: 'UPLOADING', thumbnailSet: false, uploadedAt: null, updatedAt: new Date(NOW.getTime() - (o.quietMs ?? 5_000)), ...(o.videoOut ? {} : { externalVideoId: null, url: null }) }),
      NOW,
      o.upload ?? null,
    );

  it('says the step the Publisher stored, with the size of the file while it is sent', () => {
    expect(uploading({ upload: { step: 'fetching', sizeBytes: 1_800_000_000 } })).toMatchObject({ status: 'UPLOADING', sentence: 'Getting the finished video ready to send', looksAgainAt: null });
    expect(uploading({ upload: { step: 'sending', sizeBytes: 1_800_000_000 } }).sentence).toBe('Sending it to YouTube (1.8 GB)');
    expect(uploading({ upload: { step: 'sending', sizeBytes: 640_200_000 } }).sentence).toBe('Sending it to YouTube (640 MB)');
    // A size that is not on record is left out, never made up.
    expect(uploading({ upload: { step: 'sending', sizeBytes: null } }).sentence).toBe('Sending it to YouTube');
    // No step yet, or read by a page that asked for none: only that it is uploading.
    expect(uploading({ upload: { step: null, sizeBytes: 5 } }).sentence).toBe(EPISODE_FINAL_WORDS.publication.UPLOADING);
    expect(uploading().sentence).toBe('Uploading to YouTube…');
    // The video is up, and its thumbnail is on its way: nothing is being sent.
    expect(uploading({ videoOut: true, upload: { step: 'sending', sizeBytes: 1_800_000_000 } }).sentence).toBe('The video is on YouTube: the last steps of its upload are being finished');
  });

  it('never calls a fresh upload interrupted: only one that gave no sign of life for three minutes', () => {
    for (const quietMs of [0, 60_000, 120_000, UPLOAD_QUIET_MS]) expect(uploading({ quietMs, upload: { step: 'sending', sizeBytes: 1 } })).toMatchObject({ sentence: expect.stringMatching(/^Sending it to YouTube/), looksAgainAt: null });
    const dead = uploading({ quietMs: 5 * 60_000, upload: { step: 'sending', sizeBytes: 1 } });
    // The Publisher takes it up again half an hour after its last sign of life: 25 minutes from now.
    expect(dead).toMatchObject({ sentence: 'The upload was interrupted. The studio looks at it again by itself in about 25 minutes', looksAgainAt: new Date(NOW.getTime() - 5 * 60_000 + UPLOAD_STALE_MS).toISOString() });
    expect(uploading({ quietMs: 5 * 60_000, videoOut: true }).sentence).toBe('The video is on YouTube, but the last steps of its upload were interrupted. The studio looks at it again by itself in about 25 minutes');
    // Due already: no time is named.
    expect(uploading({ quietMs: 45 * 60_000 }).sentence).toBe('The upload was interrupted. The studio looks at it again by itself');
    // Only an upload in progress can be interrupted: an old row of any other status is what it is.
    for (const status of ['SCHEDULED', 'WAITING', 'PUBLISHED', 'FAILED']) expect(publicationView(row({ status }), NOW).looksAgainAt).toBeNull();
  });

  it('says a size as a person would', () => {
    expect([0, null, undefined, 1, 999_000_000, 999_600_000, 4_260_000_000].map(fileSizeWords)).toEqual([null, null, null, '1 MB', '999 MB', '1.0 GB', '4.3 GB']);
  });
});

describe('the captions the player lays over the finished episode (KI-989)', () => {
  const captionBurn = { key: 'burn-1', version: 'v1', cues: 10, events: 10, ms: 100, skipRoles: [] };
  it('none when they are burned into the picture; the file when they are not', () => {
    expect(captionsUrlOf({ vttAssetId: 'vtt-1', manifest: {} })).toBe('/api/media/vtt-1');
    expect(captionsUrlOf({ vttAssetId: 'vtt-1', manifest: null })).toBe('/api/media/vtt-1');
    expect(captionsUrlOf({ vttAssetId: null, manifest: {} })).toBeNull();
    expect(captionsUrlOf({ vttAssetId: 'vtt-1', manifest: { captionBurn } })).toBeNull();
  });
});

describe('what came of asking YouTube about the account again (KI-989)', () => {
  const NOW = new Date('2026-12-01T12:00:00Z');
  const words = EPISODE_FINAL_WORDS.account;
  const page = (o: { longUploads?: boolean; connected?: boolean; durationMs?: number | null } = {}) => ({
    account: { configured: true, connected: o.connected ?? true, name: 'Say What?', longUploads: o.longUploads ?? false, connectHref: '/x' },
    cut: { durationMs: o.durationMs === undefined ? 20 * 60_000 : o.durationMs },
  });
  const at = (secondsAgo: number, longUploads: boolean | null = false) => ({ longUploads, checkedAt: new Date(NOW.getTime() - secondsAgo * 1000) });

  it('says what the account can do now, that it was not asked, or that the sign-in ended', () => {
    expect(accountCheckView(at(1, true), page({ longUploads: true }), NOW)).toEqual({ answered: true, signInEnded: false, sentence: words.ready });
    expect(accountCheckView(at(1), page(), NOW)).toEqual({ answered: true, signInEnded: false, sentence: words.notYet });
    // Asked again within the minute: the answer of a moment ago is an answer. A minute on, it is asked anew, so an
    // older one means that the look failed.
    expect(accountCheckView(at(61), page(), NOW)).toMatchObject({ answered: false });
    expect(accountCheckView(at(50), page(), NOW)).toMatchObject({ answered: true });
    // A look that failed keeps the time of the last answer; one that did not come back in time gives none.
    expect(accountCheckView(at(3 * 86_400), page(), NOW)).toEqual({ answered: false, signInEnded: false, sentence: words.notAsked });
    expect(accountCheckView(null, page(), NOW)).toEqual({ answered: false, signInEnded: false, sentence: words.notAsked });
    // Review: why it found nothing is said, also of an answer that is only just too old to be asked for again.
    const unread = (why: ConnectionCheck['unread'], secondsAgo = 3 * 86_400) => accountCheckView({ ...at(secondsAgo), unread: why }, page(), NOW);
    expect(unread('NO_ANSWER')).toEqual({ answered: false, signInEnded: false, sentence: words.notAsked });
    expect(unread('STUDIO_KEY')).toEqual({ answered: false, signInEnded: false, sentence: words.studioKey });
    expect(unread('KEY_CHANGED')).toEqual({ answered: false, signInEnded: false, connectAgain: true, sentence: words.keyChanged });
    expect(unread('NOT_STATED')).toEqual({ answered: false, signInEnded: false, sentence: words.notStated });
    expect(unread('STUDIO_KEY', 30).sentence).toBe(words.studioKey);
    expect(words.studioKey).toMatch(/connecting the channel again does not help/);
    expect(words.keyChanged).toMatch(/Connect the channel again/);
    expect(words.notStated).not.toMatch(/could not be asked/);
    // Connected a moment ago, and YouTube did not state it then: it did not say that the account still cannot.
    expect(accountCheckView({ longUploads: null, checkedAt: at(5).checkedAt }, page(), NOW)).toEqual({ answered: false, signInEnded: false, sentence: words.notStated });
    // The look itself found that Google no longer takes the sign-in.
    expect(accountCheckView(at(3 * 86_400), page({ connected: false }), NOW)).toEqual({ answered: true, signInEnded: true, sentence: words.signInEnded });
    // Never connected: nothing was looked at, so no sign-in is said to have ended.
    expect(accountCheckView(null, page({ connected: false }), NOW)).toMatchObject({ signInEnded: false, sentence: words.notAsked });
    // A short video needs no account for long ones; one whose length is not known is counted as long.
    expect(accountCheckView(at(1), page({ durationMs: 10 * 60_000 }), NOW).sentence).toBe(words.ready);
    expect(accountCheckView(at(1), page({ durationMs: null }), NOW).sentence).toBe(words.notYet);
  });

  it('is waited for only so long, and a look that fails is no answer, never an error', async () => {
    await expect(answerWithin(Promise.resolve(7), 1_000)).resolves.toBe(7);
    await expect(answerWithin(Promise.reject(new Error('the channel is not connected')), 1_000)).resolves.toBeNull();
    const started = Date.now();
    await expect(answerWithin(new Promise(() => undefined), 20)).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe('why an approved episode has nothing more to approve, by where its publication is (review)', () => {
  const active = { name: 'Say What?', status: 'ACTIVE' };
  const paused = { name: 'Say What?', status: 'PAUSED' };
  const pub = (status: string, externalVideoId: string | null = null) => ({ status, externalVideoId });

  it('says "being uploaded" only of an upload that is going or about to go', () => {
    expect(approvedWords(pub('UPLOADING'), active)).toBe('You approved it: it is being uploaded to YouTube');
    expect(approvedWords(pub('SCHEDULED'), active)).toBe('You approved it: it is being uploaded to YouTube');
    // An upload in progress finishes whatever its channel is now.
    expect(approvedWords(pub('UPLOADING'), paused)).toBe('You approved it: it is being uploaded to YouTube');
  });

  it('says that it waits of an upload that waits: for a sign-in, a quota, a busy platform, or its paused channel', () => {
    expect(approvedWords(pub('WAITING'), active)).toBe('You approved it: the upload to YouTube is waiting, and is tried again by itself');
    // Not started yet, and it does not start while the channel is paused or archived.
    for (const status of ['SCHEDULED', 'WAITING']) {
      expect(approvedWords(pub(status), paused), status).toBe('You approved it, but Say What? is paused: the upload to YouTube waits until it is resumed');
      expect(approvedWords(pub(status), { name: 'Say What?', status: 'ARCHIVED' }), status).toBe('Say What? is archived: nothing of it is published');
    }
  });

  it('never says that a video which is already on YouTube is being uploaded', () => {
    for (const status of ['WAITING', 'UPLOADING']) {
      for (const channel of [active, paused]) expect(approvedWords(pub(status, 'video-1'), channel), status).toBe('You approved it: the video is on YouTube, and only the last steps of its upload are left');
    }
    // Out, and the episode not yet recorded as out.
    expect(approvedWords(pub('PUBLISHED', 'video-1'), active)).toBe('It is out already');
  });

  it('says what is true of them all where there is no publication to go by', () => {
    expect(approvedWords(null, active)).toBe('You approved it: publishing to YouTube is under way, and is tried again by itself if it has to wait');
    expect(approvedWords(pub('SOMETHING_NEW'), active)).toBe(EPISODE_FINAL_WORDS.cannot.approvedUnderWay);
    const sentences = [EPISODE_FINAL_WORDS.cannot.approved, EPISODE_FINAL_WORDS.cannot.approvedWaiting, EPISODE_FINAL_WORDS.cannot.approvedVideoOut, EPISODE_FINAL_WORDS.cannot.approvedPaused, EPISODE_FINAL_WORDS.cannot.approvedUnderWay];
    expect(new Set(sentences).size).toBe(5);
  });
});
