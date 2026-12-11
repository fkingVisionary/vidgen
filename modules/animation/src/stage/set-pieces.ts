import { createHash } from 'node:crypto';
import type { StorageProvider } from '@docengine/providers';
import { cutout, estimateDepth } from '@docengine/providers/vision';
import sharp from 'sharp';
import { z } from 'zod';
import { PIECES_VERSION, cutPieces, pieceName, pieceSolids, type SetRaster } from './pieces.ts';
import type { SetPiece, SetSurfaces } from './surfaces.ts';

/**
 * A set's pieces for a render (KI-787, pieces.ts): cut from its picture by the local vision models, each piece's
 * picture kept in the channel's library beside a note of the cut, so a picture is cut once: the next render of it reads
 * the note and runs no model. A cut is the picture's, its reading's (the solid things at its people's feet, and the
 * floors they stand on) and the code's: the note is named from all three, so a picture drawn again, a set read again
 * or a change to the cut is cut again.
 */

/** The models' reading of a picture, each a PNG of its size: what is a thing (the cut-out's alpha), how near each pixel is (grey, near = bright). */
export interface SetVision {
  mask(picture: Uint8Array): Promise<Uint8Array>;
  depth(picture: Uint8Array): Promise<Uint8Array>;
}

/** The local models (packages/providers' vision tools): no call to pay for. */
export const LOCAL_VISION: SetVision = { mask: (picture) => cutout(picture), depth: (picture) => estimateDepth(picture) };

const Box = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() });
const Note = z.object({
  v: z.literal(PIECES_VERSION),
  pieces: z.array(z.object({ solid: z.object({ label: z.string(), y: z.number(), x0: z.number(), x1: z.number() }), floor: z.string().nullable(), box: Box, name: z.string().regex(/^[a-z0-9-]+$/), key: z.string() })),
  notes: z.array(z.string()),
});
type Note = z.infer<typeof Note>;

export interface SetPieces {
  /** The pieces, each picture at a path of the render's public directory (pieces/<set>/…). */
  pieces: SetPiece[];
  /** Each piece picture's path → its key in storage. */
  files: Map<string, string>;
  /** Why a solid thing worth a piece has none (pieces.ts cutPieces). */
  notes: string[];
  /** Read from the note of an earlier cut: no model was run. */
  stored: boolean;
}

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

/** The library's folder of a channel's pieces. */
const folderOf = (channelId: string) => `library/channels/${channelId}/pieces`;

/** The picture read as the cut reads it: its pixels, the mask and the depth map at its size. */
export async function setRasterOf(picture: Uint8Array, vision: SetVision = LOCAL_VISION): Promise<SetRaster> {
  const { data: rgba, info } = await sharp(picture).toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`the picture reads as ${info.channels} channels, not 4`);
  const { width, height } = info;
  const one = async (png: Uint8Array, channel: 0 | 3, what: string) => {
    const { data, info: o } = await sharp(png).ensureAlpha().extractChannel(channel).raw().toBuffer({ resolveWithObject: true });
    if (o.width !== width || o.height !== height || o.channels !== 1) throw new Error(`the ${what} is ${o.width}×${o.height}×${o.channels}, not the picture's ${width}×${height}`);
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  };
  const object = await one(await vision.mask(picture), 3, 'mask');
  const depth = await one(await vision.depth(picture), 0, 'depth map');
  return { width, height, rgba: new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength), object, depth };
}

/**
 * A set's pieces (see above), from the note of an earlier cut of the same picture, reading and code, or cut now (the
 * models run on the picture, the pieces' pictures and the note stored). None, with no model run, where its reading has
 * no solid thing worth a piece.
 */
export async function setPiecesOf(a: {
  channelId: string;
  /** The set's key in the cast (its path's name: cast/sets/<set>.png). */
  set: string;
  /** Its picture's key in storage: what is cut. */
  pictureKey: string;
  /** Its picture's bytes (read only where it is cut). */
  picture: () => Promise<Uint8Array>;
  surfaces: SetSurfaces | null;
  storage: StorageProvider;
  /** The frame's width over its height. */
  aspect: number;
  vision?: SetVision;
}): Promise<SetPieces> {
  const solids = pieceSolids(a.surfaces);
  if (!solids.length) return { pieces: [], files: new Map(), notes: [], stored: false };
  const folder = folderOf(a.channelId);
  const noteKey = `${folder}/cut-${sha(JSON.stringify({ v: PIECES_VERSION, picture: a.pictureKey, aspect: a.aspect, solids })).slice(0, 32)}.json`;
  if (await a.storage.head(noteKey)) {
    // A note that cannot be read is cut again (and written again).
    const read = Note.safeParse(parseJson(Buffer.from(await a.storage.get(noteKey)).toString('utf8')));
    if (read.success) return fromNote(read.data, a.set, true);
  }
  const raster = await setRasterOf(await a.picture(), a.vision);
  const { cuts, notes } = cutPieces(raster, a.surfaces, a.aspect);
  const pieces: Note['pieces'] = [];
  for (const [i, c] of cuts.entries()) {
    const png = new Uint8Array(await sharp(Buffer.from(c.rgba.buffer, c.rgba.byteOffset, c.rgba.byteLength), { raw: { width: c.px.w, height: c.px.h, channels: 4 } }).png().toBuffer());
    const hash = sha(png).slice(0, 32);
    const key = `${folder}/${hash}.png`;
    if (!(await a.storage.head(key))) await a.storage.put(key, png, { contentType: 'image/png', metadata: { library: a.channelId, set: a.set } });
    pieces.push({ solid: c.solid, floor: c.floor, box: c.box, name: `${pieceName(c, i)}-${hash.slice(0, 8)}`, key });
  }
  const note: Note = { v: PIECES_VERSION, pieces, notes };
  await a.storage.put(noteKey, JSON.stringify(note), { contentType: 'application/json', metadata: { library: a.channelId, set: a.set } });
  return fromNote(note, a.set, false);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function fromNote(note: Note, set: string, stored: boolean): SetPieces {
  const files = new Map<string, string>();
  const pieces = note.pieces.map((p) => {
    const sprite = `pieces/${set}/${p.name}.png`;
    files.set(sprite, p.key);
    return { solid: p.solid, floor: p.floor, box: p.box, sprite };
  });
  return { pieces, files, notes: note.notes, stored };
}
