import { Frame } from './studio-frame-review.tsx';
import { episodeCamera, proofInput, type BillingOrder, type PartRevision, type SceneEdit } from '@docengine/core';
import { useState, type RefObject } from 'react';
import { primary, secondary } from './components/ui.ts';
import { formatCents } from './studio-billing.ts';
import { markScene, revisionPayload, sceneTime } from './studio-creator.ts';
import { orderField, type SubmitOrder } from './studio-orders.ts';
import { framing, motion } from './studio-treatment.ts';

function jump(video: HTMLVideoElement | null, second: number) {
  if (!video || video.readyState < 1 || video.error) return 'Load the preview before choosing a moment.';
  if (second >= video.duration) return 'This moment falls outside the current preview.';
  video.pause();
  video.currentTime = second;
  video.scrollIntoView({ block: 'nearest' });
  return '';
}

// Keep a retry key only while its exact request is unchanged, including the scope.
export function feedbackIds() {
  let last = '', id = '';
  return (payload: object) => {
    const key = JSON.stringify(payload);
    if (key !== last) {
      id = crypto.randomUUID();
      last = key;
    }
    return id;
  };
}

function rehearsalParts(order: BillingOrder) {
  const episode = order.creative?.board?.episode;
  if (order.kind !== 'EPISODE' || order.production?.mode !== 'rehearsal' || !episode ||
    episode.parts.length < 2 || episode.minutes * 60 !== order.targetSeconds) return [];
  let end = 0;
  const parts = episode.parts.map(part => {
    const start = end;
    end += part.seconds;
    return { start, end, title: part.title, camera: episodeCamera(part) };
  });
  return end === order.targetSeconds ? parts : [];
}

// A pending or delivered order has no preview cuts. Only a matching review
// timeline can open the editor or be used as a playback seek target.
export function reviewParts(order: BillingOrder, version: number) {
  const parts = rehearsalParts(order);
  const joins = order.previewJoins;
  if (order.status !== 'IN_REVIEW' || !order.previewUrl || order.previewVersion !== version ||
    !joins || joins.length !== parts.length - 1 || !joins.every((join, i) =>
      join.part === i + 2 && join.cutMs === parts[i + 1]!.start * 1000)) return [];
  return parts;
}

export function cameraFeedback(order: BillingOrder, version: number, partRevision: PartRevision) {
  const { index, shot, motion: move } = partRevision;
  const part = reviewParts(order, version)[index];
  if (!part || order.revisionsUsed >= order.revisionLimit ||
    (part.camera?.shot === shot && part.camera.motion === move)) return null;
  const notes = 'Part ' + (index + 1) + ' only · ' + framing[shot] + ' · ' + motion[move];
  return { version, notes, partRevision };
}

export function cameraProof(order: BillingOrder, choice: PartRevision) {
  const kit = order.creative?.kit;
  const board = order.creative?.board;
  if (!kit || !board?.episode) return null;
  try {
    const spec = proofInput(board, kit.color, choice.index);
    return JSON.stringify({ ...spec, shot: choice.shot, motion: choice.motion });
  } catch {
    return null;
  }
}

function retained(count: number, done = false) {
  return count + (count === 1 ? ' other part' : ' other parts') +
    (done ? ' kept.' : count === 1 ? ' stays unchanged.' : ' stay unchanged.');
}

export function LatestFeedback({ order, player, buyer }: {
  order: BillingOrder; player: RefObject<HTMLVideoElement | null>; buyer: boolean;
}) {
  const [error, setError] = useState('');
  if (!order.revisionNotes || order.status === 'CANCELLED') return null;
  const review = order.status === 'IN_REVIEW' && order.previewUrl && order.previewVersion;
  const pending = buyer && ['REVISION_REQUESTED', 'IN_PROGRESS'].includes(order.status);
  const change = order.partRevision;
  const parts = review ? reviewParts(order, review) : rehearsalParts(order);
  const selected = change && parts[change.index];
  const finished = review || order.approvedVersion;
  return <section className="space-y-1 rounded-xl bg-amber-50 p-3 text-sm wrap-anywhere text-amber-950">
    <h3 className="font-semibold">{pending ? 'Feedback received' : 'Latest feedback'}</h3>
    {pending && <p role="status">Revision {order.revisionsUsed} of {order.revisionLimit} requested. Your existing reservation covers these changes. No need to send them again.</p>}
    <p className="whitespace-pre-wrap">{order.revisionNotes}</p>
    {selected && change && <div className="space-y-2 pt-1">
      <p>{selected.title} · {sceneTime(selected.start)}–{sceneTime(selected.end)}</p>
      <p>{finished && <>Part {change.index + 1} updated in v{finished}. </>}{retained(parts.length - 1, !!finished)}</p>
      {finished && <p>Each card shows the version when that part last changed.</p>}
      {review && <button type="button" className={secondary + ' min-h-11'}
        onClick={() => setError(jump(player.current, selected.start))}>
        Jump to part {change.index + 1} in preview v{review}
      </button>}
    </div>}
    {!!order.sceneEdits?.length && <>
      {review && <p>Choose a timestamp to check that moment in preview v{review}.</p>}
      <ul className="mt-3 divide-y divide-amber-900/10 border-t border-amber-900/10">
        {order.sceneEdits.map(({ second, note }) => (
          <li key={second} className="flex items-start gap-3 py-2">
            {review ? <button type="button" className="min-h-11 min-w-11 shrink-0 rounded-lg bg-white font-semibold tabular-nums underline"
              aria-label={'Jump to ' + sceneTime(second) + ' in preview v' + review}
              onClick={() => setError(jump(player.current, second))}>{sceneTime(second)}</button>
              : <span className="shrink-0 font-semibold tabular-nums">{sceneTime(second)}</span>}
            <span className="min-w-0 whitespace-pre-wrap">{note}</span>
          </li>
        ))}
      </ul>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

type FeedbackProps = {
  order: BillingOrder;
  version: number;
  player: RefObject<HTMLVideoElement | null>;
  submit: SubmitOrder;
  back: () => void;
};

function cameraChoice(parts: ReturnType<typeof reviewParts>, index: number): PartRevision {
  return { index, ...(parts[index]?.camera ?? { shot: 'wide', motion: 'still' }) };
}

export function CameraChange({ order, version, player, submit, back, hasNotes, requestId }: FeedbackProps & {
  hasNotes: boolean;
  requestId: ReturnType<typeof feedbackIds>;
}) {
  const parts = reviewParts(order, version);
  const [choice, setChoice] = useState(() => cameraChoice(parts, 0));
  const [error, setError] = useState('');
  const [leaveNotes, setLeaveNotes] = useState(false);
  const part = parts[choice.index];
  const payload = cameraFeedback(order, version, choice);
  const proof = payload && cameraProof(order, choice);
  const ready = payload && (!hasNotes || leaveNotes);
  return <form className="min-w-0 space-y-4 text-sm" aria-label="Camera revision" onSubmit={event => {
    event.preventDefault();
    if (ready && payload) submit('revise', { ...payload, requestId: requestId(payload) });
  }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Change one part · v{version}</h3>
      <button type="button" className={secondary + ' min-h-11'} onClick={back}>General feedback</button>
    </div>
    {!part ? <p role="alert">The preview changed. Reload the order before requesting a camera change.</p> : <>
      <div className="min-w-0 space-y-3 rounded-xl bg-[#f2f6f3] p-3.5">
        <label className="block min-w-0 font-medium">Part to revise
          <select aria-label="Part to revise" className={orderField} value={choice.index} onChange={event => {
            setChoice(cameraChoice(parts, Number(event.target.value)));
            setError('');
          }}>
            {parts.map((row, index) => <option key={index} value={index}>
              {index + 1} · {sceneTime(row.start)} · {row.title}
            </option>)}
          </select>
        </label>
        <p className="wrap-anywhere font-semibold">{part.title} · {sceneTime(part.start)}–{sceneTime(part.end)}</p>
        <p>Current view · {part.camera ? framing[part.camera.shot] + ' · ' + motion[part.camera.motion] : 'Default title card'}</p>
        <button type="button" className={secondary + ' min-h-11'} onClick={() => setError(jump(player.current, part.start))}>
          Jump to part {choice.index + 1} at {sceneTime(part.start)}
        </button>
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="min-w-0 font-medium">New framing
            <select aria-label="New framing" className={orderField} value={choice.shot}
              onChange={e => setChoice({ ...choice, shot: e.target.value as PartRevision['shot'] })}>
              {(['wide', 'medium', 'detail'] as const).map(shot => <option key={shot} value={shot}>{framing[shot]}</option>)}
            </select>
          </label>
          <label className="min-w-0 font-medium">New movement
            <select aria-label="New movement" className={orderField} value={choice.motion}
              onChange={e => setChoice({ ...choice, motion: e.target.value as PartRevision['motion'] })}>
              {(['still', 'push', 'pan'] as const).map(move => <option key={move} value={move}>{motion[move]}</option>)}
            </select>
          </label>
        </div>
      </div>
      {proof && <section className="sp-panel" aria-label="Camera framing preview">
        <strong>Check the new framing</strong>
        <Frame key={proof} input={proof}/>
        <small>This sample still uses no credits or revisions. Movement plays in your next preview.</small>
      </section>}
      <div role="status" className="space-y-1 leading-relaxed">
        <p className="font-semibold">{payload?.notes ?? 'Choose a different framing or movement.'}</p>
        <p>{retained(parts.length - 1)} Timing and narration stay the same.</p>
        <p>This uses one included revision. Your {order.totalCents !== null && formatCents(order.totalCents) + ' '}reservation stays unchanged.</p>
      </div>
      {hasNotes && <label className="flex min-h-11 items-start gap-3 rounded-xl bg-amber-50 p-3 text-amber-950">
        <input type="checkbox" checked={leaveNotes} onChange={e => setLeaveNotes(e.target.checked)} className="mt-1 size-5 shrink-0"/>
        <span>Discard my unsent notes when I send this camera change. Return to General feedback to keep editing them.</span>
      </label>}
      <button type="submit" className={primary + ' min-h-11'} disabled={!ready}>Send camera change</button>
    </>}
  </form>;
}

export function SceneChanges({ order, version, player, submit, back }: FeedbackProps) {
  // This draft unmounts on a new preview or deliberate discard, not a failed POST.
  const [requestId] = useState(feedbackIds);
  const [camera, setCamera] = useState(false);
  const [edits, setEdits] = useState<SceneEdit[]>([]);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState('');
  const nativeSample = order.kind === 'SAMPLE' && order.production?.mode === 'native' && order.targetSeconds === 30;
  function mark() {
    const video = player.current;
    if (!video || video.readyState < 1) return setError('Load the preview before marking a moment.');
    video.pause();
    const result = markScene(video.currentTime, order.targetSeconds, edits);
    if ('error' in result) return setError(result.error);
    setEdits([...edits, { second: result.second, note: '' }]);
    setError('');
  }
  function seek(second: number) {
    setError(jump(player.current, second));
  }
  if (camera) return <CameraChange order={order} version={version} player={player} submit={submit}
    requestId={requestId} hasNotes={!!(edits.length || notes)} back={() => setCamera(false)}/>;
  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      const result = revisionPayload(version, notes, edits);
      if ('error' in result) return setError(result.error);
      setError('');
      submit('revise', { ...result.data, requestId: requestId(result.data) });
    }}>
      {order.revisionsUsed < order.revisionLimit && reviewParts(order, version).length > 0 &&
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button type="button" className={secondary + ' min-h-11'} onClick={() => setCamera(true)}>Change one part</button>
          <p className="min-w-0 flex-1 basis-48 text-sm text-stone-600">Adjust a single camera shot and keep the rest of this rehearsal.</p>
        </div>}
      <div className="space-y-3 rounded-xl bg-[#f2f6f3] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <h3 className="text-sm font-semibold">Scene notes · {edits.length} of 12</h3>
          <button type="button" className={`${secondary} min-h-11`} onClick={mark} disabled={edits.length >= 12}>Mark current time</button>
        </div>
        <p className="text-xs leading-relaxed text-slate-600">Move the playhead to a moment and mark it to add a note. {nativeSample
          ? 'Jump to any scene below.'
          : order.kind === 'EPISODE' && order.production?.mode === 'native'
            ? 'The studio regenerates the full episode for each revision.'
            : 'You can also leave a general request below.'}</p>
        {nativeSample && <>
          <div className="grid grid-cols-3 gap-1.5" aria-label="Sample scenes" role="group">
            {[0, 10, 20].map((start, index) => {
              const changed = !edits.length || edits.some(({ second }) => second >= start && second < start + 10);
              return <button key={start} type="button" onClick={() => seek(start)}
                className={`min-h-14 rounded-lg border px-1 py-2 text-xs ${changed ? 'border-[#087867] bg-white text-[#075e51]' : 'border-black/10 text-slate-600'}`}>
                <span className="block font-semibold"><span className="sr-only">Jump to </span>Scene {index + 1}</span>
                <span className="mt-1 block tabular-nums">{sceneTime(start)} · {changed ? 'Edit' : 'Keep'}</span>
              </button>;
            })}
          </div>
          <p className="text-xs leading-relaxed text-slate-700" role="status">{edits.length
            ? 'Only scenes with notes will change. Remove every note to apply your summary to the entire sample.'
            : 'A summary alone revises all three scenes. Mark a moment to limit changes to that scene.'}</p>
        </>}
        {edits.map(({ second, note }) => (
          <div key={second} className="rounded-lg border border-black/10 bg-white px-3 pb-3">
            <div className="flex items-center justify-between gap-2">
              <button type="button" onClick={() => seek(second)} className="min-h-11 text-sm font-semibold text-[#087867] tabular-nums underline" aria-label={'Jump to ' + sceneTime(second)}>{sceneTime(second)}</button>
              <button type="button" className="min-h-11 text-xs font-medium text-slate-600" aria-label={'Remove note at ' + sceneTime(second)} onClick={() => {
                setEdits(edits.filter((item) => item.second !== second));
                setError('');
              }}>Remove</button>
            </div>
            <textarea rows={2} maxLength={300} required autoFocus value={note} aria-label={'Change at ' + sceneTime(second)}
              className={orderField} placeholder="What should change here?" onChange={(event) => {
                setEdits(edits.map((item) => item.second === second ? { second, note: event.target.value } : item));
                setError('');
              }} />
          </div>
        ))}
      </div>
      <label className="block text-sm font-medium">
        Changes for preview v{version}
        <textarea required className={orderField} name="notes" rows={3} maxLength={2500} value={notes} onChange={(event) => {
          setNotes(event.target.value);
          setError('');
        }} placeholder="Summarise the changes you want." />
      </label>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <p className="text-sm text-slate-600">This uses one included revision. Your price stays the same.</p>
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={`${primary} min-h-11`}>Send feedback</button>
        <button type="button" className={`${secondary} min-h-11`} onClick={back}>{edits.length || notes ? 'Discard draft' : 'Back'}</button>
      </div>
    </form>
  );
}
