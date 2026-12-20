import { proofInput, type StudioProof, type StudioProductionReport } from '@docengine/core';
import { useRef, useState } from 'react';
import { ApiError, request } from './api.ts';
import { BoardArt, styleLabels } from './studio-board-art.tsx';
import { outlineTime } from './studio-episode-player.tsx';
import { frameKeys, type DraftBoard } from './studio-director-data.ts';
import './studio-preflight.css';

export function FrameReview({ draft, save, edit }: {
  draft: DraftBoard; save: (keys: string[]) => void; edit: (index: number) => void;
}) {
  const plan = draft.board.episode!;
  const keys = frameKeys(draft);
  const approved = draft.frames ?? [];
  const missing = keys.findIndex(key => !key || !approved.includes(key));
  const [chosen, select] = useState(Math.max(0, missing));
  const index = Math.min(chosen, keys.length - 1);
  const key = keys[index]!;
  const done = keys.filter(k => k && approved.includes(k)).length;
  const confirmed = !!key && approved.includes(key);
  function accept() {
    if (!key) return;
    const next = keys.filter(k => k && (k === key || approved.includes(k)));
    save(next);
    const pending = keys.findIndex(k => !next.includes(k));
    if (pending >= 0) select(pending);
  }
  return <section className="sp-panel" aria-label="Opening frame review">
    <div className="sp-head"><strong>Opening frames</strong><span role="status">{done} of {keys.length} checked</span></div>
    <p>Check the title, artwork and presenter on the rehearsal card for each part. Checking a frame uses no credits.</p>
    <div className="sp-parts" role="group" aria-label="Choose a frame">
      {keys.map((k, i) => <button key={i} type="button" aria-label={'Preview part ' + (i + 1) + (k && approved.includes(k) ? ', checked' : '')}
        aria-pressed={index === i} onClick={() => select(i)}>{k && approved.includes(k) && '✓ '}{i + 1}</button>)}
    </div>
    <div className="sp-head"><strong>{plan.parts[index]!.title || 'Untitled'}</strong>
      <button className="sd-repair" type="button" onClick={() => edit(index)}>Edit this part</button></div>
    {key ? <Frame key={key} input={key} confirmed={confirmed} accept={accept}
      reopen={() => save(approved.filter(k => k !== key))}/> : <p>Check the title, colour and timing to enable this frame.</p>}
    <small>Only the selected title, visual settings and timing are sent for this still. Changes to the picture or timeline reopen its check.</small>
  </section>;
}

export function Frame({ input, confirmed, accept, reopen }: {
  input: string; confirmed?: boolean; accept?: () => void; reopen?: () => void;
}) {
  const [image, set] = useState<StudioProof | 'example' | 'error'>();
  const [busy, loading] = useState(false);
  const submitted = useRef(false);
  const spec = JSON.parse(input) as ReturnType<typeof proofInput>;
  async function load() {
    if (submitted.current) return;
    submitted.current = true;
    loading(true);
    try {
      const result = await request<StudioProof>('POST', '/api/billing/orders/proof', spec);
      if (result.index !== spec.index || !result.image?.startsWith('iVBORw0KGgo') ||
        result.durationMs !== spec.seconds[spec.index]! * 1000 ||
        result.startMs !== spec.seconds.slice(0, spec.index).reduce((n, s) => n + s * 1000, 0)) throw new Error();
      set(result);
    } catch (e) { set(e instanceof ApiError && e.status === 501 ? 'example' : 'error'); }
    finally { submitted.current = false; loading(false); }
  }
  return <>
    {image === 'example' && <>
      <div className="sp-example"><BoardArt style={spec.style} scene={spec.index % 3} color={spec.color}
        host={spec.host ? { ...spec.host, name: '' } : null}/></div>
      <p>Illustration reference only. This edited frame needs the connected rehearsal studio for a render check.</p>
    </>}
    {image === 'error' && <p role="alert">Frame unavailable. Retry shortly or check the title and connection.</p>}
    {image && typeof image === 'object' ?
      <img className="sp-proof" src={'data:image/png;base64,' + image.image} width={image.width} height={image.height}
        alt={'Rehearsal opening for ' + spec.title}/> :
      image !== 'example' && <button type="button" className="sd-action" disabled={busy} onClick={() => void load()}>
        {busy ? 'Preparing frame…' : image === 'error' ? 'Retry frame' : 'Preview opening frame'}
      </button>}
    {confirmed && reopen ? <button type="button" className="sd-action" onClick={reopen}>Reopen frame check</button> :
      accept && image && typeof image === 'object' && <button type="button" className="sd-action" onClick={accept}>Approve this frame</button>}
  </>;
}

const describe = (value: string) => value.toLowerCase().replaceAll('_', ' ');
export function ProductionCheck({ id }: { id: string }) {
  const [value, set] = useState<StudioProductionReport | 'error' | 'demo' | 'pending'>();
  async function load() {
    set('pending');
    try {
      const report = await request<StudioProductionReport>('GET', '/api/billing/orders/' + encodeURIComponent(id) + '/production-check');
      if (report.mode !== 'rehearsal' || !report.openings?.length) throw new Error();
      set(report);
    } catch (e) { set(e instanceof ApiError && e.status === 501 ? 'demo' : 'error'); }
  }
  return <section className="sp-panel" aria-label="Production check">
    <strong>Production check</strong>
    {typeof value === 'object' ? <>
      <p>{value.plan === 'film' ? 'Single film' : value.plan === 'anthology' ? 'Anthology' : 'Outline only'} · {value.openings.length} openings · {value.transitions} cuts</p>
      {value.issue && <p>{value.issue}</p>}
      <ol>{value.openings.map(row => <li key={row.index}>
        <strong>{outlineTime(row.startMs / 1000)} · Part {row.index + 1} · {styleLabels[row.style as keyof typeof styleLabels] ?? row.style}</strong>
        <p>{row.explicitCamera ? describe(row.shot) + ' · ' + describe(row.motion) : 'Default card'} · {row.presenter ? 'Presenter' : 'No presenter'}</p>
        <p>{row.words ? row.words + ' words · ' + row.readSeconds + 's read / ' + row.durationMs / 1000 + 's' : 'No narration'}
          {row.readSeconds * 1000 > row.durationMs && <span className="sp-alert"> · Over time</span>}</p>
      </li>)}</ol>
      <small>Opening shots prepared for the director. No AI judgement or paid generation. {value.estimatedCaptions ? 'Estimated captions requested.' : 'No caption files requested.'}</small>
    </> : value === 'demo' ? <p>Connect to the private rehearsal studio to inspect the saved production inputs.</p> : <>
      <p>Check how the studio interpreted the camera, presenter and script timing on the saved order.</p>
      {value === 'error' && <p role="alert">Production details unavailable. Reload the order or try again.</p>}
      <button type="button" className="sd-action" disabled={value === 'pending'} onClick={() => void load()}>
        {value === 'pending' ? 'Checking…' : 'Check production inputs'}
      </button>
    </>}
  </section>;
}
