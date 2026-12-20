import type { BoardIdentity, StudioKit } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, request } from './api.ts';
import { useStudioSession } from './studio-account.tsx';
import { BoardArt, styleLabels } from './studio-board-art.tsx';
import { ordersUrl } from './studio-orders.ts';
import { cleanKit, kitError, voices } from './studio-wizard-data.ts';
import './studio-identities.css';

type Entry = { id: string; name: string; identity: BoardIdentity; kit: StudioKit };
type Library = { version: number; items: Entry[] };
type Choice = { id: string; version: number };
type Change = (Choice & { action: 'delete' }) | (Entry & { action: 'create' | 'update'; version: number });
type Props = {
  board: BoardIdentity;
  kit: StudioKit;
  apply: (identity: BoardIdentity, kit: StudioKit) => void;
};
const path = ordersUrl + '/identities';
const limit = 8;
const formats = { youtube: 'YouTube', shorts: 'YouTube Shorts', instagram: 'Instagram', tiktok: 'TikTok' };

// Only copy reusable settings. The source board also holds private content and review progress.
export function reusableSettings(board: BoardIdentity, kit: StudioKit) {
  const { style, host, accent, speed, format, captions, transition, score, mix, sfx } = board;
  const identity: BoardIdentity = {
    style, accent, speed, format, captions, transition, score, mix, sfx,
    host: host && {
      name: host.name, face: host.face, hair: host.hair, hairColor: host.hairColor,
      outfit: host.outfit, glasses: host.glasses, color: host.color,
    },
  };
  return { identity, kit: cleanKit(kit) };
}

export function IdentityLibrary(props: Props) {
  const { mode, workspace, user } = useStudioSession();
  if (mode !== 'accounts' || workspace.kind !== 'customer' || workspace.billing !== 'sandbox' || user?.role !== 'CLIENT') return null;
  const scope = ['studio-identities', workspace.id, user.id];
  return <LibraryPanel key={JSON.stringify(scope)} scope={scope} {...props} />;
}

function LibraryPanel({ scope, board, kit, apply }: Props & { scope: string[] }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [name, setName] = useState('');
  const [confirmation, setConfirmation] = useState<Change | null>(null);
  const [notice, setNotice] = useState('');
  const cache = useQueryClient();
  const library = useQuery({
    queryKey: scope, queryFn: () => request<Library>('GET', path), enabled: open, retry: false, networkMode: 'always',
  });
  const save = useMutation({
    mutationFn: (change: Change) => request<Library>('POST', path, change),
    retry: false, networkMode: 'always',
    onSuccess: async (view, change) => {
      await cache.cancelQueries({ queryKey: scope });
      // A late response must never restore a cleared account or replace a newer read.
      cache.setQueryData<Library>(scope, old => old && old.version <= view.version ? view : old);
      const saved = view.items.find(item => item.id === change.id);
      setChoice(saved ? { id: saved.id, version: view.version } : null);
      setName(saved?.name ?? '');
      setNotice(saved ? 'Identity saved. Your default kit is unchanged.' : 'Identity deleted. Your draft is unchanged.');
    },
    onError: () => cache.invalidateQueries({ queryKey: scope }),
    onSettled: () => setConfirmation(null),
  });
  const data = library.data;
  const stale = choice && choice.version !== data?.version;
  const selected = data?.items.find(item => item.id === choice?.id);
  const busy = save.isPending || library.isFetching;
  const issue = kitError(kit) || (board.host && !board.host.name.trim() ? 'Name your host before saving this identity.' : '') ||
    (name && !name.trim() ? 'Give this identity a name.' : '');
  function choose(item?: Entry) {
    setChoice(item && data ? { version: data.version, id: item.id } : null);
    setName(item?.name ?? '');
    setNotice('');
    setConfirmation(null);
    save.reset();
  }
  function prepare() {
    if (!data || busy || stale || issue || !name.trim()) return;
    const snapshot = { ...reusableSettings(board, kit), name: name.trim(), version: data.version };
    setNotice('');
    if (selected) setConfirmation({ ...snapshot, action: 'update', id: selected.id });
    else save.mutate({ ...snapshot, action: 'create', id: crypto.randomUUID() });
  }
  return <details className="channel-library" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Channel identities <span>{data ? data.items.length + ' / ' + limit : 'Save & reuse'}</span></summary>
    <div className="cl-content">
      <p>Save a brand kit, host, look, voice, sound and format in your private sandbox. Scripts, scenes and research stay out of this library.</p>
      {library.isError ? <p role="alert">Couldn’t load your identities. <button type="button" onClick={() => library.refetch()}>Try again</button></p>
        : !data ? <p role="status">Loading identities…</p>
        : stale ? <div>
          <p role="alert">Your library changed. Check the latest settings before continuing.</p>
          <button type="button" onClick={() => choose()}>Choose again</button>
        </div> : <>
          <fieldset disabled={busy || !!confirmation}>
            {data.items.length > 0 && <label>Saved identity
              <select value={selected?.id ?? ''} onChange={event => choose(data.items.find(item => item.id === event.target.value))}>
                <option value="">New identity</option>
                {data.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>}
            {selected && <div className="cl-preview">
              <div className="cl-thumbnail">
                <BoardArt style={selected.identity.style} scene={0} host={selected.identity.host} color={selected.kit.color} />
              </div>
              <div className="cl-description">
                <strong>{selected.kit.name || selected.name}</strong>
                <p>{styleLabels[selected.identity.style]} · {voices[selected.kit.voice].label} · {formats[selected.identity.format]}</p>
                {selected.identity.host && <p>Hosted by {selected.identity.host.name}</p>}
              </div>
              <button type="button" className="cl-primary" onClick={() => {
                apply(selected.identity, selected.kit);
                setName(selected.name);
                setNotice('Applied to this draft. Your saved identity is unchanged.');
                save.reset();
              }}>Apply to draft</button>
            </div>}
            {!selected && data.items.length >= limit ? <p>All eight slots are full. Select an identity to update or delete.</p>
              : <>
                <label>Identity name
                  <input type="text" value={name} maxLength={60} placeholder="e.g. Weekend films" autoComplete="off"
                    onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
                    onChange={event => { setName(event.target.value); setNotice(''); save.reset(); }} />
                </label>
                {issue && <p role="alert">{issue}</p>}
                <div className="cl-actions">
                  <button type="button" className={selected ? '' : 'cl-primary'} disabled={!name.trim() || !!issue} onClick={prepare}>
                    {selected ? 'Update from draft' : 'Save identity'}
                  </button>
                  {selected && choice && <button type="button" className="cl-delete" onClick={() => {
                    setNotice('');
                    setConfirmation({ ...choice, action: 'delete' });
                  }}>Delete</button>}
                </div>
              </>}
          </fieldset>
          {confirmation && selected && <div className="cl-confirm">
            <p>{confirmation.action === 'delete' ? 'Delete “' + selected.name + '” from your library? This cannot be undone.'
              : 'Replace “' + selected.name + '” with the current draft settings as “' + confirmation.name + '”?'}</p>
            <div className="cl-actions">
              <button type="button" disabled={busy} onClick={() => setConfirmation(null)}>Cancel</button>
              <button type="button" disabled={busy} className={confirmation.action === 'delete' ? 'cl-delete' : 'cl-primary'}
                onClick={() => save.mutate(confirmation)}>{confirmation.action === 'delete' ? 'Confirm delete' : 'Confirm update'}</button>
            </div>
          </div>}
        </>}
      {save.isError && !stale && <p role="alert">{save.error instanceof ApiError && save.error.status === 409
        ? save.error.message : 'Couldn’t confirm the change. Check your library before trying again.'}</p>}
      <p role="status">{save.isPending ? 'Saving changes…' : notice}</p>
    </div>
  </details>;
}
