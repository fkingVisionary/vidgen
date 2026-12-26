import { createHash } from 'node:crypto';
import type { StorageProvider } from '@docengine/providers';
import sharp from 'sharp';
import { headDiscAtOfAlpha } from './pose-scale.ts';
import { needOfPath } from './types.ts';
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
//
// KI-982: a drawing that points, looks or hands something over is drawn either way too, and the stage turns it as if it
// faced right: of story 1's 107 scenes, 14 used one that faces left (in its fourth render), pointing or looking away
// from what it was about. No measure of its outline says which way it faces, but the check of the drawing may have
// recorded it (`faces`): one recorded facing left is mirrored as well. A drawing with no such record is left as it was,
// and, but in a new story, whose drawings are asked for facing right, nobody is turned to a thing in it (facingKnown).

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

/** The way a drawing's check recorded the person facing. */
export type Faces = 'left' | 'right' | 'viewer';

/**
 * KI-982: the way a pose's check record (its row's `qa`) says the person is drawn facing; null where it does not say: a
 * record made before the check was asked, or anything else in the field.
 */
export function facesOf(qa: unknown): Faces | null {
  const faces = qa !== null && typeof qa === 'object' ? (qa as { faces?: unknown }).faces : undefined;
  return faces === 'left' || faces === 'right' || faces === 'viewer' ? faces : null;
}

/**
 * KI-982: keeps the way a pose's record says its person faces, by the drawing's path. Drawn again with no such record,
 * it is no longer known.
 */
export function noteFaces(into: Map<string, Faces>, path: string, qa: unknown): void {
  const faces = facesOf(qa);
  if (faces) into.set(path, faces);
  else into.delete(path);
}

/** Whether a drawing's name says its person goes backwards. */
const goesBackwards = (path: string): boolean =>
  (/([^/]+)\.png$/.exec(path)?.[1] ?? '').split('-').some((w) => BACKWARDS.test(w));

/**
 * KI-982: whether the stage knows which way a pose looks as it draws it (`faces`: its record, facesOf). One recorded
 * facing left is mirrored to face right (headedRight), but for one going backwards, which is left as it is drawn.
 */
export const facingKnown = (path: string, faces: Faces | null | undefined): boolean =>
  !!faces && !(faces === 'left' && goesBackwards(path));

/**
 * A drawing as the stage draws it (KI-858): a person's drawing on the move (movingAs 'walk') drawn heading left,
 * mirrored to head right; null for any other (one heading right or neither way, one not on the move or going
 * backwards, a freeze mid-step, a prop or a set), drawn as it is. `faces` (KI-982, facesOf): a pose recorded facing
 * left is mirrored too; one on the move is, where its outline does not say which way it heads.
 */
export async function headedRight(
  path: string,
  bytes: Uint8Array,
  faces: Faces | null = null,
): Promise<Uint8Array | null> {
  if (goesBackwards(path)) return null;
  const recorded = faces === 'left' && needOfPath(path)?.kind === 'pose';
  if (movingAs(path) !== 'walk') return recorded ? mirrored(bytes) : null;
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = new Uint8Array(info.width * info.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * info.channels + info.channels - 1]!;
  const heading = headingOfAlpha(alpha, info.width, info.height);
  return heading === 'left' || (heading === null && recorded) ? mirrored(bytes) : null;
}

const mirrored = async (bytes: Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(await sharp(bytes).flop().png().toBuffer());

/**
 * KI-982: keeps a mirrored drawing (headedRight) in the channel's library, named from its picture, and returns its key.
 * A render's report lists each file its video was drawn from, and the cold open's clips and the still under a
 * transition are drawn again from that list where the narrator stood over them. The list named the drawing as the
 * library holds it, so there the person faced the other way than in the story.
 */
export async function keepHeaded(
  storage: Pick<StorageProvider, 'head' | 'put'>,
  channelId: string,
  png: Uint8Array,
): Promise<string> {
  const name = createHash('sha256').update(png).digest('hex').slice(0, 32);
  const key = `library/channels/${channelId}/headed/${name}.png`;
  const metadata = { library: channelId, kind: 'headed-right' };
  if (!(await storage.head(key))) await storage.put(key, png, { contentType: 'image/png', metadata });
  return key;
}
