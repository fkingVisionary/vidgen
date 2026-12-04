import { z } from 'zod';
import { narratorTimeIssues, RenderNarrator } from './narrator.ts';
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

/**
 * Version history (a spec is stored with the render, so old versions must stay readable):
 *  1 — painted, map, document, chart, timeline, motion; captions subtitle | shorts.
 *  2 — adds the `stage` template (cut-out cartoon), the `bold` caption style and the
 *      effect `variant` ('cartoon' flakes / flat glow). Purely additive: every v1 spec is
 *      a valid v2 spec unchanged, so parsing accepts version 1 and upgrades it to 2 in
 *      place (no field moves). A v1-only renderer must refuse version 2.
 *  The `presenter` and `clip` templates (an anthology episode's connective segments)
 *  and the spec's optional `boundary` (its own fade in from black and dip to black) came
 *  later, within version 2: a story's spec stays byte-identical (the History & Economics
 *  golden), and a renderer without them refuses those templates by name.
 */
export const RENDER_SPEC_VERSION = 2;
/** Versions RenderSpec still parses (each is upgraded to RENDER_SPEC_VERSION). */
export const RENDER_SPEC_READABLE_VERSIONS = [1, 2] as const;

export const RENDER_TEMPLATES = ['painted', 'map', 'document', 'chart', 'timeline', 'motion', 'stage', 'presenter', 'clip'] as const;
export type RenderTemplate = (typeof RENDER_TEMPLATES)[number];

/** cut: hard; fade: cross-fade with an overlapping neighbour, else from/to black over transitionMs; dip: through black over transitionMs. */
export const RENDER_TRANSITIONS = ['cut', 'fade', 'dip'] as const;
export type RenderTransition = (typeof RENDER_TRANSITIONS)[number];

export const RENDER_EFFECT_KINDS = ['candle', 'fog', 'smoke', 'snow', 'rain', 'dust', 'embers', 'water'] as const;
export type RenderEffectKind = (typeof RENDER_EFFECT_KINDS)[number];

export const RENDER_EASINGS = ['linear', 'in', 'out', 'inOut'] as const;
export type RenderEasing = (typeof RENDER_EASINGS)[number];

export const RENDER_CAPTION_STYLES = ['subtitle', 'shorts', 'bold'] as const;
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
  /** Stage template; "design px" are 1/1080 of the frame's short side. */
  stage: {
    maxActors: 12,
    maxProps: 24,
    maxPops: 40,
    maxShapes: 24,
    maxPoses: 40,
    maxKeys: 40,
    /** Actors stand inside the frame (x) and at most half their frame below it (y, feet). */
    actorY: { min: 0.05, max: 1.5 },
    actorHeight: { min: 0.05, max: 1.5 },
    /** Props and pops may start or end outside the frame (thrown in, dropped from above), not far. */
    offFrame: 0.5,
    maxArcPx: 1080,
    popSize: { min: 16, max: 400 },
    maxStrokePx: 40,
  },
  /** Presenter template (the mascot in front of an illustrated backdrop). */
  presenter: {
    maxBeats: 200,
    /** `mouth.levels` holds one level per frame, at most this many (10 minutes at 30 fps). */
    maxMouthFrames: 18_000,
    /** A lower third is on screen at least this long: a 12-frame slide in, a hold and a 12-frame slide out. */
    minLowerThirdMs: 1000,
    darken: { min: 0, max: 0.6 },
    /** Design px (1/1080 of the frame's short side). */
    blurPx: { min: 0, max: 12 },
    scale: { min: 0.5, max: 1 },
  },
  /** A clip may come up short of its scene by at most this much (one frame); the rest would freeze. */
  clipShortfallMs: 34,
  /** A spec's own boundary fades (§7.7 of the anthology design: a connective segment's 6-frame fade in and 8-frame dip). */
  maxBoundaryMs: 2000,
} as const;

/**
 * The transition a story's render spec sets (its scenes' fades and dips). An anthology episode's story segment (the
 * member variant) fades in from black and out to black over it, so the segment runs 2 × TRANSITION_MS longer than
 * its narration: the episode writer counts that in each story's length.
 */
export const TRANSITION_MS = 400;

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

/** How a stage scene acts: the cut-out cartoon's springy acting, or calm (an illustrated look). */
export const STAGE_MOTIONS = ['cartoon', 'calm'] as const;
export type StageMotion = (typeof STAGE_MOTIONS)[number];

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
  /**
   * How stage scenes act. Absent or 'cartoon': the cut-out cartoon's acting
   * (a squash on a pose swap, idle and talking bob and tilt, hops, bouncing
   * landings, springs that overshoot, wobbling pops). 'calm': an illustrated
   * look's (an actor holds still between poses and draws no hops, a dropped
   * prop lands without a rebound, entrances, pops and shapes settle without
   * overshoot).
   */
  motion: z.enum(STAGE_MOTIONS).optional(),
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

/** The cut-out cartoon look (Revision 1 default): flat colours, no grade or grain, a warm yellow accent for the bold captions. */
export const CARTOON_RENDER_STYLE: RenderStylePack = {
  name: 'Cut-out cartoon',
  palette: {
    background: '#000000',
    surface: '#3a2a1c',
    paper: '#f3e3bf',
    ink: '#111111',
    text: '#ffffff',
    muted: '#c9b48a',
    accent: '#ffd447',
    highlight: '#e23b3b',
  },
  fonts: { display: '"DejaVu Sans", Arial, sans-serif', body: '"DejaVu Sans", Arial, sans-serif', caption: '"DejaVu Sans", Arial, sans-serif' },
  grain: 0,
  vignette: 0,
};

// ── Template params ──────────────────────────────────────────────────────────

const CameraPose = z.object({
  /** Parallax offset in UV: near layers move by x·(depth − focus). */
  x: z.number().min(-RENDER_LIMITS.maxParallax).max(RENDER_LIMITS.maxParallax),
  y: z.number().min(-RENDER_LIMITS.maxParallax).max(RENDER_LIMITS.maxParallax),
  zoom: z.number().min(1).max(RENDER_LIMITS.maxZoom),
});

/** soft: the painted look (blurred particles, soft-light glow); cartoon: flat outlined flakes, a flat screen glow. Only snow and candle differ. */
export const RENDER_EFFECT_VARIANTS = ['soft', 'cartoon'] as const;
export type RenderEffectVariant = (typeof RENDER_EFFECT_VARIANTS)[number];

export const RenderEffect = z.object({
  kind: z.enum(RENDER_EFFECT_KINDS),
  intensity: Unit,
  /** Light source for candle, waterline (y) for water; ignored by the rest. */
  position: RenderPoint.optional(),
  /** Default soft. */
  variant: z.enum(RENDER_EFFECT_VARIANTS).optional(),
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

// ── Stage (cut-out cartoon) ──────────────────────────────────────────────────
//
// A set, actors (sprite poses on a timeline), props on keyframed paths, comic
// text pops, simple shapes and a camera. Every time is ms from the scene's
// start and lies inside the scene; positions are 0..1 of the frame (x of the
// width, y of the height); "px" sizes are design pixels (1/1080 of the frame's
// short side, so 1 px at 1920×1080).
// The renderer adds the acting (springy entrances, idle bob, talk wobble,
// pose-swap squash, hops, landings) — the spec only says what and when.

export const STAGE_SIDES = ['left', 'right', 'bottom', 'top', 'none'] as const;
export type StageSide = (typeof STAGE_SIDES)[number];

/** snap: a quick punch/pan that arrives on the key's time; smooth: eases over the whole span from the previous key. */
export const STAGE_CAMERA_EASES = ['snap', 'smooth'] as const;
export type StageCameraEase = (typeof STAGE_CAMERA_EASES)[number];

export const STAGE_SHAPE_KINDS = ['rect', 'ellipse', 'line', 'bubble'] as const;
export type StageShapeKind = (typeof STAGE_SHAPE_KINDS)[number];

const L = RENDER_LIMITS.stage;
const StageId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'letters, digits, "-" or "_"');
/** A coordinate that may lie a little outside the frame (things fly in and out). */
const OffFrame = z.number().min(-L.offFrame).max(1 + L.offFrame);
const Degrees = z.number().min(-3600).max(3600);
const Z = z.number().int().min(-100).max(100);

export const StageSet = z.object({
  /** A background image, cover-fitted to the frame. */
  background: RenderAsset.optional(),
  /** Behind the image, or the whole set without one. */
  colour: Colour,
  /** sunburst: slowly turning rays in two tones of `colour` (title beats, reveals). Drawn when there is no background. */
  pattern: z.enum(['sunburst', 'none']).optional(),
  /**
   * Revision 2: time of day is a set-level tint the renderer lays over the whole stage (multiply), never painted
   * into the sprites (which are always drawn in flat even light on white): night, dusk, candlelight.
   */
  tint: z.object({ colour: Colour, opacity: z.number().min(0).max(0.8) }).optional(),
  /**
   * The background's own light, measured from its picture: the sprites (always drawn in flat daylight) are graded
   * with these channel gains so they sit in a dark or warm painted set instead of looking pasted on.
   */
  ambient: z.object({ r: z.number().min(0.3).max(1.2), g: z.number().min(0.3).max(1.2), b: z.number().min(0.3).max(1.2) }).optional(),
});
export type StageSet = z.infer<typeof StageSet>;

export const StagePose = z.object({ atMs: Ms, sprite: RenderAsset });
export type StagePose = z.infer<typeof StagePose>;

export const StageActor = z.object({
  id: StageId,
  /** Pose timeline: the first pose holds until the second's time, and so on (the first holds from the scene start whatever its time). */
  poses: z.array(StagePose).min(1).max(L.maxPoses),
  /** Bottom-centre (feet) of the sprite, 0..1 of the frame. */
  x: Unit,
  y: z.number().min(L.actorY.min).max(L.actorY.max),
  /** Sprite height as a fraction of the frame height. */
  height: z.number().min(L.actorHeight.min).max(L.actorHeight.max),
  /** Springs in from that side of the frame at atMs (none: pops in where it stands); not on screen before. */
  enter: z.object({ atMs: Ms, from: z.enum(STAGE_SIDES) }),
  /** Leaves towards that side (none: shrinks away); gone after. */
  exit: z.object({ atMs: Ms, to: z.enum(STAGE_SIDES) }).optional(),
  /** Mirror the sprite (face the other way). */
  flip: z.boolean().optional(),
  /** Times of little jumps (≈ 350 ms each). */
  hops: z.array(Ms).max(L.maxKeys),
  /** [startMs, endMs] ranges of speaking: a faster bob and wobble. */
  talk: z.array(z.tuple([Ms, Ms])).max(L.maxKeys),
  zIndex: Z,
  /** A name tag over the head — how a real person appears as a generic figure (R2). */
  label: Text(60).optional(),
});
export type StageActor = z.infer<typeof StageActor>;

export const StagePropKey = z.object({
  atMs: Ms,
  /** Centre of the sprite, 0..1 of the frame (may lie outside: thrown in, dropped from above). */
  x: OffFrame,
  y: OffFrame,
  /** Degrees, default 0. */
  rotation: Degrees.optional(),
  /** Default 1. */
  scale: z.number().min(0).max(4).optional(),
});
export type StagePropKey = z.infer<typeof StagePropKey>;

export const StageProp = z.object({
  id: StageId,
  sprite: RenderAsset,
  /** Sprite height as a fraction of the frame height (before the key's scale). */
  height: z.number().min(0.02).max(1.5),
  /** Path keys in time order: hidden before the first, holds the last. */
  keys: z.array(StagePropKey).min(1).max(L.maxKeys),
  /** Height of the hop over each moving segment, design px (0: a straight move). */
  arc: z.number().min(0).max(L.maxArcPx),
  /** bounce: a falling ease into each arrival, then a squash and two decaying rebounds. */
  landing: z.enum(['bounce', 'none']).optional(),
  zIndex: Z,
  /** A shape this prop rides on: its keys are turned with the shape about the shape's centre (a load on a seesaw plank). */
  attachTo: StageId.optional(),
  /** rests: sits on a surface of the set (placed by code); moves: a throw or drop whose stop inside the frame lands on a surface. */
  placement: z.enum(['rests', 'moves']).optional(),
});
export type StageProp = z.infer<typeof StageProp>;

export const StagePop = z.object({
  atMs: Ms,
  /** Gone after (default: the scene end). */
  untilMs: Ms.optional(),
  /** Centre, 0..1 of the frame. */
  x: Unit,
  y: Unit,
  text: Text(60),
  /** Font size, design px. */
  size: z.number().min(L.popSize.min).max(L.popSize.max),
  colour: Colour,
  /** Degrees. */
  rotation: z.number().min(-45).max(45),
});
export type StagePop = z.infer<typeof StagePop>;

export const StageRotationKey = z.object({ atMs: Ms, rotation: Degrees, ease: z.enum(STAGE_CAMERA_EASES) });
export type StageRotationKey = z.infer<typeof StageRotationKey>;

/**
 * A flat shape with a black outline: rect (a plank, a ground cut-away),
 * ellipse, line (horizontal through the centre, w long; h unused), bubble
 * (a thought bubble: an ellipse with small circles trailing to `tail`).
 * Turns about its centre by rotationKeys (none: level).
 */
export const StageShape = z.object({
  id: StageId,
  kind: z.enum(STAGE_SHAPE_KINDS),
  /** Centre, 0..1 of the frame (may lie a little outside). */
  x: OffFrame,
  y: OffFrame,
  /** Size, fractions of the frame's width and height. */
  w: z.number().min(0).max(2),
  h: z.number().min(0).max(2),
  /** Default: none (a bubble: white). */
  fill: Colour.optional(),
  /** Outline colour (default near-black); no outline with strokeWidth 0. A line's colour. */
  stroke: Colour.optional(),
  /** Design px, default 6 (a line's thickness). */
  strokeWidth: z.number().min(0).max(L.maxStrokePx).optional(),
  /** Bubble only: where its trail of small circles points. */
  tail: z.object({ x: OffFrame, y: OffFrame }).optional(),
  /** Appears at atMs (a springy pop when after 0), gone after untilMs. */
  atMs: Ms,
  untilMs: Ms.optional(),
  rotationKeys: z.array(StageRotationKey).max(L.maxKeys),
  zIndex: Z,
});
export type StageShape = z.infer<typeof StageShape>;

/** Where the camera looks: zoom ≥ 1 about the view centre (0.5 + x, 0.5 + y) of the set; it never shows past the set's edge. */
export const StageCameraKey = z.object({
  atMs: Ms,
  zoom: z.number().min(1).max(RENDER_LIMITS.maxZoom),
  x: z.number().min(-0.5).max(0.5),
  y: z.number().min(-0.5).max(0.5),
  /** How the camera arrives at this key from the previous one (ignored on the first). */
  ease: z.enum(STAGE_CAMERA_EASES),
});
export type StageCameraKey = z.infer<typeof StageCameraKey>;

const StageParamsObject = z.object({
  set: StageSet,
  actors: z.array(StageActor).max(L.maxActors),
  props: z.array(StageProp).max(L.maxProps),
  pops: z.array(StagePop).max(L.maxPops),
  shapes: z.array(StageShape).max(L.maxShapes),
  /** One key: a still camera (no drift — any motion is the actors'). */
  camera: z.object({ keys: z.array(StageCameraKey).min(1).max(L.maxKeys) }),
  effects: z.array(RenderEffect).max(6),
  /** On-screen label such as a fiction label. */
  label: Text(120).optional(),
});

/** A problem in a stage's choreography, its path relative to the params. */
export interface StageIssue {
  path: (string | number)[];
  message: string;
}

const ascending = (times: readonly number[], strict: boolean) => times.every((t, i) => i === 0 || (strict ? t > times[i - 1]! : t >= times[i - 1]!));

/** The checks that need no scene length: ids, order, references, the camera's edges. */
const stageShapeIssues = (p: z.infer<typeof StageParamsObject>): StageIssue[] => {
  const out: StageIssue[] = [];
  const ids = new Map<string, string>();
  const claim = (id: string, path: (string | number)[]) => {
    if (ids.has(id)) out.push({ path, message: `Duplicate stage id "${id}"` });
    ids.set(id, path[0] as string);
  };
  p.actors.forEach((a, i) => {
    claim(a.id, ['actors', i, 'id']);
    if (!ascending(a.poses.map((x) => x.atMs), true)) out.push({ path: ['actors', i, 'poses'], message: 'Poses are out of time order' });
    if (!ascending(a.hops, true)) out.push({ path: ['actors', i, 'hops'], message: 'Hops are out of time order' });
    a.talk.forEach(([s, e], k) => {
      if (e <= s) out.push({ path: ['actors', i, 'talk', k], message: 'A talk range ends before it starts' });
      const prev = a.talk[k - 1];
      if (prev && s < prev[1]) out.push({ path: ['actors', i, 'talk', k], message: 'Talk ranges overlap or are out of order' });
    });
    if (a.exit && a.exit.atMs <= a.enter.atMs) out.push({ path: ['actors', i, 'exit', 'atMs'], message: 'The actor exits before it enters' });
  });
  p.props.forEach((pr, i) => {
    claim(pr.id, ['props', i, 'id']);
    if (!ascending(pr.keys.map((k) => k.atMs), true)) out.push({ path: ['props', i, 'keys'], message: 'Prop keys are out of time order' });
  });
  p.shapes.forEach((s, i) => {
    claim(s.id, ['shapes', i, 'id']);
    if (!ascending(s.rotationKeys.map((k) => k.atMs), true)) out.push({ path: ['shapes', i, 'rotationKeys'], message: 'Rotation keys are out of time order' });
    if (s.untilMs !== undefined && s.untilMs <= s.atMs) out.push({ path: ['shapes', i, 'untilMs'], message: 'The shape is gone before it appears' });
    if (s.tail && s.kind !== 'bubble') out.push({ path: ['shapes', i, 'tail'], message: 'Only a bubble has a tail' });
  });
  p.props.forEach((pr, i) => {
    if (pr.attachTo === undefined) return;
    if (!p.shapes.some((s) => s.id === pr.attachTo)) out.push({ path: ['props', i, 'attachTo'], message: `No shape "${pr.attachTo}" to attach to` });
  });
  p.pops.forEach((pop, i) => {
    if (pop.untilMs !== undefined && pop.untilMs <= pop.atMs) out.push({ path: ['pops', i, 'untilMs'], message: 'The pop is gone before it appears' });
  });
  const keys = p.camera.keys;
  if (!ascending(keys.map((k) => k.atMs), true)) out.push({ path: ['camera', 'keys'], message: 'Camera keys are out of time order' });
  keys.forEach((k, i) => {
    const room = 0.5 - 0.5 / k.zoom + 1e-6;
    if (Math.abs(k.x) > room || Math.abs(k.y) > room) {
      out.push({ path: ['camera', 'keys', i], message: `At zoom ${k.zoom} the camera can look at most ${(room - 1e-6).toFixed(3)} off centre (it would show past the set)` });
    }
  });
  return out;
};

/** Every time of a stage, with its path (for the scene-length check). */
const stageTimes = (p: z.infer<typeof StageParamsObject>): [number, (string | number)[]][] => [
  ...p.actors.flatMap((a, i): [number, (string | number)[]][] => [
    ...a.poses.map((x, k): [number, (string | number)[]] => [x.atMs, ['actors', i, 'poses', k, 'atMs']]),
    [a.enter.atMs, ['actors', i, 'enter', 'atMs']],
    ...(a.exit ? [[a.exit.atMs, ['actors', i, 'exit', 'atMs']] as [number, (string | number)[]]] : []),
    ...a.hops.map((t, k): [number, (string | number)[]] => [t, ['actors', i, 'hops', k]]),
    ...a.talk.map(([, e], k): [number, (string | number)[]] => [e, ['actors', i, 'talk', k]]),
  ]),
  ...p.props.flatMap((pr, i) => pr.keys.map((k, j): [number, (string | number)[]] => [k.atMs, ['props', i, 'keys', j, 'atMs']])),
  ...p.pops.flatMap((pop, i): [number, (string | number)[]][] => [
    [pop.atMs, ['pops', i, 'atMs']],
    ...(pop.untilMs !== undefined ? [[pop.untilMs, ['pops', i, 'untilMs']] as [number, (string | number)[]]] : []),
  ]),
  ...p.shapes.flatMap((s, i): [number, (string | number)[]][] => [
    [s.atMs, ['shapes', i, 'atMs']],
    ...(s.untilMs !== undefined ? [[s.untilMs, ['shapes', i, 'untilMs']] as [number, (string | number)[]]] : []),
    ...s.rotationKeys.map((k, j): [number, (string | number)[]] => [k.atMs, ['shapes', i, 'rotationKeys', j, 'atMs']]),
  ]),
  ...p.camera.keys.map((k, i): [number, (string | number)[]] => [k.atMs, ['camera', 'keys', i, 'atMs']]),
];

const stageTimeIssues = (p: z.infer<typeof StageParamsObject>, sceneMs: number): StageIssue[] =>
  stageTimes(p)
    .filter(([t]) => t > sceneMs)
    .map(([t, path]) => ({ path, message: `${t} ms is after the scene's end (${sceneMs} ms)` }));

/** Choreography for a cut-out cartoon scene (see the section comment). */
export const RenderStageParams = StageParamsObject.superRefine((p, ctx) => {
  for (const i of stageShapeIssues(p)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
});
export type RenderStageParams = z.infer<typeof RenderStageParams>;

/**
 * Every issue of a stage scene of the given length (ms): the shape checks
 * plus "every time lies inside the scene". The scene schema runs this; a
 * planner can call it on a draft to decide whether to fall back.
 */
export const stageIssues = (params: RenderStageParams, sceneMs: number): StageIssue[] => [...stageShapeIssues(params), ...stageTimeIssues(params, sceneMs)];

// ── Presenter and clip (an anthology episode's connective segments) ─────────
//
// The presenter is the channel's mascot, drawn only from its canonical vector
// set (SW-006): the master, the expression heads, the poses and the talking
// mouths, each an SVG file the renderer parses and animates (the rig: nods,
// antenna sway, arm sway, breathing, face swaps, the mouth track, pose
// dissolves). The spec says what the presenter does and when; the renderer
// adds the motion. A clip is a piece of story footage under the presenter's
// voice. Times are ms from the scene's start.

/** The faces: the master's own (default, the presenter face) and the six expression heads. */
export const PRESENTER_HEAD_EXPRESSIONS = ['neutral', 'thinking', 'shocked', 'excited', 'skeptical', 'investigating'] as const;
export type PresenterHeadExpression = (typeof PRESENTER_HEAD_EXPRESSIONS)[number];
export const PRESENTER_EXPRESSIONS = ['default', ...PRESENTER_HEAD_EXPRESSIONS] as const;
export type PresenterExpression = (typeof PRESENTER_EXPRESSIONS)[number];

/**
 * The faces that talk, each with a closed, half and open mouth file. Neutral
 * is mouthless and never speaks: a neutral beat with speech is spoken with
 * the default face.
 */
export const PRESENTER_SPEAKING_EXPRESSIONS = ['default', 'excited', 'shocked', 'thinking', 'investigating', 'skeptical'] as const;
export type PresenterSpeakingExpression = (typeof PRESENTER_SPEAKING_EXPRESSIONS)[number];

/** The pose files, plus front: the master itself (arms down). Poses switch with a dissolve, never interpolated. */
export const PRESENTER_POSE_FILES = ['presenting', 'investigating', 'reading_question', 'shocked', 'shrug_laugh'] as const;
export type PresenterPoseFile = (typeof PRESENTER_POSE_FILES)[number];
export const PRESENTER_POSES = ['front', ...PRESENTER_POSE_FILES] as const;
export type PresenterPose = (typeof PRESENTER_POSES)[number];

export const PRESENTER_PLACEMENTS = ['left', 'center', 'right'] as const;
export type PresenterPlacement = (typeof PRESENTER_PLACEMENTS)[number];

/** logo-in: the wordmark lands beside the presenter and holds; logo-out: it is on screen at the start and leaves. */
export const PRESENTER_STINGS = ['logo-in', 'logo-out'] as const;
export type PresenterSting = (typeof PRESENTER_STINGS)[number];

export const MOUTH_STATES = ['closed', 'half', 'open'] as const;
export type MouthState = (typeof MOUTH_STATES)[number];

/** The talking-mouth files, `<expression>_<state>`. */
export const PRESENTER_MOUTH_KEYS = [
  'default_closed', 'default_half', 'default_open',
  'excited_closed', 'excited_half', 'excited_open',
  'shocked_closed', 'shocked_half', 'shocked_open',
  'thinking_closed', 'thinking_half', 'thinking_open',
  'investigating_closed', 'investigating_half', 'investigating_open',
  'skeptical_closed', 'skeptical_half', 'skeptical_open',
] as const satisfies readonly `${PresenterSpeakingExpression}_${MouthState}`[];
export type PresenterMouthKey = (typeof PRESENTER_MOUTH_KEYS)[number];

/**
 * One frame of `mouth.levels`. closed, half and open are the mouth during
 * speech (closed: between syllables, the expression's closed mouth file);
 * rest is a frame with no speech, which shows the expression's approved
 * mouth exactly as its head (or master) file draws it. Frames past the end
 * of the levels are rest.
 */
export const MOUTH_LEVEL = { closed: 0, half: 1, open: 2, rest: 3 } as const;
export type MouthLevel = (typeof MOUTH_LEVEL)[keyof typeof MOUTH_LEVEL];

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Mouth levels (one per frame) → `mouth.levels`: the bytes in standard base64. */
export const encodeMouthLevels = (levels: ArrayLike<number>): string => {
  let out = '';
  for (let i = 0; i < levels.length; i += 3) {
    const has1 = i + 1 < levels.length;
    const has2 = i + 2 < levels.length;
    const n = ((levels[i]! & 255) << 16) | ((has1 ? levels[i + 1]! & 255 : 0) << 8) | (has2 ? levels[i + 2]! & 255 : 0);
    out += BASE64[(n >> 18) & 63]! + BASE64[(n >> 12) & 63]! + (has1 ? BASE64[(n >> 6) & 63]! : '=') + (has2 ? BASE64[n & 63]! : '=');
  }
  return out;
};

/** `mouth.levels` → one level per frame. Throws on anything but standard padded base64. */
export const decodeMouthLevels = (encoded: string): Uint8Array => {
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) throw new Error('mouth levels are not standard padded base64');
  const pad = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((encoded.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < encoded.length; i += 4) {
    let n = 0;
    for (let k = 0; k < 4; k++) {
      const c = encoded[i + k]!;
      n = (n << 6) | (c === '=' ? 0 : BASE64.indexOf(c));
    }
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
};

const P = RENDER_LIMITS.presenter;

/** base64 of one MOUTH_LEVEL per frame at 30 fps, frame 0 at the scene's start. */
const MouthLevels = z
  .string()
  .max(Math.ceil(P.maxMouthFrames / 3) * 4)
  .superRefine((s, ctx) => {
    let levels: Uint8Array;
    try {
      levels = decodeMouthLevels(s);
    } catch (err) {
      ctx.addIssue({ code: 'custom', message: (err as Error).message });
      return;
    }
    const bad = levels.findIndex((l) => l > MOUTH_LEVEL.rest);
    if (bad >= 0) ctx.addIssue({ code: 'custom', message: `Frame ${bad} has mouth level ${levels[bad]} (0 closed, 1 half, 2 open, 3 rest)` });
  });

/** The mascot's vector set (SW-006), each file an SVG the renderer parses; never a raster. */
export const PresenterMascotFiles = z.object({
  /** mascot_front.svg: the canonical master (the default face, the rig's pivots, the front pose). */
  master: RenderAsset,
  /** heads/head_<expression>.svg: each expression's face. */
  heads: z.record(z.enum(PRESENTER_HEAD_EXPRESSIONS), RenderAsset),
  /** poses/pose_<pose>.svg. */
  poses: z.record(z.enum(PRESENTER_POSE_FILES), RenderAsset),
  /** mouths/<expression>_<state>.svg: the talking mouths. */
  mouths: z.record(z.enum(PRESENTER_MOUTH_KEYS), RenderAsset),
});
export type PresenterMascotFiles = z.infer<typeof PresenterMascotFiles>;

/** The vector set laid out as the brand folder lays it out (brand/say-what/mascot), under `dir` (a public-directory path or a URL). */
export const presenterMascotFilesIn = (dir: string): PresenterMascotFiles => {
  const base = dir.replace(/\/+$/, '');
  const each = <K extends string>(keys: readonly K[], file: (k: K) => string) => Object.fromEntries(keys.map((k) => [k, `${base}/${file(k)}`])) as Record<K, string>;
  return {
    master: `${base}/mascot_front.svg`,
    heads: each(PRESENTER_HEAD_EXPRESSIONS, (e) => `heads/head_${e}.svg`),
    poses: each(PRESENTER_POSE_FILES, (p) => `poses/pose_${p}.svg`),
    mouths: each(PRESENTER_MOUTH_KEYS, (k) => `mouths/${k}.svg`),
  };
};

/** A beat of the presenter's track: from this time the face and the pose are these (the first beat holds from the scene's start). */
export const PresenterBeat = z.object({ fromMs: Ms, expression: z.enum(PRESENTER_EXPRESSIONS), pose: z.enum(PRESENTER_POSES) });
export type PresenterBeat = z.infer<typeof PresenterBeat>;

/** The brand lower third: a kicker ("STORY 3 OF 5") over a title, sliding in at fromMs and out by toMs. */
export const PresenterLowerThird = z.object({ kicker: Text(60), title: Text(120), fromMs: Ms, toMs: Ms });
export type PresenterLowerThird = z.infer<typeof PresenterLowerThird>;

const PresenterParamsObject = z.object({
  /** The illustrated set behind the presenter, cover-fitted, darkened (0..0.6 black) and blurred (design px). */
  backdrop: z.object({ image: RenderAsset, darken: z.number().min(P.darken.min).max(P.darken.max), blurPx: z.number().min(P.blurPx.min).max(P.blurPx.max) }),
  /** Where the presenter stands; the lower third and the sting take the other side. */
  placement: z.enum(PRESENTER_PLACEMENTS),
  /** The presenter's size: 1 is a full figure about 0.86 of the frame's height. */
  scale: z.number().min(P.scale.min).max(P.scale.max),
  mascot: PresenterMascotFiles,
  /** Beats in time order: expression swaps cross-fade over 4 frames, pose changes dissolve over 6. */
  track: z.array(PresenterBeat).min(1).max(P.maxBeats),
  mouth: z.object({ fps: z.literal(RENDER_LIMITS.fps), levels: MouthLevels }),
  lowerThird: PresenterLowerThird.optional(),
  sting: z.enum(PRESENTER_STINGS).optional(),
  /** The wordmark the sting shows: an outlined logo SVG (no live text). Required with a sting. */
  logo: RenderAsset.optional(),
});

/** The checks that need no scene length: track order, the lower third's span, the sting's logo. */
const presenterShapeIssues = (p: z.infer<typeof PresenterParamsObject>): StageIssue[] => {
  const out: StageIssue[] = [];
  if (!ascending(p.track.map((b) => b.fromMs), true)) out.push({ path: ['track'], message: 'Beats are out of time order' });
  if (p.lowerThird && p.lowerThird.toMs - p.lowerThird.fromMs < P.minLowerThirdMs) {
    out.push({ path: ['lowerThird', 'toMs'], message: `A lower third is on screen at least ${P.minLowerThirdMs} ms` });
  }
  if (p.sting && !p.logo) out.push({ path: ['logo'], message: 'A sting needs the logo' });
  return out;
};

const presenterTimeIssues = (p: z.infer<typeof PresenterParamsObject>, sceneMs: number): StageIssue[] => {
  const times: [number, (string | number)[]][] = [
    ...p.track.map((b, i): [number, (string | number)[]] => [b.fromMs, ['track', i, 'fromMs']]),
    ...(p.lowerThird ? [[p.lowerThird.toMs, ['lowerThird', 'toMs']] as [number, (string | number)[]]] : []),
  ];
  return times.filter(([t]) => t > sceneMs).map(([t, path]) => ({ path, message: `${t} ms is after the scene's end (${sceneMs} ms)` }));
};

/** The presenter: the mascot on a backdrop, with a face and pose track, a mouth track, a lower third and a logo sting. */
export const RenderPresenterParams = PresenterParamsObject.superRefine((p, ctx) => {
  for (const i of presenterShapeIssues(p)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
});
export type RenderPresenterParams = z.infer<typeof RenderPresenterParams>;

/** Every issue of a presenter scene of the given length (ms). */
export const presenterIssues = (params: RenderPresenterParams, sceneMs: number): StageIssue[] => [...presenterShapeIssues(params), ...presenterTimeIssues(params, sceneMs)];

/** A piece of footage (video only) played from inMs, under a vignette, with an optional lower third ("COMING UP"). */
export const RenderClipParams = z
  .object({
    video: RenderAsset,
    /** The range of the video the scene plays; it covers the scene. */
    inMs: Ms,
    outMs: Ms,
    /** On screen for the whole scene, sliding in and out. */
    lowerThird: z.object({ kicker: Text(60), title: Text(120) }).optional(),
    /** Darkening of the frame's edges, 0 none .. 1 strong. */
    vignette: Unit,
  })
  .refine((c) => c.outMs > c.inMs, { message: 'The clip ends before it starts', path: ['outMs'] });
export type RenderClipParams = z.infer<typeof RenderClipParams>;

/**
 * A spec's boundary (§7.7 of the anthology design): its own fade in from
 * black over its first frames and dip to black over its last, drawn over
 * everything. A connective segment uses CONNECTIVE_BOUNDARY.
 */
export const RenderBoundary = z.object({
  fadeInMs: z.number().int().min(0).max(RENDER_LIMITS.maxBoundaryMs),
  dipOutMs: z.number().int().min(0).max(RENDER_LIMITS.maxBoundaryMs),
});
export type RenderBoundary = z.infer<typeof RenderBoundary>;

/** A connective segment's boundary: a 6-frame fade in from black and an 8-frame dip to black (at 30 fps). */
export const CONNECTIVE_BOUNDARY: RenderBoundary = { fadeInMs: 200, dipOutMs: 267 };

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
  SceneBase.extend({ template: z.literal('stage'), params: RenderStageParams }).superRefine((s, ctx) => {
    // Shape issues are already reported by the params schema; here only the scene-length ones.
    for (const i of stageTimeIssues(s.params, s.endMs - s.startMs)) ctx.addIssue({ code: 'custom', path: ['params', ...i.path], message: i.message });
  }),
  SceneBase.extend({ template: z.literal('presenter'), params: RenderPresenterParams }).superRefine((s, ctx) => {
    for (const i of presenterTimeIssues(s.params, s.endMs - s.startMs)) ctx.addIssue({ code: 'custom', path: ['params', ...i.path], message: i.message });
  }),
  SceneBase.extend({ template: z.literal('clip'), params: RenderClipParams }).superRefine((s, ctx) => {
    const short = s.endMs - s.startMs - (s.params.outMs - s.params.inMs);
    if (short > RENDER_LIMITS.clipShortfallMs) ctx.addIssue({ code: 'custom', path: ['params', 'outMs'], message: `The clip is ${short} ms shorter than its scene (it would freeze)` });
  }),
]);
export type RenderScene = z.infer<typeof RenderScene>;

// ── Captions and audio ───────────────────────────────────────────────────────

/** A spoken word on the output timeline (bracketed performance tags are dropped by the renderer). */
export const RenderCaptionWord = z.object({ text: Text(80), startMs: Ms, endMs: Ms });
export type RenderCaptionWord = z.infer<typeof RenderCaptionWord>;

/**
 * subtitle: ≤ 2 lines in a box, current word highlighted (16:9); shorts: a few big words, the current one pops (9:16);
 * bold: one line of heavy white words with a thick black outline, the words spoken so far in the accent colour (the cartoon look).
 */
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
    /** Older readable versions are upgraded on parse (see RENDER_SPEC_VERSION). */
    version: z.union([z.literal(1), z.literal(RENDER_SPEC_VERSION)]).transform((): typeof RENDER_SPEC_VERSION => RENDER_SPEC_VERSION),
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
    /** The video's own fade in from black and dip to black (a connective segment's, §7.7); absent: none. */
    boundary: RenderBoundary.optional(),
    /**
     * The presenter as the story's narrator in the bottom-left corner over the scenes (SW-024, contracts/narrator.ts);
     * absent: none (every spec before it, which stays byte-identical within version 2). Lazy: narrator.ts builds on
     * this file's presenter schemas.
     */
    narrator: z.lazy(() => RenderNarrator).optional(),
  })
  .superRefine((spec, ctx) => {
    if (!isAspect(spec.width, spec.height) || spec.width % 2 || spec.height % 2) {
      ctx.addIssue({ code: 'custom', path: ['width'], message: `${spec.width}x${spec.height} is not an even 16:9 or 9:16 size` });
    }
    if (spec.boundary && spec.boundary.fadeInMs + spec.boundary.dipOutMs > spec.durationMs) {
      ctx.addIssue({ code: 'custom', path: ['boundary'], message: 'The boundary fades are longer than the video' });
    }
    // The narrator's windows are in order and apart (its own checks); here, inside the video.
    if (spec.narrator) for (const i of narratorTimeIssues(spec.narrator, spec.durationMs)) ctx.addIssue({ code: 'custom', path: ['narrator', ...i.path], message: i.message });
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
