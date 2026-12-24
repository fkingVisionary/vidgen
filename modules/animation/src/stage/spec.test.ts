import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_PROFILE } from '@docengine/channel';
import { CARTOON_RENDER_STYLE, ChannelProfile, historyEconomicsGuide, type ChannelStyleGuideContent } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { DRAMATIC_LOOK_PROFILE_V1, SAY_WHAT_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { assembleSpec, renderLookOf, renderVariantOf, sentencesOf, TITLE_CARD_MS, TRANSITION_MS, type SpecScene } from './spec.ts';
import type { StageWord } from './types.ts';

/** The render spec's look: the channel's render style and caption preset, captions its profile can leave out of the picture. */

const he = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const illustrated: ChannelStyleGuideContent = { ...he, profile: ChannelProfile.parse(DRAMATIC_LOOK_PROFILE_V1) };
const sayWhat: ChannelStyleGuideContent = { ...he, profile: ChannelProfile.parse(SAY_WHAT_PROFILE_V1) };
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

/** An anthology episode's story is rendered as a member segment (§6.5): no title card, a first-shot fade, no captions. */
describe('the episode-member variant', () => {
  const two: SpecScene[] = [
    { id: 'SH001', shotKey: 'SH001', startMs: 1000, endMs: 2600, template: 'motion', params: { kind: 'kinetic', text: 'Say what?' } },
    { id: 'SH002', shotKey: 'SH002', startMs: 2600, endMs: 4200, template: 'motion', params: { kind: 'kinetic', text: 'Really.' } },
  ];
  const member = (extra: Partial<Parameters<typeof assembleSpec>[0]> = {}) => assembleSpec({ ...base, scenes: two, ...renderLookOf(sayWhat), ...extra, variant: 'EPISODE_MEMBER' });

  it('is chosen for an episode story only', () => {
    expect(renderVariantOf('EPISODE_STORY')).toBe('EPISODE_MEMBER');
    expect(renderVariantOf('FILM')).toBe('FILM');
    expect(renderVariantOf('EPISODE_FRAME')).toBe('FILM');
  });

  it('has no title scene: its first shot starts at 0 and fades in from black, its last fades out', () => {
    const { spec } = member();
    expect(spec.scenes.map((x) => x.id)).toEqual(['SH001', 'SH002']);
    expect(spec.scenes.some((x) => x.template === 'motion' && (x.params as { kind?: string }).kind === 'title')).toBe(false);
    expect(spec.scenes[0]).toMatchObject({ startMs: 0, endMs: 1600, transitionIn: 'fade', transitionOut: 'cut' });
    expect(spec.scenes[1]).toMatchObject({ startMs: 1600, endMs: 3200, transitionIn: 'cut', transitionOut: 'fade' });
    expect(spec.transitionMs).toBe(TRANSITION_MS);
    expect(spec.durationMs).toBe(3200);
    // The film's first shot cuts in after its title card.
    const film = assembleSpec({ ...base, scenes: two, ...renderLookOf(sayWhat) }).spec;
    expect(film.scenes[0]).toMatchObject({ id: 'title', startMs: 0, endMs: TITLE_CARD_MS, transitionIn: 'fade' });
    expect(film.scenes[1]).toMatchObject({ id: 'SH001', startMs: TITLE_CARD_MS, transitionIn: 'cut' });
  });

  it('burns no captions into the picture, whatever the channel profile says (the episode has sidecar captions)', () => {
    expect(renderLookOf(sayWhat).captions).toBe('subtitle');
    expect(member().spec.captions).toBeUndefined();
    expect(member({ captions: 'bold' }).spec.captions).toBeUndefined();
    // The words still give the mixer its speech gaps, on the member's clock.
    expect(member().timelineWords).toEqual([
      { startMs: 0, endMs: 400 },
      { startMs: 400, endMs: 900 },
    ]);
  });

  it("reports the offset of the narration's clock in the video, whatever titleMs says", () => {
    expect(member().offsetMs).toBe(-1000);
    expect(member({ titleMs: 5000 }).offsetMs).toBe(-1000);
    const fromZero = assembleSpec({ ...base, scenes: two.map((x) => ({ ...x, startMs: x.startMs - 1000, endMs: x.endMs - 1000 })), words: words.map((w) => ({ ...w, startMs: w.startMs - 1000, endMs: w.endMs - 1000 })), variant: 'EPISODE_MEMBER' });
    expect(fromZero.offsetMs).toBe(0);
    expect(fromZero.spec.scenes[0]).toMatchObject({ startMs: 0, transitionIn: 'fade' });
  });

  it('leaves a film spec byte-identical: FILM is the default, and the title card is the same', () => {
    const film = assembleSpec({ ...base, scenes: two });
    expect(JSON.stringify(assembleSpec({ ...base, scenes: two, variant: 'FILM' }))).toBe(JSON.stringify(film));
    expect(film.offsetMs).toBe(TITLE_CARD_MS - 1000);
    expect(film.spec.captions?.style).toBe('bold');
    expect(film.cueScenes[0]).toMatchObject({ id: 'title', purpose: 'title' });
  });
});

/** The channel's one caption look (SW-041, CAPS-1): the profile's look, drawn by the renderer in a film and the sample. */
describe('the caption look', () => {
  const withLook: ChannelStyleGuideContent = { ...he, profile: ChannelProfile.parse(SAY_WHAT_PROFILE) };

  it("draws a film's captions in the profile's look, cut by the bold rules (as the episode's burn cuts them)", () => {
    const look = renderLookOf(withLook);
    expect(look).toMatchObject({ captions: 'bold', captionLook: SAY_WHAT_CAPTION_LOOK });
    const { spec } = assembleSpec({ ...base, width: 1920, height: 1080, ...look });
    expect(spec.captions).toEqual({ style: 'bold', look: SAY_WHAT_CAPTION_LOOK, words: [{ text: 'Say', startMs: 3000, endMs: 3400 }, { text: 'what?', startMs: 3400, endMs: 3900 }] });
    // The look changes nothing but the captions.
    const before = assembleSpec({ ...base, width: 1920, height: 1080, ...renderLookOf(sayWhat) }).spec;
    expect({ ...spec, captions: undefined }).toEqual({ ...before, captions: undefined });
  });

  it('has no look without one in the profile, none with the captions off, none in an episode member, none on a portrait frame', () => {
    expect(renderLookOf(sayWhat)).not.toHaveProperty('captionLook');
    expect(renderLookOf(captionsOff(withLook))).toEqual({ style: renderLookOf(withLook).style, captions: null });
    const look = renderLookOf(withLook);
    expect(assembleSpec({ ...base, ...look, variant: 'EPISODE_MEMBER' }).spec.captions).toBeUndefined();
    const portrait = assembleSpec({ ...base, width: 1080, height: 1920, ...look }).spec;
    expect(portrait.captions).toMatchObject({ style: 'bold' });
    expect(portrait.captions).not.toHaveProperty('look');
  });
});

describe('the sentences of the narration (KI-916: one test of what ends a sentence, shared with the captions)', () => {
  /** Words 400 ms apart, each 300 ms long. */
  const timed = (line: string) => line.split(' ').map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 300 }));
  /** Each sentence as its words. */
  const sentences = (line: string) => {
    const w = timed(line);
    return sentencesOf(w).map((s) => `${w.filter((x) => x.startMs >= s.startMs && x.endMs <= s.endMs).map((x) => x.text).join(' ')} [${s.mark}]`);
  };

  it('does not end one at a title, an initial or a list number: "Dr. Snow", "Mr. and Mrs. Smith", "St. Louis", "U.S. troops", "J. P. Morgan"', () => {
    expect(sentences('The mayor asked Dr. Snow to look. He did.')).toEqual(['The mayor asked Dr. Snow to look. [.]', 'He did. [.]']);
    expect(sentences('Mr. and Mrs. Smith left St. Louis. Why?')).toEqual(['Mr. and Mrs. Smith left St. Louis. [.]', 'Why? [?]']);
    expect(sentences('Then U.S. troops arrived! J. P. Morgan paid.')).toEqual(['Then U.S. troops arrived! [!]', 'J. P. Morgan paid. [.]']);
    expect(sentences('1. Wash the bulbs. 2. Plant them.')).toEqual(['1. Wash the bulbs. [.]', '2. Plant them. [.]']);
  });

  it('still ends one at a real sentence end, inside a closing quote too, and leaves a last one without a mark open', () => {
    expect(sentences('The price fell. He said, “Take a look.” She said no. And then')).toEqual(['The price fell. [.]', 'He said, “Take a look.” [.]', 'She said no. [.]', 'And then [null]']);
    // Times are the words' own: from the first word's start to the last word's end.
    expect(sentencesOf(timed('Ask Dr. Snow. Now.'))).toEqual([
      { startMs: 0, endMs: 1100, mark: '.' },
      { startMs: 1200, endMs: 1500, mark: '.' },
    ]);
    // The narration's last word ends its sentence whatever it is.
    expect(sentences('They asked Dr.')).toEqual(['They asked Dr. [.]']);
  });
});
