import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { withLocal } from '../format.ts';
import { VideoPlayer } from './player.tsx';
import { primary, secondary } from './ui.ts';

/**
 * The title intro preview on the Sample page (SW-033): the owner types a title, or picks one of the channel's topic
 * ideas, sees what it is expected to cost, taps once, and gets the 3 to 5 second title flash an episode opens with:
 * the title read aloud by the channel's voice, its words slamming in as they are heard, with people and props from
 * the channel's library. GET and POST /api/channels/:ref/title-preview (apps/api/src/routes/sample.ts).
 */

type Status = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
interface PreviewRun {
  id: string;
  status: Status;
  title: string;
  createdAt: string;
  finishedAt: string | null;
  maxCostUsd: number;
  progress: { message: string; at: string } | null;
  spentUsd: number;
  error: string | null;
  result: {
    videoUrl: string;
    durationSec: number;
    theme: { key: string; reason: string };
    characters: string[];
    props: string[];
    sounds: { placed: number; missing: number; levelsOk: boolean | null };
    castNotes: string[];
  } | null;
}
interface PreviewView {
  capUsd: number;
  maxChars: number;
  estimate: { title: string; voice: string | null; characters: number; usd: { voice: number | null; sounds: number | null; total: number | null }; notes: string[] } | null;
  topics: string[];
  cast: { people: number; props: number };
  refused: string | null;
  refusedCode: string | null;
  mock: { voice: boolean; storage: boolean };
  preview: PreviewRun | null;
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { 'x-studio-action': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `The server answered ${res.status}`);
  return data as T;
}

const cents = (usd: number) => `$${usd > 0 && usd < 0.1 ? usd.toFixed(3) : usd.toFixed(2)}`;
const THEMES: Record<string, string> = { 'case-file': 'case file (a spotlight on a dark stage)', money: 'money (yellow rays)', disaster: 'disaster (red rays)', 'say-what': 'Say What? (yellow rays)' };

/** The typed title, settled for a moment before the estimate is asked for again. */
function useSettled(value: string, ms = 400): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

export function TitlePreview({ channelRef }: { channelRef: string }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const settled = useSettled(title.trim());
  const base = `/api/channels/${encodeURIComponent(channelRef)}/title-preview`;
  const key = ['title-preview', channelRef, settled];
  const view = useQuery({
    queryKey: key,
    queryFn: () => request<PreviewView>('GET', settled ? `${base}?title=${encodeURIComponent(settled)}` : base),
    placeholderData: (previous) => previous,
    refetchInterval: (q) => (q.state.data?.preview && (q.state.data.preview.status === 'QUEUED' || q.state.data.preview.status === 'RUNNING') ? 2_000 : false),
  });
  const start = useMutation({
    mutationFn: () => request<PreviewView>('POST', base, { title: title.trim() }),
    onSuccess: (v) => qc.setQueryData(key, v),
    onSettled: () => qc.invalidateQueries({ queryKey: ['title-preview', channelRef] }),
  });

  const v = view.data;
  const run = v?.preview ?? null;
  const busy = !!run && (run.status === 'QUEUED' || run.status === 'RUNNING');
  const typed = title.trim();
  const tooLong = !!v && typed.length > v.maxChars;
  const total = v?.estimate?.usd.total ?? null;
  // The estimate is for the title as typed once it has settled (before: for a nominal title).
  const forTyped = !!typed && v?.estimate?.title === typed;

  return (
    <section className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-stone-200" data-title-preview>
      <div>
        <h2 className="text-lg font-semibold">Title intro preview</h2>
        <p className="mt-1 text-sm text-stone-600">
          How an episode opens: its title read aloud by the channel&apos;s voice, each word landing as it is heard, with people and props from the channel&apos;s library running off at the end. 3 to 5 seconds, then the
          introduction.
        </p>
      </div>
      {view.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {view.isError && <p className="text-sm text-red-700">Could not load the preview: {view.error.message}</p>}
      {v && (
        <>
          {run && <PreviewRunSection run={run} />}
          <label className="block text-sm font-medium text-stone-800">
            Title
            <input
              type="text"
              value={title}
              maxLength={v.maxChars + 20}
              placeholder="Type a title, e.g. The Money That Stopped Working"
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 block min-h-11 w-full min-w-0 rounded-md border border-stone-300 px-3 py-2 text-base"
              data-title-input
            />
          </label>
          {tooLong && <p className="text-sm text-red-700">A title is at most {v.maxChars} characters.</p>}
          {v.topics.length > 0 && (
            <div>
              <p className="text-sm text-stone-600">Or pick one of the channel&apos;s topic ideas:</p>
              <div className="mt-1 flex flex-wrap gap-2" data-title-topics>
                {v.topics.map((t) => (
                  <button key={t} type="button" className={`${secondary} min-h-11 max-w-full text-left break-words ${t === typed ? 'ring-2 ring-stone-900' : ''}`} onClick={() => setTitle(t)}>
                    {t}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="space-y-1 text-sm text-stone-700" data-title-cost>
            <p>
              Expected{forTyped ? '' : ' for a title of about this length'}:{' '}
              {total === null ? (
                'it cannot be priced'
              ) : (
                <>
                  about {withLocal(cents(total), total)} (voice {v.estimate!.usd.voice === null ? 'unpriced' : cents(v.estimate!.usd.voice)}, sounds {v.estimate!.usd.sounds === null ? 'unpriced' : cents(v.estimate!.usd.sounds)})
                </>
              )}
              . It may spend up to {cents(v.capUsd)} and stops before it would pass that.
            </p>
            <p>
              Read by {v.estimate?.voice ?? 'no voice yet'};{' '}
              {v.cast.people > 0 ? `${v.cast.people} of the channel's people` : 'no one from the library yet (none can run), so the title alone'}
              {v.cast.props > 0 ? ` and ${Math.min(2, v.cast.props)} prop${Math.min(2, v.cast.props) === 1 ? '' : 's'}` : ''}. An episode&apos;s own flash shows the people of its own stories.
            </p>
            {v.mock.voice && <p className="text-amber-800">This server uses a stand-in voice: the preview shows the timing, not the narrator.</p>}
          </div>
          {v.refused && !busy && (
            <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-800" data-title-refused>
              {v.refused}
            </p>
          )}
          {start.isError && (
            <p className="rounded-md bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200" role="alert">
              {start.error.message}
            </p>
          )}
          <button type="button" className={`${primary} min-h-11 w-full sm:w-auto`} disabled={!typed || tooLong || busy || !!v.refused || start.isPending} onClick={() => start.mutate()} data-title-make>
            {start.isPending ? 'Starting…' : busy ? 'Making the preview…' : 'Make the title preview'}
          </button>
        </>
      )}
    </section>
  );
}

function PreviewRunSection({ run }: { run: PreviewRun }) {
  if (run.status === 'QUEUED' || run.status === 'RUNNING') {
    return (
      <div className="space-y-1 rounded-md bg-stone-50 p-3 ring-1 ring-stone-200" aria-live="polite" data-title-running>
        <div className="flex items-center gap-2">
          <span className="inline-block h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-amber-500" />
          <p className="font-medium break-words">{run.status === 'QUEUED' ? 'Waiting for the worker' : `Making “${run.title}”`}</p>
        </div>
        {run.progress && <p className="text-sm break-words text-stone-700">{run.progress.message}</p>}
        <p className="text-sm text-stone-600">Spent so far {withLocal(cents(run.spentUsd), run.spentUsd)}. This updates by itself.</p>
      </div>
    );
  }
  if (run.status === 'FAILED') {
    return (
      <p className="rounded-md bg-red-50 p-3 text-sm break-words text-red-900 ring-1 ring-red-200" data-title-failed>
        The last preview did not finish. {run.error}
      </p>
    );
  }
  const r = run.result;
  if (!r) return <p className="text-sm text-stone-600">The preview finished, but its result cannot be read.</p>;
  return (
    <div className="space-y-2" data-title-done>
      <VideoPlayer src={r.videoUrl} className="aspect-video w-full rounded-lg bg-black" />
      <dl className="space-y-1 text-sm">
        <Fact term="Title">
          “{run.title}”, {r.durationSec.toFixed(1)} seconds
        </Fact>
        <Fact term="Look">{THEMES[r.theme.key] ?? r.theme.key}: {r.theme.reason}</Fact>
        <Fact term="On screen">{r.characters.length ? `${r.characters.join(' and ')}${r.props.length ? `, with ${r.props.join(' and ')}` : ''}` : 'The title alone (no one in the library can run yet)'}</Fact>
        <Fact term="Sounds">{r.sounds.placed ? `${r.sounds.placed} placed under the voice${r.sounds.levelsOk === false ? ' (one is louder than it should be)' : ''}` : 'None could be had: the voice only'}</Fact>
        <Fact term="Spent">{withLocal(cents(run.spentUsd), run.spentUsd)} of its {cents(run.maxCostUsd)} limit</Fact>
      </dl>
    </div>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="font-medium text-stone-900">{term}</dt>
      <dd className="min-w-0 break-words text-stone-700">{children}</dd>
    </div>
  );
}
