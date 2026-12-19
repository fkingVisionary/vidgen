import { simulationLimits, studioScenario, type SimulationField } from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole } from './studio-account.tsx';
import { readScenario, StudioSimulation } from './studio-simulation.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

const raw = Object.fromEntries(Object.entries(simulationLimits).map(([key]) => [
  key, String(studioScenario[key as SimulationField] / (key.endsWith('Cents') || key === 'feeBps' ? 100 : 1)),
])) as Record<SimulationField, string>;

function render(role: StudioRole, kind: 'customer' | 'owner' = 'customer', billing: 'off' | 'stripe_test' = 'stripe_test') {
  vi.mocked(useStudioSession).mockReturnValue({
    mode: 'accounts', workspace: { id: 'studio', name: 'Example studio', kind, billing },
    user: { id: 'test-owner', name: 'Test', email: 'owner@example.test', role },
    logout: () => {},
  });
  return renderToStaticMarkup(createElement(StudioSimulation));
}

describe('business simulator', () => {
  it('keeps all controls and business figures confined to a customer studio owner', () => {
    for (const role of ['PRODUCER', 'REVIEWER', 'CLIENT'] as const) expect(render(role)).toBe('');
    expect(render('OWNER', 'owner')).toBe('');
    expect(render('OWNER', 'customer', 'off')).toBe('');
    const html = render('OWNER');
    for (const label of ['Business simulator', 'Fictional data', 'Cash required', 'Opening subscribers',
      'Provider outage', 'Revision spend included', 'Subscriber changes', 'Workers for own channels',
      'Break-even subscribers', 'US$1,617.30', 'US$2,372.70', '10 of 10', 'Cash flow day']) expect(html).toContain(label);
    expect(html.match(/inputMode=/gi)).toHaveLength(Object.keys(simulationLimits).length);
    expect(html).not.toMatch(/owner@example.test|test-owner|action=|href=|NaN|Infinity/);
  });

  it('converts dollar units and percentages without silently accepting fractional cents', () => {
    expect(readScenario(10, raw)).toEqual({ valid: true, model: studioScenario, errors: {} });
    expect(readScenario(100, { ...raw, monthlyPriceCents: '67.29', feeBps: '2.65', feeCents: '.23' })).toMatchObject({
      valid: true, model: { customers: 100, monthlyPriceCents: 6729, feeBps: 265, feeCents: 23 },
    });
    for (const bad of ['1.002', '1e4', '0xAB', '100,000', 'NaN', '-1', '', '  ', '99999999']) {
      const parsed = readScenario(10, { ...raw, generationCents: bad });
      expect(parsed.valid).toBe(false);
      expect(parsed.errors.generationCents).toBeTruthy();
    }
  });

  it('explains cross-field limits and rejects fractional or missing counts', () => {
    const bad = readScenario(500, { ...raw, workers: '2', protectedWorkers: '3', videos: '2',
      monthlyPriceCents: '0.01', failurePercent: '0.3', newCustomers: '' });
    expect(bad.valid).toBe(false);
    expect(Object.keys(bad.errors).sort()).toEqual(['failurePercent', 'monthlyPriceCents', 'newCustomers', 'protectedWorkers']);
  });
});
