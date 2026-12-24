import { EPISODE_NOT_STOPPABLE, topUpEstimateUsd, whyChipsFor, type EpisodePageView, type JourneyTone, type WhyChipKey } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, episodesApi } from '../api.ts';
import { ChannelMark } from '../components/episode/ChannelMark.tsx';
import { Uploading, WatchApprove, WentOut } from '../components/episode/WatchApprove.tsx';
import { WATCH_WORDS, finalMode } from '../episode-final-plan.ts';
import { Details, HoldCard, HookCard, OpenHoldCard, SheetBar, Spinner, Stepper, WorkingCard, bigButton } from '../components/episode/sheet.tsx';
import { ChannelNote, CostAgainstCap, Cuts, FrameLane, NeedsYouStack, ProgressNow, RunningOrder, RuntimeWindow, StoryLanes } from '../components/episode/EpisodeProgress.tsx';
import { FirstStoryPanel, OneStoryFirstOption, answeredHere } from '../components/episode/FirstStory.tsx';
import { JourneyRail, MockLabel } from '../components/progress.tsx';
import { ConfirmSheet } from '../components/lifecycle.tsx';
import { RefreshNote, whyOf } from '../components/refresh-note.tsx';
import { PendingWhy, WhyChips, rememberWhy, sendWhyTags } from '../components/WhyRow.tsx';
import {
  BUDGET_WORDS,
  JUST_ASKED_MS,
  MORE_DEFAULT,
  MORE_MAX,
  MORE_MIN,
  SHEET_WORDS,
  barWords,
  budgetChangedWords,
  budgetHoldHint,
  budgetInput,
  budgetLowestWords,
  budgetRefusal,
  canChangeBudget,
  canSuggestMore,
  choiceCost,
  choicesFor,
  denialProblem,
  episodeRefetchMs,
  findingMoreCount,
  lookingNamed,
  pickNumber,
  pinnedPicks,
  plainRefusal,
  startEnabled,
  startHint,
  stopWords,
  suggestMoreRequest,
  togglePick,
  topUpEnded,
  waitingNamed,
} from '../episode-plan.ts';
import { refreshState, retryingMs } from '../refresh-plan.ts';

/**
 * An episode's page (/episodes/:id): step two of the New video sheet while its stories are found and picked (Gate 1),
 * then, once started, where it is: the "now" sentence, the six steps with a lane per story, its cap and its spend, and
 * any hold as one card with its choices. Read again every few seconds while the stories are being found (at first, or
 * more of them at the owner's "Suggest more").
 */
export function EpisodePage() {
  const { id = '' } = useParams();
  const q = useQuery({
    queryKey: ['episode', id],
    queryFn: () => episodesApi.episode(id),
    // Every 4 s while stories are being found, 5 s while a job runs or something waits for the owner, 30 s otherwise;
    // never once it has ended (design §4.3).
    // KI-912: and again after a read that failed, on an ended episode too, until one goes through.
    refetchInterval: (query) => (query.state.data ? retryingMs(episodeRefetchMs(query.state.data), query.state.status === 'error') : 5_000),
  });
  // Said once the page has moved on: a Start this tab sent after the episode had started elsewhere.
  const [notice, setNotice] = useState<string | null>(null);
  const e = q.data;
  if (q.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  // KI-912: a refresh that fails (the signal dropped for a moment) keeps the page as it was last read, with one line
  // saying so. Only an episode that was never read has nothing to show but the error.
  // KI-911: a read put on hold while the phone is offline says so too, and what the server answered (an error that may
  // last) is folded under the line.
  const read = refreshState(q);
  const why = whyOf(q.error);
  if (q.isError && read === 'NOTHING') {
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
  if (FINAL_STATUSES.has(e!.status))
    return (
      <>
        {read === 'STALE' && <RefreshNote className="mb-3" why={why} />}
        <Final e={e!} />
      </>
    );
  return (
    <div className="space-y-5" data-episode-page={e!.status}>
      {read === 'STALE' && <RefreshNote why={why} />}
      <Header e={e!} picking={picking} />
      <PendingWhy scope={e!.id} />
      {e!.status === 'PITCHING' && <Finding e={e!} />}
      {e!.status === 'PITCHED' && <Picking key={e!.id} e={e!} onStartedElsewhere={() => setNotice(SHEET_WORDS.startedAlready)} />}
      {!picking && <Following e={e!} notice={notice} />}
    </div>
  );
}

/** Gate 2 and after (V5): Watch and approve, the upload going on, and what went out. */
const FINAL_STATUSES = new Set(['AWAITING_APPROVAL', 'APPROVED', 'PUBLISHED']);

function Final({ e }: { e: EpisodePageView }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['episode-final', e.id],
    queryFn: () => episodesApi.final(e.id),
    refetchInterval: (query) => {
      const mode = query.state.data ? finalMode(query.state.data) : null;
      // Uploading, or just sent back (the Director moves it on within seconds): read often.
      const moving = mode === 'UPLOADING' || (mode === 'WATCH' && query.state.data?.cut?.stale === true);
      return moving ? 4_000 : mode === 'OUT' ? 60_000 : 15_000;
    },
  });
  const status = q.data?.status;
  // The episode moved on (approved, out, or sent back): its page is read again.
  useEffect(() => {
    if (status && status !== e.status) void qc.invalidateQueries({ queryKey: ['episode', e.id] });
  }, [status, e.status, e.id, qc]);
  const v = q.data;
  const mode = v ? finalMode(v) : null;
  return (
    <div className={mode === 'WATCH' ? '-mt-2 space-y-3' : 'space-y-5'} data-episode-page={e.status} data-final={mode ?? 'none'}>
      {mode === 'WATCH' ? <WatchHeader e={e} ready={v?.cut?.stale !== true} /> : <Header e={e} picking={false} />}
      <PendingWhy scope={e.id} />
      {q.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {q.isError && <p className="text-sm break-words text-red-700">Could not load the finished episode: {plainRefusal(q.error.message)}</p>}
      {v && mode === 'WATCH' && <WatchApprove v={v} />}
      {v && mode === 'UPLOADING' && <Uploading v={v} />}
      {v && mode === 'OUT' && <WentOut v={v} />}
      {v && mode === null && <Following e={e} notice={null} />}
    </div>
  );
}

/** Watch and approve's header (05): back, the episode's title, "Ready to watch". */
function WatchHeader({ e, ready }: { e: EpisodePageView; ready: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Link to="/making" className="flex min-h-11 min-w-0 items-center gap-2 text-stone-900" aria-label={`Back to Making: ${e.theme || e.topic || SHEET_WORDS.title}`}>
        <svg viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M19 12H5M11 6l-6 6 6 6" />
        </svg>
        <h1 className="line-clamp-2 min-w-0 text-lg leading-snug font-semibold break-words">{e.theme || e.topic || SHEET_WORDS.title}</h1>
      </Link>
      <div className="flex shrink-0 items-center gap-1.5">
        {e.mock && <MockLabel />}
        {ready && (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-sm font-medium text-amber-900" data-chip>
            {WATCH_WORDS.chip}
          </span>
        )}
      </div>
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
  if (!e.topic && e.asked.length === 0 && !e.brief) return null;
  return (
    <div className="space-y-1.5 rounded-lg border border-stone-200 bg-white px-4 py-3 text-sm text-stone-700">
      <p className="font-semibold text-stone-900">You asked for</p>
      <p>
        {e.storiesTarget} stories{e.topic ? ` on "${e.topic}"` : ''}
        {e.suggest ? `, picked from ${e.suggest} suggestions` : ''}
      </p>
      {e.asked.length > 0 && (
        <ol className="list-decimal space-y-0.5 pl-5">
          {e.asked.map((line, i) => (
            <li key={`${i}-${line}`} className="break-words">
              {line}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * PITCHING: the writer is finding the stories (read again every few seconds), said as it is: being found (a spinner),
 * waiting to start (its job not taken yet), or held (the hold alone, in the owner's words, never under a spinner).
 */
function Finding({ e }: { e: EpisodePageView }) {
  const { now } = e.journey;
  if (e.openHold) {
    return (
      <>
        {e.openHold.choices.length > 0 ? (
          <OpenHoldCard episodeId={e.id} hold={e.openHold} />
        ) : (
          <section className="space-y-1 rounded-xl border-2 border-amber-400 bg-amber-50 px-3.5 py-3" data-hold>
            <p className="text-sm leading-snug break-words text-stone-900">{e.openHold.sentence}</p>
            <Details text={e.openHold.details} />
          </section>
        )}
        <Asked e={e} />
      </>
    );
  }
  const moving = now.tone === 'NOW';
  return (
    <>
      <section className="flex items-start gap-3 rounded-lg border border-stone-200 bg-white px-4 py-4" aria-live="polite" data-finding={moving ? 'working' : 'waiting'}>
        {moving ? <Spinner /> : <span className={`mt-[7px] size-2.5 shrink-0 rounded-full ring-4 ${DOT[now.tone]}`} aria-hidden="true" />}
        <div className="min-w-0 space-y-1">
          <h2 className="text-base font-semibold text-stone-900">{moving ? SHEET_WORDS.finding : now.text}</h2>
          {!moving && now.more && <p className="text-sm text-stone-600">{now.more}</p>}
          <p className="text-sm text-stone-600">{SHEET_WORDS.findingNote}</p>
        </div>
      </section>
      <Asked e={e} />
    </>
  );
}

/** While the episode's journey waits (a queued job no worker has taken, or nothing running): what it says, as one line. */
function queuedLine(e: EpisodePageView): string | null {
  const now = e.journey.now;
  return now.tone === 'WAITING' ? (now.more ? `${now.text}. ${now.more}` : `${now.text}.`) : null;
}

/** Calls the function at most once until `release` (a second tap while the first is sent sends nothing). */
function useOnce() {
  const busy = useRef(false);
  return {
    run: (f: () => void) => {
      if (busy.current) return;
      busy.current = true;
      f();
    },
    release: () => {
      busy.current = false;
    },
  };
}

/**
 * PITCHED: the stories as hook cards. The owner's named ones first, in, numbered and marked; one that could not be
 * confirmed with its sentence and the hold's choices; the others tapped to pick, numbered in the order tapped. Start
 * approves Gate 1 with the picked first; "Suggest more" asks for more stories to pick from (they join the list, and
 * the owner's picks stay); "Not these, pitch again" turns them down with a reason and goes back to step one, filled in.
 */
function Picking({ e, onStartedElsewhere }: { e: EpisodePageView; onStartedElsewhere: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tapped, setPicked] = useState<string[]>([]);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const [denyTags, setDenyTags] = useState<WhyChipKey[]>([]);
  // Start stays pressed once it is accepted, until the page has read the episode again (and moves on).
  const [started, setStarted] = useState(false);
  // "Make one story first" (PILOT-SAFE-1): on by default before the channel's first finished episode.
  const [oneFirst, setOneFirst] = useState(e.oneStoryFirstDefault);
  const once = useOnce();
  const pinned = pinnedPicks(e.picks);
  const waiting = waitingNamed(e);
  const looking = lookingNamed(e);
  const others = e.picks.filter((p) => !p.pinned && p.status === 'PITCHED');
  const room = Math.max(0, e.storiesTarget - pinned.length);
  // The owner's taps, kept while stories join or a hold's answer pins one: only those still to pick, within the room.
  const picked = tapped.filter((k) => others.some((p) => p.key === k)).slice(0, room);
  const counts = {
    pinned: pinned.length,
    picked: picked.length,
    count: e.storiesTarget,
    waiting: waiting.length > 0,
    looking: looking[0]?.line ?? null,
    findingMore: !!e.topUps?.pending,
    channelOff: e.channelStatus === 'ACTIVE' ? null : { name: e.channel.name, status: e.channelStatus },
  };
  const refresh = () =>
    Promise.all([qc.invalidateQueries({ queryKey: ['episode', e.id] }), qc.invalidateQueries({ queryKey: ['episodes'] }), qc.invalidateQueries({ queryKey: ['inbox'] })]);
  const start = useMutation({
    mutationFn: () => episodesApi.decide(e.id, { decision: 'APPROVE', ...(picked.length ? { first: picked } : {}), oneStoryFirst: oneFirst }),
    onSuccess: async (r) => {
      rememberWhy(e.id, r.ownerDecision, whyChipsFor({ kind: 'GATE1_PICK' }));
      setStarted(true);
      await refresh();
    },
    onError: (err) => {
      // Refused (409): the page reads the episode again. One already decided in another tab has started: say so.
      if (err instanceof ApiError && err.status === 409) {
        if (/already decided|is not pitched|not at Gate 1/i.test(err.message)) onStartedElsewhere();
        void refresh();
      }
    },
    onSettled: once.release,
  });
  const deny = useMutation({
    mutationFn: () => episodesApi.decide(e.id, { decision: 'DENY', reason: reason.trim() }),
    onSuccess: (r) => {
      sendWhyTags(r.ownerDecision, denyTags);
      void refresh();
      void qc.invalidateQueries({ queryKey: ['readiness'] });
      void navigate(`/new?channel=${encodeURIComponent(e.channel.slug)}&from=${e.id}`);
    },
    onSettled: once.release,
  });
  // A hold not about one of the named stories: a weak pitch's (Gate 1 decides it), or one with choices of its own.
  const otherHold = e.openHold && !e.openHold.choices.some((c) => c.named !== undefined) ? e.openHold : null;
  const bar = barWords({ stories: e.storiesTarget, window: e.runtimeMinutes, capUsd: e.episodeCapUsd, expectedUsd: e.cost.expectedTotalUsd });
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
      {otherHold && otherHold.choices.length === 0 && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-sm break-words text-amber-900" data-pitch-note>
          <p>{otherHold.sentence}</p>
          <Details text={otherHold.details} />
        </div>
      )}

      <div className="space-y-2.5" data-picks>
        {pinned.map((p) => (
          <HookCard key={p.key} p={p} n={pickNumber(e.picks, picked, p.key)} />
        ))}
        {looking.map((s) => (
          <WorkingCard key={s.named} sentence={s.sentence ?? SHEET_WORDS.lookingStart(s.line)} note={SHEET_WORDS.youAsked} waiting={queuedLine(e)} />
        ))}
        {waiting.map((s) => (
          <HoldCard key={s.named} episodeId={e.id} title={SHEET_WORDS.youAsked} sentence={s.sentence ?? e.openHold?.sentence ?? ''} details={e.openHold?.details ?? null} choices={choicesFor(e, s.named)} />
        ))}
        {others.map((p) => (
          <HookCard key={p.key} p={p} n={pickNumber(e.picks, picked, p.key)} onToggle={() => setPicked(togglePick(picked, p.key, room))} full={picked.length >= room ? SHEET_WORDS.pickFull(room) : null} />
        ))}
      </div>
      <SuggestMore e={e} stories={others.length} />
      <p className="text-sm text-stone-600">{SHEET_WORDS.spares}</p>
      <OneStoryFirstOption on={oneFirst} onChange={setOneFirst} firstTime={e.oneStoryFirstDefault} />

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
              if (!denialProblem(reason)) once.run(() => deny.mutate());
            }}
          >
            <WhyChips chips={whyChipsFor({ kind: 'GATE1_DENY' })} selected={denyTags} onChange={setDenyTags} />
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

      <SheetBar what={bar.what} cost={bar.cost} note={startHint(counts)} error={start.isError ? plainRefusal(start.error.message) : null}>
        <button type="button" className={bigButton} disabled={!startEnabled(counts) || start.isPending || started} onClick={() => once.run(() => start.mutate())} data-start>
          {start.isPending || started ? 'Starting…' : SHEET_WORDS.start}
        </button>
      </SheetBar>
    </>
  );
}

/**
 * "Suggest more" while the stories wait for the owner: how many more (1 to 8, 4 first) and a one-line note for the
 * writer; the studio researches that many more under the same theme, and they join the list. While they are found:
 * "Finding 4 more stories…" (the page is read again every few seconds). A refusal is said under it in plain words.
 */
function SuggestMore({ e, stories }: { e: EpisodePageView; stories: number }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(MORE_DEFAULT);
  const [note, setNote] = useState('');
  const [asked, setAsked] = useState<{ n: number; at: number; stories: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const once = useOnce();
  const ask = useMutation({
    mutationFn: () => episodesApi.suggest(e.id, suggestMoreRequest(count, note)),
    onSuccess: (r) => {
      setAsked({ n: r.asked, at: Date.now(), stories });
      setOpen(false);
      setNote('');
      void qc.invalidateQueries({ queryKey: ['episode', e.id] });
      void qc.invalidateQueries({ queryKey: ['inbox'] });
    },
    onSettled: once.release,
  });
  // Until the read model shows the top-up, the page goes by what was just asked: look again once that while is over.
  useEffect(() => {
    if (!asked) return;
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, asked.at + JUST_ASKED_MS - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [asked]);
  const finding = findingMoreCount(e, asked, Math.max(now, asked?.at ?? 0), stories);

  if (finding !== null) {
    // Said as being found only while its job runs; a queued one waits to start.
    const waiting = queuedLine(e);
    return (
      <section className="flex items-start gap-3 rounded-lg border border-stone-200 bg-white px-3.5 py-3" aria-live="polite" data-finding-more={waiting ? 'waiting' : 'working'}>
        {waiting ? <span className="mt-[5px] size-2.5 shrink-0 rounded-full bg-stone-400 ring-4 ring-stone-200" aria-hidden="true" /> : <Spinner />}
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-semibold text-stone-900">{waiting ? SHEET_WORDS.askedMore(finding) : SHEET_WORDS.findingMore(finding)}</p>
          {waiting && <p className="text-xs text-stone-600">{waiting}</p>}
          <p className="text-xs text-stone-600">{SHEET_WORDS.findingMoreNote}</p>
        </div>
      </section>
    );
  }
  const ended = topUpEnded(e);
  const endedLine = ended && (
    <p className="text-sm break-words text-stone-700" role="status" data-top-up-ended>
      {ended}
    </p>
  );
  if (!canSuggestMore(e)) {
    // The asks are used (or none can be made here): Suggest more is gone, and the page says why.
    return (
      <div className="space-y-1">
        {endedLine}
        {e.topUps && e.topUps.left === 0 && <p className="text-sm text-stone-600" data-no-asks-left>{SHEET_WORDS.noAsksLeft}</p>}
      </div>
    );
  }
  if (!open) {
    return (
      <div className="space-y-1">
        {endedLine}
        <button type="button" className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg bg-white text-sm font-semibold text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50" onClick={() => setOpen(true)} data-suggest-more>
          <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          {SHEET_WORDS.suggestMore}
        </button>
        <p className="text-center text-xs text-stone-500" data-asks-left>
          {SHEET_WORDS.asksLeft(e.topUps!.left)}
        </p>
        {ask.isError && (
          <p role="alert" className="text-sm break-words text-red-700">
            {plainRefusal(ask.error.message)}
          </p>
        )}
      </div>
    );
  }
  return (
    <form
      className="space-y-3 rounded-lg border border-stone-200 bg-white p-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        once.run(() => ask.mutate());
      }}
      data-suggest-more-form
    >
      <p className="text-sm font-semibold text-stone-900">
        {SHEET_WORDS.suggestMore} <span className="font-normal text-stone-500">· {SHEET_WORDS.asksLeft(e.topUps!.left)}</span>
      </p>
      <div className="space-y-1">
        <p className="text-sm text-stone-700">{SHEET_WORDS.suggestMoreHow}</p>
        <Stepper value={count} min={MORE_MIN} max={MORE_MAX} label={SHEET_WORDS.suggestMoreHow} onChange={setCount} name="more" />
      </div>
      <div className="space-y-1">
        <label htmlFor="more-note" className="block text-sm text-stone-700">
          {SHEET_WORDS.suggestMoreNote}
        </label>
        <input id="more-note" className="w-full min-w-0 rounded-lg border border-stone-300 px-3 py-2.5 text-base" value={note} maxLength={500} placeholder={SHEET_WORDS.suggestMoreNotePlaceholder} onChange={(ev) => setNote(ev.target.value)} />
      </div>
      <p className="text-xs text-stone-600" data-suggest-more-cost>
        {choiceCost(topUpEstimateUsd(count))}
      </p>
      {ask.isError && (
        <p role="alert" className="text-sm break-words text-red-700">
          {plainRefusal(ask.error.message)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="min-h-11 rounded-lg bg-stone-900 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={ask.isPending}>
          {ask.isPending ? 'Asking…' : SHEET_WORDS.suggestMoreGo(count)}
        </button>
        <button type="button" className="min-h-11 px-3 text-sm text-stone-700 underline" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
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

/**
 * Once started (V4, design §4.1): the now sentence; what needs the owner (the hold's choices answer it here); the
 * steps; a lane per story with its seven steps, its picture, length and spend, and its animation once it exists; the
 * presenter's parts; the running order; the running time against the window; the cost against the cap, with Change
 * budget while the budget can still be changed (BUDGET-1); the finished video. A section shows only once the Director
 * has recorded what it says (the server's `shows`).
 */
function Following({ e, notice }: { e: EpisodePageView; notice: string | null }) {
  const p = e.progress;
  // PH-5: a note that only says why the stories wait (Manual, the Autopilot off) goes under what there is to do.
  const waits = p.channelNote?.kind === 'L0' || p.channelNote?.kind === 'AUTOPILOT_OFF';
  return (
    <>
      {notice && (
        <p role="status" className="rounded-md bg-sky-50 px-3 py-2 text-sm break-words text-sky-950 ring-1 ring-sky-200" data-notice>
          {notice}
        </p>
      )}
      <ProgressNow now={p.now} />
      {/* The paused channel's sentence is the now sentence itself; the note under it is its way back. */}
      {!waits && <ChannelNote note={p.channelNote} />}
      {p.shows.needsYou && <NeedsYouStack e={e} />}
      {/* "Make one story first" (PILOT-SAFE-1): where story 1 stands, and its two stops answered here. */}
      <FirstStoryPanel e={e} stop={answeredHere(e) && !EPISODE_NOT_STOPPABLE.includes(e.status) ? <StopEpisode e={e} /> : null} />
      {waits && <ChannelNote note={p.channelNote} />}
      {p.shows.rail && (
        <section className="rounded-lg border border-stone-200 bg-white px-3 py-4" aria-label="Where it is" data-journey>
          <JourneyRail j={e.journey} />
        </section>
      )}
      {p.shows.stories && <StoryLanes stories={p.stories} />}
      {p.shows.frame && p.frame && <FrameLane frame={p.frame} />}
      {p.shows.order && p.order && <RunningOrder order={p.order} />}
      {p.shows.runtime && p.runtime && <RuntimeWindow runtime={p.runtime} />}
      {p.shows.cost && (
        <CostAgainstCap budget={p.budget} stories={p.stories}>
          {canChangeBudget(e.status) && <ChangeBudget e={e} />}
        </CostAgainstCap>
      )}
      {p.shows.cuts && <Cuts cuts={e.cuts} />}
      {p.now.tone === 'ENDED' && (
        <Link to={`/new?channel=${encodeURIComponent(e.channel.slug)}&from=${e.id}`} className={bigButton}>
          Start a new video
        </Link>
      )}
      {!EPISODE_NOT_STOPPABLE.includes(e.status) && !answeredHere(e) && <StopEpisode e={e} />}
    </>
  );
}

/**
 * "Stop this episode" (KI-367), at the foot of the page while it can still be stopped (before Gate 2): a confirm step
 * that says what stops, what it has spent and that it cannot be undone. A refusal (409) is said in its words.
 */
function StopEpisode({ e }: { e: EpisodePageView }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const words = stopWords({ storiesTarget: e.storiesTarget, spentUsd: e.cost.spentUsd });
  const stop = useMutation({
    mutationFn: (reason: string) => episodesApi.cancel(e.id, reason ? { reason } : {}),
    onSuccess: async () => {
      setOpen(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ['episode', e.id] }), qc.invalidateQueries({ queryKey: ['episodes'] }), qc.invalidateQueries({ queryKey: ['inbox'] })]);
    },
  });
  return (
    <div className="border-t border-stone-200 pt-4" data-stop-episode>
      <button type="button" className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold text-red-800 ring-1 ring-red-200 hover:bg-red-50" onClick={() => setOpen(true)} data-stop-open>
        {words.button}
      </button>
      {open && (
        <ConfirmSheet
          words={words}
          pending={stop.isPending}
          error={stop.isError ? plainRefusal(stop.error.message) : null}
          onConfirm={(why) => stop.mutate(why)}
          onClose={() => {
            setOpen(false);
            stop.reset();
          }}
        />
      )}
    </div>
  );
}

/**
 * "Change budget" (BUDGET-1), in the cost card while the episode's budget can still be changed: the new budget in US
 * dollars, and Save. A refusal is said in the server's words (below what is set aside, or once the episode is over);
 * a change says the new figures. It answers no hold: a budget hold is still answered by its own "Go on", and the line
 * says so while one is open.
 */
function ChangeBudget({ e }: { e: EpisodePageView }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [changed, setChanged] = useState<string | null>(null);
  const once = useOnce();
  const budget = e.progress.budget;
  const typed = budgetInput(text, budget.capUsd);
  const lowest = budgetLowestWords(budget.committedUsd);
  const save = useMutation({
    mutationFn: (capUsd: number) => episodesApi.setCap(e.id, { capUsd }),
    onSuccess: async (c) => {
      setChanged(budgetChangedWords(c));
      setOpen(false);
      setText('');
      await Promise.all([qc.invalidateQueries({ queryKey: ['episode', e.id] }), qc.invalidateQueries({ queryKey: ['episodes'] }), qc.invalidateQueries({ queryKey: ['inbox'] })]);
    },
    onSettled: once.release,
  });
  const close = () => {
    setOpen(false);
    setText('');
    save.reset();
  };
  if (!open) {
    const goOn = changed !== null && budgetHoldHint(e) !== null;
    return (
      <div className="mt-3 space-y-1 border-t border-stone-100 pt-2" data-change-budget>
        {changed && (
          <p role="status" className="text-sm break-words text-emerald-800 tabular-nums" data-budget-changed>
            {changed}
            {goOn && <span className="block font-semibold text-amber-950">{BUDGET_WORDS.thenGoOn}</span>}
          </p>
        )}
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50"
          onClick={() => {
            setChanged(null);
            setOpen(true);
          }}
          data-change-budget-open
        >
          {BUDGET_WORDS.open}
        </button>
      </div>
    );
  }
  const help = typed.problem ?? lowest;
  return (
    <form
      className="mt-3 space-y-2 border-t border-stone-100 pt-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        const capUsd = typed.capUsd;
        if (capUsd !== null) once.run(() => save.mutate(capUsd));
      }}
      data-change-budget-form
    >
      <label htmlFor={`budget-${e.id}`} className="block text-sm font-semibold text-stone-900">
        {BUDGET_WORDS.label}
      </label>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base text-stone-500" aria-hidden="true">
            US$
          </span>
          <input
            id={`budget-${e.id}`}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            className="w-full min-w-0 rounded-lg border border-stone-300 py-2.5 pr-3 pl-12 text-base tabular-nums"
            value={text}
            placeholder={budget.capUsd.toFixed(2)}
            aria-invalid={typed.problem !== null}
            aria-describedby={help ? `budget-help-${e.id}` : undefined}
            onChange={(ev) => {
              setText(ev.target.value);
              if (save.isError) save.reset();
            }}
            data-budget-input
          />
        </div>
        <button type="submit" className="min-h-11 shrink-0 rounded-lg bg-stone-900 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={typed.capUsd === null || save.isPending} data-budget-save>
          {save.isPending ? BUDGET_WORDS.saving : BUDGET_WORDS.save}
        </button>
      </div>
      {help && (
        <p id={`budget-help-${e.id}`} className={`text-sm break-words ${typed.problem ? 'text-red-700' : 'text-stone-600'}`} data-budget-help>
          {help}
        </p>
      )}
      {save.isError && (
        <p role="alert" className="text-sm break-words text-red-700" data-budget-refused>
          {budgetRefusal(save.error)}
        </p>
      )}
      <button type="button" className="min-h-11 px-1 text-sm text-stone-700 underline" onClick={close}>
        {BUDGET_WORDS.cancel}
      </button>
    </form>
  );
}
