import type { EpisodePageView, JourneyTone } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api, episodesApi } from '../api.ts';
import { ChannelMark } from '../components/episode/ChannelMark.tsx';
import { HoldCard, HookCard, OpenHoldCard, SheetBar, bigButton } from '../components/episode/sheet.tsx';
import { JourneyLanes, JourneyRail, JourneySpend, MockLabel } from '../components/progress.tsx';
import {
  SHEET_WORDS,
  barWords,
  choicesFor,
  denialProblem,
  pickNumber,
  pinnedPicks,
  plainRefusal,
  startEnabled,
  startHint,
  togglePick,
  waitingNamed,
} from '../episode-plan.ts';

/**
 * An episode's page (/episodes/:id): step two of the New video sheet while its stories are found and picked (Gate 1),
 * then, once started, where it is: the "now" sentence, the six steps with a lane per story, its cap and its spend, and
 * any hold as one card with its choices. Read again every few seconds while the stories are being found.
 */
export function EpisodePage() {
  const { id = '' } = useParams();
  const q = useQuery({
    queryKey: ['episode', id],
    queryFn: () => episodesApi.episode(id),
    refetchInterval: (query) => (query.state.data?.status === 'PITCHING' ? 4_000 : 15_000),
  });
  const e = q.data;
  const connection = useQuery({ queryKey: ['connection', e?.channel.slug], queryFn: () => api.connection(e!.channel.slug), enabled: e !== undefined });
  if (q.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  if (q.isError) {
    const missing = q.error instanceof ApiError && q.error.status === 404;
    return (
      <div className="space-y-2">
        <Link to="/making" className="inline-flex min-h-11 items-center text-sm text-stone-500 hover:underline">
          ← Making
        </Link>
        <p className="text-sm break-words text-red-700">{missing ? 'There is no such episode.' : `Could not load the episode: ${plainRefusal(q.error.message)}`}</p>
      </div>
    );
  }
  const picking = e!.status === 'PITCHING' || e!.status === 'PITCHED';
  return (
    <div className="space-y-5" data-episode-page={e!.status}>
      <Header e={e!} picking={picking} />
      {e!.status === 'PITCHING' && <Finding e={e!} />}
      {e!.status === 'PITCHED' && <Picking key={e!.picks.map((p) => p.key).join(',')} e={e!} connection={connection.data ?? null} />}
      {!picking && <Following e={e!} />}
    </div>
  );
}

function Header({ e, picking }: { e: EpisodePageView; picking: boolean }) {
  return (
    <div>
      <Link to={picking ? '/' : '/making'} className="inline-flex min-h-11 items-center text-sm text-stone-500 hover:underline">
        {picking ? '← Home' : '← Making'}
      </Link>
      <div className="flex items-start justify-between gap-2">
        <h1 className="min-w-0 text-2xl leading-tight font-semibold break-words">{picking ? SHEET_WORDS.title : e.theme || e.topic || SHEET_WORDS.title}</h1>
        {e.mock && <MockLabel />}
      </div>
      <div className="mt-1 flex items-center gap-2 text-sm text-stone-700">
        <ChannelMark name={e.channel.name} />
        <p className="min-w-0 break-words">
          {picking ? (
            <>
              For <b className="font-semibold text-stone-900">{e.channel.name}</b> · {SHEET_WORDS.forEpisode}
            </>
          ) : (
            <>
              {e.channel.name} · {e.journey.what}
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/** What the owner asked for, under "Finding your stories…". */
function Asked({ e }: { e: EpisodePageView }) {
  if (!e.topic && e.named.length === 0 && !e.brief) return null;
  return (
    <div className="space-y-1.5 rounded-lg border border-stone-200 bg-white px-4 py-3 text-sm text-stone-700">
      <p className="font-semibold text-stone-900">You asked for</p>
      <p>
        {e.storiesTarget} stories{e.topic ? ` on "${e.topic}"` : ''}
      </p>
      {e.named.length > 0 && (
        <ol className="list-decimal space-y-0.5 pl-5">
          {e.named.map((s) => (
            <li key={s.named} className="break-words">
              {s.line}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** PITCHING: the writer is finding the stories (read again every few seconds). */
function Finding({ e }: { e: EpisodePageView }) {
  return (
    <>
      <section className="flex items-start gap-3 rounded-lg border border-stone-200 bg-white px-4 py-4" aria-live="polite" data-finding>
        <span className="mt-1 size-4 shrink-0 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <h2 className="text-base font-semibold text-stone-900">{SHEET_WORDS.finding}</h2>
          <p className="text-sm text-stone-600">{SHEET_WORDS.findingMore}</p>
        </div>
      </section>
      {e.openHold && e.openHold.choices.length > 0 && <OpenHoldCard episodeId={e.id} hold={e.openHold} />}
      <Asked e={e} />
    </>
  );
}

/**
 * PITCHED: the stories as hook cards. The owner's named ones first, in, numbered and marked; one that could not be
 * confirmed with its sentence and the hold's choices; the others tapped to pick, numbered in the order tapped. Start
 * approves Gate 1 with the picked first; "Not these, pitch again" turns them down with a reason and goes back to step
 * one, filled in.
 */
function Picking({ e, connection }: { e: EpisodePageView; connection: { configured: boolean; connected: boolean } | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string[]>([]);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const pinned = pinnedPicks(e.picks);
  const waiting = waitingNamed(e);
  const others = e.picks.filter((p) => !p.pinned && p.status === 'PITCHED');
  const room = Math.max(0, e.storiesTarget - pinned.length);
  const counts = { pinned: pinned.length, picked: picked.length, count: e.storiesTarget, waiting: waiting.length > 0 };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['episode', e.id] });
    void qc.invalidateQueries({ queryKey: ['episodes'] });
    void qc.invalidateQueries({ queryKey: ['inbox'] });
  };
  const start = useMutation({ mutationFn: () => episodesApi.decide(e.id, { decision: 'APPROVE', ...(picked.length ? { first: picked } : {}) }), onSuccess: refresh });
  const deny = useMutation({
    mutationFn: () => episodesApi.decide(e.id, { decision: 'DENY', reason: reason.trim() }),
    onSuccess: () => {
      refresh();
      void qc.invalidateQueries({ queryKey: ['readiness'] });
      void navigate(`/new?channel=${encodeURIComponent(e.channel.slug)}&from=${e.id}`);
    },
  });
  // A hold not about one of the named stories: a weak pitch's (Gate 1 decides it), or one with choices of its own.
  const otherHold = e.openHold && !e.openHold.choices.some((c) => c.named !== undefined) ? e.openHold : null;
  const bar = barWords({ stories: e.storiesTarget, window: e.runtimeMinutes, capUsd: e.episodeCapUsd });
  const denyProblem = reason.trim() ? denialProblem(reason) : null;

  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold">{SHEET_WORDS.pickTitle(e.storiesTarget)}</h2>
        <span className="shrink-0 text-xs text-stone-500">{SHEET_WORDS.pickOrder}</span>
      </div>
      {e.theme && (
        <p className="text-sm break-words text-stone-700" data-theme>
          Theme: <b className="font-semibold text-stone-900">{e.theme}</b> {e.topic ? '(your topic)' : '(from the pitch)'}
        </p>
      )}
      {otherHold && otherHold.choices.length > 0 && <OpenHoldCard episodeId={e.id} hold={otherHold} />}
      {otherHold && otherHold.choices.length === 0 && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm break-words text-amber-900">{otherHold.sentence} Picking the stories and starting answers it.</p>}

      <div className="space-y-2.5" data-picks>
        {pinned.map((p) => (
          <HookCard key={p.key} p={p} n={pickNumber(e.picks, picked, p.key)} />
        ))}
        {waiting.map((s) => (
          <HoldCard key={s.named} episodeId={e.id} title={SHEET_WORDS.youAsked} sentence={s.sentence ?? `We could not confirm "${s.line}".`} choices={choicesFor(e, s.named)} />
        ))}
        {others.map((p) => (
          <HookCard key={p.key} p={p} n={pickNumber(e.picks, picked, p.key)} onToggle={() => setPicked(togglePick(picked, p.key, room))} disabled={picked.length >= room} />
        ))}
      </div>
      <p className="text-sm text-stone-600">{SHEET_WORDS.spares}</p>

      <div className="space-y-2">
        {!denying ? (
          <button type="button" className="inline-flex min-h-11 items-center text-sm text-stone-700 underline" onClick={() => setDenying(true)} data-not-these>
            {SHEET_WORDS.notThese}
          </button>
        ) : (
          <form
            className="space-y-2 rounded-lg border border-stone-200 bg-white p-3"
            onSubmit={(ev) => {
              ev.preventDefault();
              if (!denialProblem(reason)) deny.mutate();
            }}
          >
            <label htmlFor="deny-reason" className="block text-sm font-semibold text-stone-900">
              {SHEET_WORDS.notTheseReason}
            </label>
            <input id="deny-reason" className="w-full min-w-0 rounded-lg border border-stone-300 px-3 py-2.5 text-base" value={reason} maxLength={1000} onChange={(ev) => setReason(ev.target.value)} placeholder="e.g. Too much about money this time" />
            {(denyProblem || deny.isError) && (
              <p role="alert" className="text-sm break-words text-red-700">
                {denyProblem ?? plainRefusal(deny.error!.message)}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="min-h-11 rounded-lg bg-stone-900 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={deny.isPending || denialProblem(reason) !== null}>
                {SHEET_WORDS.notTheseGo}
              </button>
              <button type="button" className="min-h-11 px-3 text-sm text-stone-700 underline" onClick={() => setDenying(false)}>
                Keep these
              </button>
            </div>
          </form>
        )}
      </div>

      <SheetBar what={bar.what} cost={bar.cost} connection={connection} connectHref={`/api/channels/${encodeURIComponent(e.channel.slug)}/youtube/connect`} note={startHint(counts)} error={start.isError ? plainRefusal(start.error.message) : null}>
        <button type="button" className={bigButton} disabled={!startEnabled(counts) || start.isPending} onClick={() => start.mutate()} data-start>
          {start.isPending ? 'Starting…' : SHEET_WORDS.start}
        </button>
      </SheetBar>
    </>
  );
}

const DOT: Record<JourneyTone, string> = {
  NOW: 'bg-sky-500 ring-sky-200',
  YOU: 'bg-amber-400 ring-amber-200',
  FAILED: 'bg-red-600 ring-red-200',
  DONE: 'bg-emerald-600 ring-emerald-100',
  WAITING: 'bg-stone-400 ring-stone-200',
  ENDED: 'bg-stone-400 ring-stone-200',
};

/** Once started: the now sentence, the six steps with a lane per story, any hold as one card, and the spend against the cap. */
function Following({ e }: { e: EpisodePageView }) {
  const { now } = e.journey;
  const second = now.more ?? (now.left ? `${now.left[0]!.toUpperCase()}${now.left.slice(1)}.` : null);
  return (
    <>
      <section className="rounded-lg border border-stone-200 bg-white px-4 py-3" aria-label="Now" data-now-card data-tone={now.tone}>
        <div className="flex items-start gap-2.5">
          <span className={`mt-[7px] size-2.5 shrink-0 rounded-full ring-4 ${DOT[now.tone]}`} aria-hidden="true" />
          <div className="min-w-0 space-y-0.5">
            <h2 className="text-base leading-snug font-semibold break-words text-stone-900">{now.text}</h2>
            {second && <p className="text-sm break-words text-stone-600">{second}</p>}
          </div>
        </div>
      </section>
      {e.openHold && e.openHold.choices.length > 0 && <OpenHoldCard episodeId={e.id} hold={e.openHold} />}
      {e.openHold && e.openHold.choices.length === 0 && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm break-words text-amber-900">{e.openHold.sentence}</p>}
      <section className="space-y-3 rounded-lg border border-stone-200 bg-white px-3 py-4" aria-label="Where it is" data-journey>
        <JourneyRail j={e.journey} />
        {e.journey.lanes.length > 0 && <JourneyLanes lanes={e.journey.lanes} />}
      </section>
      <JourneySpend cost={e.cost} />
      {e.journey.now.tone === 'ENDED' && (
        <Link to={`/new?channel=${encodeURIComponent(e.channel.slug)}&from=${e.id}`} className={bigButton}>
          Start a new video
        </Link>
      )}
    </>
  );
}
