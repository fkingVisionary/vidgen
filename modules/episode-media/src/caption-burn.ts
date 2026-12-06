import { projectGuide } from '@docengine/animation';
import { CAPTION_LOOK_CUE_STYLE, captionLookKey, type CaptionLook, type EpisodeSegmentRole } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ConflictError, NonRetryableError, NotFoundError } from '@docengine/pipeline';
import { CAPTION_BURN_VERSION, type CaptionPart, type VideoTarget } from '@docengine/render';
import { z } from 'zod';
import { openingStyleOf } from './frame-render-flash.ts';
import { hashOf } from './tools.ts';

/**
 * The episode's burned-in captions (CAPS-1, SW-041): the channel's one caption look (visual.captionLook) burned over
 * the whole cut once, in EPISODE_ASSEMBLE, from an ASS file of the episode's cues (libass, the look's vendored font).
 * The sidecar SRT and VTT are written as before, from the same words.
 *
 * Whether a cut is burned, and in what, is its frame project's guide version's (the one it is pinned to): a version
 * with a look and captions not switched off (visual.burnInCaptions) burns it; any other burns nothing, as before. A
 * portrait target burns nothing (a look is the 16:9 frame's). A title-flash cold open (SW-033) is not captioned: its
 * words are the title, already slammed onto the screen as the narrator reads them.
 *
 * The burn's key (the look, the burn's version, the cue rules) is recorded on the cut's manifest (captionBurn), and an
 * earlier cut lends its master, or its QA report, only when its key is the same: the same segments burned in another
 * look, or not burned, are another master.
 */

/** What a cut burns (captionBurnOf). */
export interface EpisodeCaptionBurn {
  look: CaptionLook;
  /** The burn's identity (hashOf the look, CAPTION_BURN_VERSION and the cue rules): what a donor cut must match. */
  key: string;
  /** The roles whose words are not burned (a title-flash cold open's). */
  skipRoles: EpisodeSegmentRole[];
}

/** What the cut's manifest records of its burn (captionBurn): null, or absent on a cut made before CAPS-1, is none. */
export const CutCaptionBurn = z.looseObject({
  key: z.string(),
  version: z.string(),
  /** The cues burned, the ASS events (a line each), and the encode's wall time. */
  cues: z.number(),
  events: z.number(),
  ms: z.number(),
  skipRoles: z.array(z.string()),
});
export type CutCaptionBurn = z.infer<typeof CutCaptionBurn>;

/** The burn key a stored manifest records; null: the cut burned nothing (or was made before CAPS-1). */
export function burnKeyOf(manifest: unknown): string | null {
  const burn = CutCaptionBurn.safeParse((manifest as { captionBurn?: unknown } | null)?.captionBurn);
  return burn.success ? burn.data.key : null;
}

/** The key of a burn of `look` (with the cold open's words left out when `skipRoles` says so). */
export const captionBurnKey = (look: CaptionLook, skipRoles: readonly string[]): string => hashOf({ look: captionLookKey(look), burn: CAPTION_BURN_VERSION, cues: CAPTION_LOOK_CUE_STYLE, skipRoles: [...skipRoles].sort() });

/**
 * What the cut of a frame project burns: its guide version's look, unless captions are off, the target is not 16:9
 * landscape, or the project has no channel. A guide that cannot be read fails the job for good (whether to burn
 * cannot be known).
 */
export async function captionBurnOf(db: Database, a: { frameProjectId: string; settings: unknown; target: Pick<VideoTarget, 'width' | 'height'> }): Promise<EpisodeCaptionBurn | null> {
  const guide = await projectGuide(db, a.frameProjectId).catch((err: unknown) => {
    if (err instanceof ConflictError || err instanceof NotFoundError) throw new NonRetryableError(`The frame project's channel guide cannot be read (${err.message}): whether to burn its captions in cannot be known`);
    throw err;
  });
  const visual = guide?.content.profile.visual;
  const look = visual && visual.burnInCaptions !== false ? visual.captionLook : undefined;
  if (!look || a.target.width <= a.target.height) return null;
  const skipRoles = burnSkipRoles(a.settings);
  return { look, key: captionBurnKey(look, skipRoles), skipRoles };
}

/** The roles whose words are not burned, by the episode's settings: a title-flash cold open's (SW-033). */
export const burnSkipRoles = (settings: unknown): EpisodeSegmentRole[] => (openingStyleOf(settings) === 'TITLE_FLASH' ? ['COLD_OPEN'] : []);

/** The parts whose words are burned: the others keep their place on the timeline with no words. */
export const burnedParts = (parts: readonly CaptionPart[], roles: readonly EpisodeSegmentRole[], skip: readonly EpisodeSegmentRole[]): CaptionPart[] => parts.map((p, i) => (skip.includes(roles[i]!) ? { ...p, words: [] } : p));
