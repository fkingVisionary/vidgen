import type { BillingOrder, BillingOrdersView } from '@docengine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { forProjectShelf, OrdersPage } from './pages/OrdersPage.tsx';
import { useStudioSession } from './studio-account.tsx';
import type { BillingAccount } from './studio-billing.ts';
import { CameraChange, cameraFeedback, cameraProof, feedbackIds, LatestFeedback, reviewParts, SceneChanges, scriptProposal } from './studio-creator-changes.tsx';
import { markScene, projectGroup, projectShelf, projectTiming, revisionPayload, sceneTime } from './studio-creator.ts';
import { newBoard } from './studio-director-data.ts';
import { draftCues, NarrationFields } from './studio-revision-script.tsx';
import { episodeFromBrief } from './studio-runtime.ts';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const at = '2026-12-19T00:00:00Z';
const now = Date.parse(at);
const preview: BillingOrder = {
  id: 'mine', memberId: 'client', memberEmail: 'me@studio.example', kind: 'EPISODE', brief: 'How the railways arrived',
  targetSeconds: 840, style: 'Transport series', status: 'IN_REVIEW', quoteVersion: 1, priceCents: 10000, creditCents: 2500,
  totalCents: 7500, sampleOrderId: null, revisionLimit: 2, revisionsUsed: 1, deliveryDays: 4, expiresAt: at, acceptedAt: at,
  dueAt: '2026-12-23T00:00:00Z', startedAt: at, previewVersion: 2, approvedVersion: null, revisionNotes: 'Revise the intro',
  previewUrl: '/api/billing/orders/mine/preview/2/master', deliveryUrl: null, downloadUrl: null, deliveredAt: null,
  cancelledAt: null, reason: null, supportMinutes: null, operatorCostCents: null, createdAt: at, updatedAt: at,
  creative: { kit: { name: 'Atlas', audience: 'Explorers', color: '#004433', look: 'paper', voice: 'warm', tone: 'Calm' }, script: 'Look up.' },
  sceneEdits: [{ second: 72, note: 'Replace the locomotive' }],
};
const building: BillingOrder = {
  ...preview, id: 'other', brief: 'Navigation', status: 'IN_PROGRESS', previewVersion: null, previewUrl: null,
  production: { state: 'QA', version: 1, mode: 'native', stage: 'Checking audio', etaAt: '2026-12-20T00:00:00Z',
    reason: null, spentCents: null, capCents: null, monthlyCents: null, monthlyCapCents: null, pendingCents: null, projectId: null, canRetry: false },
};

function render(path: string, orders: BillingOrder[], fields: Partial<BillingOrdersView> = {},
  accounts: Pick<BillingAccount, 'id' | 'availableCents' | 'reservedCents'>[] = []) {
  vi.mocked(useStudioSession).mockReturnValue({
    user: { id: 'client', role: 'CLIENT', name: 'Buyer', email: 'me@studio.example' }, mode: 'accounts',
    workspace: { id: 'w', kind: 'customer', name: 'Video', billing: 'sandbox' }, logout: () => {},
  });
  const query = new QueryClient();
  query.setQueryData(['billing-orders', 'w', 'client'], { orders, metrics: null, ...fields });
  query.setQueryData(['billing', 'w', 'client'], { accounts });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: query },
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(OrdersPage))));
  query.clear();
  return html;
}

describe('client projects', () => {
  it('starts with a choice of formats without inventing project activity or an adaptive price', () => {
    const html = render('/orders', [], {
      standardOffer: { style: 'Cut paper', sampleCents: 1111, episodeCents: 12500, episodeMinutes: 10, deliveryDays: 3, revisionLimit: 1 },
      adaptive: true,
    });
    expect(html).toContain('Create your first video');
    expect(html).toContain('/orders?new=SAMPLE');
    expect(html).toContain('/orders?new=EPISODE');
    expect(html).not.toContain('US$11.11');
  });
  it('passes instant quote settings from the account through to the selected format', () => {
    const standardOffer = { style: 'Flat paper', sampleCents: 2499, episodeCents: 27000, episodeMinutes: 18, revisionLimit: 1, deliveryDays: 4 };
    const sample = render('/orders?new=SAMPLE', [], { standardOffer, automation: 'native', nativeSamples: true, adaptive: true });
    for (const value of ['US$24.99', '30 seconds', 'Custom quote', 'Minimum before credit', 'Production starts automatically']) expect(sample).toContain(value);
    const full = render('/orders?new=EPISODE', [], { standardOffer, automation: 'rehearsal' });
    for (const value of ['US$270.00', '18 min', 'Flat paper', '1 revision included', 'Delivery within 4 days of acceptance', 'watermarked rehearsal']) expect(full).toContain(value);
    expect(full).not.toContain('Accept quote');
    expect(full).not.toContain('Target length (minutes)');
    const custom = render('/orders?new=EPISODE', []);
    expect(custom).toContain('Target length (minutes)');
    expect(custom).not.toContain('instant quote');
  });
  it('prefills the selected project’s brand and never copies its script or order terms', () => {
    const html = render('/orders?new=EPISODE&kit=mine', [preview]);
    expect(html).toContain('Set the visual direction');
    expect(html).toContain('value="Atlas"');
    expect(html).toContain('Style and voice');
    expect(html).not.toContain('Look up.');
    expect(html).not.toContain('US$75.00');
  });
  it('puts buyer actions first and filters by status, brand and brief without changing the source', () => {
    const input = [building, preview];
    expect(projectShelf(input, 'all', '  ATLAS ', now)).toEqual([preview, building]);
    expect(projectShelf(input, 'production', 'navigation', now)).toEqual([building]);
    expect(projectShelf(input, 'action', 'navigation', now)).toEqual([]);
    expect(input[0]).toBe(building);
    expect(projectGroup({ ...building, status: 'DELIVERED' }, now)).toBe('delivered');
  });
  it('distinguishes a prior-run estimate from the contractual deadline', () => {
    expect(projectTiming(building, now)).toMatch(/^Estimated finish/);
    expect(projectTiming(building, now + 172_800_000)).toMatch(/^Due /);
    expect(projectTiming({ ...building, production: undefined }, now + 5 * 86_400_000)).toMatch(/^Overdue since/);
    expect(projectTiming({ ...building, production: { ...building.production!, state: 'HELD' } }, now)).toMatch(/^Due /);
  });
  it('keeps other accounts and internal costs out of the shelf and direct links', () => {
    const other = { ...building, memberId: 'someone', brief: 'Private topic' };
    const shelf = render('/orders', [other, preview]);
    expect(shelf).toContain('How the railways arrived');
    expect(shelf).toContain('Reuse brand');
    expect(shelf).not.toContain('Private topic');
    expect(shelf).not.toContain('Internal costs');
    expect(render('/orders?project=other', [other])).toContain('unavailable in your account');
  });
  it('shows the library controls and only the signed-in buyer’s available and reserved credit', () => {
    const buyer = { id: 'client', availableCents: 1800, reservedCents: 5200 };
    const html = render('/orders', [preview], {}, [
      { id: 'someone', availableCents: 7700, reservedCents: 6200 }, buyer,
    ]);
    for (const value of ['aria-label="Filter projects"', 'aria-label="Search projects"', 'Watch preview',
      'Available credit', 'US$18.00', 'Reserved', 'US$52.00', 'href="/billing"']) expect(html).toContain(value);
    expect(html).not.toContain('US$77.00');
    expect(html).not.toContain('US$62.00');
    expect(render('/orders', [preview], {}, [{ ...buyer, reservedCents: 0 }])).not.toContain('Reserved');
  });
  it('only links scene notes to an active cut and confirms an outstanding revision', () => {
    const pending = render('/orders?project=mine', [{ ...preview, status: 'REVISION_REQUESTED', previewUrl: null }]);
    expect(pending).toContain('Feedback received');
    expect(pending).toContain('Revision 1 of 2 requested');
    expect(pending).not.toContain('Jump to 1:12');
    expect(pending).not.toContain('Approve preview');
    expect(render('/orders?project=mine', [preview])).toContain('Jump to 1:12 in preview v2');
    const general = render('/orders?project=mine', [{ ...preview, sceneEdits: [] }]);
    expect(general).toContain('Revise the intro');
    expect(general).not.toContain('Choose a timestamp');
  });
  it('retains version-specific playback, feedback, brand and approval controls', () => {
    const html = render('/orders?project=mine', [preview]);
    for (const value of ['Replace the locomotive', '1:12', 'Approve preview v2', 'Request changes', 'Reuse this brand', 'Look up.', 'Atlas']) expect(html).toContain(value);
  });
});

describe('rehearsal part changes', () => {
  const board = newBoard('Fictional episode').board;
  const episode = episodeFromBrief('Moonrise | Private topic\nSunrise | Private detail', 2, 'anthology');
  episode.parts[0]!.seconds = 33;
  episode.parts[1]!.seconds = 87;
  episode.parts[1]!.motion = 'pan';
  episode.parts[1]!.narration = 'Private script';
  const order: BillingOrder = {
    ...preview, targetSeconds: 120, sceneEdits: [],
    production: { ...building.production!, mode: 'rehearsal', state: 'REVIEW', version: 2 },
    creative: { ...preview.creative!, board: { ...board, episode } },
    previewJoins: [{ part: 2, beforeMs: 32500, cutMs: 33000, afterMs: 33500 }],
  };
  const props = { order, version: 2, player: { current: null }, submit: () => {}, back: () => {} };
  const requested = { index: 1, shot: 'detail', motion: 'push' } as const;

  it('previews the proposed framing without sharing the script or applying the revision', () => {
    const before = JSON.stringify(order);
    const body = cameraProof(order, requested)!;
    expect(JSON.parse(body)).toMatchObject({ ...requested, title: 'Sunrise', seconds: [33, 87] });
    expect(body).not.toMatch(/Moonrise|Private|memberId|requestId|revisionNotes/);
    expect(cameraProof(order, { ...requested, motion: 'pan' })).not.toBe(body);
    expect(cameraProof(order, { ...requested, index: 4 })).toBeNull();
    expect(JSON.stringify(order)).toBe(before);
  });

  it('offers every artwork style without changing the camera or sending private project data', () => {
    const camera = { index: 1, shot: 'wide', motion: 'pan' } as const;
    const art = { ...camera, style: 'blueprint' } as const;
    const newFrame = cameraProof(order, art)!;
    expect(newFrame).not.toBe(cameraProof(order, camera));
    expect(JSON.parse(newFrame)).toMatchObject(art);
    expect(newFrame).not.toMatch(/Moonrise|Private|memberId|requestId|revisionNotes/);
    expect(cameraFeedback(order, 2, art)).toEqual({ version: 2, notes: 'Part 2 only · Wide shot · Pan across · Blueprint', partRevision: art });
    expect(cameraFeedback(order, 2, { ...camera, style: board.style })).toBeNull();
    expect(cameraFeedback(order, 2, { ...requested, style: board.style })?.partRevision).toEqual(requested);
    const override = structuredClone(order);
    override.creative!.board!.episode!.parts[1]!.style = 'blueprint';
    expect(cameraFeedback(override, 2, art)).toBeNull();
    expect(cameraFeedback(override, 2, { ...camera, style: board.style })?.partRevision.style).toBe(board.style);
  });

  it('keeps the full private script off the project shelf, even after a revision mutation', () => {
    const changed = { ...order, scriptRevision: { index: 1, pace: 'natural' as const } };
    const compact = forProjectShelf(changed);
    expect(compact.episodeScriptOmitted).toBe(true);
    expect(JSON.stringify(compact)).not.toContain('Private script');
    expect(compact.creative?.board?.episode?.parts[1]).toMatchObject({ motion: 'pan', seconds: 87 });
    expect(compact.scriptRevision).toEqual(changed.scriptRevision);
    expect(scriptProposal(compact, 2, 1)).toBeNull();
    expect(scriptProposal(changed, 2, 1)?.draft.narration).toBe('Private script');
    expect(forProjectShelf(preview)).toBe(preview);
  });

  it('keeps revised words out of receipt notes and scopes a retry to one part, pace and draft', () => {
    const draft = { index: 1, pace: 'natural', narration: '  The tide is turning.  ' } as const;
    const before = JSON.stringify(order);
    const payload = scriptProposal(order, 2, 1, draft)!.payload!;
    expect(payload).toEqual({ version: 2, notes: 'Part 2 only · Narration · Natural pace',
      scriptRevision: { ...draft, narration: 'The tide is turning.' } });
    expect(payload.notes).not.toMatch(/Sunrise|Private|tide/);
    const requestId = feedbackIds();
    const first = requestId(payload);
    expect(requestId(scriptProposal(order, 2, 1, payload.scriptRevision)!.payload!)).toBe(first);
    expect(requestId(scriptProposal(order, 2, 1, { ...draft, pace: 'relaxed' })!.payload!)).not.toBe(first);
    expect(scriptProposal(order, 2, 0, draft)).toBeNull();
    expect(scriptProposal(order, 1, 1, draft)).toBeNull();
    expect(scriptProposal(order, 2, 1)!.payload).toBeNull();
    const revisedPace = scriptProposal(order, 2, 1, { ...draft, pace: 'energetic', narration: 'Private script' });
    expect(revisedPace?.payload?.scriptRevision.pace).toBe('energetic');
    expect(JSON.stringify(order)).toBe(before);
  });

  it('checks empty, unsupported, excessive and unchanged text and enforces the exact speaking time', () => {
    const rewrite = (narration: string) => scriptProposal(order, 2, 0, { index: 0, pace: 'natural', narration })!;
    for (const text of ['', '   ', ' ... ', 'Bad\x00text', 'a'.repeat(120_000)]) expect(rewrite(text).payload).toBeNull();
    expect(rewrite('a'.repeat(120_000)).check.issue).toContain('Shorten this part');
    expect(rewrite('go '.repeat(78)).check.issue).toMatch(/1s over/);
    expect(rewrite('go '.repeat(78)).payload).toBeNull();
    expect(rewrite('go '.repeat(77)).check.stats).toMatchObject({ readSeconds: 33, words: 77 });
    expect(rewrite('go '.repeat(77)).payload).not.toBeNull();
    expect(scriptProposal(order, 2, 1, { index: 1, pace: 'natural', narration: '  Private script ' })!.payload).toBeNull();
  });

  it('previews only this part’s timed cues and accurately describes caption consent and device audio', () => {
    const draft = { index: 1, pace: 'relaxed', narration: 'Dark clouds. A flicker of light.' } as const;
    const proposal = scriptProposal(order, 2, 1, draft)!;
    const { board: full, kit, check } = proposal;
    const cues = draftCues(full, draft, 33);
    expect(cues[0]?.at).toBe(33);
    expect(cues.length).toBeGreaterThan(1);
    const html = (deliveryCaptions: boolean) => renderToStaticMarkup(createElement(NarrationFields, {
      board: { ...full, episode: { ...episode, deliveryCaptions } }, kit, check, draft, start: 33,
      player: props.player, change: () => {},
    }));
    for (const label of ['0:33', 'Revised narration', 'Reading pace', 'Estimated opening cues', 'Listen on this device',
      'contains no spoken narration', 'Caption delivery stays off']) expect(html(false)).toContain(label);
    expect(html(true)).toContain('includes estimated captions');
    expect(html(false)).not.toMatch(/Private script|Private topic|Moonrise|Sunrise/);
  });

  it('requires a current rehearsal episode, a matching timeline and revision allowance', () => {
    const form = (value: BillingOrder) => renderToStaticMarkup(createElement(SceneChanges, { ...props, order: value }));
    expect(form(order)).toContain('Change one part');
    expect(form(order)).toContain('Mark current time');
    expect(form(order)).not.toContain('Send camera change');
    const invalid: Partial<BillingOrder>[] = [
      { kind: 'SAMPLE' }, { production: building.production }, { status: 'DELIVERED' }, { previewUrl: null },
      { previewVersion: 3 }, { previewUrl: '/api/billing/orders/other/preview/2/master' }, { previewJoins: [] }, { previewJoins: [{ ...order.previewJoins![0]!, cutMs: 32500 }] },
      { targetSeconds: 119 }, { revisionsUsed: 2 }, { revisionsUsed: 0 },
      { production: { ...order.production!, state: 'QUEUED' } }, { production: { ...order.production!, version: 1 } },
      { creative: { ...preview.creative!, board: { ...board, episode: episodeFromBrief('', 2, 'single') } }, previewJoins: [] },
    ];
    for (const patch of invalid) {
      const other = { ...order, ...patch };
      expect(form(other)).not.toContain('Change one part');
      expect(cameraFeedback(other, 2, requested)).toBeNull();
      expect(scriptProposal(other, 2, 0)).toBeNull();
    }
  });

  it('shows the scoped order terms, time range and a guard against losing unsent notes', () => {
    const html = renderToStaticMarkup(createElement(CameraChange, { ...props, hasNotes: true, requestId: feedbackIds() }));
    for (const label of ['Part to revise', 'New artwork style', 'Cut paper', 'Monochrome', 'Edit narration', 'New framing', 'New movement', 'Jump to part 1 at 0:00', '0:00–0:33',
      '1 other part stays unchanged.', 'one included revision', 'US$75.00 reservation stays unchanged', 'Discard my unsent notes']) {
      expect(html).toContain(label);
    }
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Send camera change/);
    expect(html).not.toContain('Private');
  });

  it('uses the exact cut, omits all creative text and prevents no-op and out-of-range changes', () => {
    expect(reviewParts(order, 2)[1]).toMatchObject({ start: 33, end: 120 });
    expect(cameraFeedback(order, 2, requested)).toEqual({
      version: 2, notes: 'Part 2 only · Close-up · Slow push in', partRevision: requested,
    });
    expect(cameraFeedback(order, 2, { index: 2, shot: 'detail', motion: 'pan' })).toBeNull();
    expect(cameraFeedback(order, 2, { index: 1, shot: 'wide', motion: 'pan' })).toBeNull();
    expect(cameraFeedback(order, 2, { index: 0, shot: 'wide', motion: 'still' })).not.toBeNull();
  });

  it('keeps retries stable but changes the key for different settings, notes or scope', () => {
    const key = feedbackIds();
    const payload = cameraFeedback(order, 2, requested)!;
    const first = key(payload);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(key({ ...payload })).toBe(first);
    const second = key({ ...payload, partRevision: { ...requested, motion: 'pan' } });
    const general = key({ version: 2, notes: payload.notes });
    expect(new Set([first, second, general, key({ version: 2, notes: 'Change pacing.' })]).size).toBe(4);
  });

  it('offers a targeted jump only on the revised preview, with the retained part count', () => {
    const latest = (patch: Partial<BillingOrder>) => renderToStaticMarkup(createElement(LatestFeedback, {
      order: { ...order, partRevision: requested, ...patch }, player: { current: null }, buyer: true,
    }));
    const html = latest({});
    expect(html).toContain('Jump to part 2 in preview v2');
    expect(html).toContain('Part 2 updated in v2. 1 other part kept.');
    const script = latest({ partRevision: undefined, scriptRevision: { index: 1, pace: 'energetic' } });
    expect(script).toContain('Jump to part 2 in preview v2');
    expect(script).toContain('estimated cues and test tones');
    expect(script).not.toContain('Private script');
    expect(html).not.toContain('Private');
    expect(latest({ status: 'REVISION_REQUESTED', previewUrl: null, previewJoins: undefined })).not.toContain('Jump to');
    expect(latest({ status: 'DELIVERED', approvedVersion: 2, previewUrl: null, previewJoins: undefined })).toContain('Part 2 updated in v2');
    expect(latest({ previewJoins: undefined })).not.toContain('Jump to');
  });
});

describe('timecoded revision requests', () => {
  it('limits selective revision controls to native three-scene samples', () => {
    const changes = (order: BillingOrder) => renderToStaticMarkup(createElement(SceneChanges, {
      order, version: 2, player: { current: null }, submit: () => {}, back: () => {},
    }));
    const sample: BillingOrder = { ...preview, kind: 'SAMPLE', targetSeconds: 30,
      production: { ...building.production!, state: 'REVIEW' } };
    const html = changes(sample);
    expect(html).toContain('A summary alone revises all three scenes');
    expect(html).toContain('0:20');
    expect(changes({ ...sample, production: { ...sample.production!, mode: 'rehearsal' } })).not.toContain('Sample scenes');
    expect(changes({ ...preview, production: sample.production })).toContain('regenerates the full episode');
    expect(changes(preview)).not.toContain('regenerates');
  });
  it('captures the playhead at a whole second, allowing the first but excluding the end of a video', () => {
    expect(markScene(0, 30, [])).toEqual({ second: 0 });
    expect(markScene(29.99, 30, [])).toEqual({ second: 29 });
    for (const second of [-1, NaN, 30, Infinity]) expect(markScene(second, 30, [])).toHaveProperty('error');
    expect(sceneTime(3601)).toBe('60:01');
  });
  it('prevents duplicate moments and a thirteenth note', () => {
    const edits = Array.from({ length: 12 }, (_, second) => ({ second, note: 'Focus' }));
    expect(markScene(4.5, 30, edits.slice(0, 8))).toHaveProperty('error');
    expect(markScene(15, 30, edits)).toHaveProperty('error');
  });
  it('sends one revision against the exact preview and omits empty arrays for general feedback', () => {
    expect(revisionPayload(2, ' Shorten ', [])).toEqual({ data: { version: 2, notes: 'Shorten' } });
    expect(revisionPayload(2, ' ', [])).toHaveProperty('error');
    expect(revisionPayload(2, 'Revise', [{ second: 0, note: ' ' }])).toHaveProperty('error');
    expect(revisionPayload(2, 'Revise', [{ second: 1, note: ' Faster ' }])).toEqual({
      data: { version: 2, notes: 'Revise', sceneEdits: [{ second: 1, note: 'Faster' }] },
    });
  });
});
