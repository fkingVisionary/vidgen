import { AnimationRenderJobInput, type AnimationEstimateView } from '@docengine/core';
import type { Database } from '@docengine/database';
import { describe, expect, it, vi } from 'vitest';
import { AnimationService, type AnimationServiceDeps, type RenderAsked } from './service.ts';

/**
 * KI-968: a render is asked for only with an input its job can read. One it could not read failed the job as it began,
 * after the render was already counted: a story went without its new render, and the owner's words with it.
 */

const PROJECT = '01900000-0000-7000-8000-00000000aaaa';
const BOARD = '01900000-0000-7000-8000-00000000bbbb';

/** The service over a project whose storyboard v1 is approved, and what it wrote (the job's input, the render's row). */
function asked() {
  const written: { input: unknown }[] = [];
  const done: string[] = [];
  const rows: { id: string }[] = [];
  const project = { id: PROJECT, slug: 'a-story', metadata: {} };
  const tx = {
    storyboard: { findUnique: async () => ({ status: 'APPROVED', version: 1, voiceAssemblyId: null }) },
    project: { findUniqueOrThrow: async () => project },
    animationRender: { create: async ({ data }: { data: { id: string } }) => rows.push(data) },
  };
  const projects = {
    // As ProjectService.animationRenderJob: what `prepare` gives is written, and nothing is when it throws.
    animationRenderJob: async (_id: string, _actor: string, _message: string, prepare: (t: unknown) => Promise<{ input: unknown; onQueued: (t: unknown, j: { id: string }) => Promise<void> }>, before?: (t: unknown) => Promise<void>) => {
      await before?.(tx);
      const p = await prepare(tx);
      written.push({ input: p.input });
      await p.onQueued(tx, { id: 'job-1' });
      return { id: 'job-1' };
    },
  };
  const service = new AnimationService({ db: { project: { findUnique: async () => project } } as unknown as Database, projects, ceilingUsd: 3, realStage: true } as unknown as AnimationServiceDeps);
  vi.spyOn(service, 'estimate').mockResolvedValue({ version: 1, blocked: null, totalUsd: 0.6 } as AnimationEstimateView);
  vi.spyOn(service, 'get').mockImplementation(async (id) => ({ id }) as never);
  const ask = (opts: RenderAsked) => service.render(PROJECT, { storyboardId: BOARD, version: 1, confirm: true, maxCostUsd: 3 }, 'director', opts);
  const render = (fixes?: Record<string, string[]>) => ask(fixes ? { fixes } : {});
  return { written, rows, done, tx, ask, render };
}

describe('AnimationService.render reads its own job input first (KI-968)', () => {
  it('writes the job and the render for an input the job reads, with its fixes as given', async () => {
    const s = asked();
    await s.render({ '*': ['x'.repeat(500)], SH002: ['Hold it.'] });
    expect(s.rows).toHaveLength(1);
    expect(AnimationRenderJobInput.parse(s.written[0]!.input)).toMatchObject({ renderId: s.rows[0]!.id, storyboardId: BOARD, version: 1, fixes: { '*': ['x'.repeat(500)], SH002: ['Hold it.'] } });
    // Without fixes (the owner's own render), as before.
    const own = asked();
    await own.render();
    expect(own.written[0]!.input).not.toHaveProperty('fixes');
  });

  it.each([
    ['a note over the length the job reads', { '*': ['x'.repeat(501)] }],
    ['more notes than the job reads for one scene', { '*': Array.from({ length: 9 }, (_, i) => `Note ${i}`) }],
    ['an empty note', { SH002: [''] }],
  ])('refuses %s, with nothing written', async (_name, fixes) => {
    const s = asked();
    await expect(s.render(fixes)).rejects.toThrow('This render cannot be started: a note sent with it is empty or too long, or there are too many notes for one scene. Nothing was started');
    await expect(s.render(fixes)).rejects.toMatchObject({ name: 'ConflictError' });
    expect(s.written).toEqual([]);
    expect(s.rows).toEqual([]);
  });

  it('does what goes with a render in its own transaction, before it is checked and once it is queued (KI-984)', async () => {
    const s = asked();
    const step = (name: string) => async (t: unknown) => {
      expect(t).toBe(s.tx);
      s.done.push(`${name}: ${s.rows.length} rendered`);
    };
    await s.ask({ before: step('before'), after: step('after') });
    expect(s.done).toEqual(['before: 0 rendered', 'after: 1 rendered']);
    // What has to be given up first cannot be: nothing is asked for.
    const refused = asked();
    await expect(refused.ask({ before: async () => Promise.reject(new Error('the episode is finished')), after: step('after') })).rejects.toThrow('the episode is finished');
    expect([refused.written, refused.rows]).toEqual([[], []]);
  });
});
