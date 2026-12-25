import type { EpisodeOpenHoldView, EpisodePickView, OwnerHoldChoice } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { episodesApi } from '../../api.ts';
import { SHEET_WORDS, choiceCost, dollars, pickLabel, placeYear, plainRefusal } from '../../episode-plan.ts';
import { withLocal } from '../../format.ts';
import { detailLines } from '../../judge-plan.ts';

/**
 * The New video sheet's parts (02): the bottom bar (what is asked, what it costs at most, the publishing account and
 * the one button), a story as a hook card to pick, and a hold in the owner's words with its choices as buttons.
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
        <p className="flex flex-wrap items-center gap-x-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs leading-snug break-words text-amber-900" data-not-connected>
          <span className="min-w-0 flex-1">{SHEET_WORDS.notConnected}</span>
          <a href={connectHref} className="inline-flex min-h-11 min-w-11 items-center justify-center px-1 font-semibold underline">
            {SHEET_WORDS.connect}
          </a>
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm break-words text-red-700" data-bar-error>
          {error}
        </p>
      )}
      {note && !error && (
        <p className="text-xs break-words text-stone-600" data-bar-note>
          {note}
        </p>
      )}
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

/** A small spinner beside work in progress. */
export const Spinner = () => <span className="mt-1 size-4 shrink-0 animate-spin rounded-full border-2 border-sky-500 border-t-transparent" aria-hidden="true" />;

/**
 * One story to pick: where and when, over its hook. Picked: a thick border and its number in the told order, which a
 * screen reader says too ("picked 2nd"). One the owner named is in already, first, and marked so; it is not unpicked
 * here. Once the count is full the others cannot be picked, and say why (`full`).
 */
export function HookCard({ p, n, onToggle, full }: { p: EpisodePickView; n: number | null; onToggle?: () => void; full?: string | null }) {
  const on = n !== null;
  const blocked = !!full && !on;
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
        <span className="sr-only">
          {', '}
          {pickLabel('', n, p.pinned).replace(/^, /, '')}
          {blocked ? `. ${full}` : ''}
        </span>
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
  // aria-disabled, not disabled: a full list's other cards stay reachable and say why they cannot be picked.
  return (
    <button
      type="button"
      className={`${frame} hover:ring-stone-400 aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
      onClick={() => {
        if (!blocked) onToggle();
      }}
      aria-pressed={on}
      aria-disabled={blocked || undefined}
      data-pick={p.key}
      data-picked={on}
    >
      {body}
    </button>
  );
}

/**
 * The raw reason behind a hold, folded: for the curious, never the first thing the owner reads. A list of faults (the
 * server joins them with " · ") is shown as a list, one fault a line at a size read on a phone, and a scene's key is
 * said plainly ("Scene 4", never "SH004"): as one paragraph of small print it could not be read to decide by.
 */
export function Details({ text }: { text: string | null }) {
  if (!text) return null;
  const lines = detailLines(text);
  return (
    <details className="group text-xs text-stone-600" data-hold-details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center gap-1 font-medium text-stone-700 underline select-none">
        <svg viewBox="0 0 24 24" className="size-3.5 transition-transform group-open:rotate-90" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
        {SHEET_WORDS.details}
      </summary>
      {lines.length > 1 ? (
        <ul className="list-disc space-y-1.5 pb-1 pl-5 text-sm leading-snug break-words text-stone-800" data-detail-lines>
          {lines.map((line, n) => (
            <li key={`${n}-${line}`}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className="pb-1 break-words whitespace-pre-wrap">{lines[0] ?? text}</p>
      )}
    </details>
  );
}

/** What the card asks before it sends a choice: its own question (KI-968), else what the choice may spend. */
const confirmWords = (c: OwnerHoldChoice): string =>
  c.confirm ?? SHEET_WORDS.confirmSpend(c.label, withLocal(dollars(c.aboutUsd ?? 0), c.aboutUsd));

/**
 * A hold the owner answers: its sentence in the owner's words (one story's, or the hold's), the raw reason folded
 * under "Details", and its choices as buttons, each saying what it does to which story and, for a paid one, what it may
 * spend; a paid one, and one with a question of its own (KI-968: re-planning a story), asks once more before it is
 * sent. One answer at a time (a second tap sends nothing), and the
 * card stays answered until the page has read the episode again. A refused answer is said under them. A `note` is a
 * line under the sentence that the page adds (a budget hold's pointer to Change budget). KI-910, `watchHref`: a hold
 * about one story's render links to that story's video, so the owner can watch it before answering.
 */
export function HoldCard({
  episodeId,
  sentence,
  choices,
  details,
  title,
  note,
  watchHref,
}: {
  episodeId: string;
  sentence: string;
  choices: readonly OwnerHoldChoice[];
  details?: string | null;
  title?: string;
  note?: ReactNode;
  watchHref?: string | null;
}) {
  const qc = useQueryClient();
  const sending = useRef(false);
  const [asking, setAsking] = useState<OwnerHoldChoice | null>(null);
  const [answered, setAnswered] = useState(false);
  const answer = useMutation({
    mutationFn: (c: OwnerHoldChoice) => episodesApi.resume(episodeId, { action: c.action, ...(c.named !== undefined ? { named: c.named } : {}), ...(c.candidateKey !== undefined ? { candidateKey: c.candidateKey } : {}) }),
    onSuccess: async () => {
      setAnswered(true);
      await Promise.all([qc.invalidateQueries({ queryKey: ['episode', episodeId] }), qc.invalidateQueries({ queryKey: ['episodes'] }), qc.invalidateQueries({ queryKey: ['inbox'] })]);
    },
    onSettled: () => {
      sending.current = false;
    },
  });
  const send = (c: OwnerHoldChoice) => {
    if (sending.current || answered) return;
    sending.current = true;
    setAsking(null);
    answer.mutate(c);
  };
  const busy = answer.isPending || answered;
  const key = (c: OwnerHoldChoice) => `${c.action}-${c.named ?? ''}-${c.candidateKey ?? ''}`;
  return (
    <section className="space-y-2.5 rounded-xl border-2 border-amber-400 bg-amber-50 px-3.5 py-3" data-hold>
      {title && <p className="text-xs font-semibold tracking-wide text-amber-900 uppercase">{title}</p>}
      <p className="text-sm leading-snug break-words text-stone-900" data-hold-sentence>
        {sentence}
      </p>
      {note && <div data-hold-note>{note}</div>}
      {watchHref && (
        <Link to={watchHref} className="inline-flex min-h-11 items-center text-sm font-medium text-amber-950 underline underline-offset-2" data-hold-watch>
          {SHEET_WORDS.watchFirst}
        </Link>
      )}
      <Details text={details ?? null} />
      {choices.length > 0 && !asking && (
        <div className="flex flex-col gap-2">
          {choices.map((c, i) => {
            const cost = choiceCost(c.aboutUsd);
            return (
              <button
                key={key(c)}
                type="button"
                disabled={busy}
                onClick={() => (cost || c.confirm ? setAsking(c) : send(c))}
                className={`flex min-h-11 flex-col items-start rounded-lg px-3 py-2 text-left text-sm font-medium break-words disabled:opacity-50 ${i === 0 ? 'bg-stone-900 text-white hover:bg-stone-700' : 'bg-white text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50'}`}
                data-choice={c.action}
              >
                <span>{c.label}</span>
                {cost && <span className={`text-sm font-normal ${i === 0 ? 'text-stone-300' : 'text-stone-600'}`}>{cost}</span>}
              </button>
            );
          })}
        </div>
      )}
      {asking && (
        <div className="space-y-2 rounded-lg bg-white px-3 py-2.5 ring-1 ring-stone-300" role="group" aria-label={asking.label} data-confirm={asking.action}>
          <p className="text-sm break-words text-stone-900" data-confirm-words>
            {confirmWords(asking)}
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => send(asking)} className="min-h-11 flex-1 rounded-lg bg-stone-900 px-3 text-sm font-semibold text-white hover:bg-stone-700 disabled:opacity-50" data-confirm-yes>
              {SHEET_WORDS.confirmYes}
            </button>
            <button type="button" onClick={() => setAsking(null)} className="min-h-11 flex-1 rounded-lg bg-white px-3 text-sm font-medium text-stone-900 ring-1 ring-stone-300 hover:bg-stone-50">
              {SHEET_WORDS.confirmNo}
            </button>
          </div>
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

/** The open hold's own card (a hold not about one named story): its sentence, the page's note, its details and its choices. */
export function OpenHoldCard({ episodeId, hold, note }: { episodeId: string; hold: EpisodeOpenHoldView; note?: ReactNode }) {
  return <HoldCard episodeId={episodeId} sentence={hold.sentence} details={hold.details} choices={hold.choices} title="On hold" note={note} watchHref={hold.storyHref ?? null} />;
}

/** Work in progress the owner waits for, with nothing to answer: a spinner and its sentence ("Looking again for …"). */
export function WorkingCard({ sentence, note, waiting }: { sentence: string; note?: string | null; waiting?: string | null }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl bg-sky-50 px-3.5 py-3 ring-1 ring-sky-200" role="status" data-working={waiting ? 'waiting' : 'working'}>
      {waiting ? <span className="mt-[5px] size-2.5 shrink-0 rounded-full bg-stone-400 ring-4 ring-stone-200" aria-hidden="true" /> : <Spinner />}
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm leading-snug font-medium break-words text-sky-950">{sentence}</p>
        {waiting && <p className="text-xs break-words text-sky-900">{waiting}</p>}
        {note && <p className="text-xs break-words text-sky-900">{note}</p>}
      </div>
    </div>
  );
}
