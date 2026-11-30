import { describe, expect, it } from 'vitest';
import { ChannelStyleGuideContent, historyEconomicsGuide } from '../index.ts';
import { SCRIPT_STYLES, SCRIPT_STYLE_PROFILES, scriptStyleProfile, withScriptStyle } from './script-style.ts';

describe('script styles', () => {
  it('DOCUMENTARY leaves every prompt exactly as it was', () => {
    for (const stage of ['story', 'script', 'performance', 'storyboard', 'judge'] as const) expect(withScriptStyle('SYSTEM', 'DOCUMENTARY', stage)).toBe('SYSTEM');
    expect(withScriptStyle('SYSTEM', null, 'script')).toBe('SYSTEM');
    expect(scriptStyleProfile('NOT_A_STYLE').key).toBe('DOCUMENTARY');
    expect(SCRIPT_STYLE_PROFILES.DOCUMENTARY.relaxedFindings).toEqual([]);
  });

  it('ANIMATED_EXPLAINER adds its block to each writing stage and never relaxes the evidence', () => {
    const s = withScriptStyle('SYSTEM', 'ANIMATED_EXPLAINER', 'script');
    expect(s.startsWith('SYSTEM\n\nTHE CHANNEL\'S SCRIPT STYLE: ANIMATED EXPLAINER')).toBe(true);
    expect(s).toMatch(/never changes: the evidence boundary/);
    expect(withScriptStyle('SYSTEM', 'ANIMATED_EXPLAINER', 'storyboard')).toMatch(/CUT-OUT CARTOON STAGE/);
    expect(withScriptStyle('SYSTEM', 'ANIMATED_EXPLAINER', 'story')).toMatch(/SCENES CHARACTERS CAN ACT OUT/);
    expect(withScriptStyle('SYSTEM', 'ANIMATED_EXPLAINER', 'judge')).toBe('SYSTEM');
    expect(SCRIPT_STYLE_PROFILES.ANIMATED_EXPLAINER.medium).toBe('cartoon');
  });

  it('a guide without a style reads as DOCUMENTARY; every style is a valid guide value', () => {
    const guide = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    const { scriptStyle: _drop, ...older } = guide;
    expect(ChannelStyleGuideContent.parse(older).scriptStyle).toBe('DOCUMENTARY');
    for (const style of SCRIPT_STYLES) expect(ChannelStyleGuideContent.parse({ ...guide, scriptStyle: style }).scriptStyle).toBe(style);
  });
});
