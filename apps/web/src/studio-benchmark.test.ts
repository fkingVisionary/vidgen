import { benchmarkDemo, maxBenchmarkBytes, type BenchmarkRun } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole, type StudioSessionView } from './studio-account.tsx';
import { benchmarkSummary, importBenchmark, StudioBenchmark } from './studio-benchmark.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

function render(role: StudioRole, billing: StudioSessionView['workspace']['billing'] = 'sandbox', kind: 'owner' | 'customer' = 'customer') {
  vi.mocked(useStudioSession).mockReturnValue({
    mode: 'accounts', workspace: { id: 'studio', name: 'Studio', kind, billing },
    user: { id: 'owner-id', name: 'Test', email: 'owner@example.test', role }, logout: () => {},
  });
  return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(StudioBenchmark)));
}

function measured(which: 'baseline' | 'candidate'): BenchmarkRun {
  return { ...benchmarkDemo(which), source: 'measured', version: 'version-' + which, packSha256: '9'.repeat(64) };
}
const file = (run: unknown) => new Blob([JSON.stringify(run)]);

describe('offline owner benchmark', () => {
  it('denies personal studios and all non-owner accounts', () => {
    for (const role of ['CLIENT', 'REVIEWER', 'PRODUCER'] as const) expect(render(role)).toBe('');
    expect(render('OWNER', 'sandbox', 'owner')).toBe('');
    expect(render('OWNER', 'off')).toBe('');
  });

  it('labels synthetic results, links back to command and explains the judge evidence', () => {
    for (const billing of ['sandbox', 'stripe_test'] as const) {
      const html = render('OWNER', billing);
      for (const label of ['Example data', 'Synthetic scores', 'Demo A', 'Demo B', 'Import baseline', 'Import candidate',
        'href="/command"', '7 of 8 critical errors', 'Unnecessary regenerations', 'Cost per confirmed fix',
        'Extra correction time', 'Review errors', 'Regressed', 'Case evidence', 'results-template.json']) {
        expect(html).toContain(label);
      }
      expect(html).not.toMatch(/NaN|Infinity|owner@example|owner-id|<form/);
    }
  });

  it('scores either file first and excludes free-text reviews from downloads', async () => {
    const candidate = measured('candidate'), baseline = measured('baseline');
    candidate.results.reverse();
    for (const slot of ['baseline', 'candidate'] as const) {
      const first = await importBenchmark(file(slot === 'baseline' ? baseline : candidate), slot, {});
      expect(first.comparison).toBeUndefined();
      const both = slot === 'baseline' ? await importBenchmark(file(candidate), 'candidate', first)
        : await importBenchmark(file(baseline), 'baseline', first);
      const summary = benchmarkSummary(both);
      expect(summary.delta?.detected).toBe(2);
      expect(summary.regressed).toEqual(['c05']);
      expect(summary.candidate?.version).toBe(candidate.version);
      expect(JSON.stringify(summary)).not.toMatch(/Demo reviewer|Example only|evidence|reason/);
      await expect(importBenchmark(file({ ...candidate, packSha256: 'a'.repeat(64) }), 'candidate', both))
        .rejects.toThrow(/manifest hashes/);
      expect(benchmarkSummary(both)).toEqual(summary);
    }
  });

  it('rejects oversize files before reading, corrupt files and demo imports', async () => {
    const arrayBuffer = vi.fn();
    await expect(importBenchmark({ size: maxBenchmarkBytes + 1, arrayBuffer }, 'baseline', {})).rejects.toThrow(/256/);
    expect(arrayBuffer).not.toHaveBeenCalled();
    await expect(importBenchmark(new Blob([new Uint8Array([0xff])]), 'candidate', {})).rejects.toThrow(/UTF-8/);
    await expect(importBenchmark(new Blob(['private!']), 'candidate', {})).rejects.toThrow(/valid JSON/);
    await expect(importBenchmark(file(benchmarkDemo('baseline')), 'baseline', {})).rejects.toThrow(/measured run/);
    await expect(importBenchmark(file({ ...measured('baseline'), results: [] }), 'candidate', {})).rejects.toThrow();
  });
});
