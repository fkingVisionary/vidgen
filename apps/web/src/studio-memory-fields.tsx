import type { StudioDirection, StudioKit, StudioSuggestion } from '@docengine/core';
import { useId } from 'react';
import { directionDetails, notesIssue, pacing, structures } from './studio-memory-model.ts';
import { looks, voices } from './studio-wizard-data.ts';

export const primary = 'inline-flex min-h-11 items-center justify-center rounded-xl bg-[#087867] px-4 py-2 text-sm font-semibold text-white hover:bg-[#056555] disabled:opacity-50';
export const secondary = 'inline-flex min-h-11 items-center justify-center rounded-xl bg-[#e7f4ef] px-4 py-2 text-sm font-semibold text-[#076052] hover:bg-[#dbefe8] disabled:opacity-50';
export const remove = 'min-h-11 text-sm font-semibold text-[#ab402c] hover:underline';
export const hint = 'text-[13px] leading-relaxed font-normal text-[#526172]';
const field = 'mt-1.5 block w-full min-w-0 resize-y rounded-xl border border-[#ccd4d5] bg-white px-3 py-2.5 text-base font-normal text-[#13253a]';
const label = 'block min-w-0 text-sm font-semibold';

export function DirectionSummary({ direction }: { direction: StudioDirection }) {
  const details = directionDetails(direction);
  if (!details.length) return null;
  return (
    <section className="space-y-3 border-t border-black/10 pt-4 wrap-anywhere">
      <h3 className="text-xs font-semibold tracking-wider text-slate-500 uppercase">Creative direction</h3>
      <dl className="space-y-2 text-sm">
        {details.map(([term, value]) => (
          <div key={term} className="flex flex-wrap gap-x-2">
            <dt className="font-semibold">{term}</dt>
            <dd className="whitespace-pre-wrap text-slate-600">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function Avoid({ value, change, limit }: { value: string[]; change: (items: string[]) => void; limit: 6 | 12 }) {
  const issue = notesIssue(value, limit);
  const help = useId();
  return (
    <label className={label}>
      Things to avoid
      <textarea aria-label="Things to avoid" aria-describedby={help} rows={2} maxLength={limit * 121} aria-invalid={!!issue} className={field} value={value.join('\n')}
        placeholder={'Fast zooms\nHeavy film grain'} onChange={e => change(e.target.value.split('\n'))} />
      <span id={help} aria-live="polite" className={issue ? 'text-sm font-medium text-red-800' : hint}>
        {issue || 'One per line, up to ' + limit + ' entries of 120 characters each.'}
      </span>
    </label>
  );
}

export function DirectionFields({ value, change }: { value: StudioDirection; change: (value: StudioDirection) => void }) {
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <label className={label}>
          Story structure
          <select aria-label="Story structure" className={field} value={value.structure} onChange={e => change({ ...value, structure: e.target.value as StudioDirection['structure'] })}>
            {Object.entries(structures).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
        <label className={label}>
          Pacing
          <select aria-label="Pacing" className={field} value={value.pace} onChange={e => change({ ...value, pace: e.target.value as StudioDirection['pace'] })}>
            {Object.entries(pacing).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>
      </div>
      <label className={label}>
        Recurring characters
        <textarea aria-label="Recurring characters" rows={2} className={field} value={value.characters} maxLength={500} placeholder="Ada, a curious lighthouse keeper in a yellow raincoat"
          onChange={e => change({ ...value, characters: e.target.value })} />
      </label>
      <label className={label}>
        Visual preferences
        <textarea aria-label="Visual preferences" rows={2} className={field} value={value.visuals} maxLength={500} placeholder="Simple silhouettes and muted colours. Open on a wide shot."
          onChange={e => change({ ...value, visuals: e.target.value })} />
      </label>
      <label className={label}>
        Narration preferences
        <textarea aria-label="Narration preferences" rows={2} className={field} value={value.narration} maxLength={300} placeholder="Dry humour with a short pause before each reveal"
          onChange={e => change({ ...value, narration: e.target.value })} />
      </label>
      <Avoid limit={12} value={value.avoid} change={avoid => change({ ...value, avoid })} />
    </div>
  );
}

/** A click only edits the displayed draft. Saving and ordering are separate decisions. */
export function Suggestions({ items, apply, useKit }: {
  items: StudioSuggestion[];
  apply: (patch: Partial<StudioDirection>) => void;
  useKit?: (kit: StudioKit) => void;
}) {
  if (!items.length) return null;
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">Ideas from your projects</h3>
      {items.map(({ label, reason, direction, kit }, index) => (
        <div className="space-y-1 rounded-xl border border-black/5 bg-[#f8f7f3] px-4 py-3" key={label + index}>
          <p className="text-sm leading-snug font-semibold">{label}</p>
          <p className={hint}>{reason}</p>
          {direction && <button type="button" className="min-h-11 text-sm font-semibold text-[#087867] hover:underline" onClick={() => apply(direction)}>
            Apply suggestion
          </button>}
          {kit && <>
            <p className="flex items-center gap-2 text-sm font-medium">
              <span className="size-3 shrink-0 rounded-full" aria-hidden style={{ backgroundColor: kit.color }} />
              {[kit.name, looks[kit.look].label, voices[kit.voice].label + ' voice'].filter(Boolean).join(' · ')}
            </p>
            {useKit ? <button type="button" className="min-h-11 text-sm font-semibold text-[#087867] hover:underline" onClick={() => useKit(kit)}>
              Use this brand kit
            </button> : <p className={hint}>Choose this kit in the Brand step of your next project.</p>}
          </>}
        </div>
      ))}
    </section>
  );
}
