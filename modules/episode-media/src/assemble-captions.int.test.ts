import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SAY_WHAT_CAPTION_LOOK } from '@docengine/channel';
import { EpisodeCutManifest } from '@docengine/core';
import { fileStorage } from '@docengine/providers';
import { CAPTION_BURN_VERSION, probeVideo } from '@docengine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { createEpisodeAssembleStage, type EpisodeAssembleDeps } from './assemble.ts';
import { CutCaptionBurn, captionBurnKey } from './caption-burn.ts';
import { previewStoryCaptions } from './story-preview.ts';
import { TEST_TARGET, createCut, renderFrame, runFrameJob, seedEpisodeMedia, setFrameCaptionLook, type EpisodeMediaFixture } from './testing.ts';
import { runFfmpeg } from './tools.ts';

/**
 * The episode's burned-in captions (CAPS-1, SW-041) in EPISODE_ASSEMBLE, against a real database, ffmpeg with libass
 * and mock storage: a channel with a caption look has it burned over the whole cut once, before the mux; the sidecar
 * captions are what they were; an earlier cut lends its master only when it was burned the same.
 */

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

const stored = async (f: EpisodeMediaFixture, assetId: string) => new TextDecoder().decode(await f.providers.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).storageKey));

describe("EPISODE_ASSEMBLE and the channel's caption look (SW-041)", () => {
  it('burns the look over the whole cut once; the sidecars are unchanged; a donor lends its master only when burned the same', { timeout: 180_000 }, async () => {
    const f = await setup();
    // Before the look: no burn, as before CAPS-1.
    const v1 = await createCut(db, f);
    const first = await assembleJob(f, v1.id);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    const one = await db.episodeCut.findUniqueOrThrow({ where: { id: v1.id } });
    expect((one.manifest as { captionBurn?: unknown }).captionBurn).toBeNull();

    // The look on the frame project's guide version: the same segments make the same manifest, but another master.
    await setFrameCaptionLook(db, f.frame.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    const v2 = await createCut(db, f);
    expect(v2.manifestHash).toBe(v1.manifestHash);
    const second = await assembleJob(f, v2.id);
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    expect(second.result).not.toHaveProperty('reusedFrom');
    const two = await db.episodeCut.findUniqueOrThrow({ where: { id: v2.id } });
    expect(two.assetId).not.toBe(one.assetId);
    const burn = CutCaptionBurn.parse((two.manifest as { captionBurn?: unknown }).captionBurn);
    expect(burn).toMatchObject({ key: captionBurnKey(SAY_WHAT_CAPTION_LOOK, []), version: CAPTION_BURN_VERSION, skipRoles: [] });
    expect(burn.cues).toBeGreaterThan(0);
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

    // The look taken off: the unburned cut v1 is the donor again.
    await setFrameCaptionLook(db, f.frame.frameProjectId, null);
    const v4 = await createCut(db, f);
    const fourth = await assembleJob(f, v4.id);
    expect(fourth.result).toMatchObject({ written: true, reusedFrom: v1.id });
  });

  it("previews one story's render with its own captions burned in the look, its sound kept", { timeout: 120_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'story-preview-'));
    dirs.push(dir);
    const f = await seedEpisodeMedia(db, { dir });
    const s1 = f.renders.S1!;
    const storyProjectId = (await db.animationRender.findUniqueOrThrow({ where: { id: s1.renderId } })).projectId;
    // The story's channel has no look yet: nothing to draw.
    await expect(previewStoryCaptions(db, f.providers.storage, { storyProjectId, out: join(dir, 'none.mp4') })).rejects.toThrow(/Caption look/);
    await setFrameCaptionLook(db, f.frame.frameProjectId, SAY_WHAT_CAPTION_LOOK);
    const preview = await previewStoryCaptions(db, f.providers.storage, { storyProjectId, out: join(dir, 'preview', 'S1.mp4') });
    expect(preview).toMatchObject({ renderId: s1.renderId, assetId: s1.assetId, look: SAY_WHAT_CAPTION_LOOK, key: captionBurnKey(SAY_WHAT_CAPTION_LOOK, []) });
    expect(preview.cues).toBeGreaterThan(0);
    expect(['pinned', 'newest']).toContain(preview.lookFrom);
    expect(Math.abs(preview.durationMs - s1.durationMs)).toBeLessThanOrEqual(40);
    const probe = await probeVideo(preview.out, { width: TEST_TARGET.width, height: TEST_TARGET.height, durationMs: s1.durationMs });
    expect(probe.check?.problems).toEqual([]);
    expect(probe.hasAudio).toBe(true);
    // Another story project's render is not this one's.
    await expect(previewStoryCaptions(db, f.providers.storage, { storyProjectId, renderId: f.renders.S2!.renderId, out: join(dir, 'other.mp4') })).rejects.toThrow(/not found/);
  });
});
