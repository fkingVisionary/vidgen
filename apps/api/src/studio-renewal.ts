import type { RenewalBlock } from '@docengine/core';

// Only the scheduler writes these zero-value events. Legacy "suspend" also
// means a requested pause, so its cause cannot safely be inferred.
const causes: RenewalBlock[] = ['account', 'studio', 'terms', 'capacity', 'budget', 'unavailable'];
export const prevented = (reason: RenewalBlock) => 'renewal_blocked_' + reason;
export function renewalBlock(action: string) {
  return causes.find(reason => action === prevented(reason));
}
