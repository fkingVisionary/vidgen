import { NonRetryableError } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';

/**
 * The research stage's quality failures, typed (docs/design/ANTHOLOGY_EPISODES.md §3.2): a run that could not find
 * enough to research a story from. Each throw site has a kind; the job fails as it always did (not retried, the same
 * message), and an anthology episode's Director reads the kind back from the failed job's stored error
 * (researchFailureKind) to reject the story and replace it instead of asking the owner. Any other failure (a provider
 * outage after its retries, a bug) has no kind.
 */
export const RESEARCH_FAILURE_KINDS = ['QUALITY_GATE', 'THIN_PLAN', 'NO_SOURCES', 'TOO_FEW_DOCUMENTS', 'NO_EVIDENCE', 'COST_CEILING'] as const;
export type ResearchFailureKind = (typeof RESEARCH_FAILURE_KINDS)[number];

/**
 * Each kind's message, as its throw site words it (unchanged from before the kinds), and how a stored error is
 * recognised as it. The stage builds its messages here, so a reworded message cannot lose its kind.
 */
export const RESEARCH_FAILURE_MESSAGES = {
  QUALITY_GATE: (failed: readonly string[], dossierVersion: number) => `Research quality gate failed: ${failed.join('; ')}. Dossier v${dossierVersion} saved as DRAFT for inspection.`,
  THIN_PLAN: (questions: number) => `Research plan too thin (${questions} usable questions)`,
  NO_SOURCES: () => 'Discovery found no usable sources',
  TOO_FEW_DOCUMENTS: (unique: number) => `Only ${unique} source documents could be retrieved; not enough to research from`,
  NO_EVIDENCE: () => 'No verifiable evidence was extracted from the retrieved sources',
  COST_CEILING: (spentUsd: number, ceilingUsd: number) => `Research stopped: estimated spend $${spentUsd.toFixed(2)} exceeds the per-run ceiling of $${ceilingUsd}`,
} as const satisfies Record<ResearchFailureKind, (...args: never[]) => string>;

const RECOGNISED: Readonly<Record<ResearchFailureKind, RegExp>> = {
  QUALITY_GATE: /^Research quality gate failed: /,
  THIN_PLAN: /^Research plan too thin \(\d+ usable questions\)/,
  NO_SOURCES: /^Discovery found no usable sources/,
  TOO_FEW_DOCUMENTS: /^Only \d+ source documents could be retrieved; not enough to research from/,
  NO_EVIDENCE: /^No verifiable evidence was extracted from the retrieved sources/,
  COST_CEILING: /^Research stopped: estimated spend \$\d+(?:\.\d+)? exceeds the per-run ceiling of /,
};

/**
 * A research run that found too little to research the story from (one of RESEARCH_FAILURE_KINDS). Not retried, like
 * every NonRetryableError, and stored as one: its name and message are what the job's error always said.
 */
export class ResearchInsufficientError extends NonRetryableError {
  constructor(
    readonly kind: ResearchFailureKind,
    message: string,
  ) {
    super(message);
  }
}

/** The run's recorded spend passed RESEARCH_MAX_COST_USD. Not retried: raising the ceiling is a human decision. */
export class CostCeilingError extends ResearchInsufficientError {
  constructor(spentUsd: number, ceilingUsd: number) {
    super('COST_CEILING', RESEARCH_FAILURE_MESSAGES.COST_CEILING(spentUsd, ceilingUsd));
  }
}

/**
 * The research quality failure a failed RESEARCH job's stored error names (jobs.error: the runner stores
 * `<name>: <message>`), or null: not a research quality failure (an outage, a bug, no error). A message that starts
 * `[<KIND>]` is read by that too.
 */
export function researchFailureKind(jobError: string | null | undefined): ResearchFailureKind | null {
  if (!jobError) return null;
  const message = jobError.replace(/^[A-Za-z]*Error: /, '').trim();
  const tagged = /^\[([A-Z_]+)\]/.exec(message);
  if (tagged && (RESEARCH_FAILURE_KINDS as readonly string[]).includes(tagged[1]!)) return tagged[1] as ResearchFailureKind;
  for (const kind of RESEARCH_FAILURE_KINDS) if (RECOGNISED[kind].test(message)) return kind;
  return null;
}

/**
 * The HTTP status a provider's error carries: its own `status`, else the one its message opens with
 * (`[name] /path HTTP nnn`). Never one from further in: the message quotes the provider's answer, which may name any.
 */
const httpStatus = (err: ProviderError): number | null => err.status ?? (Number(/^\[[^\]]+\] \S+ HTTP (\d{3})\b/.exec(err.message)?.[1]) || null);

/** The provider's answer that its plan limit or credit is used up: 402, or its own 432 and 433. */
const PLAN_LIMIT: readonly number[] = [402, 432, 433];

/**
 * A refusal about the account, whatever was asked: a key the provider does not take (401), or a used-up plan or
 * credit. Any other refusal (400, 403, 422…) may be about the one request: a web address the provider will not read.
 */
export function accountRefusal(err: ProviderError): boolean {
  const status = httpStatus(err);
  return !err.retryable && status !== null && (status === 401 || PLAN_LIMIT.includes(status));
}

/**
 * KI-924: a call the research provider failed as a whole (a refused key, a used-up plan, an outage) says nothing about
 * the story's evidence. The job fails with it and no kind (researchFailureKind reads null), so the Director asks the
 * owner to retry or replace instead of rejecting the story as too thinly sourced. A transient failure is thrown as it
 * is (the runner retries it); a refusal is not retried, and one for a used-up plan or credit says so in plain words.
 */
export function providerFailure(err: ProviderError): Error {
  if (err.retryable) return err;
  const status = httpStatus(err);
  const limit = status !== null && PLAN_LIMIT.includes(status);
  return new NonRetryableError(`The research provider refused the request${limit ? ': its plan limit or credit is used up' : ''} (${err.message})`, { cause: err });
}
