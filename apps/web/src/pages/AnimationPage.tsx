import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { defaultVersion, renderJobs, versionChoices } from '../animation-plan.ts';
import { StatusBadge } from '../components/badges.tsx';
import { ChannelLine, RenderDetail, RenderForm, RenderProgress, RendersList } from '../components/animation.tsx';
import { NextStepCard, useAnchor } from '../components/NextStep.tsx';
import { ProjectNav } from '../components/ProjectNav.tsx';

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
  // A render started or finished: read the renders and the estimate again.
  const stamp = project.data ? renderJobs(project.data).map((j) => `${j.id}:${j.status}`).join(',') : null;
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (stamp !== null && last.current !== null && last.current !== stamp) for (const key of ['renders', 'animation-estimate']) void queryClient.invalidateQueries({ queryKey: [key] });
    last.current = stamp;
  }, [stamp, queryClient]);
  useAnchor(project.isSuccess && renders.isSuccess && storyboard.isSuccess);

  if (project.isPending || renders.isPending || storyboard.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  if (project.isError) return <p className="text-sm text-red-700">Could not load the project: {project.error.message}</p>;
  if (renders.isError) return <p className="text-sm text-red-700">Could not load the renders: {renders.error.message}</p>;
  if (storyboard.isError) return <p className="text-sm text-red-700">Could not load the storyboard: {storyboard.error.message}</p>;
  const p = project.data;
  const choices = versionChoices(storyboard.data.versions);
  const chosen = defaultVersion(choices, params.get('storyboard'));
  const list = renders.data;
  const selected = list.find((r) => r.id === params.get('render')) ?? list.find((r) => r.status === 'SUCCEEDED') ?? list[0] ?? null;
  const active = list.find((r) => r.status === 'QUEUED' || r.status === 'RUNNING') ?? null;
  // The channel, from the estimate (null: none); unknown while the project has no approved version to estimate.
  const channel = estimateOf.data?.channel;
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
      <div>
        <Link to={`/projects/${p.slug}`} className="text-sm text-stone-500 hover:underline">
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
      <RenderForm key={chosen?.id ?? 'none'} project={p} choices={choices} chosen={chosen} onChoose={(sid) => go({ storyboard: sid })} onStarted={(rid) => go({ render: rid })} />
      <RendersList renders={list} selected={selected?.id ?? null} onSelect={(rid) => go({ render: rid })} />
      {selected && <RenderDetail key={selected.id} render={selected} channel={channel} />}
    </div>
  );
}
