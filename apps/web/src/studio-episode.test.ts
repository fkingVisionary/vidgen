import { episodeDemo, episodeTemplate, maxEpisodeBytes } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole, type StudioSessionView } from './studio-account.tsx';
import { changeEpisodeScope, episodeSummary, exampleEpisode, importEpisode, StudioEpisode } from './studio-episode.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const file = (value: unknown) => new Blob([JSON.stringify(value)]);
const baseline = file(episodeDemo('baseline'));
const candidate = file(episodeDemo('candidate'));

function render(role: StudioRole, billing: StudioSessionView['workspace']['billing'] = 'sandbox', kind: 'owner' | 'customer' = 'customer') {
  vi.mocked(useStudioSession).mockReturnValue({
    mode: 'accounts', workspace: { id: 'studio', name: 'Studio', kind, billing },
    user: { id: 'owner-id', name: 'Test', email: 'owner@example.test', role }, logout: () => {},
  });
  return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(StudioEpisode)));
}

describe('offline full episode QA', () => {
  it('guards the customer-studio owner view and identifies the example, provenance and evidence', () => {
    for (const role of ['CLIENT', 'REVIEWER', 'PRODUCER'] as const) expect(render(role)).toBe('');
    expect(render('OWNER', 'sandbox', 'owner')).toBe('');
    expect(render('OWNER', 'off')).toBe('');
    for (const billing of ['sandbox', 'stripe_test'] as const) {
      const html = render('OWNER', billing);
      for (const label of ['Full episode QA', 'Import baseline', 'Import candidate', 'Synthetic evidence cannot clear',
        'Story timeline', 'Revision isolation', '30:00', 'Peak audio offset', 'purple coat', 'yellow coat',
        'The island', 'Chapter error', 'Observed cut', 'Download plan template', 'href="/command"', 'href="/benchmark"']) {
        expect(html).toContain(label);
      }
      expect(html).not.toMatch(/NaN|Infinity|owner@example|owner-id|<form/);
    }
  });

  it('can load a synthetic inspection in either order without carrying over example permissions or a release pass', async () => {
    for (const slot of ['baseline', 'candidate'] as const) {
      const first = await importEpisode(slot === 'baseline' ? baseline : candidate, slot, exampleEpisode());
      expect(first.example).toBeUndefined();
      expect(first.comparison).toBeUndefined();
      if (slot === 'candidate') expect(first.candidate?.status).toBe('REVIEW');
      const both = slot === 'baseline' ? await importEpisode(candidate, 'candidate', first)
        : await importEpisode(baseline, 'baseline', first);
      expect(both.allowed).toEqual([]);
      expect(both.comparison?.unexpected).toEqual(['story-3']);
      expect(both.candidate?.status).toBe('FAIL');
      const allowed = changeEpisodeScope(both, 'story-3');
      expect(allowed.candidate).toMatchObject({ status: 'PASS', eligible: false });
      expect(changeEpisodeScope(allowed, 'story-3').candidate?.status).toBe('FAIL');
      expect((await importEpisode(candidate, 'candidate', allowed)).allowed).toEqual([]);
      expect((await importEpisode(baseline, 'baseline', allowed)).allowed).toEqual([]);
    }
  });

  it('honours a scope selected before the first candidate and detects unrelated edits', async () => {
    const base = await importEpisode(baseline, 'baseline', exampleEpisode());
    const allowed = changeEpisodeScope(base, 'story-3');
    const data = await importEpisode(file(episodeDemo('regression')), 'candidate', allowed);
    expect(data.comparison?.unexpected).toEqual(['story-5']);
    expect(data.candidate?.status).toBe('FAIL');
    const result = episodeSummary(data);
    expect(result.candidate).toMatchObject({ source: 'demo', eligible: false, status: 'FAIL' });
    expect(result.candidate?.stories[2]).toMatchObject({ number: 3, permitted: true, unexpected: false });
    expect(result.candidate?.stories[4]).toMatchObject({ number: 5, permitted: false, unexpected: true });
    expect(JSON.stringify(result)).not.toMatch(/harbour|story-|The island|reviewer|coat|Fern|sha256|message/i);
  });

  it('preserves the previous report when a different episode plan or evidence type is imported', async () => {
    const first = await importEpisode(baseline, 'baseline', exampleEpisode());
    const different = episodeDemo('candidate');
    different.stories[2]!.title = 'Private story name';
    const before = episodeSummary(first);
    await expect(importEpisode(file(different), 'candidate', first)).rejects.toThrow(/same approved/);
    await expect(importEpisode(file(episodeTemplate()), 'candidate', first)).rejects.toThrow(/same approved/);
    await expect(importEpisode(baseline, 'candidate', first)).rejects.toThrow(/different version/);
    expect(episodeSummary(first)).toEqual(before);
  });

  it('rejects malformed files, oversized evidence and embedded decision fields', async () => {
    const arrayBuffer = vi.fn();
    const state = exampleEpisode();
    await expect(importEpisode({ size: maxEpisodeBytes + 1, arrayBuffer }, 'baseline', state)).rejects.toThrow(/MiB/);
    expect(arrayBuffer).not.toHaveBeenCalled();
    await expect(importEpisode(new Blob([new Uint8Array([0xff])]), 'baseline', state)).rejects.toThrow(/UTF-8/);
    await expect(importEpisode(new Blob(['private!']), 'candidate', state)).rejects.toThrow(/valid JSON/);
    await expect(importEpisode(file({ ...episodeDemo('candidate'), eligible: true }), 'candidate', state)).rejects.toThrow();
  });
});
