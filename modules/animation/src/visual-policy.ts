import { HISTORY_ECONOMICS_PROFILE, type ChannelProfile, type ChannelVisual } from '@docengine/core';

/**
 * The channel's visual policy as the animation engine applies it: what its
 * prompts call the channel (identity.descriptor) and its pictures
 * (visual.medium), how pictures are lit and shaded, who stands on the stage
 * and whether costumes are those of the period. Every prompt, check and
 * staging rule of the engine reads it from the production's resolved profile
 * (the guide version the project is pinned to); the defaults are the History
 * & Economics cut-out cartoon, whose prompts stay word for word what they were.
 *
 * Whatever the light and shading, a sprite (a character, a pose, a prop) is
 * always drawn isolated on pure white with no cast shadow and a closed bold
 * outline: the edge key-out cuts it out, and a dark or busy background (or a
 * rim of light bleeding into the white) would defeat it. Only a set carries
 * the scene's light, atmosphere and depth, and only under dramatic lighting.
 */

export type VisualPolicy = Pick<ChannelVisual, 'medium' | 'lighting' | 'shading' | 'presence' | 'periodCostume'> & {
  /** What the prompts call the channel ("cut-out cartoon history channel"). */
  descriptor: string;
  /** The presenter's cast key (identity.presenter): drawn from its own master, never painted from a prompt or cast in a story scene. */
  presenter: string | null;
};

export function visualPolicy(profile: Pick<ChannelProfile, 'identity' | 'visual'>): VisualPolicy {
  const v = profile.visual;
  return { descriptor: profile.identity.descriptor, medium: v.medium, lighting: v.lighting, shading: v.shading, presence: v.presence, periodCostume: v.periodCostume, presenter: profile.identity.presenter?.castKey ?? null };
}

/** The History & Economics policy: what a project in no channel, and a guide version stored before profiles, read. */
export const DEFAULT_VISUAL_POLICY: VisualPolicy = Object.freeze(visualPolicy(HISTORY_ECONOMICS_PROFILE));

/** The cut-out look: flat even light and no shading (time of day is a tint the renderer lays over the stage). */
export const flatLook = (v: Pick<VisualPolicy, 'lighting' | 'shading'>): boolean => v.lighting === 'flat-even' && v.shading === 'none';

/** Light is drawn into the pictures (sets carry it; sprites carry a key and a rim light), never a tint over the stage. */
export const dramaticLight = (v: Pick<VisualPolicy, 'lighting'>): boolean => v.lighting === 'dramatic';

/** A character is on stage in every scene: the viewer's guide (a FICTION character) stands in where the record shows nobody. */
export const guideInEveryScene = (v: Pick<VisualPolicy, 'presence'>): boolean => v.presence === 'every-scene';

/**
 * The worked examples the prompts teach with (a page of a 1637 text, the
 * guide on the quay, a jug and a slate) were written for the cut-out period
 * cartoon with a guide in every scene; any other policy is taught with
 * neutral examples that fit it.
 */
export const cutOutExamples = (v: Pick<VisualPolicy, 'lighting' | 'shading' | 'presence' | 'periodCostume'>): boolean => flatLook(v) && guideInEveryScene(v) && v.periodCostume;

/** "a cut-out cartoon …", "an illustrated …". */
export const withArticle = (s: string): string => `${/^[aeiou]/i.test(s.trim()) ? 'an' : 'a'} ${s.trim()}`;

/** The look's light and shading in a few words, for the judges ("cel shading, dramatic key and rim light"); empty for the flat look. */
export function lookWords(v: Pick<VisualPolicy, 'lighting' | 'shading'>): string {
  return [v.shading === 'cel' ? 'cel shading' : null, v.lighting === 'dramatic' ? 'dramatic key and rim light' : null].filter(Boolean).join(', ');
}
