import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { plainReason } from '../animation-plan.ts';
import { api } from '../api.ts';
import { publishAsk } from '../ask-plan.ts';
import { formatDate } from '../format.ts';
import { filmThumbnailWords, initialPrivacy, type Privacy } from '../publish-plan.ts';
import { AskFirst } from './ask-first.tsx';
import { Details } from './episode/sheet.tsx';
import { useIdeaRefresh } from './ideas.tsx';

/**
 * Gate 2: approve the video for publishing — privacy (the channel's default first; Private when it cannot be read) and,
 * optionally, when it goes public. The tap is asked once before it is sent: that this publishes to YouTube, and how
 * visible the video will be (publishAsk). The fields are a finger tall and 16 px, so a phone does not zoom in on them.
 */
export function PublishControl({ projectId, defaultPrivacy }: { projectId: string; defaultPrivacy?: Privacy | null }) {
  const refresh = useIdeaRefresh();
  const offered = initialPrivacy(defaultPrivacy);
  const [privacy, setPrivacy] = useState<Privacy>(offered.privacy);
  const [when, setWhen] = useState('');
  const publish = useMutation({ mutationFn: () => api.publish(projectId, { privacy, ...(when ? { publishAt: new Date(when).toISOString() } : {}) }), onSuccess: refresh });
  // KI-930: the publication this approval answered with, where it is already out without its thumbnail.
  const thumbnail = filmThumbnailWords(publish.data);
  // The time as the question says it ("25 Dec 2026, 09:00"); a time the browser could not read is said as it was typed.
  const at = when ? new Date(when) : null;
  const whenSaid = at ? (Number.isNaN(at.getTime()) ? when : formatDate(at.toISOString())) : null;
  return (
    <div className="space-y-2 rounded-md border border-emerald-200 bg-emerald-50 p-3" data-publish>
      <p className="text-xs font-medium text-emerald-900">Approve for publishing</p>
      <div className="flex flex-wrap items-end gap-2 text-xs">
        <label className="text-stone-700">
          Privacy
          <select value={privacy} onChange={(e) => setPrivacy(e.target.value as typeof privacy)} className="mt-1 block min-h-11 rounded border border-stone-300 px-2 py-1 text-base">
            <option value="public">Public</option>
            <option value="unlisted">Unlisted</option>
            <option value="private">Private</option>
          </select>
        </label>
        <label className="text-stone-700">
          Goes public at (optional)
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="mt-1 block min-h-11 max-w-full rounded border border-stone-300 px-2 py-1 text-base" />
        </label>
        <AskFirst question={publishAsk(privacy, whenSaid)} onYes={() => publish.mutate()} off={publish.isPending}>
          {(askFirst) => (
            <button type="button" disabled={publish.isPending} onClick={askFirst} className="min-h-11 rounded-md bg-emerald-700 px-4 text-sm font-medium text-white disabled:opacity-40" data-publish-button>
              {publish.isPending ? 'Approving…' : when ? 'Approve and schedule' : 'Approve and publish'}
            </button>
          )}
        </AskFirst>
      </div>
      {offered.note && <p className="text-xs break-words text-amber-800">{offered.note}</p>}
      {publish.error && <p className="text-xs break-words text-red-700">{plainReason(publish.error.message)}</p>}
      {thumbnail && (
        <div className="rounded-md bg-amber-50 px-3 py-2 text-sm leading-snug break-words text-amber-950 ring-1 ring-amber-200" role="status" data-thumbnail-not-set>
          <p>{thumbnail.sentence}</p>
          <Details text={thumbnail.note} />
        </div>
      )}
    </div>
  );
}
