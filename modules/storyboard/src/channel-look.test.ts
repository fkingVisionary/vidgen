import { ARCHIVAL_PREFERENCE_LABELS, CHANNEL_VISUAL_PRESETS, ChannelProfile, HISTORY_ECONOMICS_PROFILE, NewChannelProfile, VISUAL_PROFILE_PRESETS, VISUAL_SELECTION_MODE_LABELS, VisualStyleProfileConfig, visualPreset, type VisualBeatContent } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../test/fixtures/say-what-profile.ts';
import { checkOptions } from './approaches.ts';
import { DEFAULT_STORYBOARD_FRAMING, beatsSystemPrompt, repairSystemPrompt, shotsSystemPrompt } from './prompts.ts';
import { blockBrief } from './render.ts';
import { allowedMethods, archivalOnly, excludedTreatment } from './route.ts';
import { domainFilm, profileSnapshot } from './testing.ts';

/**
 * A channel's look in the storyboard: the illustrated documentary preset a
 * channel can ask for, the film the prompts say they plan (the channel
 * profile's visual.framing, "documentary" without one), and a look that never
 * uses archival material (archival NEVER): no archival-only treatment offered,
 * kept as an option or routed to archival sourcing.
 */

const illustrated = visualPreset('illustrated-documentary')!;
const history = visualPreset('cinematic-history')!.config;

describe('the illustrated documentary preset', () => {
  it('is a channel preset beside the five, never one of the library presets made at its first use', () => {
    expect(VISUAL_PROFILE_PRESETS.map((p) => p.key)).toEqual(['cinematic-history', 'corporate-investigative', 'dark-true-crime', 'clean-business-explainer', 'retro-documentary']);
    expect(CHANNEL_VISUAL_PRESETS.map((p) => p.key)).toEqual(['illustrated-documentary']);
    expect(illustrated.name).toBe('Illustrated Documentary');
    expect(visualPreset('no-such-preset')).toBeUndefined();
    expect(Object.isFrozen(illustrated.config.colour)).toBe(true);
  });

  it('is a graphic-novel illustrated look that never uses archival material and draws people too', () => {
    const c = VisualStyleProfileConfig.parse(illustrated.config);
    expect(c).toMatchObject({ realism: 'ILLUSTRATED', archival: 'NEVER', filmGrain: 'NONE', providerPreferences: {}, generation: { preferStillMotion: true } });
    const words = JSON.stringify(illustrated).toLowerCase();
    for (const w of ['graphic-novel', 'bold controlled outlines', 'cel shading', 'dramatic light', 'perspective', 'atmosphere', 'cinematic colour', 'people are drawn too', 'never a generated likeness', 'never archival material']) expect(words).toContain(w);
    expect(ARCHIVAL_PREFERENCE_LABELS.NEVER).toBe('Never archival');
    expect(VISUAL_SELECTION_MODE_LABELS.CHANNEL).toBe("the channel's visual profile");
  });

  it('tells the planning calls its look: illustrated, archival never', () => {
    const beats = beatsSystemPrompt(illustrated.config);
    expect(beats).toContain('- Realism illustrated; camera stylised (Graphic-novel framing');
    expect(beats).toContain('- Archival material: never; graphics: balanced');
    expect(beats).toContain('- Notes: Fully illustrated: places, people and objects drawn');
  });
});

describe('the film the storyboard prompts plan', () => {
  it('is a documentary for History & Economics and every project without a channel framing (the golden prompts)', () => {
    expect(DEFAULT_STORYBOARD_FRAMING).toBe('documentary');
    expect(HISTORY_ECONOMICS_PROFILE.visual.framing).toBeUndefined();
    expect(beatsSystemPrompt(history, DEFAULT_STORYBOARD_FRAMING)).toBe(beatsSystemPrompt(history));
    expect(beatsSystemPrompt(history)).toMatch(/^You plan the visual beats of a documentary's storyboard over narration/);
  });

  it("is the channel profile's visual framing, and nothing else of the prompts changes", () => {
    const sayWhat = NewChannelProfile.parse(SAY_WHAT_PROFILE_V1);
    expect(sayWhat.visual.framing).toBe('illustrated true-story documentary');
    const framing = sayWhat.visual.framing!;
    const asDocumentary = (s: string) => s.replace(`an ${framing}'s storyboard`, "a documentary's storyboard");
    for (const build of [beatsSystemPrompt, shotsSystemPrompt, repairSystemPrompt]) {
      const own = build(history, framing);
      expect(own).toContain("of an illustrated true-story documentary's storyboard");
      expect(own).not.toContain("a documentary's storyboard");
      expect(asDocumentary(own)).toBe(build(history));
    }
    expect(beatsSystemPrompt(history, 'historical documentary')).toMatch(/^You plan the visual beats of a historical documentary's storyboard/);
  });

  it('is optional in a profile and, when stated, a short text', () => {
    expect(ChannelProfile.parse({}).visual).not.toHaveProperty('framing');
    expect(ChannelProfile.parse({ visual: { framing: '  illustrated documentary ' } }).visual.framing).toBe('illustrated documentary');
    expect(ChannelProfile.safeParse({ visual: { framing: '' } }).success).toBe(false);
    expect(ChannelProfile.safeParse({ visual: { framing: 'x'.repeat(81) } }).success).toBe(false);
  });
});

describe('a look that never uses archival material', () => {
  const never = { ...history, archival: 'NEVER' as const };

  it('excludes only the treatments archival sourcing alone makes', () => {
    expect(['ARCHIVAL_IMAGE', 'ARCHIVAL_VIDEO', 'NEWS_FOOTAGE'].every((t) => archivalOnly(t as 'ARCHIVAL_IMAGE'))).toBe(true);
    expect(archivalOnly('PORTRAIT')).toBe(false);
    expect(excludedTreatment('ARCHIVAL_IMAGE', never)).toBe(true);
    expect(excludedTreatment('PORTRAIT', never)).toBe(false);
    for (const archival of ['AVOID', 'WHEN_AVAILABLE', 'PREFER'] as const) expect(excludedTreatment('ARCHIVAL_IMAGE', { archival })).toBe(false);
    expect(excludedTreatment('ARCHIVAL_IMAGE', {})).toBe(false);
  });

  it('is never routed to archival sourcing while another method can make the treatment', () => {
    const anyone = { realPerson: false, fictionalSubject: false };
    expect(allowedMethods('PORTRAIT', anyone, history)).toEqual(['ARCHIVAL_SOURCING', 'GENERATIVE_IMAGE']);
    expect(allowedMethods('PORTRAIT', anyone, never)).toEqual(['GENERATIVE_IMAGE']);
    // Nothing else can make an archival image: the treatment keeps its method (it is never offered or kept as an option).
    expect(allowedMethods('ARCHIVAL_IMAGE', anyone, never)).toEqual(['ARCHIVAL_SOURCING']);
    expect(allowedMethods('PORTRAIT', anyone, { ...never, archival: 'AVOID' })).toEqual(['ARCHIVAL_SOURCING', 'GENERATIVE_IMAGE']);
  });

  it('replaces an archival-only option, saying why', () => {
    const options: VisualBeatContent['options'] = { A: { treatment: 'ENVIRONMENT', concept: 'x' }, B: { treatment: 'ARCHIVAL_IMAGE', concept: 'y' }, C: { treatment: 'NEWS_FOOTAGE', concept: 'z' } };
    const notes: string[] = [];
    expect(checkOptions('VB01', options, 'DOCUMENTED', 'ARCHIVAL_IMAGE', notes, never)).toEqual({ A: options.A, B: { treatment: 'ENVIRONMENT', concept: 'y' }, C: { treatment: 'ENVIRONMENT', concept: 'z' } });
    expect(notes).toEqual([
      'VB01: option B (ARCHIVAL_IMAGE) is archival material, which the visual profile never uses; replaced by ENVIRONMENT',
      'VB01: option C (NEWS_FOOTAGE) is archival material, which the visual profile never uses; replaced by ENVIRONMENT',
    ]);
    expect(checkOptions('VB01', options, 'DOCUMENTED', 'MAP_ANIMATION', [], never).B.treatment).toBe('MAP_ANIMATION');
    // Any other look keeps them.
    expect(checkOptions('VB01', options, 'DOCUMENTED', null, [], history)).toEqual(options);
  });

  it('offers no archival-only treatment, nor suggests one, in the planning brief', () => {
    const briefs = (archival: VisualStyleProfileConfig['archival']) => {
      const { facts } = domainFilm('history', { profile: profileSnapshot({ archival }) });
      return facts.spine.blocks.map((b) => blockBrief(facts, b).split('\n').find((l) => l.startsWith('Treatments allowed'))!);
    };
    const ARCHIVAL = ['ARCHIVAL_IMAGE', 'ARCHIVAL_VIDEO', 'NEWS_FOOTAGE'];
    const parse = (l: string) => {
      const m = /^Treatments allowed over \w+ words: ([A-Z_, ]*?)(?:; the script's intent suggests (\w+))?$/.exec(l)!;
      return { treatments: m[1]!.split(', ').filter(Boolean), seed: m[2] ?? null };
    };
    const usual = briefs('WHEN_AVAILABLE').map(parse);
    expect(usual.some((x) => x.treatments.includes('ARCHIVAL_IMAGE'))).toBe(true);
    const drawn = briefs('NEVER').map(parse);
    expect(drawn.flatMap((x) => [...x.treatments, x.seed]).filter((t) => t && ARCHIVAL.includes(t))).toEqual([]);
    // Everything else is offered as before.
    expect(drawn).toEqual(usual.map((x) => ({ treatments: x.treatments.filter((t) => !ARCHIVAL.includes(t)), seed: x.seed && ARCHIVAL.includes(x.seed) ? null : x.seed })));
  });
});
