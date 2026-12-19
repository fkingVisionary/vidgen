import { DomainError } from '@docengine/pipeline';

function busy() {
  return new DomainError('Too many simultaneous reservations. Check your projects before trying again.', 429, 'RATE_LIMITED');
}

/** A burst of buyers must not borrow the entire connection pool to wait on
 * the capacity lock. Limit work per API instance, then let PostgreSQL enforce
 * shared spending and capacity across all replicas. Never retry a transaction. */
export function admissionQueue() {
  let active = 0;
  const waiting = new Set<() => void>();
  return async function admit<T>(run: () => Promise<T>): Promise<T> {
    if (active < 2) active++;
    else {
      if (waiting.size >= 1024) throw busy();
      await new Promise<void>((resolve, reject) => {
        const next = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => {
          if (waiting.delete(next)) reject(busy());
        }, 30_000);
        waiting.add(next);
      });
    }
    try {
      return await run();
    } finally {
      const next = waiting.values().next().value;
      if (next) {
        waiting.delete(next);
        next();
      } else active--;
    }
  };
}
