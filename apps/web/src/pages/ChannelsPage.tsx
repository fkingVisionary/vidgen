import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { plainReason } from '../animation-plan.ts';

/** Every channel: its style guide, cast and music are used by the projects in it. /channels */
export function ChannelsPage() {
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels });
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Channels</h1>
        <p className="mt-1 text-xs text-stone-500">A channel has its own style guide (look, music, pacing and the rules its review notes became), a cast library and a music profile. Every video of the channel is made with them.</p>
      </div>
      <NewChannelForm />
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

/** The guide a new channel starts from: the history channel's look and rules, a profile to rewrite (every creative field is stated). */
function guideTemplate(): string {
  const guide = historyEconomicsGuide(new Date().toISOString());
  return JSON.stringify({ ...guide, profile: { ...HISTORY_ECONOMICS_PROFILE, identity: { ...HISTORY_ECONOMICS_PROFILE.identity, descriptor: 'describe the new channel here' } } }, null, 2);
}

/** A minimal form for a new channel: slug, name, niche and its first guide (JSON), validated by the server. */
function NewChannelForm() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ slug: '', name: '', niche: '' });
  const [guide, setGuide] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (parsed: unknown) => api.createChannel({ slug: form.slug, name: form.name, niche: form.niche || null, guide: parsed as never }),
    onSuccess: (g) => {
      void queryClient.invalidateQueries({ queryKey: ['channels'] });
      void navigate(`/channels/${g.channelSlug}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    try {
      const parsed: unknown = JSON.parse(guide || guideTemplate());
      setParseError(null);
      create.mutate(parsed);
    } catch (err) {
      setParseError(`The guide is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const input = 'mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm';
  return (
    <details className="rounded-lg border border-stone-200 bg-white p-4" data-new-channel>
      <summary className="cursor-pointer text-sm font-medium text-stone-900">New channel</summary>
      <form onSubmit={submit} className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="text-sm">
          Slug
          <input required pattern="[a-z0-9]+(-[a-z0-9]+)*" className={input} value={form.slug} onChange={(e) => setForm({ ...form, slug: e.target.value })} placeholder="say-what" />
        </label>
        <label className="text-sm">
          Name
          <input required className={input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Say What?" />
        </label>
        <label className="text-sm">
          Niche
          <input className={input} value={form.niche} onChange={(e) => setForm({ ...form, niche: e.target.value })} />
        </label>
        <label className="text-sm sm:col-span-3">
          First guide version (JSON): its look, rules and profile. The profile states every creative field — identity, commissioning, thumbnail and publishing included; nothing is inherited.
          <textarea rows={12} className={`${input} font-mono text-xs`} value={guide} onChange={(e) => setGuide(e.target.value)} onFocus={() => guide || setGuide(guideTemplate())} placeholder="Click to start from the History & Economics guide, then rewrite its profile" spellCheck={false} />
        </label>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-3">
          <button disabled={create.isPending} className="min-h-10 rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-50">
            {create.isPending ? 'Creating…' : 'Create channel'}
          </button>
          {(parseError || create.error) && <span className="text-sm break-words text-red-700">{parseError ?? plainReason(create.error!.message)}</span>}
        </div>
      </form>
    </details>
  );
}
