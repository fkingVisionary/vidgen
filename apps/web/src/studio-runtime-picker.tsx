import { episodeStructures, type BoardEpisode } from '@docengine/core';
import { useState } from 'react';
import { countLabels, episodeFromBrief, maxParts, resizeEpisode, structureNotes, type Structure } from './studio-runtime.ts';
import './studio-runtime.css';

type Props = {
  plan?: BoardEpisode; alternates?: BoardEpisode[]; brief: string; standard?: number;
  choose: (plan?: BoardEpisode) => void;
};

const patterns = { single: [1], anthology: [1,1,1,1,1], chapters: [3,5,2], countdown: [1,2,3,4] };
const structures = Object.keys(episodeStructures) as Structure[];

export function RuntimePicker({ plan, alternates = [], brief, standard, choose }: Props) {
  const [reduceTo, reduce] = useState<number>();
  const minutes = plan?.minutes ?? 0;
  const first = plan ?? alternates[0];
  const lengths = [...new Set([0, standard ?? 2, 5, 10, 15, 30, 60])].sort((a, b) => a - b);
  const minimum = Math.ceil((first?.parts.length ?? 1) / 6);
  function length(next: number) {
    reduce(undefined);
    if (next === minutes) return;
    if (!next) choose();
    else choose(first ? resizeEpisode(first, next) : episodeFromBrief(brief, next, 'single'));
  }

  function structure(next: Structure) {
    if (next === plan?.structure) return;
    reduce(undefined);
    const saved = alternates.find(a => a.structure === next);
    const target = minutes || saved?.minutes || 30;
    choose(saved ? resizeEpisode(saved, Math.max(target, Math.ceil(saved.parts.length / 6)))
      : episodeFromBrief(brief, target, next));
  }

  function count(next: number) {
    if (!plan) return;
    if (next < plan.parts.length) { reduce(next); return; }
    reduce(undefined);
    choose(resizeEpisode(plan, minutes, next));
  }
  const noun = plan && countLabels[plan.structure];
  return <section className="sr-picker" aria-label="Video settings">
    <div className="sr-duration">
      <div className="sr-head"><h2>Video length</h2><span>{minutes ? minutes + ' min' : '30 sec'}</span></div>
      <div className="sr-lengths" role="group" aria-label="Video length">
        {lengths.map(m => <button key={m} type="button" aria-pressed={minutes === m} onClick={() => length(m)}
          disabled={m > 0 && m < minimum}>{m ? m + ' min' : '30 sec'}</button>)}
        <select aria-label="Custom length in minutes" value={minutes && !lengths.includes(minutes) ? minutes : ''}
          onChange={e => length(Number(e.target.value))}>
          <option value="" disabled>Other</option>
          {Array.from({ length: 121 - minimum }, (_, i) => minimum + i).map(m => <option key={m} value={m}>{m} min</option>)}
        </select>
      </div>
      <p>{!plan ? 'A 30-second sample. Pick a story format to start a full episode.' :
        standard === minutes ? 'Studio length · Instant sandbox quote available.' :
        'Custom length · Studio review required before a quote.'}
        {minimum > 1 && ' Allow at least 10 seconds per part.'}</p>
    </div>
    <div className="sr-format">
      <div className="sr-head"><h2>Story format</h2>
        {plan && plan.structure !== 'single' && <label className="sr-count">{noun} count
          <select aria-label={noun + ' count'} value={plan.parts.length} onChange={e => count(Number(e.target.value))}>
            {Array.from({ length: maxParts(minutes) - 1 }, (_, i) => <option key={i} value={i+2}>{i + 2}</option>)}
          </select>
        </label>}
      </div>
      <div className="sr-types" role="group" aria-label="Story format">
        {structures.map(key => <button key={key} type="button" aria-pressed={plan?.structure === key}
          onClick={() => structure(key)}>
          <span className="sr-bars" aria-hidden="true">{patterns[key].map((weight, i) => <i key={i} style={{flex: weight}}/>)}</span>
          {episodeStructures[key]}
        </button>)}
      </div>
      <p>{plan ? structureNotes[plan.structure] : 'New stories start at 30 minutes. You can choose any length from 1 to 120 minutes.'}</p>
      {plan && reduceTo !== undefined && <div className="sr-confirm" role="alert">
        <p>Remove the last {plan.parts.length - reduceTo} {plan.parts.length - reduceTo === 1 ? 'part' : 'parts'} and split the time evenly?</p>
        {plan.parts.slice(reduceTo).some(part => part.narration?.trim()) &&
          <p>This will delete the narration in those parts. Save a copy from Script first if you need it.</p>}
        <button type="button" className="sd-action" onClick={() => reduce(undefined)}>Keep all</button>
        <button type="button" className="sd-action sd-primary" onClick={() => { choose(resizeEpisode(plan, minutes, reduceTo)); reduce(undefined); }}>Remove and split</button>
      </div>}
    </div>
  </section>;
}
