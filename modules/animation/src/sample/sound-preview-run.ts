import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { roundUsd } from '@docengine/core';
import type { Prisma } from '@docengine/database';
import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { buildAssetKey } from '@docengine/providers';
import { mixAudio, type MusicCue as MixCue } from '@docengine/render';
import { getEffectiveGuide } from '../channel/service.ts';
import { musicLevelsOf, planMusicCues, type CueScene } from '../music/cues.ts';
import { eligibleTracks } from '../music/library.ts';
import { effectCues } from '../sfx/checks.ts';
import { mixEffectsOf } from '../sfx/flair.ts';
import { SOUND_EFFECT_OPERATION, ensureSounds } from '../sfx/library.ts';
import { SoundStaging } from '../sfx/preview.ts';
import { sfxOf } from '../sfx/prompt.ts';
import { AUDIO_EXT, narrationArgs, runFfmpeg } from '../stage/audio.ts';
import { SoundPreviewJobInput, previewPlan, type SoundPreviewResult } from './sound-preview.ts';

/**
 * The sound preview's job (SOUND-3, sample/sound-preview.ts): the newest sample's narration, staging and sound answers
 * planned with the channel's sound rule now, the sounds made through production's path (ensureSounds: the render's
 * own cache, the voice slot's soundEffect calls on the job's ledger, under the preview's cap), the music cues of the
 * channel's library, and the mix (the same mixAudio, with its level rule). The audio is stored as a RENDER asset
 * (audio/mp4) that /api/media serves; the job's result is the cue list with each effect's measured level.
 */

export interface SoundPreviewRunConfig {
  /** SFX_REUSE_ACROSS_VIDEOS: the shared library's sounds may be used (else the sample's own only). */
  sfxReuseAcrossVideos?: boolean;
}

export async function runSoundPreview(ctx: StageContext, cfg: SoundPreviewRunConfig = {}): Promise<Record<string, unknown>> {
  const parsed = SoundPreviewJobInput.safeParse(ctx.job.input);
  if (!parsed.success) throw new NonRetryableError(`The sound preview's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const input = parsed.data;
  const { db, providers, signal } = ctx;

  const sample = await db.job.findUnique({ where: { id: input.soundPreview.sampleJobId } });
  const staging = SoundStaging.safeParse((sample?.result as { sound?: unknown } | null)?.sound);
  if (!sample || !staging.success) throw new NonRetryableError('The sample it mixes again has no sound record: make a new sample first.');
  const sound = staging.data;
  const guide = await getEffectiveGuide(db, input.soundPreview.channelId);
  const sfx = sfxOf(guide.content.profile);
  if (!sfx) throw new NonRetryableError("The channel's guide has no sound effects now: there is nothing to preview.");
  const { plan, cues } = previewPlan(sound, sfx);

  // What the preview has spent: every paid call of this job (its retries included).
  const spent = async () => {
    const rows = await db.$queryRaw<{ spent: string | null }[]>`SELECT SUM(COALESCE(actual_cost_usd, estimated_cost_usd))::text AS spent FROM provider_calls WHERE job_id = ${ctx.job.id}::uuid`;
    return roundUsd(Number(rows[0]?.spent ?? 0));
  };
  const fits = async (usd: number | null) => {
    signal.throwIfAborted();
    return usd !== null && (await spent()) + usd <= input.maxCostUsd + 1e-9;
  };

  const dir = await mkdtemp(join(tmpdir(), 'sound-preview-'));
  try {
    await ctx.progress(`Sound preview: ${plan.sounds.length} sound(s) planned on the sample's ${(sound.durationMs / 1000).toFixed(1)} s, ${plan.dropped.length} left out`, { step: 'plan', sounds: plan.sounds.length });
    const download = async (storageKey: string, file: string) => {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, await providers.storage.get(storageKey));
    };

    // The sounds: the sample's own when made already (its id is the cache's render), else made now under the cap.
    const ensured = await ensureSounds(
      {
        db,
        scope: { acrossVideos: cfg.sfxReuseAcrossVideos ?? false, projectId: ctx.project.id, renderId: input.soundPreview.sampleId },
        storage: providers.storage,
        voice: providers.voice,
        call: (fn, request) =>
          ctx.callProvider('voice', SOUND_EFFECT_OPERATION, fn, {
            request: request !== null && typeof request === 'object' ? { ...request, soundPreview: input.renderId } : { soundPreview: input.renderId, request },
            summarize: (x) => ({ durationMs: x.durationMs, mimeType: x.mimeType }),
          }),
        fits,
        signal,
      },
      plan.sounds,
    );
    const files = new Map<string, string>();
    for (const f of ensured.files.values()) {
      const file = join(dir, 'sfx', `${f.assetId}.${AUDIO_EXT[f.mimeType] ?? 'bin'}`);
      try {
        await download(f.storageKey, file);
        files.set(f.key, file);
      } catch (err) {
        signal.throwIfAborted();
        ensured.files.delete(f.key);
        ensured.missing.push({ key: f.key, why: `its file could not be read from storage: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` });
      }
    }
    const effects = effectCues(plan, ensured, (key) => files.get(key)!);
    await ctx.progress(`Sound effects: ${effects.cues.length} in the mix (${ensured.generated} generated, ${ensured.reused} reused, ${ensured.missing.length} could not be had)`, { step: 'sounds' });

    // The narration on the output timeline, as the sample's mix placed it.
    const asset = await db.mediaAsset.findUnique({ where: { id: sound.narrationAssetId } });
    if (!asset) throw new NonRetryableError("The sample's narration is no longer stored: make a new sample first.");
    const src = join(dir, `narration-source.${AUDIO_EXT[asset.mimeType] ?? 'bin'}`);
    await download(asset.storageKey, src);
    const narration = join(dir, 'narration.wav');
    await runFfmpeg(narrationArgs(src, narration, sound.offsetMs, sound.durationMs), signal);

    // The music bed: the channel's library now, planned as the sample's render plans it.
    const tracks = await eligibleTracks(db, guide);
    const cuePlan = planMusicCues({
      scenes: sound.cueScenes as CueScene[],
      words: sound.words,
      profile: guide.content.musicTone,
      tracks: tracks.map((t) => ({ id: t.id, tones: t.tones, energy: t.energy, durationMs: t.durationMs, enabled: t.enabled, claimStatus: t.claimStatus })),
    });
    const used = tracks.filter((t) => cuePlan.cues.some((c) => c.trackId === t.id));
    const music: MixCue[] = [];
    for (const c of cuePlan.cues) {
      const track = used.find((t) => t.id === c.trackId)!;
      const a = await db.mediaAsset.findUniqueOrThrow({ where: { id: track.assetId } });
      const file = join(dir, 'music', `${track.id}.${AUDIO_EXT[a.mimeType] ?? 'bin'}`);
      await download(a.storageKey, file);
      music.push({ file, startMs: c.startMs, endMs: c.endMs, offsetMs: c.offsetMs, fadeInMs: c.fadeInMs, fadeOutMs: c.fadeOutMs, role: c.role, id: c.trackId });
    }

    await ctx.progress(`Mixing: narration, ${effects.cues.length} sound(s)${music.length ? ` and ${music.length} music cue(s)` : ', no music (the channel has no eligible track)'}`, { step: 'mix' });
    const out = join(dir, 'sound-preview.m4a');
    const r = await mixAudio({ narration, cues: music, words: sound.words, out, durationMs: sound.durationMs, musicLevels: musicLevelsOf(guide.content.musicTone), effects: mixEffectsOf(effects.cues, sfx), signal });
    const bytes = await readFile(out);
    const assetId = randomUUID();
    const storageKey = buildAssetKey({ projectId: ctx.project.id, kind: 'RENDER', assetId, ext: 'm4a' });
    const mock = ctx.usedMockProvider() || providers.storage.info.mock || providers.voice.info.mock || asset.isMock;
    await providers.storage.put(storageKey, bytes, { contentType: 'audio/mp4', metadata: { soundPreview: input.renderId } });
    await db.mediaAsset.create({
      data: {
        id: assetId,
        projectId: ctx.project.id,
        languageVersionId: ctx.job.languageVersionId,
        kind: 'RENDER',
        storageKey,
        mimeType: 'audio/mp4',
        sizeBytes: BigInt(bytes.byteLength),
        durationMs: sound.durationMs,
        checksumSha256: createHash('sha256').update(bytes).digest('hex'),
        provider: 'ffmpeg',
        isMock: mock,
        metadata: { soundPreview: input.renderId, sampleId: input.soundPreview.sampleId, guideVersion: guide.version, attributions: used.map((t) => t.attribution).filter(Boolean) } as Prisma.InputJsonValue,
      },
    });

    // The cue list: what was placed (an effect that could not be had is left off), with its measured level.
    const placed = new Set(effects.placed.map((p) => p.id));
    const reused = new Map(effects.placed.map((p) => [p.id, p.reused]));
    const measured = new Map((r.effects?.effects ?? []).map((e) => [e.id, e.role === 'spot' ? e.peakRatioDb : e.speechRatioDb]));
    const shown = cues.filter((c) => placed.has(c.id)).map((c) => ({ ...c, measuredDb: measured.get(c.id) ?? null, reused: reused.get(c.id) ?? null }));
    const costUsd = await spent();
    const result: SoundPreviewResult = {
      assetId,
      audioUrl: `/api/media/${assetId}`,
      durationSec: Math.round(sound.durationMs / 100) / 10,
      cues: shown,
      dropped: plan.dropped.map(({ what, why }) => ({ what, why })),
      music: {
        cues: cuePlan.cues.length,
        tracks: used.map((t) => t.title),
        note: music.length ? `${music.length} music cue(s) under ${Math.round(cuePlan.coverage * 100)}% of the sample.` : 'No music: the channel has no eligible track, so it is narration and sound effects only.',
      },
      levelsOk: r.effects?.ok ?? null,
      loudness: { integratedLufs: r.loudness.integratedLufs, truePeakDb: r.loudness.truePeakDb },
      sounds: { generated: ensured.generated, reused: ensured.reused, missing: ensured.missing },
      mock,
      guideVersion: guide.version,
    };
    await ctx.progress(`The sound preview is ready: ${shown.length} sound(s), levels ${result.levelsOk === false ? 'flagged' : 'kept'}, $${costUsd.toFixed(3)} spent`, { step: 'done', assetId });
    return { renderId: input.renderId, assetId, costUsd, soundPreview: result };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
