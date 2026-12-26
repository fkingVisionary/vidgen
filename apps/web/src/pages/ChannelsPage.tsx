import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api, lifecycleApi } from '../api.ts';
import { plainReason } from '../animation-plan.ts';
import { newChannelGuideTemplate } from '../channel-template.ts';
import { connectAgain, connectErrorWords } from '../connect-error.ts';
import { ERA_CHOICES, ERA_WORDS, withStoryEras } from '../era-plan.ts';
import type { EraMix } from '@docengine/core';
import { ArchivedToggle, ChannelActions, ChannelStatePill } from '../components/lifecycle.tsx';
import { useStudioSession } from '../studio-account.tsx';
import { channelHandle, studioStarter } from '../studio-starter.ts';
import { input as textField, primary, secondary } from '../components/ui.ts';
import { CHANNEL_STATE_LINE } from '../lifecycle-plan.ts';

/**
 * Every channel of the owner: its state, and Pause, Resume, Archive or
 * Bring back, each behind a sheet that says what will happen. Archived
 * channels are shown only when asked for; a tool's own (internal) channels
 * never are. /channels
 */
export function ChannelsPage() {
  const { workspace } = useStudioSession();
  const [showArchived, setShowArchived] = useState(false);
  const channels = useQuery({ queryKey: ['channels', 'lifecycle', showArchived], queryFn: () => lifecycleApi.channels(showArchived), placeholderData: (previous) => previous });
  // The channels in use first, by name as the server lists them; the archived ones, when shown, after them.
  const list = [...(channels.data?.items ?? [])].sort((a, b) => Number(a.status === 'ARCHIVED') - Number(b.status === 'ARCHIVED'));
  const [params] = useSearchParams();
  const failed = connectErrorWords(params.get('connectError'));
  const archived = showArchived ? list.filter((c) => c.status === 'ARCHIVED').length : (channels.data?.hiddenArchived ?? 0);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">Channels</h1>
        <p className="mt-1 text-xs text-stone-500">A channel has its own style guide (look, music, pacing and the rules its review notes became), a cast library and a music profile. Every video of the channel is made with them.</p>
      </div>
      {failed && (
        <div role="alert" className="space-y-2 rounded-md bg-red-50 p-3 text-sm text-red-800 ring-1 ring-red-200" data-connect-error>
          <p className="break-words">{failed.words}</p>
          {failed.again && list.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {connectAgain(list).map((c) => (
                <a key={c.href} href={c.href} className={`${secondary} inline-flex max-w-full items-center break-words`}>
                  {c.label}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      {workspace.kind === 'customer' ? <CustomerChannelForm first={channels.isSuccess && !list.length && !archived} /> : <NewChannelForm />}
      {channels.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {channels.isError && <p className="text-sm text-red-700">Could not load the channels: {channels.error.message}</p>}
      {channels.data && list.length === 0 && <p className="text-sm text-stone-500">{archived > 0 ? 'No channel in use: every one is archived.' : 'No channel yet.'}</p>}
      {list.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {list.map((c) => (
            <li key={c.id} className={`flex flex-col gap-3 rounded-lg border border-stone-200 p-4 ${c.status === 'ARCHIVED' ? 'bg-stone-50' : 'bg-white'}`} data-channel-card={c.slug} data-status={c.status}>
              <Link to={`/channels/${c.slug}`} className="block min-h-11 rounded-md hover:bg-stone-50">
                <span className="flex items-start justify-between gap-2">
                  <span className="min-w-0 font-medium break-words text-stone-900">{c.name}</span>
                  <ChannelStatePill status={c.status} />
                </span>
                {c.niche && <span className="mt-0.5 block text-sm break-words text-stone-600">{c.niche}</span>}
                <span className="mt-1 block text-xs text-stone-500">
                  {c.guideVersion ? `Style guide v${c.guideVersion}` : 'No style guide'} · {c.projects} project{c.projects === 1 ? '' : 's'} · {c.characters} character{c.characters === 1 ? '' : 's'} · autonomy {c.autonomyLevel}
                </span>
                {CHANNEL_STATE_LINE[c.status] && <span className="mt-1 block text-xs text-stone-700">{CHANNEL_STATE_LINE[c.status]}</span>}
              </Link>
              <ChannelActions channel={c} />
            </li>
          ))}
        </ul>
      )}
      <ArchivedToggle shown={showArchived} count={archived} onToggle={() => setShowArchived((v) => !v)} />
    </div>
  );
}

/** A starter that does not require a prior channel, a private brand pack or an edited guide document. */
function CustomerChannelForm({ first }: { first: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [handle, setHandle] = useState<string | null>(null);
  const [subject, setSubject] = useState('');
  const [audience, setAudience] = useState('');
  const [colour, setColour] = useState('#145b58');
  const slug = handle ?? channelHandle(name);
  const create = useMutation({
    mutationFn: async () => api.createChannel(studioStarter({ name, slug, subject, audience, colour })),
    onSuccess: (guide) => {
      void queryClient.invalidateQueries({ queryKey: ['channels'] });
      void navigate('/channels/' + guide.channelSlug);
    },
  });
  return (
    <details open={first} className="rounded-xl border border-stone-200 bg-white p-4" data-new-channel>
      <summary className="cursor-pointer text-base font-semibold text-stone-900">{first ? 'Create your first channel' : 'New channel'}</summary>
      <p className="mt-2 text-sm leading-5 text-stone-600">Start with an illustrated documentary, 8 to 15 minutes long. You review each step. The workspace owner chooses a narrator after setup.</p>
      <form className="mt-4 grid gap-4 text-sm sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
        <label>
          Channel name
          <input required maxLength={120} className={textField + ' min-h-11'} placeholder="Open Atlas" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Channel handle
          <input required pattern="[a-z0-9]+(-[a-z0-9]+)*" maxLength={80} className={textField + ' min-h-11'} placeholder="open-atlas" autoCapitalize="none" value={slug} onChange={(e) => setHandle(e.target.value.toLowerCase())} />
        </label>
        <label className="sm:col-span-2">
          What does the channel cover?
          <input required maxLength={300} className={textField + ' min-h-11'} placeholder="How cities, roads and railways shape our lives" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </label>
        <label className="sm:col-span-2">
          Who are you making videos for?
          <input required maxLength={600} className={textField + ' min-h-11'} placeholder="People who enjoy design and engineering stories" value={audience} onChange={(e) => setAudience(e.target.value)} />
        </label>
        <label className="flex items-center gap-3">
          <input className="h-11 w-14 cursor-pointer rounded-md border border-stone-300 bg-white p-1" type="color" value={colour} onChange={(e) => setColour(e.target.value)} />
          Thumbnail colour
        </label>
        <button type="submit" disabled={create.isPending} className={primary + ' min-h-11 sm:justify-self-end'}>{create.isPending ? 'Creating…' : 'Create channel'}</button>
        <p className="text-xs leading-5 text-stone-500 sm:col-span-2">New uploads default to private. Creating a channel does not start generation.</p>
        {create.error && <p role="alert" className="break-words text-red-700 sm:col-span-2">{plainReason(create.error.message)}</p>}
      </form>
    </details>
  );
}

/** A minimal form for a new channel: slug, name, niche and its first guide (JSON), validated by the server. */
function NewChannelForm() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ slug: '', name: '', niche: '' });
  const [guide, setGuide] = useState('');
  const [eras, setEras] = useState<'none' | EraMix>('none');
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
    // An empty box is never sent as the template: the guide is the new channel's, written.
    if (!guide.trim()) return void setParseError('Write the first guide version: click the box to start from the template, then fill in every blank ("") of its profile.');
    try {
      const parsed: unknown = JSON.parse(guide);
      setParseError(null);
      create.mutate(withStoryEras(parsed, eras));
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
          First guide version (JSON): its look, rules and profile. The profile states every creative field — identity, commissioning, thumbnail and publishing included; nothing is inherited. The template leaves each of them blank ("") for you to write.
          <textarea rows={12} className={`${input} font-mono text-xs`} value={guide} onChange={(e) => setGuide(e.target.value)} onFocus={() => guide || setGuide(newChannelGuideTemplate())} placeholder="Click to start from the template: the History & Economics guide, its profile's creative fields blank" spellCheck={false} />
        </label>
        <label className="text-sm sm:col-span-3">
          {ERA_WORDS.title}
          <select className={input} value={eras} onChange={(e) => setEras(e.target.value as 'none' | EraMix)} data-new-channel-eras>
            {ERA_CHOICES.map((c) => (
              <option key={c} value={c}>
                {c === 'none' ? 'As the guide says' : ERA_WORDS[c]}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-stone-500">Any: modern and historic stories. History only, or modern only: every story from those times. {ERA_WORDS.costume} Years and shares are set on the channel's page.</span>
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
