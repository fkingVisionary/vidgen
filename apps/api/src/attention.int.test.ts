import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide, type ActivityView, type AutonomyLevel, type InboxView, type JobStatus, type JobType, type ProductionsBoardView, type ProjectStatus } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The "Needs you" queue on the inbox (GET /api/inbox: cards and attention) and the activity feed (GET /api/activity),
 * through the real application on a seeded database: films in each state a card is made for, and the ones that must
 * make none (an archived film, a paused channel's film, a running one). Every row is seeded directly; nothing runs a
 * stage, the Autopilot or a provider.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true' });
  const c = createContainer(env, pino({ level: 'silent' }), { db });
  const app = await buildApp(c);
  open.push({ app, c });
  const get = async <T>(url: string) => {
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode, `${url}: ${res.body.slice(0, 300)}`).toBe(200);
    return res.json<T>();
  };
  const post = (url: string) => app.inject({ method: 'POST', url, payload: {} });
  return { c, app, get, post };
}

const json = (v: unknown) => v as Prisma.InputJsonValue;
const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

async function channel(slug: string, level: AutonomyLevel, status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' = 'ACTIVE') {
  const name = slug.replace(/(^|-)(\w)/g, (_, dash: string, ch: string) => `${dash ? ' ' : ''}${ch.toUpperCase()}`);
  const c = await db.channel.create({ data: { slug, name, autonomyLevel: level, status } });
  const g = await db.channelStyleGuide.create({
    data: { channelId: c.id, version: 1, visualStyle: json(guide.visualStyle), captionStyle: json(guide.captionStyle), musicTone: json(guide.musicTone), pacing: json(guide.pacing), rules: json(guide.rules), profile: json(HISTORY_ECONOMICS_PROFILE) },
  });
  return { id: c.id, slug, name, guideId: g.id };
}
type Channel = Awaited<ReturnType<typeof channel>>;

async function film(title: string, status: ProjectStatus, ch: Channel | null, o: { since?: number; failedFrom?: ProjectStatus; archived?: boolean } = {}) {
  return db.project.create({
    data: {
      slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      title,
      topic: 'A test film',
      status,
      failedFromStatus: o.failedFrom ?? null,
      phaseSeq: 3,
      createdAt: ago(900),
      statusChangedAt: ago(o.since ?? 30),
      channelId: ch?.id ?? null,
      channelGuideId: ch?.guideId ?? null,
      archivedAt: o.archived ? ago(1) : null,
    },
  });
}

const job = (projectId: string, type: JobType, status: JobStatus, o: { minutes?: number; error?: string; isMock?: boolean } = {}) =>
  db.job.create({
    data: {
      projectId,
      type,
      status,
      phaseSeq: 3,
      attempts: status === 'QUEUED' ? 0 : 1,
      createdAt: ago((o.minutes ?? 8) + 1),
      runAfter: ago((o.minutes ?? 8) + 1),
      startedAt: status === 'QUEUED' ? null : ago(o.minutes ?? 8),
      lockedAt: status === 'RUNNING' ? new Date() : null,
      completedAt: status === 'SUCCEEDED' || status === 'FAILED' ? ago(o.minutes ?? 8) : null,
      error: o.error ?? null,
      isMock: o.isMock ?? false,
    },
  });

const event = (projectId: string, type: string, message: string, data: Record<string, unknown>, minutes: number, jobId: string | null = null) =>
  db.projectEvent.create({ data: { projectId, jobId, type, message, data: json(data), createdAt: ago(minutes) } });

/** Films in each state a card is made for, and three that make none. */
async function seedStudio() {
  const l0 = await channel('needs-l0', 'L0');
  const l1 = await channel('needs-l1', 'L1');
  const paused = await channel('needs-paused', 'L0', 'PAUSED');

  // A stage gate at L0 (the owner's at every level here): waiting two hours.
  const gate = await film('Gate at L0', 'SCRIPT_REVIEW', l0, { since: 120 });
  // The Judge passed a script to the owner (an escalation with a code and a judgement, no key).
  const judged = await film('Judge escalated', 'SCRIPT_REVIEW', l1, { since: 50 });
  await event(judged.id, 'AUTOPILOT_ACTION', 'Judge escalated the script to you: the second act contradicts the research', { action: 'ESCALATED', gate: 'SCRIPT', judgementId: '0193b3c0-0000-7000-8000-00000000aaaa', status: 'SCRIPT_REVIEW', level: 'L1', code: 'judge-escalated' }, 40);
  // A budget stop keyed by the cap per video.
  const budget = await film('Over budget', 'SCRIPT_APPROVED', l1, { since: 30 });
  await event(budget.id, 'AUTOPILOT_ACTION', 'Cost overrun: the narration (about $2.00) would take this video to $16.20, over its budget of $15.00', { action: 'ESCALATED', gate: null, judgementId: null, status: 'SCRIPT_APPROVED', level: 'L1', code: 'budget', key: 'budget:SCRIPT_APPROVED:VOICE:3' }, 20);
  // A failed film and the job that failed it.
  const failed = await film('Failed research', 'FAILED', l1, { since: 15, failedFrom: 'RESEARCHING' });
  const failedJob = await job(failed.id, 'RESEARCH', 'FAILED', { minutes: 15, error: 'The research provider answered 503 three times\n  at call' });
  await event(failed.id, 'JOB_FAILED', 'RESEARCH failed after 1 attempt(s): The research provider answered 503 three times', { attempt: 1, error: 'The research provider answered 503 three times' }, 15, failedJob.id);
  await db.providerCall.create({ data: { projectId: failed.id, jobId: failedJob.id, kind: 'AI', provider: 'mock', operation: 'research', status: 'FAILED', estimatedCostUsd: 0.25, costBasis: 'ESTIMATED' } });
  // A failed upload: approved at Gate 2, then the platform refused it.
  const upload = await film('Upload failed', 'STORYBOARD_APPROVED', l1, { since: 200 });
  const script = await db.script.create({ data: { projectId: upload.id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: upload.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  const r = await db.animationRender.create({ data: { projectId: upload.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', maxCostUsd: 3, createdAt: ago(190), startedAt: ago(189), finishedAt: ago(150) } });
  await db.judgement.create({ data: { projectId: upload.id, gate: 'ANIMATION', artifactKind: 'animation_render', artifactId: r.id, verdict: 'PASS', summary: 'It is ready to watch.', rubricVersion: 'animation.1', rubric: json({}), autonomyLevel: 'L1', advisory: false, createdAt: ago(148) } });
  await db.videoPackage.create({ data: { projectId: upload.id, renderId: r.id, titles: json([]), description: 'd', chapters: json([]), tags: json([]), createdAt: ago(147) } });
  await db.publication.create({ data: { projectId: upload.id, channelId: l1.id, renderId: r.id, title: 'Upload failed', status: 'FAILED', error: 'The channel is not connected\n  at upload', approvedBy: 'owner', createdAt: ago(12), updatedAt: ago(10) } });
  // The channel's publishing account answers with an error.
  await db.channelConnection.create({ data: { channelId: l1.id, provider: 'test-platform', externalChannelId: 'channel-test', externalTitle: 'Needs L1', refreshTokenEnc: 'x.y.z', scopes: 'upload', status: 'ERROR', lastError: 'invalid_grant: Token has been expired or revoked.\nat refresh' } });
  // An idea waiting at Gate 1.
  const idea = await db.channelIdea.create({ data: { channelId: l0.id, title: 'The Emu War', hook: 'h', premise: 'p', angle: 'a', evidenceNotes: 'e', scores: json({ interest: 7, evidence: 7, fit: 7, novelty: 7 }), score: 7, targetMinutesMin: 8, targetMinutesMax: 12, createdAt: ago(100) } });

  // None of these makes a card: an archived film, a paused channel's film and idea, a film the machine works on.
  const archived = await film('Archived at a gate', 'SCRIPT_REVIEW', l0, { since: 500, archived: true });
  const held = await film('Paused channel film', 'SCRIPT_REVIEW', paused, { since: 400 });
  const heldFailed = await film('Paused channel failure', 'FAILED', paused, { since: 300, failedFrom: 'RESEARCHING' });
  await job(heldFailed.id, 'RESEARCH', 'FAILED', { minutes: 300 });
  const pausedIdea = await db.channelIdea.create({ data: { channelId: paused.id, title: 'A paused idea', hook: 'h', premise: 'p', angle: 'a', evidenceNotes: 'e', scores: json({}), score: 9, targetMinutesMin: 8, targetMinutesMax: 12 } });
  const running = await film('Running script', 'SCRIPT_DRAFT', l1, { since: 3 });
  await job(running.id, 'SCRIPT', 'RUNNING', { minutes: 2 });

  return { l0, l1, paused, gate, judged, budget, failed, failedJob, upload, idea, archived, held, heldFailed, pausedIdea, running };
}

describe('GET /api/inbox: the "Needs you" queue', () => {
  it('is empty with nothing waiting, and says how many productions run', async () => {
    const s = await start();
    const inbox = await s.get<InboxView>('/api/inbox');
    expect(inbox.cards).toEqual([]);
    expect(inbox.attention).toMatchObject({ count: 0, productions: 0, running: 0 });
    expect(Number.isNaN(Date.parse(inbox.attention.serverNow))).toBe(false);
  });

  it('makes one card for each thing waiting on the owner, most urgent first, and none for what must not show', async () => {
    const s = await start();
    const seed = await seedStudio();
    const inbox = await s.get<InboxView>('/api/inbox');

    // Failures (oldest first), then the stop, then what the Judge passed on, then the decisions (oldest first).
    expect(inbox.cards.map((c) => [c.kind, c.subject.title])).toEqual([
      ['JOB_FAILED', 'Failed research'],
      ['UPLOAD_FAILED', 'Upload failed'],
      // The connection's error is as old as the row (written now): the newest failure.
      ['CHANNEL_ERROR', 'Needs L1'],
      ['COST_OVERRUN', 'Over budget'],
      ['JUDGE_ESCALATED', 'Judge escalated'],
      ['STAGE_GATE', 'Gate at L0'],
      ['GATE_1_IDEA', 'The Emu War'],
    ]);
    expect(inbox.cards.map((c) => c.group)).toEqual(['FAILED', 'FAILED', 'FAILED', 'STOPPED', 'ESCALATED', 'DECISION', 'DECISION']);
    const shown = new Set(inbox.cards.map((c) => c.subject.id));
    for (const hidden of [seed.archived.id, seed.held.id, seed.heldFailed.id, seed.pausedIdea.id, seed.running.id]) expect(shown.has(hidden)).toBe(false);
    // The lists below the queue are as they were: a paused channel's idea is listed (without an Approve), not carded.
    expect(inbox.ideas.map((i) => i.title).sort()).toEqual(['A paused idea', 'The Emu War']);
    expect(inbox.videos.map((v) => v.projectId)).toEqual([seed.upload.id]);

    const byKind = Object.fromEntries(inbox.cards.map((c) => [c.kind, c]));
    expect(byKind.JOB_FAILED).toMatchObject({
      sentence: 'Research failed after 1 try',
      detail: 'The research provider answered 503 three times',
      channel: { slug: 'needs-l1', name: 'Needs L1' },
      production: { kind: 'FILM', id: seed.failed.id, slug: 'failed-research', href: '/projects/failed-research' },
      actions: [
        { key: 'RETRY', label: 'Retry', post: `/api/jobs/${seed.failedJob.id}/retry`, priceUsd: 4.5 },
        { key: 'OPEN', href: '/projects/failed-research', post: null },
      ],
    });
    expect(byKind.UPLOAD_FAILED).toMatchObject({ detail: 'The channel is not connected', actions: [{ key: 'APPROVE_AGAIN', href: `/#video-${seed.upload.id}`, post: null, priceUsd: null }] });
    expect(byKind.CHANNEL_ERROR).toMatchObject({ detail: 'invalid_grant: Token has been expired or revoked.', actions: [{ key: 'OPEN_CHANNEL', href: '/channels/needs-l1', post: null }] });
    expect(byKind.COST_OVERRUN).toMatchObject({ label: 'Over its budget', sentence: 'Stopped at the budget cap', code: 'BUDGET_STOP', actions: [{ key: 'SEE_BUDGET', post: null }] });
    expect(byKind.JUDGE_ESCALATED).toMatchObject({ sentence: 'The Judge passed this to you', detail: 'Judge escalated the script to you: the second act contradicts the research', actions: [{ key: 'REVIEW_SCRIPT', href: '/projects/judge-escalated/script', post: null }] });
    expect(byKind.STAGE_GATE).toMatchObject({ sentence: 'Your call: the script', actions: [{ key: 'REVIEW_SCRIPT', href: '/projects/gate-at-l0/script', post: null }] });
    expect(byKind.GATE_1_IDEA).toMatchObject({ subject: { type: 'IDEA', id: seed.idea.id }, actions: [{ key: 'DECIDE_IDEA', href: `/#idea-${seed.idea.id}`, post: null }] });
    // Only the retry is a call; nothing publishes or approves.
    expect(inbox.cards.flatMap((c) => c.actions).filter((a) => a.post !== null).map((a) => a.key)).toEqual(['RETRY']);

    // The badge counts the cards; the board's "Needs you" counts the same films.
    const board = await s.get<ProductionsBoardView>('/api/productions');
    expect(inbox.attention).toMatchObject({ count: 7, productions: 5, running: 1 });
    expect(board.counts.needsYou).toBe(inbox.attention.productions);
    const needsYou = await s.get<ProductionsBoardView>('/api/productions?view=needs-me');
    expect(needsYou.items.map((p) => p.id).sort()).toEqual(inbox.cards.filter((c) => c.production).map((c) => c.production!.id).sort());
  });

  it("calls the failed film's retry from its card, once: a second call is refused, and the card goes", async () => {
    const s = await start();
    const seed = await seedStudio();
    const card = (await s.get<InboxView>('/api/inbox')).cards.find((c) => c.kind === 'JOB_FAILED')!;
    const call = card.actions[0]!.post!;
    expect((await s.post(call)).statusCode).toBe(202);
    expect((await s.post(call)).statusCode).toBe(409);
    expect(await db.project.findUniqueOrThrow({ where: { id: seed.failed.id } })).toMatchObject({ status: 'RESEARCHING' });
    const after = await s.get<InboxView>('/api/inbox');
    expect(after.cards.some((c) => c.subject.id === seed.failed.id)).toBe(false);
  });
});

/** History beside the films: a status change, an approval, a judgement, a finished job, an idea batch and a decision, a channel paused, and an internal channel's film. */
async function seedHistory(seed: Awaited<ReturnType<typeof seedStudio>>) {
  await event(seed.gate.id, 'STATUS_CHANGED', 'SCRIPT_DRAFT → SCRIPT_REVIEW (AUTO)', { from: 'SCRIPT_DRAFT', to: 'SCRIPT_REVIEW', kind: 'AUTO', reason: 'All SCRIPT_DRAFT jobs succeeded', actor: 'system' }, 120);
  await event(seed.budget.id, 'APPROVAL_RECORDED', 'SCRIPT: APPROVED', { actor: 'dashboard', approvalId: '0193b3c0-0000-7000-8000-00000000bbbb', notes: null }, 31);
  await event(seed.budget.id, 'STATUS_CHANGED', 'SCRIPT_REVIEW → SCRIPT_APPROVED (APPROVAL)', { from: 'SCRIPT_REVIEW', to: 'SCRIPT_APPROVED', kind: 'APPROVAL', reason: 'SCRIPT approved', actor: 'dashboard' }, 30);
  const call = await db.providerCall.create({ data: { projectId: seed.judged.id, kind: 'AI', provider: 'mock', operation: 'judge', status: 'SUCCEEDED', isMock: true, estimatedCostUsd: 0.15, costBasis: 'ESTIMATED' } });
  const j = await db.judgement.create({ data: { projectId: seed.judged.id, gate: 'SCRIPT', artifactKind: 'script', artifactId: seed.judged.id, verdict: 'ESCALATE', summary: 'The second act contradicts the research.', rubricVersion: 'script.1', rubric: json({}), autonomyLevel: 'L1', advisory: false, costUsd: 0.15, providerCallId: call.id, createdAt: ago(41) } });
  await event(seed.judged.id, 'JUDGEMENT_RECORDED', 'Judge on the script: ESCALATE (score 5.0/10): The second act contradicts the research.', { judgementId: j.id, gate: 'SCRIPT', verdict: 'ESCALATE', score: 5, advisory: false, costUsd: 0.15 }, 41);
  const done = await job(seed.running.id, 'RESEARCH', 'SUCCEEDED', { minutes: 60, isMock: true });
  await db.providerCall.create({ data: { projectId: seed.running.id, jobId: done.id, kind: 'AI', provider: 'mock', operation: 'research', status: 'SUCCEEDED', isMock: true, estimatedCostUsd: 1.25, costBasis: 'ESTIMATED' } });
  await event(seed.running.id, 'JOB_SUCCEEDED', 'RESEARCH succeeded (MOCK) in 1200ms', { durationMs: 1200, attempt: 1, isMock: true }, 59, done.id);
  const batchCall = await db.providerCall.create({ data: { kind: 'AI', provider: 'mock', operation: 'generateObject', status: 'SUCCEEDED', isMock: true, estimatedCostUsd: 0.02, costBasis: 'ESTIMATED' } });
  await db.ideaBatch.create({ data: { channelId: seed.l0.id, status: 'SUCCEEDED', requested: 3, pitched: 2, rejected: 1, duplicates: 0, requestedBy: 'scheduler', providerCallId: batchCall.id, createdAt: ago(102), finishedAt: ago(101) } });
  await db.channelIdea.create({ data: { channelId: seed.l0.id, title: 'The Dancing Plague', hook: 'h', premise: 'p', angle: 'a', evidenceNotes: 'e', scores: json({}), score: 5, targetMinutesMin: 8, targetMinutesMax: 12, status: 'DENIED', decidedBy: 'dashboard', decidedAt: ago(90), reason: 'done to death' } });
  await db.channelIdea.create({ data: { channelId: seed.l0.id, title: 'A rejected one', hook: 'h', premise: 'p', angle: 'a', evidenceNotes: 'e', scores: json({}), score: 2, targetMinutesMin: 8, targetMinutesMax: 12, status: 'REJECTED', decidedBy: 'commissioning', decidedAt: ago(101) } });
  await db.channelStatusChange.create({ data: { channelId: seed.paused.id, fromStatus: 'ACTIVE', toStatus: 'PAUSED', fromLevel: 'L0', actor: 'dashboard', reason: 'Taking a break', createdAt: ago(450) } });
  // An internal channel's film: never in the feed.
  const bench = await db.channel.create({ data: { slug: 'bench-internal', name: 'Bench', autonomyLevel: 'L0', internal: true } });
  const hidden = await db.project.create({ data: { slug: 'bench-film', title: 'Bench film', topic: 't', status: 'SCRIPT_REVIEW', channelId: bench.id } });
  await event(hidden.id, 'STATUS_CHANGED', 'x', { from: 'SCRIPT_DRAFT', to: 'SCRIPT_REVIEW', kind: 'AUTO', actor: 'system' }, 5);
  return { bench, hidden };
}

describe('GET /api/activity', () => {
  it('reads what the studio did, newest first: when, the channel, the film, who, what, and what it cost', async () => {
    const s = await start();
    const seed = await seedStudio();
    const extra = await seedHistory(seed);
    const feed = await s.get<ActivityView>('/api/activity?limit=200');
    expect(feed.kinds).toEqual(['APPROVAL', 'AUTOPILOT', 'JUDGEMENT', 'JOB_FAILED', 'PUBLICATION', 'STATUS', 'IDEAS', 'CHANNEL']);
    expect(feed.next).toBeNull();
    const times = feed.lines.map((l) => Date.parse(l.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set(feed.lines.map((l) => l.id)).size).toBe(feed.lines.length);
    // Nothing of an internal channel; no finished job unless asked for; the commissioning's rejection is on its batch's line.
    expect(feed.lines.some((l) => l.production?.id === extra.hidden.id || l.channel?.id === extra.bench.id)).toBe(false);
    expect(feed.lines.some((l) => l.kind === 'JOB_DONE')).toBe(false);
    expect(feed.lines.some((l) => l.what.includes('A rejected one'))).toBe(false);

    const find = (what: string) => {
      const line = feed.lines.find((l) => l.what.startsWith(what));
      if (!line) throw new Error(`no line "${what}" in ${feed.lines.map((l) => l.what).join(' / ')}`);
      return line;
    };
    expect(find('Research failed')).toMatchObject({ kind: 'JOB_FAILED', who: 'SYSTEM', what: 'Research failed: The research provider answered 503 three times', costUsd: 0.25, channel: { slug: 'needs-l1' }, production: { slug: 'failed-research', href: '/projects/failed-research' } });
    expect(find('Judged the script')).toMatchObject({ kind: 'JUDGEMENT', who: 'JUDGE', what: 'Judged the script: passed to you (5/10): The second act contradicts the research.', costUsd: 0.15, mock: true, production: { slug: 'judge-escalated' } });
    expect(find('Judge escalated the script')).toMatchObject({ kind: 'AUTOPILOT', who: 'AUTOPILOT', costUsd: null });
    expect(find('Approved: Script')).toMatchObject({ kind: 'APPROVAL', who: 'OWNER', production: { slug: 'over-budget' } });
    expect(find('Moved from Script review to Script approved')).toMatchObject({ kind: 'STATUS', who: 'OWNER' });
    expect(find('Moved from Script draft to Script review')).toMatchObject({ kind: 'STATUS', who: 'SYSTEM' });
    expect(find('Approved for publishing')).toMatchObject({ kind: 'PUBLICATION', who: 'OWNER', production: { slug: 'upload-failed' } });
    expect(find('The upload failed')).toMatchObject({ kind: 'PUBLICATION', who: 'SYSTEM', what: 'The upload failed: The channel is not connected' });
    expect(find('Pitched 2 ideas')).toMatchObject({ kind: 'IDEAS', who: 'SCHEDULER', costUsd: 0.02, mock: true, channel: { slug: 'needs-l0' }, production: null });
    expect(find('Denied the idea')).toMatchObject({ kind: 'IDEAS', who: 'OWNER', what: 'Denied the idea "The Dancing Plague": done to death' });
    expect(find('Paused the channel')).toMatchObject({ kind: 'CHANNEL', who: 'OWNER', what: 'Paused the channel: Taking a break', channel: { slug: 'needs-paused' } });
  });

  it('pages by time: each page continues where the last ended, and together they are the whole feed', async () => {
    const s = await start();
    await seedHistory(await seedStudio());
    const whole = await s.get<ActivityView>('/api/activity?limit=200');
    const paged: string[] = [];
    let next: string | null = null;
    let pages = 0;
    do {
      const page: ActivityView = await s.get<ActivityView>(`/api/activity?limit=4${next ? `&before=${encodeURIComponent(next)}` : ''}`);
      expect(page.lines.length).toBeLessThanOrEqual(4);
      paged.push(...page.lines.map((l) => l.id));
      next = page.next;
      pages++;
    } while (next && pages < 20);
    expect(paged).toEqual(whole.lines.map((l) => l.id));
    expect(pages).toBe(Math.ceil(whole.lines.length / 4));
    expect((await s.app.inject({ method: 'GET', url: '/api/activity?before=nonsense' })).statusCode).toBe(400);
  });

  it("narrows to a channel, to kinds and to a time, and says no to a channel that is not the owner's", async () => {
    const s = await start();
    const seed = await seedStudio();
    await seedHistory(seed);
    const l0 = await s.get<ActivityView>('/api/activity?channel=needs-l0');
    expect(l0.lines.length).toBeGreaterThan(0);
    expect(l0.lines.every((l) => l.channel?.slug === 'needs-l0')).toBe(true);
    const done = await s.get<ActivityView>('/api/activity?kinds=JOB_DONE,JOB_FAILED');
    expect(done.kinds).toEqual(['JOB_DONE', 'JOB_FAILED']);
    expect(done.lines.map((l) => [l.kind, l.what, l.costUsd, l.mock])).toEqual([
      ['JOB_FAILED', 'Research failed: The research provider answered 503 three times', 0.25, false],
      ['JOB_DONE', 'Research finished', 1.25, true],
    ]);
    const recent = await s.get<ActivityView>(`/api/activity?since=${encodeURIComponent(ago(35).toISOString())}`);
    expect(recent.lines.length).toBeGreaterThan(0);
    expect(recent.lines.every((l) => Date.parse(l.at) >= Date.parse(ago(36).toISOString()))).toBe(true);
    expect((await s.app.inject({ method: 'GET', url: '/api/activity?channel=no-such-channel' })).statusCode).toBe(404);
    expect((await s.app.inject({ method: 'GET', url: '/api/activity?channel=bench-internal' })).statusCode).toBe(404);
  });
});
