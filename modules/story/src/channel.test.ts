import { STORY_LIMITS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { DEFAULT_STORY_CONFIG, scaleStoryConfig } from './config.ts';
import {
  DEFAULT_STORY_FRAMING,
  anglesSystemPrompt,
  architectRevisionSystemPrompt,
  architectSystemPrompt,
  criticSystemPrompt,
  miningSystemPrompt,
  opportunitiesSystemPrompt,
  reviewSystemPrompt,
  selectionSystemPrompt,
  storyEditorSystemPrompt,
} from './prompts.ts';

/**
 * The story stages read the project's channel: the pack and selection sizes
 * scale with the production's minutes, and the prompts name the kind of film
 * the channel makes. History & Economics (and every project in no channel)
 * keeps both exactly as they were — see also prompts-frozen.test.ts.
 */

const target = { minSec: 240, maxSec: 420, targetSec: 330 };
const SAY_WHAT_FRAMING = SAY_WHAT_PROFILE_V1.narrative!.framing!;

describe('the story configuration for the production\'s minutes', () => {
  it('a production of 15 minutes or more keeps the configuration, the same object', () => {
    expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 10, max: 15 })).toBe(DEFAULT_STORY_CONFIG);
    expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 8, max: 15 })).toBe(DEFAULT_STORY_CONFIG);
    expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 20, max: 30 })).toBe(DEFAULT_STORY_CONFIG);
  });

  it('a 4–7 minute story: a smaller pack and selection, as many candidates mined as it needs, costs and efforts kept', () => {
    const cfg = scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 4, max: 7 });
    expect(cfg.limits).toEqual({ candidates: { fail: 5, min: 7, max: 14 }, selection: { min: 2, max: 5 } });
    // The pack's minimum and the top-up headroom.
    expect(cfg.mineCount).toBe(11);
    expect(cfg.mineCount).toBeGreaterThanOrEqual(cfg.limits.candidates.min);
    const { limits: _l, mineCount: _m, ...rest } = cfg;
    const { limits: _bl, mineCount: _bm, ...base } = DEFAULT_STORY_CONFIG;
    expect(rest).toEqual(base);
    // The default configuration is untouched.
    expect(DEFAULT_STORY_CONFIG.limits).toBe(STORY_LIMITS);
    expect(DEFAULT_STORY_CONFIG.mineCount).toBe(24);
  });

  it('never mines more than the base configuration', () => {
    for (let max = 1; max <= 20; max++) expect(scaleStoryConfig(DEFAULT_STORY_CONFIG, { min: 1, max }).mineCount).toBeLessThanOrEqual(DEFAULT_STORY_CONFIG.mineCount);
  });
});

describe("the story prompts name the channel's kind of film", () => {
  const framed = (framing: string) => ({
    mining: miningSystemPrompt(framing),
    critic: criticSystemPrompt(framing),
    architect: architectSystemPrompt(target, framing),
    architectRevision: architectRevisionSystemPrompt(target, framing),
    storyEditor: storyEditorSystemPrompt(target, framing),
    review: reviewSystemPrompt(target, framing),
    opportunities: opportunitiesSystemPrompt(target, framing),
    angles: anglesSystemPrompt(target, 3, framing),
  });
  const defaults = {
    mining: miningSystemPrompt(),
    critic: criticSystemPrompt(),
    architect: architectSystemPrompt(target),
    architectRevision: architectRevisionSystemPrompt(target),
    storyEditor: storyEditorSystemPrompt(target),
    review: reviewSystemPrompt(target),
    opportunities: opportunitiesSystemPrompt(target),
    angles: anglesSystemPrompt(target, 3),
  };

  it('the default framing is the default profile\'s, and gives the prompts as they always were', () => {
    expect(DEFAULT_STORY_FRAMING).toBe('historical documentary');
    expect(framed(DEFAULT_STORY_FRAMING)).toEqual(defaults);
  });

  it("a Say What? project's prompts name its framing where the default names a historical documentary, and differ in nothing else", () => {
    expect(SAY_WHAT_FRAMING).toBe('illustrated true-story documentary');
    const sayWhat = framed(SAY_WHAT_FRAMING);
    expect(sayWhat.mining).toMatch(/^You are the story producer of a premium illustrated true-story documentary series\./);
    expect(sayWhat.critic).toMatch(/^You are the senior editor of a premium illustrated true-story documentary series /);
    for (const [name, text] of Object.entries(sayWhat)) {
      expect(text, name).not.toContain('historical documentary series');
      expect(text.replaceAll(SAY_WHAT_FRAMING, DEFAULT_STORY_FRAMING), name).toBe(defaults[name as keyof typeof defaults]);
    }
  });

  it('the selection prompt asks for the selection limits it is given', () => {
    expect(selectionSystemPrompt(target)).toContain('select between 5 and 10 primary units');
    expect(selectionSystemPrompt(target, { min: 2, max: 5 })).toContain('select between 2 and 5 primary units');
    expect(selectionSystemPrompt(target, STORY_LIMITS.selection)).toBe(selectionSystemPrompt(target));
  });
});
