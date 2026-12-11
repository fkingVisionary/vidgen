import { z } from 'zod';

/**
 * The parts of the render spec that the narrator (narrator.ts) builds on too:
 * the limits, an asset path, a time in ms, the shape of an issue, and the
 * presenter's faces, poses, mouth levels, vector set and beats. A leaf: it
 * imports neither render-spec.ts nor narrator.ts, so those two never import
 * each other in a cycle (render-spec.ts imports narrator.ts). render-spec.ts
 * re-exports every name here but Ms, so code imports them from there, or from
 * the core index, as before.
 */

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
    /** How far below its picture a set's plain foot may be carried down (StageSet.foot), a share of the frame's height. */
    maxFoot: 0.2,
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

/** An http(s) URL, or a relative path inside the render's public directory (no "..", no leading "/"). */
export const RenderAsset = z
  .string()
  .min(1)
  .max(2000)
  .refine((s) => /^https?:\/\/\S+$/.test(s) || (!/^[/\\]/.test(s) && !/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.split(/[/\\]/).includes('..')), {
    message: 'an http(s) URL or a relative path inside the public directory',
  });
export type RenderAsset = z.infer<typeof RenderAsset>;

/** A time on a spec's timeline (ms). */
export const Ms = z.number().int().min(0).max(RENDER_LIMITS.maxDurationMs);

/** A problem in a stage's choreography, its path relative to the params. */
export interface StageIssue {
  path: (string | number)[];
  message: string;
}

// ── The presenter's parts (see render-spec.ts: presenter and clip) ─────────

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
