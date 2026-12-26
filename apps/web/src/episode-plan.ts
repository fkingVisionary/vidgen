import {
  EPISODE_CAP_BOUNDS,
  EPISODE_CAP_LOCKED,
  EpisodePitchInput,
  OWNER_HOLD_WORDS,
  lowestCapUsd,
  sentenceEndMarks,
  usdToMicros,
  writtenWords,
  type EpisodeCapChange,
  type EpisodeCountOption,
  type EpisodeNeedView,
  type EpisodePageView,
  type EpisodePickView,
  type EpisodeStatus,
  type EpisodeStoryLineView,
  type EpisodeTopicIdeasView,
  type LaneStepState,
  type MinuteRange,
} from '@docengine/core';
import { withLocal } from './format.ts';
import type { ConfirmWords } from './lifecycle-plan.ts';

/**
 * The New video sheet's plain words and rules (V3), kept pure: the owner's request as typed into step one (a topic,
 * how many stories, how many to suggest), what the bottom bar says, the picking of stories at Gate 1 and asking for
 * more, the hold's choices without codes, and a refusal put under the field it is about. Every sentence the sheet
 * shows that the server does not send is here.
 */

/** A request's fields, as the sheet's step one holds them (all text, as typed). */
export interface PitchDraft {
  stories: number;
  /** How many stories the studio researches for the owner to pick from: from the story count to SUGGEST_MAX. */
  suggest: number;
  /** "Set the length": both empty, or both set (minutes). */
  minMinutes: string;
  maxMinutes: string;
  topic: string;
  /** One story per line. */
  named: string;
  brief: string;
}

/** The fields a refusal can be about (`general`: the channel or the request as a whole). */
export type PitchField = 'stories' | 'suggest' | 'length' | 'topic' | 'named' | 'brief' | 'general';

export const SHEET_WORDS = {
  title: 'New video',
  /** The header: "For Say What? · an episode of true stories". */
  forEpisode: 'an episode of true stories',
  forFilm: 'a film',
  change: 'Change',
  topic: "What's it about?",
  topicNote: "Leave it empty and we'll choose a theme.",
  topicPlaceholder: 'e.g. Fixes that backfired',
  /** The topic ideas under the field (TOPICS-1). */
  topicIdeas: 'Topic ideas',
  pickTopic: 'Pick a topic…',
  freshIdeas: 'Fresh ideas',
  gettingIdeas: 'Getting topic ideas…',
  gettingFresh: 'Getting ideas…',
  ideasFailed: "Couldn't get topic ideas just now. Type your own, or leave it empty.",
  stories: 'How many stories',
  setLength: 'Set the length',
  lengthNote: 'Leave it as it is unless you need a set length.',
  suggest: 'How many to suggest',
  suggestNote: "We'll research this many real stories for you to pick from.",
  named: 'Have specific stories in mind?',
  namedNote: 'One per line. Each is checked as a real, documented story; if one cannot be confirmed, the studio asks you what to do before anything is made.',
  brief: 'Anything else for the writer',
  optional: 'optional',
  findStories: 'Find stories',
  finding: 'Finding your stories…',
  findingNote: 'Usually a few minutes. You can leave this page; the episode is on Making and Home while it is made.',
  pickTitle: (n: number) => `Pick ${n} ${n === 1 ? 'story' : 'stories'}`,
  pickOrder: 'told in the order you pick',
  youAsked: 'You asked for this',
  /** KI-910: on a hold about one story's render, the link to that story's video. */
  watchFirst: 'Watch it first',
  spares: 'The stories you do not pick are kept as spares, in case one does not check out.',
  start: 'Start',
  suggestMore: 'Suggest more',
  suggestMoreHow: 'How many more',
  suggestMoreNote: 'A note for the writer (optional)',
  suggestMoreNotePlaceholder: 'e.g. more from Asia',
  suggestMoreGo: (n: number) => `Find ${n} more`,
  findingMore: (n: number | null) => (n === null ? 'Finding more stories…' : `Finding ${n} more ${n === 1 ? 'story' : 'stories'}…`),
  askedMore: (n: number | null) => (n === null ? 'You asked for more stories' : `You asked for ${n} more ${n === 1 ? 'story' : 'stories'}`),
  findingMoreNote: 'They will join the list here. You can start once they are in.',
  /** PITCH-1's own refusal while an ask is answered (EpisodeService.decide's 409): Start says it before it is tapped. */
  findingMoreStart: "We're still finding more stories for this episode: pick once they are in",
  asksLeft: (n: number) => (n === 1 ? '1 more ask left' : `${n} more asks left`),
  noAsksLeft: 'You have asked for more stories as many times as you can on this episode.',
  topUpEmpty: 'That ask found no new stories.',
  topUpAdded: (n: number) => `That ask added ${n} ${n === 1 ? 'story' : 'stories'}.`,
  topUpFailed: 'That ask stopped with an error. It does not count: you can ask again.',
  lookingStart: (line: string) => `We are looking again for “${line}”: you can start once the look is done.`,
  answerFirst: 'Answer the story above first.',
  pickFull: (room: number) => `You have picked ${room}: tap a picked story to change.`,
  startedAlready: 'This episode has already started.',
  channelOff: (name: string, status: 'PAUSED' | 'ARCHIVED') =>
    status === 'PAUSED' ? `${name} is paused: make it active again on its page to start this episode.` : `${name} is archived: nothing new is made for it.`,
  notThese: 'Not these, pitch again',
  notTheseReason: 'Why not these? (one line, the next pitch learns from it)',
  notTheseGo: 'Turn these down and start again',
  connect: 'Connect',
  notConnected: "YouTube isn't connected yet. You can make the video now; connect before you approve it.",
  episodesOff: 'Episodes are switched off for now',
  episodesOffNote: (name: string) => `${name} makes episodes of true stories, and they cannot be started until episodes are switched on. Nothing has been started.`,
  channelNotActive: (name: string, status: 'PAUSED' | 'ARCHIVED') =>
    status === 'PAUSED' ? `${name} is paused, so nothing new can be started on it. Make it active again on its page first.` : `${name} is archived, so nothing new is made for it.`,
  channelUnknown: (ref: string, instead: string | null) =>
    instead ? `There is no channel called “${ref}”. This is for ${instead} instead: tap Change to pick another.` : `There is no channel called “${ref}”.`,
  topicSetAside: (theme: string) => `You turned down “${theme}”: that theme is set aside for 90 days, so ask for another one (or leave it empty).`,
  details: 'Details',
  mayCost: (about: string) => `May spend about ${about}`,
  confirmSpend: (what: string, about: string) => `${what}? This may spend about ${about}.`,
  confirmYes: 'Yes, go ahead',
  confirmNo: 'Not now',
  filmTitle: 'What is it about?',
  filmTitleLabel: 'Title',
  filmTopicLabel: 'In one sentence',
} as const;

// ── Which channel, and what it makes ─────────────────────────────────────────

/** The part of a channel's guide that says what it makes (the stored guide: GET /api/channels/:ref/guide). */
export interface GuideFormats {
  content: { profile?: { editorial?: { defaultFormat?: string; formats?: readonly { key?: string }[] } } | null };
}

/**
 * What a channel makes, by its guide alone, as the episode service reads it: anthology episodes when its default
 * format is the anthology, else single films (no guide: films). Never by whether episodes are switched on: with them
 * off, an anthology channel still makes no single films.
 */
export function guideMakes(guide: GuideFormats | null | undefined): 'EPISODE' | 'FILM' {
  return (guide?.content.profile?.editorial?.defaultFormat ?? 'SINGLE_FILM') === 'ANTHOLOGY' ? 'EPISODE' : 'FILM';
}

/**
 * The channel New video is for: the one asked for by its slug (whatever its status: a paused one is said so), else
 * the first active channel that makes episodes, else the first active one. `unknown`: the slug asked for is no channel.
 */
export function sheetChannel<C extends { slug: string; status: string }>(channels: readonly C[], wanted: string | null, makes: (slug: string) => 'EPISODE' | 'FILM' | null): { channel: C | null; unknown: boolean } {
  if (wanted) {
    const named = channels.find((c) => c.slug === wanted);
    if (named) return { channel: named, unknown: false };
  }
  const active = channels.filter((c) => c.status === 'ACTIVE');
  return { channel: active.find((c) => makes(c.slug) === 'EPISODE') ?? active[0] ?? null, unknown: wanted !== null };
}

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

/** How many stories the studio suggests at most, and by default (never fewer than the episode tells). */
export const SUGGEST_MAX = 12;
export const SUGGEST_DEFAULT = 8;

/** A suggestion count kept from the story count to SUGGEST_MAX (the stepper's bounds). */
export const clampSuggest = (n: number, stories: number) => Math.min(SUGGEST_MAX, Math.max(stories, Math.round(n)));

/** The pitch body the sheet sends: the contract's fields, and how many stories to suggest. */
export type PitchRequest = EpisodePitchInput & { suggest: number };

/** The request the sheet sends: the story count and how many to suggest, and only what else the owner filled in. */
export function pitchRequest(d: PitchDraft): PitchRequest {
  const named = namedLines(d.named);
  const length = setLength(d);
  return {
    stories: d.stories,
    suggest: d.suggest,
    ...(d.topic.trim() ? { topic: d.topic.trim() } : {}),
    ...(named.length ? { named } : {}),
    ...(d.brief.trim() ? { brief: d.brief.trim() } : {}),
    ...(length ? { runtimeMinutes: length } : {}),
  };
}

/**
 * What is wrong with the request before it is sent, under each field, in plain words: the contract's own rules (a
 * topic of 3 to 120 characters, each named story 3 to 200, a brief of at least 10), at most as many named stories as
 * the episode tells, a set length inside the window the story count gives, and at least as many suggestions as
 * stories (at most SUGGEST_MAX).
 */
export function pitchProblems(d: PitchDraft, window: MinuteRange | null): Partial<Record<PitchField, string>> {
  const out: Partial<Record<PitchField, string>> = {};
  if (!Number.isInteger(d.suggest) || d.suggest < d.stories) out.suggest = `To pick ${d.stories} stories, ask for at least ${d.stories} suggestions.`;
  else if (d.suggest > SUGGEST_MAX) out.suggest = `At most ${SUGGEST_MAX} suggestions.`;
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
  // The contract checks the rest; the suggestion count is checked above (the same bounds as the service's).
  const { suggest: _suggest, ...rest } = pitchRequest(d);
  const parsed = EpisodePitchInput.safeParse(rest);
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
  if (head === 'suggest') return 'suggest';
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
  if (/suggestion/i.test(message)) return 'suggest';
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

/**
 * Step one filled in again from an earlier episode ("Not these, pitch again", or a new video after one ended). The
 * topic of one the owner turned down is left empty: the service sets it aside for 90 days, so the page says so beside
 * the field (topicSetAside).
 */
export function prefillFrom(p: Pick<EpisodePageView, 'status' | 'storiesTarget' | 'topic' | 'brief' | 'asked' | 'runtimeMinutes' | 'suggest'>, window: MinuteRange | null = null): PitchDraft {
  const own = window && (p.runtimeMinutes.min !== window.min || p.runtimeMinutes.max !== window.max);
  return {
    stories: p.storiesTarget,
    suggest: clampSuggest(p.suggest ?? SUGGEST_DEFAULT, p.storiesTarget),
    minMinutes: own ? minutes(p.runtimeMinutes.min) : '',
    maxMinutes: own ? minutes(p.runtimeMinutes.max) : '',
    topic: p.status === 'DENIED' ? '' : (p.topic ?? ''),
    named: p.asked.join('\n'),
    brief: p.brief ?? '',
  };
}

export const emptyDraft = (stories = 3): PitchDraft => ({ stories, suggest: clampSuggest(SUGGEST_DEFAULT, stories), minMinutes: '', maxMinutes: '', topic: '', named: '', brief: '' });

/** A new story count: the suggestion count rises with it when it would be fewer, and a set length is cleared. */
export const withStories = (d: PitchDraft, stories: number): PitchDraft => ({ ...d, stories, suggest: clampSuggest(d.suggest, stories), minMinutes: '', maxMinutes: '' });

// ── The bottom bar ───────────────────────────────────────────────────────────

/**
 * "3 stories · about 15–21 min" and "costs at most $66 (about A$95)": the bar says them as one line, joined by " · ".
 * With the app's own estimate of what it will cost (an episode's, from its steps' estimates), the bar says that first,
 * in whole dollars and called an estimate: "expected about $50 (about A$72), an estimate · costs at most $66 (…)".
 * KI-934: an estimate above the budget is not followed by "costs at most": the budget is said as what it is, where the
 * episode stops and asks ("expected about $99 (…), an estimate · the budget is $66 (…): it stops and asks you there").
 * KI-911: above means by any cent ($66.40 against $66 is over, and was "costs at most $66" while it compared whole
 * dollars). Where whole dollars would put the estimate on the wrong side of the budget, it is said to the cent
 * ("expected about $66.40"), so the two amounts never read as the same, or the other way round.
 */
export function barWords(o: { stories: number | null; window: MinuteRange | null; capUsd: number | null; expectedUsd?: number | null }): { what: string; cost: string | null } {
  const what = [o.stories === null ? '1 film' : `${o.stories} ${o.stories === 1 ? 'story' : 'stories'}`, o.window ? minutesWords(o.window) : null].filter(Boolean).join(' · ');
  const estimate = o.expectedUsd != null && o.expectedUsd > 0 ? o.expectedUsd : null;
  const cents = (usd: number) => Math.round(usd * 100);
  const over = estimate !== null && o.capUsd !== null && cents(estimate) > cents(o.capUsd);
  const wholeIsOver = estimate !== null && o.capUsd !== null && Math.max(1, Math.round(estimate)) > o.capUsd;
  const expected = estimate === null ? null : expectedWords(estimate, '', wholeIsOver !== over);
  const budget = o.capUsd === null ? '' : withLocal(dollars(o.capUsd), o.capUsd);
  const cap = o.capUsd === null ? null : over ? `the budget is ${budget}: it stops and asks you there` : `costs at most ${budget}`;
  return { what, cost: [expected, cap].filter(Boolean).join(' · ') || null };
}

/**
 * While an episode runs: "$54 set aside (each part's limit) · expected about $50 in all (about A$73), an estimate": what
 * its budget has set aside (spent, and each open part's limit: the most it may still spend) and what the app expects the
 * whole episode to cost. Null when it has neither (an episode that is over, or one whose budget could not be read).
 * KI-515: "committed" beside a far smaller expectation read as a bill; the limits are said as limits.
 */
export function runMoneyWords(c: { committedUsd: number | null; expectedTotalUsd: number | null }): string | null {
  const committed = c.committedUsd === null ? null : `${dollars(c.committedUsd)} ${PROGRESS_PAGE_WORDS.committed}`;
  const expected = c.expectedTotalUsd === null || c.expectedTotalUsd <= 0 ? null : expectedWords(c.expectedTotalUsd, ' in all');
  return [committed, expected].filter(Boolean).join(' · ') || null;
}

/**
 * "expected about $50 (about A$72), an estimate": what the app expects to spend, in whole dollars. KI-911, `toCent`:
 * to the cent instead ("expected about $66.40"), where a whole-dollar amount would mislead beside a budget.
 */
export function expectedWords(usd: number, tail = '', toCent = false): string {
  const shown = toCent ? Math.round(usd * 100) / 100 : Math.max(1, Math.round(usd));
  return `expected about ${dollars(shown)}${tail}${withLocal('', shown)}, an estimate`;
}

// ── Stopping an episode (KI-367) ─────────────────────────────────────────────

/**
 * The "Stop this episode" sheet: what stops (everything waiting to start), what does not (work already running finishes
 * or fails, never cut off), what it has spent (that money is spent), and that it cannot be undone.
 */
export function stopWords(e: { storiesTarget: number; spentUsd: number }): ConfirmWords {
  const spent = withLocal(dollars(Math.round(e.spentUsd * 100) / 100), e.spentUsd);
  return {
    button: 'Stop this episode',
    title: 'Stop this episode?',
    will: [
      `Everything waiting to start stops: the work queued for its ${e.storiesTarget} ${e.storiesTarget === 1 ? 'story' : 'stories'} and its opening and ending are cancelled, and nothing new is started.`,
      'Work already running is left to finish or fail on its own: it is never cut off, and what it costs counts.',
      `It has spent ${spent} so far. That money is spent: stopping does not give it back.`,
      'Its stories are put away. A story already in your catalogue stays there.',
      'This cannot be undone. To make it after all, start a new video.',
    ],
    willNot: ['Nothing is published.', 'Your channel and its other videos are not touched.'],
    confirm: 'Stop this episode',
    doing: 'Stopping…',
    why: 'optional',
  };
}

// ── Changing the budget (BUDGET-1) ───────────────────────────────────────────

/** The "Change budget" control's words, in the cost card (BUDGET-1). */
export const BUDGET_WORDS = {
  open: 'Change budget',
  label: 'New budget, in US dollars',
  save: 'Save',
  saving: 'Saving…',
  cancel: 'Cancel',
  /** Under the field: as low as it may go, as the page last read it (the server has the last word). */
  lowest: 'It can be as low as {amount}: what it has set aside already.',
  /** On a budget hold, under its sentence: where the budget is changed, then the hold's own choice. */
  holdHint: 'Raise the budget below, then tap “Go on”.',
  /** Once changed, while the budget hold is still open: changing the budget answers no hold. */
  thenGoOn: 'Now tap “Go on” on the hold above.',
  notANumber: 'Type the budget in US dollars, like 140 or 140.50.',
  cents: 'A budget is in dollars and cents: at most two decimals.',
  tooLow: 'A budget is at least {amount}.',
  tooHigh: 'A budget is at most {amount}.',
  same: 'That is its budget now.',
  raised: 'Budget raised from {from} to {to}',
  lowered: 'Budget lowered from {from} to {to}',
} as const;

/** Whether the episode's budget can still be changed: not once it is over (EPISODE_CAP_LOCKED, as the server holds it). */
export const canChangeBudget = (status: EpisodeStatus) => !EPISODE_CAP_LOCKED.includes(status);

/**
 * The budget as typed ("140", "140.50", "$140", "US$1,000"), in US dollars, or why it is not one: nothing typed is
 * neither (Save waits for a budget). Whether it covers what the episode has set aside is the server's to say, in its
 * words: the page's figures may be a few seconds old.
 */
export function budgetInput(text: string, currentUsd: number): { capUsd: number | null; problem: string | null } {
  const t = text.trim().replace(/^(?:us)?\$\s*/i, '');
  if (!t) return { capUsd: null, problem: null };
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?$/.test(t)) return { capUsd: null, problem: BUDGET_WORDS.notANumber };
  const [whole = '', cents = ''] = t.replace(/,/g, '').split('.');
  if (cents.length > 2) return { capUsd: null, problem: BUDGET_WORDS.cents };
  const capUsd = Number(`${whole}.${cents || '0'}`);
  if (capUsd < EPISODE_CAP_BOUNDS.min) return { capUsd: null, problem: BUDGET_WORDS.tooLow.replace('{amount}', dollars(EPISODE_CAP_BOUNDS.min)) };
  if (capUsd > EPISODE_CAP_BOUNDS.max) return { capUsd: null, problem: BUDGET_WORDS.tooHigh.replace('{amount}', dollars(EPISODE_CAP_BOUNDS.max)) };
  if (usdToMicros(capUsd) === usdToMicros(currentUsd)) return { capUsd: null, problem: BUDGET_WORDS.same };
  return { capUsd, problem: null };
}

/** "It can be as low as $58.51: what it has set aside already" (null: what it has set aside cannot be read now). */
export const budgetLowestWords = (committedUsd: number | null): string | null => (committedUsd === null ? null : BUDGET_WORDS.lowest.replace('{amount}', dollars(lowestCapUsd(committedUsd))));

/** What a change did, from the server's answer: "Budget raised from $88 to $140 · $58.51 set aside (each part's limit) · $81.49 left under the cap". */
export function budgetChangedWords(c: Pick<EpisodeCapChange, 'fromUsd' | 'toUsd' | 'committedUsd' | 'headroomUsd'>): string {
  const how = usdToMicros(c.toUsd) > usdToMicros(c.fromUsd) ? BUDGET_WORDS.raised : BUDGET_WORDS.lowered;
  return [
    how.replace('{from}', dollars(c.fromUsd)).replace('{to}', withLocal(dollars(c.toUsd), c.toUsd)),
    `${dollars(c.committedUsd)} ${PROGRESS_PAGE_WORDS.committed}`,
    PROGRESS_PAGE_WORDS.headroom.replace('{amount}', dollars(c.headroomUsd)),
  ].join(' · ');
}

/** A refused change in the owner's words: a 400's first issue (the server's words for the budget), else the refusal as it came (a 409's plain words). */
export function budgetRefusal(err: { status?: number; message: string; body?: unknown }): string {
  return (err.status === 400 ? validationField(err.body)?.message : null) ?? plainRefusal(err.message);
}

/**
 * On a budget hold that raising the budget answers (it offers "Go on: I have raised its budget"), the line that points
 * to Change budget below; null on any other hold, or once the budget cannot be changed. A hold about one step's own
 * limit is answered by its own choice ("Go on: allow $0.50 more for this step"): raising the budget changes nothing
 * for it, so the line is not shown there.
 */
export const budgetHoldHint = (e: Pick<EpisodePageView, 'status' | 'openHold'>): string | null =>
  e.openHold?.code === 'budget' && e.openHold.choices.some((c) => c.label === OWNER_HOLD_WORDS.choice.raiseCap) && canChangeBudget(e.status) ? BUDGET_WORDS.holdHint : null;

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

/** What Start waits on besides the picks. */
export interface StartState {
  pinned: number;
  picked: number;
  count: number;
  /** A named story waits for the owner's answer. */
  waiting: boolean;
  /** A named story being looked for again (its line), or null. */
  looking?: string | null;
  /** More stories the owner asked for are being found. */
  findingMore?: boolean;
  /** The channel cannot start anything: its name and status (null: it is active). */
  channelOff?: { name: string; status: 'PAUSED' | 'ARCHIVED' } | null;
}

/**
 * Start is offered once the pinned and the picked make the count (at once when the owner named them all), no named
 * story waits for an answer or is being looked for again, no more stories are being found, and the channel is active.
 */
export function startEnabled(o: StartState): boolean {
  return !o.waiting && !o.looking && !o.findingMore && !o.channelOff && o.pinned + o.picked === o.count;
}

/** What the owner still has to do (or wait for) before Start, in one line (null: nothing). */
export function startHint(o: StartState): string | null {
  if (o.channelOff) return SHEET_WORDS.channelOff(o.channelOff.name, o.channelOff.status);
  if (o.waiting) return SHEET_WORDS.answerFirst;
  if (o.looking) return SHEET_WORDS.lookingStart(o.looking);
  if (o.findingMore) return SHEET_WORDS.findingMoreStart;
  const left = o.count - o.pinned - o.picked;
  if (left > 0) return `Pick ${left} more ${left === 1 ? 'story' : 'stories'}.`;
  if (left < 0) return `Pick ${-left} fewer.`;
  return null;
}

// ── Suggest more ─────────────────────────────────────────────────────────────

/** How many more stories one "Suggest more" asks for: 1 to 8, 4 by default. */
export const MORE_MIN = 1;
export const MORE_MAX = 8;
export const MORE_DEFAULT = 4;

/** "Suggest more"'s body: the count kept in its bounds, the note only when written (one line, at most 500 characters). */
export function suggestMoreRequest(count: number, note: string): { count: number; note?: string } {
  const n = Math.min(MORE_MAX, Math.max(MORE_MIN, Math.round(count)));
  const line = note.replace(/\s+/g, ' ').trim().slice(0, 500);
  return { count: n, ...(line ? { note: line } : {}) };
}

/** How long the page trusts its own "Suggest more" before the read model shows the top-up (its job is queued at once). */
export const JUST_ASKED_MS = 20_000;

/**
 * How many more stories are being found for the page: the owner's ask being answered (ownerTopUps' pending: from the
 * moment it is asked, before its job exists); else, for a short while after this page asked and before the page has
 * read it again, the count asked for; null when none is being found. The Director's own top-ups are never it.
 */
export function findingMoreCount(
  p: Pick<EpisodePageView, 'topUps'>,
  justAsked: { n: number; at: number; stories: number } | null,
  now: number,
  stories: number,
): number | null {
  if (p.topUps?.pending) return p.topUps.pending.count;
  if (!justAsked || now - justAsked.at >= JUST_ASKED_MS || stories > justAsked.stories) return null;
  return justAsked.n;
}

/** How the owner's newest ask ended, in one line (null: none has ended, or one is being answered). */
export function topUpEnded(p: Pick<EpisodePageView, 'topUps'>): string | null {
  const t = p.topUps;
  if (!t?.last || t.pending) return null;
  if (t.last.status === 'SUCCEEDED') return t.last.added === 0 ? SHEET_WORDS.topUpEmpty : t.last.added === null ? null : SHEET_WORDS.topUpAdded(t.last.added);
  return SHEET_WORDS.topUpFailed;
}

/** "Suggest more" is offered while asks are left and none is being answered (hidden once they are used). */
export const canSuggestMore = (p: Pick<EpisodePageView, 'topUps'>) => !!p.topUps && p.topUps.left > 0 && !p.topUps.pending;

/** The cost line under a paid choice: "May spend about $4.50 (about A$6.89)". */
export const choiceCost = (aboutUsd: number | null) => (aboutUsd === null || aboutUsd <= 0 ? null : SHEET_WORDS.mayCost(withLocal(dollars(aboutUsd), aboutUsd)));

/** The screen reader's name of a story card: its title and whether it is picked, and in which place. */
export function pickLabel(title: string, n: number | null, pinned: boolean): string {
  if (n === null) return `${title}, not picked`;
  return `${title}, ${pinned ? 'you asked for it, ' : ''}picked ${ordinal(n)}`;
}

/** "1st", "2nd", "3rd", "4th"… */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** "Hanoi, 1902": where and when, as the hook card's small line. */
export const placeYear = (p: Pick<EpisodePickView, 'place' | 'year'>) => [p.place, p.year].filter((x) => x && x.trim()).join(', ');

/** A denial needs a reason of at least 10 characters (the next pitch learns from it). */
export const denialProblem = (reason: string): string | null => (reason.trim().length >= 10 ? null : 'Say why in a few words (at least 10 characters): the next pitch learns from it.');

// ── Holds ────────────────────────────────────────────────────────────────────

/** The named stories that wait for the owner's answer (not confirmed; or looked for again, once that look has ended). */
export const waitingNamed = (p: Pick<EpisodePageView, 'named'>) => p.named.filter((s) => s.status === 'MISSING' || (s.status === 'LOOKING' && !s.looking));

/** The named stories being looked for again: work in progress, nothing to answer yet. */
export const lookingNamed = (p: Pick<EpisodePageView, 'named'>) => p.named.filter((s) => s.looking);

/** The choices of the open hold that are about one named story (by its number). */
export const choicesFor = (p: Pick<EpisodePageView, 'openHold'>, named: number) => (p.openHold?.choices ?? []).filter((c) => c.named === named);

// ── Topic ideas (TOPICS-1) ───────────────────────────────────────────────────

/** The idea the dropdown shows as chosen: the one the topic field holds word for word (trimmed), else none (''). */
export function chosenIdea(ideas: readonly string[], topic: string): string {
  const t = topic.trim();
  return t && ideas.includes(t) ? t : '';
}

/**
 * An idea as the dropdown shows it: the topic, and its era span beside it when the channel has an era policy
 * (ERA-1: "Fixes that made things worse · 2010s"), so the owner sees the spread. Picking it fills the topic alone.
 */
export function ideaOption(topic: string, eras: Readonly<Record<string, string>> | undefined): string {
  const era = eras?.[topic]?.trim();
  return era ? `${topic} · ${era}` : topic;
}

/** What the topic ideas row shows, from readiness and the owner's last "Fresh ideas". */
export interface IdeasRow {
  /** The dropdown (there are ideas to pick). */
  list: boolean;
  /** "Getting topic ideas…": a set is being made and there are none yet. */
  making: boolean;
  /** "Couldn't get topic ideas just now…": the owner's tap failed, or the set failed and there are none. */
  failed: boolean;
  /** The "Fresh ideas" link: offered unless the first set is being made; disabled while any set is being made. */
  fresh: 'offered' | 'busy' | 'hidden';
}

export function ideasRow(v: Pick<EpisodeTopicIdeasView, 'topics' | 'making' | 'failed'>, o: { freshPending: boolean; freshFailed: boolean }): IdeasRow {
  const list = v.topics.length > 0;
  const busy = v.making || o.freshPending;
  const making = !list && busy;
  return {
    list,
    making,
    failed: !busy && (o.freshFailed || (!list && v.failed)),
    fresh: making ? 'hidden' : busy ? 'busy' : 'offered',
  };
}

/** "about 2¢", "less than 1¢", "about $1.20": what "Fresh ideas" may spend, only when the price table gave it (never MOCK, never $0). */
export function freshCostWords(costUsd: number | null, mock: boolean): string | null {
  if (mock || costUsd === null || !(costUsd > 0)) return null;
  if (costUsd < 0.005) return 'less than 1¢';
  if (costUsd < 0.995) return `about ${Math.round(costUsd * 100)}¢`;
  return `about ${dollars(Math.round(costUsd * 100) / 100)}`;
}

// ── V4: the episode being made ───────────────────────────────────────────────

/** How often an episode is read while it is being made (design §4.3): fast while it moves or asks, slow otherwise. */
export const PROGRESS_FAST_MS = 5_000;
export const PROGRESS_SLOW_MS = 30_000;
/** While its stories are being found (V3): read faster still. */
export const PROGRESS_FINDING_MS = 4_000;
/** The statuses an episode ends in: nothing more moves, so it is read no more. */
const ENDED_STATUSES = new Set(['DENIED', 'REJECTED', 'CANCELLED', 'PUBLISHED']);

type Moving = { status: string; progress?: { activity: { running: boolean; queued: boolean }; needsYou: readonly unknown[] } | null };

/** A job of a member runs or waits to run. */
const working = (e: Moving) => !!e.progress && (e.progress.activity.running || e.progress.activity.queued);
/** It moves (a job of a member runs or waits to run) or a card of it is open for the owner. */
const moving = (e: Moving) => working(e) || (!!e.progress && e.progress.needsYou.length > 0);

/**
 * The episode page's refresh (§4.3): every 5 s while a job of any member runs or waits to run, every 30 s otherwise,
 * and not at all once the episode ended; every 4 s while its stories are being found (V3's pitch, "Suggest more", a
 * named story looked for again). KI-937: a card that only waits for the owner is no reason to read the page every 5 s:
 * nothing on it changes until they act, and their answer reads the page again at once.
 */
export function episodeRefetchMs(e: (Moving & Partial<Pick<EpisodePageView, 'topUps' | 'named'>>) | undefined): number | false {
  if (!e) return PROGRESS_SLOW_MS;
  if (ENDED_STATUSES.has(e.status)) return false;
  if (e.status === 'PITCHING' || e.topUps?.pending || e.named?.some((s) => s.looking)) return PROGRESS_FINDING_MS;
  return working(e) ? PROGRESS_FAST_MS : PROGRESS_SLOW_MS;
}

/** Making's and Home's open episodes: every 5 s while any of them moves or asks, every 30 s otherwise. */
export function boardRefetchMs(episodes: readonly Moving[] | undefined): number {
  return (episodes ?? []).some((e) => !ENDED_STATUSES.has(e.status) && moving(e)) ? PROGRESS_FAST_MS : PROGRESS_SLOW_MS;
}

/**
 * The running order's bar: each part as wide as its seconds, a short part never narrower than `min` percent (so it
 * can be seen and tapped), the widths adding up to 100.
 */
export function orderWidths(seconds: readonly number[], min = 4): number[] {
  const total = seconds.reduce((n, s) => n + Math.max(0, s), 0);
  if (!seconds.length) return [];
  if (total <= 0) return seconds.map(() => 100 / seconds.length);
  const raw = seconds.map((s) => (Math.max(0, s) / total) * 100);
  const small = raw.map((w) => w < min);
  const fixed = small.filter(Boolean).length * min;
  const rest = raw.reduce((n, w, i) => (small[i] ? n : n + w), 0);
  if (fixed >= 100 || rest <= 0) return seconds.map(() => 100 / seconds.length);
  return raw.map((w, i) => (small[i] ? min : (w / rest) * (100 - fixed)));
}

/** Where the runtime scale puts the window and each marker, in percent of its width (a little room either side). */
export function runtimeScale(window: { minSec: number; maxSec: number }, marks: readonly number[]): { from: number; to: number; window: { left: number; width: number }; marks: number[] } {
  const lo = Math.min(window.minSec, ...marks);
  const hi = Math.max(window.maxSec, ...marks);
  const pad = Math.max(30, (hi - lo) * 0.15);
  const from = Math.max(0, lo - pad);
  const to = hi + pad;
  const at = (s: number) => ((s - from) / (to - from)) * 100;
  return { from, to, window: { left: at(window.minSec), width: at(window.maxSec) - at(window.minSec) }, marks: marks.map(at) };
}

/** A part of the narration as its timeline gives it: as written, and its words on the narration's clock. */
export interface TimedWords {
  text: string;
  words: readonly { word: string; startMs: number; endMs: number }[];
}

const vttTime = (ms: number) => {
  const t = Math.max(0, Math.round(ms));
  const h = Math.floor(t / 3_600_000);
  const m = Math.floor((t % 3_600_000) / 60_000);
  const s = Math.floor((t % 60_000) / 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(t % 1000).padStart(3, '0')}`;
};

/** A word in a WebVTT cue: "&" and "<" would start an entity or a tag. */
const vttText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Where a caption is laid over a story's video (KI-988): in the band Say What?'s caption look draws the episode's own
 * in, from 71% of the picture down and in its middle half. Left to the browser they stood along the bottom edge, over
 * the picture's whole width.
 */
const CAPTION_BAND = 'line:71% position:50% size:50% align:center';

/**
 * A story's captions as WebVTT, from the narration its animation was timed on: each part's words as the script writes
 * them, in cues of at most `maxChars` characters (never across two parts or two sentences), moved by where the
 * narration starts in the MP4. Null with no words.
 */
export function captionsVtt(parts: readonly TimedWords[], offsetMs: number, maxChars = 42): string | null {
  const cues: string[] = [];
  for (const part of parts) {
    const words = writtenWords([part]);
    const ends = sentenceEndMarks(words.map((w) => w.text));
    let line: typeof words = [];
    const flush = () => {
      if (!line.length) return;
      const times = `${vttTime(line[0]!.startMs + offsetMs)} --> ${vttTime(line.at(-1)!.endMs + offsetMs)}`;
      cues.push(`${times} ${CAPTION_BAND}\n${line.map((w) => vttText(w.text)).join(' ')}`);
      line = [];
    };
    words.forEach((w, i) => {
      if (line.length && [...line, w].map((x) => x.text).join(' ').length > maxChars) flush();
      line.push(w);
      if (ends[i]) flush();
    });
    flush();
  }
  return cues.length ? `WEBVTT\n\n${cues.join('\n\n')}\n` : null;
}

/** A story's video as a player shows it: its file, the full one where that is a lighter copy, and its captions. */
export interface PlayedVideo {
  url: string;
  fullUrl?: string | null;
  captions: { timelineUrl: string; narrationOffsetMs: number } | null;
}
/** What an open player has started: of which render (its own file), what it plays and the key of its player. */
export interface StartedVideo {
  of: string;
  video: PlayedVideo;
  key: string;
}
/** The render a video is of, by its own file. */
export const renderFileOf = (video: PlayedVideo): string => video.fullUrl ?? video.url;

/**
 * What an open player goes on playing (KI-988). The page is read again every few seconds, and the lighter copy of a
 * video may be ready meanwhile: a player that was started keeps the file it started, and its place in it; one that was
 * not takes the newest. Captions that are read after it was started are laid over the file it plays. Another render of
 * the story is another video, and is shown at once.
 */
export function keptVideo(started: StartedVideo | null, video: PlayedVideo): StartedVideo | null {
  if (!started || started.of !== renderFileOf(video)) return null;
  return started.video.url === video.url ? { ...started, video } : started;
}

/** The words the progress view's own sections say (the server sends the rest). */
export const PROGRESS_PAGE_WORDS = {
  needsYou: 'Needs you',
  stories: 'Stories',
  order: 'Running order',
  runtime: 'Running time',
  cost: 'Cost so far',
  cuts: 'The finished video',
  play: 'Play',
  listen: 'Listen',
  hide: 'Hide',
  openStory: 'Open the story',
  inEpisode: 'In the episode: passed by the Judge',
  notYetChecked: 'Not checked by the Judge yet',
  noCaptions: 'No captions: its narration has no timed words',
  lighterCopy: 'A lighter copy for watching. The episode is made from the full-quality video.',
  fullVideo: 'Watch the full-quality video',
  stepOf: 'Step {n} of {total}: {step}',
  allDone: 'All {total} steps done',
  basis: { ANIMATION: 'animated', NARRATION: 'narrated', ESTIMATE: 'script estimate' },
  planned: 'planned',
  measured: 'measured',
  window: 'window {from} to {to}',
  spent: 'spent',
  /** What the budget holds for the open parts (KI-515): their limits, not what they are expected to cost. */
  committed: "set aside (each part's limit)",
  cap: 'cap',
  headroom: '{amount} left under the cap',
  partEstimated: 'part of it is estimated',
  over: 'over the cap',
  grants: '{amount} added',
  cut: { ASSEMBLING: 'Being put together', READY: 'Ready', REJECTED: 'Sent back', APPROVED: 'Approved', FAILED: 'Could not be put together' } as Readonly<Record<string, string>>,
  chapters: 'Chapters',
  newVideo: 'Start a new video',
  /** A stop of "Make one story first" (PILOT-SAFE-1): answered in its own section below. */
  answerBelow: 'Answer below',
} as const;

/** A story's seven steps as cells on its card: the done ones, then the one it is at (as it stands), then the rest. */
export function storyCells(s: Pick<EpisodeStoryLineView, 'done' | 'total' | 'state'>): LaneStepState[] {
  return Array.from({ length: s.total }, (_, i) => (i < s.done ? 'DONE' : i === s.done ? s.state : 'TODO'));
}

/**
 * What a card lists under its now sentence: each thing that waits for the owner, at most `max`, the hold by its own
 * sentence; a gate is left out (the now sentence already says it).
 */
export function cardNeeds(needs: readonly Pick<EpisodeNeedView, 'kind' | 'title' | 'detail'>[], max = 3): { lines: string[]; more: number } {
  const said = needs.filter((n) => n.kind !== 'GATE_1' && n.kind !== 'GATE_2').map((n) => (n.kind === 'HOLD' && n.detail ? n.detail : n.title));
  return { lines: said.slice(0, max), more: Math.max(0, said.length - max) };
}
