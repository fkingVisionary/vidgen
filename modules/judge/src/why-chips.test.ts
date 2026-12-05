import { sayWhatProfile } from '@docengine/channel';
import { ANIMATION_STAGING_CHECKS, ChannelProfile, WHY_CHIPS, WHY_CHIP_KEYS, type Rubric } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BASE_RUBRICS, NARRATOR_ANIMATION_RUBRIC, anthologyStoryRubrics, stagePresenceRubrics } from './rubrics.ts';

/**
 * The "Why?" chips (LEARNING_LOOP §3.4) point at rubric criteria by id, so Phase 1 can attribute a disagreement to
 * what the Judge scored. A chip that names a criterion no rubric has would point at nothing: this holds them together.
 */
describe('the "Why?" chips point at criteria the Judge scores', () => {
  it('names only criteria of a rubric, a code check, a commissioning criterion or the script style', () => {
    const rubrics: Rubric[] = [
      ...Object.values(BASE_RUBRICS),
      NARRATOR_ANIMATION_RUBRIC,
      ...Object.values(anthologyStoryRubrics({ min: 4, max: 7 })),
      ...Object.values(stagePresenceRubrics('presenter-only', true)),
      ...Object.values(stagePresenceRubrics('none')),
    ].filter((r): r is Rubric => r !== undefined);
    const known = new Set(rubrics.flatMap((r) => r.criteria.map((c) => c.id)));
    for (const c of ChannelProfile.parse(sayWhatProfile()).editorial.commissioning.criteria) known.add(c.key);
    for (const check of ANIMATION_STAGING_CHECKS) known.add(`check:${check}`);
    known.add('style-*');
    for (const key of WHY_CHIP_KEYS) {
      for (const criterion of WHY_CHIPS[key].criteria) expect(known.has(criterion), `${key} → ${criterion}`).toBe(true);
    }
  });
});
