import type { ApprovalDecision, ApprovalGate, DossierView, ProjectDetailView, ResearchView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api.ts';
import { RejectResearch, StoryWarnings } from './components/research-gate.tsx';
import { NextActions } from './pages/ProjectPage.tsx';
import { ResearchPage } from './pages/ResearchPage.tsx';

/** Every request a drawn page is ready to send, in the page's order: what a tap would call is called here. */
const { requests } = vi.hoisted(() => ({ requests: [] as ((arg: never) => Promise<unknown>)[] }));
vi.mock('@tanstack/react-query', async (load) => {
  const real = await load<typeof import('@tanstack/react-query')>();
  const useMutation: typeof real.useMutation = (options, client) => {
    requests.push(options.mutationFn as never);
    return real.useMutation(options, client);
  };
  return { ...real, useMutation };
});
afterEach(() => vi.restoreAllMocks());

const failed = (error: Error) => ({ status: 'error', error, errorUpdateCount: 1, errorUpdatedAt: 1 }) as const;

/**
 * A part of a page as the server would draw it with what was read before (an Error: that read failed): no queries run,
 * no effects.
 */
function drawn(part: ReactElement, read: [readonly unknown[], unknown][] = []): string {
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retryOnMount: false } } });
  for (const [key, data] of read) {
    if (data instanceof Error) client.getQueryCache().build(client, { queryKey: key }).setState(failed(data));
    else client.setQueryData(key, data);
  }
  requests.length = 0;
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, part)),
  );
}

const RISK = { kind: 'REAL_PEOPLE', detail: 'Name only the officials of the time (test).' } as const;

/** A project waiting at a gate: only what the "Next actions" card and the research page read of it. */
const waitingAt = (gate: ApprovalGate, version = 1, status = 'IN_REVIEW') =>
  ({
    id: 'p-1',
    slug: 'the-rats',
    kind: 'STORY',
    status: 'RESEARCH_REVIEW',
    jobs: [],
    research: { id: `d-${version}`, version, status, qualityPassed: true, claimCount: 40, createdAt: '' },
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

const read = (
  storyRisks: ResearchView['storyRisks'],
  dossier: Partial<DossierView> | null = null,
): [readonly unknown[], unknown][] => [
  [['research', 'the-rats', undefined], { versions: [], dossier, storyRisks }],
];

/** What the check of the facts left to the person who decides (KI-995). */
const LEFT = {
  claims: [],
  content: { questions: [] } as unknown as DossierView['content'],
  qualityReport: {
    passed: true,
    generatedAt: '',
    checks: [],
    normalizations: [],
    coherenceIssues: [
      {
        severity: 'CRITICAL',
        description: 'The summary names a sum no fact has',
        claimKeys: [],
        resolution: 'For you to decide',
      },
    ],
  },
} satisfies Partial<DossierView>;

/** The research page of that project with its first version in review (drawn without a route: its address is ''). */
const researchPage = (more: Partial<DossierView> = {}, titleClosed?: string | null, titleNotes?: string[]) => {
  const project = waitingAt('RESEARCH');
  const dossier = {
    ...project.research!,
    summary: null,
    content: { questions: [] },
    qualityReport: null,
    stats: {},
    claims: [],
    sources: [],
    cost: { totalUsd: 4.2, calls: 3, includesEstimates: false },
    ...more,
  };
  return drawn(createElement(ResearchPage), [
    [['project', ''], project],
    [['research', '', undefined], { versions: [], dossier, storyRisks: [RISK], titleClosed, titleNotes }],
  ]);
};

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

  it('says on the project page that they are not there yet, or could not be loaded: no box means no warnings', () => {
    const page = (was: [readonly unknown[], unknown][]) =>
      drawn(createElement(NextActions, { project: waitingAt('RESEARCH') }), was);
    const loading = page([]);
    expect(loading).toContain('data-story-risks-loading');
    const lost = page([[read([])[0]![0], new Error('HTTP 502')]]);
    expect(lost).toContain('Open the research before you decide.');
    expect(lost).not.toContain('data-story-risks-loading');
    for (const html of [loading, lost])
      expect(html.indexOf('data-story-risks-')).toBeLessThan(html.indexOf('Approve →'));
    expect(page(read([]))).not.toContain('data-story-risks');
  });

  it('shows both on the research page: the warnings above its approve button, and a Reject that asks first', () => {
    const html = researchPage();
    expect(html).toContain(RISK.detail);
    expect(html.indexOf('data-story-risks')).toBeLessThan(html.indexOf('Approve research'));
    expect(html).toMatch(/<button[^>]*data-reject-research[^>]*>Reject → research again</);
  });

  it('shows on both pages what the research could not settle, first and above the approve button (KI-995)', () => {
    const own = researchPage(LEFT);
    const project = drawn(createElement(NextActions, { project: waitingAt('RESEARCH') }), read([RISK], LEFT));
    for (const [html, approve] of [[own, 'Approve research'], [project, 'Approve →']] as const) {
      expect(html).toContain('The summary names a sum no fact has');
      expect(html.indexOf('data-left-to-you')).toBeLessThan(html.indexOf('data-story-risks'));
      expect(html.indexOf('data-story-risks')).toBeLessThan(html.indexOf(approve));
    }
    expect(researchPage()).not.toContain('data-left-to-you');
  });

  it("shows a story's title with a way to change it, above the decision, while it can be changed", async () => {
    const html = researchPage({}, null);
    expect(html).toContain('This title appears on screen and as a chapter');
    expect(html.indexOf('Change the title')).toBeLessThan(html.indexOf('Approve research'));
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    await requests[0]!('One Box Was Lighter' as never);
    const [path, sent] = fetch.mock.calls.find(([, x]) => x?.method === 'PATCH')!;
    expect(path).toBe('/api/projects/p-1/title');
    expect(sent!.body).toBe('{"title":"One Box Was Lighter"}');
    for (const closed of [undefined, "The presenter's parts are made already"])
      expect(researchPage({}, closed)).not.toContain('data-story-title');
  });

  it('says beside the title what a new one does not reach (KI-995)', () => {
    const note = 'The presenter says this title in the lines already written.';
    const html = researchPage({}, null, [note]);
    expect(html.indexOf(note)).toBeGreaterThan(html.indexOf('Change the title'));
    expect(html.indexOf(note)).toBeLessThan(html.indexOf('Approve research'));
    expect(researchPage({}, null, [])).not.toContain('data-title-note');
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

  it('sends the version it shows with every decision, so that the server never takes it for a newer one', async () => {
    const approve = vi.spyOn(api, 'approve').mockResolvedValue({} as ProjectDetailView);
    /** What the page sends for a decision: its `nth` request is the one that decides. */
    const sent = async (nth: number, decision: ApprovalDecision) => {
      approve.mockClear();
      await requests[nth]!(decision as never);
      expect(approve).toHaveBeenCalledTimes(1);
      return approve.mock.calls[0]![1];
    };
    for (const decision of ['APPROVED', 'REJECTED', 'FLAGGED'] as const) {
      researchPage();
      expect(await sent(0, decision)).toMatchObject({ gate: 'RESEARCH', decision, artifactId: 'd-1' });
      drawn(createElement(NextActions, { project: waitingAt('RESEARCH', 2) }));
      expect(await sent(1, decision)).toMatchObject({ gate: 'RESEARCH', decision, artifactId: 'd-2' });
    }
    // Taken back to this gate, a film has no version under review: an id would be refused at every tap.
    drawn(createElement(NextActions, { project: waitingAt('RESEARCH', 2, 'APPROVED') }));
    expect((await sent(1, 'REJECTED')).artifactId).toBeUndefined();
    // The id is the research's: another gate's decision does not carry it.
    drawn(createElement(NextActions, { project: waitingAt('STORY') }));
    expect(await sent(1, 'APPROVED')).not.toHaveProperty('artifactId');
  });
});
