import { randomBytes } from 'node:crypto';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import {
  AnimationRenderJobInput,
  DECISION_KEYS,
  DEFAULT_DELIVERY,
  EPISODE_ESCALATED,
  EPISODE_PROGRESS_WORDS,
  EPISODE_RESUMED,
  EPISODE_STATUS_CHANGED,
  EpisodeEscalatedData,
  EpisodeResumedData,
  EpisodeStatusChangedData,
  OWNER_HOLD_WORDS,
  serviceAwayError,
  spokenWordCount,
  type EpisodeFirstStoryView,
  type EpisodePageView,
  type InboxView,
  type PitchCandidate,
  type RenderAgainView,
} from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { EPISODE_PITCH_TASK } from '@docengine/judge';
import { CountingSearch, FakePitchAI, pitchStory, themedPitch } from '@docengine/judge/episodes/testing';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, createProviders, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type ProviderSet, type TextGenerationResult } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { researched, scriptApproved } from '../../../test/fixtures/episode-director.ts';
import { cancelQueued, frameRenderSettled, frameScriptWritten, narrated, rendered, storiesOf, voiceProfile, withinCap } from '../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { STORY_ESTIMATE_USD } from './episode-views.ts';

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
 *   render it again (CONTINUE); story 1's watched render is its segment;
 * - in PRODUCING, the presenter's lines (the frame) wait for the owner at each step nobody else takes at L0 (L0-FRAME,
 *   KI-640): their script approved, their lines voiced, their narration approved, each done on the frame's own page
 *   the hold links to; each hold clears itself once its step is done or under way, and none comes back.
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

async function start(extra: Record<string, string> = {}) {
  const env = parseEnv({
    DATABASE_URL: process.env.TEST_DATABASE_URL!,
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    WEB_DIST_DIR: '/nonexistent',
    AUTOPILOT_ENABLED: 'true',
    EPISODES_ENABLED: 'true',
    QA_MODEL: 'qa-mock',
    TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ...extra,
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

/**
 * The owner's narration of the whole approved script finished on its page, not approved yet, as the VOICE job leaves
 * it: its job done, a whole (FULL) run with a complete assembly, VOICE_REVIEW. Returns the assembly.
 */
async function recorded(projectId: string, profile: string, ms: number): Promise<string> {
  await db.job.updateMany({ where: { projectId, type: 'VOICE', status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  const script = await db.script.findFirstOrThrow({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const lv = (await db.languageVersion.findFirst({ where: { projectId } })) ?? (await db.languageVersion.create({ data: { projectId, language: 'en' } }));
  const number = (await db.voiceRun.count({ where: { projectId } })) + 1;
  const run = await db.voiceRun.create({ data: { projectId, languageVersionId: lv.id, scriptId: script.id, profileId: profile, number, kind: 'FULL', scope: { kind: 'FULL' }, strategy: 'RESTRAINED', settings: {} } });
  const assembly = await db.voiceAssembly.create({ data: { runId: run.id, projectId, scriptId: script.id, profileId: profile, version: 1, entries: [], timeline: [], totalDurationMs: ms, complete: true, qa: {} } });
  await db.project.update({ where: { id: projectId }, data: { status: 'VOICE_REVIEW', statusChangedAt: new Date() } });
  return assembly.id;
}

/** A story's render finished, and the Autopilot asked the Judge for its advice on it (at L0 that is all it does). */
async function renderedAndAdvised(s: Run, projectId: string, judged: { verdict: 'PASS' | 'SEND_BACK' | 'ESCALATE'; summary: string; score: number }, o: { asPreview?: boolean } = {}) {
  const r = await rendered(db, projectId, o);
  s.studio.judgements.ANIMATION = [judged];
  await s.c.autopilot.advance(projectId, 'ANIMATION_RENDER succeeded');
  await quiet(s.c);
  const advice = await db.judgement.findFirstOrThrow({ where: { projectId, gate: 'ANIMATION', artifactId: r.renderId } });
  expect(advice).toMatchObject({ advisory: true, autonomyLevel: 'L0' });
  const event = await db.projectEvent.findFirstOrThrow({ where: { projectId, type: 'AUTOPILOT_ACTION', AND: [{ data: { path: ['action'], equals: 'ADVISED' } }, { data: { path: ['judgementId'], equals: advice.id } }] } });
  return { ...r, judgementId: advice.id, verdict: advice.verdict, summary: advice.summary, eventId: event.id };
}

/** The Judge's advice on a render and the Autopilot's line about it, as renderedAndAdvised returns them. */
async function adviceOn(projectId: string, r: Awaited<ReturnType<typeof rendered>>) {
  const advice = await db.judgement.findFirstOrThrow({ where: { projectId, gate: 'ANIMATION', artifactId: r.renderId } });
  expect(advice).toMatchObject({ advisory: true, autonomyLevel: 'L0' });
  const events = await db.projectEvent.findMany({ where: { projectId, type: 'AUTOPILOT_ACTION', AND: [{ data: { path: ['action'], equals: 'ADVISED' } }, { data: { path: ['judgementId'], equals: advice.id } }] } });
  expect(events).toHaveLength(1);
  return { ...r, judgementId: advice.id, verdict: advice.verdict, summary: advice.summary, eventId: events[0]!.id };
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

/** L0-FRAME: the holds raised for the presenter's lines, by code, oldest first. */
const frameHolds = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_ESCALATED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }))
    .map((e) => EpisodeEscalatedData.parse(e.data))
    .filter((d) => d.kind === 'frame')
    .map((d) => d.code);

/** L0-FRAME: the holds for the presenter's lines cleared, as `code (by): why`, oldest first. */
const frameHoldsCleared = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_RESUMED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }))
    .map((e) => EpisodeResumedData.parse(e.data))
    .filter((d) => d.kind === 'frame')
    .map((d) => `${d.code} (${d.by}): ${d.note}`);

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
    expect(page.progress.now).toMatchObject({ tone: 'YOU', sentence: `Waiting for you: watch “${page.firstStory!.title}”` });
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

    // PRODUCING: the stories rendered on their pages, the Judge advising on each. The Director asked for the frame's
    // script, as at every level; its job wrote it (by hand). At L0 nothing judges, approves or voices it but the owner.
    await cancelQueued(db, ep.id);
    // KI-910: K2's render missed its look (its own nudge never reached the Judge). The owner asks the Judge from the
    // story's Animation page: the story's Autopilot looks then, and writes the line the episode offers the render from.
    const made3 = await rendered(db, p2);
    s.studio.judgements.ANIMATION = [{ verdict: 'PASS', summary: 'Clear and on the narration (test).', score: 8 }];
    await s.call('POST', `/api/animation/renders/${made3.renderId}/judge`, undefined, 201);
    await quiet(s.c);
    const r3 = await adviceOn(p2, made3);
    expect([r3.verdict, r3.summary]).toEqual(['PASS', 'Clear and on the narration (test).']);
    const r4 = await renderedAndAdvised(s, p3, { verdict: 'SEND_BACK', summary: 'The map covers the narrator (test).', score: 4 });
    const frame = ep.frameProjectId;
    expect(await db.job.findMany({ where: { projectId: frame, type: 'SCRIPT' }, select: { status: true } })).toEqual([{ status: 'QUEUED' }]);
    const frameScript = await frameScriptWritten(db, ep.id, 1);
    // L0-FRAME (KI-640): the presenter's lines wait for the owner's approval, and the episode says so (it waited in
    // silence "with the Judge" before), linking to the frame's script page. Story 1's watched render is its segment.
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    const segments = async () => db.episodeSegment.findMany({ where: { episodeId: ep.id, orderVersion: 1, role: 'STORY' } });
    expect((await segments()).find((x) => x.storyProjectId === p1)).toMatchObject({ status: 'RENDERED', animationRenderId: r2.renderId });
    expect(await lastEscalation(frame)).toMatchObject({
      kind: 'frame',
      code: 'frame-script',
      key: expect.stringMatching(new RegExp(`^frame-script:${frame}:${frameScript.scriptId}:\\d+:SCRIPT_REVIEW$`)),
      message: expect.stringMatching(new RegExp(`^The frame's script v1 for running order v1 is written and waits for the owner's approval .+: read the presenter's lines on /projects/${frame}/script and approve them; the episode goes on by itself once they are approved$`)),
      choices: [],
    });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.openHold).toMatchObject({ kind: 'frame', code: 'frame-script', sentence: OWNER_HOLD_WORDS.frameScript, choices: [] });
    expect(page.progress.now).toEqual({ tone: 'YOU', sentence: 'Waiting for you: approve the presenter’s lines', more: EPISODE_PROGRESS_WORDS.now.heldFrameMore });
    expect(page.progress.needsYou[0]).toMatchObject({ kind: 'HOLD', detail: OWNER_HOLD_WORDS.frameScript, href: `/projects/${frame}/script`, action: 'Read the lines' });
    expect(page.progress.frame).toMatchObject({ state: 'YOU', doing: 'Waits for you: read and approve the script' });
    const card = ((await s.call<InboxView>('GET', '/api/inbox')).cards ?? []).find((c) => c.kind === 'EPISODE_HOLD' && c.subject.id === ep.id);
    expect(card).toMatchObject({ label: 'Waiting for you: approve the presenter’s lines', sentence: OWNER_HOLD_WORDS.frameScript, actions: [{ key: 'OPEN', label: 'Read the lines', href: `/projects/${frame}/script`, post: null }] });

    // The owner approves them on the frame's script page: the hold clears itself, and the episode asks for their narration.
    await s.c.projects.recordApproval(frame, { gate: 'SCRIPT', decision: 'APPROVED' }, 'admin');
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    expect(await frameHoldsCleared(frame)).toEqual(["frame-script (director): the presenter's lines moved on since its script waited for the owner's approval (it is at SCRIPT_APPROVED now)"]);
    expect(await lastEscalation(frame)).toMatchObject({
      kind: 'frame',
      code: 'frame-voice',
      key: expect.stringMatching(new RegExp(`^frame-voice:${frame}:${frameScript.scriptId}:\\d+:SCRIPT_APPROVED$`)),
      message: expect.stringMatching(/^The frame's script v1 for running order v1 is approved and waits to be voiced .+: have the presenter's lines voiced on \/projects\/[^ ]+\/voice\?tab=generate&scope=full, then approve their narration; the episode goes on by itself once it is approved$/),
    });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.openHold).toMatchObject({ code: 'frame-voice', sentence: OWNER_HOLD_WORDS.frameVoice });
    expect(page.progress.now.sentence).toBe('Waiting for you: have the presenter’s lines voiced');
    expect(page.progress.needsYou[0]).toMatchObject({ href: `/projects/${frame}/voice?tab=generate&scope=full`, action: 'Have the lines voiced' });
    // The owner has them voiced on the frame's voice page: that hold clears itself too, and nothing is asked of the frame
    // while it is voiced. K2's render, the Judge only advised on, waits for its owner meanwhile: keep it, or re-plan it.
    await voicing(frame);
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'PRODUCING' });
    expect((await frameHoldsCleared(frame)).at(-1)).toBe("frame-voice (director): the presenter's lines moved on since its lines waited to be voiced (VOICE running on it)");
    const held2 = await lastEscalation(frame);
    expect(held2).toMatchObject({ kind: 'config', code: 'render-escalated', key: `member-escalated:${p2}:${r3.eventId}`, choices: [{ action: 'ACCEPT' }, { action: 'CHANGE' }, { action: 'CONTINUE' }] });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.openHold).toMatchObject({ code: 'render-escalated', sentence: expect.stringMatching(/is rendered, and the Judge would pass it\. Watch it, then keep it as the story in the episode, say what to fix and have it made again, or re-plan it/) });
    // Their narration recorded on the frame's page meanwhile; K2's render kept as it is: the narration waits for the
    // owner's approval, at the voice page's gate (the presenter's lines come before a story's render).
    const narration = await recorded(frame, profile, 160_000);
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'ACCEPT' });
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    expect((await segments()).find((x) => x.storyProjectId === p2)).toMatchObject({ status: 'RENDERED', animationRenderId: r3.renderId });
    const kept = await db.projectEvent.findFirstOrThrow({ where: { projectId: frame, type: 'EPISODE_RENDER_ACCEPTED' } });
    expect(kept.message).toContain(`kept the render of "The Emperor Who Fixed Every Price" as it is (the Judge only advised on it: ${r3.verdict})`);
    expect(await lastEscalation(frame)).toMatchObject({ kind: 'frame', code: 'frame-voice-review', key: expect.stringMatching(new RegExp(`^frame-voice-review:${frame}:${narration}:\\d+:VOICE_REVIEW$`)) });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.openHold).toMatchObject({ code: 'frame-voice-review', sentence: OWNER_HOLD_WORDS.frameVoiceReview });
    expect(page.progress.needsYou[0]).toMatchObject({ href: `/projects/${frame}/voice#narration-gate`, action: 'Listen and approve' });
    // The owner approves it there: the hold clears itself, and the frame is narrated, as before.
    await s.c.projects.recordApproval(frame, { gate: 'VOICE', decision: 'APPROVED' }, 'admin');
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    expect((await frameHoldsCleared(frame)).at(-1)).toBe("frame-voice-review (director): the presenter's lines moved on since its narration waited for the owner's approval (it is at VOICE_COMPLETE now)");
    // K3's render: the owner re-plans it on its storyboard page and renders it again; the new render waits for them too.
    const held3 = await lastEscalation(ep.frameProjectId);
    expect(held3).toMatchObject({ code: 'render-escalated', key: `member-escalated:${p3}:${r4.eventId}`, message: expect.stringContaining(`The Judge only advised on it (${r4.verdict}): ${r4.summary}`) });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.openHold!.sentence).toMatch(/the Judge found problems with it/);
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
    expect(await look()).toMatchObject({ status: 'PRODUCING' });
    expect((await episodeOf(ep.id)).holdReason).toBeNull();
    // KI-910: this render's own nudge never reached the Judge either, and nobody asks. The Director's look nudges the
    // story's Autopilot, which asks at L0 on that nudge too; the Director's next look offers the render.
    const made5 = await rendered(db, p3);
    s.studio.judgements.ANIMATION = [{ verdict: 'PASS', summary: 'The map is on the side now (test).', score: 8 }];
    expect(await db.judgement.count({ where: { projectId: p3, gate: 'ANIMATION', artifactId: made5.renderId } })).toBe(0);
    await look();
    await quiet(s.c);
    const r5 = await adviceOn(p3, made5);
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
    // The presenter's lines: approved by the owner alone, never judged (the frame's one judgement is the running
    // order's); each of their holds asked once, for its own step, and none came back once its step was done.
    expect((await db.judgement.findMany({ where: { projectId: frame } })).map((j) => j.gate)).toEqual(['EPISODE']);
    expect((await db.approval.findMany({ where: { projectId: frame }, orderBy: { createdAt: 'asc' } })).map((a) => [a.gate, a.decision, a.decidedBy])).toEqual([
      ['SCRIPT', 'APPROVED', 'admin'],
      ['VOICE', 'APPROVED', 'admin'],
    ]);
    expect(await frameHolds(frame)).toEqual(['frame-script', 'frame-voice', 'frame-voice-review']);
    expect((await frameHoldsCleared(frame)).map((c) => c.split(':')[0])).toEqual(['frame-script (director)', 'frame-voice (director)', 'frame-voice-review (director)']);
  });
});

describe("KI-656: at L0 a story waiting for its owner's step says so on its lane, and Needs you lists it", () => {
  it('lists each in lane order, linked to the page of its step; not one whose job is queued; at L1 none; with the Autopilot off, as at L0', async () => {
    const s = await start();
    const slug = 'say-what-l0-steps';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L0' } });
    const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, named: NAMED });
    const look = async () => {
      const r = await s.director.advance(ep.id, 'test');
      await quiet(s.c);
      return r;
    };
    s.pitch.queue(pilotPitch());
    await s.director.advance(ep.id, 'test');
    await s.c.runner.drain();
    await quiet(s.c);
    await s.call('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', oneStoryFirst: false });
    await quiet(s.c);
    await look();
    const byKey = await storiesOf(db, ep.id);
    expect(Object.keys(byKey).sort()).toEqual(['K1', 'K2', 'K3']);
    const [p1, p2, p3] = [byKey.K1!, byKey.K2!, byKey.K3!];
    const page = (run: Run = s) => run.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    const lane = (v: EpisodePageView, p: string) => v.progress.stories.find((x) => x.projectId === p)!;
    const steps = (v: EpisodePageView) => v.progress.needsYou.filter((n) => n.kind === 'STEP').map((n) => [n.story, n.title, n.href, n.action]);

    // In research (the Director started it): nothing waits for the owner.
    let v = await page();
    expect(steps(v)).toEqual([]);
    expect(v.progress.stories.filter((x) => x.state === 'YOU')).toEqual([]);

    // K1 and K2 researched, K3 still in research: their research waits for the owner's approval (at L0 nobody else
    // approves it, and the Judge does not have it). Their lanes say so; Needs you lists them in lane order, each linked
    // to its research page.
    for (const p of [p1, p2]) {
      await researched(db, p);
      await s.c.autopilot.advance(p, 'RESEARCH succeeded');
    }
    expect(await look()).toMatchObject({ status: 'COMMISSIONING' });
    v = await page();
    const [l1, l2] = [lane(v, p1), lane(v, p2)];
    expect(l1).toMatchObject({ state: 'YOU', doing: 'Waits for you: approve its research', needsYou: 'Waits for you: approve its research' });
    expect(l2).toMatchObject({ state: 'YOU', doing: 'Waits for you: approve its research' });
    expect(lane(v, p3).state).not.toBe('YOU');
    expect(l1.n).toBeLessThan(l2.n);
    expect(steps(v)).toEqual([
      [l1.n, `“${l1.title}”: approve its research`, `/projects/${p1}/research`, 'Open the research'],
      [l2.n, `“${l2.title}”: approve its research`, `/projects/${p2}/research`, 'Open the research'],
    ]);
    expect(v.progress.now).toEqual({ tone: 'YOU', sentence: `Needs you: “${l1.title}”: approve its research`, more: '1 more thing below needs you.' });

    // The owner approves K1's research on its page: the Director commissions it, and its next step is theirs to start
    // on its story page.
    await researchApproved(s, p1);
    await look();
    expect(await db.episodeCandidate.findFirstOrThrow({ where: { episodeId: ep.id, projectId: p1 } })).toMatchObject({ status: 'ACCEPTED' });
    v = await page();
    expect(lane(v, p1)).toMatchObject({ state: 'YOU', doing: 'Waits for you: start finding its story' });
    expect(steps(v)).toEqual([
      [l1.n, `“${l1.title}”: start finding its story`, `/projects/${p1}/story`, 'Open the story'],
      [l2.n, `“${l2.title}”: approve its research`, `/projects/${p2}/research`, 'Open the research'],
    ]);

    // They start it there (its job queued): not theirs again until it is done.
    const k1 = await db.project.findUniqueOrThrow({ where: { id: p1 } });
    await db.job.create({ data: { projectId: p1, type: 'STORY_MINING', status: 'QUEUED', phaseSeq: k1.phaseSeq } });
    v = await page();
    expect(lane(v, p1).state).not.toBe('YOU');
    expect(steps(v).map((x) => x[2])).toEqual([`/projects/${p2}/research`]);

    // Its story found, planned and approved and its script written on its pages: the script waits for their approval.
    await db.job.updateMany({ where: { projectId: p1, type: 'STORY_MINING' }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    await db.project.update({ where: { id: p1 }, data: { status: 'SCRIPT_REVIEW', statusChangedAt: new Date() } });
    v = await page();
    expect(lane(v, p1)).toMatchObject({ state: 'YOU', doing: 'Waits for you: approve its script' });
    const atL0 = steps(v);
    expect(atL0).toEqual([
      [l1.n, `“${l1.title}”: approve its script`, `/projects/${p1}/script`, 'Open the script'],
      [l2.n, `“${l2.title}”: approve its research`, `/projects/${p2}/research`, 'Open the research'],
    ]);

    // At L1 the Autopilot moves the stories on, and the Judge reads their research and script first: as before.
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1' } });
    v = await page();
    expect(steps(v)).toEqual([]);
    expect(v.progress.stories.filter((x) => x.state === 'YOU' || x.doing.startsWith('Waits for you'))).toEqual([]);
    expect([lane(v, p1).state, lane(v, p2).state]).toEqual(['JUDGE', 'JUDGE']);

    // The Autopilot off: nobody but the owner moves them on, whatever the channel's level, as at L0.
    const off = await start({ AUTOPILOT_ENABLED: 'false' });
    expect(steps(await page(off))).toEqual(atL0);
  });
});

describe('KI-659: once a new storyboard is approved, the render of the one it replaced is not the story\'s animation', () => {
  it('its lane asks its owner to start the new render and Needs you lists it, until the new render is queued', async () => {
    const s = await start();
    const slug = 'say-what-l0-new-board';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L0' } });
    const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, named: NAMED });
    s.pitch.queue(pilotPitch());
    await s.director.advance(ep.id, 'test');
    await s.c.runner.drain();
    await quiet(s.c);
    await s.call('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', oneStoryFirst: false });
    await quiet(s.c);
    await s.director.advance(ep.id, 'test');
    await quiet(s.c);
    const p1 = (await storiesOf(db, ep.id)).K1!;
    const page = () => s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    const lane = (v: EpisodePageView) => v.progress.stories.find((x) => x.projectId === p1)!;
    const steps = (v: EpisodePageView) => v.progress.needsYou.filter((n) => n.kind === 'STEP' && n.story === lane(v).n).map((n) => [n.title, n.href, n.action]);

    // Story 1 made on its pages to a finished render (the Judge only advises at L0): the Judge has it, not the owner.
    await researched(db, p1);
    await scriptApproved(db, p1);
    await narrated(db, p1, 300_000, await voiceProfile(db));
    const first = await rendered(db, p1);
    let v = await page();
    expect(lane(v)).toMatchObject({ state: 'JUDGE', doing: EPISODE_PROGRESS_WORDS.judge.RENDER, needsYou: null });
    expect(steps(v)).toEqual([]);

    // Voiced and planned again, its new storyboard approved (the one the render was made of superseded): the render is
    // not its animation any more. Its lane asks for the new render, and Needs you links to the Animation page.
    const script = await db.script.findFirstOrThrow({ where: { projectId: p1, status: 'APPROVED' }, orderBy: { version: 'desc' } });
    await db.storyboard.updateMany({ where: { projectId: p1, status: 'APPROVED' }, data: { status: 'SUPERSEDED' } });
    const board = await db.storyboard.create({ data: { projectId: p1, scriptId: script.id, version: 2, status: 'APPROVED', scope: 'FULL' } });
    await db.project.update({ where: { id: p1 }, data: { status: 'STORYBOARD_APPROVED', statusChangedAt: new Date() } });
    v = await page();
    const title = lane(v).title;
    expect(lane(v)).toMatchObject({ state: 'YOU', doing: 'Waits for you: start its animation', needsYou: 'Waits for you: start its animation' });
    expect(steps(v)).toEqual([[`“${title}”: start its animation`, `/projects/${p1}/animation#render`, 'Open the animation']]);
    // The card still offers the old render's video to watch: it is the newest finished one.
    expect(lane(v).video?.url).toBe(`/api/media/${first.assetId}`);

    // The new render queued: the owner's step is taken, the lane says it waits to start.
    await db.animationRender.create({ data: { projectId: p1, storyboardId: board.id, storyboardVersion: 2, status: 'QUEUED', maxCostUsd: 12 } });
    v = await page();
    expect(lane(v)).toMatchObject({ state: 'WAIT', doing: EPISODE_PROGRESS_WORDS.wait.QUEUED });
    expect(steps(v)).toEqual([]);
  });
});

describe('KI-658: at L0 a story whose step failed waits for its owner to try it again, and Needs you lists it', () => {
  it('its lane says what to try again, Needs you links to where it is tried again until it is; a failed animation the same', async () => {
    const s = await start();
    const slug = 'say-what-l0-failed-step';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L0' } });
    const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, named: NAMED });
    s.pitch.queue(pilotPitch());
    await s.director.advance(ep.id, 'test');
    await s.c.runner.drain();
    await quiet(s.c);
    await s.call('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', oneStoryFirst: false });
    await quiet(s.c);
    await s.director.advance(ep.id, 'test');
    await quiet(s.c);
    const p1 = (await storiesOf(db, ep.id)).K1!;
    const page = () => s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    const lane = (v: EpisodePageView) => v.progress.stories.find((x) => x.projectId === p1)!;
    const steps = (v: EpisodePageView) => v.progress.needsYou.filter((n) => n.kind === 'STEP' && n.story === lane(v).n).map((n) => [n.title, n.detail, n.href, n.action]);

    // Its narration failed (the voice job used up its tries): the runner leaves the story FAILED from VOICE_GENERATING.
    // Nothing escalates it at L0 (its Autopilot does not act there), so before KI-658 nothing listed it.
    await researched(db, p1);
    await scriptApproved(db, p1);
    // First its script, turned down: the next one is a revision, which nothing writes by itself (KI-972).
    await db.script.updateMany({ where: { projectId: p1 }, data: { status: 'REJECTED' } });
    await db.project.update({ where: { id: p1 }, data: { status: 'SCRIPT_DRAFT', statusChangedAt: new Date() } });
    expect(lane(await page())).toMatchObject({ state: 'YOU', doing: 'Waits for you: have its script revised' });
    await db.script.updateMany({ where: { projectId: p1 }, data: { status: 'APPROVED' } });
    await db.project.update({ where: { id: p1 }, data: { status: 'FAILED', failedFromStatus: 'VOICE_GENERATING', statusChangedAt: new Date() } });
    let v = await page();
    const title = lane(v).title;
    expect(lane(v)).toMatchObject({ state: 'FAILED', doing: 'Failed: try its narration again' });
    expect(steps(v)).toEqual([[`“${title}”: try its narration again`, `Recording the narration of “${title}” stopped with an error. ${EPISODE_PROGRESS_WORDS.you.retryVoice}`, `/projects/${p1}#jobs`, 'Open its jobs']]);

    // Tried again (its voice job queued): nothing waits for its owner.
    const retry = await db.job.create({ data: { projectId: p1, type: 'VOICE', status: 'QUEUED', phaseSeq: 9 } });
    v = await page();
    expect(lane(v)).toMatchObject({ state: 'WAIT', doing: EPISODE_PROGRESS_WORDS.wait.QUEUED });
    expect(steps(v)).toEqual([]);
    // KI-970: its try met a voice service that is down, as the runner leaves the job: the lane says so, and until when.
    const error = serviceAwayError('The voice service is having trouble (HTTP 503)', 'ProviderError: [x] HTTP 503');
    const waits = { attempts: 1, runAfter: new Date(Date.now() + 5 * 60_000), error };
    await db.job.update({ where: { id: retry.id }, data: waits });
    expect(lane(await page())).toMatchObject({
      state: 'WAIT',
      doing: 'The voice service is having trouble. It is tried again by itself in about 5 minutes: nothing for you to do.',
    });
    await db.job.update({ where: { id: retry.id }, data: { status: 'SUCCEEDED' } });

    // Narrated, planned and rendered; its render failed: its owner starts it again on the Animation page, the error unsaid.
    await narrated(db, p1, 300_000, await voiceProfile(db));
    const render = await rendered(db, p1);
    await db.animationRender.update({ where: { id: render.renderId }, data: { status: 'FAILED', error: 'ffmpeg exited with code 1 (test)' } });
    v = await page();
    expect(lane(v)).toMatchObject({ state: 'FAILED', doing: 'Failed: try its animation again' });
    expect(steps(v)).toEqual([[`“${title}”: try its animation again`, `Rendering “${title}” stopped with an error. ${EPISODE_PROGRESS_WORDS.you.retryRender}`, `/projects/${p1}/animation#open-render`, 'Open the animation']]);
    for (const n of v.progress.needsYou) expect(`${n.title} ${n.detail ?? ''}`).not.toMatch(/ffmpeg|FAILED|VOICE_GENERATING|ANIMATION_RENDER/);
  });
});

/**
 * KI-968: the pilot at its second stop: story 1 made on its pages at L0 and finished, the Judge's advice on it given,
 * and its owner asked to watch it before the other stories are made (MOCK providers, scripted models). `asPreview`: as
 * the real one was made, its storyboard approved as a preview on the whole recording (KI-992).
 */
async function pilotWatching(s: Run, slug: string, o: { asPreview?: boolean } = {}) {
  const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L0', voiceProfileFamilyId: await narratorOf(s) } });
  const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, named: NAMED });
  const look = async () => {
    const r = await s.director.advance(ep.id, 'test');
    await quiet(s.c);
    return r;
  };
  s.pitch.queue(pilotPitch());
  await s.director.advance(ep.id, 'test');
  await s.c.runner.drain();
  await quiet(s.c);
  await s.call('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', oneStoryFirst: true });
  await quiet(s.c);
  const p1 = (await storiesOf(db, ep.id)).K1!;
  await researched(db, p1);
  await researchApproved(s, p1);
  await cancelQueued(db, ep.id);
  await look();
  await scriptApproved(db, p1);
  await scriptCites(p1);
  await look();
  await voicing(p1);
  await look();
  const profile = await voiceProfile(db);
  await voiced(p1, profile);
  const r1 = await renderedAndAdvised(s, p1, { verdict: 'PASS', summary: 'It holds (test).', score: 8 }, o);
  expect((await db.project.findUniqueOrThrow({ where: { id: p1 } })).status).toBe(o.asPreview ? 'VOICE_COMPLETE' : 'STORYBOARD_APPROVED');
  expect(await look()).toMatchObject({ outcome: 'HELD' });
  const page = () => s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
  return { id: ep.id, frame: ep.frameProjectId, look, profile, p1, r1, page };
}

/**
 * KI-968: the pilot as it stands: story 1 made and kept at its stops, the other stories' scripts approved, everything
 * done by the owner on the stories' pages. The next look orders the stories.
 */
async function pilotOrdering(s: Run, slug: string, o: { asPreview?: boolean } = {}) {
  const ep = await pilotWatching(s, slug, o);
  const { look } = ep;
  await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
  await look();
  const byKey = await storiesOf(db, ep.id);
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
  return { ...ep, p2, p3 };
}

/** Five minutes pass on the episode's own record: its holds and their answers are that much older. */
const fiveMinutesPass = (frame: string) => db.$executeRaw`UPDATE project_events SET created_at = created_at - interval '5 minutes' WHERE project_id = ${frame}::uuid`;

/** How often the episode was held under a key. */
const heldUnder = async (frame: string, key: string) => (await db.projectEvent.findMany({ where: { projectId: frame, type: EPISODE_ESCALATED } })).filter((e) => EpisodeEscalatedData.parse(e.data).key === key).length;

describe('KI-968: a finished story is never dropped, lost or left without a button', () => {
  // KI-992: and with story 1 as the pilot's was made, its storyboard approved as a preview on the whole recording.
  const MADE = [['its storyboard approved at its gate', {}], ['its storyboard approved as a preview', { asPreview: true }]] as const;
  const slugOf = (slug: string, o: { asPreview?: boolean }) => (o.asPreview ? `${slug}-preview` : slug);

  it.each(MADE)('story 1 can still be kept after a "Fix this" that came to nothing: refused, or its render failed (%s)', async (_, made) => {
    const s = await start();
    const ep = await pilotWatching(s, slugOf('say-what-l0-fix-failed', made), made);
    const key = `first-watch:${ep.p1}:${ep.r1.judgementId}`;
    const refusedKey = `first-watch-refused:${ep.p1}:${ep.r1.storyboardId}`;
    const answer = async (action: 'CONTINUE' | 'CHANGE', note?: string) => {
      await s.call('POST', `/api/episodes/${ep.id}/resume`, { action, ...(note ? { note } : {}) });
      await quiet(s.c);
    };
    const title = (await ep.page()).progress.stories.find((l) => l.projectId === ep.p1)!.title;
    const said = (words: string) => words.replace('{story}', `“${title}”`);
    /** Stop 2 on the finished render, both answers there, and the video to watch still story 1's. */
    const watched = async (times: number, sentence: string, words?: string) => {
      await ep.look();
      await ep.look();
      expect(await lastEscalation(ep.frame)).toMatchObject({ kind: 'first-watch', key });
      expect(await heldUnder(ep.frame, key)).toBe(times);
      const { openHold } = await ep.page();
      expect(openHold).toMatchObject({ code: 'first-watch', sentence: said(sentence) });
      expect(openHold!.choices.map((c) => c.action)).toEqual(['CONTINUE', 'CHANGE']);
      const video = { url: `/api/media/${ep.r1.assetId}` };
      const first = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
      expect(first).toMatchObject({ stage: 'WATCH', stop: 'WATCH', video });
      // The box of "Fix this" starts with the words nothing came of, so they are not typed twice.
      expect(first.choices.map((c) => c.note)).toEqual([undefined, words]);
    };
    await watched(1, OWNER_HOLD_WORDS.firstWatch);

    // "Fix this": on MOCK the renderer refuses every render, so the Director says it could not be made from here.
    await answer('CHANGE', 'Move the map to the side (test).');
    await ep.look();
    expect(await lastEscalation(ep.frame)).toMatchObject({ code: 'first-refused', key: refusedKey });
    expect((await ep.page()).openHold!.sentence).toBe(OWNER_HOLD_WORDS.firstRefusedRender.replace('{story}', '“The Great Hanoi Rat Hunt”'));

    // They render it on its own page instead, as the hold says, and go on while it runs: nothing is asked meanwhile.
    const { phaseSeq } = await db.project.findUniqueOrThrow({ where: { id: ep.p1 } });
    const running = { projectId: ep.p1, status: 'RUNNING' as const };
    const startedAt = new Date();
    const job = await db.job.create({ data: { ...running, type: 'ANIMATION_RENDER', phaseSeq, startedAt } });
    const board = { storyboardId: ep.r1.storyboardId, storyboardVersion: 1 };
    const render = await db.animationRender.create({ data: { ...running, ...board, jobId: job.id, maxCostUsd: 12 } });
    await answer('CONTINUE');
    const waiting = expect.stringMatching(/rendered again with the owner's fixes/);
    expect(await ep.look()).toMatchObject({ status: 'SCRIPTING', waiting });
    expect(await episodeOf(ep.id)).toMatchObject({ holdReason: null });

    // That render fails. The episode waited for it for ever; now the finished one is offered again, and says why.
    const failed = { status: 'FAILED' as const, error: 'the render stopped (test)' };
    await db.job.update({ where: { id: job.id }, data: { ...failed, completedAt: new Date() } });
    await db.animationRender.update({ where: { id: render.id }, data: failed });
    await s.c.autopilot.advance(ep.p1, 'ANIMATION_RENDER failed');
    await quiet(s.c);
    await watched(2, OWNER_HOLD_WORDS.firstWatchFailed, 'Move the map to the side (test).');
    // Beside the question, the way that keeps what the failed render had paid for: its Retry, on that render (KI-984).
    const needs = async () => (await ep.page()).progress.needsYou.map((n) => [n.kind, n.href, n.action]);
    const retry = ['STEP', `/projects/${ep.p1}/animation#open-render`, EPISODE_PROGRESS_WORDS.needs.stepAction.animation];
    expect(await needs()).toEqual([['HOLD', null, EPISODE_PROGRESS_WORDS.needs.answerAction], retry]);

    // Asked for again: tried again, refused again. Going on from that brings the finished one back, not the refusal.
    await answer('CHANGE', 'Move the map to the left (test).');
    await ep.look();
    expect(await heldUnder(ep.frame, refusedKey)).toBe(2);
    await answer('CONTINUE');
    await watched(3, OWNER_HOLD_WORDS.firstWatchUnmade, 'Move the map to the left (test).');
    expect(await heldUnder(ep.frame, refusedKey)).toBe(2);

    // "Make the rest" keeps it: the other stories are started, and nothing was rendered by itself.
    await answer('CONTINUE');
    await ep.look();
    expect((await episodeOf(ep.id)).restStartedAt).toBeInstanceOf(Date);
    expect(Object.keys(await storiesOf(db, ep.id)).sort()).toEqual(['K1', 'K2', 'K3']);
    expect(await db.animationRender.count({ where: { projectId: ep.p1 } })).toBe(2);
    // Kept, so the render that failed before that is not asked for again: trying it would be paid for, for nothing.
    expect(await needs()).toEqual([]);
    const after = (await ep.page()).progress;
    expect(after.stories.find((l) => l.projectId === ep.p1)).toMatchObject({ state: 'DONE', doing: EPISODE_PROGRESS_WORDS.kept, needsYou: null });
    // Nor does the page say that the Judge works on it: the other stories do what is being done.
    expect(after.now.sentence).not.toContain('Judge');
  });

  it.each(MADE)('reaches PRODUCING with story 1 kept after the Judge asked to drop it from the order; its owner is asked, and it cannot be replaced from the hold (%s)', async (_, made) => {
    const s = await start();
    const ep = await pilotOrdering(s, slugOf('say-what-l0-kept', made), made);
    s.studio.judgements.EPISODE = [{ verdict: 'SEND_BACK', score: 4, summary: 'Story one repeats the opener (test).', fixes: [{ instruction: 'It repeats the opener (test).', target: 'story:K1' }] }];
    for (let i = 0; i < 4 && !(await episodeOf(ep.id)).holdReason; i++) await ep.look();
    const judged = await db.judgement.findFirstOrThrow({ where: { projectId: ep.frame, gate: 'EPISODE' } });
    const key = `order-rounds:${judged.id}`;
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'ORDERING', holdReason: expect.any(String) });
    const held = await lastEscalation(ep.frame);
    expect(held).toMatchObject({ kind: 'order', code: 'judge-escalated', key, message: expect.stringMatching(/^The Judge asked to drop K1 ".+" from running order v1\. It is already made, so it stays\./) });
    expect(held.choices.map((c) => c.candidateKey ?? c.action).sort()).toEqual(['K2', 'K3', 'PROCEED']);
    const v = await ep.page();
    const title = v.progress.stories.find((x) => x.projectId === ep.p1)!.title;
    expect(v.openHold!.sentence).toBe(`The studio’s own check of the order asked to take “${title}” out of this episode. It is already made, so the studio keeps it. Go on with this order, or replace a story.`);
    // Another look asks nothing new, and pays for no second reading.
    await ep.look();
    expect([await heldUnder(ep.frame, key), await db.judgement.count({ where: { projectId: ep.frame, gate: 'EPISODE' } })]).toEqual([1, 1]);

    // A hold written before this offered to replace it as well: the answer is refused in plain words, and nothing moves.
    const row = await db.projectEvent.findFirstOrThrow({ where: { projectId: ep.frame, type: EPISODE_ESCALATED, data: { path: ['key'], equals: key } } });
    await db.projectEvent.update({ where: { id: row.id }, data: { data: json({ ...held, choices: [...held.choices, { action: 'REPLACE', label: 'Replace K1', candidateKey: 'K1' }] }) } });
    const refused = await s.call<{ message: string }>('POST', `/api/episodes/${ep.id}/resume`, { action: 'REPLACE', candidateKey: 'K1' }, 409);
    expect(JSON.stringify(refused)).toContain('is already made, so it is not replaced. Go on with it, or make it again on its own pages');
    expect(await episodeOf(ep.id)).toMatchObject({ holdReason: expect.any(String) });

    // The owner goes on with the order: the episode reaches PRODUCING, with story 1 and its render in it.
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'PROCEED' });
    expect(await ep.look()).toMatchObject({ status: 'NARRATING' });
    await cancelQueued(db, ep.id);
    for (const p of [ep.p2, ep.p3]) await narrated(db, p, 300_000, ep.profile);
    await ep.look();
    await cancelQueued(db, ep.id);
    await ep.look();
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'PRODUCING' });
    expect(await db.project.findUniqueOrThrow({ where: { id: ep.p1 } })).toMatchObject({ archivedAt: null });
    expect(await db.episodeCandidate.findFirstOrThrow({ where: { episodeId: ep.id, projectId: ep.p1 } })).toMatchObject({ status: 'ACCEPTED' });
    expect(await db.episodeSegment.findFirstOrThrow({ where: { episodeId: ep.id, orderVersion: 1, storyProjectId: ep.p1 } })).toMatchObject({ status: 'RENDERED', animationRenderId: ep.r1.renderId });
    // In the episode for good: nothing holds it over a story "rewound", and its lane asks nothing of its owner.
    await ep.look();
    expect(await heldUnder(ep.frame, `story-rewound:${ep.p1}:${(await db.project.findUniqueOrThrow({ where: { id: ep.p1 } })).phaseSeq}`)).toBe(0);
    expect((await ep.page()).progress.stories.find((x) => x.projectId === ep.p1)).toMatchObject({ state: 'DONE', needsYou: null });
  });

  it('a finished render waits to be kept until it is kept: "I will re-plan it" with nothing changed, and a second render that failed, both bring it back', async () => {
    const s = await start();
    const ep = await pilotOrdering(s, 'say-what-l0-offered');
    s.studio.judgements.EPISODE = [{ score: 9 }];
    for (let i = 0; i < 4 && (await episodeOf(ep.id)).status !== 'NARRATING'; i++) await ep.look();
    await cancelQueued(db, ep.id);
    for (const p of [ep.p2, ep.p3]) await narrated(db, p, 300_000, ep.profile);
    expect(await ep.look()).toMatchObject({ status: 'PRODUCING' });
    const r = await renderedAndAdvised(s, ep.p2, { verdict: 'SEND_BACK', summary: 'The map covers the narrator (test).', score: 4 });
    const key = `member-escalated:${ep.p2}:${r.eventId}`;
    expect(await ep.look()).toMatchObject({ outcome: 'HELD' });
    expect(await lastEscalation(ep.frame)).toMatchObject({ code: 'render-escalated', key });
    let v = await ep.page();
    expect(v.openHold!.choices.map((c) => [c.label, c.confirm ?? null])).toEqual([
      [expect.stringMatching(/^Keep “.+” as it is$/), null],
      ['Fix this', null],
      ['I will re-plan it on its storyboard page', OWNER_HOLD_WORDS.replanConfirm],
    ]);
    const lane = (x: EpisodePageView) => x.progress.stories.find((l) => l.projectId === ep.p2)!;
    const step = (x: EpisodePageView) => x.progress.needsYou.filter((n) => n.kind === 'STEP' && n.story === lane(x).n);

    // They say they will re-plan it, and change nothing: the episode goes on, and the lane says whose move it is (it
    // said "The Judge is watching the animation", and nothing asked about the render ever again).
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
    await ep.look();
    await ep.look();
    expect(await heldUnder(ep.frame, key)).toBe(1);
    v = await ep.page();
    expect(lane(v)).toMatchObject({ state: 'YOU', doing: 'Waits for you: animate it again' });
    expect(step(v)).toMatchObject([{ title: `“${lane(v).title}”: animate it again`, detail: EPISODE_PROGRESS_WORDS.you.decide.later, href: `/projects/${ep.p2}/animation#render`, action: 'Open the animation' }]);

    // A few minutes later the same render is offered again, once, and stays offered.
    await fiveMinutesPass(ep.frame);
    expect(await ep.look()).toMatchObject({ outcome: 'HELD' });
    expect(await lastEscalation(ep.frame)).toMatchObject({ code: 'render-escalated', key });
    await ep.look();
    await ep.look();
    expect(await heldUnder(ep.frame, key)).toBe(2);
    expect((await episodeOf(ep.id)).holdReason).not.toBeNull();

    // This time they render it again on its page. While that runs nothing is asked, however long it takes; it fails.
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
    const { phaseSeq } = await db.project.findUniqueOrThrow({ where: { id: ep.p2 } });
    const job = await db.job.create({ data: { projectId: ep.p2, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq, startedAt: new Date() } });
    const again = await db.animationRender.create({ data: { projectId: ep.p2, storyboardId: r.storyboardId, storyboardVersion: 1, status: 'RUNNING', jobId: job.id, maxCostUsd: 12 } });
    await fiveMinutesPass(ep.frame);
    await ep.look();
    expect(await heldUnder(ep.frame, key)).toBe(2);
    expect(lane(await ep.page())).toMatchObject({ state: 'WORKING' });
    await db.job.update({ where: { id: job.id }, data: { status: 'FAILED', error: 'the render stopped (test)', completedAt: new Date() } });
    await db.animationRender.update({ where: { id: again.id }, data: { status: 'FAILED', error: 'the render stopped (test)' } });
    await s.c.autopilot.advance(ep.p2, 'ANIMATION_RENDER failed');
    await quiet(s.c);

    // The first render is still theirs to keep, under the same key, look after look, and keeping it puts it in the episode.
    expect(await ep.look()).toMatchObject({ outcome: 'HELD' });
    expect(await lastEscalation(ep.frame)).toMatchObject({ code: 'render-escalated', key });
    await ep.look();
    expect(await heldUnder(ep.frame, key)).toBe(3);
    // And the one that failed is theirs to go on with, listed beside the question (it left the list once that opened).
    v = await ep.page();
    expect(lane(v)).toMatchObject({ state: 'YOU', doing: EPISODE_PROGRESS_WORDS.held });
    const kept = expect.stringContaining(EPISODE_PROGRESS_WORDS.you.retryRender);
    expect(step(v)).toMatchObject([{ title: `“${lane(v).title}”: try its animation again`, detail: kept, href: `/projects/${ep.p2}/animation#open-render` }]);
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'ACCEPT' });
    await ep.look();
    expect(await db.episodeSegment.findFirstOrThrow({ where: { episodeId: ep.id, orderVersion: 1, storyProjectId: ep.p2 } })).toMatchObject({ status: 'RENDERED', animationRenderId: r.renderId });
    // Kept: never asked about again.
    await fiveMinutesPass(ep.frame);
    await ep.look();
    expect(await heldUnder(ep.frame, key)).toBe(3);
  });
});

/**
 * KI-984: "Fix this" over the API, as the phone uses it, on stories 2 to 4 of an episode at L0. The renderer is a MOCK
 * here and refuses every render, so this container's is told to take the request (its job is written, and nothing
 * runs it) at a MOCK estimate: nothing is drawn or paid.
 */
describe('KI-984: a finished story is made again as its owner says, from the episode and from its Animation page', () => {
  /** `escalated`: on a channel above L0, whose Judge would not pass story 2's render: its Autopilot asks its owner. */
  async function kept(slug: string, o: { escalated?: boolean } = {}) {
    const s = await start();
    const ep = await pilotOrdering(s, slug);
    s.studio.judgements.EPISODE = [{ score: 9 }];
    for (let i = 0; i < 4 && (await episodeOf(ep.id)).status !== 'NARRATING'; i++) await ep.look();
    await cancelQueued(db, ep.id);
    for (const p of [ep.p2, ep.p3]) await narrated(db, p, 300_000, ep.profile);
    expect(await ep.look()).toMatchObject({ status: 'PRODUCING' });
    const r = o.escalated
      ? await renderedAndEscalated(s, ep.p2)
      : await renderedAndAdvised(s, ep.p2, { verdict: 'SEND_BACK', summary: 'The map covers the narrator (test).', score: 4 });
    const scenes = { list: [{ shotKey: 'SH001', startMs: 0, endMs: 60_000 }, { shotKey: 'SH002', startMs: 60_000, endMs: 300_000 }] };
    await db.animationRender.update({ where: { id: r.renderId }, data: { report: { durationMs: 300_000, narrationOffsetMs: 400, scenes } } });
    expect(await ep.look()).toMatchObject({ outcome: 'HELD' });
    const { animation } = s.c;
    Object.assign((animation as unknown as { deps: { realStage: boolean } }).deps, { realStage: true });
    vi.spyOn(animation, 'estimate').mockImplementation(async (_ref, storyboardId, version) => ({ storyboardId, version: version ?? 1, blocked: null, totalUsd: 1.5 }) as never);
    const again = (render?: string) => s.call<RenderAgainView>('GET', `/api/projects/${ep.p2}/animation/again${render ? `?render=${render}` : ''}`);
    const jobs = () => db.job.findMany({ where: { projectId: ep.p2, type: 'ANIMATION_RENDER' }, orderBy: { createdAt: 'asc' } });
    const segment = () => db.episodeSegment.findFirstOrThrow({ where: { episodeId: ep.id, orderVersion: 1, storyProjectId: ep.p2 } });
    const fails = async (jobId: string) => {
      const error = 'the render stopped (test)';
      await db.job.update({ where: { id: jobId }, data: { status: 'FAILED', error, completedAt: new Date() } });
      await db.animationRender.updateMany({ where: { jobId }, data: { status: 'FAILED', error } });
      await s.c.autopilot.advance(ep.p2, 'ANIMATION_RENDER failed');
      await quiet(s.c);
    };
    // The owner's words, as kept on the finished video they are about.
    const notes = async () => (await db.reviewNote.findMany({ where: { projectId: ep.p2, targetKind: 'render', targetRef: r.renderId } })).map((n) => n.text);
    return { s, ep, r, again, jobs, segment, fails, notes };
  }

  /** A story's finished render the Judge would not pass on a channel at L1, escalated to its owner by its Autopilot. */
  async function renderedAndEscalated(s: Run, projectId: string) {
    await db.channel.updateMany({ data: { autonomyLevel: 'L1' } });
    const r = await rendered(db, projectId);
    s.studio.judgements.ANIMATION = [{ verdict: 'ESCALATE', summary: 'The map covers the narrator (test).', score: 4 }];
    await s.c.autopilot.advance(projectId, 'ANIMATION_RENDER succeeded');
    await quiet(s.c);
    const where = { projectId, type: 'AUTOPILOT_ACTION', data: { path: ['action'], equals: 'ESCALATED' } };
    return { ...r, eventId: (await db.projectEvent.findFirstOrThrow({ where, orderBy: { createdAt: 'desc' } })).id };
  }

  it.each([
    ['at L0, on the Judge’s advice', false],
    ['above L0, on its escalation', true],
  ])('sent back while another story is animated, it says that it waits, and asks nothing more of its owner (%s)', async (_, escalated) => {
    const { s, ep, jobs } = await kept(escalated ? 'say-what-l1-fix-waits' : 'say-what-l0-fix-waits', { escalated });
    const lane = async () => {
      const { progress } = await ep.page();
      const l = progress.stories.find((x) => x.projectId === ep.p2)!;
      return { state: l.state, doing: l.doing, needsYou: l.needsYou, listed: progress.needsYou.filter((n) => n.story === l.n) };
    };
    expect(await lane()).toMatchObject({ state: 'YOU' });
    const { phaseSeq } = await db.project.findUniqueOrThrow({ where: { id: ep.p3 } });
    const other = await db.job.create({ data: { projectId: ep.p3, type: 'ANIMATION_RENDER', status: 'RUNNING', phaseSeq, startedAt: new Date() } });
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CHANGE', note: 'Move the map to the side (test).' });
    for (let i = 0; i < 2; i++) await ep.look();
    // It said that the Judge was watching it at L0, and above L0 that the escalation they had just answered was theirs.
    expect(await lane()).toEqual({ state: 'WAIT', doing: EPISODE_PROGRESS_WORDS.wait.AGAIN, needsYou: null, listed: [] });
    expect(await jobs()).toEqual([]);
    // Its turn: its render is asked for, and waits for a worker.
    await db.job.update({ where: { id: other.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
    for (let i = 0; i < 2; i++) await ep.look();
    expect(await jobs()).toHaveLength(1);
    expect(await lane()).toEqual({ state: 'WAIT', doing: EPISODE_PROGRESS_WORDS.wait.QUEUED, needsYou: null, listed: [] });
  });

  it('says the price first, takes the words, asks for one render; a failed one can be retried where it failed, never beside another', async () => {
    const { s, ep, r, again, jobs, segment, fails, notes } = await kept('say-what-l0-fix');
    const { openHold } = await ep.page();
    expect(openHold).toMatchObject({ code: 'render-escalated', storyProjectId: ep.p2, storyHref: `/projects/${ep.p2}/animation` });
    expect(openHold!.choices.map((c) => c.action)).toEqual(['ACCEPT', 'CHANGE', 'CONTINUE']);
    // Read before it is sent: the price, the most it may spend, the scenes of the video, and nothing started by reading.
    const read = await again();
    expect(read).toMatchObject({ projectId: ep.p2, aboutUsd: 1.5, shortUsd: 0, blocked: null, episode: null, watched: { renderId: r.renderId, scenes: [{ key: 'SH001' }, { key: 'SH002' }] } });
    expect(read.limitUsd).toBeGreaterThanOrEqual(1.5);
    expect(await jobs()).toHaveLength(0);

    const words = 'At 1:10 the map covers the narrator (test).';
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CHANGE', note: words });
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CHANGE', note: words }, 409);
    await ep.look();
    await ep.look();
    const [job, ...others] = await jobs();
    expect(others).toEqual([]);
    const input = AnimationRenderJobInput.parse(job!.input);
    expect(input.fixes!['*']!.join(' ')).toContain('At 1:10 (SH002) the map covers the narrator (test).');
    expect(input.maxCostUsd).toBeLessThanOrEqual(read.limitUsd!);
    expect(await notes()).toEqual([words]);

    // It fails: the finished video is offered again, and the failed one's Retry is on the Animation page.
    await fails(job!.id);
    expect(await ep.look()).toMatchObject({ outcome: 'HELD' });
    const back = (await ep.page()).openHold!;
    expect(back.sentence).toMatch(/did not finish\. The finished video is still here to keep\./);
    expect(back.choices.find((c) => c.action === 'CHANGE')?.note).toBe(words);
    // One render at a time: with its Retry queued, a second Retry of it, the form's new render and an older one's Retry are refused.
    const { phaseSeq } = await db.project.findUniqueOrThrow({ where: { id: ep.p2 } });
    const olderInput = { ...input, renderId: r.renderId };
    const older = await db.job.create({ data: { projectId: ep.p2, type: 'ANIMATION_RENDER', status: 'FAILED', phaseSeq, error: 'boom (test)', input: olderInput } });
    const tried = await db.animationRender.findFirstOrThrow({ where: { projectId: ep.p2, jobId: job!.id } });
    await s.call('POST', `/api/jobs/${job!.id}/retry`, undefined, 202);
    // From the tap on it waits to start; the page went on saying that it had failed until a worker took it.
    const renders = await s.call<{ id: string; status: string }[]>('GET', `/api/projects/${ep.p2}/animation/renders`);
    expect(renders.find((x) => x.id === tried.id)).toMatchObject({ status: 'QUEUED' });
    const before = (await jobs()).length;
    for (const id of [job!.id, older.id]) expect(await s.call<{ message: string }>('POST', `/api/jobs/${id}/retry`, undefined, 409)).toMatchObject({ message: expect.stringMatching(/already queued.*wait for it to finish/) });
    await s.call('POST', `/api/projects/${ep.p2}/animation/renders`, { storyboardId: r.storyboardId, version: 1, confirm: true, maxCostUsd: 2 }, 409);
    expect(await jobs()).toHaveLength(before);
    // While it is tried again the question goes away by itself.
    await ep.look();
    expect((await episodeOf(ep.id)).holdReason).toBeNull();
    expect(await segment()).toMatchObject({ status: 'PLANNED' });
  });

  it('a story the episode has a video of: the words are said, the choice is offered, and only the tap takes the new one', async () => {
    const { s, ep, r, again, jobs, segment, fails, notes } = await kept('say-what-l0-use-new');
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'ACCEPT' });
    await ep.look();
    expect(await segment()).toMatchObject({ status: 'RENDERED', animationRenderId: r.renderId });
    expect((await again(r.renderId)).episode).toEqual({ episodeId: ep.id, canUse: true, why: null, href: null });

    const form = { storyboardId: r.storyboardId, version: 1, confirm: true, maxCostUsd: 2 };
    const renders = `/api/projects/${ep.p2}/animation/renders`;
    await s.call('POST', renders, form, 202);
    expect(await segment()).toMatchObject({ status: 'RENDERED', animationRenderId: r.renderId });
    expect(AnimationRenderJobInput.parse((await jobs())[0]!.input).fixes).toBeUndefined();
    await fails((await jobs())[0]!.id);

    const words = 'In scene 1 the van is too small (test).';
    await s.call('POST', renders, { ...form, words, watchedRenderId: r.renderId, useInEpisode: true }, 202);
    expect(await segment()).toMatchObject({ status: 'PLANNED' });
    expect(AnimationRenderJobInput.parse((await jobs()).at(-1)!.input).fixes!['*']!.join(' ')).toContain('In scene 1 (SH001) the van is too small (test).');
    expect(await notes()).toEqual([words]);

    // Past production: refused in words that say where to go, with nothing started, and nothing kept of the request.
    await fails((await jobs()).at(-1)!.id);
    await db.episodeSegment.updateMany({ where: { episodeId: ep.id, orderVersion: 1, storyProjectId: ep.p2 }, data: { status: 'RENDERED' } });
    await db.episode.update({ where: { id: ep.id }, data: { status: 'AWAITING_APPROVAL', holdReason: null, heldAt: null } });
    expect((await again()).episode).toMatchObject({ canUse: false, href: `/episodes/${ep.id}`, why: expect.stringContaining('send the episode back') });
    const count = (await jobs()).length;
    const refused = await s.call<{ message: string }>('POST', renders, { ...form, words, useInEpisode: true }, 409);
    expect(refused.message).toMatch(/send the episode back there.+Nothing was started/);
    expect(await jobs()).toHaveLength(count);
    expect(await notes()).toEqual([words]);
  });
});

/**
 * KI-1008: story 1 watched, its owner chooses which story is made next; it is made alone and watched the same way. On
 * the pilot's own state: made one story first at L0, story 1 finished on a storyboard approved as a preview, the episode
 * held by a question the older code wrote (its answers "Make the rest" and "Fix this", no story number on it).
 */
describe('KI-1008: the owner chooses the next story, one at a time', () => {
  const LAST = { orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }] };

  it('the pilot as it stands lands on the new card; the story picked is made alone and watched as story 2; the last one ends the choice', async () => {
    const s = await start();
    const ep = await pilotWatching(s, 'say-what-l0-next', { asPreview: true });
    const { p1, frame, look, profile } = ep;
    const escalation = await db.projectEvent.findFirstOrThrow({ where: { projectId: frame, type: EPISODE_ESCALATED }, ...LAST });
    const { numbers, ...older } = escalation.data as Record<string, unknown>;
    expect(numbers).toEqual({ story: 1 });
    await db.projectEvent.update({ where: { id: escalation.id }, data: { data: json(older) } });
    const row = await episodeOf(ep.id);
    expect(row).toMatchObject({ oneStoryFirst: true, restStartedAt: null, firstStoryProjectId: p1, storiesTarget: 3, holdReason: expect.stringMatching(/^first-watch: /) });
    // Held as it is, look after look: nothing starts, and no other question is asked.
    expect(await look()).toMatchObject({ outcome: 'HELD', actions: 0 });

    const firstStory = () => s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    const answer = <T>(input: object, code = 200) => s.call<T>('POST', `/api/episodes/${ep.id}/resume`, input, code);
    const pitched = await db.episodeCandidate.findMany({ where: { episodeId: ep.id, status: 'PITCHED' }, orderBy: { rank: 'asc' } });
    let first = await firstStory();
    const heldAt = row.heldAt!.toISOString();
    expect(first).toMatchObject({ stage: 'WATCH', stop: 'WATCH', n: 1, heldAt, story: { projectId: p1 }, rest: { stories: 2 } });
    expect(first.next).toEqual(pitched.map((c) => ({ key: c.candidateKey, title: c.title, pitch: c.hook })));
    expect(first.next!.slice(0, 2).map((o) => o.title)).toEqual(['The Emperor Who Fixed Every Price', 'The Clipping Years']);
    let page = await ep.page();
    expect(page.openHold!.sentence).toBe('Watch “The Great Hanoi Rat Hunt”, the first story, finished. The other stories start when you say so.');
    // Both ways on are priced: the research of them both, and of the one picked alone.
    const [on] = page.openHold!.choices;
    expect(on).toMatchObject({ action: 'CONTINUE', label: 'Make the rest', aboutUsd: 9 });
    // At L0 its other steps wait for the owner: nothing says that they follow by themselves.
    // What the whole story is likely to cost stands beside its first step.
    expect(on!.next).toEqual({ aboutUsd: 4.5, laterUsd: 0.15, totalUsd: STORY_ESTIMATE_USD });
    // KI-1008: the money set aside is named, so what is free adds up with what is spent.
    const { budget } = page.progress;
    const aside = budget.members.reduce((sum, m) => sum + (m.asideUsd ?? 0), 0);
    expect(budget.spentUsd + aside + budget.headroomUsd!).toBeCloseTo(budget.capUsd, 2);

    // A page left open, or one that names a story that is not waiting: refused in plain words, with nothing started.
    const stale = new Date(row.heldAt!.getTime() - 1000).toISOString();
    expect(await answer({ action: 'CONTINUE', heldAt: stale }, 409)).toMatchObject({ message: 'That question has been answered already. The page now shows the next one.' });
    expect(await answer({ action: 'CONTINUE', candidateKey: 'K1', heldAt }, 409)).toMatchObject({ message: 'The story you picked is not waiting to be made any more. Nothing was started: pick another one' });
    expect(await episodeOf(ep.id)).toMatchObject({ holdReason: row.holdReason, restStartedAt: null });

    // Not the one that comes next by itself: the third story, made next. The second tap answers nothing.
    await answer({ action: 'CONTINUE', candidateKey: 'K3', heldAt });
    expect(await answer({ action: 'CONTINUE', candidateKey: 'K3', heldAt }, 409)).toMatchObject({ message: 'That question has been answered already.' });
    page = await ep.page();
    expect(page.firstStory).toMatchObject({ stage: 'WRITING', title: 'The Clipping Years', n: 2 });
    await look();
    await look();
    const byKey = await storiesOf(db, ep.id);
    expect(Object.keys(byKey).sort()).toEqual(['K1', 'K3']);
    const p3 = byKey.K3!;
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'COMMISSIONING', restStartedAt: null, firstStoryProjectId: null, replacementsUsed: 0 });
    // Story 1 is kept: its lane asks nothing of its owner, and the numbers are the ones the pages say everywhere.
    page = await ep.page();
    expect(page.progress.stories.filter((l) => l.projectId).map((l) => [l.n, l.title])).toEqual([[1, 'The Great Hanoi Rat Hunt'], [2, 'The Clipping Years']]);
    expect(page.progress.stories.find((l) => l.projectId === p1)!.state).toBe('DONE');

    // Researched and written on its pages: no stop to read its script, and it is made once its script is approved.
    await researched(db, p3);
    await researchApproved(s, p3);
    await cancelQueued(db, ep.id);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    await scriptApproved(db, p3);
    await scriptCites(p3);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    expect(await episodeOf(ep.id)).toMatchObject({ holdReason: null, firstStoryProjectId: p3, restStartedAt: null });
    expect((await ep.page()).firstStory).toMatchObject({ stage: 'MAKING', projectId: p3, n: 2 });
    // The channel's own step for it is asked of its owner, as at any step at L0: it is not held back for the others.
    expect((await ep.page()).progress.stories.find((l) => l.projectId === p3)).toMatchObject({ n: 2, state: 'YOU' });
    await voiced(p3, profile);
    const r3 = await renderedAndAdvised(s, p3, { verdict: 'PASS', summary: 'It holds (test).', score: 8 });
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });

    // The second story's stop, everywhere it is said: by its title on its own page, by its number among other cards.
    expect(await lastEscalation(frame)).toMatchObject({ kind: 'first-watch', key: `first-watch:${p3}:${r3.judgementId}`, numbers: { story: 2 } });
    page = await ep.page();
    expect(page.progress.now).toMatchObject({ tone: 'YOU', sentence: 'Waiting for you: watch “The Clipping Years”' });
    expect(page.openHold!.sentence).toBe('Watch “The Clipping Years”, finished. The next story starts when you say so.');
    const card = ((await s.call<InboxView>('GET', '/api/inbox')).cards ?? []).find((c) => c.kind === 'EPISODE_HOLD' && c.subject.id === ep.id);
    expect(card).toMatchObject({ label: 'Waiting for you: watch story 2', actions: [{ label: 'Watch the story' }] });
    first = await firstStory();
    expect(first).toMatchObject({ stage: 'WATCH', stop: 'WATCH', n: 2, video: { url: `/api/media/${r3.assetId}` }, rest: { stories: 1 } });
    expect(first.next!.map((o) => o.key)).toEqual(pitched.map((c) => c.candidateKey).filter((k) => k !== 'K3'));
    expect(Object.keys(await storiesOf(db, ep.id)).sort()).toEqual(['K1', 'K3']);

    // The last one: nothing is left to choose after it, so the episode goes on as after "Make the rest".
    await answer({ action: 'CONTINUE', candidateKey: 'K2', heldAt: first.heldAt });
    expect((await episodeOf(ep.id)).restStartedAt).toBeInstanceOf(Date);
    await look();
    const all = await storiesOf(db, ep.id);
    expect(Object.keys(all).sort()).toEqual(['K1', 'K2', 'K3']);
    const p2 = all.K2!;
    expect((await ep.page()).firstStory).toMatchObject({ stage: 'REST' });
    await researched(db, p2);
    await researchApproved(s, p2);
    await cancelQueued(db, ep.id);
    await look();
    await scriptApproved(db, p2);
    await scriptCites(p2);
    s.studio.judgements.EPISODE = [{ score: 9 }];
    for (let i = 0; i < 3 && (await episodeOf(ep.id)).status !== 'NARRATING'; i++) await look();
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'NARRATING', holdReason: null });
    await cancelQueued(db, ep.id);
    await narrated(db, p2, 300_000, profile);
    expect(await look()).toMatchObject({ status: 'PRODUCING' });
    await cancelQueued(db, ep.id);
    await look();
    // The two stories watched are their own segments, each on the render its owner kept; the last is still to be made.
    const segments = await db.episodeSegment.findMany({ where: { episodeId: ep.id, orderVersion: 1, role: 'STORY' } });
    const segmentOf = (p: string) => segments.find((x) => x.storyProjectId === p);
    expect(segmentOf(p1)).toMatchObject({ status: 'RENDERED', animationRenderId: ep.r1.renderId });
    expect(segmentOf(p3)).toMatchObject({ status: 'RENDERED', animationRenderId: r3.renderId });
    expect(segmentOf(p2)!.status).not.toBe('RENDERED');
    // Two choices asked, each once; nothing was decided for the owner on any story.
    const kept = (await db.projectEvent.findMany({ where: { projectId: frame, type: EPISODE_RESUMED }, orderBy: LAST.orderBy })).map((e) => EpisodeResumedData.parse(e.data)).filter((d) => d.kind === 'first-watch');
    expect(kept.map((d) => [d.by, d.keptStory, d.candidateKey])).toEqual([['dashboard', p3, 'K2'], ['dashboard', p1, 'K3']]);
    expect(await db.judgement.count({ where: { project: { episodeId: ep.id, kind: 'EPISODE_STORY' }, advisory: false } })).toBe(0);
  });
});
