import { boardLooks, episodeCamera, episodeNarration, episodeScriptLimit, studioEngineIssue, studioEnginePlan, type BoardEpisode, type StudioBoard } from '@docengine/core';
import { useId, useState } from 'react';
import { cameraTransform } from './studio-board-player.tsx';
import { motion } from './studio-treatment.ts';
import { BoardArt, styleLabels } from './studio-board-art.tsx';
import { speeds } from './studio-board-sound.tsx';
import { episodeChapters, episodeScript, episodeSrt, episodeVtt, scriptStats } from '../../studio-episode-tracks.ts';
import { outlineTime, outlineTimeline } from './studio-episode-player.tsx';
import './studio-episode-script.css';

type Part = BoardEpisode['parts'][number];
type Speed = StudioBoard['speed'];
type Script = { plan: BoardEpisode; speed: Speed };
const number = (n: number) => n.toLocaleString('en-AU');
const chars = (plan: BoardEpisode) => plan.parts.reduce((n, p) => n + (p.narration?.length ?? 0), 0);

export function scriptReport(plan: BoardEpisode, speed: Speed) {
  const stats = plan.parts.map(part => scriptStats(part, speed));
  const written = stats.filter(row => row.words).length;
  const words = stats.reduce((sum, row) => sum + row.words, 0);
  const required = stats.map(row => Math.max(10, row.readSeconds));
  const minimum = required.reduce((sum, n) => sum + n, 0);
  const extra = stats.reduce((sum, row) => sum + row.overSeconds, 0);
  return { stats, written, words, minimum, extra, required };
}

// Borrow only the overrun, and only from time beyond each other part's read
// and 10-second minimum. Rounding cumulative transfers keeps the runtime exact.
export function balanceScript(plan: BoardEpisode, speed: Speed): BoardEpisode | null {
  const { required, minimum, extra } = scriptReport(plan, speed);
  if (!extra || minimum > plan.minutes * 60) return null;
  const available = plan.minutes * 60 - minimum + extra;
  let weight = 0, moved = 0;
  const parts = plan.parts.map((part, i) => {
    const floor = required[i]!;
    if (part.seconds <= floor) return { ...part, seconds: floor };
    weight += part.seconds - floor;
    const target = Math.round(weight * extra / available);
    const seconds = part.seconds - (target - moved);
    moved = target;
    return { ...part, seconds };
  });
  return { ...plan, parts };
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ScriptFiles({ plan, speed, handoff }: Script & { handoff?: boolean }) {
  const { written, words, extra } = scriptReport(plan, speed);
  const engineIssue = studioEngineIssue(plan);
  const [error, setError] = useState(false);
  function save(file: string, build: () => string) {
    setError(false);
    try { download(file, build()); } catch { setError(true); }
  }
  return <section className="es-files" aria-label="Episode files">
    <strong>{written} of {plan.parts.length} scripted · {number(words)} words</strong>
    {!!extra && <p className="es-caution">Check pacing. Captions compress to fit parts that run long.</p>}
    <div>
      <button type="button" onClick={() => save('chapters.txt', () => episodeChapters(plan))}>Chapters .txt</button>
      <button type="button" disabled={!written} onClick={() => save('narration.txt', () => episodeScript(plan))}>Script .txt</button>
      <button type="button" disabled={!written} onClick={() => save('captions.srt', () => episodeSrt(plan, speed))}>Captions .srt</button>
      <button type="button" disabled={!written} onClick={() => save('captions.vtt', () => episodeVtt(plan, speed))}>WebVTT .vtt</button>
      {!engineIssue && <button type="button" onClick={() => save('engine-plan.json', () => JSON.stringify(studioEnginePlan(plan), null, 2))}>Engine plan .json</button>}
    </div>
    <p>Draft files download to this device. Captions use estimated timings. Unwritten parts stay silent. Source notes and synopses are excluded.</p>
    {handoff && !engineIssue ?
      <p><strong>Move this outline to production.</strong> Download Engine plan .json, then choose New video → Import engine plan in the owner studio. Only titles, format and timings transfer. You’ll review the channel before saving a draft.</p> :
      <p>{engineIssue ?? 'The engine plan includes format, titles and times only. A local check can test the studio guide without starting production.'}</p>}
    {error && <p role="alert">Download unavailable. Try another browser or copy the text from the script.</p>}
  </section>;
}

type Desk = {
  plan: BoardEpisode; board: StudioBoard; index: number; color?: string;
  choose: (index: number) => void; preview: () => void; update: (next: BoardEpisode) => void;
};

const shots = ['wide', 'medium', 'detail'] as const;
const shotLabel = { wide: 'Wide', medium: 'Medium', detail: 'Detail' };

export function ScriptDesk({ plan, board, index, choose, preview, update, color = '#f7b773' }: Desk) {
  const id = useId();
  const [problem, setProblem] = useState('');
  const { speed } = board;
  const { stats, extra, minimum } = scriptReport(plan, speed);
  const { parts } = outlineTimeline(plan);
  const active = parts[index]!;
  const row = stats[index]!;
  const camera = episodeCamera(active);
  const scene = index % 3;
  const host = (active.host ?? board.scenes[scene]!.host) ? board.host : null;
  const available = episodeScriptLimit - chars(plan);
  const remaining = active.seconds - row.readSeconds;
  const fitted = extra ? balanceScript(plan, speed) : null;
  const minMinutes = Math.ceil(minimum / 60);

  function edit(patch: Partial<Part>) {
    const next = { ...plan.parts[index]!, ...patch };
    for (const field of ['narration', 'style', 'pace', 'host', 'shot', 'motion'] as const) {
      if (next[field] === undefined || next[field] === '') delete next[field];
    }
    update({ ...plan, parts: plan.parts.map((part, i) => i === index ? next : part) });
  }

  return <div className="es-desk">
    <div className="es-browse" role="group" aria-label="Select a script">
      {parts.map((part, i) => <button key={i} type="button" aria-pressed={i === index}
        data-over={!!stats[i]!.overSeconds} onClick={() => { setProblem(''); choose(i); }}>
        <span>{part.label}</span>
        <small>{stats[i]!.overSeconds ? '+' + outlineTime(stats[i]!.overSeconds) : stats[i]!.words ? number(stats[i]!.words) + ' words' : 'Unwritten'}</small>
      </button>)}
    </div>
    <div className="es-title">
      <div><span>{outlineTime(active.start)} – {outlineTime(active.end)}</span><h3>{active.title}</h3></div>
      <button type="button" className="sd-action" onClick={preview}>Preview part</button>
    </div>
    {active.synopsis.trim() && <p>{active.synopsis}</p>}
    <label className="sd-label">{active.label} narration
      <textarea key={index} rows={7} dir="auto" aria-describedby={id}
        value={active.narration ?? ''} placeholder="Write the words your narrator should say. Start a new line for a caption break."
        onChange={e => {
          const narration = e.currentTarget.value;
          if (narration.length > available + (active.narration?.length ?? 0)) {
            setProblem('That edit exceeds the 120,000-character episode limit. Shorten the text and try again.');
          } else if (!episodeNarration.safeParse(narration).success) {
            setProblem('Unsupported characters. Paste plain text and try again.');
          } else {
            setProblem('');
            edit({ narration });
          }
        }}/>
    </label>
    {problem && <p role="alert" className="es-caution">{problem} Your previous text is unchanged.</p>}
    <div className="es-meter" data-over={remaining < 0} id={id}>
      <div><strong>{number(row.words)} / {number(row.targetWords)} words</strong>
        <span>{outlineTime(row.readSeconds)} read · {outlineTime(active.seconds)} slot</span></div>
      <div aria-hidden="true"><i style={{ width: Math.min(100, 100 * row.readSeconds / active.seconds) + '%' }}/></div>
      <p aria-live="polite">{remaining < 0 ? outlineTime(-remaining) + ' over. Trim the script or adjust pacing.'
        : remaining ? outlineTime(remaining) + ' available for visuals or more narration.' : 'This read fills the slot.'}</p>
      <p>{row.wpm} words/min estimate · {number(available)} characters left across all parts</p>
    </div>
    <div className="sd-fields">
      <label className="sd-label">Reading pace
        <select aria-label="Reading pace" value={active.pace ?? ''} onChange={e => edit({ pace: e.target.value as Speed || undefined })}>
          <option value="">Inherit · {speeds[speed]}</option>
          <option value="relaxed">Relaxed · 110 wpm</option>
          <option value="natural">Natural · 140 wpm</option>
          <option value="energetic">Energetic · 165 wpm</option>
        </select>
      </label>
      <label className="sd-label">Illustration
        <select aria-label="Illustration" value={active.style ?? ''} onChange={e => edit({ style: e.target.value as Part['style'] || undefined })}>
          <option value="">Inherit · {styleLabels[board.style]}</option>
          {boardLooks.map(s => <option key={s} value={s}>{styleLabels[s]}</option>)}
        </select>
      </label>
      <label className="sd-label">Host appearance
        <select aria-label="Host appearance" value={active.host === undefined ? '' : active.host ? 'show' : 'hide'} onChange={e =>
          edit({ host: e.target.value === '' ? undefined : e.target.value === 'show' })}>
          <option value="">Follow trailer scenes</option>
          <option value="show">Show throughout</option>
          <option value="hide">Keep off screen</option>
        </select>
      </label>
    </div>
    {active.host && !board.host && <p>Create a host in Artwork to see them in this part.</p>}
    <section className="es-camera" aria-label="Shot preview">
      <div className="es-title">
        <strong>{active.label} framing</strong>
        {camera && <button type="button" className="sd-action" onClick={() => edit({ shot: undefined, motion: undefined })}>
          Reset camera
        </button>}
      </div>
      <div className="board-looks es-shots" role="group" aria-label="Choose a framing">
        {shots.map(shot => <button type="button" key={shot} aria-label={shotLabel[shot] + ' framing'}
          aria-pressed={camera?.shot === shot} onClick={() => edit({ shot, motion: camera?.motion ?? 'still' })}>
          <span className="board-print sbp-frame" data-vertical={board.format !== 'youtube'}>
            <span className="sbp-camera" style={cameraTransform({ shot, motion: camera?.motion ?? 'still' }, 0, scene)}>
              <BoardArt scene={scene} style={active.style ?? board.style} color={color} host={host}/>
            </span>
          </span>
          <span>{shotLabel[shot]}</span>
        </button>)}
      </div>
      <label className="sd-label">Camera movement
        <select aria-label="Camera movement" value={camera?.motion ?? ''} onChange={e => edit(e.target.value
          ? { shot: camera?.shot ?? 'wide', motion: e.target.value as Part['motion'] }
          : { shot: undefined, motion: undefined })}>
          <option value="">Studio default</option>
          {(['still', 'push', 'pan'] as const).map(value => <option key={value} value={value}>{motion[value]}</option>)}
        </select>
      </label>
      <p>{camera ? 'Play the outline to check the framing. The rehearsal repeats a four-second sample on this title card.'
        : 'Choose a framing or movement to add a sample shot to the rehearsal. The default keeps the original title card.'}</p>
    </section>
    {extra > 0 && <div className="es-fit">
      {fitted ? <>
        <strong>Move {outlineTime(extra)} of spare time between parts</strong>
        <p>Keep the episode at {plan.minutes} min and preserve all your text.</p>
        <ul>{parts.map((part, i) => part.seconds !== fitted.parts[i]!.seconds && <li key={i}>{part.label}
          <span>{outlineTime(part.seconds)} → {outlineTime(fitted.parts[i]!.seconds)}</span></li>)}</ul>
        <button className="sd-action" type="button" onClick={() => update(fitted)}>Balance timing</button>
      </> : <p>This script needs {minMinutes > 120 ? 'more than 120 minutes' : 'at least ' + minMinutes + ' min'} at the selected pace.
        {minMinutes <= 120 && ' Choose a longer video above or'} {minMinutes > 120 ? 'Trim' : 'trim'} the narration. Changing length can affect your quote.</p>}
    </div>}
    <ScriptFiles plan={plan} speed={speed}/>
  </div>;
}
