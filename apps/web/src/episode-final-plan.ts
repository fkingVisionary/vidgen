import { CONFIRM_NO_COPY, EPISODE_FINAL_WORDS, UPLOAD_FAILURE_WORDS, type EpisodeApproveInput, type EpisodeFinalPublicationView, type EpisodeFinalView, type EpisodeOutView, type EpisodePrivacy, type EpisodeRejectInput, type EpisodeSendBackPlace, type EpisodeSummaryView } from '@docengine/core';
import { plainRefusal } from './episode-plan.ts';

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
  nextEpisodeNote: 'Your saved stories are waiting in New video',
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
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...(o.timeZone ? { timeZone: o.timeZone } : {}) }).toLowerCase();
  return `${day}, ${time} your time`;
}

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
 * what it waits for and when it is tried again, in the words every other page uses), else the page's own.
 */
export const uploadingTitleOf = (p: Pick<EpisodeFinalPublicationView, 'status' | 'sentence'> | null | undefined): string =>
  p?.sentence?.trim() || (p?.status === 'WAITING' ? WATCH_WORDS.waitingTitle : WATCH_WORDS.uploadingTitle);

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
