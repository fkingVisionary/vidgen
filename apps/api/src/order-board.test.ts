import { boardIssue, boardScript, boardStages, type BoardScene, type StudioBoard } from '@docengine/core';
import type { Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { AppContainer } from './container.ts';
import type { Env } from './env.ts';
import { createBrief, type User } from './order-create.ts';
import { Creative } from './order-creative.ts';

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
