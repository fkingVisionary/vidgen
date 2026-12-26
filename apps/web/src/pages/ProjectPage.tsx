import {
  ATTENTION_WORDS,
  EPISODE_PROGRESS_WORDS,
  GATE_LABELS,
  JOB_TYPE_LABELS,
  STATUS_LABELS,
  STORY_LIMITS,
  SUPPORTED_LANGUAGES,
  fmtClock,
  isLanguageCode,
  isPriced,
  plainError,
  stepAsk,
  type ApprovalDecision,
  type ProductionWithJourney,
  type JobType,
  type ProjectDetailView,
  type ProjectStatus,
} from '@docengine/core';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { plainReason } from '../animation-plan.ts';
import { api } from '../api.ts';
import { ASK_WORDS, allPractice, retryAsk, tookWords } from '../ask-plan.ts';
import { AskFirst } from '../components/ask-first.tsx';
import { JobStatusBadge, MockBadge, StatusBadge } from '../components/badges.tsx';
import { NextStepCard, useAnchor, useNextStep } from '../components/NextStep.tsx';
import { ProjectNav, hasScriptPage, hasStoryPage, hasVoicePage } from '../components/ProjectNav.tsx';
import { AboutLocal, JourneyLanes, JourneyNowCard, JourneyRail, JourneySpend, StepStrip, useServerNow } from '../components/progress.tsx';
import { JudgePanel } from '../components/judge.tsx';
import { ArchiveFilmAction, FilmHoldBanner } from '../components/lifecycle.tsx';
import { RefreshNote, whyOf } from '../components/refresh-note.tsx';
import { RejectResearch, StoryWarningsRead } from '../components/research-gate.tsx';
import { StoryboardStatusBadge } from '../components/storyboard.tsx';
import { link } from '../components/ui.ts';
import { formatDate, formatRuntime, formatUsd, withLocal } from '../format.ts';
import { pollInterval, showNextStep } from '../making-plan.ts';
import { ANCHORS, failedWay, scriptToFix } from '../next-step.ts';
import { refreshState } from '../refresh-plan.ts';
import { decidedVersion, decisionRefused, rejectResearchAsk } from '../research-plan.ts';
import { generationHeld, hasStoryboardPage, rollupText, summaryLine } from '../storyboard-plan.ts';
import { voiceGateNote } from '../voice-plan.ts';

export function ProjectPage() {
  const { id = '' } = useParams();
  const project = useQuery({
    queryKey: ['project', id],
    queryFn: () => api.project(id),
    // Poll quickly while work is in flight so status changes appear without a reload.
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ? 1_500 : 10_000),
  });

  // Only a film has steps of its own: an episode's story has them on its episode's page, and the server answers this
  // question for one with a refusal, so it is not asked (it was asked twice a load, and its refusal shown as an error).
  const film = project.data?.kind === 'FILM';
  const progress = useQuery({
    queryKey: ['progress', id],
    queryFn: () => api.projectProgress(id),
    enabled: film,
    refetchInterval: (q) => pollInterval(q.state.data ? [q.state.data] : undefined, 2_000, 30_000),
  });
  // A link to a part of this page (#judge) scrolls there once the page and its strip have loaded, so nothing above it
  // moves it afterwards.
  // Once the project has been read once, a read that fails does not move the page's anchor again.
  useAnchor(!!project.data && (!film || !progress.isPending));

  if (project.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  // KI-912: a refresh that fails (the signal dropped for a moment) keeps the page as it was last read, with one line
  // saying so. Only a project that was never read has nothing to show but the error.
  if (!project.data) return <p className="text-sm break-words text-red-700">Could not load project: {plainReason(project.error.message)}</p>;
  const p = project.data;
  // An archived film starts nothing: its next step and its action buttons leave the page until it is brought back.
  const archivedFilm = p.kind === 'FILM' && !!p.archivedAt;

  return (
    <div className="space-y-6">
      {/* KI-911: also while a read waits for the signal, and with what the server answered folded under the line. */}
      {refreshState(project) === 'STALE' && <RefreshNote why={whyOf(project.error)} />}
      <ProjectTop project={p} progress={progress} actions={!archivedFilm} />
      {/* Everything that was here before the journey: the stage links, the sixteen steps, the facts. One tap away. */}
      <details id="details" className="group rounded-lg border border-stone-200 bg-white" data-all-details>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2 [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <b className="block text-sm font-semibold text-stone-900">All the details</b>
            <span className="block text-xs text-stone-500">Every step, each page of the work, the facts</span>
          </span>
          <span className="shrink-0 text-lg text-stone-400 transition-transform group-open:rotate-90" aria-hidden="true">
            ›
          </span>
        </summary>
        <div className="border-t border-stone-100 px-4 pt-1 pb-4">
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <StatusBadge status={p.status} />
            {p.workingTitle && <p className="text-sm text-stone-600 italic">{p.workingTitle}</p>}
          </div>
          <ProjectNav project={p} />
          <ProjectProgress project={p} progress={progress} />
          <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm text-stone-600 sm:grid-cols-2">
            <Meta label="Topic">{p.topic}</Meta>
            <Meta label="Category">{p.category ?? '—'}</Meta>
            <Meta label="Style">{p.style ?? '—'}</Meta>
            <Meta label="Channel">
              <ChannelGuideMeta project={p} />
            </Meta>
            <Meta label="Runtime">{formatRuntime(p)}</Meta>
            <Meta label="Languages">
              {p.languageVersions.map((lv) => `${isLanguageCode(lv.language) ? SUPPORTED_LANGUAGES[lv.language] : lv.language}${lv.isMaster ? ' (master)' : ''}`).join(', ')}
            </Meta>
            <Meta label="Created">{formatDate(p.createdAt)}</Meta>
          </dl>
          {p.description && <p className="mt-2 max-w-3xl text-sm text-stone-600">{p.description}</p>}
        </div>
      </details>

      {/* min-w-0: without it a grid column grows to its widest content (the jobs table) and the page overflows on phones. */}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          {!archivedFilm && <NextActions project={p} />}
          <JudgePanel project={p} />
          <JobsTable project={p} />
          <ArchiveFilmAction project={p} />
        </div>
        <div className="min-w-0 space-y-6">
          {hasStoryboardPage(p) && <StoryboardCard project={p} />}
          {p.script && <ScriptCard project={p} />}
          {(p.story.pack || p.story.architecture || p.status === 'RESEARCH_COMPLETE') && <StoryCard project={p} />}
          {p.research && (
            <Card title="Research dossier">
              <p className="text-sm">
                Version {p.research.version} · {p.research.status.replace('_', ' ').toLowerCase()} · {p.research.claimCount} claims
              </p>
              <p className={`text-xs ${p.research.qualityPassed ? 'text-emerald-700' : 'text-red-700'}`}>
                Quality gate {p.research.qualityPassed ? 'passed' : 'failed'}
              </p>
              <Link to={`/projects/${p.slug}/research`} className="mt-2 inline-flex min-h-11 items-center rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700">
                Open dossier →
              </Link>
            </Card>
          )}
          <Card title="Cost">
            <p className="text-2xl font-semibold tabular-nums">
              {formatUsd(p.costs.totalUsd)}
              <AboutLocal usd={p.costs.totalUsd} />
              {p.costs.includesEstimates && <span className="ml-2 align-middle text-xs font-normal text-amber-700">estimated</span>}
            </p>
            <p className="text-xs text-stone-500">
              {p.costs.providerCalls} {p.costs.providerCalls === 1 ? 'call' : 'calls'} to outside services · {p.costs.mockCalls} {p.costs.mockCalls === 1 ? 'practice run' : 'practice runs'} · {p.costs.failedCalls} failed
              {p.costs.unpricedCalls > 0 && <span className="text-red-700"> · {p.costs.unpricedCalls} unpriced (missing from total)</span>}
            </p>
            {p.costs.byProvider.length > 0 && (
              <table className="mt-2 w-full text-xs">
                <tbody>
                  {p.costs.byProvider.map((b) => (
                    <tr key={b.provider}>
                      <td className="py-0.5 text-stone-600">{b.provider}</td>
                      <td className="py-0.5 text-right tabular-nums">{b.calls} calls</td>
                      <td className="py-0.5 text-right tabular-nums">{withLocal(formatUsd(b.totalUsd), b.totalUsd)}</td>
                      <td className="py-0.5 pl-2 text-right text-stone-600">{b.costBases.map((x) => x.toLowerCase().replace('_', ' ')).join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-1 text-xs text-stone-600">An estimate is what was used, times each service's list price. Where a service reports what it charged, that amount is used instead.</p>
          </Card>
          <Card title="Approvals">
            {p.approvals.length === 0 ? (
              <p className="text-sm text-stone-500">None yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {p.approvals.map((a) => (
                  <li key={a.id}>
                    <span className="font-medium">{GATE_LABELS[a.gate]}</span> — {a.decision.toLowerCase()} by {a.decidedBy ?? 'unknown'}
                    <div className="text-xs text-stone-500">{formatDate(a.createdAt)}</div>
                    {a.notes && <div className="text-xs text-stone-600">“{a.notes}”</div>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Activity">
            <ul className="max-h-96 space-y-2 overflow-y-auto text-xs">
              {p.events.map((e) => (
                <li key={e.id}>
                  <span className="text-stone-600">{formatDate(e.createdAt)}</span>
                  <div className="text-stone-700">{e.message}</div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-24 shrink-0 text-stone-600">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The project's channel and the guide version its stages read: the version
 * that was newest when the project was put in the channel, kept through newer
 * ones until a person adopts the newest here (what is already made keeps the
 * version it records). A project put in its channel before pinning reads the
 * newest version until it is pinned.
 */
function ChannelGuideMeta({ project: p }: { project: ProjectDetailView }) {
  const status = useQuery({ queryKey: ['project-guide', p.id], queryFn: () => api.projectChannelGuide(p.id) });
  const queryClient = useQueryClient();
  const adopt = useMutation({
    mutationFn: () => api.adoptChannelGuide(p.id),
    onSuccess: (view) => {
      queryClient.setQueryData(['project-guide', p.id], view);
      void queryClient.invalidateQueries({ queryKey: ['project'] });
    },
  });
  if (status.isPending) return <span className="text-stone-400">…</span>;
  if (status.isError) return <span className="break-words text-red-700">{plainReason(status.error.message)}</span>;
  const g = status.data;
  if (!g.channel) return <span>None</span>;
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2" data-project-guide={g.pinned?.version ?? 'unpinned'}>
      <Link to={`/channels/${g.channel.slug}`} className="inline-flex min-h-6 items-center underline">
        {g.channel.name}
      </Link>
      <span className="text-stone-500">{g.pinned ? `guide v${g.pinned.version}` : g.effective ? `guide v${g.effective.version} (the newest; not pinned)` : 'no guide yet'}</span>
      {g.adoptable && g.latest && (
        <button
          type="button"
          className={link}
          disabled={adopt.isPending}
          onClick={() => adopt.mutate()}
          title={g.pinned ? `What is made from now on follows guide v${g.latest.version}; what is already made keeps v${g.pinned.version}.` : `Keep this project on guide v${g.latest.version} until a newer one is adopted.`}
        >
          {g.pinned ? `Adopt the latest (v${g.latest.version})` : `Pin to v${g.latest.version}`}
        </button>
      )}
      {adopt.error && <span className="text-xs break-words text-red-700">{plainReason(adopt.error.message)}</span>}
    </span>
  );
}

/** `id`: where a link lands on it (ANCHORS; KI-968, KI-970: the jobs, for the Retry of a render or a narration). */
function Card({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} className="rounded-lg border border-stone-200 bg-white p-4">
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">{title}</h2>
      {children}
    </section>
  );
}

const button = 'min-h-11 rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40';
const rejectButton = `${button} bg-white text-red-700 ring-1 ring-red-300 hover:bg-red-50`;

/** Button text for starting a job, where "Run <job>" is not the clearest. */
const ACTION_LABELS: Partial<Record<JobType, string>> = {
  STORY_MINING: 'Run Story Mining',
  STORY_ARCHITECTURE: 'Generate Story Architecture',
};

function ScriptCard({ project: p }: { project: ProjectDetailView }) {
  const s = p.script!;
  return (
    <Card title="Script">
      <p className="text-sm">
        Version {s.version} · {s.status.replace('_', ' ').toLowerCase()} · {s.wordCount.toLocaleString()} words · {fmtClock(s.estimatedDurationSec)}
        {s.targetDurationSec ? ` (target ${fmtClock(s.targetDurationSec)})` : ''}
      </p>
      <p className={`text-xs ${s.qualityPassed ? 'text-emerald-700' : 'text-red-700'}`}>Script gate {s.qualityPassed ? 'passed' : 'has blocking findings'}</p>
      <Link to={`/projects/${p.slug}/script`} className="mt-2 inline-flex min-h-11 items-center rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700">
        Open script →
      </Link>
    </Card>
  );
}

function StoryCard({ project: p }: { project: ProjectDetailView }) {
  const { pack, architecture: a } = p.story;
  return (
    <Card title="Story">
      {pack ? (
        <p className="text-sm">
          Pack v{pack.version} · {pack.status.replace('_', ' ').toLowerCase()} · {pack.candidateCount} candidates · {pack.selectedCount} selected
        </p>
      ) : (
        <p className="text-sm text-stone-500">No story candidates yet.</p>
      )}
      {pack && <p className={`text-xs ${pack.qualityPassed ? 'text-emerald-700' : 'text-red-700'}`}>Mining gate {pack.qualityPassed ? 'passed' : 'failed'}</p>}
      {a && (
        <p className="mt-1 text-sm">
          Architecture v{a.version} · {a.status.replace('_', ' ').toLowerCase()} · {a.sequenceCount} sequences
          {a.estimatedDurationSec !== null && ` · ~${Math.round(a.estimatedDurationSec / 60)} min`}
        </p>
      )}
      {a && a.engineVersion === 2 && (
        <p className="text-xs text-stone-600">
          Content opportunities: {a.opportunities.shorts} short-form, {a.opportunities.longForm} long-form · {a.opportunities.approved} approved
        </p>
      )}
      <Link to={`/projects/${p.slug}/story`} className="mt-2 inline-flex min-h-11 items-center rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700">
        Open story →
      </Link>
    </Card>
  );
}

/** The newest storyboard version (a preview included): its forecast, QA and narration, or that one can be planned. */
function StoryboardCard({ project: p }: { project: ProjectDetailView }) {
  const s = p.storyboard;
  return (
    <Card title="Storyboard">
      {s ? (
        <div className="space-y-1" data-storyboard-card>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span className="break-words">{summaryLine(s)}</span>
            <StoryboardStatusBadge status={s.status} />
            {s.stale && <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">stale</span>}
          </p>
          <p className="text-xs text-stone-600">Visual cost forecast: {rollupText({ totalUsd: s.estimatedCostUsd, basis: s.costBasis, unpricedShots: s.unpricedShotCount })} (an estimate; nothing is generated)</p>
          <p className={`text-xs ${s.blocking ? 'text-red-700' : 'text-emerald-700'}`}>
            QA as saved: {s.blocking} blocking, {s.warnings} to check · narration run {s.narration.runNumber}, assembly v{s.narration.assemblyVersion}
          </p>
        </div>
      ) : (
        <p className="text-sm text-stone-500">No storyboard yet: it is planned on the narration's real audio.</p>
      )}
      <Link to={`/projects/${p.slug}/storyboard`} className="mt-2 inline-flex min-h-11 items-center rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700">
        {s ? 'Open storyboard →' : 'Plan the storyboard →'}
      </Link>
    </Card>
  );
}

function useProjectMutation<T>(project: ProjectDetailView, fn: (arg: T) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['project'] });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
    },
  });
}

/** What can be done now, with the approval a gate waits for. Exported for its test. */
export function NextActions({ project: p }: { project: ProjectDetailView }) {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const realStages = health.data?.realStages ?? [];
  const [notes, setNotes] = useState('');
  const [rewindTo, setRewindTo] = useState<ProjectStatus | ''>('');
  const [reason, setReason] = useState('');
  const enqueue = useProjectMutation(p, (type: JobType) => api.enqueueJob(p.id, { type }));
  const researchGate = p.actions.gate?.gate === 'RESEARCH';
  const decide = useProjectMutation(p, (decision: ApprovalDecision) =>
    api
      .approve(p.id, {
        gate: p.actions.gate!.gate,
        decision,
        notes: notes || undefined,
        ...(researchGate ? { artifactId: decidedVersion(p.research) } : {}),
      })
      .then(() => setNotes('')),
  );
  const rewind = useProjectMutation(p, () => api.rewind(p.id, { to: rewindTo as ProjectStatus, reason }));
  const active = p.jobs.filter((j) => j.status === 'QUEUED' || j.status === 'RUNNING');
  const error = enqueue.error ?? decide.error ?? rewind.error;
  // The architecture is generated from the Story page, where the selection it is built from is visible;
  // the real script is written from the Script page, where the approved architecture and every version are.
  const scriptOnItsPage = realStages.includes('SCRIPT');
  // Real narration is planned, confirmed and reviewed chunk by chunk on the Voice page.
  const voiceOnItsPage = realStages.includes('VOICE');
  // A real storyboard is planned, edited and decided on the Storyboard page; while it is real, visual generation is held (the server refuses it too).
  const storyboardOnItsPage = realStages.includes('VISUAL_PLAN');
  const held = (t: JobType) => generationHeld(realStages, t);
  const runnableJobs = p.actions.runnableJobs.filter(
    (t) => !(p.status === 'STORY_SELECTION' && t === 'STORY_ARCHITECTURE') && !(scriptOnItsPage && t === 'SCRIPT') && !(voiceOnItsPage && t === 'VOICE') && !(storyboardOnItsPage && (t === 'VISUAL_PLAN' || t === 'STORYBOARD_PREVIEW')) && !held(t),
  );
  const heldJobs = p.actions.runnableJobs.filter(held);
  const storyPage = `/projects/${p.slug}/story`;
  // KI-974: a retry here only checks a failed story step's saved answers again; its page has what asks for new ones.
  const storyFailed = p.failedFromStatus === 'STORY_MINING' || p.failedFromStatus === 'STORY_ARCHITECTING';
  // How many units the selection takes: the pack's own limits (a short production's pack takes fewer).
  const selection = p.story.pack?.selection ?? STORY_LIMITS.selection;
  const scriptPage = `/projects/${p.slug}/script`;
  const storyboardPage = `/projects/${p.slug}/storyboard`;
  const storyboardGate = p.actions.gate?.gate === 'STORYBOARD' && storyboardOnItsPage;
  // KI-971: research can be approved here too, so what the pitch warned of stands here as on the research page. It is
  // that page's own read, under its own key: opened from here, the page has it already.
  const dossier = useQuery({
    queryKey: ['research', p.slug, undefined],
    queryFn: () => api.research(p.slug),
    enabled: researchGate,
  });
  const rejectAsk = rejectResearchAsk({
    noted: notes.trim() !== '',
    practice: allPractice(health.data?.providers),
    lastUsd: 0,
  });
  // Real narration is approved on the Voice page, where what stops it is said (an audition is never the narration).
  const voiceGate = p.actions.gate?.gate === 'VOICE' && voiceOnItsPage;
  // KI-974: its checks stop the approval, which the server refuses: the way on is its own page, not a button here.
  const scriptFails = p.actions.gate?.gate === 'SCRIPT' && scriptToFix(p);
  const guided = useNextStep(p);

  return (
    <Card title="Next actions">
      <div className="space-y-4">
        {p.status === 'FAILED' && (
          <p className="rounded-md bg-red-50 p-3 text-sm text-red-800">
            Failed during <strong>{p.failedFromStatus ? STATUS_LABELS[p.failedFromStatus] : 'an unknown phase'}</strong>. {!guided && storyFailed ? 'What went wrong, and the button for it, are on the Story page.' : failedWay(guided)}
            {!guided && storyFailed && (
              <Link to={storyPage} className={`${button} mt-2 flex w-fit items-center bg-sky-700 text-white hover:bg-sky-600`}>
                Open the Story page →
              </Link>
            )}
          </p>
        )}

        {p.status === 'STORY_SELECTION' && (
          <div className="rounded-md border border-sky-200 bg-sky-50 p-3">
            <p className="text-sm font-medium text-sky-950">Your turn: choose the stories</p>
            <p className="mt-1 text-sm text-sky-900">
              Story mining found {p.story.pack?.candidateCount ?? 0} story candidates; {p.story.pack?.selectedCount ?? 0} are selected for the documentary so far. On the Story page,
              read them, approve, reject or flag each one, keep {selection.min}–{selection.max} selected, then generate the story architecture there.
            </p>
            <Link to={storyPage} className={`${button} mt-2 inline-flex items-center bg-sky-700 text-white hover:bg-sky-600`}>
              Review story candidates →
            </Link>
          </div>
        )}

        {(p.status === 'STORY_MINING' || p.status === 'STORY_ARCHITECTING') && (
          <p className="text-sm">
            {p.status === 'STORY_MINING' ? 'Story mining is running.' : 'The story architecture is being generated.'}{' '}
            <Link className="font-medium underline" to={storyPage}>
              Follow it on the Story page →
            </Link>
          </p>
        )}

        {scriptOnItsPage && (p.status === 'STORY_APPROVED' || p.status === 'SCRIPT_DRAFT') && (
          <div className="rounded-md border border-sky-200 bg-sky-50 p-3">
            <p className="text-sm font-medium text-sky-950">{p.status === 'STORY_APPROVED' ? 'Your turn: write the script' : active.some((j) => j.type === 'SCRIPT') ? 'The script is being written' : 'The script is back with you'}</p>
            <p className="mt-1 text-sm text-sky-900">
              {p.status === 'SCRIPT_DRAFT' && p.script && !active.length && p.autopilot?.state !== 'WORKING'
                ? 'Nothing is written until you ask for it: on the Script page, ' +
                  `have v${p.script.version} revised, or write a fresh draft.`
                : 'The Script Engine turns the approved story architecture into narration, section by section, and stops for your review. No voice is generated.'}
            </p>
            <Link to={scriptPage} className={`${button} mt-2 inline-flex items-center bg-sky-700 text-white hover:bg-sky-600`}>
              Open the Script page →
            </Link>
          </div>
        )}

        {/* Narration and the storyboard: the Next step card under the title says what to do and goes there. */}
        {guided && (
          <p className="text-sm text-stone-600" data-next-step-pointer>
            Next: {guided.text}
          </p>
        )}

        {heldJobs.length > 0 && (
          <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-700" data-generation-held>
            This step is not used: the animated video is made on the Animation page, once the storyboard is approved.
          </p>
        )}

        {runnableJobs.length > 0 && (
          <div>
            <div className="flex flex-wrap gap-2">
              {runnableJobs.map((type) => {
                const busy = active.some((j) => j.type === type);
                const label = ACTION_LABELS[type] ?? `Run ${JOB_TYPE_LABELS[type]}`;
                // KI-911: the step can spend money and the button names no price: asked once before it is started. Its
                // usual cost is said where one is known (KI-974) and the step is a real one here.
                const question = isPriced(type) && realStages.includes(type) ? stepAsk(label, type) : ASK_WORDS.run(label);
                return (
                  <AskFirst key={type} question={question} onYes={() => enqueue.mutate(type)} off={busy || enqueue.isPending}>
                    {(askFirst) => (
                      <button disabled={busy || enqueue.isPending} onClick={askFirst} className={`${button} bg-sky-700 text-white hover:bg-sky-600`}>
                        {busy ? `${JOB_TYPE_LABELS[type]}: running…` : label}
                      </button>
                    )}
                  </AskFirst>
                );
              })}
            </div>
            <p className="mt-1 text-xs text-stone-500">
              {p.actions.startsPhase ? `Starts the “${STATUS_LABELS[p.actions.startsPhase]}” phase. ` : ''}
              {runnableJobs.map((t) => `${JOB_TYPE_LABELS[t]}: ${realStages.includes(t) ? 'real' : 'practice run'}`).join(' · ')}
            </p>
          </div>
        )}

        {/* The film's final narration is decided on the Voice page: a note here, not a second call to action beside the next step. */}
        {voiceGate && (
          <p className="rounded-md bg-stone-100 p-3 text-sm text-stone-700" data-voice-gate-note>
            {voiceGateNote(p.kind)}{' '}
            <Link to={`/projects/${p.slug}/voice#${ANCHORS.gate}`} className="font-medium underline">
              Final narration approval
            </Link>
          </p>
        )}

        {p.actions.gate && !voiceGate && (
          <div className="rounded-md border border-violet-200 bg-violet-50 p-3">
            <p className="text-sm font-medium text-violet-900">Human approval required: {GATE_LABELS[p.actions.gate.gate]}</p>
            {p.actions.gate.gate === 'RESEARCH' && p.research && (
              <div className="mt-1">
                <p className="text-xs text-violet-800">Read the dossier before deciding.</p>
                <Link to={`/projects/${p.slug}/research`} className={`${button} mt-1 inline-flex items-center bg-violet-700 text-white hover:bg-violet-600`}>
                  Open research dossier v{p.research.version} →
                </Link>
              </div>
            )}
            {p.actions.gate.gate === 'STORY' && p.story.architecture && (
              <div className="mt-1">
                <p className="text-xs text-violet-800">Read the story architecture before deciding.</p>
                <Link to={storyPage} className={`${button} mt-1 inline-flex items-center bg-violet-700 text-white hover:bg-violet-600`}>
                  Open story architecture v{p.story.architecture.version} →
                </Link>
              </div>
            )}
            {p.actions.gate.gate === 'SCRIPT' && p.script && (
              <div className="mt-1">
                <p className="text-xs text-violet-800">
                  {scriptFails
                    ? EPISODE_PROGRESS_WORDS.you.fix.why
                    : 'Read the script before deciding: blocking findings and rejected sections stop approval.'}
                </p>
                <Link to={scriptPage} className={`${button} mt-1 inline-flex items-center bg-violet-700 text-white hover:bg-violet-600`}>
                  Open script v{p.script.version} →
                </Link>
              </div>
            )}
            {storyboardGate && (
              <div className="mt-1">
                <p className="text-xs text-violet-800">Decide on the Storyboard page: the decision names the version you reviewed, and blocking findings, rejected shots and unapproved narration stop approval there.</p>
                <Link to={storyboardPage} className={`${button} mt-1 inline-flex items-center bg-violet-700 text-white hover:bg-violet-600`}>
                  Open the storyboard →
                </Link>
              </div>
            )}
            {researchGate && <StoryWarningsRead read={dossier} />}
            {!storyboardGate && !p.actions.canApprove && <p className="text-xs text-violet-800">Approval unlocks once the automated jobs for this step have succeeded.</p>}
            {!storyboardGate && (
              <>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Notes (optional) — what you checked, what to change"
                  className="mt-2 w-full rounded-md border border-violet-200 bg-white px-2 py-1.5 text-sm"
                  rows={2}
                />
                <div className="mt-2 flex flex-wrap gap-2">
                  {!scriptFails && (
                    <button disabled={!p.actions.canApprove || decide.isPending} onClick={() => decide.mutate('APPROVED')} className={`${button} bg-emerald-700 text-white hover:bg-emerald-600`}>
                      Approve → {STATUS_LABELS[p.actions.gate.onApprove]}
                    </button>
                  )}
                  {/* KI-971: rejecting research buys it again: asked once, as on its own page. Other gates act at once,
                      and have no question: one left open here must not answer for the gate that comes next. */}
                  {researchGate ? (
                    <RejectResearch
                      version={p.research?.version}
                      question={rejectAsk}
                      onYes={() => decide.mutate('REJECTED')}
                      off={decide.isPending}
                      className={rejectButton}
                    >
                      Reject → {STATUS_LABELS[p.actions.gate.onReject]}
                    </RejectResearch>
                  ) : (
                    <button
                      disabled={decide.isPending}
                      onClick={() => decide.mutate('REJECTED')}
                      className={rejectButton}
                    >
                      Reject → {STATUS_LABELS[p.actions.gate.onReject]}
                    </button>
                  )}
                  <button disabled={decide.isPending} onClick={() => decide.mutate('FLAGGED')} className={`${button} bg-white text-stone-700 ring-1 ring-stone-300 hover:bg-stone-50`}>
                    Flag (no status change)
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {runnableJobs.length === 0 && heldJobs.length === 0 && !p.actions.gate && !guided && p.status !== 'FAILED' && p.status !== 'STORY_SELECTION' && (
          <p className="text-sm text-stone-500">{p.status === 'PUBLISHED' ? 'Published. Nothing left to do.' : 'No actions available in this status.'}</p>
        )}

        {p.actions.rewindTargets.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-stone-500">Rewind to an earlier status…</summary>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select value={rewindTo} onChange={(e) => setRewindTo(e.target.value as ProjectStatus)} className="rounded-md border border-stone-300 px-2 py-1.5">
                <option value="">Choose status</option>
                {p.actions.rewindTargets.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required)" className="min-w-48 flex-1 rounded-md border border-stone-300 px-2 py-1.5" />
              <button disabled={!rewindTo || !reason.trim() || rewind.isPending} onClick={() => rewind.mutate(undefined)} className={`${button} bg-stone-800 text-white`}>
                Rewind
              </button>
            </div>
          </details>
        )}

        {error && <p className="text-sm break-words text-red-700">{decisionRefused(error.message)}</p>}
      </div>
    </Card>
  );
}

function JobsTable({ project: p }: { project: ProjectDetailView }) {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const realStages = health.data?.realStages ?? [];
  const retry = useProjectMutation(p, (jobId: string) => api.retryJob(jobId));
  // The queue's card for a failed job carries the question Home asks before its Retry (what it may spend, and what the
  // video has spent): read only where a job can be tried again, so the same question is asked here.
  const again = p.jobs.some((j) => j.status === 'FAILED' || j.status === 'CANCELLED');
  const inbox = useQuery({ queryKey: ['inbox'], queryFn: api.inbox, enabled: again });
  const way = (j: ProjectDetailView['jobs'][number]) =>
    (j.status === 'FAILED' || j.status === 'CANCELLED') && <JobRetry jobId={j.id} held={generationHeld(realStages, j.type)} busy={retry.isPending} cards={inbox.data?.cards} recordings={p.narration.retries} onRetry={() => retry.mutate(j.id)} />;
  return (
    <Card title="Jobs" id={ANCHORS.jobs}>
      {p.jobs.length === 0 ? (
        <p className="text-sm text-stone-500">No jobs yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-stone-500">
              <tr>
                <th className="py-1 pr-3 font-medium">Job</th>
                <th className="py-1 pr-3 font-medium">Status</th>
                <th className="py-1 pr-3 font-medium">Attempts</th>
                <th className="py-1 pr-3 font-medium">Duration</th>
                <th className="py-1 pr-3 font-medium">Created</th>
                <th className="hidden py-1 font-medium sm:table-cell" />
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100 align-top">
              {p.jobs.map((j) => (
                <tr key={j.id}>
                  <td className="py-2 pr-3">
                    <div className="flex items-center gap-1.5">
                      {JOB_TYPE_LABELS[j.type]} {j.isMock && <MockBadge />}
                    </div>
                    {j.error && <div className="mt-1 max-w-md text-xs break-words text-red-700">{plainError(j.error) ?? j.error}</div>}
                    {/* On a phone the table's last column is four columns off the screen: the way on stands here, under the job. */}
                    <div className="mt-2 empty:hidden sm:hidden">{way(j)}</div>
                    {j.result !== null && (
                      <details className="mt-1 text-xs text-stone-500">
                        <summary className="cursor-pointer">Result</summary>
                        <pre className="mt-1 max-w-md overflow-x-auto rounded bg-stone-50 p-2">{JSON.stringify(j.result, null, 2)}</pre>
                      </details>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    <JobStatusBadge status={j.status} />
                  </td>
                  <td className="py-2 pr-3 tabular-nums">
                    {j.attempts} of {j.maxAttempts}
                  </td>
                  <td className="py-2 pr-3 tabular-nums text-stone-600">{tookWords(j.startedAt, j.completedAt)}</td>
                  <td className="py-2 pr-3 text-stone-600">{formatDate(j.createdAt)}</td>
                  <td className="hidden py-2 text-right sm:table-cell">{way(j)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {retry.error && <p className="mt-2 text-sm break-words text-red-700">{plainReason(retry.error.message)}</p>}
    </Card>
  );
}

/**
 * A failed job's way on: Retry, or why it is held. KI-911: a retry can spend money, so it is asked once before it is
 * sent, with the question and the price Home's card for the same job shows (retryAsk); with no card for it, only that
 * it can spend money. KI-993: a stopped recording names what its parts still to be made cost (`recordings`). The
 * button is a full finger tall.
 */
function JobRetry({ jobId, held, busy, cards, recordings, onRetry }: { jobId: string; held: boolean; busy: boolean; cards: Parameters<typeof retryAsk>[1]; recordings: Parameters<typeof retryAsk>[2]; onRetry: () => void }) {
  if (held) {
    return (
      <span className="text-xs text-stone-500" data-retry-held title="This step is not used: the animated video is made on the Animation page, once the storyboard is approved.">
        not used
      </span>
    );
  }
  const ask = retryAsk(jobId, cards, recordings);
  return (
    <AskFirst question={ask.question} onYes={onRetry} off={busy}>
      {(askFirst) => (
        <span className="inline-flex flex-col items-start gap-1 sm:items-end">
          <button disabled={busy} onClick={askFirst} className={`${button} bg-white text-stone-700 ring-1 ring-stone-300 hover:bg-stone-50`} data-retry-job={jobId}>
            Retry
          </button>
          {ask.price && <span className="text-sm font-normal text-stone-600 tabular-nums">{ask.price}</span>}
        </span>
      )}
    </AskFirst>
  );
}

/**
 * The step strip (GET /api/projects/:id/progress): the sixteen entries in five phases, who has it and since when, the
 * one action, the work left and the spend against the cap. Polled every 2 s while the machine is on it, every 30 s
 * otherwise, and not while the tab is hidden. It replaces the nine-stage grid.
 *
 * One truth: the strip's waiting-on answer and its action lead. The older next-step card shows under it only where it
 * names the step the strip is waiting on and offers an action the strip's own link does not (showNextStep). An archived
 * film (actions false) shows where it stopped and offers no next step.
 */
/**
 * The top of a video's page (03): back to Making and a link to all the details, its name and what it is, a hold if it
 * has one, the one "now" sentence with its button, the six steps as a timeline with a lane per story, the next step's
 * card where it adds something, and what it has cost. Plain words only: the stages, the sixteen steps and the facts
 * are under "All the details".
 */
export function ProjectTop({ project, progress, actions }: { project: ProjectDetailView; progress: UseQueryResult<ProductionWithJourney>; actions: boolean }) {
  const next = useNextStep(project);
  const openDetails = () => {
    const el = document.getElementById('details');
    if (el instanceof HTMLDetailsElement) {
      el.open = true;
      el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  };
  const film = project.kind === 'FILM';
  const d = progress.data;
  const what = d ? [d.channel?.name, d.journey.what].filter(Boolean).join(' · ') : project.channel?.name;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <Link to="/making" className="inline-flex min-h-11 items-center text-sm text-stone-500 hover:underline">
          ← Making
        </Link>
        <button type="button" onClick={openDetails} className="inline-flex min-h-11 items-center text-sm font-semibold text-stone-900 underline underline-offset-2">
          All the details ›
        </button>
      </div>
      <div>
        <h1 className="text-2xl leading-tight font-semibold break-words">{project.title}</h1>
        {what && <p className="mt-0.5 text-sm text-stone-500">{what}</p>}
      </div>
      <FilmHoldBanner project={project} />
      {!film && (
        <>
          {/* KI-976: to its episode; where the project's view names none (episodes switched off), to the list. */}
          <div data-episode-part>
            <p className="text-sm break-words text-stone-700">{project.kind === 'EPISODE_STORY' ? 'This story is part of an episode' : 'This is part of an episode'}: its steps are on the episode's page.</p>
            <Link to={project.episode?.href ?? '/making'} className="inline-flex min-h-11 items-center text-sm font-medium text-stone-900 underline underline-offset-2">
              {project.episode ? ATTENTION_WORDS.actions.OPEN_EPISODE : 'Find the episode in Making'}
            </Link>
          </div>
          {actions && <NextStepCard project={project} />}
        </>
      )}
      {film && progress.isPending && <p className="text-sm text-stone-500">Loading where this stands…</p>}
      {progress.isError && (
        <>
          <p className="text-sm break-words text-stone-600">Where this stands cannot be shown: {plainReason(progress.error.message)}</p>
          {actions && <NextStepCard project={project} />}
        </>
      )}
      {d && (
        <>
          <JourneyNowCard p={d} actions={actions} />
          <section className="rounded-lg border border-stone-200 bg-white px-2 pt-3.5 pb-1" aria-label="The steps" data-journey>
            <JourneyRail j={d.journey} />
            {d.journey.lanes.length > 1 || d.journey.kind === 'EPISODE' ? (
              <div className="mt-2 px-1.5">
                <JourneyLanes lanes={d.journey.lanes} />
              </div>
            ) : (
              <div className="h-2.5" />
            )}
          </section>
          {actions && showNextStep(next, d) && <NextStepCard project={project} />}
          <JourneySpend cost={d.cost} />
        </>
      )}
    </div>
  );
}

/** The sixteen steps, under "All the details" (the strip as it was, its one button included). */
function ProjectProgress({ project, progress }: { project: ProjectDetailView; progress: UseQueryResult<ProductionWithJourney> }) {
  const now = useServerNow();
  const pages: Readonly<Record<string, boolean>> = {
    '/research': project.research !== null,
    '/story': hasStoryPage(project),
    '/script': hasScriptPage(project),
    '/voice': hasVoicePage(project),
    '/storyboard': hasStoryboardPage(project),
  };
  const hasPage = (page: string) => pages[page] ?? true;
  if (!progress.data) return null;
  return (
    <div className="mt-3">
      <StepStrip p={progress.data} now={now} hasPage={hasPage} />
    </div>
  );
}
