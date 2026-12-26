import { EPISODE_PROGRESS_WORDS, clock, type EpisodeChannelNoteView, type EpisodeCutView, type EpisodeNeedView, type EpisodeNowView, type EpisodePageView, type EpisodeProgressView, type EpisodeStoryProgressView, type JourneyTone, type LaneStepState } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Link } from 'react-router';
import { episodeMediaApi } from '../../api.ts';
import {
  PROGRESS_PAGE_WORDS as P,
  budgetHoldHint,
  captionsVtt,
  expectedWords,
  keptVideo,
  orderWidths,
  renderFileOf,
  runtimeScale,
  type PlayedVideo,
  type StartedVideo,
} from '../../episode-plan.ts';
import { usd } from '../../making-plan.ts';
import { VideoPlayer } from '../player.tsx';
import { AboutLocal } from '../progress.tsx';
import { Details, OpenHoldCard } from './sheet.tsx';

/**
 * The episode's page as a progress view (V4; design §4.1): the now sentence, what needs the owner, a lane per story
 * with its seven steps, the presenter's parts, the running order, the running time against its window, the cost
 * against the cap and the finished video, each section only once its facts exist (the server's `shows`). Every
 * sentence comes from the server's read model; this file only lays them out.
 */

const HATCH = 'bg-[repeating-linear-gradient(135deg,#d6d3d1_0_3px,#f5f5f4_3px_6px)]';

/** A step's bar, by how it stands: done, worked on, with the Judge, waiting, the owner's, failed, not started. */
const STEP_BAR: Record<LaneStepState, string> = {
  DONE: 'bg-emerald-600',
  WORKING: 'bg-sky-500',
  JUDGE: 'bg-violet-500',
  WAIT: HATCH,
  YOU: 'bg-amber-400',
  FAILED: 'bg-red-600',
  TODO: 'bg-stone-200',
};
const STATE_TEXT: Record<LaneStepState, string> = {
  DONE: 'text-emerald-800',
  WORKING: 'text-sky-800',
  JUDGE: 'text-violet-800',
  WAIT: 'text-stone-600',
  YOU: 'font-semibold text-amber-900',
  FAILED: 'font-semibold text-red-700',
  TODO: 'text-stone-500',
};
const STATE_WORD: Record<LaneStepState, string> = { DONE: 'done', WORKING: 'being done', JUDGE: 'with the Judge', WAIT: 'waiting', YOU: 'waits for you', FAILED: 'failed', TODO: 'not started' };
const DOT: Record<JourneyTone, string> = {
  NOW: 'bg-sky-500 ring-sky-200',
  YOU: 'bg-amber-400 ring-amber-200',
  FAILED: 'bg-red-600 ring-red-200',
  DONE: 'bg-emerald-600 ring-emerald-100',
  WAITING: 'bg-stone-400 ring-stone-200',
  ENDED: 'bg-stone-400 ring-stone-200',
};

const card = 'rounded-lg border border-stone-200 bg-white px-4 py-3';
const heading = 'text-base font-semibold text-stone-900';
const smallButton = 'inline-flex min-h-11 items-center justify-center rounded-md border border-stone-300 bg-white px-3 text-sm font-medium text-stone-800 hover:bg-stone-50';

/** The one sentence at the top: needs you, working, waiting or stopped, and the line under it. */
export function ProgressNow({ now }: { now: EpisodeNowView }) {
  return (
    <section className={card} aria-label="Now" data-now-card data-tone={now.tone}>
      <div className="flex items-start gap-2.5">
        <span className={`mt-[7px] size-2.5 shrink-0 rounded-full ring-4 ${DOT[now.tone]}`} aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-base leading-snug font-semibold break-words text-stone-900">{now.sentence}</h2>
          {now.started && <p className="text-sm break-words text-stone-600" data-started>{now.started}</p>}
          {now.more && <p className="text-sm break-words text-stone-600">{now.more}</p>}
        </div>
      </div>
    </section>
  );
}

/**
 * What the episode's channel does to it (KI-365, KI-366): paused or archived, or at L0 (or the Autopilot off) while the
 * stories are made, in plain words with a link to the channel's page. `compact` on a card: one line, the link above the
 * card's own tap area.
 */
export function ChannelNote({ note, compact = false }: { note: EpisodeChannelNoteView | null; compact?: boolean }) {
  if (!note) return null;
  if (compact) {
    return (
      <p className="text-xs leading-snug break-words text-amber-900" data-channel-note={note.kind}>
        {note.kind === 'L0' || note.kind === 'AUTOPILOT_OFF' ? `${note.sentence} ` : ''}
        <Link to={note.href} className="relative z-10 inline-flex min-h-11 items-center text-sm font-semibold underline">
          {note.link}
        </Link>
      </p>
    );
  }
  // A paused or archived channel is the now sentence itself (it leads with it): the note under it is its way back only.
  const said = note.kind === 'PAUSED' || note.kind === 'ARCHIVED';
  return (
    <section className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3" role="status" data-channel-note={note.kind}>
      {!said && <p className="text-sm leading-snug break-words text-amber-950">{note.sentence}</p>}
      <Link to={note.href} className="inline-flex min-h-11 items-center justify-center rounded-md bg-amber-900 px-4 text-sm font-semibold text-white hover:bg-amber-800" data-channel-note-link>
        {note.link}
      </Link>
    </section>
  );
}

/** One thing that waits for the owner, with where it is answered. */
function NeedCard({ n }: { n: EpisodeNeedView }) {
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3" data-need={n.kind}>
      <p className="text-sm leading-snug font-semibold break-words text-amber-950">{n.title}</p>
      {n.detail && <p className="text-sm leading-snug break-words text-amber-900">{n.detail}</p>}
      {n.href && (
        <Link to={n.href} className="inline-flex min-h-11 items-center justify-center rounded-md bg-amber-900 px-4 text-sm font-semibold text-white hover:bg-amber-800">
          {n.action}
        </Link>
      )}
    </div>
  );
}

/**
 * Needs you: the hold (its choices answer it here), then every other card, each with its own link. A budget hold points
 * to Change budget in the cost card (BUDGET-1): the budget is raised there, and the hold answered here.
 */
export function NeedsYouStack({ e }: { e: EpisodePageView }) {
  const needs = e.progress.needsYou;
  if (!needs.length) return null;
  const budgetHint = budgetHoldHint(e);
  return (
    <section className="space-y-2" aria-label={P.needsYou} data-needs-you={needs.length}>
      <h2 className="text-base font-semibold text-amber-950">
        {P.needsYou} ({needs.length})
      </h2>
      {needs.map((n, i) =>
        n.kind === 'HOLD' && e.openHold ? (
          e.openHold.code === 'first-script' || e.openHold.code === 'first-watch' ? (
            // "Make one story first" (PILOT-SAFE-1): the stop is answered in its own section, under this stack.
            <div key={`hold-${i}`} className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3" data-need="FIRST_STORY">
              <p className="text-sm leading-snug break-words text-amber-950">{e.openHold.sentence}</p>
              <a href="#first-story" className="inline-flex min-h-11 items-center justify-center rounded-md bg-amber-900 px-4 text-sm font-semibold text-white hover:bg-amber-800">
                {P.answerBelow}
              </a>
            </div>
          ) : e.openHold.choices.length > 0 ? (
            <OpenHoldCard
              key={`hold-${i}`}
              episodeId={e.id}
              hold={e.openHold}
              note={
                budgetHint ? (
                  <a href="#episode-budget" className="inline-flex min-h-11 items-center text-sm font-semibold break-words text-amber-950 underline" data-hold-budget>
                    {budgetHint}
                  </a>
                ) : n.href ? (
                  // KI-937: a hold answered here whose step is done on another page (the presenter's failed step, tried
                  // again there).
                  <Link to={n.href} className="inline-flex min-h-11 items-center text-sm font-semibold break-words text-amber-950 underline" data-hold-link>
                    {n.action}
                  </Link>
                ) : undefined
              }
            />
          ) : (
            <div key={`hold-${i}`} className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm break-words text-amber-950" data-need="HOLD">
              <p className="font-semibold">{n.title}</p>
              <p>{e.openHold.sentence}</p>
              {/* L0-FRAME: a hold with nothing to answer here, done on the presenter's own page (its script or voice page). */}
              {n.href && (
                <Link to={n.href} className="mt-2 inline-flex min-h-11 items-center justify-center rounded-md bg-amber-900 px-4 text-sm font-semibold text-white hover:bg-amber-800" data-hold-link>
                  {n.action}
                </Link>
              )}
              <Details text={e.openHold.details} />
            </div>
          )
        ) : (
          <NeedCard key={`${n.kind}-${n.href ?? i}`} n={n} />
        ),
      )}
    </section>
  );
}

/** The seven steps as seven short bars, read out as words. */
function StepBars({ steps, className = '' }: { steps: EpisodeStoryProgressView['steps']; className?: string }) {
  return (
    <div className={`grid gap-[3px] ${className}`} style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }} role="img" aria-label={steps.map((s) => `${s.label} ${STATE_WORD[s.state]}`).join(', ')}>
      {steps.map((s) => (
        <span key={s.step} className={`block h-[7px] rounded ${STEP_BAR[s.state]}`} data-step={s.step} data-state={s.state} />
      ))}
    </div>
  );
}

/** A picture that leaves nothing behind when its file is gone. */
function Thumb({ url }: { url: string | null }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!url || broken === url) return null;
  return <img src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(url)} className="aspect-video w-20 shrink-0 rounded-md bg-stone-100 object-cover" />;
}

/** A WebVTT text as a URL a <track> can read, for as long as the player is on screen. */
function useVttUrl(vtt: string | null): string | null {
  const url = useMemo(() => (vtt ? URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' })) : null), [vtt]);
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url]);
  return url;
}

/**
 * A story's finished video in a player: with captions laid over it from the narration it was timed on (none where they
 * are burned in), and, under a lighter copy, the way to the full one (KI-988). Once started, it goes on with what it
 * plays while the page is read again (keptVideo). `said`: what to say of the video, given whether it has no captions.
 */
export function StoryPlayer({
  video,
  said,
  ...rest
}: { video: PlayedVideo; said?: (noCaptions: boolean) => ReactNode } & Omit<
  ComponentProps<typeof VideoPlayer>,
  'src' | 'captions'
>) {
  const [started, setStarted] = useState<StartedVideo | null>(null);
  const kept = keptVideo(started, video);
  const { url, fullUrl, captions } = kept?.video ?? video;
  const timeline = useQuery({
    queryKey: ['narration-timeline', captions?.timelineUrl],
    queryFn: () => episodeMediaApi.timeline(captions!.timelineUrl),
    enabled: !!captions,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const offsetMs = captions?.narrationOffsetMs ?? 0;
  const words = timeline.data?.timeline;
  const vtt = useMemo(() => (words ? captionsVtt(words, offsetMs) : null), [words, offsetMs]);
  const track = useVttUrl(vtt);
  // A new caption track needs a new player, except in one that is playing: there it is added as it comes.
  const key = kept?.key ?? track ?? 'none';
  const start = () => setStarted((s) => keptVideo(s, video) ?? { of: renderFileOf(video), video, key });
  return (
    <>
      <VideoPlayer
        {...rest}
        key={key}
        src={url}
        captions={track ? { url: track } : null}
        onPlay={start}
        onSeeking={start}
      />
      {fullUrl && (
        <p className="text-xs break-words text-stone-600" data-lighter-copy>
          {P.lighterCopy}{' '}
          <a
            href={fullUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-11 items-center font-medium text-stone-800 underline"
            data-full-video
          >
            {P.fullVideo}
          </a>
        </p>
      )}
      {said?.(timeline.isSuccess && !vtt)}
    </>
  );
}

/** A story's finished animation in its lane. */
function StoryVideo({ video }: { video: NonNullable<EpisodeStoryProgressView['video']> }) {
  return (
    <div className="mt-2 space-y-1">
      <StoryPlayer
        video={video}
        className="aspect-video w-full rounded-md bg-black"
        data-story-video
        said={(noCaptions) => (
          <p className="text-xs text-stone-600">
            {video.inEpisode ? P.inEpisode : P.notYetChecked}
            {noCaptions ? ` · ${P.noCaptions}` : ''}
          </p>
        )}
      />
      {video.soundNote && (
        <p className="text-xs text-amber-800" data-sound-note>
          {video.soundNote}
        </p>
      )}
    </div>
  );
}

/** One story's lane: its picture, title, seven steps, what is happening to it, its length and spend, and what it has to see or hear. */
function StoryLane({ s }: { s: EpisodeStoryProgressView }) {
  const [open, setOpen] = useState<'video' | 'audio' | null>(null);
  const toggle = (what: 'video' | 'audio') => setOpen((o) => (o === what ? null : what));
  const facts = [
    s.step ? P.stepOf.replace('{n}', String(s.done + 1)).replace('{total}', String(s.total)).replace('{step}', s.step) : P.allDone.replace('{total}', String(s.total)),
    s.runtime ? `${clock(s.runtime.seconds)} ${P.basis[s.runtime.basis]}` : null,
    s.spentUsd !== null ? `${usd(s.spentUsd)}${s.capUsd !== null ? ` of ${usd(s.capUsd)}` : ''}` : null,
  ].filter(Boolean);
  // Its own needs-you and the hold over it, when the step's sentence does not already say them.
  const own = [s.needsYou && s.needsYou !== s.doing ? s.needsYou : null, s.held && s.doing !== EPISODE_PROGRESS_WORDS.held ? EPISODE_PROGRESS_WORDS.held : null].filter((x): x is string => !!x);
  return (
    <li className="py-3" data-lane={s.n} data-state={s.state}>
      <div className="flex items-start gap-3">
        <Thumb url={s.thumbnailUrl} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5">
            <span className="shrink-0 text-sm text-stone-500 tabular-nums">{s.n}</span>
            <h3 className="min-w-0 text-sm leading-snug font-semibold break-words text-stone-900">{s.title}</h3>
          </div>
          {(s.era || s.place) && <p className="text-xs break-words text-stone-500">{[s.era, s.place].filter(Boolean).join(' · ')}</p>}
        </div>
      </div>
      <StepBars steps={s.steps} className="mt-2" />
      <div className="mt-1.5 flex items-baseline justify-between gap-2 text-sm">
        <span className={`min-w-0 break-words ${STATE_TEXT[s.state]}`} data-doing>
          {s.doing}
        </span>
        <span className="shrink-0 text-xs text-stone-500 tabular-nums">
          {s.done} of {s.total}
        </span>
      </div>
      {s.started && <p className="mt-0.5 text-sm break-words text-stone-600" data-started>{s.started}</p>}
      {own.map((line) => (
        <p key={line} className="mt-0.5 text-xs font-semibold break-words text-amber-900" data-lane-needs>
          {line}
        </p>
      ))}
      <p className="mt-0.5 text-xs break-words text-stone-500 tabular-nums">{facts.join(' · ')}</p>
      {(s.video || s.narration || s.href) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {s.video && (
            <button type="button" className={smallButton} aria-expanded={open === 'video'} onClick={() => toggle('video')} data-play>
              {open === 'video' ? P.hide : P.play}
            </button>
          )}
          {s.narration && (
            <button type="button" className={smallButton} aria-expanded={open === 'audio'} onClick={() => toggle('audio')} data-listen>
              {open === 'audio' ? P.hide : P.listen}
            </button>
          )}
          {s.href && (
            <Link to={s.href} className={`${smallButton} text-stone-600`}>
              {P.openStory}
            </Link>
          )}
        </div>
      )}
      {open === 'video' && s.video && <StoryVideo video={s.video} />}
      {open === 'audio' && s.narration && <audio controls preload="none" src={s.narration.url} className="mt-2 w-full" data-narration />}
    </li>
  );
}

export function StoryLanes({ stories }: { stories: EpisodeProgressView['stories'] }) {
  return (
    <section className={card} aria-label={P.stories} data-stories>
      <h2 className={heading}>{P.stories}</h2>
      <ul className="divide-y divide-stone-100">
        {stories.map((s) => (
          <StoryLane key={`${s.n}-${s.projectId ?? 'slot'}`} s={s} />
        ))}
      </ul>
    </section>
  );
}

/** The presenter's lane: script, check, narration and parts, then each part (cold open, introduction, links, ending). */
export function FrameLane({ frame }: { frame: NonNullable<EpisodeProgressView['frame']> }) {
  const [playing, setPlaying] = useState<string | null>(null);
  const playable = frame.parts.find((p) => p.videoUrl === playing) ?? null;
  return (
    <section className={card} aria-label={frame.title} data-frame-lane data-state={frame.state}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className={heading}>{frame.title}</h2>
        <span className="shrink-0 text-xs text-stone-500 tabular-nums">
          {frame.done} of {frame.total}
        </span>
      </div>
      <StepBars steps={frame.steps} className="mt-2" />
      <div className="mt-1 grid grid-cols-4 gap-[3px] text-center text-[11px] leading-tight text-stone-500" aria-hidden="true">
        {frame.steps.map((s) => (
          <span key={s.step} className="truncate">
            {s.label}
          </span>
        ))}
      </div>
      <p className={`mt-1.5 text-sm break-words ${STATE_TEXT[frame.state]}`} data-doing>
        {frame.doing}
      </p>
      {frame.started && <p className="mt-0.5 text-sm break-words text-stone-600" data-started>{frame.started}</p>}
      {frame.parts.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Parts">
          {frame.parts.map((p) => (
            <li key={p.label}>
              {p.videoUrl ? (
                <button type="button" onClick={() => setPlaying((v) => (v === p.videoUrl ? null : p.videoUrl))} aria-pressed={playing === p.videoUrl} className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-xs ${playing === p.videoUrl ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-300 bg-white text-stone-800'}`} data-part-state={p.state}>
                  <span className={`size-2 rounded-full ${STEP_BAR[p.state]}`} aria-hidden="true" />
                  {p.label}
                  {p.seconds !== null && <span className="tabular-nums opacity-70">{clock(p.seconds)}</span>}
                </button>
              ) : (
                <span className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-stone-200 bg-stone-50 px-3 text-xs text-stone-600" data-part-state={p.state}>
                  <span className={`size-2 rounded-full ${STEP_BAR[p.state]}`} aria-hidden="true" />
                  {p.label}
                  <span className="sr-only">: {STATE_WORD[p.state]}</span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {playable?.videoUrl && <VideoPlayer key={playable.videoUrl} src={playable.videoUrl} className="mt-2 aspect-video w-full rounded-md bg-black" />}
      {(frame.narration || frame.spentUsd !== null) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 tabular-nums">
          {frame.spentUsd !== null && (
            <span>
              {usd(frame.spentUsd)}
              {frame.capUsd !== null ? ` of ${usd(frame.capUsd)}` : ''}
            </span>
          )}
          {frame.narration && <audio controls preload="none" src={frame.narration.url} className="h-11 w-full" aria-label="The presenter's narration" data-frame-narration />}
        </div>
      )}
    </section>
  );
}

const ORDER_PART: Record<LaneStepState, string> = { ...STEP_BAR, WORKING: 'bg-sky-400', TODO: 'bg-stone-300' };

/**
 * The running order: one bar in playback order, each part as wide as its seconds (a picture of it), then each part as
 * a chip a thumb can tap; a tapped part is marked on the bar, says its facts and, once made, plays.
 */
export function RunningOrder({ order }: { order: NonNullable<EpisodeProgressView['order']> }) {
  const [picked, setPicked] = useState<number | null>(null);
  const widths = orderWidths(order.parts.map((p) => p.seconds));
  const part = picked !== null ? order.parts[picked] : null;
  const said = (p: (typeof order.parts)[number]) => `${p.label}, ${clock(p.seconds)} ${p.measured ? P.measured : P.planned}`;
  return (
    <section className={card} aria-label={P.order} data-order>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className={heading}>{P.order}</h2>
        <span className="shrink-0 text-xs text-stone-500 tabular-nums">{clock(order.totalSec)}</span>
      </div>
      <p className="text-xs break-words text-stone-500">{order.why}</p>
      <div className="mt-2 flex h-7 w-full overflow-hidden rounded-md" role="img" aria-label={order.parts.map(said).join('; ')}>
        {order.parts.map((p, i) => (
          <span
            key={`${p.label}-${i}`}
            style={{ width: `${widths[i]}%` }}
            className={`flex min-w-0 items-center justify-center border-r border-white text-[11px] font-semibold text-white last:border-r-0 ${ORDER_PART[p.state]} ${p.measured ? '' : 'opacity-75'} ${picked === i ? 'outline-2 -outline-offset-2 outline-stone-900' : ''}`}
            data-part-state={p.state}
          >
            {p.story !== null && <span className={p.state === 'WAIT' || p.state === 'TODO' ? 'text-stone-800' : ''}>{p.story}</span>}
          </span>
        ))}
      </div>
      <ol className="mt-2 flex flex-wrap gap-1.5" aria-label="Parts in order">
        {order.parts.map((p, i) => (
          <li key={`${p.label}-${i}`} className="min-w-0 max-w-full">
            <button
              type="button"
              onClick={() => setPicked((x) => (x === i ? null : i))}
              aria-pressed={picked === i}
              aria-label={said(p)}
              className={`inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border px-3 text-xs ${picked === i ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-300 bg-white text-stone-800'}`}
              data-order-part={i}
            >
              <span className={`size-2 shrink-0 rounded-full ${ORDER_PART[p.state]}`} aria-hidden="true" />
              <span className="truncate">{p.story !== null ? `${p.story} ${p.label}` : p.label}</span>
              <span className="shrink-0 tabular-nums opacity-70">{clock(p.seconds)}</span>
            </button>
          </li>
        ))}
      </ol>
      {part && (
        <div className="mt-2 space-y-2 text-sm">
          <p className="break-words text-stone-800">
            <b className="font-semibold">{part.label}</b> · <span className="tabular-nums">{clock(part.seconds)}</span> {part.measured ? P.measured : P.planned}
          </p>
          {part.videoUrl && <VideoPlayer key={part.videoUrl} src={part.videoUrl} className="aspect-video w-full rounded-md bg-black" />}
        </div>
      )}
    </section>
  );
}

/** The running time: the window shaded on one scale, each marker on it, and each check as a line under it. */
export function RuntimeWindow({ runtime }: { runtime: NonNullable<EpisodeProgressView['runtime']> }) {
  const scale = runtimeScale(runtime.window, runtime.marks.map((m) => m.seconds));
  const MARK: Record<string, string> = { ESTIMATE: 'bg-stone-500', MEASURED: 'bg-sky-600', FRAME: 'bg-sky-600', CUT: 'bg-emerald-700' };
  return (
    <section className={card} aria-label={P.runtime} data-runtime={runtime.verdict}>
      <h2 className={heading}>{P.runtime}</h2>
      <div className="relative mt-3 h-8" aria-hidden="true">
        <div className="absolute inset-x-0 top-3.5 h-1 rounded-full bg-stone-200" />
        <div className="absolute top-2 h-4 rounded bg-emerald-100 ring-1 ring-emerald-300" style={{ left: `${scale.window.left}%`, width: `${scale.window.width}%` }} />
        {runtime.marks.map((m, i) => (
          <span key={m.kind} className={`absolute top-0 h-8 w-[3px] -translate-x-1/2 rounded ${MARK[m.kind]}`} style={{ left: `${scale.marks[i]}%` }} />
        ))}
      </div>
      <div className="relative h-4 text-[11px] text-stone-500 tabular-nums" aria-hidden="true">
        <span className="absolute -translate-x-1/2" style={{ left: `${scale.window.left}%` }}>
          {clock(runtime.window.minSec)}
        </span>
        <span className="absolute -translate-x-1/2" style={{ left: `${scale.window.left + scale.window.width}%` }}>
          {clock(runtime.window.maxSec)}
        </span>
      </div>
      <p className={`mt-1.5 text-sm break-words ${runtime.verdict === 'INSIDE' ? 'text-stone-800' : 'font-semibold text-amber-900'}`}>{runtime.sentence}</p>
      <ul className="mt-1.5 space-y-1 text-xs text-stone-600">
        {runtime.marks.map((m) => (
          <li key={m.kind} className="flex items-start gap-2">
            <span className={`mt-1 h-2.5 w-[3px] shrink-0 rounded ${MARK[m.kind]}`} aria-hidden="true" />
            <span className="min-w-0 break-words">
              {m.label}: <span className="tabular-nums">{clock(m.seconds)}</span>
              {m.did ? `, ${m.did}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * The cost against the cap: spent, committed beyond it, the cap; the owner's currency beside it; the page's control
 * under them (`children`: Change budget, BUDGET-1); each member against its own cap. A budget hold links here
 * (#episode-budget).
 */
export function CostAgainstCap({ budget, stories, children }: { budget: EpisodeProgressView['budget']; stories: EpisodeProgressView['stories']; children?: ReactNode }) {
  const cap = budget.capUsd || 1;
  const spent = Math.min(100, (budget.spentUsd / cap) * 100);
  const committed = budget.committedUsd !== null ? Math.min(100, (budget.committedUsd / cap) * 100) : spent;
  const titleOf = new Map(stories.map((s) => [s.n, s.title]));
  return (
    <section className={card} aria-label={P.cost} data-cost id="episode-budget">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className={heading}>{P.cost}</h2>
        <span className="text-sm tabular-nums">
          <b className={budget.over ? 'text-red-700' : 'text-stone-900'}>{usd(budget.spentUsd)}</b>
          <span className="text-stone-600"> of {usd(budget.capUsd)}</span>
        </span>
      </div>
      <div className="relative mt-2 h-2 overflow-hidden rounded-full bg-stone-200" aria-hidden="true">
        <i className="absolute inset-y-0 left-0 bg-stone-400" style={{ width: `${committed}%` }} />
        <i className={`absolute inset-y-0 left-0 ${budget.over ? 'bg-red-600' : 'bg-stone-800'}`} style={{ width: `${spent}%` }} />
      </div>
      <p className="mt-1.5 text-sm break-words text-stone-600 tabular-nums">
        <AboutLocal usd={budget.spentUsd} ofUsd={budget.capUsd} className="inline-block first-letter:uppercase" />
      </p>
      <p className="text-sm break-words text-stone-600 tabular-nums">
        {[
          `${usd(budget.spentUsd)} ${P.spent}`,
          budget.committedUsd !== null ? `${usd(budget.committedUsd)} ${P.committed}` : null,
          budget.expectedUsd !== null && budget.expectedUsd > 0 ? expectedWords(budget.expectedUsd, ' in all') : null,
          budget.headroomUsd !== null ? P.headroom.replace('{amount}', usd(budget.headroomUsd)) : null,
          budget.over ? P.over : null,
          budget.includesEstimates ? P.partEstimated : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {budget.unreadable && <p className="mt-1 text-xs break-words text-amber-900">{budget.unreadable}</p>}
      {children}
      {budget.members.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-stone-100 pt-2" aria-label="Each part's cost">
          {budget.members.map((m, i) => (
            <li key={`${m.label}-${i}`} className="text-xs">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-stone-700">{m.story !== null ? `${m.story} ${titleOf.get(m.story) ?? m.label}` : m.label}</span>
                <span className="shrink-0 text-stone-600 tabular-nums">
                  {usd(m.spentUsd)} of {usd(m.capUsd)}
                  {m.grantsUsd > 0 ? ` (${P.grants.replace('{amount}', usd(m.grantsUsd))})` : ''}
                </span>
              </div>
              <div className="mt-1 h-1 overflow-hidden rounded-full bg-stone-200" aria-hidden="true">
                <i className={`block h-full rounded-full ${m.spentUsd > m.capUsd ? 'bg-red-600' : 'bg-stone-600'}`} style={{ width: `${Math.min(100, m.capUsd ? (m.spentUsd / m.capUsd) * 100 : 0)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The finished video's versions, the newest playable one with its captions and its chapters as jump buttons. */
export function Cuts({ cuts }: { cuts: readonly EpisodeCutView[] }) {
  const video = useRef<HTMLVideoElement>(null);
  const newest = [...cuts].reverse().find((c) => c.videoUrl && (c.status === 'READY' || c.status === 'APPROVED')) ?? null;
  return (
    <section className={card} aria-label={P.cuts} data-cuts>
      <h2 className={heading}>{P.cuts}</h2>
      <ul className="mt-1 space-y-1 text-sm">
        {[...cuts].reverse().map((c) => (
          <li key={c.id} className="break-words text-stone-700">
            Version {c.version}: {P.cut[c.status] ?? c.status.toLowerCase()}
            {c.durationMs ? <span className="text-stone-500 tabular-nums"> · {clock(c.durationMs / 1000)}</span> : null}
            {c.status === 'REJECTED' && c.rejectionReason ? <span className="block text-xs text-stone-500">{c.rejectionReason}</span> : null}
          </li>
        ))}
      </ul>
      {newest?.videoUrl && (
        <div className="mt-2 space-y-2">
          <VideoPlayer ref={video} src={newest.videoUrl} captions={newest.vttUrl ? { url: newest.vttUrl } : null} className="aspect-video w-full rounded-md bg-black" data-cut-video />
          {newest.chapters.length > 0 && (
            <div>
              <p className="text-xs font-semibold text-stone-600">{P.chapters}</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {newest.chapters.map((ch) => (
                  <button
                    key={`${ch.startMs}-${ch.title}`}
                    type="button"
                    className={`${smallButton} gap-1.5 text-xs`}
                    onClick={() => {
                      if (video.current) {
                        video.current.currentTime = ch.startMs / 1000;
                        void video.current.play().catch(() => undefined);
                      }
                    }}
                  >
                    <span className="text-stone-500 tabular-nums">{clock(ch.startMs / 1000)}</span>
                    <span className="max-w-[14rem] truncate">{ch.title}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
