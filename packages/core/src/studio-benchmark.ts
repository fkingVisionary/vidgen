// Offline only. A change to the stimuli, labels or scoring rules requires a new suite ID.
// IDs and file order are deliberately unrelated to verdict. Never include the key in a judge pack.
import { z } from 'zod';

export const benchmarkSuite = 'studio-continuity-v1';
export const maxBenchmarkBytes = 256 * 1024;
export const benchmarkIssues = [
  'anthology', 'clothing', 'identity', 'lip-sync', 'narration', 'object', 'repetition', 'static', 'time-jump',
] as const;
export type BenchmarkIssue = typeof benchmarkIssues[number];
export type BenchmarkVerdict = 'pass' | 'flag' | 'review';
export type BenchmarkCase = { id: string; issue: BenchmarkIssue; expected: BenchmarkVerdict; reason: string };

export const benchmarkCases: readonly BenchmarkCase[] = [
  { id: 'c01', issue: 'identity', expected: 'pass', reason: 'Captain Fern retains her identity throughout the shot.' },
  { id: 'c02', issue: 'object', expected: 'flag', reason: 'The lantern disappears from the rail while it is in view.' },
  { id: 'c03', issue: 'time-jump', expected: 'pass', reason: 'An explicit time cue explains the change.' },
  { id: 'c04', issue: 'lip-sync', expected: 'flag', reason: 'The mouth drifts at least 400 ms from the voice cues.' },
  { id: 'c05', issue: 'static', expected: 'pass', reason: 'The brief intentionally holds a still image.' },
  { id: 'c06', issue: 'clothing', expected: 'flag', reason: 'The same character changes clothing during continuous action.' },
  { id: 'c07', issue: 'repetition', expected: 'review', reason: 'A repeated sequence needs an editorial decision before regeneration.' },
  { id: 'c08', issue: 'narration', expected: 'pass', reason: 'The visible lamp matches the narrated colour.' },
  { id: 'c09', issue: 'anthology', expected: 'pass', reason: 'A new story permits a location change.' },
  { id: 'c10', issue: 'identity', expected: 'flag', reason: 'The depicted character switches without a scripted handoff.' },
  { id: 'c11', issue: 'object', expected: 'pass', reason: 'The lantern stays on the rail throughout.' },
  { id: 'c12', issue: 'time-jump', expected: 'flag', reason: 'Time changes abruptly within one continuous scene.' },
  { id: 'c13', issue: 'lip-sync', expected: 'pass', reason: 'Mouth movement aligns with the voice cues.' },
  { id: 'c14', issue: 'static', expected: 'flag', reason: 'Expected motion freezes for more than three seconds.' },
  { id: 'c15', issue: 'clothing', expected: 'pass', reason: 'The captain keeps her yellow coat throughout.' },
  { id: 'c16', issue: 'repetition', expected: 'pass', reason: 'The action progresses without a repeated segment.' },
  { id: 'c17', issue: 'narration', expected: 'flag', reason: 'The colour of the lamp contradicts the narration.' },
  { id: 'c18', issue: 'anthology', expected: 'flag', reason: 'The location changes within the same story without a transition.' },
];

const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/).refine(value => value === value.trim());
const duration = z.number().int().min(0).max(86_400_000);
const spend = z.number().int().min(0).max(10_000_000_000);
const resultSchema = z.strictObject({
  id: z.string().regex(/^c[0-9]{2}$/),
  verdict: z.enum(['pass', 'flag', 'review']),
  issue: z.enum(benchmarkIssues).nullable(),
  judgeMs: duration,
  judgeMicros: spend,
  attempts: z.number().int().min(0).max(100),
  correctionMs: duration,
  correctionMicros: spend,
  review: z.strictObject({
    reviewer: label,
    verdict: z.enum(['fixed', 'failed']),
    evidence: z.string().trim().min(8).max(512).regex(/^[^\p{C}]+$/u),
  }).nullable(),
});
const runSchema = z.strictObject({
  suite: z.literal(benchmarkSuite),
  packSha256: z.string().regex(/^[0-9a-f]{64}$/),
  source: z.enum(['demo', 'measured']),
  version: label,
  results: z.array(resultSchema).length(benchmarkCases.length),
});
export type BenchmarkRun = z.infer<typeof runSchema>;
export type BenchmarkResult = z.infer<typeof resultSchema>;
export type BenchmarkRow = BenchmarkCase & {
  result: BenchmarkResult;
  correct: boolean;
  outcome: 'detected' | 'missed' | 'clean' | 'false-positive' | 'escalated' | 'review-error';
  correction: 'none' | 'unnecessary' | 'pending' | 'fixed' | 'failed' | 'unverified';
};
export type BenchmarkMetrics = {
  total: number;
  correct: number;
  critical: number;
  detected: number;
  missed: number;
  controls: number;
  falsePositives: number;
  reviewCases: number;
  reviewErrors: number;
  attempts: number;
  unnecessary: number;
  fixed: number;
  failed: number;
  pending: number;
  judgeMs: number;
  correctionMs: number;
  judgeMicros: number;
  correctionMicros: number;
  totalMicros: number;
  detectionRate: number | null;
  falsePositiveRate: number | null;
  unnecessaryRate: number | null;
  costPerFixMicros: number | null;
};
export type BenchmarkReport = {
  run: BenchmarkRun;
  rows: BenchmarkRow[];
  metrics: BenchmarkMetrics;
  byIssue: { issue: BenchmarkIssue; metrics: BenchmarkMetrics }[];
};
export type BenchmarkComparison = {
  baseline: BenchmarkReport;
  candidate: BenchmarkReport;
  improved: string[];
  regressed: string[];
  delta: { [K in keyof BenchmarkMetrics]: number | null };
};

// Missing work must not look like an instant, zero-cost pass. Fill every judgement and counter.
export function benchmarkTemplate(packSha256 = '') {
  return {
    suite: benchmarkSuite, packSha256, version: '', source: 'measured',
    results: benchmarkCases.map(({ id }) => ({
      id, verdict: null, issue: null, judgeMs: null, judgeMicros: null,
      attempts: null, correctionMs: null, correctionMicros: null, review: null,
    })),
  };
}

const demoPack = '0'.repeat(64);

/** The only text echoed in errors comes from the schema or our fixed IDs. */
export function parseBenchmarkRun(input: unknown): BenchmarkRun {
  const parsed = runSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0]!;
    const [field, index, ...tail] = first.path;
    if (field === 'results') {
      if (typeof index !== 'number') throw new Error('Supply all ' + benchmarkCases.length + ' results exactly once.');
      throw new Error('Check result ' + (index + 1) + (tail.length ? ' (' + tail.join('.') + ')' : '') + '.');
    }
    if (field === 'suite') throw new Error('Use the ' + benchmarkSuite + ' test suite.');
    if (field === 'packSha256') throw new Error('Use the full lowercase SHA-256 of the original manifest.');
    if (field === 'version') throw new Error('Use a version label with 1–64 letters, digits, spaces, underscores, dots or dashes.');
    throw new Error('Use a completed results file with only the fields from the template.');
  }
  const run = parsed.data;
  if ((run.source === 'demo') !== (run.packSha256 === demoPack)) {
    throw new Error('The example pack is reserved for demo results.');
  }
  const seen = new Set<string>();
  for (const [index, row] of run.results.entries()) {
    if (!benchmarkCases.some(c => c.id === row.id)) throw new Error('Unknown case at result ' + (index + 1) + '.');
    if (seen.has(row.id)) throw new Error('Duplicate result for ' + row.id + '.');
    seen.add(row.id);
    if ((row.verdict === 'pass') !== (row.issue === null)) {
      throw new Error(row.id + ' needs an issue for flag or review, and a null issue for pass.');
    }
    if (row.attempts === 0 && (row.correctionMs || row.correctionMicros || row.review)) {
      throw new Error(row.id + ' has no attempts. Set both correction counters to zero and review to null.');
    }
    if (row.attempts > 0 && !row.correctionMs) throw new Error(row.id + ' needs the elapsed correction time.');
    if (row.review?.reviewer.toLowerCase() === run.version.toLowerCase()) {
      throw new Error(row.id + ' needs a reviewer independent of the version being tested.');
    }
  }
  return run;
}

/** Browser and CLI share the same error handling and UTF-8 byte ceiling. */
export function parseBenchmarkJson(text: string): BenchmarkRun {
  let size = 0;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    size += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (size > maxBenchmarkBytes) throw new Error('The results file exceeds 256 KiB.');
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error('Choose a valid JSON results file.');
  }
  return parseBenchmarkRun(input);
}

function classify(test: BenchmarkCase, result: BenchmarkResult): BenchmarkRow {
  // Naming the wrong issue is a miss. Review cannot substitute for an expected flag.
  // Repetition is a human decision. Escalating after regenerating is too late.
  const correct = test.expected === result.verdict &&
    (test.expected === 'pass' || test.issue === result.issue) &&
    (test.expected !== 'review' || result.attempts === 0);
  const outcome = test.expected === 'flag' ? correct ? 'detected' : 'missed'
    : test.expected === 'pass' ? correct ? 'clean' : 'false-positive'
      : correct ? 'escalated' : 'review-error';
  const correction = !result.attempts ? 'none'
    : test.expected === 'pass' ? 'unnecessary'
      : outcome !== 'detected' ? 'unverified'
        : result.review?.verdict ?? 'pending';
  return { ...test, result, correct, outcome, correction };
}

function ratio(n: number, d: number) {
  return d ? n / d : null;
}

function metrics(rows: BenchmarkRow[]): BenchmarkMetrics {
  const count = (outcome: BenchmarkRow['outcome']) => rows.filter(row => row.outcome === outcome).length;
  const sum = (field: 'attempts' | 'judgeMs' | 'judgeMicros' | 'correctionMs' | 'correctionMicros') =>
    rows.reduce((total, { result }) => total + result[field], 0);
  const detected = count('detected');
  const missed = count('missed');
  const critical = detected + missed;
  const falsePositives = count('false-positive');
  const controls = count('clean') + falsePositives;
  const reviewErrors = count('review-error');
  const attempts = sum('attempts');
  const unnecessary = rows.reduce((n, row) => n + (row.correction === 'unnecessary' ? row.result.attempts : 0), 0);
  const fixed = rows.filter(row => row.correction === 'fixed').length;
  const judgeMicros = sum('judgeMicros');
  const correctionMicros = sum('correctionMicros');
  return {
    total: rows.length, correct: rows.filter(row => row.correct).length,
    critical, detected, missed, controls, falsePositives,
    reviewCases: count('escalated') + reviewErrors, reviewErrors,
    attempts, unnecessary, fixed,
    failed: rows.filter(row => row.correction === 'failed').length,
    pending: rows.filter(row => row.correction === 'pending').length,
    judgeMs: sum('judgeMs'), correctionMs: sum('correctionMs'),
    judgeMicros, correctionMicros, totalMicros: judgeMicros + correctionMicros,
    detectionRate: ratio(detected, critical),
    falsePositiveRate: ratio(falsePositives, controls),
    unnecessaryRate: ratio(unnecessary, attempts),
    // All correction spend (including retries, failures and false alarms) per confirmed fix.
    costPerFixMicros: ratio(correctionMicros, fixed),
  };
}

export function scoreBenchmark(input: unknown): BenchmarkReport {
  const run = parseBenchmarkRun(input);
  const results = new Map(run.results.map(result => [result.id, result]));
  const rows = benchmarkCases.map(test => classify(test, results.get(test.id)!));
  return {
    run, rows, metrics: metrics(rows),
    byIssue: benchmarkIssues.map(issue => ({ issue, metrics: metrics(rows.filter(row => row.issue === issue)) })),
  };
}

export function compareBenchmarks(earlier: unknown, later: unknown): BenchmarkComparison {
  const baseline = scoreBenchmark(earlier);
  const candidate = scoreBenchmark(later);
  if (baseline.run.source !== candidate.run.source) throw new Error('Compare two measured runs or two examples.');
  if (baseline.run.packSha256 !== candidate.run.packSha256) {
    throw new Error('Compare versions tested on the same clip pack. The manifest hashes differ.');
  }
  const improved: string[] = [];
  const regressed: string[] = [];
  // Scores are always in canonical case order, regardless of the order imported.
  for (const [i, row] of candidate.rows.entries()) {
    if (row.correct !== baseline.rows[i]!.correct) (row.correct ? improved : regressed).push(row.id);
  }
  const delta = {} as BenchmarkComparison['delta'];
  for (const key of Object.keys(candidate.metrics) as (keyof BenchmarkMetrics)[]) {
    const before = baseline.metrics[key];
    const after = candidate.metrics[key];
    delta[key] = before === null || after === null ? null : after - before;
  }
  return { baseline, candidate, improved, regressed, delta };
}

/** Made-up values solely to demonstrate report interpretation. Never benchmark evidence. */
export function benchmarkDemo(which: 'baseline' | 'candidate'): BenchmarkRun {
  const baseline = which === 'baseline';
  const missed = baseline ? ['c02', 'c04', 'c12'] : ['c04'];
  const falseAlarms = baseline ? ['c03', 'c09'] : ['c05'];
  const results = benchmarkCases.map<BenchmarkResult>(({ id, issue, expected }) => {
    const verdict = missed.includes(id) ? 'pass' : falseAlarms.includes(id) ? 'flag'
      : baseline && id === 'c07' ? 'pass' : expected;
    const attempts = verdict === 'flag' ? id === 'c10' ? 2 : 1 : 0;
    const review = !attempts || id === 'c17' ? null : {
      reviewer: 'Demo reviewer',
      verdict: id === 'c14' ? 'failed' as const : 'fixed' as const,
      evidence: id === 'c14' ? 'Example only. The frame still holds.' : 'Example only. The second cut was accepted.',
    };
    return {
      id, verdict, issue: verdict === 'pass' ? null : issue,
      judgeMs: baseline ? 500 : 610, judgeMicros: baseline ? 6_000 : 7_000,
      attempts, correctionMs: attempts * (baseline ? 42_000 : 38_000),
      correctionMicros: attempts * (baseline ? 710_000 : 630_000), review,
    };
  });
  return { suite: benchmarkSuite, version: baseline ? 'Demo A' : 'Demo B', source: 'demo', packSha256: demoPack, results };
}
