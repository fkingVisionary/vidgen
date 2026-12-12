import { createHash } from 'node:crypto';
import type { StorageProvider } from '@docengine/providers';
import { PAPER_GAPS_VERSION, estimateDepth, findPaperGaps, type DepthReader, type GapReader, type GapVerdict } from '@docengine/providers/vision';
import { z } from 'zod';

/**
 * A drawing's paper gaps cleared for a render (KI-725, providers' vision/gaps.ts): white paper the drawing encloses
 * (between an arm and the body, inside a bag's handle) made transparent, so the set shows through it. Read by the local
 * depth model once per drawing: the cleared picture and a note of the reading are kept in the channel's library, so
 * the next render of the drawing reads the note and runs no model. The drawing itself is never changed: a render draws
 * the cleared copy.
 *
 * With a reader (a vision model, gap-reader.ts; off unless the render is given one), what the depth model leaves white
 * is asked about once per drawing too: the note says which reader read the drawing through, so the next render asks
 * nothing. A drawing whose note no such reader read through (written before the reader was on, under another version
 * of its question, or while a question went unanswered) is read again, once. With no reader, a note is used as it is,
 * whatever cleared the paper in it.
 */

/** The longer side the depth model reads a drawing at: a standing person about twice as finely as a square read. */
export const GAPS_DEPTH_SIDE = 952;

/** The local depth model, at the drawing's own shape (packages/providers' vision tools): no call to pay for. */
export const LOCAL_DEPTH: DepthReader = (picture) => estimateDepth(picture, { longSide: GAPS_DEPTH_SIDE });

const Box = z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number(), area: z.number() });
type Box = z.infer<typeof Box>;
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
  /**
   * The reader that read the drawing through (every question answered): the version of its question, the regions it
   * was asked about and those it called paper. Absent: no reader has.
   */
  reader: z.object({ v: z.number().int(), asked: z.number().int().nonnegative(), gaps: z.number().int().nonnegative() }).optional(),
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
  /**
   * The reader's part in a reading made now: the regions it was asked about, those it called paper (cleared), those it
   * gave no answer for (the drawing is asked about again another time) and its verdicts by region. Null where no reader
   * was given, or the note of an earlier reading was used.
   */
  reader: { asked: number; gaps: number; unanswered: number; verdicts: (Box & { verdict: GapVerdict })[] } | null;
}

/** A reader of what the depth model leaves white, and the version of its question (a note of another version is read again). */
export interface DrawingReader {
  version: number;
  ask: GapReader;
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
  /** Asked about what the depth model leaves white (none: only the depth model's tests clear). */
  reader?: DrawingReader;
}): Promise<DrawingGaps> {
  const noteKey = gapsNoteKey(a.channelId, a.drawingKey);
  if (await a.storage.head(noteKey)) {
    // A note that cannot be read is read again (and written again).
    const read = Note.safeParse(parseJson(Buffer.from(await a.storage.get(noteKey)).toString('utf8')));
    // With a reader, so is a note this reader did not read through.
    const through = !a.reader || (read.success && read.data.reader?.v === a.reader.version);
    if (read.success && through && read.data.from === a.drawingKey && (read.data.key === null || (await a.storage.head(read.data.key)))) {
      return { key: read.data.key ?? a.drawingKey, bytes: null, cleared: read.data.cleared.length, stored: true, read: false, reader: null };
    }
  }
  const bytes = await a.drawing();
  const gaps = await findPaperGaps(bytes, { depth: a.depth ?? LOCAL_DEPTH, ...(a.reader ? { reader: a.reader.ask } : {}) });
  const box = ({ x0, y0, x1, y1, area }: Box): Box => ({ x0, y0, x1, y1, area });
  const cleared = gaps.regions.filter((r) => r.cleared).map(box);
  let key: string | null = null;
  if (gaps.png) {
    key = `${folderOf(a.channelId)}/${sha(gaps.png).slice(0, 32)}.png`;
    if (!(await a.storage.head(key))) await a.storage.put(key, gaps.png, { contentType: 'image/png', metadata: { library: a.channelId, kind: 'paper-gaps' } });
  }
  // A reader that answered every question has read the drawing through; one that has not is asked again another time.
  const through = a.reader && gaps.reader && gaps.reader.unanswered === 0 ? { reader: { v: a.reader.version, asked: gaps.reader.asked, gaps: gaps.reader.gaps } } : {};
  const note: Note = { v: PAPER_GAPS_VERSION, from: a.drawingKey, key, cleared, regions: gaps.regions.length, ...through };
  await a.storage.put(noteKey, JSON.stringify(note), { contentType: 'application/json', metadata: { library: a.channelId, kind: 'paper-gaps' } });
  const reader = gaps.reader ? { ...gaps.reader, verdicts: gaps.regions.flatMap((r) => (r.reader ? [{ ...box(r), verdict: r.reader }] : [])) } : null;
  return { key: key ?? a.drawingKey, bytes: gaps.png ?? bytes, cleared: cleared.length, stored: false, read: gaps.read, reader };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
