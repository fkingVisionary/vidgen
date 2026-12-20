import { boardIssue, boardScript, boardStages, type BoardScene, type StudioBoard } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { AppContainer } from './container.ts';
import { parseEnv, type Env } from './env.ts';
import { assertQuoteLimits, createBrief, type User } from './order-create.ts';
import { Creative } from './order-creative.ts';
import { forecast } from './order-forecast.ts';

const client: User = { id: '6bde606a-bd04-4c5a-8680-f5629f8ad830', role: 'CLIENT' };
const requestId = 'c15fca67-d82a-4797-84dd-191e97addf1a';
const kit = { name: 'Archive', tone: '', audience: '', look: 'paper', voice: 'warm', color: '#abcdef' };
const direction = { structure: 'auto', pace: 'auto', characters: '', visuals: '', narration: '', avoid: [] };

function sample() {
  const scene = (narration: string): BoardScene => ({
    narration, visual: 'Seaside', caption: '', host: true, motion: 'pan', shot: 'wide',
  });
  const board: StudioBoard = {
    version: 1, mode: 'director', approved: boardStages.length, style: 'coast', research: 'Compare tides',
    title: 'Tides', lettering: 'mono', outro: 'Next week', accent: 'en-AU', speed: 'relaxed', format: 'shorts',
    captions: 'highlight', transition: 'dissolve', score: 'piano', mix: 20, sfx: 'chime',
    host: { name: 'Ari', face: 'amber', hair: 'wave', hairColor: 'silver', glasses: true, outfit: 'shirt', color: '#aabbcc' },
    scenes: [scene(' Low '), scene('Turn'), scene('High')],
  };
  return { requestId, standard: true, kind: 'SAMPLE', brief: 'Trace the tide', creative: { kit, script: 'Low\nTurn\nHigh', board } };
}

// Even reading a transaction method must happen after the eligibility and schema checks.
function submit(body: unknown, env: Partial<Env> = {}, role: User['role'] = 'CLIENT') {
  const access = vi.fn(() => { throw new Error('Reached transaction'); });
  const tx = new Proxy({} as Tx, { get: access });
  const c = { env: { STUDIO_AUTH: 'accounts', STUDIO_KIND: 'customer', STUDIO_BILLING: 'sandbox', STUDIO_FULFILLMENT: 'rehearsal', ...env } } as AppContainer;
  return { access, result: createBrief(tx, c, { ...client, role }, body) };
}

describe('storyboard brief validation', () => {
  it('preserves both completed director and automatic boards and keeps ordinary direction compatible', () => {
    const { creative } = sample();
    expect(boardScript(creative.board)).toBe(creative.script);
    expect(Creative.parse(creative)).toEqual(creative);
    const auto = { ...creative, board: { ...creative.board, mode: 'auto', approved: 0 } };
    expect(Creative.parse(auto)).toEqual(auto);
    const ordinary = { kit, script: '', direction };
    expect(Creative.parse(ordinary)).toEqual(ordinary);
  });

  it('requires each scene and exactly 700 characters or fewer including separators', () => {
    const { creative } = sample();
    const { board } = creative;
    board.scenes[0].narration = 'a'.repeat(690);
    expect(boardScript(board)).toHaveLength(700);
    expect(Creative.safeParse({ ...creative, script: boardScript(board) }).success).toBe(true);
    board.scenes[0].narration += 'b';
    expect(Creative.safeParse({ ...creative, script: boardScript(board) }).success).toBe(false);
    board.scenes[0].narration = ' ';
    expect(boardIssue(board)?.step).toBe(1);
    board.scenes[0].narration = 'Low';
    board.scenes[1].visual = ' ';
    expect(boardIssue(board)?.step).toBe(2);
    board.scenes[1].visual = 'Tide';
    board.host!.name = ' ';
    expect(boardIssue(board)?.step).toBe(3);
    board.host = null;
    board.title = ' ';
    expect(boardIssue(board)?.step).toBe(5);
  });

  it('rejects conflicting instructions, incomplete checks, invalid scenes and injected controls before a transaction', async () => {
    const input = sample();
    const { creative } = input;
    const { board } = creative;
    const invalid = [
      { ...creative, script: 'Alternate script' },
      { ...creative, direction },
      ...[
        { approved: boardStages.length - 1 }, { mode: 'auto', approved: 1 }, { mode: 'production' },
        { title: ' ' }, { mix: 101 }, { version: 2 }, { priceCents: 0 }, { scenes: board.scenes.slice(1) },
        { host: { ...board.host, color: 'url(example)' } },
        { scenes: board.scenes.map(scene => ({ ...scene, assetId: 'foreign' })) },
      ].map(fields => ({ ...creative, board: { ...board, ...fields } })),
    ];
    for (const creative of invalid) {
      const { result, access } = submit({ ...input, creative });
      await expect(result).rejects.toThrow(ZodError);
      expect(access).not.toHaveBeenCalled();
    }
  });
});

describe('storyboard sandbox boundary', () => {
  it.each([
    { STUDIO_AUTH: 'legacy' }, { STUDIO_KIND: 'owner' }, { STUDIO_BILLING: 'stripe_test' },
    { STUDIO_BILLING: 'off' }, { STUDIO_FULFILLMENT: 'off' }, { STUDIO_FULFILLMENT: 'native', STUDIO_NATIVE_SAMPLES: true },
  ] satisfies Partial<Env>[])('denies %j before a transaction', async env => {
    const { access, result } = submit(sample(), env);
    await expect(result).rejects.toThrow(ConflictError);
    expect(access).not.toHaveBeenCalled();
  });

  it('refuses owner submission, missing deduplication keys, custom orders and episodes before a transaction', async () => {
    const input = sample();
    for (const [body, role] of [
      [input, 'OWNER'],
      [{ ...input, requestId: undefined }, 'CLIENT'],
      [{ ...input, kind: 'EPISODE' }, 'CLIENT'],
      [{ requestId, brief: input.brief, creative: input.creative, kind: 'SAMPLE', style: 'Paper', targetSeconds: 30 }, 'CLIENT'],
    ] as const) {
      const { access, result } = submit(body, {}, role);
      await expect(result).rejects.toThrow(ConflictError);
      expect(access).not.toHaveBeenCalled();
    }
  });

  it('passes a valid sample to the existing transaction and ledger checks', async () => {
    const { access, result } = submit(sample());
    await expect(result).rejects.toThrow('Reached transaction');
    expect(access.mock.calls[0]).toContain('$executeRaw');
  });
});

function episodeBrief() {
  const { creative, brief } = sample();
  creative.board.episode = {
    minutes: 2, structure: 'anthology',
    parts: ['First shore', 'Second shore'].map(title => ({ title, seconds: 60, synopsis: 'A beach at dusk' })),
  };
  return { requestId, kind: 'EPISODE', creative, brief, style: 'Storyboard episode', targetSeconds: 120 };
}

describe('episode storyboard quotes', () => {
  it('keeps long narration and per-story direction separate from the approved trailer', () => {
    const { creative } = episodeBrief();
    const plan = creative.board.episode!;
    const opening = '  A gull circles.\r\n\tThe water recedes. 🌊  ';
    plan.parts[0] = { ...plan.parts[0]!, narration: opening, pace: 'energetic', style: 'woodcut', host: false };
    plan.parts[1] = { ...plan.parts[1]!, narration: 'x'.repeat(120_000 - opening.length), pace: 'relaxed', host: true };
    expect(Creative.parse(creative)).toEqual(creative);
    expect(boardScript(creative.board)).toBe('Low\nTurn\nHigh');
    expect(Creative.safeParse({ ...creative, script: opening }).success).toBe(false);
    plan.parts[1].narration += '!';
    expect(Creative.safeParse(creative).success).toBe(false);
    creative.board.episode = {
      structure: 'single', minutes: 120, parts: [{ ...plan.parts[0], seconds: 7200, narration: '🌊'.repeat(60_000) }],
    };
    expect(Creative.parse(creative)).toEqual(creative);
  });

  it('rejects malformed narration, unsafe controls and unsupported story settings before database access', async () => {
    const input = episodeBrief();
    const { creative } = input;
    const plan = creative.board.episode!;
    for (const patch of [
      { pace: 'superfast' }, { style: 'unlisted' }, { host: 'false' }, { host: { name: 'Unknown' } },
      { voiceId: 'external' }, { narration: 15 }, { narration: 'x'.repeat(120_001) },
      ...['\u0000', '\u000b', '\u001b', '\u007f', '\u009f', '\ud800', '\udfff'].map(control => ({ narration: 'a' + control + 'b' })),
    ]) {
      const episode = { ...plan, parts: [plan.parts[0], { ...plan.parts[1], ...patch }] };
      const { result, access } = submit({ ...input, creative: { ...creative, board: { ...creative.board, episode } } });
      await expect(result).rejects.toThrow(ZodError);
      expect(access).not.toHaveBeenCalled();
    }
  });

  it('accepts a matching trailer and running order but rejects missing parts, altered timing and bad totals', () => {
    const { creative } = episodeBrief();
    expect(Creative.parse(creative)).toEqual(creative);
    const episode = creative.board.episode!;
    const part = episode.parts[0]!;
    for (const change of [
      { minutes: 121 }, { minutes: 1 }, { minutes: 2.5 }, { structure: 'single' }, { parts: [] },
      { parts: [part, { ...part, title: ' ' }] }, { parts: [part, { ...part, seconds: 59 }] },
      { parts: [part, { ...part, clipUrl: 'example.invalid' }] },
    ]) {
      const board = { ...creative.board, episode: { ...episode, ...change } };
      expect(Creative.safeParse({ ...creative, board }).success).toBe(false);
    }
    creative.board.episode = { minutes: 120, structure: 'single', parts: [{ ...part, seconds: 7200 }] };
    expect(Creative.parse(creative)).toEqual(creative);
  });

  it('denies native, owner, mismatched duration, substituted style and sample submissions before database access', async () => {
    const custom = episodeBrief();
    const { requestId, brief, creative } = custom;
    for (const [body, env, role] of [
      [custom, { STUDIO_FULFILLMENT: 'native' }, 'CLIENT'],
      [custom, {}, 'OWNER'],
      [{ ...custom, requestId: undefined }, {}, 'CLIENT'],
      [{ ...custom, style: 'Other style' }, {}, 'CLIENT'],
      [{ ...custom, targetSeconds: 30 }, {}, 'CLIENT'],
      [{ ...custom, targetSeconds: 121 }, {}, 'CLIENT'],
      [{ requestId, brief, creative, kind: 'SAMPLE', standard: true }, {}, 'CLIENT'],
    ] as const) {
      const { result, access } = submit(body, env, role);
      await expect(result).rejects.toThrow(ConflictError);
      expect(access).not.toHaveBeenCalled();
    }
  });

  it('checks the full episode, revision buffer, margin and burst limits on a closed fixed-price sandbox', async () => {
    const env = parseEnv({
      NODE_ENV: 'test', DATABASE_URL: 'postgresql://localhost/unused_test', STUDIO_AUTH: 'accounts', STUDIO_KIND: 'customer',
      STUDIO_ID: 'storyboard', STUDIO_BILLING: 'sandbox', STUDIO_FULFILLMENT: 'rehearsal',
      STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Paper', sampleCents: 100, episodeCents: 2000, episodeMinutes: 10, revisionLimit: 1, deliveryDays: 7 }),
      STUDIO_CALL_CAP_CENTS: '4', STUDIO_ORDER_CAP_CENTS: '5', STUDIO_MONTHLY_CAP_CENTS: '5', STUDIO_REHEARSAL_CENTS_PER_MINUTE: '2',
    });
    const terms = { ...episodeBrief(), fulfillmentMode: 'rehearsal', priceCents: 100, creditCents: 0, operatorCostCents: 0 };
    const estimate = await forecast({} as Tx, env, terms, 0, 0);
    expect(estimate).toMatchObject({ source: 'simulation', generationCents: 4, bufferCents: 1 });
    expect(() => assertQuoteLimits(env, terms, estimate)).not.toThrow();
    for (const change of [
      { STUDIO_CALL_CAP_CENTS: 3 }, { STUDIO_BURST_CAP_CENTS: 3 },
      { STUDIO_ORDER_CAP_CENTS: 4 }, { STUDIO_MONTHLY_CAP_CENTS: 4 },
    ]) {
      expect(() => assertQuoteLimits({ ...env, ...change }, terms, estimate)).toThrow(ConflictError);
    }
    for (const change of [{ fulfillmentMode: null }, { fulfillmentMode: 'native' }, { creditCents: 91 }, { operatorCostCents: 46 }]) {
      expect(() => assertQuoteLimits(env, { ...terms, ...change }, estimate)).toThrow(ConflictError);
    }
  });
});
