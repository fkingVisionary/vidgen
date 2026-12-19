import type { BillingOrder, SeriesSlot, SeriesView, StudioSeries } from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { formatCents } from './studio-billing.ts';
import { projectTiming } from './studio-creator.ts';
import { hint, primary, remove, secondary } from './studio-memory-fields.tsx';
import { DeliveryFiles } from './studio-orders-media.tsx';
import { orderField, orderLabel } from './studio-orders.ts';
import { activeSlots, calendarLabel, frequencies, type OrderIndex } from './studio-series-model.ts';
import { looks, voices } from './studio-wizard-data.ts';

type SlotAction = (action: 'skip' | 'retry', slot: SeriesSlot) => void;

function Episode({ slot, order, canRetry, act }: {
  slot: SeriesSlot; order?: BillingOrder; canRetry: boolean; act: SlotAction;
}) {
  const [files, setFiles] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const planned = slot.state === 'PLANNED' || slot.state === 'HELD';
  const now = Date.now();
  const label = order ? orderLabel(order, now) : {
    QUOTED: 'Quote prepared', SKIPPED: 'Skipped', PLANNED: 'Scheduled', HELD: 'Needs attention',
  }[slot.state];
  return (
    <li className="space-y-3 py-4 text-sm">
      <div className="flex min-w-0 items-start gap-3">
        <div className="w-14 shrink-0 overflow-hidden rounded-xl bg-[#e8f4f0] text-center text-[#135649]">
          <div className="bg-[#135649] p-1 text-[11px] font-semibold tracking-widest text-white uppercase">{calendarLabel(slot.date).split(' ')[1]}</div>
          <p className="py-1 text-xl font-semibold">{Number(slot.date.slice(-2))}</p>
        </div>
        <div className="min-w-0 grow space-y-1">
          <p className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-slate-600">
            <span>Episode {slot.sequence} · {slot.date.slice(0, 4)}</span>
            <span className={slot.state === 'HELD' ? 'font-semibold text-amber-900' : 'font-semibold text-[#087867]'}>{label}</span>
          </p>
          <h5 className="font-semibold">{slot.topic}</h5>
          <p className={hint}>
            {order ? projectTiming(order, now) : planned && 'Estimated preview ' + calendarLabel(slot.dueDate)}
            {order?.totalCents != null ? ' · ' + formatCents(order.totalCents) : planned && ' · Est. ' + formatCents(slot.estimateCents)}
          </p>
          {slot.note && <p className="text-amber-950">{slot.note}</p>}
          {slot.orderId && <div className="flex flex-wrap items-center gap-x-4 font-semibold text-[#087867]">
            <Link className="inline-flex min-h-11 items-center underline" to={'/orders?project=' + encodeURIComponent(slot.orderId)}>
              {order?.status === 'QUOTED' ? 'View quote' : 'Open project'}
            </Link>
            {order?.status === 'DELIVERED' && order.approvedVersion && <button type="button" className="min-h-11 underline"
              aria-expanded={files} onClick={() => setFiles(!files)}>{files ? 'Hide files' : 'View files'}</button>}
          </div>}
          {planned && !confirm && <div className="flex flex-wrap gap-x-4">
            {slot.state === 'HELD' && canRetry && <button type="button" className={secondary} onClick={() => act('retry', slot)}>Retry quote</button>}
            <button type="button" className={remove} onClick={() => setConfirm(true)}>Skip episode</button>
          </div>}
        </div>
      </div>
      {planned && confirm && <div className="space-y-1 rounded-xl bg-amber-50 px-4 py-2 text-amber-950">
        <p>Skip this episode and remove its estimate from the calendar?</p>
        <div className="flex flex-wrap gap-x-4">
          <button type="button" className={remove} onClick={() => act('skip', slot)}>Confirm skip</button>
          <button type="button" className={secondary} onClick={() => setConfirm(false)}>Keep episode</button>
        </div>
      </div>}
      {order?.creative?.script && <details>
        <summary className="min-h-11 py-2 font-semibold">Submitted script</summary>
        <p className="whitespace-pre-wrap">{order.creative.script}</p>
      </details>}
      {files && order?.status === 'DELIVERED' && order.approvedVersion &&
        <DeliveryFiles id={order.id} version={order.approvedVersion} rehearsal={order.production?.mode === 'rehearsal'} />}
    </li>
  );
}

/** The date list below provides full text for each mark. Calendar numbers
 * are rendered as plain studio dates, independent of the device time zone. */
export function MonthGrid({ slots, month, limit }: { slots: SeriesSlot[]; month: string; limit: number }) {
  const first = new Date(month + '-01T00:00:00Z');
  const offset = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const dates = new Map(slots.map(s => [Number(s.date.slice(-2)), s.state]));
  const committed = slots.reduce((sum, slot) => sum + slot.estimateCents, 0);
  return (
    <div className="mt-3 space-y-3 rounded-xl bg-[#f4f8f6] p-3 sm:flex sm:items-center sm:justify-around sm:gap-5 sm:space-y-0">
      <div className="grid w-full max-w-80 grid-cols-7 gap-1 text-center text-xs" aria-hidden>
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(day => <span key={day} className="font-semibold text-slate-600">{day}</span>)}
        {Array.from({ length: days }, (_, i) => {
          const state = dates.get(i + 1);
          const colour = state === 'HELD' ? 'bg-amber-200 text-amber-950' : state === 'QUOTED' ? 'bg-[#13253a] text-white'
            : state === 'PLANNED' ? 'bg-[#087867] text-white' : 'text-slate-600';
          return <span key={i} className={'rounded-md py-1.5 ' + colour} style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}>{i + 1}</span>;
        })}
      </div>
      <div className="min-w-0 space-y-2 text-sm">
        <p className="font-semibold">{calendarLabel(month, true)}</p>
        <p className={hint}>Estimated {formatCents(committed)} of {formatCents(limit)} before credits.</p>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {([['PLANNED', 'Scheduled', 'bg-[#087867]'], ['QUOTED', 'Issued', 'bg-[#13253a]'], ['HELD', 'On hold', 'bg-amber-200']] as const)
            .map(([state, label, color]) => <li key={state} className="flex items-center gap-1">
              <span aria-hidden className={'size-2.5 rounded-sm ' + color} />{label} · {slots.filter(s => s.state === state).length}
            </li>)}
        </ul>
      </div>
    </div>
  );
}

export function SeriesLibrary({ channel, view, projects, plan, edit, pause, act }: {
  channel: StudioSeries; view: SeriesView; projects: OrderIndex; plan: () => void;
  edit: () => void; pause: () => void; act: SlotAction;
}) {
  const [filter, setFilter] = useState<'all' | 'scheduled' | 'delivered' | 'held'>('all');
  const [search, setSearch] = useState('');
  const [month, setMonth] = useState('');
  const [copy, setCopy] = useState('');
  const months = [...new Set(channel.slots.map(slot => slot.date.slice(0, 7)))].sort();
  const held = channel.slots.filter(s => s.state === 'HELD').length;
  const planned = channel.slots.filter(s => s.state === 'PLANNED').length;
  const visible = channel.slots.filter(slot => {
    if (!slot.date.startsWith(month)) return false;
    if (!slot.topic.toLowerCase().includes(search.toLowerCase().trim())) return false;
    if (filter === 'held') return slot.state === 'HELD';
    if (filter === 'scheduled') return slot.state === 'PLANNED';
    if (filter === 'delivered') return slot.orderId && projects.get(slot.orderId)?.status === 'DELIVERED';
    return true;
  }).sort((a, b) => a.date.localeCompare(b.date) || a.sequence - b.sequence);
  const blocked = view.intakeClosed || channel.paused || !view.priceCents;
  return (
    <>
      <div className="space-y-4 rounded-2xl bg-[#13253a] p-4 text-white sm:p-5">
        <div>
          <div className="mb-1 flex items-center gap-2 text-xs font-medium text-[#b2e8d9]">
            <span className="size-3 rounded-full border border-white/60" style={{ backgroundColor: channel.kit.color }} />
            {channel.name}
          </div>
          <h3 className="text-xl font-semibold leading-snug">{channel.series || channel.niche}</h3>
          <p className="mt-1 text-sm text-slate-200">{[frequencies[channel.cadence], looks[channel.kit.look].label, voices[channel.kit.voice].label + ' voice'].join(' · ')}</p>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-white/20 pt-3 text-sm">
          <span>{formatCents(channel.monthlyCents)} monthly limit</span>
          <span>{planned} scheduled</span>
          {!!held && <span className="text-amber-200">{held} on hold</span>}
          {!!channel.shortsPerEpisode && <span>{channel.shortsPerEpisode} Shorts planned per episode</span>}
        </div>
        <details className="text-sm">
          <summary className="min-h-11 py-3 font-medium text-[#b2e8d9]">Channel ID</summary>
          <p className="text-xs leading-relaxed text-slate-200">Share this ID with your studio owner to assign a production guide.</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-4">
            <code className="select-all text-xs">{channel.id}</code>
            {typeof navigator !== 'undefined' && navigator.clipboard?.writeText && <button type="button"
              className="min-h-11 font-semibold text-[#b2e8d9] underline" onClick={async () => {
                try { await navigator.clipboard.writeText(channel.id); setCopy('Copied.'); }
                catch { setCopy('Select the ID to copy it manually.'); }
              }}>Copy ID</button>}
            {copy && <span role="status" className="text-xs">{copy}</span>}
          </div>
        </details>
      </div>
      {blocked && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
        {channel.paused ? 'Quote preparation is paused. Existing quotes and accepted orders are unchanged.'
          : view.intakeClosed ? 'The studio is closed to new quotes.' : 'Episode pricing is currently unavailable.'}
      </p>}
      <div className="space-y-1">
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          <button type="button" className={primary} disabled={blocked} onClick={plan}>Plan episodes</button>
          <button type="button" className={secondary} onClick={edit}>Edit channel</button>
          <button type="button" className="min-h-11 text-sm font-semibold text-[#087867] underline"
            onClick={pause}>{channel.paused ? 'Resume quotes' : 'Pause quotes'}</button>
        </div>
        <p className={hint}>Pause upcoming quotes at any time. Each issued quote needs your acceptance before production.</p>
      </div>
      {!!channel.slots.length && <section>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-semibold">Episode library</h4>
          <span className={hint}>Quote dates · {view.timeZone}</span>
        </div>
        <label className="mt-3 block text-sm font-semibold">Quote calendar
          <select className={orderField} value={month} aria-label="Quote calendar" onChange={e => setMonth(e.target.value)}>
            <option value="">All months</option>
            {months.map(value => <option key={value} value={value}>{calendarLabel(value, true)}</option>)}
          </select>
        </label>
        {month && <MonthGrid month={month} limit={channel.monthlyCents}
          slots={activeSlots(channel, projects).filter(s => s.date.startsWith(month))} />}
        <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
          <input type="search" className={orderField} aria-label="Search episodes" placeholder="Search episode topics" value={search} onChange={e => setSearch(e.target.value)} />
          <select className={orderField} aria-label="Filter episodes" value={filter} onChange={e => setFilter(e.target.value as typeof filter)}>
            <option value="all">All episodes</option>
            <option value="scheduled">Scheduled</option>
            <option value="held">On hold</option>
            <option value="delivered">Delivered</option>
          </select>
        </div>
        {visible.length ? <ol className="divide-y divide-black/10">
          {visible.map(slot => <Episode key={slot.id + ':' + channel.version} slot={slot} order={slot.orderId ? projects.get(slot.orderId) : undefined}
            canRetry={!blocked && slot.date <= view.today} act={act} />)}
        </ol> : <p className={hint + ' mt-3'}>No matching episodes.</p>}
      </section>}
    </>
  );
}
