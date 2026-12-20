import { episodeCamera, partRevisionSchema, type PartRevision, type StudioBoard } from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { z } from 'zod';
import { previousRehearsal } from './billing-delivery.ts';
import { Creative } from './order-creative.ts';

const receipt = z.object({
  version: z.int().positive(), requestId: z.uuid().optional(),
  partRevision: partRevisionSchema.optional(),
});
const invalid = () => new ConflictError('The story history does not match this preview. Ask the studio to check production.');

export function checkPartRevision(board: StudioBoard, edit: PartRevision, seconds: number) {
  const episode = board.episode;
  const part = episode?.parts[edit.index];
  if (!part || !episode || episode.parts.length < 2 || episode.minutes * 60 !== seconds) {
    throw new ConflictError('Select one part of the current multi-part rehearsal.');
  }
  const current = episodeCamera(part);
  if (current?.shot === edit.shot && current.motion === edit.motion) {
    throw new ConflictError('Choose a different framing or camera movement for this part.');
  }
  return part.seconds;
}

// Replay only the approved buyer's camera instructions onto a fresh parsed
// board. The original quoted creative, approved length and captions stay pinned.
// A missing revision must never quietly turn into an unpriced full render.
export async function revisedBoard(db: Tx, order: BillingOrder, board: StudioBoard) {
  const version = order.revisionsUsed;
  if (!version || !board.episode || order.kind !== 'EPISODE' || order.fulfillmentMode !== 'rehearsal') return {};
  const events = await db.billingOrderEvent.findMany({
    where: { orderId: order.id, actorId: order.memberId, action: 'REVISION_REQUESTED' },
    select: { details: true }, take: 51,
  });
  const seen = new Set<number>();
  const edits = events.map(({ details }) => receipt.parse(details))
    .filter(row => row.version <= version).sort((a, b) => a.version - b.version);
  let latest: PartRevision | undefined;
  for (const row of edits) {
    if (seen.has(row.version)) throw invalid();
    seen.add(row.version);
    const edit = row.partRevision;
    if (!edit) continue;
    if (!row.requestId) throw invalid();
    checkPartRevision(board, edit, order.targetSeconds);
    Object.assign(board.episode.parts[edit.index]!, { shot: edit.shot, motion: edit.motion });
    if (row.version === version) latest = edit;
  }
  if (seen.size !== version) throw invalid();
  return latest ? { partRevision: latest } : {};
}

export type PartSource = {
  index: number;
  seconds: number;
  master: { key: string; checksum: string; size: number };
};

// Authorise the source from database identities. No asset ID, timestamp,
// storage key, runtime or price is ever taken from the revision payload.
export async function planRehearsal(db: Tx, order: BillingOrder, version: number) {
  if (!order.revisionsUsed || order.kind !== 'EPISODE' || !order.creative) return {};
  const board = Creative.parse(order.creative).board;
  if (!board?.episode) return {};
  if (version !== order.revisionsUsed + 1 || order.fulfillmentMode !== 'rehearsal') throw invalid();
  const { partRevision } = await revisedBoard(db, order, board);
  if (!partRevision) return { board };
  const { index } = partRevision;
  const master = await previousRehearsal(db, order.id, version - 1, order.targetSeconds);
  return { board, reuse: { index, seconds: board.episode.parts[index]!.seconds, master } satisfies PartSource };
}
