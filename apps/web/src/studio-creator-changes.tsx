import type { BillingOrder, SceneEdit } from '@docengine/core';
import { useState, type RefObject } from 'react';
import { primary, secondary } from './components/ui.ts';
import { markScene, revisionPayload, sceneTime } from './studio-creator.ts';
import { orderField, type SubmitOrder } from './studio-orders.ts';

function jump(video: HTMLVideoElement | null, second: number) {
  if (!video || video.readyState < 1 || video.error) return 'Load the preview before choosing a moment.';
  if (second >= video.duration) return 'This moment falls outside the current preview.';
  video.pause();
  video.currentTime = second;
  video.scrollIntoView({ block: 'nearest' });
  return '';
}

export function LatestFeedback({ order, player, buyer }: {
  order: BillingOrder; player: RefObject<HTMLVideoElement | null>; buyer: boolean;
}) {
  const [error, setError] = useState('');
  if (!order.revisionNotes || order.status === 'CANCELLED') return null;
  const review = order.status === 'IN_REVIEW' && order.previewUrl && order.previewVersion;
  const pending = buyer && ['REVISION_REQUESTED', 'IN_PROGRESS'].includes(order.status);
  return <section className="space-y-1 rounded-xl bg-amber-50 p-3 text-sm wrap-anywhere text-amber-950">
    <h3 className="font-semibold">{pending ? 'Feedback received' : 'Latest feedback'}</h3>
    {pending && <p role="status">Revision {order.revisionsUsed} of {order.revisionLimit} requested. Your existing reservation covers these changes. No need to send them again.</p>}
    <p className="whitespace-pre-wrap">{order.revisionNotes}</p>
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
      {error && <p role="alert">{error}</p>}
    </>}
  </section>;
}

export function SceneChanges({ order, version, player, submit, back }: {
  order: BillingOrder;
  version: number;
  player: RefObject<HTMLVideoElement | null>;
  submit: SubmitOrder;
  back: () => void;
}) {
  // This draft unmounts on a new preview or deliberate discard, not a failed POST.
  const [requestId] = useState(() => crypto.randomUUID());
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
  return (
    <form className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      const result = revisionPayload(version, notes, edits);
      if ('error' in result) return setError(result.error);
      setError('');
      submit('revise', { ...result.data, requestId });
    }}>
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
