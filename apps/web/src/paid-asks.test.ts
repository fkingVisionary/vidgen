import type { ProjectDetailView, ScriptVersionView, ScriptView, StoryArchitectureView, StoryView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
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
const { AnglesTab } = await import('./components/angles.tsx');
const { ScriptActions } = await import('./pages/ScriptPage.tsx');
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
    expect(out).not.toContain('These were chosen for');
  });

  it('Revise starts with what was chosen for that version, shown open, so that it is asked for again or changed', () => {
    const stats = { preferences: { narrativeMode: 'INVESTIGATION', povStrategy: { type: 'INVESTIGATOR', description: 'reads the file' }, centralQuestion: 'Who paid for it?' } };
    const view = { architectures: [arch], packs: [pack], exploration: null, editorial } as unknown as StoryView;
    const out = drawn(createElement(RevisePanel, { project: { id: 'p1' } as ProjectDetailView, view, architecture: { ...arch, stats } }));
    expect(out).toMatch(/<details[^>]* open=""><summary[^>]*>Preferences for the revision[^<]*<\/summary><p[^>]*>These were chosen for v2, and are asked for again\./);
    expect(out).toMatch(/<option value="INVESTIGATION" selected="">/);
    expect(out).toMatch(/<option value="INVESTIGATOR" selected="">/);
    expect(out).toMatch(/value="reads the file"[\s\S]*value="Who paid for it\?"/);
  });

  it('exploring angles: the studio has no price for it, and says so instead of naming one', () => {
    const angles = { ...editorial, angles: { allowed: true, reason: null } };
    const view = { architectures: [], packs: [pack], pack, exploration: null, explorations: [], editorial: angles } as unknown as StoryView;
    const project = { id: 'p1', status: 'STORY_SELECTION', jobs: [], events: [] } as unknown as ProjectDetailView;
    const nav = { onExploration: () => {}, onVersion: () => {}, onExplorationQueued: () => {}, onArchitectureQueued: () => {} };
    const out = drawn(createElement(AnglesTab, { project, view, nav }));
    expect(out).toMatch(/\[asks: Explore Alternative Angles\? It can spend money: cost unknown \(no price yet\)\.\]<button[^>]*>Explore Alternative Angles</);
    // The form that develops an angle opens with a tap, which these tests cannot do: its button is read as written.
    const source = readFileSync(new URL('./components/angles.tsx', import.meta.url), 'utf8');
    expect(source).toContain('<AskFirst question={question} off={off} onYes={() => develop.mutate(undefined)}>');
    expect(source).toContain(
      "const question = stepAsk(label, 'STORY_ARCHITECTURE') + structureApprovalGoes(p.status);",
    );
    expect(source).toContain('is kept unchanged.${structureApprovalGoes(p.status)}`}');
    expect(source).not.toMatch(/onClick=\{\(\) => (explore|develop)\.mutate/);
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

describe('a paid button of the script page asks first, with its price', () => {
  const yes = { allowed: true, reason: null };
  const may = { generate: yes, revise: yes, refine: yes, narrate: yes, factCheck: yes, edit: yes, approve: yes, restore: yes };
  const asked = (status: 'IN_REVIEW' | 'APPROVED') => {
    const script = { id: 's3', version: 3, status, approvals: [], qualityReport: null, blocking: [], stats: {}, sections: [] } as unknown as ScriptVersionView;
    const view = { scripts: [script], script, architecture: null, editorial: may, realStage: true } as unknown as ScriptView;
    const project = { id: 'p1', kind: 'EPISODE_STORY', status: 'SCRIPT_REVIEW', targetMinutesMax: 7, aimMaxMinutes: null, events: [], jobs: [] } as unknown as ProjectDetailView;
    return drawn(createElement(ScriptActions, { project, view, running: false, onQueued: () => {} }));
  };

  it.each([
    ['Run the fact check', 'about US$0.50'],
    ['Run the narration pass', 'about US$2'],
    ['Refine the narration', 'about US$2'],
    ['Generate Revision', 'about US$2'],
    ['Write a fresh draft', 'about US$2'],
  ])('%s', (label, price) => {
    const question = `[asks: ${label}? It costs ${price}, this step’s usual cost.`;
    const [open, approved] = [asked('IN_REVIEW'), asked('APPROVED')];
    expect(open.slice(open.indexOf(question)).replace(/<button[^>]*>/, '<button>')).toContain(`${question}]<button>${label}<`);
    // Asking for a new version of an approved script gives its approval up, and that is said too.
    expect(approved).toContain(`${question} The script is approved now: the new version goes back to review`);
  });
});
