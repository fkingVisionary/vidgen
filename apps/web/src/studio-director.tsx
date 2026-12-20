import { boardScript, type StudioBoard, type StudioKit, type StudioOffer, type BoardScene } from '@docengine/core';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from './api.ts';
import { formatCents } from './studio-billing.ts';
import { StylePicker, HostDesigner, styleLabels } from './studio-board-art.tsx';
import { FrameReview, ProductionCheck } from './studio-frame-review.tsx';
import { QuoteCheck } from './studio-quote-check.tsx';
import { BoardCompare } from './studio-board-compare.tsx';
import { BoardPlayer } from './studio-board-player.tsx';
import { EpisodePlayer } from './studio-episode-player.tsx';
import { ScriptDesk, ScriptFiles } from './studio-episode-script.tsx';
import { EpisodePlanEditor, EpisodeSummary } from './studio-episode-plan.tsx';
import { RuntimePicker } from './studio-runtime-picker.tsx';
import { episodeFromBrief, followBrief, runtimeTitle, type Structure } from './studio-runtime.ts';
import { SoundDesk } from './studio-board-sound.tsx';
import { IdentityLibrary } from './studio-identities.tsx';
import { framing, lettering, motion } from './studio-treatment.ts';
import { forgetBrief } from './studio-wizard-drafts.ts';
import {
  stages, studioUrl, framesReady, markFrames, formats, newBoard, saveBoard, readBoard, revise, outline, approve, issue, quote, withRuntime, customEpisode, episodeUrl,
  type DraftBoard, type Cut,
} from './studio-director-data.ts';
import './studio-director.css';

type Props = {
  initialStructure?: Structure; storageKey: string; initialTopic?: string; initialKit?: StudioKit; source?: StudioBoard;
  offer?: StudioOffer; intakeClosed?: boolean; pending: boolean; error: unknown;
  submit: (payload: object) => Promise<boolean>;
};

const labels = ['Find your angle', 'Write the narration', 'Direct each scene', 'Set the visual style', 'Shape the sound', 'Set the finishing touches', 'Review the sample'];
const beats = ['Opening', 'Turn', 'Ending'];
const captions = { off: 'Off', plain: 'Plain', boxed: 'Boxed', highlight: 'Highlight' };
const transitions = { cut: 'Hard cut', dissolve: 'Dissolve', wipe: 'Wipe' };
const words = (s: string) => s.match(/\S+/gu)?.length ?? 0;

function Choice<T extends string>({ label, value, items, choose }: {
  label: string; value: T; items: Record<T, string>; choose: (value: T) => void;
}) {
  return <label className="sd-label">{label}
    <select value={value} onChange={e => choose(e.target.value as T)}>
      {(Object.keys(items) as T[]).map(key => <option key={key} value={key}>{items[key]}</option>)}
    </select>
  </label>;
}

export function StudioEntry({ source, episode }: { source?: string; episode?: boolean }) {
  return <Link className="sd-entry" to={(episode ? episodeUrl : studioUrl) + (source ? '&kit=' + encodeURIComponent(source) : '')}>
    <span><strong>Open storyboard studio</strong>
      <small>Plan a 30-second sample or a 1–120 minute episode. Choose one story, an anthology, chapters or a countdown.</small></span>
    <span aria-hidden="true">↗</span>
  </Link>;
}

function Watch({ board, kit, scene, selectScene, trailer, toggle, compact, jump }: Cut & {
  scene: number; selectScene: (scene: number) => void; trailer: boolean; toggle: (value: boolean) => void; compact?: boolean;
  jump?: { index: number; nonce: number };
}) {
  return <div>
    {board.episode && <div className="sd-view" role="group" aria-label="Storyboard view">
      <button type="button" className="sd-action" aria-pressed={!trailer} onClick={() => toggle(false)}>Full outline · {board.episode.minutes} min</button>
      <button type="button" className="sd-action" aria-pressed={trailer} onClick={() => toggle(true)}>Trailer · 30 sec</button>
    </div>}
    {board.episode && !trailer ? <EpisodePlayer board={board} kit={kit} compact={compact} jump={jump}/> :
      <BoardPlayer compact={compact} board={board} kit={kit} scene={scene} onScene={selectScene}/>}
  </div>;
}

export function SubmittedBoard({ board, kit, remix, orderId, handoff }: Cut & { remix?: string; orderId?: string; handoff?: boolean }) {
  const [scene, setScene] = useState(0);
  const [open, show] = useState(false);
  const [trailer, toggle] = useState(false);
  return <details className="sd-submitted" onToggle={e => show(e.currentTarget.open)}>
    <summary>Submitted storyboard</summary>
    {open && <>
      <Watch compact board={board} kit={kit} scene={scene} selectScene={setScene} trailer={trailer} toggle={toggle}/>
      {board.episode && <>
        {orderId && <ProductionCheck key={orderId} id={orderId}/>}
        <EpisodeSummary plan={board.episode} speed={board.speed}/>
        <ScriptFiles plan={board.episode} speed={board.speed} handoff={handoff}/>
      </>}
      <p>{formats[board.format]} · {styleLabels[board.style]} · {board.mode === 'auto' ? 'Autopilot' : 'Director · 7 approvals'}</p>
      <p>{board.host?.name && 'Host · ' + board.host.name + ' · '}{kit.voice} voice · {board.score} music · {board.transition}</p>
      {(!board.episode || trailer) && <p>Scene {scene + 1} · {board.scenes[scene]?.visual}</p>}
      {board.research && <p>Source notes · {board.research}</p>}
      <p>Creative reference only. Review the watermarked film separately.</p>
      {remix && <Link className="sd-action" to={(board.episode ? episodeUrl : studioUrl) + '&kit=' + encodeURIComponent(remix)}>Remix this board</Link>}
    </>}
  </details>;
}

export function DirectorWorkspace({ initialStructure, storageKey, initialTopic, initialKit, source, offer, intakeClosed, pending, error, submit }: Props) {
  const [draft, set] = useState(() => {
    const restored = readBoard(storageKey);
    if (restored) return restored;
    const fresh = newBoard(initialTopic, initialKit, source);
    if (!initialStructure || source?.episode) return fresh;
    const anthology = initialStructure === 'anthology';
    const episode = episodeFromBrief(fresh.brief, anthology ? 30 : offer?.episodeMinutes ?? 30,
      initialStructure, anthology ? 5 : undefined);
    const board = { ...fresh.board, episode };
    return { ...fresh, board, previous: { board, kit: fresh.kit } };
  });
  const [jump, seek] = useState({ index: 0, nonce: 0 });
  function selectPart(index: number) {
    seek(prev => ({ index, nonce: prev.nonce + 1 }));
    toggle(false);
  }
  const [trailer, toggle] = useState(false);
  const [scene, selectScene] = useState(0);
  const [persisted, persist] = useState(true);
  const [confirmPlan, confirm] = useState(false);
  const [notice, announce] = useState('');
  const [compare, comparing] = useState(false);
  const submitting = useRef(false);
  const completed = useRef(false);
  const editPanel = useRef<HTMLElement>(null);
  const player = useRef<HTMLDivElement>(null);
  const { board, kit, brief, step } = draft;
  const director = board.mode === 'director';
  const current = board.scenes[scene]!;
  const problem = issue(draft);
  const blocked = problem && problem.step <= step;
  const episode = board.episode;
  const activePart = Math.min(jump.index, (episode?.parts.length ?? 1) - 1);
  const customLength = customEpisode(draft, offer?.episodeMinutes);
  const available = (!!offer || customLength) && !intakeClosed;
  const heading = episode ? ['Plan the episode', trailer ? 'Write the trailer' : 'Write the episode', 'Direct the trailer', labels[3], labels[4], labels[5], 'Review the episode'][step] : labels[step];
  const ready = !director || board.approved === stages.length;
  const count = boardScript(board).length;
  const suggestedWords = { relaxed: 18, natural: 23, energetic: 27 }[board.speed];

  useEffect(() => {
    if (!completed.current) persist(saveBoard(storageKey, draft));
  }, [storageKey, draft]);

  function edit(change: Partial<StudioBoard>, brand: Partial<StudioKit> = {}, from = step) {
    set(d => revise(d, from, { board: { ...d.board, ...change }, kit: { ...d.kit, ...brand } }));
  }
  function changeScene(i: number, patch: Partial<BoardScene>) {
    const scenes: StudioBoard['scenes'] = [...board.scenes];
    scenes[i] = { ...scenes[i]!, ...patch };
    edit({ scenes });
  }
  function go(next: number, value: DraftBoard = draft, showTrailer = [2, 4, 5].includes(next)) {
    set({ ...value, step: next });
    confirm(false);
    toggle(showTrailer || (next === 1 && problem?.step === 1));
    if (next === 5) selectScene(0);
    requestAnimationFrame(() => {
      editPanel.current?.focus({ preventScroll: true });
      editPanel.current?.scrollIntoView({ block: 'nearest' });
      if ((editPanel.current?.getBoundingClientRect().top ?? 0) < 0) editPanel.current?.scrollIntoView();
    });
  }
  function changeMode(mode: StudioBoard['mode']) {
    if (mode === board.mode) return;
    go(0, revise(draft, 0, { board: { ...board, mode } }));
  }
  function plan() {
    if (!brief.trim()) return;
    const next = outline(brief);
    const previous = { board, kit };
    const changed = revise(draft, 0, { board: { ...board, ...next } });
    set({ ...changed, previous });
    confirm(false);
    selectScene(0);
    announce('Three scenes ready. Use Compare to see any changes.');
  }
  // Follow the brief until someone customises a scene or the opening title.
  const preset = outline(brief);
  const custom = board.title !== preset.title || JSON.stringify(board.scenes) !== JSON.stringify(preset.scenes);
  function updateWriting(text: string) {
    const patch = custom ? {} : outline(text);
    const next = episode ? { episode: followBrief(brief, text, episode) } : {};
    set(revise(draft, 0, { brief: text, board: { ...board, ...patch, ...next } }));
  }
  async function send() {
    if (submitting.current || pending) return;
    const sending = { ...draft, customRequest: customLength, requestId: draft.requestId ?? crypto.randomUUID() };
    const payload = quote(sending, available, offer?.episodeMinutes);
    if (!payload) return;
    submitting.current = true;
    set(sending);
    persist(saveBoard(storageKey, sending));
    try {
      if (await submit(payload)) {
        completed.current = true;
        if (readBoard(storageKey)?.requestId === sending.requestId) forgetBrief(storageKey);
      }
    } finally { submitting.current = false; }
  }

  return <div className="sd-workspace">
    <header className="sd-head">
      <div>
        <Link className="sd-back" to="/orders">← All projects</Link>
        <h1>Storyboard studio</h1>
        <p>{runtimeTitle(episode)} · Sandbox credit only</p>
      </div>
      <div className="sd-modes" role="group" aria-label="Review mode">
        <button type="button" disabled={pending} aria-pressed={!director} onClick={() => changeMode('auto')}>Autopilot</button>
        <button type="button" disabled={pending} aria-pressed={director} onClick={() => changeMode('director')}>Director</button>
      </div>
    </header>

    <fieldset className="sd-grid" disabled={pending}>
      <RuntimePicker plan={episode} alternates={draft.alternates} brief={brief} standard={offer?.episodeMinutes}
        choose={plan => {
          set({ ...withRuntime(draft, plan), step: 0 });
          confirm(false);
          selectPart(0);
          announce('');
        }}/>
      <div className="sd-left" ref={player}>
        <Watch board={board} kit={kit} scene={scene} selectScene={selectScene} trailer={trailer} toggle={toggle}
          jump={step === 1 ? jump : undefined}/>
        {episode && <QuoteCheck plan={episode} speed={board.speed} apply={plan => {
          const next = withRuntime(draft, plan);
          set({ ...next, previous: { board, kit }, step: 0 });
          selectPart(0);
          confirm(false);
          announce('Timing changed. Compare with the previous cut or review the script.');
        }}/>}
        <div className="sd-row">
          <button className="sd-action" aria-expanded={compare} onClick={() => comparing(!compare)}>{compare ? 'Close comparison' : 'Compare'}</button>
          <button className="sd-action" onClick={() => {
            set({ ...draft, previous: { board, kit } });
            announce('Current storyboard saved as Before. Edit any scene to compare.');
          }}>Save as before</button>
        </div>
        {compare && <BoardCompare before={draft.previous} after={{ board, kit }}/>}
        <IdentityLibrary board={board} kit={kit} apply={(identity, nextKit) => {
          set(revise(draft, 0, { kit: nextKit, board: { ...board, ...identity } }));
          announce('Identity applied. Review the updated draft.');
        }}/>
        <p className="sd-status" role="status">{notice}</p>
      </div>
      <section className="sd-editor" ref={editPanel} tabIndex={-1} aria-label="Storyboard editor">
        <div className="sd-row sd-meta">
          <span>{director ? board.approved + ' of 7 approved' : 'Autopilot · editable plan'}</span>
          <button className="sd-mobile" onClick={() => player.current?.scrollIntoView()}>View player ↑</button>
        </div>
        <nav className="sd-steps" aria-label="Production stages">
          {stages.map((stage, i) => <button key={stage} type="button" aria-current={step === i ? 'step' : undefined}
            data-approved={i < board.approved} onClick={() => go(i)}>
            <span aria-hidden>{i < board.approved ? '✓' : '0' + (i + 1)}</span>{stage}
          </button>)}
        </nav>
        <div className="sd-content">
          <h2>{heading}</h2>
          {step === 0 && <>
            <p>{director ? 'Approve each stage in order. Editing an approved stage reopens it and every stage after it.' :
              episode ? 'Set the running order, then open Script for narration, pacing and captions. The 30-second trailer has its own script.' :
              'Start with three sentences. Autopilot turns them into opening, middle and ending shots. Adjust any stage or jump to final QA.'}</p>
            <label className="sd-label">Video brief
              <textarea value={brief} rows={3} maxLength={5000} placeholder="What is the story? What changes? How does it end?"
                onChange={e => updateWriting(e.target.value)}/>
            </label>
            {episode && <>
              <p>{episode.structure === 'single' ? 'Give the story a title and a synopsis.' :
                'Start each part on a new line. Use a vertical bar between its title and synopsis. You can edit each part below.'}</p>
              <button className="sd-action" type="button" onClick={() => { selectPart(0); go(1); }}>Open episode script</button>
              <EpisodePlanEditor key={episode.structure} plan={episode} speed={board.speed}
                write={i => { selectPart(i); go(1); }} onChange={next => edit({ episode: next })}/>
            </>}
            <label className="sd-label">Source notes or key details
              <textarea value={board.research} rows={2} maxLength={700} placeholder="Optional · include only material you can use"
                onChange={e => edit({ research: e.target.value })}/>
            </label>
            <p>Use fictional or public details. Source notes stay with the order and out of the narration. Check facts and permissions yourself.</p>
            {confirmPlan ? <div className="sd-row"><p>Replace the title and your three edited scenes?</p>
              <button className="sd-action" onClick={plan}>Replace scenes</button>
              <button className="sd-action" onClick={() => confirm(false)}>Keep edits</button>
            </div> : <button className="sd-action" disabled={!brief.trim()} onClick={() => custom ? confirm(true) : plan()}>{episode ? 'Plan trailer scenes' : 'Plan three scenes'}</button>}
            <div className="sd-fields">
              <label className="sd-label">Channel name<input value={kit.name} maxLength={80} onChange={e => edit({}, { name: e.target.value })}/></label>
              <Choice label="Video format" value={board.format} items={formats} choose={format => edit({ format })}/>
              <label className="sd-label">Audience<input value={kit.audience} maxLength={200} onChange={e => edit({}, { audience: e.target.value })}/></label>
              <label className="sd-label">Tone<input value={kit.tone} maxLength={120} onChange={e => edit({}, { tone: e.target.value })}/></label>
            </div>
          </>}
          {step === 1 && episode && <div className="sd-row" role="group" aria-label="Choose script">
            <button type="button" className="sd-action" aria-pressed={!trailer} onClick={() => toggle(false)}>Episode script</button>
            <button type="button" className="sd-action" aria-pressed={trailer} onClick={() => toggle(true)}>Trailer script</button>
          </div>}
          {step === 1 && episode && !trailer && <>
            <p>Write one part at a time or leave it as an outline. Preview shows silent captions. Only use text you can share with the studio.</p>
            <ScriptDesk plan={episode} color={kit.color} board={board} index={activePart} choose={selectPart}
              preview={() => { selectPart(activePart); player.current?.scrollIntoView({ block: 'start' }); }}
              update={next => {
                if (next.parts.some((part, i) => part.seconds !== episode.parts[i]?.seconds)) {
                  set({ ...revise(draft, 0, { board: { ...board, episode: next } }), previous: { board, kit } });
                  announce('Timing balanced. Compare to see which parts changed.');
                } else edit({ episode: next });
              }}/>
          </>}
          {step === 1 && (!episode || trailer) && <>
            <p>Allow about {suggestedWords} words per 10 seconds at this pace. Device voices vary.</p>
            {board.scenes.map((s, i) => <label className="sd-label" key={i}>{beats[i]} · {i * 10}–{(i + 1) * 10}s
              <textarea value={s.narration} rows={3} maxLength={700} onFocus={() => selectScene(i)}
                onChange={e => changeScene(i, { narration: e.target.value })}/>
              <small>{words(s.narration)} words{words(s.narration) > suggestedWords && ' · May run over'}</small>
            </label>)}
            <p>{count} / 700 characters including scene breaks</p>
          </>}
          {step === 2 && <>
            <div className="sd-row" role="group" aria-label="Edit scene">
              {beats.map((beat, i) => <button key={beat} className="sd-action" aria-pressed={scene === i} onClick={() => selectScene(i)}>{beat}</button>)}
            </div>
            <label className="sd-label">Visual direction
              <textarea rows={3} value={current.visual} maxLength={180} onChange={e => changeScene(scene, { visual: e.target.value })}/>
            </label>
            <p>Visual notes travel with the brief. The player uses a library of illustrations.</p>
            <div className="sd-fields">
              <Choice label="Framing" value={current.shot} items={framing} choose={shot => changeScene(scene, { shot })}/>
              <Choice label="Camera" value={current.motion} items={motion} choose={move => changeScene(scene, { motion: move })}/>
            </div>
            <label className="sd-label">Caption override<input placeholder="Use narration" value={current.caption} maxLength={90} onChange={e => changeScene(scene, { caption: e.target.value })}/></label>
            <label><input type="checkbox" checked={current.host} onChange={e => changeScene(scene, { host: e.target.checked })}/> Show recurring host in this scene</label>
            {!board.host && <p>Create the host in Artwork.</p>}
          </>}
          {step === 3 && <>
            <StylePicker value={board.style} color={kit.color} onChange={style => edit({ style }, { look: style === 'paper' ? 'paper' : ['noir', 'orbit', 'neon'].includes(style) ? 'cinematic' : 'editorial' })}/>
            <label className="sd-row">Brand accent · {kit.color.toUpperCase()}<input type="color" value={kit.color} onChange={e => edit({}, { color: e.target.value })}/></label>
            <HostDesigner value={board.host} onChange={host => edit({ host })}/>
          </>}
          {step === 4 && <SoundDesk board={board} kit={kit} scene={scene} onChange={patch => edit(patch)} onVoice={voice => edit({}, { voice })}/>}
          {step === 5 && <>
            <label className="sd-label">Opening title<input value={board.title} maxLength={64} onChange={e => edit({ title: e.target.value })}/></label>
            <label className="sd-label">Closing line<input value={board.outro} maxLength={80} placeholder="Optional call to action" onChange={e => edit({ outro: e.target.value })}/></label>
            <Choice label="Title type" value={board.lettering} items={lettering} choose={value => edit({ lettering: value })}/>
            <Choice label="Captions" value={board.captions} items={captions} choose={value => edit({ captions: value })}/>
            <Choice label="Transition" value={board.transition} items={transitions} choose={transition => edit({ transition })}/>
          </>}
          {step === 6 && <>
            <p>{formats[board.format]} · {styleLabels[board.style]} · {kit.voice} voice · {board.captions} captions</p>
            {episode && <>
              <strong className="sd-view-label">{runtimeTitle(episode)}</strong>
              {draft.requestId ? <p>Frame checks are locked for this quote. Retry unchanged to recover the same request.</p> :
              <FrameReview draft={draft} save={frames => set(d => markFrames(d, frames))}
                edit={i => { selectPart(i); go(1); }}/>}
              {director && !draft.requestId && !framesReady(draft) && <p>Check each opening frame before final approval in Director mode.</p>}
              <EpisodeSummary plan={episode} speed={board.speed}/>
              {episode.parts.some(part => part.narration?.trim()) && <label className="es-optin">
                <input type="checkbox" checked={episode.deliveryCaptions === true}
                  onChange={e => edit({ episode: { ...episode, deliveryCaptions: e.target.checked } })}/>
                <span>Include estimated SRT and WebVTT in private delivery
                  <small>These files contain your narration. They use estimated timing and are available after approval.</small>
                </span>
              </label>}
              <ScriptFiles plan={episode} speed={board.speed}/>
              <button className="sd-action" onClick={() => go(1)}>Edit episode script</button>
              <button className="sd-action" onClick={() => go(0)}>Edit running order</button>
              <strong>30-second trailer</strong>
            </>}
            <div className="sd-list">{board.scenes.map((s, i) => <button key={i} onClick={() => { selectScene(i); go(1, draft, true); }}>
              <strong>{beats[i]} · {words(s.narration)} words{words(s.narration) > suggestedWords && ' · Check timing'}</strong>
              <span>{s.narration || 'Add narration'}</span>
            </button>)}</div>
            <p>Check timing, source permissions and claims yourself. The watermarked rehearsal uses sample art and test tones. Review it separately before delivery.</p>
            {customLength ? <div className="sd-price">
              <strong>Custom quote · {episode?.minutes} min</strong>
              <p>The studio will review your running order and check its spending limits. A longer runtime may need a shorter cut to fit the sandbox budget.</p>
              <p>No credit is reserved and no production starts when you request a quote.</p>
            </div> : offer && <div className="sd-price">
              <strong>{episode ? 'Standard quote · ' + episode.minutes + ' min' : formatCents(offer.sampleCents) + ' estimated · sandbox'}</strong>
              {episode && <p>Any eligible sample credit appears on the quote.</p>}
              <p>{offer.revisionLimit} revision{offer.revisionLimit !== 1 ? 's' : ''} · {offer.deliveryDays} day target</p>
              <p>Requesting a quote reserves nothing. Check the current total before accepting. No payments or paid generation.</p>
            </div>}
            {!available && <p role="alert">{intakeClosed ? 'New orders are paused.' : 'The standard offer is unavailable.'} Keep editing and return later.</p>}
          </>}
          {blocked && <p role="alert">{problem.message} {problem.step < step &&
            <button className="sd-repair" onClick={() => go(problem.step)}>Open {stages[problem.step]}</button>}</p>}
          {step === 6 && error != null && <p role="alert">{error instanceof ApiError && error.status === 409 ? error.message :
            'Couldn’t confirm the quote. Check your projects or retry this unchanged draft.'}</p>}
        </div>
        <footer>
          <div className="sd-row">
            {step > 0 && <button className="sd-action" onClick={() => go(step - 1)}>Back</button>}
            {step === 0 && !director && <button className="sd-action" onClick={() => go(1)}>Edit script</button>}
            {step === 1 && episode && !director && <button className="sd-action" onClick={() => go(6)}>Review episode</button>}
            {director && step > board.approved ?
              <button className="sd-action" onClick={() => go(board.approved)}>Review {stages[board.approved]}</button> :
              director && step === board.approved ?
              <button className="sd-action sd-primary" disabled={!!blocked || (step === 6 && !framesReady(draft))} onClick={() => { const next = approve(draft); go(next.step, next); }}>
                Approve {step === 6 ? 'final QA' : stages[step]!.toLowerCase()}
              </button> :
              step === 6 && ready ?
              <button className="sd-action sd-primary" disabled={pending || !!problem || !available} onClick={send}>{pending ? 'Requesting…' : customLength ? 'Request custom quote' : 'Get instant quote'}</button> :
              <button className="sd-action sd-primary" onClick={() => go(step === 0 && !director ? 6 : step + 1)}>{step === 0 && !director ? (episode ? 'Review episode' : 'Review sample') : 'Next stage'}</button>}
          </div>
          <p>{persisted ? 'Draft saved in this tab for up to 12 hours after your last edit. Sign-out clears it.' : 'Storage unavailable. Keep this tab open to retain your edits.'}</p>
        </footer>
      </section>
    </fieldset>
  </div>;
}
