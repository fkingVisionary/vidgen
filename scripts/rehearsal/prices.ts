import type { Tap } from './phone.ts';

/** A job as the rehearsal's own reading of the ledger gives it (server.ts): what it came to, its calls added up. */
export interface LedgerJob {
  id: string;
  type: string;
  usd: number;
}

/** A priced tap held against the ledger. */
export interface Compared {
  line: string;
  /** It came to more than the page said: more than its price, or than its limit where the page names one. */
  over: boolean;
  /** Within its limit, and more than the estimate that stood beside it. */
  overEstimate: boolean;
}

const usd = (n: number) => `$${n.toFixed(2)}`;
const cents = (n: number) => Math.round(n * 100);

/** A price as the page says it: one figure, two, or a limit with or without an estimate. */
function saidOf(p: NonNullable<Tap['usd']>): string {
  if (!p.limit) return p.from === p.to ? usd(p.to) : `${usd(p.from)} to ${usd(p.to)}`;
  return p.from ? `about ${usd(p.from)}, at most ${usd(p.to)}` : `at most ${usd(p.to)}`;
}

/**
 * KI-985: the prices said before the taps, against what the ledger holds. Only a tap that names a price and starts a
 * job can be held against that job. A "Retry" with no price of its own is part of what the first tap was told: a
 * recording that failed and was tried again looked as if it had cost nothing.
 *
 * `left`: the other taps that spend money, each with why it is not compared, so that nobody takes the list for all of
 * them. What they came to is only in the sums of the episode and of each story.
 */
export function prices(taps: readonly Tap[], jobs: readonly LedgerJob[]): { compared: Compared[]; left: string[] } {
  const retriesOf = (id: string) => taps.filter((t) => t.retryOf === id && t.jobId && !t.usd);
  const triesOf = (id: string): string[] => [id, ...retriesOf(id).flatMap((t) => triesOf(t.jobId!))];
  const compared: Compared[] = [];
  const counted = new Set<string>();
  for (const t of taps) {
    const job = jobs.find((j) => j.id === t.jobId);
    if (!job || !t.usd) continue;
    const tries = triesOf(job.id);
    for (const id of tries) counted.add(id);
    const came = jobs.filter((j) => tries.includes(j.id)).reduce((sum, j) => sum + j.usd, 0);
    const over = cents(came) > cents(t.usd.to);
    const overEstimate = !over && !!t.usd.limit && t.usd.from > 0 && cents(came) > cents(t.usd.from);
    const what = [job.type, ...(tries.length > 1 ? [`${tries.length} tries`] : [])].join(', ');
    const line = `${t.for}: ${t.price ?? t.asked} → said ${saidOf(t.usd)}, the ledger has ${usd(came)} (${what})`;
    compared.push({ line: overEstimate ? `${line}: more than its estimate` : line, over, overEstimate });
  }
  const left = taps.flatMap((t) => {
    if (t.jobId && counted.has(t.jobId)) return [];
    const words = `${t.for}: [${t.tapped}] ${t.asked ?? t.price ?? ''}`.trim();
    if (t.usd) return [`${words} → said ${saidOf(t.usd)}, and what it started cannot be told from the rest`];
    return t.unpriced ? [`${words} → no price was said`] : [];
  });
  return { compared, left };
}
