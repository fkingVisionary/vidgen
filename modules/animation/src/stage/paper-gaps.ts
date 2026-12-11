import { createHash } from 'node:crypto';
import type { StorageProvider } from '@docengine/providers';
import { PAPER_GAPS_VERSION, estimateDepth, findPaperGaps, type DepthReader } from '@docengine/providers/vision';
import { z } from 'zod';

/**
 * A drawing's paper gaps cleared for a render (KI-725, providers' vision/gaps.ts): white paper the drawing encloses
 * (between an arm and the body, inside a bag's handle) made transparent, so the set shows through it. Read by the local
 * depth model once per drawing: the cleared picture and a note of the reading are kept in the channel's library, so
 * the next render of the drawing reads the note and runs no model. The drawing itself is never changed: a render draws
 * the cleared copy.
 */

/** The longer side the depth model reads a drawing at: a standing person about twice as finely as a square read. */
export const GAPS_DEPTH_SIDE = 952;

/** The local depth model, at the drawing's own shape (packages/providers' vision tools): no call to pay for. */
export const LOCAL_DEPTH: DepthReader = (picture) => estimateDepth(picture, { longSide: GAPS_DEPTH_SIDE });

const Box = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number(), area: z.number() });
const Note = z.object({
  v: z.literal(PAPER_GAPS_VERSION),
  /** The drawing read. */
  from: z.string(),
  /** Its cleared copy; null where nothing was cleared (the drawing is drawn as it is). */
  key: z.string().nullable(),
  /** The paper cleared, each region's box in the drawing's pixels. */
  cleared: z.array(Box),
  /** The near-white regions read (cleared or kept). */
  regions: z.number().int().nonnegative(),
});
type Note = z.infer<typeof Note>;

export interface DrawingGaps {
  /** What a render draws: the drawing's cleared copy, or the drawing itself where nothing was cleared. */
  key: string;
  /** Its bytes where read now (so a render need not fetch them again); null where read from a note. */
  bytes: Uint8Array | null;
  /** The paper regions cleared. */
  cleared: number;
  /** Read from the note of an earlier reading of the same drawing: no model run. */
  stored: boolean;
  /** Whether the depth model ran (a drawing with no enclosed near-white region needs none). */
  read: boolean;
}

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

/** The library's folder of a channel's cleared drawings. */
const folderOf = (channelId: string) => `library/channels/${channelId}/gaps`;

/** The note of a drawing's reading: named from the drawing and the code, so a change to what is cleared reads it again. */
export const gapsNoteKey = (channelId: string, drawingKey: string) => `${folderOf(channelId)}/read-${sha(JSON.stringify({ v: PAPER_GAPS_VERSION, drawing: drawingKey })).slice(0, 32)}.json`;

/**
 * The picture a render draws for a drawing: from the note of an earlier reading, or read now (the depth model where
 * the drawing encloses near-white regions; the cleared copy and the note stored).
 */
export async function drawingGapsOf(a: {
  channelId: string;
  /** The drawing's key in storage. */
  drawingKey: string;
  /** Its bytes (read only where it is read now). */
  drawing: () => Promise<Uint8Array>;
  storage: StorageProvider;
  depth?: DepthReader;
}): Promise<DrawingGaps> {
  const noteKey = gapsNoteKey(a.channelId, a.drawingKey);
  if (await a.storage.head(noteKey)) {
    // A note that cannot be read is read again (and written again).
    const read = Note.safeParse(parseJson(Buffer.from(await a.storage.get(noteKey)).toString('utf8')));
    if (read.success && read.data.from === a.drawingKey && (read.data.key === null || (await a.storage.head(read.data.key)))) {
      return { key: read.data.key ?? a.drawingKey, bytes: null, cleared: read.data.cleared.length, stored: true, read: false };
    }
  }
  const bytes = await a.drawing();
  const gaps = await findPaperGaps(bytes, { depth: a.depth ?? LOCAL_DEPTH });
  const cleared = gaps.regions.filter((r) => r.cleared).map(({ x0, y0, x1, y1, area }) => ({ x0, y0, x1, y1, area }));
  let key: string | null = null;
  if (gaps.png) {
    key = `${folderOf(a.channelId)}/${sha(gaps.png).slice(0, 32)}.png`;
    if (!(await a.storage.head(key))) await a.storage.put(key, gaps.png, { contentType: 'image/png', metadata: { library: a.channelId, kind: 'paper-gaps' } });
  }
  const note: Note = { v: PAPER_GAPS_VERSION, from: a.drawingKey, key, cleared, regions: gaps.regions.length };
  await a.storage.put(noteKey, JSON.stringify(note), { contentType: 'application/json', metadata: { library: a.channelId, kind: 'paper-gaps' } });
  return { key: key ?? a.drawingKey, bytes: gaps.png ?? bytes, cleared: cleared.length, stored: false, read: gaps.read };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
