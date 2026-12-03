import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { plainReason } from '../animation-plan.ts';
import { api } from '../api.ts';
import { initialPrivacy, type Privacy } from '../publish-plan.ts';
import { useIdeaRefresh } from './ideas.tsx';

/** Gate 2: approve the video for publishing — privacy (the channel's default first; Private when it cannot be read) and, optionally, when it goes public. */
export function PublishControl({ projectId, defaultPrivacy }: { projectId: string; defaultPrivacy?: Privacy | null }) {
  const refresh = useIdeaRefresh();
  const offered = initialPrivacy(defaultPrivacy);
  const [privacy, setPrivacy] = useState<Privacy>(offered.privacy);
  const [when, setWhen] = useState('');
  const publish = useMutation({ mutationFn: () => api.publish(projectId, { privacy, ...(when ? { publishAt: new Date(when).toISOString() } : {}) }), onSuccess: refresh });
  return (
    <div className="space-y-2 rounded-md border border-emerald-200 bg-emerald-50 p-3" data-publish>
      <p className="text-xs font-medium text-emerald-900">Approve for publishing (Gate 2)</p>
      <div className="flex flex-wrap items-end gap-2 text-xs">
        <label className="text-stone-700">
          Privacy
          <select value={privacy} onChange={(e) => setPrivacy(e.target.value as typeof privacy)} className="mt-1 block rounded border border-stone-300 px-2 py-1">
            <option value="public">Public</option>
            <option value="unlisted">Unlisted</option>
            <option value="private">Private</option>
          </select>
        </label>
        <label className="text-stone-700">
          Goes public at (optional)
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="mt-1 block rounded border border-stone-300 px-2 py-1" />
        </label>
        <button type="button" disabled={publish.isPending} onClick={() => publish.mutate()} className="min-h-10 rounded-md bg-emerald-700 px-4 text-sm font-medium text-white disabled:opacity-40">
          {publish.isPending ? 'Approving…' : when ? 'Approve and schedule' : 'Approve and publish'}
        </button>
      </div>
      {offered.note && <p className="text-xs break-words text-amber-800">{offered.note}</p>}
      {publish.error && <p className="text-xs break-words text-red-700">{plainReason(publish.error.message)}</p>}
    </div>
  );
}
