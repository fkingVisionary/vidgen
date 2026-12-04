import { AUTONOMY_LABELS, JUDGE_GATE_LABELS, type AutopilotAction, type JudgeVerdict, type JudgementView, type ProjectDetailView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.ts';
import { plainReason } from '../animation-plan.ts';
import { aboutLocalOf, formatDate, formatUsd, withLocal } from '../format.ts';
import { ANCHORS } from '../next-step.ts';
import { pill, secondary, summary } from './ui.ts';

const VERDICT_TONE: Record<JudgeVerdict, string> = {
  PASS: 'bg-emerald-100 text-emerald-800',
  SEND_BACK: 'bg-amber-100 text-amber-900',
  ESCALATE: 'bg-red-100 text-red-800',
  REJECT: 'bg-slate-200 text-slate-800',
};
const VERDICT_WORDS: Record<JudgeVerdict, string> = { PASS: 'pass', SEND_BACK: 'send back', ESCALATE: 'escalate', REJECT: 'not commissioned' };
const ACTION_WORDS: Record<AutopilotAction, string> = { APPROVED: 'approved', SENT_BACK: 'sent back', ESCALATED: 'escalated', STARTED: 'started', REGENERATED: 'new takes', ADVISED: 'advised', REJECTED: 'not commissioned' };

/**
 * The project's Judge panel (#judge on the project page): the channel's
 * autonomy level and where the autopilot stands, the per-video budget, each
 * judgement per gate (verdict, scores with their reasons, fixes, risk
 * flags, cost) and each autopilot action. "Ask the Judge" records an
 * opinion on the gate the project is at (or, once a storyboard is approved,
 * on the newest finished video); "Run the autopilot now" lets it
 * look at the project at once.
 */
export function JudgePanel({ project }: { project: ProjectDetailView }) {
  const queryClient = useQueryClient();
  const panel = useQuery({ queryKey: ['judge', project.slug], queryFn: () => api.judgePanel(project.slug), refetchInterval: project.jobs.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ? 3_000 : 15_000 });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['judge', project.slug] });
    void queryClient.invalidateQueries({ queryKey: ['project'] });
  };
  const ask = useMutation({ mutationFn: () => api.askJudge(project.slug), onSettled: refresh });
  const askRender = useMutation({ mutationFn: () => api.askJudge(project.slug, { gate: 'ANIMATION' }), onSettled: refresh });
  const run = useMutation({ mutationFn: () => api.runAutopilot(project.slug), onSettled: refresh });
  const a = project.autopilot;
  const atGate = project.actions.gate !== null || project.status === 'STORY_SELECTION';
  return (
    <section id={ANCHORS.judge} className="rounded-lg border border-stone-200 bg-white p-4" aria-label="Judge" data-judge-panel>
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">Judge</h2>
      <p className="text-sm text-stone-800">
        {panel.data?.channel ? (
          <>
            {AUTONOMY_LABELS[panel.data.channel.autonomyLevel]} ({panel.data.channel.name}).
          </>
        ) : (
          'This project belongs to no channel: every gate is yours (L0).'
        )}
        {a.state !== 'OFF' && !a.enabled && <span className="text-amber-800"> The autopilot is off (AUTOPILOT_ENABLED=false): the Judge only advises.</span>}
      </p>
      {a.state !== 'OFF' && (
        <p className="mt-1 text-xs text-stone-600" data-autopilot-state={a.state}>
          {a.state === 'WORKING' ? `Autopilot is working on this (${a.stage ?? 'the next stage'}).` : `Waiting for you: ${a.stage ?? 'the next step'}.`}{' '}
          {a.budget.capUsd === null ? (
            <span className="text-amber-800" data-budget-error>
              Budget: {withLocal(formatUsd(a.budget.spentUsd), a.budget.spentUsd)} spent, no cap can be read. {a.budget.capError ?? "The channel's configuration cannot be read: nothing paid starts until it is fixed."}
            </span>
          ) : (
            <>
              Budget: {formatUsd(a.budget.spentUsd)} of {formatUsd(a.budget.capUsd)}
              {a.budget.capSource === 'channel' ? " (the channel's cap)" : a.budget.capSource === 'episode' ? " (its episode's cap for it)" : ''} spent
              {aboutLocalOf(a.budget.spentUsd, a.budget.capUsd) !== null && ` (${aboutLocalOf(a.budget.spentUsd, a.budget.capUsd)})`}.
            </>
          )}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {atGate && (
          <button type="button" className={secondary} disabled={ask.isPending} onClick={() => ask.mutate()}>
            {ask.isPending ? 'The Judge is reading…' : 'Ask the Judge'}
          </button>
        )}
        {!atGate && project.status === 'STORYBOARD_APPROVED' && (
          <button type="button" className={secondary} disabled={askRender.isPending} onClick={() => askRender.mutate()} data-ask-judge-render>
            {askRender.isPending ? 'The Judge is watching…' : 'Ask the Judge about the finished video'}
          </button>
        )}
        {a.state !== 'OFF' && a.enabled && (
          <button type="button" className={secondary} disabled={run.isPending} onClick={() => run.mutate()}>
            Run the autopilot now
          </button>
        )}
      </div>
      {(ask.error || askRender.error || run.error) && <p className="mt-2 text-xs break-words text-red-700">{plainReason((ask.error ?? askRender.error ?? run.error)!.message)}</p>}
      {run.data?.nudge && !run.data.nudge.looked && <p className="mt-2 text-xs break-words text-stone-600">{run.data.nudge.message}</p>}
      {panel.isError && <p className="mt-2 text-xs text-red-700">Could not load the Judge panel: {plainReason(panel.error.message)}</p>}
      {panel.data && panel.data.judgements.length === 0 && <p className="mt-3 text-sm text-stone-500">No judgement yet.</p>}
      {panel.data && panel.data.judgements.length > 0 && (
        <ul className="mt-3 space-y-2" data-judgements>
          {panel.data.judgements.map((j) => (
            <Judgement key={j.id} j={j} />
          ))}
        </ul>
      )}
      {panel.data && panel.data.actions.length > 0 && (
        <details className="mt-3 text-sm" data-autopilot-actions>
          <summary className={summary}>Autopilot actions ({panel.data.actions.length})</summary>
          <ul className="mt-2 space-y-1.5 text-xs">
            {panel.data.actions.map((x) => (
              <li key={x.id}>
                <span className="text-stone-400">{formatDate(x.createdAt)}</span> <span className={`${pill} bg-stone-100 text-stone-700`}>{ACTION_WORDS[x.action]}</span>
                <div className="break-words text-stone-700">{x.message}</div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Judgement({ j }: { j: JudgementView }) {
  return (
    <li className="rounded-md border border-stone-200 p-3 text-sm" data-judgement={j.verdict}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-stone-900">
          {JUDGE_GATE_LABELS[j.gate]}
          {j.artifactVersion !== null ? ` v${j.artifactVersion}` : ''}
        </span>
        <span className={`${pill} ${VERDICT_TONE[j.verdict]}`}>{VERDICT_WORDS[j.verdict]}</span>
        {j.score !== null && <span className="text-xs tabular-nums text-stone-600">{j.score.toFixed(1)}/10</span>}
        {j.precheck && <span className={`${pill} bg-stone-100 text-stone-600`}>pre-checks</span>}
        {j.advisory && <span className={`${pill} bg-stone-100 text-stone-600`}>advice</span>}
        <span className="text-xs text-stone-500">
          {j.costUsd !== null ? withLocal(formatUsd(j.costUsd), j.costUsd) : 'no model call'} · {formatDate(j.createdAt)}
        </span>
      </div>
      <p className="mt-1 break-words text-stone-700">{j.summary}</p>
      {j.fixes.length > 0 && (
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-stone-700">
          {j.fixes.map((f, i) => (
            <li key={i} className="break-words">
              {f.instruction}
              {f.target ? <span className="text-stone-500"> ({f.target})</span> : null}
            </li>
          ))}
        </ol>
      )}
      {j.risks.length > 0 && (
        <p className="mt-1 flex flex-wrap gap-1">
          {j.risks.map((r, i) => (
            <span key={i} title={r.detail} className={`${pill} ${r.severity === 'HIGH' ? 'bg-red-100 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
              {r.flag.toLowerCase().replace(/_/g, ' ')}
            </span>
          ))}
        </p>
      )}
      {j.scores.length > 0 && (
        <details className="mt-1">
          <summary className={summary}>Scores ({j.rubricVersion})</summary>
          <ul className="mt-1 space-y-0.5 text-xs text-stone-700">
            {j.scores.map((s) => (
              <li key={s.criterion} className="break-words">
                <span className="tabular-nums font-medium">{s.score}</span> {s.criterion}: {s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}
