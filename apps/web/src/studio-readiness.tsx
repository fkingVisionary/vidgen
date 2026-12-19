import {
  anthologyDemo, auditCutLedger, compareAnthology, cutLedgerDemo, maxAnthologyBytes,
  maxCutInventoryBytes, maxEconomicBytes, parseAnthologyJson, parseCutInventoryJson, parseEconomicJson, pilotDefaults, pilotLimits,
  runStudioPilot, type PilotReport, type PilotScenario, type PilotSettings,
} from '@docengine/core';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { primary, secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents as money } from './studio-billing.ts';
import { decimalCents, orderCard, orderField } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const title = 'text-base font-semibold tracking-tight';
const link = 'inline-flex min-h-11 items-center font-medium text-teal-800 underline underline-offset-4';
const caution = 'rounded-xl bg-amber-50 px-3 py-2 text-amber-950';
const button = secondary + ' min-h-11';

export function StudioReadiness() {
  const { mode, user, workspace } = useStudioSession();
  if (mode !== 'accounts' || user?.role !== 'OWNER' || workspace.kind !== 'customer' ||
    (workspace.billing !== 'sandbox' && workspace.billing !== 'stripe_test')) return null;
  return <Readiness key={workspace.id + ':' + user.id} />;
}

function Switch<T extends string>({ label, options, value, change }: {
  label: string; options: readonly T[]; value: T; change: (next: T) => void;
}) {
  return <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-xl bg-stone-200/70 p-1">
    {options.map(option => <button type="button" key={option} aria-pressed={value === option} onClick={() => change(option)}
      className={'min-h-11 grow rounded-lg px-2 text-sm font-medium ' +
        (value === option ? 'bg-white shadow-sm' : 'text-stone-600 hover:text-stone-950')}>{option}</button>)}
  </div>;
}

function Figures({ items }: { items: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-4">
    {items.map(([name, value]) => <div className="min-w-0" key={name}>
      <dt className="text-xs leading-relaxed opacity-80">{name}</dt>
      <dd className="text-lg font-semibold tracking-tight sm:text-xl">{value}</dd>
    </div>)}
  </dl>;
}

function Rows({ items }: { items: [string, ReactNode][] }) {
  return <dl className="space-y-2 tabular-nums">
    {items.map(([name, value]) => <div key={name} className="flex flex-wrap justify-between gap-x-3">
      <dt className="text-stone-600">{name}</dt><dd className="font-medium">{value}</dd>
    </div>)}
  </dl>;
}

function Badge({ tone, children }: { tone: 'ok' | 'hold' | 'fail'; children: ReactNode }) {
  return <span className={'inline-flex rounded-md px-2 py-1 text-xs font-semibold ' +
    (tone === 'ok' ? 'bg-teal-100 text-teal-950' : tone === 'hold' ? 'bg-amber-100 text-amber-950' : 'bg-rose-100 text-rose-950')}>
    {children}
  </span>;
}

function clock(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor(ms / 1000) % 60;
  const fraction = ms % 1000;
  return String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0') +
    (fraction ? '.' + String(fraction).padStart(3, '0') : '');
}

function offset(ms: number) {
  return (ms > 0 ? '+' : '') + ms / 1000 + ' s';
}

function download(data: unknown) {
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  anchor.download = 'studio-readiness.json';
  anchor.href = url;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

const limits = {
  'baseline.json': maxAnthologyBytes,
  'candidate.json': maxAnthologyBytes,
  'inventory.json': maxCutInventoryBytes,
  'ledger.json': maxEconomicBytes,
};
type FileName = keyof typeof limits;
type LocalFile = Pick<File, 'name' | 'size' | 'arrayBuffer'>;

function pair(baseline: ReturnType<typeof parseAnthologyJson>, candidate: ReturnType<typeof parseAnthologyJson>,
  inventory: ReturnType<typeof parseCutInventoryJson>, ledger: ReturnType<typeof parseEconomicJson>, example: boolean) {
  const comparison = compareAnthology(baseline, candidate, inventory.allowed);
  const digest = example ? candidate.media.sha256 : '';
  const audit = auditCutLedger(baseline, candidate, inventory, ledger, digest);
  return { comparison, inventory, ledger, audit, digest, example };
}

type Evidence = ReturnType<typeof pair>;

export function exampleReadiness() {
  const { baseline, candidate } = anthologyDemo();
  const { inventory, ledger } = cutLedgerDemo(baseline, candidate);
  return pair(baseline, candidate, inventory, ledger, true);
}

// Load one coherent set at a time. Never carry an example digest or authorisation
// across imports. Validate all sizes before reading any file into memory.
export async function importReadiness(files: LocalFile[]) {
  const names = Object.keys(limits) as FileName[];
  const byName = new Map(files.map(f => [f.name, f]));
  if (files.length !== names.length || !names.every(name => byName.has(name))) {
    throw new Error('Select baseline.json, candidate.json, inventory.json and ledger.json together.');
  }
  for (const name of names) {
    const size = byName.get(name)!.size;
    if (!size || size > limits[name]) throw new Error('Choose a nonempty ' + name + ' up to ' + limits[name] / 1_048_576 + ' MiB.');
  }
  async function read(name: FileName) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(await byName.get(name)!.arrayBuffer());
    } catch {
      throw new Error('Choose a readable UTF-8 file for ' + name + '.');
    }
  }
  const baseline = parseAnthologyJson(await read('baseline.json'));
  const candidate = parseAnthologyJson(await read('candidate.json'));
  const inventory = parseCutInventoryJson(await read('inventory.json'));
  const ledger = parseEconomicJson(await read('ledger.json'));
  return pair(baseline, candidate, inventory, ledger, false);
}

export function checkDigest(data: Evidence, value: string): Evidence {
  const digest = /^[0-9a-f]{64}$/i.test(value.trim()) ? value.trim().toLowerCase() : '';
  if (digest === data.digest) return data;
  const { baseline, candidate } = data.comparison;
  return { ...data, digest, audit: auditCutLedger(baseline.cut, candidate.cut, data.inventory, data.ledger, digest) };
}

const kindLabel = { cold: 'Cold open', intro: 'Introduction', bridge: 'Transition', story: 'Story', conclusion: 'Conclusion' };

function Timeline({ data }: { data: Evidence }) {
  const { candidate: cut, baseline, shifted, unexpected, allowed } = data.comparison;
  const [filter, setFilter] = useState<'All' | 'Changed' | 'Shifted' | 'Issues'>('All');
  const rows = cut.cut.segments.map((segment, i) => {
    const score = cut.segments[i]!;
    const before = baseline.cut.segments[i]!;
    const ordinal = cut.cut.segments.slice(0, i + 1).filter(s => s.kind === segment.kind).length;
    const label = kindLabel[segment.kind] + (['story', 'bridge'].includes(segment.kind) ? ' ' + ordinal : '');
    return { segment, score, before, label, unexpected: unexpected.includes(segment.id) };
  }).filter(({ score, segment }) => filter === 'All' || (filter === 'Changed' ? score.changed :
    filter === 'Shifted' ? shifted.includes(segment.id) : score.status !== 'PASS'));
  return <section className={orderCard}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className={title}>Episode timeline</h2>
      <Switch label="Visible segments" options={['All', 'Changed', 'Shifted', 'Issues'] as const} value={filter} change={setFilter} />
    </div>
    <p className={hint}>The retained assignment permits changes to {allowed.length
      ? baseline.cut.segments.filter(s => allowed.includes(s.id)).map(s => s.title).join(', ') : 'no segments'}.
      A later start can result from a longer earlier segment. Expand a row to compare the two cuts.</p>
    <div className="space-y-2">
      {[baseline, cut].map((report, index) => <div key={report.cut.version} className="flex items-center gap-3">
        <span className="w-14 shrink-0 text-xs font-medium">{index ? 'Revision' : 'Original'}</span>
        <div className="flex h-4 min-w-0 grow gap-px" aria-hidden>
          {report.cut.segments.map((s, i) => {
            const result = cut.segments[i]!;
            const colour = result.status === 'FAIL' ? 'bg-rose-700' : result.status === 'REVIEW' ? 'bg-amber-500'
              : result.changed ? 'bg-teal-700' : 'bg-stone-300';
            return <span key={s.id} title={s.title + ' · ' + clock(s.durationMs)} style={{ flexGrow: s.durationMs }}
              className={'min-w-px basis-0 rounded-sm ' + colour} />;
          })}
        </div>
      </div>)}
      <p className={hint}>Bars show relative duration. Teal marks an authorised edit, amber needs review and red indicates a failed check on the revision.</p>
    </div>
    <div className="divide-y divide-stone-100">
      {!rows.length && <p className="py-3">No segments match this filter.</p>}
      {rows.map(({ segment: s, score, before, label, unexpected }) => {
        const change = score.changed === null ? 'Missing fingerprint' : unexpected ? 'Unexpected edit' :
          score.changed ? 'Authorised edit' : 'Unchanged';
        return <details key={s.id}>
          <summary className="cursor-pointer py-3">
            <span className="float-right ml-2"><Badge tone={score.status === 'FAIL' ? 'fail' : score.status === 'PASS' ? 'ok' : 'hold'}>{score.status}</Badge></span>
            <span className="font-medium">{s.title}</span>
            <span className={'mt-1 block tabular-nums ' + hint}>
              {label} · {clock(s.startMs)} · {change}
              {score.shiftMs !== 0 && ' · Start ' + offset(score.shiftMs)}
              {s.durationMs !== before.durationMs && ' · Length ' + offset(s.durationMs - before.durationMs)}
            </span>
          </summary>
          <div className="mb-4 rounded-xl bg-stone-50 p-3">
            <Rows items={[
              ['Permitted to change', allowed.includes(s.id) ? 'Yes' : 'No'],
              ['Start', clock(before.startMs) + ' → ' + clock(s.startMs)],
              ['Duration', clock(before.durationMs) + ' → ' + clock(s.durationMs)],
              ['Chapter', s.chapterMs === null ? '—' : clock(s.chapterMs) + ' · ' + s.chapterTitle],
              ['Observed start', s.cutMs === null ? 'Missing' : clock(s.cutMs)],
              ['Audio offset', score.driftMs === null ? 'Missing' : score.driftMs + ' ms'],
              ['Appearances checked', s.appearances.filter(a => a.observed !== null).length + ' / ' + s.appearances.length],
            ]} />
            {cut.findings.filter(f => f.segmentId === s.id).map((f, i) =>
              <p key={i} className={'mt-3 ' + caution}>{f.status} · {f.message}</p>)}
          </div>
        </details>;
      })}
    </div>
  </section>;
}

const micros = (n: number) => 'US$' + (n / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

function Receipts({ data }: { data: Evidence }) {
  const { audit } = data;
  return <section className={orderCard}>
    <h2 className={title}>Production history</h2>
    <Figures items={[
      ['Calls matched', audit.matchedCalls + ' / ' + audit.expectedCalls],
      ['Recorded spend', micros(audit.spentMicros)],
      ['Pending exposure', micros(audit.pendingMicros)],
      ['Contribution', audit.contributionCents === null ? 'Unknown' : money(audit.contributionCents)],
    ]} />
    {audit.versions.map(v => <div key={v.version} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-stone-100 pt-3">
      <div>
        <h3 className="font-semibold">{v.version}</h3>
        <p className={hint}>{v.calls} calls · {v.failed} failed · {v.retries} retries</p>
      </div>
      <p className="tabular-nums">{micros(v.spentMicros)} spent · {micros(v.pendingMicros)} pending</p>
    </div>)}
    <p className={hint}>Totals include retries. Confirm any outstanding amounts with the provider before relying on contribution.</p>
  </section>;
}

function EpisodeOverview({ data }: { data: Evidence }) {
  const { audit, comparison: { candidate, baseline, shifted, changed, unexpected } } = data;
  return <section aria-live="polite" className="space-y-4 rounded-2xl bg-slate-900 p-4 text-white sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold leading-snug">{data.example ? 'Synthetic example' :
        candidate.cut.source === 'demo' ? 'Imported rehearsal' : 'Imported evidence'}</h2>
      <span className="text-sm font-medium tabular-nums">{clock(baseline.cut.media.durationMs)} → {clock(candidate.cut.media.durationMs)}</span>
    </div>
    <Figures items={[
      ['Original QA', baseline.status], ['Revision QA', candidate.status],
      ['Cut & receipts', audit.status], ['Unexpected edits', unexpected.length],
    ]} />
    <p className="text-teal-100">{changed.length} changed · {shifted.length} shifted · {candidate.cut.media.chapterCount} chapters</p>
    {data.example && <p className="text-slate-200">The repair adds 15 seconds to story three. The following segments start later with their original content intact.</p>}
    <p className="text-xs leading-relaxed text-slate-300">This review never releases a master. Confirm the actual file with the local verifier and check the reviewer’s observations.</p>
  </section>;
}

function EpisodeReview({ data, digest, update, replace, busy, error, load }: {
  data: Evidence; digest: string; update: (s: string) => void; replace: () => void;
  busy: boolean; error: string; load: (files: LocalFile[]) => void;
}) {
  const { audit, comparison: { baseline, candidate } } = data;
  return <>
    <EpisodeOverview data={data} />
    <section className={orderCard}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={title}>Check a delivery</h2>
        <div className="flex flex-wrap gap-2">
          <label className={button + ' inline-flex cursor-pointer items-center focus-within:outline-2 focus-within:outline-teal-700'}>
            Import evidence files
            <input type="file" accept=".json,application/json" multiple className="sr-only" disabled={busy}
              onChange={e => {
                const files = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = '';
                if (files.length) load(files);
              }} />
          </label>
          <button type="button" disabled={busy} className={button} onClick={replace}>
            {data.example ? 'Reset example' : 'Clear files'}
          </button>
        </div>
      </div>
      <p className={hint}>Choose baseline.json, candidate.json, inventory.json and ledger.json together. All four stay in this tab and clear when you leave.</p>
      {busy && <p role="status">Checking files…</p>}
      {error && <p role="alert" className={caution}>{error} Previous results remain on screen.</p>}
      <label className="block font-medium">Delivery SHA-256
        <input className={orderField + ' font-mono'} value={digest} autoComplete="off" autoCapitalize="none"
          spellCheck={false} disabled={busy} onChange={e => update(e.currentTarget.value)} aria-describedby="delivery-help"
          aria-invalid={!!digest && !data.digest} />
      </label>
      <p id="delivery-help" className={hint}>
        {data.example ? 'The example includes a synthetic digest. Edit it to try a different delivery.' :
          'Paste the 64 hexadecimal characters from an independent check of the file intended for delivery.'}
        {' '}The browser compares your entry with the supplied records. It never reads the video.
      </p>
      {digest && !data.digest && <p className={caution}>Enter a full SHA-256 digest using 64 hexadecimal characters.</p>}
      <details>
        <summary className={link + ' cursor-pointer'}>How to verify the video file</summary>
        <p>In an isolated checkout, use absolute paths. For test files run the fixture command with a new directory.</p>
        <code className="my-2 block rounded-lg bg-stone-100 p-3 text-xs">pnpm --silent studio:pilot fixture /absolute/newdir</code>
        <p>Keep the approved assignment and call inventory independent of the editor. Run the verifier on both closed masters.</p>
        <code className="mt-2 block rounded-lg bg-stone-100 p-3 text-xs">pnpm --silent studio:pilot verify BASELINE.json CANDIDATE.json INVENTORY.json LEDGER.json MASTER.mp4 ORIGINAL.mp4</code>
      </details>
    </section>
    {!!audit.blockers.length && <section className={orderCard}>
      <h2 className={title}>Delivery blockers</h2>
      <ul className="space-y-2">{audit.blockers.map((reason, i) => <li className={caution} key={i}>{reason}</li>)}</ul>
    </section>}
    <Receipts data={data} />
    <section className={orderCard}>
      <h2 className={title}>Continuity &amp; timing</h2>
      <Figures items={[
        ['Observed checks', candidate.metrics.observed + ' / ' + candidate.metrics.planned],
        ['Peak drift', candidate.metrics.maxDriftMs === null ? 'Missing' : candidate.metrics.maxDriftMs + ' ms'],
        ['Overall drift', candidate.metrics.cumulativeDriftMs === null ? 'Missing' : candidate.metrics.cumulativeDriftMs + ' ms'],
        ['Findings', candidate.findings.length],
      ]} />
      {candidate.findings.filter(f => !f.segmentId).map((item, i) =>
        <p key={i} className={caution}>{item.status} · {item.message}</p>)}
      {baseline.findings.length > 0 && <details>
        <summary className="min-h-11 cursor-pointer py-3 font-medium">Original findings · {baseline.findings.length}</summary>
        {baseline.findings.map((f, i) => <p key={i} className={hint}>{f.status} · {f.segmentId ?? 'Episode'} · {f.message}</p>)}
      </details>}
    </section>
    <Timeline key={candidate.cut.media.sha256 + data.digest} data={data} />
  </>;
}

const labels = {
  priceCents: 'Episode price ($)', orderCapCents: 'Order limit ($)', callCapCents: 'Call limit ($)',
  monthCapCents: 'Monthly limit ($)', weeklyMinutes: 'Weekly minutes', revisionLimit: 'Included revisions',
};
type Field = keyof PilotSettings;
type Draft = Record<Field, string>;
const keys = Object.keys(labels) as Field[];
const show = (k: Field, n: number) => String(k.endsWith('Cents') ? n / 100 : n);
export const pilotDraft = (s: PilotSettings): Draft => Object.fromEntries(keys.map(k => [k, show(k, s[k])])) as Draft;

export function readPilot(draft: Draft) {
  const settings = { ...pilotDefaults };
  const errors: Partial<Draft> = {};
  for (const k of keys) {
    const [min, max] = pilotLimits[k];
    const value = draft[k].trim();
    const usd = k.endsWith('Cents');
    const n = usd ? decimalCents(value) : /^\d+$/.test(value) ? Number(value) : null;
    if (n === null || !Number.isSafeInteger(n) || n < min || n > max) {
      errors[k] = 'Enter ' + (usd ? 'a USD amount with up to two decimals' : 'a whole number') +
        ' from ' + show(k, min) + ' to ' + show(k, max) + '.';
    } else settings[k] = n;
  }
  return { errors, settings, valid: !Object.keys(errors).length };
}

function Settings({ draft, setDraft, apply }: { draft: Draft; setDraft: (d: Draft) => void; apply: (s: PilotSettings) => void }) {
  const { valid, settings, errors } = readPilot(draft);
  return <details className={orderCard}>
    <summary className="min-h-11 cursor-pointer py-3 font-medium">Edit rehearsal settings</summary>
    <p className={hint}>Amounts are in USD. Test a lower order limit or remove a revision to see where the workflow stops. Only the local simulation changes.</p>
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (valid) apply(settings); }}>
      <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
        {keys.map(k => <label key={k} className="min-w-0 font-medium">
          {labels[k]}
          <input type="text" name={k} inputMode={k.endsWith('Cents') ? 'decimal' : 'numeric'} maxLength={16}
            className={orderField} value={draft[k]} onChange={e => setDraft({ ...draft, [k]: e.currentTarget.value })}
            aria-invalid={!!errors[k]} aria-describedby={errors[k] ? k + '-error' : undefined} />
          {errors[k] && <span id={k + '-error'} className="mt-1 block text-xs text-rose-800">{errors[k]}</span>}
        </label>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!valid} className={primary + ' min-h-11'}>Run rehearsal</button>
        <button type="button" className={button} onClick={() => apply(pilotDefaults)}>Restore defaults</button>
      </div>
    </form>
  </details>;
}

function Scenario({ row: r, first }: { row: PilotScenario; first: boolean }) {
  const caption = !r.passed ? 'Failed' : r.outcome === 'HELD' ? 'Correct hold' : 'Passed';
  return <details open={first}>
    <summary className="cursor-pointer py-4">
      <span className="float-right ml-2"><Badge tone={!r.passed ? 'fail' : r.outcome === 'HELD' ? 'hold' : 'ok'}>{caption}</Badge></span>
      <span className="font-semibold">{r.name}</span>
      <span className={'mt-1 block ' + hint}>{r.outcome} · {money(r.spentCents)} spent</span>
    </summary>
    <div className="mb-4 space-y-4 rounded-xl bg-stone-50 p-3 sm:p-4">
      <p><strong>Expected</strong> · {r.expected}</p>
      <p><strong>Observed</strong> · {r.reason}</p>
      <Figures items={[
        ['Attempts', r.attempts], ['Repairs', r.repairs], ['Deliveries', r.deliveries], ['Settlements', r.settlements],
      ]} />
      <Rows items={[
        ['Recorded spend', money(r.spentCents)], ['Pending exposure', money(r.pendingCents)],
        ['Customer funds held', money(r.heldCents)],
        ['Contribution', r.contributionCents === null ? 'Unsettled' : money(r.contributionCents)],
      ]} />
      {r.events.length > 0 && <details>
        <summary className="min-h-11 cursor-pointer py-3 font-medium text-teal-800">Order journey · {r.events.length} events</summary>
        <ol className="ml-2 border-l border-stone-300 pl-4">
          {r.events.map((event, index) => <li key={index} className="relative space-y-1 pb-4 last:pb-0">
            <span aria-hidden className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-teal-700" />
            <h4 className="font-medium">{index + 1}. {event.stage}</h4>
            <p>{event.detail}</p>
            <p className={hint}>{money(event.spentCents)} spent · {money(event.pendingCents)} pending</p>
          </li>)}
        </ol>
      </details>}
    </div>
  </details>;
}

function CustomerRehearsal({ report: r, draft, setDraft, apply, pending }: {
  report: PilotReport; draft: Draft; setDraft: (d: Draft) => void; apply: (s: PilotSettings) => void; pending: boolean;
}) {
  const [filter, setFilter] = useState<'All' | 'Correct holds' | 'Failed'>('All');
  const held = r.scenarios.filter(row => row.passed && row.outcome === 'HELD');
  const rows = filter === 'All' ? r.scenarios : filter === 'Correct holds' ? held : r.scenarios.filter(row => !row.passed);
  return <>
    <section aria-live="polite" className="space-y-4 rounded-2xl bg-slate-900 p-4 text-white sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Simulated orders</h2>
        <Badge tone="hold">Launch blocked</Badge>
      </div>
      <Figures items={[
        ['Checks passed', r.passed + ' / ' + r.scenarios.length], ['Failed', r.failed],
        ['Correct holds', held.length], ['Client slots', r.slots],
      ]} />
      <p className="text-teal-100">{money(r.settings.priceCents)} per episode · {money(r.settings.orderCapCents)} order limit</p>
      <p className="text-xs leading-relaxed text-slate-300">Each scenario starts fresh with synthetic data. No real payments, provider calls or deliveries occur.</p>
    </section>
    {pending && <p role="status" className={caution}>Settings changed. Run the rehearsal to update the displayed results and enable export.</p>}
    <Settings draft={draft} setDraft={setDraft} apply={s => { setFilter('All'); apply(s); }} />
    <section className={orderCard}>
      <h2 className={title}>Launch blockers</h2>
      <ul className="space-y-2">{r.blockers.map((b, i) => <li key={i} className={caution}>{b}</li>)}</ul>
    </section>
    <section className={orderCard}>
      <h2 className={title}>50 simultaneous requests</h2>
      <div aria-hidden className="flex h-2 overflow-hidden rounded-full bg-stone-200">
        <div className="bg-teal-700" style={{ width: r.accepted * 2 + '%' }} />
      </div>
      <Figures items={[
        ['Accepted', r.accepted], ['Waitlisted', r.waitlisted], ['Reserved', money(r.reservedCents)],
        ['Personal minutes', r.personalMinutes],
      ]} />
      <p className={hint}>The simulation processes the requests in order and protects two weekly personal episodes before accepting customer work.</p>
    </section>
    <section className={orderCard}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={title}>Scenario results</h2>
        <Switch label="Visible scenarios" options={['All', 'Correct holds', 'Failed'] as const} value={filter} change={setFilter} />
      </div>
      <p className={hint}>A correct hold means the system stopped an unsafe order as expected. Open a scenario to inspect the order journey.</p>
      <div key={JSON.stringify(r.settings)} className="divide-y divide-stone-200">
        {rows.length === 0 && <p>No scenarios match this filter.</p>}
        {rows.map((row, index) => <Scenario key={row.id} row={row} first={index === 0} />)}
      </div>
    </section>
  </>;
}

// Export only verdicts and numeric aggregates. Neither asserted digests nor a
// matched local audit may be used as proof of delivery or release authority.
export function readinessSummary(data: Evidence, report: PilotReport) {
  const { candidate, baseline, shifted, changed, unexpected } = data.comparison;
  const { audit } = data;
  return {
    schema: 'studio.readiness.summary.v1', launch: 'HOLD', mediaVerified: false,
    episode: {
      source: candidate.cut.source, baseline: baseline.status, revision: candidate.status,
      durationMs: candidate.cut.media.durationMs, metrics: candidate.metrics,
      changed: changed.length, shifted: shifted.length, unexpected: unexpected.length,
      segments: candidate.segments.map(({ status, shiftMs, changed, driftMs }, i) =>
        ({ number: i + 1, status, shiftMs, changed, driftMs })),
      audit: audit.status, blockers: audit.blockers.length, calls: audit.expectedCalls, matched: audit.matchedCalls,
      spentMicros: audit.spentMicros, pendingMicros: audit.pendingMicros, contributionCents: audit.contributionCents,
    },
    rehearsal: {
      source: report.source, settings: report.settings, passed: report.passed, failed: report.failed,
      accepted: report.accepted, waitlisted: report.waitlisted, blockers: report.blockers.length,
      scenarios: report.scenarios.map(({ id, outcome, passed, attempts, spentCents, pendingCents, deliveries, settlements }) =>
        ({ id, outcome, passed, attempts, spentCents, pendingCents, deliveries, settlements })),
    },
  };
}

function Readiness() {
  const [page, select] = useState<'Episode check' | 'Customer rehearsal'>('Episode check');
  const [data, setData] = useState(exampleReadiness);
  const [digest, setDigest] = useState(data.digest);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(pilotDefaults);
  const [draft, setDraft] = useState(() => pilotDraft(pilotDefaults));
  const report = useMemo(() => runStudioPilot(settings), [settings]);
  const pending = keys.some(k => draft[k] !== show(k, settings[k]));

  function apply(s: PilotSettings) {
    setSettings(s);
    setDraft(pilotDraft(s));
  }

  function replace(next: Evidence) {
    setData(next);
    setDigest(next.digest);
    setError('');
  }

  async function load(files: LocalFile[]) {
    setError('');
    setBusy(true);
    try {
      replace(await importReadiness(files));
    } catch (err) {
      setError(err instanceof Error && err.constructor === Error ? err.message : 'Could not verify these files.');
    } finally {
      setBusy(false);
    }
  }

  function update(text: string) {
    setDigest(text);
    setError('');
    try {
      setData(checkDigest(data, text));
    } catch {
      setData(checkDigest(data, ''));
      setError('Check the delivery record and the receipt amounts.');
    }
  }

  return <div className="mx-auto max-w-5xl space-y-4 text-sm text-stone-900 wrap-anywhere">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <nav className="flex flex-wrap gap-x-4" aria-label="Owner tools">
          <Link to="/command" className={link}>← Command centre</Link>
          <Link to="/episode-qa" className={link}>Episode QA</Link>
          <Link to="/economics" className={link}>Economics</Link>
        </nav>
        <h1 className="text-2xl font-semibold tracking-tight">Production readiness</h1>
        <p className="mt-1 text-stone-600">Review a specific delivery and test the customer workflow separately.</p>
      </div>
      <button type="button" className={button} disabled={busy || pending || !!error}
        onClick={() => download(readinessSummary(data, report))}>Download summary</button>
    </header>
    <Switch label="Readiness views" options={['Episode check', 'Customer rehearsal'] as const} value={page} change={select} />
    {page === 'Episode check' ?
      <EpisodeReview {...{ data, digest, update, busy, error, load }} replace={() => replace(exampleReadiness())} /> :
      <CustomerRehearsal {...{ report, draft, setDraft, apply, pending }} />}
    <p className={hint}>{pending ? 'Run the customer rehearsal to export your updated settings.' :
      error ? 'Resolve the episode import or reset the example to export a summary.' :
      'The summary covers both views, including costs and rehearsal settings. It omits titles, customer details, fingerprints and individual receipts. Keep it private.'}</p>
  </div>;
}
