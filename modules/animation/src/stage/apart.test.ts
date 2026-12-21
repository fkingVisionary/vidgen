import { describe, expect, it } from 'vitest';
import type { StageActor } from '@docengine/core';
import { APART_MS, APART_SHARE, apartReason, peopleOver, whoIs } from './apart.ts';

/**
 * APART-1 (KI-885): story 1's eighth render came back to the owner with "lots of characters overlapping"; none of the
 * render's checks measured it. Two of the story's people standing over each other (more than the spacing's squeeze
 * limit of the narrower drawing) for half a second or more break the channel's staging rule.
 */

// Standing there as the shot starts (a person who pops in is not standing anywhere until half their size).
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'here' }, hops: [], talk: [], zIndex: 10, ...o });
const shot = (...actors: StageActor[]) => ({ actors });

describe('APART-1: no two of the story\'s people stand over each other', () => {
  it('two people standing a twentieth of the frame apart stand over each other for the whole shot', () => {
    const over = peopleOver(shot(actor('guard', 0.5), actor('clerk', 0.55)), 3000);
    expect(over).toHaveLength(1);
    expect(over[0]).toMatchObject({ a: 'guard', b: 'clerk', fromMs: 0, ms: 3000 });
    expect(over[0]!.share).toBeGreaterThan(0.6);
    expect(over[0]!.share).toBeGreaterThan(APART_SHARE);
  });

  it('people spaced as the spacing allows, standing in other rows, or not on together are not counted', () => {
    // Overlapping by under the squeeze limit (about a fifth of the narrower drawing).
    expect(peopleOver(shot(actor('guard', 0.5), actor('clerk', 0.62)), 3000)).toEqual([]);
    // One far behind the other (feet more than half a person's height apart): another row, as a judge on the bench.
    expect(peopleOver(shot(actor('guard', 0.5), actor('judge', 0.52, { y: 0.6 })), 3000)).toEqual([]);
    // One leaves as the other comes on in the same spot.
    expect(peopleOver(shot(actor('guard', 0.5, { exit: { atMs: 1000, to: 'left' } }), actor('clerk', 0.52, { enter: { atMs: 2000, from: 'right' } })), 3000)).toEqual([]);
    // Alone, or an empty shot.
    expect(peopleOver(shot(actor('guard', 0.5)), 3000)).toEqual([]);
    expect(peopleOver(shot(actor('guard', 0.5), actor('clerk', 0.5)), 0)).toEqual([]);
  });

  it('a walk past someone is not counted; standing over them as long as the rule allows is', () => {
    const past = peopleOver(shot(actor('guard', 0.5), actor('clerk', 0.8, { walk: { atMs: 1000, ms: 600, from: 0.2 } })), 3000);
    expect(past).toEqual([]);
    const slow = peopleOver(shot(actor('guard', 0.5), actor('clerk', 0.8, { walk: { atMs: 500, ms: 6000, from: 0.2 } })), 7000);
    expect(slow).toHaveLength(1);
    expect(slow[0]!.ms).toBeGreaterThanOrEqual(APART_MS);
    expect(slow[0]!.fromMs).toBeGreaterThan(500);
  });

  it("a drawing's own shape counts: a wide drawing stands over the next person sooner", () => {
    const people = shot(actor('guard', 0.5), actor('clerk', 0.62));
    expect(peopleOver(people, 3000, { aspect: () => 1 })).toHaveLength(1);
    expect(peopleOver(people, 3000, { aspect: () => null })).toEqual([]);
  });

  it('the reason names who stands over whom, by how much and when, before the fix it is sent back with', () => {
    const people = shot(actor('guard', 0.5), actor('clerk', 0.55, { label: 'Ronald Biggs' }));
    const reason = apartReason(peopleOver(people, 3000), people);
    expect(reason.split(':')[0]).toMatch(/^guard \(guard\) and Ronald Biggs \(clerk\) stand over each other \(up to \d+% of the narrower drawing, for 3\.0 s from 0\.0 s\)$/);
    expect(reason).toContain('give each person their own spot across the set');
    expect(whoIs(undefined, 'a1')).toBe('a1');
    expect(whoIs({ id: 'a1', poses: [{ atMs: 0, sprite: 'x.png' }] }, 'a1')).toBe('a1');
  });
});
