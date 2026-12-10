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

// ── His modes inside a story (SW-042: docs/design/NARRATOR_MODES.md) ──────────

/**
 * Inside a window he stands in his corner (the default); a moment changes that for a stretch of it:
 * - corner: he stays in his corner and acts (a look, a point, a lean, a hop, a shrug, a bob), or arrives in it or
 *   leaves it by a move of its own at a window's edge;
 * - presenter: he steps in large, standing whole on the left (his face whole on screen, his art left of the captions'
 *   band), to set up the story, sign-post a turn or deliver a payoff line straight to camera;
 * - pop: a reaction, he springs up large from the frame's foot on the left, and drops back out of it;
 * - peek: an aside, he leans in partly from the frame's left edge at a medium size;
 * - punch: a reaction, the frame (the scene and he together) punches in toward his corner on a hard cut (a channel may
 *   use it; Say What? does not, SW-042).
 * Away (the scene alone, full screen) is outside the windows, as before. He moves by transforms of the existing rig
 * only (a translate, a scale, a lean, a squash): never a fade, never a mirror, never new art.
 */
export const NARRATOR_MOMENT_KINDS = ['corner', 'presenter', 'pop', 'peek', 'punch'] as const;
export type NarratorMomentKind = (typeof NARRATOR_MOMENT_KINDS)[number];

/**
 * How he arrives in a moment's place: pop-up (springs up from the frame's foot, a full overshoot), rise (rises from the
 * frame's foot, slower, settling gently), slide-in (comes in from the frame's left edge, his lean settling), peek
 * (leans in from behind the left edge), spring (on screen: steps from his corner to the new size and place with a
 * stretch and a settle), cut (on a hard cut, a punch's).
 */
export const NARRATOR_ENTRANCES = ['pop-up', 'rise', 'slide-in', 'peek', 'spring', 'cut'] as const;
export type NarratorEntrance = (typeof NARRATOR_ENTRANCES)[number];

/** How he leaves a moment's place: drop (falls out of the frame's foot), duck (a squash, then a quick drop), slide-out (out past the left edge), spring (back to his corner on screen), cut. */
export const NARRATOR_EXITS = ['drop', 'duck', 'slide-out', 'spring', 'cut'] as const;
export type NarratorExit = (typeof NARRATOR_EXITS)[number];

/**
 * What he does in place (his own movement; the scene behind him is still): look (a lean toward a figure or the scene's
 * centre, the rig having no sideways-looking face), point (the presenting pose's held-out hand, leaning toward what
 * the line names), lean-in (a tense line), hop (an excited one), shrug (the shrugging pose, an uncertain one), bob (a
 * settle at the end of a beat).
 */
export const NARRATOR_ACTIONS = ['look', 'point', 'lean-in', 'hop', 'shrug', 'bob'] as const;
export type NarratorActionKind = (typeof NARRATOR_ACTIONS)[number];

/** The modes' bounds (SW-042; docs/design/NARRATOR_MODES.md): the spec's moments and the profile's settings (ChannelNarratorModes) are held to them. */
export const NARRATOR_MODES = {
  maxMoments: 500,
  /** presenter, pop and peek: his whole figure's height, a fraction of the frame's height (the frame presenter's is 0.86). */
  height: { min: 0.45, max: 0.86 },
  /** presenter, pop and peek: his face's distance from the frame's left edge, a share of its width (his place varies a little per moment, always on the left; rest: where a moment without one stands). */
  faceX: { min: 0.004, rest: 0.008, max: 0.08 },
  /** punch: how far the frame zooms toward his corner. */
  zoom: { min: 1.05, max: 1.5 },
  /** A reaction (punch or pop) lasts this long, ms. */
  reactionMs: { min: 600, max: 2500 },
  /** A presenter beat lasts at least this long, ms. */
  presenterMinMs: 1500,
  /** A peek lasts this long, ms. */
  peekMs: { min: 1000, max: 8000 },
  /** An action lasts this long, ms; a moment holds at most maxActions. */
  actionMs: { min: 300, max: 4000 },
  maxActions: 4,
  /** pop-up: he rises from the frame's foot over this many frames, with an overshoot, and drops out over dropFrames. */
  riseFrames: 7,
  dropFrames: 5,
} as const;

const NarratorMomentHeight = z.number().min(NARRATOR_MODES.height.min).max(NARRATOR_MODES.height.max);

/** A point of the frame (shares of its width and height). */
const FramePoint = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });

const FrameShare = z.number().min(0).max(1);

/** A box of the frame (shares of its width and height), not empty. */
const FrameBox = z
  .object({ x0: FrameShare, x1: FrameShare, y0: FrameShare, y1: FrameShare })
  .refine((b) => b.x0 < b.x1 && b.y0 < b.y1, { message: 'A box of the frame runs from its x0 to its x1 and its y0 to its y1' });

/** Something he does in place during a moment (NARRATOR_ACTIONS). */
export const RenderNarratorAction = z.object({
  fromMs: Ms,
  toMs: Ms,
  kind: z.enum(NARRATOR_ACTIONS),
  /** look and point: what he turns to (the figure's head, the named thing, or the scene's centre). */
  toward: FramePoint.optional(),
});
export type RenderNarratorAction = z.infer<typeof RenderNarratorAction>;

/** A stretch of a window he is out of his plain corner (NARRATOR_MOMENT_KINDS). */
export const RenderNarratorMoment = z.object({
  fromMs: Ms,
  toMs: Ms,
  kind: z.enum(NARRATOR_MOMENT_KINDS),
  /** presenter, pop and peek: his figure's height (the renderer gives way where his art would reach the captions' band). */
  height: NarratorMomentHeight.optional(),
  /** presenter, pop and peek: his face's distance from the frame's left edge (a share of its width). Absent: NARRATOR_MODES.faceX.rest. */
  faceX: z.number().min(NARRATOR_MODES.faceX.min).max(NARRATOR_MODES.faceX.max).optional(),
  /** punch: the frame's zoom toward his corner. */
  zoom: z.number().min(NARRATOR_MODES.zoom.min).max(NARRATOR_MODES.zoom.max).optional(),
  /** How he arrives (a corner moment: only at a window's start, after a run away). Absent: the kind's own (narratorMomentEdges). */
  enter: z.enum(NARRATOR_ENTRANCES).optional(),
  /** How he leaves (a corner moment: only at a window's end, before a run away). Absent: the kind's own. */
  exit: z.enum(NARRATOR_EXITS).optional(),
  /** What he does in place, in time order, none overlapping, inside the moment. */
  actions: z.array(RenderNarratorAction).max(NARRATOR_MODES.maxActions).optional(),
});
export type RenderNarratorMoment = z.infer<typeof RenderNarratorMoment>;

/** A moment's entrance and exit, its own or its kind's (a corner moment has none unless it says). */
export const narratorMomentEdges = (m: Pick<RenderNarratorMoment, 'kind' | 'enter' | 'exit'>): { enter: NarratorEntrance | null; exit: NarratorExit | null } => {
  const own = { corner: [null, null], presenter: ['spring', 'spring'], pop: ['pop-up', 'drop'], peek: ['peek', 'slide-out'], punch: ['cut', 'cut'] } as const;
  const [enter, exit] = own[m.kind];
  return { enter: m.enter ?? enter, exit: m.exit ?? exit };
};

/** His modes (SW-042): the moments he is out of his corner or acting in it, and how he comes back from away. Absent: his corner in every window, as before. */
export const RenderNarratorModes = z.object({
  /** In time order, none overlapping, each inside one window. */
  moments: z.array(RenderNarratorMoment).max(NARRATOR_MODES.maxMoments),
  /** pop: a window after a run away starts with him rising from the frame's foot (never a fade), and one before a run away ends with him dropping out of it, unless a moment at that edge says otherwise. Absent: the windows' own edges. */
  returns: z.enum(['pop']).optional(),
  /**
   * The captions' band his moments keep clear of, as the planner measured them (the channel's caption look's block,
   * captionBlock, whether the captions are drawn on this spec or burned over the episode's cut later); the renderer
   * draws with the same band. Absent: the spec's own caption look's block, or the renderer's default band.
   */
  band: FrameBox.optional(),
});
export type RenderNarratorModes = z.infer<typeof RenderNarratorModes>;

/**
 * How the story makes room for a presenter beat (the planner's, SW-042): staging, the shot's people, props and pops
 * stand right of his presenter box for the whole shot, and where they cannot, the shot's camera eases a little to the
 * right of him while he stands there (the fallback, no larger than the camera room); camera, the camera ease only.
 */
export const NARRATOR_MODE_ROOMS = ['staging', 'camera'] as const;
export type NarratorModeRoom = (typeof NARRATOR_MODE_ROOMS)[number];

/** A big reaction out of his corner: pop (he springs up large from the frame's foot) or punch (the frame punches in toward him). */
export const NARRATOR_REACTION_KINDS = ['pop', 'punch'] as const satisfies readonly NarratorMomentKind[];
export type NarratorReactionKind = (typeof NARRATOR_REACTION_KINDS)[number];

const Count = z.number().int().min(0).max(12);
const ShareOf = (max: number) => z.number().min(0).max(max);
const MsBetween = (min: number, max: number) => z.number().int().min(min).max(max);
const MsRange = (min: number, max: number) => z.strictObject({ min: MsBetween(min, max), max: MsBetween(min, max) });

/**
 * A channel's narrator modes (SW-042, the profile's visual.narrator.modes): how often, how big and how he steps out
 * of his corner inside a story, how he comes back from away, and how much he acts in place. The planner places the
 * moments (modules/animation's narrator.ts); the renderer draws them. Absent: his corner in every window, as before.
 */
export const ChannelNarratorModes = z
  .strictObject({
    /** Presenter beats: he steps in large on the left for a set-up, a turn or a payoff line. */
    presenter: z.strictObject({
      /** His figure's height, a share of the frame's (given way where his art would reach the captions' band or the honesty label). */
      height: NarratorMomentHeight,
      /** How the shot makes room for him (NARRATOR_MODE_ROOMS). */
      room: z.enum(NARRATOR_MODE_ROOMS),
      /** How many a story aims for (min: fewer is a warning) and allows (max). */
      perStory: z.strictObject({ min: Count, max: Count }),
      /** How long one lasts, ms. */
      ms: MsRange(NARRATOR_MODES.presenterMinMs, 20_000),
    }),
    /** Big reactions: the strongest of his reactions, out of his corner (the rest stay in it, as before). */
    reaction: z.strictObject({
      kind: z.enum(NARRATOR_REACTION_KINDS),
      /** pop: his figure's height (given way as a presenter beat's). */
      height: NarratorMomentHeight,
      /** punch: the frame's zoom toward him (given way where his art would reach the band); a pop channel has none. */
      zoom: z.number().min(NARRATOR_MODES.zoom.min).max(NARRATOR_MODES.zoom.max).optional(),
      /** At most this many in a story, at least gapMs apart. */
      maxPerStory: Count,
      gapMs: MsBetween(6000, 180_000),
      /** How long one lasts, ms. */
      ms: MsRange(NARRATOR_MODES.reactionMs.min, NARRATOR_MODES.reactionMs.max),
    }),
    /** Peeks: he leans in partly from the left edge on a hedged line ("allegedly", "the story goes"). */
    peek: z.strictObject({ height: NarratorMomentHeight, maxPerStory: Count, ms: MsRange(NARRATOR_MODES.peekMs.min, NARRATOR_MODES.peekMs.max) }),
    /** His actions in place: at most one a sentence, at most maxPerStory, at least gapMs apart (and changeGapMs from any change of mode). */
    actions: z.strictObject({ maxPerStory: z.number().int().min(0).max(60), gapMs: MsBetween(1000, 30_000) }),
    /** pop: he rises into a window after a run away and drops out before one (RenderNarratorModes.returns); edges: the windows' own edges, as before. */
    returns: z.enum(['pop', 'edges']),
    /** He holds his corner at least this long between two moments out of it, ms. */
    minCornerMs: MsBetween(1000, 30_000),
    /** Any two changes of mode at least this far apart, ms. */
    changeGapMs: MsBetween(500, 30_000),
    /** The shares of a story's length the planner keeps to: presenter beats between min and max (under min: a warning), reactions at most max. */
    shares: z.strictObject({ presenter: z.strictObject({ min: ShareOf(0.5), max: ShareOf(0.5) }), reaction: z.strictObject({ max: ShareOf(0.2) }) }),
  })
  .superRefine((m, ctx) => {
    const order = (path: (string | number)[], lo: number, hi: number) => lo > hi && ctx.addIssue({ code: 'custom', path, message: 'min is above max' });
    order(['presenter', 'perStory'], m.presenter.perStory.min, m.presenter.perStory.max);
    order(['presenter', 'ms'], m.presenter.ms.min, m.presenter.ms.max);
    order(['reaction', 'ms'], m.reaction.ms.min, m.reaction.ms.max);
    order(['peek', 'ms'], m.peek.ms.min, m.peek.ms.max);
    order(['shares', 'presenter'], m.shares.presenter.min, m.shares.presenter.max);
    if (m.reaction.kind === 'punch' && m.reaction.zoom === undefined) ctx.addIssue({ code: 'custom', path: ['reaction', 'zoom'], message: 'A punch needs its zoom' });
  });
export type ChannelNarratorModes = z.infer<typeof ChannelNarratorModes>;

/** The checks of moments against the windows: in time order, none overlapping, each inside one window, each kind with its own fields, edges and length, its actions inside it. Paths are relative to the modes. */
export const narratorModeIssues = (modes: Pick<RenderNarratorModes, 'moments'>, windows: readonly NarratorSpan[]): StageIssue[] => {
  const out: StageIssue[] = [];
  modes.moments.forEach((m, i) => {
    const at = (key: string | number, message: string, ...rest: (string | number)[]) => out.push({ path: ['moments', i, key, ...rest], message });
    if (m.toMs <= m.fromMs) at('toMs', 'A moment ends before it starts');
    const prev = modes.moments[i - 1];
    if (prev && m.fromMs < prev.toMs) at('fromMs', 'Moments overlap or are out of order');
    const w = windows.find((x) => m.fromMs >= x.fromMs && m.toMs <= x.toMs);
    if (!w) at('fromMs', 'A moment lies outside his windows');
    const ms = m.toMs - m.fromMs;
    const sized = m.kind === 'presenter' || m.kind === 'pop' || m.kind === 'peek';
    if (m.kind === 'punch' && m.zoom === undefined) at('zoom', 'A punch needs its zoom');
    if (m.kind !== 'punch' && m.zoom !== undefined) at('zoom', 'Only a punch has a zoom');
    if (sized && m.height === undefined) at('height', `A ${m.kind} moment needs his height`);
    if (!sized && (m.height !== undefined || m.faceX !== undefined)) at('height', `A ${m.kind} moment keeps his corner's size and place`);
    if (m.kind === 'punch' && ((m.enter && m.enter !== 'cut') || (m.exit && m.exit !== 'cut'))) at('enter', 'A punch cuts in and out');
    if (m.kind !== 'punch' && (m.enter === 'cut' || m.exit === 'cut') && m.kind !== 'presenter') at('enter', 'Only a presenter beat or a punch cuts');
    // A corner moment's own edges are a window's: he arrives in his corner after a run away, or leaves it before one.
    if (m.kind === 'corner' && m.enter && w && m.fromMs !== w.fromMs) at('enter', "A corner moment's entrance is at its window's start");
    if (m.kind === 'corner' && m.exit && w && m.toMs !== w.toMs) at('exit', "A corner moment's exit is at its window's end");
    if (m.kind === 'corner' && (m.enter === 'spring' || m.exit === 'spring')) at('enter', 'His corner does not spring to itself');
    const edges = narratorMomentEdges(m);
    if (w && edges.enter === 'spring' && m.fromMs === w.fromMs) at('enter', 'A spring needs him on screen before it (a window starts here)');
    if (w && edges.exit === 'spring' && m.toMs === w.toMs) at('exit', 'A spring needs him on screen after it (a window ends here)');
    if (m.kind === 'presenter' && ms < NARRATOR_MODES.presenterMinMs) at('toMs', `A presenter beat lasts at least ${NARRATOR_MODES.presenterMinMs} ms`);
    if ((m.kind === 'pop' || m.kind === 'punch') && (ms < NARRATOR_MODES.reactionMs.min || ms > NARRATOR_MODES.reactionMs.max)) at('toMs', `A reaction lasts ${NARRATOR_MODES.reactionMs.min} to ${NARRATOR_MODES.reactionMs.max} ms`);
    if (m.kind === 'peek' && (ms < NARRATOR_MODES.peekMs.min || ms > NARRATOR_MODES.peekMs.max)) at('toMs', `A peek lasts ${NARRATOR_MODES.peekMs.min} to ${NARRATOR_MODES.peekMs.max} ms`);
    if (m.kind === 'corner' && !m.enter && !m.exit && !m.actions?.length) at('actions', 'A corner moment arrives, leaves or acts');
    (m.actions ?? []).forEach((x, k) => {
      const len = x.toMs - x.fromMs;
      if (x.fromMs < m.fromMs || x.toMs > m.toMs) at('actions', 'An action lies outside its moment', k, 'fromMs');
      const before = m.actions![k - 1];
      if (before && x.fromMs < before.toMs) at('actions', 'Actions overlap or are out of order', k, 'fromMs');
      if (len < NARRATOR_MODES.actionMs.min || len > NARRATOR_MODES.actionMs.max) at('actions', `An action lasts ${NARRATOR_MODES.actionMs.min} to ${NARRATOR_MODES.actionMs.max} ms`, k, 'toMs');
      if ((x.kind === 'look' || x.kind === 'point') && !x.toward) at('actions', `A ${x.kind} needs what he turns to`, k, 'toward');
    });
  });
  return out;
};

// ── His corner shot by shot (KI-743) ────────────────────────────────────────

/**
 * How far his corner may move from narratorZone's place (narrator.places): shares of the frame's width and height,
 * + right and down. Right and up only as far as his reserved corner holds his art (the renderer keeps a place to
 * that: placedCorner), so nothing that keeps clear of his corner changes; down, further past the frame's foot. Never
 * left: his face is at the frame's left edge already (15 px at Say What?'s size, 1080p).
 */
export const NARRATOR_PLACES = { x: { min: 0, max: 0.012 }, y: { min: -0.01, max: 0.04 }, max: 500 } as const;

/**
 * His corner moved a little from a shot's cut on (KI-743; story 1's cut, round 9): where the camera cannot take the
 * set's lines off his antennae and the top of his head, he stands a little lower or further right for the shot. His
 * size is unchanged; he jumps on the cut, where the picture changes under him; his moves, actions and living motion
 * are drawn from the moved corner (a punch from his own). Each place holds until the next; before the first, he
 * stands where narratorZone puts him.
 */
export const RenderNarratorPlace = z.object({
  fromMs: Ms,
  x: z.number().min(NARRATOR_PLACES.x.min).max(NARRATOR_PLACES.x.max),
  y: z.number().min(NARRATOR_PLACES.y.min).max(NARRATOR_PLACES.y.max),
});
export type RenderNarratorPlace = z.infer<typeof RenderNarratorPlace>;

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
  /** His modes (SW-042): moments out of his corner. Absent: his corner in every window, as before. A portrait (Short) spec has none (KI-536). */
  modes: RenderNarratorModes.optional(),
  /** His corner shot by shot (KI-743), in time order. Absent: where narratorZone puts him, throughout. */
  places: z.array(RenderNarratorPlace).max(NARRATOR_PLACES.max).optional(),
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
  ...(!n.places || n.places.every((p, i, all) => i === 0 || p.fromMs > all[i - 1]!.fromMs) ? [] : [{ path: ['places'], message: 'Places are out of time order' }]),
];

/** The presenter as the story's narrator, drawn in the bottom-left corner over the scenes (see the file's comment). */
export const RenderNarrator = RenderNarratorObject.superRefine((n, ctx) => {
  for (const i of narratorShapeIssues(n)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message });
});
export type RenderNarrator = z.infer<typeof RenderNarrator>;

/** The spec's own check of its narrator: every window ends inside the video, and every place starts inside it. Paths are relative to the narrator. */
export const narratorTimeIssues = (narrator: { windows: readonly NarratorSpan[]; places?: readonly { fromMs: number }[] | undefined }, durationMs: number): StageIssue[] => [
  ...narrator.windows.flatMap((w, i) => (w.toMs > durationMs ? [{ path: ['windows', i, 'toMs'], message: `${w.toMs} ms is after the video's end (${durationMs} ms)` }] : [])),
  ...(narrator.places ?? []).flatMap((p, i) => (p.fromMs >= durationMs ? [{ path: ['places', i, 'fromMs'], message: `${p.fromMs} ms is not before the video's end (${durationMs} ms)` }] : [])),
];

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
