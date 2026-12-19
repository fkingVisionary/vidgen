import { useState } from 'react';
import { looks, voices, validColor, type Draft } from './studio-wizard-data.ts';
import { StyleSketch } from './studio-wizard-art.tsx';
import {
  emptyTreatment, framing, lettering, matchesPreset, motion, music, presets, withPreset, type Treatment,
} from './studio-treatment.ts';
import './studio-treatment.css';

type Editor = { draft: Draft; change: (patch: Partial<Draft>) => void };

export function DirectionSets({ draft, change }: Editor) {
  const active = presets.find(set => matchesPreset(draft, set));
  return <fieldset className="sw-sets">
    <legend>Creative presets <small>Optional</small></legend>
    <p className="sw-hint">Set the look, voice, pacing, structure and opening together. You can change each one later.</p>
    <div className="sw-set-list">
      {presets.map(set => <button key={set.label} type="button" aria-pressed={set === active}
        onClick={() => change(withPreset(draft, set))}>
        <StyleSketch styleKey={set.look} accent={draft.kit.color}/>
        <span><strong>{set.label}</strong><small>{looks[set.look].label} · {voices[set.voice].label} voice</small></span>
      </button>)}
    </div>
  </fieldset>;
}

function Choice<K extends string>({ label, options, value, update }: {
  label: string; options: Record<K, string>; value: K; update: (value: K) => void;
}) {
  return <label className="sw-field">{label}
    <select value={value} onChange={e => update(e.currentTarget.value as K)}>
      {(Object.keys(options) as K[]).map(key => <option key={key} value={key}>{options[key]}</option>)}
    </select>
  </label>;
}

function TitleCard({ draft, playing = false, finish }: { draft: Draft; playing?: boolean; finish?: () => void }) {
  const { title, frame, type, move } = draft.treatment ?? emptyTreatment;
  const brand = draft.kit.name.trim();
  const text = title.trim() || brand || 'Your title here';
  return <div className="sw-frame" data-frame={frame} data-motion={playing ? move : 'still'} data-type={type}>
    <div className="sw-lens" onAnimationEnd={finish}>
      <StyleSketch styleKey={draft.kit.look} accent={draft.kit.color}/>
    </div>
    <div className="sw-frame-title">
      <i style={{ backgroundColor: validColor(draft.kit.color) ? draft.kit.color : undefined }}/>
      {title.trim() && brand && <span>{brand}</span>}
      <strong>{text}</strong>
    </div>
  </div>;
}

export function OpeningEditor({ draft, change }: Editor) {
  const [playing, setPlaying] = useState(false);
  const value = draft.treatment ?? emptyTreatment;
  function update(patch: Partial<Treatment>) {
    setPlaying(false);
    change({ treatment: { ...value, ...patch } });
  }
  return <section className="sw-opening" aria-label="Opening and soundtrack">
    <header>
      <h3>Opening and soundtrack</h3>
      {draft.treatment && <button type="button" className="sw-link" onClick={() => {
        setPlaying(false);
        change({ treatment: { ...emptyTreatment, title: value.title } });
      }}>Reset choices</button>}
    </header>
    <figure>
      <TitleCard draft={draft} playing={playing} finish={() => setPlaying(false)} />
      <figcaption>
        <span>Illustrated reference only. Your choices go into the brief.</span>
        {(value.move === 'push' || value.move === 'pan') &&
          <button type="button" className="sw-link" onClick={() => setPlaying(!playing)}>{playing ? 'Stop' : 'Play motion'}</button>}
      </figcaption>
    </figure>
    <label className="sw-field">Opening title
      <input type="text" maxLength={64} value={value.title} onChange={e => update({ title: e.currentTarget.value })}
        placeholder="Leave blank for the studio to write"/>
    </label>
    <div className="sw-columns">
      <Choice label="Lettering" options={lettering} value={value.type} update={type => update({ type })}/>
      <Choice label="Framing" options={framing} value={value.frame} update={frame => update({ frame })}/>
      <Choice label="Camera movement" options={motion} value={value.move} update={move => update({ move })}/>
      <Choice label="Music direction" options={music} value={value.score} update={score => update({ score })}/>
    </div>
  </section>;
}

export function OpeningReview({ draft }: { draft: Draft }) {
  return draft.treatment && <TitleCard draft={draft} />;
}
