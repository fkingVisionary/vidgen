import {
  CAPTION_LOOK_CUE_STYLE,
  CARTOON_RENDER_STYLE,
  captionBlock,
  RENDER_LIMITS,
  RENDER_SPEC_VERSION,
  RenderSpec,
  TRANSITION_MS,
  type ChannelStyleGuideContent,
  type RenderCaptionWord,
  type RenderCaptions,
  type RenderNarrator,
  type RenderScene,
  type RenderStylePack,
  type AnimationRenderVariant,
  type CaptionLook,
  type NarratorBox,
  type RenderTemplate,
  type ScenePurpose,
} from '@docengine/core';
import { purposeFromBeat, type CueScene, type CueWord } from '../music/cues.ts';
import { flatLook, visualPolicy } from '../visual-policy.ts';
import type { ShotInput, StageWord } from './types.ts';

/**
 * The render spec (pure): a title card, then one scene per shot on the
 * narration clock (shifted by the title card's length), captions burned in
 * from the pinned assembly's words (bold by default; none when switched off),
 * the narration as the audio the timeline is cut to, in the channel's render
 * style (the cut-out cartoon style by default). The spec is the edit manifest.
 *
 * An anthology episode's story is the member variant (§6.5 of the anthology
 * design): no title card (its first shot fades in from black over
 * TRANSITION_MS and the narration starts with it), the last shot fading out
 * as a film's does, and no burned-in captions (the episode's captions are
 * sidecar files). A film's spec is unchanged.
 */

export const TITLE_CARD_MS = 3000;
/** The scenes' transition: core's, which the episode writer also reads (a story segment's fades). */
export { TRANSITION_MS };
export const NARRATION_FILE = 'narration.wav';

/**
 * Shots made to tile the clock: in order, each starting where the one
 * before ends (a gap is given to the shot before it, an overlap taken from
 * the later one), any shot left shorter than the renderer's minimum folded
 * into the one before it.
 */
export function tileShots<T extends Pick<ShotInput, 'key' | 'startMs' | 'endMs'>>(shots: readonly T[]): { shots: T[]; notes: string[] } {
  const notes: string[] = [];
  const sorted = [...shots].sort((a, b) => a.startMs - b.startMs || a.key.localeCompare(b.key));
  const out: T[] = [];
  for (const s of sorted) {
    const prev = out[out.length - 1];
    let shot = { ...s };
    if (prev && shot.startMs !== prev.endMs) {
      if (shot.startMs > prev.endMs) out[out.length - 1] = { ...prev, endMs: shot.startMs };
      else shot = { ...shot, startMs: prev.endMs };
    }
    if (shot.endMs - shot.startMs < RENDER_LIMITS.minSceneMs) {
      if (prev) {
        out[out.length - 1] = { ...out[out.length - 1]!, endMs: Math.max(out[out.length - 1]!.endMs, shot.endMs) };
        notes.push(`${shot.key} is shorter than ${RENDER_LIMITS.minSceneMs} ms on the clock: folded into ${prev.key}`);
        continue;
      }
      shot = { ...shot, endMs: shot.startMs + RENDER_LIMITS.minSceneMs };
    }
    out.push(shot);
  }
  return { shots: out, notes };
}

export interface SpecScene {
  id: string;
  shotKey: string | null;
  /** On the narration clock. */
  startMs: number;
  endMs: number;
  template: RenderTemplate;
  params: unknown;
  /** 'dip': a move in time within one place starts here (KI-765), and the cut into it dips through black; absent: a cut. */
  transitionIn?: 'dip';
}

export interface AssembledSpec {
  spec: RenderSpec;
  /** Narration clock → output timeline (the title card's length less the first shot's start). */
  offsetMs: number;
  /** The scenes for the music cue plan, on the output timeline. */
  cueScenes: CueScene[];
  /** The narration words on the output timeline (the mixer's speech gaps). */
  timelineWords: CueWord[];
}

/** A sentence of the narration on the output timeline: from its first word's start to its last word's end, and how it ends (null: the narration stops without a mark). */
export interface SpecSentence {
  startMs: number;
  endMs: number;
  mark: '.' | '?' | '!' | null;
}

/** A word that ends a sentence (as the captions break: a full stop, a question or an exclamation mark, an ellipsis, then any closing quote or bracket). */
const SENTENCE_END = /([.!?…])["'”’)\]]*$/;

/** The sentences of words in time order (written forms: "day.", "records?"). */
export function sentencesOf(words: readonly { text: string; startMs: number; endMs: number }[]): SpecSentence[] {
  const out: SpecSentence[] = [];
  let start: number | null = null;
  for (const w of words) {
    start ??= w.startMs;
    const end = SENTENCE_END.exec(w.text);
    if (!end) continue;
    out.push({ startMs: start, endMs: w.endMs, mark: end[1] === '?' ? '?' : end[1] === '!' ? '!' : '.' });
    start = null;
  }
  if (start !== null && words.length) out.push({ startMs: start, endMs: words[words.length - 1]!.endMs, mark: null });
  return out;
}

const captionText = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, 80);

/**
 * The narration's words on the output timeline, as the captions show them (the written form, SW-031): moved by the
 * title's offset, cut at the video's end, in time order. The spec's caption words; the living narrator's sentences.
 */
export function timelineCaptionWords(words: readonly StageWord[], offsetMs: number, durationMs: number): RenderCaptionWord[] {
  return words
    .map((w) => ({ text: captionText(w.written ?? w.text), startMs: Math.max(0, Math.round(w.startMs + offsetMs)), endMs: Math.min(durationMs, Math.round(w.endMs + offsetMs)) }))
    .filter((w) => w.text.length > 0 && w.endMs >= w.startMs && w.startMs < durationMs)
    .sort((x, y) => x.startMs - y.startMs);
}

/** How the captions are burned into the picture; null: they are not (the words are still the spec's clock). */
export type SpecCaptions = RenderCaptions['style'] | null;

/**
 * A guide version's render look: its profile's render style pack
 * (visual.render) with the guide's caption preset; without one, the cut-out
 * cartoon style with its bold captions (History & Economics, unchanged). A
 * look other than the flat cut-out cartoon acts calmly on the stage (no
 * squash, bob, hops or bouncing landings) unless its pack says how it moves.
 * A profile whose visual.burnInCaptions is false leaves the captions out of
 * the picture. A profile with a caption look (visual.captionLook, SW-041)
 * has its captions drawn in it, cut by the look's rules (bold), as the
 * episode's burn draws them; without one, captionLook is absent and the look
 * is as it was.
 */
export function renderLookOf(guide: Pick<ChannelStyleGuideContent, 'profile' | 'captionStyle'>): { style: RenderStylePack; captions: SpecCaptions; captionLook?: CaptionLook } {
  const own = guide.profile.visual.render;
  const pack = own ?? CARTOON_RENDER_STYLE;
  const style: RenderStylePack = pack.motion || flatLook(visualPolicy(guide.profile)) ? pack : { ...pack, motion: 'calm' };
  const captions = guide.profile.visual.burnInCaptions === false ? null : own ? guide.captionStyle.preset : 'bold';
  const look = captions === null ? undefined : guide.profile.visual.captionLook;
  return look ? { style, captions: CAPTION_LOOK_CUE_STYLE, captionLook: look } : { style, captions };
}

/**
 * The band the channel's captions are burned over (KI-739): its caption look's block with its lines on screen (core's
 * captionBlock), whether they are drawn on this spec or burned over the episode's cut later (a story inside an episode
 * has none on its spec); null where the look burns none or has no caption look.
 */
export const captionsBandOf = (guide: Pick<ChannelStyleGuideContent, 'profile' | 'captionStyle'>): NarratorBox | null => {
  const look = renderLookOf(guide).captionLook;
  return look ? captionBlock(look) : null;
};

/** The variant a project's render is built as: an anthology episode's story is a member segment (§6.5); anything else a film. */
export const renderVariantOf = (projectKind: string): AnimationRenderVariant => (projectKind === 'EPISODE_STORY' ? 'EPISODE_MEMBER' : 'FILM');

export function assembleSpec(a: {
  scenes: readonly SpecScene[];
  shots: readonly Pick<ShotInput, 'key' | 'sectionKey' | 'beatFunctions' | 'spec'>[];
  words: readonly StageWord[];
  title: { text: string; subtitle: string | null };
  width: number;
  height: number;
  /** The title card's length (default TITLE_CARD_MS); 0: no title scene, and the first shot fades in from black instead of cutting in. */
  titleMs?: number;
  /** The channel's render style (default: the cut-out cartoon style). */
  style?: RenderStylePack;
  /** The burned-in captions' style (default: bold); null: no burned-in captions. */
  captions?: SpecCaptions;
  /** The channel's caption look (SW-041) the captions are drawn in; absent: the style's own. A portrait frame keeps its own layout (no look). */
  captionLook?: CaptionLook;
  /** FILM (default) or EPISODE_MEMBER: a member has no title card and no burned-in captions, whatever `titleMs` and `captions` say. */
  variant?: AnimationRenderVariant;
  /** The story's narrator on screen (narrator.ts plans it on this spec's timeline); absent: none, and the spec is as it always was. */
  narrator?: RenderNarrator;
}): AssembledSpec {
  if (!a.scenes.length) throw new Error('A render needs at least one scene');
  const member = a.variant === 'EPISODE_MEMBER';
  const titleMs = member ? 0 : (a.titleMs ?? TITLE_CARD_MS);
  const captions = member ? null : a.captions;
  const origin = a.scenes[0]!.startMs;
  const offsetMs = titleMs - origin;
  const lastWordEnd = a.words.length ? Math.max(...a.words.map((w) => w.endMs)) + offsetMs : 0;
  const scenes: RenderScene[] =
    titleMs > 0
      ? [
          {
            id: 'title',
            shotKey: null,
            startMs: 0,
            endMs: titleMs,
            transitionIn: 'fade',
            transitionOut: 'cut',
            template: 'motion',
            params: { kind: 'title', text: a.title.text.slice(0, 160), ...(a.title.subtitle ? { subtitle: a.title.subtitle.slice(0, 160) } : {}) },
          } as RenderScene,
        ]
      : [];
  a.scenes.forEach((s, i) => {
    const last = i === a.scenes.length - 1;
    const endMs = last ? Math.max(s.endMs + offsetMs, lastWordEnd) : s.endMs + offsetMs;
    // Without a title card the first shot fades in from black (over the spec's transitionMs). A move in time within one
    // place dips through black at its cut (KI-765): the shot before it dips out, it dips in.
    const transitionIn = i === 0 && titleMs === 0 ? 'fade' : (s.transitionIn ?? 'cut');
    const transitionOut = last ? 'fade' : a.scenes[i + 1]!.transitionIn === 'dip' ? 'dip' : 'cut';
    scenes.push({ id: s.id, shotKey: s.shotKey, startMs: s.startMs + offsetMs, endMs, transitionIn, transitionOut, template: s.template, params: s.params } as RenderScene);
  });
  const durationMs = scenes[scenes.length - 1]!.endMs;
  const words = timelineCaptionWords(a.words, offsetMs, durationMs);
  const spec = RenderSpec.parse({
    version: RENDER_SPEC_VERSION,
    fps: RENDER_LIMITS.fps,
    width: a.width,
    height: a.height,
    durationMs,
    transitionMs: TRANSITION_MS,
    style: a.style ?? CARTOON_RENDER_STYLE,
    scenes,
    ...(captions === null ? {} : { captions: { words, style: captions ?? 'bold', ...(a.captionLook && a.width > a.height ? { look: a.captionLook } : {}) } }),
    audio: { narration: NARRATION_FILE },
    ...(a.narrator ? { narrator: a.narrator } : {}),
  });
  const shotOf = new Map(a.shots.map((s) => [s.key, s]));
  const cueScenes: CueScene[] = spec.scenes.map((s) => {
    const shot = s.shotKey ? shotOf.get(s.shotKey) : undefined;
    const purpose: ScenePurpose | null = s.id === 'title' ? 'title' : shot ? purposeFromBeat(shot.beatFunctions) : null;
    return { id: s.id, startMs: s.startMs, endMs: s.endMs, purpose, mood: shot?.spec.mood ?? null, sectionKey: shot?.sectionKey ?? null };
  });
  return { spec, offsetMs, cueScenes, timelineWords: words.map((w) => ({ startMs: w.startMs, endMs: w.endMs })) };
}
