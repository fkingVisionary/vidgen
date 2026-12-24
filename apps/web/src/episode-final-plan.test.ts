import { CONFIRM_NO_COPY, UPLOAD_FAILURE_WORDS, type EpisodeFinalView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { WATCH_WORDS, approveRequest, asksForNoCopy, chapterTime, episodeCounts, episodeMatches, failedWords, finalRefusal, uploadingTitleOf, nextEpisodeChannels, confirmRows, dayWords, finalMode, fromLocalInput, initialChoice, needsKind, rejectRequest, timeProblem, toLocalInput, togglePlace, whenWords } from './episode-final-plan.ts';

const CUT = '0190a5a4-0000-7000-8000-0000000000c1';
const DATE = '2026-12-08T17:00:00.000Z';

const view = (o: Partial<EpisodeFinalView> = {}): EpisodeFinalView => ({
  episodeId: 'e',
  status: 'AWAITING_APPROVAL',
  title: 'Fixes that backfired',
  channel: { id: 'c', slug: 'say-what', name: 'Say What?', status: 'ACTIVE' },
  pilot: false,
  cut: { id: CUT, version: 1, videoUrl: '/api/media/m', captionsUrl: null, durationMs: 1_000_000, chapters: [], stale: false },
  judge: null,
  qa: null,
  package: { id: 'p', titles: ['A title', 'B title', 'C title'], proposedTitle: 'A title', thumbnails: [], proposedThumbnail: 'subject-dominant', description: '', creditsNote: null },
  proposedPublishAt: DATE,
  privacy: { privacy: 'public', publishAt: DATE, fixed: false, note: null, sentence: 'Public' },
  account: { configured: true, connected: true, name: 'Say What?', longUploads: true, connectHref: '/api/channels/say-what/youtube/connect' },
  canApprove: true,
  cannotApprove: null,
  canSendBack: true,
  cost: { spentUsd: 1, capUsd: 46, capSource: 'episode', capError: null, committedUsd: null, expectedTotalUsd: null, over: false, enforced: true, includesEstimates: false, unpricedCalls: 0 },
  publication: null,
  sendBack: {
    places: [
      { key: 'PACKAGE', label: 'The title or thumbnail', target: ['PACKAGE'], segment: false },
      { key: 'OPENING', label: 'The opening', target: ['COLD_OPEN', 'INTRO'], segment: true },
      { key: 'S1', label: 'The Hanoi rat bounty', target: ['S1'], segment: true },
      { key: 'EPISODE', label: 'The whole episode: stop it', target: ['EPISODE'], segment: false },
    ],
    kinds: [
      { kind: 'words', label: "What's said" },
      { kind: 'visual', label: "What's shown" },
    ],
  },
  ...o,
});

describe('Watch and approve: what the card sends', () => {
  it('from episode 2: public and the date, explicitly, with the picked title and thumbnail', () => {
    const v = view();
    const c = initialChoice(v);
    expect(c).toEqual({ title: 'A title', thumbnail: 'subject-dominant', privacy: 'public', publishAt: DATE });
    expect(approveRequest(v, { ...c, title: 'B title', thumbnail: 'mascot-reaction' })).toEqual({ decision: 'APPROVE', cutId: CUT, title: 'B title', thumbnail: 'mascot-reaction', privacy: 'public', publishAt: DATE });
    // Changed to private or unlisted: no date (a date would make it public then).
    expect(approveRequest(v, { ...c, privacy: 'private' })).toEqual({ decision: 'APPROVE', cutId: CUT, title: 'A title', thumbnail: 'subject-dominant', privacy: 'private' });
    // The owner's tick that the channel holds no copy goes with the approval only when they gave it.
    expect(approveRequest(v, c, true)).toEqual({ ...approveRequest(v, c), checkedNoCopy: true });
    expect(approveRequest(v, c)).not.toHaveProperty('checkedNoCopy');
    expect(asksForNoCopy(finalRefusal(`An earlier upload of cut v2 ended without the platform saying whether it kept the video (timed out). Look at the channel in YouTube Studio: once it holds no copy (or you removed it), ${CONFIRM_NO_COPY}`))).toBe(true);
    expect(asksForNoCopy('Gate 2 has already decided on cut v2')).toBe(false);
    expect(confirmRows(v, c)).toEqual({ privacy: 'Public', time: whenWords(DATE) });
    expect(confirmRows(v, { ...c, privacy: 'unlisted' })).toEqual({ privacy: 'Unlisted: only people with the link', time: 'At once, when the upload ends' });
  });

  it('the pilot: what the card shows, private with no date, whatever was touched', () => {
    const v = view({ pilot: true, privacy: { privacy: 'private', publishAt: null, fixed: true, note: 'note', sentence: 'Private: only you see it' } });
    const c = initialChoice(v);
    expect(c.privacy).toBe('private');
    expect(approveRequest(v, { ...c, privacy: 'public', publishAt: DATE })).toEqual({ decision: 'APPROVE', cutId: CUT, title: 'A title', thumbnail: 'subject-dominant', privacy: 'private' });
    expect(confirmRows(v, c)).toEqual({ privacy: 'Private: only you see it', time: 'At once, when the upload ends' });
  });

  it('a time too soon is said before the tap', () => {
    const now = Date.parse('2026-12-05T10:00:00Z');
    expect(timeProblem({ title: null, thumbnail: null, privacy: 'public', publishAt: '2026-12-05T10:01:00Z' }, now)).toMatch(/a few minutes from now/);
    expect(timeProblem({ title: null, thumbnail: null, privacy: 'public', publishAt: DATE }, now)).toBeNull();
    expect(timeProblem({ title: null, thumbnail: null, privacy: 'private', publishAt: null }, now)).toBeNull();
  });
});

describe('"Not this one": decideFinal\'s REJECT', () => {
  const v = view();
  it('places: the title or thumbnail, or the whole episode, alone; parts of the video together', () => {
    const places = v.sendBack.places;
    expect(togglePlace([], 'OPENING', places)).toEqual(['OPENING']);
    expect(togglePlace(['OPENING'], 'S1', places)).toEqual(['OPENING', 'S1']);
    expect(togglePlace(['OPENING', 'S1'], 'PACKAGE', places)).toEqual(['PACKAGE']);
    expect(togglePlace(['PACKAGE'], 'S1', places)).toEqual(['S1']);
    expect(togglePlace(['S1'], 'S1', places)).toEqual([]);
    expect(needsKind(['S1'], places)).toBe(true);
    expect(needsKind(['PACKAGE'], places)).toBe(false);
  });

  it('the reason says where and which in plain words, then the owner\'s line; the cut seen is sent', () => {
    expect(rejectRequest(v, [], null, '')).toEqual({ input: null, problem: 'Tap where it is wrong.' });
    expect(rejectRequest(v, ['S1'], null, '')).toEqual({ input: null, problem: 'Say whether it is what is said or what is shown.' });
    expect(rejectRequest(v, ['OPENING', 'S1'], 'words', '  It says too little   about the rats. ').input).toEqual({
      decision: 'REJECT',
      cutId: CUT,
      reason: "The opening, The Hanoi rat bounty: what's said. It says too little about the rats.",
      target: ['COLD_OPEN', 'INTRO', 'S1'],
      kind: 'words',
    });
    expect(rejectRequest(v, ['PACKAGE'], 'visual', '').input).toEqual({ decision: 'REJECT', cutId: CUT, reason: 'The title or thumbnail.', target: ['PACKAGE'] });
    expect(rejectRequest(v, ['EPISODE'], null, '').input).toMatchObject({ target: ['EPISODE'], reason: 'The whole episode: stop it.' });
  });
});

describe('words and modes', () => {
  it('chapter times, dates in the phone\'s zone, the date input', () => {
    expect(chapterTime(0)).toBe('0:00');
    expect(chapterTime(72_400)).toBe('1:12');
    expect(chapterTime(1_104_000)).toBe('18:24');
    expect(chapterTime(3_723_000)).toBe('1:02:03');
    expect(whenWords('2026-12-07T17:00:00Z', { timeZone: 'Australia/Sydney' })).toBe('Tue 8 Dec, 4:00 am your time');
    expect(dayWords('2026-12-07T17:00:00Z', { timeZone: 'Australia/Sydney' })).toBe('Tue 8 Dec');
    expect(fromLocalInput(toLocalInput(DATE))).toBe(DATE);
    expect(fromLocalInput('not a time')).toBeNull();
  });

  it('a refusal in its own words, a cut named plainly', () => {
    expect(finalRefusal("Cut v2 is no longer the episode's newest (v3 is): look at cut v3 and decide on that")).toBe("This cut is no longer the episode's newest (v3 is): look at this cut and decide on that");
    expect(finalRefusal('The channel is not connected to its publishing account: connect it on the channel page first')).toBe('The channel is not connected to its publishing account: connect it on the channel page first');
  });

  it('the page: watch and approve, uploading, or out', () => {
    expect(finalMode({ status: 'AWAITING_APPROVAL', publication: null })).toBe('WATCH');
    expect(finalMode({ status: 'APPROVED', publication: null })).toBe('UPLOADING');
    expect(finalMode({ status: 'APPROVED', publication: { status: 'UPLOADING' } as never })).toBe('UPLOADING');
    expect(finalMode({ status: 'APPROVED', publication: { status: 'FAILED' } as never })).toBe('WATCH');
    expect(finalMode({ status: 'APPROVED', publication: { status: 'PUBLISHED' } as never })).toBe('OUT');
    expect(finalMode({ status: 'PUBLISHED', publication: null })).toBe('OUT');
    expect(finalMode({ status: 'PRODUCING', publication: null })).toBeNull();
  });

  it('a failed upload is headed by what the view says of it: one whose video went up never reads "did not go through"', () => {
    // The usual failure: the view's own headline, and approve again once its cause is fixed.
    expect(failedWords({ sentence: 'The upload did not go through' })).toEqual({ title: 'The upload did not go through', note: 'Approve it again below once the cause is fixed.' });
    // The video is on the channel though the upload is marked failed here: said so, and never "approve it again" alone.
    const out = failedWords({ sentence: UPLOAD_FAILURE_WORDS.videoOutSentence });
    expect(out).toEqual({ title: 'The video went up to YouTube, but its upload did not finish here', note: 'Before you approve it again, look at your channel: the video may already be on it.' });
    expect(`${out.title} ${out.note}`).not.toMatch(/did not go through/);
    // No sentence in the view: the page's own headline.
    expect(failedWords({ sentence: '' }).title).toBe(WATCH_WORDS.failedTitle);
  });

  it('a waiting upload is headed by what it waits for and when it is tried again, as the view says it', () => {
    const waits = 'YouTube asked us to wait: the upload is tried again by itself in about 2 hours';
    expect(uploadingTitleOf({ status: 'WAITING', sentence: waits })).toBe(waits);
    expect(uploadingTitleOf({ status: 'WAITING', sentence: 'The video is on YouTube: the last steps of its upload are being finished' })).toBe('The video is on YouTube: the last steps of its upload are being finished');
    expect(uploadingTitleOf({ status: 'UPLOADING', sentence: 'Uploading to YouTube…' })).toBe('Uploading to YouTube…');
    // Nothing from the view yet (approved a moment ago), or no sentence: the page's own.
    expect(uploadingTitleOf(null)).toBe(WATCH_WORDS.uploadingTitle);
    expect(uploadingTitleOf({ status: 'WAITING', sentence: ' ' })).toBe(WATCH_WORDS.waitingTitle);
    expect(uploadingTitleOf({ status: 'SCHEDULED', sentence: '' })).toBe('Uploading to YouTube…');
  });
});

describe("Making's filters with episodes", () => {
  const ep = (tone: string, slug = 'say-what') => ({ journey: { now: { tone } } as never, channel: { id: slug, slug, name: slug } });
  it('an open episode needs you (its journey says so, failures included) or is working; the ones out count under Out', () => {
    expect(episodeMatches(ep('YOU'), 'needs-you')).toBe(true);
    expect(episodeMatches(ep('FAILED'), 'needs-you')).toBe(true);
    expect(episodeMatches(ep('NOW'), 'running')).toBe(true);
    expect(episodeMatches(ep('NOW'), 'done')).toBe(false);
    expect(episodeCounts([ep('YOU'), ep('NOW'), ep('WAITING')], 2)).toEqual({ all: 5, 'needs-you': 1, running: 2, done: 2 });
  });

  it('"Next episode" for a channel with one out and none being made', () => {
    const out = [{ channel: { id: 'a', slug: 'say-what', name: 'Say What?' } }, { channel: { id: 'a', slug: 'say-what', name: 'Say What?' } }, { channel: { id: 'b', slug: 'other', name: 'Other' } }];
    expect(nextEpisodeChannels([ep('NOW', 'other')], out)).toEqual([{ slug: 'say-what', name: 'Say What?' }]);
  });
});
