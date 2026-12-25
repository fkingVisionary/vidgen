import type { ProjectDetailView, StoryArchitectureView, StoryView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

/**
 * The question behind a paid button (KI-974). It is drawn only once the button is tapped, which these tests cannot do,
 * so the sheet is replaced here by its question alone, beside the button it belongs to.
 */
vi.mock('./components/ask-first.tsx', () => ({
  AskFirst: (p: { question: string; children: (ask: () => void) => ReactNode }) =>
    createElement('div', null, `[asks: ${p.question}]`, p.children(() => {})),
}));

const { RevisePanel } = await import('./components/revision.tsx');
const { StoryActions } = await import('./pages/StoryPage.tsx');

const drawn = (page: ReactNode) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, page)));
const editorial = { revise: { allowed: true, reason: null }, angles: { allowed: false, reason: null }, poolKeys: [], reserveKeys: [] };
const arch = { id: 'a', version: 2, status: 'DRAFT', packVersion: 1, qualityReport: null, notes: null } as unknown as StoryArchitectureView;
const pack = { id: 'p', version: 1, status: 'IN_REVIEW', qualityReport: null, notes: null };

describe('a paid button of the story page asks first, with its price', () => {
  it('Revise', () => {
    const view = { architectures: [arch], packs: [pack], exploration: null, editorial } as unknown as StoryView;
    const out = drawn(createElement(RevisePanel, { project: { id: 'p1' } as ProjectDetailView, view, architecture: arch }));
    expect(out).toMatch(/\[asks: Revise v2\? It costs about US\$1\.50, this step’s usual cost\.\]<button[^>]*>Revise v2 → new version v3</);
  });

  it.each([
    ['STORY_MINING', 'Story mining quality gate failed: Story candidates (3). Pack v1 saved as DRAFT for inspection.', /This is free, unless the studio was updated since they were found: then the whole search starts again, for about US\$2 to 3\./],
    ['STORY_ARCHITECTING', 'Story architecture quality gate failed: Runtime (9:12). Architecture v2 saved as DRAFT for inspection.', /its last step is paid; if the studio was updated since, the whole step starts again, for about US\$1\.50\./],
  ])('the same answers checked again after a failed check: %s', (failedFromStatus, error, question) => {
    const mining = failedFromStatus === 'STORY_MINING';
    const shown = mining ? { ...pack, status: 'DRAFT' } : pack;
    const view = {
      packs: [shown],
      pack: shown,
      architectures: mining ? [] : [arch],
      architecture: mining ? null : arch,
      editorial,
      selection: { count: 6, min: 5, max: 10, problem: null },
      exploration: null,
      explorations: [],
      editable: false,
    } as unknown as StoryView;
    const project = {
      id: 'p1',
      slug: 'tulips',
      status: 'FAILED',
      failedFromStatus,
      jobs: [{ id: 'j1', type: mining ? 'STORY_MINING' : 'STORY_ARCHITECTURE', status: 'FAILED', error }],
      events: [],
      actions: { rewindTargets: [] },
    } as unknown as ProjectDetailView;
    const nothing = () => {};
    const out = drawn(createElement(StoryActions, { project, view, running: false, onTab: nothing, onVersion: nothing, onArchitectureQueued: nothing }));
    const asked = /\[asks: (Check the same answers again\?[^\]]*)\]<button[^>]*>Check the same answers again</.exec(out)?.[1];
    expect(asked).toMatch(question);
  });
});
