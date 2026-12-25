import { ACTIVITY_WORDS, ATTENTION_GROUPS, ATTENTION_WORDS, PROGRESS_WORDS, compareAttention, fillWords, runningWords, type ActivityLine, type AttentionCard, type AttentionGroup, type InboxView } from '@docengine/core';
import { spanWords, usd } from './making-plan.ts';

/**
 * The pure half of Home's "Needs you" queue and the Activity page: the cards under their headings, how long each has
 * waited, which action a card offers and how, the empty queue's sentence, the badge, and the feed's lines. No React,
 * no fetch, no clock of its own. Every word comes from core (ATTENTION_WORDS, ACTIVITY_WORDS, PROGRESS_WORDS) or from
 * the response; the durations and money are written as the Making board writes them (spanWords, usd).
 */

// ── The queue ──────────────────────────────────────────────────────────────

export interface CardGroup {
  group: AttentionGroup;
  title: string;
  cards: AttentionCard[];
}

/**
 * The cards under their headings, most urgent first (failed, stopped, passed to you, your decisions), each group in
 * the queue's one order (core's compareAttention: the oldest first). A group with no card is left out.
 */
export function groupCards(cards: readonly AttentionCard[]): CardGroup[] {
  const sorted = cards.slice().sort(compareAttention);
  return ATTENTION_GROUPS.map((group) => ({ group, title: ATTENTION_WORDS.groups[group], cards: sorted.filter((c) => c.group === group) })).filter((g) => g.cards.length > 0);
}

/** "for 3 h": how long a card has waited, against the server's clock. Null when the moment is unknown or ahead. */
export function waitedWords(sinceIso: string | null | undefined, nowMs: number): string | null {
  const from = sinceIso ? Date.parse(sinceIso) : Number.NaN;
  if (Number.isNaN(from) || from > nowMs + 60_000) return null;
  return fillWords(ATTENTION_WORDS.since, { span: spanWords(Math.max(0, nowMs - from) / 1000) });
}

/** A link the card's button follows: a page of the dashboard (with the part of it), or a place on Home itself. */
export interface CardLink {
  label: string;
  to: string;
}

/**
 * What a card offers. A link (almost every card): its page and anchor, and the one sentence why when it stands where a
 * call would spend past the cap. A call (Retry of the job that failed a film): the path to POST, its price in words
 * (an estimate; a mock film's says so), the question asked once before it is made, and the quieter link beside it.
 */
export type CardOffer = { mode: 'link'; link: CardLink; note: string | null } | { mode: 'call'; label: string; post: string; price: string | null; confirm: string; also: CardLink | null };

export function cardOffer(card: Pick<AttentionCard, 'actions' | 'subject'> & Partial<Pick<AttentionCard, 'mock'>>): CardOffer {
  const [first, second] = card.actions;
  if (!first) return { mode: 'link', link: { label: PROGRESS_WORDS.actions.OPEN, to: card.subject.href }, note: null };
  if (first.post === null) return { mode: 'link', link: { label: first.label, to: first.href }, note: first.note ?? null };
  const price = first.priceUsd !== null && first.priceUsd > 0 ? fillWords(card.mock === true ? ATTENTION_WORDS.priceMock : ATTENTION_WORDS.price, { usd: usd(first.priceUsd) }) : null;
  return {
    mode: 'call',
    label: first.label,
    post: first.post,
    price,
    // Never a call without its question: an answer that carries none is asked with the button and its price.
    confirm: first.confirm ?? [first.label, price].filter((x): x is string => x !== null).join('. '),
    also: second && second.post === null ? { label: second.label, to: second.href } : null,
  };
}

/** What a screen reader hears for a card's button: the action, and what it is about ("Open: The Bank of Amsterdam"). */
export const actionWords = (label: string, card: Pick<AttentionCard, 'subject'>) => fillWords(ATTENTION_WORDS.actionFor, { action: label, title: card.subject.title });

/** Which notes Home shows over its two lists: a list's note says a card opens it, so it shows only when one does. */
export function listNotes(cards: readonly Pick<AttentionCard, 'actions'>[]): { ideas: boolean; videos: boolean } {
  const opens = (prefix: string) => cards.some((c) => c.actions.some((a) => a.href.startsWith(prefix)));
  return { ideas: opens('/#idea-'), videos: opens('/#video-') };
}

/** The id of the place on Home a link opens ("/#idea-1" → "idea-1"), or null for any other page. */
export function homePlace(to: string): string | null {
  return to.startsWith('/#') ? decodeURIComponent(to.slice(2)) : null;
}

/** What the empty queue says: its line, and an episode's own lines with the way to it. */
export interface EmptyQueue {
  text: string;
  episodes: { id: string; text: string; link: CardLink }[];
}

/**
 * The empty queue: "Nothing needs you. 3 productions are running." KI-976: that nothing needs the owner is said only
 * when every open episode's own page agrees. One whose page still lists something for them, which no card says (a paused
 * channel's), is named in that page's own sentence, with a link to it, and the line says only what is running.
 */
export function emptyQueue(attention: Pick<InboxView['attention'], 'running' | 'episodes'>): EmptyQueue {
  const running = runningWords(attention.running);
  const episodes = (attention.episodes ?? []).map((e) => ({
    id: e.id,
    text: fillWords(ATTENTION_WORDS.emptyEpisode, { title: e.title, sentence: e.sentence }),
    link: { label: ATTENTION_WORDS.actions.OPEN_EPISODE, to: e.href },
  }));
  return { text: episodes.length ? running : `${ATTENTION_WORDS.empty} ${running}`, episodes };
}

/** What the badge says to a screen reader: "1 thing needs you", "10 things need you". */
export const badgeWords = (n: number) => (n === 1 ? ATTENTION_WORDS.badge.one : fillWords(ATTENTION_WORDS.badge.many, { n }));

/** The Home badge: the number of cards (the server's count; the cards themselves while an older server answers). */
export function badgeCount(inbox: Partial<Pick<InboxView, 'cards' | 'attention'>> | undefined): number {
  return inbox?.attention?.count ?? inbox?.cards?.length ?? 0;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * A refused call, in one plain sentence: a retry queued already in core's words; any other refusal is the server's
 * reason without the ids it names ("(01a…)").
 */
export function callFailedWords(reason: string): string {
  if (/already queued or running/i.test(reason)) return ATTENTION_WORDS.retry.running;
  const plain = reason
    .replace(new RegExp(`\\s*\\([^()]*${UUID}[^()]*\\)`, 'gi'), '')
    .replace(new RegExp(`\\b(job|project)?\\s*${UUID}`, 'gi'), '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([:;,.])/g, '$1')
    .trim();
  return fillWords(ATTENTION_WORDS.callFailed, { reason: plain || reason });
}

// ── The activity feed ──────────────────────────────────────────────────────

/** "12:04" today, "Tue 3 Dec, 12:04" before: when a line happened, in the browser's own time zone. */
export function whenWords(iso: string, nowMs: number, locale?: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const now = new Date(nowMs);
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  const time = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return time;
  const day = at.toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return `${day}, ${time}`;
}

/** The day heading a line sits under ("Tuesday 3 December"), so a long feed reads by day. */
export function dayKey(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`;
}

export function dayWords(iso: string, locale?: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

/** The lines grouped by the day they happened on, newest first (the server's order is kept). */
export function linesByDay(lines: readonly ActivityLine[], locale?: string): { key: string; title: string; lines: ActivityLine[] }[] {
  const days: { key: string; title: string; lines: ActivityLine[] }[] = [];
  for (const line of lines) {
    const key = dayKey(line.at);
    const last = days[days.length - 1];
    if (last && last.key === key) last.lines.push(line);
    else days.push({ key, title: dayWords(line.at, locale), lines: [line] });
  }
  return days;
}

/** Who did it, in the feed's words. */
export const whoWords = (line: Pick<ActivityLine, 'who'>) => ACTIVITY_WORDS.who[line.who];

/** What it cost, when known ("$0.15"); null when nothing was recorded. Sub-cent costs read as "<$0.01". */
export function costWords(costUsd: number | null): string | null {
  if (costUsd === null || !Number.isFinite(costUsd)) return null;
  if (costUsd > 0 && costUsd < 0.005) return '<$0.01';
  return usd(costUsd);
}
