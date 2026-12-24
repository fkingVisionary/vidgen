import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { ProjectService } from '@docengine/pipeline';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { seedAnimationLibrary } from '../channel/seed.ts';
import { setProjectChannel } from '../channel/service.ts';
import { lastRenderLike, likeBand, RENDERS_LOOKED_AT } from './render-history.ts';

/**
 * NS-4: what the channel's last render like the one estimated now really cost, read by the database from the renders'
 * own rows (their reports are counted there, never loaded). Real SQL: the band, the order and the bad rows it must
 * pass over are the query's own.
 */

const db = useTestDatabase();

async function channelWithFilm(title = 'Tulip Mania') {
  const { channelId } = await seedAnimationLibrary(db, createProviders(ALL_MOCK).storage);
  const p = await new ProjectService({ db }).createProject({ ...tulipInput, title }, 'test');
  await setProjectChannel(db, p.id, channelId);
  const script = await db.script.create({ data: { projectId: p.id, version: 1, status: 'APPROVED' } });
  const board = await db.storyboard.create({ data: { projectId: p.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
  return { channelId, projectId: p.id, boardId: board.id };
}

const drawn = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: 'character', key: `c-${i}`, costUsd: 0.04 }));

describe('the last render like this one (NS-4)', () => {
  it('the band: from half to twice as many new pictures, never narrower than ten', () => {
    expect(likeBand(237)).toEqual({ least: 118, most: 474 });
    expect(likeBand(15)).toEqual({ least: 7, most: 30 });
    expect(likeBand(4)).toEqual({ least: 2, most: 14 });
    expect(likeBand(0)).toEqual({ least: 0, most: 10 });
    expect(likeBand(-3)).toEqual({ least: 0, most: 10 });
  });

  it("gives the channel's most recent finished render that drew about as many new pictures, with its estimate, spend and limit", async () => {
    const f = await channelWithFilm();
    const at = (day: number) => new Date(Date.UTC(2026, 11, day, 12));
    const row = (o: { status?: 'SUCCEEDED' | 'FAILED' | 'RUNNING'; day: number; estimate: number | null; spent: number | null; newCast: unknown; finished?: boolean }) =>
      db.animationRender.create({
        data: {
          projectId: f.projectId, storyboardId: f.boardId, storyboardVersion: 1, status: o.status ?? 'SUCCEEDED', estimatedCostUsd: o.estimate, costUsd: o.spent, maxCostUsd: 25,
          finishedAt: o.finished === false ? null : at(o.day), report: o.newCast === undefined ? undefined : ({ durationMs: 4000, newCast: o.newCast } as object),
        },
      });
    // Nothing yet.
    expect(await lastRenderLike(db, f.channelId, 230)).toBeNull();
    // A story's first render (its whole cast drawn), then later renders of the finished story (a handful each).
    await row({ day: 1, estimate: 12.12, spent: 23.8, newCast: drawn(237) });
    await row({ day: 5, estimate: 3.9, spent: 6.07, newCast: drawn(19) });
    await row({ day: 9, estimate: 3.6, spent: 4.0648, newCast: drawn(15) });
    // Rows the answer must pass over: failed, unfinished, unpriced (a MOCK render costs nothing), and reports with no
    // list of new pictures or one that is not a list (the database must not stop on them).
    await row({ day: 10, status: 'FAILED', estimate: 12, spent: 20, newCast: drawn(240) });
    await row({ day: 11, status: 'RUNNING', estimate: 12, spent: null, newCast: drawn(240), finished: false });
    await row({ day: 12, estimate: 0, spent: 0, newCast: drawn(240) });
    await row({ day: 13, estimate: 12, spent: 21, newCast: undefined });
    await row({ day: 14, estimate: 12, spent: 21, newCast: 'many' });
    await row({ day: 15, estimate: 12, spent: 21, newCast: { characters: 240 } });

    // A new story's first render is set beside the last first render, not beside the cheap re-renders after it.
    expect(await lastRenderLike(db, f.channelId, 230)).toEqual({ estimateUsd: 12.12, spentUsd: 23.8, limitUsd: 25, newImages: 237, finishedAt: at(1).toISOString() });
    // A re-render of a finished story is set beside the most recent such.
    expect(await lastRenderLike(db, f.channelId, 12)).toEqual({ estimateUsd: 3.6, spentUsd: 4.0648, limitUsd: 25, newImages: 15, finishedAt: at(9).toISOString() });
    // The band decides, then the date: 36 expected reaches down to 18, so the render of 19 is like it and the one of 15 is not.
    expect(await lastRenderLike(db, f.channelId, 36)).toMatchObject({ newImages: 19, spentUsd: 6.07 });
    // None like it: nothing is said rather than something misleading.
    expect(await lastRenderLike(db, f.channelId, 60)).toBeNull();
    expect(await lastRenderLike(db, f.channelId, 2000)).toBeNull();
  });

  it("looks at this channel's renders only, and only at its few most recent", async () => {
    const f = await channelWithFilm();
    const other = await db.channel.create({ data: { slug: 'another-channel', name: 'Another channel' } });
    const p2 = await new ProjectService({ db }).createProject({ ...tulipInput, title: 'Another film' }, 'test');
    await db.project.update({ where: { id: p2.id }, data: { channelId: other.id } });
    const script = await db.script.create({ data: { projectId: p2.id, version: 1, status: 'APPROVED' } });
    const board = await db.storyboard.create({ data: { projectId: p2.id, scriptId: script.id, version: 1, status: 'APPROVED', scope: 'FULL' } });
    await db.animationRender.create({ data: { projectId: p2.id, storyboardId: board.id, storyboardVersion: 1, status: 'SUCCEEDED', estimatedCostUsd: 9, costUsd: 18, maxCostUsd: 25, finishedAt: new Date(), report: { newCast: drawn(200) } } });
    expect(await lastRenderLike(db, f.channelId, 200)).toBeNull();
    expect(await lastRenderLike(db, other.id, 200)).toMatchObject({ estimateUsd: 9, spentUsd: 18, newImages: 200 });
    expect(HISTORY_ECONOMICS_CHANNEL.slug).not.toBe('another-channel');

    // An old first render, then more recent small ones than are looked at: the old one is out of sight.
    const day = (d: number) => new Date(Date.UTC(2026, 0, 1 + d));
    await db.animationRender.create({ data: { projectId: f.projectId, storyboardId: f.boardId, storyboardVersion: 1, status: 'SUCCEEDED', estimatedCostUsd: 12, costUsd: 24, maxCostUsd: 25, finishedAt: day(0), report: { newCast: drawn(220) } } });
    expect(await lastRenderLike(db, f.channelId, 200)).toMatchObject({ spentUsd: 24 });
    for (let i = 1; i <= RENDERS_LOOKED_AT; i++) {
      await db.animationRender.create({ data: { projectId: f.projectId, storyboardId: f.boardId, storyboardVersion: 1, status: 'SUCCEEDED', estimatedCostUsd: 3, costUsd: 4, maxCostUsd: 25, finishedAt: day(i), report: { newCast: drawn(3) } } });
    }
    expect(await lastRenderLike(db, f.channelId, 200)).toBeNull();
    expect(await lastRenderLike(db, f.channelId, 3)).toMatchObject({ spentUsd: 4, finishedAt: day(RENDERS_LOOKED_AT).toISOString() });
  });
});
