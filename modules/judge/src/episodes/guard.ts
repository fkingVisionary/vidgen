import { createHash } from 'node:crypto';
import type { CommissioningOutcome, CommissioningStage, EpisodeCandidateStatus, EpisodeStatus } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { domainOf, isValidSourceUrl, matchesDomain, normalizeUrl } from '@docengine/research';
import { ideaWords, repeats } from '../ideas.ts';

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
  /** The decision's date: a source is new only when a search shows it published after it. */
  createdAt: Date;
  /** What the decision rests on: its source ids, and the URL and title of each that names a stored source. */
  evidence: { sourceIds: string[]; sources: StoredSource[] };
  /**
   * Every source of the story's research on this channel, by URL and title: the sources of each project the story was
   * researched in (its dossiers'). None of them is new evidence. Read for a rejection new evidence can lift; else empty.
   */
  dossierSources: StoredSource[];
}

/** A source the channel holds, as the guard compares it: by its URL and its title. */
export interface StoredSource {
  url: string | null;
  title: string | null;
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

/** A row of the owner's strikes at Gate 1 (DECISION_KEYS.strike): the owner's to lift, never a pitch's. */
export const isStrike = (decisionKey: string) => decisionKey.startsWith('strike:');

/** A rejection new evidence can lift: one more research could resolve, not a retirement and not the owner's strike. */
const isLiftable = (r: { decisionKey: string; outcome: CommissioningOutcome; resolvable: boolean; retired: boolean }) => r.outcome === 'REJECTED' && r.resolvable && !r.retired && !isStrike(r.decisionKey);

/**
 * The channel as the guard reads it, apart from `episodeId` (the episode being pitched: its own candidates are its
 * pitch, not prior stories). Every decision of the channel counts, this episode's included, except the guard's own
 * rows: a guard row repeats the decision it enforced, and read back it would hide that decision's sources (the same
 * source would then be new) or spread a retirement matched by title to another story. For each rejection new evidence
 * can lift, the sources it rests on and every source of its story's research are read with the rest, in one query for
 * them all: the guard takes none of them as new.
 */
export async function loadGuardSnapshot(db: Database | Tx, channelId: string, opts: { episodeId?: string } = {}): Promise<GuardSnapshot> {
  const rows = await db.commissioningDecision.findMany({
    where: { channelId, NOT: { decisionKey: { startsWith: GUARD_ROW_PREFIX } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, decisionKey: true, storyKey: true, projectId: true, stage: true, outcome: true, resolvable: true, retired: true, reason: true, evidence: true, createdAt: true },
  });
  const newest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!newest.has(r.storyKey)) newest.set(r.storyKey, r);
  // The stories whose rejection new evidence can lift, and what is known of each already. First, the sources its
  // rejection rests on, by id (an id that names no stored source is compared as it is).
  const liftable = new Set([...newest].filter(([, r]) => isLiftable(r)).map(([storyKey]) => storyKey));
  const ids = [...new Set([...newest.values()].filter(isLiftable).flatMap((r) => stringsIn((r.evidence as { sourceIds?: unknown } | null)?.sourceIds)))];
  // Then the projects the channel researched the story in: those its ledger rows name (every row of the story, not the
  // newest alone) and those of its candidates in any episode of the channel, the one being pitched included.
  const projectsOf = new Map<string, Set<string>>();
  const researchedIn = (storyKey: string, projectId: string | null) => {
    if (!projectId || !liftable.has(storyKey)) return;
    const set = projectsOf.get(storyKey) ?? new Set<string>();
    projectsOf.set(storyKey, set.add(projectId));
  };
  for (const r of rows) researchedIn(r.storyKey, r.projectId);
  const researched = liftable.size ? await db.episodeCandidate.findMany({ where: { episode: { channelId }, storyKey: { in: [...liftable] }, projectId: { not: null } }, select: { storyKey: true, projectId: true } }) : [];
  for (const c of researched) researchedIn(c.storyKey, c.projectId);
  const projectIds = [...new Set([...projectsOf.values()].flatMap((set) => [...set]))];
  const stored = await db.source.findMany({
    where: { OR: [{ id: { in: ids.filter((i) => UUID.test(i)) } }, { projectId: { in: projectIds } }] },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, projectId: true, url: true, title: true },
  });
  const sources = new Map(stored.map((s) => [s.id, s]));
  const sourcesOfProject = new Map<string, StoredSource[]>();
  for (const s of stored) sourcesOfProject.set(s.projectId, [...(sourcesOfProject.get(s.projectId) ?? []), { url: s.url, title: s.title }]);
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
      dossierSources: [...(projectsOf.get(key) ?? [])].flatMap((projectId) => sourcesOfProject.get(projectId) ?? []),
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
  /** The cited source (its URL or title) that lifted the rejection (null: a new angle, or not yet searched for). */
  source: string | null;
  /** The search result that showed it as new: its page, and when the search says it was published (null as `source`). */
  found: { url: string; publishedDate: string } | null;
}

/**
 * New evidence that cites sources: the candidate is admitted over the rejection only once a search shows one of them
 * as found and new (confirmNewEvidence). A pitch writer can name a source that does not exist, or one as old as the
 * story; a search finds neither published after the decision.
 */
export interface EvidenceCheck {
  /** The prior story, and the rejection the sources are to lift. */
  storyKey: string;
  priorDecisionId: string;
  matchedBy: 'KEY' | 'TITLE';
  matched: string;
  /** The decision's date: only a result published after it shows a source as new. */
  decidedAt: Date;
  /** The cited URLs and quoted titles that are none of the known sources. */
  urls: string[];
  titles: string[];
  /**
   * The content words of the story's name and titles (storyWordsOf): a search result shows a source for the story only
   * when its title, its address or its excerpt carries two of them (one, where the story's name is a single word).
   */
  storyWords: string[];
  /**
   * What the channel already has on the story (the rejection's sources and those of its research), as canonical URLs
   * and normalised titles: a search result that is one of them is not new, whatever date it carries.
   */
  known: { urls: string[]; titles: string[] };
}

/** A search result as the guard reads it: its page, the search's excerpt of it, and when the search says it was published (if it says). */
export interface SearchHit {
  url: string;
  title: string;
  snippet?: string | undefined;
  publishedDate?: string | undefined;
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

const URLS = /https?:\/\/[^\s<>"'[\]{}]+/gi;

/**
 * A URL as it was cited, without what the sentence put after it: closing punctuation, and a closing parenthesis the
 * URL does not open ("(see https://…/page)."). A parenthesis the URL opens is its own ("…/wiki/Mary_Celeste_(ship)").
 */
function citedUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const cut = url.replace(/[.,;:!?]+$/, '');
    const next = cut.endsWith(')') && cut.split(')').length > cut.split('(').length ? cut.slice(0, -1) : cut;
    if (next === url) return url;
    url = next;
  }
}

/**
 * The hosts of living reference pages: general encyclopedias and their mirrors. Such a page is about a story for as
 * long as the story has been known and is rewritten all the time, so the date a search gives it is the date of its last
 * edit, never of anything new: a result from one of these hosts (or a subdomain) is never new evidence, and a pitch
 * that cites one names nothing new. The list is closed and short on purpose; a host is added here and nowhere else.
 */
export const LIVING_REFERENCE_HOSTS: readonly string[] = ['wikipedia.org', 'wikiwand.com', 'kiddle.co', 'britannica.com', 'encyclopedia.com', 'newworldencyclopedia.org', 'citizendium.org', 'infoplease.com'];

function isLivingReference(url: string): boolean {
  const host = domainOf(url);
  return host !== null && matchesDomain(host, LIVING_REFERENCE_HOSTS);
}

/** Words that say when, not what: the names of the months and of the days, whole or shortened (as ideaWords gives them). */
const DATE_NAMES = new Set([
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'],
  ...['jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec'],
  ...['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun'],
]);
/** A word of a date: a month's or a day's name, or a number (a year, a day, a count, "1920s", "3rd"). */
const isDateWord = (word: string) => DATE_NAMES.has(word) || /^\d+(?:st|nd|rd|th|s)?$/.test(word);

/**
 * The content words of a story's name and titles that say what it is, not when: the words a page about the story
 * carries. A year or a month is on every page of its time, so it is not one of them.
 */
export function storyWordsOf(names: readonly string[]): string[] {
  return [...new Set(names.flatMap((n) => [...ideaWords(n)]))].filter((w) => !isDateWord(w));
}

/**
 * Whether a title is one of the known titles, as titled, with a site's name after it, or reworded. The two are
 * compared by what each says beyond the story's own words (`storyWords`), because every page about the story names
 * it: a new article that names the story is not the stored page that is titled with the story's name. A title that
 * says nothing beyond the story's name identifies no page (its address decides). Known when one remainder holds every
 * word of the other, or they share two words or more and repeats() finds one in the other.
 */
function titleKnown(title: string, known: readonly string[], storyWords: readonly string[]): boolean {
  const story = new Set(storyWords);
  const beyond = (t: string) => [...ideaWords(t)].filter((w) => !story.has(w));
  const said = beyond(title);
  if (!said.length) return false;
  return known.some((k) => {
    const stored = beyond(k);
    if (!stored.length) return false;
    const [short, long] = stored.length <= said.length ? [stored, new Set(said)] : [said, new Set(stored)];
    const held = short.filter((w) => long.has(w)).length;
    return held === short.length || (held >= 2 && repeats(said.join(' '), [stored.join(' ')]) !== null);
  });
}

/** What a pitch's new evidence names that the channel does not have on the story (§3.4): sources only. A date names no source. */
export interface NewEvidence {
  /** Public source URLs that are none of the known sources (a URL that cannot be a public source names nothing). */
  urls: string[];
  /**
   * Quoted titles that are none of the known sources' titles, reworded or not, and say more than the story's name and
   * a date: two content words of their own, at least.
   */
  titles: string[];
  /** Cited URLs of living reference pages (LIVING_REFERENCE_HOSTS): never new evidence, so never searched for. */
  reference: string[];
}

/**
 * The sources the channel already has on a rejected story: those its rejection rests on (a stored source by its URL
 * and title; an id that is itself a URL or a title as it is) and every source of its research (its dossiers'), as
 * canonical URLs and normalised titles.
 */
export function knownSources(ledger: Pick<LedgerEntry, 'evidence' | 'dossierSources'>): { urls: string[]; titles: string[] } {
  const isUrl = (t: string) => /^https?:\/\//i.test(t);
  const stored = [...ledger.evidence.sources, ...ledger.dossierSources];
  const ids = ledger.evidence.sourceIds;
  const urls = [...stored.map((s) => s.url), ...ids].filter((u): u is string => !!u && isUrl(u)).map(urlKey);
  const titles = [...stored.map((s) => s.title), ...ids.filter((i) => !UUID.test(i) && !isUrl(i))].filter((t): t is string => !!t).map(normalizedTitle).filter(Boolean);
  return { urls: [...new Set(urls)], titles: [...new Set(titles)] };
}

/**
 * The sources new evidence cites that the channel does not have on the story. Nothing else in the text counts: a date,
 * a count or a claim that something happened since the decision admits nothing, because no search can check it, in
 * quotes or not. A quoted title cites a source only when it says more than the story's own name (`storyNames`: the
 * names and titles it is or was pitched under) and a date: at least two content words that are neither the story's nor
 * a date's ("March 2026", "<the story> 2026" and "<the story> update" name nothing: every page of that month, or
 * about the story, carries them). A living reference page (LIVING_REFERENCE_HOSTS) is never new evidence either.
 */
export function newEvidenceIn(newEvidence: string | null, ledger: Pick<LedgerEntry, 'evidence' | 'dossierSources'>, storyNames: readonly string[] = []): NewEvidence {
  const out: NewEvidence = { urls: [], titles: [], reference: [] };
  const text = newEvidence?.trim();
  if (!text) return out;
  const known = knownSources(ledger);
  const knownUrls = new Set(known.urls);
  const ownWords = new Set(storyWordsOf(storyNames));
  for (const m of text.matchAll(URLS)) {
    const url = citedUrl(m[0]);
    if (!isValidSourceUrl(url) || knownUrls.has(urlKey(url))) continue;
    const list = isLivingReference(url) ? out.reference : out.urls;
    if (!list.includes(url)) list.push(url);
  }
  // Titles are read from the words, not from inside the URLs.
  const words = text.replace(URLS, ' ');
  for (const m of words.matchAll(/["“”«]([^"“”«»]{3,200})["“”»]/g)) {
    // What the title says beyond the story's name and a date.
    const own = [...ideaWords(m[1]!)].filter((w) => !ownWords.has(w) && !isDateWord(w));
    if (own.length < 2) continue;
    // One of the known sources, as it was titled or reworded ("Tunguska Impact Revisited, NASA").
    if (titleKnown(m[1]!, known.titles, [...ownWords])) continue;
    if (!out.titles.includes(m[1]!.trim())) out.titles.push(m[1]!.trim());
  }
  return out;
}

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
 * new evidence only: a cited source that is none of those the channel has on the story (the rejection's, and its
 * research's), admitted once a search shows it as found and published after the decision (`verify`,
 * confirmNewEvidence). A date alone never admits a story, in quotes or not, nor does the story's own name, nor an
 * encyclopedia's page: a pitch that cites no source names nothing new. A story already made comes back only with a new
 * angle (its new evidence: the Judge's originality score at COMMISSION decides it then).
 */
export function resurfacingGuard(snapshot: Pick<GuardSnapshot, 'stories'>, candidates: readonly GuardCandidate[]): GuardVerdict[] {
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
        const names = [c.title, c.subjectKey, ...story.texts];
        const e = newEvidenceIn(c.newEvidence, l, names);
        if (e.urls.length || e.titles.length) {
          admittedOver.push({ storyKey: story.storyKey, over: 'NEW_EVIDENCE', priorDecisionId: l.id, source: null, found: null });
          verify.push({ storyKey: story.storyKey, priorDecisionId: l.id, matchedBy: by, matched: text, decidedAt: l.createdAt, urls: e.urls, titles: e.titles, storyWords: storyWordsOf(names), known: knownSources(l) });
        } else {
          // All it cites is an encyclopedia's page: said so, and nothing is searched for.
          const reason = e.reference.length ? `resurfaced: all it names is an encyclopedia's page (${domainOf(e.reference[0]!)}), which is rewritten all the time and is never new evidence (ledger ${l.id})` : `resurfaced without new evidence (ledger ${l.id})`;
          drops.push({ ...base, rule: 'NO_NEW_EVIDENCE', priorDecisionId: l.id, resolvable: true, retired: false, reason });
          continue;
        }
      }
      if (story.catalogue !== null) {
        if (c.newEvidence?.trim()) admittedOver.push({ storyKey: story.storyKey, over: 'NEW_ANGLE', priorDecisionId: l?.id ?? null, source: null, found: null });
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

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Whether the numbers name a day of the calendar and a time of the day (30 February and 24:00 do not). */
function onTheCalendar(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): boolean {
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(2000, month, 0)).getUTCDate()) return false;
  if (month === 2 && day === 29 && (year % 4 !== 0 || (year % 100 === 0 && year % 400 !== 0))) return false;
  return hour <= 23 && minute <= 59 && second <= 59;
}

/**
 * When a search result says its page was published, or null: it does not say, or not in a form that names a moment
 * (an ISO date or date-time, or an HTTP date; a date without a time is its first moment, a time without a zone is
 * UTC), or the day or the time it gives is not on the calendar ("2026-02-30", "24:00": a parser would roll each over
 * to a later day, and a later day is what makes a source new).
 */
export function publishedAt(raw: string | null | undefined): Date | null {
  const text = raw?.trim();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]((\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?)\s?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i.exec(text);
  const http = /^[A-Za-z]{3},? (\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{2}):(\d{2})(?::(\d{2}))? (?:GMT|UTC|Z|[+-]\d{4})$/.exec(text);
  const n = (v: string | undefined) => Number(v ?? 0);
  if (iso) {
    if (!onTheCalendar(n(iso[1]), n(iso[2]), n(iso[3]), n(iso[5]), n(iso[6]), n(iso[7]))) return null;
    // The zone as the date-time format writes it (+01:00), whichever way the result wrote it (+0100, +01, z).
    const zone = (z: string | undefined) => (!z ? 'Z' : /^z$/i.test(z) ? 'Z' : `${z.slice(0, 3)}:${z.replace(':', '').slice(3) || '00'}`);
    const ms = Date.parse(iso[4] ? `${iso[1]}-${iso[2]}-${iso[3]}T${iso[4]}${zone(iso[8])}` : `${iso[1]}-${iso[2]}-${iso[3]}T00:00:00Z`);
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  if (http) {
    if (!onTheCalendar(n(http[3]), MONTHS.indexOf(http[2]!.toLowerCase()) + 1, n(http[1]), n(http[4]), n(http[5]), n(http[6]))) return null;
    const ms = Date.parse(text.replace(/ Z$/, ' GMT'));
    return Number.isNaN(ms) ? null : new Date(ms);
  }
  return null;
}

/**
 * How the search results show a cited source: NEW (a result shows it, is none of the known sources, is no
 * encyclopedia's page, is about the story, and was published after the decision and not after now), KNOWN (it is one
 * the channel already has), REFERENCE (a living reference page), UNRELATED (the page says nothing of the story),
 * UNDATED (the search gives no date it was published, or one that is not on the calendar), FUTURE (dated after now),
 * OLD (published on or before the decision), or NOT_FOUND (no result shows it).
 */
export type CitationStatus = 'NEW' | 'KNOWN' | 'REFERENCE' | 'UNRELATED' | 'UNDATED' | 'FUTURE' | 'OLD' | 'NOT_FOUND';

/** A cited source as the search results show it: the citation (its URL or title), and the result that shows it. */
export type Citation =
  | { status: 'NEW'; source: string; url: string; publishedDate: string }
  | { status: 'KNOWN' | 'REFERENCE' | 'UNRELATED' | 'UNDATED'; source: string; url: string }
  | { status: 'OLD' | 'FUTURE'; source: string; url: string; publishedAt: Date }
  | { status: 'NOT_FOUND' };

/** The words of a URL as a page's words are read: its host and path, decoded. */
function urlWords(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

/**
 * Whether a search result is about the story: its title, its address or its excerpt carries two of the story's words,
 * or one where the story's name (its key) is a single word. One shared word of a longer name is a common word as often
 * as not ("great", "disaster", "wave"): a page on another disaster is not about this one.
 */
function aboutStory(r: SearchHit, check: Pick<EvidenceCheck, 'storyKey' | 'storyWords'>): boolean {
  const carried = ideaWords(`${r.title} ${r.snippet ?? ''} ${urlWords(r.url)}`);
  const needed = storyWordsOf([check.storyKey]).length >= 2 ? 2 : 1;
  return check.storyWords.filter((w) => carried.has(w)).length >= needed;
}

/**
 * What the search results show of a check's cited sources (§3.4), at `now` (the job's clock). A source lifts a
 * rejection only when a result shows it (a URL by its canonical form, a title by its words) and that result
 * - is none of the known sources: not by its URL, and not by its title compared the way a cited title is (titleKnown:
 *   as titled, with a site's name after it, or reworded, the story's own words aside: the same page at another
 *   address is the same source, and a new page that names the story is not);
 * - is no living reference page (LIVING_REFERENCE_HOSTS);
 * - is about the story (two of its words, or one where its name is one word): a page that shares a date or two
 *   common words with the citation, and one common word or nothing with the story, is no source for it;
 * - carries a date of publication after the decision, on the calendar and not after `now`. A result with no such
 *   date, or one on or before the decision, shows nothing new: the story's best-known pages, which a search for the
 *   story always returns, are as old as the story.
 * The first NEW result wins (a cited URL before a cited title); else what the first result that shows a citation says.
 */
export function citationIn(check: Pick<EvidenceCheck, 'storyKey' | 'urls' | 'titles' | 'decidedAt' | 'known' | 'storyWords'>, results: readonly SearchHit[], now: Date): Citation {
  const knownUrls = new Set(check.known.urls);
  const cited: { source: string; shows: (r: SearchHit) => boolean }[] = [
    ...check.urls.map((u) => ({ source: u, shows: (r: SearchHit) => urlKey(r.url) === urlKey(u) })),
    ...check.titles.map((t) => ({ source: t, shows: (r: SearchHit) => titleFound(t, r.title) })),
  ];
  let other: Citation | null = null;
  for (const c of cited) {
    for (const r of results) {
      if (!c.shows(r)) continue;
      const at = publishedAt(r.publishedDate);
      if (knownUrls.has(urlKey(r.url)) || titleKnown(r.title, check.known.titles, check.storyWords)) other ??= { status: 'KNOWN', source: c.source, url: r.url };
      else if (isLivingReference(r.url)) other ??= { status: 'REFERENCE', source: c.source, url: r.url };
      else if (!aboutStory(r, check)) other ??= { status: 'UNRELATED', source: c.source, url: r.url };
      else if (at === null) other ??= { status: 'UNDATED', source: c.source, url: r.url };
      else if (at.getTime() > now.getTime()) other ??= { status: 'FUTURE', source: c.source, url: r.url, publishedAt: at };
      else if (at.getTime() <= check.decidedAt.getTime()) other ??= { status: 'OLD', source: c.source, url: r.url, publishedAt: at };
      else return { status: 'NEW', source: c.source, url: r.url, publishedDate: r.publishedDate!.trim() };
    }
  }
  return other ?? { status: 'NOT_FOUND' };
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Why a cited source the results do not show as new drops the story, in the words its drop and its ledger row carry. */
function notNewReason(c: Exclude<Citation, { status: 'NEW' }>, check: Pick<EvidenceCheck, 'priorDecisionId' | 'decidedAt'>): string {
  const ledger = `(ledger ${check.priorDecisionId})`;
  switch (c.status) {
    case 'NOT_FOUND':
      return `resurfaced: the new evidence it names could not be found ${ledger}`;
    case 'KNOWN':
      return `resurfaced: the source it names is one the channel already has on the story ${ledger}`;
    case 'REFERENCE':
      return `resurfaced: the source it names is shown only by an encyclopedia's page (${domainOf(c.url)}), which is rewritten all the time and is never new evidence ${ledger}`;
    case 'UNRELATED':
      return `resurfaced: the page a search shows for the source it names says nothing of the story, so it is no evidence for it ${ledger}`;
    case 'FUTURE':
      return `resurfaced: the source it names is not shown to be new: the search dates it ${dayOf(c.publishedAt)}, a day that has not come ${ledger}`;
    case 'UNDATED':
      return `resurfaced: the source it names is not shown to be new: the search gives no date it was published, and only a source published after the decision of ${dayOf(check.decidedAt)} brings the story back ${ledger}`;
    case 'OLD':
      return `resurfaced: the source it names is not new: it was published on ${dayOf(c.publishedAt)}, not after the decision of ${dayOf(check.decidedAt)} ${ledger}`;
  }
}

/**
 * The verdict once the searches are in (§3.4), at `now` (the job's clock): an admission over a rejection on cited
 * sources stands only when the results show one of them as found and new (citationIn) for each rejection it lifts;
 * otherwise the candidate is dropped as NO_NEW_EVIDENCE, with why.
 */
export function confirmNewEvidence(verdict: GuardVerdict, results: readonly SearchHit[], now: Date): GuardVerdict {
  if (verdict.drop || !verdict.verify.length) return verdict;
  const lifted = new Map<string, Extract<Citation, { status: 'NEW' }>>();
  for (const check of verdict.verify) {
    const c = citationIn(check, results, now);
    if (c.status !== 'NEW') {
      const drop: GuardDrop = {
        key: verdict.key,
        rule: 'NO_NEW_EVIDENCE',
        matchedStoryKey: check.storyKey,
        matchedBy: check.matchedBy,
        matched: check.matched,
        priorDecisionId: check.priorDecisionId,
        resolvable: true,
        retired: false,
        reason: notNewReason(c, check),
      };
      return { key: verdict.key, drop, admittedOver: [], verify: [] };
    }
    lifted.set(check.storyKey, c);
  }
  const admittedOver = verdict.admittedOver.map((a) => {
    const c = a.over === 'NEW_EVIDENCE' ? lifted.get(a.storyKey) : undefined;
    return c ? { ...a, source: c.source, found: { url: c.url, publishedDate: c.publishedDate } } : a;
  });
  return { ...verdict, admittedOver, verify: [] };
}

/** Why a theme cannot be pitched: an open episode has it, or the owner denied it less than THEME_DENIAL_DAYS ago. */
export interface ThemeProblem {
  why: 'OPEN' | 'DENIED';
  episodeId: string;
  /** The open or denied episode's theme. */
  theme: string;
  reason: string | null;
  /** KEY: the same theme key; WORDS: the theme reworded (the same subject, and most of the content words shared). */
  matchedBy: 'KEY' | 'WORDS';
}

/**
 * Words that lead a theme without being what it is about: a count ("Five …", "100 …") or one of a short, closed list
 * of modifiers (more, most, great, famous, real, these, those, history's, world's), as ideaWords gives them ("famou",
 * "history"). A denied theme does not come back with one of them put in front.
 */
const THEME_LEAD_WORDS = new Set(['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'dozen', 'hundred', 'thousand', 'more', 'most', 'great', 'famou', 'real', 'these', 'those', 'history', 'world']);

/**
 * A word without its plural ending, the same way for both themes compared: every trailing s goes, and so does the
 * "es" after a sibilant or an o (ideaWords has taken one s of a word longer than four letters already, so what is
 * left of "witnesses" is "witnesse"): "witnesses" and "witness", "hoaxes" and "hoax", "classes" and "class",
 * "discoveries" and "discovery" meet; "planes" and "plans" do not. The stem is for comparing, not for reading.
 */
function subjectStem(word: string): string {
  let w = word.replace(/s+$/, '');
  if (/(?:[sxzo]|[cs]h)e$/.test(w)) w = w.slice(0, -1).replace(/s+$/, '');
  else if (w.length > 3 && w.endsWith('ie')) w = `${w.slice(0, -2)}y`;
  return w || word;
}

/**
 * A theme's subjects: its first two content words after any leading count or modifier, without their plural endings
 * ("Five science experiments that went wrong" → "science", "experiment"). The first is its subject as written; the
 * second is its subject when the first only describes it. Empty: the theme has no content word.
 */
export function themeSubjects(theme: string): string[] {
  const words = [...ideaWords(theme)];
  let lead = 0;
  while (lead < words.length - 1 && (/^\d+$/.test(words[lead]!) || THEME_LEAD_WORDS.has(words[lead]!))) lead += 1;
  return words.slice(lead, lead + 2).map(subjectStem);
}

/** A theme's subject: the first of its subjects (themeSubjects). Null: the theme has no content word. */
export function themeSubject(theme: string): string | null {
  return themeSubjects(theme)[0] ?? null;
}

/**
 * Whether one theme rewords another: they share a subject and most of their content words (repeats()). They share a
 * subject when the first content word of the shorter theme (a leading count or modifier aside) is among the first two
 * of the other: "Science experiments that went horribly wrong" and "Five experiments that went horribly wrong" are
 * "Experiments that went horribly wrong" again. The words after the subject are a theme's frame, and a frame is shared
 * by many themes: "Rescues that went horribly wrong" is not "Experiments that went horribly wrong", though three of
 * its four words are.
 */
export function rewordsTheme(theme: string, other: string): boolean {
  const [a, b] = [themeSubjects(theme), themeSubjects(other)];
  if (!a.length || !b.length) return false;
  const [sizeA, sizeB] = [ideaWords(theme).size, ideaWords(other).size];
  const shared = (short: string[], long: string[]) => long.includes(short[0]!);
  const sameSubject = sizeA === sizeB ? shared(a, b) || shared(b, a) : sizeA < sizeB ? shared(a, b) : shared(b, a);
  return sameSubject && repeats(theme, [other]) !== null;
}

/**
 * The theme guard (§3.4): a theme an open episode has, or one the owner denied in the last THEME_DENIAL_DAYS days, by
 * its key or reworded (rewordsTheme: the same subject and most of the words, "Experiments gone horribly wrong" and
 * "More experiments that went horribly wrong" repeat "Experiments that went horribly wrong"). A theme on another
 * subject is a different theme, whatever else it shares ("Rescues that went horribly wrong"), and so is one that
 * shares a word or two, no more.
 */
/** Why a theme is refused, in plain words (what the pitch writer and the owner are told). */
export function themeWhy(p: ThemeProblem): string {
  return p.why === 'OPEN' ? `repeats the theme of an episode still open ("${p.theme}")` : `repeats a theme the owner denied in the last ${THEME_DENIAL_DAYS} days ("${p.theme}"${p.reason ? `: ${p.reason}` : ''})`;
}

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
  const hit = byKey ?? live.find(({ t }) => rewordsTheme(theme, t.theme));
  if (!hit) return null;
  return { why: hit.why, episodeId: hit.t.episodeId, theme: hit.t.theme, reason: hit.why === 'DENIED' ? hit.t.reason : null, matchedBy: byKey ? 'KEY' : 'WORDS' };
}
