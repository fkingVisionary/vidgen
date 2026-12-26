import { holdReasonOf } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { firstStoryState, keptFrom, stopOfHold, storiesToStart } from './first-story.ts';

/** "Make one story first" (PILOT-SAFE-1) on the episode's page: which stop waits, and where story 1 stands. */
describe('the first story on the episode page', () => {
  const P1 = '01900000-0000-7000-8000-000000000001';
  const candidates = [
    { status: 'ACCEPTED', rank: 2, candidateKey: 'K2', title: 'The Emperor Who Fixed Every Price', projectId: '01900000-0000-7000-8000-000000000002' },
    { status: 'ACCEPTED', rank: 1, candidateKey: 'K1', title: 'The Great Hanoi Rat Hunt', projectId: P1 },
    { status: 'PITCHED', rank: 0, candidateKey: 'K9', title: 'Not commissioned', projectId: null },
  ];
  const episode = (o: Partial<Parameters<typeof firstStoryState>[0]> = {}) => ({ oneStoryFirst: true, firstStoryProjectId: null, restStartedAt: null, holdReason: null, ...o });

  it('reads the stop from the hold', () => {
    expect(stopOfHold(holdReasonOf('first-script', 'Story K1 "The Great Hanoi Rat Hunt"\'s script v1 passed the Judge'))).toBe('READ');
    expect(stopOfHold(holdReasonOf('first-watch', 'Story K1 "The Great Hanoi Rat Hunt" is finished'))).toBe('WATCH');
    expect(stopOfHold(holdReasonOf('config', 'Story K1 cannot be rendered again from here'))).toBeNull();
    expect(stopOfHold(null)).toBeNull();
  });

  it('says where story 1 stands: written, read, made, watched, then the rest', () => {
    const k1 = { projectId: P1, title: 'The Great Hanoi Rat Hunt' };
    expect(firstStoryState(episode(), candidates)).toEqual({ stage: 'WRITING', ...k1, restStartedAt: null, n: 1 });
    expect(firstStoryState(episode({ holdReason: holdReasonOf('first-script', 'read it') }), candidates)).toMatchObject({ stage: 'READ', ...k1 });
    expect(firstStoryState(episode({ firstStoryProjectId: P1 }), candidates)).toMatchObject({ stage: 'MAKING', ...k1 });
    expect(firstStoryState(episode({ firstStoryProjectId: P1, holdReason: holdReasonOf('first-watch', 'watch it') }), candidates)).toMatchObject({ stage: 'WATCH', ...k1 });
    const rest = new Date('2026-12-06T04:00:00.000Z');
    expect(firstStoryState(episode({ firstStoryProjectId: P1, restStartedAt: rest }), candidates)).toEqual({ stage: 'REST', ...k1, restStartedAt: rest.toISOString(), n: 1 });
    // A refused change is a hold of its own: the stage stays where story 1 is.
    expect(firstStoryState(episode({ firstStoryProjectId: P1, holdReason: holdReasonOf('config', 'cannot be rendered again') }), candidates)).toMatchObject({ stage: 'MAKING' });
  });

  it('is nothing with the option off, and no story before one is commissioned', () => {
    expect(firstStoryState(episode({ oneStoryFirst: false }), candidates)).toBeNull();
    expect(firstStoryState(episode(), [candidates[2]!])).toEqual({ stage: 'WRITING', projectId: null, title: null, restStartedAt: null, n: 1 });
  });

  it('is about the story asked for next once one was kept, by its number, and about the rest once the last is asked for (KI-1008)', () => {
    const P2 = '01900000-0000-7000-8000-000000000002';
    const watched = holdReasonOf('first-watch', 'watch it');
    const row = (candidateKey: string, rank: number, projectId: string | null, status = projectId ? 'ACCEPTED' : 'PITCHED') => ({ status, rank, candidateKey, title: candidateKey, projectId });
    const kept = [{ projectId: P1, at: new Date('2026-12-20T10:00:00.000Z'), next: 'K3' }];
    // Asked for, not started yet: said by its title at once, though nothing of it exists.
    const asked = [row('K1', 1, P1), row('K3', 2, null), row('K2', 3, null)];
    expect(firstStoryState(episode(), asked, kept)).toEqual({ stage: 'WRITING', projectId: null, title: 'K3', restStartedAt: null, n: 2 });
    const started = [row('K1', 1, P1), row('K3', 2, P2, 'RESEARCHING'), row('K2', 3, null)];
    expect(firstStoryState(episode(), started, kept)).toMatchObject({ stage: 'WRITING', projectId: P2, title: 'K3', n: 2 });
    expect(firstStoryState(episode({ firstStoryProjectId: P2 }), started, kept)).toMatchObject({ stage: 'MAKING', projectId: P2, n: 2 });
    expect(firstStoryState(episode({ firstStoryProjectId: P2, holdReason: watched }), started, kept)).toMatchObject({ stage: 'WATCH', projectId: P2, title: 'K3', n: 2 });
    // The story asked for failed its research and another took its place: that one is story 2 now.
    const replaced = [row('K1', 1, P1), row('K3', 2, P2, 'REJECTED'), row('K2', 3, '01900000-0000-7000-8000-000000000003', 'RESEARCHING')];
    expect(firstStoryState(episode(), replaced, kept)).toMatchObject({ stage: 'WRITING', title: 'K2', n: 2 });
    // So it is where the story replaced had been let through already: its replacement is being written, not made.
    expect(firstStoryState(episode({ firstStoryProjectId: P2 }), replaced, kept)).toMatchObject({ stage: 'WRITING', title: 'K2', n: 2 });
    // A kept story that left the episode since is no story of it: the one being made is story 1 again.
    const gone = [row('K1', 1, P1, 'REPLACED'), row('K3', 2, P2)];
    expect(firstStoryState(episode({ firstStoryProjectId: P2 }), gone, kept)).toMatchObject({ projectId: P2, n: 1 });
  });

  it('counts the stories still to start: all but the one watched and those kept before it (KI-1008)', () => {
    const live = (n: number) => ({ status: 'ACCEPTED', rank: n, candidateKey: `K${n}`, title: `K${n}`, projectId: `p${n}` });
    const kept = (...n: number[]) => n.map((x) => ({ projectId: `p${x}`, at: new Date(0), next: null }));
    expect(storiesToStart(4, [live(1)], [])).toBe(3);
    expect(storiesToStart(4, [live(1), live(2)], kept(1))).toBe(2);
    expect(storiesToStart(4, [live(1), live(2), live(3)], kept(1, 2))).toBe(1);
    expect(storiesToStart(4, [live(1), live(2), live(3), live(4)], kept(1, 2, 3))).toBe(0);
    // Kept, then lost to its episode: its place is to start again.
    expect(storiesToStart(4, [{ ...live(1), status: 'REPLACED' }, live(2)], kept(1))).toBe(3);
    expect(storiesToStart(1, [live(1)], [])).toBe(0);
  });

  it('reads the kept stories from the answers given, and no other answer (KI-1008)', () => {
    const at = new Date('2026-12-20T10:00:00.000Z');
    const answer = (data: object) => ({ data: { episodeId: P1, action: 'CONTINUE', candidateKey: null, note: null, kind: 'first-watch', code: 'first-watch', escalationId: null, by: 'owner', ...data }, createdAt: at });
    expect(keptFrom([answer({ keptStory: P1, candidateKey: 'K3' }), answer({}), { data: { nothing: true }, createdAt: at }])).toEqual([{ projectId: P1, at, next: 'K3' }]);
    expect(keptFrom([])).toEqual([]);
  });
});
