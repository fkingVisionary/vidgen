import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { withLocal } from '../format.ts';
import { primary, secondary } from './ui.ts';

/**
 * The thumbnail preview on the Sample page (THUMB-1, SW-035): the channel's two thumbnail styles (the banner over a
 * painted scene, and the big reaction) for the sample's story or a topic the owner types, with the words they type
 * and a costume they may pick. One painting, capped at $0.30 (said on the page), recorded on the sample's ledger as
 * the title preview's spend is. GET and POST /api/channels/:ref/thumbnail-preview (apps/api/src/routes/sample.ts).
 */

interface PreviewRun {
  id: string;
  subject: string;
  createdAt: string;
  costume: string | null;
  scene: { source: 'painted' | 'fallback'; mock: boolean; costUsd: number | null; note: string | null };
  spentUsd: number;
  maxCostUsd: number;
  thumbnails: { layout: string; name: string; text: string; url: string }[];
}
interface PreviewView {
  capUsd: number;
  estimateUsd: number | null;
  story: string;
  topics: string[];
  costumes: { key: string; name: string }[];
  refused: string | null;
  refusedCode: string | null;
  mock: { image: boolean; storage: boolean };
  preview: PreviewRun | null;
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { 'x-studio-action': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `The server answered ${res.status}`);
  return data as T;
}

const cents = (usd: number) => `$${usd > 0 && usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;
const input = 'mt-1 block min-h-11 w-full min-w-0 rounded-md border border-stone-300 px-3 py-2 text-base';

export function ThumbnailPreview({ channelRef }: { channelRef: string }) {
  const qc = useQueryClient();
  const [topic, setTopic] = useState('');
  const [words, setWords] = useState('');
  const [bigWords, setBigWords] = useState('');
  const [costume, setCostume] = useState('');
  const base = `/api/channels/${encodeURIComponent(channelRef)}/thumbnail-preview`;
  const key = ['thumbnail-preview', channelRef];
  const view = useQuery({ queryKey: key, queryFn: () => request<PreviewView>('GET', base) });
  const start = useMutation({
    mutationFn: () => request<PreviewView>('POST', base, { ...(topic.trim() ? { topic: topic.trim() } : {}), ...(words.trim() ? { words: words.trim() } : {}), ...(bigWords.trim() ? { bigWords: bigWords.trim() } : {}), costume: costume || null }),
    onSuccess: (v) => qc.setQueryData(key, v),
  });
  const v = view.data;
  const run = v?.preview ?? null;

  return (
    <section className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-stone-200" data-thumbnail-preview>
      <div>
        <h2 className="text-lg font-semibold">Thumbnail preview</h2>
        <p className="mt-1 text-sm text-stone-600">
          The channel&apos;s two thumbnail styles for a story: the yellow banner beside the presenter over a painted scene, and his big reaction under one or two words. An episode&apos;s own thumbnails use its story and words checked
          against what it says.
        </p>
      </div>
      {view.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {view.isError && <p className="text-sm text-red-700">Could not load the preview: {view.error.message}</p>}
      {v && (
        <>
          {run && (
            <div className="space-y-2" data-thumbnail-preview-done>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {run.thumbnails.map((t) => (
                  <figure key={t.layout} className="space-y-1" data-thumbnail-style={t.layout}>
                    <img src={t.url} alt={`${t.name}: ${t.text}`} className="aspect-video w-full rounded-md object-cover ring-1 ring-stone-300" />
                    <figcaption className="text-sm break-words text-stone-700">
                      <span className="font-medium text-stone-900">{t.name}</span> “{t.text}”
                    </figcaption>
                  </figure>
                ))}
              </div>
              <p className="text-sm break-words text-stone-700">
                “{run.subject}”{run.costume ? `, ${v.costumes.find((c) => c.key === run.costume)?.name ?? run.costume}` : ''}. {run.scene.source === 'painted' ? 'Painted once for both.' : 'Not painted:'} {run.scene.note ?? ''} Spent {withLocal(cents(run.spentUsd), run.spentUsd)} of its {cents(run.maxCostUsd)} limit.
              </p>
            </div>
          )}
          <label className="block text-sm font-medium text-stone-800">
            Story or topic
            <input type="text" value={topic} maxLength={120} placeholder={`Empty: the sample's story, ${v.story}`} onChange={(e) => setTopic(e.target.value)} className={input} data-thumbnail-topic />
          </label>
          {v.topics.length > 0 && (
            <div className="flex flex-wrap gap-2" data-thumbnail-topics>
              {v.topics.map((t) => (
                <button key={t} type="button" className={`${secondary} min-h-11 max-w-full text-left break-words ${t === topic.trim() ? 'ring-2 ring-stone-900' : ''}`} onClick={() => setTopic(t)}>
                  {t}
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block text-sm font-medium text-stone-800">
              Banner words (2 to 4)
              <input type="text" value={words} maxLength={60} placeholder="Empty: the topic's first words" onChange={(e) => setWords(e.target.value)} className={input} data-thumbnail-words />
            </label>
            <label className="block text-sm font-medium text-stone-800">
              Big reaction words (1 or 2)
              <input type="text" value={bigWords} maxLength={40} placeholder="Empty: its longest word" onChange={(e) => setBigWords(e.target.value)} className={input} data-thumbnail-big-words />
            </label>
            <label className="block text-sm font-medium text-stone-800">
              Costume
              <select value={costume} onChange={(e) => setCostume(e.target.value)} className={input} data-thumbnail-costume>
                <option value="">None</option>
                {v.costumes.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="text-sm text-stone-700" data-thumbnail-cost>
            One painting for both: {v.estimateUsd === null ? 'it cannot be priced' : `about ${withLocal(cents(v.estimateUsd), v.estimateUsd)}`}. It may spend up to {cents(v.capUsd)}, and draws on a plain ground instead if the painting
            fails.
            {v.mock.image && <span className="text-amber-800"> This server uses a stand-in image model: the picture behind is a placeholder, not a painting.</span>}
          </p>
          {v.refused && (
            <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-800" data-thumbnail-refused>
              {v.refused}
            </p>
          )}
          {start.isError && (
            <p className="rounded-md bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200" role="alert">
              {start.error.message}
            </p>
          )}
          <button type="button" className={`${primary} min-h-11 w-full sm:w-auto`} disabled={!!v.refused || start.isPending} onClick={() => start.mutate()} data-thumbnail-make>
            {start.isPending ? 'Painting and drawing…' : 'Make the thumbnail preview'}
          </button>
        </>
      )}
    </section>
  );
}
