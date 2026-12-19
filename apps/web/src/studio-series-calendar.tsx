import {
  seriesDates, seriesDueDate, seriesForecast, seriesIdeas,
  type SeriesItem, type SeriesView, type StudioSeries,
} from '@docengine/core';
import { useState } from 'react';
import { formatCents } from './studio-billing.ts';
import { DirectionSummary, hint, primary, remove, secondary } from './studio-memory-fields.tsx';
import { orderField as field } from './studio-orders.ts';
import {
  activeSlots, alignedDates, calendarLabel, followingDate, frequencies, proposal, proposalError, type OrderIndex,
} from './studio-series-model.ts';
import { looks, voices } from './studio-wizard-data.ts';

function Forecast({ channel, view, projects, items }: {
  channel: StudioSeries; view: SeriesView; projects: OrderIndex; items: SeriesItem[];
}) {
  if (!view.priceCents) return <p role="alert">Episode pricing is unavailable. Try again later.</p>;
  const months = seriesForecast(items, channel, view.priceCents, activeSlots(channel, projects));
  return (
    <section className="space-y-4 rounded-2xl bg-[#f4f8f6] p-4 text-sm">
      <div>
        <p className={hint}>Estimated total · {items.length} × {formatCents(view.priceCents)}</p>
        <p className="text-2xl font-semibold tracking-tight tabular-nums">{formatCents(items.length * view.priceCents)}</p>
        <p className={hint}>Before any credits · {view.episodeMinutes} min per episode</p>
        {!!channel.shortsPerEpisode && <p className={hint}>{channel.shortsPerEpisode * items.length} Shorts planned separately. Excluded from quotes.</p>}
      </div>
      {months.map(m => {
        const total = m.plannedCents + m.existingCents;
        return (
          <div key={m.month} className="space-y-1.5">
            <p className="font-semibold">{calendarLabel(m.month, true)}</p>
            <p className={hint}>{formatCents(m.existingCents)} existing + {formatCents(m.plannedCents)} proposed</p>
            <div aria-hidden className="h-2 overflow-hidden rounded-full bg-[#d6e3df]">
              <div className={m.overBudget ? 'h-full bg-red-700' : 'h-full bg-[#087867]'}
                style={{ width: Math.min(100, 100 * total / channel.monthlyCents) + '%' }} />
            </div>
            <p className={m.overBudget ? 'font-medium text-red-800' : hint}>
              {formatCents(Math.abs(m.remainingCents))} {m.overBudget ? 'over' : 'left of'} {formatCents(channel.monthlyCents)}
            </p>
          </div>
        );
      })}
      <p className={hint}>Monthly limits apply by planned date and again when you accept each quote.</p>
      <div className="space-y-1 border-t border-black/10 pt-3">
        <p className="font-semibold">{view.availableSlots} production {view.availableSlots === 1 ? 'slot' : 'slots'} open now</p>
        {view.clearAt && <p className={hint}>Queue expected to clear {new Date(view.clearAt).toLocaleDateString('en-AU', { timeZone: view.timeZone, dateStyle: 'medium' })}.</p>}
        <p className={hint}>Dates assume immediate acceptance and available capacity. Each quote confirms its own price and turnaround.</p>
      </div>
    </section>
  );
}

/** Keep the channel version and price from the start of the edit. A poll can
 * flag a stale proposal but must never substitute new terms during review. */
export function SeriesCalendar({ channel, projects, view, price, approve, cancel }: {
  channel: StudioSeries; projects: OrderIndex; view: SeriesView; price: number;
  approve: (items: SeriesItem[]) => void; cancel: () => void;
}) {
  const active = activeSlots(channel, projects);
  const last = seriesDueDate(view.today, 365);
  const [start, setStart] = useState(() => {
    const next = followingDate(view.today, channel, active);
    return next <= last ? next : view.today;
  });
  const [items, setItems] = useState(() => proposal(channel, start, last, active));
  const [rights, setRights] = useState(false);
  const [seen, setSeen] = useState<string[]>([]);
  const nextIdea = seriesIdeas(channel, [...active, ...items].map(s => s.topic).concat(seen), 1)[0];
  const selected = items.map(item => ({ date: item.date, topic: item.topic.trim() })).sort((a, b) => a.date.localeCompare(b.date));
  const over = seriesForecast(items, channel, price, active).some(m => m.overBudget);
  const error = view.priceCents !== price ? 'Pricing changed. Close the draft and plan again with current prices.'
    : view.intakeClosed ? 'New quotes are paused. Wait for the studio to reopen.'
    : proposalError(items, active, view.today) || (over ? 'Move or remove episodes to stay within your monthly limit.' : '');
  function change(next: SeriesItem[]) {
    setRights(false);
    setItems(next);
  }
  const update = (index: number, patch: Partial<SeriesItem>) => change(items.map((item, i) => index === i ? { ...item, ...patch } : item));
  const aligned = alignedDates(channel, start, last, active, items.length);
  function add() {
    const from = followingDate(start, channel, [...active, ...items]);
    const next = seriesDates(channel, from)[0];
    change([...items, { date: next && next <= last ? next : '', topic: nextIdea ?? '' }]);
  }
  return (
    <section className="min-w-0 space-y-5">
      <div>
        <h3 className="text-lg font-semibold">Plan episodes · {channel.name}</h3>
        <p className={hint}>{frequencies[channel.cadence]} · {view.timeZone}. These ideas are based on your channel subjects. Edit or remove any before approval.</p>
      </div>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-0 text-sm font-semibold">Plan from
              <input className={field} type="date" min={view.today} max={last} value={start} onChange={e => setStart(e.target.value)} />
            </label>
            <button type="button" className={secondary} disabled={start < view.today || start > last || aligned.length !== items.length}
              onClick={() => change(items.length ? items.map((row, i) => ({ ...row, date: aligned[i]! }))
                : proposal(channel, start, last, active))}>{items.length ? 'Align dates' : 'Suggest episodes'}</button>
          </div>
          {aligned.length !== items.length && <p className={hint}>Choose an earlier start or fewer episodes to fit the next year.</p>}
          {items.map(({ date, topic }, i) => {
            const due = seriesDueDate(date, view.deliveryDays);
            return (
              <div key={i} className="space-y-2 rounded-xl border border-black/10 p-3 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="min-w-0 text-sm font-semibold">Quote date {i + 1}
                    <input className={field} type="date" value={date} min={view.today} max={last} onChange={e => update(i, { date: e.target.value })} />
                  </label>
                  {due && <span className={hint}>Preview around {calendarLabel(due)}</span>}
                </div>
                <label className="block text-sm font-semibold">Episode topic {i + 1}
                  <textarea className={field} rows={2} maxLength={500} value={topic} onChange={e => update(i, { topic: e.target.value })} />
                </label>
                <div className="flex flex-wrap justify-between gap-x-4">
                  {nextIdea && <button type="button" className="min-h-11 text-sm font-semibold text-[#087867] underline"
                    aria-label={'Another idea for episode ' + (i + 1)} onClick={() => {
                      setSeen([...seen, topic]); update(i, { topic: nextIdea });
                    }}>Another idea</button>}
                  <button type="button" aria-label={'Remove episode ' + (i + 1)} className={remove}
                    onClick={() => change(items.filter((_, index) => i !== index))}>Remove</button>
                </div>
              </div>
            );
          })}
          {items.length < 12 && <button type="button" className={secondary} onClick={add}>+ Add episode</button>}
        </div>
        <div className="min-w-0 space-y-4 lg:sticky lg:top-4">
          <Forecast channel={channel} projects={projects} view={view} items={items} />
          <details className="text-sm">
            <summary className="min-h-11 py-2 font-semibold underline">Review channel settings</summary>
            <div className="space-y-2 leading-relaxed">
              <p>{[channel.series, looks[channel.kit.look].label, voices[channel.kit.voice].label + ' voice', channel.kit.tone, channel.kit.audience].filter(Boolean).join(' · ')}</p>
              {channel.continuity && <p className="whitespace-pre-wrap">{channel.continuity}</p>}
              {channel.direction && <DirectionSummary direction={channel.direction} />}
            </div>
          </details>
        </div>
      </div>
      <div className="space-y-4 border-t border-black/10 pt-4">
        <p className="text-sm leading-relaxed"><strong>Approval schedules quotes only.</strong> Accept each quote separately to reserve funds and start production. You can skip an upcoming episode before its quote is issued.</p>
        {error ? <p className="text-sm text-red-800" role="alert">{error}</p> : <label className="flex min-h-11 items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[#087867]" checked={rights} onChange={e => setRights(e.target.checked)} />
          I own or have permission to use the supplied material, including any characters, brand assets and voice references.
        </label>}
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={!!error || !rights} className={primary} onClick={() => approve(selected)}>
            Approve {items.length} {items.length === 1 ? 'quote date' : 'quote dates'}
          </button>
          <button type="button" className={secondary} onClick={cancel}>Discard plan</button>
        </div>
      </div>
    </section>
  );
}
