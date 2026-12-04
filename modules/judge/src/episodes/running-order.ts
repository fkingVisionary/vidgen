import { PILOT_MIN_STORIES, RunningOrder, type ChannelFormat, type EpisodeSegmentRole, type PlannedSec, type RunningOrderSegment } from '@docengine/core';

/**
 * The running order (docs/design/ANTHOLOGY_EPISODES.md §5.2, §5.4, §5.5, §5.7): which story opens, which closes, and
 * how the ones between are arranged so that no two similar stories sit side by side. Pure code; the Judge's EPISODE
 * gate judges what it proposes.
 *
 *   1. Opener: the highest COMMISSION `curiosity`, the probe's `preferredHits` breaking a tie; never a TRAGEDY.
 *   2. Closer: the highest `commission_score` among the rest.
 *   3. Middle: every arrangement of the stories between them, scored by adjacency penalties over the whole sequence;
 *      the lowest wins, and a tie goes to the order with the larger `commission_score` earlier.
 *   4. A pair at a penalty of 3 or more is an orderProblem ("two similar stories side by side").
 *   5. The estimate: the stories' script estimates plus the connective parts' midpoints.
 *
 * Ties the design leaves open are broken without looking at the input's order, so equal inputs give one answer
 * whatever order the stories come in:
 *   - Stories tied on rule 1 are all valid openers, and stories tied on rule 2 are all valid closers. Every such
 *     opener and closer is tried, and the whole sequences are compared as rule 3 compares middles: the lowest
 *     penalty, then the larger commission_score earlier.
 *   - Then, when the Judge proposed an order (§5.5), its order: the sequence whose first differing story the Judge
 *     put earlier. With a Judge's order this comes before rule 3's commission_score tiebreak: among the orders the
 *     rules allow at the lowest penalty, the Judge's preference decides.
 *   - Last, the candidate keys in their natural order (K2 before K10): unique, so the answer is always one order.
 * Pairs to keep apart (§5.4) come before the penalty: an order that keeps them apart always beats one that does
 * not. When no order allowed by rules 1 and 2 can keep them apart, the best one that cannot is returned, and its
 * orderProblems say so.
 *
 * The search. Up to EXACT_SEARCH_MAX_STORIES (8) stories every arrangement is tried, as above (EXACT). A format may
 * tell up to MAX_ORDER_STORIES (12), where trying every arrangement of tied stories is factorial work, so above
 * eight the search is BOUNDED: for each opener rule 1 allows and each closer rule 2 allows after it, a dynamic
 * programme over the sets of middle stories finds the fewest pairs not kept apart and then the lowest penalty,
 * exactly; among the middles at that lowest it fills each position, first to last, with the story the Judge put
 * earlier (when there is a Judge's order), then the one with the larger commission_score, then the lower candidate
 * key. The best of each opener and closer are then compared as above. A bounded order therefore keeps as many
 * pairs apart, at the same penalty, as the exact search would, and like it never depends on the order the stories
 * are given in. It can differ only in which of several equal orders it is: it settles ties position by position,
 * where the exact search compares the whole of the Judge's order before any commission_score. Its work is at most
 * 12 × 11 opener and closer pairs × 2^10 sets × 10 × 10 steps: tens of milliseconds. The result says which search
 * was used.
 */

// ── Inputs ───────────────────────────────────────────────────────────────────

/** One story as the running order reads it: an ACCEPTED candidate, its COMMISSION scores and its approved script. */
export interface OrderStory {
  /** The candidate's key in its episode: K1, K2, … */
  candidateKey: string;
  /** Its COMMISSION judgement's `curiosity` criterion score (0–10). */
  curiosity: number;
  /** The discovery probe's results on the preferred domains (episode_candidates.probe.preferredHits). */
  preferredHits: number;
  /** The weighted COMMISSION score (episode_candidates.commission_score). */
  commissionScore: number;
  /** One of the profile's editorial subjects. */
  subject: string;
  /** The pitch's era: a decade or a century ("1950s", "17th century", "present"); see eraCentury. */
  era: string;
  /** Country or region; see regionBucket. */
  region: string;
  /** MYSTERY | TRIUMPH | TRAGEDY | ABSURD | WONDER | SCANDAL. */
  tone: string;
  /** The approved script's estimatedDurationSec. */
  estimatedSec: number;
}

export interface RunningOrderOptions {
  /** The version the order is written as (the episode's order_version + 1). Default 1. */
  orderVersion?: number;
  /**
   * Pairs of candidate keys that must not be adjacent: an orderProblem's pair, forbidden when code re-proposes (§5.4).
   * A pair naming a story that is not among the stories given (one dropped or replaced since the pair was recorded)
   * is ignored: there is nothing to keep apart.
   */
  forbiddenPairs?: readonly (readonly [string, string])[];
  /** A Judge's proposed order (candidate keys, first to last; unnamed stories after them): the tiebreak (§5.5). */
  preference?: readonly string[];
}

/** Up to this many stories the search tries every arrangement (EXACT); above it, it is BOUNDED. */
export const EXACT_SEARCH_MAX_STORIES = 8;
/** The most stories a running order tells: the format contract's bound on stories.max. */
export const MAX_ORDER_STORIES = 12;

/** How an order was searched for: every arrangement tried, or the bounded method for more than eight stories. */
export type OrderSearch = 'EXACT' | 'BOUNDED';

// ── Penalties ────────────────────────────────────────────────────────────────

/** What two adjacent stories cost the order when they share something (§5.2 rule 3). */
export const ADJACENCY_PENALTY = { subject: 3, era: 2, region: 2, tone: 2, tragedies: 3 } as const;
/** An adjacent pair at this penalty or more is an orderProblem: two similar stories side by side (§5.2 rule 4). */
export const ORDER_PROBLEM_AT = 3;
/** The tone an opener never has, and that two adjacent stories pay extra for sharing. */
export const TRAGEDY = 'TRAGEDY';

/** The penalty of one adjacent pair and what it is made of ("same subject (science)", "two tragedies"). */
export interface PairPenalty {
  penalty: number;
  reasons: string[];
}

/** One adjacent pair of an order, by candidate key, with its penalty. */
export interface AdjacentPair extends PairPenalty {
  from: string;
  to: string;
}

/**
 * The century an era falls in: the running order's "same era" (+2 for two adjacent stories of one century). It is
 * not the pitch's own era key (episodes/pitch.ts normalises the era's text, so each decade is an era of its own
 * there): three stories of the 1950s, 1960s and 1970s are three eras to the pitch's variety rule and one century
 * here. The pitch gives a decade or a century; years, ranges, "c."/"circa", AD/CE/BC/BCE and words like "early" or
 * "late" are read too:
 * - a year or a decade is in the century of its hundreds: "1950s" and "1900" → "20th century", "1620s" → "17th
 *   century", "c. 301 AD" → "4th century" (the 1900s are the 20th century, as people count them);
 * - "Nth century" is that century ("late 19th century" → "19th century"; "5th century BC" → "5th century BC", BC
 *   centuries counted strictly: 500–401 BC);
 * - "1900s" (a whole hundred) spans 1900–1999, "1950s" spans 1950–1959;
 * - a range is the century of its midpoint, from its first year to its last: "1890s–1910s" is 1890–1919, midpoint
 *   1904.5, "20th century"; "200 BC – 100 AD" → "1st century BC";
 * - "present", "present day", "today", "nowadays" and "contemporary" are `presentYear` (default: this year);
 * - a number written with thousands separators is one number, whether the separator is a comma, a dot or a space:
 *   "10,000 BC", "10.000 BC" and "10 000 BC" → "100th century BC" (so the two years of a range are written with a
 *   dash or a word between them, not a bare space);
 * - a year of one or two digits, or of more than four, counts only with an era designator ("79 AD", "10,000 BC"),
 *   so "Apollo 11" and "20,000 leagues" are not years;
 * - a century may be any this function gives, so its own answer reads back as itself: "100th century BC" →
 *   "100th century BC";
 * - a number that counts years is not a year: "1,200 years ago", "300-year-old" and "65 million years ago" name no
 *   date, and are read as words;
 * - anything with no date in it ("Bronze Age", "The Bronze Age", "1,200 years ago") is a bucket of its own words
 *   ("bronze age", "1200 years ago"): two Bronze Age stories are one era, and a Bronze Age story shares no bucket
 *   with a dated one;
 * - an era with no words at all is null, and null is never the same era as anything.
 */
export function eraCentury(era: string, presentYear: number = new Date().getUTCFullYear()): string | null {
  const text = era.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const span = eraSpan(text, presentYear);
  if (span) {
    const mid = (span[0] + span[1]) / 2;
    return mid >= 0 ? `${ordinal(Math.floor(mid / 100) + 1)} century` : `${ordinal(Math.ceil(-mid / 100))} century BC`;
  }
  const words = text.replace(THOUSANDS, '$1').replace(/^\s*the\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();
  return words || null;
}

/** A region's bucket: the country or region before any detail ("Soviet Union, Ural Mountains" → "soviet union"); null when empty. */
export function regionBucket(region: string): string | null {
  const head = region.split(/[,;(/]/)[0] ?? region;
  const words = head.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/^\s*the\s+/, '').replace(/\s+/g, ' ').trim();
  return words || null;
}

/**
 * The penalty of two adjacent stories (§5.2 rule 3): same subject +3, same era (eraCentury) +2, same region +2, same
 * tone +2, two tragedies +3 (so two tragedies side by side cost 5).
 */
export function pairPenalty(a: OrderStory, b: OrderStory): PairPenalty {
  return penaltyOf(prepareOne(a), prepareOne(b));
}

/** Every adjacent pair of stories in the order given (first to last), with its penalty: what the EPISODE digest shows. */
export function adjacencyPenalties(stories: readonly OrderStory[]): AdjacentPair[] {
  const prepared = stories.map(prepareOne);
  return prepared.slice(1).map((b, i) => ({ from: prepared[i]!.s.candidateKey, to: b.s.candidateKey, ...penaltyOf(prepared[i]!, b) }));
}

// ── The connective parts ─────────────────────────────────────────────────────

/**
 * The connective parts' share of an episode of `stories` stories (seconds), each at the midpoint of its seconds
 * range: the cold open, the intro, a transition between every two stories, and the conclusion — whichever the
 * format has. Say What?'s format: 45 + 30 + 10 × 4 + 67.5 = 182.5 s for five stories, 162.5 s for three.
 */
export function connectiveMidpointsSec(format: Pick<ChannelFormat, 'parts'>, stories: number): number {
  if (!Number.isInteger(stories) || stories < 1) throw new RangeError(`An episode tells at least one story, not ${stories}`);
  let sec = 0;
  for (const p of format.parts) {
    if (p.part === 'STORY' || !p.seconds) continue;
    sec += ((p.seconds.min + p.seconds.max) / 2) * (p.part === 'TRANSITION' ? stories - 1 : 1);
  }
  return sec;
}

// ── The proposal ─────────────────────────────────────────────────────────────

/** Code's proposal: the running order, and how it was searched for. */
export interface RunningOrderProposal {
  order: RunningOrder;
  /** BOUNDED for more than EXACT_SEARCH_MAX_STORIES stories: the lowest penalty still, with coarser tie-breaks. */
  search: OrderSearch;
}

/**
 * The running order code proposes for these stories (§5.2 rules 1–5), for three stories (a pilot, §5.7, has one
 * story between its opener and its closer) up to MAX_ORDER_STORIES: segments COLD_OPEN, INTRO, S1, T1, S2, …, Sn,
 * CONCLUSION with each part's planned length from the format, the estimated runtime, the order's penalty and its
 * problems. The result depends only on the stories, never on the order they are given in. `search` says whether
 * every arrangement was tried or, above eight stories, the bounded method was used.
 */
export function proposeRunningOrder(stories: readonly OrderStory[], format: ChannelFormat, opts: RunningOrderOptions = {}): RunningOrderProposal {
  const prepared = prepare(stories, format);
  const ctx = searchContext(prepared, opts);
  const { openers, allTragedies } = openersOf(prepared);
  const search: OrderSearch = prepared.length <= EXACT_SEARCH_MAX_STORIES ? 'EXACT' : 'BOUNDED';
  let best: Scored | null = null;
  for (const opener of openers) {
    const rest = prepared.filter((p) => p !== opener);
    for (const closer of closersOf(rest)) {
      const middle = rest.filter((p) => p !== closer);
      if (search === 'EXACT') best = bestMiddle(ctx, opener, closer, middle, best);
      else {
        const found = boundedMiddle(ctx, opener, closer, middle);
        if (!best || compareScored(ctx, found, best) < 0) best = found;
      }
    }
  }
  const sequence = best!.sequence;
  const problems = orderProblems(ctx, sequence);
  if (allTragedies) problems.unshift('Every story is a tragedy, so the opener is one too (an opener is never a tragedy when another story can open)');
  return { order: buildOrder(sequence, format, opts.orderVersion ?? 1, best!.penalty, problems), search };
}

/** What became of a Judge's proposed order (§5.5). */
export interface OrderProposalResult {
  /** ACCEPTED: the Judge's order satisfies rules 1–4 and is the new order. FALLBACK: code's proposal, with the Judge's order as the tiebreak. */
  outcome: 'ACCEPTED' | 'FALLBACK';
  order: RunningOrder;
  /** How code's order was searched for (FALLBACK); null when the Judge's order was accepted, which needs no search. */
  search: OrderSearch | null;
  /** The Judge's order as candidate keys, as far as it could be read. */
  proposed: string[];
  /** Why the proposal was not accepted (empty when it was). */
  problems: string[];
}

/**
 * A Judge's proposed order (§5.5), written as positions of the current order ("S3,S1,S2,S5,S4"; candidate keys such
 * as "K4" are read too). `stories` are the current order's stories in its order: S1 is stories[0]. The order may
 * come with words around it. A run is as many S or K tokens as there are stories, one after the other with only
 * punctuation and spaces between them, that names every story once: "Move S4 up: S1,S4,S2,S3,S5." holds one, and
 * reads as S1,S4,S2,S3,S5. Every run of the text is looked at, wherever it starts:
 *   - when they all give the same order, that order is the proposal;
 *   - when two give different orders, the text cannot be read as one order and the proposal is not accepted, with
 *     the problem "the proposal holds more than one order". "End with S2: S1,S3,S4,S5,S2" is such a text (a token
 *     stands right before the list: S2,S1,S3,S4,S5 is a run too), and so is "S1,S2,S3,S4,S5 -> S1,S3,S4,S5,S2".
 *     `proposed` is then empty, and code's order is searched without a tiebreak: neither order is taken as the
 *     Judge's;
 *   - when the text holds no run, all its tokens together are read as the order.
 * A Judge that is asked for the bare order ("S3,S1,S2,S5,S4") is always read as it meant.
 *
 * The proposal is accepted only when it names every story once and satisfies rules 1–4: its opener is one rule 1
 * allows, its closer is one rule 2 allows after that opener, no pair to keep apart is adjacent, and no adjacent pair
 * is at a penalty of 3 or more. Its middle may be any arrangement. Otherwise code proposes the order, with the
 * Judge's as the tiebreak (`search` then says how code searched for it).
 */
export function validateOrderProposal(proposal: string, stories: readonly OrderStory[], format: ChannelFormat, opts: Omit<RunningOrderOptions, 'preference'> = {}): OrderProposalResult {
  const prepared = prepare(stories, format);
  const parsed = parseProposal(proposal, prepared);
  const problems = [...parsed.problems];
  if (!problems.length) {
    const sequence = parsed.keys.map((k) => prepared.find((p) => p.s.candidateKey === k)!);
    const ctx = searchContext(prepared, opts);
    const { openers } = openersOf(prepared);
    const opener = sequence[0]!;
    const closer = sequence.at(-1)!;
    if (!openers.includes(opener)) problems.push(`${label(prepared, opener)} cannot open: ${openerRule(prepared, openers)}`);
    const closers = closersOf(prepared.filter((p) => p !== opener));
    if (!closers.includes(closer)) problems.push(`${label(prepared, closer)} cannot close: the closer has the highest commission score of the stories after the opener (${closers.map((c) => label(prepared, c)).join(' or ')})`);
    for (let i = 1; i < sequence.length; i++) {
      const [a, b] = [sequence[i - 1]!, sequence[i]!];
      const cost = ctx.costs[a.index]![b.index]!;
      if (cost.forbidden) problems.push(`${label(prepared, a)} and ${label(prepared, b)} must not be adjacent`);
      if (cost.penalty >= ORDER_PROBLEM_AT) problems.push(`${label(prepared, a)} and ${label(prepared, b)} are two similar stories side by side (+${cost.penalty}: ${cost.reasons.join(', ')})`);
    }
    if (!problems.length) {
      const penalty = sequence.slice(1).reduce((n, b, i) => n + ctx.costs[sequence[i]!.index]![b.index]!.penalty, 0);
      return { outcome: 'ACCEPTED', order: buildOrder(sequence, format, opts.orderVersion ?? 1, penalty, []), search: null, proposed: parsed.keys, problems: [] };
    }
  }
  return { outcome: 'FALLBACK', ...proposeRunningOrder(stories, format, { ...opts, preference: parsed.keys }), proposed: parsed.keys, problems: problems.map(cap) };
}

// ── Internals ────────────────────────────────────────────────────────────────

interface Prepared {
  s: OrderStory;
  index: number;
  subject: string;
  era: string | null;
  region: string | null;
  tone: string;
}

interface PairCost extends PairPenalty {
  forbidden: boolean;
}

interface SearchContext {
  costs: PairCost[][];
  /** What one pair not kept apart weighs in the bounded search: more than the penalties of a whole order. */
  forbiddenWeight: number;
  /** The Judge's rank of each story by index (unnamed: after every named one), or null without a preference. */
  rank: number[] | null;
}

interface Scored {
  sequence: Prepared[];
  forbidden: number;
  penalty: number;
}

const ORDINAL_SUFFIXES = ['th', 'st', 'nd', 'rd'];
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (ORDINAL_SUFFIXES[n % 10] ?? 'th')}`;

const PRESENT = /\b(?:present(?:[\s-]day)?|today|nowadays|contemporary)\b/g;
const DESIGNATOR = /\b(?:(b\.?\s?c\.?(?:\s?e\.?)?)|(a\.?\s?d\.?|c\.?\s?e\.?))(?![a-z])/g;
/**
 * A number and its suffix (an ordinal's, a decade's). Written with thousands separators it is one number: "10,000",
 * "10.000", "10 000", and "1,000,000" with one separator throughout. The text is NFKD-normalised, so a no-break or
 * thin space is a space here.
 */
const NUMBER = /(\d{1,3}([,. ])\d{3}(?:\2\d{3})*|\d+)(st|nd|rd|th|'s|s)?\b/g;
/** A thousands separator: a comma, a dot or a space between a digit and a group of exactly three. */
const THOUSANDS = /(\d)[,. ](?=\d{3}(?!\d))/g;
/** The last century a year of six digits falls in: no ordinal names a later one. */
const MAX_CENTURY = 10_000;
/** What follows a number that counts years rather than naming one: "1,200 years ago", "300-year-old", "65 million years". */
const COUNT_AFTER = /^[\s-]*(?:hundred|thousand|million|billion|years?|yrs?|decades?|centur(?:y|ies)|millenni(?:um|a))\b/;

/** The years an era names, signed (BC negative), from its first to its last; null when it names none. */
function eraSpan(text: string, presentYear: number): [number, number] | null {
  const designators = [...text.matchAll(DESIGNATOR)].map((m) => ({ at: m.index, bc: m[1] !== undefined }));
  const centuryWord = /centur/.test(text);
  const spans: [number, number][] = [];
  const bcAt = (at: number) => (designators.find((d) => d.at > at) ?? designators.filter((d) => d.at < at).at(-1))?.bc ?? false;
  for (const m of text.matchAll(NUMBER)) {
    const digits = m[1]!.replace(/[,. ]/g, '');
    const n = Number(digits);
    const suffix = m[3];
    const bc = bcAt(m.index);
    if (suffix === 'st' || suffix === 'nd' || suffix === 'rd' || suffix === 'th') {
      if (!centuryWord || n < 1 || n > MAX_CENTURY) continue;
      spans.push(bc ? [-n * 100, -(n - 1) * 100 - 1] : [(n - 1) * 100, (n - 1) * 100 + 99]);
    } else if (suffix === 's' || suffix === "'s") {
      if (digits.length < 3 || n % 10 !== 0) continue;
      const width = n % 100 === 0 ? 99 : 9;
      spans.push(bc ? [-(n + width), -n] : [n, n + width]);
    } else {
      if (digits.length > 6 || ((digits.length < 3 || digits.length > 4) && !designators.length)) continue;
      if (COUNT_AFTER.test(text.slice(m.index + m[0].length))) continue;
      spans.push(bc ? [-n, -n] : [n, n]);
    }
  }
  for (const _ of text.matchAll(PRESENT)) spans.push([presentYear, presentYear]);
  if (!spans.length) return null;
  return [Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1]))];
}

function prepareOne(s: OrderStory, index = 0): Prepared {
  return { s, index, subject: s.subject.trim().toLowerCase(), era: eraCentury(s.era), region: regionBucket(s.region), tone: s.tone.trim().toUpperCase() };
}

function penaltyOf(a: Prepared, b: Prepared): PairPenalty {
  const reasons: string[] = [];
  let penalty = 0;
  if (a.subject && a.subject === b.subject) {
    penalty += ADJACENCY_PENALTY.subject;
    reasons.push(`same subject (${a.subject})`);
  }
  if (a.era !== null && a.era === b.era) {
    penalty += ADJACENCY_PENALTY.era;
    reasons.push(`same era (${a.era})`);
  }
  if (a.region !== null && a.region === b.region) {
    penalty += ADJACENCY_PENALTY.region;
    reasons.push(`same region (${a.region})`);
  }
  if (a.tone && a.tone === b.tone) {
    penalty += ADJACENCY_PENALTY.tone;
    reasons.push(`same tone (${a.tone})`);
  }
  if (a.tone === TRAGEDY && b.tone === TRAGEDY) {
    penalty += ADJACENCY_PENALTY.tragedies;
    reasons.push('two tragedies');
  }
  return { penalty, reasons };
}

function prepare(stories: readonly OrderStory[], format: ChannelFormat): Prepared[] {
  if (!format.stories) throw new Error(`The ${format.key} format tells one story: only an anthology has a running order`);
  if (stories.length < PILOT_MIN_STORIES) throw new RangeError(`A running order needs at least ${PILOT_MIN_STORIES} stories, not ${stories.length}`);
  if (stories.length > MAX_ORDER_STORIES) throw new RangeError(`A running order tells at most ${MAX_ORDER_STORIES} stories, not ${stories.length}`);
  const keys = new Set<string>();
  for (const s of stories) {
    if (keys.has(s.candidateKey)) throw new Error(`Candidate ${s.candidateKey} is given twice`);
    keys.add(s.candidateKey);
    for (const [field, value] of [['curiosity', s.curiosity], ['preferredHits', s.preferredHits], ['commissionScore', s.commissionScore], ['estimatedSec', s.estimatedSec]] as const) {
      if (!Number.isFinite(value) || (field === 'estimatedSec' && value < 0)) throw new RangeError(`Candidate ${s.candidateKey}: ${field} is ${value}`);
    }
  }
  return stories.map(prepareOne).map((p, index) => ({ ...p, index }));
}

function searchContext(prepared: readonly Prepared[], opts: Pick<RunningOrderOptions, 'forbiddenPairs' | 'preference'>): SearchContext {
  const byKey = new Map(prepared.map((p) => [p.s.candidateKey, p]));
  const forbidden = new Set<string>();
  for (const [a, b] of opts.forbiddenPairs ?? []) {
    const pa = byKey.get(a);
    const pb = byKey.get(b);
    // A pair naming a story the order does not tell (dropped or replaced since) has nothing to keep apart.
    if (!pa || !pb || pa === pb) continue;
    forbidden.add(`${pa.index}:${pb.index}`).add(`${pb.index}:${pa.index}`);
  }
  const costs = prepared.map((a) => prepared.map((b) => ({ ...penaltyOf(a, b), forbidden: forbidden.has(`${a.index}:${b.index}`) })));
  const forbiddenWeight = 1 + (prepared.length - 1) * Math.max(...costs.flat().map((c) => c.penalty));
  let rank: number[] | null = null;
  if (opts.preference?.length) {
    const named = [...new Set(opts.preference.filter((k) => byKey.has(k)))];
    rank = prepared.map((p) => {
      const at = named.indexOf(p.s.candidateKey);
      return at < 0 ? named.length : at;
    });
  }
  return { costs, forbiddenWeight, rank };
}

/** Rule 1: the stories tied for the highest curiosity, then preferredHits, among those that are not tragedies (all of them, when every one is). */
function openersOf(prepared: readonly Prepared[]): { openers: Prepared[]; allTragedies: boolean } {
  const eligible = prepared.filter((p) => p.tone !== TRAGEDY);
  const pool = eligible.length ? eligible : [...prepared];
  const top = pool.reduce((best, p) => (p.s.curiosity > best.s.curiosity || (p.s.curiosity === best.s.curiosity && p.s.preferredHits > best.s.preferredHits) ? p : best));
  return { openers: pool.filter((p) => p.s.curiosity === top.s.curiosity && p.s.preferredHits === top.s.preferredHits), allTragedies: !eligible.length };
}

/** Rule 2: the stories tied for the highest commission score among the rest. */
function closersOf(rest: readonly Prepared[]): Prepared[] {
  const top = Math.max(...rest.map((p) => p.s.commissionScore));
  return rest.filter((p) => p.s.commissionScore === top);
}

/** The best arrangement of `middle` between `opener` and `closer`, or `best` when none beats it. */
function bestMiddle(ctx: SearchContext, opener: Prepared, closer: Prepared, middle: readonly Prepared[], best: Scored | null): Scored | null {
  const sequence: Prepared[] = [opener];
  const used = middle.map(() => false);
  const visit = (forbidden: number, penalty: number) => {
    if (best && (forbidden > best.forbidden || (forbidden === best.forbidden && penalty > best.penalty))) return;
    const last = sequence.at(-1)!;
    if (sequence.length === middle.length + 1) {
      const end = ctx.costs[last.index]![closer.index]!;
      const scored = { sequence: [...sequence, closer], forbidden: forbidden + (end.forbidden ? 1 : 0), penalty: penalty + end.penalty };
      if (!best || compareScored(ctx, scored, best) < 0) best = scored;
      return;
    }
    middle.forEach((next, i) => {
      if (used[i]) return;
      const cost = ctx.costs[last.index]![next.index]!;
      used[i] = true;
      sequence.push(next);
      visit(forbidden + (cost.forbidden ? 1 : 0), penalty + cost.penalty);
      sequence.pop();
      used[i] = false;
    });
  };
  visit(0, 0);
  return best;
}

/**
 * The best arrangement of `middle` between `opener` and `closer` by the bounded method, for more than
 * EXACT_SEARCH_MAX_STORIES stories (so `middle` holds seven to ten): a dynamic programme over the sets of middle
 * stories told so far and the last of them finds the fewest pairs not kept apart, then the lowest penalty; the order
 * is then read off first to last, each position taking the first story, in the order of byPreference, from which
 * that lowest can still be reached.
 */
function boundedMiddle(ctx: SearchContext, opener: Prepared, closer: Prepared, middle: readonly Prepared[]): Scored {
  const stories = byPreference(ctx, middle);
  const m = stories.length;
  const weight = (a: Prepared, b: Prepared) => {
    const cost = ctx.costs[a.index]![b.index]!;
    return (cost.forbidden ? ctx.forbiddenWeight : 0) + cost.penalty;
  };
  const step = stories.map((a) => stories.map((b) => weight(a, b)));
  const first = stories.map((s) => weight(opener, s));
  const full = (1 << m) - 1;
  // after[told * m + last]: the least weight of what follows `last` once the stories in the set `told` are told: the
  // stories not in it, in their best arrangement, then the closer.
  const after = new Int32Array((full + 1) * m);
  for (let told = full; told > 0; told--) {
    for (let last = 0; last < m; last++) {
      if (!(told & (1 << last))) continue;
      let least = told === full ? weight(stories[last]!, closer) : Number.MAX_SAFE_INTEGER;
      for (let next = 0; next < m; next++) {
        if (told & (1 << next)) continue;
        const w = step[last]![next]! + after[(told | (1 << next)) * m + next]!;
        if (w < least) least = w;
      }
      after[told * m + last] = least;
    }
  }
  const total = Math.min(...stories.map((_, i) => first[i]! + after[(1 << i) * m + i]!));
  const sequence: Prepared[] = [opener];
  let told = 0;
  let last = -1;
  let left = total;
  for (let position = 0; position < m; position++) {
    for (let next = 0; next < m; next++) {
      if (told & (1 << next)) continue;
      const w = last < 0 ? first[next]! : step[last]![next]!;
      if (w + after[(told | (1 << next)) * m + next]! !== left) continue;
      sequence.push(stories[next]!);
      told |= 1 << next;
      last = next;
      left -= w;
      break;
    }
  }
  sequence.push(closer);
  return { sequence, forbidden: Math.floor(total / ctx.forbiddenWeight), penalty: total % ctx.forbiddenWeight };
}

/** Stories in the order the bounded search prefers them at a position: the Judge's earlier, the larger commission_score, the lower key. */
function byPreference(ctx: SearchContext, stories: readonly Prepared[]): Prepared[] {
  const rank = ctx.rank;
  return [...stories].sort((a, b) => (rank ? rank[a.index]! - rank[b.index]! : 0) || b.s.commissionScore - a.s.commissionScore || compareCandidateKeys(a.s.candidateKey, b.s.candidateKey));
}

/** The comparison of two whole orders: kept apart, penalty, the Judge's order, the larger commission_score earlier, the keys. */
function compareScored(ctx: SearchContext, a: Scored, b: Scored): number {
  if (a.forbidden !== b.forbidden) return a.forbidden - b.forbidden;
  if (a.penalty !== b.penalty) return a.penalty - b.penalty;
  const rank = ctx.rank;
  if (rank) {
    for (let i = 0; i < a.sequence.length; i++) {
      const d = rank[a.sequence[i]!.index]! - rank[b.sequence[i]!.index]!;
      if (d) return d;
    }
  }
  for (let i = 0; i < a.sequence.length; i++) {
    const d = b.sequence[i]!.s.commissionScore - a.sequence[i]!.s.commissionScore;
    if (d) return d;
  }
  for (let i = 0; i < a.sequence.length; i++) {
    const d = compareCandidateKeys(a.sequence[i]!.s.candidateKey, b.sequence[i]!.s.candidateKey);
    if (d) return d;
  }
  return 0;
}

/** Candidate keys in their natural order: K2 before K10. */
export function compareCandidateKeys(a: string, b: string): number {
  const pa = a.match(/\d+|\D+/g) ?? [];
  const pb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const [x, y] = [pa[i]!, pb[i]!];
    if (x === y) continue;
    if (/^\d/.test(x) && /^\d/.test(y)) return Number(x) - Number(y) || x.length - y.length;
    return x < y ? -1 : 1;
  }
  return pa.length - pb.length;
}

const cap = (s: string) => (s.length > 300 ? `${s.slice(0, 299)}…` : s);

function orderProblems(ctx: SearchContext, sequence: readonly Prepared[]): string[] {
  const problems: string[] = [];
  for (let i = 1; i < sequence.length; i++) {
    const [a, b] = [sequence[i - 1]!, sequence[i]!];
    const cost = ctx.costs[a.index]![b.index]!;
    const pair = `S${i} (${a.s.candidateKey}) and S${i + 1} (${b.s.candidateKey})`;
    const apart = 'no order the opener and closer rules allow keeps them apart';
    if (cost.penalty >= ORDER_PROBLEM_AT) problems.push(cap(`${pair} are two similar stories side by side (+${cost.penalty}: ${cost.reasons.join(', ')})${cost.forbidden ? `; ${apart}` : ''}`));
    else if (cost.forbidden) problems.push(cap(`${pair} were to be kept apart, but ${apart}`));
  }
  return problems;
}

function buildOrder(sequence: readonly Prepared[], format: ChannelFormat, orderVersion: number, penalty: number, problems: string[]): RunningOrder {
  const part = (role: Exclude<EpisodeSegmentRole, 'STORY'>): PlannedSec | null => {
    const seconds = format.parts.find((p) => p.part === role)?.seconds;
    return seconds ? { min: seconds.min, max: seconds.max } : null;
  };
  const each = format.stories!.minutesEach;
  const story: PlannedSec = { min: each.min * 60, max: each.max * 60 };
  const segments: RunningOrderSegment[] = [];
  const add = (role: EpisodeSegmentRole, segmentKey: string, candidateKey: string | null, plannedSec: PlannedSec | null) => {
    if (plannedSec) segments.push({ position: segments.length, role, segmentKey, candidateKey, plannedSec });
  };
  add('COLD_OPEN', 'COLD_OPEN', null, part('COLD_OPEN'));
  add('INTRO', 'INTRO', null, part('INTRO'));
  sequence.forEach((p, i) => {
    if (i > 0) add('TRANSITION', `T${i}`, null, part('TRANSITION'));
    add('STORY', `S${i + 1}`, p.s.candidateKey, story);
  });
  add('CONCLUSION', 'CONCLUSION', null, part('CONCLUSION'));
  const ms = sequence.reduce((n, p) => n + Math.round(p.s.estimatedSec * 1000), 0) + Math.round(connectiveMidpointsSec(format, sequence.length) * 1000);
  return RunningOrder.parse({ orderVersion, segments, estimateSec: ms / 1000, penalty, orderProblems: problems.slice(0, 20) });
}

/** "S2 (K4)": a story by its position in the current order (the proposal's terms) and its key. */
function label(prepared: readonly Prepared[], p: Prepared): string {
  return `S${prepared.indexOf(p) + 1} (${p.s.candidateKey})`;
}

function openerRule(prepared: readonly Prepared[], openers: readonly Prepared[]): string {
  return `the opener has the highest curiosity score (the probe's preferred hits breaking a tie) and is not a tragedy when another story can open (${openers.map((o) => label(prepared, o)).join(' or ')})`;
}

/** The problem of a proposal whose runs give different orders. */
const MORE_THAN_ONE_ORDER = 'the proposal holds more than one order';

/**
 * The stories a proposal names, in its order, and what is wrong with it as a whole order. A run is as many tokens as
 * there are stories, one after the other with only punctuation and spaces between them, that names every story once.
 * The order is the one every run of the text gives; two runs that differ are a problem, and no order is read;
 * without a run, the order is every token of the text, in the order it first names each story.
 */
function parseProposal(proposal: string, prepared: readonly Prepared[]): { keys: string[]; problems: string[] } {
  const text = proposal.toUpperCase();
  const lists: { token: string; story: Prepared | undefined }[][] = [];
  let end = -1;
  for (const m of text.matchAll(/\b([SK])([1-9]\d?)\b/g)) {
    const token = `${m[1]}${m[2]}`;
    const story = m[1] === 'S' ? prepared[Number(m[2]) - 1] : prepared.find((p) => p.s.candidateKey.toUpperCase() === token);
    if (end < 0 || /[\p{L}\p{N}]/u.test(text.slice(end, m.index))) lists.push([]);
    lists.at(-1)!.push({ token, story });
    end = m.index + m[0].length;
  }
  const runs: string[][] = [];
  for (const list of lists) {
    for (let from = 0; from + prepared.length <= list.length; from++) {
      const run = list.slice(from, from + prepared.length);
      if (run.every((t) => t.story) && new Set(run.map((t) => t.story)).size === prepared.length) runs.push(run.map((t) => t.story!.s.candidateKey));
    }
  }
  const first = runs[0];
  if (first) return runs.every((run) => run.every((key, i) => key === first[i])) ? { keys: first, problems: [] } : { keys: [], problems: [MORE_THAN_ONE_ORDER] };
  const keys: string[] = [];
  const problems: string[] = [];
  for (const { token, story } of lists.flat()) {
    if (!story) problems.push(`the proposal names ${token}, which is not a story of this order`);
    else if (keys.includes(story.s.candidateKey)) problems.push(`the proposal names ${label(prepared, story)} twice`);
    else keys.push(story.s.candidateKey);
  }
  if (!keys.length && !problems.length) problems.push(`the proposal names no story (it should read like "S3,S1,S2,…"): "${proposal.slice(0, 120)}"`);
  const missing = prepared.filter((p) => !keys.includes(p.s.candidateKey));
  if (keys.length && missing.length) problems.push(`the proposal leaves out ${missing.map((p) => label(prepared, p)).join(', ')}`);
  return { keys, problems };
}
