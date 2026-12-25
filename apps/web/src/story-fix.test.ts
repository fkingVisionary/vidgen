import type { ProjectDetailView, QualityReport, StoryView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { StoryActions } from './pages/StoryPage.tsx';
import { BRIEF_CHARS, CORRECT_LEAD, MINE_LEAD, storyFix, wholeBrief } from './story-fix.ts';

/** What a failed story step offers first (KI-974): new answers where the answers failed the check, else today's Retry. */

const FEW = { label: 'Story candidates', detail: '9 candidates (expected 15–30)' };
const QUIET = { label: 'Human stories', detail: '2: S03 names nobody; S07 names nobody' };
const report = (...failed: { label: string; detail: string }[]): QualityReport => ({
  passed: false,
  generatedAt: '2026-12-25T00:00:00.000Z',
  checks: [
    ...failed.map((c, i) => ({ id: `c${i}`, status: 'FAIL' as const, metric: null, threshold: null, ...c })),
    { id: 'ok', label: 'Evidence', status: 'WARN', detail: 'A warning is not a finding', metric: null, threshold: null },
  ],
  normalizations: [],
  coherenceIssues: [],
});
const errorOf = (what: 'mining' | 'architecture', version: number, ...failed: { label: string; detail: string }[]) =>
  `NonRetryableError: Story ${what} quality gate failed: ${failed.map((c) => `${c.label} (${c.detail})`).join('; ')}. ` +
  `${what === 'mining' ? 'Pack' : 'Architecture'} v${version} saved as DRAFT for inspection.`;

/** The story page's view after a failed step: pack v1 (or a failed v2), and, for a structure, its draft v2. */
function view(o: { packDraft?: boolean; draft?: boolean; shown?: number; revise?: boolean; packOfDraft?: number }): StoryView {
  const pack = { id: 'p', version: o.packDraft ? 2 : 1, status: o.packDraft ? 'DRAFT' : 'IN_REVIEW', qualityReport: report(FEW, QUIET) };
  const arch = { id: 'a', version: 2, status: 'DRAFT', packVersion: o.packOfDraft ?? 1, qualityReport: report(QUIET) };
  const old = { id: 'b', version: 1, status: 'SUPERSEDED', packVersion: 1, qualityReport: report(FEW) };
  return {
    packs: [pack],
    pack,
    architectures: o.draft ? [arch, old] : [],
    architecture: o.draft ? (o.shown === 1 ? old : arch) : null,
    editorial: { revise: { allowed: o.revise ?? true, reason: null }, angles: { allowed: false, reason: null }, poolKeys: [], reserveKeys: [] },
    selection: { count: 6, min: 5, max: 10, problem: null },
    exploration: null,
    explorations: [],
    editable: false,
  } as unknown as StoryView;
}

describe('the first button of a failed story step', () => {
  it('stories that failed their check: look again, told every failed check', () => {
    const fix = storyFix('STORY_MINING', errorOf('mining', 2, FEW, QUIET), view({ packDraft: true }));
    expect(fix).toMatchObject({ main: 'MINE_AGAIN', brief: { left: 0 } });
    if (fix.main !== 'MINE_AGAIN') throw new Error('unreachable');
    expect(fix.brief.text).toBe(
      `${MINE_LEAD}\n- Story candidates: 9 candidates (expected 15–30)\n- Human stories: 2: S03 names nobody; S07 names nobody`,
    );
    expect(fix.brief.text).not.toContain('A warning');
  });

  it('a structure that failed its check: its own draft is corrected, told what failed', () => {
    const fix = storyFix('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true }));
    expect(fix).toMatchObject({ main: 'CORRECT', baseVersion: 2, findings: ['Human stories: 2: S03 names nobody; S07 names nobody'] });
    if (fix.main === 'CORRECT') expect(fix.brief.text).toBe(`${CORRECT_LEAD}\n- ${fix.findings[0]}`);
  });

  it('another version open on the page: the findings come from the error, never from that version', () => {
    const fix = storyFix('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true, shown: 1 }));
    expect(fix).toMatchObject({ main: 'CORRECT', baseVersion: 2, findings: ['Human stories (2: S03 names nobody; S07 names nobody)'] });
  });

  it('an error cut at its 4,000 characters loses its last, broken finding only', () => {
    const cut = errorOf('mining', 2, FEW, QUIET).split(' names nobody; S07')[0]!;
    const fix = storyFix('STORY_MINING', cut, view({}));
    expect(fix).toMatchObject({ main: 'MINE_AGAIN', findings: ['Story candidates (9 candidates (expected 15–30))'] });
  });

  it('anything else keeps today’s Retry: it uses the answers already paid for', () => {
    const gate = errorOf('architecture', 2, QUIET);
    const cases: [string, string | null, string | null, StoryView][] = [
      ['the service was down', 'STORY_MINING', 'ProviderError: [anthropic] overloaded (529)', view({})],
      ['the account is out of credit', 'STORY_ARCHITECTING', 'ProviderError: [anthropic] Your credit balance is too low', view({ draft: true })],
      ['the job’s money ceiling', 'STORY_MINING', 'CostCeilingError: Story mining stopped: estimated spend $6.10 exceeds the per-job ceiling of $6', view({ packDraft: true })],
      ['the per-job ceiling at the structure', 'STORY_ARCHITECTING', 'CostCeilingError: Story architecture stopped: estimated spend $5.10 exceeds the per-job ceiling of $5', view({ draft: true })],
      ['no error to read', 'STORY_MINING', null, view({ packDraft: true })],
      ['another step’s check', 'RESEARCHING', 'Research quality gate failed: Sources (2)', view({})],
      ['nothing failed', null, null, view({})],
      ['the page has not read the new draft yet', 'STORY_ARCHITECTING', errorOf('architecture', 3, QUIET), view({ draft: true })],
      ['a revision is refused now', 'STORY_ARCHITECTING', gate, view({ draft: true, revise: false })],
      ['its draft is of older stories', 'STORY_ARCHITECTING', gate, view({ draft: true, packOfDraft: 7 })],
      ['no draft was kept', 'STORY_ARCHITECTING', gate, view({})],
    ];
    for (const [why, failedFrom, error, v] of cases) expect(storyFix(failedFrom, error, v), why).toEqual({ main: 'RETRY' });
  });
});

describe('the brief', () => {
  it('names whole findings only, as many as fit, and says how many are left', () => {
    const findings = Array.from({ length: 9 }, (_, i) => `Check ${i + 1}: ${'x'.repeat(980)} end${i + 1}`);
    const brief = wholeBrief('Fix these:', findings)!;
    expect(brief.text.length).toBeLessThanOrEqual(BRIEF_CHARS);
    expect([brief.sent.length, brief.left]).toEqual([4, 5]);
    for (const f of brief.sent) expect(brief.text).toContain(`\n- ${f}`);
    expect(brief.text).toMatch(/\n\(5 more findings left out here for room\.\)$/);
    // One too long for the room is left out whole; a later one that fits is still named.
    const mixed = wholeBrief('Fix these:', ['y'.repeat(6000), 'Runtime: too long'])!;
    expect(mixed).toMatchObject({ sent: ['Runtime: too long'], left: 1 });
    expect(mixed.text).toBe('Fix these:\n- Runtime: too long\n(1 more finding left out here for room.)');
  });

  it('says a finding listed twice once, and is none when nothing fits or nothing was found', () => {
    expect(wholeBrief('Fix:', ['a', 'a ', '', 'b'])).toEqual({ text: 'Fix:\n- a\n- b', sent: ['a', 'b'], left: 0 });
    expect(wholeBrief('Fix:', ['y'.repeat(6000)])).toBeNull();
    expect(wholeBrief('Fix:', [' '])).toBeNull();
  });
});

describe('the failed box as the page draws it', () => {
  const html = (failedFromStatus: string, error: string, v: StoryView) => {
    const project = {
      id: 'p1',
      slug: 'tulips',
      status: 'FAILED',
      failedFromStatus,
      jobs: [{ id: 'j1', type: failedFromStatus === 'STORY_MINING' ? 'STORY_MINING' : 'STORY_ARCHITECTURE', status: 'FAILED', error }],
      events: [],
      actions: { rewindTargets: ['STORY_SELECTION'] },
    } as unknown as ProjectDetailView;
    const page = createElement(StoryActions, { project, view: v, running: false, onTab: () => {}, onVersion: () => {}, onArchitectureQueued: () => {} });
    return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, page)));
  };

  it('stories that failed their check: the box is open with the note in it, its button first, the free look second', () => {
    const out = html('STORY_MINING', errorOf('mining', 2, FEW, QUIET), view({ packDraft: true }));
    expect(out).toMatch(/<details class="text-sm" open="">/);
    expect(out).toMatch(/<textarea[^>]*aria-label="Brief for the mining pass"[^>]*>The stories found last time failed these checks/);
    const [again, same] = ['Look for the story again (about US$2 to 3)', 'Check the same answers again (free)'].map((w) => out.indexOf(w));
    expect(again).toBeGreaterThan(0);
    expect(same).toBeGreaterThan(again!);
    expect(out).not.toMatch(/>Retry</);
  });

  it('a structure that failed its check: "Have it corrected" first, the ways of before after it', () => {
    const out = html('STORY_ARCHITECTING', errorOf('architecture', 2, QUIET), view({ draft: true }));
    const at = ['Have it corrected (about US$1.50)', 'Check the same answers again', 'Back to story selection'].map((w) => out.indexOf(w));
    expect(at[0]).toBeGreaterThan(0);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it('a service that was down: Retry as today, and the mining box there, closed and empty', () => {
    const out = html('STORY_MINING', 'ProviderError: [anthropic] overloaded (529)', view({}));
    expect(out).toMatch(/>Retry</);
    expect(out).toContain('ProviderError: [anthropic] overloaded (529)');
    expect(out).toContain('Request another mining pass…');
    expect(out).not.toMatch(/<details class="text-sm" open/);
    expect(out).toMatch(/<textarea[^>]*aria-label="Brief for the mining pass"[^>]*><\/textarea>/);
    expect(out).not.toContain('Look for the story again');
  });
});
