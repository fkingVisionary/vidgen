import { randomBytes } from 'node:crypto';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { DECISION_KEYS, DEFAULT_DELIVERY, EPISODE_ESCALATED, EPISODE_STATUS_CHANGED, EpisodeEscalatedData, EpisodeStatusChangedData, spokenWordCount, type EpisodeFirstStoryView, type EpisodePageView, type PitchCandidate } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { EPISODE_PITCH_TASK } from '@docengine/judge';
import { CountingSearch, FakePitchAI, pitchStory, themedPitch } from '@docengine/judge/episodes/testing';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type ProviderSet, type TextGenerationResult } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { researched, scriptApproved } from '../../../test/fixtures/episode-director.ts';
import { cancelQueued, frameNarrated, frameRenderSettled, narrated, rendered, storiesOf, voiceProfile, withinCap } from '../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * An episode at L0 end to end (L0-EP, KI-615), on the production wiring and MOCK providers. At L0 the Judge decides
 * nothing on an episode's stories: the owner makes every step on each story's own pages, and the Autopilot only asks the
 * Judge for its advice on a finished render. The Director follows the owner's own decisions:
 *
 * - a story is commissioned once a person approves its research (no COMMISSION judgement: it waited forever before);
 * - story 1 voiced on its page passes the stop to read its script (recorded as "Looks good" records it), and a stop
 *   left open while its owner voiced it clears itself;
 * - Stop 2 comes on story 1's finished render with the Judge's advice, clears itself while story 1 is made again, and
 *   comes back on the new render; "Make the rest" keeps that render as story 1;
 * - in PRODUCING, a story's render the Judge only advised on waits for its owner: keep it (ACCEPT), or re-plan it and
 *   render it again (CONTINUE); story 1's watched render is its segment.
 *
 * Real: the container's Director, Autopilot, Judge (its advice) and EpisodeService, the routes, a real database.
 * Scripted: the models and search; what the owner does on the story pages and the media jobs leave, written by hand as
 * those stages leave them (as the one-story-first e2e does).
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

const NAMED = ['Hanoi rat bounty, 1902', "Diocletian's price edict, 301 AD", 'Kipper- und Wipperzeit, 1620s'];

function pilotPitch() {
  const named = [
    { title: 'The Great Hanoi Rat Hunt', subjectKey: 'Hanoi rat massacre, 1902', subject: 'economics', era: '1902', region: 'French Indochina, Hanoi', tone: 'ABSURD' as const, score: 8.4 },
    { title: 'The Emperor Who Fixed Every Price', subjectKey: "Diocletian's Edict on Maximum Prices, 301", subject: 'economics', era: '301 AD', region: 'Roman Empire', tone: 'SCANDAL' as const, score: 8.2 },
    { title: 'The Clipping Years', subjectKey: 'Kipper- und Wipperzeit, 1619–1623', subject: 'economics', era: '1620s', region: 'Holy Roman Empire', tone: 'ABSURD' as const, score: 8.0 },
  ];
  const others = [
    { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637', era: '17th century', region: 'Dutch Republic', tone: 'SCANDAL' as const },
    { title: 'The Mississippi Bubble', subjectKey: 'Mississippi Company collapse, 1720', era: '18th century', region: 'France', tone: 'TRAGEDY' as const },
    { title: 'The Island of Stone Money', subjectKey: 'Rai stones of Yap', era: '19th century', region: 'Micronesia', tone: 'WONDER' as const },
  ];
  const candidates: PitchCandidate[] = [...named.map((p, i) => ({ ...pitchStory(p), named: i + 1 })), ...others.map((o) => ({ ...pitchStory({ ...o, subject: 'economics', score: 7.5 }), named: null }))];
  return themedPitch('Money that stopped working', candidates);
}

class RoutingAI implements AIProvider {
  readonly info: ProviderInfo;
  constructor(
    readonly studio: FakeStudioAI,
    readonly pitch: FakePitchAI,
  ) {
    this.info = studio.info;
  }
  generateText(): Promise<TextGenerationResult> {
    return this.studio.generateText();
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task === EPISODE_PITCH_TASK) return this.pitch.generateObject(req);
    return this.studio.generateObject(req);
  }
}

async function start() {
  const env = parseEnv({
    DATABASE_URL: process.env.TEST_DATABASE_URL!,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WEB_DIST_DIR: '/nonexistent',
    AUTOPILOT_ENABLED: 'true',
    EPISODES_ENABLED: 'true',
    QA_MODEL: 'qa-mock',
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  });
  const studio = new FakeStudioAI();
  const pitch = new FakePitchAI();
  const ai = new RoutingAI(studio, pitch);
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research: new CountingSearch() };
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = async <T>(method: 'GET' | 'POST', url: string, payload?: object, code = 200): Promise<T> => {
    const res = await app.inject({ method, url, ...(payload ? { payload } : method === 'POST' ? { payload: {} } : {}) });
    expect(res.statusCode, res.body.slice(0, 600)).toBe(code);
    return res.json<T>();
  };
  return { c, studio, pitch, call, director: c.director!, episodes: c.episodes! };
}
type Run = Awaited<ReturnType<typeof start>>;

async function quiet(c: AppContainer): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await c.director?.settled();
    await c.autopilot.settled();
  }
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const episodeOf = (id: string) => db.episode.findUniqueOrThrow({ where: { id } });

/** The story's newest approved script tells its research's two key claims: one scene, two blocks, each citing its claim. */
async function scriptCites(projectId: string) {
  const script = await db.script.findFirstOrThrow({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const claims = await db.researchClaim.findMany({ where: { dossier: { projectId }, claimKey: { in: ['C001', 'C002'] } }, orderBy: { claimKey: 'asc' } });
  const lv = (await db.languageVersion.findFirst({ where: { projectId } })) ?? (await db.languageVersion.create({ data: { projectId, language: 'en' } }));
  const scene = await db.scene.create({ data: { scriptId: script.id, sceneKey: 'seq-1', sortOrder: 0, sequenceNumber: 1, title: 'The story (test)', targetDurationSec: 300, reviewStatus: 'APPROVED' } });
  const narration = await db.sceneNarration.create({ data: { sceneId: scene.id, languageVersionId: lv.id, text: claims.map((c) => c.statement).join('\n\n'), wordCount: claims.reduce((n, c) => n + spokenWordCount(c.statement), 0), estimatedDurationSec: 300 } });
  for (const [i, c] of claims.entries()) {
    const block = await db.scriptBlock.create({
      data: {
        scriptId: script.id,
        narrationId: narration.id,
        blockKey: `1.${i + 1}`,
        sortOrder: i,
        text: c.statement,
        generatedText: c.statement,
        infoClass: 'DOCUMENTED',
        delivery: json(DEFAULT_DELIVERY),
        visual: json({ intent: 'NONE', mustShow: [], mustAvoid: [], priority: 'NORMAL', fictional: false, note: '' }),
        wordCount: spokenWordCount(c.statement),
        estimatedDurationSec: 150,
      },
    });
    await db.scriptBlockClaim.create({ data: { blockId: block.id, claimId: c.id } });
  }
}

/** The owner's narration started on the story's page, as ProjectService.voiceJob leaves it: VOICE queued, VOICE_GENERATING. */
async function voicing(projectId: string) {
  await db.job.create({ data: { projectId, type: 'VOICE', status: 'QUEUED', phaseSeq: 5 } });
  await db.project.update({ where: { id: projectId }, data: { status: 'VOICE_GENERATING', statusChangedAt: new Date() } });
}

/** The owner's narration finished and approved on its page: its job done, a new approved assembly, VOICE_COMPLETE. */
async function voiced(projectId: string, profile: string) {
  await db.job.updateMany({ where: { projectId, type: 'VOICE', status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  await narrated(db, projectId, 300_000, profile);
}

/** A story's render finished, and the Autopilot asked the Judge for its advice on it (at L0 that is all it does). */
async function renderedAndAdvised(s: Run, projectId: string, judged: { verdict: 'PASS' | 'SEND_BACK' | 'ESCALATE'; summary: string; score: number }) {
  const r = await rendered(db, projectId);
  s.studio.judgements.ANIMATION = [judged];
  await s.c.autopilot.advance(projectId, 'ANIMATION_RENDER succeeded');
  await quiet(s.c);
  const advice = await db.judgement.findFirstOrThrow({ where: { projectId, gate: 'ANIMATION', artifactId: r.renderId } });
  expect(advice).toMatchObject({ advisory: true, autonomyLevel: 'L0' });
  const event = await db.projectEvent.findFirstOrThrow({ where: { projectId, type: 'AUTOPILOT_ACTION', AND: [{ data: { path: ['action'], equals: 'ADVISED' } }, { data: { path: ['judgementId'], equals: advice.id } }] } });
  return { ...r, judgementId: advice.id, verdict: advice.verdict, summary: advice.summary, eventId: event.id };
}

/** The owner approves the story's research on its page (the dashboard's route does the same). */
async function researchApproved(s: Run, projectId: string) {
  await s.c.projects.recordApproval(projectId, { gate: 'RESEARCH', decision: 'APPROVED' }, 'admin');
}

const statuses = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_STATUS_CHANGED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => {
    const d = EpisodeStatusChangedData.parse(e.data);
    return `${d.from ?? '-'}>${d.to} (${d.by})`;
  });

const lastEscalation = async (frameProjectId: string) =>
  EpisodeEscalatedData.parse((await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_ESCALATED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).at(-1)!.data);

const narratorOf = async (s: Run) => (await s.c.voice.createProfileFamily({ name: 'Say What narrator (test)' }, 'editor')).familyId;

describe('an episode at L0 (L0-EP): the Director follows the owner, who makes every step on the story pages', () => {
  it('commissions by their research approval, passes Stop 1 when they voice story 1, stops on its render with the advice, keeps it, and waits for them on each advised render', async () => {
    const s = await start();
    const slug = 'say-what-l0';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L0', voiceProfileFamilyId: await narratorOf(s) } });
    const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, named: NAMED });
    const look = async () => {
      const r = await s.director.advance(ep.id, 'test');
      await quiet(s.c);
      await withinCap(db, ep.id);
      return r;
    };
    s.pitch.queue(pilotPitch());
    await s.director.advance(ep.id, 'test');
    await s.c.runner.drain();
    await quiet(s.c);
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'PITCHED', holdReason: null });
    await s.call('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', oneStoryFirst: true });
    await quiet(s.c);

    // COMMISSIONING: story 1 researched. At L0 nobody decides its commission but the owner: the episode waits.
    const p1 = (await storiesOf(db, ep.id)).K1!;
    await researched(db, p1);
    await s.c.autopilot.advance(p1, 'RESEARCH succeeded');
    expect(await look()).toMatchObject({ status: 'COMMISSIONING', waiting: '1 story is still in research' });
    expect(await db.judgement.count({ where: { projectId: p1 } })).toBe(0);
    // The owner approves its research on its page: that commissions it, decided by them.
    await researchApproved(s, p1);
    await cancelQueued(db, ep.id);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    const approval = await db.approval.findFirstOrThrow({ where: { projectId: p1, gate: 'RESEARCH' } });
    expect(await db.episodeCandidate.findFirstOrThrow({ where: { episodeId: ep.id, projectId: p1 } })).toMatchObject({ status: 'ACCEPTED' });
    expect(await db.commissioningDecision.findMany({ where: { episodeId: ep.id, projectId: p1 } })).toEqual([
      expect.objectContaining({ decisionKey: DECISION_KEYS.researchApproved(approval.id), stage: 'RESEARCH', outcome: 'ACCEPTED', decidedBy: 'admin', judgementId: null }),
    ]);

    // Stop 1: its script approved on its page (no Judge pass at L0): the episode stops, saying it is approved.
    await scriptApproved(db, p1);
    await scriptCites(p1);
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    const script1 = await db.script.findFirstOrThrow({ where: { projectId: p1, status: 'APPROVED' } });
    expect(await lastEscalation(ep.frameProjectId)).toMatchObject({ kind: 'first-script', key: `first-script:${p1}:${script1.id}`, message: expect.stringMatching(/script v1 is approved: read it before anything is voiced/) });
    // The owner has it voiced on its page instead of tapping "Looks good": the stop clears itself, and is passed.
    await voicing(p1);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    expect(await episodeOf(ep.id)).toMatchObject({ holdReason: null, firstStoryProjectId: p1, restStartedAt: null });
    expect((await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`)).firstStory).toMatchObject({ stage: 'MAKING', projectId: p1 });
    const profile = await voiceProfile(db);
    await voiced(p1, profile);

    // Stop 2: story 1's render finished; the Judge only advised on it. The stop shows the advice.
    const r1 = await renderedAndAdvised(s, p1, { verdict: 'ESCALATE', summary: 'Two props float in the bank scenes (test).', score: 4 });
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    const watch1 = await lastEscalation(ep.frameProjectId);
    expect(watch1).toMatchObject({ kind: 'first-watch', key: `first-watch:${p1}:${r1.judgementId}`, message: expect.stringContaining(`The Judge only advised on it (${r1.verdict}): ${r1.summary}`) });
    let page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.progress.now).toMatchObject({ tone: 'YOU', sentence: 'Waiting for you: watch story 1' });
    const watch = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    expect(watch).toMatchObject({ stage: 'WATCH', stop: 'WATCH', video: { url: `/api/media/${r1.assetId}` }, judge: { verdict: r1.verdict } });

    // The owner makes story 1 again on its pages (voiced again): the stop clears itself and waits for the new render.
    await voicing(p1);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    expect(await episodeOf(ep.id)).toMatchObject({ holdReason: null, restStartedAt: null });
    await voiced(p1, profile);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    expect((await episodeOf(ep.id)).holdReason).toBeNull();
    const r2 = await renderedAndAdvised(s, p1, { verdict: 'PASS', summary: 'The props sit on the counters now (test).', score: 8 });
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    expect(await lastEscalation(ep.frameProjectId)).toMatchObject({ kind: 'first-watch', key: `first-watch:${p1}:${r2.judgementId}` });

    // "Make the rest": story 1's new render is kept; the others are commissioned now.
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
    expect((await episodeOf(ep.id)).restStartedAt).toBeInstanceOf(Date);
    await look();
    const byKey = await storiesOf(db, ep.id);
    expect(Object.keys(byKey).sort()).toEqual(['K1', 'K2', 'K3']);
    const [p2, p3] = [byKey.K2!, byKey.K3!];
    for (const p of [p2, p3]) {
      await researched(db, p);
      await researchApproved(s, p);
    }
    await cancelQueued(db, ep.id);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    for (const p of [p2, p3]) {
      await scriptApproved(db, p);
      await scriptCites(p);
    }
    s.studio.judgements.EPISODE = [{ score: 9 }];
    for (let i = 0; i < 3 && (await episodeOf(ep.id)).status !== 'NARRATING'; i++) await look();
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'NARRATING', holdReason: null });
    await cancelQueued(db, ep.id);
    for (const p of [p2, p3]) await narrated(db, p, 300_000, profile);
    expect(await look()).toMatchObject({ status: 'PRODUCING' });

    // PRODUCING: the stories rendered on their pages, the Judge advising on each; the frame written and narrated (by hand).
    await cancelQueued(db, ep.id);
    const r3 = await renderedAndAdvised(s, p2, { verdict: 'PASS', summary: 'Clear and on the narration (test).', score: 8 });
    const r4 = await renderedAndAdvised(s, p3, { verdict: 'SEND_BACK', summary: 'The map covers the narrator (test).', score: 4 });
    await frameNarrated(db, ep.id, 1, profile);
    // Story 1's watched render is its segment; K2's render waits for its owner: keep it, or re-plan it.
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const segments = async () => db.episodeSegment.findMany({ where: { episodeId: ep.id, orderVersion: 1, role: 'STORY' } });
    expect((await segments()).find((x) => x.storyProjectId === p1)).toMatchObject({ status: 'RENDERED', animationRenderId: r2.renderId });
    const held2 = await lastEscalation(ep.frameProjectId);
    expect(held2).toMatchObject({ kind: 'config', code: 'render-escalated', key: `member-escalated:${p2}:${r3.eventId}`, choices: [{ action: 'ACCEPT' }, { action: 'CONTINUE' }] });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.openHold).toMatchObject({ code: 'render-escalated', sentence: expect.stringMatching(/is rendered, and the Judge would pass it\. Watch it, then keep it as the story in the episode, or re-plan it/) });
    // Kept as it is.
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'ACCEPT' });
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    expect((await segments()).find((x) => x.storyProjectId === p2)).toMatchObject({ status: 'RENDERED', animationRenderId: r3.renderId });
    const kept = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frameProjectId, type: 'EPISODE_RENDER_ACCEPTED' } });
    expect(kept.message).toContain(`kept the render of "The Emperor Who Fixed Every Price" as it is (the Judge only advised on it: ${r3.verdict})`);
    // K3's render: the owner re-plans it on its storyboard page and renders it again; the new render waits for them too.
    const held3 = await lastEscalation(ep.frameProjectId);
    expect(held3).toMatchObject({ code: 'render-escalated', key: `member-escalated:${p3}:${r4.eventId}`, message: expect.stringContaining(`The Judge only advised on it (${r4.verdict}): ${r4.summary}`) });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.openHold!.sentence).toMatch(/the Judge found problems with it/);
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
    expect(await look()).toMatchObject({ status: 'PRODUCING' });
    expect((await episodeOf(ep.id)).holdReason).toBeNull();
    const r5 = await renderedAndAdvised(s, p3, { verdict: 'PASS', summary: 'The map is on the side now (test).', score: 8 });
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    expect(await lastEscalation(ep.frameProjectId)).toMatchObject({ key: `member-escalated:${p3}:${r5.eventId}` });
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'ACCEPT' });
    // Every story rendered: the frame render, then assembly.
    expect(await look()).toMatchObject({ status: 'PRODUCING' });
    expect((await episodeOf(ep.id)).holdReason).toBeNull();
    await frameRenderSettled(db, ep.id, 1, 'SUCCEEDED');
    expect(await look()).toMatchObject({ status: 'ASSEMBLING' });
    const done = await segments();
    expect(done.map((x) => [x.storyProjectId, x.status, x.animationRenderId]).sort()).toEqual(
      [
        [p1, 'RENDERED', r2.renderId],
        [p2, 'RENDERED', r3.renderId],
        [p3, 'RENDERED', r5.renderId],
      ].sort(),
    );

    expect(await statuses(ep.frameProjectId)).toEqual([
      '->PITCHING (owner)',
      'PITCHING>PITCHED (pitch)',
      'PITCHED>COMMISSIONING (dashboard)',
      'COMMISSIONING>SCRIPTING (director)',
      'SCRIPTING>COMMISSIONING (director)',
      'COMMISSIONING>SCRIPTING (director)',
      'SCRIPTING>ORDERING (director)',
      'ORDERING>NARRATING (director)',
      'NARRATING>PRODUCING (director)',
      'PRODUCING>ASSEMBLING (director)',
    ]);
    // Nothing was decided for the owner: no Judge decision on any story, only its advice on the renders.
    expect(await db.judgement.count({ where: { project: { episodeId: ep.id, kind: 'EPISODE_STORY' }, advisory: false } })).toBe(0);
  });
});
