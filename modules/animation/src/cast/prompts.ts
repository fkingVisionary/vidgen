import { createHash } from 'node:crypto';
import { CAST_POSE_DESCRIPTIONS, CAST_POSE_KEYS, REAL_LIKENESS_RULE, type CastBasis, type CastPoseKey, type ChannelStylePack } from '@docengine/core';

/**
 * Cast prompts are deterministic (no model call): the channel's style pack,
 * what the item looks like, and the fixed framing that makes keying out
 * exact (full body, plain white background). A character's name is never
 * in a prompt, and a real person's description never is either: a
 * REAL_LABELLED character is drawn as the generic figure it was given (never
 * a likeness) and carries a name label on screen instead.
 */

export interface CastPrompt {
  prompt: string;
  negativePrompt: string;
}

/** Never wanted in any cast picture (text is added in the edit, never painted). */
const ALWAYS_AVOID = ['text', 'lettering', 'captions', 'watermark', 'signature'];
const SPRITE_AVOID = ['background scenery', 'ground shadow', 'frame', 'border'];
const REAL_AVOID = ['likeness of a real person', 'portrait of a famous person', 'realistic face'];

const negative = (style: ChannelStylePack, ...extra: string[][]) => [...new Set([...style.bannedLooks, ...ALWAYS_AVOID, ...extra.flat()])].join(', ');
const clean = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/[.,;\s]+$/, '');

export class CastPromptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CastPromptError';
  }
}

/** The name words of a person (3+ letters) found in a text, ignoring case. */
export function nameWordsIn(name: string, text: string): string[] {
  const hay = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !['the', 'van', 'von', 'der', 'den', 'and'].includes(w))
    .filter((w) => hay.includes(` ${w} `));
}

/** The likeness rule a character carries when none is given. */
export function defaultLikenessRule(basis: CastBasis): string {
  switch (basis) {
    case 'REAL_LABELLED':
      return REAL_LIKENESS_RULE;
    case 'FICTION':
      return 'Invented character: never presented as a real person; labelled as fiction where the storyboard says so.';
    case 'RECONSTRUCTION':
      return 'A reconstruction of a kind of person from the record, not a portrait of any individual.';
    case 'GENERIC':
      return 'A generic figure (a crowd member, a role), never a specific person.';
  }
}

/**
 * Revision 2 wording (from the approved prototype): with a style anchor, every
 * prompt opens "in exactly the same cartoon drawing style as the reference
 * image: …" and the anchor goes along as a reference image; without one the
 * style pack alone describes the look (and the QA flags it). Sprites are
 * ALWAYS drawn in flat even light on a plain pure white background whatever
 * the scene's time of day: night, dusk and candlelight are a set-level tint
 * the renderer lays over the stage, never painted (a dark background defeats
 * the key-out: black figures on black).
 */
export interface PromptStyle {
  pack: ChannelStylePack;
  /** A reference image of the approved style goes with the request. */
  anchored: boolean;
}

const styleOpening = (s: PromptStyle, plural = false) =>
  s.anchored ? `in exactly the same cartoon drawing style as the reference image${plural ? 's' : ''}: ${clean(s.pack.promptFragment)}` : clean(s.pack.promptFragment);

export const SPRITE_FRAMING = 'flat even lighting, plain pure white background, nothing else in the picture';
/** What a sprite never shows (the dark backgrounds of the first production render). */
const SPRITE_LIGHT_AVOID = ['dark background', 'night', 'shadows', 'dramatic lighting', 'black background', 'gradient background'];

/** Time-of-day and lighting words are taken out of a sprite's or set's description: light is the renderer's tint. */
const LIGHTING = /\b(?:at\s+)?(?:night(?:time)?|midnight|dusk|twilight|dawn|sunset|sunrise|evening|moonlit|moonlight|candle-?lit|candlelight|lamplight|torchlight|lantern-?lit|darkness|in the dark|dark|dim(?:ly)?(?:\s+lit)?|shadowy|gloomy|silhouetted?|backlit|chiaroscuro)\b/gi;
export function withoutLighting(text: string): string {
  return clean(text.replace(LIGHTING, ' ').replace(/\s+,/g, ',').replace(/,\s*,+/g, ',').replace(/\b(?:and|with|in|under|by)\s*(?=[,.;]|$)/gi, '')) || clean(text);
}

export interface CharacterLook {
  name: string;
  description: string;
  basis: CastBasis;
  genericFigure?: string | null;
  /** Revision 2: mandatory for new characters (a figure without one comes out as a bare blob). */
  costume?: string | null;
  features?: string | null;
}

/** The look part of a character's prompt: one person, the costume, the distinguishing features. */
function lookOf(c: CharacterLook): string {
  const body = c.basis === 'REAL_LABELLED' ? `a generic cartoon figure: ${clean(c.genericFigure!)}, not a likeness of any real person` : withoutLighting(c.description);
  return [
    `one single person: ${body}`,
    c.costume?.trim() ? `wearing ${withoutLighting(c.costume)}` : null,
    c.features?.trim() ? `distinguishing features: ${withoutLighting(c.features)}` : null,
  ]
    .filter(Boolean)
    .join('; ');
}

const SINGLE_AVOID = ['two people', 'several people', 'crowd', 'group', 'extra heads', 'merged figures', 'scattered eyes', 'floating eyes'];

export function characterPrompt(style: ChannelStylePack | PromptStyle, c: CharacterLook): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  if (c.basis === 'REAL_LABELLED') {
    if (!c.genericFigure) throw new CastPromptError(`${c.name} is a real person: a generic figure to draw instead of a likeness is required`);
    const named = nameWordsIn(c.name, `${c.genericFigure} ${c.costume ?? ''} ${c.features ?? ''}`);
    if (named.length) throw new CastPromptError(`The generic figure for ${c.name} names them (${named.join(', ')}): describe a generic figure, never the person`);
  }
  return {
    prompt: `${styleOpening(s)}. ${lookOf(c)}. Full body from head to feet, standing, facing the viewer, ${SPRITE_FRAMING}`,
    negativePrompt: negative(s.pack, SPRITE_AVOID, SPRITE_LIGHT_AVOID, SINGLE_AVOID, c.basis === 'REAL_LABELLED' ? REAL_AVOID : []),
  };
}

export const isCorePose = (key: string): key is CastPoseKey => (CAST_POSE_KEYS as readonly string[]).includes(key);

/** A pose's description: the core one, else the one given, else the key in words. */
export function poseDescription(poseKey: string, given?: string | null): string {
  if (given?.trim()) return clean(given);
  return isCorePose(poseKey) ? CAST_POSE_DESCRIPTIONS[poseKey] : poseKey.replace(/-/g, ' ');
}

/**
 * A pose from the character's base image as the first reference (and the
 * style anchor as the second): the same character, same costume, a new pose.
 */
export function posePrompt(style: ChannelStylePack | PromptStyle, c: { basis: CastBasis; costume?: string | null; features?: string | null }, description: string): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  // The face is the identity: a pose that only carried the costume lost the guide's beard in every pose.
  return {
    prompt: `the same character as the first reference image, same face, same facial hair and hair${c.features?.trim() ? ` (${withoutLighting(c.features)})` : ''}, same clothes${c.costume?.trim() ? ` (${withoutLighting(c.costume)})` : ''}, same colours, same proportions, ${s.anchored ? `in exactly the same cartoon drawing style as the reference images: ${clean(s.pack.promptFragment)}` : clean(s.pack.promptFragment)}, now ${withoutLighting(description)}, one single person, full body, ${SPRITE_FRAMING}`,
    negativePrompt: negative(s.pack, SPRITE_AVOID, SPRITE_LIGHT_AVOID, SINGLE_AVOID, c.basis === 'REAL_LABELLED' ? REAL_AVOID : []),
  };
}

/** The look's words that describe figures (heads, limbs, eyes): never in an object's prompt, where they turn the object into a character. */
const FIGURE_WORDS = /\b(?:heads?|arms?|legs?|eyes?|faces?|bod(?:y|ies)|figures?|characters?|people|person|limbs?|hands?|feet)\b/i;

/** The channel's look as it applies to an object: its line, colours and shading, without its figure words. */
export function objectStyle(fragment: string): string {
  const kept = fragment
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x && !FIGURE_WORDS.test(x));
  return kept.length ? kept.join(', ') : 'simple 2D cartoon, flat colours, bold outline';
}

/** What an object is never drawn with (the window and the door that grew faces and legs in the first quality render). */
const OBJECT_AVOID = ['face', 'eyes', 'mouth', 'arms', 'legs', 'feet', 'anthropomorphic object', 'cartoon character', 'mascot'];

/**
 * A prop: one inanimate object. Its reference is the SET anchor (line and
 * colours), never the character anchor: with a character as the reference
 * the image model draws the object as a character (a face, arms and legs).
 */
export function propPrompt(style: ChannelStylePack | PromptStyle, description: string): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  return {
    prompt: `a single inanimate object drawn as a simple 2D cartoon prop${s.anchored ? ', matching the line and colours of the reference image' : ''}: ${objectStyle(s.pack.promptFragment)}. The object: ${withoutLighting(description)}. Just the object, it is not a character: no face, no eyes, no mouth, no arms, no legs. No people, no hands, no text, isolated, ${SPRITE_FRAMING}`,
    negativePrompt: negative(s.pack, SPRITE_AVOID, SPRITE_LIGHT_AVOID, ['people', 'hands'], OBJECT_AVOID),
  };
}

/** A set: the set anchor's style, no people, characters or text, flat daylight (night is the renderer's tint). */
export function setPrompt(style: ChannelStylePack | PromptStyle, description: string): CastPrompt {
  const s = 'pack' in style ? style : { pack: style, anchored: false };
  return {
    prompt: `${styleOpening(s)}, background scene: ${withoutLighting(description)}, simple flat background, wide shot, flat even lighting, empty stage for cartoon characters, no characters, no people, no text`,
    negativePrompt: negative(s.pack, ['people', 'characters', 'figures', 'animals in the foreground', 'lettering on signs', 'dark night scene']),
  };
}

/** The tint a shot's light asks for (null: daylight, none), from its lighting/environment/mood words. */
export function tintOf(text: string): { colour: string; opacity: number } | null {
  const t = text.toLowerCase();
  if (/\b(night|midnight|moonlit|moonlight|darkness|in the dark)\b/.test(t)) return { colour: '#1d2b5c', opacity: 0.42 };
  if (/\b(dusk|twilight|sunset|evening)\b/.test(t)) return { colour: '#8a4f7d', opacity: 0.28 };
  if (/\b(candle-?lit|candlelight|lamplight|torchlight|lantern|firelight)\b/.test(t)) return { colour: '#ffb15e', opacity: 0.24 };
  if (/\b(dawn|sunrise|early morning)\b/.test(t)) return { colour: '#ffcfa3', opacity: 0.18 };
  return null;
}

/** A stable seed per library item (same channel, item and pose → same seed), a positive 31-bit integer. */
export function castSeed(...parts: string[]): number {
  return createHash('sha256').update(parts.join('\u0000')).digest().readUInt32BE(0) & 0x7fffffff;
}
