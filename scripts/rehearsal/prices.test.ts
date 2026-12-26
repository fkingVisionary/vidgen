import { describe, expect, it } from 'vitest';
import type { Tap } from './phone.ts';
import { prices, type LedgerJob } from './prices.ts';

const tap = (t: Partial<Tap>): Tap => ({ at: '', part: '', for: 'story 2', page: '/p', tapped: 'Yes, go ahead', ...t });
const job = (id: string, usd: number, type = 'VOICE'): LedgerJob => ({ id, type, usd });
const said = (n: number) => ({ from: n, to: n });

describe('the prices said before the taps (KI-985)', () => {
  it('counts a retry with no price of its own in what the first tap was told', () => {
    const taps = [
      tap({ jobId: 'a', price: '~$0.46 estimated', usd: said(0.46) }),
      tap({ jobId: 'b', retryOf: 'a', unpriced: true, asked: 'Try this again?' }),
      tap({ jobId: 'c', retryOf: 'b', unpriced: true, asked: 'Try this again?' }),
    ];
    const r = prices(taps, [job('a', 0), job('b', 0.2), job('c', 0.26)]);
    expect(r.compared).toEqual([
      {
        line: 'story 2: ~$0.46 estimated → said $0.46, the ledger has $0.46 (VOICE, 3 tries)',
        over: false,
        overEstimate: false,
      },
    ]);
    expect(r.left).toEqual([]);
    // Paid for twice: the second try cost what the first had cost already.
    expect(prices(taps, [job('a', 0.46), job('b', 0.46), job('c', 0)]).compared[0]!.over).toBe(true);
  });

  it('holds a retry that names a price of its own against that price', () => {
    const taps = [
      tap({ jobId: 'a', price: 'about $1', usd: said(1) }),
      tap({ jobId: 'b', retryOf: 'a', price: 'at most $0.50', usd: said(0.5) }),
    ];
    const r = prices(taps, [job('a', 1), job('b', 0.6)]);
    expect(r.compared.map((c) => c.over)).toEqual([false, true]);
  });

  it.each([
    { came: 2.5, over: false, overEstimate: false },
    { came: 24.99, over: false, overEstimate: true },
    { came: 25.01, over: true, overEstimate: false },
  ])('says where a render that came to $came stands to its estimate and its limit', ({ came, ...stands }) => {
    const usd = { from: 2.94, to: 25, limit: true as const };
    const r = prices([tap({ jobId: 'a', price: 'about $2.94', usd })], [job('a', came, 'ANIMATION_RENDER')]);
    expect(r.compared[0]).toMatchObject(stands);
    expect(r.compared[0]!.line).toContain('said about $2.94, at most $25.00');
    expect(r.compared[0]!.line.endsWith(': more than its estimate')).toBe(stands.overEstimate);
  });

  it('names the taps that spend money and cannot be compared', () => {
    const taps = [
      tap({ tapped: 'Open the page' }),
      tap({ tapped: 'I confirm a paid planning job', price: 'at most $5.00' }),
      tap({ for: 'episode', asked: 'Make the rest?', usd: said(13.5) }),
      tap({ for: 'story 1', tapped: 'Send', unpriced: true }),
      tap({ jobId: 'x', asked: 'Try this again?', unpriced: true, retryOf: 'never-priced' }),
    ];
    const r = prices(taps, [job('x', 1)]);
    expect(r.compared).toEqual([]);
    expect(r.left).toEqual([
      'episode: [Yes, go ahead] Make the rest? → said $13.50, and what it started cannot be told from the rest',
      'story 1: [Send] → no price was said',
      'story 2: [Yes, go ahead] Try this again? → no price was said',
    ]);
  });
});
