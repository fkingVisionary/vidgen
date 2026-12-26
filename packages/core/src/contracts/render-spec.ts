import { z } from 'zod';
import { narratorTimeIssues, RenderNarrator } from './narrator.ts';
import { CaptionLook } from './caption-look.ts';
import { decodeMouthLevels, MOUTH_LEVEL, Ms, PRESENTER_PLACEMENTS, PRESENTER_STINGS, PresenterBeat, PresenterMascotFiles, RENDER_LIMITS, RenderAsset, type StageIssue } from './render-parts.ts';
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

export const RENDER_TEMPLATES = ['painted', 'map', 'document', 'chart', 'timeline', 'motion', 'stage', 'presenter', 'clip', 'title-flash'] as const;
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

// The limits, RenderAsset, StageIssue and the presenter's faces, poses, mouth levels, vector set and beats live in
// render-parts.ts, a leaf narrator.ts builds on too (so narrator.ts never imports this file); every name is still
// exported from here.
export {
  decodeMouthLevels,
  encodeMouthLevels,
  MOUTH_LEVEL,
  MOUTH_STATES,
  PRESENTER_EXPRESSIONS,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_PLACEMENTS,
  PRESENTER_POSE_FILES,
  PRESENTER_POSES,
  PRESENTER_SPEAKING_EXPRESSIONS,
  PRESENTER_STINGS,
  PresenterBeat,
  PresenterMascotFiles,
  presenterMascotFilesIn,
  RENDER_LIMITS,
  RenderAsset,
  type MouthLevel,
  type MouthState,
  type PresenterExpression,
  type PresenterHeadExpression,
  type PresenterMouthKey,
  type PresenterPlacement,
  type PresenterPose,
  type PresenterPoseFile,
  type PresenterSpeakingExpression,
  type PresenterSting,
  type StageIssue,
} from './render-parts.ts';

/**
 * The transition a story's render spec sets (its scenes' fades and dips). An anthology episode's story segment (the
 * member variant) fades in from black and out to black over it, so the segment runs 2 × TRANSITION_MS longer than
 * its narration: the episode writer counts that in each story's length.
 */
export const TRANSITION_MS = 400;

// ── Primitives ───────────────────────────────────────────────────────────────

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
/**
 * How an actor comes on: from a side, popping up ('none'), or already standing there at the cut ('here': someone who
 * was in the same place in the shot before, CUT-3). Code sets 'here'; the choreographer is offered the sides only.
 */
export const STAGE_ENTRIES = [...STAGE_SIDES, 'here'] as const;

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
  /**
   * The place the background shows, where another picture shows it too (KI-836: a place as the story left it, its
   * glass broken, is another picture of the same place): the path of the place's first picture. Staging reads it (the
   * same place across a cut); the renderer does not. Absent: the background is the place.
   */
  place: z.string().min(1).max(300).optional(),
  /** Behind the image, or the whole set without one. */
  colour: Colour,
  /** sunburst: slowly turning rays in two tones of `colour` (title beats, reveals). Drawn when there is no background. */
  pattern: z.enum(['sunburst', 'none']).optional(),
  /**
   * Revision 2: time of day is a set-level tint the renderer lays over the whole stage (multiply), never painted
   * into the sprites (which are always drawn in flat even light on white): night, dusk, candlelight.
   * keepPops: the tint lies under the pops (comic text is drawn in the edit, like the captions, and keeps its own
   * colours under a strong grade); absent: over everything on the stage, pops included, as it always was.
   */
  tint: z.object({ colour: Colour, opacity: z.number().min(0).max(0.8), keepPops: z.boolean().optional() }).optional(),
  /**
   * The background's own light, measured from its picture: the sprites (always drawn in flat daylight) are graded
   * with these channel gains so they sit in a dark or warm painted set instead of looking pasted on.
   */
  ambient: z.object({ r: z.number().min(0.3).max(1.2), g: z.number().min(0.3).max(1.2), b: z.number().min(0.3).max(1.2) }).optional(),
  /**
   * A Short (docs/design/SHORTS.md §3.4-3.5): the 16:9 set's painting drawn as a band of a portrait frame. `scale` is
   * drawn pixels per pixel of the 1920-wide 16:9 world (the painting is 1920·scale px wide); `x` and `y` are the
   * painting's top-left corner in frame pixels (x ≤ 0: the window's left edge into the set). Absent: the set fills
   * the frame as it always has.
   */
  band: z.object({ x: z.number().min(-4000).max(0), y: z.number().min(-2000).max(2000), scale: z.number().min(0.5).max(1.5) }).optional(),
  /**
   * With a band: the frame outside the painting. Below it the floor is carried down to the frame's foot in `colour`
   * under a wobbly `kerb` line (the cut-out look's outline); above it, if a gap is left, `top` (else `colour`).
   */
  extend: z.object({ colour: Colour, kerb: Colour, top: Colour.optional() }).optional(),
  /**
   * KI-781: which of the background's floors the scene's people stand on, where the picture shows several (a building
   * drawn cut open: its upper floor, its basement; a raised bench), named as the scene builder's reading of the set
   * names it. The renderer draws nothing from it: the builder stands the people on that floor, and a floor is a place
   * of its own for what carries over a cut. Absent: the background's main floor.
   */
  floor: z.string().min(1).max(80).optional(),
  /**
   * KI-783: how far below its bottom edge the background's plain foot is carried down, a share of the picture's height
   * (drawn in `colour`, under the set's grade as the picture is): the camera may look that far past the picture's foot.
   * A floor drawn at the very foot of its picture (a building drawn cut open, its basement on the picture's bottom edge)
   * would otherwise be framed with its people's hands under the burned captions; the hand-made cut drew that building
   * higher, on a plain ground. Absent: the camera never looks past the picture.
   */
  foot: z.number().min(0).max(RENDER_LIMITS.stage.maxFoot).optional(),
});
export type StageSet = z.infer<typeof StageSet>;

/**
 * How far off the set's middle a camera key at `zoom` may look without showing past the picture: `room` sideways and
 * up, `down` downward (`room` and the set's carried-down foot, KI-783).
 */
export const cameraRoomOf = (zoom: number, set?: { foot?: number | undefined } | null): { room: number; down: number } => {
  const room = Math.max(0, 0.5 - 0.5 / zoom);
  return { room, down: room + (set?.foot ?? 0) };
};

export const StagePose = z.object({
  atMs: Ms,
  sprite: RenderAsset,
  /**
   * The pose drawn at this share of the actor's height (default 1), so the figure keeps one head size whatever it does
   * (STAGE-1): a seated or crouching pose is drawn as tall as the standing one by the picture model, and shown at the
   * actor's full height its head came out up to twice the size.
   */
  scale: z.number().min(0.4).max(1.5).optional(),
  /**
   * The drawing moved sideways by this share of the actor's height (mirrored with the actor; default 0), so the head
   * stays where the actor's first pose had it (KI-735): the picture model puts the head in a different place in each
   * pose's picture (an arm flung out widens it on one side), and a change of pose slid the head across.
   */
  dx: z.number().min(-0.5).max(0.5).optional(),
  /**
   * The drawing sits its person on a seat, and the seat is part of the drawing (KI-983): it neither leaves the floor in
   * a hop nor leans as they talk (stage-motion.ts seatedTallAt). Absent: acted as someone standing, as before.
   */
  seated: z.boolean().optional(),
});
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
  enter: z.object({ atMs: Ms, from: z.enum(STAGE_ENTRIES) }),
  /** Leaves towards that side (none: shrinks away); gone after. */
  exit: z.object({ atMs: Ms, to: z.enum(STAGE_SIDES) }).optional(),
  /**
   * A walk across the floor (KI-844): standing at `from` (across the frame, as `x`) until `atMs`, then walking over
   * `ms` to `x`, where they stand from then on. Someone already standing in a place when a shot of it starts crosses it
   * to the thing they act on (the robber from the helicopter to the glass roof), rather than standing where they stood.
   */
  walk: z.object({ atMs: Ms, ms: z.number().int().min(1).max(RENDER_LIMITS.maxDurationMs), from: Unit }).optional(),
  /** Mirror the sprite (face the other way). */
  flip: z.boolean().optional(),
  /**
   * Times the actor turns round (KI-740): from each, it faces the other way until the next (the picture mirrored; its
   * poses' sideways moves keep the head where it was). Someone who faced one way when the shot before it ended turns
   * to the action after the cut, and a person walking off faces the way they go.
   */
  turns: z.array(Ms).max(L.maxKeys).optional(),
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
  /**
   * rests: sits on a surface of the set (placed by code); moves: a throw or drop whose stop inside the frame lands on a
   * surface; flies: an aircraft in the air (KI-802), kept by code in the open sky of its set's picture: it travels at an
   * even speed from key to key (easing only where it starts from or comes to a stop inside the frame) and may take
   * off from or land on the ground (`flight.groundY`).
   */
  placement: z.enum(['rests', 'moves', 'flies']).optional(),
  /** Mirror the sprite: an aircraft drawn facing the other way than it flies goes nose first. */
  flip: z.boolean().optional(),
  /**
   * Times a prop turns round (KI-802): from each, its picture is mirrored the other way until the next, as an actor's
   * turns are. An aircraft that flies in by one side and back out by it goes nose first both ways; a vehicle that sets
   * off the other way from the way it stood turns round first (KI-803).
   */
  turns: z.array(Ms).max(L.maxKeys).optional(),
  /**
   * How a prop that flies is drawn in the air: `bob`, its gentle rise and fall as a share of its drawn height (0: none);
   * `groundY`, the y of its centre where it stands on the ground when the shot shows it taking off or landing (it
   * does not bob there, and rises into the bob as it leaves the ground); and `phase`, how far into its rise and fall it
   * is at the shot's first frame (ms: it carries on from where the shot before left it at a cut within one place).
   */
  flight: z.object({ bob: z.number().min(0).max(0.2), groundY: OffFrame.optional(), phase: z.number().min(0).max(600_000).optional() }).optional(),
  /** A part of the set itself, cut from it (a counter's front, a dock's rail), drawn over the people behind it: it casts no shadow of its own, so its edges do not show on the set. */
  piece: z.boolean().optional(),
  /**
   * The shot is about it (FRAME-1, KI-837: its words name what it is): the camera holds it whole, as it holds the
   * people. Set by code on a large thing standing still on stage; drawn as any prop.
   */
  held: z.boolean().optional(),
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
  /** Appears at atMs (a springy pop when after 0); after untilMs it shrinks away over 120 ms (KI-983). */
  atMs: Ms,
  untilMs: Ms.optional(),
  /** Where it shrinks away to after untilMs (a close-up's line: its circle's middle); absent: its own centre. */
  shrinksTo: z.object({ x: OffFrame, y: OffFrame }).optional(),
  rotationKeys: z.array(StageRotationKey).max(L.maxKeys),
  zIndex: Z,
});
export type StageShape = z.infer<typeof StageShape>;

/**
 * Where the camera looks: zoom ≥ 1 about the view centre (0.5 + x, 0.5 + y) of the set; it never shows past the set's
 * edge (below it, past the foot the set carries down: StageSet.foot).
 */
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
  /**
   * How the label is drawn. Absent or 'plain': small italic text with a soft shadow, as it always was. 'tag': larger
   * upright text on a dark rounded tag, which stays readable over a bright cartoon set and on a phone held upright
   * (the plain one is about 5 pt tall there, and white on a pale sky).
   */
  labelStyle: z.enum(['plain', 'tag']).optional(),
});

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
    if (a.turns && !ascending(a.turns, true)) out.push({ path: ['actors', i, 'turns'], message: 'Turns are out of time order or at one time' });
    a.talk.forEach(([s, e], k) => {
      if (e <= s) out.push({ path: ['actors', i, 'talk', k], message: 'A talk range ends before it starts' });
      const prev = a.talk[k - 1];
      if (prev && s < prev[1]) out.push({ path: ['actors', i, 'talk', k], message: 'Talk ranges overlap or are out of order' });
    });
    if (a.exit && a.exit.atMs <= a.enter.atMs) out.push({ path: ['actors', i, 'exit', 'atMs'], message: 'The actor exits before it enters' });
    if (a.walk && a.walk.atMs < a.enter.atMs) out.push({ path: ['actors', i, 'walk', 'atMs'], message: 'The actor walks across before it enters' });
    if (a.walk && a.exit && a.walk.atMs + a.walk.ms > a.exit.atMs) out.push({ path: ['actors', i, 'walk', 'ms'], message: 'The actor is still walking across when it exits' });
  });
  p.props.forEach((pr, i) => {
    claim(pr.id, ['props', i, 'id']);
    if (!ascending(pr.keys.map((k) => k.atMs), true)) out.push({ path: ['props', i, 'keys'], message: 'Prop keys are out of time order' });
    if (pr.turns && !ascending(pr.turns, true)) out.push({ path: ['props', i, 'turns'], message: 'Turns are out of time order or at one time' });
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
    const { room, down } = cameraRoomOf(k.zoom, p.set);
    if (Math.abs(k.x) > room + 1e-6 || k.y < -room - 1e-6 || k.y > down + 1e-6) {
      const below = down > room ? ` (${down.toFixed(3)} down, past the set's carried-down foot)` : '';
      out.push({ path: ['camera', 'keys', i], message: `At zoom ${k.zoom} the camera can look at most ${room.toFixed(3)} off centre${below} (it would show past the set)` });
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
    ...(a.walk ? [[a.walk.atMs + a.walk.ms, ['actors', i, 'walk', 'ms']] as [number, (string | number)[]]] : []),
    ...a.hops.map((t, k): [number, (string | number)[]] => [t, ['actors', i, 'hops', k]]),
    ...(a.turns ?? []).map((t, k): [number, (string | number)[]] => [t, ['actors', i, 'turns', k]]),
    ...a.talk.map(([, e], k): [number, (string | number)[]] => [e, ['actors', i, 'talk', k]]),
  ]),
  ...p.props.flatMap((pr, i): [number, (string | number)[]][] => [
    ...pr.keys.map((k, j): [number, (string | number)[]] => [k.atMs, ['props', i, 'keys', j, 'atMs']]),
    ...(pr.turns ?? []).map((t, k): [number, (string | number)[]] => [t, ['props', i, 'turns', k]]),
  ]),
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
// voice. Times are ms from the scene's start. The faces, poses, mouth levels,
// vector set and beats are in render-parts.ts (the narrator's too).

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

/** The brand lower third: a kicker ("STORY 3 OF 5") over a title, sliding in at fromMs and out by toMs. */
/** A lower third's bar bottom edge above the frame's, a share of its height: absent, the brand's (96 design px); a channel whose captions are burned in lifts it clear of their band (CAPS-1, captionLift). */
const LowerThirdBottom = z.number().min(0).max(0.6);
export const PresenterLowerThird = z.object({ kicker: Text(60), title: Text(120), fromMs: Ms, toMs: Ms, bottom: LowerThirdBottom.optional() });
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
  /**
   * He blinks now and then, at the uneven times the stories' narrator does, clear of his changes of face and pose
   * (KI-983). Absent: his eyes stay open between changes, as before.
   */
  blink: z.literal(true).optional(),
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
    lowerThird: z.object({ kicker: Text(60), title: Text(120), bottom: LowerThirdBottom.optional() }).optional(),
    /** Darkening of the frame's edges, 0 none .. 1 strong. */
    vignette: Unit,
  })
  .refine((c) => c.outMs > c.inMs, { message: 'The clip ends before it starts', path: ['outMs'] });
export type RenderClipParams = z.infer<typeof RenderClipParams>;

// ── The title flash (an episode's COLD_OPEN with style TITLE_FLASH, SW-033) ──
//
// A 3-5 second opening: the episode's title in huge heavy letters, stacked
// line by line, each word animating onto the screen as the narrator reads it,
// over a themed stage, with one to three of the episode's own story people
// standing in front, a prop or two on the floor, and at the end the people
// running off. Times are ms from the scene's start; positions 0..1 of the
// frame. The renderer draws it in the brand's title font and the colours the
// spec names; it adds the acting (overshoot, bob, the run's bounce).

/** How a word arrives: slams down from big, pops up from small, slides in from a side, or drops from above. */
export const TITLE_FLASH_ENTRANCES = ['slam', 'pop', 'slide-left', 'slide-right', 'drop'] as const;
export type TitleFlashEntrance = (typeof TITLE_FLASH_ENTRANCES)[number];

/** The stage behind the title: turning rays in two tones, or a spotlight pool on a dark floor. */
export const TITLE_FLASH_BACKDROPS = ['rays', 'spotlight'] as const;
export type TitleFlashBackdrop = (typeof TITLE_FLASH_BACKDROPS)[number];

export const TitleFlashWord = z.object({
  /** As spoken (the renderer shows it in capitals). */
  text: Text(40),
  /** When it lands: its entrance plays over the frames just before, so the hit falls on the spoken onset. */
  atMs: Ms,
  /** Its line, 0 at the top; a line's words in reading order. */
  line: z.number().int().min(0).max(5),
  entrance: z.enum(TITLE_FLASH_ENTRANCES),
  /** Drawn in the accent colour (the line's key word). */
  accent: z.boolean(),
});
export type TitleFlashWord = z.infer<typeof TitleFlashWord>;

/** One of the episode's people: a stand pose, then the run (the walk pose, facing right unflipped). */
export const TitleFlashActor = z.object({
  id: StageId,
  stand: RenderAsset,
  run: RenderAsset,
  /** Feet, 0..1 of the frame. */
  x: Unit,
  y: z.number().min(0.5).max(1.1),
  /** Sprite height, a fraction of the frame height. */
  height: z.number().min(0.1).max(0.8),
  /** Springs up from below the floor, or slides in from a side, at atMs. */
  enter: z.object({ atMs: Ms, from: z.enum(['left', 'right', 'bottom']) }),
  /** Runs off towards that side from atMs, bouncing (the run), until out of the frame. */
  runOff: z.object({ atMs: Ms, to: z.enum(['left', 'right']) }),
  /** Mirror the stand pose (face the middle). */
  flip: z.boolean(),
  zIndex: Z,
});
export type TitleFlashActor = z.infer<typeof TitleFlashActor>;

/** A prop of the episode resting on the floor (its bottom at y), dropping in at atMs. */
export const TitleFlashProp = z.object({ id: StageId, sprite: RenderAsset, x: Unit, y: z.number().min(0.5).max(1), height: z.number().min(0.04).max(0.5), atMs: Ms, flip: z.boolean() });
export type TitleFlashProp = z.infer<typeof TitleFlashProp>;

const TitleFlashParamsObject = z.object({
  backdrop: z.object({ kind: z.enum(TITLE_FLASH_BACKDROPS), colour: Colour, second: Colour, floor: Colour, floorY: z.number().min(0.6).max(1) }),
  /** The title's font (a bundled brand family) and its colours. */
  font: FontFamily,
  colours: z.object({ text: Colour, accent: Colour, outline: Colour }),
  /** The block the stacked lines fill: centre x, top and bottom y, width (0..1 of the frame); a line's height is at most maxLine of the frame. */
  block: z.object({ x: Unit, top: Unit, bottom: Unit, width: z.number().gt(0).max(1), maxLine: z.number().min(0.05).max(0.4) }),
  words: z.array(TitleFlashWord).min(1).max(24),
  actors: z.array(TitleFlashActor).max(3),
  props: z.array(TitleFlashProp).max(3),
  /** A small shake of the whole frame on each slam (design px; 0: none). */
  shakePx: z.number().min(0).max(24),
});

const titleFlashShapeIssues = (p: z.infer<typeof TitleFlashParamsObject>): StageIssue[] => {
  const out: StageIssue[] = [];
  if (!ascending(p.words.map((w) => w.atMs), false)) out.push({ path: ['words'], message: 'Words are out of time order' });
  if (!ascending(p.words.map((w) => w.line), false)) out.push({ path: ['words'], message: 'Lines are out of order' });
  if (p.block.bottom <= p.block.top) out.push({ path: ['block', 'bottom'], message: 'The block ends above its top' });
  const ids = new Set<string>();
  [...p.actors, ...p.props].forEach((x, i) => {
    if (ids.has(x.id)) out.push({ path: [i < p.actors.length ? 'actors' : 'props', i < p.actors.length ? i : i - p.actors.length, 'id'], message: `Duplicate id "${x.id}"` });
    ids.add(x.id);
  });
  p.actors.forEach((a, i) => {
    if (a.runOff.atMs <= a.enter.atMs) out.push({ path: ['actors', i, 'runOff', 'atMs'], message: 'The actor runs off before it enters' });
  });
  return out;
};

const titleFlashTimeIssues = (p: z.infer<typeof TitleFlashParamsObject>, sceneMs: number): StageIssue[] => {
  const times: [number, (string | number)[]][] = [
    ...p.words.map((w, i): [number, (string | number)[]] => [w.atMs, ['words', i, 'atMs']]),
    ...p.actors.flatMap((a, i): [number, (string | number)[]][] => [
      [a.enter.atMs, ['actors', i, 'enter', 'atMs']],
      [a.runOff.atMs, ['actors', i, 'runOff', 'atMs']],
    ]),
    ...p.props.map((pr, i): [number, (string | number)[]] => [pr.atMs, ['props', i, 'atMs']]),
  ];
  return times.filter(([t]) => t > sceneMs).map(([t, path]) => ({ path, message: `${t} ms is after the scene's end (${sceneMs} ms)` }));
};

/** The title flash's params (see the section comment). */
export const RenderTitleFlashParams = TitleFlashParamsObject.superRefine((p, ctx) => {
  for (const i of titleFlashShapeIssues(p)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
});
export type RenderTitleFlashParams = z.infer<typeof RenderTitleFlashParams>;

/** Every issue of a title flash of the given length (ms). */
export const titleFlashIssues = (params: RenderTitleFlashParams, sceneMs: number): StageIssue[] => [...titleFlashShapeIssues(params), ...titleFlashTimeIssues(params, sceneMs)];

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
  SceneBase.extend({ template: z.literal('title-flash'), params: RenderTitleFlashParams }).superRefine((s, ctx) => {
    for (const i of titleFlashTimeIssues(s.params, s.endMs - s.startMs)) ctx.addIssue({ code: 'custom', path: ['params', ...i.path], message: i.message });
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
  /**
   * A Short's hook (docs/design/SHORTS.md §3.6): the first `wordCount` caption words are one cue on screen whole from
   * frame 0, the words at `emphasis` (indices into those words) in the accent colour; from the next cue on, the usual
   * word-by-word highlight. Absent: every cue as today.
   */
  hookCue: z.object({ wordCount: z.number().int().min(1).max(16), emphasis: z.array(z.number().int().min(0).max(15)).max(16) }).optional(),
  /**
   * The channel's caption look (CAPS-1, SW-041; contracts/caption-look.ts): the captions are drawn in it, in its fixed
   * band, whatever the style draws; the style still cuts the cues (bold: at most 34 characters, a sentence end and a
   * scene cut always break). Absent: the style draws them, as before (every spec before it stays byte-identical).
   */
  look: CaptionLook.optional(),
});
export type RenderCaptions = z.infer<typeof RenderCaptions>;

/** The narration the timeline is cut to, and the finished mix once made. Not rendered into the (silent) video. */
export const RenderAudio = z.object({ narration: RenderAsset, mixed: RenderAsset.optional() });
export type RenderAudio = z.infer<typeof RenderAudio>;

// ── Layout ───────────────────────────────────────────────────────────────────

/** A box in frame pixels: x0, y0 its top-left corner, x1, y1 its bottom-right (exclusive). */
export const RenderPxBox = z
  .object({ x0: z.number().int().min(0), y0: z.number().int().min(0), x1: z.number().int().min(1), y1: z.number().int().min(1) })
  .refine((b) => b.x1 > b.x0 && b.y1 > b.y0, 'An empty box');
export type RenderPxBox = z.infer<typeof RenderPxBox>;

export const RENDER_LAYOUT_KINDS = ['SHORT'] as const;
export type RenderLayoutKind = (typeof RENDER_LAYOUT_KINDS)[number];

/**
 * A portrait layout (docs/design/SHORTS.md §3.2-3.3), in frame pixels: `safe` is where everything that must be seen
 * or read sits (captions, every face, the hook's action), `captions` the band the captions are laid out in, and
 * `narrator.face` the box the narrator's face is kept inside. Absent: the 16:9 layout, every frame as today.
 */
export const RenderLayout = z.object({
  kind: z.enum(RENDER_LAYOUT_KINDS),
  safe: RenderPxBox,
  captions: RenderPxBox,
  narrator: z.object({ face: RenderPxBox }),
});
export type RenderLayout = z.infer<typeof RenderLayout>;

/** The Short's layout at 1080×1920 (§3.2): YouTube's vertical safe box (top 288, left 48, right 192, bottom 672). */
export const SHORTS_LAYOUT: RenderLayout = {
  kind: 'SHORT',
  safe: { x0: 48, y0: 288, x1: 888, y1: 1248 },
  captions: { x0: 48, y0: 800, x1: 888, y1: 1000 },
  narrator: { face: { x0: 48, y0: 1090, x1: 360, y1: 1248 } },
};

const inside = (b: RenderPxBox, o: RenderPxBox) => b.x0 >= o.x0 && b.y0 >= o.y0 && b.x1 <= o.x1 && b.y1 <= o.y1;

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
     * absent: none (every spec before it, which stays byte-identical within version 2).
     */
    narrator: RenderNarrator.optional(),
    /** A portrait layout (a Short, docs/design/SHORTS.md); absent: the 16:9 layout, byte-identical to before it. */
    layout: RenderLayout.optional(),
  })
  .superRefine((spec, ctx) => {
    if (spec.layout) {
      const frame = { x0: 0, y0: 0, x1: spec.width, y1: spec.height };
      if (spec.height <= spec.width) ctx.addIssue({ code: 'custom', path: ['layout'], message: 'A Short layout needs a portrait (9:16) frame' });
      if (!inside(spec.layout.safe, frame)) ctx.addIssue({ code: 'custom', path: ['layout', 'safe'], message: 'The safe box is outside the frame' });
      if (!inside(spec.layout.captions, spec.layout.safe)) ctx.addIssue({ code: 'custom', path: ['layout', 'captions'], message: 'The captions band is outside the safe box' });
      if (!inside(spec.layout.narrator.face, spec.layout.safe)) ctx.addIssue({ code: 'custom', path: ['layout', 'narrator', 'face'], message: "The narrator's face box is outside the safe box" });
    }
    if (spec.captions?.look && spec.height > spec.width) ctx.addIssue({ code: 'custom', path: ['captions', 'look'], message: "A caption look is the 16:9 frame's: a portrait frame keeps its own layout" });
    const hook = spec.captions?.hookCue;
    if (hook) {
      if (hook.wordCount > (spec.captions?.words.length ?? 0)) ctx.addIssue({ code: 'custom', path: ['captions', 'hookCue', 'wordCount'], message: 'The hook cue has more words than the captions' });
      if (hook.emphasis.some((i) => i >= hook.wordCount)) ctx.addIssue({ code: 'custom', path: ['captions', 'hookCue', 'emphasis'], message: 'An emphasised word is outside the hook cue' });
    }
    if (!isAspect(spec.width, spec.height) || spec.width % 2 || spec.height % 2) {
      ctx.addIssue({ code: 'custom', path: ['width'], message: `${spec.width}x${spec.height} is not an even 16:9 or 9:16 size` });
    }
    if (spec.boundary && spec.boundary.fadeInMs + spec.boundary.dipOutMs > spec.durationMs) {
      ctx.addIssue({ code: 'custom', path: ['boundary'], message: 'The boundary fades are longer than the video' });
    }
    // The narrator's windows are in order and apart (its own checks); here, inside the video.
    if (spec.narrator) for (const i of narratorTimeIssues(spec.narrator, spec.durationMs)) ctx.addIssue({ code: 'custom', path: ['narrator', ...i.path], message: i.message });
    // His modes are the 16:9 frame's: a Short keeps him in its own corner (KI-536).
    if (spec.narrator?.modes && spec.layout) ctx.addIssue({ code: 'custom', path: ['narrator', 'modes'], message: "The narrator's modes are the 16:9 frame's: a portrait layout has none" });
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
