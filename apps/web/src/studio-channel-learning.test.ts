import {
  audienceBrief, audienceDecisionState, channelLearnings, recordAudienceDecision,
  type AudienceAge, type AudienceBook, type AudienceFormat,
} from '@docengine/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChannelLearningPanel } from './studio-channel-learning.tsx';

function sample(size = 6): AudienceBook {
  return {
    schema: 'studio.audience.v1', channelId: 'harbour', asOf: '2026-12-12T00:00:00.000Z', source: 'demo', decisions: [],
    videos: Array.from({ length: size }, (_, i) => ({
      id: 'episode-' + i, title: 'Tales <script> ' + i, parentId: null, format: 'episode',
      durationMs: 1_800_000, publishedAt: '2026-11-' + String(10 + i) + 'T00:00:00.000Z',
      masterSha256: String(i + 1).repeat(64), costCents: null,
      features: { opening: i % 2 ? 'Question' : 'Statement' }, segments: [],
      snapshots: [{
        ageHours: 168, views: 500, engagedViews: null, watchSeconds: 360_000, impressions: null,
        ctrBps: null, subscribers: null, linkShown: null, linkClicks: null,
        retention: [{ atMs: 0, depthBps: 10_000 }, { atMs: 30_000, depthBps: i % 2 ? 8400 : 7600 }],
      }],
    })),
  };
}

function render(book: AudienceBook, ageHours: AudienceAge = 168, format: AudienceFormat = 'episode') {
  return renderToStaticMarkup(createElement(ChannelLearningPanel, {
    book, ageHours, format, onChange: () => { throw new Error('Expected explicit owner input.'); }, download: () => {},
  }));
}

describe('channel learning panel', () => {
  it('shows direction, comparable samples and actionable test evidence, escaping supplied titles', () => {
    const book = sample();
    const html = render(book);
    for (const label of ['What to test next', 'Synthetic example', 'Question', 'Statement', '8 percentage points',
      '84%', '76%', '3 of 3 uploads qualified', 'Review supporting uploads', 'Approve test', 'Decline',
      'Retention at 30 seconds', 'Tales &lt;script&gt;', 'first 7 days']) expect(html).toContain(label);
    expect(html).not.toMatch(/<script>|NaN|Infinity|Download brief|Decision history/);
    expect(book.decisions).toHaveLength(0);
  });
  it('keeps sparse and inconclusive comparisons off the action list', () => {
    const few = render(sample(4));
    expect(few).toContain('More data needed');
    expect(few).toContain('100 views');
    expect(few).not.toMatch(/Approve test|Download brief/);
    const book = sample();
    for (const v of book.videos) v.snapshots[0]!.retention[1]!.depthBps = 7600;
    const tied = render(book);
    expect(tied).toContain('Inconclusive');
    expect(tied).toContain('Both groups have the same median');
    expect(tied).not.toMatch(/Approve test|Download brief/);
  });
  it('includes only approved tests for the current window, preserving history when withdrawn', () => {
    const book = sample();
    const item = channelLearnings(book, 168, 'episode')[0]!;
    const active = recordAudienceDecision(book, item, 'test', 'Check openings on my next batch.');
    const html = render(active);
    for (const label of ['Next episode brief', 'Download brief', 'Check openings on my next batch.',
      'Decision history', 'Approved for testing', 'Undo decision']) expect(html).toContain(label);
    expect(render(active, 168, 'short')).toContain('No comparable groups yet');
    expect(render(active, 24)).not.toMatch(/Download brief|Check openings on my next batch/);
    const undo = recordAudienceDecision(active, item, 'undo', 'Retest later.');
    expect(render(undo)).not.toContain('Download brief');
    expect(render(undo)).toContain('Check openings on my next batch.');
    expect(render(undo)).toContain('Decision withdrawn');
    expect(render(undo)).toContain('Approve test');
    const declined = recordAudienceDecision(undo, item, 'decline', 'Await further episodes.');
    expect(render(declined)).toContain('Await further episodes.');
    expect(render(declined)).not.toContain('Download brief');
  });
  it('withholds a prior approval when the sample changes', () => {
    const book = sample();
    const active = recordAudienceDecision(book, channelLearnings(book, 168, 'episode')[0]!, 'test', 'Check openings.');
    for (const v of active.videos) v.snapshots[0]!.retention[1]!.depthBps = 8400;
    const [updated] = channelLearnings(active, 168, 'episode');
    expect(audienceDecisionState(active, updated!)).toBe('stale');
    expect(audienceBrief(active, 168, 'episode').tests).toHaveLength(0);
    const html = render(active);
    expect(html).toContain('Evidence changed');
    expect(html).toContain('Undo decision');
    expect(html).not.toMatch(/Approve test|Download brief/);
  });
  it('requires an existing test to be withdrawn before replacing it with another for the same feature', () => {
    const book = sample(9);
    for (const [i, v] of book.videos.entries()) {
      v.features.opening = ['Question', 'Statement', 'Visual'][i % 3]!;
      v.snapshots[0]!.retention[1]!.depthBps = [8400, 7600, 6700][i % 3]!;
    }
    const active = recordAudienceDecision(book, channelLearnings(book, 168, 'episode')[0]!, 'test', 'Test A.');
    const html = render(active);
    expect(html).toContain('Undo its approval');
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*>Approve test/);
    const other = recordAudienceDecision(book, channelLearnings(book, 168, 'episode')[1]!, 'test', 'Test B.');
    const conflicted = render({ ...active, decisions: [...active.decisions, { ...other.decisions[0]!, version: 2 }] });
    expect(conflicted).toContain('Two approvals cover the same feature.');
    expect(conflicted).toContain('Undo decision');
    expect(conflicted).not.toContain('Download brief');
  });
});

describe('learning follow-up results', () => {
  function trial(size: number, laterGap: number) {
    const book = sample();
    const active = recordAudienceDecision(book, channelLearnings(book, 168, 'episode')[0]!, 'test', 'Try this opening.');
    active.asOf = '2027-01-31T00:00:00.000Z';
    for (const [i, v] of sample(size).videos.entries()) {
      v.id = 'later-' + i;
      v.masterSha256 = (i + 10).toString(16).repeat(64);
      v.publishedAt = '2026-12-' + String(i + 13) + 'T00:00:00.000Z';
      v.snapshots[0]!.retention[1]!.depthBps = 8000 + (i % 2 ? 0 : laterGap);
      active.videos.push(v);
    }
    return active;
  }

  it('scopes counts to later uploads and shows the original approval version while collecting', () => {
    const book = trial(2, -700);
    const html = render(book);
    for (const label of ['Follow-up results', 'Opening · Version 1', 'Collecting', '2026-12-12 00:00 UTC',
      'Before -8 pp', 'percentage points']) expect(html).toContain(label);
    expect(html.toLowerCase()).toContain('statement (1) vs question (1)');
    expect(render(book, 24)).not.toContain('Follow-up results');
    expect(render(book, 168, 'short')).not.toContain('Follow-up results');
    expect(render(trial(0, 0))).toContain('After Pending');
  });

  it.each([
    [-700, 'Pattern repeated', '-7 pp'],
    [700, 'Direction reversed', '+7 pp'],
    [0, 'Unclear', '0 pp'],
  ] as const)('reports a later gap of %i basis points without reapproving stale evidence', (delta, label, gap) => {
    const book = trial(6, delta);
    const html = render(book);
    expect(html.toLowerCase()).toContain('statement (3) vs question (3)');
    expect(html).toContain(label);
    expect(html).toContain('-8 pp');
    expect(html).toContain(gap);
    expect(html).not.toContain('Download brief');
    const withdrawn = recordAudienceDecision(book, channelLearnings(book, 168, 'episode')[0]!, 'undo', 'Stop this test.');
    expect(render(withdrawn)).not.toContain('Follow-up results');
  });
});
