import { STORY_PREVIEW_WORDS } from '@docengine/core';
import type { Project } from '@docengine/database';
import { describe, expect, it, vi } from 'vitest';
import type { VisualProduction } from './profiles.ts';

vi.mock('@docengine/voice', async (original) => ({ ...(await original<Record<string, unknown>>()), approvedScript: vi.fn(async () => null) }));
vi.mock('./profiles.ts', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveVisualProduction: vi.fn(
    async (): Promise<VisualProduction> => ({ projectId: 'P1', mode: 'CHANNEL', revision: 0, family: null, version: null, newer: null, overrides: {}, effective: null, provenance: {}, notices: [], updatedBy: null, updatedAt: null }) as unknown as VisualProduction,
  ),
}));

const { loadStoryboardInputs } = await import('./views.ts');
const { approvedScript } = await import('@docengine/voice');

/**
 * The Storyboard page's narration choices say of each assembly whether a stand-in made any of it: a take whose audio
 * is a stand-in's, whose word timings are, or that is gone. The word timings of a take are large (every word and
 * character, timed), and every take of every assembly was read whole for the one word that says where they came from.
 * These tests keep that word asked of the database, and the mark the same.
 */

interface Take {
  id: string;
  status: string;
  audioAsset: { isMock: boolean } | null;
  alignment: { source: string; words: unknown[] } | null;
}
const words = Array.from({ length: 200 }, (_, i) => ({ word: `WORD-TIMING-${i}`, startMs: i * 90, endMs: i * 90 + 80 }));
const take = (id: string, over: Partial<Take> = {}): Take => ({ id, status: 'APPROVED', audioAsset: { isMock: false }, alignment: { source: 'PROVIDER', words }, ...over });
const entry = (generationId: string, chunkIndex: number) => ({ chunkId: `chunk-${chunkIndex}`, chunkIndex, generationId, generation: 1, sectionKey: 'S1', blockKeys: ['B1'], startMs: chunkIndex * 1000, endMs: chunkIndex * 1000 + 900, gapAfterMs: 100 });
const assembly = (id: string, version: number, takes: string[]) => ({ id, version, status: 'IN_REVIEW', complete: true, totalDurationMs: takes.length * 1000, entries: takes.map(entry) });

type TakeArgs = { where: { id: { in: string[] }; alignment?: { path: string[]; equals: string } }; select?: Record<string, unknown> };

function fakeDb(takes: Take[], assemblies: ReturnType<typeof assembly>[]) {
  const asked: TakeArgs[] = [];
  const db = {
    approval: { findFirst: async () => ({ voiceAssemblyId: assemblies[0]?.id ?? null }) },
    voiceRun: { findMany: async () => [{ id: 'run-1', number: 1, kind: 'FULL', experiment: null, variant: null, scope: { blockKeys: ['B1'] }, scriptId: 'script-1', assemblies }] },
    voiceGeneration: {
      // As the database answers: the takes asked for, those whose word timings match where that is asked, and only
      // the columns named.
      findMany: async (args: TakeArgs) => {
        asked.push(args);
        const { select } = args;
        if (!select) throw new Error('a read of takes names its columns');
        const a = args.where.alignment;
        const found = takes.filter((t) => args.where.id.in.includes(t.id)).filter((t) => !a || (t.alignment as Record<string, unknown> | null)?.[a.path[0]!] === a.equals);
        return found.map((t) => Object.fromEntries(Object.keys(select).map((k) => [k, (t as unknown as Record<string, unknown>)[k]])));
      },
    },
    job: { findFirst: async () => null },
  };
  return { db, asked };
}

const project = { id: 'P1', status: 'VOICE_REVIEW', failedFromStatus: null } as unknown as Project;

describe("the Storyboard page's narration choices", () => {
  it('mark an assembly MOCK for a stand-in\'s audio, a stand-in\'s word timings or a take that is gone, and no other', async () => {
    const takes = [
      take('real-1'),
      take('real-2', { status: 'REJECTED' }),
      take('mock-audio', { audioAsset: { isMock: true } }),
      take('mock-timings', { alignment: { source: 'MOCK', words } }),
      // A take with no word timings and no audio row is not a stand-in's by that alone.
      take('bare', { audioAsset: null, alignment: null }),
    ];
    const assemblies = [
      assembly('real', 6, ['real-1', 'real-2', 'bare']),
      assembly('with-mock-audio', 5, ['real-1', 'mock-audio']),
      assembly('with-mock-timings', 4, ['mock-timings', 'real-1']),
      assembly('with-a-take-gone', 3, ['real-1', 'gone']),
      assembly('empty', 2, []),
    ];
    const { db, asked } = fakeDb(takes, assemblies);
    const view = await loadStoryboardInputs({ db, catalog: {}, realStage: true, planningCeilingUsd: 2, toJobView: () => ({}) } as never, project);

    const options = view.runs[0]!.assemblies;
    expect(options.map((a) => [a.id, a.mock])).toEqual([
      ['real', false],
      ['with-mock-audio', true],
      ['with-mock-timings', true],
      ['with-a-take-gone', true],
      ['empty', false],
    ]);
    // What else the choices say of the takes is as it was.
    expect(options.map((a) => a.takes)).toEqual([
      { approved: 2, total: 3 },
      { approved: 2, total: 2 },
      { approved: 2, total: 2 },
      { approved: 1, total: 2 },
      { approved: 0, total: 0 },
    ]);
    expect(options[0]).toMatchObject({ gateApproved: true, approval: 'UNREVIEWED', complete: true, totalDurationMs: 3000 });
    expect(options[1]).toMatchObject({ gateApproved: false, approval: 'TAKES_APPROVED' });

    // No read of the takes carries their word timings: the one word is asked of the database.
    expect(asked).toHaveLength(2);
    for (const a of asked) expect(a.select).not.toHaveProperty('alignment');
    expect(asked[1]!.where.alignment).toEqual({ path: ['source'], equals: 'MOCK' });
    expect(asked[1]!.select).toEqual({ id: true });
    expect([...asked[0]!.where.id.in].sort()).toEqual(['bare', 'gone', 'mock-audio', 'mock-timings', 'real-1', 'real-2']);
    expect(asked[1]!.where.id.in).toEqual(asked[0]!.where.id.in);
    expect(JSON.stringify(view)).not.toContain('WORD-TIMING');
  });

  it('are offered for an episode\'s story only once its narration is approved (KI-974): the server refuses a preview', async () => {
    vi.mocked(approvedScript).mockResolvedValue({ id: 'script-1', version: 1 } as never);
    const look = async (over: object) => {
      const { db } = fakeDb([take('real-1')], [assembly('gate', 1, ['real-1'])]);
      Object.assign(db, { script: { findUnique: async () => null } });
      const deps = { db, catalog: {}, realStage: true, planningCeilingUsd: 2, toJobView: () => ({}) };
      const { kind, blocked } = await loadStoryboardInputs(deps as never, { ...project, ...over } as Project);
      return { kind, waits: blocked === STORY_PREVIEW_WORDS.plan };
    };
    expect(await look({ kind: 'EPISODE_STORY' })).toEqual({ kind: null, waits: true });
    expect(await look({ kind: 'EPISODE_STORY', status: 'VOICE_COMPLETE' })).toEqual({ kind: 'PHASE', waits: false });
    expect(await look({ kind: 'FILM' })).toEqual({ kind: 'PREVIEW', waits: false });
    vi.mocked(approvedScript).mockResolvedValue(null);
  });
});
