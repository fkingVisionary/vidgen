import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChannel } from '@docengine/animation';
import { SAY_WHAT_PROFILE, sayWhatGuide } from '@docengine/channel';
import { EPISODE_STATUS_CHANGED, EpisodeStatusChangedData, type EpisodeStatus } from '@docengine/core';
import { EPISODE_PITCH_TASK, episodeBudget, episodeCostReport } from '@docengine/judge';
import { CountingSearch, FakePitchAI, experimentsPitch } from '@docengine/judge/episodes/testing';
import { FakeStudioAI } from '@docengine/judge/testing';
import type { StageHandler } from '@docengine/pipeline';
import { ALL_MOCK, buildAssetKey, createProviders, fileStorage, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderInfo, type TextGenerationResult } from '@docengine/providers';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { testVideoArgs } from '../../../modules/episode-media/src/testing.ts';
import { runFfmpeg, sha256 } from '../../../modules/episode-media/src/tools.ts';
import { researched, scriptApproved, storyOf } from '../../../test/fixtures/episode-director.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

/**
 * The EpisodeDirector end to end on the production wiring (docs/design/ANTHOLOGY_EPISODES.md §12.4, steps 1–9; the
 * A5b plan's e2e): a three-story pilot pitched, approved at Gate 1, commissioned, scripted, ordered, narrated and
 * produced (each story rendered through a test ANIMATION_RENDER stage that writes a member render and its MP4: the
 * plan's Q5, as AnimationService.render refuses a MOCK stage), its connective segments rendered, assembled, QA'd,
 * packaged and judged at FINAL in one call, waiting at Gate 2, where the owner's approval is accepted (a publication
 * SCHEDULED; nothing is uploaded: no publishing client is configured). Scripted models and search, MOCK providers
 * otherwise, real ffmpeg and a real database: nothing is paid and nothing is published. It passes twice in a row.
 *
 * Skipped until A5b2 merges: ORDERING, NARRATING and PRODUCING are A5b2's steps (here they wait as stubs), and the
 * stories' approved scripts, their narration and the scripted frame writer the run needs come with it. What is left to
 * wire then is listed in the A5b3 report.
 */

const A5B2 = 'enabled when A5b2 merges: its ORDERING, NARRATING and PRODUCING steps and their fixtures drive steps 5-7';

const db = useTestDatabase();
let open: AppContainer[] = [];
let dirs: string[] = [];

afterEach(async () => {
  for (const c of open) await c.close();
  open = [];
  for (const d of dirs) await rm(d, { recursive: true, force: true });
  dirs = [];
});

/** One model for the studio: the pitch writer answers the pitch, the studio's fake everything else (the Judge, the Packager, the stages' planning). */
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
  generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    return req.task === EPISODE_PITCH_TASK ? this.pitch.generateObject(req) : this.studio.generateObject(req);
  }
}

/**
 * The test ANIMATION_RENDER stage (Q5): the render the service queued, made as a member render of the story's
 * narration length (a test pattern with a tone, real ffmpeg), its MP4 stored, the render SUCCEEDED with
 * narrationOffsetMs 0 in its report. It counts how many run at once: no two members of an episode may.
 */
function stubAnimationStage(dir: string) {
  const seen = { running: 0, most: 0, renders: 0 };
  const stage: StageHandler = {
    type: 'ANIMATION_RENDER',
    mock: false,
    run: async (ctx) => {
      seen.running++;
      seen.most = Math.max(seen.most, seen.running);
      try {
        const { renderId } = ctx.job.input as { renderId: string };
        const render = await ctx.db.animationRender.findUniqueOrThrow({ where: { id: renderId } });
        const voice = render.voiceAssemblyId ? await ctx.db.voiceAssembly.findUnique({ where: { id: render.voiceAssemblyId }, select: { totalDurationMs: true } }) : null;
        const durationMs = voice?.totalDurationMs ?? 6_000;
        await mkdir(dir, { recursive: true });
        const file = join(dir, `${renderId}.mp4`);
        await runFfmpeg(testVideoArgs(file, durationMs, { width: 320, height: 180, tone: 330 }));
        const bytes = new Uint8Array(await readFile(file));
        const assetId = randomUUID();
        const storageKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
        await fileStorage(ctx.providers.storage).putFile(storageKey, file, { contentType: 'video/mp4' });
        await ctx.db.mediaAsset.create({ data: { id: assetId, projectId: ctx.project.id, kind: 'VIDEO_CLIP', storageKey, mimeType: 'video/mp4', sizeBytes: BigInt(bytes.byteLength), durationMs, width: 320, height: 180, checksumSha256: sha256(bytes), provider: 'animation-render', isMock: true } });
        await ctx.db.animationRender.update({ where: { id: renderId }, data: { status: 'SUCCEEDED', assetId, report: { variant: 'EPISODE_MEMBER', narrationOffsetMs: 0 }, checksPassed: true, costUsd: 0 } });
        seen.renders++;
        return { renderId, assetId, durationMs };
      } finally {
        seen.running--;
      }
    },
  };
  return { stage, seen };
}

async function start() {
  const dir = await mkdtemp(join(tmpdir(), 'episode-e2e-'));
  dirs.push(dir);
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', AUTOPILOT_ENABLED: 'true', EPISODES_ENABLED: 'true', QA_MODEL: 'qa-mock' });
  const studio = new FakeStudioAI();
  const pitch = new FakePitchAI();
  const { stage, seen } = stubAnimationStage(join(dir, 'renders'));
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...createProviders(ALL_MOCK), ai: new RoutingAI(studio, pitch), research: new CountingSearch() }, stages: { ANIMATION_RENDER: stage } });
  open.push(c);
  return { c, studio, pitch, renders: seen, director: c.director!, episodes: c.episodes! };
}
type Run = Awaited<ReturnType<typeof start>>;

/** Until the Director's and the Autopilot's nudges have all finished (each may start the other's). */
async function quiet(c: AppContainer): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await c.director?.settled();
    await c.autopilot.settled();
  }
}

/** The budget rule after every look: what the episode has committed never passes its cap. */
async function withinCap(episodeId: string) {
  const b = await episodeBudget(db, episodeId);
  expect(b.committedUsd).toBeLessThanOrEqual(b.episodeCapUsd);
}

/** Runs the jobs, the Autopilot and the Director until the episode is `status` (a hold fails the run with its reason). */
async function driveTo(s: Run, episodeId: string, status: EpisodeStatus, max = 60): Promise<void> {
  for (let i = 0; i < max; i++) {
    const e = await db.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { status: true, holdReason: true } });
    if (e.status === status) return;
    if (e.holdReason) throw new Error(`The episode is held at ${e.status}: ${e.holdReason}`);
    await s.c.runner.drain();
    await quiet(s.c);
    await s.director.advance(episodeId, 'test');
    await withinCap(episodeId);
  }
  const e = await db.episode.findUniqueOrThrow({ where: { id: episodeId }, select: { status: true } });
  throw new Error(`The episode is ${e.status} after ${max} rounds, not ${status}`);
}

const statuses = async (frameProjectId: string) =>
  (await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_STATUS_CHANGED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })).map((e) => EpisodeStatusChangedData.parse(e.data).to);

async function pilot(n: number): Promise<void> {
  const s = await start();
  const slug = `say-what-e2e-${n}`;
  const channel = await createChannel(db, { slug, name: 'Say What?', niche: 'True stories too strange to be made up', guide: sayWhatGuide(SAY_WHAT_PROFILE) }, 'test');
  await db.channel.update({ where: { id: channel.channelId }, data: { autonomyLevel: 'L1' } });

  // 1. The pitch: three stories, the owner's brief; no single-film ideas for the channel.
  const ep = await s.episodes.pitch(slug, 'owner', { stories: 3, brief: 'A three-story pilot of experiments that went wrong (test).' });
  s.pitch.queue(experimentsPitch());
  await driveTo(s, ep.id, 'PITCHED');
  expect(await db.channelIdea.count({ where: { channelId: channel.channelId } })).toBe(0);

  // 2. Gate 1: approved; three story projects researching.
  await s.episodes.decide(ep.id, { decision: 'APPROVE' }, 'owner');
  await quiet(s.c);
  const stories = await db.project.findMany({ where: { episodeId: ep.id, kind: 'EPISODE_STORY' }, orderBy: { createdAt: 'asc' } });
  expect(stories).toHaveLength(3);
  expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('COMMISSIONING');

  // 3. COMMISSION: each story's research in, the Autopilot's COMMISSION accepts it.
  for (const p of stories) {
    await researched(db, p.id);
    await s.c.autopilot.advance(p.id, 'RESEARCH succeeded');
    await quiet(s.c);
  }
  expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('SCRIPTING');

  // 4. Scripts approved (A5b2: the stories' scripts with their words, which the narration needs).
  for (const key of ['K1', 'K2', 'K3']) await scriptApproved(db, await storyOf(db, ep.id, key));

  // 5–7. ORDERING, NARRATING, PRODUCING (A5b2): the stories rendered one at a time through the stub stage.
  await driveTo(s, ep.id, 'ASSEMBLING', 120);
  expect(s.renders.renders).toBeGreaterThanOrEqual(3);
  expect(s.renders.most).toBe(1);

  // 8. The frame's connective segments are rendered: COLD_OPEN, INTRO, T1, T2, CONCLUSION.
  const e = await db.episode.findUniqueOrThrow({ where: { id: ep.id } });
  const segments = await db.episodeSegment.findMany({ where: { episodeId: ep.id, orderVersion: e.orderVersion }, orderBy: { position: 'asc' } });
  expect(segments.filter((x) => x.role !== 'STORY').map((x) => [x.segmentKey, x.status])).toEqual(['COLD_OPEN', 'INTRO', 'T1', 'T2', 'CONCLUSION'].map((k) => [k, 'RENDERED']));

  // 9. Assembly, QA, the package, FINAL in one call: Gate 2.
  await driveTo(s, ep.id, 'AWAITING_APPROVAL');
  const cut = await db.episodeCut.findFirstOrThrow({ where: { episodeId: ep.id }, orderBy: { version: 'desc' } });
  expect(cut.status).toBe('READY');
  expect(await db.videoPackage.count({ where: { episodeCutId: cut.id } })).toBe(1);
  expect(s.studio.judgePrompts.EPISODE_FINAL ?? []).toHaveLength(1);
  expect(await statuses(e.frameProjectId)).toEqual(expect.arrayContaining(['ASSEMBLING', 'QA', 'AWAITING_APPROVAL']));

  // One Judgement per gate and artifact version, everywhere in the episode.
  const judged = await db.judgement.findMany({ where: { projectId: { in: [e.frameProjectId, ...stories.map((p) => p.id)] } }, select: { gate: true, artifactId: true, artifactVersion: true, precheck: true } });
  const identities = judged.map((j) => `${j.gate}:${j.artifactId}:${j.artifactVersion}`);
  expect(new Set(identities).size).toBe(identities.length);

  // The cost report adds up to the ledger.
  const ids = [e.frameProjectId, ...stories.map((p) => p.id)];
  const [ledger] = await db.$queryRaw<{ calls: number }[]>`SELECT COUNT(*)::int AS calls FROM provider_calls WHERE project_id = ANY(${ids}::uuid[])`;
  expect((await episodeCostReport(db, ep.id)).totals.calls).toBe(ledger!.calls);

  // Gate 2: the owner's approval is accepted (a publication SCHEDULED for the cut; no publishing client here, so nothing is uploaded).
  await db.channelConnection.create({ data: { channelId: channel.channelId, provider: 'youtube', externalChannelId: 'UC-e2e-test', externalTitle: 'Say What? (test)', refreshTokenEnc: 'sealed (test)', scopes: 'upload', longUploads: 'allowed' } });
  const decided = await s.episodes.decideFinal(ep.id, { decision: 'APPROVE', cutId: cut.id, privacy: 'private' }, 'owner');
  expect(decided).toMatchObject({ decision: 'APPROVE', cutId: cut.id });
  expect(await db.publication.findFirstOrThrow({ where: { episodeCutId: cut.id } })).toMatchObject({ privacy: 'private' });
  await s.director.advance(ep.id, 'test');
  expect((await db.episode.findUniqueOrThrow({ where: { id: ep.id } })).status).toBe('APPROVED');
}

describe.skip(`the EpisodeDirector end to end (§12.4 steps 1-9; ${A5B2})`, () => {
  it('takes a three-story pilot from its pitch to Gate 2, where the owner approves it', async () => {
    await pilot(1);
  });

  it('does it again, the same way (the run passes twice in a row)', async () => {
    await pilot(2);
  });
});
