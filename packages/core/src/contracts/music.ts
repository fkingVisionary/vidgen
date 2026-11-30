import { z } from 'zod';

/**
 * Music library (Animation Engine, A6 + Revision 1 R4): one library of
 * licensed tracks from several sources, each tagged on import with tone,
 * energy and instrumentation, so a channel's tone profile can choose what is
 * eligible; and the cue plan that places music as a score (never
 * wall-to-wall unless a channel's guide allows it).
 */

/** Where a library track comes from. */
export const MUSIC_SOURCES = ['YOUTUBE_AUDIO_LIBRARY', 'EMPORIUM', 'ELEVENLABS', 'OTHER'] as const;
export type MusicSource = (typeof MUSIC_SOURCES)[number];

/** The tone vocabulary every track is tagged with and every channel's tone profile is written in (R4). */
export const MUSIC_TONES = ['serious', 'curious', 'dramatic', 'tense', 'melancholy', 'wonder', 'playful', 'novelty', 'uplifting', 'dark'] as const;
export type MusicTone = (typeof MUSIC_TONES)[number];

/** Content-ID state of a track: none seen, a claim was made, a claim was cleared. */
export const MUSIC_CLAIM_STATUSES = ['NONE', 'CLAIMED', 'CLEARED'] as const;
export type MusicClaimStatus = (typeof MUSIC_CLAIM_STATUSES)[number];

const Text = (max: number) => z.string().trim().min(1).max(max);
const Tones = z.array(z.enum(MUSIC_TONES)).max(MUSIC_TONES.length).refine((t) => new Set(t).size === t.length, 'tones repeat');

/** How a track sounds, as tagged on import (and corrected later by a person). */
export const MusicTrackTags = z.object({
  tones: Tones.refine((t) => t.length > 0, 'at least one tone'),
  /** 1 = still, 5 = driving. */
  energy: z.number().int().min(1).max(5),
  instrumentation: z.array(Text(40)).max(12),
});
export type MusicTrackTags = z.infer<typeof MusicTrackTags>;

/** A track's licence fields, given by the person (or the manifest) importing it. */
export const MusicTrackLicence = z.object({
  source: z.enum(MUSIC_SOURCES),
  title: Text(200),
  artist: Text(200).nullable(),
  licence: Text(2000),
  /** What the video description must credit (null: the licence requires none). */
  attribution: Text(1000).nullable(),
  /** Where the file came from (a page or a direct link). */
  originUrl: z.url().max(2000).nullable(),
});
export type MusicTrackLicence = z.infer<typeof MusicTrackLicence>;

/** What a library import is given besides the audio. */
export const ImportTrackInput = MusicTrackLicence.extend({
  tags: MusicTrackTags,
  /** A stable identity for idempotent imports ("emporium:clair-de-lune"); a second import of the same key returns the first. */
  sourceKey: z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,119}$/).nullable().default(null),
  enabled: z.boolean().default(true),
});
export type ImportTrackInput = z.input<typeof ImportTrackInput>;

/** A correction of a track's tags or state. */
export const TagTrackInput = z.object({
  tones: Tones.refine((t) => t.length > 0, 'at least one tone').optional(),
  energy: z.number().int().min(1).max(5).optional(),
  instrumentation: z.array(Text(40)).max(12).optional(),
  enabled: z.boolean().optional(),
  claimStatus: z.enum(MUSIC_CLAIM_STATUSES).optional(),
});
export type TagTrackInput = z.infer<typeof TagTrackInput>;

// ── The cue plan ─────────────────────────────────────────────────────────────

/** What a scene does for the story, as far as music is concerned (from the storyboard beat where known). */
export const SCENE_PURPOSES = ['title', 'cold-open', 'section-start', 'explain', 'turn', 'reveal', 'tension', 'emotional', 'transition', 'ending', 'other'] as const;
export type ScenePurpose = (typeof SCENE_PURPOSES)[number];

/** A feature cue is heard in the open (titles, turns, between narration); a bed sits under speech. */
export const MUSIC_CUE_ROLES = ['bed', 'feature'] as const;
export type MusicCueRole = (typeof MUSIC_CUE_ROLES)[number];

/** One placed piece of music on the output timeline. */
export const MusicCue = z.object({
  trackId: z.string().min(1),
  /** On the output timeline (a scene cut). */
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
  /** Where in the track the cue starts. */
  offsetMs: z.number().int().nonnegative(),
  fadeInMs: z.number().int().nonnegative(),
  fadeOutMs: z.number().int().nonnegative(),
  role: z.enum(MUSIC_CUE_ROLES),
  tone: z.enum(MUSIC_TONES),
  /** Why the cue is there (for the render report). */
  reason: z.string().max(200),
});
export type MusicCue = z.infer<typeof MusicCue>;
