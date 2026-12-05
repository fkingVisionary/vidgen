import { EpisodePitchInput, type EpisodeCountOption, type EpisodeHoldChoice, type EpisodePageView, type EpisodePickView, type MinuteRange } from '@docengine/core';
import { withLocal } from './format.ts';

/**
 * The New video sheet's plain words and rules (V3), kept pure: the owner's request as typed into step one, what the
 * bottom bar says, the picking of stories at Gate 1, the hold's choices without codes, and a refusal put under the
 * field it is about. Every sentence the sheet shows that the server does not send is here.
 */

/** A request's fields, as the sheet's step one holds them (all text, as typed). */
export interface PitchDraft {
  stories: number;
  /** "Set the length": both empty, or both set (minutes). */
  minMinutes: string;
  maxMinutes: string;
  topic: string;
  /** One story per line. */
  named: string;
  brief: string;
}

/** The fields a refusal can be about (`general`: the channel or the request as a whole). */
export type PitchField = 'stories' | 'length' | 'topic' | 'named' | 'brief' | 'general';

export const SHEET_WORDS = {
  title: 'New video',
  /** The header: "For Say What? · an episode of true stories". */
  forEpisode: 'an episode of true stories',
  forFilm: 'a film',
  change: 'Change',
  stepOne: 'What do you want?',
  stories: 'How many stories',
  setLength: 'Set the length',
  lengthNote: 'Leave it as it is unless you need a set length.',
  topic: 'A topic (optional)',
  topicPlaceholder: 'e.g. Fixes that backfired',
  named: 'Stories you want (optional)',
  namedNote: 'One per line. Each is checked as a real, documented story; if one cannot be confirmed, the studio asks you what to do before anything is made.',
  brief: 'Anything else for the writer (optional)',
  findStories: 'Find stories',
  finding: 'Finding your stories…',
  findingMore: 'Usually a few minutes. You can leave this page; the episode is on Making and Home while it is made.',
  pickTitle: (n: number) => `Pick ${n} ${n === 1 ? 'story' : 'stories'}`,
  pickOrder: 'told in the order you pick',
  youAsked: 'You asked for this',
  spares: 'The stories you do not pick are kept as spares, in case one does not check out.',
  start: 'Start',
  notThese: 'Not these, pitch again',
  notTheseReason: 'Why not these? (one line, the next pitch learns from it)',
  notTheseGo: 'Turn these down and start again',
  connect: 'Connect',
  notConnected: "YouTube isn't connected yet. You can make the video now; connect before you approve it.",
  filmTitle: 'What is it about?',
  filmTitleLabel: 'Title',
  filmTopicLabel: 'In one sentence',
} as const;

// ── Step one ─────────────────────────────────────────────────────────────────

/** The stories the owner named: one per line, trimmed, empty lines left out. */
export function namedLines(text: string): string[] {
  return text
    .split(/\r\n|\n|\r/)
    .map((l) => l.replace(/\t/g, ' ').trim())
    .filter((l) => l.length > 0);
}

/** "15" or "21.5": minutes as the sheet writes them. */
const minutes = (m: number) => (Number.isInteger(m) ? String(m) : m.toFixed(1).replace(/\.0$/, ''));

/** "about 15–21 min": a window of minutes, the half minutes rounded inwards. */
export function minutesWords(r: MinuteRange): string {
  const lo = Math.ceil(r.min);
  const hi = Math.max(lo, Math.floor(r.max));
  return lo === hi ? `about ${lo} min` : `about ${lo}–${hi} min`;
}

/** "$66" or "$66.50". */
export const dollars = (usd: number) => (Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`);

/** The length the owner set, as a window, or null when it is left to the format (both fields empty), or not a number. */
export function setLength(d: Pick<PitchDraft, 'minMinutes' | 'maxMinutes'>): MinuteRange | null {
  if (d.minMinutes.trim() === '' && d.maxMinutes.trim() === '') return null;
  const min = Number(d.minMinutes);
  const max = Number(d.maxMinutes);
  if (!Number.isFinite(min) || !Number.isFinite(max) || d.minMinutes.trim() === '' || d.maxMinutes.trim() === '') return null;
  return { min, max };
}

/** The request the sheet sends: only what the owner filled in. */
export function pitchRequest(d: PitchDraft): EpisodePitchInput {
  const named = namedLines(d.named);
  const length = setLength(d);
  return {
    stories: d.stories,
    ...(d.topic.trim() ? { topic: d.topic.trim() } : {}),
    ...(named.length ? { named } : {}),
    ...(d.brief.trim() ? { brief: d.brief.trim() } : {}),
    ...(length ? { runtimeMinutes: length } : {}),
  };
}

/**
 * What is wrong with the request before it is sent, under each field, in plain words: the contract's own rules (a
 * topic of 3 to 120 characters, each named story 3 to 200, a brief of at least 10), at most as many named stories as
 * the episode tells, and a set length inside the window the story count gives.
 */
export function pitchProblems(d: PitchDraft, window: MinuteRange | null): Partial<Record<PitchField, string>> {
  const out: Partial<Record<PitchField, string>> = {};
  const named = namedLines(d.named);
  if (named.length > d.stories) out.named = `${d.stories} stories have room for ${d.stories} named ${d.stories === 1 ? 'story' : 'stories'}: name fewer, or ask for more stories.`;
  const minSet = d.minMinutes.trim() !== '';
  const maxSet = d.maxMinutes.trim() !== '';
  if (minSet !== maxSet) out.length = 'Set both ends of the length, or neither.';
  else if (minSet) {
    const len = setLength(d);
    if (!len) out.length = 'The length is in minutes.';
    else if (len.min > len.max) out.length = 'The shorter end comes first.';
    else if (window && (len.min < window.min || len.max > window.max)) out.length = `${d.stories} stories run ${minutes(window.min)} to ${minutes(window.max)} minutes: set a length inside that.`;
  }
  if (d.brief.trim() && d.brief.trim().length < 10) out.brief = 'Write at least 10 characters for the writer, or leave it empty.';
  const parsed = EpisodePitchInput.safeParse(pitchRequest(d));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = fieldOfPath(issue.path.map(String));
      if (field === 'length' && out.length) continue;
      out[field] ??= sentence(issue.message);
    }
  }
  return out;
}

const sentence = (s: string) => {
  const t = s.trim();
  return t ? `${t[0]!.toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : t;
};

/** The field a request's path names (a validation issue's). */
export function fieldOfPath(path: readonly string[]): PitchField {
  const head = path[0];
  if (head === 'stories') return 'stories';
  if (head === 'runtimeMinutes') return 'length';
  if (head === 'topic') return 'topic';
  if (head === 'named') return 'named';
  if (head === 'brief') return 'brief';
  return 'general';
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * A refusal in the owner's words: no ids, no field names, no status words in brackets ("Say What? already has an
 * episode being pitched (…, pitched): decide it first" → "… being pitched: decide it first").
 */
export function plainRefusal(message: string): string {
  return message
    .replace(new RegExp(`^Episode ${UUID.source} `, 'i'), 'This episode ')
    .replace(new RegExp(`episode ${UUID.source}`, 'gi'), 'this episode')
    .replace(new RegExp(` \\(${UUID.source}, [a-z ]+\\)`, 'gi'), '')
    .replace(new RegExp(UUID.source, 'gi'), '')
    .replace(/ \(production\.\w+\)/g, '')
    .replace(/ — [^—]*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** The field a refusal of the pitch (409) is about, by what it says; anything else is about the request as a whole. */
export function refusalField(message: string): PitchField {
  if (/tells \d+ to \d+ stories/.test(message)) return 'stories';
  if (/has room for \d+ named stor/.test(message)) return 'named';
  if (/runs [\d.]+ to [\d.]+ minutes/.test(message)) return 'length';
  if (/^The topic "/.test(message)) return 'topic';
  return 'general';
}

/** A 400's first issue: its field, and its words. */
export function validationField(body: unknown): { field: PitchField; message: string } | null {
  const issues = (body as { issues?: { path?: string; message?: string }[] } | null)?.issues;
  const first = issues?.[0];
  if (!first) return null;
  return { field: fieldOfPath(String(first.path ?? '').split('.')), message: sentence(first.message ?? 'This is not accepted') };
}

/** Step one filled in again from an episode the owner turned down ("Not these, pitch again"). */
export function prefillFrom(p: Pick<EpisodePageView, 'storiesTarget' | 'topic' | 'brief' | 'asked' | 'runtimeMinutes'>, window: MinuteRange | null = null): PitchDraft {
  const own = window && (p.runtimeMinutes.min !== window.min || p.runtimeMinutes.max !== window.max);
  return {
    stories: p.storiesTarget,
    minMinutes: own ? minutes(p.runtimeMinutes.min) : '',
    maxMinutes: own ? minutes(p.runtimeMinutes.max) : '',
    topic: p.topic ?? '',
    named: p.asked.join('\n'),
    brief: p.brief ?? '',
  };
}

export const emptyDraft = (stories = 3): PitchDraft => ({ stories, minMinutes: '', maxMinutes: '', topic: '', named: '', brief: '' });

// ── The bottom bar ───────────────────────────────────────────────────────────

/** "3 stories · about 15–21 min" and "costs at most $66 (about A$95)": the bar says them as one line, joined by " · ". */
export function barWords(o: { stories: number | null; window: MinuteRange | null; capUsd: number | null }): { what: string; cost: string | null } {
  const what = [o.stories === null ? '1 film' : `${o.stories} ${o.stories === 1 ? 'story' : 'stories'}`, o.window ? minutesWords(o.window) : null].filter(Boolean).join(' · ');
  return { what, cost: o.capUsd === null ? null : `costs at most ${withLocal(dollars(o.capUsd), o.capUsd)}` };
}

/** The count's option (its window and cap), or null. */
export const countOption = (counts: readonly EpisodeCountOption[], stories: number) => counts.find((c) => c.stories === stories) ?? null;

// ── Picking (Gate 1) ─────────────────────────────────────────────────────────

/** The owner's named stories that were confirmed: in, first, in the owner's order. */
export const pinnedPicks = (picks: readonly EpisodePickView[]) => picks.filter((p) => p.pinned);

/** A tap on a story: picked → not picked; not picked → picked last, while there is room (a pinned one never moves). */
export function togglePick(picked: readonly string[], key: string, room: number): string[] {
  if (picked.includes(key)) return picked.filter((k) => k !== key);
  if (picked.length >= room) return [...picked];
  return [...picked, key];
}

/** Its number in the told order (pinned first, then the picked, in the order tapped), or null. */
export function pickNumber(picks: readonly EpisodePickView[], picked: readonly string[], key: string): number | null {
  const order = [...pinnedPicks(picks).map((p) => p.key), ...picked];
  const i = order.indexOf(key);
  return i < 0 ? null : i + 1;
}

/** Start is offered once the pinned and the picked make the count (at once when the owner named them all), and no named story waits for an answer. */
export function startEnabled(o: { pinned: number; picked: number; count: number; waiting: boolean }): boolean {
  return !o.waiting && o.pinned + o.picked === o.count;
}

/** What the owner still has to do before Start, in one line (null: nothing). */
export function startHint(o: { pinned: number; picked: number; count: number; waiting: boolean }): string | null {
  if (o.waiting) return 'Answer the story above first.';
  const left = o.count - o.pinned - o.picked;
  if (left > 0) return `Pick ${left} more ${left === 1 ? 'story' : 'stories'}.`;
  if (left < 0) return `Pick ${-left} fewer.`;
  return null;
}

/** "Hanoi, 1902": where and when, as the hook card's small line. */
export const placeYear = (p: Pick<EpisodePickView, 'place' | 'year'>) => [p.place, p.year].filter((x) => x && x.trim()).join(', ');

/** A denial needs a reason of at least 10 characters (the next pitch learns from it). */
export const denialProblem = (reason: string): string | null => (reason.trim().length >= 10 ? null : 'Say why in a few words (at least 10 characters): the next pitch learns from it.');

// ── Holds ────────────────────────────────────────────────────────────────────

/** A hold's choice as its button says it: its own label, without candidate keys ("Swap in K2 "…" for "…"" → "Swap in "…" for "…""). */
export function choiceLabel(c: Pick<EpisodeHoldChoice, 'label'>): string {
  return c.label
    .replace(/\bK[1-9]\d?\b\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** The named stories that wait for the owner's answer (not confirmed, or being looked for again). */
export const waitingNamed = (p: Pick<EpisodePageView, 'named'>) => p.named.filter((s) => s.status === 'MISSING' || s.status === 'LOOKING');

/** The choices of the open hold that are about one named story (by its number). */
export const choicesFor = (p: Pick<EpisodePageView, 'openHold'>, named: number) => (p.openHold?.choices ?? []).filter((c) => c.named === named);
