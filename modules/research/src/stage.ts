import { setTimeout as wait } from 'node:timers/promises';
import { resolveChannelConfig, sizingMinutes } from '@docengine/channel';
import {
  CLAIM_VERDICTS,
  QualityReport,
  SOURCE_TIER,
  ResearchDossierContent,
  cutText,
  type ChannelProfile,
  type CoherenceIssue,
  type MinuteRange,
  type SourceType,
} from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { askInBatch, NonRetryableError, writeAgain, type StageContext, type StageHandler } from '@docengine/pipeline';
import { CostCeilingError, RESEARCH_FAILURE_MESSAGES, ResearchInsufficientError, accountRefusal, providerFailure } from './failure.ts';
import { ProviderError, outOfCredit, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo } from '@docengine/providers';
import { DEFAULT_RESEARCH_CONFIG, RESEARCH_REFERENCE_MINUTES, scaleResearchConfig, type ResearchConfig } from './config.ts';
import { EXCLUDED_DOMAINS, isExcludedDomain, preferredDomains, sourceTypeHint } from './domains.ts';
import { buildDraft, normalizeDraft, type DossierDraft, type DraftSource, type EvidenceRecord } from './draft.ts';
import {
  PROMPT_VERSION,
  eraKeyOf,
  isDefaultFraming,
  openCopyNote,
  planSystemPrompt,
  planUserPrompt,
  quoted,
  readSystemPrompt,
  candidateLine,
  readUserPrompt,
  researchFramingOf,
  reviewSystemPrompt,
  reviewerNotes,
  sourceRow,
  synthesisSystemPrompt,
  synthesisUserPrompt,
  triageSystemPrompt,
  triageUserPrompt,
  type ResearchFraming,
} from './prompts.ts';
import { emptyCheckpoint, readCheckpoint, type PlanQuestion, type ResearchCheckpoint, type SavedCandidate, type SavedRetrieved } from './checkpoint.ts';
import { computeQualityReport } from './quality.ts';
import { GeneralSynthesisOutput, NO_ECONOMICS, PlanOutput, ReadOutput, ReviewOutput, SynthesisOutput, TriageOutput } from './schemas.ts';
import { SAME_WORK_THRESHOLD, openAccessLookup, sameWorkScore, titleTokens, type OpenAccessLookup } from './open-access.ts';
import { cleanJson, cleanText, normalizeForMatch, relevantExcerpt, sha256, textSimilarity, topicKeywords, unfenced, verifyQuote } from './text.ts';
import { domainOf, normalizeUrl } from './urls.ts';
import { countBy, errorMessage, mapLimit } from './util.ts';

/**
 * RESEARCH stage. Tavily (or any ResearchProvider) discovers and retrieves
 * sources; Claude (or any AIProvider) plans, triages, reads and synthesises.
 * Nothing here names a vendor.
 *
 *   plan → discover → triage → retrieve → read (verified quotes) → synthesise
 *        → normalise → coherence review → quality gate → persist dossier vN
 *
 * Retrieved documents and their per-source analyses are stored, so a retry
 * or a later version re-reads only what is new.
 *
 * The project's channel profile shapes it (resolveChannelConfig): its focus
 * areas, the kind of film the prompts name, its research lens, and the
 * configuration, scaled to the production's minutes (a short story reads
 * fewer sources than a film; sizingMinutes: its format's, or the project's
 * own longer target) and recorded in the dossier's stats. The default
 * profile, and a production of 15 minutes or more, change nothing.
 *
 * `waits`: before asking again within a run (ASK_AGAIN_MS; tests pass none).
 */
export function createResearchStage(overrides: Partial<ResearchConfig> = {}, waits: AskAgainWaits = ASK_AGAIN_MS): StageHandler {
  const cfg: ResearchConfig = { ...DEFAULT_RESEARCH_CONFIG, ...overrides, gate: { ...DEFAULT_RESEARCH_CONFIG.gate, ...overrides.gate } };
  return {
    type: 'RESEARCH',
    mock: false,
    run: async (ctx) => {
      const channel = await resolveChannelConfig(ctx.db, ctx.project.id);
      const minutes = sizingMinutes(channel.minutes, ctx.project);
      return new ResearchRun(ctx, scaleResearchConfig(cfg, minutes), channel.profile, minutes, waits).run();
    },
  };
}

/** The waits before what a provider's trouble left unanswered is asked again in the same run, once after each wait. */
export interface AskAgainWaits {
  searchMs: readonly number[];
  readMs: readonly number[];
}
/**
 * KI-971: a search takes a second and is asked again twice; a reading takes minutes, so it is asked again once (its
 * client asks again by itself where no answer had begun). Trouble that lasts longer is for the job's next try; after
 * its last one the run goes on with what it has.
 */
export const ASK_AGAIN_MS: AskAgainWaits = { searchMs: [5_000, 20_000], readMs: [20_000] };

/**
 * KI-971: a failure that may pass by itself (a rate limit, an outage, a lost connection): the same request may be
 * answered later. An answer that came and could not be used (it carries what it was billed) is none: asking again would
 * be paying again.
 */
export const mayPass = (err: unknown): err is ProviderError =>
  err instanceof ProviderError && err.retryable && !err.meta;

/** Something the run asked for (a search, a reading): the plan questions it was for, and why it was not answered. */
export interface Asked {
  questions: readonly string[];
  /** Undefined: it was answered. */
  error?: unknown;
}

/** KI-971: the questions nothing was answered for though a later try may bring an answer, each with that failure. */
export function leftOpen(asked: readonly Asked[]): Map<string, ProviderError> {
  const answered = new Set(asked.filter((a) => a.error === undefined).flatMap((a) => a.questions));
  const open = new Map<string, ProviderError>();
  for (const { questions, error } of asked) {
    if (!mayPass(error)) continue;
    for (const q of questions) if (!answered.has(q) && !open.has(q)) open.set(q, error);
  }
  return open;
}

interface Candidate {
  id: string; // C12
  url: string;
  normalizedUrl: string;
  domain: string;
  title: string;
  snippet: string;
  score: number;
  publishedDate: string | null;
  hint: SourceType;
  questionIds: Set<string>;
  queries: Set<string>;
}

interface Retrieved {
  sourceId: string;
  key: string; // S1, S2, … in this run
  url: string;
  domain: string;
  title: string;
  hint: SourceType;
  documentId: string;
  text: string;
  normalized: string;
  sha: string;
  duplicateOfId: string | null;
  sourceType: SourceType;
  /** Told to the reader, e.g. that this is an open-access copy of another source. */
  note: string | null;
  /** The plan questions it was found for (none for progress saved before they were kept). */
  questionIds?: string[];
}

function toSavedCandidate(c: Candidate): SavedCandidate {
  return { ...c, questionIds: [...c.questionIds], queries: [...c.queries] };
}

function fromSavedCandidate(c: SavedCandidate): Candidate {
  return { ...c, questionIds: new Set(c.questionIds), queries: new Set(c.queries) };
}

function toSavedRetrieved(r: Retrieved): SavedRetrieved {
  const { text: _text, normalized: _normalized, sha: _sha, ...rest } = r;
  return rest;
}

const errorOf = (r: { ok: true } | { ok: false; error: unknown }): unknown => (r.ok ? undefined : r.error);

/** The plan questions each source that is read was found for; a copy left unread counts for the source it repeats. */
function questionsBySource(retrieved: readonly Retrieved[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of retrieved) {
    const read = r.duplicateOfId ?? r.sourceId;
    out.set(read, [...new Set([...(out.get(read) ?? []), ...(r.questionIds ?? [])])]);
  }
  return out;
}

/** A selected source during retrieval. */
interface Row {
  sourceId: string;
  cand: Candidate;
  doc: { id: string; text: string; sha256: string } | null;
  error: string | null;
  note: string | null;
}

interface Stats {
  promptVersion: string;
  questions: number;
  searches: number;
  searchFailures: number;
  candidates: number;
  excludedResults: number;
  selected: number;
  retrievedNew: number;
  retrievedFromCache: number;
  retrievalFailed: number;
  openAccessLookups: number;
  openAccessRecovered: number;
  duplicates: number;
  read: number;
  readFromCache: number;
  readFailed: number;
  truncatedDocuments: number;
  evidenceVerified: number;
  evidenceRejected: number;
  models: string[];
  /** Steps reused from an earlier attempt's saved progress (no new provider calls). */
  resumedSteps: string[];
  /** The configuration the run used: scaled for a production of these minutes (scale 1: in full), and its framing. */
  config: ResearchConfig & { minutes: MinuteRange; scale: number; framing: ResearchFraming };
  durationMs?: number;
}

/** Saved steps, in order. A step is only reused if every step before it was reused too. */
const STEPS = ['plan', 'candidates', 'selection', 'retrieved', 'synthesis', 'review'] as const;
type Step = (typeof STEPS)[number];
/** Steps whose run statistics are saved with them (later steps recount; reading comes from cache). */
const STATS_STEPS: readonly Step[] = ['plan', 'candidates', 'selection', 'retrieved'];

class ResearchRun {
  private readonly stats: Stats = {
    promptVersion: PROMPT_VERSION,
    questions: 0,
    searches: 0,
    searchFailures: 0,
    candidates: 0,
    excludedResults: 0,
    selected: 0,
    retrievedNew: 0,
    retrievedFromCache: 0,
    retrievalFailed: 0,
    openAccessLookups: 0,
    openAccessRecovered: 0,
    duplicates: 0,
    read: 0,
    readFromCache: 0,
    readFailed: 0,
    truncatedDocuments: 0,
    evidenceVerified: 0,
    evidenceRejected: 0,
    models: [],
    resumedSteps: [],
    config: undefined as unknown as Stats['config'], // set in the constructor
  };
  private cp: ResearchCheckpoint = emptyCheckpoint();
  /** True while saved steps are being replayed; the first step that runs afresh ends it. */
  private resuming = true;
  private readonly focusAreas: { id: string; text: string }[];
  private readonly brief: string[];
  /** Topic words used to pick the relevant passages of very long documents. */
  private readonly keywords: string[];
  /** The kind of film and the research lens, from the channel's profile. */
  private readonly framing: ResearchFraming;
  /** What people wrote when they decided on earlier research of this project, newest first (KI-971). */
  private requests: string[] = [];
  /** A key of a framing other than the default's, kept on the checkpoint (none for the default's: its checkpoints stay as they were). */
  private readonly framingKey: string | undefined;

  constructor(
    private readonly ctx: StageContext,
    private readonly cfg: ResearchConfig,
    profile: ChannelProfile,
    minutes: MinuteRange,
    private readonly waits: AskAgainWaits,
  ) {
    const meta = (ctx.project.metadata ?? {}) as { researchBrief?: unknown; editorialBrief?: unknown };
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    this.brief = [...list(meta.researchBrief), ...list(meta.editorialBrief)];
    this.focusAreas = [...profile.editorial.researchFocusAreas, ...list(meta.researchBrief)].map((text, i) => ({ id: `F${i + 1}`, text }));
    this.keywords = topicKeywords(ctx.project.title, ctx.project.topic);
    this.framing = researchFramingOf(profile);
    this.framingKey = isDefaultFraming(this.framing) ? undefined : sha256(`${this.framing.framing}\n${this.framing.lens}${eraKeyOf(this.framing)}`).slice(0, 16);
    this.stats.config = { ...structuredClone(cfg), minutes: { ...minutes }, scale: Math.round(Math.min(1, minutes.max / RESEARCH_REFERENCE_MINUTES) * 1000) / 1000, framing: this.framing };
  }

  async run(): Promise<Record<string, unknown>> {
    const started = Date.now();
    await this.loadCheckpoint();
    this.requests = await this.loadReviewerNotes();
    const plan = (await this.restorePlan()) ?? (await this.plan());
    await this.checkpoint();
    const candidates = (await this.restoreCandidates()) ?? (await this.discover(plan));
    await this.checkpoint();
    const selected = (await this.restoreSelection(candidates)) ?? (await this.triage(plan, candidates));
    await this.checkpoint();
    const retrieved = (await this.restoreRetrieval()) ?? (await this.retrieve(selected));
    await this.checkpoint();
    const evidence = await this.read(retrieved);
    await this.checkpoint();
    const synthesis = (await this.restoreSynthesis()) ?? (await this.synthesize(plan, retrieved, evidence));
    await this.checkpoint();

    const sources = new Map<string, DraftSource>(
      retrieved.map((r) => [r.sourceId, { id: r.sourceId, key: r.key, url: r.url, domain: r.domain, sourceType: r.sourceType, retrieved: true, duplicateOfId: r.duplicateOfId }]),
    );
    const { draft, notes } = buildDraft(synthesis, evidence, plan);
    notes.push(...normalizeDraft(draft, sources));
    const issues = this.applyReview(draft, (await this.restoreReview()) ?? (await this.requestReview(draft, sources, evidence)));
    notes.push(...normalizeDraft(draft, sources)); // re-apply the rules after automatic review fixes

    const report = computeQualityReport({
      draft,
      sources,
      thresholds: this.cfg.gate,
      normalizations: notes,
      coherenceIssues: issues,
      duplicatesDetected: this.stats.duplicates,
    });
    this.stats.durationMs = Date.now() - started;
    const dossier = await this.persist(draft, report);
    if (report.passed) await this.clearCheckpoint(); // a failed gate keeps it: a retry re-evaluates without paying again

    const verdicts = Object.fromEntries(CLAIM_VERDICTS.map((v) => [v, draft.claims.filter((c) => c.verdict === v).length]));
    const citedIds = new Set(draft.claims.flatMap((c) => c.citations.map((x) => x.sourceId)));
    const cited = retrieved.filter((r) => citedIds.has(r.sourceId));
    await this.ctx.progress(
      `Research dossier v${dossier.version} saved: ${draft.claims.length} claims, ${cited.length} cited sources — quality gate ${report.passed ? 'PASSED' : 'FAILED'}`,
      { dossierId: dossier.id, verdicts },
    );
    if (!report.passed) {
      const failed = report.checks.filter((c) => c.status === 'FAIL').map((c) => `${c.label} (${c.detail})`);
      throw new ResearchInsufficientError('QUALITY_GATE', RESEARCH_FAILURE_MESSAGES.QUALITY_GATE(failed, dossier.version));
    }
    return {
      dossierId: dossier.id,
      version: dossier.version,
      qualityPassed: report.passed,
      claims: draft.claims.length,
      verdicts,
      citedSources: cited.length,
      sourcesByType: countBy(cited, (r) => r.sourceType),
      stats: this.stats,
    };
  }

  // ── Saved progress (jobs.checkpoint) ───────────────────────────────────────
  private async loadCheckpoint() {
    const row = await this.ctx.db.job.findUnique({ where: { id: this.ctx.job.id }, select: { checkpoint: true } });
    // A checkpoint saved under another framing (one saved before research read the channel's: planned as History & Economics) starts over.
    const { checkpoint, ignored } = readCheckpoint(row?.checkpoint, this.framingKey);
    this.cp = checkpoint;
    if (ignored) this.ctx.logger.warn({ jobId: this.ctx.job.id }, 'saved research progress is from another version or framing; starting over');
  }

  /**
   * KI-971: the notes on this project's research, for the prompts. Without them a rejected dossier was researched again
   * from the very same brief: the reviewer's words were stored with the decision and read by nothing. The notes of
   * every decision count: Approve, Reject and Flag share one box, so what is missing may have been sent with any.
   */
  private async loadReviewerNotes(): Promise<string[]> {
    const decisions = await this.ctx.db.approval.findMany({
      where: { projectId: this.ctx.project.id, gate: 'RESEARCH', notes: { not: null } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { notes: true, decidedBy: true },
    });
    return reviewerNotes(decisions);
  }

  /** Save a completed step. Later steps are dropped: they were derived from the previous value. */
  private async save<K extends Step>(step: K, value: NonNullable<ResearchCheckpoint[K]>) {
    const next: ResearchCheckpoint = { version: this.cp.version, promptVersion: this.cp.promptVersion, ...(this.cp.framing ? { framing: this.cp.framing } : {}) };
    const index = STEPS.indexOf(step);
    for (const earlier of STEPS.slice(0, index)) if (this.cp[earlier] !== undefined) (next as unknown as Record<string, unknown>)[earlier] = this.cp[earlier];
    next[step] = value;
    const statsAfter = { ...this.cp.stats };
    for (const later of STEPS.slice(index)) delete statsAfter[later];
    if (STATS_STEPS.includes(step)) statsAfter[step] = { ...this.stats };
    next.stats = statsAfter;
    this.cp = next;
    this.resuming = false;
    const { db, job, signal } = this.ctx;
    // What was paid for: a database that is away for a moment is waited for (KI-970).
    const data = { checkpoint: next as unknown as Prisma.InputJsonValue };
    await writeAgain(() => db.job.update({ where: { id: job.id }, data }), { signal });
  }

  private async clearCheckpoint() {
    await this.ctx.db.$executeRaw`UPDATE jobs SET checkpoint = NULL WHERE id = ${this.ctx.job.id}::uuid`;
  }

  /** A saved step, if every earlier step was reused; null ends the replay (this and later steps run afresh). */
  private peek<K extends Step>(step: K): NonNullable<ResearchCheckpoint[K]> | null {
    const value = this.cp[step];
    if (!this.resuming || value === undefined || value === null) return this.stopResuming();
    return value as NonNullable<ResearchCheckpoint[K]>;
  }

  private stopResuming(): null {
    this.resuming = false;
    return null;
  }

  /** Mark a validated saved step as reused, restoring the statistics saved with it. */
  private accept(step: Step) {
    const saved = this.cp.stats?.[step];
    if (saved) Object.assign(this.stats, saved, { promptVersion: PROMPT_VERSION, resumedSteps: this.stats.resumedSteps, config: this.stats.config });
    this.stats.resumedSteps.push(step);
  }

  private async restorePlan(): Promise<PlanQuestion[] | null> {
    const plan = this.peek('plan');
    if (!plan) return null;
    this.accept('plan');
    await this.ctx.progress(`Research plan: ${plan.length} questions (reused from an earlier attempt; no new model call)`);
    return plan;
  }

  private async restoreCandidates(): Promise<Candidate[] | null> {
    const saved = this.peek('candidates');
    if (!saved) return null;
    this.accept('candidates');
    await this.ctx.progress(`Discovery: ${saved.length} candidate sources (reused from an earlier attempt; no new searches)`);
    return saved.map(fromSavedCandidate);
  }

  private async restoreSelection(candidates: Candidate[]): Promise<Candidate[] | null> {
    const saved = this.peek('selection');
    if (!saved) return null;
    const byId = new Map(candidates.map((c) => [c.id, c]));
    if (saved.some((x) => !byId.has(x.id))) return this.stopResuming();
    this.accept('selection');
    const chosen = saved.map((x) => Object.assign(byId.get(x.id)!, { hint: x.hint }));
    await this.ctx.progress(`Triage: ${chosen.length} sources selected (reused from an earlier attempt; no new model call)`);
    return chosen;
  }

  private async restoreRetrieval(): Promise<Retrieved[] | null> {
    const saved = this.peek('retrieved');
    if (!saved) return null;
    const docs = await this.ctx.db.sourceDocument.findMany({ where: { id: { in: saved.map((r) => r.documentId) } }, select: { id: true, text: true, sha256: true } });
    const byId = new Map(docs.map((d) => [d.id, d]));
    // A stored document disappeared: retrieve again (documents that still exist are reused there).
    if (saved.some((r) => !byId.has(r.documentId))) return this.stopResuming();
    this.accept('retrieved');
    const retrieved = saved.map((r) => {
      const d = byId.get(r.documentId)!;
      return { ...r, text: d.text, normalized: normalizeForMatch(d.text), sha: d.sha256 };
    });
    await this.ctx.progress(`Retrieval: ${retrieved.filter((r) => !r.duplicateOfId).length} unique documents (reused from an earlier attempt; nothing fetched)`);
    return retrieved;
  }

  private async restoreSynthesis(): Promise<SynthesisOutput | null> {
    const parsed = SynthesisOutput.safeParse(this.peek('synthesis'));
    if (!parsed.success) return this.stopResuming();
    this.accept('synthesis');
    await this.ctx.progress(`Synthesis: ${parsed.data.claims.length} claims (reused from an earlier attempt; no new model call)`);
    return parsed.data;
  }

  private async restoreReview(): Promise<ReviewOutput | null> {
    const parsed = ReviewOutput.safeParse(this.peek('review'));
    if (!parsed.success) return this.stopResuming();
    this.accept('review');
    return parsed.data;
  }

  // ── 1. Plan ────────────────────────────────────────────────────────────────
  private async plan(): Promise<PlanQuestion[]> {
    const { ai } = this.ctx.providers;
    const p = this.ctx.project;
    const r = await this.ctx.callProvider(
      'ai',
      'generateObject',
      () =>
        ai.generateObject({
          task: 'research.plan',
          schema: PlanOutput,
          schemaName: 'ResearchPlan',
          system: planSystemPrompt(this.framing, this.cfg.maxQueriesPerQuestion),
          messages: [{ role: 'user', content: planUserPrompt({ title: p.title, topic: p.topic, description: p.description, brief: this.brief, focusAreas: this.focusAreas.map((f) => f.text), maxQuestions: this.cfg.maxQuestions, asked: this.requests }) }],
          effort: this.cfg.effort.plan,
          maxTokens: 16_000,
          signal: this.ctx.signal,
        }),
      {
        request: {
          task: 'research.plan',
          focusAreas: this.focusAreas.length,
          ...(this.requests.length ? { reviewerNotes: this.requests.length } : {}),
        },
        summarize: (x) => ({ questions: x.object.questions.length }),
      },
    );
    this.noteModel(r.meta.model);

    const questions = cleanJson(r.object).questions
      .slice(0, this.cfg.maxQuestions)
      .map((q, i) => ({
        id: `Q${i + 1}`,
        category: q.category.trim() || 'general',
        question: q.question.trim(),
        rationale: q.rationale.trim(),
        queries: [...new Set(q.queries.map((s) => s.trim()).filter(Boolean))].slice(0, this.cfg.maxQueriesPerQuestion),
      }))
      .filter((q) => q.question && q.queries.length > 0);
    if (questions.length < 3) throw new ResearchInsufficientError('THIN_PLAN', RESEARCH_FAILURE_MESSAGES.THIN_PLAN(questions.length));
    this.stats.questions = questions.length;
    await this.save('plan', questions);
    const notes = this.requests.length;
    const heard = notes ? `, with what the reviewer asked for (${notes} ${notes === 1 ? 'note' : 'notes'})` : '';
    await this.ctx.progress(`Research plan: ${questions.length} questions, ${questions.reduce((n, q) => n + q.queries.length, 0)} search queries${heard}`, {
      questions: questions.map((q) => `${q.id} ${q.question}`),
    });
    return questions;
  }

  // ── Asking again (KI-971) ──────────────────────────────────────────────────
  /** No try of the job comes after this one: what is still missing then is done without, or the job ends. */
  private get lastTry(): boolean {
    return this.ctx.job.attempts >= this.ctx.job.maxAttempts;
  }

  /**
   * Asks for every item, and again, after each wait, for those a passing failure (mayPass) left unanswered. Results
   * keep the items' order; what stays unanswered keeps its last error. `stop` sees the errors after every pass and
   * throws the one that ends the run at once (nothing is waited for then).
   */
  private async askAll<T, R>(
    items: readonly T[],
    o: {
      what: string;
      limit: number;
      waitsMs: readonly number[];
      ask: (item: T) => Promise<R>;
      stop: (errors: readonly unknown[]) => void;
    },
  ) {
    const results = await mapLimit(items, o.limit, o.ask, this.ctx.signal);
    const errors = () => results.flatMap((r) => (r.ok ? [] : [r.error]));
    o.stop(errors());
    for (const waitMs of o.waitsMs) {
      const again = results.flatMap((r, i) => (!r.ok && mayPass(r.error) ? [i] : []));
      if (again.length === 0) break;
      const seconds = Math.round(waitMs / 1000);
      await this.ctx.progress(
        `${again.length} of ${items.length} ${o.what} did not get through; asking again in ${seconds} s`,
        { err: errorMessage(errors().find(mayPass)) },
      );
      await wait(waitMs, undefined, { signal: this.ctx.signal });
      const next = await mapLimit(again.map((i) => items[i]!), o.limit, o.ask, this.ctx.signal);
      next.forEach((r, n) => {
        results[again[n]!] = r;
      });
      o.stop(errors());
    }
    return results;
  }

  // ── 2. Discover ────────────────────────────────────────────────────────────
  private async discover(plan: PlanQuestion[]): Promise<Candidate[]> {
    const { research } = this.ctx.providers;
    const tasks = plan.flatMap((q) => q.queries.map((query) => ({ q, query })));
    const results = await this.askAll(tasks, {
      what: 'searches',
      limit: this.cfg.searchConcurrency,
      waitsMs: this.waits.searchMs,
      ask: ({ q, query }) =>
        this.ctx.callProvider(
          'research',
          'search',
          () => research.search({ query, maxResults: this.cfg.resultsPerQuery, depth: 'advanced', preferDomains: [...preferredDomains(this.framing.lens, this.framing.era)], excludeDomains: [...EXCLUDED_DOMAINS] }),
          { request: { query, questionId: q.id }, summarize: (r) => ({ results: r.results.length }) },
        ),
      // KI-924: a search refused for the account (a key not taken, a used-up plan) is the provider's failure even when
      // earlier searches got through. Going on would research the story from the part of the searches that ran: the
      // candidates are not saved, so the retry searches in full.
      stop: (errors) => {
        const account = errors.find((e): e is ProviderError => e instanceof ProviderError && accountRefusal(e));
        if (account) throw providerFailure(account);
      },
    });

    const byUrl = new Map<string, Candidate>();
    results.forEach((res, i) => {
      const { q, query } = tasks[i]!;
      this.stats.searches++;
      if (!res.ok) {
        this.stats.searchFailures++;
        this.ctx.logger.warn({ query, err: errorMessage(res.error) }, 'search failed');
        return;
      }
      // KI-971: cleaned as they come: what is found is saved as the job's progress, a JSON column, and one title or
      // excerpt with half a character in it failed every try there, each after searching again.
      for (const hit of cleanJson(res.value.results)) {
        const normalizedUrl = normalizeUrl(hit.url);
        const domain = domainOf(hit.url);
        if (!normalizedUrl || !domain || isExcludedDomain(domain)) {
          this.stats.excludedResults++;
          continue;
        }
        const existing = byUrl.get(normalizedUrl);
        if (existing) {
          existing.questionIds.add(q.id);
          existing.queries.add(query);
          existing.score = Math.max(existing.score, hit.score ?? 0);
          if (hit.snippet.length > existing.snippet.length) existing.snippet = hit.snippet;
        } else {
          byUrl.set(normalizedUrl, {
            id: `C${byUrl.size + 1}`,
            url: hit.url,
            normalizedUrl,
            domain,
            title: hit.title,
            snippet: hit.snippet,
            score: hit.score ?? 0,
            publishedDate: hit.publishedDate ?? null,
            hint: sourceTypeHint(domain),
            questionIds: new Set([q.id]),
            queries: new Set([query]),
          });
        }
      }
    });

    const failures = results.flatMap((r) => (r.ok ? [] : [r.error as unknown]));
    if (failures.length === tasks.length) {
      const first = failures[0];
      // Every search failing usually means an outage or credential problem: surface the provider's error (it says whether a retry can help).
      throw first instanceof ProviderError ? providerFailure(first) : first instanceof Error ? first : new Error('All searches failed');
    }
    // KI-971: a question the outage left with no answered search would stay unresearched for good, since the candidates
    // are saved and every later try reuses them. So the provider's failure is thrown as it is and the job tries again.
    // On its last try the run goes on without such a question, or a search the provider can never answer would keep the
    // story from being researched at all; not without most of them, which is an outage and no dossier to pay for.
    const open = leftOpen(tasks.map(({ q }, i) => ({ questions: [q.id], error: errorOf(results[i]!) })));
    if (open.size > 0 && (!this.lastTry || open.size > plan.length / 2)) throw [...open.values()][0]!;
    const candidates = [...byUrl.values()];
    this.stats.candidates = candidates.length;
    await this.save('candidates', candidates.map(toSavedCandidate));
    await this.ctx.progress(
      `Discovery: ${this.stats.searches} searches (${this.stats.searchFailures} failed) → ${candidates.length} unique candidate sources`,
      { byTypeHint: countBy(candidates, (c) => c.hint), excludedResults: this.stats.excludedResults },
    );
    return candidates;
  }

  // ── 3. Triage ──────────────────────────────────────────────────────────────
  private async triage(plan: PlanQuestion[], candidates: Candidate[]): Promise<Candidate[]> {
    if (candidates.length === 0) throw new ResearchInsufficientError('NO_SOURCES', RESEARCH_FAILURE_MESSAGES.NO_SOURCES());
    // Keep the prompt bounded: strongest-first by coverage and score.
    const shortlist = [...candidates].sort((a, b) => b.questionIds.size - a.questionIds.size || b.score - a.score).slice(0, 220);
    const lines = shortlist.map((c) => candidateLine(c)).join('\n');
    const r = await this.ctx.callProvider(
      'ai',
      'generateObject',
      () =>
        this.ctx.providers.ai.generateObject({
          task: 'research.triage',
          schema: TriageOutput,
          schemaName: 'SourceTriage',
          system: triageSystemPrompt(this.framing),
          messages: [{ role: 'user', content: triageUserPrompt({ questions: plan, candidates: lines, maxSelect: this.cfg.maxSourcesToRetrieve, asked: this.requests }) }],
          effort: this.cfg.effort.triage,
          maxTokens: 16_000,
          signal: this.ctx.signal,
        }),
      { request: { task: 'research.triage', candidates: shortlist.length }, summarize: (x) => ({ selected: x.object.selected.length }) },
    );
    this.noteModel(r.meta.model);

    const byId = new Map(candidates.map((c) => [c.id, c]));
    const rank = { ESSENTIAL: 0, USEFUL: 1, BACKUP: 2 } as const;
    const picks = cleanJson(r.object).selected
      .filter((s) => byId.has(s.candidateId))
      .sort((a, b) => rank[a.priority] - rank[b.priority] || byId.get(b.candidateId)!.score - byId.get(a.candidateId)!.score);

    const chosen: Candidate[] = [];
    const perDomain = new Map<string, number>();
    const take = (c: Candidate, type?: SourceType) => {
      if (chosen.length >= this.cfg.maxSourcesToRetrieve || chosen.includes(c)) return;
      if ((perDomain.get(c.domain) ?? 0) >= this.cfg.maxPerDomain) return;
      if (type) c.hint = type;
      chosen.push(c);
      perDomain.set(c.domain, (perDomain.get(c.domain) ?? 0) + 1);
    };
    for (const p of picks) take(byId.get(p.candidateId)!, p.likelySourceType);
    // Coverage guardrail: every question gets at least two candidates when any exist.
    for (const q of plan) {
      const covered = chosen.filter((c) => c.questionIds.has(q.id)).length;
      if (covered >= 2) continue;
      const extra = candidates.filter((c) => c.questionIds.has(q.id) && !chosen.includes(c)).sort((a, b) => b.score - a.score);
      for (const c of extra.slice(0, 2 - covered)) take(c);
    }
    this.stats.selected = chosen.length;
    await this.save('selection', chosen.map((c) => ({ id: c.id, hint: c.hint })));
    await this.ctx.progress(`Triage: ${chosen.length} of ${candidates.length} candidates selected for full-text retrieval`, {
      byType: countBy(chosen, (c) => c.hint),
    });
    return chosen;
  }

  // ── 4. Retrieve ────────────────────────────────────────────────────────────
  private async retrieve(selected: Candidate[]): Promise<Retrieved[]> {
    const { db } = this.ctx;
    const rows = new Map<string, Row>();
    for (const cand of selected) {
      rows.set(cand.normalizedUrl, await this.upsertSource(cand, { questions: [...cand.questionIds], queries: [...cand.queries] }));
    }
    const toFetch = [...rows.values()].filter((r) => !r.doc);
    this.stats.retrievedFromCache = rows.size - toFetch.length;
    await this.fetchInto(toFetch);
    await this.openAccessFallback(rows);

    // Order: strongest type hint first, so the canonical copy of a duplicate is the better source.
    const ok = [...rows.values()].filter((r) => r.doc).sort((a, b) => SOURCE_TIER[a.cand.hint] - SOURCE_TIER[b.cand.hint] || b.cand.score - a.cand.score);
    const retrieved: Retrieved[] = ok.map((r, i) => ({
      sourceId: r.sourceId,
      key: `S${i + 1}`,
      url: r.cand.url,
      domain: r.cand.domain,
      title: r.cand.title,
      hint: r.cand.hint,
      documentId: r.doc!.id,
      text: r.doc!.text,
      normalized: normalizeForMatch(r.doc!.text),
      sha: r.doc!.sha256,
      duplicateOfId: null,
      sourceType: r.cand.hint,
      note: r.note,
      questionIds: [...r.cand.questionIds],
    }));

    // Duplicates: identical content, or near-identical text (mirrors, syndicated copies).
    for (let i = 0; i < retrieved.length; i++) {
      const a = retrieved[i]!;
      for (let j = 0; j < i; j++) {
        const b = retrieved[j]!;
        if (b.duplicateOfId) continue;
        if (a.sha === b.sha || textSimilarity(a.normalized, b.normalized) >= 0.85) {
          a.duplicateOfId = b.sourceId;
          this.stats.duplicates++;
          await db.source.update({ where: { id: a.sourceId }, data: { duplicateOfId: b.sourceId } });
          break;
        }
      }
    }

    const unique = retrieved.filter((r) => !r.duplicateOfId).length;
    await this.ctx.progress(
      `Retrieval: ${unique} unique documents (${this.stats.retrievedNew} fetched, ${this.stats.retrievedFromCache} cached, ${this.stats.retrievalFailed} failed, ${this.stats.duplicates} duplicates; ` +
        `open-access copies found for ${this.stats.openAccessRecovered} of ${this.stats.openAccessLookups} unretrievable scholarly works)`,
    );
    if (unique < 5) throw new ResearchInsufficientError('TOO_FEW_DOCUMENTS', RESEARCH_FAILURE_MESSAGES.TOO_FEW_DOCUMENTS(unique));
    await this.save('retrieved', retrieved.map(toSavedRetrieved));
    return retrieved;
  }

  /** Create or refresh the project's source row for a candidate; an already retrieved document is reused. */
  private async upsertSource(cand: Candidate, discovery: Record<string, unknown>): Promise<Row> {
    const { db, project } = this.ctx;
    const existing = await db.source.findUnique({
      where: { projectId_normalizedUrl: { projectId: project.id, normalizedUrl: cand.normalizedUrl } },
      include: { document: { select: { id: true, text: true, sha256: true } } },
    });
    const discovered = [
      ...(Array.isArray(existing?.discoveredBy) ? (existing.discoveredBy as unknown[]) : []),
      { jobId: this.ctx.job.id, ...discovery },
    ] as Prisma.InputJsonValue;
    const data = {
      searchSnippet: cutText(cleanText(cand.snippet), 2_000),
      searchScore: cand.score,
      discoveredBy: cleanJson(discovered),
    };
    const source = existing
      ? await db.source.update({ where: { id: existing.id }, data })
      : await db.source.create({
          data: {
            projectId: project.id,
            url: cand.url,
            normalizedUrl: cand.normalizedUrl,
            domain: cand.domain,
            title: cleanText(cand.title),
            sourceType: cand.hint,
            publishedDate: cand.publishedDate,
            citation: cleanText(`${cand.title}. ${cand.url}`),
            ...data,
          },
        });
    return { sourceId: source.id, cand, doc: existing?.document ?? null, error: null, note: null };
  }

  /** Fetch calls the research provider answered in this run. While there is none, a refusal may be the provider's own. */
  private fetchesAnswered = 0;

  /**
   * Retrieve full text for rows without a document, in provider-sized batches.
   *
   * KI-924: the provider failing a call as a whole is the provider's failure and fails the job as one (marking each
   * URL unretrievable instead ended as "too few documents", and the story was rejected for its evidence). But a
   * refusal that is not about the account (a 400 or 422) may be about one web address in the batch, and one bad
   * address never fails a story's research: the batch's URLs are asked for one by one and only those still refused
   * are unretrievable. It is the provider's failure where it refuses every one of several, or the only one asked
   * for before any call of the run was answered.
   */
  private async fetchInto(toFetch: Row[]) {
    const { research } = this.ctx.providers;
    for (let i = 0; i < toFetch.length; i += research.maxBatchSize) {
      this.ctx.signal.throwIfAborted();
      const batch = toFetch.slice(i, i + research.maxBatchSize);
      const refusal = await this.fetchBatch(batch);
      if (!refusal) continue;
      const refused: Array<{ row: Row; err: ProviderError }> = [];
      if (batch.length === 1) refused.push({ row: batch[0]!, err: refusal });
      else {
        this.ctx.logger.warn({ urls: batch.length, err: errorMessage(refusal) }, 'fetch refused for a batch: asking for its URLs one by one');
        for (const row of batch) {
          this.ctx.signal.throwIfAborted();
          const err = await this.fetchBatch([row]);
          if (err) refused.push({ row, err });
        }
      }
      if (refused.length === batch.length && (batch.length > 1 || this.fetchesAnswered === 0)) throw providerFailure(refusal);
      for (const { row, err } of refused) await this.markFailed(row, errorMessage(err));
    }
  }

  /**
   * One fetch call for these rows: their documents stored, the URLs the provider could not read marked unretrievable.
   * Returns the provider's refusal of the call as a whole where the request itself may be at fault (no row is touched);
   * a transient failure, or a refusal about the account, fails the job (KI-924).
   */
  private async fetchBatch(batch: Row[]): Promise<ProviderError | null> {
    const { research } = this.ctx.providers;
    let res;
    try {
      res = await this.ctx.callProvider('research', 'fetchDocuments', () => research.fetchDocuments(batch.map((b) => b.cand.url), { depth: 'advanced' }), {
        request: { urls: batch.map((b) => b.cand.url) },
        summarize: (r) => ({ documents: r.documents.length, failed: r.failed }),
      });
    } catch (err) {
      if (!(err instanceof ProviderError)) {
        for (const b of batch) await this.markFailed(b, errorMessage(err));
        return null;
      }
      if (err.retryable || accountRefusal(err)) throw providerFailure(err);
      return err;
    }
    this.fetchesAnswered++;
    const byUrl = new Map(batch.map((b) => [b.cand.url, b]));
    for (const d of res.documents) {
      const b = byUrl.get(d.url);
      if (!b) continue;
      const text = cleanText(d.text);
      if (text.trim().length < this.cfg.minDocumentChars) {
        await this.markFailed(b, `retrieved only ${text.trim().length} characters (paywall, stub or blocked page)`);
        continue;
      }
      const doc = await this.storeDocument(b.sourceId, d.contentType, text);
      if (!doc.ok) {
        await this.markFailed(b, `retrieved text could not be stored: ${doc.error}`);
        continue;
      }
      b.doc = doc.doc;
      this.stats.retrievedNew++;
    }
    for (const f of res.failed) {
      const b = byUrl.get(f.url);
      if (b && !b.doc) await this.markFailed(b, f.error);
    }
    return null;
  }

  /**
   * Scholarly publisher pages (JSTOR, journal sites) usually refuse automated
   * retrieval, which would leave the dossier leaning on popular retellings.
   * For each high-tier work that failed, search once for an open-access copy
   * (author manuscript, working paper, university repository) and accept the
   * first copy that is retrievable and whose title matches (open-access.ts).
   * The copy is a source in its own right: the reader is told what it stands
   * in for, and the original keeps its FAILED status with a pointer to it.
   */
  private async openAccessFallback(rows: Map<string, Row>) {
    const { db, project } = this.ctx;
    const { research } = this.ctx.providers;

    // One lookup per work: the same article is often selected under two URLs.
    const byWork = new Map<string, { lookup: OpenAccessLookup; originals: Row[] }>();
    for (const r of rows.values()) {
      if (r.doc || SOURCE_TIER[r.cand.hint] !== 1) continue;
      const lookup = openAccessLookup(r.cand.title);
      if (!lookup) continue;
      const key = titleTokens(lookup.main).join(' ');
      const work = byWork.get(key);
      if (work) work.originals.push(r);
      else byWork.set(key, { lookup, originals: [r] });
    }
    const works = [...byWork.values()].slice(0, this.cfg.maxOpenAccessLookups);
    if (works.length === 0) return;

    const searches = await mapLimit(
      works,
      this.cfg.searchConcurrency,
      (w) =>
        this.ctx.callProvider(
          'research',
          'search',
          () => research.search({ query: w.lookup.query, maxResults: 5, depth: 'basic', excludeDomains: [...new Set([...EXCLUDED_DOMAINS, ...w.originals.map((o) => o.cand.domain)])] }),
          { request: { query: w.lookup.query, openAccessFor: w.originals.map((o) => o.cand.url) }, summarize: (x) => ({ results: x.results.length }) },
        ),
      this.ctx.signal,
    );

    // Up to three title-matching copies per work, best match first.
    const options = works.map((w, i) => {
      const res = searches[i]!;
      this.stats.searches++;
      this.stats.openAccessLookups++;
      if (!res.ok) {
        // KI-924: a transient failure is the runner's to retry, a refusal about the account the provider's failure: neither is a missing copy.
        if (res.error instanceof ProviderError && (res.error.retryable || accountRefusal(res.error))) throw providerFailure(res.error);
        this.stats.searchFailures++;
        this.ctx.logger.warn({ query: w.lookup.query, err: errorMessage(res.error) }, 'open-access lookup failed');
        return [];
      }
      const originalDomains = new Set(w.originals.map((o) => o.cand.domain));
      return cleanJson(res.value.results) // as in discover (KI-971): the copy found is saved too
        .map((hit) => ({ hit, normalizedUrl: normalizeUrl(hit.url), domain: domainOf(hit.url), match: sameWorkScore(w.lookup, hit.title, hit.snippet) }))
        .filter((x): x is typeof x & { normalizedUrl: string; domain: string } =>
          Boolean(x.normalizedUrl && x.domain && !isExcludedDomain(x.domain) && !originalDomains.has(x.domain) && !rows.has(x.normalizedUrl) && x.match >= SAME_WORK_THRESHOLD),
        )
        .sort((a, b) => b.match - a.match || (b.hit.score ?? 0) - (a.hit.score ?? 0))
        .slice(0, 3);
    });

    // Copies retrieved in an earlier run are reused; otherwise every option is fetched and the best retrievable one wins.
    const known = await db.source.findMany({
      where: { projectId: project.id, normalizedUrl: { in: options.flat().map((o) => o.normalizedUrl) }, document: { isNot: null } },
      select: { normalizedUrl: true },
    });
    const knownUrls = new Set(known.map((k) => k.normalizedUrl));
    const toFetch = [...new Set(options.filter((opts) => !opts.some((o) => knownUrls.has(o.normalizedUrl))).flat().map((o) => o.hit.url))];
    const fetched = new Map<string, { contentType: string; text: string }>();
    for (let i = 0; i < toFetch.length; i += research.maxBatchSize) {
      this.ctx.signal.throwIfAborted();
      const urls = toFetch.slice(i, i + research.maxBatchSize);
      try {
        const res = await this.ctx.callProvider('research', 'fetchDocuments', () => research.fetchDocuments(urls, { depth: 'advanced' }), {
          request: { urls, purpose: 'open-access copies' },
          summarize: (r) => ({ documents: r.documents.length, failed: r.failed }),
        });
        for (const d of res.documents) {
          const text = cleanText(d.text);
          if (text.trim().length >= this.cfg.minDocumentChars) fetched.set(d.url, { contentType: d.contentType, text });
        }
      } catch (err) {
        if (err instanceof ProviderError && (err.retryable || accountRefusal(err))) throw providerFailure(err);
        this.ctx.logger.warn({ urls, err: errorMessage(err) }, 'retrieving open-access copies failed');
      }
    }

    for (const [i, w] of works.entries()) {
      const pick = options[i]!.find((o) => !rows.has(o.normalizedUrl) && (knownUrls.has(o.normalizedUrl) || fetched.has(o.hit.url)));
      if (!pick) continue;
      const first = w.originals[0]!;
      const cand: Candidate = {
        id: `${first.cand.id}-OA`,
        url: pick.hit.url,
        normalizedUrl: pick.normalizedUrl,
        domain: pick.domain,
        title: pick.hit.title,
        snippet: pick.hit.snippet,
        score: pick.hit.score ?? 0,
        publishedDate: pick.hit.publishedDate ?? null,
        hint: sourceTypeHint(pick.domain), // the reader decides the real type after reading
        questionIds: new Set(w.originals.flatMap((o) => [...o.cand.questionIds])),
        queries: new Set([w.lookup.query]),
      };
      const copy = await this.upsertSource(cand, {
        openAccessFor: w.originals.map((o) => o.sourceId),
        sameWorkScore: pick.match,
        questions: [...cand.questionIds],
        queries: [w.lookup.query],
      });
      if (copy.doc) {
        this.stats.retrievedFromCache++;
      } else {
        const d = fetched.get(pick.hit.url)!;
        const doc = await this.storeDocument(copy.sourceId, d.contentType, d.text);
        if (!doc.ok) {
          await this.markFailed(copy, `retrieved text could not be stored: ${doc.error}`);
          continue;
        }
        copy.doc = doc.doc;
        this.stats.retrievedNew++;
      }
      copy.note = openCopyNote(first.cand);
      rows.set(cand.normalizedUrl, copy);
      this.stats.openAccessRecovered++;
      for (const o of w.originals) {
        await db.source.update({
          where: { id: o.sourceId },
          data: { retrievalError: `${o.error ?? 'not retrieved'} — open-access copy retrieved instead: ${pick.hit.url}`.slice(0, 1_000) },
        });
      }
    }
  }

  /**
   * Store a retrieved document. One document the database refuses (an
   * encoding problem the cleaning missed, an oversized page) fails only that
   * source, not the whole run, whose earlier paid steps would otherwise be lost.
   */
  private async storeDocument(sourceId: string, contentFormat: string, text: string): Promise<{ ok: true; doc: { id: string; text: string; sha256: string } } | { ok: false; error: string }> {
    const { db } = this.ctx;
    try {
      const doc = await db.sourceDocument.create({
        data: { sourceId, provider: this.ctx.providers.research.info.name, contentFormat, text, chars: text.length, sha256: sha256(text) },
      });
      await db.source.update({ where: { id: sourceId }, data: { retrievalStatus: 'RETRIEVED', retrievalError: null, accessedAt: new Date() } });
      return { ok: true, doc: { id: doc.id, text: doc.text, sha256: doc.sha256 } };
    } catch (err) {
      this.ctx.logger.warn({ sourceId, err: errorMessage(err) }, 'could not store retrieved document');
      return { ok: false, error: errorMessage(err).split('\n').filter(Boolean).pop()?.slice(0, 300) ?? 'database error' };
    }
  }

  private async markFailed(row: Row, error: string) {
    this.stats.retrievalFailed++;
    row.error = error;
    await this.ctx.db.source.update({ where: { id: row.sourceId }, data: { retrievalStatus: 'FAILED', retrievalError: error.slice(0, 1_000) } });
  }

  // ── 5. Read ────────────────────────────────────────────────────────────────
  private async read(retrieved: Retrieved[]): Promise<Map<string, EvidenceRecord>> {
    const { db } = this.ctx;
    // Another channel's framing reads another way: its analyses are its own (the default's keep the key they always had).
    const framing = isDefaultFraming(this.framing) ? '' : `\n${this.framing.framing}\n${this.framing.lens}${eraKeyOf(this.framing)}`;
    const cacheKey = `${PROMPT_VERSION}:${sha256(`${this.ctx.project.topic}\n${this.focusAreas.map((f) => f.text).join('\n')}${framing}`).slice(0, 16)}`;
    const system = readSystemPrompt(this.ctx.project.topic, this.focusAreas, this.framing);
    const evidence = new Map<string, EvidenceRecord>();
    const toRead = retrieved.filter((r) => !r.duplicateOfId);
    // SW-044: the sources not read yet go to the AI's batch service first, at its price; what it does not answer is read below as before.
    const batched = await this.readInBatch(toRead, cacheKey, system);

    const results = await this.askAll(toRead, {
      what: 'sources',
      limit: this.cfg.readConcurrency,
      waitsMs: this.waits.readMs,
      stop: (errors) => {
        const ceiling = errors.find((e) => e instanceof CostCeilingError);
        if (ceiling) throw ceiling;
      },
      ask: async (r) => {
        const cached = await db.sourceDocument.findUnique({ where: { id: r.documentId }, select: { analysis: true, analysisVersion: true } });
        let output: ReadOutput;
        if (cached?.analysisVersion === cacheKey && cached.analysis) {
          output = ReadOutput.parse((cached.analysis as { output: unknown }).output);
          this.stats.readFromCache++;
        } else {
          const answer = batched.get(r.documentId);
          // The cost ceiling also applies within this, the most expensive phase; a batch answer is paid for already.
          if (answer) this.ctx.signal.throwIfAborted();
          else await this.checkpoint();
          const { request, ledger, truncated } = this.readRequest(r, system);
          const res = answer ?? (await this.ctx.callProvider('ai', 'generateObject', () => this.ctx.providers.ai.generateObject(request), { request: ledger, summarize: readSummary }));
          if (truncated) this.stats.truncatedDocuments++;
          this.noteModel(res.meta.model);
          output = cleanJson(res.object);
        }

        // KI-928: the reader saw the page with its tags fenced; a quote of one is checked and kept as the page has it.
        // A quote the page holds just as the reader gave it is left alone: the page's own "‹" is no fence of ours.
        const checked = output.evidence.map((e) => {
          const asRead = verifyQuote(r.normalized, e.quote);
          if (asRead.verified) return { ...e, check: asRead };
          const quote = unfenced(e.quote);
          return { ...e, quote, check: quote === e.quote ? asRead : verifyQuote(r.normalized, quote) };
        });
        await db.sourceDocument.update({
          where: { id: r.documentId },
          data: {
            analysis: { output, quoteChecks: checked.map((c) => c.check) } as unknown as Prisma.InputJsonValue,
            analysisVersion: cacheKey,
            analyzedAt: new Date(),
          },
        });
        const a = output.assessment;
        r.sourceType = a.sourceType;
        await db.source.update({
          where: { id: r.sourceId },
          data: {
            title: a.title || r.title,
            author: a.author,
            publisher: a.publisher,
            publishedDate: a.publishedDate,
            sourceType: a.sourceType,
            reliability: a.reliability,
            reliabilityNotes: a.reliabilityNotes,
            notes: `${a.summary}${a.repeatsPopularMyths ? ' [Repeats popular myths uncritically.]' : ''}`,
            citation: formatCitation(a, r.url),
          },
        });
        return { r, relevance: a.relevance, checked };
      },
    });

    // KI-971: the synthesis is saved, so a source left unread now stays unread for good. Where more than a fifth of the
    // sources, or every one of a question's, are unread for a passing reason, that failure is thrown as it is and the
    // job tries again: what was read is stored, so only the missing ones are asked (and paid) for. On its last try the
    // rule below decides alone, as it did before.
    const questions = questionsBySource(retrieved);
    const asked: Asked[] = toRead.map((r, i) => ({
      questions: questions.get(r.sourceId) ?? [],
      error: errorOf(results[i]!),
    }));
    const unread = asked.map((a) => a.error).filter(mayPass);
    const tooFew = unread.length > toRead.length / 5 || leftOpen(asked).size > 0;
    if (!this.lastTry && tooFew && unread[0]) throw unread[0];
    let failures = 0;
    for (const [i, res] of results.entries()) {
      if (!res.ok) {
        failures++;
        this.stats.readFailed++;
        this.ctx.logger.warn({ source: toRead[i]!.url, err: errorMessage(res.error) }, 'reading source failed');
        continue;
      }
      this.stats.read++;
      if (res.value.relevance === 'NONE') continue;
      res.value.checked.forEach((e, n) => {
        if (!e.check.verified) {
          this.stats.evidenceRejected++;
          return;
        }
        this.stats.evidenceVerified++;
        const id = `${res.value.r.key}.E${n + 1}`;
        evidence.set(id, {
          id,
          sourceId: res.value.r.sourceId,
          focusAreas: e.focusAreas,
          statement: e.statement,
          quote: e.quote.trim(),
          locator: e.locator,
          kind: e.kind,
          attribution: e.attribution,
          verified: true,
        });
      });
    }
    if (failures > toRead.length / 2) {
      // Mostly transient (rate limits, overload) in practice; completed reads are cached, so a retry resumes cheaply.
      const first = results.find((x) => !x.ok) as { ok: false; error: unknown };
      throw first.error instanceof ProviderError && !first.error.retryable
        ? new NonRetryableError(`Reading failed for ${failures}/${toRead.length} sources: ${errorMessage(first.error)}`)
        : new Error(`Reading failed for ${failures}/${toRead.length} sources: ${errorMessage(first.error)}`);
    }
    await this.ctx.progress(
      `Reading: ${this.stats.read} sources read (${this.stats.readFromCache} from cache, ${this.stats.readFailed} failed); ${this.stats.evidenceVerified} evidence items verified verbatim, ${this.stats.evidenceRejected} rejected (quote not found in text)`,
    );
    if (evidence.size === 0) throw new ResearchInsufficientError('NO_EVIDENCE', RESEARCH_FAILURE_MESSAGES.NO_EVIDENCE());
    return evidence;
  }

  // ── 6. Synthesise ──────────────────────────────────────────────────────────
  private async synthesize(plan: PlanQuestion[], retrieved: Retrieved[], evidence: Map<string, EvidenceRecord>): Promise<SynthesisOutput> {
    const bySource = new Map(retrieved.map((r) => [r.sourceId, r]));
    const usedSources = retrieved.filter((r) => [...evidence.values()].some((e) => e.sourceId === r.sourceId));
    const sourceMeta = await this.ctx.db.source.findMany({ where: { id: { in: usedSources.map((r) => r.sourceId) } } });
    const metaById = new Map(sourceMeta.map((s) => [s.id, s]));
    const sourcesTable = usedSources
      .map((r) => {
        const s = metaById.get(r.sourceId)!;
        return sourceRow({ ...s, key: r.key });
      })
      .join('\n');

    const areaOf = (e: EvidenceRecord) => this.focusAreas.find((f) => e.focusAreas.includes(f.id))?.id ?? 'other';
    const groups = new Map<string, EvidenceRecord[]>();
    for (const e of evidence.values()) groups.set(areaOf(e), [...(groups.get(areaOf(e)) ?? []), e]);
    const evidenceText = [...this.focusAreas.map((f) => f.id), 'other']
      .filter((id) => groups.has(id))
      .map((id) => {
        const title = this.focusAreas.find((f) => f.id === id)?.text ?? 'Other';
        const lines = groups.get(id)!.map((e) => {
          const src = bySource.get(e.sourceId)!;
          const also = e.focusAreas.filter((f) => f !== id);
          return `[${e.id}] ${src.key} | ${e.kind} | ${e.attribution} | ${e.statement}${also.length ? ` (also ${also.join(',')})` : ''} | ${quoted(e.quote)}`;
        });
        return `## ${id}: ${title}\n${lines.join('\n')}`;
      })
      .join('\n\n');

    // A channel that does not research economic history is not asked for price evidence or a bubble assessment (they stay empty).
    const economics = this.framing.lens === 'economic-history';
    const r = await this.ctx.callProvider(
      'ai',
      'generateObject',
      () =>
        this.ctx.providers.ai.generateObject({
          task: 'research.synthesize',
          schema: economics ? SynthesisOutput : GeneralSynthesisOutput,
          schemaName: 'ResearchDossier',
          system: synthesisSystemPrompt(this.framing),
          messages: [
            {
              role: 'user',
              content: synthesisUserPrompt({
                title: this.ctx.project.title,
                topic: this.ctx.project.topic,
                questions: plan.map((q) => `${q.id} [${q.category}]: ${q.question}`).join('\n'),
                sources: sourcesTable,
                evidence: evidenceText,
                asked: this.requests,
              }),
            },
          ],
          effort: this.cfg.effort.synthesize,
          maxTokens: 120_000,
          signal: this.ctx.signal,
        }),
      { request: { task: 'research.synthesize', sources: usedSources.length, evidence: evidence.size }, summarize: (x) => ({ claims: x.object.claims.length }) },
    );
    this.noteModel(r.meta.model);
    const synthesis: SynthesisOutput = economics ? cleanJson(r.object as SynthesisOutput) : { ...cleanJson(r.object), ...structuredClone(NO_ECONOMICS) };
    await this.save('synthesis', synthesis);
    await this.ctx.progress(`Synthesis: ${synthesis.claims.length} claims drafted from ${evidence.size} evidence items`);
    return synthesis;
  }

  // ── 7. Coherence review (automatic fixes are re-checked by the rules) ─────
  private async requestReview(draft: DossierDraft, sources: ReadonlyMap<string, DraftSource>, evidence: Map<string, EvidenceRecord>): Promise<ReviewOutput | { unavailable: string }> {
    const typeOf = (id: string) => sources.get(id)?.sourceType ?? '?';
    // Each quote whole (KI-971): cut at 200 characters, the figure or the "not" a claim is judged by could be missing.
    const claimsText = draft.claims
      .map((c) => {
        const cites = c.citations
          .map((x) => `${x.stance.toLowerCase()} ${x.evidenceId} (${typeOf(x.sourceId)}): ${quoted(evidence.get(x.evidenceId)?.quote ?? x.quote)}`)
          .join('; ');
        return `${c.key} [${c.importance}|${c.verdict}|${c.confidence}] ${c.statement}${c.popularVersion ? ` | popular: ${c.popularVersion}` : ''}${c.notes ? ` | notes: ${c.notes}` : ''}${cites ? ` | ${cites}` : ''}`;
      })
      .join('\n');
    const sections = JSON.stringify({ timeline: draft.content.timeline, myths: draft.content.myths, ...(this.framing.lens === 'economic-history' ? { priceEvidence: draft.content.priceEvidence } : {}) }, null, 0);

    let output: ReviewOutput;
    try {
      const r = await this.ctx.callProvider(
        'ai',
        'generateObject',
        () =>
          this.ctx.providers.ai.generateObject({
            task: 'research.review',
            schema: ReviewOutput,
            schemaName: 'CoherenceReview',
            system: reviewSystemPrompt(),
            messages: [{ role: 'user', content: `Claims:\n${claimsText}\n\nSections:\n${sections}\n\nSummary:\n${draft.summary}` }],
            effort: this.cfg.effort.review,
            maxTokens: 32_000,
            signal: this.ctx.signal,
          }),
        { request: { task: 'research.review', claims: draft.claims.length }, summarize: (x) => ({ issues: x.object.issues.length }) },
      );
      this.noteModel(r.meta.model);
      output = cleanJson(r.object);
    } catch (err) {
      // An AI account out of credit is no answer about the draft: the job stops, and Retry asks the reviewer again (KI-967).
      if (err instanceof ProviderError && (err.retryable || outOfCredit(err))) throw err;
      return { unavailable: errorMessage(err) };
    }
    await this.save('review', output);
    return output;
  }

  /** Apply the review's constrained fixes to the draft; every issue is reported with what was done. */
  private applyReview(draft: DossierDraft, output: ReviewOutput | { unavailable: string }): CoherenceIssue[] {
    if ('unavailable' in output) {
      return [{ severity: 'MAJOR', description: `Automated coherence review unavailable: ${output.unavailable}`, claimKeys: [], resolution: 'Left for human review' }];
    }
    return output.issues.map((issue) => {
      const targets = draft.claims.filter((c) => issue.claimKeys.includes(c.key));
      const f = issue.fix;
      let resolution = 'Left for human review';
      if (targets.length > 0) {
        if (f.action === 'SET_VERDICT' && f.verdict) {
          for (const t of targets) t.verdict = f.verdict;
          resolution = `Applied: verdict → ${f.verdict} (${f.rationale})`;
        } else if (f.action === 'SET_CONFIDENCE' && f.confidence) {
          for (const t of targets) t.confidence = f.confidence;
          resolution = `Applied: confidence → ${f.confidence} (${f.rationale})`;
        } else if (f.action === 'SET_NEEDS_VERIFICATION') {
          for (const t of targets) t.needsVerification = true;
          resolution = `Applied: flagged for verification (${f.rationale})`;
        } else if (f.action === 'REMOVE_CLAIM') {
          draft.claims = draft.claims.filter((c) => !targets.includes(c));
          resolution = `Applied: removed ${targets.map((t) => t.key).join(', ')} (${f.rationale})`;
        }
      }
      return { severity: issue.severity, description: issue.description, claimKeys: issue.claimKeys, resolution };
    });
  }

  // ── 8. Persist ─────────────────────────────────────────────────────────────
  private async persist(draft: DossierDraft, report: QualityReport) {
    const { db, project, job } = this.ctx;
    const content = ResearchDossierContent.parse(draft.content);
    const qualityReport = QualityReport.parse(report);
    return db.$transaction(
      async (tx) => {
        const last = await tx.researchDossier.findFirst({ where: { projectId: project.id }, orderBy: { version: 'desc' }, select: { version: true } });
        await tx.researchDossier.updateMany({ where: { projectId: project.id, status: { in: ['DRAFT', 'IN_REVIEW'] } }, data: { status: 'SUPERSEDED' } });
        const dossier = await tx.researchDossier.create({
          data: {
            projectId: project.id,
            version: (last?.version ?? 0) + 1,
            status: report.passed ? 'IN_REVIEW' : 'DRAFT',
            summary: draft.summary,
            content: content as unknown as Prisma.InputJsonValue,
            qualityReport: qualityReport as unknown as Prisma.InputJsonValue,
            qualityPassed: report.passed,
            stats: this.stats as unknown as Prisma.InputJsonValue,
            jobId: job.id,
          },
        });
        const claims = await tx.researchClaim.createManyAndReturn({
          data: draft.claims.map((c, i) => ({
            dossierId: dossier.id,
            claimKey: c.key,
            category: c.category,
            importance: c.importance,
            statement: c.statement,
            claimType: c.claimType,
            verdict: c.verdict,
            confidence: c.confidence,
            needsVerification: c.needsVerification,
            popularVersion: c.popularVersion,
            notes: c.notes || null,
            sortOrder: i,
          })),
          select: { id: true, claimKey: true },
        });
        const idByKey = new Map(claims.map((c) => [c.claimKey, c.id]));
        await tx.claimCitation.createMany({
          data: draft.claims.flatMap((c) =>
            c.citations.map((x) => ({
              claimId: idByKey.get(c.key)!,
              sourceId: x.sourceId,
              stance: x.stance,
              basis: x.basis,
              quote: x.quote,
              locator: x.locator,
              quoteVerified: x.quoteVerified,
              evidenceKey: x.evidenceId,
            })),
          ),
        });
        return dossier;
      },
      { timeout: 60_000 },
    );
  }

  /** A source's reading request and its ledger summary: the same for a batch and a direct call (a resumed job finds its batch by the request). */
  private readRequest(r: Retrieved, system: string): { request: ObjectGenerationRequest<ReadOutput>; ledger: Record<string, unknown>; truncated: boolean } {
    const excerpt = relevantExcerpt(r.text, this.keywords, this.cfg.maxDocumentChars);
    const truncated = excerpt.truncated;
    return {
      request: {
        task: 'research.read',
        schema: ReadOutput,
        schemaName: 'SourceEvidence',
        system,
        cacheSystemPrompt: true,
        messages: [{ role: 'user', content: readUserPrompt({ key: r.key, url: r.url, title: r.title, domain: r.domain, hint: r.hint, note: r.note, text: excerpt.text, truncated }) }],
        effort: this.cfg.effort.read,
        maxTokens: READ_MAX_TOKENS,
        signal: this.ctx.signal,
      },
      ledger: { task: 'research.read', source: r.url, documentChars: r.text.length, sentChars: excerpt.text.length, truncated },
      truncated,
    };
  }

  /**
   * The readings of the sources with none stored yet, asked as one batch when the AI has a batch service (SW-044),
   * by document id. A batch cannot be stopped halfway as the reads one by one can, so it is sent only when all of
   * it, at its most (every token allowed out) and at the batch price, fits under the run's cost ceiling.
   */
  private async readInBatch(toRead: Retrieved[], cacheKey: string, system: string): Promise<Map<string, ObjectGenerationResult<ReadOutput>>> {
    const ai = this.ctx.providers.ai;
    if (!ai.batch || toRead.length === 0) return new Map();
    const stored = await this.ctx.db.sourceDocument.findMany({ where: { id: { in: toRead.map((r) => r.documentId) }, analysisVersion: cacheKey }, select: { id: true } });
    const done = new Set(stored.map((d) => d.id));
    const items = toRead
      .filter((r) => !done.has(r.documentId))
      .map((r) => {
        const { request, ledger } = this.readRequest(r, system);
        return { key: r.documentId, request, ledger, summarize: readSummary };
      });
    if (items.length === 0) return new Map();
    const forecast = batchUsd(ai.info, this.cfg.priceModel, items.map((i) => i.request), ai.batch.priceFactor);
    const spent = await this.spent();
    if (forecast === null || spent + forecast > this.cfg.maxCostUsd) {
      await this.ctx.progress(
        `Reading ${items.length} sources one by one: as one batch they could cost up to ${forecast === null ? 'an unknown amount' : `US$${forecast.toFixed(2)}`}, more than is left under the US$${this.cfg.maxCostUsd} ceiling`,
        { forecastUsd: forecast, spentUsd: spent, ceilingUsd: this.cfg.maxCostUsd },
      );
      return new Map();
    }
    return askInBatch(this.ctx, items);
  }

  /** What this run has recorded as spent (USD). */
  private async spent(): Promise<number> {
    const [row] = await this.ctx.db.$queryRaw<{ spent: string | null }[]>`
      SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd))::text AS spent FROM provider_calls WHERE job_id = ${this.ctx.job.id}::uuid`;
    return Number(row?.spent ?? 0);
  }

  /** Cancellation and the per-run cost ceiling are checked between phases. */
  private async checkpoint() {
    this.ctx.signal.throwIfAborted();
    const spent = await this.spent();
    if (spent > this.cfg.maxCostUsd) {
      throw new CostCeilingError(spent, this.cfg.maxCostUsd);
    }
  }

  private noteModel(model: string | undefined) {
    if (model && !this.stats.models.includes(model)) this.stats.models.push(model);
  }
}

const READ_MAX_TOKENS = 24_000;

const readSummary = (x: ObjectGenerationResult<ReadOutput>) => ({ evidence: x.object.evidence.length, relevance: x.object.assessment.relevance });

/**
 * The most these requests can cost through the batch service: each prompt in full (about four characters a token) and
 * every token allowed out, at the price model's rates (else the dearest listed), times the batch's price factor.
 * Null when the provider lists no token prices.
 */
function batchUsd(info: ProviderInfo, model: string | undefined, requests: readonly ObjectGenerationRequest<unknown>[], factor: number): number | null {
  const own = info.rates.filter((r) => r.provider === info.name);
  const rate = (unit: 'INPUT_TOKENS' | 'OUTPUT_TOKENS') =>
    (model ? own.find((r) => r.model === model && r.unit === unit) : undefined) ?? own.filter((r) => r.unit === unit).sort((a, b) => b.usdPerUnit - a.usdPerUnit)[0];
  const input = rate('INPUT_TOKENS');
  const output = rate('OUTPUT_TOKENS');
  if (!input || !output) return null;
  const chars = (req: ObjectGenerationRequest<unknown>) => (req.system?.length ?? 0) + req.messages.reduce((n, m) => n + m.content.length, 0);
  const usd = requests.reduce((sum, req) => sum + Math.ceil(chars(req) / 4) * input.usdPerUnit + (req.maxTokens ?? READ_MAX_TOKENS) * output.usdPerUnit, 0);
  return Math.round(usd * factor * 1e6) / 1e6;
}

function formatCitation(a: ReadOutput['assessment'], url: string): string {
  const who = a.author ?? a.publisher ?? '';
  const when = a.publishedDate ? ` (${a.publishedDate})` : '';
  const pub = a.publisher && a.publisher !== who ? ` ${a.publisher}.` : '';
  return `${who ? `${who}${when}. ` : ''}${a.title}.${pub} ${url}`.replace(/\s+/g, ' ').trim();
}
