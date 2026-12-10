import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SAY_WHAT_CAPTION_LOOK } from '@docengine/channel';
import { EpisodeCutManifest, EpisodeSettings } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { MockAIProvider, fileStorage, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { probeVideo } from '@docengine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { createEpisodeAssembleStage } from './assemble.ts';
import { CutCaptionBurn } from './caption-burn.ts';
import { CutMaster, UHD_MASTER_CRF, UHD_MAX_KBPS, UHD_MIN_KBPS, WATCH_CRF, WATCH_MAX_KBPS, cutWatchOf, masterSizeOf } from './master.ts';
import { createEpisodeQaStage } from './qa.ts';
import { TEST_TARGET, createCut, renderFrame, runFrameJob, seedEpisodeMedia, setFrameCaptionLook, setFrameResolution, type EpisodeMediaFixture } from './testing.ts';
import { runFfmpeg } from './tools.ts';
import { EPISODE_QA_TASK } from './vision-review.ts';

/**
 * The finished episode in 4K (SW-055: the channel's publishing.resolution), in EPISODE_ASSEMBLE and EPISODE_QA against a
 * real database, ffmpeg with libass and mock storage. A channel at 2160p has its cut mastered at twice the segments'
 * size each way (the test's 320×180 segments make a 640×360 master, as production's 1920×1080 make 3840×2160): the
 * joined picture upscaled once, the captions drawn at the master's size in the same place, at its own quality and
 * under its rate cap. An earlier cut lends its master, or its QA report, only when made at the same resolution; QA holds
 * the master to the size its cut records.
 */

const db = useTestDatabase();
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const W = TEST_TARGET.width;
const H = TEST_TARGET.height;

async function setup(): Promise<EpisodeMediaFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-master-'));
  dirs.push(dir);
  const f = await seedEpisodeMedia(db, { dir });
  const framed = await renderFrame(db, f);
  if (framed.status !== 'SUCCEEDED') throw new Error(`The frame render failed: ${framed.error}`);
  return f;
}

const assembleJob = (f: EpisodeMediaFixture, cutId: string) =>
  runFrameJob(db, f, 'EPISODE_ASSEMBLE', { episodeId: f.frame.episodeId, cutId }, { EPISODE_ASSEMBLE: createEpisodeAssembleStage({ workDir: join(f.dir, 'work'), target: TEST_TARGET }) }, { maxAttempts: 1 });

/** The QA model's stand-in: no findings on any review call. */
class Reviewer extends MockAIProvider {
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task !== EPISODE_QA_TASK) return super.generateObject(req);
    return new MockAIProvider({ [EPISODE_QA_TASK]: { findings: [] } }).generateObject(req);
  }
}

const qaJob = (f: EpisodeMediaFixture, cutId: string) =>
  runFrameJob(db, { frame: f.frame, providers: { ...f.providers, ai: new Reviewer() } }, 'EPISODE_QA', { episodeId: f.frame.episodeId, cutId }, { EPISODE_QA: createEpisodeQaStage({ qaModel: 'test-qa-model', workDir: join(f.dir, 'qa'), target: TEST_TARGET, frameWidth: 160 }) }, { maxAttempts: 1 });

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

/** A stored master, fetched to a local file. */
async function local(f: EpisodeMediaFixture, assetId: string, name: string): Promise<string> {
  const dir = join(f.dir, 'check');
  await mkdir(dir, { recursive: true });
  const file = join(dir, `${name}.mp4`);
  await fileStorage(f.providers.storage).getToFile((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).storageKey, file);
  return file;
}

/**
 * One frame of a local video at `atMs` as raw RGB, at `size` (scaled with area averaging when it is not the video's),
 * read as BT.709 whatever the file is tagged (the test's footage is untagged; an encode tags it BT.709, as a render is).
 */
async function frameAt(file: string, atMs: number, size: { width: number; height: number }, name: string): Promise<Buffer> {
  const raw = join(file, '..', `${name}.rgb`);
  await runFfmpeg(['-hide_banner', '-v', 'error', '-y', '-ss', (atMs / 1000).toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${size.width}:${size.height}:flags=area:in_color_matrix=bt709:in_range=tv`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
  return readFile(raw);
}

/** The mean absolute difference per channel between two frames of the same size, inside rows y0..y1 (shares of the height). */
function meanDiff(a: Buffer, b: Buffer, y0 = 0, y1 = 1): number {
  const start = Math.floor(y0 * H) * W * 3;
  const end = Math.ceil(y1 * H) * W * 3;
  let sum = 0;
  for (let i = start; i < end; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / (end - start);
}

/** The band's pixels (rows 0.7–0.94 of the height) where a burned frame differs strongly from the unburned one: its captions. */
function captionMask(burned: Buffer, plain: Buffer): boolean[] {
  const out: boolean[] = [];
  for (let y = Math.floor(0.7 * H); y < Math.ceil(0.94 * H); y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      out.push(Math.abs(burned[i]! - plain[i]!) + Math.abs(burned[i + 1]! - plain[i + 1]!) + Math.abs(burned[i + 2]! - plain[i + 2]!) > 150);
    }
  }
  return out;
}

describe("EPISODE_ASSEMBLE at the channel's resolution (SW-055)", () => {
  it('masters a 2160p channel at twice the size, burned or not; a donor lends only at the same resolution; QA holds the master to its own size', { timeout: 300_000 }, async () => {
    const f = await setup();

    // v1: no setting, no look: a master at the segments' size, as every master was; its manifest says so.
    const v1 = await createCut(db, f);
    const first = await assembleJob(f, v1.id);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    const one = await db.episodeCut.findUniqueOrThrow({ where: { id: v1.id } });
    expect(CutMaster.parse((one.manifest as { master?: unknown }).master)).toEqual({ resolution: '1080p', width: W, height: H, scale: 1 });
    expect(masterSizeOf(one.manifest)).toEqual({ width: W, height: H });
    // A master at the segments' size is its own copy to watch (KI-751): none is made.
    expect(cutWatchOf(one.manifest)).toBeNull();
    expect(first.result).toMatchObject({ watch: false });

    // v2: the guide at 2160p, still no look: the same manifest, made again (v1 is another master), upscaled alone.
    await setFrameResolution(db, f.frame.frameProjectId, '2160p');
    const v2 = await createCut(db, f);
    expect(v2.manifestHash).toBe(v1.manifestHash);
    const second = await assembleJob(f, v2.id);
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    expect(second.result).not.toHaveProperty('reusedFrom');
    const two = await db.episodeCut.findUniqueOrThrow({ where: { id: v2.id } });
    const m2 = CutMaster.parse((two.manifest as { master?: unknown }).master);
    expect(m2).toMatchObject({ resolution: '2160p', width: 2 * W, height: 2 * H, scale: 2, crf: UHD_MASTER_CRF });
    expect(m2.maxrateKbps).toBeGreaterThanOrEqual(UHD_MIN_KBPS);
    expect(m2.maxrateKbps).toBeLessThanOrEqual(UHD_MAX_KBPS);
    expect((two.manifest as { target?: { video?: { width?: number } } }).target?.video?.width).toBe(W);
    const file2 = await local(f, two.assetId!, 'v2');
    const probe2 = await probeVideo(file2, { width: 2 * W, height: 2 * H, durationMs: one.durationMs! });
    expect(probe2.check?.problems).toEqual([]);
    expect(probe2.hasAudio).toBe(true);
    expect(Math.abs(two.durationMs! - one.durationMs!)).toBeLessThanOrEqual(40);
    // The same picture, only larger: brought back to the segments' size it is v1's, within the encoders' noise.
    const at = Math.round(one.durationMs! / 2);
    const file1 = await local(f, one.assetId!, 'v1');
    const d12 = meanDiff(await frameAt(file1, at, { width: W, height: H }, 'v1'), await frameAt(file2, at, { width: W, height: H }, 'v2'));
    expect(d12, `mean difference ${d12.toFixed(2)}`).toBeLessThan(4);
    // Its copy to watch on a phone (KI-751): the master brought back to the segments' size, with its sound, its own file
    // of the frame project, recorded on the manifest; the same picture as the master, within the encoders' noise.
    expect(second.result).toMatchObject({ watch: true });
    const w2 = cutWatchOf(two.manifest);
    expect(w2).toMatchObject({ width: W, height: H, crf: WATCH_CRF, maxrateKbps: WATCH_MAX_KBPS });
    const copy2 = await db.mediaAsset.findUniqueOrThrow({ where: { id: w2!.assetId } });
    expect(copy2).toMatchObject({ kind: 'RENDER', mimeType: 'video/mp4', projectId: f.frame.frameProjectId, width: W, height: H });
    expect(copy2.metadata).toMatchObject({ role: 'episode-watch', masterAssetId: two.assetId, cutId: v2.id });
    expect(copy2.id).not.toBe(two.assetId);
    const watch2 = await local(f, copy2.id, 'v2-watch');
    const probeW2 = await probeVideo(watch2, { width: W, height: H, durationMs: one.durationMs! });
    expect(probeW2.check?.problems).toEqual([]);
    expect(probeW2.hasAudio).toBe(true);
    const dW2 = meanDiff(await frameAt(file2, at, { width: W, height: H }, 'v2-at'), await frameAt(watch2, at, { width: W, height: H }, 'v2-watch'));
    expect(dW2, `the copy differs from its master by ${dW2.toFixed(2)}`).toBeLessThan(4);

    // v3: the look on as well: burned at the master's size, in the same place as at the segments' size; not v2's master.
    await setFrameCaptionLook(db, f.frame.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    const v3 = await createCut(db, f);
    const third = await assembleJob(f, v3.id);
    expect(third.status, third.error ?? '').toBe('SUCCEEDED');
    expect(third.result).not.toHaveProperty('reusedFrom');
    const three = await db.episodeCut.findUniqueOrThrow({ where: { id: v3.id } });
    expect(CutMaster.parse((three.manifest as { master?: unknown }).master)).toMatchObject({ resolution: '2160p', width: 2 * W, height: 2 * H, scale: 2 });
    const burn = CutCaptionBurn.parse((three.manifest as { captionBurn?: unknown }).captionBurn);
    expect(burn.cues).toBeGreaterThan(0);
    const file3 = await local(f, three.assetId!, 'v3');
    expect((await probeVideo(file3, { width: 2 * W, height: 2 * H, durationMs: one.durationMs! })).check?.problems).toEqual([]);
    // Its copy to watch carries the captions as burned at 2160p: the same picture as the master, band included.
    const w3 = cutWatchOf(three.manifest);
    expect(w3).toMatchObject({ width: W, height: H });
    const watch3 = await local(f, w3!.assetId, 'v3-watch');
    const s1w = EpisodeCutManifest.parse(three.manifest).segments.find((s) => s.key === 'S1')!;
    const midW = s1w.offsetMs! + Math.round(s1w.durationMs! / 2);
    const dW3 = meanDiff(await frameAt(file3, midW, { width: W, height: H }, 'v3-at'), await frameAt(watch3, midW, { width: W, height: H }, 'v3-watch'));
    expect(dW3, `the burned copy differs from its master by ${dW3.toFixed(2)}`).toBeLessThan(4);
    // The 1080p burn of the same cut, for the captions' place and size: the guide back at 1080p, then at 2160p again.
    await setFrameResolution(db, f.frame.frameProjectId, null);
    const v4 = await createCut(db, f);
    expect((await assembleJob(f, v4.id)).status).toBe('SUCCEEDED');
    const four = await db.episodeCut.findUniqueOrThrow({ where: { id: v4.id } });
    expect(masterSizeOf(four.manifest)).toEqual({ width: W, height: H });
    expect(cutWatchOf(four.manifest)).toBeNull();
    const s1 = EpisodeCutManifest.parse(three.manifest).segments.find((s) => s.key === 'S1')!;
    const mid = s1.offsetMs! + Math.round(s1.durationMs! / 2);
    const small = await frameAt(await local(f, four.assetId!, 'v4'), mid, { width: W, height: H }, 'v4');
    const large = await frameAt(file3, mid, { width: W, height: H }, 'v3');
    const plain = await frameAt(file2, mid, { width: W, height: H }, 'v2-mid');
    // The captions: where each burn differs from the unburned picture in the band, the same pixels (the same lines, the
    // same size, in the same place), and enough of them to be the captions at all; above the band the burns agree.
    const small1 = captionMask(small, plain);
    const large1 = captionMask(large, plain);
    const both = small1.filter((x, i) => x && large1[i]).length;
    const either = small1.filter((x, i) => x || large1[i]).length;
    const bandPixels = small1.length;
    expect(both, `${both} caption pixels in both burns`).toBeGreaterThan(bandPixels * 0.03);
    expect(both / either, `the burns' captions overlap ${((100 * both) / either).toFixed(0)}%`).toBeGreaterThan(0.8);
    const above = meanDiff(small, large, 0, 0.6);
    expect(above, `above the band the burns differ by ${above.toFixed(2)}`).toBeLessThan(4);

    // v5: at 2160p with the look again: v3 lends its master; nothing is encoded.
    await setFrameResolution(db, f.frame.frameProjectId, '2160p');
    const v5 = await createCut(db, f);
    const fifth = await assembleJob(f, v5.id);
    expect(fifth.result).toMatchObject({ written: true, reusedFrom: v3.id });
    // …and its copy to watch with it.
    expect(cutWatchOf((await db.episodeCut.findUniqueOrThrow({ where: { id: v5.id } })).manifest)).toEqual(cutWatchOf(three.manifest));

    // QA: the 1080p burned cut v4, then the 2160p cut v3 of the same manifest: v3 is checked afresh (v4's report is of
    // another master) and its master is held to its own size: no stream finding.
    await fit(v4.id);
    const qa4 = await qaJob(f, v4.id);
    expect(qa4.status, qa4.error ?? '').toBe('SUCCEEDED');
    await fit(v3.id);
    const qa3 = await qaJob(f, v3.id);
    expect(qa3.status, qa3.error ?? '').toBe('SUCCEEDED');
    expect(qa3.result).not.toHaveProperty('reused');
    const report = await db.qaReport.findUniqueOrThrow({ where: { id: (await db.episodeCut.findUniqueOrThrow({ where: { id: v3.id } })).qaReportId! } });
    const doc = report.findings as { blockingErrors: { check?: string }[]; copiedFrom?: unknown };
    expect(doc.copiedFrom).toBeUndefined();
    expect(doc.blockingErrors.filter((e) => e.check === 'stream')).toEqual([]);
    expect(report.hasBlockingErrors).toBe(false);

    // v6: an upscaled master without a copy to watch (made before KI-751, or its copy failed) lends nothing: the cut is
    // made afresh, with its copy.
    for (const id of [v3.id, v5.id]) {
      const m = { ...((await db.episodeCut.findUniqueOrThrow({ where: { id } })).manifest as Record<string, unknown>) };
      delete m.watch;
      await db.episodeCut.update({ where: { id }, data: { manifest: m as Prisma.InputJsonValue } });
    }
    const v6 = await createCut(db, f);
    const sixth = await assembleJob(f, v6.id);
    expect(sixth.status, sixth.error ?? '').toBe('SUCCEEDED');
    expect(sixth.result).not.toHaveProperty('reusedFrom');
    expect(sixth.result).toMatchObject({ watch: true });
    expect(cutWatchOf((await db.episodeCut.findUniqueOrThrow({ where: { id: v6.id } })).manifest)).toMatchObject({ width: W, height: H });
  });
});
