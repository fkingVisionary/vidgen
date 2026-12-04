import { NotFoundError } from '@docengine/pipeline';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedSayWhatChannel } from '../../../../test/fixtures/episode-frame.ts';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { EPISODE_BUDGET_GRANTED, EpisodeBudgetGrantData, FRAME_RESERVE_USD, canCommit, commitmentUsd, committedUsd, episodeBudget, grantCommitment, grantsFor, isOpen, type Commitment } from './budget.ts';
import { seedCall, seedEpisode, seedGrant, seedStory, type SeedChannel, type SeededEpisode } from './cost-fixtures.ts';

const db = useTestDatabase();

/** A sum of dollar amounts as the budget reports it: to the micro-dollar. */
const usd = (n: number) => Math.round(n * 1e6) / 1e6;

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

  describe('a fix grant to a finished story (§9.5)', () => {
    let k1: { projectId: string };
    const member = async () => (await episodeBudget(db, ep.episodeId)).members.find((m) => m.projectId === k1.projectId)!;
    const fixCommitment = async (estimateUsd: number) => grantCommitment(await episodeBudget(db, ep.episodeId), k1.projectId, estimateUsd);
    /** What the Director does once canCommit approved: the grant event and the story's segment out of RENDERED, in one transaction. */
    const grantAndReopen = (amount: number) =>
      db.$transaction(async (tx) => {
        const data = { projectId: k1.projectId, usd: amount, reason: 'Fix the third shot (test)' };
        EpisodeBudgetGrantData.parse(data);
        await tx.projectEvent.create({ data: { projectId: ep.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: 'A fix grant (test)', data } });
        await tx.episodeSegment.updateMany({ where: { episodeId: ep.episodeId, storyProjectId: k1.projectId, status: 'RENDERED' }, data: { status: 'PLANNED' } });
      });
    const rendered = () => db.episodeSegment.updateMany({ where: { episodeId: ep.episodeId, storyProjectId: k1.projectId }, data: { status: 'RENDERED' } });

    // The frame's reserve 6, K1 finished with 12.40 spent of its 16, K2 in production with its whole cap: 34.40.
    beforeEach(async () => {
      k1 = await seedStory(db, ep, { key: 'K1', segment: { segmentKey: 'S1', position: 2, status: 'RENDERED' } });
      await seedCall(db, { projectId: k1.projectId, actualUsd: 12.4 });
      await seedStory(db, ep, { key: 'K2', segment: { segmentKey: 'S2', position: 4 } });
    });

    it('commits what the story may spend once it is open again, not the estimate alone', async () => {
      expect(await committedUsd(db, ep.episodeId)).toBe(34.4);
      expect(await member()).toMatchObject({ finished: true, open: false, capUsd: 16, headroomUsd: 0 });
      const reopen = await fixCommitment(2.75);
      expect(reopen).toEqual({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 12.4, grantsUsd: 0, estimateUsd: 2.75 });
      const x = commitmentUsd(reopen);
      expect(x).toBe(6.35);

      // A cap the estimate alone would fit under: the re-opened story may spend 6.35, so the fix is refused.
      await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: 38 } });
      expect((await canCommit(db, ep.episodeId, 2.75)).ok).toBe(true);
      expect(await canCommit(db, ep.episodeId, x)).toMatchObject({ ok: false, requestedUsd: 6.35, committedUsd: 34.4, capUsd: 38 });

      // At the exact cap it is approved, and the grant with the re-opening raises the committed cost by exactly x.
      await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: 40.75 } });
      expect((await canCommit(db, ep.episodeId, x)).ok).toBe(true);
      await grantAndReopen(2.75);
      expect(await member()).toMatchObject({ finished: false, open: true, grantsUsd: 2.75, capUsd: 18.75, headroomUsd: 6.35 });
      const during = await episodeBudget(db, ep.episodeId);
      expect(during.committedUsd).toBe(usd(34.4 + x));
      expect(during.committedUsd).toBe(during.episodeCapUsd);
      expect(during.headroomUsd).toBe(0);

      // The fix's render is in the order: finished again, and what the fix did not spend is released.
      await seedCall(db, { projectId: k1.projectId, actualUsd: 2.5 });
      await rendered();
      expect(await member()).toMatchObject({ finished: true, open: false, spentUsd: 14.9, headroomUsd: 0 });
      expect(await committedUsd(db, ep.episodeId)).toBe(36.9);
    });

    it.each([
      // [the route's estimate, the episode cap]: 34.40 is committed, and the re-opening adds 3.60 + the estimate.
      [2.75, 40.75],
      [2.75, 40.749999],
      [2.75, 38],
      [7.25, 45.25],
      [7.25, 45],
      [0.55, 38.55],
      [0.55, 38.5],
      [3.6, 110],
    ])('approves a fix of $%d under a cap of $%d exactly when the re-opened story fits', async (estimateUsd, capUsd) => {
      await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: capUsd } });
      const x = commitmentUsd(await fixCommitment(estimateUsd));
      expect(x).toBe(usd(16 + estimateUsd - 12.4));
      const check = await canCommit(db, ep.episodeId, x);
      // The estimate alone fits under every one of these caps: it is not what the fix commits.
      expect((await canCommit(db, ep.episodeId, estimateUsd)).ok).toBe(true);
      // Whatever canCommit said, see what the grant and the re-opening do to the committed cost.
      await grantAndReopen(estimateUsd);
      const after = await episodeBudget(db, ep.episodeId);
      expect(after.committedUsd).toBe(usd(34.4 + x));
      expect(check.ok).toBe(after.committedUsd <= after.episodeCapUsd);
    });

    it('counts every further grant: to the open story its estimate, to the finished one its unspent cap again', async () => {
      await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: 60 } });
      const committed: number[] = [await committedUsd(db, ep.episodeId)];
      const step = async (x: number) => {
        expect((await canCommit(db, ep.episodeId, x)).ok).toBe(true);
        return x;
      };

      // The first fix re-opens the story: 16 + 0 + 2.75 − 12.40.
      const first = await step(commitmentUsd(await fixCommitment(2.75)));
      expect(first).toBe(6.35);
      await grantAndReopen(2.75);
      committed.push(await committedUsd(db, ep.episodeId));
      expect(committed[1]).toBe(usd(committed[0]! + first));

      // A second grant while the fix runs: the story is open, so it is a plain GRANT of its estimate.
      const second = await fixCommitment(1.2);
      expect(second).toEqual({ kind: 'GRANT', estimateUsd: 1.2 });
      await step(commitmentUsd(second));
      await grantAndReopen(1.2);
      committed.push(await committedUsd(db, ep.episodeId));
      expect(committed[2]).toBe(41.95);
      expect(await member()).toMatchObject({ open: true, grantsUsd: 3.95, capUsd: 19.95, headroomUsd: 7.55 });

      // The fix spends 3.00 and its render is in the order: finished at 15.40 spent, the rest released.
      await seedCall(db, { projectId: k1.projectId, actualUsd: 3 });
      await rendered();
      committed.push(await committedUsd(db, ep.episodeId));
      expect(committed[3]).toBe(37.4);

      // A third fix re-opens it with every grant it holds: 16 + 3.95 + 2.75 − 15.40. Not the estimate alone, and not free.
      const third = await fixCommitment(2.75);
      expect(third).toEqual({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 15.4, grantsUsd: 3.95, estimateUsd: 2.75 });
      expect(commitmentUsd(third)).toBe(7.3);
      await step(commitmentUsd(third));
      await grantAndReopen(2.75);
      committed.push(await committedUsd(db, ep.episodeId));
      expect(committed[4]).toBe(44.7);
      expect(await member()).toMatchObject({ open: true, grantsUsd: 6.7, capUsd: 22.7, headroomUsd: 7.3 });
      const budget = await episodeBudget(db, ep.episodeId);
      expect(budget.committedUsd).toBeLessThanOrEqual(budget.episodeCapUsd);
    });

    it('does not approve repeated grants for free, even to a story whose segment was left RENDERED', async () => {
      // The rule is that the grant and the segment leaving RENDERED are one transaction. Were a grant ever left on a
      // RENDERED story, the committed cost would not show it; the next fix is still priced with it, never for free.
      await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: 45 } });
      const asked: number[] = [];
      for (let i = 0; i < 4; i++) {
        const x = commitmentUsd(await fixCommitment(2.75));
        asked.push(x);
        if (!(await canCommit(db, ep.episodeId, x)).ok) break;
        await seedGrant(db, ep, { projectId: k1.projectId, usd: 2.75, reason: 'Fix a shot (test)' });
        expect(await member()).toMatchObject({ finished: true, open: false, headroomUsd: 0 });
      }
      // 34.40 committed under a cap of 45: the first two fit (6.35, then 9.10 with the first grant), the third (11.85) does not.
      expect(asked).toEqual([6.35, 9.1, 11.85]);
      // Re-opened at last, the story holds exactly what the last approved fix was priced at.
      await db.episodeSegment.updateMany({ where: { episodeId: ep.episodeId, storyProjectId: k1.projectId }, data: { status: 'PLANNED' } });
      const budget = await episodeBudget(db, ep.episodeId);
      expect(budget.committedUsd).toBe(43.5);
      expect(budget.committedUsd).toBeLessThanOrEqual(budget.episodeCapUsd);
    });

    it('prices the re-opening inside the Director’s transaction as well', async () => {
      await db.episode.update({ where: { id: ep.episodeId }, data: { episodeCapUsd: 40.75 } });
      const after = await db.$transaction(async (tx) => {
        const x = commitmentUsd(grantCommitment(await episodeBudget(tx, ep.episodeId), k1.projectId, 2.75));
        expect(await canCommit(tx, ep.episodeId, x)).toMatchObject({ ok: true, requestedUsd: 6.35 });
        await tx.projectEvent.create({ data: { projectId: ep.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: 'A fix grant (test)', data: { projectId: k1.projectId, usd: 2.75, reason: 'Fix the third shot (test)' } } });
        await tx.episodeSegment.updateMany({ where: { episodeId: ep.episodeId, storyProjectId: k1.projectId }, data: { status: 'PLANNED' } });
        return episodeBudget(tx, ep.episodeId);
      });
      expect(after.committedUsd).toBe(40.75);
      expect((await canCommit(db, ep.episodeId, 0.000001)).ok).toBe(false);
    });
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
  });

  it('prices a fix grant by what it goes to: an open member its estimate, a finished story its re-opening', () => {
    expect(commitmentUsd({ kind: 'GRANT', estimateUsd: 2.75 })).toBe(2.75);
    expect(commitmentUsd({ kind: 'GRANT', estimateUsd: 0 })).toBe(0);
    expect(commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 12.4, grantsUsd: 0, estimateUsd: 2.75 })).toBe(6.35);
    expect(commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 12.4, grantsUsd: 2.75, estimateUsd: 2.75 })).toBe(9.1);
    expect(commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 20, grantsUsd: 1, estimateUsd: 2.75 })).toBe(0);
    // In micro-dollars: 16.1 + 0.2 + 0.1 − 12.3 is 4.1, not 4.1000000000000005.
    expect(commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16.1, spentUsd: 12.3, grantsUsd: 0.2, estimateUsd: 0.1 })).toBe(4.1);
    expect(() => commitmentUsd({ kind: 'GRANT', estimateUsd: -1 })).toThrow(RangeError);
    expect(() => commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 12.4, grantsUsd: 0, estimateUsd: Number.NaN })).toThrow(RangeError);
    expect(() => commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 12.4, grantsUsd: -1, estimateUsd: 2 })).toThrow(RangeError);
  });

  it('needs the grants a finished story already holds to price its re-opening', () => {
    // A story with 3.95 of earlier grants: left out, the re-opening would be priced 3.35 instead of 7.30.
    expect(commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 15.4, grantsUsd: 3.95, estimateUsd: 2.75 })).toBe(7.3);
    expect(commitmentUsd({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 15.4, grantsUsd: 0, estimateUsd: 2.75 })).toBe(3.35);
    // @ts-expect-error grantsUsd is required on a REOPEN
    const without: Commitment = { kind: 'REOPEN', storyCapUsd: 16, spentUsd: 15.4, estimateUsd: 2.75 };
    expect(() => commitmentUsd(without)).toThrow(RangeError);
    expect(() => commitmentUsd(without)).toThrow('grantsUsd must be a non-negative amount, not undefined');
    // A re-activation may still leave them out: a reserve was never granted anything unless the caller says so.
    expect(commitmentUsd({ kind: 'REACTIVATE', storyCapUsd: 16, spentUsd: 15.4 })).toBe(0.6);
  });

  it('picks the kind of a fix grant from the budget as it stands', () => {
    const member = { headroomUsd: 0, grantsUsd: 0, capUsd: 16, spentUsd: 9, archived: false, finished: false, open: true };
    const budget = {
      storyCapUsd: 16,
      members: [
        { ...member, projectId: 'frame', role: 'FRAME' as const, capUsd: FRAME_RESERVE_USD, spentUsd: 3 },
        { ...member, projectId: 'open', role: 'STORY' as const },
        { ...member, projectId: 'finished', role: 'STORY' as const, finished: true, open: false, spentUsd: 12.4, grantsUsd: 2, capUsd: 18 },
        { ...member, projectId: 'reserve', role: 'STORY' as const, archived: true, open: false },
      ],
    };
    expect(grantCommitment(budget, 'frame', 1.75)).toEqual({ kind: 'GRANT', estimateUsd: 1.75 });
    expect(grantCommitment(budget, 'open', 2.75)).toEqual({ kind: 'GRANT', estimateUsd: 2.75 });
    expect(grantCommitment(budget, 'finished', 2.75)).toEqual({ kind: 'REOPEN', storyCapUsd: 16, spentUsd: 12.4, grantsUsd: 2, estimateUsd: 2.75 });
    expect(commitmentUsd(grantCommitment(budget, 'finished', 2.75))).toBe(8.35);
    expect(() => grantCommitment(budget, 'reserve', 2.75)).toThrow('Project reserve is archived: a grant goes to a member that can spend it, so a reserve is re-activated first (REACTIVATE)');
    expect(() => grantCommitment(budget, 'stranger', 2.75)).toThrow("Project stranger is not a member of this episode's budget");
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
