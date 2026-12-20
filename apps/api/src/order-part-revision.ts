import {
  episodeCamera, episodeScriptLimit, partRevisionSchema, scriptRevisionSchema,
  type PartRevision, type ScriptRevision, type StudioBoard,
} from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { z } from 'zod';
import { scriptStats } from '../../studio-episode-tracks.ts';

const receipt = z.object({
  version: z.int().positive(), requestId: z.uuid().optional(),
  partRevision: partRevisionSchema.optional(), scriptRevision: scriptRevisionSchema.optional(),
  notes: z.string().optional(), sceneEdits: z.array(z.object({ note: z.string() })).optional(),
});
const invalid = () => new ConflictError('The story history does not match this preview. Ask the studio to check production.');

// Apply only validated fields on a fresh parse, never on the quoted order.
// Request validation and replay must agree even after several different edits.
export function applyPartRevision(board: StudioBoard, edit: PartRevision | ScriptRevision, seconds: number) {
  const episode = board.episode;
  const part = episode?.parts[edit.index];
  if (!part || !episode || episode.parts.length < 2 || episode.minutes * 60 !== seconds) {
    throw new ConflictError('Select one part of the current multi-part rehearsal.');
  }
  if ('narration' in edit) {
    const { narration, pace } = edit;
    if (part.narration?.trim() === narration && (part.pace ?? board.speed) === pace) {
      throw new ConflictError('Change the narration or reading pace for this part.');
    }
    const total = episode.parts.reduce((sum, p) => sum + (p === part ? narration.length : p.narration?.length ?? 0), 0);
    if (total > episodeScriptLimit) throw new ConflictError('Keep the full episode script within 120,000 characters.');
    const { overSeconds } = scriptStats({ seconds: part.seconds, narration, pace }, board.speed);
    if (overSeconds) throw new ConflictError('This reading runs ' + overSeconds + 's over. Shorten the script or choose a faster pace.');
    Object.assign(part, { narration, pace });
  } else {
    const current = episodeCamera(part);
    if (current?.shot === edit.shot && current.motion === edit.motion && (!edit.style || edit.style === (part.style ?? board.style))) {
      throw new ConflictError('Choose a different framing, camera movement or artwork style for this part.');
    }
    part.shot = edit.shot;
    part.motion = edit.motion;
    if (edit.style) part.style = edit.style;
  }
}

type Changes = {
  partRevision?: PartRevision;
  scriptRevision?: Pick<ScriptRevision, 'index' | 'pace'>;
  guides?: number[];
  privateNotes?: string[];
};

// Replay only the buyer's revisions, preserving the original timing and consent.
// Never return raw narration in the summary. The authenticated full board holds it.
export async function revisedBoard(db: Tx, order: BillingOrder, board: StudioBoard): Promise<Changes> {
  const version = order.revisionsUsed;
  if (!version || !board.episode || order.kind !== 'EPISODE' || order.fulfillmentMode !== 'rehearsal') return {};
  const events = await db.billingOrderEvent.findMany({
    where: { orderId: order.id, actorId: order.memberId, action: 'REVISION_REQUESTED' },
    select: { details: true }, take: 51,
  });
  const edits = events.map(({ details }) => receipt.parse(details))
    .filter(row => row.version <= version).sort((a, b) => a.version - b.version);
  if (edits.length !== version) throw invalid();
  const latest: Changes = {
    privateNotes: edits.flatMap(row => [row.notes ?? '', ...(row.sceneEdits ?? []).map(e => e.note)]),
  };
  const guides = new Set<number>();
  for (const [index, row] of edits.entries()) {
    if (row.version !== index + 1) throw invalid();
    const edit = row.partRevision ?? row.scriptRevision;
    if (!edit) continue;
    if (!row.requestId || row.sceneEdits?.length || (row.partRevision && row.scriptRevision)) throw invalid();
    applyPartRevision(board, edit, order.targetSeconds);
    if ('narration' in edit) {
      guides.add(edit.index);
      if (row.version === version) latest.scriptRevision = { index: edit.index, pace: edit.pace };
    } else if (row.version === version) latest.partRevision = edit;
  }
  if (guides.size) latest.guides = [...guides];
  return latest;
}

export type PartSource = {
  index: number;
  seconds: number;
  kind: 'camera' | 'artwork' | 'narration';
  master: { key: string; checksum: string; size: number };
};
