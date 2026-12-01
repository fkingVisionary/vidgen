import type { VideoPackageView } from '@docengine/core';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { plainReason } from '../animation-plan.ts';
import { api } from '../api.ts';
import { useIdeaRefresh } from './ideas.tsx';

/** A finished video's YouTube package at Gate 2: the thumbnail, the title options (pick one), the description and tags. */
export function PackagePanel({ projectId, pkg }: { projectId: string; pkg: VideoPackageView | null }) {
  const refresh = useIdeaRefresh();
  const make = useMutation({ mutationFn: () => api.packageVideo(projectId), onSuccess: refresh });
  const choose = useMutation({ mutationFn: (title: string) => api.chooseTitle(pkg!.id, title), onSuccess: refresh });
  const [copied, setCopied] = useState(false);
  if (!pkg) {
    return (
      <div className="space-y-1">
        <button type="button" disabled={make.isPending} onClick={() => make.mutate()} className="min-h-10 rounded-md border border-stone-300 px-3 text-sm font-medium text-stone-800 disabled:opacity-40">
          {make.isPending ? 'Packaging… (titles, description, thumbnail)' : 'Package it (titles, description, thumbnail)'}
        </button>
        {make.error && <p className="text-xs break-words text-red-700">{plainReason(make.error.message)}</p>}
      </div>
    );
  }
  const chosen = pkg.chosenTitle ?? pkg.titles[0] ?? '';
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
      {pkg.thumbnailUrl && <img src={pkg.thumbnailUrl} alt={`Thumbnail: ${pkg.thumbnailText ?? ''}`} className="aspect-video w-full rounded border border-stone-200 object-cover" />}
      <fieldset className="space-y-1">
        <legend className="text-xs font-medium text-stone-600">Title</legend>
        {pkg.titles.map((t) => (
          <label key={t} className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="radio" name={`title-${pkg.id}`} checked={t === chosen} onChange={() => choose.mutate(t)} className="mt-1" />
            <span className="break-words">{t}</span>
          </label>
        ))}
      </fieldset>
      <details>
        <summary className="cursor-pointer text-xs font-medium text-stone-600">Description, chapters and tags</summary>
        <pre className="mt-1 max-h-72 overflow-auto rounded bg-stone-50 p-2 text-xs break-words whitespace-pre-wrap text-stone-800">{pkg.description}</pre>
        <button type="button" onClick={() => void copy()} className="mt-1 rounded border border-stone-300 px-2 py-1 text-xs">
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
      <button type="button" disabled={make.isPending} onClick={() => make.mutate()} className="rounded border border-stone-300 px-2 py-1 text-xs text-stone-700 disabled:opacity-40">
        {make.isPending ? 'Packaging again…' : 'Package again'}
      </button>
      {(make.error || choose.error) && <p className="text-xs break-words text-red-700">{plainReason((make.error ?? choose.error)!.message)}</p>}
    </div>
  );
}
