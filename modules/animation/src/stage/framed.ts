import type { RenderStageParams } from '@docengine/core';
import { heldBox, type SpriteAspect } from './motion.ts';
import { largeKindsMentioned } from './place-words.ts';
import type { StageWord } from './types.ts';

/**
 * FRAME-1 (KI-837): a large thing on stage that a shot's words are about is kept whole by the camera, as its people
 * are. Story 1's seventh full render cut the abandoned helicopter off at the frame's edge in the two shots that name
 * it ("the helicopter turns up. Abandoned", "police even moved their helicopters to safety"): the camera pushed in on
 * the people and held only them (motion.ts keepActorsInFrame). Here: which large things each scene is about, by the
 * kinds of large object its words name (place-words.ts largeKindsMentioned) and the kind each large prop's words make
 * it (scale.ts largeKindOf). A thing the words do not name (a parked car behind a talk about the weather) may still be
 * cut by a push-in, as a set's painted edge is.
 */

/** A drawing's plain name, from its file: "props/abandoned-bell-206.png" is "abandoned bell 206". */
export function thingName(sprite: string): string {
  const base = sprite.split('/').pop() ?? sprite;
  return base.replace(/\.png$/i, '').replace(/-/g, ' ').trim() || sprite;
}

/** What the scenes are about: each scene's id, by its time on the narration clock. */
export interface AboutScene {
  id: string;
  startMs: number;
  endMs: number;
}

/**
 * The large things each scene is about, by its id: the drawings (sprites) of every large prop whose kind the words
 * heard over the scene name ("helicopter" holds every helicopter drawn). Every drawing of a named kind is listed, not
 * only those already in the scene: a prop carried on into it is added later. A scene whose words name none is absent.
 * `kindOf`: each large prop's drawing and its kind (largeKindOf of its name and description).
 */
export function thingsAbout(scenes: readonly AboutScene[], words: readonly StageWord[], kindOf: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (!kindOf.size) return out;
  for (const s of scenes) {
    // The words heard over the scene: those whose middle lies inside it (as plan.ts wordsOver).
    const heard = words
      .filter((w) => {
        const mid = (w.startMs + w.endMs) / 2;
        return mid >= s.startMs && mid < s.endMs;
      })
      .map((w) => w.text)
      .join(' ');
    if (!heard.trim()) continue;
    const kinds = largeKindsMentioned(heard);
    if (!kinds.size) continue;
    const sprites = new Set([...kindOf].filter(([, kind]) => kinds.has(kind)).map(([sprite]) => sprite));
    if (sprites.size) out.set(s.id, sprites);
  }
  return out;
}

/**
 * A scene with each prop the shot is about marked `held` (the camera holds it whole as it holds the people, and no later
 * change of camera may cut it off further, motion.ts): those of `about` it can hold (heldBox: standing still, not
 * flying, not riding on a shape, not a piece of the set), and every other prop unmarked (one carried on from a shot
 * about it is not this shot's). The same scene where nothing changes.
 */
export function markHeld(p: RenderStageParams, about: ReadonlySet<string> | undefined, aspect?: SpriteAspect): RenderStageParams {
  let changed = false;
  const props = p.props.map((q) => {
    const held = !!about?.has(q.sprite) && heldBox(q, aspect) !== null;
    if (!!q.held === held) return q;
    changed = true;
    if (held) return { ...q, held: true };
    const { held: _gone, ...rest } = q;
    return rest;
  });
  return changed ? { ...p, props } : p;
}
