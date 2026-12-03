import { CreateChannelInput, HISTORY_ECONOMICS_PROFILE, PROFILE_FIELDS_WITHOUT_DEFAULT } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { newChannelGuideTemplate } from './channel-template.ts';

const create = (guide: unknown) => CreateChannelInput.safeParse({ slug: 'say-what', name: 'Say What?', guide });

describe('the new-channel template', () => {
  it('leaves every field without default blank: as it is, the server refuses it, naming each', () => {
    const r = create(JSON.parse(newChannelGuideTemplate('2026-12-01T00:00:00.000Z')));
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => [i.path.join('.'), i.message])).toEqual(PROFILE_FIELDS_WITHOUT_DEFAULT.map((path) => [['guide', 'profile', ...path].join('.'), 'a new profile states this (it has no default)']));
  });

  it('is a channel once each blank is written', () => {
    const guide = JSON.parse(newChannelGuideTemplate('2026-12-01T00:00:00.000Z')) as { profile: Record<string, Record<string, unknown>> };
    for (const path of PROFILE_FIELDS_WITHOUT_DEFAULT) {
      let at: Record<string, unknown> = guide.profile;
      let from: Record<string, unknown> = HISTORY_ECONOMICS_PROFILE as unknown as Record<string, unknown>;
      for (const key of path.slice(0, -1)) {
        at = at[key] as Record<string, unknown>;
        from = from[key] as Record<string, unknown>;
      }
      const field = path[path.length - 1]!;
      expect(at[field]).toBe('');
      at[field] = field === 'descriptor' ? 'illustrated channel of strange true stories' : from[field];
    }
    expect(create(guide).success).toBe(true);
  });
});
