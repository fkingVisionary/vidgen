import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RenderTitleFlashParams } from '@docengine/core';
import { EVENT, JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { probeVideo } from '@docengine/render';
import { buildAssetKey, fileStorage } from '@docengine/providers';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { FLASH_PUBLIC } from './frame-render-flash.ts';
import { FrameSegmentAssetMeta, createEpisodeFrameRenderStage } from './frame-render.ts';
import { CONNECTIVE_TIMING, FRAME_PUBLIC, FRAME_RENDER_VERSION, MAX_DRY_JOIN_MS } from './presenter-spec.ts';
import { TEST_SIZE, narrationFrom, renderFrame, seedEpisodeMedia, type EpisodeMediaFixture } from './testing.ts';
import { TITLE_FLASH_THEMES, TITLE_FLASH_TIMING, shownWord, titleFlashMs, type TitleFlashThemeKey } from './title-flash.ts';
import { runFfmpeg } from './tools.ts';

/**
 * EPISODE_FRAME_RENDER against a real database and ffmpeg, on mock providers
 * (the presenter's sets are painted by the mock image provider) and a scripted
 * renderer that checks the public files and encodes a test pattern: the
 * frame's script is written by the scripted episode writer and approved, its
 * narration and the stories' member renders are seeded as the voice and
 * animation stages leave them (testing.ts).
 */

const db = useTestDatabase();
const CONNECTIVE = ['COLD_OPEN', 'INTRO', 'T1', 'CONCLUSION'];

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** A two-story episode whose stories are rendered and whose frame is written, approved and narrated. */
async function setup(): Promise<EpisodeMediaFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-frame-render-'));
  dirs.push(dir);
  return seedEpisodeMedia(db, { dir });
}

const frameRender = (s: EpisodeMediaFixture, input: Record<string, unknown> = {}) => renderFrame(db, s, input);

const segmentsOf = async (s: EpisodeMediaFixture) =>
  Object.fromEntries(
    (await db.episodeSegment.findMany({ where: { episodeId: s.frame.episodeId, orderVersion: s.frame.orderVersion }, orderBy: { position: 'asc' } })).map((x) => [x.segmentKey, x] as const),
  );

/** The episode's COLD_OPEN style in its settings' format (null: none, the teaser). */
async function setOpening(s: EpisodeMediaFixture, style: 'TITLE_FLASH' | null) {
  const row = await db.episode.findUniqueOrThrow({ where: { id: s.frame.episodeId }, select: { settings: true } });
  const settings = row.settings as { format: { parts: { part: string; style?: string }[] } };
  const parts = settings.format.parts.map(({ style: _style, ...p }) => (p.part === 'COLD_OPEN' && style ? { ...p, style } : p));
  await db.episode.update({ where: { id: s.frame.episodeId }, data: { settings: { ...settings, format: { ...settings.format, parts } } } });
}

/** A PNG sprite stored for the channel's library. */
async function sprite(s: EpisodeMediaFixture, name: string, colour: string): Promise<string> {
  const file = join(s.dir, `${name}.png`);
  await runFfmpeg(['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=40x90`, '-frames:v', '1', file]);
  const bytes = new Uint8Array(await readFile(file));
  const id = randomUUID();
  const storageKey = buildAssetKey({ projectId: s.frame.frameProjectId, kind: 'IMAGE', assetId: id, ext: 'png' });
  await fileStorage(s.providers.storage).putFile(storageKey, file, { contentType: 'image/png' });
  await db.mediaAsset.create({ data: { id, channelId: s.frame.channel.channelId, kind: 'IMAGE', storageKey, mimeType: 'image/png', sizeBytes: BigInt(bytes.byteLength), checksumSha256: createHash('sha256').update(bytes).digest('hex'), provider: 'test', isMock: true } });
  return id;
}

/**
 * Each story's cast as the library holds it: S1 a trader (approved, with walk and cheer) and a king shown with his
 * name (REAL_LABELLED, never cast), S2 a minter (approved, walk and shocked); S1 a coin purse, S2 a crate. Each
 * story's render report plans its own.
 */
async function seedFlashCast(s: EpisodeMediaFixture) {
  const channelId = s.frame.channel.channelId;
  const styleGuideId = s.frame.channel.guideId;
  const person = async (key: string, basis: 'FICTION' | 'REAL_LABELLED', poses: string[]) => {
    const base = await sprite(s, `${key}-base`, 'blue');
    const c = await db.castCharacter.create({
      data: { channelId, key, name: key, description: key, role: 'person', basis, likenessRule: 'none', styleGuideId, prompt: key, seed: 1, baseAssetId: base, baseOriginalAssetId: base, bbox: { x: 0, y: 0, width: 40, height: 90 }, status: 'APPROVED' },
    });
    for (const pose of poses) {
      const a = await sprite(s, `${key}-${pose}`, 'green');
      await db.castPose.create({ data: { characterId: c.id, poseKey: pose, description: pose, prompt: pose, seed: 1, spriteAssetId: a, originalAssetId: a, bbox: { x: 0, y: 0, width: 40, height: 90 }, status: 'APPROVED' } });
    }
  };
  const prop = async (key: string, description: string) => {
    const a = await sprite(s, `prop-${key}`, 'red');
    await db.castProp.create({ data: { channelId, key, name: key, description, styleGuideId, prompt: key, seed: 1, spriteAssetId: a, originalAssetId: a, bbox: { x: 0, y: 0, width: 40, height: 40 }, status: 'APPROVED' } });
  };
  await person('king', 'REAL_LABELLED', ['walk', 'cheer']);
  await person('trader', 'FICTION', ['walk', 'cheer']);
  await person('minter', 'FICTION', ['walk', 'shocked']);
  await prop('coin-purse', 'a leather coin purse');
  await prop('crate', 'a wooden crate');
  const plan = (characters: string[], props: string[]) => ({
    castPlan: {
      source: 'derived',
      period: '1600s',
      characters: characters.map((key) => ({ key, name: key, reuse: true, basis: 'FICTION', subjectKey: null, costume: '', features: '', description: key })),
      props: props.map((key) => ({ key, reuse: true, description: key })),
      sets: [],
      notes: [],
    },
  });
  await db.animationRender.update({ where: { id: s.renders.S1!.renderId }, data: { report: { variant: 'EPISODE_MEMBER', narrationOffsetMs: 0, ...plan(['king', 'trader'], ['coin-purse']) } } });
  await db.animationRender.update({ where: { id: s.renders.S2!.renderId }, data: { report: { variant: 'EPISODE_MEMBER', narrationOffsetMs: 0, ...plan(['minter'], ['crate']) } } });
}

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
    // The fixture has no music, so nothing is heard under a tail: each is shortened until it and the next segment's
    // lead-in are 1.2 s at most. T1 joins S2, whose narration starts at once; the cold open joins the introduction's 0.4 s lead-in.
    const t1Narration = t1Blocks.at(-1)![1].endMs - t1Blocks[0]![1].startMs;
    expect(t1Spec.durationMs).toBe(CONNECTIVE_TIMING.leadMs + t1Narration + MAX_DRY_JOIN_MS);
    expect(meta.narrationMs).toBe(t1Narration);
    expect((asset.metadata as { report: { tailMs: number; ownTailMs?: number } }).report).toMatchObject({ tailMs: MAX_DRY_JOIN_MS, ownTailMs: CONNECTIVE_TIMING.stingTailMs });
    const closer = s.renderer.specs[0]!.scenes.at(-1)!;
    expect(closer.endMs - closer.startMs).toBe(MAX_DRY_JOIN_MS - CONNECTIVE_TIMING.leadMs);
    // The conclusion is the last segment: no join follows it, and its tail is its own.
    const end = s.renderer.specs[3]!;
    const endMeta = FrameSegmentAssetMeta.parse((await db.mediaAsset.findUniqueOrThrow({ where: { id: done.CONCLUSION!.assetId! } })).metadata);
    expect(end.durationMs).toBe(CONNECTIVE_TIMING.leadMs + endMeta.narrationMs! + CONNECTIVE_TIMING.tailMs);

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

    // ── A fix names T1: only T1 is rendered again, with the fix applied. A reviewer's sentence about the lower third is
    // a finding, never the words on screen.
    const prose = 'Lower third: unreadable against the bright backdrop, please fix';
    const third = await frameRender(s, { fixes: { T1: ['backdrop: archive', 'expression: excited', 'Make it livelier', prose] } });
    expect(third.status, third.error ?? '').toBe('SUCCEEDED');
    expect(third.result).toMatchObject({ rendered: ['T1'], skipped: ['COLD_OPEN', 'INTRO', 'CONCLUSION'] });
    expect(s.renderer.specs).toHaveLength(5);
    const fixed = s.renderer.specs[4]!.scenes[0]!.params as { backdrop: { image: string }; track: { expression: string }[]; lowerThird?: { kicker: string; title: string } };
    expect(fixed.backdrop.image).toBe(FRAME_PUBLIC.backdrop('presenter-archive'));
    expect(fixed.lowerThird).toMatchObject({ kicker: 'STORY 2 OF 2', title: s.frame.stories[1]!.story.title });
    expect(new Set(fixed.track.map((b) => b.expression))).toEqual(new Set(['excited']));
    const after = await segmentsOf(s);
    expect(after.T1!.assetId).not.toBe(done.T1!.assetId);
    expect(after.T1!.inputHash).not.toBe(done.T1!.inputHash);
    for (const key of ['COLD_OPEN', 'INTRO', 'CONCLUSION']) expect(after[key], key).toMatchObject({ assetId: done[key]!.assetId, inputHash: done[key]!.inputHash });
    // The fix the builder cannot apply is recorded on the asset's report.
    const t1Report = (await db.mediaAsset.findUniqueOrThrow({ where: { id: after.T1!.assetId! } })).metadata as { report: { fixes: string[]; unappliedFixes: string[] } };
    expect(t1Report.report).toMatchObject({ fixes: ['backdrop: archive', 'expression: excited', 'Make it livelier', prose], unappliedFixes: ['Make it livelier', prose] });
    expect((await db.job.findUniqueOrThrow({ where: { id: third.id } })).checkpoint).toMatchObject({ segments: { T1: { assetId: after.T1!.assetId, inputHash: after.T1!.inputHash } } });

    // ── A later job fixes the introduction and names nothing for T1: T1's fixes stand. It is not rendered again, and
    // its picture is not put back.
    const fourth = await frameRender(s, { fixes: { INTRO: ['placement: right', 'lower third title: "That Actually Happened."'] } });
    expect(fourth.status, fourth.error ?? '').toBe('SUCCEEDED');
    expect(fourth.result).toMatchObject({ rendered: ['INTRO'], skipped: ['COLD_OPEN', 'T1', 'CONCLUSION'] });
    expect(s.renderer.specs).toHaveLength(6);
    const intro = s.renderer.specs[5]!.scenes[0]!.params as { placement: string; lowerThird?: { title: string } };
    expect([intro.placement, intro.lowerThird?.title]).toEqual(['right', 'That Actually Happened.']);
    const kept = await segmentsOf(s);
    expect(kept.T1).toMatchObject({ assetId: after.T1!.assetId, inputHash: after.T1!.inputHash, status: 'RENDERED' });

    // ── A job with no fixes at all changes nothing: both segments keep theirs.
    const fifth = await frameRender(s);
    expect(fifth.result).toMatchObject({ rendered: [], skipped: CONNECTIVE });

    // ── A job that names fixes for a segment replaces them: an empty list clears T1's, and T1 is as it first was.
    const sixth = await frameRender(s, { fixes: { T1: [] } });
    expect(sixth.status, sixth.error ?? '').toBe('SUCCEEDED');
    expect(sixth.result).toMatchObject({ rendered: ['T1'], skipped: ['COLD_OPEN', 'INTRO', 'CONCLUSION'] });
    const cleared = await segmentsOf(s);
    expect(cleared.T1!.inputHash).toBe(done.T1!.inputHash);
    expect(cleared.INTRO).toMatchObject({ assetId: kept.INTRO!.assetId, inputHash: kept.INTRO!.inputHash });
    expect((s.renderer.specs[6]!.scenes[0]!.params as { backdrop: { image: string } }).backdrop.image).toBe(FRAME_PUBLIC.still('T1'));
  });

  it("a cold open whose format part has the TITLE_FLASH style is the title flash; without the style it is the teaser, as it was", { timeout: 120_000 }, async () => {
    const s = await setup();
    // ── The teaser first (no style): what a channel without the flash renders.
    const teaser = await frameRender(s);
    expect(teaser.status, teaser.error ?? '').toBe('SUCCEEDED');
    const before = await segmentsOf(s);
    const teaserSpec = s.renderer.specs[0]!;

    // ── The style on: only the cold open is rendered again, as the flash.
    await seedFlashCast(s);
    await setOpening(s, 'TITLE_FLASH');
    const run = await frameRender(s);
    expect(run.status, run.error ?? '').toBe('SUCCEEDED');
    expect(run.result).toMatchObject({ rendered: ['COLD_OPEN'], skipped: ['INTRO', 'T1', 'CONCLUSION'] });
    const spec = s.renderer.specs.at(-1)!;
    expect(spec.scenes.map((x) => x.template)).toEqual(['title-flash']);
    expect(spec.narrator).toBeUndefined();
    expect(spec.captions).toBeUndefined();
    const done = await segmentsOf(s);
    expect(done.COLD_OPEN).toMatchObject({ status: 'RENDERED', narrationOffsetMs: TITLE_FLASH_TIMING.leadMs });
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: done.COLD_OPEN!.assetId! } });
    const meta = FrameSegmentAssetMeta.parse(asset.metadata);
    // Its length is the flash's own (its read, then the tail): no dry-join shortening.
    expect(spec.durationMs).toBe(titleFlashMs(meta.narrationMs!).durationMs);
    // The words on screen are the words heard, each landing on its own time, in time order.
    const params = spec.scenes[0]!.params as RenderTitleFlashParams;
    expect(params.words.map((w) => w.text)).toEqual(meta.words.slice(0, 24).map((w) => shownWord(w.text)).filter(Boolean));
    for (const [i, w] of params.words.entries()) expect(w.atMs, w.text).toBeGreaterThanOrEqual(TITLE_FLASH_TIMING.leadMs + meta.words[i]!.startMs);
    // The people: one from each story in the running order, never the king (a real person shown with his name).
    // Each stands in the theme's first pose they have (the base drawing, `neutral`, last).
    const theme = TITLE_FLASH_THEMES[(asset.metadata as { report: { titleFlash: { theme: { key: TitleFlashThemeKey } } } }).report.titleFlash.theme.key];
    const standOf = (key: string, poses: string[]) => FLASH_PUBLIC.pose(key, theme.stand.find((p) => p === 'neutral' || poses.includes(p))!);
    expect(params.actors.map((x) => [x.stand, x.run])).toEqual([
      [standOf('trader', ['walk', 'cheer']), FLASH_PUBLIC.pose('trader', 'walk')],
      [standOf('minter', ['walk', 'shocked']), FLASH_PUBLIC.pose('minter', 'walk')],
    ]);
    expect(params.props.map((x) => x.sprite).sort()).toEqual([FLASH_PUBLIC.prop('coin-purse'), FLASH_PUBLIC.prop('crate')].sort());
    // The report: the version, the theme and why, the cast and why, the sounds placed and their levels.
    const report = (asset.metadata as { report: Record<string, unknown> }).report as {
      frameRenderVersion: string;
      scenes: { template: string }[];
      titleFlash: { theme: { key: string; reason: string }; characters: { key: string }[]; castNotes: string[]; sounds: { placed: { id: string }[]; generated: number; costUsd: number; missing: unknown[]; levels: { ok: boolean } | null } };
    };
    expect(report.frameRenderVersion).toBe(FRAME_RENDER_VERSION);
    expect(report.scenes.map((x) => x.template)).toEqual(['title-flash']);
    expect(report.titleFlash.characters.map((c) => c.key)).toEqual(['trader', 'minter']);
    expect(report.titleFlash.castNotes.join(' ')).toContain('king (a real person');
    expect(report.titleFlash.theme.reason).toBeTruthy();
    expect(report.titleFlash.sounds.missing).toEqual([]);
    expect(report.titleFlash.sounds.placed.length).toBeGreaterThanOrEqual(2);
    expect(report.titleFlash.sounds.generated).toBeLessThanOrEqual(3);
    expect(report.titleFlash.sounds.costUsd).toBe(0);
    expect(report.titleFlash.sounds.levels?.ok).toBe(true);
    // The stored file is what its spec asked for.
    const local = join(s.dir, 'flash.mp4');
    await fileStorage(s.providers.storage).getToFile(asset.storageKey, local);
    expect((await probeVideo(local, { width: TEST_SIZE.width, height: TEST_SIZE.height, durationMs: spec.durationMs })).check?.problems).toEqual([]);

    // ── Nothing changed: nothing is rendered again.
    const again = await frameRender(s);
    expect(again.result).toMatchObject({ rendered: [], skipped: CONNECTIVE });

    // ── The style off again: the cold open is the teaser, from the same inputs as before the flash, drawn the same.
    await setOpening(s, null);
    const back = await frameRender(s);
    expect(back.result).toMatchObject({ rendered: ['COLD_OPEN'], skipped: ['INTRO', 'T1', 'CONCLUSION'] });
    expect((await segmentsOf(s)).COLD_OPEN!.inputHash).toBe(before.COLD_OPEN!.inputHash);
    expect(s.renderer.specs.at(-1)).toEqual(teaserSpec);
  });

  it('a shutdown abandons only the part in hand: the job goes back to the queue, nothing failed, and the next worker carries on at that part and says so (KI-23)', { timeout: 120_000 }, async () => {
    const s = await setup();
    const project = await db.project.findUniqueOrThrow({ where: { id: s.frame.frameProjectId } });
    const job = await db.job.create({ data: { projectId: project.id, languageVersionId: s.frame.frameLanguageVersionId, type: 'EPISODE_FRAME_RENDER', phaseSeq: project.phaseSeq, maxAttempts: 1, input: { episodeId: s.frame.episodeId, orderVersion: s.frame.orderVersion } } });
    // A deploy stops the worker while it draws the link (T1, the third part): its render is cut off by the signal.
    let stopped: Promise<void> | null = null;
    const runner = (render = s.renderer.render) =>
      new JobRunner({
        db,
        queue: new PostgresJobQueue(db),
        projects: new ProjectService({ db }),
        providers: s.providers,
        handlers: { ...createMockStageHandlers(), EPISODE_FRAME_RENDER: createEpisodeFrameRenderStage({ narrationAudio: narrationFrom(s.narration.file), ...TEST_SIZE, render, workDir: s.dir }) },
        retryBaseDelayMs: 0,
        pollIntervalMs: 100,
      });
    const first = runner(async (spec, opts) => {
      if (spec.scenes.at(-1)!.id !== 'T1') return s.renderer.render(spec, opts);
      stopped = first.stop();
      return new Promise((_, reject) => {
        if (opts.signal?.aborted) reject(opts.signal.reason);
        opts.signal?.addEventListener('abort', () => reject(opts.signal!.reason), { once: true });
      });
    });
    first.start();
    for (let i = 0; i < 600 && !stopped; i++) await new Promise((r) => setTimeout(r, 100));
    expect(stopped).not.toBeNull();
    await stopped;

    // Handed back without using its attempt; the parts made are kept, the one in hand is not failed.
    const released = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(released).toMatchObject({ status: 'QUEUED', attempts: 0 });
    expect((released.checkpoint as { interrupted?: string }).interrupted).toMatch(/^\d{4}-/);
    const kept = await segmentsOf(s);
    expect([kept.COLD_OPEN!.status, kept.INTRO!.status, kept.T1!.status, kept.CONCLUSION!.status]).toEqual(['RENDERED', 'RENDERED', 'PLANNED', 'PLANNED']);
    expect(kept.T1!.error).toBeNull();

    // The next worker carries on at the link: the parts made are not drawn again, and it says where it resumed.
    const drawn = s.renderer.specs.length;
    await runner().drain();
    const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(done.status, done.error ?? '').toBe('SUCCEEDED');
    expect(done.attempts).toBe(1);
    expect(done.result).toMatchObject({ rendered: ['T1', 'CONCLUSION'], skipped: ['COLD_OPEN', 'INTRO'] });
    expect(s.renderer.specs.slice(drawn).map((x) => x.scenes.at(-1)!.id)).toEqual(['T1', 'CONCLUSION']);
    expect((done.checkpoint as { interrupted?: string }).interrupted).toBeUndefined();
    const resumed = await db.projectEvent.findMany({ where: { jobId: job.id, type: EVENT.EPISODE_FRAME_RESUMED } });
    expect(resumed.map((e) => [e.message, e.data])).toEqual([['Resumed at part 3 of 4 after a restart (2 already made)', { episodeId: s.frame.episodeId, orderVersion: 1, part: 3, parts: 4, kept: 2 }]]);
    expect(Object.values(await segmentsOf(s)).every((x) => x.status === 'RENDERED')).toBe(true);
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
