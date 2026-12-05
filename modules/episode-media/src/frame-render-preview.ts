import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { narrateSample, narrationLateMs, projectGuide, renderLookOf, sampleVoice } from '@docengine/animation';
import type { Prisma } from '@docengine/database';
import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { buildAssetKey, fileStorage, type VoiceProvider } from '@docengine/providers';
import { mixAudio, muxVideo, probeVideo, renderVideo } from '@docengine/render';
import { z } from 'zod';
import { flashEffectRule, flashSoundsFor, libraryCastOf } from './frame-render-flash.ts';
import type { EpisodeFrameRenderDeps } from './frame-render.ts';
import { sliceArgs } from './frame-render.ts';
import { FRAME_PUBLIC } from './presenter-spec.ts';
import { fitsUnder, ledgerSpendUsd } from './spend.ts';
import { TITLE_FLASH_SOUNDS, TITLE_FLASH_TIMING, buildTitleFlashSpec, chooseFlashCast, chooseTitleFlashTheme } from './title-flash.ts';
import { fileSha256, removeDir, runFfmpeg } from './tools.ts';

/**
 * The channel page's title preview (SW-033): the title flash of a title the owner types (or one of the channel's
 * topic ideas), narrated with the channel's real voice, before any episode exists. It runs as an EPISODE_FRAME_RENDER
 * job of the channel's sample project (the archived film a sample runs on) whose input is `titlePreview`: the frame
 * render stage hands such a job here. The people and props are the channel library's approved ones (an episode's
 * would be its stories'). What it may spend is its own small cap (TITLE_PREVIEW_CAP_USD): the narration of the title
 * and at most three sounds, each asked for against it before it is paid for.
 */

/** What one preview may spend at most (USD): the title's narration and the flash's three sounds cost a few cents. */
export const TITLE_PREVIEW_CAP_USD = 0.5;
/** The longest title a preview narrates (characters). */
export const TITLE_PREVIEW_MAX_CHARS = 80;
/** The preview's segment key (its spec's scene, its sounds' ids). */
const PREVIEW_KEY = 'TITLE_PREVIEW';

export const TitlePreviewRequest = z.strictObject({
  previewId: z.string().min(1).max(64),
  channelId: z.string().min(1),
  title: z.string().trim().min(1).max(TITLE_PREVIEW_MAX_CHARS),
  maxCostUsd: z.number().positive().max(TITLE_PREVIEW_CAP_USD),
  estimateUsd: z.number().nullable(),
  requestedBy: z.string(),
});
export type TitlePreviewRequest = z.infer<typeof TitlePreviewRequest>;
export const TitlePreviewJobInput = z.object({ titlePreview: TitlePreviewRequest });

/** Whether an EPISODE_FRAME_RENDER job's input is a title preview's. */
export const isTitlePreviewInput = (input: unknown): input is { titlePreview: TitlePreviewRequest } => !!input && typeof input === 'object' && 'titlePreview' in input;

/** The title as the voice reads it: one line, a framing line read with energy. */
export const titlePreviewLines = (title: string) => [{ shotKey: 'TITLE', text: title.trim(), emotion: 'EXCITED' as const, energy: 'HIGH' as const, infoClass: 'FRAMING' as const }];

/** What the preview's sounds would cost if none were kept yet (USD): a whoosh, an impact and a sting. Null: unpriced; 0 when the voice makes no sound effects (none are asked for). */
export function titlePreviewSoundsUsd(voice: Pick<VoiceProvider, 'soundEffect' | 'soundEffectUsd'>): number | null {
  if (!voice.soundEffect) return 0;
  const prices = [TITLE_FLASH_SOUNDS.whoosh.seconds, TITLE_FLASH_SOUNDS.impact.seconds, TITLE_FLASH_SOUNDS.sting.seconds].map((s) => voice.soundEffectUsd?.(s) ?? null);
  return prices.some((p) => p === null) ? null : Math.round(prices.reduce((n: number, p) => n + p!, 0) * 1e6) / 1e6;
}

/** The preview: narrate, choose, build, render, mix, store. Returns the stored video and its report. */
export async function runTitlePreview(ctx: StageContext, deps: EpisodeFrameRenderDeps, raw: unknown): Promise<Record<string, unknown>> {
  const parsed = TitlePreviewJobInput.safeParse(raw);
  if (!parsed.success) throw new NonRetryableError(`The title preview's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const input = parsed.data.titlePreview;
  const guide = await projectGuide(ctx.db, ctx.project.id);
  if (!guide || guide.channelId !== input.channelId) throw new NonRetryableError("The title preview runs on its channel's sample project only");
  const storage = fileStorage(ctx.providers.storage);
  const width = deps.width ?? 1920;
  const height = deps.height ?? 1080;
  // Every paid call of the preview (each attempt of its job) is asked for against its own cap.
  const fits = async (usd: number | null) => usd !== null && fitsUnder(await ledgerSpendUsd(ctx.db, { projectId: ctx.project.id, jobId: ctx.job.id }), usd, input.maxCostUsd);
  const dir = await mkdtemp(join(deps.workDir ?? tmpdir(), 'docengine-title-preview-'));
  try {
    const voice = await sampleVoice(ctx.db, ctx.providers.voice, ctx.project.id);
    await ctx.progress(`Reading the title aloud with ${voice.label}`, { step: 'voice', previewId: input.previewId });
    const narration = await narrateSample(ctx, { sampleId: input.previewId, lines: titlePreviewLines(input.title), voice, fits });
    const line = narration.lines[0];
    if (!line?.words.length) throw new NonRetryableError('The title was narrated without word timings: the flash cannot be timed on it');
    const source = join(dir, `narration.${narration.mimeType === 'audio/mpeg' ? 'mp3' : 'wav'}`);
    await storage.getToFile(narration.storageKey, source, { signal: ctx.signal });
    const lateMs = narrationLateMs(new Uint8Array(await readFile(source)), narration.mimeType);

    // The theme from the title alone; the people and props from the channel's library (no episode, no stories).
    const theme = chooseTitleFlashTheme({ title: input.title });
    const library = await libraryCastOf(ctx.db, guide.channelId);
    const cast = chooseFlashCast(library.groups, theme.key);
    const pub = join(dir, 'public');
    for (const path of new Set([...cast.characters.flatMap((c) => [c.stand, c.run]), ...cast.props.map((p) => p.file)])) {
      await storage.getToFile(library.files.get(path)!.storageKey, join(pub, path), { signal: ctx.signal });
    }
    const narrationFile = FRAME_PUBLIC.narration(PREVIEW_KEY);
    const words = line.words.map((w) => ({ text: w.word, startMs: w.startMs - line.startMs, endMs: w.endMs - line.startMs }));
    const flash = buildTitleFlashSpec({ segmentKey: PREVIEW_KEY, words, narrationMs: line.endMs - line.startMs, lateMs, theme: theme.key, cast, style: renderLookOf(guide.content).style, width, height, narrationFile });
    await mkdir(dirname(join(pub, narrationFile)), { recursive: true });
    await runFfmpeg(sliceArgs(source, join(pub, narrationFile), { startMs: line.startMs, endMs: line.endMs, leadMs: TITLE_FLASH_TIMING.leadMs, durationMs: flash.durationMs }), ctx.signal);

    await ctx.progress(`Drawing the title flash (${(flash.durationMs / 1000).toFixed(1)} s, ${theme.key})`, { step: 'render', previewId: input.previewId });
    const out = join(dir, 'out');
    await mkdir(out, { recursive: true });
    const render = deps.render ?? renderVideo;
    const r = await render(flash.spec, { outFile: join(out, 'silent.mp4'), publicDir: pub, signal: ctx.signal, ...(deps.concurrency ? { concurrency: deps.concurrency } : {}), ...(deps.browserExecutable ? { browserExecutable: deps.browserExecutable } : {}) });
    const sounds = await flashSoundsFor(ctx, {
      sounds: flash.sounds,
      segmentKey: PREVIEW_KEY,
      // Kept with the sample project: every later preview of the channel finds them (the shared library's with SFX_REUSE_ACROSS_VIDEOS).
      scope: { acrossVideos: deps.sfxReuseAcrossVideos ?? false, projectId: ctx.project.id, renderId: `title-preview:${guide.channelId}` },
      fits,
      dir: join(dir, 'sfx'),
    });
    const rule = flashEffectRule(guide.content.profile.sfx);
    const mix = await mixAudio({ narration: join(pub, narrationFile), words: flash.words, out: join(out, 'mix.m4a'), durationMs: flash.durationMs, signal: ctx.signal, ...(sounds.cues.length ? { effects: { cues: sounds.cues, rule } } : {}) });
    const file = join(out, 'preview.mp4');
    await muxVideo(join(out, 'silent.mp4'), join(out, 'mix.m4a'), file, ctx.signal);
    const probe = await probeVideo(file, { width, height, durationMs: flash.durationMs }, ctx.signal);
    if (!probe.check?.ok) throw new Error(`The title preview is not what its spec asks for: ${probe.check?.problems.join('; ') ?? 'not checked'}`);

    const report = {
      title: input.title,
      durationMs: flash.durationMs,
      voice: narration.voice,
      theme: { key: theme.key, reason: theme.reason, matched: theme.matched },
      characters: cast.characters.map((c) => ({ key: c.key, name: c.name, stand: c.standPose })),
      props: cast.props.map((p) => ({ key: p.key, name: p.name })),
      castNotes: cast.notes,
      words: flash.params.words.map((w) => ({ text: w.text, atMs: w.atMs, line: w.line, entrance: w.entrance })),
      runOffMs: flash.runOffMs,
      sounds: { placed: sounds.placed.length, generated: sounds.generated, reused: sounds.reused, missing: sounds.missing, notes: sounds.notes, levelsOk: mix.effects ? mix.effects.ok : null },
      loudness: { integratedLufs: mix.loudness.integratedLufs, truePeakDb: mix.loudness.truePeakDb },
      render: { frames: r.frames, renderMs: Math.round(r.renderMs) },
      mock: { voice: narration.mock, storage: ctx.providers.storage.info.mock },
    };
    const assetId = randomUUID();
    const storageKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
    await storage.putFile(storageKey, file, { contentType: 'video/mp4', metadata: { titlePreview: input.previewId }, signal: ctx.signal });
    await ctx.db.mediaAsset.create({
      data: {
        id: assetId,
        projectId: ctx.project.id,
        languageVersionId: ctx.job.languageVersionId,
        kind: 'VIDEO_CLIP',
        storageKey,
        mimeType: 'video/mp4',
        sizeBytes: BigInt((await stat(file)).size),
        durationMs: Math.round(probe.durationSec * 1000),
        width: probe.width,
        height: probe.height,
        checksumSha256: await fileSha256(file),
        provider: 'episode-frame-render',
        isMock: narration.mock || ctx.usedMockProvider() || ctx.providers.storage.info.mock,
        metadata: { titlePreview: input.previewId, report } as unknown as Prisma.InputJsonValue,
      },
    });
    await ctx.progress(`Title preview ready: "${input.title}" (${(flash.durationMs / 1000).toFixed(1)} s)`, { step: 'done', previewId: input.previewId, assetId });
    return { previewId: input.previewId, assetId, report };
  } finally {
    await removeDir(dir);
  }
}
