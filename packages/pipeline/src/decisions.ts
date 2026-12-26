import {
  DECISION_SOURCES,
  DecisionReasonInput,
  OwnerDecisionDraft,
  WHY_ASK,
  WHY_ROW_KINDS,
  decisionAgreement,
  overruledJudge,
  shouldAskWhy,
  sourceGroup,
  sourcePart,
  stepOfStatus,
  type AskedBefore,
  type DecisionJudge,
  type DecisionRef,
  type DecisionStage,
  type EpisodeStatus,
  type JudgeGate,
  type JudgeVerdict,
  type OwnerDecision,
  type ParsedDecisionDraft,
  type ProjectStatus,
  type ReasonAsked,
} from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ConflictError, NotFoundError } from './errors.ts';
import { EVENT } from './events.ts';
import { silentLogger, type Logger } from './logger.ts';

/**
 * The learning loop's capture (docs/design/LEARNING_LOOP.md §3.2): every owner decision path calls captureFact once,
 * inside its own transaction and after its own writes, naming the durable fact it just wrote (an approval, an event,
 * a ledger row, a pronunciation, a note…). The fact is read back and turned into owner_decisions records by the same
 * builders the reconciler (modules/learning/src/reconcile.ts) uses, so a record rebuilt from the rows alone is the
 * record the path wrote (only the "Why?" bookkeeping differs: a rebuilt record is NOT_ASKED).
 *
 * Capture never throws and never spoils the caller's transaction: a bad input is logged and nothing is written; a
 * database error is rolled back to a savepoint of its own. The reconciler fills any gap. A second write of a fact is a
 * no-op (owner_decisions.source_key is unique), so a retried request writes nothing twice.
 *
 * It lives here, beside events.ts, because every module already depends on @docengine/pipeline: the dependency graph
 * does not change. Nothing here decides anything: Phase 0 only records.
 */

type Client = Database | Prisma.TransactionClient;

/** The episode events whose facts are owner decisions (strings: modules/judge owns the constants). */
export const DECISION_EVENT_TYPES = {
  THEME_DECIDED: 'EPISODE_THEME_DECIDED',
  RESUMED: 'EPISODE_RESUMED',
  GATE2_REJECTED: 'GATE2_REJECTED',
  CANCELLED: 'EPISODE_CANCELLED',
  SCRIPT_EDITED: EVENT.SCRIPT_EDITED,
  SECTION_REVIEWED: EVENT.SCRIPT_SECTION_REVIEWED,
  TAKE_DECIDED: EVENT.VOICE_TAKE_DECIDED,
} as const;
const DECISION_EVENTS: ReadonlySet<string> = new Set(Object.values(DECISION_EVENT_TYPES));
export const decisionEventTypes = (): string[] => [...DECISION_EVENTS];

/** A durable fact a decision path wrote. */
export type DecisionFact =
  | { approval: string }
  | { event: string }
  /** The newest event of this type on the project (the one just written in the caller's transaction). */
  | { newestEvent: { projectId: string; type: string } }
  | { ledger: string }
  | { pronunciation: string }
  | { storyboardDecision: string }
  | { note: string }
  | { example: string }
  | { idea: string }
  | { package: string };

export interface CaptureOptions {
  /** A decision path (true): the "Why?" row may be asked. The reconciler (false): NOT_ASKED. */
  live?: boolean;
  logger?: Logger;
  now?: Date;
  /** Known already: the work was made with stand-ins (a sample on mock providers). */
  mock?: boolean;
  /** The owner's own words and chips given with the decision itself (a sample's note). */
  reason?: { text: string | null; tags: string[] };
}

export interface CapturedDecision extends DecisionRef {
  sourceKey: string;
  /** False: the record was there already (a retry, or the reconciler got there first). */
  created: boolean;
}

// ── Capture ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const isTx = (client: Client): boolean => !('$transaction' in client);

/** Runs `f` so that an error in it never aborts the caller's transaction: a savepoint of its own, rolled back on error. */
async function guarded<T>(client: Client, logger: Logger, what: Record<string, unknown>, f: () => Promise<T>): Promise<T | null> {
  const tx = isTx(client);
  try {
    if (tx) await client.$executeRawUnsafe('SAVEPOINT owner_decision');
    const out = await f();
    if (tx) await client.$executeRawUnsafe('RELEASE SAVEPOINT owner_decision');
    return out;
  } catch (err) {
    if (tx) await client.$executeRawUnsafe('ROLLBACK TO SAVEPOINT owner_decision').catch(() => undefined);
    logger.warn({ ...what, err: err instanceof Error ? err.message : String(err) }, 'an owner decision was not recorded: the reconciler writes it later');
    return null;
  }
}

/** The fact's records, written (each once). Never throws: what fails is logged and left to the reconciler. */
export async function captureFact(client: Client, fact: DecisionFact, opts: CaptureOptions = {}): Promise<CapturedDecision[]> {
  const logger = opts.logger ?? silentLogger;
  const drafts = await guarded(client, logger, { fact }, () => draftsOf(client, fact));
  if (!drafts) return [];
  const out: CapturedDecision[] = [];
  for (const d of drafts) {
    const withReason = opts.reason && d.askable !== false ? { ...d, reason: opts.reason.text, reasonTags: opts.reason.tags as never } : d;
    const r = await captureDecision(client, opts.mock === undefined ? withReason : { ...withReason, mock: opts.mock }, opts);
    if (r) out.push(r);
  }
  return out;
}

/** The record a route returns (§3.2): the first that may be asked "Why?", else the first. */
export const primaryDecision = (captured: readonly CapturedDecision[]): DecisionRef | null => {
  const c = captured.find((x) => x.reasonAsked === 'ASKED' || x.reasonAsked === 'REQUIRED') ?? captured[0];
  return c ? { id: c.id, kind: c.kind, ask: c.ask, overruled: c.overruled, reasonAsked: c.reasonAsked } : null;
};

/**
 * Writes one record (§3.1): the Judge's verdict resolved and copied, `mock` from the provider calls of its projects,
 * the agreement by code, and, from a decision path, whether to ask why. A second write of the same source key is a
 * no-op that answers the record already there.
 */
export async function captureDecision(client: Client, raw: OwnerDecisionDraft, opts: CaptureOptions = {}): Promise<CapturedDecision | null> {
  const logger = opts.logger ?? silentLogger;
  const parsed = OwnerDecisionDraft.safeParse(raw);
  if (!parsed.success) {
    logger.warn({ sourceKey: (raw as { sourceKey?: unknown })?.sourceKey, issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) }, 'an owner decision draft is not valid: nothing recorded');
    return null;
  }
  const d = parsed.data;
  return guarded(client, logger, { sourceKey: d.sourceKey, kind: d.kind }, async () => {
    const existing = await client.ownerDecision.findUnique({ where: { sourceKey: d.sourceKey } });
    if (existing) return refOf(existing, false);
    const judge = await resolveJudgement(client, d);
    const mock = d.mock ?? (await madeWithStandIns(client, d.mockProjects));
    const verdict = (judge?.copy.verdict ?? null) as JudgeVerdict | null;
    const agreement = decisionAgreement({ kind: d.kind, action: d.choice.action, verdict, machineAgrees: d.machineAgrees });
    const overruled = overruledJudge(agreement, verdict);
    const reasonAsked = await askedOf(client, d, overruled, opts);
    const answered = !!d.reason || d.reasonTags.length > 0;
    await client.ownerDecision.createMany({
      data: [
        {
          sourceKey: d.sourceKey,
          channelId: d.channelId,
          episodeId: d.episodeId,
          projectId: d.projectId,
          stage: d.stage,
          kind: d.kind,
          artifactKind: d.artifact?.kind ?? null,
          artifactId: d.artifact?.id ?? null,
          artifactVersion: d.artifact?.version ?? null,
          guideVersion: d.guideVersion,
          judgementId: judge?.id ?? null,
          ...(judge ? { judge: judge.copy as unknown as Prisma.InputJsonValue } : {}),
          ...(d.machine ? { machine: json(d.machine) } : {}),
          choice: json(d.choice),
          agreement,
          reason: d.reason ? d.reason.slice(0, 4000) : null,
          reasonTags: d.reasonTags,
          reasonAsked,
          actor: d.actor,
          createdAt: d.at,
          reasonAt: answered ? d.at : null,
          mock,
        },
      ],
      skipDuplicates: true,
    });
    const row = await client.ownerDecision.findUniqueOrThrow({ where: { sourceKey: d.sourceKey } });
    return refOf(row, true);
  });
}

function refOf(row: { id: string; sourceKey: string; kind: string; agreement: string; reasonAsked: string; judge: unknown }, created: boolean): CapturedDecision {
  const verdict = ((row.judge as { verdict?: JudgeVerdict } | null)?.verdict ?? null) as JudgeVerdict | null;
  const overruled = overruledJudge(row.agreement as never, verdict);
  return { id: row.id, sourceKey: row.sourceKey, kind: row.kind as never, ask: row.reasonAsked === 'ASKED', overruled, reasonAsked: row.reasonAsked as ReasonAsked, created };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** The Judge's verdict at the time (§3.3): the one the path knows, or the newest on the artifact (and version) made before the decision. */
async function resolveJudgement(client: Client, d: ParsedDecisionDraft): Promise<{ id: string; copy: DecisionJudge } | null> {
  const j = d.judgement;
  if (!j) return null;
  const row =
    'id' in j
      ? await client.judgement.findUnique({ where: { id: j.id } })
      : await client.judgement.findFirst({
          where: {
            ...(j.artifactId ? { artifactId: j.artifactId } : {}),
            ...(j.projectId ? { projectId: j.projectId } : {}),
            ...(j.artifactVersion !== null && j.artifactVersion !== undefined ? { artifactVersion: j.artifactVersion } : {}),
            ...(j.gate ? { gate: j.gate } : {}),
            createdAt: { lte: d.at },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
  if (!row) return null;
  const scores: Record<string, number> = {};
  for (const s of Array.isArray(row.scores) ? row.scores : []) {
    const x = s as { criterion?: unknown; score?: unknown };
    if (typeof x.criterion === 'string' && typeof x.score === 'number') scores[x.criterion] = x.score;
  }
  return { id: row.id, copy: { gate: row.gate, verdict: row.verdict, score: row.score, rubricVersion: row.rubricVersion, scores, precheck: row.precheck } };
}

/** Kinds of provider whose stand-ins make what the owner judges: words, voice, pictures. */
const CREATIVE_KINDS = ['AI', 'VOICE', 'IMAGE'] as const;

/** Whether any of the projects was made with a stand-in: a MOCK provider, or a rehearsal's scripted one (PILOT-DRY). */
async function madeWithStandIns(client: Client, projectIds: readonly string[]): Promise<boolean> {
  if (!projectIds.length) return false;
  const hit = await client.providerCall.findFirst({
    where: { projectId: { in: [...projectIds] }, kind: { in: [...CREATIVE_KINDS] }, OR: [{ isMock: true }, { provider: { startsWith: 'scripted' } }] },
    select: { id: true },
  });
  return hit !== null;
}

/**
 * REQUIRED, NOT_ASKED, or the policy's answer (§3.4) from the owner's last two weeks of asked decisions. Only a kind
 * with a "Why?" row (WHY_ROW_KINDS) is asked, and a reason given in the row with the decision (the sample's note) is
 * an answer.
 */
async function askedOf(client: Client, d: ParsedDecisionDraft, overruled: boolean, opts: CaptureOptions): Promise<ReasonAsked> {
  if (d.reasonRequired) return 'REQUIRED';
  if (!opts.live || !d.askable) return 'NOT_ASKED';
  if (opts.reason) return 'ASKED';
  if (!(WHY_ROW_KINDS as readonly string[]).includes(d.kind)) return 'NOT_ASKED';
  if (d.reason || d.reasonTags.length) return 'ASKED';
  const now = opts.now ?? d.at;
  const since = new Date(now.getTime() - WHY_ASK.backoffDays * 86_400_000);
  const rows = await client.ownerDecision.findMany({
    where: { actor: d.actor, reasonAsked: { in: ['ASKED', 'SKIPPED'] }, createdAt: { gte: since } },
    select: { sourceKey: true, createdAt: true, reason: true, reasonTags: true, agreement: true, judge: true },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const group = sourceGroup(d.sourceKey);
  const history: AskedBefore[] = rows
    .filter((r) => sourceGroup(r.sourceKey) !== group)
    .map((r) => ({
      group: sourceGroup(r.sourceKey),
      at: r.createdAt,
      answered: !!r.reason || r.reasonTags.length > 0,
      overruled: overruledJudge(r.agreement as never, ((r.judge as { verdict?: JudgeVerdict } | null)?.verdict ?? null) as JudgeVerdict | null),
    }));
  return shouldAskWhy({ overruled, now, history }) ? 'ASKED' : 'NOT_ASKED';
}

// ── From a fact to its drafts ───────────────────────────────────────────────────────────────────────────────────────

/** The drafts of a fact (empty: not an owner decision, or the fact is gone). Shared by the decision paths and the reconciler. */
export async function draftsOf(client: Client, fact: DecisionFact): Promise<OwnerDecisionDraft[]> {
  if ('approval' in fact) {
    const a = await client.approval.findUnique({ where: { id: fact.approval } });
    return a ? draftsFromApproval(client, a) : [];
  }
  if ('event' in fact || 'newestEvent' in fact) {
    const ev =
      'event' in fact
        ? await client.projectEvent.findUnique({ where: { id: fact.event } })
        : await client.projectEvent.findFirst({ where: { projectId: fact.newestEvent.projectId, type: fact.newestEvent.type }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    return ev ? draftsFromEvent(client, ev) : [];
  }
  if ('ledger' in fact) {
    const row = await client.commissioningDecision.findUnique({ where: { decisionKey: fact.ledger } });
    return row ? draftsFromLedger(client, row) : [];
  }
  if ('pronunciation' in fact) {
    const row = await client.voicePronunciation.findUnique({ where: { id: fact.pronunciation } });
    return row ? draftsFromPronunciation(client, row) : [];
  }
  if ('storyboardDecision' in fact) {
    const row = await client.storyboardDecision.findUnique({ where: { id: fact.storyboardDecision } });
    return row ? draftsFromStoryboardDecision(client, row) : [];
  }
  if ('note' in fact) {
    const row = await client.reviewNote.findUnique({ where: { id: fact.note } });
    return row ? draftsFromReviewNote(client, row) : [];
  }
  if ('example' in fact) {
    const row = await client.writingExample.findUnique({ where: { id: fact.example } });
    return row ? draftsFromWritingExample(client, row) : [];
  }
  if ('idea' in fact) {
    const row = await client.channelIdea.findUnique({ where: { id: fact.idea } });
    return row ? draftsFromIdea(client, row) : [];
  }
  const row = await client.videoPackage.findUnique({ where: { id: fact.package } });
  return row ? draftsFromPackage(client, row) : [];
}

/** The episode's status → the progress model's step it stands at (a hold's or a stop's stage). */
export const EPISODE_STATUS_STAGE: Readonly<Record<EpisodeStatus, DecisionStage>> = {
  PITCHING: 'DISCOVER',
  PITCHED: 'GATE_1',
  DENIED: 'GATE_1',
  COMMISSIONING: 'COMMISSION',
  SCRIPTING: 'SCRIPT',
  ORDERING: 'SCRIPT_QA',
  NARRATING: 'NARRATE',
  PRODUCING: 'RENDER',
  ASSEMBLING: 'EDIT',
  QA: 'INDEPENDENT_QA',
  AWAITING_APPROVAL: 'GATE_2',
  APPROVED: 'PUBLISH',
  PUBLISHED: 'PUBLISH',
  REJECTED: 'GATE_2',
  CANCELLED: 'DISCOVER',
};

interface EpisodeCtx {
  id: string;
  channelId: string;
  frameProjectId: string;
  guideVersion: number;
  projects: string[];
  storiesTarget: number;
}

async function episodeCtx(client: Client, episodeId: string): Promise<EpisodeCtx | null> {
  const e = await client.episode.findUnique({ where: { id: episodeId }, select: { id: true, channelId: true, frameProjectId: true, storiesTarget: true, channelGuide: { select: { version: true } } } });
  if (!e) return null;
  const members = await client.project.findMany({ where: { episodeId }, select: { id: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const projects = [e.frameProjectId, ...members.map((m) => m.id).filter((id) => id !== e.frameProjectId)].slice(0, 40);
  return { id: e.id, channelId: e.channelId, frameProjectId: e.frameProjectId, guideVersion: e.channelGuide.version, projects, storiesTarget: e.storiesTarget };
}

async function projectCtx(client: Client, projectId: string): Promise<{ channelId: string | null; episodeId: string | null; guideVersion: number | null } | null> {
  const p = await client.project.findUnique({ where: { id: projectId }, select: { channelId: true, episodeId: true, channelGuide: { select: { version: true } } } });
  return p ? { channelId: p.channelId, episodeId: p.episodeId, guideVersion: p.channelGuide?.version ?? null } : null;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.length ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

type EventRow = { id: string; projectId: string; type: string; message: string; data: unknown; createdAt: Date };

async function draftsFromEvent(client: Client, ev: EventRow): Promise<OwnerDecisionDraft[]> {
  switch (ev.type) {
    case DECISION_EVENT_TYPES.THEME_DECIDED:
      return gate1Drafts(client, ev);
    case DECISION_EVENT_TYPES.RESUMED:
      return holdDrafts(client, ev);
    case DECISION_EVENT_TYPES.GATE2_REJECTED:
      return gate2RejectDrafts(client, ev);
    case DECISION_EVENT_TYPES.CANCELLED:
      return cancelDrafts(client, ev);
    case DECISION_EVENT_TYPES.SCRIPT_EDITED:
    case DECISION_EVENT_TYPES.SECTION_REVIEWED:
      return scriptDrafts(client, ev);
    case DECISION_EVENT_TYPES.TAKE_DECIDED:
      return takeDrafts(client, ev);
    default:
      return [];
  }
}

/**
 * Gate 1 (§3.2): DENY is one GATE1_DENY with its required reason. APPROVE is one GATE1_PICK per story the episode
 * started with and one GATE1_NOT_PICKED (weak, never asked) per pitched story left; strikes are their ledger rows'.
 * The stories it started with: the owner's named and put-first stories, then the pitch's order (rank), up to the
 * story count the episode was made with (its EPISODE_CREATED event). The picks are read from the ranks as they are when
 * the records are written, which is with the decision itself. KI-1008: the ranks change again each time the owner asks
 * for one story next, so records written only after that (the reconciler, where none of this event's are there) can
 * name another pick. Records that are there never change.
 */
async function gate1Drafts(client: Client, ev: EventRow): Promise<OwnerDecisionDraft[]> {
  const data = obj(ev.data);
  const episodeId = str(data.episodeId);
  if (!episodeId) return [];
  const e = await episodeCtx(client, episodeId);
  if (!e) return [];
  const actor = str(data.actor) ?? 'unknown';
  const reason = str(data.reason);
  const base = { channelId: e.channelId, episodeId, projectId: e.frameProjectId, stage: 'GATE_1' as const, guideVersion: e.guideVersion, actor, at: ev.createdAt, mockProjects: [e.frameProjectId] };
  const theme = (await client.episode.findUnique({ where: { id: episodeId }, select: { theme: true } }))?.theme ?? '';
  if (data.decision === 'DENY') {
    return [{ ...base, sourceKey: DECISION_SOURCES.event(ev.id), kind: 'GATE1_DENY', artifact: { kind: 'episode_pitch', id: episodeId }, choice: { action: 'DENY', detail: { theme } }, reason, reasonRequired: true }];
  }
  const struck = new Set(strings(data.strike));
  const first = [...strings(data.pinned), ...strings(data.first)];
  const created = await client.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: 'EPISODE_CREATED' }, orderBy: { createdAt: 'asc' }, select: { data: true } });
  const count = num(obj(created?.data).storiesTarget) ?? e.storiesTarget;
  const candidates = await client.episodeCandidate.findMany({
    where: { episodeId, createdAt: { lte: ev.createdAt }, status: { not: 'DROPPED' } },
    select: { id: true, candidateKey: true, title: true, rank: true, pitchScore: true, pitchScores: true, tone: true, subject: true },
    orderBy: [{ rank: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const open = candidates.filter((c) => !struck.has(c.candidateKey));
  const ordered = [...first.flatMap((k) => open.filter((c) => c.candidateKey === k)), ...open.filter((c) => !first.includes(c.candidateKey))];
  const picks = new Set(ordered.slice(0, Math.max(first.length, count)).map((c) => c.candidateKey));
  return ordered.map((c) => {
    const picked = picks.has(c.candidateKey);
    return {
      ...base,
      sourceKey: sourcePart(DECISION_SOURCES.event(ev.id), c.candidateKey),
      kind: picked ? ('GATE1_PICK' as const) : ('GATE1_NOT_PICKED' as const),
      artifact: { kind: 'episode_candidate', id: c.id },
      machine: { pitchScore: c.pitchScore, pitchScores: obj(c.pitchScores), rank: c.rank },
      choice: { action: picked ? 'PICK' : 'LEAVE', detail: { candidateKey: c.candidateKey, title: c.title, tone: c.tone, subject: c.subject, putFirst: first.includes(c.candidateKey), theme } },
      reason: picked ? reason : null,
      askable: picked,
    };
  });
}

/** A Gate 1 strike (its ledger row `strike:<episode>:<key>`): GATE1_STRIKE, with the pitch estimate. */
async function draftsFromLedger(client: Client, row: { decisionKey: string; channelId: string; episodeId: string | null; candidateId: string | null; storyKey: string; reason: string; decidedBy: string; guideVersion: number; createdAt: Date; retired: boolean }): Promise<OwnerDecisionDraft[]> {
  if (!row.decisionKey.startsWith('strike:') || !row.episodeId || ['judge', 'code'].includes(row.decidedBy)) return [];
  const e = await episodeCtx(client, row.episodeId);
  const c = row.candidateId ? await client.episodeCandidate.findUnique({ where: { id: row.candidateId }, select: { candidateKey: true, title: true, pitchScore: true, pitchScores: true, rank: true } }) : null;
  const said = /: (.*)$/s.exec(row.reason)?.[1] ?? null;
  return [
    {
      sourceKey: DECISION_SOURCES.ledger(row.decisionKey),
      kind: 'GATE1_STRIKE',
      stage: 'GATE_1',
      channelId: row.channelId,
      episodeId: row.episodeId,
      projectId: e?.frameProjectId ?? null,
      artifact: row.candidateId ? { kind: 'episode_candidate', id: row.candidateId } : null,
      guideVersion: row.guideVersion,
      machine: c ? { pitchScore: c.pitchScore, pitchScores: obj(c.pitchScores), rank: c.rank } : null,
      choice: { action: 'STRIKE', detail: { candidateKey: c?.candidateKey ?? null, storyKey: row.storyKey, title: c?.title ?? null, retired: row.retired } },
      reason: said,
      actor: row.decidedBy,
      at: row.createdAt,
      mockProjects: e ? [e.frameProjectId] : [],
      askable: false,
    },
  ];
}

const MEMBER_ESCALATED = 'member-escalated:';
/**
 * The Director's own name on an EPISODE_RESUMED it writes when the facts answered a hold (the names decided on a voice
 * page, a story moved on: DirectorCtx.clearAnsweredHold, DIRECTOR_ACTOR in modules/judge). Nobody chose anything there:
 * the decision it follows is recorded on its own (the name, the story's page), so it is not an owner's hold answer.
 */
const DIRECTOR_ACTOR = 'director';

/**
 * A hold answered (EPISODE_RESUMED): HOLD_ANSWER with the action. ACCEPT and CONTINUE are linked to the judgement the
 * escalation names (the Autopilot's AUTOPILOT_ACTION event, as acceptRender reads it). The owner's note is the reason.
 */
/** A stop of "Make one story first" (PILOT-SAFE-1): its kind, story 1's project and the judgement it was made on. */
const FIRST_STORY_STOP = /^(first-script|first-watch):([0-9a-f-]{36}):([0-9a-f-]{36})$/;

async function holdDrafts(client: Client, ev: EventRow): Promise<OwnerDecisionDraft[]> {
  const data = obj(ev.data);
  const episodeId = str(data.episodeId);
  const action = str(data.action);
  if (!episodeId || !action) return [];
  // PILOT-DRY-2: a hold the Director cleared itself is not the owner's answer (it was recorded as one, actor "director").
  if (str(data.by) === DIRECTOR_ACTOR) return [];
  const e = await episodeCtx(client, episodeId);
  if (!e) return [];
  const escalation = str(data.escalationId) ? await client.projectEvent.findUnique({ where: { id: str(data.escalationId)! }, select: { data: true } }) : null;
  const held = obj(escalation?.data);
  const key = str(held.key) ?? '';
  let judgementId: string | null = null;
  let story: string | null = null;
  if (key.startsWith(MEMBER_ESCALATED) && (action === 'ACCEPT' || action === 'CONTINUE')) {
    const [projectId, eventId] = key.slice(MEMBER_ESCALATED.length).split(':');
    if (projectId && eventId) {
      story = projectId;
      const auto = await client.projectEvent.findFirst({ where: { id: eventId, projectId, type: 'AUTOPILOT_ACTION' }, select: { data: true } });
      judgementId = str(obj(auto?.data).judgementId);
    }
  }
  // "Make one story first" (PILOT-SAFE-1, SW-040): a stop's key names story 1 and the Judge's pass it was made on
  // (`first-script:<projectId>:<judgementId>`, `first-watch:<projectId>:<judgementId>`); its answer is its own kind.
  const first = FIRST_STORY_STOP.exec(key);
  if (first) {
    story = first[2]!;
    judgementId = first[3]!;
  }
  const judgement = judgementId ? await client.judgement.findUnique({ where: { id: judgementId }, select: { id: true, artifactKind: true, artifactId: true, artifactVersion: true, gate: true } }) : null;
  const detail: Record<string, unknown> = { kind: str(data.kind), code: str(data.code), candidateKey: str(data.candidateKey), named: num(data.named), key: key || null };
  if (action === 'GRANT') {
    const grant = await client.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: 'EPISODE_BUDGET_GRANTED', createdAt: { gte: ev.createdAt } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { data: true } });
    detail.usd = num(obj(grant?.data).usd);
  }
  if (action === 'REPLACE' && str(data.candidateKey)) {
    const replaced = await client.commissioningDecision.findFirst({ where: { decisionKey: `replace:${ev.id}:${str(data.candidateKey)}` }, select: { stage: true, storyKey: true } });
    if (replaced) Object.assign(detail, { replacedAt: replaced.stage, storyKey: replaced.storyKey });
  }
  const status = str(held.status) as EpisodeStatus | null;
  const stage: DecisionStage = first ? (first[1] === 'first-script' ? 'SCRIPT' : 'RENDER') : judgement?.gate === 'ANIMATION' ? 'RENDER' : status && status in EPISODE_STATUS_STAGE ? EPISODE_STATUS_STAGE[status] : 'RENDER';
  return [
    {
      sourceKey: DECISION_SOURCES.event(ev.id),
      kind: first ? (first[1] === 'first-script' ? 'FIRST_STORY_SCRIPT' : 'FIRST_STORY_WATCH') : 'HOLD_ANSWER',
      stage,
      channelId: e.channelId,
      episodeId,
      projectId: story ?? e.frameProjectId,
      artifact: judgement ? { kind: judgement.artifactKind, id: judgement.artifactId, version: judgement.artifactVersion } : { kind: 'episode_hold', id: str(data.escalationId) ?? ev.id },
      guideVersion: e.guideVersion,
      judgement: judgement ? { id: judgement.id } : null,
      choice: { action, detail },
      reason: str(data.note),
      actor: str(data.by) ?? 'unknown',
      at: ev.createdAt,
      mockProjects: e.projects,
    },
  ];
}

/**
 * A Gate 2 rejection (GATE2_REJECTED): one GATE2_REJECT on the cut, linked to its FINAL judgement; and one per story
 * or connective segment it targets, linked to that story's ANIMATION verdict on the render used (picture) or its
 * SCRIPT verdict (words), or the frame's SCRIPT verdict for a connective segment's words. A segment rejected with no
 * kind is taken as the picture for a story and as the words for a connective part.
 */
async function gate2RejectDrafts(client: Client, ev: EventRow): Promise<OwnerDecisionDraft[]> {
  const data = obj(ev.data);
  const episodeId = str(data.episodeId);
  const cutId = str(data.cutId);
  if (!episodeId || !cutId) return [];
  const e = await episodeCtx(client, episodeId);
  const cut = await client.episodeCut.findUnique({ where: { id: cutId }, select: { id: true, version: true, orderVersion: true, finalJudgementId: true } });
  if (!e || !cut) return [];
  const target = strings(data.target);
  const kind = data.kind === 'visual' || data.kind === 'words' ? data.kind : null;
  const reason = str(data.reason);
  const actor = str(data.by) ?? 'unknown';
  const key = DECISION_SOURCES.event(ev.id);
  const base = { channelId: e.channelId, episodeId, stage: 'GATE_2' as const, guideVersion: e.guideVersion, actor, at: ev.createdAt, reason, reasonRequired: true, mockProjects: e.projects };
  const drafts: OwnerDecisionDraft[] = [
    {
      ...base,
      sourceKey: key,
      kind: 'GATE2_REJECT',
      projectId: e.frameProjectId,
      artifact: { kind: 'episode_cut', id: cut.id, version: cut.version },
      judgement: cut.finalJudgementId ? { id: cut.finalJudgementId } : { gate: 'EPISODE_FINAL', artifactId: cut.id },
      choice: { action: 'REJECT', detail: { target, kind, cutVersion: cut.version } },
    },
  ];
  const segments = await client.episodeSegment.findMany({ where: { episodeId, orderVersion: cut.orderVersion, segmentKey: { in: target } }, select: { segmentKey: true, role: true, storyProjectId: true, animationRenderId: true, sceneKey: true }, orderBy: { position: 'asc' } });
  for (const s of segments) {
    const story = s.role === 'STORY';
    const what = kind ?? (story ? 'visual' : 'words');
    const projectId = story ? s.storyProjectId : e.frameProjectId;
    const judgement: { gate: JudgeGate; artifactId?: string; projectId?: string } | null =
      what === 'visual' ? (story && s.animationRenderId ? { gate: 'ANIMATION', artifactId: s.animationRenderId } : null) : projectId ? { gate: 'SCRIPT', projectId } : null;
    drafts.push({
      ...base,
      sourceKey: sourcePart(key, s.segmentKey),
      kind: 'GATE2_REJECT',
      projectId,
      artifact: what === 'visual' && s.animationRenderId ? { kind: 'animation_render', id: s.animationRenderId } : { kind: 'episode_segment', id: `${cut.id}:${s.segmentKey}` },
      judgement,
      choice: { action: 'REJECT', detail: { target: [s.segmentKey], kind: what, role: s.role, cutVersion: cut.version } },
      askable: false,
    });
  }
  return drafts;
}

/** A stopped episode (EPISODE_CANCELLED): CANCEL, with the owner's words. */
async function cancelDrafts(client: Client, ev: EventRow): Promise<OwnerDecisionDraft[]> {
  const data = obj(ev.data);
  const episodeId = str(data.episodeId);
  if (!episodeId) return [];
  const e = await episodeCtx(client, episodeId);
  if (!e) return [];
  const from = str(data.from) as EpisodeStatus | null;
  const said = str(data.reason);
  const words = said ? (/^Stopped by [^:]*: (.*)$/s.exec(said)?.[1] ?? null) : null;
  return [
    {
      sourceKey: DECISION_SOURCES.event(ev.id),
      kind: 'CANCEL',
      stage: from && from in EPISODE_STATUS_STAGE ? EPISODE_STATUS_STAGE[from] : 'DISCOVER',
      channelId: e.channelId,
      episodeId,
      projectId: e.frameProjectId,
      artifact: { kind: 'episode', id: episodeId },
      guideVersion: e.guideVersion,
      choice: { action: 'STOP', detail: { from, spentUsd: num(data.spentUsd), cancelledJobs: num(data.cancelledJobs) } },
      reason: words,
      actor: str(data.by) ?? 'unknown',
      at: ev.createdAt,
      mockProjects: e.projects,
    },
  ];
}

/** A script edit (SCRIPT_EDITED: the block's text before and after, and the text the model wrote) or a section review. */
async function scriptDrafts(client: Client, ev: EventRow): Promise<OwnerDecisionDraft[]> {
  const data = obj(ev.data);
  const actor = str(data.actor);
  const scriptId = str(data.scriptId);
  if (!actor || actor === 'judge' || !scriptId) return [];
  const p = await projectCtx(client, ev.projectId);
  const script = await client.script.findUnique({ where: { id: scriptId }, select: { version: true } });
  const edit = ev.type === DECISION_EVENT_TYPES.SCRIPT_EDITED;
  let machine: Record<string, unknown> | null = null;
  if (edit && str(data.blockKey)) {
    const block = await client.scriptBlock.findFirst({ where: { scriptId, blockKey: str(data.blockKey)! }, select: { generatedText: true } });
    machine = { generatedText: block?.generatedText ?? null };
  }
  const status = str(data.status);
  return [
    {
      sourceKey: DECISION_SOURCES.event(ev.id),
      kind: edit ? 'SCRIPT_EDIT' : 'SECTION_REVIEW',
      stage: edit ? 'SCRIPT' : 'SCRIPT_QA',
      channelId: p?.channelId ?? null,
      episodeId: p?.episodeId ?? null,
      projectId: ev.projectId,
      artifact: { kind: 'script', id: scriptId, version: script?.version ?? null },
      guideVersion: p?.guideVersion ?? null,
      judgement: { gate: 'SCRIPT', artifactId: scriptId },
      machine,
      choice: edit
        ? { action: str(data.blockKey) ? 'EDIT' : 'REORDER', detail: { blockKey: str(data.blockKey), section: str(data.section), before: data.before ?? null, after: data.after ?? null } }
        : { action: status ?? 'NOTE', detail: { section: str(data.section) } },
      reason: edit ? null : str(data.notes),
      actor,
      at: ev.createdAt,
      mockProjects: [ev.projectId],
      askable: false,
    },
  ];
}

/** A take decided (VOICE_TAKE_DECIDED): TAKE_DECISION, the action read from its words (the event's data has none). */
async function takeDrafts(client: Client, ev: EventRow): Promise<OwnerDecisionDraft[]> {
  const data = obj(ev.data);
  const actor = str(data.actor);
  if (!actor || actor === 'judge') return [];
  const p = await projectCtx(client, ev.projectId);
  const m = /take (\d+) (restored|approved|rejected)/.exec(ev.message);
  const action = m ? (m[2] === 'approved' ? 'APPROVE' : m[2] === 'rejected' ? 'REJECT' : 'RESTORE') : 'APPROVE_ALL';
  return [
    {
      sourceKey: DECISION_SOURCES.event(ev.id),
      kind: 'TAKE_DECISION',
      stage: 'NARRATE',
      channelId: p?.channelId ?? null,
      episodeId: p?.episodeId ?? null,
      projectId: ev.projectId,
      artifact: { kind: 'voice_take', id: `${ev.projectId}:${num(data.chunk) ?? 'all'}:${num(data.take) ?? 'all'}` },
      guideVersion: p?.guideVersion ?? null,
      judgement: { gate: 'VOICE', projectId: ev.projectId },
      choice: { action, detail: { chunk: num(data.chunk), take: num(data.take), approved: num(data.approved), skipped: num(data.skipped) } },
      reason: str(data.note),
      actor,
      at: ev.createdAt,
      mockProjects: [ev.projectId],
      askable: false,
    },
  ];
}

const APPROVAL_ARTIFACT: Readonly<Record<string, { field: 'dossierId' | 'storyId' | 'scriptId' | 'voiceAssemblyId' | 'storyboardId' | 'renderId'; kind: string; gate: JudgeGate | null }>> = {
  RESEARCH: { field: 'dossierId', kind: 'research_dossier', gate: 'RESEARCH' },
  STORY: { field: 'storyId', kind: 'story_architecture', gate: 'STORY' },
  SCRIPT: { field: 'scriptId', kind: 'script', gate: 'SCRIPT' },
  VOICE: { field: 'voiceAssemblyId', kind: 'voice_assembly', gate: 'VOICE' },
  STORYBOARD: { field: 'storyboardId', kind: 'storyboard', gate: 'STORYBOARD' },
  FINAL_VIDEO: { field: 'renderId', kind: 'render', gate: null },
};

type ApprovalRow = Prisma.ApprovalGetPayload<object>;

/**
 * An approval by a person (never the Autopilot's, `judge`): Gate 2's approval of an episode cut is GATE2_APPROVE with
 * the title and thumbnail picked (TITLE_PICK, THUMBNAIL_PICK, against the Packager's first title and the default
 * thumbnail: the first that paid off). Its rejection is GATE2_REJECTED's (above). Any other is a film's STAGE_GATE.
 */
async function draftsFromApproval(client: Client, a: ApprovalRow): Promise<OwnerDecisionDraft[]> {
  if (!a.decidedBy || a.decidedBy === 'judge') return [];
  if (a.episodeCutId) return a.gate === 'FINAL_VIDEO' && a.decision === 'APPROVED' ? gate2ApproveDrafts(client, a, a.episodeCutId) : [];
  const p = await projectCtx(client, a.projectId);
  const art = APPROVAL_ARTIFACT[a.gate];
  const artifactId = art ? a[art.field] : null;
  return [
    {
      sourceKey: DECISION_SOURCES.approval(a.id),
      kind: 'STAGE_GATE',
      stage: a.gate === 'FINAL_VIDEO' ? 'GATE_2' : stepOfStatus(a.projectStatus as ProjectStatus),
      channelId: p?.channelId ?? null,
      episodeId: p?.episodeId ?? null,
      projectId: a.projectId,
      artifact: art && artifactId ? { kind: art.kind, id: artifactId } : null,
      guideVersion: p?.guideVersion ?? null,
      judgement: artifactId ? { ...(art?.gate ? { gate: art.gate } : {}), artifactId } : null,
      choice: { action: a.decision, detail: { gate: a.gate, projectStatus: a.projectStatus } },
      reason: a.notes,
      actor: a.decidedBy,
      at: a.createdAt,
      mockProjects: [a.projectId],
    },
  ];
}

async function gate2ApproveDrafts(client: Client, a: ApprovalRow, cutId: string): Promise<OwnerDecisionDraft[]> {
  const cut = await client.episodeCut.findUnique({ where: { id: cutId }, select: { id: true, version: true, episodeId: true, finalJudgementId: true } });
  if (!cut) return [];
  const e = await episodeCtx(client, cut.episodeId);
  if (!e) return [];
  const pub = await client.publication.findFirst({ where: { episodeCutId: cut.id, approvedBy: a.decidedBy!, createdAt: { gte: a.createdAt } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, title: true, privacy: true, publishAt: true, packageId: true } });
  const approved = pub ? await client.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: 'EPISODE_PUBLICATION_APPROVED', data: { path: ['publicationId'], equals: pub.id } }, select: { data: true } }) : null;
  const pkg = pub?.packageId ? await client.videoPackage.findUnique({ where: { id: pub.packageId }, select: { id: true, titles: true, thumbnails: true, payOffCheck: true } }) : null;
  const thumbnail = str(obj(obj(approved?.data).thumbnail).layout);
  const key = DECISION_SOURCES.approval(a.id);
  const base = { channelId: e.channelId, episodeId: e.id, projectId: e.frameProjectId, stage: 'GATE_2' as const, guideVersion: e.guideVersion, actor: a.decidedBy!, at: a.createdAt, mockProjects: e.projects };
  const drafts: OwnerDecisionDraft[] = [
    {
      ...base,
      sourceKey: key,
      kind: 'GATE2_APPROVE',
      artifact: { kind: 'episode_cut', id: cut.id, version: cut.version },
      judgement: cut.finalJudgementId ? { id: cut.finalJudgementId } : { gate: 'EPISODE_FINAL', artifactId: cut.id },
      choice: { action: 'APPROVE', detail: { title: pub?.title ?? null, thumbnail, privacy: pub?.privacy ?? null, publishAt: pub?.publishAt?.toISOString() ?? null } },
    },
  ];
  if (pkg && pub) {
    const titles = strings(pkg.titles);
    drafts.push({
      ...base,
      sourceKey: sourcePart(key, 'title'),
      kind: 'TITLE_PICK',
      artifact: { kind: 'video_package', id: pkg.id },
      machine: { first: titles[0] ?? null, titles },
      machineAgrees: titles.length ? pub.title === titles[0] : null,
      choice: { action: 'PICK', detail: { title: pub.title } },
      askable: false,
    });
    const first = defaultThumbnail(pkg.thumbnails, pkg.payOffCheck);
    if (thumbnail) {
      drafts.push({
        ...base,
        sourceKey: sourcePart(key, 'thumbnail'),
        kind: 'THUMBNAIL_PICK',
        artifact: { kind: 'video_package', id: pkg.id },
        machine: { default: first },
        machineAgrees: first ? thumbnail === first : null,
        choice: { action: 'PICK', detail: { layout: thumbnail } },
        askable: false,
      });
    }
  }
  return drafts;
}

/** The default thumbnail: the first variant whose words paid off. */
/**
 * The thumbnail the package uses unless the person picks another, as the Packager picks it (`defaultVariantOf`,
 * modules/judge/src/packaging.ts): the first stored variant whose words were not flagged; none when the pays-off check
 * stored with it did not run.
 */
function defaultThumbnail(v: unknown, check: unknown): string | null {
  if (check !== null && check !== undefined && obj(check).status !== 'RAN') return null;
  for (const t of Array.isArray(v) ? v : []) {
    const x = obj(t);
    if (typeof x.layout === 'string' && typeof x.assetId === 'string' && x.paysOff !== false) return x.layout;
  }
  return null;
}

/** A name's pronunciation the owner decided (never the pass's own approval, `judge`): against the pass's proposal, when it left one. */
async function draftsFromPronunciation(client: Client, row: { id: string; projectId: string; language: string; term: string; method: string; pronunciation: string | null; status: string; updatedBy: string | null; updatedAt: Date }): Promise<OwnerDecisionDraft[]> {
  if (!row.updatedBy || row.updatedBy === 'judge' || row.status === 'PENDING') return [];
  const p = await projectCtx(client, row.projectId);
  const passes = await client.projectEvent.findMany({ where: { projectId: row.projectId, type: 'PRONUNCIATION_PASS', createdAt: { lte: row.updatedAt } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { data: true }, take: 20 });
  let proposal: { method: string; pronunciation: string | null; confidence: number | null } | null = null;
  for (const pass of passes) {
    const left = (Array.isArray(obj(pass.data).left) ? (obj(pass.data).left as unknown[]) : []).map(obj).find((l) => l.term === row.term);
    const s = left ? obj(left.suggestion) : null;
    if (s && typeof s.method === 'string') {
      proposal = { method: s.method, pronunciation: str(s.pronunciation), confidence: num(s.confidence) };
      break;
    }
  }
  return [
    {
      sourceKey: DECISION_SOURCES.pronunciation(row.id, row.updatedAt),
      kind: 'PRONUNCIATION',
      stage: 'NARRATE',
      channelId: p?.channelId ?? null,
      episodeId: p?.episodeId ?? null,
      projectId: row.projectId,
      artifact: { kind: 'pronunciation', id: `${row.language}:${row.term}`.slice(0, 300) },
      guideVersion: p?.guideVersion ?? null,
      machine: proposal,
      machineAgrees: proposal ? proposal.method === row.method && (proposal.pronunciation ?? null) === (row.pronunciation ?? null) : null,
      choice: { action: row.status, detail: { term: row.term, method: row.method, pronunciation: row.pronunciation } },
      actor: row.updatedBy,
      at: row.updatedAt,
      mockProjects: [row.projectId],
    },
  ];
}

/** A storyboard or shot decision on the desk (one made with the STORYBOARD gate's approval is that approval's; a carried one is not a decision). */
async function draftsFromStoryboardDecision(client: Client, row: { id: string; projectId: string; storyboardId: string; shotId: string | null; decision: string; note: string | null; decidedBy: string | null; approvalId: string | null; carriedFromId: string | null; createdAt: Date }): Promise<OwnerDecisionDraft[]> {
  if (!row.decidedBy || row.decidedBy === 'judge' || row.approvalId || row.carriedFromId) return [];
  const p = await projectCtx(client, row.projectId);
  const sb = await client.storyboard.findUnique({ where: { id: row.storyboardId }, select: { version: true } });
  return [
    {
      sourceKey: DECISION_SOURCES.storyboardDecision(row.id),
      kind: row.shotId ? 'SHOT_DECISION' : 'STORYBOARD_DECISION',
      stage: 'PLAN_VISUALS',
      channelId: p?.channelId ?? null,
      episodeId: p?.episodeId ?? null,
      projectId: row.projectId,
      artifact: row.shotId ? { kind: 'shot', id: row.shotId, version: sb?.version ?? null } : { kind: 'storyboard', id: row.storyboardId, version: sb?.version ?? null },
      guideVersion: p?.guideVersion ?? null,
      judgement: { gate: 'STORYBOARD', artifactId: row.storyboardId },
      choice: { action: row.decision, detail: { storyboardId: row.storyboardId, shotId: row.shotId } },
      reason: row.note,
      actor: row.decidedBy,
      at: row.createdAt,
      mockProjects: [row.projectId],
      askable: false,
    },
  ];
}

const NOTE_STAGE: Readonly<Record<string, DecisionStage>> = { render: 'RENDER', storyboard: 'PLAN_VISUALS', sample: 'SAMPLE', episode: 'GATE_2', cast: 'LIBRARY', other: 'LIBRARY' };

/** A review note (NOTE: a render's is linked to its ANIMATION judgement), and its resolution (RULE_DECISION: made a rule, or dismissed). */
async function draftsFromReviewNote(client: Client, n: { id: string; channelId: string; projectId: string | null; targetKind: string; targetRef: string; text: string; author: string; status: string; ruleId: string | null; guideId: string | null; resolvedBy: string | null; resolvedAt: Date | null; createdAt: Date }): Promise<OwnerDecisionDraft[]> {
  const p = n.projectId ? await projectCtx(client, n.projectId) : null;
  const sample = n.targetKind === 'sample' && UUID.test(n.targetRef) ? await client.job.findUnique({ where: { id: n.targetRef }, select: { projectId: true, isMock: true } }) : null;
  const base = { channelId: n.channelId, episodeId: p?.episodeId ?? null, projectId: n.projectId ?? sample?.projectId ?? null, guideVersion: p?.guideVersion ?? null };
  const drafts: OwnerDecisionDraft[] = [];
  if (n.author !== 'judge') {
    drafts.push({
      ...base,
      sourceKey: DECISION_SOURCES.note(n.id),
      kind: 'NOTE',
      stage: NOTE_STAGE[n.targetKind] ?? 'LIBRARY',
      artifact: { kind: n.targetKind, id: n.targetRef },
      judgement: n.targetKind === 'render' && UUID.test(n.targetRef) ? { gate: 'ANIMATION', artifactId: n.targetRef } : null,
      choice: { action: 'NOTE', detail: { target: n.targetKind } },
      reason: n.text,
      actor: n.author,
      at: n.createdAt,
      mockProjects: n.projectId ? [n.projectId] : [],
      ...(sample ? { mock: sample.isMock } : {}),
    });
  }
  if ((n.status === 'RULED' || n.status === 'DISMISSED') && n.resolvedBy && n.resolvedAt) {
    const guide = n.guideId ? await client.channelStyleGuide.findUnique({ where: { id: n.guideId }, select: { version: true } }) : null;
    drafts.push({
      ...base,
      sourceKey: DECISION_SOURCES.noteResolved(n.id, n.status),
      kind: 'RULE_DECISION',
      stage: 'LIBRARY',
      artifact: { kind: 'review_note', id: n.id },
      guideVersion: guide?.version ?? base.guideVersion,
      choice: { action: n.status === 'RULED' ? 'MAKE_RULE' : 'DISMISS', detail: { ruleId: n.ruleId, guideId: n.guideId, note: n.text.slice(0, 500) } },
      actor: n.resolvedBy,
      at: n.resolvedAt,
      mockProjects: [],
      askable: false,
    });
  }
  return drafts;
}

/** A house example approved (with its required why) or rejected. */
async function draftsFromWritingExample(client: Client, x: { id: string; exampleId: string; version: number; projectId: string | null; scriptId: string | null; scriptVersion: number | null; blockKey: string | null; category: string; status: string; whyItWorks: string | null; reviewNote: string | null; reviewedBy: string | null; reviewedAt: Date | null }): Promise<OwnerDecisionDraft[]> {
  if (!x.reviewedBy || !x.reviewedAt || x.reviewedBy === 'judge' || (x.status !== 'APPROVED' && x.status !== 'REJECTED')) return [];
  const p = x.projectId ? await projectCtx(client, x.projectId) : null;
  return [
    {
      sourceKey: DECISION_SOURCES.example(x.id, x.status, x.version),
      kind: 'EXAMPLE_DECISION',
      stage: 'LIBRARY',
      channelId: p?.channelId ?? null,
      episodeId: p?.episodeId ?? null,
      projectId: x.projectId,
      artifact: { kind: 'writing_example', id: x.exampleId, version: x.version },
      guideVersion: p?.guideVersion ?? null,
      choice: { action: x.status === 'APPROVED' ? 'APPROVE' : 'REJECT', detail: { category: x.category, scriptId: x.scriptId, scriptVersion: x.scriptVersion, blockKey: x.blockKey } },
      reason: x.status === 'APPROVED' ? (x.whyItWorks ?? x.reviewNote) : x.reviewNote,
      reasonRequired: x.status === 'APPROVED',
      actor: x.reviewedBy,
      at: x.reviewedAt,
      mockProjects: x.projectId ? [x.projectId] : [],
      askable: false,
    },
  ];
}

/** A single-film idea approved or denied (Gate 1 of a film), with the idea's commissioning score and band. */
async function draftsFromIdea(_client: Client, i: { id: string; channelId: string; status: string; title: string; score: number; band: string | null; scores: unknown; guideVersion: number | null; decidedBy: string | null; decidedAt: Date | null; reason: string | null; projectId: string | null }): Promise<OwnerDecisionDraft[]> {
  if (!i.decidedBy || !i.decidedAt || i.decidedBy === 'judge' || !['APPROVED', 'DENIED', 'STARTED'].includes(i.status)) return [];
  const action = i.status === 'DENIED' ? 'DENY' : 'APPROVE';
  return [
    {
      sourceKey: DECISION_SOURCES.idea(i.id, i.decidedAt),
      kind: 'IDEA_DECISION',
      stage: 'GATE_1',
      channelId: i.channelId,
      projectId: null,
      artifact: { kind: 'channel_idea', id: i.id },
      guideVersion: i.guideVersion,
      machine: { score: i.score, band: i.band, scores: obj(i.scores) },
      choice: { action, detail: { title: i.title } },
      reason: i.reason,
      actor: i.decidedBy,
      at: i.decidedAt,
      mockProjects: [],
    },
  ];
}

/** A film package's title or thumbnail picked before Gate 2 (an episode's are picked at Gate 2, with its approval). */
async function draftsFromPackage(client: Client, pkg: { id: string; projectId: string; episodeCutId: string | null; titles: unknown; chosenTitle: string | null; thumbnails: unknown; chosenThumbnail: string | null; payOffCheck: unknown; updatedAt: Date }): Promise<OwnerDecisionDraft[]> {
  if (pkg.episodeCutId) return [];
  const p = await projectCtx(client, pkg.projectId);
  const base = { channelId: p?.channelId ?? null, episodeId: p?.episodeId ?? null, projectId: pkg.projectId, stage: 'PACKAGE' as const, guideVersion: p?.guideVersion ?? null, actor: 'owner', at: pkg.updatedAt, mockProjects: [pkg.projectId], askable: false, artifact: { kind: 'video_package', id: pkg.id } };
  const drafts: OwnerDecisionDraft[] = [];
  const titles = strings(pkg.titles);
  if (pkg.chosenTitle) {
    drafts.push({ ...base, sourceKey: DECISION_SOURCES.packagePick(pkg.id, 'title', pkg.chosenTitle), kind: 'TITLE_PICK', machine: { first: titles[0] ?? null, titles }, machineAgrees: titles.length ? pkg.chosenTitle === titles[0] : null, choice: { action: 'PICK', detail: { title: pkg.chosenTitle } } });
  }
  if (pkg.chosenThumbnail) {
    const first = defaultThumbnail(pkg.thumbnails, pkg.payOffCheck);
    drafts.push({ ...base, sourceKey: DECISION_SOURCES.packagePick(pkg.id, 'thumbnail', pkg.chosenThumbnail), kind: 'THUMBNAIL_PICK', machine: { default: first }, machineAgrees: first ? pkg.chosenThumbnail === first : null, choice: { action: 'PICK', detail: { layout: pkg.chosenThumbnail } } });
  }
  return drafts;
}

// ── Reading records back ────────────────────────────────────────────────────────────────────────────────────────────

/** The record a route returns for a fact recorded earlier (null: none yet). */
export async function decisionRefOf(client: Client, sourceKey: string): Promise<DecisionRef | null> {
  const row = await client.ownerDecision.findUnique({ where: { sourceKey } });
  if (!row) return null;
  const { created: _c, sourceKey: _s, ...ref } = refOf(row, false);
  return ref;
}

type DecisionRow = Prisma.OwnerDecisionGetPayload<object>;

/** A record as the API shows it. */
export function toOwnerDecision(row: DecisionRow): OwnerDecision {
  return {
    id: row.id,
    sourceKey: row.sourceKey,
    channelId: row.channelId,
    episodeId: row.episodeId,
    projectId: row.projectId,
    stage: row.stage,
    kind: row.kind,
    artifactKind: row.artifactKind,
    artifactId: row.artifactId,
    artifactVersion: row.artifactVersion,
    guideVersion: row.guideVersion,
    judgementId: row.judgementId,
    judge: (row.judge ?? null) as DecisionJudge | null,
    machine: (row.machine ?? null) as Record<string, unknown> | null,
    choice: row.choice as OwnerDecision['choice'],
    agreement: row.agreement,
    reason: row.reason,
    reasonTags: row.reasonTags as OwnerDecision['reasonTags'],
    reasonAsked: row.reasonAsked,
    actor: row.actor,
    createdAt: row.createdAt.toISOString(),
    reasonAt: row.reasonAt?.toISOString() ?? null,
    mock: row.mock,
  };
}

/**
 * The "Why?" row's answer (§3.4), or a reason added or changed later (from the Activity feed), for seven days after
 * the decision: chips, one line, or a skip. It is given to the record and to its siblings of the same kind (a Gate 1
 * start's stories picked). A skip marks only a row that was asked and is still unanswered. A required reason (a Gate 1
 * denial's, a Gate 2 rejection's) is the decision's own and is kept: chips are added to it, words are not. Never
 * changes the decision.
 */
export async function giveReason(db: Database, id: string, raw: DecisionReasonInput, now: Date = new Date()): Promise<OwnerDecision> {
  const input = DecisionReasonInput.parse(raw);
  const row = await db.ownerDecision.findUnique({ where: { id } });
  if (!row) throw new NotFoundError('Decision', id);
  if (now.getTime() - row.createdAt.getTime() > WHY_ASK.editableDays * 86_400_000) throw new ConflictError(`A reason can be given for ${WHY_ASK.editableDays} days after the decision: this one was made on ${row.createdAt.toISOString().slice(0, 10)}`);
  const group = sourceGroup(row.sourceKey);
  const siblings = { kind: row.kind, OR: [{ sourceKey: group }, { sourceKey: { startsWith: `${group}#` } }] };
  if (input.skip) {
    await db.ownerDecision.updateMany({ where: { ...siblings, reasonAsked: 'ASKED', reason: null, reasonTags: { isEmpty: true } }, data: { reasonAsked: 'SKIPPED' } });
  } else {
    await db.$transaction(async (tx) => {
      const rows = await tx.ownerDecision.findMany({ where: siblings, select: { id: true, reasonAsked: true, reason: true, reasonTags: true } });
      for (const r of rows) {
        // A required reason is the decision's own (the Gate 1 denial's, the Gate 2 rejection's line): kept as given.
        const reason = input.reason !== undefined && r.reasonAsked !== 'REQUIRED' ? input.reason || null : r.reason;
        const reasonTags = input.tags ?? r.reasonTags;
        const answered = reason !== null || reasonTags.length > 0;
        await tx.ownerDecision.update({
          where: { id: r.id },
          data: { reason, reasonTags, reasonAt: answered ? now : null, ...(r.reasonAsked === 'SKIPPED' && answered ? { reasonAsked: 'ASKED' as const } : {}) },
        });
      }
    });
  }
  return toOwnerDecision(await db.ownerDecision.findUniqueOrThrow({ where: { id } }));
}

/** The newest records, for the Activity feed and for checking capture (`episodeId`, `channelId`, `projectId` narrow it). */
export async function listDecisions(db: Database, q: { episodeId?: string; channelId?: string; projectId?: string; limit?: number } = {}): Promise<OwnerDecision[]> {
  const rows = await db.ownerDecision.findMany({
    where: { ...(q.episodeId ? { episodeId: q.episodeId } : {}), ...(q.channelId ? { channelId: q.channelId } : {}), ...(q.projectId ? { projectId: q.projectId } : {}) },
    orderBy: [{ createdAt: 'desc' }, { sourceKey: 'asc' }],
    take: Math.min(Math.max(q.limit ?? 50, 1), 200),
  });
  return rows.map(toOwnerDecision);
}
