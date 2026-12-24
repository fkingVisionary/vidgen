import { NonRetryableError, isRetryable } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { CostCeilingError, RESEARCH_FAILURE_KINDS, RESEARCH_FAILURE_MESSAGES, ResearchInsufficientError, providerFailure, researchFailureKind, type ResearchFailureKind } from './failure.ts';

/**
 * The research stage's quality failures, typed (§3.2): each throw site's error carries its kind, fails the job as it
 * always did (not retried, the same name and message), and the kind is read back from the stored job error
 * (`<name>: <message>`, as the runner stores it). Any other failure has no kind.
 */

/** What the runner stores for a failed job (runner.ts errorMessage). */
const stored = (err: Error) => `${err.name}: ${err.message}`;

/** Each throw site of stage.ts, as it throws. */
const SITES: Record<ResearchFailureKind, () => Error> = {
  QUALITY_GATE: () => new ResearchInsufficientError('QUALITY_GATE', RESEARCH_FAILURE_MESSAGES.QUALITY_GATE(['claims: 3 of 8', 'sources: 2 of 5'], 2)),
  THIN_PLAN: () => new ResearchInsufficientError('THIN_PLAN', RESEARCH_FAILURE_MESSAGES.THIN_PLAN(2)),
  NO_SOURCES: () => new ResearchInsufficientError('NO_SOURCES', RESEARCH_FAILURE_MESSAGES.NO_SOURCES()),
  TOO_FEW_DOCUMENTS: () => new ResearchInsufficientError('TOO_FEW_DOCUMENTS', RESEARCH_FAILURE_MESSAGES.TOO_FEW_DOCUMENTS(3)),
  NO_EVIDENCE: () => new ResearchInsufficientError('NO_EVIDENCE', RESEARCH_FAILURE_MESSAGES.NO_EVIDENCE()),
  COST_CEILING: () => new CostCeilingError(4.567, 4),
};

describe('research quality failures', () => {
  it('words each message as the stage always did', () => {
    expect(RESEARCH_FAILURE_MESSAGES.QUALITY_GATE(['claims: 3 of 8'], 2)).toBe('Research quality gate failed: claims: 3 of 8. Dossier v2 saved as DRAFT for inspection.');
    expect(RESEARCH_FAILURE_MESSAGES.THIN_PLAN(2)).toBe('Research plan too thin (2 usable questions)');
    expect(RESEARCH_FAILURE_MESSAGES.NO_SOURCES()).toBe('Discovery found no usable sources');
    expect(RESEARCH_FAILURE_MESSAGES.TOO_FEW_DOCUMENTS(3)).toBe('Only 3 source documents could be retrieved; not enough to research from');
    expect(RESEARCH_FAILURE_MESSAGES.NO_EVIDENCE()).toBe('No verifiable evidence was extracted from the retrieved sources');
    expect(RESEARCH_FAILURE_MESSAGES.COST_CEILING(4.567, 4)).toBe('Research stopped: estimated spend $4.57 exceeds the per-run ceiling of $4');
  });

  it('maps each throw site to its kind, from the error and from the job error the runner stores', () => {
    for (const kind of RESEARCH_FAILURE_KINDS) {
      const err = SITES[kind]();
      expect(err).toBeInstanceOf(ResearchInsufficientError);
      expect((err as ResearchInsufficientError).kind).toBe(kind);
      // Stored as it always was: a NonRetryableError, not retried.
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(err.name).toBe('NonRetryableError');
      expect(isRetryable(err)).toBe(false);
      expect(researchFailureKind(stored(err))).toBe(kind);
      expect(researchFailureKind(err.message)).toBe(kind);
    }
  });

  it('reads a [KIND] tag, and gives no kind to any other failure', () => {
    expect(researchFailureKind('NonRetryableError: [NO_EVIDENCE] nothing could be verified')).toBe('NO_EVIDENCE');
    expect(researchFailureKind('[NOT_A_KIND] something')).toBeNull();
    expect(researchFailureKind('ProviderError: the search provider timed out')).toBeNull();
    expect(researchFailureKind('Error: Cannot read properties of undefined')).toBeNull();
    expect(researchFailureKind('NonRetryableError: Research budget exhausted by a person')).toBeNull();
    expect(researchFailureKind(null)).toBeNull();
    expect(researchFailureKind('')).toBeNull();
  });
});

describe('a failure of the research provider (KI-924)', () => {
  it('is not retried when the provider refused, names a used-up plan or credit in plain words, and has no kind', () => {
    for (const [message, status] of [['/extract HTTP 432: usage limit', undefined], ['/extract HTTP 433: pay-as-you-go limit', undefined], ['no credits left', 402]] as const) {
      const refusal = new ProviderError('search', message, false, status ? { status } : undefined);
      const err = providerFailure(refusal);
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(err).not.toBeInstanceOf(ResearchInsufficientError);
      expect(isRetryable(err)).toBe(false);
      expect(err.message).toBe(`The research provider refused the request: its plan limit or credit is used up ([search] ${message})`);
      expect(err.cause).toBe(refusal);
      expect(researchFailureKind(stored(err))).toBeNull();
    }
  });

  it('says only that the provider refused for any other refusal, and leaves a transient failure to the runner', () => {
    const rejected = providerFailure(new ProviderError('search', '/extract HTTP 401: invalid API key', false));
    expect(rejected.message).toBe('The research provider refused the request ([search] /extract HTTP 401: invalid API key)');
    expect(researchFailureKind(stored(rejected))).toBeNull();
    // A document count in the provider's own words is not read as the stage's "too few documents".
    const worded = providerFailure(new ProviderError('search', 'Only 3 source documents could be retrieved; not enough to research from', false));
    expect(researchFailureKind(stored(worded))).toBeNull();
    const outage = new ProviderError('search', '/extract HTTP 503: unavailable', true);
    expect(providerFailure(outage)).toBe(outage);
    expect(isRetryable(outage)).toBe(true);
  });
});
