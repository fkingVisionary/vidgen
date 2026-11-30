import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api.ts';

/** Every channel: its style guide, cast and music are used by the projects in it. /channels */
export function ChannelsPage() {
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels });
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Channels</h1>
        <p className="mt-1 text-xs text-stone-500">A channel has its own style guide (look, music, pacing and the rules its review notes became), a cast library and a music profile. Every video of the channel is made with them.</p>
      </div>
      {channels.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {channels.isError && <p className="text-sm text-red-700">Could not load the channels: {channels.error.message}</p>}
      {channels.data?.length === 0 && <p className="text-sm text-stone-500">No channel yet.</p>}
      {channels.data && channels.data.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {channels.data.map((c) => (
            <li key={c.id}>
              <Link to={`/channels/${c.slug}`} className="block min-h-10 rounded-lg border border-stone-200 bg-white p-4 hover:bg-stone-50" data-channel-card={c.slug}>
                <p className="font-medium break-words text-stone-900">{c.name}</p>
                {c.niche && <p className="mt-0.5 text-sm break-words text-stone-600">{c.niche}</p>}
                <p className="mt-1 text-xs text-stone-500">
                  {c.guideVersion ? `Style guide v${c.guideVersion}` : 'No style guide'} · {c.projects} project{c.projects === 1 ? '' : 's'} · {c.characters} character{c.characters === 1 ? '' : 's'} · autonomy {c.autonomyLevel}
                  {c.status !== 'ACTIVE' ? ` · ${c.status.toLowerCase()}` : ''}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
