import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { anthologyDemo, cutLedgerDemo, pilotDefaults } from '@docengine/core';
import { applySheet, emptyPlan, prepareSheet, runPilotCli } from './studio-pilot-cli.ts';

async function folder(work: (path: string) => Promise<void>) {
  const path = await mkdtemp(join(tmpdir(), 'offline-pilot-'));
  try { await work(path); } finally { await rm(path, { recursive: true, force: true }); }
}

describe('anthology pilot CLI', () => {
  it('requires local absolute paths and an unused destination', () => folder(async dir => {
    for (const bad of ['../movie.mp4', 'https://example.test', '-']) {
      await expect(runPilotCli(['template', bad])).rejects.toThrow(/absolute/);
    }
    const output = join(dir, 'assignment');
    await runPilotCli(['template', output]);
    const p = JSON.parse(await readFile(join(output, 'plan.json'), 'utf8'));
    expect(p).toMatchObject({ source: 'measured', media: null, reviewer: null, previousSha256: null });
    expect(p.segments[2].appearances[0].observed).toBeNull();
    await expect(runPilotCli(['template', output])).rejects.toThrow();
  }));
  it('does not disclose approved looks and binds each observation to the canonical plan and master', () => {
    const base = anthologyDemo().baseline;
    const plan = emptyPlan(base);
    const digest = base.media.sha256;
    const blank = prepareSheet(plan, digest);
    expect(JSON.stringify(blank)).not.toMatch(/expected|yellow coat|purple coat/);
    blank.reviewer = 'Observer';
    blank.segments[2]!.appearances[0]!.observed = 'a different look';
    const reversed = Object.fromEntries(Object.entries(plan).reverse());
    expect(prepareSheet(reversed, digest)).toMatchObject({ planSha256: blank.planSha256 });
    const result = applySheet(reversed, blank, digest);
    expect(result.segments[2]!.appearances[0]!.observed).toBe('a different look');
    expect(plan.segments[2]!.appearances[0]!.observed).toBeNull();
    expect(() => applySheet(plan, blank, 'b'.repeat(64))).toThrow();
    expect(() => applySheet({ ...plan, version: 'other' }, blank, digest)).toThrow();
    expect(() => prepareSheet(result, digest)).toThrow();
    expect(() => prepareSheet({ ...plan, media: base.media }, digest)).toThrow();
    blank.segments[2]!.appearances[0]!.atMs++;
    expect(() => applySheet(plan, blank, digest)).toThrow();
  });
  it('rejects links, oversized data, unknown options and malformed settings', () => folder(async dir => {
    const path = join(dir, 'settings.json');
    await writeFile(path, '{}');
    const link = join(dir, 'link');
    await symlink(path, link);
    await expect(runPilotCli(['rehearse', link])).rejects.toThrow();
    for (const contents of ['{', ' '.repeat(8193), '{"goLive":true}', 'null', '[]']) {
      await writeFile(path, contents);
      await expect(runPilotCli(['rehearse', path])).rejects.toThrow();
    }
    expect(await runPilotCli(['settings'])).toEqual(pilotDefaults);
    await writeFile(path, '{"orderCapCents":0}');
    expect(await runPilotCli(['rehearse', path])).toMatchObject({ accepted: 0, waitlisted: 50, eligible: false });
    await expect(runPilotCli(['publish', path])).rejects.toThrow();
  }));
  it('holds a substituted delivery and withholds contribution even if records agree', () => folder(async dir => {
    const { baseline, candidate } = anthologyDemo();
    const { inventory, ledger } = cutLedgerDemo(baseline, candidate);
    const paths: string[] = [];
    for (const [name, item] of Object.entries({ baseline, candidate, inventory, ledger })) {
      const path = join(dir, name + '.json');
      await writeFile(path, JSON.stringify(item));
      paths.push(path);
    }
    const wrong = join(dir, 'substituted.mp4');
    await writeFile(wrong, 'other');
    const result = await runPilotCli(['verify', ...paths, wrong, wrong]);
    expect(result).toMatchObject({ decision: 'HOLD', finalOk: false, originalOk: false,
      receipts: { status: 'HOLD', contributionCents: null } });
    expect(JSON.stringify(result)).not.toMatch(/purple coat|pilot-buyer|Scripted observations/);
  }));
});
