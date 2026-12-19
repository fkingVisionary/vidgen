import {
  audienceAges, audienceFeatures, parseAudienceBook, type AudienceAge, type AudienceBook,
  type AudienceDecision, type AudienceFormat,
} from './studio-audience-data.ts';
import { analyseAudience } from './studio-audience-metrics.ts';
import { channelLearnings, type ChannelLearning } from './studio-channel-learning.ts';
import { retentionAtMs, retentionGapMs } from './studio-retention.ts';

function checkWindow(age: AudienceAge, format: AudienceFormat) {
  if (!audienceAges.includes(age) || (format !== 'episode' && format !== 'short')) throw new Error('Select a supported age and upload format.');
}

// Retain the eligible population, master identities and inputs for this
// comparison. Changing cost, notes or other ages must not silently change a test.
// This is reproducible local history, not a signature or a proof of authorship.
function evidence(book: AudienceBook, row: ChannelLearning) {
  const cutoff = Date.parse(book.asOf) - row.ageHours * 3_600_000;
  const inputs = book.videos.filter(v => v.format === row.format && Date.parse(v.publishedAt) <= cutoff)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    .map(v => {
      const s = v.snapshots.find(item => item.ageHours === row.ageHours);
      const metric = !s ? null : row.metric === 'hold30Bps'
        ? [s.views, retentionAtMs(s.retention, 30000, retentionGapMs(v))]
        : row.metric === 'ctrBps' ? [s.impressions, s.ctrBps] :
          [v.format === 'short' ? s.engagedViews : s.views, s.watchSeconds];
      return [v.id, v.parentId, v.masterSha256, v.durationMs, audienceFeatures.map(k => v.features[k]), metric];
    });
  return JSON.stringify([book.source, book.channelId, row.format, row.ageHours, row.feature, row.id,
    row.status, row.metric, row.thresholdBps, row.robustBps, row.deltaBps, row.nextTest, inputs]);
}

function last(book: AudienceBook, row: ChannelLearning) {
  return book.decisions.findLast(d => d.learningId === row.id);
}

export function audienceDecisionState(book: AudienceBook, row: ChannelLearning): 'pending' | 'test' | 'decline' | 'stale' {
  const prior = last(book, row);
  if (!prior || prior.action === 'undo') return 'pending';
  if (row.status !== 'TEST' || prior.evidence !== evidence(book, row)) return 'stale';
  return prior.action;
}

/** The most common labels can change. An old trial must still be
 * withdrawable even if its comparison is no longer on the dashboard. */
export function withdrawAudienceDecision(input: AudienceBook, version: number, note: string): AudienceBook {
  const book = parseAudienceBook(input);
  const prior = book.decisions[version - 1];
  if (!prior || prior.action === 'undo' || book.decisions.findLast(d => d.learningId === prior.learningId) !== prior) {
    throw new Error('Choose the latest active decision to undo.');
  }
  const undo: AudienceDecision = { ...prior, action: 'undo', version: book.decisions.length + 1,
    cutoff: book.asOf, reason: note.trim() };
  return parseAudienceBook({ ...book, decisions: [...book.decisions, undo] });
}

export function recordAudienceDecision(
  input: AudienceBook, proposal: ChannelLearning, action: AudienceDecision['action'], note: string,
): AudienceBook {
  const book = parseAudienceBook(input);
  const reason = note.trim();
  if (!reason || reason.length > 240 || /[\p{C}\u2028\u2029]/u.test(reason)) {
    throw new Error('Give a one-line reason of up to 240 characters.');
  }
  checkWindow(proposal.ageHours, proposal.format);
  const rows = channelLearnings(book, proposal.ageHours, proposal.format);
  const row = rows.find(r => r.id === proposal.id);
  if (!row || JSON.stringify(row) !== JSON.stringify(proposal)) throw new Error('The comparison changed. Review the latest evidence.');
  const state = audienceDecisionState(book, row);
  const prior = last(book, row);
  if (action === 'undo') {
    if (state === 'pending' || !prior) throw new Error('There is no active decision to undo.');
  } else {
    if (row.status !== 'TEST') throw new Error('Only supported comparisons can become experiments.');
    if (state === 'test' || state === 'decline') throw new Error('Undo the earlier decision before replacing it.');
    if (action === 'test' && rows.some(r => r.feature === row.feature && r.id !== row.id && audienceDecisionState(book, r) === 'test')) {
      throw new Error('Undo the current test for this feature before selecting another.');
    }
  }
  const d: AudienceDecision = {
    cutoff: book.asOf, version: book.decisions.length + 1, learningId: row.id, ageHours: row.ageHours, format: row.format,
    feature: row.feature, action, reason, evidence: action === 'undo' ? prior!.evidence : evidence(book, row),
  };
  return parseAudienceBook({ ...book, decisions: [...book.decisions, d] });
}

/** Local experiment instructions only. Never mutate a channel, guide or editor. */
export function audienceBrief(book: AudienceBook, ageHours: AudienceAge, format: AudienceFormat) {
  checkWindow(ageHours, format);
  const tests = channelLearnings(book, ageHours, format).filter(r => audienceDecisionState(book, r) === 'test').map(row => {
    const d = last(book, row)!;
    return { feature: row.feature, instruction: row.nextTest, reason: d.reason, deltaBps: row.deltaBps!,
      metric: row.metric, version: d.version };
  });
  if (new Set(tests.map(t => t.feature)).size !== tests.length) throw new Error('Conflicting tests. Review the decision history.');
  return {
    schema: 'studio.audience.brief.v1' as const, version: book.decisions.length, source: book.source, format, ageHours,
    advisoryOnly: true, tests, guidance: 'Choose one test at a time. Keep other creative choices stable. Review the results at the same age.',
  };
}

/** Shareable totals exclude upload IDs, file hashes, titles, labels, clips, reasons and notes. */
export function audienceSummary(book: AudienceBook, ageHours: AudienceAge, format: AudienceFormat) {
  checkWindow(ageHours, format);
  const { metrics, missing, upcoming } = analyseAudience(book, ageHours, format);
  const rows = channelLearnings(book, ageHours, format);
  return {
    schema: 'studio.audience.summary.v1', source: book.source, asOf: book.asOf, ageHours, format, metrics, missing, upcoming,
    comparisons: rows.map(r => ({
      feature: r.feature, metric: r.metric, status: r.status, deltaBps: r.deltaBps, robustBps: r.robustBps,
      samples: [r.variant.samples, r.comparator.samples], decision: audienceDecisionState(book, r),
    })),
  };
}
