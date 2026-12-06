import { DECISION_SOURCES, sourceGroup } from '@docengine/core';
import type { Database } from '@docengine/database';
import { captureFact, decisionEventTypes, silentLogger, type DecisionFact, type Logger } from '@docengine/pipeline';

/**
 * The decision reconciler (docs/design/LEARNING_LOOP.md §3.5): the codebase already rebuilds state from durable facts
 * (ANTHOLOGY_EPISODES.md §1.9), and this does the same for owner decisions. It reads the facts every decision path
 * records from (people's approvals, the episode events, the ledger's strikes, pronunciations, storyboard decisions,
 * script edits and section reviews, voice takes, review notes, house examples, ideas and film packages) and writes
 * any record that is missing, through the decision paths' own builders (captureFact), so a rebuilt record is the one
 * the path would have written. The source key makes it idempotent: a second run writes nothing.
 *
 * It runs once as the backfill (shortly after the server or the worker starts: the pilot's decisions, made before
 * Phase 0 shipped, are captured then), and nightly after that. Rebuilt records are NOT_ASKED. It never changes a
 * record that exists (a reason the owner gave stays), and it decides nothing.
 */

export interface ReconcileResult {
  /** Facts looked at whose records were missing. */
  missing: number;
  /** Records written. */
  written: number;
  /** Records written, by kind. */
  byKind: Record<string, number>;
  tookMs: number;
}

/** One fact and the source keys its records must have (one missing: its records are built again; those there are kept). */
interface Wanted {
  at: Date;
  fact: DecisionFact;
  keys: string[];
}

export async function reconcileDecisions(db: Database, opts: { logger?: Logger } = {}): Promise<ReconcileResult> {
  const logger = opts.logger ?? silentLogger;
  const started = Date.now();
  const have = new Set((await db.$queryRaw<{ g: string }[]>`SELECT DISTINCT split_part(source_key, '#', 1) AS g FROM owner_decisions`).map((r) => r.g));
  const wanted: Wanted[] = [];

  const approvals = await db.approval.findMany({ where: { decidedBy: { not: null }, NOT: { decidedBy: 'judge' } }, select: { id: true, episodeCutId: true, gate: true, decision: true, createdAt: true } });
  for (const a of approvals) {
    // A Gate 2 rejection's records are its GATE2_REJECTED event's.
    if (a.episodeCutId && !(a.gate === 'FINAL_VIDEO' && a.decision === 'APPROVED')) continue;
    wanted.push({ at: a.createdAt, fact: { approval: a.id }, keys: [DECISION_SOURCES.approval(a.id)] });
  }

  // A hold the Director cleared itself (EPISODE_RESUMED by "director", the facts having answered it) is nobody's
  // decision: it has no record (PILOT-DRY-2), so it is not looked for either.
  const events = await db.projectEvent.findMany({ where: { type: { in: decisionEventTypes() }, NOT: { type: 'EPISODE_RESUMED', data: { path: ['by'], equals: 'director' } } }, select: { id: true, createdAt: true } });
  for (const e of events) wanted.push({ at: e.createdAt, fact: { event: e.id }, keys: [DECISION_SOURCES.event(e.id)] });

  const strikes = await db.commissioningDecision.findMany({ where: { decisionKey: { startsWith: 'strike:' } }, select: { decisionKey: true, createdAt: true } });
  for (const s of strikes) wanted.push({ at: s.createdAt, fact: { ledger: s.decisionKey }, keys: [DECISION_SOURCES.ledger(s.decisionKey)] });

  const names = await db.voicePronunciation.findMany({ where: { updatedBy: { not: null }, NOT: [{ updatedBy: 'judge' }, { status: 'PENDING' }] }, select: { id: true, updatedAt: true } });
  for (const n of names) wanted.push({ at: n.updatedAt, fact: { pronunciation: n.id }, keys: [DECISION_SOURCES.pronunciation(n.id, n.updatedAt)] });

  const boards = await db.storyboardDecision.findMany({ where: { decidedBy: { not: null }, approvalId: null, carriedFromId: null, NOT: { decidedBy: 'judge' } }, select: { id: true, createdAt: true } });
  for (const b of boards) wanted.push({ at: b.createdAt, fact: { storyboardDecision: b.id }, keys: [DECISION_SOURCES.storyboardDecision(b.id)] });

  const notes = await db.reviewNote.findMany({ select: { id: true, author: true, status: true, resolvedBy: true, resolvedAt: true, createdAt: true } });
  for (const n of notes) {
    const keys = [...(n.author !== 'judge' ? [DECISION_SOURCES.note(n.id)] : []), ...((n.status === 'RULED' || n.status === 'DISMISSED') && n.resolvedBy && n.resolvedAt ? [DECISION_SOURCES.noteResolved(n.id, n.status)] : [])];
    if (keys.length) wanted.push({ at: n.createdAt, fact: { note: n.id }, keys });
  }

  const examples = await db.writingExample.findMany({ where: { reviewedBy: { not: null }, reviewedAt: { not: null }, status: { in: ['APPROVED', 'REJECTED'] } }, select: { id: true, status: true, version: true, reviewedAt: true } });
  for (const x of examples) wanted.push({ at: x.reviewedAt!, fact: { example: x.id }, keys: [DECISION_SOURCES.example(x.id, x.status, x.version)] });

  const ideas = await db.channelIdea.findMany({ where: { decidedBy: { not: null }, decidedAt: { not: null }, status: { in: ['APPROVED', 'DENIED', 'STARTED'] } }, select: { id: true, decidedAt: true } });
  for (const i of ideas) wanted.push({ at: i.decidedAt!, fact: { idea: i.id }, keys: [DECISION_SOURCES.idea(i.id, i.decidedAt!)] });

  const packages = await db.videoPackage.findMany({ where: { episodeCutId: null, OR: [{ chosenTitle: { not: null } }, { chosenThumbnail: { not: null } }] }, select: { id: true, chosenTitle: true, chosenThumbnail: true, updatedAt: true } });
  for (const p of packages) {
    const keys = [...(p.chosenTitle ? [DECISION_SOURCES.packagePick(p.id, 'title', p.chosenTitle)] : []), ...(p.chosenThumbnail ? [DECISION_SOURCES.packagePick(p.id, 'thumbnail', p.chosenThumbnail)] : [])];
    wanted.push({ at: p.updatedAt, fact: { package: p.id }, keys });
  }

  const missing = wanted.filter((w) => w.keys.some((k) => !have.has(sourceGroup(k)))).sort((a, b) => a.at.getTime() - b.at.getTime());
  const byKind: Record<string, number> = {};
  let written = 0;
  for (const w of missing) {
    for (const r of await captureFact(db, w.fact, { live: false, logger })) {
      if (!r.created) continue;
      written += 1;
      byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
    }
  }
  const result = { missing: missing.length, written, byKind, tookMs: Date.now() - started };
  if (written) logger.info(result, 'owner decisions reconciled: missing records written');
  else logger.debug(result, 'owner decisions reconciled: none missing');
  return result;
}

/**
 * The backfill, then nightly (§3.5). Started only where the job runner runs (one per deploy at most matters little:
 * a second run is a no-op). A failed run is logged; the next one tries again.
 */
export class DecisionReconciler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<ReconcileResult | null> | null = null;
  private readonly logger: Logger;

  constructor(
    private readonly deps: { db: Database; logger?: Logger },
    private readonly config: { intervalMs: number; firstAfterMs: number } = { intervalMs: 86_400_000, firstAfterMs: 30_000 },
  ) {
    this.logger = deps.logger ?? silentLogger;
  }

  start(): void {
    if (this.timer) return;
    this.first = setTimeout(() => void this.run(), this.config.firstAfterMs);
    this.first.unref?.();
    this.timer = setInterval(() => void this.run(), this.config.intervalMs);
    this.timer.unref?.();
  }

  /** One run (a run already going is joined, never doubled). */
  run(): Promise<ReconcileResult | null> {
    this.running ??= reconcileDecisions(this.deps.db, { logger: this.logger })
      .catch((err: unknown) => {
        this.logger.error({ err: err instanceof Error ? err.message : String(err) }, 'the owner decision reconciler failed: it runs again tomorrow');
        return null;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  async stop(): Promise<void> {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = null;
    this.timer = null;
    await this.running;
  }
}
