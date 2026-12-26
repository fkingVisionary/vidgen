import type { PitchCandidate, PitchOutput, StoryTone } from '@docengine/core';
import {
  ProviderError,
  mendAnswer,
  type AIProvider,
  type FetchResponse,
  type ObjectGenerationRequest,
  type ObjectGenerationResult,
  type ProviderInfo,
  type ResearchProvider,
  type ResearchQuery,
  type SearchResponse,
  type SearchResult,
  type TextGenerationResult,
} from '@docengine/providers';
import { EPISODE_PITCH_TASK } from './pitch.ts';

/**
 * Scripted fakes for the anthology pitch's tests: the pitch writer (answers queued in order, validated against the
 * schema the job asks with, a mismatch failing as a provider's would: retryable) and a search provider that counts
 * every search the discovery probe makes. Never a paid call.
 */

/** Say What?'s commissioning criteria, by key (the profile's order). */
export const SAY_WHAT_CRITERIA = ['curiosity', 'narrative-depth', 'evidence', 'visual-potential', 'originality', 'runtime'] as const;

/** One score per criterion: `score` for each, or the scores given (the rest `fallback`). */
export function pitchScores(score: number | Partial<Record<string, number>> = 8, keys: readonly string[] = SAY_WHAT_CRITERIA, fallback = 8): Record<string, number> {
  return Object.fromEntries(keys.map((k) => [k, typeof score === 'number' ? score : (score[k] ?? fallback)]));
}

export interface StoryOpts {
  title: string;
  /** The canonical name (default: the title). */
  subjectKey?: string;
  era?: string;
  region?: string;
  tone?: StoryTone;
  subject?: string;
  score?: number | Partial<Record<string, number>>;
  /** The criterion keys scored (default: Say What?'s). */
  keys?: readonly string[];
  newEvidence?: string | null;
}

/** A candidate story as the pitch writer would give it (test text throughout). */
export function pitchStory(o: StoryOpts): PitchCandidate {
  return {
    title: o.title,
    subjectKey: o.subjectKey ?? o.title,
    hook: `The moment it went wrong in ${o.title} (test).`,
    premise: `What happened in ${o.title}, and why nobody expected it (test premise).`,
    angle: 'The detail everyone skips (test).',
    evidenceNotes: 'Contemporary reports and a modern history (test).',
    subject: o.subject ?? 'science',
    era: o.era ?? '20th century',
    region: o.region ?? 'United States',
    tone: o.tone ?? 'MYSTERY',
    scores: pitchScores(o.score ?? 8, o.keys),
    risks: [],
    newEvidence: o.newEvidence ?? null,
  };
}

/** A themed pitch of these stories. */
export function themedPitch(theme: string, stories: PitchCandidate[], o: { logline?: string; whyItWorks?: string } = {}): PitchOutput {
  return {
    theme,
    logline: o.logline ?? `${theme}: true stories (test logline).`,
    whyItWorks: o.whyItWorks ?? 'Each story turns on one decision nobody could take back (test).',
    candidates: stories,
  };
}

/**
 * The e2e's pitch (§12.4): "Experiments that went horribly wrong", eight varied stories, the eighth the Philadelphia
 * Experiment (story key philadelphia-experiment-1943). Scores fall from K1 to K8, so the ranks follow the keys.
 */
export function experimentsPitch(keys: readonly string[] = SAY_WHAT_CRITERIA): PitchOutput {
  const s = (title: string, subjectKey: string, era: string, region: string, tone: StoryTone, score: number) => pitchStory({ title, subjectKey, era, region, tone, score, keys });
  return themedPitch('Experiments that went horribly wrong', [
    s('The Lake That Exploded', 'Lake Nyos disaster, 1986', '1980s', 'Cameroon', 'TRAGEDY', 9),
    s('The Molasses Wave', 'Great Molasses Flood, 1919', '1910s', 'United States, Boston', 'ABSURD', 8.9),
    s('The Mouse Utopia', 'Universe 25 experiment, 1968', '1960s', 'United States, Maryland', 'MYSTERY', 8.8),
    s('The Demon Core', 'Demon core criticality accidents, 1945', '1940s', 'United States, New Mexico', 'TRAGEDY', 8.7),
    s('The Gate to Hell', 'Darvaza gas crater, 1971', '1970s', 'Turkmenistan', 'WONDER', 8.6),
    s('The Exploding Whale', 'Florence exploding whale, 1970', '1970s', 'United States, Oregon', 'ABSURD', 8.5),
    s('The Dancing Plague', 'Dancing plague of 1518', '16th century', 'Holy Roman Empire, Strasbourg', 'MYSTERY', 8.4),
    s('The Invisible Ship', 'Philadelphia Experiment, 1943', '1940s', 'United States, Philadelphia', 'MYSTERY', 8.3),
  ]);
}

type Answer = unknown | ((req: ObjectGenerationRequest<unknown>) => unknown);

/** The pitch writer, scripted: each call takes the next answer queued. */
export class FakePitchAI implements AIProvider {
  readonly info: ProviderInfo = {
    kind: 'AI',
    name: 'fake-pitch-ai',
    mock: false,
    rates: [
      { provider: 'fake-pitch-ai', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 },
      { provider: 'fake-pitch-ai', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 },
    ],
  };
  /** Answers in call order: an object, or a function of the request. */
  readonly answers: Answer[] = [];
  /** Every request, in call order. */
  readonly requests: { schemaName: string; system: string; prompt: string; model?: string; effort?: string; maxTokens?: number }[] = [];
  /** Fail the next call with a transient error (the job is retried). */
  failNext = false;

  queue(...answers: Answer[]): this {
    this.answers.push(...answers);
    return this;
  }

  async generateText(): Promise<TextGenerationResult> {
    throw new ProviderError('fake-pitch-ai', 'the pitch writer answers only with objects', false);
  }

  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task !== EPISODE_PITCH_TASK) throw new ProviderError('fake-pitch-ai', `no scripted answer for ${req.task}`, false);
    const prompt = req.messages.map((m) => m.content).join('\n');
    this.requests.push({ schemaName: req.schemaName, system: req.system ?? '', prompt, ...(req.model ? { model: req.model } : {}), ...(req.effort ? { effort: req.effort } : {}), ...(req.maxTokens ? { maxTokens: req.maxTokens } : {}) });
    if (this.failNext) {
      this.failNext = false;
      throw new ProviderError('fake-pitch-ai', 'overloaded (test)', true);
    }
    const next = this.answers.shift();
    if (next === undefined) throw new ProviderError('fake-pitch-ai', 'no scripted pitch left (test)', false);
    const raw = typeof next === 'function' ? (next as (r: ObjectGenerationRequest<unknown>) => unknown)(req as ObjectGenerationRequest<unknown>) : next;
    // Mended as the provider mends a real answer (KI-998), so that what the pitch asks with is what is tested.
    const { parsed } = mendAnswer(req.schema, raw);
    // As a provider's structured output that does not match: billed, and retryable.
    if (!parsed.success) throw new ProviderError('fake-pitch-ai', `the answer does not match ${req.schemaName}: ${parsed.error.message.slice(0, 500)}`, true);
    return { object: parsed.data, meta: { provider: 'fake-pitch-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: Math.ceil(prompt.length / 4) }, { unit: 'OUTPUT_TOKENS', quantity: 3_000 }] } };
  }
}

/** What a probe search finds: results on preferred domains, on the video platform, and elsewhere. */
export interface SearchFinds {
  preferred?: number;
  coverage?: number;
  general?: number;
}

/** A search provider that counts every search; what each finds is scripted by its query. */
export class CountingSearch implements ResearchProvider {
  readonly info: ProviderInfo = { kind: 'RESEARCH', name: 'fake-search', mock: false, rates: [{ provider: 'fake-search', unit: 'CREDITS', usdPerUnit: 0.008 }] };
  readonly maxBatchSize = 20;
  /** Every search, in call order. */
  readonly queries: ResearchQuery[] = [];
  /** Names the web knows nothing about: a query naming one finds nothing. */
  readonly unknown = new Set<string>();
  /** What a query finds (default: two preferred-domain results, four others, and one video for a coverage search). */
  finds: (q: ResearchQuery) => SearchFinds = () => ({ preferred: 2, general: 4, coverage: 1 });
  /** Pages a query shows first (a cited source the web has), besides the counted ones. */
  pages: (q: ResearchQuery) => SearchResult[] = () => [];
  /** Runs before a search answers: a test can change the world while the pitch is under way. */
  before: ((q: ResearchQuery) => Promise<void> | void) | null = null;
  /** Fail the next search with a transient error (the job is retried). */
  failNext = false;

  get count(): number {
    return this.queries.length;
  }

  async search(q: ResearchQuery): Promise<SearchResponse> {
    this.queries.push(q);
    if (this.failNext) {
      this.failNext = false;
      throw new ProviderError('fake-search', 'timeout (test)', true);
    }
    await this.before?.(q);
    const meta = { provider: 'fake-search', model: `search:${q.depth ?? 'basic'}`, mock: false, usage: [{ unit: 'CREDITS' as const, quantity: q.depth === 'advanced' ? 2 : 1 }] };
    if ([...this.unknown].some((u) => q.query.includes(u))) return { results: [], meta };
    const f = this.finds(q);
    const coverage = q.query.includes('site:youtube.com');
    const at = (host: string, n: number, kind: string): SearchResult[] => Array.from({ length: n }, (_, i) => ({ title: `${kind} ${i + 1} for ${q.query} (test)`, url: `https://${host}/${kind}/${i + 1}`, snippet: 'test result' }));
    const results = coverage ? at('www.youtube.com', f.coverage ?? 0, 'watch') : [...at('www.jstor.org', f.preferred ?? 0, 'stable'), ...at('example.org', f.general ?? 0, 'page')];
    return { results: [...this.pages(q), ...results].slice(0, q.maxResults ?? 10), meta };
  }

  async fetchDocuments(): Promise<FetchResponse> {
    throw new ProviderError('fake-search', 'the probe never fetches a document', false);
  }
}
