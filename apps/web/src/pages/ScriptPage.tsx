import { OWNER_HOLD_WORDS, SCRIPT_ORIGIN_LABELS, SCRIPT_SCORES, SCRIPT_SCORE_LABELS, STATUS_LABELS, fmtClock, personRejection, stepAsk, titleSection, type ApprovalDecision, type ProjectDetailView, type ScriptVersionView, type ScriptView } from '@docengine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { AskFirst } from '../components/ask-first.tsx';
import { StatusBadge } from '../components/badges.tsx';
import { QualityReportView, Section } from '../components/evidence.tsx';
import { ProjectNav } from '../components/ProjectNav.tsx';
import { NextStepCard } from '../components/NextStep.tsx';
import { AssessmentList, HeldNote, JudgmentsSection, MeasurementsSection, ReviewChangesSection, SectionCard, TimingSummary, VersionsTab, VoiceTab, answeredBy, button, heldToSec, useScriptRequest } from '../components/script.tsx';
import { EditorialTab } from '../components/editorial.tsx';
import { AboutLocal } from '../components/progress.tsx';
import { RETRY_KEEPS } from '../ask-plan.ts';
import { formatDate, formatUsd, withLocal } from '../format.ts';
import {
  TITLE_FAULT,
  approvalGoes,
  onlyTitleFault,
  recordedAgain,
  scriptApproved,
  scriptFix,
  scriptFixWords,
  type ScriptFix,
} from '../script-fix.ts';

type Tab = 'script' | 'editorial' | 'quality' | 'voice' | 'versions' | 'runs';

/**
 * The script: the documentary as it will be spoken, section by section — the
 * editor reads it, edits it, approves or rejects sections, asks for rewrites
 * and approves the whole script at the SCRIPT gate. Nothing is voiced here.
 */
export function ScriptPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const version = params.get('v') ? Number(params.get('v')) : undefined;
  const project = useQuery({
    queryKey: ['project', id],
    queryFn: () => api.project(id),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ? 1_500 : 10_000),
  });
  const running = project.data?.jobs.some((j) => j.type === 'SCRIPT' && (j.status === 'QUEUED' || j.status === 'RUNNING')) ?? false;
  const script = useQuery({ queryKey: ['script', id, version], queryFn: () => api.script(id, version), refetchInterval: running ? 3_000 : false });
  // Reload the script whenever the project's status or a script job's state changes.
  const queryClient = useQueryClient();
  const stamp = project.data ? `${project.data.status}|${project.data.jobs.filter((j) => j.type === 'SCRIPT').map((j) => `${j.id}:${j.status}`).join(',')}` : null;
  const lastStamp = useRef<string | null>(null);
  useEffect(() => {
    if (stamp === null) return;
    if (lastStamp.current !== null && lastStamp.current !== stamp) void queryClient.invalidateQueries({ queryKey: ['script', id] });
    lastStamp.current = stamp;
  }, [stamp, id, queryClient]);
  const [tab, setTab] = useState<Tab>('script');

  if (project.isPending || script.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  if (project.isError) return <p className="text-sm text-red-700">Could not load the project: {project.error.message}</p>;
  if (script.isError) return <p className="text-sm text-red-700">Could not load the script: {script.error.message}</p>;
  const p = project.data;
  const v = script.data;
  const s = v.script;
  const showVersion = (n: number) => {
    const next = new URLSearchParams(params);
    next.set('v', String(n));
    setParams(next);
    setTab('script');
  };
  const showLatest = () => {
    const next = new URLSearchParams(params);
    next.delete('v');
    setParams(next);
    setTab('script');
  };
  const tabs: [Tab, string][] = [
    ['script', s ? `Script v${s.version}` : 'Script'],
    ['editorial', s?.revisionOfVersion ? `Editorial (v${s.revisionOfVersion} → v${s.version})` : 'Editorial'],
    ['quality', s ? `Quality gate${s.qualityPassed ? '' : ' ⚠'}` : 'Quality gate'],
    ['voice', 'Pronunciation & voice'],
    ['versions', `Versions (${v.scripts.length})`],
    ['runs', 'Runs & cost'],
  ];

  return (
    <div className="space-y-6">
      <div>
        <Link to={`/projects/${p.slug}`} className="text-sm text-stone-500 hover:underline">
          ← {p.title}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Script</h1>
          <StatusBadge status={p.status} />
          {v.scripts.length > 0 && (
            <select value={s?.version ?? ''} onChange={(e) => showVersion(Number(e.target.value))} className="min-w-0 rounded-md border border-stone-300 px-2 py-1 text-sm" aria-label="Script version">
              {v.scripts.map((x) => (
                <option key={x.id} value={x.version}>
                  v{x.version} — {x.status.toLowerCase().replace('_', ' ')} — {SCRIPT_ORIGIN_LABELS[x.origin].toLowerCase()}
                </option>
              ))}
            </select>
          )}
        </div>
        <ProjectNav project={p} />
        <p className="mt-2 text-xs text-stone-500">
          {p.kind === 'EPISODE_FRAME' ? 'What the presenter says around the stories' : `The approved story architecture${v.architecture ? ` (v${v.architecture.version})` : ''}`} as it will be spoken. Every block keeps the information class of the beats it tells and cites the claims behind it; fiction stays labelled; nothing is approved automatically and nothing is voiced here.
        </p>
      </div>

      <ScriptActions project={p} view={v} running={running} onQueued={showLatest} />

      {s && <Header view={v} frame={p.kind === 'EPISODE_FRAME'} />}

      {s && (
        <>
          <div className="flex flex-wrap gap-1 border-b border-stone-200">
            {tabs.map(([t, label]) => (
              <button key={t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t ? 'border-stone-900 font-medium text-stone-900' : 'border-transparent text-stone-500 hover:text-stone-800'}`}>
                {label}
              </button>
            ))}
          </div>
          {tab === 'script' && <ScriptTab project={p} view={v} />}
          {tab === 'editorial' && <EditorialTab projectId={p.id} version={s.version} />}
          {tab === 'quality' && <QualityTab view={v} />}
          {tab === 'voice' && <VoiceTab projectId={p.id} script={s} film={p.kind === 'FILM'} />}
          {tab === 'versions' && <VersionsTab projectId={p.id} view={v} onVersion={showVersion} />}
          {tab === 'runs' && <RunsTab view={v} />}
        </>
      )}
    </div>
  );
}

function Header({ view: v, frame }: { view: ScriptView; frame: boolean }) {
  const s = v.script!;
  const fails = s.qualityReport?.checks.filter((c) => c.status === 'FAIL').length ?? 0;
  const warns = s.qualityReport?.checks.filter((c) => c.status === 'WARN').length ?? 0;
  const blocks = s.sections.reduce((n, x) => n + x.blocks.length, 0);
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <div className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
        <p className="font-semibold">
          Script v{s.version} <span className="font-normal text-stone-500">· {s.status.toLowerCase().replace('_', ' ')}</span>
        </p>
        <p className="text-stone-600">
          {SCRIPT_ORIGIN_LABELS[s.origin]}
          {s.revisionOfVersion ? ` of v${s.revisionOfVersion}` : ''}
          {!frame && ` · architecture v${s.architectureVersion ?? '—'}`}
        </p>
        <p className="text-stone-600">
          {s.sections.length} sections · {blocks} blocks · {s.wordCount.toLocaleString()} words
        </p>
        {s.content?.narrator.persona && <p className="mt-1 text-xs text-stone-500">Narrator: {s.content.narrator.persona} — {s.content.narrator.tone}</p>}
      </div>
      {/* KI-974: the bar measures a whole film's length; the presenter's lines are a few minutes around the stories. */}
      {!frame && (
        <div className="rounded-lg border border-stone-200 bg-white p-3">
          <TimingSummary script={s} />
        </div>
      )}
      <div className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
        <p>
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${fails ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800'}`}>{fails ? `Gate: ${fails} blocking` : 'Gate passed'}</span>
          {warns > 0 && <span className="ml-1 text-xs text-amber-800">{warns} warning(s)</span>}
        </p>
        <p className="mt-1 text-stone-600">
          Generation cost {withLocal(formatUsd(s.cost.totalUsd), s.cost.totalUsd)}
          {s.cost.includesEstimates && ' (estimated)'} · {s.cost.calls} model call(s)
        </p>
        <p className="text-stone-600">
          Voice estimate (legacy): about {s.voice.characters.toLocaleString()} characters of script text for {s.voice.provider}, as written, before spoken forms and markup; the Voice page plans the real chunks
        </p>
      </div>
    </div>
  );
}

/** The least the revision box takes (ReviseScriptInput.brief). */
const BRIEF_MIN = 10;

/** What the revision box opens with: why a person turned the shown version down, in their own words ('': nobody did). */
export function revisionStart(s: Pick<ScriptVersionView, 'status' | 'approvals'> | null): string {
  const said = s?.status === 'REJECTED' ? personRejection(s.approvals) : null;
  if (!said) return '';
  return said.length < BRIEF_MIN ? `What was wrong: ${said}` : said;
}

/** What was typed into the revision box, and the version it was typed for. */
export interface TypedRevision {
  scriptId: string;
  text: string;
}

/**
 * What the revision box holds for the shown version: what was typed for it, else what it opens with. Words typed for
 * another version stay with that one: the page says whose words the box starts with, and a revision sends them.
 */
export function revisionText(
  s: Pick<ScriptVersionView, 'id' | 'status' | 'approvals'> | null,
  typed: TypedRevision | null,
): string {
  return typed && typed.scriptId === s?.id ? typed.text : revisionStart(s);
}

/**
 * The script's owner turned its newest version down, and nothing runs (KI-972): what became of that, first on the page,
 * and what to press. The rejection starts nothing by itself, and both ways on were folded: on a phone the page read as
 * if it had done nothing. Null: no such version, something runs, or the Autopilot goes on by itself. `frame`: the
 * presenter's lines, whose page writes no fresh draft: their episode's page has new ones written (KI-974).
 */
export function turnedDownText(
  v: Pick<ScriptView, 'script' | 'scripts'>,
  o: { status: string; running: boolean; autopilot?: string | undefined; frame?: boolean },
): { title: string; said: string | null; next: string } | null {
  const s = v.script;
  if (!s || o.running || o.status !== 'SCRIPT_DRAFT' || o.autopilot === 'WORKING') return null;
  if (s.status !== 'REJECTED' || s.version !== v.scripts[0]?.version) return null;
  const said = personRejection(s.approvals);
  // Only what a whole draft or revision cost says what the next one will: a version made by writing one section again,
  // or by a fact check, cost a fraction of it.
  const whole = s.origin === 'DRAFT' || s.origin === 'REVISION';
  const usd = whole ? (s.cost?.totalUsd ?? 0) : 0;
  const written = `Writing v${s.version} cost ${withLocal(formatUsd(usd), usd)}; a revision takes about as much.`;
  const anew = o.frame ? `tap “${OWNER_HOLD_WORDS.choice.writeAgain}” on the episode’s page for new lines` : 'write a fresh draft';
  const revise = `Have it revised below${said ? ', with your words' : ''}, or ${anew}.`;
  return {
    title: said ? `You turned v${s.version} down` : `Script v${s.version} was turned down`,
    said,
    next: `Nothing is written until you ask for it. ${revise}${usd >= 0.005 ? ` ${written}` : ''}`,
  };
}

export function ScriptActions({ project: p, view: v, running, onQueued }: { project: ProjectDetailView; view: ScriptView; running: boolean; onQueued: () => void }) {
  const [notes, setNotes] = useState('');
  const [gateNotes, setGateNotes] = useState('');
  const s = v.script;
  // The revision box opens with the words the shown version was turned down with (KI-972); what is typed since stands.
  const [typed, setTyped] = useState<TypedRevision | null>(null);
  const said = revisionStart(s);
  const brief = revisionText(s, typed);
  // The script stage reads the newest version's rejection itself; an older one's words are only in the box.
  const newestTurnedDown = !!said && s?.version === v.scripts[0]?.version;
  const frame = p.kind === 'EPISODE_FRAME';
  const turnedDown = turnedDownText(v, { status: p.status, running, autopilot: p.autopilot?.state, frame });
  // Off by default: the performance pass stays within the runtime maximum unless the user says otherwise.
  const [overMax, setOverMax] = useState(false);
  const over = overMax ? { allowPerformanceOverMax: true } : {};
  /** The version a paid request is for, and the newest this page knows: a page left behind buys nothing twice. */
  const on = () => ({ baseVersion: s!.version, expectedNewest: v.scripts[0]?.version });
  const generate = useScriptRequest(() => api.generateScript(p.id, { ...(notes.trim() ? { notes: notes.trim() } : {}), ...over }), () => {
    setNotes('');
    onQueued();
  });
  const revise = useScriptRequest(() => api.reviseScript(p.id, { ...on(), brief: brief.trim(), ...over }), () => {
    setTyped(null);
    onQueued();
  });
  const [direction, setDirection] = useState('');
  const refine = useScriptRequest(() => api.refineScript(p.id, { ...on(), ...(direction.trim() ? { instructions: direction.trim() } : {}), ...over }), () => {
    setDirection('');
    onQueued();
  });
  const [voiceNotes, setVoiceNotes] = useState('');
  const narrate = useScriptRequest(() => api.narrateScript(p.id, { ...on(), ...(voiceNotes.trim() ? { instructions: voiceNotes.trim() } : {}), ...over }), () => {
    setVoiceNotes('');
    onQueued();
  });
  const factCheck = useScriptRequest(() => api.factCheckScript(p.id, on()), onQueued);
  // The gate waits for a fact check: changed narration not checked since, or a fact checker that never answered (an
  // episode frame's parts no fact check that answered has covered, too).
  const factCheckDue = !!s?.qualityReport?.checks.some((c) => (c.id === 'fact_check' || c.id === 'fact_checked' || c.id === 'episode.fact-checked') && c.status === 'FAIL');
  // A story that aims under its format's maximum is held to its aim, with a few seconds over at most; a version made
  // from one that was cut is held to that length, whatever the story aims at (KI-972).
  const pausesMay = (from: ScriptVersionView | null) => {
    const held = from && heldToSec(from);
    if (held) return `past the ${fmtClock(held)} it was cut to. Off: the performance pass stays within it`;
    return p.aimMaxMinutes
      ? `past the ${fmtClock(p.aimMaxMinutes * 60)} it aims at. Off: once it is that long they add a few seconds at most`
      : `past the ${fmtClock(p.targetMinutesMax * 60)} maximum. Off: the performance pass stays within it`;
  };
  /** `from`: the version the new one is made from (null: a fresh draft, which no cut holds). */
  const overMaxToggle = (id: string, from: ScriptVersionView | null) => (
    <label htmlFor={id} className="mt-2 flex items-start gap-2 text-xs text-stone-600">
      <input id={id} type="checkbox" checked={overMax} onChange={(e) => setOverMax(e.target.checked)} className="mt-0.5" />
      <span>
        Let pauses and slower delivery take it {pausesMay(from)}, giving up the least valuable timing first.
      </span>
    </label>
  );
  const decide = useScriptRequest((decision: ApprovalDecision) => api.approve(p.id, { gate: 'SCRIPT', decision, notes: gateNotes.trim() || undefined }), () => setGateNotes(''));
  const retry = useScriptRequest((jobId: string) => api.retryJob(jobId));
  const progress = p.events.find((e) => e.type === 'JOB_PROGRESS');
  const failed = p.status === 'FAILED' && p.failedFromStatus === 'SCRIPT_DRAFT';
  const failedJob = p.jobs.find((j) => j.type === 'SCRIPT' && j.status === 'FAILED');
  const underReview = v.scripts.find((x) => x.status === 'IN_REVIEW');
  // KI-974: what stops the approval gets a button that solves it; the other tools then wait in a closed fold.
  const atGate = s && !running && p.status === 'SCRIPT_REVIEW' && s.version === underReview?.version;
  const fix = atGate ? scriptFix(s, v.editorial) : null;
  const recorded = recordedAgain(p);
  const fixWords = fix && s ? scriptFixWords(fix, s.version, frame, recorded) : null;
  const repair = useScriptRequest(
    (f: ScriptFix) =>
      f.does === 'FACT_CHECK'
        ? api.factCheckScript(p.id, on())
        : api.reviseScript(p.id, { ...on(), sections: f.sections, brief: f.brief.text }),
    onQueued,
  );
  const error = generate.error ?? revise.error ?? refine.error ?? narrate.error ?? factCheck.error ?? decide.error ?? retry.error ?? repair.error;

  return (
    <section className="space-y-3 rounded-lg border border-stone-200 bg-white p-4">
      {!v.realStage && <p className="text-sm text-amber-800">The script stage is a MOCK here: writing a script needs the real AI provider.</p>}

      {running && (
        <div className="rounded-md bg-sky-50 p-3 text-sm text-sky-900">
          <p className="font-medium">{frame ? 'Working on the presenter’s lines — the writing, then the fact checker…' : 'Working on the script — the writing, the narration pass, then the script editor, the fact checker and the performance pass…'}</p>
          {progress && <p className="mt-1 text-xs">Latest: {progress.message}</p>}
        </div>
      )}

      {!running && !frame && (p.status === 'STORY_APPROVED' || (p.status === 'SCRIPT_DRAFT' && !s)) && (
        <div>
          <p className="text-sm">
            The story architecture{v.architecture ? ` v${v.architecture.version}` : ''} is approved. The Script Engine plans the narration, writes it, gives it a Human Narration Pass in the house style, has a script editor and a fact checker review it, and marks the performance — then stops for you. No voice is generated.
          </p>
          <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Instructions for the writer (optional) — e.g. keep the opening under a minute" className="mt-2 w-full rounded-md border border-stone-300 px-2 py-1.5 text-sm" />
          {overMaxToggle('over-max-draft', null)}
          <AskFirst question={stepAsk('Generate Script Draft', 'SCRIPT')} off={generate.isPending || !v.editorial.generate.allowed} onYes={() => generate.mutate(undefined)}>
            {(ask) => (
              <button disabled={generate.isPending || !v.editorial.generate.allowed} onClick={ask} className={`${button} mt-1 bg-sky-700 text-white hover:bg-sky-600`}>
                Generate Script Draft
              </button>
            )}
          </AskFirst>
          {v.editorial.generate.reason && <span className="ml-2 text-xs text-amber-700">{v.editorial.generate.reason}</span>}
        </div>
      )}

      {turnedDown && (
        <div className="rounded-md border border-sky-200 bg-sky-50 p-3 text-sm text-sky-950" data-turned-down>
          <p className="font-semibold">{turnedDown.title}</p>
          {turnedDown.said && <p className="mt-1 break-words">“{turnedDown.said}”</p>}
          <p className="mt-1">{turnedDown.next}</p>
        </div>
      )}

      {p.status === 'SCRIPT_REVIEW' && underReview && (
        <div className="rounded-md border-2 border-violet-300 bg-violet-50 p-3">
          <p className="font-semibold text-violet-900">Human approval required — script v{underReview.version}</p>
          {s && s.version !== underReview.version && <p className="text-sm text-violet-900">You are looking at v{s.version}; this decision applies to v{underReview.version}.</p>}
          <p className="text-sm text-violet-800">Read it as it will be heard. The gate's blocking findings and rejected sections must be dealt with before approval. Approving does not start the voice.</p>
          {s?.version === underReview.version && s.blocking.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-sm text-red-800">
              {s.blocking.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          )}
          {fix && fixWords && (
            <div className="mt-2">
              <AskFirst question={fixWords.question} off={repair.isPending} onYes={() => repair.mutate(fix)}>
                {(ask) => (
                  <button disabled={repair.isPending} onClick={ask} className={`${button} bg-sky-700 text-white hover:bg-sky-600`}>
                    {fixWords.button}
                  </button>
                )}
              </AskFirst>
              {fixWords.note && <p className="mt-1 text-xs text-violet-900">{fixWords.note}</p>}
            </div>
          )}
          {atGate && onlyTitleFault(s) && <p className="mt-2 text-sm text-violet-900">{TITLE_FAULT}</p>}
          <textarea value={gateNotes} onChange={(e) => setGateNotes(e.target.value)} rows={2} placeholder="Notes — what works, what to change" className="mt-2 w-full rounded-md border border-violet-200 bg-white px-2 py-1.5 text-sm" />
          <div className="mt-2 flex flex-wrap gap-2">
            <button disabled={decide.isPending || !v.editorial.approve.allowed} onClick={() => decide.mutate('APPROVED')} title={v.editorial.approve.reason ?? undefined} className={`${button} bg-emerald-700 text-white hover:bg-emerald-600`}>
              Approve Entire Script
            </button>
            <button disabled={decide.isPending} onClick={() => decide.mutate('REJECTED')} className={`${button} bg-white text-red-700 ring-1 ring-red-300 hover:bg-red-50`}>
              Reject
            </button>
            <button disabled={decide.isPending} onClick={() => decide.mutate('FLAGGED')} className={`${button} bg-white text-stone-700 ring-1 ring-stone-300 hover:bg-stone-50`}>
              Flag
            </button>
          </div>
          {v.editorial.approve.reason && <p className="mt-1 text-xs text-violet-900">{v.editorial.approve.reason}</p>}
        </div>
      )}

      {p.status === 'SCRIPT_APPROVED' && (
        <>
          <p className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-900">{scriptApproved(p.kind)}</p>
          {p.kind !== 'FILM' && <NextStepCard project={p} />}
        </>
      )}

      {failed && (
        <div className="rounded-md bg-red-50 p-3 text-sm text-red-800">
          <p>The script job failed.</p>
          {failedJob?.error && <p className="mt-1 text-xs break-words">{failedJob.error}</p>}
          {failedJob && (
            <button disabled={retry.isPending} onClick={() => retry.mutate(failedJob.id)} className={`${button} mt-2 bg-red-700 text-white hover:bg-red-600`}>
              Retry
            </button>
          )}
          <p className="mt-1 text-xs">{RETRY_KEEPS}</p>
        </div>
      )}

      {s && v.editorial.factCheck.allowed && !running && (
        <details open={factCheckDue} className="rounded-md border border-amber-200 bg-amber-50/40 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-amber-900">Fact-check v{s.version} again, as it stands…</summary>
          <p className="mt-2 text-stone-700">
            The fact checker reads v{s.version} as it is now — the blocks whose narration changed since its last fact check first, and those it flagged before — and nothing else runs: no writer, no narration pass, no script editor, no performance pass (one model call). Its own fixes are judged like any reviewer's. The result is a new
            version; v{s.version} is kept. A critical issue stands while the words it was found in are still spoken: change the block's narration first, then fact-check it.
            {p.status === 'VOICE_COMPLETE' && " This frame's narration is complete: the fact check rewinds the frame to the script phase, and the new version is narrated again once it is approved."}
          </p>
          <AskFirst question={stepAsk('Run the fact check', 'FACT_CHECK') + approvalGoes(v)} off={factCheck.isPending} onYes={() => factCheck.mutate(undefined)}>
            {(ask) => (
              <button disabled={factCheck.isPending} onClick={ask} className={`${button} mt-2 bg-amber-700 text-white hover:bg-amber-600`}>
                Run the fact check
              </button>
            )}
          </AskFirst>
        </details>
      )}

      <OtherWays folded={fix !== null}>
      {s && v.editorial.narrate.allowed && !running && (
        <details className="rounded-md border border-emerald-200 bg-emerald-50/40 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-emerald-900">Human Narration Pass on v{s.version} (Writing Engine 2)…</summary>
          <p className="mt-2 text-stone-700">
            The writing engine measures every block — machine habits, rhythm, sums of money without context, narration describing the picture — and a narration editor edits only the blocks that need it, guided by the house style bible and a handful of examples from the corpus. Each edit is kept only if every figure, name, hedge,
            claim and strong line survives; picture description moves to the visual layer; money context comes from the evidence only. Then the script editor, the fact checker and the performance pass run as usual (four model calls, the narration pass among them). v{s.version} is kept; the
            Editorial tab shows original → revised → why for every block.
          </p>
          <label className="mt-2 block text-xs font-medium text-stone-600" htmlFor="narration-instructions">
            Director's instructions (optional)
          </label>
          <textarea id="narration-instructions" value={voiceNotes} onChange={(e) => setVoiceNotes(e.target.value)} rows={2} placeholder="e.g. keep the companion's scenes spare" className="mt-1 w-full rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm" />
          {overMaxToggle('over-max-narrate', s)}
          {/* KI-974: a script job without all of its steps. The studio reckons it as a whole one, so that is what is said. */}
          <AskFirst question={stepAsk('Run the narration pass', 'SCRIPT') + approvalGoes(v)} off={narrate.isPending} onYes={() => narrate.mutate(undefined)}>
            {(ask) => (
              <button disabled={narrate.isPending} onClick={ask} className={`${button} mt-1 bg-emerald-700 text-white hover:bg-emerald-600`}>
                Run the narration pass
              </button>
            )}
          </AskFirst>
        </details>
      )}

      {s && v.editorial.refine.allowed && !running && (
        <details className="rounded-md border border-violet-200 bg-violet-50/40 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-violet-900">Refine the narration of v{s.version} (the writing only)…</summary>
          <p className="mt-2 text-stone-700">
            Rewrites how the whole script is told, for the ear: the same story, structure, information classes and evidence — no new facts. Strong lines are kept; signposting, restated explanations and essay-like passages go. The script editor then
            judges it against v{s.version} with a checklist, the fact checker checks it and the performance is marked again (five model calls, the narration pass among them). v{s.version} is kept; compare them in Versions.
          </p>
          <p className="mt-1 text-xs text-stone-500">The house style is built in — nothing needs to be written here. Director's instructions are optional: they can steer tone, emphasis, pacing and creative direction, never the facts, the architecture, quotations or the line between fiction and history.</p>
          <label className="mt-2 block text-xs font-medium text-stone-600" htmlFor="director-instructions">
            Director's instructions (optional)
          </label>
          <textarea id="director-instructions" value={direction} onChange={(e) => setDirection(e.target.value)} rows={3} placeholder="e.g. drier humour in the opening; let the court scene breathe; keep the companion out of section 5" className="mt-1 w-full rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm" />
          {overMaxToggle('over-max-refine', s)}
          <AskFirst question={stepAsk('Refine the narration', 'SCRIPT') + approvalGoes(v)} off={refine.isPending} onYes={() => refine.mutate(undefined)}>
            {(ask) => (
              <button disabled={refine.isPending} onClick={ask} className={`${button} mt-1 bg-violet-700 text-white hover:bg-violet-600`}>
                Refine the narration
              </button>
            )}
          </AskFirst>
        </details>
      )}

      {s && v.editorial.revise.allowed && !running && (
        <details open={!!turnedDown} className="rounded-md border border-sky-200 bg-sky-50/50 p-3 text-sm">
          <summary className="cursor-pointer font-medium text-sky-900">Generate Revision of v{s.version} (the whole script)…</summary>
          <p className="mt-2 text-stone-700">{frame ? 'The presenter’s lines are all written again from your brief, and the fact checker checks them.' : 'The writer rewrites the whole script from your brief — the plan is made again, then the script editor, the fact checker and the performance pass review it.'} v{s.version} is kept. To change one section only, use “Regenerate section” on it (cheaper: the others are copied unchanged).</p>
          {frame && recorded && <p className="mt-2 text-stone-700">{recorded}</p>}
          {said && (
            <p className="mt-2 text-stone-700">
              The box starts with your words from when you turned v{s.version} down. {newestTurnedDown ? 'The writer is told them either way: add anything else to change.' : 'Change them as you like.'}
            </p>
          )}
          <HeldNote script={s} />
          <textarea value={brief} onChange={(e) => setTyped({ scriptId: s.id, text: e.target.value })} rows={said ? 5 : 3} placeholder="What to change — e.g. the first 90 seconds are too slow; start closer to the collapse" className="mt-2 w-full rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm" />
          {!frame && overMaxToggle('over-max-revise', s)}
          <AskFirst question={stepAsk('Generate Revision', 'SCRIPT') + approvalGoes(v)} off={revise.isPending || brief.trim().length < BRIEF_MIN} onYes={() => revise.mutate(undefined)}>
            {(ask) => (
              <button disabled={revise.isPending || brief.trim().length < BRIEF_MIN} onClick={ask} className={`${button} mt-1 bg-sky-700 text-white hover:bg-sky-600`}>
                Generate Revision
              </button>
            )}
          </AskFirst>
        </details>
      )}
      {s && !running && v.editorial.generate.allowed && p.status !== 'STORY_APPROVED' && (
        <details className="text-sm">
          <summary className="cursor-pointer text-stone-600">Write a fresh draft from the architecture…</summary>
          <p className="mt-1 text-xs text-stone-500">Starts again from the approved architecture (all six steps). Every earlier version is kept.</p>
          {newestTurnedDown && <p className="mt-1 text-xs text-stone-600">The writer is told why you turned v{s.version} down, in your words.</p>}
          <AskFirst question={stepAsk('Write a fresh draft', 'SCRIPT') + approvalGoes(v)} off={generate.isPending} onYes={() => generate.mutate(undefined)}>
            {(ask) => (
              <button disabled={generate.isPending} onClick={ask} className={`${button} mt-1 bg-stone-800 text-white`}>
                Write a fresh draft
              </button>
            )}
          </AskFirst>
        </details>
      )}
      </OtherWays>
      {!s && !running && !frame && !['STORY_APPROVED', 'SCRIPT_DRAFT'].includes(p.status) && !failed && <p className="text-sm text-stone-500">The script is written once the story architecture is approved (project status: {STATUS_LABELS[p.status]}).</p>}
      {!s && !running && frame && !failed && <p className="text-sm text-stone-500">The presenter’s lines are not written yet: the episode has them written once the order of its stories is set.</p>}
      {error && <p className="text-sm text-red-700">{error.message}</p>}
    </section>
  );
}

/** The tools that change a script by hand. While a check stops the approval they wait behind the button that fixes it. */
function OtherWays({ folded, children }: { folded: boolean; children: ReactNode }) {
  if (!folded) return <>{children}</>;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-stone-600">Other ways to change it</summary>
      <div className="mt-2 space-y-3">{children}</div>
    </details>
  );
}

function ScriptTab({ project: p, view: v }: { project: ProjectDetailView; view: ScriptView }) {
  const s = v.script!;
  // The presenter's lines are written by the episode's writer: a section's box says what its new version goes through.
  const presenter = p.kind === 'EPISODE_FRAME' ? { recorded: recordedAgain(p), title: titleSection(s.content) } : undefined;
  const cast = useMemo(() => new Map(s.cast.map((c) => [c.id, { name: c.name, kind: c.kind }])), [s.cast]);
  const q = s.content?.centralQuestion;
  return (
    <div className="space-y-4">
      {q?.text && (
        <p className="text-sm text-stone-600">
          Central question: <span className="font-medium text-violet-900">{q.text}</span> — posed in {q.posedIn ?? '—'}, answered in {q.answeredIn ?? '—'}
        </p>
      )}
      {s.content?.provenance.brief && (
        <p className="text-sm text-stone-600">
          {s.origin === 'REFINEMENT' || s.origin === 'NARRATION' ? "Director's instructions" : 'Brief'} for v{s.version}: “{s.content.provenance.brief}”{s.content.provenance.requestedBy ? ` — ${s.content.provenance.requestedBy}` : ''}
        </p>
      )}
      {s.origin === 'REFINEMENT' && !s.content?.provenance.brief && <p className="text-sm text-stone-600">Refined with the house style (no director's instructions).</p>}
      {s.content?.provenance.changeLog && s.content.provenance.changeLog.changes.length > 0 && (
        <details className="rounded-lg border border-stone-200 bg-white p-3 text-sm">
          <summary className="cursor-pointer font-medium text-stone-700">What changed in v{s.version}, and why</summary>
          <p className="mt-1">{s.content.provenance.changeLog.summary}</p>
          <ul className="mt-1 list-disc pl-5">
            {s.content.provenance.changeLog.changes.map((c, i) => (
              <li key={i}>
                {c.section ? `Section ${c.section}: ` : ''}
                {c.what} <span className="text-stone-500">— {c.why}</span>
              </li>
            ))}
          </ul>
          {(s.content.provenance.changeLog.kept ?? []).length > 0 && (
            <>
              <p className="mt-2 font-medium text-stone-700">Kept word for word</p>
              <ul className="mt-1 list-disc pl-5 text-stone-700">
                {s.content.provenance.changeLog.kept!.map((l, i) => (
                  <li key={i}>“{l}”</li>
                ))}
              </ul>
            </>
          )}
        </details>
      )}
      {s.sections.map((sec) => (
        <SectionCard key={sec.id} projectId={p.id} view={v} script={s} section={sec} claims={s.evidence.claims} cast={cast} presenter={presenter} />
      ))}
    </div>
  );
}

function QualityTab({ view: v }: { view: ScriptView }) {
  const s = v.script!;
  const editor = s.content?.editor;
  const report = s.qualityReport;
  const changes = s.content?.reviewChanges ?? [];
  return (
    <div className="space-y-4">
      {report?.measurements && report.measurements.length > 0 && <MeasurementsSection items={report.measurements} />}
      {report ? <QualityReportView report={report} claims={s.evidence.claims} reviewTitle="Reviewers' issues (model judgments)" /> : <p className="text-sm text-stone-500">No quality report.</p>}
      {changes.length > 0 && <ReviewChangesSection changes={changes} />}
      {report?.judgments && report.judgments.length > 0 && <JudgmentsSection items={report.judgments} />}
      {editor?.assessment && editor.assessment.length > 0 && <AssessmentList items={editor.assessment} run={answeredBy(v.scripts, s)} />}
      {editor && (
        <Section title="Script editor's scores (model judgment — recorded, never blocking)">
          <p className="text-sm">{editor.verdict}</p>
          <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
            {SCRIPT_SCORES.map((k) =>
              editor.scores[k] ? (
                <li key={k}>
                  <span className="font-medium tabular-nums">{editor.scores[k]!.score}/10</span> {SCRIPT_SCORE_LABELS[k]} <span className="text-stone-500">— {editor.scores[k]!.why}</span>
                </li>
              ) : null,
            )}
          </ul>
        </Section>
      )}
    </div>
  );
}

function RunsTab({ view: v }: { view: ScriptView }) {
  const s = v.script!;
  return (
    <Section title={`Script v${s.version} — ${formatDate(s.createdAt)}`}>
      <p className="text-2xl font-semibold tabular-nums">
        {formatUsd(s.cost.totalUsd)}
        <AboutLocal usd={s.cost.totalUsd} />
        {s.cost.includesEstimates && <span className="ml-2 align-middle text-xs font-normal text-amber-700">estimated</span>}
      </p>
      <p className="text-xs text-stone-500">
        {s.cost.calls} provider call(s) by the job that wrote this version · {fmtClock(s.timing.totalSec)} of narration
      </p>
      <pre className="mt-2 overflow-x-auto text-xs text-stone-600">{JSON.stringify(s.stats, null, 2)}</pre>
    </Section>
  );
}
