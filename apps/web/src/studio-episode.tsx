import {
  compareEpisodes, episodeDemo, episodeTemplate, maxEpisodeBytes, parseEpisodeJson, scoreEpisode,
  type EpisodeRun, type EpisodeReport, type EpisodeComparison, type EpisodeQaStatus, type EpisodeFinding,
} from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { orderCard } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const heading = 'text-base font-semibold tracking-tight';
const button = secondary + ' min-h-11';
const link = 'inline-flex min-h-11 items-center font-semibold text-teal-800 underline underline-offset-4';
const slots = ['baseline', 'candidate'] as const;
const names = { baseline: 'Baseline', candidate: 'Candidate' };
type Slot = typeof slots[number];

function time(ms: number | null) {
  if (ms === null) return 'Missing';
  const seconds = Math.floor(ms / 1000);
  const extra = ms % 1000;
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0') +
    (extra ? '.' + String(extra).padStart(3, '0') : '');
}

function delta(ms: number | null, absolute = false) {
  return ms === null ? 'Missing' : (ms > 0 && !absolute ? '+' : '') + ms + ' ms';
}

function download(file: string, payload: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.download = file;
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ImportSlot({ slot, run, busy, onPick }: {
  slot: Slot; run?: EpisodeRun; busy: boolean; onPick: (file: File) => void;
}) {
  return <label className="flex min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-stone-300 p-3 hover:bg-stone-50 focus-within:outline-2 focus-within:outline-teal-700">
    <span className="min-w-0">
      <span className={hint}>{names[slot]}</span>
      <strong className="block font-semibold">{run?.version === slot && run.source === 'demo'
        ? (slot === 'baseline' ? 'Original cut' : 'Corrected cut') : run?.version ?? 'Choose a cut'}</strong>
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

export function StudioEpisode() {
  const { mode, user, workspace } = useStudioSession();
  if (mode !== 'accounts' || user?.role !== 'OWNER' || workspace.kind !== 'customer' ||
    (workspace.billing !== 'sandbox' && workspace.billing !== 'stripe_test')) return null;
  return <EpisodePage key={workspace.id + ':' + user.id} />;
}

type Analysis = {
  baseline?: EpisodeReport;
  candidate?: EpisodeReport;
  comparison?: EpisodeComparison;
  allowed: string[];
  example?: 'candidate' | 'regression';
};

function analyse(baseline?: EpisodeRun, candidate?: EpisodeRun, allowed: string[] = []): Analysis {
  if (baseline && candidate) {
    const comparison = compareEpisodes(baseline, candidate, allowed);
    return { baseline: comparison.baseline, candidate: comparison.candidate, comparison, allowed };
  }
  return { baseline: baseline && scoreEpisode(baseline), candidate: candidate && scoreEpisode(candidate), allowed };
}

export function exampleEpisode(example: Analysis['example'] = 'candidate'): Analysis {
  return { ...analyse(episodeDemo('baseline'), episodeDemo(example), ['story-3']), example };
}

/** Never trust a verdict or permission list supplied by the cut. Start a new comparison
 * on the first import, including when it is a locally generated fixture. */
export async function importEpisode(file: Pick<File, 'size' | 'arrayBuffer'>, slot: Slot, current: Analysis) {
  if (file.size > maxEpisodeBytes) throw new Error('Choose a JSON file of at most 1 MiB.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error('Choose a readable UTF-8 JSON file.');
  }
  const run = parseEpisodeJson(text);
  const other = current.example ? undefined : current[slot === 'baseline' ? 'candidate' : 'baseline']?.run;
  // Replacing either version invalidates earlier permissions. Owners may also
  // select the approved scope on the baseline before loading a first candidate.
  return slot === 'baseline' ? analyse(run, other)
    : analyse(other, run, other && !current.candidate ? current.allowed : []);
}

export function changeEpisodeScope(data: Analysis, id: string): Analysis {
  const allowed = data.allowed.includes(id) ? data.allowed.filter(i => i !== id) : [...data.allowed, id];
  return { ...analyse(data.baseline?.run, data.candidate?.run, allowed), example: data.example };
}

/** Ordinal positions keep local character labels, titles, reviewer names, evidence
 * and media fingerprints out of files the owner might later share. */
export function episodeSummary(data: Analysis) {
  function summary(report?: EpisodeReport) {
    if (!report) return;
    const { run, status, metrics, stories, findings } = report;
    return {
      suite: run.suite, source: run.source, status, eligible: report.eligible,
      durationMs: run.media?.durationMs ?? null, targetMs: run.targetMs, metrics,
      stories: stories.map(({ id, ...story }, i) => ({
        number: i + 1, ...story, ...(data.comparison && report === data.candidate && {
          permitted: data.allowed.includes(id), unexpected: data.comparison.unexpected.includes(id),
        }),
      })),
      findings: findings.map(item => ({
        check: item.check, status: item.status, atMs: item.atMs,
        story: item.storyId ? stories.findIndex(s => s.id === item.storyId) + 1 : null,
      })),
    };
  }
  return { baseline: summary(data.baseline), candidate: summary(data.candidate) };
}

function Instructions() {
  return <details>
    <summary className="cursor-pointer py-3 font-medium text-teal-800">How to inspect an export</summary>
    <ol className="list-decimal space-y-3 pl-5 text-stone-700">
      <li>Save your approved story order, timing and appearance references separately before reviewing the edit.
        <div><button type="button" className={link} onClick={() => download('plan.json', episodeTemplate())}>Download plan template</button></div>
      </li>
      <li>For a revision, give each cut a distinct version and keep its approved story plan unchanged. Set <code>revision</code> on the new plan to the original version and master SHA-256.</li>
      <li>In a local checkout, use absolute paths and fresh output folders. Prepare a review sheet for each MP4.
        <code className="mt-1 block rounded-lg bg-stone-100 p-3 text-xs">pnpm studio:episode prepare /tmp/plan.json /tmp/cut.mp4 /tmp/review</code>
      </li>
      <li>Give an independent reviewer the MP4 and <code>observed.json</code>. Record cuts, appearances and paired sound and picture cues in milliseconds. Leave unknown observations as <code>null</code>. Inspect the same master.
        <code className="mt-1 block rounded-lg bg-stone-100 p-3 text-xs">pnpm studio:episode inspect /tmp/plan.json /tmp/review/observed.json /tmp/cut.mp4 /tmp/checked</code>
      </li>
      <li>Import <code>evidence.json</code> from each inspection. Check the master fingerprints against your original exports. Only select changes covered by the approved revision request.</li>
    </ol>
    <p className={hint + ' mt-3'}>These checks use your local observations and media measurements. Use trusted files. The page cannot authenticate a reviewer or independently recognise characters.</p>
  </details>;
}

const statusStyle = {
  PASS: 'bg-teal-100 text-teal-950',
  REVIEW: 'bg-amber-100 text-amber-950',
  FAIL: 'bg-rose-100 text-rose-950',
};
const tone = { PASS: 'bg-teal-300', REVIEW: 'bg-amber-300', FAIL: 'bg-rose-300' };
function Badge({ status }: { status: EpisodeQaStatus }) {
  return <span className={'inline-flex rounded-md px-2 py-1 text-xs font-semibold ' + statusStyle[status]}>{status}</span>;
}

function Headline({ data, report }: { data: Analysis; report: EpisodeReport }) {
  const { run, metrics, status } = report;
  const caption = data.example ? 'Synthetic example'
    : [run.source === 'demo' ? 'Synthetic' : undefined, data.candidate ? 'Candidate' : 'Baseline', run.version].filter(Boolean).join(' · ');
  const figures = [
    ['Failed checks', metrics.failures], ['Review flags', metrics.reviews],
    ['Appearances checked', metrics.observed + ' / ' + metrics.planned],
    ['Peak audio offset', delta(metrics.maxDriftMs, true)],
  ];
  return <section className="space-y-4 rounded-2xl bg-slate-900 p-5 text-white sm:p-6" aria-live="polite">
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="text-xs font-medium text-teal-200">{caption}</p>
        <h2 className="mt-1 text-3xl font-semibold tracking-tight">{status}</h2>
      </div>
      <div className="shrink-0 text-right text-xs text-slate-300">
        <p>{run.stories.length} {run.stories.length === 1 ? 'story' : 'stories'}</p>
        <p className="mt-1 text-2xl font-semibold text-white tabular-nums">{time(run.media?.durationMs ?? null)}</p>
        {run.media?.durationMs !== run.targetMs && <p>{time(run.targetMs)} planned</p>}
      </div>
    </div>
    <p className="text-sm text-slate-100">{status === 'FAIL' ? 'Hold this cut. Inspect the failed checks below.'
      : status === 'REVIEW' ? 'Review the missing or uncertain evidence before deciding.'
      : report.eligible ? 'Checks passed. Confirm the creative review separately.'
      : 'These checks pass on synthetic evidence only.'}</p>
    <dl className="space-y-2 text-xs">
      {slots.map(slot => {
        const statuses = data[slot]?.stories;
        if (!statuses) return null;
        return <div key={slot} className="flex items-center gap-3">
          <dt className="w-16 shrink-0 text-slate-300">{names[slot]}</dt>
          <dd className="flex min-w-0 grow items-center gap-2">
            <div aria-hidden className="flex grow gap-0.5">
              {statuses.map((story, i) => <span key={story.id} style={{ flexGrow: story.endMs - run.stories[i]!.startMs }}
                className={'h-2 basis-0 rounded-sm ' + tone[story.status]} />)}
            </div>
            <span className="shrink-0 tabular-nums">{statuses.filter(s => s.status === 'PASS').length}/{statuses.length} clear</span>
          </dd>
        </div>;
      })}
    </dl>
    <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      {figures.map(([label, value]) => <div key={label}>
        <dt className="text-xs text-slate-300">{label}</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>
    <div className="flex flex-wrap justify-between gap-x-4 border-t border-white/20 pt-3 text-xs text-slate-200">
      <span>First to last cue · {delta(metrics.cumulativeDriftMs)}</span>
      <span>Largest chapter error · {delta(metrics.maxChapterErrorMs, true)}</span>
    </div>
  </section>;
}

const labels = {
  evidence: 'Evidence', runtime: 'Runtime', boundary: 'Cut', chapter: 'Chapter',
  continuity: 'Appearance', sync: 'Sound', isolation: 'Revision',
};

function Findings({ items }: { items: EpisodeFinding[] }) {
  const [limit, setLimit] = useState(6);
  if (!items.length) return null;
  return <>
    <ul className="space-y-2">
      {items.slice(0, limit).map((item, i) =>
        <li key={i} className={'rounded-lg px-3 py-2 ' + (item.status === 'FAIL' ? 'bg-rose-50 text-rose-950' : 'bg-amber-50 text-amber-950')}>
          <strong className="text-xs font-semibold">{item.status} · {labels[item.check]}{item.atMs !== null && ' · ' + time(item.atMs)}</strong>
          <p>{item.message}</p>
        </li>)}
    </ul>
    {items.length > limit && <button className={link} type="button" onClick={() => setLimit(limit + 20)}>Show more findings · {items.length - limit} left</button>}
  </>;
}

function StoryEvidence({ report, index, slot }: { report: EpisodeReport; index: number; slot: Slot }) {
  const [all, setAll] = useState(false);
  const s = report.run.stories[index]!;
  const result = report.stories[index]!;
  const items = report.findings.filter(item => item.storyId === s.id);
  const readings = [
    ['Observed cut', time(s.cutMs)], ['Cut error', delta(result.cutErrorMs)],
    ['Chapter marker', time(s.chapterMs)], ['Chapter error', delta(result.chapterErrorMs)],
    ['Picture cue', time(s.visualCueMs)], ['Sound cue', time(s.audioCueMs)],
    ['Cue offset', delta(result.driftMs)], ['Packet offset', delta(result.packetDriftMs)],
  ];
  return <section className="min-w-0 space-y-3 rounded-xl bg-stone-50 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-semibold">{names[slot]} · {report.run.version}</h4>
      <Badge status={result.status} />
    </div>
    <Findings items={items} />
    <p>Chapter · {s.chapterTitle ?? 'Missing'}</p>
    <dl className="grid grid-cols-2 gap-2">
      {readings.map(([label, value]) => <div key={label}>
        <dt className={hint}>{label}</dt>
        <dd className="font-medium tabular-nums">{value}</dd>
      </div>)}
    </dl>
    <div className="border-t border-stone-200 pt-3">
      <p className="font-medium">Appearance checks · {result.observed} / {result.planned}</p>
      <ul className="divide-y divide-stone-200">
        {s.appearances.slice(0, all ? undefined : 6).map((a, i) =>
          <li key={i} className="py-2">
            <p><span className="mr-1 tabular-nums">{time(a.atMs)}</span> {a.character} · {a.scope === 'episode' ? 'Whole episode' : 'This story'}</p>
            <p className={hint}>Expected {a.expected}</p>
            <p className={'text-xs font-medium ' + (a.observed === null ? 'text-amber-800' : a.expected === a.observed ? 'text-teal-800' : 'text-rose-800')}>
              {a.observed === null ? 'Missing observation' : 'Observed ' + a.observed}
            </p>
          </li>)}
      </ul>
      {s.appearances.length > 6 && <button type="button" className={link} onClick={() => setAll(!all)}>
        {all ? 'Show fewer' : 'Show all ' + s.appearances.length + ' appearances'}
      </button>}
    </div>
    <p className={hint}>Story fingerprint · <code>{s.sha256 ?? 'Missing'}</code></p>
  </section>;
}

function Timeline({ data, report }: { data: Analysis; report: EpisodeReport }) {
  const [filter, setFilter] = useState<'All' | 'Needs review' | 'Changed'>('All');
  const rows = report.stories.map((story, index) => ({ story, index }))
    .filter(({ story }) => filter === 'All' || (filter === 'Changed' ? story.changed : story.status !== 'PASS'));
  return <section className={orderCard}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className={heading}>Story timeline</h2>
      <div className="flex max-w-full flex-wrap rounded-xl bg-stone-100 p-1">
        {(['All', 'Needs review', 'Changed'] as const).filter(name => name !== 'Changed' || data.comparison)
          .map(name => <button type="button" key={name} aria-pressed={name === filter} onClick={() => setFilter(name)}
            className={'min-h-11 grow rounded-lg px-2 text-xs font-medium ' + (name === filter ? 'bg-white shadow-sm' : 'text-stone-600')}>{name}</button>)}
      </div>
    </div>
    <p className={hint}>Open a story to inspect chapter markers, character references and cue timing. Positive audio offsets mean the sound is late.</p>
    <div className="divide-y divide-stone-100">
      {!rows.length && <p>No stories match this filter.</p>}
      {rows.map(({ story, index }) => {
        const s = report.run.stories[index]!;
        const comparison = data.comparison;
        const movement = comparison?.regressed.includes(s.id) ? 'Regressed' : comparison?.improved.includes(s.id) ? 'Improved' : null;
        const unexpected = comparison?.unexpected.includes(s.id);
        const isolation = !comparison ? null : story.changed === null ? 'Missing fingerprint'
          : unexpected ? 'Outside approved scope' : story.changed ? 'Allowed change' : 'Unchanged';
        return <details key={story.id}>
          <summary className="cursor-pointer py-4">
            <span className="float-right ml-2"><Badge status={story.status} /></span>
            <span className="font-semibold">{index + 1}. {s.title}</span>
            <span className={'mt-1 block tabular-nums ' + hint}>
              {time(s.startMs)} – {time(story.endMs)} · Cue {delta(story.driftMs)} · Chapter error {delta(story.chapterErrorMs)}
            </span>
            {isolation && <span className={'mt-1 block text-xs font-medium ' + (unexpected ? 'text-rose-800' : 'text-stone-700')}>
              {isolation}{movement && ' · ' + movement}
            </span>}
          </summary>
          <div className={'grid gap-3 pb-4 ' + (comparison ? 'md:grid-cols-2' : '')}>
            {slots.map(slot => data[slot] && <StoryEvidence key={slot} report={data[slot]} slot={slot} index={index} />)}
          </div>
        </details>;
      })}
    </div>
    <p className={hint}>Cue offsets over 80 ms need review. Offsets over 150 ms fail. Chapter errors over 500 ms need review and over a second fail.</p>
  </section>;
}

function Scope({ data, busy, toggle }: { data: Analysis; busy: boolean; toggle: (id: string) => void }) {
  const { baseline, comparison, allowed } = data;
  if (!baseline) return null;
  return <section className={orderCard}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className={heading}>Revision isolation</h2>
      {comparison && <p className="text-sm font-medium">Baseline <Badge status={baseline.status} /> → <Badge status={comparison.candidate.status} /></p>}
    </div>
    {comparison ? <>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Changed', comparison.changed.length], ['Outside scope', comparison.unexpected.length],
          ['Improved', comparison.improved.length], ['Regressed', comparison.regressed.length],
        ].map(([name, n]) => <div key={name}>
          <dt className={hint}>{name}</dt>
          <dd className="text-xl font-semibold tabular-nums">{n}</dd>
        </div>)}
      </dl>
      {comparison.unexpected.length > 0 && <p className="rounded-lg bg-rose-50 p-3 text-rose-950">
        Inspect unexpected changes in {baseline.run.stories.filter(s => comparison.unexpected.includes(s.id)).map(s => s.title).join(', ')}.
      </p>}
    </> : <p>Identify the approved changes before importing a candidate.</p>}
    <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium">
        Approved changes · {allowed.length} of {baseline.run.stories.length} stories
      </summary>
      <p className={hint}>Select only stories listed in the original revision request. This updates the local comparison. Replacing a cut resets the selection.</p>
      <fieldset disabled={busy} className="mt-2 grid min-w-0 gap-x-3 sm:grid-cols-2">
        <legend className="sr-only">Stories permitted to change</legend>
        {baseline.run.stories.map((s, index) => <label key={s.id} className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 py-2">
          <input className="h-5 w-5 shrink-0 accent-teal-700" type="checkbox" checked={allowed.includes(s.id)}
            onChange={() => toggle(s.id)} />
          <span className="min-w-0">{index + 1}. {s.title}</span>
        </label>)}
      </fieldset>
    </details>
  </section>;
}

function Master({ data }: { data: Analysis }) {
  return <details className="rounded-2xl border border-stone-200 bg-white px-4 sm:px-5">
    <summary className={heading + ' cursor-pointer py-4'}>Master fingerprints and review evidence</summary>
    <div className="grid gap-3 pb-4 md:grid-cols-2">
      {slots.map(slot => {
        const run = data[slot]?.run;
        if (!run) return null;
        return <div key={slot} className="min-w-0 space-y-1">
          <h3 className="font-semibold">{names[slot]} · {run.version}</h3>
          <p>Episode · {run.episodeId}</p>
          <p>Reviewer · {run.reviewer ?? 'Missing'}</p>
          <p>Chapters · {run.media?.chapterCount ?? 'Missing'}</p>
          <p>Runtime · {time(run.media?.durationMs ?? null)}</p>
          <p className={hint}>SHA-256 · <code>{run.media?.sha256 ?? 'Missing'}</code></p>
          {run.revision && <p className={hint}>Previous version · {run.revision.version} · <code>{run.revision.sha256}</code></p>}
        </div>;
      })}
    </div>
  </details>;
}

function EpisodePage() {
  const [data, setData] = useState(() => exampleEpisode());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const report = data.candidate ?? data.baseline!;
  const demo = report.run.source === 'demo';
  const global = report.findings.filter(f => !f.storyId);
  const reference = data.comparison?.baseline.findings.filter(f => !f.storyId);

  async function load(slot: Slot, file: File) {
    setError('');
    setBusy(true);
    try {
      setData(await importEpisode(file, slot, data));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read this inspection.');
    } finally {
      setBusy(false);
    }
  }

  function show(example?: Analysis['example']) {
    setError('');
    setData(exampleEpisode(example));
  }

  return <div className="mx-auto max-w-5xl space-y-4 text-sm text-stone-900 wrap-anywhere">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <nav className="flex flex-wrap gap-x-4" aria-label="Owner tools">
          <Link to="/command" className={link}>← Command centre</Link>
          <Link to="/benchmark" className={link}>Continuity benchmark</Link>
        </nav>
        <h1 className="text-2xl font-semibold tracking-tight">Full episode QA</h1>
        <p className="mt-1 text-stone-600">Inspect a complete cut or compare a revision with its original.</p>
      </div>
      <button type="button" disabled={busy} className={button}
        onClick={() => download('episode-' + report.run.source + '-summary.json', episodeSummary(data))}>Download summary</button>
    </header>
    <Headline data={data} report={report} />
    <section className="min-w-0 space-y-3 rounded-2xl border border-stone-200 bg-white px-4 pt-4 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={heading}>{data.example ? 'Example data' : demo ? 'Imported fixture' : 'Imported evidence'}</h2>
        {data.example ? <div className="flex max-w-full flex-wrap rounded-xl bg-stone-100 p-1">
          {(['candidate', 'regression'] as const).map(which => <button key={which} type="button" disabled={busy}
            aria-pressed={data.example === which} onClick={() => show(which)}
            className={'min-h-11 grow rounded-lg px-2 text-xs font-medium ' + (data.example === which ? 'bg-white shadow-sm' : 'text-stone-600')}>
            {which === 'candidate' ? 'Isolated fix' : 'Unexpected change'}
          </button>)}
        </div> : <button type="button" disabled={busy} className={button} onClick={() => show()}>Clear files &amp; show example</button>}
      </div>
      {demo && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-950">
        Synthetic evidence cannot clear a real release.{data.example && ' The example request covers only the third story.'}
      </p>}
      <p className={hint}>Import an inspection file for either cut. Files stay in this tab and clear when you leave. The summary omits names, titles, fingerprints and review notes.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {slots.map(slot => <ImportSlot key={slot} run={data[slot]?.run} slot={slot} busy={busy} onPick={file => void load(slot, file)} />)}
      </div>
      {busy && <p role="status" className={hint}>Reading local evidence…</p>}
      {error && <p role="alert" className="rounded-lg bg-amber-50 p-3 text-amber-950">{error} Previous results remain on screen.</p>}
      <Instructions />
    </section>
    {!!global.length && <section className={orderCard}>
      <h2 className={heading}>Whole episode findings</h2>
      <Findings items={global} />
    </section>}
    <Scope data={data} busy={busy} toggle={id => {
      setError('');
      setData(changeEpisodeScope(data, id));
    }} />
    {!!reference?.length && <details className={orderCard}>
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Baseline findings across the episode · {reference.length}</summary>
      <Findings items={reference} />
    </details>}
    <Timeline key={JSON.stringify(slots.map(slot => [data[slot]?.run.version, data[slot]?.run.media?.sha256]))} report={report} data={data} />
    <Master data={data} />
  </div>;
}
