import { RENDER_LIMITS, TRANSITION_MS, type NarratorBox, type NarratorSpan } from '@docengine/core';
import { PAYOFF_SHARE } from '@docengine/script';
import { frameAt, frameMs, secs } from './tools.ts';

/**
 * The cold open's footage (design §7.8), pure and deterministic: for each
 * scene of the cold open (a block, or short blocks folded into the one
 * before), the shot of a story's approved storyboard that best shows what
 * the presenter says, and the range of the story's member render to cut.
 *
 * 1. Pick a shot: the scene's claim keys ("S2:C014") name stories and their
 *    claims; of those stories' shots linked to the claims (shot_claims), and
 *    never one in a story's last 20% (the spoiler rule), the one with the
 *    greatest claim overlap, then the longest (a shot an earlier scene took
 *    only when nothing else fits).
 * 2. Time it: from the shot's start on the render's clock, as long as the
 *    scene; a shot shorter than the scene runs on into the next shots, and a
 *    range that would reach the spoiler line (or the render's fade out) is
 *    moved back to end before it. Nothing is cut from the render's own fade
 *    in or fade out (TRANSITION_MS).
 * 3. A scene with no linkable shot (no story claim, no shot linked to its
 *    claims, or no room before the spoiler line) is the presenter on the
 *    studio backdrop.
 *
 * The member render has no burned-in captions and its sound is never used,
 * so a clip shows neither the story's caption words nor its narration.
 *
 * A story rendered with the narrator on screen (SW-024) carries him in its
 * corner, his mouth moving with the story's narration. A range that meets
 * one of his windows is never cut from the render's file: it is rendered
 * again from the render's stored spec without him (clipSourceOf), so the
 * cold open never shows two narrators, nor one mouthing words nobody hears.
 */

/** A story's last share of narration whose shots a cold open never shows: its payoff (the frame writer's rule). */
export const SPOILER_SHARE = PAYOFF_SHARE;

/** No frame of a member render's fade in or fade out is used in a clip. */
export const CLIP_EDGE_MS = TRANSITION_MS;

/** A shot of a story's storyboard as the selection reads it. */
export interface ColdOpenShot {
  shotKey: string;
  /** Its scene's range in the story's member render (ms on the render's clock). */
  startMs: number;
  endMs: number;
  /** The story's own claim keys ("C014") the shot is linked to. */
  claimKeys: readonly string[];
  /** In the story's last 20% (spoilerShotKeys): never shown before the story plays. */
  spoiler: boolean;
}

/** A story whose render the cold open may cut from. */
export interface ColdOpenStory {
  /** Its segment key ("S2"): the prefix of the claim keys the frame cites. */
  key: string;
  title: string;
  renderId: string;
  /** The render's length (ms). */
  durationMs: number;
  shots: readonly ColdOpenShot[];
}

/** A scene of the cold open the selection fills. */
export interface ColdOpenScene {
  /** Its first block's key (the key buildColdOpenSpec looks its clip up by). */
  key: string;
  blockKeys: readonly string[];
  /** Its blocks' claims as the frame cites them ("S2:C014"). */
  claimKeys: readonly string[];
  /** How long the scene lasts (ms): the clip covers it. */
  durationMs: number;
}

export interface ColdOpenClipChoice {
  sceneKey: string;
  storyKey: string;
  storyTitle: string;
  renderId: string;
  shotKey: string;
  /** The range cut from the render (ms on its clock, on frame boundaries). */
  inMs: number;
  outMs: number;
  /** How many of the scene's claims the shot is linked to. */
  overlap: number;
  /** The range runs past the shot (into the next shots), or was moved back before the spoiler line. */
  padded: boolean;
}

export interface ColdOpenFallback {
  sceneKey: string;
  reason: string;
}

export interface ColdOpenSelection {
  clips: ColdOpenClipChoice[];
  /** Scenes that are the presenter on the studio backdrop, and why. */
  fallbacks: ColdOpenFallback[];
}

/** A frame claim key ("S2:C014") as its story and the story's own claim key; null when it names no story. */
export function parseFrameClaimKey(key: string): { story: string; claim: string } | null {
  const m = /^\s*(S[1-9]\d?)\s*:\s*(\S+)\s*$/.exec(key);
  return m ? { story: m[1]!, claim: m[2]! } : null;
}

/**
 * The shots in a story's last 20%, by key: those whose narration range (the
 * storyboard's, on the narration clock) ends after 80% of the narration. A
 * shot that only reaches into the payoff is a spoiler too.
 */
export function spoilerShotKeys(shots: readonly { shotKey: string; endMs: number }[], narrationMs: number): Set<string> {
  const cutoff = narrationMs * (1 - SPOILER_SHARE);
  return new Set(shots.filter((s) => s.endMs > cutoff).map((s) => s.shotKey));
}

/** Where a story's footage stops being usable: the first spoiler shot's start, else the render's fade out. */
export function spoilerLineMs(story: Pick<ColdOpenStory, 'durationMs' | 'shots'>): number {
  const end = story.durationMs - CLIP_EDGE_MS;
  const spoilers = story.shots.filter((s) => s.spoiler).map((s) => s.startMs);
  return Math.min(end, ...spoilers);
}

/** A time snapped to the nearest frame boundary at or after it (whole ms). */
const ceilFrame = (ms: number) => Math.round(frameMs(Math.ceil((ms * RENDER_LIMITS.fps) / 1000 - 1e-6)));
/** A time snapped to the nearest frame boundary at or before it (whole ms). */
const floorFrame = (ms: number) => Math.round(frameMs(Math.floor((ms * RENDER_LIMITS.fps) / 1000 + 1e-6)));

/**
 * The range to cut for a scene of `needMs` from a shot: from the shot's start
 * (never inside the render's fade in), moved back so it ends at the spoiler
 * line at the latest; null when the story has less than `needMs` of usable
 * footage before that line. Frame-aligned: the clip is as long as the scene,
 * rounded up to a whole frame.
 */
export function clipWindow(shot: Pick<ColdOpenShot, 'startMs' | 'endMs'>, needMs: number, story: Pick<ColdOpenStory, 'durationMs' | 'shots'>): { inMs: number; outMs: number; padded: boolean } | null {
  const need = ceilFrame(needMs);
  const lo = ceilFrame(CLIP_EDGE_MS);
  const hi = floorFrame(spoilerLineMs(story));
  if (hi - lo < need) return null;
  let inMs = Math.max(lo, ceilFrame(shot.startMs));
  if (inMs + need > hi) inMs = floorFrame(hi - need);
  const outMs = inMs + need;
  return { inMs, outMs, padded: inMs < shot.startMs || outMs > shot.endMs };
}

/**
 * The cold open's scenes for the selection: each span of coldOpenSceneSpans
 * (keyed by its first block) with its blocks' claims and its length.
 */
export function coldOpenScenesOf(spans: readonly { blockKeys: readonly string[]; startMs: number; endMs: number }[], claimsOf: (blockKey: string) => readonly string[]): ColdOpenScene[] {
  return spans
    .filter((s) => s.blockKeys.length > 0)
    .map((s) => ({ key: s.blockKeys[0]!, blockKeys: [...s.blockKeys], claimKeys: [...new Set(s.blockKeys.flatMap((k) => claimsOf(k)))], durationMs: s.endMs - s.startMs }));
}

/** The cold open's clips: one shot per scene that has one (see the module's comment), deterministic for the same inputs. */
export function selectColdOpenClips(scenes: readonly ColdOpenScene[], stories: readonly ColdOpenStory[]): ColdOpenSelection {
  const order = new Map(stories.map((s, i) => [s.key, i] as const));
  const byKey = new Map(stories.map((s) => [s.key, s] as const));
  const used = new Set<string>();
  const clips: ColdOpenClipChoice[] = [];
  const fallbacks: ColdOpenFallback[] = [];
  for (const scene of scenes) {
    const wanted = new Map<string, Set<string>>();
    for (const k of scene.claimKeys) {
      const p = parseFrameClaimKey(k);
      if (!p) continue;
      if (!wanted.has(p.story)) wanted.set(p.story, new Set());
      wanted.get(p.story)!.add(p.claim);
    }
    if (!wanted.size) {
      fallbacks.push({ sceneKey: scene.key, reason: 'it cites no story claim' });
      continue;
    }
    const candidates: { story: ColdOpenStory; shot: ColdOpenShot; overlap: number; window: { inMs: number; outMs: number; padded: boolean } }[] = [];
    const why: string[] = [];
    for (const [storyKey, claims] of wanted) {
      const story = byKey.get(storyKey);
      if (!story) {
        why.push(`${storyKey} has no render`);
        continue;
      }
      const linked = story.shots.filter((s) => s.claimKeys.some((c) => claims.has(c)));
      if (!linked.length) {
        why.push(`no shot of ${storyKey} is linked to ${[...claims].join(', ')}`);
        continue;
      }
      const early = linked.filter((s) => !s.spoiler);
      if (!early.length) {
        why.push(`every shot of ${storyKey} linked to its claims is in its last ${Math.round(SPOILER_SHARE * 100)}%`);
        continue;
      }
      let fits = 0;
      for (const shot of early) {
        const window = clipWindow(shot, scene.durationMs, story);
        if (!window) continue;
        fits++;
        candidates.push({ story, shot, overlap: shot.claimKeys.filter((c) => claims.has(c)).length, window });
      }
      if (!fits) why.push(`${storyKey} has less than ${(scene.durationMs / 1000).toFixed(1)} s of footage before its last ${Math.round(SPOILER_SHARE * 100)}%`);
    }
    const id = (c: (typeof candidates)[number]) => `${c.story.key}/${c.shot.shotKey}`;
    const fresh = candidates.filter((c) => !used.has(id(c)));
    const pool = fresh.length ? fresh : candidates;
    pool.sort(
      (a, b) =>
        b.overlap - a.overlap ||
        b.shot.endMs - b.shot.startMs - (a.shot.endMs - a.shot.startMs) ||
        order.get(a.story.key)! - order.get(b.story.key)! ||
        a.shot.startMs - b.shot.startMs ||
        a.shot.shotKey.localeCompare(b.shot.shotKey),
    );
    const best = pool[0];
    if (!best) {
      fallbacks.push({ sceneKey: scene.key, reason: why.join('; ') || 'no linkable shot' });
      continue;
    }
    used.add(id(best));
    clips.push({ sceneKey: scene.key, storyKey: best.story.key, storyTitle: best.story.title, renderId: best.story.renderId, shotKey: best.shot.shotKey, inMs: best.window.inMs, outMs: best.window.outMs, overlap: best.overlap, padded: best.window.padded });
  }
  return { clips, fallbacks };
}

/** How a clip is made from its story's render: cut from the render's file by ffmpeg, or rendered again from its spec without the narrator. */
export type ClipSource = { kind: 'cut' } | { kind: 'clean'; frameRange: [number, number] };

/**
 * How a clip is made: 'clean' when its range meets one of the narrator's windows in its story's render (the render's
 * frames a..b on its own clock, both included, are rendered again from its spec without him); 'cut' otherwise, as
 * before (a render without the narrator, or a range where he is away).
 */
export function clipSourceOf(c: Pick<ColdOpenClipChoice, 'inMs' | 'outMs'>, narrator: { windows: readonly NarratorSpan[] } | null, fps: number = RENDER_LIMITS.fps): ClipSource {
  if (!narrator?.windows.some((w) => w.fromMs < c.outMs && w.toMs > c.inMs)) return { kind: 'cut' };
  const a = frameAt(c.inMs, fps);
  const b = Math.max(a, frameAt(c.outMs, fps) - 1);
  return { kind: 'clean', frameRange: [a, b] };
}

/** A clip's identity: a re-run that wants the same range of the same render reuses the stored clip. A clip rendered again without the narrator is its own. */
export const clipKeyOf = (c: Pick<ColdOpenClipChoice, 'renderId' | 'inMs' | 'outMs'>, source: ClipSource = { kind: 'cut' }) => `${c.renderId}:${c.inMs}-${c.outMs}${source.kind === 'clean' ? ':clean' : ''}`;
/** Its file name in the render's public directory (FRAME_PUBLIC.clip). */
export const clipNameOf = (c: Pick<ColdOpenClipChoice, 'renderId' | 'inMs' | 'outMs'>, source: ClipSource = { kind: 'cut' }) => `${c.renderId}-${c.inMs}-${c.outMs}${source.kind === 'clean' ? '-clean' : ''}`;

/**
 * ffmpeg arguments printing each frame's mean luma inside a box of the frame (fractions of its width and height) to
 * stdout, as the signalstats filter reads it (YAVG: the Y plane on its own range). parseCornerLuma reads the output.
 */
export const cornerLumaArgs = (input: string, box: NarratorBox) => {
  const n = (x: number) => Math.min(1, Math.max(0, x)).toFixed(4);
  const crop = `crop=w=iw*${n(box.x1 - box.x0)}:h=ih*${n(box.y1 - box.y0)}:x=iw*${n(box.x0)}:y=ih*${n(box.y0)}`;
  return ['-hide_banner', '-v', 'error', '-i', input, '-an', '-vf', `${crop},signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-`, '-f', 'null', '-'];
};

/**
 * The mean luma (Rec. 709, 0..255) over every frame cornerLumaArgs printed, its video range (16–235, as the renderer
 * and the clip cut encode) stretched to the full range the narrator's halo rule reads; null when no frame was read.
 */
export function parseCornerLuma(stdout: string): number | null {
  const values = [...stdout.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)].map((m) => Number(m[1]));
  if (!values.length) return null;
  const y = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.min(255, Math.max(0, ((y - 16) * 255) / 219));
}

/**
 * The clip cut from a member render, frame-accurate: video only, re-encoded
 * (x264 CRF 18, yuv420p, 30 fps CFR), from inMs for outMs − inMs.
 */
export const clipExtractArgs = (input: string, out: string, inMs: number, outMs: number) => [
  '-hide_banner',
  '-v',
  'error',
  '-y',
  '-ss',
  secs(inMs),
  '-i',
  input,
  '-t',
  secs(outMs - inMs),
  '-map',
  '0:v:0',
  '-an',
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-crf',
  '18',
  '-pix_fmt',
  'yuv420p',
  '-r',
  String(RENDER_LIMITS.fps),
  '-fps_mode',
  'cfr',
  '-fflags',
  '+bitexact',
  out,
];

/** A transition's backdrop: one frame of a render at `atMs` (the next story's first shot's midpoint), as a PNG. */
export const stillArgs = (input: string, out: string, atMs: number) => ['-hide_banner', '-v', 'error', '-y', '-ss', secs(atMs), '-i', input, '-frames:v', '1', '-fflags', '+bitexact', out];

/** The midpoint of a render's first shot (its first scene), on a frame: where a transition's backdrop still is taken. */
export const firstShotMidMs = (scenes: readonly { startMs: number; endMs: number; shotKey?: string | null }[]): number => {
  const first = scenes.find((s) => s.shotKey) ?? scenes[0];
  if (!first) return 0;
  return Math.round(frameMs(frameAt((first.startMs + first.endMs) / 2)));
};
