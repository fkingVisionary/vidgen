import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AUTONOMY_LEVELS, JUDGE_GATES, PROGRESS_GATE_OF_STATUS, PROGRESS_HUMAN_GATES, PROGRESS_UNITS, PROGRESS_UNIT_DEFINITIONS, classifyEscalation, progressLevel } from '@docengine/core';
import { GATE_OF_STATUS, HUMAN_GATES, effectiveLevel } from '../autopilot.ts';
import { SEND_BACK_LIMITS } from '../budget.ts';
import { PROGRESS_CYCLE_GATE } from './loader.ts';

/**
 * The progress model (packages/core/src/production-progress.ts) keeps its own copy of the Autopilot's gate tables, so
 * that core stays free of this module. This test is the tie: it fails the day the two differ, in either direction.
 */
describe('the progress model reads the gates as the Autopilot decides them', () => {
  it('has the same gate for every status', () => {
    expect(PROGRESS_GATE_OF_STATUS).toEqual(GATE_OF_STATUS);
    expect(Object.keys(PROGRESS_GATE_OF_STATUS)).toEqual(Object.keys(GATE_OF_STATUS));
  });

  it('has the same gates a person decides at L1', () => {
    expect([...PROGRESS_HUMAN_GATES]).toEqual([...HUMAN_GATES]);
  });

  it('gives every autonomy level the same behaviour', () => {
    for (const level of AUTONOMY_LEVELS) expect(progressLevel(level), level).toBe(effectiveLevel(level));
  });

  it('has a unit of Judge work for every gate the Autopilot decides, and for the finished render', () => {
    const judged = PROGRESS_UNITS.map((u) => PROGRESS_UNIT_DEFINITIONS[u]).filter((d) => d.kind === 'GATE').map((d) => d.gate);
    expect(new Set(judged)).toEqual(new Set([...Object.values(GATE_OF_STATUS), 'ANIMATION']));
    for (const gate of judged) expect(JUDGE_GATES).toContain(gate);
    // Every gate a film passes has a send-back limit the model can show rework for, but the finished render: it is never
    // sent back for a new render (the channel owner's decision), so its limit is 0.
    for (const gate of judged.filter((g) => g !== 'ANIMATION')) expect(SEND_BACK_LIMITS[gate as keyof typeof SEND_BACK_LIMITS], gate).toBeGreaterThan(0);
    expect(SEND_BACK_LIMITS.ANIMATION).toBe(0);
  });

  it('counts send-backs since the same approval as the Autopilot does (its table is not exported: its source is read)', () => {
    const source = readFileSync(fileURLToPath(new URL('../autopilot.ts', import.meta.url)), 'utf8');
    const table = /const CYCLE_GATE[^=]*=\s*\{([^}]*)\}/.exec(source)?.[1];
    expect(table, 'the CYCLE_GATE table in autopilot.ts').toBeTruthy();
    const theirs = Object.fromEntries([...table!.matchAll(/([A-Z_]+):\s*'([A-Z_]+)'/g)].map((m) => [m[1]!, m[2]!]));
    expect(PROGRESS_CYCLE_GATE).toEqual(theirs);
    expect(Object.keys(theirs).sort()).toEqual([...JUDGE_GATES].sort());
  });

  it('knows every key the Autopilot escalates with (an event without a code is read by its key)', () => {
    const source = readFileSync(fileURLToPath(new URL('../autopilot.ts', import.meta.url)), 'utf8');
    const prefixes = new Set<string>();
    for (const line of source.split('\n')) {
      if (!line.includes('escalate(')) continue;
      for (const m of line.matchAll(/[`']([a-z][a-z-]*):\$\{/g)) prefixes.add(m[1]!);
    }
    // The Autopilot escalates with at least these today; a new one must be placed in core's KEY_PREFIXES.
    expect(prefixes.size).toBeGreaterThanOrEqual(13);
    for (const prefix of prefixes) expect(classifyEscalation({ key: `${prefix}:anything` }), `the key prefix "${prefix}:"`).not.toBe('other');
  });
});
