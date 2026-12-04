import { PRODUCTION_PHASES, PRODUCTION_STEPS, PROGRESS_WORDS, type PhaseProgress, type ProductionPhase, type ProductionProgress, type StepShownState, type StepStatus, type WaitingOn } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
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

/** Spend against the cap: "over" when over, and whether anything holds it to the cap. */
export function SpendText({ cost, className = '' }: { cost: ProductionProgress['cost']; className?: string }) {
  const s = spendLine(cost);
  return (
    <p className={`text-xs text-stone-600 tabular-nums ${className}`}>
      <span className={s.over ? 'font-semibold text-red-700' : 'text-stone-800'}>{s.text}</span>
      {s.estimated && <span> (part estimated)</span>}
      {s.over && <span className="font-semibold text-red-700"> · over</span>}
      {s.enforcement && <span> · {s.enforcement}</span>}
      {s.capError && <span className="text-red-700"> · {s.capError}</span>}
    </p>
  );
}

const buttonClass = 'relative z-10 inline-flex min-h-11 items-center rounded-md bg-stone-900 px-4 text-sm font-medium text-white hover:bg-stone-700';

/** The one action: a link to the page (and anchor) where it is decided. Never a call. */
export function ActionButton({ p, onCard = false }: { p: ProductionProgress; onCard?: boolean }) {
  const a = onCard ? cardAction(p) : actionLink(p);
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
          <ActionButton p={p} onCard />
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

function StepRow({ p, index }: { p: ProductionProgress; index: number }) {
  const s = p.steps[index]!;
  const state = shownState(s, p);
  const href = stepHref(p, s);
  const body = (
    <>
      <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${SHOWN_MARK[state]}`} aria-hidden="true">
        {SHOWN_GLYPH[state]}
      </span>
      <span className={`min-w-0 flex-1 ${s.step === p.step ? 'font-semibold text-stone-900' : 'text-stone-800'}`}>{PROGRESS_WORDS.steps[s.step]}</span>
      {s.mock && <MockLabel />}
      <span className={`shrink-0 text-xs ${SHOWN_TONE[state]}`}>{PROGRESS_WORDS.stepStates[state]}</span>
    </>
  );
  return (
    <li data-step={s.step} data-state={state}>
      {href ? (
        <Link to={href} className="-mx-2 flex min-h-11 items-center gap-2 rounded-md px-2 text-sm hover:bg-stone-50">
          {body}
          <span className="text-stone-400" aria-hidden="true">
            ›
          </span>
        </Link>
      ) : (
        <div className="flex min-h-11 items-center gap-2 text-sm">{body}</div>
      )}
    </li>
  );
}

/**
 * The sixteen entries in five phases. On a phone: the five phases as buttons, the current one open; tap one to see its
 * steps. From 640 px wide: every phase open, side by side. Under it: the waiting-on sentence with its one action, the
 * time in this step, the work left as a range and the spend against the cap.
 */
export function StepStrip({ p, now }: { p: ProductionProgress; now: number }) {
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
  const left = leftWords(p.timing.left);
  const running = isRunning(p) && p.activity && p.activity.text !== p.waitingOn.reason ? p.activity.text : null;

  return (
    <section className="space-y-3 rounded-lg border border-stone-200 bg-white p-4" aria-label="Progress" data-step-strip>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-stone-900">
          {PROGRESS_WORDS.phases[p.phase]} · {PROGRESS_WORDS.steps[p.step]}
        </h2>
        <div className="flex items-center gap-1.5">
          {p.flags.mock && <MockLabel />}
          <span className="text-sm font-semibold tabular-nums">{p.percent}%</span>
        </div>
      </div>

      {/* Phone: the five phases as buttons. */}
      <div className="grid grid-cols-5 gap-1 sm:hidden" role="tablist" aria-label="Phases">
        {PRODUCTION_PHASES.map((phase) => {
          const x = p.phases.find((y) => y.phase === phase)!;
          const selected = open === phase;
          return (
            <button
              key={phase}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setOpen(phase)}
              className={`flex min-h-11 min-w-0 flex-col items-stretch justify-center gap-1 rounded-md px-1 text-[11px] font-medium ${selected ? 'bg-stone-900 text-white' : 'bg-stone-50 text-stone-700'}`}
            >
              <span className="truncate text-center">{PROGRESS_WORDS.phases[phase]}</span>
              <span className={`block rounded-full ${STATUS_FILL[x.status]} ${phase === p.phase ? 'h-2' : 'h-1'}`} />
            </button>
          );
        })}
      </div>
      <ul className="sm:hidden" role="tabpanel" aria-label={PROGRESS_WORDS.phases[open]}>
        {indexes(open).map((i) => (
          <StepRow key={i} p={p} index={i} />
        ))}
      </ul>

      {/* Wider: every phase open, side by side. */}
      <div className="hidden gap-4 sm:grid sm:grid-cols-5">
        {PRODUCTION_PHASES.map((phase) => {
          const x = p.phases.find((y) => y.phase === phase)!;
          return (
            <div key={phase} className="min-w-0">
              <div className="mb-1 flex items-center justify-between gap-1">
                <h3 className={`text-xs font-semibold tracking-wide uppercase ${phase === p.phase ? 'text-stone-900' : 'text-stone-500'}`}>{PROGRESS_WORDS.phases[phase]}</h3>
              </div>
              <span className={`mb-1 block rounded-full ${STATUS_FILL[x.status]} ${phase === p.phase ? 'h-2' : 'h-1'}`} />
              <ul>
                {indexes(phase).map((i) => (
                  <StepRow key={i} p={p} index={i} />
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
        <ActionButton p={p} />
        <div className="space-y-1 text-xs text-stone-600">
          {inStep && <p className="tabular-nums">In this step {inStep}</p>}
          {left && <p>{left}</p>}
          <SpendText cost={p.cost} />
        </div>
      </div>
    </section>
  );
}
