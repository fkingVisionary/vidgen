import { ConflictError } from '@docengine/pipeline';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { meets } from '../../../../test/fixtures/where.ts';
import type { AppContainer } from '../container.ts';
import { animationRoutes } from './animation.ts';

/**
 * The estimate's default version (KI-927): the newest approved storyboard of the whole film, never an approved
 * preview, which is estimated only when it is named. A fake container: no database, no network.
 */

const PROJECT = '00000000-0000-7000-8000-0000000000a1';
const FULL = '00000000-0000-7000-8000-0000000000b1';
const PREVIEW = '00000000-0000-7000-8000-0000000000b2';

interface Board {
  id: string;
  projectId: string;
  scope: 'FULL' | 'PARTIAL';
  status: string;
  version: number;
  /** What a preview was timed by, and the approved storyboards of its project (KI-992). */
  voiceRun?: { kind: string };
  voiceAssembly?: { complete: boolean };
  project?: { kind: string; storyboards: { scope: string; status: string }[] };
}

let open: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of open) await app.close();
  open = [];
});

/** The routes over these storyboard versions; the table answers a query by the query's own conditions, newest first. */
async function start(boards: Board[]) {
  const estimated: string[] = [];
  const c = {
    env: { STUDIO_MAX_VIDEO_COST_USD: 50, ANIMATION_MAX_COST_USD: 20 },
    db: {
      project: { findUnique: async () => ({ id: PROJECT, slug: 'the-robbers', channelGuideId: null, format: null, channel: null }) },
      storyboard: {
        findFirst: async (a: { where: Record<string, unknown> }) => boards.filter((b) => meets(b, a.where)).sort((x, y) => y.version - x.version)[0] ?? null,
      },
    },
    animation: {
      estimate: async (_projectId: string, storyboardId: string) => {
        estimated.push(storyboardId);
        return { storyboardId, totalUsd: 4, ceilingUsd: 20, blocked: null };
      },
    },
  } as unknown as AppContainer;
  const app = Fastify() as unknown as FastifyInstance;
  open.push(app);
  app.setErrorHandler((err, _req, reply) => reply.status(err instanceof ConflictError ? 409 : 500).send({ message: (err as Error).message }));
  await animationRoutes(app, c);
  const estimate = (query = '') => app.inject({ method: 'GET', url: `/api/projects/${PROJECT}/animation/estimate${query}` });
  return { estimate, estimated };
}

const board = (id: string, scope: Board['scope'], version: number, status = 'APPROVED'): Board => ({ id, projectId: PROJECT, scope, status, version });

describe('GET /api/projects/:id/animation/estimate', () => {
  it('estimates the newest approved storyboard of the whole film by default, not a newer approved preview', async () => {
    const s = await start([board(FULL, 'FULL', 1), board(PREVIEW, 'PARTIAL', 2)]);
    const res = await s.estimate();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ storyboardId: FULL, totalUsd: 4 });
    expect(s.estimated).toEqual([FULL]);
  });

  it("estimates a story's preview planned on its whole recording by default (KI-992), a film's never", async () => {
    const whole = (kind: string): Board => ({ ...board(PREVIEW, 'PARTIAL', 2), voiceRun: { kind: 'FULL' }, voiceAssembly: { complete: true }, project: { kind, storyboards: [] } });
    const s = await start([whole('EPISODE_STORY')]);
    expect((await s.estimate()).json()).toMatchObject({ storyboardId: PREVIEW });
    expect((await (await start([whole('FILM')])).estimate()).statusCode).toBe(409);
  });

  it('estimates a preview when it is named', async () => {
    const s = await start([board(FULL, 'FULL', 1), board(PREVIEW, 'PARTIAL', 2)]);
    expect((await s.estimate(`?storyboardId=${PREVIEW}`)).json()).toMatchObject({ storyboardId: PREVIEW });
    expect(s.estimated).toEqual([PREVIEW]);
  });

  it('has nothing to estimate by default while only a preview is approved', async () => {
    const s = await start([board(FULL, 'FULL', 1, 'IN_REVIEW'), board(PREVIEW, 'PARTIAL', 2)]);
    const res = await s.estimate();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ message: 'The project has no approved storyboard version to render' });
    expect(s.estimated).toEqual([]);
  });
});
