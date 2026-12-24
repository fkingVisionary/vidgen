import { ATTENTION_WORDS, HOME_ANCHORS } from '@docengine/core';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { plainReason } from '../animation-plan.ts';
import { api, episodesApi } from '../api.ts';
import { listNotes } from '../attention-plan.ts';
import { AttentionQueue } from '../components/attention.tsx';
import { NewVideoButton } from '../components/episode/ChannelMark.tsx';
import { EpisodeCard } from '../components/episode/EpisodeCard.tsx';
import { IdeaCard, PITCH_IDEAS_LABEL } from '../components/ideas.tsx';
import { useAnchor } from '../components/NextStep.tsx';
import { PackagePanel } from '../components/package.tsx';
import { Details } from '../components/episode/sheet.tsx';
import { VideoPlayer } from '../components/player.tsx';
import { PublishControl } from '../components/publish.tsx';
import { RefreshNote, whyOf } from '../components/refresh-note.tsx';
import { clockOffset } from '../making-plan.ts';
import { boardRefetchMs } from '../episode-plan.ts';
import { spokenTime } from '../first-story-plan.ts';
import { withLocal } from '../format.ts';
import { verdictLine } from '../judge-plan.ts';
import { refreshState } from '../refresh-plan.ts';

const VERDICT_TONE: Record<string, string> = { PASS: 'bg-emerald-100 text-emerald-800', SEND_BACK: 'bg-amber-100 text-amber-800', ESCALATE: 'bg-red-100 text-red-800' };

/**
 * Home (STUDIO_DASHBOARD_AND_CHANNELS §6, dashboard S5): "what needs me?" as one list. The queue comes first: one card
 * for each failure, stop, escalation and decision, in the server's order, each with its one action. Under it, the two
 * lists where Gate 1 and Gate 2 are decided (the ideas waiting, the videos to watch): a Gate 1 or Gate 2 card opens
 * its idea or video there, so the decision is made with the whole idea or the video itself in view, never from a
 * card.
 */
/**
 * While an ideas batch runs, only that batch is polled (every 5 s, its own small answer); Home's inbox is read again
 * once it ends, and keeps its 30 s otherwise.
 */
function useRunningBatches(ids: readonly string[]) {
  const qc = useQueryClient();
  const polls = useQueries({ queries: ids.map((id) => ({ queryKey: ['idea-batch', id], queryFn: () => api.ideaBatch(id), refetchInterval: 5000 })) });
  const ended = polls.some((p) => p.data !== undefined && p.data.status !== 'RUNNING');
  useEffect(() => {
    if (ended) void qc.invalidateQueries({ queryKey: ['inbox'] });
  }, [ended, qc]);
}

export function InboxPage() {
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: api.inbox, refetchInterval: 30_000 });
  // Being made: the open episodes (none while episodes are switched off); every film is on Making.
  // Episodes are read only while they are switched on (the health says so): no episode route is called otherwise.
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const episodes = useQuery({ queryKey: ['episodes', 'open'], queryFn: () => episodesApi.list(true), refetchInterval: (q) => boardRefetchMs(q.state.data), enabled: health.data?.episodes === true });
  const beingMade = episodes.data ?? [];
  const d = inbox.data;
  // KI-911: the channel of the batch that failed, where an idea of it is on the page: its own page has the button.
  const failedBatch = d?.batches[0]?.status === 'FAILED' ? d.batches[0] : null;
  const failedChannel = failedBatch ? (d?.ideas.find((i) => i.channel.id === failedBatch.channelId)?.channel ?? null) : null;
  useRunningBatches((d?.batches ?? []).filter((b) => b.status === 'RUNNING').map((b) => b.id));
  const offsetMs = clockOffset(d?.attention?.serverNow, inbox.dataUpdatedAt);
  const notes = listNotes(d?.cards ?? []);
  // A card's link to an idea or a video on this page lands on it once the lists are on screen.
  useAnchor(d !== undefined);
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{ATTENTION_WORDS.title}</h1>
        <NewVideoButton />
      </div>
      {inbox.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {/* KI-911: a refresh that fails keeps the page as it was last read, with the one line every page shows. Only a
          page never read shows the error alone, in the owner's words. */}
      {refreshState(inbox) === 'STALE' ? <RefreshNote why={whyOf(inbox.error)} /> : inbox.isError && <p className="text-sm break-words text-red-700">Could not load the inbox: {plainReason(inbox.error.message)}</p>}
      {d && (
        <>
          <AttentionQueue inbox={d} offsetMs={offsetMs} />
          {beingMade.length > 0 && (
            <section className="space-y-3" data-being-made>
              <h2 className="text-lg font-semibold">
                Being made <span className="text-sm font-normal text-stone-500 tabular-nums">{beingMade.length}</span>
              </h2>
              <div className="grid gap-3 lg:grid-cols-2">
                {beingMade.map((e) => (
                  <EpisodeCard key={e.id} e={e} />
                ))}
              </div>
              <Link to="/making" className="inline-flex min-h-11 items-center text-sm text-stone-600 underline">
                Everything being made
              </Link>
            </section>
          )}
          <section className="space-y-3 border-t border-stone-200 pt-5" data-inbox-ideas>
            <div>
              <h2 className="text-lg font-semibold">
                {ATTENTION_WORDS.ideasTitle} <span className="text-sm font-normal text-stone-500">({d.ideas.length})</span>
              </h2>
              {notes.ideas && <p className="mt-0.5 text-xs text-stone-600">{ATTENTION_WORDS.ideasNote}</p>}
            </div>
            {d.batches.some((b) => b.status === 'RUNNING') && <p className="text-sm text-stone-600">An Ideas agent is working on a batch…</p>}
            {/* KI-911: what to do, in plain words, naming the button to tap and the page it is on; the error as the
                system recorded it is folded under "Details". */}
            {failedBatch && (
              <div data-batch-failed>
                <p className="text-sm break-words text-red-700">
                  The last batch of ideas could not be made. To try again, tap “{PITCH_IDEAS_LABEL}” on{' '}
                  <Link to={failedChannel ? `/channels/${failedChannel.slug}` : '/channels'} className="underline">
                    {failedChannel ? `${failedChannel.name}’s page` : 'the channel’s page'}
                  </Link>
                  .
                </p>
                <Details text={failedBatch.error} />
              </div>
            )}
            {(d.ideasPaused ?? []).map((p) => (
              <p key={p.channel.slug} className="text-sm break-words text-amber-800" data-ideas-paused={p.channel.slug}>
                {p.channel.name}: {p.message} No new batch starts on its own before {new Date(p.until).toLocaleString()};{' '}
                <Link to={`/channels/${p.channel.slug}`} className="underline">
                  ask for ideas
                </Link>{' '}
                to try again now, or change what the commissioning asks for.
              </p>
            ))}
            {d.ideas.length === 0 ? (
              <p className="text-sm text-stone-500">
                No ideas waiting. Ask a channel for some on its <Link to="/channels" className="underline">channel page</Link>; channels on autopilot get new ones automatically.
              </p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {d.ideas.map((i) => (
                  <div key={i.id} id={HOME_ANCHORS.idea(i.id)} className="scroll-mt-16 rounded-lg">
                    <IdeaCard idea={i} showChannel />
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="space-y-3 border-t border-stone-200 pt-5" data-inbox-videos>
            <div>
              <h2 className="text-lg font-semibold">
                {ATTENTION_WORDS.videosTitle} <span className="text-sm font-normal text-stone-500">({d.videos.length})</span>
              </h2>
              {notes.videos && <p className="mt-0.5 text-xs text-stone-600">{ATTENTION_WORDS.videosNote}</p>}
            </div>
            {d.videos.length === 0 ? (
              <p className="text-sm text-stone-500">No finished video is waiting.</p>
            ) : (
              <ul className="grid gap-3 lg:grid-cols-2">
                {d.videos.map((v) => (
                  <li key={v.renderId} id={HOME_ANCHORS.video(v.projectId)} className="scroll-mt-16 space-y-2 rounded-lg border border-stone-200 bg-white p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        {v.channel && <p className="text-xs text-stone-500">{v.channel.name}</p>}
                        <Link to={`/projects/${v.projectId}/animation`} className="font-semibold break-words text-stone-900 underline">
                          {v.projectTitle}
                        </Link>
                      </div>
                      {v.judge && (
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${VERDICT_TONE[v.judge.verdict] ?? 'bg-stone-100'}`}>
                          {verdictLine(v.judge.verdict, v.judge.score)}
                        </span>
                      )}
                    </div>
                    {v.videoUrl && <VideoPlayer src={v.videoUrl} className="aspect-video w-full rounded bg-black" />}
                    <p className="text-xs text-stone-500">
                      {v.durationMs ? spokenTime(Math.round(v.durationMs / 1000)) : ''}
                      {v.costUsd !== null ? ` · ${withLocal(`$${v.costUsd.toFixed(2)}`, v.costUsd)}` : ''}
                    </p>
                    {v.judge && <p className="text-xs break-words text-stone-600">{v.judge.summary}</p>}
                    <PackagePanel projectId={v.projectId} pkg={v.package} />
                    <PublishControl projectId={v.projectId} defaultPrivacy={v.defaultPrivacy ?? null} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
