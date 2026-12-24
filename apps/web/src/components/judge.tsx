import { AUTONOMY_LABELS, JUDGE_GATE_LABELS, type JudgeVerdict, type JudgementView, type ProjectDetailView } from '@docengine/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.ts';
import { plainReason } from '../animation-plan.ts';
import { allPractice, autopilotAsk, judgeAsk, judgePractice } from '../ask-plan.ts';
import { aboutLocalOf, formatDate, formatUsd, withLocal } from '../format.ts';
import { actionWords, fixTargetWords, levelSaid, stageSaid, verdictWords } from '../judge-plan.ts';
import { ANCHORS } from '../next-step.ts';
import { AskFirst } from './ask-first.tsx';
import { pill, secondary, summary } from './ui.ts';

const VERDICT_TONE: Record<JudgeVerdict, string> = {
  PASS: 'bg-emerald-100 text-emerald-800',
  SEND_BACK: 'bg-amber-100 text-amber-900',
  ESCALATE: 'bg-red-100 text-red-800',
  REJECT: 'bg-slate-200 text-slate-800',
};

/**
 * The project's Judge panel (#judge on the project page): the channel's
 * autonomy level and where the autopilot stands, the per-video budget, each
 * judgement per gate (verdict, scores with their reasons, fixes, risk
 * flags, cost) and each autopilot action. "Ask the Judge" records an
 * opinion on the gate the project is at (or, once a storyboard is approved,
 * on the newest finished video); "Run the autopilot now" lets it
 * look at the project at once.
 * KI-911: in the owner's words throughout (judge-plan.ts): no level or step codes, no setting names, a fix's place as
 * "scene 4", and each of the three buttons asks once before it spends anything.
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
  // KI-911: on a practice run a look by the Judge costs nothing, and the question says so in place of a price.
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const askJudge = judgeAsk(judgePractice(health.data?.providers));
  const a = project.autopilot;
  const atGate = project.actions.gate !== null || project.status === 'STORY_SELECTION';
  return (
    <section id={ANCHORS.judge} className="rounded-lg border border-stone-200 bg-white p-4" aria-label="Judge" data-judge-panel>
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-stone-500">Judge</h2>
      <p className="text-sm text-stone-800">
        {panel.data?.channel ? (
          <>
            {levelSaid(AUTONOMY_LABELS[panel.data.channel.autonomyLevel])} ({panel.data.channel.name}).
          </>
        ) : (
          'This project belongs to no channel: every decision is yours.'
        )}
        {a.state !== 'OFF' && !a.enabled && <span className="text-amber-800"> The autopilot is switched off: the Judge only advises.</span>}
      </p>
      {a.state !== 'OFF' && (
        <p className="mt-1 text-xs text-stone-600" data-autopilot-state={a.state}>
          {a.state === 'WORKING' ? `Autopilot is working on this (${stageSaid(a.stage) ?? 'the next stage'}).` : `Waiting for you: ${stageSaid(a.stage) ?? 'the next step'}.`}{' '}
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
        {/* KI-911: a paid look by the Judge, asked once with its price before it is sent. The question closes if the
            button goes off under it (the look is already on its way). */}
        {atGate && (
          <AskFirst question={askJudge} onYes={() => ask.mutate()} off={ask.isPending}>
            {(askFirst) => (
              <button type="button" className={secondary} disabled={ask.isPending} onClick={askFirst}>
                {ask.isPending ? 'The Judge is reading…' : 'Ask the Judge'}
              </button>
            )}
          </AskFirst>
        )}
        {!atGate && project.status === 'STORYBOARD_APPROVED' && (
          <AskFirst question={askJudge} onYes={() => askRender.mutate()} off={askRender.isPending}>
            {(askFirst) => (
              <button type="button" className={secondary} disabled={askRender.isPending} onClick={askFirst} data-ask-judge-render>
                {askRender.isPending ? 'The Judge is watching…' : 'Ask the Judge about the finished video'}
              </button>
            )}
          </AskFirst>
        )}
        {/* KI-911: this one spends too (a look by the Judge, and any step the autopilot then starts): asked once,
            saying what it does and what it can cost. */}
        {a.state !== 'OFF' && a.enabled && (
          <AskFirst question={autopilotAsk(allPractice(health.data?.providers))} onYes={() => run.mutate()} off={run.isPending}>
            {(askFirst) => (
              <button type="button" className={secondary} disabled={run.isPending} onClick={askFirst}>
                Run the autopilot now
              </button>
            )}
          </AskFirst>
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
          <summary className={summary}>What the studio’s checker did ({panel.data.actions.length})</summary>
          <ul className="mt-2 space-y-1.5 text-xs">
            {panel.data.actions.map((x) => (
              <li key={x.id}>
                <span className="text-stone-600">{formatDate(x.createdAt)}</span> <span className={`${pill} bg-stone-100 text-stone-700`}>{actionWords(x.action)}</span>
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
        <span className={`${pill} ${VERDICT_TONE[j.verdict]}`}>{verdictWords(j.verdict)}</span>
        {j.score !== null && <span className="text-xs tabular-nums text-stone-600">{j.score.toFixed(1)}/10</span>}
        {j.precheck && <span className={`${pill} bg-stone-100 text-stone-600`}>quick checks</span>}
        {j.advisory && <span className={`${pill} bg-stone-100 text-stone-600`}>advice</span>}
        <span className="text-xs text-stone-500">
          {/* KI-911: a look with no cost recorded shows its date alone: no code words in place of a price. */}
          {j.costUsd !== null ? `${withLocal(formatUsd(j.costUsd), j.costUsd)} · ` : ''}
          {formatDate(j.createdAt)}
        </span>
      </div>
      <p className="mt-1 break-words text-stone-700">{j.summary}</p>
      {j.fixes.length > 0 && (
        <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-stone-700">
          {j.fixes.map((f, i) => (
            <li key={i} className="break-words">
              {f.instruction}
              {fixTargetWords(f.target) ? <span className="text-stone-500"> ({fixTargetWords(f.target)})</span> : null}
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
