import type { BillingOrder } from '@docengine/database';
import { ANTHROPIC_RATES } from '@docengine/providers';
import type { Env } from './env.ts';

// A cheaper voice or Judge could change the product the client approved.
// Only a short, text-only draft with a studio-approved alternative is eligible.
export function sampleModel(env: Pick<Env, 'STUDIO_SAMPLE_MODEL' | 'AI_MODEL'>,
  order: Pick<BillingOrder, 'kind' | 'revisionsUsed' | 'brief' | 'creative'>) {
  const candidate = env.STUDIO_SAMPLE_MODEL;
  if (!candidate || order.kind !== 'SAMPLE' || order.revisionsUsed || order.brief.length > 800 ||
      JSON.stringify(order.creative).length > 1300) return env.AI_MODEL;
  const rates = (model: string) => ANTHROPIC_RATES.filter(r => r.model === model);
  const original = rates(env.AI_MODEL);
  const other = rates(candidate);
  return original.length && other.length === original.length && original.every(r =>
    other.some(x => x.unit === r.unit && x.usdPerUnit <= r.usdPerUnit)) &&
    original.some(r => other.some(x => x.unit === r.unit && x.usdPerUnit < r.usdPerUnit))
    ? candidate : env.AI_MODEL;
}
