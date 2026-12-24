import {
  JOURNEY_WORDS,
  PRODUCTION_PHASES,
  PRODUCTION_STEPS,
  PROGRESS_WORDS,
  type Journey,
  type JourneyLane,
  type JourneyState,
  type JourneyTone,
  type PhaseProgress,
  type ProductionPhase,
  type ProductionProgress,
  type ProductionWithJourney,
  type StepShownState,
  type StepStatus,
  type WaitingOn,
} from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { aboutLocal, aboutLocalOf, localRateWords } from '../format.ts';
import { actionLink, cardAction, clockOffset, pollInterval, isFailure, isRunning, leftWords, phaseIndex, shownState, sinceWords, spendLine, stepHref, untilWords, usd } from '../making-plan.ts';

/**
 * The progress model on screen: the card of the Making board, the top of the project page (the journey: six plain
 * steps and Out, the story lanes, the one "now" sentence) and the sixteen-step strip under its "All the details". Every
 * word about progress comes from the response or from core's tables (JOURNEY_WORDS, PROGRESS_WORDS); this file only
 * lays them out and ticks the clock.
 */

// ── The clock ──────────────────────────────────────────────────────────────

/**
 * How far the server's clock is ahead of this browser's, as last measured by a board response (`serverNow`). The
 * project page's progress has no `serverNow` of its own and reuses it (zero until a board was read).
 */
let lastOffsetMs = 0;
export const rememberOffset = (ms: number) => {
  lastOffsetMs = ms;
};

/** The server's "now", ticking every second in the browser between two polls. Stops while the tab is hidden. */
export function useServerNow(offsetMs: number = lastOffsetMs): number {
  const [now, setNow] = useState(() => Date.now() + offsetMs);
  useEffect(() => {
    setNow(Date.now() + offsetMs);
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer === null && document.visibilityState === 'visible') timer = setInterval(() => setNow(Date.now() + offsetMs), 1000);
    };
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        setNow(Date.now() + offsetMs);
        start();
      } else stop();
    };
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [offsetMs]);
  return now;
}

/** The most productions the board asks for (the server covers at most 500). */
export const BOARD_LIMIT = 200;

/**
 * GET /api/productions, shared by the Making and Money pages: polled every 5 s while anything runs, every 30 s
 * otherwise, again when the window regains focus, and not while the tab is hidden.
 */
export function useBoard() {
  const q = useQuery({ queryKey: ['productions', 'board'], queryFn: () => api.productions({ limit: BOARD_LIMIT }), refetchInterval: (query) => pollInterval(query.state.data?.items) });
  const offset = clockOffset(q.data?.serverNow, q.dataUpdatedAt);
  useEffect(() => {
    if (q.data) rememberOffset(offset);
  }, [q.data, offset]);
  return { query: q, offset };
}

// ── Small parts ────────────────────────────────────────────────────────────

const STATUS_FILL: Record<StepStatus, string> = {
  DONE: 'bg-emerald-600',
  ACTIVE: 'bg-sky-500',
  WAITING: 'bg-amber-400',
  BLOCKED: 'bg-red-500',
  TODO: 'bg-stone-200',
};

const SHOWN_TONE: Record<StepShownState, string> = {
  DONE: 'text-emerald-800',
  ACTIVE: 'text-sky-800',
  WAITING_YOU: 'text-amber-900 font-semibold',
  WAITING: 'text-amber-900',
  HELD: 'text-stone-600',
  BLOCKED: 'text-red-700 font-semibold',
  TODO: 'text-stone-500',
};

const SHOWN_MARK: Record<StepShownState, string> = {
  DONE: 'bg-emerald-600 text-white',
  ACTIVE: 'bg-sky-500 text-white',
  WAITING_YOU: 'bg-amber-400 text-stone-900',
  WAITING: 'bg-amber-200 text-stone-900',
  HELD: 'bg-stone-300 text-stone-800',
  BLOCKED: 'bg-red-600 text-white',
  TODO: 'bg-white text-stone-400 ring-1 ring-stone-300',
};
const SHOWN_GLYPH: Record<StepShownState, string> = { DONE: '✓', ACTIVE: '•', WAITING_YOU: '!', WAITING: '…', HELD: 'Ⅱ', BLOCKED: '×', TODO: '' };

function whoTone(p: Pick<ProductionProgress, 'waitingOn'>): string {
  const who: WaitingOn = p.waitingOn.who;
  if (p.waitingOn.code === 'CHANNEL_PAUSED' || who === 'EPISODE') return 'bg-stone-200 text-stone-800';
  if (who === 'OWNER' || who === 'BUDGET') return 'bg-amber-100 text-amber-900';
  if (isFailure(p)) return 'bg-red-100 text-red-800';
  if (isRunning(p)) return 'bg-sky-100 text-sky-900';
  if (who === 'NOBODY') return 'bg-emerald-100 text-emerald-900';
  return 'bg-violet-100 text-violet-900';
}

/**
 * KI-911: what was made with stand-ins is a "Practice run" to the owner. The label does not say that nothing is spent:
 * it also sits beside a real figure (a film where only some of the work was a stand-in).
 */
export function MockLabel({ title = 'Made as a practice run, with stand-ins: not the real work' }: { title?: string }) {
  return (
    <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold tracking-wide whitespace-nowrap text-amber-900" title={title} data-practice-run>
      Practice run
    </span>
  );
}

/** The five phases as one compact bar: each part coloured by its state, the current one taller and outlined. */
export function PhaseBar({ phases, current }: { phases: readonly PhaseProgress[]; current: ProductionPhase }) {
  const at = phaseIndex(current);
  return (
    <div className="flex items-center gap-1" role="img" aria-label={`${PROGRESS_WORDS.phases[current]}: ${phases.map((x) => `${PROGRESS_WORDS.phases[x.phase]} ${PROGRESS_WORDS.stepStates[x.status].toLowerCase()}`).join(', ')}`}>
      {phases.map((x, i) => (
        <span key={x.phase} className={`flex-1 rounded-full ${STATUS_FILL[x.status]} ${i === at ? 'h-2.5 ring-2 ring-stone-900 ring-offset-1' : 'h-1.5'}`} />
      ))}
    </div>
  );
}

/** Who has it, the reason in its plain words, and for how long (ticking). */
export function WaitingLine({ p, now, className = '' }: { p: ProductionProgress; now: number; className?: string }) {
  const since = sinceWords(p.waitingOn.since, now);
  const until = untilWords(p.waitingOn.until, now);
  return (
    <p className={`text-sm leading-snug break-words ${className}`}>
      <span className={`mr-1.5 inline-flex items-center rounded-full px-2 py-0.5 align-[1px] text-[11px] font-semibold ${whoTone(p)}`}>{PROGRESS_WORDS.who[p.waitingOn.who]}</span>
      <span className="text-stone-900">{p.waitingOn.reason}</span>
      {since && <span className="text-stone-500 tabular-nums"> · {since}</span>}
      {until && <span className="text-stone-500 tabular-nums"> · {until}</span>}
    </p>
  );
}

/**
 * A US-dollar amount in the owner's own currency, labelled approximate ("about A$45"), beside the amount it follows;
 * nothing while no rate is set. With `ofUsd`, spend against a cap: "about A$45 of A$96".
 */
export function AboutLocal({ usd, ofUsd, lead = '', className = 'ml-2 align-middle text-xs font-normal text-stone-500' }: { usd: number; ofUsd?: number | null; lead?: string; className?: string }) {
  const text = ofUsd === undefined ? aboutLocal(usd) : aboutLocalOf(usd, ofUsd);
  if (text === null) return null;
  return (
    <span className={className} title={localRateWords() ?? undefined} data-about-local>
      {lead}
      {text}
    </span>
  );
}

/** Spend against the cap: "over" when over, and whether anything holds it to the cap. */
export function SpendText({ cost, className = '' }: { cost: ProductionProgress['cost']; className?: string }) {
  const s = spendLine(cost);
  return (
    <p className={`text-xs text-stone-600 tabular-nums ${className}`}>
      <span className={s.over ? 'font-semibold text-red-700' : 'text-stone-800'}>{s.text}</span>
      <AboutLocal usd={cost.spentUsd} ofUsd={cost.capUsd} lead=" · " className="text-stone-500" />
      {s.estimated && <span> (part estimated)</span>}
      {s.over && <span className="font-semibold text-red-700"> · over</span>}
      {s.enforcement && <span> · {s.enforcement}</span>}
      {s.capError && <span className="text-red-700"> · {s.capError}</span>}
    </p>
  );
}

const buttonClass = 'relative z-10 inline-flex min-h-11 items-center rounded-md bg-stone-900 px-4 text-sm font-medium text-white hover:bg-stone-700';

/**
 * The one action: a link to the page (and anchor) where it is decided. Never a call. On a card and on the project
 * page itself, Watch and Open are left off where they would only open the production's own page.
 */
export function ActionButton({ p, skipOwnPage = false }: { p: ProductionProgress; skipOwnPage?: boolean }) {
  const a = skipOwnPage ? cardAction(p) : actionLink(p);
  if (!a) return null;
  return (
    <Link to={a.to} className={buttonClass} data-action={p.waitingOn.action?.key}>
      {a.label}
    </Link>
  );
}

// ── The journey: six plain steps and Out (SW-028) ──────────────────────────

/** A hatched bar: held on purpose, waiting its turn or a set time. */
const HATCH = 'bg-[repeating-linear-gradient(135deg,#d6d3d1_0_3px,#f5f5f4_3px_6px)]';

const MINI_BAR: Record<JourneyState, string> = {
  DONE: 'h-1.5 bg-emerald-600',
  NOW: 'h-2 bg-sky-500 ring-2 ring-sky-200',
  YOU: 'h-2 bg-amber-400 ring-2 ring-amber-200',
  FAILED: 'h-2 bg-red-600 ring-2 ring-red-200',
  WAITING: `h-1.5 ${HATCH}`,
  TODO: 'h-1.5 bg-stone-200',
};

/** The card's chip, by what the "now" sentence is about. */
function toneChip(j: Journey): string {
  if (j.now.tone === 'NOW') return j.badge === JOURNEY_WORDS.badge.JUDGE ? 'bg-violet-100 text-violet-900' : 'bg-sky-100 text-sky-900';
  if (j.now.tone === 'YOU') return 'bg-amber-100 text-amber-900';
  if (j.now.tone === 'FAILED') return 'bg-red-100 text-red-800';
  if (j.now.tone === 'DONE') return 'bg-emerald-100 text-emerald-900';
  return 'bg-stone-200 text-stone-800';
}

export function JourneyChip({ j }: { j: Journey }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${toneChip(j)}`}>{j.badge}</span>;
}

/** "Pictures: in progress. Stories done, …": the timeline as a screen reader hears it. */
const journeyLabel = (j: Journey) => `${JOURNEY_WORDS.stops[j.stop]}: ${JOURNEY_WORDS.states[j.stops.find((s) => s.stop === j.stop)!.state]}. ${j.stops.map((s) => `${JOURNEY_WORDS.stops[s.stop]} ${JOURNEY_WORDS.states[s.state]}`).join(', ')}`;

/** The six steps as six short bars, the current one taller and named in bold (the Making board's card). */
export function JourneyMini({ j }: { j: Journey }) {
  const steps = j.stops.filter((s) => s.stop !== 'OUT');
  return (
    <div role="img" aria-label={journeyLabel(j)} data-journey-mini={j.stop}>
      <div className="grid grid-cols-6 items-center gap-[3px]">
        {steps.map((s) => (
          <span key={s.stop} className={`block rounded-full ${MINI_BAR[s.state]}`} data-state={s.state} />
        ))}
      </div>
      <div className="mt-1 grid grid-cols-6 gap-[3px] text-center text-[10px] leading-tight text-stone-600" aria-hidden="true">
        {steps.map((s) => (
          <span key={s.stop} className={`truncate ${s.stop === j.stop ? 'font-bold text-stone-900' : ''}`}>
            {JOURNEY_WORDS.stops[s.stop]}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The sentence's tone as text. */
const NOW_TEXT: Record<JourneyTone, string> = { NOW: 'text-stone-900', YOU: 'text-amber-900', FAILED: 'text-red-800', DONE: 'text-emerald-900', WAITING: 'text-stone-700', ENDED: 'text-stone-600' };

/** An episode's stories on its card: a short line each, its six cells under the timeline. */
function MiniLanes({ lanes }: { lanes: readonly JourneyLane[] }) {
  return (
    <ul className="space-y-1.5" aria-label="Stories">
      {lanes.map((l) => (
        <li key={`${l.n}-${l.projectId ?? 'slot'}`} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 text-sm" aria-label={`${l.n} ${l.title}: ${l.word}`}>
          <span className="truncate text-stone-700">
            {l.n} {l.title}
          </span>
          <span className="grid grid-cols-6 items-center gap-[3px]" aria-hidden="true">
            {l.cells.map((c) => (
              <span key={c.step} className={`block rounded-full ${MINI_BAR[c.state]}`} />
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The newest picture of the video, or nothing (a file the storage no longer has leaves no broken image). */
function Frame({ url, className = '' }: { url: string | null; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!url || broken === url) return null;
  return <img src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(url)} className={`aspect-video w-full rounded-md bg-stone-100 object-cover ${className}`} />;
}

/** "$31.40 of $66.00", in the owner's currency beside it when a rate is set. */
function CardSpend({ cost }: { cost: ProductionProgress['cost'] }) {
  return (
    <p className="text-xs text-stone-500 tabular-nums">
      <span className={cost.over ? 'font-semibold text-red-700' : ''}>
        {usd(cost.spentUsd)}
        {cost.capUsd !== null ? ` of ${usd(cost.capUsd)}` : ', no cap'}
        {cost.over ? ', over' : ''}
      </span>
      <AboutLocal usd={cost.spentUsd} ofUsd={cost.capUsd} lead=" · " className="" />
    </p>
  );
}

// ── The card ───────────────────────────────────────────────────────────────

/**
 * One production on the Making board (06): its name, what it is, its chip, its newest picture, the six steps as a
 * mini timeline, the one "now" sentence, a line per story for an episode, and what it has cost. Tap anywhere to open
 * it; the one button opens where its decision is made.
 */
export function ProductionCard({ p }: { p: ProductionWithJourney }) {
  const j = p.journey;
  const action = cardAction(p);
  return (
    <article className="relative flex min-w-0 flex-col gap-2.5 rounded-lg border border-stone-200 bg-white px-3.5 py-3 shadow-sm hover:border-stone-300" data-production={p.id} data-kind={p.kind} data-tone={j.now.tone}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base leading-snug font-semibold break-words">
            <Link to={p.href} className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-stone-900">
              {p.title}
            </Link>
          </h3>
          <p className="text-xs text-stone-500">{j.what}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
          {p.flags.mock && <MockLabel />}
          <JourneyChip j={j} />
        </div>
      </div>
      {p.frameUrl && (
        <div className="grid grid-cols-3 gap-2">
          <Frame url={p.frameUrl} />
        </div>
      )}
      <JourneyMini j={j} />
      <p className={`text-sm leading-snug break-words ${NOW_TEXT[j.now.tone]}`} data-now>
        {j.now.sentence}
      </p>
      {j.lanes.length > 1 && <MiniLanes lanes={j.lanes} />}
      <CardSpend cost={p.cost} />
      {action && (
        <div>
          <ActionButton p={p} skipOwnPage />
        </div>
      )}
      {p.children && p.children.length > 0 && <NestedProductions items={p.children} />}
    </article>
  );
}

/** An episode's stories and frame, under its card: a line each. */
function NestedProductions({ items }: { items: ProductionProgress[] }) {
  return (
    <ul className="relative z-10 mt-1 space-y-2 border-t border-stone-100 pt-2">
      {items.map((c) => (
        <li key={c.id} className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-sm">
            <Link to={c.href} className="min-w-0 truncate font-medium hover:underline">
              {c.title}
            </Link>
            <span className="text-xs text-stone-500 tabular-nums">{c.percent}%</span>
          </div>
          <PhaseBar phases={c.phases} current={c.phase} />
          <p className="text-xs break-words text-stone-700">{c.waitingOn.reason}</p>
        </li>
      ))}
    </ul>
  );
}

// ── The top of the project page (03) ───────────────────────────────────────

const NODE: Record<JourneyState, string> = {
  DONE: 'bg-emerald-600 text-white',
  NOW: 'bg-sky-500 text-white ring-4 ring-sky-200',
  YOU: 'bg-amber-400 text-stone-900 ring-4 ring-amber-200',
  FAILED: 'bg-red-600 text-white ring-4 ring-red-200',
  WAITING: 'bg-stone-200 text-stone-600 ring-4 ring-stone-100',
  TODO: 'bg-white text-stone-400 ring-2 ring-inset ring-stone-300',
};
const NODE_GLYPH: Record<JourneyState, string> = { DONE: '✓', NOW: '', YOU: '!', FAILED: '×', WAITING: '…', TODO: '' };
const FLAG: Record<JourneyState, string> = { DONE: 'text-emerald-600', NOW: 'text-sky-500', YOU: 'text-amber-500', FAILED: 'text-red-600', WAITING: 'text-stone-500', TODO: 'text-stone-300' };
const RAIL_COLUMNS = 'grid grid-cols-[repeat(6,minmax(0,1fr))_40px]';

/** The six steps as a timeline, and the flag where it goes out. */
export function JourneyRail({ j }: { j: Journey }) {
  const out = j.stops.find((s) => s.stop === 'OUT')!;
  return (
    <div className={`${RAIL_COLUMNS} items-start`} role="img" aria-label={journeyLabel(j)} data-journey-rail={j.stop}>
      {j.stops
        .filter((s) => s.stop !== 'OUT')
        .map((s, i) => {
          const current = s.stop === j.stop;
          const line = s.state === 'DONE' ? 'bg-emerald-600' : i === 5 ? 'bg-[repeating-linear-gradient(90deg,#d6d3d1_0_4px,transparent_4px_8px)]' : 'bg-stone-200';
          return (
            <div key={s.stop} className={`relative flex min-w-0 flex-col items-center gap-1.5 text-center text-[11px] ${current ? 'font-bold text-stone-900' : s.state === 'DONE' ? 'text-stone-700' : 'text-stone-500'}`} data-state={s.state}>
              <span className={`absolute top-[13px] left-1/2 h-[3px] w-full ${line}`} aria-hidden="true" />
              <span className={`relative z-10 flex size-7 items-center justify-center rounded-full text-[13px] font-bold ${NODE[s.state]}`} aria-hidden="true">
                {s.state === 'NOW' ? <span className="block size-2 rounded-full bg-white" /> : NODE_GLYPH[s.state]}
              </span>
              {/* On a narrow phone (360 px) every other label sits a line lower, so neighbouring labels never touch. */}
              <span className={`tracking-[-0.01em] whitespace-nowrap ${i % 2 === 1 ? 'max-[420px]:mt-3.5' : ''}`}>{JOURNEY_WORDS.stops[s.stop]}</span>
            </div>
          );
        })}
      <div className={`flex flex-col items-center gap-1.5 text-[11px] ${j.stop === 'OUT' ? 'font-bold text-stone-900' : 'text-stone-600'}`} data-state={out.state}>
        <svg viewBox="0 0 24 24" className={`size-7 ${FLAG[out.state]}`} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 21V4" />
          <path d="M5 4h11l-2 4 2 4H5" />
        </svg>
        <span>{JOURNEY_WORDS.stops.OUT}</span>
      </div>
    </div>
  );
}

const CELL: Record<JourneyState, string> = { DONE: 'bg-emerald-600', NOW: 'bg-sky-200', YOU: 'bg-amber-400', FAILED: 'bg-red-600', WAITING: HATCH, TODO: 'bg-stone-200' };
const LANE_WORD: Record<JourneyState, string> = { DONE: 'text-emerald-800', NOW: 'text-sky-800', YOU: 'font-semibold text-amber-900', FAILED: 'font-semibold text-red-700', WAITING: 'text-stone-500', TODO: 'text-stone-500' };

/** An episode's stories under the rail: each its name, its word, and six cells under the rail's columns. */
export function JourneyLanes({ lanes }: { lanes: readonly JourneyLane[] }) {
  return (
    <ul className="divide-y divide-stone-100" aria-label="Stories">
      {lanes.map((l) => (
        <li key={`${l.n}-${l.projectId ?? 'slot'}`} className="py-2" data-lane={l.n} data-state={l.state}>
          <div className="flex items-baseline gap-1.5 text-sm">
            <span className="w-3.5 shrink-0 text-stone-500 tabular-nums">{l.n}</span>
            <span className="min-w-0 truncate font-semibold text-stone-900">{l.title}</span>
            {l.era && <span className="shrink-0 text-xs text-stone-500">{l.era}</span>}
            <span className={`ml-auto shrink-0 pl-2 text-xs whitespace-nowrap ${LANE_WORD[l.state]}`}>{l.word}</span>
          </div>
          <div className={`${RAIL_COLUMNS} mt-1.5`} aria-hidden="true">
            {l.cells.map((c) => (
              <span key={c.step} className={`relative mx-[3px] h-[7px] overflow-hidden rounded ${CELL[c.state]}`}>
                {c.state === 'NOW' && <i className="absolute inset-y-0 left-0 rounded bg-sky-500" style={{ width: `${Math.max(8, c.percent)}%` }} />}
              </span>
            ))}
          </div>
        </li>
      ))}
    </ul>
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

/** The one sentence at the top of a video's page, its second line, and the one button. */
export function JourneyNowCard({ p, actions = true }: { p: ProductionWithJourney; actions?: boolean }) {
  const { now } = p.journey;
  const second = now.more ?? (now.left ? `${now.left[0]!.toUpperCase()}${now.left.slice(1)}.` : null);
  return (
    <section className="rounded-lg border border-stone-200 bg-white px-4 py-3" aria-label="Now" data-now-card data-tone={now.tone}>
      <div className="flex items-start gap-2.5">
        <span className={`mt-[7px] size-2.5 shrink-0 rounded-full ring-4 ${DOT[now.tone]}`} aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <h2 className="text-base leading-snug font-semibold break-words text-stone-900">{now.text}</h2>
          {second && <p className="text-sm break-words text-stone-600">{second}</p>}
        </div>
      </div>
      {actions && cardAction(p) && (
        <div className="mt-3">
          <ActionButton p={p} skipOwnPage />
        </div>
      )}
    </section>
  );
}

/** Spent so far against the cap, as a bar, with the owner's currency under it (03). */
export function JourneySpend({ cost }: { cost: ProductionProgress['cost'] }) {
  const share = cost.capUsd ? Math.min(100, (cost.spentUsd / cost.capUsd) * 100) : 0;
  return (
    <section className="rounded-lg border border-stone-200 bg-white px-4 py-3" aria-label="Spent so far" data-journey-spend>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-stone-600">Spent so far</span>
        <span className="tabular-nums">
          <b className={cost.over ? 'text-red-700' : 'text-stone-900'}>{usd(cost.spentUsd)}</b>
          <span className="text-stone-600">{cost.capUsd !== null ? ` of ${usd(cost.capUsd)}` : ', no cap'}</span>
        </span>
      </div>
      {cost.capUsd !== null && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-stone-200" aria-hidden="true">
          <i className={`block h-full rounded-full ${cost.over ? 'bg-red-600' : 'bg-stone-700'}`} style={{ width: `${share}%` }} />
        </div>
      )}
      <p className="mt-1.5 text-xs text-stone-500 tabular-nums">
        <AboutLocal usd={cost.spentUsd} ofUsd={cost.capUsd} className="inline-block first-letter:uppercase" />
        {aboutLocal(cost.spentUsd) !== null && (cost.over || cost.includesEstimates) ? ' · ' : ''}
        {cost.over ? 'over the cap' : ''}
        {cost.over && cost.includesEstimates ? ', ' : ''}
        {cost.includesEstimates ? 'part estimated' : ''}
      </p>
    </section>
  );
}

// ── The step strip (project page) ──────────────────────────────────────────

/** Whether one of the project's pages ("/voice") exists yet; the project page knows which of its pages exist. */
export type HasStepPage = (page: string) => boolean;

/**
 * One step: its mark, its name and its state word. In a list (the narrow layout) the state word sits at the right
 * end; in a column (the wide layout) it sits under the name, and a long name wraps instead of running into it.
 */
function StepRow({ p, index, hasPage, stacked = false }: { p: ProductionProgress; index: number; hasPage?: HasStepPage; stacked?: boolean }) {
  const s = p.steps[index]!;
  const state = shownState(s, p);
  const href = stepHref(p, s, hasPage);
  const name = <span className={`break-words ${s.step === p.step ? 'font-semibold text-stone-900' : 'text-stone-800'}`}>{PROGRESS_WORDS.steps[s.step]}</span>;
  const word = <span className={`text-xs ${SHOWN_TONE[state]}`}>{PROGRESS_WORDS.stepStates[state]}</span>;
  const mark = (
    <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${SHOWN_MARK[state]}`} aria-hidden="true">
      {SHOWN_GLYPH[state]}
    </span>
  );
  const body = stacked ? (
    <>
      <span className="mt-0.5 self-start">{mark}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        {name}
        <span className="flex flex-wrap items-center gap-1">
          {word}
          {s.mock && <MockLabel />}
        </span>
      </span>
    </>
  ) : (
    <>
      {mark}
      <span className="min-w-0 flex-1">{name}</span>
      {s.mock && <MockLabel />}
      <span className="shrink-0">{word}</span>
    </>
  );
  const row = `flex min-h-11 gap-2 text-sm ${stacked ? 'items-start py-1.5' : 'items-center'}`;
  return (
    <li data-step={s.step} data-state={state}>
      {href ? (
        <Link to={href} className={`-mx-2 rounded-md px-2 hover:bg-stone-50 ${row}`}>
          {body}
          {!stacked && (
            <span className="text-stone-400" aria-hidden="true">
              ›
            </span>
          )}
        </Link>
      ) : (
        <div className={row}>{body}</div>
      )}
    </li>
  );
}

/**
 * The sixteen entries in five phases. Up to 1280 px wide (a phone, a phone on its side, a tablet): the five phases as
 * buttons, the current one open; tap one to see its steps. From 1280 px: every phase open, side by side, each step's
 * state under its name. Under it: the waiting-on sentence with its one action, the time in this step, the work left as
 * a range and the spend against the cap.
 */
export function StepStrip({ p, now, hasPage }: { p: ProductionProgress; now: number; hasPage?: HasStepPage }) {
  const [open, setOpen] = useState<ProductionPhase>(p.phase);
  // Follow the production into its next phase, unless the owner is looking at another one.
  const [followed, setFollowed] = useState<ProductionPhase>(p.phase);
  if (followed !== p.phase) {
    setFollowed(p.phase);
    setOpen(p.phase);
  }
  const indexes = (phase: ProductionPhase) => PRODUCTION_STEPS.map((step, i) => [step, i] as const).filter(([step]) => p.steps.find((s) => s.step === step)?.phase === phase).map(([, i]) => i);
  const current = p.steps.find((s) => s.step === p.step);
  const inStep = sinceWords(current?.startedAt ?? p.timing.statusSince, now);
  // The waiting line already says how long; say it once.
  const showInStep = inStep !== null && inStep !== sinceWords(p.waitingOn.since, now);
  const left = leftWords(p.timing.left);
  const running = isRunning(p) && p.activity && p.activity.text !== p.waitingOn.reason ? p.activity.text : null;

  return (
    <section className="space-y-3 rounded-lg border border-stone-200 bg-white p-4" aria-label="Progress" data-step-strip>
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 text-sm font-semibold break-words text-stone-900">
          {PROGRESS_WORDS.phases[p.phase]} · {PROGRESS_WORDS.steps[p.step]}
        </h2>
        <div className="flex shrink-0 items-center gap-1.5">
          {p.flags.mock && <MockLabel />}
          <span className="text-sm font-semibold tabular-nums">{p.percent}%</span>
        </div>
      </div>

      {/* Up to 1280 px: the five phases as buttons, one open. */}
      <div className="xl:hidden">
        <div className="grid grid-cols-5 gap-1" role="group" aria-label="Phases">
          {PRODUCTION_PHASES.map((phase) => {
            const x = p.phases.find((y) => y.phase === phase)!;
            const selected = open === phase;
            return (
              <button
                key={phase}
                type="button"
                aria-pressed={selected}
                onClick={() => setOpen(phase)}
                className={`flex min-h-11 min-w-0 flex-col items-stretch justify-center gap-1 rounded-md px-1 text-[11px] font-medium sm:text-xs ${selected ? 'bg-stone-900 text-white' : 'bg-stone-50 text-stone-700'}`}
              >
                <span className="truncate text-center">{PROGRESS_WORDS.phases[phase]}</span>
                <span className={`block rounded-full ${STATUS_FILL[x.status]} ${phase === p.phase ? 'h-2' : 'h-1'}`} />
              </button>
            );
          })}
        </div>
        <ul className="mt-2" aria-label={`${PROGRESS_WORDS.phases[open]} steps`}>
          {indexes(open).map((i) => (
            <StepRow key={i} p={p} index={i} hasPage={hasPage} />
          ))}
        </ul>
      </div>

      {/* From 1280 px: every phase open, side by side. */}
      <div className="hidden gap-4 xl:grid xl:grid-cols-5">
        {PRODUCTION_PHASES.map((phase) => {
          const x = p.phases.find((y) => y.phase === phase)!;
          return (
            <div key={phase} className="min-w-0">
              <h3 className={`mb-1 text-xs font-semibold tracking-wide uppercase ${phase === p.phase ? 'text-stone-900' : 'text-stone-500'}`}>{PROGRESS_WORDS.phases[phase]}</h3>
              <span className={`mb-1 block rounded-full ${STATUS_FILL[x.status]} ${phase === p.phase ? 'h-2' : 'h-1'}`} />
              <ul>
                {indexes(phase).map((i) => (
                  <StepRow key={i} p={p} index={i} hasPage={hasPage} stacked />
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      <div className="space-y-2 border-t border-stone-100 pt-3">
        <WaitingLine p={p} now={now} />
        {running && <p className="text-xs break-words text-stone-600">{running}</p>}
        {p.waitingOn.detail && <p className="text-xs break-words text-stone-600">{p.waitingOn.detail}</p>}
        <ActionButton p={p} skipOwnPage />
        <div className="space-y-1 text-xs text-stone-600">
          {showInStep && <p className="tabular-nums">In this step {inStep}</p>}
          {left && <p>{left}</p>}
          <SpendText cost={p.cost} />
        </div>
      </div>
    </section>
  );
}
