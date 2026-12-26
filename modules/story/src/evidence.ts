import {
  REVIEWER_SAYS,
  REVIEW_LEFT_OPEN,
  ResearchDossierContent,
  type CitationStance,
  type ClaimImportance,
  type ClaimType,
  type ClaimVerdict,
  type ConfidenceLevel,
  type SourceType,
  type StoryEvidenceClaim,
} from '@docengine/core';
import type { Database } from '@docengine/database';
import {
  WordIndex,
  extractFigures,
  figureEvidence,
  figureSupport,
  fullYearRanges,
  mergedEvidence,
  normalize,
  openShortForms,
  type FigureEvidence,
  type StatedFigure,
} from './text.ts';

export interface EvidenceCitation {
  sourceId: string;
  stance: CitationStance;
  quote: string | null;
  quoteVerified: boolean;
}

export interface EvidenceClaim {
  id: string;
  key: string;
  statement: string;
  claimType: ClaimType;
  importance: ClaimImportance;
  verdict: ClaimVerdict;
  confidence: ConfidenceLevel;
  popularVersion: string | null;
  notes: string | null;
  citations: EvidenceCitation[];
}

export interface EvidenceSource {
  id: string;
  title: string;
  sourceType: SourceType;
  author: string | null;
  publishedDate: string | null;
  domain: string | null;
  retrieved: boolean;
  duplicateOfId: string | null;
}

export interface EvidenceInput {
  dossierId: string;
  dossierVersion: number;
  summary: string | null;
  content: ResearchDossierContent;
  claims: EvidenceClaim[];
  sources: EvidenceSource[];
}

/**
 * A claim's verified quotes in the order a prompt shows them, for it shows only the first few (KI-971): one that
 * supports the claim, one that contradicts it, then the rest as stored. The stored order has every contradicting quote
 * first, so a claim with two of them was shown without what it rests on. A myth is the other way round: the claim is
 * the popular tale, its "support" only repeats the tale, and the evidence is what contradicts it.
 */
export function quotesInOrder(claim: Pick<EvidenceClaim, 'verdict' | 'citations'>): EvidenceCitation[] {
  const quotes = claim.citations.filter((x) => x.quoteVerified && x.quote);
  const order: CitationStance[] = claim.verdict === 'MYTH' ? ['CONTRADICTS', 'SUPPORTS'] : ['SUPPORTS', 'CONTRADICTS'];
  const first = order.flatMap((stance) => quotes.find((x) => x.stance === stance) ?? []);
  return [...first, ...quotes.filter((x) => !first.includes(x))];
}

// ── What a dossier says of itself, which proves nothing (KI-995) ─────────────
// A remark on a wrong figure names it: "one page wrongly gives £21,000" stood in the claim's notes, was read as what
// the claim says, and the £21,000 passed every check of the plan, the script and the presenter. So a reviewer's words,
// open questions and what is said not to be known are no evidence. The prompts still show all of them to the writers.

const anyOf = (phrases: readonly string[]) => new RegExp(`(?<!\\p{L})(?:${phrases.join('|')})(?!\\p{L})`, 'iu');
const RECORD =
  'sources?|records?|evidence|proof|documents?|quot(?:es?|ations?)|pages?|accounts?|articles?|reports?';
/** Words about the record itself: that it does not say a thing, or has it wrong. */
const NOT_SAID = anyOf([
  `(?:no|not one|none of the)(?: [\\p{L}'’-]+){0,3}? (?:${RECORD})`,
  'nothing (?:else )?(?:in the \\p{L}+ )?(?:confirms|proves|shows|says|supports)',
  "(?:do|does)(?: not|n['’]t) (?:say|mention|give|support|confirm|name|state|record|show|prove)",
  'not (?:recorded|documented|supported|confirmed|verified|established|mentioned|stated|proven)',
  `not in (?:the|any)(?: \\p{L}+)? (?:${RECORD}|dossier)`,
  'unsupported|unsourced|unconfirmed|unverified|undocumented|unproven|unrecorded',
  "(?:cannot|can(?: not|['’]t)|could not|couldn['’]t) be (?:confirmed|verified|checked|traced|established)",
  'without (?:an? |any )?(?:sources?|evidence|citation|proof|support)',
  "evidence(?: [\\p{L}\\p{N}'’,.-]+){0,8} (?:is|are) (?:missing|lacking)",
  '(?:wrongly|mistakenly|incorrectly|erroneously|falsely) (?:gives?|says?|states?|dates?|puts?|names?|calls?|has|' +
    'have|lists?|repeats?|spells?|writes?)',
  '(?:is|are) (?:wrong|false|not true|an? (?:error|mistake|misprint))',
]);
/** What a claim's note says of the claim, and a summary of the story itself ("the man on the motorbike is unknown"). */
const NOT_KNOWN = anyOf([
  '(?:nobody|no one)(?: really)? (?:knows|can (?:say|confirm|prove|check))',
  'not (?:known|certain|clear)',
  '(?:is|are|was|were|remains?)(?: still)? (?:unknown|unclear|uncertain)',
]);
/** It speaks of the part before it ("No source says so.", "That is wrong."), not "it is not recorded who left". */
const OF_THE_LAST = new RegExp(
  '^(?:this|that|it|these|those)\\b(?!.*\\b(?:who|whether|how|why|what|where|when|that|if)\\b)|' +
    '\\b(?:says?|gives?|states?|supports?|confirms?|mentions?|shows?|proves?|for|of) ' +
    '(?:so|this|that|it|them|these|those)\\W*$',
  'iu',
);

/** A text without each part that says what is not in the record; a part ends at a full stop or a semicolon. */
function withoutDenied(text: string | null | undefined, denies: (part: string) => boolean): string {
  const parts = openShortForms(text ?? '').split(/(?<=[.!?…;])\s+|\n+/);
  const denied = parts.map(denies);
  return parts.filter((_, i) => !denied[i] && !(denied[i + 1] && OF_THE_LAST.test(parts[i + 1]!))).join(' ');
}

/** What the summary or an answer says of the facts. */
const saidOfTheFacts = (text: string | null | undefined) => withoutDenied(text, (part) => NOT_SAID.test(part));

/** What a claim's note says of the facts: without the reviewer's reason, which stands after the researcher's words. */
function notedOfTheFacts(notes: string | null): string {
  const own = (notes ?? '').split(new RegExp(`(?:^|\\s)${REVIEWER_SAYS}`))[0]!;
  return withoutDenied(own, (part) => NOT_SAID.test(part) || NOT_KNOWN.test(part));
}

/** The words of a text that may be a fact: its figures and what has a capital, each as it is compared. */
const FACT_WORDS = /(?<![\p{L}\p{N}])[\p{Lu}\p{N}][\p{L}\p{N}]*(?:[.,-][\p{L}\p{N}]+)*/gu;

/**
 * A summary or a section without the figures and names that the fact review doubted and nobody settled: "the summary
 * says he sold them in Geneva for 3 million; no source says so" leaves the summary as wrong as it was. What a claim or
 * its quotations say themselves is not read through this, so a right name in the same remark loses nothing, and the
 * people the research lists stay known.
 */
function withoutDoubted(c: ResearchDossierContent): (text: string) => string {
  const plain = (w: string) => normalize(w).replace(/,/g, '');
  const factWords = (texts: string[]) => texts.flatMap((t) => t.match(FACT_WORDS) ?? []).map(plain);
  const people = new Set(factWords(c.keyFigures.map((f) => f.name)));
  const open = c.openQuestions.filter((q) => q.whyUnresolved === REVIEW_LEFT_OPEN).map((q) => q.question);
  const doubted = new Set(factWords(open).filter((w) => !people.has(w)));
  return (text) => (doubted.size ? text.replace(FACT_WORDS, (w) => (doubted.has(plain(w)) ? ' ' : w)) : text);
}

/** The sections of a dossier that say what was found; what was asked, is open or is missing is not among them. */
const foundIn = (c: ResearchDossierContent) => [
  c.questions.map((q) => saidOfTheFacts(q.answerSummary)),
  [c.timeline, c.keyFigures, c.priceEvidence, c.myths, c.interpretations, c.bubbleAssessment, c.narrativeHistory],
];

/** The figures of a piece of evidence; a range of years gives both in full, and as it was written (KI-996). */
const evidenceFigures = (text: string): string[] => [...extractFigures(text), ...extractFigures(fullYearRanges(text))];

/**
 * An approved research dossier as the story stage uses it: the only material
 * stories may be built from. Answers "what does the evidence behind these
 * claims say?" for the grounding rules, and renders the dossier for prompts.
 */
export class EvidenceBase {
  readonly dossierId: string;
  readonly dossierVersion: number;
  readonly summary: string | null;
  readonly content: ResearchDossierContent;
  /** By claim key, in dossier order. */
  readonly claims: ReadonlyMap<string, EvidenceClaim>;
  readonly sources: ReadonlyMap<string, EvidenceSource>;
  /** Short source keys for prompts (S1, S2, …), by source id. */
  readonly sourceKeys: ReadonlyMap<string, string>;
  /** What the dossier says about each claim (statement, verified quotes, sections citing it), remarks left out. */
  private readonly texts = new Map<string, string>();
  private readonly figures = new Map<string, Set<string>>();
  private readonly allFigures = new Set<string>();
  /** KI-925: each claim's figures as narration says them (in words too, each with its scale word), for a script's. */
  private readonly stated = new Map<string, FigureEvidence>();
  /** The summary and the sections as one text, for the words and figures the dossier knows. */
  private readonly background: string;

  constructor(input: EvidenceInput) {
    this.dossierId = input.dossierId;
    this.dossierVersion = input.dossierVersion;
    this.summary = input.summary;
    this.content = input.content;
    this.claims = new Map(input.claims.map((c) => [c.key, c]));
    this.sources = new Map(input.sources.map((s) => [s.id, s]));
    const cited = new Set(input.claims.flatMap((c) => c.citations.map((x) => x.sourceId)));
    this.sourceKeys = new Map(input.sources.filter((s) => cited.has(s.id)).map((s, i) => [s.id, `S${i + 1}`]));

    const sectionText = new Map<string, string[]>();
    const add = (keys: readonly string[], ...parts: (string | null | undefined)[]) => {
      for (const k of keys) sectionText.set(k, [...(sectionText.get(k) ?? []), ...parts.filter((p): p is string => !!p)]);
    };
    const c = input.content;
    const settled = withoutDoubted(c);
    for (const t of c.timeline) add(t.claimKeys, t.date, t.event);
    for (const f of c.keyFigures) add(f.claimKeys, f.name, f.role, f.description);
    for (const p of c.priceEvidence) add(p.claimKeys, p.item, p.price, p.currency, p.date, p.context);
    for (const m of c.myths) add(m.claimKeys, m.popularVersion, m.whatTheEvidenceShows, m.origin);
    for (const i of c.interpretations) add(i.claimKeys, i.position, i.proponents.join(', '), i.summary);
    add(c.narrativeHistory.claimKeys, c.narrativeHistory.summary, ...c.narrativeHistory.milestones.map((m) => `${m.date} ${m.work}: ${m.contribution}`));

    for (const claim of input.claims) {
      const quotes = claim.citations.filter((x) => x.quoteVerified && x.quote).map((x) => x.quote!);
      const sections = (sectionText.get(claim.key) ?? []).map(settled);
      const text = [claim.statement, claim.popularVersion, notedOfTheFacts(claim.notes), ...quotes, ...sections]
        .filter(Boolean)
        .join('\n');
      this.texts.set(claim.key, text);
      const figs = new Set(evidenceFigures(text));
      this.figures.set(claim.key, figs);
      for (const f of figs) this.allFigures.add(f);
      this.stated.set(claim.key, figureEvidence(text));
    }
    this.background = settled([saidOfTheFacts(input.summary), JSON.stringify(foundIn(c))].join('\n'));
    for (const f of evidenceFigures(this.background)) this.allFigures.add(f);
  }

  static async load(db: Database, dossierId: string): Promise<EvidenceBase> {
    const dossier = await db.researchDossier.findUniqueOrThrow({
      where: { id: dossierId },
      include: { claims: { orderBy: { sortOrder: 'asc' }, include: { citations: true } } },
    });
    const sources = await db.source.findMany({ where: { projectId: dossier.projectId }, orderBy: { createdAt: 'asc' } });
    return new EvidenceBase({
      dossierId: dossier.id,
      dossierVersion: dossier.version,
      summary: dossier.summary,
      content: ResearchDossierContent.parse(dossier.content),
      claims: dossier.claims.map((c) => ({
        id: c.id,
        key: c.claimKey,
        statement: c.statement,
        claimType: c.claimType,
        importance: c.importance,
        verdict: c.verdict,
        confidence: c.confidence,
        popularVersion: c.popularVersion,
        notes: c.notes,
        citations: c.citations.map((x) => ({ sourceId: x.sourceId, stance: x.stance, quote: x.quote, quoteVerified: x.quoteVerified })),
      })),
      sources: sources.map((s) => ({
        id: s.id,
        title: s.title,
        sourceType: s.sourceType,
        author: s.author,
        publishedDate: s.publishedDate,
        domain: s.domain,
        retrieved: s.retrievalStatus === 'RETRIEVED',
        duplicateOfId: s.duplicateOfId,
      })),
    });
  }

  /**
   * Several dossiers as one evidence base: an anthology episode's frame script cites the claims of every story it
   * bridges. Each claim key is prefixed with its part's prefix and a colon ("S2" + "C014" → "S2:C014"); each claim keeps
   * the text and figures its own dossier gives it, and the figures and words of every dossier are merged. Sources keep
   * their ids (rows of their own projects). A union has no single dossier: its id is its parts' ids joined by "+", its
   * version 0, its summary null and its content empty (each dossier's sections stay on its own base).
   */
  static union(parts: readonly { prefix: string; base: EvidenceBase }[]): EvidenceBase {
    const prefixes = parts.map((p) => p.prefix);
    const bad = prefixes.filter((p) => !/^[A-Za-z0-9_-]+$/.test(p));
    if (bad.length) throw new Error(`Evidence union: prefixes are letters, digits, "_" or "-" (got ${bad.map((p) => JSON.stringify(p)).join(', ')})`);
    if (new Set(prefixes).size !== prefixes.length) throw new Error(`Evidence union: prefixes repeat (${prefixes.join(', ')})`);
    const key = (prefix: string, k: string) => `${prefix}:${k}`;
    const sources = new Map<string, EvidenceSource>();
    for (const { base } of parts) for (const s of base.sources.values()) if (!sources.has(s.id)) sources.set(s.id, s);
    const union = new EvidenceBase({
      dossierId: parts.map((p) => p.base.dossierId).join('+'),
      dossierVersion: 0,
      summary: null,
      content: EMPTY_DOSSIER_CONTENT,
      claims: parts.flatMap(({ prefix, base }) => [...base.claims.values()].map((c) => ({ ...c, key: key(prefix, c.key) }))),
      sources: [...sources.values()],
    });
    for (const { prefix, base } of parts) {
      for (const [k, text] of base.texts) union.texts.set(key(prefix, k), text);
      for (const [k, figures] of base.figures) union.figures.set(key(prefix, k), new Set(figures));
      for (const [k, stated] of base.stated) union.stated.set(key(prefix, k), stated);
      for (const f of base.allFigures) union.allFigures.add(f);
    }
    union.whole = [...parts.map(({ base }) => base.background), ...union.texts.values()].join('\n');
    return union;
  }

  has(key: string): boolean {
    return this.claims.has(key);
  }

  claim(key: string): EvidenceClaim | undefined {
    return this.claims.get(key);
  }

  /** Retrieved sources citing the claim with a verified quote (a mirror counts as its original). */
  traceableSources(key: string): string[] {
    const claim = this.claims.get(key);
    if (!claim) return [];
    const ids = new Set<string>();
    for (const x of claim.citations) {
      const s = this.sources.get(x.sourceId);
      if (!x.quoteVerified || !s?.retrieved) continue;
      ids.add(s.duplicateOfId ?? s.id);
    }
    return [...ids];
  }

  /** Distinct traceable sources behind a set of claims. */
  sourcesFor(keys: readonly string[]): string[] {
    return [...new Set(keys.flatMap((k) => this.traceableSources(k)))];
  }

  storyClaims(keys: readonly string[]): StoryEvidenceClaim[] {
    return keys.flatMap((k) => {
      const c = this.claims.get(k);
      return c ? [{ key: k, verdict: c.verdict, confidence: c.confidence, sourceIds: this.traceableSources(k) }] : [];
    });
  }

  /** What the evidence behind these claims says, as one text. */
  textFor(keys: readonly string[]): string {
    return keys.map((k) => this.texts.get(k) ?? '').join('\n');
  }

  private whole: string | null = null;
  private dossierIndex: WordIndex | null = null;

  /** Everything the dossier says of the facts (claims, quotes, sections, summary), as one text. */
  dossierText(): string {
    this.whole ??= [this.background, ...this.texts.values()].join('\n');
    return this.whole;
  }

  /** Every word the dossier uses: names and places it knows. */
  dossierWords(): WordIndex {
    this.dossierIndex ??= new WordIndex(this.dossierText());
    return this.dossierIndex;
  }

  /**
   * Verified quotations behind a claim (quotes checked word for word against retrieved text by the research engine), in
   * the order a prompt shows them: an episode's own script is shown the first two (KI-971).
   */
  verifiedQuotes(key: string): string[] {
    const claim = this.claims.get(key);
    return claim ? quotesInOrder(claim).map((x) => x.quote!) : [];
  }

  figuresFor(keys: readonly string[]): Set<string> {
    return new Set(keys.flatMap((k) => [...(this.figures.get(k) ?? [])]));
  }

  /** KI-925: what the evidence of these claims states, as one, read the way narration says figures. */
  statedFor(keys: readonly string[]): FigureEvidence {
    return mergedEvidence(keys.flatMap((k) => this.stated.get(k) ?? []));
  }

  /**
   * KI-925: the claims (of `among`, when given) whose evidence states the figure most closely: its value, else the
   * value it rounds. A number with no scale word that can be read counts only for a figure in digits, as it always did
   * ("39 million" for a claim's "39 Mio."): for one in words it would be any "5" for "five hundred".
   */
  claimsStating(figure: StatedFigure, among?: ReadonlySet<string> | null): string[] {
    const support = [...this.stated].filter(([key]) => !among || among.has(key)).map(([key, e]) => ({ key, level: figureSupport(figure, e) }));
    const best = Math.max(0, ...support.map((s) => s.level));
    if (best === 0 || (best === 1 && !/^\d/.test(figure.said ?? ''))) return [];
    return support.filter((s) => s.level === best).map((s) => s.key);
  }

  /** Does the figure appear anywhere in the dossier? */
  inDossier(figure: string): boolean {
    return this.allFigures.has(figure);
  }

  /** Claims whose evidence contains the figure. */
  claimsWithFigure(figure: string): string[] {
    return [...this.figures].filter(([, figs]) => figs.has(figure)).map(([k]) => k);
  }

  /** Claims whose evidence mentions every one of these (normalized) words. */
  claimsMentioning(words: readonly string[]): string[] {
    if (words.length === 0) return [];
    return [...this.texts]
      .filter(([, text]) => {
        const t = ` ${normalize(text).replace(/[^a-z0-9]+/g, ' ')} `;
        return words.every((w) => t.includes(` ${w} `));
      })
      .map(([k]) => k);
  }

  // ── Prompt rendering ──────────────────────────────────────────────────────

  sourceLabel(id: string): string {
    const s = this.sources.get(id);
    return `${this.sourceKeys.get(id) ?? '?'} (${s?.sourceType ?? '?'})`;
  }

  /** Claims with verdicts and a few verified quotes, one block per claim. */
  renderClaims(keys: readonly string[] = [...this.claims.keys()], opts: { quotes?: number; quoteChars?: number } = {}): string {
    const maxQuotes = opts.quotes ?? 2;
    const maxChars = opts.quoteChars ?? 280;
    return keys
      .flatMap((k) => {
        const c = this.claims.get(k);
        if (!c) return [];
        const lines = [`${c.key} [${c.importance} · ${c.verdict} · ${c.confidence} · ${c.claimType}] ${c.statement}`];
        if (c.popularVersion) lines.push(`   popular version: ${c.popularVersion}`);
        if (c.notes) lines.push(`   notes: ${c.notes}`);
        const quotes = quotesInOrder(c)
          .slice(0, maxQuotes)
          .map((x) => `${this.sourceLabel(x.sourceId)}${x.stance === 'SUPPORTS' ? '' : `, ${x.stance.toLowerCase()}`}: "${clip(x.quote!, maxChars)}"`);
        if (quotes.length) lines.push(`   evidence: ${quotes.join(' | ')}`);
        return [lines.join('\n')];
      })
      .join('\n');
  }

  /**
   * One line per claim (key, verdict, statement): for claims offered as background only. An interpretation is marked:
   * it is what somebody concluded, not what happened (KI-996).
   */
  renderClaimList(keys: readonly string[]): string {
    return keys
      .flatMap((k) => {
        const c = this.claims.get(k);
        const type = c?.claimType === 'INTERPRETATION' ? ` · ${c.claimType}` : '';
        return c ? [`${c.key} [${c.verdict}${type}] ${c.statement}`] : [];
      })
      .join('\n');
  }

  /** The dossier's narrative sections (timeline, people, prices, myths, interpretations, the later legend). */
  renderSections(): string {
    const c = this.content;
    const keys = (ks: readonly string[]) => (ks.length ? ` [${ks.join(', ')}]` : '');
    const parts: string[] = [];
    if (this.summary) parts.push(`## Summary\n${this.summary}`);
    if (c.timeline.length) parts.push(`## Timeline\n${c.timeline.map((t) => `- ${t.date}${t.approximate ? ' (approx.)' : ''}: ${t.event}${keys(t.claimKeys)}`).join('\n')}`);
    if (c.keyFigures.length) parts.push(`## Key figures\n${c.keyFigures.map((f) => `- ${f.name} — ${f.role}: ${f.description}${keys(f.claimKeys)}`).join('\n')}`);
    if (c.priceEvidence.length) {
      parts.push(`## Price evidence\n${c.priceEvidence.map((p) => `- ${p.item}: ${p.price} ${p.currency} (${p.date}) — ${p.context}; reliability: ${p.reliability}${keys(p.claimKeys)}`).join('\n')}`);
    }
    if (c.myths.length) parts.push(`## Myths\n${c.myths.map((m) => `- Popular: ${m.popularVersion} | Evidence: ${m.whatTheEvidenceShows} | Origin: ${m.origin}${keys(m.claimKeys)}`).join('\n')}`);
    if (c.interpretations.length) parts.push(`## Interpretations\n${c.interpretations.map((i) => `- ${i.position} (${i.proponents.join(', ')}): ${i.summary}${keys(i.claimKeys)}`).join('\n')}`);
    const nh = c.narrativeHistory;
    if (nh.summary || nh.milestones.length) {
      parts.push(`## How the story was told later${keys(nh.claimKeys)}\n${nh.summary}\n${nh.milestones.map((m) => `- ${m.date} ${m.work}: ${m.contribution}`).join('\n')}`);
    }
    if (c.openQuestions.length) parts.push(`## Open questions\n${c.openQuestions.map((q) => `- ${q.question} — ${q.whyUnresolved}${keys(q.claimKeys)}`).join('\n')}`);
    return parts.join('\n\n');
  }

  renderSources(): string {
    return [...this.sourceKeys]
      .map(([id, key]) => {
        const s = this.sources.get(id)!;
        return `${key} | ${s.sourceType} | ${s.author ?? '—'} | ${s.publishedDate ?? '—'} | ${s.title}${s.domain ? ` | ${s.domain}` : ''}`;
      })
      .join('\n');
  }
}

/** The content of a union (no single dossier): every section empty. */
const EMPTY_DOSSIER_CONTENT: ResearchDossierContent = {
  questions: [],
  timeline: [],
  keyFigures: [],
  priceEvidence: [],
  myths: [],
  interpretations: [],
  bubbleAssessment: { summary: '', argumentsFor: [], argumentsAgainst: [], claimKeys: [] },
  narrativeHistory: { summary: '', milestones: [], claimKeys: [] },
  openQuestions: [],
  missingEvidence: [],
};

function clip(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1)}…`;
}
