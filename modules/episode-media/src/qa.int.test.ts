import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { EpisodeCutManifest, EpisodeSettings, QaFindings } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { MockAIProvider, ProviderError, fileStorage, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { frameLabel, sampleFrameTimes, srtTime, vttTime, type SegmentTiming } from '@docengine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { createEpisodeAssembleStage, type CutAssemblyRecord } from './assemble.ts';
import { EPISODE_QA_VERSION, createEpisodeQaStage, parseCues, type Cue, type EpisodeQaDeps, type EpisodeQaFinding } from './qa.ts';
import { TEST_TARGET, createCut, renderFrame, runFrameJob, seedEpisodeMedia, type EpisodeMediaFixture } from './testing.ts';
import { runFfmpeg } from './tools.ts';
import { EPISODE_QA_TASK, type VisionReviewOutput } from './vision-review.ts';

/**
 * EPISODE_QA against a real database and ffmpeg, on mock storage: the cut of
 * an episode assembled as in assemble.int.test.ts, its master (or a copy
 * of it with defects made by ffmpeg) checked, and its frames reviewed by a
 * scripted reviewer standing in for the QA model.
 */

const db = useTestDatabase();
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const QA_MODEL = 'test-qa-model';
const json = (v: unknown) => v as Prisma.InputJsonValue;
type Manifest = EpisodeCutManifest & { assembly: CutAssemblyRecord };

/** The QA model's stand-in: answers each review call with `answer` (which may throw), and keeps the requests. */
class ScriptedReviewer extends MockAIProvider {
  readonly requests: ObjectGenerationRequest<unknown>[] = [];
  constructor(private readonly answer: (req: ObjectGenerationRequest<unknown>, call: number) => VisionReviewOutput) {
    super();
  }
  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task !== EPISODE_QA_TASK) return super.generateObject(req);
    this.requests.push(req as ObjectGenerationRequest<unknown>);
    const answer = this.answer(req as ObjectGenerationRequest<unknown>, this.requests.length);
    return new MockAIProvider({ [EPISODE_QA_TASK]: answer }).generateObject(req);
  }
}
const finds = (findings: VisionReviewOutput['findings'] = []) => new ScriptedReviewer(() => ({ findings }));

/** An episode whose cut v1 is assembled (READY), with settings and planned lengths its seconds-long segments fit. */
async function setup(): Promise<{ f: EpisodeMediaFixture; cutId: string; manifest: Manifest }> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-qa-'));
  dirs.push(dir);
  const f = await seedEpisodeMedia(db, { dir });
  const framed = await renderFrame(db, f);
  if (framed.status !== 'SUCCEEDED') throw new Error(`The frame render failed: ${framed.error}`);
  const cut = await createCut(db, f);
  const job = await runFrameJob(db, f, 'EPISODE_ASSEMBLE', { episodeId: f.frame.episodeId, cutId: cut.id }, { EPISODE_ASSEMBLE: createEpisodeAssembleStage({ workDir: join(dir, 'work'), target: TEST_TARGET }) });
  if (job.status !== 'SUCCEEDED') throw new Error(`The assembly failed: ${job.error}`);
  await fit(cut.id);
  const ready = await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } });
  return { f, cutId: cut.id, manifest: ready.manifest as unknown as Manifest };
}

/**
 * The episode's settings and its connective segments' planned lengths, fitted to the cut (the test's segments run
 * seconds where the channel's run minutes): the runtime window ± 10 s around the cut, the stories' minutes their own
 * lengths, each part planned at its length ± 1 s; `o` overrides any of them.
 */
async function fit(cutId: string, o: { runtime?: { min: number; max: number }; minutesEach?: { min: number; max: number }; planned?: Record<string, { min: number; max: number }> } = {}) {
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId }, include: { episode: true } });
  const m = EpisodeCutManifest.parse(cut.manifest);
  const total = m.segments.reduce((n, s) => n + s.durationMs!, 0);
  const stories = m.segments.filter((s) => s.role === 'STORY').map((s) => s.durationMs!);
  const settings = EpisodeSettings.parse(cut.episode.settings);
  const next = EpisodeSettings.parse({
    ...settings,
    runtimeMinutes: o.runtime ?? { min: (total - 10_000) / 60_000, max: (total + 10_000) / 60_000 },
    format: { ...settings.format, totalMinutes: { min: 0.5, max: 60 }, stories: { ...settings.format.stories!, minutesEach: o.minutesEach ?? { min: Math.min(...stories) / 60_000, max: Math.max(...stories) / 60_000 } } },
  });
  await db.episode.update({ where: { id: cut.episodeId }, data: { settings: json(next) } });
  for (const s of m.segments.filter((x) => x.role !== 'STORY')) {
    const planned = o.planned?.[s.key] ?? { min: Math.floor(s.durationMs! / 1000) - 1, max: Math.ceil(s.durationMs! / 1000) + 1 };
    await db.episodeSegment.updateMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion, segmentKey: s.key }, data: { plannedSec: json(planned) } });
  }
}

const qaDeps = (f: EpisodeMediaFixture, deps: Partial<EpisodeQaDeps> = {}) => ({ qaModel: QA_MODEL, workDir: join(f.dir, 'qa'), target: TEST_TARGET, frameWidth: 160, ...deps });
const qaJob = (f: EpisodeMediaFixture, cutId: string, reviewer: MockAIProvider = finds(), maxAttempts = 1) =>
  runFrameJob(db, { frame: f.frame, providers: { ...f.providers, ai: reviewer } }, 'EPISODE_QA', { episodeId: f.frame.episodeId, cutId }, { EPISODE_QA: createEpisodeQaStage(qaDeps(f)) }, { maxAttempts });

interface ReportDoc {
  overallScore: number;
  categoryScores: Record<string, number>;
  blockingErrors: (EpisodeQaFinding & { category: string; message: string; ref?: string })[];
  warnings: (EpisodeQaFinding & { category: string; message: string; ref?: string })[];
  areas: Record<string, number>;
  manifestHash: string;
  review: { status: string; model: string; calls: number; frames: number; sheets: number; failures: string[] };
  measured: { durationMs: number; segmentsMs: number; silence: { startMs: number; endMs: number }[]; captions: { cues: number; words: number; narrationWords: number }; loudness: { integratedLufs: number } };
  copiedFrom?: { cutId: string; version: number; reportId: string };
}

async function reportOf(cutId: string) {
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId } });
  const report = await db.qaReport.findUniqueOrThrow({ where: { id: cut.qaReportId! } });
  return { cut, report, doc: report.findings as unknown as ReportDoc };
}

/** What a QA found, compactly: check, severity, target and segment. */
const brief = (fs: readonly EpisodeQaFinding[]) => fs.map((x) => [x.check, x.severity, x.target, x.segmentKey ?? null].join(' '));
const all = (doc: ReportDoc) => [...doc.blockingErrors, ...doc.warnings];
const of = (doc: ReportDoc, ...checks: string[]) => brief(all(doc).filter((x) => checks.includes(x.check))).sort();

// ── Variant cuts: the clean cut's master, captions or manifest changed, under a manifest hash of their own ──────

const storageOf = (f: EpisodeMediaFixture) => fileStorage(f.providers.storage);

/** The clean cut's master and captions, fetched into `<dir>/base`. */
async function baseFiles(f: EpisodeMediaFixture, cutId: string) {
  const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId } });
  const dir = join(f.dir, 'base');
  await mkdir(dir, { recursive: true });
  const out = { master: join(dir, 'master.mp4'), srt: join(dir, 'captions.srt'), vtt: join(dir, 'captions.vtt') };
  for (const [file, id] of [
    [out.master, cut.assetId],
    [out.srt, cut.srtAssetId],
    [out.vtt, cut.vttAssetId],
  ] as const) {
    const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: id! } });
    await storageOf(f).getToFile(asset.storageKey, file);
  }
  return out;
}

/** A READY cut like `baseId` with some of its files replaced and its manifest edited (a hash of its own, so nothing is reused). */
async function variantCut(f: EpisodeMediaFixture, baseId: string, o: { master?: string; srt?: string; vtt?: string; manifest?: (m: Manifest) => void } = {}) {
  const base = await db.episodeCut.findUniqueOrThrow({ where: { id: baseId } });
  const asset = async (file: string | undefined, current: string | null, kind: 'RENDER' | 'SUBTITLE', mimeType: string) => {
    if (!file) return current;
    const id = randomUUID();
    const key = `test/qa/${id}${extname(file)}`;
    await storageOf(f).putFile(key, file, { contentType: mimeType });
    await db.mediaAsset.create({ data: { id, projectId: f.frame.frameProjectId, languageVersionId: f.frame.frameLanguageVersionId, kind, storageKey: key, mimeType, sizeBytes: (await stat(file)).size, provider: 'test', isMock: true } });
    return id;
  };
  const manifest = structuredClone(base.manifest) as unknown as Manifest;
  o.manifest?.(manifest);
  const last = await db.episodeCut.findFirstOrThrow({ where: { episodeId: base.episodeId }, orderBy: { version: 'desc' } });
  const version = last.version + 1;
  return db.episodeCut.create({
    data: {
      episodeId: base.episodeId,
      version,
      orderVersion: base.orderVersion,
      status: 'READY',
      manifest: json(manifest),
      manifestHash: `${base.manifestHash}-variant-${version}`,
      assetId: await asset(o.master, base.assetId, 'RENDER', 'video/mp4'),
      srtAssetId: await asset(o.srt, base.srtAssetId, 'SUBTITLE', 'application/x-subrip'),
      vttAssetId: await asset(o.vtt, base.vttAssetId, 'SUBTITLE', 'text/vtt'),
      chapters: json(base.chapters),
      durationMs: base.durationMs,
      loudness: json(base.loudness),
      finishedAt: new Date(),
    },
  });
}

/** The test size's target stream, as the assembly encodes it. */
const H264 = ['-c:v', 'libx264', '-preset', 'superfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30', '-fps_mode', 'cfr', '-video_track_timescale', '15360', '-bsf:v', 'h264_metadata=sample_aspect_ratio=1/1'];
const AAC = ['-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2'];
const ffmpeg = (...args: string[]) => runFfmpeg(['-hide_banner', '-v', 'error', '-y', ...args]);

const toSrtText = (cues: readonly Cue[]) => cues.map((c, i) => `${i + 1}\n${srtTime(c.startMs)} --> ${srtTime(c.endMs)}\n${c.text}\n`).join('\n');
const toVttText = (cues: readonly Cue[]) => ['WEBVTT\n', ...cues.map((c) => `${vttTime(c.startMs)} --> ${vttTime(c.endMs)}\n${c.text}\n`)].join('\n');

const timelineOf = (m: Manifest): SegmentTiming[] => m.segments.map((s) => ({ segmentKey: s.key, role: s.role, startMs: s.offsetMs!, durationMs: s.durationMs! }));
const at = (m: Manifest, key: string) => m.segments.find((s) => s.key === key)!;

describe('EPISODE_QA (mock storage, real database and ffmpeg, a scripted reviewer)', () => {
  it('passes a clean cut and points it at its report; a re-run keeps the report, and a later cut of the same manifest borrows it', { timeout: 60_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    const reviewer = finds();
    const job = await qaJob(f, cutId, reviewer);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const { cut, report, doc } = await reportOf(cutId);

    // QA never changes the cut's status; it points the cut at its report, of the frame project, on the QA model.
    expect(cut.status).toBe('READY');
    expect(report).toMatchObject({ projectId: f.frame.frameProjectId, languageVersionId: f.frame.frameLanguageVersionId, episodeCutId: cutId, qaVersion: EPISODE_QA_VERSION, reviewerModel: QA_MODEL, hasBlockingErrors: false, overallScore: 100 });
    expect(QaFindings.parse(doc)).toMatchObject({ overallScore: 100, warnings: [], blockingErrors: [] });
    expect(doc.categoryScores).toEqual({ TECHNICAL_RENDER: 100, AUDIO_QUALITY: 100, TIMING: 100, MISSING_ASSETS: 100, SUBTITLE_ALIGNMENT: 100, VISUAL_QUALITY: 100 });
    expect(doc.manifestHash).toBe(cut.manifestHash);
    const total = manifest.segments.reduce((n, s) => n + s.durationMs!, 0);
    expect(doc.measured).toMatchObject({ durationMs: total, segmentsMs: total, captions: { words: doc.measured.captions.narrationWords } });
    expect(Math.abs(doc.measured.loudness.integratedLufs + 14)).toBeLessThanOrEqual(0.5);
    // The narration's pauses at the joins are silences of 1.2 s or more, excused as they run across a boundary.
    const joins = manifest.segments.slice(1).map((s) => s.offsetMs!);
    const pauses = doc.measured.silence.filter((r) => r.endMs - r.startMs >= 1200);
    expect(pauses.length).toBeGreaterThan(0);
    for (const r of pauses) expect(joins.some((j) => r.startMs <= j + 40 && r.endMs >= j - 40)).toBe(true);

    // One review call (the frames fit on 2 sheets, 3 per call) on the QA model: the sheets, each frame's label and the
    // words spoken there, the segment map, the approved claims and the brand rules.
    const labels = sampleFrameTimes(timelineOf(manifest), TEST_TARGET.fps).map(frameLabel);
    expect(doc.review).toMatchObject({ status: 'done', model: QA_MODEL, calls: 1, frames: labels.length, sheets: Math.ceil(labels.length / 12), failures: [] });
    expect(reviewer.requests).toHaveLength(1);
    const [req] = reviewer.requests;
    expect(req).toMatchObject({ task: EPISODE_QA_TASK, model: QA_MODEL, schemaName: 'EpisodeFrameReview' });
    const message = req!.messages[0]!;
    expect(message.images?.map((i) => [i.mimeType, i.label])).toEqual(Array.from({ length: Math.ceil(labels.length / 12) }, (_, i) => ['image/jpeg', `SHEET ${i + 1}`]));
    for (const label of labels) expect(message.content).toContain(`- ${label}: "`);
    expect(message.content).toMatch(/- S1 \(story: ".+"\) 00:14–00:26/);
    expect(message.content).toContain('S1 C001: ');
    expect(message.content).toContain('In March 1892, the town hall clock of Veldmoor');
    expect(req!.system).toContain('Illustrated only');
    expect(req!.system).toContain('yellow casing');
    // Through the job's ledger, on the QA model.
    const calls = await db.providerCall.findMany({ where: { jobId: job.id } });
    expect(calls.map((c) => [c.operation, c.status, (c.request as { task?: string; model?: string }).task, (c.request as { model?: string }).model])).toEqual([['generateObject', 'SUCCEEDED', EPISODE_QA_TASK, QA_MODEL]]);
    // The work directory is gone.
    expect(existsSync(join(f.dir, 'qa', cutId, `qa-${job.id}`))).toBe(false);

    // A re-run keeps the report: nothing is checked or reviewed again.
    const again = await qaJob(f, cutId, reviewer);
    expect(again.status, again.error ?? '').toBe('SUCCEEDED');
    expect(again.result).toMatchObject({ reportId: report.id, reused: 'own' });
    expect(reviewer.requests).toHaveLength(1);
    expect(await db.qaReport.count()).toBe(1);

    // A later cut of the same manifest (a PACKAGE-only fix) borrows the report: a copy of its own, nothing reviewed.
    const v2 = await variantCut(f, cutId);
    await db.episodeCut.update({ where: { id: v2.id }, data: { manifestHash: cut.manifestHash, qaReportId: null } });
    const borrowed = await qaJob(f, v2.id, reviewer);
    expect(borrowed.status, borrowed.error ?? '').toBe('SUCCEEDED');
    const copy = await reportOf(v2.id);
    expect(copy.report.id).not.toBe(report.id);
    expect(copy.report).toMatchObject({ episodeCutId: v2.id, qaVersion: EPISODE_QA_VERSION, reviewerModel: QA_MODEL, hasBlockingErrors: false, overallScore: 100 });
    expect(copy.doc.copiedFrom).toEqual({ cutId, version: 1, reportId: report.id });
    expect(reviewer.requests).toHaveLength(1);

    // QA reviews READY cuts only, and holds a cut to settings it can read.
    const assembling = await createCut(db, f);
    const refused = await qaJob(f, assembling.id, reviewer);
    expect(refused).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(refused.error).toContain('QA reviews a READY cut');
    const v3 = await variantCut(f, cutId);
    const episode = await db.episode.findUniqueOrThrow({ where: { id: f.frame.episodeId } });
    await db.episode.update({ where: { id: episode.id }, data: { settings: json({ ...(episode.settings as object), runtimeMinutes: { min: -1, max: 2 } }) } });
    const unreadable = await qaJob(f, v3.id, reviewer);
    expect(unreadable.status).toBe('FAILED');
    expect(unreadable.error).toContain('episode.settings.runtimeMinutes.min');
  });

  it('holds the master to each picture and sound threshold; black inside a join window only warns', { timeout: 60_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    const base = await baseFiles(f, cutId);
    const sec = (ms: number) => (ms / 1000).toFixed(3);
    const s1 = at(manifest, 'S1');
    const s2 = at(manifest, 'S2');
    const intro = at(manifest, 'INTRO');
    const conclusion = at(manifest, 'CONCLUSION');
    const t1 = at(manifest, 'T1');

    // The picture: four black runs (1.2 s inside S1, 0.9 s inside S2 away from any join, 0.6 s across the joins into
    // INTRO and T1: 3.3 s in all), a 7 s freeze in CONCLUSION and a 4 s one in INTRO; the sound 0.75 dB quiet.
    const black: [number, number][] = [
      [intro.offsetMs! - 200, intro.offsetMs! + 400],
      [s1.offsetMs! + 1700, s1.offsetMs! + 2900],
      [t1.offsetMs! - 200, t1.offsetMs! + 400],
      [s2.offsetMs! + 4800, s2.offsetMs! + 5700],
    ];
    const frame = (ms: number) => Math.round((ms * 30) / 1000);
    const freezes: [number, number][] = [
      [conclusion.offsetMs! + 800, conclusion.offsetMs! + 7800],
      [intro.offsetMs! + 1100, intro.offsetMs! + 5100],
    ];
    const picture = join(f.dir, 'picture.mp4');
    await ffmpeg(
      '-i',
      base.master,
      '-filter_complex',
      [
        '[0:v]split=3[v0][r1][r2]',
        ...freezes.map(([a, b], i) => `[${i ? 'f1' : 'v0'}][r${i + 1}]freezeframes=first=${frame(a)}:last=${frame(b)}:replace=${frame(a)}[f${i + 1}]`),
        `[f2]drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='${black.map(([a, b]) => `between(t,${sec(a)},${sec(b)})`).join('+')}'[v]`,
        '[0:a]volume=-0.75dB[a]',
      ].join(';'),
      '-map',
      '[v]',
      '-map',
      '[a]',
      ...H264,
      // Frozen frames decode identically only when x264 does not keep refining them (or start a new GOP among them).
      ...['-crf', '12', '-g', '9999', '-sc_threshold', '0'],
      ...AAC,
      picture,
    );

    // The sound: 2.5 s of silence in S1, 1.5 s in S2 away from any join, the whole 3 dB quiet, and a click in INTRO.
    const sound = join(f.dir, 'sound.mp4');
    const muted = [
      [s1.offsetMs! + 4000, s1.offsetMs! + 6500],
      [s2.offsetMs! + 6000, s2.offsetMs! + 7500],
    ];
    // (The click goes where the narration is loud: the stories' test tone is 20 dB under it.)
    const click = intro.offsetMs! + 3000;
    await ffmpeg(
      '-i',
      base.master,
      '-map',
      '0:v',
      '-map',
      '0:a',
      '-c:v',
      'copy',
      '-af',
      `volume=enable='${muted.map(([a, b]) => `between(t,${sec(a!)},${sec(b!)})`).join('+')}':volume=0,volume=-3dB,volume=enable='between(t,${sec(click)},${sec(click + 20)})':volume=12`,
      ...AAC,
      sound,
    );

    // The streams: 4:4:4 picture, 44.1 kHz mono sound, 0.1 s shorter than the picture, the whole 0.5 s short.
    const streams = join(f.dir, 'streams.mp4');
    const length = manifest.segments.reduce((n, s) => n + s.durationMs!, 0);
    await ffmpeg('-i', base.master, '-map', '0:v', '-map', '0:a', '-t', sec(length - 500), ...H264.map((a) => (a === 'yuv420p' ? 'yuv444p' : a === 'high' ? 'high444' : a)), '-af', `atrim=0:${sec(length - 600)}`, '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '1', streams);

    const results: Record<string, ReportDoc> = {};
    for (const [name, master] of Object.entries({ picture, sound, streams })) {
      const cut = await variantCut(f, cutId, { master });
      const job = await qaJob(f, cut.id);
      expect(job.status, `${name}: ${job.error ?? ''}`).toBe('SUCCEEDED');
      const { report, doc } = await reportOf(cut.id);
      expect(report.hasBlockingErrors).toBe(true);
      expect(doc.overallScore).toBeLessThanOrEqual(49);
      results[name] = doc;
    }

    // Black: 1 s or more anywhere and 0.5 s away from a join block, as does more than 3 s in all; at a join, 0.6 s warns.
    expect(of(results.picture!, 'black', 'black-total', 'freeze', 'loudness', 'true-peak', 'silence')).toEqual(
      [
        'black blocking S1 S1',
        'black blocking S2 S2',
        'black warning INTRO INTRO',
        'black warning T1 T1',
        'black-total blocking ASSEMBLY ',
        'freeze blocking CONCLUSION CONCLUSION',
        'freeze warning INTRO INTRO',
        'loudness warning ASSEMBLY ',
      ].sort(),
    );
    const blackRuns = all(results.picture!).filter((x) => x.check === 'black');
    expect(blackRuns.find((x) => x.segmentKey === 'S2')).toMatchObject({ threshold: 500, area: 'picture' });
    expect(blackRuns.find((x) => x.segmentKey === 'S1')).toMatchObject({ threshold: 1000 });
    expect(blackRuns.find((x) => x.segmentKey === 'T1')!.detail).toContain('at a join');
    expect(all(results.picture!).find((x) => x.check === 'black-total')!.measured).toBeGreaterThan(3000);
    expect(results.picture!.areas).toMatchObject({ sound: 90, sync: 100, captions: 100, visuals: 100 });
    expect(results.picture!.categoryScores.TECHNICAL_RENDER).toBe(0);

    // Silence: 2 s or more blocks, 1.2 s away from a join warns; loudness 3 LU under the target and a click above −0.5 dBTP block.
    expect(of(results.sound!, 'black', 'black-total', 'freeze', 'loudness', 'true-peak', 'silence')).toEqual(['loudness blocking ASSEMBLY ', 'silence blocking S1 S1', 'silence warning S2 S2', 'true-peak blocking ASSEMBLY '].sort());
    expect(results.sound!.areas).toMatchObject({ picture: 100, sound: 0 });

    // The streams: not the target picture or sound, the sound shorter than the picture, the master shorter than its segments.
    expect(of(results.streams!, 'stream', 'av', 'duration')).toEqual(['av blocking ASSEMBLY ', 'duration blocking ASSEMBLY ', 'stream blocking ASSEMBLY ', 'stream blocking ASSEMBLY ', 'stream blocking ASSEMBLY ', 'stream blocking ASSEMBLY '].sort());
    const details = all(results.streams!).filter((x) => x.check === 'stream').map((x) => x.detail).join('\n');
    expect(details).toMatch(/pixel format yuv444p/);
    expect(details).toMatch(/44100 Hz/);
    expect(details).toMatch(/1 channel/);
    expect(all(results.streams!).find((x) => x.check === 'av')!.measured).toBeGreaterThan(40);
    expect(all(results.streams!).find((x) => x.check === 'duration')!.measured).toBeGreaterThan(150);
  });

  it('holds the cut to its running order, the format and the narration: coverage, lengths, segment sound and captions', { timeout: 60_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    const base = await baseFiles(f, cutId);
    const run = async (cut: { id: string }) => {
      const job = await qaJob(f, cut.id);
      expect(job.status, job.error ?? '').toBe('SUCCEEDED');
      return (await reportOf(cut.id)).doc;
    };

    // A segment's own sound against its picture: 300 ms apart blocks, 150 ms warns, none at all blocks.
    const sync = await run(
      await variantCut(f, cutId, {
        manifest: (m) => {
          const rec = (key: string) => m.assembly.segments.find((s) => s.key === key)!;
          rec('S1').audioMs = at(m, 'S1').durationMs! + 300;
          rec('T1').audioMs = at(m, 'T1').durationMs! - 150;
          rec('INTRO').audioMs = null;
        },
      }),
    );
    expect(brief(all(sync))).toEqual(['segment-av blocking ASSEMBLY INTRO', 'segment-av blocking ASSEMBLY S1', 'segment-av warning ASSEMBLY T1']);
    expect(sync.areas).toMatchObject({ sync: 0, picture: 100, sound: 100, structure: 100, captions: 100 });

    // The manifest against the running order: the stories swapped, the conclusion missing (and so the segments' total
    // short of the master, and the captions' words more than the segments' narration).
    const coverage = await run(
      await variantCut(f, cutId, {
        manifest: (m) => {
          at(m, 'S1').key = 'S2*';
          at(m, 'S2').key = 'S1';
          at(m, 'S2*').key = 'S2';
          m.segments = m.segments.filter((s) => s.key !== 'CONCLUSION');
        },
      }),
    );
    expect(brief(all(coverage)).sort()).toEqual(['captions blocking ASSEMBLY ', 'coverage blocking ASSEMBLY ', 'coverage blocking ASSEMBLY CONCLUSION', 'duration blocking ASSEMBLY '].sort());
    expect(coverage.blockingErrors.find((x) => x.check === 'coverage' && !x.segmentKey)!.detail).toBe('the cut plays COLD_OPEN, INTRO, S2, T1, S1; the running order is COLD_OPEN, INTRO, S1, T1, S2');

    // Lengths: the stories under the format's floor, the runtime window missed, parts outside their plans (by more
    // than 25% blocks; within it warns).
    const d = (key: string) => at(manifest, key).durationMs! / 1000;
    await fit(cutId, {
      runtime: { min: 1, max: 2 },
      minutesEach: { min: 0.25, max: 0.3 },
      planned: {
        COLD_OPEN: { min: d('COLD_OPEN') - 2, max: d('COLD_OPEN') - 0.5 },
        INTRO: { min: 1, max: d('INTRO') / 1.5 },
        T1: { min: d('T1') + 0.3, max: d('T1') + 2 },
        CONCLUSION: { min: d('CONCLUSION') * 1.5, max: d('CONCLUSION') * 2 },
      },
    });
    const lengths = await run(await variantCut(f, cutId));
    expect(brief(all(lengths)).sort()).toEqual(
      [
        'runtime blocking ASSEMBLY ',
        'story-length blocking S1 S1',
        'story-length blocking S2 S2',
        'part-length warning COLD_OPEN COLD_OPEN',
        'part-length blocking INTRO INTRO',
        'part-length warning T1 T1',
        'part-length blocking CONCLUSION CONCLUSION',
      ].sort(),
    );
    expect(all(lengths).find((x) => x.check === 'story-length')).toMatchObject({ measured: at(manifest, 'S1').durationMs, threshold: 0.25 * 60_000 * 0.9 });
    await fit(cutId);

    // Captions: a cue past the end, two overlapping, two cues' words gone (more than 2%), the WebVTT no longer the SRT.
    const cues = parseCues(await readFile(base.srt, 'utf8'));
    const words = cues.reduce((n, c) => n + c.text.split(/\s+/).length, 0);
    const end = manifest.segments.reduce((n, s) => n + s.durationMs!, 0);
    const broken = cues.filter((_, i) => i !== 10 && i !== 20).map((c) => ({ ...c }));
    broken[5]!.startMs = broken[4]!.endMs - 200;
    broken.at(-1)!.endMs = end + 700;
    const brokenSrt = join(f.dir, 'broken.srt');
    await writeFile(brokenSrt, toSrtText(broken));
    const captions = await run(await variantCut(f, cutId, { srt: brokenSrt }));
    expect(captions.blockingErrors.map((x) => [x.check, x.target, x.detail.replace(/\d+(\.\d+)?/g, '#')])).toEqual([
      ['captions', 'ASSEMBLY', '# cue(s) end after the master does (#:#): the first at #:#'],
      ['captions', 'ASSEMBLY', '# cue(s) start before the one before them ends: the first at #:#'],
      ['captions', 'ASSEMBLY', 'the SRT (# cues) and WebVTT (# cues) files disagree'],
      ['captions', 'ASSEMBLY', 'the captions have # words, the narration #: #% apart'],
    ]);
    expect(captions.warnings).toEqual([]);

    // Four words short of the narration (between 0.5% and 2%) warns.
    const short = cues.map((c, i) => (i === 3 ? { ...c, text: c.text.split(/\s+/).slice(4).join(' ') || '…' } : c));
    expect(cues[3]!.text.split(/\s+/).length).toBeGreaterThan(4);
    expect(4 / words).toBeGreaterThan(0.005);
    const shortSrt = join(f.dir, 'short.srt');
    const shortVtt = join(f.dir, 'short.vtt');
    await writeFile(shortSrt, toSrtText(short));
    await writeFile(shortVtt, toVttText(short));
    const fewer = await run(await variantCut(f, cutId, { srt: shortSrt, vtt: shortVtt }));
    expect(fewer.blockingErrors).toEqual([]);
    expect(fewer.warnings.map((x) => [x.check, x.severity, x.measured, x.threshold])).toEqual([['captions', 'warning', +(4 / words).toFixed(4), 0.005]]);
  });

  it('blocks on brand findings only, and fails closed when the reviewer does not answer', { timeout: 60_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    const samples = sampleFrameTimes(timelineOf(manifest), TEST_TARGET.fps);
    const label = (key: string, n = 0) => frameLabel(samples.filter((s) => s.segmentKey === key)[n]!);

    // Brand findings at severity blocking block, at their segment; any other kind, or a warning, does not.
    const reviewer = finds([
      { frame: label('INTRO', 1), kind: 'off-model-mascot', severity: 'blocking', detail: 'The presenter has a blue casing.' },
      { frame: label('S2', 1), kind: 'photoreal', severity: 'blocking', detail: 'A photograph of a lighthouse.' },
      { frame: label('T1', 1), kind: 'text-artifact', severity: 'blocking', detail: 'Garbled letters on the sign.' },
      { frame: label('S1', 1), kind: 'photoreal', severity: 'warning', detail: 'The sea looks a little photographic.' },
      { frame: 'S9 @ 59:00', kind: 'other', severity: 'warning', detail: 'A frame the episode does not have.' },
    ]);
    const job = await qaJob(f, cutId, reviewer);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const { report, doc } = await reportOf(cutId);
    expect(report.hasBlockingErrors).toBe(true);
    expect(doc.blockingErrors.map((x) => [x.check, x.kind, x.target, x.atMs, x.source, x.category])).toEqual([
      ['vision', 'off-model-mascot', 'INTRO', samples.filter((s) => s.segmentKey === 'INTRO')[1]!.atMs, 'vision', 'VISUAL_QUALITY'],
      ['vision', 'photoreal', 'S2', samples.filter((s) => s.segmentKey === 'S2')[1]!.atMs, 'vision', 'VISUAL_QUALITY'],
    ]);
    expect(doc.warnings.map((x) => [x.kind, x.target, x.segmentKey ?? null])).toEqual([
      ['text-artifact', 'T1', 'T1'],
      ['photoreal', 'S1', 'S1'],
      ['other', 'QA', null],
    ]);
    expect(doc.warnings[0]!.detail).toContain('only a brand rule blocks');
    expect(doc.areas).toMatchObject({ visuals: 0, picture: 100, sound: 100, sync: 100, structure: 100, captions: 100 });
    expect(doc.overallScore).toBe(49);

    // A reviewer that cannot answer (no fixture: a non-retryable provider error) fails the review, and that blocks.
    const silent = await variantCut(f, cutId);
    const failed = await qaJob(f, silent.id, new MockAIProvider());
    expect(failed.status, failed.error ?? '').toBe('SUCCEEDED');
    const closed = await reportOf(silent.id);
    expect(closed.report.hasBlockingErrors).toBe(true);
    expect(closed.doc.review).toMatchObject({ status: 'failed', calls: 1 });
    expect(closed.doc.blockingErrors.map((x) => [x.check, x.target, x.severity])).toEqual([['vision-review', 'QA', 'blocking']]);
    expect(closed.doc.blockingErrors[0]!.detail).toContain('No MOCK fixture registered');
    // QA again on that cut reviews afresh and replaces the failed report in place.
    const rerun = await qaJob(f, silent.id, finds());
    expect(rerun.status, rerun.error ?? '').toBe('SUCCEEDED');
    const passed = await reportOf(silent.id);
    expect(passed.report.id).toBe(closed.report.id);
    expect(passed.report).toMatchObject({ hasBlockingErrors: false, overallScore: 100 });
    expect(passed.doc.review.status).toBe('done');

    // A retryable failure is the job's to retry while it can; on its last attempt it fails the review, closed.
    let calls = 0;
    const flaky = new ScriptedReviewer(() => {
      calls++;
      throw new ProviderError('mock', 'The reviewer is overloaded (test)', true);
    });
    const retried = await variantCut(f, cutId);
    const twice = await qaJob(f, retried.id, flaky, 2);
    expect(twice).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    expect(calls).toBe(2);
    const last = await reportOf(retried.id);
    expect(last.doc.review).toMatchObject({ status: 'failed', failures: [expect.stringContaining('overloaded')] });
    expect(last.report.hasBlockingErrors).toBe(true);
  });
});
