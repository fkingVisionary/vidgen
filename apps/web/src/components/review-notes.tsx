import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, type ReviewNoteView } from '../api.ts';
import { AREA_WORDS, RULE_AREAS, guessArea, plainReason } from '../animation-plan.ts';
import { formatDate } from '../format.ts';
import { danger, input, primary, secondary } from './ui.ts';

/** The queries a note, a rule or a dismissal makes stale (a rule is a newer guide version a project may adopt). */
const KEYS = ['review-notes', 'channel-guide', 'channels', 'project-guide'];

export function useChannelChange<T, R>(fn: (arg: T) => Promise<R>, onDone?: (r: R) => void) {
  const queryClient = useQueryClient();
  return useMutation<R, Error, T>({
    mutationFn: fn,
    onSuccess: (r) => {
      for (const key of KEYS) void queryClient.invalidateQueries({ queryKey: [key] });
      onDone?.(r);
    },
  });
}

/**
 * One review note: open, it can become a rule of the channel's guide — the
 * area chosen and the note rewritten as a general rule — or be dismissed;
 * otherwise it says what became of it. Every rule makes a new guide
 * version; each video keeps the version it is pinned to until it adopts one.
 */
export function ReviewNoteItem({ note, channelName, showTarget = false, touch = false }: { note: ReviewNoteView; channelName: string; showTarget?: boolean; touch?: boolean }) {
  // On a phone-first page (`touch`): every tap at least 44 px tall.
  const tap = touch ? ' min-h-11' : '';
  const [ruling, setRuling] = useState(false);
  const [area, setArea] = useState(() => guessArea(note.text));
  const [text, setText] = useState(note.text);
  const rule = useChannelChange(() => api.noteToRule(note.id, { area, ...(text.trim() && text.trim() !== note.text ? { text: text.trim() } : {}) }), () => setRuling(false));
  const dismiss = useChannelChange(() => api.dismissNote(note.id));
  const error = rule.error ?? dismiss.error;
  return (
    <li className="space-y-2 rounded-md border border-stone-200 bg-white p-3 text-sm" data-note={note.id} data-note-status={note.status}>
      <p className="break-words whitespace-pre-wrap text-stone-900">{note.text}</p>
      <p className="text-xs text-stone-500">
        {note.author} · {formatDate(note.createdAt)}
        {showTarget && note.target.kind === 'render' && note.projectId && (
          <>
            {' · '}
            <Link to={`/projects/${note.projectId}/animation?render=${note.target.ref}`} className="inline-flex min-h-6 items-center underline">
              on a render
            </Link>
          </>
        )}
      </p>
      {note.status === 'RULED' && <p className="text-xs font-medium text-emerald-800">Made a rule of {channelName}’s guide{note.resolvedAt ? ` on ${formatDate(note.resolvedAt)}` : ''}.</p>}
      {note.status === 'DISMISSED' && <p className="text-xs text-stone-500">Dismissed{note.resolvedAt ? ` on ${formatDate(note.resolvedAt)}` : ''}: it did not become a rule.</p>}
      {note.status === 'OPEN' && !ruling && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary + tap} onClick={() => setRuling(true)}>
            Make it a rule…
          </button>
          <button type="button" className={danger + tap} disabled={dismiss.isPending} onClick={() => dismiss.mutate(undefined)}>
            Dismiss
          </button>
        </div>
      )}
      {note.status === 'OPEN' && ruling && (
        <form
          className="space-y-2 rounded-md bg-stone-50 p-2"
          data-rule-form
          onSubmit={(e) => {
            e.preventDefault();
            rule.mutate(undefined);
          }}
        >
          <p className="text-xs text-stone-600">A rule is general: write it so it holds for every video of the channel, not only this one. Planners and the automatic checks read it on every video.</p>
          <label className="block">
            <span className="block text-xs text-stone-500">Area</span>
            <select value={area} onChange={(e) => setArea(e.target.value as typeof area)} className={input + tap} aria-label="Area">
              {RULE_AREAS.map((a) => (
                <option key={a} value={a}>
                  {AREA_WORDS[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="block text-xs text-stone-500">Rule</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={1000} className={input} aria-label="Rule" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary + tap} disabled={rule.isPending || !text.trim()}>
              Make this a rule for {channelName}
            </button>
            <button type="button" className={secondary + tap} onClick={() => setRuling(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && <p className="text-xs break-words text-red-700">{plainReason(error.message)}</p>}
    </li>
  );
}
