import { CONFIRM_NO_COPY, EPISODE_FINAL_WORDS, UPLOAD_FAILURE_WORDS, type EpisodeFinalView, type EpisodeRemakeFigure } from '@docengine/core';
import { QueryClient, QueryClientProvider, QueryObserver, type QueryObserverOptions } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotThisOneSheet, SendBackButton, Uploading, WatchApprove, WentOut } from './components/episode/WatchApprove.tsx';
import {
  CONFIRM_SETTLE_MS,
  WATCH_WORDS,
  accountSaid,
  againLines,
  approveRequest,
  asksAccount,
  asksForNoCopy,
  beforePublic,
  chapterTime,
  confirmRows,
  dayWords,
  episodeCounts,
  episodeMatches,
  failedWords,
  figureWords,
  finalMode,
  finalRefusal,
  fromLocalInput,
  initialChoice,
  musicCredits,
  needsKind,
  nextEpisodeChannels,
  offersCheck,
  rejectRequest,
  sendBackTap,
  timeProblem,
  toLocalInput,
  togglePlace,
  uploadHeldBy,
  uploadingTitleOf,
  whenWords,
  type SendBackStep,
} from './episode-final-plan.ts';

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
  package: { id: 'p', titles: ['A title', 'B title', 'C title'], proposedTitle: 'A title', thumbnails: [], proposedThumbnail: 'subject-dominant', description: '', tags: [], creditsNote: null },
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
    again: {},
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

describe('what sending it back costs, and its second tap (KI-989)', () => {
  const recorded = (usd: number, minutes: number): EpisodeRemakeFigure => ({ basis: 'RECORDED', usd, minutes });
  const usual = (usd: number, minutes: number): EpisodeRemakeFigure => ({ basis: 'USUAL', usd, minutes });
  const unknown: EpisodeRemakeFigure = { basis: 'UNKNOWN', usd: null, minutes: null };
  const base = view();
  const v = view({
    sendBack: {
      ...base.sendBack,
      places: [
        ...base.sendBack.places.slice(0, 3),
        { key: 'S2', label: "Diocletian's price edict", target: ['S2'], segment: true },
        { key: 'LINKS', label: 'The links between stories', target: ['T1'], segment: true },
        { key: 'ENDING', label: 'The ending', target: ['CONCLUSION'], segment: true },
        base.sendBack.places[3]!,
      ],
      again: {
        PACKAGE: { words: usual(0.75, 5), visual: usual(0.75, 5) },
        S1: { words: recorded(30.5, 270), visual: recorded(24.1, 190) },
        S2: { words: usual(22.7, 150), visual: usual(15.15, 90) },
        OPENING: { words: unknown, visual: recorded(1.2, 25) },
        LINKS: { words: unknown, visual: recorded(1.2, 25) },
        ENDING: { words: unknown, visual: recorded(1.2, 25) },
      },
    },
  });

  it('a figure recorded, a usual one and one not known are each said to be that', () => {
    expect(figureWords(recorded(24.1, 190))).toBe('about $24.10 and 3 h 10 min of work, as before');
    expect(figureWords(usual(15, 90))).toBe('usually about $15 and 1 h 30 min of work');
    expect(figureWords(unknown)).toBe('what it costs and how long it takes is not known yet');
    // Half known: the other half is said to be missing, never left out or guessed.
    expect(figureWords({ basis: 'USUAL', usd: null, minutes: 90 })).toBe('the cost is not known yet and usually about 1 h 30 min of work');
    expect(figureWords({ basis: 'RECORDED', usd: 3, minutes: null })).toBe('about $3, as before, and how long it takes is not known yet');
    // Review: interrupted work has its money on record and not its time: the typical time is said to be typical.
    expect(figureWords({ basis: 'RECORDED', usd: 21.5, minutes: 90, usualMinutes: true })).toBe('about $21.50, as before, and usually about 1 h 30 min of work');
    // A few seconds are a minute, never "0 s".
    expect(figureWords(recorded(0.2, 0))).toBe('about $0.20 and 1 min of work, as before');
  });

  it("each picked place has its line, with both answers' figures until the owner said which it is", () => {
    expect(againLines(v, [], null)).toEqual([]);
    expect(againLines(v, ['PACKAGE'], null)).toEqual([{ label: 'The title or thumbnail', text: 'usually about $0.75 and 5 min of work' }]);
    expect(againLines(v, ['S1'], null)).toEqual([
      { label: 'The Hanoi rat bounty', text: "What's said: about $30.50 and 4 h 30 min of work, as before. What's shown: about $24.10 and 3 h 10 min of work, as before" },
    ]);
    expect(againLines(v, ['S1'], 'visual')).toEqual([{ label: 'The Hanoi rat bounty', text: 'about $24.10 and 3 h 10 min of work, as before' }]);
    // Stopping it makes nothing.
    expect(againLines(v, ['EPISODE'], null)).toEqual([]);
    // A figure the server did not send is not known.
    expect(againLines(view(), ['S1'], 'words')[0]!.text).toBe('what it costs and how long it takes is not known yet');
  });

  it("several places: their sum, the presenter's parts counted once, and a part that is not known said as a least", () => {
    expect(againLines(v, ['S1', 'S2'], 'visual').at(-1)).toEqual({ label: 'Together', text: 'about $39.25 and 4 h 40 min of work' });
    // The opening, the links and the ending are one piece of work.
    expect(againLines(v, ['OPENING', 'LINKS', 'ENDING'], 'visual')).toEqual([{ label: 'The opening, The links between stories, The ending', text: 'about $1.20 and 25 min of work, as before' }]);
    expect(againLines(v, ['OPENING', 'S2', 'ENDING'], 'visual')).toEqual([
      { label: 'The opening, The ending', text: 'at most about $1.20 and 25 min of work, as before' },
      { label: "Diocletian's price edict", text: 'usually about $15.15 and 1 h 30 min of work' },
      { label: 'Together', text: 'about $16.35 and 1 h 55 min of work' },
    ]);
    expect(againLines(v, ['OPENING', 'S2'], 'words').at(-1)).toEqual({ label: 'Together', text: 'at least $22.70 and 2 h 30 min of work' });
    // Nothing known at all: no sum of nothing.
    expect(againLines(view(), ['OPENING', 'S1'], 'words')).toHaveLength(2);
  });

  it('one tap starts nothing, a double tap is one tap, and the second one starts one fix', () => {
    const first = sendBackTap({ at: 'PICK' }, { ready: true, busy: false, now: 1_000 });
    expect(first).toEqual({ step: { at: 'CONFIRM', openedAt: 1_000 }, send: false });
    // The second half of a double tap lands on the same place.
    expect(sendBackTap(first.step, { ready: true, busy: false, now: 1_200 })).toEqual({ step: first.step, send: false });
    expect(sendBackTap(first.step, { ready: true, busy: false, now: 1_000 + CONFIRM_SETTLE_MS })).toEqual({ step: first.step, send: true });
    // While it is being sent, and with something still missing, a tap does nothing.
    expect(sendBackTap(first.step, { ready: true, busy: true, now: 9_000 }).send).toBe(false);
    expect(sendBackTap({ at: 'PICK' }, { ready: false, busy: false, now: 1_000 })).toEqual({ step: { at: 'PICK' }, send: false });
    // Many taps, as the sheet takes them: one fix.
    let step: SendBackStep = { at: 'PICK' };
    let sent = 0;
    for (const now of [0, 100, 700, 750, 5_000]) {
      const tap = sendBackTap(step, { ready: true, busy: sent > 0, now });
      step = tap.step;
      if (tap.send) sent++;
    }
    expect(sent).toBe(1);
    expect(WATCH_WORDS.nothingUntilConfirm).toBe('Nothing is spent until you confirm.');
  });
});

describe('what goes out with the video, and what to check before it is public (KI-989)', () => {
  const description = 'Fixes that backfired.\n\nChapters\n0:00 Cold open\n\nSources\nThe Hanoi rat bounty\n- A page: https://example.org\n\nMusic\n- Music: The Swan (Library), https://example.org/swan\n- Music: 2PM (Library), https://example.org/2pm\n\nMade with AI-generated pictures.';
  const pkg = { ...view().package!, description, tags: ['true stories'], thumbnails: [{ layout: 'subject-dominant', url: '/api/media/t', text: 'PAID FOR TAILS' }] };
  const NOW = Date.parse('2026-12-05T10:00:00Z');
  const out = (o: Partial<NonNullable<EpisodeFinalView['publication']>>) => ({ status: 'PUBLISHED', privacy: 'private', publishAt: null, ...o }) as NonNullable<EpisodeFinalView['publication']>;

  it('reads the music credits from the description, and nothing else', () => {
    expect(musicCredits(description)).toEqual(['Music: The Swan (Library), https://example.org/swan', 'Music: 2PM (Library), https://example.org/2pm']);
    expect(musicCredits('A story about Music\n\nSources\n- Music: a history')).toEqual([]);
    expect(musicCredits('')).toEqual([]);
  });

  it('before the upload: the music licence, the description, the thumbnail', () => {
    const list = beforePublic({ package: pkg, publication: null }, 'WATCH', NOW);
    expect(list).toEqual({
      title: 'Before you make it public',
      items: [
        'The music: make sure its licence allows a video that earns money. The description credits 2 pieces.',
        'The description and the tags: open them above and read them once.',
        'The thumbnail: tap it to see it large.',
      ],
    });
    // No thumbnail was drawn: nothing to tap. No credit: said, never "2 pieces".
    expect(beforePublic({ package: { ...pkg, thumbnails: [], description: '' }, publication: null }, 'WATCH', NOW).items).toEqual([
      'The music: the description credits none. If there is music in the video, make sure its licence allows a video that earns money, and add its credit.',
      'The description and the tags: open them above and read them once.',
    ]);
    // No package yet: nothing is said of a description that is not there.
    expect(beforePublic({ package: null, publication: null }, 'WATCH', NOW).items).toEqual(['The music: make sure its licence allows a video that earns money.']);
  });

  it('after the upload the music licence is still on it, with what the credits leave out', () => {
    const after = beforePublic({ package: { ...pkg, creditsNote: 'The credit of some of the music could not be looked up: one track is no longer in the music library.' }, publication: out({}) }, 'AFTER', NOW);
    expect(after.title).toBe('Before you make it public');
    expect(after.items).toEqual([
      'The music: make sure its licence allows a video that earns money. The description credits 2 pieces.',
      'The credit of some of the music could not be looked up: one track is no longer in the music library.',
      'Copyright: open the video in YouTube Studio and see that nobody claims its music.',
    ]);
    // Uploading, unlisted, or public on a date still ahead: not public yet. Public: it says so.
    const title = (p: Parameters<typeof out>[0]) => beforePublic({ package: pkg, publication: out(p) }, 'AFTER', NOW).title;
    expect(title({ status: 'UPLOADING', privacy: 'public' })).toBe('Before you make it public');
    expect(title({ privacy: 'unlisted' })).toBe('Before you make it public');
    expect(title({ privacy: 'public', publishAt: '2026-12-08T17:00:00Z' })).toBe('Before you make it public');
    expect(title({ privacy: 'public', publishAt: '2026-12-01T17:00:00Z' })).toBe('It is public: check these now');
    expect(title({ privacy: 'public' })).toBe('It is public: check these now');
  });
});

describe('the YouTube account, asked again (KI-989)', () => {
  const long = view({ canApprove: false, cannotApprove: EPISODE_FINAL_WORDS.cannot.longUploads, account: { ...view().account, longUploads: false } });
  const words = EPISODE_FINAL_WORDS.account;

  it('is asked once a connected account waits for the owner, and "Check again" is there while long videos are refused', () => {
    expect(asksAccount(long)).toBe(true);
    expect(asksAccount(view({ account: { ...view().account, connected: false } }))).toBe(false);
    expect(asksAccount(view({ account: { ...view().account, configured: false } }))).toBe(false);
    expect(asksAccount(view({ cut: null }))).toBe(false);
    expect(asksAccount(view({ cut: { ...view().cut!, stale: true } }))).toBe(false);
    expect(offersCheck(long)).toBe(true);
    expect(offersCheck(view())).toBe(false);
    expect(offersCheck(view({ cannotApprove: EPISODE_FINAL_WORDS.cannot.notConnected }))).toBe(false);
    expect(EPISODE_FINAL_WORDS.cannot.longUploads).toContain(WATCH_WORDS.checkAgain);
    expect(WATCH_WORDS.verifyHref).toContain('youtube.com/verify');
  });

  it("answers the owner's tap whatever came of it, and is silent by itself unless something is wrong", () => {
    const check = (o: { answered?: boolean; signInEnded?: boolean; sentence: string }) => ({ check: { answered: true, signInEnded: false, ...o } });
    expect(accountSaid('OWNER', check({ sentence: words.notYet }))).toBe(words.notYet);
    expect(accountSaid('OWNER', check({ sentence: words.ready }))).toBe(words.ready);
    expect(accountSaid('PAGE', check({ sentence: words.notYet }))).toBeNull();
    expect(accountSaid('PAGE', check({ sentence: words.ready }))).toBeNull();
    // Not answered, or a sign-in that ended: said, whoever asked.
    expect(accountSaid('PAGE', check({ answered: false, sentence: words.notAsked }))).toBe(words.notAsked);
    expect(accountSaid('PAGE', check({ signInEnded: true, sentence: words.signInEnded }))).toBe(words.signInEnded);
    // The request itself failed: the page stays as it is and says so; one who may not ask reads nothing of it.
    expect(accountSaid('PAGE', { error: { message: 'Failed to fetch' } })).toBe(words.notAsked);
    expect(accountSaid('PAGE', { error: { message: 'Only the owner can do this', status: 403 } })).toBeNull();
    expect(accountSaid('OWNER', { error: { message: 'Only the owner can do this', status: 403 } })).toBe('Only the owner can do this');
  });
});

describe('the page itself, as the server would draw it (KI-989)', () => {
  const html = (el: ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client: new QueryClient() }, el)));
  const description = 'Fixes that backfired.\n\nMusic\n- Music: The Swan (Library)\n\nMade with AI-generated pictures.';
  const pkg = { ...view().package!, description, tags: ['true stories', 'history'], thumbnails: [{ layout: 'subject-dominant', url: '/api/media/t', text: 'PAID FOR TAILS' }] };
  const publication = (o: Partial<NonNullable<EpisodeFinalView['publication']>>): EpisodeFinalView['publication'] => ({
    id: 'pub', status: 'UPLOADING', sentence: 'Sending it to YouTube (1.8 GB)', title: 'A title', privacy: 'private', publishAt: null, url: null, uploadedAt: null, error: null, thumbnailSet: false, thumbnailSentence: null, thumbnailNote: null, looksAgainAt: null, ...o,
  });

  it('Watch and approve: a closed fold with the description, the tags and the credits, and the list with the licence', () => {
    const out = html(createElement(WatchApprove, { v: view({ package: pkg }) }));
    // Closed: the page grows by one line, and the buttons stay where they were.
    expect(out).toMatch(/<details class="[^"]*" data-goes-out="true"><summary/);
    expect(out).toContain('Made with AI-generated pictures.');
    expect(out).toContain('true stories, history');
    expect(out).toMatch(/data-credits="true"><li>Music: The Swan \(Library\)<\/li><\/ul>/);
    expect(out).toContain('data-before-public="WATCH"');
    expect(out).toContain('make sure its licence allows a video that earns money');
    // A tap on the picture opens it large; picking is its own control, under it.
    expect(out).toMatch(/<button type="button"[^>]*data-thumbnail-open="subject-dominant"><img/);
    expect(out).toMatch(/<label[^>]*><input type="radio"[^>]* name="thumbnail"/);
    // Captions burned into the picture: the view gives no file, and the player gets no track.
    expect(out).not.toContain('<track');
    // Nothing in the way: nothing to check again.
    expect(out).not.toContain('data-check-again');
  });

  it('long videos refused: what to do on YouTube, and "Check again"', () => {
    const out = html(createElement(WatchApprove, { v: view({ canApprove: false, cannotApprove: EPISODE_FINAL_WORDS.cannot.longUploads, account: { ...view().account, longUploads: false } }) }));
    expect(out).toContain('Your YouTube account cannot take videos over 15 minutes yet. Confirm it by phone at youtube.com/verify, then press “Check again” here.');
    expect(out).toMatch(/<a href="https:\/\/www\.youtube\.com\/verify"[^>]*data-verify/);
    expect(out).toMatch(/<button[^>]*data-check-again="true">Check again<\/button>/);
  });

  it('while it uploads: the step, a spinner only while something goes on, and the list still there', () => {
    const v = view({ status: 'APPROVED', package: pkg, publication: publication({}) });
    const going = html(createElement(Uploading, { v }));
    expect(going).toContain('Sending it to YouTube (1.8 GB)');
    expect(going).toContain('animate-spin');
    const looksAgainAt = new Date(Date.now() + 20 * 60_000).toISOString();
    const dead = html(createElement(Uploading, { v: { ...v, publication: publication({ looksAgainAt, sentence: 'The upload was interrupted. The studio looks at it again by itself in about 20 minutes' }) } }));
    expect(dead).toMatch(/The upload was interrupted\. The studio looks at it again by itself at about \d{1,2}:\d\d [ap]m/);
    expect(dead).not.toContain('animate-spin');
    for (const out of [going, dead]) expect(out).toContain('data-before-public="AFTER"');
  });

  it('once it is out, the list stands beside the video, where the pilot is told how to make it public', () => {
    const v = view({ status: 'PUBLISHED', pilot: true, package: pkg, publication: publication({ status: 'PUBLISHED', sentence: 'Out on YouTube, private', url: 'https://www.youtube.com/watch?v=video-1', thumbnailSet: true }) });
    const out = html(createElement(WentOut, { v }));
    expect(out).toContain('data-pilot-private="true"');
    expect(out).toContain('Before you make it public');
    expect(out).toContain('make sure its licence allows a video that earns money');
    expect(out).toContain('see that nobody claims its music');
  });
});

describe('what the page does by itself, and at a tap (KI-989, review)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** The page drawn once with a client of its own, and the requests that go out. A test draws no effects: it opens the page's queries itself. */
  const opened = (v: EpisodeFinalView, answer: () => Response) => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/display') return Response.json({ currency: null });
      sent.push(`${init?.method ?? 'GET'} ${url}`);
      return answer();
    });
    const client = new QueryClient();
    client.setQueryData(['episode-final', v.episodeId], v);
    renderToStaticMarkup(createElement(MemoryRouter, null, createElement(QueryClientProvider, { client }, createElement(WatchApprove, { v }))));
    const query = client.getQueryCache().find({ queryKey: ['episode-account', v.episodeId] });
    return { sent, client, open: () => new QueryObserver(client, query!.options as QueryObserverOptions).subscribe(() => undefined), query };
  };
  const said = { answered: true, signInEnded: false, sentence: 'test' };

  it('asks YouTube once as it opens, and then reads itself again', async () => {
    const p = opened(view(), () => Response.json(said));
    // Drawing it asks nothing; opening it does.
    expect(p.sent).toEqual([]);
    const close = p.open();
    await vi.waitFor(() => expect(p.query!.state.data).toEqual(said));
    expect(p.sent).toEqual(['POST /api/episodes/e/final/account']);
    expect(p.client.getQueryState(['episode-final', 'e'])!.isInvalidated).toBe(true);
    close();
    // Opened again later: asked again.
    const later = p.open();
    await vi.waitFor(() => expect(p.query!.state.fetchStatus).toBe('idle'));
    expect(p.sent).toHaveLength(2);
    later();
  });

  it('asks nothing where there is no account to ask of, and once only when the request fails', async () => {
    const none = opened(view({ account: { ...view().account, connected: false } }), () => Response.json(said));
    const close = none.open();
    await Promise.resolve();
    expect([none.sent, none.query!.state.fetchStatus]).toEqual([[], 'idle']);
    close();
    const down = opened(view(), () => Response.json({ message: 'test' }, { status: 503 }));
    const shut = down.open();
    await vi.waitFor(() => expect(down.query!.state.status).toBe('error'));
    expect(down.sent).toHaveLength(1);
    shut();
  });

  it('"Not this one": the sheet draws the button that asks first; one tap sends nothing, the second one sends once', () => {
    const client = new QueryClient();
    const sheet = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(NotThisOneSheet, { v: view(), onClose: () => undefined })));
    expect(sheet).toMatch(/<button[^>]* disabled=""[^>]* data-send-back="PICK">Send it back to be fixed<\/button>/);
    vi.useFakeTimers({ toFake: ['Date'] });
    let step: SendBackStep = { at: 'PICK' };
    let sent = 0;
    const busy = { current: false };
    /** The button as it stands now, tapped. */
    const tap = (o: { ready?: boolean } = {}) => {
      const button = SendBackButton({ step, stop: false, ready: o.ready ?? true, sending: false, busy, onStep: (s) => (step = s), onSend: () => sent++ });
      (button.props as { onClick: () => void }).onClick();
      return [(step as SendBackStep).at, sent];
    };
    expect(tap({ ready: false })).toEqual(['PICK', 0]);
    expect(tap()).toEqual(['CONFIRM', 0]);
    // The second half of a double tap.
    expect(tap()).toEqual(['CONFIRM', 0]);
    vi.setSystemTime(Date.now() + CONFIRM_SETTLE_MS);
    expect(tap()).toEqual(['CONFIRM', 1]);
    // On its way: more taps send nothing more.
    vi.setSystemTime(Date.now() + 5_000);
    expect(tap()).toEqual(['CONFIRM', 1]);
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

  it('an interrupted upload is headed by when the studio looks at it again, on the phone\'s own clock (KI-989)', () => {
    const p = { status: 'UPLOADING' as const, sentence: 'The upload was interrupted. The studio looks at it again by itself in about 20 minutes', looksAgainAt: '2026-12-05T03:35:00Z', url: null };
    const at = { timeZone: 'Australia/Sydney', now: Date.parse('2026-12-05T03:15:00Z') };
    expect(uploadingTitleOf(p, at)).toBe('The upload was interrupted. The studio looks at it again by itself at about 2:35 pm');
    expect(uploadingTitleOf({ ...p, url: 'https://www.youtube.com/watch?v=video-1' }, at)).toBe('The video is on YouTube, but the last steps of its upload were interrupted. The studio looks at it again by itself at about 2:35 pm');
    // The time has come: no time that has passed is named.
    expect(uploadingTitleOf(p, { ...at, now: Date.parse('2026-12-05T03:36:00Z') })).toBe('The upload was interrupted. The studio looks at it again by itself');
    // One that goes on says its step.
    expect(uploadingTitleOf({ ...p, sentence: 'Sending it to YouTube (1.8 GB)', looksAgainAt: null }, at)).toBe('Sending it to YouTube (1.8 GB)');
  });

  it('KI-990: an upload that waits for its paused channel says so, and one under way or already out does not', () => {
    const words = 'You approved it, but Say What? is paused: the upload to YouTube waits until it is resumed';
    const of = (channel: EpisodeFinalView['channel']['status'], status: 'SCHEDULED' | 'WAITING' | 'UPLOADING', url: string | null = null) =>
      uploadHeldBy({ channel: { status: channel }, publication: { status, url }, cannotApprove: words });
    for (const status of ['SCHEDULED', 'WAITING'] as const) expect(of('PAUSED', status)).toBe(words);
    expect(of('ACTIVE', 'SCHEDULED')).toBeNull();
    // It finishes whatever its channel is now; so do the last steps of one that is on YouTube.
    expect(of('PAUSED', 'UPLOADING')).toBeNull();
    expect(of('PAUSED', 'WAITING', 'https://www.youtube.com/watch?v=video-1')).toBeNull();
    expect(uploadHeldBy({ channel: { status: 'PAUSED' }, publication: null, cannotApprove: words })).toBeNull();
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
    // KI-989: no saved stories wait in the New video sheet; what it does offer is a topic or the studio's own stories.
    expect(WATCH_WORDS.nextEpisodeNote).toBe('Pick a topic, or let the studio suggest stories');
    const out = [{ channel: { id: 'a', slug: 'say-what', name: 'Say What?' } }, { channel: { id: 'a', slug: 'say-what', name: 'Say What?' } }, { channel: { id: 'b', slug: 'other', name: 'Other' } }];
    expect(nextEpisodeChannels([ep('NOW', 'other')], out)).toEqual([{ slug: 'say-what', name: 'Say What?' }]);
  });
});
