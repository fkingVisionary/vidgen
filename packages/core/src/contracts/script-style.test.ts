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

  it('CURIOSITY_DOCUMENTARY adds its block to each writing stage, says how we know, builds to the "say what?" moment, and never relaxes the evidence', () => {
    const blocks = { story: /four movements: a beginning .*development .*escalation .*payoff — the "say what\?" moment/, script: /talking to ONE viewer/, performance: /beat of pause before it/, storyboard: /The "say what\?" moment gets its own shot/ } as const;
    for (const [stage, re] of Object.entries(blocks) as [keyof typeof blocks, RegExp][]) {
      const s = withScriptStyle('SYSTEM', 'CURIOSITY_DOCUMENTARY', stage);
      expect(s.startsWith("SYSTEM\n\nTHE CHANNEL'S SCRIPT STYLE: CURIOSITY DOCUMENTARY")).toBe(true);
      expect(s).toMatch(re);
    }
    const script = withScriptStyle('SYSTEM', 'CURIOSITY_DOCUMENTARY', 'script');
    for (const phrase of ['conversational, intelligent, curious', 'occasionally cheeky', 'Evidence-led', '"the records show…"', '"historians disagree about why…"', '"nobody knows what happened next"', 'RETENTION IS THE JOB', 'never pad']) expect(script).toContain(phrase);
    // KI-999: how we know is said once; the narration, and the Judge who reads it, ask for no source in every sentence.
    expect(script).toContain('the narration says how we know once');
    expect(script).toContain('Never footnote a sentence');
    for (const stage of ['story', 'script', 'storyboard'] as const) expect(withScriptStyle('SYSTEM', 'CURIOSITY_DOCUMENTARY', stage)).toMatch(/never changes: the evidence boundary/);
    expect(withScriptStyle('SYSTEM', 'CURIOSITY_DOCUMENTARY', 'judge')).toBe('SYSTEM');
    const p = SCRIPT_STYLE_PROFILES.CURIOSITY_DOCUMENTARY;
    expect(p.relaxedFindings).toEqual(['META_NARRATION', 'RHETORICAL_QUESTIONS']);
    // The Judge's own criteria for its gates, retention included.
    expect(Object.fromEntries(Object.entries(p.judgeCriteria).map(([gate, cs]) => [gate, cs.map(([id]) => id)]))).toEqual({
      STORY: ['say-what-moment', 'four-movements', 'retention-shape'],
      SCRIPT: ['talks-to-one-viewer', 'evidence-language', 'payoff-lands', 'retention'],
      STORYBOARD: ['shows-the-evidence', 'payoff-shot'],
    });
    // KI-977: what such a stage is told to draw for a record counts as showing it, not a page of writing alone.
    const [, , evidence] = p.judgeCriteria.STORYBOARD!.find(([id]) => id === 'shows-the-evidence')!;
    expect(evidence).toMatch(/the thing itself .*, a person holding it or reading it out, or its own graphic\?$/);
  });

  it('a guide without a style reads as DOCUMENTARY; every style is a valid guide value', () => {
    const guide = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    const { scriptStyle: _drop, ...older } = guide;
    expect(ChannelStyleGuideContent.parse(older).scriptStyle).toBe('DOCUMENTARY');
    for (const style of SCRIPT_STYLES) expect(ChannelStyleGuideContent.parse({ ...guide, scriptStyle: style }).scriptStyle).toBe(style);
  });
});
