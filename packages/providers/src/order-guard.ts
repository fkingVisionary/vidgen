import { AsyncLocalStorage } from 'node:async_hooks';
import type { CallMeta } from './types.ts';

/** Quantities and upper bounds only. No prompts, URLs, API keys or user identifiers. */
export interface OrderSpendRequest {
  service: 'anthropic' | 'tavily' | 'elevenlabs' | 'runware';
  operation: 'messages' | 'search' | 'extract' | 'speech' | 'sound' | 'music' | 'image';
  model: string;
  /** Input tokens, credits, characters, milliseconds of audio or pictures. */
  units: number;
  outputUnits?: number;
  /** Integer millionths of one US dollar. */
  maxCostMicros: number;
}

/** Commit the reservation before returning. Only successful calls invoke the settlement callback. */
export type OrderGuard = (request: OrderSpendRequest) => Promise<(meta: CallMeta) => Promise<void>>;

export class OrderSpendError extends Error {
  override readonly name = 'OrderSpendError';
  readonly retryable = false;
}

interface Scope {
  guard: OrderGuard;
  closed: boolean;
  stopped?: OrderSpendError;
}

const scopes = new AsyncLocalStorage<Scope>();
const restricted = new WeakSet<object>();

/** Bind to an invocation, never a process-wide current order. Detached work cannot spend after return. */
export async function withOrderGuard<T>(guard: OrderGuard, run: () => Promise<T>): Promise<T> {
  const scope: Scope = { guard, closed: false };
  return scopes.run(scope, async () => {
    try {
      const result = await run();
      // A stage may have swallowed a failure and tried a fallback.
      if (scope.stopped) throw scope.stopped;
      return result;
    } catch (error) {
      // Preserve the hard stop if a stage rethrew it as a retryable fault.
      throw scope.stopped ?? error;
    } finally {
      scope.closed = true;
    }
  });
}

/** Mark a dedicated studio's provider instances once, before exposing them to workers. */
export function restrictToOrders(provider: object): void {
  restricted.add(provider);
}

export function orderManaged(provider: object): boolean {
  return restricted.has(provider) || !!scopes.getStore();
}

export function refuseBatch(provider: object): void {
  if (!orderManaged(provider)) return;
  const scope = scopes.getStore();
  const error = new OrderSpendError('Batch generation is unavailable for automated orders.');
  if (scope) scope.stopped = error;
  throw error;
}

function active(scope: Scope) {
  if (scope.closed) throw new OrderSpendError('The order spend window has closed.');
  if (scope.stopped) throw scope.stopped;
}

/**
 * Each adapter wraps exactly one billable request. Failure after reservation
 * may mean a charge, so leave its entire bound held. Never release on timeout
 * or allow a stage correction loop to turn an uncertain outcome into a retry.
 */
export async function guardGeneration<T extends { meta: CallMeta }>(
  provider: object,
  quote: () => OrderSpendRequest,
  run: () => Promise<T>,
): Promise<T> {
  const scope = scopes.getStore();
  if (!scope) {
    if (restricted.has(provider)) throw new OrderSpendError('Generation requires an active order spend guard.');
    return run();
  }
  try {
    active(scope);
    const request = quote();
    if (!Number.isSafeInteger(request.maxCostMicros) || request.maxCostMicros <= 0 ||
        !Number.isSafeInteger(request.units) || request.units <= 0 ||
        (request.outputUnits !== undefined && (!Number.isSafeInteger(request.outputUnits) || request.outputUnits <= 0))) {
      throw new OrderSpendError('No safe price bound for this generation request.');
    }
    const settle = await scope.guard(request);
    if (typeof settle !== 'function') throw new OrderSpendError('Missing order spend reservation.');
    active(scope);
    const result = await run();
    const { meta } = result;
    if (meta.mock || meta.provider !== request.service || meta.model !== request.model || (meta.attempts ?? 1) !== 1) {
      throw new OrderSpendError('Unexpected provider or model. Reconcile this charge before continuing.');
    }
    await settle(meta);
    return result;
  } catch (err) {
    scope.stopped ??= err instanceof OrderSpendError ? err :
      new OrderSpendError('Automated generation stopped. Check the reservation and provider before resuming.', { cause: err });
    throw scope.stopped;
  }
}
