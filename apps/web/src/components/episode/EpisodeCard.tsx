import type { EpisodeSummaryView, JourneyLane, JourneyState, JourneyTone } from '@docengine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { usd } from '../../making-plan.ts';
import { AboutLocal, JourneyChip, JourneyMini, MockLabel } from '../progress.tsx';
import { ChannelMark } from './ChannelMark.tsx';

const NOW_TEXT: Record<JourneyTone, string> = { NOW: 'text-stone-900', YOU: 'text-amber-900', FAILED: 'text-red-800', DONE: 'text-emerald-900', WAITING: 'text-stone-700', ENDED: 'text-stone-600' };
const HATCH = 'bg-[repeating-linear-gradient(135deg,#d6d3d1_0_3px,#f5f5f4_3px_6px)]';
const BAR: Record<JourneyState, string> = {
  DONE: 'h-1.5 bg-emerald-600',
  NOW: 'h-2 bg-sky-500',
  YOU: 'h-2 bg-amber-400',
  FAILED: 'h-2 bg-red-600',
  WAITING: `h-1.5 ${HATCH}`,
  TODO: 'h-1.5 bg-stone-200',
};

/** The episode's newest picture, or its channel's mark while it has none (a file the storage lost shows the mark). */
function Picture({ url, name }: { url: string | null; name: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (url && broken !== url) return <img src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(url)} className="aspect-video w-24 shrink-0 rounded-md bg-stone-100 object-cover" />;
  return <ChannelMark name={name} size="lg" />;
}

/** Its stories, a short line each, under the timeline (once they are picked). */
function Lanes({ lanes }: { lanes: readonly JourneyLane[] }) {
  return (
    <ul className="space-y-1.5" aria-label="Stories">
      {lanes.map((l) => (
        <li key={`${l.n}-${l.projectId ?? 'slot'}`} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-3 text-sm" aria-label={`${l.n} ${l.title}: ${l.word}`}>
          <span className="truncate text-stone-700">
            {l.n} {l.title}
          </span>
          <span className="grid grid-cols-6 items-center gap-[3px]" aria-hidden="true">
            {l.cells.map((c) => (
              <span key={c.step} className={`block rounded-full ${BAR[c.state]}`} />
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One open episode on Making and Home (06): its title (the theme, else the owner's topic), what it is, its chip, its
 * newest picture or the channel's mark, the six steps, the one "now" sentence, a line per story once they are picked,
 * and its spend against its cap. Tap anywhere to open its page.
 */
export function EpisodeCard({ e, showChannel = true }: { e: EpisodeSummaryView; showChannel?: boolean }) {
  const j = e.journey;
  return (
    <article className="relative flex min-w-0 flex-col gap-2.5 rounded-lg border border-stone-200 bg-white px-3.5 py-3 shadow-sm hover:border-stone-300" data-episode={e.id} data-tone={j.now.tone}>
      <div className="flex items-start gap-3">
        <Picture url={e.frameUrl} name={e.channel.name} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 text-base leading-snug font-semibold break-words">
              <Link to={e.href} className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-stone-900">
                {e.title}
              </Link>
            </h3>
            <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
              {e.mock && <MockLabel />}
              <JourneyChip j={j} />
            </div>
          </div>
          <p className="text-xs text-stone-500">{[showChannel ? e.channel.name : null, j.what].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      <JourneyMini j={j} />
      <p className={`text-sm leading-snug break-words ${NOW_TEXT[j.now.tone]}`} data-now>
        {/* What the Director waits for, in plain words, while no hold is open (V5). */}
        {(!e.hold && e.waiting?.sentence) || j.now.sentence}
      </p>
      {e.hold && <p className="text-xs leading-snug break-words text-amber-900">{e.hold.sentence}</p>}
      {j.lanes.length > 0 && <Lanes lanes={j.lanes} />}
      <p className="text-xs text-stone-500 tabular-nums">
        <span className={e.cost.over ? 'font-semibold text-red-700' : ''}>
          {usd(e.cost.spentUsd)} of {usd(e.cost.capUsd ?? 0)}
          {e.cost.over ? ', over' : ''}
        </span>
        <AboutLocal usd={e.cost.spentUsd} ofUsd={e.cost.capUsd} lead=" · " className="" />
      </p>
    </article>
  );
}
