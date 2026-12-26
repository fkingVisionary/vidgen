import {
  CONFIRM_NO_COPY,
  EPISODE_FINAL_WORDS,
  EPISODE_PRESENTER_PLACES,
  UPLOAD_FAILURE_WORDS,
  type EpisodeAccountCheckView,
  type EpisodeApproveInput,
  type EpisodeFinalPackageView,
  type EpisodeFinalPublicationView,
  type EpisodeFinalView,
  type EpisodeOutView,
  type EpisodePrivacy,
  type EpisodeRejectInput,
  type EpisodeRemakeFigure,
  type EpisodeSendBackPlace,
  type EpisodeSummaryView,
} from '@docengine/core';
import { dollars, plainRefusal } from './episode-plan.ts';
import { withLocal } from './format.ts';
import { spanWords } from './making-plan.ts';

/**
 * The pure half of Watch and approve (05) and Making's Out tab (08): what the card sends at Gate 2, the "Not this one"
 * reason in decideFinal's shape, the chapter and date words. No React, no fetch; every function takes the time it needs.
 */

/** The page's own words (the API's sentences are in core's EPISODE_FINAL_WORDS). */
export const WATCH_WORDS = {
  chip: 'Ready to watch',
  title: 'Title',
  thumbnail: 'Thumbnail',
  pickOne: (n: number) => `pick one of ${n}`,
  approve: 'Approve',
  notThis: 'Not this one',
  nothingUntil: 'Nothing goes out until you tap Approve.',
  change: 'Change',
  done: 'Done',
  noDate: 'At once, when the upload ends',
  connectFirst: EPISODE_FINAL_WORDS.cannot.notConnected,
  connect: 'Connect YouTube',
  // KI-989: the account asked again, for one that could not take long videos when it was last read.
  verify: 'Confirm it on YouTube',
  verifyHref: 'https://www.youtube.com/verify',
  checkAgain: 'Check again',
  checking: 'Asking YouTube…',
  // KI-989: what goes out with the video, and was never shown.
  goesOut: 'The description, tags and music credits',
  goesOutNote: 'This is what goes out with the video. If something in it is wrong, tap “Not this one”, then “The title or thumbnail”, and say what.',
  description: 'Description',
  tags: 'Tags',
  noTags: 'It goes out with no tags.',
  credits: 'Music credits',
  creditsNote: 'They stand in the description, under “Music”.',
  noCredits: 'The description credits no music.',
  // A thumbnail, large.
  lookCloser: (style: string) => `Look at the thumbnail “${style}” larger`,
  useThis: 'Use this one',
  thisOne: 'This is the one picked',
  close: 'Close',
  // The confirm sheet.
  confirmTitle: 'Upload this episode?',
  confirmChannel: 'Channel',
  confirmAccount: 'YouTube account',
  confirmTitleRow: 'Title',
  confirmThumbnail: 'Thumbnail',
  confirmPrivacy: 'Privacy',
  confirmTime: 'Time',
  upload: 'Upload to YouTube',
  /** The tick a second upload needs (asksForNoCopy): the owner's word, given after they have looked. */
  noCopy: 'I looked in YouTube Studio: the channel holds no copy of this video.',
  uploading: 'Sending…',
  back: 'Back',
  accountUnknown: 'Connected (name not known)',
  accountNotConnected: 'not connected yet',
  // Not this one.
  whatWrong: 'What is wrong?',
  where: 'Where',
  which: 'Is it what is said, or what is shown?',
  line: 'Anything to add? (optional)',
  linePlaceholder: 'e.g. The rats story drags in the middle',
  sendBack: 'Send it back to be fixed',
  // KI-989: what it costs, and the second tap.
  confirmSendBack: 'Send it back to be fixed?',
  confirmStop: 'Stop this episode?',
  yesSendBack: 'Yes, send it back',
  yesStop: 'Yes, stop it',
  againCost: 'Making it again',
  nothingUntilConfirm: 'Nothing is spent until you confirm.',
  thenChecked: 'The episode is then put together and checked again, which takes a little more. If the work needs more than the budget allows, the studio asks you first.',
  stopIt: 'Stop this episode',
  stopWarning: 'This stops the episode for good: nothing of it goes out, and its stories are not used again.',
  pickPlace: 'Tap where it is wrong.',
  pickKind: 'Say whether it is what is said or what is shown.',
  // After the tap.
  uploadingTitle: 'Uploading to YouTube…',
  uploadingNote: 'This page updates on its own. You can leave it.',
  /** The headlines where the view gives no sentence of its own (uploadingTitleOf, failedWords). */
  waitingTitle: EPISODE_FINAL_WORDS.publication.WAITING,
  failedTitle: EPISODE_FINAL_WORDS.publication.FAILED,
  failedNote: 'Approve it again below once the cause is fixed.',
  /** A failed upload whose video did go up: "approve it again" alone would have the owner send a video that may be out. */
  failedVideoOutNote: 'Before you approve it again, look at your channel: the video may already be on it.',
  outTitle: 'Out on YouTube',
  scheduledTitle: (when: string) => `Uploaded: public on ${when}`,
  openOnYouTube: 'Open on YouTube',
  pilotPrivate: 'To make it public, change it to Public in YouTube Studio, or ask the lead to.',
  wentOutAs: (privacy: EpisodePrivacy) => (privacy === 'public' ? 'Public on YouTube' : privacy === 'unlisted' ? 'Unlisted on YouTube: only people with the link' : 'Private on YouTube: only you can see it'),
  finalCost: 'Final cost',
  spentSoFar: 'Spent so far',
  sentBack: 'Sent back to be fixed. The next cut comes here when it is ready.',
  // The Out tab.
  goingOutNext: 'Going out next',
  nothingScheduled: 'Nothing scheduled.',
  out: 'Out',
  costReport: 'Cost report',
  nextEpisode: (channel: string) => `Next ${channel} episode`,
  // KI-989: it said "Your saved stories are waiting in New video", and that sheet lists no saved stories.
  nextEpisodeNote: 'Pick a topic, or let the studio suggest stories',
  newEpisode: 'New',
} as const;

/** A chapter's start: "1:12", "18:24", "1:02:03". */
export function chapterTime(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "Tue 8 Dec, 4:00 am your time" (in the phone's own zone). */
export function whenWords(iso: string, o: { timeZone?: string } = {}): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(o.timeZone ? { timeZone: o.timeZone } : {}) });
  return `${day}, ${clockWords(iso, o)} your time`;
}
/** "2:35 pm" (in the phone's own zone). */
export const clockWords = (iso: string, o: { timeZone?: string } = {}): string =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(o.timeZone ? { timeZone: o.timeZone } : {}) }).toLowerCase();

/** "Tue 8 Dec" (in the phone's own zone). */
export const dayWords = (iso: string, o: { timeZone?: string } = {}) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(o.timeZone ? { timeZone: o.timeZone } : {}) });

const pad = (n: number) => String(n).padStart(2, '0');
/** An ISO time as a datetime-local input's value, in the phone's zone. */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** A datetime-local input's value (the phone's zone) as ISO; null when it is not a time. */
export function fromLocalInput(value: string): string | null {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** What the owner chose on the card. */
export interface FinalChoice {
  title: string | null;
  thumbnail: string | null;
  privacy: EpisodePrivacy;
  /** When it goes public (public only). */
  publishAt: string | null;
}

/** The card's first state: the proposed title and thumbnail, and the privacy the approval will really use. */
export const initialChoice = (v: EpisodeFinalView): FinalChoice => ({
  title: v.package?.proposedTitle ?? null,
  thumbnail: v.package?.proposedThumbnail ?? null,
  privacy: v.privacy.privacy,
  publishAt: v.privacy.privacy === 'public' ? v.privacy.publishAt : null,
});

/** Why the chosen time cannot be sent (the Publisher refuses a time less than a minute ahead), else null. */
export function timeProblem(c: FinalChoice, now: number): string | null {
  if (c.privacy !== 'public' || !c.publishAt) return null;
  return new Date(c.publishAt).getTime() < now + 5 * 60_000 ? 'Pick a time at least a few minutes from now' : null;
}

/**
 * The approval the card sends. From episode 2 the privacy and the time are sent explicitly (SW-028: an omitted privacy
 * would go out as the channel's default); a public one with its date, a private or unlisted one with none (a date
 * would make it public then). The pilot sends what the card shows (private, no date); decideFinal enforces it anyway.
 * `noCopy`: the owner's own tick that the channel holds no copy (asksForNoCopy), never sent without it.
 */
export function approveRequest(v: EpisodeFinalView, c: FinalChoice, noCopy = false): EpisodeApproveInput {
  const privacy: EpisodePrivacy = v.privacy.fixed ? v.privacy.privacy : c.privacy;
  const publishAt = privacy === 'public' && !v.privacy.fixed ? c.publishAt : null;
  return {
    decision: 'APPROVE',
    cutId: v.cut!.id,
    ...(c.title ? { title: c.title } : {}),
    ...(c.thumbnail ? { thumbnail: c.thumbnail } : {}),
    privacy,
    ...(publishAt ? { publishAt } : {}),
    ...(noCopy ? { checkedNoCopy: true } : {}),
  };
}

/** What goes on the confirm sheet's privacy and time rows. */
export function confirmRows(v: EpisodeFinalView, c: FinalChoice): { privacy: string; time: string } {
  const privacy: EpisodePrivacy = v.privacy.fixed ? v.privacy.privacy : c.privacy;
  const words = EPISODE_FINAL_WORDS.privacy;
  const time = privacy === 'public' && c.publishAt && !v.privacy.fixed ? whenWords(c.publishAt) : WATCH_WORDS.noDate;
  return { privacy: privacy === 'public' ? (c.publishAt && !v.privacy.fixed ? words.public : words.publicNow) : words[privacy], time };
}

/** "Not this one": the places picked. The title or thumbnail, or the whole episode, stand alone; parts of the video go together. */
export function togglePlace(picked: readonly string[], key: string, places: readonly EpisodeSendBackPlace[]): string[] {
  const place = places.find((p) => p.key === key);
  if (!place) return [...picked];
  if (picked.includes(key)) return picked.filter((k) => k !== key);
  if (!place.segment) return [key];
  const segments = new Set(places.filter((p) => p.segment).map((p) => p.key));
  return [...picked.filter((k) => segments.has(k)), key];
}

/** Whether what is said or shown is asked: only for parts of the video. */
export const needsKind = (picked: readonly string[], places: readonly EpisodeSendBackPlace[]) => picked.some((k) => places.find((p) => p.key === k)?.segment);

/**
 * The rejection "Not this one" sends, in decideFinal's shape: the cut seen, the target (the places' segments, or
 * PACKAGE, or EPISODE), what kind for parts of the video, and the reason in the owner's words: where and which, then
 * their own line. Null while something is missing (`problem` says what).
 */
export function rejectRequest(v: EpisodeFinalView, picked: readonly string[], kind: 'words' | 'visual' | null, line: string): { input: EpisodeRejectInput | null; problem: string | null } {
  const places = v.sendBack.places.filter((p) => picked.includes(p.key));
  if (!v.cut || places.length === 0) return { input: null, problem: WATCH_WORDS.pickPlace };
  const segment = places.some((p) => p.segment);
  if (segment && !kind) return { input: null, problem: WATCH_WORDS.pickKind };
  const target = places.flatMap((p) => p.target);
  const kindLabel = segment && kind ? v.sendBack.kinds.find((k) => k.kind === kind)?.label : null;
  const where = places.map((p) => p.label).join(', ');
  const own = line.trim().replace(/\s+/g, ' ');
  let reason = `${where}${kindLabel ? `: ${kindLabel.toLowerCase()}` : ''}.${own ? ` ${own}` : ''}`;
  if (reason.length < 10) reason = `${reason} Not right yet.`;
  return {
    input: { decision: 'REJECT', cutId: v.cut.id, reason: reason.slice(0, 2000), target: target as EpisodeRejectInput['target'], ...(segment && kind ? { kind } : {}) },
    problem: null,
  };
}

// ── What sending it back costs (KI-989) ──────────────────────────────────────

/**
 * A figure in words: "about $24.10 (about A$35) and 3 h 10 min of work, as before". What is not known is said, never
 * guessed, and a typical time beside money on record is said to be typical. "Before", not "last time": the story's
 * dearest render, which stands for a new storyboard's, need not be its last.
 */
export function figureWords(f: EpisodeRemakeFigure): string {
  if (f.usd === null && f.minutes === null) return 'what it costs and how long it takes is not known yet';
  const lead = f.basis === 'USUAL' ? 'usually about ' : 'about ';
  const cost = f.usd === null ? 'the cost is not known yet' : `${lead}${withLocal(dollars(f.usd), f.usd)}`;
  const work = f.minutes === null ? null : `${spanWords(Math.max(1, f.minutes) * 60)} of work`;
  if (f.basis === 'RECORDED' && (work === null || f.usualMinutes)) return `${cost}, as before, and ${work === null ? 'how long it takes is not known yet' : `usually about ${work}`}`;
  const time = work === null ? 'how long it takes is not known yet' : `${f.usd === null ? lead : ''}${work}`;
  return `${cost} and ${time}${f.basis === 'RECORDED' ? ', as before' : ''}`;
}

const UNKNOWN: EpisodeRemakeFigure = { basis: 'UNKNOWN', usd: null, minutes: null };
/** One line of the sheet: what is made again, and what that costs and takes. */
export interface AgainLine {
  label: string;
  text: string;
}

/**
 * What making the picked places again costs and takes, a line each, and their sum where there are several. The
 * presenter's places share their figures, so they share a line and are counted once: for some of them, what is shown
 * costs at most that. Until the owner said whether it is what is said or shown, both are given, so the choice is made
 * knowing what each costs.
 */
export function againLines(v: Pick<EpisodeFinalView, 'sendBack'>, picked: readonly string[], kind: 'words' | 'visual' | null): AgainLine[] {
  const places = v.sendBack.places.filter((p) => picked.includes(p.key) && p.key !== 'EPISODE');
  const presenter = places.filter((p) => EPISODE_PRESENTER_PLACES.includes(p.key));
  const groups = places.filter((p) => !presenter.includes(p) || p === presenter[0]).map((p) => ({ key: p.key, segment: p.segment, label: (p === presenter[0] ? presenter : [p]).map((x) => x.label).join(', ') }));
  const of = (key: string, k: 'words' | 'visual') => v.sendBack.again[key]?.[k] ?? UNKNOWN;
  const some = presenter.length > 0 && presenter.length < v.sendBack.places.filter((p) => EPISODE_PRESENTER_PLACES.includes(p.key)).length;
  const words = (key: string, k: 'words' | 'visual') => {
    const said = figureWords(of(key, k));
    return some && k === 'visual' && key === presenter[0]!.key && said.startsWith('about ') ? `at most ${said}` : said;
  };
  const lines = groups.map((g): AgainLine => {
    if (!g.segment) return { label: g.label, text: figureWords(of(g.key, 'words')) };
    if (kind) return { label: g.label, text: words(g.key, kind) };
    return { label: g.label, text: v.sendBack.kinds.map((k) => `${k.label}: ${words(g.key, k.kind)}`).join('. ') };
  });
  if (groups.length < 2 || !kind) return lines;
  const figures = groups.map((g) => of(g.key, kind));
  const sum = (known: (number | null)[]) => ({ whole: known.every((n) => n !== null), n: known.reduce<number>((a, b) => a + (b ?? 0), 0) });
  const money = sum(figures.map((f) => f.usd));
  const time = sum(figures.map((f) => f.minutes));
  // A part that is not known makes the sum a least, never less than it says.
  const about = (whole: boolean) => (whole ? 'about ' : 'at least ');
  const cost = money.n > 0 ? `${about(money.whole)}${withLocal(dollars(money.n), money.n)}` : null;
  const work = time.n > 0 ? `${cost && money.whole === time.whole ? '' : about(time.whole)}${spanWords(time.n * 60)} of work` : null;
  const text = [cost, work].filter(Boolean).join(' and ');
  return text ? [...lines, { label: 'Together', text }] : lines;
}

/** "Not this one" in two steps (KI-989): the first tap asks, the second sends. `openedAt`: when it began to ask. */
export type SendBackStep = { at: 'PICK' } | { at: 'CONFIRM'; openedAt: number };
/** The second tap counts only after this long: the button lies where the first one was, and a double tap is one tap. */
export const CONFIRM_SETTLE_MS = 600;
export function sendBackTap(step: SendBackStep, o: { ready: boolean; busy: boolean; now: number }): { step: SendBackStep; send: boolean } {
  if (!o.ready || o.busy) return { step, send: false };
  if (step.at === 'PICK') return { step: { at: 'CONFIRM', openedAt: o.now }, send: false };
  return { step, send: o.now - step.openedAt >= CONFIRM_SETTLE_MS };
}

// ── What goes out with the video, and what to check before it is public (KI-989) ──

/** The music credits of a description: the lines under its "Music" heading, as composeEpisodeDescription writes them. */
export function musicCredits(description: string): string[] {
  const block = description.split(/\n{2,}/).find((b) => /^Music\n- /.test(b));
  return block ? block.split('\n').slice(1).map((l) => l.replace(/^- /, '')) : [];
}

/**
 * "Before you make it public": on the page where the owner approves, while it uploads, and beside the video once it is
 * out, which is where the pilot's owner is told to change it to Public. The music's licence is on it every time: the
 * studio cannot settle that, and it was written only in the library's own notes.
 */
export function beforePublic(v: { package: Pick<EpisodeFinalPackageView, 'description' | 'thumbnails' | 'creditsNote'> | null; publication: Pick<EpisodeFinalPublicationView, 'status' | 'privacy' | 'publishAt'> | null }, stage: 'WATCH' | 'AFTER', now: number): { title: string; items: string[] } {
  const p = v.publication;
  const isPublic = stage === 'AFTER' && p?.status === 'PUBLISHED' && p.privacy === 'public' && !(p.publishAt && Date.parse(p.publishAt) > now);
  const credits = v.package ? musicCredits(v.package.description).length : 0;
  // Without a package there is no description on the page: nothing is said of one.
  const music = !v.package
    ? 'The music: make sure its licence allows a video that earns money.'
    : credits
      ? `The music: make sure its licence allows a video that earns money. The description credits ${credits === 1 ? 'one piece' : `${credits} pieces`}.`
      : 'The music: the description credits none. If there is music in the video, make sure its licence allows a video that earns money, and add its credit.';
  return {
    title: isPublic ? 'It is public: check these now' : 'Before you make it public',
    items:
      stage === 'WATCH'
        ? [music, ...(v.package ? ['The description and the tags: open them above and read them once.'] : []), ...(v.package?.thumbnails.length ? ['The thumbnail: tap it to see it large.'] : [])]
        : [music, ...(v.package?.creditsNote ? [v.package.creditsNote] : []), 'Copyright: open the video in YouTube Studio and see that nobody claims its music.'],
  };
}

// ── The YouTube account, asked again (KI-989) ────────────────────────────────

/** Whether the account is worth asking about as the page opens: there is one, and the video waits for the owner. */
export const asksAccount = (v: Pick<EpisodeFinalView, 'account' | 'cut'>): boolean => v.account.configured && v.account.connected && !!v.cut && !v.cut.stale;

/** Whether the page offers "Check again": the one thing in the way is what YouTube said of long videos. */
export const offersCheck = (v: Pick<EpisodeFinalView, 'cannotApprove'>): boolean => v.cannotApprove === EPISODE_FINAL_WORDS.cannot.longUploads;

/**
 * What the page says of a look at the account. The owner's own tap always gets an answer. The look the page makes by
 * itself is silent when all is well, or when this person may not ask (a refusal is not theirs to read about), and says
 * so when YouTube could not be asked or no longer accepts the sign-in.
 */
export function accountSaid(by: 'OWNER' | 'PAGE', r: { check: EpisodeAccountCheckView } | { error: { message: string; status?: number } }): string | null {
  if ('check' in r) return by === 'OWNER' || !r.check.answered || r.check.signInEnded ? r.check.sentence : null;
  if (by === 'OWNER') return finalRefusal(r.error.message);
  return r.error.status === 401 || r.error.status === 403 ? null : EPISODE_FINAL_WORDS.account.notAsked;
}

/**
 * A failed upload's headline and the line under it. The view's own sentence where it gives one: a failed upload that
 * holds a video says the video went up ("The upload did not go through" is false of it), and the line under it then
 * says to look at the channel first, never only to approve again.
 */
export function failedWords(p: Pick<EpisodeFinalPublicationView, 'sentence'>): { title: string; note: string } {
  const title = p.sentence?.trim() || WATCH_WORDS.failedTitle;
  return { title, note: title === UPLOAD_FAILURE_WORDS.videoOutSentence ? WATCH_WORDS.failedVideoOutNote : WATCH_WORDS.failedNote };
}

/**
 * The headline while the episode is approved and not out yet: the view's own sentence where it gives one (a wait says
 * what it waits for and when it is tried again, in the words every other page uses), else the page's own. An
 * interrupted upload (KI-989) is said with the time of the next look on the phone's own clock, which the server does
 * not know; one that is due already, with none.
 */
export function uploadingTitleOf(
  p: (Pick<EpisodeFinalPublicationView, 'status' | 'sentence'> & Partial<Pick<EpisodeFinalPublicationView, 'looksAgainAt' | 'url'>>) | null | undefined,
  o: { now?: number; timeZone?: string } = {},
): string {
  if (p?.looksAgainAt) {
    const w = EPISODE_FINAL_WORDS.uploading;
    const ahead = Date.parse(p.looksAgainAt) > (o.now ?? Date.now());
    return (p.url ? w.interruptedOut : w.interrupted).replace('{when}', ahead ? ` at about ${clockWords(p.looksAgainAt, o)}` : '');
  }
  return p?.sentence?.trim() || (p?.status === 'WAITING' ? WATCH_WORDS.waitingTitle : WATCH_WORDS.uploadingTitle);
}

/**
 * KI-990: an approved upload that has not started and will not while its channel is paused (or archived): the view's own
 * sentence about it, in place of "Uploading…" (null: it goes on, or its video is on YouTube already).
 */
export const uploadHeldBy = (v: Pick<EpisodeFinalView, 'cannotApprove'> & { channel: Pick<EpisodeFinalView['channel'], 'status'>; publication: Pick<EpisodeFinalPublicationView, 'status' | 'url'> | null }): string | null =>
  v.channel.status !== 'ACTIVE' && v.publication && !v.publication.url && ['SCHEDULED', 'WAITING'].includes(v.publication.status) ? v.cannotApprove : null;

/** What the episode's page shows: watching and deciding, the upload going on, or what went out. */
export type FinalMode = 'WATCH' | 'UPLOADING' | 'OUT' | null;
export function finalMode(v: Pick<EpisodeFinalView, 'status' | 'publication'>): FinalMode {
  if (v.status === 'AWAITING_APPROVAL') return 'WATCH';
  if (v.status === 'APPROVED') return v.publication?.status === 'FAILED' ? 'WATCH' : v.publication?.status === 'PUBLISHED' ? 'OUT' : 'UPLOADING';
  if (v.status === 'PUBLISHED') return 'OUT';
  return null;
}

/**
 * The server asks whether the channel already holds a copy (an earlier upload ended without saying): the sheet then
 * offers that confirmation. Before this the sentence asked for it and the page had nowhere to give it, so a cut whose
 * upload had been interrupted could not go out from the studio at all.
 */
export const asksForNoCopy = (message: string): boolean => message.includes(CONFIRM_NO_COPY);

/** A refusal of the decision, as it comes (its words), with a cut named as "this cut" rather than by its version. */
export const finalRefusal = (message: string) =>
  plainRefusal(message)
    .replace(/^Cut v\d+(?:'s)?/, (m) => (m.endsWith("'s") ? "This cut's" : 'This cut'))
    .replace(/\bcut v\d+/gi, 'this cut');

// ── Making's filters with episodes (08) ──────────────────────────────────────

type BoardKey = 'all' | 'needs-you' | 'running' | 'done';

/** An open episode under Making's filter: it needs the owner (its journey says so, failures included), or it is working. Never "Out": that is the Out list. */
export function episodeMatches(e: Pick<EpisodeSummaryView, 'journey'>, filter: BoardKey): boolean {
  const needs = e.journey.now.tone === 'YOU' || e.journey.now.tone === 'FAILED';
  if (filter === 'all') return true;
  if (filter === 'needs-you') return needs;
  if (filter === 'running') return !needs;
  return false;
}

/** The filter's counts the episodes add: the open ones under their filter, the ones out under Out. */
export function episodeCounts(open: readonly Pick<EpisodeSummaryView, 'journey'>[], outCount: number): Record<BoardKey, number> {
  const c: Record<BoardKey, number> = { all: open.length + outCount, 'needs-you': 0, running: 0, done: outCount };
  for (const e of open) for (const f of ['needs-you', 'running'] as const) if (episodeMatches(e, f)) c[f]++;
  return c;
}

/** The channels whose episode is out and none is being made: "Next <channel> episode" (each once, newest out first). */
export function nextEpisodeChannels(open: readonly Pick<EpisodeSummaryView, 'channel'>[], out: readonly Pick<EpisodeOutView, 'channel'>[]): { slug: string; name: string }[] {
  const making = new Set(open.map((e) => e.channel.slug));
  const seen = new Set<string>();
  return out.flatMap((o) => {
    if (making.has(o.channel.slug) || seen.has(o.channel.slug)) return [];
    seen.add(o.channel.slug);
    return [{ slug: o.channel.slug, name: o.channel.name }];
  });
}
