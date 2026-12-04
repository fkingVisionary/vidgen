import {
  CONNECTIVE_BOUNDARY,
  PRESENTER_EXPRESSIONS,
  PRESENTER_PLACEMENTS,
  PRESENTER_POSES,
  RENDER_LIMITS,
  RENDER_SPEC_VERSION,
  RenderSpec,
  TRANSITION_MS,
  encodeMouthLevels,
  presenterMascotFilesIn,
  type PresenterBeat,
  type PresenterExpression,
  type PresenterPlacement,
  type PresenterPose,
  type RenderPresenterParams,
  type RenderScene,
  type RenderStylePack,
} from '@docengine/core';
import { shiftTimings, timedMouthLevels, type LoudnessEnvelope, type MouthTimings } from '@docengine/render';
import { frameAt, frameMs } from './tools.ts';

/**
 * The render specs of an anthology episode's connective segments (design
 * §7.6–§7.8), pure: the presenter on a backdrop for the introduction, each
 * transition and the conclusion, and the cold open's story clips under the
 * presenter's voice with its closing logo sting. Each spec fades in from
 * black and dips to black on its own (CONNECTIVE_BOUNDARY, §7.7), so the
 * segments join by stream copy. Nothing is burned in as captions.
 *
 * The presenter's mouth (SW-014) is a temporary talking state over the
 * approved art: timedMouthLevels over the segment narration's loudness, one
 * block per frame, with the part's word timings moved from the frame
 * narration's clock to the scene's own (shiftTimings). Between words the
 * mouth is closed (the short flat line); where the narration is silent it is
 * at rest, and the face is its approved file exactly.
 */

/** Bumped whenever the builders change what a connective segment looks like: an input of every segment's hash. */
export const FRAME_RENDER_VERSION = 'episode-frame.1';

/** Where a connective segment's files sit in the render's public directory. */
export const FRAME_PUBLIC = {
  /** The mascot's vector set, laid out as the brand folder lays it out (presenterMascotFilesIn). */
  mascotDir: 'mascot',
  /** The outlined wordmark the logo sting shows. */
  logo: 'logo/sting.svg',
  /** The segment's narration on its own clock (the spec's audio; the mix reads it). */
  narration: (segmentKey: string) => `narration/${segmentKey}.wav`,
  backdrop: (setKey: string) => `backdrops/${setKey}.png`,
  still: (segmentKey: string) => `stills/${segmentKey}.png`,
  clip: (name: string) => `clips/${name}.mp4`,
} as const;

/** A connective segment's timing (ms). */
export const CONNECTIVE_TIMING = {
  /** The narration starts after the boundary's 200 ms fade in from black, and a breath. */
  leadMs: 400,
  /** After the last word: a beat, then the boundary's 267 ms dip to black. */
  tailMs: 700,
  /** The introduction and each transition end on the music sting: a longer tail. */
  stingTailMs: 1500,
  /** The cold open's closing presenter beat with the logo sting (§7.8). */
  closerMs: 1500,
  /** A lower third slides in this long after the narration starts... */
  lowerThirdInMs: 600,
  /** ...and stays this long (never under RENDER_LIMITS.presenter.minLowerThirdMs). */
  lowerThirdHoldMs: 4500,
} as const;

/** How dark and soft a transition's backdrop is: a still of the next story's first shot (§7.6). */
export const TRANSITION_BACKDROP = { darken: 0.4, blurPx: 8 } as const;
/** A cold-open clip's vignette (0..1). */
export const CLIP_VIGNETTE = 0.35;

/** The channel library sets the presenter stands in (made once per channel through the cast-set pipeline, §7.6). */
export const PRESENTER_SETS = {
  studio: {
    key: 'presenter-studio',
    name: "The presenter's studio",
    description:
      "A cosy illustrated presenter's studio for a curiosity history channel: a warm desk area with shelves of old books, curios and framed maps, a soft spotlight and a clear open space on the left for the host to stand, no people, no text, no logos.",
  },
  archive: {
    key: 'presenter-archive',
    name: 'The archive',
    description:
      'An illustrated archive room: tall shelves of boxed files and ledgers, a reading table with a lamp, dust in the light, a clear open space on the left for the host to stand, no people, no readable text, no logos.',
  },
  'map-room': {
    key: 'presenter-map-room',
    name: 'The map room',
    description:
      'An illustrated map room: a large world map on the wall, a globe, pinned notes and string between places, warm lamplight, a clear open space on the left for the host to stand, no people, no readable text, no logos.',
  },
} as const;
export type PresenterSetName = keyof typeof PRESENTER_SETS;
export const PRESENTER_SET_NAMES = Object.keys(PRESENTER_SETS) as PresenterSetName[];

export type ConnectiveRole = 'COLD_OPEN' | 'INTRO' | 'TRANSITION' | 'CONCLUSION';

/** The presenter's direction for a block (its script block's visual.presenter). */
export interface PresenterDirection {
  expression: PresenterExpression;
  pose: PresenterPose;
}

/** One block of a part on the frame narration's clock (ms). */
export interface FrameBlockTiming {
  key: string;
  startMs: number;
  endMs: number;
  presenter: PresenterDirection | null;
}

/** A part's narration: its range on the frame narration's clock (its first block's start to its last block's end), its blocks, and its timings. */
export interface PartNarration {
  startMs: number;
  endMs: number;
  blocks: readonly FrameBlockTiming[];
  /** Its words (and characters, when the takes timed them) on the frame narration's clock. */
  timings: MouthTimings;
}

/** A backdrop as the presenter template takes it. */
export interface PresenterBackdrop {
  image: string;
  darken: number;
  blurPx: number;
}

/** What a segment's `fixes` (an EPISODE_FINAL send-back or a Gate 2 rejection) override (§7.9). */
export interface FrameOverrides {
  backdrop?: PresenterSetName;
  darken?: number;
  blurPx?: number;
  expression?: PresenterExpression;
  pose?: PresenterPose;
  placement?: PresenterPlacement;
  /** null: no lower third. */
  lowerThird?: { kicker: string; title: string } | null;
  lowerThirdKicker?: string;
  lowerThirdTitle?: string;
}

/** The directions a visual fix of a connective segment can give, one per line ("key: value"); anything else is recorded but changes nothing. */
export const FRAME_FIX_DIRECTIVES = [
  'backdrop: studio | archive | map-room',
  'darken: 0–0.6',
  'blur: 0–12',
  `expression: ${PRESENTER_EXPRESSIONS.join(' | ')}`,
  `pose: ${PRESENTER_POSES.join(' | ')}`,
  `placement: ${PRESENTER_PLACEMENTS.join(' | ')}`,
  'lower third: <kicker> · <title> | none',
  'lower third kicker: <text>',
  'lower third title: <text>',
] as const;

const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
const pick = <T extends string>(values: readonly T[], raw: string): T | undefined => values.find((v) => norm(v) === norm(raw));

/**
 * A segment's fixes as overrides of its spec. Each fix is one or more
 * `key: value` directions (FRAME_FIX_DIRECTIVES; separated by new lines or
 * semicolons, case and spacing ignored). A fix with no direction the builder
 * knows is returned in `unapplied`: it still changes the segment's hash, so
 * the segment is rendered again, but its picture is the same.
 */
export function parseFrameFixes(fixes: readonly string[]): { overrides: FrameOverrides; unapplied: string[] } {
  const overrides: FrameOverrides = {};
  const unapplied: string[] = [];
  for (const fix of fixes) {
    let applied = false;
    for (const line of fix.split(/[\n;]+/)) {
      const m = /^\s*([A-Za-z][A-Za-z _-]*?)\s*[:=]\s*(.+?)\s*$/.exec(line);
      if (!m) continue;
      const key = norm(m[1]!);
      const value = m[2]!.replace(/^["']|["']$/g, '').trim();
      const n = Number(value);
      if (key === 'backdrop' || key === 'set') {
        const set = pick(PRESENTER_SET_NAMES, value.replace(/^presenter[-_ ]?/i, ''));
        if (set) overrides.backdrop = set;
        applied ||= !!set;
      } else if (key === 'darken' && Number.isFinite(n)) {
        overrides.darken = Math.min(RENDER_LIMITS.presenter.darken.max, Math.max(RENDER_LIMITS.presenter.darken.min, n));
        applied = true;
      } else if ((key === 'blur' || key === 'blurpx') && Number.isFinite(n)) {
        overrides.blurPx = Math.min(RENDER_LIMITS.presenter.blurPx.max, Math.max(RENDER_LIMITS.presenter.blurPx.min, n));
        applied = true;
      } else if (key === 'expression' || key === 'face') {
        const e = pick(PRESENTER_EXPRESSIONS, value);
        if (e) overrides.expression = e;
        applied ||= !!e;
      } else if (key === 'pose') {
        const p = pick(PRESENTER_POSES, value);
        if (p) overrides.pose = p;
        applied ||= !!p;
      } else if (key === 'placement') {
        const p = pick(PRESENTER_PLACEMENTS, value === 'centre' ? 'center' : value);
        if (p) overrides.placement = p;
        applied ||= !!p;
      } else if (key === 'lowerthird') {
        if (/^(none|off|no|remove)$/i.test(value)) overrides.lowerThird = null;
        else {
          const [kicker, ...title] = value.split(/\s*[·|]\s*/);
          overrides.lowerThird = title.length ? { kicker: kicker!.slice(0, 60), title: title.join(' · ').slice(0, 120) } : { kicker: '', title: value.slice(0, 120) };
        }
        applied = true;
      } else if (key === 'lowerthirdkicker') {
        overrides.lowerThirdKicker = value.slice(0, 60);
        applied = true;
      } else if (key === 'lowerthirdtitle') {
        overrides.lowerThirdTitle = value.slice(0, 120);
        applied = true;
      }
    }
    if (!applied) unapplied.push(fix);
  }
  return { overrides, unapplied };
}

/** The set a segment's backdrop comes from (an override wins): the studio for every part but a transition, whose backdrop is a still. */
export const backdropSetOf = (role: ConnectiveRole, overrides: FrameOverrides): PresenterSetName | null => overrides.backdrop ?? (role === 'TRANSITION' ? null : 'studio');

// ── The mouth (SW-014) ───────────────────────────────────────────────────────

/** The envelope from block `fromBlock` on: a scene's own clock when the envelope has one block per frame. */
export function envelopeFrom(envelope: LoudnessEnvelope, fromBlock: number): LoudnessEnvelope {
  const start = Math.max(0, fromBlock);
  const energies = envelope.energies;
  const out = new Float64Array(Math.max(0, energies.length - start));
  for (let i = 0; i < out.length; i++) out[i] = energies[start + i]!;
  return { energies: out, blockMs: envelope.blockMs };
}

/**
 * A presenter scene's mouth levels: the segment narration's loudness from
 * the scene's first frame, and the part's timings moved from the frame
 * narration's clock to the scene's (`offsetMs` takes the frame narration's
 * clock to the segment's; the scene starts `sceneStartMs` into the segment),
 * through timedMouthLevels. One level per frame of the scene.
 */
export function presenterMouthLevels(envelope: LoudnessEnvelope, timings: MouthTimings, offsetMs: number, sceneStartMs: number, frames: number): Uint8Array {
  const first = frameAt(sceneStartMs);
  return timedMouthLevels(envelopeFrom(envelope, first), shiftTimings(timings, offsetMs - frameMs(first)), frames);
}

// ── The track and the lower third ───────────────────────────────────────────

const DEFAULT_DIRECTION: PresenterDirection = { expression: 'default', pose: 'presenting' };

/**
 * The presenter's track for a scene: each block's direction from its start
 * (the first holds from the scene's start), the overrides applied, repeats
 * dropped, every beat inside the scene and strictly after the one before.
 */
export function presenterTrack(blocks: readonly FrameBlockTiming[], toSceneMs: (ms: number) => number, sceneMs: number, overrides: FrameOverrides = {}, fallback: PresenterDirection = DEFAULT_DIRECTION): PresenterBeat[] {
  const beats: PresenterBeat[] = [];
  const sorted = [...blocks].sort((a, b) => a.startMs - b.startMs);
  for (const [i, b] of sorted.entries()) {
    const d = b.presenter ?? beats.at(-1) ?? fallback;
    const beat: PresenterBeat = { fromMs: i === 0 ? 0 : Math.round(toSceneMs(b.startMs)), expression: overrides.expression ?? d.expression, pose: overrides.pose ?? d.pose };
    if (beat.fromMs >= sceneMs) break;
    const last = beats.at(-1);
    if (last && beat.fromMs <= last.fromMs) {
      // Two blocks at one time: the later one's direction.
      beats[beats.length - 1] = { ...beat, fromMs: last.fromMs };
      continue;
    }
    if (last && last.expression === beat.expression && last.pose === beat.pose) continue;
    beats.push(beat);
  }
  if (!beats.length) beats.push({ fromMs: 0, expression: overrides.expression ?? fallback.expression, pose: overrides.pose ?? fallback.pose });
  return beats.slice(0, RENDER_LIMITS.presenter.maxBeats);
}

/** A lower third's span in a scene: from `fromMs` for `holdMs`, ending before the dip to black, at least the minimum on screen; null when the scene is too short. */
export function lowerThirdSpan(fromMs: number, sceneMs: number, holdMs: number = CONNECTIVE_TIMING.lowerThirdHoldMs): { fromMs: number; toMs: number } | null {
  const min = RENDER_LIMITS.presenter.minLowerThirdMs;
  const latest = sceneMs - CONNECTIVE_BOUNDARY.dipOutMs - 200;
  const toMs = Math.min(Math.round(fromMs + holdMs), latest);
  const from = Math.max(0, Math.min(Math.round(fromMs), toMs - min));
  return toMs - from >= min ? { fromMs: from, toMs } : null;
}

/** The lower third a part's role carries (§7.6): the channel and its tagline on the introduction, "STORY n OF N" and the title on a transition. */
export function lowerThirdOf(role: ConnectiveRole, a: { channelName: string; tagline: string | null; theme: string; story?: { index: number; count: number; title: string } }): { kicker: string; title: string } | null {
  if (role === 'INTRO') return { kicker: a.channelName.toUpperCase().slice(0, 60), title: (a.tagline ?? a.theme).slice(0, 120) };
  if (role === 'TRANSITION' && a.story) return { kicker: `STORY ${a.story.index} OF ${a.story.count}`, title: a.story.title.slice(0, 120) };
  return null;
}

/** The lower third with a fix's changes applied (null: none). */
export function lowerThirdWith(base: { kicker: string; title: string } | null, o: FrameOverrides): { kicker: string; title: string } | null {
  let lt = o.lowerThird === undefined ? base : o.lowerThird;
  if (lt && !lt.kicker) lt = { ...lt, kicker: base?.kicker ?? '' };
  if (o.lowerThirdKicker || o.lowerThirdTitle) lt = { kicker: o.lowerThirdKicker ?? lt?.kicker ?? '', title: o.lowerThirdTitle ?? lt?.title ?? '' };
  return lt && lt.kicker.trim() && lt.title.trim() ? { kicker: lt.kicker.trim().slice(0, 60), title: lt.title.trim().slice(0, 120) } : null;
}

// ── The specs ────────────────────────────────────────────────────────────────

/** A connective segment's spec and what the mix needs: its length, the narration's offset (frame narration clock → segment) and its words on the segment's clock. */
export interface ConnectiveSpec {
  spec: RenderSpec;
  durationMs: number;
  /** Frame narration clock → the segment's (ms): the narration slice starts at CONNECTIVE_TIMING.leadMs. */
  offsetMs: number;
  words: { startMs: number; endMs: number }[];
  scenes: { id: string; template: 'presenter' | 'clip'; startMs: number; endMs: number; blockKeys: string[] }[];
}

interface SpecCommon {
  segmentKey: string;
  narration: PartNarration;
  /** The segment narration's loudness, one block per frame, on the segment's clock (the narration placed at leadMs). */
  envelope: LoudnessEnvelope;
  style: RenderStylePack;
  width: number;
  height: number;
  overrides?: FrameOverrides;
}

export interface PresenterSpecInput extends SpecCommon {
  role: 'INTRO' | 'TRANSITION' | 'CONCLUSION';
  backdrop: PresenterBackdrop;
  /** The lower third before any fix (lowerThirdOf). */
  lowerThird: { kicker: string; title: string } | null;
}

const segmentWords = (n: PartNarration, offsetMs: number) => n.timings.words.map((w) => ({ startMs: Math.max(0, Math.round(w.startMs + offsetMs)), endMs: Math.max(0, Math.round(w.endMs + offsetMs)) }));

function specOf(a: SpecCommon, scenes: RenderScene[], durationMs: number): RenderSpec {
  return RenderSpec.parse({
    version: RENDER_SPEC_VERSION,
    fps: RENDER_LIMITS.fps,
    width: a.width,
    height: a.height,
    durationMs,
    transitionMs: TRANSITION_MS,
    style: a.style,
    scenes,
    boundary: CONNECTIVE_BOUNDARY,
    audio: { narration: FRAME_PUBLIC.narration(a.segmentKey) },
  });
}

/** The presenter's params for a scene of `sceneMs` starting `sceneStartMs` into the segment. */
function presenterParams(
  a: SpecCommon,
  o: { backdrop: PresenterBackdrop; blocks: readonly FrameBlockTiming[]; offsetMs: number; sceneStartMs: number; sceneMs: number; lowerThird: { kicker: string; title: string } | null; lowerThirdFromMs: number; sting?: 'logo-in' | 'logo-out'; fallback?: PresenterDirection },
): RenderPresenterParams {
  const overrides = a.overrides ?? {};
  const frames = Math.max(1, frameAt(o.sceneStartMs + o.sceneMs) - frameAt(o.sceneStartMs));
  const levels = presenterMouthLevels(a.envelope, a.narration.timings, o.offsetMs, o.sceneStartMs, frames);
  const span = o.lowerThird ? lowerThirdSpan(o.lowerThirdFromMs, o.sceneMs) : null;
  return {
    backdrop: { image: o.backdrop.image, darken: overrides.darken ?? o.backdrop.darken, blurPx: overrides.blurPx ?? o.backdrop.blurPx },
    placement: overrides.placement ?? 'left',
    scale: 1,
    mascot: presenterMascotFilesIn(FRAME_PUBLIC.mascotDir),
    track: presenterTrack(o.blocks, (ms) => ms + o.offsetMs - o.sceneStartMs, o.sceneMs, overrides, o.fallback),
    mouth: { fps: RENDER_LIMITS.fps, levels: encodeMouthLevels(levels) },
    ...(o.lowerThird && span ? { lowerThird: { kicker: o.lowerThird.kicker, title: o.lowerThird.title, ...span } } : {}),
    ...(o.sting ? { sting: o.sting, logo: FRAME_PUBLIC.logo } : {}),
  };
}

/** What a connective segment's render adds around its part's narration, as planned (ms): the lead-in and the tail (the cold open's closing beat). */
export const connectivePaddingMs = (role: ConnectiveRole): number =>
  CONNECTIVE_TIMING.leadMs + (role === 'COLD_OPEN' ? CONNECTIVE_TIMING.closerMs : role === 'CONCLUSION' ? CONNECTIVE_TIMING.tailMs : CONNECTIVE_TIMING.stingTailMs);

/** A connective part's length: the lead, its narration, its tail (a longer one where the music sting plays). */
export function presenterSegmentMs(role: 'INTRO' | 'TRANSITION' | 'CONCLUSION', narration: Pick<PartNarration, 'startMs' | 'endMs'>): number {
  const tail = role === 'CONCLUSION' ? CONNECTIVE_TIMING.tailMs : CONNECTIVE_TIMING.stingTailMs;
  return Math.round(CONNECTIVE_TIMING.leadMs + Math.max(0, narration.endMs - narration.startMs) + tail);
}

/** The introduction, a transition or the conclusion: one presenter scene over the part's narration (§7.6). */
export function buildPresenterSpec(a: PresenterSpecInput): ConnectiveSpec {
  const overrides = a.overrides ?? {};
  const durationMs = presenterSegmentMs(a.role, a.narration);
  const offsetMs = CONNECTIVE_TIMING.leadMs - a.narration.startMs;
  const params = presenterParams(a, {
    backdrop: a.backdrop,
    blocks: a.narration.blocks,
    offsetMs,
    sceneStartMs: 0,
    sceneMs: durationMs,
    lowerThird: lowerThirdWith(a.lowerThird, overrides),
    lowerThirdFromMs: CONNECTIVE_TIMING.leadMs + CONNECTIVE_TIMING.lowerThirdInMs,
  });
  const scene = { id: a.segmentKey, shotKey: null, startMs: 0, endMs: durationMs, transitionIn: 'cut', transitionOut: 'cut', template: 'presenter', params } as RenderScene;
  return { spec: specOf(a, [scene], durationMs), durationMs, offsetMs, words: segmentWords(a.narration, offsetMs), scenes: [{ id: a.segmentKey, template: 'presenter', startMs: 0, endMs: durationMs, blockKeys: a.narration.blocks.map((b) => b.key) }] };
}

/**
 * The cold open's scene spans on the segment's clock, one per block (in
 * order; the first from 0, under the fade in; each to where the next block
 * starts), then the closing presenter beat. A block too short for a scene of
 * its own is folded into the one before it. The clips are cut to these
 * lengths.
 */
export function coldOpenSceneSpans(narration: Pick<PartNarration, 'startMs' | 'endMs' | 'blocks'>): { spans: { blockKeys: string[]; startMs: number; endMs: number }[]; closer: { startMs: number; endMs: number } } {
  const lead = CONNECTIVE_TIMING.leadMs;
  const at = (ms: number) => Math.round(lead + ms - narration.startMs);
  const blocks = [...narration.blocks].sort((x, y) => x.startMs - y.startMs);
  const end = at(narration.endMs);
  const spans: { blockKeys: string[]; startMs: number; endMs: number }[] = [];
  blocks.forEach((b, i) => {
    const startMs = i === 0 ? 0 : at(b.startMs);
    const endMs = i === blocks.length - 1 ? end : at(blocks[i + 1]!.startMs);
    const last = spans.at(-1);
    if (last && (endMs - startMs < RENDER_LIMITS.minSceneMs || startMs <= last.startMs)) {
      last.endMs = Math.max(last.endMs, endMs);
      last.blockKeys.push(b.key);
      return;
    }
    if (last) last.endMs = startMs;
    spans.push({ blockKeys: [b.key], startMs, endMs: Math.max(endMs, startMs + RENDER_LIMITS.minSceneMs) });
  });
  if (!spans.length) spans.push({ blockKeys: [], startMs: 0, endMs: Math.max(end, RENDER_LIMITS.minSceneMs) });
  const closerStart = spans.at(-1)!.endMs;
  return { spans, closer: { startMs: closerStart, endMs: closerStart + CONNECTIVE_TIMING.closerMs } };
}

/** A cold-open block's footage, as the clip template plays it. */
export interface ColdOpenSceneClip {
  /** The clip file in the public directory (FRAME_PUBLIC.clip). */
  video: string;
  inMs: number;
  outMs: number;
  /** The story it teases (its lower third: "COMING UP"). */
  storyTitle: string;
}

export interface ColdOpenSpecInput extends SpecCommon {
  /** Each block's clip by block key; a block without one is the presenter on the studio backdrop (§7.8, the fallback). */
  clips: ReadonlyMap<string, ColdOpenSceneClip>;
  /** The studio (or the set a fix names), for the fallbacks and the closing beat. */
  backdrop: PresenterBackdrop;
}

/** The cold open: one clip per block under the presenter's voice (or the presenter where no shot could be had), then the closing logo sting (§7.8). */
export function buildColdOpenSpec(a: ColdOpenSpecInput): ConnectiveSpec {
  const overrides = a.overrides ?? {};
  const offsetMs = CONNECTIVE_TIMING.leadMs - a.narration.startMs;
  const { spans, closer } = coldOpenSceneSpans(a.narration);
  const scenes: RenderScene[] = [];
  const out: ConnectiveSpec['scenes'] = [];
  const blockOf = new Map(a.narration.blocks.map((b) => [b.key, b]));
  for (const span of spans) {
    const sceneMs = span.endMs - span.startMs;
    const first = span.blockKeys[0];
    const clip = first ? a.clips.get(first) : undefined;
    const id = `${a.segmentKey}-${first?.replace(/[^A-Za-z0-9_-]/g, '-') ?? 'open'}`;
    if (clip) {
      const lowerThird = lowerThirdWith({ kicker: 'COMING UP', title: clip.storyTitle }, overrides);
      scenes.push({
        id,
        shotKey: null,
        startMs: span.startMs,
        endMs: span.endMs,
        transitionIn: 'cut',
        transitionOut: 'cut',
        template: 'clip',
        params: { video: clip.video, inMs: Math.round(clip.inMs), outMs: Math.round(clip.outMs), ...(lowerThird ? { lowerThird } : {}), vignette: CLIP_VIGNETTE },
      } as RenderScene);
      out.push({ id, template: 'clip', startMs: span.startMs, endMs: span.endMs, blockKeys: span.blockKeys });
      continue;
    }
    const blocks = span.blockKeys.map((k) => blockOf.get(k)).filter((b): b is FrameBlockTiming => !!b);
    const params = presenterParams(a, { backdrop: a.backdrop, blocks, offsetMs, sceneStartMs: span.startMs, sceneMs, lowerThird: null, lowerThirdFromMs: 0 });
    scenes.push({ id, shotKey: null, startMs: span.startMs, endMs: span.endMs, transitionIn: 'cut', transitionOut: 'cut', template: 'presenter', params } as RenderScene);
    out.push({ id, template: 'presenter', startMs: span.startMs, endMs: span.endMs, blockKeys: span.blockKeys });
  }
  // The closing beat: the presenter and the wordmark landing beside it.
  const closing = presenterParams(a, {
    backdrop: a.backdrop,
    blocks: [],
    offsetMs,
    sceneStartMs: closer.startMs,
    sceneMs: closer.endMs - closer.startMs,
    lowerThird: null,
    lowerThirdFromMs: 0,
    sting: 'logo-in',
    fallback: { expression: 'excited', pose: 'presenting' },
  });
  const closerId = `${a.segmentKey}-logo`;
  scenes.push({ id: closerId, shotKey: null, startMs: closer.startMs, endMs: closer.endMs, transitionIn: 'cut', transitionOut: 'cut', template: 'presenter', params: closing } as RenderScene);
  out.push({ id: closerId, template: 'presenter', startMs: closer.startMs, endMs: closer.endMs, blockKeys: [] });
  return { spec: specOf(a, scenes, closer.endMs), durationMs: closer.endMs, offsetMs, words: segmentWords(a.narration, offsetMs), scenes: out };
}
