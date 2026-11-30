import { z } from 'zod';
import { RENDER_TEMPLATES } from './render-spec.ts';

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
  checks: z.array(AnimationCheck),
  checksPassed: z.boolean(),
  render: z.object({ frames: z.number().int(), framesPerSecond: z.number(), renderMs: z.number().int(), bundleMs: z.number().int() }).nullable(),
  costs: z.object({ estimateUsd: z.number().nullable(), ceilingUsd: z.number(), spentUsd: z.number(), aiUsd: z.number(), imagesUsd: z.number() }),
  stepsMs: z.record(z.string(), z.number().int()),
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
  /** The server's ceiling per render (ANIMATION_MAX_COST_USD). */
  ceilingUsd: number;
  channel: { id: string; slug: string; name: string } | null;
  eligibleTracks: number;
  /** Why a render would be refused now (null: it can start). */
  blocked: string | null;
  mock: { ai: boolean; image: boolean; storage: boolean };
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
