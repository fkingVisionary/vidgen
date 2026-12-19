import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StudioWizard, type StudioWizardProps } from './studio-wizard.tsx';
import { StyleSketch } from './studio-wizard-art.tsx';
import { deviceVoice } from './studio-wizard-tools.tsx';
import { defaultKit, outline, quotePayload, stepError, topicIdeas, writeLocally, type Draft } from './studio-wizard-data.ts';

const offer = { style: 'Flat paper animation', sampleCents: 2499, episodeCents: 27000, episodeMinutes: 18, revisionLimit: 1, deliveryDays: 4 };
const draft: Draft = {
  kind: 'SAMPLE', brief: '  A night crossing  ', standard: true, minutes: '45', style: 'Custom animation',
  kit: { ...defaultKit, name: ' Nautilus ', tone: ' Curious ', audience: ' Adventurers ' }, script: '  Follow the boat  ',
};
function render(overrides: Partial<StudioWizardProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(['order-kit', '', undefined], { kit: { ...defaultKit, name: 'The Atlas' } });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(StudioWizard, {
    initialKind: 'SAMPLE', standardOffer: offer, cancel: null, submit: () => { throw new Error('Unrequested submission'); },
    pending: false, error: null, ...overrides,
  })));
  client.clear();
  return html;
}

describe('guided video brief', () => {
  it('keeps prices, production terms and charges server-side, with an independent creative snapshot', () => {
    const standard = quotePayload(draft);
    expect(standard).toEqual({
      kind: 'SAMPLE', brief: 'A night crossing', standard: true,
      creative: { kit: { ...defaultKit, name: 'Nautilus', tone: 'Curious', audience: 'Adventurers' }, script: 'Follow the boat' },
    });
    expect(standard.creative.kit).not.toBe(draft.kit);
    expect(quotePayload({ ...draft, standard: false })).toMatchObject({ kind: 'SAMPLE', targetSeconds: 30, style: draft.style });
    expect(quotePayload({ ...draft, standard: false, kind: 'EPISODE' })).toMatchObject({ kind: 'EPISODE', targetSeconds: 2700 });
    expect(quotePayload({ ...draft, standard: false, style: '' })).toMatchObject({ style: 'Editorial · Studio narration · Curious' });
  });

  it('validates each step, including the smaller limit after switching to a sample', () => {
    expect(stepError(0, { ...draft, brief: '  ' })).toMatch(/video/);
    for (const minutes of ['0', '1.2', '121', '1e1', '']) {
      expect(stepError(0, { ...draft, minutes, standard: false, kind: 'EPISODE' })).toMatch(/minutes/);
    }
    expect(stepError(1, { ...draft, kit: { ...draft.kit, color: '#fff' } })).toMatch(/colour/);
    expect(stepError(2, { ...draft, script: 'a'.repeat(701) })).toMatch(/700/);
    expect(stepError(2, { ...draft, kind: 'EPISODE', script: 'a'.repeat(5000) })).toBe('');
  });

  it('shows the correct sample, episode, custom and test terms before continuing', () => {
    const sample = render({ automation: 'native', adaptive: true });
    expect(sample).toContain('Minimum before credit');
    expect(sample).toContain('US$24.99');
    expect(sample).toContain('The studio team produces your sample');
    expect(render({ automation: 'native', nativeSamples: true })).toContain('Production starts automatically');
    const episode = render({ initialKind: 'EPISODE', automation: 'rehearsal' });
    for (const text of ['18 min', 'Base price before credit', 'US$270.00', 'watermarked rehearsal', '1 revision included', 'Delivery within 4 days']) expect(episode).toContain(text);
    const custom = render({ initialKind: 'EPISODE', standardOffer: undefined });
    expect(custom).toContain('Target length (minutes)');
    expect(custom).not.toContain('instant quote');
  });

  it('allows draft editing with a clear explanation while intake is closed', () => {
    const paused = render({ intakeClosed: true });
    expect(paused).toContain('New orders are paused');
    expect(paused).toContain('Video brief');
    expect(paused).toContain('Continue');
    expect(paused).not.toContain('<fieldset disabled=');
    expect(render()).not.toContain('New orders are paused');
  });

  it('reuses an order kit without silently replacing it with the saved preference', () => {
    const html = render({ initialKit: { ...defaultKit, name: 'Coast Club', look: 'paper' }, initialStep: 'brand' });
    expect(html).toContain('value="Coast Club"');
    expect(html).toContain('Use The Atlas');
    expect(html).toContain('Replace saved kit');
    expect(html).toContain('Cut paper');
    expect(html).toContain('Cinematic');
    const sketch = renderToStaticMarkup(createElement(StyleSketch, { styleKey: 'paper', accent: 'url(https://invalid.example)' }));
    expect(sketch).not.toContain('invalid.example');
  });

  it('offers editable, offline story prompts and a three-beat outline that fits a sample', () => {
    expect(topicIdeas('')).toHaveLength(3);
    expect(topicIdeas(draft.brief)[0]).toContain('A night crossing');
    const starter = outline({ ...draft, brief: 'storm '.repeat(800), kit: { ...draft.kit, audience: 'a'.repeat(200) } });
    expect(starter.length).toBeLessThanOrEqual(700);
    expect(starter).toContain('20–29s');
    expect(starter).toContain('storm');
  });

  it('never falls back to a remote narrator when an English device voice is unavailable', () => {
    const remote = { lang: 'en-AU', default: true, localService: false, name: 'Cloud', voiceURI: 'remote' };
    const other = { ...remote, localService: true, lang: 'de-DE' };
    const local = { ...remote, localService: true, default: false, voiceURI: 'local' };
    expect(deviceVoice({ getVoices: () => [remote, other] })).toBeUndefined();
    expect(deviceVoice({ getVoices: () => { throw new Error('Blocked'); } })).toBeUndefined();
    expect(deviceVoice({ getVoices: () => [remote, other, local] })).toBe(local);
  });

  it('never requests a model download and frees the local session after a prompt', async () => {
    const session = { prompt: vi.fn(async () => 'Local script'), destroy: vi.fn() };
    const model = { availability: vi.fn(async () => 'downloadable'), create: vi.fn(async () => session) };
    const signal = new AbortController().signal;
    await expect(writeLocally(model, 'script', draft, signal)).rejects.toThrow(/on-device/);
    expect(model.create).not.toHaveBeenCalled();
    model.availability.mockResolvedValue('available');
    expect(await writeLocally(model, 'script', draft, signal)).toBe('Local script');
    expect(session.prompt).toHaveBeenCalledWith(expect.stringContaining('A night crossing'), { signal });
    expect(session.destroy).toHaveBeenCalledOnce();
    await expect(writeLocally(model, 'topic', draft, AbortSignal.abort())).rejects.toThrow();
    expect(model.create).toHaveBeenCalledOnce();
  });
});
