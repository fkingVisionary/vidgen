import { DEFAULT_TARGET_MINUTES, LANGUAGE_CODES, PROGRESS_WORDS, SUPPORTED_LANGUAGES, type LanguageCode, type ProductionProgress } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, lifecycleApi } from '../api.ts';
import { StatusBadge } from '../components/badges.tsx';
import { ArchivedToggle } from '../components/lifecycle.tsx';
import { useBoard } from '../components/progress.tsx';
import { formatDate, formatRuntime } from '../format.ts';
import { pickable } from '../lifecycle-plan.ts';
import { ownMinutes } from '../project-minutes.ts';

export function ProjectsPage() {
  // Archived films are left out until they are asked for; the server says how many it left out.
  const [showArchived, setShowArchived] = useState(false);
  const listed = useQuery({ queryKey: ['projects', 'lifecycle', showArchived], queryFn: () => lifecycleApi.projects(showArchived), refetchInterval: 10_000, placeholderData: (previous) => previous });
  const projects = { ...listed, data: listed.data?.items };
  const archived = showArchived ? (listed.data?.items.filter((p) => p.archivedAt).length ?? 0) : (listed.data?.hiddenArchived ?? 0);
  const [showForm, setShowForm] = useState(false);
  // The same percentage and waiting-on as the Making board (GET /api/productions), not the old nine-stage count.
  const board = useBoard().query;
  const byId = new Map((board.data?.items ?? []).map((x) => [x.id, x]));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Projects</h1>
        <button
          onClick={() => setShowForm((v) => !v)}
          className="rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700"
        >
          {showForm ? 'Cancel' : 'New project'}
        </button>
      </div>

      {showForm && <NewProjectForm />}

      {listed.isError && <p className="text-sm text-red-700">Could not load projects: {listed.error.message}</p>}
      {projects.data?.length === 0 && <p className="text-sm text-stone-500">{archived > 0 ? 'No project in use: every one is archived.' : 'No projects yet.'}</p>}
      {projects.data && projects.data.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-stone-200 bg-stone-50 text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="px-4 py-2 font-medium">Title</th>
                <th className="px-4 py-2 font-medium">Status</th>
                <th className="px-4 py-2 font-medium">Progress</th>
                <th className="px-4 py-2 font-medium">Runtime</th>
                <th className="px-4 py-2 font-medium">Created</th>
                <th className="px-4 py-2 font-medium">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {projects.data.map((p) => (
                <tr key={p.id} className="hover:bg-stone-50">
                  <td className="min-w-44 px-4 py-3">
                    <Link to={`/projects/${p.slug}`} className="font-medium text-stone-900 hover:underline">
                      {p.title}
                    </Link>
                    {p.archivedAt && <span className="ml-2 inline-flex items-center rounded-full bg-stone-200 px-2 py-0.5 align-middle text-xs font-medium whitespace-nowrap text-stone-700">Archived</span>}
                    {p.workingTitle && <div className="text-xs text-stone-500">{p.workingTitle}</div>}
                    {p.channel && <div className="text-xs text-stone-500">{p.channel.name}{p.channel.status !== 'ACTIVE' ? ` (${p.channel.status.toLowerCase()})` : ''}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={p.status} />
                  </td>
                  <td className="px-4 py-3">
                    <BoardProgress p={byId.get(p.id)} />
                  </td>
                  <td className="px-4 py-3 text-stone-600">{formatRuntime(p)}</td>
                  <td className="px-4 py-3 text-stone-600">{formatDate(p.createdAt)}</td>
                  <td className="px-4 py-3 text-stone-600">{formatDate(p.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ArchivedToggle shown={showArchived} count={archived} onToggle={() => setShowArchived((v) => !v)} />
    </div>
  );
}

function NewProjectForm() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    title: '',
    workingTitle: '',
    topic: '',
    category: 'Economic History',
    // Empty: the project follows its channel format's minutes.
    targetMinutesMin: '',
    targetMinutesMax: '',
    masterLanguage: 'en' as LanguageCode,
    channel: '',
  });
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels });
  const create = useMutation({
    mutationFn: () =>
      api.createProject({
        title: form.title,
        topic: form.topic,
        masterLanguage: form.masterLanguage,
        workingTitle: form.workingTitle || undefined,
        category: form.category || undefined,
        ...ownMinutes(form.targetMinutesMin, form.targetMinutesMax),
        channel: form.channel || undefined,
      }),
    onSuccess: (p) => {
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      void navigate(`/projects/${p.slug}`);
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  const input = 'mt-1 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm';

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg border border-stone-200 bg-white p-4 sm:grid-cols-2">
      <label className="text-sm">
        Title
        <input required className={input} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="South Sea Bubble" />
      </label>
      <label className="text-sm">
        Working title
        <input className={input} value={form.workingTitle} onChange={(e) => setForm({ ...form, workingTitle: e.target.value })} />
      </label>
      <label className="text-sm sm:col-span-2">
        Topic
        <input required className={input} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} placeholder="What the documentary is about, in one sentence" />
      </label>
      <label className="text-sm">
        Category
        <input className={input} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
      </label>
      <label className="text-sm">
        Channel
        <select className={input} value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })} data-new-project-channel>
          <option value="">No channel</option>
          {pickable(channels.data ?? []).map((ch) => (
            <option key={ch.id} value={ch.slug}>
              {ch.name} (guide v{ch.guideVersion ?? '?'}: pinned at creation)
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-3 gap-2">
        <label className="text-sm" title="Leave empty to follow the channel format's minutes">
          Min (min)
          <input type="number" min={1} max={180} className={input} value={form.targetMinutesMin} placeholder="format" onChange={(e) => setForm({ ...form, targetMinutesMin: e.target.value })} />
        </label>
        <label className="text-sm" title="Leave empty to follow the channel format's minutes">
          Max (min)
          <input type="number" min={1} max={180} className={input} value={form.targetMinutesMax} placeholder="format" onChange={(e) => setForm({ ...form, targetMinutesMax: e.target.value })} />
        </label>
        <label className="text-sm">
          Master language
          <select className={input} value={form.masterLanguage} onChange={(e) => setForm({ ...form, masterLanguage: e.target.value as LanguageCode })}>
            {LANGUAGE_CODES.map((code) => (
              <option key={code} value={code}>
                {SUPPORTED_LANGUAGES[code]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-xs text-stone-500 sm:col-span-2">
        Length: leave the minutes empty and the project follows its channel format ({DEFAULT_TARGET_MINUTES.min}–{DEFAULT_TARGET_MINUTES.max} min out of a channel); set them to give it a target of its own.
      </p>
      <div className="flex items-center gap-3 sm:col-span-2">
        <button disabled={create.isPending} className="rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-50">
          {create.isPending ? 'Creating…' : 'Create project'}
        </button>
        {create.isError && <span className="text-sm text-red-700">{create.error.message}</span>}
      </div>
    </form>
  );
}

/** The board's percentage and who it waits on; a dash when the board does not carry the film (yet). */
function BoardProgress({ p }: { p: ProductionProgress | undefined }) {
  if (!p) return <span className="text-stone-500">—</span>;
  return (
    <div className="min-w-40 space-y-1">
      <div className="flex items-center gap-2">
        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-stone-200" aria-hidden="true">
          <div className="h-full bg-stone-700" style={{ width: `${p.percent}%` }} />
        </div>
        <span className="text-xs text-stone-700 tabular-nums">{p.percent}%</span>
      </div>
      <p className="text-xs break-words text-stone-600">
        <span className="font-medium text-stone-800">{PROGRESS_WORDS.who[p.waitingOn.who]}:</span> {p.waitingOn.reason}
      </p>
    </div>
  );
}
