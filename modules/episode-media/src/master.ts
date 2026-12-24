import { projectGuide } from '@docengine/animation';
import { MASTER_RESOLUTIONS, masterResolutionOf, type MasterResolution } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ConflictError, NonRetryableError, NotFoundError } from '@docengine/pipeline';
import type { VideoTarget } from '@docengine/render';
import { z } from 'zod';

/**
 * The finished episode's picture (SW-055: the channel's publishing.resolution). '1080p' is the segments' own stream, as
 * every master was. '2160p' is twice its size each way (3840×2160 from production's 1920×1080): the joined picture is
 * upscaled once with lanczos where the captions are burned, so the captions are drawn at 2160p and only the drawings
 * are upscaled. The stories and the frame still render at 1080p. The setting is the frame project's guide version's
 * (the one it is pinned to), as the caption look is; a portrait target is never upscaled.
 *
 * A 2160p master is encoded at UHD_MASTER_CRF under a bitrate cap from its length (masterMaxrateKbps), so the file
 * stays under MASTER_MAX_BYTES, which its single streamed upload can take; a master too long for a 2160p file of that
 * size at UHD_MIN_KBPS is made at 1080p instead, and says so.
 */

/** How many times the segments' size each way a master is, by its resolution. */
export const MASTER_SCALE: Readonly<Record<MasterResolution, number>> = { '1080p': 1, '2160p': 2 };
/** x264's quality for a 2160p master: upscaled 1080p drawings need no more (CRF 18 measured 30% larger for no visible gain). */
export const UHD_MASTER_CRF = 20;
/** The most bytes a 2160p master is made to hold: the storage takes 5 GB in one request (no multipart), less a margin. */
export const MASTER_MAX_BYTES = 4_500_000_000;
/** A 2160p master's bitrate cap (kb/s) is never above this (a short master is not made needlessly large)… */
export const UHD_MAX_KBPS = 40_000;
/** …and never below this: a master that would need less is made at 1080p (its drawings would gain nothing at 2160p). */
export const UHD_MIN_KBPS = 6_000;
/** The master's sound (TARGET_STREAM.audio), in kb/s: part of what the file holds. */
const AUDIO_KBPS = 192;

/** What a cut's master is: its stream (the segments' target at the master's size), and how it is encoded. */
export interface EpisodeMaster {
  /** What the guide asks for. */
  resolution: MasterResolution;
  /** The master's stream: the segments' target, at the master's size. */
  video: VideoTarget;
  /** How many times the segments' size each way (1: not upscaled). */
  scale: number;
  /** x264's quality and the bitrate cap of an upscaled master; absent at the segments' size (encoded as it always was). */
  crf?: number;
  maxrateKbps?: number;
  /** Why a 2160p master was made at 1080p (its length), for the progress line. */
  note?: string;
}

/**
 * The bitrate cap (kb/s) that keeps a master of `durationMs` under `maxBytes`: the video's bits are at most the cap for
 * the length and the two-second buffer, the sound takes its own rate, the container 2%.
 */
export function masterMaxrateKbps(durationMs: number, maxBytes = MASTER_MAX_BYTES): number {
  const sec = Math.max(1, durationMs / 1000);
  return Math.floor(((maxBytes * 8 * 0.98) / 1000 - AUDIO_KBPS * sec) / (sec + 2));
}

/** The master of a cut of `durationMs` whose segments are `target`, at `resolution` (masterOf without the guide). */
export function masterFor(target: VideoTarget, resolution: MasterResolution, durationMs: number): EpisodeMaster {
  const scale = target.width > target.height ? MASTER_SCALE[resolution] : 1;
  if (scale === 1) return { resolution, video: target, scale: 1 };
  const cap = masterMaxrateKbps(durationMs);
  if (cap < UHD_MIN_KBPS) return { resolution, video: target, scale: 1, note: `at ${Math.round(durationMs / 60_000)} minutes a ${resolution} master would not fit one upload of ${MASTER_MAX_BYTES / 1e9} GB at ${UHD_MIN_KBPS} kb/s: made at the segments' size` };
  return { resolution, video: { ...target, width: target.width * scale, height: target.height * scale }, scale, crf: UHD_MASTER_CRF, maxrateKbps: Math.min(UHD_MAX_KBPS, cap) };
}

/**
 * The resolution a frame project's cut is mastered at: its guide version's (publishing.resolution; none, or no channel:
 * 1080p). A guide that cannot be read fails the job for good (what to make cannot be known).
 */
export async function masterResolutionFor(db: Database, frameProjectId: string): Promise<MasterResolution> {
  const guide = await projectGuide(db, frameProjectId).catch((err: unknown) => {
    if (err instanceof ConflictError || err instanceof NotFoundError) throw new NonRetryableError(`The frame project's channel guide cannot be read (${err.message}): the master's resolution cannot be known`);
    throw err;
  });
  return masterResolutionOf(guide?.content.profile ?? null);
}

/** KI-932: what an assembly's work files weigh (assemblyDiskNeed). The segments' sound: float PCM, 48 kHz stereo. */
export const WAV_BYTES_PER_SEC = 48_000 * 2 * 4;
/** A 2160p master's picture is counted at this rate (about 13 Mb/s measured on the pilot), or at its cap when lower. */
export const UHD_ESTIMATE_KBPS = 15_000;
/** The copy to watch is counted at this rate (about 2.8 Mb/s measured; its cap is WATCH_MAX_KBPS). */
export const WATCH_ESTIMATE_KBPS = 4_000;
/** What is asked for over the sum: the MPEG-TS pieces weigh a few percent more than the MP4s they are cut from. */
export const DISK_MARGIN = 1.15;

/**
 * KI-932: the most disk one assembly holds in its work directory at a time, in bytes, estimated before anything is
 * fetched. With S the fetched segments (s the largest), W their sound as PCM (WAV_BYTES_PER_SEC), A the master's sound
 * (192 kb/s), M the master's picture (an upscaled master's at UHD_ESTIMATE_KBPS or its cap; else the segments' own
 * size) and T the copy to watch (WATCH_ESTIMATE_KBPS, upscaled masters only), and each file removed as soon as its
 * last reader has ended, the directory holds at most:
 *   bringing a segment to the target   S + 2s + W   (the sources, the pieces so far, one re-encoded picture and its TS)
 *   joining the pictures               2S + W       (the pieces and the joined picture)
 *   joining the sound                  S + 2W       (the joined picture, the pieces and the joined sound)
 *   burning or upscaling               S + M + A    (the joined picture, the new one, the mastered sound)
 *   the mux and the copy to watch      2M + T + 2A  (the picture, the master, the copy's picture, the sound)
 * The estimate is the largest of these times DISK_MARGIN. A 32-minute 2160p master at 15 Mb/s: M 3.6 GB, T 1.0 GB,
 * W 0.74 GB, A 0.05 GB, so 8.3 GB at the mux whatever the segments weigh up to 3.7 GB: about 9.5 GB asked for.
 * (Before KI-932 nothing was removed until the end: 3S + 2W + 2M + 2T + 3A, about 15 GB with 1.5 GB of segments.)
 */
export function assemblyDiskNeed(a: { sourceBytes: readonly number[]; durationMs: number; master: Pick<EpisodeMaster, 'scale' | 'maxrateKbps'> }): number {
  const sec = Math.max(0, a.durationMs) / 1000;
  const S = a.sourceBytes.reduce((sum, b) => sum + b, 0);
  const s = Math.max(0, ...a.sourceBytes);
  const W = sec * WAV_BYTES_PER_SEC;
  const A = (sec * AUDIO_KBPS * 1000) / 8;
  const upscaled = a.master.scale > 1;
  const M = upscaled ? (sec * Math.min(UHD_ESTIMATE_KBPS, a.master.maxrateKbps ?? UHD_ESTIMATE_KBPS) * 1000) / 8 : S;
  const T = upscaled ? (sec * WATCH_ESTIMATE_KBPS * 1000) / 8 : 0;
  return Math.ceil(Math.max(S + 2 * s + W, 2 * S + W, S + 2 * W, S + M + A, 2 * M + T + 2 * A) * DISK_MARGIN);
}

/** What the cut's manifest records of its master (`master`, SW-055); absent on a cut made before it (a 1080p master). */
export const CutMaster = z.looseObject({
  resolution: z.enum(MASTER_RESOLUTIONS),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  scale: z.number().int().positive(),
  crf: z.number().optional(),
  maxrateKbps: z.number().optional(),
});
export type CutMaster = z.infer<typeof CutMaster>;

/** The manifest record of a master. */
export const cutMasterOf = (m: EpisodeMaster): CutMaster => ({
  resolution: m.resolution,
  width: m.video.width,
  height: m.video.height,
  scale: m.scale,
  ...(m.crf !== undefined ? { crf: m.crf } : {}),
  ...(m.maxrateKbps !== undefined ? { maxrateKbps: m.maxrateKbps } : {}),
});

/**
 * The resolution a stored manifest's master was asked for: its `master`'s, else 1080p (every master before SW-055).
 * An earlier cut with the same manifest lends its master only when this is the guide's (the same segments mastered at
 * another resolution are another master).
 */
export const masterResolutionRecorded = (manifest: unknown): MasterResolution => CutMaster.safeParse((manifest as { master?: unknown } | null)?.master).data?.resolution ?? '1080p';

const Size = z.looseObject({ width: z.number().int().positive(), height: z.number().int().positive() });

/**
 * The size of the master a stored manifest records: its `master` (SW-055), else its segments' `target` (every master
 * before SW-055 was the segments' size); null when it records neither.
 */
export function masterSizeOf(manifest: unknown): { width: number; height: number } | null {
  const m = (manifest ?? null) as { master?: unknown; target?: { video?: unknown } } | null;
  const own = Size.safeParse(m?.master);
  if (own.success) return { width: own.data.width, height: own.data.height };
  const target = Size.safeParse(m?.target?.video);
  return target.success ? { width: target.data.width, height: target.data.height } : null;
}

/** Two recorded sizes are the same master's (null, nothing recorded, matches only nothing recorded). */
export const sameMasterSize = (a: { width: number; height: number } | null, b: { width: number; height: number } | null): boolean => (a && b ? a.width === b.width && a.height === b.height : a === b);

/** The stream QA holds a cut's master to: the segments' target at the size its manifest records. */
export const masterStreamOf = (manifest: unknown, target: VideoTarget): VideoTarget => {
  const size = masterSizeOf(manifest);
  return size ? { ...target, width: size.width, height: size.height } : target;
};

/**
 * An upscaled master's copy to watch (KI-751). A 2160p master is heavy to stream on a phone (about 13 Mb/s measured on
 * the pilot's drawings), so the pages that play a cut (Watch and approve, the episode's page) play a copy at the
 * segments' size instead: the master's own picture (its captions already burned at 2160p) brought down with area
 * averaging, at WATCH_CRF under WATCH_MAX_KBPS (about 2.8 Mb/s measured, SSIM 0.99 against the 1080p render), with the
 * master's sound. A master at the segments' size is its own copy (none is made). What is uploaded is always the master.
 */
export const WATCH_CRF = 23;
/** The copy's bitrate cap (kb/s): a phone on a mobile connection keeps up through the busiest shots. */
export const WATCH_MAX_KBPS = 8_000;

/** What the cut's manifest records of its copy to watch (`watch`, KI-751): absent when the master is its own. */
export const CutWatch = z.looseObject({
  assetId: z.uuid(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  crf: z.number(),
  maxrateKbps: z.number(),
});
export type CutWatch = z.infer<typeof CutWatch>;

/** The copy to watch a stored manifest records, or null (none made: a master at the segments' size, or a cut before KI-751). */
export const cutWatchOf = (manifest: unknown): CutWatch | null => CutWatch.safeParse((manifest as { watch?: unknown } | null)?.watch).data ?? null;

/** A stored manifest's master was upscaled (its `master` records a scale above 1): it has, or should have, a copy to watch. */
export const masterUpscaled = (manifest: unknown): boolean => (CutMaster.safeParse((manifest as { master?: unknown } | null)?.master).data?.scale ?? 1) > 1;
