import { boardCaption, type BoardScene, type StudioBoard, type StudioKit } from '@docengine/core';
import { memo, useEffect, useEffectEvent, useRef, useState, type CSSProperties } from 'react';
import { BoardArt } from './studio-board-art.tsx';
import { useBoardAudio } from './studio-board-sound.tsx';
import { validColor } from './studio-wizard-data.ts';
import './studio-board-player.css';

const Art = memo(BoardArt);
const duration = 30;
const shotLength = 10;
const sceneNames = ['Opening', 'Turn', 'Ending'];
const time = (seconds: number) => '0:' + String(Math.floor(seconds)).padStart(2, '0');

export function boardPosition(seconds: number) {
  const at = Number.isFinite(seconds) ? Math.max(0, Math.min(seconds, duration)) : 0;
  const index = Math.min(2, Math.floor(at / shotLength));
  return { at, index, offset: at - index * shotLength };
}

export function cameraTransform(scene: Pick<BoardScene, 'shot' | 'motion'>, offset: number, index: number) {
  const base = scene.shot === 'detail' ? 1.42 : scene.shot === 'medium' ? 1.19 : 1;
  const move = scene.motion === 'auto' ? (index === 1 ? 'pan' : 'push') : scene.motion;
  const progress = offset / shotLength;
  const zoom = move === 'push' ? 1 + .14 * progress : move === 'pan' ? 1.2 : 1;
  const pan = move === 'pan' ? (progress - .5) * 11 : 0;
  return { '--sbp-base': base, transform: 'translateX(' + pan + '%) scale(' + base * zoom + ')' } as CSSProperties;
}

type FrameProps = { board: StudioBoard; kit: StudioKit; seconds: number };

/** The editor, saved order and comparison view share the same frame at any timestamp. */
export function BoardFrame({ board, kit, seconds }: FrameProps) {
  const { at, index, offset } = boardPosition(seconds);
  const scene = board.scenes[index]!;
  const heading = at < 3.5 ? board.title : at >= 26.5 ? board.outro : '';
  const caption = board.captions === 'off' ? '' : boardCaption(scene, offset);
  const mix = index < 2 && board.transition !== 'cut' ? Math.max(0, 1 - (10 - offset) / .7) : 0;
  const next = board.scenes[index + 1];
  const color = validColor(kit.color) ? kit.color : '#f7b773';
  return <div className="sbp-frame" data-vertical={board.format !== 'youtube'}>
    <div className="sbp-camera" style={cameraTransform(scene, offset, index)}>
      <Art style={board.style} color={color} scene={index} host={scene.host ? board.host : null}/>
    </div>
    {next && mix > 0 && <div className="sbp-blend" style={board.transition === 'dissolve' ?
      { opacity: mix } : { clipPath: 'inset(0 ' + (100 - 100 * mix) + '% 0 0)' }}>
      <div className="sbp-camera" style={cameraTransform(next, 0, index + 1)}>
        <Art style={board.style} color={color} scene={index + 1} host={next.host ? board.host : null}/>
      </div>
    </div>}
    {heading.trim() && <div className="sbp-heading" data-type={board.lettering} data-long={heading.length > 36}>
      <span style={{ borderColor: color }}>{kit.name}</span>
      <strong>{heading}</strong>
    </div>}
    {caption && <div className="sbp-caption" data-style={board.captions}><span>{caption}</span></div>}
  </div>;
}

function Speaker({ muted }: { muted: boolean }) {
  return <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 9h4l5-4v14l-5-4H3z"/>
    <path d={muted ? 'M16 9l5 6m0-6-5 6' : 'M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14'}/>
  </svg>;
}

type PlayerProps = Omit<FrameProps, 'seconds'> & { scene: number; onScene: (s: number) => void; compact?: boolean };

export function BoardPlayer({ board, kit, scene, onScene, compact = false }: PlayerProps) {
  const [seconds, setSeconds] = useState(scene * shotLength);
  const [playing, setPlaying] = useState(false);
  const [audible, setAudible] = useState(false);
  const current = useRef(scene);
  const origin = useRef(0);
  const audio = useBoardAudio();
  const position = boardPosition(seconds);
  const signature = JSON.stringify([board, kit]);
  const previous = useRef(signature);

  function pause() {
    setPlaying(false);
    audio.stop();
  }

  function jump(at: number) {
    const point = boardPosition(at);
    pause();
    setSeconds(point.at);
    if (point.index !== current.current) {
      current.current = point.index;
      onScene(point.index);
    }
  }

  function toggle() {
    if (playing) return pause();
    const start = position.at === duration ? boardPosition(0) : position;
    if (position.at === duration) jump(0);
    origin.current = performance.now() - start.at * 1000;
    setPlaying(true);
    if (audible) audio.play(board, kit, start.index, start.offset);
  }

  function sound() {
    if (audible) audio.stop();
    else if (playing) audio.play(board, kit, position.index, position.offset);
    setAudible(!audible);
  }

  const tick = useEffectEvent((now: number) => {
    const point = boardPosition((now - origin.current) / 1000);
    if (point.index !== current.current) {
      current.current = point.index;
      onScene(point.index);
      if (audible && point.at < duration) audio.play(board, kit, point.index, point.offset);
    }
    setSeconds(point.at);
    if (point.at >= duration) pause();
  });
  const halt = useEffectEvent(pause);

  useEffect(() => {
    if (previous.current !== signature || current.current !== scene) {
      previous.current = signature;
      current.current = scene;
      halt();
      setSeconds(scene * shotLength);
    }
  }, [scene, signature]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0, last = 0;
    const draw = (now: number) => {
      if (now - last >= 1000 / 30) { last = now; tick(now); }
      frame = requestAnimationFrame(draw);
    };
    const hide = () => { if (document.hidden) halt(); };
    document.addEventListener('visibilitychange', hide);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [playing]);

  return <section aria-label="Storyboard preview" className="sbp" data-compact={compact}>
    <div className="sbp-label">
      <span>Storyboard</span>
      <span>{board.format === 'youtube' ? '16:9' : '9:16'} · 30s</span>
    </div>
    <div className="sbp-screen">
      <BoardFrame board={board} kit={kit} seconds={position.at} />
    </div>
    <div className="sbp-controls">
      <button type="button" aria-label={playing ? 'Pause storyboard' : position.at === duration ? 'Replay storyboard' : 'Play storyboard'}
        className="sbp-play" onClick={toggle}>
        <svg width="19" height="19" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path d={playing ? 'M4 3h4v14H4zM12 3h4v14h-4z' : 'M5 2l13 8-13 8z'}/>
        </svg>
      </button>
      <span className="sbp-clock">{time(position.at)}</span>
      <input type="range" aria-label="Storyboard position" aria-valuetext={time(position.at) + ' of 0:30'}
        min={0} max={duration} step={0.1} value={position.at} onChange={e => jump(Number(e.currentTarget.value))}
        style={{ '--sbp-position': position.at / duration * 100 + '%' } as CSSProperties} />
      <button type="button" className="sbp-mute" aria-label="Storyboard audio" aria-pressed={audible}
        title={audible ? 'Mute preview' : 'Enable preview sound'} onClick={sound}><Speaker muted={!audible}/></button>
    </div>
    <div className="sbp-strip" role="group" aria-label="Storyboard scenes">
      {board.scenes.map((item, i) => (
        <button type="button" key={i} aria-label={'Show scene ' + (i + 1) + ' at ' + time(i * shotLength)}
          aria-pressed={position.index === i} onClick={() => jump(i * shotLength)}>
          <span className="sbp-thumb">
            <Art style={board.style} scene={i} host={item.host ? board.host : null} color={validColor(kit.color) ? kit.color : '#f7b773'}/>
            <span>{time(i * shotLength)}</span>
          </span>
          <span>{sceneNames[i]}</span>
        </button>
      ))}
    </div>
    <p className="sbp-note" role="status">Illustrated reference · {audible
      ? audio.notice || 'Local sound and available device voices.'
      : 'Sound off. Enable audio to listen.'}</p>
  </section>;
}
