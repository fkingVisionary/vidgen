import { describe, expect, it } from 'vitest';
import { anthologyDemo } from './studio-anthology.ts';
import type { AudienceVideo, AudienceSnapshot, RetentionPoint } from './studio-audience-data.ts';
import { retentionReport, retentionAtMs, retentionGapMs } from './studio-retention.ts';

const point = (atMs: number, depthBps: number): RetentionPoint => ({ atMs, depthBps });
function snapshot(...retention: RetentionPoint[]): AudienceSnapshot {
  return {
    ageHours: 24, views: 500, impressions: null, ctrBps: null, watchSeconds: null,
    subscribers: null, linkShown: null, linkClicks: null, retention,
  };
}

function video(durationMs = 600_000, format: AudienceVideo['format'] = 'episode'): AudienceVideo {
  return {
    id: 'film', title: 'Rehearsal', format, durationMs, parentId: null, publishedAt: '2026-03-01T00:00:00Z',
    masterSha256: 'a'.repeat(64), costCents: null, features: {},
    segments: [{ id: 's1', title: 'Scene one', kind: 'scene', startMs: 0, durationMs }], snapshots: [],
  };
}

describe('retention at a fixed age', () => {
  it('reports a checkpoint directly, including true zero, with no implicit 100% starting assumption', () => {
    const clip = video();
    const points = [point(30_000, 0), point(588_000, 1000)];
    expect(retentionReport(clip, snapshot(...points))).toMatchObject({
      hold30Bps: 0, hold30Estimated: false, moments: [], coverageBps: 0, averageBps: null,
    });
    expect(retentionAtMs(points, 0, 30_000)).toBeNull();
    expect(retentionAtMs(points, clip.durationMs, 30_000)).toBeNull();
  });
  it('labels a bounded estimate and never crosses a gap even one millisecond too long', () => {
    const left = point(10_000, 9800);
    const right = point(40_000, 8000);
    const check = retentionReport(video(), snapshot(left, right));
    expect(check).toMatchObject({ hold30Bps: 8600, hold30Estimated: true });
    expect(check.warnings.join(' ')).toMatch(/interpolated/);
    expect(retentionReport(video(), snapshot(left, point(right.atMs + 1, 8000)))).toMatchObject({
      hold30Bps: null, hold30Estimated: false, moments: [],
    });
  });
  it('does not extend the curve of a short clip to 30 seconds or discard repeat plays', () => {
    const clip = video(20_000, 'short');
    const points = Array.from({ length: 21 }, (_, i) => point(1000 * i, 13_000));
    const check = retentionReport(clip, snapshot(...points));
    expect(check).toMatchObject({ averageBps: 13000, hold30Bps: null, coverageBps: 10000 });
    expect(check.warnings.join(' ')).toMatch(/Repeat plays/);
    expect(retentionGapMs(clip)).toBe(1000);
    expect(retentionGapMs(video(61_000, 'short'))).toBe(3000);
    expect(retentionGapMs(video(9000, 'short'))).toBe(500);
    expect(retentionGapMs(video(1_800_000))).toBe(30_000);
  });
  it('keeps an absent curve unknown and does not invent a scene', () => {
    const clip = video();
    clip.segments = [];
    const check = retentionReport(clip, snapshot());
    expect(check).toMatchObject({ coverageBps: 0, averageBps: null, hold30Bps: null, segments: [], moments: [] });
    expect(check.warnings).toHaveLength(1);
    const data = retentionReport(clip, snapshot(point(15_000, 7000), point(30_000, 8000)));
    expect(data.moments[0]).toMatchObject({ segmentId: null, segmentIds: [] });
  });
  it('weights intervals by elapsed time independently of sample density', () => {
    const points = Array.from({ length: 21 }, (_, i) => point(i * 30_000, 10000 - 500 * i));
    const dense = Array.from({ length: 99 }, (_, i) => point((i + 1) * 300, 10000 - 5 * (i + 1)));
    const sampled = snapshot(points[0]!, ...dense, ...points.slice(1));
    expect(retentionReport(video(), sampled)).toMatchObject({
      coverageBps: 10000, averageBps: 5000,
      segments: [{ entryBps: 10000, exitBps: 0, deltaBps: -10000, averageBps: 5000, samples: 120 }],
    });
    expect(sampled.retention).toHaveLength(120);
  });
  it('removes unsupported time from the mean and withholds trends over a hole', () => {
    const points = Array.from({ length: 21 }, (_, i) => point(i * 30_000, 4000));
    const gap = points.filter(p => p.atMs <= 240_000 || p.atMs >= 360_000);
    const check = retentionReport(video(), snapshot(...gap));
    expect(check).toMatchObject({ coverageBps: 8000, averageBps: 4000,
      segments: [{ averageBps: 4000, coverageBps: 8000, deltaBps: null }] });
    const sparse = retentionReport(video(), snapshot(...gap.slice(1)));
    expect(sparse).toMatchObject({ coverageBps: 7500, averageBps: null });
  });
  it('rejects unordered, duplicate, out-of-bounds and malformed observations', () => {
    for (const bad of [point(10, 400), point(9, 100), point(11, -1), point(600_001, 400), point(11, NaN), point(11.5, 0)]) {
      expect(() => retentionReport(video(), snapshot(point(10, 400), bad))).toThrow(/retention/);
    }
    expect(() => retentionReport(video(0), snapshot())).toThrow(/length/);
  });
});

describe('review moments and cut alignment', () => {
  it('maps the same playback position to the corrected timeline after a longer third story', () => {
    const { baseline, candidate } = anthologyDemo();
    const observations = snapshot(point(1040_000, 6300), point(1044_000, 5000));
    function report(cut: typeof baseline) {
      const clip = video(cut.media.durationMs);
      clip.segments = cut.segments.map(({ id, kind, title, startMs, durationMs }) => ({ id, kind, title, startMs, durationMs }));
      return retentionReport(clip, observations);
    }
    expect(report(baseline).moments[0]?.segmentId).toBe('story-4');
    expect(report(candidate).moments[0]?.segmentId).toBe('bridge-3');
  });
  it('marks a drop spanning multiple segments as ambiguous, including an entirely unsampled bridge', () => {
    const clip = video();
    clip.segments = [
      { id: 'a', kind: 'story', startMs: 0, durationMs: 50_000, title: 'A' },
      { id: 'b', kind: 'bridge', startMs: 50_000, durationMs: 5000, title: 'Bridge' },
      { id: 'c', kind: 'story', startMs: 55_000, durationMs: 545_000, title: 'C' },
    ];
    const report = retentionReport(clip, snapshot(point(40_000, 8500), point(65_000, 6500)));
    expect(report.moments).toEqual([{ kind: 'dip', startMs: 40_000, endMs: 65_000, deltaBps: -2000,
      segmentId: null, segmentIds: ['a', 'b', 'c'] }]);
    expect(report.segments[1]).toMatchObject({ samples: 0, entryBps: null, exitBps: null, averageBps: null, deltaBps: null });
    expect(report.warnings.join(' ')).toMatch(/span a cut/);
  });
  it('counts each checkpoint once even when it closes one section and begins another', () => {
    const clip = video();
    clip.segments = [
      { id: 'a', kind: 'cold', startMs: 0, durationMs: 4000, title: 'Cold' },
      { id: 'b', kind: 'intro', startMs: 4000, durationMs: 20_000, title: 'Intro' },
      { id: 'c', kind: 'story', startMs: 24_000, durationMs: 576_000, title: 'Story' },
    ];
    const result = retentionReport(clip, snapshot(point(0, 9600), point(4000, 9600), point(24_000, 9000), point(600_000, 0)));
    expect(result.segments.map(s => s.samples)).toEqual([1, 1, 2]);
    expect(result.segments[1]).toMatchObject({ entryBps: 9600, exitBps: 9000, deltaBps: -600, averageBps: 9300 });
    expect(result.moments[0]?.segmentIds).toEqual(['b', 'c']);
  });
  it('ranks measured changes, coalesces a slide, and keeps its rebound distinct', () => {
    const report = retentionReport(video(), snapshot(
      point(1000, 9000), point(3500, 8500), point(6000, 7400), point(7000, 9500), point(8000, 9001),
    ));
    expect(report.moments).toMatchObject([
      { kind: 'spike', startMs: 6000, endMs: 7000, deltaBps: 2100, segmentId: 's1' },
      { kind: 'dip', startMs: 1000, endMs: 6000, deltaBps: -1600, segmentId: 's1' },
    ]);
  });
  it('does not report a slow decline as a sharp loss and caps equally sized changes in time order', () => {
    const slow = Array.from({ length: 51 }, (_, i) => point(i * 10_000, 9000 - i * 100));
    expect(retentionReport(video(), snapshot(...slow)).moments).toEqual([]);
    const dense = Array.from({ length: 31 }, (_, i) => point(i * 10_000, i % 2 ? 8000 : 7500));
    const report = retentionReport(video(), snapshot(...dense));
    expect(report.moments.map(m => m.startMs)).toEqual(dense.slice(0, 12).map(p => p.atMs));
  });
});
