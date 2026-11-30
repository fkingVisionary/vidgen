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

export function characterPrompt(style: ChannelStylePack, c: { name: string; description: string; basis: CastBasis; genericFigure?: string | null }): CastPrompt {
  if (c.basis === 'REAL_LABELLED') {
    if (!c.genericFigure) throw new CastPromptError(`${c.name} is a real person: a generic figure to draw instead of a likeness is required`);
    const named = nameWordsIn(c.name, c.genericFigure);
    if (named.length) throw new CastPromptError(`The generic figure for ${c.name} names them (${named.join(', ')}): describe a generic figure, never the person`);
    return {
      prompt: `${clean(style.promptFragment)}, a generic cartoon figure: ${clean(c.genericFigure)}, not a likeness of any real person, full body, standing, facing the viewer, plain white background`,
      negativePrompt: negative(style, SPRITE_AVOID, REAL_AVOID),
    };
  }
  return { prompt: `${clean(style.promptFragment)}, ${clean(c.description)}, full body, standing, facing the viewer, plain white background`, negativePrompt: negative(style, SPRITE_AVOID) };
}

export const isCorePose = (key: string): key is CastPoseKey => (CAST_POSE_KEYS as readonly string[]).includes(key);

/** A pose's description: the core one, else the one given, else the key in words. */
export function poseDescription(poseKey: string, given?: string | null): string {
  if (given?.trim()) return clean(given);
  return isCorePose(poseKey) ? CAST_POSE_DESCRIPTIONS[poseKey] : poseKey.replace(/-/g, ' ');
}

/** A pose from the character's base image as reference: same character, new pose. */
export function posePrompt(style: ChannelStylePack, c: { basis: CastBasis }, description: string): CastPrompt {
  return {
    prompt: `${clean(style.promptFragment)}, same character as the reference image, same face, same clothes, same colours, same proportions, ${clean(description)}, full body, plain white background`,
    negativePrompt: negative(style, SPRITE_AVOID, c.basis === 'REAL_LABELLED' ? REAL_AVOID : []),
  };
}

export function propPrompt(style: ChannelStylePack, description: string): CastPrompt {
  return { prompt: `${clean(style.promptFragment)}, a single object: ${clean(description)}, no people, no hands, isolated object, plain white background`, negativePrompt: negative(style, SPRITE_AVOID, ['people', 'hands']) };
}

export function setPrompt(style: ChannelStylePack, description: string): CastPrompt {
  return { prompt: `${clean(style.promptFragment)}, background scene: ${clean(description)}, simple flat background, wide shot, no characters, no people, no text`, negativePrompt: negative(style, ['people', 'characters', 'figures', 'animals in the foreground']) };
}

/** A stable seed per library item (same channel, item and pose → same seed), a positive 31-bit integer. */
export function castSeed(...parts: string[]): number {
  return createHash('sha256').update(parts.join('\u0000')).digest().readUInt32BE(0) & 0x7fffffff;
}
