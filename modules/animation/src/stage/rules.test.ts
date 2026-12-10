import type { StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { ACTOR_HEIGHT, FLOOR_Y, MAX_ACTORS, MAX_OVERLAP, applyStagingRules, devicePops, overlapOf, singularOf, splitGroup } from './rules.ts';

const actor = (id: string, x: number, height: number, o: Partial<StageActor> = {}): StageActor & { sizeGag?: boolean } => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.7, height, enter: { atMs: 0, from: 'left' }, hops: [], talk: [], zIndex: 10, ...o });

/** Revision 2, Q4: the staging rules code enforces on any choreography. */
describe('staging rules', () => {
  it('one floor line, heights in range and within ±10% of each other (a size gag exempt), at most four actors', () => {
    const notes: string[] = [];
    const out = applyStagingRules([actor('a', 0.1, 0.3), actor('b', 0.35, 0.9), actor('c', 0.6, 0.55), actor('d', 0.8, 0.3, { sizeGag: true } as Partial<StageActor>), actor('e', 0.9, 0.5)], notes);
    expect(out).toHaveLength(MAX_ACTORS);
    for (const a of out) expect(a.y).toBe(FLOOR_Y);
    const regular = out.filter((a) => a.id !== 'd').map((a) => a.height);
    for (const h of regular) expect(h).toBeGreaterThanOrEqual(ACTOR_HEIGHT.min);
    expect(Math.max(...regular) / Math.min(...regular)).toBeLessThanOrEqual(1.1 / 0.9 + 1e-6);
    expect(out.find((a) => a.id === 'd')!.height).toBe(0.3);
    expect(out.some((a) => 'sizeGag' in a)).toBe(false);
    expect(notes.join('\n')).toMatch(/only the first 4/);
  });

  it('spreads overlapping actors and turns them toward the action', () => {
    const notes: string[] = [];
    const out = applyStagingRules([actor('a', 0.48, 0.6), actor('b', 0.5, 0.6), actor('c', 0.52, 0.6)], notes);
    const xs = out.map((a) => a.x).sort((p, q) => p - q);
    for (let i = 1; i < out.length; i++) expect(overlapOf({ x: xs[i - 1]!, height: 0.6 }, { x: xs[i]!, height: 0.6 })).toBeLessThanOrEqual(MAX_OVERLAP + 1e-6);
    expect(notes.join('\n')).toMatch(/spread out/);
    // Sprites face right: the leftmost faces right (no flip), the rightmost is flipped toward the others.
    const sorted = [...out].sort((p, q) => p.x - q.x);
    expect(sorted[0]!.flip).toBeUndefined();
    expect(sorted.at(-1)!.flip).toBe(true);
  });

  it('brings a person on and off at the nearer side, never through the top or the bottom (CUT-4)', () => {
    // Story 1's hand-made cut: two robbers dropped in from the top of the frame, through a cage's roof onto a balcony.
    const notes: string[] = [];
    const out = applyStagingRules(
      [actor('a', 0.3, 0.55, { enter: { atMs: 200, from: 'top' }, exit: { atMs: 3000, to: 'bottom' } }), actor('b', 0.7, 0.55, { enter: { atMs: 0, from: 'bottom' }, exit: { atMs: 3000, to: 'top' } }), actor('c', 0.5, 0.55, { enter: { atMs: 0, from: 'here' } })],
      notes,
    );
    const by = (id: string) => out.find((a) => a.id === id)!;
    expect(by('a').enter).toEqual({ atMs: 200, from: 'left' });
    expect(by('a').exit).toEqual({ atMs: 3000, to: 'left' });
    expect(by('b').enter).toEqual({ atMs: 0, from: 'right' });
    expect(by('b').exit).toEqual({ atMs: 3000, to: 'right' });
    // A person already there, or coming on from a side, is left as they are.
    expect(by('c').enter).toEqual({ atMs: 0, from: 'here' });
    expect(notes.join('\n')).toMatch(/never passes through the scenery/);
    const quiet: string[] = [];
    applyStagingRules([actor('d', 0.4, 0.55), actor('e', 0.6, 0.55, { enter: { atMs: 0, from: 'right' }, exit: { atMs: 900, to: 'none' } })], quiet);
    expect(quiet.join('\n')).not.toMatch(/scenery/);
  });

  it('gives a shot without actors its device pops', () => {
    expect(devicePops('legend', 4000).map((p) => p.text)).toContain('THE LEGEND SAYS…');
    expect(devicePops('absence', 4000).every((p) => p.text === '?')).toBe(true);
    expect(devicePops('plain', 4000)).toHaveLength(1);
  });

  it('splits a group into single, visibly different people', () => {
    expect(singularOf('The florists of the tavern colleges')).toBe('florist');
    expect(singularOf('The crowd')).toBe('onlooker');
    const members = splitGroup({ key: 'the-florists-of-the-tavern-colleges', name: 'The florists of the tavern colleges', costume: 'black coats and white collars', features: 'clay pipes', role: 'traders', subjectKey: null, basis: 'GENERIC' });
    expect(members).toHaveLength(3);
    expect(new Set(members.map((m) => m.features)).size).toBe(3);
    for (const m of members) expect(m).toMatchObject({ group: 'the-florists-of-the-tavern-colleges', costume: 'black coats and white collars', name: expect.stringMatching(/^Florist \d$/) });
  });
});
