import type { Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import type { Env } from './env.ts';

/** The studio owner assigns approved guides by immutable profile ID. Customer
 * text, names, order metadata and URLs can never select an engine channel. */
export async function orderChannel(tx: Tx, env: Env, order: { id?: string; memberId?: string; kind: string }) {
  if (order.kind !== 'EPISODE' || !env.STUDIO_SERIES_CHANNELS || !order.id) return env.STUDIO_ORDER_CHANNEL;
  const slot = await tx.studioSeriesSlot.findUnique({
    where: { orderId: order.id }, select: { seriesId: true, series: { select: { memberId: true } } },
  });
  if (!slot) return env.STUDIO_ORDER_CHANNEL;
  const slug = env.STUDIO_SERIES_CHANNELS[slot.seriesId];
  if (!slug || slot.series.memberId !== order.memberId) {
    throw new ConflictError('The studio must assign a production channel before accepting this series.');
  }
  return slug;
}
