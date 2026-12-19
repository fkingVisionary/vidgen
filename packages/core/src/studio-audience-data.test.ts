import { describe, expect, it } from 'vitest';
import { anthologyDemo } from './studio-anthology.ts';
import {
  advanceAudienceBook, audienceDemo, audienceTemplate, parseAudienceBook, parseAudienceJson, registerAudienceVideo,
} from './studio-audience-data.ts';
import {
  audienceBrief, audienceDecisionState, audienceSummary, recordAudienceDecision, withdrawAudienceDecision,
} from './studio-audience-playbook.ts';
import { audienceFollowups, channelLearnings } from './studio-channel-learning.ts';

describe('local channel workbook', () => {
  it('normalises timezones and enforces the window boundary to the millisecond', () => {
    const book = audienceTemplate('one', '2026-12-19T10:00:00+10:00');
    expect(book.asOf).toBe('2026-12-19T00:00:00.000Z');
    expect(() => advanceAudienceBook(book, '2026-12-18T23:59:59.999Z')).toThrow(/backwards/);
    const first = audienceDemo().videos[0]!;
    first.publishedAt = '2026-12-18T23:00:00.000Z';
    first.snapshots = first.snapshots.slice(0, 1);
    first.masterSha256 = 'a'.repeat(64);
    book.videos.push(first);
    expect(parseAudienceJson(JSON.stringify(book))).toEqual(book);
    first.publishedAt = '2026-12-18T23:00:00.001Z';
    expect(() => parseAudienceBook(book)).toThrow(/too early/);
    expect(() => audienceTemplate('one', '2026-12-19T10:00:00')).toThrow(/timezone/);
  });

  it('separates examples, time windows, unique uploads and unique masters', () => {
    const sample = audienceDemo();
    expect(() => parseAudienceBook({ ...sample, source: 'measured' })).toThrow(/example/);
    const a = sample.videos[0]!;
    for (const other of [{ ...a, id: 'second' }, { ...a, masterSha256: 'b'.repeat(64) }]) {
      expect(() => parseAudienceBook({ ...sample, videos: [a, other] })).toThrow(/once/);
    }
    a.snapshots[1]!.ageHours = a.snapshots[0]!.ageHours;
    expect(() => parseAudienceBook(sample)).toThrow(/one observation/);
  });

  it('rejects inconsistent views, indirect clicks, gaps in the timeline and invalid positions', () => {
    const sample = audienceDemo();
    const clip = sample.videos[1]!;
    const s = clip.snapshots[0]!;
    const withClip = (patch: Partial<typeof clip>) =>
      parseAudienceBook({ ...sample, videos: [sample.videos[0], { ...clip, ...patch }] });
    expect(() => withClip({ parentId: null })).toThrow(/Attribution/);
    expect(() => withClip({ parentId: clip.id })).toThrow(/episode/);
    expect(() => withClip({ snapshots: [{ ...s, linkClicks: s.linkShown! + 1 }] })).toThrow(/exposures/);
    expect(() => withClip({ snapshots: [{ ...s, engagedViews: s.views + 1 }] })).toThrow(/engaged/);
    expect(() => withClip({ snapshots: [{ ...s, retention: [s.retention[0]!, s.retention[0]!] }] })).toThrow(/increasing/);
    expect(() => withClip({ segments: clip.segments.slice(1) })).toThrow(/continuous/);
    expect(() => withClip({ segments: clip.segments.slice(0, 1) })).toThrow(/exactly/);
  });

  it('takes only the exact phase 19 master timeline, without carrying over private review data', () => {
    const cut = anthologyDemo().candidate;
    const book = { ...audienceTemplate('harbour', '2026-12-19T00:00:00Z'), source: 'demo' as const };
    const item = { id: 'episode', title: 'Upload', publishedAt: book.asOf, format: 'episode' as const,
      parentId: null, features: {}, costCents: null, masterSha256: cut.media.sha256, durationMs: cut.media.durationMs };
    const { videos } = registerAudienceVideo(book, item, cut);
    expect(videos[0]!.segments).toHaveLength(cut.segments.length);
    expect(Object.keys(videos[0]!.segments[0]!).sort()).toEqual(['durationMs', 'id', 'kind', 'startMs', 'title']);
    expect(videos[0]!.snapshots).toEqual([]);
    expect(() => registerAudienceVideo(book, { ...item, durationMs: item.durationMs - 1 }, cut)).toThrow(/exact/);
    expect(() => registerAudienceVideo(book, { ...item, masterSha256: '4'.repeat(64) }, cut)).toThrow(/exact/);
    expect(() => registerAudienceVideo({ ...book, source: 'measured' }, item, cut)).toThrow(/exact/);
  });

  it('bounds input shape and rejects extra fields without echoing private input', () => {
    const book = audienceTemplate();
    expect(() => parseAudienceBook({ ...book, videos: Array(501).fill(null) })).toThrow(/500 uploads/);
    expect(() => parseAudienceBook({ ...book, videos: [{ snapshots: [{ retention: Array(5001).fill(null) }] }] })).toThrow(/retention/);
    expect(() => parseAudienceJson('{"token": "sensitive"}')).toThrow(/^Check the channel workbook/);
    expect(() => parseAudienceJson('not json')).toThrow(/valid UTF-8/);
  });
});

describe('reviewed tests', () => {
  function example() {
    const book = audienceDemo();
    const row = channelLearnings(book, 168, 'episode').find(r => r.feature === 'opening')!;
    const approved = recordAudienceDecision(book, row, 'test', 'Private original reasoning');
    return { book, row, approved };
  }

  it('separates decisions by channel, format and age, with reversible version history', () => {
    const { book, row, approved } = example();
    expect(book.decisions).toEqual([]);
    expect(audienceBrief(approved, 168, 'episode').tests).toHaveLength(1);
    expect(audienceBrief(approved, 168, 'short').tests).toHaveLength(0);
    expect(audienceBrief(approved, 24, 'episode').tests).toHaveLength(0);
    expect(() => parseAudienceBook({ ...approved, channelId: 'unrelated' })).toThrow(/different channel/);
    expect(() => recordAudienceDecision(approved, row, 'decline', 'Changed my mind')).toThrow(/Undo/);
    const withdrawn = recordAudienceDecision(approved, row, 'undo', 'Reset');
    const declined = recordAudienceDecision(withdrawn, row, 'decline', 'Other priority');
    expect(audienceDecisionState(declined, row)).toBe('decline');
    expect(declined.decisions.map(x => x.version)).toEqual([1, 2, 3]);
    expect(() => withdrawAudienceDecision(declined, 1, 'Forget it')).toThrow(/latest/);
    expect(() => recordAudienceDecision(book, row, 'test', '  ')).toThrow(/reason/);
  });

  it('keeps unrelated changes out of the evidence and removes stale tests even if medians match', () => {
    const { approved, row } = example();
    const v = approved.videos[0]!;
    v.snapshots.find(s => s.ageHours === 24)!.views++;
    v.costCents = 0;
    expect(audienceDecisionState(approved, row)).toBe('test');
    v.snapshots.find(s => s.ageHours === 168)!.views++;
    expect(audienceDecisionState(approved, row)).toBe('stale');
    expect(audienceBrief(approved, 168, 'episode').tests).toHaveLength(0);
    expect(() => recordAudienceDecision(approved, { ...row, robustBps: 1 }, 'test', 'Altered')).toThrow(/changed/);
  });

  it('can withdraw a follow-up even when no current comparisons contain the old label', () => {
    const { approved } = example();
    for (const v of approved.videos) delete v.features.opening;
    expect(audienceFollowups(approved, 168, 'episode')).toHaveLength(1);
    const next = withdrawAudienceDecision(approved, 1, 'Retired this comparison');
    expect(audienceFollowups(next, 168, 'episode')).toEqual([]);
    expect(next.decisions[1]!.evidence).toBe(next.decisions[0]!.evidence);
    expect(() => withdrawAudienceDecision(next, 2, 'Again')).toThrow(/latest/);
  });

  it('produces aggregate-only summaries', () => {
    const { approved } = example();
    const summary = audienceSummary(approved, 168, 'episode');
    expect(summary.metrics.uploads).toBe(8);
    for (const value of [approved.channelId, approved.videos[0]!.title, approved.videos[0]!.masterSha256,
      approved.decisions[0]!.reason, 'ep-1', 'Setting first']) expect(JSON.stringify(summary)).not.toContain(value);
  });
});
