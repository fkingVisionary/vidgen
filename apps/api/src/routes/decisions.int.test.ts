import { randomBytes, randomUUID } from 'node:crypto';
import { addReviewNote, createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import type { DecisionRef, EpisodeFinalView, OwnerDecision } from '@docengine/core';
import { GATE2_REJECTED, YouTubeClient, tokenKey } from '@docengine/judge';
import { CountingSearch, FakePitchAI, pitchStory, themedPitch, type StoryOpts } from '@docengine/judge/episodes/testing';
import { reconcileDecisions } from '@docengine/learning';
import { EPISODE_STATUS_STAGE, captureFact, listDecisions } from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { gate2Episode, scriptedPlatform } from '../../../../test/fixtures/episode-gate2.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { buildApp } from '../app.ts';
import { createContainer, type AppContainer } from '../container.ts';
import { parseEnv } from '../env.ts';

/**
 * The learning loop's capture (LEARNING_LOOP §3, Phase 0) through the decision routes, on the production wiring: Gate 1
 * (the stories picked and left, a denial), Gate 2 (an approval over the Judge's hold with the title and thumbnail
 * picked, a rejection of what the Judge passed), a stop, and a note on the sample. Each route answers as before, plus
 * the record it wrote; a retry writes nothing; the "Why?" row's answer goes to the record (and its siblings); and the
 * reconciler rebuilds the same records from the facts. A scripted pitch writer, search and upload platform, MOCK
 * providers otherwise, a real database: nothing is paid.
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await c.director?.settled();
    await c.publisher.settled();
    await app.close();
    await c.close();
  }
  open = [];
});

const TOPIC = 'Fixes that backfired';

async function start() {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model', TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
  const ai = new FakePitchAI();
  const search = new CountingSearch();
  const platform = scriptedPlatform();
  const providers = { ...createProviders(ALL_MOCK), ai, research: search };
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers, youtube: new YouTubeClient({ clientId: 'test-client', clientSecret: 'test-secret', fetch: platform.fetch }) });
  const app = await buildApp(c);
  open.push({ app, c });
  const inject = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: object) => app.inject({ method, url, ...(payload ? { payload } : {}) });
  const ok = async <T>(res: Awaited<ReturnType<typeof inject>>, code = 200): Promise<T> => {
    expect(res.statusCode, res.body.slice(0, 600)).toBe(code);
    return res.json<T>();
  };
  return { c, env, ai, providers, inject, ok, key: tokenKey(env) };
}
type Started = Awaited<ReturnType<typeof start>>;

async function sayWhat(slug = 'say-what') {
  await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  return db.channel.findUniqueOrThrow({ where: { slug } });
}

/** Six stories pitched for a three-story episode (none named): K1…K6 in the writer's order. */
const pitch = () =>
  themedPitch(
    TOPIC,
    [
      { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637', era: '1637', region: 'Dutch Republic', tone: 'SCANDAL', score: 9 },
      { title: 'The Mississippi Bubble', subjectKey: 'Mississippi Company collapse, 1720', era: '1720', region: 'France', tone: 'TRAGEDY', score: 9 },
      { title: 'The Trillion-Dollar Note', subjectKey: 'Zimbabwean hyperinflation, 2008', era: '2008', region: 'Zimbabwe', tone: 'TRAGEDY', score: 8 },
      { title: 'The Island of Stone Money', subjectKey: 'Rai stones of Yap', era: '19th century', region: 'Micronesia', tone: 'WONDER', score: 8 },
      { title: 'The Paper Mark', subjectKey: 'German hyperinflation, 1923', era: '1923', region: 'Germany', tone: 'TRAGEDY', score: 8 },
      { title: 'The Coin That Was Too Pure', subjectKey: 'Byzantine solidus debasement, 1040s', era: '1040s', region: 'Byzantine Empire', tone: 'MYSTERY', score: 8 },
    ].map((o) => pitchStory(o as StoryOpts)),
  );

async function pitched(s: Started) {
  await sayWhat();
  s.ai.queue(pitch());
  const ep = await s.ok<{ id: string; frameProjectId: string }>(await s.inject('POST', '/api/channels/say-what/episodes/pitch', { stories: 3, topic: TOPIC }), 201);
  for (let i = 0; i < 3; i++) {
    await s.c.director?.settled();
    await s.c.runner.drain();
  }
  await s.c.director?.settled();
  expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('PITCHED');
  return ep;
}

const records = (where: { episodeId?: string; projectId?: string } = {}) => db.ownerDecision.findMany({ where, orderBy: [{ createdAt: 'asc' }, { sourceKey: 'asc' }] });

/**
 * The reconciler rebuilds every record the same from the facts (all records deleted first): all but the row's own id,
 * when it was written, and the "Why?" row's part (whether it was shown, and chips given with it).
 */
async function rebuildsTheSame(opts: { undated?: (r: OwnerDecision) => boolean } = {}) {
  const strip = (r: OwnerDecision) => {
    const { id: _id, reasonAsked: _a, reasonTags: _t, reasonAt: _at, ...rest } = r;
    // A film package's pick is dated by the package's last change (KI-406): rebuilt later, it carries that time.
    if (opts.undated?.(r)) return { ...rest, createdAt: null };
    return rest;
  };
  const before = (await allRecords()).map(strip);
  await db.ownerDecision.deleteMany({});
  const run = await reconcileDecisions(db);
  expect(run.written).toBe(before.length);
  expect((await allRecords()).map(strip)).toEqual(before);
  expect(await reconcileDecisions(db)).toMatchObject({ missing: 0, written: 0 });
}
const allRecords = async (): Promise<OwnerDecision[]> => (await listDecisions(db, { limit: 200 })).sort((a, b) => a.sourceKey.localeCompare(b.sourceKey));

describe('Gate 1', () => {
  it('records the stories picked and those left, once; answers as before plus its record; the "Why?" chips go to every pick', async () => {
    const s = await start();
    const ep = await pitched(s);
    const res = await s.ok<{ status: string; first: string[]; ownerDecision: DecisionRef }>(await s.inject('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', first: ['K4'] }));
    expect(res).toMatchObject({ status: 'COMMISSIONING', first: ['K4'] });
    expect(res.ownerDecision).toEqual({ id: expect.any(String), kind: 'GATE1_PICK', ask: true, overruled: false, reasonAsked: 'ASKED' });

    const rows = await records({ episodeId: ep.id });
    const picks = rows.filter((r) => r.kind === 'GATE1_PICK');
    const left = rows.filter((r) => r.kind === 'GATE1_NOT_PICKED');
    expect(picks.map((r) => (r.choice as { detail: { candidateKey: string } }).detail.candidateKey)).toEqual(expect.arrayContaining(['K4']));
    expect(picks).toHaveLength(3);
    expect(left).toHaveLength(3);
    expect(picks.find((r) => r.id === res.ownerDecision.id)).toMatchObject({ stage: 'GATE_1', projectId: ep.frameProjectId, artifactKind: 'episode_candidate', agreement: 'NONE', actor: 'dashboard' });
    expect(picks.every((r) => r.reasonAsked === 'ASKED')).toBe(true);
    expect(left.every((r) => r.reasonAsked === 'NOT_ASKED')).toBe(true);
    const event = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: 'EPISODE_THEME_DECIDED' } });
    expect(rows.every((r) => r.sourceKey.startsWith(`event:${event.id}#`) && r.createdAt.getTime() === event.createdAt.getTime())).toBe(true);

    // A retry: refused as before, and nothing written; the same fact captured again writes nothing either.
    expect((await s.inject('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE' })).statusCode).toBe(409);
    expect((await captureFact(db, { event: event.id }, { live: true })).every((r) => !r.created)).toBe(true);
    expect(await db.ownerDecision.count()).toBe(6);

    // The "Why?" row: chips on the decision go to every story picked, none to those left.
    const why = await s.ok<OwnerDecision>(await s.inject('PATCH', `/api/decisions/${res.ownerDecision.id}/reason`, { tags: ['makes-me-curious', 'fresh-story'] }));
    expect(why).toMatchObject({ id: res.ownerDecision.id, reasonTags: ['makes-me-curious', 'fresh-story'], reasonAsked: 'ASKED', reasonAt: expect.any(String) });
    const after = await records({ episodeId: ep.id });
    expect(after.filter((r) => r.kind === 'GATE1_PICK').every((r) => r.reasonTags.join() === 'makes-me-curious,fresh-story')).toBe(true);
    expect(after.filter((r) => r.kind === 'GATE1_NOT_PICKED').every((r) => r.reasonTags.length === 0)).toBe(true);

    const listed = await s.ok<{ items: OwnerDecision[] }>(await s.inject('GET', `/api/decisions?episodeId=${ep.id}`));
    expect(listed.items).toHaveLength(6);
    await rebuildsTheSame();
  });

  it('records a denial with its reason, required; then the stop of another episode', async () => {
    const s = await start();
    const ep = await pitched(s);
    const res = await s.ok<{ status: string; ownerDecision: DecisionRef }>(await s.inject('POST', `/api/episodes/${ep.id}/decision`, { decision: 'DENY', reason: 'Not these stories, thank you' }));
    expect(res).toMatchObject({ status: 'DENIED', ownerDecision: { kind: 'GATE1_DENY', ask: false, overruled: false, reasonAsked: 'REQUIRED' } });
    expect(await records({ episodeId: ep.id })).toEqual([expect.objectContaining({ kind: 'GATE1_DENY', reason: 'Not these stories, thank you', reasonAsked: 'REQUIRED', choice: { action: 'DENY', detail: { theme: TOPIC } } })]);
    // Chips on a required reason: the words stay the denial's own.
    await s.ok(await s.inject('PATCH', `/api/decisions/${res.ownerDecision.id}/reason`, { tags: ['seen-it-before'], reason: 'something else' }));
    expect(await db.ownerDecision.findUniqueOrThrow({ where: { id: res.ownerDecision.id } })).toMatchObject({ reason: 'Not these stories, thank you', reasonTags: ['seen-it-before'] });

    // Another episode, stopped by the owner.
    s.ai.queue(pitch());
    const other = await s.ok<{ id: string }>(await s.inject('POST', '/api/channels/say-what/episodes/pitch', { stories: 3, topic: 'Money that went wrong' }), 201);
    const stopped = await s.ok<{ status: string; ownerDecision: DecisionRef }>(await s.inject('POST', `/api/episodes/${other.id}/cancel`, { reason: 'Wrong topic (test)' }));
    expect(stopped).toMatchObject({ status: 'CANCELLED', ownerDecision: { kind: 'CANCEL' } });
    expect(await records({ episodeId: other.id })).toEqual([expect.objectContaining({ kind: 'CANCEL', stage: 'DISCOVER', reason: 'Wrong topic (test)', choice: expect.objectContaining({ action: 'STOP', detail: expect.objectContaining({ from: 'PITCHING' }) }) })]);
    await rebuildsTheSame();
  });

  it('records a story struck at Gate 1 (from its ledger row), and the answer to a hold with its note', async () => {
    const s = await start();
    const ep = await pitched(s);
    const res = await s.ok<{ status: string; struck: string[]; ownerDecision: DecisionRef }>(await s.inject('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', strike: ['K2'], first: ['K4'], reason: 'Not the bubble again' }));
    expect(res).toMatchObject({ status: 'COMMISSIONING', struck: ['K2'], ownerDecision: { kind: 'GATE1_PICK' } });
    await s.c.director?.settled();
    const rows = await records({ episodeId: ep.id });
    expect(rows.map((r) => r.kind).sort()).toEqual(['GATE1_NOT_PICKED', 'GATE1_NOT_PICKED', 'GATE1_PICK', 'GATE1_PICK', 'GATE1_PICK', 'GATE1_STRIKE']);
    const strike = rows.find((r) => r.kind === 'GATE1_STRIKE')!;
    expect(strike).toMatchObject({ sourceKey: `ledger:strike:${ep.id}:K2`, stage: 'GATE_1', artifactKind: 'episode_candidate', reason: 'Not the bubble again', reasonAsked: 'NOT_ASKED', actor: 'dashboard', choice: { action: 'STRIKE', detail: { candidateKey: 'K2', title: 'The Mississippi Bubble', retired: false } } });
    expect(rows.filter((r) => r.kind !== 'GATE1_STRIKE').every((r) => (r.choice as { detail: { candidateKey: string } }).detail.candidateKey !== 'K2')).toBe(true);
    // The strike again: nothing written.
    expect((await captureFact(db, { ledger: `strike:${ep.id}:K2` }, { live: true })).every((r) => !r.created)).toBe(true);

    // A hold the Director set (a budget hold, offering to go on); the owner answers it with a note.
    const e = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
    const escalated = await db.projectEvent.create({
      data: { projectId: e.frameProjectId, type: 'EPISODE_ESCALATED', message: 'The frame is over its cap (test)', data: { episodeId: ep.id, kind: 'budget', code: 'budget', key: `test-budget:${ep.id}`, status: e.status, message: 'The frame is over its cap (test)', choices: [{ action: 'CONTINUE', label: 'Go on' }] } },
    });
    await db.episode.update({ where: { id: ep.id }, data: { holdReason: 'budget: The frame is over its cap (test)', heldAt: escalated.createdAt } });
    const resumed = await s.ok<{ action: string; ownerDecision: DecisionRef }>(await s.inject('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE', note: 'Raised the cap' }));
    expect(resumed).toMatchObject({ action: 'CONTINUE', ownerDecision: { kind: 'HOLD_ANSWER', ask: false, reasonAsked: 'NOT_ASKED' } });
    const answer = (await records({ episodeId: ep.id })).find((r) => r.kind === 'HOLD_ANSWER');
    expect(answer).toMatchObject({ id: resumed.ownerDecision.id, stage: EPISODE_STATUS_STAGE[e.status], artifactKind: 'episode_hold', artifactId: escalated.id, reason: 'Raised the cap', choice: { action: 'CONTINUE', detail: { kind: 'budget', code: 'budget', key: `test-budget:${ep.id}` } } });
    // A second answer: refused as before (nothing held), nothing written.
    expect((await s.inject('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' })).statusCode).toBe(409);
    expect(await db.ownerDecision.count({ where: { kind: 'HOLD_ANSWER' } })).toBe(1);
    // PILOT-DRY-2: a hold the Director cleared itself, the facts having answered it (as DirectorCtx.clearAnsweredHold
    // writes it, by "director"), is no owner's answer: nothing is recorded, live or rebuilt.
    const cleared = await db.projectEvent.create({
      data: { projectId: e.frameProjectId, type: 'EPISODE_RESUMED', message: 'The Director cleared the hold (config): every name it waited for is decided', data: { episodeId: ep.id, action: 'CONTINUE', candidateKey: null, note: 'every name it waited for is decided', kind: 'config', code: 'names', escalationId: escalated.id, by: 'director' } },
    });
    expect(await captureFact(db, { event: cleared.id }, { live: true })).toEqual([]);
    expect(await db.ownerDecision.count({ where: { kind: 'HOLD_ANSWER' } })).toBe(1);
    await s.c.director?.settled();
    await rebuildsTheSame();
  });
});

describe('Gate 2', () => {
  const PACKAGE_TITLES = ['Hanoi paid a bounty for every rat tail', 'The emperor who fixed every price', 'When Germany clipped its own coins'];

  it('approving over the Judge’s hold: OWNER_KEPT, always asked; the title and thumbnail picked against the package’s first', async () => {
    const s = await start();
    const g = await gate2Episode(db, s.providers.storage, { packageTitles: PACKAGE_TITLES, connectWith: s.key, judge: { verdict: 'ESCALATE', summary: 'The middle story sags (test).' } });
    const res = await s.ok<{ decision: { decision: string; ownerDecision: DecisionRef }; final: EpisodeFinalView }>(
      await s.inject('POST', `/api/episodes/${g.episodeId}/final`, { decision: 'APPROVE', cutId: g.cut.id, title: PACKAGE_TITLES[1], thumbnail: 'subject-dominant', privacy: 'private' }),
    );
    expect(res.decision).toMatchObject({ decision: 'APPROVE', ownerDecision: { kind: 'GATE2_APPROVE', ask: true, overruled: true, reasonAsked: 'ASKED' } });
    const rows = await records({ episodeId: g.episodeId });
    expect(rows.map((r) => r.kind).sort()).toEqual(['GATE2_APPROVE', 'THUMBNAIL_PICK', 'TITLE_PICK']);
    expect(rows.find((r) => r.kind === 'GATE2_APPROVE')).toMatchObject({ stage: 'GATE_2', artifactKind: 'episode_cut', artifactId: g.cut.id, artifactVersion: 1, agreement: 'OWNER_KEPT', judge: { gate: 'EPISODE_FINAL', verdict: 'ESCALATE', score: 8.4 }, choice: { action: 'APPROVE', detail: { title: PACKAGE_TITLES[1], thumbnail: 'subject-dominant', privacy: 'private' } } });
    expect(rows.find((r) => r.kind === 'TITLE_PICK')).toMatchObject({ agreement: 'OWNER_REJECTED', machine: { first: PACKAGE_TITLES[0] }, reasonAsked: 'NOT_ASKED' });
    expect(rows.find((r) => r.kind === 'THUMBNAIL_PICK')).toMatchObject({ agreement: 'AGREE' });
    expect(await db.approval.count({ where: { episodeCutId: g.cut.id } })).toBe(1);

    // A second approval is refused as before; nothing more is written.
    expect((await s.inject('POST', `/api/episodes/${g.episodeId}/final`, { decision: 'APPROVE', cutId: g.cut.id, privacy: 'private' })).statusCode).toBeGreaterThanOrEqual(400);
    expect(await db.ownerDecision.count()).toBe(3);

    // Skipped: only the asked record is marked.
    await s.ok(await s.inject('PATCH', `/api/decisions/${res.decision.ownerDecision.id}/reason`, { skip: true }));
    expect((await records({ episodeId: g.episodeId })).map((r) => [r.kind, r.reasonAsked]).sort()).toEqual([
      ['GATE2_APPROVE', 'SKIPPED'],
      ['THUMBNAIL_PICK', 'NOT_ASKED'],
      ['TITLE_PICK', 'NOT_ASKED'],
    ]);
    await rebuildsTheSame();
  });

  it('rejecting what the Judge passed: OWNER_REJECTED, one record for the cut and one per part; the answer as before', async () => {
    const s = await start();
    const g = await gate2Episode(db, s.providers.storage, { packageTitles: PACKAGE_TITLES, connectWith: s.key });
    const reason = 'The first story says too little about the rats.';
    const res = await s.ok<{ decision: { decision: string; target: string[]; ownerDecision: DecisionRef } }>(await s.inject('POST', `/api/episodes/${g.episodeId}/final`, { decision: 'REJECT', cutId: g.cut.id, reason, target: ['S1', 'COLD_OPEN'], kind: 'words' }));
    expect(res.decision).toMatchObject({ decision: 'REJECT', target: ['S1', 'COLD_OPEN'], ownerDecision: { kind: 'GATE2_REJECT', overruled: true, reasonAsked: 'REQUIRED' } });
    expect(await db.projectEvent.count({ where: { projectId: g.frame.frameProjectId, type: GATE2_REJECTED } })).toBe(1);
    const rows = await records({ episodeId: g.episodeId });
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.kind === 'GATE2_REJECT' && r.reason === reason && r.reasonAsked === 'REQUIRED')).toBe(true);
    const cut = rows.find((r) => r.artifactKind === 'episode_cut')!;
    expect(cut).toMatchObject({ artifactId: g.cut.id, agreement: 'OWNER_REJECTED', judge: { verdict: 'PASS' }, choice: { action: 'REJECT', detail: { target: ['S1', 'COLD_OPEN'], kind: 'words' } } });
    expect(rows.filter((r) => r.artifactKind !== 'episode_cut').map((r) => [r.artifactKind, r.artifactId])).toEqual(expect.arrayContaining([['episode_segment', expect.any(String)]]));
    expect(rows.filter((r) => r.artifactKind === 'episode_segment')).toHaveLength(2);
    await rebuildsTheSame();
  });
});

describe('the sample page', () => {
  async function sample(s: Started, slug = 'say-what') {
    const ch = await sayWhat(slug);
    const project = await db.project.create({ data: { slug: `sample-${randomUUID().slice(0, 8)}`, title: 'Sample', topic: 'A sample scene', channelId: ch.id } });
    const job = await db.job.create({ data: { projectId: project.id, type: 'ANIMATION_RENDER', phaseSeq: 0, isMock: true, status: 'SUCCEEDED' } });
    return { ch, project, job, s };
  }

  it('records the owner’s word on a sample as a note, with its chips; another channel’s sample is not found', async () => {
    const s = await start();
    const { ch, job } = await sample(s);
    const res = await s.ok<{ noteId: string; ownerDecision: DecisionRef }>(await s.inject('POST', '/api/channels/say-what/sample/notes', { sampleId: job.id, tags: ['scenes-empty', 'narrator-in-the-way'], reason: 'The fish man is too small' }), 201);
    expect(res.ownerDecision).toMatchObject({ kind: 'NOTE', reasonAsked: 'ASKED' });
    expect(await db.reviewNote.findUniqueOrThrow({ where: { id: res.noteId } })).toMatchObject({ channelId: ch.id, targetKind: 'sample', targetRef: job.id, text: 'Scenes look empty; Narrator in the way. The fish man is too small', author: 'dashboard', status: 'OPEN' });
    expect(await db.ownerDecision.findUniqueOrThrow({ where: { id: res.ownerDecision.id } })).toMatchObject({ stage: 'SAMPLE', artifactKind: 'sample', artifactId: job.id, reason: 'The fish man is too small', reasonTags: ['scenes-empty', 'narrator-in-the-way'], mock: true });

    await sayWhat('other-channel');
    expect((await s.inject('POST', '/api/channels/other-channel/sample/notes', { sampleId: job.id, tags: ['looks-fine'] })).statusCode).toBe(404);
    expect((await s.inject('POST', '/api/channels/say-what/sample/notes', { sampleId: randomUUID(), tags: ['looks-fine'] })).statusCode).toBe(404);
    expect((await s.inject('POST', '/api/channels/say-what/sample/notes', { sampleId: job.id })).statusCode).toBe(400);
    expect(await db.reviewNote.count()).toBe(1);
  });
});

describe('the reason', () => {
  it('is refused for an unknown decision, an empty answer, or after seven days', async () => {
    const s = await start();
    expect((await s.inject('PATCH', `/api/decisions/${randomUUID()}/reason`, { tags: ['looks-fine'] })).statusCode).toBe(404);
    expect((await s.inject('PATCH', '/api/decisions/not-an-id/reason', { tags: ['looks-fine'] })).statusCode).toBe(404);
    const ch = await sayWhat();
    const note = await db.reviewNote.create({ data: { channelId: ch.id, targetKind: 'other', targetRef: 'x', text: 'Too dark', author: 'owner' } });
    const [made] = await captureFact(db, { note: note.id }, { live: true });
    expect((await s.inject('PATCH', `/api/decisions/${made!.id}/reason`, {})).statusCode).toBe(400);
    expect((await s.inject('PATCH', `/api/decisions/${made!.id}/reason`, { tags: ['nice'] })).statusCode).toBe(400);
    await db.ownerDecision.update({ where: { id: made!.id }, data: { createdAt: new Date(Date.now() - 8 * 86_400_000) } });
    const late = await s.inject('PATCH', `/api/decisions/${made!.id}/reason`, { reason: 'too late' });
    expect(late.statusCode).toBe(409);
    expect(late.json().message).toMatch(/^A reason can be given for 7 days after the decision/);
  });
});

describe('the film and library paths', () => {
  it('records an idea, a name, a film package’s picks, a house example and a note made a rule or dismissed, each once', async () => {
    const s = await start();
    const ch = await sayWhat();
    const count = () => db.ownerDecision.count();

    // A film's idea, turned down; a second decision is refused as before.
    const idea = await db.channelIdea.create({ data: { channelId: ch.id, status: 'PITCHED', title: 'The paper mark', hook: 'h', premise: 'p', angle: 'a', evidenceNotes: 'e', scores: { curiosity: 6 }, score: 6.2, band: 'review', targetMinutesMin: 8, targetMinutesMax: 12 } });
    await s.ok(await s.inject('POST', `/api/ideas/${idea.id}/decision`, { decision: 'DENY', reason: 'Seen it before' }));
    expect((await s.inject('POST', `/api/ideas/${idea.id}/decision`, { decision: 'DENY' })).statusCode).toBe(409);
    const decided = await db.channelIdea.findUniqueOrThrow({ where: { id: idea.id } });
    expect(await records()).toEqual([expect.objectContaining({ sourceKey: `idea:${idea.id}:${decided.decidedAt!.toISOString()}`, kind: 'IDEA_DECISION', stage: 'GATE_1', channelId: ch.id, machine: { score: 6.2, band: 'review', scores: { curiosity: 6 } }, choice: { action: 'DENY', detail: { title: 'The paper mark' } }, reason: 'Seen it before', reasonAsked: 'NOT_ASKED', actor: 'dashboard' })]);

    // A film: a name decided on its voice page; its package's title and thumbnail picked, the same pick twice.
    const film = await s.c.projects.createProject({ title: 'Tulips (test)', topic: 'Tulip mania' }, 'test');
    const name = await db.voicePronunciation.create({ data: { projectId: film.id, language: 'en', term: 'Haarlem', kind: 'place', method: 'DEFAULT', status: 'PENDING', source: 'DETECTED' } });
    await s.ok(await s.inject('PATCH', `/api/voice/pronunciations/${name.id}`, { method: 'ALIAS', pronunciation: 'HAR-lem', status: 'APPROVED' }));
    const named = await db.voicePronunciation.findUniqueOrThrow({ where: { id: name.id } });
    expect(await records({ projectId: film.id })).toEqual([expect.objectContaining({ sourceKey: `pronunciation:${name.id}:${named.updatedAt.toISOString()}`, kind: 'PRONUNCIATION', stage: 'NARRATE', machine: null, agreement: 'NONE', choice: expect.objectContaining({ action: 'APPROVED' }), reasonAsked: 'NOT_ASKED' })]);
    const pkg = await db.videoPackage.create({ data: { projectId: film.id, renderId: randomUUID(), titles: ['The bulb that broke a nation', 'Tulips, briefly'], description: 'd', chapters: [], tags: [], thumbnails: [{ layout: 'subject-dominant', assetId: randomUUID(), text: 'BROKE', paysOff: false }, { layout: 'mascot-reaction', assetId: randomUUID(), text: 'BROKE', paysOff: true }] } });
    await s.ok(await s.inject('PUT', `/api/packages/${pkg.id}/title`, { title: 'Tulips, briefly' }));
    await s.ok(await s.inject('PUT', `/api/packages/${pkg.id}/title`, { title: 'Tulips, briefly' }));
    await s.ok(await s.inject('PUT', `/api/packages/${pkg.id}/thumbnail`, { layout: 'mascot-reaction' }));
    const picks = (await records({ projectId: film.id })).filter((r) => r.kind !== 'PRONUNCIATION');
    expect(picks.map((r) => [r.kind, r.agreement, r.reasonAsked])).toEqual([
      ['TITLE_PICK', 'OWNER_REJECTED', 'NOT_ASKED'],
      ['THUMBNAIL_PICK', 'AGREE', 'NOT_ASKED'],
    ]);

    // A house example turned down; a second decision is refused as before.
    const example = await db.writingExample.create({ data: { exampleId: 'house-test-1', text: 'It was, briefly, the most expensive flower on earth.', textHash: 'hash-test-1', category: 'hook', quality: 'good', traits: [], strengths: [], weaknesses: [], spokenRhythm: 'short', narrativeFunction: 'hook', sourceType: 'script', createdBy: 'test' } });
    await s.ok(await s.inject('POST', `/api/writing/examples/${example.id}/decision`, { decision: 'REJECT', note: 'Too clever by half' }));
    expect((await s.inject('POST', `/api/writing/examples/${example.id}/decision`, { decision: 'REJECT' })).statusCode).toBe(409);
    expect((await records()).find((r) => r.kind === 'EXAMPLE_DECISION')).toMatchObject({ sourceKey: `example:${example.id}:REJECTED:1`, stage: 'LIBRARY', choice: { action: 'REJECT' }, reason: 'Too clever by half', reasonAsked: 'NOT_ASKED' });

    // Two notes on the channel: one made a rule, one dismissed; each again is refused, and nothing more is written.
    const kept = await addReviewNote(db, ch.id, { target: { kind: 'other', ref: 'the-intro' }, text: 'The intro runs long' }, 'dashboard');
    const dropped = await addReviewNote(db, ch.id, { target: { kind: 'other', ref: 'the-music' }, text: 'Louder music' }, 'dashboard');
    await s.ok(await s.inject('POST', `/api/review-notes/${kept.id}/rule`, { area: 'pacing' }));
    await s.ok(await s.inject('POST', `/api/review-notes/${dropped.id}/dismiss`, {}));
    const before = await count();
    expect((await s.inject('POST', `/api/review-notes/${kept.id}/rule`, { area: 'pacing' })).statusCode).toBe(409);
    expect((await s.inject('POST', `/api/review-notes/${dropped.id}/dismiss`, {})).statusCode).toBe(409);
    expect(await count()).toBe(before);
    const notes = (await records()).filter((r) => r.kind === 'NOTE' || r.kind === 'RULE_DECISION');
    expect(notes.map((r) => [r.kind, r.sourceKey, (r.choice as { action: string }).action, r.reasonAsked])).toEqual([
      ['NOTE', `note:${kept.id}`, 'NOTE', 'NOT_ASKED'],
      ['NOTE', `note:${dropped.id}`, 'NOTE', 'NOT_ASKED'],
      ['RULE_DECISION', `note:${kept.id}:RULED`, 'MAKE_RULE', 'NOT_ASKED'],
      ['RULE_DECISION', `note:${dropped.id}:DISMISSED`, 'DISMISS', 'NOT_ASKED'],
    ]);
    expect(notes.find((r) => r.kind === 'NOTE')).toMatchObject({ reason: 'The intro runs long', stage: 'LIBRARY', mock: false });

    // Every path captured again: nothing new.
    for (const fact of [{ idea: idea.id }, { pronunciation: name.id }, { package: pkg.id }, { example: example.id }, { note: kept.id }, { note: dropped.id }]) {
      expect((await captureFact(db, fact, { live: true })).every((r) => !r.created)).toBe(true);
    }
    expect(await count()).toBe(9);
    await rebuildsTheSame({ undated: (r) => r.kind === 'TITLE_PICK' });
  });
});
