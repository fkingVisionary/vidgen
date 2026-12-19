import { Prisma } from '@docengine/database';
import type { AppContainer } from './container.ts';

/** Opt-in cleanup for resolved case text and abandoned planning material only.
 * Payment evidence, open cases, active production and approved files stay intact. */
export async function expireStudioRecords(c: AppContainer) {
  const { env, db } = c;
  const days = env.STUDIO_RETENTION_DAYS;
  if (!days || env.STUDIO_KIND !== 'customer' || env.STUDIO_AUTH !== 'accounts' || env.STUDIO_BILLING === 'off') return 0;
  return db.$transaction(async tx => {
    const [studio] = await tx.$queryRaw<{ at: Date }[]>`
      SELECT statement_timestamp() AS at FROM studio_binding
      WHERE slot = 1 AND workspace_id = ${env.STUDIO_ID} AND kind = 'customer' AND accounts AND billing_mode = ${env.STUDIO_BILLING} FOR SHARE`;
    if (!studio) return 0;
    const before = new Date(+studio.at - 86_400_000 * days);
    const eligible = { resolvedAt: { lt: before }, redactedAt: null };
    const cases = await tx.studioCase.findMany({ where: eligible, take: 500, orderBy: { resolvedAt: 'asc' }, select: { id: true } });
    const scrubbed = await tx.studioCase.updateMany({
      where: { ...eligible, id: { in: cases.map(row => row.id) } },
      data: { message: '[removed]', resolution: null, redactedAt: studio.at },
    });
    const abandoned = { state: 'SKIPPED', orderId: null, updatedAt: { lt: before }, snapshot: { not: Prisma.DbNull } };
    const slots = await tx.studioSeriesSlot.findMany({ where: abandoned, take: 500, orderBy: { updatedAt: 'asc' }, select: { id: true } });
    const expired = await tx.studioSeriesSlot.updateMany({
      where: { ...abandoned, id: { in: slots.map(row => row.id) } },
      data: { snapshot: Prisma.DbNull, topic: '[removed]', note: null },
    });
    return scrubbed.count + expired.count;
  });
}
