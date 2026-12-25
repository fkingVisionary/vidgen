import { describe, expect, it } from 'vitest';
import type { Database } from '@docengine/database';
import { EVENT } from '@docengine/pipeline';
import { candidateSnap, memberSnap, snapshotOf } from '../../../../../test/fixtures/episode-director.ts';
import type { DirectorCtx, EpisodeSnapshot } from '../director-ctx.ts';
import type { ProductionView } from '../production-facts.ts';
import { loadFirstStory } from './first-story.ts';
import { segmentMarks } from './producing.ts';

/**
 * KI-927: a story's render is a render of its whole storyboard. A project can also hold an approved preview (a
 * storyboard of part of it) with a finished render of its own, newer than the story's: that one never stands as the
 * story's segment, nor as the render its owner watches at Stop 2.
 */

const P1 = '00000000-0000-7000-8000-0000000000a1';
const SCRIPT = '00000000-0000-7000-8000-0000000000b1';
const VOICE = '00000000-0000-7000-8000-0000000000b2';
const at = (min: number) => new Date(Date.UTC(2026, 11, 5, 10, min));

interface RenderRow {
  id: string;
  projectId: string;
  status: string;
  assetId: string | null;
  voiceAssemblyId: string;
  storyboardId: string;
  report: unknown;
  createdAt: Date;
  asset: { durationMs: number };
  storyboard: { scope: 'FULL' | 'PARTIAL'; status: string; version: number };
}

const render = (id: string, scope: 'FULL' | 'PARTIAL', min: number, o: Partial<RenderRow> = {}): RenderRow => ({
  id,
  projectId: P1,
  status: 'SUCCEEDED',
  assetId: `asset-${id}`,
  voiceAssemblyId: VOICE,
  storyboardId: `board-${id}`,
  report: { durationMs: 480_000, narrationOffsetMs: 0 },
  createdAt: at(min),
  asset: { durationMs: 480_000 },
  storyboard: { scope, status: 'APPROVED', version: scope === 'FULL' ? 1 : 2 },
  ...o,
});

/**
 * The tables the two loads read, answered as the database would: a render is returned only when it meets the query's
 * own conditions (its project, its status, and whatever the query asks of its storyboard), newest first. Every
 * render here has a non-advisory ANIMATION pass that its Autopilot gave the episode.
 */
function dbOf(renders: RenderRow[]): Database {
  const meets = (r: RenderRow, where: { projectId?: string | { in: string[] }; status?: string; storyboard?: Partial<RenderRow['storyboard']> }) =>
    (where.projectId === undefined || (typeof where.projectId === 'string' ? r.projectId === where.projectId : where.projectId.in.includes(r.projectId))) &&
    (where.status === undefined || r.status === where.status) &&
    Object.entries(where.storyboard ?? {}).every(([k, v]) => r.storyboard[k as keyof RenderRow['storyboard']] === v);
  const found = (a: { where: Parameters<typeof meets>[1] }) => renders.filter((r) => meets(r, a.where)).sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
  const judgements = (a: { where: { artifactId?: string | { in: string[] } } }) => {
    const ids = typeof a.where.artifactId === 'string' ? [a.where.artifactId] : (a.where.artifactId?.in ?? []);
    return renders.filter((r) => ids.includes(r.id)).map((r) => ({ id: `pass-${r.id}`, artifactId: r.id, verdict: 'PASS', advisory: false }));
  };
  return {
    animationRender: { findMany: async (a: never) => found(a), findFirst: async (a: never) => found(a)[0] ?? null },
    script: { findFirst: async () => ({ id: SCRIPT, version: 1 }) },
    voiceAssembly: { findFirst: async () => ({ id: VOICE }) },
    judgement: { findMany: async (a: never) => judgements(a), findFirst: async (a: never) => judgements(a)[0] ?? null },
    projectEvent: {
      findFirst: async () => null,
      findMany: async (a: { where: { type: string } }) => (a.where.type === EVENT.AUTOPILOT_ACTION ? renders.map((r) => ({ data: { action: 'APPROVED', segment: true, judgementId: `pass-${r.id}` } })) : []),
    },
  } as unknown as Database;
}

/** An episode producing order v1 of one story (K1), whose approved narration is VOICE. */
function producing(): { snap: EpisodeSnapshot; view: Pick<ProductionView, 'segments' | 'stories'> } {
  const base = snapshotOf({ episode: { status: 'PRODUCING', storiesTarget: 1, pitchedStories: 1, orderVersion: 1, oneStoryFirst: true } });
  const candidates = [candidateSnap(1, { status: 'ACCEPTED', projectId: P1 })];
  const snap: EpisodeSnapshot = { ...base, candidates, members: [memberSnap(1, { projectId: P1, status: 'STORYBOARD_APPROVED', activeJobs: [], lastResearchJob: null })], resumes: [] };
  const segment = { id: 'seg-1', orderVersion: 1, position: 1, role: 'STORY', segmentKey: 'S1', candidateId: candidates[0]!.id, storyProjectId: P1, status: 'PLANNED', assetId: null, animationRenderId: null, inputHash: null, durationMs: null, narrationOffsetMs: null };
  const story = { voice: { id: VOICE, totalDurationMs: 470_000 } };
  return { snap, view: { segments: [segment], stories: new Map([[candidates[0]!.key, story]]) } as unknown as Pick<ProductionView, 'segments' | 'stories'> };
}

describe('KI-927: a render of an approved preview storyboard is not the story’s render', () => {
  it('marks the segment with the render of the whole story, not the newer render of its preview', async () => {
    const { snap, view } = producing();
    const marks = await segmentMarks(dbOf([render('full', 'FULL', 0), render('preview', 'PARTIAL', 30, { report: { durationMs: 20_000, narrationOffsetMs: 0 } })]), snap, view);
    expect(marks).toMatchObject([{ segmentKey: 'S1', projectId: P1, renderId: 'full', assetId: 'asset-full', judgementId: 'pass-full', durationMs: 480_000 }]);
  });

  it('marks nothing while the preview is the only thing rendered: the story still waits for its own render', async () => {
    const { snap, view } = producing();
    expect(await segmentMarks(dbOf([render('preview', 'PARTIAL', 30)]), snap, view)).toEqual([]);
    // As before: a render of the whole story's storyboard that is no longer approved does not count either.
    expect(await segmentMarks(dbOf([render('old', 'FULL', 0, { storyboard: { scope: 'FULL', status: 'SUPERSEDED', version: 1 } })]), snap, view)).toEqual([]);
  });

  it('gives Stop 2 the render of the whole story to watch, and none when only a preview is rendered', async () => {
    const { snap } = producing();
    const ctx = (renders: RenderRow[]) => ({ db: dbOf(renders), nudgeMembers: () => undefined }) as unknown as DirectorCtx;
    const both = await loadFirstStory(ctx([render('full', 'FULL', 0), render('preview', 'PARTIAL', 30)]), snap, snap.candidates);
    expect(both?.render).toEqual({ id: 'full', storyboardId: 'board-full', storyboardVersion: 1, judgementId: 'pass-full' });
    // KI-968: when it was last asked to be rendered is its newest whole render too. A preview made after the owner's
    // "Fix this" read as that fix being rendered, and the finished story was never offered again.
    expect(both?.renderedAt).toEqual(at(0));
    const previewOnly = await loadFirstStory(ctx([render('preview', 'PARTIAL', 30)]), snap, snap.candidates);
    expect(previewOnly).toMatchObject({ render: null, renderedAt: null });
  });
});
