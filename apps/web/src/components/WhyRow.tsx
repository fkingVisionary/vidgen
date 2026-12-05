import { WHY_CHIPS, WHY_WORDS, whyChipsFor, type DecisionReasonInput, type DecisionRef, type WhyChipKey } from '@docengine/core';
import { useRef, useState, useSyncExternalStore } from 'react';
import { decisionsApi } from '../api.ts';

/**
 * The one-tap "Why?" row (docs/design/LEARNING_LOOP.md §3.4): after a decision, never before it; three or four chips
 * and "Say more…" (one line); Skip in one tap. It never blocks anything: the decision is made already, and a reason
 * that cannot be saved is said in one plain line and let go. Each tap saves what is chosen at once.
 *
 * A row stays while the page moves on under it (Watch and approve becomes the upload, Gate 1 becomes the episode's
 * progress): the decision a route answered is remembered here by the page's scope (`rememberWhy`), and the row's
 * answer by decision, in memory only (a reload drops the row; the reason saved stays). Where a reason is required
 * (Gate 1's "Not these", Gate 2's "Not this one"), the chips sit in the form above its line (`WhyChips`) and are
 * sent after the decision (`sendWhyTags`).
 */

interface Answer {
  tags: WhyChipKey[];
  words: string;
  /** The words last saved (Save is offered again only once they change). */
  savedWords?: string;
  saying: boolean;
  state: 'open' | 'saved' | 'failed' | 'closed';
}
const EMPTY: Answer = { tags: [], words: '', saying: false, state: 'open' };

const answers = new Map<string, Answer>();
const pending = new Map<string, { decision: DecisionRef; chips: WhyChipKey[]; question: string }>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** After a decision a route answered: show its "Why?" row on the page `scope` (only when the record asks it). */
export function rememberWhy(scope: string, decision: DecisionRef | null | undefined, chips: readonly WhyChipKey[], question?: string): void {
  if (!decision?.ask) return;
  pending.set(scope, { decision, chips: [...chips], question: question ?? (decision.overruled ? WHY_WORDS.overruled : WHY_WORDS.question) });
  emit();
}

/** The row of the decision just made on this page, if any. */
export function PendingWhy({ scope }: { scope: string }) {
  const p = useSyncExternalStore(subscribe, () => pending.get(scope));
  if (!p) return null;
  return (
    <WhyRow
      key={p.decision.id}
      decision={p.decision}
      chips={p.chips}
      question={p.question}
      onClosed={() => {
        pending.delete(scope);
        emit();
      }}
    />
  );
}

/** Chips for a decision made with a required reason: chosen in its form, sent after it (`sendWhyTags`). */
export function WhyChips({ chips, selected, onChange, label = WHY_WORDS.requiredLead }: { chips: readonly WhyChipKey[]; selected: readonly WhyChipKey[]; onChange: (tags: WhyChipKey[]) => void; label?: string }) {
  return (
    <div className="space-y-1.5" data-why-chips>
      <p className="text-sm font-semibold text-stone-700">{label}</p>
      <div className="flex flex-wrap gap-2">
        {chips.map((k) => (
          <Chip key={k} on={selected.includes(k)} label={WHY_CHIPS[k].label} onClick={() => onChange(toggle(selected, k))} k={k} />
        ))}
      </div>
    </div>
  );
}

/** The chips chosen with a required reason, given to the decision it made (never blocking: a failure is let go). */
export function sendWhyTags(decision: DecisionRef | null | undefined, tags: readonly WhyChipKey[]): void {
  if (!decision || tags.length === 0) return;
  void decisionsApi.reason(decision.id, { tags: [...tags] }).catch(() => undefined);
}

/** The chips for a rejection at Gate 2, by what is wrong (the picture, the words, or not said). */
export const rejectChips = (kind: 'visual' | 'words' | null) => whyChipsFor({ kind: 'GATE2_REJECT', rejectKind: kind });

const toggle = (tags: readonly WhyChipKey[], k: WhyChipKey): WhyChipKey[] => (tags.includes(k) ? tags.filter((t) => t !== k) : [...tags, k]);

function Chip({ on, label, onClick, k }: { on: boolean; label: string; onClick: () => void; k: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`inline-flex min-h-11 items-center rounded-full px-3.5 text-sm font-medium ${on ? 'bg-stone-900 text-white' : 'bg-white text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50'}`}
      data-why-chip={k}
    >
      {label}
    </button>
  );
}

/**
 * The row itself, for one decision record: each chip tapped saves the chips chosen; "Say more…" opens one line and
 * Save; Skip marks it skipped (the record keeps that it was asked) and the row goes; once saved, "Done" closes it.
 */
export function WhyRow({ decision, chips, question = WHY_WORDS.question, onClosed }: { decision: DecisionRef; chips: readonly WhyChipKey[]; question?: string; onClosed?: () => void }) {
  const [a, setA] = useState<Answer>(() => answers.get(decision.id) ?? EMPTY);
  const sent = useRef(0);
  const set = (next: Answer) => {
    answers.set(decision.id, next);
    setA(next);
  };
  const save = (next: Answer, input: DecisionReasonInput) => {
    set(next);
    const n = ++sent.current;
    decisionsApi
      .reason(decision.id, input)
      .then(() => {
        if (n === sent.current) set({ ...(answers.get(decision.id) ?? next), state: 'saved' });
      })
      .catch(() => {
        if (n === sent.current) set({ ...(answers.get(decision.id) ?? next), state: 'failed' });
      });
  };
  const close = (skip: boolean) => {
    if (skip) void decisionsApi.reason(decision.id, { skip: true }).catch(() => undefined);
    set({ ...a, state: 'closed' });
    onClosed?.();
  };
  if (a.state === 'closed') return null;
  const answered = a.tags.length > 0 || a.words.trim().length > 0;
  const words = a.words.trim();
  return (
    <section className="space-y-2 rounded-lg bg-stone-50 px-3 py-2.5 ring-1 ring-stone-200" aria-label={WHY_WORDS.question} data-why={decision.kind} data-why-state={a.state}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-stone-800" aria-live="polite">
          {a.state === 'saved' ? WHY_WORDS.thanks : question}
        </p>
        <button type="button" className="inline-flex min-h-11 shrink-0 items-center px-2 text-sm text-stone-600 underline" onClick={() => close(!answered)} data-why-skip>
          {answered ? 'Done' : WHY_WORDS.skip}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {chips.map((k) => (
          <Chip
            key={k}
            k={k}
            on={a.tags.includes(k)}
            label={WHY_CHIPS[k].label}
            onClick={() => {
              const tags = toggle(a.tags, k);
              save({ ...a, tags, state: 'open' }, { tags });
            }}
          />
        ))}
        {!a.saying && (
          <button type="button" className="inline-flex min-h-11 items-center rounded-full px-3.5 text-sm font-medium border border-dashed border-stone-400 text-stone-700 hover:bg-white" onClick={() => set({ ...a, saying: true })} data-why-more>
            {WHY_WORDS.sayMore}
          </button>
        )}
      </div>
      {a.saying && (
        <form
          className="flex gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            save({ ...a, savedWords: words, state: 'open' }, { reason: words, tags: a.tags });
          }}
        >
          <input
            className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-3 py-2 text-base"
            value={a.words}
            maxLength={500}
            placeholder={WHY_WORDS.placeholder}
            aria-label={WHY_WORDS.sayMore}
            onChange={(ev) => set({ ...a, words: ev.target.value })}
            autoFocus
            data-why-words
          />
          <button type="submit" className="inline-flex min-h-11 shrink-0 items-center rounded-lg bg-stone-900 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={!words || words === a.savedWords} data-why-save>
            {words && words === a.savedWords ? 'Saved' : WHY_WORDS.send}
          </button>
        </form>
      )}
      {a.state === 'failed' && (
        <p role="status" className="text-xs text-stone-600" data-why-failed>
          {WHY_WORDS.failed}
        </p>
      )}
    </section>
  );
}

/**
 * The sample's row (§3.4 on the sample page): "What did you think? (optional)", the same chips and line, sent once
 * with Save as a note on the sample (a review note the guide can learn from: one note, not one per tap). Skip hides it.
 */
export function SampleWhy({ channelRef, sampleId }: { channelRef: string; sampleId: string }) {
  const key = `sample:${sampleId}`;
  const [a, setA] = useState<Answer>(() => answers.get(key) ?? EMPTY);
  const [sending, setSending] = useState(false);
  const set = (next: Answer) => {
    answers.set(key, next);
    setA(next);
  };
  if (a.state === 'closed') return null;
  const chips = whyChipsFor({ kind: 'NOTE' });
  const words = a.words.trim();
  const saved = a.state === 'saved';
  const send = () => {
    setSending(true);
    decisionsApi
      .sampleNote(channelRef, { sampleId, ...(a.tags.length ? { tags: a.tags } : {}), ...(words ? { reason: words } : {}) })
      .then(() => set({ ...a, state: 'saved' }))
      .catch(() => set({ ...a, state: 'failed' }))
      .finally(() => setSending(false));
  };
  return (
    <section className="space-y-2 rounded-lg bg-white px-3 py-2.5 ring-1 ring-stone-200" aria-label={WHY_WORDS.sampleQuestion} data-why="SAMPLE" data-why-state={a.state}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold text-stone-800" aria-live="polite">
          {saved ? WHY_WORDS.thanks : WHY_WORDS.sampleQuestion}
        </p>
        <button type="button" className="inline-flex min-h-11 shrink-0 items-center px-2 text-sm text-stone-600 underline" onClick={() => set({ ...a, state: 'closed' })} data-why-skip>
          {saved ? 'Done' : WHY_WORDS.skip}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {chips.map((k) => (
          <Chip key={k} k={k} on={a.tags.includes(k)} label={WHY_CHIPS[k].label} onClick={() => !saved && set({ ...a, tags: toggle(a.tags, k), state: 'open' })} />
        ))}
        {!a.saying && !saved && (
          <button type="button" className="inline-flex min-h-11 items-center rounded-full px-3.5 text-sm font-medium border border-dashed border-stone-400 text-stone-700 hover:bg-stone-50" onClick={() => set({ ...a, saying: true })} data-why-more>
            {WHY_WORDS.sayMore}
          </button>
        )}
      </div>
      {saved && words && <p className="text-sm break-words text-stone-700" data-why-said>“{words}”</p>}
      {a.saying && !saved && (
        <input
          className="w-full min-w-0 rounded-lg border border-stone-300 bg-white px-3 py-2 text-base"
          value={a.words}
          maxLength={500}
          placeholder={WHY_WORDS.placeholder}
          aria-label={WHY_WORDS.sayMore}
          onChange={(ev) => set({ ...a, words: ev.target.value })}
          autoFocus
          data-why-words
        />
      )}
      {!saved && (a.tags.length > 0 || words) && (
        <button type="button" className="inline-flex min-h-11 items-center rounded-lg bg-stone-900 px-4 text-sm font-semibold text-white disabled:opacity-50" disabled={sending} onClick={send} data-why-save>
          {WHY_WORDS.send}
        </button>
      )}
      {a.state === 'failed' && (
        <p role="status" className="text-xs text-stone-600" data-why-failed>
          {WHY_WORDS.failed}
        </p>
      )}
    </section>
  );
}
