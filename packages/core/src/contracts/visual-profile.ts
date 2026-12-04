import { z } from 'zod';
import {
  ARCHIVAL_PREFERENCES,
  ASPECT_RATIOS,
  CAMERA_STYLES,
  FILM_GRAINS,
  GRAPHICS_PREFERENCES,
  MOTION_INTENSITIES,
  PRODUCTION_METHODS,
  VISUAL_APPROACHES,
  VISUAL_DENSITIES,
  VISUAL_REALISMS,
  VISUAL_RESOLUTIONS,
} from '../enums.ts';

/**
 * Visual Style Profiles: the look of a documentary, saved and reused like a
 * voice profile. A family has immutable versions; a project chooses one
 * (following its current version, pinned to one, or the library default) and
 * may override settings on its choice without changing the profile. Every
 * storyboard version freezes the effective configuration it was planned with.
 *
 * Provider-neutral: realism, camera language, lenses, colour, light, grain,
 * frame, motion, density, archival and graphics preferences, generation
 * limits, the default approach and a cost ceiling. Provider and model
 * preferences are free strings checked against the visual catalog (an
 * unknown one is a warning, never a vendor enum).
 */

const Text = z.string().trim().max(200);
const Words = z.array(z.string().trim().min(1).max(60)).max(8);

/** A provider (and model) a production method should be recommended first. */
export const ProviderPreference = z.object({ provider: z.string().trim().min(1).max(60), model: z.string().trim().min(1).max(100).optional() });
export type ProviderPreference = z.infer<typeof ProviderPreference>;

export const VisualStyleProfileConfig = z.object({
  realism: z.enum(VISUAL_REALISMS),
  cameraLanguage: z.object({ style: z.enum(CAMERA_STYLES), note: Text }),
  /** Focal lengths or lens character ("35mm", "long-lens compression"). */
  lenses: Words,
  colour: z.object({ treatment: Text, palette: Words }),
  lighting: Text,
  filmGrain: z.enum(FILM_GRAINS),
  aspectRatio: z.enum(ASPECT_RATIOS),
  resolution: z.enum(VISUAL_RESOLUTIONS),
  motionIntensity: z.enum(MOTION_INTENSITIES),
  density: z.enum(VISUAL_DENSITIES),
  archival: z.enum(ARCHIVAL_PREFERENCES),
  graphics: z.enum(GRAPHICS_PREFERENCES),
  generation: z.object({
    /** Share of the runtime (0–1) generated video may cover before GENERATED_VIDEO_SHARE warns. */
    maxGeneratedVideoShare: z.number().min(0).max(1),
    /** Prefer an animated still to generated video where the treatment allows both. */
    preferStillMotion: z.boolean(),
    /** Reroll allowances per method, over DEFAULT_REROLLS. */
    rerolls: z.partialRecord(z.enum(PRODUCTION_METHODS), z.number().min(0).max(10)),
  }),
  /** The approach a new storyboard plans in full (the other two are costed beside it). */
  approach: z.enum(VISUAL_APPROACHES),
  /** Providers (and models) to recommend first, per method, in order. The presets name none. */
  providerPreferences: z.partialRecord(z.enum(PRODUCTION_METHODS), z.array(ProviderPreference).max(6)),
  /** COST_HIGH warns above either (null: no ceiling). */
  costCeilingUsd: z.object({ perFinishedMinute: z.number().min(0).nullable(), total: z.number().min(0).nullable() }),
  notes: z.string().trim().max(1000),
});
export type VisualStyleProfileConfig = z.infer<typeof VisualStyleProfileConfig>;

const shape = VisualStyleProfileConfig.shape;

/**
 * What a project sets over its chosen profile version: any setting, nested
 * objects key by key. Stored on the project's selection, never on the
 * profile. Strict: a key it does not take is refused, never dropped.
 */
export const VisualConfigOverrides = z
  .object({
    realism: shape.realism.optional(),
    cameraLanguage: shape.cameraLanguage.partial().strict().optional(),
    lenses: shape.lenses.optional(),
    colour: shape.colour.partial().strict().optional(),
    lighting: shape.lighting.optional(),
    filmGrain: shape.filmGrain.optional(),
    aspectRatio: shape.aspectRatio.optional(),
    resolution: shape.resolution.optional(),
    motionIntensity: shape.motionIntensity.optional(),
    density: shape.density.optional(),
    archival: shape.archival.optional(),
    graphics: shape.graphics.optional(),
    generation: shape.generation.partial().strict().optional(),
    approach: shape.approach.optional(),
    providerPreferences: shape.providerPreferences.optional(),
    costCeilingUsd: shape.costCeilingUsd.partial().strict().optional(),
    notes: shape.notes.optional(),
  })
  .strict();
export type VisualConfigOverrides = z.infer<typeof VisualConfigOverrides>;

/** How a version was made. */
export const VisualProfileOrigin = z.discriminatedUnion('kind', [
  /** One of the seeded presets (VISUAL_PROFILE_PRESETS, made at the library's first use; CHANNEL_VISUAL_PRESETS, made when first asked for). */
  z.object({ kind: z.literal('PRESET'), preset: z.string() }),
  /** From DEFAULT_VISUAL_PROFILE_CONFIG. */
  z.object({ kind: z.literal('DEFAULTS') }),
  /** Created in the library. */
  z.object({ kind: z.literal('LIBRARY') }),
  /** An edit: a new version of its family based on another. */
  z.object({ kind: z.literal('EDIT'), basedOnVersion: z.number().int() }),
  /** The first version of a new family, copied from another family's version. */
  z.object({ kind: z.literal('DUPLICATE'), fromFamily: z.string(), fromVersion: z.number().int() }),
]);
export type VisualProfileOrigin = z.infer<typeof VisualProfileOrigin>;

/**
 * How a project's profile version is chosen: following a family's current
 * version, pinned to one, or the library default; CHANNEL: the current
 * version of the family its channel's profile names (the project chose none).
 */
export const VISUAL_SELECTION_MODES = ['FOLLOW', 'PIN', 'DEFAULT', 'CHANNEL'] as const;
export type VisualSelectionMode = (typeof VISUAL_SELECTION_MODES)[number];

/** Where an effective setting came from: the profile version, or the project's overrides. */
export const VISUAL_CONFIG_SOURCES = ['PROFILE', 'PROJECT'] as const;
export type VisualConfigSource = (typeof VISUAL_CONFIG_SOURCES)[number];

/** Where each setting that is not the profile version's came from, by path ("density", "generation.maxGeneratedVideoShare"). */
export const VisualConfigProvenance = z.record(z.string(), z.enum(VISUAL_CONFIG_SOURCES));
export type VisualConfigProvenance = z.infer<typeof VisualConfigProvenance>;

/** The profile a storyboard version was planned with, frozen into it. */
export const VisualProfileSnapshot = z.object({
  mode: z.enum(VISUAL_SELECTION_MODES),
  /** The project's selection revision it was resolved at (0: no choice made yet). */
  revision: z.number().int().min(0),
  familyId: z.string(),
  familyName: z.string(),
  profileId: z.string(),
  /** The version's own name, as it was made. */
  name: z.string(),
  version: z.number().int().min(1),
  overrides: VisualConfigOverrides,
  effective: VisualStyleProfileConfig,
  provenance: VisualConfigProvenance,
});
export type VisualProfileSnapshot = z.infer<typeof VisualProfileSnapshot>;

/** A seeded preset: provider-neutral settings, no provider or model preference (the user adds those). */
export interface VisualProfilePreset {
  /** Stable key, recorded in the origin of the version made from it. */
  key: string;
  name: string;
  description: string;
  config: VisualStyleProfileConfig;
}

const NO_CEILING = { perFinishedMinute: null, total: null };

/** Freezes an object and every object in it. */
function deepFreeze<T extends object>(o: T): T {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

/**
 * The five presets of brief §21, created in the library on first use. The
 * first is the library default until the user chooses another; the effective
 * profile of a project that has chosen none is the library default.
 */
export const VISUAL_PROFILE_PRESETS: readonly VisualProfilePreset[] = deepFreeze([
  {
    key: 'cinematic-history',
    name: 'Cinematic History',
    description: 'Period reconstruction with classical camera work, warm natural light and documents where the record exists.',
    config: {
      realism: 'CINEMATIC',
      cameraLanguage: { style: 'CLASSICAL', note: 'Composed frames, slow deliberate moves; wide to establish, close for detail.' },
      lenses: ['24mm', '35mm', '50mm', '85mm'],
      colour: { treatment: 'Warm, slightly desaturated period palette', palette: ['umber', 'ochre', 'slate', 'candlelight amber'] },
      lighting: 'Natural and practical light: window light by day, candle and fire light at night.',
      filmGrain: 'LIGHT',
      aspectRatio: '16:9',
      resolution: '1080p',
      motionIntensity: 'MEDIUM',
      density: 'BALANCED',
      archival: 'WHEN_AVAILABLE',
      graphics: 'BALANCED',
      generation: { maxGeneratedVideoShare: 0.5, preferStillMotion: false, rerolls: {} },
      approach: 'C',
      providerPreferences: {},
      costCeilingUsd: NO_CEILING,
      notes: '',
    },
  },
  {
    key: 'corporate-investigative',
    name: 'Corporate Investigative',
    description: 'Documents, data and sourced footage first; restrained, clean reconstruction only where the record is silent.',
    config: {
      realism: 'PHOTOREAL',
      cameraLanguage: { style: 'OBSERVATIONAL', note: 'Steady, unshowy framing; slow push-ins on documents and figures.' },
      lenses: ['35mm', '50mm', 'macro for documents'],
      colour: { treatment: 'Cool, neutral and clean', palette: ['steel blue', 'graphite', 'paper white'] },
      lighting: 'Soft, even office and overcast daylight.',
      filmGrain: 'NONE',
      aspectRatio: '16:9',
      resolution: '1080p',
      motionIntensity: 'LOW',
      density: 'BALANCED',
      archival: 'PREFER',
      graphics: 'RICH',
      generation: { maxGeneratedVideoShare: 0.25, preferStillMotion: true, rerolls: {} },
      approach: 'B',
      providerPreferences: {},
      costCeilingUsd: NO_CEILING,
      notes: '',
    },
  },
  {
    key: 'dark-true-crime',
    name: 'Dark True Crime',
    description: 'Low-key, high-contrast reconstruction held back by the evidence: places, objects and records more than faces.',
    config: {
      realism: 'CINEMATIC',
      cameraLanguage: { style: 'STYLISED', note: 'Slow creeping moves, partial frames, faces kept out of reach.' },
      lenses: ['35mm', '85mm', 'long-lens compression'],
      colour: { treatment: 'Low-key, desaturated with deep shadows', palette: ['ink black', 'sodium orange', 'cold teal'] },
      lighting: 'Hard single sources, pools of light, night exteriors.',
      filmGrain: 'MEDIUM',
      aspectRatio: '16:9',
      resolution: '1080p',
      motionIntensity: 'MEDIUM',
      density: 'SPARSE',
      archival: 'PREFER',
      graphics: 'MINIMAL',
      generation: { maxGeneratedVideoShare: 0.4, preferStillMotion: false, rerolls: {} },
      approach: 'C',
      providerPreferences: {},
      costCeilingUsd: NO_CEILING,
      notes: '',
    },
  },
  {
    key: 'clean-business-explainer',
    name: 'Clean Business Explainer',
    description: 'Clear graphics, products and data on a clean ground; motion design over footage.',
    config: {
      realism: 'GRAPHIC',
      cameraLanguage: { style: 'MINIMAL', note: 'Locked frames and simple moves that follow the information.' },
      lenses: ['50mm', 'macro for products'],
      colour: { treatment: 'Bright, clean and brand-neutral', palette: ['white', 'charcoal', 'one accent colour'] },
      lighting: 'Even, soft studio light.',
      filmGrain: 'NONE',
      aspectRatio: '16:9',
      resolution: '1080p',
      motionIntensity: 'MEDIUM',
      density: 'DENSE',
      archival: 'WHEN_AVAILABLE',
      graphics: 'RICH',
      generation: { maxGeneratedVideoShare: 0.15, preferStillMotion: true, rerolls: {} },
      approach: 'B',
      providerPreferences: {},
      costCeilingUsd: NO_CEILING,
      notes: '',
    },
  },
  {
    key: 'retro-documentary',
    name: 'Retro Documentary',
    description: 'Archival-led, the look of a broadcast documentary of an earlier age: stills moved slowly, heavy grain, faded colour.',
    config: {
      realism: 'CINEMATIC',
      cameraLanguage: { style: 'OBSERVATIONAL', note: 'Slow pans and zooms across stills; long holds.' },
      lenses: ['zoom lens', '50mm'],
      colour: { treatment: 'Faded film stock, lifted blacks', palette: ['faded teal', 'warm sepia', 'cream'] },
      lighting: 'Available light.',
      filmGrain: 'HEAVY',
      aspectRatio: '16:9',
      resolution: '1080p',
      motionIntensity: 'LOW',
      density: 'SPARSE',
      archival: 'PREFER',
      graphics: 'MINIMAL',
      generation: { maxGeneratedVideoShare: 0.3, preferStillMotion: true, rerolls: {} },
      approach: 'B',
      providerPreferences: {},
      costCeilingUsd: NO_CEILING,
      notes: '',
    },
  },
]);

/**
 * Presets a channel's look asks for, beside the five: made in the library
 * the same way (once, provider-neutral, known by their origin) but only when
 * first asked for (ensureVisualPreset), never at the library's first use, so
 * a library nobody asked for one in keeps the five. Never the library
 * default.
 */
export const CHANNEL_VISUAL_PRESETS: readonly VisualProfilePreset[] = deepFreeze([
  {
    key: 'illustrated-documentary',
    name: 'Illustrated Documentary',
    description: 'A premium illustrated documentary in the graphic-novel manner: drawn places, people and objects with bold outlines, cel shading and dramatic light; never archival material.',
    config: {
      realism: 'ILLUSTRATED',
      cameraLanguage: { style: 'STYLISED', note: 'Graphic-novel framing: dramatic perspective, low and high angles, deep layered staging; slow pushes and parallax through the depth.' },
      lenses: ['wide-angle perspective', '35mm', '50mm', 'telephoto compression'],
      colour: { treatment: 'Cinematic colour: rich, controlled palettes, warm light against cool shadow', palette: ['ink black', 'deep teal', 'amber', 'crimson'] },
      lighting: 'Dramatic light drawn into every picture: a strong key with rim light, deep shadows and beams of light; depth and atmosphere (haze, dust, fog).',
      filmGrain: 'NONE',
      aspectRatio: '16:9',
      resolution: '1080p',
      motionIntensity: 'MEDIUM',
      density: 'BALANCED',
      archival: 'NEVER',
      graphics: 'BALANCED',
      generation: { maxGeneratedVideoShare: 0.2, preferStillMotion: true, rerolls: {} },
      approach: 'A',
      providerPreferences: {},
      costCeilingUsd: NO_CEILING,
      notes:
        'Fully illustrated: places, people and objects drawn in one consistent graphic-novel language, with bold controlled outlines, rich cel shading, dramatic light and perspective, depth, atmosphere and cinematic colour. People are drawn too: anonymous and period figures in the same language, and a real person as a drawn figure that does not identify them or a silhouette, never a generated likeness. Never archival material, never flat vector clip art, never a photoreal picture, never a drawn figure pasted on a photograph.',
    },
  },
  {
    key: 'cut-out-cartoon',
    name: 'Cut-out Cartoon',
    description: 'A jovial cut-out cartoon explainer: round-headed figures acting on a flat-coloured stage, with pops, thought bubbles, maps, scales, banners and insert cards; never archival material.',
    config: {
      realism: 'ILLUSTRATED',
      cameraLanguage: { style: 'MINIMAL', note: 'A flat stage seen straight on: wide and medium frames, quick punch-ins on a beat, pans across a place; never film angles, macro or depth of field.' },
      lenses: ['flat wide stage', 'medium two-shot', 'insert card'],
      colour: { treatment: 'Flat, warm, saturated colour with a black outline; no shading, no gradients', palette: ['warm cream', 'brick red', 'leaf green', 'sky blue'] },
      lighting: 'Flat even light on every figure and object; time of day is a colour wash over the stage, never painted shadows.',
      filmGrain: 'NONE',
      aspectRatio: '16:9',
      resolution: '1080p',
      motionIntensity: 'HIGH',
      density: 'BALANCED',
      archival: 'NEVER',
      graphics: 'RICH',
      generation: { maxGeneratedVideoShare: 0, preferStillMotion: true, rerolls: {} },
      approach: 'A',
      providerPreferences: {},
      costCeilingUsd: NO_CEILING,
      notes:
        'A cut-out cartoon: giant round heads, stick-thin limbs, dot eyes, flat colours, no shading, a wobbly black outline. Every shot is a scene the stage can act: the people of the story in the costume of its time and place, doing one clear thing with an expression (a pose), in a simple set; an object on a table or on an insert card; a comparison on a scale; a place on a labelled map; a legend under a banner; a record as a stamped paper. People are drawn too: anonymous and period figures, and a real person as a generic figure with a name label, never a generated likeness. Never archival material, never a photoreal or painted picture, never a drawn figure pasted on a photograph.',
    },
  },
]);

/** A preset by its key: one of the five, or one a channel asks for (undefined: no such preset). */
export const visualPreset = (key: string): VisualProfilePreset | undefined => [...VISUAL_PROFILE_PRESETS, ...CHANNEL_VISUAL_PRESETS].find((p) => p.key === key);

/** The library default until the user chooses another. */
export const DEFAULT_VISUAL_PRESET = 'cinematic-history';

/** A new profile's starting point: the default preset's settings (frozen; copy before changing). */
export const DEFAULT_VISUAL_PROFILE_CONFIG: VisualStyleProfileConfig = VISUAL_PROFILE_PRESETS.find((p) => p.key === DEFAULT_VISUAL_PRESET)!.config;
