import {
  analyseAudience, audienceCsvTemplate, audienceDemo, audienceSummary, audienceTemplate, exportAudienceCsv,
  maxAudienceBytes, maxAudienceCsvBytes, type AudienceBook, type AudienceFormat,
} from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { useStudioSession, type StudioRole, type StudioSessionView } from './studio-account.tsx';
import {
  audienceAdded, audienceFile, audienceInitial, audienceTrace, AudienceOverview, AudienceRetention, StudioAudience,
} from './studio-audience.tsx';

vi.mock('./studio-account.tsx', () => ({ useStudioSession: vi.fn() }));

function render(role: StudioRole, kind: StudioSessionView['workspace']['kind'] = 'owner',
  mode: StudioSessionView['mode'] = 'accounts') {
  vi.mocked(useStudioSession).mockReturnValue({
    mode, workspace: { id: 'studio', name: 'Studio', kind, billing: 'off' },
    user: { id: 'owner-id', name: 'Test', email: 'owner@example.test', role }, logout: () => {},
  });
  return renderToStaticMarkup(createElement(MemoryRouter, {}, createElement(StudioAudience)));
}

function overview(book: AudienceBook, format: AudienceFormat, age: 1 | 168 = 168) {
  const report = analyseAudience(book, age, format);
  return renderToStaticMarkup(createElement(AudienceOverview, {
    book, report, inspect: () => { throw new Error('No action without a click.'); },
  }));
}

describe('audience dashboard', () => {
  it('allows only signed-in owners across both workspace types, independent of test billing', () => {
    for (const role of ['PRODUCER', 'CLIENT', 'REVIEWER'] as const) expect(render(role)).toBe('');
    expect(render('OWNER', 'owner', 'legacy')).toBe('');
    for (const kind of ['owner', 'customer'] as const) {
      const html = render('OWNER', kind);
      for (const copy of ['Audience insights', 'Synthetic example', 'Download summary', 'Download workbook',
        'CSV template', 'Import CSV', 'Import workbook', 'Snapshot age', 'Shorts', 'Retention', 'Learning',
        'First 7 days', 'Compare uploads', 'Snapshot reminders', 'View retention', 'Impression CTR']) {
        expect(html).toContain(copy);
      }
      expect(html).not.toMatch(/owner@example|owner-id|NaN|Infinity|Shorts to episodes/);
    }
  });
  it('keeps click attribution on Shorts and shows coverage on the relevant age only', () => {
    const book = audienceDemo();
    const short = overview(book, 'short');
    expect(short).toContain('Shorts to episodes');
    expect(short).toContain('Engaged views');
    expect(short).toContain('Links shown');
    expect(short).not.toContain('Impression CTR');
    const ep = overview(book, 'episode');
    expect(ep).not.toContain('Linked episode');
    expect(ep).toContain('1 due · 1 upcoming');
    expect(overview(book, 'episode', 1)).toContain('First 1 hour');
    const empty = overview(audienceTemplate(), 'episode');
    expect(empty).toContain('No observations');
    expect(empty).not.toMatch(/NaN|Infinity|0 views|Compare uploads/);
  });
  it('selects an available age and format for partial and Shorts-only workbooks', () => {
    const book = audienceDemo();
    expect(audienceInitial(book)).toEqual({ format: 'episode', age: 168 });
    book.videos = book.videos.filter(v => v.format === 'short').map(v =>
      ({ ...v, parentId: null, snapshots: v.snapshots.filter(s => s.ageHours === 24) }));
    expect(audienceInitial(book)).toEqual({ format: 'short', age: 24 });
    const empty = { ...book, videos: [] };
    const short = book.videos[0]!;
    const registered = { ...book, videos: [{ ...short, snapshots: [] }] };
    expect(audienceAdded(empty, registered)).toEqual({ id: short.id, format: 'short', age: undefined });
    expect(audienceAdded(registered, { ...book, videos: [short] })).toEqual({ id: short.id, format: 'short', age: 24 });
    expect(audienceInitial(audienceTemplate())).toEqual({ format: 'episode', age: 168 });
  });
  it('maps a sampled dip or replay to the timeline while avoiding a chart with no samples', () => {
    const row = analyseAudience(audienceDemo(), 168, 'episode').rows[0]!;
    const render = () => renderToStaticMarkup(createElement(AudienceRetention, { row }));
    const html = render();
    for (const copy of ['Playback position', 'Playback timeline', 'Moments to review', 'The island',
      'Transition', 'At 30 seconds', 'Dip', 'Spike', 'Curve coverage']) expect(html).toContain(copy);
    expect(html).not.toMatch(/NaN|Infinity/);
    row.snapshot.retention = [];
    expect(render()).toContain('no retention samples');
    expect(render()).not.toContain('<svg');
  });
  it('breaks line and area paths at unsupported spans without clipping repeat plays', () => {
    const trace = audienceTrace([
      { atMs: 1000, depthBps: 12_100 }, { atMs: 2000, depthBps: 8000 },
      { atMs: 9000, depthBps: 5000 }, { atMs: 10_000, depthBps: 0 },
    ], 10_000, 1000);
    expect(trace.ceiling).toBeGreaterThanOrEqual(12_100);
    expect(trace.line.match(/M/g)).toHaveLength(2);
    expect(trace.fill.match(/Z/g)).toHaveLength(2);
    expect(trace.line).toContain('M100.000');
    expect(trace.line).toContain('M900.000');
    expect(trace.line).toContain('1000.000 200.000');
  });
  it('round trips an imported workbook and merges a CSV without changing the original', async () => {
    const book = audienceDemo();
    const imported = await audienceFile(new File([JSON.stringify(book)], 'audience.json'));
    const csv = exportAudienceCsv(imported);
    const fresh = { ...imported, videos: imported.videos.map(v => ({ ...v, snapshots: [] })) };
    const merged = await audienceFile(new File([csv], 'observations.csv'), fresh, fresh.asOf);
    expect(audienceSummary(merged, 168, 'episode')).toEqual(audienceSummary(book, 168, 'episode'));
    expect(fresh.videos.every(v => !v.snapshots.length)).toBe(true);
    await expect(audienceFile(new File([audienceCsvTemplate(book)], 'template.csv'), book)).rejects.toThrow();
    await expect(audienceFile(new File([csv], 'data.csv'), book, '2020-01-01T00:00:00Z')).rejects.toThrow();
  });
  it('rejects a malformed file, invalid encoding or a workbook beyond the byte limit', async () => {
    const read = vi.fn();
    for (const size of [0, maxAudienceBytes + 1]) {
      await expect(audienceFile({ size, arrayBuffer: read })).rejects.toThrow(/MiB/);
    }
    await expect(audienceFile({ size: maxAudienceCsvBytes + 1, arrayBuffer: read }, audienceDemo())).rejects.toThrow(/MiB/);
    expect(read).not.toHaveBeenCalled();
    await expect(audienceFile(new File([new Uint8Array([0xff])], 'audience.json'))).rejects.toThrow(/UTF-8/);
    await expect(audienceFile(new File(['{"access_token":"secret"}'], 'unknown.json'))).rejects.toThrow(/workbook/);
  });
});
