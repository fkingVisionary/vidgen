import { ACTIVITY_WORDS, AUTONOMY_LABELS, AUTONOMY_LEVELS, BUILT_AUTONOMY_LEVELS, PRESENTER_SET_KEYS, SCRIPT_STYLES, SCRIPT_STYLE_PROFILES, type AutonomyLevel, type ChannelView, type GuideRuleArea, type MusicSource, type MusicTone, type ScriptStyleKey } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Link, useParams } from 'react-router';
import { api, episodesApi, lifecycleApi, type CastLibraryView, type EffectiveGuideView, type MusicTrackView } from '../api.ts';
import {
  AREA_WORDS,
  BASIS_WORDS,
  CAST_STATUS_WORDS,
  EMPORIUM_CAUTION,
  EMPTY_UPLOAD,
  MUSIC_SOURCE_WORDS,
  OTHER_SOURCES,
  OTHER_SOURCE_HINTS,
  RULE_AREAS,
  SOURCE_RULE_WORDS,
  TONES,
  audioType,
  emporiumForFile,
  emporiumForm,
  emporiumOption,
  emporiumRefusal,
  emporiumText,
  energyText,
  megabytes,
  musicRuleText,
  pacingText,
  personChoices,
  plainReason,
  trackLength,
  uploadMeta,
  uploadSize,
  type UploadForm,
} from '../animation-plan.ts';
import { BrandSection, CostumesWaitingLine } from '../components/brand.tsx';
import { CastRedraw } from '../components/cast-redraw.tsx';
import { ModernSamples } from '../components/modern-samples.tsx';
import { NewVideoButton } from '../components/episode/ChannelMark.tsx';
import { AskFirst } from '../components/ask-first.tsx';
import { autonomyAsk, autonomySaved, pressSave, raisesLevel } from '../ask-plan.ts';
import { SHEET_WORDS, guideMakes } from '../episode-plan.ts';
import { levelSaid } from '../judge-plan.ts';
import { ERA_CHOICES, ERA_WORDS, eraFormOf, eraFromForm, eraSummary, type EraForm } from '../era-plan.ts';
import { ReviewNoteItem, useChannelChange } from '../components/review-notes.tsx';
import { IdeaCard, PITCH_IDEAS_LABEL, useIdeaRefresh } from '../components/ideas.tsx';
import { ChannelStateBanner } from '../components/lifecycle.tsx';
import { KEPT_IDEAS } from '../lifecycle-plan.ts';
import { input, pill, primary, secondary, summary, tag } from '../components/ui.ts';
import { formatDate } from '../format.ts';
import { useStudioSession } from '../studio-account.tsx';

/**
 * A channel: its style guide (look, music tone profile, pacing, captions
 * and the rules its review notes became, each with where it came from), a
 * rule added by hand, the open review notes, the cast library, and the
 * music library — a track uploaded with its licence fields (an Emporium
 * track picked from its list fills them in), or the Emporium imported, and
 * what to do when its site refuses the server's download. /channels/:ref
 */
export function ChannelPage() {
  const { ref = '' } = useParams();
  const { workspace, user } = useStudioSession();
  const managesChannel = !user || user.role === 'OWNER';
  const guide = useQuery({ queryKey: ['channel-guide', ref], queryFn: () => api.channelGuide(ref) });
  // Read by its ref whatever its state: the list leaves an archived channel out, and this page is how it is brought back.
  const one = useQuery({ queryKey: ['channels', 'one', ref], queryFn: () => lifecycleApi.channel(ref) });
  if (guide.isPending || one.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  if (guide.isError) return <p className="text-sm text-red-700">Could not load the channel: {plainReason(guide.error.message)}</p>;
  const channel = one.data ?? null;
  const name = channel?.name ?? guide.data.channelSlug;
  // An archived channel is read, not worked in: its guide, rules and cast stay on the page, every action section leaves it.
  const archived = channel?.status === 'ARCHIVED';
  return (
    <div className="space-y-6">
      <div>
        <Link to="/channels" className="text-sm text-stone-500 hover:underline">
          ← Channels
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-2xl font-semibold break-words">{name}</h1>
          <span className={`${pill} bg-stone-100 text-stone-700`}>style guide v{guide.data.version}</span>
        </div>
        {channel?.niche && <p className="mt-1 text-sm break-words text-stone-600">{channel.niche}</p>}
        {/* An internal channel is not in the feed (its lines are the studio's own): no link to a slice it has not. */}
        {channel && !channel.internal && (
          <Link to={`/more/activity?channel=${encodeURIComponent(channel.slug)}`} className="inline-flex min-h-11 items-center text-sm text-stone-700 underline" data-channel-activity>
            {ACTIVITY_WORDS.channelLink}
          </Link>
        )}
        {channel && channel.status !== 'ACTIVE' && (
          <div className="mt-3">
            <ChannelStateBanner channel={channel} />
          </div>
        )}
        <CostumesWaitingLine channelRef={ref} />
        <p className="mt-2 text-xs text-stone-500">A guide version is never changed: a new rule makes the next version. Each video keeps the rules, styles and anchors of the version that was newest when it joined the channel until someone adopts a newer one on its project page (a video that joined before versions were pinned follows the newest until then); new videos start on this version. The autonomy level, the channel's voice and the pitch length are live settings that act on what happens next, and the cast library is shared by every version.</p>
      </div>
      {workspace.kind === 'customer' && channel?.status === 'ACTIVE' && managesChannel && (
        <CustomerNarrator key={channel.id + channel.voiceProfileFamilyId} channelRef={ref} current={channel.voiceProfileFamilyId} level={channel.autonomyLevel} language={guide.data.content.profile.identity.language} />
      )}
      {workspace.kind === 'customer' && channel?.status === 'ACTIVE' && !managesChannel && !channel.voiceProfileFamilyId && (
        <p className="text-sm text-stone-600">Ask the workspace owner to choose a narrator before making a sample or narrating a film.</p>
      )}
      {/* The sample sits at the top, where the owner looks first: a short real render of the channel's look, voice and sound. */}
      {!archived && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-stone-200 bg-white p-4" data-channel-sample-box>
          <Link
            to={`/channels/${encodeURIComponent(ref)}/sample`}
            className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-white px-4 text-sm font-semibold text-stone-900 ring-1 ring-stone-900 hover:bg-stone-50"
            data-channel-sample
          >
            Make a 30-second sample
          </Link>
          <p className="min-w-0 flex-1 basis-48 text-sm text-stone-600">See and hear {name}'s look, narrator and sound on a short true story before you make a full video.</p>
        </div>
      )}
      {/* MODEL-1: the same people and places drawn by each candidate drawing model, side by side (Say What? only: story 1's). */}
      {!archived && managesChannel && workspace.kind === 'owner' && channel?.slug === 'say-what' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-stone-200 bg-white p-4" data-channel-models-box>
          <Link
            to={`/channels/${encodeURIComponent(ref)}/models`}
            className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-white px-4 text-sm font-semibold text-stone-900 ring-1 ring-stone-900 hover:bg-stone-50"
            data-channel-models
          >
            Compare drawing models
          </Link>
          <p className="min-w-0 flex-1 basis-48 text-sm text-stone-600">The same people and places from story 1 drawn by each drawing model, side by side, before you pick one.</p>
        </div>
      )}
      {/* MODERN-1: the person and place of today a story of the last decades is drawn with (amber while none is picked). */}
      {!archived && <ModernSamples channelRef={ref} />}
      <BrandSection channelRef={ref} />
      {managesChannel && channel?.status === 'ACTIVE' && <AutonomySection channelRef={ref} channel={channel} />}
      {!archived && managesChannel && <ConnectionSection channelRef={ref} />}
      {archived ? <KeptIdeasSection channelRef={ref} /> : anthologyOf(guide.data) ? <EpisodesSection name={name} slug={channel?.slug ?? ref} format={anthologyOf(guide.data)!} active={channel?.status === 'ACTIVE'} /> : <IdeasSection channelRef={ref} />}
      {!archived && <ScriptStyleSection guide={guide.data} />}
      {!archived && <StoryErasSection key={guide.data.version} guide={guide.data} />}
      <GuideSection guide={guide.data} />
      <RulesSection guide={guide.data} frozen={archived} />
      {!archived && <NotesSection channelRef={ref} name={name} />}
      <CastSection channelRef={ref} frozen={archived} />
      {!archived && <MusicSection channelRef={ref} />}
    </div>
  );
}

/** Updating a channel at L1 can start paid work. Only allow standalone narrator changes in manual mode. */
function CustomerNarrator({ channelRef, current, level, language }: { channelRef: string; current: string | null; level: AutonomyLevel; language: string }) {
  const [choice, setChoice] = useState(current ?? '');
  const library = useQuery({ queryKey: ['voice-profiles', false], queryFn: () => api.voiceProfiles(false) });
  const queryClient = useQueryClient();
  const save = useChannelChange(
    () => api.setChannelAutonomy(channelRef, { level: 'L0', voiceProfileFamilyId: choice }),
    () => void queryClient.invalidateQueries({ queryKey: ['channel-sample', channelRef] }),
  );
  const provider = library.data?.provider;
  const voices = library.data?.families.filter((v) => v.current && !v.archived && v.language === language && (provider?.mock || v.provider === provider?.name)) ?? [];
  const selected = voices.some((v) => v.id === choice);
  return (
    <Section title="Narrator">
      <p className="text-sm text-stone-600">
        Choose a voice before making a sample or narrating a film. <Link to="/voice-profiles" className="underline">Manage voice profiles</Link>
      </p>
      {library.isPending && <p className="text-sm text-stone-500">Loading voices…</p>}
      {library.isError && <p className="text-sm text-red-700">{plainReason(library.error.message)}</p>}
      {library.isSuccess && !voices.length && <p className="text-sm text-stone-600">Create a voice profile for this channel’s language ({language}) in the library first.</p>}
      {!!voices.length && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (level === 'L0' && selected && choice !== current) save.mutate(undefined); }}>
          <label className="min-w-0 flex-1 basis-48 text-xs text-stone-600">
            Voice profile
            <select className={input + ' min-h-11'} value={selected ? choice : ''} disabled={level !== 'L0' || save.isPending} onChange={(e) => setChoice(e.target.value)}>
              <option value="" disabled>Choose a narrator</option>
              {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </label>
          <button className={primary + ' min-h-11'} disabled={level !== 'L0' || save.isPending || !selected || choice === current}>Save narrator</button>
        </form>
      )}
      {level !== 'L0' && <p className="text-sm text-stone-600">Set <a href="#autonomy" className="underline">autonomy</a> to Manual before changing the channel’s narrator.</p>}
      {save.error && <p role="alert" className="text-sm text-red-700">{plainReason(save.error.message)}</p>}
    </Section>
  );
}

function Section({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="space-y-3 rounded-lg border border-stone-200 bg-white p-4" data-section={title}>
      <h2 className="text-base font-semibold text-stone-900">{title}</h2>
      {children}
    </section>
  );
}

const Tones = ({ tones, tone }: { tones: readonly string[]; tone: string }) => (
  <span className="flex flex-wrap gap-1">
    {tones.length ? (
      tones.map((t) => (
        <span key={t} className={`${pill} ${tone}`}>
          {t}
        </span>
      ))
    ) : (
      <span className="text-xs text-stone-500">none</span>
    )}
  </span>
);

/**
 * Who decides the gates of the channel's productions: L0 a person every time, L1 the Judge between the idea and the
 * finished video. KI-975: a raise starts paid work on the channel's open videos at once, so it is asked about
 * first, with what goes on by itself and about what it costs (autonomyAsk); lowering the level saves at once. The
 * money comes from the open episodes as Making reads them: never from an episode's readiness, whose read can start a
 * paid set of topic ideas.
 */
export function AutonomySection({ channelRef, channel }: { channelRef: string; channel: ChannelView }) {
  const level = channel.autonomyLevel;
  const [chosen, setChosen] = useState<AutonomyLevel>(level);
  // The choice goes back to the channel's level whenever that changes (a pause elsewhere, a save here).
  useEffect(() => setChosen(level), [level]);
  return <AutonomyChoice channelRef={channelRef} channel={channel} chosen={chosen} onChoose={setChosen} />;
}

interface AutonomyChoiceProps {
  channelRef: string;
  channel: ChannelView;
  /** The level in the list, saved or not. */
  chosen: AutonomyLevel;
  onChoose: (level: AutonomyLevel) => void;
}

/** The section for the level chosen in it: its list, its Save with the question a raise asks, and what a save did. */
export function AutonomyChoice({ channelRef, channel, chosen, onChoose }: AutonomyChoiceProps) {
  const level = channel.autonomyLevel;
  const raising = raisesLevel(level, chosen);
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const episodes = useQuery({
    queryKey: ['episodes', 'open'],
    queryFn: () => episodesApi.list(true),
    enabled: raising && health.data?.episodes === true,
  });
  const question = autonomyAsk({
    name: channel.name,
    from: level,
    to: chosen,
    autonomy: channel.autonomy,
    episodes: health.data?.episodes === false ? [] : episodes.data?.filter((e) => e.channel.id === channel.id),
  });
  const save = useChannelChange((to: AutonomyLevel) => api.setChannelAutonomy(channelRef, { level: to }));
  const off = chosen === level || save.isPending;
  return (
    <Section title="Autonomy" id="autonomy">
      <p className="text-xs text-stone-500">
        Its productions inherit it. On Two gates you approve the idea (the research dossier) and the finished video; the Judge scores every gate between, sends work back with fixes (at most twice) and leaves anything it doubts to you. Every paid step stays within the per-video budget.
      </p>
      <AskFirst question={question ?? ''} onYes={() => save.mutate(chosen)} off={off}>
        {(askFirst) => (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              pressSave({ off, question, ask: askFirst, save: () => save.mutate(chosen) });
            }}
          >
            <label className="block min-w-0 flex-1 basis-64">
              <span className="block text-xs text-stone-500">Level</span>
              <select value={chosen} onChange={(e) => onChoose(e.target.value as AutonomyLevel)} className={`${input} min-h-11`} aria-label="Autonomy level">
                {AUTONOMY_LEVELS.map((l) => (
                  <option key={l} value={l} disabled={!BUILT_AUTONOMY_LEVELS.includes(l)}>
                    {levelSaid(AUTONOMY_LABELS[l])}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className={`${primary} min-h-11`} disabled={off}>
              Save
            </button>
          </form>
        )}
      </AskFirst>
      {save.data && save.data.autonomyLevel === chosen && (
        <p className="text-sm break-words text-stone-700" role="status" data-autonomy-saved>
          {autonomySaved({ level: save.data.autonomyLevel, checked: save.data.projects, autonomy: channel.autonomy })}
        </p>
      )}
      {save.error && <p className="text-xs break-words text-red-700">{plainReason(save.error.message)}</p>}
    </Section>
  );
}

/** The channel's publishing account: connect it once (a sign-in), and what it is allowed to do. */
function ConnectionSection({ channelRef }: { channelRef: string }) {
  const conn = useQuery({ queryKey: ['connection', channelRef], queryFn: () => api.connection(channelRef) });
  const qc = useQueryClient();
  const disconnect = useMutation({ mutationFn: () => api.disconnect(channelRef), onSuccess: () => void qc.invalidateQueries({ queryKey: ['connection', channelRef] }) });
  const c = conn.data;
  const justConnected = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('connected') === '1';
  return (
    <Section title="Publishing account">
      <div className="space-y-2 text-sm" data-connection>
        {!c ? (
          <p className="text-xs text-stone-500">Loading…</p>
        ) : !c.configured ? (
          <p className="text-xs break-words text-amber-800">Publishing is not set up on the server yet: it needs a Google Cloud OAuth client (YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET).</p>
        ) : c.connected ? (
          <>
            <p>
              Connected to <span className="font-medium">{c.externalTitle}</span>
              {justConnected ? <span className="ml-2 text-xs text-emerald-700">just now</span> : null}
            </p>
            <p className="text-xs text-stone-600">
              {c.longUploads === 'allowed' ? 'Phone-verified: long uploads and custom thumbnails allowed.' : 'Not phone-verified yet: videos over 15 minutes and custom thumbnails need a phone-verified account (YouTube Studio → Settings → Channel → Feature eligibility).'}
            </p>
            <div className="flex flex-wrap gap-2">
              <a href={`/api/channels/${encodeURIComponent(channelRef)}/youtube/connect`} className="min-h-10 rounded-md border border-stone-300 px-3 py-2 text-xs font-medium text-stone-800">
                Reconnect
              </a>
              <button type="button" disabled={disconnect.isPending} onClick={() => disconnect.mutate()} className="min-h-10 rounded-md border border-stone-300 px-3 text-xs font-medium text-stone-800 disabled:opacity-40">
                Disconnect
              </button>
            </div>
          </>
        ) : (
          <>
            {c.status === 'ERROR' && <p className="text-xs break-words text-red-700">The sign-in stopped working: {c.lastError}</p>}
            <p className="text-xs text-stone-600">Connect the channel's account once; approved videos are then uploaded to it on schedule. Nothing is ever uploaded that you did not approve.</p>
            <a href={`/api/channels/${encodeURIComponent(channelRef)}/youtube/connect`} className="inline-block min-h-10 rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white">
              Connect the publishing account
            </a>
          </>
        )}
      </div>
    </Section>
  );
}

type AnthologyFormat = { stories: { min: number; max: number } | null; totalMinutes: { min: number; max: number } };

/** The channel's anthology format when its default format is one (guideMakes): its videos are episodes of several stories. */
function anthologyOf(guide: EffectiveGuideView): AnthologyFormat | null {
  if (guideMakes(guide) !== 'EPISODE') return null;
  const format = guide.content.profile?.editorial?.formats?.find((f) => f.key === 'ANTHOLOGY');
  return format ? (format as AnthologyFormat) : null;
}

/**
 * An anthology channel makes episodes, not single films, so the single-film Ideas agent is not offered here: its ideas
 * would each become a one-story video. An episode is started from the New video sheet, which this section opens.
 */
function EpisodesSection({ name, slug, format, active }: { name: string; slug: string; format: AnthologyFormat; active: boolean }) {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const stories = format.stories ? `${format.stories.min}–${format.stories.max} true stories` : 'several true stories';
  // Episodes switched off (EPISODES_ENABLED): said so, and nothing to start (the channel makes no single films either).
  const off = health.data !== undefined && health.data.episodes !== true;
  const startable = active && health.data?.episodes === true;
  return (
    <Section title="Episodes">
      <p className="text-sm text-stone-700">
        {name} makes episodes of {stories}, {format.totalMinutes.min}–{format.totalMinutes.max} minutes in all{startable ? ': start one here.' : '.'}
      </p>
      {off && (
        <p className="rounded-md bg-stone-100 px-3 py-2 text-sm text-stone-800" data-episodes-off>
          <b className="font-semibold">{SHEET_WORDS.episodesOff}.</b> Nothing can be started on {name} until they are switched on.
        </p>
      )}
      {startable && <NewVideoButton channel={slug} />}
    </Section>
  );
}

/** The channel's Ideas agent: its length, a new batch on demand, every idea it pitched and what became of it. */
function IdeasSection({ channelRef }: { channelRef: string }) {
  const ideas = useQuery({ queryKey: ['ideas', channelRef], queryFn: () => api.ideas({ channel: channelRef }) });
  const channels = useQuery({ queryKey: ['channels'], queryFn: api.channels });
  const channel = channels.data?.find((c) => c.slug === channelRef || c.id === channelRef);
  const [batchId, setBatchId] = useState<string | null>(null);
  const refresh = useIdeaRefresh();
  const batch = useQuery({
    queryKey: ['idea-batch', batchId],
    queryFn: () => api.ideaBatch(batchId!),
    enabled: !!batchId,
    refetchInterval: (q) => (q.state.data?.status === 'RUNNING' ? 3000 : false),
  });
  const done = batch.data && batch.data.status !== 'RUNNING';
  useEffect(() => {
    if (done) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);
  const generate = useMutation({ mutationFn: () => api.generateIdeas(channelRef, 5), onSuccess: (b) => setBatchId(b.id) });
  const [min, setMin] = useState<number | null>(null);
  const [max, setMax] = useState<number | null>(null);
  const length = useChannelChange(() => api.setChannelLength(channelRef, { targetMinutesMin: min ?? channel?.targetMinutesMin ?? 8, targetMinutesMax: max ?? channel?.targetMinutesMax ?? 12 }), () => undefined);
  const list = ideas.data ?? [];
  const waiting = list.filter((i) => i.status === 'PITCHED');
  const decided = list.filter((i) => i.status !== 'PITCHED');
  return (
    <Section title="Ideas">
      <div className="space-y-3 text-sm" data-ideas>
        <p className="text-xs text-stone-500">The channel's Ideas agent pitches its next long videos from its niche, script style, rules and history; every denial's reason teaches the next batch. Approve an idea here or in the Inbox and its research starts at once. On autopilot, the channel is kept topped up with ideas.</p>
        <div className="flex flex-wrap items-end gap-3">
          <button type="button" disabled={generate.isPending || batch.data?.status === 'RUNNING'} onClick={() => generate.mutate()} className="min-h-10 rounded-md bg-stone-900 px-4 text-sm font-medium text-white disabled:opacity-40">
            {batch.data?.status === 'RUNNING' ? 'Pitching ideas…' : PITCH_IDEAS_LABEL}
          </button>
          <label className="text-xs text-stone-600">
            Video length (min)
            <span className="mt-1 flex items-center gap-1">
              <input type="number" min={1} max={180} value={min ?? channel?.targetMinutesMin ?? ''} onChange={(e) => setMin(Number(e.target.value))} className="w-16 rounded border border-stone-300 px-2 py-1" aria-label="Shortest length in minutes" />
              –
              <input type="number" min={1} max={180} value={max ?? channel?.targetMinutesMax ?? ''} onChange={(e) => setMax(Number(e.target.value))} className="w-16 rounded border border-stone-300 px-2 py-1" aria-label="Longest length in minutes" />
            </span>
          </label>
          <button type="button" disabled={(min === null && max === null) || length.isPending} onClick={() => length.mutate(undefined)} className="min-h-10 rounded-md border border-stone-300 px-3 text-xs font-medium text-stone-800 disabled:opacity-40">
            Save length
          </button>
        </div>
        {generate.error && <p className="text-xs break-words text-red-700">{plainReason(generate.error.message)}</p>}
        {batch.data?.status === 'FAILED' && <p className="text-xs break-words text-red-700">The batch failed: {batch.data.error}</p>}
        {batch.data?.status === 'SUCCEEDED' && (
          <p className="text-xs text-stone-600">
            {batch.data.pitched} new idea{batch.data.pitched === 1 ? '' : 's'}
            {batch.data.duplicates ? ` (${batch.data.duplicates} dropped as repeats of the channel's history)` : ''}
            {batch.data.rejected ? `; ${batch.data.rejected} rejected by the channel's commissioning (kept with the reasons)` : ''}.
          </p>
        )}
        {waiting.length > 0 && (
          <div className="grid gap-3 lg:grid-cols-2">
            {waiting.map((i) => (
              <IdeaCard key={i.id} idea={i} />
            ))}
          </div>
        )}
        {decided.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-stone-600">Decided ideas ({decided.length})</summary>
            <div className="mt-2 grid gap-3 lg:grid-cols-2">
              {decided.map((i) => (
                <IdeaCard key={i.id} idea={i} />
              ))}
            </div>
          </details>
        )}
        {ideas.isSuccess && list.length === 0 && <p className="text-xs text-stone-500">No ideas yet.</p>}
      </div>
    </Section>
  );
}

/** An archived channel's ideas, kept with it and only read: no new batch, no Approve, no Deny (each card leaves them out for an archived channel). */
function KeptIdeasSection({ channelRef }: { channelRef: string }) {
  const ideas = useQuery({ queryKey: ['ideas', channelRef], queryFn: () => api.ideas({ channel: channelRef }) });
  const list = ideas.data ?? [];
  const waiting = list.filter((i) => i.status === 'PITCHED');
  const decided = list.filter((i) => i.status !== 'PITCHED');
  return (
    <Section title={KEPT_IDEAS.title}>
      <div className="space-y-3 text-sm" data-kept-ideas>
        <p className="text-xs text-stone-500">{KEPT_IDEAS.line}</p>
        {waiting.length > 0 && (
          <>
            <h3 className="text-xs font-semibold tracking-wide text-stone-500 uppercase">Waiting ({waiting.length})</h3>
            <div className="grid gap-3 lg:grid-cols-2">
              {waiting.map((i) => (
                <IdeaCard key={i.id} idea={i} />
              ))}
            </div>
          </>
        )}
        {decided.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-stone-600">Decided ideas ({decided.length})</summary>
            <div className="mt-2 grid gap-3 lg:grid-cols-2">
              {decided.map((i) => (
                <IdeaCard key={i.id} idea={i} />
              ))}
            </div>
          </details>
        )}
        {ideas.isSuccess && list.length === 0 && <p className="text-xs text-stone-500">No idea was pitched for this channel.</p>}
      </div>
    </Section>
  );
}

/** How the channel's videos are written: every writing stage (story, script, narration, storyboard, Judge) follows it. */
function ScriptStyleSection({ guide: g }: { guide: EffectiveGuideView }) {
  const current = g.content.scriptStyle ?? 'DOCUMENTARY';
  const [chosen, setChosen] = useState<ScriptStyleKey>(current);
  const save = useChannelChange(() => api.setScriptStyle(g.channelSlug, chosen), () => undefined);
  return (
    <Section title="Script style">
      <div className="space-y-3 text-sm" data-script-style>
        <p className="text-xs text-stone-500">How this channel's videos are written. The story, the script, the narration, the storyboard and the Judge all follow it. Videos already scripted keep their script; the next ones use the new style.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {SCRIPT_STYLES.map((key) => {
            const p = SCRIPT_STYLE_PROFILES[key];
            return (
              <label key={key} className={`flex cursor-pointer gap-2 rounded-lg border p-3 ${chosen === key ? 'border-stone-900 bg-stone-50' : 'border-stone-200'}`}>
                <input type="radio" name="script-style" value={key} checked={chosen === key} onChange={() => setChosen(key)} className="mt-1" />
                <span className="min-w-0">
                  <span className="block font-medium text-stone-900">
                    {p.label}
                    {key === current ? <span className="ml-2 text-xs font-normal text-stone-500">(current)</span> : null}
                  </span>
                  <span className="block text-xs break-words text-stone-600">{p.summary}</span>
                </span>
              </label>
            );
          })}
        </div>
        <button type="button" disabled={chosen === current || save.isPending} onClick={() => save.mutate(undefined)} className="rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">
          {save.isPending ? 'Saving…' : 'Use this style'}
        </button>
        {save.error && <p className="text-xs break-words text-red-700">{plainReason(save.error.message)}</p>}
      </div>
    </Section>
  );
}

/**
 * The channel's story eras (ERA-1, SW-036): any (modern and historic), history only or modern only, with optional
 * years, the modern band and, for any, the share of modern ideas. A new guide version; the next ideas and pitches
 * read it, and the figures' costume follows it.
 */
function StoryErasSection({ guide: g }: { guide: EffectiveGuideView }) {
  const current = g.content.profile.editorial.commissioning.era ?? null;
  const [form, setForm] = useState<EraForm>(() => eraFormOf(current));
  const set = <K extends keyof EraForm>(k: K, v: EraForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const chosen = eraFromForm(form);
  const unchanged = JSON.stringify(chosen.era) === JSON.stringify(current);
  const save = useChannelChange(() => api.setChannelEra(g.channelSlug, chosen.era), () => undefined);
  const notes: Record<EraForm['choice'], string> = { none: ERA_WORDS.noneNote, mixed: ERA_WORDS.mixedNote, historic: ERA_WORDS.historicNote, modern: ERA_WORDS.modernNote };
  return (
    <Section title={ERA_WORDS.title}>
      <div className="space-y-3 text-sm" data-story-eras>
        <p className="text-xs break-words text-stone-500">
          When this channel's stories happen. Now: <span className="font-medium text-stone-700">{eraSummary(current)}</span>. {ERA_WORDS.costume}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {ERA_CHOICES.map((c) => (
            <label key={c} className={`flex min-h-11 cursor-pointer gap-2 rounded-lg border p-3 ${form.choice === c ? 'border-stone-900 bg-stone-50' : 'border-stone-200'}`}>
              <input type="radio" name="story-eras" value={c} checked={form.choice === c} onChange={() => set('choice', c)} className="mt-1" data-era-choice={c} />
              <span className="min-w-0">
                <span className="block font-medium text-stone-900">{ERA_WORDS[c]}</span>
                <span className="block text-xs break-words text-stone-600">{notes[c]}</span>
              </span>
            </label>
          ))}
        </div>
        {form.choice !== 'none' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-stone-600">
              {ERA_WORDS.from}
              <input className={input} value={form.from} onChange={(e) => set('from', e.target.value)} placeholder={ERA_WORDS.yearHint} data-era-from />
            </label>
            <label className="text-xs text-stone-600">
              {ERA_WORDS.to}
              <input className={input} value={form.to} onChange={(e) => set('to', e.target.value)} placeholder={ERA_WORDS.yearHint} data-era-to />
            </label>
            <label className="text-xs text-stone-600">
              {ERA_WORDS.recentYears}
              <input className={input} inputMode="numeric" value={form.recentYears} onChange={(e) => set('recentYears', e.target.value)} data-era-recent />
            </label>
            {form.choice === 'mixed' && (
              <label className="text-xs text-stone-600">
                {ERA_WORDS.modernShare}
                <select className={input} value={form.modernShare} onChange={(e) => set('modernShare', e.target.value)} data-era-share>
                  <option value="">About half</option>
                  {['30', '40', '60', '70'].map((p) => (
                    <option key={p} value={p}>
                      About {p}%
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        <button type="button" disabled={unchanged || !!chosen.error || save.isPending} onClick={() => save.mutate(undefined)} className="min-h-10 rounded-md bg-stone-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40" data-era-save>
          {save.isPending ? 'Saving…' : ERA_WORDS.save}
        </button>
        {chosen.error && <p className="text-xs break-words text-amber-800">{chosen.error}</p>}
        {save.error && <p className="text-xs break-words text-red-700">{plainReason(save.error.message)}</p>}
      </div>
    </Section>
  );
}

function GuideSection({ guide: g }: { guide: EffectiveGuideView }) {
  const c = g.content;
  return (
    <Section title="Style guide">
      <dl className="grid gap-4 text-sm sm:grid-cols-2" data-guide>
        <div className="min-w-0">
          <dt className="text-xs font-medium text-stone-500">Look</dt>
          <dd className="mt-1 space-y-1">
            <p className="font-medium text-stone-900">{c.visualStyle.name}</p>
            <p className="text-xs break-words text-stone-600">{c.visualStyle.promptFragment}</p>
            <p className="text-xs text-stone-600">Never: {c.visualStyle.bannedLooks.join(', ') || 'nothing listed'}.</p>
          </dd>
        </div>
        <div className="min-w-0" data-tone-profile>
          <dt className="text-xs font-medium text-stone-500">Music tone profile</dt>
          <dd className="mt-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
              Allowed: <Tones tones={c.musicTone.allowedTones} tone="bg-emerald-100 text-emerald-800" />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
              Never: <Tones tones={c.musicTone.bannedTones} tone="bg-red-100 text-red-800" />
            </div>
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-stone-700">
              {musicRuleText(c.musicTone).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs font-medium text-stone-500">Pacing</dt>
          <dd className="mt-1">
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-stone-700">
              {pacingText(c.pacing).map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs font-medium text-stone-500">Captions</dt>
          <dd className="mt-1 text-xs text-stone-700">
            {c.captionStyle.preset === 'shorts' ? 'Shorts style' : 'Subtitle style'}: at most {c.captionStyle.maxLines} line{c.captionStyle.maxLines === 1 ? '' : 's'} of {c.captionStyle.maxCharsPerLine} characters{c.captionStyle.highlightCurrentWord ? ', the word being spoken highlighted' : ''}.
          </dd>
        </div>
      </dl>
    </Section>
  );
}

function RulesSection({ guide: g, frozen = false }: { guide: EffectiveGuideView; frozen?: boolean }) {
  const [area, setArea] = useState<GuideRuleArea>('visual');
  const [text, setText] = useState('');
  const add = useChannelChange(() => api.addGuideRule(g.channelSlug, { area, text: text.trim() }), () => setText(''));
  const rules = [...g.content.rules].reverse();
  return (
    <Section title="Rules">
      {!rules.length ? (
        <p className="text-sm text-stone-500">No rule yet.</p>
      ) : (
        <ul className="space-y-2" data-rules>
          {rules.map((r) => (
            <li key={r.id} className="rounded-md border border-stone-200 p-3 text-sm" data-rule={r.id}>
              <p className="break-words text-stone-900">{r.text}</p>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-stone-500">
                <span className={`${pill} bg-stone-100 text-stone-700`}>{AREA_WORDS[r.area]}</span>
                <span>
                  {SOURCE_RULE_WORDS[r.source]} · {formatDate(r.createdAt)}
                </span>
              </p>
            </li>
          ))}
        </ul>
      )}
      <details className="text-sm" data-add-rule hidden={frozen}>
        <summary className={summary}>Add a rule by hand</summary>
        <form
          className="mt-2 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) add.mutate(undefined);
          }}
        >
          <label className="block">
            <span className="block text-xs text-stone-500">Area</span>
            <select value={area} onChange={(e) => setArea(e.target.value as GuideRuleArea)} className={input} aria-label="Area of the new rule">
              {RULE_AREAS.map((a) => (
                <option key={a} value={a}>
                  {AREA_WORDS[a]}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="block text-xs text-stone-500">Rule</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} className={input} aria-label="The new rule" />
          </label>
          <button type="submit" className={primary} disabled={!text.trim() || add.isPending}>
            Add the rule
          </button>
          {add.error && <p className="text-xs break-words text-red-700">{plainReason(add.error.message)}</p>}
        </form>
      </details>
    </Section>
  );
}

function NotesSection({ channelRef, name }: { channelRef: string; name: string }) {
  const notes = useQuery({ queryKey: ['review-notes', channelRef, 'open'], queryFn: () => api.reviewNotes(channelRef) });
  return (
    <Section title="Open review notes">
      <p className="text-xs text-stone-500">Notes written on this channel’s renders, waiting to become a rule or be dismissed.</p>
      {notes.isError && <p className="text-sm text-red-700">Could not load the notes: {plainReason(notes.error.message)}</p>}
      {notes.data?.length === 0 && <p className="text-sm text-stone-500">No open note.</p>}
      {notes.data && notes.data.length > 0 && (
        <ul className="space-y-2" data-open-notes>
          {notes.data.map((n) => (
            <ReviewNoteItem key={n.id} note={n} channelName={name} showTarget />
          ))}
        </ul>
      )}
    </Section>
  );
}

// ── The cast library ─────────────────────────────────────────────────────────

const Sprite = ({ src, alt, wide = false }: { src: string; alt: string; wide?: boolean }) => (
  <img src={src} alt={alt} loading="lazy" className={`${wide ? 'aspect-video' : 'aspect-square'} w-full rounded-md bg-stone-100 object-contain`} />
);
const statusPill = (s: keyof typeof CAST_STATUS_WORDS) => <span className={`${pill} ${s === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : s === 'RETIRED' ? 'bg-stone-100 text-stone-500' : 'bg-amber-100 text-amber-900'}`}>{CAST_STATUS_WORDS[s]}</span>;

function CastSection({ channelRef, frozen }: { channelRef: string; frozen: boolean }) {
  const cast = useQuery({ queryKey: ['cast', channelRef], queryFn: () => api.cast(channelRef) });
  return (
    <Section title="Cast library">
      <p className="text-xs text-stone-500">Characters, props and sets are made once and reused by every video of the channel: a render only generates what is missing here. A real person is never given a likeness: a generic figure, labelled by name.{!frozen && ' If one looks wrong, ask for it to be drawn again.'}</p>
      {cast.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {cast.isError && <p className="text-sm text-red-700">Could not load the cast: {plainReason(cast.error.message)}</p>}
      {cast.data && <CastGrid cast={cast.data} channelRef={channelRef} canAsk={!frozen} />}
    </Section>
  );
}

function CastGrid({ cast, channelRef, canAsk }: { cast: CastLibraryView; channelRef: string; canAsk: boolean }) {
  // The presenter's one drawing is made by hand, and no story's render draws the places they speak from: nothing to ask.
  const again = (x: CastLibraryView['props'][number] | CastLibraryView['sets'][number], kind: 'prop' | 'set') =>
    x.status === 'APPROVED' && <CastRedraw channelRef={channelRef} name={x.name} choices={[{ kind, id: x.id, label: x.name, ...(x.redraw ? { redraw: x.redraw } : {}) }]} canAsk={canAsk} />;
  if (!cast.characters.length && !cast.props.length && !cast.sets.length) return <p className="text-sm text-stone-500">The library is empty: the first render makes what it needs.</p>;
  return (
    <div className="space-y-4">
      {cast.characters.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-stone-800">Characters</h3>
          <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-characters>
            {cast.characters.map((c) => (
              <li key={c.id} className="space-y-2 rounded-md border border-stone-200 p-3" data-character={c.key}>
                <div className="grid grid-cols-[6rem_1fr] gap-3">
                  <Sprite src={c.spriteUrl} alt={c.name} />
                  <div className="min-w-0 space-y-1">
                    <p className="font-medium break-words text-stone-900">{c.name}</p>
                    <p className="text-xs break-words text-stone-600">{c.role}</p>
                    <p className="flex flex-wrap gap-1">
                      <span className={`${tag} bg-stone-100 text-stone-700`}>{BASIS_WORDS[c.basis]}</span>
                      {statusPill(c.status)}
                    </p>
                  </div>
                </div>
                {c.basis === 'REAL_LABELLED' && <p className="text-xs break-words text-stone-500">{c.likenessRule}</p>}
                {c.poses.length > 0 && (
                  <ul className="grid grid-cols-4 gap-2" aria-label={`Poses of ${c.name}`}>
                    {c.poses.map((pose) => (
                      <li key={pose.id} className="min-w-0 text-center" data-pose={pose.poseKey}>
                        <Sprite src={pose.spriteUrl} alt={`${c.name}, ${pose.poseKey}`} />
                        <span className="block truncate text-[11px] text-stone-600">{pose.poseKey}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {c.status === 'APPROVED' && c.role !== 'presenter' && <CastRedraw channelRef={channelRef} name={c.name} choices={personChoices(c)} canAsk={canAsk} />}
              </li>
            ))}
          </ul>
        </div>
      )}
      {cast.props.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-stone-800">Props</h3>
          <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4" data-props>
            {cast.props.map((x) => (
              <li key={x.id} className="min-w-0 space-y-1 rounded-md border border-stone-200 p-2" data-prop={x.key}>
                <Sprite src={x.spriteUrl} alt={x.name} />
                <p className="text-xs font-medium break-words text-stone-900">{x.name}</p>
                {statusPill(x.status)}
                {again(x, 'prop')}
              </li>
            ))}
          </ul>
        </div>
      )}
      {cast.sets.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-stone-800">Sets</h3>
          <ul className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-sets>
            {cast.sets.map((x) => (
              <li key={x.id} className="min-w-0 space-y-1 rounded-md border border-stone-200 p-2" data-set={x.key}>
                <Sprite src={x.imageUrl} alt={x.name} wide />
                <p className="text-xs font-medium break-words text-stone-900">{x.name}</p>
                {statusPill(x.status)}
                {!(PRESENTER_SET_KEYS as readonly string[]).includes(x.key) && again(x, 'set')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

// ── The music library ────────────────────────────────────────────────────────

function MusicSection({ channelRef }: { channelRef: string }) {
  const tracks = useQuery({ queryKey: ['tracks', channelRef], queryFn: () => api.tracks(channelRef) });
  const upload = useRef<HTMLDetailsElement>(null);
  const uploadInstead = () => {
    const d = upload.current;
    if (!d) return;
    d.open = true;
    d.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  return (
    <Section title="Music library">
      <p className="text-xs text-stone-500">One library for every channel. Each channel only uses the tracks its tone profile allows, placed as a score and kept under the voice.</p>
      {tracks.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {tracks.isError && <p className="text-sm text-red-700">Could not load the music: {plainReason(tracks.error.message)}</p>}
      {tracks.data?.length === 0 && <p className="text-sm text-stone-500">No track yet: upload one, or import the Emporium.</p>}
      {tracks.data && tracks.data.length > 0 && (
        <ul className="space-y-2" data-tracks>
          {tracks.data.map((t) => (
            <TrackItem key={t.id} track={t} />
          ))}
        </ul>
      )}
      <UploadTrack channelRef={channelRef} detailsRef={upload} />
      <Emporium channelRef={channelRef} onUploadInstead={uploadInstead} />
    </Section>
  );
}

function TrackItem({ track: t }: { track: MusicTrackView }) {
  return (
    <li className="space-y-1 rounded-md border border-stone-200 p-3 text-sm" data-track={t.title}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 font-medium break-words text-stone-900">
          {t.title}
          {t.artist ? <span className="font-normal text-stone-600"> — {t.artist}</span> : null}
        </p>
        {!t.enabled && <span className={`${pill} bg-stone-100 text-stone-500`}>disabled</span>}
        {t.eligible === true && <span className={`${pill} bg-emerald-100 text-emerald-800`}>allowed here</span>}
        {t.eligible === false && <span className={`${pill} bg-stone-100 text-stone-600`}>not for this channel</span>}
        {t.claimStatus === 'CLAIMED' && <span className={`${pill} bg-red-100 text-red-800`}>Content ID claim</span>}
      </div>
      <p className="flex flex-wrap items-center gap-1 text-xs text-stone-600">
        {t.tones.map((x) => (
          <span key={x} className={`${pill} bg-stone-100 text-stone-700`}>
            {x}
          </span>
        ))}
        <span>
          · {energyText(t.energy)} · {trackLength(t.durationMs)}
          {t.instrumentation.length ? ` · ${t.instrumentation.join(', ')}` : ''}
        </span>
      </p>
      <p className="text-xs break-words text-stone-600">Credit: {t.attribution ?? 'none required'}</p>
      <audio controls preload="none" src={t.url} className="h-8 w-full max-w-sm" aria-label={`Listen to ${t.title}`} />
    </li>
  );
}

type UploadFrom = 'emporium' | 'other';

/**
 * Upload one track, from a phone as well as a desktop (SOUND-2): an Emporium track picked from its list (its title,
 * artist, licence, credit line and tags filled in, so only the file is chosen), or other music with its licence fields.
 */
function UploadTrack({ channelRef, detailsRef }: { channelRef: string; detailsRef: RefObject<HTMLDetailsElement | null> }) {
  const [from, setFrom] = useState<UploadFrom>('emporium');
  const [pick, setPick] = useState('');
  const [form, setForm] = useState<UploadForm>(EMPTY_UPLOAD);
  const [file, setFile] = useState<File | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['emporium-tracks', channelRef], queryFn: () => api.emporiumTracks(channelRef) });
  const entries = list.data?.tracks ?? [];
  const entry = entries.find((e) => e.key === pick) ?? null;
  const albums = [...new Set(entries.map((e) => e.album))];
  const meta = uploadMeta(form);
  const type = file ? audioType(file) : null;
  const size = file && list.data ? uploadSize(file.size, list.data.maxTrackBytes) : { problem: null, note: null };
  const problem =
    from === 'emporium' && !entry ? 'Pick the track from the Emporium’s list.' : !file ? 'Choose the audio file.' : !type ? 'The file must be audio: WAV or MP3 (FLAC and Ogg work too).' : (size.problem ?? meta.problem);
  const choose = (key: string) => {
    setPick(key);
    const e = entries.find((x) => x.key === key);
    setForm(e ? emporiumForm(e) : EMPTY_UPLOAD);
  };
  const switchTo = (f: UploadFrom) => {
    setFrom(f);
    setPick('');
    setForm(EMPTY_UPLOAD);
  };
  const onFile = (f: File | null) => {
    setFile(f);
    setDone(null);
    if (f && from === 'emporium' && !pick) {
      const key = emporiumForFile(entries, f.name);
      if (key) choose(key);
    }
  };
  const send = useMutation({
    mutationFn: () => api.uploadTrack(file!, type!, meta.meta!, setSent),
    onSuccess: (r) => {
      setDone(r.created ? `“${r.track.title}” is in the library.` : `“${r.track.title}” was already in the library.`);
      setForm(EMPTY_UPLOAD);
      setPick('');
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      void queryClient.invalidateQueries({ queryKey: ['tracks'] });
      void queryClient.invalidateQueries({ queryKey: ['emporium-tracks'] });
    },
    onSettled: () => setSent(null),
  });
  const set = <K extends keyof UploadForm>(k: K, v: UploadForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const link = 'text-sky-800 underline';
  return (
    <details ref={detailsRef} className="scroll-mt-4 rounded-md border border-stone-200 p-3 text-sm" data-upload>
      <summary className={summary}>Upload a track</summary>
      <form
        className="mt-3 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          setDone(null);
          if (!problem) send.mutate();
        }}
      >
        <p className="text-xs text-stone-500">Only music you are licensed to use. Its licence and credit line are stored with it and shown wherever it is used.</p>
        <fieldset>
          <legend className="text-xs text-stone-500">Where the track is from</legend>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            <label className="inline-flex min-h-6 items-center gap-1.5 text-sm">
              <input type="radio" name="upload-from" checked={from === 'emporium'} onChange={() => switchTo('emporium')} className="h-4 w-4" />
              The Emporium
            </label>
            <label className="inline-flex min-h-6 items-center gap-1.5 text-sm">
              <input type="radio" name="upload-from" checked={from === 'other'} onChange={() => switchTo('other')} className="h-4 w-4" />
              Other music
            </label>
          </div>
        </fieldset>
        {from === 'emporium' ? (
          <>
            <label className="block">
              <span className="block text-xs text-stone-500">The Emporium track</span>
              <select value={pick} onChange={(e) => choose(e.target.value)} className={input} aria-label="Emporium track" disabled={!entries.length} data-emporium-pick>
                <option value="">{list.isPending ? 'Loading the list…' : 'Pick the track…'}</option>
                {albums.map((a) => (
                  <optgroup key={a} label={a}>
                    {entries
                      .filter((e) => e.album === a)
                      .map((e) => (
                        <option key={e.key} value={e.key}>
                          {emporiumOption(e)}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </label>
            {list.isError && <p className="text-xs text-red-700">Could not load the Emporium’s list: {plainReason(list.error.message)}</p>}
            {entry ? (
              <div className="space-y-1 rounded-md bg-stone-50 p-2 text-xs break-words text-stone-700" data-emporium-picked>
                <p>
                  <span className="font-medium text-stone-900">{entry.fields.title}</span> — {entry.fields.artist}
                </p>
                <p>Credit: {entry.fields.attribution}</p>
                <p>
                  Tones: {entry.fields.tags.tones.join(', ')} · {energyText(entry.fields.tags.energy)} · {entry.listed}
                </p>
                {entry.eligible === false && <p className="text-amber-950">This channel’s tone profile does not allow it: it would be in the library, but never play here.</p>}
                {entry.inLibrary && <p className="text-emerald-800">Already in the library: uploading it again adds nothing.</p>}
                <p>
                  Not on this device yet?{' '}
                  <a href={entry.url} target="_blank" rel="noreferrer" className={link}>
                    Download {entry.fileName}
                  </a>{' '}
                  ({megabytes(entry.estimatedBytes)}) in your browser, then choose the file below.
                </p>
              </div>
            ) : (
              <p className="text-xs text-stone-500">
                Download the track in your own browser from{' '}
                <a href={list.data?.page ?? 'https://pmmusic.pro/downloads/'} target="_blank" rel="noreferrer" className={link}>
                  the Emporium’s downloads page
                </a>
                , pick it here and choose the file: its title, licence, credit line and tags are filled in. Choosing the file first works too, while it keeps the name the site gave it.
              </p>
            )}
          </>
        ) : (
          <>
            <label className="block">
              <span className="block text-xs text-stone-500">Source</span>
              <select value={form.source} onChange={(e) => set('source', e.target.value as MusicSource)} className={input} aria-label="Source">
                {OTHER_SOURCES.map((x) => (
                  <option key={x} value={x}>
                    {MUSIC_SOURCE_WORDS[x]}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-stone-500">{OTHER_SOURCE_HINTS[form.source as (typeof OTHER_SOURCES)[number]]}</p>
          </>
        )}
        <label className="block">
          <span className="block text-xs text-stone-500">Audio file (WAV or MP3)</span>
          <input ref={fileInput} type="file" accept="audio/*,.wav,.mp3,.flac,.ogg" onChange={(e) => onFile(e.target.files?.[0] ?? null)} className="mt-1 block w-full min-w-0 text-sm" aria-label="Audio file" />
        </label>
        {file && (
          <p className="text-xs break-words text-stone-600" data-upload-file>
            {file.name} · {megabytes(file.size)}
          </p>
        )}
        {size.note && (
          <p className="text-xs text-amber-950" data-upload-size>
            {size.note}
          </p>
        )}
        {from === 'other' ? (
          <TrackFields form={form} set={set} />
        ) : (
          entry && (
            <details className="text-xs">
              <summary className={summary}>Check or change the details</summary>
              <div className="mt-2">
                <TrackFields form={form} set={set} />
              </div>
            </details>
          )
        )}
        {problem && <p className="text-xs text-stone-600">{problem}</p>}
        <button type="submit" className={primary} disabled={!!problem || send.isPending}>
          {send.isPending ? (sent !== null && sent < 1 ? `Uploading… ${Math.round(sent * 100)}%` : 'Uploading…') : 'Upload the track'}
        </button>
        {send.isPending && sent !== null && (
          <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(sent * 100)} aria-label="Upload">
            <div className="h-full bg-sky-600 transition-all" style={{ width: `${sent * 100}%` }} />
          </div>
        )}
        {send.isPending && sent !== null && sent >= 1 && <p className="text-xs text-stone-600">Sent: the server is measuring it…</p>}
        {send.error && <p className="text-xs break-words text-red-700">{plainReason(send.error.message)}</p>}
        {done && (
          <p className="text-xs text-emerald-800" role="status">
            {done}
          </p>
        )}
      </form>
    </details>
  );
}

/** A track's licence fields and tags (filled in from the Emporium, or by hand for other music). */
function TrackFields({ form, set }: { form: UploadForm; set: <K extends keyof UploadForm>(k: K, v: UploadForm[K]) => void }) {
  const toggle = (t: MusicTone) => set('tones', form.tones.includes(t) ? form.tones.filter((x) => x !== t) : [...form.tones, t]);
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="block text-xs text-stone-500">Title</span>
          <input value={form.title} onChange={(e) => set('title', e.target.value)} className={input} aria-label="Title" />
        </label>
        <label className="block min-w-0">
          <span className="block text-xs text-stone-500">Artist (optional)</span>
          <input value={form.artist} onChange={(e) => set('artist', e.target.value)} className={input} aria-label="Artist" />
        </label>
      </div>
      <label className="block">
        <span className="block text-xs text-stone-500">Licence: under which terms it may be used</span>
        <textarea value={form.licence} onChange={(e) => set('licence', e.target.value)} rows={2} className={input} aria-label="Licence" />
      </label>
      <label className="block">
        <span className="block text-xs text-stone-500">Credit line for the video description (empty: none required)</span>
        <textarea value={form.attribution} onChange={(e) => set('attribution', e.target.value)} rows={2} className={input} aria-label="Credit line" />
      </label>
      <label className="block">
        <span className="block text-xs text-stone-500">Where it came from (a web address, optional)</span>
        <input value={form.originUrl} onChange={(e) => set('originUrl', e.target.value)} className={input} aria-label="Source link" inputMode="url" />
      </label>
      <fieldset>
        <legend className="text-xs text-stone-500">Tones (how it sounds: a channel only uses the tones it allows)</legend>
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
          {TONES.map((t) => (
            <label key={t} className="inline-flex min-h-6 items-center gap-1.5 text-sm">
              <input type="checkbox" checked={form.tones.includes(t)} onChange={() => toggle(t)} className="h-4 w-4" />
              {t}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0">
          <span className="block text-xs text-stone-500">Energy</span>
          <select value={form.energy} onChange={(e) => set('energy', Number(e.target.value))} className={input} aria-label="Energy">
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? '(still)' : n === 5 ? '(driving)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="block min-w-0">
          <span className="block text-xs text-stone-500">Instruments (comma separated, optional)</span>
          <input value={form.instrumentation} onChange={(e) => set('instrumentation', e.target.value)} className={input} aria-label="Instruments" />
        </label>
      </div>
    </div>
  );
}

function Emporium({ channelRef, onUploadInstead }: { channelRef: string; onUploadInstead: () => void }) {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const queryClient = useQueryClient();
  const progress = useQuery({ queryKey: ['emporium'], queryFn: api.emporium, refetchInterval: (q) => (q.state.data?.running ? 1_000 : false) });
  const list = useQuery({ queryKey: ['emporium-tracks', channelRef], queryFn: () => api.emporiumTracks(channelRef) });
  const [read, setRead] = useState(false);
  const start = useMutation({
    mutationFn: api.importEmporium,
    onSuccess: (p) => {
      queryClient.setQueryData(['emporium'], p);
      setRead(false);
    },
  });
  const p = progress.data;
  // The import finished: the library has new tracks.
  const wasRunning = useRef(false);
  const runningNow = !!p?.running;
  useEffect(() => {
    if (wasRunning.current && !runningNow) {
      void queryClient.invalidateQueries({ queryKey: ['tracks'] });
      void queryClient.invalidateQueries({ queryKey: ['emporium-tracks'] });
    }
    wasRunning.current = runningNow;
  }, [runningNow, queryClient]);
  const mockStorage = health.data?.storage === 'mock';
  const words = p ? emporiumText(p) : null;
  const refusal = p && !p.running ? emporiumRefusal(p) : null;
  const page = list.data?.page ?? 'https://pmmusic.pro/downloads/';
  return (
    <div className="space-y-2 rounded-md border border-stone-200 p-3 text-sm" data-emporium>
      <h3 className="text-sm font-medium text-stone-800">Import Lud and Schlatt’s Musical Emporium</h3>
      <p className="text-xs text-amber-950" data-emporium-caution>
        {EMPORIUM_CAUTION}
      </p>
      {mockStorage ? (
        <p className="text-xs text-stone-600" data-emporium-blocked>
          Not here: the music files need real storage, and this server’s storage is a mock that a restart empties.
        </p>
      ) : (
        <>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0" checked={read} onChange={(e) => setRead(e.target.checked)} disabled={!!p?.running} />
            <span>I have read the licence caution: every track is imported with it, and its credit line is used wherever it plays.</span>
          </label>
        </>
      )}
      <button type="button" className={secondary} disabled={mockStorage || !read || !!p?.running || start.isPending} onClick={() => start.mutate()} data-emporium-button>
        {p?.running ? 'Importing…' : 'Import the Emporium (free downloads)'}
      </button>
      {p?.running && (
        <div className="h-2 w-full overflow-hidden rounded-full bg-stone-200" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done} aria-label="Emporium import">
          <div className="h-full bg-sky-600 transition-all" style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} />
        </div>
      )}
      {words && (
        <p className="text-xs text-stone-700" role="status" data-emporium-progress>
          {words}
        </p>
      )}
      {refusal && (
        <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950" data-emporium-refused>
          <p>{refusal}</p>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={secondary} onClick={onUploadInstead}>
              Upload a track
            </button>
            <a href={page} target="_blank" rel="noreferrer" className="text-sky-800 underline">
              The Emporium’s downloads page
            </a>
          </div>
        </div>
      )}
      {p && p.failed.length > 0 && (
        <details className="text-xs">
          <summary className={summary}>What failed</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {p.failed.map((f) => (
              <li key={f.key} className="break-words">
                {f.key.replace(/-/g, ' ')}: {plainReason(f.error)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {start.error && <p className="text-xs break-words text-red-700">{plainReason(start.error.message)}</p>}
    </div>
  );
}
