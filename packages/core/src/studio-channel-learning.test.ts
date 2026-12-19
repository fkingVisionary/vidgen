import { describe, expect, it } from 'vitest';
import { audienceDemo, type AudienceBook, type AudienceFormat, type AudienceVideo } from './studio-audience-data.ts';
import { channelLearnings } from './studio-channel-learning.ts';

function video(n: number, label: string, bps: number, format: AudienceFormat = 'episode'): AudienceVideo {
  const durationMs = format === 'episode' ? 1800_000 : 40_000;
  return {
    id: 'upload-' + n, title: 'Private episode ' + n, format, masterSha256: n.toString(16).padStart(64, '8'),
    parentId: null, publishedAt: '2026-10-10T12:00:00Z', durationMs, costCents: null,
    features: { opening: label },
    segments: [{ kind: 'scene', id: 'scene1', title: 'Opening', startMs: 0, durationMs }],
    snapshots: [{
      ageHours: 168, views: 1000, engagedViews: format === 'short' ? 500 : null, impressions: 500,
      ctrBps: Math.round(bps / 10), watchSeconds: Math.round(bps * (durationMs / 1000) * (format === 'short' ? 0.05 : 0.1)),
      linkClicks: null, linkShown: null, subscribers: null, retention: [{ atMs: 30_000, depthBps: bps }],
    }],
  };
}
function evidence(a = [5000, 5000, 5000], b = [5500, 5500, 5500], format: AudienceFormat = 'episode'): AudienceBook {
  return {
    schema: 'studio.audience.v1', channelId: 'one', asOf: '2026-10-17T12:00:00Z', source: 'measured', decisions: [],
    videos: [...a.map((n, i) => video(i, 'A', n, format)), ...b.map((n, i) => video(i + a.length, 'B', n, format))],
  };
}
const first = (book: AudienceBook) => channelLearnings(book, 168, 'episode')[0]!;

describe('channel-local creative tests', () => {
  it('compares per-upload medians and retains the direction without counting reach twice', () => {
    const b = evidence([6000, 6100, 6200], [4000, 4100, 4200]);
    b.videos[0]!.snapshots[0]!.views = 5_000_000;
    const result = first(b);
    expect(result).toMatchObject({
      feature: 'opening', status: 'TEST', metric: 'hold30Bps', thresholdBps: 300, deltaBps: -2000, robustBps: 1950,
      comparator: { label: 'A', samples: 3, medianBps: 6100, ids: ['upload-0', 'upload-1', 'upload-2'] },
      variant: { label: 'B', samples: 3, medianBps: 4100, coverageBps: 10000, total: 3 },
    });
    expect(first({ ...b, videos: [...b.videos].reverse() })).toEqual(result);
    expect(first({ ...b, source: 'demo' }).id).not.toBe(result.id);
    expect(first({ ...b, channelId: 'two' }).id).not.toBe(result.id);
    expect(JSON.stringify(result)).not.toContain('Private episode');
  });
  it('requires a practical difference surviving the loss of any one source', () => {
    const tied = first(evidence([5000, 5000, 5000], [5000, 5000, 12000]));
    expect(tied).toMatchObject({ status: 'INCONCLUSIVE', deltaBps: 0, robustBps: null });
    const fragile = first(evidence([5000, 5000, 5000], [4800, 5500, 5610]));
    expect(fragile).toMatchObject({ status: 'INCONCLUSIVE', deltaBps: 500, robustBps: 150 });
    expect(first(evidence(undefined, [5300, 5300, 5300])).status).toBe('TEST');
    expect(first(evidence(undefined, [5299, 5299, 5299])).status).toBe('INCONCLUSIVE');
  });
  it('uses mature labelled uploads, including missing data, with no age or format substitution', () => {
    const b = evidence();
    const later = video(7, 'B', 6000);
    later.snapshots[0]!.ageHours = 720;
    const fresh = video(8, 'B', 6000);
    fresh.publishedAt = '2026-10-10T12:00:00.001Z';
    b.videos.push(later, fresh, video(9, 'A', 9000, 'short'));
    expect(first(b).comparator).toMatchObject({ label: 'B', total: 4, coverageBps: 7500, samples: 3 });
    expect(channelLearnings(b, 720, 'episode')).toEqual([]);
    expect(channelLearnings(b, 168, 'short')).toEqual([]);
    expect(channelLearnings(b, 24, 'episode')[0]).toMatchObject({ status: 'COLLECT', deltaBps: null });
    const more = [11, 12].map(n => video(n, 'B', 7000));
    more.forEach(v => { v.snapshots = []; });
    b.videos.push(...more);
    expect(first(b)).toMatchObject({ status: 'COLLECT', comparator: { samples: 3, coverageBps: 5000 } });
  });
  it('declines low coverage even when the labelled subset is attractive', () => {
    const b = evidence();
    for (let i = 0; i < 4; i++) b.videos.push({ ...video(20 + i, 'A', 7100), features: {} });
    expect(first(b).status).toBe('COLLECT');
    b.videos.pop();
    expect(first(b).status).toBe('TEST');
  });
  it('does not extrapolate 30-second retention and discloses interpolation', () => {
    const b = evidence();
    const s = b.videos[0]!.snapshots[0]!;
    s.retention = [{ atMs: 20_000, depthBps: 5000 }, { atMs: 40_000, depthBps: 5000 }];
    expect(first(b).reasons.join(' ')).toMatch(/interpolation/);
    s.retention[1]!.atMs = 80_000;
    expect(first(b)).toMatchObject({ status: 'COLLECT', comparator: { samples: 2 } });
    s.retention[1]!.atMs = 40_000;
    s.views = 99;
    expect(first(b).status).toBe('COLLECT');
  });
  it('uses impression support for packaging and the observed watch fraction for pace', () => {
    for (const feature of ['thumbnail', 'titleStyle', 'pace'] as const) {
      const b = evidence();
      b.videos.forEach(v => { v.features = { [feature]: v.features.opening }; });
      const rate = feature === 'pace';
      expect(first(b)).toMatchObject({ status: 'TEST', feature, metric: rate ? 'averageViewedBps' : 'ctrBps',
        thresholdBps: rate ? 300 : 50, deltaBps: rate ? 500 : 50 });
      const s = b.videos[0]!.snapshots[0]!;
      if (rate) s.watchSeconds = null;
      else s.impressions = 499;
      expect(first(b).status).toBe('COLLECT');
    }
  });
  it('avoids attributing results to fully co-varying labels or different typical durations', () => {
    const b = evidence();
    b.videos.forEach(v => { v.features.thumbnail = v.features.opening === 'A' ? 'reaction' : 'banner'; });
    expect(channelLearnings(b, 168, 'episode').map(a => a.status)).toEqual(['INCONCLUSIVE', 'INCONCLUSIVE']);
    b.videos[0]!.features.thumbnail = 'banner';
    expect(first(b).status).toBe('TEST');
    b.videos.slice(0, 3).forEach(v => { v.durationMs = 900_000; });
    expect(first(b).status).toBe('INCONCLUSIVE');
  });
  it('counts Shorts by source and requires engaged views. Shared parents are omitted together', () => {
    const b = evidence([5000, 5000, 5000], [5500, 5500, 5500], 'short');
    b.videos.forEach((v, n) => { v.parentId = 'episode-' + (n % 3); });
    const short = () => channelLearnings(b, 168, 'short')[0]!;
    expect(short()).toMatchObject({ status: 'TEST', robustBps: 500, metric: 'averageViewedBps' });
    b.videos[0]!.parentId = 'episode-2';
    expect(short()).toMatchObject({ status: 'COLLECT', variant: { label: 'A', total: 3, samples: 2 } });
    b.videos[4]!.snapshots[0]!.engagedViews = null;
    b.videos[3]!.snapshots[0]!.engagedViews = 99;
    expect(short().comparator).toMatchObject({ label: 'B', samples: 1, ids: ['upload-5'] });
  });
  it('reduces multiple high-performing Shorts from the same source to a single vote', () => {
    const b = evidence(undefined, undefined, 'short');
    b.videos.forEach((v, i) => { v.parentId = 'episode-' + i; });
    for (let n = 20; n < 30; n++) {
      b.videos.push({ ...video(n, 'A', 13000, 'short'), parentId: 'episode-0', durationMs: 25_000 });
    }
    const row = channelLearnings(b, 168, 'short')[0]!;
    expect(row.comparator).toMatchObject({ samples: 3, total: 13, medianBps: 5000 });
    expect(row).toMatchObject({ deltaBps: 500, status: 'INCONCLUSIVE' });
    expect(row.reasons.join(' ')).toMatch(/Removing one/);
    expect(row.reasons.join(' ')).not.toMatch(/running times/);
  });
  it('selects common labels before inspecting rates and keeps case variants together', () => {
    const b = evidence();
    b.videos[1]!.features.opening = 'a';
    for (const [n, label] of ['Z', 'D', 'C'].entries()) b.videos.push(video(n + 100, label, label === 'Z' ? 9800 : 5400));
    const rows = channelLearnings(b, 168, 'episode');
    expect(rows.map(r => r.variant.label)).toEqual(['B', 'C', 'D']);
    expect(rows.every(r => r.comparator.total === 3)).toBe(true);
  });
  it('exercises both formats in the validated example without pooling their evidence', () => {
    const b = audienceDemo();
    const episode = channelLearnings(b, 168, 'episode');
    const short = channelLearnings(b, 168, 'short');
    expect(episode.find(r => r.feature === 'opening')).toMatchObject({ status: 'TEST', metric: 'hold30Bps' });
    expect(short.find(r => r.feature === 'opening')).toMatchObject({ status: 'TEST', metric: 'averageViewedBps' });
    expect(short.find(r => r.feature === 'titleStyle')).toMatchObject({ status: 'COLLECT', metric: 'ctrBps' });
    for (const r of [...episode, ...short]) {
      const ids = [...r.variant.ids, ...r.comparator.ids];
      expect(ids.every(id => b.videos.find(v => v.id === id)?.format === r.format)).toBe(true);
      expect(r.nextTest).toContain('7 days');
    }
  });
});
