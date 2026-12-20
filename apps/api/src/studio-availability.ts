import { createHash } from 'node:crypto';
import type { Tx } from '@docengine/database';
import type { Connectivity } from './container.ts';
import type { Env } from './env.ts';

export const HEARTBEAT_MS = 15_000;
export const SCHEDULER_LEASE_MS = 3 * HEARTBEAT_MS;

// Use database time after any capacity lock wait. A healthy standby must
// never substitute for an elected scheduler that cannot write this media.
export async function workerHeartbeat(tx: Tx, target: string | null = null) {
  const [status] = await tx.$queryRaw<[{ worker: boolean; scheduler: boolean }]>`
    SELECT EXISTS (SELECT FROM studio_heartbeats WHERE role='worker'
      AND (${target}::text IS NULL OR media_target = ${target}) AND seen_at BETWEEN
      statement_timestamp() - interval '60 seconds' AND statement_timestamp()) AS worker,
    EXISTS (SELECT FROM studio_heartbeats WHERE role='scheduler'
      AND (${target}::text IS NULL OR media_target = ${target}) AND seen_at BETWEEN
      statement_timestamp() - ${SCHEDULER_LEASE_MS} * interval '1 millisecond' AND statement_timestamp()) AS scheduler`;
  return status.worker && status.scheduler;
}

export function publicRehearsal(env: Env) {
  return env.NODE_ENV === 'production' && env.STUDIO_STOREFRONT !== 'closed' && env.STUDIO_FULFILLMENT === 'rehearsal';
}

export function durableStorageReady(env: Env, storage: Connectivity['storage']) {
  return env.STORAGE_PROVIDER === 's3' && !!env.S3_ENDPOINT && !!env.S3_BUCKET && storage === 'ok';
}

// Each process probes its own connection. Credentials can differ. Keep
// connection strings and keys out of the heartbeat table and the browser.
export function mediaTarget(env: Env, storage: Connectivity['storage']) {
  if (!publicRehearsal(env) || !durableStorageReady(env, storage)) return null;
  const endpoint = new URL(env.S3_ENDPOINT!);
  const destination = [endpoint.origin, endpoint.pathname.replace(/\/+$/, ''), env.S3_REGION, env.S3_BUCKET];
  return createHash('sha256').update(JSON.stringify(destination)).digest('hex');
}

// Local demos can step through the queue manually. Public rehearsals need
// both a running production lane and somewhere persistent to save its work.
export async function publicWorkerReady(tx: Tx, env: Env, storage: Connectivity['storage']): Promise<boolean> {
  if (!publicRehearsal(env)) return true;
  const target = mediaTarget(env, storage);
  return target !== null && workerHeartbeat(tx, target);
}
