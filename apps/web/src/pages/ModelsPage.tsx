import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { pill, primary, secondary } from '../components/ui.ts';

/**
 * Compare drawing models (/channels/:ref/models, MODEL-1): the same people, poses and places of story 1 drawn by each
 * candidate drawing model, once each, the way the library draws them, with what the drawing check said of each
 * picture, in one grid on the phone. Nothing in the channel changes: the owner looks, and says which model to use.
 * GET and POST /api/animation/model-trial (apps/api/src/routes/model-trial.ts).
 */

type CellStatus = 'PASSED' | 'FAILED' | 'UNCHECKED' | 'ERROR' | 'SKIPPED';
interface Cell {
  model: string;
  item: string;
  label: string;
  kind: 'character' | 'pose' | 'set';
  status: CellStatus;
  reasons: string[];
  issues: string[];
  costUsd: number | null;
  notes: string[];
  error: string | null;
  fromFailedBase?: boolean;
  urls: { preview: string | null; original: string | null; sprite: string | null } | null;
}
interface Run {
  runId: string;
  status: 'RUNNING' | 'DONE' | 'FAILED' | 'INTERRUPTED';
  maxCostUsd: number;
  startedAt: string;
  finishedAt: string | null;
  models: { model: string; label: string }[];
  planned: number;
  spentUsd: number;
  cells: Cell[];
  summary: { model: string; label: string; pictures: number; passed: number; failed: number; unchecked: number; errors: number; costUsd: number }[];
  notes: string[];
  error: string | null;
  mock: { image: boolean; ai: boolean; storage: boolean };
}
interface Overview {
  active: { runId: string } | null;
  models: { model: string; label: string }[];
  inUse: string;
  picturesPerModel: number;
  defaultCostUsd: number;
  runs: { runId: string; status: Run['status']; startedAt: string; drawn: number; planned: number; url: string }[];
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { 'x-studio-action': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `The server answered ${res.status}`);
  return data as T;
}

const usd = (x: number) => `US$${x < 0.1 && x > 0 ? x.toFixed(3) : x.toFixed(2)}`;
const VERDICT: Record<CellStatus, { text: string; tone: string }> = {
  PASSED: { text: 'Passed the check', tone: 'bg-emerald-100 text-emerald-900' },
  FAILED: { text: 'Failed the check', tone: 'bg-red-100 text-red-900' },
  UNCHECKED: { text: 'Not checked', tone: 'bg-amber-100 text-amber-900' },
  ERROR: { text: 'Not drawn', tone: 'bg-stone-200 text-stone-800' },
  SKIPPED: { text: 'Waiting', tone: 'bg-stone-100 text-stone-600' },
};

export function ModelsPage() {
  const { ref = '' } = useParams();
  const qc = useQueryClient();
  const overview = useQuery({ queryKey: ['model-trial'], queryFn: () => call<Overview>('GET', '/api/animation/model-trial') });
  const latest = overview.data?.active?.runId ?? overview.data?.runs[0]?.runId ?? null;
  const run = useQuery({
    queryKey: ['model-trial', latest],
    enabled: !!latest,
    queryFn: () => call<Run>('GET', `/api/animation/model-trial/${latest}`),
    refetchInterval: (q) => (q.state.data?.status === 'RUNNING' ? 4_000 : false),
  });
  const [confirming, setConfirming] = useState(false);
  const start = useMutation({
    mutationFn: () => call<{ runId: string }>('POST', '/api/animation/model-trial', {}),
    onSettled: () => {
      setConfirming(false);
      return qc.invalidateQueries({ queryKey: ['model-trial'] });
    },
  });

  if (overview.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  if (overview.isError) return <p className="text-sm text-red-700">Could not load the comparison: {overview.error.message}</p>;
  const o = overview.data;
  const r = run.data;
  const running = r?.status === 'RUNNING';
  const total = o.picturesPerModel * o.models.length;

  return (
    <div className="mx-auto max-w-3xl space-y-5" data-models-page>
      <div>
        <Link to={`/channels/${encodeURIComponent(ref)}`} className="inline-flex min-h-11 items-center text-sm text-stone-500 hover:underline">
          ← Channel
        </Link>
        <h1 className="mt-1 text-2xl font-semibold">Compare drawing models</h1>
        <p className="mt-2 text-sm text-stone-600">
          Four people from story 1 (with one pose each, all of them using their hands) and two of its places, drawn by each of {o.models.length} drawing models: {total} pictures. Each is drawn once, the way your library draws, and the drawing check
          says what it sees wrong. Nothing in your channel changes. Look at the faces, hands and arms, and anything extra drawn in, then tell me in chat which model you like.
        </p>
      </div>

      {r?.mock && (r.mock.image || r.mock.ai) && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200">This server uses stand-ins for {r.mock.image ? 'the pictures' : 'the check'}: these are not real drawings.</p>}

      {!running && (
        <section className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-stone-200" data-models-start>
          <p className="text-lg font-semibold">May spend up to {usd(o.defaultCostUsd)}</p>
          <p className="text-sm text-stone-600">About US$3 is expected: under US$1 for the pictures, and the rest for the check of each picture. It stops before it would pass the limit, and takes about 10 minutes.</p>
          {confirming ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${primary} min-h-11`} disabled={start.isPending} onClick={() => start.mutate()} data-models-confirm>
                {start.isPending ? 'Starting…' : `Yes, spend up to ${usd(o.defaultCostUsd)}`}
              </button>
              <button type="button" className={`${secondary} min-h-11`} onClick={() => setConfirming(false)}>
                Not now
              </button>
            </div>
          ) : (
            <button type="button" className={`${primary} min-h-11`} onClick={() => setConfirming(true)} data-models-go>
              {r ? 'Draw them again' : 'Draw the comparison'}
            </button>
          )}
          {start.isError && <p className="text-sm text-red-700">{start.error.message}</p>}
        </section>
      )}

      {r && <Grid run={r} inUse={o.inUse} />}
    </div>
  );
}

function Grid({ run, inUse }: { run: Run; inUse: string }) {
  const drawn = run.cells.filter((c) => c.urls).length;
  const items = [...new Map(run.cells.map((c) => [c.item, c])).values()];
  // Each model's tally from its pictures so far (the run's own summary comes only at its end).
  const summary = (model: string) => {
    const own = run.cells.filter((c) => c.model === model && c.urls);
    return own.length ? { pictures: own.length, passed: own.filter((c) => c.status === 'PASSED').length, costUsd: own.reduce((n, c) => n + (c.costUsd ?? 0), 0) } : null;
  };
  return (
    <section className="space-y-4" data-models-grid>
      <div className="rounded-lg bg-white p-4 ring-1 ring-stone-200">
        <p className="font-semibold">
          {run.status === 'RUNNING' ? `Drawing… ${drawn} of ${run.planned} pictures` : run.status === 'DONE' ? `Done: ${drawn} pictures` : run.status === 'INTERRUPTED' ? `Stopped after ${drawn} pictures` : `It failed after ${drawn} pictures`}
          <span className="font-normal text-stone-600"> · spent {usd(run.spentUsd)}</span>
        </p>
        {run.error && <p className="mt-1 text-sm text-red-700">{run.error}</p>}
        {drawn > 0 && (
          <ul className="mt-3 grid grid-cols-2 gap-2 text-sm">
            {run.models.map((m) => {
              const s = summary(m.model);
              return (
                <li key={m.model} className="rounded-md bg-stone-50 p-2">
                  <span className="font-medium">{m.label}</span>
                  {m.model === inUse && <span className={`${pill} ml-1 bg-stone-200 text-stone-700`}>in use now</span>}
                  {s && (
                    <span className="block text-stone-600">
                      {s.passed} of {s.pictures} passed · pictures {usd(s.costUsd)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {items.map((first) => (
        <div key={first.item} className="space-y-2">
          <h2 className="text-base font-semibold">{first.label}</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {run.models.map((m) => {
              const cell = run.cells.find((c) => c.item === first.item && c.model === m.model);
              return <CellCard key={m.model} cell={cell} label={m.label} />;
            })}
          </div>
        </div>
      ))}
      {run.notes.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-stone-500">
          {run.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function CellCard({ cell, label }: { cell: Cell | undefined; label: string }) {
  const verdict = VERDICT[cell?.status ?? 'SKIPPED'];
  const said = cell ? (cell.reasons.length ? cell.reasons : cell.issues) : [];
  return (
    <figure className="overflow-hidden rounded-lg bg-white ring-1 ring-stone-200" data-models-cell={cell?.status ?? 'SKIPPED'}>
      {cell?.urls?.preview ? (
        <a href={cell.urls.original ?? cell.urls.preview} target="_blank" rel="noreferrer">
          <img src={cell.urls.preview} alt={`${cell.label}, drawn by ${label}`} className={`w-full bg-white object-contain ${cell.kind === 'set' ? 'aspect-video' : 'aspect-square'}`} loading="lazy" />
        </a>
      ) : (
        <div className={`flex w-full items-center justify-center bg-stone-100 p-2 text-center text-xs text-stone-500 ${cell?.kind === 'set' ? 'aspect-video' : 'aspect-square'}`}>{cell?.error ?? 'Not drawn yet'}</div>
      )}
      <figcaption className="space-y-1 p-2 text-xs">
        <p className="font-medium text-stone-900">{label}</p>
        <span className={`${pill} ${verdict.tone}`}>{verdict.text}</span>
        {cell?.fromFailedBase && <p className="text-stone-500">Drawn from this model&apos;s picture of the person, which failed its check.</p>}
        {said.slice(0, 3).map((x) => (
          <p key={x} className="break-words text-stone-600">
            {x}
          </p>
        ))}
      </figcaption>
    </figure>
  );
}
