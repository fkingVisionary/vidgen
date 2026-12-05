import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EpisodeChapter, EpisodeCutManifest, EpisodeLoudness } from '@docengine/core';
import type { Prisma } from '@docengine/database';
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
          // Each attempt works in a directory of its own.
          const dir = join(workDir, cut.id, ctx.job.id, `a${ctx.job.attempts}`);
          expect(existsSync(join(dir, 'src'))).toBe(true);
          if (ctx.job.attempts === 1 && step === 'joined') {
            await writeFile(join(dir, 'left-by-the-crash'), 'x');
            throw new Error('The worker died mid-job (test)');
          }
          if (ctx.job.attempts === 2 && step === 'fetched') leftover = existsSync(join(workDir, cut.id, ctx.job.id, 'a1')) || existsSync(join(dir, 'left-by-the-crash'));
        },
      },
      2,
    );
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    expect(job.attempts).toBe(2);
    expect(steps).toEqual(['1:fetched', '1:normalised', '1:joined', ...['fetched', 'normalised', 'joined', 'mastered', 'muxed', 'captioned', 'uploaded'].map((s) => `2:${s}`)]);
    // The crashed attempt's directory went with it, the re-run started from an empty one of its own, and nothing is left at the end.
    expect(leftover).toBe(false);
    expect(existsSync(join(workDir, cut.id))).toBe(false);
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

  it('captions keep the narration’s punctuation though the voice’s timed words carry none, and end a cue at each sentence end (PILOT-DRY)', { timeout: 90_000 }, async () => {
    const f = await setup();
    // The voice's words, as production writes them: no marks ("up" for "up,"). The fixture's words carry them.
    const bare = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const cut = await createCut(db, f);
    // The narrations the cut is made of: each story render's, and the frame's its parts were cut from.
    const assetIds = EpisodeCutManifest.parse((await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).manifest).segments.map((x) => x.assetId);
    const used = new Set((await db.animationRender.findMany({ where: { assetId: { in: assetIds } }, select: { voiceAssemblyId: true } })).flatMap((r) => (r.voiceAssemblyId ? [r.voiceAssemblyId] : [])));
    for (const asset of await db.mediaAsset.findMany({ where: { id: { in: assetIds }, projectId: f.frame.frameProjectId } })) {
      const meta = asset.metadata as { words?: { text: string }[]; report?: { voiceAssemblyId?: string } } | null;
      if (meta?.report?.voiceAssemblyId) used.add(meta.report.voiceAssemblyId);
      if (!meta?.words) continue;
      meta.words = meta.words.map((w) => ({ ...w, text: bare(w.text) })).filter((w) => w.text);
      await db.mediaAsset.update({ where: { id: asset.id }, data: { metadata: meta as unknown as Prisma.InputJsonValue } });
    }
    let sentenceEnds = 0;
    for (const a of await db.voiceAssembly.findMany({ where: { id: { in: [...used] } }, select: { id: true, timeline: true } })) {
      const timeline = a.timeline as { text: string; words: { word: string }[] }[];
      for (const e of timeline) {
        sentenceEnds += e.text.split(/\s+/).filter((t) => /[.!?]["'”’)]*$/.test(t)).length;
        e.words = e.words.map((w) => ({ ...w, word: bare(w.word) })).filter((w) => w.word);
      }
      await db.voiceAssembly.update({ where: { id: a.id }, data: { timeline: timeline as unknown as Prisma.InputJsonValue } });
    }
    expect(used.has((await db.voiceAssembly.findFirstOrThrow({ where: { projectId: f.frame.frameProjectId } })).id)).toBe(true);
    expect(used.size).toBeGreaterThan(1);
    expect(sentenceEnds).toBeGreaterThan(0);
    const job = await assembleJob(f, cut.id);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const ready = await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } });
    const srt = new TextDecoder().decode(await f.providers.storage.get((await db.mediaAsset.findUniqueOrThrow({ where: { id: ready.srtAssetId! } })).storageKey));
    const cues = srt.trim().split('\n\n').map((b) => b.split('\n').slice(2).join(' ').split(/\s+/).filter(Boolean));
    const tokens = cues.flat();
    // Every sentence end of the narration is in the captions, and each one closes its cue.
    expect(tokens.filter((t) => /[.!?]["'”’)]*$/.test(t))).toHaveLength(sentenceEnds);
    for (const c of cues) c.slice(0, -1).forEach((t) => expect(t, c.join(' ')).not.toMatch(/[.!?]["'”’)]*$/));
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
    // The stale job finished without writing: the cut is unchanged, no asset row was made, and the files it had uploaded are deleted.
    expect(stale.status, stale.error ?? '').toBe('SUCCEEDED');
    expect(stale.result).toMatchObject({ written: false });
    expect(owner).not.toBeNull();
    const stalePrefix = cutJobPrefix({ episodeId: f.frame.episodeId, cutId: cut.id, jobId: stale.id });
    expect(await f.providers.storage.list(stalePrefix)).toEqual([]);
    expect(await db.mediaAsset.count({ where: { storageKey: { startsWith: stalePrefix } } })).toBe(0);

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
    // The refused job's failure says nothing about a cut that is not its own.
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({ status: 'ASSEMBLING', assembleJobId: owner });
  });

  it('sets its cut FAILED when it fails for good, never before then, and a FAILED cut is not assembled again', { timeout: 90_000 }, async () => {
    const f = await setup();
    const statusOf = async (id: string) => (await db.episodeCut.findUniqueOrThrow({ where: { id } })).status;

    // A failure the job retries leaves the cut ASSEMBLING; the last attempt's failure is final.
    const cut = await createCut(db, f);
    const seen: string[] = [];
    const failed = await assembleJob(
      f,
      cut.id,
      {
        onStep: async (step, ctx) => {
          if (step !== 'fetched') return;
          seen.push(`${ctx.job.attempts}:${await statusOf(cut.id)}`);
          throw new Error('The disk is full (test)');
        },
      },
      2,
    );
    expect(failed).toMatchObject({ status: 'FAILED', attempts: 2 });
    expect(seen).toEqual(['1:ASSEMBLING', '2:ASSEMBLING']);
    const after = await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } });
    expect(after).toMatchObject({ status: 'FAILED', assembleJobId: failed.id, assetId: null, srtAssetId: null, vttAssetId: null });
    expect(after.finishedAt).not.toBeNull();
    expect(existsSync(join(f.dir, 'work', cut.id))).toBe(false);

    // A FAILED cut is never assembled again (a retry is a new cut), and the job that is asked to changes nothing on it.
    const again = await assembleJob(f, cut.id);
    expect(again.status).toBe('FAILED');
    expect(again.error).toContain('Cut v1 is FAILED: there is nothing to assemble');
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).toMatchObject({ status: 'FAILED', assembleJobId: failed.id });

    // An error that is not retried is final at once: a manifest that names a file that is not the episode's.
    const foreign = randomUUID();
    await db.mediaAsset.create({ data: { id: foreign, projectId: null, kind: 'VIDEO_CLIP', storageKey: `test/assemble/${foreign}.mp4`, mimeType: 'video/mp4', sizeBytes: 1, provider: 'test', isMock: true } });
    const stray = await createCut(db, f);
    const manifest = EpisodeCutManifest.parse(stray.manifest);
    manifest.segments.find((s) => s.key === 'T1')!.assetId = foreign;
    await db.episodeCut.update({ where: { id: stray.id }, data: { manifest: manifest as unknown as Prisma.InputJsonValue } });
    const refused = await assembleJob(f, stray.id, {}, 3);
    expect(refused).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(refused.error).toContain(`T1's asset ${foreign} is not this episode's (it is no project's): the manifest is refused`);
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: stray.id } })).toMatchObject({ status: 'FAILED', assembleJobId: refused.id, assetId: null });
    expect(await f.providers.storage.list(cutJobPrefix({ episodeId: f.frame.episodeId, cutId: stray.id, jobId: refused.id }))).toEqual([]);
  });

  it('takes over a cut whose owner job failed or was cancelled, and the old job can no longer write it', { timeout: 120_000 }, async () => {
    const f = await setup();
    const project = await db.project.findUniqueOrThrow({ where: { id: f.frame.frameProjectId } });

    // An owner that died without a word (FAILED, its cut still ASSEMBLING): the next job that names the cut takes it and assembles it.
    const dead = await db.job.create({ data: { projectId: project.id, languageVersionId: f.frame.frameLanguageVersionId, type: 'EPISODE_ASSEMBLE', phaseSeq: project.phaseSeq, maxAttempts: 1, status: 'FAILED', error: 'The worker died (test)', input: { episodeId: f.frame.episodeId } } });
    const cut = await createCut(db, f, { assembleJobId: dead.id });
    const heir = await assembleJob(f, cut.id);
    expect(heir.status, heir.error ?? '').toBe('SUCCEEDED');
    expect(heir.result).toMatchObject({ written: true });
    expect(await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } })).toMatchObject({ status: 'READY', assembleJobId: heir.id });

    // An owner cancelled while it works: a new job takes the cut and writes it. The old job, still running, then finds
    // the cut is no longer its own: it writes nothing and deletes what it had uploaded.
    const second = await createCut(db, f, { reencode: ['S1'] });
    let taker: Awaited<ReturnType<typeof assembleJob>> | null = null;
    const old = await assembleJob(f, second.id, {
      onStep: async (step, ctx) => {
        if (step !== 'uploaded' || taker) return;
        expect(await db.episodeCut.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({ status: 'ASSEMBLING', assembleJobId: ctx.job.id });
        await db.job.update({ where: { id: ctx.job.id }, data: { status: 'CANCELLED' } });
        taker = await assembleJob(f, second.id);
      },
    });
    expect(taker!.status, taker!.error ?? '').toBe('SUCCEEDED');
    expect(taker!.result).toMatchObject({ written: true, reencoded: ['S1'] });
    expect(old.status).toBe('CANCELLED');
    const ready = await db.episodeCut.findUniqueOrThrow({ where: { id: second.id } });
    expect(ready).toMatchObject({ status: 'READY', assembleJobId: taker!.id });
    const master = await db.mediaAsset.findUniqueOrThrow({ where: { id: ready.assetId! } });
    expect(master.storageKey.startsWith(cutJobPrefix({ episodeId: f.frame.episodeId, cutId: second.id, jobId: taker!.id }))).toBe(true);
    expect(await f.providers.storage.list(cutJobPrefix({ episodeId: f.frame.episodeId, cutId: second.id, jobId: old.id }))).toEqual([]);
    expect(await db.mediaAsset.count({ where: { metadata: { path: ['jobId'], equals: old.id } } })).toBe(0);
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
