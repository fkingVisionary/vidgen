import { ATTENTION_WORDS, type AttentionCard, type AttentionGroup, type InboxView } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { attentionApi } from '../api.ts';
import { actionWords, callFailedWords, cardOffer, emptyQueue, groupCards, waitedWords } from '../attention-plan.ts';
import { MockLabel } from './progress.tsx';

/**
 * Home's "Needs you" queue: one card for everything waiting on the owner, under four headings (failed, stopped, passed
 * to you, your decisions), each saying what waits, why, for how long, and offering its one action. Every word comes
 * from the response (core's words, filled in by the server) or from attention-plan.ts.
 */

/** Each group's colour, at its edge and in its label: red for a failure, amber for a stop, violet for what was passed on. */
const GROUP_TONE: Record<AttentionGroup, { edge: string; label: string }> = {
  FAILED: { edge: 'border-l-red-600', label: 'text-red-800' },
  STOPPED: { edge: 'border-l-amber-500', label: 'text-amber-900' },
  ESCALATED: { edge: 'border-l-violet-600', label: 'text-violet-900' },
  DECISION: { edge: 'border-l-stone-800', label: 'text-stone-700' },
};

const buttonClass = 'inline-flex min-h-11 items-center rounded-md bg-stone-900 px-4 text-sm font-medium text-white hover:bg-stone-700 disabled:cursor-not-allowed disabled:opacity-50';
const quietClass = 'inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-stone-700 underline hover:bg-stone-100';

/**
 * The server's clock, moved on once a minute: the cards' "for 3 h" words are minute-grained, so the queue re-renders
 * once a minute (and when the tab comes back), not every second, and the lists beside it not at all.
 */
export function useMinuteNow(offsetMs: number): number {
  const [now, setNow] = useState(() => Date.now() + offsetMs);
  useEffect(() => {
    const tick = () => setNow(Date.now() + offsetMs);
    tick();
    const timer = setInterval(tick, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [offsetMs]);
  return now;
}

/**
 * The card's one action: a link to where it is decided (with the sentence why, when it stands where a call would pass
 * the cap), or the call (Retry), asked once with what it may spend and what the video has spent of its cap, with its
 * price and the quieter link beside it. A refused call is said in a plain sentence, announced.
 */
function CardButton({ card }: { card: AttentionCard }) {
  const offer = cardOffer(card);
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const yes = useRef<HTMLButtonElement>(null);
  const questionId = useId();
  const call = useMutation({
    mutationFn: (post: string) => attentionApi.call(post),
    onSuccess: () => {
      for (const key of ['inbox', 'productions', 'projects', 'project']) void qc.invalidateQueries({ queryKey: [key] });
    },
    onSettled: () => setAsking(false),
  });
  useEffect(() => {
    if (asking) yes.current?.focus();
  }, [asking]);
  if (offer.mode === 'link') {
    return (
      <div className="space-y-1">
        <Link to={offer.link.to} className={buttonClass} data-action={card.actions[0]?.key} aria-label={actionWords(offer.link.label, card)}>
          {offer.link.label}
        </Link>
        {offer.note && (
          <p className="text-xs break-words text-stone-700" data-action-note>
            {offer.note}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-1">
      {asking ? (
        <div role="group" aria-labelledby={questionId} className="space-y-2 rounded-md bg-stone-50 p-3 ring-1 ring-stone-300" data-confirm>
          <p id={questionId} className="text-sm break-words text-stone-900">
            {offer.confirm}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button ref={yes} type="button" className={buttonClass} disabled={call.isPending} onClick={() => call.mutate(offer.post)} data-action={card.actions[0]?.key} data-post={offer.post}>
              {ATTENTION_WORDS.retry.yes}
            </button>
            <button type="button" className={quietClass} onClick={() => setAsking(false)}>
              {ATTENTION_WORDS.retry.no}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={buttonClass} disabled={call.isPending || call.isSuccess} onClick={() => setAsking(true)} data-ask={card.actions[0]?.key} aria-label={actionWords(offer.label, card)}>
            {offer.label}
          </button>
          {offer.also && (
            <Link to={offer.also.to} className={quietClass} aria-label={actionWords(offer.also.label, card)}>
              {offer.also.label}
            </Link>
          )}
        </div>
      )}
      {/* The price under the button; while the question is open it says the same, so it is not repeated under it. */}
      {offer.price && !asking && <p className="text-sm text-stone-600 tabular-nums">{offer.price}</p>}
      <p role="alert" className="text-xs break-words text-red-700 empty:hidden" data-call-failed>
        {call.isError ? callFailedWords(call.error.message) : ''}
      </p>
    </div>
  );
}

export function AttentionCardView({ card, now }: { card: AttentionCard; now: number }) {
  const tone = GROUP_TONE[card.group];
  const waited = waitedWords(card.since, now);
  return (
    <article className={`flex min-w-0 flex-col gap-2 rounded-lg border border-l-4 border-stone-200 bg-white p-4 shadow-sm ${tone.edge}`} data-card={card.id} data-kind={card.kind}>
      <div className="flex items-start justify-between gap-3">
        <p className={`min-w-0 text-xs font-semibold tracking-wide break-words uppercase ${tone.label}`}>{card.label}</p>
        <div className="flex shrink-0 items-center gap-1.5">
          {card.mock && <MockLabel />}
          {waited && <span className="text-xs text-stone-600 tabular-nums">{waited}</span>}
        </div>
      </div>
      <div className="min-w-0">
        <h3 className="text-base leading-snug font-semibold break-words">
          {/* The title's touch area reaches 44px tall (over the label and the channel line, which do nothing) without moving them. */}
          <Link to={card.subject.href} className="relative text-stone-900 after:absolute after:inset-x-0 after:-inset-y-3 hover:underline">
            {card.subject.title}
          </Link>
        </h3>
        {card.channel && card.subject.type !== 'CHANNEL' && <p className="text-xs break-words text-stone-600">{card.channel.name}</p>}
      </div>
      <p className="text-sm leading-snug break-words text-stone-900">{card.sentence}</p>
      {/* The whole reason, at a size read on a phone: a clamp cut it in half with no way to open it. */}
      {card.detail && <p className="text-sm break-words text-stone-700">{card.detail}</p>}
      <div className="pt-1">
        <CardButton card={card} />
      </div>
    </article>
  );
}

/**
 * The queue: its groups, the empty queue's one sentence (with what is running), or, when the queue could not be read
 * this time, one plain line (the rest of Home stays). It keeps its own minute clock (`offsetMs`: the server's clock
 * against the browser's).
 */
export function AttentionQueue({ inbox, offsetMs }: { inbox: Pick<InboxView, 'cards' | 'attention'>; offsetMs: number }) {
  const now = useMinuteNow(offsetMs);
  if (inbox.attention?.unavailable) {
    return (
      <p className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900" role="status" data-attention-unavailable>
        {ATTENTION_WORDS.unavailable}
      </p>
    );
  }
  const groups = groupCards(inbox.cards ?? []);
  if (groups.length === 0) {
    const empty = emptyQueue(inbox.attention ?? { running: 0 });
    return (
      <div className="space-y-2 rounded-lg border border-stone-200 bg-white p-4 text-sm text-stone-800" data-attention-empty>
        {empty.episodes.map((e) => (
          <div key={e.id} className="space-y-1" data-attention-episode={e.id}>
            <p className="break-words">{e.text}</p>
            <Link to={e.link.to} className="inline-flex min-h-11 items-center font-medium text-stone-900 underline">
              {e.link.label}
            </Link>
          </div>
        ))}
        <p>{empty.text}</p>
      </div>
    );
  }
  return (
    <div className="space-y-5" data-attention>
      {groups.map((g) => (
        <section key={g.group} className="space-y-2" data-attention-group={g.group}>
          <h2 className="text-sm font-semibold tracking-wide text-stone-600 uppercase">
            {g.title} <span className="font-normal tabular-nums">({g.cards.length})</span>
          </h2>
          <div className="grid gap-3 lg:grid-cols-2">
            {g.cards.map((c) => (
              <AttentionCardView key={c.id} card={c} now={now} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
