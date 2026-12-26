import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError } from '../api.ts';
import { defaultVersion, linkedOutside, linkedRender, noFullPrice, openRender, plainReason, renderJobs, renderWithReport, versionChoices, withLinked, type ReportRead } from '../animation-plan.ts';
import { StatusBadge } from '../components/badges.tsx';
import { ChannelLine, RenderDetail, RenderForm, RenderProgress, RendersList } from '../components/animation.tsx';
import { NextStepCard, useAnchor } from '../components/NextStep.tsx';
import { ProjectNav } from '../components/ProjectNav.tsx';
import { RefreshNote, whyOf } from '../components/refresh-note.tsx';
import { ANCHORS } from '../next-step.ts';
import { refreshState } from '../refresh-plan.ts';

/**
 * The animated render of an approved storyboard version: the estimate, a
 * confirmed paid render (a side job: the project's status never moves),
 * its progress while it runs, the renders, and one render — the video, its
 * report in plain words and the review notes that become the channel's
 * rules. /projects/:id/animation?render=…&storyboard=…
 */
export function AnimationPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const project = useQuery({
    queryKey: ['project', id],
    queryFn: () => api.project(id),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ? 1_500 : 10_000),
  });
  const running = project.data ? renderJobs(project.data).some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') : false;
  const renders = useQuery({ queryKey: ['renders', id], queryFn: () => api.renders(id), refetchInterval: running ? 2_000 : false });
  const storyboard = useQuery({ queryKey: ['storyboard', id, undefined], queryFn: () => api.storyboard(id) });
  const estimateOf = useQuery({ queryKey: ['animation-estimate', id, null], queryFn: () => api.animationEstimate(id), retry: false });
  // The list is the project's newest renders, each without its report (it is read again every two seconds while a
  // render runs). A render the link names that the list does not hold (a review note's link to an older one) is read
  // by itself, once the list has been read and still lacks it; an answer that there is none is not asked for again.
  const wanted = params.get('render');
  const outside = !!renders.data && linkedOutside(renders.data, wanted);
  const linkedOf = useQuery({ queryKey: ['renders', id, 'one', wanted], queryFn: () => api.render(wanted ?? ''), enabled: outside && !renders.isFetching, retry: (tries, error) => !(error instanceof ApiError) && tries < 1 });
  const linked = outside ? linkedRender({ data: linkedOf.data, failed: linkedOf.isError, listReading: renders.isFetching }, project.data?.id) : null;
  const list = withLinked(renders.data ?? [], linked ?? null);
  const selected = openRender(list, wanted, linked === undefined);
  // The report of the render that is open is read with that render alone, and only where it has one (the list says its
  // video's length then). Under the renders' key, so that whatever reads the renders again reads it again too.
  const reportOf = useQuery({ queryKey: ['renders', id, 'one', selected?.id ?? null], queryFn: () => api.render(selected?.id ?? ''), enabled: !!selected && selected.durationMs !== null });
  // A render started or finished: read the renders and the estimate again.
  const stamp = project.data ? renderJobs(project.data).map((j) => `${j.id}:${j.status}`).join(',') : null;
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (stamp !== null && last.current !== null && last.current !== stamp) for (const key of ['renders', 'animation-estimate']) void queryClient.invalidateQueries({ queryKey: [key] });
    last.current = stamp;
  }, [stamp, queryClient]);
  // KI-912: the project is read again every few seconds; the other two are not, so one of them whose last read failed
  // is read again each time the project's read goes through ("Trying again." is then true of all three).
  // KI-911: only one that was read before is read again here. One that was never read goes back to "Loading…" when it
  // is read again, so it stopped counting as failed, failed again and was read again, without end, and its error was
  // never on the page long enough to read. That one keeps its steady "Could not load…" below.
  // The open render's report came with the renders before it was read by itself: it is read again like them.
  const projectReadAt = project.isSuccess ? project.dataUpdatedAt : 0;
  const rendersFailed = renders.isError && renders.data !== undefined;
  const storyboardFailed = storyboard.isError && storyboard.data !== undefined;
  const reportFailed = reportOf.isError && reportOf.data !== undefined;
  const refetchRenders = renders.refetch;
  const refetchStoryboard = storyboard.refetch;
  const refetchReport = reportOf.refetch;
  useEffect(() => {
    if (projectReadAt === 0) return;
    if (rendersFailed) void refetchRenders();
    if (storyboardFailed) void refetchStoryboard();
    if (reportFailed) void refetchReport();
  }, [projectReadAt, rendersFailed, storyboardFailed, reportFailed, refetchRenders, refetchStoryboard, refetchReport]);
  // Once all three have been read once, a read that fails does not move the page's anchor again.
  useAnchor(!!project.data && !!renders.data && !!storyboard.data);

  if (project.isPending || renders.isPending || storyboard.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  // KI-912: a refresh that fails (the signal dropped for a moment) keeps the page as it was last read, with one line
  // saying so. Only what was never read has nothing to show but its error.
  if (!project.data) return <p className="text-sm break-words text-red-700">Could not load the project: {plainReason(project.error.message)}</p>;
  if (!renders.data) return <p className="text-sm break-words text-red-700">Could not load the renders: {plainReason(renders.error.message)}</p>;
  if (!storyboard.data) return <p className="text-sm break-words text-red-700">Could not load the storyboard: {plainReason(storyboard.error.message)}</p>;
  // KI-911: a read on hold while the phone is offline counts too, and what the server answered is folded under the
  // line.
  const staleReads = [project, renders, storyboard, reportOf].filter((q) => refreshState(q) === 'STALE');
  const p = project.data;
  const choices = versionChoices(storyboard.data.versions);
  const chosen = defaultVersion(choices, params.get('storyboard'));
  const active = list.find((r) => r.status === 'QUEUED' || r.status === 'RUNNING') ?? null;
  // While the open render's report is being read the page says so, not that the render has none.
  const reportRead: ReportRead = !selected || selected.durationMs === null || reportOf.data ? { state: 'READ' } : reportOf.isError ? { state: 'FAILED', why: reportOf.error.message } : { state: 'READING' };
  // The channel, from the estimate (null: none). KI-911: the estimate asked for here is the whole film's, and where no
  // whole-film storyboard is approved the server answers 409: no fault (the next-step card above says there is no price
  // for the full video yet). The channel is then the project's own, so a render of an approved preview keeps its
  // channel line and its review notes, and is not told to "put the project in a channel first".
  const channel = estimateOf.data ? estimateOf.data.channel : noFullPrice(estimateOf.error) ? p.channel : undefined;
  const go = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(change)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-6">
      {staleReads.length > 0 && <RefreshNote why={staleReads.map((q) => whyOf(q.error)).find(Boolean)} />}
      <div>
        <Link to={`/projects/${p.slug}`} className="inline-flex min-h-11 items-center text-sm break-words text-stone-500 hover:underline">
          ← {p.title}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Animation</h1>
          <StatusBadge status={p.status} />
        </div>
        <ProjectNav project={p} />
        <NextStepCard project={p} />
        <p className="mt-2 text-xs text-stone-500">An approved storyboard becomes a finished cut-out cartoon video with narration, music and captions. A render is a paid job you confirm first; it never changes the project’s status.</p>
      </div>
      <ChannelLine project={p} channel={channel} />
      {active && <RenderProgress project={p} render={active} />}
      <RenderForm key={chosen?.id ?? 'none'} project={p} choices={choices} chosen={chosen} watching={selected?.status === 'SUCCEEDED' ? selected.id : null} onChoose={(sid) => go({ storyboard: sid })} onStarted={(rid) => go({ render: rid })} />
      <RendersList renders={list} selected={selected?.id ?? null} onSelect={(rid) => go({ render: rid })} />
      {/* Where the next step's button lands ("Watch the animated video", "Open the Animation page" after a failure). */}
      {selected && (
        <div id={ANCHORS.open} className="scroll-mt-4 rounded-lg">
          <RenderDetail key={selected.id} render={renderWithReport(selected, reportOf.data?.report ?? null)} channel={channel} reportRead={reportRead} busy={running} />
        </div>
      )}
    </div>
  );
}
