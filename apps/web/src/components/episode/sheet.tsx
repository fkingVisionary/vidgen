import type { EpisodeHoldChoice, EpisodeOpenHoldView, EpisodePickView } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { episodesApi } from '../../api.ts';
import { SHEET_WORDS, choiceLabel, placeYear, plainRefusal } from '../../episode-plan.ts';

/**
 * The New video sheet's parts (02): the bottom bar (what is asked, what it costs at most, the publishing account and
 * the one button), a story as a hook card to pick, and a hold with its sentence and its choices as buttons.
 */

/**
 * The bar at the bottom, above the tab bar: "3 stories · about 15–21 min · costs at most $66 (about A$96)", the
 * publishing account when it is not connected (step one only: pass null elsewhere), why the button cannot be pressed
 * yet or what was refused, and the button. Kept short, so the cards above it keep most of a phone's screen.
 */
export function SheetBar({
  what,
  cost,
  connection,
  connectHref,
  note,
  error,
  children,
}: {
  what: string;
  cost: string | null;
  connection?: { configured: boolean; connected: boolean } | null;
  connectHref?: string;
  note?: string | null;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="sticky bottom-[calc(3.5rem+1px+env(safe-area-inset-bottom))] z-10 -mx-4 mt-6 space-y-2 border-t border-stone-200 bg-white px-4 pt-2.5 pb-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)] md:bottom-0 md:mx-0 md:rounded-t-lg md:border-x" data-sheet-bar>
      <p className="text-sm leading-snug break-words text-stone-700 tabular-nums">
        <span className="text-[15px] font-semibold text-stone-900" data-bar-what>
          {what}
        </span>
        {cost && <span data-bar-cost> · {cost}</span>}
      </p>
      {connection && connectHref && connection.configured && !connection.connected && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs leading-snug break-words text-amber-900" data-not-connected>
          {SHEET_WORDS.notConnected}{' '}
          <a href={connectHref} className="font-medium underline">
            {SHEET_WORDS.connect}
          </a>
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm break-words text-red-700" data-bar-error>
          {error}
        </p>
      )}
      {note && !error && <p className="text-xs break-words text-stone-600">{note}</p>}
      {children}
    </div>
  );
}

/** A whole number stepped from `min` to `max`: a minus, the number, a plus (each button at least 44 px). */
export function Stepper({ value, min, max, label, onChange, name, unit }: { value: number; min: number; max: number; label: string; onChange: (n: number) => void; name: string; unit?: string }) {
  const btn = 'inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-white text-xl leading-none font-semibold text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50 disabled:cursor-not-allowed disabled:text-stone-300 disabled:ring-stone-200';
  return (
    <div className="flex items-center gap-3" role="group" aria-label={label} data-stepper={name}>
      <button type="button" className={btn} aria-label={`${label}: fewer`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))}>
        −
      </button>
      <output className="min-w-8 text-center text-xl font-semibold text-stone-900 tabular-nums" aria-live="polite" data-value>
        {value}
      </output>
      <button type="button" className={btn} aria-label={`${label}: more`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + 1))}>
        +
      </button>
      {unit && <span className="text-sm text-stone-600">{unit}</span>}
    </div>
  );
}

/** The bar's one button: big and black. */
export const bigButton = 'flex min-h-12 w-full items-center justify-center rounded-lg bg-stone-900 px-4 text-base font-semibold text-white hover:bg-stone-700 disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-600';

/**
 * One story to pick: where and when, over its hook. Picked: a thick border and its number in the told order. One the
 * owner named is in already, first, and marked so; it is not unpicked here.
 */
export function HookCard({ p, n, onToggle, disabled }: { p: EpisodePickView; n: number | null; onToggle?: () => void; disabled?: boolean }) {
  const on = n !== null;
  const body = (
    <>
      <span className={`flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-bold ${on ? 'bg-stone-900 text-white' : 'border-2 border-stone-300 bg-white'}`} aria-hidden="true">
        {on ? n : ''}
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-xs text-stone-500">{placeYear(p) || p.title}</span>
          {p.pinned && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">{SHEET_WORDS.youAsked}</span>}
        </span>
        <span className="block text-[15px] leading-snug font-medium break-words text-stone-900">{p.hook}</span>
        <span className="mt-0.5 block text-xs break-words text-stone-500">{p.title}</span>
      </span>
    </>
  );
  const frame = `flex w-full min-w-0 items-center gap-3 rounded-xl bg-white px-3.5 py-3 border-2 ${on ? 'border-stone-900' : 'border-transparent ring-1 ring-stone-200'}`;
  if (p.pinned || !onToggle) {
    return (
      <div className={frame} data-pick={p.key} data-picked={on} data-pinned={p.pinned}>
        {body}
      </div>
    );
  }
  return (
    <button type="button" className={`${frame} hover:ring-stone-400 disabled:opacity-50`} onClick={onToggle} aria-pressed={on} disabled={disabled && !on} data-pick={p.key} data-picked={on}>
      {body}
    </button>
  );
}

/**
 * A hold the owner answers: its sentence (one story's, or the hold's), and its choices as buttons, each sent as it
 * stands (resume accepts only what the hold offers). A refused answer is said under them.
 */
export function HoldCard({ episodeId, sentence, choices, title }: { episodeId: string; sentence: string; choices: readonly EpisodeHoldChoice[]; title?: string }) {
  const qc = useQueryClient();
  const answer = useMutation({
    mutationFn: (c: EpisodeHoldChoice) => episodesApi.resume(episodeId, { action: c.action, ...(c.named !== undefined ? { named: c.named } : {}), ...(c.candidateKey !== undefined ? { candidateKey: c.candidateKey } : {}) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['episode', episodeId] });
      void qc.invalidateQueries({ queryKey: ['episodes'] });
      void qc.invalidateQueries({ queryKey: ['inbox'] });
    },
  });
  return (
    <section className="space-y-2.5 rounded-xl border-2 border-amber-400 bg-amber-50 px-3.5 py-3" data-hold>
      {title && <p className="text-xs font-semibold tracking-wide text-amber-900 uppercase">{title}</p>}
      <p className="text-sm leading-snug break-words text-stone-900">{sentence}</p>
      {choices.length > 0 && (
        <div className="flex flex-col gap-2">
          {choices.map((c, i) => (
            <button
              key={`${c.action}-${c.named ?? ''}-${c.candidateKey ?? ''}`}
              type="button"
              disabled={answer.isPending}
              onClick={() => answer.mutate(c)}
              className={`min-h-11 rounded-lg px-3 py-2 text-left text-sm font-medium break-words disabled:opacity-50 ${i === 0 ? 'bg-stone-900 text-white hover:bg-stone-700' : 'bg-white text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50'}`}
              data-choice={c.action}
            >
              {choiceLabel(c)}
            </button>
          ))}
        </div>
      )}
      {answer.isError && (
        <p role="alert" className="text-sm break-words text-red-700">
          {plainRefusal(answer.error.message)}
        </p>
      )}
    </section>
  );
}

/** The open hold's own card (a hold not about one named story): its sentence and its choices. */
export function OpenHoldCard({ episodeId, hold }: { episodeId: string; hold: EpisodeOpenHoldView }) {
  return <HoldCard episodeId={episodeId} sentence={hold.sentence} choices={hold.choices} title="On hold" />;
}
