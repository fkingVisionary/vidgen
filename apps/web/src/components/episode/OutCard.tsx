import type { EpisodeOutView } from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { WATCH_WORDS, dayWords, whenWords } from '../../episode-final-plan.ts';
import { usd } from '../../making-plan.ts';
import { ChannelMark } from './ChannelMark.tsx';

/** The thumbnail it went out with, or the channel's mark while there is none (or the file is gone). */
function Thumb({ url, name }: { url: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  if (url && !broken) return <img src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} className="aspect-video w-32 shrink-0 rounded-md bg-stone-100 object-cover" />;
  return (
    <span className="flex aspect-video w-32 shrink-0 items-center justify-center rounded-md bg-stone-100">
      <ChannelMark name={name} size="lg" />
    </span>
  );
}

/**
 * One episode on Making's Out tab (08): its thumbnail, title, channel and day, its length and how it went out, the
 * link to it on YouTube and its final cost against its cap. Listed only: moving or unscheduling one is not here.
 */
export function OutCard({ o }: { o: EpisodeOutView }) {
  const at = o.publishAt ?? o.uploadedAt;
  const ahead = o.publishAt !== null && new Date(o.publishAt).getTime() > Date.now();
  return (
    <article className="space-y-3 rounded-xl border border-stone-200 bg-white px-3.5 py-3 shadow-sm" data-out-episode={o.episodeId} data-out-status={o.status}>
      <div className="flex items-start gap-3">
        <Thumb url={o.thumbnailUrl} name={o.channel.name} />
        <div className="min-w-0 space-y-0.5">
          <h3 className="text-base leading-snug font-semibold break-words text-stone-900">
            <Link to={o.href} className="hover:underline">
              {o.title}
            </Link>
          </h3>
          <p className="flex items-start gap-1.5 text-sm text-stone-600">
            <ChannelMark name={o.channel.name} />
            <span className="min-w-0 break-words">
              {o.channel.name}
              {at ? ` · ${dayWords(at)}` : ''}
            </span>
          </p>
          <p className="text-sm text-stone-700">{ahead ? `${o.line} · public on ${whenWords(o.publishAt!)}` : o.line}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-stone-100 pt-2">
        {o.url ? (
          <a href={o.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-stone-900 underline" data-youtube-link>
            {WATCH_WORDS.openOnYouTube}
            <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
            </svg>
          </a>
        ) : (
          // Not on YouTube yet: the line above already says where it is.
          <span />
        )}
        <Link to={o.href} className="inline-flex min-h-11 items-center text-sm text-stone-500 tabular-nums hover:underline" data-out-cost>
          <span className={o.cost.over ? 'font-semibold text-red-700' : ''}>
            {usd(o.cost.spentUsd)} of {usd(o.cost.capUsd ?? 0)}
          </span>
          <span className="ml-1">›</span>
        </Link>
      </div>
    </article>
  );
}

/** "Next <channel> episode": a channel whose episode is out and none is being made, to the New video sheet. */
export function NextEpisodeCard({ channel }: { channel: { slug: string; name: string } }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-stone-200 bg-white px-3.5 py-3" data-next-episode={channel.slug}>
      <ChannelMark name={channel.name} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold break-words text-stone-900">{WATCH_WORDS.nextEpisode(channel.name)}</p>
        <p className="text-sm text-stone-600">{WATCH_WORDS.nextEpisodeNote}</p>
      </div>
      <Link to={`/new?channel=${encodeURIComponent(channel.slug)}`} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-stone-900 px-4 text-sm font-semibold text-white hover:bg-stone-700">
        <span aria-hidden="true">+</span> {WATCH_WORDS.newEpisode}
      </Link>
    </div>
  );
}
