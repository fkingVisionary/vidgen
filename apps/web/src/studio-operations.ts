import type { StudioAlert, StudioOperationsView } from '@docengine/core';

export const incidentLabels: Record<StudioAlert['kind'], string> = {
  approval: 'Review needed',
  budget: 'Budget decision',
  delivery: 'Upload failed',
  failed: 'Job failed',
  heartbeat: 'Service check',
  overdue: 'Publication overdue',
  stalled: 'Check progress',
  unpriced: 'Pricing incomplete',
};

export function incidentHref(a: StudioAlert): string | null {
  if (a.episodeId) return `/episodes/${encodeURIComponent(a.episodeId)}`;
  if (a.projectId) return `/projects/${encodeURIComponent(a.projectId)}`;
  if (a.kind === 'approval') return '/';
  if (a.kind === 'heartbeat') return '/more/system';
  if (a.kind === 'unpriced') return '#costs';
  return null;
}

/** Age is measured at the server snapshot. A phone with a different clock cannot make a heartbeat look late. */
export function ageAt(iso: string | null, snapshot: string) {
  if (!iso) return 'No signal yet';
  const age = Math.floor((Date.parse(snapshot) - Date.parse(iso)) / 1000);
  if (age < 5) return 'Just now';
  if (age < 60) return `${age}s ago`;
  if (age < 3600) return `${Math.floor(age / 60)}m ago`;
  if (age < 86400) return `${Math.floor(age / 3600)}h ${Math.floor((age % 3600) / 60)}m ago`;
  return `${Math.floor(age / 86400)}d ago`;
}

export function spendPercent(usd: number, total: number) {
  return total > 0 ? Math.min(100, Math.max(0, (usd / total) * 100)) : 0;
}

export function opsScope(workspace: string, user: string | null) {
  return JSON.stringify(['studio-operations', workspace, user]);
}

type Snapshot = Pick<StudioOperationsView, 'alerts' | 'generatedAt'>;
interface Seen {
  at: string;
  ids: string[];
}

/** Shared by tabs. Persist only opaque incident IDs and time, never titles, costs or bodies. */
export function notificationsFor(data: Snapshot, previous: string | null) {
  let last: Seen | undefined;
  try {
    const stored = previous && JSON.parse(previous);
    if (stored && typeof stored.at === 'string' && Array.isArray(stored.ids)) last = stored;
  } catch {
    // Storage cleared or damaged. Start quietly with today's active set.
  }
  if (last && last.at >= data.generatedAt) return null;
  const unique = new Map(data.alerts.filter((a) => a.kind !== 'unpriced').map((a) => [a.id, a]));
  const ids = [...unique.keys()];
  const seen = new Set(last?.ids);
  const fresh = last ? ids.filter((id) => !seen.has(id)) : [];
  const body = fresh.length === 0 ? null : fresh.length === 1 ? incidentLabels[unique.get(fresh[0]!)!.kind] : `${fresh.length} new production alerts`;
  return { body, snapshot: JSON.stringify({ at: data.generatedAt, ids }) };
}

export function reportTime(ms: number | null) {
  if (ms === null) return 'No timing';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (seconds < 1) return '<1s';
  if (seconds < 60) return `${seconds}s`;
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Explicit projection so changes to the live API cannot expose prompts, job payloads or workspace credentials. */
export function episodeReportFile({ generatedAt, recentEpisodes }: Pick<StudioOperationsView, 'generatedAt' | 'recentEpisodes'>) {
  const episodes = (recentEpisodes ?? []).slice(0, 3).map((episode) => ({
    id: episode.id, title: episode.title, status: episode.status, createdAt: episode.createdAt,
    renderedStories: episode.renderedStories, totalStories: episode.totalStories, elapsedMs: episode.elapsedMs,
    capUsd: episode.capUsd, actualUsd: episode.actualUsd, estimatedUsd: episode.estimatedUsd, spentUsd: episode.spentUsd,
    calls: episode.calls, unpricedCalls: episode.unpricedCalls, pendingCalls: episode.pendingCalls,
    failedCalls: episode.failedCalls, failedUsd: episode.failedUsd,
    failedJobs: episode.failedJobs, retryAttempts: episode.retryAttempts,
    lastRecovery: episode.lastRecovery, lastRecoveryAt: episode.lastRecoveryAt,
    stages: episode.stages.map(({ label, jobCount, failedJobs, retryAttempts, elapsedMs, spentUsd }) =>
      ({ label, jobCount, failedJobs, retryAttempts, elapsedMs, spentUsd })),
  }));
  return {
    filename: `episode-report-${generatedAt.slice(0, 19).replaceAll(':', '-')}Z.json`,
    json: JSON.stringify({
      version: 1, generatedAt, currency: 'USD',
      costs: 'Lifetime reported and estimated provider costs. Recorded failures are included. Unpriced calls can leave totals incomplete.',
      timing: 'Episode elapsed time includes waiting. Stage totals use the latest recorded attempt per job and can overlap.',
      episodes,
    }, null, 2),
  };
}
