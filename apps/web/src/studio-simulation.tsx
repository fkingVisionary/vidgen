import {
  simulateStudio, simulationLimits, simulationSizes, studioScenario, stressedStudioScenario,
  type SimulationField, type StudioProjection, type StudioScenario,
} from '@docengine/core';
import { useId, useMemo, useState } from 'react';
import { input, primary, secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const control = ' min-h-11';
const labels: Record<SimulationField, string> = {
  monthlyPriceCents: 'Monthly plan ($)', generationCents: 'First cut ($)', videos: 'Videos per subscriber',
  budgetCents: 'Generation cap ($)', newCustomers: 'New subscribers', churnPercent: 'Churn (%)',
  acquisitionCents: 'Cost per signup ($)', deliveryCents: 'Delivery and labour per video ($)',
  overheadCents: 'Fixed monthly costs ($)', feeBps: 'Processing fee (%)',
  feeCents: 'Fixed fee per plan ($)', payoutDays: 'Payout delay (days)',
  workers: 'Total workers', protectedWorkers: 'Workers for own channels', hours: 'First cut (hours)',
  deadlineDays: 'Delivery window (days)', urgentPercent: 'Half-length deadlines (%)',
  requestedRevisions: 'Changes requested when revising', revisionLimit: 'Changes allowed per order',
  revisionPercent: 'Orders needing changes (%)', priceRisePercent: 'Provider price rise (%)',
  interruptedPercent: 'Worker restarts (%)', failurePercent: 'Failed first cuts (%)',
  providerHours: 'Provider outage (hours)', databaseHours: 'Database outage (hours)',
  duplicatePayments: 'Extra payment webhooks per subscriber', duplicateNotices: 'Repeated settlements per delivery',
  foreignAttempts: 'Wrong-account attempts per delivery',
};
const groups: { name: string; fields: SimulationField[] }[] = [
  { name: 'Plan and production', fields: ['monthlyPriceCents', 'videos', 'generationCents', 'budgetCents'] },
  { name: 'Subscriber changes and expenses', fields: [
    'newCustomers', 'churnPercent', 'acquisitionCents', 'overheadCents', 'deliveryCents', 'feeBps', 'feeCents', 'payoutDays',
  ] },
  { name: 'Capacity and deadlines', fields: ['workers', 'protectedWorkers', 'hours', 'deadlineDays', 'urgentPercent'] },
  { name: 'Disruptions, retries and revisions', fields: [
    'priceRisePercent', 'failurePercent', 'providerHours', 'databaseHours', 'interruptedPercent',
    'revisionPercent', 'requestedRevisions', 'revisionLimit', 'duplicatePayments', 'duplicateNotices', 'foreignAttempts',
  ] },
];

const fields = Object.keys(simulationLimits) as SimulationField[];
type Draft = Record<SimulationField, string>;
const scale = (key: SimulationField) => key.endsWith('Cents') || key === 'feeBps' ? 100 : 1;
const draftOf = (model: StudioScenario) =>
  Object.fromEntries(fields.map(key => [key, String(model[key] / scale(key))])) as Draft;

/** Keep incomplete edits intact. Never display projected results for a stale or rounded input. */
export function readScenario(customers: StudioScenario['customers'], values: Draft) {
  const errors: Partial<Record<SimulationField, string>> = {};
  const model = { ...studioScenario, customers };
  for (const key of fields) {
    const [min, max] = simulationLimits[key];
    const unit = scale(key);
    const raw = values[key].trim();
    const valid = unit === 1 ? /^\d+$/ : /^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/;
    const amount = Math.round(Number(raw) * unit);
    if (!valid.test(raw) || amount < min || amount > max) {
      errors[key] = 'Enter ' + (unit === 1 ? 'a whole number' : 'a number with up to two decimals') +
        ' from ' + min / unit + ' to ' + max / unit + '.';
    } else model[key] = amount;
  }
  if (!errors.protectedWorkers && !errors.workers && model.protectedWorkers > model.workers) {
    errors.protectedWorkers = 'Reserve no more than the total worker count.';
  }
  if (!errors.monthlyPriceCents && !errors.videos && model.monthlyPriceCents < model.videos) {
    errors.monthlyPriceCents = 'Allow at least one cent per delivery.';
  }
  return { model, errors, valid: Object.keys(errors).length === 0 };
}

const percent = (value: number | null) => value === null ? 'No sales' : (value * 100).toFixed(1) + '%';

function Figures({ rows }: { rows: [string, number | string][] }) {
  return (
    <dl className="space-y-1 tabular-nums">
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap justify-between gap-x-2 py-0.5">
          <dt className={hint}>{label}</dt>
          <dd className="font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function CashCurve({ result }: { result: StudioProjection }) {
  const [day, setDay] = useState(30);
  const selected = result.days[day - 1]!;
  const peak = Math.max(1, ...result.days.map(row => Math.abs(row.cashCents)));
  return (
    <div className="space-y-2">
      <h4 className="font-semibold">Cash after payouts</h4>
      <p className={hint}>Daily balances from a zero opening balance. Select a day to inspect receipts and costs.</p>
      <div className="relative flex h-24 items-stretch gap-px" aria-hidden="true">
        <div className="absolute inset-x-0 top-1/2 h-px bg-stone-300" />
        {result.days.map(row => {
          const positive = row.cashCents >= 0;
          const height = Math.abs(row.cashCents) / peak * 48;
          return (
            <div key={row.day} className={'relative min-w-0 flex-1 ' + (row.day === day ? 'bg-stone-200' : '')}>
              <div className={'absolute inset-x-0 ' + (positive ? 'bottom-1/2 bg-teal-700' : 'top-1/2 bg-amber-700')}
                style={{ height: height + '%' }} />
            </div>
          );
        })}
      </div>
      <label className="block text-xs font-medium">
        Day {day} of 30 · {formatCents(selected.cashCents)}
        <input aria-label="Cash flow day" type="range" min={1} max={30} step={1} value={day}
          onChange={event => setDay(Number(event.target.value))} className="block h-11 w-full accent-teal-800" />
      </label>
      <Figures rows={[
        ['Paid out to studio', formatCents(selected.receivedCents)], ['Expenses', formatCents(selected.spendCents)],
        ['Videos delivered', selected.delivered], ['Awaiting payout at month end', formatCents(result.outstandingCents)],
      ]} />
    </div>
  );
}

function Projection({ model }: { model: StudioScenario }) {
  const r = useMemo(() => simulateStudio(model), [model]);
  const badges = [
    ['Monthly result', formatCents(r.netCents)], ['Cash required', formatCents(r.workingCapitalCents)],
    ['Break-even subscribers', r.breakEvenCustomers ?? 'Not covered'], ['Delivered', r.delivered + ' of ' + r.demand],
  ];
  return (
    <div className="space-y-4">
      <div className="space-y-2 rounded-xl bg-[#102a35] p-4 text-white">
        <p className="text-xs font-medium text-teal-100">
          {model.customers} opening − {r.lost} lost + {model.newCustomers} new = {r.active} active
        </p>
        <p className="text-xs text-teal-100">
          Retention {percent(r.retentionRate)} · Growth {percent(r.growthRate)} · {r.complete} plans fulfilled in full
        </p>
        <dl className="grid grid-cols-1 gap-3 min-[440px]:grid-cols-2 lg:grid-cols-4" role="status">
          {badges.map(([label, amount]) => <div key={label} className="min-w-0">
            <dt className="text-xs text-slate-200">{label}</dt>
            <dd className="text-lg font-semibold tracking-tight tabular-nums">{amount}</dd>
          </div>)}
        </dl>
      </div>
      {(r.overBudget > 0 || r.declined > 0 || r.failures > 0 || r.late > 0 || r.pending > 0) &&
        <div className="space-y-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          {!!r.unserved && <p>{r.unserved} of {r.active} subscribers received no videos this month.</p>}
          {!!r.overBudget && <p>{r.overBudget} blocked by the generation cap. Try fewer videos per subscriber.</p>}
          {!!r.declined && <p>{r.declined} outside available hours or deadlines. Try a longer window or more workers.</p>}
          {!!r.failures && <p>{r.failures} failed cuts consumed {formatCents(r.failureCents)}.</p>}
          {!!r.late && <p>{r.late} deliveries arrived late after revisions or restarts.</p>}
          {!!r.pending && <p>{r.pending} unfinished at month end, with {formatCents(r.pendingAuthorisedCents)} reserved.</p>}
        </div>}
      <div className="grid min-w-0 gap-5 md:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <h4 className="font-semibold">Monthly economics</h4>
          <Figures rows={[
            ['Package value', formatCents(r.bookedCents)], ['Unearned credit', formatCents(r.unearnedCents)],
            ['Earned sales', formatCents(r.earnedCents)], ['Generation', formatCents(r.generationCents)],
            ['Delivery and labour', formatCents(r.deliveryCents)], ['Gross profit', formatCents(r.grossCents)],
            ['Gross margin', percent(r.grossMargin)], ['Processing fees', formatCents(r.feesCents)],
            ['Contribution', formatCents(r.contributionCents)], ['Contribution margin', percent(r.contributionMargin)],
            ['Acquisition', formatCents(r.acquisitionCents)], ['Fixed costs', formatCents(model.overheadCents)],
          ]} />
        </div>
        <CashCurve result={r} />
      </div>
      <div className="space-y-2 rounded-xl bg-stone-50 p-3">
        <h4 className="font-semibold">Production pressure</h4>
        <div className="grid gap-x-6 md:grid-cols-2">
          <Figures rows={[
            ['Peak queue', r.maxQueue], ['Customer hours used', r.busyHours + ' of ' + r.availableHours],
            ['Hours set aside for own channels', r.protectedHours], ['Hours offline', r.outage],
            ['Payment webhooks ignored', r.ignoredPayments],
            ['Peak generation commitment', formatCents(r.peakAuthorisedCents)],
          ]} />
          <Figures rows={[
            ['Bounded restarts', r.interruptions], ['Changes completed', r.revisions],
            ['Changes over limit', r.excess], ['Revision spend included', formatCents(r.revisionCents)],
            ['Repeated settlements ignored', r.duplicates], ['Wrong-account writes denied', r.denied],
          ]} />
        </div>
        <p className={hint}>These counts come from a simulated queue and ledger. They cannot verify live isolation, billing or throughput.</p>
      </div>
    </div>
  );
}

function Calculator() {
  const id = useId();
  const [customers, setCustomers] = useState(studioScenario.customers);
  const [draft, setDraft] = useState(() => draftOf(studioScenario));
  const { model, valid, errors } = useMemo(() => readScenario(customers, draft), [customers, draft]);
  const reset = (next: StudioScenario) => {
    setCustomers(next.customers);
    setDraft(draftOf(next));
  };
  return (
    <div className="space-y-4 pb-5">
      <p className={hint}>Explore 30 days in USD with fictional subscribers. Edits stay on this page and never change studio settings, send orders or spend credits.</p>
      <div className="flex flex-wrap gap-2">
        <button className={secondary + control} type="button" onClick={() => reset(studioScenario)}>Reset example</button>
        <button className={secondary + control} type="button" onClick={() => reset(stressedStudioScenario)}>Load 500-customer stress test</button>
      </div>
      <fieldset className="min-w-0">
        <legend className="mb-1 text-sm font-semibold">Opening subscribers</legend>
        <div className="grid grid-cols-4 gap-2">
          {simulationSizes.map(n => <button type="button" key={n} aria-pressed={customers === n}
            className={(customers === n ? primary : secondary) + control} onClick={() => setCustomers(n)}>{n}</button>)}
        </div>
      </fieldset>
      <div className="divide-y divide-stone-200">
        {groups.map(({ name, fields }, index) => {
          const grid = <div className="grid min-w-0 grid-cols-1 gap-3 pb-3 min-[440px]:grid-cols-2 lg:grid-cols-4">
            {fields.map(key => (
              <label key={key} className="flex min-w-0 flex-col justify-end text-xs font-medium text-stone-700">
                {labels[key]}
                <input className={input + ' min-h-11 text-base aria-invalid:border-red-700'} value={draft[key]}
                  inputMode={scale(key) === 1 ? 'numeric' : 'decimal'} autoComplete="off" maxLength={16}
                  aria-label={labels[key]} aria-invalid={!!errors[key]} aria-describedby={errors[key] ? id + key : undefined}
                  onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
                {errors[key] && <span className="mt-1 text-xs text-red-800" id={id + key}>{errors[key]}</span>}
              </label>
            ))}
          </div>;
          return index === 0 ? <div key={name}>{grid}</div> :
            <details key={name}>
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
                {name}{fields.some(k => errors[k]) && <span className="text-red-800"> · Check inputs</span>}
              </summary>
              {grid}
            </details>;
        })}
      </div>
      {valid ? <Projection model={model} /> : <p role="alert" className="text-sm text-red-800">Fix the highlighted inputs to calculate this scenario.</p>}
      <details className={hint}>
        <summary className="min-h-11 cursor-pointer py-3 font-medium underline">How the model works</summary>
        <div className="space-y-2">
          <p>Churn applies to opening subscribers. New customers join on day one. Each requests a video at the start of each equal part of the month. The shortest remaining deadline goes first. The queue declines first cuts that cannot fit before the deadline or month end.</p>
          <p>Provider and database outages run back to back at the start of the month. Price increases apply all month. Each job reserves its maximum including allowed revisions. Each change costs a quarter of a first cut and adds a quarter of the production time, rounded up. A restart adds one hour with the same receipt.</p>
          <p>Failures spend the first cut. All generation costs are paid at the start of work, including work in progress. Repeated payment notices for the same purchase fund a plan once. Processing fees apply once per funded plan. Only completed deliveries earn their fraction of the plan. Other funds stay unavailable.</p>
          <p>Cash required covers the largest shortfall before daily payouts. Fixed costs, processing fees and acquisition are paid on day one. Monthly result deducts these plus production, delivery and labour from earned sales, before tax. Enter infrastructure and other expenses in fixed costs.</p>
          <p>Break-even divides fixed and acquisition costs by contribution per active subscriber at the simulated delivery rate. It assumes that rate holds as demand changes. A nonpositive contribution cannot cover additional fixed costs.</p>
        </div>
      </details>
    </div>
  );
}

export function StudioSimulation() {
  const { workspace, user } = useStudioSession();
  if (user?.role !== 'OWNER' || workspace.kind !== 'customer' || !['sandbox', 'stripe_test'].includes(workspace.billing ?? '')) return null;
  return (
    <details className="min-w-0 rounded-2xl border border-stone-200 bg-white px-4 text-sm wrap-anywhere sm:px-5">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">
        Business simulator <span className="font-normal text-stone-600"> · 30 days · Fictional data</span>
      </summary>
      <Calculator key={workspace.id + user.id} />
    </details>
  );
}
