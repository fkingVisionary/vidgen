import {
  analyseEconomics, economicDefaults, economicDemo, economicLimits, economicTemplate,
  maxEconomicBytes, parseEconomicJson, parseEconomicLedger,
  type EconomicBreakdown, type EconomicLedger, type EconomicPrice, type EconomicReport, type EconomicScenario,
} from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { request } from './api.ts';
import { primary, secondary } from './components/ui.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents as money } from './studio-billing.ts';
import { decimalCents, orderCard, orderField } from './studio-orders.ts';

const hint = 'text-xs leading-relaxed text-stone-600';
const title = 'text-base font-semibold tracking-tight';
const caution = 'rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-950';
const good = 'rounded-xl bg-teal-50 px-3 py-2 text-sm text-teal-950';
const link = 'inline-flex min-h-11 items-center font-medium text-teal-800 underline underline-offset-4';
const button = secondary + ' min-h-11';
type View = { report: EconomicReport };
type Field = keyof EconomicScenario;
type Draft = Record<Field, string>;
type Errors = Partial<Draft>;
const fields: Record<Field, string> = {
  episodeMinutes: 'Episode minutes', offerCents: 'Episode price ($)', targetMarginBps: 'Target margin (%)',
  feeBps: 'Processing fee (%)', fixedFeeCents: 'Fixed fee ($)', revisionLimit: 'Revisions included', reserveBps: 'Cost buffer (%)',
  monthlyPlanCents: 'Plan price ($/month)', planEpisodes: 'Episodes per month',
  weeklyWorkMinutes: 'Work minutes per week', weeklyOrders: 'Client episodes per week',
  creditCents: 'Provider credit ($)', cashCents: 'Operating cash ($)', payoutDays: 'Payout delay (days)',
};
const groups: [string, Field[]][] = [
  ['Per episode', ['episodeMinutes', 'offerCents', 'revisionLimit', 'reserveBps', 'targetMarginBps']],
  ['Monthly plan & processing', ['monthlyPlanCents', 'planEpisodes', 'feeBps', 'fixedFeeCents']],
  ['Weekly schedule & available funds', ['weeklyWorkMinutes', 'weeklyOrders', 'creditCents', 'cashCents', 'payoutDays']],
];
const keys = Object.keys(fields) as Field[];
const decimal = (key: Field) => key.endsWith('Cents') || key.endsWith('Bps');
const display = (key: Field, n: number) => String(n / (decimal(key) ? 100 : 1));
export const economicsDraft = (model: EconomicScenario) =>
  Object.fromEntries(keys.map(k => [k, display(k, model[k])])) as Draft;

/** USD and percentage inputs both have two decimal places. Never round an invalid price to fit. */
export function readAssumptions(draft: Draft) {
  const model = { ...economicDefaults };
  const errors: Errors = {};
  for (const key of keys) {
    const [min, max] = economicLimits[key];
    const text = draft[key].trim();
    const n = decimal(key) ? decimalCents(text) : /^\d+$/.test(text) ? Number(text) : null;
    if (n === null || !Number.isSafeInteger(n) || n < min || n > max) {
      errors[key] = 'Enter ' + (decimal(key) ? 'a number with up to two decimal places' : 'a whole number') +
        ' from ' + display(key, min) + ' to ' + display(key, max) + '.';
    } else model[key] = n;
  }
  if (!errors.feeBps && !errors.targetMarginBps && model.feeBps + model.targetMarginBps >= 10_000) {
    errors.targetMarginBps = 'Target margin plus processing fee must be below 100%.';
  }
  return { model, errors, valid: !Object.keys(errors).length };
}

export async function importReceipts(file: Pick<File, 'size' | 'arrayBuffer'>) {
  if (file.size > maxEconomicBytes) throw new Error('Choose a file up to ' + maxEconomicBytes / 1_048_576 + ' MiB.');
  let body: string;
  try {
    body = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error('Choose a readable UTF-8 file.');
  }
  return parseEconomicJson(body);
}

export function economicSummary({ accounts, history, ...report }: EconomicReport) {
  return { schema: 'studio.economics.summary.v1', currency: 'USD', ...report };
}

function download(filename: string, data: unknown, compact = false) {
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, compact ? 0 : 2)], { type: 'application/json' }));
  anchor.download = filename + '.json';
  anchor.href = url;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function Assumptions({ model, change }: { model: EconomicScenario; change: (next: EconomicScenario) => void }) {
  const [draft, edit] = useState(() => economicsDraft(model));
  const [errors, show] = useState<Errors>({});
  const container = useRef<HTMLDetailsElement>(null);
  const pending = keys.some(key => draft[key] !== display(key, model[key]));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = readAssumptions(draft);
    show(next.errors);
    if (!next.valid) {
      const key = Object.keys(next.errors)[0]!;
      event.currentTarget.querySelector<HTMLInputElement>('input[name="' + key + '"]')?.focus();
      return;
    }
    change(next.model);
    edit(economicsDraft(next.model));
    if (container.current) {
      container.current.open = false;
      container.current.querySelector('summary')?.focus({ preventScroll: true });
      container.current.scrollIntoView({ block: 'start' });
    }
  }
  return <details ref={container} className={orderCard + ' scroll-mt-20 !py-0'}>
    <summary className="cursor-pointer py-3 font-semibold">
      Edit assumptions {pending && <span className="text-amber-800">· Unapplied edits</span>}
      <span className={'mt-1 block font-normal ' + hint}>{model.episodeMinutes} min · {money(model.offerCents)} per episode · {model.targetMarginBps / 100}% target</span>
    </summary>
    <form onSubmit={submit} className="space-y-5 pb-4" autoComplete="off">
      <p className={hint}>Explore a scenario in USD. The results use the last applied values. Nothing changes in Billing or Orders.</p>
      {groups.map(([group, names]) => <fieldset className="min-w-0" key={group}>
        <legend className="font-semibold">{group}</legend>
        <div className="mt-2 grid gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4">
          {names.map(key => <label key={key} className="flex min-w-0 flex-col text-sm">
            <span className="grow">{fields[key]}</span>
            <input type="text" name={key} inputMode={decimal(key) ? 'decimal' : 'numeric'} maxLength={16}
              aria-invalid={!!errors[key]} aria-describedby={errors[key] ? key + '-error' : undefined}
              className={orderField + ' tabular-nums aria-invalid:border-red-600'} value={draft[key]}
              onChange={e => { edit({ ...draft, [key]: e.target.value }); show({ ...errors, [key]: undefined }); }} />
            {errors[key] && <span id={key + '-error'} className="pt-1 text-xs text-red-800">{errors[key]}</span>}
          </label>)}
        </div>
      </fieldset>)}
      <p className={hint}>Allow time and generation credit for your own two 30-minute episodes each week. Enter available funds after other commitments. The studio never checks a provider balance here.</p>
      <div className="flex flex-wrap gap-3">
        <button className={primary + ' min-h-11'} type="submit">Apply assumptions</button>
        <button className={button} type="button" onClick={() => { edit(economicsDraft(economicDefaults)); show({}); }}>Load defaults</button>
        {pending && <button type="button" className={link} onClick={() => { edit(economicsDraft(model)); show({}); }}>Discard edits</button>}
      </div>
    </form>
  </details>;
}

const usdMicros = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 });
const micros = (amount: number) => usdMicros.format(amount / 1_000_000).replace('$', 'US$');
const available = (amount: number | null) => amount === null ? 'Unknown' : money(amount);
const percent = (bps: number) => (bps / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }) + '%';
const count = (value: number, item: string) => value + ' ' + item + (value === 1 ? '' : 's');
const time = (minutes: number) => minutes < 60 ? minutes + ' min' :
  Math.floor(minutes / 60) + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '');

function Rows({ items }: { items: [string, ReactNode][] }) {
  return <dl className="space-y-2 tabular-nums">{items.map(([key, value]) =>
    <div key={key} className="flex flex-wrap justify-between gap-x-2"><dt>{key}</dt><dd className="font-semibold">{value}</dd></div>
  )}</dl>;
}

function Segments<T extends string>({ label, items, selected, pick }: {
  label: string; items: readonly T[]; selected: T; pick: (value: T) => void;
}) {
  return <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-xl bg-stone-200/70 p-1">
    {items.map(item => <button key={item} type="button" aria-pressed={selected === item}
      onClick={() => pick(item)} className="min-h-11 grow rounded-lg px-1 text-xs font-semibold aria-pressed:bg-white aria-pressed:shadow-sm sm:px-3 sm:text-sm">{item}</button>)}
  </div>;
}

const sources = { demo: 'Example data', sandbox: 'Sandbox billing', stripe_test: 'Stripe test billing', measured: 'Reported as measured' };

/** Keep links and internal IDs out of downloads, preserving account grouping across orders. */
export function privateLedger(ledger: EconomicLedger): EconomicLedger {
  const accounts = new Map<string, string>();
  let call = 0;
  return { ...ledger, orders: ledger.orders.map((o, i) => {
    if (o.account && !accounts.has(o.account)) accounts.set(o.account, 'client-' + (accounts.size + 1));
    // Keep separate exports disjoint so the offline combine command can join them.
    const personal = o.account === null;
    return { ...o, id: (personal ? 'personal-' : 'order-') + (i + 1), account: o.account ? accounts.get(o.account)! : null,
      charges: o.charges.map(item => ({ ...item, id: (personal ? 'personal-call-' : 'receipt-') + ++call })) };
  }) };
}

function Headline({ report: { source, totals: t, pricing, capacity, ready, blockers } }: View) {
  const facts = [
    ['Recorded cost / min', available(t.totalPerMinuteCents)],
    ['Minimum episode quote', available(pricing?.episode.minimumCents ?? null)],
    ['Client episodes / week', capacity?.weeklyCapacity ?? 'Unknown'],
    ['Est. contribution', money(t.contributionCents)],
  ] as const;
  return <section className="space-y-4 rounded-2xl bg-slate-900 p-4 text-white sm:p-5" aria-label="Commercial overview">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm font-semibold">{sources[source]}</p>
      <span className={'rounded-full px-2 py-1 text-xs font-semibold ' + (ready ? 'bg-teal-100 text-teal-900' : 'bg-amber-100 text-amber-950')}>
        {ready ? 'Economics checks passed' : 'Launch blocked'}
      </span>
    </div>
    <dl className="grid grid-cols-2 items-end gap-4 tabular-nums lg:grid-cols-4" aria-live="polite">
      {facts.map(([label, value]) => <div key={label}>
        <dt className="text-xs text-slate-300">{label}</dt>
        <dd className="mt-1 text-lg font-semibold tracking-tight sm:text-2xl">{value}</dd>
      </div>)}
    </dl>
    <p className="text-xs leading-relaxed text-slate-300">{count(t.orders, 'order')} · {t.delivered} delivered · {t.open} open · {t.cancelled} cancelled · {t.incomplete} incomplete</p>
    <details className="border-t border-slate-700">
      <summary className="cursor-pointer pt-3 font-medium">{blockers.length ? 'Review launch blockers · ' + blockers.length : 'Before opening sales'}</summary>
      {blockers.length > 0 && <ul className="mt-3 list-disc space-y-2 pl-4 text-amber-100">{blockers.map((b, i) => <li key={i}>{b}</li>)}</ul>}
      <p className="mt-3 text-xs leading-relaxed text-slate-300">{count(t.measuredEpisodes, 'measured episode')} · {count(t.personal, 'personal order')}</p>
      <p className="mt-3 text-xs leading-relaxed text-slate-300">Only the commercial assumptions and supplied receipts are checked here. Verify costs, quality and payment readiness separately before opening sales.</p>
    </details>
  </section>;
}

function Offer({ name, subtitle, value, target }: { name: string; subtitle: string; value: EconomicPrice; target: number }) {
  return <section className={orderCard}>
    <div>
      <h2 className={title}>{name}</h2>
      <p className={hint}>{subtitle}</p>
    </div>
    <div className={'space-y-1 ' + (value.sustainable ? good : caution)}>
      <p className="text-xl font-semibold tabular-nums">{percent(value.marginBps)} margin</p>
      <div aria-hidden className="relative my-3 h-2 rounded-full bg-white">
        <div className={'h-full rounded-full ' + (value.sustainable ? 'bg-teal-700' : 'bg-amber-500')}
          style={{ width: Math.max(0, value.marginBps / 100) + '%' }} />
        <div className="absolute -top-1 h-4 w-0.5 bg-slate-950" style={{ left: target / 100 + '%' }} />
      </div>
      <p>{value.sustainable ? 'Meets the ' + percent(target) + ' target.' :
        value.priceCents < value.minimumCents ? money(value.minimumCents - value.priceCents) + ' below the minimum price.' :
          'Below target after rounding processing fees.'}</p>
    </div>
    <Rows items={[
      ['Proposed price', money(value.priceCents)], ['Minimum at ' + percent(target), money(value.minimumCents)],
      ['Buffered cost', money(value.costCents)], ['Processing fee', money(value.feeCents)],
      ['Estimated contribution', money(value.contributionCents)],
    ]} />
  </section>;
}

function Pricing({ report: { scenario: s, pricing: p } }: View) {
  if (!p) return <p className={caution}>No reliable price yet. Supply delivered episode records with first-cut spending and finished runtime.</p>;
  return <>
    <div className="grid gap-4 md:grid-cols-2">
      <Offer name="Single episode" subtitle={s.episodeMinutes + ' min · ' + count(s.revisionLimit, 'included revision')} value={p.episode} target={s.targetMarginBps} />
      <Offer name="Full plan usage" subtitle={count(s.planEpisodes, 'episode') + ' per month · All revisions used'} value={p.plan} target={s.targetMarginBps} />
    </div>
    <section className={orderCard}>
      <h2 className={title}>Per-episode cost model</h2>
      <Rows items={[
        ['First cut', money(p.baseGenerationCents)], ['Revision allowance', money(p.revisionCents)],
        ['Operator & overhead', money(p.operationsCents)], ['Buffer · ' + percent(s.reserveBps), money(p.reserveCents)],
      ]} />
      {p.fallbackRevision && s.revisionLimit > 0 && <p className={caution}>No comparable correction cost. Each included revision allows for another full first cut.</p>}
      <p className={hint}>Uses the highest observed costs for the proposed runtime. Processing fees apply once per sale. The plan assumes customers use every episode and revision. Unrecorded overhead, marketing and tax can reduce actual profit.</p>
    </section>
  </>;
}

function Capacity({ report: { scenario: s, capacity: c } }: View) {
  if (!c) return <p className={caution}>Capacity unknown. Supply completed episodes with production time, final runtime and generation costs.</p>;
  const short = Math.max(0, s.weeklyOrders - c.weeklyCapacity);
  const required = c.personalMinutes + s.weeklyOrders * c.customerMinutes;
  const width = (n: number) => 100 * n / Math.max(1, s.weeklyWorkMinutes, required) + '%';
  const horizon = Math.max(7, s.payoutDays);
  const runway = (days: number | null) => days === null ? 'No projected spend' : days === 0 ? 'Under a day' : days + (days === 1 ? ' day' : ' days');
  return <div className="grid items-start gap-4 md:grid-cols-2">
    <section className={orderCard}>
      <h2 className={title}>Weekly production</h2>
      <p className={short || required > s.weeklyWorkMinutes ? caution : good}>
        <strong className="block text-xl tabular-nums">{c.weeklyCapacity} client {c.weeklyCapacity === 1 ? 'episode' : 'episodes'}</strong>
        {short ? short + ' short of the proposed weekly volume.' : c.freeSlots === 1 ? 'One more episode fits the scenario.' : c.freeSlots ? c.freeSlots + ' more episodes fit the scenario.' : 'No room for additional orders.'}
      </p>
      <div aria-hidden className="flex h-2 overflow-hidden rounded-full bg-stone-100">
        <div className="bg-slate-900" style={{ width: width(c.personalMinutes) }} />
        <div className="bg-teal-600" style={{ width: width(s.weeklyOrders * c.customerMinutes) }} />
      </div>
      <Rows items={[
        ['Your channel · 2 × 30 min', time(c.personalMinutes)],
        ['Client work · ' + count(s.weeklyOrders, 'episode'), time(c.customerMinutes * s.weeklyOrders)],
        ['Time available', time(s.weeklyWorkMinutes)],
      ]} />
      {required > s.weeklyWorkMinutes && <p className={caution}>{time(required - s.weeklyWorkMinutes)} more production time needed.</p>}
      <p className={hint}>Your two weekly episodes come first. Timing allows an additional production cycle per included revision plus the cost buffer. This reserves no production slots.</p>
    </section>
    <section className={orderCard}>
      <h2 className={title}>Cash & provider runway</h2>
      {(!s.creditCents || !s.cashCents) && <p className={caution}>One or both balances are set to zero. Use Edit assumptions to enter available funds.</p>}
      <Rows items={[
        ['Generation per week', money(c.weeklyGenerationCents)], ['Operations per week', money(c.weeklyOperatingCents)],
        ['Credit lasts', runway(c.creditDays)], ['Cash lasts', runway(c.cashDays)],
      ]} />
      <div className={c.creditShortfallCents || c.cashShortfallCents ? caution : good}>
        <h3 className="mb-2 font-semibold">Additional funds over {horizon} days</h3>
        <Rows items={[['Provider credit', money(c.creditShortfallCents)], ['Operating cash', money(c.cashShortfallCents)]]} />
      </div>
      <p className={hint}>Uses {money(s.creditCents)} of credit and {money(s.cashCents)} of cash at the proposed volume. The planning window covers at least one week or the payout delay, whichever is longer.</p>
    </section>
  </div>;
}

function PageList<T>({ records, label, row }: { records: T[]; label: string; row: (item: T) => ReactNode }) {
  const [limit, set] = useState(10);
  if (!records.length) return <p className={hint}>No {label} to show.</p>;
  return <>
    <ul className="divide-y divide-stone-200">{records.slice(0, limit).map(row)}</ul>
    {records.length > 10 && <div className="flex flex-wrap items-center justify-between gap-2">
      <span className={hint}>{Math.min(limit, records.length)} of {records.length} {label}</span>
      {records.length > limit ? <button type="button" className={button} onClick={() => set(limit + 10)}>Show more</button>
        : <button type="button" className={button} onClick={() => set(10)}>Show fewer</button>}
    </div>}
  </>;
}

function Costs({ report: { totals: t, providers, stages } }: View) {
  const [by, select] = useState<'Provider' | 'Stage'>('Provider');
  const rows = by === 'Provider' ? providers : stages;
  const peak = Math.max(1, rows[0]?.spentMicros ?? 0);
  const bar = (row: EconomicBreakdown) => <li key={row.name} className="space-y-2 py-3">
    <div className="flex flex-wrap justify-between gap-x-3">
      <span className="font-semibold">{row.name}</span>
      <span className="tabular-nums">{micros(row.spentMicros)}</span>
    </div>
    <div aria-hidden className="h-2 overflow-hidden rounded-full bg-stone-100">
      <div className="h-full rounded-full bg-teal-700" style={{ width: 100 * row.spentMicros / peak + '%' }} />
    </div>
    <p className={hint}>{row.calls} {row.calls === 1 ? 'call' : 'calls'} · {micros(row.repeatedMicros)} repeated · {micros(row.pendingMicros)} pending</p>
  </li>;
  return <div className="grid items-start gap-4 md:grid-cols-2">
    <section className={orderCard}>
      <h2 className={title}>Cost per finished minute</h2>
      <Rows items={[['Generation', available(t.generationPerMinuteCents)], ['Total recorded', available(t.totalPerMinuteCents)]]} />
      <p className={hint}>Based on {(t.finishedSeconds / 60).toLocaleString('en-US', { maximumFractionDigits: 2 })} finished minutes. Total cost includes operator time, overhead, known fees and pending maximums. Generation uses booked charges.</p>
      <h3 className="border-t border-stone-200 pt-4 font-semibold">Generation across all orders</h3>
      <Rows items={[
        ['First cuts', micros(t.initialMicros)], ['Corrections · ' + count(t.revisionRounds, 'round'), micros(t.correctionMicros)],
        ['Total recorded', micros(t.spentMicros)], ['Pending maximum', micros(t.pendingMicros)],
      ]} />
      <div className="space-y-2 rounded-xl bg-stone-50 p-3">
        <h3 className="font-semibold">Spending to investigate</h3>
        <Rows items={[['Repeated calls', micros(t.repeatedMicros)], ['Cancelled work', micros(t.cancelledMicros)]]} />
        <p className={hint}>These categories can overlap and are included above. A repeat can be intentional.
          {!!t.unknownRepeats && ' Repeat status is unknown for ' + count(t.unknownRepeats, 'call') + '.'}</p>
      </div>
    </section>
    <section className={orderCard}>
      <h2 className={title}>Where generation spend goes</h2>
      <Segments label="Group generation spend" items={['Provider', 'Stage'] as const} selected={by} pick={select} />
      <PageList key={by} row={bar} records={rows} label={by === 'Provider' ? 'providers' : 'stages'} />
    </section>
  </div>;
}

function OrderFlags({ order }: { order: EconomicLedger['orders'][number] }) {
  const calls = order.charges;
  const repeated = calls.filter(c => c.repeated);
  const pending = calls.filter(c => c.basis === 'pending').length;
  const over = calls.filter(c => c.spentMicros !== null && c.spentMicros > c.maximumMicros).length;
  if (!repeated.length && !pending && !over) return null;
  return <div className={caution + ' mt-1 space-y-1 text-xs'}>
    {!!pending && <p>Pending · {count(pending, 'call')}</p>}
    {!!over && <p>Above authorised maximum · {count(over, 'call')}</p>}
    {!!repeated.length && <p>Repeated · {count(repeated.length, 'call')} · {micros(repeated.reduce((sum, c) => sum + (c.spentMicros ?? 0), 0))} booked</p>}
    {repeated.slice(0, 3).map(c => <p key={c.id}>{c.provider} · {c.stage} · v{c.version} · {c.spentMicros === null ? 'Pending' : micros(c.spentMicros)}</p>)}
    {repeated.length > 3 && <p>Plus {count(repeated.length - 3, 'more call')} in the ledger.</p>}
  </div>;
}

function History({ report: r, internal, ledger }: View & { internal: boolean; ledger: EconomicLedger }) {
  const orders = useMemo(() => new Map(ledger.orders.map(o => [o.id, o])), [ledger]);
  const [by, select] = useState<'Orders' | 'Accounts'>('Orders');
  const [filter, setFilter] = useState('');
  const [risks, setRisks] = useState(false);
  const search = filter.trim().toLowerCase();
  function reference(id: string, account: boolean) {
    if (!internal) return <span className="font-semibold">{id}</span>;
    return <Link className={link} to={(account ? '/billing?account=' : '/orders?project=') + encodeURIComponent(id)}>
      {account ? 'Account' : 'Order'} · {id.slice(0, 8)}
    </Link>;
  }
  const consider = (ref: string, incomplete: boolean, profit: number | null) =>
    ref.toLowerCase().includes(search) && (!risks || incomplete || (profit !== null && profit < 0));
  function outcome(profit: number | null, incomplete: boolean) {
    return <div className="flex flex-wrap gap-x-2 text-sm text-stone-700">
      <span>Contribution</span>
      <strong className={profit !== null && profit < 0 ? 'text-rose-800' : ''}>{available(profit)}</strong>
      {incomplete && <span className="font-medium text-amber-800">Incomplete evidence</span>}
    </div>;
  }
  return <section className={orderCard}>
    <h2 className={title}>Orders & lifetime contribution</h2>
    <Rows items={[['Verified client revenue', money(r.totals.revenueCents)], ['Closed contribution', money(r.totals.contributionCents)]]} />
    <p className={hint}>Based on the supplied history. Personal episodes and open work are excluded from customer contributions. Check outstanding costs, missing fees and refunds before relying on margins.</p>
    <Segments label="History view" items={['Orders', 'Accounts'] as const} selected={by} pick={select} />
    <label className="block font-medium">Find a reference
      <input value={filter} type="search" className={orderField} autoComplete="off" placeholder={by === 'Orders' ? 'Order or account' : 'Account'}
        onChange={e => setFilter(e.target.value)} />
    </label>
    <label className="flex min-h-11 items-center gap-2">
      <input className="size-5" type="checkbox" checked={risks} onChange={e => setRisks(e.target.checked)} />
      Show only losses or incomplete records
    </label>
    {by === 'Orders'
      ? <PageList key={'o' + search + risks} label="orders"
          records={r.history.filter(o => consider(o.id + ' ' + (o.account ?? 'personal'), o.incomplete, o.contributionCents))}
          row={o => <li key={o.id} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3">{reference(o.id, false)}
              <span className={'capitalize ' + hint}>{o.kind} · {o.status} · {o.account ? (internal ? o.account.slice(0, 8) : o.account) : 'Personal'}</span>
            </div>
            {outcome(o.contributionCents, o.incomplete)}
            <OrderFlags order={orders.get(o.id)!} />
            <details>
              <summary className="min-h-11 cursor-pointer py-3 text-xs font-medium">Costs and price floor</summary>
              <Rows items={[
                ['Revenue', money(o.revenueCents)], ['Generation', money(o.generationCents)], ['Operations', money(o.operationsCents)],
                ['Pending maximum', money(o.pendingCents)], ['Total cost', money(o.costCents)], ['Minimum price', available(o.minimumCents)],
              ]} />
            </details>
          </li>} />
      : <PageList key={'a' + search + risks} label="accounts"
          records={r.accounts.filter(a => consider(a.account, a.incomplete, a.contributionCents))}
          row={a => <li key={a.account} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3">{reference(a.account, true)}
              <span className={hint}>{a.delivered} delivered · {a.cancelled} cancelled</span>
            </div>
            {outcome(a.contributionCents, a.incomplete)}
            <p className={hint}>{money(a.revenueCents)} revenue · {money(a.costCents)} costs · {money(a.refundsCents)} attributed refunds</p>
          </li>} />}
  </section>;
}

function Scenario({ ledger, internal }: { ledger: EconomicLedger; internal: boolean }) {
  const [model, apply] = useState(economicDefaults);
  const [section, show] = useState<'Pricing' | 'Capacity' | 'Costs' | 'History'>('Pricing');
  const result = useMemo(() => {
    try { return { report: analyseEconomics(ledger, model) }; }
    catch (error) { return { error: error instanceof Error ? error.message : 'Check the input values.' }; }
  }, [model, ledger]);
  const r = result.report;
  if (!ledger.orders.length) return <section className={orderCard}>
    <h2 className={title}>No production receipts yet</h2>
    <p>Choose <strong>Try example</strong> to explore episode pricing and plan usage. You can also import a saved ledger from an isolated test run.</p>
    <p className={caution}>Launch blocked until production costs, delivery times and margins can be verified.</p>
  </section>;
  return <>
    {r && <Headline report={r} />}
    <Assumptions model={model} change={apply} />
    {!r ? <p role="alert" className={caution}>{result.error} Adjust the assumptions or choose another source.</p> : <>
      <Segments label="Economics sections" items={['Pricing', 'Capacity', 'Costs', 'History'] as const}
        selected={section} pick={show} />
      {section === 'Pricing' && <Pricing report={r} />}
      {section === 'Capacity' && <Capacity report={r} />}
      {section === 'Costs' && <Costs report={r} />}
      {section === 'History' && <History report={r} internal={internal} ledger={ledger} />}
    </>}
    <section className={orderCard}>
      <h2 className={title}>Offline analysis</h2>
      <p className={hint}>The report includes applied assumptions and cost summaries without order or account references. The ledger replaces customer, order and call IDs with numbered labels. Keep the files private.</p>
      <div className="flex flex-wrap gap-3">
        <button className={button} type="button" disabled={!r} onClick={() => r && download('economics-' + ledger.source + '-report', economicSummary(r))}>Download report</button>
        <button className={button} type="button" onClick={() => download('economics-' + ledger.source + '-ledger', privateLedger(ledger), true)}>Download ledger</button>
        <button className={button} type="button" onClick={() => download('economics-assumptions', model)}>Download assumptions</button>
      </div>
    </section>
  </>;
}

function Guide() {
  return <details>
    <summary className="min-h-11 cursor-pointer py-3 font-medium text-teal-800">Import guide & template</summary>
    <div className="space-y-2 pb-4 text-stone-700">
      <p>Use a UTF-8 file in <code>studio.economics.v1</code> format, up to {maxEconomicBytes / 1_048_576} MiB. Download an example ledger for the order and call fields.</p>
      <p>Use anonymous references, whole USD cents and millionths of a dollar for generation charges. Mark pending charges with a null cost and include the authorised maximum. Keep personal work separate with a null account.</p>
      <p>For a multi-story episode, convert an offline personal cost inventory first. Save the command output as a new ledger. Count the runtime once per approved master.</p>
      <code className="block rounded-lg bg-stone-100 p-3 text-xs">pnpm --silent studio:economics personal /path/to/personal.json</code>
      <p>Only use <code>measured</code> for genuine records. The report cannot verify the origin of a local file. Test funds and example records cannot qualify for launch.</p>
      <button type="button" className={button} onClick={() => download('economics-template', economicTemplate())}>Download template</button>
    </div>
  </details>;
}

type LocalData = { mode: 'demo' | 'file'; data: EconomicLedger };

function EconomicsPage({ scope, billing }: { scope: string[]; billing: 'sandbox' | 'stripe_test' }) {
  const [local, setLocal] = useState<LocalData | null>(null);
  const [generation, replace] = useState(0);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  // A snapshot is intentionally stable during a scenario. Never send imported fields to a server.
  const query = useQuery({
    queryKey: ['studio-economics', ...scope, billing],
    queryFn: async () => {
      const data = parseEconomicLedger(await request<unknown>('GET', '/api/billing/economics'));
      if (data.source !== billing) throw new Error('The billing workspace changed.');
      return data;
    },
    enabled: !local, refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false, gcTime: 0,
  });
  function choose(next: LocalData | null) {
    setError('');
    setLocal(next);
    replace(n => n + 1);
  }
  async function read(file: File) {
    setError('');
    setReading(true);
    try { choose({ mode: 'file', data: await importReceipts(file) }); }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to import receipts.'); }
    finally { setReading(false); }
  }
  const studio = query.isSuccess && query.data.source === billing && !query.isPaused && !query.isFetching ? query.data : null;
  const dataset = local?.data ?? studio;
  const source = local?.mode === 'file' ? 'Imported JSON' : local ? 'Illustration' : 'Studio receipts';
  return <div className="mx-auto max-w-5xl space-y-4 text-sm text-stone-900 wrap-anywhere">
    <header>
      <Link className={link} to="/command">← Command centre</Link>
      <h1 className="text-2xl font-semibold tracking-tight">Studio economics</h1>
      <p className="mt-1 text-stone-600">Check a quote, a fully used plan and your available production time. All amounts in USD.</p>
    </header>
    <section className={orderCard + ' !space-y-2 !pb-0'} aria-label="Receipt source">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={!local ? primary + ' min-h-11' : button}
          disabled={reading} aria-pressed={!local} onClick={() => { if (local) choose(null); }}>Studio receipts</button>
        <button type="button" className={local?.mode === 'demo' ? primary + ' min-h-11' : button}
          aria-pressed={local?.mode === 'demo'} disabled={reading} onClick={() => { if (local?.mode !== 'demo') choose({ mode: 'demo', data: economicDemo() }); }}>Try example</button>
        <label className={button + ' inline-flex cursor-pointer items-center focus-within:outline-2 focus-within:outline-teal-700'}>
          <input className="sr-only" type="file" aria-label="Import receipt JSON" disabled={reading}
            accept="application/json,.json" onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void read(file);
            }} />
          Import receipt JSON
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <p className={hint} role="status">{reading ? 'Reading locally…' : <>
          <strong>{source}</strong>
          {dataset && ' · ' + sources[dataset.source]}
          {studio && !local && ' · ' + new Date(query.dataUpdatedAt).toLocaleTimeString('en-AU')}
        </>}</p>
        {!local && <button type="button" className={link} onClick={() => void query.refetch()}
          disabled={query.isFetching || reading}>Refresh</button>}
      </div>
      <p className={hint}>Switching sources or refreshing resets assumptions. Imported files stay in this tab.</p>
      {local?.data.source === 'demo' && <p className={caution}>Fictional receipts. The figures illustrate the model only.</p>}
      {local?.data.source === 'measured' && <p className={hint}>The source and completeness are self-reported. Verify them against the original receipts.</p>}
      {dataset && !dataset.complete && <p className={caution}>Partial ledger. Figures cover only the records supplied.</p>}
      {error && <p className={caution} role="alert">{error} The selected source is unchanged.</p>}
      <Guide />
    </section>
    {!local && (query.isError || query.isPaused) && <p className={caution} role="alert">Unable to load this studio’s receipts. Refresh to retry or use an offline file.</p>}
    {!local && query.isFetching && <p className={hint} role="status">Loading studio receipts…</p>}
    {dataset && <Scenario key={generation} ledger={dataset} internal={!local} />}
  </div>;
}

export function StudioEconomics() {
  const { mode, user, workspace } = useStudioSession();
  if (mode !== 'accounts' || workspace.kind !== 'customer' || user?.role !== 'OWNER' ||
      (workspace.billing !== 'sandbox' && workspace.billing !== 'stripe_test')) return null;
  const scope = [workspace.id, user.id];
  return <EconomicsPage key={JSON.stringify([scope, workspace.billing])} scope={scope} billing={workspace.billing} />;
}
