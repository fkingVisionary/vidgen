import type { EpisodeReadinessView, EpisodeTopicIdeasView } from '@docengine/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { topicIdeasApi } from '../../api.ts';
import { SHEET_WORDS, chosenIdea, freshCostWords, ideaOption, ideasRow } from '../../episode-plan.ts';

/**
 * The topic ideas under "What's it about?" (TOPICS-1): a dropdown of the channel's unused topic ideas ("Pick a topic…");
 * choosing one fills the topic field, which stays editable, and nothing starts until Find stories. Beside it, "Fresh
 * ideas" (a new set made now, its cost said when the price table gives it). While the first set is made it says so;
 * when none could be made it says so, and the rest of the sheet works as before. A channel with an era policy (ERA-1)
 * shows each idea's era span beside it ("· 2010s"), so the spread of modern and historic ideas is plain at a glance.
 */
export function TopicIdeas({ slug, ideas, topic, onPick }: { slug: string; ideas: EpisodeTopicIdeasView; topic: string; onPick: (topic: string) => void }) {
  const qc = useQueryClient();
  const fresh = useMutation({
    mutationFn: () => topicIdeasApi.fresh(slug),
    onSuccess: (made) => {
      // The new set at once; readiness is read again for the rest (when it was made, its cost).
      qc.setQueryData<EpisodeReadinessView>(['readiness', slug], (r) => (r ? { ...r, topicIdeas: { ...r.topicIdeas, topics: made.topics, mock: made.mock, making: false, failed: false, ...(made.eras ? { eras: made.eras } : {}) } } : r));
      void qc.invalidateQueries({ queryKey: ['readiness', slug] });
    },
  });
  const row = ideasRow(ideas, { freshPending: fresh.isPending, freshFailed: fresh.isError });
  const cost = freshCostWords(ideas.costUsd, ideas.mock);
  const chosen = chosenIdea(ideas.topics, topic);
  const failedLine = (cls: string) => (
    <p role="alert" className={`text-sm leading-snug break-words text-amber-800 ${cls}`} data-ideas-failed>
      {SHEET_WORDS.ideasFailed}
    </p>
  );

  return (
    <div className="space-y-1.5" data-topic-ideas>
      {(row.list || row.making || row.fresh !== 'hidden') && (
        <div className="flex items-center gap-2">
          {row.list && (
            <div className="relative min-w-0 flex-1">
              <label htmlFor="sheet-topic-ideas" className="sr-only">
                {SHEET_WORDS.topicIdeas}
              </label>
              <select
                id="sheet-topic-ideas"
                className={`min-h-11 w-full min-w-0 appearance-none truncate rounded-lg border border-stone-300 bg-white py-2 pr-9 pl-3 text-base focus:border-stone-900 focus:outline-none ${chosen ? 'text-stone-900' : 'text-stone-500'}`}
                value={chosen}
                onChange={(e) => {
                  if (e.target.value) onPick(e.target.value);
                }}
                data-topic-select
              >
                <option value="" disabled>
                  {SHEET_WORDS.pickTopic}
                </option>
                {ideas.topics.map((t) => (
                  <option key={t} value={t} className="text-stone-900">
                    {ideaOption(t, ideas.eras)}
                  </option>
                ))}
              </select>
              <svg viewBox="0 0 20 20" className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-stone-500" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
                <path d="M5 8l5 5 5-5" />
              </svg>
            </div>
          )}
          {row.making && (
            <p className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-sm text-stone-600" role="status" data-ideas-making>
              <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-stone-300 border-t-stone-600" aria-hidden="true" />
              {SHEET_WORDS.gettingIdeas}
            </p>
          )}
          {/* None to pick: why, beside the link that tries again. */}
          {!row.list && !row.making && (row.failed ? failedLine('min-w-0 flex-1') : <span className="flex-1" />)}
          {row.fresh !== 'hidden' && (
            <button
              type="button"
              className="inline-flex min-h-11 shrink-0 flex-col items-end justify-center px-1 text-right text-sm leading-tight text-stone-700 disabled:text-stone-400"
              disabled={row.fresh === 'busy'}
              onClick={() => fresh.mutate()}
              data-fresh-ideas
            >
              <span className="underline">{row.fresh === 'busy' ? SHEET_WORDS.gettingFresh : SHEET_WORDS.freshIdeas}</span>
              {cost && row.fresh === 'offered' && <span className="text-xs text-stone-500 no-underline">{cost}</span>}
            </button>
          )}
        </div>
      )}
      {/* A failed "Fresh ideas" with ideas still to pick: said under the row, and the list kept. */}
      {row.failed && row.list && failedLine('')}
    </div>
  );
}
