import { z } from 'zod';
import { StoryLookChoice } from './channel.ts';
import { ChannelGuideRef } from './channel-profile.ts';
import { NARRATOR_AWAY_REASONS } from './narrator.ts';
import { RENDER_TEMPLATES, RenderAsset } from './render-spec.ts';

/**
 * The animated render (Animation Engine Phase 1, Revision 1): an APPROVED
 * storyboard version → a finished cut-out cartoon MP4, as a side job
 * (ANIMATION_RENDER) that never moves the project. A render is started only
 * by a confirmed request carrying the version and a spend ceiling at or
 * under ANIMATION_MAX_COST_USD, after the server's estimate was shown; the
 * only paid calls are the choreographer's AI calls (one per section) and the
 * cast images the channel's library lacks, all through the ledger.
 */

export const ANIMATION_RENDER_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED'] as const;
export type AnimationRenderStatus = (typeof ANIMATION_RENDER_STATUSES)[number];

/** Where a rendered scene's choreography came from. */
export const ANIMATION_SCENE_SOURCES = ['title', 'choreography', 'fallback', 'mapped'] as const;
export type AnimationSceneSource = (typeof ANIMATION_SCENE_SOURCES)[number];

/** The kinds of library item a render may have to generate. */
export const ANIMATION_CAST_KINDS = ['character', 'pose', 'prop', 'set'] as const;
export type AnimationCastKind = (typeof ANIMATION_CAST_KINDS)[number];

const Usd = z.number().min(0).max(1000);

/** What the dashboard sends to start a render: the version it looked at and the most it may spend (≤ the server ceiling). */
export const AnimationRenderRequest = z
  .object({
    storyboardId: z.uuid(),
    version: z.number().int().min(1),
    /** The person saw the estimate and confirms the spend. */
    confirm: z.literal(true, { error: 'Confirm the estimate: a render buys images and model calls' }),
    maxCostUsd: Usd,
  })
  .strict();
export type AnimationRenderRequest = z.infer<typeof AnimationRenderRequest>;

/** The job's input (written by the service, read strictly by the job). */
export const AnimationRenderJobInput = z.object({
  renderId: z.uuid(),
  storyboardId: z.uuid(),
  version: z.number().int().min(1),
  maxCostUsd: Usd,
  /** The server's estimate the request confirmed (USD; null: unpriced). */
  estimateUsd: Usd.nullable(),
  requestedBy: z.string().min(1).max(200),
  /** A render again after the Judge sent the last one back: fixes per shot key ("*": every scene), given to the choreographer. */
  fixes: z.record(z.string().max(64), z.array(z.string().min(1).max(500)).max(8)).optional(),
  /**
   * STAGEKEEP-1 (KI-896): stage every scene again, whatever the story's kept staging has (as a note for every scene
   * does). Set by nothing in the product yet.
   */
  freshStaging: z.boolean().optional(),
  /** NS-2: the look the owner chose for the story when the render was asked for (absent: its time and place say it). */
  look: StoryLookChoice.optional(),
});
export type AnimationRenderJobInput = z.infer<typeof AnimationRenderJobInput>;

// ── The report ───────────────────────────────────────────────────────────────

export const AnimationSceneReport = z.object({
  id: z.string(),
  shotKey: z.string().nullable(),
  template: z.enum(RENDER_TEMPLATES),
  source: z.enum(ANIMATION_SCENE_SOURCES),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  /** What code changed or refused in the scene's choreography. */
  notes: z.array(z.string()),
});
export type AnimationSceneReport = z.infer<typeof AnimationSceneReport>;

export const AnimationCheck = z.object({ name: z.string(), ok: z.boolean(), detail: z.string() });
export type AnimationCheck = z.infer<typeof AnimationCheck>;

// ── Revision 2: the quality system ───────────────────────────────────────────

/** One character of the art director's cast plan for a video: one person, a period costume, what sets them apart. */
export const CastPlanCharacter = z.object({
  key: z.string(),
  name: z.string(),
  /** Reused from the library (APPROVED), or new. */
  reuse: z.boolean(),
  basis: z.string(),
  subjectKey: z.string().nullable(),
  /** The other storyboard subjects this one person plays (KI-793); absent on a report from before it. */
  alsoPlays: z.array(z.string()).optional(),
  costume: z.string(),
  features: z.string(),
  description: z.string(),
});
export type CastPlanCharacter = z.infer<typeof CastPlanCharacter>;

export const CastPlanReport = z.object({
  /** ai: the art director's call; derived: code built it from the storyboard's continuity specs. */
  source: z.enum(['ai', 'derived']),
  period: z.string(),
  characters: z.array(CastPlanCharacter),
  props: z.array(z.object({ key: z.string(), reuse: z.boolean(), description: z.string() })),
  sets: z.array(z.object({ key: z.string(), reuse: z.boolean(), description: z.string(), tint: z.string().nullable() })),
  notes: z.array(z.string()),
});
export type CastPlanReport = z.infer<typeof CastPlanReport>;

/**
 * A cast item's asset QA as the render report shows it. `withoutStyleReference`: at least one of its attempts was
 * painted without the style anchor as its reference (PILOT-FIX-5b); every attempt after the first such one is too, so
 * an APPROVED item that has it keeps a picture painted that way. Absent: none was.
 */
export const CastQaReport = z.object({
  kind: z.enum(ANIMATION_CAST_KINDS),
  key: z.string(),
  status: z.enum(['APPROVED', 'REJECTED', 'UNCHECKED']),
  attempts: z.number().int().min(0),
  reasons: z.array(z.string()),
  withoutStyleReference: z.boolean().optional(),
  /** A thing kept though its check says it may be another thing than the one asked for (KI-980). Absent: it is not. */
  wrongThing: z.boolean().optional(),
});
export type CastQaReport = z.infer<typeof CastQaReport>;

/** The contact-sheet review of the whole cast of a video. */
export const CastReviewReport = z.object({
  ran: z.boolean(),
  sheetAssetId: z.string().nullable(),
  consistent: z.boolean().nullable(),
  distinguishable: z.boolean().nullable(),
  periodAppropriate: z.boolean().nullable(),
  /** `kept`: not drawn again, because a finished video of this story shows the same drawing (KI-965). */
  flagged: z.array(z.object({ kind: z.enum(ANIMATION_CAST_KINDS), key: z.string(), issue: z.string(), regenerated: z.boolean(), fixed: z.boolean(), kept: z.boolean().optional() })),
  notes: z.array(z.string()),
  /**
   * The drawings the owner had asked for again (KI-966): each with the note, and whether the new one passed its check
   * (else the old one stays; `refused`: the image provider would not draw it with that note).
   */
  asked: z.array(z.object({ kind: z.enum(ANIMATION_CAST_KINDS), key: z.string(), note: z.string(), drawn: z.boolean(), refused: z.boolean().optional() })).optional(),
  /** The drawings its sheets had no room for (KI-963): looked at by their own check only. Absent: it saw them all, or was made before this was counted. */
  leftOut: z.number().int().min(1).optional(),
});
export type CastReviewReport = z.infer<typeof CastReviewReport>;

/** The post-render look judge: per-scene scores (0–10) from frames of the silent render, against the guide and the anchor. */
export const LookSceneScore = z.object({
  id: z.string(),
  shotKey: z.string().nullable(),
  styleMatch: z.number().min(0).max(10),
  legibility: z.number().min(0).max(10),
  composition: z.number().min(0).max(10),
  onBrief: z.number().min(0).max(10),
  /** The judge's fifth mark: nothing floats, nothing is in two places (kept since KI-900; a report written before it has none). */
  physics: z.number().min(0).max(10).optional(),
  /** The lowest of the judge's five marks, physics among them (it always was: the mark itself was not kept before KI-900). */
  score: z.number().min(0).max(10),
  issues: z.array(z.string()),
  ok: z.boolean(),
  /** It was re-staged with its issues as fixes (one round). */
  restaged: z.boolean(),
});
export type LookSceneScore = z.infer<typeof LookSceneScore>;

export const LookReviewReport = z.object({
  ran: z.boolean(),
  threshold: z.number(),
  rounds: z.number().int().min(0),
  scenes: z.array(LookSceneScore),
  ok: z.boolean(),
  notes: z.array(z.string()),
  /**
   * The scenes asked of the look judge that got no score in any round (KI-908; a report written before it has none).
   */
  unjudged: z.array(z.object({ id: z.string(), shotKey: z.string().nullable() })).optional(),
});
export type LookReviewReport = z.infer<typeof LookReviewReport>;

const ReportMs = z.number().int().min(0);
const Share = z.number().min(0).max(1);

/**
 * The narrator on screen in a story render (SW-024): how much of it he was on screen, against the channel's
 * numbers, where he stepped aside and why, measured by code after the build. The render's 'presenter' check is ok
 * when coverage ≥ min and overlaps = 0.
 */
export const AnimationPresenterReport = z.object({
  /** onMs over the render's length (narratorTally). */
  coverage: Share,
  /** The profile's targetCoverage and minCoverage the render was planned to. */
  target: Share,
  min: Share,
  onMs: ReportMs,
  awayMs: ReportMs,
  /** The longest unbroken run away, whatever its reasons (a required run past the profile's maxAwayMs shows here). */
  longestAwayMs: ReportMs,
  /**
   * The render's timeline in runs, in order from 0 to its end: on screen (no reason; the spec's narrator windows), or
   * away with the reason that sent him away (neighbouring runs away for different reasons are listed apart).
   */
  windows: z.array(z.object({ fromMs: ReportMs, toMs: ReportMs, reason: z.enum(NARRATOR_AWAY_REASONS).optional() })),
  /** Time away by reason (ms each, every reason listed); they add up to awayMs. */
  away: z.record(z.enum(NARRATOR_AWAY_REASONS), ReportMs),
  /** Frames where his reserved corner meets a story face (the top NARRATOR_LAYOUT.faceShare of an actor's screen box), a pop or a label: must be 0. */
  overlaps: z.number().int().min(0),
  /**
   * Frames he is drawn with his mouth half or wide open while no narration word is heard within NARRATOR_MOUTH.slackMs
   * (narratorMouthOffFrames), measured by the animation job against the narration's word timings. Null: not measured;
   * absent on every report written before it.
   */
  mouthOffFrames: z.number().int().min(0).nullable().optional(),
  /**
   * His modes (SW-042), when the profile has them, as planned: the shares of the render's length in his corner, in
   * presenter beats, in big reactions, in peeks and away (they add up to 1); how many beats, reactions, peeks and
   * actions, and each entrance, exit and action by kind; how each presenter beat got its room (staging, or the camera
   * ease, the fallback) and how many found none; the frames a mode's art meets the captions' band or the honesty label
   * (0 by construction: the sizes give way) and the moments shorter than their floor (must be 0). Absent: no modes, and
   * on every report written before them.
   */
  modes: z
    .object({
      shares: z.object({ corner: Share, presenter: Share, reaction: Share, peek: Share.optional(), away: Share }),
      presenter: z.number().int().min(0),
      reactions: z.number().int().min(0),
      peeks: z.number().int().min(0).optional(),
      actions: z.number().int().min(0).optional(),
      /** Each entrance, exit and action by kind, as planned (a window's return included). */
      moves: z.record(z.string(), z.number().int().min(0)).optional(),
      /** How the presenter beats got their room: staging, the camera ease (the fallback), none (a beat dropped). */
      room: z.object({ staging: z.number().int().min(0), camera: z.number().int().min(0), none: z.number().int().min(0) }).optional(),
      band: z.number().int().min(0),
      label: z.number().int().min(0),
      short: z.number().int().min(0),
      /** His moves (an entrance, an exit, a punch's shake, the corner's going and coming) that cross a picture cut or come within ACTION_CUT_GAP_MS of one without starting or ending on it (KI-852): must be 0. Absent on every report written before it. */
      atCut: z.number().int().min(0).optional(),
    })
    .optional(),
  /**
   * The shots left empty (KI-799): stage scenes whose set stands alone for most of the shot, with nobody and nothing of
   * the story in the picture, and how many of them he steps in large to present (a channel with his modes; one he is
   * away in, or shorter than a presenter beat may be, is not presented). Absent on every report written before it.
   */
  emptyShots: z.object({ shots: z.number().int().min(0), presented: z.number().int().min(0) }).optional(),
});
export type AnimationPresenterReport = z.infer<typeof AnimationPresenterReport>;

/** A file the silent render read from its public directory and the stored object it was fetched from, so its spec can be rendered again. */
export const AnimationPublicFile = z.object({
  /** As the spec names it: a relative path inside the public directory (never a URL). */
  path: RenderAsset.refine((p) => !/^https?:\/\//i.test(p), { message: 'a path inside the public directory, not a URL' }),
  /** The storage key it was fetched from. */
  storageKey: z.string().min(1),
});
export type AnimationPublicFile = z.infer<typeof AnimationPublicFile>;

/**
 * How a render is built (anthology design §6.5): a FILM stands alone (a title card, burned-in captions); an anthology
 * episode's story is an EPISODE_MEMBER segment (no title card, its first shot fades in from black, no burned-in
 * captions: the episode's captions are sidecar files).
 */
export const ANIMATION_RENDER_VARIANTS = ['FILM', 'EPISODE_MEMBER'] as const;
export type AnimationRenderVariant = (typeof ANIMATION_RENDER_VARIANTS)[number];

/**
 * The render's checks for a channel's staging rules (SW-031: modules/animation stage/staging.ts), by name. `cast`
 * (PILOT-FIX-6, KI-649): no actor of a shot was dropped because its character is neither in the cast library nor a
 * checked request (the shot would lose that person). `captions` (KI-739, where the channel's look burns captions):
 * no prop, face or hands under the captions' band. Each added last: a report written before it never names it.
 */
export const ANIMATION_STAGING_CHECKS = ['people', 'no-pops', 'props-grounded', 'cast', 'captions', 'apart'] as const;
export type AnimationStagingCheck = (typeof ANIMATION_STAGING_CHECKS)[number];

/**
 * What still breaks a channel's staging rule in the scenes as rendered, after the render's own re-staging (one entry
 * per shot and rule broken; the check of that name fails): what the Judge names to the owner (KI-353).
 */
export const AnimationStagingReport = z.object({
  problems: z.array(z.object({ check: z.enum(ANIMATION_STAGING_CHECKS), sceneId: z.string(), shotKey: z.string(), reason: z.string() })),
});
export type AnimationStagingReport = z.infer<typeof AnimationStagingReport>;

/**
 * What a finding of the finished file's scan is (FILECHECK-1, KI-897): a flash or a blank frame (the per-frame rules),
 * or one of the detectors' own (black, frozen picture, silence, loudness, true peak, no sound at all).
 */
export const FILE_SCAN_KINDS = ['flash', 'blank', 'black', 'black-total', 'freeze', 'silence', 'loudness', 'true-peak', 'audio'] as const;
export type FileScanKind = (typeof FILE_SCAN_KINDS)[number];

/** The most findings a file scan's report lists (the rest are counted in `dropped`), and a finding's longest detail. */
export const FILE_SCAN_LIMITS = { findings: 200, detail: 300 } as const;

/** One thing the scan found in the finished file, named by the shot on screen there. */
export const FileScanFinding = z.object({
  kind: z.enum(FILE_SCAN_KINDS),
  severity: z.enum(['blocking', 'warning']),
  /** The scene on top where it starts (a detector's run: at its midpoint); absent for a whole-file finding. */
  sceneId: z.string().optional(),
  shotKey: z.string().nullable().optional(),
  /** flash and blank: the first frame of the run, and how many frames it lasts. */
  fromFrame: z.number().int().min(0).optional(),
  frames: z.number().int().min(1).optional(),
  atMs: z.number().int().min(0).optional(),
  endMs: z.number().int().min(0).optional(),
  /** flash and blank: at its shot's first frames, its last, or neither. */
  where: z.enum(['start', 'end', 'inside']).optional(),
  /** The render chunk holding it (its index among the spec's chunks): what rendering it again would redo. */
  chunk: z.number().int().min(0).optional(),
  measured: z.number(),
  threshold: z.number(),
  /** blank: the flat colour (#rrggbb). */
  colour: z.string().regex(/^#[0-9a-f]{6}$/).optional(),
  detail: z.string().max(FILE_SCAN_LIMITS.detail),
});
export type FileScanFinding = z.infer<typeof FileScanFinding>;

/**
 * The finished file decoded once and checked (FILECHECK-1, KI-897). `ran` false: the scan could not run or finish
 * (`reason`), which never fails or changes a render. `frames` against `expectedFrames` (the spec's): more than one
 * apart, the findings may name the wrong shots and are kept but not counted. `tally`: every finding by kind, those
 * past the list's cap included (how many, over how many frames for a flash or a blank, in how many shots).
 */
export const FileScanReport = z.object({
  ran: z.boolean(),
  reason: z.string().max(FILE_SCAN_LIMITS.detail).optional(),
  frames: z.number().int().min(0).optional(),
  expectedFrames: z.number().int().min(0).optional(),
  /** How long the scan took. */
  ms: z.number().int().min(0).optional(),
  /** The per-frame rules' numbers the findings were made with. */
  thresholds: z.record(z.string(), z.unknown()).optional(),
  /** The file's own loudness (null: no sound stream); a true peak of null is digital silence. */
  loudness: z.object({ integratedLufs: z.number(), truePeakDb: z.number().nullable() }).nullable().optional(),
  findings: z.array(FileScanFinding).max(FILE_SCAN_LIMITS.findings).optional(),
  tally: z.record(z.string(), z.object({ findings: z.number().int().min(0), frames: z.number().int().min(0), shots: z.number().int().min(0) })).optional(),
  dropped: z.number().int().min(0).optional(),
});
export type FileScanReport = z.infer<typeof FileScanReport>;

/** Everything a person needs to judge a render before watching it (and the automatic checks' verdicts). */
export const AnimationRenderReport = z.object({
  width: z.number().int(),
  height: z.number().int(),
  durationMs: z.number().int().min(0),
  scenes: z.object({
    total: z.number().int().min(0),
    byTemplate: z.record(z.string(), z.number().int().min(0)),
    bySource: z.record(z.string(), z.number().int().min(0)),
    list: z.array(AnimationSceneReport),
  }),
  /** Shots staged by the deterministic simple staging instead of the choreography, and why. */
  fallbacks: z.array(z.object({ shotKey: z.string(), reasons: z.array(z.string()) })),
  newCast: z.array(z.object({ kind: z.enum(ANIMATION_CAST_KINDS), key: z.string(), costUsd: z.number().nullable() })),
  /** Library items the render needed but could not get (refused or over the ceiling): their elements were left out. */
  missingCast: z.array(z.object({ kind: z.enum(ANIMATION_CAST_KINDS), key: z.string(), reason: z.string() })),
  music: z.object({
    /** No eligible track for the channel's tones: the render is narration only (flagged, never silently unlicensed). */
    narrationOnly: z.boolean(),
    coverage: z.number().min(0).max(1),
    cues: z.array(z.object({ trackId: z.string(), title: z.string(), startMs: z.number(), endMs: z.number(), role: z.string(), tone: z.string(), reason: z.string() })),
    attributions: z.array(z.string()),
    notes: z.array(z.string()),
  }),
  /** The mixer's measured music-to-voice report (null without music). */
  levels: z.unknown().nullable(),
  loudness: z.object({ integratedLufs: z.number(), truePeakDb: z.number() }).nullable(),
  stillCheck: z.object({
    maxStaticHoldMs: z.number().int(),
    ok: z.boolean(),
    scenes: z.array(z.object({ id: z.string(), longestStillMs: z.number().int(), ok: z.boolean(), fixed: z.boolean() })),
  }),
  probe: z.unknown().nullable(),
  /** The finished file's decoded scan (FILECHECK-1, KI-897). Absent on every report made before it. */
  fileScan: FileScanReport.optional(),
  checks: z.array(AnimationCheck),
  checksPassed: z.boolean(),
  render: z.object({ frames: z.number().int(), framesPerSecond: z.number(), renderMs: z.number().int(), bundleMs: z.number().int() }).nullable(),
  costs: z.object({ estimateUsd: z.number().nullable(), ceilingUsd: z.number(), spentUsd: z.number(), aiUsd: z.number(), imagesUsd: z.number() }),
  stepsMs: z.record(z.string(), z.number().int()),
  /** Revision 2 (absent on older reports). */
  castPlan: CastPlanReport.optional(),
  castQa: z.array(CastQaReport).optional(),
  /**
   * FIX-AT-SOURCE (SW-049): the approved people this render checked again under the current re-check before any scene
   * used them. `failed`: what each was found with (drawn again in this render; one no redraw passed was left out, see
   * missingCast); `unchecked`: pictures the check could not be made for (used as approved). `sex` (SEX-1, KI-842): the
   * reused people whose base drawing was asked whether it shows the man or the woman the plan makes them, and those
   * it did not (`wrong`: drawn again from the plan's words); absent where none was asked. Absent where the channel's
   * figures get no figure checks, and on every report made before it.
   */
  castRecheck: z
    .object({
      version: z.string(),
      checked: z.number().int().min(0),
      failed: z.array(z.object({ kind: z.enum(ANIMATION_CAST_KINDS), key: z.string(), reasons: z.array(z.string()) })),
      unchecked: z.number().int().min(0),
      costUsd: z.number().min(0),
      sex: z.object({ asked: z.number().int().min(0), wrong: z.array(z.string()) }).optional(),
    })
    .optional(),
  castReview: CastReviewReport.optional(),
  look: LookReviewReport.optional(),
  /**
   * DIRECT-REVIEW (SW-133, KI-874): the director's reading of the first staging, before anything was drawn. `scores`:
   * each scene read (1 to 10, with its notes under the bar); `sentBack`: the scenes staged again with the notes (at most
   * a share of the staged scenes, the lowest first); `restaged`: those the re-staging answered (the rest kept their first
   * staging). Absent where the review is off (ANIMATION_DIRECTOR_REVIEW), and on every report made before it.
   */
  director: z
    .object({
      bar: z.number(),
      // `kept` (STAGEKEEP-1, KI-896): the read is the one a kept scene came with, made by an earlier render (not read
      // again).
      scores: z.array(z.object({ shotKey: z.string(), score: z.number(), issues: z.array(z.string()), kept: z.boolean().optional() })),
      sentBack: z.array(z.string()),
      restaged: z.array(z.string()),
      notes: z.array(z.string()),
    })
    .optional(),
  /** Where each storyboard section starts in the video (YouTube chapters), with the first words heard there. */
  chapters: z.array(z.object({ sectionKey: z.string(), startMs: z.number().int().min(0), firstWords: z.string() })).optional(),
  /** The channel guide version the render was made with (absent on reports made before projects were pinned to one). */
  guide: ChannelGuideRef.optional(),
  /** EPISODE_MEMBER on an anthology episode's story; absent on a film's report (made as before). */
  variant: z.enum(ANIMATION_RENDER_VARIANTS).optional(),
  /** A member segment's narration clock → its video (ms): where the narration's 0 falls in the render. Absent on a film's report. */
  narrationOffsetMs: z.number().int().optional(),
  /** The narrator on screen (SW-024). Absent where the channel has none, and on every report made before it. */
  presenter: AnimationPresenterReport.optional(),
  /**
   * Every stored file the silent render read from its public directory (sprites, sets, sourced images, the narrator's
   * vectors), so the spec can be rendered again: an episode re-renders a member's clip ranges without the narrator.
   * Written where the render has a narrator; absent elsewhere, and on every report made before it.
   */
  publicFiles: z.array(AnimationPublicFile).optional(),
  /**
   * The shots that still break the channel's staging rules (KI-353). Written where the channel has staging rules
   * (empty when none is broken); absent elsewhere, and on every report made before it.
   */
  staging: AnimationStagingReport.optional(),
  /**
   * STAGEKEEP-1 (KI-896): what the render took of the story's kept staging, and what it kept for the next. `mode`
   * 'report': nothing was taken (every shot staged by the choreographer as before) and `wouldKeep` of `of` staged shots
   * would have been; 'on': `kept` of them were staged by their kept answer with no model call. `from`: the render the
   * kept staging was of; `why`: what kept the whole of it from being taken; `fresh`: each shot staged again and why
   * (F14); `notes`: what happened to single shots on the way; `written` / `notWritten` / `saved`: the shots kept for
   * the story's next render, those that were not and why, and whether the file was stored. Absent where the switch is
   * off (but on a job carried on with a take it had saved), on a sample, with a MOCK provider, and on every report
   * made before it.
   */
  stagingKept: z
    .object({
      mode: z.enum(['report', 'on']),
      of: z.number().int().min(0),
      wouldKeep: z.number().int().min(0).optional(),
      kept: z.number().int().min(0).optional(),
      from: z.string().nullable(),
      why: z.array(z.string()),
      fresh: z.array(z.object({ shotKey: z.string(), why: z.string() })),
      notes: z.array(z.string()),
      written: z.number().int().min(0),
      notWritten: z.array(z.object({ shotKey: z.string(), why: z.string() })),
      saved: z.boolean(),
    })
    .optional(),
});
export type AnimationRenderReport = z.infer<typeof AnimationRenderReport>;

// ── Views ────────────────────────────────────────────────────────────────────

/** What a render of a version would cost, before it is confirmed. */
export interface AnimationEstimateView {
  storyboardId: string;
  version: number;
  status: string;
  shots: number;
  /** Shots staged as cartoon scenes (the choreographer's work) vs mapped to map/chart/timeline/motion. */
  stageShots: number;
  mappedShots: number;
  sections: number;
  aiCalls: number;
  aiUsd: number | null;
  /** Library items the render is expected to generate (an upper estimate: the choreographer may need fewer). */
  newImages: number;
  imageUsdEach: number | null;
  imagesUsd: number | null;
  totalUsd: number | null;
  /**
   * Approved library pictures drawn with another image model than the channel's now, which the render draws again
   * (MODEL-2, SW-050, KI-680): counted in newImages. Absent from an older server's estimate.
   */
  modelRedraws?: number;
  /** The drawings the owner asked for again (KI-966), counted in newImages. Absent: none, or an older server's estimate. */
  askedRedraws?: number;
  /** The server's ceiling per render (ANIMATION_MAX_COST_USD). */
  ceilingUsd: number;
  channel: { id: string; slug: string; name: string } | null;
  eligibleTracks: number;
  /** Why a render would be refused now (null: it can start). */
  blocked: string | null;
  mock: { ai: boolean; image: boolean; storage: boolean };
  /**
   * What the channel's last finished render like this one really cost (NS-4): one that drew about as many new pictures
   * (from half to twice as many). The estimate counts each new picture once; a render draws again the ones that fail
   * their check, so a story's first render has cost about twice its estimate. Shown beside the estimate; no check
   * reads it. Null where there is none yet; absent from an older server's estimate.
   */
  lastLike?: { estimateUsd: number; spentUsd: number; limitUsd: number; newImages: number; finishedAt: string } | null;
  /**
   * The look the render will pick for this story (NS-2), said before it is paid for: `period` is the story's time and
   * place as the render reads it from its people and places (else its topic); `modern` whether it is drawn with the
   * channel's modern figure and place or with its usual ones; `unsure` why that reading may be wrong, in plain words
   * (null: the time is plainly said, or the owner chose). A wrong pick costs the whole render. `chosen` is the owner's
   * own choice (null: none, the story decides); `choosable` whether they can still make one: the channel has both looks
   * and nothing of the story is drawn yet. Absent from an older server's estimate.
   */
  look?: { period: string; modern: boolean; unsure: string | null; chosen?: StoryLookChoice | null; choosable?: boolean };
}

export interface AnimationRenderView {
  id: string;
  projectId: string;
  storyboardId: string;
  storyboardVersion: number;
  voiceAssemblyId: string | null;
  status: AnimationRenderStatus;
  jobId: string | null;
  assetId: string | null;
  /** Same-origin media route of the MP4 (Range requests). */
  videoUrl: string | null;
  estimateUsd: number | null;
  maxCostUsd: number;
  costUsd: number | null;
  error: string | null;
  checksPassed: boolean | null;
  report: AnimationRenderReport | null;
  createdBy: string | null;
  createdAt: string;
  finishedAt: string | null;
}

/** How many of a project's renders its list carries: the newest ones (GET /api/projects/:id/animation/renders). */
export const ANIMATION_RENDER_LIST_LIMIT = 30;

/**
 * A render as the project's list carries it: every field of the render but its report, of which the list shows the
 * video's length alone (`durationMs`; null: no report yet, or none that can be read). A report is the size of the
 * whole film's scene list, so it is read with the one render that is shown (GET /api/animation/renders/:id), never
 * with every render of the project.
 */
export type AnimationRenderSummaryView = Omit<AnimationRenderView, 'report'> & { durationMs: number | null };
