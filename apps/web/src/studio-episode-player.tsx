import { boardEpisodeSchema, episodeStructures, type BoardEpisode, type StudioBoard, type StudioKit } from '@docengine/core';
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { BoardArt } from './studio-board-art.tsx';
import { cameraTransform } from './studio-board-player.tsx';
import { validColor } from './studio-wizard-data.ts';
import './studio-episode-player.css';

type PlayerProps = { board: StudioBoard; kit: StudioKit; compact?: boolean };
const Art = memo(BoardArt);
const names = { single: 'Story', anthology: 'Story', chapters: 'Chapter', countdown: 'Rank' };
const pad = (value: number) => String(value).padStart(2, '0');

export function outlineTime(at: number) {
  const hours = Math.floor(at / 3600);
  const minutes = Math.floor(at / 60) % 60;
  return (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(Math.floor(at) % 60);
}

export function outlineTimeline(episode: BoardEpisode) {
  let duration = 0;
  const parts = episode.parts.map((part, i) => {
    const start = duration;
    duration += part.seconds;
    const n = episode.structure === 'countdown' ? episode.parts.length - i : i + 1;
    const label = names[episode.structure] + (episode.structure === 'single' ? '' : ' ' + n);
    return { ...part, start, end: duration, label, title: part.title.trim() || label };
  });
  return { parts, duration };
}

type Timeline = ReturnType<typeof outlineTimeline>;

/** Half-open intervals put exact boundary seeks on the new part. Keep the last still at the end. */
export function outlinePosition({ parts, duration }: Timeline, seconds: number) {
  const at = Number.isFinite(seconds) ? Math.min(duration, Math.max(0, seconds)) : 0;
  const index = Math.max(0, parts.findLastIndex(part => part.start <= at));
  const part = parts[index]!;
  const progress = (at - part.start) / part.seconds;
  // Cycle the three representative illustrations across long parts without stretching one move for hours.
  const shots = Math.ceil(part.seconds / 40);
  const take = Math.min(shots - 1, Math.floor(progress * shots));
  return { at, part, index, scene: (index + take) % 3, offset: (progress * shots - take) * 10 };
}

type Epoch = { timestamp: number; at: number };

export function outlineElapsed(start: Epoch, now: number, rate: number, duration: number) {
  return Math.min(duration, start.at + Math.max(0, now - start.timestamp) * rate / 1000);
}

function Skip({ back = false }: { back?: boolean }) {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
    <path transform={back ? 'translate(20 0) scale(-1 1)' : undefined} d="M3 3l11 7-11 7zM14 3h2v14h-2z"/>
  </svg>;
}

function Outline({ board, kit, compact, episode }: PlayerProps & { episode: BoardEpisode }) {
  const timeline = useMemo(() => outlineTimeline(episode), [episode]);
  const { parts, duration } = timeline;
  const [seconds, setSeconds] = useState(0);
  const [rate, setRate] = useState(1);
  const [start, setStart] = useState<Epoch | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const { at, part, index, scene, offset } = outlinePosition(timeline, seconds);
  const shot = board.scenes[scene]!;
  const color = validColor(kit.color) ? kit.color : '#f7b773';
  const action = start ? 'Pause' : at === duration ? 'Replay' : 'Play';
  const clock = outlineTime(at) + ' / ' + outlineTime(duration);

  function seek(target: number, play = !!start) {
    setSeconds(target);
    setStart(play && target < duration ? { timestamp: performance.now(), at: target } : null);
  }

  useEffect(() => {
    if (!start) return;
    let frame = 0, last = 0;
    const draw = (now: number) => {
      if (now - last >= 40) {
        last = now;
        const next = outlineElapsed(start, now, rate, duration);
        setSeconds(next);
        if (next >= duration) { setStart(null); return; }
      }
      frame = requestAnimationFrame(draw);
    };
    const hide = () => { if (document.hidden) setStart(null); };
    document.addEventListener('visibilitychange', hide);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [start, rate, duration]);

  // Follow the playhead inside the chapter list without scrolling the customer's editor.
  useEffect(() => {
    const box = list.current;
    const row = box?.children[index] as HTMLElement | undefined;
    if (!box || !row) return;
    if (row.offsetTop < box.scrollTop || row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = row.offsetTop;
    }
  }, [index]);

  return <section aria-label="Episode outline" className="sbp sep" data-compact={!!compact}>
    <div className="sbp-label"><span>{episodeStructures[episode.structure]}</span><span>Silent outline</span></div>
    <div className="sbp-screen">
      <div className="sbp-frame" data-vertical={board.format !== 'youtube'}>
        <div className="sbp-camera" style={cameraTransform(shot, offset, scene)}>
          <Art style={board.style} scene={scene} host={shot.host ? board.host : null} color={color}/>
        </div>
        <div className="sbp-heading" data-type={board.lettering} data-long={part.title.length > 36}>
          <span style={{ borderColor: color }}>{part.label}{kit.name && ' · ' + kit.name}</span>
          <strong>{part.title}</strong>
        </div>
      </div>
    </div>
    <div className="sbp-controls sep-rail">
      <input type="range" aria-label="Outline position" min={0} max={duration} step={1} value={Math.floor(at)}
        aria-valuetext={part.label + ', ' + outlineTime(at) + ' of ' + outlineTime(duration)}
        style={{ '--sbp-position': at / duration * 100 + '%' } as CSSProperties}
        onChange={e => seek(Number(e.currentTarget.value))}/>
      <span aria-hidden="true" className="sep-ticks">
        {parts.slice(1).map(p => <i key={p.start} style={{ left: p.start / duration * 100 + '%' }}/>)}
      </span>
    </div>
    <div className="sbp-controls sep-transport">
      <button type="button" aria-label="Previous part" disabled={index === 0}
        onClick={() => seek(parts[index - 1]!.start)}><Skip back/></button>
      <button type="button" aria-label={action + ' outline'} className="sbp-play"
        onClick={() => seek(at === duration ? 0 : at, !start)}>
        <svg width="19" height="19" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path d={start ? 'M4 3h4v14H4zM12 3h4v14h-4z' : 'M5 2l13 8-13 8z'}/>
        </svg>
      </button>
      <button type="button" aria-label="Next part" disabled={index === parts.length - 1}
        onClick={() => seek(parts[index + 1]!.start)}><Skip/></button>
      <span className="sbp-clock">{clock}</span>
      <select aria-label="Outline speed" value={rate} onChange={e => {
        setRate(Number(e.currentTarget.value));
        seek(at);
      }}>
        {[1, 5, 15, 60].map(speed => <option key={speed} value={speed}>{speed}×</option>)}
      </select>
    </div>
    <div className="sep-details" aria-live={start ? 'off' : 'polite'} aria-atomic="true">
      <strong>{part.label} · {part.title}</strong>
      <p>{part.synopsis.trim() || 'Add a short synopsis to describe this part.'}</p>
    </div>
    <ol className="sep-parts" aria-label="Jump to a part" ref={list}>
      {parts.map((p, i) => (
        <li key={p.start}>
          <button type="button" aria-current={index === i ? 'step' : undefined}
            aria-label={'Jump to ' + p.label + ' at ' + outlineTime(p.start) + ' · ' + p.title}
            onClick={() => seek(p.start)}>
            <span>{outlineTime(p.start)}</span>
            <strong>{p.title}</strong>
            <span>{outlineTime(p.seconds)}</span>
          </button>
        </li>
      ))}
    </ol>
    <p className="sbp-note">Planned timings with sample artwork. Choose 60× to skim a minute per second.</p>
  </section>;
}

export function EpisodePlayer(props: PlayerProps) {
  const episode = props.board.episode;
  if (!episode || !boardEpisodeSchema.safeParse(episode).success) return null;
  const timing = episode.parts.map(p => p.seconds).join(',');
  return <Outline key={timing} {...props} episode={episode}/>;
}
