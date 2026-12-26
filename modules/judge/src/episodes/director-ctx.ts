import {
  EPISODE_ESCALATED,
  EPISODE_RESUMED,
  EpisodeEscalatedData,
  EpisodeResumedData,
  EpisodeSettings,
  decidedByPerson,
  holdReasonOf,
  type EpisodeCandidateStatus,
  type EpisodeHoldChoice,
  type EpisodeHoldKind,
  type EpisodeResumeAction,
  type EpisodeSegmentStatus,
  type EpisodeStatus,
  type JobStatus,
  type JobType,
  type JudgeGate,
  type ProjectStatus,
} from '@docengine/core';
import { atTheirBoard, type Database, type Job, type Judgement, type Prisma, type Tx } from '@docengine/database';
import { EVENT, silentLogger, type Logger, type ProjectService } from '@docengine/pipeline';
import type { AnimationService } from '@docengine/animation';
import type { EscalationCode } from '../autopilot.ts';
import type { Judge } from '../judge.ts';
import type { Packager } from '../packaging.ts';
import { commissionRecordOf, type CommissionRecord } from '../commissioning.ts';
import { pendingPronunciations } from '../pronunciation.ts';
import { EpisodeBudgetUnreadableError, episodeBudget } from './budget.ts';
import { readNamed, type NamedState } from './named.ts';
import { EpisodePitchResult } from './pitch.ts';
import { EPISODE_EVENTS } from './service.ts';
import { recordEpisodeStatus } from './status-events.ts';
import { atItsRender, finishedWork, keepableEvent, renderFacts } from './steps/made.ts';

/**
 * What the EpisodeDirector's handlers decide on and act through (docs/design/ANTHOLOGY_EPISODES.md §1.8, §1.9): a
 * snapshot of the episode as it is stored (never anything remembered), and the few writes every handler shares —
 * ensureJob (a job of a type and key, whatever its phaseSeq), escalate (a typed hold; the status never changes),
 * setStatus (a conditional transition with its EPISODE_STATUS_CHANGED event), the lease's renewal before a paid call,
 * and judgementFor (a judgement looked up before the Judge is asked). Each handler is a pure decision on a snapshot
 * plus an apply that re-checks, in its own transaction, the precondition it decided on.
 */

/** Who the Director's writes are recorded as. */
export const DIRECTOR_ACTOR = 'director';

/** The code of a member's standing render advice (MemberSnap.advised, L0-EP): the Judge only advised on its render. */
export const JUDGE_ADVISED = 'judge-advised';

/** Who the Autopilot's own approvals are recorded as (autopilot.ts AUTOPILOT_ACTOR): never a person deciding a story. */
const AUTOPILOT_APPROVER = 'autopilot';

type Db = Database | Tx;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const ACTIVE: JobStatus[] = ['QUEUED', 'RUNNING'];

// ── The snapshot ─────────────────────────────────────────────────────────────

/** One story pitched for the episode, as the Director decides on it. */
export interface CandidateSnap {
  id: string;
  key: string;
  storyKey: string;
  status: EpisodeCandidateStatus;
  rank: number;
  title: string;
  subjectKey: string;
  subject: string;
  era: string;
  region: string;
  projectId: string | null;
  commissionScore: number | null;
  band: string | null;
}

/** A decisive COMMISSION judgement of a story (its record is not advisory). */
export interface CommissionSnap {
  judgementId: string;
  createdAt: Date;
  /** The dossier version judged. */
  dossierVersion: number | null;
  record: CommissionRecord;
  /** The Autopilot approved the research as the Judge after this judgement (an ACCEPTED story is in once this is true). */
  researchApproved: boolean;
}

/**
 * A story's newest decisive COMMISSION judgement when it decided nothing (the Judge escalated it, a pre-check stopped
 * it, or its record cannot be acted on): the Autopilot escalated it to a person, and the story waits at its research
 * gate until someone decides it (§3.2).
 */
export interface UndecidedCommissionSnap {
  judgementId: string;
  createdAt: Date;
  /** The dossier version judged. */
  dossierVersion: number | null;
  /** Its record (null: none was written, as for a pre-check). */
  record: CommissionRecord | null;
  /** Who approved the story's research after it (a person deciding the story on its own project; null: nobody yet). */
  approvedBy: string | null;
}

/** One story project of the episode. */
export interface MemberSnap {
  projectId: string;
  candidateId: string | null;
  candidateKey: string | null;
  title: string;
  status: ProjectStatus;
  failedFromStatus: ProjectStatus | null;
  archived: boolean;
  phaseSeq: number;
  /** Its Autopilot holds its lease now (it is acting on the project: a send-back between its approval and its job, say). */
  autopilotBusy: boolean;
  /** Job types QUEUED or RUNNING on it. */
  activeJobs: JobType[];
  /** Its newest RESEARCH job. */
  lastResearchJob: { id: string; status: JobStatus; error: string | null; completedAt: Date | null } | null;
  /** Its decisive COMMISSION judgements, oldest first. */
  commissions: CommissionSnap[];
  /** Its newest decisive COMMISSION judgement, when that one decided nothing (null: none, or it decided). */
  undecidedCommission: UndecidedCommissionSnap | null;
  /** The status of its STORY segment in the running order in force (null: it has none, as before ORDERING). */
  segmentStatus: EpisodeSegmentStatus | null;
  /** Its newest APPROVED story architecture and script (their runtime estimates; `byPerson`: a person approved it). */
  architecture: { version: number; estimatedSec: number | null; byPerson?: boolean } | null;
  script: { version: number; estimatedSec: number | null; byPerson?: boolean } | null;
  /** Its Autopilot's escalation that still stands (null or absent: none; see AutopilotEscalationSnap). */
  escalated?: AutopilotEscalationSnap | null;
  /**
   * The Judge's advice on its finished render that stands (L0-EP): the newest AUTOPILOT_ACTION since the project came to
   * its status is ADVISED at the ANIMATION gate (the channel is at L0, or the autopilot is off), so the Judge only
   * advised and nobody but its owner decides the render (null or absent: none). The code is `judge-advised`.
   */
  advised?: AutopilotEscalationSnap | null;
  /**
   * The Autopilot's event its owner can keep its newest finished render from (KI-968, steps/made.ts keepableEvent): the
   * escalation of that render, or the Judge's advice on it, whatever was written after it (null or absent: none, or its
   * storyboard is planned or reviewed again).
   */
  keepable?: string | null;
  /**
   * KI-984, read where there is such a render, and for story 1 (made first): when the story was last asked to be
   * rendered and whether that came to nothing; and the drawings the finished render was made without, in a sentence
   * (steps/made.ts renderFacts).
   */
  lastRender?: { at: Date; failed: boolean } | null;
  missing?: string | null;
  /** It has a finished narration or a finished render (KI-968, steps/made.ts), wherever its project stands now. */
  made?: boolean;
  /**
   * A person's approval of its research while no COMMISSION judgement decided it (L0-EP: at L0 the Judge does not judge
   * the commission, and the owner approves the research on the story's project): the person commissioned the story
   * (null or absent: none, or a decisive judgement exists).
   */
  researchApprovedBy?: { approvalId: string; by: string; at: Date } | null;
}

/**
 * A project's escalation by its Autopilot that still stands: the newest AUTOPILOT_ACTION since the project came to its
 * status is ESCALATED (the Autopilot's own reading of "it is yours now", Autopilot.state). It stands until the project
 * moves (a person decides it on its page, or a job starts on it) or the Autopilot acts on it again.
 */
export interface AutopilotEscalationSnap {
  /** The AUTOPILOT_ACTION event. */
  eventId: string;
  /** Its escalation code (ESCALATION_CODES). */
  code: string;
  /** The gate it is about (null: none, as a failed job's). */
  gate: JudgeGate | null;
  /** The Autopilot's sentence. */
  message: string;
  createdAt: Date;
  /** The judgement it acted on (null or absent: none, as a failed job's): a render's, for the owner to keep it as it is. */
  judgementId?: string | null;
}

/** One EPISODE_PITCH job of the episode (on its frame project). */
export interface PitchJobSnap {
  id: string;
  status: JobStatus;
  mode: 'INITIAL' | 'TOP_UP' | 'NAMED' | null;
  /** A NAMED job: the number of the story the owner named that it looks for (null or absent: another mode). */
  named?: number | null;
  error: string | null;
  createdAt: Date;
  completedAt: Date | null;
  /** The job's result (a SUCCEEDED job's; null when it cannot be read). */
  result: EpisodePitchResult | null;
}

/** One escalation of the episode (EPISODE_ESCALATED). */
export interface EscalationSnap {
  id: string;
  key: string;
  kind: EpisodeHoldKind;
  code: string;
  createdAt: Date;
  /** KI-968: it offered to give a story over its share more (GRANT): there was room in the episode's budget then. */
  offersGrant?: boolean;
}

/** One cleared hold (EPISODE_RESUMED): the owner's choice. */
export interface ResumeSnap {
  id: string;
  action: EpisodeResumeAction;
  /** The key of the escalation it answered (null: none is named, or it cannot be found). */
  escalationKey: string | null;
  candidateKey: string | null;
  kind: EpisodeHoldKind | null;
  code: string | null;
  createdAt: Date;
  /** Who answered it: the owner, or the Director when the facts answered it (DIRECTOR_ACTOR; absent: not read). */
  by?: string | null;
  /** The owner's words with it (null or absent: none): CHANGE carries what to change (PILOT-SAFE-1). */
  note?: string | null;
  /** KI-1008: the finished story its owner kept with this answer, at "Watch story n" (its project; absent: none). */
  keptStory?: string;
}

/** The episode's budget as the Director reads it: its committed cost, or why it cannot be read (an unreadable grant). */
export type BudgetSnap = { committedUsd: number; capUsd: number; headroomUsd: number; storyCapUsd: number } | { unreadable: string };

/** The episode as it is stored, when the Director looks. */
export interface EpisodeSnapshot {
  now: Date;
  episode: {
    id: string;
    channelId: string;
    channel: { name: string; status: string; autonomyLevel?: string };
    guideVersion: number;
    status: EpisodeStatus;
    theme: string;
    storiesTarget: number;
    /** The count it was pitched with (EPISODE_CREATED's data.storiesTarget), never raised. */
    pitchedStories: number;
    frameProjectId: string;
    orderVersion: number;
    replacementsUsed: number;
    repitchesUsed: number;
    holdReason: string | null;
    heldAt: Date | null;
    storyCapUsd: number;
    episodeCapUsd: number;
    /** The settings snapshot (null: it cannot be read). */
    settings: EpisodeSettings | null;
    /**
     * "Make one story first" (PILOT-SAFE-1, SW-040; absent: off): only the first story is made until the owner has read
     * its script and watched it finished (steps/first-story.ts). `firstStoryProjectId`: the story whose script the
     * owner passed (its Autopilot takes it on past the episode's waits); `restStartedAt`: "Make the rest".
     * KI-1008: where the owner asks for one story next instead, `firstStoryProjectId` is empty until that story's script
     * is approved, then that story; `restStartedAt` is set once the last one is asked for.
     */
    oneStoryFirst?: boolean;
    firstStoryProjectId?: string | null;
    restStartedAt?: Date | null;
    /** With the option on: the commissions that were not replacements (EPISODE_STORY_COMMISSIONED, kind COMMISSION, replacement false). */
    firstCommissions?: number;
  };
  /**
   * The frame project (escalated: its Autopilot's escalation that still stands; null or absent: none; phaseSeq: its
   * phase run, which a new run of a step moves on, as an L0 frame hold's key carries it, steps/frame-l0.ts; absent: not
   * read).
   */
  frame: { status: ProjectStatus; archived: boolean; activeJobs: JobType[]; escalated?: AutopilotEscalationSnap | null; phaseSeq?: number };
  /** By rank, then key. */
  candidates: CandidateSnap[];
  members: MemberSnap[];
  /** Oldest first. */
  pitchJobs: PitchJobSnap[];
  /** The stories the owner named, as they stand (named.ts; null: the episode was pitched without any). */
  named: NamedState | null;
  /** The ledger's decision keys already written for the episode. */
  ledgerKeys: string[];
  /** Oldest first. */
  escalations: EscalationSnap[];
  /** Oldest first. */
  resumes: ResumeSnap[];
  budget: BudgetSnap;
  /** The names the pronunciation pass left for the owner on the episode's open projects, still not approved (absent: none read). */
  names?: PendingNameSnap[];
}

/** A name the pronunciation pass left for the owner (pronunciation.ts pendingPronunciations): its member's narration waits for it. */
export interface PendingNameSnap {
  projectId: string;
  role: 'FRAME' | 'STORY';
  title: string;
  term: string;
  /** Why the pass left it ("the pass is 60% sure, under the 85% it needs"). */
  reason: string;
}

const keyNumber = (key: string) => Number(key.slice(1)) || 0;

/** The commissions of an episode made one story first that were not replacements (its slots opened so far, filled once each). */
async function firstCommissionsOf(db: Database, frameProjectId: string): Promise<number> {
  const rows = await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: 'EPISODE_STORY_COMMISSIONED' }, select: { data: true } });
  return rows.filter((r) => {
    const d = r.data as { kind?: unknown; replacement?: unknown } | null;
    return d?.kind === 'COMMISSION' && d.replacement === false;
  }).length;
}

/**
 * The story architectures and scripts of these stories that a person approved, by id (KI-968): the episode's shortest
 * length throws neither away (belowFloor's callers). The newest approval of each says whose it is.
 */
export async function approvedByPeople(db: Db, projectIds: readonly string[]): Promise<Set<string>> {
  const rows = await db.approval.findMany({
    where: { projectId: { in: [...projectIds] }, gate: { in: ['STORY', 'SCRIPT'] }, decision: 'APPROVED' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { gate: true, storyId: true, scriptId: true, decidedBy: true },
  });
  const by = new Map(rows.map((a) => [a.gate === 'STORY' ? a.storyId : a.scriptId, a.decidedBy]));
  return new Set([...by].flatMap(([id, who]) => (id && decidedByPerson(who) ? [id] : [])));
}

/** The episode as it is stored now (null: it does not exist). One query at a time. */
export async function loadSnapshot(db: Database, episodeId: string, now: Date = new Date()): Promise<EpisodeSnapshot | null> {
  const e = await db.episode.findUnique({ where: { id: episodeId }, include: { channel: { select: { name: true, status: true, autonomyLevel: true } }, channelGuide: { select: { version: true } } } });
  if (!e) return null;
  const settings = EpisodeSettings.safeParse(e.settings);
  const created = await db.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: EPISODE_EVENTS.CREATED }, orderBy: { createdAt: 'asc' }, select: { data: true } });
  const pitched = Number((created?.data as { storiesTarget?: unknown } | null)?.storiesTarget);
  const frame = await db.project.findUnique({ where: { id: e.frameProjectId }, select: { status: true, archivedAt: true, statusChangedAt: true, phaseSeq: true } });
  const frameJobs = await db.job.findMany({ where: { projectId: e.frameProjectId }, select: { id: true, type: true, status: true, input: true, error: true, result: true, createdAt: true, completedAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const candidates = await db.episodeCandidate.findMany({ where: { episodeId }, orderBy: [{ rank: 'asc' }, { createdAt: 'asc' }] });
  candidates.sort((a, b) => a.rank - b.rank || keyNumber(a.candidateKey) - keyNumber(b.candidateKey));
  const stored = await db.project.findMany({ where: { episodeId, kind: 'EPISODE_STORY' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, title: true, status: true, failedFromStatus: true, archivedAt: true, phaseSeq: true, autopilotLeaseUntil: true, statusChangedAt: true } });
  // KI-992: a story whose whole storyboard was approved as a preview stands at its approved storyboard, not before it.
  const projects = await atTheirBoard(db, stored);
  const ids = projects.map((p) => p.id);
  const jobs = ids.length ? await db.job.findMany({ where: { projectId: { in: ids } }, select: { id: true, projectId: true, type: true, status: true, error: true, completedAt: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) : [];
  const judgements = ids.length ? await db.judgement.findMany({ where: { projectId: { in: ids }, gate: 'COMMISSION', advisory: false }, select: { id: true, projectId: true, createdAt: true, artifactVersion: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) : [];
  const recorded = judgements.length
    ? await db.projectEvent.findMany({ where: { projectId: { in: ids }, type: EVENT.JUDGEMENT_RECORDED, OR: judgements.map((j) => ({ data: { path: ['judgementId'], equals: j.id } })) }, select: { data: true }, orderBy: { createdAt: 'asc' } })
    : [];
  const records = new Map<string, CommissionRecord>();
  for (const r of recorded) {
    const id = (r.data as { judgementId?: unknown } | null)?.judgementId;
    const record = commissionRecordOf(r.data);
    if (typeof id === 'string' && record && !records.has(id)) records.set(id, record);
  }
  const approvals = ids.length ? await db.approval.findMany({ where: { projectId: { in: ids }, gate: 'RESEARCH', decision: 'APPROVED' }, select: { id: true, projectId: true, createdAt: true, decidedBy: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) : [];
  const architectures = ids.length ? await db.storyArchitecture.findMany({ where: { projectId: { in: ids }, status: 'APPROVED' }, select: { id: true, projectId: true, version: true, estimatedDurationSec: true } }) : [];
  const scripts = ids.length ? await db.script.findMany({ where: { projectId: { in: ids }, status: 'APPROVED' }, select: { id: true, projectId: true, version: true, estimatedDurationSec: true } }) : [];
  const theirs = ids.length ? await approvedByPeople(db, ids) : new Set<string>();
  const newest = <T extends { projectId: string; version: number }>(rows: T[], projectId: string) => rows.filter((r) => r.projectId === projectId).sort((a, b) => b.version - a.version)[0] ?? null;
  const segments = ids.length ? await db.episodeSegment.findMany({ where: { episodeId, orderVersion: e.orderVersion, role: 'STORY', storyProjectId: { in: ids } }, select: { storyProjectId: true, status: true } }) : [];
  const ledger = await db.commissioningDecision.findMany({ where: { episodeId }, select: { decisionKey: true } });
  const events = await db.projectEvent.findMany({ where: { projectId: e.frameProjectId, type: { in: [EPISODE_ESCALATED, EPISODE_RESUMED] } }, select: { id: true, type: true, data: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const escalations = events.flatMap((ev) => {
    if (ev.type !== EPISODE_ESCALATED) return [];
    const d = EpisodeEscalatedData.safeParse(ev.data);
    if (!d.success) return [];
    const { key, kind, code, choices } = d.data;
    return [{ id: ev.id, key, kind, code, createdAt: ev.createdAt, offersGrant: choices.some((c) => c.action === 'GRANT') }];
  });
  const escalationKey = new Map(escalations.map((x) => [x.id, x.key]));
  /** The member's newest decisive commission, when it decided nothing (the Autopilot escalated it to a person). */
  const undecidedOf = (projectId: string): UndecidedCommissionSnap | null => {
    const newest = judgements.filter((j) => j.projectId === projectId).at(-1);
    if (!newest) return null;
    const record = records.get(newest.id) ?? null;
    if (record && !record.advisory && record.outcome !== null) return null;
    const approval = approvals.find((a) => a.projectId === projectId && a.createdAt >= newest.createdAt);
    return { judgementId: newest.id, createdAt: newest.createdAt, dossierVersion: newest.artifactVersion, record, approvedBy: approval?.decidedBy ?? null };
  };
  /**
   * A project's Autopilot escalation that still stands (AutopilotEscalationSnap; null: none), and the Judge's advice on
   * its finished render that stands (L0-EP: ADVISED at ANIMATION, with its judgement; null: none): the newest
   * AUTOPILOT_ACTION since the project came to its status says which, if either.
   */
  const standing = async (projectId: string, since: Date): Promise<{ escalated: AutopilotEscalationSnap | null; advised: AutopilotEscalationSnap | null }> => {
    const ev = await db.projectEvent.findFirst({ where: { projectId, type: EVENT.AUTOPILOT_ACTION, createdAt: { gte: since } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, message: true, data: true, createdAt: true } });
    const d = ev?.data as { action?: unknown; code?: unknown; gate?: unknown; judgementId?: unknown } | null | undefined;
    if (ev && d?.action === 'ESCALATED') {
      return { escalated: { eventId: ev.id, code: typeof d.code === 'string' && d.code ? d.code : 'judge-escalated', gate: typeof d.gate === 'string' ? (d.gate as JudgeGate) : null, message: ev.message, createdAt: ev.createdAt, judgementId: typeof d.judgementId === 'string' ? d.judgementId : null }, advised: null };
    }
    if (ev && d?.action === 'ADVISED' && d.gate === 'ANIMATION' && typeof d.judgementId === 'string') {
      return { escalated: null, advised: { eventId: ev.id, code: JUDGE_ADVISED, gate: 'ANIMATION', message: ev.message, createdAt: ev.createdAt, judgementId: d.judgementId } };
    }
    return { escalated: null, advised: null };
  };
  const escalatedOf = new Map<string, AutopilotEscalationSnap | null>();
  const advisedOf = new Map<string, AutopilotEscalationSnap | null>();
  for (const p of projects) {
    if (p.archivedAt) continue;
    const s = await standing(p.id, p.statusChangedAt);
    escalatedOf.set(p.id, s.escalated);
    advisedOf.set(p.id, s.advised);
  }
  const made = await finishedWork(db, ids);
  const keepableOf = new Map<string, string | null>();
  const factsOf = new Map<string, Awaited<ReturnType<typeof renderFacts>>>();
  for (const p of projects) {
    if (p.archivedAt || !atItsRender(p.status)) continue;
    const keepable = await keepableEvent(db, p.id, escalatedOf.get(p.id) ?? null);
    keepableOf.set(p.id, keepable);
    if (keepable || p.id === e.firstStoryProjectId) factsOf.set(p.id, await renderFacts(db, p.id));
  }
  const frameEscalated = frame && !frame.archivedAt ? (await standing(e.frameProjectId, frame.statusChangedAt)).escalated : null;
  /**
   * A person's approval of a story's research while no COMMISSION judgement decided it (L0-EP): the newest one not the
   * Autopilot's own, when the story has no decisive COMMISSION judgement at all (null: it has one, or none was given).
   */
  const researchApprovedByOf = (projectId: string): MemberSnap['researchApprovedBy'] => {
    if (judgements.some((j) => j.projectId === projectId)) return null;
    const a = approvals.filter((x) => x.projectId === projectId && !!x.decidedBy && x.decidedBy !== AUTOPILOT_APPROVER).at(-1);
    return a?.decidedBy ? { approvalId: a.id, by: a.decidedBy, at: a.createdAt } : null;
  };
  const named = await readNamed(db, e.frameProjectId);
  const names = (await pendingPronunciations(db, episodeId)).map((n) => ({ projectId: n.projectId, role: n.role, title: n.projectTitle, term: n.term, reason: n.reason }));
  let budget: BudgetSnap;
  try {
    const b = await episodeBudget(db, episodeId);
    budget = { committedUsd: b.committedUsd, capUsd: b.episodeCapUsd, headroomUsd: b.headroomUsd, storyCapUsd: b.storyCapUsd };
  } catch (err) {
    if (!(err instanceof EpisodeBudgetUnreadableError)) throw err;
    budget = { unreadable: err.message };
  }

  return {
    now,
    episode: {
      id: e.id,
      channelId: e.channelId,
      channel: { name: e.channel.name, status: e.channel.status, autonomyLevel: e.channel.autonomyLevel },
      guideVersion: e.channelGuide.version,
      status: e.status,
      theme: e.theme,
      storiesTarget: e.storiesTarget,
      pitchedStories: Number.isInteger(pitched) && pitched > 0 ? pitched : e.storiesTarget,
      frameProjectId: e.frameProjectId,
      orderVersion: e.orderVersion,
      replacementsUsed: e.replacementsUsed,
      repitchesUsed: e.repitchesUsed,
      holdReason: e.holdReason,
      heldAt: e.heldAt,
      storyCapUsd: Number(e.storyCapUsd),
      episodeCapUsd: Number(e.episodeCapUsd),
      settings: settings.success ? settings.data : null,
      oneStoryFirst: e.oneStoryFirst,
      firstStoryProjectId: e.firstStoryProjectId,
      restStartedAt: e.restStartedAt,
      ...(e.oneStoryFirst ? { firstCommissions: await firstCommissionsOf(db, e.frameProjectId) } : {}),
    },
    frame: { status: frame?.status ?? 'IDEA', archived: !!frame?.archivedAt, activeJobs: frameJobs.filter((j) => ACTIVE.includes(j.status)).map((j) => j.type), escalated: frameEscalated, ...(frame ? { phaseSeq: frame.phaseSeq } : {}) },
    candidates: candidates.map((c) => ({
      id: c.id,
      key: c.candidateKey,
      storyKey: c.storyKey,
      status: c.status,
      rank: c.rank,
      title: c.title,
      subjectKey: c.subjectKey,
      subject: c.subject,
      era: c.era,
      region: c.region,
      projectId: c.projectId,
      commissionScore: c.commissionScore,
      band: c.band,
    })),
    members: projects.map((p) => {
      const candidate = candidates.find((c) => c.projectId === p.id) ?? null;
      const own = jobs.filter((j) => j.projectId === p.id);
      const research = own.filter((j) => j.type === 'RESEARCH').at(-1) ?? null;
      const approvedAt = approvals.filter((a) => a.projectId === p.id).map((a) => a.createdAt.getTime());
      const arch = newest(architectures, p.id);
      const script = newest(scripts, p.id);
      return {
        projectId: p.id,
        candidateId: candidate?.id ?? null,
        candidateKey: candidate?.candidateKey ?? null,
        title: p.title,
        status: p.status,
        failedFromStatus: p.failedFromStatus,
        archived: p.archivedAt !== null,
        phaseSeq: p.phaseSeq,
        autopilotBusy: !!p.autopilotLeaseUntil && p.autopilotLeaseUntil > now,
        activeJobs: own.filter((j) => ACTIVE.includes(j.status)).map((j) => j.type),
        lastResearchJob: research ? { id: research.id, status: research.status, error: research.error, completedAt: research.completedAt } : null,
        commissions: judgements
          .filter((j) => j.projectId === p.id && records.has(j.id) && !records.get(j.id)!.advisory)
          .map((j) => ({ judgementId: j.id, createdAt: j.createdAt, dossierVersion: j.artifactVersion, record: records.get(j.id)!, researchApproved: approvedAt.some((t) => t >= j.createdAt.getTime()) })),
        undecidedCommission: undecidedOf(p.id),
        segmentStatus: segments.find((x) => x.storyProjectId === p.id)?.status ?? null,
        architecture: arch ? { version: arch.version, estimatedSec: arch.estimatedDurationSec, byPerson: theirs.has(arch.id) } : null,
        script: script ? { version: script.version, estimatedSec: script.estimatedDurationSec, byPerson: theirs.has(script.id) } : null,
        escalated: escalatedOf.get(p.id) ?? null,
        advised: advisedOf.get(p.id) ?? null,
        keepable: keepableOf.get(p.id) ?? null,
        lastRender: factsOf.get(p.id)?.last ?? null,
        missing: factsOf.get(p.id)?.missing ?? null,
        made: made.has(p.id),
        researchApprovedBy: researchApprovedByOf(p.id),
      };
    }),
    pitchJobs: frameJobs
      .filter((j) => j.type === 'EPISODE_PITCH')
      .map((j) => {
        const input = j.input as { mode?: unknown; named?: unknown } | null;
        const mode = input?.mode;
        const result = j.status === 'SUCCEEDED' ? EpisodePitchResult.safeParse(j.result) : null;
        return {
          id: j.id,
          status: j.status,
          mode: mode === 'INITIAL' || mode === 'TOP_UP' || mode === 'NAMED' ? mode : null,
          named: mode === 'NAMED' && typeof input?.named === 'number' ? input.named : null,
          error: j.error,
          createdAt: j.createdAt,
          completedAt: j.completedAt,
          result: result?.success ? result.data : null,
        };
      }),
    named,
    ledgerKeys: ledger.map((l) => l.decisionKey),
    escalations,
    resumes: events.flatMap((ev) => {
      if (ev.type !== EPISODE_RESUMED) return [];
      const d = EpisodeResumedData.safeParse(ev.data);
      return d.success ? [{ id: ev.id, action: d.data.action, escalationKey: (d.data.escalationId && escalationKey.get(d.data.escalationId)) ?? null, candidateKey: d.data.candidateKey, kind: d.data.kind, code: d.data.code, createdAt: ev.createdAt, by: d.data.by, note: d.data.note, ...(d.data.keptStory ? { keptStory: d.data.keptStory } : {}) }] : [];
    }),
    budget,
    names,
  };
}

// ── Decisions ────────────────────────────────────────────────────────────────

/** A hold the Director sets (an escalation): its kind, code, what it is about, the sentence and the owner's choices. */
/**
 * The Director's own escalation codes, beside the Autopilot's: a story the owner named could not be pitched; a weak
 * pitch; the runtime outside its window, and the Director cannot bring it in on its own (A5b2); the Judge sent the
 * running order back and code has no other order the rules allow (A5b2, KI-280); a step that has waited with nothing
 * in progress for STALL_LOOKS looks (A5b2, steps/waiting.ts); a story's or the frame's Autopilot escalated it to a person
 * and it waits there (PILOT-DRY, steps/common.ts memberEscalationHold); at L0, the frame's script waits for the owner's
 * approval, its lines for voicing, or its narration for approval (L0-FRAME, KI-640, steps/frame-l0.ts); the frame's
 * script was rejected and is written again only when the owner asks, or its failed step could not be tried again from
 * the episode (KI-937, steps/producing.ts); the new video its owner meant for the episode was not made, and the earlier
 * one is offered back (KI-984, steps/producing.ts).
 */
export const DIRECTOR_HOLD_CODES = ['named-missing', 'weak-pitch', 'runtime-window', 'no-other-order', 'stalled', 'member-escalated', 'names', 'render-escalated', 'story-over-share', 'first-script', 'first-watch', 'first-refused', 'earlier-video', 'frame-script', 'frame-voice', 'frame-voice-review', 'frame-script-rejected', 'frame-retry-refused'] as const;
export type DirectorHoldCode = (typeof DIRECTOR_HOLD_CODES)[number];

export interface HoldSpec {
  kind: EpisodeHoldKind;
  code: EscalationCode | DirectorHoldCode;
  /** What it is about (dedupe): the same key is not escalated twice without a resume between. */
  key: string;
  message: string;
  choices: EpisodeHoldChoice[];
  numbers?: Record<string, number>;
}

/**
 * What a handler decides on a snapshot: wait (nothing to do now; a job, the Autopilot or the owner moves it on), a
 * status change, a hold, or one action of its own (applied by the handler, in one transaction that re-checks what it
 * decided on).
 */
export type Decision<A = unknown> = { kind: 'wait'; why: string } | { kind: 'status'; to: EpisodeStatus; reason: string } | { kind: 'hold'; hold: HoldSpec } | { kind: 'act'; action: A; why: string };

/**
 * What an apply did: an action (the Director looks again), nothing after all (its precondition no longer held, or it
 * waits on something), or a hold it found it must set instead (the channel was paused meanwhile, say).
 */
export type Applied = 'did' | { wait: string } | { hold: HoldSpec };

/**
 * One status's handler. `load` reads what the handler needs beyond the shared snapshot (later handlers' segments,
 * cuts, judgements); `decide` is pure; `apply` carries out an `act` decision.
 */
export interface Handler<A = never, X = undefined> {
  load?(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<X>;
  decide(snap: EpisodeSnapshot, extra: X): Decision<A>;
  apply?(ctx: DirectorCtx, snap: EpisodeSnapshot, action: A, extra: X): Promise<Applied>;
}

// ── The context ──────────────────────────────────────────────────────────────

export interface DirectorDeps {
  db: Database;
  projects: Pick<ProjectService, 'createProject' | 'enqueueJob' | 'jobQueued' | 'retryJob'>;
  logger?: Logger;
  clock?: () => Date;
  /**
   * Nudges a member project's Autopilot (never awaited by the Director; errors are logged). The Director calls it for
   * the episode's open member projects when the episode's status changes (what a member may start depends on it:
   * memberHold) and for a story it re-activates.
   */
  nudgeMember?: (projectId: string) => void | Promise<void>;
  /**
   * The Judge, for the Director's own verdicts on the frame project: EPISODE (A5b2) and EPISODE_FINAL (A5b3). Without
   * it the ORDERING step holds the episode (config) and the FINAL step waits: a deployment wires it; a test of earlier
   * steps needs none.
   */
  judge?: Pick<Judge, 'judge' | 'rubric'>;
  /**
   * What the Director asks of scripts (A5b2): the frame's script written for the running order in force, a story's
   * script tightened for the runtime (reviseScript), after its narration rewound to its approved script. Without it
   * those steps hold the episode (config).
   */
  scripts?: Pick<ProjectService, 'generateFrameScript' | 'reviseScript' | 'rewind'>;
  /** The Packager: one package per cut, before the FINAL verdict (A5b3, Q9). Without it the packaging step waits. */
  packager?: Pick<Packager, 'packageEpisode' | 'forEpisodeCut'>;
  /**
   * What a fix route (episodes/fix-routes.ts) asks other services for: a story or the frame rewound and revised (its
   * words), and a story rendered again with the fixes by shot (its pictures), at most `renderCeilingUsd` a render
   * (ANIMATION_MAX_COST_USD; the channel's cap per render applies when lower). Without it a route that needs one waits.
   */
  fixes?: { projects: Pick<ProjectService, 'rewind' | 'reviseScript'>; animation: Pick<AnimationService, 'estimate' | 'render'>; renderCeilingUsd: number };
  /** STUDIO_MAX_VIDEO_COST_USD: the platform's per-video ceiling the Judge's call is given with the frame's cap (default 15). */
  videoCeilingUsd?: number;
  /**
   * AUTOPILOT_ENABLED (unset: on). Off, nothing moves a story on but its owner, whatever the channel's level: the stall
   * watch leaves a story waiting for its owner's step to them, as at L0 (KI-656, waiting.ts).
   */
  autopilotEnabled?: boolean;
}

/** What ensureJob did: found a live job of the type and key, queued one, or was refused (why, in a sentence). */
export type EnsuredJob = { job: Pick<Job, 'id' | 'type' | 'status'>; created: boolean } | { refused: string };

/**
 * Locks the episode's frame project, then the episode (the order EpisodeService and the pitch job take them in: an
 * event inserted on the frame project takes a key-share lock on its row, so a writer that held the episode first and
 * then wrote an event could deadlock with one that holds the frame), and reads the episode as it now stands (null: it
 * does not exist).
 */
export async function lockEpisode(tx: Tx, episodeId: string) {
  const found = await tx.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
  if (!found) return null;
  await tx.$queryRaw`SELECT id FROM projects WHERE id = ${found.frameProjectId}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM episodes WHERE id = ${episodeId}::uuid FOR UPDATE`;
  return tx.episode.findUniqueOrThrow({ where: { id: episodeId } });
}

/** Why nothing new starts on a project now (its channel is paused or archived, or it is archived itself), or null. */
export async function startRefusal(db: Db, projectId: string): Promise<string | null> {
  const p = await db.project.findUnique({ where: { id: projectId }, select: { title: true, archivedAt: true, channel: { select: { name: true, status: true } } } });
  if (!p) return `project ${projectId} cannot be found`;
  if (p.archivedAt) return `"${p.title}" is archived`;
  if (p.channel && p.channel.status !== 'ACTIVE') return `${p.channel.name} is ${p.channel.status.toLowerCase()}: nothing new starts in it until it is active again`;
  return null;
}

/** The Director's context for one advance of one episode: its writes, under its lease. */
export class DirectorCtx {
  readonly logger: Logger;
  readonly db: Database;

  constructor(
    readonly deps: DirectorDeps,
    readonly episodeId: string,
    /** Renews the lease before a paid call or a long action (false: it was lost, so the caller stops without writing). */
    readonly renewLease: () => Promise<boolean>,
  ) {
    this.db = deps.db;
    this.logger = deps.logger ?? silentLogger;
  }

  get projects(): DirectorDeps['projects'] {
    return this.deps.projects;
  }

  now(): Date {
    return this.deps.clock?.() ?? new Date();
  }

  snapshot(): Promise<EpisodeSnapshot | null> {
    return loadSnapshot(this.db, this.episodeId, this.now());
  }

  /** Nudges the Autopilot of each project (fire-and-forget: a failure is logged, never thrown). */
  nudgeMembers(projectIds: readonly string[], why: string): void {
    const nudge = this.deps.nudgeMember;
    if (!nudge) return;
    for (const projectId of projectIds) {
      const failed = (err: unknown) => this.logger.warn({ episodeId: this.episodeId, projectId, why, err: err instanceof Error ? err.message : String(err) }, "a member project's autopilot could not be nudged");
      try {
        void Promise.resolve(nudge(projectId)).catch(failed);
      } catch (err) {
        failed(err);
      }
    }
  }

  /**
   * A job of `type` on the project for `key` (input fields that name what it is for: an orderVersion, a cutId, a
   * mode), QUEUED or RUNNING, whatever its phaseSeq (a frame transition cancels older queued jobs, and insertJob
   * refuses duplicates only within one phaseSeq); one is queued only when there is none. Refused, with why, when the
   * project's channel is paused or archived (nothing new starts there) or the project is archived. With `tx`, the job
   * is queued in the caller's transaction: the caller tells the queue (projects.jobQueued) once it has committed.
   */
  async ensureJob(e: { projectId: string; type: JobType; input: Record<string, unknown>; key?: Record<string, string | number> }, tx?: Tx): Promise<EnsuredJob> {
    const db = tx ?? this.db;
    const key = e.key ?? {};
    const live = await db.job.findFirst({
      where: { projectId: e.projectId, type: e.type, status: { in: ACTIVE }, AND: Object.entries(key).map(([k, v]) => ({ input: { path: [k], equals: v } })) },
      orderBy: { createdAt: 'desc' },
      select: { id: true, type: true, status: true },
    });
    if (live) return { job: live, created: false };
    const refused = await startRefusal(db, e.projectId);
    if (refused) return { refused };
    const job = await this.projects.enqueueJob(e.projectId, { type: e.type, input: e.input }, DIRECTOR_ACTOR, tx);
    return { job, created: true };
  }

  /**
   * Changes the episode's status from `from` to `to` (false: it is not `from` any more, so nothing is written), with
   * its EPISODE_STATUS_CHANGED event, in one transaction (the caller's, with `tx`).
   */
  async setStatus(from: EpisodeStatus, to: EpisodeStatus, reason: string, tx?: Tx): Promise<boolean> {
    const run = async (t: Tx) => {
      const e = await lockEpisode(t, this.episodeId);
      if (!e || e.status !== from) return false;
      await t.episode.update({ where: { id: this.episodeId }, data: { status: to } });
      await recordEpisodeStatus(t, { frameProjectId: e.frameProjectId, episodeId: this.episodeId, from, to, reason, by: DIRECTOR_ACTOR });
      return true;
    };
    const moved = tx ? await run(tx) : await this.db.$transaction(run);
    if (moved) this.logger.info({ episodeId: this.episodeId, from, to, reason }, 'episode status changed');
    return moved;
  }

  /**
   * Holds the episode for the owner (an escalation): hold_reason `<kind>: <sentence>`, held_at (the event's time), and an
   * EPISODE_ESCALATED event with the kind, code, key, choices and numbers. The status never changes. Nothing is
   * written when the episode is held already, when its status is not `status` any more, or when the same key was
   * escalated since the owner last cleared a hold (false).
   */
  async escalate(hold: HoldSpec, status: EpisodeStatus): Promise<boolean> {
    const done = await this.db.$transaction(async (tx) => {
      const e = await lockEpisode(tx, this.episodeId);
      if (!e || e.holdReason !== null || e.status !== status) return false;
      const resumed = await tx.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: EPISODE_RESUMED }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
      const again = await tx.projectEvent.findFirst({
        where: { projectId: e.frameProjectId, type: EPISODE_ESCALATED, data: { path: ['key'], equals: hold.key }, ...(resumed ? { createdAt: { gt: resumed.createdAt } } : {}) },
        select: { id: true },
      });
      if (again) return false;
      const data = EpisodeEscalatedData.parse({ episodeId: this.episodeId, kind: hold.kind, code: hold.code, key: hold.key, status, message: hold.message, choices: hold.choices, ...(hold.numbers ? { numbers: hold.numbers } : {}) });
      const ev = await tx.projectEvent.create({ data: { projectId: e.frameProjectId, type: EPISODE_ESCALATED, message: `The Director needs you (${hold.kind}): ${hold.message}`.slice(0, 2000), data: json(data) }, select: { createdAt: true } });
      // held_at is the escalation's own time: EpisodeService.resume finds the escalation it answers by it.
      await tx.episode.update({ where: { id: this.episodeId }, data: { holdReason: holdReasonOf(hold.kind, hold.message), heldAt: ev.createdAt } });
      return true;
    });
    if (done) this.logger.warn({ episodeId: this.episodeId, kind: hold.kind, code: hold.code, key: hold.key }, 'episode escalated to its owner');
    return done;
  }

  /**
   * Clears a hold the facts have answered since it was set (a person decided the story on its own project): the hold
   * is lifted and EPISODE_RESUMED is written as the owner's would be (CONTINUE, the escalation it answers), by the
   * Director, with why as its note. Nothing is written when the episode is not held by that escalation any more (false).
   */
  async clearAnsweredHold(a: { escalationId: string; heldAt: Date; why: string }): Promise<boolean> {
    const done = await this.db.$transaction(async (tx) => {
      const e = await lockEpisode(tx, this.episodeId);
      if (!e || e.holdReason === null || e.heldAt?.getTime() !== a.heldAt.getTime()) return false;
      const escalation = await tx.projectEvent.findUnique({ where: { id: a.escalationId }, select: { data: true } });
      const held = EpisodeEscalatedData.safeParse(escalation?.data);
      if (!held.success) return false;
      await tx.episode.update({ where: { id: this.episodeId }, data: { holdReason: null, heldAt: null } });
      const data = EpisodeResumedData.parse({ episodeId: this.episodeId, action: 'CONTINUE', candidateKey: null, note: a.why, kind: held.data.kind, code: held.data.code, escalationId: a.escalationId, by: DIRECTOR_ACTOR });
      await tx.projectEvent.create({ data: { projectId: e.frameProjectId, type: EPISODE_RESUMED, message: `The Director cleared the hold (${held.data.kind}): ${a.why}`.slice(0, 2000), data: json(data) } });
      return true;
    });
    if (done) this.logger.info({ episodeId: this.episodeId, escalationId: a.escalationId, why: a.why }, "the Director cleared a hold the facts answered");
    return done;
  }

  /**
   * The judgement of `gate` on `artifactId` already recorded on the project (the newest; null: none). Judgements have
   * no unique key, so the Director looks one up under its lease before it asks the Judge, and renews the lease right
   * before the call (§1.8): a crash between the call and its insert costs one repeated call.
   */
  judgementFor(projectId: string, gate: JudgeGate, artifactId: string): Promise<Judgement | null> {
    return this.db.judgement.findFirst({ where: { projectId, gate, artifactId }, orderBy: { createdAt: 'desc' } });
  }
}
