import type { BillingOrder, OrderExperience, OrderFeedback, StudioDirection, StudioKit, StudioMemoryView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { request } from './api.ts';
import { formatDate } from './format.ts';
import { useStudioSession } from './studio-account.tsx';
import { useBilling } from './studio-billing.ts';
import { sceneTime } from './studio-creator.ts';
import { Avoid, DirectionFields, DirectionSummary, Suggestions, hint, primary, remove, secondary } from './studio-memory-fields.tsx';
import { applyDirection, blankDirection, cleanDirection, directionIssue, notesIssue, uniqueNotes } from './studio-memory-model.ts';
import { orderPath, ordersUrl } from './studio-orders.ts';
import { cleanKit } from './studio-wizard-data.ts';

export { DirectionSummary };

const memoryUrl = ordersUrl + '/memory';
function useScope() {
  const { workspace, user } = useStudioSession();
  return {
    client: workspace.kind === 'customer' && user?.role === 'CLIENT' && (workspace.billing === 'sandbox' || workspace.billing === 'stripe_test'),
    key: ['studio-memory', workspace.id, user?.id],
    member: user?.id,
  };
}

function useMemory() {
  const scope = useScope();
  const profile = useQuery({
    queryKey: scope.key, queryFn: () => request<StudioMemoryView>('GET', memoryUrl),
    enabled: scope.client, retry: false,
  });
  return { profile, allowed: scope.client };
}

/** Both writes advance the account version. Never mix edits across different reads. */
function useMemoryWrite<T>(path: string, reset: () => void) {
  const queryClient = useQueryClient();
  const { key } = useScope();
  return useMutation({
    mutationFn: (data: T) => request<StudioMemoryView>('POST', path, data),
    retry: false, networkMode: 'always',
    onSuccess: async view => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<StudioMemoryView>(key, old => old && old.version > view.version ? old : view);
      await queryClient.invalidateQueries({ queryKey: [...key, 'experience'] });
      reset();
    },
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}

function TryAgain({ retry, area = 'your profile' }: { retry: () => void; area?: string }) {
  return (
    <p role="alert" className="text-sm text-red-800">
      We couldn’t load {area}. <button type="button" className="min-h-11 font-medium underline" onClick={retry}>Try again</button>
    </p>
  );
}

function Stale({ reset }: { reset: () => void }) {
  return (
    <p role="alert" className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-950">
      Your profile or rating has a newer saved version. Copy any edits you want to keep before reloading.{' '}
      <button type="button" className="min-h-11 font-semibold underline" onClick={reset}>Discard my edits and reload</button>
    </p>
  );
}

function ProfileEditor({ data }: { data: StudioMemoryView }) {
  const [edit, setEdit] = useState<{ version: number; profile: StudioDirection; suggested: boolean } | null>(null);
  const [clear, setClear] = useState<number | null>(null);
  function reset() { setEdit(null); setClear(null); }
  const write = useMemoryWrite<{ version: number; profile: StudioDirection | null }>(memoryUrl, reset);
  const value = edit?.profile ?? data.profile ?? blankDirection;
  const stale = (edit?.version ?? clear ?? data.version) !== data.version;
  const cleaned = cleanDirection(value);
  const dirty = !!cleaned && JSON.stringify(cleaned) !== JSON.stringify(data.profile && cleanDirection(data.profile));
  function change(profile: StudioDirection, suggested = false) {
    write.reset();
    setClear(null);
    setEdit({ profile, suggested, version: edit?.version ?? data.version });
  }
  return (
    <fieldset disabled={write.isPending} className="min-w-0 space-y-5 border-t border-black/10 p-4 sm:p-6">
      <div className="grid min-w-0 gap-6 md:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <DirectionFields value={value} change={change} />
        <aside className="min-w-0 space-y-5 text-sm">
          <div className="space-y-2 rounded-xl bg-[#edf7f2] p-4 text-[#135649]">
            <h3 className="font-semibold">You choose what carries over</h3>
            <p className="text-[13px] leading-relaxed">Save your preferences here. Use a copy in the Brand step of a new project, then review exactly what the studio will receive.</p>
            <p className="text-[13px] leading-relaxed">Clearing your profile leaves previous briefs, drafts, ratings and your brand kit intact. Remove a rating from its project.</p>
          </div>
          <Suggestions items={data.suggestions} apply={patch => change(applyDirection(value, patch), true)} />
          {edit?.suggested && !stale && <p role="status" className={hint}>{dirty ? 'Suggestion applied. Review your preferences before saving.' : 'Your profile already uses this suggestion.'}</p>}
          {data.ratings.count > 0 && <p className={hint}>
            Your average rating <strong className="text-[#13253a]">{data.ratings.average?.toFixed(1)} / 5</strong> across {data.ratings.count} {data.ratings.count === 1 ? 'video' : 'videos'}.
          </p>}
        </aside>
      </div>
      {stale ? <Stale reset={() => { reset(); write.reset(); }} /> : clear !== null ? (
        <div className="flex flex-wrap items-center gap-x-5 rounded-xl bg-red-50 p-3 text-sm">
          <span>Remove your saved creative profile?</span>
          <button type="button" className={remove} onClick={() => write.mutate({ profile: null, version: clear })}>Confirm removal</button>
          <button type="button" className={secondary} onClick={() => setClear(null)}>Keep profile</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <button type="button" className={primary} disabled={!dirty || !!directionIssue(value)}
            onClick={() => cleaned && write.mutate({ profile: cleaned, version: edit?.version ?? data.version })}>
            {write.isPending ? 'Saving…' : 'Save profile'}
          </button>
          {edit && <button type="button" className={secondary} onClick={() => { reset(); write.reset(); }}>Reset changes</button>}
          {data.profile && <button type="button" className={remove} onClick={() => { write.reset(); setClear(data.version); }}>Clear profile</button>}
          {write.isSuccess && <p className={hint} role="status">{data.profile ? 'Profile saved.' : 'Profile cleared.'}</p>}
        </div>
      )}
      {write.isError && !stale && <p className="text-sm text-red-800" role="alert">{write.error.message}</p>}
    </fieldset>
  );
}

export function CreativeProfile() {
  const { profile, allowed } = useMemory();
  if (!allowed) return null;
  const count = profile.data?.suggestions.length ?? 0;
  return (
    <details className="creator-card group min-w-0 wrap-anywhere">
      <summary className="flex min-h-16 list-none items-center gap-3 rounded-2xl p-4 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#daf2e9] text-[#086454]">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
            <path d="M3 5h5m4 0h9M3 12h12m4 0h2M3 19h2m4 0h12" />
            <circle cx="10" cy="5" r="2"/><circle cx="17" cy="12" r="2"/><circle cx="7" cy="19" r="2"/>
          </svg>
        </span>
        <span className="min-w-0 grow">
          <strong className="block text-base font-semibold tracking-tight">Creative profile</strong>
          <span className={hint}>{profile.data?.profile ? 'Edit your saved preferences' : 'Keep your cast, pacing and style consistent'}</span>
        </span>
        {!!count && <span className="hidden rounded-full bg-[#edf7f2] px-3 py-1 text-xs font-semibold text-[#087867] sm:block">
          {count} {count === 1 ? 'suggestion' : 'suggestions'}
        </span>}
        <svg aria-hidden className="shrink-0 group-open:rotate-180" width="18" height="18" viewBox="0 0 18 18"><path d="m4 7 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="1.7" /></svg>
      </summary>
      {profile.data ? <ProfileEditor data={profile.data} /> : <div className="px-5 pb-4">
        {profile.isError ? <TryAgain retry={() => void profile.refetch()} /> : <p className={hint} role="status">Loading your profile…</p>}
      </div>}
    </details>
  );
}

/** Profile reads are optional and never silently change the draft, including after a refresh. */
export function BriefDirection({ direction, change, useKit }: {
  direction?: StudioDirection; change: (direction?: StudioDirection) => void; useKit: (kit: StudioKit) => void;
}) {
  const { profile, allowed } = useMemory();
  const [message, setMessage] = useState('');
  if (!allowed) return null;
  const saved = profile.data?.profile;
  const items = profile.data?.suggestions ?? [];
  return (
    <section className="min-w-0 space-y-3 rounded-xl border border-[#cfe6de] bg-[#f2faf6] p-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">Creative direction</h3>
        <p className={hint}>Set the structure, pacing, recurring characters and things to avoid for this video.</p>
      </div>
      {profile.isError && <TryAgain retry={() => void profile.refetch()} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {saved && <button type="button" className={secondary} onClick={() => { change(applyDirection(undefined, saved)); setMessage('Profile copied to this brief. Review the details below.'); }}>
          {direction ? 'Replace with saved profile' : 'Use my profile'}
        </button>}
        {direction ?
          <button type="button" className={remove} onClick={() => { change(); setMessage('Direction removed from this brief.'); }}>Remove direction</button> :
          <button type="button" className="min-h-11 text-sm font-semibold text-[#087867] hover:underline" onClick={() => { change(blankDirection); setMessage(''); }}>Add direction</button>}
      </div>
      {items.length > 0 && <details>
        <summary className="min-h-11 py-3 text-sm font-semibold">Suggestions for this video ({items.length})</summary>
        <Suggestions items={items} apply={patch => { change(applyDirection(direction, patch)); setMessage('Suggestion applied to this brief.'); }}
          useKit={kit => { useKit(cleanKit(kit)); setMessage('Brand kit copied to this brief.'); }} />
      </details>}
      {message && <p className={hint} role="status">{message}</p>}
      {direction && <DirectionFields value={direction} change={value => { change(value); setMessage(''); }} />}
    </section>
  );
}

type FeedbackEdit = { version: number; feedback: OrderFeedback; remember: boolean };
const empty: OrderFeedback = { score: 0, note: '', dislikes: [] };
const scale = ['Choose a rating', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

function DeliveryRating({ data }: { data: OrderExperience }) {
  const [edit, setEdit] = useState<FeedbackEdit | null>(null);
  const [clear, setClear] = useState<number | null>(null);
  function reset() { setEdit(null); setClear(null); }
  const write = useMemoryWrite<FeedbackEdit | { version: number; feedback: null; remember: false }>(orderPath(data.id) + '/experience', reset);
  const stale = (edit?.version ?? clear ?? data.version) !== data.version;
  const { score, note, dislikes } = edit?.feedback ?? data.feedback ?? empty;
  const tags = uniqueNotes(dislikes);
  const remember = !!edit?.remember && tags.length > 0;
  function change(patch: Partial<OrderFeedback>, remember = !!edit?.remember) {
    setClear(null);
    write.reset();
    const feedback = { score, note, dislikes, ...patch };
    setEdit({ version: edit?.version ?? data.version, feedback, remember: remember && uniqueNotes(feedback.dislikes).length > 0 });
  }
  return (
    <fieldset className="min-w-0 space-y-3" disabled={write.isPending}>
      <legend className="text-base font-semibold tracking-tight">How was your video?</legend>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3">
        <div className="flex" role="group" aria-label="Video rating">
          {[1, 2, 3, 4, 5].map(n => (
            <button key={n} type="button" aria-label={n + ' out of 5'} aria-pressed={n === score} onClick={() => change({ score: n })}
              className="grid size-11 place-items-center rounded-lg text-[#087867] hover:bg-[#edf7f2]">
              <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"
                fill={n <= score ? 'currentColor' : 'none'}>
                <path d="m12 2 3.13 6.42 7.07 1.01-5.1 4.93 1.2 7.04-6.3-3.3-6.3 3.3 1.2-7.04-5.1-4.93 7.07-1.01Z" />
              </svg>
            </button>
          ))}
        </div>
        <span className={hint} aria-live="polite">{scale[score]}</span>
      </div>
      {edit ? <>
        <label className="block text-sm font-semibold">
          What worked or could be better?
          <textarea maxLength={1000} rows={3} className="mt-2 block w-full resize-y rounded-xl border border-[#ccd4d5] p-3 text-base font-normal"
            placeholder="Optional feedback about this video" value={note} onChange={e => change({ note: e.target.value })} />
        </label>
        <Avoid limit={6} value={dislikes} change={dislikes => change({ dislikes })} />
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold">
          <input type="checkbox" className="size-5 shrink-0 accent-[#087867]" disabled={!tags.length} checked={remember}
            onChange={e => change({}, e.target.checked)} />
          Remember these exclusions in my creative profile
        </label>
        <p className={hint}>Checking this adds the list to your profile. You choose when to use it. Your rating can inform future suggestions.</p>
      </> : data.feedback ? (
        <div className="space-y-2 text-sm">
          {data.feedback.note && <p className="whitespace-pre-wrap">{data.feedback.note}</p>}
          {!!tags.length && <p className={hint}>Things to avoid · {tags.join(' · ')}</p>}
        </div>
      ) : <p className={hint}>Your rating helps us suggest a style for future videos. Your delivery stays the same.</p>}
      {stale ? <Stale reset={() => { reset(); write.reset(); }} /> : clear !== null ? (
        <div className="space-y-1 rounded-xl bg-red-50 p-3 text-sm">
          <p>Delete this rating and feedback? Exclusions previously saved in your profile will stay there.</p>
          <div className="flex flex-wrap gap-x-5">
            <button type="button" className={remove} onClick={() => write.mutate({ version: clear, feedback: null, remember: false })}>Delete rating</button>
            <button type="button" className={secondary} onClick={() => setClear(null)}>Keep rating</button>
          </div>
        </div>
      ) : edit || data.feedback ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {edit ? <>
            <button type="button" className={primary} disabled={!score || !!notesIssue(dislikes, 6)}
              onClick={() => write.mutate({ version: edit.version, feedback: { score, note: note.trim(), dislikes: tags }, remember })}>
              {write.isPending ? 'Saving…' : 'Save rating'}
            </button>
            <button type="button" className={secondary} onClick={() => { reset(); write.reset(); }}>Cancel edits</button>
          </> : <>
            <button type="button" className={secondary} onClick={() => change({})}>Edit feedback</button>
            <button type="button" className={remove} onClick={() => { write.reset(); setClear(data.version); }}>Remove rating</button>
          </>}
        </div>
      ) : null}
      {write.isSuccess && <p className={hint} role="status">{write.variables.feedback ? write.variables.remember ?
        'Rating saved. Exclusions added to your creative profile.' : 'Rating saved.' : 'Rating removed.'}</p>}
      {write.isError && !stale && <p role="alert" className="text-sm text-red-800">{write.error.message}</p>}
    </fieldset>
  );
}

function Experience({ order }: { order: BillingOrder }) {
  const { key, member } = useScope();
  const account = useBilling();
  const closing = account.data?.accounts.find(row => row.id === member)?.deletionRequestedAt;
  const history = useQuery({
    queryKey: [...key, 'experience', order.id, order.revisionsUsed, order.status],
    queryFn: () => request<OrderExperience>('GET', orderPath(order.id) + '/experience'),
    retry: false,
  });
  if (history.isError) return <TryAgain area="project feedback" retry={() => void history.refetch()} />;
  if (!history.data || history.data.id !== order.id) return null;
  const { revisions } = history.data;
  return (
    <div className="min-w-0 space-y-4 border-t border-black/10 pt-4 wrap-anywhere">
      {order.status === 'DELIVERED' && order.deliveredAt && !!order.approvedVersion && !closing && <DeliveryRating data={history.data} />}
      {!!revisions.length && <details>
        <summary className="min-h-11 py-3 text-sm font-semibold">Revision history ({revisions.length})</summary>
        <ol className="space-y-3">
          {revisions.map(({ version, createdAt, notes, sceneEdits }) => (
            <li className="space-y-2 rounded-xl bg-[#f8f7f3] p-4 text-sm" key={version}>
              <p className="flex flex-wrap justify-between gap-2">
                <strong>Feedback on preview {version}</strong>
                <time className={hint} dateTime={createdAt}>{formatDate(createdAt)}</time>
              </p>
              {notes && <p className="whitespace-pre-wrap">{notes}</p>}
              {!notes && !sceneEdits.length && <p className={hint}>The original notes are unavailable.</p>}
              {sceneEdits.map(({ second, note }) => (
                <p className="flex items-start gap-3 whitespace-pre-wrap" key={second}>
                  <span className="shrink-0 font-semibold text-[#087867] tabular-nums">{sceneTime(second)}</span>
                  {note}
                </p>
              ))}
            </li>
          ))}
        </ol>
      </details>}
    </div>
  );
}

export function OrderMemory({ order }: { order: BillingOrder }) {
  const { member, client } = useScope();
  if (!client || order.memberId !== member || (order.status !== 'DELIVERED' && !order.revisionsUsed)) return null;
  return <Experience key={order.id} order={order} />;
}
