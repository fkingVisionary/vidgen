import type { BillingOrder, StudioMaster } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from './api.ts';
import { primary, secondary } from './components/ui.ts';
import { formatDate, formatLength } from './format.ts';
import { orderField, orderPath, type SubmitOrder } from './studio-orders.ts';

type Master = Omit<StudioMaster, 'kind'> & { kind: 'episode' | 'film' | 'sample' };
interface Delivery {
  title: string;
  version: number;
  mock: boolean;
  durationMs: number;
  files: { name: string; label: string }[];
}

/** The operator picks the exact asset, including its checksum, before anything becomes visible to the client. */
export function SharePreview({ order, submit }: { order: BillingOrder; submit: SubmitOrder }) {
  const [picked, setPicked] = useState('');
  const masters = useQuery({
    queryKey: ['order-masters', order.id],
    queryFn: () => request<Master[]>('GET', orderPath(order.id) + '/masters'),
    retry: false,
  });
  const key = (file: Master) => [file.kind, file.id, file.assetId, file.checksum, file.sizeBytes].join(':');
  const chosen = masters.data?.find((file) => key(file) === picked);
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Share a preview</h3>
        <button type="button" className="min-h-11 text-sm underline" disabled={masters.isFetching} onClick={() => void masters.refetch()}>Refresh files</button>
      </div>
      {masters.isPending && <p role="status">Loading finished videos…</p>}
      {masters.isError && <p role="alert" className="text-sm text-red-700">{masters.error.message}</p>}
      {masters.data?.length === 0 && <p className="text-sm text-stone-600">No finished videos available. Complete the render and refresh the list.</p>}
      {!!masters.data?.length && (
        <label className="block text-sm font-medium">
          Finished video
          <select className={orderField} value={chosen ? picked : ''} onChange={(event) => setPicked(event.target.value)}>
            <option value="">Choose a file</option>
            {masters.data.map((file) => (
              <option key={key(file)} value={key(file)}>{file.channel} · {file.title} · v{file.version} · {formatLength(file.durationMs)}{file.mock ? ' · Test file' : ''}</option>
            ))}
          </select>
        </label>
      )}
      {chosen && <div className="space-y-3 rounded-xl bg-stone-50 p-3 text-sm">
        <p className="font-medium">{chosen.channel} · {chosen.title}</p>
        <p className="text-stone-600">{chosen.mock && 'Test file · '}{chosen.kind} · v{chosen.version} · {formatLength(chosen.durationMs)} · {formatDate(chosen.finishedAt)}</p>
        <p>This will give <strong>{order.memberEmail}</strong> access to this video for review.</p>
        <button type="button" className={`${primary} min-h-11 w-full`} disabled={masters.isError || masters.isFetching}
          onClick={() => submit('preview', { kind: chosen.kind, id: chosen.id, assetId: chosen.assetId, checksum: chosen.checksum, sizeBytes: chosen.sizeBytes })}>
          Share selected preview
        </button>
      </div>}
    </section>
  );
}

export function DeliveryFiles({ id, version, rehearsal = false }: { id: string; version: number; rehearsal?: boolean }) {
  const url = `${orderPath(id)}/delivery/${version}`;
  const delivery = useQuery({
    queryKey: ['order-delivery', id, version],
    queryFn: () => request<Delivery>('GET', url),
    retry: false,
  });
  if (delivery.isPending) return <p role="status">Loading delivery…</p>;
  if (delivery.isError) return (
    <div className="space-y-3">
      <p role="alert" className="text-sm text-red-700">{delivery.error.message}</p>
      <button type="button" className={`${secondary} min-h-11`} onClick={() => void delivery.refetch()}>Try again</button>
    </div>
  );
  const { title, mock, durationMs, files } = delivery.data;
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">Download files</h3>
      {rehearsal && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-950">Watermarked rehearsal files · for testing only</p>}
      <p className="text-sm text-stone-600">{title} · v{version} · {formatLength(durationMs)}{mock && !rehearsal && ' · Test delivery'}</p>
      <ul className="divide-y divide-stone-100">
        {files.map((file) => (
          <li key={file.name}>
            <a className="flex min-h-12 items-center justify-between gap-3 py-2 text-sm" href={`${url}/${encodeURIComponent(file.name)}`} download>
              <span className="min-w-0 font-medium">{file.label}</span>
              <span className="shrink-0 font-medium text-emerald-800 underline">Download</span>
            </a>
          </li>
        ))}
      </ul>
      {files.length === 0 && <p className="text-sm text-stone-600">There are no files available for this version.</p>}
    </section>
  );
}
