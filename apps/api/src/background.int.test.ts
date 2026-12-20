import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import { renewScheduler, SCHEDULER_LEASE_MS, startBackground } from './background.ts';
import type { AppContainer } from './container.ts';
import { parseEnv, type Env } from './env.ts';
import { mediaTarget, publicWorkerReady } from './studio-availability.ts';

const db = useTestDatabase();

describe('scheduler lease on PostgreSQL', () => {
  const env: Env = {
    ...parseEnv({ NODE_ENV: 'test', DATABASE_URL: process.env.TEST_DATABASE_URL! }),
    NODE_ENV: 'production', STUDIO_STOREFRONT: 'beta', STUDIO_FULFILLMENT: 'rehearsal',
    STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_BILLING: 'sandbox',
    STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'https://media.example.test', S3_BUCKET: 'studio-media',
    S3_ACCESS_KEY_ID: 'test-api-id', S3_SECRET_ACCESS_KEY: 'test-api-secret',
  };
  const ready = (storage: 'ok' | 'error' = 'ok') => db.$transaction(tx => publicWorkerReady(tx, env, storage));

  it('requires positive storage checks on both sides and recovers on a fresh scheduler pulse', async () => {
    const started = new Date();
    const pulse = (target?: string | null) => renewScheduler(db, 'worker:a', 'scheduler:a', started, target);
    const rotated = { ...env, S3_ACCESS_KEY_ID: 'test-worker-id', S3_SECRET_ACCESS_KEY: 'test-worker-secret' };
    const target = mediaTarget(rotated, 'ok');
    expect(target).toBeTruthy();
    expect(target).toBe(mediaTarget(env, 'ok'));
    expect(mediaTarget(rotated, 'error')).toBeNull();
    // A worker opened before the migration has no evidence of durable storage.
    await pulse();
    expect(await ready()).toBe(false);
    await pulse(target);
    expect(await ready()).toBe(true);
    expect(await ready('error')).toBe(false);
    await pulse(mediaTarget(rotated, 'error'));
    expect(await ready()).toBe(false);
    await pulse(target);
    expect(await ready()).toBe(true);
  });

  it('ignores a healthy standby until it takes over from a scheduler using another media bucket', async () => {
    const started = new Date();
    const other = mediaTarget({ ...env, S3_BUCKET: 'different-media' }, 'ok');
    const target = mediaTarget(env, 'ok');
    expect(other).toBeTruthy();
    expect(other).not.toBe(target);
    const lead = () => renewScheduler(db, 'worker:a', 'scheduler:a', started, other);
    const standby = () => renewScheduler(db, 'worker:b', 'scheduler:b', started, target);
    expect(await lead()).toBeInstanceOf(Date);
    expect(await standby()).toBeNull();
    expect(await ready()).toBe(false);
    await db.studioHeartbeat.update({ where: { id: 'scheduler:a' }, data: { seenAt: new Date(0) } });
    expect(await standby()).toBeInstanceOf(Date);
    expect(await lead()).toBeNull();
    expect(await ready()).toBe(true);
    expect(await db.studioHeartbeat.findFirstOrThrow({ where: { role: 'scheduler' } }))
      .toMatchObject({ id: 'scheduler:b', mediaTarget: target });
  });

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
