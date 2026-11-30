import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  AnimationRenderJobInput,
  CAST_SET_PAINT_SIZE,
  CAST_SPRITE_SIZE,
  RenderStageParams,
  roundUsd,
  type AnimationCheck,
  type AnimationRenderReport,
  type RenderSpec,
} from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { EVENT, NonRetryableError, isRetryable, type StageContext, type StageHandler } from '@docengine/pipeline';
import { ImageRefusedError, ProviderError, buildAssetKey, type ReasoningEffort } from '@docengine/providers';
import { mixAudio, muxVideo, probeVideo, renderVideo, type MusicCue as MixCue } from '@docengine/render';
import { StepCheckpoint } from '@docengine/story/shared';
import { z } from 'zod';
import { CastLibrary } from '../cast/service.ts';
import { planMusicCues } from '../music/cues.ts';
import { eligibleTracks } from '../music/library.ts';
import { loadRenderInputs, sections, type RenderInputs } from './inputs.ts';
import { CHOREOGRAPHY_MAX_TOKENS, aiCallUsd } from './estimate.ts';
import { ensureMotion, finalizeStage, spritesOf } from './motion.ts';
import { choreographed, planScenes, type PlannedScene } from './plan.ts';
import { CHOREOGRAPHY_PROMPT_VERSION, choreographyPrompt, choreographySystemPrompt } from './prompts.ts';
import { ChoreographyOutput } from './schemas.ts';
import { NARRATION_FILE, assembleSpec, type SpecScene } from './spec.ts';
import { needOfPath, type CastNeed } from './types.ts';

/**
 * ANIMATION_RENDER (a side job; never moves the project): an approved
 * storyboard version → a finished cut-out cartoon MP4.
 *
 *   choreograph (one AI call per section, checkpointed) → plan (pure)
 *     → ensure cast (paid images through the ledger, under the ceiling)
 *     → sprites and sets into a temp public dir → render (Remotion; the
 *       silent MP4 checkpointed in storage) → narration from storage →
 *       music stems → mix with cues and words (checkpointed) → mux
 *     → ffprobe → automatic checks → MP4 stored (VIDEO_CLIP) → the
 *       animation_renders row (spec, report, asset).
 *
 * The ceiling is the request's maxCostUsd (≤ ANIMATION_MAX_COST_USD): before
 * each paid call, the render's recorded spend (all its jobs) plus that
 * call's estimate must stay under it; a call that would not is not made (a
 * section is then simply staged, an image's elements are left out) and the
 * report says so. The checks never block the stored video: they are the
 * report a person reads before watching.
 */

export interface AnimationRenderConfig {
  /** Production 1920×1080; tests render smaller. */
  width: number;
  height: number;
  effort: ReasoningEffort;
  maxTokens: number;
  /** The provider's default model when unset. */
  model?: string;
  /** The pinned assembly's narration as one audio file (the voice engine's assembled audio). */
  narrationAudio: (assemblyId: string) => Promise<{ bytes: Uint8Array; mimeType: string; mock: boolean }>;
  /** Remotion tabs at once (default: the CPU count). */
  concurrency?: number;
  browserExecutable?: string;
  titleMs?: number;
}

export const DEFAULT_ANIMATION_RENDER_CONFIG: Omit<AnimationRenderConfig, 'narrationAudio'> = { width: 1920, height: 1080, effort: 'medium', maxTokens: CHOREOGRAPHY_MAX_TOKENS };

export function createAnimationRenderStage(config: Partial<Omit<AnimationRenderConfig, 'narrationAudio'>> & Pick<AnimationRenderConfig, 'narrationAudio'>): StageHandler {
  const cfg: AnimationRenderConfig = { ...DEFAULT_ANIMATION_RENDER_CONFIG, ...config };
  return { type: 'ANIMATION_RENDER', mock: false, run: (ctx) => new RenderRun(ctx, cfg).run() };
}

const Called = z.object({ output: ChoreographyOutput.nullable(), model: z.string().nullable(), note: z.string().nullable() });
const ffmpegBin = () => process.env.FFMPEG_PATH ?? 'ffmpeg';
const AUDIO_EXT: Record<string, string> = { 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3', 'audio/flac': 'flac', 'audio/ogg': 'ogg' };

function runFfmpeg(args: readonly string[], signal?: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn(ffmpegBin(), args, { stdio: ['ignore', 'ignore', 'pipe'], signal });
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', rej);
    child.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-4).join('\n')}`))));
  });
}

/** The narration placed on the output timeline: shifted by the title card (or cut at the front), padded or cut to the length, 48 kHz stereo WAV. */
export const narrationArgs = (src: string, out: string, offsetMs: number, durationMs: number) => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-i',
  src,
  '-af',
  `${offsetMs >= 0 ? `adelay=delays=${offsetMs}:all=1` : `atrim=start=${(-offsetMs / 1000).toFixed(3)},asetpts=N/SR/TB`},apad`,
  '-t',
  (durationMs / 1000).toFixed(3),
  '-ar',
  '48000',
  '-ac',
  '2',
  out,
];

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

class RenderRun {
  private steps!: StepCheckpoint<string>;
  private readonly stepsMs: Record<string, number> = {};
  private input!: AnimationRenderJobInput;

  constructor(
    private readonly ctx: StageContext,
    private readonly cfg: AnimationRenderConfig,
  ) {}

  async run(): Promise<Record<string, unknown>> {
    const { ctx } = this;
    const parsed = AnimationRenderJobInput.safeParse(ctx.job.input ?? {});
    if (!parsed.success) throw new NonRetryableError(`The render job's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    this.input = parsed.data;
    const row = await ctx.db.animationRender.findUnique({ where: { id: this.input.renderId } });
    if (!row || row.projectId !== ctx.project.id) throw new NonRetryableError(`Render ${this.input.renderId} is not this project's`);
    await ctx.db.animationRender.update({ where: { id: row.id }, data: { status: 'RUNNING', jobId: ctx.job.id, startedAt: new Date(), error: null } });
    try {
      return await this.work();
    } catch (err) {
      const final = !isRetryable(err) || ctx.job.attempts >= ctx.job.maxAttempts;
      const message = err instanceof Error ? err.message : String(err);
      await ctx.db.animationRender.update({ where: { id: row.id }, data: final ? { status: 'FAILED', error: message, finishedAt: new Date() } : { status: 'QUEUED', error: `Retrying: ${message}` } });
      throw err;
    }
  }

  private async timed<T>(step: string, fn: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      this.stepsMs[step] = (this.stepsMs[step] ?? 0) + (Date.now() - t0);
    }
  }

  /** The render's recorded spend (every job of it), by provider kind. */
  private async spent(): Promise<{ total: number; ai: number; image: number }> {
    const rows = await this.ctx.db.$queryRaw<{ kind: string; spent: string | null }[]>`
      SELECT pc.kind::text AS kind, SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd))::text AS spent
      FROM provider_calls pc JOIN jobs j ON j.id = pc.job_id
      WHERE j.type = 'ANIMATION_RENDER' AND j.input->>'renderId' = ${this.input.renderId}
      GROUP BY pc.kind`;
    const by = (k: string) => Number(rows.find((r) => r.kind === k)?.spent ?? 0);
    const total = rows.reduce((n, r) => n + Number(r.spent ?? 0), 0);
    return { total: roundUsd(total), ai: roundUsd(by('AI')), image: roundUsd(by('IMAGE')) };
  }

  /** Whether a paid call estimated at `usd` still fits under the ceiling. */
  private async fits(usd: number | null): Promise<boolean> {
    this.ctx.signal.throwIfAborted();
    const { total } = await this.spent();
    return total + (usd ?? 0) <= this.input.maxCostUsd + 1e-9;
  }

  private async work(): Promise<Record<string, unknown>> {
    const { ctx, cfg, input } = this;
    const started = Date.now();
    const inputs = await this.timed('inputs', () => loadRenderInputs(ctx.db, { projectId: ctx.project.id, storyboardId: input.storyboardId, version: input.version })).catch((err: unknown) => {
      throw err instanceof Error && 'httpStatus' in err ? new NonRetryableError(err.message) : err;
    });
    if (inputs.storyboard.row.status !== 'APPROVED') throw new NonRetryableError(`Storyboard v${input.version} is ${inputs.storyboard.row.status}, not approved: only an approved version is rendered`);
    if (!inputs.storyboard.row.voiceAssemblyId) throw new NonRetryableError(`Storyboard v${input.version}'s narration no longer exists`);
    const staged = inputs.shots.filter(choreographed);
    const parts = sections(staged);
    this.steps = new StepCheckpoint(ctx, [...parts.map((p) => `choreograph.${p.key}`), 'render', 'mix'], CHOREOGRAPHY_PROMPT_VERSION);
    if (!(await this.steps.load())) await ctx.progress('Saved progress from another version of the animation engine was ignored; starting again');
    const title = ctx.project.title;
    await ctx.progress(
      `Animated render of storyboard v${input.version}: ${inputs.shots.length} shot(s), ${staged.length} staged as cartoon scenes in ${parts.length} section(s); channel ${inputs.guide.channelSlug} guide v${inputs.guide.version}; ceiling $${input.maxCostUsd}`,
      { renderId: input.renderId, shots: inputs.shots.length, staged: staged.length, sections: parts.length, guideVersion: inputs.guide.version },
    );

    // 1. Choreography: one call per section.
    const outputs = await this.timed('choreograph', async () => {
      const out: (ChoreographyOutput | null)[] = [];
      for (const part of parts) out.push(await this.choreograph(part.key, part.shots, inputs, title));
      return out;
    });

    // 2. Plan (pure), 3. the cast the scenes need.
    const plan = planScenes({ shots: inputs.shots, subjects: inputs.subjects, words: inputs.words, guide: inputs.guide.content, cast: inputs.cast }, outputs);
    const cast = await this.timed('cast', () => this.ensureCast(plan.scenes));
    await ctx.progress(`Cast: ${cast.created.length} new library item(s) generated, ${cast.missing.length} missing`, { step: 'cast', created: cast.created, missing: cast.missing });

    // 4. Final scenes: sprites the job has, then something moving at least every maxStaticHoldMs.
    const maxHold = inputs.guide.content.pacing.maxStaticHoldMs;
    const stills: AnimationRenderReport['stillCheck']['scenes'] = [];
    const reports: AnimationRenderReport['scenes']['list'] = [];
    const fallbacks: AnimationRenderReport['fallbacks'] = [];
    const final: SpecScene[] = plan.scenes.map((s) => {
      if (s.template !== 'stage') {
        reports.push({ id: s.id, shotKey: s.shotKey, template: s.template, source: s.source, startMs: 0, endMs: 0, notes: s.notes });
        return { id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: s.template, params: s.params };
      }
      const f = finalizeStage(s, (p) => cast.available.has(p));
      const m = ensureMotion(f.params, s.endMs - s.startMs, maxHold);
      stills.push({ id: s.id, longestStillMs: m.longestStillMs, ok: m.longestStillMs <= maxHold, fixed: m.fixed });
      if (f.fallbackReasons.length && f.source === 'fallback') fallbacks.push({ shotKey: s.shotKey ?? s.id, reasons: f.fallbackReasons });
      reports.push({ id: s.id, shotKey: s.shotKey, template: 'stage', source: f.source, startMs: 0, endMs: 0, notes: [...s.notes, ...f.notes, ...(m.fixed ? [`camera punch-ins or idle hops added: the longest still stretch is now ${m.longestStillMs} ms`] : [])] });
      return { id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: 'stage', params: m.params };
    });
    const assembled = assembleSpec({ scenes: final, shots: inputs.shots, words: inputs.words, title: { text: ctx.project.title, subtitle: ctx.project.workingTitle ?? ctx.project.topic }, width: cfg.width, height: cfg.height, titleMs: cfg.titleMs });
    const spec = assembled.spec;
    for (const r of reports) {
      const s = spec.scenes.find((x) => x.id === r.id)!;
      r.startMs = s.startMs;
      r.endMs = s.endMs;
    }
    reports.unshift({ id: 'title', shotKey: null, template: 'motion', source: 'title', startMs: 0, endMs: spec.scenes[0]!.endMs, notes: [] });
    const specHash = sha(spec);

    // 5. Files: sprites and sets, sourced images, the narration, the music.
    const dir = await mkdtemp(join(tmpdir(), 'docengine-animation-'));
    try {
      const pub = join(dir, 'public');
      await this.timed('files', async () => {
        for (const [path, key] of cast.files) await this.download(key, join(pub, path));
        for (const [path, a] of inputs.sourced) await this.download(a.storageKey, join(pub, path));
      });

      // 6. The silent render (checkpointed in storage).
      const silentKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId: `${input.renderId}-silent`, ext: 'mp4' });
      const silent = join(dir, 'silent.mp4');
      const RenderStep = z.object({ specHash: z.literal(specHash), storageKey: z.string(), frames: z.number(), framesPerSecond: z.number(), renderMs: z.number(), bundleMs: z.number() });
      let rendered = false;
      const render = await this.timed('render', () =>
        this.steps.step('render', RenderStep, async () => {
          rendered = true;
          await ctx.progress(`Rendering ${spec.scenes.length} scenes, ${(spec.durationMs / 1000).toFixed(1)} s at ${spec.width}×${spec.height}`, { step: 'render' });
          let reported = 0;
          const r = await renderVideo(spec, {
            outFile: silent,
            publicDir: pub,
            signal: ctx.signal,
            ...(cfg.concurrency ? { concurrency: cfg.concurrency } : {}),
            ...(cfg.browserExecutable ? { browserExecutable: cfg.browserExecutable } : {}),
            onProgress: (p) => {
              const tenth = Math.floor(p.progress * 10);
              if (tenth > reported && tenth < 10) {
                reported = tenth;
                void ctx.progress(`Rendering: ${tenth * 10}% (${p.renderedFrames}/${p.totalFrames} frames)`, { step: 'render', progress: p.progress }).catch(() => undefined);
              }
            },
          });
          await ctx.providers.storage.put(silentKey, await readFile(silent), { contentType: 'video/mp4', metadata: { render: input.renderId } });
          return { specHash, storageKey: silentKey, frames: r.frames, framesPerSecond: r.framesPerSecond, renderMs: r.renderMs, bundleMs: r.bundleMs };
        }),
      );
      if (!rendered) {
        await ctx.progress('Rendering: the silent video of an earlier attempt is reused', { step: 'render', reused: true });
        await this.download(render.storageKey, silent);
      }

      // 7. Narration on the output timeline, the music cue plan and its stems, the mix (checkpointed).
      const tracks = await eligibleTracks(ctx.db, inputs.guide);
      const cuePlan = planMusicCues({
        scenes: assembled.cueScenes,
        words: assembled.timelineWords,
        profile: inputs.guide.content.musicTone,
        tracks: tracks.map((t) => ({ id: t.id, tones: t.tones, energy: t.energy, durationMs: t.durationMs, enabled: t.enabled, claimStatus: t.claimStatus })),
      });
      const used = tracks.filter((t) => cuePlan.cues.some((c) => c.trackId === t.id));
      const narrationOnly = cuePlan.cues.length === 0;
      const mixedKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId: `${input.renderId}-mix`, ext: 'm4a' });
      const mixed = join(dir, 'mix.m4a');
      const MixStep = z.object({ specHash: z.literal(specHash), storageKey: z.string(), levels: z.unknown().nullable(), loudness: z.object({ integratedLufs: z.number(), truePeakDb: z.number() }) });
      let mixedNow = false;
      const mix = await this.timed('mix', () =>
        this.steps.step('mix', MixStep, async () => {
          mixedNow = true;
          await ctx.progress(narrationOnly ? 'Mixing: narration only (no eligible music for the channel)' : `Mixing: narration + ${cuePlan.cues.length} music cue(s) (${Math.round(cuePlan.coverage * 100)}% of the video)`, { step: 'mix', cues: cuePlan.cues.length });
          const audio = await this.cfg.narrationAudio(inputs.storyboard.row.voiceAssemblyId!);
          const src = join(dir, `narration-source.${AUDIO_EXT[audio.mimeType] ?? 'bin'}`);
          await writeFile(src, audio.bytes);
          const narration = join(pub, NARRATION_FILE);
          await runFfmpeg(narrationArgs(src, narration, assembled.offsetMs, spec.durationMs), ctx.signal);
          const cues: MixCue[] = [];
          for (const c of cuePlan.cues) {
            const track = used.find((t) => t.id === c.trackId)!;
            const asset = await ctx.db.mediaAsset.findUniqueOrThrow({ where: { id: track.assetId } });
            const file = join(dir, 'music', `${track.id}.${AUDIO_EXT[asset.mimeType] ?? 'bin'}`);
            await this.download(asset.storageKey, file);
            cues.push({ file, startMs: c.startMs, endMs: c.endMs, offsetMs: c.offsetMs, fadeInMs: c.fadeInMs, fadeOutMs: c.fadeOutMs, role: c.role, id: c.trackId });
          }
          const r = await mixAudio({ narration, cues, words: assembled.timelineWords, out: mixed, durationMs: spec.durationMs, signal: ctx.signal });
          await ctx.providers.storage.put(mixedKey, await readFile(mixed), { contentType: 'audio/mp4', metadata: { render: input.renderId } });
          return { specHash, storageKey: mixedKey, levels: r.music, loudness: { integratedLufs: r.loudness.integratedLufs, truePeakDb: r.loudness.truePeakDb } };
        }),
      );
      if (!mixedNow) await this.download(mix.storageKey, mixed);

      // 8. Mux, probe, checks.
      const out = join(dir, 'render.mp4');
      await this.timed('mux', () => muxVideo(silent, mixed, out, ctx.signal));
      const probe = await this.timed('probe', () => probeVideo(out, { width: spec.width, height: spec.height, durationMs: spec.durationMs }, ctx.signal));
      const levels = mix.levels as { ok?: boolean } | null;
      const stillOk = stills.every((s) => s.ok);
      const checks: AnimationCheck[] = [
        { name: 'probe', ok: probe.check?.ok ?? false, detail: probe.check?.ok ? `${probe.width}×${probe.height}, SAR ${probe.sar}, ${probe.durationSec.toFixed(2)} s, ${probe.videoCodec}/${probe.audioCodec}` : (probe.check?.problems.join('; ') ?? 'not checked') },
        { name: 'music-levels', ok: narrationOnly || levels?.ok === true, detail: narrationOnly ? 'narration only: no eligible track for the channel (flagged)' : levels?.ok ? 'every cue and the bus keep the level rule' : 'a cue or the bus breaks the level rule (see the levels report)' },
        { name: 'motion', ok: stillOk, detail: stillOk ? `no stage scene holds still longer than ${maxHold} ms` : `${stills.filter((s) => !s.ok).map((s) => `${s.id} (${s.longestStillMs} ms)`).join(', ')} hold still longer than ${maxHold} ms` },
        { name: 'music', ok: !narrationOnly, detail: narrationOnly ? 'no music: narration only' : `${cuePlan.cues.length} cue(s), ${Math.round(cuePlan.coverage * 100)}% of the video` },
      ];

      // 9. The MP4 as a media asset, the row.
      const bytes = await readFile(out);
      const assetId = randomUUID();
      const storageKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
      const mock = ctx.usedMockProvider() || ctx.providers.storage.info.mock || ctx.providers.image.info.mock || ctx.providers.ai.info.mock;
      await this.timed('store', () => ctx.providers.storage.put(storageKey, bytes, { contentType: 'video/mp4', metadata: { render: input.renderId } }));
      await ctx.db.mediaAsset.create({
        data: {
          id: assetId,
          projectId: ctx.project.id,
          languageVersionId: ctx.job.languageVersionId,
          kind: 'VIDEO_CLIP',
          storageKey,
          mimeType: 'video/mp4',
          sizeBytes: BigInt(bytes.byteLength),
          durationMs: Math.round(probe.durationSec * 1000),
          width: probe.width,
          height: probe.height,
          checksumSha256: createHash('sha256').update(bytes).digest('hex'),
          provider: 'remotion',
          isMock: mock,
          metadata: { renderId: input.renderId, storyboardId: input.storyboardId, storyboardVersion: input.version, attributions: used.map((t) => t.attribution).filter(Boolean) } as Prisma.InputJsonValue,
        },
      });
      for (const key of [silentKey, mixedKey]) await ctx.providers.storage.delete(key).catch(() => undefined);

      const costs = await this.spent();
      const report: AnimationRenderReport = {
        width: spec.width,
        height: spec.height,
        durationMs: spec.durationMs,
        scenes: {
          total: spec.scenes.length,
          byTemplate: countBy(spec.scenes.map((s) => s.template)),
          bySource: countBy(reports.map((r) => r.source)),
          list: reports,
        },
        fallbacks,
        newCast: cast.created,
        missingCast: cast.missing,
        music: {
          narrationOnly,
          coverage: cuePlan.coverage,
          cues: cuePlan.cues.map((c) => ({ trackId: c.trackId, title: used.find((t) => t.id === c.trackId)?.title ?? c.trackId, startMs: c.startMs, endMs: c.endMs, role: c.role, tone: c.tone, reason: c.reason })),
          attributions: [...new Set(used.map((t) => t.attribution).filter((a): a is string => !!a))],
          notes: [...cuePlan.notes, ...(narrationOnly ? ['no eligible track for the channel\'s tones: narration only'] : [])],
        },
        levels: mix.levels ?? null,
        loudness: mix.loudness,
        stillCheck: { maxStaticHoldMs: maxHold, ok: stillOk, scenes: stills },
        probe,
        checks,
        checksPassed: checks.filter((c) => c.name !== 'music').every((c) => c.ok),
        render: { frames: render.frames, framesPerSecond: render.framesPerSecond, renderMs: Math.round(render.renderMs), bundleMs: Math.round(render.bundleMs) },
        costs: { estimateUsd: input.estimateUsd, ceilingUsd: input.maxCostUsd, spentUsd: costs.total, aiUsd: costs.ai, imagesUsd: costs.image },
        stepsMs: { ...this.stepsMs, total: Date.now() - started },
      };
      await ctx.db.$transaction(async (tx) => {
        await tx.animationRender.update({
          where: { id: input.renderId },
          data: { status: 'SUCCEEDED', spec: spec as unknown as Prisma.InputJsonValue, report: JSON.parse(JSON.stringify(report)) as Prisma.InputJsonValue, assetId, costUsd: costs.total, checksPassed: report.checksPassed, error: null, finishedAt: new Date() },
        });
        await tx.projectEvent.create({
          data: { projectId: ctx.project.id, jobId: ctx.job.id, type: EVENT.ANIMATION_RENDER_FINISHED, message: `Animated render of storyboard v${input.version} finished: ${(spec.durationMs / 1000).toFixed(1)} s, checks ${report.checksPassed ? 'passed' : 'flagged'}`, data: { renderId: input.renderId, assetId, checksPassed: report.checksPassed } as Prisma.InputJsonValue },
        });
      });
      await this.steps.clear();
      const summary = summaryOf(report, input);
      ctx.logger.info(summary.data, summary.line);
      await ctx.progress(summary.line, summary.data);
      return { renderId: input.renderId, assetId, ...summary.data };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async download(storageKey: string, file: string): Promise<void> {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, await this.ctx.providers.storage.get(storageKey));
  }

  /** One section's choreography: a model call (checkpointed), or null when it cannot be made (over the ceiling, refused). */
  private async choreograph(section: string, shots: RenderInputs['shots'], inputs: RenderInputs, title: string): Promise<ChoreographyOutput | null> {
    const { ctx, cfg } = this;
    const system = choreographySystemPrompt(inputs.guide.content);
    const content = choreographyPrompt({ title, section, shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, guide: inputs.guide.content });
    let called = false;
    const saved = await this.steps.step(`choreograph.${section}`, Called, async () => {
      called = true;
      const estimate = ctx.providers.ai.info.mock ? 0 : aiCallUsd(ctx.providers.ai.info.name, ctx.providers.ai.info.rates, system.length + content.length, cfg.maxTokens);
      if (!(await this.fits(estimate))) {
        return { output: null, model: null, note: `section ${section}: the choreographer call (≈ $${(estimate ?? 0).toFixed(3)}) would pass the render's ceiling of $${this.input.maxCostUsd}: simply staged` };
      }
      await ctx.progress(`Choreographing section ${section}: ${shots.length} shot(s) (a model call)`, { step: `choreograph.${section}` });
      try {
        const r = await ctx.callProvider(
          'ai',
          'generateObject',
          () =>
            ctx.providers.ai.generateObject({
              task: 'animation.choreograph',
              schema: ChoreographyOutput,
              schemaName: 'AnimationChoreography',
              system,
              messages: [{ role: 'user', content }],
              effort: cfg.effort,
              maxTokens: cfg.maxTokens,
              ...(cfg.model ? { model: cfg.model } : {}),
              signal: ctx.signal,
            }),
          { request: { task: 'animation.choreograph', section, shots: shots.map((s) => s.key), promptVersion: CHOREOGRAPHY_PROMPT_VERSION }, summarize: (x) => ({ scenes: x.object.scenes.length, newCast: Object.values(x.object.newCast).reduce((n, l) => n + l.length, 0) }) },
        );
        return { output: r.object, model: r.meta.model ?? null, note: null };
      } catch (err) {
        if (err instanceof ProviderError && !err.retryable) return { output: null, model: null, note: `section ${section}: the choreographer call failed (${err.message}): simply staged` };
        throw err;
      }
    });
    if (!called) await ctx.progress(`Choreographing section ${section}: the saved answer of an earlier attempt is reused (no model call)`, { step: `choreograph.${section}`, reused: true });
    if (saved.note) await ctx.progress(saved.note, { step: `choreograph.${section}` });
    return saved.output;
  }

  /**
   * Every library item the final scenes may use, generated only when the
   * library lacks it (the cast library is idempotent: a retry buys nothing
   * twice), each paid image checked against the ceiling first. Returns the
   * public-dir paths it has, and which storage objects to put there.
   */
  private async ensureCast(scenes: readonly PlannedScene[]) {
    const { ctx } = this;
    const lib = await CastLibrary.forChannel({ db: ctx.db, providers: ctx.providers, callProvider: ctx.callProvider.bind(ctx), projectId: ctx.project.id }, (await ctx.db.project.findUniqueOrThrow({ where: { id: ctx.project.id }, select: { channelId: true } })).channelId!);
    const needs = new Map<string, CastNeed>();
    for (const s of scenes) for (const n of [...s.needs, ...(s.fallback?.needs ?? [])]) needs.set(`${n.kind}:${n.key}`, n);
    const created: AnimationRenderReport['newCast'] = [];
    const missing: AnimationRenderReport['missingCast'] = [];
    const sprite = ctx.providers.image.estimateCostUsd(CAST_SPRITE_SIZE).usd;
    const setUsd = ctx.providers.image.estimateCostUsd(CAST_SET_PAINT_SIZE).usd;
    const attempt = async <T>(kind: CastNeed['kind'], key: string, exists: boolean, usd: number | null, fn: () => Promise<{ created: boolean; item: T; cost?: number | null }>): Promise<T | null> => {
      if (!exists && !(await this.fits(usd))) {
        missing.push({ kind, key, reason: `over the render's ceiling of $${this.input.maxCostUsd}` });
        return null;
      }
      // A temporary provider failure (5xx, timeout) is tried twice more after a pause; if it persists the item is left
      // out of this render (its scenes drop it or use their simple staging) rather than failing the whole render.
      for (let tries = 1; ; tries++) {
      try {
        const r = await fn();
        if (r.created) created.push({ kind, key, costUsd: r.cost ?? null });
        return r.item;
      } catch (err) {
        if (err instanceof ProviderError && err.retryable && err.status !== 402) {
          if (tries < 3) {
            await new Promise((resolve) => setTimeout(resolve, tries * 4000));
            continue;
          }
          missing.push({ kind, key, reason: `the image provider kept failing (${err.message})` });
          return null;
        }
        if (err instanceof ImageRefusedError || (err instanceof ProviderError && !err.retryable && !(err.status === 402))) {
          missing.push({ kind, key, reason: err.message });
          return null;
        }
        if (err instanceof ProviderError && err.status === 402) throw new NonRetryableError(`The image provider has no credit left: add credit, then retry the render (${err.message})`);
        if (err instanceof Error && err.name === 'CastPromptError') {
          missing.push({ kind, key, reason: err.message });
          return null;
        }
        throw err;
      }
      }
    };
    const files = new Map<string, string>();
    const cost = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    const storageKeyOf = async (assetId: string) => (await ctx.db.mediaAsset.findUniqueOrThrow({ where: { id: assetId }, select: { storageKey: true } })).storageKey;
    // Every library sprite any scene (or its simple staging) may show.
    const paths = new Set<string>();
    for (const s of scenes) {
      if (s.template !== 'stage') continue;
      for (const p of [s.params, s.fallback?.params]) {
        const parsed = p ? RenderStageParams.safeParse(p) : null;
        if (parsed?.success) for (const path of spritesOf(parsed.data)) paths.add(path);
      }
    }
    const wanted = [...paths].map((path) => ({ path, need: needOfPath(path) })).filter((x): x is { path: string; need: NonNullable<ReturnType<typeof needOfPath>> } => x.need !== null);
    const order: Record<string, number> = { set: 0, character: 1, pose: 2, prop: 3 };
    wanted.sort((a, b) => order[a.need.kind]! - order[b.need.kind]! || a.path.localeCompare(b.path));
    const characters = new Map<string, string>();
    for (const { path, need } of wanted) {
      const requested = needs.get(`${need.kind}:${need.key}`);
      if (need.kind === 'set') {
        const existing = await ctx.db.castSet.findUnique({ where: { channelId_key: { channelId: lib.channelId, key: need.key } } });
        const item = existing ?? (requested?.kind === 'set' ? await attempt('set', need.key, false, setUsd, async () => {
          const r = await lib.ensureSet(requested.spec);
          return { ...r, cost: cost(r.item.costUsd) };
        }) : null);
        if (!existing && requested?.kind !== 'set') missing.push({ kind: 'set', key: need.key, reason: 'not in the library and not requested' });
        if (item) files.set(path, await storageKeyOf(item.imageAssetId));
      } else if (need.kind === 'character') {
        const existing = await ctx.db.castCharacter.findUnique({ where: { channelId_key: { channelId: lib.channelId, key: need.key } } });
        const item = existing ?? (requested?.kind === 'character' ? await attempt('character', need.key, false, sprite, async () => {
          const r = await lib.ensureCharacter(requested.spec);
          return { ...r, cost: cost(r.item.costUsd) };
        }) : null);
        if (!existing && requested?.kind !== 'character') missing.push({ kind: 'character', key: need.key, reason: 'not in the library and not requested' });
        if (item) {
          characters.set(need.key, item.id);
          files.set(path, await storageKeyOf(item.baseAssetId));
        }
      } else if (need.kind === 'pose') {
        const [character, pose] = need.key.split('/') as [string, string];
        const characterId = characters.get(character);
        if (!characterId) continue;
        const existing = await ctx.db.castPose.findUnique({ where: { characterId_poseKey: { characterId, poseKey: pose } } });
        const item = existing ?? (await attempt('pose', need.key, false, sprite, async () => {
          const r = await lib.ensurePose(characterId, pose, requested?.kind === 'pose' && requested.description ? { description: requested.description } : {});
          return { ...r, cost: cost(r.item.costUsd) };
        }));
        if (item) files.set(path, await storageKeyOf(item.spriteAssetId));
      } else {
        const existing = await ctx.db.castProp.findUnique({ where: { channelId_key: { channelId: lib.channelId, key: need.key } } });
        const item = existing ?? (requested?.kind === 'prop' ? await attempt('prop', need.key, false, sprite, async () => {
          const r = await lib.ensureProp(requested.spec);
          return { ...r, cost: cost(r.item.costUsd) };
        }) : null);
        if (!existing && requested?.kind !== 'prop') missing.push({ kind: 'prop', key: need.key, reason: 'not in the library and not requested' });
        if (item) files.set(path, await storageKeyOf(item.spriteAssetId));
      }
    }
    return { created, missing, files, available: new Set(files.keys()) };
  }
}

function countBy(items: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) out[i] = (out[i] ?? 0) + 1;
  return out;
}

/** The one-line "animation render summary" (logged and recorded as progress). */
export function summaryOf(r: AnimationRenderReport, input: Pick<AnimationRenderJobInput, 'renderId' | 'version'>): { line: string; data: Record<string, unknown> } {
  const failed = r.checks.filter((c) => !c.ok).map((c) => c.name);
  const line = `animation render summary: storyboard v${input.version} → ${(r.durationMs / 1000).toFixed(1)} s ${r.width}×${r.height}; ${r.scenes.total} scenes (${Object.entries(r.scenes.byTemplate).map(([k, v]) => `${v} ${k}`).join(', ')}); ${r.fallbacks.length} fallback(s); ${r.newCast.length} new cast item(s)${r.missingCast.length ? `, ${r.missingCast.length} missing` : ''}; music ${r.music.narrationOnly ? 'none (narration only)' : `${r.music.cues.length} cue(s), ${Math.round(r.music.coverage * 100)}%`}; render ${r.render?.framesPerSecond ?? '?'} fps; $${r.costs.spentUsd.toFixed(4)} of $${r.costs.ceilingUsd}; checks ${failed.length ? `flagged: ${failed.join(', ')}` : 'passed'}`;
  return {
    line,
    data: {
      renderId: input.renderId,
      durationMs: r.durationMs,
      scenes: r.scenes.total,
      byTemplate: r.scenes.byTemplate,
      fallbacks: r.fallbacks.length,
      newCast: r.newCast.length,
      missingCast: r.missingCast.length,
      musicCues: r.music.cues.length,
      narrationOnly: r.music.narrationOnly,
      fps: r.render?.framesPerSecond ?? null,
      spentUsd: r.costs.spentUsd,
      checksPassed: r.checksPassed,
      failedChecks: failed,
    },
  };
}
