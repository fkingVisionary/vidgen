import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  EPISODE_ESCALATED,
  EPISODE_RESUMED,
  EpisodeSettings,
  JUDGE_GATE_LABELS,
  STAGE_LABELS,
  STATUS_DEFINITIONS,
  TransitionError,
  microsToUsd,
  packSelectionLimits,
  selectionProblem,
  statusIndex,
  takesToHearText,
  usdToMicros,
  type ApprovalGate,
  type AutonomyLevel,
  type AutopilotAction,
  type AutopilotStateView,
  type ChannelFormat,
  type EpisodeCandidateStatus,
  type EpisodeStatus,
  type JudgeFix,
  type JudgeGate,
  type ProjectKind,
  type ProjectStatus,
} from '@docengine/core';
import type { AnimationService } from '@docengine/animation';
import { APPROVED_WHOLE_BOARD, atTheirBoard, type Channel, type Database, type Judgement, type Prisma, type Project } from '@docengine/database';
import { DomainError, EVENT, silentLogger, type Logger, type ProjectService } from '@docengine/pipeline';
import type { StoryboardService } from '@docengine/storyboard';
import { ACCOUNT_BLOCK, FREE_PLAN_BLOCK, familyCurrent, type VoiceService } from '@docengine/voice';
import { loadGateArtifact, type GateArtifact } from './artifacts.ts';
import { ChannelConfigError, resolveChannelConfig } from '@docengine/channel';
import { ANIMATION_CAP_NAMES, SEND_BACK_LIMITS, VIDEO_CAP_NAMES, budgetCheck, factCheckEstimateUsd, packagingEstimateUsd, projectCaps, renderMaxCostUsd, researchEstimateUsd, sendBackAllowed, spentUsd, stepEstimateUsd, type JobStep, type PaidStep, type ProjectCaps } from './budget.ts';
import { shownMean, type CommissionRecord } from './commissioning.ts';
import { EpisodeBudgetUnreadableError, FRAME_RESERVE_USD, grantsFor } from './episodes/budget.ts';
import { MEMBER_ESCALATED } from './episodes/steps/common.ts';
import { approvedByPeople } from './episodes/director-ctx.ts';
import { belowFloor, runtimeFloorSec } from './episodes/runtime.ts';
import { JudgeUnavailableError, commissionRecordFor, type Judge, type JudgeOptions } from './judge.ts';
import { PRONUNCIATION_ESTIMATE_USD, type PronunciationPassOptions, type PronunciationPassResult } from './pronunciation.ts';
import { renderDecision, type GateFacts } from './verdict.ts';

/**
 * The L1 autopilot (STUDIO_PLAN §3–§4). For a project whose channel is at
 * L1, each time the project settles (a job finished, a person decided, a
 * nudge) it looks at where the project stands and does the one thing a
 * person would do next:
 *
 * - at a stage gate other than the two human ones, it has the Judge score
 *   the artifact under review and acts on the verdict: PASS → the gate's
 *   approval, recorded as "judge" with the judgement's summary as notes;
 *   SEND_BACK → the stage's own revision path with the fixes as the brief
 *   (a script that lacks only the fact checker's verdict: a fact check of
 *   it as it stands), at most SEND_BACK_LIMITS per gate per cycle, then it
 *   escalates. A finished render is the exception: it is never rendered
 *   again on its own, so what the Judge found in it goes to the person,
 *   shot by shot (render-faults);
 *   ESCALATE → nothing, the Judge's reasons on the activity log for the
 *   person;
 * - after an approval, it starts the next stage: story mining, the script,
 *   the whole-script narration with the channel's voice profile (takes that
 *   pass voice QA approved, failing chunks regenerated once), the full
 *   storyboard and the animated render (within the per-video budget);
 * - it never decides Gate 1 (the research dossier, until the Ideas agent
 *   exists) or Gate 2 (the finished render; no publishing exists yet).
 *
 * Before every paid step it checks spent-so-far (the ledger) + the step's
 * estimate against the per-video cap (the channel's when its profile sets
 * one, never above STUDIO_MAX_VIDEO_COST_USD), and escalates instead; a
 * render is given at most the per-render cap (likewise bounded by
 * ANIMATION_MAX_COST_USD). With the kill
 * switch off (AUTOPILOT_ENABLED=false) the Judge only advises: judgements
 * are recorded and shown (every finished render's included), nothing is
 * approved, sent back or started. Every
 * action is one log line and one AUTOPILOT_ACTION event.
 *
 * One advancer per project (docs/design/ANTHOLOGY_EPISODES.md §1.8): advance() claims the project's lease
 * (projects.autopilot_lease_owner / _until, 600 s, renewed before each step, released when it is done), so two
 * processes never make the same Judge call, record two approvals or write two escalations. A process that cannot
 * claim it marks the lease and returns at once; the holder sees the mark when it renews or releases, and looks again
 * before it lets go, so what the other process was nudged about is not lost. At the bound of looks, a mark that is
 * still pending is not dropped: the autopilot looks at the project once more a few seconds later (MARKED_AGAIN_MS).
 *
 * The members of an anthology episode (§1.5, §1.6, §6.4) follow the same phases with their own rules, each guarded by
 * the project's kind (a single film's behaviour is unchanged):
 * - a story (EPISODE_STORY): its research is decided at the COMMISSION gate, by the Judge (PASS: the research
 *   approval; MORE_RESEARCH: one further round with the decision's brief; REJECT: the project is archived). It holds —
 *   a planned wait, nothing escalated — at SCRIPT_APPROVED until its episode narrates (and while it is a standby), at
 *   VOICE_COMPLETE until the episode's measured runtime is checked, and before its render while another story of the
 *   episode renders. An approved architecture or script under the format's floor starts nothing: the Director
 *   replaces the story. A render the Judge passes is the story's segment: no packaging, no Gate 2;
 * - the frame (EPISODE_FRAME): script, narration, then the Director takes over at VOICE_COMPLETE;
 * - both: names are decided by the pronunciation pass before the narration (§6.6), the budget is the episode's cap
 *   for the project plus the Director's grants (§11.2), and an archived project is left alone.
 * What the holds read is the episode's and the candidate's rows as they are now, never anything remembered.
 */

export const JUDGE_ACTOR = 'judge';
export const AUTOPILOT_ACTOR = 'autopilot';

export interface AutopilotConfig {
  /** AUTOPILOT_ENABLED: false, the Judge only advises. */
  enabled: boolean;
  /** Explicit opt-in on a dedicated customer worker. Never grants access without a running order. */
  nativeOrders?: boolean;
  /** STUDIO_MAX_VIDEO_COST_USD: the platform's ceiling per video (a channel's profile may set a lower cap). */
  capUsd: number;
  /** ANIMATION_MAX_COST_USD: the platform's ceiling per render (a channel's profile may set a lower cap). */
  animationCeilingUsd: number;
}

export interface AutopilotDeps {
  db: Database;
  projects: ProjectService;
  judge: Judge;
  voice: VoiceService;
  storyboards: StoryboardService;
  animation: AnimationService;
  /** Packages a render the Judge passed (titles, description, thumbnail) before the person sees it. */
  packager?: { package(projectId: string): Promise<unknown> };
  /**
   * The pronunciation pass (§6.6), run before an episode member's narration when names block it. Without it a member's
   * blocked narration escalates per project, as a single film's does.
   */
  pronunciations?: { resolve(projectId: string, opts?: PronunciationPassOptions): Promise<PronunciationPassResult> };
  /**
   * Tells the episode's Director to look at its episode now (the same shape as EpisodeService's onDecided): after a
   * COMMISSION decision, a story whose research failed or whose runtime is under the floor, a story segment that is
   * ready, the frame narrated. Never awaited: the Director's advance may itself nudge this autopilot. Without it the
   * Director's sweep sees the same rows a minute later.
   */
  nudgeEpisode?: (episodeId: string) => void | Promise<void>;
  config: AutopilotConfig;
  logger?: Logger;
}

/** The gate each status of a single film is decided at (the research dossier is Gate 1: a person's at L1). */
export const GATE_OF_STATUS: Readonly<Partial<Record<ProjectStatus, JudgeGate>>> = {
  RESEARCH_REVIEW: 'RESEARCH',
  STORY_SELECTION: 'STORY_SELECTION',
  STORY_REVIEW: 'STORY',
  SCRIPT_REVIEW: 'SCRIPT',
  VOICE_REVIEW: 'VOICE',
  STORYBOARD_REVIEW: 'STORYBOARD',
};

/**
 * The gate a project's status is decided at: a single film's table (GATE_OF_STATUS), except that the research of an
 * episode's story is decided at COMMISSION (the owner approved the episode's theme at Gate 1; the Judge commissions
 * each story, §3.2).
 */
export function gateOf(status: ProjectStatus, kind: ProjectKind): JudgeGate | undefined {
  if (kind === 'EPISODE_STORY' && status === 'RESEARCH_REVIEW') return 'COMMISSION';
  return GATE_OF_STATUS[status];
}

/**
 * The approval a gate's PASS records (ProjectService.recordApproval): a commission's is the story's research
 * approval, every stage gate's is its own. Null: no approval is the autopilot's to record there (the selection starts
 * the architecture instead; a finished render is Gate 2, a person's; the episode's own gates are its Director's).
 */
export const APPROVAL_GATE_OF: Readonly<Record<JudgeGate, ApprovalGate | null>> = {
  RESEARCH: 'RESEARCH',
  STORY_SELECTION: null,
  STORY: 'STORY',
  SCRIPT: 'SCRIPT',
  VOICE: 'VOICE',
  STORYBOARD: 'STORYBOARD',
  ANIMATION: null,
  COMMISSION: 'RESEARCH',
  EPISODE: null,
  EPISODE_FINAL: null,
};

/** Gates a person decides at L1. */
export const HUMAN_GATES: readonly JudgeGate[] = ['RESEARCH'];

/** The behaviour a level gets: L2 and L3 are not built and run as L1. */
export const effectiveLevel = (level: AutonomyLevel): 'L0' | 'L1' => (level === 'L0' ? 'L0' : 'L1');

/**
 * The approval whose time starts a gate's send-back cycle (the selection's: the story's; a commission's: the story's
 * research). The autopilot never judges the episode's own gates (EPISODE, EPISODE_FINAL: the Director counts their
 * send-backs): theirs are the frame project's script and final approvals, never read.
 */
const CYCLE_GATE: Readonly<Record<JudgeGate, ApprovalGate>> = { RESEARCH: 'RESEARCH', STORY_SELECTION: 'STORY', STORY: 'STORY', SCRIPT: 'SCRIPT', VOICE: 'VOICE', STORYBOARD: 'STORYBOARD', ANIMATION: 'STORYBOARD', COMMISSION: 'RESEARCH', EPISODE: 'SCRIPT', EPISODE_FINAL: 'FINAL_VIDEO' };

/**
 * The step a send-back pays for: a stage's own job, or at COMMISSION the story's further research round (priced with
 * researchEstimateUsd, not a job step's estimate). None for a film's research (a person's gate), a finished render
 * (never rendered again on its own: judgeRender) and the episode's own gates (the Director's).
 */
const REVISION_STEP: Readonly<Record<JudgeGate, JobStep | 'RESEARCH' | null>> = { RESEARCH: null, STORY_SELECTION: 'STORY_MINING', STORY: 'STORY_ARCHITECTURE', SCRIPT: 'SCRIPT', VOICE: 'VOICE', STORYBOARD: 'VISUAL_PLAN', ANIMATION: null, COMMISSION: 'RESEARCH', EPISODE: null, EPISODE_FINAL: null };

const ACTED: readonly AutopilotAction[] = ['APPROVED', 'SENT_BACK', 'ESCALATED', 'REJECTED'];

/**
 * The short stable code of an escalation, stored in its event's data beside its sentence (`code`), so the dashboard
 * can group and explain escalations without reading their words. Every ESCALATED action carries one.
 */
export const ESCALATION_CODES = [
  /** A paid step would take the project past its cap, or cannot be priced. */
  'budget',
  /** The channel's configuration, or the episode's settings, cannot be read: nothing paid starts. */
  'config',
  /** The Judge's model could not answer. */
  'judge-unavailable',
  /** The Judge's own verdict: it could not decide, or it flagged a risk for a person. */
  'judge-escalated',
  /** The gate's send-backs are used up. */
  'rounds-exhausted',
  /**
   * The Judge would send a finished render back: it is never rendered again on its own (the channel owner's decision),
   * so what the Judge found is the owner's to decide, listed shot by shot.
   */
  'render-faults',
  /** Decided, and still under review: nothing came of the decision. */
  'stuck',
  /** A job of the project failed. */
  'job-failed',
  /** Nothing is under review at the gate. */
  'nothing-to-judge',
  /** The next step was refused when the autopilot started it. */
  'cannot-start',
  /** The Judge passed it and the approval was refused. */
  'cannot-approve',
  /** The Judge sent it back and the revision was refused. */
  'cannot-send-back',
  /** Names block the whole-script narration and wait for a person. */
  'pronunciation',
  /** The whole-script narration's plan is blocked by something else (storage, its size, its performance checks). */
  'narration-blocked',
  /** No approved narration, or no whole-script run, to go on from. */
  'no-narration',
  /** The animated render failed. */
  'render-failed',
  /** A render cannot be started (its estimate says why). */
  'render-blocked',
  /**
   * A member of an episode that cannot go on where it is held: its episode cannot be found. (A finished story rewound by
   * hand is not escalated here: the autopilot tells its Director, which holds the episode with this code.)
   */
  'hold',
] as const;
export type EscalationCode = (typeof ESCALATION_CODES)[number];

/** What came of a nudge: this autopilot looked at the project, or another process's autopilot holds it (and was told). */
export type AdvanceOutcome = 'LOOKED' | 'HELD';

/** How long a project's lease is held without being renewed (seconds): a crashed holder's lease frees itself. */
export const AUTOPILOT_LEASE_SECONDS = 600;
/** The most looks one advance takes before it releases the lease (each look is up to 8 steps). */
const MAX_LOOKS = 4;
/** A mark still pending at the bound of looks: the autopilot looks at the project again on its own this much later. */
export const MARKED_AGAIN_MS = 5_000;

/**
 * KI-913: a narration the voice account blocks (its plan, its credits) is planned again this much later, for as long as
 * the account blocks it and the project still waits at the narration: the plan is one free lookup, and the narration
 * then starts without anyone pressing anything. In this process's memory only: after a restart the next look at the
 * project (any event of its own, "Run the autopilot now") plans it again.
 */
export const VOICE_ACCOUNT_AGAIN_MS = 10 * 60_000;

/**
 * Whether the Autopilot may take a verdict that only advised as the one it acts on at this gate (KI-910): never while
 * it decides (the kill switch on), except for a finished render. With the kill switch off it acts on nothing, so the
 * advice already given is simply not asked for twice.
 */
export const reusesAdvice = (gate: JudgeGate, enabled: boolean): boolean => !enabled || gate === 'ANIMATION';

/** What voice.plan answers when names block a whole narration (the pronunciation list is not decided). */
const NAMES_BLOCK = /^Decide the pronunciation list\b/;

/** An episode that makes nothing more: its member projects start nothing. */
const EPISODE_OVER: readonly EpisodeStatus[] = ['DENIED', 'REJECTED', 'CANCELLED'];
/** Before the running order passed: an approved story script waits (it is narrated once the episode narrates). */
const BEFORE_NARRATING: readonly EpisodeStatus[] = ['PITCHING', 'PITCHED', 'COMMISSIONING', 'SCRIPTING', 'ORDERING'];
/** Before the measured runtime is checked: a narrated story waits (no storyboard or render money until then). */
const BEFORE_PRODUCING: readonly EpisodeStatus[] = [...BEFORE_NARRATING, 'NARRATING'];
/** A candidate that is not in the episode any more (the Director archives its project). */
const CANDIDATE_OUT: readonly EpisodeCandidateStatus[] = ['RESERVE', 'REJECTED', 'DROPPED', 'UNUSED'];

/** What the holds read of a member project, its episode and (a story's) candidate. */
export interface MemberState {
  kind: ProjectKind;
  status: ProjectStatus;
  /**
   * The project's episode row as it is now (null: the project has none, or it is gone). `firstStoryGo` (PILOT-SAFE-1):
   * while an episode made one story first waits for "Make the rest", the story whose script the owner passed ("Looks
   * good"); it is voiced, storyboarded and rendered before the episode narrates.
   */
  episode: { status: EpisodeStatus; firstStoryGo?: string | null } | null;
  /** A story's candidate row (null: none). */
  candidate: { status: EpisodeCandidateStatus } | null;
  /** The project's id (read with `episode.firstStoryGo`; absent: no story is let through). */
  projectId?: string;
}

/**
 * Why nothing at all happens on a member project of an episode — at a gate too: no Judge call, no send-back, no start
 * — as a clause, or null: its episode cannot be found, its episode is over, or (a story) its candidate is not in the
 * episode any more. Its Director archives it at its next look; until then the Autopilot spends nothing on it. A
 * single film is never out.
 */
export function memberOut(m: Omit<MemberState, 'status'>): string | null {
  if (m.kind === 'FILM') return null;
  if (!m.episode) return 'its episode cannot be found';
  if (EPISODE_OVER.includes(m.episode.status)) return `its episode is ${m.episode.status.toLowerCase()}`;
  if (m.kind === 'EPISODE_STORY' && m.candidate && CANDIDATE_OUT.includes(m.candidate.status)) return `its candidate is ${m.candidate.status === 'RESERVE' ? 'in reserve' : m.candidate.status.toLowerCase()}, not in the episode`;
  return null;
}

/**
 * Why a member project of an episode starts nothing now, as a clause ("…, so nothing starts"), or null. A planned
 * wait, never an escalation (§6.4): a member that is out (memberOut) starts nothing wherever it stands; a story's
 * approved script waits until its episode narrates, and while the story is a standby; a narrated story waits until the
 * episode's measured runtime is checked. A single film never holds.
 */
export function memberHold(m: MemberState): string | null {
  const out = memberOut(m);
  if (out || m.kind !== 'EPISODE_STORY' || !m.episode) return out;
  // The story an episode makes first, once its owner read its script: made now, whatever the episode's status.
  if (m.projectId !== undefined && !!m.episode.firstStoryGo && m.episode.firstStoryGo === m.projectId) return null;
  if (m.status === 'SCRIPT_APPROVED') {
    if (BEFORE_NARRATING.includes(m.episode.status)) return `its episode is ${m.episode.status.toLowerCase()}: stories are narrated once the running order has passed`;
    if (m.candidate?.status === 'STANDBY') return 'the story is a standby: it is narrated only if the episode needs it';
  }
  if (m.status === 'VOICE_COMPLETE' && BEFORE_PRODUCING.includes(m.episode.status)) return `its episode is ${m.episode.status.toLowerCase()}: the storyboard waits for the measured runtime`;
  return null;
}

/** Why a finished story starts nothing (a clause): its segment is rendered, and its Director has not reopened it since. */
const FINISHED_STORY = 'its segment is rendered and its Director has not reopened it';

/** A finished story's project is where its render left it or later (STORYBOARD_APPROVED, KI-13); earlier, a person rewound it. */
const rewoundByHand = (status: ProjectStatus) => status !== 'FAILED' && statusIndex(status) < statusIndex('STORYBOARD_APPROVED');

/** A member project's own cap (USD) before grants: a story's is its episode's snapshotted cap per story, the frame's its reserve. */
export function memberCapUsd(kind: ProjectKind, episode: { storyCapUsd: number }): number {
  return kind === 'EPISODE_FRAME' ? FRAME_RESERVE_USD : episode.storyCapUsd;
}

/** What grantsFor answers with when a grant on the episode's frame project cannot be read (episodes/budget.ts). */
const UNREADABLE_GRANT = /^The budget grant .+ does not read as /;
/** A grant that cannot be read: by its type (EpisodeBudgetUnreadableError), or by its sentence from a build before the type. */
const unreadableGrant = (err: unknown): err is Error => err instanceof EpisodeBudgetUnreadableError || (err instanceof Error && UNREADABLE_GRANT.test(err.message));

/** A commission's score as its activity line shows it: two decimals, never read as a bar it is under (a rejected 7.45 is not "7.5"). */
function commissionScore(j: Pick<Judgement, 'score'>, record: CommissionRecord | null, artifact: GateArtifact): string | null {
  const profile = artifact.facts.commission?.profile;
  const mean = record?.mean ?? j.score;
  if (mean === null) return null;
  return shownMean(mean, profile ? [profile.strongAt, profile.reviewAt] : []);
}

/** The trigger a finished render's job settles with. */
const RENDER_FINISHED = 'ANIMATION_RENDER succeeded';

/**
 * The activity line written each time the autopilot asks the Judge for its advice on a finished render (written
 * before the call: the claim that keeps two processes from asking at once), and again when the Judge could not answer.
 */
export const RENDER_ADVICE_EVENT = 'JUDGE_RENDER_ADVICE';
/** At most this many tries for the Judge's advice on one render… */
export const RENDER_ADVICE_TRIES = 2;
/** …and never two within this long (a Judge that cannot answer is not paid for again on every nudge). */
export const RENDER_ADVICE_RETRY_MS = 3_600_000;

/** The fixes as a revision brief ("1. … (section 3)"), at least a sentence and at most `max` characters. */
export function briefOf(fixes: readonly JudgeFix[], summary: string, max = 5000): string {
  const lines = fixes.map((f, i) => `${i + 1}. ${f.instruction}${f.target ? ` (${f.target})` : ''}`);
  const brief = lines.length ? `The Judge sent this back. Fix:\n${lines.join('\n')}` : `The Judge sent this back: ${summary}`;
  return brief.slice(0, max);
}

/** The checks a fact check of a script version as it stands can settle: the fact checker's answer, and its critical issues on narration changed since. */
const FACT_CHECK_SETTLES: readonly string[] = ['fact_checked', 'fact_check', 'episode.fact-checked'];

/** How a script sent back is revised (the autopilot's activity records which). */
export type ScriptRevisionPath = 'FACT_CHECK' | 'REVISION';

/**
 * How the autopilot sends a script back: a fact check of the version as it stands (the fact checker's call alone)
 * when all it fails is the fact checker's — it did not answer (fact_checked), or the narration changed after its
 * critical issues and waits to be checked again (fact_check, every open issue FACT_RECHECK_REQUIRED); a revision
 * (reviseScript) for anything else: the Judge's own fixes on a version that passed its checks, a rejected section,
 * any other failing check, a critical issue whose words are still spoken, or a record that cannot tell.
 */
export function scriptRevisionPath(facts: GateFacts): ScriptRevisionPath {
  const failing = facts.failedChecks ?? [];
  if (facts.qualityPassed !== false || !failing.length || (facts.rejectedSections ?? []).length) return 'REVISION';
  if (failing.some((c) => c.id === undefined || !FACT_CHECK_SETTLES.includes(c.id))) return 'REVISION';
  const findings = facts.factFindings;
  if (findings === undefined || findings.some((kind) => kind !== 'FACT_RECHECK_REQUIRED')) return 'REVISION';
  if (failing.some((c) => c.id === 'fact_check') && !findings.length) return 'REVISION';
  return 'FACT_CHECK';
}

/** Section numbers a script fix names ("3", "section 3", "§3"). */
export function sectionsOf(fixes: readonly JudgeFix[]): number[] {
  const out = fixes.flatMap((f) => (f.target ? [...f.target.matchAll(/(?:^|section\s*|§\s*)(\d{1,2})(?![\d.])/gi)].map((m) => Number(m[1])) : []));
  return [...new Set(out)].filter((n) => n >= 1).sort((a, b) => a - b);
}

/** Chunk numbers a narration fix names ("#5", "chunk 5"). */
export function chunksOf(fixes: readonly JudgeFix[]): number[] {
  const out = fixes.flatMap((f) => (f.target ? [...f.target.matchAll(/(?:#|chunk\s*)(\d{1,4})/gi)].map((m) => Number(m[1])) : []));
  return [...new Set(out)].filter((n) => n >= 1).sort((a, b) => a - b);
}

/** Beat keys a storyboard fix names (a beat key, or a shot key resolved to its beat). */
export function beatsOf(fixes: readonly JudgeFix[], beatOfShot: Readonly<Record<string, string>>, beats: readonly string[]): string[] {
  const out = fixes.flatMap((f) => (f.target ? [...f.target.matchAll(/\b(VB\d{2,4}|SH\d{2,4})\b/g)].map((m) => (m[1]!.startsWith('SH') ? beatOfShot[m[1]!] : m[1])) : []));
  return [...new Set(out.filter((k): k is string => !!k && beats.includes(k)))];
}

/** A paid step refused before it started: over the cap (budget), or a cap nobody can read (config, hold). Already escalated. */
class BudgetRefused extends Error {
  constructor(
    message: string,
    readonly code: EscalationCode = 'budget',
  ) {
    super(message);
  }
}

/** The project's episode, as the holds and the budget read it. */
interface EpisodeCtx {
  id: string;
  status: EpisodeStatus;
  storyCapUsd: number;
  frameProjectId: string;
  /** The running order's version in force (a story's segment is read in it). */
  orderVersion: number;
  /** The snapshot taken when the episode was pitched (EpisodeSettings), as stored. */
  settings: unknown;
  /** Made one story first (PILOT-SAFE-1), before "Make the rest": the story the owner let through (memberHold); else null. */
  firstStoryGo: string | null;
}

interface Ctx {
  /** The project, at the status it really stands at (atTheirBoard, KI-992: a story whose storyboard was a preview). */
  project: Project;
  /** Its status as stored: what a change of it is told by. */
  stored: ProjectStatus;
  channel: Channel | null;
  level: AutonomyLevel;
  nativeOrder: 'running' | 'held' | null;
  /** The project's episode row (a story's, the frame's own); null for a single film. */
  episode: EpisodeCtx | null;
  /** A story's candidate row. */
  candidate: { id: string; status: EpisodeCandidateStatus } | null;
}

/** A paid step the budget is checked for: a job's, the Judge's, packaging, a fact check, or the pronunciation pass's call. */
type BudgetStep = PaidStep | 'PRONOUNCE';

/** The caps a project is held to: per video (and how a refusal names that cap), and per render. */
interface Caps {
  videoUsd: number;
  videoName: string;
  animationUsd: number;
  animation: ProjectCaps['animation'];
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Why nothing paid starts on a project whose channel configuration cannot be read (a clause: "…, but <reason>"). */
const unreadableConfig = (problem: string) => `the channel's configuration cannot be read (${problem}): nothing paid starts until the project's channel guide is fixed`;
const sentence = (clause: string) => clause.charAt(0).toUpperCase() + clause.slice(1);
const short = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A pre-check's summary at its longest (verdict.ts ESCALATION_SUMMARY_MAX): an activity line holds it whole. */
const PRECHECK_SAID_MAX = 1800;
/**
 * KI-910: an escalation's reason as the activity line says it. A pre-check's summary is code's own list of what is
 * left (what the render could not fix, shot by shot), so it is said whole: cut at 600 characters the list lost its end,
 * and the owner's hold could name no fault at all. The model's own summary is prose, and keeps its 600.
 */
export const escalationSaid = (j: { summary: string; precheck: boolean }) => short(j.summary, j.precheck ? PRECHECK_SAID_MAX : 600);

/** The Director's name on a hold it cleared itself (episodes/director-ctx.ts DIRECTOR_ACTOR): never the owner's answer. */
const DIRECTOR_ACTOR = 'director';

/**
 * How many tries a failed job used, said in a message (KI-512): "at its first try" when it was not tried again (a
 * non-retryable error, say), "after N tries" when it was. Nothing when the job is not known. The owner's sentence
 * (packages/core episode-hold.ts) says "even after trying again" only when the message does not say "at its first try".
 */
export function triesSaid(attempts: number | null | undefined): string {
  if (attempts === null || attempts === undefined || attempts < 1) return '';
  return attempts === 1 ? ' at its first try' : ` after ${attempts} tries`;
}

/**
 * A story's or a film's failed render, said by the Autopilot (render-failed): the try count (KI-512), the error, and the
 * way out. A story of an episode is rendered again from the episode's hold, which says what it costs (KI-510): the
 * failed render's own estimate is said here ("Rendering it again costs about $0.56."), and the Director's choice carries it.
 */
export function renderFailedMessage(
  ctx: { episode: unknown; project: Pick<Project, 'kind'> },
  version: number,
  last: { error: string | null; estimatedCostUsd: Prisma.Decimal | number | null; job: { error: string | null; attempts: number } | null },
): string {
  const member = !!ctx.episode && ctx.project.kind === 'EPISODE_STORY';
  // A single film's message is as it always was (autopilot-film snapshot).
  const head = `The animated render of storyboard v${version} failed${member ? triesSaid(last.job?.attempts) : ''}: ${short(last.error ?? last.job?.error ?? 'see the Animation page')}.`;
  if (!member) return `${head} Render it again from the Animation page.`;
  const about = last.estimatedCostUsd === null ? null : Number(last.estimatedCostUsd);
  const cost = about !== null && Number.isFinite(about) && about > 0 ? ` Rendering it again costs about $${about.toFixed(2)}.` : '';
  return `${head} Render it again from its episode's hold, or from the Animation page.${cost}`;
}

/** The fixes a render's job was asked with (AnimationService.render's opts.fixes, kept in the job's input); null: none. */
export function renderFixesOf(input: unknown): Record<string, string[]> | null {
  const fixes = (input as { fixes?: unknown } | null)?.fixes;
  if (!fixes || typeof fixes !== 'object' || Array.isArray(fixes)) return null;
  const out: Record<string, string[]> = {};
  for (const [shot, list] of Object.entries(fixes as Record<string, unknown>)) {
    const said = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
    if (said.length) out[shot] = said;
  }
  return Object.keys(out).length ? out : null;
}

/** The most of a render-faults sentence the owner is shown on the episode's hold (the Director keeps that much of an escalation). */
const RENDER_FAULTS_MAX = 1200;

/**
 * What the owner is told when the Judge would send a finished render back (render-faults). A finished render is never
 * rendered again on its own (the channel owner's decision: faults are fixed while a render is made, not by rendering
 * until nothing fails), so what the Judge found is theirs to decide: each fix with its shot before it ("SH003: …";
 * "*" is every scene), else the judgement's summary, then what to decide (renderDecision), within RENDER_FAULTS_MAX.
 */
export function renderFaultsMessage(label: string, fixes: readonly JudgeFix[], summary: string): string {
  const listed = fixes.map((f) => (f.target && f.target !== '*' && !f.instruction.includes(f.target) ? `${f.target}: ${f.instruction}` : f.instruction)).join(' · ');
  const head = `Judge found faults in ${label}. A finished render is not rendered again on its own, so they are yours to decide: `;
  const decide = renderDecision(fixes);
  // Its own full stop dropped: the sentence ends here once.
  const said = short(listed || summary, Math.max(200, RENDER_FAULTS_MAX - head.length - decide.length - 2)).replace(/\.+$/, '');
  return `${head}${said}. ${decide}`;
}

/** The code of an escalation that is the Judge's own verdict: its call would pass the budget (a COST_OVERRUN risk), else its judgement. */
function judgeEscalationCode(j: Pick<Judgement, 'risks'>): EscalationCode {
  const risks = Array.isArray(j.risks) ? (j.risks as { flag?: unknown }[]) : [];
  return risks.some((r) => r?.flag === 'COST_OVERRUN') ? 'budget' : 'judge-escalated';
}

export class Autopilot {
  private readonly logger: Logger;
  private readonly running = new Map<string, Promise<AdvanceOutcome>>();
  private readonly again = new Set<string>();
  /** Who holds a lease this autopilot claims: this process and this instance. */
  private readonly owner = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  /** What each project's current advance has done so far (actions recorded, calls made): a look that adds nothing is the last. */
  private readonly work = new Map<string, number>();
  /** The artifact the Judge could not judge during a project's current advance: not asked about again before the lease is released. */
  private readonly unanswered = new Map<string, string>();
  /** The projects whose current look started a step (a job is queued): that look is the last of its lease. */
  private readonly starts = new Set<string>();
  /** The end of each lease this autopilot holds, as it last set it (epoch milliseconds): any other value is a mark. */
  private readonly leases = new Map<string, string>();
  /** What each project's current advance has told its episode's Director (the reasons): each once per advance, however many looks it takes. */
  private readonly told = new Map<string, Set<string>>();
  /** The projects whose lease another advancer marked since the current look began: it could not claim it, and is owed a look. */
  private readonly marked = new Set<string>();
  /** The looks owed for a mark still pending at the bound of looks (one timer per project), until stop(). */
  private readonly markedAgain = new Map<string, ReturnType<typeof setTimeout>>();
  /** The looks owed to a narration the voice account blocks (KI-913; one timer per project), until stop(). */
  private readonly accountAgain = new Map<string, ReturnType<typeof setTimeout>>();
  private stopped = false;

  constructor(private readonly deps: AutopilotDeps) {
    this.logger = (deps.logger ?? silentLogger).child({ component: 'autopilot' });
  }

  get enabled(): boolean {
    return this.deps.config.enabled;
  }

  /**
   * Look at the project and act (never throws). One run per project at a
   * time: a nudge while it runs makes it look once more when it is done.
   * Across processes the project's lease is the guard (§1.8): a process that
   * cannot claim it leaves its mark on the lease and returns at once, and the
   * holder looks again before it lets go, so what the other process was
   * nudged about is never lost.
   */
  advance(projectId: string, trigger = 'nudge'): Promise<void> {
    return this.look(projectId, trigger).then(() => undefined);
  }

  /** Called only by the order worker inside its spending guard. A manual nudge
   * already in progress has no such authority, so do not coalesce into it. */
  async advanceOrder(projectId: string): Promise<AdvanceOutcome> {
    if (!this.deps.config.nativeOrders || !this.enabled) return 'HELD';
    await this.running.get(projectId);
    return this.visit(projectId, 'commissioned order check', true);
  }

  /**
   * advance(), saying what came of the nudge: LOOKED (this autopilot looked at the project, or is looking and will
   * look once more), or HELD (another process's autopilot holds the project: it was told, and looks again before it
   * lets go).
   */
  look(projectId: string, trigger = 'nudge'): Promise<AdvanceOutcome> {
    return this.visit(projectId, trigger, false);
  }

  private visit(projectId: string, trigger: string, orderCheck: boolean): Promise<AdvanceOutcome> {
    const current = this.running.get(projectId);
    if (current) {
      this.again.add(projectId);
      return current;
    }
    const run = (async (): Promise<AdvanceOutcome> => {
      let outcome: AdvanceOutcome = 'HELD';
      try {
        do {
          this.again.delete(projectId);
          // Another process is advancing the project: it has been told (the mark), and looks again before it lets go.
          if (!(await this.claim(projectId))) return outcome;
          outcome = 'LOOKED';
          try {
            // Let go only of a lease nobody marked since it was last renewed: a process that could not claim it
            // meanwhile is owed one more look (at most MAX_LOOKS in all).
            for (let looks = 0; ; ) {
              looks = await this.looks(projectId, trigger, looks, orderCheck);
              if (await this.release(projectId)) break;
              if (looks >= MAX_LOOKS) {
                // The lease was marked (or lost) at the bound: what the other process was nudged about is owed a look,
                // a few seconds from now, rather than dropped (KI-128).
                this.lookAgainLater(projectId);
                this.logger.warn({ projectId, trigger, looks, inMs: MARKED_AGAIN_MS }, 'the autopilot is still being nudged about the project by another process: it lets go of it, and looks again shortly');
                break;
              }
              // Marked, or lost: a lease that is still this one's is renewed (which takes the mark off) and looked at again.
              if (!(await this.renew(projectId))) break;
            }
          } finally {
            await this.letGo(projectId).catch((err: unknown) => this.logger.error({ projectId, err: err instanceof Error ? err.message : String(err) }, 'the autopilot lease could not be released: it expires on its own'));
          }
        } while (this.again.has(projectId));
      } catch (err) {
        this.logger.error({ projectId, trigger, err: err instanceof Error ? err.message : String(err) }, 'autopilot failed');
      } finally {
        this.work.delete(projectId);
        this.unanswered.delete(projectId);
        this.starts.delete(projectId);
        this.marked.delete(projectId);
        this.leases.delete(projectId);
        this.told.delete(projectId);
        this.running.delete(projectId);
      }
      return outcome;
    })();
    this.running.set(projectId, run);
    return run;
  }

  /**
   * The looks of one lease, after the `done` it has had (returns the count): again after a nudge in this process (as
   * before the lease) or from another one (its mark on the lease, seen when the lease is renewed); again after a look
   * that did something (it may have taken minutes); and once more after a first look that did nothing (§1.8: the
   * holder always looks once more before it releases), until a look does nothing; at most MAX_LOOKS on work and marks.
   * A look that started a step is the last: the job it queued nudges when it is done, so a step is started once per
   * advance, as it was before the lease.
   */
  private async looks(projectId: string, trigger: string, done: number, orderCheck: boolean): Promise<number> {
    for (let looks = done + 1; ; looks++) {
      this.again.delete(projectId);
      this.marked.delete(projectId);
      this.starts.delete(projectId);
      const before = this.work.get(projectId) ?? 0;
      await this.run(projectId, trigger, orderCheck);
      if (this.again.has(projectId)) continue;
      const worked = (this.work.get(projectId) ?? 0) !== before;
      const nudged = this.marked.has(projectId);
      if (looks >= MAX_LOOKS) {
        if (worked || nudged) this.logger.warn({ projectId, trigger, looks }, 'the autopilot is still finding work on the project: it lets go of it until the next nudge');
        return looks;
      }
      if (nudged) continue;
      if (this.starts.has(projectId)) return looks;
      if (!worked && looks > 1) return looks;
    }
  }

  /**
   * Claims the project's lease for this autopilot (false: another holds it, or the project does not exist). A lease
   * another advancer holds is marked, so its holder knows of this nudge: its end is moved a millisecond on, which the
   * holder sees when it renews or releases (the value is no longer the one it set).
   */
  private async claim(projectId: string): Promise<boolean> {
    const { db } = this.deps;
    for (let tries = 0; tries < 3; tries++) {
      const rows = await db.$queryRaw<{ until: bigint }[]>`
        UPDATE projects SET autopilot_lease_owner = ${this.owner}, autopilot_lease_until = now() + ${AUTOPILOT_LEASE_SECONDS}::int * interval '1 second'
         WHERE id = ${projectId}::uuid AND (autopilot_lease_until IS NULL OR autopilot_lease_until < now() OR autopilot_lease_owner = ${this.owner})
         RETURNING (extract(epoch from autopilot_lease_until) * 1000)::bigint AS until`;
      if (rows[0]) {
        this.leases.set(projectId, String(rows[0].until));
        return true;
      }
      const marked = await db.$executeRaw`
        UPDATE projects SET autopilot_lease_until = autopilot_lease_until + interval '1 millisecond'
         WHERE id = ${projectId}::uuid AND autopilot_lease_until >= now() AND autopilot_lease_owner IS DISTINCT FROM ${this.owner}`;
      if (marked > 0) return false;
      // Neither: the holder let go between the two statements (it saw no mark), so the lease is claimed after all.
    }
    return false;
  }

  /**
   * Renews the lease before a step (false: it expired and another took it, so this one stops). A lease whose end is
   * not the one this autopilot set was marked by an advancer that could not claim it: this look is followed by another.
   */
  private async renew(projectId: string): Promise<boolean> {
    const rows = await this.deps.db.$queryRaw<{ until: bigint; was: bigint | null }[]>`
      WITH held AS (
        SELECT (extract(epoch from autopilot_lease_until) * 1000)::bigint AS was FROM projects WHERE id = ${projectId}::uuid AND autopilot_lease_owner = ${this.owner} FOR UPDATE
      )
      UPDATE projects p SET autopilot_lease_until = now() + ${AUTOPILOT_LEASE_SECONDS}::int * interval '1 second'
        FROM held WHERE p.id = ${projectId}::uuid AND p.autopilot_lease_owner = ${this.owner}
      RETURNING (extract(epoch from p.autopilot_lease_until) * 1000)::bigint AS until, held.was AS was`;
    const row = rows[0];
    if (!row) return false;
    if (String(row.was) !== this.leases.get(projectId)) this.marked.add(projectId);
    this.leases.set(projectId, String(row.until));
    return true;
  }

  /** Releases the lease as this autopilot last set it (false: it was marked since, or is not this one's any more). */
  private async release(projectId: string): Promise<boolean> {
    const mine = this.leases.get(projectId);
    if (mine === undefined) return false;
    const released = await this.deps.db.$executeRaw`
      UPDATE projects SET autopilot_lease_owner = NULL, autopilot_lease_until = NULL
       WHERE id = ${projectId}::uuid AND autopilot_lease_owner = ${this.owner} AND (extract(epoch from autopilot_lease_until) * 1000)::bigint = ${BigInt(mine)}`;
    if (released > 0) this.leases.delete(projectId);
    return released > 0;
  }

  /** Releases the lease whatever its end (the last thing an advance does; nothing when it is released or lost already). */
  private async letGo(projectId: string): Promise<void> {
    await this.deps.db.$executeRaw`UPDATE projects SET autopilot_lease_owner = NULL, autopilot_lease_until = NULL WHERE id = ${projectId}::uuid AND autopilot_lease_owner = ${this.owner}`;
  }

  /** One look at the project MARKED_AGAIN_MS from now (at most one pending per project; none after stop()). */
  private lookAgainLater(projectId: string): void {
    if (this.stopped || this.markedAgain.has(projectId)) return;
    const timer = setTimeout(() => {
      this.markedAgain.delete(projectId);
      if (!this.stopped) void this.advance(projectId, 'marked at the bound of looks');
    }, MARKED_AGAIN_MS);
    timer.unref?.();
    this.markedAgain.set(projectId, timer);
  }

  /** KI-913: one look at a project whose narration the voice account blocks, VOICE_ACCOUNT_AGAIN_MS from now (one pending per project). */
  private lookAtAccountLater(projectId: string): void {
    if (this.stopped || this.accountAgain.has(projectId)) return;
    const timer = setTimeout(() => {
      this.accountAgain.delete(projectId);
      if (!this.stopped) void this.advance(projectId, 'the voice account is looked at again');
    }, VOICE_ACCOUNT_AGAIN_MS);
    timer.unref?.();
    this.accountAgain.set(projectId, timer);
  }

  /** Stops the looks owed for later (shutdown); advances already running finish (settled() waits for them). */
  stop(): void {
    this.stopped = true;
    for (const timer of [...this.markedAgain.values(), ...this.accountAgain.values()]) clearTimeout(timer);
    this.markedAgain.clear();
    this.accountAgain.clear();
  }

  /** Counts something done in the project's current advance (an action recorded, a call made). */
  private worked(projectId: string): void {
    this.work.set(projectId, (this.work.get(projectId) ?? 0) + 1);
  }

  /** Resolves once no project is being advanced (tests, shutdown). */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  private async run(projectId: string, trigger: string, orderCheck: boolean): Promise<void> {
    // Each step that moves the project without queueing a job (an approval) is followed by the next one.
    for (let i = 0; i < 8; i++) {
      if (!(await this.renew(projectId))) {
        this.logger.warn({ projectId, trigger }, 'the autopilot lost its lease on the project: another advancer has it');
        return;
      }
      const ctx = await this.context(projectId);
      if (!ctx) return;
      // An archived project (a story that is not in its episode any more) is left alone, and so is every project of a
      // channel that is paused or archived: no Judge call, no advice, no try used up, nothing recorded.
      if (ctx.project.archivedAt) return;
      if (ctx.channel && ctx.channel.status !== 'ACTIVE') return;
      if (ctx.nativeOrder === 'held' || (ctx.nativeOrder === 'running') !== orderCheck) return;
      // Every finished render is judged, whatever the level: at L0, and at L1 with the kill switch off, as advice the
      // person sees beside the video (at L1 with the autopilot on, the ANIMATION gate below judges it and acts). Never
      // for a member that is out of its episode, or a finished story: nothing is spent on those.
      const l0 = effectiveLevel(ctx.level) === 'L0';
      // KI-910: at L0 nothing else ever asks, so a look the render's own nudge missed (the Judge could not answer, the
      // process stopped between the render and the call) is asked on a later nudge while the project still stands at
      // its render: adviseOnRender's `again` says which renders, and claimAdvice keeps its tries and their hour apart.
      const finished = trigger.startsWith(RENDER_FINISHED);
      const again = !finished && l0 && ctx.project.status === 'STORYBOARD_APPROVED';
      if ((l0 || !this.enabled) && i === 0 && (finished || again) && !(await this.out(ctx))) await this.adviseOnRender(ctx, again);
      if (l0) return;
      if (!(await this.step(ctx, trigger))) return;
    }
  }

  private async context(projectId: string): Promise<Ctx | null> {
    const project = await this.deps.db.project.findUnique({
      where: { id: projectId },
      include: { channel: true, episode: { select: { id: true, status: true, storyCapUsd: true, frameProjectId: true, orderVersion: true, settings: true, oneStoryFirst: true, firstStoryProjectId: true, restStartedAt: true } }, episodeCandidate: { select: { id: true, status: true } } },
    });
    if (!project) return null;
    const { channel, episode, episodeCandidate, ...rest } = project;
    const [standing] = rest.kind === 'EPISODE_STORY' ? await atTheirBoard(this.deps.db, [rest]) : [rest];
    return {
      project: standing ?? rest,
      stored: rest.status,
      channel,
      nativeOrder: await this.nativeOrder(rest, channel),
      // A paused or archived channel never acts on its own, whatever level its row holds.
      level: channel && channel.status === 'ACTIVE' ? channel.autonomyLevel : 'L0',
      episode: episode
        ? {
            id: episode.id,
            status: episode.status,
            storyCapUsd: Number(episode.storyCapUsd),
            frameProjectId: episode.frameProjectId,
            orderVersion: episode.orderVersion,
            settings: episode.settings,
            firstStoryGo: episode.oneStoryFirst && !episode.restStartedAt ? episode.firstStoryProjectId : null,
          }
        : null,
      candidate: episodeCandidate,
    };
  }

  /** Check again on every advance, including render callbacks, restarts and manual nudges.
   * Project metadata identifies the intended version. Only the durable order can authorize it. */
  private async nativeOrder(project: Project, channel: Channel | null): Promise<Ctx['nativeOrder']> {
    const meta = project.metadata as { orderId?: string; orderVersion?: number } | null;
    if (!meta?.orderId && !this.deps.config.nativeOrders) return null;
    if (!this.deps.config.nativeOrders) return 'held';
    const run = await this.deps.db.orderProduction.findUnique({
      where: { projectId: project.id },
      select: { state: true, mode: true, channelSlug: true, jobId: true, orderId: true, version: true, order: { select: {
        acceptedAt: true, status: true, revisionsUsed: true, kind: true, cancelledAt: true, fulfillmentMode: true,
        member: { select: { role: true, active: true } },
      } } },
    });
    if (!run && !meta?.orderId) return null;
    if (!run || !this.enabled || project.kind !== 'FILM' || project.format !== 'SINGLE_FILM'
      || !channel || channel.internal || channel.status !== 'ACTIVE' || channel.autonomyLevel !== 'L1'
      || run.mode !== 'native' || run.channelSlug !== channel.slug || !run.jobId || run.order.fulfillmentMode !== 'native'
      || !run.order.member.active || run.order.member.role !== 'CLIENT'
      || run.state !== 'RUNNING' || run.orderId !== meta?.orderId || run.version !== meta.orderVersion
      || run.order.kind !== 'EPISODE' || !run.order.acceptedAt || run.order.cancelledAt
      || run.version !== run.order.revisionsUsed + 1 || !['IN_PROGRESS', 'REVISION_REQUESTED'].includes(run.order.status)) return 'held';
    return 'running';
  }

  /** Tells the episode's Director to look now (never awaited, never thrown from: the Director may nudge this autopilot back). */
  private nudge(ctx: Ctx, why: string): void {
    const episodeId = ctx.project.episodeId;
    if (!episodeId || !this.deps.nudgeEpisode) return;
    const told = this.told.get(ctx.project.id) ?? new Set<string>();
    if (told.has(why)) return;
    this.told.set(ctx.project.id, told.add(why));
    const failed = (err: unknown) => this.logger.warn({ projectId: ctx.project.id, episodeId, why, err: err instanceof Error ? err.message : String(err) }, "the episode's Director could not be nudged");
    try {
      const r = this.deps.nudgeEpisode(episodeId);
      if (r) void r.catch(failed);
    } catch (err) {
      failed(err);
    }
    this.logger.debug({ projectId: ctx.project.id, episodeId, why }, "nudged the episode's Director");
  }

  /**
   * Why nothing at all happens on the project (a clause), or null: a member that is out of its episode (memberOut), or
   * a story that is finished for it (finishedStory).
   */
  private async out(ctx: Ctx): Promise<string | null> {
    if (ctx.project.kind === 'FILM') return null;
    return memberOut({ kind: ctx.project.kind, episode: ctx.episode, candidate: ctx.candidate }) ?? (await this.finishedStory(ctx));
  }

  /**
   * A story whose STORY segment in the running order in force is RENDERED is finished for its episode: its headroom is
   * not in the episode's committed cost any more (episodes/budget.ts isOpen), so nothing paid starts on it — whoever
   * rewound it — until its Director has reopened it. The segment's status is the one signal: the Director's reopening
   * (episodes/budget.ts reopenStory) takes the segment out of RENDERED in the transaction that grants the fix and
   * writes EPISODE_STORY_REOPENED, so no later write and no equal timestamp can hold a story in mid-fix again.
   */
  private async finishedStory(ctx: Ctx): Promise<string | null> {
    const { db } = this.deps;
    const { project, episode } = ctx;
    if (project.kind !== 'EPISODE_STORY' || !episode) return null;
    const segment = await db.episodeSegment.findFirst({ where: { episodeId: episode.id, orderVersion: episode.orderVersion, role: 'STORY', storyProjectId: project.id, status: 'RENDERED' }, select: { id: true } });
    return segment ? FINISHED_STORY : null;
  }

  /** The episode's format, from its settings snapshot (null: the snapshot cannot be read). */
  private formatOf(ctx: Ctx): ChannelFormat | null {
    const settings = EpisodeSettings.safeParse(ctx.episode?.settings);
    return settings.success ? settings.data.format : null;
  }

  /**
   * Whether a story's approved architecture (`stage` STORY) or script (SCRIPT) is under the format's floor (§3.6): the
   * Director is nudged (it records the rejection, archives the project and replaces the story) and nothing starts. A
   * settings snapshot that cannot be read is escalated once: the floor is never guessed. A version a person approved is
   * never under it: the Director keeps its story too (runtimeFailureOf, KI-968).
   */
  private async underFloor(ctx: Ctx, stage: 'STORY' | 'SCRIPT'): Promise<boolean> {
    const { db } = this.deps;
    const { project } = ctx;
    const format = this.formatOf(ctx);
    if (!format) {
      await this.escalate(ctx, null, 'config', "The episode's settings cannot be read, so the story's runtime floor is unknown: nothing paid starts on it until they are fixed", `settings:${project.status}:${project.phaseSeq}`);
      return true;
    }
    const where = { projectId: project.id, status: 'APPROVED' as const };
    const artifact =
      stage === 'STORY'
        ? await db.storyArchitecture.findFirst({ where, orderBy: { version: 'desc' }, select: { id: true, version: true, estimatedDurationSec: true } })
        : await db.script.findFirst({ where, orderBy: { version: 'desc' }, select: { id: true, version: true, estimatedDurationSec: true } });
    if (!artifact || !belowFloor(project, artifact, format)) return false;
    if ((await approvedByPeople(db, [project.id])).has(artifact.id)) return false;
    this.logger.info({ projectId: project.id, stage, version: artifact.version, estimatedSec: artifact.estimatedDurationSec, floorSec: runtimeFloorSec(format) }, "the story is estimated under the format's floor: nothing starts, its episode's Director decides");
    this.nudge(ctx, `${stage} under the runtime floor`);
    return true;
  }

  /** One step; true when the project moved and nothing was queued (look again). */
  private async step(ctx: Ctx, trigger: string): Promise<boolean> {
    const { db } = this.deps;
    const { project } = ctx;
    const active = await db.job.findFirst({ where: { projectId: project.id, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } });
    if (active) return false;
    // A member that is out of its episode, or a finished story: nothing happens on it, at a gate or anywhere else.
    const out = await this.out(ctx);
    if (out) {
      // The one hold that is no planned wait: nothing will ever release it, so a person is told, once.
      if (!ctx.episode && this.enabled) await this.orphaned(ctx);
      else if (out === FINISHED_STORY && rewoundByHand(project.status)) {
        // Rewound by hand on its own project, not reopened by its Director: the Director holds the episode for the
        // owner to see (episodes/steps/common.ts rewoundStoryHold); this autopilot still starts nothing on it.
        this.logger.info({ projectId: project.id, status: project.status }, 'the autopilot starts nothing on a finished story rewound by hand: its Director is told');
        this.nudge(ctx, 'a finished story was rewound by hand');
      } else this.logger.debug({ projectId: project.id, status: project.status, hold: out }, 'the autopilot holds the episode member');
      return false;
    }
    if (project.status === 'FAILED') {
      // A story whose research failed is its episode's Director's: a research quality failure rejects the story and
      // a replacement is commissioned; the Director escalates any other failure once (§3.2).
      if (project.kind === 'EPISODE_STORY' && project.failedFromStatus === 'RESEARCHING') {
        this.nudge(ctx, 'research failed');
        return false;
      }
      const job = await db.job.findFirst({ where: { projectId: project.id, status: 'FAILED' }, orderBy: { completedAt: 'desc' }, select: { id: true, type: true, error: true, attempts: true } });
      // An episode's member says how many tries the job used (KI-512); a single film's message is as it always was.
      const tries = ctx.episode ? triesSaid(job?.attempts) : '';
      await this.escalate(ctx, null, 'job-failed', `${job?.type ?? 'A job'} failed in ${project.failedFromStatus ?? 'a phase'}${tries}: ${short(job?.error ?? 'unknown error').replace(/[.!?]+$/, '')}. Retry it or rewind the project.`, `failed:${job?.id ?? project.phaseSeq}`);
      return false;
    }
    const gate = gateOf(project.status, project.kind);
    // Gate 1 stays human unless an approved idea or the active commission explicitly authorizes research review.
    if (gate && HUMAN_GATES.includes(gate) && !(gate === 'RESEARCH' && (ctx.nativeOrder === 'running' || await this.fromApprovedIdea(project.id)))) return false;
    if (gate) return this.atGate(ctx, gate);
    if (!this.enabled) {
      // The kill switch stops every action, never the Judge: a finished render not judged yet is judged as advice.
      if (project.status === 'STORYBOARD_APPROVED' && !trigger.startsWith(RENDER_FINISHED)) await this.adviseOnRender(ctx);
      return false;
    }
    // A member of an episode waits where its episode is not ready for it: a planned wait, nothing escalated.
    const story = project.kind === 'EPISODE_STORY';
    const frame = project.kind === 'EPISODE_FRAME';
    const hold = memberHold({ kind: project.kind, status: project.status, episode: ctx.episode, candidate: ctx.candidate, projectId: project.id });
    if (hold) {
      this.logger.debug({ projectId: project.id, status: project.status, hold }, 'the autopilot holds the episode member');
      return false;
    }
    try {
      switch (project.status) {
        case 'RESEARCH_COMPLETE':
          if (frame) return false;
          return await this.start(ctx, 'STORY_MINING', await stepEstimateUsd(db, project.id, 'STORY_MINING'), async () => {
            await this.deps.projects.enqueueJob(project.id, { type: 'STORY_MINING', input: {} }, AUTOPILOT_ACTOR);
            return 'Autopilot started story mining on the approved research dossier';
          });
        case 'STORY_APPROVED':
          if (frame || (story && (await this.underFloor(ctx, 'STORY')))) return false;
          return await this.start(ctx, 'SCRIPT', await stepEstimateUsd(db, project.id, 'SCRIPT'), async () => {
            await this.deps.projects.generateScript(project.id, {}, AUTOPILOT_ACTOR);
            return 'Autopilot started the script from the approved story architecture';
          });
        case 'SCRIPT_APPROVED':
          if (story && (await this.underFloor(ctx, 'SCRIPT'))) return false;
          return await this.startNarration(ctx);
        case 'VOICE_COMPLETE':
          // The frame stops here: its Director renders the connective segments and assembles the episode (§1.6).
          if (frame) {
            this.nudge(ctx, 'frame narrated');
            return false;
          }
          return await this.startStoryboard(ctx);
        case 'STORYBOARD_APPROVED':
          if (frame) return false;
          return await this.startRender(ctx);
        default:
          return false;
      }
    } catch (err) {
      if (err instanceof BudgetRefused) return false;
      if (err instanceof DomainError || err instanceof TransitionError) {
        // The project moved under this look (a person's rewind or decision between the read and the start): the step it
        // tried no longer applies, and nothing is wrong to tell the owner about. The move itself decides what comes next.
        const now = await db.project.findUnique({ where: { id: project.id }, select: { status: true } });
        if (now && now.status !== ctx.stored) {
          this.logger.debug({ projectId: project.id, read: project.status, now: now.status }, 'the project moved while the autopilot started its next step: nothing to escalate');
          return false;
        }
        await this.escalate(ctx, null, 'cannot-start', `The autopilot could not start the next step in ${project.status}: ${err.message}`, `start:${project.status}:${err.message.slice(0, 80)}`);
        return false;
      }
      throw err;
    }
  }

  // ── Gates ─────────────────────────────────────────────────────────────────

  private async atGate(ctx: Ctx, gate: JudgeGate): Promise<boolean> {
    const { db, judge } = this.deps;
    const { project } = ctx;
    if (gate === 'VOICE' && this.enabled && !(await this.approvePassingTakes(ctx))) return false;
    const artifact = await loadGateArtifact(this.deps, project.id, gate);
    if (!artifact) {
      await this.escalate(ctx, gate, 'nothing-to-judge', `Nothing is under review at the gate for ${JUDGE_GATE_LABELS[gate]} (${project.status}): it is yours to look at`, `none:${gate}:${project.phaseSeq}`);
      return false;
    }
    // An opinion that only advised (the kill switch was off, or a person asked from the Judge panel) is never acted on:
    // a commission's record is marked advisory and the Director derives nothing from it, and at every other gate the
    // person asked what the Judge thinks, not for the step to be decided on it (KI-910). So with the autopilot on the
    // artifact is judged again for the decision. A finished render is the one exception: its film cannot change under
    // its id, it is the costliest thing the Judge looks at, and at L0 that advice is all there is.
    const decisive = reusesAdvice(gate, this.enabled) ? {} : { advisory: false };
    const existing = await db.judgement.findFirst({ where: { projectId: project.id, gate, artifactId: artifact.id, ...decisive }, orderBy: { createdAt: 'desc' } });
    if (existing) {
      const acted = await this.actionOn(project.id, existing.id);
      if (acted) {
        if (acted !== 'ESCALATED') await this.escalate(ctx, gate, 'stuck', `${artifact.label} was ${acted === 'APPROVED' ? 'approved by the Judge' : acted === 'REJECTED' ? 'not commissioned by the Judge' : 'sent back'} and is still under review: nothing new came of it, so it is yours now`, `stuck:${existing.id}`);
        return false;
      }
      if (!this.enabled) return false;
    }
    let j: Judgement;
    if (existing) j = existing;
    else {
      // The Judge could not answer about it a moment ago (this advance): it is not asked again before the next nudge.
      if (this.unanswered.get(project.id) === artifact.id) return false;
      try {
        const options = await this.judgeOptions(ctx, !this.enabled, artifact);
        this.worked(project.id);
        const r = await judge.judge(project.id, gate, options);
        if (!r) return false;
        j = r.judgement;
      } catch (err) {
        if (err instanceof BudgetRefused) return false;
        if (!(err instanceof JudgeUnavailableError)) throw err;
        this.unanswered.set(project.id, artifact.id);
        await this.escalate(ctx, gate, 'judge-unavailable', `${err.message}. Ask again from the Judge panel, or decide it yourself`, `unavailable:${artifact.id}`);
        return false;
      }
    }
    if (!this.enabled) {
      await this.record(ctx, 'ADVISED', gate, j.id, `Judge advised ${j.verdict} on ${artifact.label}; the autopilot is off (AUTOPILOT_ENABLED=false), so the decision is yours: ${short(j.summary)}`);
      return false;
    }
    return this.act(ctx, gate, artifact, j);
  }

  private async act(ctx: Ctx, gate: JudgeGate, artifact: GateArtifact, j: Judgement): Promise<boolean> {
    if (gate === 'COMMISSION') return this.actOnCommission(ctx, artifact, j);
    return this.actOn(ctx, gate, artifact, j, j.verdict, null);
  }

  /**
   * A commission is acted on by its record's outcome (what code decided, §3.2), never by the band (the band ignores
   * hard failures) and never by the model: ACCEPTED approves the research, MORE_RESEARCH is the one further round,
   * RESERVE and REJECTED archive the project, and a commission with no decision (a pre-check, a record that cannot
   * be read, an advisory one) is the person's. The Director derives the candidate and the ledger from the same record.
   */
  private async actOnCommission(ctx: Ctx, artifact: GateArtifact, j: Judgement): Promise<boolean> {
    const { project } = ctx;
    const record = await commissionRecordFor(this.deps.db, j.id);
    const outcome = record && !record.advisory ? record.outcome : null;
    try {
      if (outcome === null) {
        const why = j.verdict === 'ESCALATE' ? short(j.summary, 600) : `its decision cannot be read (the judgement says ${j.verdict}): ${short(j.summary, 500)}`;
        await this.escalated(ctx, 'COMMISSION', j.id, judgeEscalationCode(j), `Judge escalated ${artifact.label} to you: ${why}`);
        return false;
      }
      if (outcome === 'RESERVE' || outcome === 'REJECTED') {
        // Archived once (the Director sets it too when it derives the candidate, §1.9); the status is left as it is.
        await this.deps.db.project.updateMany({ where: { id: project.id, archivedAt: null }, data: { archivedAt: new Date() } });
        const shown = commissionScore(j, record, artifact);
        await this.record(ctx, 'REJECTED', 'COMMISSION', j.id, `Judge did not commission ${artifact.label}${shown ? ` (${shown}/10)` : ''}: ${outcome === 'RESERVE' ? 'kept in reserve' : 'rejected'} — ${short(record?.reason || j.summary, 600)}. The project is archived.`, { outcome });
        return false;
      }
      return await this.actOn(ctx, 'COMMISSION', artifact, j, outcome === 'ACCEPTED' ? 'PASS' : 'SEND_BACK', record);
    } finally {
      // The Director derives the candidate from the judgement: it looks now, not at its next sweep.
      this.nudge(ctx, 'commission decided');
    }
  }

  /** Acts on a verdict (a commission's: its record's outcome as one). */
  private async actOn(ctx: Ctx, gate: JudgeGate, artifact: GateArtifact, j: Judgement, verdict: Judgement['verdict'], commission: CommissionRecord | null): Promise<boolean> {
    const { project } = ctx;
    const fixes = (j.fixes ?? []) as unknown as JudgeFix[];
    // A commission's score is shown with two decimals (a 7.45 under a bar of 7.5 never reads as 7.5); a stage gate's with one, as always.
    const score = gate === 'COMMISSION' ? commissionScore(j, commission, artifact) : j.score !== null ? j.score.toFixed(1) : null;
    if (verdict === 'ESCALATE' || verdict === 'REJECT') {
      await this.escalated(ctx, gate, j.id, judgeEscalationCode(j), `Judge escalated ${artifact.label} to you: ${escalationSaid(j)}`);
      return false;
    }
    if (verdict === 'PASS') {
      try {
        const moved = await this.pass(ctx, gate, artifact, j, score);
        await this.record(ctx, 'APPROVED', gate, j.id, `Judge approved ${artifact.label}${score !== null ? ` (${score}/10)` : ''}: ${short(j.summary, 600)}`);
        return moved;
      } catch (err) {
        if (err instanceof BudgetRefused) {
          await this.escalated(ctx, gate, j.id, err.code, `Judge passed ${artifact.label}, but ${err.message}`);
          return false;
        }
        if (!(err instanceof DomainError || err instanceof TransitionError)) throw err;
        await this.escalated(ctx, gate, j.id, 'cannot-approve', `Judge passed ${artifact.label}, but it could not be approved: ${short(err.message, 600)}`);
        return false;
      }
    }
    const used = await this.sendBacks(project.id, gate);
    const limit = SEND_BACK_LIMITS[gate];
    if (!sendBackAllowed(gate, used)) {
      await this.escalated(ctx, gate, j.id, 'rounds-exhausted', `Judge would send ${artifact.label} back again, but it has been sent back ${used} time(s) already (the limit is ${limit}): it is yours now — ${short(j.summary, 500)}`);
      return false;
    }
    try {
      const how = await this.sendBack(ctx, gate, artifact, j, fixes, commission);
      await this.record(ctx, 'SENT_BACK', gate, j.id, `Judge sent ${artifact.label} back (${used + 1} of ${limit})${how ? ` for ${how.what}` : ''}: ${short(fixes.map((f) => f.instruction).join(' · ') || j.summary, 600)}`, { fixes: fixes.length, ...(how?.path ? { revision: how.path } : {}) });
      return false;
    } catch (err) {
      const message = err instanceof BudgetRefused ? err.message : err instanceof DomainError || err instanceof TransitionError ? `it could not be sent back: ${err.message}` : null;
      if (message === null) throw err;
      await this.escalated(ctx, gate, j.id, err instanceof BudgetRefused ? err.code : 'cannot-send-back', `Judge sent ${artifact.label} back, but ${short(message, 600)}`);
      return false;
    }
  }

  /** The gate's approval as the Judge (true), or the next phase started from the selection (false: a job is queued). */
  private async pass(ctx: Ctx, gate: JudgeGate, artifact: GateArtifact, j: Judgement, score: string | null): Promise<boolean> {
    const { projects, db } = this.deps;
    const { project } = ctx;
    if (gate === 'STORY_SELECTION') {
      // Counted again (a person may have changed the selection since it was judged), against the limits the pack was mined with.
      const pack = await db.storyPack.findUnique({ where: { id: artifact.id }, select: { stats: true } });
      const count = await db.storyCandidate.count({ where: { packId: artifact.id, selected: true, status: { not: 'REJECTED' } } });
      const problem = selectionProblem(count, packSelectionLimits(pack?.stats));
      if (problem) throw new DomainError(problem, 409, 'CONFLICT');
      await this.budget(ctx, 'STORY_ARCHITECTURE', await stepEstimateUsd(db, project.id, 'STORY_ARCHITECTURE'), 'the story architecture');
      await projects.enqueueJob(project.id, { type: 'STORY_ARCHITECTURE', input: {} }, AUTOPILOT_ACTOR);
      return false;
    }
    const approval = APPROVAL_GATE_OF[gate];
    if (!approval) throw new DomainError(`${JUDGE_GATE_LABELS[gate]} is not approved by the autopilot`, 409, 'CONFLICT');
    await projects.recordApproval(project.id, { gate: approval, decision: 'APPROVED', notes: `Judge (${j.rubricVersion}${score !== null ? `, ${score}/10` : ''}): ${j.summary}`.slice(0, 5000), artifactId: artifact.id }, JUDGE_ACTOR);
    return true;
  }

  /** The stage's own revision path, with the fixes as its brief (a script's: which path it took, and what was asked for). */
  private async sendBack(ctx: Ctx, gate: JudgeGate, artifact: GateArtifact, j: Judgement, fixes: readonly JudgeFix[], commission: CommissionRecord | null = null): Promise<{ path?: ScriptRevisionPath; what: string } | null> {
    const { projects, db, voice, storyboards } = this.deps;
    const { project } = ctx;
    const step = REVISION_STEP[gate];
    if (!step) throw new DomainError(`${JUDGE_GATE_LABELS[gate]} has no revision path for the autopilot`, 409, 'CONFLICT');
    if (step === 'RESEARCH') return this.moreResearch(ctx, artifact, j, fixes, commission);
    const brief = briefOf(fixes, j.summary);
    const version = artifact.version ?? 1;
    switch (gate) {
      case 'STORY_SELECTION':
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'another story-mining pass');
        await projects.restartPhase(project.id, 'STORY_MINING', { notes: brief }, AUTOPILOT_ACTOR, `The Judge sent the story selection back: ${short(brief, 200)}`);
        return null;
      case 'STORY':
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'the architecture revision');
        await projects.reviseArchitecture(project.id, { baseVersion: version, brief, aspects: [] }, AUTOPILOT_ACTOR);
        return null;
      case 'SCRIPT': {
        // All it lacks is the fact checker's verdict on it as it stands: that check alone, priced as one.
        if (scriptRevisionPath(artifact.facts) === 'FACT_CHECK') {
          await this.budget(ctx, 'FACT_CHECK', await factCheckEstimateUsd(db, project.id), 'a fact check of the script');
          await projects.factCheckScript(project.id, { baseVersion: version }, AUTOPILOT_ACTOR);
          return { path: 'FACT_CHECK', what: `a fact check of v${version} as it stands` };
        }
        const known = (await db.scene.findMany({ where: { scriptId: artifact.id, sequenceNumber: { not: null } }, select: { sequenceNumber: true } })).map((s) => s.sequenceNumber!);
        const sections = sectionsOf(fixes).filter((n) => known.includes(n));
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'the script revision');
        await projects.reviseScript(project.id, { baseVersion: version, sections, brief }, AUTOPILOT_ACTOR);
        return { path: 'REVISION', what: sections.length ? `a rewrite of section${sections.length > 1 ? 's' : ''} ${sections.join(', ')}` : 'a revision of the whole script' };
      }
      case 'VOICE': {
        const numbers = chunksOf(fixes);
        const chunks = await db.voiceChunk.findMany({ where: { runId: artifact.runId!, chunkIndex: { in: numbers.map((n) => n - 1) } }, select: { id: true } });
        if (!chunks.length) throw new DomainError('the Judge named no chunk to take again', 409, 'CONFLICT');
        await this.budget(ctx, step, await this.takesEstimateUsd(artifact.runId!, chunks.length), `new takes of ${chunks.length} chunk(s)`);
        await voice.regenerate(artifact.runId!, { chunkIds: chunks.map((c) => c.id), confirm: true, note: brief.slice(0, 1000) }, AUTOPILOT_ACTOR);
        await this.record(ctx, 'REGENERATED', gate, j.id, `Autopilot asked for new takes of chunk(s) ${numbers.join(', ')} of ${artifact.label}`);
        return null;
      }
      case 'STORYBOARD': {
        const named = beatsOf(fixes, artifact.facts.beatOfShot ?? {}, artifact.beatKeys ?? []);
        const beatKeys = (named.length ? named : (artifact.beatKeys ?? [])).slice(0, 40);
        if (!beatKeys.length) throw new DomainError('the storyboard has no beat to re-plan', 409, 'CONFLICT');
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'the storyboard re-plan');
        await storyboards.regenerateBeats(artifact.id, { beatKeys, instructions: brief.slice(0, 2000), expectedVersion: version, confirm: true }, AUTOPILOT_ACTOR);
        return null;
      }
      default:
        throw new DomainError(`${JUDGE_GATE_LABELS[gate]} is a person's gate`, 409, 'CONFLICT');
    }
  }

  /**
   * A commission's one further research round (§3.2), within the budget: the decision's brief (the record's, whole —
   * not the fixes it was split into for the judgement) is appended to the project's editorial brief, which the
   * research reads without changing what its read cache is keyed on; the research gate is rejected as the Judge,
   * which takes the project back to RESEARCHING; RESEARCH is queued. Appending is idempotent, and a stop between the
   * rejection and the job is covered by the Director, which ensures RESEARCH for a RESEARCHING story with no job.
   */
  private async moreResearch(ctx: Ctx, artifact: GateArtifact, j: Judgement, fixes: readonly JudgeFix[], commission: CommissionRecord | null): Promise<{ what: string }> {
    const { projects, db } = this.deps;
    const { project } = ctx;
    await this.budget(ctx, 'RESEARCH', await researchEstimateUsd(db, project.id), 'a further research round');
    const brief = (commission?.brief ?? '').trim() || fixes.map((f) => f.instruction).join(' ').trim() || j.summary;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM projects WHERE id = ${project.id}::uuid FOR UPDATE`;
      const row = await tx.project.findUniqueOrThrow({ where: { id: project.id }, select: { metadata: true } });
      const metadata = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? (row.metadata as Record<string, unknown>) : {};
      const briefs = Array.isArray(metadata.editorialBrief) ? metadata.editorialBrief.filter((b): b is string => typeof b === 'string') : [];
      if (briefs.includes(brief)) return;
      await tx.project.update({ where: { id: project.id }, data: { metadata: { ...metadata, editorialBrief: [...briefs, brief] } as Prisma.InputJsonValue } });
    });
    await projects.recordApproval(project.id, { gate: 'RESEARCH', decision: 'REJECTED', notes: `Judge (${j.rubricVersion}): more research — ${brief}`.slice(0, 5000), artifactId: artifact.id }, JUDGE_ACTOR);
    await projects.enqueueJob(project.id, { type: 'RESEARCH', input: {} }, AUTOPILOT_ACTOR);
    return { what: 'a further research round' };
  }

  // ── Starting the next stage ───────────────────────────────────────────────

  private async start(ctx: Ctx, step: JobStep, estimateUsd: number | null, go: () => Promise<string>): Promise<false> {
    await this.budget(ctx, step, estimateUsd, STAGE_NAMES[step]);
    const message = await go();
    this.starts.add(ctx.project.id);
    await this.record(ctx, 'STARTED', null, null, `${message} (about ${usd(estimateUsd ?? 0)})`, { step });
    return false;
  }

  /**
   * The whole-script narration with the channel's voice profile (the project's production profile when the channel has
   * none). Names that block it: a single film escalates, once; a member of an episode has the pronunciation pass decide
   * them first (§6.6: one call for the batch, within the budget), then narrates when none is left, and otherwise waits
   * without an escalation — the names the pass left are on its episode's one owner card.
   */
  private async startNarration(ctx: Ctx): Promise<false> {
    const { db, voice } = this.deps;
    const { project, channel } = ctx;
    const profile = channel?.voiceProfileFamilyId ? await familyCurrent(db, channel.voiceProfileFamilyId) : null;
    const request = { scope: { kind: 'FULL' as const }, ...(profile ? { profileId: profile.id } : {}) };
    let plan = await voice.plan(project.id, request, AUTOPILOT_ACTOR);
    const pass = project.kind === 'FILM' ? undefined : this.deps.pronunciations;
    if (plan.blocked && NAMES_BLOCK.test(plan.blocked) && pass) {
      const r = await pass.resolve(project.id, {
        language: plan.configuration.effective.language,
        terms: plan.unresolvedPronunciations,
        beforeCall: async () => {
          await this.budget(ctx, 'PRONOUNCE', PRONUNCIATION_ESTIMATE_USD, 'the pronunciation pass');
          this.worked(project.id);
        },
      });
      plan = await voice.plan(project.id, request, AUTOPILOT_ACTOR);
      if (plan.blocked && NAMES_BLOCK.test(plan.blocked)) {
        this.logger.info({ projectId: project.id, approved: r.approved.length, left: r.left.length, waiting: plan.unresolvedPronunciations.length, card: r.card?.key ?? null }, "names still block the member's narration: it waits for its episode's pronunciation card, or the pass's next batch");
        if (r.card?.written) this.nudge(ctx, 'names need the owner');
        // A try of the pass that failed left its note on the episode's frame: the Director is told, once per try.
        if (r.failed) this.nudge(ctx, `the pronunciation pass failed (try ${r.failed.attempt})`);
        return false;
      }
    }
    if (plan.blocked) {
      // KI-913: the voice account's block is one card per kind (the credits left change between looks, the card does
      // not), and the Autopilot plans the narration again by itself until the account lets it start.
      const account = ACCOUNT_BLOCK.test(plan.blocked);
      const key = account ? `voice-blocked:account-${plan.blocked === FREE_PLAN_BLOCK ? 'plan' : 'credits'}` : `voice-blocked:${plan.blocked.slice(0, 120)}`;
      const said = account ? `${plan.blocked} The Autopilot also looks again by itself every ${VOICE_ACCOUNT_AGAIN_MS / 60_000} minutes.` : plan.blocked;
      await this.escalate(ctx, 'VOICE', NAMES_BLOCK.test(plan.blocked) ? 'pronunciation' : 'narration-blocked', `The whole-script narration cannot start: ${said}`, key);
      if (account) this.lookAtAccountLater(project.id);
      return false;
    }
    const narration = plan;
    return this.start(ctx, 'VOICE', narration.estimate.estimatedCostUsd, async () => {
      const { run } = await voice.createRun(project.id, { ...request, selectionRevision: narration.configuration.selectionRevision, confirm: true }, AUTOPILOT_ACTOR);
      return `Autopilot started the whole-script narration (voice run ${run}, ${narration.profile.name} v${narration.profile.version}${profile ? ', the channel\'s voice profile' : ''}, ${narration.estimate.characters} characters)`;
    });
  }

  /** The storyboard of the whole film, on the narration the VOICE gate approved. */
  private async startStoryboard(ctx: Ctx): Promise<false> {
    const { db, storyboards } = this.deps;
    const { project } = ctx;
    const gate = await db.approval.findFirst({ where: { projectId: project.id, gate: 'VOICE', decision: 'APPROVED' }, orderBy: { createdAt: 'desc' }, select: { voiceAssembly: { select: { id: true, runId: true } } } });
    if (!gate?.voiceAssembly) {
      await this.escalate(ctx, 'STORYBOARD', 'no-narration', 'No narration is approved at the VOICE gate: the storyboard is planned on it', `no-narration:${project.phaseSeq}`);
      return false;
    }
    const production = await storyboards.production(project.id);
    return this.start(ctx, 'VISUAL_PLAN', await stepEstimateUsd(db, project.id, 'VISUAL_PLAN'), async () => {
      await storyboards.generate(project.id, { narration: { runId: gate.voiceAssembly!.runId, assemblyId: gate.voiceAssembly!.id }, selectionRevision: production.revision, confirm: true }, AUTOPILOT_ACTOR);
      return 'Autopilot started the storyboard of the whole film on the approved narration';
    });
  }

  /**
   * The animated render of the approved storyboard (once: a finished render is Gate 2, a person's; a story's is its
   * episode's segment). A story of an episode waits while another story of its episode renders (§6.7: one render per
   * episode at a time), a planned wait: the check and the request are one turn under the episode's render lock, so two
   * stories advanced at once never both start.
   */
  private async startRender(ctx: Ctx): Promise<false> {
    const { db, animation } = this.deps;
    const { project } = ctx;
    const approved = await db.storyboard.findFirst({ where: { projectId: project.id, ...APPROVED_WHOLE_BOARD }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    if (!approved) return false;
    const renders = await db.animationRender.findMany({ where: { storyboardId: approved.id }, orderBy: { createdAt: 'desc' }, include: { job: { select: { status: true, error: true, attempts: true, input: true } } } });
    let again: { id: string; fixes: Record<string, string[]> | null } | null = null;
    if (renders.length) {
      const last = renders[0]!;
      const failed = last.status === 'FAILED' || last.job?.status === 'FAILED' || last.job?.status === 'CANCELLED';
      // KI-510: a story of an episode whose render failed is rendered again once its owner asked for it on the episode's
      // hold ("Render it again"), once per failed render, by the same request and budget checks as its first render, and
      // with the fixes the failed render was asked with (the Judge's, or the owner's "Fix this" at the first story's stop).
      if (failed && last.status !== 'SUCCEEDED' && (await this.renderAgainAsked(ctx, last.id))) again = { id: last.id, fixes: renderFixesOf(last.job?.input) };
      else {
        if (failed) await this.escalate(ctx, null, 'render-failed', renderFailedMessage(ctx, approved.version, last), `render-failed:${last.id}`);
        if (last.status === 'SUCCEEDED') return this.judgeRender(ctx);
        return false;
      }
    }
    const episodeId = project.kind === 'EPISODE_STORY' ? project.episodeId : null;
    if (episodeId && (await this.renderingStory(episodeId, project.id))) return this.holdRender(ctx);
    const estimate = await animation.estimate(project.id, approved.id, approved.version);
    if (estimate.blocked) {
      await this.escalate(ctx, null, 'render-blocked', `The animated render cannot start: ${estimate.blocked}`, `render-blocked:${approved.id}:${estimate.blocked.slice(0, 80)}`);
      return false;
    }
    const check = await this.budget(ctx, 'ANIMATION_RENDER', estimate.totalUsd, 'the animated render');
    const ceiling = await this.renderCeiling(ctx, estimate.totalUsd, 'the animated render');
    const maxCostUsd = renderMaxCostUsd(Math.min(ceiling.usd, check.remainingUsd), estimate.totalUsd ?? 0);
    const request = () =>
      this.start(ctx, 'ANIMATION_RENDER', estimate.totalUsd, async () => {
        await animation.render(project.id, { storyboardId: approved.id, version: approved.version, confirm: true, maxCostUsd }, AUTOPILOT_ACTOR, again?.fixes ? { fixes: again.fixes } : undefined);
        const said = again ? ` again, as its owner asked after render ${again.id} failed${again.fixes ? ', with the fixes it was asked with' : ''}` : '';
        return `Autopilot requested the animated render of storyboard v${approved.version}${said} (ceiling ${usd(maxCostUsd)}${ceiling.source === 'channel' ? ", the channel's cap per render" : ''})`;
      });
    return episodeId ? this.inRenderTurn(ctx, episodeId, request) : request();
  }

  /**
   * The episode's render turn: looked at again and requested under one lock, held only for the request itself. The
   * lock is tried, never waited for: a story that finds it taken (another story of the episode is asking for its render
   * at this moment) holds its render like one that finds a render running, so no connection is kept while it waits.
   */
  private inRenderTurn(ctx: Ctx, episodeId: string, request: () => Promise<false>): Promise<false> {
    return this.deps.db.$transaction(
      async (tx) => {
        const [turn] = await tx.$queryRaw<{ free: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`episode-render:${episodeId}`}, 0)) AS free`;
        if (!turn?.free) return this.holdRender(ctx, true);
        if (await this.renderingStory(episodeId, ctx.project.id)) return this.holdRender(ctx);
        return request();
      },
      { maxWait: 20_000, timeout: 60_000 },
    );
  }

  /** Another story of the episode whose animated render is queued or running (its project's id), if any. */
  private async renderingStory(episodeId: string, projectId: string): Promise<string | null> {
    const job = await this.deps.db.job.findFirst({
      where: { type: 'ANIMATION_RENDER', status: { in: ['QUEUED', 'RUNNING'] }, projectId: { not: projectId }, project: { episodeId, kind: 'EPISODE_STORY' } },
      select: { projectId: true },
    });
    return job?.projectId ?? null;
  }

  /**
   * Whether the owner asked for this failed render of a story to be rendered again (KI-510): its Autopilot escalated it
   * (render-failed, keyed on the render), the episode's Director held the episode for that escalation (member-escalated),
   * and the owner answered that hold with its "Render it again" (CONTINUE). A hold the Director cleared itself (the story
   * moved on) is not the owner's answer. A single film's render is rendered again from its Animation page.
   */
  private async renderAgainAsked(ctx: Ctx, renderId: string): Promise<boolean> {
    const { db } = this.deps;
    if (!ctx.episode || ctx.project.kind !== 'EPISODE_STORY') return false;
    const escalated = await db.projectEvent.findMany({
      where: { projectId: ctx.project.id, type: EVENT.AUTOPILOT_ACTION, AND: [{ data: { path: ['action'], equals: 'ESCALATED' } }, { data: { path: ['key'], equals: `render-failed:${renderId}` } }] },
      select: { id: true },
    });
    if (!escalated.length) return false;
    const frame = ctx.episode.frameProjectId;
    const holds = await db.projectEvent.findMany({ where: { projectId: frame, type: EPISODE_ESCALATED, OR: escalated.map((e) => ({ data: { path: ['key'], equals: `${MEMBER_ESCALATED}${ctx.project.id}:${e.id}` } })) }, select: { id: true } });
    if (!holds.length) return false;
    const answer = await db.projectEvent.findFirst({
      where: { projectId: frame, type: EPISODE_RESUMED, AND: [{ data: { path: ['action'], equals: 'CONTINUE' } }, { NOT: { data: { path: ['by'], equals: DIRECTOR_ACTOR } } }], OR: holds.map((h) => ({ data: { path: ['escalationId'], equals: h.id } })) },
      select: { id: true },
    });
    return !!answer;
  }

  private holdRender(ctx: Ctx, asking = false): false {
    this.logger.debug({ projectId: ctx.project.id, episodeId: ctx.project.episodeId, asking }, `another story of the episode is ${asking ? 'asking for its render' : 'rendering'}: this story's render waits its turn`);
    // The other story may not get its render after all (its budget, say): the Director is told, and looks at its stories again.
    if (asking) this.nudge(ctx, 'the render turn was taken');
    return false;
  }

  /** Whether the project was started from an idea the person approved at Gate 1. */
  private async fromApprovedIdea(projectId: string): Promise<boolean> {
    return !!(await this.deps.db.channelIdea.findFirst({ where: { projectId, status: 'STARTED' }, select: { id: true } }));
  }

  /**
   * L0, or the kill switch off: the Judge's advice on the newest finished render, once. Never on a render Gate 2 has
   * decided (approved for publishing, or the project past it); at most RENDER_ADVICE_TRIES tries per render, an hour
   * apart, each claimed in the database before the call (claimAdvice), so a Judge that cannot answer is recorded and
   * not asked again on every nudge, and two processes never ask at once.
   *
   * KI-910: advice the Judge gave on an episode's story whose activity line was never written (the process stopped
   * between the two, or the owner asked the Judge from the Animation page) has it written here, once: the episode
   * offers the render to its owner from that line (renderAdvice), so without it the render could never be kept.
   * `again` is a nudge that is not the render's own (L0): nothing is asked while a job of the project runs, and only
   * about a story of an episode (its episode waits on the look) or a render whose look was tried before and promised
   * again.
   */
  private async adviseOnRender(ctx: Ctx, again = false): Promise<void> {
    const { db, judge } = this.deps;
    const { project } = ctx;
    const artifact = await loadGateArtifact(this.deps, project.id, 'ANIMATION');
    if (!artifact) return;
    const judged = await db.judgement.findFirst({ where: { projectId: project.id, gate: 'ANIMATION', artifactId: artifact.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, verdict: true, summary: true, advisory: true } });
    if (judged) {
      if (project.kind !== 'EPISODE_STORY' || !judged.advisory || (await this.gate2Decided(project, artifact.id))) return;
      const said = await db.projectEvent.findFirst({ where: { projectId: project.id, type: EVENT.AUTOPILOT_ACTION, AND: [{ data: { path: ['action'], equals: 'ADVISED' } }, { data: { path: ['judgementId'], equals: judged.id } }] }, select: { id: true } });
      if (!said) await this.record(ctx, 'ADVISED', 'ANIMATION', judged.id, `Judge on ${artifact.label}: ${judged.verdict} — ${short(judged.summary, 600)}`);
      return;
    }
    if (await this.gate2Decided(project, artifact.id)) return;
    if (again) {
      if (await db.job.findFirst({ where: { projectId: project.id, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } })) return;
      const tried = project.kind === 'EPISODE_STORY' || !!(await db.projectEvent.findFirst({ where: { projectId: project.id, type: RENDER_ADVICE_EVENT, data: { path: ['renderId'], equals: artifact.id } }, select: { id: true } }));
      if (!tried) return;
    }
    // A member whose cap cannot be known is not judged (escalated once), and no try is used up on it.
    let options: JudgeOptions;
    try {
      options = await this.judgeOptions(ctx, true, artifact);
    } catch (err) {
      if (err instanceof BudgetRefused) return;
      throw err;
    }
    const attempt = await this.claimAdvice(project.id, artifact);
    if (attempt === null) return;
    try {
      const r = await judge.judge(project.id, 'ANIMATION', options);
      if (r) await this.record(ctx, 'ADVISED', 'ANIMATION', r.judgement.id, `Judge on ${artifact.label}: ${r.judgement.verdict} — ${short(r.judgement.summary, 600)}`);
    } catch (err) {
      if (!(err instanceof JudgeUnavailableError)) throw err;
      const next = attempt < RENDER_ADVICE_TRIES ? 'it is asked again in an hour at the earliest' : 'it is not asked again on its own: ask it about the render from the Animation page';
      await db.projectEvent.create({ data: { projectId: project.id, type: RENDER_ADVICE_EVENT, message: `The Judge could not advise on ${artifact.label} (try ${attempt} of ${RENDER_ADVICE_TRIES}): ${short(err.message)}; ${next}`.slice(0, 2000), data: { renderId: artifact.id, attempt, outcome: 'FAILED' } } });
      this.logger.warn({ projectId: project.id, renderId: artifact.id, attempt, err: err.message }, 'the Judge could not advise on the render');
    }
  }

  /** Whether Gate 2 has decided the render: approved for publishing (a publication that has not failed), or the project is past it. */
  private async gate2Decided(project: Project, renderId: string): Promise<boolean> {
    if (project.status === 'APPROVED' || project.status === 'PUBLISHED') return true;
    return !!(await this.deps.db.publication.findFirst({ where: { renderId, status: { not: 'FAILED' } }, select: { id: true } }));
  }

  /**
   * Claims the next try for the Judge's advice on a render: its number, or null when it is judged already, was tried
   * RENDER_ADVICE_TRIES times, was tried within RENDER_ADVICE_RETRY_MS, or another process is claiming it right now.
   * The claim is an activity line written under a transaction-scoped advisory lock on the render, so it holds across
   * processes without keeping a connection open during the Judge's call.
   */
  private async claimAdvice(projectId: string, artifact: GateArtifact): Promise<number | null> {
    return this.deps.db.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`judge-render-advice:${artifact.id}`}, 0)) AS locked`;
      if (!lock?.locked) return null;
      if (await tx.judgement.findFirst({ where: { projectId, gate: 'ANIMATION', artifactId: artifact.id }, select: { id: true } })) return null;
      const tries = await tx.projectEvent.findMany({
        where: { projectId, type: RENDER_ADVICE_EVENT, AND: [{ data: { path: ['renderId'], equals: artifact.id } }, { data: { path: ['outcome'], equals: 'ASKED' } }] },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (tries.length >= RENDER_ADVICE_TRIES) return null;
      if (tries[0] && Date.now() - tries[0].createdAt.getTime() < RENDER_ADVICE_RETRY_MS) return null;
      const attempt = tries.length + 1;
      await tx.projectEvent.create({ data: { projectId, type: RENDER_ADVICE_EVENT, message: `The autopilot asked the Judge for its advice on ${artifact.label} (try ${attempt} of ${RENDER_ADVICE_TRIES})`, data: { renderId: artifact.id, attempt, outcome: 'ASKED' } } });
      return attempt;
    });
  }

  /**
   * The ANIMATION gate: the finished render is judged before it reaches the person (Gate 2 stays theirs). A pass is
   * reported as ready for the person, never approved on their behalf; an escalation is theirs in the Judge's words.
   * A finished render is never rendered again on its own (the channel owner's decision, SEND_BACK_LIMITS.ANIMATION is
   * 0): a send-back, the model's or one recorded before that decision, goes to the person with what the Judge found
   * listed shot by shot (render-faults), for them to keep the render or re-plan those shots in the storyboard.
   */
  private async judgeRender(ctx: Ctx): Promise<false> {
    const { db, judge } = this.deps;
    const { project } = ctx;
    const artifact = await loadGateArtifact(this.deps, project.id, 'ANIMATION');
    if (!artifact) return false;
    const existing = await db.judgement.findFirst({ where: { projectId: project.id, gate: 'ANIMATION', artifactId: artifact.id }, orderBy: { createdAt: 'desc' } });
    if (existing && (await this.actionOn(project.id, existing.id))) return false;
    let j: Judgement;
    if (existing) j = existing;
    else {
      try {
        const r = await judge.judge(project.id, 'ANIMATION', await this.judgeOptions(ctx, !this.enabled, artifact));
        if (!r) return false;
        j = r.judgement;
      } catch (err) {
        if (err instanceof BudgetRefused) return false;
        if (!(err instanceof JudgeUnavailableError)) throw err;
        await this.escalate(ctx, 'ANIMATION', 'judge-unavailable', `${err.message}. Watch the render yourself`, `unavailable:${artifact.id}`);
        return false;
      }
    }
    if (!this.enabled) {
      await this.record(ctx, 'ADVISED', 'ANIMATION', j.id, `Judge advised ${j.verdict} on ${artifact.label}; the autopilot is off, so it is yours: ${short(j.summary)}`);
      return false;
    }
    if (j.verdict === 'PASS' && project.kind === 'EPISODE_STORY') {
      // A story's render is its episode's segment: nothing is packaged and there is no Gate 2 for it (§1.5). The
      // Director derives the segment and the catalogue row from this action, and is told now.
      await this.record(ctx, 'APPROVED', 'ANIMATION', j.id, `Judge passed ${artifact.label}${j.score !== null ? ` (${j.score.toFixed(1)}/10)` : ''}: the story segment is ready for its episode — ${short(j.summary, 500)}`, { segment: true });
      this.nudge(ctx, 'story segment ready');
      return false;
    }
    if (j.verdict === 'PASS') {
      if (ctx.nativeOrder === 'running') {
        await this.record(ctx, 'APPROVED', 'ANIMATION', j.id, 'Judge passed the commissioned film. Private delivery checks are still required.');
        return false;
      }
      // Packaged before it reaches the person (title options, description with chapters, thumbnail), within the budget.
      let packaged = '';
      if (this.deps.packager) {
        try {
          await this.budget(ctx, 'PACKAGE', packagingEstimateUsd((await resolveChannelConfig(db, project.id)).profile.publishing), 'packaging');
          await this.deps.packager.package(project.id);
          packaged = ', packaged (titles, description, thumbnail)';
        } catch (err) {
          if (err instanceof BudgetRefused) packaged = `; not packaged: ${err.message}; package it from the Inbox if you choose to spend it`;
          else packaged = `; packaging failed (${short(err instanceof Error ? err.message : String(err), 200)}): package it from the Inbox`;
        }
      }
      await this.record(ctx, 'APPROVED', 'ANIMATION', j.id, `Judge passed ${artifact.label}${j.score !== null ? ` (${j.score.toFixed(1)}/10)` : ''}${packaged}: it is ready for you to watch (Gate 2) — ${short(j.summary, 500)}`);
      return false;
    }
    if (j.verdict === 'ESCALATE') {
      await this.escalated(ctx, 'ANIMATION', j.id, judgeEscalationCode(j), `Judge escalated ${artifact.label} to you: ${escalationSaid(j)}`);
      return false;
    }
    // A send-back: never a new render, the person decides what the Judge found.
    await this.escalated(ctx, 'ANIMATION', j.id, 'render-faults', renderFaultsMessage(artifact.label, (j.fixes ?? []) as unknown as JudgeFix[], j.summary));
    return false;
  }

  /** VOICE_REVIEW: every current take that passes voice QA approved as the Judge (false: nothing to approve, it was escalated). */
  private async approvePassingTakes(ctx: Ctx): Promise<boolean> {
    const { voice } = this.deps;
    const { project } = ctx;
    const run = await this.fullRun(project.id);
    if (!run) {
      await this.escalate(ctx, 'VOICE', 'no-narration', 'There is no whole-script narration of the approved script to approve: narrate the whole script', `no-full-run:${project.phaseSeq}`);
      return false;
    }
    const r = await voice.approveAll(run.id, JUDGE_ACTOR);
    // Nobody has heard them: the log says which are worth it, so that a person can (KI-973).
    const listen = takesToHearText(r);
    const rest = `${r.skipped ? `; ${r.skipped} fail it` : ''}${listen ? `. Worth a listen: ${listen}` : ''}`;
    const message = `Judge approved ${r.approved} take(s) of voice run ${run.number} that pass voice QA${rest}`;
    if (r.approved) await this.record(ctx, 'APPROVED', 'VOICE', null, message, { runId: run.id, takes: r.approved });
    return true;
  }

  private async fullRun(projectId: string) {
    const approved = await this.deps.db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!approved) return null;
    return this.deps.db.voiceRun.findFirst({ where: { projectId, scriptId: approved.id, kind: 'FULL' }, orderBy: { number: 'desc' }, select: { id: true, number: true } });
  }

  /** New takes of `n` chunks: the run's recorded spend per take so far × n (nothing recorded: nothing). */
  private async takesEstimateUsd(runId: string, n: number): Promise<number> {
    const takes = await this.deps.db.voiceGeneration.count({ where: { runId } });
    const rows = await this.deps.db.$queryRaw<{ total: string | null }[]>`
      SELECT SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd, 0))::text AS total
        FROM voice_generations g JOIN provider_calls pc ON pc.id = g.provider_call_id WHERE g.run_id = ${runId}::uuid`;
    const spent = rows[0]?.total ? Number(rows[0].total) : 0;
    return takes ? (spent / takes) * n : 0;
  }

  // ── Budget, bounds and the activity log ───────────────────────────────────

  /**
   * The project's caps. A single film's: its channel's within the platform's. A member of an episode (§11.2): per
   * video, its episode's cap for it (a story: the cap per story snapshotted when the episode was pitched; the frame:
   * its reserve) plus the Director's grants to it; per render, its channel's within the platform's, as a film's. A
   * channel configuration that cannot be read is its own escalation (not a cost overrun) and BudgetRefused: nothing
   * paid starts on a budget nobody can read; nor on a member whose episode cannot be found.
   */
  private async caps(ctx: Ctx): Promise<Caps> {
    const { db, config } = this.deps;
    let caps: ProjectCaps;
    try {
      caps = await projectCaps(db, ctx.project.id, { videoUsd: config.capUsd, animationUsd: config.animationCeilingUsd });
    } catch (err) {
      if (!(err instanceof ChannelConfigError)) throw err;
      const reason = unreadableConfig(err.message);
      await this.escalate(ctx, null, 'config', sentence(reason), `config:${ctx.project.status}:${ctx.project.phaseSeq}`);
      throw new BudgetRefused(reason, 'config');
    }
    if (ctx.project.kind === 'FILM') return { videoUsd: caps.videoUsd, videoName: VIDEO_CAP_NAMES[caps.video], animationUsd: caps.animationUsd, animation: caps.animation };
    const member = await this.memberCapOrRefuse(ctx);
    return { videoUsd: member.usd, videoName: member.name, animationUsd: caps.animationUsd, animation: caps.animation };
  }

  /**
   * What the Judge is asked with: the level, the platform's cap and, for a member of an episode, the member's own cap
   * (its call is checked against it). A member whose cap cannot be known is refused (BudgetRefused, escalated once):
   * the Judge is not asked.
   */
  private async judgeOptions(ctx: Ctx, advisory: boolean, artifact: GateArtifact): Promise<JudgeOptions> {
    const member = ctx.project.kind === 'FILM' ? null : await this.memberCapOrRefuse(ctx);
    return { level: ctx.level, advisory, capUsd: this.deps.config.capUsd, artifact, ...(member ? { projectCap: member } : {}) };
  }

  /**
   * A member project's cap per video and how a refusal names it: its own cap plus the Director's grants to it
   * (grantsFor, §11.2). Null: its episode cannot be found. `unreadable`: a grant of the episode cannot be read, so the
   * cap is unknown (a budget never guesses) and nothing paid starts.
   */
  private async memberCap(ctx: Ctx): Promise<{ usd: number; name: string } | { unreadable: string } | null> {
    if (!ctx.episode) return null;
    let granted: number;
    try {
      granted = (await grantsFor(this.deps.db, ctx.episode.id)).get(ctx.project.id)?.usd ?? 0;
    } catch (err) {
      if (!unreadableGrant(err)) throw err;
      return { unreadable: `the episode's budget grants cannot be read (${err.message}): nothing paid starts on its members until the grant is repaired` };
    }
    const own = memberCapUsd(ctx.project.kind, ctx.episode);
    const name = `${ctx.project.kind === 'EPISODE_FRAME' ? "the episode's reserve for its frame" : "the episode's cap per story"}${granted > 0 ? `, ${usd(own)}, plus ${usd(granted)} granted to it` : ''}`;
    return { usd: microsToUsd(usdToMicros(own) + usdToMicros(granted)), name };
  }

  /** A member's cap, or the refusal (already escalated, once): its episode cannot be found (hold), or its grants cannot be read (config). */
  private async memberCapOrRefuse(ctx: Ctx): Promise<{ usd: number; name: string }> {
    const member = await this.memberCap(ctx);
    if (!member) throw new BudgetRefused(await this.orphaned(ctx), 'hold');
    if ('unreadable' in member) {
      await this.escalate(ctx, null, 'config', sentence(member.unreadable), `grants:${ctx.project.status}:${ctx.project.phaseSeq}`);
      throw new BudgetRefused(member.unreadable, 'config');
    }
    return member;
  }

  /** A member whose episode cannot be found goes nowhere: escalated once (code hold); returns the reason as a clause. */
  private async orphaned(ctx: Ctx): Promise<string> {
    const reason = "the project is a member of an episode that cannot be found: nothing starts on it until it is attached to its episode again, or archived";
    await this.escalate(ctx, null, 'hold', sentence(reason), `no-episode:${ctx.project.status}:${ctx.project.phaseSeq}`);
    return reason;
  }

  /** Spent so far + the step's estimate within the per-video cap, or an escalation (COST_OVERRUN) and BudgetRefused. */
  private async budget(ctx: Ctx, step: BudgetStep, estimateUsd: number | null, what: string) {
    const caps = await this.caps(ctx);
    const check = budgetCheck(await spentUsd(this.deps.db, ctx.project.id), estimateUsd, caps.videoUsd, what, caps.videoName);
    if (check.ok) return check;
    await this.escalate(ctx, null, 'budget', `Cost overrun: ${check.reason}`, `budget:${ctx.project.status}:${step}:${ctx.project.phaseSeq}`);
    throw new BudgetRefused(check.reason);
  }

  /** The most a render may be given (the per-render cap that applied), or an escalation and BudgetRefused when its estimate is above it. */
  private async renderCeiling(ctx: Ctx, estimateUsd: number | null, what: string): Promise<{ usd: number; source: ProjectCaps['animation'] }> {
    const caps = await this.caps(ctx);
    if (estimateUsd !== null && estimateUsd > caps.animationUsd) {
      const reason = `${what} (about ${usd(estimateUsd)}) is above the cap per render of ${usd(caps.animationUsd)} (${ANIMATION_CAP_NAMES[caps.animation]})`;
      await this.escalate(ctx, null, 'budget', `Cost overrun: ${reason}`, `render-cap:${ctx.project.status}:${ctx.project.phaseSeq}:${caps.animationUsd}`);
      throw new BudgetRefused(reason);
    }
    return { usd: caps.animationUsd, source: caps.animation };
  }

  /** Send-backs of this gate since its last approval (the selection's: since the story's). */
  private async sendBacks(projectId: string, gate: JudgeGate): Promise<number> {
    const last = await this.deps.db.approval.findFirst({ where: { projectId, gate: CYCLE_GATE[gate], decision: 'APPROVED' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    return this.deps.db.projectEvent.count({
      where: {
        projectId,
        type: EVENT.AUTOPILOT_ACTION,
        ...(last ? { createdAt: { gt: last.createdAt } } : {}),
        AND: [{ data: { path: ['action'], equals: 'SENT_BACK' } }, { data: { path: ['gate'], equals: gate } }],
      },
    });
  }

  /** What the autopilot did with a judgement (approved, sent back, escalated), if anything. */
  private async actionOn(projectId: string, judgementId: string): Promise<AutopilotAction | null> {
    const events = await this.deps.db.projectEvent.findMany({ where: { projectId, type: EVENT.AUTOPILOT_ACTION, data: { path: ['judgementId'], equals: judgementId } }, orderBy: { createdAt: 'desc' }, select: { data: true } });
    for (const e of events) {
      const action = (e.data as { action?: AutopilotAction }).action;
      if (action && ACTED.includes(action)) return action;
    }
    return null;
  }

  /**
   * An escalation that names no judgement, written once for the same situation (`key`): not again right after itself
   * (the autopilot's last action has the key, as it always was), and not again while any ESCALATED action since the
   * project came to its status has the key (§1.8), whatever was recorded after it.
   */
  private async escalate(ctx: Ctx, gate: JudgeGate | null, code: EscalationCode, message: string, key: string): Promise<void> {
    const { db } = this.deps;
    const where = { projectId: ctx.project.id, type: EVENT.AUTOPILOT_ACTION };
    const last = await db.projectEvent.findFirst({ where, orderBy: { createdAt: 'desc' }, select: { data: true } });
    if ((last?.data as { key?: string } | null)?.key === key) return;
    const seen = await db.projectEvent.findFirst({
      where: { ...where, createdAt: { gte: ctx.project.statusChangedAt }, AND: [{ data: { path: ['action'], equals: 'ESCALATED' } }, { data: { path: ['key'], equals: key } }] },
      select: { id: true },
    });
    if (seen) return;
    await this.escalated(ctx, gate, null, code, message, { key });
  }

  /** An ESCALATED action with its code (ESCALATION_CODES): what a dashboard groups escalations by. */
  private escalated(ctx: Ctx, gate: JudgeGate | null, judgementId: string | null, code: EscalationCode, message: string, extra: Record<string, unknown> = {}): Promise<void> {
    return this.write(ctx, 'ESCALATED', gate, judgementId, message, { code, ...extra });
  }

  /** One log line and one AUTOPILOT_ACTION event (an escalation: escalated(), which gives it its code). */
  private record(ctx: Ctx, action: Exclude<AutopilotAction, 'ESCALATED'>, gate: JudgeGate | null, judgementId: string | null, message: string, extra: Record<string, unknown> = {}): Promise<void> {
    return this.write(ctx, action, gate, judgementId, message, extra);
  }

  private async write(ctx: Ctx, action: AutopilotAction, gate: JudgeGate | null, judgementId: string | null, message: string, extra: Record<string, unknown>): Promise<void> {
    const { project } = ctx;
    this.worked(project.id);
    await this.deps.db.projectEvent.create({
      data: { projectId: project.id, type: EVENT.AUTOPILOT_ACTION, message: message.slice(0, 2000), data: { action, gate, judgementId, status: project.status, level: ctx.level, ...extra } as Prisma.InputJsonValue },
    });
    this.logger.info({ projectId: project.id, project: project.slug, action, gate, judgementId, status: project.status, ...extra }, message);
  }

  // ── State ─────────────────────────────────────────────────────────────────

  /** Where the autopilot stands on a project (the project page's next step). */
  async state(projectId: string): Promise<AutopilotStateView> {
    const { db, config } = this.deps;
    const ctx = await this.context(projectId);
    // The cap shown is the one that applies (the channel's when lower; a member of an episode: its episode's cap for
    // it plus its grants); one that cannot be read shows why, and no cap.
    const caps = await projectCaps(db, projectId, { videoUsd: config.capUsd, animationUsd: config.animationCeilingUsd }).catch((err: unknown) => {
      if (err instanceof ChannelConfigError) return err;
      throw err;
    });
    const spent = await spentUsd(db, projectId);
    const member = ctx && ctx.project.kind !== 'FILM' ? await this.memberCap(ctx) : null;
    const budget: AutopilotStateView['budget'] =
      caps instanceof ChannelConfigError
        ? { spentUsd: spent, capUsd: null, capError: sentence(unreadableConfig(caps.message)) }
        : member && 'unreadable' in member
          ? { spentUsd: spent, capUsd: null, capError: sentence(member.unreadable) }
          : member
            ? { spentUsd: spent, capUsd: member.usd, capSource: 'episode' }
            : { spentUsd: spent, capUsd: caps.videoUsd, capSource: caps.video };
    const base = { level: ctx?.level ?? 'L0', enabled: this.enabled, budget } as const;
    if (!ctx || effectiveLevel(ctx.level) === 'L0') return { ...base, state: 'OFF', stage: null, reason: null };
    const { project } = ctx;
    if (project.archivedAt) return { ...base, state: 'OFF', stage: null, reason: 'The project is archived: it is not in its episode any more, and nothing more happens on it.' };
    const gate = gateOf(project.status, project.kind);
    const stageOf = (s: ProjectStatus) => {
      const stage = STATUS_DEFINITIONS[s].stage;
      return stage ? STAGE_LABELS[stage].toLowerCase() : null;
    };
    const waiting = (stage: string | null, reason: string): AutopilotStateView => ({ ...base, state: 'WAITING', stage, reason });
    const story = project.kind === 'EPISODE_STORY';
    if (project.status === 'FAILED') {
      const stage = project.failedFromStatus ? stageOf(project.failedFromStatus) : null;
      if (story && project.failedFromStatus === 'RESEARCHING') return { ...base, state: 'WORKING', stage, reason: "The story's research failed: its episode decides whether it is replaced." };
      return waiting(stage, 'A job failed: retry it or rewind the project.');
    }
    if (ctx.nativeOrder === 'held') return waiting(null, 'This production is not authorised to advance.');
    if (gate && HUMAN_GATES.includes(gate) && ctx.nativeOrder !== 'running') return waiting(`Gate 1: ${JUDGE_GATE_LABELS[gate]}`, 'At L1 you approve the idea: the research dossier. The autopilot takes it from there.');
    const active = await db.job.findFirst({ where: { projectId, status: { in: ['QUEUED', 'RUNNING'] } }, orderBy: { createdAt: 'desc' }, select: { type: true } });
    if (active) return { ...base, state: 'WORKING', stage: active.type === 'ANIMATION_RENDER' ? 'animation' : stageOf(project.status), reason: null };
    if (project.status === 'STORYBOARD_APPROVED' && !story) {
      // KI-927: the film's own render; a finished preview is no finished video.
      const done = await db.animationRender.findFirst({ where: { projectId, status: 'SUCCEEDED', storyboard: { scope: 'FULL' } }, select: { id: true } });
      if (done) return waiting('Gate 2: the finished video', 'Watch the animated video and approve it: Gate 2 is yours (publishing comes later).');
    }
    const last = await db.projectEvent.findFirst({ where: { projectId, type: EVENT.AUTOPILOT_ACTION, createdAt: { gte: project.statusChangedAt } }, orderBy: { createdAt: 'desc' }, select: { message: true, data: true } });
    const lastAction = (last?.data as { action?: AutopilotAction } | null)?.action;
    if (lastAction === 'ESCALATED' || (!this.enabled && gate)) {
      const stage = gate ? JUDGE_GATE_LABELS[gate] : stageOf(project.status);
      return waiting(stage, lastAction === 'ESCALATED' ? last!.message : 'The autopilot is off (AUTOPILOT_ENABLED=false): the Judge only advises; decide the gate yourself.');
    }
    if (!this.enabled) return waiting(stageOf(project.status), 'The autopilot is off (AUTOPILOT_ENABLED=false): start the next step yourself.');
    // A member of an episode that waits where its episode is not ready for it: nobody's turn, so it is not WAITING.
    const hold = (await this.out(ctx)) ?? (gate ? null : memberHold({ kind: project.kind, status: project.status, episode: ctx.episode, candidate: ctx.candidate, projectId: project.id }));
    return { ...base, state: 'WORKING', stage: gate ? JUDGE_GATE_LABELS[gate] : stageOf(project.status), reason: hold ? `${sentence(hold)}, so nothing starts on it yet.` : null };
  }
}

const STAGE_NAMES: Readonly<Record<JobStep, string>> = {
  STORY_MINING: 'story mining',
  STORY_ARCHITECTURE: 'the story architecture',
  SCRIPT: 'the script',
  VOICE: 'the whole-script narration',
  VISUAL_PLAN: 'the storyboard',
  ANIMATION_RENDER: 'the animated render',
};
