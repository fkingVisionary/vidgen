import type { Database } from '@docengine/database';
import { describe, expect, it } from 'vitest';
import { JUDGEMENT_VIEW_SELECT, loadJudgePanel, toJudgementView } from './views.ts';

/**
 * The Judge panel reads a project's fifty newest judgements. Each row keeps the whole rubric it was scored with, which
 * no view returns: the panel asks the database for the view's own columns only. These tests keep the rubric out of
 * that read, and the view the same from the narrow row as from the whole one.
 */

const RUBRIC = { version: 'r7', criteria: Array.from({ length: 40 }, (_, i) => ({ key: `THE-RUBRIC-${i}`, weight: 1, guidance: 'a long paragraph of guidance' })) };

/** A judgement as its table holds it. */
const judgement = (n: number, over: Record<string, unknown> = {}) => ({
  id: `judgement-${n}`,
  projectId: 'project-1',
  gate: 'ANIMATION',
  artifactKind: 'animation_render',
  artifactId: `render-${n}`,
  artifactVersion: null,
  verdict: 'SEND_BACK',
  summary: 'The second scene holds on an empty street',
  score: 6.4,
  scores: [{ criterion: 'look', score: 6, weight: 2, note: 'flat' }],
  fixes: [{ target: { kind: 'scene', ref: 'SH002' }, instruction: 'Put the narrator in the street' }],
  risks: [{ level: 'LOW', note: 'none' }],
  precheck: false,
  rubricVersion: 'r7',
  rubric: RUBRIC,
  model: 'judge-model',
  costUsd: { toString: () => '0.0312', valueOf: () => 0.0312 },
  providerCallId: `ledger-${n}`,
  autonomyLevel: 'L1',
  advisory: true,
  createdAt: new Date(Date.UTC(2026, 2, n, 9)),
  ...over,
});

type Args = { where?: unknown; orderBy?: unknown; take?: number; select?: Record<string, true> };

function fakeDb(rows: ReturnType<typeof judgement>[]) {
  const asked: Args[] = [];
  const db = {
    project: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === 'project-1' ? { channel: { id: 'channel-1', slug: 'a-channel', name: 'A channel', autonomyLevel: 'L1' } } : null) },
    judgement: {
      // As the database answers: the newest first, no more than asked for, and only the columns named.
      findMany: async (args: Args) => {
        asked.push(args);
        const newest = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, args.take);
        return newest.map((r) => (args.select ? Object.fromEntries(Object.keys(args.select).map((k) => [k, (r as Record<string, unknown>)[k]])) : r));
      },
    },
    projectEvent: { findMany: async () => [{ id: 'event-1', message: 'Sent back to the storyboard', data: { action: 'SENT_BACK', gate: 'ANIMATION', judgementId: 'judgement-2' }, createdAt: new Date(Date.UTC(2026, 2, 2, 10)) }] },
  };
  return { db: db as unknown as Database, asked };
}

const autopilot = { state: async () => ({ enabled: true }) as never };

describe('the Judge panel', () => {
  it('reads the judgements without their rubric, and shows each as its whole row would', async () => {
    const rows = [judgement(1), judgement(2, { verdict: 'PASS', costUsd: null, score: null, precheck: true, model: null }), judgement(3)];
    const { db, asked } = fakeDb(rows);
    const panel = await loadJudgePanel(db, autopilot, 'project-1');

    expect(panel.judgements).toEqual([rows[2]!, rows[1]!, rows[0]!].map((r) => toJudgementView(r as never)));
    expect(panel.judgements[0]).toMatchObject({ id: 'judgement-3', gate: 'ANIMATION', artifactId: 'render-3', verdict: 'SEND_BACK', score: 6.4, costUsd: 0.0312, advisory: true, createdAt: '2026-03-03T09:00:00.000Z' });
    expect(panel.judgements[1]).toMatchObject({ costUsd: null, score: null, precheck: true, model: null });
    expect(JSON.stringify(panel)).not.toContain('THE-RUBRIC');
    expect(panel.channel).toEqual({ id: 'channel-1', slug: 'a-channel', name: 'A channel', autonomyLevel: 'L1' });
    expect(panel.actions).toEqual([{ id: 'event-1', action: 'SENT_BACK', gate: 'ANIMATION', judgementId: 'judgement-2', message: 'Sent back to the storyboard', createdAt: '2026-03-02T10:00:00.000Z' }]);

    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ where: { projectId: 'project-1' }, orderBy: { createdAt: 'desc' }, take: 50, select: JUDGEMENT_VIEW_SELECT });
    expect(asked[0]!.select).not.toHaveProperty('rubric');
  });

  it('asks for every column the view is made of, and for no other', () => {
    const view = toJudgementView(judgement(1) as never);
    expect(Object.keys(JUDGEMENT_VIEW_SELECT).sort()).toEqual(Object.keys(view).sort());
    for (const unread of ['rubric', 'projectId', 'providerCallId', 'autonomyLevel']) expect(JUDGEMENT_VIEW_SELECT).not.toHaveProperty(unread);
  });

  it('an unknown project is not found', async () => {
    await expect(loadJudgePanel(fakeDb([]).db, autopilot, 'project-9')).rejects.toThrow(/not found/i);
  });
});
