import { CAST_QA_MAX_REGENERATIONS } from '@docengine/core';
import { ALL_MOCK, ProviderError, createProviders, outOfCredit, stopsTheJob, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import type { CallProvider } from '../ledger.ts';
import { STYLE_MISMATCH_REASON } from './qa.ts';
import { CastLibrary, CastRejectedError, unjudgedWithoutReference, type RecheckItem } from './service.ts';
import { CHANNEL_ID, ScriptedVision, library, world } from './testing.ts';

/**
 * What the library never takes for a check that gave no answer: its job being stopped (a deploy), and an AI account
 * with no credit left or whose key is refused (KI-969). Either was caught with every other failed call, and the
 * picture was kept as unchecked: used as it was, or painted and paid for again, while the render went on with nobody
 * checking anything. And what becomes of a person whose check did give no answer: the check is made the next time.
 *
 * MOCK pictures and storage, a scripted vision model, an in-memory library (no database).
 */

const CREW = {
  key: 'crew-1',
  name: 'Crew 1',
  description: 'one single crew, a man, in his thirties, medium height with broad shoulders, one of the police helicopter crews at Myttinge',
  role: 'one of the crew of the grounded police helicopters',
  basis: 'GENERIC' as const,
  costume: 'a dark blue police flight suit',
  features: 'short brown hair',
};
const noCredit = () => new ProviderError('fake-vision', 'animation.cast.qa: HTTP 402: no credit', false, { status: 402 });
const people: RecheckItem[] = [{ kind: 'character', key: 'crew-1' }];

describe("the library's checks and what stops a job", () => {
  it('an AI account with no credit left is thrown on by a picture’s check: the picture is not kept as unchecked', async () => {
    const t = await library({ verdicts: [{}] });
    t.ai.generateObject = async () => {
      throw noCredit();
    };
    const thrown = await t.lib.ensureCharacter(CREW).catch((e: unknown) => e);
    expect(outOfCredit(thrown)).toBe(true);
    expect(t.memory.characters.size).toBe(0);
  });

  it('a refused key, or a model the AI provider does not have, stops the job as an empty account does', async () => {
    for (const status of [401, 403, 404]) {
      const t = await library({ verdicts: [{}] });
      t.ai.generateObject = async () => {
        throw new ProviderError('fake-vision', `animation.cast.qa: HTTP ${status}: refused`, false, { status });
      };
      const thrown = await t.lib.ensureCharacter(CREW).catch((e: unknown) => e);
      expect(stopsTheJob(thrown, { ai: t.ai }), String(status)).toBe(true);
      expect(t.memory.characters.size).toBe(0);
    }
  });

  it('a check the provider failed for any other reason still leaves the picture unchecked, as it did', async () => {
    const t = await library({ verdicts: [{}] });
    t.ai.generateObject = async () => {
      throw new ProviderError('fake-vision', 'animation.cast.qa: HTTP 400: bad request', false, { status: 400 });
    };
    const made = await t.lib.ensureCharacter(CREW);
    expect(made.created).toBe(true);
    expect(made.item.status).toBe('DRAFT');
  });

  it('an AI account with no credit left is thrown on by the re-check of approved people, and nothing is stored', async () => {
    const t = await library({ verdicts: [{}] });
    await t.lib.ensureCharacter(CREW);
    // Approved before the re-check existed: its QA record without the re-check's stamp.
    for (const row of t.memory.characters.values()) {
      const { recheck: _gone, ...qa } = row.qa as Record<string, unknown>;
      row.qa = qa;
    }
    const before = JSON.stringify([...t.memory.characters.values()].map((r) => r.qa));
    t.ai.rechecks = [noCredit()];
    expect(outOfCredit(await t.lib.recheck(people).catch((e: unknown) => e))).toBe(true);
    expect(JSON.stringify([...t.memory.characters.values()].map((r) => r.qa))).toBe(before);
  });

  it('a check cut short by its job being stopped throws the stop: the picture is not kept as unchecked for it', async () => {
    const w = await world('say-what');
    const stop = new AbortController();
    const ai = new ScriptedVision([{}]);
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: w.storage, ai };
    const call = (async (_slot, _operation, fn) => fn()) as CallProvider;
    const lib = await CastLibrary.forChannel({ db: w.memory.db, providers, callProvider: call, budget: async () => true, guide: w.guide, period: 'Stockholm, 2009', signal: stop.signal }, CHANNEL_ID);
    // The stop aborts the call, which the provider reports as a call that failed for good.
    ai.generateObject = async () => {
      stop.abort(new Error('shutdown'));
      throw new ProviderError('fake-vision', 'animation.cast.qa: HTTP ?: Request was aborted.', false);
    };
    await expect(lib.ensureCharacter(CREW)).rejects.toThrow('shutdown');
    expect(w.memory.characters.size).toBe(0);
  });
});

describe('a person whose check gave no answer is checked the next time, not painted again (KI-969)', () => {
  const down = new ProviderError('fake-vision', 'HTTP 529: overloaded (test)', true, { status: 529 });
  const ROUND = 1 + CAST_QA_MAX_REGENERATIONS;
  const TEXT = { noText: false };
  /** The checks that fail, by their number from here on (0: the next one), each instead of its scripted answer. */
  const failing = (ai: ScriptedVision, at: number) => {
    const answer = ai.generateObject.bind(ai);
    let n = 0;
    ai.generateObject = async (req) => {
      if (n++ === at) throw down;
      return answer(req);
    };
  };

  it('a base drawing and a pose: approved as they are, the pose still compared with its base drawing', async () => {
    const t = await library({ verdicts: [{}] });
    failing(t.ai, 0);
    const base = await t.lib.ensureCharacter(CREW);
    expect(base).toMatchObject({ created: true, noAnswer: down, item: { status: 'DRAFT' } });
    const checked = await t.lib.ensureCharacter(CREW);
    expect(checked).toMatchObject({ created: false, item: { id: base.item.id, status: 'APPROVED' } });
    failing(t.ai, 0);
    const pose = await t.lib.ensurePose(base.item.id, 'point');
    expect(pose).toMatchObject({ created: true, noAnswer: down, item: { status: 'DRAFT' } });
    const again = await t.lib.ensurePose(base.item.id, 'point');
    expect(again).toMatchObject({ created: false, item: { id: pose.item.id, status: 'APPROVED' } });
    expect(t.ai.seen.at(-1)!.labels).toContain('BASE DRAWING');
    // One picture each, and the re-check they were approved under is on them as on any new one.
    expect(t.requests).toHaveLength(2);
    expect(again.item.qa).toMatchObject({ status: 'APPROVED', recheck: { passed: true } });
  });

  it('one painted without the style reference is kept for that check too, and not to be shown before it', async () => {
    const off = { offBrief: ["a light blue shirt where the brief says a police flight suit"] };
    for (const [verdict, status] of [
      [{}, 'APPROVED'],
      [{ matchesStyleAnchor: false }, 'REJECTED'],
    ] as const) {
      const t = await library({ verdicts: [off] });
      failing(t.ai, ROUND);
      const made = await t.lib.ensureCharacter(CREW);
      expect(made).toMatchObject({ created: true, noAnswer: down, item: { status: 'DRAFT' } });
      expect(unjudgedWithoutReference(made.item)).toBe(true);
      expect(t.requests).toHaveLength(ROUND + 1);
      const next = await library({ verdicts: [verdict], memory: t });
      const checked = await next.lib.ensureCharacter(CREW);
      expect(checked).toMatchObject({ created: false, item: { status } });
      expect(unjudgedWithoutReference(checked.item)).toBe(false);
      expect(checked.qa!.attempts.at(-1)!.reasons).toEqual(status === 'APPROVED' ? [] : [STYLE_MISMATCH_REASON]);
      expect(next.requests).toHaveLength(0);
    }
  });

  it('the one round more of a rejected person stays the one: its other pictures are new, no more follow', async () => {
    const t = await library({ verdicts: [TEXT] });
    const first = await t.lib.ensureCharacter(CREW);
    expect(first.item.status).toBe('REJECTED');
    expect(t.requests).toHaveLength(ROUND);
    const later = (row: { updatedAt: Date }) => new Date(row.updatedAt.getTime() + 1);

    const next = await library({ verdicts: [TEXT], memory: t, rejectedBefore: later(first.item) });
    failing(next.ai, 0);
    const kept = await next.lib.ensureCharacter(CREW);
    expect(kept).toMatchObject({ noAnswer: down, item: { status: 'DRAFT' }, qa: { freshRound: true } });
    expect(next.requests).toHaveLength(1);

    const retry = await library({ verdicts: [TEXT], memory: t });
    const failed = await retry.lib.ensureCharacter(CREW);
    expect(failed).toMatchObject({ item: { status: 'REJECTED' }, qa: { freshRound: true } });
    expect(failed.qa!.attempts).toHaveLength(ROUND);
    expect(retry.requests).toHaveLength(ROUND - 1);
    const seeds = [...t.requests, ...next.requests, ...retry.requests].map((r) => r.seed);
    expect(new Set(seeds).size).toBe(2 * ROUND);

    const last = await library({ verdicts: [{}], memory: t, rejectedBefore: later(failed.item) });
    await expect(last.lib.ensureCharacter(CREW)).rejects.toBeInstanceOf(CastRejectedError);
    expect(last.requests).toHaveLength(0);
  });
});
