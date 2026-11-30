import { z } from 'zod';
import { ShotKey } from './storyboard.ts';

/**
 * Render spec — the one input of the animation renderer (`@docengine/render`)
 * and, later, the edit manifest. A spec is plain JSON: every scene is placed
 * on the output timeline (ms), every asset is a URL or a path inside the
 * render's public directory, and every on-screen label (fiction labels,
 * "Illustration", "Illustrative shape, not data") comes from here, never from
 * renderer code.
 *
 * Timing rules (checked): scenes are in order and cover 0..durationMs with no
 * gap; two neighbours overlap only for a cross-fade (out "fade" meets in
 * "fade"), by at most RENDER_LIMITS.maxOverlapMs and less than half of
 * either scene; a scene never overlaps any scene but its neighbours.
 */

export const RENDER_SPEC_VERSION = 1;

export const RENDER_TEMPLATES = ['painted', 'map', 'document', 'chart', 'timeline', 'motion'] as const;
export type RenderTemplate = (typeof RENDER_TEMPLATES)[number];

/** cut: hard; fade: cross-fade with an overlapping neighbour, else from/to black over transitionMs; dip: through black over transitionMs. */
export const RENDER_TRANSITIONS = ['cut', 'fade', 'dip'] as const;
export type RenderTransition = (typeof RENDER_TRANSITIONS)[number];

export const RENDER_EFFECT_KINDS = ['candle', 'fog', 'smoke', 'snow', 'rain', 'dust', 'embers', 'water'] as const;
export type RenderEffectKind = (typeof RENDER_EFFECT_KINDS)[number];

export const RENDER_EASINGS = ['linear', 'in', 'out', 'inOut'] as const;
export type RenderEasing = (typeof RENDER_EASINGS)[number];

export const RENDER_CAPTION_STYLES = ['subtitle', 'shorts'] as const;
export type RenderCaptionStyle = (typeof RENDER_CAPTION_STYLES)[number];

export const RENDER_LIMITS = {
  fps: 30,
  /** Production frame sizes; any even 16:9 or 9:16 size from minSide up renders (small sizes are for tests and previews). */
  landscape: { width: 1920, height: 1080 },
  portrait: { width: 1080, height: 1920 },
  minSide: 180,
  maxSide: 3840,
  maxDurationMs: 4 * 60 * 60 * 1000,
  minSceneMs: 200,
  maxOverlapMs: 2000,
  maxTransitionMs: 2000,
  /** Depth-parallax amplitude in UV: larger tears near edges. */
  maxParallax: 0.035,
  maxZoom: 2,
} as const;

// ── Primitives ───────────────────────────────────────────────────────────────

/** An http(s) URL, or a relative path inside the render's public directory (no "..", no leading "/"). */
export const RenderAsset = z
  .string()
  .min(1)
  .max(2000)
  .refine((s) => /^https?:\/\/\S+$/.test(s) || (!/^[/\\]/.test(s) && !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.split(/[/\\]/).includes('..')), {
    message: 'an http(s) URL or a relative path inside the public directory',
  });
export type RenderAsset = z.infer<typeof RenderAsset>;

const Ms = z.number().int().min(0).max(RENDER_LIMITS.maxDurationMs);
const Unit = z.number().min(0).max(1);
const Colour = z.string().regex(/^#([0-9a-f]{6}|[0-9a-f]{8})$/i, 'a hex colour such as "#c8913f"');
const FontFamily = z.string().trim().min(1).max(200);
const Text = (max: number) => z.string().trim().min(1).max(max);

/** A point in the frame, 0..1 of width and height from the top left. */
export const RenderPoint = z.object({ x: Unit, y: Unit });
export type RenderPoint = z.infer<typeof RenderPoint>;

/** A rectangle in the frame or an image, 0..1 from the top left. */
export const RenderRegion = z
  .object({ x: Unit, y: Unit, w: z.number().gt(0).max(1), h: z.number().gt(0).max(1) })
  .refine((r) => r.x + r.w <= 1.000001 && r.y + r.h <= 1.000001, { message: 'the region must lie inside the frame' });
export type RenderRegion = z.infer<typeof RenderRegion>;

// ── Style pack ───────────────────────────────────────────────────────────────

/** A channel's look as data: colours, fonts and the strength of the always-on grade and grain. */
export const RenderStylePack = z.object({
  name: Text(80),
  palette: z.object({
    /** Behind everything; what dips go through. */
    background: Colour,
    /** Centre of dark cards (motion, chart, timeline). */
    surface: Colour,
    /** Map and document paper. */
    paper: Colour,
    /** Text on paper. */
    ink: Colour,
    /** Text on dark. */
    text: Colour,
    /** Secondary text, axes, notes. */
    muted: Colour,
    /** Lines, rules, bars, the current caption word. */
    accent: Colour,
    /** Focus place, timeline marks. */
    highlight: Colour,
  }),
  fonts: z.object({ display: FontFamily, body: FontFamily, caption: FontFamily }),
  grain: Unit,
  vignette: Unit,
});
export type RenderStylePack = z.infer<typeof RenderStylePack>;

/** Style pack V1 for history/economics (Dutch Golden Age). */
export const DEFAULT_RENDER_STYLE: RenderStylePack = {
  name: 'Golden Age',
  palette: {
    background: '#0b0705',
    surface: '#2a1b10',
    paper: '#d9c49a',
    ink: '#2b1d10',
    text: '#e9d3a4',
    muted: '#a88a5c',
    accent: '#c8913f',
    highlight: '#8b1e1e',
  },
  fonts: { display: '"DejaVu Serif", Georgia, serif', body: '"DejaVu Serif", Georgia, serif', caption: '"DejaVu Sans", Arial, sans-serif' },
  grain: 0.6,
  vignette: 0.6,
};

// ── Template params ──────────────────────────────────────────────────────────

const CameraPose = z.object({
  /** Parallax offset in UV: near layers move by x·(depth − focus). */
  x: z.number().min(-RENDER_LIMITS.maxParallax).max(RENDER_LIMITS.maxParallax),
  y: z.number().min(-RENDER_LIMITS.maxParallax).max(RENDER_LIMITS.maxParallax),
  zoom: z.number().min(1).max(RENDER_LIMITS.maxZoom),
});

export const RenderEffect = z.object({
  kind: z.enum(RENDER_EFFECT_KINDS),
  intensity: Unit,
  /** Light source for candle, waterline (y) for water; ignored by the rest. */
  position: RenderPoint.optional(),
});
export type RenderEffect = z.infer<typeof RenderEffect>;

/** One painting + its depth map, a depth-parallax camera move and effect layers. */
export const RenderPaintedParams = z.object({
  image: RenderAsset,
  /** Greyscale depth map, white = near, same framing as the image. */
  depth: RenderAsset,
  camera: z.object({
    from: CameraPose,
    to: CameraPose,
    /** Depth (0 far .. 1 near) that stays still while the camera moves. */
    focus: Unit,
    easing: z.enum(RENDER_EASINGS),
  }),
  effects: z.array(RenderEffect).max(6),
  /** On-screen label such as "Illustration" or a fiction label. */
  label: Text(120).optional(),
});
export type RenderPaintedParams = z.infer<typeof RenderPaintedParams>;

/** A schematic locator map: relative positions only, never an invented coastline. */
export const RenderMapParams = z.object({
  places: z
    .array(z.object({ name: Text(60), x: Unit, y: Unit, focus: z.boolean().optional() }))
    .min(1)
    .max(20),
  title: Text(120).optional(),
  /** Always shown, e.g. "Schematic: places shown by relative position". */
  note: Text(160),
});
export type RenderMapParams = z.infer<typeof RenderMapParams>;

/** A sourced file zoomed to its regions in turn, or notes on paper; the label says which it is. */
export const RenderDocumentParams = z
  .object({
    image: RenderAsset.optional(),
    /** Regions of the image the camera visits in order. */
    regions: z.array(RenderRegion).max(8).optional(),
    /** Always shown, e.g. "Illustration — not a historical document". */
    label: Text(160),
    /** Notes shown as paper slips, one after another. */
    text: z.array(Text(200)).min(1).max(6).optional(),
  })
  .refine((d) => d.image !== undefined || d.text !== undefined, { message: 'a document needs an image or text' })
  .refine((d) => d.regions === undefined || d.image !== undefined, { message: 'regions need an image', path: ['regions'] });
export type RenderDocumentParams = z.infer<typeof RenderDocumentParams>;

/** A drawn chart; data must cite a source, an illustrative shape is labelled so. */
export const RenderChartParams = z
  .object({
    kind: z.enum(['line', 'bar']),
    title: Text(120),
    series: z.object({
      label: Text(80),
      points: z
        .array(z.object({ x: Text(30), y: z.number() }))
        .min(2)
        .max(40),
    }),
    illustrative: z.boolean(),
    /** Shown under the title, e.g. "Source: …". Required for data. */
    sourceNote: Text(200).optional(),
    /** Shown under the title, e.g. "Illustrative shape, not data". Required for an illustrative shape. */
    label: Text(160).optional(),
  })
  .refine((c) => c.illustrative || c.sourceNote !== undefined, { message: 'a data chart needs a source note', path: ['sourceNote'] })
  .refine((c) => !c.illustrative || c.label !== undefined, { message: 'an illustrative shape needs its label', path: ['label'] });
export type RenderChartParams = z.infer<typeof RenderChartParams>;

export const RenderTimelineParams = z.object({
  events: z
    .array(z.object({ date: Text(40), label: Text(100) }))
    .min(1)
    .max(12),
  title: Text(120).optional(),
});
export type RenderTimelineParams = z.infer<typeof RenderTimelineParams>;

/** title: title card; kinetic: words in one by one; chapter: chapter opener (subtitle is the overline). */
export const RenderMotionParams = z.object({
  kind: z.enum(['title', 'kinetic', 'chapter']),
  text: Text(160),
  subtitle: Text(160).optional(),
});
export type RenderMotionParams = z.infer<typeof RenderMotionParams>;

// ── Scenes ───────────────────────────────────────────────────────────────────

const SceneBase = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'letters, digits, "-" or "_"'),
  /** The storyboard shot this scene renders; null for a scene no shot owns (a chapter opener). */
  shotKey: ShotKey.nullable(),
  startMs: Ms,
  endMs: Ms,
  transitionIn: z.enum(RENDER_TRANSITIONS),
  transitionOut: z.enum(RENDER_TRANSITIONS),
});

export const RenderScene = z.discriminatedUnion('template', [
  SceneBase.extend({ template: z.literal('painted'), params: RenderPaintedParams }),
  SceneBase.extend({ template: z.literal('map'), params: RenderMapParams }),
  SceneBase.extend({ template: z.literal('document'), params: RenderDocumentParams }),
  SceneBase.extend({ template: z.literal('chart'), params: RenderChartParams }),
  SceneBase.extend({ template: z.literal('timeline'), params: RenderTimelineParams }),
  SceneBase.extend({ template: z.literal('motion'), params: RenderMotionParams }),
]);
export type RenderScene = z.infer<typeof RenderScene>;

// ── Captions and audio ───────────────────────────────────────────────────────

/** A spoken word on the output timeline (bracketed performance tags are dropped by the renderer). */
export const RenderCaptionWord = z.object({ text: Text(80), startMs: Ms, endMs: Ms });
export type RenderCaptionWord = z.infer<typeof RenderCaptionWord>;

/** subtitle: ≤ 2 lines, current word highlighted (16:9); shorts: a few big words, the current one pops (9:16). */
export const RenderCaptions = z.object({
  words: z.array(RenderCaptionWord).max(100_000),
  style: z.enum(RENDER_CAPTION_STYLES),
});
export type RenderCaptions = z.infer<typeof RenderCaptions>;

/** The narration the timeline is cut to, and the finished mix once made. Not rendered into the (silent) video. */
export const RenderAudio = z.object({ narration: RenderAsset, mixed: RenderAsset.optional() });
export type RenderAudio = z.infer<typeof RenderAudio>;

// ── Spec ─────────────────────────────────────────────────────────────────────

const isAspect = (w: number, h: number) => w * 9 === h * 16 || w * 16 === h * 9;

export const RenderSpec = z
  .object({
    version: z.literal(RENDER_SPEC_VERSION),
    fps: z.literal(RENDER_LIMITS.fps),
    width: z.number().int().min(RENDER_LIMITS.minSide).max(RENDER_LIMITS.maxSide),
    height: z.number().int().min(RENDER_LIMITS.minSide).max(RENDER_LIMITS.maxSide),
    durationMs: Ms.min(1),
    /** Length of dips and of fades that meet no overlapping neighbour. */
    transitionMs: z.number().int().min(0).max(RENDER_LIMITS.maxTransitionMs),
    style: RenderStylePack,
    scenes: z.array(RenderScene).min(1).max(2000),
    captions: RenderCaptions.optional(),
    audio: RenderAudio.optional(),
  })
  .superRefine((spec, ctx) => {
    if (!isAspect(spec.width, spec.height) || spec.width % 2 || spec.height % 2) {
      ctx.addIssue({ code: 'custom', path: ['width'], message: `${spec.width}x${spec.height} is not an even 16:9 or 9:16 size` });
    }
    const ids = new Set<string>();
    spec.scenes.forEach((s, i) => {
      if (ids.has(s.id)) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'id'], message: `Duplicate scene id "${s.id}"` });
      ids.add(s.id);
      if (s.endMs - s.startMs < RENDER_LIMITS.minSceneMs) {
        ctx.addIssue({ code: 'custom', path: ['scenes', i, 'endMs'], message: `A scene lasts at least ${RENDER_LIMITS.minSceneMs} ms` });
      }
      if (s.endMs > spec.durationMs) ctx.addIssue({ code: 'custom', path: ['scenes', i, 'endMs'], message: 'The scene ends after the video' });
    });
    const first = spec.scenes[0];
    const last = spec.scenes[spec.scenes.length - 1];
    if (first && first.startMs !== 0) ctx.addIssue({ code: 'custom', path: ['scenes', 0, 'startMs'], message: 'The first scene starts at 0' });
    if (last && last.endMs !== spec.durationMs) {
      ctx.addIssue({ code: 'custom', path: ['scenes', spec.scenes.length - 1, 'endMs'], message: 'The last scene ends at durationMs' });
    }
    for (let i = 1; i < spec.scenes.length; i++) {
      const prev = spec.scenes[i - 1]!;
      const next = spec.scenes[i]!;
      const path = ['scenes', i, 'startMs'];
      if (next.startMs > prev.endMs) {
        ctx.addIssue({ code: 'custom', path, message: `Gap of ${next.startMs - prev.endMs} ms before scene "${next.id}"` });
        continue;
      }
      if (next.startMs <= prev.startMs || next.endMs <= prev.endMs) {
        ctx.addIssue({ code: 'custom', path, message: `Scene "${next.id}" is out of order` });
        continue;
      }
      const overlap = prev.endMs - next.startMs;
      if (overlap === 0) continue;
      if (prev.transitionOut !== 'fade' || next.transitionIn !== 'fade') {
        ctx.addIssue({ code: 'custom', path, message: `Scenes "${prev.id}" and "${next.id}" overlap without a cross-fade` });
      } else if (overlap > RENDER_LIMITS.maxOverlapMs || overlap * 2 >= prev.endMs - prev.startMs || overlap * 2 >= next.endMs - next.startMs) {
        ctx.addIssue({ code: 'custom', path, message: `The cross-fade into "${next.id}" is too long (${overlap} ms)` });
      }
      const before = spec.scenes[i - 2];
      if (before && before.endMs > next.startMs) {
        ctx.addIssue({ code: 'custom', path, message: `Scene "${next.id}" overlaps "${before.id}", which is not its neighbour` });
      }
    }
    const words = spec.captions?.words ?? [];
    words.forEach((w, i) => {
      if (w.endMs < w.startMs) ctx.addIssue({ code: 'custom', path: ['captions', 'words', i, 'endMs'], message: 'A word ends before it starts' });
      if (w.endMs > spec.durationMs) ctx.addIssue({ code: 'custom', path: ['captions', 'words', i, 'endMs'], message: 'The word ends after the video' });
      const prev = words[i - 1];
      if (prev && w.startMs < prev.startMs) ctx.addIssue({ code: 'custom', path: ['captions', 'words', i, 'startMs'], message: 'Words are out of order' });
    });
  });
export type RenderSpec = z.infer<typeof RenderSpec>;
