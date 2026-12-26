import {
  CONNECTIVE_BOUNDARY,
  NARRATOR_LIMITS,
  NARRATOR_TIMING,
  PRESENTER_EXPRESSIONS,
  PRESENTER_PLACEMENTS,
  PRESENTER_POSES,
  RENDER_LIMITS,
  RENDER_SPEC_VERSION,
  RenderSpec,
  TRANSITION_MS,
  encodeMouthLevels,
  narratorCutMs,
  narratorZone,
  presenterMascotFilesIn,
  type ChannelNarrator,
  type NarratorSize,
  type PresenterBeat,
  type PresenterExpression,
  type PresenterPlacement,
  type PresenterPose,
  type RenderNarrator,
  type RenderNarratorWindow,
  type RenderPresenterParams,
  type RenderScene,
  type RenderStylePack,
} from '@docengine/core';
import { LIVELY_MOUTH_RULE, needsHalo, shiftTimings, timedMouthLevels, type LoudnessEnvelope, type MouthTimings } from '@docengine/render';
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
 * at rest, and the face is its approved file exactly. A channel whose
 * narrator's mouth is 'lively' (SW-031) talks with the stories' syllabic rule
 * instead, on the part's words and the voice's characters as heard
 * (SegmentMouth, SCENE-2).
 */

/**
 * Bumped whenever a connective segment's picture or sound changes for the same inputs: an input of every segment's
 * hash, so a bump renders every connective segment again. The hash covers a segment's data, not the code that draws
 * it. Bump it with any visible change to these builders, to CONNECTIVE_TIMING and the constants beside it, or to what
 * packages/render draws for a presenter or clip scene (compositions/presenter.tsx, clip.tsx, lower-third.tsx,
 * mascot-rig.ts, timing.ts and mouth.ts) or over any scene (episode.tsx, narrator-overlay.tsx). frame-look.test.ts
 * fails when any of those changes until the change is looked at and its digest recorded again.
 *
 * episode-frame.3 (the narrator on screen, SW-024) changes only a cold open that draws him or that shows a clip
 * rendered again without a story's narrator, and a transition over a still rendered again without him
 * (frameRenderVersionOf). Every other segment is drawn exactly as under episode-frame.2 and is still hashed with it,
 * so nothing already rendered is rendered again for it.
 *
 * episode-frame.4 (SCENE-2) changes only a cold open that draws the channel's narrator (his corner holds his art's
 * whole reach, where his halo's light is measured; with the profile's scale, bleed and living motion he is drawn as in
 * the stories) and every connective segment of a channel whose narrator's mouth is 'lively' (the syllabic rule on the
 * voice's characters). A segment with neither keeps the version it had (NARRATED_ or UNNARRATED_FRAME_RENDER_VERSION).
 *
 * episode-frame.5 (SW-033, the title flash): a cold open whose format part has style TITLE_FLASH is the title flash
 * (title-flash.ts, packages/render's title-flash.tsx), always hashed with this version. The segments episode-frame.4
 * named (the channel's narrator over the cold open, the lively mouth) move to it too: the narrator's blink cut
 * (narrator-overlay.tsx, presenter.tsx) changes their picture. A segment with neither keeps episode-frame.3 or .2.
 *
 * episode-frame.6 (SW-042, the narrator's modes): episode.tsx and narrator-overlay.tsx draw a story narrator's modes
 * (narrator-modes.ts: presenter beats, pop-ups, peeks, his small actions, his rises and drops). A connective segment's
 * narrator has no modes, so its picture is episode-frame.5's to the pixel (the 16:9 pixel goldens prove it); the
 * version moves with the code that draws it. The segments episode-frame.5 named move to it; a segment with none of
 * them keeps episode-frame.3 or .2.
 *
 * episode-frame.7 (LIPS-1, the lively mouth at joins): with the voice's characters timed, LIVELY_MOUTH_RULE closes
 * the narrator's mouth at a join between two words only where the voice falls there (joinDepth, mouth.ts), not at
 * every join. A segment of a channel with the lively mouth can talk differently. The segments episode-frame.6 named
 * move to it; a segment with none of them keeps episode-frame.3 or .2.
 *
 * episode-frame.8 (HOST-4, KI-983): in a segment of a channel with the lively mouth the presenter blinks now and then
 * (RenderPresenterParams.blink), at the uneven times the stories' narrator does. The segments episode-frame.7 named
 * move to it; a segment with none of them keeps episode-frame.3 or .2, and its presenter's eyes stay as they were.
 */
export const FRAME_RENDER_VERSION = 'episode-frame.8';

/** The version of a segment SCENE-2 does not touch that shows a clip or a still rendered again without a story's narrator: its picture is episode-frame.3's to the pixel. */
export const NARRATED_FRAME_RENDER_VERSION = 'episode-frame.3';

/** The version a segment the narrator change does not touch is hashed and reported with: its picture is episode-frame.2's to the pixel. */
export const UNNARRATED_FRAME_RENDER_VERSION = 'episode-frame.2';

/**
 * The version a segment is hashed and reported with: FRAME_RENDER_VERSION when its picture can differ from
 * episode-frame.3's for the same data (`own`: a cold open with the channel's narrator over its clips, a title flash, or
 * a segment of a channel with the lively mouth); else NARRATED_FRAME_RENDER_VERSION when it can differ from episode-frame.2's
 * (`narrated`: a clip or a transition's still rendered again without a story's narrator); UNNARRATED_FRAME_RENDER_VERSION
 * otherwise.
 */
export const frameRenderVersionOf = (narrated: boolean, own = false): string => (own ? FRAME_RENDER_VERSION : narrated ? NARRATED_FRAME_RENDER_VERSION : UNNARRATED_FRAME_RENDER_VERSION);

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

/** A connective segment's timing (ms). A change here changes every segment: bump FRAME_RENDER_VERSION with it. */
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

/**
 * The longest a join may be dry: the stretch at a segment's end with neither narration nor music, plus the next
 * segment's lead-in (ms). QA blocks a silence of 2.0 s; a take's own quiet edges come on top of this, so the margin
 * is theirs.
 */
export const MAX_DRY_JOIN_MS = 1200;
/** A tail is never shortened below this (ms): a beat after the last word, and the boundary's dip to black. */
export const MIN_TAIL_MS = 500;

/**
 * A segment's tail when its end is dry: `tailMs`, less what the dry stretch at the segment's end (after `soundEndMs`:
 * its narration and its last music cue) plus the next segment's lead-in has over MAX_DRY_JOIN_MS; never under
 * MIN_TAIL_MS. A tail with music under it to its end is left as it is.
 */
export function dryTailMs(a: { tailMs: number; durationMs: number; soundEndMs: number; nextLeadMs: number }): number {
  const over = Math.max(0, a.durationMs - a.soundEndMs) + a.nextLeadMs - MAX_DRY_JOIN_MS;
  return over > 0 ? Math.max(Math.min(a.tailMs, MIN_TAIL_MS), Math.round(a.tailMs - over)) : a.tailMs;
}

/** How dark and soft a transition's backdrop is: a still of the next story's first shot (§7.6). */
export const TRANSITION_BACKDROP = { darken: 0.4, blurPx: 8 } as const;
/** A cold-open clip's vignette (0..1). */
export const CLIP_VIGNETTE = 0.35;

/**
 * The share of the light a clip's vignette lets through at a point of the frame (x, y: fractions of its width and
 * height): the clip template's radial gradient (clip.tsx), an ellipse at the centre reaching the corners, clear to
 * (60 − 18v)% of the way out, then darkening to black at opacity 0.8v at the corners.
 */
export function clipVignetteLight(x: number, y: number, vignette: number = CLIP_VIGNETTE): number {
  if (!(vignette > 0)) return 1;
  const r = Math.SQRT2 * Math.hypot(x - 0.5, y - 0.5);
  const clear = (60 - 18 * vignette) / 100;
  return 1 - 0.8 * vignette * Math.min(1, Math.max(0, (r - clear) / (1 - clear)));
}

/**
 * Whether the narrator needs his halo (SW-013) over a cold-open clip: the clip's mean luma inside his reserved corner
 * (Rec. 709, 0..255; null: not measured), under the vignette at his figure's centre, is near-black (needsHalo, the
 * planner's rule for a story's set).
 */
export function coldOpenHalo(cornerLuma: number | null, size: NarratorSize, aspect: number): boolean {
  if (cornerLuma === null) return false;
  const { figure } = narratorZone(size, aspect);
  return needsHalo(cornerLuma * clipVignetteLight((figure.x0 + figure.x1) / 2, (figure.y0 + figure.y1) / 2));
}

/**
 * The channel library sets the presenter stands in (made once per channel through the cast-set pipeline, §7.6). A
 * description names no channel's subject: presenterSetSpec adds the channel's own where a set is made for one.
 */
export const PRESENTER_SETS = {
  studio: {
    key: 'presenter-studio',
    name: "The presenter's studio",
    description:
      "A cosy illustrated presenter's studio: a warm desk area with shelves of old books, curios and framed maps, a soft spotlight and a clear open space on the left for the host to stand, no people, no text, no logos.",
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

/**
 * A presenter set as the channel's library makes it: the studio is described for the channel it is painted for, in
 * the profile's own words for what the channel is (identity.descriptor, without an article it may begin with). The
 * other sets name no subject.
 */
export function presenterSetSpec(name: PresenterSetName, profile: { identity: { descriptor: string } }): { key: string; name: string; description: string } {
  const set = PRESENTER_SETS[name];
  const subject = profile.identity.descriptor
    .trim()
    .replace(/^(?:an?|the)\s+/i, '')
    .replace(/[.:;,\s]+$/, '');
  if (name !== 'studio' || !subject) return { key: set.key, name: set.name, description: set.description };
  return { key: set.key, name: set.name, description: set.description.replace("presenter's studio:", `presenter's studio for ${/^[aeiou]/i.test(subject) ? 'an' : 'a'} ${subject}:`) };
}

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

/**
 * The directions a visual fix of a connective segment can give, one per line ("key: value"); anything else is
 * recorded but changes nothing. Text that goes on screen is given in double quotes, whole, and only so: a fix is
 * written from a reviewer's or a judge's prose, and prose is never shown to the viewer.
 */
export const FRAME_FIX_DIRECTIVES = [
  'backdrop: studio | archive | map-room',
  'darken: 0–0.6',
  'blur: 0–12',
  `expression: ${PRESENTER_EXPRESSIONS.join(' | ')}`,
  `pose: ${PRESENTER_POSES.join(' | ')}`,
  `placement: ${PRESENTER_PLACEMENTS.join(' | ')}`,
  'lower third: "<kicker>" · "<title>" | "<title>" | none',
  'lower third kicker: "<text>"',
  'lower third title: "<text>"',
] as const;

/** What the lower third can show (characters): the template's own bounds (PresenterLowerThird). Longer text is refused, never cut off on screen. */
export const LOWER_THIRD_TEXT = { kicker: 60, title: 120 } as const;

const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
const pick = <T extends string>(values: readonly T[], raw: string): T | undefined => values.find((v) => norm(v) === norm(raw));

/** On-screen text from its explicit quoted form: the whole value in double quotes (straight or curly), one line, not empty, at most `max` characters. Anything else is null. */
function quotedText(raw: string, max: number): string | null {
  const m = /^(?:"([^"\n]*)"|“([^”\n]*)”)$/.exec(raw.trim());
  const text = (m?.[1] ?? m?.[2] ?? '').replace(/\s+/g, ' ').trim();
  return text && text.length <= max ? text : null;
}

/** A lower third from `"<kicker>" · "<title>"` or `"<title>"` (each quoted, each within its bound); null for anything else. */
function quotedLowerThird(raw: string): { kicker: string; title: string } | null {
  const both = /^(".*?"|“.*?”)\s*[·|]\s*(".*"|“.*”)$/.exec(raw.trim());
  if (both) {
    const kicker = quotedText(both[1]!, LOWER_THIRD_TEXT.kicker);
    const title = quotedText(both[2]!, LOWER_THIRD_TEXT.title);
    if (kicker && title) return { kicker, title };
  }
  const title = quotedText(raw, LOWER_THIRD_TEXT.title);
  return title ? { kicker: '', title } : null;
}

/**
 * A segment's fixes as overrides of its spec. Each fix is one or more
 * `key: value` directions (FRAME_FIX_DIRECTIVES; separated by new lines or
 * semicolons, case and spacing ignored). A fix with no direction the builder
 * knows is returned in `unapplied`: it still changes the segment's hash, so
 * the segment is rendered again, but its picture is the same.
 *
 * On-screen text is taken only from its quoted form. A lower-third direction
 * whose text is not wholly in double quotes, or is longer than the lower
 * third shows, changes nothing, and its fix is returned in `unapplied` (even
 * when another direction of the same fix was applied): a sentence about the
 * lower third is a finding, not the words to put on screen.
 */
export function parseFrameFixes(fixes: readonly string[]): { overrides: FrameOverrides; unapplied: string[] } {
  const overrides: FrameOverrides = {};
  const unapplied: string[] = [];
  for (const fix of fixes) {
    let applied = false;
    let refused = false;
    for (const line of fix.split(/[\n;]+/)) {
      const m = /^\s*([A-Za-z][A-Za-z _-]*?)\s*[:=]\s*(.+?)\s*$/.exec(line);
      if (!m) continue;
      const key = norm(m[1]!);
      const raw = m[2]!;
      const value = raw.replace(/^["']|["']$/g, '').trim();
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
        if (/^(none|off|no|remove)$/i.test(value)) {
          overrides.lowerThird = null;
          applied = true;
        } else {
          const lowerThird = quotedLowerThird(raw);
          if (lowerThird) overrides.lowerThird = lowerThird;
          applied ||= !!lowerThird;
          refused ||= !lowerThird;
        }
      } else if (key === 'lowerthirdkicker' || key === 'lowerthirdtitle') {
        const which = key === 'lowerthirdkicker' ? 'kicker' : 'title';
        const text = quotedText(raw, LOWER_THIRD_TEXT[which]);
        if (text && which === 'kicker') overrides.lowerThirdKicker = text;
        if (text && which === 'title') overrides.lowerThirdTitle = text;
        applied ||= !!text;
        refused ||= !text;
      }
    }
    if (!applied || refused) unapplied.push(fix);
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
 * The lively mouth of a connective segment (SW-031, the profile's narrator.mouth 'lively'; SCENE-2): the stories'
 * syllabic rule (LIVELY_MOUTH_RULE) on the part's words and the voice's characters (PartNarration.timings), every
 * timing moved onto the clock the narration is heard on: `lateMs` after the frame narration's own (narrationLateMs of
 * the joined narration: an MP3 joined from takes is heard its priming late, as a story's is).
 */
export interface SegmentMouth {
  lateMs: number;
}

/**
 * A presenter scene's mouth levels: the segment narration's loudness from
 * the scene's first frame, and the part's timings moved from the frame
 * narration's clock to the scene's (`offsetMs` takes the frame narration's
 * clock to the segment's; the scene starts `sceneStartMs` into the segment),
 * through timedMouthLevels. One level per frame of the scene. With `lively`,
 * the syllabic rule on the timings as heard; without, MOUTH_RULE as before.
 */
export function presenterMouthLevels(envelope: LoudnessEnvelope, timings: MouthTimings, offsetMs: number, sceneStartMs: number, frames: number, lively?: SegmentMouth | null): Uint8Array {
  const first = frameAt(sceneStartMs);
  if (!lively) return timedMouthLevels(envelopeFrom(envelope, first), shiftTimings(timings, offsetMs - frameMs(first)), frames);
  return timedMouthLevels(envelopeFrom(envelope, first), shiftTimings(timings, offsetMs - frameMs(first) + lively.lateMs), frames, LIVELY_MOUTH_RULE);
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

/** What a connective segment's render adds around its part's narration, as planned (ms): the lead-in and the role's own tail. */
export const connectivePaddingMs = (role: ConnectiveRole): number => CONNECTIVE_TIMING.leadMs + connectiveTailMs(role);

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
  /** The tail after the narration (the cold open's closing beat), when it is not the role's own: a dry join's shortened one (dryTailMs). */
  tailMs?: number;
  /** The lively mouth (a channel whose narrator's mouth is 'lively'): the presenter's and the cold open's narrator's. Absent: MOUTH_RULE, as before. */
  mouth?: SegmentMouth | null;
  /**
   * The lower thirds' lift above the episode's burned-in captions (CAPS-1, SW-041: captionLift of the channel's caption
   * look), a share of the frame's height. Absent: the brand's place, as before.
   */
  captionLift?: number;
}

export interface PresenterSpecInput extends SpecCommon {
  role: 'INTRO' | 'TRANSITION' | 'CONCLUSION';
  backdrop: PresenterBackdrop;
  /** The lower third before any fix (lowerThirdOf). */
  lowerThird: { kicker: string; title: string } | null;
}

const segmentWords = (n: PartNarration, offsetMs: number) => n.timings.words.map((w) => ({ startMs: Math.max(0, Math.round(w.startMs + offsetMs)), endMs: Math.max(0, Math.round(w.endMs + offsetMs)) }));

function specOf(a: SpecCommon, scenes: RenderScene[], durationMs: number, narrator?: RenderNarrator): RenderSpec {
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
    ...(narrator ? { narrator } : {}),
  });
}

/** The presenter's params for a scene of `sceneMs` starting `sceneStartMs` into the segment. */
function presenterParams(
  a: SpecCommon,
  o: { backdrop: PresenterBackdrop; blocks: readonly FrameBlockTiming[]; offsetMs: number; sceneStartMs: number; sceneMs: number; lowerThird: { kicker: string; title: string } | null; lowerThirdFromMs: number; sting?: 'logo-in' | 'logo-out'; fallback?: PresenterDirection },
): RenderPresenterParams {
  const overrides = a.overrides ?? {};
  const frames = Math.max(1, frameAt(o.sceneStartMs + o.sceneMs) - frameAt(o.sceneStartMs));
  const levels = presenterMouthLevels(a.envelope, a.narration.timings, o.offsetMs, o.sceneStartMs, frames, a.mouth);
  const span = o.lowerThird ? lowerThirdSpan(o.lowerThirdFromMs, o.sceneMs) : null;
  return {
    backdrop: { image: o.backdrop.image, darken: overrides.darken ?? o.backdrop.darken, blurPx: overrides.blurPx ?? o.backdrop.blurPx },
    placement: overrides.placement ?? 'left',
    scale: 1,
    mascot: presenterMascotFilesIn(FRAME_PUBLIC.mascotDir),
    track: presenterTrack(o.blocks, (ms) => ms + o.offsetMs - o.sceneStartMs, o.sceneMs, overrides, o.fallback),
    mouth: { fps: RENDER_LIMITS.fps, levels: encodeMouthLevels(levels) },
    // The presenter of a channel with the lively mouth blinks (HOST-4, KI-983). Any other channel's segments may keep
    // their version (frameRenderVersionOf), so they keep their picture too.
    ...(a.mouth ? { blink: true as const } : {}),
    ...(o.lowerThird && span ? { lowerThird: { kicker: o.lowerThird.kicker, title: o.lowerThird.title, ...span, ...(a.captionLift !== undefined ? { bottom: a.captionLift } : {}) } } : {}),
    ...(o.sting ? { sting: o.sting, logo: FRAME_PUBLIC.logo } : {}),
  };
}

/** What a connective segment's render adds around its part's narration, as planned (ms): the lead-in and the tail (the cold open's closing beat). */
/** A role's own tail after its narration (ms): the cold open's closing beat, a longer tail where the music sting plays, the conclusion's short one. */
export const connectiveTailMs = (role: ConnectiveRole): number => (role === 'COLD_OPEN' ? CONNECTIVE_TIMING.closerMs : role === 'CONCLUSION' ? CONNECTIVE_TIMING.tailMs : CONNECTIVE_TIMING.stingTailMs);

/** A connective part's length: the lead, its narration, its tail (the role's own, or `tailMs`: a dry join's shortened one). */
export function presenterSegmentMs(role: 'INTRO' | 'TRANSITION' | 'CONCLUSION', narration: Pick<PartNarration, 'startMs' | 'endMs'>, tailMs: number = connectiveTailMs(role)): number {
  return Math.round(CONNECTIVE_TIMING.leadMs + Math.max(0, narration.endMs - narration.startMs) + tailMs);
}

/** The introduction, a transition or the conclusion: one presenter scene over the part's narration (§7.6). */
export function buildPresenterSpec(a: PresenterSpecInput): ConnectiveSpec {
  const overrides = a.overrides ?? {};
  const durationMs = presenterSegmentMs(a.role, a.narration, a.tailMs);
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
 * lengths. The closing beat is `closerMs` long (its own length, or a dry
 * join's shortened one).
 */
export function coldOpenSceneSpans(
  narration: Pick<PartNarration, 'startMs' | 'endMs' | 'blocks'>,
  closerMs: number = CONNECTIVE_TIMING.closerMs,
): { spans: { blockKeys: string[]; startMs: number; endMs: number }[]; closer: { startMs: number; endMs: number } } {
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
  return { spans, closer: { startMs: closerStart, endMs: closerStart + Math.max(RENDER_LIMITS.minSceneMs, Math.round(closerMs)) } };
}

/** A cold-open block's footage, as the clip template plays it. */
export interface ColdOpenSceneClip {
  /** The clip file in the public directory (FRAME_PUBLIC.clip). */
  video: string;
  inMs: number;
  outMs: number;
  /** The story it teases (its lower third: "COMING UP"). */
  storyTitle: string;
  /** The narrator's halo over this clip (coldOpenHalo of its corner's light); read only when the cold open has a narrator. Default false. */
  halo?: boolean;
}

export interface ColdOpenSpecInput extends SpecCommon {
  /** Each block's clip by block key; a block without one is the presenter on the studio backdrop (§7.8, the fallback). */
  clips: ReadonlyMap<string, ColdOpenSceneClip>;
  /** The studio (or the set a fix names), for the fallbacks and the closing beat. */
  backdrop: PresenterBackdrop;
  /**
   * The channel's narrator on screen (profile.visual.narrator, SW-024): he speaks the cold open from his corner over
   * its clips. With the profile's scale and bleed (SW-031) he is drawn the size and in the place he has in the
   * stories, and with its living motion he moves as he does there (SCENE-2). Absent: the cold open is drawn as before.
   */
  narrator?: ColdOpenNarratorSettings | null;
}

/** What of the profile's narrator the cold open's picture shows: his height, and his scale, bleed and motion where the profile has them. */
export type ColdOpenNarratorSettings = Pick<ChannelNarrator, 'height'> & Partial<Pick<ChannelNarrator, 'scale' | 'bleed' | 'motion'>>;

/** The cold open narrator's settings from the profile's narrator: his height, and his scale, bleed and motion only where it sets them (an unset one is left out, so the hash and the spec are as before). */
export const coldOpenNarratorOf = (n: ChannelNarrator): ColdOpenNarratorSettings => ({
  height: n.height,
  ...(n.scale !== undefined ? { scale: n.scale } : {}),
  ...(n.bleed ? { bleed: n.bleed } : {}),
  ...(n.motion === 'living' ? { motion: n.motion } : {}),
});

// ── The narrator over the cold open's clips (SW-024) ─────────────────────────

/** A scene of the cold open as its narrator reads it. */
export interface ColdOpenNarratorScene {
  template: 'clip' | 'presenter';
  startMs: number;
  endMs: number;
  /** A clip's halo (coldOpenHalo). */
  halo: boolean;
}

/**
 * The narrator's windows over a cold open: each run of clip scenes, if it lasts NARRATOR_TIMING.minWindowMs or more.
 * He is away for every presenter scene (a fallback, the closing beat): the presenter is there full frame, and never
 * twice in one frame. A run starts and ends at its cut points (narratorCutMs): sliding in from the frame's left edge,
 * and out over the run's last frames before the presenter's scene; 'cut' at the video's start and end. A run whose
 * clips differ in halo is split where it changes, with cut edges between the parts (he stays on screen).
 */
export function coldOpenWindows(scenes: readonly ColdOpenNarratorScene[], durationMs: number): RenderNarratorWindow[] {
  const out: RenderNarratorWindow[] = [];
  const cut = (i: number) => (i <= 0 ? 0 : i >= scenes.length ? durationMs : narratorCutMs(scenes[i - 1]!, scenes[i]!));
  for (let i = 0; i < scenes.length; ) {
    if (scenes[i]!.template !== 'clip') {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < scenes.length && scenes[j + 1]!.template === 'clip') j++;
    const fromMs = cut(i);
    const toMs = Math.min(durationMs, cut(j + 1));
    if (toMs - fromMs >= NARRATOR_TIMING.minWindowMs) {
      for (let k = i; k <= j; ) {
        let m = k;
        while (m + 1 <= j && scenes[m + 1]!.halo === scenes[k]!.halo) m++;
        const a = k === i ? fromMs : cut(k);
        const b = m === j ? toMs : cut(m + 1);
        out.push({ fromMs: a, toMs: b, halo: scenes[k]!.halo, enter: k > i || a === 0 ? 'cut' : 'slide', exit: m < j || b >= durationMs ? 'cut' : 'slide' });
        k = m + 1;
      }
    }
    i = j + 1;
  }
  return out.slice(0, NARRATOR_LIMITS.maxWindows);
}

/**
 * Where the cold open's living narrator settles (ms on the video's clock, strictly increasing, inside it): where each
 * of its blocks' narration ends. A story's narrator settles at each sentence's end (sentenceEnds, from the captions'
 * words); a cold-open block is a teaser line, and the frame's timeline has its words without their punctuation.
 */
export const coldOpenSettlesMs = (blocks: readonly Pick<FrameBlockTiming, 'endMs'>[], offsetMs: number, durationMs: number): number[] =>
  [...new Set(blocks.map((b) => Math.round(b.endMs + offsetMs)).filter((t) => t > 0 && t < durationMs))].sort((x, y) => x - y).slice(0, NARRATOR_LIMITS.maxBeats);

/**
 * The cold open's narrator: his windows over the clips (coldOpenWindows), his face and pose from the blocks'
 * presenter directions on the video's clock (as the presenter's own scenes take them, a fix's face and pose
 * included), and his mouth from the cold-open narration, one level per frame of the video (presenterMouthLevels from
 * the segment's start; with `mouth`, the lively rule). With the profile's scale and bleed he is drawn as in the
 * stories' corner, and with its living motion he settles where each block ends (coldOpenSettlesMs). Null when no run
 * of clips is long enough for a window: the spec is then the one built before.
 */
export function coldOpenNarrator(
  a: Pick<ColdOpenSpecInput, 'narration' | 'envelope' | 'overrides' | 'mouth'> & { narrator: ColdOpenNarratorSettings; offsetMs: number; durationMs: number; scenes: readonly ColdOpenNarratorScene[] },
): RenderNarrator | null {
  const windows = coldOpenWindows(a.scenes, a.durationMs);
  if (!windows.length) return null;
  const frames = Math.min(NARRATOR_LIMITS.maxFrames, Math.max(1, frameAt(a.durationMs)));
  const levels = presenterMouthLevels(a.envelope, a.narration.timings, a.offsetMs, 0, frames, a.mouth);
  return {
    files: presenterMascotFilesIn(FRAME_PUBLIC.mascotDir),
    height: a.narrator.height,
    // Bigger and a bit off the screen (SW-031), as in the stories' corner (SCENE-2).
    ...(a.narrator.scale !== undefined ? { scale: a.narrator.scale } : {}),
    ...(a.narrator.bleed ? { bleed: a.narrator.bleed } : {}),
    windows,
    track: presenterTrack(a.narration.blocks, (ms) => ms + a.offsetMs, a.durationMs, a.overrides ?? {}).slice(0, NARRATOR_LIMITS.maxBeats),
    mouth: { levels: encodeMouthLevels(levels) },
    ...(a.narrator.motion === 'living' ? { motion: { sentenceEndsMs: coldOpenSettlesMs(a.narration.blocks, a.offsetMs, a.durationMs) } } : {}),
  };
}

/**
 * The cold open: one clip per block under the presenter's voice (or the presenter where no shot could be had), then
 * the closing logo sting (§7.8). With the channel's narrator, he speaks it from his corner over the clips
 * (coldOpenNarrator), and the clips' lower third hangs from the right (clip.tsx).
 */
export function buildColdOpenSpec(a: ColdOpenSpecInput): ConnectiveSpec {
  const overrides = a.overrides ?? {};
  const offsetMs = CONNECTIVE_TIMING.leadMs - a.narration.startMs;
  const { spans, closer } = coldOpenSceneSpans(a.narration, a.tailMs);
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
        params: { video: clip.video, inMs: Math.round(clip.inMs), outMs: Math.round(clip.outMs), ...(lowerThird ? { lowerThird: { ...lowerThird, ...(a.captionLift !== undefined ? { bottom: a.captionLift } : {}) } } : {}), vignette: CLIP_VIGNETTE },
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
  const narrator = a.narrator
    ? coldOpenNarrator({
        narration: a.narration,
        envelope: a.envelope,
        overrides,
        mouth: a.mouth ?? null,
        narrator: a.narrator,
        offsetMs,
        durationMs: closer.endMs,
        scenes: out.map((s) => ({ template: s.template, startMs: s.startMs, endMs: s.endMs, halo: s.template === 'clip' && (a.clips.get(s.blockKeys[0] ?? '')?.halo ?? false) })),
      })
    : null;
  return { spec: specOf(a, scenes, closer.endMs, narrator ?? undefined), durationMs: closer.endMs, offsetMs, words: segmentWords(a.narration, offsetMs), scenes: out };
}
