import { DECISION_KEYS, type CommissioningOutcome, type CommissioningStage, type EpisodeCandidateStatus } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { researchFailureKind, type ResearchFailureKind } from '@docengine/research';
import type { CommissionRecord } from '../commissioning.ts';
import { GUARD_LEDGER_RULES, type GuardRule } from './guard.ts';
import type { CandidateSnap, EpisodeSnapshot, MemberSnap, UndecidedCommissionSnap } from './director-ctx.ts';
import { belowFloor, runtimeFloorSec } from './runtime.ts';

/**
 * The commissioning ledger as the Director writes it (docs/design/ANTHOLOGY_EPISODES.md §2.7, §1.9): every row is
 * derived from one durable fact, and its decision key names that fact, so a row is inserted with ON CONFLICT
 * (decision_key) DO NOTHING — a replayed advance, a sweep racing a nudge, or a crash between the insert and the
 * candidate's update never writes a second row. The derivations here are pure; writeLedger is the one write.
 *
 * | Fact                                                         | Key                                  | Stage / outcome           |
 * |--------------------------------------------------------------|--------------------------------------|---------------------------|
 * | the guard dropped a story inside a pitch job (a ledger rule)  | guard:<episodeId>:<candidateKey>     | PITCH / REJECTED          |
 * | a decisive COMMISSION judgement (not advisory, not a re-run)  | commission:<judgementId>             | RESEARCH / its outcome    |
 * | one that decided nothing, then a person approved the research | commission:<judgementId>             | RESEARCH / ACCEPTED       |
 * | a FAILED RESEARCH job with a research quality failure         | research-failed:<jobId>              | RESEARCH / REJECTED       |
 * | an approved architecture or script under the format's floor  | runtime:<projectId>:<stage>:<version>| STORY or SCRIPT / REJECTED|
 *
 * At L0 a research quality failure writes no row: the owner is asked, and their REPLACE is the row (KI-995).
 */

/** One ledger row as the Director inserts it. */
export type LedgerRow = Prisma.CommissioningDecisionCreateManyInput;

/** Inserts the rows; a row whose key exists already is skipped (INSERT … ON CONFLICT (decision_key) DO NOTHING). Returns how many were new. */
export async function writeLedger(db: Database | Tx, rows: readonly LedgerRow[]): Promise<number> {
  if (!rows.length) return 0;
  const r = await db.commissioningDecision.createMany({ data: [...rows], skipDuplicates: true });
  return r.count;
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const cut = (s: string, n = 2000) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What every row of the episode carries. */
function base(snap: EpisodeSnapshot, candidate: Pick<CandidateSnap, 'id' | 'storyKey'> | null, storyKey: string) {
  return { channelId: snap.episode.channelId, episodeId: snap.episode.id, candidateId: candidate?.id ?? null, storyKey: candidate?.storyKey ?? storyKey, guideVersion: snap.episode.guideVersion };
}

// ── Guard rows (from the pitch jobs' results) ────────────────────────────────

/**
 * The `guard:` rows of the episode's pitch jobs not written yet: one per story the resurfacing guard dropped under a
 * ledger rule (GUARD_LEDGER_RULES; a CATALOGUE or OPEN_EPISODE drop gets none), PITCH / REJECTED, decided by code.
 */
export function pendingGuardRows(snap: EpisodeSnapshot): LedgerRow[] {
  const written = new Set(snap.ledgerKeys);
  const rows: LedgerRow[] = [];
  for (const job of snap.pitchJobs) {
    if (job.status !== 'SUCCEEDED' || !job.result) continue;
    for (const drop of job.result.guardDrops) {
      if (!GUARD_LEDGER_RULES.includes(drop.rule as GuardRule)) continue;
      const decisionKey = DECISION_KEYS.guard(snap.episode.id, drop.key);
      if (written.has(decisionKey)) continue;
      written.add(decisionKey);
      const candidate = snap.candidates.find((c) => c.key === drop.key) ?? null;
      rows.push({
        decisionKey,
        ...base(snap, candidate, drop.storyKey),
        storyKey: drop.storyKey,
        stage: 'PITCH',
        outcome: 'REJECTED',
        reason: cut(drop.reason),
        evidence: json({ claimKeys: [], sourceIds: [], notes: cut(`The resurfacing guard (${drop.rule}) matched ${drop.matchedStoryKey} by ${drop.matchedBy === 'KEY' ? 'its story key' : 'its title'}: ${drop.matched}${drop.priorDecisionId ? ` (prior decision ${drop.priorDecisionId})` : ''}`) }),
        resolvable: drop.resolvable,
        retired: drop.retired,
        jobId: job.id,
        decidedBy: 'code',
      });
    }
  }
  return rows;
}

// ── A story's facts ──────────────────────────────────────────────────────────

/** The `commission:` row of a decisive COMMISSION judgement (null: it decided nothing, or it is a re-run, which writes no row). */
export function commissionRow(snap: EpisodeSnapshot, candidate: CandidateSnap | null, member: Pick<MemberSnap, 'projectId'>, c: { judgementId: string; dossierVersion: number | null; record: CommissionRecord }): LedgerRow | null {
  const r = c.record;
  if (r.advisory || r.rerun || r.outcome === null) return null;
  return {
    decisionKey: DECISION_KEYS.commission(c.judgementId),
    ...base(snap, candidate, r.storyKey ?? 'unknown-story'),
    projectId: member.projectId,
    storyVersion: c.dossierVersion,
    stage: 'RESEARCH',
    outcome: r.outcome,
    scores: json(r.scores),
    score: r.mean ?? r.score,
    band: r.band,
    hardFailures: json(r.hardFailures),
    reason: cut(r.reason || `The Judge's commission: ${r.outcome.toLowerCase()}`),
    evidence: json({ claimKeys: r.evidence.claimKeys, sourceIds: r.evidence.sourceIds, rights: r.rights, ...(r.runtime ? { runtime: r.runtime } : {}), ...(r.notes.length ? { notes: cut(r.notes.join('; ')) } : {}) }),
    resolvable: r.resolvable,
    guideVersion: r.guideVersion ?? snap.episode.guideVersion,
    judgementId: c.judgementId,
    jobId: r.jobId,
    decidedBy: 'judge',
  };
}

/**
 * The `commission:` row of a commission that decided nothing (the Autopilot escalated it) whose research a person then
 * approved on the story's project: ACCEPTED, decided by that person (the owner commissioned the story themselves).
 */
export function ownerAcceptedRow(snap: EpisodeSnapshot, candidate: CandidateSnap | null, member: Pick<MemberSnap, 'projectId'>, u: UndecidedCommissionSnap & { approvedBy: string }): LedgerRow {
  const r = u.record;
  return {
    decisionKey: DECISION_KEYS.commission(u.judgementId),
    ...base(snap, candidate, r?.storyKey ?? 'unknown-story'),
    projectId: member.projectId,
    storyVersion: u.dossierVersion,
    stage: 'RESEARCH',
    outcome: 'ACCEPTED',
    scores: json(r?.scores ?? {}),
    score: r ? (r.mean ?? r.score) : null,
    band: r?.band ?? null,
    hardFailures: json(r?.hardFailures ?? []),
    reason: cut(`The Judge did not decide the commission${r?.reason ? ` (${r.reason})` : ''}: ${u.approvedBy} approved the research on the story's project`),
    evidence: json({ claimKeys: r?.evidence.claimKeys ?? [], sourceIds: r?.evidence.sourceIds ?? [], ...(r ? { rights: r.rights } : {}), ...(r?.notes.length ? { notes: cut(r.notes.join('; ')) } : {}) }),
    resolvable: true,
    guideVersion: r?.guideVersion ?? snap.episode.guideVersion,
    judgementId: u.judgementId,
    jobId: r?.jobId ?? null,
    decidedBy: u.approvedBy,
  };
}

/**
 * The `research-approved:` row of a story no COMMISSION judgement decided whose research a person approved on its
 * project (L0-EP: at L0 the Judge does not judge the commission, and the owner approves every step): ACCEPTED, decided
 * by that person, with no scores (nobody scored it).
 */
export function personAcceptedRow(snap: EpisodeSnapshot, candidate: CandidateSnap | null, member: Pick<MemberSnap, 'projectId' | 'lastResearchJob'>, a: NonNullable<MemberSnap['researchApprovedBy']>): LedgerRow {
  return {
    decisionKey: DECISION_KEYS.researchApproved(a.approvalId),
    ...base(snap, candidate, 'unknown-story'),
    projectId: member.projectId,
    storyVersion: null,
    stage: 'RESEARCH',
    outcome: 'ACCEPTED',
    scores: json({}),
    score: null,
    band: null,
    hardFailures: json([]),
    reason: cut(`No Judge decided the commission: ${a.by} approved the research on the story's project, which commissioned the story`),
    evidence: json({ claimKeys: [], sourceIds: [] }),
    resolvable: true,
    guideVersion: snap.episode.guideVersion,
    judgementId: null,
    jobId: member.lastResearchJob?.id ?? null,
    decidedBy: a.by,
  };
}

/** The research quality failure of a story whose research FAILED (null: none, or a failure of another kind). */
export function researchFailureOf(member: Pick<MemberSnap, 'status' | 'failedFromStatus' | 'lastResearchJob'>): { jobId: string; kind: ResearchFailureKind; message: string } | null {
  const job = member.lastResearchJob;
  if (member.status !== 'FAILED' || member.failedFromStatus !== 'RESEARCHING' || job?.status !== 'FAILED') return null;
  const kind = researchFailureKind(job.error);
  return kind ? { jobId: job.id, kind, message: (job.error ?? '').slice(0, 2000) } : null;
}

/**
 * KI-995: whether the owner decides what comes of a story whose research fell short: at L0 they decide everything
 * (SW-190), so the Director asks them instead of taking the story out and researching another one at its price.
 */
export const ownerDecidesShortfall = (snap: Pick<EpisodeSnapshot, 'episode'>): boolean =>
  snap.episode.channel.autonomyLevel === 'L0';

/** The `research-failed:` row of a research quality failure (§3.2): REJECTED, resolvable, not escalated. */
export function researchFailedRow(snap: EpisodeSnapshot, candidate: CandidateSnap | null, member: Pick<MemberSnap, 'projectId'>, f: { jobId: string; kind: ResearchFailureKind; message: string }): LedgerRow {
  return {
    decisionKey: DECISION_KEYS.researchFailed(f.jobId),
    ...base(snap, candidate, 'unknown-story'),
    projectId: member.projectId,
    stage: 'RESEARCH',
    outcome: 'REJECTED',
    reason: f.kind === 'COST_CEILING' ? 'The story needs more research than its budget allows' : 'The evidence is insufficient',
    evidence: json({ claimKeys: [], sourceIds: [], researchFailure: { kind: f.kind, message: f.message } }),
    resolvable: true,
    jobId: f.jobId,
    decidedBy: 'code',
  };
}

/**
 * A story's approved architecture or script under the format's floor (§3.6), the earlier stage first (null: none, or
 * the settings cannot be read). Never one a person approved (KI-968): they approved it at that length, which its page had
 * told them is short, and at L0 it was thrown away all the same at the next look, its story archived, and another one
 * researched at its price. The episode's running time is checked with every story in it, and asked about, later on.
 */
export function runtimeFailureOf(snap: EpisodeSnapshot, member: Pick<MemberSnap, 'architecture' | 'script'>): { stage: Extract<CommissioningStage, 'STORY' | 'SCRIPT'>; version: number; estimatedSec: number; floorSec: number } | null {
  const format = snap.episode.settings?.format;
  if (!format) return null;
  const story = { kind: 'EPISODE_STORY' as const };
  for (const [stage, artifact] of [['STORY', member.architecture], ['SCRIPT', member.script]] as const) {
    if (artifact && !artifact.byPerson && belowFloor(story, { estimatedDurationSec: artifact.estimatedSec }, format)) return { stage, version: artifact.version, estimatedSec: artifact.estimatedSec!, floorSec: runtimeFloorSec(format) };
  }
  return null;
}

/** The `runtime:` row of a story under the floor: REJECTED, "the runtime would need padding", resolvable. */
export function runtimeRow(snap: EpisodeSnapshot, candidate: CandidateSnap | null, member: Pick<MemberSnap, 'projectId'>, f: NonNullable<ReturnType<typeof runtimeFailureOf>>): LedgerRow {
  return {
    decisionKey: DECISION_KEYS.runtime(member.projectId, f.stage, f.version),
    ...base(snap, candidate, 'unknown-story'),
    projectId: member.projectId,
    storyVersion: f.version,
    stage: f.stage,
    outcome: 'REJECTED',
    reason: `The runtime would need padding: the approved ${f.stage === 'STORY' ? 'architecture' : 'script'} (v${f.version}) is estimated at ${Math.round(f.estimatedSec)} s, under the format's floor of ${Math.round(f.floorSec)} s`,
    evidence: json({ claimKeys: [], sourceIds: [], runtime: { estimatedSec: f.estimatedSec, floorSec: f.floorSec, version: f.version } }),
    resolvable: true,
    decidedBy: 'code',
  };
}

// ── Reconciling a story ──────────────────────────────────────────────────────

/** What a story's facts say about its candidate (null: nothing new). */
export interface MemberReconcile {
  projectId: string;
  candidateId: string | null;
  /** Rows not written yet. */
  rows: LedgerRow[];
  /** The candidate's status, as it is and as the facts say it is (null: unchanged). */
  candidate: { from: EpisodeCandidateStatus; to: EpisodeCandidateStatus; commissionScore: number | null; band: string | null } | null;
  /** Archive the story project (it is out of the episode and not archived yet). */
  archive: boolean;
  /** In a few words, for the log. */
  why: string;
}

/** A candidate that is not in the episode: its story project is archived. */
const OUT: readonly EpisodeCandidateStatus[] = ['REJECTED', 'RESERVE', 'DROPPED', 'UNUSED'];

/** The statuses a COMMISSION outcome moves a candidate to. */
const COMMISSIONED: Readonly<Record<CommissioningOutcome, EpisodeCandidateStatus | null>> = { ACCEPTED: 'ACCEPTED', MORE_RESEARCH: null, RESERVE: 'RESERVE', REJECTED: 'REJECTED' };

/**
 * What one story's durable facts say (§1.9), pure: the ledger rows not written yet, the candidate's status, and
 * whether to archive the project. A research quality failure (above L0: ownerDecidesShortfall) or a runtime under the
 * floor rejects the story; else the newest decisive commission decides — ACCEPTED once its research approval is
 * recorded, RESERVE and REJECTED at once,
 * MORE_RESEARCH leaves it researching. A newest commission that decided nothing (escalated to a person) leaves it
 * researching until a person approves its research on the story's project: then it is ACCEPTED, decided by that
 * person. Only a candidate that is RESEARCHING moves on a commission, and only an
 * ACCEPTED one on a runtime failure: a status a later stage set (a standby, a story dropped from an order) is never
 * moved back by an old judgement.
 */
export function reconcileMember(snap: EpisodeSnapshot, member: MemberSnap): MemberReconcile | null {
  const candidate = snap.candidates.find((c) => c.id === member.candidateId) ?? null;
  const written = new Set(snap.ledgerKeys);
  const rows: LedgerRow[] = [];
  for (const c of member.commissions) {
    const row = commissionRow(snap, candidate, member, c);
    if (row && !written.has(row.decisionKey)) rows.push(row);
  }
  let to: EpisodeCandidateStatus | null = null;
  let why = '';
  let score: { commissionScore: number | null; band: string | null } = { commissionScore: candidate?.commissionScore ?? null, band: candidate?.band ?? null };
  const failure = researchFailureOf(member);
  const runtime = candidate?.status === 'ACCEPTED' ? runtimeFailureOf(snap, member) : null;
  if (failure) {
    // At L0 nothing is decided here, whatever the episode's status: COMMISSIONING asks the owner (KI-995).
    if (!ownerDecidesShortfall(snap)) {
      const row = researchFailedRow(snap, candidate, member, failure);
      if (!written.has(row.decisionKey)) rows.push(row);
      if (candidate?.status === 'RESEARCHING') to = 'REJECTED';
      why = `research failed (${failure.kind})`;
    }
  } else if (runtime) {
    const row = runtimeRow(snap, candidate, member, runtime);
    if (!written.has(row.decisionKey)) rows.push(row);
    to = 'REJECTED';
    why = `under the runtime floor at ${runtime.stage}`;
  } else if (member.undecidedCommission) {
    // The newest commission decided nothing: a person decides the story on its project (an older one never does).
    const u = member.undecidedCommission;
    if (u.approvedBy && candidate?.status === 'RESEARCHING') {
      const row = ownerAcceptedRow(snap, candidate, member, { ...u, approvedBy: u.approvedBy });
      if (!written.has(row.decisionKey)) rows.push(row);
      to = 'ACCEPTED';
      score = { commissionScore: u.record ? (u.record.mean ?? u.record.score) : null, band: u.record?.band ?? null };
      why = `the commission was escalated, and ${u.approvedBy} approved the research`;
    }
  } else if (!member.commissions.length && member.researchApprovedBy && candidate?.status === 'RESEARCHING') {
    // L0-EP: no Judge decided the commission (at L0 it does not judge it), and a person approved the research on the
    // story's project: they commissioned the story.
    const row = personAcceptedRow(snap, candidate, member, member.researchApprovedBy);
    if (!written.has(row.decisionKey)) rows.push(row);
    to = 'ACCEPTED';
    score = { commissionScore: null, band: null };
    why = `no Judge decided the commission, and ${member.researchApprovedBy.by} approved the research`;
  } else {
    const newest = member.commissions.filter((c) => !c.record.rerun && c.record.outcome !== null).at(-1);
    if (newest && candidate?.status === 'RESEARCHING') {
      const outcome = newest.record.outcome!;
      const next = COMMISSIONED[outcome];
      if (next && (next !== 'ACCEPTED' || newest.researchApproved)) {
        to = next;
        score = { commissionScore: newest.record.mean ?? newest.record.score, band: newest.record.band };
      }
      why = `commission ${outcome.toLowerCase()}${outcome === 'ACCEPTED' && !newest.researchApproved ? ' (research approval not recorded yet)' : ''}`;
    }
  }
  // A story out of the episode (rejected, in reserve) is archived: the Autopilot spends nothing on it (memberOut).
  const status = to ?? candidate?.status ?? null;
  const archive = status !== null && OUT.includes(status) && !member.archived;
  const change = to !== null && candidate !== null && to !== candidate.status ? { from: candidate.status, to, ...score } : null;
  if (!rows.length && !change && !archive) return null;
  return { projectId: member.projectId, candidateId: candidate?.id ?? null, rows, candidate: change, archive, why: why || 'archived: out of the episode' };
}

/** Every story's reconcile that has something to write. */
export function pendingReconciles(snap: EpisodeSnapshot): MemberReconcile[] {
  return snap.members.flatMap((m) => {
    const r = reconcileMember(snap, m);
    return r ? [r] : [];
  });
}

/**
 * Writes the reconciles in one transaction: the rows (ON CONFLICT DO NOTHING), each candidate's status only if it is
 * still what it was decided on (a conditional update), and each project's archive only if it is not archived yet.
 * Running it twice writes nothing the second time. Returns what was written: the new rows, the candidates moved and
 * the projects archived (all 0: someone else wrote it first).
 */
export async function applyReconciles(tx: Tx, reconciles: readonly MemberReconcile[], now: Date): Promise<{ rows: number; candidates: number; archived: number }> {
  const rows = await writeLedger(tx, reconciles.flatMap((r) => r.rows));
  let candidates = 0;
  let archived = 0;
  for (const r of reconciles) {
    if (r.candidate && r.candidateId) {
      const moved = await tx.episodeCandidate.updateMany({ where: { id: r.candidateId, status: r.candidate.from }, data: { status: r.candidate.to, commissionScore: r.candidate.commissionScore, band: r.candidate.band } });
      candidates += moved.count;
    }
    if (r.archive) archived += (await tx.project.updateMany({ where: { id: r.projectId, archivedAt: null }, data: { archivedAt: now } })).count;
  }
  return { rows, candidates, archived };
}
