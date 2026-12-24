import { describe, expect, it } from 'vitest';
import { DEFAULT_STORYBOARD_CONFIG, beatsPerSection, halfSteps, parseStoryboardModels, stepKind, storyboardSteps } from './config.ts';
import { PROMPT_VERSION, beatsSystemPrompt, repairSystemPrompt, shotsSystemPrompt } from './prompts.ts';
import { profileSnapshot } from './testing.ts';

/**
 * The storyboard job's settings and prompts: the steps a checkpoint keeps,
 * in order; per-step models; the planning ceiling; and what every system
 * prompt says (treatment before provider, cut points not times, the class
 * matrix and the hard rules, the profile's look and rhythm).
 */

describe('storyboard settings', () => {
  it('declares every step a job can save, in order: the beats call (or one per section), a shots call per section, the repair', () => {
    // The calls themselves, as they have always been named and ordered: a checkpoint saved before the halves existed is reused.
    const calls = (steps: string[]) => steps.filter((step) => !/\.[ab]$/.test(step));
    expect(calls(storyboardSteps([1, 2], false))).toEqual(['beats', 'shots.1', 'shots.2', 'repair']);
    expect(calls(storyboardSteps([1, 2, 3], true))).toEqual(['beats.1', 'beats.2', 'beats.3', 'shots.1', 'shots.2', 'shots.3', 'repair']);
    expect(['beats', 'beats.2', 'shots.4', 'repair'].map(stepKind)).toEqual(['beats', 'beats', 'shots', 'repair']);
  });

  it('declares, after each call, the two halves it is asked as when its one answer is cut off', () => {
    expect(storyboardSteps([1, 2], false)).toEqual(['beats', 'beats.a', 'beats.b', 'shots.1', 'shots.1.a', 'shots.1.b', 'shots.2', 'shots.2.a', 'shots.2.b', 'repair', 'repair.a', 'repair.b']);
    expect(storyboardSteps([3], true)).toEqual(['beats.3', 'beats.3.a', 'beats.3.b', 'shots.3', 'shots.3.a', 'shots.3.b', 'repair', 'repair.a', 'repair.b']);
    expect(halfSteps('shots.3')).toEqual(['shots.3.a', 'shots.3.b']);
    // A half is of its call's kind: the same model, effort and output limit.
    expect(['beats.a', 'beats.2.b', 'shots.4.a', 'repair.b'].map(stepKind)).toEqual(['beats', 'beats', 'shots', 'repair']);
  });

  it('plans the beats once per section on many blocks, or on a long narration of several sections (KI-594)', () => {
    // The pilot's story 1: 39 blocks, 7 sections, 7:54 of narration; one beats call ran out of output.
    expect(beatsPerSection({ blocks: 39, sections: 7, durationMs: 474_500 })).toBe(true);
    expect(beatsPerSection({ blocks: 61, sections: 1, durationMs: 60_000 })).toBe(true);
    // A short preview stays one call; so does one long section (nothing to split).
    expect(beatsPerSection({ blocks: 12, sections: 3, durationMs: 180_000 })).toBe(false);
    expect(beatsPerSection({ blocks: 12, sections: 3, durationMs: 240_000 })).toBe(false);
    expect(beatsPerSection({ blocks: 30, sections: 1, durationMs: 400_000 })).toBe(false);
  });

  it('reads per-step models and refuses an unknown step', () => {
    expect(parseStoryboardModels(undefined)).toEqual({});
    expect(parseStoryboardModels(' shots = model-a , repair=model-b ')).toEqual({ shots: 'model-a', repair: 'model-b' });
    expect(() => parseStoryboardModels('render=model-a')).toThrow(/STORYBOARD_MODELS: "render=model-a" is not step=model \(steps: beats, shots, repair\)/);
    expect(() => parseStoryboardModels('shots')).toThrow(/STORYBOARD_MODELS/);
  });

  it('caps a job\'s planning spend at $5 by default and names no model', () => {
    expect(DEFAULT_STORYBOARD_CONFIG.maxCostUsd).toBe(5);
    expect(DEFAULT_STORYBOARD_CONFIG.models).toEqual({});
  });
});

describe('storyboard prompts', () => {
  const profile = profileSnapshot({ density: 'SPARSE', generation: { maxGeneratedVideoShare: 0.4, preferStillMotion: true, rerolls: {} } }).effective;

  it('ask for treatments, never a vendor, a prompt, a time or a price, and cut only at listed cut points', () => {
    for (const system of [beatsSystemPrompt(profile), shotsSystemPrompt(profile), repairSystemPrompt(profile)]) {
      expect(system).toMatch(/Never name a vendor, a model, a product or a tool, and never write a generation prompt/);
      expect(system).toMatch(/Never output times, durations or prices/);
      expect(system).toMatch(/Cut only at the cut points listed in the brief/);
      expect(system).toMatch(/Rhythm \(sparse\): an average shot of 6–12 s, at most 9 cuts a minute/);
      expect(system).toMatch(/generated video on at most about 40% of the runtime; prefer an animated still/);
    }
    expect(PROMPT_VERSION).toMatch(/^storyboard-\d+\.\d+-\d{4}-\d{2}-\d{2}\.\d+$/);
  });

  it('give the shots and repair calls the class matrix and the hard rules, the beats call every treatment and approach', () => {
    const beats = beatsSystemPrompt(profile);
    expect(beats).toMatch(/- CINEMATIC_RECONSTRUCTION: A generated moving scene/);
    expect(beats).toMatch(/A: Heavy reconstruction/);
    expect(beats).toMatch(/- ARCHIVAL_IMAGE: DOCUMENTED only if a sourced record, never generated; .*FICTION ✗/);
    for (const system of [shotsSystemPrompt(profile), repairSystemPrompt(profile)]) {
      expect(system).toMatch(/No generated records/);
      expect(system).toMatch(/A real person is never given a generated face/);
      expect(system).toMatch(/A narrator-led hedge alone is never enough when the picture shows the disputed act/);
      expect(system).toMatch(/- SOURCE_SHOWN: The record itself is shown/);
    }
  });
});
