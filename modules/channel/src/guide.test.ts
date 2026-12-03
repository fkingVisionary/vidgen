import { HISTORY_ECONOMICS_PROFILE, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { ChannelConfigError } from './errors.ts';
import { guideContent } from './guide.ts';
import { configScriptStyle } from './resolve.ts';

const guide = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
const row = { ...guide, version: 4 };

describe('reading a stored guide version', () => {
  it('reads every column strictly, the profile included; a version stored before profiles reads as the defaults', () => {
    expect(guideContent(row)).toEqual(guide);
    expect(guideContent({ ...row, profile: {} }).profile).toEqual(HISTORY_ECONOMICS_PROFILE);
    expect(guideContent({ ...row, profile: undefined }).profile).toEqual(HISTORY_ECONOMICS_PROFILE);
    const own = guideContent({ ...row, profile: { identity: { tagline: 'That Actually Happened.' }, visual: { lighting: 'dramatic', shading: 'cel' } } });
    expect(own.profile.identity.tagline).toBe('That Actually Happened.');
    expect(own.profile.visual).toMatchObject({ lighting: 'dramatic', shading: 'cel', medium: 'cut-out cartoon' });
  });

  it('a version that cannot be read is an error naming it, never a default (an unknown or empty style, a misspelt profile field)', () => {
    for (const bad of [{ scriptStyle: 'NOT_A_STYLE' }, { scriptStyle: '' }, { profile: { identity: { descripter: 'x' } } }, { profile: { editorial: { defaultFormat: 'ANTHOLOGY' } } }]) {
      let thrown: unknown;
      try {
        guideContent({ ...row, ...bad });
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(ChannelConfigError);
      expect((thrown as ChannelConfigError).message).toMatch(/^Style guide v4: it cannot be read/);
      expect(thrown).toMatchObject({ httpStatus: 409, code: 'CONFLICT', retryable: false });
    }
    // A missing column (a caller that did not select it) reads as its default.
    expect(guideContent({ ...row, scriptStyle: null }).scriptStyle).toBe('DOCUMENTARY');
  });

  it("a configuration's script style is its guide's; without a guide, a documentary", () => {
    expect(configScriptStyle({ guide: null }).key).toBe('DOCUMENTARY');
    expect(configScriptStyle({ guide: { id: 'g', version: 1, content: { ...guide, scriptStyle: 'ANIMATED_EXPLAINER' } } }).key).toBe('ANIMATED_EXPLAINER');
  });
});
