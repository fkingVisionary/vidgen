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

/** A figure of a check's detail, as the gate wrote it. */
const n = (text: string, re: RegExp): string => re.exec(text)?.[1] ?? 'too few';

/**
 * KI-995: what fell short, for the owner of an episode whose channel leaves every decision to them: the failed checks
 * of the quality gate by their label (quality.ts), each as an end of "The research of … fell short: …". Read back from
 * the message the run failed with, so the figures are the ones it was refused for.
 */
const SHORT_OF: readonly (readonly [label: string, words: (detail: string) => string])[] = [
  [
    'Enough claims',
    (d) =>
      `it found ${n(d, /^(\d+) claims/)} facts (${n(d, /\((\d+) key\)/)} of them important), ` +
      `and it needs ${n(d, /need ≥ (\d+)/)} (${n(d, /≥ (\d+) key/)} important)`,
  ],
  ['Minimum source count', (d) => `it rests on ${n(d, /^(\d+)/)} sources, and it needs ${n(d, /≥ (\d+)/)}`],
  [
    'Primary / scholarly / book / archive sources',
    (d) => `${n(d, /^(\d+)/)} of its sources are records, books or studies, and it needs ${n(d, /≥ (\d+)/)}`,
  ],
  ['Source diversity', () => 'its sources are too much alike'],
  ['Not built on general-web pages', () => 'too much of it comes from ordinary web pages'],
  ['Every claim (other than UNVERIFIED) has citations', () => 'some of its facts name no source'],
  ['No key claim rests on a search snippet', () => 'an important fact has no checked quotation behind it'],
  ['All citation quotes verified in retrieved text', () => 'some quotations could not be found in their sources'],
  ['Conflicting evidence is flagged', () => 'sources disagree on a fact, and it does not say so'],
  ['Disputed claims flagged and explained', () => 'a disputed fact has no explanation'],
  ['Unverified claims flagged', () => 'an unproven fact is not marked as one'],
  [
    'Myths state the popular version and the counter-evidence',
    () => 'a popular myth is listed without the evidence against it',
  ],
  ['Cited source URLs valid and retrieved', () => 'some of its sources could not be opened'],
  ['Duplicate sources detected and merged', () => 'the same source is counted twice'],
  ['Dossier internally coherent', () => 'parts of it contradict each other'],
  ['Every research question answered by claims', () => 'too many of its questions have no answer'],
];

/** The most reasons said of one research that fell short: the first ones say enough to choose by. */
const MOST_REASONS = 3;

/** Why a research quality failure's stored error says the research fell short, in the owner's words (never empty). */
export function shortfallWords(jobError: string): string[] {
  const kind = researchFailureKind(jobError);
  if (kind === 'THIN_PLAN') return ['too few questions could be written for it'];
  if (kind === 'NO_SOURCES') return ['no usable source was found'];
  if (kind === 'TOO_FEW_DOCUMENTS') return [`only ${n(jobError, /Only (\d+) source/)} of its sources could be opened`];
  if (kind === 'NO_EVIDENCE') return ['none of its sources gave a quotation that could be checked'];
  if (kind === 'COST_CEILING') {
    const most = /ceiling of (\$\d+(?:\.\d+)?)/.exec(jobError)?.[1];
    return [`it reached the most one research may cost${most ? ` (${most})` : ''} before it was done`];
  }
  const said = SHORT_OF.flatMap(([label, words]) => {
    const at = jobError.indexOf(`${label} (`);
    return at < 0 ? [] : [words(jobError.slice(at + label.length + 2))];
  });
  if (!said.length) return ['one of its checks did not pass'];
  if (said.length <= MOST_REASONS) return said;
  return [...said.slice(0, MOST_REASONS), `${said.length - MOST_REASONS} more of its checks did not pass`];
}
