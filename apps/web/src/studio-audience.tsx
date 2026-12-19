import { AudienceRegistration } from './studio-audience-registration.tsx';
import {
  advanceAudienceBook, analyseAudience, audienceAges, audienceCsvTemplate, audienceDemo, audienceSummary, audienceTemplate,
  exportAudienceCsv, importAudienceCsv, maxAudienceBytes, maxAudienceCsvBytes, parseAudienceJson,
  retentionAtMs, retentionReport, type AudienceAge, type AudienceBook, type AudienceFormat,
  type AudienceReport, type RetentionPoint,
} from '@docengine/core';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { primary, secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { orderCard, orderField } from './studio-orders.ts';
import { ChannelLearningPanel } from './studio-channel-learning.tsx';

const title = 'text-base font-semibold tracking-tight';
const hint = 'text-xs leading-relaxed text-stone-600';
const action = secondary + ' min-h-11';
const muted = 'rounded-xl bg-stone-100 px-3 py-2 text-sm text-stone-700';
const percent = (bps: number | null) => bps === null ? '—' : (bps / 100).toFixed(1) + '%';
const delta = (bps: number | null) => bps === null ? '—' : (bps > 0 ? '+' : '') + (bps / 100).toFixed(1) + ' pp';
const count = (n: number | null) => n === null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 1 });
const clock = (ms: number | null) => {
  if (ms === null) return '—';
  const s = Math.floor(ms / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

export function StudioAudience() {
  const { mode, user, workspace } = useStudioSession();
  if (mode !== 'accounts' || user?.role !== 'OWNER') return null;
  return <Audience key={workspace.id + ':' + user.id} />;
}

function Switch<T extends string>({ label, value, choices, change }: {
  label: string; value: T; choices: readonly T[]; change: (next: T) => void;
}) {
  return <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-xl bg-stone-200/70 p-1">
    {choices.map(choice => <button type="button" key={choice} aria-pressed={choice === value}
      className={'min-h-11 grow rounded-lg px-2 text-sm font-medium ' +
        (choice === value ? 'bg-white text-stone-950 shadow-sm' : 'text-stone-600 hover:text-stone-900')}
      onClick={() => change(choice)}>{choice}</button>)}
  </div>;
}

function Figures({ items }: { items: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-3 tabular-nums sm:grid-cols-4">
    {items.map(([label, figure]) => <div key={label} className="min-w-0">
      <dt className="text-xs leading-relaxed opacity-80">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tracking-tight sm:text-xl">{figure}</dd>
    </div>)}
  </dl>;
}

function download(filename: string, content: string, mime = 'application/json') {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  link.download = filename;
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}


type Row = AudienceReport['rows'][number];
type Curve = ReturnType<typeof retentionReport>;
const ageLabel = (age: AudienceAge) => age < 168 ? age + (age === 1 ? ' hour' : ' hours') : age / 24 + ' days';
const money = (cents: number | null) => cents === null ? '—' :
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const segmentName = {
  cold: 'Cold open', intro: 'Intro', story: 'Story', bridge: 'Transition', conclusion: 'Conclusion', scene: 'Scene',
};

// A missing interval breaks both the line and the fill. Do not force the first
// observation to 100%, or truncate repeat views above the usual 100% mark.
export function audienceTrace(points: readonly RetentionPoint[], durationMs: number, maxGapMs: number) {
  const peak = points.reduce((max, point) => Math.max(max, point.depthBps), 10000);
  const ceiling = Math.ceil(peak / 2000) * 2000;
  const strokes: string[] = [];
  const fills: string[] = [];
  let part = '';
  let x0 = '';
  points.forEach(({ atMs, depthBps }, i) => {
    const x = (1000 * atMs / durationMs).toFixed(3);
    const y = (200 * (1 - depthBps / ceiling)).toFixed(3);
    if (!part) x0 = x;
    part += (part ? 'L' : 'M') + x + ' ' + y;
    const next = points[i + 1];
    if (!next || next.atMs - atMs > maxGapMs) {
      strokes.push(part + 'l0 0');
      fills.push(part + 'V200H' + x0 + 'Z');
      part = '';
    }
  });
  return { ceiling, line: strokes.join(''), fill: fills.join('') };
}

function Graph({ row, curve, position, move }: {
  row: Row; curve: Curve; position: number; move: (t: number) => void;
}) {
  const gradient = useId();
  const end = row.video.durationMs;
  const points = row.snapshot.retention;
  const { ceiling, fill, line } = useMemo(() => audienceTrace(points, end, curve.maxGapMs), [points, end, curve.maxGapMs]);
  const current = retentionAtMs(points, position, curve.maxGapMs);
  const left = (ms: number) => (ms * 100 / end) + '%';
  const here = curve.segments.find(s => position >= s.startMs &&
    (position < s.startMs + s.durationMs || (position === end && s.startMs + s.durationMs === end)));
  const reading = current ? (current.estimated ? '≈ ' : '') + percent(current.bps) : 'No data';
  return <div className="min-w-0 space-y-3 text-white">
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <span className="max-w-full font-medium">{here?.title ?? row.video.title}</span>
      <span className="shrink-0 rounded-lg bg-slate-800 px-2 py-1 font-semibold tabular-nums text-teal-200">
        {clock(position)} · {reading}
      </span>
    </div>
    <div className="relative mt-6 mb-9 ml-10 mr-2 h-44 rounded-sm tabular-nums focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-teal-300 sm:h-56">
      {[0, 1, 2, 3, 4].map(i => <div key={i} className="absolute inset-x-0 h-px bg-slate-700" style={{ bottom: i * 25 + '%' }}>
        <span className="absolute right-full mr-2 -translate-y-1/2 text-[11px] text-slate-300">{ceiling * i / 400}%</span>
      </div>)}
      {curve.segments.filter(s => s.kind === 'story').map(s =>
        <div key={s.id} style={{ left: left(s.startMs) }} className="absolute inset-y-0 border-l border-dashed border-white/20" />)}
      {here && <div className="absolute inset-y-0 bg-teal-200/10" style={{ left: left(here.startMs), width: left(here.durationMs) }} />}
      <svg className="absolute size-full overflow-visible" viewBox="0 0 1000 200" preserveAspectRatio="none"
        role="img" aria-label={'Retention across ' + clock(end) + ' of playback. ' + count(points.length) + ' measured samples.'}>
        <defs><linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.40" />
          <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0.04" />
        </linearGradient></defs>
        <path d={fill} fill={'url(#' + gradient + ')'} />
        <path d={line} fill="none" stroke="#5eead4" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
          vectorEffect="non-scaling-stroke" />
      </svg>
      {curve.moments.slice(0, 5).map((m, i) => {
        const read = retentionAtMs(points, m.endMs, curve.maxGapMs);
        return read && <div key={i} className={'absolute size-2.5 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-slate-900 ' +
          (m.kind === 'dip' ? 'bg-amber-300' : 'bg-violet-300')} style={{ left: left(m.endMs), bottom: 100 * read.bps / ceiling + '%' }} />;
      })}
      <div className="absolute inset-y-0 w-px bg-white/80" style={{ left: left(position) }}>
        {current && <span className="absolute size-3 -translate-x-1/2 translate-y-1/2 rounded-full border-2 border-white bg-teal-600"
          style={{ bottom: 100 * current.bps / ceiling + '%' }} />}
      </div>
      <div className="absolute inset-x-0 top-full mt-2 flex justify-between text-xs text-slate-300">
        {[0, 1, 2, 3].map(i => <span key={i}>{clock(end * i / 3)}</span>)}
      </div>
      <input type="range" min={0} max={end} step={1} value={position} aria-label="Playback position"
        aria-valuetext={clock(position) + ', ' + reading + (here ? ', ' + here.title : '')}
        className="absolute inset-0 size-full cursor-crosshair opacity-0"
        onChange={e => move(e.currentTarget.valueAsNumber)}
        onKeyDown={e => {
          if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          const sign = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : -1;
          move(Math.min(end, Math.max(0, position + sign * (e.shiftKey ? 10_000 : 1000))));
        }} />
    </div>
    <p className="text-xs leading-relaxed text-slate-300">Drag across the chart or use the arrow keys. Approximate readings use nearby samples.
      {' '}Gaps show missing coverage. Repeat viewing can take retention above 100%.</p>
  </div>;
}

export function AudienceRetention({ row }: { row: Row }) {
  const curve = useMemo(() => retentionReport(row.video, row.snapshot), [row]);
  const [position, move] = useState(() =>
    curve.hold30Bps !== null ? 30_000 : row.snapshot.retention[0]?.atMs ?? 0);
  const chart = useRef<HTMLDivElement>(null);
  function jump(ms: number) {
    move(ms);
    chart.current?.scrollIntoView({ block: 'center' });
    chart.current?.querySelector('input')?.focus({ preventScroll: true });
  }
  if (!row.snapshot.retention.length) return <p className={muted}>This upload has no retention samples at the selected age.
    Import the curve for this snapshot or choose another upload.</p>;
  return <>
    <section className="space-y-4 rounded-2xl bg-slate-900 p-4 text-white sm:p-6">
      <h2 className={title}>Audience retention</h2>
      <Figures items={[
        ['At 30 seconds', (curve.hold30Estimated ? '≈ ' : '') + percent(curve.hold30Bps)],
        ['Curve coverage', percent(curve.coverageBps)],
        ['Average view', clock(row.metrics.averageViewSeconds === null ? null : row.metrics.averageViewSeconds * 1000)],
        ['Views', count(row.metrics.views)],
      ]} />
      <div ref={chart} className="border-t border-slate-700 pt-3">
        <Graph row={row} curve={curve} position={position} move={move} />
      </div>
    </section>
    <Warnings items={curve.warnings} />
    <div className="grid items-start gap-4 md:grid-cols-5">
      <section className={orderCard + ' md:col-span-2'}>
        <h2 className={title}>Moments to review</h2>
        <p className={hint}>Select a change to locate it. Differences are in percentage points (pp). A change across a boundary cannot be attributed to one scene. The curve cannot establish a cause.</p>
        {!curve.moments.length && <p className={muted}>No clear dips or spikes in the available samples.</p>}
        <div className="space-y-2">
          {curve.moments.slice(0, 5).map((m, i) => {
            const label = curve.segments.filter(s => m.segmentIds.includes(s.id)).map(s => s.title).join(' → ');
            const dip = m.kind === 'dip';
            return <button type="button" key={i} onClick={() => jump(m.endMs)}
              className="block w-full rounded-xl bg-stone-50 px-3 py-2 text-left hover:bg-stone-100">
              <span className="flex flex-wrap items-center justify-between gap-2 font-medium">
                <span className="tabular-nums">{clock(m.startMs)} – {clock(m.endMs)}</span>
                <span className={'rounded-md px-1.5 py-1 text-xs font-semibold ' + (dip ? 'bg-amber-100 text-amber-900' : 'bg-violet-100 text-violet-900')}>
                  {dip ? 'Dip' : 'Spike'} {delta(m.deltaBps)}
                </span>
              </span>
              {label && <span className="mt-1 block text-xs text-stone-600">{label}</span>}
            </button>;
          })}
        </div>
      </section>
      <section className={orderCard + ' md:col-span-3'}>
        <h2 className={title}>Playback timeline</h2>
        <p className={hint}>Select a segment to inspect its start. Boundary rates may be interpolated. Averages need 80% coverage. A dash means insufficient data.</p>
        {!curve.segments.length && <p className={muted}>No segment timing was supplied.</p>}
        <div className="divide-y divide-stone-100">
          {curve.segments.map(s => {
            const active = s.startMs <= position && (s.startMs + s.durationMs > position ||
              position === row.video.durationMs && s.startMs + s.durationMs === position);
            return <button key={s.id} type="button" onClick={() => jump(s.startMs)}
              aria-current={active ? 'time' : undefined}
              className={'block w-full rounded-lg p-2 text-left hover:bg-stone-100 ' + (active ? 'bg-teal-50' : '')}>
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-medium">{s.title}</span>
                <span className="font-semibold tabular-nums">{percent(s.averageBps)}</span>
              </span>
              <span className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-stone-600">
                <span>{clock(s.startMs)} · {segmentName[s.kind]} · {count(s.samples)} samples</span>
                <span className="tabular-nums">{percent(s.entryBps)} → {percent(s.exitBps)} · {delta(s.deltaBps)}</span>
              </span>
              <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-stone-200">
                {s.averageBps !== null && <span style={{ width: Math.min(100, s.averageBps / 100) + '%' }}
                  className="block h-full rounded-full bg-teal-600" />}
              </span>
            </button>;
          })}
        </div>
      </section>
    </div>
  </>;
}

function Warnings({ items }: { items: string[] }) {
  return items.length ? <ul className="space-y-2">{items.map((item, i) =>
    <li key={i} className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950">{item}</li>)}</ul> : null;
}


function utc(iso: string) {
  return new Date(iso).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

export function AudienceOverview({ report, book, inspect }: {
  report: AudienceReport; book: AudienceBook; inspect: (id: string) => void;
}) {
  const [sort, setSort] = useState<'Views' | 'Viewed' | 'Newest'>('Views');
  const [page, setPage] = useState(0);
  const { rows, metrics: m, format, reminders, missing, upcoming, ageHours } = report;
  const short = format === 'short';
  const names = new Map(book.videos.map(v => [v.id, v.title]));
  const ranked = sort === 'Views' ? rows : [...rows].sort((a, b) => sort === 'Viewed'
    ? (b.metrics.averageViewedBps ?? -1) - (a.metrics.averageViewedBps ?? -1)
    : Date.parse(b.video.publishedAt) - Date.parse(a.video.publishedAt));
  const perPage = 8;
  const last = Math.ceil(ranked.length / perPage) - 1;
  return <>
    {m.uploads > 0 && <section className="space-y-4 rounded-2xl bg-slate-900 p-4 text-white sm:p-6">
      <h2 className="flex flex-wrap items-center justify-between gap-2">
        <span className={title}>First {ageLabel(ageHours)}</span>
        <span className="rounded-md bg-teal-900 px-2 py-1 text-xs font-semibold text-teal-100">
          {m.uploads} of {m.uploads + reminders.length} {short ? 'Shorts' : 'episodes'}
        </span>
      </h2>
      <Figures items={[
        ['Views', count(m.views)], ['Watch hours', count(m.watchHours)],
        ['Average view', clock(m.averageViewSeconds === null ? null : m.averageViewSeconds * 1000)],
        ['Average viewed', percent(m.averageViewedBps)],
      ]} />
      <div className="border-t border-slate-700 pt-4 text-teal-100">
        <Figures items={[
          ...(short ? [['Engaged views', count(m.engagedViews)], ['Episode link CTR', percent(m.linkedCtrBps)]] as [string, string][] :
            [['Impressions', count(m.impressions)], ['Impression CTR', percent(m.ctrBps)]] as [string, string][]),
          ['Net subscribers', count(m.subscribers)], ['Per 1,000 views', count(m.subscribersPerThousand)],
        ]} />
      </div>
      <p className="text-xs leading-relaxed text-slate-300">
        {short ? 'Average duration uses engaged views. Link CTR counts recorded clicks per link shown.' :
          'Click-through rate (CTR) is weighted by impressions. Average duration is weighted by views.'} A dash means unavailable.
      </p>
    </section>}
    <Warnings items={report.warnings} />
    {short && m.uploads > 0 && <section className={orderCard}>
      <h2 className={title}>Shorts to episodes</h2>
      <Figures items={[
        ['Links shown', count(m.linkShown)], ['Clicks', count(m.linkedClicks)],
        ['Link CTR', percent(m.linkedCtrBps)], ['With link data', m.coverage.links + ' / ' + m.uploads],
      ]} />
      <p className={hint}>An episode link click shows interest. It cannot establish a completed view or a new subscriber.</p>
    </section>}
    {m.uploads > 0 && <section className={orderCard}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={title}>Compare uploads</h2>
        <Switch choices={['Views', 'Viewed', 'Newest'] as const} label="Sort uploads" value={sort} change={s => { setPage(0); setSort(s); }} />
      </div>
      <p className={hint}>Bars show views relative to the most viewed upload at the same age. Choose Viewed to rank by average percentage viewed.</p>
      <div className="divide-y divide-stone-200">
        {ranked.slice(page * perPage, (page + 1) * perPage).map(({ video, metrics, focus, detail }, i) =>
          <article key={video.id} className="space-y-3 py-4">
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-semibold">
                <span className="mr-1 text-stone-500">{page * perPage + i + 1}.</span>{video.title}
              </h3>
              <span className="shrink-0 text-xs tabular-nums text-stone-500">{clock(video.durationMs)}</span>
            </div>
            <div className="h-1.5 rounded-full bg-stone-100" aria-hidden>
              <div className="h-full rounded-full bg-teal-600" style={{ width: 100 * metrics.views / Math.max(1, rows[0]!.metrics.views) + '%' }} />
            </div>
            <Figures items={[
              ['Views', count(metrics.views)], ['Viewed', percent(metrics.averageViewedBps)],
              short ? ['Episode clicks', count(metrics.linkedClicks)] : ['Impression CTR', percent(metrics.ctrBps)],
              ['Watch hours', count(metrics.watchHours)],
            ]} />
            {video.parentId && <p className={hint}>Linked episode · {names.get(video.parentId)}</p>}
            <p className="text-sm leading-relaxed text-stone-600"><strong className="text-stone-900">{focus}.</strong> {detail}</p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={hint}>{utc(video.publishedAt)}</span>
              <button type="button" className={action} onClick={() => inspect(video.id)}
                aria-label={'View retention for ' + video.title}>View retention →</button>
            </div>
          </article>)}
      </div>
      {last > 0 && <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={action} disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
        <span className={hint}>{page + 1} of {last + 1}</span>
        <button type="button" className={action} disabled={page === last} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </section>}
    {m.uploads > 0 && <section className={orderCard}>
      <h2 className={title}>Production efficiency</h2>
      <Figures items={[
        ['Recorded cost', money(m.spendCents)], ['Cost per watch hour', money(m.costPerWatchHourCents)],
        ['Costs recorded', m.coverage.spend + ' / ' + m.uploads], ['Matched watch time', m.coverage.cost + ' / ' + m.uploads],
      ]} />
      <p className={hint}>USD. Cost per watch hour uses only uploads with both measures available through the selected age.</p>
    </section>}
    {reminders.length > 0 && <details className={orderCard} open={!m.uploads}>
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Snapshot reminders · {missing} due · {upcoming} upcoming</summary>
      <p className={hint}>As of {utc(book.asOf)}. Add these exact snapshots through CSV. Later totals cannot fill earlier gaps.</p>
      <ul className="divide-y divide-stone-100">
        {reminders.map(r => <li key={r.videoId} className="flex flex-wrap items-baseline justify-between gap-2 py-3">
          <span className="font-medium">{r.title}</span>
          <span className={r.status === 'due' ? 'text-sm text-amber-900' : hint}>{r.status === 'due' ? 'Due' : 'Upcoming'} · {utc(r.dueAt)}</span>
        </li>)}
      </ul>
    </details>}
  </>;
}

function UploadDetails({ report, selected, change, setAge, book }: {
  book: AudienceBook;
  report: AudienceReport; selected: string; change: (id: string) => void; setAge: (age: AudienceAge) => void;
}) {
  const row = report.rows.find(r => r.video.id === selected) ?? report.rows.find(r => r.snapshot.retention.length) ?? report.rows[0];
  if (!row) {
    const ages = new Set(book.videos.filter(v => v.format === report.format).flatMap(v => v.snapshots.map(s => s.ageHours)));
    return <div className={orderCard}>
      <p>No uploads at this age yet. {ages.size ? 'Choose an available snapshot.' : 'Register an upload and add a snapshot to inspect retention.'}</p>
      <div className="flex flex-wrap gap-2">
        {audienceAges.filter(age => ages.has(age)).map(age => <button key={age} type="button"
          className={action} onClick={() => setAge(age)}>{ageLabel(age)}</button>)}
      </div>
    </div>;
  }
  const points = row.video.snapshots;
  const max = Math.max(1, ...points.map(p => p.views));
  return <>
    <label className="block font-medium">Upload
      <select className={orderField} value={row.video.id} onChange={e => change(e.currentTarget.value)}>
        {report.rows.map(({ video: v }) => <option key={v.id} value={v.id}>{v.title} · {v.id}</option>)}
      </select>
    </label>
    <AudienceRetention key={row.video.id + '/' + report.ageHours} row={row} />
    <section className={orderCard}>
      <h2 className={title}>Cumulative views</h2>
      <p className={hint}>Choose a recorded age to inspect the corresponding retention curve. Snapshots overlap and should never be added together.</p>
      <div className="space-y-1">
        {audienceAges.map(age => {
          const point = points.find(p => p.ageHours === age);
          return <button type="button" key={age} disabled={!point}
            aria-pressed={age === report.ageHours} onClick={() => { change(row.video.id); setAge(age); }}
            className={'flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-xs tabular-nums hover:bg-stone-100 disabled:text-stone-500 ' +
              (age === report.ageHours ? 'bg-teal-50 font-semibold' : '')}>
            <span className="w-14 shrink-0">{ageLabel(age)}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-stone-200">
              <span className="block h-full rounded-full bg-teal-600" style={{ width: 100 * (point?.views ?? 0) / max + '%' }} />
            </span>
            <span className="w-24 shrink-0 text-right">{count(point?.views ?? null)}</span>
          </button>;
        })}
      </div>
    </section>
  </>;
}


type LocalFile = Pick<File, 'size' | 'arrayBuffer'>;
export async function audienceFile(file: LocalFile, current?: AudienceBook, asOf?: string) {
  const limit = current ? maxAudienceCsvBytes : maxAudienceBytes;
  if (!file.size || file.size > limit) throw new Error('Choose a nonempty file up to ' + limit / 1_048_576 + ' MiB.');
  let contents: string;
  try {
    const bytes = await file.arrayBuffer();
    if (file.size !== bytes.byteLength) throw new Error();
    contents = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Could not read this UTF-8 file. Choose a complete local copy.');
  }
  return current ? importAudienceCsv(current, contents, asOf) : parseAudienceJson(contents);
}

// A workbook containing just Shorts or only an early snapshot should open
// directly on measured results. Never silently substitute an age in the report.
export function audienceInitial(book: AudienceBook) {
  for (const format of ['episode', 'short'] as const) {
    const ages = new Set(book.videos.filter(v => v.format === format).flatMap(v => v.snapshots.map(s => s.ageHours)));
    const age = ([168, 24, 72, 672, 720, 1] as const).find(n => ages.has(n));
    if (age) return { format, age };
  }
  return { format: book.videos[0]?.format ?? 'episode', age: 168 as AudienceAge };
}

// Follow a single newly registered upload or observation, preserving the
// current lens on bulk imports unless this is the first available snapshot.
export function audienceAdded(before: AudienceBook, next: AudienceBook) {
  if (next.videos.length > before.videos.length) {
    const video = next.videos.at(-1)!;
    return { format: video.format, id: video.id, age: undefined };
  }
  const changed = next.videos.flatMap((v, i) => {
    const existing = before.videos[i]?.snapshots ?? [];
    return v.snapshots.filter(s => !existing.some(o => s.ageHours === o.ageHours))
      .map(s => ({ format: v.format, id: v.id, age: s.ageHours }));
  });
  if (changed.length === 1) return changed[0];
  if (changed.length && !before.videos.some(v => v.snapshots.length)) return { ...audienceInitial(next), id: '' };
  return undefined;
}

const tabs = ['Overview', 'Retention', 'Learning'] as const;
function Audience() {
  const [book, setBook] = useState(audienceDemo);
  const [revision, bump] = useState(0);
  const [page, select] = useState<typeof tabs[number]>('Overview');
  const [format, change] = useState<AudienceFormat>(() => audienceInitial(book).format);
  const [age, setAge] = useState<AudienceAge>(() => audienceInitial(book).age);
  const [selected, pick] = useState('');
  const [date, setDate] = useState(book.asOf);
  const [busy, working] = useState(false);
  const [error, setError] = useState('');
  const [notice, notify] = useState('');
  const [dirty, mark] = useState(false);
  const [pending, stage] = useState<AudienceBook | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const report = useMemo(() => analyseAudience(book, age, format), [book, age, format]);

  function update(next: AudienceBook) {
    if (next.source !== book.source || next.channelId !== book.channelId) {
      switchChannel(next, true);
      return;
    }
    const added = audienceAdded(book, next);
    if (added) {
      change(added.format);
      pick(added.id);
      if (added.age) setAge(added.age);
    }
    setBook(next);
    if (next.asOf !== book.asOf) setDate(next.asOf);
    mark(true);
    setError('');
    notify('');
  }
  function switchChannel(next: AudienceBook, modified = false) {
    const view = audienceInitial(next);
    bump(n => n + 1);
    setBook(next);
    setAge(view.age);
    setDate(next.asOf);
    change(view.format);
    pick('');
    select('Overview');
    mark(modified);
    stage(null);
    setError('');
    notify('Opened ' + next.channelId + ' in this tab.');
  }
  function replace(next: AudienceBook) {
    if (dirty || book.source === 'measured' || book.decisions.length) {
      setError('');
      notify('');
      stage(next);
    } else switchChannel(next);
  }
  function fail(err: unknown) {
    setError(err instanceof Error && err.constructor === Error ? err.message : 'Check the workbook format and try again.');
    notify('');
  }
  async function load(file: LocalFile, csv: boolean) {
    setError('');
    notify('');
    working(true);
    try {
      const next = await audienceFile(file, csv ? book : undefined, date.trim());
      if (!csv) return replace(next);
      update(next);
      bump(n => n + 1);
      notify('CSV imported. New observations are available in this tab.');
    } catch (err) { fail(err); }
    finally { working(false); }
  }
  function save() {
    download('audience.json', JSON.stringify(book));
    mark(false);
    notify('Workbook download requested. Keep this copy private.');
  }
  function csvFile(template: boolean) {
    try {
      download(template ? 'template.csv' : 'observations.csv',
        template ? audienceCsvTemplate(book) : exportAudienceCsv(book), 'text/csv;charset=utf-8');
      setError('');
    } catch (err) { fail(err); }
  }
  function input(csv: boolean) {
    const label = csv ? 'Import CSV' : 'Import workbook';
    return <label className={action + ' inline-flex cursor-pointer items-center focus-within:outline-2 focus-within:outline-teal-700'}>
      {label}
      <input type="file" accept={csv ? '.csv,text/csv' : '.json,application/json'} className="sr-only"
        aria-label={label} onChange={e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) void load(file, csv);
        }} />
    </label>;
  }
  const episode = format === 'episode';
  return <div className="mx-auto max-w-5xl space-y-4 text-sm text-stone-900 wrap-anywhere">
    <header className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link className="inline-flex min-h-11 items-center font-medium text-teal-800 underline underline-offset-4" to="/more">← More</Link>
        <span className={'rounded-md px-2 py-1 text-xs font-semibold ' + (book.source === 'demo'
          ? 'bg-amber-100 text-amber-950' : 'bg-teal-100 text-teal-900')}>{book.source === 'demo' ? 'Synthetic example' : 'Supplied measurements'}</span>
      </div>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audience insights</h1>
        <p className="mt-1 text-stone-600">{book.channelId} · {book.videos.length} uploads · {utc(book.asOf)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={primary + ' min-h-11'} disabled={busy} onClick={save}>Download workbook</button>
        <button type="button" className={action} disabled={busy || !!pending || !report.rows.length}
          onClick={() => download('audience-summary.json', JSON.stringify(audienceSummary(book, age, format), null, 2))}>Download summary</button>
      </div>
      <p className={hint}>Private to this tab. Download the workbook before leaving to keep uploads, snapshots and decisions.
        {' '}The summary covers the selected format and age.</p>
      {dirty && <p role="status" className="rounded-xl bg-amber-50 p-3 text-amber-950">Changes in this tab have not been downloaded.</p>}
      {notice && <p role="status" className={muted}>{notice}</p>}
      {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-rose-950">{error} The current workbook is unchanged.</p>}
      {busy && <p role="status">Checking the file…</p>}
      {pending && <div role="alert" className="space-y-3 rounded-xl bg-amber-50 p-3 text-amber-950">
        <p>Replace {book.channelId} with {pending.channelId}? The current workbook and its {book.decisions.length} decisions will leave this tab.
          {' '}Download it first to keep a copy.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={action} onClick={() => stage(null)}>Keep current workbook</button>
          <button type="button" className={primary + ' min-h-11'} onClick={() => switchChannel(pending)}>Replace workbook</button>
        </div>
      </div>}
    </header>
    <fieldset disabled={busy || !!pending} className="min-w-0 space-y-4">
      <legend className="sr-only">Channel files and analysis</legend>
      <details className="rounded-2xl border border-stone-200 bg-white px-4">
        <summary className="min-h-11 cursor-pointer py-3 font-medium">Import and export</summary>
        <div className="space-y-3 border-t border-stone-100 py-4">
          <div className="flex flex-wrap gap-2">
            {input(false)}
            <button type="button" className={action} onClick={() => download('blank.json', JSON.stringify(audienceTemplate()))}>Blank workbook</button>
            <button type="button" className={action} onClick={() => replace(audienceDemo())}>Refresh example</button>
          </div>
          <p className={hint}>Open a channel JSON workbook up to 16 MiB. Import replaces this tab’s data. The workbook contains titles, costs, fingerprints and private notes.</p>
          <h2 className={title}>Add observations</h2>
          <p className={hint}>Register uploads first. Download the CSV template and fill the rows for the age recorded.
            {' '}Add retention samples using atSeconds and retentionPercent. Keep identity columns intact.
            {' '}Only blanks can be filled. The CSV limit is 64 MiB.</p>
          <label className="block font-medium">Report through
            <input type="text" className={orderField} value={date} autoComplete="off" maxLength={48} onChange={e => setDate(e.currentTarget.value)} />
          </label>
          <p className={hint}>Enter an ISO timestamp with timezone. Apply it separately or import CSV to update it with the observations.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={action} disabled={date.trim() === book.asOf}
              onClick={() => { try { update(advanceAudienceBook(book, date.trim())); } catch (err) { fail(err); } }}>Apply date</button>
            <button type="button" className={action} disabled={!book.videos.length} onClick={() => csvFile(true)}>CSV template</button>
            {input(true)}
            <button type="button" className={action} disabled={!book.videos.some(v => v.snapshots.length)}
              onClick={() => csvFile(false)}>Download observations</button>
          </div>
        </div>
      </details>
      <AudienceRegistration key={revision} book={book} onChange={update} />
      <div ref={controls} className="scroll-mt-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Switch label="Video format" value={episode ? 'Episodes' : 'Shorts'} choices={['Episodes', 'Shorts'] as const}
            change={v => { change(v === 'Shorts' ? 'short' : 'episode'); pick(''); }} />
          <label className="flex flex-wrap items-center gap-2 text-xs font-medium text-stone-600">Snapshot age
            <select value={age} className="min-h-11 rounded-lg border border-stone-300 bg-white px-2 text-base text-stone-900"
              onChange={e => setAge(Number(e.currentTarget.value) as AudienceAge)}>
              {audienceAges.map(n => <option key={n} value={n}>{ageLabel(n)}</option>)}
            </select>
          </label>
        </div>
        <Switch label="Audience views" choices={tabs} value={page} change={select} />
      </div>
      <div className="space-y-4" key={[revision, age, format, book.videos.length].join('/')}>
        {page === 'Overview' && <AudienceOverview report={report} book={book} inspect={id => {
          pick(id);
          select('Retention');
          controls.current?.scrollIntoView({ block: 'start' });
        }} />}
        {page === 'Retention' && <UploadDetails book={book} report={report} selected={selected} change={pick} setAge={setAge} />}
        {page === 'Learning' && <ChannelLearningPanel book={book} ageHours={age} format={format} onChange={update} download={download} />}
      </div>
    </fieldset>
  </div>;
}
