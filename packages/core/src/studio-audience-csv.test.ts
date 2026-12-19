import { describe, expect, it } from 'vitest';
import { audienceCsvHeader, audienceCsvTemplate, exportAudienceCsv, importAudienceCsv } from './studio-audience-csv.ts';
import { parseAudienceBook, type AudienceBook } from './studio-audience-data.ts';

const sha = 'a'.repeat(64);
function empty(): AudienceBook {
  function video(short: boolean) {
    const durationMs = short ? 30000 : 900000;
    return {
      id: short ? 'short-1' : 'upload-1', title: 'Private title', format: short ? 'short' : 'episode',
      parentId: short ? 'upload-1' : null, publishedAt: '2026-01-01T00:00:00Z', durationMs,
      masterSha256: short ? 'b'.repeat(64) : sha, costCents: null,
      features: {}, segments: [{ id: 'scene-1', title: 'Private scene', kind: 'scene', startMs: 0, durationMs }],
      snapshots: [],
    };
  }
  return parseAudienceBook({
    schema: 'studio.audience.v1', channelId: 'harbour', source: 'measured', asOf: '2026-02-01T00:00:00Z',
    videos: [video(false), video(true)], decisions: [],
  });
}

function row(values: Record<string, string> = {}) {
  const fields: Record<string, string> = {
    source: 'measured', channelId: 'harbour', videoId: 'upload-1', masterSha256: sha, ageHours: '24', ...values,
  };
  return audienceCsvHeader.split(',').map(name => fields[name] ?? '').join(',');
}
function csv(...rows: string[]) { return [audienceCsvHeader, ...rows].join('\r\n') + '\r\n'; }
const stats = row({ views: '123', impressions: '1000', ctrPercent: '4.07', subscribers: '-2' });
const point = row({ atSeconds: '1.025', retentionPercent: '104.51' });

describe('local channel CSV interchange', () => {
  it('uses a privacy-limited template and requires actual observations', () => {
    const text = audienceCsvTemplate(empty());
    expect(text.trim().split('\n')).toHaveLength(1 + 6 * 2);
    expect(text).not.toMatch(/Private|title|scene/);
    expect(text).toContain(row());
    expect(() => importAudienceCsv(empty(), text)).toThrow(/observation/);
    expect(importAudienceCsv(empty(), text.replace(row(), stats)).videos[0]!.snapshots).toHaveLength(1);
  });
  it('reconciles partial fields and points in any order, including exact duplicate rows', () => {
    const first = importAudienceCsv(empty(), csv(point, stats, point, stats));
    const populated = importAudienceCsv(first, csv(
      row({ atSeconds: '0', retentionPercent: '100' }), row({ watchSeconds: '7200' }), row({ ageHours: '1', views: '0' }),
    ));
    expect(first.videos[0]!.snapshots).toHaveLength(1);
    expect(first.videos[0]!.snapshots[0]!.watchSeconds).toBeNull();
    expect(populated.videos[0]!.snapshots).toMatchObject([
      { ageHours: 1, views: 0, watchSeconds: null, retention: [] },
      { ageHours: 24, views: 123, ctrBps: 407, subscribers: -2, watchSeconds: 7200,
        retention: [{ atMs: 0, depthBps: 10000 }, { atMs: 1025, depthBps: 10451 }] },
    ]);
    const exported = exportAudienceCsv(populated);
    expect(exported).not.toContain('Private');
    expect(importAudienceCsv(populated, exported)).toEqual(populated);
    expect(importAudienceCsv(empty(), exported)).toEqual(populated);
  });
  it('round trips engaged views and Short links without changing the episode', () => {
    const book = importAudienceCsv(empty(), csv(row({ videoId: 'short-1', masterSha256: 'b'.repeat(64),
      views: '1850', engagedViews: '500', watchSeconds: '12013', linkShown: '300', linkClicks: '12' })));
    expect(book.videos[0]!.snapshots).toEqual([]);
    expect(book.videos[1]!.snapshots[0]).toMatchObject({ engagedViews: 500, linkShown: 300, linkClicks: 12 });
    expect(importAudienceCsv(empty(), exportAudienceCsv(book))).toEqual(book);
  });
  it('reads fully quoted fields, UTF-8 BOM, LF and CRLF', () => {
    const input = '\uFEFF' + [audienceCsvHeader, stats].map(line =>
      line.split(',').map(value => '"' + value + '"').join(',')).join('\n');
    expect(importAudienceCsv(empty(), input)).toEqual(importAudienceCsv(empty(), csv(stats)));
  });
  it('holds future windows until the new as-of date reaches the required age', () => {
    const book = { ...empty(), asOf: '2026-01-01T02:00:00Z' };
    expect(() => importAudienceCsv(book, csv(stats))).toThrow(/later/);
    expect(() => importAudienceCsv(book, csv(stats), '2026-01-01T01:00:00Z')).toThrow();
    const updated = importAudienceCsv(book, csv(stats), '2026-01-02T10:00:00+10:00');
    expect(updated.videos[0]!.snapshots).toHaveLength(1);
  });
  it('rejects conflicts in an imported batch or prior measurements atomically', () => {
    const book = importAudienceCsv(empty(), csv(stats, point));
    const before = JSON.stringify(book);
    for (const bad of [row({ views: '124' }), row({ atSeconds: '1.025', retentionPercent: '100' }),
      row({ subscribers: '0' }), row({ ctrPercent: '4.70' })]) {
      expect(() => importAudienceCsv(book, csv(row({ ageHours: '1', views: '2' }), bad))).toThrow();
      expect(() => importAudienceCsv(empty(), csv(stats, point, bad))).toThrow();
    }
    expect(JSON.stringify(book)).toEqual(before);
  });
  it.each(['source', 'channelId', 'videoId', 'masterSha256', 'ageHours'])('validates %s without echoing identifiers', field => {
    const batch = csv(stats, row({ [field]: 'PRIVATE-IDENTIFIER', views: '123' }));
    expect(() => importAudienceCsv(empty(), batch)).toThrow(/row 3/);
    expect(() => importAudienceCsv(empty(), batch)).not.toThrow(/PRIVATE-IDENTIFIER/);
  });
  it('keeps measured zeros, full precision and replay peaks above 100 percent', () => {
    const book = importAudienceCsv(empty(), csv(
      row({ views: '1', impressions: '10', ctrPercent: '0.00', subscribers: '0' }),
      row({ atSeconds: '900.000', retentionPercent: '1000.00' }),
    ));
    expect(book.videos[0]!.snapshots[0]).toMatchObject({
      ctrBps: 0, subscribers: 0, retention: [{ atMs: 900000, depthBps: 100000 }],
    });
    expect(() => importAudienceCsv(book, csv(row({ ctrPercent: '1' })))).toThrow(/Conflicting/);
    expect(importAudienceCsv(empty(), exportAudienceCsv(book))).toEqual(book);
  });
  it('rejects records beyond the per-window point limit before mutating the book', () => {
    const all = Array.from({ length: 5001 }, (_, i) => row({ atSeconds: String(i / 1000), retentionPercent: '70' }));
    const book = empty();
    expect(() => importAudienceCsv(book, csv(stats, ...all))).toThrow(/Too many retention points/);
    expect(book.videos[0]!.snapshots).toEqual([]);
  });
  it('rejects malformed, unsupported and potentially executable cell inputs', () => {
    for (const bad of [
      csv(point), csv(row({ subscribers: '4' })), csv(stats + ','), csv(stats.slice(1)),
      csv(stats, '"bad'), csv(stats.replace('123', '"123"junk')), csv(stats.replace('123', '"1,23"')),
      csv(stats).replace('watchSeconds', 'watchMinutes'), csv(stats).replace('views,', 'source,'),
      csv(stats, row({ atSeconds: '999', retentionPercent: '0' })), csv(stats, row({ atSeconds: '1' })),
      csv(stats, row({ atSeconds: '1.0001', retentionPercent: '33' })), csv(row({ views: '100', atSeconds: '1', retentionPercent: '23' })),
      ...['=1+2', '1e4', '123.4', '-1', '1"2', '1\u0000', '1\n2', '1\t', '1 '.repeat(600)].map(views => csv(row({ views }))),
      csv(row({ views: '50', impressions: '250', ctrPercent: '3.456' })),
      csv(row({ views: '500', engagedViews: '200' })), csv(row({ views: '90071992547409930' })),
    ]) expect(() => importAudienceCsv(empty(), bad)).toThrow();
  });
});
