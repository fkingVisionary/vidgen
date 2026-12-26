import {
  CHUNK_BOUNDARY_LABELS,
  CHUNK_SECONDS,
  DEFAULT_VOICE_PROFILE_CONFIG,
  PERFORMANCE_STRATEGIES,
  PERFORMANCE_STRATEGY_HELP,
  PERFORMANCE_STRATEGY_LABELS,
  PRONUNCIATION_METHODS,
  PRONUNCIATION_METHOD_LABELS,
  PRONUNCIATION_PROPOSAL_WORDS,
  PRONUNCIATION_STATUSES,
  PRONUNCIATION_STATUS_LABELS,
  PRONUNCIATION_TERM_KIND_LABELS,
  SELECTION_MODE_LABELS,
  VOICE_ACCEPTANCE_EXPERIMENT,
  VOICE_RUN_KIND_LABELS,
  chosenRun,
  type ApproveAllTakesView,
  type EffectiveVoiceConfig,
  type PerformanceStrategy,
  type PronunciationMethod,
  type PronunciationProposalView,
  type PronunciationStatus,
  type ProjectDetailView,
  type VoicePlanChunkView,
  type VoicePlanView,
  type VoiceProductionView,
  type VoiceProfileView,
  type VoicePronunciationView,
  type VoiceRunOptions,
  type VoiceRunView,
  type VoiceScope,
  type VoiceSettingDescriptor,
  type VoiceView,
  type UpdatePronunciationInput,
} from '@docengine/core';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { StatusBadge } from '../components/badges.tsx';
import { Section } from '../components/evidence.tsx';
import { AskFirst } from '../components/ask-first.tsx';
import { NextStepCard, useAnchor, useNextStep } from '../components/NextStep.tsx';
import { ProjectNav } from '../components/ProjectNav.tsx';
import { AssemblyStatus, ChunkCard, choiceProblem, choiceRequest, Findings, Length, NumberedText, Player, RUN_CHOICE, TakeChoiceFields, button, clock, link, pill, secondary, seconds, useVoiceRequest, type ChunkContext, type TakeChoice } from '../components/voice.tsx';
import { ConfigTable, isConflict, OverridesEditor, SaveAsProfile, type OverrideField } from '../components/voice-profiles.tsx';
import { formatDate, formatUsd, withLocal } from '../format.ts';
import { ANCHORS, heldBackNote, recordAside, storyboardRun } from '../next-step.ts';
import {
  CHUNK_SIZES,
  CONTEXTS,
  FINAL_NARRATION,
  NO_CONTEXT,
  approveAllText,
  approveStops,
  approvedText,
  contextLabel,
  costText,
  costWords,
  describeOverrides,
  experimentRuns,
  finalNote,
  isEmptyOverrides,
  namesHelp,
  notNeededText,
  outsideNatural,
  overrideProblems,
  plainSaying,
  plainStart,
  plansEstimate,
  noOwnVoiceLabel,
  noPhonemesText,
  oldReadingsNext,
  oldReadingsText,
  productionMode,
  productionModeWord,
  profileLabel,
  profileNameFor,
  pruneOverrides,
  recordCard,
  recordPlanKey,
  recordRequest,
  recordsAllAgain,
  recordsNow,
  runOption,
  sameOverrides,
  sizeLabel,
  splitFindings,
  suggestError,
  suggestedText,
  takesEstimate,
  versionEffective,
  voiceOpens,
  type EditedOverrides,
  type NamesAtOnce,
} from '../voice-plan.ts';

type Tab = 'run' | 'generate' | 'pronunciation' | 'profile';

/** Whether a link's anchor is on the run tab: a run's takes, or its parts that say a name the old way. */
const onRunTab = (hash: string) => hash === `#${ANCHORS.takes}` || hash === `#${ANCHORS.names}`;

/**
 * Narration: an approved script read aloud in small chunks of natural
 * speech, each take reviewed on its own, assembled on the clock of the audio
 * itself. Audition first; the whole narration needs a human approval. The
 * project narrates with its production profile (a saved voice profile, with
 * the project's own overrides); every run and take keeps what it was made
 * with.
 */
export function VoicePage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const runNumber = params.get('run') ? Number(params.get('run')) : undefined;
  const project = useQuery({
    queryKey: ['project', id],
    queryFn: () => api.project(id),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING') ? 1_500 : 10_000),
  });
  const running = project.data?.jobs.some((j) => j.type === 'VOICE' && (j.status === 'QUEUED' || j.status === 'RUNNING')) ?? false;
  // No run named: the project's chosen run (core's chosenRun), read with the project, so the page opens on it —
  // and stays on it while open (a newer run, or a profile saved from another, moves the ★, not the page).
  const opened = useRef<{ id: string; run: number | undefined } | null>(null);
  if (project.data && opened.current?.id !== id) opened.current = { id, run: project.data.narration.chosen?.number };
  const shown = runNumber ?? (opened.current?.id === id ? opened.current.run : undefined);
  const voice = useQuery({ queryKey: ['voice', id, shown], queryFn: () => api.voice(id, shown), enabled: runNumber !== undefined || project.isSuccess, refetchInterval: (q) => (running ? 2_000 : q.state.data?.names?.onItsWay ? 3_000 : false) });
  // A link opens the tab it names: Audition & generate, or the names to decide (an episode's names hold, KI-370).
  const linkedTab = params.get('tab') === 'generate' ? 'generate' : params.get('tab') === 'pronunciation' ? 'pronunciation' : null;
  const [tab, setTab] = useState<Tab>(linkedTab ?? 'run');
  const { hash, key } = useLocation();
  // A link (a next step) opens the tab it names: a run's takes are on the run tab.
  useEffect(() => {
    if (onRunTab(hash)) setTab('run');
    else if (linkedTab) setTab(linkedTab);
  }, [hash, key, linkedTab]);
  // The takes, and the names said the old way, are on the run tab: opened there once it shows.
  useAnchor(voice.isSuccess && (!onRunTab(hash) || tab === 'run'));
  const stamp = project.data ? `${project.data.status}|${project.data.jobs.filter((j) => j.type === 'VOICE').map((j) => `${j.id}:${j.status}`).join(',')}` : null;
  const queryClient = useQueryClient();
  const last = useRef<string | null>(null);
  // A voice job started or finished: read every run shown again (a comparison shows several).
  useEffect(() => {
    if (stamp !== null && last.current !== null && last.current !== stamp) void queryClient.invalidateQueries({ queryKey: ['voice'] });
    last.current = stamp;
  }, [stamp, queryClient]);

  if (project.isPending || voice.isPending) return <p className="text-sm text-stone-500">Loading…</p>;
  if (project.isError) return <p className="text-sm text-red-700">Could not load the project: {project.error.message}</p>;
  if (voice.isError) return <p className="text-sm text-red-700">Could not load the narration: {voice.error.message}</p>;
  const p = project.data;
  const v = voice.data;
  const showRun = (n: number) => {
    const next = new URLSearchParams(params);
    next.set('run', String(n));
    next.delete('tab');
    next.delete('scope');
    setParams(next);
    setTab('run');
  };
  const pending = v.pronunciations.filter((x) => x.status !== 'APPROVED' && !x.withdrawn && !x.notNeeded).length;
  const chosen = chosenRun(v.runs, v.production.profile?.origin, v.project.id)?.run.number ?? null;
  // KI-975: a link that asks for the whole recording opens with the one card that records it, while that is next.
  const linked = params.get('scope') === 'full' ? ('FULL' as const) : undefined;
  const opens = voiceOpens(p.kind, linked);
  const recording = linkedTab === 'generate' && linked === 'FULL' && recordsNow(p, v);
  const openNames = () => {
    setTab('pronunciation');
    document.getElementById('voice-panel')?.scrollIntoView({ block: 'start' });
  };
  const tabs: [Tab, string][] = [
    ['run', v.run ? `Voice run ${v.run.number}` : 'Runs'],
    ['generate', opens.tab],
    ['pronunciation', `Pronunciation${pending ? ` (${pending} to check)` : ''}`],
    ['profile', 'Production profile'],
  ];
  return (
    <div className="space-y-6">
      <div>
        <Link to={`/projects/${p.slug}`} className="text-sm text-stone-500 hover:underline">
          ← {p.title}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Voice</h1>
          <StatusBadge status={p.status} />
          {v.runs.length > 0 && (
            <select value={v.run?.number ?? ''} onChange={(e) => showRun(Number(e.target.value))} className="max-w-full min-w-0 rounded-md border border-stone-300 px-2 py-1 text-sm" aria-label="Voice run">
              {v.runs.map((r) => (
                <option key={r.id} value={r.number}>
                  {runOption(r, r.number === chosen)}
                </option>
              ))}
            </select>
          )}
          {v.run && chosen !== null &&
            (v.run.number === chosen ? (
              <span className={`${pill} bg-amber-100 text-amber-900`} data-chosen-run title="The run your production voice profile was saved from (or the newest with every take approved)">
                ★ your chosen run
              </span>
            ) : (
              <button onClick={() => showRun(chosen)} className={link} data-chosen-run>
                ★ Go to your chosen run (run {chosen})
              </button>
            ))}
        </div>
        <ProjectNav project={p} />
        <TopCard record={recording} project={p} view={v} onQueued={showRun} onNames={openNames} />
        <p className="mt-2 text-xs text-stone-500">
          {v.script ? `Narration of the approved script v${v.script.version}.` : 'No approved script yet.'} Generated in small chunks of natural speech, each take kept and reviewed on its own; the script is never changed — spoken forms and performance directions are derived and shown beside it. Real audio timing, not a words-per-minute estimate, is what the storyboard will be timed against.
        </p>
      </div>

      <ProviderStrip view={v} />
      {running && (
        <p className="rounded-md bg-sky-50 p-3 text-sm text-sky-900" role="status">
          Generating takes… this page updates as each chunk is done.
        </p>
      )}
      <Gate view={v} projectId={p.id} />

      <div role="tablist" aria-label="Voice" className="flex flex-wrap gap-1 border-b border-stone-200">
        {tabs.map(([t, label]) => (
          <button
            key={t}
            role="tab"
            id={`voice-tab-${t}`}
            aria-selected={tab === t}
            aria-controls="voice-panel"
            onClick={() => setTab(t)}
            className={`-mb-px min-h-6 border-b-2 px-3 py-2 text-sm ${tab === t ? 'border-stone-900 font-medium text-stone-900' : 'border-transparent text-stone-500 hover:text-stone-800'}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="voice-panel" aria-labelledby={`voice-tab-${tab}`}>
        {tab === 'run' && (v.run ? <RunTab key={v.run.id} view={v} run={v.run} project={p} projectRef={id} running={running} onOpen={showRun} onTab={setTab} /> : <NothingRecorded project={p} empty={opens.empty} />)}
        {/* A link followed on the page itself chooses its scope again. */}
        {tab === 'generate' && (
          <GenerateTab key={linked ?? 'any'} view={v} projectId={p.id} onQueued={showRun} opens={opens} />
        )}
        {tab === 'pronunciation' && <PronunciationTab view={v} projectId={p.id} items={v.pronunciations} />}
        {tab === 'profile' && <ProductionTab view={v} projectId={p.id} />}
      </div>
    </div>
  );
}

/** "Tulip narrator v1", as production names its version (with the family's name now after a rename). */
const productionName = (p: VoiceProductionView) => (p.profile ? profileLabel({ name: p.profile.name, version: p.profile.version, familyName: p.family?.name ?? null }) : null);

function ProviderStrip({ view: v }: { view: VoiceView }) {
  const active = v.production.profile;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-white p-3 text-xs text-stone-600">
      <span className="font-semibold text-stone-800">{v.provider.name}</span>
      {v.provider.mock && <span className={`${pill} bg-amber-100 text-amber-900`}>MOCK voice: a beep and silence, no speech</span>}
      <span>model {active?.modelId ?? v.provider.defaultModel}</span>
      <span className="break-all">voice {active?.voiceId ?? v.provider.defaultVoiceId ?? 'not set'}</span>
      {active && (
        <span>
          {productionName(v.production)} · {active.language} · {active.outputFormat} · {productionMode(v.production)}
        </span>
      )}
      <span className={`${pill} ${v.provider.durableStorage ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>{v.provider.durableStorage ? `storage: ${v.provider.storage}` : 'storage in memory (lost on restart)'}</span>
      <Link to="/voice-profiles" className={link}>
        Voice profiles
      </Link>
    </div>
  );
}

/** A button that waits for something said beside it. */
const GREY = 'bg-stone-300 text-stone-700';

/**
 * KI-975: "Approve narration" waits, grey, until every take it needs is approved, and says how many are; the gate would
 * refuse it with one finding a take. KI-973: so it does while a part says a name the old way, which is said first
 * (approveStops). "Send back" needs none of them.
 */
export function Gate({ view: v, projectId }: { view: VoiceView; projectId: string }) {
  const [notes, setNotes] = useState('');
  const decide = useVoiceRequest((decision: 'APPROVED' | 'REJECTED') => api.approve(projectId, { gate: 'VOICE', decision, ...(notes ? { notes } : {}) }));
  if (v.project.status !== 'VOICE_REVIEW' && v.project.status !== 'VOICE_COMPLETE') return null;
  const stops = approveStops(v);
  const whole = v.runs.find((r) => r.kind === 'FULL' && !r.stale);
  return (
    <Section title="Final narration approval" id={ANCHORS.gate}>
      {v.project.status === 'VOICE_COMPLETE' ? (
        <p className="text-sm text-emerald-800">The narration is approved.</p>
      ) : !v.editorial.approve.allowed ? (
        <p className="text-sm text-stone-600">{v.editorial.approve.reason}</p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-stone-600">Approve the assembled narration of the whole approved script: every chunk's current take approved, nothing blocking. An audition is not the narration.</p>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes (optional)" className="w-full max-w-md rounded-md border border-stone-300 px-2 py-1 text-sm" />
          <div className="flex flex-wrap gap-2">
            <button
              disabled={decide.isPending || stops.length > 0}
              onClick={() => decide.mutate('APPROVED')}
              className={`${button} min-h-11 ${stops.length ? GREY : 'bg-emerald-600 text-white hover:bg-emerald-700'}`}
              data-approve-narration
            >
              Approve narration
            </button>
            <button
              disabled={decide.isPending}
              onClick={() => decide.mutate('REJECTED')}
              className={`${button} min-h-11 bg-white text-red-700 ring-1 ring-red-300 hover:bg-red-50`}
            >
              Send back
            </button>
          </div>
          {stops.map(({ text, at }) => (
            <p
              key={at}
              className={`text-sm ${at === 'names' ? 'text-amber-900' : 'text-stone-700'}`}
              data-approve-waits={at}
            >
              {text}{' '}
              {whole && (
                <Link
                  to={`/projects/${v.project.slug}/voice?run=${whole.number}#${ANCHORS[at]}`}
                  className="inline-flex min-h-11 items-center underline"
                >
                  Go to {at === 'names' ? 'that box in' : 'the takes of'} run {whole.number}
                </Link>
              )}
            </p>
          ))}
          {decide.error && <p className="text-sm text-red-700">{decide.error.message}</p>}
        </div>
      )}
    </Section>
  );
}

function RunTab({ view: v, run: r, project, projectRef, running, onOpen, onTab }: { view: VoiceView; run: VoiceRunView; project: ProjectDetailView; projectRef: string; running: boolean; onOpen: (run: number) => void; onTab: (tab: Tab) => void }) {
  const projectId = project.id;
  const findings = splitFindings(r.qa);
  const canGenerate = v.editorial.generate.allowed && !r.stale;
  const [at, setAt] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [versions, setVersions] = useState(false);
  const moment = useQuery({ queryKey: ['voice', 'moment', projectId, r.number, at], queryFn: () => api.voiceMoment(projectId, r.number, at), enabled: false, retry: false });
  const earlier = r.assemblies.filter((a) => a.id !== r.assembly?.id);
  const cfg = r.configuration;
  const context: ChunkContext = { run: r, production: v.production, settings: v.provider.settings, projectId, projectTitle: v.project.title };
  return (
    <div className="space-y-4">
      {r.staleNote && <p className="rounded-md bg-red-50 p-3 text-sm text-red-900">{r.staleNote}. Stale audio is never reused: start a new run for the current script.</p>}
      {v.oldReadings?.runId === r.id && <OldReadings view={v} />}
      <TakesReview run={r} project={project} findings={findings} />
      <Section title={`Voice run ${r.number} — ${VOICE_RUN_KIND_LABELS[r.kind]}${r.variant ? ` · ${r.variant}` : ''}`}>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
          <Stat label="Script" value={`v${r.scriptVersion}`} />
          <Stat label="Performance" value={PERFORMANCE_STRATEGY_LABELS[r.strategy]} />
          <Stat label="Chunks" value={`${r.chunkCount} · ${sizeLabel(r.settings.chunking)}`} />
          <Stat label="Characters sent" value={r.characters.toLocaleString()} />
          <Stat label="Cost" value={`${withLocal(formatUsd(r.cost.totalUsd), r.cost.totalUsd)}${r.cost.basis ? ` (${r.cost.basis.toLowerCase()})` : ''}`} />
          <Stat label="Generated audio" value={seconds(r.durationMs)} />
          <Stat label="Chunk length" value={r.stats.averageChunkMs ? `avg ${seconds(r.stats.averageChunkMs)} · ${seconds(r.stats.shortestChunkMs)}–${seconds(r.stats.longestChunkMs)}` : '—'} />
          <Stat label="Timestamps" value={`${r.stats.withAlignment} of ${r.chunkCount}`} />
          <Stat label="Regenerations" value={String(r.stats.regenerations)} />
          <Stat label="Failures" value={String(r.stats.failures)} />
          <Stat
            label="Voice"
            value={
              <span data-run-profile>
                {profileLabel(cfg.profile)} · {cfg.effective.model}
                {cfg.reconstructed && (
                  <span className={`${pill} ml-1 bg-stone-200 text-stone-700`} title="Made before saved profiles: read back from its profile version, strategy and settings">
                    reconstructed
                  </span>
                )}
              </span>
            }
          />
          <Stat label="Context" value={contextLabel(r.settings.context)} />
        </dl>
        <p className="mt-2 text-xs text-stone-500" data-run-cost>
          {costText(r.characters, r.cost.reported)}
          {r.cost.reestimated ? ' · re-estimated from the characters sent (before 2026-10-06 the ledger priced the provider’s own figure)' : ''}
        </p>
        <p className="mt-1 text-xs text-stone-500">
          {r.label} · created {formatDate(r.createdAt)}
        </p>
        <details className="mt-2" data-run-configuration>
          <summary className="inline-flex min-h-6 cursor-pointer items-center text-xs text-stone-600 underline">Configuration{cfg.reconstructed ? ' (reconstructed)' : ''}</summary>
          <div className="mt-2 space-y-2">
            <p className="text-xs text-stone-600">
              {cfg.selection ? `${profileLabel(cfg.profile)}, ${SELECTION_MODE_LABELS[cfg.selection.mode]} (project choice revision ${cfg.selection.revision})` : `Reconstructed: made before saved profiles, read back from ${profileLabel(cfg.profile)} and the run's own strategy and settings`}
              . Project overrides: {describeOverrides(cfg.projectOverrides)}; this run's own: {describeOverrides(cfg.runOptions)}.
            </p>
            <ConfigTable config={cfg.effective} provenance={cfg.provenance} settings={v.provider.settings} ignored={cfg.ignored} />
          </div>
        </details>
        <div className="mt-2">
          <SaveAsProfile runId={r.id} projectId={projectId} production={v.production} defaultName={profileNameFor(v.project.title)} />
        </div>
      </Section>
      {r.experiment && <ExperimentComparison view={v} run={r} projectRef={projectRef} running={running} onOpen={onOpen} />}
      {r.assembly && (
        <Section title={`Assembled narration v${r.assembly.version} — ${clock(r.assembly.totalDurationMs)}`}>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-stone-500">
            <AssemblyStatus status={r.assembly.status} />
            <span>assembled {formatDate(r.assembly.createdAt)}</span>
          </div>
          <Player src={r.assembly.audioUrl} label={`Voice run ${r.number}, assembled`} />
          <p className="mt-1 text-xs text-stone-500">
            {r.assembly.entries.length} takes in order on their measured durations, with the scripted pauses between them{r.assembly.complete ? ' · the whole script' : ''}. A new version is assembled whenever a current take changes; nothing is approved by assembling.
          </p>
          {earlier.length > 0 && (
            <button onClick={() => setVersions((x) => !x)} aria-expanded={versions} className={`${link} mt-1`}>
              {versions ? 'Hide earlier versions' : `Earlier versions (${earlier.length})`}
            </button>
          )}
          {versions && (
            <ul className="mt-1 space-y-2">
              {earlier.map((a) => (
                <li key={a.id} className="rounded-md border border-stone-200 p-2 text-xs text-stone-600">
                  <p className="mb-1 flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-stone-800">v{a.version}</span>
                    <span>{clock(a.totalDurationMs)}</span>
                    <AssemblyStatus status={a.status} />
                    <span>{formatDate(a.createdAt)}</span>
                  </p>
                  <Player src={a.audioUrl} label={`Voice run ${r.number}, assembly v${a.version}`} />
                </li>
              ))}
            </ul>
          )}
          <form
            className="mt-2 flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (at.trim()) void moment.refetch();
            }}
          >
            <label htmlFor="moment" className="text-xs text-stone-600">
              What is said at
            </label>
            <input id="moment" value={at} onChange={(e) => setAt(e.target.value)} placeholder="02:43" className="w-24 rounded-md border border-stone-300 px-2 py-1 text-sm" />
            <button className={secondary} type="submit">
              Find
            </button>
          </form>
          {moment.data && (
            <p className="mt-1 text-sm">
              <span className="text-stone-500">
                {clock(moment.data.atMs)} — {moment.data.section}, block {moment.data.block}, chunk {moment.data.chunk} (take {moment.data.generation}){moment.data.between ? ', in a pause before' : ''}:
              </span>{' '}
              {moment.data.word && <span className="rounded bg-yellow-100 px-1 font-medium">{moment.data.word}</span>} <span className="text-stone-700">“{moment.data.text}”</span>
            </p>
          )}
          {moment.error && <p className="mt-1 text-xs text-red-700">{moment.error.message}</p>}
        </Section>
      )}
      {findings.final.length > 0 && (
        <Section title="Before this can be the final narration">
          <p className="mb-2 text-sm text-stone-700" data-final-note>
            {finalNote(r, project.kind)}
          </p>
          <ul className="space-y-2 text-sm" data-final-findings>
            {findings.final.map((f, i) => (
              <li key={i} className="min-w-0 rounded-md border border-stone-200 bg-stone-50 p-2">
                <p className="font-medium text-stone-900">{FINAL_NARRATION[f.kind]}</p>
                <p className="text-xs break-words text-stone-600">
                  {f.ref ? `${f.ref} — ` : ''}
                  {f.detail}
                </p>
                {f.kind === 'PRONUNCIATION_UNRESOLVED' && (
                  <button onClick={() => onTab('pronunciation')} className={link}>
                    Decide them on the Pronunciation tab
                  </button>
                )}
                {(f.kind === 'INCOMPLETE_NARRATION' || f.kind === 'STALE_SCRIPT') && (
                  <button onClick={() => onTab('generate')} className={link}>
                    {voiceOpens(project.kind, undefined).there}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {canGenerate && <RegeneratePanel context={context} selected={selected} mock={v.provider.mock} onDone={() => setSelected([])} />}
      <div className="space-y-3">
        {r.chunks.map((c) => (
          // Named, so that "Worth a listen" can take the reader to the take.
          <div key={c.id} id={partId(`#${c.index + 1}`)}>
            <ChunkCard
              chunk={c}
              context={context}
              canGenerate={canGenerate}
              {...(canGenerate
                ? {
                    selected: selected.includes(c.id),
                    onSelect: (on: boolean) => setSelected((s) => (on ? [...s, c.id] : s.filter((x) => x !== c.id))),
                  }
                : {})}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Where a chunk ("#3") is on the run tab. */
const partId = (ref: string) => `part-${ref.slice(1)}`;

/**
 * The parts recorded before a name was corrected, and one tap that records them again (KI-973): beside the name just
 * saved (`term`), or for every name. Saving a name changes no take, and nothing used to say so. Where nothing is to be
 * recorded now (a voice job is running, or something is already made with the recording), it says that instead.
 */
function OldReadings({ view: v, term }: { view: VoiceView; term?: string }) {
  const old = v.oldReadings;
  const parts = (old?.parts ?? []).filter((p) => term === undefined || p.terms.includes(term));
  const chunkIds = parts.map((p) => p.chunkId);
  const again = useVoiceRequest(() => api.regenerateVoice(old!.runId, { chunkIds, confirm: true }));
  const next = oldReadingsNext(v, parts.length);
  const text = oldReadingsText(parts, { mock: !!old?.mock, it: term !== undefined, offer: next.offer });
  const noPhonemes = noPhonemesText((old?.noPhonemes ?? []).filter((t) => term === undefined || t === term));
  if (!old || !(text || noPhonemes)) return null;
  const names = [...new Set(parts.flatMap((p) => p.terms))].join(', ');
  const one = parts.length === 1;
  const box = 'mt-2 space-y-2 rounded-md bg-amber-50 px-3 py-2.5 ring-1 ring-amber-200';
  const note = 'text-xs break-words text-amber-900';
  const press = `${button} min-h-11 w-full bg-stone-900 text-white hover:bg-stone-800 sm:w-auto`;
  return (
    <div className={box} data-old-readings={term ?? ''} {...(term === undefined ? { id: ANCHORS.names } : {})}>
      {text && (
        <>
          <p className="text-sm font-medium break-words text-amber-950">{text}.</p>
          <p className={note}>
            {term === undefined ? `${names}: ` : ''}
            {one ? 'part' : 'parts'} {parts.map((p) => p.ref).join(', ')} of voice run {old.run}.
          </p>
          {next.offer && (
            <button disabled={again.isPending} onClick={() => again.mutate(undefined)} className={press}>
              {again.isPending ? 'Asking…' : one ? 'Record it again' : 'Record them again'}
            </button>
          )}
          {next.note && <p className={note}>{next.note}</p>}
        </>
      )}
      {noPhonemes && <p className={note}>{noPhonemes}</p>}
      {again.error && <p className="text-xs text-red-700">{again.error.message}</p>}
    </div>
  );
}

/**
 * A run's takes at a glance, first on the run tab: how many are approved,
 * "Approve all takes" and what it did, what stops approving a take, and
 * "Storyboard this run →" once every take is approved (the reason, beside
 * the approve button, until then). What stops the run becoming the film's
 * final narration is apart, lower down: it stops neither.
 */
function TakesReview({ run: r, project, findings }: { run: VoiceRunView; project: ProjectDetailView; findings: ReturnType<typeof splitFindings> }) {
  const health = useQuery({ queryKey: ['health'], queryFn: api.health });
  const approveAll = useVoiceRequest(() => api.approveAllTakes(r.id));
  const approved = r.takes.APPROVED ?? 0;
  const all = r.chunkCount > 0 && approved === r.chunkCount;
  const step = useNextStep(project);
  const board = health.data ? storyboardRun(project, r, health.data.realStages, step) : null;
  return (
    <Section title={`Takes of run ${r.number}`} id={ANCHORS.takes}>
      <p className="text-sm text-stone-800" data-takes-approved>
        <span className="font-semibold">
          {approved}/{r.chunkCount} takes approved
        </span>
        {all ? ' — every take of this run is approved.' : findings.toReview ? ` · ${findings.toReview} to review: listen below, approve each, or approve them all.` : ''}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {!all && (
          <button disabled={approveAll.isPending} onClick={() => approveAll.mutate(undefined)} className={`${button} bg-emerald-600 text-white hover:bg-emerald-700`}>
            {approveAll.isPending ? 'Approving…' : 'Approve all takes without blocking findings'}
          </button>
        )}
        {board &&
          (board.to ? (
            <Link to={board.to} className={`${button} inline-flex min-h-9 items-center bg-sky-700 text-white hover:bg-sky-600`} data-storyboard-run>
              Storyboard this run →
            </Link>
          ) : (
            <span className="inline-flex flex-wrap items-center gap-2" data-storyboard-run>
              <button disabled className={secondary}>
                Storyboard this run →
              </button>
              <span className="text-xs text-stone-600">{board.reason}</span>
            </span>
          ))}
      </div>
      {approveAll.data && (
        <p className="mt-2 text-sm font-medium text-stone-900" role="status" data-approve-all-result>
          {approveAllText(approveAll.data)}
        </p>
      )}
      {approveAll.data && approveAll.data.listen.length > 0 && <WorthAListen of={approveAll.data} />}
      {approveAll.error && <p className="mt-2 text-sm text-red-700">{approveAll.error.message}</p>}
      {findings.takes.length > 0 && (
        <div className="mt-3" data-take-findings>
          <h3 className="text-sm font-medium text-stone-800">What stops approving a take</h3>
          <p className="mb-1 text-xs text-stone-500">Regenerate these chunks below, or listen and decide each one.</p>
          <Findings findings={findings.takes} />
        </div>
      )}
      {findings.checks.length > 0 && (
        <details className="mt-2">
          <summary className="inline-flex min-h-6 cursor-pointer items-center text-xs text-stone-600 underline">Worth a listen ({findings.checks.length})</summary>
          <div className="mt-1">
            <Findings findings={findings.checks} />
          </div>
        </details>
      )}
    </Section>
  );
}

/** Of the takes just approved, the few to hear first, by what to listen for; each number goes to its take (KI-973). */
function WorthAListen({ of: r }: { of: Pick<ApproveAllTakesView, 'listen' | 'listenMore'> }) {
  const go = (ref: string) => document.getElementById(partId(ref))?.scrollIntoView({ block: 'start' });
  return (
    <div className="mt-2 text-sm text-stone-800" data-worth-a-listen>
      <p className="font-medium">Worth a listen first:</p>
      <ul className="mt-1 space-y-1">
        {r.listen.map((g) => (
          <li key={g.why} className="break-words">
            {g.why}:{' '}
            {g.refs.map((ref) => (
              <button
                key={ref}
                onClick={() => go(ref)}
                className={`${link} mr-2 min-h-11 px-1`}
                aria-label={`Go to part ${ref}`}
              >
                {ref}
              </button>
            ))}
          </li>
        ))}
      </ul>
      {r.listenMore > 0 && <p className="mt-1 text-xs text-stone-500">And {r.listenMore} more, in the list below.</p>}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-stone-500">{label}</dt>
      <dd className="break-words text-stone-900">{value}</dd>
    </div>
  );
}

/**
 * Every run of the selected run's comparison side by side: what each variant
 * changed, what it measured, and its assembled audio to hear whole; each
 * variant's configuration can be saved as a voice profile.
 */
function ExperimentComparison({ view: v, run: r, projectRef, running, onOpen }: { view: VoiceView; run: VoiceRunView; projectRef: string; running: boolean; onOpen: (run: number) => void }) {
  const group = experimentRuns(v.runs, r.number);
  const views = useQueries({ queries: group.map((g) => ({ queryKey: ['voice', projectRef, g.number], queryFn: () => api.voice(projectRef, g.number), refetchInterval: running ? 4_000 : (false as const) })) });
  const questions = new Map(r.experiment === VOICE_ACCEPTANCE_EXPERIMENT.name ? VOICE_ACCEPTANCE_EXPERIMENT.variants.map((x) => [x.label, x.question]) : []);
  if (group.length < 2) return null;
  return (
    <Section title={`Comparison “${r.experiment}” — ${group.length} variants`}>
      <p className="mb-2 text-xs text-stone-500">The same passage narrated {group.length} ways in one job. Hear each variant whole, then open one to review its chunks. Lengths are measured from the audio. A variant you prefer can be saved as a voice profile, then used for this project.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {group.map((g, i) => {
          const full = views[i]?.data?.run ?? (g.number === r.number ? r : null);
          const meanMs = g.durationMs !== null && g.chunkCount ? g.durationMs / g.chunkCount : null;
          return (
            <div key={g.id} className={`min-w-0 rounded-md border p-2 text-xs ${g.number === r.number ? 'border-stone-900' : 'border-stone-200'}`} data-variant={g.variant ?? ''} aria-current={g.number === r.number ? 'true' : undefined}>
              <p className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-stone-900">{g.variant}</span>
                <span className="text-stone-500">run {g.number}</span>
                {g.number === r.number && <span className={`${pill} bg-stone-900 text-white`}>shown</span>}
              </p>
              {questions.get(g.variant ?? '') && <p className="text-stone-500">{questions.get(g.variant ?? '')}</p>}
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5">
                <Stat label="Performance" value={PERFORMANCE_STRATEGY_LABELS[g.strategy]} />
                <Stat label="Profile" value={full ? `${profileLabel(full.configuration.profile)}${full.configuration.reconstructed ? ' (reconstructed)' : ''}` : '…'} />
                <Stat label="Chunk size" value={full ? sizeLabel(full.settings.chunking) : '…'} />
                <Stat label="Context" value={full ? contextLabel(full.settings.context) : '…'} />
                <Stat label="Chunks" value={String(g.chunkCount)} />
                <Stat label="Measured length" value={g.durationMs !== null ? clock(g.durationMs) : 'not all generated'} />
                <Stat label="Mean chunk" value={meanMs !== null ? seconds(meanMs) : '—'} />
                <Stat label="Characters sent" value={g.characters.toLocaleString()} />
                <Stat label="Cost" value={`${withLocal(formatUsd(g.cost.totalUsd), g.cost.totalUsd)}${g.cost.basis ? ` (${g.cost.basis.toLowerCase()})` : ''}`} />
              </dl>
              <p className="mt-1 break-words text-stone-500" data-variant-cost>
                {costText(g.characters, g.cost.reported)}
                {g.cost.reestimated ? ' · re-estimated from the characters sent' : ''}
              </p>
              <div className="mt-1">{full?.assembly ? <Player src={full.assembly.audioUrl} label={`${g.variant ?? `Run ${g.number}`}, assembled`} /> : <p className="text-stone-500">{full ? 'Not assembled yet.' : 'Loading…'}</p>}</div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3">
                {g.number !== r.number && (
                  <button onClick={() => onOpen(g.number)} className={link}>
                    Open run {g.number} to review its chunks
                  </button>
                )}
              </div>
              <SaveAsProfile runId={g.id} projectId={v.project.id} production={v.production} defaultName={profileNameFor(v.project.title)} />
            </div>
          );
        })}
      </div>
    </Section>
  );
}

const PANEL_FIELDS: OverrideField[] = ['context', 'numberStyle', 'rules', 'settings'];

/**
 * New takes for several chunks in one job — the chosen ones, a section or
 * every chunk — or an A/B of the chosen ones kept beside their current
 * takes, made with the run's configuration, the production profile now, or
 * a temporary override. Always confirmed against what it would send and
 * cost.
 */
function RegeneratePanel({ context, selected, mock, onDone }: { context: ChunkContext; selected: string[]; mock: boolean; onDone: () => void }) {
  const r = context.run;
  const sections = [...new Set(r.chunks.map((c) => c.sectionKey))];
  const [what, setWhat] = useState<'selected' | 'section' | 'all'>('selected');
  const [section, setSection] = useState(sections[0] ?? '');
  const [ab, setAb] = useState(false);
  const [strategy, setStrategy] = useState<PerformanceStrategy | ''>('');
  const [a, setA] = useState<PerformanceStrategy>('RESTRAINED');
  const [b, setB] = useState<PerformanceStrategy>('EXPRESSIVE');
  const [choice, setChoice] = useState<TakeChoice>(RUN_CHOICE);
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const chunks = what === 'selected' ? r.chunks.filter((c) => selected.includes(c.id)) : what === 'section' ? r.chunks.filter((c) => c.sectionKey === section) : r.chunks;
  const variants = what === 'selected' && ab ? [a, b] : null;
  const estimate = takesEstimate(chunks, variants?.length ?? 1, r, mock);
  const made = choiceRequest(choice, context.production);
  const problem = choiceProblem(choice, context);
  // The tick belongs to exactly this request and the estimate it was given: any change asks again.
  const key = JSON.stringify({ what, chunks: chunks.map((c) => c.id), variants, strategy, made, estimate });
  const send = useVoiceRequest(
    () =>
      api.regenerateVoice(r.id, {
        ...(what === 'selected' ? { chunkIds: chunks.map((c) => c.id) } : what === 'section' ? { section: Number(section.replace(/\D/g, '')) } : { all: true }),
        ...(variants ? { variants: variants.map((s, i) => ({ label: `${'AB'[i]} ${s.toLowerCase()}`, strategy: s })) } : strategy ? { strategy } : {}),
        ...made,
        ...(note.trim() ? { note: note.trim() } : {}),
        confirm: true,
      }),
    () => {
      setConfirmed(null);
      setNote('');
      setChoice(RUN_CHOICE);
      onDone();
    },
  );
  const pick = (letter: string, value: PerformanceStrategy, set: (s: PerformanceStrategy) => void) => (
    <label className="min-w-0 flex-1">
      <span className="block text-xs text-stone-500">Take {letter}</span>
      <select value={value} onChange={(e) => set(e.target.value as PerformanceStrategy)} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
        {PERFORMANCE_STRATEGIES.map((x) => (
          <option key={x} value={x}>
            {PERFORMANCE_STRATEGY_LABELS[x]}
          </option>
        ))}
      </select>
    </label>
  );
  const label = what === 'selected' ? (variants ? `Generate the A/B takes (${chunks.length} chunk${chunks.length === 1 ? '' : 's'})` : `Regenerate selected (${chunks.length})`) : what === 'section' ? `Regenerate section ${section}` : `Regenerate every chunk (${chunks.length})`;
  return (
    <Section title="Regenerate several chunks">
      <p className="mb-2 text-xs text-stone-500">One job, new takes only for these chunks; earlier takes are kept and the others are untouched. A/B takes stay beside the current take until you pick one with “Use this take”.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">
          <span className="block text-xs text-stone-500">Which chunks</span>
          <select value={what} onChange={(e) => setWhat(e.target.value as typeof what)} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
            <option value="selected">The chunks selected below ({selected.length})</option>
            <option value="section">One section</option>
            <option value="all">Every chunk of this run ({r.chunks.length})</option>
          </select>
        </label>
        {what === 'section' && (
          <label className="text-sm">
            <span className="block text-xs text-stone-500">Section</span>
            <select value={section} onChange={(e) => setSection(e.target.value)} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
              {sections.map((s) => (
                <option key={s} value={s}>
                  {s} ({r.chunks.filter((c) => c.sectionKey === s).length} chunks)
                </option>
              ))}
            </select>
          </label>
        )}
        {what === 'selected' && (
          <label className="flex min-h-6 items-center gap-2 text-sm sm:self-end">
            <input type="checkbox" checked={ab} onChange={(e) => setAb(e.target.checked)} /> As an A/B comparison
          </label>
        )}
        {variants ? (
          <div className="flex gap-2 text-sm sm:col-span-2">
            {pick('A', a, setA)}
            {pick('B', b, setB)}
          </div>
        ) : (
          <label className="text-sm">
            <span className="block text-xs text-stone-500">Performance of the new takes</span>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value as PerformanceStrategy | '')} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
              <option value="">{choice.base === 'PRODUCTION' && context.production.effective ? `As the production profile (${PERFORMANCE_STRATEGY_LABELS[context.production.effective.strategy]})` : `As this run (${PERFORMANCE_STRATEGY_LABELS[r.strategy]})`}</option>
              {PERFORMANCE_STRATEGIES.map((x) => (
                <option key={x} value={x}>
                  {PERFORMANCE_STRATEGY_LABELS[x]}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="sm:col-span-2">
          <TakeChoiceFields context={context} value={choice} onChange={setChoice} fields={PANEL_FIELDS} name="made-with-several" />
        </div>
        <label className="text-sm sm:col-span-2">
          <span className="block text-xs text-stone-500">Note (kept with each new take)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1" />
        </label>
      </div>
      {chunks.length ? (
        <div className="mt-3 space-y-2">
          {problem && choice.base !== 'PRODUCTION' && <p className="text-xs text-red-700">{problem}</p>}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={confirmed === key} onChange={(e) => setConfirmed(e.target.checked ? key : null)} />
            <span>
              I confirm {estimate.takes} new take{estimate.takes === 1 ? '' : 's'} of {chunks.length} chunk{chunks.length === 1 ? '' : 's'}: about {estimate.characters.toLocaleString()} characters, {costWords(estimate)} (from what these chunks sent last time).
            </span>
          </label>
          <button disabled={send.isPending || confirmed !== key || !!problem} onClick={() => send.mutate(undefined)} className={`${button} bg-stone-900 text-white hover:bg-stone-800`}>
            {label}
          </button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-stone-500">Select chunks with their “Select” box below.</p>
      )}
      {send.error && <p className="mt-2 text-sm text-red-700">{send.error.message}</p>}
    </Section>
  );
}

// ── Planning and generating ─────────────────────────────────────────────────

interface VariantRequest {
  label: string;
  options: VoiceRunOptions;
  question?: string;
  /** Another saved profile version this variant narrates with (a comparison of saved profiles); heard as saved. */
  profileId?: string;
}
interface VariantPlan extends VariantRequest {
  plan: VoicePlanView;
  /** The version the editor picked for it, named as the voice to narrate with; none: the production profile. */
  picked?: string;
}

/**
 * Plans and a confirmation that belong to one exact request: when the
 * request changes they are dropped before the next render, so a plan or a
 * tick made for other inputs can never queue them. What was planned is what
 * is generated: a variant on a profile the editor picked names that version;
 * one on the production profile names none (production is not a choice of
 * voice: its channel may block it) but is guarded to the version first
 * planned (a version made since, in another tab, refuses it: plan again); all
 * at the project's selection revision of the first plan (a change of the
 * production profile or its overrides since refuses it too).
 */
function usePlans(projectId: string, key: string, scope: VoiceScope, variants: readonly VariantRequest[], profileId?: string) {
  const [state, setState] = useState<{ key: string; plans: VariantPlan[] | null; confirmed: boolean }>({ key, plans: null, confirmed: false });
  if (state.key !== key) setState({ key, plans: null, confirmed: false });
  const current = state.key === key ? state : { key, plans: null, confirmed: false };
  const plan = useVoiceRequest(async () => {
    const plans: VariantPlan[] = [];
    // One after another: each plan brings the pronunciation list up to date; the first fixes the production version and the revision.
    let production: string | undefined;
    let revision: number | undefined;
    for (const v of variants) {
      const picked = v.profileId ?? profileId;
      const voice = picked ? { profileId: picked } : production ? { productionVersionId: production } : {};
      const made = await api.voiceRunPlan(projectId, { scope, options: v.options, ...voice, ...(revision !== undefined ? { selectionRevision: revision } : {}) });
      revision ??= made.configuration.selectionRevision;
      if (!picked) production ??= made.profile.id;
      plans.push({ ...v, plan: made, ...(picked ? { picked } : {}) });
    }
    setState((s) => (s.key === key ? { ...s, plans } : s));
  });
  const setConfirmed = (confirmed: boolean) => setState((s) => (s.key === key ? { ...s, confirmed } : s));
  const plans = current.plans;
  return { plans, revision: plans?.[0]?.plan.configuration.selectionRevision, confirmed: current.confirmed, setConfirmed, plan };
}

/** The voice a request narrates with: the version the editor picked, else the production profile, guarded to the version planned. */
const voiceOf = (x: VariantPlan) => (x.picked ? { profileId: x.picked } : { productionVersionId: x.plan.profile.id });

/** A comparison's request: every variant on the version it was planned with, at the plans' revision. */
const experimentRequest = (plans: readonly VariantPlan[]) => {
  const production = plans.find((x) => !x.picked);
  return {
    selectionRevision: plans[0]!.plan.configuration.selectionRevision,
    ...(production ? voiceOf(production) : {}),
    variants: plans.map((x) => ({ label: x.label, ...x.options, ...(x.picked ? { profileId: x.picked } : {}) })),
  };
};

type Compare = 'none' | 'direction' | 'context' | 'size' | 'profiles';

/** A profile a comparison of saved profiles can hear: '' is the production profile (with the project's overrides). */
interface ProfileChoice {
  id: string;
  name: string;
  label: string;
}

/** The variants of a comparison: the options chosen above, with the compared setting (or profile) spelled out per variant. */
function comparison(compare: Compare, options: VoiceRunOptions, overDirected: boolean, profiles: readonly ProfileChoice[]): { name: string; variants: VariantRequest[] } | null {
  if (compare === 'direction') {
    const arms: [string, PerformanceStrategy][] = [
      ['A plain', 'PLAIN'],
      ['B restrained', 'RESTRAINED'],
      ['C expressive', 'EXPRESSIVE'],
      ...(overDirected ? ([['D over-directed', 'DIRECTED']] as [string, PerformanceStrategy][]) : []),
    ];
    return { name: 'Performance direction', variants: arms.map(([label, strategy]) => ({ label, options: { ...options, strategy } })) };
  }
  if (compare === 'context') return { name: 'Continuity', variants: [{ label: 'A no context', options: { ...options, context: NO_CONTEXT } }, { label: 'B neighbouring text', options: { ...options, context: CONTEXTS[0]!.context } }] };
  if (compare === 'size') return { name: 'Chunk size', variants: CHUNK_SIZES.map((s, i) => ({ label: `${'ABC'[i]} ${s.label}`, options: { ...options, chunking: s.chunking } })) };
  if (compare === 'profiles') return { name: 'Saved profiles', variants: profiles.map((p, i) => ({ label: `${'ABCD'[i]} ${p.name}`.slice(0, 40), options, ...(p.id ? { profileId: p.id } : {}) })) };
  return null;
}

/** The house default as a configuration, before any profile exists (the first plan makes the house profile). */
function houseDefault(v: VoiceView): EffectiveVoiceConfig {
  return {
    ...DEFAULT_VOICE_PROFILE_CONFIG,
    providerSettings: Object.fromEntries(v.provider.settings.map((d) => [d.key, d.default])),
    provider: v.provider.name,
    voiceId: v.provider.defaultVoiceId ?? '',
    model: v.provider.defaultModel,
    language: v.production.language,
    outputFormat: '—',
  };
}

const RUN_FIELDS: OverrideField[] = ['numberStyle', 'settings'];

/** What is folded away on the Generate tab (KI-975): the line that opens it. */
const FOLD = 'inline-flex min-h-11 cursor-pointer items-center text-sm text-stone-600 underline';

interface GenerateTabProps {
  view: VoiceView;
  projectId: string;
  onQueued: (run: number) => void;
  opens: ReturnType<typeof voiceOpens>;
}

function GenerateTab({ view: v, projectId, onQueued, opens }: GenerateTabProps) {
  const production = v.production;
  // Another saved profile, heard as saved at its current version (an audition); '' is the production profile. Any version of
  // production's own family takes this project's overrides, so a newer one (production pinned) is not "another": it is chosen on the Production profile tab.
  const others = v.library.filter((f): f is typeof f & { current: VoiceProfileView } => !!f.current && f.id !== production.family?.id && f.current.id !== production.profile?.id);
  const [familyId, setFamilyId] = useState('');
  const chosen = others.find((f) => f.id === familyId) ?? null;
  const config = chosen ? versionEffective(chosen.current) : (production.effective ?? houseDefault(v));
  const named = productionName(production) ?? 'the house profile, made at the first plan';
  const defaultWord = chosen ? `${chosen.name} v${chosen.current.version}` : 'Production profile';
  // A next step to narrate the whole script opens with it chosen, and so does a part of an episode (KI-975).
  const [kind, setKind] = useState<VoiceScope['kind']>(opens.scope);
  const [secondsWanted, setSeconds] = useState(100);
  const [section, setSection] = useState(1);
  const [blocks, setBlocks] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // '' and -1: the profile's own setting (nothing is sent over it).
  const [strategy, setStrategy] = useState<PerformanceStrategy | ''>('');
  const [size, setSize] = useState(-1);
  const [context, setContext] = useState(-1);
  const [runSettings, setRunSettings] = useState<EditedOverrides>({});
  const [compare, setCompare] = useState<Compare>('none');
  const [overDirected, setOverDirected] = useState(false);
  const candidates: ProfileChoice[] = [{ id: '', name: production.family?.name ?? 'Production', label: `Production profile (${named})` }, ...others.map((f) => ({ id: f.current.id, name: f.name, label: `${f.name} v${f.current.version}` }))];
  const [picked, setPicked] = useState<string[]>([]);
  const profiles = candidates.filter((c) => picked.includes(c.id));
  const scope: VoiceScope =
    kind === 'AUDITION' ? { kind, seconds: secondsWanted } : kind === 'SECTION' ? { kind, section } : kind === 'BLOCKS' ? { kind, blockKeys: blocks.split(/[\s,]+/).filter(Boolean) } : kind === 'RANGE' ? { kind, from, to } : { kind: 'FULL' };
  const options: VoiceRunOptions = pruneOverrides({ ...runSettings, ...(strategy ? { strategy } : {}), ...(size >= 0 ? { chunking: CHUNK_SIZES[size]!.chunking } : {}), ...(context >= 0 ? { context: CONTEXTS[context]!.context } : {}) });
  const problems = overrideProblems(runSettings, v.provider.settings, 'RUN');
  const compared = comparison(compare, options, overDirected, profiles);
  const variants = compared?.variants ?? [{ label: 'run', options }];
  const requested = compare === 'profiles' ? undefined : chosen?.current.id;
  const p = usePlans(projectId, JSON.stringify({ scope, variants, requested }), scope, variants, requested);
  const create = useVoiceRequest(async () => {
    const plans = p.plans!;
    const run = compared
      ? (await api.createVoiceExperiment(projectId, { scope, name: compared.name, ...experimentRequest(plans), confirm: p.confirmed })).runs[0]!
      : (await api.createVoiceRun(projectId, { scope, ...voiceOf(plans[0]!), selectionRevision: plans[0]!.plan.configuration.selectionRevision, options, confirm: p.confirmed })).run;
    onQueued(run);
  });
  if (!v.editorial.generate.allowed) return <p className="text-sm text-stone-600">{v.editorial.generate.reason}</p>;
  const effective = strategy || config.strategy;
  const ready = !problems.length && (compare !== 'profiles' || (picked.length >= 2 && picked.length <= 4));
  const experiment = (
    <AcceptanceExperiment
      view={v}
      projectId={projectId}
      onQueued={onQueued}
      profileId={chosen?.current.id}
      profileName={chosen ? `${chosen.name} v${chosen.current.version}` : named}
      model={config.model}
    />
  );
  return (
    <div className="space-y-4">
      <Section title="Voice profile">
        <label className="block text-sm">
          <span className="block text-xs text-stone-500">Narrate with</span>
          <select value={chosen ? familyId : ''} onChange={(e) => setFamilyId(e.target.value)} aria-label="Profile" className="mt-1 w-full max-w-full rounded-md border border-stone-300 px-2 py-1 sm:w-auto">
            <option value="">
              Production profile ({named} — {productionModeWord(production)})
            </option>
            {others.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} v{f.current.version}
                {f.isDefault ? ' (library default)' : ''}
              </option>
            ))}
          </select>
        </label>
        <p className="mt-1 text-xs text-stone-500" data-heard-as>
          {chosen ? "Heard as saved: this project's overrides apply to its production profile only." : `With this project's overrides: ${describeOverrides(production.overrides)}.`} The acceptance experiment below and the runs planned here narrate with it.
          {!chosen && production.newer && production.family ? ` ${production.family.name} v${production.newer.version} is its current version: follow it on the Production profile tab to narrate with it.` : ''}
        </p>
      </Section>
      {!opens.folded && experiment}
      <Section title="What to narrate">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">
            <span className="block text-xs text-stone-500">Scope</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as VoiceScope['kind'])} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
              <option value="AUDITION">Opening audition</option>
              <option value="SECTION">One section</option>
              <option value="BLOCKS">Chosen blocks</option>
              <option value="RANGE">A range of blocks</option>
              <option value="FULL">The whole script</option>
            </select>
          </label>
          {kind === 'AUDITION' && (
            <label className="text-sm">
              <span className="block text-xs text-stone-500">About how long (seconds, whole blocks)</span>
              <input type="number" min={20} max={300} value={secondsWanted} onChange={(e) => setSeconds(Number(e.target.value))} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1" />
            </label>
          )}
          {kind === 'SECTION' && (
            <label className="text-sm">
              <span className="block text-xs text-stone-500">Section number</span>
              <input type="number" min={1} value={section} onChange={(e) => setSection(Number(e.target.value))} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1" />
            </label>
          )}
          {kind === 'BLOCKS' && (
            <label className="text-sm">
              <span className="block text-xs text-stone-500">Block keys (e.g. 1.1, 1.2, 3.4)</span>
              <input value={blocks} onChange={(e) => setBlocks(e.target.value)} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1" />
            </label>
          )}
          {kind === 'RANGE' && (
            <div className="flex gap-2 text-sm">
              <label className="min-w-0 flex-1">
                <span className="block text-xs text-stone-500">From block</span>
                <input value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1" />
              </label>
              <label className="min-w-0 flex-1">
                <span className="block text-xs text-stone-500">To block</span>
                <input value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1" />
              </label>
            </div>
          )}
          <label className="text-sm">
            <span className="block text-xs text-stone-500">Performance</span>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value as PerformanceStrategy | '')} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
              <option value="">
                {defaultWord} ({PERFORMANCE_STRATEGY_LABELS[config.strategy]})
              </option>
              {PERFORMANCE_STRATEGIES.map((s) => (
                <option key={s} value={s}>
                  {PERFORMANCE_STRATEGY_LABELS[s]}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-stone-500">{PERFORMANCE_STRATEGY_HELP[effective]}</span>
          </label>
          <label className="text-sm">
            <span className="block text-xs text-stone-500">Chunk size (natural boundaries come first)</span>
            <select value={size} onChange={(e) => setSize(Number(e.target.value))} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
              <option value={-1}>
                {defaultWord} ({sizeLabel(config.chunking)})
              </option>
              {CHUNK_SIZES.map((s, i) => (
                <option key={s.label} value={i}>
                  {s.label} ({s.chunking.minWords}–{s.chunking.maxWords} words)
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-xs text-stone-500">Continuity between chunks</span>
            <select value={context} onChange={(e) => setContext(Number(e.target.value))} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
              <option value={-1}>
                {defaultWord} ({contextLabel(config.context)})
              </option>
              {CONTEXTS.map((c, i) => (
                <option key={c.label} value={i}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <span className="block text-xs text-stone-500">Generate as</span>
            <select value={compare} onChange={(e) => setCompare(e.target.value as Compare)} className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
              <option value="none">One run</option>
              <option value="direction">A comparison of direction: plain / restrained / expressive</option>
              <option value="context">A comparison of continuity: no context / neighbouring text</option>
              <option value="size">A comparison of chunk size: {CHUNK_SIZES.map((s) => s.label.replace(/ s$/, '')).join(' / ')} s</option>
              <option value="profiles">A comparison of saved profiles (2–4)</option>
            </select>
          </label>
          {compare === 'direction' && (
            <label className="flex min-h-6 items-center gap-2 text-sm sm:self-end">
              <input type="checkbox" checked={overDirected} onChange={(e) => setOverDirected(e.target.checked)} /> Add the over-directed reference (D)
            </label>
          )}
          {compare === 'profiles' && (
            <fieldset className="min-w-0 text-sm sm:col-span-2" data-compare-profiles>
              <legend className="text-xs text-stone-500">Profiles to compare (2–4): each is heard as saved, the production profile with this project's overrides</legend>
              {candidates.map((c) => (
                <label key={c.id || 'production'} className="flex min-h-6 items-center gap-2">
                  <input type="checkbox" checked={picked.includes(c.id)} disabled={!picked.includes(c.id) && picked.length >= 4} onChange={(e) => setPicked((s) => (e.target.checked ? [...s, c.id] : s.filter((x) => x !== c.id)))} /> <span className="min-w-0 break-words">{c.label}</span>
                </label>
              ))}
              {candidates.length < 2 && (
                <p className="text-xs text-stone-500">
                  Only one profile can be chosen: make another in the <Link to="/voice-profiles" className="underline">voice profile library</Link>.
                </p>
              )}
            </fieldset>
          )}
        </div>
        <details className="mt-3">
          <summary className="inline-flex min-h-6 cursor-pointer items-center text-xs text-stone-600 underline">Voice settings for this run{isEmptyOverrides(runSettings) ? '' : ` (${describeOverrides(pruneOverrides(runSettings))})`}</summary>
          <div className="mt-2">
            <OverridesEditor base={config} value={runSettings} onChange={setRunSettings} settings={v.provider.settings} scope="RUN" fields={RUN_FIELDS} />
          </div>
        </details>
        <div className="mt-3 flex flex-wrap gap-2">
          <button disabled={p.plan.isPending || !ready} onClick={() => p.plan.mutate(undefined)} className={secondary}>
            Plan (nothing is generated)
          </button>
        </div>
        {p.plan.error && <p className="mt-2 text-sm text-red-700">{p.plan.error.message}</p>}
      </Section>

      {/* KI-975: the button first, then the pieces it would send: below them, it was far down a phone’s screen. */}
      {p.plans && (
        <Section title="Generate">
          <GenerateBox plans={p.plans} multi={!!compared} confirmed={p.confirmed} setConfirmed={p.setConfirmed} create={create} label={compared ? `Generate the comparison (${p.plans.length} runs)` : kind === 'AUDITION' ? 'Generate the audition' : 'Generate'} again={recordsAllAgain(kind, v)} />
        </Section>
      )}
      {p.plans && !compared && (
        <PlanView plan={p.plans[0]!.plan} settings={v.provider.settings} folded={opens.folded} />
      )}
      {p.plans && compared && (
        <Section title={`Plan — ${compared.name}, ${p.plans.length} variants`}>
          <VariantPlans plans={p.plans} />
        </Section>
      )}
      {opens.folded && (
        <details data-folded-experiment>
          <summary className={FOLD}>Compare ways to read the opening (an experiment, not needed)</summary>
          <div className="mt-2">{experiment}</div>
        </details>
      )}
    </div>
  );
}

interface RecordCardProps {
  project: ProjectDetailView;
  view: VoiceView;
  onQueued: (run: number) => void;
  onNames: () => void;
}

/**
 * The card on top of the page: the record card where the link asks for the whole recording (`record`), else the next
 * step. KI-975: a story that waits for its episode (its running order may still shorten it), or that its owner is asked
 * something about first, keeps the next step, which says so, whatever the link asks: a link followed too early must not
 * offer to pay for a recording made again later.
 * The ordinary way below stays, for an owner who goes ahead all the same.
 */
export function TopCard({ record, ...card }: RecordCardProps & { record: boolean }) {
  const step = useNextStep(card.project);
  const waits = card.project.kind === 'EPISODE_STORY' && (step?.tone !== 'TODO' || heldBackNote(step) !== null);
  return record && !waits ? <RecordCard {...card} /> : <NextStepCard project={card.project} />;
}

/**
 * KI-975: the one card a link to the whole recording opens with: what is sent, how long it is, what it costs, and one
 * button, asked once before it spends. Its plan is the free one "Plan" below makes (nothing is generated), read once
 * for the script, the voice and the names it belongs to (recordPlanKey). Where it cannot be read, or the voice has no
 * price yet, there is no button here, and the ordinary way stands below. The server checks the voice and the names
 * again when it is sent.
 * After a recording that failed, its Retry comes first: it records only what is missing, and this button all of it.
 */
export function RecordCard({ project: p, view: v, onQueued, onNames }: RecordCardProps) {
  const queryClient = useQueryClient();
  const plan = useQuery({
    queryKey: recordPlanKey(p.id, v),
    queryFn: async () => {
      const made = await api.voiceRunPlan(p.id, { scope: { kind: 'FULL' }, options: {} });
      // The plan brought the list of names up to date: the page shows how many are to decide.
      void queryClient.invalidateQueries({ queryKey: ['voice'] });
      return made;
    },
    staleTime: Infinity,
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const card = recordCard(p.kind, plan.isError ? null : (plan.data ?? null), v.pronunciations);
  const aside = recordAside(p);
  const { useAll } = namesHelp(v);
  const [decided, setDecided] = useState<string | null>(null);
  const record = useVoiceRequest(async () => {
    const { run } = await api.createVoiceRun(p.id, recordRequest(plan.data!));
    onQueued(run);
  });
  const off = !card.question || plan.isFetching || record.isPending || record.isSuccess;
  const readAgain = () => {
    record.reset();
    void plan.refetch();
  };
  const again = (label: string) => (
    <button type="button" disabled={plan.isFetching} onClick={readAgain} className={`${secondary} min-h-11`}>
      {plan.isFetching ? 'Reading…' : label}
    </button>
  );
  const frame = 'mt-3 space-y-3 rounded-lg border-2 border-sky-300 bg-sky-50 p-3';
  const main = `${button} min-h-11 bg-sky-700 text-white hover:bg-sky-600`;
  const cheaper = aside && (
    <div className="space-y-2 text-sm text-stone-700" data-record-aside>
      <p className="break-words">{aside.text}</p>
      <Link
        to={aside.action.to}
        className={aside.first ? `${main} inline-flex items-center` : 'inline-flex min-h-11 items-center underline'}
      >
        {aside.action.label}
      </Link>
    </div>
  );
  return (
    <section className={frame} aria-label={card.label} data-record-card>
      <div>
        <p className="text-xs font-semibold tracking-wide text-sky-800 uppercase">Next step</p>
        <h2 className="text-base font-semibold text-stone-900">{card.label}</h2>
      </div>
      {aside?.first && cheaper}
      <div>
        {aside?.first && <p className="text-sm text-stone-700">Or record all of it again:</p>}
        {card.facts && (
          <p className="text-sm break-words text-stone-900" data-record-facts>
            {card.facts.join(' · ')}
          </p>
        )}
        {plan.isPending && <p className="text-sm text-stone-600">Reading the price… nothing is recorded yet.</p>}
        {card.warning && <p className="mt-1 text-sm break-words text-amber-900">{card.warning}</p>}
      </div>
      {plan.isError ? (
        <div className="space-y-2">
          <p className="text-sm text-stone-800">
            The price could not be read. You can still record it the ordinary way below: Plan, then Generate.
          </p>
          <p className="text-xs break-words text-stone-600">{plan.error.message}</p>
          {again('Read the price again')}
        </div>
      ) : card.blocked ? (
        <div className="space-y-2">
          <p className="text-sm break-words text-red-800">{card.blocked}</p>
          {card.names.length > 0 && useAll && (
            <ul className="space-y-0.5 text-sm text-stone-800" data-suggested-names>
              {useAll.says.map((s) => (
                <li key={s.term} className="break-words">
                  <span className="font-medium">{s.term}</span>: {s.saying}
                </li>
              ))}
            </ul>
          )}
          {card.names.length > 0 ? (
            <div className="flex flex-wrap items-start gap-2">
              <button type="button" onClick={onNames} className={main}>
                Decide the names ↓
              </button>
              {useAll && <DecideAtOnce projectId={p.id} of={useAll} onDone={setDecided} />}
            </div>
          ) : (
            again('Check again')
          )}
        </div>
      ) : (
        <AskFirst question={card.question ?? ''} onYes={() => record.mutate(undefined)} off={off}>
          {(ask) => (
            <button
              type="button"
              disabled={off}
              onClick={ask}
              className={`${aside?.first ? `${secondary} min-h-11` : main} w-full sm:w-auto`}
              data-record-all
            >
              {record.isPending ? 'Starting…' : card.label}
            </button>
          )}
        </AskFirst>
      )}
      {decided && (
        <p className="text-sm break-words text-stone-700" role="status">
          {decided}
        </p>
      )}
      {record.error && (
        <div className="space-y-2">
          <p className="text-sm break-words text-red-700">{record.error.message}</p>
          {isConflict(record.error) && again('Read the price again')}
        </div>
      )}
      {!aside?.first && cheaper}
    </section>
  );
}

/**
 * The acceptance experiment in one job: the opening narrated seven ways,
 * each its own run and assembly, with the profile chosen above (so a new
 * voice can be auditioned the same way, and the winner saved from its
 * variant). Planned first; one confirmation for the total it would send and
 * cost.
 */
function AcceptanceExperiment({ view: v, projectId, onQueued, profileId, profileName, model }: { view: VoiceView; projectId: string; onQueued: (run: number) => void; profileId: string | undefined; profileName: string; model: string }) {
  const preset = VOICE_ACCEPTANCE_EXPERIMENT;
  const variants: VariantRequest[] = preset.variants.map(({ label, question, ...options }) => ({ label, question, options }));
  const p = usePlans(projectId, JSON.stringify({ preset: preset.name, script: v.script?.id ?? null, profileId }), preset.scope, variants, profileId);
  const create = useVoiceRequest(async () => {
    const r = await api.createVoiceExperiment(projectId, { scope: preset.scope, name: preset.name, ...experimentRequest(p.plans!), confirm: p.confirmed });
    onQueued(r.runs[0]!);
  });
  const opening = preset.scope.kind === 'AUDITION' ? preset.scope.seconds : null;
  return (
    <Section title={`${preset.name} — ${profileName} · ${model}`}>
      <p className="text-sm text-stone-600">
        The opening{opening ? ` (about ${opening} s)` : ''} narrated {variants.length} ways in one job with {profileName}, each its own run with its own assembled audio to hear whole: direction (A–D), neighbouring context (E against B) and chunk size (F and G against B). B is the house default. The variant you prefer can be saved as a voice profile from its card.
      </p>
      <ul className="mt-2 grid gap-1 text-xs text-stone-600 sm:grid-cols-2">
        {variants.map((x) => (
          <li key={x.label}>
            <span className="font-semibold text-stone-800">{x.label}</span> — {x.question}
          </li>
        ))}
      </ul>
      <button disabled={p.plan.isPending} onClick={() => p.plan.mutate(undefined)} className={`${secondary} mt-3`}>
        {p.plan.isPending ? 'Planning…' : 'Plan the acceptance experiment (nothing is generated)'}
      </button>
      {p.plan.error && <p className="mt-2 text-sm text-red-700">{p.plan.error.message}</p>}
      {p.plans && (
        <div className="mt-3 space-y-3">
          <VariantPlans plans={p.plans} />
          <GenerateBox plans={p.plans} multi confirmed={p.confirmed} setConfirmed={p.setConfirmed} create={create} label={`Generate the acceptance experiment (${p.plans.length} runs, one job)`} />
        </div>
      )}
    </Section>
  );
}

/**
 * The run tab with nothing on it: how to begin, or what comes first where the episode holds the recording back, as the
 * next step on top says it (KI-975).
 */
function NothingRecorded({ project, empty }: { project: ProjectDetailView; empty: string }) {
  const step = useNextStep(project);
  const text = project.kind !== 'FILM' && step && heldBackNote(step) ? `Nothing is recorded yet. ${step.text}` : empty;
  return <p className="text-sm text-stone-500">{text}</p>;
}

/**
 * What generating the plans would send and cost, and the confirmation: always for a comparison, above the threshold for
 * one run. `again`: all of it is recorded already (recordsAllAgain).
 */
function GenerateBox({ plans, multi, confirmed, setConfirmed, create, label, again = null }: { again?: string | null; plans: VariantPlan[]; multi: boolean; confirmed: boolean; setConfirmed: (on: boolean) => void; create: { isPending: boolean; error: Error | null; mutate: (arg: undefined) => void }; label: string }) {
  const blocked = [...new Set(plans.map((x) => x.plan.blocked).filter((x): x is string => !!x))];
  const total = plansEstimate(plans.map((x) => x.plan));
  const first = plans[0]!.plan;
  const needs = multi || first.estimate.needsConfirmation;
  const profiles = [...new Set(plans.map((x) => `${x.plan.profile.name} v${x.plan.profile.version}`))];
  if (blocked.length) return <p className="text-sm text-red-800">{blocked.join('; ')}</p>;
  return (
    <div className="space-y-2">
      {again && (
        <p className="text-sm break-words text-amber-900" data-recorded-again>
          {again}
        </p>
      )}
      <p className="text-sm text-stone-600">
        {multi ? `${plans.length} runs in one job` : 'One run'} of {first.description.toLowerCase()} with {profiles.length === 1 ? `${profiles[0]} (${first.profile.provider} ${first.profile.modelId})` : `${profiles.length} saved profiles`}: {total.takes} takes, about {total.characters.toLocaleString()} characters, {costWords(total)}.
      </p>
      {needs && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>
            I confirm {multi ? `all ${plans.length} runs (each variant is generated in full)` : 'this generation'}: {total.characters.toLocaleString()} characters, {costWords(total)}.
          </span>
        </label>
      )}
      <button disabled={create.isPending || (needs && !confirmed)} onClick={() => create.mutate(undefined)} className={`${button} bg-stone-900 text-white hover:bg-stone-800`}>
        {label}
      </button>
      {create.error && <p className="text-sm text-red-700">{create.error.message}</p>}
    </div>
  );
}

const lengthRange = (chunks: readonly VoicePlanChunkView[]) => {
  const secs = chunks.map((c) => c.estimatedSec);
  const outside = secs.filter(outsideNatural).length;
  return secs.length ? `≈${Math.min(...secs).toFixed(0)}–${Math.max(...secs).toFixed(0)} s each${outside ? `, ${outside} outside ${CHUNK_SECONDS.natural.min}–${CHUNK_SECONDS.natural.max} s` : ''}` : '—';
};

function VariantPlans({ plans }: { plans: VariantPlan[] }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {plans.map(({ label, question, plan }) => (
        <div key={label} className="min-w-0 rounded-md border border-stone-200 p-2 text-xs" data-variant={label}>
          <p className="font-semibold text-stone-900">{label}</p>
          {question && <p className="text-stone-500">{question}</p>}
          <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5">
            <Stat label="Voice" value={`${plan.profile.name} v${plan.profile.version}${plan.configuration.mode === 'EXPLICIT' ? ' (as saved)' : ''}`} />
            <Stat label="Performance" value={PERFORMANCE_STRATEGY_LABELS[plan.strategy]} />
            <Stat label="Chunk size" value={sizeLabel(plan.chunking)} />
            <Stat label="Context" value={contextLabel(plan.context)} />
            <Stat label="Chunks" value={`${plan.estimate.chunks} · ${lengthRange(plan.chunks)}`} />
            <Stat label="Planned length" value={`~${clock(plan.estimate.plannedSec * 1000)}`} />
            <Stat label="Characters" value={plan.estimate.characters.toLocaleString()} />
            <Stat label="Cost" value={plan.estimate.estimatedCostUsd !== null ? `${withLocal(formatUsd(plan.estimate.estimatedCostUsd), plan.estimate.estimatedCostUsd)} (${plan.estimate.costBasis.toLowerCase()})` : 'unpriced'} />
          </dl>
          {plan.blocked && <p className="mt-1 text-red-800">{plan.blocked}</p>}
          <details className="mt-1">
            <summary className="inline-flex min-h-6 cursor-pointer items-center text-stone-600 underline">The {plan.chunks.length} chunks</summary>
            <PlanChunks chunks={plan.chunks} />
          </details>
        </div>
      ))}
    </div>
  );
}

function PlanChunks({ chunks }: { chunks: VoicePlanChunkView[] }) {
  return (
    <ol className="mt-2 space-y-2">
      {chunks.map((ch) => (
        <li key={ch.index} className="rounded-md border border-stone-200 p-2 text-xs" data-plan-chunk={ch.index + 1}>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-stone-500">
            <span>
              #{ch.index + 1} · {ch.sectionKey} · blocks {ch.blockKeys.join(', ')}
            </span>
            <span>{ch.words} words</span>
            <Length sec={ch.estimatedSec} prefix="≈" />
            <span>{ch.characters} chars</span>
            <span>ends at {CHUNK_BOUNDARY_LABELS[ch.boundary]}</span>
            {!ch.checksPassed && <span className="text-red-700">✗ checks</span>}
          </p>
          <NumberedText text={ch.text} className="mt-1 text-stone-900" />
          {ch.performanceText !== ch.text && <p className="mt-1 font-mono break-words whitespace-pre-wrap text-stone-600">Sent: {ch.performanceText}</p>}
        </li>
      ))}
    </ol>
  );
}

interface PlanViewProps {
  plan: VoicePlanView;
  settings: readonly VoiceSettingDescriptor[];
  /** Its pieces wait behind one line (KI-975). */
  folded: boolean;
}

function PlanView({ plan, settings, folded }: PlanViewProps) {
  const c = plan.coverage;
  const covered: [boolean, string][] = [
    [c.dramaticOpening, 'the opening'],
    [c.explanatory, 'an explanatory passage'],
    [c.rhetoricalQuestion, 'a rhetorical question'],
    [c.number, 'a number or date'],
    [c.nameOrPlace, 'a name or place'],
    [c.performanceMoment, 'a performance moment'],
  ];
  const cfg = plan.configuration;
  const pieces = (
    <>
      <p className="mt-2 text-xs text-stone-500">Seconds are planned from spoken words at the narration rate and the chunk's pace; the audio's own length replaces them. Sentence numbers are what “Regenerate with…” directions address.</p>
      <PlanChunks chunks={plan.chunks} />
    </>
  );
  return (
    <Section title={`Plan — ${plan.description}`}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <Stat label="Chunks" value={String(plan.estimate.chunks)} />
        <Stat label="Chunk length (planned)" value={lengthRange(plan.chunks)} />
        <Stat label="Chunk size" value={sizeLabel(plan.chunking)} />
        <Stat label="Context" value={contextLabel(plan.context)} />
        <Stat label="Words" value={plan.estimate.words.toLocaleString()} />
        <Stat label="Characters sent" value={plan.estimate.characters.toLocaleString()} />
        <Stat label="Estimated cost" value={plan.estimate.estimatedCostUsd !== null ? `${withLocal(formatUsd(plan.estimate.estimatedCostUsd), plan.estimate.estimatedCostUsd)} (${plan.estimate.costBasis.toLowerCase()})` : 'unpriced'} />
        <Stat label="Planned length" value={`~${clock(plan.estimate.plannedSec * 1000)} (estimate)`} />
        <Stat label="Voice" value={`${plan.profile.name} v${plan.profile.version} · ${plan.profile.modelId} · ${SELECTION_MODE_LABELS[cfg.mode]}`} />
        <Stat label="Performance" value={PERFORMANCE_STRATEGY_LABELS[plan.strategy]} />
        <Stat label="Pronunciations to check" value={plan.unresolvedPronunciations.length ? plan.unresolvedPronunciations.join(', ') : 'none'} />
      </dl>
      <p className="mt-2 text-xs text-stone-500">{plan.estimate.costNote}</p>
      <p className="mt-2 text-xs text-stone-600">
        Covers: {covered.map(([ok, label]) => `${ok ? '✓' : '✗'} ${label}`).join(' · ')}
      </p>
      <details className="mt-2" data-plan-configuration>
        <summary className="inline-flex min-h-6 cursor-pointer items-center text-xs text-stone-600 underline">Configuration</summary>
        <p className="mt-2 text-xs text-stone-600">
          Project overrides: {describeOverrides(cfg.projectOverrides)}; this run's own: {describeOverrides(cfg.runOptions)}. Generated at the project's choice revision {cfg.selectionRevision}; a change of the production profile or its overrides before then asks to plan again.
        </p>
        <div className="mt-2">
          <ConfigTable config={cfg.effective} provenance={cfg.provenance} settings={settings} ignored={cfg.ignored} />
        </div>
      </details>
      {folded ? (
        <details className="mt-1" data-plan-pieces>
          <summary className={FOLD}>The {plan.chunks.length} pieces it is recorded in</summary>
          {pieces}
        </details>
      ) : (
        pieces
      )}
    </Section>
  );
}

interface PronunciationTabProps {
  view: VoiceView;
  projectId: string;
  items: VoicePronunciationView[];
}

function PronunciationTab({ view: v, projectId, items }: PronunciationTabProps) {
  if (!items.length) return <p className="text-sm text-stone-500">No term in the narration planned so far needs a pronunciation decision (the list fills in as runs are planned).</p>;
  const withdrawn = items.filter((x) => x.withdrawn);
  return (
    <div className="space-y-2">
      <p className="text-xs text-stone-500">
        Names, places, foreign words and abbreviations in the narration. Say for each one that the voice may read it as it
        is written, or write how it sounds. The script keeps its spelling. The whole narration is recorded only once no
        name says “{PRONUNCIATION_STATUS_LABELS.PENDING}” or “{PRONUNCIATION_STATUS_LABELS.FLAGGED}”.
      </p>
      <NamesHelpCard view={v} projectId={projectId} />
      {items
        .filter((x) => !x.withdrawn)
        .map((x) => (
          // Read again after a decision: the row starts from what is now stored.
          <PronunciationRow key={`${x.id}:${x.updatedAt}`} view={v} item={x} />
        ))}
      {withdrawn.length > 0 && (
        <Section title={`No longer detected (${withdrawn.length})`}>
          <p className="text-xs text-stone-500">Terms the detector no longer finds in the approved script. Never decided, they no longer block the narration; nothing was deleted.</p>
          <ul className="mt-1 space-y-1 text-sm">
            {withdrawn.map((x) => (
              <li key={x.id} data-withdrawn={x.term}>
                <span className="font-medium text-stone-700">{x.term}</span> <span className="text-xs text-stone-500">— no longer detected: replaced by {x.withdrawn}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/** One tap that decides several names (KI-993): it says how many, and what it did is said where it stood. */
function DecideAtOnce(o: { projectId: string; of: NamesAtOnce; onDone: (did: string) => void }) {
  const { projectId, of, onDone } = o;
  const decide = useVoiceRequest(
    () => api.approveNames(projectId, { names: of.names }),
    (done) => onDone(approvedText(done)),
  );
  return (
    <div>
      <button
        type="button"
        disabled={decide.isPending}
        onClick={() => decide.mutate(undefined)}
        className={`${secondary} min-h-11`}
        data-decide-names={of.names.length}
      >
        {decide.isPending ? 'Saving…' : of.label}
      </button>
      {decide.error && <p className="mt-1 text-xs break-words text-red-700">{decide.error.message}</p>}
    </div>
  );
}

/**
 * KI-993: on top of the names, while some are open: the one tap that asks how they are said, with its price on it, and
 * the taps that decide several at once. Every name can always be decided by hand below, whatever happens here.
 */
function NamesHelpCard({ view: v, projectId }: { view: VoiceView; projectId: string }) {
  const help = namesHelp(v);
  const [did, setDid] = useState<string | null>(null);
  const suggest = useVoiceRequest(
    () => api.suggestNames(projectId),
    (r) => setDid(suggestedText(r)),
  );
  // Said only while there is still something to ask for: what became of this page's own request does not matter once
  // the names are asked about elsewhere, or decided.
  const failed = suggest.error && help.ask ? suggestError(suggest.error) : null;
  const says = failed ?? help.status;
  if (!help.ask && !says && !help.useAll && !help.asWritten && !did) return null;
  return (
    <div className="space-y-2 rounded-lg border border-sky-200 bg-sky-50 p-3" data-names-help>
      {(help.ask || suggest.isPending) && (
        <div className="space-y-1">
          <button
            type="button"
            disabled={suggest.isPending}
            onClick={() => {
              setDid(null);
              suggest.mutate(undefined);
            }}
            className={`${button} min-h-11 w-full bg-sky-700 text-white hover:bg-sky-600 sm:w-auto`}
            data-suggest-names
          >
            {suggest.isPending || !help.ask ? 'Asking…' : help.ask.label}
          </button>
          {help.ask && <p className="text-xs text-stone-600">{help.ask.note}</p>}
        </div>
      )}
      {(says || did) && (
        <p
          className={`text-sm break-words ${failed || v.names?.failed ? 'text-amber-900' : 'text-stone-800'}`}
          role="status"
        >
          {[did, says].filter(Boolean).join(' ')}
        </p>
      )}
      {(help.useAll || help.asWritten) && (
        <div className="flex flex-wrap items-start gap-2">
          {help.useAll && <DecideAtOnce projectId={projectId} of={help.useAll} onDone={setDid} />}
          {help.asWritten && <DecideAtOnce projectId={projectId} of={help.asWritten} onDone={setDid} />}
        </div>
      )}
    </div>
  );
}

/**
 * A name shows the plain way first (KI-993): the voice's own reading, or how it sounds in the owner's own letters, and
 * Save. The sound alphabets, and a name heard wrong, are one tap further (MoreWays).
 */
function PronunciationRow({ view: v, item: x }: { view: VoiceView; item: VoicePronunciationView }) {
  const [text, setText] = useState(plainStart(x));
  const save = useVoiceRequest((input: UpdatePronunciationInput) => api.updatePronunciation(x.id, input));
  const plain = plainSaying(x, text);
  const proposal = x.status !== 'APPROVED' ? (x.proposal ?? null) : null;
  const notNeeded = notNeededText(x);
  const tones: Record<PronunciationStatus, string> = {
    APPROVED: 'bg-emerald-100 text-emerald-800',
    FLAGGED: 'bg-red-100 text-red-800',
    PENDING: 'bg-amber-100 text-amber-900',
  };
  return (
    <div className="rounded-lg border border-stone-200 bg-white p-3" data-pronunciation={x.term}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium break-words text-stone-900">{x.term}</span>
        <span className="text-xs text-stone-500">{PRONUNCIATION_TERM_KIND_LABELS[x.kind]}</span>
        <span className={`${pill} ${notNeeded ? 'bg-stone-100 text-stone-700' : tones[x.status]}`}>
          {notNeeded ? 'Not needed now' : PRONUNCIATION_STATUS_LABELS[x.status]}
        </span>
      </div>
      {x.hint && <p className="mt-1 text-xs text-stone-500">{x.hint}</p>}
      {notNeeded && (
        <p className="mt-1 text-sm break-words text-stone-700" data-not-needed>
          {notNeeded}
        </p>
      )}
      {proposal && <ProposalCard term={x.term} id={x.id} proposal={proposal} />}
      {proposal && <p className="mt-3 text-xs font-medium text-stone-600">{PRONUNCIATION_PROPOSAL_WORDS.own}</p>}
      <p className={`${proposal ? 'mt-1' : 'mt-2'} text-sm break-words text-stone-700`} data-plain-saying>
        <span className="text-stone-500">{plain.input ? 'Save decides:' : 'Decided:'}</span> {plain.says}
      </p>
      <form
        className="mt-1 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (plain.input && !save.isPending) save.mutate(plain.input);
        }}
      >
        <label className="flex min-w-0 flex-1 items-center gap-2 text-sm text-stone-700">
          <span className="whitespace-nowrap">Say it like</span>
          <input
            value={text}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
            placeholder="HAR-lem"
            className={`w-full min-w-0 flex-1 ${NAME_FIELD}`}
            aria-label={`Say ${x.term} like`}
          />
        </label>
        <button type="submit" disabled={!plain.input || save.isPending} className={`${secondary} min-h-11`}>
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
      </form>
      {save.error && <p className="mt-1 text-xs text-red-700">{save.error.message}</p>}
      <MoreWays item={x} />
      <OldReadings view={v} term={x.term} />
    </div>
  );
}

// Phone first: every control of a name is at least 44 px tall to tap.
const NAME_FIELD = 'min-h-11 rounded-md border border-stone-300 px-2 py-1 text-sm';

/** Everything a name can be given: a respelling, IPA or Arpabet, and whether it is decided or was heard wrong. */
function MoreWays({ item: x }: { item: VoicePronunciationView }) {
  const [method, setMethod] = useState<PronunciationMethod>(x.method);
  const [value, setValue] = useState(x.pronunciation ?? '');
  const [status, setStatus] = useState<PronunciationStatus>(x.status);
  const pronunciation = method === 'DEFAULT' ? null : value;
  const save = useVoiceRequest(() => api.updatePronunciation(x.id, { method, pronunciation, status }));
  const dirty = method !== x.method || (x.pronunciation ?? '') !== value || status !== x.status;
  const field = NAME_FIELD;
  // Open where the name is said by sound letters already, which the plain box cannot show.
  return (
    <details open={x.method === 'IPA' || x.method === 'CMU'} data-more-ways>
      <summary className={FOLD}>More ways to say it</summary>
      <div className="flex flex-wrap items-center gap-2">
        <select value={method} onChange={(e) => setMethod(e.target.value as PronunciationMethod)} className={`max-w-full min-w-0 ${field}`} aria-label={`How ${x.term} is said`}>
          {PRONUNCIATION_METHODS.map((m) => (
            <option key={m} value={m}>
              {PRONUNCIATION_METHOD_LABELS[m]}
            </option>
          ))}
        </select>
        {method !== 'DEFAULT' && (
          <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={method === 'ALIAS' ? 'Tessel' : method === 'IPA' ? 'ˈɦaːrlɛm' : 'HH AA1 R L EH0 M'} className={`min-w-0 flex-1 font-mono ${field}`} aria-label={`Pronunciation of ${x.term}`} />
        )}
        <select value={status} onChange={(e) => setStatus(e.target.value as PronunciationStatus)} className={field} aria-label={`Status of ${x.term}`}>
          {PRONUNCIATION_STATUSES.map((st) => (
            <option key={st} value={st}>
              {PRONUNCIATION_STATUS_LABELS[st]}
            </option>
          ))}
        </select>
        <button disabled={!dirty || save.isPending} onClick={() => save.mutate(undefined)} className={`${secondary} min-h-11`}>
          Save
        </button>
      </div>
      {save.error && <p className="mt-1 text-xs text-red-700">{save.error.message}</p>}
    </details>
  );
}

/**
 * What the pronunciation pass proposed for a name it left (KI-370): how it would be said, how sure the pass was in
 * plain words, its reason, and one tap that decides the name that way through the same route as Save.
 */
function ProposalCard({ id, term, proposal: p }: { id: string; term: string; proposal: PronunciationProposalView }) {
  const use = useVoiceRequest(() => api.updatePronunciation(id, { method: p.method, pronunciation: p.method === 'DEFAULT' ? null : p.pronunciation, status: 'APPROVED' }));
  const W = PRONUNCIATION_PROPOSAL_WORDS;
  return (
    <div className="mt-2 space-y-2 rounded-md bg-sky-50 px-3 py-2.5 ring-1 ring-sky-200" data-proposal={p.method}>
      <div className="space-y-0.5">
        <p className="text-xs font-medium text-sky-900">
          {W.title} · <span data-sureness>{p.sureness}</span>
        </p>
        <p className="text-sm font-medium break-words text-stone-900" data-saying>
          {p.saying}
        </p>
        {p.note && <p className="text-xs break-words text-stone-600">{p.note}</p>}
      </div>
      <button disabled={use.isPending} onClick={() => use.mutate(undefined)} className={`${button} min-h-11 w-full bg-stone-900 text-white hover:bg-stone-800 sm:w-auto`} aria-label={`${W.use} for ${term}`} data-use-proposal>
        {use.isPending ? W.using : W.use}
      </button>
      {use.error && <p className="text-xs text-red-700">{use.error.message}</p>}
    </div>
  );
}

// ── The production profile ───────────────────────────────────────────────────

const PROJECT_FIELDS: OverrideField[] = ['strategy', 'chunking', 'context', 'numberStyle', 'rules', 'settings'];

function ProductionTab({ view: v, projectId }: { view: VoiceView; projectId: string }) {
  const p = v.production;
  return (
    <div className="space-y-4">
      <ProductionCard view={v} />
      <ChooseProduction key={`${p.revision}:${p.profile?.id ?? ''}`} view={v} projectId={projectId} />
    </div>
  );
}

/** What a new run of the master language narrates with now: the version, how it is chosen, and the effective configuration with where each setting came from. */
function ProductionCard({ view: v }: { view: VoiceView }) {
  const p = v.production;
  return (
    <Section title={`Production profile — ${productionName(p) ?? 'none yet'}`}>
      <div className="flex flex-wrap items-center gap-2 text-sm" data-production-mode={p.mode}>
        <span className="text-stone-800">{productionMode(p)}</span>
        {p.family?.isDefault && p.mode !== 'DEFAULT' && <span className={`${pill} bg-emerald-100 text-emerald-800`}>library default</span>}
        {p.family?.archived && <span className={`${pill} bg-stone-200 text-stone-700`}>archived</span>}
        {p.family && (
          <Link to={`/voice-profiles/${p.family.id}`} className={link}>
            Edit this profile
          </Link>
        )}
        <Link to="/voice-profiles" className={link}>
          All voice profiles
        </Link>
      </div>
      {p.problem && <p className="mt-2 rounded-md bg-red-50 p-2 text-sm text-red-800">{p.problem}</p>}
      {p.notices.map((n) => (
        <p key={n} className="mt-2 text-sm text-amber-900">
          {n}
        </p>
      ))}
      <p className="mt-2 text-xs text-stone-500">
        What a new run of {p.language} narrates with: the saved profile's version, with this project's overrides over it ({describeOverrides(p.overrides)}). Runs already made keep what they were made with.
        {p.updatedAt ? ` Chosen ${formatDate(p.updatedAt)}${p.updatedBy ? ` by ${p.updatedBy}` : ''}.` : ''}
      </p>
      {p.effective && (
        <div className="mt-2">
          <ConfigTable config={p.effective} provenance={p.provenance} settings={v.provider.settings} ignored={p.ignored} />
        </div>
      )}
    </Section>
  );
}

/**
 * Choose the production profile — a saved profile following its current
 * version or pinned to one, or none of the project's own: its channel's
 * voice (in a channel), else the library default — and the project's
 * overrides. Following the channel saves no profile of the project's, so a
 * change of the channel's voice reaches the project. Saved at the revision
 * shown: a change made in another tab since is refused, and the form stays
 * as it was until Reload reads the project's choice again. Editing the
 * profile itself is the library's.
 */
function ChooseProduction({ view: v, projectId }: { view: VoiceView; projectId: string }) {
  const p = v.production;
  const queryClient = useQueryClient();
  // The project's own choice (FOLLOW, PIN); the channel's voice and the library default are no choice of the project's.
  const own = p.mode === 'FOLLOW' || p.mode === 'PIN';
  const [familyId, setFamilyId] = useState(own ? (p.family?.id ?? '') : '');
  const [pin, setPin] = useState(p.mode === 'PIN');
  const [versionId, setVersionId] = useState(p.mode === 'PIN' ? (p.profile?.id ?? '') : '');
  const [overrides, setOverrides] = useState<EditedOverrides>(p.overrides);
  // The production family stays choosable when this list leaves it out: archived, or not usable now (the problem above says why).
  const families = [
    ...v.library.map((f) => ({ id: f.id, name: f.name, current: f.current })),
    ...(p.family && !v.library.some((f) => f.id === p.family!.id) ? [{ id: p.family.id, name: `${p.family.name}${p.family.archived ? ' (archived)' : p.problem ? ' (not usable now)' : ''}`, current: p.mode === 'FOLLOW' ? p.profile : null }] : []),
  ];
  const history = useQuery({ queryKey: ['voice-profile', familyId], queryFn: () => api.voiceProfile(familyId), enabled: !!familyId && pin });
  const family = families.find((f) => f.id === familyId) ?? null;
  const libraryDefault = v.library.find((f) => f.isDefault) ?? null;
  // No voice of the project's own: the channel's voice (its current version), else — where the channel allows it — the library default.
  const channelFamily = p.channel?.family ? (v.library.find((f) => f.id === p.channel!.family!.id)?.current ?? (p.mode === 'CHANNEL' ? p.profile : null)) : null;
  const followed = p.channel?.family ? channelFamily : p.channel?.requireExplicit ? null : (libraryDefault?.current ?? (p.mode === 'DEFAULT' ? p.profile : null));
  const version: VoiceProfileView | null = familyId ? (pin ? (history.data?.history.find((x) => x.id === versionId) ?? (versionId === p.profile?.id ? p.profile : null)) : (family?.current ?? null)) : followed;
  const base = version ? versionEffective(version) : null;
  const next = { familyId: familyId || null, versionId: familyId && pin ? versionId || null : null };
  const unchanged = next.familyId === (own ? (p.family?.id ?? null) : null) && next.versionId === (p.mode === 'PIN' ? (p.profile?.id ?? null) : null) && sameOverrides(overrides, p.overrides);
  const problems = overrideProblems(overrides, v.provider.settings, 'PROJECT');
  const reload = () => {
    for (const key of ['voice', 'voice-profiles', 'voice-profile']) void queryClient.invalidateQueries({ queryKey: [key] });
  };
  // Read again on success only: a refusal keeps what the editor set, beside the reason.
  const save = useMutation<VoiceProductionView, Error, void>({ mutationFn: () => api.setVoiceSelection(projectId, { ...next, overrides: pruneOverrides(overrides), revision: p.revision }), onSuccess: reload });
  return (
    <Section title="Choose the production profile">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block min-w-0 text-sm">
          <span className="block text-xs text-stone-500">Saved profile</span>
          <select
            value={familyId}
            onChange={(e) => {
              setFamilyId(e.target.value);
              setVersionId('');
            }}
            aria-label="Production profile"
            className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1"
          >
            <option value="">{noOwnVoiceLabel(p.channel, libraryDefault?.current ? { name: libraryDefault.name, version: libraryDefault.current.version } : null)}</option>
            {families.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
                {f.current ? ` (v${f.current.version})` : ''}
              </option>
            ))}
          </select>
          <span className="mt-1 block text-xs text-stone-500">Profiles of this provider and language; make or edit them in the <Link to="/voice-profiles" className="underline">library</Link>.</span>
        </label>
        {familyId && (
          <fieldset className="min-w-0 text-sm">
            <legend className="text-xs text-stone-500">Version</legend>
            <label className="flex min-h-6 items-center gap-2">
              <input type="radio" name="production-version" checked={!pin} onChange={() => setPin(false)} /> Follow the current version{family?.current ? ` (now v${family.current.version})` : ''}
            </label>
            <label className="flex min-h-6 items-center gap-2">
              <input type="radio" name="production-version" checked={pin} onChange={() => setPin(true)} /> Pin a version
            </label>
            {pin && (
              <select value={versionId} onChange={(e) => setVersionId(e.target.value)} aria-label="Pinned version" className="mt-1 w-full rounded-md border border-stone-300 px-2 py-1">
                <option value="">{history.isPending ? 'Loading versions…' : 'Choose a version'}</option>
                {(history.data?.history ?? []).map((x) => (
                  <option key={x.id} value={x.id}>
                    v{x.version}
                    {x.current ? ' (current)' : ''} — {PERFORMANCE_STRATEGY_LABELS[x.config.strategy]}, {x.modelId}
                  </option>
                ))}
              </select>
            )}
          </fieldset>
        )}
      </div>
      <h3 className="mt-4 text-sm font-medium text-stone-800">Project overrides</h3>
      <p className="text-xs text-stone-500">Overrides apply to this project's new runs only; the saved profile is unchanged.</p>
      <div className="mt-2">
        {base ? (
          <OverridesEditor base={base} value={overrides} onChange={setOverrides} settings={v.provider.settings} scope="PROJECT" fields={PROJECT_FIELDS} />
        ) : (
          <p className="text-xs text-stone-500">
            {familyId && pin
              ? 'Choose the version to pin.'
              : !familyId && p.channel && !p.channel.family && p.channel.requireExplicit
                ? `${p.channel.name} has no voice yet: set the channel's voice, or choose a saved profile for this project.`
                : 'There is no profile to override yet: the house profile is made at the first plan.'}
          </p>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button disabled={save.isPending || unchanged || !!problems.length || (!!familyId && pin && !versionId)} onClick={() => save.mutate()} className={`${button} bg-stone-900 text-white hover:bg-stone-800`}>
          Save the production profile
        </button>
        <span className="text-xs text-stone-500">revision {p.revision}</span>
      </div>
      {save.error && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-red-700">
          <span>{save.error.message}</span>
          {isConflict(save.error) && (
            <button onClick={reload} className={secondary}>
              Reload
            </button>
          )}
        </div>
      )}
    </Section>
  );
}
