import type { StudioAlert, StudioEpisodeReport, StudioOperationsView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { OperationsPage } from './pages/OperationsPage.tsx';
import { ageAt, episodeReportFile, incidentHref, reportTime, notificationsFor, opsScope, spendPercent } from './studio-operations.ts';

const generatedAt = '2026-12-19T04:35:10.000Z';
const incident: StudioAlert = {
  id: 'approval-1', severity: 'info', kind: 'approval', message: 'Watch this unreleased story',
  projectId: 'story-id', episodeId: 'episode-id',
};
const spend = { calls: 3, actualUsd: 6, estimatedUsd: 4, spentUsd: 10, unpricedCalls: 0, failedCalls: 1, failedUsd: 1.5, pendingCalls: 0 };
const example: StudioOperationsView = {
  generatedAt, since: '2026-11-19T04:35:10.000Z',
  approvedMinutes: 0, approvedEpisodes: 0, approvedUsd: 0, costPerApprovedMinuteUsd: null,
  totals: spend, byProvider: [{ ...spend, key: 'voice', label: 'Voice' }], byStage: [], byProject: [],
  retriedJobs: 1, retryAttempts: 2, failedJobs: 1,
  queue: { running: 0, queued: 0, stalled: 0 }, heartbeats: [], jobs: [], alerts: [incident],
};

function render(data: StudioOperationsView) {
  const client = new QueryClient();
  client.setQueryData(['studio-operations', opsScope('', null)], data);
  const markup = renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(OperationsPage))),
  );
  client.clear();
  return markup;
}

describe('production monitoring', () => {
  it('shows the ledger total once, with the reported and estimated portions separate from any missing rate', () => {
    const html = render(example);
    expect(html).toContain('No approved runtime yet');
    expect(html).toContain('href="/episodes/episode-id"');
    expect(html).toContain('$10.00');
    expect(html).toContain('Reported $6.00');
    expect(html).toContain('Estimated $4.00');
    expect(html).toContain('1 failed call · $1.50');
    expect(html).toContain('2 retry attempts across 1 job');
    expect(html).toContain('width="60"');
    expect(html).toContain('width="40"');
  });
  it('distinguishes missing prices from a confirmed zero and from missing output', () => {
    const approved = { ...example, approvedEpisodes: 1, approvedMinutes: 12.5 };
    expect(render(approved)).toContain('Costs incomplete for 12.5 approved minutes');
    expect(render({ ...approved, costPerApprovedMinuteUsd: 0 })).toContain('$0.00');
    expect(spendPercent(0, 0)).toBe(0);
    expect(spendPercent(0.01, 0.009999)).toBe(100);
  });
  it('uses server time and links to the relevant project when an episode is absent', () => {
    expect(ageAt(null, generatedAt)).toBe('No signal yet');
    expect(ageAt('2026-12-19T01:15:02.000Z', generatedAt)).toBe('3h 20m ago');
    expect(ageAt('2026-12-19T04:35:11.000Z', generatedAt)).toBe('Just now');
    expect(incidentHref({ ...incident, episodeId: null, projectId: 'foo/bar' })).toBe('/projects/foo%2Fbar');
  });
});

describe('account-scoped notifications', () => {
  const first = notificationsFor({ generatedAt, alerts: [incident] }, null)!;
  const latest = { generatedAt: '2026-12-19T04:36:00.000Z', alerts: [incident, { ...incident, id: 'second' }] };
  it('isolates accounts and never includes project titles or raw alert text on the lock screen', () => {
    expect(opsScope('x', 'one')).not.toBe(opsScope('x', 'two'));
    expect(opsScope('x', 'one')).not.toBe(opsScope('y', 'one'));
    expect(first.body).toBeNull();
    expect(first.snapshot).not.toContain(incident.message);
    expect(notificationsFor(latest, first.snapshot)?.body).toBe('Review needed');
  });
  it('ignores a stale snapshot from another tab and never repeats the same active alert', () => {
    const update = notificationsFor(latest, first.snapshot)!;
    expect(notificationsFor({ generatedAt, alerts: [] }, update.snapshot)).toBeNull();
    expect(notificationsFor(latest, update.snapshot)).toBeNull();
    expect(notificationsFor({ ...latest, generatedAt: '2026-12-19T04:37:00.000Z' }, update.snapshot)?.body).toBeNull();
    expect(notificationsFor(latest, 'damaged')?.body).toBeNull();
  });
  it('groups simultaneous alerts and leaves pricing diagnostics on the dashboard', () => {
    const alerts: StudioAlert[] = [...latest.alerts, { ...incident, id: 'third', kind: 'budget' }, { ...incident, id: 'fourth', kind: 'unpriced' }];
    expect(notificationsFor({ ...latest, alerts }, first.snapshot)?.body).toBe('2 new production alerts');
  });
});

describe('episode reports', () => {
  const episode: StudioEpisodeReport = {
    ...spend, id: 'episode-1', title: 'A discovery', status: 'AWAITING_APPROVAL', createdAt: generatedAt,
    elapsedMs: 12_000_000, capUsd: 51, renderedStories: 2, totalStories: 3, retryAttempts: 2,
    failedJobs: 1, lastRecovery: 'Voice retry completed', lastRecoveryAt: generatedAt,
    stages: [{ label: 'Voice', jobCount: 3, failedJobs: 1, retryAttempts: 2, elapsedMs: 123_000, spentUsd: 5 }],
  };
  it('displays recorded costs, progress, stage timings and the last recovery for each episode', () => {
    const html = render({ ...example, recentEpisodes: [episode] });
    for (const text of ['Awaiting approval', 'A discovery', '2 of 3 stories rendered', '3h 20m', 'Voice retry completed', '2m 3s', 'href="/episodes/episode-1"', 'Download JSON']) {
      expect(html).toContain(text);
    }
    expect(render(example)).not.toContain('Download JSON');
    expect(reportTime(null)).toBe('No timing');
    expect(reportTime(700)).toBe('<1s');
    expect(reportTime(12_000)).toBe('12s');
  });

  it('exports the newest three episodes without other account data, call details or raw stage fields', () => {
    const records = [1, 2, 3, 4].map((i) => ({
      ...episode, id: String(i), prompt: 'private prompt', stages: [{ ...episode.stages[0]!, error: 'private error' }],
    }));
    const { filename, json } = episodeReportFile({ generatedAt, recentEpisodes: records });
    expect(filename).toBe('episode-report-2026-12-19T04-35-10Z.json');
    expect(json).not.toContain('private');
    const result = JSON.parse(json);
    expect(result.generatedAt).toBe(generatedAt);
    expect(result.episodes).toEqual([1, 2, 3].map((i) => ({ ...episode, id: String(i) })));
  });
});
