import { type ChannelListItemView, type EpisodeReadinessView, type MinuteRange } from '@docengine/core';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError, api, episodesApi, episodesOff, lifecycleApi } from '../api.ts';
import { EnginePlanImport } from '../studio-engine-import.tsx';
import { ChannelMark } from '../components/episode/ChannelMark.tsx';
import { SheetBar, Stepper, bigButton } from '../components/episode/sheet.tsx';
import { TopicIdeas } from '../components/episode/TopicIdeas.tsx';
import {
  SHEET_WORDS,
  SUGGEST_MAX,
  barWords,
  countOption,
  emptyDraft,
  guideMakes,
  minutesWords,
  pitchProblems,
  pitchRequest,
  plainRefusal,
  prefillFrom,
  refusalField,
  setLength,
  sheetChannel,
  validationField,
  withStories,
  type PitchDraft,
  type PitchField,
} from '../episode-plan.ts';

/**
 * New video (SW-028, mockup 02): one sheet for one start-to-finish path. For an anthology channel, step one leads with
 * what it is about (a topic, or none: the studio chooses the theme), then how many stories, how many real stories the
 * studio researches for the owner to pick from, and, folded away, the stories the owner has in mind and anything else
 * for the writer; "Find stories" starts the episode, which opens its page (step two: picking the stories). For a
 * single-film channel, today's route: the film is made and its research started. /new?channel=<slug>&from=<episode>
 */
export function NewVideoPage() {
  const [params, setParams] = useSearchParams();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const channels = useQuery({ queryKey: ['channels', 'list', 'all'], queryFn: () => lifecycleApi.channels(true) });
  const all = (channels.data?.items ?? []).filter((c) => !c.internal);
  const active = all.filter((c) => c.status === 'ACTIVE');
  // What each active channel makes, by its guide (never by whether episodes are switched on).
  const guides = useQueries({
    queries: active.map((c) => ({ queryKey: ['channel-guide', c.slug], queryFn: () => api.channelGuide(c.slug), retry: false, staleTime: 60_000 })),
  });
  const makesOf = (slug: string): 'EPISODE' | 'FILM' | null => {
    const q = guides[active.findIndex((c) => c.slug === slug)];
    if (!q) return null;
    return q.data ? guideMakes(q.data) : q.isError ? 'FILM' : null;
  };
  const wanted = params.get('channel');
  const guidesRead = guides.every((g) => !g.isPending);
  const { channel, unknown } = sheetChannel(all, wanted, makesOf);
  const live = channel?.status === 'ACTIVE' ? channel : null;
  const from = params.get('from');
  const [choosing, setChoosing] = useState(false);
  const guide = useQuery({ queryKey: ['channel-guide', channel?.slug], queryFn: () => api.channelGuide(channel!.slug), enabled: live !== null, retry: false, staleTime: 60_000 });
  const kind: 'EPISODE' | 'FILM' | null = live === null ? null : guide.data ? guideMakes(guide.data) : guide.isError ? 'FILM' : null;
  const episodesOn = health.data ? health.data.episodes === true : null;
  const readiness = useQuery({
    queryKey: ['readiness', live?.slug],
    queryFn: () => episodesApi.readiness(live!.slug),
    enabled: live !== null && episodesOn === true,
    retry: (n, err) => !episodesOff(err) && n < 1,
    // While the channel's topic ideas are being made, read again until they are in.
    refetchInterval: (q) => (q.state.data?.topicIdeas?.making ? 1_500 : false),
  });
  const connection = useQuery({ queryKey: ['connection', live?.slug], queryFn: () => api.connection(live!.slug), enabled: live !== null });
  const previous = useQuery({ queryKey: ['episode', from], queryFn: () => episodesApi.episode(from!), enabled: from !== null && kind === 'EPISODE' && episodesOn === true });

  const choose = (slug: string) => {
    const next = new URLSearchParams();
    next.set('channel', slug);
    setParams(next, { replace: true });
    setChoosing(false);
  };

  const r = readiness.data;
  // The sheet waits for the channel's guide; with no channel asked for, for every active channel's (to prefer one that makes episodes).
  const loading = channels.isPending || health.isPending || (!wanted && !guidesRead) || (live !== null && kind === null);

  return (
    <div className="space-y-5">
      <div>
        <Link to="/" className="inline-flex min-h-11 items-center gap-1 text-sm text-stone-500 hover:underline">
          ← Home
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-2xl font-semibold">{SHEET_WORDS.title}</h1>
          <EnginePlanImport current={live?.id} episodes={episodesOn === true}
            channels={active.map((c, index) => ({ ...c, format: guides[index]?.data ? guideMakes(guides[index].data) : null }))}/>
        </div>
        {channel && !loading && (
          <div className="mt-1 flex items-center gap-2 text-sm text-stone-700" data-sheet-for>
            <ChannelMark name={channel.name} />
            <p className="min-w-0 flex-1 break-words">
              For <b className="font-semibold text-stone-900">{channel.name}</b>
              {kind && ` · ${kind === 'EPISODE' ? SHEET_WORDS.forEpisode : SHEET_WORDS.forFilm}`}
            </p>
            {(active.length > 1 || (active.length > 0 && !live)) && (
              <button type="button" className="inline-flex min-h-11 shrink-0 items-center px-1 text-sm text-stone-600 underline" aria-expanded={choosing} onClick={() => setChoosing(!choosing)} data-change-channel>
                {SHEET_WORDS.change}
              </button>
            )}
          </div>
        )}
        {choosing && <ChannelChoice channels={active} current={live?.slug ?? null} onChoose={choose} />}
      </div>

      {loading && !channels.isError && <p className="text-sm text-stone-500">Loading…</p>}
      {channels.isError && <p className="text-sm break-words text-red-700">Could not load the channels: {channels.error.message}</p>}
      {unknown && wanted && !loading && (
        <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm break-words text-amber-950" data-unknown-channel>
          {SHEET_WORDS.channelUnknown(wanted, channel?.name ?? null)}
        </p>
      )}
      {channels.data && !loading && !channel && (
        <p className="text-sm text-stone-700">
          There is no active channel to make a video for.{' '}
          <Link to="/channels" className="inline-flex min-h-11 items-center underline">
            Channels
          </Link>
        </p>
      )}
      {channel && !live && !loading && (
        <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950" data-channel-off={channel.status}>
          <p className="break-words">{SHEET_WORDS.channelNotActive(channel.name, channel.status as 'PAUSED' | 'ARCHIVED')}</p>
          <Link to={`/channels/${channel.slug}`} className="inline-flex min-h-11 items-center font-medium underline">
            Open the channel
          </Link>
        </div>
      )}

      {live && !loading && kind === 'EPISODE' && episodesOn === false && <EpisodesOff name={live.name} />}
      {live && !loading && kind === 'EPISODE' && episodesOn && readiness.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {live && !loading && kind === 'EPISODE' && episodesOn && readiness.isError && <p className="text-sm break-words text-red-700">Could not read the channel: {plainRefusal(readiness.error.message)}</p>}
      {live && !loading && kind === 'EPISODE' && r && r.kind === 'EPISODE' && !r.ready && <NotReady r={r} />}
      {live && !loading && kind === 'EPISODE' && r && r.kind === 'EPISODE' && r.ready && (from === null || !previous.isPending) && (
        <EpisodeStepOne
          key={`${live.slug}:${previous.data?.id ?? ''}`}
          r={r}
          connection={connection.data ?? null}
          initial={previous.data ? prefillFrom(previous.data, countOption(r.counts, previous.data.storiesTarget)?.runtimeMinutes ?? null) : emptyDraft(r.counts[0]?.stories ?? 3)}
          setAside={previous.data?.status === 'DENIED' ? (previous.data.topic ?? previous.data.theme ?? null) : null}
        />
      )}
      {live && !loading && kind === 'FILM' && (r?.ready === false && r.refusal?.code !== 'NOT_ANTHOLOGY' && r.refusal?.code !== 'NO_GUIDE' ? <NotReady r={r} /> : <FilmStepOne key={live.slug} channel={live} film={r?.film ?? null} connection={connection.data ?? null} />)}
    </div>
  );
}

/** An anthology channel while episodes are switched off: said so, and nothing to start (never a single film instead). */
function EpisodesOff({ name }: { name: string }) {
  return (
    <div className="space-y-1 rounded-lg border border-stone-200 bg-white p-4 text-sm text-stone-700" data-episodes-off>
      <p className="text-base font-semibold text-stone-900">{SHEET_WORDS.episodesOff}</p>
      <p className="break-words">{SHEET_WORDS.episodesOffNote(name)}</p>
    </div>
  );
}

function ChannelChoice({ channels, current, onChoose }: { channels: readonly ChannelListItemView[]; current: string | null; onChoose: (slug: string) => void }) {
  return (
    <ul className="mt-2 divide-y divide-stone-100 rounded-lg border border-stone-200 bg-white" aria-label="Channels">
      {channels.map((c) => (
        <li key={c.id}>
          <button type="button" onClick={() => onChoose(c.slug)} className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm" aria-current={c.slug === current ? 'true' : undefined}>
            <ChannelMark name={c.name} />
            <span className={`min-w-0 flex-1 break-words ${c.slug === current ? 'font-semibold' : ''}`}>{c.name}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Why the channel cannot start an episode now, in its words; an episode already being pitched is linked. */
function NotReady({ r }: { r: EpisodeReadinessView }) {
  return (
    <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950" data-not-ready={r.refusal?.code}>
      <p className="break-words">{r.refusal?.message}.</p>
      {r.refusal?.episodeId && (
        <Link to={`/episodes/${r.refusal.episodeId}`} className="inline-flex min-h-11 items-center font-medium underline">
          Open it
        </Link>
      )}
      {r.refusal?.code === 'NO_EPISODE_BUDGET' && (
        <Link to={`/channels/${r.channel.slug}`} className="inline-flex min-h-11 items-center font-medium underline">
          Open the channel
        </Link>
      )}
    </div>
  );
}

function Field({ label, htmlFor, note, problem, big, children }: { label: string; htmlFor?: string; note?: ReactNode; problem?: string | null; big?: boolean; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className={`block font-semibold text-stone-900 ${big ? 'text-lg' : 'text-sm'}`}>
        {label}
      </label>
      {children}
      {note && <p className="text-xs leading-snug text-stone-600">{note}</p>}
      {problem && (
        <p role="alert" className="text-sm break-words text-red-700" data-problem>
          {problem}
        </p>
      )}
    </div>
  );
}

const box = 'w-full min-w-0 rounded-lg border border-stone-300 bg-white px-3 py-2.5 text-base placeholder:text-stone-400 focus:border-stone-900 focus:outline-none';

/** A part of step one folded away until the owner opens it (open from the start when it holds something). */
function Optional({ title, open, onOpen, children, name }: { title: string; open: boolean; onOpen: () => void; children: ReactNode; name: string }) {
  return (
    <section className="rounded-lg border border-stone-200 bg-white" data-optional={name} data-open={open}>
      <button type="button" className="flex min-h-12 w-full items-center gap-2 px-3 text-left" aria-expanded={open} onClick={onOpen} disabled={open}>
        <span className="min-w-0 flex-1 text-sm font-semibold break-words text-stone-900">{title}</span>
        <span className="text-xs text-stone-500">{SHEET_WORDS.optional}</span>
        {!open && (
          <svg viewBox="0 0 20 20" className="size-4 text-stone-500" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path d="M5 8l5 5 5-5" />
          </svg>
        )}
      </button>
      {open && <div className="space-y-1 px-3 pb-3">{children}</div>}
    </section>
  );
}

/** The refusal the server gave, under the field it is about (or in the bar). */
function refusalOf(err: unknown): { field: PitchField; message: string } | null {
  if (!(err instanceof ApiError)) return err instanceof Error ? { field: 'general', message: err.message } : null;
  if (err.status === 400) return validationField(err.body) ?? { field: 'general', message: plainRefusal(err.message) };
  const message = plainRefusal((err.body as { message?: string } | null)?.message ?? err.message);
  return { field: refusalField(message), message: `${message}.` };
}

/** Step one for an anthology channel: what the owner wants, and "Find stories". */
function EpisodeStepOne({ r, connection, initial, setAside }: { r: EpisodeReadinessView; connection: { configured: boolean; connected: boolean } | null; initial: PitchDraft; setAside: string | null }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [d, setD] = useState<PitchDraft>(initial);
  const [lengthOpen, setLengthOpen] = useState(initial.minMinutes !== '');
  const [namedOpen, setNamedOpen] = useState(initial.named.trim() !== '');
  const [briefOpen, setBriefOpen] = useState(initial.brief.trim() !== '');
  const option = countOption(r.counts, d.stories) ?? r.counts[0]!;
  const window = option.runtimeMinutes;
  const problems = pitchProblems(d, window);
  // One pitch a tap: a second tap while the first is sent sends nothing (the button stays pressed until the page moves on).
  const sending = useRef(false);
  const start = useMutation({
    mutationFn: () => episodesApi.pitch(r.channel.slug, pitchRequest(d)),
    onSuccess: (ep) => {
      void qc.invalidateQueries({ queryKey: ['episodes'] });
      void qc.invalidateQueries({ queryKey: ['readiness'] });
      void qc.invalidateQueries({ queryKey: ['inbox'] });
      void navigate(ep.href);
    },
    onError: () => {
      sending.current = false;
    },
  });
  const refused = start.isError ? refusalOf(start.error) : null;
  const problemOf = (f: PitchField) => problems[f] ?? (refused?.field === f ? refused.message : null);
  const set = (patch: Partial<PitchDraft>) => {
    setD({ ...d, ...patch });
    if (start.isError) start.reset();
  };
  const bar = barWords({ stories: d.stories, window: setLength(d) ?? window, capUsd: option.episodeCapUsd, expectedUsd: option.expectedUsd });
  const blocked = Object.keys(problems).length > 0;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (blocked || sending.current) return;
    sending.current = true;
    start.mutate();
  };

  return (
    <form onSubmit={submit} className="space-y-6" data-step-one>
      {r.autonomy && !r.autonomy.runsOnItsOwn && r.autonomy.message && (
        <div className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm leading-snug break-words text-amber-950" data-waits-for-you={r.autonomy.autopilot ? 'L0' : 'autopilot-off'}>
          <p>{r.autonomy.message}</p>
          {r.autonomy.autopilot && (
            <Link to={`/channels/${encodeURIComponent(r.channel.slug)}#autonomy`} className="inline-flex min-h-11 items-center font-semibold underline">
              Open {r.channel.name}'s autonomy setting
            </Link>
          )}
        </div>
      )}

      <Field
        label={SHEET_WORDS.topic}
        htmlFor="sheet-topic"
        big
        problem={problemOf('topic')}
        note={setAside ? SHEET_WORDS.topicSetAside(setAside) : SHEET_WORDS.topicNote}
      >
        <input id="sheet-topic" className={box} value={d.topic} maxLength={120} placeholder={SHEET_WORDS.topicPlaceholder} onChange={(e) => set({ topic: e.target.value })} data-field="topic" />
        <TopicIdeas slug={r.channel.slug} ideas={r.topicIdeas} topic={d.topic} onPick={(topic) => set({ topic })} />
      </Field>

      <Field label={SHEET_WORDS.stories} problem={problemOf('stories')}>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={SHEET_WORDS.stories}>
          {r.counts.map((c) => (
            <button
              key={c.stories}
              type="button"
              role="radio"
              aria-checked={d.stories === c.stories}
              onClick={() => {
                setD(withStories(d, c.stories));
                if (start.isError) start.reset();
              }}
              className={`inline-flex min-h-11 min-w-12 items-center justify-center rounded-full px-4 text-base font-semibold tabular-nums ${d.stories === c.stories ? 'bg-stone-900 text-white' : 'bg-white text-stone-800 ring-1 ring-stone-300 hover:bg-stone-50'}`}
              data-count={c.stories}
            >
              {c.stories}
            </button>
          ))}
        </div>
        <p className="text-sm text-stone-700">
          {d.stories} stories run {minutesWords(window)} in all.{' '}
          {!lengthOpen && (
            <button type="button" className="inline-flex min-h-11 items-center text-sm text-stone-600 underline" onClick={() => setLengthOpen(true)} data-set-length>
              {SHEET_WORDS.setLength}
            </button>
          )}
        </p>
      </Field>

      {lengthOpen && (
        <Field label={SHEET_WORDS.setLength} note={`Between ${window.min} and ${window.max} minutes for ${d.stories} stories. ${SHEET_WORDS.lengthNote}`} problem={problemOf('length')}>
          <div className="flex items-center gap-2">
            <input aria-label="Shortest, minutes" inputMode="decimal" className={`${box} w-24`} value={d.minMinutes} placeholder={String(window.min)} onChange={(e) => set({ minMinutes: e.target.value })} />
            <span className="text-stone-500">to</span>
            <input aria-label="Longest, minutes" inputMode="decimal" className={`${box} w-24`} value={d.maxMinutes} placeholder={String(window.max)} onChange={(e) => set({ maxMinutes: e.target.value })} />
            <span className="text-sm text-stone-600">min</span>
          </div>
        </Field>
      )}

      <Field label={SHEET_WORDS.suggest} note={SHEET_WORDS.suggestNote} problem={problemOf('suggest')}>
        <Stepper value={d.suggest} min={d.stories} max={SUGGEST_MAX} label={SHEET_WORDS.suggest} onChange={(n) => set({ suggest: n })} name="suggest" />
      </Field>

      <div className="space-y-2">
        <Optional title={SHEET_WORDS.named} open={namedOpen || problemOf('named') !== null} onOpen={() => setNamedOpen(true)} name="named">
          <label htmlFor="sheet-named" className="sr-only">
            {SHEET_WORDS.named}
          </label>
          <textarea id="sheet-named" className={`${box} min-h-28`} rows={Math.max(3, Math.min(6, d.stories))} value={d.named} placeholder={'Hanoi rat bounty, 1902\nDiocletian’s price edict, 301 AD'} onChange={(e) => set({ named: e.target.value })} data-field="named" />
          <p className="text-xs leading-snug text-stone-600">
            {SHEET_WORDS.namedNote} At most {d.stories}.
          </p>
          {problemOf('named') && (
            <p role="alert" className="text-sm break-words text-red-700" data-problem>
              {problemOf('named')}
            </p>
          )}
        </Optional>
        <Optional title={SHEET_WORDS.brief} open={briefOpen || problemOf('brief') !== null} onOpen={() => setBriefOpen(true)} name="brief">
          <label htmlFor="sheet-brief" className="sr-only">
            {SHEET_WORDS.brief}
          </label>
          <textarea id="sheet-brief" className={`${box} min-h-20`} rows={2} value={d.brief} maxLength={2000} onChange={(e) => set({ brief: e.target.value })} data-field="brief" />
          {problemOf('brief') && (
            <p role="alert" className="text-sm break-words text-red-700" data-problem>
              {problemOf('brief')}
            </p>
          )}
        </Optional>
      </div>

      <SheetBar what={bar.what} cost={bar.cost} connection={connection} connectHref={`/api/channels/${encodeURIComponent(r.channel.slug)}/youtube/connect`} error={refused?.field === 'general' ? refused.message : null}>
        <button type="submit" className={bigButton} disabled={blocked || start.isPending || start.isSuccess} data-find-stories>
          {start.isPending || start.isSuccess ? 'Starting…' : SHEET_WORDS.findStories}
        </button>
      </SheetBar>
    </form>
  );
}

/** Step one for a single-film channel: today's route (the film is made, then its research is started). */
function FilmStepOne({ channel, film, connection }: { channel: ChannelListItemView; film: EpisodeReadinessView['film']; connection: { configured: boolean; connected: boolean } | null }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const sending = useRef(false);
  const start = useMutation({
    onError: () => {
      sending.current = false;
    },
    mutationFn: async () => {
      const p = await api.createProject({ title: title.trim(), topic: topic.trim(), channel: channel.slug });
      await api.enqueueJob(p.id, { type: 'RESEARCH' });
      return p;
    },
    onSuccess: (p) => {
      void qc.invalidateQueries({ queryKey: ['projects'] });
      void qc.invalidateQueries({ queryKey: ['productions'] });
      void navigate(`/projects/${p.slug}`);
    },
  });
  const minutes: MinuteRange = film?.minutes ?? { min: channel.targetMinutesMin, max: channel.targetMinutesMax };
  const bar = barWords({ stories: null, window: minutes, capUsd: film?.capUsd ?? null });
  const ready = title.trim().length > 0 && topic.trim().length > 0;
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready || sending.current) return;
        sending.current = true;
        start.mutate();
      }}
      data-film-step
    >
      <h2 className="text-lg font-semibold">{SHEET_WORDS.filmTitle}</h2>
      <Field label={SHEET_WORDS.filmTitleLabel} htmlFor="film-title">
        <input id="film-title" className={box} value={title} maxLength={200} placeholder="The South Sea Bubble" onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={SHEET_WORDS.filmTopicLabel} htmlFor="film-topic">
        <input id="film-topic" className={box} value={topic} maxLength={500} placeholder="What the film is about" onChange={(e) => setTopic(e.target.value)} />
      </Field>
      <SheetBar what={bar.what} cost={bar.cost} connection={connection} connectHref={`/api/channels/${encodeURIComponent(channel.slug)}/youtube/connect`} error={start.isError ? plainRefusal(start.error.message) : null}>
        <button type="submit" className={bigButton} disabled={!ready || start.isPending}>
          {start.isPending ? 'Starting…' : SHEET_WORDS.start}
        </button>
      </SheetBar>
    </form>
  );
}
