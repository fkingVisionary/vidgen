import type { StudioSafetyView } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from './api.ts';
import { danger, secondary } from './components/ui.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { formatCents } from './studio-billing.ts';
import { ordersUrl } from './studio-orders.ts';

const labels = {
  EMERGENCY: 'An owner stopped new orders and spending.',
  OVERRUN: 'A provider charged more than its authorised maximum.',
  BURST: 'The studio blocked a request above its 15-minute spending limit.',
  SPIKE: 'An individual charge was unusually high for this type of work.',
};

function precise(value: string) {
  return (Number(value) / 1_000_000).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });
}

export function StudioSafety({ status, pick }: { status?: StudioSafetyView; pick: (id: string) => void }) {
  const { workspace, user } = useStudioSession();
  const client = useQueryClient();
  const [reviewed, setReviewed] = useState(false);
  const active = status?.activeId;
  const change = useMutation({
    mutationFn: (id: string | null) => id
      ? request('POST', ordersUrl + '/safety/review', { activeId: id, reviewed: true })
      : request('POST', ordersUrl + '/safety/stop', {}),
    networkMode: 'always', retry: false,
    onSettled: () => Promise.all(['studio-health', 'billing-orders', 'studio-schedule']
      .map(area => client.invalidateQueries({ queryKey: [area, workspace.id, user?.id] }))),
  });
  if (user?.role !== 'OWNER' || workspace.kind !== 'customer') return null;
  const incidents = status?.incidents.map(item => (
    <li key={item.id} className="space-y-1 py-2 text-sm">
      <p className="text-xs">{formatDate(item.createdAt)} · {item.resolvedAt ? 'Reviewed' : 'Needs review'}</p>
      <p className="font-medium">{item.provider ? (item.provider === 'readiness'
        ? 'Storage or voice connectivity failed a repeat check. Verify both before resuming.'
        : 'An owner reported a provider outage (' + item.provider + '). Verify service before resuming.') : labels[item.reason]}</p>
      {item.observedMicros && item.limitMicros && <p>
        {item.reason === 'BURST' ? 'Projected usage' : 'Recorded charge'} {precise(item.observedMicros)} · Threshold {precise(item.limitMicros)}
      </p>}
      {item.orderId && <button type="button" className="min-h-11 font-semibold underline" onClick={() => pick(item.orderId!)}>Check order {item.orderId.slice(0, 8)}</button>}
    </li>
  ));
  return (
    <div className={active ? 'mb-4 space-y-2 rounded-xl border border-red-300 bg-red-50 p-4 text-red-950' : 'mb-4 border-b border-stone-200 pb-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{active ? 'New orders and spending stopped' : 'Spending safeguards'}</h2>
          <p className="max-w-md text-xs leading-relaxed">{active
            ? 'Check the provider statement and orders before clearing this stop. Any work already sent can still cost money.'
            : 'Emergency stop closes intake and pauses new generation immediately.'}</p>
        </div>
        {!active && <button type="button" className={danger + ' min-h-11'} disabled={change.isPending} onClick={() => change.mutate(null)}>
          {change.isPending ? 'Stopping…' : 'Emergency stop'}
        </button>}
      </div>
      {status && <details open={active ? true : undefined}>
        <summary className="flex min-h-11 cursor-pointer items-center text-xs font-medium underline">
          {active ? 'Review incidents' : 'Detection rules and recent stops'}
        </summary>
        <p className="text-xs leading-relaxed">After eight comparable charges, the studio stops when a charge reaches {formatCents(status.spikeMinCents)} and exceeds {status.spikeMultiplier}× the upper quartile. Exceeding any authorised maximum always stops production.</p>
        <p className="mt-2 text-xs leading-relaxed">Last 15 minutes plus older pending requests · {formatCents(status.burstUsedCents)}
          {status.burstCapCents ? ' of ' + formatCents(status.burstCapCents) : ' · No separate 15-minute cap'}</p>
        {!!incidents?.length && <ul className="mt-2 divide-y divide-black/10">{incidents}</ul>}
      </details>}
      {active && <div className="space-y-2 border-t border-red-200 pt-2">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />
          I reviewed the incidents and outstanding charges.
        </label>
        <button type="button" disabled={!reviewed || change.isPending} className={secondary + ' min-h-11'} onClick={() => change.mutate(active)}>Clear stop and stay paused</button>
        <p className="text-xs">Resume automation and reopen intake separately when ready.</p>
      </div>}
      {change.isError && <p role="alert" className="text-sm text-red-800">{change.error.message}</p>}
      {!status && change.isSuccess && <p role="status" className="text-sm">Stop confirmed. Refresh checks to review it.</p>}
    </div>
  );
}
