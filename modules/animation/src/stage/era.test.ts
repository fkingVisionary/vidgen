import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { DEFAULT_VISUAL_POLICY, visualPolicy } from '../visual-policy.ts';
import { ERA_RENDER_PROMPT_SUFFIX, SFX_PROMPT_VERSION, soundSection } from '../sfx/prompt.ts';
import { costumeOf, genericFigureOf, planCharactersOf } from './plan.ts';
import { choreographySystemPrompt } from './prompts.ts';
import { splitGroup } from './rules.ts';

/**
 * The era mix (ERA-1, SW-036) in the animation: a guide with an era policy hears and dresses the story's own time and
 * place (the sound paragraph's examples modern and historic side by side; code's fallbacks without "period" when its
 * figures wear their own time, visual.periodCostume false). A guide without one (History & Economics, Say What? as
 * stored before) is word for word as before. The approved look (style, palette, line, medium, anchors) is not here:
 * it does not change.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
/** Say What? as stored before its era policy: the era gone, its figures in period costume. */
const before = (() => {
  const { era: _era, ...commissioning } = sayWhat.profile.editorial.commissioning;
  return ChannelStyleGuideContent.parse({ ...sayWhat, profile: { ...sayWhat.profile, editorial: { ...sayWhat.profile.editorial, commissioning }, visual: { ...sayWhat.profile.visual, periodCostume: true } } });
})();
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

describe('the sound paragraph', () => {
  it("with an era policy: the story's own time and place, modern examples beside historic ones", () => {
    const section = soundSection(sayWhat);
    expect(section).toContain("for the story's own time and place, modern or old");
    expect(section).toContain('"a busy 1630s Dutch market, murmuring crowd", "an open-plan office in the 2010s, keyboards and a printer", "rain on a window", "a modern airport terminal, rolling suitcases and a distant hum"');
    expect(section).toContain('"coins clinking into a wooden box", "a phone vibrating on a desk", "small claws scurrying across stone", "a quill scratching on parchment", "fingers clattering on a laptop keyboard"');
    expect(section).toContain('a coin paid, a phone buzzing, rats, a keyboard, a door, a gavel');
    expect(section).not.toContain('for its period and place');
    // Never a voice saying words: the modern places name none.
    expect(section).toContain('- Never a voice saying words, singing, music or an instrument');
    expect(section.length).toBeLessThan(2700);
  });

  it('without one, word for word as before (frozen); off for History & Economics', async () => {
    const section = soundSection(before);
    expect(section).toContain('for its period and place ("a busy 1630s Dutch market, murmuring crowd", "a quiet counting-house, a ticking clock", "rain on a window", "a busy harbour, gulls and creaking ropes")');
    await expect(section).toMatchFileSnapshot('./__snapshots__/sound-section.no-era.txt');
    await expect(soundSection(sayWhat)).toMatchFileSnapshot('./__snapshots__/sound-section.era.txt');
    expect(soundSection(history)).toBe('');
    expect(choreographySystemPrompt(history)).not.toContain('THE SOUND');
  });

  it('modern only: modern examples; history only: the paragraph as it always was', () => {
    const withMix = (mix: string) => ChannelStyleGuideContent.parse({ ...sayWhat, profile: { ...sayWhat.profile, editorial: { ...sayWhat.profile.editorial, commissioning: { ...sayWhat.profile.editorial.commissioning, era: { mix, recentYears: 50, maxBandShare: 0.6 } } } } });
    const modern = soundSection(withMix('modern'));
    expect(modern).toContain('"an open-plan office in the 2010s, keyboards and a printer", "a modern airport terminal, rolling suitcases and a distant hum", "rain on a window", "a busy city street, traffic and footsteps"');
    expect(modern).not.toMatch(/1630s|quill|parchment/);
    expect(soundSection(withMix('historic'))).toBe(soundSection(before));
  });

  it('the render checkpoint gains its own part for a guide with an era policy only', () => {
    expect(ERA_RENDER_PROMPT_SUFFIX).toBe('era-1');
    expect(SFX_PROMPT_VERSION).toBe('sfx-2');
  });
});

describe("code's fallbacks for a figure the storyboard says little about", () => {
  const bare = subject('CS01', { name: 'A clerk', kind: 'CHARACTER', castKind: 'REAL_PERSON', basis: 'DOCUMENTED', description: '' });
  const dated = subject('CS02', { name: 'A trader', kind: 'CHARACTER', castKind: 'REAL_PERSON', basis: 'DOCUMENTED', era: 'the 2010s', approximateAge: 'a woman of about forty' });

  it('in period costume (History & Economics, Say What? before): as always', () => {
    expect(costumeOf(bare.spec)).toBe('plain everyday clothes of the period, a hat or cap, sturdy shoes');
    expect(genericFigureOf(bare.spec)).toBe('a period-generic figure in plain period clothes');
    expect(genericFigureOf(dated.spec)).toBe('a period-generic figure, a woman of about forty, of the 2010s');
    expect(planCharactersOf(bare, DEFAULT_VISUAL_POLICY)[0]).toMatchObject({ costume: 'plain everyday clothes of the period, a hat or cap, sturdy shoes', genericFigure: 'a period-generic figure in plain period clothes' });
    expect(planCharactersOf(bare, visualPolicy(before.profile))).toEqual(planCharactersOf(bare, DEFAULT_VISUAL_POLICY));
    expect(splitGroup({ key: 'clerks', name: 'The clerks', costume: 'suits', features: '', role: 'clerks', subjectKey: null, basis: 'GENERIC' })[0]!.description).toMatch(/^one single clerk of the period, /);
  });

  it("in the story's own time and place (Say What? now, periodCostume false): no \"period\", the era where the storyboard gives it", () => {
    const v = visualPolicy(sayWhat.profile);
    expect(v.periodCostume).toBe(false);
    expect(costumeOf(bare.spec, false)).toBe('plain everyday clothes of their time and place, right for their station, everyday shoes');
    expect(costumeOf(dated.spec, false)).toBe('plain everyday clothes of the 2010s, right for their station, everyday shoes');
    expect(genericFigureOf(bare.spec, false)).toBe('a generic figure in plain everyday clothes of their time and place');
    expect(genericFigureOf(dated.spec, false)).toBe('a generic figure, a woman of about forty, of the 2010s');
    const [c] = planCharactersOf(dated, v);
    expect(c).toMatchObject({ costume: 'plain everyday clothes of the 2010s, right for their station, everyday shoes', genericFigure: 'a generic figure, a woman of about forty, of the 2010s' });
    expect(JSON.stringify(planCharactersOf(bare, v))).not.toMatch(/period/);
    expect(splitGroup({ key: 'clerks', name: 'The clerks', costume: 'suits', features: '', role: 'clerks', subjectKey: null, basis: 'GENERIC' }, 3, false)[0]!.description).toMatch(/^one single clerk, /);
  });
});
