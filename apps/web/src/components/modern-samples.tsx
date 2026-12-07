import type { ModernAnchorRole, ModernCandidateView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { plainReason } from '../animation-plan.ts';
import { canUse, drawingLine, headline, lastLine, pickedLine, samplesOf, selected, type ModernPick } from '../modern-plan.ts';

const bigButton = 'inline-flex min-h-12 items-center justify-center rounded-md px-4 text-base font-semibold disabled:cursor-not-allowed disabled:opacity-50';

/**
 * "Modern look" (MODERN-1, SW-043): the person and the place of today a story of the last decades is drawn with, on
 * the channel page (#modern). The owner draws samples (a few cents, in the background: the block asks again every few
 * seconds while they are drawn), taps one person and one place, and uses them. Stories in progress move to them;
 * older stories keep the channel's look.
 */
export function ModernSamples({ channelRef }: { channelRef: string }) {
  const qc = useQueryClient();
  const key = ['modern-anchors', channelRef];
  const page = useQuery({ queryKey: key, queryFn: () => api.modernAnchors(channelRef), refetchInterval: (q) => (q.state.data?.drawing ? 4_000 : false) });
  const [taps, setTaps] = useState<ModernPick>({ character: null, set: null });
  const [saved, setSaved] = useState<string | null>(null);
  const draw = useMutation({ mutationFn: () => api.drawModernAnchors(channelRef), onSuccess: (next) => qc.setQueryData(key, next) });
  const use = useMutation({
    mutationFn: (pick: { character: string; set: string }) => api.pickModernAnchors(channelRef, pick),
    onSuccess: (r) => {
      qc.setQueryData(key, r.page);
      setTaps({ character: null, set: null });
      setSaved(pickedLine(r.projects, r.episodes));
      for (const k of ['channel', 'channel-guide', 'productions', 'project']) void qc.invalidateQueries({ queryKey: [k] });
    },
  });
  const here = useRef<HTMLElement>(null);
  const loaded = !!page.data;
  // Arriving from a link (/channels/<slug>#modern): the block is brought into view once it is drawn.
  useEffect(() => {
    if (loaded && window.location.hash === '#modern') here.current?.scrollIntoView({ block: 'start' });
  }, [loaded]);
  const data = page.data;
  if (!data) return null;
  const sel = selected(data, taps);
  const waiting = data.hasAnchors && !(data.chosen.character && data.chosen.set);
  const busy = draw.isPending || use.isPending || !!data.drawing;
  const error = draw.error ?? use.error;
  const tap = (role: ModernAnchorRole, id: string) => {
    setSaved(null);
    setTaps((t) => ({ ...t, [role]: id }));
  };
  return (
    <section id="modern" ref={here} className={`scroll-mt-20 space-y-3 rounded-lg border-2 p-4 ${waiting ? 'border-amber-400 bg-amber-50' : 'border-stone-200 bg-white'}`} data-modern-samples data-modern-waiting={waiting}>
      <h2 className="text-base font-semibold text-stone-900">Modern look</h2>
      <p className="text-sm text-stone-800">{headline(data)}</p>
      {data.hasAnchors && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={`${bigButton} ${data.candidates.length ? 'border border-stone-400 bg-white text-stone-800 hover:bg-stone-100' : 'bg-stone-900 text-white hover:bg-stone-800'}`} disabled={busy} onClick={() => draw.mutate()} data-modern-draw>
            {data.candidates.length ? 'Draw more samples' : 'Draw samples'}
          </button>
          {(drawingLine(data) ?? lastLine(data.last)) && <p className="min-w-0 flex-1 basis-48 text-sm text-stone-700" aria-live="polite">{drawingLine(data) ?? lastLine(data.last)}</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm break-words text-red-700">
          {plainReason(error.message)}
        </p>
      )}
      <Choices title="People" role="character" items={samplesOf(data, 'character')} picked={sel.character} onTap={tap} disabled={use.isPending} />
      <Choices title="Places" role="set" items={samplesOf(data, 'set')} picked={sel.set} onTap={tap} disabled={use.isPending} />
      {data.candidates.length > 0 && (
        <button type="button" className={`${bigButton} w-full bg-emerald-700 text-white hover:bg-emerald-800 sm:w-auto`} disabled={!canUse(data, taps) || busy} onClick={() => sel.character && sel.set && use.mutate({ character: sel.character, set: sel.set })} data-modern-use>
          Use this person and place
        </button>
      )}
      {saved && (
        <p className="text-sm font-medium text-emerald-800" role="status">
          {saved}
        </p>
      )}
    </section>
  );
}

function Choices({ title, role, items, picked, onTap, disabled }: { title: string; role: ModernAnchorRole; items: ModernCandidateView[]; picked: string | null; onTap: (role: ModernAnchorRole, id: string) => void; disabled: boolean }) {
  if (!items.length) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-stone-900">{title}</h3>
      <ul className={`grid gap-3 ${role === 'set' ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'}`}>
        {items.map((c) => {
          const on = picked === c.assetId;
          return (
            <li key={c.assetId} className="min-w-0">
              <button
                type="button"
                className={`block w-full rounded-md bg-white p-1 text-left ring-offset-2 ${on ? 'ring-4 ring-emerald-600' : 'ring-1 ring-stone-300 hover:ring-stone-500'}`}
                aria-pressed={on}
                disabled={disabled}
                onClick={() => onTap(role, c.assetId)}
                data-modern-sample={c.assetId}
              >
                <img src={c.url} alt={`${title === 'People' ? 'Person' : 'Place'}: ${c.label}`} loading="lazy" decoding="async" className={`block h-auto w-full rounded object-contain ${role === 'set' ? 'aspect-video' : 'aspect-square bg-white'}`} />
                <span className="mt-1 block text-sm break-words text-stone-800">
                  {c.label}
                  {c.chosen && <span className="ml-1 font-semibold text-emerald-800">· in use</span>}
                  {on && !c.chosen && <span className="ml-1 font-semibold text-emerald-800">· picked</span>}
                </span>
                {c.status === 'DRAFT' && <span className="block text-xs text-amber-800">Not checked by the checker: look closely</span>}
                {c.mock && <span className="block text-xs text-stone-500">MOCK placeholder</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
