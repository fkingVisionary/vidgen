import { PRODUCTION_PHASES, PRODUCTION_STEPS, PROGRESS_WORDS, type PhaseProgress, type ProductionPhase, type ProductionProgress, type StepShownState, type StepStatus, type WaitingOn } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { aboutLocal, aboutLocalOf, localRateWords } from '../format.ts';
import { actionLink, cardAction, clockOffset, pollInterval, isFailure, isRunning, leftWords, nestedCount, phaseIndex, shownState, sinceWords, spendLine, stepHref, untilWords } from '../making-plan.ts';

/**
 * The progress model on screen: the card of the Making board and the step strip of the project page. Every word about
 * progress (step and phase names, who has it, the reason, the action's label, a step's state) comes from the response
 * or from core's PROGRESS_WORDS; this file only lays them out and ticks the clock.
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

export function MockLabel({ title = 'Made by mock providers: a placeholder, not real work' }: { title?: string }) {
  return (
    <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold tracking-wide text-amber-900" title={title}>
      MOCK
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

// ── The card ───────────────────────────────────────────────────────────────

/**
 * One production on the Making board. Tap anywhere to open it; the one button opens where its decision is made.
 *
 * An episode uses the same card: its `children` (one per story, then the frame) are listed under it with the same
 * phase bar and waiting line, and the count its current step carries ("2 of 3 stories") sits beside the step name.
 * Nothing here is specific to a film, so an episode needs no new component.
 */
export function ProductionCard({ p, now }: { p: ProductionProgress; now: number }) {
  const count = nestedCount(p);
  const running = isRunning(p) && p.activity && p.activity.text !== p.waitingOn.reason ? p.activity.text : null;
  return (
    <article className="relative flex min-w-0 flex-col gap-2 rounded-lg border border-stone-200 bg-white p-4 shadow-sm hover:border-stone-300" data-production={p.id} data-kind={p.kind}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 text-base leading-snug font-semibold break-words">
          <Link to={p.href} className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-stone-900">
            {p.title}
          </Link>
        </h3>
        <div className="flex shrink-0 items-center gap-1.5">
          {p.flags.mock && <MockLabel />}
          <span className="text-sm font-semibold text-stone-900 tabular-nums">{p.percent}%</span>
        </div>
      </div>
      <PhaseBar phases={p.phases} current={p.phase} />
      <p className="text-xs text-stone-500">
        {PROGRESS_WORDS.phases[p.phase]} · {PROGRESS_WORDS.steps[p.step]}
        {count && (
          <span>
            {' '}
            · {count.done} of {count.total} {count.unit}
          </span>
        )}
      </p>
      <WaitingLine p={p} now={now} />
      {running && <p className="text-xs break-words text-stone-600">{running}</p>}
      {p.waitingOn.detail && isFailure(p) && <p className="line-clamp-2 text-xs break-words text-red-800">{p.waitingOn.detail}</p>}
      <SpendText cost={p.cost} />
      {cardAction(p) && (
        <div className="pt-1">
          <ActionButton p={p} skipOwnPage />
        </div>
      )}
      {p.children && p.children.length > 0 && <NestedProductions items={p.children} now={now} />}
    </article>
  );
}

/** An episode's stories and frame, under its card: a line each. */
function NestedProductions({ items, now }: { items: ProductionProgress[]; now: number }) {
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
          <WaitingLine p={c} now={now} className="text-xs" />
        </li>
      ))}
    </ul>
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
