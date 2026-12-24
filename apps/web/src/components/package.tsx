import type { VideoPackageView } from '@docengine/core';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { plainReason } from '../animation-plan.ts';
import { api } from '../api.ts';
import { ASK_WORDS } from '../ask-plan.ts';
import { thumbnailStyleName } from '../thumbnail-styles.ts';
import { AskFirst } from './ask-first.tsx';
import { useIdeaRefresh } from './ideas.tsx';

const layoutName = thumbnailStyleName;

/** The pays-off verdict on a title (null: not checked). */
function titleVerdict(pkg: VideoPackageView, title: string, n: number) {
  const items = pkg.payOffCheck?.items.filter((i) => i.kind === 'title') ?? [];
  return (items[n]?.text === title ? items[n] : items.find((i) => i.text === title)) ?? null;
}

/**
 * A finished video's YouTube package at Gate 2: the thumbnails (one per layout the channel allows: pick one), the
 * title options (pick one), the description and tags. With the channel's pays-off check, what the video does not pay
 * off is flagged with why and never used by default. Packaging is a paid call: it is asked once before it is sent, the
 * first time and again (again it also replaces what is shown, the owner's picks among it too).
 */
export function PackagePanel({ projectId, pkg }: { projectId: string; pkg: VideoPackageView | null }) {
  const refresh = useIdeaRefresh();
  const make = useMutation({ mutationFn: () => api.packageVideo(projectId), onSuccess: refresh });
  const choose = useMutation({ mutationFn: (title: string) => api.chooseTitle(pkg!.id, title), onSuccess: refresh });
  const pick = useMutation({ mutationFn: (layout: string) => api.chooseThumbnail(pkg!.id, layout), onSuccess: refresh });
  const [copied, setCopied] = useState(false);
  if (!pkg) {
    return (
      <div className="space-y-1">
        <AskFirst question={ASK_WORDS.packageFirst} onYes={() => make.mutate()} off={make.isPending}>
          {(askFirst) => (
            <button type="button" disabled={make.isPending} onClick={askFirst} className="min-h-11 rounded-md border border-stone-300 px-3 text-sm font-medium text-stone-800 disabled:opacity-40" data-package-first>
              {make.isPending ? 'Packaging… (titles, description, thumbnail)' : 'Package it (titles, description, thumbnail)'}
            </button>
          )}
        </AskFirst>
        {make.error && <p className="text-xs break-words text-red-700">{plainReason(make.error.message)}</p>}
      </div>
    );
  }
  const chosen = pkg.chosenTitle ?? pkg.defaultTitle ?? '';
  const usedThumbnail = pkg.thumbnails.find((t) => t.url === pkg.thumbnailUrl)?.layout ?? null;
  const check = pkg.payOffCheck;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(pkg.description);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="space-y-2" data-package={pkg.id}>
      {pkg.thumbnails.length > 1 ? (
        <fieldset className="space-y-1" data-package-thumbnails>
          <legend className="text-xs font-medium text-stone-600">Thumbnail</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {pkg.thumbnails.map((t) => (
              <label key={t.layout} className={`block cursor-pointer rounded border p-1 ${t.layout === usedThumbnail ? 'border-stone-900 ring-1 ring-stone-900' : 'border-stone-200'}`} data-thumbnail-layout={t.layout}>
                <img src={t.url} alt={`${layoutName(t.layout)}: ${t.text}`} className="aspect-video w-full rounded object-cover" />
                <span className="mt-1 flex items-center gap-1 text-xs text-stone-700">
                  <input type="radio" name={`thumb-${pkg.id}`} checked={t.layout === usedThumbnail} disabled={pick.isPending} onChange={() => pick.mutate(t.layout)} />
                  {layoutName(t.layout)}
                </span>
                {t.text && (
                  <span className="block text-xs break-words text-stone-500" data-thumbnail-words>
                    “{t.text}”
                  </span>
                )}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        pkg.thumbnailUrl && <img src={pkg.thumbnailUrl} alt={`Thumbnail: ${pkg.thumbnailText ?? ''}`} className="aspect-video w-full rounded border border-stone-200 object-cover" />
      )}
      {pkg.thumbnails.length === 1 && !pkg.thumbnailUrl && (
        <div className="space-y-1">
          <img src={pkg.thumbnails[0]!.url} alt={`Thumbnail: ${pkg.thumbnails[0]!.text}`} className="aspect-video w-full rounded border border-red-300 object-cover opacity-80" />
          <button type="button" disabled={pick.isPending} onClick={() => pick.mutate(pkg.thumbnails[0]!.layout)} className="min-h-11 rounded border border-stone-300 px-3 text-sm text-stone-700 disabled:opacity-40">
            Use this thumbnail anyway
          </button>
        </div>
      )}
      {pkg.thumbnails[0]?.paysOff === false && (
        <p className="text-xs break-words text-red-800" data-thumbnail-flag>
          The thumbnail's words "{pkg.thumbnails[0].text}" are flagged: {pkg.thumbnails[0].reason}. None is used unless you pick one.
        </p>
      )}
      {pkg.skippedLayouts.length > 0 && (
        <ul className="text-xs text-stone-500" data-skipped-layouts>
          {pkg.skippedLayouts.map((l) => (
            <li key={l.layout} className="break-words">
              Not drawn — {layoutName(l.layout)}: {l.reason}
            </li>
          ))}
        </ul>
      )}
      {check?.status === 'FAILED' && <p className="text-xs break-words text-amber-800">{check.error ?? 'The pays-off check could not run'}: choose a title and a thumbnail yourself, or package again.</p>}
      <fieldset className="space-y-1">
        <legend className="text-xs font-medium text-stone-600">Title{check?.status === 'RAN' ? ' (checked against the script)' : ''}</legend>
        {pkg.titles.map((t, n) => {
          const verdict = titleVerdict(pkg, t, n);
          return (
            <label key={t} className="flex min-h-11 cursor-pointer items-center gap-2 py-1 text-sm" data-title-flagged={verdict && !verdict.paysOff ? 'true' : undefined}>
              <input type="radio" name={`title-${pkg.id}`} checked={t === chosen} onChange={() => choose.mutate(t)} className="size-5 shrink-0" />
              <span className="min-w-0 break-words">
                {t}
                {verdict && !verdict.paysOff && <span className="block text-xs text-red-800">Flagged — the video does not pay it off: {verdict.reason}</span>}
              </span>
            </label>
          );
        })}
        {check?.status === 'RAN' && !pkg.defaultTitle && !pkg.chosenTitle && <p className="text-xs text-red-800">Every title is flagged: pick one anyway, or package again.</p>}
      </fieldset>
      <details>
        <summary className="cursor-pointer py-3 text-sm font-medium text-stone-600">Description, chapters and tags</summary>
        <pre className="mt-1 max-h-72 overflow-auto rounded bg-stone-50 p-2 text-xs break-words whitespace-pre-wrap text-stone-800">{pkg.description}</pre>
        <button type="button" onClick={() => void copy()} className="mt-1 min-h-11 rounded border border-stone-300 px-3 text-sm">
          {copied ? 'Copied' : 'Copy description'}
        </button>
        {pkg.tags.length > 0 && <p className="mt-1 text-xs break-words text-stone-600">Tags: {pkg.tags.join(', ')}</p>}
      </details>
      {pkg.notes.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-stone-500">
          {pkg.notes.map((n) => (
            <li key={n} className="break-words">
              {n}
            </li>
          ))}
        </ul>
      )}
      <AskFirst question={ASK_WORDS.packageAgain} onYes={() => make.mutate()} off={make.isPending}>
        {(askFirst) => (
          <button type="button" disabled={make.isPending} onClick={askFirst} className="min-h-11 rounded border border-stone-300 px-3 text-sm text-stone-700 disabled:opacity-40" data-package-again>
            {make.isPending ? 'Packaging again…' : 'Package again'}
          </button>
        )}
      </AskFirst>
      {(make.error || choose.error || pick.error) && <p className="text-xs break-words text-red-700">{plainReason((make.error ?? choose.error ?? pick.error)!.message)}</p>}
    </div>
  );
}
