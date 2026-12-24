import { LOOK_BROKEN_MAX, lookTiers } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { checkName, checkWord, checksLine } from '../animation-plan.ts';
import { CostumePreview } from '../components/CostumePreview.tsx';
import { ThumbnailPreview } from '../components/ThumbnailPreview.tsx';
import { SoundPreview } from '../components/SoundPreview.tsx';
import { TitlePreview } from '../components/TitlePreview.tsx';
import { SampleWhy } from '../components/WhyRow.tsx';
import { VideoPlayer } from '../components/player.tsx';
import { primary, secondary, summary } from '../components/ui.ts';
import { aboutLocal, setDisplayCurrency, withLocal } from '../format.ts';

/**
 * Make a 30-second sample (/channels/:ref/sample): about 30 seconds of the channel made by the same engine as its
 * videos (its narrator's voice, the AI-directed cartoon, the narrator in his corner, subtitles, music where the
 * channel has a track), so the owner can see whether it is up to scratch. The page shows what it may spend before
 * the tap, takes one confirm, shows the progress line while it is made, then the video with a download link and what
 * it found, in plain words. GET and POST /api/channels/:ref/sample (apps/api/src/routes/sample.ts). Below it, the
 * the sound preview (components/SoundPreview.tsx: the newest sample mixed again with real sound effects, with its cue list)
 * the title intro preview (components/TitlePreview.tsx): an episode's 3 to 5 second title flash for a typed title; and the
 * thumbnail preview (components/ThumbnailPreview.tsx, SW-035): the two thumbnail styles for the sample's story or a topic.
 * The costume preview (components/CostumePreview.tsx, COSTUME-2): an episode's costume designed for a topic, judged.
 */

type Status = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED';
type Refusal = 'BLOCKED' | 'SAMPLE_RUNNING' | 'RENDER_RUNNING' | 'OVER_CAP';
interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
interface SampleResult {
  assetId: string;
  videoUrl: string;
  durationSec: number;
  width: number;
  height: number;
  look: { ran: boolean; ok: boolean; threshold: number; scenes: { id: string; score: number; ok: boolean; issues: string[] }[]; notes: string[] };
  narrator: { coverage: number; target: number; min: number; ok: boolean } | null;
  music: { played: boolean; cues: number; coverage: number; note: string };
  captions: { style: string; words: number } | null;
  checks: Check[];
  checksPassed: boolean;
  costs: { spentUsd: number; ceilingUsd: number; voiceUsd: number; aiUsd: number; imagesUsd: number };
}
interface SampleRun {
  id: string;
  jobId?: string;
  status: Status;
  story: string | null;
  requestedBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  maxCostUsd: number;
  estimateUsd: number | null;
  progress: { message: string; at: string } | null;
  spentUsd: number;
  error: string | null;
  errorDetail: string | null;
  retrying: boolean;
  result: SampleResult | null;
}
interface SampleView {
  channel: { id: string; slug: string; name: string };
  cap: { defaultUsd: number; maxUsd: number };
  estimate: {
    story: string;
    shots: number;
    narrator: boolean;
    voice: string | null;
    usd: { voice: number | null; ai: number | null; images: number | null; total: number | null };
    eligibleTracks: number;
    notes: string[];
  } | null;
  refused: string | null;
  refusedCode: Refusal | null;
  mock: { ai: boolean; image: boolean; voice: boolean; storage: boolean };
  sample: SampleRun | null;
}

/** The page's own calls (the shared client has no sample calls): the owner's currency read first, as every page's is. */
let displayRead: Promise<void> | null = null;
async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  displayRead ??= fetch('/api/display')
    .then(async (r) => setDisplayCurrency(r.ok ? await r.json() : null))
    .catch(() => {
      setDisplayCurrency(null);
      displayRead = null;
    });
  const [res] = await Promise.all([fetch(path, { method, headers: { 'x-studio-action': '1', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) }), displayRead]);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message ?? `The server answered ${res.status}`);
  return data as T;
}

const dollars = (usd: number) => `$${usd < 0.1 && usd > 0 ? usd.toFixed(3) : usd.toFixed(2)}`;
const capText = (usd: number) => `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`;
const percent = (x: number) => `${Math.round(x * 100)}%`;
const mins = (fromIso: string | null, toIso?: string | null) => {
  if (!fromIso) return null;
  const s = Math.max(0, Math.round(((toIso ? Date.parse(toIso) : Date.now()) - Date.parse(fromIso)) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

export function SamplePage() {
  const { ref = '' } = useParams();
  const qc = useQueryClient();
  const key = ['channel-sample', ref];
  const view = useQuery({
    queryKey: key,
    queryFn: () => call<SampleView>('GET', `/api/channels/${encodeURIComponent(ref)}/sample`),
    refetchInterval: (q) => (q.state.data?.sample && (q.state.data.sample.status === 'QUEUED' || q.state.data.sample.status === 'RUNNING') ? 3_000 : false),
  });
  const [confirming, setConfirming] = useState(false);
  const [again, setAgain] = useState(false);
  const [cap, setCap] = useState<number | null>(null);
  const start = useMutation({
    mutationFn: (maxCostUsd: number) => call<SampleView>('POST', `/api/channels/${encodeURIComponent(ref)}/sample`, { maxCostUsd }),
    onSuccess: (v) => {
      qc.setQueryData(key, v);
      setConfirming(false);
      setAgain(false);
    },
    onError: () => setConfirming(false),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  if (view.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  if (view.isError) return <p className="text-sm text-red-700">Could not load the sample: {view.error.message}</p>;
  const v = view.data;
  const run = v.sample;
  const busy = run && (run.status === 'QUEUED' || run.status === 'RUNNING');
  const showStart = !busy && (!run || run.status === 'FAILED' || again);
  const capUsd = cap ?? v.cap.defaultUsd;
  const total = v.estimate?.usd.total ?? null;
  // A higher cap lifts a refusal for the cost alone (the server checks it again on the tap).
  const refused = v.refusedCode === 'OVER_CAP' && total !== null && total <= capUsd ? null : v.refused;
  const stand = [v.mock.voice && 'the voice (placeholder beeps, not the narrator)', v.mock.image && 'the pictures (placeholder shapes)', v.mock.ai && 'the AI'].filter(Boolean) as string[];

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div>
        <Link to={`/channels/${encodeURIComponent(ref)}`} className="inline-flex min-h-11 items-center text-sm text-stone-500 hover:underline">
          ← {v.channel.name}
        </Link>
        <h1 className="mt-1 text-2xl font-semibold break-words">Make a 30-second sample</h1>
        <p className="mt-2 text-sm text-stone-600">
          About 30 seconds of {v.channel.name}{v.estimate ? <>: “{v.estimate.story}”</> : null}, made by the same engine as its videos: the narrator&apos;s voice, the AI-directed cartoon drawn in the channel&apos;s look
          {v.estimate?.narrator ? ', the narrator in his corner with his mouth following the voice' : ''}, subtitles, and music where the channel has a track. It is never published and needs nothing from you.
        </p>
      </div>

      {stand.length > 0 && (
        <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900 ring-1 ring-amber-200" data-sample-mock>
          This server uses stand-ins for {stand.join(', ')}: a sample here shows the machinery, not the real look or voice.
        </p>
      )}

      {run && <RunSection run={run} />}
      {run?.status === 'DONE' && !again && run.jobId && <SampleWhy key={run.jobId} channelRef={ref} sampleId={run.jobId} />}

      {run?.status === 'DONE' && !again && (
        <button type="button" className={`${secondary} min-h-11 w-full sm:w-auto`} onClick={() => setAgain(true)}>
          Make another sample
        </button>
      )}

      {showStart && (
        <section className="space-y-3 rounded-lg bg-white p-4 ring-1 ring-stone-200" data-sample-start>
          <p className="text-lg font-semibold" data-sample-cap>
            May spend up to {capText(capUsd)}
            {aboutLocal(capUsd) ? <span className="font-normal text-stone-600">, {aboutLocal(capUsd)}</span> : null}
          </p>
          {v.estimate && (
            <div className="space-y-1 text-sm text-stone-700">
              <p>
                Expected:{' '}
                {total === null ? (
                  'it cannot be priced'
                ) : (
                  <>
                    about {withLocal(dollars(total), total)}: voice {v.estimate.usd.voice === null ? 'unpriced' : dollars(v.estimate.usd.voice)}, AI direction and review {v.estimate.usd.ai === null ? 'unpriced' : dollars(v.estimate.usd.ai)}, pictures{' '}
                    {v.estimate.usd.images === null ? 'unpriced' : dollars(v.estimate.usd.images)}
                  </>
                )}
                . It stops before it would pass the limit.
              </p>
              <p>
                {v.estimate.shots} scenes, read by {v.estimate.voice ?? 'no voice yet'}; {v.estimate.narrator ? 'the narrator on screen' : 'no narrator on screen (the channel has none)'};{' '}
                {v.estimate.eligibleTracks > 0 ? `music from ${v.estimate.eligibleTracks} of the channel's tracks` : 'no music (the channel has no track for it yet)'}; sound effects where the channel has them, quietly under the talking. It takes about 5 to 15 minutes.
              </p>
            </div>
          )}
          {/* Open when the estimate is above the default limit: raising it is how such a sample starts. */}
          <details open={v.refusedCode === 'OVER_CAP'}>
            <summary className={summary}>Change the limit</summary>
            <label className="mt-2 block text-sm text-stone-700">
              Spend at most (US dollars, up to {capText(v.cap.maxUsd)})
              <input
                type="number"
                inputMode="decimal"
                min={0.5}
                max={v.cap.maxUsd}
                step={0.5}
                value={capUsd}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setCap(Number.isFinite(n) && n > 0 ? Math.min(n, v.cap.maxUsd) : null);
                }}
                className="mt-1 block w-32 rounded-md border border-stone-300 px-2 py-2 text-base"
              />
            </label>
          </details>
          {refused && (
            <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-800" data-sample-refused>
              {refused}
            </p>
          )}
          {start.isError && (
            <p className="rounded-md bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200" role="alert">
              {start.error.message}
            </p>
          )}
          {!confirming ? (
            <button type="button" className={`${primary} min-h-11 w-full sm:w-auto`} disabled={!!refused || start.isPending} onClick={() => setConfirming(true)} data-sample-make>
              Make the sample
            </button>
          ) : (
            <div className="space-y-2 rounded-md bg-stone-50 p-3 ring-1 ring-stone-200" data-sample-confirm>
              <p className="text-sm font-medium">
                Make a sample of {v.channel.name} that may spend up to {withLocal(capText(capUsd), capUsd)}?
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={`${primary} min-h-11 flex-1 sm:flex-none`} disabled={start.isPending} onClick={() => start.mutate(capUsd)}>
                  {start.isPending ? 'Starting…' : 'Yes, make it'}
                </button>
                <button type="button" className={`${secondary} min-h-11 flex-1 sm:flex-none`} disabled={start.isPending} onClick={() => setConfirming(false)}>
                  Not now
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      <SoundPreview channelRef={ref} />

      <TitlePreview channelRef={ref} />
      <ThumbnailPreview channelRef={ref} />
      <CostumePreview channelRef={ref} />
    </div>
  );
}

function RunSection({ run }: { run: SampleRun }) {
  if (run.status === 'QUEUED' || run.status === 'RUNNING') {
    return (
      <section className="space-y-2 rounded-lg bg-white p-4 ring-1 ring-stone-200" data-sample-running aria-live="polite">
        <div className="flex items-center gap-2">
          <span className="inline-block h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-amber-500" />
          <h2 className="font-semibold">{run.status === 'QUEUED' ? (run.retrying ? 'It hit a problem and will try again' : 'Waiting for the worker to start it') : `Making the sample${run.story ? ` of “${run.story}”` : ''}`}</h2>
        </div>
        {run.progress && <p className="text-sm break-words text-stone-700">{run.progress.message}</p>}
        <p className="text-sm text-stone-600">
          Spent so far {withLocal(dollars(run.spentUsd), run.spentUsd)} of the {capText(run.maxCostUsd)} limit{run.startedAt ? `; running for ${mins(run.startedAt)}` : ''}. This page updates by itself.
        </p>
      </section>
    );
  }
  if (run.status === 'FAILED') {
    return (
      <section className="space-y-2 rounded-lg bg-red-50 p-4 ring-1 ring-red-200" data-sample-failed>
        <h2 className="font-semibold text-red-900">The last sample did not finish</h2>
        <p className="text-sm break-words text-red-900">{run.error}</p>
        <p className="text-sm text-red-900">It spent {withLocal(dollars(run.spentUsd), run.spentUsd)} of its {capText(run.maxCostUsd)} limit.</p>
        {run.errorDetail && (
          <details>
            <summary className={summary}>What the system recorded</summary>
            <p className="mt-1 text-xs break-words text-stone-700">{run.errorDetail}</p>
          </details>
        )}
      </section>
    );
  }
  const r = run.result;
  if (!r) return <p className="text-sm text-stone-600">The sample finished, but its result cannot be read.</p>;
  const low = r.look.scenes.filter((s) => !s.ok);
  // KI-900: of the scenes under the bar, how many the look judge calls broken (the rest are only short of the bar).
  const brokenSaid = (list: typeof low) => {
    const n = lookTiers(list).broken.length;
    return n ? `${n} of them broken: ${LOOK_BROKEN_MAX} or lower` : `none of them broken: all over ${LOOK_BROKEN_MAX}`;
  };
  return (
    <section className="space-y-3" data-sample-done>
      <VideoPlayer src={r.videoUrl} className="aspect-video w-full rounded-lg bg-black" />
      <a href={r.videoUrl} download={`sample-${run.id.slice(0, 8)}.mp4`} className={`${secondary} inline-flex min-h-11 w-full items-center justify-center sm:w-auto`} data-sample-download>
        Download the video (MP4)
      </a>
      <dl className="space-y-2 rounded-lg bg-white p-4 text-sm ring-1 ring-stone-200">
        <Fact term="The video">
          {r.durationSec.toFixed(1)} seconds, {r.width}×{r.height}{run.story ? `, “${run.story}”` : ''}; made {mins(run.startedAt, run.finishedAt) ? `in ${mins(run.startedAt, run.finishedAt)}` : ''}.
        </Fact>
        <Fact term="Spent">
          {withLocal(dollars(r.costs.spentUsd), r.costs.spentUsd)} of the {capText(r.costs.ceilingUsd)} limit: voice {dollars(r.costs.voiceUsd)}, AI {dollars(r.costs.aiUsd)}, pictures {dollars(r.costs.imagesUsd)}.
        </Fact>
        <Fact term="The look">
          {!r.look.ran
            ? 'The look review did not run for this sample.'
            : low.length === 0
              ? `Every scene passed the look review (each scored at least ${r.look.threshold} of 10; lowest ${Math.min(...r.look.scenes.map((s) => s.score))}).`
              : `${low.length} of ${r.look.scenes.length} scenes scored under the bar of ${r.look.threshold} (${brokenSaid(low)}): ${low.map((s) => `${s.id} (${s.score}${s.issues.length ? `: ${s.issues.join('; ')}` : ''})`).join(', ')}.`}
        </Fact>
        <Fact term="The narrator">
          {r.narrator
            ? `On screen ${percent(r.narrator.coverage)} of the time (the aim is ${percent(r.narrator.target)}, at least ${percent(r.narrator.min)})${r.narrator.ok ? '.' : ': under what the channel asks.'}`
            : 'Not on screen: the channel’s guide has no narrator.'}
        </Fact>
        <Fact term="Subtitles">{r.captions ? `Burned in, ${r.captions.words} words.` : 'None: the channel’s guide has no subtitles.'}</Fact>
        <Fact term="Music">{r.music.played ? r.music.note : 'None: the channel has no music track the sample could use, so it is narration only.'}</Fact>
        <Fact term="Sound effects">Where the channel has them, quietly under the talking. The sound preview below plays them for real and lists each one: its time, its words and its level.</Fact>
        {/* KI-911: the checks that only inform (the music: its line is above) are not counted or called flagged. */}
        <Fact term="Checks">{checksLine(r.checks)}</Fact>
      </dl>
      <details>
        <summary className={summary}>Every check</summary>
        <ul className="mt-2 space-y-1 text-xs text-stone-700">
          {r.checks.map((c) => (
            <li key={c.name} className="break-words">
              <span className={CHECK_TONE[checkWord(c)]}>{checkWord(c)}</span> {checkName(c)}: {c.detail}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/** KI-911: a check that only informs and did not pass is a note in amber, never the red of a flagged one. */
const CHECK_TONE = { passed: 'text-emerald-700', note: 'text-amber-800', flagged: 'text-red-700' } as const;

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="font-medium text-stone-900">{term}</dt>
      <dd className="break-words text-stone-700">{children}</dd>
    </div>
  );
}
