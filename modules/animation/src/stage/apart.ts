import { RENDER_LIMITS, type RenderStageParams, type StageActor, type StageMotion } from '@docengine/core';
import { actorMotionAt, facingAt, poseIndexAt, poseShiftOf } from '@docengine/render';
import type { SpriteAspect } from './motion.ts';
import { FRAME_ASPECT, halfWidth } from './rules.ts';
import { MOST_OVERLAP } from './spacing.ts';

/**
 * No two of the story's people stand over each other (APART-1, KI-885), as the viewer sees them: frame by frame, each
 * person's drawing where the stage draws it (walking on, across or off included), its pose at its size and moved as
 * the head is kept.
 *
 * The spacing (spacing.ts) keeps the people on stage together apart by their drawings' real widths, squeezed at worst
 * to MOST_OVERLAP of the narrower where there is no room; where even that leaves no room it moves no one, and the
 * people stand where the choreographer put them. Story 1's eighth render, staged afresh in 17 places where its seventh
 * had 30, came back to the owner with "lots of characters overlapping"; the render's checks said nothing of it: none
 * of them measured it. This is that measure: a pair over more than MOST_OVERLAP of the narrower drawing (past anything
 * the spacing allows) for APART_MS or more. It is one of the channel's staging rules: a shot that breaks it before
 * the render is staged again with the reason (the choreographer gives the people room, or stages fewer at once), and
 * what is left after the re-staging fails the render's checks, never passing silently.
 *
 * Only two people standing in one row are counted: one whose feet are more than half the smaller person's height above
 * or below the other's stands on another floor or far behind them (a judge on the raised bench, a crowd's back row).
 */

/** The share of the narrower drawing two people may overlap by (the spacing's squeeze limit). */
export const APART_SHARE = MOST_OVERLAP;
/** How long two people may stand over each other before it counts (a walk past someone is not counted). */
export const APART_MS = 500;
/** How often a shot is looked at (ms). */
export const APART_STEP_MS = 100;

/** Two people who stand over each other in a shot: their ids, for how long at a stretch (ms), by how much at most, and from when. */
export interface OverPair {
  a: string;
  b: string;
  ms: number;
  share: number;
  fromMs: number;
}

interface Drawn {
  l: number;
  r: number;
  feet: number;
  h: number;
}

/** Where a person's drawing is across the frame at a time (shares of the frame's width), or null while it is not drawn. */
function drawnAt(a: StageActor, ms: number, aspect: SpriteAspect | undefined, motion: StageMotion): Drawn | null {
  const fps = RENDER_LIMITS.fps;
  const frame = Math.round((ms * fps) / 1000);
  // Width and height in px of a 16:9 frame 1000 px tall: actorMotionAt's offsets come back in its px.
  const H = 1000;
  const W = H * FRAME_ASPECT;
  const m = actorMotionAt(a, frame, fps, motion, W, H);
  // Not drawn, or popping up or shrinking away (under half their size): not standing anywhere yet.
  if (!m || m.scale < 0.5) return null;
  const pose = a.poses[poseIndexAt(a.poses, ms)]!;
  const h = a.height * (pose.scale ?? 1) * m.scale;
  const shape = aspect?.(pose.sprite);
  const half = shape ? (h * shape) / FRAME_ASPECT / 2 : halfWidth({ height: h });
  const c = a.x + m.dx / W + poseShiftOf(pose, a.height, facingAt(a, ms)) / FRAME_ASPECT;
  if (c + half <= 0 || c - half >= 1) return null;
  return { l: c - half, r: c + half, feet: a.y + m.dy / H, h };
}

/** How much of the narrower of two drawings the other covers (0 where they stand in different rows). */
function overShare(x: Drawn, y: Drawn): number {
  if (Math.abs(x.feet - y.feet) > 0.5 * Math.min(x.h, y.h)) return 0;
  const over = Math.min(x.r, y.r) - Math.max(x.l, y.l);
  return over > 0 ? over / Math.min(x.r - x.l, y.r - y.l) : 0;
}

/**
 * The pairs of a shot's people who stand over each other (APART-1): more than APART_SHARE of the narrower drawing for
 * APART_MS or more at a stretch, each with its longest stretch, the most it reached then, and when that began.
 */
export function peopleOver(p: Pick<RenderStageParams, 'actors'>, sceneMs: number, o: { aspect?: SpriteAspect; motion?: StageMotion } = {}): OverPair[] {
  const people = p.actors;
  if (people.length < 2 || sceneMs <= 0) return [];
  const motion = o.motion ?? 'cartoon';
  const runs = new Map<string, { from: number; most: number; best: OverPair | null }>();
  const key = (i: number, j: number) => `${i}|${j}`;
  for (let ms = 0; ms <= sceneMs; ms += APART_STEP_MS) {
    const drawn = people.map((a) => drawnAt(a, ms, o.aspect, motion));
    for (let i = 0; i < people.length; i++) {
      for (let j = i + 1; j < people.length; j++) {
        const x = drawn[i];
        const y = drawn[j];
        const share = x && y ? overShare(x, y) : 0;
        const run = runs.get(key(i, j)) ?? { from: -1, most: 0, best: null };
        if (share > APART_SHARE) {
          if (run.from < 0) [run.from, run.most] = [ms, 0];
          run.most = Math.max(run.most, share);
          const long = ms - run.from + APART_STEP_MS;
          if (long >= APART_MS && (!run.best || long >= run.best.ms)) run.best = { a: people[i]!.id, b: people[j]!.id, ms: Math.min(long, sceneMs - run.from), share: Math.round(run.most * 100) / 100, fromMs: run.from };
        } else run.from = -1;
        runs.set(key(i, j), run);
      }
    }
  }
  return [...runs.values()].flatMap((r) => (r.best ? [r.best] : []));
}

/** Who an actor is, as the reasons name them: their label, or their character (the key their drawings are filed under), and their id. */
export function whoIs(a: Pick<StageActor, 'id' | 'label' | 'poses'> | undefined, id: string): string {
  if (!a) return id;
  if (a.label) return `${a.label} (${id})`;
  const filed = /(?:^|\/)characters\/([^/]+)\//.exec(a.poses[0]?.sprite ?? '')?.[1];
  return filed ? `${filed} (${id})` : id;
}

/**
 * Why a shot breaks the rule (APART-1), the fix it is sent back with: who stands over whom, by how much and for how
 * long, and how to stage it so they do not. What is wrong comes before the first ":" (the Judge's card names it).
 */
export function apartReason(pairs: readonly OverPair[], p: Pick<RenderStageParams, 'actors'>): string {
  const who = (id: string) => whoIs(p.actors.find((a) => a.id === id), id);
  const what = pairs.map((x) => `${who(x.a)} and ${who(x.b)} stand over each other (up to ${Math.round(x.share * 100)}% of the narrower drawing, for ${(x.ms / 1000).toFixed(1)} s from ${(x.fromMs / 1000).toFixed(1)} s)`);
  return `${what.join('; ')}: there is not room in this set for everyone you put on at once; give each person their own spot across the set (spread them wide, x at least 0.2 apart), or stage fewer of them on at the same time (one comes on as another goes off)`;
}
