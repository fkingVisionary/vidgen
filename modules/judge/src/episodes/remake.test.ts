import { SEED_DURATIONS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { PROGRESS_UNIT_COSTS_USD } from '../progress/loader.ts';
import { EPISODE_PACKAGING_ESTIMATE_USD } from './fix-routes.ts';
import { packageRemake, presenterRemake, stepRuns, storyRemake, type StepJob, type StepRun } from './remake.ts';

/** KI-989: what making a part of a finished episode again costs and takes: recorded, usual, or unknown and said to be. */

const run = (type: StepRun['type'], usd: number, minutes: number | null, partial = false): StepRun => ({ projectId: 'p', type, usd, minutes, partial });

describe('the runs on record, from the jobs that made them (KI-989, review)', () => {
  const job = (usd: number, minutes: number | null, o: Partial<StepJob> = {}): StepJob => ({ projectId: 'p', type: 'ANIMATION_RENDER', work: 'board-1', status: 'SUCCEEDED', usd, priced: true, minutes, partial: false, ...o });
  const failed = { status: 'FAILED' } as const;
  // Oldest first, as the jobs ran; the runs come newest first.
  const TABLE: [string, StepJob[], [usd: number, minutes: number | null][]][] = [
    ['a job that failed and its retry are one run', [job(20, 150, failed), job(1.5, 6)], [[21.5, 156]]],
    ['however many tries it took, a cancelled one too', [job(20, 150, failed), job(3, null, { status: 'CANCELLED' }), job(1.5, 6)], [[24.5, null]]],
    ['a run does not pay for the tries of the one before', [job(20, 150, failed), job(1.5, 6), job(6, 55)], [[6, 55], [21.5, 156]]],
    ['a failed try of other work is not its own', [job(20, 150, { ...failed, work: 'board-2' }), job(5, 40, { ...failed, type: 'VOICE' }), job(5, 40, { ...failed, projectId: 'q' }), job(1.5, 6)], [[1.5, 6]]],
    ['work that only failed is no run', [job(20, 150, failed)], []],
    ['a try nobody could price: the run is no record, and the next one starts anew', [job(0, 9, { ...failed, priced: false }), job(1.5, 6), job(6, 55)], [[6, 55]]],
    ['a stand-in\'s run is none', [job(0, 9, { priced: false })], []],
    ['a few seconds only took up saved work', [job(24, 200), job(0, 2 / 60)], [[24, 200]]],
    ['but not where an earlier try did it', [job(24, 200, failed), job(0, 2 / 60)], [[24, 200 + 2 / 60]]],
    ['interrupted: its money is whole, its time is not known', [job(24, null)], [[24, null]]],
  ];
  it.each(TABLE)('%s', (_, jobs, runs) => {
    expect(stepRuns(jobs).map((r) => [r.usd, r.minutes])).toEqual(runs);
  });
});

describe('what making a story again costs and takes (KI-989)', () => {
  it('its own runs of the work, where all of it was recorded', () => {
    // Newest first, as loadStepRuns gives them: a cheap last render, after the first whole one.
    const runs = [run('ANIMATION_RENDER', 6.07, 55), run('ANIMATION_RENDER', 24.1, 200), run('VISUAL_PLAN', 3.4, 20), run('VOICE', 1.5, 12), run('SCRIPT', 1.2, 15), run('SCRIPT', 4, 40)];
    expect(storyRemake(runs, SEED_DURATIONS)).toEqual({
      // What is shown: one more render, as the last one was.
      visual: { basis: 'RECORDED', usd: 6.07, minutes: 55 },
      // What is said: the newest script, voice and storyboard, and the dearest render (a new storyboard keeps no scene).
      words: { basis: 'RECORDED', usd: 30.2, minutes: 15 + 12 + 20 + 200 },
    });
  });

  it('what is shown is priced by a render of the whole, never by one that took scenes over (review)', () => {
    const runs = [run('ANIMATION_RENDER', 1.1, 12, true), run('ANIMATION_RENDER', 6.07, 55), run('ANIMATION_RENDER', 24.1, 200)];
    expect(storyRemake(runs, SEED_DURATIONS).visual).toEqual({ basis: 'RECORDED', usd: 6.07, minutes: 55 });
    // Nothing but such renders on record: the typical figure.
    expect(storyRemake(runs.slice(0, 1), SEED_DURATIONS).visual).toEqual(storyRemake([], SEED_DURATIONS).visual);
  });

  it('interrupted work: its own money, with the typical time said to be that (review)', () => {
    const typical = storyRemake([], SEED_DURATIONS);
    const runs = [run('ANIMATION_RENDER', 24.1, null), run('VISUAL_PLAN', 3.4, 20), run('VOICE', 1.5, 12), run('SCRIPT', 1.2, 15)];
    expect(storyRemake(runs, SEED_DURATIONS)).toEqual({
      visual: { basis: 'RECORDED', usd: 24.1, minutes: typical.visual.minutes, usualMinutes: true },
      words: { basis: 'RECORDED', usd: 30.2, minutes: typical.words.minutes, usualMinutes: true },
    });
  });

  it('the studio\'s typical figures where a step has no record, never a sum with a hole in it', () => {
    const typical = storyRemake([], SEED_DURATIONS);
    const cost = PROGRESS_UNIT_COSTS_USD;
    expect(typical.visual).toMatchObject({ basis: 'USUAL', usd: Math.round((cost.RENDER! + cost.RENDER_GATE!) * 100) / 100 });
    expect(typical.words.basis).toBe('USUAL');
    expect(typical.words.usd!).toBeGreaterThan(typical.visual.usd!);
    expect(typical.words.minutes!).toBeGreaterThan(typical.visual.minutes!);
    // A render and no record of the voice: the render is recorded, the words are the whole typical sum.
    const partly = storyRemake([run('ANIMATION_RENDER', 24.1, 200), run('SCRIPT', 1.2, 15), run('VISUAL_PLAN', 3.4, 20)], SEED_DURATIONS);
    expect(partly.visual).toEqual({ basis: 'RECORDED', usd: 24.1, minutes: 200 });
    expect(partly.words).toEqual(typical.words);
  });
});

describe("what making the presenter's parts again costs and takes (KI-989)", () => {
  it('their own last run, else unknown: the studio has no typical figure for them', () => {
    expect(presenterRemake([run('EPISODE_FRAME_RENDER', 1.2, 25), run('VOICE', 0.4, 4), run('SCRIPT', 0.6, 8)])).toEqual({
      visual: { basis: 'RECORDED', usd: 1.2, minutes: 25 },
      words: { basis: 'RECORDED', usd: 2.2, minutes: 37 },
    });
    const unknown = { basis: 'UNKNOWN', usd: null, minutes: null };
    expect(presenterRemake([])).toEqual({ visual: unknown, words: unknown });
    // Interrupted: the money, and no time, as there is no typical one. Parts that were sent back are not all of them.
    expect(presenterRemake([run('EPISODE_FRAME_RENDER', 0.1, 4, true), run('EPISODE_FRAME_RENDER', 1.2, null)]).visual).toEqual({ basis: 'RECORDED', usd: 1.2, minutes: null });
    // A render of a story is no record of the presenter's.
    expect(presenterRemake([run('ANIMATION_RENDER', 24, 200)]).visual).toEqual(unknown);
  });
});

it("the title and thumbnail made again: what an episode's packaging is held to, whichever answer (KI-989)", () => {
  const p = packageRemake(SEED_DURATIONS);
  expect(p.words).toMatchObject({ basis: 'USUAL', usd: EPISODE_PACKAGING_ESTIMATE_USD });
  expect(p.words.minutes).toBeGreaterThan(0);
  expect(p.visual).toEqual(p.words);
});
