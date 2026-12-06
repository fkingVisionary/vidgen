import { holdReasonOf } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { firstStoryState, stopOfHold } from './first-story.ts';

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
    expect(firstStoryState(episode(), candidates)).toEqual({ stage: 'WRITING', ...k1, restStartedAt: null });
    expect(firstStoryState(episode({ holdReason: holdReasonOf('first-script', 'read it') }), candidates)).toMatchObject({ stage: 'READ', ...k1 });
    expect(firstStoryState(episode({ firstStoryProjectId: P1 }), candidates)).toMatchObject({ stage: 'MAKING', ...k1 });
    expect(firstStoryState(episode({ firstStoryProjectId: P1, holdReason: holdReasonOf('first-watch', 'watch it') }), candidates)).toMatchObject({ stage: 'WATCH', ...k1 });
    const rest = new Date('2026-12-06T04:00:00.000Z');
    expect(firstStoryState(episode({ firstStoryProjectId: P1, restStartedAt: rest }), candidates)).toEqual({ stage: 'REST', ...k1, restStartedAt: rest.toISOString() });
    // A refused change is a hold of its own: the stage stays where story 1 is.
    expect(firstStoryState(episode({ firstStoryProjectId: P1, holdReason: holdReasonOf('config', 'cannot be rendered again') }), candidates)).toMatchObject({ stage: 'MAKING' });
  });

  it('is nothing with the option off, and no story before one is commissioned', () => {
    expect(firstStoryState(episode({ oneStoryFirst: false }), candidates)).toBeNull();
    expect(firstStoryState(episode(), [candidates[2]!])).toEqual({ stage: 'WRITING', projectId: null, title: null, restStartedAt: null });
  });
});
