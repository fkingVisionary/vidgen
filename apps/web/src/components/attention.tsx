import type { AttentionCard, AttentionGroup, InboxView } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { attentionApi } from '../api.ts';
import { callFailedWords, cardOffer, emptyWords, groupCards, waitedWords } from '../attention-plan.ts';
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

/** The card's one action: a link to where it is decided, or the call (Retry) with its price and the quieter link beside it. */
function CardButton({ card }: { card: AttentionCard }) {
  const offer = cardOffer(card);
  const qc = useQueryClient();
  const call = useMutation({
    mutationFn: (post: string) => attentionApi.call(post),
    onSuccess: () => {
      for (const key of ['inbox', 'productions', 'projects', 'project']) void qc.invalidateQueries({ queryKey: [key] });
    },
  });
  if (offer.mode === 'link') {
    return (
      <Link to={offer.link.to} className={buttonClass} data-action={card.actions[0]?.key}>
        {offer.link.label}
      </Link>
    );
  }
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={buttonClass} disabled={call.isPending || call.isSuccess} onClick={() => call.mutate(offer.post)} data-action={card.actions[0]?.key} data-post={offer.post}>
          {offer.label}
        </button>
        {offer.also && (
          <Link to={offer.also.to} className={quietClass}>
            {offer.also.label}
          </Link>
        )}
      </div>
      {offer.price && <p className="text-xs text-stone-600 tabular-nums">{offer.price}</p>}
      {call.isError && <p className="text-xs break-words text-red-700">{callFailedWords(call.error.message)}</p>}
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
      {card.detail && <p className="line-clamp-3 text-xs break-words text-stone-700">{card.detail}</p>}
      <div className="pt-1">
        <CardButton card={card} />
      </div>
    </article>
  );
}

/** The queue: its groups, or the empty queue's one sentence (with what is running). */
export function AttentionQueue({ inbox, now }: { inbox: Pick<InboxView, 'cards' | 'attention'>; now: number }) {
  const groups = groupCards(inbox.cards ?? []);
  if (groups.length === 0) {
    return (
      <p className="rounded-lg border border-stone-200 bg-white p-4 text-sm text-stone-800" data-attention-empty>
        {emptyWords(inbox.attention ?? { running: 0 })}
      </p>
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
