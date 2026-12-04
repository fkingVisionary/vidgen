import { CARTOON_RENDER_STYLE, ChannelProfile, historyEconomicsGuide, type ChannelStyleGuideContent } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { DRAMATIC_LOOK_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { assembleSpec, renderLookOf, type SpecScene } from './spec.ts';
import type { StageWord } from './types.ts';

/** The render spec's look: the channel's render style and caption preset, captions its profile can leave out of the picture. */

const he = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const illustrated: ChannelStyleGuideContent = { ...he, profile: ChannelProfile.parse(DRAMATIC_LOOK_PROFILE_V1) };
/** A guide whose profile burns no captions into the picture. */
const captionsOff = (g: ChannelStyleGuideContent): ChannelStyleGuideContent => ({ ...g, profile: ChannelProfile.parse({ ...g.profile, visual: { ...g.profile.visual, burnInCaptions: false } }) });

const words: StageWord[] = [
  { id: 'w0', text: 'Say', startMs: 1000, endMs: 1400 },
  { id: 'w1', text: 'what?', startMs: 1400, endMs: 1900 },
];
const scenes: SpecScene[] = [{ id: 'SH001', shotKey: 'SH001', startMs: 1000, endMs: 2600, template: 'motion', params: { kind: 'kinetic', text: 'Say what?' } }];
const base = { scenes, shots: [], words, title: { text: 'Title', subtitle: null }, width: 640, height: 360 };

describe('the render look of a guide version', () => {
  it('is the cut-out cartoon style with bold captions for History & Economics', () => {
    expect(renderLookOf(he)).toEqual({ style: CARTOON_RENDER_STYLE, captions: 'bold' });
    expect(he.profile.visual).not.toHaveProperty('burnInCaptions');
    expect(renderLookOf(captionsOff(he))).toEqual({ style: CARTOON_RENDER_STYLE, captions: null });
    // The default spec is what the look builds (the golden spec is unchanged).
    expect(JSON.stringify(assembleSpec({ ...base, ...renderLookOf(he) }))).toBe(JSON.stringify(assembleSpec(base)));
  });

  it("is the profile's render style with the guide's caption preset for a channel that has one", () => {
    const look = renderLookOf(illustrated);
    expect(look.style.name).toBe('Say What?');
    expect(look.style.fonts.display).toBe('"Bebas Neue", sans-serif');
    expect(look.captions).toBe('subtitle');
    expect(renderLookOf({ ...illustrated, captionStyle: { ...illustrated.captionStyle, preset: 'shorts' } }).captions).toBe('shorts');
    const { spec } = assembleSpec({ ...base, ...look });
    // Its pack, acting calmly on the stage (an illustrated look, not the flat cut-out cartoon).
    expect(spec.style).toEqual({ ...illustrated.profile.visual.render, motion: 'calm' });
    expect(spec.captions).toEqual({ style: 'subtitle', words: [{ text: 'Say', startMs: 3000, endMs: 3400 }, { text: 'what?', startMs: 3400, endMs: 3900 }] });
  });

  it('acts calmly on the stage for a look other than the flat cut-out cartoon, unless its pack says how it moves', () => {
    expect(renderLookOf(he).style).not.toHaveProperty('motion');
    expect(renderLookOf(illustrated).style).toEqual({ ...DRAMATIC_LOOK_PROFILE_V1.visual!.render, motion: 'calm' });
    // An illustrated look without a pack of its own: the cartoon pack's colours and fonts, acting calmly.
    const noPack = { ...illustrated, profile: ChannelProfile.parse({ ...illustrated.profile, visual: { ...illustrated.profile.visual, render: null } }) };
    expect(renderLookOf(noPack).style).toEqual({ ...CARTOON_RENDER_STYLE, motion: 'calm' });
    // A pack that says how it moves keeps it.
    const stated = { ...illustrated, profile: ChannelProfile.parse({ ...illustrated.profile, visual: { ...illustrated.profile.visual, render: { ...illustrated.profile.visual.render!, motion: 'cartoon' } } }) };
    expect(renderLookOf(stated).style.motion).toBe('cartoon');
    // The spec carries it to the renderer.
    expect(assembleSpec({ ...base, ...renderLookOf(illustrated) }).spec.style.motion).toBe('calm');
  });

  it("leaves the captions out of the picture when the channel's profile switches them off, keeping everything else", () => {
    // Say What? burns them in (its profile does not say otherwise); stated true is the same.
    expect(illustrated.profile.visual).not.toHaveProperty('burnInCaptions');
    const stated = { ...illustrated, profile: ChannelProfile.parse({ ...illustrated.profile, visual: { ...illustrated.profile.visual, burnInCaptions: true } }) };
    expect(renderLookOf(stated)).toEqual(renderLookOf(illustrated));
    const on = assembleSpec({ ...base, ...renderLookOf(illustrated) });
    const off = assembleSpec({ ...base, ...renderLookOf(captionsOff(illustrated)) });
    expect(off.spec.captions).toBeUndefined();
    expect(off.spec.style).toEqual(on.spec.style);
    expect(off.spec.scenes).toEqual(on.spec.scenes);
    expect(off.timelineWords).toEqual(on.timelineWords);
    expect(assembleSpec({ ...base, captions: null }).spec.captions).toBeUndefined();
  });
});
