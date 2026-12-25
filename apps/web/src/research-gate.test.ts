import type { ApprovalGate, ProjectDetailView, ResearchView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { RejectResearch, StoryWarnings } from './components/research-gate.tsx';
import { NextActions } from './pages/ProjectPage.tsx';

/** A part of a page as the server would draw it with what was read before: no queries run, no effects. */
function drawn(part: ReactElement, read: [readonly unknown[], unknown][] = []): string {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  for (const [key, data] of read) client.setQueryData(key, data);
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, part)),
  );
}

const RISK = { kind: 'REAL_PEOPLE', detail: 'Name only the officials of the time (test).' } as const;

/** A project waiting at a gate: only what the "Next actions" card reads of it. */
const waitingAt = (gate: ApprovalGate, version = 1) =>
  ({
    id: 'p-1',
    slug: 'the-rats',
    kind: 'STORY',
    status: 'RESEARCH_REVIEW',
    jobs: [],
    research: { id: `d-${version}`, version, status: 'IN_REVIEW', qualityPassed: true, claimCount: 40, createdAt: '' },
    story: { pack: null, architecture: null },
    script: null,
    storyboard: null,
    actions: {
      runnableJobs: [],
      startsPhase: null,
      rewindTargets: [],
      canApprove: true,
      gate: { gate, onApprove: 'RESEARCH_COMPLETE', onReject: 'RESEARCHING' },
    },
  }) as unknown as ProjectDetailView;

const read = (storyRisks: ResearchView['storyRisks']): [readonly unknown[], unknown][] => [
  [['research', 'the-rats', undefined], { versions: [], dossier: null, storyRisks }],
];

describe('the research gate, on both pages that decide on it (KI-971)', () => {
  it('shows what the pitch warned of, and nothing where it warned of nothing', () => {
    const html = drawn(createElement(StoryWarnings, { risks: [RISK] }));
    expect(html).toContain('Real people are named:');
    expect(html).toContain(RISK.detail);
    expect(html).toContain('not a legal check');
    for (const risks of [[], undefined]) expect(drawn(createElement(StoryWarnings, { risks }))).toBe('');
  });

  it('shows it on the project page too, above its approve button', () => {
    const html = drawn(createElement(NextActions, { project: waitingAt('RESEARCH') }), read([RISK]));
    expect(html).toContain(RISK.detail);
    expect(html.indexOf('data-story-risks')).toBeLessThan(html.indexOf('Approve →'));
    const without = drawn(createElement(NextActions, { project: waitingAt('RESEARCH') }), read(undefined));
    expect(without).toContain('Approve →');
    expect(without).not.toContain('data-story-risks');
  });

  it('asks before Reject at the research gate alone: another gate has no question that one could stay open under', () => {
    const at = (gate: ApprovalGate) => drawn(createElement(NextActions, { project: waitingAt(gate) }), read([RISK]));
    expect(at('RESEARCH')).toContain('data-reject-research');
    for (const gate of ['STORY', 'SCRIPT'] as const) {
      expect(at(gate)).toContain('Reject →');
      expect(at(gate)).not.toContain('data-reject-research');
      expect(at(gate)).not.toContain('data-story-risks');
    }
  });

  it('asks about one version: another one under review closes the question', () => {
    const asked = (version: number) =>
      RejectResearch({ version, question: '?', onYes: () => {}, off: false, className: '', children: 'Reject' }).key;
    expect(asked(1)).toBe(asked(1));
    expect(asked(2)).not.toBe(asked(1));
  });
});
