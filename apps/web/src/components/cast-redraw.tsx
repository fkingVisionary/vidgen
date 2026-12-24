import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { plainReason, triedWords, type RedrawChoice } from '../animation-plan.ts';
import { api } from '../api.ts';
import { input, secondary, summary } from './ui.ts';

/**
 * KI-966: "Draw it again" on a drawing of the cast library. It asks only: the next video that uses the drawing makes it
 * once more, told what is wrong, and its price on the Animation page counts it. Asked for, it says so and can be taken back.
 */
export function CastRedraw({ channelRef, name, choices, canAsk }: { channelRef: string; name: string; choices: RedrawChoice[]; canAsk: boolean }) {
  const qc = useQueryClient();
  const [id, setId] = useState(choices[0]?.id ?? '');
  const [note, setNote] = useState('');
  const send = useMutation({
    mutationFn: (a: { choice: RedrawChoice; note: string | null }) => api.redrawCast(channelRef, { kind: a.choice.kind, id: a.choice.id, note: a.note }),
    onSuccess: () => {
      setNote('');
      // The price on the Animation page counts what was asked for.
      void qc.invalidateQueries({ queryKey: ['animation-estimate'] });
      return qc.invalidateQueries({ queryKey: ['cast', channelRef] });
    },
  });
  const several = choices.length > 1;
  const open = choices.filter((c) => !c.redraw?.asked);
  const chosen = open.find((c) => c.id === id) ?? open[0];
  const tried = choices.flatMap((c) => {
    const words = c.redraw?.asked ? null : triedWords(c.redraw);
    return words ? [{ id: c.id, words: several ? `${c.label}: ${words}` : words }] : [];
  });
  const ready = note.trim().length >= 3;
  return (
    <div className="space-y-1 text-xs" data-redraw={choices[0]?.id}>
      {choices
        .filter((c) => c.redraw?.asked)
        .map((c) => (
          <div key={c.id} className="space-y-1 rounded-md bg-amber-50 p-2 text-amber-950" data-redraw-asked={c.id}>
            <p className="break-words">
              {several && <span className="font-medium">{c.label}: </span>}
              The next video that uses it draws it again: “{c.redraw!.asked!.note}”
            </p>
            {canAsk && (
              <button type="button" className={`${summary} min-h-11`} disabled={send.isPending} onClick={() => send.mutate({ choice: c, note: null })} aria-label={`Keep ${name} as it is after all`}>
                Keep it as it is
              </button>
            )}
          </div>
        ))}
      {tried.map((t) => (
        <p key={t.id} className="break-words text-stone-600" data-redraw-tried={t.id}>
          {t.words}
        </p>
      ))}
      {canAsk && chosen && (
        <details>
          <summary className={`${summary} min-h-11`}>Draw it again</summary>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready) send.mutate({ choice: chosen, note: note.trim() });
            }}
          >
            {open.length > 1 && (
              <label className="block">
                <span className="block text-stone-500">Which drawing</span>
                <select className={`${input} min-h-11`} value={chosen.id} onChange={(e) => setId(e.target.value)}>
                  {open.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block">
              <span className="block text-stone-500">What is wrong with it</span>
              <textarea className={input} rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder={chosen.kind === 'set' ? 'The window floats in the air' : chosen.kind === 'prop' ? 'It has three wheels' : 'The left hand has six fingers'} />
            </label>
            <p className="text-stone-500">Nothing is drawn or charged now. The next video that uses it makes it once more, and its price counts it. If the new one fails its check, this one stays.</p>
            <button type="submit" className={`${secondary} min-h-11`} disabled={!ready || send.isPending}>
              Ask for a new drawing
            </button>
          </form>
        </details>
      )}
      {send.error && <p className="break-words text-red-700">{plainReason(send.error.message)}</p>}
    </div>
  );
}
