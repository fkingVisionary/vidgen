import { createHash } from 'node:crypto';
import type { CommissioningOutcome, CommissioningStage, EpisodeCandidateStatus, EpisodeStatus } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { isValidSourceUrl, normalizeUrl } from '@docengine/research';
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
   * What the channel already has on the story (the rejection's sources and those of its research), as canonical URLs
   * and normalised titles: a search result that is one of them is not new, whatever date it carries.
   */
  known: { urls: string[]; titles: string[] };
}

/** A search result as the guard reads it: its page, and when the search says it was published (if it says). */
export interface SearchHit {
  url: string;
  title: string;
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

const URLS = /https?:\/\/[^\s<>"'()[\]{}]+/gi;

/** What a pitch's new evidence names that the channel does not have on the story (§3.4): sources only. A date names no source. */
export interface NewEvidence {
  /** Public source URLs that are none of the known sources (a URL that cannot be a public source names nothing). */
  urls: string[];
  /** Quoted titles of two words or more that are none of the known sources' titles, reworded or not. */
  titles: string[];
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
 * a count or a claim that something happened since the decision admits nothing, because no search can check it. Nor
 * does the story's own name in quotes (`storyNames`: the names and titles it is or was pitched under): every page
 * about the story carries it, the newest ones included, so it cites no source.
 */
export function newEvidenceIn(newEvidence: string | null, ledger: Pick<LedgerEntry, 'evidence' | 'dossierSources'>, storyNames: readonly string[] = []): NewEvidence {
  const out: NewEvidence = { urls: [], titles: [] };
  const text = newEvidence?.trim();
  if (!text) return out;
  const known = knownSources(ledger);
  const knownUrls = new Set(known.urls);
  const ownWords = new Set(storyNames.flatMap((n) => [...ideaWords(n)]));
  for (const m of text.matchAll(URLS)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (isValidSourceUrl(url) && !knownUrls.has(urlKey(url)) && !out.urls.includes(url)) out.urls.push(url);
  }
  // Titles are read from the words, not from inside the URLs.
  const words = text.replace(URLS, ' ');
  for (const m of words.matchAll(/["“”«]([^"“”«»]{3,200})["“”»]/g)) {
    const title = normalizedTitle(m[1]!);
    if (title.split(' ').length < 2) continue;
    // The story's name, whole or in part, and nothing more: no source.
    if (ownWords.size && [...ideaWords(m[1]!)].every((w) => ownWords.has(w))) continue;
    // One of the known sources, as it was titled or reworded ("Tunguska Impact Revisited, NASA").
    if (known.titles.some((k) => k === title || k.includes(title) || title.includes(k)) || repeats(title, known.titles) !== null) continue;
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
 * confirmNewEvidence). A date alone never admits a story, nor does the story's own name in quotes: a pitch that cites
 * no source names nothing new. A story
 * already made comes back only with a new angle (its new evidence: the Judge's originality score at COMMISSION decides
 * it then).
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
        const e = newEvidenceIn(c.newEvidence, l, [c.title, c.subjectKey, ...story.texts]);
        if (e.urls.length || e.titles.length) {
          admittedOver.push({ storyKey: story.storyKey, over: 'NEW_EVIDENCE', priorDecisionId: l.id, source: null, found: null });
          verify.push({ storyKey: story.storyKey, priorDecisionId: l.id, matchedBy: by, matched: text, decidedAt: l.createdAt, urls: e.urls, titles: e.titles, known: knownSources(l) });
        } else {
          drops.push({ ...base, rule: 'NO_NEW_EVIDENCE', priorDecisionId: l.id, resolvable: true, retired: false, reason: `resurfaced without new evidence (ledger ${l.id})` });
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

/**
 * When a search result says its page was published, or null: it does not say, or not in a form that names a moment
 * (an ISO date or date-time, or an HTTP date; a date without a time is its first moment, a time without a zone is UTC).
 */
export function publishedAt(raw: string | null | undefined): Date | null {
  const text = raw?.trim();
  if (!text) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)\s?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i.exec(text);
  const http = /^[A-Za-z]{3},? \d{1,2} [A-Za-z]{3} \d{4} \d{2}:\d{2}(?::\d{2})? (?:GMT|UTC|Z|[+-]\d{4})$/.test(text);
  if (!iso && !http) return null;
  // The zone as the date-time format writes it (+01:00), whichever way the result wrote it (+0100, +01, z).
  const zone = (z: string | undefined) => (!z ? 'Z' : /^z$/i.test(z) ? 'Z' : `${z.slice(0, 3)}:${z.replace(':', '').slice(3) || '00'}`);
  const ms = iso ? Date.parse(iso[2] ? `${iso[1]}T${iso[2]}${zone(iso[3])}` : `${iso[1]}T00:00:00Z`) : Date.parse(text.replace(/ Z$/, ' GMT'));
  return Number.isNaN(ms) ? null : new Date(ms);
}

/**
 * How the search results show a cited source: NEW (a result shows it, is none of the known sources and was published
 * after the decision), KNOWN (it is one the channel already has), OLD (published on or before the decision), UNDATED
 * (the search gives no date it was published), or NOT_FOUND (no result shows it).
 */
export type CitationStatus = 'NEW' | 'KNOWN' | 'OLD' | 'UNDATED' | 'NOT_FOUND';

/** A cited source as the search results show it: the citation (its URL or title), and the result that shows it. */
export type Citation =
  | { status: 'NEW'; source: string; url: string; publishedDate: string }
  | { status: 'KNOWN' | 'UNDATED'; source: string; url: string }
  | { status: 'OLD'; source: string; url: string; publishedAt: Date }
  | { status: 'NOT_FOUND' };

/**
 * What the search results show of a check's cited sources (§3.4). A source lifts a rejection only when a result shows
 * it (a URL by its canonical form, a title by its words), that result is none of the known sources (by its URL or its
 * exact title), and it carries a date of publication after the decision. A result with no such date, or one on or
 * before the decision, shows nothing new: the story's best-known pages, which a search for the story always returns,
 * are as old as the story. The first NEW result wins (a cited URL before a cited title); else what the first result
 * that shows a citation says.
 */
export function citationIn(check: Pick<EvidenceCheck, 'urls' | 'titles' | 'decidedAt' | 'known'>, results: readonly SearchHit[]): Citation {
  const knownUrls = new Set(check.known.urls);
  const knownTitles = new Set(check.known.titles);
  const cited: { source: string; shows: (r: SearchHit) => boolean }[] = [
    ...check.urls.map((u) => ({ source: u, shows: (r: SearchHit) => urlKey(r.url) === urlKey(u) })),
    ...check.titles.map((t) => ({ source: t, shows: (r: SearchHit) => titleFound(t, r.title) })),
  ];
  let other: Citation | null = null;
  for (const c of cited) {
    for (const r of results) {
      if (!c.shows(r)) continue;
      const at = publishedAt(r.publishedDate);
      if (knownUrls.has(urlKey(r.url)) || knownTitles.has(normalizedTitle(r.title))) other ??= { status: 'KNOWN', source: c.source, url: r.url };
      else if (at === null) other ??= { status: 'UNDATED', source: c.source, url: r.url };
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
    case 'UNDATED':
      return `resurfaced: the source it names is not shown to be new: the search gives no date it was published, and only a source published after the decision of ${dayOf(check.decidedAt)} brings the story back ${ledger}`;
    case 'OLD':
      return `resurfaced: the source it names is not new: it was published on ${dayOf(c.publishedAt)}, not after the decision of ${dayOf(check.decidedAt)} ${ledger}`;
  }
}

/**
 * The verdict once the searches are in (§3.4): an admission over a rejection on cited sources stands only when the
 * results show one of them as found and new (citationIn) for each rejection it lifts; otherwise the candidate is
 * dropped as NO_NEW_EVIDENCE, with why.
 */
export function confirmNewEvidence(verdict: GuardVerdict, results: readonly SearchHit[]): GuardVerdict {
  if (verdict.drop || !verdict.verify.length) return verdict;
  const lifted = new Map<string, Extract<Citation, { status: 'NEW' }>>();
  for (const check of verdict.verify) {
    const c = citationIn(check, results);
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
 * A theme's subject: its first content word, without its plural ending ("Experiments that went horribly wrong" and
 * "When an experiment goes wrong" → "experiment"). Null: the theme has no content word.
 */
export function themeSubject(theme: string): string | null {
  const [first] = ideaWords(theme);
  if (!first) return null;
  // ideaWords drops the plural s of a word longer than four letters; the rest of a plural ending goes here, the same
  // way for both themes compared: "maps" and "map", "hoaxes" and "hoax", "discoveries" and "discovery". An e is part
  // of a plural only after a sibilant or an o: "planes" and "plans" stay two subjects.
  const stem = first.length > 3 && first.endsWith('s') && !first.endsWith('ss') ? first.slice(0, -1) : first;
  if (stem.length > 3 && stem.endsWith('ie')) return `${stem.slice(0, -2)}y`;
  return stem.length > 3 && /(?:[xzso]|[cs]h)e$/.test(stem) ? stem.slice(0, -1) : stem;
}

/**
 * Whether one theme rewords another: they share their subject (their first content word) and most of their content
 * words (repeats()). The words after the subject are a theme's frame, and a frame is shared by many themes: "Rescues
 * that went horribly wrong" is not "Experiments that went horribly wrong", though three of its four words are.
 */
export function rewordsTheme(theme: string, other: string): boolean {
  const subject = themeSubject(theme);
  return subject !== null && subject === themeSubject(other) && repeats(theme, [other]) !== null;
}

/**
 * The theme guard (§3.4): a theme an open episode has, or one the owner denied in the last THEME_DENIAL_DAYS days, by
 * its key or reworded (rewordsTheme: the same subject and most of the words, "Experiments gone horribly wrong" repeats
 * "Experiments that went horribly wrong"). A theme on another subject is a different theme, whatever else it shares
 * ("Rescues that went horribly wrong"), and so is one that shares a word or two, no more.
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
  const hit = byKey ?? live.find(({ t }) => rewordsTheme(theme, t.theme));
  if (!hit) return null;
  return { why: hit.why, episodeId: hit.t.episodeId, theme: hit.t.theme, reason: hit.why === 'DENIED' ? hit.t.reason : null, matchedBy: byKey ? 'KEY' : 'WORDS' };
}
