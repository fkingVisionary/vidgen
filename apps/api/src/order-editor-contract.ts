import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { MockStorageProvider } from '@docengine/providers';
import { z } from 'zod';
import { inspectOrderMedia, MediaFailure } from './order-media-qa.ts';

// Offline compatibility check for a single-film order. No callback route, worker
// registration, import of customer data, or authority to approve a delivery.
export const EditorTicket = z.strictObject({
  schema: z.literal('studio.editor.v1'),
  workspaceId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).refine(id => id !== 'owner'),
  channelSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,100}$/),
  orderId: z.uuid(), orderVersion: z.int().positive(), productionId: z.uuid(),
  projectId: z.uuid(), storyboardId: z.uuid(), storyboardVersion: z.int().positive(),
  renderId: z.uuid(), assetId: z.uuid(), targetSeconds: z.int().min(60).max(7200).multipleOf(60),
});
export type EditorTicket = z.infer<typeof EditorTicket>;

const Manifest = z.strictObject({
  ticket: EditorTicket,
  checksPassed: z.literal(true),
  contentType: z.literal('video/mp4'),
  sizeBytes: z.int().positive(),
  checksumSha256: z.string().regex(/^[0-9a-f]{64}$/),
  durationMs: z.int().positive(),
});
export type EditorManifest = z.infer<typeof Manifest>;

/** Compare with the studio's retained copy, never a ticket taken from the editor response. */
export function matchEditorManifest(expected: unknown, response: unknown): EditorManifest {
  const ticket = EditorTicket.safeParse(expected);
  const result = Manifest.safeParse(response);
  if (!ticket.success || !result.success) throw new MediaFailure('Invalid editor ticket or incomplete v1 manifest.');
  if (!isDeepStrictEqual(ticket.data, result.data.ticket)) {
    throw new MediaFailure('The editor returned a different production, render or version.');
  }
  return result.data;
}

// Local files only. No storage URLs, paths or FFmpeg options come from either JSON document.
const readFlags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
async function document(path: string) {
  const file = await open(path, readFlags);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > 16_384) throw new MediaFailure('Expected a small JSON document.');
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== stat.size) throw new MediaFailure('The editor document changed.');
    return JSON.parse(buffer.toString('utf8', 0, bytesRead)) as unknown;
  } finally { await file.close(); }
}

/** Read the complete, explicit MP4 via the same streamed, checksum-pinned QA used by order production. */
export async function checkEditorExport(ticketPath: string, manifestPath: string, mp4Path: string) {
  const manifest = matchEditorManifest(await document(ticketPath), await document(manifestPath));
  const file = await open(mp4Path, readFlags);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== manifest.sizeBytes) throw new MediaFailure('The editor file size changed.');
    const storage = new MockStorageProvider();
    storage.getRange = async (_key, start, end, options) => ({
      start, end, size: stat.size, contentType: manifest.contentType,
      body: file.createReadStream({ start, end, signal: options?.signal, autoClose: false }),
    });
    const measured = await inspectOrderMedia(storage, {
      key: 'offline/master.mp4', size: stat.size, checksum: manifest.checksumSha256,
    }, manifest.ticket.targetSeconds);
    if (Math.abs(manifest.durationMs - measured.durationMs) > 150) {
      throw new MediaFailure('The rendered duration disagrees with the editor manifest.');
    }
    return { manifest, measured };
  } finally { await file.close(); }
}
