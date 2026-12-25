import type { ProjectDetailView } from '@docengine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { api, episodesApi } from '../api.ts';
import { approvedVersion, noFullPrice, renderState } from '../animation-plan.ts';
import { asksEpisode, nextStep, ownRenders, stepPage, storyOnEpisode, type NextStep } from '../next-step.ts';

const TONE: Record<NextStep['tone'], { box: string; head: string; button: string }> = {
  TODO: { box: 'border-sky-300 bg-sky-50', head: 'text-sky-800', button: 'bg-sky-700 text-white hover:bg-sky-600' },
  WAIT: { box: 'border-stone-300 bg-stone-50', head: 'text-stone-600', button: 'bg-white text-stone-800 ring-1 ring-stone-300 hover:bg-stone-100' },
  DONE: { box: 'border-emerald-300 bg-emerald-50', head: 'text-emerald-800', button: 'bg-white text-emerald-900 ring-1 ring-emerald-300 hover:bg-emerald-100' },
};

/**
 * The project's next step under a page's title, where a phone shows it
 * without scrolling: one plain sentence and one button that goes there —
 * the page, the voice run and the part of the page (next-step.ts); "↓"
 * when that part is further down this page. Nothing where the stage keeps
 * its own next actions.
 */
export function NextStepCard({ project }: { project: ProjectDetailView }) {
  const step = useNextStep(project);
  const { pathname } = useLocation();
  if (!step) return null;
  const tone = TONE[step.tone];
  const below = step.action.to.includes('#') && stepPage(step) === pathname;
  return (
    <section className={`mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border-2 p-3 ${tone.box}`} aria-label="Next step" data-next-step={step.tone}>
      <div className="min-w-0 flex-1 basis-60">
        <p className={`text-xs font-semibold uppercase tracking-wide ${tone.head}`}>{step.tone === 'DONE' ? 'Done' : step.tone === 'WAIT' ? 'In progress' : 'Next step'}</p>
        <p className="text-sm break-words text-stone-900">{step.text}</p>
        {/* KI-911: why the step names no price, where the server gave a reason that is no fault; KI-970: why a job
            stopped. */}
        {step.note && (
          <p className="mt-0.5 text-xs break-words text-stone-600" data-next-step-note>
            {step.note}
          </p>
        )}
      </div>
      <Link to={step.action.to} className={`inline-flex min-h-11 items-center rounded-md px-4 py-2 text-sm font-semibold ${tone.button}`}>
        {step.action.label} {below ? '↓' : '→'}
      </Link>
    </section>
  );
}

/**
 * The project's next step (null until the health check has answered). Where
 * it is to render the animated version, the server's estimate of that render
 * is read too, for the button's "(about $X)": it never starts anything.
 * KI-911: that estimate is the whole film's. Where only a preview storyboard is approved the server refuses it (409):
 * the step then names no price and says why in a line under it, never the server's refusal. It is asked once (no
 * retry), and again only when the page is opened again or a render starts or ends.
 * KI-975: where a story's step depends on what its episode's page says of it (asksEpisode: it waits for the running
 * order, or the episode has its video), the episodes are read too (a free read, and again every half a minute while the
 * page is open, as the episode moves on without this story moving). Nothing is said until they answer; where they
 * cannot be read, the step is said without them.
 */
export function useNextStep(project: ProjectDetailView): NextStep | null {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const wanted =
    !!health.data?.realStages.includes('ANIMATION_RENDER') &&
    approvedVersion(project) !== null &&
    renderState(ownRenders(project)) === 'NONE';
  const estimate = useQuery({ queryKey: ['animation-estimate', project.slug, null], queryFn: () => api.animationEstimate(project.slug), enabled: wanted, retry: false });
  const asks = health.data?.episodes === true && asksEpisode(project);
  // Read anew for each status: what the episode said while the story stood elsewhere is not about this step.
  const episodes = useQuery({
    queryKey: ['episodes', 'all', project.status],
    queryFn: () => episodesApi.list(),
    enabled: asks,
    refetchInterval: 30_000,
  });
  if (!health.data || (asks && episodes.isPending)) return null;
  const line = asks && episodes.data ? storyOnEpisode(project.id, episodes.data) : null;
  const note = estimate.data ? null : noFullPrice(estimate.error);
  const price = wanted ? { estimateUsd: estimate.data?.totalUsd ?? null, note } : null;
  return nextStep({ ...project, line }, health.data.realStages, price);
}

/** The ring a part of the page wears for a moment when a link opens it: where the button went, even when it was already in view. */
const ARRIVED = ['ring-4', 'ring-sky-300'];

/**
 * Opens a page at the part its link names (#takes, #plan…) once what it
 * shows has loaded, and again whenever a link names it anew — after the
 * layout's own scroll to the top — and rings it for a moment.
 */
export function useAnchor(ready: boolean) {
  const { hash, key } = useLocation();
  useEffect(() => {
    if (!ready || !hash) return;
    let el: HTMLElement | null = null;
    const t = window.setTimeout(() => {
      el = document.getElementById(decodeURIComponent(hash.slice(1)));
      el?.scrollIntoView({ block: 'start' });
      el?.classList.add(...ARRIVED);
    }, 0);
    const off = window.setTimeout(() => el?.classList.remove(...ARRIVED), 1_600);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(off);
      el?.classList.remove(...ARRIVED);
    };
  }, [ready, hash, key]);
}
