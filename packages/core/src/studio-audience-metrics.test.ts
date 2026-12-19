import { describe, expect, it } from 'vitest';
import { audienceAges, type AudienceBook, type AudienceSnapshot, type AudienceVideo } from './studio-audience-data.ts';
import { analyseAudience, audienceMetrics } from './studio-audience-metrics.ts';

function video(id: string, snapshot: Partial<AudienceSnapshot> = {}, fields: Partial<AudienceVideo> = {}): AudienceVideo {
  const durationMs = fields.durationMs ?? 100_000;
  return {
    id, title: 'Private ' + id, format: 'episode', publishedAt: '2026-01-01T00:00:00Z', durationMs,
    parentId: null, features: {}, masterSha256: id.charCodeAt(0).toString(16).repeat(32), costCents: 500,
    segments: [{ id: 'opening', title: 'Opening', kind: 'scene', startMs: 0, durationMs }],
    snapshots: [{
      ageHours: 24, views: 100, watchSeconds: 5000, impressions: 1000, ctrBps: 1100, subscribers: 2,
      linkShown: null, linkClicks: null, retention: [], ...snapshot,
    }], ...fields,
  };
}
function short(id: string, snapshot: Partial<AudienceSnapshot> = {}): AudienceVideo {
  return video(id, {
    watchSeconds: 1200, engagedViews: 20, impressions: null, ctrBps: null,
    linkShown: 10, linkClicks: 3, ...snapshot,
  }, { format: 'short', durationMs: 30_000, parentId: 'episode' });
}
function book(...videos: AudienceVideo[]): AudienceBook {
  return { schema: 'studio.audience.v1', source: 'demo', channelId: 'channel', asOf: '2026-02-01T00:00:00Z', videos, decisions: [] };
}

describe('fixed-age upload analysis', () => {
  it('weights impression click-through and normalises watch time before averaging different runtimes', () => {
    const data = book(
      video('a'),
      video('b', { views: 300, impressions: 9000, ctrBps: 300, watchSeconds: 22500, subscribers: -5 },
        { durationMs: 300_000, costCents: 2250 }),
      short('c'),
    );
    const before = JSON.stringify(data);
    const { rows, metrics, warnings } = analyseAudience(data, 24, 'episode');
    expect(metrics).toMatchObject({
      uploads: 2, views: 400, watchHours: 27500 / 3600, averageViewSeconds: 68.75,
      averageViewedBps: 3125, subscribers: -3, subscribersPerThousand: -7.5, impressions: 10000, ctrBps: 380,
      spendCents: 2750, costPerWatchHourCents: 360, linkedCtrBps: null, engagedViews: null,
    });
    expect(warnings).toEqual([]);
    expect(rows.map(r => r.video.id)).toEqual(['b', 'a']);
    expect(JSON.stringify(metrics)).not.toContain('Private');
    expect(JSON.stringify(data)).toBe(before);
  });

  it('keeps a matching support set per metric and counts a paid zero-watch upload', () => {
    const { metrics, warnings } = analyseAudience(book(
      video('a', { views: 0, subscribers: 0, watchSeconds: 0, ctrBps: 0, impressions: 2000 }),
      video('b', { views: 300, subscribers: null, watchSeconds: null, ctrBps: null, impressions: 9000 }, { costCents: 800 }),
      video('c', { watchSeconds: 3600, ctrBps: 300 }),
      video('d', { subscribers: 0, watchSeconds: 3600, impressions: null, ctrBps: null }, { costCents: null }),
    ), 24, 'episode');
    expect(metrics).toMatchObject({
      uploads: 4, views: 500, watchHours: 2, averageViewSeconds: 36, averageViewedBps: 3600,
      impressions: 12000, ctrBps: 100, subscribers: 2, subscribersPerThousand: 10,
      spendCents: 1800, costPerWatchHourCents: 1000,
      coverage: { average: 2, watch: 3, cost: 2, subscribers: 3, ctr: 2, spend: 3 },
    });
    expect(warnings.join(' ')).toContain('2 of 4');
  });

  it('uses engaged plays for Shorts duration, supports replays, and attributes only explicit link observations', () => {
    const a = short('a');
    const b = short('b', { watchSeconds: 600, engagedViews: 40, linkShown: 90, linkClicks: 1 });
    const c = short('c', { watchSeconds: 60, engagedViews: null, linkShown: null, linkClicks: null });
    const { metrics } = analyseAudience(book(a, b, c, video('episode')), 24, 'short');
    expect(metrics).toMatchObject({
      views: 300, engagedViews: 60, watchHours: 1860 / 3600, averageViewSeconds: 30, averageViewedBps: 10000,
      linkedClicks: 4, linkShown: 100, linkedCtrBps: 400, ctrBps: null, subscribersPerThousand: 20,
      coverage: { average: 2, engaged: 2, links: 2, watch: 3 },
    });
    expect(audienceMetrics(a, a.snapshots[0]!)).toMatchObject({ averageViewSeconds: 60, averageViewedBps: 20000 });
    expect(audienceMetrics(c, c.snapshots[0]!)).toMatchObject({
      averageViewSeconds: null, averageViewedBps: null, linkedClicks: null, linkedCtrBps: null,
    });
  });

  it('leaves rates unknown on empty denominators and preserves measured zeros', () => {
    const none = short('a', { views: 0, engagedViews: 0, watchSeconds: 0, linkClicks: 0, linkShown: 0, subscribers: 0 });
    expect(audienceMetrics(none, none.snapshots[0]!)).toMatchObject({
      views: 0, engagedViews: 0, watchHours: 0, subscribers: 0, linkedClicks: 0,
      subscribersPerThousand: null, linkedCtrBps: null, averageViewSeconds: null, averageViewedBps: null,
      costPerWatchHourCents: null,
    });
    const empty = analyseAudience(book(none), 24, 'episode');
    expect(empty.metrics).toMatchObject({ uploads: 0, views: 0, spendCents: null, watchHours: null, subscribers: null });
    expect(empty.warnings.length).toBeGreaterThan(0);
  });

  it('freezes due dates at the export clock and never substitutes a cumulative checkpoint', () => {
    const a = video('a', { ageHours: 1 });
    a.snapshots.push({ ...a.snapshots[0]!, ageHours: 72, views: 10000 });
    const b = video('b', {}, { snapshots: [], publishedAt: '2026-01-31T00:00:00Z' });
    const c = video('c', {}, { snapshots: [], publishedAt: '2026-01-31T00:01:00Z' });
    const data = book(b, c, a);
    const report = analyseAudience(data, 24, 'episode');
    expect(report).toMatchObject({ rows: [], missing: 2, upcoming: 1 });
    expect(report.reminders.map(r => [r.videoId, r.status, r.dueAt])).toEqual([
      ['a', 'due', '2026-01-02T00:00:00.000Z'],
      ['b', 'due', '2026-02-01T00:00:00.000Z'],
      ['c', 'upcoming', '2026-02-01T00:01:00.000Z'],
    ]);
    expect(audienceAges.map(age => analyseAudience(data, age, 'episode').metrics.views))
      .toEqual([100, 0, 10000, 0, 0, 0]);
  });

  it('uses qualified same-format peers and flags only descriptive gaps', () => {
    const peers = ['a', 'b', 'c'].map(id => video(id));
    const low = video('d', { impressions: 400, ctrBps: 500 });
    const compare = (target: AudienceVideo, others = peers) => analyseAudience(book(target, ...others, short('x')), 24, 'episode')
      .rows.find(row => row.video.id === 'd')!;
    expect(compare(low).focus).toBe('Review packaging');
    expect(compare(low, peers.slice(0, 2)).focus).toBe('Collect data');
    expect(compare(video('d', { impressions: 400 })).focus).toBe('Check reach');
    expect(compare(video('d', { watchSeconds: 3900 })).focus).toBe('Review pacing');
    expect(compare(video('d', { impressions: 20, ctrBps: 0, views: 29, watchSeconds: 0 })).focus).toBe('Collect data');
    const clips = peers.map(p => short(p.id, { engagedViews: 60, watchSeconds: 1200 }));
    const report = analyseAudience(book(short('d', { engagedViews: 40, watchSeconds: 800 }), ...clips), 24, 'short');
    expect(report.rows.find(row => row.video.id === 'd')!.focus).toBe('Review the opening');
  });

  it('rejects unsupported age or format instead of returning an empty cohort', () => {
    expect(() => analyseAudience(book(), 2 as 1, 'episode')).toThrow();
    expect(() => analyseAudience(book(), 24, 'other' as 'short')).toThrow();
  });
});
