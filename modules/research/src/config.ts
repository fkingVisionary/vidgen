import { HISTORY_ECONOMICS_PROFILE, type MinuteRange } from '@docengine/core';
import type { ReasoningEffort } from '@docengine/providers';

/**
 * Research stage settings. Defaults are tuned for a 10–15 minute economic
 * history documentary; every limit is explicit so cost and depth are
 * predictable.
 */
export interface ResearchConfig {
  /** Research questions the plan may contain. */
  maxQuestions: number;
  /** Search queries kept per question. */
  maxQueriesPerQuestion: number;
  /** Search results requested per query. */
  resultsPerQuery: number;
  searchConcurrency: number;
  /** Upper bound of sources whose full text is retrieved and read. */
  maxSourcesToRetrieve: number;
  /** Diversity: at most this many retrieved sources from one domain. */
  maxPerDomain: number;
  readConcurrency: number;
  /** Characters of each document given to the model (longer documents are cut to their most topic-relevant passages, and recorded as such). */
  maxDocumentChars: number;
  /** Retrieved pages shorter than this are treated as failed retrievals (paywalls, stubs). */
  minDocumentChars: number;
  /** High-tier sources that failed retrieval for which an open-access copy is searched (one search each). */
  maxOpenAccessLookups: number;
  /** Abort the run if its recorded provider cost exceeds this (USD, estimated). */
  maxCostUsd: number;
  /** The model the reads are priced at when deciding whether a batch of them fits under the ceiling (AI_MODEL); unset: the dearest listed. */
  priceModel?: string;
  effort: { plan: ReasoningEffort; triage: ReasoningEffort; read: ReasoningEffort; synthesize: ReasoningEffort; review: ReasoningEffort };
  gate: QualityThresholds;
}

export interface QualityThresholds {
  minClaims: number;
  minKeyClaims: number;
  /** Distinct (non-duplicate) sources cited by at least one claim. */
  minCitedSources: number;
  /** Cited sources of type PRIMARY / ACADEMIC / BOOK / ARCHIVE. */
  minHighTierSources: number;
  minSourceTypes: number;
  minDomains: number;
  /** Share of evidence citations coming from GENERAL_WEB: warn above, fail above `fail`. */
  generalWebShare: { warn: number; fail: number };
}

export const DEFAULT_RESEARCH_CONFIG: ResearchConfig = {
  maxQuestions: 12,
  maxQueriesPerQuestion: 4,
  resultsPerQuery: 8,
  searchConcurrency: 4,
  maxSourcesToRetrieve: 45,
  maxPerDomain: 3,
  readConcurrency: 4,
  maxDocumentChars: 100_000,
  minDocumentChars: 600,
  maxOpenAccessLookups: 10,
  maxCostUsd: 40,
  effort: { plan: 'high', triage: 'medium', read: 'medium', synthesize: 'high', review: 'high' },
  gate: {
    minClaims: 25,
    minKeyClaims: 8,
    minCitedSources: 12,
    minHighTierSources: 4,
    minSourceTypes: 3,
    minDomains: 8,
    generalWebShare: { warn: 0.25, fail: 0.4 },
  },
};

/**
 * Generic focus areas for historical/economic topics. The plan turns them
 * into topic-specific questions; a project can add its own brief
 * (project.metadata.researchBrief). A channel profile owns its focus areas
 * (editorial.researchFocusAreas); these are the default profile's, the
 * History & Economics channel's.
 */
export const DEFAULT_FOCUS_AREAS: readonly string[] = HISTORY_ECONOMICS_PROFILE.editorial.researchFocusAreas;

/** The longest production the defaults are tuned for (a 10–15 minute film): one this long or longer gets them in full. */
export const RESEARCH_REFERENCE_MINUTES = 15;

/** What a lighter research run never goes below: enough to find, cross-check and cite a short story's evidence. */
export const RESEARCH_FLOORS = {
  maxQuestions: 6,
  maxQueriesPerQuestion: 2,
  resultsPerQuery: 5,
  maxSourcesToRetrieve: 15,
  maxOpenAccessLookups: 3,
  maxCostUsd: 10,
  gate: { minClaims: 12, minKeyClaims: 5, minCitedSources: 6, minHighTierSources: 2, minDomains: 4 },
} as const;

/**
 * The research configuration for a production of these minutes (its format's: a single film's total, one story of an
 * anthology): the base in full for one of RESEARCH_REFERENCE_MINUTES or longer (every History & Economics film, every
 * project in no channel), else the base scaled by its longest length over the reference — fewer questions, queries,
 * results, sources read in full (one model call each), open-access lookups and a lower cost ceiling, the gate's counts
 * scaled alike — never below RESEARCH_FLOORS, and never above the base. Shares, concurrency and efforts are kept.
 */
export function scaleResearchConfig(base: ResearchConfig, minutes: MinuteRange): ResearchConfig {
  const factor = Math.min(1, minutes.max / RESEARCH_REFERENCE_MINUTES);
  if (factor >= 1) return base;
  const scaled = (value: number, floor: number) => Math.min(value, Math.max(floor, Math.round(value * factor)));
  const f = RESEARCH_FLOORS;
  return {
    ...base,
    maxQuestions: scaled(base.maxQuestions, f.maxQuestions),
    maxQueriesPerQuestion: scaled(base.maxQueriesPerQuestion, f.maxQueriesPerQuestion),
    resultsPerQuery: scaled(base.resultsPerQuery, f.resultsPerQuery),
    maxSourcesToRetrieve: scaled(base.maxSourcesToRetrieve, f.maxSourcesToRetrieve),
    maxOpenAccessLookups: scaled(base.maxOpenAccessLookups, f.maxOpenAccessLookups),
    maxCostUsd: Math.min(base.maxCostUsd, Math.max(f.maxCostUsd, Math.round(base.maxCostUsd * factor * 100) / 100)),
    gate: {
      ...base.gate,
      minClaims: scaled(base.gate.minClaims, f.gate.minClaims),
      minKeyClaims: scaled(base.gate.minKeyClaims, f.gate.minKeyClaims),
      minCitedSources: scaled(base.gate.minCitedSources, f.gate.minCitedSources),
      minHighTierSources: scaled(base.gate.minHighTierSources, f.gate.minHighTierSources),
      minDomains: scaled(base.gate.minDomains, f.gate.minDomains),
    },
  };
}
