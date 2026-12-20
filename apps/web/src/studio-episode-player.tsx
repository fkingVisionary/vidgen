import { boardEpisodeSchema, episodeCamera, episodeStructures, type BoardEpisode, type StudioBoard, type StudioKit } from '@docengine/core';
import { memo, useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { BoardArt } from './studio-board-art.tsx';
import { cameraTransform } from './studio-board-player.tsx';
import { cueAt, episodeCues } from '../../studio-episode-tracks.ts';
import { validColor } from './studio-wizard-data.ts';
import './studio-episode-player.css';

type PlayerProps = { board: StudioBoard; kit: StudioKit; compact?: boolean; jump?: { index: number; nonce: number } };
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

type Cues = ReturnType<typeof episodeCues>;
const pageSize = 50;

/** Keep long scripts out of the DOM until requested and bound the visible page even for two-hour videos. */
function CueRows({ lines, current, jump }: { lines: Cues; current: number; jump: (s: number) => void }) {
  const list = useRef<HTMLOListElement>(null);
  const [browse, setBrowse] = useState<number | null>(null);
  const pages = Math.ceil(lines.length / pageSize);
  const page = Math.min(pages - 1, browse ?? Math.floor((current < 0 ? lines.length - 1 : current) / pageSize));
  const first = page * pageSize;
  useEffect(() => {
    const box = list.current;
    if (!box || browse !== null) return;
    const row = box.children[current - first] as HTMLElement | undefined;
    if (row && (row.offsetTop < box.scrollTop || row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight)) {
      box.scrollTop = row.offsetTop;
    }
  }, [first, browse, current]);

  return <>
    {pages > 1 && <select aria-label="Narration lines" value={browse === null ? '' : page}
      onChange={e => setBrowse(e.target.value === '' ? null : Number(e.target.value))}>
      <option value="">Follow playhead</option>
      {Array.from({ length: pages }, (_, i) => <option key={i} value={i}>
        Lines {i * pageSize + 1}–{Math.min((i + 1) * pageSize, lines.length)}
      </option>)}
    </select>}
    <ol key={first} className="sep-parts sep-lines" aria-label="Jump to a narration line" ref={list} start={first + 1}>
      {lines.slice(first, first + pageSize).map((line, i) => <li key={first + i}>
        <button type="button" aria-current={first + i === current ? 'time' : undefined}
          onClick={() => { setBrowse(null); jump(line.start); }}>
          <span>{outlineTime(line.start)}</span><strong>{line.text}</strong>
        </button>
      </li>)}
    </ol>
  </>;
}

const Narration = memo(function Narration({ lines, cue, label, hidden, jump }: {
  lines: Cues; cue: Cues[number] | undefined; label: string; hidden: boolean; jump: (s: number) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const current = cue ? lines.indexOf(cue) : -1;
  return <div className="sep-narration">
    <button type="button" aria-label={'Narration cues for ' + label} aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(!open)}>
      Narration cues
      <span>{hidden ? 'Captions off' : current < 0 ? 'End of script' : (current + 1) + ' / ' + lines.length}</span>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16"><path d="M2 5l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2"/></svg>
    </button>
    <div hidden={!open} id={id}>
      {open && <>
        <p>{hidden && 'Frame captions are off. '}Choose a line to pause at its estimated start.</p>
        <CueRows key={label} lines={lines} current={current} jump={jump}/>
      </>}
    </div>
  </div>;
});

function Outline({ board, kit, compact, episode, jump }: PlayerProps & { episode: BoardEpisode }) {
  const timeline = useMemo(() => outlineTimeline(episode), [episode]);
  const { parts, duration } = timeline;
  const [seconds, setSeconds] = useState(() => parts[jump?.index ?? 0]?.start ?? 0);
  const [rate, setRate] = useState(1);
  const [start, setStart] = useState<Epoch | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const { at, part, index, scene, offset } = outlinePosition(timeline, seconds);
  // Keep the complete schedule for absolute timestamps, but only segment the script on screen.
  const lines = useMemo(() => episodeCues({
    ...episode, parts: episode.parts.map((p, i) => i === index ? p : { ...p, narration: undefined }),
  }, board.speed), [episode, board.speed, index]);
  const scripted = useMemo(() => episode.parts.some(p => p.narration?.trim()), [episode]);
  const cue = cueAt(lines, at);
  const caption = board.captions !== 'off' && cue?.text;
  const camera = episodeCamera(part);
  const illustration = camera ? index % 3 : scene;
  const shot = board.scenes[illustration]!;
  // The title card cycles a four-second camera move, eased back to the
  // first frame. Anchor the move to this part, including after a seek.
  const cameraTime = camera ? 5 * (1 - Math.cos(Math.PI * (at - part.start) / 2)) : offset;
  const color = validColor(kit.color) ? kit.color : '#f7b773';
  const action = start ? 'Pause' : at === duration ? 'Replay' : 'Play';
  const clock = outlineTime(at) + ' / ' + outlineTime(duration);

  function seek(target: number, play = !!start) {
    setSeconds(target);
    setStart(play && target < duration ? { timestamp: performance.now(), at: target } : null);
  }

  const pauseAt = useCallback((target: number) => { setSeconds(target); setStart(null); }, []);
  // A fresh preview request can replay the same story. Typing and re-timing are not seeks.
  const preview = useEffectEvent((i: number) => {
    const target = parts[i];
    if (target) pauseAt(target.start);
  });
  useEffect(() => {
    if (jump) preview(jump.index);
  }, [jump?.index, jump?.nonce]);
  useEffect(() => { setSeconds(value => Math.min(duration, value)); }, [duration]);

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
        <div className="sbp-camera" style={cameraTransform(camera ?? shot, cameraTime, illustration)}>
          <Art style={part.style ?? board.style} scene={illustration} host={(part.host ?? shot.host) ? board.host : null} color={color}/>
        </div>
        <div className="sbp-heading" data-scripted={!!lines.length && board.captions !== 'off'}
          data-type={board.lettering} data-long={part.title.length > 36}>
          <span style={{ borderColor: color }}>{part.label}{kit.name && ' · ' + kit.name}</span>
          <strong>{part.title}</strong>
        </div>
        {caption && <div className="sbp-caption" data-style={board.captions}><span>{caption}</span></div>}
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
      {(part.synopsis.trim() || !lines.length) && <p>{part.synopsis.trim() || 'Add a short synopsis to describe this part.'}</p>}
    </div>
    {lines.length > 0 ? <Narration lines={lines} cue={cue} label={part.label}
      hidden={board.captions === 'off'} jump={pauseAt}/> :
      scripted && <p className="sep-unscripted">No narration written for this part.</p>}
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
  return <Outline {...props} episode={episode}/>;
}
