import { useState } from 'react';
import { episodeCamera, episodeStructures, type BoardEpisode, type BoardHost, type BoardScene, type StudioBoard, type StudioKit } from '@docengine/core';
import { BoardFrame, boardPosition } from './studio-board-player.tsx';
import { accents, effects, speeds } from './studio-board-sound.tsx';
import { styleLabels } from './studio-board-art.tsx';
import { sceneTime } from './studio-creator.ts';
import { framing, lettering, motion, music } from './studio-treatment.ts';
import { looks, validColor, voices } from './studio-wizard-data.ts';
import './studio-board-compare.css';

type Snapshot = { board: StudioBoard; kit: StudioKit };
type Pair = { before: Snapshot; after: Snapshot };
type Change = {
  field: string; before: string; after: string;
  focus?: { character: number; start: number; before: number; after: number };
};

const formats = { youtube: 'YouTube', shorts: 'YouTube Shorts', instagram: 'Instagram', tiktok: 'TikTok' };
const views = { both: 'Both', before: 'Before', after: 'After' };
const count = (n: number) => n === 1 ? '1 change' : n + ' changes';
const label = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const toggle = (shown: boolean) => shown ? 'On' : 'Off';

function hostFields(host: BoardHost) {
  return {
    'Host name': host.name, 'Skin tone': label(host.face), Hairstyle: label(host.hair),
    'Hair colour': label(host.hairColor), Glasses: toggle(host.glasses),
    Outfit: label(host.outfit), 'Outfit colour': host.color.toUpperCase(),
  };
}

function projectFields({ board: b, kit: k }: Snapshot) {
  return {
    'Research notes': b.research, 'Channel name': k.name, Audience: k.audience, Tone: k.tone,
    'Brand colour': k.color.toUpperCase(), 'Brand look': looks[k.look].label, Illustration: styleLabels[b.style],
    Format: formats[b.format], 'Opening title': b.title, Lettering: lettering[b.lettering], Outro: b.outro,
    Captions: label(b.captions), Transition: label(b.transition), Narrator: voices[k.voice].label,
    Accent: accents[b.accent], Delivery: speeds[b.speed], Soundtrack: music[b.score],
    'Music level': b.mix + '%', 'Sound effect': effects[b.sfx],
  };
}

function episodeFields(episode: BoardEpisode) {
  return { 'Episode length': episode.minutes + ' min', 'Episode structure': episodeStructures[episode.structure],
    'Caption delivery': toggle(!!episode.deliveryCaptions) };
}

function runningOrder(episode?: BoardEpisode) {
  let start = 0;
  return (episode?.parts ?? []).map(part => {
    const camera = episodeCamera(part);
    const end = start + part.seconds;
    const timing = sceneTime(start) + '–' + sceneTime(end) + ' (' + sceneTime(part.seconds) + ')';
    start = end;
    return {
      Title: part.title, Timing: timing, Synopsis: part.synopsis,
      Narration: part.narration ?? '',
      Pace: part.pace ? speeds[part.pace] : '',
      Illustration: part.style ? styleLabels[part.style] : '',
      Framing: camera ? framing[camera.shot] : '',
      'Camera movement': camera ? motion[camera.motion] : '',
      'Show host': part.host === undefined ? '' : toggle(part.host),
    };
  });
}

// Compare the originals before clipping. Work in code points so an edit to
// an emoji, or a cut at the edge of the excerpt, never splits a pair.
function scriptEdit(change: Change): Change {
  const a = Array.from(change.before), b = Array.from(change.after);
  let first = 0, tail = 0;
  const limit = Math.min(a.length, b.length);
  while (first < limit && a[first] === b[first]) first++;
  while (tail < limit - first && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
  const prefix = (first > 40 ? '…' : '') + a.slice(Math.max(0, first - 40), first).join('');
  function excerpt(chars: string[]) {
    const end = chars.length - tail;
    const edit = chars.slice(first, Math.min(end, first + 96)).join('');
    const stop = Math.min(end + 40, first + 96);
    const context = chars.slice(end, stop).join('') + (stop < chars.length ? '…' : '');
    return { text: prefix + edit + context, length: edit.length };
  }
  const left = excerpt(a), right = excerpt(b);
  return {
    field: change.field, before: left.text, after: right.text,
    focus: { character: first + 1, start: prefix.length, before: left.length, after: right.length },
  };
}

function partSummary(item?: ReturnType<typeof runningOrder>[number]) {
  if (!item) return 'No part';
  const { Title, Timing, Synopsis, Narration, ...direction } = item;
  const lines = [Title, Timing, Synopsis];
  if (Narration) {
    const excerpt = Narration.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '');
    lines.push('Narration · ' + excerpt.replace(/\s+/gu, ' ') + (excerpt.length < Narration.length ? '…' : ''));
  }
  for (const [name, value] of Object.entries(direction)) if (value) lines.push(name + ' · ' + value);
  return lines.filter(Boolean).join('\n');
}

// Parts have no permanent IDs. Compare each position in playback order, including shifted time ranges.
function orderChanges(before?: BoardEpisode, after?: BoardEpisode) {
  const a = runningOrder(before), b = runningOrder(after);
  const edits: Change[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const left = a[i], right = b[i], part = 'Part ' + (i + 1);
    if (left && right) {
      for (const edit of compare(left, right, fields => fields)) {
        const field = part + ' · ' + edit.field;
        if (edit.field === 'Narration') edits.push(scriptEdit({ ...edit, field }));
        else if (['Pace', 'Illustration', 'Show host', 'Framing', 'Camera movement'].includes(edit.field)) {
          edits.push({ field, before: edit.before || 'Inherit', after: edit.after || 'Inherit' });
        } else edits.push({ ...edit, field });
      }
    } else {
      edits.push({ field: part, before: partSummary(left), after: partSummary(right) });
    }
  }
  return edits;
}

function sceneFields(scene: BoardScene) {
  return {
    'Visual notes': scene.visual, Narration: scene.narration, Caption: scene.caption,
    'Show host': toggle(scene.host), Framing: framing[scene.shot], 'Camera movement': motion[scene.motion],
  };
}

function compare<T>(before: T, after: T, fields: (value: T) => Record<string, string>): Change[] {
  const previous = fields(before);
  const current = fields(after);
  return Object.entries(previous).flatMap(([field, value]) =>
    current[field] === value ? [] : [{ field, before: value, after: current[field]! }]);
}

/** Count creative edits once. Advancing an approval or changing workflow mode leaves the cut untouched. */
export function boardChanges({ before, after }: Pair) {
  const shared = compare(before, after, projectFields);
  const previous = before.board.episode, current = after.board.episode;
  if (previous && current) shared.push(...compare(previous, current, episodeFields));
  else if (previous || current) {
    const describe = (episode?: BoardEpisode) => episode
      ? 'Episode · ' + episode.minutes + ' min · ' + episodeStructures[episode.structure] : '30-second sample';
    shared.push({ field: 'Project type', before: describe(previous), after: describe(current) });
  }
  const order = orderChanges(previous, current);
  const a = before.board.host;
  const b = after.board.host;
  if (a && b) shared.push(...compare(a, b, hostFields));
  else if (a || b) {
    const describe = (host: BoardHost | null) => host ? host.name || 'Unnamed host' : 'No host';
    shared.push({ field: 'Recurring host', before: describe(a), after: describe(b) });
  }
  const scenes = before.board.scenes.map((scene, i) => compare(scene, after.board.scenes[i]!, sceneFields));
  return { shared, scenes, order, total: scenes.reduce((sum, edits) => sum + edits.length, shared.length + order.length) };
}

function Value({ change, side }: { change: Change; side: 'before' | 'after' }) {
  const value = change[side], focus = change.focus;
  if (!value) return <em>Not set</em>;
  if (!focus) return <>
    {change.field.endsWith('colour') && validColor(value) &&
      <i aria-hidden="true" style={{ backgroundColor: value }}/>}
    {value}
  </>;
  const end = focus.start + focus[side];
  const visible = (s: string) => s.replace(/\r?\n/g, '↵ ');
  return <>
    {visible(value.slice(0, focus.start))}
    {focus[side] > 0 && <mark>{visible(value.slice(focus.start, end))}</mark>}
    {visible(value.slice(end))}
  </>;
}

function Changes({ title, edits }: { title: string; edits: Change[] }) {
  if (!edits.length) return null;
  return <section className="bc-section">
    <h4>{title} · {count(edits.length)}</h4>
    <dl>{edits.map(change => (
      <div key={change.field}>
        <dt>{change.field}
          {change.focus && <small>First edit at character {change.focus.character.toLocaleString('en-AU')}</small>}
        </dt>
        {(['before', 'after'] as const).map(side => (
          <dd key={side}>
            <span>{views[side]}</span>
            <p><Value change={change} side={side}/></p>
          </dd>
        ))}
      </div>
    ))}</dl>
  </section>;
}

export function BoardCompare(pair: Pair) {
  const { shared, scenes, order, total } = boardChanges(pair);
  const hasEpisode = pair.before.board.episode || pair.after.board.episode;
  const [view, setView] = useState<keyof typeof views>('both');
  const [position, seek] = useState<number | null>(null);
  const first = scenes.findIndex(list => list.length > 0);
  const atScene = (index: number) => {
    if (index === 0 && pair.before.board.title !== pair.after.board.title) return 1;
    if (index === 2 && pair.before.board.outro !== pair.after.board.outro) return 28;
    return index * 10 + 4;
  };
  let initial = 1;
  if (first >= 0) initial = atScene(first);
  else if (pair.before.board.outro !== pair.after.board.outro) initial = 28;
  else if (pair.before.board.transition !== pair.after.board.transition) initial = 9.6;
  const seconds = position ?? initial;
  const { index: scene } = boardPosition(seconds);
  const selected = scenes[scene]!;
  if (!total) return <p role="status" className="bc-empty">No creative changes since this snapshot.</p>;

  return <section className="board-compare" aria-label="Compare storyboards">
    <header>
      <h3>Before and after</h3>
      <span role="status">{count(total)}</span>
    </header>
    {hasEpisode && <p className="bc-empty">Episode frames show the 30-second trailer. The running order covers the full episode.</p>}
    <Changes title="Running order" edits={order}/>
    <div role="group" aria-label="Scene to compare" className="bc-scenes">
      {scenes.map((edits, i) => (
        <button key={i} type="button" aria-pressed={i === scene} onClick={() => seek(atScene(i))}>
          Scene {i + 1}
          <span>{count(edits.length)}</span>
        </button>
      ))}
    </div>
    <div role="group" aria-label="Comparison view" className="bc-switch">
      {(['both', 'before', 'after'] as const).map(side => (
        <button type="button" key={side} aria-pressed={side === view} onClick={() => setView(side)}>{views[side]}</button>
      ))}
    </div>
    <div className="bc-frames" data-view={view}>
      {(['before', 'after'] as const).map(side => (view === 'both' || side === view) && (
        <figure key={side}>
          <figcaption>{views[side]}{hasEpisode && (pair[side].board.episode ? ' · Trailer' : ' · Sample')}</figcaption>
          <BoardFrame {...pair[side]} seconds={seconds}/>
        </figure>
      ))}
    </div>
    <label className="bc-scrub">
      <input type="range" min={0} max={30} step={0.1} value={seconds} aria-label="Compare at time"
        aria-valuetext={seconds + ' seconds'} onChange={e => seek(e.currentTarget.valueAsNumber)}/>
      <span>0:{seconds.toFixed(1).padStart(4, '0')} / 0:30</span>
    </label>
    {!selected.length && <p className="bc-empty">No edits specific to scene {scene + 1}.</p>}
    <Changes title={'Scene ' + (scene + 1)} edits={selected}/>
    <Changes title="Whole project" edits={shared}/>
  </section>;
}
