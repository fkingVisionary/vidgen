import type { StudioCutLabel, StudioDeliveryView, StudioMaster, StudioReviewAssignment, StudioReviewOptions, StudioReviewPage, StudioTimedNote } from '@docengine/core';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { request } from '../api.ts';
import { danger, input, primary, secondary } from '../components/ui.ts';
import { useStudioSession } from '../studio-account.tsx';

const BASE = '/api/studio/reviews';
const panel = 'rounded-2xl border border-stone-200 bg-white p-4 sm:p-5';

function elapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function versionLabel(cut: StudioCutLabel) {
  if (cut.kind === 'episode') return 'Episode v' + cut.version;
  // Several renders can use the same storyboard. Show their finish times to distinguish them.
  return 'Film v' + cut.version + (cut.finishedAt ? ' · ' + new Date(cut.finishedAt).toLocaleString() : '');
}

function useReviewPages<T>(path: string) {
  const { user, workspace } = useStudioSession();
  return useInfiniteQuery({
    queryKey: ['reviews', workspace.id, user?.id, path],
    initialPageParam: '',
    queryFn: ({ pageParam }) => request<StudioReviewPage<T>>('GET', BASE + path + (pageParam ? '?before=' + pageParam : '')),
    getNextPageParam: (last) => last.before,
    refetchInterval: 20_000,
    retry: false,
  });
}

function AssignReview({ onAssigned }: { onAssigned: (id: string) => void }) {
  const { user, workspace } = useStudioSession();
  const choices = useQuery({ queryKey: ['reviews', workspace.id, user?.id, 'options'], queryFn: () => request<StudioReviewOptions>('GET', BASE + '/options') });
  const [reviewerId, setReviewer] = useState('');
  const [cutId, setCut] = useState('');
  const assign = useMutation({
    mutationFn: () => {
      const choice = choices.data?.cuts.find((c) => c.kind + '/' + c.id === cutId);
      if (!choice) throw new Error('Choose an available version.');
      const target = choice.kind === 'film' ? { renderId: choice.id } : { cutId: choice.id };
      return request<{ id: string }>('POST', BASE, { ...target, reviewerId });
    },
    onSuccess: ({ id }) => { setCut(''); onAssigned(id); },
  });
  if (choices.isPending) return <p className="text-sm text-stone-500">Finding finished cuts…</p>;
  if (choices.isError) return <p role="alert">{choices.error.message}</p>;
  const { cuts, reviewers } = choices.data;
  return (
    <section className={panel}>
      <h2 className="font-semibold">Assign a cut</h2>
      {reviewers.length === 0 ? (
        <p className="mt-2 text-sm text-stone-600">A workspace owner can invite a reviewer from Team. Once they join, assign a finished cut here.</p>
      ) : cuts.length === 0 ? (
        <p className="mt-2 text-sm text-stone-600">Finished films and episodes will appear here when they are ready.</p>
      ) : (
        <form className="mt-3" onSubmit={(event) => { event.preventDefault(); if (!assign.isPending) assign.mutate(); }}>
          <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_auto]">
            <label className="min-w-0 text-xs font-medium text-stone-600">
              {cuts.length === 100 ? 'Last 100 finished cuts' : 'Finished cut'}
              <select required className={input + ' min-h-11 text-stone-900'} value={cutId} onChange={(e) => setCut(e.target.value)}>
                <option value="">Choose a cut</option>
                {cuts.map((c) => <option key={c.kind + '/' + c.id} value={c.kind + '/' + c.id}>{c.channel} · {c.title} · {versionLabel(c)}</option>)}
              </select>
            </label>
            <label className="min-w-0 text-xs font-medium text-stone-600">
              Reviewer
              <select required className={input + ' min-h-11 text-stone-900'} value={reviewerId} onChange={(e) => setReviewer(e.target.value)}>
                <option value="">Choose a reviewer</option>
                {reviewers.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.email})</option>)}
              </select>
            </label>
            <button className={primary + ' min-h-11'} disabled={assign.isPending || !reviewerId || !cutId}>{assign.isPending ? 'Assigning…' : 'Assign cut'}</button>
          </div>
          <p className="mt-2 text-xs text-stone-500">Only this version is shared. Assigning it again restores access to the same notes.</p>
          {assign.isError && <p className="mt-2 text-sm text-red-700" role="alert">{assign.error.message}</p>}
        </form>
      )}
    </section>
  );
}

function ReviewThread({ review, manager }: { review: StudioReviewAssignment; manager: boolean }) {
  const query = useQueryClient();
  const player = useRef<HTMLVideoElement>(null);
  const [atMs, setTime] = useState(0);
  const [draft, setDraft] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const path = '/' + review.id + '/notes';
  const notes = useReviewPages<StudioTimedNote>(path);
  const refresh = () => query.invalidateQueries({ queryKey: ['reviews'] });
  const add = useMutation({
    mutationFn: () => request('POST', BASE + path, { text: draft.trim(), atMs }),
    onSuccess: () => { setDraft(''); return refresh(); },
  });
  const remove = useMutation({
    mutationFn: () => request('DELETE', BASE + '/' + review.id, {}),
    onSuccess: refresh,
  });
  function captureTime() {
    const video = player.current;
    if (!video) return;
    video.pause();
    setTime(Math.min(review.durationMs, Math.round(video.currentTime * 1000)));
  }
  function seek(ms: number) {
    if (!player.current) return;
    player.current.pause();
    player.current.currentTime = ms / 1000;
  }

  if (notes.isError) return <p role="alert" className={panel + ' text-sm'}>This review is unavailable. Refresh to check your access.</p>;
  return (
    <section className={panel + ' min-w-0 space-y-4'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="break-words text-xs font-medium text-stone-500">{review.channel} · {versionLabel(review)} · {elapsed(review.durationMs)}</p>
          <h2 className="mt-1 break-words text-lg font-semibold tracking-tight">{review.title}</h2>
          {manager && <p className="break-words text-sm text-stone-600">{review.reviewer}</p>}
        </div>
        {manager && !review.revokedAt && !confirm && <button className={secondary + ' min-h-11'} onClick={() => setConfirm(true)}>Remove access</button>}
      </div>
      {manager && !review.revokedAt && confirm && (
        <div className="space-y-2 rounded-lg bg-stone-100 p-3 text-sm">
          <p>Remove access to this cut? You’ll keep the feedback.</p>
          <div className="flex flex-wrap gap-2">
            <button className={danger + ' min-h-11'} disabled={remove.isPending} onClick={() => remove.mutate()}>Remove access</button>
            <button className={secondary + ' min-h-11'} disabled={remove.isPending} onClick={() => setConfirm(false)}>Cancel</button>
          </div>
          {remove.isError && <p role="alert" className="text-red-700">{remove.error.message}</p>}
        </div>
      )}
      {review.revokedAt ? <p className="text-sm text-stone-500">Access removed on {new Date(review.revokedAt).toLocaleDateString()}.</p> : (
        <video ref={player} controls playsInline preload="metadata" src={BASE + '/' + review.id + '/master'} aria-label={review.title}
          onError={() => setUnavailable(true)} className="aspect-video w-full rounded-xl bg-black" />
      )}
      {!review.revokedAt && unavailable && <p role="alert" className="text-sm text-red-700">Unable to play this version. Refresh to check its availability.</p>}
      {!manager && !review.revokedAt && (
        <form onSubmit={(e) => { e.preventDefault(); if (draft.trim() && !add.isPending) add.mutate(); }}>
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <label className="text-sm font-semibold" htmlFor="cut-note">Note at <span className="tabular-nums">{elapsed(atMs)}</span></label>
            <button type="button" onClick={captureTime} className="min-h-11 text-sm font-medium text-emerald-800 underline underline-offset-4">Use current time</button>
          </div>
          <textarea id="cut-note" value={draft} maxLength={2000} rows={3} disabled={add.isPending}
            onFocus={() => { if (!draft) captureTime(); }} onChange={(event) => setDraft(event.target.value)}
            className={input + ' resize-y py-2 text-base'} placeholder="What should change at this moment?" />
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-xs text-stone-500" aria-live="polite">{add.isSuccess && !draft ? 'Saved to this cut.' : 'Your notes go to the production team.'}</span>
            <button className={primary + ' min-h-11 shrink-0'} disabled={!draft.trim() || add.isPending}>{add.isPending ? 'Saving…' : 'Add note'}</button>
          </div>
          {add.isError && <p role="alert" className="mt-2 text-sm text-red-700">{add.error.message}</p>}
        </form>
      )}
      <section className="border-t border-stone-200 pt-3">
        <h3 className="text-sm font-semibold">Feedback</h3>
        {notes.isPending && <p className="mt-2 text-sm text-stone-500">Loading notes…</p>}
        {notes.data?.pages[0]?.items.length === 0 && <p className="mt-2 text-sm text-stone-500">No notes on this cut yet.</p>}
        <ul className="divide-y divide-stone-100">
          {notes.data?.pages.flatMap((p) => p.items).map((note) => (
            <li key={note.id} className="flex items-start gap-3 py-3">
              <button className="min-h-11 min-w-14 rounded-lg bg-emerald-50 px-2 text-xs font-semibold tabular-nums text-emerald-900 disabled:bg-stone-100 disabled:text-stone-600"
                disabled={!!review.revokedAt || unavailable} onClick={() => seek(note.atMs)} aria-label={'Jump to ' + elapsed(note.atMs)}>{elapsed(note.atMs)}</button>
              <div className="min-w-0">
                <p className="text-sm break-words whitespace-pre-wrap text-stone-800">{note.text}</p>
                <time dateTime={note.createdAt} className="text-xs text-stone-500">{new Date(note.createdAt).toLocaleString()}</time>
              </div>
            </li>
          ))}
        </ul>
        {notes.hasNextPage && <button className={secondary + ' min-h-11'} disabled={notes.isFetching} onClick={() => void notes.fetchNextPage()}>Earlier notes</button>}
      </section>
    </section>
  );
}

function AssignedCuts() {
  const { user } = useStudioSession();
  const manager = user?.role === 'OWNER' || user?.role === 'PRODUCER';
  const query = useQueryClient();
  const reviews = useReviewPages<StudioReviewAssignment>('');
  const [picked, setPicked] = useState<string | null>(null);
  const items = reviews.data?.pages.flatMap((p) => p.items) ?? [];
  const current = items.find((r) => r.id === picked) ?? items.find((r) => !r.revokedAt) ?? items[0];
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Cut reviews</h1>
        <p className="mt-1 text-sm text-stone-600">{manager ? 'Collect feedback on a specific film or episode before publishing.' : 'Watch a cut, pause at a moment and leave a note for the production team.'}</p>
      </div>
      {manager && <AssignReview onAssigned={(id) => { setPicked(id); void query.invalidateQueries({ queryKey: ['reviews'] }); }} />}
      {reviews.isPending ? <p className="text-sm text-stone-500">Loading reviews…</p> : reviews.isError ? (
        <p role="alert" className={panel + ' text-sm text-red-700'}>{reviews.error.message}</p>
      ) : !current ? (
        <p className={panel + ' text-sm text-stone-600'}>{manager ? 'Assigned cuts and feedback will appear here.' : 'The production team hasn’t shared a cut with you yet.'}</p>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <nav aria-label="Assigned cuts" className="min-w-0 space-y-1 overflow-y-auto rounded-2xl border border-stone-200 bg-white p-2 max-lg:max-h-52 lg:max-h-[70vh]">
            {items.map((item) => (
              <button key={item.id} type="button" aria-pressed={item.id === current.id} onClick={() => setPicked(item.id)}
                className="block w-full rounded-xl px-3 py-3 text-left hover:bg-stone-100 aria-pressed:bg-stone-900 aria-pressed:text-white">
                <span className="block truncate text-sm font-semibold">{item.title}</span>
                <span className="mt-1 block truncate text-xs opacity-80">{manager ? item.reviewer : item.channel} · {item.kind === 'film' ? 'Film' : 'Episode'} v{item.version} · {item.revokedAt ? 'Removed' : item.noteCount === 1 ? '1 note' : item.noteCount + ' notes'}</span>
              </button>
            ))}
            {reviews.hasNextPage && <button className={secondary + ' min-h-11 w-full'} onClick={() => void reviews.fetchNextPage()} disabled={reviews.isFetching}>Earlier reviews</button>}
          </nav>
          <ReviewThread key={current.id} review={current} manager={manager} />
        </div>
      )}
    </div>
  );
}

const DELIVERY = '/deliveries';
const fileSize = (bytes: string) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(Number(bytes) / 1_000_000) + ' MB';
const masterKey = (m: StudioMaster) => [m.kind, m.id, m.assetId, m.sizeBytes, m.checksum].join('/');

function ApproveMaster() {
  const { user, workspace } = useStudioSession();
  const query = useQueryClient();
  const choices = useQuery({
    queryKey: ['reviews', workspace.id, user?.id, DELIVERY, 'options'],
    queryFn: () => request<StudioMaster[]>('GET', BASE + DELIVERY + '/options'),
    refetchInterval: 20_000,
    retry: false,
  });
  const [key, setKey] = useState('');
  const selected = choices.data?.find((m) => masterKey(m) === key);
  const approve = useMutation({
    mutationFn: ({ id, kind, assetId, sizeBytes, checksum }: StudioMaster) =>
      request('POST', BASE + DELIVERY, { id, kind, assetId, sizeBytes, checksum }),
    onSuccess: () => setKey(''),
    onSettled: () => query.invalidateQueries({ queryKey: ['reviews'] }),
  });
  if (choices.isPending) return <p className="text-sm text-stone-600">Looking for finished masters…</p>;
  if (choices.isError) return <p role="alert" className="text-sm text-red-700">{choices.error.message}</p>;
  return (
    <section className={panel}>
      <h2 className="font-semibold">Approve a private download</h2>
      <p className="mt-1 text-sm text-stone-600">Only the latest full film or episode that passed its checks is eligible. A new revision needs its own approval.</p>
      {choices.data.length === 0 ? (
        <p className="mt-3 text-sm text-stone-500">No new masters are ready for approval.</p>
      ) : (
        <div className="mt-3 grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="min-w-0 text-xs font-medium text-stone-600">
            {choices.data.length === 100 ? 'Last 100 available masters' : 'Finished master'}
            <select className={input + ' min-h-11 text-stone-900'} value={selected ? key : ''} disabled={approve.isPending}
              onChange={(event) => { setKey(event.target.value); approve.reset(); }}>
              <option value="">Choose the exact version</option>
              {choices.data.map((m) => <option key={masterKey(m)} value={masterKey(m)}>{m.mock ? 'Mock · ' : ''}{m.channel} · {m.title} · {versionLabel(m)}</option>)}
            </select>
          </label>
          <button className={primary + ' min-h-11'} disabled={!selected || approve.isPending} onClick={() => selected && approve.mutate(selected)}>
            {approve.isPending ? 'Checking file…' : 'Approve download'}
          </button>
        </div>
      )}
      {selected && <p className="mt-2 break-words text-xs text-stone-600">
        {selected.mock && <strong>Mock file · </strong>}{elapsed(selected.durationMs)} · {fileSize(selected.sizeBytes)} · SHA-256 {selected.checksum.slice(0, 12)}…
      </p>}
      {approve.isError && <p role="alert" className="mt-2 text-sm text-red-700">{approve.error.message}</p>}
      {approve.isSuccess && <p role="status" className="mt-2 text-sm text-emerald-800">Download approved for this version.</p>}
    </section>
  );
}

function Delivery({ item, owner }: { item: StudioDeliveryView; owner: boolean }) {
  const path = BASE + DELIVERY + '/' + item.id;
  const query = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const withdraw = useMutation({
    mutationFn: () => request('DELETE', path, {}),
    onSuccess: () => query.invalidateQueries({ queryKey: ['reviews'] }),
  });
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-4">
      <div className="min-w-0 flex-1 basis-56">
        <p className="break-words text-xs font-medium text-stone-600">{item.mock && 'Mock · '}{item.channel} · {versionLabel(item)}</p>
        <h3 className="mt-1 break-words font-semibold">{item.title}</h3>
        <p className="mt-1 text-xs text-stone-500">Approved {new Date(item.approvedAt).toLocaleString()} · {fileSize(item.sizeBytes)}</p>
        {!item.available && <p className="mt-2 text-sm text-amber-800">This revision is superseded or unavailable.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {item.available && !confirm && <a className={secondary + ' inline-flex min-h-11 items-center'} href={path + '/master'} download>Download MP4</a>}
        {owner && !confirm && <button className={secondary + ' min-h-11'} onClick={() => setConfirm(true)}>Withdraw</button>}
        {owner && confirm && <>
          <button className={danger + ' min-h-11'} disabled={withdraw.isPending} onClick={() => withdraw.mutate()}>Withdraw download</button>
          <button className={secondary + ' min-h-11'} disabled={withdraw.isPending} onClick={() => setConfirm(false)}>Cancel</button>
        </>}
        {withdraw.isError && <p role="alert" className="text-sm text-red-700">{withdraw.error.message}</p>}
      </div>
    </li>
  );
}

function Deliveries({ owner }: { owner: boolean }) {
  const deliveries = useReviewPages<StudioDeliveryView>(DELIVERY);
  const items = deliveries.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Private delivery</h1>
        <p className="mt-1 text-sm text-stone-600">Workspace owners and producers can download approved MP4s here. This does not publish to YouTube.</p>
      </div>
      {owner && <ApproveMaster />}
      <section className={panel}>
        <h2 className="font-semibold">Approved masters</h2>
        {deliveries.isPending ? <p className="mt-2 text-sm text-stone-500">Loading downloads…</p> : deliveries.isError ? (
          <p role="alert" className="mt-2 text-sm text-red-700">{deliveries.error.message}</p>
        ) : items.length === 0 ? <p className="mt-2 text-sm text-stone-500">No downloads are approved.</p> : (
          <>
            <p className="mt-1 text-xs text-stone-500">Each file is checked before download. Large films may take a moment.</p>
            <ul className="divide-y divide-stone-200">{items.map((item) => <Delivery key={item.id} item={item} owner={owner} />)}</ul>
            {deliveries.hasNextPage && <button className={secondary + ' min-h-11'} disabled={deliveries.isFetching} onClick={() => void deliveries.fetchNextPage()}>Earlier approvals</button>}
          </>
        )}
      </section>
    </div>
  );
}

export function ReviewPage() {
  const { user, mode } = useStudioSession();
  const [delivery, setDelivery] = useState(false);
  if (mode === 'legacy') return <Deliveries owner />;
  if (user?.role !== 'OWNER' && user?.role !== 'PRODUCER') return <AssignedCuts />;
  return (
    <div className="space-y-5">
      <nav aria-label="Review tools" className="flex flex-wrap gap-2">
        <button className={(delivery ? secondary : primary) + ' min-h-11'} aria-pressed={!delivery} onClick={() => setDelivery(false)}>Feedback</button>
        <button className={(delivery ? primary : secondary) + ' min-h-11'} aria-pressed={delivery} onClick={() => setDelivery(true)}>Private delivery</button>
      </nav>
      {delivery ? <Deliveries owner={user.role === 'OWNER'} /> : <AssignedCuts />}
    </div>
  );
}
