import { describe, expect, it } from 'vitest';
import { LOOK_THRESHOLD_RANGE } from './contracts/channel-profile.ts';
import { LookSceneScore } from './contracts/animation.ts';
import { LOOK_BROKEN_MAX, LOOK_MARKS, lookTiers, lookTiersCount, lookTiersLine, lowestLookMarks } from './look-tiers.ts';

/** A scene as the look judge scored it: the score is the lowest of its five marks, `ok` is the bar's. */
const scene = (id: string, marks: [number, number, number, number, number], bar = 8) => {
  const [styleMatch, legibility, composition, onBrief, physics] = marks;
  const score = Math.min(...marks);
  return { id, shotKey: id, styleMatch, legibility, composition, onBrief, physics, score, issues: [], ok: score >= bar, restaged: false };
};

describe('the look judge\'s scores in tiers (KI-900)', () => {
  it('a broken mark is under every bar a channel may set, so a broken scene never passes', () => {
    expect(LOOK_BROKEN_MAX).toBe(3);
    expect(LOOK_BROKEN_MAX).toBeLessThan(LOOK_THRESHOLD_RANGE.min);
    expect(LOOK_MARKS.map((m) => m.key)).toEqual(['styleMatch', 'legibility', 'composition', 'onBrief', 'physics']);
  });

  it('splits a review into broken, short of the bar and passed, the lowest first, and never changes what passed', () => {
    const scenes = [
      scene('sc-001', [8, 8, 9, 8, 9]),
      scene('sc-002', [7, 6, 5, 7, 8]),
      scene('sc-003', [8, 8, 7, 2, 9]),
      scene('sc-004', [7, 7, 7, 7, 7]),
      scene('sc-005', [9, 9, 9, 9, 3]),
      scene('sc-006', [4, 8, 8, 8, 8]),
      scene('sc-007', [3, 8, 8, 1, 8]),
    ];
    const t = lookTiers(scenes);
    expect(t.broken.map((s) => `${s.id}:${s.score}`)).toEqual(['sc-007:1', 'sc-003:2', 'sc-005:3']);
    expect(t.under.map((s) => `${s.id}:${s.score}`)).toEqual(['sc-006:4', 'sc-002:5', 'sc-004:7']);
    expect(t.passed.map((s) => s.id)).toEqual(['sc-001']);
    // Every scene is in one tier, and the tiers follow `ok` (the bar's), which they never set.
    expect(t.broken.length + t.under.length + t.passed.length).toBe(scenes.length);
    expect([...t.broken, ...t.under].every((s) => !s.ok)).toBe(true);
    expect(t.passed.every((s) => s.ok)).toBe(true);
    // The same score keeps the order given.
    expect(lookTiers([scene('b', [5, 9, 9, 9, 9]), scene('a', [9, 9, 5, 9, 9])]).under.map((s) => s.id)).toEqual(['b', 'a']);
    // A mark of 4 is short of the bar, never broken, at the lowest bar a channel may set too.
    expect(lookTiers([scene('x', [4, 9, 9, 9, 9], 4)]).passed).toHaveLength(1);
    expect(lookTiers([scene('x', [4, 9, 9, 9, 9], 5)]).under).toHaveLength(1);
  });

  it('names the mark or marks that set a score', () => {
    expect(lowestLookMarks(scene('a', [8, 8, 7, 2, 9]))).toEqual(['on brief']);
    expect(lowestLookMarks(scene('a', [3, 8, 8, 8, 3]))).toEqual(['style', 'physics']);
    expect(lowestLookMarks(scene('a', [5, 5, 5, 5, 5]))).toEqual(['style', 'legibility', 'composition', 'on brief', 'physics']);
    // A report written before KI-900 kept four marks: a score none of them reaches was set by the one not kept.
    expect(lowestLookMarks({ styleMatch: 9, legibility: 9, composition: 9, onBrief: 9, score: 3 })).toEqual(['physics']);
    expect(lowestLookMarks({ styleMatch: 9, legibility: 4, composition: 9, onBrief: 9, score: 4 })).toEqual(['legibility']);
  });

  it('writes a check\'s line: the broken scenes named with their mark, the rest counted with their span', () => {
    const scenes = [scene('sc-001', [8, 8, 9, 8, 9]), scene('sc-002', [7, 6, 5, 7, 8]), scene('sc-003', [8, 8, 7, 2, 9]), scene('sc-004', [7, 7, 7, 7, 7]), scene('sc-005', [3, 9, 9, 9, 3])];
    expect(lookTiersLine(scenes, 8)).toBe('4 scene(s) below 8: 2 broken (3 or lower): sc-003 (2, on brief), sc-005 (3, style and physics); 2 short of the bar (5 to 7)');
    expect(lookTiersLine(scenes.slice(0, 2), 8)).toBe('1 scene(s) below 8: none broken; 1 short of the bar (5)');
    expect(lookTiersLine([scenes[2]!], 8)).toBe('1 scene(s) below 8: 1 broken (3 or lower): sc-003 (2, on brief)');
    expect(lookTiersCount(scenes, 8)).toBe('2 broken (3 or lower), 2 short of the bar of 8, 1 at or over it');
    // 107 scenes as story 1's renders score them: the line stays one a person can read (eight named, 98 counted).
    const many = Array.from({ length: 107 }, (_, i) => scene(`sc-${String(i + 1).padStart(3, '0')}`, i % 13 === 0 && i > 0 ? [8, 8, 8, 2, 8] : i === 106 ? [8, 8, 8, 8, 8] : [7, 5, 6, 7, 8]));
    const line = lookTiersLine(many, 8);
    expect(line.startsWith('106 scene(s) below 8: 8 broken (3 or lower): sc-014 (2, on brief), ')).toBe(true);
    expect(line.endsWith('; 98 short of the bar (5)')).toBe(true);
    expect(line.length).toBeLessThan(400);
  });

  it('a score keeps the physics mark, and a report written before it was kept still reads', () => {
    expect(LookSceneScore.parse(scene('sc-001', [8, 8, 9, 8, 6])).physics).toBe(6);
    const { physics: _, ...old } = scene('sc-001', [8, 8, 9, 8, 6]);
    expect(LookSceneScore.parse(old).physics).toBeUndefined();
  });
});
