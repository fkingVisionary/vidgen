import { SAY_WHAT_PROFILE } from '../../modules/channel/src/channels/say-what.ts';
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
 */
// A deep copy (the canonical profile is frozen; core's lib has no structuredClone): tests may build on it freely.
const { sfx: _sfx, ...canonical } = JSON.parse(JSON.stringify(SAY_WHAT_PROFILE)) as typeof SAY_WHAT_PROFILE;
const { burnInCaptions: _burnInCaptions, narrator: _narrator, staging: _staging, ...visual } = canonical.visual!;
const PRIMARY_TOKENS = ['primary-yellow', 'white', 'near-black', 'accent-red'];

export const SAY_WHAT_PROFILE_V1: ChannelProfileInput = {
  ...canonical,
  visual,
  brand: { ...canonical.brand, colors: canonical.brand!.colors!.filter((c) => PRIMARY_TOKENS.includes(c.token)) },
  production: { videoCapUsd: null, animationCapUsd: null, imageModel: null, lookThreshold: null },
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
