import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { EpisodeCutManifest, EpisodeSettings, QaFindings } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { MockAIProvider, ProviderError, fileStorage, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { frameLabel, sampleFrameTimes, srtTime, vttTime, type SegmentTiming } from '@docengine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { createEpisodeAssembleStage, type CutAssemblyRecord } from './assemble.ts';
import { CONNECTIVE_TIMING, MAX_DRY_JOIN_MS } from './presenter-spec.ts';
import { EPISODE_QA_VERSION, createEpisodeQaStage, parseCues, type Cue, type EpisodeQaDeps, type EpisodeQaFinding, type PresenterCoverage } from './qa.ts';
import { SCRIPTED_QA, TEST_NARRATOR, TEST_TARGET, createCut, narrateStoryRender, renderFrame, runFrameJob, seedEpisodeMedia, setFrameNarrator, type EpisodeMediaFixture } from './testing.ts';
import { runFfmpeg } from './tools.ts';
import { EPISODE_QA_NARRATOR_PROMPT_VERSION, EPISODE_QA_TASK, NARRATOR_BRAND_RULE, capReviewFrames, type VisionReviewOutput } from './vision-review.ts';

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

/**
 * A reviewer that is not the mock: testing.ts's scripted QA provider's price list (one priced model), answering every
 * review call with no findings and keeping the requests. A call is booked at SCRIPTED_QA.callUsd. Nothing leaves the process.
 */
class PricedReviewer implements AIProvider {
  readonly info = {
    kind: 'AI' as const,
    name: SCRIPTED_QA.name,
    mock: false,
    rates: [
      { provider: SCRIPTED_QA.name, model: SCRIPTED_QA.model, unit: 'INPUT_TOKENS' as const, usdPerUnit: SCRIPTED_QA.inputUsd },
      { provider: SCRIPTED_QA.name, model: SCRIPTED_QA.model, unit: 'OUTPUT_TOKENS' as const, usdPerUnit: SCRIPTED_QA.outputUsd },
    ],
  };
  readonly requests: ObjectGenerationRequest<unknown>[] = [];
  async generateText(): Promise<never> {
    throw new ProviderError(SCRIPTED_QA.name, 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.requests.push(req as ObjectGenerationRequest<unknown>);
    return { object: req.schema.parse({ findings: [] }), meta: { provider: SCRIPTED_QA.name, model: req.model ?? SCRIPTED_QA.model, mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 5000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

/**
 * The frame narration with `ms` of silence at each end of every block: takes as a voice returns them, with quiet
 * edges (the fixture's narration is one unbroken tone).
 */
async function quietEdges(f: EpisodeMediaFixture, ms: number) {
  const sec = (x: number) => (x / 1000).toFixed(3);
  const quiet = Object.values(f.narration.blocks)
    .flatMap((b) => [`between(t,${sec(b.startMs)},${sec(b.startMs + ms)})`, `between(t,${sec(b.endMs - ms)},${sec(b.endMs)})`])
    .join('+');
  const out = join(f.dir, 'frame-narration.quiet.wav');
  await runFfmpeg(['-hide_banner', '-v', 'error', '-y', '-i', f.narration.file, '-af', `volume=volume=0:enable='${quiet}'`, '-c:a', 'pcm_s16le', out]);
  await rename(out, f.narration.file);
}

/** An episode whose cut v1 is assembled (READY), with settings and planned lengths its seconds-long segments fit. */
async function setup(o: { quietEdgesMs?: number } = {}): Promise<{ f: EpisodeMediaFixture; cutId: string; manifest: Manifest }> {
  const dir = await mkdtemp(join(tmpdir(), 'episode-qa-'));
  dirs.push(dir);
  const f = await seedEpisodeMedia(db, { dir });
  if (o.quietEdgesMs) await quietEdges(f, o.quietEdgesMs);
  const framed = await renderFrame(db, f);
  if (framed.status !== 'SUCCEEDED') throw new Error(`The frame render failed: ${framed.error}`);
  const cut = await createCut(db, f);
  const job = await runFrameJob(db, f, 'EPISODE_ASSEMBLE', { episodeId: f.frame.episodeId, cutId: cut.id }, { EPISODE_ASSEMBLE: createEpisodeAssembleStage({ workDir: join(dir, 'work'), target: TEST_TARGET }) });
  if (job.status !== 'SUCCEEDED') throw new Error(`The assembly failed: ${job.error}`);
  await fit(cut.id);
  const ready = await db.episodeCut.findUniqueOrThrow({ where: { id: cut.id } });
  return { f, cutId: cut.id, manifest: ready.manifest as unknown as Manifest };
}

/** Each connective segment's narrated length in seconds, as its render recorded it: what its planned range is held against. */
async function narratedSec(m: EpisodeCutManifest): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const s of m.segments.filter((x) => x.role !== 'STORY')) out[s.key] = ((await db.mediaAsset.findUniqueOrThrow({ where: { id: s.assetId } })).metadata as { narrationMs: number }).narrationMs / 1000;
  return out;
}

/**
 * The episode's settings and its connective segments' planned lengths, fitted to the cut (the test's segments run
 * seconds where the channel's run minutes): the runtime window ± 10 s around the cut, the stories' minutes their own
 * lengths, each part planned at its narrated length ± 1 s; `o` overrides any of them.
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
  const narrated = await narratedSec(m);
  for (const s of m.segments.filter((x) => x.role !== 'STORY')) {
    const planned = o.planned?.[s.key] ?? { min: Math.floor(narrated[s.key]!) - 1, max: Math.ceil(narrated[s.key]!) + 1 };
    await db.episodeSegment.updateMany({ where: { episodeId: cut.episodeId, orderVersion: cut.orderVersion, segmentKey: s.key }, data: { plannedSec: json(planned) } });
  }
}

const qaDeps = (f: EpisodeMediaFixture, deps: Partial<EpisodeQaDeps> = {}) => ({ qaModel: QA_MODEL, workDir: join(f.dir, 'qa'), target: TEST_TARGET, frameWidth: 160, ...deps });
const qaJob = (f: EpisodeMediaFixture, cutId: string, reviewer: AIProvider = finds(), maxAttempts = 1, deps: Partial<EpisodeQaDeps> = {}, checkpoint?: unknown) =>
  runFrameJob(db, { frame: f.frame, providers: { ...f.providers, ai: reviewer } }, 'EPISODE_QA', { episodeId: f.frame.episodeId, cutId }, { EPISODE_QA: createEpisodeQaStage(qaDeps(f, deps)) }, { maxAttempts, checkpoint });

interface ReportDoc {
  overallScore: number;
  scoreUse: string;
  categoryScores: Record<string, number>;
  blockingErrors: (EpisodeQaFinding & { category: string; message: string; ref?: string })[];
  warnings: (EpisodeQaFinding & { category: string; message: string; ref?: string })[];
  areas: Record<string, number>;
  manifestHash: string;
  review: { status: string; model: string; calls: number; frames: number; sheets: number; framesSampled: number; framesLeftOut: number; failures: string[]; estimatedUsd: number; ceilingUsd: number };
  measured: { durationMs: number; segmentsMs: number; silence: { startMs: number; endMs: number }[]; captions: { cues: number; words: number; narrationWords: number }; loudness: { integratedLufs: number }; presenter?: PresenterCoverage };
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
  it('passes a clean cut and points it at its report; a re-run keeps the report, and a later cut of the same manifest borrows it', { timeout: 120_000 }, async () => {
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
    // A channel without the narrator on screen: no presenter fact, no presenter finding.
    expect(doc.measured.presenter).toBeUndefined();
    // The narration's pauses at the joins are silences of 1.2 s or more, excused as they run across a boundary.
    const joins = manifest.segments.slice(1).map((s) => s.offsetMs!);
    const pauses = doc.measured.silence.filter((r) => r.endMs - r.startMs >= 1200);
    expect(pauses.length).toBeGreaterThan(0);
    for (const r of pauses) expect(joins.some((j) => r.startMs <= j + 40 && r.endMs >= j - 40)).toBe(true);

    // One review call (the frames fit on 2 sheets, 3 per call) on the QA model: the sheets, each frame's label and the
    // words spoken there, the segment map, the approved claims and the brand rules.
    const labels = sampleFrameTimes(timelineOf(manifest), TEST_TARGET.fps).map(frameLabel);
    expect(doc.review).toEqual({ status: 'done', model: QA_MODEL, calls: 1, frames: labels.length, sheets: Math.ceil(labels.length / 12), framesSampled: labels.length, framesLeftOut: 0, framesLeftOutForPrice: 0, failures: [], estimatedUsd: 0, ceilingUsd: 1, frameCapUsd: 6, budgetRefused: false });
    // The scores are for display: the gate is hasBlockingErrors.
    expect(doc.scoreUse).toBe('display-only');
    expect(job.result).toMatchObject({ hasBlockingErrors: false, scoreUse: 'display-only', review: 'done', framesLeftOut: 0 });
    expect(reviewer.requests).toHaveLength(1);
    const [req] = reviewer.requests;
    expect(req).toMatchObject({ task: EPISODE_QA_TASK, model: QA_MODEL, schemaName: 'EpisodeFrameReview' });
    const message = req!.messages[0]!;
    expect(message.images?.map((i) => [i.mimeType, i.label])).toEqual(Array.from({ length: Math.ceil(labels.length / 12) }, (_, i) => ['image/jpeg', `SHEET ${i + 1}`]));
    for (const label of labels) expect(message.content).toContain(`- ${label}: "`);
    expect(message.content).toMatch(/- S1 \(story: ".+"\) 00:13–00:25/);
    expect(message.content).toContain('S1 C001: ');
    expect(message.content).toContain('In March 1892, the town hall clock of Veldmoor');
    expect(req!.system).toContain('Illustrated only');
    expect(req!.system).toContain('yellow casing');
    expect(req!.system).not.toContain(NARRATOR_BRAND_RULE);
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

  it('has no join silent for 2 s when nothing plays under it: a dry tail is shortened, the takes\' quiet edges and all', { timeout: 120_000 }, async () => {
    // The fixture has no music, and here every take has 150 ms of silence at each end.
    const { f, cutId, manifest } = await setup({ quietEdgesMs: 150 });
    const job = await qaJob(f, cutId);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const { report, doc } = await reportOf(cutId);
    expect(of(doc, 'silence')).toEqual([]);
    expect(report.hasBlockingErrors).toBe(false);

    // The cold open's closing beat into the introduction: the take's edge, the beat (0.8 s where its own is 1.5 s), the
    // lead-in and the next take's edge.
    const closer = MAX_DRY_JOIN_MS - CONNECTIVE_TIMING.leadMs;
    expect(closer).toBe(800);
    const join = at(manifest, 'INTRO').offsetMs!;
    const across = (ms: number) => doc.measured.silence.find((r) => r.startMs <= ms && r.endMs >= ms);
    const dry = across(join)!;
    const length = dry.endMs - dry.startMs;
    expect(Math.abs(length - (150 + MAX_DRY_JOIN_MS + 150))).toBeLessThanOrEqual(80);
    // With the closing beat at its own length the same join would have been over QA's 2.0 s block.
    expect(length + (CONNECTIVE_TIMING.closerMs - closer)).toBeGreaterThanOrEqual(2000);
    // The introduction and the transition end on a sting tail and join a story whose narration starts at once.
    for (const key of ['S1', 'S2']) {
      const run = across(at(manifest, key).offsetMs!)!;
      expect(Math.abs(run.endMs - run.startMs - (150 + MAX_DRY_JOIN_MS)), key).toBeLessThanOrEqual(80);
    }
    expect(Math.max(...doc.measured.silence.map((r) => r.endMs - r.startMs))).toBeLessThan(1700);
  });

  it('holds the master to each picture and sound threshold; black inside a join window only warns', { timeout: 120_000 }, async () => {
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
    const pictureArgs = [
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
    ];

    // The sound: 2.5 s of silence in S1, 1.5 s in S2 away from any join, the whole 3 dB quiet, and a click in INTRO.
    const sound = join(f.dir, 'sound.mp4');
    const muted = [
      [s1.offsetMs! + 4000, s1.offsetMs! + 6500],
      [s2.offsetMs! + 6000, s2.offsetMs! + 7500],
    ];
    // (The click goes where the narration is loud: the stories' test tone is 20 dB under it.)
    const click = intro.offsetMs! + 3000;
    const soundArgs = [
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
    ];

    // The streams: 4:4:4 picture, 44.1 kHz mono sound, 0.1 s shorter than the picture, the whole 0.5 s short.
    const streams = join(f.dir, 'streams.mp4');
    const length = manifest.segments.reduce((n, s) => n + s.durationMs!, 0);
    const streamsArgs = ['-i', base.master, '-map', '0:v', '-map', '0:a', '-t', sec(length - 500), ...H264.map((a) => (a === 'yuv420p' ? 'yuv444p' : a === 'high' ? 'high444' : a)), '-af', `atrim=0:${sec(length - 600)}`, '-c:a', 'aac', '-b:a', '192k', '-ar', '44100', '-ac', '1', streams];
    await Promise.all([pictureArgs, soundArgs, streamsArgs].map((args) => ffmpeg(...args)));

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

  it('holds the cut to its running order, the format and the narration: coverage, lengths, segment sound and captions', { timeout: 120_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    const base = await baseFiles(f, cutId);
    const run = async (cut: { id: string }) => {
      const job = await qaJob(f, cut.id);
      expect(job.status, job.error ?? '').toBe('SUCCEEDED');
      return (await reportOf(cut.id)).doc;
    };

    const cues = parseCues(await readFile(base.srt, 'utf8'));
    const words = cues.reduce((n, c) => n + c.text.split(/\s+/).length, 0);
    const end = manifest.segments.reduce((n, s) => n + s.durationMs!, 0);

    // One cut out of line with its records and the episode's plans: a segment's own sound against its picture (300 ms
    // apart blocks, 150 ms warns, none at all blocks); the stories under the format's floor; the runtime window
    // missed; parts outside their plans (by more than 25% blocks, within it warns); the captions four words short of
    // the narration (between 0.5% and 2%: a warning).
    const narrated = await narratedSec(manifest);
    const d = (key: string) => narrated[key]!;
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
    expect(cues[3]!.text.split(/\s+/).length).toBeGreaterThan(4);
    const short = cues.map((c, i) => (i === 3 ? { ...c, text: c.text.split(/\s+/).slice(4).join(' ') } : c));
    const shortSrt = join(f.dir, 'short.srt');
    const shortVtt = join(f.dir, 'short.vtt');
    await writeFile(shortSrt, toSrtText(short));
    await writeFile(shortVtt, toVttText(short));
    const lines = await run(
      await variantCut(f, cutId, {
        srt: shortSrt,
        vtt: shortVtt,
        manifest: (m) => {
          const rec = (key: string) => m.assembly.segments.find((s) => s.key === key)!;
          rec('S1').audioMs = at(m, 'S1').durationMs! + 300;
          rec('T1').audioMs = at(m, 'T1').durationMs! - 150;
          rec('INTRO').audioMs = null;
        },
      }),
    );
    expect(brief(lines.blockingErrors)).toEqual([
      'runtime blocking ASSEMBLY ',
      'segment-av blocking ASSEMBLY INTRO',
      'segment-av blocking ASSEMBLY S1',
      'part-length blocking INTRO INTRO',
      'story-length blocking S1 S1',
      'story-length blocking S2 S2',
      'part-length blocking CONCLUSION CONCLUSION',
    ]);
    expect(brief(lines.warnings)).toEqual(['segment-av warning ASSEMBLY T1', 'part-length warning COLD_OPEN COLD_OPEN', 'part-length warning T1 T1', 'captions warning ASSEMBLY ']);
    expect(all(lines).find((x) => x.check === 'story-length')).toMatchObject({ measured: at(manifest, 'S1').durationMs, threshold: 0.25 * 60_000 * 0.9 });
    // A part is held by its narrated length (its render adds a lead-in and a tail the plan does not count).
    expect(all(lines).find((x) => x.check === 'part-length' && x.segmentKey === 'CONCLUSION')).toMatchObject({ measured: d('CONCLUSION') * 1000, threshold: Math.round(d('CONCLUSION') * 1.5 * 1000 * 0.75) });
    expect(d('CONCLUSION') * 1000).toBeLessThan(at(manifest, 'CONCLUSION').durationMs!);
    expect(lines.warnings.find((x) => x.check === 'captions')).toMatchObject({ measured: +(4 / words).toFixed(4), threshold: 0.005 });
    expect(lines.areas).toMatchObject({ sync: 0, structure: 0, captions: 90, picture: 100, sound: 100, visuals: 100 });
    await fit(cutId);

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

    // Captions: a cue past the end, two overlapping, two cues' words gone (more than 2%), the WebVTT no longer the SRT.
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
  });

  it('holds a title flash by its whole length, as the episode opens (KI-516)', { timeout: 120_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    const run = async (cut: { id: string }) => {
      const job = await qaJob(f, cut.id);
      expect(job.status, job.error ?? '').toBe('SUCCEEDED');
      return (await reportOf(cut.id)).doc;
    };
    // The cold open planned around its whole length: its narration alone is well under the range.
    const segment = at(manifest, 'COLD_OPEN').durationMs! / 1000;
    const narrated = (await narratedSec(manifest)).COLD_OPEN!;
    expect(narrated).toBeLessThan(segment - 1);
    await fit(cutId, { planned: { COLD_OPEN: { min: segment - 0.2, max: segment + 1 } } });
    const coldOpen = (doc: ReportDoc) => all(doc).filter((x) => x.check === 'part-length' && x.segmentKey === 'COLD_OPEN');
    // A teaser is held by its narration: outside the range.
    expect(coldOpen(await run(await variantCut(f, cutId)))).toHaveLength(1);
    // The same cut of an episode that opens on its title: the flash is in its range, nothing is said.
    const cut = await db.episodeCut.findUniqueOrThrow({ where: { id: cutId }, include: { episode: true } });
    const settings = EpisodeSettings.parse(cut.episode.settings);
    const parts = settings.format.parts.map((p) => (p.part === 'COLD_OPEN' ? { ...p, style: 'TITLE_FLASH' as const } : p));
    expect(parts.some((p) => p.part === 'COLD_OPEN')).toBe(true);
    await db.episode.update({ where: { id: cut.episodeId }, data: { settings: json({ ...settings, format: { ...settings.format, parts } }) } });
    expect(coldOpen(await run(await variantCut(f, cutId)))).toEqual([]);
  });

  it('measures the presenter’s time on screen where the channel has the narrator, and warns below its floor', { timeout: 120_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    // The narrator in this test only: S1 rendered with him on screen all through, S2 without him (rendered before he was on).
    await setFrameNarrator(db, f.frame.frameProjectId, { ...TEST_NARRATOR, minCoverage: 0 });
    const s1 = f.renders.S1!;
    await narrateStoryRender(db, s1, { key: 'S1', windows: [{ fromMs: 0, toMs: s1.durationMs }] });
    const reviewer = finds();
    const job = await qaJob(f, cutId, reviewer);
    expect(job.status, job.error ?? '').toBe('SUCCEEDED');
    const { doc } = await reportOf(cutId);
    // The reviewer is told he narrates from the corner, at the narrator prompt's version.
    expect(reviewer.requests[0]!.system).toContain(`- ${NARRATOR_BRAND_RULE}`);
    expect((await db.providerCall.findMany({ where: { jobId: job.id } })).map((c) => (c.request as { promptVersion?: number }).promptVersion)).toEqual([EPISODE_QA_NARRATOR_PROMPT_VERSION]);

    // His full-frame scenes from each frame segment's report, the stories' narrator time from their renders' reports.
    const durationOf = (key: string) => at(manifest, key).durationMs!;
    const presenterMs = async (key: string) => {
      const meta = (await db.mediaAsset.findUniqueOrThrow({ where: { id: at(manifest, key).assetId } })).metadata as { report: { scenes: { template: string; startMs: number; endMs: number }[] } };
      return meta.report.scenes.filter((x) => x.template === 'presenter').reduce((n, x) => n + Math.min(x.endMs, durationOf(key)) - x.startMs, 0);
    };
    let fullFrameMs = 0;
    for (const s of manifest.segments.filter((x) => x.role !== 'STORY')) fullFrameMs += await presenterMs(s.key);
    const episodeMs = manifest.segments.reduce((n, s) => n + s.durationMs!, 0);
    const storiesMs = Math.min(s1.durationMs, durationOf('S1'));
    expect(doc.measured.presenter).toMatchObject({
      coverage: +((fullFrameMs + storiesMs) / episodeMs).toFixed(4),
      target: TEST_NARRATOR.targetCoverage,
      min: 0,
      episodeMs,
      onMs: fullFrameMs + storiesMs,
      fullFrameMs,
      storiesMs,
      // The cold open was rendered before he was on: no narrator over its clips.
      coldOpenMs: 0,
      unmeasured: ['S2'],
    });
    expect(doc.measured.presenter!.segments.find((x) => x.key === 'INTRO')).toMatchObject({ share: 1 });
    // At or above the floor: a fact, no finding.
    expect(of(doc, 'presenter-coverage')).toEqual([]);

    // A floor above it: a warning aimed at the episode, never blocking.
    await setFrameNarrator(db, f.frame.frameProjectId, { ...TEST_NARRATOR, targetCoverage: 0.95, minCoverage: 0.95 });
    const v2 = await variantCut(f, cutId);
    expect((await qaJob(f, v2.id)).status).toBe('SUCCEEDED');
    const warned = (await reportOf(v2.id)).doc;
    expect(of(warned, 'presenter-coverage')).toEqual(['presenter-coverage warning EPISODE ']);
    expect(warned.blockingErrors.filter((x) => x.check === 'presenter-coverage')).toEqual([]);
    expect(warned.warnings.find((x) => x.check === 'presenter-coverage')).toMatchObject({ area: 'visuals', measured: doc.measured.presenter!.coverage, threshold: 0.95 });
  });

  it('blocks on brand findings only, and fails closed when the reviewer does not answer', { timeout: 120_000 }, async () => {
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
      // A frame that names no segment of the episode: a warning aimed at EPISODE, never at QA.
      ['other', 'EPISODE', null],
    ]);
    expect(all(doc).some((x) => x.target === 'QA')).toBe(false);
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

    // A blocking brand finding whose frame nobody can place: no segment could be fixed for it, so the review counts as
    // not answered. It blocks through the one finding aimed at QA, and the finding itself is a warning aimed at EPISODE.
    const lost = await variantCut(f, cutId);
    const nowhere = finds([{ frame: 'the second frame of sheet 1', kind: 'photoreal', severity: 'blocking', detail: 'A photograph.' }]);
    const unplaced = await qaJob(f, lost.id, nowhere);
    expect(unplaced.status, unplaced.error ?? '').toBe('SUCCEEDED');
    const open = await reportOf(lost.id);
    expect(open.doc.review).toMatchObject({ status: 'failed', calls: 1, failures: ['call 1 (sheets 1–2): 1 blocking finding(s) name a frame the episode does not have ("the second frame of sheet 1")'] });
    expect(open.doc.blockingErrors.map((x) => [x.check, x.target])).toEqual([['vision-review', 'QA']]);
    expect(open.doc.warnings.map((x) => [x.check, x.kind, x.target])).toEqual([['vision', 'photoreal', 'EPISODE']]);
    // Its report is never lent to a later cut of the same manifest: that cut is reviewed itself.
    const twin = await variantCut(f, cutId);
    await db.episodeCut.update({ where: { id: twin.id }, data: { manifestHash: lost.manifestHash } });
    const own = finds();
    expect((await qaJob(f, twin.id, own)).result).not.toHaveProperty('reused');
    expect(own.requests).toHaveLength(1);
    // QA again on the cut reviews again; the same finding with a label that reads as its frame blocks at its segment.
    const placed = finds([{ frame: `${label('S2', 1)} (top left)`, kind: 'photoreal', severity: 'blocking', detail: 'A photograph.' }]);
    expect((await qaJob(f, lost.id, placed)).result).toMatchObject({ review: 'done', hasBlockingErrors: true });
    expect(placed.requests).toHaveLength(1);
    const fixed = await reportOf(lost.id);
    expect(fixed.report.id).toBe(open.report.id);
    expect(fixed.doc.blockingErrors.map((x) => [x.check, x.target, x.atMs])).toEqual([['vision', 'S2', samples.filter((s) => s.segmentKey === 'S2')[1]!.atMs]]);
  });

  it('holds the review to a price, a dollar ceiling and a frame cap, and refuses what it cannot check', { timeout: 120_000 }, async () => {
    const { f, cutId, manifest } = await setup();
    const reviewer = new PricedReviewer();
    const sampled = sampleFrameTimes(timelineOf(manifest), TEST_TARGET.fps);
    const ledger = (jobId: string) => db.providerCall.findMany({ where: { jobId, kind: 'AI' }, select: { costBasis: true, estimatedCostUsd: true, isMock: true, request: true } });

    // A QA model with no price: no call is made, and the review fails closed saying so.
    const unpriced = await qaJob(f, cutId, reviewer, 1, { qaModel: 'unlisted-qa-model' });
    expect(unpriced.status, unpriced.error ?? '').toBe('SUCCEEDED');
    const first = await reportOf(cutId);
    expect(first.report.hasBlockingErrors).toBe(true);
    expect(first.doc.review).toMatchObject({ status: 'failed', budgetRefused: true, calls: 0, estimatedUsd: 0, ceilingUsd: 1, frameCapUsd: 6 });
    // A failure of price is its own finding, aimed at EPISODE: running QA again would clear nothing, so QA is not its target.
    expect(first.doc.blockingErrors.map((x) => [x.check, x.target, x.severity])).toEqual([['vision-review-budget', 'EPISODE', 'blocking']]);
    expect(unpriced.result).toMatchObject({ hasBlockingErrors: true, review: 'failed', reviewBudgetRefused: true });
    expect(first.doc.blockingErrors[0]!.detail).toContain('the reviewer could not be priced: unlisted-qa-model has no price with the AI provider, and a call that cannot be priced is never made');
    expect(await ledger(unpriced.id)).toEqual([]);

    // A ceiling the review does not fit: it is not started, and the report says what it would have cost.
    const over = await qaJob(f, cutId, reviewer, 1, { qaModel: SCRIPTED_QA.model, maxReviewCostUsd: 0.001 });
    expect(over.status, over.error ?? '').toBe('SUCCEEDED');
    const second = await reportOf(cutId);
    expect(second.doc.review).toMatchObject({ status: 'failed', budgetRefused: true, calls: 0, ceilingUsd: 0.001 });
    expect(second.doc.blockingErrors.map((x) => [x.check, x.target])).toEqual([['vision-review-budget', 'EPISODE']]);
    expect(second.doc.blockingErrors[0]!.detail).toMatch(/the review was not started: its 1 call\(s\) are estimated at \$0\.\d{4} together, and this QA has spent \$0\.0000 of the \$0\.0010 its review may cost/);
    expect(reviewer.requests).toHaveLength(0);

    // The frame project's cap counts as it does for the frame render: everything the project has spent, not this job alone.
    const capped0 = await qaJob(f, cutId, reviewer, 1, { qaModel: SCRIPTED_QA.model, frameCapUsd: () => 0.01 });
    expect(capped0.status, capped0.error ?? '').toBe('SUCCEEDED');
    const atCap = await reportOf(cutId);
    expect(atCap.doc.review).toMatchObject({ status: 'failed', budgetRefused: true, calls: 0, ceilingUsd: 1, frameCapUsd: 0.01 });
    expect(atCap.doc.blockingErrors.map((x) => [x.check, x.target])).toEqual([['vision-review-budget', 'EPISODE']]);
    expect(atCap.doc.blockingErrors[0]!.detail).toMatch(/the review was not started: its 1 call\(s\) are estimated at \$0\.\d{4} together, and the frame project has spent \$0\.\d{4} of its cap of \$0\.0100/);
    expect(reviewer.requests).toHaveLength(0);

    // Under the default ceiling, with the frames capped at 6: they are sampled evenly across the cut, the rest are
    // counted in the report, and the call is estimated before it is made and priced in the ledger.
    const capped = await qaJob(f, cutId, reviewer, 1, { qaModel: SCRIPTED_QA.model, maxReviewFrames: 6 });
    expect(capped.status, capped.error ?? '').toBe('SUCCEEDED');
    expect(sampled.length).toBeGreaterThan(6);
    expect(capped.result).toMatchObject({ hasBlockingErrors: false, review: 'done', framesLeftOut: sampled.length - 6 });
    const third = await reportOf(cutId);
    expect(third.report.id).toBe(first.report.id);
    expect(third.doc.review).toMatchObject({ status: 'done', model: SCRIPTED_QA.model, calls: 1, sheets: 1, frames: 6, framesSampled: sampled.length, framesLeftOut: sampled.length - 6, failures: [], ceilingUsd: 1 });
    expect(third.doc.review.estimatedUsd).toBeGreaterThan(0.02);
    expect(reviewer.requests).toHaveLength(1);
    const { kept } = capReviewFrames(sampled, 6);
    const shown = reviewer.requests[0]!.messages[0]!.content;
    for (const x of sampled) expect(shown.includes(`- ${frameLabel(x)}: "`)).toBe(kept.includes(x));
    expect([kept[0]!.segmentKey, kept.at(-1)!.segmentKey]).toEqual(['COLD_OPEN', 'CONCLUSION']);
    const rows = await ledger(capped.id);
    expect(rows.map((c) => [c.costBasis, Number(c.estimatedCostUsd), c.isMock])).toEqual([['ESTIMATED', SCRIPTED_QA.callUsd, false]]);
    expect((rows[0]!.request as { estimatedUsd: number }).estimatedUsd).toBe(third.doc.review.estimatedUsd);

    // KI-969: the answer is kept with the job. Where the try ended before its report was written, the next one (or a
    // Retry, which takes the checkpoint over) looks at the same frames and pays for nothing again.
    await db.episodeCut.update({ where: { id: cutId }, data: { qaReportId: null } });
    await db.qaReport.deleteMany({ where: { episodeCutId: cutId } });
    const carried = await qaJob(f, cutId, reviewer, 1, { qaModel: SCRIPTED_QA.model, maxReviewFrames: 6 }, capped.checkpoint);
    expect(carried.status, carried.error ?? '').toBe('SUCCEEDED');
    expect(reviewer.requests).toHaveLength(1);
    expect(await ledger(carried.id)).toEqual([]);
    expect((await reportOf(cutId)).doc).toEqual(third.doc);

    // A segment whose sound length the cut does not record: said, per segment, never passed over.
    const partial = await variantCut(f, cutId, {
      manifest: (m) => {
        m.assembly.segments = m.assembly.segments.filter((s) => s.key !== 'T1');
      },
    });
    expect((await qaJob(f, partial.id)).status).toBe('SUCCEEDED');
    const unrecorded = (await reportOf(partial.id)).doc;
    expect(brief(all(unrecorded))).toEqual(['segment-av warning ASSEMBLY T1']);
    expect(unrecorded.warnings[0]!.detail).toBe('the cut records no sound length for T1: its sound was not checked against its picture');

    // A manifest that names a file that is not the episode's: refused before anything is fetched or reviewed.
    const foreign = randomUUID();
    await db.mediaAsset.create({ data: { id: foreign, projectId: null, kind: 'VIDEO_CLIP', storageKey: `test/qa/${foreign}.mp4`, mimeType: 'video/mp4', sizeBytes: 1, provider: 'test', isMock: true } });
    const stray = await variantCut(f, cutId, { manifest: (m) => void (at(m, 'T1').assetId = foreign) });
    const refused = await qaJob(f, stray.id, reviewer, 2, { qaModel: SCRIPTED_QA.model });
    expect(refused).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(refused.error).toContain(`T1's asset ${foreign} is not this episode's (it is no project's): the manifest is refused`);
    expect(reviewer.requests).toHaveLength(1);

    // A frame project without a channel has no brand rules to hold the frames to: QA is refused, never run without them.
    const blank = await variantCut(f, cutId);
    await db.project.update({ where: { id: f.frame.frameProjectId }, data: { channelId: null, channelGuideId: null } });
    const unfit = await qaJob(f, blank.id, reviewer, 2, { qaModel: SCRIPTED_QA.model });
    expect(unfit).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(unfit.error).toContain("The frame project's channel guide cannot be read (");
    await db.project.update({ where: { id: f.frame.frameProjectId }, data: { format: null } });
    const ruleless = await qaJob(f, blank.id, reviewer, 2, { qaModel: SCRIPTED_QA.model });
    expect(ruleless).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(ruleless.error).toContain('The frame project belongs to no channel: there are no brand rules to review the cut against');
    expect(reviewer.requests).toHaveLength(1);
  });
});
