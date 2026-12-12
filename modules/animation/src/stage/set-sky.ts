import { createHash } from 'node:crypto';
import type { StorageProvider } from '@docengine/providers';
import { estimateDepth } from '@docengine/providers/vision';
import sharp from 'sharp';
import { z } from 'zod';
import { SKY, skyOf, tailFront, type SetSky } from './flight.ts';

/**
 * What flight reads from the cast's pictures (KI-802, flight.ts).
 *
 * A set's open sky: measured from its picture by the local depth model (no call to pay for), the measure kept in the
 * channel's library as a note, so a picture is read once: the next render of it reads the note and runs no model. A
 * measure is the picture's and the rule's: the note is named from both, so a picture drawn again or a change to the
 * rule is measured again.
 *
 * Which way a helicopter's drawing faces: read from its shape (tailFront), with no model at all.
 */

/** The measure's version: raised where the note's shape or the reading of the depth map changes (the rule's numbers are in the note's name). */
export const SKY_VERSION = 1;

const Note = z.object({ v: z.literal(SKY_VERSION), sky: z.object({ bottom: z.number().min(0).max(1), open: z.number().min(0).max(1) }).nullable() });
type Note = z.infer<typeof Note>;

/** How near each pixel of a picture is: a PNG of its size, grey, near = bright (packages/providers' estimateDepth). */
export type DepthOf = (picture: Uint8Array) => Promise<Uint8Array>;

export interface SkyRead {
  /** The picture's open sky; null: it shows none. */
  sky: SetSky | null;
  /** Read from the note of an earlier measure: no model was run. */
  stored: boolean;
}

const sha = (b: string) => createHash('sha256').update(b).digest('hex');

/** The library's folder of a channel's sky notes. */
const folderOf = (channelId: string) => `library/channels/${channelId}/sky`;

/** The open sky of a picture (skyOf), by the depth model's reading of it. */
export async function skyRead(picture: Uint8Array, depth: DepthOf = estimateDepth): Promise<SetSky | null> {
  const { data, info } = await sharp(await depth(picture)).ensureAlpha().extractChannel(0).raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 1) throw new Error(`the depth map reads as ${info.channels} channels, not 1`);
  return skyOf(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), info.width, info.height);
}

/**
 * A set's open sky (see above), from the note of an earlier measure of the same picture by the same rule, or measured
 * now (the depth model runs on the picture, the note stored).
 */
export async function setSkyOf(a: {
  channelId: string;
  /** The set's key in the cast (its path's name: cast/sets/<set>.png). */
  set: string;
  /** Its picture's key in storage: what is measured. */
  pictureKey: string;
  /** Its picture's bytes (read only where it is measured). */
  picture: () => Promise<Uint8Array>;
  storage: StorageProvider;
  depth?: DepthOf;
}): Promise<SkyRead> {
  const noteKey = `${folderOf(a.channelId)}/sky-${sha(JSON.stringify({ v: SKY_VERSION, picture: a.pictureKey, rule: SKY })).slice(0, 32)}.json`;
  if (await a.storage.head(noteKey)) {
    // A note that cannot be read is measured again (and written again).
    const read = Note.safeParse(parseJson(Buffer.from(await a.storage.get(noteKey)).toString('utf8')));
    if (read.success) return { sky: read.data.sky, stored: true };
  }
  const sky = await skyRead(await a.picture(), a.depth);
  const note: Note = { v: SKY_VERSION, sky };
  try {
    await a.storage.put(noteKey, JSON.stringify(note), { contentType: 'application/json', metadata: { library: a.channelId, set: a.set } });
  } catch {
    // A note that cannot be written costs the next render its measuring again, never this one its measure.
  }
  return { sky, stored: false };
}

/** Which way a helicopter's drawing faces by its shape (tailFront, on its picture's alpha); undefined: its shape does not say. */
export async function drawnFront(picture: Uint8Array): Promise<'left' | 'right' | undefined> {
  const { data, info } = await sharp(picture).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
  return tailFront(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), info.width, info.height);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
