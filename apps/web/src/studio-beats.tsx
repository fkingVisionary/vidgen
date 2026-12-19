import { useId, useState } from 'react';
import { scriptLimit } from './studio-wizard-data.ts';
import './studio-beats.css';

const beats = [
  { name: 'Opening', time: '0–10s', prompt: 'What image or question draws us in?' },
  { name: 'Turn', time: '10–20s', prompt: 'What changes or surprises us?' },
  { name: 'Ending', time: '20–30s', prompt: 'What should the viewer remember?' },
] as const;
type BeatText = [string, string, string];
const limit = scriptLimit('SAMPLE');
const hasTiming = (text: string) => /(?:^|\n)[ \t]*\d+[ \t]*[–-][ \t]*\d+[ \t]*s\b/.test(text);
const words = (text: string) => text.match(/\S+/g)?.length ?? 0;

// Read the existing outline generator’s inclusive time marks as well as the
// new timeline. Leave unrecognised scripts alone until the buyer opts in.
export function readBeats(script: string): BeatText | null {
  const result: BeatText = ['', '', ''];
  if (!script) return result;
  const marks = [...script.matchAll(/(?:^|\n\n)(0–(?:9|10)|10–(?:19|20)|20–(?:29|30))s {1,3}/g)];
  if (marks[0]?.index !== 0) return null;
  let previous = -1;
  for (const [index, mark] of marks.entries()) {
    const position = parseInt(mark[1]!, 10) / 10;
    if (position <= previous) return null;
    result[position] = script.slice(mark.index + mark[0].length, marks[index + 1]?.index);
    if (hasTiming(result[position]!)) return null;
    previous = position;
  }
  return result;
}

export function spokenWordCount(script: string) {
  return words(readBeats(script)?.join(' ') ?? script);
}

export function timedScript(lines: BeatText) {
  const script = beats.map(({ time }, i) => lines[i]?.trim() ? time + '   ' + lines[i] : '').filter(Boolean).join('\n\n');
  if (script.length > limit) return null;
  // A pasted outline inside one beat must never move or overwrite other beats.
  const parsed = readBeats(script);
  return parsed && lines.every((line, i) => (line.trim() ? line : '') === parsed[i]) ? script : null;
}

export function splitScript(script: string) {
  if (script.length > limit || !script.trim() || hasTiming(script)) return null;
  const starts = [...script.matchAll(/\S+/g)];
  const third = (n: number) => starts[Math.ceil(starts.length * n / 3)]?.index ?? script.length;
  return timedScript([script.slice(0, third(1)), script.slice(third(1), third(2)), script.slice(third(2))]);
}

/** The script is the only draft. Leaving this step never requires an extra save. */
export function SampleBeats({ value, onChange }: { value: string; onChange: (script: string) => void }) {
  const [selected, select] = useState(0);
  const [rejected, reject] = useState<string | null>(null);
  const help = useId();
  const lines = readBeats(value);
  const beat = beats[selected]!;
  const count = words(lines?.[selected] ?? '');
  const split = lines ? null : splitScript(value);
  return (
    <details className="sw-beats">
      <summary>
        <span>Plan your 30 seconds</span>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m3 6 5 5 5-5"/></svg>
      </summary>
      {lines ? <>
        <p className="sw-hint">Choose a section to edit. Your words and timings go straight into the script below.</p>
        <div role="group" aria-label="Sample timeline" className="sw-timeline">
          {beats.map(({ name, time }, i) => (
            <button type="button" key={name} aria-pressed={i === selected} onClick={() => { select(i); reject(null); }}>
              <small>{time}</small>
              <strong>{name}</strong>
              <span aria-hidden="true"><span style={{ width: Math.min(100, words(lines[i]!) * 4) + '%' }}/></span>
            </button>
          ))}
        </div>
        <label className="sw-field">
          {beat.name} narration
          <textarea key={beat.name} rows={3} placeholder={beat.prompt} aria-describedby={help} value={lines[selected]}
            onChange={event => {
              const next: BeatText = [...lines];
              next[selected] = event.target.value;
              const script = timedScript(next);
              reject(script === null ? value : null);
              if (script !== null) onChange(script);
            }}/>
        </label>
        <p className="sw-hint" id={help}>
          <strong data-long={count > 25}>{count} {count === 1 ? 'word' : 'words'}</strong>
          {count > 25 ? ' · Consider trimming this part to 25 words for a natural pace.' : ' · Aim for 20–25 words in ten seconds.'}
        </p>
        {rejected === value && <p role="alert">That edit didn’t fit. Use plain text for each section and keep the full script within {limit} characters including timings.</p>}
      </> : split === null ?
        <p className="sw-hint">Keep editing the script below. To use the planner, remove existing time marks and leave room for three timing labels.</p> :
        <>
          <p className="sw-hint">Split your script into three sections by word count. You can adjust each section after adding the timings.</p>
          <button className="sw-light" type="button" onClick={() => { select(0); reject(null); onChange(split); }}>Split my script</button>
        </>}
    </details>
  );
}
