import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SAY_WHAT_CAPTION_LOOK } from '@docengine/channel';
import { CAPTION_LOOK_CUE_STYLE, EpisodeCutManifest, EpisodeSettings } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { MockAIProvider, fileStorage, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { CAPTION_BURN_VERSION, episodeCues, probeVideo, type CaptionCue } from '@docengine/render';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { createEpisodeAssembleStage, segmentNarrationWords, type EpisodeAssembleDeps } from './assemble.ts';
import { CutCaptionBurn, burnKeyOf, captionBurnKey } from './caption-burn.ts';
import { createEpisodeQaStage } from './qa.ts';
import {
  findStoryCaptionPreview,
  previewStoryCaptions,
  storyCaptionPreviewAsset,
  storyCaptionPreviews,
  storyPreviewAssetId,
  storyPreviewKey,
} from './story-preview.ts';
import { TEST_TARGET, createCut, renderFrame, runFrameJob, seedEpisodeMedia, setFrameCaptionLook, type EpisodeMediaFixture } from './testing.ts';
import { runFfmpeg } from './tools.ts';
import { CAPTIONS_BRAND_RULE, EPISODE_QA_TASK } from './vision-review.ts';

/**
 * The episode's burned-in captions (CAPS-1, SW-041) in EPISODE_ASSEMBLE, against a real database, ffmpeg with libass
 * and mock storage: a channel with a caption look has it burned over the whole cut once, before the mux; the sidecar
 * captions are what they were; an earlier cut lends its master only when it was burned the same. EPISODE_QA passes the
 * burned cut (a scripted reviewer standing in for the QA model, told the captions are intended) and borrows no report
 * from the unburned cut of the same manifest.
 */

/** KI-988: what each burn was given, in order. The burn itself is the real one. */
type Burn = { cues: readonly CaptionCue[]; crf?: number; maxrateKbps?: number; threads?: number };
const burns = vi.hoisted(() => [] as Burn[]);
vi.mock('@docengine/render', async (original) => {
  const real = await original<typeof import('@docengine/render')>();
  const burnCaptions: typeof real.burnCaptions = (a) => {
    burns.push(a);
    return real.burnCaptions(a);
  };
  return { ...real, burnCaptions };
});

const db = useTestDatabase();
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function setup(): Promise<EpisodeMediaFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-captions-'));
  dirs.push(dir);
  const f = await seedEpisodeMedia(db, { dir });
  const framed = await renderFrame(db, f);
  if (framed.status !== 'SUCCEEDED') throw new Error(`The frame render failed: ${framed.error}`);
  return f;
}

const assembleJob = (f: EpisodeMediaFixture, cutId: string, deps: EpisodeAssembleDeps = {}) =>
  runFrameJob(db, f, 'EPISODE_ASSEMBLE', { episodeId: f.frame.episodeId, cutId }, { EPISODE_ASSEMBLE: createEpisodeAssembleStage({ workDir: join(f.dir, 'work'), target: TEST_TARGET, ...deps }) }, { maxAttempts: 1 });

/** One frame of a stored master at `atMs`, as raw RGB. */
async function frameOf(f: EpisodeMediaFixture, assetId: string, atMs: number, name: string): Promise<Buffer> {
  const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
  const dir = join(f.dir, 'check');
  await mkdir(dir, { recursive: true });
  const local = join(dir, `${name}.mp4`);
  await fileStorage(f.providers.storage).getToFile(asset.storageKey, local);
  const raw = join(dir, `${name}.rgb`);
  await runFfmpeg(['-hide_banner', '-v', 'error', '-y', '-ss', (atMs / 1000).toFixed(3), '-i', local, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
  return readFile(raw);
}

/** Pixels whose colour differs by more than `min` (sum of channels) between two frames, inside rows y0..y1 (shares of the height). */
function changed(a: Buffer, b: Buffer, y0: number, y1: number, min = 90): number {
  const { width, height } = TEST_TARGET;
  let n = 0;
  for (let y = Math.floor(y0 * height); y < Math.ceil(y1 * height); y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) > min) n++;
    }
  }
  return n;
}

/** The QA model's stand-in: no findings on any review call; the requests kept. */
class Reviewer extends MockAIProvider {
  readonly requests: ObjectGenerationRequest<unknown>[] = [];
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task !== EPISODE_QA_TASK) return super.generateObject(req);
    this.requests.push(req as ObjectGenerationRequest<unknown>);
    return new MockAIProvider({ [EPISODE_QA_TASK]: { findings: [] } }).generateObject(req);
  }
}

const qaJob = (f: EpisodeMediaFixture, cutId: string, reviewer: Reviewer) =>
  runFrameJob(db, { frame: f.frame, providers: { ...f.providers, ai: reviewer } }, 'EPISODE_QA', { episodeId: f.frame.episodeId, cutId }, { EPISODE_QA: createEpisodeQaStage({ qaModel: 'test-qa-model', workDir: join(f.dir, 'qa'), target: TEST_TARGET, frameWidth: 160 }) }, { maxAttempts: 1 });

/** The episode's settings and its parts' planned lengths fitted to the test's seconds-long cut (as qa.int.test.ts's fit does). */
async function fit(cutId: string) {
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId }, include: { episode: true } });
  const m = EpisodeCutManifest.parse(cut.manifest);
  const total = m.segments.reduce((n, s) => n + s.durationMs!, 0);
  const stories = m.segments.filter((s) => s.role === 'STORY').map((s) => s.durationMs!);
  const settings = EpisodeSettings.parse(cut.episode.settings);
  const next = EpisodeSettings.parse({
    ...settings,
    runtimeMinutes: { min: (total - 10_000) / 60_000, max: (total + 10_000) / 60_000 },
    format: { ...settings.format, totalMinutes: { min: 0.5, max: 60 }, stories: { ...settings.format.stories!, minutesEach: { min: Math.min(...stories) / 60_000, max: Math.max(...stories) / 60_000 } } },
  });
  await db.episode.update({ where: { id: cut.episodeId }, data: { settings: next as unknown as Prisma.InputJsonValue } });
  for (const s of m.segments.filter((x) => x.role !== 'STORY')) {
    const narrated = ((await db.mediaAsset.findUniqueOrThrow({ where: { id: s.assetId } })).metadata as { narrationMs: number }).narrationMs / 1000;
    await db.episodeSegment.updateMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion, segmentKey: s.key }, data: { plannedSec: { min: Math.floor(narrated) - 1, max: Math.ceil(narrated) + 1 } } });
  }
}

const reportOf = async (cutId: string) => {
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId } });
  return db.qaReport.findUniqueOrThrow({ where: { id: cut.qaReportId! } });
};

const textsOf = (cues: readonly CaptionCue[]) => cues.map((c) => c.words.map((w) => w.text).join(' '));
type Placed = Parameters<typeof segmentNarrationWords>[1] & { offsetMs?: number | null; durationMs?: number | null };
/** The captions of these parts: as the look cuts them (KI-988), and as they are cut without one. The two differ. */
async function captionsOf(parts: readonly Placed[]): Promise<string[]> {
  const spoken = [];
  for (const s of parts) {
    const narration = await segmentNarrationWords(db, s);
    spoken.push({ startMs: s.offsetMs ?? 0, durationMs: s.durationMs!, ...narration });
  }
  const cut = textsOf(episodeCues(spoken, CAPTION_LOOK_CUE_STYLE, { look: SAY_WHAT_CAPTION_LOOK }));
  expect(cut).not.toEqual(textsOf(episodeCues(spoken, CAPTION_LOOK_CUE_STYLE)));
  return cut;
}

const stored = async (f: EpisodeMediaFixture, assetId: string) => new TextDecoder().decode(await f.providers.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).storageKey));

describe("EPISODE_ASSEMBLE and the channel's caption look (SW-041)", () => {
  it('burns the look over the whole cut once; the sidecars are unchanged; a donor lends its master only when burned the same; a re-cut burns again', { timeout: 240_000 }, async () => {
    const f = await setup();
    // Before the look: no burn, as before CAPS-1.
    const v1 = await createCut(db, f);
    const first = await assembleJob(f, v1.id);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    const one = await db.episodeCut.findUniqueOrThrow({ where: { id: v1.id } });
    expect((one.manifest as { captionBurn?: unknown }).captionBurn).toBeNull();

    // The look on the frame project's guide version: the same segments make the same manifest, but another master.
    await setFrameCaptionLook(db, f.frame.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    // KI-988: a lighter copy of a story is stored to be watched. The episode is made from the render's own file still.
    const copy = await storyCaptionPreviewAsset(db, f.providers.storage, { renderId: f.renders.S1!.renderId, workDir: f.dir });
    const v2 = await createCut(db, f);
    expect(v2.manifestHash).toBe(v1.manifestHash);
    const used = EpisodeCutManifest.parse(v2.manifest).segments.map((s) => s.assetId);
    expect(used).toEqual(expect.arrayContaining([f.renders.S1!.assetId, f.renders.S2!.assetId]));
    expect(used).not.toContain(copy.assetId);
    const second = await assembleJob(f, v2.id);
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    expect(second.result).not.toHaveProperty('reusedFrom');
    const two = await db.episodeCut.findUniqueOrThrow({ where: { id: v2.id } });
    expect(two.assetId).not.toBe(one.assetId);
    const burn = CutCaptionBurn.parse((two.manifest as { captionBurn?: unknown }).captionBurn);
    expect(burn).toMatchObject({ key: captionBurnKey(SAY_WHAT_CAPTION_LOOK, []), version: CAPTION_BURN_VERSION, skipRoles: [] });
    // KI-988: the captions in the picture are the look's own cut of the cut's words.
    const inPicture = await captionsOf(EpisodeCutManifest.parse(two.manifest).segments);
    expect(textsOf(burns.at(-1)!.cues)).toEqual(inPicture);
    expect(burn.cues).toBe(inPicture.length);
    expect(burn.events).toBeGreaterThanOrEqual(burn.cues);

    // The master is the target stream and as long as before; the sidecars are the same files' words, byte for byte.
    const manifest = EpisodeCutManifest.parse(two.manifest);
    const check = join(f.dir, 'probe');
    await mkdir(check, { recursive: true });
    const local = join(check, 'master.mp4');
    await fileStorage(f.providers.storage).getToFile((await db.mediaAsset.findUniqueOrThrow({ where: { id: two.assetId! } })).storageKey, local);
    const probe = await probeVideo(local, { width: TEST_TARGET.width, height: TEST_TARGET.height, durationMs: one.durationMs! });
    expect(probe.check?.problems).toEqual([]);
    expect(Math.abs(two.durationMs! - one.durationMs!)).toBeLessThanOrEqual(40);
    expect(await stored(f, two.srtAssetId!)).toBe(await stored(f, one.srtAssetId!));
    expect(await stored(f, two.vttAssetId!)).toBe(await stored(f, one.vttAssetId!));

    // A frame where a story's narrator speaks: the captions' band differs from the unburned master's, the picture above it does not.
    const s1 = manifest.segments.find((s) => s.key === 'S1')!;
    const cue = (await stored(f, two.srtAssetId!)).split('\n\n').map((b) => b.split('\n')[1]!).find((t) => {
      const [h, m, rest] = t.split(' --> ')[0]!.split(':');
      const ms = (Number(h) * 3600 + Number(m) * 60) * 1000 + Number(rest!.replace(',', '.')) * 1000;
      return ms > s1.offsetMs! + 300 && ms < s1.offsetMs! + s1.durationMs! - 1000;
    })!;
    const [h, m, rest] = cue.split(' --> ')[0]!.split(':');
    const at = (Number(h) * 3600 + Number(m) * 60) * 1000 + Number(rest!.replace(',', '.')) * 1000 + 200;
    const plain = await frameOf(f, one.assetId!, at, 'plain');
    const burned = await frameOf(f, two.assetId!, at, 'burned');
    const { width, height } = TEST_TARGET;
    const band = changed(plain, burned, 0.7, 0.94);
    const above = changed(plain, burned, 0, 0.6);
    expect(band, `${band} pixels changed in the band at ${at} ms`).toBeGreaterThan(width * height * 0.01);
    expect(above, `${above} pixels changed above the band`).toBeLessThan(width * height * 0.002);

    // The same segments burned the same: cut v2 lends its master; nothing is encoded.
    const v3 = await createCut(db, f);
    const third = await assembleJob(f, v3.id);
    expect(third.status, third.error ?? '').toBe('SUCCEEDED');
    expect(third.result).toMatchObject({ written: true, reusedFrom: v2.id });
    expect((await db.episodeCut.findUniqueOrThrow({ where: { id: v3.id } })).assetId).toBe(two.assetId);

    // A re-cut (another manifest: here an assembly fix re-encoding S1) lends nothing and is burned afresh.
    const recut = await createCut(db, f, { reencode: ['S1'] });
    expect(recut.manifestHash).not.toBe(v2.manifestHash);
    const fifth = await assembleJob(f, recut.id);
    expect(fifth.status, fifth.error ?? '').toBe('SUCCEEDED');
    expect(fifth.result).not.toHaveProperty('reusedFrom');
    const re = await db.episodeCut.findUniqueOrThrow({ where: { id: recut.id } });
    expect(re.assetId).not.toBe(two.assetId);
    expect(burnKeyOf(re.manifest)).toBe(burn.key);

    // The look taken off: the unburned cut v1 is the donor again.
    await setFrameCaptionLook(db, f.frame.frameProjectId, null);
    const v4 = await createCut(db, f);
    const fourth = await assembleJob(f, v4.id);
    expect(fourth.result).toMatchObject({ written: true, reusedFrom: v1.id });
  });

  it("previews one story's render with its own captions burned in the look, its sound kept, as a file or a stored asset made once", { timeout: 180_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'story-preview-'));
    dirs.push(dir);
    const f = await seedEpisodeMedia(db, { dir });
    const s1 = f.renders.S1!;
    const storyProjectId = (await db.animationRender.findUniqueOrThrow({ where: { id: s1.renderId } })).projectId;
    // Both stories' renders, as the episode page asks for them: no look yet, so no preview is stored or missing.
    const finished = await Promise.all(
      [s1, f.renders.S2!].map(async (r) => ({ renderId: r.renderId, projectId: (await db.animationRender.findUniqueOrThrow({ where: { id: r.renderId } })).projectId })),
    );
    expect(await storyCaptionPreviews(db, finished)).toEqual({ stored: new Map(), missing: [] });
    // The story's channel has no look yet: nothing to draw.
    await expect(previewStoryCaptions(db, f.providers.storage, { storyProjectId, out: join(dir, 'none.mp4') })).rejects.toThrow(/Caption look/);
    await setFrameCaptionLook(db, f.frame.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    const preview = await previewStoryCaptions(db, f.providers.storage, { storyProjectId, out: join(dir, 'preview', 'S1.mp4') });
    expect(preview).toMatchObject({ renderId: s1.renderId, assetId: s1.assetId, look: SAY_WHAT_CAPTION_LOOK, key: storyPreviewKey(SAY_WHAT_CAPTION_LOOK) });
    // KI-988: cut as the episode's own captions are, and encoded as its key says it is, with four threads.
    const inPicture = await captionsOf([{ key: 'S1', role: 'STORY', assetId: s1.assetId, durationMs: s1.durationMs }]);
    expect(textsOf(burns.at(-1)!.cues)).toEqual(inPicture);
    expect(preview.cues).toBe(inPicture.length);
    expect(burns.at(-1)).toMatchObject({ crf: 23, maxrateKbps: 8_000, threads: 4 });
    expect(['pinned', 'newest']).toContain(preview.lookFrom);
    expect(Math.abs(preview.durationMs - s1.durationMs)).toBeLessThanOrEqual(40);
    const probe = await probeVideo(preview.out, { width: TEST_TARGET.width, height: TEST_TARGET.height, durationMs: s1.durationMs });
    expect(probe.check?.problems).toEqual([]);
    expect(probe.hasAudio).toBe(true);
    // Another story project's render is not this one's.
    await expect(previewStoryCaptions(db, f.providers.storage, { storyProjectId, renderId: f.renders.S2!.renderId, out: join(dir, 'other.mp4') })).rejects.toThrow(/not found/);

    // Stored, on demand: the first call burns and stores one asset of the story project; a later one (by the render's id alone) returns it.
    expect(await findStoryCaptionPreview(db, { renderId: s1.renderId })).toBeNull();
    expect(await storyCaptionPreviews(db, finished)).toEqual({ stored: new Map(), missing: finished });
    const asset = await storyCaptionPreviewAsset(db, f.providers.storage, { storyProjectId, workDir: dir });
    expect(asset).toMatchObject({ assetId: storyPreviewAssetId(s1.renderId, preview.key), renderId: s1.renderId, sourceAssetId: s1.assetId, key: preview.key, reused: false });
    expect(asset.ms).toBeGreaterThan(0);
    const row = await db.mediaAsset.findUniqueOrThrow({ where: { id: asset.assetId } });
    expect(row).toMatchObject({ projectId: storyProjectId, kind: 'RENDER', mimeType: 'video/mp4', provider: 'story-caption-preview', width: TEST_TARGET.width, height: TEST_TARGET.height });
    expect(row.metadata).toMatchObject({ role: 'story-caption-preview', renderId: s1.renderId, sourceAssetId: s1.assetId, captionBurn: { key: preview.key, version: CAPTION_BURN_VERSION, cues: preview.cues } });
    const local = join(dir, 'stored.mp4');
    await fileStorage(f.providers.storage).getToFile(row.storageKey, local);
    const kept = await probeVideo(local, { width: TEST_TARGET.width, height: TEST_TARGET.height, durationMs: s1.durationMs });
    expect(kept.check?.problems).toEqual([]);
    expect(kept.hasAudio).toBe(true);
    const again = await storyCaptionPreviewAsset(db, f.providers.storage, { renderId: s1.renderId, workDir: dir });
    expect(again).toMatchObject({ assetId: asset.assetId, reused: true, durationMs: asset.durationMs, ms: asset.ms });
    expect(await db.mediaAsset.count({ where: { provider: 'story-caption-preview' } })).toBe(1);
    // Found without burning (what a page can play at once).
    expect(await findStoryCaptionPreview(db, { renderId: s1.renderId })).toMatchObject({ assetId: asset.assetId, reused: true });
    expect(await storyCaptionPreviews(db, finished)).toEqual({
      stored: new Map([[s1.renderId, { assetId: asset.assetId, isMock: row.isMock }]]),
      missing: finished.slice(1),
    });
  });

  it('EPISODE_QA passes the burned cut, its reviewer told the captions are intended, and borrows no report from the unburned cut', { timeout: 240_000 }, async () => {
    const f = await setup();
    const reviewer = new Reviewer();
    // The unburned cut v1, checked and reviewed: no caption rule.
    const v1 = await createCut(db, f);
    expect((await assembleJob(f, v1.id)).status).toBe('SUCCEEDED');
    await fit(v1.id);
    const first = await qaJob(f, v1.id, reviewer);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    expect(await reportOf(v1.id)).toMatchObject({ hasBlockingErrors: false, overallScore: 100 });
    expect(reviewer.requests).toHaveLength(1);
    expect(reviewer.requests[0]!.system).not.toContain(CAPTIONS_BRAND_RULE);

    // The burned cut v2, the same manifest: checked and reviewed afresh (v1's report is of another picture), and clean.
    await setFrameCaptionLook(db, f.frame.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    const v2 = await createCut(db, f);
    expect(v2.manifestHash).toBe(v1.manifestHash);
    expect((await assembleJob(f, v2.id)).status).toBe('SUCCEEDED');
    await fit(v2.id);
    const second = await qaJob(f, v2.id, reviewer);
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    expect(second.result).not.toHaveProperty('reused');
    const report = await reportOf(v2.id);
    const doc = report.findings as { categoryScores: Record<string, number>; blockingErrors: unknown[]; warnings: unknown[]; copiedFrom?: unknown };
    expect(report).toMatchObject({ hasBlockingErrors: false, overallScore: 100 });
    expect(doc).toMatchObject({ blockingErrors: [], warnings: [] });
    expect(doc.copiedFrom).toBeUndefined();
    expect(doc.categoryScores).toMatchObject({ SUBTITLE_ALIGNMENT: 100, VISUAL_QUALITY: 100, TECHNICAL_RENDER: 100 });
    expect(reviewer.requests).toHaveLength(2);
    expect(reviewer.requests[1]!.system).toContain(CAPTIONS_BRAND_RULE);
  });
});
