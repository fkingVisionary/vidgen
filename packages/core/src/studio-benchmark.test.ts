import { describe, expect, it } from 'vitest';
import {
  benchmarkCases, benchmarkDemo, benchmarkIssues, benchmarkSuite, benchmarkTemplate, compareBenchmarks,
  maxBenchmarkBytes, parseBenchmarkJson, parseBenchmarkRun, scoreBenchmark, type BenchmarkRun,
} from './studio-benchmark.ts';

function perfectRun(): BenchmarkRun {
  return {
    suite: benchmarkSuite, packSha256: 'a'.repeat(64), source: 'measured', version: 'Editor 1',
    results: benchmarkCases.map(({ id, expected, issue }) => ({
      id, verdict: expected, issue: expected === 'pass' ? null : issue,
      attempts: 0, correctionMs: 0, correctionMicros: 0, review: null, judgeMs: 150, judgeMicros: 200,
    })),
  };
}
function result(run: BenchmarkRun, id: string) {
  return run.results.find(r => r.id === id)!;
}
const fix = {
  attempts: 2, correctionMs: 500, correctionMicros: 1000,
  review: { reviewer: 'Reviewer 1', evidence: 'The revised cut resolves the discontinuity.', verdict: 'fixed' as const },
};

describe('offline judge benchmark', () => {
  it('keeps blind templates unscored and gives every issue a clean control', () => {
    const template = benchmarkTemplate('a'.repeat(64));
    const ids = new Set(template.results.map(row => row.id));
    expect(ids.size).toEqual(18);
    expect(() => scoreBenchmark(template)).toThrow();
    expect(JSON.stringify(template)).not.toMatch(/reason|expected|clothing|flag|pass/);
    for (const issue of benchmarkIssues) {
      const pair = benchmarkCases.filter(c => c.issue === issue).map(c => c.expected).sort();
      expect(pair).toEqual(issue === 'repetition' ? ['pass', 'review'] : ['flag', 'pass']);
    }
    const report = scoreBenchmark(perfectRun());
    expect(report.metrics).toMatchObject({
      total: 18, correct: 18, critical: 8, detected: 8, detectionRate: 1, missed: 0, controls: 9,
      falsePositives: 0, falsePositiveRate: 0, reviewCases: 1, reviewErrors: 0,
      costPerFixMicros: null, unnecessaryRate: null, judgeMicros: 3600, judgeMs: 2700,
    });
    expect(report.byIssue.find(r => r.issue === 'repetition')?.metrics.detectionRate).toBeNull();
  });

  it('requires the right issue and disposition, including escalations and deliberate changes', () => {
    const run = perfectRun();
    result(run, 'c02').issue = 'identity';
    result(run, 'c06').verdict = 'review';
    Object.assign(result(run, 'c09'), { verdict: 'flag', issue: 'anthology' });
    Object.assign(result(run, 'c03'), { verdict: 'review', issue: 'time-jump' });
    Object.assign(result(run, 'c07'), fix);
    const report = scoreBenchmark(run);
    expect(report.metrics).toMatchObject({
      correct: 13, missed: 2, detectionRate: 0.75, falsePositives: 2, falsePositiveRate: 2 / 9, reviewErrors: 1,
      fixed: 0, costPerFixMicros: null,
    });
    expect(report.rows.find(r => r.id === 'c07')).toMatchObject({ outcome: 'review-error', correction: 'unverified' });
    expect(report.byIssue.find(r => r.issue === 'object')?.metrics).toMatchObject({ missed: 1, detected: 0 });
  });

  it('charges all retries and failed or unnecessary work while only counting confirmed genuine fixes once', () => {
    const run = perfectRun();
    Object.assign(result(run, 'c02'), fix);
    Object.assign(result(run, 'c04'), fix, { review: null });
    Object.assign(result(run, 'c06'), fix, { review: { ...fix.review, verdict: 'failed' } });
    Object.assign(result(run, 'c01'), fix, { issue: 'identity', verdict: 'flag' });
    Object.assign(result(run, 'c10'), fix, { issue: 'clothing' });
    const report = scoreBenchmark(run);
    expect(report.metrics).toMatchObject({
      fixed: 1, failed: 1, pending: 1, unnecessary: 2, attempts: 10, unnecessaryRate: 0.2,
      correctionMs: 2500, correctionMicros: 5000, costPerFixMicros: 5000, totalMicros: 8600,
    });
    expect(report.rows.find(r => r.id === 'c10')?.correction).toEqual('unverified');
  });

  it('compares paired results by ID, surfaces offsetting regressions and never invents a missing denominator', () => {
    const baseline = perfectRun();
    result(baseline, 'c04').verdict = 'review';
    const candidate = perfectRun();
    candidate.results.reverse();
    candidate.version = 'Editor 2';
    result(candidate, 'c06').verdict = 'review';
    Object.assign(result(candidate, 'c04'), fix);
    const diff = compareBenchmarks(baseline, candidate);
    expect(diff.improved).toEqual(['c04']);
    expect(diff.regressed).toEqual(['c06']);
    expect(diff.delta).toMatchObject({
      correct: 0, detectionRate: 0, correctionMicros: 1000, correctionMs: 500,
      costPerFixMicros: null, unnecessaryRate: null,
    });
  });

  it('keeps demo packs and unpaired measurements out of measured comparisons', () => {
    const demoA = benchmarkDemo('baseline');
    const demoB = benchmarkDemo('candidate');
    const diff = compareBenchmarks(demoA, demoB);
    expect(diff.candidate.run.source).toEqual('demo');
    expect(diff.improved.length).toBeGreaterThan(0);
    expect(diff.regressed).toEqual(['c05']);
    expect(() => compareBenchmarks(demoA, perfectRun())).toThrow(/measured/);
    expect(() => compareBenchmarks(perfectRun(), { ...perfectRun(), packSha256: 'b'.repeat(64) })).toThrow(/manifest/);
    expect(() => parseBenchmarkRun({ ...demoA, source: 'measured' })).toThrow(/reserved/);
  });

  it('rejects incomplete, duplicated, unrecognised or contaminated results', () => {
    const run = perfectRun();
    const rows = run.results;
    for (const input of [
      { ...run, suite: 'other' }, { ...run, source: 'production' }, { ...run, packSha256: 'unknown' },
      { ...run, results: rows.slice(1) }, { ...run, results: [rows[0], ...rows] },
      { ...run, results: [rows[1], ...rows.slice(1)] }, { ...run, fetch: 'private' },
      ...[
        { id: 'c00' }, { verdict: 'skip' }, { verdict: 'flag', issue: null }, { issue: 'identity' },
        { expected: 'pass' }, { judgeMs: -1 }, { judgeMicros: Infinity }, { attempts: 0.5 },
        { correctionMs: 1 }, { correctionMicros: 1 }, { review: fix.review }, { attempts: 1 },
        { ...fix, correctionMicros: 1.1 }, { ...fix, review: { ...fix.review, reviewer: 'eDITOR 1' } },
        { ...fix, review: { ...fix.review, evidence: 'OK' } }, { ...fix, review: { ...fix.review, verdict: 'ok' } },
      ].map(change => ({ ...run, results: [{ ...rows[0], ...change }, ...rows.slice(1)] })),
    ]) expect(() => scoreBenchmark(input)).toThrow();
  });

  it('limits imports by UTF-8 bytes and keeps untrusted text out of validation errors', () => {
    const run = perfectRun();
    expect(parseBenchmarkJson(JSON.stringify(run))).toEqual(run);
    expect(() => parseBenchmarkJson('"private')).toThrow(/valid JSON/);
    expect(() => parseBenchmarkJson('⚠'.repeat(Math.ceil(maxBenchmarkBytes / 3)))).toThrow(/256 KiB/);
    expect(() => parseBenchmarkRun({ ...run, version: '<private>' })).not.toThrow(/private/);
    expect(() => parseBenchmarkRun({ ...run, version: '<private>' })).toThrow(/version/);
  });
});
