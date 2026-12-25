import { ATTENTION_WORDS, type ProjectDetailView } from '@docengine/core';
import { Link } from 'react-router';

/**
 * KI-976: the way back from a story's page (or the presenter's lines') to its episode, where the next step is listed.
 * Only the way back: a page's next step stays on its own card. Nothing for a film, nor while its episode is not known.
 */
export function BackToEpisode({ project: p }: { project: Pick<ProjectDetailView, 'episode'> }) {
  if (!p.episode) return null;
  return (
    <Link
      to={p.episode.href}
      className="mt-2 flex min-h-11 w-full items-center gap-2 rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium text-stone-900 hover:bg-stone-50"
      data-back-to-episode
    >
      <span aria-hidden="true">←</span>
      <span className="min-w-0 break-words">
        {ATTENTION_WORDS.actions.BACK_TO_EPISODE} <span className="font-normal text-stone-600">“{p.episode.title}”</span>
      </span>
    </Link>
  );
}
