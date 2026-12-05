import type { EpisodeStoryLineView, EpisodeSummaryView, JourneyTone, LaneStepState } from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { cardNeeds, runMoneyWords, storyCells } from '../../episode-plan.ts';
import { usd } from '../../making-plan.ts';
import { AboutLocal, JourneyChip, JourneyMini, MockLabel } from '../progress.tsx';
import { ChannelMark } from './ChannelMark.tsx';
import { ChannelNote } from './EpisodeProgress.tsx';

const NOW_TEXT: Record<JourneyTone, string> = { NOW: 'text-stone-900', YOU: 'text-amber-900', FAILED: 'text-red-800', DONE: 'text-emerald-900', WAITING: 'text-stone-700', ENDED: 'text-stone-600' };
const HATCH = 'bg-[repeating-linear-gradient(135deg,#d6d3d1_0_3px,#f5f5f4_3px_6px)]';
const CELL: Record<LaneStepState, string> = {
  DONE: 'h-1.5 bg-emerald-600',
  WORKING: 'h-2 bg-sky-500',
  JUDGE: 'h-2 bg-violet-500',
  WAIT: `h-1.5 ${HATCH}`,
  YOU: 'h-2 bg-amber-400',
  FAILED: 'h-2 bg-red-600',
  TODO: 'h-1.5 bg-stone-200',
};
const DOING_TEXT: Record<LaneStepState, string> = { DONE: 'text-emerald-800', WORKING: 'text-stone-600', JUDGE: 'text-violet-800', WAIT: 'text-stone-500', YOU: 'font-semibold text-amber-900', FAILED: 'font-semibold text-red-700', TODO: 'text-stone-500' };

/** The episode's newest picture, or its channel's mark while it has none (a file the storage lost shows the mark). */
function Picture({ url, name }: { url: string | null; name: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (url && broken !== url) return <img src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(url)} className="aspect-video w-24 shrink-0 rounded-md bg-stone-100 object-cover" />;
  return <ChannelMark name={name} size="lg" />;
}

/** Its stories nested under it once they are picked: "2 of 3 stories drawn", then a line each with its seven cells and what is happening to it. */
function Stories({ line, stories }: { line: string | null; stories: readonly EpisodeStoryLineView[] }) {
  return (
    <div className="space-y-1.5" data-stories-line={line ?? ''}>
      {line && <p className="text-xs font-semibold text-stone-700">{line}</p>}
      <ul className="space-y-1.5" aria-label="Stories">
        {stories.map((s) => (
          <li key={s.n} className="text-sm" data-story={s.n} data-state={s.state}>
            <div className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-3">
              <span className="truncate text-stone-800">
                <span className="text-stone-500 tabular-nums">{s.n}</span> {s.title}
              </span>
              <span className="grid items-center gap-[3px]" style={{ gridTemplateColumns: `repeat(${s.total}, minmax(0, 1fr))` }} aria-hidden="true">
                {storyCells(s).map((c, i) => (
                  <span key={i} className={`block rounded-full ${CELL[c]}`} />
                ))}
              </span>
            </div>
            <p className={`text-xs leading-snug break-words ${DOING_TEXT[s.state]}`}>
              {s.doing}
              <span className="sr-only">
                , {s.done} of {s.total} steps done
              </span>
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** How many things on this episode wait for the owner, as a badge. */
function NeedsYouBadge({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap text-amber-950" data-needs-you-badge={n}>
      Needs you{n > 1 ? ` · ${n}` : ''}
    </span>
  );
}

/**
 * One open episode on Making and Home (06, V4): its title (the theme, else the owner's topic), what it is, a needs-you
 * badge (else its chip), its newest picture or the channel's mark, the six steps, the one "now" sentence the page
 * also says, what waits for the owner, its stories nested under it ("2 of 3 stories drawn", a line each) and its spend
 * against its cap. Tap anywhere to open its page.
 */
export function EpisodeCard({ e, showChannel = true }: { e: EpisodeSummaryView; showChannel?: boolean }) {
  const j = e.journey;
  const p = e.progress;
  const needs = cardNeeds(p.needsYou);
  const money = runMoneyWords(e.cost);
  return (
    <article className="relative flex min-w-0 flex-col gap-2.5 rounded-lg border border-stone-200 bg-white px-3.5 py-3 shadow-sm hover:border-stone-300" data-episode={e.id} data-tone={p.now.tone}>
      <div className="flex items-start gap-3">
        <Picture url={e.frameUrl} name={e.channel.name} />
        <div className="min-w-0 flex-1">
          <h3 className="min-w-0 text-base leading-snug font-semibold break-words">
            <Link to={e.href} className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-stone-900">
              {e.title}
            </Link>
          </h3>
          <p className="text-xs text-stone-500">{[showChannel ? e.channel.name : null, j.what].filter(Boolean).join(' · ')}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {e.mock && <MockLabel />}
            {p.needsYou.length > 0 ? <NeedsYouBadge n={p.needsYou.length} /> : <JourneyChip j={j} />}
          </div>
        </div>
      </div>
      <JourneyMini j={j} />
      <p className={`text-sm leading-snug break-words ${NOW_TEXT[p.now.tone]}`} data-now>
        {p.now.sentence}
      </p>
      <ChannelNote note={p.channelNote} compact />
      {needs.lines.length > 0 && (
        <ul className="space-y-0.5 text-xs leading-snug text-amber-900" aria-label="Needs you">
          {needs.lines.map((line, i) => (
            <li key={i} className="break-words">
              {line}
            </li>
          ))}
          {needs.more > 0 && <li>and {needs.more} more</li>}
        </ul>
      )}
      {p.stories.length > 0 && <Stories line={p.storiesLine} stories={p.stories} />}
      <p className="text-xs text-stone-500 tabular-nums">
        <span className={e.cost.over ? 'font-semibold text-red-700' : ''}>
          {usd(e.cost.spentUsd)} of {usd(e.cost.capUsd ?? 0)}
          {e.cost.over ? ', over' : ''}
        </span>
        <AboutLocal usd={e.cost.spentUsd} ofUsd={e.cost.capUsd} lead=" · " className="" />
      </p>
      {money && (
        <p className="-mt-1 text-xs break-words text-stone-500 tabular-nums" data-card-money>
          {money}
        </p>
      )}
    </article>
  );
}
