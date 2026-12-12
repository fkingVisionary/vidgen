import type { StageContext } from '@docengine/pipeline';
import type { ObjectGenerationRequest } from '@docengine/providers';
import { GAP_COLOURS, type GapQuestion } from '@docengine/providers/vision';
import { describe, expect, it } from 'vitest';
import { GAP_READER_EFFORT, GAP_READER_MAX_TOKENS, GAP_READER_PROMPT_VERSION, GAP_READER_SHARE, GAP_READER_TASK, GapReaderBudget, GapReaderOutput, askGapReader, gapReaderPrompt, gapReaderSystemPrompt, gapVerdicts, restOwedUsd } from './gap-reader.ts';

/**
 * KI-725, SW-065: the gap reader's question, its answer, and the guard on what its calls may spend. No model is called:
 * the calls are stand-ins that say what they would have cost.
 */

describe('the gap reader (KI-725, SW-065)', () => {
  it('is told what paper and a white thing are, and to call paper only what it is sure of', () => {
    const system = gapReaderSystemPrompt();
    for (const colour of GAP_COLOURS) expect(system).toContain(colour);
    expect(system).toContain('- LEFT: the drawing as it was drawn.');
    expect(system).toContain('- GAP: bare paper seen through an opening of the drawing.');
    expect(system).toContain('- THING: a white or pale part of what is drawn.');
    expect(system).toContain('Say GAP only when you are sure. A wrong GAP cuts a hole through the drawing, which is worse than leaving a gap white.');
    expect(gapReaderPrompt(['RED', 'BLUE'])).toBe('The coloured areas of this picture: RED, BLUE. Say what the white at each is.');
  });

  it('answers with a colour, what the white there is and a verdict, and nothing else', () => {
    const ok = GapReaderOutput.parse({ areas: [{ colour: 'RED', what: 'the space between the arm and the body', verdict: 'GAP' }, { colour: 'BLUE', what: 'a shirt front', verdict: 'THING' }] });
    expect(ok.areas.map((a) => [a.colour, a.verdict])).toEqual([['RED', 'GAP'], ['BLUE', 'THING']]);
    for (const bad of [
      { areas: [{ colour: 'PINK', what: 'x', verdict: 'GAP' }] },
      { areas: [{ colour: 'RED', what: 'x', verdict: 'PAPER' }] },
      { areas: [{ colour: 'RED', verdict: 'GAP' }] },
      { areas: [{ colour: 'RED', what: 'x', verdict: 'GAP', sure: true }] },
      {},
    ]) {
      expect(GapReaderOutput.safeParse(bad).success).toBe(false);
    }
  });

  it('reads an answer by the colours asked about; a colour answered two ways, or not at all, has no answer', () => {
    const area = (colour: (typeof GAP_COLOURS)[number], verdict: 'GAP' | 'THING' | 'UNSURE') => ({ colour, verdict });
    expect(gapVerdicts([area('RED', 'GAP'), area('BLUE', 'THING'), area('GREEN', 'UNSURE')], ['RED', 'BLUE', 'GREEN'])).toEqual({ RED: 'GAP', BLUE: 'THING', GREEN: 'UNSURE' });
    // CYAN was not asked about; BLUE is missing.
    expect(gapVerdicts([area('RED', 'GAP'), area('CYAN', 'GAP')], ['RED', 'BLUE'])).toEqual({ RED: 'GAP' });
    // Said twice the same way: the answer stands. Two ways: none.
    expect(gapVerdicts([area('RED', 'GAP'), area('RED', 'GAP'), area('BLUE', 'THING'), area('BLUE', 'GAP'), area('BLUE', 'THING')], ['RED', 'BLUE'])).toEqual({ RED: 'GAP' });
    expect(gapVerdicts([], ['RED'])).toEqual({});
  });
});

describe("the gap reader's calls kept under what they may spend", () => {
  /** A ledger and a ceiling of the render's: a call that runs is on the ledger when it ends. */
  function render(o: { share: number; ceiling?: number; spentBefore?: number }) {
    const ledger = { reader: o.spentBefore ?? 0 };
    const seen: { spent: number[]; fits: number[] } = { spent: [], fits: [] };
    const budget = new GapReaderBudget({
      shareUsd: o.share,
      spent: async () => {
        seen.spent.push(ledger.reader);
        return ledger.reader;
      },
      fits: async (usd) => {
        seen.fits.push(usd);
        return ledger.reader + usd <= (o.ceiling ?? Infinity) + 1e-9;
      },
    });
    /** A call costing `usd` in the end, made when `gate` opens. */
    const call = (usd: number, gate: Promise<void> = Promise.resolve()) => async () => {
      await gate;
      ledger.reader += usd;
      return usd;
    };
    return { budget, ledger, seen, call };
  }

  it("makes a call that fits under the reader's share and the render's ceiling, and not one that does not", async () => {
    const r = render({ share: 0.1, ceiling: 1 });
    expect(await r.budget.run(0.04, r.call(0.03))).toBe(0.03);
    expect(await r.budget.run(0.04, r.call(0.03))).toBe(0.03);
    // 0.06 spent: another estimated at 0.04 fits the share of 0.1 exactly; the one after it does not.
    expect(await r.budget.run(0.04, r.call(0.04))).toBe(0.04);
    expect(await r.budget.run(0.04, r.call(0.04))).toBeNull();
    expect(r.ledger.reader).toBeCloseTo(0.1);
    expect(r.budget.refused).toEqual({ share: 1, ceiling: 0, unpriced: 0 });

    // Under its share, but the render's ceiling has no room.
    const tight = render({ share: 1, ceiling: 0.05 });
    expect(await tight.budget.run(0.04, tight.call(0.04))).toBe(0.04);
    expect(await tight.budget.run(0.04, tight.call(0.04))).toBeNull();
    expect(tight.budget.refused).toEqual({ share: 0, ceiling: 1, unpriced: 0 });

    // A call without a price is never made.
    const made = { n: 0 };
    expect(await tight.budget.run(null, async () => made.n++)).toBeNull();
    expect([made.n, tight.budget.refused.unpriced]).toEqual([0, 1]);
  });

  it('counts the calls still in flight: four asked for side by side cannot each count on the same room', async () => {
    const r = render({ share: 0.1, ceiling: 1 });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    // Each estimated at 0.04: the first two fit (0.04, 0.08), the third and fourth would make 0.12 and 0.16.
    const four = [0, 1, 2, 3].map(() => r.budget.run(0.04, r.call(0.03, gate)));
    await new Promise((resolve) => setTimeout(resolve, 5));
    open();
    expect(await Promise.all(four)).toEqual([0.03, 0.03, null, null]);
    // The ceiling was asked about everything in flight, not one call's estimate.
    expect(r.seen.fits.map((v) => Math.round(v * 100) / 100)).toEqual([0.04, 0.08]);
    expect(r.budget.refused).toEqual({ share: 2, ceiling: 0, unpriced: 0 });
    // Their estimates are let go of once they are on the ledger (0.06): one more fits, at what it really cost.
    expect(await r.budget.run(0.04, r.call(0.03))).toBe(0.03);
    expect(await r.budget.run(0.04, r.call(0.03))).toBeNull();
  });

  it('lets go of the estimate of a call that failed, and passes its error on', async () => {
    const r = render({ share: 0.05, ceiling: 1 });
    await expect(
      r.budget.run(0.04, async () => {
        throw new Error('the model did not answer');
      }),
    ).rejects.toThrow('the model did not answer');
    expect(await r.budget.run(0.04, r.call(0.02))).toBe(0.02);
  });

  it("leaves alone what the render's estimate says the rest of the render still needs", () => {
    // An estimate of 12: the rest has spent 7.50 of it (8 on the ledger, 0.50 of that the reader's), so 4.50 is still its own.
    expect(restOwedUsd(12, 8, 0.5)).toBe(4.5);
    // The reader's own spend is never counted as the rest's.
    expect(restOwedUsd(12, 3, 3)).toBe(12);
    // The rest has spent its estimate, or more: nothing is held for it (the ceiling and the reader's share still hold).
    expect(restOwedUsd(12, 12.5, 0.5)).toBe(0);
    expect(restOwedUsd(12, 20, 1)).toBe(0);
    // No estimate (an unpriced render), nothing spent yet.
    expect(restOwedUsd(null, 4, 1)).toBe(0);
    expect(restOwedUsd(12, 0, 0)).toBe(12);
  });

  it("is a small share of a render's ceiling", () => {
    expect(GAP_READER_SHARE).toBeGreaterThan(0);
    expect(GAP_READER_SHARE).toBeLessThanOrEqual(0.2);
  });
});

describe('one question to the gap reader', () => {
  const question: GapQuestion = { picture: new Uint8Array([0xff, 0xd8, 0xff]), colours: ['RED', 'BLUE'] };
  const rates = [
    { provider: 'stand-in', model: 'reader-model', unit: 'INPUT_TOKENS' as const, usdPerUnit: 4e-6 },
    { provider: 'stand-in', model: 'reader-model', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: 20e-6 },
  ];

  /** A render's context with a stand-in for the model: what it was sent, what went on the ledger, what was logged. */
  function stage(o: { answer?: unknown; fail?: Error; rates?: typeof rates; stop?: AbortController } = {}) {
    const sent: ObjectGenerationRequest<unknown>[] = [];
    const ledger: { slot: string; operation: string; request: unknown; summary: unknown }[] = [];
    const logged: { level: 'info' | 'warn'; msg: string; obj: Record<string, unknown> }[] = [];
    const estimates: (number | null)[] = [];
    const stop = o.stop ?? new AbortController();
    const logger = {
      debug: () => {},
      error: () => {},
      info: (obj: object, msg = '') => void logged.push({ level: 'info', msg, obj: obj as Record<string, unknown> }),
      warn: (obj: object, msg = '') => void logged.push({ level: 'warn', msg, obj: obj as Record<string, unknown> }),
      child: () => logger,
    };
    const ai = {
      info: { kind: 'AI', name: 'stand-in', mock: false, rates: o.rates ?? rates },
      generateText: async () => {
        throw new Error('not asked for text');
      },
      generateObject: async (req: ObjectGenerationRequest<unknown>) => {
        sent.push(req);
        if (o.fail) throw o.fail;
        return { object: req.schema.parse(o.answer), meta: { provider: 'stand-in', model: req.model, mock: false, usage: [] } };
      },
    };
    const ctx = {
      providers: { ai },
      logger,
      signal: stop.signal,
      callProvider: async (slot: string, operation: string, fn: () => Promise<{ object: unknown }>, opts: { request?: unknown; summarize?: (r: { object: unknown }) => unknown } = {}) => {
        const result = await fn();
        ledger.push({ slot, operation, request: opts.request, summary: opts.summarize?.(result) });
        return result;
      },
    } as unknown as Pick<StageContext, 'providers' | 'callProvider' | 'logger' | 'signal'>;
    const budget = new GapReaderBudget({ shareUsd: 1, spent: async () => 0, fits: async () => true });
    const run = budget.run.bind(budget);
    budget.run = (usd, call) => {
      estimates.push(usd);
      return run(usd, call);
    };
    return { ctx, budget, sent, ledger, logged, estimates, stop };
  }

  it('sends the picture with the question, on its own model and effort, and reads the verdicts by colour', async () => {
    const s = stage({ answer: { areas: [{ colour: 'RED', what: 'the space between the arm and the body', verdict: 'GAP' }, { colour: 'BLUE', what: 'a shirt front', verdict: 'THING' }] } });
    expect(await askGapReader(s.ctx, { model: 'reader-model', budget: s.budget }, 'cast/characters/a-guard/wave.png', question)).toEqual({ RED: 'GAP', BLUE: 'THING' });
    expect(s.sent).toHaveLength(1);
    const req = s.sent[0]!;
    expect(req).toMatchObject({ task: GAP_READER_TASK, schemaName: 'GapReader', system: gapReaderSystemPrompt(), effort: GAP_READER_EFFORT, maxTokens: GAP_READER_MAX_TOKENS, model: 'reader-model', signal: s.stop.signal });
    expect(req.schema).toBe(GapReaderOutput);
    expect(req.messages).toEqual([{ role: 'user', content: 'The coloured areas of this picture: RED, BLUE. Say what the white at each is.', images: [{ mimeType: 'image/jpeg', data: question.picture, label: 'THE DRAWING, TWICE' }] }]);
    // On the ledger under the reader's task (what its spend is counted by), with what it said.
    expect(s.ledger).toEqual([
      {
        slot: 'ai',
        operation: 'generateObject',
        request: { task: GAP_READER_TASK, path: 'cast/characters/a-guard/wave.png', colours: ['RED', 'BLUE'], promptVersion: GAP_READER_PROMPT_VERSION },
        summary: { areas: [{ colour: 'RED', what: 'the space between the arm and the body', verdict: 'GAP' }, { colour: 'BLUE', what: 'a shirt front', verdict: 'THING' }] },
      },
    ]);
    expect(s.logged.map((l) => [l.level, l.msg])).toEqual([['info', 'the gap reader answered']]);
    // Priced before it is made, at the reader's own model: one image, the prompt, room for the answer.
    const chars = gapReaderSystemPrompt().length + gapReaderPrompt(question.colours).length;
    expect(s.estimates).toEqual([Math.round(((1600 + Math.ceil(chars / 4)) * 4e-6 + 1500 * 20e-6) * 1e6) / 1e6]);
    expect(s.estimates[0]!).toBeGreaterThan(0.03);
    expect(s.estimates[0]!).toBeLessThan(0.05);
  });

  it('is not asked where there is no room for the call, and nothing is sent', async () => {
    const s = stage({ answer: { areas: [] } });
    const none = new GapReaderBudget({ shareUsd: 0.01, spent: async () => 0, fits: async () => true });
    expect(await askGapReader(s.ctx, { model: 'reader-model', budget: none }, 'cast/props/a-ladder.png', question)).toBeNull();
    expect([s.sent.length, s.ledger.length, none.refused.share]).toEqual([0, 0, 1]);
    // A model the provider lists no price for is priced at its dearest listed model; a provider with no prices at all cannot be asked.
    const dear = stage({ answer: { areas: [] }, rates: [{ provider: 'stand-in', model: 'dear-model', unit: 'INPUT_TOKENS', usdPerUnit: 10e-6 }, { provider: 'stand-in', model: 'dear-model', unit: 'OUTPUT_TOKENS', usdPerUnit: 50e-6 }, ...rates] });
    await askGapReader(dear.ctx, { model: 'unlisted-model', budget: dear.budget }, 'cast/props/a-ladder.png', question);
    expect(dear.estimates[0]!).toBeGreaterThan(0.09);
    const unpriced = stage({ answer: { areas: [] }, rates: [] });
    expect(await askGapReader(unpriced.ctx, { model: 'reader-model', budget: unpriced.budget }, 'cast/props/a-ladder.png', question)).toBeNull();
    expect([unpriced.sent.length, unpriced.budget.refused.unpriced]).toEqual([0, 1]);
  });

  it('gives no answer where the model fails or answers out of form: the render goes on', async () => {
    const failed = stage({ fail: new Error('animation.gap-reader: output truncated at max_tokens=6000') });
    expect(await askGapReader(failed.ctx, { model: 'reader-model', budget: failed.budget }, 'cast/props/a-cage.png', question)).toBeNull();
    expect(failed.logged).toEqual([{ level: 'warn', msg: 'the gap reader could not be asked about a drawing: its white is left as the local tests left it', obj: { path: 'cast/props/a-cage.png', err: 'animation.gap-reader: output truncated at max_tokens=6000' } }]);
    // An answer that is not the schema's is refused where it is read (the stand-in parses as the provider does).
    const odd = stage({ answer: { areas: [{ colour: 'RED', what: 'a gap', verdict: 'PAPER' }] } });
    expect(await askGapReader(odd.ctx, { model: 'reader-model', budget: odd.budget }, 'cast/props/a-cage.png', question)).toBeNull();
    expect(odd.logged.map((l) => l.level)).toEqual(['warn']);
    // A colour it was not asked about, and one answered two ways, have no verdict.
    const stray = stage({ answer: { areas: [{ colour: 'GREEN', what: 'a gap', verdict: 'GAP' }, { colour: 'RED', what: 'a gap', verdict: 'GAP' }, { colour: 'RED', what: 'a cuff', verdict: 'THING' }, { colour: 'BLUE', what: 'unclear', verdict: 'UNSURE' }] } });
    expect(await askGapReader(stray.ctx, { model: 'reader-model', budget: stray.budget }, 'cast/props/a-cage.png', question)).toEqual({ BLUE: 'UNSURE' });
  });

  it('passes on the stopping of the job, and nothing else', async () => {
    const stop = new AbortController();
    const s = stage({ fail: new Error('aborted'), stop });
    stop.abort(new Error('the job was interrupted'));
    await expect(askGapReader(s.ctx, { model: 'reader-model', budget: s.budget }, 'cast/props/a-cage.png', question)).rejects.toThrow('the job was interrupted');
  });
});
