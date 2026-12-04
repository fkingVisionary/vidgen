import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EpisodeChapter, EpisodeCutManifest, EpisodeLoudness } from '@docengine/core';
import { fileStorage } from '@docengine/providers';
import { probeVideo } from '@docengine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { CutAssemblyRecord, EPISODE_ASSEMBLER_VERSION, createEpisodeAssembleStage, cutJobPrefix, cutManifestHash, type AssembleStep, type EpisodeAssembleDeps } from './assemble.ts';
import { TEST_TARGET, createCut, renderFrame, runFrameJob, seedEpisodeMedia, type EpisodeMediaFixture } from './testing.ts';

/**
 * EPISODE_ASSEMBLE against a real database and ffmpeg, on mock storage: an
 * episode whose stories are rendered (testing.ts) and whose connective
 * segments were rendered by EPISODE_FRAME_RENDER with the scripted renderer,
 * joined at the test size.
 */

const db = useTestDatabase();
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

/** An episode with every segment of its order rendered. */
async function setup(): Promise<EpisodeMediaFixture> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-assemble-'));
  dirs.push(dir);
  const f = await seedEpisodeMedia(db, { dir });
  const framed = await renderFrame(db, f);
  if (framed.status !== 'SUCCEEDED') throw new Error(`The frame render failed: ${framed.error}`);
  return f;
}

const assembleJob = (f: EpisodeMediaFixture, cutId: string, deps: EpisodeAssembleDeps = {}, maxAttempts = 1) =>
  runFrameJob(db, f, 'EPISODE_ASSEMBLE', { episodeId: f.frame.episodeId, cutId }, { EPISODE_ASSEMBLE: createEpisodeAssembleStage({ workDir: join(f.dir, 'work'), target: TEST_TARGET, ...deps }) }, { maxAttempts });

const episodeAssets = () => db.mediaAsset.count({ where: { kind: { in: ['RENDER', 'SUBTITLE'] } } });

describe('EPISODE_ASSEMBLE (mock storage, real database and ffmpeg)', () => {
  it('assembles a cut from scratch, and a crash mid-job costs one clean re-run with nothing uploaded before the end', { timeout: 90_000 }, async () => {
    const f = await setup();
    const cut = await createCut(db, f);
    const workDir = join(f.dir, 'work');
    const steps: string[] = [];
    let leftover: boolean | null = null;
    const job = await assembleJob(
      f,
      cut.id,
      {
        onStep: async (step: AssembleStep, ctx) => {
          steps.push(`${ctx.job.attempts}:${step}`);
          const dir = join(workDir, cut.id, ctx.job.id);
          if (ctx.job.attempts === 1 && step === 'joined') {
            await writeFile(join(dir, 'left-by-the-crash'), 'x');
            throw new Error('The worker died mid-job (test)');
          }
          if (ctx.job.attempts === 2 && step === 'fetched') leftover = existsSync(join(dir, 'left-by-the-crash'));
        },
      },
      2,
    );
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(job.attempts).toBe(2);
    expect(steps).toEqual(['1:fetched', '1:normalised', '1:joined', ...['fetched', 'normalised', 'joined', 'mastered', 'muxed', 'captioned', 'uploaded'].map((s) => `2:${s}`)]);
    // The re-run started from an empty work directory, and the work directory is gone at the end.
    expect(leftover).toBe(false);
    expect(existsSync(join(workDir, cut.id, job.id))).toBe(false);
    // Nothing of the crashed attempt reached storage; the re-run's files are under its own job's prefix.
    const prefix = cutJobPrefix({ episodeId: f.frame.episodeId, cutId: cut.id, jobId: job.id });
    expect(await f.providers.storage.list(`${prefix}a1/`)).toEqual([]);
    expect((await f.providers.storage.list(`${prefix}a2/`)).map((o) => o.key.slice(prefix.length)).sort()).toEqual(['a2/captions.srt', 'a2/captions.vtt', 'a2/master.mp4']);

    // The cut is READY with its master, captions, chapters and loudness.
    const ready = await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } });
    expect(ready).toMatchObject({ status: 'READY', assembleJobId: job.id });
    const manifest = EpisodeCutManifest.parse(ready.manifest);
    expect(cutManifestHash(manifest)).toBe(ready.manifestHash);
    expect(manifest.assemblerVersion).toBe(EPISODE_ASSEMBLER_VERSION);
    expect(manifest.segments.map((s) => s.key)).toEqual(f.frame.order);
    // Every segment is already the target stream: each is stream-copied (none needs a re-encode).
    const why = CutAssemblyRecord.parse((ready.manifest as { assembly?: unknown }).assembly).segments.filter((s) => s.reasons.length);
    expect(why).toEqual([]);
    expect(manifest.segments.every((s) => s.video === 'copy')).toBe(true);
    let at = 0;
    for (const s of manifest.segments) {
      expect(s.offsetMs, s.key).toBe(at);
      at += s.durationMs!;
    }
    expect(ready.durationMs).toBeGreaterThanOrEqual(at - 40);
    expect(ready.durationMs).toBeLessThanOrEqual(at + 40);
    const record = CutAssemblyRecord.parse((ready.manifest as { assembly?: unknown }).assembly);
    expect(record.jobId).toBe(job.id);
    expect(record.segments.map((s) => s.key)).toEqual(f.frame.order);
    expect(record.segments.find((s) => s.key === 'S1')!.words).toBe(f.renders.S1!.words);

    const loudness = EpisodeLoudness.parse(ready.loudness);
    expect(Math.abs(loudness.integratedLufs + 14)).toBeLessThanOrEqual(1);
    expect(loudness.truePeakDb).toBeLessThanOrEqual(-0.5);

    const chapters = EpisodeChapter.array().parse(ready.chapters);
    const t1 = manifest.segments.find((s) => s.key === 'T1')!;
    expect(chapters).toEqual([
      { startMs: 0, title: 'Cold open', segmentKey: 'COLD_OPEN' },
      { startMs: manifest.segments[1]!.offsetMs, title: 'Introduction', segmentKey: 'INTRO' },
      { startMs: manifest.segments[2]!.offsetMs, title: f.frame.stories[0]!.story.title, segmentKey: 'S1' },
      // A story's chapter starts at the transition before it.
      { startMs: t1.offsetMs, title: f.frame.stories[1]!.story.title, segmentKey: 'S2' },
      { startMs: manifest.segments.at(-1)!.offsetMs, title: 'Conclusion', segmentKey: 'CONCLUSION' },
    ]);

    // The master is the target stream, as long as its segments, with sound.
    const assets = await db.mediaAsset.findMany({ where: { id: { in: [ready.assetId!, ready.srtAssetId!, ready.vttAssetId!] } } });
    expect(assets.map((a) => a.kind).sort()).toEqual(['RENDER', 'SUBTITLE', 'SUBTITLE']);
    const master = assets.find((a) => a.kind === 'RENDER')!;
    expect(master).toMatchObject({ projectId: f.frame.frameProjectId, mimeType: 'video/mp4', durationMs: ready.durationMs });
    const local = join(f.dir, 'check', 'master.mp4');
    await mkdir(join(f.dir, 'check'), { recursive: true });
    await fileStorage(f.providers.storage).getToFile(master.storageKey, local);
    const probe = await probeVideo(local, { width: TEST_TARGET.width, height: TEST_TARGET.height, durationMs: at });
    expect(probe.check?.problems).toEqual([]);
    expect(probe).toMatchObject({ videoCodec: 'h264', pixFmt: 'yuv420p', fps: 30, audioCodec: 'aac', sampleRate: 48_000 });

    // The captions: sidecar files only, every narrated word, each segment's words after its narration offset.
    const srt = await f.providers.storage.get(assets.find((a) => a.metadata && (a.metadata as { format?: string }).format === 'srt')!.storageKey);
    const vtt = await f.providers.storage.get(assets.find((a) => a.metadata && (a.metadata as { format?: string }).format === 'vtt')!.storageKey);
    const srtText = new TextDecoder().decode(srt);
    expect(srtText.startsWith('1\n00:00:00,')).toBe(true);
    expect(new TextDecoder().decode(vtt).startsWith('WEBVTT\n')).toBe(true);
    const cueWords = srtText
      .split('\n\n')
      .map((b) => b.split('\n').slice(2).join(' '))
      .join(' ')
      .split(/\s+/)
      .filter(Boolean).length;
    const narrated = record.segments.reduce((n, s) => n + s.words, 0);
    expect(cueWords).toBe(narrated);
    const first = srtText.split('\n')[1]!;
    expect(first.slice(0, 12) >= '00:00:00,400').toBe(true);
  });

  it("a stale job's final write changes nothing, and the cut's own job then writes it", { timeout: 90_000 }, async () => {
    const f = await setup();
    const cut = await createCut(db, f);
    const before = await episodeAssets();
    const project = await db.project.findUniqueOrThrow({ where: { id: f.frame.frameProjectId } });
    let owner: string | null = null;
    const stale = await assembleJob(f, cut.id, {
      onStep: async (step, ctx) => {
        if (step !== 'uploaded' || owner) return;
        // While this job uploads, the cut is handed to another job (this one's lock was lost, the Director ensured a new one).
        const next = await db.job.create({ data: { projectId: project.id, languageVersionId: f.frame.frameLanguageVersionId, type: 'EPISODE_ASSEMBLE', phaseSeq: project.phaseSeq, maxAttempts: 1, input: { episodeId: f.frame.episodeId, cutId: cut.id } } });
        owner = next.id;
        await db.episodeCut.update({ where: { id: cut.id }, data: { assembleJobId: next.id } });
        expect(ctx.job.id).not.toBe(next.id);
      },
    });
    // The stale job finished without writing: the cut is unchanged and no asset row points at its uploads (orphans under its own prefix).
    expect(stale.status, stale.error ?? '').toBe('SUCCEEDED');
    expect(stale.result).toMatchObject({ written: false });
    expect(owner).not.toBeNull();
    const stalePrefix = cutJobPrefix({ episodeId: f.frame.episodeId, cutId: cut.id, jobId: stale.id });
    const orphans = await f.providers.storage.list(stalePrefix);
    expect(orphans).toHaveLength(3);
    expect(await db.mediaAsset.count({ where: { storageKey: { in: orphans.map((o) => o.key) } } })).toBe(0);

    // The runner went on to the cut's own job, which wrote it.
    const own = await db.job.findUniqueOrThrow({ where: { id: owner! } });
    expect(own.status, own.error ?? '').toBe('SUCCEEDED');
    const ready = await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } });
    expect(ready).toMatchObject({ status: 'READY', assembleJobId: owner });
    expect(await episodeAssets()).toBe(before + 3);
    const master = await db.mediaAsset.findUniqueOrThrow({ where: { id: ready.assetId! } });
    expect(master.storageKey.startsWith(cutJobPrefix({ episodeId: f.frame.episodeId, cutId: cut.id, jobId: owner! }))).toBe(true);

    // A job for a cut another live job holds refuses at once.
    const other = await createCut(db, f, { assembleJobId: owner });
    await db.job.update({ where: { id: owner! }, data: { status: 'RUNNING' } });
    const refused = await assembleJob(f, other.id);
    expect(refused.status).toBe('FAILED');
    expect(refused.error).toContain(`is job ${owner}'s to assemble`);
  });

  it('reuses the master of an earlier cut with the same manifest, and re-encodes what an assembly fix names', { timeout: 90_000 }, async () => {
    const f = await setup();
    const v1 = await createCut(db, f);
    const first = await assembleJob(f, v1.id);
    expect(first.status, first.error ?? '').toBe('SUCCEEDED');
    const one = await db.episodeCut.findUniqueOrThrow({ where: { id: v1.id } });

    // The same manifest (a PACKAGE-only rejection's new cut): the same files, chapters, loudness and length; nothing encoded.
    const v2 = await createCut(db, f);
    expect(v2.manifestHash).toBe(v1.manifestHash);
    const assets = await episodeAssets();
    const steps: string[] = [];
    const second = await assembleJob(f, v2.id, { onStep: (s) => void steps.push(s) });
    expect(second.status, second.error ?? '').toBe('SUCCEEDED');
    expect(second.result).toMatchObject({ written: true, reusedFrom: v1.id });
    expect(steps).toEqual([]);
    expect(await episodeAssets()).toBe(assets);
    const two = await db.episodeCut.findUniqueOrThrow({ where: { id: v2.id } });
    expect(two).toMatchObject({ status: 'READY', assetId: one.assetId, srtAssetId: one.srtAssetId, vttAssetId: one.vttAssetId, durationMs: one.durationMs, chapters: one.chapters, loudness: one.loudness });
    expect((two.manifest as { reusedFrom?: unknown }).reusedFrom).toEqual({ cutId: v1.id, version: 1 });

    // An assembly fix that re-encodes S2: another manifest, a new master, S2 re-encoded and the rest copied.
    const v3 = await createCut(db, f, { reencode: ['S2'] });
    expect(v3.manifestHash).not.toBe(v1.manifestHash);
    const third = await assembleJob(f, v3.id);
    expect(third.status, third.error ?? '').toBe('SUCCEEDED');
    expect(third.result).toMatchObject({ written: true, reencoded: ['S2'] });
    const three = await db.episodeCut.findUniqueOrThrow({ where: { id: v3.id } });
    expect(three.assetId).not.toBe(one.assetId);
    const manifest = EpisodeCutManifest.parse(three.manifest);
    expect(manifest.segments.map((s) => [s.key, s.video])).toEqual(f.frame.order.map((k) => [k, k === 'S2' ? 'reencode' : 'copy']));
    expect(Math.abs(three.durationMs! - one.durationMs!)).toBeLessThanOrEqual(40);
  });
});
