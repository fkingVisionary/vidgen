import type { BillingOrder, OrderMasterReport } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useState, type RefObject } from 'react';
import { request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';
import { orderPath } from './studio-orders.ts';

export const markerLabel = { black: 'Dark frames', freeze: 'Still picture', silence: 'Quiet audio' } as const;
export function masterTime(ms: number) {
  const tenths = Math.floor(ms / 100);
  return Math.floor(tenths / 600) + ':' + String(Math.floor(tenths / 10) % 60).padStart(2, '0') + '.' + (tenths % 10);
}

// Transport timing alone does not establish content sync or lip sync.
export function seekMasterMarker(video: HTMLVideoElement | null, report: OrderMasterReport, startMs: number, source: string) {
  if (!video?.readyState || video.error || video.getAttribute('src') !== source || !Number.isFinite(video.duration) || Math.abs(video.duration * 1000 - report.durationMs) > 250 ||
    !Number.isFinite(startMs) || startMs < 0 || startMs >= report.durationMs) return false;
  video.pause();
  video.currentTime = Math.max(0, startMs - 500) / 1000;
  return true;
}

export function MasterCheck({ order, player }: { order: BillingOrder; player?: RefObject<HTMLVideoElement | null> }) {
  const { workspace, user } = useStudioSession();
  const version = order.status === 'DELIVERED' ? order.approvedVersion : order.status === 'IN_REVIEW' ? order.previewVersion : null;
  const [message, announce] = useState('');
  const check = useQuery({
    queryKey: ['order-master-check', workspace.id, user?.id, order.id, version],
    queryFn: () => request<{ report: OrderMasterReport | null }>('GET', orderPath(order.id) + '/master-check/' + version),
    enabled: !!version && order.production?.version === version && !!user,
    retry: false, gcTime: 0,
  });
  if (!version || !order.production || order.production.version !== version) return null;
  if (check.isPending) return <p className="text-xs text-stone-600" role="status">Loading technical master check…</p>;
  if (check.isError) return <p className="text-xs text-stone-600">Technical master check unavailable. <button type="button" className="underline" onClick={() => void check.refetch()}>Retry</button></p>;
  const report = check.data?.report;
  if (!report) return <p className="text-xs text-stone-600">A detailed technical report is not available for this cut.</p>;
  const warnings = report.warningCount + Number(report.loudnessWarning) + Number(report.peakWarning);
  return <details className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-sm sm:p-4">
    <summary className="cursor-pointer font-medium min-h-8">
      Technical master check · v{version} <span className={warnings ? 'text-amber-800' : 'text-emerald-800'}>· {warnings ? 'Review notes' : 'Passed'}</span>
    </summary>
    <p className="mt-2 text-xs text-stone-600">{order.production.mode === 'rehearsal' ? 'Rehearsal file only. ' : ''}Verified against the saved cut and decoded through the last frame. This does not certify creative quality, factual accuracy or lip sync.</p>
    <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
      {[
        ['Picture', report.width + ' × ' + report.height],
        ['Runtime', masterTime(report.durationMs)],
        ['Frames decoded', report.decodedFrames.toLocaleString()],
        ['Playback format', 'H.264 / AAC'],
        ['Track timing difference', report.trackDifferenceMs + ' ms'],
        ['Sound', (report.sampleRate / 1000).toFixed(1) + ' kHz · ' + (report.audioChannels === 1 ? 'mono' : 'stereo')],
        ['Loudness', report.integratedLufs.toFixed(1) + ' LUFS'],
        ['True peak', report.truePeakDb.toFixed(1) + ' dBTP'],
      ].map(([label, value]) => <div key={label}><dt className="text-xs text-stone-600">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>)}
    </dl>
    {!!warnings && <div className="mt-4 space-y-2 border-t border-stone-200 pt-3">
      <h4 className="font-semibold">Review notes</h4>
      <p className="text-xs text-stone-600">Check these moments in context. Short fades, pauses and held shots can be intentional.</p>
      {report.loudnessWarning && <p>Sound level differs from the studio's −14 LUFS target.</p>}
      {report.peakWarning && <p>Peak is above the studio's −1 dBTP warning level.</p>}
      {report.markers.map((marker, i) => <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 pt-2" key={i}>
        <span>{markerLabel[marker.kind]} · {masterTime(marker.startMs)}–{masterTime(marker.endMs)}</span>
        {player && order.previewUrl && <button type="button" className="min-h-11 rounded-md border border-stone-300 bg-white px-3 font-medium"
          onClick={() => announce(seekMasterMarker(player.current, report, marker.startMs, order.previewUrl!)
            ? 'Paused just before ' + masterTime(marker.startMs) : 'Wait for this version of the preview to load.')}>Inspect moment</button>}
      </div>)}
      {report.warningCount > report.markers.length && <p className="text-xs text-stone-600">Showing the first {report.markers.length} of {report.warningCount} timed review notes. Review the whole cut.</p>}
      <p role="status" className="text-xs">{message}</p>
    </div>}
  </details>;
}
