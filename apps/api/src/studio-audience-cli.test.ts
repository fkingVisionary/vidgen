import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { anthologyDemo, parseAudienceBook } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { runAudienceCli } from './studio-audience-cli.ts';

async function inFolder(work: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'audience-cli-'));
  try { await work(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
async function save(dir: string, name: string, value: unknown) {
  const path = join(dir, name);
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value), { flag: 'wx' });
  return path;
}
const init = () => runAudienceCli(['init', 'first-channel', '2026-12-02T10:00:00+10:00']);
const item = {
  id: 'one', format: 'episode', title: 'Private title', parentId: null, publishedAt: '2026-12-01T00:00:00Z',
  masterSha256: 'a'.repeat(64), durationMs: 1815000, costCents: 12345, features: { opening: 'Question' },
};
async function report(path: string) {
  const result = await runAudienceCli(['report', path, '168', 'episode']);
  if (typeof result !== 'object' || !('workbookSha256' in result)) throw new Error('Expected private report');
  return result;
}

describe('offline audience commands', () => {
  it('creates a channel, registers an upload and imports an exact-age template without editing the source', () => inFolder(async dir => {
    const blank = await init();
    expect(blank).toMatchObject({ source: 'measured', channelId: 'first-channel', videos: [], decisions: [] });
    const path = await save(dir, 'book.json', blank);
    const upload = await save(dir, 'upload.json', item);
    const registered = await runAudienceCli(['add', path, upload]);
    const book = await save(dir, 'registered.json', registered);
    const template = String(await runAudienceCli(['template', book]));
    const [header, , day] = template.trim().split('\n');
    const fields = day!.trim().split(',');
    expect(fields.slice(0, 5)).toEqual(['measured', 'first-channel', item.id, item.masterSha256, '24']);
    fields[5] = '245';
    const csv = await save(dir, 'day.csv', header!.trim() + '\n' + fields.join(','));
    const imported = parseAudienceBook(await runAudienceCli(['import', book, csv]));
    expect(imported.videos[0]!.snapshots).toMatchObject([{ ageHours: 24, views: 245 }]);
    const measured = await save(dir, 'observed.json', imported);
    const exported = await save(dir, 'all.csv', await runAudienceCli(['csv', measured]));
    expect(await runAudienceCli(['import', book, exported])).toEqual(imported);
    expect(await runAudienceCli(['import', measured, exported])).toEqual(imported);
    expect(await readFile(path, 'utf8')).toBe(JSON.stringify(blank));
    expect(await readFile(book, 'utf8')).toBe(JSON.stringify(registered));
    await expect(runAudienceCli(['add', book, upload])).rejects.toThrow();
    fields[4] = '72';
    const future = await save(dir, 'future.csv', header!.trim() + '\n' + fields.join(','));
    await expect(runAudienceCli(['import', measured, future])).rejects.toThrow();
    const updated = parseAudienceBook(await runAudienceCli(['import', measured, future, '2026-12-04T00:00:00Z']));
    expect(updated.videos[0]!.snapshots.map(s => s.ageHours)).toEqual([24, 72]);
  }));
  it('binds segments to the matching inspection and rejects an ambiguous timeline or embedded snapshots', () => inFolder(async dir => {
    const book = await save(dir, 'demo.json', { ...parseAudienceBook(await init()), source: 'demo' });
    const { candidate } = anthologyDemo();
    const cut = await save(dir, 'cut.json', candidate);
    const metadata = { ...item, masterSha256: candidate.media.sha256, durationMs: candidate.media.durationMs };
    const upload = await save(dir, 'upload.json', metadata);
    const registered = parseAudienceBook(await runAudienceCli(['add', book, upload, cut]));
    expect(registered.videos[0]!.segments.map(s => s.startMs)).toEqual(candidate.segments.map(s => s.startMs));
    expect(JSON.stringify(registered)).not.toMatch(/Scripted observations|yellow coat/);
    const wrong = await save(dir, 'other.json', item);
    const duplicate = await save(dir, 'segments.json', { ...metadata, segments: [] });
    const snapshots = await save(dir, 'snapshots.json', { ...metadata, snapshots: [] });
    for (const entry of [wrong, duplicate, snapshots]) {
      await expect(runAudienceCli(['add', book, entry, cut])).rejects.toThrow();
    }
  }));
  it('keeps private reports separate from aggregate summaries and briefs', () => inFolder(async dir => {
    const book = await save(dir, 'sample.json', await runAudienceCli(['demo']));
    const full = await report(book);
    expect(full.workbookSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(full.uploads.length).toBeGreaterThan(0);
    expect(full.uploads[0]!.retention.segments.length).toBeGreaterThan(0);
    const summary = await runAudienceCli(['summary', book, '168', 'episode']);
    expect(summary).toMatchObject({ schema: 'studio.audience.summary.v1', metrics: full.metrics, source: 'demo' });
    const text = JSON.stringify(summary);
    for (const hidden of [full.workbookSha256, full.channelId, full.uploads[0]!.title]) expect(text).not.toContain(hidden);
    expect(await runAudienceCli(['report', book, '168', 'short'])).toMatchObject({ format: 'short' });
    expect(await runAudienceCli(['brief', book, '168', 'episode'])).toMatchObject({ advisoryOnly: true, tests: [] });
    await expect(runAudienceCli(['report', book, '169', 'episode'])).rejects.toThrow();
    await expect(runAudienceCli(['report', book, '168', 'all'])).rejects.toThrow();
  }));
  it('requires the exact proposal and current workbook fingerprint to add and undo a local test', () => inFolder(async dir => {
    const demo = await runAudienceCli(['demo']);
    const book = await save(dir, 'sample.json', demo);
    const full = await report(book);
    const proposal = full.comparisons.find(c => c.proposal.status === 'TEST')?.proposal;
    if (!proposal) throw new Error('Expected a supported comparison');
    const decision = { workbookSha256: full.workbookSha256, proposal, action: 'test', reason: 'Private experiment notes' };
    const altered = await save(dir, 'changed.json', { ...decision, proposal: { ...proposal, deltaBps: 99999 } });
    await expect(runAudienceCli(['decide', book, altered])).rejects.toThrow(/current proposal/);
    const wrong = await save(dir, 'wrong.json', { ...decision, workbookSha256: 'b'.repeat(64) });
    await expect(runAudienceCli(['decide', book, wrong])).rejects.toThrow(/latest workbook/);
    const path = await save(dir, 'decision.json', decision);
    const recorded = await runAudienceCli(['decide', book, path]);
    const result = await save(dir, 'recorded.json', recorded);
    expect(await runAudienceCli(['brief', result, '168', 'episode'])).toMatchObject({
      advisoryOnly: true, version: 1, tests: [{ reason: decision.reason, feature: proposal.feature }],
    });
    expect(JSON.stringify(await runAudienceCli(['summary', result, '168', 'episode']))).not.toContain(decision.reason);
    await expect(runAudienceCli(['decide', result, path])).rejects.toThrow(/latest workbook/);
    const current = await report(result);
    expect(current.workbookSha256).not.toBe(full.workbookSha256);
    const undo = await save(dir, 'undo.json', { ...decision, workbookSha256: current.workbookSha256, action: 'undo' });
    const history = await save(dir, 'history.json', await runAudienceCli(['decide', result, undo]));
    expect(await runAudienceCli(['brief', history, '168', 'episode'])).toMatchObject({ version: 2, tests: [] });
    expect(await readFile(book, 'utf8')).toBe(JSON.stringify(demo));
  }));
  it('refuses relative paths, URLs, directories, symlinks and malformed local data', () => inFolder(async dir => {
    const book = await save(dir, 'book.json', await init());
    const link = join(dir, 'link.json');
    await symlink(book, link);
    for (const bad of ['book.json', 'https://example.invalid/book.json', dir, link]) {
      await expect(runAudienceCli(['template', bad])).rejects.toThrow();
      await expect(runAudienceCli(['add', book, bad])).rejects.toThrow();
      await expect(runAudienceCli(['import', book, bad])).rejects.toThrow();
      await expect(runAudienceCli(['decide', book, bad])).rejects.toThrow();
    }
    const malformed = await save(dir, 'bad.json', '{');
    await expect(runAudienceCli(['add', book, malformed])).rejects.toThrow(/valid JSON/);
    await expect(runAudienceCli(['publish', book])).rejects.toThrow();
  }));
});
