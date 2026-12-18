import sharp from 'sharp';
import { headDiscAtOfAlpha } from './pose-scale.ts';
import { movingAs } from './walking.ts';

// ── A drawing on the move heads the way it goes (KI-858) ─────────────────────────────────────────────────────────
//
// The stage takes every drawing to face right: someone walking on from the right, or off to the left, is mirrored
// (places.ts walkOn: `flip = side === 'right'`). A drawing on the move is drawn heading whichever way its picture came
// out: story 1's newsroom colleague is drawn jogging to the left, so mirrored to jog on from the right they ran
// backwards onto the stage, and unmirrored to jog off to the right they ran backwards off it (SH082, 0.5 s and 1.2 s).
// Each drawing on the move is measured as it is fetched, and one drawn heading left is mirrored, so it heads right as
// the stage takes it to. A figure on the move standing on one foot heads the way that foot is from its head (a
// runner's planted foot is under and ahead of them, the other kicked up behind); one with both feet on the ground, or
// its one foot under its head, is drawn facing the viewer, stepping either way, and is left as it is. One drawn walking
// backwards faces away from the way it goes, which the stage cannot tell: it is left as it is too.

/** A word of a pose's key that names going backwards: its figure faces away from the way it goes. */
const BACKWARDS = /^(?:backward|backwards|reverse|reversing)$/;
/** Opaque enough to be the figure (alpha 0-255). */
const SOLID = 128;
/** The rows at the figure's foot, as a share of its height, that its feet on the ground reach. */
const GROUND = 0.02;
/** Feet on the ground wider apart than this share of the figure's height are both on it: a stance facing the viewer. */
export const ONE_FOOT = 0.12;
/** A foot on the ground nearer the head than this share of the figure's height is under it: no way is ahead. */
export const LEAD = 0.03;

/**
 * Which way a figure on the move is drawn heading, from its alpha: 'left' or 'right' where it stands on one foot
 * (its feet on the ground ONE_FOOT of its height across or less), the way that foot is from its head's middle (the
 * largest disc in its head, headDiscAtOfAlpha) by LEAD of its height or more; null where both feet are on the ground,
 * the foot is under the head, or there is no figure or head.
 */
export function headingOfAlpha(alpha: Uint8Array, width: number, height: number): 'left' | 'right' | null {
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x]! <= SOLID) continue;
      if (y < top) top = y;
      bottom = y;
      break;
    }
  }
  if (bottom < 0) return null;
  const tall = bottom - top + 1;
  const feet: number[] = [];
  for (let x = 0; x < width; x++) {
    for (let y = bottom; y >= bottom - GROUND * tall; y--) {
      if (alpha[y * width + x]! > SOLID) {
        feet.push(x);
        break;
      }
    }
  }
  const head = headDiscAtOfAlpha(alpha, width, height);
  if (!head || !feet.length || (feet[feet.length - 1]! - feet[0]!) / tall > ONE_FOOT) return null;
  const lead = (feet.reduce((s, x) => s + x, 0) / feet.length - head.x) / tall;
  return Math.abs(lead) < LEAD ? null : lead < 0 ? 'left' : 'right';
}

/**
 * A drawing as the stage draws it (KI-858): a person's drawing on the move (movingAs 'walk') drawn heading left,
 * mirrored to head right; null for any other (one heading right or neither way, one not on the move or going
 * backwards, a freeze mid-step, a prop or a set), drawn as it is.
 */
export async function headedRight(path: string, bytes: Uint8Array): Promise<Uint8Array | null> {
  if (movingAs(path) !== 'walk' || (/([^/]+)\.png$/.exec(path)?.[1] ?? '').split('-').some((w) => BACKWARDS.test(w))) return null;
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = new Uint8Array(info.width * info.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * info.channels + info.channels - 1]!;
  if (headingOfAlpha(alpha, info.width, info.height) !== 'left') return null;
  return new Uint8Array(await sharp(bytes).flop().png().toBuffer());
}
