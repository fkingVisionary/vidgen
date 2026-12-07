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

/** The channel's presenter (identity.presenter): drawn from its own master, never painted from a prompt or cast in a story scene. */
export interface PresenterPolicy {
  castKey: string;
  name: string;
  aliases: readonly string[];
  /** Its locked traits in words (null: none written). */
  look: string | null;
}

export type VisualPolicy = Pick<ChannelVisual, 'medium' | 'lighting' | 'shading' | 'presence' | 'periodCostume'> & {
  /** What the prompts call the channel ("cut-out cartoon history channel"). */
  descriptor: string;
  presenter: PresenterPolicy | null;
};

export function visualPolicy(profile: Pick<ChannelProfile, 'identity' | 'visual'>): VisualPolicy {
  const v = profile.visual;
  const p = profile.identity.presenter;
  const presenter = p ? { castKey: p.castKey, name: p.name, aliases: [...(p.aliases ?? [])], look: p.look ?? null } : null;
  return { descriptor: profile.identity.descriptor, medium: v.medium, lighting: v.lighting, shading: v.shading, presence: v.presence, periodCostume: v.periodCostume, presenter };
}

/** Why the channel's presenter is never a requested, planned or painted character. */
export const PRESENTER_NEVER_PAINTED = "it is the channel's presenter, drawn from its own master (never painted from a prompt)";

const ARTICLES = new Set(['the', 'a', 'an']);

/**
 * A name or key in the words the presenter is matched on: lower case,
 * accents, possessives and punctuation gone, a leading article and a copy's
 * number dropped ("The Say What? presenter", "the-say-what-presenter-2" and
 * "say-what-presenter" are all "say what presenter").
 */
export function nameWords(text: string): string {
  const words = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2019]s\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (words.length > 1 && ARTICLES.has(words[0]!)) words.shift();
  if (words.length > 1 && /^\d+$/.test(words.at(-1)!)) words.pop();
  return words.join(' ');
}

/**
 * Whether any of these keys or names is the channel's presenter: its cast
 * key, its name or one of its aliases, however written (see nameWords); a
 * name of several words also inside a longer one ("Say What presenter
 * mascot"). Never true on a channel without a presenter.
 */
export function isPresenter(v: Pick<VisualPolicy, 'presenter'>, ...texts: (string | null | undefined)[]): boolean {
  const p = v.presenter;
  if (!p) return false;
  const forms = [p.castKey, p.name, ...p.aliases].map(nameWords).filter(Boolean);
  return texts.some((t) => {
    const w = t ? nameWords(t) : '';
    return !!w && forms.some((f) => w === f || (f.includes(' ') && ` ${w} `.includes(` ${f} `)));
  });
}

/** The presenter in the words the story scenes' prompts use for it: its name and, when written, its look. */
export const presenterDescribed = (p: PresenterPolicy): string => `"${p.name}"${p.look ? ` (${p.look})` : ''}`;

/** The History & Economics policy: what a project in no channel, and a guide version stored before profiles, read. */
export const DEFAULT_VISUAL_POLICY: VisualPolicy = Object.freeze(visualPolicy(HISTORY_ECONOMICS_PROFILE));

/** The cut-out look: flat even light and no shading (time of day is a tint the renderer lays over the stage). */
export const flatLook = (v: Pick<VisualPolicy, 'lighting' | 'shading'>): boolean => v.lighting === 'flat-even' && v.shading === 'none';

/** Light is drawn into the pictures (sets carry it; sprites carry a key light, never a rim light), never a tint over the stage. */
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

/**
 * The cut-out cartoon that acts without a stand-in: the flat look on a channel
 * whose story scenes show only their own people (no guide in every scene).
 * Its liveliness is the look's own, never the guide's reactions: a pose and a
 * face for what each person is doing, pops, thought bubbles, the insert card
 * for a lone object. History & Economics (a guide in every scene) is not one:
 * its staging and prompts stay what its golden files hold.
 */
export const cartoonWithoutGuide = (v: Pick<VisualPolicy, 'lighting' | 'shading' | 'presence'>): boolean => flatLook(v) && !guideInEveryScene(v);

/**
 * The style anchors show how the channel draws, never what a picture shows: a
 * set painted with the set anchor as its reference is told so and checked for
 * the place it was asked for, and the anchor is never a scene's last-resort
 * set. The exception is History & Economics, whose set anchor is one of its
 * own places and whose cast prompts are frozen word for word (the approved
 * prototype's): a policy given without its presence (the prompts' default) is
 * that one too.
 */
export const anchorIsStyleOnly = (v: Pick<VisualPolicy, 'lighting' | 'shading'> & Partial<Pick<VisualPolicy, 'presence' | 'periodCostume'>>): boolean =>
  v.presence !== undefined && v.periodCostume !== undefined && !cutOutExamples({ lighting: v.lighting, shading: v.shading, presence: v.presence, periodCostume: v.periodCostume });

/** "a cut-out cartoon …", "an illustrated …". */
export const withArticle = (s: string): string => `${/^[aeiou]/i.test(s.trim()) ? 'an' : 'a'} ${s.trim()}`;

/** The look's light and shading in a few words, for the judges ("cel shading, dramatic key light"); empty for the flat look. */
export function lookWords(v: Pick<VisualPolicy, 'lighting' | 'shading'>): string {
  return [v.shading === 'cel' ? 'cel shading' : null, v.lighting === 'dramatic' ? 'dramatic key light' : null].filter(Boolean).join(', ');
}

// ── The staging rules (SW-031) ───────────────────────────────────────────────

/**
 * How a channel's story scenes are staged (the profile's visual.staging, SW-031): people in every shot, no
 * floating words, props on the floor or a table. Null: the channel has none, and every prompt, plan, check and
 * render is what it was (History & Economics, and every guide version stored before SW-031).
 */
export interface StagingRules {
  /** Every story shot shows at least one person of the story; an absence, a legend or a record is told through people. */
  people: boolean;
  /** False: no pops, no words in a bubble; the choreographer's answer has no pops field. */
  pops: boolean;
  /** A prop rests on the floor, the ground or a table top (never a sill, a ledge or a high shelf), or is held. */
  grounded: boolean;
}

export function stagingRules(profile: Pick<ChannelProfile, 'visual'> | null | undefined): StagingRules | null {
  const s = profile?.visual.staging;
  return s ? { people: s.peopleInEveryShot, pops: s.textPops, grounded: s.propsGrounded } : null;
}

/** The words the stage may draw: the guide's pacing, or none at all where the channel turns pops off (SW-031). */
export const onScreenTextOf = (guide: { pacing: { onScreenText: 'none' | 'marks' | 'words' }; profile: Pick<ChannelProfile, 'visual'> }): 'none' | 'marks' | 'words' =>
  stagingRules(guide.profile)?.pops === false ? 'none' : guide.pacing.onScreenText;

/**
 * Whether the channel stages its map shots (PILOT-FIX-5a): the cut-out cartoon without a guide that draws no words on
 * the picture (Say What?). Story 1's third render drew its two map shots with the schematic map template: a white grid
 * with a heading, named pins and a note, words on the picture and nobody in it, which the look judge marked down as
 * empty and wordy. There a map shot is a stage scene in a painted cartoon map set (the area seen from above, in the
 * channel's style, with no names on it) with the shot's people, the narrator in his corner as in any story scene.
 * Every other channel keeps its map template (History & Economics draws no words either, and its maps are as they were).
 */
export const stagesMaps = (guide: { pacing: { onScreenText: 'none' | 'marks' | 'words' }; profile: Pick<ChannelProfile, 'visual'> }): boolean =>
  cartoonWithoutGuide(guide.profile.visual) && onScreenTextOf(guide) === 'none';

/**
 * Whether the channel stages its chart, infographic, diagram and timeline shots (PILOT-FIX-6, KI-646): the cut-out
 * cartoon without a guide that draws no words on the picture (Say What?, SW-031), as for its maps (stagesMaps). The
 * chart and timeline templates draw a heading, axis labels, figures, dates and a source note: words on a channel that
 * draws none, with nobody in the shot. There such a shot is a stage scene like any other, in a set of the plan, its
 * people acting out what the chart or the timeline says (more and less, before and after), the narration saying the
 * figures and the dates. Every other channel keeps its chart and timeline templates exactly as they were.
 */
export const stagesCharts = (guide: { pacing: { onScreenText: 'none' | 'marks' | 'words' }; profile: Pick<ChannelProfile, 'visual'> }): boolean =>
  cartoonWithoutGuide(guide.profile.visual) && onScreenTextOf(guide) === 'none';
