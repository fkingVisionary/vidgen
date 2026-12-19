import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { withLocal } from '../format.ts';
import { primary, secondary, summary } from './ui.ts';

/**
 * The sound preview on the Sample page (SOUND-3): the newest sample's narration mixed again with real sound effects
 * (the same sounds a video gets, made the same way) and the channel's music, so the owner hears whether each effect
 * fits its words and sits quietly under the talking. An audio player, then the cue list: each effect, its time, the
 * words it sits on, why it is there, and its level against the voice. GET and POST
 * /api/channels/:ref/sound-preview (apps/api/src/routes/sample.ts).
 */

type Status = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
interface Cue {
  id: string;
  kind: 'bed' | 'action' | 'whoosh' | 'impact';
  what: string;
  cue: string;
  startSec: number;
  endSec: number;
  words: string;
  underSpeech: boolean;
  aimDb: number;
  measuredDb: number | null;
  reused: boolean | null;
}
interface Dropped {
  what: string;
  why: string;
}
interface PreviewRun {
  id: string;
  status: Status;
  createdAt: string;
  finishedAt: string | null;
  maxCostUsd: number;
  progress: { message: string; at: string } | null;
  spentUsd: number;
  error: string | null;
  result: {
    audioUrl: string;
    durationSec: number;
    cues: Cue[];
    dropped: Dropped[];
    music: { cues: number; tracks: string[]; note: string };
    levelsOk: boolean | null;
    sounds: { generated: number; reused: number; missing: { key: string; why: string }[] };
    mock: boolean;
  } | null;
}
interface PreviewView {
  capUsd: number;
  sample: { id: string; finishedAt: string | null } | null;
  planned: { cues: Cue[]; dropped: Dropped[] } | null;
  estimateUsd: number | null;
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
const clock = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, '0')}`;
const KIND: Record<Cue['kind'], string> = { bed: 'Background', action: 'Effect', whoosh: 'Whoosh (a cut)', impact: 'Thump (the reveal)' };

export function SoundPreview({ channelRef }: { channelRef: string }) {
  const qc = useQueryClient();
  const base = `/api/channels/${encodeURIComponent(channelRef)}/sound-preview`;
  const key = ['sound-preview', channelRef];
  const view = useQuery({
    queryKey: key,
    queryFn: () => request<PreviewView>('GET', base),
    refetchInterval: (q) => (q.state.data?.preview && (q.state.data.preview.status === 'QUEUED' || q.state.data.preview.status === 'RUNNING') ? 2_000 : false),
  });
  const [confirming, setConfirming] = useState(false);
  const start = useMutation({
    mutationFn: () => request<PreviewView>('POST', base, {}),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      setConfirming(false);
    },
    onError: () => setConfirming(false),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  const v = view.data;
  const run = v?.preview ?? null;
  const busy = !!run && (run.status === 'QUEUED' || run.status === 'RUNNING');

  return (
    <section className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-stone-200" data-sound-preview>
      <div>
        <h2 className="text-lg font-semibold">Sound preview</h2>
        <p className="mt-1 text-sm text-stone-600">
          The newest sample&apos;s narration again, with real sound effects and the channel&apos;s music, so you can hear whether each sound fits its words and stays quietly behind the talking. Under the player: every sound, when it
          plays, the words it sits on, and how far under the voice it is.
        </p>
      </div>
      {view.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {view.isError && <p className="text-sm text-red-700">Could not load the sound preview: {view.error.message}</p>}
      {v && (
        <>
          {run && <RunSection run={run} />}
          {v.mock.voice && <p className="text-sm text-amber-800">This server uses stand-in sounds (placeholder tones): the preview shows the timing and the levels, not the real sounds.</p>}
          {!busy && v.planned && (!run || run.status !== 'DONE') && (
            <details open={!run}>
              <summary className={summary}>What it would play ({v.planned.cues.length} sounds)</summary>
              <CueList cues={v.planned.cues} dropped={v.planned.dropped} />
            </details>
          )}
          <p className="text-sm text-stone-700" data-sound-cost>
            {v.estimateUsd === null ? 'It cannot be priced yet.' : <>At most about {withLocal(cents(v.estimateUsd), v.estimateUsd)} (sounds already made for the sample are free).</>} It may spend up to {cents(v.capUsd)} and stops before it would pass that.
          </p>
          {v.refused && !busy && (
            <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-800" data-sound-refused>
              {v.refused}
            </p>
          )}
          {start.isError && (
            <p className="rounded-md bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200" role="alert">
              {start.error.message}
            </p>
          )}
          {!confirming ? (
            <button type="button" className={`${primary} min-h-11 w-full sm:w-auto`} disabled={busy || !!v.refused || start.isPending} onClick={() => setConfirming(true)} data-sound-make>
              {busy ? 'Making the sound preview…' : run?.status === 'DONE' ? 'Make the sound preview again' : 'Make the sound preview'}
            </button>
          ) : (
            <div className="space-y-2 rounded-md bg-stone-50 p-3 ring-1 ring-stone-200" data-sound-confirm>
              <p className="text-sm font-medium">Mix the newest sample again with real sound effects, spending up to {withLocal(cents(v.capUsd), v.capUsd)}?</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={`${primary} min-h-11 flex-1 sm:flex-none`} disabled={start.isPending} onClick={() => start.mutate()}>
                  {start.isPending ? 'Starting…' : 'Yes, make it'}
                </button>
                <button type="button" className={`${secondary} min-h-11 flex-1 sm:flex-none`} disabled={start.isPending} onClick={() => setConfirming(false)}>
                  Not now
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function RunSection({ run }: { run: PreviewRun }) {
  if (run.status === 'QUEUED' || run.status === 'RUNNING') {
    return (
      <div className="space-y-1 rounded-md bg-stone-50 p-3 ring-1 ring-stone-200" aria-live="polite" data-sound-running>
        <div className="flex items-center gap-2">
          <span className="inline-block h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-amber-500" />
          <p className="font-medium">{run.status === 'QUEUED' ? 'Waiting for the worker' : 'Making the sound preview'}</p>
        </div>
        {run.progress && <p className="text-sm break-words text-stone-700">{run.progress.message}</p>}
        <p className="text-sm text-stone-600">Spent so far {withLocal(cents(run.spentUsd), run.spentUsd)}. This updates by itself.</p>
      </div>
    );
  }
  if (run.status === 'FAILED') {
    return (
      <p className="rounded-md bg-red-50 p-3 text-sm break-words text-red-900 ring-1 ring-red-200" data-sound-failed>
        The last sound preview did not finish. {run.error}
      </p>
    );
  }
  const r = run.result;
  if (!r) return <p className="text-sm text-stone-600">The sound preview finished, but its result cannot be read.</p>;
  return (
    <div className="space-y-2" data-sound-done>
      <audio controls preload="metadata" src={r.audioUrl} className="w-full" data-sound-audio>
        <a href={r.audioUrl}>Download the sound preview</a>
      </audio>
      <dl className="space-y-1 text-sm">
        <Fact term="Length">{r.durationSec.toFixed(1)} seconds</Fact>
        <Fact term="Sounds">
          {r.cues.length} in the mix ({r.sounds.generated} made now, {r.sounds.reused} already made){r.sounds.missing.length ? `; ${r.sounds.missing.length} could not be had` : ''}
          {r.levelsOk === false ? '. One is louder than it should be (see the list).' : '. Each sits at its level under the voice.'}
        </Fact>
        <Fact term="Music">{r.music.note}</Fact>
        <Fact term="Spent">{withLocal(cents(run.spentUsd), run.spentUsd)} of its {cents(run.maxCostUsd)} limit</Fact>
      </dl>
      {r.mock && <p className="text-sm text-amber-800">Stand-in sounds: placeholder tones, timing and levels only.</p>}
      <CueList cues={r.cues} dropped={r.dropped} />
    </div>
  );
}

function CueList({ cues, dropped }: { cues: Cue[]; dropped: Dropped[] }) {
  const spots = cues.filter((c) => c.kind !== 'bed');
  const beds = cues.filter((c) => c.kind === 'bed');
  return (
    <div className="space-y-2" data-sound-cues>
      {spots.length === 0 && <p className="text-sm text-stone-600">No sound effects: nothing in the words or the pictures asks for one.</p>}
      <ol className="space-y-2">
        {[...spots, ...beds].map((c) => (
          <li key={c.id} className="rounded-md bg-stone-50 p-2 text-sm ring-1 ring-stone-200" data-sound-cue={c.kind}>
            <p className="font-medium break-words text-stone-900">
              {clock(c.startSec)} · {KIND[c.kind]}: {c.what}
            </p>
            <p className="break-words text-stone-700">{c.kind === 'bed' ? `Under: “${c.words || '…'}”` : c.words ? `On the words: “${c.words}”` : 'In a pause'}</p>
            <p className="break-words text-stone-600">Why: {c.cue}</p>
            <p className="text-stone-600">
              Level: {c.aimDb} dB under the voice{c.kind === 'bed' ? ' while he talks' : c.underSpeech ? ' (under his words)' : ' (in a pause)'}
              {c.measuredDb !== null ? `, measured ${c.measuredDb.toFixed(1)} dB` : ''}
            </p>
          </li>
        ))}
      </ol>
      {dropped.length > 0 && (
        <details>
          <summary className={summary}>Left out ({dropped.length})</summary>
          <ul className="mt-1 space-y-1 text-xs text-stone-700">
            {dropped.map((d, i) => (
              <li key={`${d.what}-${i}`} className="break-words">
                {d.what}: {d.why}
              </li>
            ))}
          </ul>
        </details>
      )}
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
