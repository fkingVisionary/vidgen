import { JOB_TYPE_LABELS, type StudioAlert, type StudioEpisodeReport, type StudioOperationsView, type StudioSpend, type StudioSpendRow } from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api.ts';
import { secondary } from '../components/ui.ts';
import { aboutLocal, formatDate, withLocal } from '../format.ts';
import { usd } from '../making-plan.ts';
import { useStudioSession } from '../studio-account.tsx';
import { DeviceAlerts, useStudioOperations } from '../studio-operations-notifications.tsx';
import { ageAt, episodeReportFile, reportTime, incidentHref, incidentLabels, spendPercent } from '../studio-operations.ts';

const panel = 'min-w-0 overflow-hidden rounded-2xl border border-stone-200 bg-white';
const heading = 'font-semibold tracking-tight';
const pad = 'px-4 sm:px-5';
const dollars = (amount: number) => amount > 0 && amount < 0.005 ? '<$0.01' : usd(amount);
const jobLabel = (type: string) => JOB_TYPE_LABELS[type as keyof typeof JOB_TYPE_LABELS] ?? type;
const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function Money({ amount, large = false }: { amount: number; large?: boolean }) {
  const local = aboutLocal(amount);
  return (
    <div className="min-w-0 tabular-nums">
      <p className={large ? 'text-2xl font-semibold tracking-tight break-all sm:text-3xl' : 'text-sm font-semibold break-all'}>{dollars(amount)}</p>
      {local && <p className="text-xs font-normal text-stone-500">{local}</p>}
    </div>
  );
}

function Queue({ data }: { data: StudioOperationsView }) {
  const { queue, jobs, generatedAt, heartbeats } = data;
  const [expanded, setExpanded] = useState(false);
  return (
    <section className={panel} aria-labelledby="queue">
      <div className="bg-stone-900 px-4 py-5 text-white sm:px-5">
        <h2 id="queue" className={heading}>Production queue</h2>
        <dl className="mt-5 grid grid-cols-3 divide-x divide-white/15">
          {([['Running', queue.running], ['Queued', queue.queued], ['Stalled', queue.stalled]] as const).map(([label, count]) => (
            <div key={label} className="pl-4 first:pl-0 sm:pl-6">
              <dt className="text-xs text-stone-300">{label}</dt>
              <dd className={`mt-1 text-3xl font-medium tracking-tight tabular-nums ${label === 'Stalled' && count ? 'text-amber-300' : ''}`}>{count.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 border-t border-white/15 pt-4 text-xs text-stone-200">
          {heartbeats.map(({ role, status, seenAt }) => (
            <span key={role} className="flex items-center gap-1.5" title={seenAt ? formatDate(seenAt) : undefined}>
              <span aria-hidden className={`size-2 rounded-full ${status === 'healthy' ? 'bg-emerald-300' : status === 'stale' ? 'bg-amber-300' : 'bg-stone-400'}`} />
              {role === 'worker' ? 'Worker' : 'Scheduler'} · {status === 'stale' ? 'Late · ' : ''}{ageAt(seenAt, generatedAt)}
            </span>
          ))}
        </div>
      </div>
      {!jobs.length && <p className={`${pad} py-5 text-sm text-stone-600`}>No work is running or queued.</p>}
      <ul className="divide-y divide-stone-100">
        {(expanded ? jobs : jobs.slice(0, 3)).map((job) => (
          <li key={job.id}>
            <Link to={`/projects/${encodeURIComponent(job.projectId)}`} className={`${pad} block py-4 hover:bg-stone-50`}>
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 text-sm font-semibold wrap-anywhere">{job.projectTitle}</p>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${job.stalled ? 'bg-amber-100 text-amber-900' : job.status === 'RUNNING' ? 'bg-emerald-50 text-emerald-800' : 'bg-stone-100 text-stone-600'}`}>
                  {job.stalled ? 'Stalled' : job.status === 'RUNNING' ? 'Running' : 'Queued'}
                </span>
              </div>
              <p className="mt-0.5 text-sm text-stone-600">{jobLabel(job.type)}{job.attempts > 1 && ` · Attempt ${job.attempts}`}</p>
              <p className="mt-2 text-xs leading-relaxed text-stone-600">{job.checkpoint}{job.checkpointAt && ` · ${ageAt(job.checkpointAt, generatedAt)}`}</p>
              <p className="text-xs leading-relaxed text-stone-500">
                {job.status === 'RUNNING' && job.startedAt ? `Started ${ageAt(job.startedAt, generatedAt).toLowerCase()}` : `Queued ${ageAt(job.queuedAt, generatedAt).toLowerCase()}`}
                {job.heartbeatAt && ` · Last heartbeat ${ageAt(job.heartbeatAt, generatedAt).toLowerCase()}`}
              </p>
            </Link>
          </li>
        ))}
      </ul>
      {jobs.length > 3 && (
        <button type="button" className={`${pad} min-h-11 text-sm font-medium underline`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show fewer' : `Show ${jobs.length - 3} more jobs`}
        </button>
      )}
      {jobs.length < queue.running + queue.queued && <Link className={`${pad} block border-t border-stone-100 py-3 text-sm underline`} to="/making">See all productions</Link>}
    </section>
  );
}

function Incident({ alert }: { alert: StudioAlert }) {
  const href = incidentHref(alert);
  const detail = (
    <>
      <span className={`text-xs font-semibold ${alert.severity === 'critical' ? 'text-red-700' : alert.severity === 'warning' ? 'text-amber-800' : 'text-emerald-800'}`}>
        {incidentLabels[alert.kind]}
      </span>
      <p className="mt-1 flex items-center justify-between gap-2 text-sm leading-snug wrap-anywhere text-stone-700">
        {alert.message}
        {href && (
          <svg aria-hidden width="16" height="16" className="shrink-0 text-stone-500" viewBox="0 0 16 16" fill="none">
            <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </p>
    </>
  );
  const link = `${pad} block py-3 hover:bg-stone-50`;
  if (!href) return <li className={`${pad} py-3`}>{detail}</li>;
  return <li>{href.startsWith('#') ? <a className={link} href={href}>{detail}</a> : <Link className={link} to={href}>{detail}</Link>}</li>;
}

function Alerts({ data }: { data: StudioOperationsView }) {
  const [all, setAll] = useState(false);
  const visible = all ? data.alerts : data.alerts.slice(0, 4);
  return (
    <section className={panel} aria-labelledby="alerts">
      <div className={`${pad} flex items-center justify-between gap-2 pt-5`}>
        <h2 id="alerts" className={heading}>Alerts</h2>
        <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-semibold tabular-nums">{data.alerts.length}</span>
      </div>
      {!visible.length && <p className={`${pad} py-4 text-sm text-stone-600`}>Nothing needs your attention right now.</p>}
      <ul className="divide-y divide-stone-100">
        {visible.map((alert) => <Incident key={alert.id} alert={alert} />)}
      </ul>
      {data.alerts.length > 4 && <button type="button" aria-expanded={all} className={`${pad} min-h-11 text-sm font-medium underline`} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `View all ${data.alerts.length} alerts`}</button>}
      <div className={`${pad} border-t border-stone-100 bg-stone-50/70 py-4`}><DeviceAlerts data={data} /></div>
    </section>
  );
}

function SpendBar({ row, total }: { row: StudioSpend; total: number }) {
  const actual = spendPercent(row.actualUsd, total);
  return (
    <svg className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-stone-100" viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden>
      <rect height="1" width={actual} className="fill-emerald-700" />
      <rect height="1" x={actual} width={spendPercent(row.estimatedUsd, total)} className="fill-sky-400" />
    </svg>
  );
}

function CostSplit({ row }: { row: StudioSpend }) {
  return (
    <span className="inline-flex flex-wrap gap-x-3 gap-y-1 text-xs text-stone-600 tabular-nums">
      <span><span aria-hidden className="mr-1 inline-block size-2 rounded-sm bg-emerald-700" />Reported {withLocal(dollars(row.actualUsd), row.actualUsd)}</span>
      <span><span aria-hidden className="mr-1 inline-block size-2 rounded-sm bg-sky-400" />Estimated {withLocal(dollars(row.estimatedUsd), row.estimatedUsd)}</span>
    </span>
  );
}

const groups = { byProvider: 'Provider', byStage: 'Stage', byProject: 'Project' };

function SpendDetail({ row, total, group }: { row: StudioSpendRow; total: number; group: keyof typeof groups }) {
  const href = group === 'byProject' && row.key && row.key !== 'other' ? `/projects/${encodeURIComponent(row.key)}` : null;
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold wrap-anywhere">{href ? <Link to={href} className="underline underline-offset-2">{row.label}</Link> : row.label}</p>
          <p className="mt-1 text-xs text-stone-500">{plural(row.calls, 'call')}{row.failedCalls > 0 && ` · ${row.failedCalls} failed`}{row.unpricedCalls > 0 && ` · ${row.unpricedCalls} unpriced`}</p>
        </div>
        <div className="max-w-[48%] text-right"><Money amount={row.spentUsd} /></div>
      </div>
      <SpendBar row={row} total={total} />
      <div className="mt-1"><CostSplit row={row} /></div>
    </li>
  );
}

function Costs({ data }: { data: StudioOperationsView }) {
  const [group, setGroup] = useState<keyof typeof groups>('byProvider');
  const [more, setMore] = useState(false);
  const rows = data[group];
  const { totals, costPerApprovedMinuteUsd } = data;
  return (
    <section id="costs" aria-labelledby="spending" className={`${panel} ${pad} py-5`}>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h2 id="spending" className={heading}>Production costs</h2>
        <p className="text-xs font-medium text-stone-500" title={`Since ${formatDate(data.since)}`}>Last 30 days · USD</p>
      </div>
      <div className="mt-4 grid gap-5 border-b border-stone-200 pb-5 sm:grid-cols-2">
        <div className="min-w-0">
          <p className="mb-1 text-sm text-stone-600">Provider spend</p>
          <Money amount={totals.spentUsd} large />
          <SpendBar row={totals} total={totals.spentUsd} />
          <div className="mt-2"><CostSplit row={totals} /></div>
          <p className="mt-1 text-xs leading-relaxed text-stone-500">{plural(totals.calls, 'call')} · {totals.unpricedCalls} unpriced · {totals.pendingCalls} pending</p>
        </div>
        <div className="min-w-0 border-t border-stone-100 pt-4 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-5">
          <p className="mb-1 text-sm text-stone-600">Cost per approved minute</p>
          {costPerApprovedMinuteUsd === null ? <p className="text-sm font-medium">{data.approvedMinutes > 0 ? `Costs incomplete for ${data.approvedMinutes.toFixed(1)} approved minutes` : 'No approved runtime yet'}</p> : (
            <>
              <Money amount={costPerApprovedMinuteUsd} large />
              <p className="mt-2 text-xs leading-relaxed text-stone-600">{plural(data.approvedEpisodes, 'episode')} · {data.approvedMinutes.toFixed(1)} min · {withLocal(dollars(data.approvedUsd), data.approvedUsd)} total</p>
            </>
          )}
          <p className="mt-1 text-xs leading-relaxed text-stone-500">Uses recorded provider costs across each approved episode’s full run, including earlier work and retries.</p>
        </div>
      </div>
      <div className="grid gap-4 py-4 sm:grid-cols-2">
        <div>
          <p className="text-sm font-medium">{plural(data.retryAttempts, 'retry attempt')} across {plural(data.retriedJobs, 'job')}</p>
          <p className="mt-1 text-xs text-stone-600">{plural(data.failedJobs, 'failed job')}</p>
        </div>
        <div>
          <p className="text-sm font-medium">{plural(totals.failedCalls, 'failed call')} · {withLocal(dollars(totals.failedUsd), totals.failedUsd)}</p>
          <p className="mt-1 text-xs text-stone-600">Recorded charges are already included in spend.</p>
        </div>
      </div>
      <div role="group" aria-label="Group spend by" className="flex rounded-xl bg-stone-100 p-1">
        {(Object.keys(groups) as (keyof typeof groups)[]).map((key) => (
          <button key={key} type="button" aria-pressed={group === key} onClick={() => { setGroup(key); setMore(false); }} className={`min-h-11 flex-1 rounded-lg text-sm font-medium ${group === key ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600 hover:text-stone-900'}`}>{groups[key]}</button>
        ))}
      </div>
      {!rows.length && <p className="py-4 text-sm text-stone-600">No provider calls recorded for this period.</p>}
      <ul className="divide-y divide-stone-100">
        {(more ? rows : rows.slice(0, 6)).map((row) => <SpendDetail key={row.key ?? 'unassigned'} row={row} total={totals.spentUsd} group={group} />)}
      </ul>
      {rows.length > 6 && <button type="button" className="min-h-11 text-sm font-medium underline" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show all ${rows.length} rows`}</button>}
      <p className="border-t border-stone-100 pt-4 text-xs leading-relaxed text-stone-500">Bars show each group’s share of recorded spend. Unpriced calls and mock activity add nothing to the total. <Link to="/money" className="font-medium underline">See production budgets</Link></p>
    </section>
  );
}

function downloadReport(data: StudioOperationsView) {
  const { filename, json } = episodeReportFile(data);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function EpisodeReport({ episode }: { episode: StudioEpisodeReport }) {
  const status = episode.status === 'QA' ? 'Quality review' : episode.status.charAt(0) + episode.status.slice(1).toLowerCase().replaceAll('_', ' ');
  return (
    <details className="group">
      <summary className="cursor-pointer list-none py-4 [&::-webkit-details-marker]:hidden">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold wrap-anywhere">{episode.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-stone-600">
              {status} · {episode.totalStories > 0 && `${episode.renderedStories} of ${episode.totalStories} stories rendered · `}{reportTime(episode.elapsedMs)} elapsed
            </p>
          </div>
          <div className="max-w-[44%] shrink-0 text-right"><Money amount={episode.spentUsd} /></div>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-xs">
          <span className={episode.retryAttempts || episode.failedJobs ? 'font-medium text-amber-800' : 'text-stone-500'}>
            {plural(episode.retryAttempts, 'retry attempt')} · {plural(episode.failedJobs, 'failed job')}
          </span>
          <span className="font-medium text-stone-700 underline underline-offset-2">
            <span className="group-open:hidden">Show breakdown</span><span className="hidden group-open:inline">Hide breakdown</span>
          </span>
        </div>
      </summary>
      <div className="space-y-3 pb-4 text-xs leading-relaxed text-stone-600">
        <div className="rounded-xl bg-stone-50 p-3">
          <p>Started {formatDate(episode.createdAt)} · Budget {withLocal(dollars(episode.capUsd), episode.capUsd)}</p>
          <p className="mt-1 font-medium text-stone-800">
            {episode.lastRecovery ? `${episode.lastRecovery}${episode.lastRecoveryAt ? ' · ' + formatDate(episode.lastRecoveryAt) : ''}` : 'No recovery recorded'}
          </p>
          <div className="mt-2"><CostSplit row={episode} /></div>
          <p className="mt-1">{plural(episode.calls, 'provider call')} · {episode.unpricedCalls} unpriced · {episode.pendingCalls} pending</p>
          <p>{plural(episode.failedCalls, 'failed call')} · {withLocal(dollars(episode.failedUsd), episode.failedUsd)} included in spend</p>
        </div>
        {episode.stages.length > 0 && (
          <>
            <ul className="divide-y divide-stone-100">
              {episode.stages.map((stage) => (
                <li key={stage.label} className="flex items-start justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-semibold wrap-anywhere text-stone-900">{stage.label} · {reportTime(stage.elapsedMs)}</p>
                    <p>{plural(stage.jobCount, 'job')} · {plural(stage.retryAttempts, 'retry attempt')} · {stage.failedJobs} failed</p>
                  </div>
                  <div className="max-w-[45%] shrink-0 text-right"><Money amount={stage.spentUsd} /></div>
                </li>
              ))}
            </ul>
            <p>Elapsed time includes waiting. Stage times use the latest recorded attempt per job. Jobs can overlap.</p>
          </>
        )}
        <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-stone-900 underline" to={`/episodes/${encodeURIComponent(episode.id)}`}>Open episode</Link>
      </div>
    </details>
  );
}

function RecentEpisodes({ data }: { data: StudioOperationsView }) {
  const reports = data.recentEpisodes ?? [];
  return (
    <section className={`${panel} ${pad}`} aria-labelledby="episode-reports">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 py-4">
        <div>
          <h2 className={heading} id="episode-reports">Episode reports</h2>
          <p className="mt-1 text-xs text-stone-600">Up to three recent episodes · Lifetime provider costs in USD</p>
        </div>
        {reports.length > 0 && <button type="button" onClick={() => downloadReport(data)} className={`${secondary} min-h-11`}>Download JSON</button>}
      </div>
      {reports.length === 0 && <p className="py-4 text-sm text-stone-600">Your first episode report will appear here when production starts.</p>}
      <div className="divide-y divide-stone-100">
        {reports.map((episode) => <EpisodeReport key={episode.id} episode={episode} />)}
      </div>
    </section>
  );
}

export function OperationsPage() {
  const { mode, workspace, user } = useStudioSession();
  const query = useStudioOperations();
  const inaccessible = mode === 'accounts' && user?.role !== 'OWNER' && user?.role !== 'PRODUCER';
  if (inaccessible) return <p>Only owners and producers can view operations.</p>;
  const data = query.error instanceof ApiError && [401, 403].includes(query.error.status) ? undefined : query.data;
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Operations</h1>
          <p className="mt-1 text-xs wrap-anywhere text-stone-600">{workspace.name}{data && ` · Updated ${formatDate(data.generatedAt)}`}</p>
        </div>
        <button type="button" disabled={query.isFetching} className={`${secondary} min-h-11`} onClick={() => void query.refetch()}>{query.isFetching ? 'Updating…' : 'Refresh'}</button>
      </header>
      {query.isPending && <p role="status" className="py-6 text-sm text-stone-600">Checking the production queue and costs…</p>}
      {query.isError && <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">Could not refresh operations. {data ? 'Showing the last successful update.' : 'Try refreshing again.'}</p>}
      {data && (
        <>
          <div className="grid items-start gap-4 lg:grid-cols-[1.25fr_1fr]">
            <Queue data={data} />
            <Alerts data={data} />
          </div>
          <RecentEpisodes data={data} />
          <Costs data={data} />
        </>
      )}
    </div>
  );
}
