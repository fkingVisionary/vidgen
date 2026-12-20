import { framing, motion } from './studio-treatment.ts';
import { episodeCamera, episodeStructures, splitBoardSeconds, type BoardEpisode, type StudioBoard } from '@docengine/core';
import { useId, useRef, useState } from 'react';
import { styleLabels } from './studio-board-art.tsx';
import { scriptStats } from '../../studio-episode-tracks.ts';
import './studio-episode-plan.css';

type Props = { plan: BoardEpisode; onChange: (next: BoardEpisode) => void };
type Part = BoardEpisode['parts'][number];
const floor = 10;
const maximum = (plan: BoardEpisode) => plan.minutes * 60 - (plan.parts.length - 1) * floor;

function stamp(seconds: number) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
}

function cameraLabel(part: Part) {
  const camera = episodeCamera(part);
  return camera ? ' · ' + framing[camera.shot] + ' · ' + motion[camera.motion] : '';
}

function outline(plan: BoardEpisode) {
  let start = 0;
  return plan.parts.map((part, i) => {
    const label = {
      single: 'Story', anthology: 'Story ' + (i + 1), chapters: 'Chapter ' + (i + 1), countdown: 'Rank ' + (plan.parts.length - i),
    }[plan.structure];
    const time = stamp(start) + '–' + stamp(start + part.seconds);
    start += part.seconds;
    return { part, label, time };
  });
}

/** Reserve the minimum, then divide the spare seconds in proportion to the other parts' spare time.
 * Round at cumulative boundaries so rounding can never add or lose a second. */
export function retimePart(plan: BoardEpisode, index: number, seconds: number): BoardEpisode {
  if (!plan.parts[index] || plan.parts.length < 2 || !Number.isInteger(seconds) ||
    seconds < floor || seconds > maximum(plan) || seconds === plan.parts[index]!.seconds) return plan;
  const toShare = maximum(plan) - seconds;
  const spare = maximum(plan) - plan.parts[index]!.seconds;
  let weight = 0, assigned = 0;
  const parts = plan.parts.map((part, i) => {
    if (i === index) return { ...part, seconds };
    weight += spare ? part.seconds - floor : 1;
    const boundary = Math.round(weight * toShare / (spare || plan.parts.length - 1));
    const share = boundary - assigned;
    assigned = boundary;
    return { ...part, seconds: floor + share };
  });
  return { ...plan, parts };
}

export function movePart(plan: BoardEpisode, from: number, to: number): BoardEpisode {
  if (!plan.parts[from] || !plan.parts[to] || from === to) return plan;
  const parts = [...plan.parts];
  parts.splice(to, 0, ...parts.splice(from, 1));
  return { ...plan, parts };
}

function Duration({ plan, onChange, index, label }: Props & { index: number; label: string }) {
  const seconds = plan.parts[index]!.seconds;
  const max = maximum(plan);
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  // Changing 120 to 150 passes through 15. Keep the original weighting throughout the edit.
  const base = useRef<BoardEpisode | null>(null);
  const invalid = draft !== null && (!/^\d+$/.test(draft) || Number(draft) < floor || Number(draft) > max);
  if (plan.parts.length === 1 || max === floor) return null;

  return <div className="ep-duration">
    <label htmlFor={id}>{label} duration in seconds</label>
    <div>
      <button type="button" aria-label="Subtract up to 10 seconds" disabled={seconds === floor}
        onClick={() => onChange(retimePart(plan, index, Math.max(floor, seconds - 10)))}>−10s</button>
      <input id={id} type="number" inputMode="numeric" step={1} min={floor} max={max} value={draft ?? seconds}
        aria-invalid={invalid} aria-describedby={id + '-note'}
        onFocus={e => { base.current = plan; e.target.select(); }}
        onBlur={() => { base.current = null; setDraft(null); }}
        onChange={e => {
          const raw = e.target.value;
          setDraft(raw);
          const next = Number(raw);
          if (/^\d+$/.test(raw) && next >= floor && next <= max && next !== seconds)
            onChange(retimePart(base.current ?? plan, index, next));
        }}/>
      <button type="button" aria-label="Add up to 10 seconds" disabled={seconds === max}
        onClick={() => onChange(retimePart(plan, index, Math.min(max, seconds + 10)))}>+10s</button>
    </div>
    <small id={id + '-note'} aria-live="polite" data-invalid={invalid}>
      {invalid ? 'Enter ' + floor + '–' + max + ' whole seconds. Keeping ' + seconds + 's for now.'
        : 'The other parts adjust automatically. Each keeps at least 10 seconds.'}
    </small>
  </div>;
}

export function EpisodePlanEditor({ plan, onChange, speed = 'natural', write }: Props & {
  speed?: StudioBoard['speed']; write?: (index: number) => void;
}) {
  const { parts, minutes } = plan;
  const [selection, select] = useState<number | null>(0);
  const active = selection === null ? null : Math.min(selection, parts.length - 1);
  const current = useRef<HTMLButtonElement>(null);
  const multiple = parts.length > 1;
  const even = splitBoardSeconds(minutes * 60, parts.length);
  const stats = parts.map(part => scriptStats(part, speed));
  const totalWords = stats.reduce((sum, row) => sum + row.targetWords, 0);

  function edit(i: number, patch: Partial<Pick<Part, 'title' | 'synopsis'>>) {
    onChange({ ...plan, parts: parts.map((part, n) => n === i ? { ...part, ...patch } : part) });
  }
  function move(i: number, to: number) {
    onChange(movePart(plan, i, to));
    select(to);
    requestAnimationFrame(() => current.current?.focus());
  }

  return <section className="ep-plan" aria-label="Running order">
    <div className="ep-heading">
      <h3>Running order</h3>
      {multiple && <button type="button" disabled={parts.every((part, i) => part.seconds === even[i])}
        onClick={() => onChange({ ...plan, parts: parts.map((part, i) => ({ ...part, seconds: even[i]! })) })}>
        Split evenly
      </button>}
    </div>
    <div className="ep-meter" aria-hidden="true">
      {parts.map((part, i) => <span key={i} data-active={i === active} style={{ flexGrow: part.seconds }}/>)}
    </div>
    <small>{minutes} min · About {totalWords.toLocaleString('en-AU')} words at the selected reading pace.</small>
    <ol>
      {outline(plan).map(({ part, label, time }, i) => <li key={i}>
        <button type="button" className="ep-row" aria-expanded={active === i} ref={active === i ? current : null}
          onClick={() => {
            select(active === i ? null : i);
            requestAnimationFrame(() => current.current?.scrollIntoView({ block: 'nearest' }));
          }}>
          <span>{label} · {time}{stats[i]!.overSeconds ? ' · Check pace' : stats[i]!.words ? ' · Scripted' : ''}</span>
          <strong>{part.title.trim() || 'Add a title'}</strong>
        </button>
        {active === i && <div className="ep-edit">
          <div className="ep-heading">
            <small aria-live="polite">{stamp(part.seconds)} · About {stats[i]!.targetWords.toLocaleString('en-AU')} spoken words</small>
            {multiple && <div className="ep-move">
              <button type="button" disabled={i === 0} onClick={() => move(i, i - 1)}>Move earlier</button>
              <button type="button" disabled={i === parts.length - 1} onClick={() => move(i, i + 1)}>Move later</button>
            </div>}
          </div>
          <label className="sd-label">{label} title
            <input maxLength={80} value={part.title} aria-required="true" onChange={e => edit(i, { title: e.target.value })}/>
          </label>
          <label className="sd-label">{label} synopsis
            <textarea maxLength={500} value={part.synopsis} rows={3} placeholder="Optional. What happens and why does it matter?"
              onChange={e => edit(i, { synopsis: e.target.value })}/>
          </label>
          <Duration key={minutes + '-' + parts.length} plan={plan} index={i} label={label} onChange={onChange}/>
          {write && <button type="button" className="sd-action" onClick={() => write(i)}>
            {stats[i]!.words ? 'Edit' : 'Write'} {label.toLowerCase()} script
          </button>}
        </div>}
      </li>)}
    </ol>
  </section>;
}

export function EpisodeSummary({ plan, speed = 'natural' }: { plan: BoardEpisode; speed?: StudioBoard['speed'] }) {
  const stats = plan.parts.map(part => scriptStats(part, speed));
  return <section className="ep-summary" aria-label="Episode running order">
    <h3>{episodeStructures[plan.structure]} · {plan.minutes} min</h3>
    <ol>
      {outline(plan).map(({ part, label, time }, i) => <li key={i}>
        <details>
          <summary className="ep-row">
            <span>{label} · {time}{stats[i]!.overSeconds ? ' · Check pace' : stats[i]!.words ? ' · Scripted' : ''}</span>
            <strong>{part.title.trim() || 'Untitled'}</strong>
          </summary>
          <p>{part.synopsis.trim() || 'No synopsis added.'}</p>
          <p className="es-part">{stats[i]!.wpm} words/min
            {part.style && ' · ' + styleLabels[part.style]}
            {cameraLabel(part)}
            {part.host !== undefined && (part.host ? ' · Show host' : ' · Hide host')}
            {!!stats[i]!.words && ' · ' + stamp(stats[i]!.readSeconds) + ' read'}
            {!!stats[i]!.overSeconds && ' · ' + stamp(stats[i]!.overSeconds) + ' over'}
          </p>
          {part.narration?.trim() && <p className="es-text" tabIndex={0}>{part.narration}</p>}
        </details>
      </li>)}
    </ol>
  </section>;
}
