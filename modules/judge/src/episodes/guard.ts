import { createHash } from 'node:crypto';
import type { CommissioningOutcome, CommissioningStage, EpisodeCandidateStatus, EpisodeStatus } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { isValidSourceUrl, normalizeUrl } from '@docengine/research';
import { repeats } from '../ideas.ts';

/**
 * The resurfacing guard (docs/design/ANTHOLOGY_EPISODES.md §3.4): a story the channel rejected, retired, already made
 * or is making in another episode is not pitched again, unless what the pitch says is new answers what held it back.
 * A story the owner struck at Gate 1 is never pitched again, whatever the pitch says: the strike is the owner's to lift.
 * The guard is pure over a snapshot of the channel (loadGuardSnapshot): the newest commissioning ledger row of every
 * story, the catalogue, and the stories of its other open episodes. A story matches a prior one when their story keys
 * are equal, or when repeats() (the rule single-film ideas use) finds the prior title or subject in the candidate's
 * title and subject. Themes have a guard of their own (themeGuard).
 */

/** A story key is at most this long (storyKeyOf). */
export const STORY_KEY_MAX = 80;
/** A theme denied this recently is not pitched again (themeGuard). */
export const THEME_DENIAL_DAYS = 90;

const KEY_STOPWORDS = new Set(['a', 'an', 'the', 'of', 'and', 'or', 'in', 'on', 'at', 'to', 'for', 'by', 'with', 'from', 'into', 'as', 'is', 'was', 'were', 'be', 'it', 'its', 'that', 'this']);

/**
 * A story's identity across episodes, from the canonical name the pitch gives it ("Dyatlov Pass incident, 1959" →
 * "dyatlov-pass-incident-1959"): accents and punctuation removed, lower case, stop words dropped, digits kept, words
 * joined by hyphens, at most STORY_KEY_MAX characters (cut at a word). A name of stop words only keeps them; one with
 * no letter or digit at all is keyed by its hash.
 */
export function storyKeyOf(text: string): string {
  const words = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const content = words.filter((w) => !KEY_STOPWORDS.has(w));
  const kept = content.length ? content : words;
  if (!kept.length) return `x-${createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
  let key = '';
  for (const w of kept) {
    const next = key ? `${key}-${w}` : w;
    if (next.length > STORY_KEY_MAX) {
      if (!key) key = w.slice(0, STORY_KEY_MAX);
      break;
    }
    key = next;
  }
  return key;
}

/** A theme's key: the story key's rule ("Experiments That Went Horribly Wrong" → "experiments-went-horribly-wrong"). */
export function themeKeyOf(theme: string): string {
  return storyKeyOf(theme);
}

// ── The snapshot ─────────────────────────────────────────────────────────────

/** The newest ledger row on a story. */
export interface LedgerEntry {
  id: string;
  /** Which decision it records (DECISION_KEYS): a Gate 1 strike (`strike:`) is the owner's, and no pitch lifts it. */
  decisionKey: string;
  stage: CommissioningStage;
  outcome: CommissioningOutcome;
  resolvable: boolean;
  retired: boolean;
  reason: string;
  /** The decision's date: new evidence dated after it is new. */
  createdAt: Date;
  /** What the decision rests on: its source ids, and the URL and title of each that names a stored source. */
  evidence: { sourceIds: string[]; sources: { url: string | null; title: string | null }[] };
}

/** A story the channel has seen before: pitched, decided, made or in production. */
export interface PriorStory {
  storyKey: string;
  /** The titles and subjects it was pitched or made under, matched with repeats(). */
  texts: string[];
  /** Its newest ledger row (null: never decided). */
  ledger: LedgerEntry | null;
  /** Made: its title in the catalogue. */
  catalogue: string | null;
  /** In another episode that is still open, as one of its live candidates. */
  openIn: { episodeId: string; candidateKey: string; title: string } | null;
}

/** One of the channel's other episodes, by its theme. */
export interface ThemeEntry {
  episodeId: string;
  theme: string;
  themeKey: string;
  status: EpisodeStatus;
  /** Gate 1's reason (a denial's is the owner's lesson). */
  reason: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}

export interface GuardSnapshot {
  stories: PriorStory[];
  /** The channel's other episodes, newest first. */
  themes: ThemeEntry[];
}

/** An episode in one of these is over: its theme and its stories are not open. */
export const CLOSED_EPISODE_STATUSES: readonly EpisodeStatus[] = ['DENIED', 'REJECTED', 'CANCELLED', 'PUBLISHED'];
/** A candidate in one of these is live in its episode (pitched, in research, accepted, standing by or in reserve). */
export const LIVE_CANDIDATE_STATUSES: readonly EpisodeCandidateStatus[] = ['PITCHED', 'RESEARCHING', 'ACCEPTED', 'STANDBY', 'RESERVE'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stringsIn(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The rows the guard's own drops leave start so (DECISION_KEYS.guard): audit records, never a story's deciding row. */
const GUARD_ROW_PREFIX = 'guard:';

/**
 * The channel as the guard reads it, apart from `episodeId` (the episode being pitched: its own candidates are its
 * pitch, not prior stories). Every decision of the channel counts, this episode's included, except the guard's own
 * rows: a guard row repeats the decision it enforced, and read back it would hide that decision's sources (the same
 * source would then be new) or spread a retirement matched by title to another story.
 */
export async function loadGuardSnapshot(db: Database | Tx, channelId: string, opts: { episodeId?: string } = {}): Promise<GuardSnapshot> {
  const rows = await db.commissioningDecision.findMany({
    where: { channelId, NOT: { decisionKey: { startsWith: GUARD_ROW_PREFIX } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, decisionKey: true, storyKey: true, stage: true, outcome: true, resolvable: true, retired: true, reason: true, evidence: true, createdAt: true },
  });
  const newest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!newest.has(r.storyKey)) newest.set(r.storyKey, r);
  // The sources a resolvable rejection rests on, by id (an id that names no stored source is compared as it is).
  const ids = [...new Set([...newest.values()].filter((r) => r.outcome === 'REJECTED' && r.resolvable).flatMap((r) => stringsIn((r.evidence as { sourceIds?: unknown } | null)?.sourceIds)))];
  const sources = new Map((await db.source.findMany({ where: { id: { in: ids.filter((i) => UUID.test(i)) } }, select: { id: true, url: true, title: true } })).map((s) => [s.id, s]));
  const candidates = await db.episodeCandidate.findMany({
    where: { episode: { channelId }, ...(opts.episodeId ? { episodeId: { not: opts.episodeId } } : {}) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { storyKey: true, title: true, subjectKey: true, candidateKey: true, status: true, episodeId: true, episode: { select: { status: true } } },
  });
  // Every catalogue story counts as made, WITHDRAWN ones too (qaStatus is not filtered): a story withdrawn after it
  // was made is pitched again only once a person resurfaces it, never by the pitch writer alone.
  const catalogue = await db.catalogueStory.findMany({ where: { channelId }, orderBy: { approvedAt: 'asc' }, select: { storyKey: true, title: true } });
  const episodes = await db.episode.findMany({
    where: { channelId, ...(opts.episodeId ? { id: { not: opts.episodeId } } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, theme: true, themeKey: true, status: true, themeReason: true, themeDecidedAt: true, createdAt: true },
  });

  const stories = new Map<string, PriorStory & { textSet: Set<string> }>();
  const story = (storyKey: string) => {
    let s = stories.get(storyKey);
    if (!s) {
      s = { storyKey, texts: [], textSet: new Set(), ledger: null, catalogue: null, openIn: null };
      stories.set(storyKey, s);
    }
    return s;
  };
  const text = (s: PriorStory & { textSet: Set<string> }, t: string) => {
    if (t && !s.textSet.has(t)) {
      s.textSet.add(t);
      s.texts.push(t);
    }
  };
  for (const [key, r] of newest) {
    const sourceIds = stringsIn((r.evidence as { sourceIds?: unknown } | null)?.sourceIds);
    story(key).ledger = {
      id: r.id,
      decisionKey: r.decisionKey,
      stage: r.stage,
      outcome: r.outcome,
      resolvable: r.resolvable,
      retired: r.retired,
      reason: r.reason,
      createdAt: r.createdAt,
      evidence: { sourceIds, sources: sourceIds.map((i) => sources.get(i)).filter((s) => s !== undefined).map((s) => ({ url: s.url, title: s.title })) },
    };
  }
  for (const c of candidates) {
    const s = story(c.storyKey);
    text(s, c.title);
    text(s, c.subjectKey);
    if (!s.openIn && !CLOSED_EPISODE_STATUSES.includes(c.episode.status) && LIVE_CANDIDATE_STATUSES.includes(c.status)) s.openIn = { episodeId: c.episodeId, candidateKey: c.candidateKey, title: c.title };
  }
  for (const c of catalogue) {
    const s = story(c.storyKey);
    s.catalogue ??= c.title;
    text(s, c.title);
  }
  // A story decided under its key alone is matched by its key's words too.
  for (const s of stories.values()) text(s, s.storyKey.replace(/-/g, ' '));
  return {
    stories: [...stories.values()].map(({ textSet: _textSet, ...s }) => s),
    themes: episodes.map((e) => ({ episodeId: e.id, theme: e.theme, themeKey: e.themeKey, status: e.status, reason: e.themeReason, decidedAt: e.themeDecidedAt, createdAt: e.createdAt })),
  };
}

// ── The guard (pure) ─────────────────────────────────────────────────────────

/** A story as the guard reads it from the pitch. */
export interface GuardCandidate {
  key: string;
  storyKey: string;
  title: string;
  subjectKey: string;
  /** What the pitch says is new since a rejection (or, for a story already made, its new angle). */
  newEvidence: string | null;
}

/**
 * Why the guard dropped a story, strictest first: it is retired; it was rejected for good; the owner struck it at
 * Gate 1 (only the owner lifts a strike); it was rejected as resolvable and the pitch names nothing new; it was made
 * and the pitch gives no new angle; it is live in another open episode.
 */
export const GUARD_RULES = ['RETIRED', 'REJECTED', 'STRUCK', 'NO_NEW_EVIDENCE', 'CATALOGUE', 'OPEN_EPISODE'] as const;
export type GuardRule = (typeof GUARD_RULES)[number];
/**
 * The drops the Director records in the ledger (`guard:<episodeId>:<candidateKey>`, an audit row the guard never reads
 * back). A story made, or open in another episode, gets none: its DROPPED candidate and the job's result record it.
 */
export const GUARD_LEDGER_RULES: readonly GuardRule[] = ['RETIRED', 'REJECTED', 'STRUCK', 'NO_NEW_EVIDENCE'];

/** A story the guard dropped, with what the Director writes in the ledger for it (§2.7: `guard:<episodeId>:<candidateKey>`). */
export interface GuardDrop {
  key: string;
  rule: GuardRule;
  /** The prior story it repeats. */
  matchedStoryKey: string;
  /** How: the same story key, or repeats() on a title or subject (the text matched). */
  matchedBy: 'KEY' | 'TITLE';
  matched: string;
  /** The prior story's newest ledger row (null: none, a story made or open elsewhere without one). */
  priorDecisionId: string | null;
  /** Copied from the prior row; a story made or open elsewhere: resolvable, not retired. */
  resolvable: boolean;
  retired: boolean;
  reason: string;
}

/** A story admitted over a prior one: rejected as resolvable and now with new evidence, or made and now with a new angle. */
export interface GuardAdmission {
  storyKey: string;
  over: 'NEW_EVIDENCE' | 'NEW_ANGLE';
  priorDecisionId: string | null;
  /** The cited source a search found, which lifted the rejection (null: a date since the decision, or a new angle). */
  source: string | null;
}

/**
 * New evidence that cites sources: the candidate is admitted over the rejection only once a search finds one of them
 * (confirmNewEvidence). A pitch writer can name a source that does not exist; a search cannot find one.
 */
export interface EvidenceCheck {
  /** The prior story, and the rejection the sources are to lift. */
  storyKey: string;
  priorDecisionId: string;
  matchedBy: 'KEY' | 'TITLE';
  matched: string;
  /** The cited URLs and quoted titles the rejection did not rest on. */
  urls: string[];
  titles: string[];
}

export interface GuardVerdict {
  key: string;
  drop: GuardDrop | null;
  admittedOver: GuardAdmission[];
  /** Sources to find before the admission stands (empty: nothing to verify). */
  verify: EvidenceCheck[];
}

const DAY_MS = 86_400_000;

function normalizedTitle(t: string): string {
  return t
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function urlKey(raw: string): string {
  return normalizeUrl(raw) ?? raw.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[#?].*$/, '').replace(/\/+$/, '');
}

const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
/** A full date: 2027-03-01. */
const FULL_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
/**
 * A year in a date's words: after a preposition or a month ("in 2027", "since 2027", "mid-2027", "March 2027",
 * "on 3 March 2027"), or in brackets ("(2027)"). A bare number elsewhere is not read as a year ("2500 pages").
 */
const YEAR_IN_A_DATE = new RegExp(`\\b(?:in|since|during|from|until|till|by|on|of|early|late|mid|${MONTH})\\.?[\\s-]+(?:\\d{1,2}(?:st|nd|rd|th)?,?\\s+)?([12]\\d{3})\\b|\\(([12]\\d{3})\\)`, 'gi');

/**
 * The dates a text names that fall after a decision and not after now (§3.4): a full date after the decision's day,
 * or a year in a date's words after the decision's year. A future date names nothing that has happened.
 */
function datesSince(text: string, decided: Date, now: Date): string[] {
  const dates: string[] = [];
  for (const m of text.matchAll(FULL_DATE)) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (!Number.isNaN(d.getTime()) && d.getTime() > decided.getTime() && d.getTime() <= now.getTime()) dates.push(m[0]);
  }
  for (const m of text.replace(FULL_DATE, ' ').matchAll(YEAR_IN_A_DATE)) {
    const year = Number(m[1] ?? m[2]);
    if (year > decided.getUTCFullYear() && year <= now.getUTCFullYear()) dates.push(String(year));
  }
  return dates;
}

const URLS = /https?:\/\/[^\s<>"'()[\]{}]+/gi;

/** What a pitch's new evidence names that a rejection did not rest on (§3.4). */
export interface NewEvidence {
  /** Public source URLs not among the rejection's sources (a URL that cannot be a public source names nothing). */
  urls: string[];
  /** Quoted titles of two words or more that are not one of its sources' titles, reworded or not. */
  titles: string[];
  /** Dates after the decision and not after now. */
  dates: string[];
}

/** What new evidence names that the rejection did not have: cited sources, and dates since the decision. */
export function newEvidenceIn(newEvidence: string | null, ledger: Pick<LedgerEntry, 'createdAt' | 'evidence'>, now: Date): NewEvidence {
  const out: NewEvidence = { urls: [], titles: [], dates: [] };
  const text = newEvidence?.trim();
  if (!text) return out;
  const knownUrls = new Set([...ledger.evidence.sources.map((s) => s.url), ...ledger.evidence.sourceIds].filter((u): u is string => !!u && /^https?:\/\//i.test(u)).map(urlKey));
  for (const m of text.matchAll(URLS)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (isValidSourceUrl(url) && !knownUrls.has(urlKey(url)) && !out.urls.includes(url)) out.urls.push(url);
  }
  // Titles and dates are read from the words, not from inside the URLs.
  const words = text.replace(URLS, ' ');
  const knownTitles = [...ledger.evidence.sources.map((s) => s.title), ...ledger.evidence.sourceIds.filter((i) => !UUID.test(i) && !/^https?:\/\//i.test(i))].filter((t): t is string => !!t).map(normalizedTitle).filter(Boolean);
  for (const m of words.matchAll(/["“”«]([^"“”«»]{3,200})["“”»]/g)) {
    const title = normalizedTitle(m[1]!);
    if (title.split(' ').length < 2) continue;
    // One of the rejection's own sources, as it was titled or reworded ("Tunguska Impact Revisited, NASA").
    if (knownTitles.some((k) => k === title || k.includes(title) || title.includes(k)) || repeats(title, knownTitles) !== null) continue;
    if (!out.titles.includes(m[1]!.trim())) out.titles.push(m[1]!.trim());
  }
  out.dates = datesSince(words, ledger.createdAt, now);
  return out;
}

/** A row of the owner's strikes at Gate 1 (DECISION_KEYS.strike): the owner's to lift, never a pitch's. */
export const isStrike = (decisionKey: string) => decisionKey.startsWith('strike:');

function matchesOf(c: GuardCandidate, stories: readonly PriorStory[]): { story: PriorStory; by: 'KEY' | 'TITLE'; text: string }[] {
  const probe = `${c.title} ${c.subjectKey}`;
  const out: { story: PriorStory; by: 'KEY' | 'TITLE'; text: string }[] = [];
  for (const s of stories) {
    if (s.storyKey === c.storyKey) out.push({ story: s, by: 'KEY', text: s.storyKey });
    else {
      const hit = repeats(probe, s.texts);
      if (hit !== null) out.push({ story: s, by: 'TITLE', text: hit });
    }
  }
  return out;
}

/**
 * The guard's verdict on each candidate (§3.4): every prior story it matches is weighed, and the strictest rule that
 * drops it wins (retired, rejected for good, struck by the owner, rejected as resolvable without new evidence, made
 * without a new angle, open in another episode). The owner's strike at Gate 1 is the owner's to lift: no pitch brings
 * a struck story back, whatever evidence it names. Any other rejection that more research could resolve is lifted by
 * new evidence only: a cited source the rejection did not rest on (admitted once a search finds it: `verify`,
 * confirmNewEvidence), or, without one, a date since the decision and not after `now`. A story already made comes back
 * only with a new angle (its new evidence: the Judge's originality score at COMMISSION decides it then).
 */
export function resurfacingGuard(snapshot: Pick<GuardSnapshot, 'stories'>, candidates: readonly GuardCandidate[], now: Date = new Date()): GuardVerdict[] {
  return candidates.map((c) => {
    const admittedOver: GuardAdmission[] = [];
    const verify: EvidenceCheck[] = [];
    const drops: GuardDrop[] = [];
    for (const m of matchesOf(c, snapshot.stories)) {
      const { story, by, text } = m;
      const l = story.ledger;
      const base = { key: c.key, matchedStoryKey: story.storyKey, matchedBy: by, matched: text };
      if (l?.retired) {
        drops.push({ ...base, rule: 'RETIRED', priorDecisionId: l.id, resolvable: l.resolvable, retired: true, reason: `resurfaced: the story is retired (ledger ${l.id})` });
        continue;
      }
      if (l?.outcome === 'REJECTED' && isStrike(l.decisionKey)) {
        drops.push({ ...base, rule: 'STRUCK', priorDecisionId: l.id, resolvable: l.resolvable, retired: false, reason: `resurfaced: the owner struck it at Gate 1, and only the owner lifts a strike (ledger ${l.id})` });
        continue;
      }
      if (l?.outcome === 'REJECTED' && !l.resolvable) {
        drops.push({ ...base, rule: 'REJECTED', priorDecisionId: l.id, resolvable: false, retired: false, reason: `resurfaced: rejected for good (ledger ${l.id})` });
        continue;
      }
      if (l?.outcome === 'REJECTED') {
        const e = newEvidenceIn(c.newEvidence, l, now);
        if (e.urls.length || e.titles.length) {
          admittedOver.push({ storyKey: story.storyKey, over: 'NEW_EVIDENCE', priorDecisionId: l.id, source: null });
          verify.push({ storyKey: story.storyKey, priorDecisionId: l.id, matchedBy: by, matched: text, urls: e.urls, titles: e.titles });
        } else if (e.dates.length) {
          admittedOver.push({ storyKey: story.storyKey, over: 'NEW_EVIDENCE', priorDecisionId: l.id, source: null });
        } else {
          drops.push({ ...base, rule: 'NO_NEW_EVIDENCE', priorDecisionId: l.id, resolvable: true, retired: false, reason: `resurfaced without new evidence (ledger ${l.id})` });
          continue;
        }
      }
      if (story.catalogue !== null) {
        if (c.newEvidence?.trim()) admittedOver.push({ storyKey: story.storyKey, over: 'NEW_ANGLE', priorDecisionId: l?.id ?? null, source: null });
        else drops.push({ ...base, rule: 'CATALOGUE', priorDecisionId: l?.id ?? null, resolvable: true, retired: false, reason: `resurfaced: already made ("${story.catalogue}") and pitched without a new angle` });
      }
      if (story.openIn) drops.push({ ...base, rule: 'OPEN_EPISODE', priorDecisionId: l?.id ?? null, resolvable: true, retired: false, reason: `resurfaced: open in another episode (${story.openIn.candidateKey} of episode ${story.openIn.episodeId})` });
    }
    const drop = GUARD_RULES.map((rule) => drops.find((d) => d.rule === rule)).find((d) => d !== undefined) ?? null;
    return drop ? { key: c.key, drop, admittedOver: [], verify: [] } : { key: c.key, drop: null, admittedOver, verify };
  });
}

/** Whether a page title carries the cited title: as whole words, or (a title of three words or more) inside it. */
function titleFound(cited: string, page: string): boolean {
  const c = normalizedTitle(cited);
  const p = normalizedTitle(page);
  if (!c || !p) return false;
  return ` ${p} `.includes(` ${c} `) || (p.split(' ').length >= 3 && ` ${c} `.includes(` ${p} `));
}

/** The first cited source the search results show (a URL by its canonical form, a title by its words), or null. */
export function foundCitation(check: Pick<EvidenceCheck, 'urls' | 'titles'>, results: readonly { url: string; title: string }[]): string | null {
  const urls = new Set(results.map((r) => urlKey(r.url)));
  for (const u of check.urls) if (urls.has(urlKey(u))) return u;
  for (const t of check.titles) if (results.some((r) => titleFound(t, r.title))) return t;
  return null;
}

/**
 * The verdict once the searches are in (§3.4): an admission over a rejection on cited sources stands only when the
 * results show one of them for each rejection it lifts; otherwise the candidate is dropped as NO_NEW_EVIDENCE.
 */
export function confirmNewEvidence(verdict: GuardVerdict, results: readonly { url: string; title: string }[]): GuardVerdict {
  if (verdict.drop || !verdict.verify.length) return verdict;
  const sources = new Map<string, string>();
  for (const check of verdict.verify) {
    const hit = foundCitation(check, results);
    if (hit === null) {
      const drop: GuardDrop = {
        key: verdict.key,
        rule: 'NO_NEW_EVIDENCE',
        matchedStoryKey: check.storyKey,
        matchedBy: check.matchedBy,
        matched: check.matched,
        priorDecisionId: check.priorDecisionId,
        resolvable: true,
        retired: false,
        reason: `resurfaced: the new evidence it names could not be found (ledger ${check.priorDecisionId})`,
      };
      return { key: verdict.key, drop, admittedOver: [], verify: [] };
    }
    sources.set(check.storyKey, hit);
  }
  return { ...verdict, admittedOver: verdict.admittedOver.map((a) => (a.over === 'NEW_EVIDENCE' && sources.has(a.storyKey) ? { ...a, source: sources.get(a.storyKey)! } : a)), verify: [] };
}

/** Why a theme cannot be pitched: an open episode has it, or the owner denied it less than THEME_DENIAL_DAYS ago. */
export interface ThemeProblem {
  why: 'OPEN' | 'DENIED';
  episodeId: string;
  /** The open or denied episode's theme. */
  theme: string;
  reason: string | null;
  /** KEY: the same theme key; WORDS: the theme reworded (repeats(): most of the content words shared). */
  matchedBy: 'KEY' | 'WORDS';
}

/**
 * The theme guard (§3.4): a theme an open episode has, or one the owner denied in the last THEME_DENIAL_DAYS days, by
 * its key or reworded (repeats() on the theme's words: "…went terribly wrong" repeats "…went horribly wrong"). A
 * theme that shares a word or two with one of them, no more, is a different theme.
 */
export function themeGuard(snapshot: Pick<GuardSnapshot, 'themes'>, theme: string, now: Date): ThemeProblem | null {
  const key = themeKeyOf(theme);
  if (!key) return null;
  const blocks = (t: ThemeEntry): ThemeProblem['why'] | null => {
    if (!CLOSED_EPISODE_STATUSES.includes(t.status)) return 'OPEN';
    return t.status === 'DENIED' && (t.decidedAt ?? t.createdAt).getTime() > now.getTime() - THEME_DENIAL_DAYS * DAY_MS ? 'DENIED' : null;
  };
  // An episode still being pitched has no theme yet.
  const live = snapshot.themes.flatMap((t) => {
    const why = t.themeKey ? blocks(t) : null;
    return why ? [{ t, why }] : [];
  });
  const byKey = live.find(({ t }) => t.themeKey === key);
  const hit = byKey ?? live.find(({ t }) => repeats(theme, [t.theme]) !== null);
  if (!hit) return null;
  return { why: hit.why, episodeId: hit.t.episodeId, theme: hit.t.theme, reason: hit.why === 'DENIED' ? hit.t.reason : null, matchedBy: byKey ? 'KEY' : 'WORDS' };
}
