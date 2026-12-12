import type { RenderStageParams } from '@docengine/core';
import { flightSpans } from './flight.ts';
import { flies } from './rules.ts';

/**
 * A shot left empty (KI-799).
 *
 * A stage scene can reach the render with its set alone: its only people are never shown (KI-728), the cast person
 * staged in it plays nobody of the shot (KI-793), its people could not be drawn (KI-616), or the choreographer staged
 * none and the re-staging did no better. Where the channel wants people in every shot the 'people' check says so
 * (staging.ts), and the shot shipped as it was: a place with nobody and nothing in it and the narrator small in his
 * corner, which reads as a mistake (the owner, 2026-12-12, on story 1's depot yard: "a few empty scenes like this one
 * ... it's looking really strange").
 *
 * So what a shot shows of the story is measured here, on the scenes as built, for every channel:
 *
 * - storyShare: the share of a scene a person, an object or words of the story are in the picture for.
 * - leftEmpty: under STORY_MIN_SHARE of it, the shot is left empty.
 *
 * The narrator's planner reads it (narrator.ts): a shot left empty is his to present, so he takes no optional
 * step-aside in it and steps in large for it where the channel has his modes; the render's report counts the shots
 * left empty and those he presents.
 */

/** "For most of the shot": a shot showing something of the story for less than this share of it is left empty (the people rule's PEOPLE_MIN_SHARE). */
export const STORY_MIN_SHARE = 0.5;

type Shown = Pick<RenderStageParams, 'actors' | 'props' | 'pops' | 'shapes'> & Partial<Pick<RenderStageParams, 'camera'>>;

/**
 * The share of a scene something of the story is on screen for: a person from their entrance to their exit, an
 * object from its first key on (a piece cut from the set is the set's own; a thing that flies, KI-802, while the
 * camera shows it), words from when they pop to when they go, a drawn shape for the whole scene.
 */
export function storyShare(p: Shown, sceneMs: number): number {
  if (sceneMs <= 0) return 0;
  if (p.shapes.length) return 1;
  const spans = [
    ...p.actors.map((a) => [a.enter.atMs, a.exit?.atMs ?? sceneMs] as const),
    ...p.props.filter((x) => !x.piece).flatMap((x) => (flies(x) ? flightSpans(x, sceneMs, p.camera?.keys) : [[x.keys[0]!.atMs, sceneMs] as const])),
    ...p.pops.map((x) => [x.atMs, x.untilMs ?? sceneMs] as const),
  ]
    .map(([s, e]) => [Math.max(0, s), Math.min(sceneMs, e)] as const)
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  let on = 0;
  let end = -1;
  for (const [s, e] of spans) {
    if (e <= end) continue;
    on += e - Math.max(s, end);
    end = e;
  }
  return on / sceneMs;
}

/** A shot left empty: its set alone for most of it. */
export const leftEmpty = (p: Shown, sceneMs: number): boolean => storyShare(p, sceneMs) < STORY_MIN_SHARE;
