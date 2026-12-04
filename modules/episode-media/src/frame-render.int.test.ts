import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Prisma } from '@docengine/database';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { probeVideo } from '@docengine/render';
import { ALL_MOCK, MockAIProvider, createProviders, fileStorage, type ProviderSet } from '@docengine/providers';
import { createScriptStage } from '@docengine/script';
import { afterEach, describe, expect, it } from 'vitest';
import { frameMockFixtures, queueFrameScriptJob, seedEpisodeFrame, seedVoiceProfile, type EpisodeFrameFixture } from '../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../test/helpers.ts';
import { FrameSegmentAssetMeta, createEpisodeFrameRenderStage } from './frame-render.ts';
import { CONNECTIVE_TIMING, FRAME_PUBLIC } from './presenter-spec.ts';
import { TEST_SIZE, fakeRenderer, narrationFrom, registerPresenterBrand, seedFrameNarration, seedStoryRenders, type FakeRenderer, type SeededFrameNarration, type SeededRender } from './testing.ts';

/**
 * EPISODE_FRAME_RENDER against a real database and ffmpeg, on mock providers
 * (the presenter's sets are painted by the mock image provider) and a scripted
 * renderer that checks the public files and encodes a test pattern: the
 * frame's script is written by the scripted episode writer and approved, its
 * narration and the stories' member renders are seeded as the voice and
 * animation stages leave them.
 */

const db = useTestDatabase();
const json = (v: unknown) => v as Prisma.InputJsonValue;
const CONNECTIVE = ['COLD_OPEN', 'INTRO', 'T1', 'CONCLUSION'];

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

interface Setup {
  frame: EpisodeFrameFixture;
  providers: ProviderSet;
  narration: SeededFrameNarration;
  renders: Record<string, SeededRender>;
  renderer: FakeRenderer;
  runner: JobRunner;
  dir: string;
}

/** A two-story episode whose stories are rendered and whose frame is written, approved and narrated. */
async function setup(): Promise<Setup> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-frame-render-'));
  dirs.push(dir);
  const frame = await seedEpisodeFrame(db, { stories: 2 });
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai: new MockAIProvider(frameMockFixtures(frame.stories)) };
  const projects = new ProjectService({ db });
  const queue = new PostgresJobQueue(db);

  // The frame's script, written by the scripted writer, then approved.
  await queueFrameScriptJob(db, frame);
  await new JobRunner({ db, queue, projects, providers, handlers: { ...createMockStageHandlers(), SCRIPT: createScriptStage() }, retryBaseDelayMs: 0 }).drain();
  const script = await db.script.findFirstOrThrow({ where: { projectId: frame.frameProjectId, version: 1 } });
  await db.script.update({ where: { id: script.id }, data: { status: 'APPROVED' } });

  const narration = await seedFrameNarration(db, { frameProjectId: frame.frameProjectId, frameLanguageVersionId: frame.frameLanguageVersionId, scriptId: script.id, voiceProfileId: await seedVoiceProfile(db), dir });
  const renders = await seedStoryRenders(db, providers.storage, { episodeId: frame.episodeId, orderVersion: frame.orderVersion, stories: frame.stories, dir: join(dir, 'stories') });
  await registerPresenterBrand(db, providers.storage, frame.channel.channelId);

  const renderer = fakeRenderer();
  const stage = createEpisodeFrameRenderStage({ narrationAudio: narrationFrom(narration.file), ...TEST_SIZE, render: renderer.render, workDir: dir });
  const runner = new JobRunner({ db, queue, projects, providers, handlers: { ...createMockStageHandlers(), EPISODE_FRAME_RENDER: stage }, retryBaseDelayMs: 0 });
  return { frame, providers, narration, renders, renderer, runner, dir };
}

async function frameRender(s: Setup, input: Record<string, unknown> = {}) {
  const project = await db.project.findUniqueOrThrow({ where: { id: s.frame.frameProjectId } });
  const job = await db.job.create({
    data: { projectId: project.id, languageVersionId: s.frame.frameLanguageVersionId, type: 'EPISODE_FRAME_RENDER', phaseSeq: project.phaseSeq, maxAttempts: 1, input: json({ episodeId: s.frame.episodeId, orderVersion: s.frame.orderVersion, ...input }) },
  });
  await s.runner.drain();
  return db.job.findUniqueOrThrow({ where: { id: job.id } });
}

const segmentsOf = async (s: Setup) =>
  Object.fromEntries(
    (await db.episodeSegment.findMany({ where: { episodeId: s.frame.episodeId, orderVersion: s.frame.orderVersion }, orderBy: { position: 'asc' } })).map((x) => [x.segmentKey, x] as const),
  );

describe('EPISODE_FRAME_RENDER (mock providers, a scripted renderer, real database and ffmpeg)', () => {
  it('renders each connective segment once; an unchanged segment is not rendered again, and a fix re-renders only the segment it names', { timeout: 90_000 }, async () => {
    const s = await setup();

    // ── First run: every connective segment is rendered.
    const first = await frameRender(s);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    expect(first.result).toMatchObject({ rendered: CONNECTIVE, skipped: [], superseded: false });
    expect(s.renderer.specs.map((x) => x.scenes.at(-1)!.id)).toEqual(['COLD_OPEN-logo', 'INTRO', 'T1', 'CONCLUSION']);
    const done = await segmentsOf(s);
    for (const key of CONNECTIVE) {
      expect(done[key], key).toMatchObject({ status: 'RENDERED', narrationOffsetMs: CONNECTIVE_TIMING.leadMs, error: null });
      expect(done[key]!.inputHash).toMatch(/^[0-9a-f]{64}$/);
    }
    // The stories are left as they were.
    expect(done.S1).toMatchObject({ assetId: s.renders.S1!.assetId, status: 'RENDERED' });

    // Each segment is a VIDEO_CLIP of the frame project with its caption words and its narration's offset.
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: done.T1!.assetId! } });
    expect(asset).toMatchObject({ projectId: s.frame.frameProjectId, kind: 'VIDEO_CLIP', mimeType: 'video/mp4', width: TEST_SIZE.width, height: TEST_SIZE.height, durationMs: done.T1!.durationMs });
    const meta = FrameSegmentAssetMeta.parse(asset.metadata);
    const t1Blocks = Object.entries(s.narration.blocks).filter(([k]) => k.startsWith(`${s.frame.sections.T1}.`));
    expect(meta).toMatchObject({ episodeId: s.frame.episodeId, orderVersion: 1, segmentKey: 'T1', role: 'TRANSITION', inputHash: done.T1!.inputHash, narrationOffsetMs: CONNECTIVE_TIMING.leadMs });
    expect(meta.words).toHaveLength(t1Blocks.reduce((n, [, b]) => n + b.words, 0));
    expect(meta.words[0]!.startMs).toBe(0);
    // The stored file is what its spec asked for, with the narration mixed in.
    const local = join(s.dir, 't1.mp4');
    await fileStorage(s.providers.storage).getToFile(asset.storageKey, local);
    const t1Spec = s.renderer.specs[2]!;
    const probe = await probeVideo(local, { width: TEST_SIZE.width, height: TEST_SIZE.height, durationMs: t1Spec.durationMs });
    expect(probe.check?.problems).toEqual([]);
    expect(t1Spec.durationMs).toBe(CONNECTIVE_TIMING.leadMs + (t1Blocks.at(-1)![1].endMs - t1Blocks[0]![1].startMs) + CONNECTIVE_TIMING.stingTailMs);

    // A transition stands over a darkened still of the next story's first shot, with "STORY 2 OF 2" and its title.
    const t1 = t1Spec.scenes[0]!;
    expect(t1.template).toBe('presenter');
    const t1Params = t1.params as { backdrop: { image: string; darken: number; blurPx: number }; lowerThird?: { kicker: string; title: string } };
    expect(t1Params.backdrop).toEqual({ image: FRAME_PUBLIC.still('T1'), darken: 0.4, blurPx: 8 });
    expect(t1Params.lowerThird).toMatchObject({ kicker: 'STORY 2 OF 2', title: s.frame.stories[1]!.story.title });
    const still = await db.mediaAsset.findFirstOrThrow({ where: { projectId: s.frame.frameProjectId, kind: 'IMAGE' } });
    expect(still.metadata).toMatchObject({ role: 'transition-still', renderId: s.renders.S2!.renderId, atMs: 1_000, storyKey: 'S2' });
    // The introduction and the conclusion stand in the studio (painted once for the channel, by the mock image provider).
    expect((s.renderer.specs[1]!.scenes[0]!.params as { backdrop: { image: string } }).backdrop.image).toBe(FRAME_PUBLIC.backdrop('presenter-studio'));
    expect(await db.castSet.count({ where: { channelId: s.frame.channel.channelId } })).toBe(1);

    // The cold open cuts its clips from the stories' renders, never from their last 20%, and ends on the logo sting.
    const cold = s.renderer.specs[0]!;
    const clips = cold.scenes.filter((x) => x.template === 'clip');
    expect(clips.length).toBeGreaterThan(0);
    const clipAssets = await db.mediaAsset.findMany({ where: { projectId: s.frame.frameProjectId, kind: 'VIDEO_CLIP', metadata: { path: ['role'], equals: 'cold-open-clip' } } });
    expect(clipAssets.length).toBeGreaterThan(0);
    for (const c of clipAssets) {
      const m = c.metadata as { renderId: string; shotKey: string; inMs: number; outMs: number };
      expect(['SH005', 'SH006']).not.toContain(m.shotKey);
      const story = Object.values(s.renders).find((r) => r.renderId === m.renderId)!;
      expect(m.outMs).toBeLessThanOrEqual(story.scenes.find((x) => x.shotKey === 'SH005')!.startMs);
    }
    expect(cold.scenes.at(-1)!.params).toMatchObject({ sting: 'logo-in', logo: FRAME_PUBLIC.logo });

    // ── Second run, nothing changed: nothing is rendered, nothing is written.
    const assetsBefore = await db.mediaAsset.count();
    const second = await frameRender(s);
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    expect(second.result).toMatchObject({ rendered: [], skipped: CONNECTIVE });
    expect(s.renderer.specs).toHaveLength(4);
    expect(await db.mediaAsset.count()).toBe(assetsBefore);
    const again = await segmentsOf(s);
    for (const key of CONNECTIVE) expect(again[key], key).toMatchObject({ assetId: done[key]!.assetId, inputHash: done[key]!.inputHash, status: 'RENDERED' });

    // ── A fix names T1: only T1 is rendered again, with the fix applied.
    const third = await frameRender(s, { fixes: { T1: ['backdrop: archive', 'expression: excited', 'Make it livelier'] } });
    expect(third.status, third.error ?? '').toBe('SUCCEEDED');
    expect(third.result).toMatchObject({ rendered: ['T1'], skipped: ['COLD_OPEN', 'INTRO', 'CONCLUSION'] });
    expect(s.renderer.specs).toHaveLength(5);
    const fixed = s.renderer.specs[4]!.scenes[0]!.params as { backdrop: { image: string }; track: { expression: string }[] };
    expect(fixed.backdrop.image).toBe(FRAME_PUBLIC.backdrop('presenter-archive'));
    expect(new Set(fixed.track.map((b) => b.expression))).toEqual(new Set(['excited']));
    const after = await segmentsOf(s);
    expect(after.T1!.assetId).not.toBe(done.T1!.assetId);
    expect(after.T1!.inputHash).not.toBe(done.T1!.inputHash);
    for (const key of ['COLD_OPEN', 'INTRO', 'CONCLUSION']) expect(after[key], key).toMatchObject({ assetId: done[key]!.assetId, inputHash: done[key]!.inputHash });
    // The fix the builder cannot apply is recorded on the asset's report.
    const t1Report = (await db.mediaAsset.findUniqueOrThrow({ where: { id: after.T1!.assetId! } })).metadata as { report: { fixes: string[]; unappliedFixes: string[] } };
    expect(t1Report.report).toMatchObject({ fixes: ['backdrop: archive', 'expression: excited', 'Make it livelier'], unappliedFixes: ['Make it livelier'] });
    expect((await db.job.findUniqueOrThrow({ where: { id: third.id } })).checkpoint).toMatchObject({ segments: { T1: { assetId: after.T1!.assetId, inputHash: after.T1!.inputHash } } });
  });

  it('refuses an order whose stories are not all rendered, and leaves a superseded order alone', { timeout: 60_000 }, async () => {
    const s = await setup();
    await db.episodeSegment.updateMany({ where: { episodeId: s.frame.episodeId, segmentKey: 'S2' }, data: { status: 'PLANNED' } });
    const refused = await frameRender(s);
    expect(refused.status).toBe('FAILED');
    expect(refused.error).toContain('The stories must be rendered first: S2 is not');
    expect(s.renderer.specs).toHaveLength(0);

    await db.episodeSegment.updateMany({ where: { episodeId: s.frame.episodeId, segmentKey: 'S2' }, data: { status: 'RENDERED' } });
    await db.episodeSegment.updateMany({ where: { episodeId: s.frame.episodeId, orderVersion: 1 }, data: { status: 'SUPERSEDED' } });
    const stale = await frameRender(s);
    expect(stale.status).toBe('FAILED');
    expect(stale.error).toContain('was superseded');
    expect(await db.mediaAsset.count({ where: { projectId: s.frame.frameProjectId, kind: 'VIDEO_CLIP' } })).toBe(0);
  });
});
