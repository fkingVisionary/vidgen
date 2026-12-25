import { STORY_CAST_LIMITS } from '@docengine/core';
import { expect, it } from 'vitest';
import { CAST_PLAN_LIMITS, MAX_PLAN_CHARACTERS } from './direction.ts';

/**
 * KI-977: the storyboard's planner is told how many people, things and places one film holds, in the numbers the art
 * director's cast plan is held to. The two are written in two packages; this keeps them one.
 */
it("the storyboard's planner is told the cast plan's own limits", () => {
  expect(STORY_CAST_LIMITS).toEqual({ people: MAX_PLAN_CHARACTERS, things: CAST_PLAN_LIMITS.props, places: CAST_PLAN_LIMITS.sets });
});
