import {
  anthologyDemo, cutLedgerDemo, maxAnthologyBytes, maxCutInventoryBytes, pilotDefaults, runStudioPilot,
} from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole, type StudioSessionView } from './studio-account.tsx';
import {
  checkDigest, exampleReadiness, importReadiness, pilotDraft, readPilot, readinessSummary, StudioReadiness,
} from './studio-readiness.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

function render(role: StudioRole, billing: StudioSessionView['workspace']['billing'] = 'sandbox', kind: 'owner' | 'customer' = 'customer') {
  vi.mocked(useStudioSession).mockReturnValue({
    mode: 'accounts', workspace: { id: 'studio', name: 'Studio', kind, billing },
    user: { id: 'owner-id', name: 'Test', email: 'owner@example.test', role }, logout: () => {},
  });
  return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(StudioReadiness)));
}

function files() {
  const { baseline, candidate } = anthologyDemo();
  const { inventory, ledger } = cutLedgerDemo(baseline, candidate);
  return { inventory, ledger, baseline, candidate };
}

function convert(data: ReturnType<typeof files>) {
  return Object.entries(data).map(([key, value]) => new File([JSON.stringify(value)], key + '.json'));
}

describe('owner production readiness', () => {
  it('limits access to the customer workspace owner with test billing and identifies the synthetic example', () => {
    for (const role of ['CLIENT', 'REVIEWER', 'PRODUCER'] as const) expect(render(role)).toBe('');
    expect(render('OWNER', 'off')).toBe('');
    expect(render('OWNER', 'sandbox', 'owner')).toBe('');
    for (const billing of ['sandbox', 'stripe_test'] as const) {
      const html = render('OWNER', billing);
      for (const label of ['Production readiness', 'Episode check', 'Customer rehearsal', 'Synthetic example',
        'Delivery SHA-256', 'Import evidence files', 'Original QA', 'Revision QA', 'Production history',
        'Episode timeline', 'Cold open', 'Introduction', 'Transition', 'Conclusion', 'The island', 'Authorised edit',
        'Start +15 s', 'Length +15 s', '30:15', 'Download summary', 'href="/command"', 'href="/economics"']) {
        expect(html).toContain(label);
      }
      expect(html).not.toMatch(/NaN|Infinity|owner@example|owner-id/);
    }
  });

  it('requires a fresh independent digest on every import, including a matching fixture', async () => {
    const bundle = files();
    const imported = await importReadiness(convert(bundle));
    expect(imported).toMatchObject({ example: false, digest: '', audit: { status: 'HOLD', contributionCents: null } });
    const checked = checkDigest(imported, bundle.candidate.media.sha256);
    expect(checked.audit).toMatchObject({ status: 'MATCH', eligible: false });
    expect(checked.comparison.changed).toEqual(['story-3']);
    expect(checked.comparison.shifted).toContain('story-4');
    for (const digest of [bundle.baseline.media.sha256, '', 'bad', 'b'.repeat(65)]) {
      expect(checkDigest(checked, digest).audit.status).toBe('HOLD');
    }
    expect(checked.audit.status).toBe('MATCH');
    expect((await importReadiness(convert(bundle))).audit.status).toBe('HOLD');
  });

  it('reads the revision scope exclusively from the inventory and holds missing expenses', async () => {
    const badScope = files();
    badScope.inventory.allowed = [];
    const unapproved = checkDigest(await importReadiness(convert(badScope)), badScope.candidate.media.sha256);
    expect(unapproved.comparison.unexpected).toEqual(['story-3']);
    expect(unapproved.audit.status).toBe('HOLD');
    const partial = files();
    partial.ledger.orders[0]!.charges.pop();
    const checked = checkDigest(await importReadiness(convert(partial)), partial.candidate.media.sha256);
    expect(checked.audit.status).toBe('HOLD');
    expect(checked.audit.matchedCalls).toBeLessThan(checked.audit.expectedCalls);
    expect(checked.audit.contributionCents).toBeNull();
  });

  it('rejects incomplete, duplicate, oversized or unrelated input before displaying any of it', async () => {
    const bundle = files();
    const list = convert(bundle);
    await expect(importReadiness(list.slice(1))).rejects.toThrow(/together/);
    await expect(importReadiness([list[1]!, ...list.slice(1)])).rejects.toThrow(/together/);
    const read = vi.fn();
    const empty = list.map(f => ({ name: f.name, size: 1, arrayBuffer: read }));
    for (const [name, limit] of [['candidate.json', maxAnthologyBytes], ['inventory.json', maxCutInventoryBytes]] as const) {
      await expect(importReadiness(empty.map(f => f.name === name ? { ...f, size: limit + 1 } : f))).rejects.toThrow(/MiB/);
    }
    expect(read).not.toHaveBeenCalled();
    await expect(importReadiness([new File([new Uint8Array([0xff])], 'inventory.json'), ...list.slice(1)])).rejects.toThrow(/UTF-8/);
    bundle.candidate.episodeId = 'another';
    await expect(importReadiness(convert(bundle))).rejects.toThrow(/same episode/);
  });

  it('round trips local limits, preserves zero spending and rejects fractional counts and ambiguous USD input', () => {
    const draft = pilotDraft(pilotDefaults);
    expect(readPilot(draft)).toMatchObject({ valid: true, settings: pilotDefaults });
    expect(readPilot({ ...draft, callCapCents: '0', orderCapCents: '0.09', revisionLimit: '0' }))
      .toMatchObject({ valid: true, settings: { callCapCents: 0, orderCapCents: 9, revisionLimit: 0 } });
    for (const value of ['0.009', '1e2', '-1', '', '99999999999999', 'NaN', '3,000']) {
      expect(readPilot({ ...draft, priceCents: value }).valid).toBe(false);
    }
    expect(readPilot({ ...draft, weeklyMinutes: '10081', revisionLimit: '2.1' }).errors)
      .toMatchObject({ weeklyMinutes: expect.any(String), revisionLimit: expect.any(String) });
  });

  it('exports a private aggregate with evidence and simulated scenarios clearly separated', () => {
    const evidence = exampleReadiness();
    const pilot = runStudioPilot();
    const result = readinessSummary(evidence, pilot);
    expect(result).toMatchObject({
      launch: 'HOLD', mediaVerified: false,
      episode: { source: 'demo', audit: 'MATCH', revision: 'PASS', changed: 1 },
      rehearsal: { source: 'demo', passed: pilot.passed, failed: pilot.failed },
    });
    expect(result.rehearsal.scenarios.length).toBe(pilot.scenarios.length);
    expect(JSON.stringify(result)).not.toMatch(/Harbour|island|Fern|coat|reviewer|sha256|customerId|receiptId|callId|account/i);
    expect(JSON.stringify(result)).not.toContain(evidence.digest);
  });
});
