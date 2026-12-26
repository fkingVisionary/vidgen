import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import {
  DEFAULT_DELIVERY,
  EPISODE_ESCALATED,
  EPISODE_STATUS_CHANGED,
  EpisodeEscalatedData,
  EpisodeStatusChangedData,
  OWNER_HOLD_WORDS,
  spokenWordCount,
  type EpisodeFirstStoryView,
  type EpisodePageView,
  type EpisodeResumeInput,
  type PitchCandidate,
} from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { EPISODE_PACKAGE_TASK, EPISODE_PITCH_TASK, YouTubeClient } from '@docengine/judge';
import { CountingSearch, FakePitchAI, pitchStory, themedPitch } from '@docengine/judge/episodes/testing';
import { FakeStudioAI } from '@docengine/judge/testing';
import { ALL_MOCK, buildAssetKey, createProviders, fileStorage, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type ProviderSet, type TextGenerationResult } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { qaDone } from '../../../modules/judge/src/episodes/finish-fixtures.ts';
import { testVideoArgs } from '../../../modules/episode-media/src/testing.ts';
import { runFfmpeg, sha256 } from '../../../modules/episode-media/src/tools.ts';
import { researched, scriptApproved } from '../../../test/fixtures/episode-director.ts';
import { scriptedPlatform } from '../../../test/fixtures/episode-gate2.ts';
import { cancelQueued, frameNarrated, frameRenderSettled, narrated, renderPassed, storiesOf, voiceProfile, withinCap } from '../../../test/fixtures/episode-production.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import { STORY_ESTIMATE_USD } from './episode-views.ts';
import { oneStoryFirstDefault } from './first-story.ts';

/**
 * "Make one story first" end to end (PILOT-SAFE-1, SW-040), on the production wiring and MOCK providers: the owner
 * picks the option at Gate 1's Start; story 1 alone is commissioned, researched and written while stories 2 and 3 wait
 * with nothing researched or spent; the episode stops for the owner to read story 1's script (they ask for a change in
 * their words, the script is revised with them as the brief, and the stop comes back on the revision), they hear a name
 * in the channel's voice (MOCK: nothing spent), say "Looks good", story 1 is voiced and rendered, and the episode stops
 * again for them to watch it; "Make the rest" commissions stories 2 and 3 (their briefs carry the owner's note), and the
 * episode goes on as any other, to Gate 2.
 *
 * Real: the container's Director, Autopilot, Judge and EpisodeService, the routes, a real database. Scripted: the models
 * and search; the facts the media jobs leave, written by hand as their stages leave them (as the Director's e2e does).
 */

const db = useTestDatabase();
let open: { app: FastifyInstance; c: AppContainer }[] = [];
let dirs: string[] = [];

afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
  for (const d of dirs) await rm(d, { recursive: true, force: true });
  dirs = [];
});

const NAMED = ['Hanoi rat bounty, 1902', "Diocletian's price edict, 301 AD", 'Kipper- und Wipperzeit, 1620s'];
const PILOT: { story: Parameters<typeof pitchStory>[0]; claims: [string, string] }[] = [
  {
    story: { title: 'The Great Hanoi Rat Hunt', subjectKey: 'Hanoi rat massacre, 1902', subject: 'economics', era: '1902', region: 'French Indochina, Hanoi', tone: 'ABSURD', score: 8.4 },
    claims: ['In 1902 the French administration in Hanoi paid a bounty for every rat tail brought in (test).', 'Hanoi rat catchers cut off the tails and let the rats go to breed more (test).'],
  },
  {
    story: { title: 'The Emperor Who Fixed Every Price', subjectKey: "Diocletian's Edict on Maximum Prices, 301", subject: 'economics', era: '301 AD', region: 'Roman Empire', tone: 'SCANDAL', score: 8.2 },
    claims: ['In 301 Diocletian fixed a maximum price for the goods of the empire (test).', 'Merchants hid their goods rather than sell them at the fixed prices (test).'],
  },
  {
    story: { title: 'The Clipping Years', subjectKey: 'Kipper- und Wipperzeit, 1619–1623', subject: 'economics', era: '1620s', region: 'Holy Roman Empire', tone: 'ABSURD', score: 8.0 },
    claims: ['In the 1620s German mints clipped and debased their own coins (test).', 'Towns across the empire refused the clipped coins (test).'],
  },
];

function pilotPitch() {
  const others = [
    { title: 'The Tulip Crash', subjectKey: 'Tulip mania, 1637', era: '17th century', region: 'Dutch Republic', tone: 'SCANDAL' as const },
    { title: 'The Mississippi Bubble', subjectKey: 'Mississippi Company collapse, 1720', era: '18th century', region: 'France', tone: 'TRAGEDY' as const },
    { title: 'The Island of Stone Money', subjectKey: 'Rai stones of Yap', era: '19th century', region: 'Micronesia', tone: 'WONDER' as const },
  ];
  const candidates: PitchCandidate[] = [...PILOT.map((p, i) => ({ ...pitchStory(p.story), named: i + 1 })), ...others.map((o) => ({ ...pitchStory({ ...o, subject: 'economics', score: 7.5 }), named: null }))];
  return themedPitch('Money that stopped working', candidates);
}

class RoutingAI implements AIProvider {
  readonly info: ProviderInfo;
  episodePackage: unknown = null;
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
    if (req.task === EPISODE_PACKAGE_TASK) {
      if (!this.episodePackage) throw new Error('The episode package was asked for before the test set its answer');
      return { object: req.schema.parse(this.episodePackage), meta: { provider: 'fake-ai', model: 'fake-packager', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 4000 }, { unit: 'OUTPUT_TOKENS', quantity: 600 }] } };
    }
    return this.studio.generateObject(req);
  }
}

async function start() {
  const dir = await mkdtemp(join(tmpdir(), 'one-story-first-'));
  dirs.push(dir);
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
  const platform = scriptedPlatform();
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, research: new CountingSearch() };
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers, youtube: new YouTubeClient({ clientId: 'test-client', clientSecret: 'test-secret', fetch: platform.fetch }) });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = async <T>(method: 'GET' | 'POST', url: string, payload?: object, code = 200): Promise<T> => {
    const res = await app.inject({ method, url, ...(payload ? { payload } : method === 'POST' ? { payload: {} } : {}) });
    expect(res.statusCode, res.body.slice(0, 600)).toBe(code);
    return res.json<T>();
  };
  return { c, dir, providers, studio, pitch, ai, call, director: c.director!, episodes: c.episodes! };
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

async function claimsSaid(projectId: string, claims: readonly [string, string]) {
  for (const [i, statement] of claims.entries()) await db.researchClaim.updateMany({ where: { dossier: { projectId }, claimKey: `C00${i + 1}` }, data: { statement } });
}

/** The story's newest approved script tells its two claims: one scene, two blocks, each citing its claim. */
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
  return script;
}

/** The Judge passed the story's newest approved script (the SCRIPT gate), as the Autopilot leaves it. */
async function scriptPassed(projectId: string): Promise<string> {
  const script = await db.script.findFirstOrThrow({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  const j = await db.judgement.create({
    data: {
      projectId,
      gate: 'SCRIPT',
      artifactKind: 'script',
      artifactId: script.id,
      artifactVersion: script.version,
      verdict: 'PASS',
      summary: 'A clear story with its payoff at the end (test).',
      score: 8.4,
      scores: json({ HOOK: { score: 8, reason: 'Opens on the bounty (test).' } }),
      rubricVersion: 'script-test',
      rubric: json({}),
      autonomyLevel: 'L1',
      advisory: false,
    },
  });
  return j.id;
}

/** The revision the Director asked for, written as the script stage leaves it: v`n` approved (the older superseded), the SCRIPT job done. */
async function revised(projectId: string): Promise<void> {
  const base = await db.script.findFirstOrThrow({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' } });
  await db.job.updateMany({ where: { projectId, type: 'SCRIPT', status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
  await db.script.update({ where: { id: base.id }, data: { status: 'SUPERSEDED' } });
  await db.script.create({ data: { projectId, storyId: base.storyId, version: base.version + 1, status: 'APPROVED', title: base.title, estimatedDurationSec: base.estimatedDurationSec, qualityPassed: true, revisionOfId: base.id } });
  await db.project.update({ where: { id: projectId }, data: { status: 'SCRIPT_APPROVED', statusChangedAt: new Date() } });
  await scriptCites(projectId);
}

async function masterReady(s: Run, frameProjectId: string, cutId: string): Promise<void> {
  const job = await db.job.findFirstOrThrow({ where: { projectId: frameProjectId, type: 'EPISODE_ASSEMBLE', status: { in: ['QUEUED', 'RUNNING'] }, input: { path: ['cutId'], equals: cutId } } });
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId } });
  const segments = await db.episodeSegment.findMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion }, orderBy: { position: 'asc' }, include: { storyProject: { select: { title: true } } } });
  let at = 0;
  const chapters = segments.map((x) => {
    const c = { startMs: at, title: x.storyProject?.title ?? x.segmentKey, segmentKey: x.segmentKey };
    at += x.durationMs ?? 0;
    return c;
  });
  const file = join(s.dir, `${cutId}.mp4`);
  await runFfmpeg(testVideoArgs(file, 2_000, { width: 320, height: 180, tone: 330 }));
  const bytes = new Uint8Array(await readFile(file));
  const assetId = randomUUID();
  const storageKey = buildAssetKey({ projectId: frameProjectId, kind: 'RENDER', assetId, ext: 'mp4' });
  await fileStorage(s.providers.storage).putFile(storageKey, file, { contentType: 'video/mp4' });
  await db.mediaAsset.create({ data: { id: assetId, projectId: frameProjectId, kind: 'RENDER', storageKey, mimeType: 'video/mp4', sizeBytes: BigInt(bytes.byteLength), checksumSha256: sha256(bytes), durationMs: at, provider: 'episode-assemble', isMock: true } });
  await db.episodeCut.update({ where: { id: cutId }, data: { status: 'READY', assetId, durationMs: at, assembleJobId: job.id, chapters: json(chapters) } });
  await db.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', completedAt: new Date() } });
}

function episodePackage(segmentOf: (named: number) => string) {
  const [hanoi, diocletian, kipper] = [segmentOf(1), segmentOf(2), segmentOf(3)];
  return {
    titles: [
      { text: 'Hanoi paid a bounty for every rat tail', claimKeys: [`${hanoi}:C001`] },
      { text: 'Diocletian fixed a maximum price for the goods of the empire', claimKeys: [`${diocletian}:C001`] },
      { text: 'German mints clipped and debased their own coins', claimKeys: [`${kipper}:C001`] },
      { text: 'Rat catchers let the rats go to breed more', claimKeys: [`${hanoi}:C002`] },
      { text: 'Merchants hid their goods rather than sell them', claimKeys: [`${diocletian}:C002`] },
    ],
    lead: 'Three times a price stopped meaning anything, and the people who found the loophole (test).',
    summary: 'A bounty that bred rats, an edict that emptied the markets, and coins clipped by the mints that struck them (test).',
    thumbnails: [
      { layout: 'subject-dominant', text: 'RAT TAIL BOUNTY', claimKeys: [`${hanoi}:C001`], story: hanoi, mascotPose: null },
      { layout: 'character-side', text: 'PRICES FIXED', claimKeys: [`${diocletian}:C001`], story: diocletian, mascotPose: 'presenting' },
      { layout: 'mascot-reaction', text: 'CLIPPED COINS', claimKeys: [`${kipper}:C001`], story: kipper, mascotPose: 'shocked' },
    ],
    tags: ['money', 'strange history', 'say what'],
    notes: ['The rat bounty is the strongest image (test).'],
  };
}

const statuses = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_STATUS_CHANGED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => {
    const d = EpisodeStatusChangedData.parse(e.data);
    return `${d.from ?? '-'}>${d.to} (${d.by})`;
  });

const lastEscalation = async (frameProjectId: string) =>
  EpisodeEscalatedData.parse((await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_ESCALATED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).at(-1)!.data);

/** The channel's own narrator (Say What? narrates only with a voice chosen for it; a MOCK provider speaks with a stand-in). */
const narratorOf = async (s: Run) => (await s.c.voice.createProfileFamily({ name: 'Say What narrator (test)' }, 'editor')).familyId;

/** Nothing of the waiting stories: no project, no job, no provider call, the candidates as Gate 1 left them. */
async function othersUntouched(episodeId: string, keys: readonly string[]) {
  const others = await db.episodeCandidate.findMany({ where: { episodeId, candidateKey: { in: [...keys] } }, select: { candidateKey: true, status: true, projectId: true } });
  expect(others.map((o) => [o.candidateKey, o.projectId])).toEqual(keys.map((k) => [k, null]));
  expect(others.every((o) => o.status === 'PITCHED')).toBe(true);
  const projects = await db.project.findMany({ where: { episodeId, kind: 'EPISODE_STORY' }, select: { id: true } });
  expect(projects).toHaveLength(1);
  expect(await db.job.count({ where: { type: 'RESEARCH', project: { episodeId, kind: 'EPISODE_STORY' } } })).toBe(1);
}

describe('"Make one story first" end to end (PILOT-SAFE-1, SW-040), on mocks', () => {
  it('makes story 1 alone, stops for its script and for its video, makes the rest only after "Make the rest", and reaches Gate 2', async () => {
    const s = await start();
    const slug = 'say-what-one-first';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1', voiceProfileFamilyId: await narratorOf(s) } });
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

    // Gate 1: the channel's first episode, so the option is on by default; the owner starts with it.
    const picking = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(picking).toMatchObject({ oneStoryFirst: false, firstStory: null, oneStoryFirstDefault: true });
    const decided = await s.call<{ oneStoryFirst?: boolean; status: string }>('POST', `/api/episodes/${ep.id}/decision`, { decision: 'APPROVE', oneStoryFirst: true });
    expect(decided).toMatchObject({ status: 'COMMISSIONING', oneStoryFirst: true });
    await quiet(s.c);

    // Only story 1 (the first by rank: the owner's first named) is commissioned; 2 and 3 wait with nothing spent.
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'COMMISSIONING', oneStoryFirst: true, firstStoryProjectId: null, restStartedAt: null });
    const first = await storiesOf(db, ep.id);
    expect(Object.keys(first)).toEqual(['K1']);
    const p1 = first.K1!;
    expect((await db.project.findUniqueOrThrow({ where: { id: p1 } })).title).toBe('The Great Hanoi Rat Hunt');
    await othersUntouched(ep.id, ['K2', 'K3']);
    await researched(db, p1);
    await claimsSaid(p1, PILOT[0]!.claims);
    await s.c.autopilot.advance(p1, 'RESEARCH succeeded');
    await quiet(s.c);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    expect((await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`)).firstStory).toMatchObject({ stage: 'WRITING', projectId: p1, title: 'The Great Hanoi Rat Hunt' });

    // Stop 1: story 1's script passed the Judge; the episode holds before anything is voiced.
    await cancelQueued(db, ep.id);
    await scriptApproved(db, p1);
    // As the story stage leaves it today: a Story Engine 2.0 architecture (the script engine revises only those).
    await db.storyArchitecture.updateMany({ where: { projectId: p1 }, data: { engineVersion: 2 } });
    await scriptCites(p1);
    const pass1 = await scriptPassed(p1);
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    expect(await lastEscalation(ep.frameProjectId)).toMatchObject({ kind: 'first-script', code: 'first-script', key: `first-script:${p1}:${pass1}` });
    let page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.firstStory).toMatchObject({ stage: 'READ' });
    expect(page.progress.now).toMatchObject({ tone: 'YOU', sentence: `Waiting for you: read the script of “${page.firstStory!.title}”` });
    let read = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    expect(read).toMatchObject({ stage: 'READ', stop: 'READ', story: { projectId: p1, title: 'The Great Hanoi Rat Hunt' }, judge: { verdict: 'PASS', score: 8.4 }, rest: { stories: 2 } });
    expect(read.script!.parts.flatMap((p) => p.paragraphs.map((x) => x.text))).toEqual(PILOT[0]!.claims);
    expect(read.choices.map((c) => [c.action, c.label])).toEqual([
      ['CONTINUE', 'Looks good'],
      ['CHANGE', 'Change this'],
    ]);
    expect(await db.job.count({ where: { projectId: p1, type: 'VOICE' } })).toBe(0);

    // A name heard in the channel's voice (a stand-in here: MOCK, nothing spent), made once and reused.
    const language = (await db.project.findUniqueOrThrow({ where: { id: p1 }, select: { masterLanguage: true } })).masterLanguage;
    await db.voicePronunciation.create({ data: { projectId: p1, language, term: 'Hanoi', kind: 'PLACE', method: 'ALIAS', pronunciation: 'ha NOY', status: 'APPROVED', source: 'EDITOR' } });
    read = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    expect(read.terms.find((t) => t.term === 'Hanoi')).toMatchObject({ sayAs: 'ha NOY', aboutUsd: 0, sample: null });
    expect(read.termSample).toMatchObject({ mock: true, aboutUsd: 0 });
    const heard = await s.call<{ term: string; url: string; mock: boolean; usd: number; reused: boolean }>('POST', `/api/episodes/${ep.id}/first-story/terms/sample`, { term: 'Hanoi' });
    expect(heard).toMatchObject({ term: 'Hanoi', mock: true, usd: 0, reused: false });
    expect(await s.call('POST', `/api/episodes/${ep.id}/first-story/terms/sample`, { term: 'Hanoi' })).toMatchObject({ url: heard.url, reused: true });
    await s.call('POST', `/api/episodes/${ep.id}/first-story/terms/sample`, { term: 'Atlantis' }, 409);
    const sampleCalls = await db.providerCall.findMany({ where: { projectId: p1, operation: 'generateNarration' }, select: { actualCostUsd: true } });
    expect(sampleCalls).toHaveLength(1);
    const heardView = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    expect(heardView.terms.find((t) => t.term === 'Hanoi')!.sample).toMatchObject({ url: heard.url, mock: true });
    // A stand-in was used: the section says MOCK.
    expect(heardView.mock).toBe(true);

    // "Change this": the owner's words are the revision's brief and an episode note; the stop comes back on the revision.
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CHANGE', note: 'x' }, 400);
    const words = 'Open on the rat tails piling up, not on the date.';
    const changed = await s.call<{ ownerDecision: { id: string } | null }>('POST', `/api/episodes/${ep.id}/resume`, { action: 'CHANGE', note: words } satisfies EpisodeResumeInput);
    expect(changed.ownerDecision).not.toBeNull();
    expect(await db.ownerDecision.findUniqueOrThrow({ where: { id: changed.ownerDecision!.id } })).toMatchObject({ kind: 'FIRST_STORY_SCRIPT', stage: 'SCRIPT', agreement: 'OWNER_REJECTED', judgementId: pass1, projectId: p1, reason: words, reasonAsked: 'NOT_ASKED' });
    const notes = await db.reviewNote.findMany({ where: { targetKind: 'episode', targetRef: ep.id } });
    expect(notes).toMatchObject([{ text: words, projectId: p1, status: 'OPEN', channelId: channel.channelId }]);
    await look();
    const revision = await db.job.findFirstOrThrow({ where: { projectId: p1, type: 'SCRIPT', status: 'QUEUED' } });
    expect(JSON.stringify(revision.input)).toContain(words);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    expect(await db.job.count({ where: { projectId: p1, type: 'SCRIPT' } })).toBe(1);
    await revised(p1);
    const pass2 = await scriptPassed(p1);
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    expect(await lastEscalation(ep.frameProjectId)).toMatchObject({ kind: 'first-script', key: `first-script:${p1}:${pass2}` });
    read = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    expect(read).toMatchObject({ stop: 'READ', script: { version: 2 }, notes: [{ text: words }] });
    await othersUntouched(ep.id, ['K2', 'K3']);

    // "Looks good": story 1 alone is voiced, storyboarded and rendered.
    const good = await s.call<{ ownerDecision: { id: string } | null }>('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
    expect(await db.ownerDecision.findUniqueOrThrow({ where: { id: good.ownerDecision!.id } })).toMatchObject({ kind: 'FIRST_STORY_SCRIPT', agreement: 'AGREE', judgementId: pass2 });
    expect(await episodeOf(ep.id)).toMatchObject({ firstStoryProjectId: p1, holdReason: null, restStartedAt: null });
    await quiet(s.c);
    expect(await db.job.count({ where: { projectId: p1, type: 'VOICE' } })).toBe(1);
    expect((await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`)).firstStory).toMatchObject({ stage: 'MAKING' });
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    const profile = await voiceProfile(db);
    await cancelQueued(db, ep.id);
    await narrated(db, p1, 300_000, profile);
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });

    // Stop 2: story 1's render passed the Judge; the episode holds with the finished story.
    await cancelQueued(db, ep.id);
    const r1 = await renderPassed(db, p1);
    expect(await look()).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    const watchHold = await lastEscalation(ep.frameProjectId);
    expect(watchHold).toMatchObject({ kind: 'first-watch', code: 'first-watch' });
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page.progress.now).toMatchObject({ tone: 'YOU', sentence: `Waiting for you: watch “${page.firstStory!.title}”` });
    const watch = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    expect(watch).toMatchObject({ stage: 'WATCH', stop: 'WATCH', video: { url: `/api/media/${r1.assetId}`, seconds: 300, mock: true }, judge: { verdict: 'PASS' }, notes: [{ text: words }] });
    expect(watch.choices.map((c) => c.label)).toEqual(['Make the rest', 'Fix this']);
    await othersUntouched(ep.id, ['K2', 'K3']);

    // "Make the rest": the others are commissioned now, their briefs carrying the owner's note; story 1 is kept.
    const rest = await s.call<{ ownerDecision: { id: string } | null }>('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE' });
    expect(await db.ownerDecision.findUniqueOrThrow({ where: { id: rest.ownerDecision!.id } })).toMatchObject({ kind: 'FIRST_STORY_WATCH', stage: 'RENDER', agreement: 'AGREE', reasonAsked: 'NOT_ASKED' });
    const released = (await episodeOf(ep.id)).restStartedAt!;
    expect(released).toBeInstanceOf(Date);
    await look();
    await quiet(s.c);
    const byKey = await storiesOf(db, ep.id);
    expect(Object.keys(byKey).sort()).toEqual(['K1', 'K2', 'K3']);
    expect(byKey.K1).toBe(p1);
    const others = [byKey.K2!, byKey.K3!];
    for (const p of others) {
      const project = await db.project.findUniqueOrThrow({ where: { id: p }, select: { metadata: true, createdAt: true } });
      expect(project.createdAt.getTime()).toBeGreaterThanOrEqual(released.getTime());
      // Said at story 1's script, so their writers are told it under its own heading (KI-972).
      expect(project.metadata).toMatchObject({ ownerNotes: [`The owner said, about story 1: ${words}`], ownerNoteStops: ['script'] });
    }
    const research = await db.job.findMany({ where: { projectId: { in: others }, type: 'RESEARCH' }, select: { createdAt: true } });
    expect(research.length).toBeGreaterThanOrEqual(2);
    expect(research.every((j) => j.createdAt.getTime() >= released.getTime())).toBe(true);
    for (const [i, p] of others.entries()) {
      await researched(db, p);
      await claimsSaid(p, PILOT[i + 1]!.claims);
      await s.c.autopilot.advance(p, 'RESEARCH succeeded');
      await quiet(s.c);
    }
    expect(await look()).toMatchObject({ status: 'SCRIPTING' });
    await cancelQueued(db, ep.id);
    for (const p of others) {
      await scriptApproved(db, p);
      await scriptCites(p);
    }
    s.studio.judgements.EPISODE = [{ score: 9 }];
    for (let i = 0; i < 3 && (await episodeOf(ep.id)).status !== 'NARRATING'; i++) await look();
    expect(await episodeOf(ep.id)).toMatchObject({ status: 'NARRATING', holdReason: null });

    // As any other episode from here: narrated, produced (story 1's render kept as its segment), assembled, QA'd: Gate 2.
    await cancelQueued(db, ep.id);
    for (const p of others) await narrated(db, p, 300_000, profile);
    expect(await look()).toMatchObject({ status: 'PRODUCING' });
    await cancelQueued(db, ep.id);
    for (const p of others) await renderPassed(db, p);
    await frameNarrated(db, ep.id, 1, profile);
    await look();
    await frameRenderSettled(db, ep.id, 1, 'SUCCEEDED');
    expect(await look()).toMatchObject({ status: 'ASSEMBLING' });
    const segments = await db.episodeSegment.findMany({ where: { episodeId: ep.id, orderVersion: 1 }, orderBy: { position: 'asc' } });
    expect(segments.every((x) => x.status === 'RENDERED')).toBe(true);
    expect(segments.find((x) => x.storyProjectId === p1)).toMatchObject({ status: 'RENDERED' });
    expect(await db.animationRender.count({ where: { projectId: p1 } })).toBe(1);
    const keyOf = new Map(Object.entries(byKey).map(([k, p]) => [p, k]));
    s.ai.episodePackage = episodePackage((named) => segments.find((x) => x.role === 'STORY' && keyOf.get(x.storyProjectId!) === `K${named}`)!.segmentKey);
    const cut = await db.episodeCut.findFirstOrThrow({ where: { episodeId: ep.id }, orderBy: { version: 'desc' } });
    await masterReady(s, ep.frameProjectId, cut.id);
    expect(await look()).toMatchObject({ status: 'QA' });
    await qaDone(db, { frameProjectId: ep.frameProjectId }, cut.id);
    expect(await look()).toMatchObject({ status: 'AWAITING_APPROVAL' });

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
      'ASSEMBLING>QA (director)',
      'QA>AWAITING_APPROVAL (director)',
    ]);
    page = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(page).toMatchObject({ oneStoryFirst: true, firstStory: { stage: 'REST', projectId: p1 } });
    // The channel has an episode at Gate 2 now: its next episode starts with the option off.
    expect(await oneStoryFirstDefault(db, channel.channelId)).toBe(false);
    // No "Why?" row is asked after either stop.
    expect(await db.ownerDecision.count({ where: { episodeId: ep.id, kind: { in: ['FIRST_STORY_SCRIPT', 'FIRST_STORY_WATCH'] }, reasonAsked: { not: 'NOT_ASKED' } } })).toBe(0);
  });

  it('"Fix this" at the second stop: the owner’s words go to story 1’s render, and the stop comes back on the new render', async () => {
    const s = await start();
    const slug = 'say-what-one-first-fix';
    const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
    await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1', voiceProfileFamilyId: await narratorOf(s) } });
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
    await s.episodes.decide(ep.id, { decision: 'APPROVE', oneStoryFirst: true }, 'owner');
    await quiet(s.c);
    const p1 = (await storiesOf(db, ep.id)).K1!;
    await researched(db, p1);
    await s.c.autopilot.advance(p1, 'RESEARCH succeeded');
    await quiet(s.c);
    await look();
    await cancelQueued(db, ep.id);
    await scriptApproved(db, p1);
    await scriptCites(p1);
    await scriptPassed(p1);
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    await s.episodes.resume(ep.id, { action: 'CONTINUE' }, 'owner');
    await quiet(s.c);
    await cancelQueued(db, ep.id);
    await narrated(db, p1, 300_000, await voiceProfile(db));
    await renderPassed(db, p1);
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    const first = await lastEscalation(ep.frameProjectId);
    expect(first.kind).toBe('first-watch');

    const fix = 'The map covers the narrator in the middle: move it to the side.';
    const answered = await s.episodes.resume(ep.id, { action: 'CHANGE', note: fix }, 'owner');
    expect(await db.ownerDecision.findUniqueOrThrow({ where: { id: answered.ownerDecision!.id } })).toMatchObject({ kind: 'FIRST_STORY_WATCH', agreement: 'OWNER_REJECTED', reason: fix });
    // Here the Director cannot render story 1 again (the storyboard is a stand-in the renderer cannot read, and on MOCK
    // the renderer refuses every render: it needs the real choreographer): it says so in a hold of its own (never the
    // stop), and the owner makes the fix on the story's page.
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    expect(await lastEscalation(ep.frameProjectId)).toMatchObject({ kind: 'config', code: 'first-refused', choices: [{ action: 'CONTINUE' }] });
    expect(await db.job.count({ where: { projectId: p1, type: 'ANIMATION_RENDER' } })).toBe(0);
    const refused = await s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    expect(refused.openHold).toMatchObject({ code: 'first-refused', sentence: OWNER_HOLD_WORDS.firstRefusedRender.replace('{story}', '“The Great Hanoi Rat Hunt”') });
    expect(refused.openHold!.choices.map((c) => c.label)).toEqual(['Keep it as it is: show me the finished story again']);
    expect(refused.progress.now.sentence).not.toMatch(/^Waiting for you: watch /);
    expect(refused.firstStory).toMatchObject({ stage: 'MAKING' });
    // The fix made on the story's page: a new render, passed; "Go on" brings the stop back on it.
    await renderPassed(db, p1);
    await s.episodes.resume(ep.id, { action: 'CONTINUE' }, 'owner');
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    const again = await lastEscalation(ep.frameProjectId);
    expect(again.kind).toBe('first-watch');
    expect(again.key).not.toBe(first.key);
    expect(await db.episodeCandidate.count({ where: { episodeId: ep.id, projectId: { not: null } } })).toBe(1);
  });

  it('above L0 a story asked for next goes on once its script passed, and is watched as story 2 (KI-1008)', async () => {
    const s = await start();
    const slug = 'say-what-one-first-next';
    const guide = sayWhatGuide(SAY_WHAT_PROFILE);
    const { channelId } = await createChannel(db, { slug, name: 'Say What?', niche: 'Stories (test)', guide }, 'test');
    const data = { autonomyLevel: 'L1' as const, voiceProfileFamilyId: await narratorOf(s) };
    await db.channel.update({ where: { id: channelId }, data });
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
    await s.episodes.decide(ep.id, { decision: 'APPROVE', oneStoryFirst: true }, 'owner');
    await quiet(s.c);
    const voices = (projectId: string) => db.job.count({ where: { projectId, type: 'VOICE' } });
    /** The story is researched, and its script is written and passed, as its jobs leave it. */
    const written = async (projectId: string) => {
      await researched(db, projectId);
      await s.c.autopilot.advance(projectId, 'RESEARCH succeeded');
      await quiet(s.c);
      await look();
      await cancelQueued(db, ep.id);
      await scriptApproved(db, projectId);
      await scriptCites(projectId);
      await scriptPassed(projectId);
    };
    const profile = await voiceProfile(db);
    const finished = async (projectId: string) => {
      await cancelQueued(db, ep.id);
      await narrated(db, projectId, 300_000, profile);
      await renderPassed(db, projectId);
      expect(await look()).toMatchObject({ outcome: 'HELD', status: 'SCRIPTING' });
    };
    const pageOf = () => s.call<EpisodePageView>('GET', `/api/episodes/${ep.id}`);
    const p1 = (await storiesOf(db, ep.id)).K1!;
    await written(p1);
    expect(await look()).toMatchObject({ outcome: 'HELD' });
    await s.episodes.resume(ep.id, { action: 'CONTINUE' }, 'owner');
    await quiet(s.c);
    await finished(p1);

    // "Watch story 1": here the studio takes a story's steps by itself, and the question about one story says so.
    const goOn = (await pageOf()).openHold!.choices.find((c) => c.action === 'CONTINUE')!;
    expect(goOn.next).toEqual({ aboutUsd: 4.5, runsOn: true, totalUsd: STORY_ESTIMATE_USD });
    const section = await s.call<EpisodeFirstStoryView>('GET', `/api/episodes/${ep.id}/first-story`);
    const { stop, heldAt, next } = section;
    expect(stop).toBe('WATCH');
    expect(next!.map((o) => o.key).slice(0, 2)).toEqual(['K2', 'K3']);

    // The third story is asked for next, before the second: it alone is started.
    await s.call('POST', `/api/episodes/${ep.id}/resume`, { action: 'CONTINUE', candidateKey: 'K3', heldAt });
    await quiet(s.c);
    await look();
    const stories = await storiesOf(db, ep.id);
    expect(Object.keys(stories).sort()).toEqual(['K1', 'K3']);
    const p3 = stories.K3!;
    await written(p3);

    // Its script job settles: its Autopilot looks first, and waits for the episode; then the Director lets it through
    // and wakes it. Nothing else would: it would stand at its approved script for good, and nobody be told.
    await s.c.autopilot.advance(p3, 'SCRIPT succeeded');
    await quiet(s.c);
    expect(await voices(p3)).toBe(0);
    expect(await look()).toMatchObject({ outcome: 'ADVANCED', status: 'SCRIPTING' });
    expect(await episodeOf(ep.id)).toMatchObject({ firstStoryProjectId: p3, holdReason: null, restStartedAt: null });
    await expect.poll(() => voices(p3), { timeout: 5_000 }).toBe(1);
    // Looked at again, it is voiced once.
    await look();
    expect(await voices(p3)).toBe(1);
    expect((await pageOf()).firstStory).toMatchObject({ stage: 'MAKING', n: 2, projectId: p3 });

    await finished(p3);
    expect((await pageOf()).progress.now).toMatchObject({ tone: 'YOU', sentence: 'Waiting for you: watch “The Clipping Years”' });
    expect(Object.keys(await storiesOf(db, ep.id)).sort()).toEqual(['K1', 'K3']);
  });
});
