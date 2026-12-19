import {
  benchmarkCases, benchmarkDemo, benchmarkSuite, compareBenchmarks, maxBenchmarkBytes,
  parseBenchmarkJson, scoreBenchmark, type BenchmarkRun, type BenchmarkReport, type BenchmarkComparison,
  type BenchmarkRow, type BenchmarkMetrics,
} from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { orderCard } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const title = 'text-base font-semibold tracking-tight';
const slots = ['baseline', 'candidate'] as const;
const labels = { baseline: 'Baseline', candidate: 'Candidate' };
type Slot = typeof slots[number];
type Analysis = Partial<Record<Slot, BenchmarkReport>> & { comparison?: BenchmarkComparison };

function analyse(baseline?: BenchmarkRun, candidate?: BenchmarkRun): Analysis {
  if (baseline && candidate) {
    const comparison = compareBenchmarks(baseline, candidate);
    return { baseline: comparison.baseline, candidate: comparison.candidate, comparison };
  }
  return { baseline: baseline && scoreBenchmark(baseline), candidate: candidate && scoreBenchmark(candidate) };
}
const examples = () => analyse(benchmarkDemo('baseline'), benchmarkDemo('candidate'));

/** Validate the whole replacement before changing the displayed comparison. Never pair an import with a demo. */
export async function importBenchmark(file: Pick<File, 'size' | 'arrayBuffer'>, slot: Slot, current: Analysis) {
  if (file.size > maxBenchmarkBytes) throw new Error('Choose a results file of at most ' + maxBenchmarkBytes / 1024 + ' KB.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error('Choose a readable UTF-8 JSON file with completed results.');
  }
  const run = parseBenchmarkJson(text);
  if (run.source !== 'measured') throw new Error('Import a measured run. The built-in example is available separately.');
  const other = current[slot === 'baseline' ? 'candidate' : 'baseline']?.run;
  const pair = other?.source === 'measured' ? other : undefined;
  return slot === 'baseline' ? analyse(run, pair) : analyse(pair, run);
}

function Instructions() {
  return <details>
    <summary className="cursor-pointer py-3 font-medium text-teal-800">How to test a version</summary>
    <ol className="list-decimal space-y-3 pl-5 text-stone-700">
      <li>In a local checkout, create a fresh set of synthetic clips with
        <code className="mt-1 block rounded-lg bg-stone-100 p-3 text-xs">pnpm studio:benchmark generate /tmp/continuity-v1</code>
      </li>
      <li>Give each judge the same MP4 files and <code>manifest.json</code>. Keep the answer key and this page separate.</li>
      <li>Complete a copy of <code>results-template.json</code> for each version. Record actual timings and costs in milliseconds and US dollar millionths. Have an independent reviewer check any corrections.</li>
      <li>Check the MP4 files against the manifest and each results file. Replace the example path with your results path.
        <code className="mt-1 block rounded-lg bg-stone-100 p-3 text-xs">pnpm studio:benchmark verify /tmp/continuity-v1 /tmp/results.json</code>
      </li>
      <li>Import either run to score it. Add the other version to compare. Files stay in this tab and clear when you leave.</li>
    </ol>
  </details>;
}

function ImportSlot({ slot, run, busy, onPick }: {
  slot: Slot; run?: BenchmarkRun; busy: boolean; onPick: (file: File) => void;
}) {
  return <label className="flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-stone-300 p-3 hover:bg-stone-50 focus-within:outline-2 focus-within:outline-teal-700">
    <span className="min-w-0">
      <span className={hint}>{labels[slot]}</span>
      <strong className="block font-semibold">{run?.version ?? 'Choose a version'}</strong>
    </span>
    <span className="shrink-0 rounded-lg bg-stone-100 px-3 py-2 font-medium text-stone-800">Import JSON</span>
    <input className="sr-only" type="file" accept=".json,application/json" disabled={busy}
      aria-label={'Import ' + slot} onChange={e => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (file) onPick(file);
      }} />
  </label>;
}

export function StudioBenchmark() {
  const { mode, user, workspace } = useStudioSession();
  if (mode !== 'accounts' || user?.role !== 'OWNER' || workspace.kind !== 'customer' ||
    (workspace.billing !== 'sandbox' && workspace.billing !== 'stripe_test')) return null;
  return <BenchmarkPage key={workspace.id + ':' + user.id} />;
}

const dollars = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
const money = (micros: number | null) => micros === null ? '—' : dollars.format(micros / 1_000_000);
const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');
const rate = (ratio: number | null) => ratio === null ? '—' : Number((ratio * 100).toFixed(1)) + '%';
const elapsed = (ms: number) => ms < 1000 ? ms + ' ms' : ms < 60_000 ? ms / 1000 + ' s' :
  Math.floor(ms / 60_000) + 'm ' + ms % 60_000 / 1000 + 's';

function summary(report: BenchmarkReport | undefined) {
  if (!report) return;
  const { run, metrics, byIssue } = report;
  return { version: run.version, suite: run.suite, packSha256: run.packSha256, source: run.source, metrics, byIssue };
}

/** The downloaded summary omits the reviewer names, case key and free-text evidence. */
export function benchmarkSummary({ baseline, candidate, comparison }: Analysis) {
  return {
    baseline: summary(baseline), candidate: summary(candidate),
    improved: comparison?.improved, regressed: comparison?.regressed, delta: comparison?.delta,
  };
}

function download(data: Analysis) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(benchmarkSummary(data), null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.download = benchmarkSuite + '-' + (data.candidate ?? data.baseline)?.run.source + '-summary.json';
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Headline({ data, selected }: { data: Analysis; selected: BenchmarkReport }) {
  const { baseline, candidate, comparison } = data;
  const m = selected.metrics;
  const figures = [
    ['Missed', m.missed + ' of ' + m.critical],
    ['False positives', m.falsePositives + ' of ' + m.controls],
    ['Cost per confirmed fix', money(m.costPerFixMicros)],
    ['Extra correction time', elapsed(m.correctionMs)],
  ];
  return <section className="space-y-5 rounded-2xl bg-slate-900 p-5 text-white sm:p-6">
    <h2 className="font-medium text-teal-200">{candidate ? 'Candidate' : 'Baseline'} · {selected.run.version}
      {selected.run.source === 'demo' && ' · Example data'}</h2>
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
      <strong className="text-4xl font-semibold tracking-tight tabular-nums">{rate(m.detectionRate)}</strong>
      <div>
        <p className="font-medium">{m.detected} of {m.critical} critical errors detected</p>
        <p className="text-xs text-slate-300">
          {comparison && baseline ? 'Baseline detected ' + baseline.metrics.detected + ' · ' + count(comparison.improved.length, 'case') +
            ' improved · ' + comparison.regressed.length + ' regressed' : 'Import the other version to compare.'}
        </p>
      </div>
    </div>
    <div aria-hidden className="flex gap-1.5">
      {selected.rows.filter(row => row.expected === 'flag').map(row =>
        <span key={row.id} className={'h-2 grow rounded-sm ' + (row.correct ? 'bg-teal-300' : 'bg-amber-400')} />)}
    </div>
    <dl className="grid grid-cols-2 gap-4 border-t border-white/20 pt-4 sm:grid-cols-4">
      {figures.map(([label, value]) => <div key={label}>
        <dt className="text-xs text-slate-300">{label}</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>
    {(m.pending > 0 || m.failed > 0) && <p className="text-sm text-amber-200">
      {count(m.pending, 'correction')} awaiting review · {m.failed} failed verification
    </p>}
  </section>;
}

const measurements: [string, (m: BenchmarkMetrics) => string | number][] = [
  ['Correct decisions', m => m.correct + ' / ' + m.total],
  ['Critical detection', m => rate(m.detectionRate)],
  ['Critical misses', m => m.missed],
  ['False positives', m => rate(m.falsePositiveRate)],
  ['Review errors', m => m.reviewErrors],
  ['Regenerations', m => m.attempts],
  ['Unnecessary regenerations', m => m.unnecessary + ' · ' + rate(m.unnecessaryRate)],
  ['Confirmed fixes', m => m.fixed],
  ['Failed fixes', m => m.failed],
  ['Pending review', m => m.pending],
  ['Judge time', m => elapsed(m.judgeMs)],
  ['Extra correction time', m => elapsed(m.correctionMs)],
  ['Judge spend', m => money(m.judgeMicros)],
  ['Correction spend', m => money(m.correctionMicros)],
  ['Total spend', m => money(m.totalMicros)],
  ['Cost per confirmed fix', m => money(m.costPerFixMicros)],
];

function Measures({ data }: { data: Analysis }) {
  return <details className="rounded-2xl border border-stone-200 bg-white px-4 sm:px-5">
    <summary className={title + ' cursor-pointer py-4'}>Decision quality, time and cost</summary>
    <div className="space-y-4 pb-5">
      <table className="w-full table-fixed text-left text-xs tabular-nums sm:text-sm">
        <thead><tr><th className="w-2/5 pb-2 font-medium">Measure</th>
          {slots.map(slot => data[slot] && <th className="pb-2 text-right font-medium" key={slot}>{labels[slot]}</th>)}
        </tr></thead>
        <tbody>{measurements.map(([label, value]) => <tr key={label} className="border-t border-stone-100">
          <th scope="row" className="py-2 font-normal text-stone-600">{label}</th>
          {slots.map(slot => data[slot] && <td className="pl-2 text-right font-medium" key={slot}>{value(data[slot].metrics)}</td>)}
        </tr>)}</tbody>
      </table>
      <p className={hint}>A clean clip sent for review or flagged counts as a false positive. Unnecessary regenerations are attempts on clean clips as a share of all attempts.</p>
      <p className={hint}>All costs in USD. Cost per fix divides all correction spend by independently confirmed critical fixes. A dash means there is no denominator. Times add up individual jobs.</p>
    </div>
  </details>;
}

const outcomes = {
  detected: 'Detected', missed: 'Missed', clean: 'Clean', 'false-positive': 'False positive',
  escalated: 'Sent for review', 'review-error': 'Review error',
};
const corrections = {
  none: 'No attempt', unnecessary: 'Unnecessary', pending: 'Awaiting review',
  fixed: 'Confirmed fix', failed: 'Failed', unverified: 'Unverified',
};
const describe = (s: string) => s.replaceAll('-', ' ');

function Evidence({ row, slot }: { row: BenchmarkRow; slot: Slot }) {
  const { result } = row;
  return <section className="space-y-1 rounded-xl bg-stone-50 p-3">
    <h4 className="font-semibold">{labels[slot]} · {outcomes[row.outcome]}</h4>
    <p>Judge · {result.verdict}{result.issue && ' (' + describe(result.issue) + ')'} · {elapsed(result.judgeMs)} · {money(result.judgeMicros)}</p>
    <p>{corrections[row.correction]}{result.attempts > 0 &&
      ' · ' + count(result.attempts, 'attempt') + ' · ' + elapsed(result.correctionMs) + ' · ' + money(result.correctionMicros)}</p>
    {result.review && <p className={hint}>Review by {result.review.reviewer} · {result.review.verdict} · {result.review.evidence}</p>}
  </section>;
}

const filters = ['All', 'Needs attention', 'Regressed', 'Improved'] as const;
function Cases({ data, selected }: { data: Analysis; selected: BenchmarkReport }) {
  const [filter, setFilter] = useState<typeof filters[number]>('All');
  const { comparison } = data;
  const rows = selected.rows.filter(row => {
    if (filter === 'All') return true;
    if (filter === 'Needs attention') return !row.correct || row.correction === 'unnecessary' ||
      (row.expected === 'flag' && row.correction !== 'fixed');
    return comparison?.[filter === 'Improved' ? 'improved' : 'regressed'].includes(row.id);
  });
  return <section className={orderCard}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className={title}>Case evidence · {rows.length} of {benchmarkCases.length}</h2>
      <div className="flex flex-wrap gap-1 rounded-xl bg-stone-100 p-1">
        {filters.filter((_, i) => comparison || i < 2).map(item =>
          <button type="button" key={item} aria-pressed={item === filter} onClick={() => setFilter(item)}
            className={'min-h-11 grow rounded-lg px-3 text-xs font-medium whitespace-nowrap ' +
              (filter === item ? 'bg-white text-stone-950 shadow-sm' : 'text-stone-600 hover:bg-white/70')}>{item}</button>)}
      </div>
    </div>
    <p className={hint}>Showing {data.candidate ? 'candidate' : 'baseline'} decisions. Open a case for the expected decision and correction evidence. Improvements and regressions track switches between correct and incorrect decisions.</p>
    {!rows.length && <p>No cases match this filter.</p>}
    <div className="divide-y divide-stone-100">
      {rows.map(row => <details key={row.id}>
        <summary className="cursor-pointer py-3">
          <span className={'float-right ml-2 rounded-full px-2 py-1 text-xs font-medium ' +
            (row.correct ? 'bg-teal-50 text-teal-900' : 'bg-amber-100 text-amber-950')}>{outcomes[row.outcome]}</span>
          <code className="text-xs text-stone-500">{row.id}</code>
          <span className="ml-2 font-medium capitalize">{describe(row.issue)}</span>
          {row.correction !== 'none' && row.correction !== 'fixed' && <span className="ml-2 text-xs text-amber-900">{corrections[row.correction]}</span>}
          {comparison?.regressed.includes(row.id) && <span className="ml-2 inline-block text-xs text-amber-900">Regressed</span>}
          {comparison?.improved.includes(row.id) && <span className="ml-2 inline-block text-xs text-teal-800">Improved</span>}
        </summary>
        <div className="space-y-3 pb-4">
          <p><strong className="font-medium">Expected {row.expected}.</strong> {row.reason}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {slots.map(slot => {
              const entry = data[slot]?.rows.find(item => item.id === row.id);
              return entry && <Evidence key={slot} row={entry} slot={slot} />;
            })}
          </div>
        </div>
      </details>)}
    </div>
  </section>;
}

function BenchmarkPage() {
  const [data, setData] = useState(examples);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const selected = data.candidate ?? data.baseline!;
  const demo = selected.run.source === 'demo';

  async function load(slot: Slot, file: File) {
    setError('');
    setBusy(true);
    try {
      setData(await importBenchmark(file, slot, data));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read these results.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="mx-auto max-w-5xl space-y-4 text-sm text-stone-900 wrap-anywhere">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <Link to="/command" className="inline-flex min-h-11 items-center font-medium text-teal-800 hover:underline">← Command centre</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Continuity benchmark</h1>
        <p className="mt-1 text-stone-600">Compare how two judges handle the same {benchmarkCases.length} controlled clips.</p>
      </div>
      <button type="button" disabled={busy} onClick={() => download(data)} className={secondary + ' min-h-11'}>Download summary</button>
    </header>
    <section className="rounded-2xl border border-stone-200 bg-white px-4 pt-4 sm:px-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className={title}>{demo ? 'Example data' : 'Imported results'}</h2>
        {!demo && <button type="button" disabled={busy} className={secondary + ' min-h-11'}
          onClick={() => { setData(examples()); setError(''); }}>Clear files &amp; show example</button>}
      </div>
      <p role="status" className={'mb-3 ' + hint}>
        {busy ? 'Reading locally…' : demo ? 'Synthetic scores illustrate the comparison. Import a measured run to replace both examples.' :
          'Using the versions shown below. Files stay in this tab. The summary excludes reviewer names and evidence.'}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {slots.map(slot => <ImportSlot key={slot} slot={slot} busy={busy} run={data[slot]?.run} onPick={file => void load(slot, file)} />)}
      </div>
      {error && <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-amber-950">{error} Previous results remain on screen.</p>}
      {!demo && <p className={'mt-3 ' + hint}>Declared manifest SHA-256 · <code>{selected.run.packSha256}</code></p>}
      <Instructions />
    </section>
    <Headline data={data} selected={selected} />
    <Measures data={data} />
    <Cases key={JSON.stringify(slots.map(slot => [data[slot]?.run.version, data[slot]?.run.packSha256]))} data={data} selected={selected} />
  </div>;
}
