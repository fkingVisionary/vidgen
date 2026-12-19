import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { renewScheduler, SCHEDULER_LEASE_MS, startBackground } from './background.ts';
import type { AppContainer } from './container.ts';

const db = useTestDatabase();

describe('scheduler lease on PostgreSQL', () => {
  it('publishes just a preview heartbeat in the preview lane and removes it on shutdown', async () => {
    const stop = startBackground({
      db, env: { WORKER_LANE: 'preview' }, runner: { start: () => {}, stop: async () => {} }, logger: console,
    } as unknown as AppContainer, 'worker');
    try {
      await expect.poll(() => db.studioHeartbeat.findMany({ select: { role: true } })).toEqual([{ role: 'preview' }]);
    } finally {
      await stop();
    }
    expect(await db.studioHeartbeat.count()).toBe(0);
  });

  it('serialises elections, records every worker and transfers an abandoned lease only once', async () => {
    const replicas = ['a', 'b', 'c'];
    const started = new Date();
    const renew = (id: string) => renewScheduler(db, `worker:${id}`, `scheduler:${id}`, started);
    const first = await Promise.all(replicas.map(renew));
    expect(first.filter(Boolean)).toHaveLength(1);
    const winner = replicas[first.findIndex(Boolean)]!;
    expect(await db.studioHeartbeat.count({ where: { role: 'worker' } })).toBe(3);
    const leader = await db.studioHeartbeat.findFirstOrThrow({ where: { role: 'scheduler' } });
    expect(leader.id).toBe(`scheduler:${winner}`);
    expect(leader.startedAt).toEqual(started);
    expect(await renew(winner)).toBeInstanceOf(Date);
    await db.studioHeartbeat.update({ where: { id: leader.id }, data: { seenAt: new Date(leader.seenAt.getTime() - SCHEDULER_LEASE_MS) } });
    const failover = await Promise.all(replicas.filter((id) => id !== winner).map(renew));
    expect(failover.filter(Boolean)).toHaveLength(1);
    expect(await renew(winner)).toBeNull();
    expect(await db.studioHeartbeat.count({ where: { role: 'scheduler' } })).toBe(1);
  });
});
