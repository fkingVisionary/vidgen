import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { IdeaCard } from '../components/ideas.tsx';
import { PackagePanel } from '../components/package.tsx';
import { PublishControl } from '../components/publish.tsx';

const VERDICT_TONE: Record<string, string> = { PASS: 'bg-emerald-100 text-emerald-800', SEND_BACK: 'bg-amber-100 text-amber-800', ESCALATE: 'bg-red-100 text-red-800' };

/**
 * The approvals inbox (STUDIO_PLAN §6, phone-first): ideas waiting for Gate 1 (best first, approve or deny with a
 * reason) and finished videos waiting to be watched (Gate 2), with the Judge's verdict. /inbox
 */
export function InboxPage() {
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: api.inbox, refetchInterval: (q) => (q.state.data?.batches.some((b) => b.status === 'RUNNING') ? 5000 : 30_000) });
  const d = inbox.data;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Inbox</h1>
        <p className="mt-1 text-xs text-stone-500">Your two gates: approve or deny each channel's ideas (an approved idea starts its research at once), and watch each finished video before it goes anywhere.</p>
      </div>
      {inbox.isPending && <p className="text-sm text-stone-500">Loading…</p>}
      {inbox.isError && <p className="text-sm text-red-700">Could not load the inbox: {inbox.error.message}</p>}
      {d && (
        <>
          <section className="space-y-3" data-inbox-ideas>
            <h2 className="text-lg font-semibold">
              Ideas waiting <span className="text-sm font-normal text-stone-500">({d.ideas.length})</span>
            </h2>
            {d.batches.some((b) => b.status === 'RUNNING') && <p className="text-sm text-stone-600">An Ideas agent is working on a batch…</p>}
            {d.batches[0]?.status === 'FAILED' && <p className="text-sm break-words text-red-700">The last batch failed: {d.batches[0].error}</p>}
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
                  <IdeaCard key={i.id} idea={i} showChannel />
                ))}
              </div>
            )}
          </section>
          <section className="space-y-3" data-inbox-videos>
            <h2 className="text-lg font-semibold">
              Videos to watch <span className="text-sm font-normal text-stone-500">({d.videos.length})</span>
            </h2>
            {d.videos.length === 0 ? (
              <p className="text-sm text-stone-500">No finished video is waiting.</p>
            ) : (
              <ul className="grid gap-3 lg:grid-cols-2">
                {d.videos.map((v) => (
                  <li key={v.renderId} className="space-y-2 rounded-lg border border-stone-200 bg-white p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        {v.channel && <p className="text-xs text-stone-500">{v.channel.name}</p>}
                        <Link to={`/projects/${v.projectId}/animation`} className="font-semibold break-words text-stone-900 underline">
                          {v.projectTitle}
                        </Link>
                      </div>
                      {v.judge && (
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${VERDICT_TONE[v.judge.verdict] ?? 'bg-stone-100'}`}>
                          Judge: {v.judge.verdict === 'SEND_BACK' ? 'not ready' : v.judge.verdict.toLowerCase()}
                          {v.judge.score !== null ? ` ${v.judge.score.toFixed(1)}/10` : ''}
                        </span>
                      )}
                    </div>
                    {v.videoUrl && <video src={v.videoUrl} controls preload="metadata" className="aspect-video w-full rounded bg-black" />}
                    <p className="text-xs text-stone-500">
                      {v.durationMs ? `${Math.round(v.durationMs / 1000)} s` : ''}
                      {v.costUsd !== null ? ` · $${v.costUsd.toFixed(2)}` : ''}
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
