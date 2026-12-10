import { SAY_WHAT_PROFILE, SAY_WHAT_THUMBNAIL_LAYOUTS_V1 } from '../../modules/channel/src/channels/say-what.ts';
import type { ChannelProfileInput } from '../../packages/core/src/contracts/channel-profile.ts';

/**
 * The Say What? channel profile for tests: the canonical profile the seed
 * writes (modules/channel/src/channels/say-what.ts, from
 * docs/channels/SAY_WHAT.md), with its brand assets and visual family not
 * stored (null), and three overrides tests written before Stage 3 rely on:
 *
 * - `visual.burnInCaptions` is left out: the profile tests check that a
 *   profile written without it parses as before the field existed (the
 *   canonical profile states it, true, until sidecar captions exist: KI-56).
 * - `production` is all null without `episodeCapUsd`: the profile tests
 *   check a production section stored before the episode cap, and the
 *   project and autopilot tests run without the channel's caps (the canonical
 *   profile has the $16 video cap and the $110 episode cap, SW-012).
 * - `brand.colors` are the four primary tokens: the profile test pins them
 *   (the canonical profile adds the two cel shades, which are for cel shading
 *   only).
 * - `visual.narrator` is left out: the tests written before the switch-on
 *   (PRES-6) run Say What? as it was stored before it, and change its
 *   presence freely (a narrator needs a presenter-only stage). The canonical
 *   profile has the narrator on screen (SW-024, SW-027); the narrator's own
 *   tests turn it on.
 * - `sfx` is left out: Say What? as stored before sound effects (SFX-1). The
 *   canonical profile has them on (SW-030); the sound effects' own tests
 *   turn them on.
 * - `visual.staging` is left out: Say What? as stored before its scenes with
 *   people and no floating words (SCENE-1). The canonical profile has them
 *   (SW-031); the staging's own tests turn them on.
 * - The anthology's opening is the one before SW-033 (a 30-60 s teaser cold
 *   open and a 20-40 s intro): the episode tests written before it run Say
 *   What? as it was stored before it. The canonical profile opens with the
 *   title flash and the 15-25 s intro (SW-033, INTRO-1); the opening's own
 *   tests turn it on (withSayWhatOpening, or SAY_WHAT_PROFILE itself).
 * - `thumbnail.layouts` are the three before SW-035 (subject-dominant,
 *   mascot-reaction, character-side): the packaging tests written before it
 *   run Say What? as it was stored before it. The canonical profile draws the
 *   banner over a painted scene and the big reaction first (SW-035, THUMB-1);
 *   their own tests turn them on.
 * - `editorial.commissioning.era` is left out and `visual.periodCostume` is
 *   true: Say What? as stored before its era mix (SW-036, ERA-1), with the
 *   period-costume rule it inherited from History & Economics. The canonical
 *   profile has the mixed era policy and costumes of the story's own time and
 *   place; the era's own tests turn them on (or use SAY_WHAT_PROFILE).
 * - `visual.captionLook` is left out: Say What? as stored before its one
 *   caption look (SW-041, CAPS-1), its captions in the subtitle preset's box.
 *   The canonical profile has the look; its own tests turn it on (or use
 *   SAY_WHAT_PROFILE).
 * - `publishing.subscribeAsk` and `publishing.resolution` are left out: Say
 *   What? as stored before its finished episode (SW-055), with no ask to
 *   subscribe and a 1080p master. The canonical profile has both; their own
 *   tests turn them on (setFrameResolution, or SAY_WHAT_PROFILE).
 */
// A deep copy (the canonical profile is frozen; core's lib has no structuredClone): tests may build on it freely.
const { sfx: _sfx, ...canonical } = JSON.parse(JSON.stringify(SAY_WHAT_PROFILE)) as typeof SAY_WHAT_PROFILE;
const { burnInCaptions: _burnInCaptions, narrator: _narrator, staging: _staging, captionLook: _captionLook, ...visualNow } = canonical.visual!;
const visual = { ...visualNow, periodCostume: true };
const { subscribeAsk: _subscribeAsk, resolution: _resolution, ...publishing } = canonical.publishing!;
const { era: _era, ...commissioningBefore } = canonical.editorial!.commissioning!;
const PRIMARY_TOKENS = ['primary-yellow', 'white', 'near-black', 'accent-red'];

/** The anthology's opening before SW-033: the teaser cold open and the 20-40 s intro. */
const BEFORE_THE_TITLE_FLASH = { COLD_OPEN: { part: 'COLD_OPEN', seconds: { min: 30, max: 60 } }, INTRO: { part: 'INTRO', seconds: { min: 20, max: 40 } } } as const;
const editorial = {
  ...canonical.editorial!,
  commissioning: commissioningBefore,
  formats: canonical.editorial!.formats!.map((f) => ({ ...f, parts: f.parts.map((p) => (p.part === 'COLD_OPEN' || p.part === 'INTRO' ? { ...BEFORE_THE_TITLE_FLASH[p.part], seconds: { ...BEFORE_THE_TITLE_FLASH[p.part].seconds } } : p)) })),
};

export const SAY_WHAT_PROFILE_V1: ChannelProfileInput = {
  ...canonical,
  editorial,
  visual,
  brand: { ...canonical.brand, colors: canonical.brand!.colors!.filter((c) => PRIMARY_TOKENS.includes(c.token)) },
  production: { videoCapUsd: null, animationCapUsd: null, imageModel: null, lookThreshold: null },
  thumbnail: { ...canonical.thumbnail, layouts: [...SAY_WHAT_THUMBNAIL_LAYOUTS_V1] },
  publishing,
};

/**
 * SAY_WHAT_PROFILE_V1 with the anthology's opening of SW-033 (the canonical one): a 3-5 s title flash, then the 15-25 s
 * spoiler-free intro. The opening's own tests run on it.
 */
export const SAY_WHAT_PROFILE_V1_TITLE_FLASH: ChannelProfileInput = {
  ...SAY_WHAT_PROFILE_V1,
  editorial: {
    ...editorial,
    formats: editorial.formats.map((f) => {
      const own = canonical.editorial!.formats!.find((x) => x.key === f.key)!;
      return { ...f, parts: f.parts.map((p) => (p.part === 'COLD_OPEN' || p.part === 'INTRO' ? JSON.parse(JSON.stringify(own.parts.find((x) => x.part === p.part)!)) : p)) };
    }),
  },
};

/**
 * A channel drawn in dramatic light with cel shading on a presenter-only
 * stage: the look Say What? was first configured with (dropped by the owner's
 * decision SW-021; the channel is a cut-out cartoon now). The engine still
 * supports that visual policy, and its tests run on this profile.
 */
export const DRAMATIC_LOOK_PROFILE_V1: ChannelProfileInput = {
  ...SAY_WHAT_PROFILE_V1,
  visual: { ...SAY_WHAT_PROFILE_V1.visual, medium: 'fully illustrated graphic-novel documentary', lighting: 'dramatic', shading: 'cel' },
};

/**
 * A Say What? guide as it was before its scenes (guide v5, before SCENE-1):
 * no staging, the narrator without motion, with the restrained mouth, whole and at his height, short words on the picture
 * (pacing.onScreenText "words"). Projects pinned to v2–v5 still render this
 * way, so the cartoon's devices (pops, the insert card, a thought bubble with
 * words) keep their tests on it.
 */
export function beforeTheScenes<G extends { profile: { visual: object }; pacing: object }>(guide: G): G {
  const { staging: _staging, narrator, ...visual } = guide.profile.visual as { staging?: unknown; narrator?: { motion?: unknown } | null };
  const still = narrator ? (({ motion: _motion, mouth: _mouth, scale: _scale, bleed: _bleed, ...n }) => n)(narrator as { motion?: unknown; mouth?: unknown; scale?: unknown; bleed?: unknown }) : narrator;
  return { ...guide, profile: { ...guide.profile, visual: { ...visual, ...(still !== undefined ? { narrator: still } : {}) } }, pacing: { ...guide.pacing, onScreenText: 'words' } };
}
