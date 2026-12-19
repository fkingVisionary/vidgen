import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { withLocal } from '../format.ts';
import { primary, secondary } from './ui.ts';

/**
 * The Costume preview on the Sample page (COSTUME-2): the owner types a topic or a setting (and the costume, if they
 * like); the candidates are made by every designer the server has (drawn, painted), each shown on his heads at full
 * size and as in a phone thumbnail, with the Judge's scores on the rubric, its cost, and the one an episode would wear
 * (the best above the bar; none when none clears it). Any candidate that passed the checks can be kept into the
 * channel's library. Capped at $0.60 a preview (said on the page), recorded on the sample's ledger.
 * GET and POST /api/channels/:ref/costume-preview, POST …/keep (apps/api/src/routes/sample.ts).
 */

interface Candidate {
  label: string;
  designer: 'drawn' | 'painted';
  round: 'first' | 'improved';
  scores: Record<string, number> | null;
  score: number | null;
  clean: boolean | null;
  passed: boolean;
  problems: string[];
  notes: string[];
  costUsd: number;
  sheetUrl: string | null;
  kept: string | null;
  canKeep: boolean;
}
interface Run {
  id: string;
  topic: string;
  costume: string | null;
  createdAt: string;
  spentUsd: number;
  estimateUsd: number | null;
  maxCostUsd: number;
  pick: string | null;
  reason: string;
  unavailable: { designer: string; reason: string }[];
  mock: boolean;
  candidates: Candidate[];
}
interface View {
  capUsd: number;
  bar: { min: number; mean: number };
  rubric: Record<string, string>;
  designers: { designer: string; available: boolean; reason: string | null }[];
  estimateUsd: number | null;
  refused: string | null;
  mock: { ai: boolean; image: boolean; storage: boolean };
  preview: Run | null;
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { 'x-studio-action': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `The server answered ${res.status}`);
  return data as T;
}

const cents = (usd: number) => `$${usd > 0 && usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;
const input = 'mt-1 block min-h-11 w-full min-w-0 rounded-md border border-stone-300 px-3 py-2 text-base';
const SCORE_WORDS: Record<string, string> = { onModel: 'On model', readsAtPhoneSize: 'Reads at phone size', fitsTheme: 'Fits the theme', craft: 'Craft', faceClear: 'Face clear' };
const DESIGNER_WORDS: Record<string, string> = { drawn: 'Drawn (vector)', painted: 'Painted (image edit)' };

export function CostumePreview({ channelRef }: { channelRef: string }) {
  const qc = useQueryClient();
  const [topic, setTopic] = useState('');
  const [costume, setCostume] = useState('');
  const base = `/api/channels/${encodeURIComponent(channelRef)}/costume-preview`;
  const key = ['costume-preview', channelRef];
  const view = useQuery({ queryKey: key, queryFn: () => request<View>('GET', base) });
  const start = useMutation({ mutationFn: () => request<View>('POST', base, { topic: topic.trim(), ...(costume.trim() ? { costume: costume.trim() } : {}) }), onSuccess: (v) => qc.setQueryData(key, v) });
  const keep = useMutation({
    mutationFn: (label: string) => request<View>('POST', `${base}/keep`, { previewId: view.data!.preview!.id, label }),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      void qc.invalidateQueries({ queryKey: ['channel-brand', channelRef] });
    },
  });
  const v = view.data;
  const run = v?.preview ?? null;
  return (
    <section className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-stone-200" data-costume-preview>
      <div>
        <h2 className="text-lg font-semibold">Costume preview</h2>
        <p className="mt-1 text-sm text-stone-600">
          Every episode gets its own costume on the presenter&apos;s head, designed for its theme and setting. Type one and see the candidates each designer makes, how the Judge scores them, what they cost, and the one an episode would wear.
        </p>
      </div>
      {view.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {view.isError && <p className="text-sm text-red-700">Could not load the preview: {view.error.message}</p>}
      {v && (
        <>
          {run && (
            <div className="space-y-3" data-costume-preview-done>
              <p className="text-sm break-words text-stone-800">
                <span className="font-medium">“{run.topic}”</span>
                {run.costume ? `, ${run.costume}` : ''}. {run.pick ? `An episode would wear ${run.pick}.` : 'None cleared the bar: an episode would wear the closest library piece.'} {run.reason}. Spent {withLocal(cents(run.spentUsd), run.spentUsd)} of its {cents(run.maxCostUsd)} limit.
                {run.mock && <span className="text-amber-800"> Made with stand-in models: the candidates and scores are placeholders, not real designs.</span>}
              </p>
              {run.unavailable.length > 0 && <p className="text-sm text-stone-600">{run.unavailable.map((u) => `${DESIGNER_WORDS[u.designer] ?? u.designer}: ${u.reason}`).join('. ')}.</p>}
              <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-costume-candidates>
                {run.candidates.map((c) => (
                  <li key={c.label} className={`space-y-2 rounded-md p-2 ring-1 ${c.label === run.pick ? 'bg-emerald-50 ring-2 ring-emerald-600' : 'ring-stone-200'}`} data-costume-candidate={c.label}>
                    <p className="text-sm font-semibold text-stone-900">
                      {c.label} · {DESIGNER_WORDS[c.designer] ?? c.designer}
                      {c.round === 'improved' ? ' · improved' : ''}
                      {c.label === run.pick ? ' · the pick' : ''}
                      {c.score !== null ? ` · ${c.score.toFixed(1)}` : ''} · {cents(c.costUsd)}
                    </p>
                    {c.sheetUrl ? <img src={c.sheetUrl} alt={`Candidate ${c.label} on his heads, full size and as in a phone thumbnail`} className="w-full rounded ring-1 ring-stone-300" loading="lazy" /> : <p className="text-sm text-stone-600">Not shown: {c.problems.join('; ') || 'it did not pass the checks'}.</p>}
                    {c.scores && (
                      <dl className="grid grid-cols-2 gap-x-3 text-xs text-stone-700 sm:grid-cols-3">
                        {Object.entries(c.scores).map(([k, n]) => (
                          <div key={k} className="flex justify-between gap-2">
                            <dt>{SCORE_WORDS[k] ?? k}</dt>
                            <dd className={n < v.bar.min ? 'font-semibold text-red-700' : 'font-semibold'}>{n}</dd>
                          </div>
                        ))}
                        {c.clean === false && <div className="font-semibold text-red-700">Not clean</div>}
                      </dl>
                    )}
                    {c.notes.length > 0 && <p className="text-xs break-words text-stone-600">The Judge: {c.notes.join('; ')}</p>}
                    {c.kept ? (
                      <p className="text-sm font-medium text-emerald-800">Kept in the library as {c.kept}.</p>
                    ) : (
                      c.canKeep && (
                        <button type="button" className={`${secondary} min-h-11`} disabled={keep.isPending} onClick={() => keep.mutate(c.label)}>
                          Keep {c.label} in the library
                        </button>
                      )
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-sm font-medium text-stone-800">
              Topic or setting
              <input type="text" value={topic} maxLength={160} placeholder="The Wall Street crash of 1929" onChange={(e) => setTopic(e.target.value)} className={input} data-costume-topic />
            </label>
            <label className="block text-sm font-medium text-stone-800">
              Costume (optional)
              <input type="text" value={costume} maxLength={100} placeholder="Empty: the designer decides" onChange={(e) => setCostume(e.target.value)} className={input} data-costume-name />
            </label>
          </div>
          <p className="text-sm text-stone-700" data-costume-cost>
            {v.designers.map((d) => `${DESIGNER_WORDS[d.designer] ?? d.designer}: ${d.available ? 'yes' : `no (${d.reason})`}`).join('. ')}. About {v.estimateUsd === null ? 'an unknown amount' : withLocal(cents(v.estimateUsd), v.estimateUsd)} at most; it may spend up to {cents(v.capUsd)}. The bar: every score {v.bar.min}+ and a mean of {v.bar.mean}+.
            {(v.mock.ai || v.mock.image) && <span className="text-amber-800"> This server uses stand-in models: the candidates are placeholders.</span>}
          </p>
          {v.refused && <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-800">{v.refused}</p>}
          {(start.error ?? keep.error) && (
            <p className="rounded-md bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200" role="alert">
              {(start.error ?? keep.error)!.message}
            </p>
          )}
          <button type="button" className={`${primary} min-h-11 w-full sm:w-auto`} disabled={!!v.refused || start.isPending || topic.trim().length < 3} onClick={() => start.mutate()} data-costume-make>
            {start.isPending ? 'Designing and judging… (about a minute)' : 'Make the costume preview'}
          </button>
        </>
      )}
    </section>
  );
}
