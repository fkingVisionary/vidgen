import { useState } from 'react';
import type { BoardHost, BoardScene, StudioBoard, StudioKit } from '@docengine/core';
import { BoardFrame, boardPosition } from './studio-board-player.tsx';
import { accents, effects, speeds } from './studio-board-sound.tsx';
import { styleLabels } from './studio-board-art.tsx';
import { framing, lettering, motion, music } from './studio-treatment.ts';
import { looks, validColor, voices } from './studio-wizard-data.ts';
import './studio-board-compare.css';

type Snapshot = { board: StudioBoard; kit: StudioKit };
type Pair = { before: Snapshot; after: Snapshot };
type Change = { field: string; before: string; after: string };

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
  const a = before.board.host;
  const b = after.board.host;
  if (a && b) shared.push(...compare(a, b, hostFields));
  else if (a || b) {
    const describe = (host: BoardHost | null) => host ? host.name || 'Unnamed host' : 'No host';
    shared.push({ field: 'Recurring host', before: describe(a), after: describe(b) });
  }
  const scenes = before.board.scenes.map((scene, i) => compare(scene, after.board.scenes[i]!, sceneFields));
  return { shared, scenes, total: scenes.reduce((sum, edits) => sum + edits.length, shared.length) };
}

function Changes({ title, edits }: { title: string; edits: Change[] }) {
  if (!edits.length) return null;
  return <section className="bc-section">
    <h4>{title} · {count(edits.length)}</h4>
    <dl>{edits.map(change => (
      <div key={change.field}>
        <dt>{change.field}</dt>
        {(['before', 'after'] as const).map(side => (
          <dd key={side}>
            <span>{views[side]}</span>
            <p>
              {change.field.endsWith('colour') && validColor(change[side]) &&
                <i aria-hidden="true" style={{ backgroundColor: change[side] }}/>}
              {change[side] || <em>Not set</em>}
            </p>
          </dd>
        ))}
      </div>
    ))}</dl>
  </section>;
}

export function BoardCompare(pair: Pair) {
  const { shared, scenes, total } = boardChanges(pair);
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
          <figcaption>{views[side]}</figcaption>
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
