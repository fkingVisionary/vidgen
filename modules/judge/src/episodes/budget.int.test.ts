import { NotFoundError } from '@docengine/pipeline';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedSayWhatChannel } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { FRAME_RESERVE_USD, canCommit, commitmentUsd, committedUsd, episodeBudget, grantsFor, isOpen } from './budget.ts';
import { seedCall, seedEpisode, seedGrant, seedStory, type SeedChannel, type SeededEpisode } from './cost-fixtures.ts';

const db = useTestDatabase();

describe('the committed cost (§11.2)', () => {
  let channel: SeedChannel;
  let ep: SeededEpisode;

  beforeEach(async () => {
    channel = await seedSayWhatChannel(db);
    ep = await seedEpisode(db, channel, { storyCapUsd: 16, episodeCapUsd: 110 });
  });

  it('is what the members spent plus the open members’ headroom', async () => {
    await seedCall(db, { projectId: ep.frameProjectId, task: 'episode.pitch', actualUsd: 0.4 });
    const k1 = await seedStory(db, ep, { key: 'K1', segment: { segmentKey: 'S1', position: 2 } });
    await seedCall(db, { projectId: k1.projectId, actualUsd: 3 });
    await seedCall(db, { projectId: k1.projectId, estimatedUsd: 0.25 });
    await seedCall(db, { projectId: k1.projectId, basis: 'UNPRICED' });
    await seedStory(db, ep, { key: 'K2' });
    const k3 = await seedStory(db, ep, { key: 'K3' });
    await seedCall(db, { projectId: k3.projectId, actualUsd: 17 }); // over its cap: its spend counts, its headroom is 0
    // Not members: another episode's story, a film, and a call of no project.
    const other = await seedEpisode(db, channel);
    const stranger = await seedStory(db, other, { key: 'K1' });
    await seedCall(db, { projectId: stranger.projectId, actualUsd: 50 });
    const film = await db.project.create({ data: { slug: 'a-film', title: 'A film', topic: 'A film (test)' } });
    await seedCall(db, { projectId: film.id, actualUsd: 50 });
    await seedCall(db, { projectId: null, actualUsd: 50 });

    const budget = await episodeBudget(db, ep.episodeId);
    expect(budget.members.map((m) => [m.role, m.spentUsd, m.capUsd, m.open, m.headroomUsd])).toEqual([
      ['FRAME', 0.4, FRAME_RESERVE_USD, true, 5.6],
      ['STORY', 3.25, 16, true, 12.75],
      ['STORY', 0, 16, true, 16],
      ['STORY', 17, 16, true, 0],
    ]);
    expect(budget.spentUsd).toBe(20.65);
    expect(budget.committedUsd).toBe(0.4 + 5.6 + 3.25 + 12.75 + 16 + 17);
    expect(budget.headroomUsd).toBe(55);
    expect(budget.episodeCapUsd).toBe(110);
    expect(budget.storyCapUsd).toBe(16);
    expect(await committedUsd(db, ep.episodeId)).toBe(55);
  });

  it('releases a finished story’s unspent cap', async () => {
    await db.episode.update({ where: { id: ep.episodeId }, data: { orderVersion: 2 } });
    const k1 = await seedStory(db, ep, { key: 'K1', segment: { segmentKey: 'S1', position: 2, status: 'RENDERED', orderVersion: 2 } });
    const k2 = await seedStory(db, ep, { key: 'K2', segment: { segmentKey: 'S2', position: 4, status: 'PLANNED', orderVersion: 2 } });
    // RENDERED only in an earlier order version: not finished in this one.
    const k3 = await seedStory(db, ep, { key: 'K3', segment: { segmentKey: 'S3', position: 6, status: 'RENDERED', orderVersion: 1 } });
    await seedCall(db, { projectId: k1.projectId, actualUsd: 9 });
    await seedCall(db, { projectId: k2.projectId, actualUsd: 9 });
    await seedCall(db, { projectId: k3.projectId, actualUsd: 9 });

    const budget = await episodeBudget(db, ep.episodeId);
    const byProject = new Map(budget.members.map((m) => [m.projectId, m]));
    expect(byProject.get(k1.projectId)).toMatchObject({ finished: true, open: false, spentUsd: 9, headroomUsd: 0 });
    expect(byProject.get(k2.projectId)).toMatchObject({ finished: false, open: true, spentUsd: 9, headroomUsd: 7 });
    expect(byProject.get(k3.projectId)).toMatchObject({ finished: false, open: true, spentUsd: 9, headroomUsd: 7 });
    expect(budget.committedUsd).toBe(6 + 9 + (9 + 7) + (9 + 7));
  });

  it('raises a cap by its grants', async () => {
    const k1 = await seedStory(db, ep, { key: 'K1' });
    await seedCall(db, { projectId: k1.projectId, actualUsd: 15 });
    await seedGrant(db, ep, { projectId: k1.projectId, usd: 2, reason: 'Fix the third shot (test)' });
    await seedGrant(db, ep, { projectId: k1.projectId, usd: 1.25, reason: 'Fix the narration (test)' });
    await seedGrant(db, ep, { projectId: ep.frameProjectId, usd: 1.5, reason: 'Re-voice the frame (test)' });

    const grants = await grantsFor(db, ep.episodeId);
    expect(grants.get(k1.projectId)).toMatchObject({ projectId: k1.projectId, usd: 3.25 });
    expect(grants.get(k1.projectId)!.grants.map((g) => [g.usd, g.reason])).toEqual([
      [2, 'Fix the third shot (test)'],
      [1.25, 'Fix the narration (test)'],
    ]);
    expect(grants.get(ep.frameProjectId)?.usd).toBe(1.5);

    const budget = await episodeBudget(db, ep.episodeId);
    const [frame, story] = budget.members;
    expect([frame!.capUsd, frame!.headroomUsd, frame!.grantsUsd]).toEqual([7.5, 7.5, 1.5]);
    expect([story!.capUsd, story!.headroomUsd, story!.grantsUsd]).toEqual([19.25, 4.25, 3.25]);
    expect(budget.grantsUsd).toBe(4.75);
    expect(budget.committedUsd).toBe(7.5 + 15 + 4.25);
  });

  it('refuses a grant whose data it cannot read', async () => {
    await seedGrant(db, ep, { projectId: 'not-a-uuid', usd: 2, reason: 'x' });
    await expect(grantsFor(db, ep.episodeId)).rejects.toThrow(/does not read as \{projectId, usd, reason\}/);
    await expect(episodeBudget(db, ep.episodeId)).rejects.toThrow(/does not read/);
  });

  it('counts an archived project’s spend but gives it no headroom', async () => {
    const k4 = await seedStory(db, ep, { key: 'K4', archived: true });
    await seedCall(db, { projectId: k4.projectId, actualUsd: 2.5 });
    const budget = await episodeBudget(db, ep.episodeId);
    expect(budget.members.find((m) => m.projectId === k4.projectId)).toMatchObject({ archived: true, open: false, spentUsd: 2.5, headroomUsd: 0 });
    expect(budget.committedUsd).toBe(6 + 2.5);
  });

  it('counts the frame reserve from the pitch', async () => {
    expect(await committedUsd(db, ep.episodeId)).toBe(FRAME_RESERVE_USD);
    await seedCall(db, { projectId: ep.frameProjectId, task: 'episode.pitch', actualUsd: 0.45 });
    expect(await committedUsd(db, ep.episodeId)).toBe(6);
    await seedCall(db, { projectId: ep.frameProjectId, actualUsd: 6.55 });
    expect(await committedUsd(db, ep.episodeId)).toBe(7);
  });

  it('re-activating a reserve commits exactly what commitmentUsd says', async () => {
    const k5 = await seedStory(db, ep, { key: 'K5', archived: true });
    await seedCall(db, { projectId: k5.projectId, actualUsd: 6.5 });
    const before = await committedUsd(db, ep.episodeId);
    const x = commitmentUsd({ kind: 'REACTIVATE', storyCapUsd: 16, spentUsd: 6.5 });
    expect(x).toBe(9.5);
    await db.project.update({ where: { id: k5.projectId }, data: { archivedAt: null } });
    expect(await committedUsd(db, ep.episodeId)).toBe(before + x);
  });

  it('commits up to the cap exactly, and refuses a micro-dollar more with the numbers', async () => {
    await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: 50 } });
    await seedStory(db, ep, { key: 'K1' });
    await seedStory(db, ep, { key: 'K2' });
    expect(await canCommit(db, ep.episodeId, 12)).toEqual({ ok: true, requestedUsd: 12, committedUsd: 38, capUsd: 50, headroomUsd: 12, reason: null });
    const refused = await canCommit(db, ep.episodeId, 12.000001);
    expect(refused).toMatchObject({ ok: false, requestedUsd: 12.000001, committedUsd: 38, capUsd: 50, headroomUsd: 12 });
    expect(refused.reason).toMatch(/^Committing \$12\.00 would bring the episode to/);
    expect((await canCommit(db, ep.episodeId, 16)).reason).toBe('Committing $16.00 would bring the episode to $54.00, over its $50.00 cap: $38.00 is already committed, $12.00 is left');
    expect((await canCommit(db, ep.episodeId, 0)).ok).toBe(true);
    await expect(canCommit(db, ep.episodeId, -1)).rejects.toThrow(RangeError);
    await expect(canCommit(db, ep.episodeId, Number.NaN)).rejects.toThrow(RangeError);
  });

  it('refuses an episode that does not exist', async () => {
    await expect(episodeBudget(db, '00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundError);
    await expect(grantsFor(db, '00000000-0000-4000-8000-000000000000')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('commitmentUsd and isOpen', () => {
  it('prices each commitment of §11.2’s table', () => {
    expect(commitmentUsd({ kind: 'COMMISSION', storyCapUsd: 16 })).toBe(16);
    expect(commitmentUsd({ kind: 'REACTIVATE', storyCapUsd: 16, spentUsd: 6.5 })).toBe(9.5);
    expect(commitmentUsd({ kind: 'REACTIVATE', storyCapUsd: 16, spentUsd: 6.5, grantsUsd: 2 })).toBe(11.5);
    expect(commitmentUsd({ kind: 'REACTIVATE', storyCapUsd: 16, spentUsd: 20 })).toBe(0);
    expect(commitmentUsd({ kind: 'GRANT', estimateUsd: 2.75 })).toBe(2.75);
    expect(() => commitmentUsd({ kind: 'GRANT', estimateUsd: -1 })).toThrow(RangeError);
  });

  it('keeps a member open unless it is archived or a finished story', () => {
    expect(isOpen({ role: 'FRAME', archivedAt: null, segmentStatus: null })).toBe(true);
    expect(isOpen({ role: 'FRAME', archivedAt: new Date(), segmentStatus: null })).toBe(false);
    expect(isOpen({ role: 'STORY', archivedAt: null, segmentStatus: 'PLANNED' })).toBe(true);
    expect(isOpen({ role: 'STORY', archivedAt: null, segmentStatus: 'FAILED' })).toBe(true);
    expect(isOpen({ role: 'STORY', archivedAt: null, segmentStatus: null })).toBe(true);
    expect(isOpen({ role: 'STORY', archivedAt: null, segmentStatus: 'RENDERED' })).toBe(false);
  });
});
