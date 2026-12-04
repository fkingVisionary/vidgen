import { HISTORY_ECONOMICS_PROFILE, PRODUCTION_STEPS, deriveProgress, historyEconomicsGuide, type AutonomyLevel, type JobStatus, type JobType, type JudgeVerdict, type ProductionProgress, type ProjectStatus } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { BOARD_MAX_FILMS, PROGRESS_UNIT_COSTS_USD, loadProductionSnapshots, productionProgress, productionsBoard, resetProgressCaches, type ProgressDb, type ProgressDeps } from './loader.ts';

/**
 * The progress loader on a real database: the rows it reads become the snapshots the pure model derives from, in a
 * fixed number of statements whatever the number of films. Every row is seeded directly; nothing here runs a stage,
 * the Autopilot or a provider.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const guideContent = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

const NOW = new Date('2026-12-02T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const CONFIG = { videoCapUsd: 15, autopilotEnabled: true, workerConcurrency: 2, lockTimeoutMs: 900_000 };
const deps = (over: Partial<ProgressDeps['config']> = {}, client: ProgressDb = db): ProgressDeps => ({ db: client, config: { ...CONFIG, ...over }, now: () => NOW });

beforeEach(() => resetProgressCaches());

/** A client that counts the statements sent through it. */
function counting() {
  let statements = 0;
  const client = db.$extends({
    query: {
      $allOperations({ args, query }) {
        statements++;
        return query(args);
      },
    },
  });
  return { client: client as unknown as ProgressDb, count: () => statements, reset: () => (statements = 0) };
}

let seq = 0;

async function channel(slug: string, level: AutonomyLevel, o: { videoCapUsd?: number | null; status?: 'ACTIVE' | 'PAUSED' | 'ARCHIVED'; id?: string } = {}) {
  const c = await db.channel.create({ data: { ...(o.id ? { id: o.id } : {}), slug, name: slug.replace(/(^|-)(\w)/g, (_, dash: string, ch: string) => `${dash ? ' ' : ''}${ch.toUpperCase()}`), autonomyLevel: level, status: o.status ?? 'ACTIVE' } });
  const g = await db.channelStyleGuide.create({
    data: {
      channelId: c.id,
      version: 1,
      visualStyle: json(guideContent.visualStyle),
      captionStyle: json(guideContent.captionStyle),
      musicTone: json(guideContent.musicTone),
      pacing: json(guideContent.pacing),
      rules: json(guideContent.rules),
      profile: json({ ...HISTORY_ECONOMICS_PROFILE, production: { ...HISTORY_ECONOMICS_PROFILE.production, videoCapUsd: o.videoCapUsd ?? null } }),
    },
  });
  return { id: c.id, guideId: g.id, slug };
}
type SeededChannel = Awaited<ReturnType<typeof channel>>;

async function film(status: ProjectStatus, o: { channel?: SeededChannel; title?: string; failedFrom?: ProjectStatus; since?: number; created?: number; archived?: boolean; id?: string; pinned?: boolean } = {}) {
  seq++;
  const title = o.title ?? `Film ${seq}`;
  return db.project.create({
    data: {
      ...(o.id ? { id: o.id } : {}),
      slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      title,
      topic: 'A test film',
      status,
      failedFromStatus: o.failedFrom ?? null,
      phaseSeq: 3,
      createdAt: ago(o.created ?? 600 + seq),
      statusChangedAt: ago(o.since ?? 5),
      channelId: o.channel?.id ?? null,
      channelGuideId: o.channel && o.pinned !== false ? o.channel.guideId : null,
      archivedAt: o.archived ? ago(1) : null,
    },
  });
}

const job = (projectId: string, type: JobType, status: JobStatus, o: { started?: number; created?: number; attempts?: number; error?: string; runAfter?: Date; isMock?: boolean } = {}) =>
  db.job.create({
    data: {
      projectId,
      type,
      status,
      phaseSeq: 3,
      attempts: o.attempts ?? (status === 'QUEUED' ? 0 : 1),
      createdAt: ago(o.created ?? (o.started ?? 8) + 1),
      runAfter: o.runAfter ?? ago(o.created ?? (o.started ?? 8) + 1),
      startedAt: status === 'QUEUED' ? null : ago(o.started ?? 8),
      lockedAt: status === 'RUNNING' ? ago(0.2) : null,
      completedAt: status === 'SUCCEEDED' || status === 'FAILED' ? ago(1) : null,
      error: o.error ?? null,
      isMock: o.isMock ?? false,
    },
  });

const action = (projectId: string, data: Record<string, unknown>, message: string, minutes: number) => db.projectEvent.create({ data: { projectId, type: 'AUTOPILOT_ACTION', message, data: json(data), createdAt: ago(minutes) } });
const spend = (projectId: string, usd: number, basis: 'ESTIMATED' | 'VENDOR_REPORTED' | 'UNPRICED' = 'ESTIMATED') =>
  db.providerCall.create({ data: { projectId, kind: 'AI', provider: 'test', operation: 'generateObject', status: 'SUCCEEDED', ...(basis === 'VENDOR_REPORTED' ? { actualCostUsd: usd } : basis === 'ESTIMATED' ? { estimatedCostUsd: usd } : {}), costBasis: basis } });

/** An approved script, and a storyboard of it. */
async function storyboard(projectId: string, scope: 'FULL' | 'PARTIAL', version = 1) {
  const script = (await db.script.findFirst({ where: { projectId } })) ?? (await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } }));
  return db.storyboard.create({ data: { projectId, scriptId: script.id, version, status: 'APPROVED', scope } });
}

async function render(board: { id: string; projectId: string; version: number }, status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED', o: { created?: number; finished?: number; verdict?: JudgeVerdict; advisory?: boolean; packaged?: number; jobId?: string; error?: string } = {}) {
  const created = o.created ?? 60;
  const r = await db.animationRender.create({
    data: { projectId: board.projectId, storyboardId: board.id, storyboardVersion: board.version, status, maxCostUsd: 3, jobId: o.jobId ?? null, error: o.error ?? null, createdAt: ago(created), startedAt: status === 'QUEUED' ? null : ago(created - 1), finishedAt: status === 'SUCCEEDED' || status === 'FAILED' ? ago(o.finished ?? created - 16) : null },
  });
  if (o.verdict) {
    await db.judgement.create({
      data: { projectId: board.projectId, gate: 'ANIMATION', artifactKind: 'animation_render', artifactId: r.id, verdict: o.verdict, summary: o.verdict === 'PASS' ? 'It is ready to watch.' : 'Two shots show the wrong character.', rubricVersion: 'animation.1', rubric: json({}), autonomyLevel: 'L0', advisory: o.advisory ?? false, createdAt: ago((o.finished ?? created - 16) - 2) },
    });
  }
  if (o.packaged !== undefined) await db.videoPackage.create({ data: { projectId: board.projectId, renderId: r.id, titles: json([]), description: 'd', chapters: json([]), tags: json([]), createdAt: ago(o.packaged) } });
  return r;
}

async function voiceRun(projectId: string, kind: 'AUDITION' | 'FULL', number: number) {
  const script = (await db.script.findFirst({ where: { projectId } })) ?? (await db.script.create({ data: { projectId, version: 1, status: 'APPROVED' } }));
  const lv = (await db.languageVersion.findFirst({ where: { projectId } })) ?? (await db.languageVersion.create({ data: { projectId, language: 'en' } }));
  const profile = (await db.voiceProfile.findFirst()) ?? (await db.voiceProfile.create({ data: { name: 'Narrator', version: 1, provider: 'mock', voiceId: 'mock-voice', modelId: 'mock-model', language: 'en', outputFormat: 'mp3_44100_128', config: {} } }));
  return db.voiceRun.create({ data: { projectId, languageVersionId: lv.id, scriptId: script.id, profileId: profile.id, number, kind, scope: {}, strategy: 'PLAIN', settings: {} } });
}

const card = (cards: readonly ProductionProgress[], title: string) => {
  const found = cards.find((c) => c.title === title);
  if (!found) throw new Error(`no card titled ${title}`);
  return found;
};

describe('the number of statements', () => {
  /** `n` films across three channels and none, in every kind of state the loader reads rows for. */
  async function seedBoard(n: number) {
    const channels = [await channel(`alpha-${n}`, 'L1'), await channel(`beta-${n}`, 'L0', { videoCapUsd: 5 }), await channel(`gamma-${n}`, 'L1', { status: 'PAUSED' })];
    for (let i = 0; i < n; i++) {
      const ch = i % 4 === 3 ? undefined : channels[i % 4];
      const kind = i % 6;
      if (kind === 0) {
        const p = await film('SCRIPT_DRAFT', { ...(ch ? { channel: ch } : {}) });
        const j = await job(p.id, 'SCRIPT', 'RUNNING');
        await db.projectEvent.create({ data: { projectId: p.id, jobId: j.id, type: 'JOB_PROGRESS', message: 'Writing section 2 of 5', data: json({ step: 'draft' }), createdAt: ago(2) } });
        await spend(p.id, 3.1);
      } else if (kind === 1) {
        const p = await film('STORYBOARD_APPROVED', { ...(ch ? { channel: ch } : {}), since: 90 });
        const board = await storyboard(p.id, 'FULL');
        await render(board, 'SUCCEEDED', { verdict: 'PASS', packaged: 30 });
        await voiceRun(p.id, 'FULL', 1);
      } else if (kind === 2) {
        const p = await film('FAILED', { ...(ch ? { channel: ch } : {}), failedFrom: 'RESEARCHING' });
        await job(p.id, 'RESEARCH', 'FAILED', { attempts: 3, error: 'The provider answered 503' });
      } else if (kind === 3) {
        const p = await film('SCRIPT_REVIEW', { ...(ch ? { channel: ch } : {}), since: 30 });
        await action(p.id, { action: 'SENT_BACK', gate: 'SCRIPT', judgementId: null }, 'Judge sent the script back', 400);
        await action(p.id, { action: 'ESCALATED', gate: 'SCRIPT', judgementId: null, key: `unavailable:${p.id}` }, 'The Judge could not judge the script', 20);
      } else if (kind === 4) {
        const p = await film('RESEARCHING', { ...(ch ? { channel: ch } : {}) });
        await job(p.id, 'RESEARCH', 'QUEUED', { created: 3 });
      } else {
        await film('IDEA', { ...(ch ? { channel: ch } : {}) });
      }
    }
  }

  it('is the same for one film and for twenty-five: nine, and one more the first time a guide version is read', async () => {
    await seedBoard(1);
    const one = counting();
    expect(await loadProductionSnapshots(one.client, {}, 15)).toHaveLength(1);
    const cold = one.count();
    one.reset();
    await loadProductionSnapshots(one.client, {}, 15);
    const warm = one.count();

    // The same again with twenty-four more (the first one's rows are still there).
    await seedBoard(24);
    resetProgressCaches();
    const many = counting();
    expect(await loadProductionSnapshots(many.client, {}, 15)).toHaveLength(25);
    expect(many.count()).toBe(cold);
    many.reset();
    await loadProductionSnapshots(many.client, {}, 15);
    expect(many.count()).toBe(warm);

    expect(warm).toBe(9);
    expect(cold).toBe(10);

    // The detail view's history is one more, whatever the number of films it is asked for.
    many.reset();
    await loadProductionSnapshots(many.client, { history: true }, 15);
    expect(many.count()).toBe(warm + 1);

    // The board is the loader and nothing else.
    many.reset();
    const board = await productionsBoard(deps({}, many.client));
    expect(board.items).toHaveLength(25);
    expect(many.count()).toBe(warm);
  });

  it('asks nothing more when there is nothing to show', async () => {
    const none = counting();
    expect(await loadProductionSnapshots(none.client, {}, 15)).toEqual([]);
    expect(none.count()).toBe(1);
    expect(await loadProductionSnapshots(none.client, { projectIds: [] }, 15)).toEqual([]);
    expect(none.count()).toBe(1);
  });
});

describe('a mixed board', () => {
  async function seed() {
    const auto = await channel('odd-history', 'L1');
    const manual = await channel('money-stories', 'L0', { videoCapUsd: 5 });

    // Working: the script is being written, and says so.
    const writing = await film('SCRIPT_DRAFT', { channel: auto, title: 'The Great Emu War', since: 9 });
    const scriptJob = await job(writing.id, 'SCRIPT', 'RUNNING', { started: 8 });
    await db.projectEvent.create({ data: { projectId: writing.id, jobId: scriptJob.id, type: 'JOB_PROGRESS', message: 'An older note', data: json({ step: 'outline' }), createdAt: ago(6) } });
    await db.projectEvent.create({ data: { projectId: writing.id, jobId: scriptJob.id, type: 'JOB_PROGRESS', message: 'Writing section 2 of 5', data: json({ step: 'draft', progress: 0.4 }), createdAt: ago(2) } });
    await action(writing.id, { action: 'SENT_BACK', gate: 'SCRIPT', judgementId: null }, 'Judge sent the script back (1 of 2)', 9);
    await job(writing.id, 'RESEARCH', 'SUCCEEDED', { started: 300 });
    await spend(writing.id, 4.25, 'VENDOR_REPORTED');
    await spend(writing.id, 1.5, 'ESTIMATED');
    await spend(writing.id, 0, 'UNPRICED');

    // Queued behind it: research of another film.
    const queued = await film('RESEARCHING', { channel: auto, title: 'The Cadaver Synod', since: 3 });
    await job(queued.id, 'RESEARCH', 'QUEUED', { created: 3 });

    // Needs you: rendered, passed and packaged (Gate 2).
    const ready = await film('STORYBOARD_APPROVED', { channel: auto, title: 'The Dancing Plague', since: 200 });
    const board = await storyboard(ready.id, 'FULL', 2);
    await render(board, 'FAILED', { created: 180, error: 'An older try failed' });
    await render(board, 'SUCCEEDED', { created: 100, finished: 84, verdict: 'PASS', packaged: 80 });
    await voiceRun(ready.id, 'FULL', 1);

    // Needs you: the Autopilot stopped at the budget.
    const capped = await film('SCRIPT_APPROVED', { channel: auto, title: 'The Year Without a Summer', since: 50 });
    await action(capped.id, { action: 'ESCALATED', gate: null, judgementId: null, key: 'budget:SCRIPT_APPROVED:VOICE:3' }, 'The narration (about $2.00) would take this video to $16.20, over its budget of $15.00', 49);
    // An action from before the status changed is history, not the state.
    await action(capped.id, { action: 'ESCALATED', gate: 'SCRIPT', judgementId: null, key: 'unavailable:x' }, 'The Judge could not judge the script', 300);

    // Stuck: the research failed for good.
    const failed = await film('FAILED', { channel: manual, title: 'The London Beer Flood', failedFrom: 'RESEARCHING', since: 70 });
    await job(failed.id, 'RESEARCH', 'FAILED', { attempts: 3, error: 'The research provider answered 503 three times\n    at call (provider.ts:88)' });

    // Needs you at L0: the script gate. Two send-backs, one of them before the gate's last approval.
    const gate = await film('SCRIPT_REVIEW', { channel: manual, title: 'The Tulip Crash', since: 240 });
    await action(gate.id, { action: 'SENT_BACK', gate: 'SCRIPT', judgementId: null }, 'sent back', 900);
    await db.approval.create({ data: { projectId: gate.id, gate: 'SCRIPT', decision: 'APPROVED', projectStatus: 'SCRIPT_REVIEW', createdAt: ago(800) } });
    await action(gate.id, { action: 'SENT_BACK', gate: 'SCRIPT', judgementId: null }, 'sent back again', 700);

    // In no channel: an idea nobody started.
    await film('IDEA', { title: 'The Molasses Flood', since: 1000 });

    // Finished: published.
    const done = await film('STORYBOARD_APPROVED', { channel: auto, title: 'The Pig War', since: 3000 });
    const doneBoard = await storyboard(done.id, 'FULL');
    const doneRender = await render(doneBoard, 'SUCCEEDED', { created: 2900, finished: 2880, verdict: 'PASS', packaged: 2870 });
    await db.publication.create({ data: { projectId: done.id, channelId: auto.id, renderId: doneRender.id, status: 'PUBLISHED', title: 'The Pig War', approvedBy: 'owner', createdAt: ago(2800), updatedAt: ago(2790), uploadedAt: ago(2790) } });

    // Left out by default: an archived film, and the films of an archived channel.
    await film('SCRIPT_REVIEW', { channel: auto, title: 'An Archived Film', archived: true });
    const old = await channel('old-bench', 'L0', { status: 'ARCHIVED' });
    await film('RESEARCH_REVIEW', { channel: old, title: 'A Bench Film' });
    return { auto, manual, writing, queued, ready, capped, failed, gate, done };
  }

  it('gives every film one card, in the board\'s order, with the counts and the same per channel', async () => {
    const s = await seed();
    const board = await productionsBoard(deps());
    expect(board.serverNow).toBe(NOW.toISOString());
    expect(board.view).toBe('all');
    expect(board.items.map((c) => c.title)).toEqual([
      // Stuck.
      'The London Beer Flood',
      // Needs you, the longest wait first.
      'The Molasses Flood',
      'The Tulip Crash',
      'The Dancing Plague',
      'The Year Without a Summer',
      // Working, the least work left first.
      'The Great Emu War',
      'The Cadaver Synod',
      // Finished.
      'The Pig War',
    ]);
    expect(board.counts).toEqual({ total: 8, needsYou: 5, stuck: 1, working: 2, finished: 1 });
    expect(board.channels.map((g) => [g.channel?.slug ?? null, g.counts.total, g.counts.needsYou, g.ids.length])).toEqual([
      ['money-stories', 2, 2, 2],
      ['odd-history', 5, 2, 5],
      [null, 1, 1, 1],
    ]);
    expect(board.channels[1]!.channel).toEqual({ id: s.auto.id, slug: 'odd-history', name: 'Odd History', autonomyLevel: 'L1', status: 'ACTIVE' });
    for (const item of board.items) expect(item.steps.map((x) => x.step)).toEqual([...PRODUCTION_STEPS]);

    const writing = card(board.items, 'The Great Emu War');
    expect(writing).toMatchObject({ kind: 'FILM', id: s.writing.id, href: '/projects/the-great-emu-war', step: 'SCRIPT', phase: 'WORDS', health: 'OK', waitingOn: { who: 'WORKER', reason: 'Working on: Script', since: ago(8).toISOString() } });
    // The newest note of this try, with its fraction.
    expect(writing.activity).toEqual({ text: 'Writing section 2 of 5', since: ago(8).toISOString(), jobType: 'SCRIPT', fraction: 0.4, attempt: 1, maxAttempts: 3 });
    expect(writing.cost).toMatchObject({ spentUsd: 5.75, capUsd: 15, capSource: 'platform', over: false, enforced: true, includesEstimates: true, unpricedCalls: 1 });
    expect(writing.rework).toEqual([{ gate: 'SCRIPT', used: 1, limit: 2 }]);

    const queued = card(board.items, 'The Cadaver Synod');
    expect(queued.waitingOn).toMatchObject({ who: 'QUEUE', reason: 'Queued behind 1 job' });

    const ready = card(board.items, 'The Dancing Plague');
    expect(ready).toMatchObject({ step: 'GATE_2', phase: 'RELEASE', percent: 97, waitingOn: { who: 'OWNER', code: 'GATE_2', reason: 'Watch the video and approve it', action: { key: 'WATCH_VIDEO', href: '/inbox' } } });

    const capped = card(board.items, 'The Year Without a Summer');
    expect(capped.waitingOn).toMatchObject({ who: 'BUDGET', reason: 'Stopped at the budget cap', detail: 'The narration (about $2.00) would take this video to $16.20, over its budget of $15.00', since: ago(49).toISOString() });

    const failed = card(board.items, 'The London Beer Flood');
    expect(failed).toMatchObject({ health: 'STUCK', step: 'RESEARCH', waitingOn: { who: 'FAILURE', reason: 'Research failed after 3 tries', detail: 'The research provider answered 503 three times' } });
    expect(failed.cost).toMatchObject({ capUsd: 5, capSource: 'channel', enforced: false });

    const gate = card(board.items, 'The Tulip Crash');
    expect(gate.waitingOn).toMatchObject({ who: 'OWNER', code: 'GATE_SCRIPT', since: ago(240).toISOString(), action: { key: 'REVIEW_SCRIPT', href: '/projects/the-tulip-crash/script' } });
    // Send-backs count from the gate's last approval, as the Autopilot counts them.
    expect(gate.rework).toEqual([{ gate: 'SCRIPT', used: 1, limit: 2 }]);

    expect(card(board.items, 'The Molasses Flood')).toMatchObject({ channel: null, percent: 0, waitingOn: { who: 'OWNER', code: 'START' }, cost: { capUsd: 15, capSource: 'platform', enforced: false } });
    expect(card(board.items, 'The Pig War')).toMatchObject({ percent: 100, finished: true, waitingOn: { who: 'NOBODY', reason: 'Published', since: ago(2790).toISOString() } });
  });

  it('narrows the items by view, channel and limit, and never the counts', async () => {
    await seed();
    const titles = async (query: Parameters<typeof productionsBoard>[1]) => (await productionsBoard(deps(), query)).items.map((c) => c.title);
    expect(await titles({ view: 'needs-me' })).toEqual(['The London Beer Flood', 'The Molasses Flood', 'The Tulip Crash', 'The Dancing Plague', 'The Year Without a Summer']);
    expect(await titles({ view: 'finished' })).toEqual(['The Pig War']);
    expect(await titles({ view: 'active' })).toHaveLength(7);
    expect(await titles({ channel: 'money-stories' })).toEqual(['The London Beer Flood', 'The Tulip Crash']);
    expect(await titles({ limit: 2 })).toEqual(['The London Beer Flood', 'The Molasses Flood']);
    const narrowed = await productionsBoard(deps(), { view: 'finished', limit: 1 });
    expect(narrowed.counts).toEqual({ total: 8, needsYou: 5, stuck: 1, working: 2, finished: 1 });
    expect(narrowed.channels.map((g) => [g.channel?.slug ?? null, g.counts.total, g.ids.length])).toEqual([['money-stories', 2, 0], ['odd-history', 5, 1], [null, 1, 0]]);
  });

  it('leaves archived films and the films of archived channels out unless asked for', async () => {
    await seed();
    const titles = async (query: Parameters<typeof productionsBoard>[1]) => (await productionsBoard(deps(), { ...query, limit: 100 })).items.map((c) => c.title);
    expect(await titles({})).not.toContain('An Archived Film');
    expect(await titles({})).not.toContain('A Bench Film');
    expect(await titles({ archived: true })).toContain('An Archived Film');
    expect(await titles({ archived: true })).not.toContain('A Bench Film');
    expect(await titles({ internal: true })).toContain('A Bench Film');
    const archived = card((await productionsBoard(deps(), { archived: true, limit: 100 })).items, 'An Archived Film');
    expect(archived).toMatchObject({ flags: { archived: true }, waitingOn: { who: 'NOBODY', reason: 'Archived' }, health: 'OK' });
  });

  it('leaves the films of an internal channel out once channels has that column, and reads the same without it', async () => {
    const s = await seed();
    const before = (await loadProductionSnapshots(db, {}, 15)).map((l) => l.snapshot.project.title).sort();
    // The column another package adds (channels.internal), inside a transaction that is rolled back.
    const rollback = new Error('roll back');
    let inside: string[] = [];
    let asked: string[] = [];
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`ALTER TABLE channels ADD COLUMN internal boolean NOT NULL DEFAULT false`;
        expect((await loadProductionSnapshots(tx, {}, 15)).map((l) => l.snapshot.project.title).sort()).toEqual(before);
        await tx.$executeRaw`UPDATE channels SET internal = true WHERE id = ${s.manual.id}::uuid`;
        inside = (await loadProductionSnapshots(tx, {}, 15)).map((l) => l.snapshot.project.title);
        asked = (await loadProductionSnapshots(tx, { internal: true }, 15)).map((l) => l.snapshot.project.title);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(inside).toHaveLength(before.length - 2);
    expect(inside).not.toContain('The London Beer Flood');
    expect(inside).not.toContain('The Tulip Crash');
    expect(asked).toContain('The Tulip Crash');
    // Nothing of it is left.
    expect((await loadProductionSnapshots(db, {}, 15)).map((l) => l.snapshot.project.title).sort()).toEqual(before);
  });

  it('gives the detail view the same card as the board, with each step\'s start and end added', async () => {
    const s = await seed();
    await db.projectEvent.create({ data: { projectId: s.writing.id, type: 'STATUS_CHANGED', message: 'IDEA → RESEARCHING', data: json({ from: 'IDEA', to: 'RESEARCHING', kind: 'START', actor: 'owner@example.com' }), createdAt: ago(500) } });
    await db.projectEvent.create({ data: { projectId: s.writing.id, type: 'STATUS_CHANGED', message: 'RESEARCHING → RESEARCH_REVIEW', data: json({ from: 'RESEARCHING', to: 'RESEARCH_REVIEW', kind: 'COMPLETE', actor: 'system' }), createdAt: ago(480) } });
    const board = await productionsBoard(deps());
    for (const item of board.items) {
      const detail = await productionProgress(deps(), item.id);
      expect(detail, item.title).not.toBeNull();
      expect({ ...detail!, steps: detail!.steps.map(({ startedAt: _s, finishedAt: _f, decidedBy: _d, ...rest }) => rest) }, item.title).toEqual(item);
    }
    const detail = (await productionProgress(deps(), s.writing.id))!;
    expect(detail.steps.find((x) => x.step === 'RESEARCH')).toMatchObject({ startedAt: ago(500).toISOString(), finishedAt: ago(480).toISOString(), decidedBy: 'code' });
    expect(detail.steps.find((x) => x.step === 'GATE_2')).toMatchObject({ startedAt: null, finishedAt: null });
    // An archived film still has a card of its own; a film that does not exist has none.
    expect(await productionProgress(deps(), crypto.randomUUID())).toBeNull();
  });

  it('reads the kill switch and the worker settings from its configuration, not from the rows', async () => {
    const s = await seed();
    const off = await productionProgress(deps({ autopilotEnabled: false }), s.capped.id);
    expect(off).toMatchObject({ flags: { autopilotOff: true }, cost: { enforced: false } });
    const queuedAlone = await productionProgress(deps({ workerConcurrency: 1 }), s.queued.id);
    const queuedWide = await productionProgress(deps({ workerConcurrency: 4 }), s.queued.id);
    // One worker, one job running: the film waits for it. Four workers: it does not.
    expect(queuedAlone!.timing.left!.midSec).toBeGreaterThan(queuedWide!.timing.left!.midSec);
  });
});

describe('the cap a film is held to', () => {
  it("is its pinned guide version's within the platform's, read once per version, and an error in the Autopilot's words when it cannot be read", async () => {
    const low = await channel('low-cap', 'L1', { videoCapUsd: 5 });
    const high = await channel('high-cap', 'L1', { videoCapUsd: 40 });
    const bare = await db.channel.create({ data: { slug: 'no-guide', name: 'No Guide' } });
    await film('IDEA', { channel: low, title: 'Pinned Low' });
    await film('IDEA', { channel: high, title: 'Pinned High' });
    await film('IDEA', { channel: low, title: 'Not Pinned', pinned: false });
    await db.project.create({ data: { slug: 'bare', title: 'Bare', topic: 't', channelId: bare.id } });
    await db.project.create({ data: { slug: 'crossed', title: 'Crossed', topic: 't', channelId: low.id, channelGuideId: high.guideId } });
    await db.project.create({ data: { slug: 'orphan', title: 'Orphan', topic: 't', channelGuideId: high.guideId } });
    await db.project.create({ data: { slug: 'odd-format', title: 'Odd Format', topic: 't', channelId: low.id, channelGuideId: low.guideId, format: 'NO_SUCH_FORMAT' } });
    const broken = await channel('broken', 'L1');
    await db.channelStyleGuide.update({ where: { id: broken.guideId }, data: { profile: json({ production: { videoCapUsd: 'a lot' } }) } });
    await film('IDEA', { channel: broken, title: 'Broken Guide' });

    const caps = Object.fromEntries((await loadProductionSnapshots(db, {}, 15)).map((l) => [l.snapshot.project.title, l.snapshot.cap]));
    expect(caps['Pinned Low']).toEqual({ usd: 5, source: 'channel' });
    // A channel can lower its budget, never raise it past the platform's.
    expect(caps['Pinned High']).toEqual({ usd: 15, source: 'platform' });
    expect(caps['Not Pinned']).toEqual({ usd: 5, source: 'channel' });
    expect(caps['Bare']).toEqual({ usd: 15, source: 'platform' });
    expect(caps['Crossed']).toEqual({ error: "Project crossed is pinned to a guide version that is not one of Low Cap's" });
    expect(caps['Orphan']).toEqual({ error: 'Project orphan is pinned to a channel guide version but belongs to no channel' });
    expect(caps['Odd Format']).toMatchObject({ error: expect.stringContaining('its format "NO_SUCH_FORMAT" is not one of the guide\'s formats') });
    expect(caps['Broken Guide']).toMatchObject({ error: expect.stringContaining('it cannot be read') });

    const board = await productionsBoard(deps());
    expect(card(board.items, 'Broken Guide').cost).toMatchObject({ capUsd: null, capSource: null, capError: expect.stringContaining('it cannot be read') });
  });
});

describe("production's shape (the audit's §1.3)", () => {
  it('a film at VOICE_REVIEW with a finished render and package of a preview, 7.22 spent under a 5.00 cap', async () => {
    const ch = await channel('history-and-economics', 'L0', { videoCapUsd: 5, id: '0193b3c0-0000-7000-8000-0000000000c1' });
    const p = await film('VOICE_REVIEW', { channel: ch, title: 'Tulip Mania', since: 4000, created: 9000, id: '0193b3c0-0000-7000-8000-000000000001' });
    // The research, the story and the script ran; the narration job narrated a passage to hear the voice, four times.
    for (const type of ['RESEARCH', 'STORY_MINING', 'STORY_ARCHITECTURE', 'SCRIPT', 'VOICE'] as const) await job(p.id, type, 'SUCCEEDED', { started: 5000 });
    for (let n = 1; n <= 4; n++) await voiceRun(p.id, 'AUDITION', n);
    // A storyboard of the narrated passage (a preview), rendered eleven times; the newest judged not ready (advice) and packaged.
    const preview = await storyboard(p.id, 'PARTIAL', 3);
    for (let n = 0; n < 10; n++) await render(preview, n % 3 === 0 ? 'FAILED' : 'SUCCEEDED', { created: 3900 - n * 60 });
    await render(preview, 'SUCCEEDED', { created: 3000, finished: 2984, verdict: 'SEND_BACK', advisory: true, packaged: 2970 });
    await job(p.id, 'ANIMATION_RENDER', 'SUCCEEDED', { started: 3000 });
    await spend(p.id, 5.9, 'VENDOR_REPORTED');
    await spend(p.id, 1.32, 'ESTIMATED');
    await spend(p.id, 0, 'UNPRICED');
    await spend(p.id, 0, 'UNPRICED');

    const [loaded] = await loadProductionSnapshots(db, {}, 15);
    expect(loaded!.snapshot).toMatchObject({
      project: { status: 'VOICE_REVIEW' },
      narration: { runs: 4, whole: false },
      storyboard: null,
      render: null,
      preview: { renders: 11, newest: { status: 'SUCCEEDED', judgement: { verdict: 'SEND_BACK', advisory: true }, packagedAt: ago(2970).toISOString() } },
      publication: null,
      spend: { spentUsd: 7.22, includesEstimates: true, unpricedCalls: 2 },
      cap: { usd: 5, source: 'channel' },
    });

    const board = await productionsBoard(deps({ autopilotEnabled: false }));
    const [item] = board.items;
    // The preview finishes no step: the film is where its status says, and the whole script is not narrated.
    expect(item).toMatchObject({
      percent: 41,
      step: 'NARRATE',
      phase: 'VOICE',
      health: 'ATTENTION',
      waitingOn: { who: 'OWNER', code: 'NO_NARRATION', reason: 'There is no narration of the whole script yet', action: { key: 'NARRATE', label: 'Narrate the script', href: '/projects/tulip-mania/voice' } },
      cost: { spentUsd: 7.22, capUsd: 5, capSource: 'channel', over: true, enforced: false, includesEstimates: true, unpricedCalls: 2 },
      preview: { renders: 11, status: 'SUCCEEDED', judge: 'SEND_BACK', packaged: true },
    });
    expect(item!.steps.filter((x) => x.status === 'DONE').map((x) => x.step)).toEqual(['DISCOVER', 'GATE_1', 'RESEARCH', 'EVALUATE', 'COMMISSION', 'SCRIPT', 'SCRIPT_QA']);
    expect(board.counts).toEqual({ total: 1, needsYou: 1, stuck: 0, working: 0, finished: 0 });
    // The same card from the pure model, given the same rows.
    expect(deriveProgress(loaded!.snapshot, { now: NOW.toISOString(), ...CONFIG, autopilotEnabled: false, unitCostsUsd: PROGRESS_UNIT_COSTS_USD })).toEqual(item);
    // Kept whole, as the board builder's example: ids and times are fixed, so the file never changes by itself.
    await expect(`${JSON.stringify(board, null, 2)}\n`).toMatchFileSnapshot('./__snapshots__/production-shape.board.json');
  });
});

describe('a render that was retried', () => {
  it("reads the retry as the render's job by the render it names, while the render's row still names the failed one", async () => {
    const auto = await channel('odd-history', 'L1');
    const f = await film('STORYBOARD_APPROVED', { channel: auto, title: 'The Dancing Plague', since: 200 });
    const board = await storyboard(f.id, 'FULL', 2);
    await voiceRun(f.id, 'FULL', 1);
    const failedJob = await db.job.create({ data: { projectId: f.id, type: 'ANIMATION_RENDER', status: 'FAILED', phaseSeq: 3, attempts: 3, error: 'ffmpeg exited with code 1', createdAt: ago(60), startedAt: ago(59), completedAt: ago(40) } });
    const r = await render(board, 'FAILED', { created: 60, finished: 40, jobId: failedJob.id, error: 'ffmpeg exited with code 1' });
    await db.job.update({ where: { id: failedJob.id }, data: { input: json({ renderId: r.id, storyboardId: board.id, version: 2 }) } });

    const before = (await productionsBoard(deps())).items[0]!;
    expect(before.waitingOn).toMatchObject({ who: 'FAILURE', code: 'RENDER_FAILED', action: { key: 'RENDER_AGAIN' } });

    // What the retry route makes: a new job with the old one's input. The render's row is untouched until it is claimed.
    const retry = await db.job.create({ data: { projectId: f.id, type: 'ANIMATION_RENDER', status: 'QUEUED', phaseSeq: 3, attempts: 0, input: json({ renderId: r.id, storyboardId: board.id, version: 2 }), createdAt: ago(0.2), runAfter: ago(0.2) } });
    const [loaded] = await loadProductionSnapshots(db, {}, 15);
    expect(loaded!.snapshot.render).toMatchObject({ id: r.id, status: 'FAILED', jobId: failedJob.id, jobStatus: 'FAILED' });
    expect(loaded!.snapshot.jobs.active).toMatchObject([{ id: retry.id, type: 'ANIMATION_RENDER', status: 'QUEUED', renderId: r.id }]);

    const after = await productionsBoard(deps());
    expect(after.items[0]!.waitingOn).toMatchObject({ who: 'QUEUE', code: 'QUEUED_NEXT', reason: 'Next in the queue', action: { key: 'WATCH' } });
    expect(after.items[0]!.activity?.text).toBe('Next in the queue');
    expect(after.counts).toEqual({ total: 1, needsYou: 0, stuck: 0, working: 1, finished: 0 });
    // Only a render job names a render: nothing else carries the field.
    await job(f.id, 'RESEARCH', 'SUCCEEDED', { started: 900 });
    const [again] = await loadProductionSnapshots(db, {}, 15);
    expect(again!.snapshot.jobs.latest.find((j) => j.type === 'RESEARCH')).not.toHaveProperty('renderId');
  });
});

describe('a paused channel', () => {
  it('holds its films, counts them as neither needing the owner nor stuck, and its queued jobs are ahead of nobody', async () => {
    const live = await channel('odd-history', 'L1');
    const paused = await channel('money-stories', 'L1', { status: 'PAUSED' });
    // Queued first, in the paused channel: the queue does not claim it.
    const heldFilm = await film('RESEARCHING', { channel: paused, title: 'The Tulip Crash', since: 30 });
    await job(heldFilm.id, 'RESEARCH', 'QUEUED', { created: 30 });
    const gate = await film('SCRIPT_REVIEW', { channel: paused, title: 'The London Beer Flood', since: 400 });
    // Queued after it, in an active channel, with a worker busy elsewhere.
    const next = await film('RESEARCHING', { channel: live, title: 'The Cadaver Synod', since: 3 });
    await job(next.id, 'RESEARCH', 'QUEUED', { created: 3 });
    const busy = await film('SCRIPT_DRAFT', { channel: live, title: 'The Great Emu War', since: 9 });
    await job(busy.id, 'SCRIPT', 'RUNNING', { started: 8 });

    const loaded = await loadProductionSnapshots(db, {}, 15);
    const snap = (id: string) => loaded.find((l) => l.snapshot.project.id === id)!.snapshot;
    // Behind the running script only: the held research, though due first, is not in the way.
    expect(snap(next.id).queue).toEqual({ ahead: [{ type: 'SCRIPT', status: 'RUNNING', startedAt: ago(8).toISOString() }], running: 1 });

    const board = await productionsBoard(deps({ workerConcurrency: 2 }));
    const held = card(board.items, 'The Tulip Crash');
    expect(held.waitingOn).toMatchObject({ who: 'OWNER', code: 'CHANNEL_PAUSED', reason: 'Money Stories is paused', action: { key: 'OPEN_CHANNEL', href: '/channels/money-stories', post: null } });
    expect(held.activity?.text).toBe('Money Stories is paused');
    expect(held.health).toBe('OK');
    expect(held.flags.channelPaused).toBe(true);
    expect(card(board.items, 'The London Beer Flood').waitingOn).toMatchObject({ who: 'OWNER', code: 'CHANNEL_PAUSED' });
    expect(card(board.items, 'The Cadaver Synod').waitingOn).toMatchObject({ who: 'QUEUE', code: 'QUEUED_BEHIND_ONE' });
    expect(board.counts).toEqual({ total: 4, needsYou: 0, stuck: 0, working: 4, finished: 0 });
    expect(board.channels.find((g) => g.channel?.slug === 'money-stories')?.counts).toEqual({ total: 2, needsYou: 0, stuck: 0, working: 2, finished: 0 });
    // "Needs me" does not list them; they are active, not finished.
    expect((await productionsBoard(deps(), { view: 'needs-me' })).items).toEqual([]);
    expect((await productionsBoard(deps(), { view: 'active' })).items).toHaveLength(4);
    // Long after, with no worker anywhere: still paused, never "no worker is taking jobs".
    await db.job.deleteMany({ where: { projectId: busy.id } });
    const later = await productionsBoard({ ...deps(), now: () => new Date(NOW.getTime() + 3_600_000) });
    expect(card(later.items, 'The Tulip Crash').waitingOn.code).toBe('CHANNEL_PAUSED');
    expect(card(later.items, 'The Cadaver Synod').waitingOn.code).toBe('NO_WORKER');
    void gate;
  });
});

describe('the clock, the previews and the caches', () => {
  it("counts every age from the database's clock, the one job times are written with", async () => {
    await film('IDEA', { title: 'The Molasses Flood' });
    await db.$transaction(async (tx) => {
      // Inside a transaction the database's now() stands still: an answer computed from it carries exactly that time.
      const t = (await tx.$queryRaw<{ t: Date }[]>`SELECT now() AS t`)[0]!.t;
      await new Promise((resolve) => setTimeout(resolve, 40));
      const unclocked: ProgressDeps = { db: tx, config: CONFIG };
      const board = await productionsBoard(unclocked);
      expect(board.serverNow).toBe(t.toISOString());
      const [loaded] = await loadProductionSnapshots(tx, {}, 15);
      expect(loaded!.readAt).toBe(t.toISOString());
      // A clock handed in (tests) still wins.
      expect((await productionsBoard({ ...unclocked, now: () => NOW })).serverNow).toBe(NOW.toISOString());
    });
    // With nothing to read there is nothing to age: the answer still carries a time.
    await db.project.deleteMany({});
    expect(Number.isNaN(Date.parse((await productionsBoard({ db, config: CONFIG })).serverNow))).toBe(false);
  });

  it('counts as previews only the renders of storyboards of part of the script', async () => {
    const auto = await channel('odd-history', 'L0');
    const f = await film('STORYBOARD_APPROVED', { channel: auto, title: 'The Dancing Plague', since: 200 });
    // An older whole-film storyboard, rendered twice: neither the film's render nor a preview.
    const old = await storyboard(f.id, 'FULL', 1);
    await render(old, 'SUCCEEDED', { created: 900, finished: 880 });
    await render(old, 'FAILED', { created: 800, finished: 790 });
    // Two previews, three renders between them.
    const p1 = await storyboard(f.id, 'PARTIAL', 2);
    await render(p1, 'SUCCEEDED', { created: 700, finished: 690 });
    const p2 = await storyboard(f.id, 'PARTIAL', 3);
    await render(p2, 'FAILED', { created: 600, finished: 595 });
    await render(p2, 'SUCCEEDED', { created: 500, finished: 490, verdict: 'PASS', advisory: true });
    // The approved whole-film storyboard, rendered once.
    const whole = await storyboard(f.id, 'FULL', 4);
    const r = await render(whole, 'SUCCEEDED', { created: 100, finished: 84 });

    const [loaded] = await loadProductionSnapshots(db, {}, 15);
    expect(loaded!.snapshot.render?.id).toBe(r.id);
    expect(loaded!.snapshot.preview).toMatchObject({ renders: 3, newest: { status: 'SUCCEEDED', storyboardVersion: 3, judgement: { verdict: 'PASS' } } });
    expect(loaded!.snapshot).not.toHaveProperty('renderCount');
    const [item] = (await productionsBoard(deps())).items;
    expect(item!.preview).toMatchObject({ renders: 3, status: 'SUCCEEDED', judge: 'PASS' });

    // No preview at all: the older whole-film renders are not shown as one.
    await db.animationRender.deleteMany({ where: { storyboardId: { in: [p1.id, p2.id] } } });
    expect((await productionsBoard(deps())).items[0]!.preview).toBeNull();
  });

  it('never drops from the guide cache a version the answer still needs', async () => {
    const a = await channel('alpha', 'L0', { videoCapUsd: 5 });
    const b = await channel('beta', 'L0', { videoCapUsd: 7 });
    await film('IDEA', { channel: a, title: 'Film A' });
    await film('IDEA', { channel: b, title: 'Film B' });
    resetProgressCaches({ guideCacheMax: 1 });
    // Alpha's guide is read and kept; then an answer needs both with room for one.
    expect((await productionsBoard(deps(), { channel: 'alpha' })).items[0]!.cost).toMatchObject({ capUsd: 5, capError: null });
    for (let i = 0; i < 3; i++) {
      const both = (await productionsBoard(deps())).items;
      expect(card(both, 'Film A').cost).toMatchObject({ capUsd: 5, capSource: 'channel', capError: null });
      expect(card(both, 'Film B').cost).toMatchObject({ capUsd: 7, capSource: 'channel', capError: null });
    }
    // Room is made by forgetting what an answer does not read: beta's alone still reads right.
    expect((await productionsBoard(deps(), { channel: 'beta' })).items[0]!.cost).toMatchObject({ capUsd: 7, capError: null });
    expect((await productionsBoard(deps(), { channel: 'alpha' })).items[0]!.cost).toMatchObject({ capUsd: 5, capError: null });
  });

  it('answers with the seeds when the measured durations cannot be read, and says so once an answer', async () => {
    const auto = await channel('odd-history', 'L1');
    const f = await film('RESEARCHING', { channel: auto, title: 'The Cadaver Synod', since: 3 });
    await job(f.id, 'RESEARCH', 'RUNNING', { started: 2 });
    await film('IDEA', { title: 'The Molasses Flood' });
    const warned: string[] = [];
    const failing: ProgressDeps = {
      ...deps(),
      durations: () => {
        throw new Error('relation "jobs" is locked');
      },
      warn: (message, err) => warned.push(`${message} (${(err as Error).message})`),
    };
    const board = await productionsBoard(failing);
    expect(board.items).toHaveLength(2);
    expect(board.items.map((c) => c.timing.left?.basis)).toEqual(['SEEDED', 'SEEDED']);
    expect(board.items).toEqual((await productionsBoard(deps())).items);
    expect(warned).toEqual(['The measured durations could not be read: the progress estimates use the seeds (relation "jobs" is locked)']);
    const one = await productionProgress(failing, f.id);
    expect(one?.waitingOn).toMatchObject({ who: 'WORKER', code: 'RUNNING' });
    expect(warned).toHaveLength(2);
  });

  it('covers the newest 500 films, and says so', () => {
    expect(BOARD_MAX_FILMS).toBe(500);
  });
});

