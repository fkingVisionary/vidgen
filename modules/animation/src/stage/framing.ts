import type { RenderStageParams } from '@docengine/core';
import { cameraAt, type CameraPose } from '@docengine/render';

/**
 * No jump at a cut within one place (CUT-5, KI-734).
 *
 * The choreographer frames each shot on its own, so two shots of one place that follow each other could differ by a few
 * percent of zoom or aim: on screen the whole room twitched at the cut. Story 1's hand-made cut fixed every one by hand,
 * in one of three ways: the camera carries on from where the last shot left it, the framing changes plainly (at least
 * 1.3 times wider or tighter, or aimed at another part of the place), or the shots dissolve. The scene builder now
 * does the first: a straight cut to the same place that would change the framing only a little starts on the last
 * shot's framing instead, and the shot's own camera moves (if any) carry on from there. A plain change is kept.
 */
export const FRAMING_CUT = {
  /** A cut that changes the zoom by at least this factor is a plain change of framing. */
  minRatio: 1.3,
  /** Or that moves the picture by at least this share of the frame (either way). */
  minShift: 0.25,
  /** Under this (zoom factor less 1, and share of the frame) the framing is already the same. */
  same: 0.01,
} as const;

/** A cut between two framings of one place that changes them plainly: at least `minRatio` wider or tighter, or aimed `minShift` of the frame elsewhere. */
export const plainChange = (a: CameraPose, b: CameraPose): boolean => {
  const ratio = Math.max(a.zoom, b.zoom) / Math.min(a.zoom, b.zoom);
  const shift = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) * Math.max(a.zoom, b.zoom);
  return ratio >= FRAMING_CUT.minRatio || shift >= FRAMING_CUT.minShift;
};

/** Where a shot of a place left the camera: the place (its set's picture) and the camera at the shot's last moment. */
export interface LastFraming {
  place: string;
  zoom: number;
  x: number;
  y: number;
}

/** The framing a scene ends on, for the next shot of the same place (null: a scene with no set picture). */
export function framingAfter(p: RenderStageParams, sceneMs: number): LastFraming | null {
  const place = p.set.background;
  if (!place || !p.camera.keys.length) return null;
  const c = cameraAt(p.camera.keys, Math.max(0, sceneMs - 1));
  return { place, zoom: c.zoom, x: c.x, y: c.y };
}

/**
 * A scene cut straight from the shot before it: when both show the same place and this one would open on a framing
 * only a little different (under `minRatio` in zoom and `minShift` of the frame in aim), it opens on the last shot's
 * framing; its later camera keys are kept, so a move it makes starts from there. `last` is null after anything else
 * (another place, a scene that is not staged, the story's first scene).
 */
export function continuousFraming(p: RenderStageParams, last: LastFraming | null): { params: RenderStageParams; notes: string[] } {
  const first = p.camera.keys[0];
  if (!last || !first || p.set.background !== last.place) return { params: p, notes: [] };
  if (plainChange(first, last)) return { params: p, notes: [] };
  const ratio = Math.max(first.zoom, last.zoom) / Math.min(first.zoom, last.zoom);
  const shift = Math.max(Math.abs(first.x - last.x), Math.abs(first.y - last.y)) * Math.max(first.zoom, last.zoom);
  if (ratio - 1 < FRAMING_CUT.same && shift < FRAMING_CUT.same) return { params: p, notes: [] };
  const keys = [{ ...first, zoom: last.zoom, x: last.x, y: last.y }, ...p.camera.keys.slice(1)];
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return {
    params: { ...p, camera: { ...p.camera, keys } },
    notes: [`opens on the last shot's framing of this place: a cut to the same place that changed the zoom by ${pct(ratio - 1)} and the aim by ${pct(shift)} of the frame reads as a jump (KI-734)`],
  };
}
