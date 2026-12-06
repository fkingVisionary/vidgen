import { STORYBOARD_LIMITS, type StoryboardQaFinding, type StoryboardVersionView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { blockingFix } from './storyboard-fix.ts';

/** The one-tap fix for blocking storyboard findings (KI-595): the beats they fall in, and the findings as instructions. */

type V = Pick<StoryboardVersionView, 'qa' | 'shots' | 'beats'>;
const finding = (ref: string | null, kind: StoryboardQaFinding['kind'] = 'DEVICE_UNREALIZED', severity: StoryboardQaFinding['severity'] = 'BLOCKING'): StoryboardQaFinding => ({
  kind,
  severity,
  ref,
  detail: `${ref ?? 'the version'} declares COMPETING_VERSIONS, but the beat shows only one account, and no caption names two`,
});
const version = (live: StoryboardQaFinding[]): V =>
  ({
    qa: { live, saved: live },
    beats: ['VB01', 'VB02', 'VB03', 'VB04'].map((key) => ({ key })),
    shots: [
      { key: 'SH001', beatKey: 'VB01' },
      { key: 'SH002', beatKey: 'VB02' },
      { key: 'SH003', beatKey: 'VB02' },
      { key: 'SH004', beatKey: 'VB04' },
    ],
  }) as unknown as V;

describe('blockingFix', () => {
  it('re-plans the beats the blocking findings fall in, in film order, and names each finding', () => {
    const fix = blockingFix(version([finding('SH004'), finding('SH002'), finding('SH003', 'UNCERTAIN_AS_FACT'), finding('SH001', 'MUST_SHOW_DROPPED', 'WARNING')]))!;
    expect(fix.beatKeys).toEqual(['VB02', 'VB04']);
    expect(fix.findings.map((f) => f.ref)).toEqual(['SH004', 'SH002', 'SH003']);
    expect(fix.unplaced).toBe(0);
    expect(fix.instructions).toMatch(/^Fix every blocking QA finding/);
    expect(fix.instructions).toContain('\n- SH004: SH004 declares COMPETING_VERSIONS');
    expect(fix.instructions).not.toContain('SH001');
  });

  it('counts a finding on a beat for that beat, and leaves out those no beat can be named for', () => {
    const fix = blockingFix(version([finding('VB03'), finding('CS07'), finding(null)]))!;
    expect(fix.beatKeys).toEqual(['VB03']);
    expect(fix.unplaced).toBe(2);
  });

  it('offers nothing when nothing blocks, or when no blocking finding falls in a beat', () => {
    expect(blockingFix(version([]))).toBeNull();
    expect(blockingFix(version([finding('SH001', 'MUST_SHOW_DROPPED', 'WARNING')]))).toBeNull();
    expect(blockingFix(version([finding(null)]))).toBeNull();
  });

  it('keeps the instructions within the re-plan limit', () => {
    const many = Array.from({ length: 60 }, () => finding('SH002'));
    const fix = blockingFix(version(many))!;
    expect(fix.instructions.length).toBeLessThanOrEqual(STORYBOARD_LIMITS.instructions);
    expect(fix.beatKeys).toEqual(['VB02']);
  });
});
