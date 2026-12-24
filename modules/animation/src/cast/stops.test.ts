import { ALL_MOCK, ProviderError, createProviders, outOfCredit, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import type { CallProvider } from '../ledger.ts';
import { CastLibrary, type RecheckItem } from './service.ts';
import { CHANNEL_ID, ScriptedVision, library, world } from './testing.ts';

/**
 * What the library never takes for a check that gave no answer: its job being stopped (a deploy), and an AI account
 * with no credit left. Either was caught with every other failed call, and the picture was kept as unchecked: used as
 * it was, or painted and paid for again, while the render went on with nobody checking anything.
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
