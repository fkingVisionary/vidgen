import { SEED_DURATIONS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { PROGRESS_UNIT_COSTS_USD } from '../progress/loader.ts';
import { EPISODE_PACKAGING_ESTIMATE_USD } from './fix-routes.ts';
import { packageRemake, presenterRemake, storyRemake, type StepRun } from './remake.ts';

/** KI-989: what making a part of a finished episode again costs and takes: recorded, usual, or unknown and said to be. */

const run = (type: StepRun['type'], usd: number, minutes: number): StepRun => ({ projectId: 'p', type, usd, minutes });

describe('what making a story again costs and takes (KI-989)', () => {
  it('its own last run of the work, where all of it was recorded', () => {
    // Newest first, as loadStepRuns gives them: a cheap last render, after the first whole one.
    const runs = [run('ANIMATION_RENDER', 6.07, 55), run('ANIMATION_RENDER', 24.1, 200), run('VISUAL_PLAN', 3.4, 20), run('VOICE', 1.5, 12), run('SCRIPT', 1.2, 15), run('SCRIPT', 4, 40)];
    expect(storyRemake(runs, SEED_DURATIONS)).toEqual({
      // What is shown: one more render, as the last one was.
      visual: { basis: 'RECORDED', usd: 6.07, minutes: 55 },
      // What is said: the newest script, voice and storyboard, and the dearest render (a new storyboard keeps no scene).
      words: { basis: 'RECORDED', usd: 30.2, minutes: 15 + 12 + 20 + 200 },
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
