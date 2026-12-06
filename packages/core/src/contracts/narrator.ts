import { z } from 'zod';
import { decodeMouthLevels, MOUTH_LEVEL, PresenterBeat, PresenterMascotFiles, type PresenterExpression, type PresenterPose, type StageIssue } from './render-parts.ts';

/**
 * The narrator on screen (SW-024): in a story render the channel's presenter
 * stands small in the bottom-left corner of the frame, over the scenes,
 * talking with the story's narration and reacting to it, and steps aside
 * where a shot needs the whole frame. It is a layer of the spec
 * (RenderSpec.narrator) the renderer draws in screen space, outside the
 * stage camera and tint: after the scenes and the grade, under the captions,
 * the grain and the boundary fades. It is never cast into a scene (the
 * channel's presence stays 'presenter-only').
 *
 * This file holds what the planner (which places the windows, keeps the
 * corner clear and picks the reactions) and the renderer (which draws him)
 * agree on: the spec's narrator, the corner's geometry, the timeline's
 * tally, and every rule of the narrator as one named constant. The four
 * numbers the owner may change (target and floor coverage, height, longest
 * time away) are the channel profile's (ChannelNarrator), never constants.
 * No UI or video library: core stays browser-safe and free of the renderer.
 *
 * It imports only render-parts.ts (the presenter's parts, which render-spec.ts
 * builds on too), never render-spec.ts: render-spec.ts imports this file.
 */

// ── Limits and rules ─────────────────────────────────────────────────────────

/** The spec's bounds for a narrator; kept out of RENDER_LIMITS.presenter, so the frame-look digest does not change. */
export const NARRATOR_LIMITS = {
  /** `mouth.levels` holds one level per frame of the video, at most this many (2 h at 30 fps). */
  maxFrames: 216_000,
  maxBeats: 2000,
  maxWindows: 500,
  /** He slides in from the frame's left edge over a window's first frames, and out over its last (enter/exit 'slide'). */
  slideFrames: 8,
  /** The figure's height, a fraction of the frame's height: the profile's narrator.height and the spec's. */
  height: { min: 0.3, max: 0.5 },
} as const;

/** The corner (narratorZone). Bottom-left because the master faces the viewer's right, into the picture; he is never mirrored. */
export const NARRATOR_LAYOUT = {
  /** The figure's width over its height: the rig's FIGURE_BOX (740 × 1280 master units: arms, props and antennae included). */
  figureAspect: 740 / 1280,
  /** The figure's left edge, a fraction of the frame's width. */
  left: 0.02,
  /** Where his soles stand, a fraction of the frame's height (the full-frame presenter's floor). */
  soles: 0.965,
  /** The reserved corner is the figure plus this margin (of the frame's width in x, of its height in y), out to the frame's left and bottom edges. */
  margin: 0.02,
  /** A story figure's face: this top share of its screen box. The build's overlap count is the frames where the reserved corner meets a face, a pop or a label (it must be 0). */
  faceShare: 0.22,
} as const;

/**
 * His size and how far he stands past the frame's edges (SW-031; the owner on the first sample: "he could be bigger
 * and a bit off the screen"): the profile's narrator.scale and narrator.bleed, and the spec's. Absent: he stands
 * whole at NARRATOR_LAYOUT's place, as before. Kept out of NARRATOR_LAYOUT, so the cold open's corner is unchanged.
 */
export const NARRATOR_FRAMING = {
  /** The figure is drawn this many times the profile's height. */
  scale: { min: 1, max: 1.6 },
  /** The share of the figure's width past the frame's left edge: at most this, so his face and antennae stay on screen however he moves (the rig's HEAD_REACH). */
  bleedLeft: { min: 0, max: 0.12 },
  /** The share of the figure's height below the frame's bottom edge. */
  bleedBelow: { min: 0, max: 0.3 },
  /** The scale gives way where his corner would be wider than this share of the frame's width and wider than the figure box's corner without the settings (FIGURE_BOX and the margin, as before SCENE-2; a narrow frame): the captions keep their room. */
  maxCornerWidth: 0.25,
  /**
   * How far his art reaches past the figure box (FIGURE_BOX, NARRATOR_LAYOUT.figureAspect) to the right and above,
   * shares of the figure's width and height, the sticker halo included: the rig's ART_REACH, master x 1040 and y 0
   * against the box's 870 and 80 (the reading pose's question mark on a nod; the held-out hands reach x 981), and the
   * halo's 24 units round it. His corner reserves it at every size: the larger one (SW-031) and, since SCENE-2, the
   * corner without the settings too (before it, the box plus the margin, which a held-out hand and the question mark
   * crossed). narrator-motion.test.ts measures the art under the rig's largest motion.
   */
  reach: { right: 0.262, top: 0.081 },
} as const;

/** How far the figure stands past the frame's left and bottom edges (NARRATOR_FRAMING): shares of its own width and height. */
export const NarratorBleed = z.strictObject({
  left: z.number().min(NARRATOR_FRAMING.bleedLeft.min).max(NARRATOR_FRAMING.bleedLeft.max),
  below: z.number().min(NARRATOR_FRAMING.bleedBelow.min).max(NARRATOR_FRAMING.bleedBelow.max),
});
export type NarratorBleed = z.infer<typeof NarratorBleed>;

/** The figure's scale (NARRATOR_FRAMING.scale). */
export const NarratorScale = z.number().min(NARRATOR_FRAMING.scale.min).max(NARRATOR_FRAMING.scale.max);

/** When he is on screen and how he reacts (the planner's rules; times in ms). */
export const NARRATOR_TIMING = {
  /** A window lasts at least this long. */
  minWindowMs: 3000,
  /** A run away lasts at least this long: a shorter optional gap is merged into the windows around it. */
  minAwayMs: 2000,
  /** Optional step-asides are taken (in rank order) until coverage is at most the target plus this, and given up (in reverse) while it is below the target. */
  coverageSlack: 0.05,
  /** Reactions start at least this far apart; a repeated beat is dropped (as the presenter's track does). */
  reactionGapMs: 6000,
  /** At most this many pose changes in one shot. */
  poseChangesPerShot: 1,
  /** An actor's entrance or exit may cross the reserved corner when it takes at most this long. */
  crossingMs: 600,
} as const;

/**
 * His mouth against the narration (narratorMouthOffFrames): the animation job measures it against the narration's word
 * timings into the render report's presenter.mouthOffFrames, and the Judge escalates a render past faultMs.
 */
export const NARRATOR_MOUTH = {
  /** An open mouth this close to a heard word (ms, either side) is speech: the mouth forms before a word, settles after it and holds each shape a few frames. */
  slackMs: 300,
  /** An open mouth with no word heard for this long in all (ms) or longer is a fault; less is alignment noise or a breath. */
  faultMs: 500,
} as const;

/**
 * Required step-asides (always honoured): template (a scene whose template is
 * not stage: map, document, chart, timeline, motion, painted or clip; they
 * carry words or need the whole frame), zone (a stage scene whose corner
 * cannot be cleared), look (the look judge reported a "NARRATOR:" issue in
 * the scene: a re-render, no choreography call). A required run longer than
 * the profile's maxAwayMs is reported, not hidden.
 */
export const NARRATOR_REQUIRED_AWAY = ['template', 'zone', 'look'] as const;

/**
 * Optional step-asides in rank order, taken to steer coverage to the target
 * (NARRATOR_TIMING.coverageSlack) and given up in reverse; the profile's
 * maxAwayMs overrides these only. climax: the first shot of the story's last
 * TURN or REVEAL beat plays full frame, and he comes back with the
 * climaxReturn reaction; wide: an EXTREME_WIDE shot, then a WIDE shot that
 * opens a section (an establishing shot); insert: an INSERT shot.
 */
export const NARRATOR_OPTIONAL_AWAY = ['climax', 'wide', 'insert'] as const;

/** Why he is away from a stretch of a story render (the render report's away times are keyed by these). */
export const NARRATOR_AWAY_REASONS = [...NARRATOR_REQUIRED_AWAY, ...NARRATOR_OPTIONAL_AWAY] as const;
export type NarratorAwayReason = (typeof NARRATOR_AWAY_REASONS)[number];

/** A reaction's face: an expression, or the story's rest face (NARRATOR_REST_FACE). */
export type NarratorFace = PresenterExpression | 'rest';

export interface NarratorReaction {
  expression: NarratorFace;
  pose: PresenterPose;
  /** How long it holds before the rest face and the front pose (ms), or 'shot': the whole shot. */
  holdMs: number | 'shot';
}

/**
 * The reactions table: each story shot he is on screen in is mapped to a
 * beat of his track (fromMs on the video's timeline) by code, never a model
 * call. In this order, the first row whose situation holds wins:
 * - climaxReturn: the first on-screen shot after the climax step-aside (the "Say what?!" moment);
 * - turn: the first shot of a REVEAL or TURN beat;
 * - uncertain: information class UNCERTAIN, or the device COMPETING_VERSIONS;
 * - legend: the device LABELLED_LEGEND;
 * - investigation: an INVESTIGATION beat;
 * - excited: the emotion EXCITED, or an ESCALATION beat;
 * - tense: the emotion TENSE, or a STAKES or CONFLICT beat;
 * - somber: the emotion SOMBER or REFLECTIVE;
 * - handover: a window's start (he hands over to the scene);
 * - rest: otherwise.
 * The emotion is the delivery emotion of the spine block over the shot's
 * midpoint. Never neutral: it is mouthless, and he talks with the narration.
 * Spacing: NARRATOR_TIMING.poseChangesPerShot and reactionGapMs.
 */
export const NARRATOR_REACTIONS = {
  climaxReturn: { expression: 'shocked', pose: 'shocked', holdMs: 2500 },
  turn: { expression: 'shocked', pose: 'shocked', holdMs: 2500 },
  uncertain: { expression: 'skeptical', pose: 'reading_question', holdMs: 3000 },
  legend: { expression: 'skeptical', pose: 'shrug_laugh', holdMs: 2000 },
  investigation: { expression: 'investigating', pose: 'investigating', holdMs: 'shot' },
  excited: { expression: 'excited', pose: 'presenting', holdMs: 2500 },
  tense: { expression: 'skeptical', pose: 'front', holdMs: 'shot' },
  somber: { expression: 'thinking', pose: 'front', holdMs: 'shot' },
  handover: { expression: 'rest', pose: 'presenting', holdMs: 2000 },
  rest: { expression: 'rest', pose: 'front', holdMs: 'shot' },
} as const satisfies Record<string, NarratorReaction>;
export type NarratorReactionKey = keyof typeof NARRATOR_REACTIONS;

/** His face at rest: the master's own; in a somber story (more than somberShare of its spine blocks SOMBER) the thinking face, never a grin over a death. */
export const NARRATOR_REST_FACE = { usual: 'default', somber: 'thinking', somberShare: 0.5 } as const satisfies { usual: PresenterExpression; somber: PresenterExpression; somberShare: number };

// ── The spec's narrator ──────────────────────────────────────────────────────

/** slide: over NARRATOR_LIMITS.slideFrames frames from or to the frame's left edge; cut: at once (the video's start or end). */
export const NARRATOR_EDGES = ['slide', 'cut'] as const;
export type NarratorEdge = (typeof NARRATOR_EDGES)[number];

/** ms on the video's timeline (RenderSpec checks that windows end inside the video). */
const Ms = z.number().int().min(0);

/** A stretch of the video he is on screen: windows switch only at shot cuts (narratorCutMs), or at the video's start or end. */
export const RenderNarratorWindow = z.object({
  fromMs: Ms,
  toMs: Ms,
  /** The sticker halo round the figure (SW-013): the set behind his corner is near-black (decided per window at plan time). */
  halo: z.boolean(),
  /** slide: in from the frame's left edge over the window's first frames; cut: there from its first frame. */
  enter: z.enum(NARRATOR_EDGES),
  /** slide: out to the left over its last frames (the last of the scene before the cut); cut: there to its last frame. */
  exit: z.enum(NARRATOR_EDGES),
});
export type RenderNarratorWindow = z.infer<typeof RenderNarratorWindow>;

/** base64 of one MOUTH_LEVEL per frame of the video (frame 0 at its start, spec.fps); frames past the end are rest. */
const NarratorMouthLevels = z
  .string()
  .max(Math.ceil(NARRATOR_LIMITS.maxFrames / 3) * 4)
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

/**
 * His living motion (SW-031; the profile's narrator.motion 'living'): restrained, continuous body motion drawn from
 * the master's own parts (a breathing bob, a gentle sway, the antennae, a nod on stressed words, a blink), and a
 * settle where each of the narration's sentences ends. Every movement is a function of the frame alone, inside his
 * reserved corner. Absent: he stands as before (his mouth and his reactions only).
 */
export const RenderNarratorMotion = z.object({
  /** Where the narration's sentences end, ms on the video's timeline, in time order: he settles there. */
  sentenceEndsMs: z.array(Ms).max(NARRATOR_LIMITS.maxBeats),
});
export type RenderNarratorMotion = z.infer<typeof RenderNarratorMotion>;

// ── His modes inside a story (NARR-2, a prototype: docs/design/NARRATOR_MODES.md) ──

/**
 * Inside a window he stands in his corner (the default); a moment puts him elsewhere for a stretch of it:
 * - presenter: he steps in large, standing whole on the left (his face whole on screen, his art left of the captions'
 *   band), to set up the story, sign-post a turn or deliver a payoff line straight to camera;
 * - punch: a reaction, the frame (the scene and he together) punches in toward his corner on a hard cut;
 * - pop: a reaction, he springs up large from the frame's foot on the left, and drops back out of it.
 * Away (the scene alone, full screen) is outside the windows, as before.
 */
export const NARRATOR_MOMENT_KINDS = ['presenter', 'punch', 'pop'] as const;
export type NarratorMomentKind = (typeof NARRATOR_MOMENT_KINDS)[number];

/** How a presenter beat starts and ends: cut (at a shot cut, which hides the change) or squash (inside a shot: the pose change's squash, the swap of size and place on its low point). */
export const NARRATOR_MOMENT_EDGES = ['cut', 'squash'] as const;

/** The modes' bounds (the prototype's; the planner's rules and the profile's settings come with the build). */
export const NARRATOR_MODES = {
  maxMoments: 500,
  /** presenter and pop: his whole figure's height, a fraction of the frame's height (the frame presenter's is 0.86). */
  height: { min: 0.45, max: 0.86 },
  /** punch: how far the frame zooms toward his corner. */
  zoom: { min: 1.05, max: 1.5 },
  /** A reaction (punch or pop) lasts this long, ms. */
  reactionMs: { min: 600, max: 2500 },
  /** A presenter beat lasts at least this long, ms. */
  presenterMinMs: 1500,
  /** pop: he rises from the frame's foot over this many frames, with an overshoot, and drops out over dropFrames. */
  riseFrames: 7,
  dropFrames: 5,
} as const;

const NarratorMomentHeight = z.number().min(NARRATOR_MODES.height.min).max(NARRATOR_MODES.height.max);

/** A stretch of a window he is out of his corner (NARRATOR_MOMENT_KINDS). */
export const RenderNarratorMoment = z.object({
  fromMs: Ms,
  toMs: Ms,
  kind: z.enum(NARRATOR_MOMENT_KINDS),
  /** presenter and pop: his figure's height (the renderer gives way where his art would reach the captions' band). */
  height: NarratorMomentHeight.optional(),
  /** punch: the frame's zoom toward his corner. */
  zoom: z.number().min(NARRATOR_MODES.zoom.min).max(NARRATOR_MODES.zoom.max).optional(),
  /** presenter: how he steps in and out (a punch cuts, a pop rises and drops). Absent: cut. */
  enter: z.enum(NARRATOR_MOMENT_EDGES).optional(),
  exit: z.enum(NARRATOR_MOMENT_EDGES).optional(),
});
export type RenderNarratorMoment = z.infer<typeof RenderNarratorMoment>;

/** His modes (NARR-2's prototype): the moments he is out of his corner, and how he comes back from away. Absent: his corner in every window, as before. */
export const RenderNarratorModes = z.object({
  /** In time order, none overlapping, each inside one window. */
  moments: z.array(RenderNarratorMoment).max(NARRATOR_MODES.maxMoments),
  /** pop: a window after a run away starts with him rising from the frame's foot (never a fade), and one before a run away ends with him dropping out of it. Absent: the windows' own edges. */
  returns: z.enum(['pop']).optional(),
});
export type RenderNarratorModes = z.infer<typeof RenderNarratorModes>;

/** The checks of moments against the windows: in time order, none overlapping, each inside one window, each kind with its own fields and length. Paths are relative to the modes. */
export const narratorModeIssues = (modes: Pick<RenderNarratorModes, 'moments'>, windows: readonly NarratorSpan[]): StageIssue[] => {
  const out: StageIssue[] = [];
  modes.moments.forEach((m, i) => {
    const at = (key: string, message: string) => out.push({ path: ['moments', i, key], message });
    if (m.toMs <= m.fromMs) at('toMs', 'A moment ends before it starts');
    const prev = modes.moments[i - 1];
    if (prev && m.fromMs < prev.toMs) at('fromMs', 'Moments overlap or are out of order');
    if (!windows.some((w) => m.fromMs >= w.fromMs && m.toMs <= w.toMs)) at('fromMs', 'A moment lies outside his windows');
    const ms = m.toMs - m.fromMs;
    if (m.kind === 'punch' && m.zoom === undefined) at('zoom', 'A punch needs its zoom');
    if (m.kind !== 'punch' && m.height === undefined) at('height', `A ${m.kind} moment needs his height`);
    if (m.kind !== 'presenter' && (m.enter !== undefined || m.exit !== undefined)) at('enter', 'Only a presenter beat has edges');
    if (m.kind === 'presenter' && ms < NARRATOR_MODES.presenterMinMs) at('toMs', `A presenter beat lasts at least ${NARRATOR_MODES.presenterMinMs} ms`);
    if (m.kind !== 'presenter' && (ms < NARRATOR_MODES.reactionMs.min || ms > NARRATOR_MODES.reactionMs.max)) at('toMs', `A reaction lasts ${NARRATOR_MODES.reactionMs.min} to ${NARRATOR_MODES.reactionMs.max} ms`);
  });
  return out;
};

const RenderNarratorObject = z.object({
  /** The presenter's vector set (SW-006), as a presenter scene names it. */
  files: PresenterMascotFiles,
  /** The figure's height, a fraction of the frame's height (the profile's narrator.height). */
  height: z.number().min(NARRATOR_LIMITS.height.min).max(NARRATOR_LIMITS.height.max),
  /** The figure drawn this many times its height (the profile's narrator.scale, SW-031). Absent: 1. */
  scale: NarratorScale.optional(),
  /** The figure past the frame's left and bottom edges (the profile's narrator.bleed, SW-031): his corner runs to the edges, and a 'slide' edge is a fade in place. Absent: whole, at NARRATOR_LAYOUT's place. */
  bleed: NarratorBleed.optional(),
  /** In time order, none overlapping; none: he never shows (every scene asked for the whole frame). */
  windows: z.array(RenderNarratorWindow).max(NARRATOR_LIMITS.maxWindows),
  /** Face and pose beats from the video's start (fromMs on its timeline; the first holds from frame 0), in time order. Beats while he is away are not seen. */
  track: z.array(PresenterBeat).min(1).max(NARRATOR_LIMITS.maxBeats),
  /** The mouth over the whole video, from the story's narration (frames while he is away are simply not drawn). */
  mouth: z.object({ levels: NarratorMouthLevels }),
  /** His living motion (SW-031). Absent: he stands as before. */
  motion: RenderNarratorMotion.optional(),
  /** His modes (NARR-2's prototype): moments out of his corner. Absent: his corner in every window, as before. */
  modes: RenderNarratorModes.optional(),
});

/** A span of the video's timeline (ms), as windows and away runs are. */
export interface NarratorSpan {
  fromMs: number;
  toMs: number;
}

/** The checks of windows that need no video length: each ends after it starts; in time order, none overlapping (one may start where the last ended). Paths are relative to the windows. */
export const narratorWindowIssues = (windows: readonly NarratorSpan[]): StageIssue[] => {
  const out: StageIssue[] = [];
  windows.forEach((w, i) => {
    if (w.toMs <= w.fromMs) out.push({ path: [i, 'toMs'], message: 'A narrator window ends before it starts' });
    const prev = windows[i - 1];
    if (prev && w.fromMs < prev.toMs) out.push({ path: [i, 'fromMs'], message: 'Narrator windows overlap or are out of order' });
  });
  return out;
};

/** The checks that need no video length: the windows', the track's order. Paths are relative to the narrator. */
const narratorShapeIssues = (n: z.infer<typeof RenderNarratorObject>): StageIssue[] => [
  ...narratorWindowIssues(n.windows).map((i) => ({ path: ['windows', ...i.path], message: i.message })),
  ...(n.track.every((b, i) => i === 0 || b.fromMs > n.track[i - 1]!.fromMs) ? [] : [{ path: ['track'], message: 'Beats are out of time order' }]),
  ...(!n.motion || n.motion.sentenceEndsMs.every((t, i, all) => i === 0 || t > all[i - 1]!) ? [] : [{ path: ['motion', 'sentenceEndsMs'], message: 'Sentence ends are out of time order' }]),
  ...(n.modes ? narratorModeIssues(n.modes, n.windows).map((i) => ({ path: ['modes', ...i.path], message: i.message })) : []),
];

/** The presenter as the story's narrator, drawn in the bottom-left corner over the scenes (see the file's comment). */
export const RenderNarrator = RenderNarratorObject.superRefine((n, ctx) => {
  for (const i of narratorShapeIssues(n)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
});
export type RenderNarrator = z.infer<typeof RenderNarrator>;

/** The spec's own check of its narrator: every window ends inside the video. Paths are relative to the narrator. */
export const narratorTimeIssues = (narrator: { windows: readonly NarratorSpan[] }, durationMs: number): StageIssue[] =>
  narrator.windows.flatMap((w, i) => (w.toMs > durationMs ? [{ path: ['windows', i, 'toMs'], message: `${w.toMs} ms is after the video's end (${durationMs} ms)` }] : []));

// ── Pure helpers (the planner's and the renderer's) ──────────────────────────

/** A box in frame fractions: x of the frame's width, y of its height, from the top left. */
export interface NarratorBox {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface NarratorZone {
  /** The box his figure fills (FIGURE_BOX scaled to the height): the renderer draws him in it. */
  figure: NarratorBox;
  /** The figure plus NARRATOR_LAYOUT.margin, out to the frame's left and bottom edges: nothing of the story is placed in it. */
  reserved: NarratorBox;
}

/** What sizes and places his figure: a height (the profile's), or a narrator with its optional scale and bleed (SW-031). */
export type NarratorSize = number | { height: number; scale?: number | undefined; bleed?: NarratorBleed | undefined };

/** Whether a narrator is drawn past the frame's edges (a bleed): his corner runs to them and a 'slide' edge is a fade in place. */
export const narratorBleeds = (size: NarratorSize | undefined): boolean => typeof size === 'object' && size.bleed !== undefined;

/**
 * The narrator's corner for a figure `height` of the frame's height, in a
 * frame of `aspect` (width / height). At 0.42 in 16:9 the figure spans
 * x 0.020–0.157 and y 0.545–0.965 (its head about 175 px at 1080p), and the
 * reserved corner is the figure, his art's whole reach (NARRATOR_FRAMING.reach:
 * a held-out hand, the reading pose's question mark on a nod, the halo) and the
 * margin: x 0–0.212 and y 0.491–1 (SCENE-2; before it the figure box and the
 * margin, x 0–0.177 and y 0.525–1, which his hand and question mark crossed).
 * Something of half width hw stands clear of it with its centre at
 * x ≥ reserved.x1 + hw (a 0.58 actor: 0.30, clearOfCornerX; 0.27 before).
 *
 * With a scale and a bleed (SW-031, framedZone) the figure is larger and
 * stands past the frame's left and bottom edges: the figure box runs past
 * them, the reserved corner is its part in the frame and his art's reach
 * plus the margin. A bare height, or a narrator without either, is the corner
 * above.
 */
export const narratorZone = (size: NarratorSize, aspect = 16 / 9): NarratorZone => {
  const height = typeof size === 'number' ? size : size.height;
  if (!(height > 0 && height <= NARRATOR_LAYOUT.soles) || !(aspect > 0 && Number.isFinite(aspect))) throw new RangeError(`No narrator corner for height ${height} at aspect ${aspect}`);
  if (typeof size === 'object' && (size.scale !== undefined || size.bleed !== undefined)) return framedZone(height, size.scale ?? 1, size.bleed, aspect);
  const { figure } = boxZone(height, aspect);
  const { reach } = NARRATOR_FRAMING;
  const width = figure.x1 - figure.x0;
  const tall = figure.y1 - figure.y0;
  return { figure, reserved: { x0: 0, x1: figure.x1 + reach.right * width + NARRATOR_LAYOUT.margin, y0: Math.max(0, figure.y0 - reach.top * tall - NARRATOR_LAYOUT.margin), y1: 1 } };
};

/** The corner without the settings as it was before it held his art's reach: the figure box (FIGURE_BOX) and the margin. framedZone's widest corner is measured against it, so the framed corner is unchanged. */
function boxZone(height: number, aspect: number): NarratorZone {
  const L = NARRATOR_LAYOUT;
  const width = (height * L.figureAspect) / aspect;
  const figure = { x0: L.left, x1: L.left + width, y0: L.soles - height, y1: L.soles };
  return { figure, reserved: { x0: 0, x1: figure.x1 + L.margin, y0: figure.y0 - L.margin, y1: 1 } };
}

/**
 * The corner of a figure drawn `scale` times `height`, past the frame's edges by `bleed` (or at NARRATOR_LAYOUT's
 * place without one). At 0.42, × 1.4, 0.10 past the left and 0.18 below in 16:9 (Say What?, SW-031) the figure is
 * 0.588 of the frame's height (its head about 248 px at 1080p) and spans x −0.019–0.172, y 0.518–1.106; with his
 * art's reach (NARRATOR_FRAMING.reach) and the margin the reserved corner is x 0–0.242, y 0.450–1. The scale gives
 * way in a frame where the corner would be wider than NARRATOR_FRAMING.maxCornerWidth and than the corner without
 * the settings.
 */
function framedZone(height: number, scale: number, bleed: NarratorBleed | undefined, aspect: number): NarratorZone {
  const L = NARRATOR_LAYOUT;
  const { reach } = NARRATOR_FRAMING;
  const place = (s: number) => {
    const tall = height * s;
    const width = (tall * L.figureAspect) / aspect;
    const x0 = bleed ? -bleed.left * width : L.left;
    const y1 = bleed ? 1 + bleed.below * tall : L.soles;
    const figure = { x0, x1: x0 + width, y0: y1 - tall, y1 };
    return { figure, reserved: { x0: 0, x1: figure.x1 + reach.right * width + L.margin, y0: Math.max(0, figure.y0 - reach.top * tall - L.margin), y1: 1 } };
  };
  const widest = Math.max(NARRATOR_FRAMING.maxCornerWidth, boxZone(height, aspect).reserved.x1);
  let zone = place(scale);
  if (zone.reserved.x1 > widest) {
    // His reach in the frame is in proportion to the scale (past the left edge, or from NARRATOR_LAYOUT.left): the scale that makes the corner exactly the widest.
    const w = zone.figure.x1 - zone.figure.x0;
    const inFrame = (bleed ? 1 - bleed.left : 1) * w + reach.right * w;
    const room = widest - L.margin - (bleed ? 0 : L.left);
    zone = place((scale * room) / inFrame);
  }
  if (zone.figure.y0 < 0) throw new RangeError(`No narrator corner for height ${height} × ${scale}: the figure is taller than the frame`);
  return zone;
}

/** Where a window switches between two consecutive scenes: the cut point (the middle of their cross-fade; their shared edge when they only touch), whole ms. */
export const narratorCutMs = (before: { endMs: number }, after: { startMs: number }): number => Math.round((before.endMs + after.startMs) / 2);

export interface NarratorTally {
  /** onMs / durationMs. */
  coverage: number;
  onMs: number;
  awayMs: number;
  longestAwayMs: number;
  /** The runs he is away, in order: before the first window, between windows, after the last. */
  away: NarratorSpan[];
}

/**
 * How much of a video of durationMs the windows cover, and the runs away.
 * Throws on windows that end before they start, overlap or are out of order
 * (narratorWindowIssues), and on a video of no length. Windows past the end
 * count only up to it.
 */
export const narratorTally = (windows: readonly NarratorSpan[], durationMs: number): NarratorTally => {
  if (!(durationMs > 0 && Number.isFinite(durationMs))) throw new RangeError(`A video lasts more than 0 ms (not ${durationMs})`);
  const issues = narratorWindowIssues(windows);
  if (issues.length) throw new Error(`Narrator windows: ${issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const away: NarratorSpan[] = [];
  let onMs = 0;
  let at = 0;
  for (const w of windows) {
    const from = Math.min(w.fromMs, durationMs);
    const to = Math.min(w.toMs, durationMs);
    if (from > at) away.push({ fromMs: at, toMs: from });
    onMs += to - from;
    at = to;
  }
  if (at < durationMs) away.push({ fromMs: at, toMs: durationMs });
  return { coverage: onMs / durationMs, onMs, awayMs: durationMs - onMs, longestAwayMs: away.reduce((m, a) => Math.max(m, a.toMs - a.fromMs), 0), away };
};

/** The share of a video of durationMs he is on screen (0..1); see narratorTally. */
export const narratorCoverage = (windows: readonly NarratorSpan[], durationMs: number): number => narratorTally(windows, durationMs).coverage;

/**
 * The frames inside the windows (he is drawn) whose mouth level is half or open while no word of the narration is
 * heard within NARRATOR_MOUTH.slackMs. Levels count from the video's frame 0; windows and words are ms on the video's
 * timeline; a frame is in a window from the frame at its fromMs up to the one at its toMs (as the renderer rounds).
 */
export function narratorMouthOffFrames(levels: ArrayLike<number>, windows: readonly NarratorSpan[], words: readonly { startMs: number; endMs: number }[], fps: number): number {
  const frame = (ms: number) => Math.round((ms * fps) / 1000);
  const heard = new Uint8Array(levels.length);
  for (const w of words) {
    heard.fill(1, Math.max(0, Math.ceil(((w.startMs - NARRATOR_MOUTH.slackMs) * fps) / 1000)), Math.min(levels.length, Math.floor(((w.endMs + NARRATOR_MOUTH.slackMs) * fps) / 1000) + 1));
  }
  let off = 0;
  for (const w of windows) {
    for (let f = Math.max(0, frame(w.fromMs)); f < Math.min(levels.length, frame(w.toMs)); f++) {
      if ((levels[f] === MOUTH_LEVEL.half || levels[f] === MOUTH_LEVEL.open) && !heard[f]) off++;
    }
  }
  return off;
}
