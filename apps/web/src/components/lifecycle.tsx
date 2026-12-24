import type { AutonomyLevel, ChannelStatus, ChannelView, ProjectDetailView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { plainReason } from '../animation-plan.ts';
import { api, lifecycleApi } from '../api.ts';
import { ACTION_STATUS, CHANNEL_STATE_LINE, CHANNEL_STATE_WORDS, archiveCancelsLine, changeLine, channelActions, channelConfirm, filmConfirm, foldTargets, resumeAtLevel, type ConfirmWords, type LifecycleAction } from '../lifecycle-plan.ts';
import { levelName } from '../judge-plan.ts';
import { pill } from './ui.ts';

/**
 * The channel lifecycle on screen (dashboard package S2): a channel's state,
 * its Pause, Resume, Archive and Bring back, each behind a sheet that says
 * in plain words what will happen and what will not; and the same for
 * archiving one film. Made for a phone first: the sheet rises from the
 * bottom edge, one column, every button a full row tall enough for a thumb.
 */

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

const STATE_TONE: Record<ChannelStatus, string> = { ACTIVE: 'bg-emerald-100 text-emerald-800', PAUSED: 'bg-amber-100 text-amber-900', ARCHIVED: 'bg-stone-200 text-stone-700' };

/** A channel's state in one word. */
export function ChannelStatePill({ status }: { status: ChannelStatus }) {
  return (
    <span className={`${pill} ${STATE_TONE[status]}`} data-channel-status={status}>
      {CHANNEL_STATE_WORDS[status]}
    </span>
  );
}

const tap = 'inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40';
const quiet = `${tap} bg-white text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50`;
const strong = `${tap} bg-stone-900 text-white hover:bg-stone-800`;
const row = 'flex min-h-12 w-full items-center justify-center rounded-lg px-4 text-base font-medium disabled:cursor-not-allowed disabled:opacity-40';

function Points({ title, items, tone }: { title: string; items: readonly string[]; tone: string }) {
  return (
    <div className="mt-4">
      <h3 className="text-xs font-semibold tracking-wide text-stone-500 uppercase">{title}</h3>
      <ul className="mt-1.5 space-y-1.5 text-sm text-stone-800">
        {items.map((t) => (
          <li key={t} className="flex gap-2">
            <span aria-hidden className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${tone}`} />
            <span className="min-w-0 break-words">{t}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The sheet every lifecycle action goes through: what will happen (and what
 * this one will do on top, `also`: the queued jobs an archive cancels), what
 * will not, why it cannot be done yet (when it cannot), what the action asks
 * besides (`children`: the channel to fold into), an optional or required
 * reason, then one button that does it and one that leaves.
 */
export function ConfirmSheet({
  words,
  also = [],
  blockers = [],
  checking = false,
  pending,
  error,
  onConfirm,
  onClose,
  children,
  first,
}: {
  words: ConfirmWords;
  also?: readonly string[];
  blockers?: readonly string[];
  checking?: boolean;
  pending: boolean;
  error: string | null;
  onConfirm: (why: string) => void;
  onClose: () => void;
  children?: ReactNode;
  /** A choice shown above the confirm button, as the first way to do it (Resume at the level before the pause). */
  first?: { label: string; onConfirm: (why: string) => void };
}) {
  const [why, setWhy] = useState('');
  const titleId = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; // the page behind does not scroll under the sheet
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);
  const blocked = blockers.length > 0;
  const missingWhy = words.why === 'required' && !why.trim();
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-stone-900/50 sm:items-center sm:p-4" onClick={onClose} data-confirm-sheet>
      {/* The buttons never leave the screen: only what is above them scrolls (on a short phone the sheet is taller than
          its 92% of the screen, and Cancel was cut off at the foot). */}
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()} className="flex max-h-[92dvh] w-full max-w-md flex-col rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-left shadow-xl sm:rounded-2xl">
        <div className="-mx-5 min-h-0 flex-1 overflow-y-auto px-5 pb-1" data-confirm-body>
          <h2 id={titleId} className="text-lg font-semibold break-words text-stone-900">
            {words.title}
          </h2>
          <Points title="What happens" items={[...words.will, ...also]} tone="bg-stone-800" />
          <Points title="What does not" items={words.willNot} tone="bg-emerald-600" />
          {blocked && (
            <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950" role="alert" data-blockers>
              <p className="font-medium">It cannot be archived yet:</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {blockers.map((b) => (
                  <li key={b} className="break-words">
                    {b}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!blocked && children}
          {words.why !== 'no' && !blocked && (
            <label className="mt-4 block text-sm text-stone-800">
              {words.why === 'required' ? 'Why? (kept with the film)' : 'Why? (optional, kept with the change)'}
              <textarea rows={2} maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} className="mt-1 block w-full rounded-lg border border-stone-300 px-3 py-2 text-base" data-why />
            </label>
          )}
          {error && (
            <p className="mt-3 text-sm break-words text-red-700" role="alert">
              {plainReason(error)}
            </p>
          )}
        </div>
        <div className="mt-4 flex shrink-0 flex-col gap-2" data-confirm-foot>
          {!blocked && first && (
            <button type="button" className={`${row} bg-stone-900 text-white hover:bg-stone-800`} disabled={pending || checking || missingWhy} onClick={() => first.onConfirm(why.trim())} data-confirm-first>
              {pending ? words.doing : first.label}
            </button>
          )}
          {!blocked && (
            <button
              type="button"
              className={`${row} ${first ? 'bg-white text-stone-900 ring-1 ring-stone-400 hover:bg-stone-50' : 'bg-stone-900 text-white hover:bg-stone-800'}`}
              disabled={pending || checking || missingWhy}
              onClick={() => onConfirm(why.trim())}
              data-confirm
            >
              {pending ? words.doing : checking ? 'Checking…' : words.confirm}
            </button>
          )}
          <button type="button" className={`${row} bg-white text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50`} onClick={onClose} data-cancel>
            {blocked ? 'Close' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
}

type ChannelRef = { slug: string; name: string; status: ChannelStatus; levelBeforePause?: AutonomyLevel | null };

function ChannelConfirm({ channel, action, onClose }: { channel: ChannelRef; action: LifecycleAction; onClose: () => void }) {
  const queryClient = useQueryClient();
  // What would refuse an archive right now, and how many queued jobs it would cancel, asked before the owner confirms
  // (the server checks again when they do).
  const asked = action === 'archive';
  const view = useQuery({ queryKey: ['channels', 'one', channel.slug], queryFn: () => lifecycleApi.channel(channel.slug), enabled: asked, refetchOnMount: 'always' });
  // The channel this one is folded into, if the owner names one: any other active channel of theirs.
  const others = useQuery({ queryKey: ['channels', 'lifecycle', false], queryFn: () => lifecycleApi.channels(false), enabled: asked });
  const targets = foldTargets(others.data?.items ?? [], channel.slug);
  const [foldInto, setFoldInto] = useState('');
  // Resume when the pause recorded a level above L0 (KI-365): "Resume at L1, as before the pause" first, Resume at L0 second.
  const level = action === 'resume' ? (channel.levelBeforePause ?? null) : null;
  const change = useMutation({
    mutationFn: ({ reason, restore }: { reason: string; restore: boolean }) =>
      lifecycleApi.setChannelStatus(channel.slug, { status: ACTION_STATUS[action], ...(reason ? { reason } : {}), ...(asked && foldInto ? { foldedInto: foldInto } : {}), ...(restore ? { restoreLevel: true as const } : {}) }),
    onSuccess: () => {
      // A status change is seen on every page (lists, pickers, the inbox, the autonomy level): all of them read again.
      void queryClient.invalidateQueries();
      onClose();
    },
  });
  const cancels = asked ? archiveCancelsLine(view.data?.archiveCancels ?? 0) : null;
  const restoring = level ? resumeAtLevel(channel.name, level) : null;
  const words = restoring ?? channelConfirm(action, channel.name);
  return (
    <ConfirmSheet
      words={words}
      also={cancels ? [cancels] : []}
      blockers={asked ? (view.data?.archiveBlockers ?? []) : []}
      checking={asked && view.isFetching}
      pending={change.isPending}
      error={change.error?.message ?? null}
      onConfirm={(reason) => change.mutate({ reason, restore: false })}
      onClose={onClose}
      {...(restoring ? { first: { label: restoring.restore, onConfirm: (reason: string) => change.mutate({ reason, restore: true }) } } : {})}
    >
      {asked && targets.length > 0 && (
        <label className="mt-4 block text-sm text-stone-800">
          Fold into (optional)
          <select value={foldInto} onChange={(e) => setFoldInto(e.target.value)} className="mt-1 block min-h-11 w-full rounded-lg border border-stone-300 bg-white px-3 text-base" data-fold-into>
            <option value="">No other channel</option>
            {targets.map((t) => (
              <option key={t.slug} value={t.slug}>
                {t.name}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-stone-500">The channel its work goes on in. This channel’s page will say so, with a link. Nothing is moved.</span>
        </label>
      )}
    </ConfirmSheet>
  );
}

/** The actions a channel offers in its state (all of them, or only those named), each behind its confirm sheet. */
export function ChannelActions({ channel, only }: { channel: ChannelRef; only?: readonly LifecycleAction[] }) {
  const [open, setOpen] = useState<LifecycleAction | null>(null);
  const actions = channelActions(channel.status).filter((a) => !only || only.includes(a));
  if (actions.length === 0) return null;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <button key={a} type="button" className={`${a === 'resume' || a === 'bring-back' ? strong : quiet} min-w-28 flex-1 sm:flex-none`} onClick={() => setOpen(a)} data-channel-action={a}>
            {channelConfirm(a, channel.name).button}
          </button>
        ))}
      </div>
      {open && <ChannelConfirm channel={channel} action={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** On a channel's own page: that it is paused or archived, since when and why, and the one way back. Nothing for an active channel. */
export function ChannelStateBanner({ channel }: { channel: ChannelView }) {
  if (channel.status === 'ACTIVE') return null;
  const paused = channel.status === 'PAUSED';
  const since = changeLine(channel.lastChange?.to === channel.status ? channel.lastChange : null, day);
  return (
    <section className={`space-y-3 rounded-lg border p-4 ${paused ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-stone-300 bg-stone-100 text-stone-900'}`} role="status" data-channel-state={channel.status}>
      <div>
        <p className="text-base font-semibold">{paused ? 'This channel is paused' : 'This channel is archived'}</p>
        <p className="mt-1 text-sm">{CHANNEL_STATE_LINE[channel.status]}</p>
        {paused && <p className="mt-1 text-sm">It stays on Manual while it is paused.{channel.levelBeforePause ? ` It was on ${levelName(channel.levelBeforePause)} before: Resume offers it back.` : ''}</p>}
        {channel.foldedInto && (
          <p className="mt-1 text-sm">
            Folded into{' '}
            <Link to={`/channels/${channel.foldedInto.slug}`} className="font-medium underline">
              {channel.foldedInto.name}
            </Link>
            {/[?!.]$/.test(channel.foldedInto.name) ? '' : '.'}
          </p>
        )}
        {since && <p className="mt-1 text-xs break-words opacity-80">{since}</p>}
      </div>
      <ChannelActions channel={channel} only={[paused ? 'resume' : 'bring-back']} />
    </section>
  );
}

// ── One film ─────────────────────────────────────────────────────────────────

function FilmConfirm({ project: p, action, onClose }: { project: ProjectDetailView; action: 'archive' | 'bring-back'; onClose: () => void }) {
  const queryClient = useQueryClient();
  // What would refuse the archive right now (a job queued or running, a video waiting to upload), asked before the
  // owner confirms, as the channel's sheet does. The server checks again when they do.
  const asked = action === 'archive';
  const check = useQuery({ queryKey: ['project', p.id, 'archive-check'], queryFn: () => api.project(p.id), enabled: asked, refetchOnMount: 'always', gcTime: 0 });
  const change = useMutation({
    mutationFn: (reason: string) => (action === 'archive' ? lifecycleApi.archiveProject(p.id, reason) : lifecycleApi.unarchiveProject(p.id)),
    onSuccess: () => {
      void queryClient.invalidateQueries();
      onClose();
    },
  });
  return (
    <ConfirmSheet
      words={filmConfirm(action, p.title)}
      blockers={asked ? (check.data?.archiveBlockers ?? []) : []}
      checking={asked && check.isFetching}
      pending={change.isPending}
      error={change.error?.message ?? null}
      onConfirm={(reason) => change.mutate(reason)}
      onClose={onClose}
    />
  );
}

/**
 * At the top of a film's page: that it is archived (who, why, and Bring
 * back), or that its channel is paused or archived and so nothing starts on
 * it. Nothing otherwise.
 */
export function FilmHoldBanner({ project: p }: { project: ProjectDetailView }) {
  const [open, setOpen] = useState(false);
  // Only a film is archived and brought back here: an episode's project is held by its episode, and says so on its own pages.
  if (p.kind === 'FILM' && p.archivedAt) {
    const event = p.events.find((e) => e.type === 'PROJECT_ARCHIVED');
    return (
      <section className="mt-3 space-y-3 rounded-lg border border-stone-300 bg-stone-100 p-4 text-stone-900" role="status" data-film-archived>
        <div>
          <p className="text-base font-semibold">This film is archived</p>
          <p className="mt-1 text-sm">It is out of the project list and the inbox, and nothing starts on it. Nothing was deleted.</p>
          <p className="mt-1 text-xs break-words text-stone-600">{event ? `${event.message} · ${day(event.createdAt)}` : `Archived on ${day(p.archivedAt)}`}</p>
        </div>
        <button type="button" className={`${strong} w-full sm:w-auto`} onClick={() => setOpen(true)} data-film-action="bring-back">
          Bring back
        </button>
        {open && <FilmConfirm project={p} action="bring-back" onClose={() => setOpen(false)} />}
      </section>
    );
  }
  if (p.channel && p.channel.status !== 'ACTIVE') {
    const paused = p.channel.status === 'PAUSED';
    return (
      <p className={`mt-3 rounded-lg border p-3 text-sm ${paused ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-stone-300 bg-stone-100 text-stone-900'}`} role="status" data-film-channel-held={p.channel.status}>
        Its channel,{' '}
        <Link to={`/channels/${p.channel.slug}`} className="font-medium underline">
          {p.channel.name}
        </Link>
        , is {paused ? 'paused' : 'archived'}: nothing new starts on this film until the channel is {paused ? 'resumed' : 'brought back'}.{paused ? ' Work already running finishes.' : ''}
      </p>
    );
  }
  return null;
}

/** At the foot of a film's page: archive it, with a reason. Nothing for an archived film or an episode's project. */
export function ArchiveFilmAction({ project: p }: { project: ProjectDetailView }) {
  const [open, setOpen] = useState(false);
  if (p.kind !== 'FILM' || p.archivedAt) return null;
  return (
    <section className="rounded-lg border border-stone-200 bg-white p-4" data-archive-film>
      <h2 className="text-sm font-semibold text-stone-900">Archive</h2>
      <p className="mt-1 text-xs text-stone-500">Finished with this film? Archive it: it leaves your lists and starts nothing. Nothing is deleted, and you can bring it back.</p>
      <button type="button" className={`${quiet} mt-3 w-full sm:w-auto`} onClick={() => setOpen(true)} data-film-action="archive">
        Archive this film
      </button>
      {open && <FilmConfirm project={p} action="archive" onClose={() => setOpen(false)} />}
    </section>
  );
}

/** "Show archived (2)" under a list, and "Hide archived" once they are shown. Nothing when there is none. */
export function ArchivedToggle({ shown, count, onToggle }: { shown: boolean; count: number; onToggle: () => void }) {
  if (!shown && count === 0) return null;
  return (
    <button type="button" className={`${quiet} w-full sm:w-auto`} onClick={onToggle} aria-pressed={shown} data-show-archived>
      {shown ? 'Hide archived' : `Show archived (${count})`}
    </button>
  );
}
