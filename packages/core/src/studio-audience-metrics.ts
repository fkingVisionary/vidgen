import {
  audienceAges, type AudienceAge, type AudienceBook, type AudienceFormat, type AudienceSnapshot, type AudienceVideo,
} from './studio-audience-data.ts';

/** Number of uploads supporting each calculation. A missing field cannot be
 * replaced with zero or a denominator from a different set of uploads. */
export type AudienceMetrics = {
  uploads: number;
  views: number;
  engagedViews: number | null;
  watchHours: number | null;
  averageViewSeconds: number | null;
  averageViewedBps: number | null;
  impressions: number | null;
  ctrBps: number | null;
  subscribers: number | null;
  subscribersPerThousand: number | null;
  spendCents: number | null;
  costPerWatchHourCents: number | null;
  linkedClicks: number | null;
  linkShown: number | null;
  linkedCtrBps: number | null;
  coverage: {
    ctr: number; watch: number; average: number; subscribers: number; links: number; cost: number;
    impressions: number; engaged: number; spend: number;
  };
};

type Observation = { video: AudienceVideo; snapshot: AudienceSnapshot };
export type AudienceRow = Observation & { metrics: AudienceMetrics; focus: string; detail: string };
export type AudienceReminder = {
  videoId: string; title: string; ageHours: AudienceAge; dueAt: string; status: 'due' | 'upcoming';
};
export type AudienceReport = {
  ageHours: AudienceAge; format: AudienceFormat; metrics: AudienceMetrics;
  rows: AudienceRow[]; reminders: AudienceReminder[]; missing: number; upcoming: number; warnings: string[];
};

// The workbook has already passed the import validator. Never mix snapshots
// from different ages or formats. Releases can differ in duration, so average
// each upload's watched fraction by its share of qualifying plays.
function aggregate(items: Observation[]): AudienceMetrics {
  const coverage = { ctr: 0, watch: 0, average: 0, subscribers: 0, links: 0, cost: 0, impressions: 0, engaged: 0, spend: 0 };
  let views = 0;
  let engaged = 0;
  let watchSeconds = 0;
  let qualifiedSeconds = 0;
  let qualifiedPlays = 0;
  let watchedFractions = 0;
  let impressions = 0;
  let ctrImpressions = 0;
  let weightedCtr = 0n;
  let subscribers = 0;
  let subscriberViews = 0;
  let spend = 0;
  let coveredSpend = 0;
  let coveredSeconds = 0;
  let linkedClicks = 0;
  let shown = 0;
  for (const { video, snapshot: s } of items) {
    const short = video.format === 'short';
    views += s.views;
    if (short && s.engagedViews != null) {
      engaged += s.engagedViews;
      coverage.engaged++;
    }
    if (s.watchSeconds !== null) {
      coverage.watch++;
      watchSeconds += s.watchSeconds;
      const plays = short ? s.engagedViews : s.views;
      if (plays != null && plays > 0) {
        coverage.average++;
        qualifiedPlays += plays;
        qualifiedSeconds += s.watchSeconds;
        watchedFractions += s.watchSeconds * 1000 / video.durationMs;
      }
    }
    if (s.impressions !== null) {
      coverage.impressions++;
      impressions += s.impressions;
      if (s.impressions > 0 && s.ctrBps !== null) {
        coverage.ctr++;
        weightedCtr += BigInt(s.impressions) * BigInt(s.ctrBps);
        ctrImpressions += s.impressions;
      }
    }
    if (s.subscribers !== null) {
      coverage.subscribers++;
      subscribers += s.subscribers;
      subscriberViews += s.views;
    }
    if (video.costCents !== null) {
      coverage.spend++;
      spend += video.costCents;
      // A measured zero-watch upload still consumed its full production cost.
      if (s.watchSeconds !== null) {
        coverage.cost++;
        coveredSpend += video.costCents;
        coveredSeconds += s.watchSeconds;
      }
    }
    // Explicit attributed clicks only. A Short's views and its parent's
    // subsequent view count are not evidence of referral.
    if (short && video.parentId && s.linkShown !== null && s.linkClicks !== null) {
      coverage.links++;
      linkedClicks += s.linkClicks;
      shown += s.linkShown;
    }
  }
  return {
    uploads: items.length, views, coverage,
    engagedViews: coverage.engaged ? engaged : null,
    watchHours: coverage.watch ? watchSeconds / 3600 : null,
    averageViewSeconds: qualifiedPlays ? qualifiedSeconds / qualifiedPlays : null,
    averageViewedBps: qualifiedPlays ? Math.round(watchedFractions * 10000 / qualifiedPlays) : null,
    impressions: coverage.impressions ? impressions : null,
    ctrBps: ctrImpressions ? Number((weightedCtr + BigInt(ctrImpressions) / 2n) / BigInt(ctrImpressions)) : null,
    subscribers: coverage.subscribers ? subscribers : null,
    subscribersPerThousand: subscriberViews ? subscribers * 1000 / subscriberViews : null,
    spendCents: coverage.spend ? spend : null,
    costPerWatchHourCents: coveredSeconds ? Math.round(coveredSpend * 3600 / coveredSeconds) : null,
    linkedClicks: coverage.links ? linkedClicks : null,
    linkShown: coverage.links ? shown : null,
    linkedCtrBps: shown ? Math.round(linkedClicks * 10000 / shown) : null,
  };
}

export function audienceMetrics(video: AudienceVideo, snapshot: AudienceSnapshot): AudienceMetrics {
  return aggregate([{ video, snapshot }]);
}

// Sort once per measure. Exclude this upload when calculating its comparison.
// Three peers are enough for a review cue, never a claim of causality.
function peers(rows: AudienceRow[], metric: (row: AudienceRow) => number | null) {
  const sorted = rows.flatMap(row => {
    const value = metric(row);
    return value === null ? [] : [{ row, value }];
  }).sort((a, b) => a.value - b.value);
  const position = new Map(sorted.map(({ row }, i) => [row, i]));
  return (row: AudienceRow) => {
    const i = position.get(row);
    const n = sorted.length - 1;
    if (i === undefined || n < 3) return null;
    const at = (k: number) => sorted[k >= i ? k + 1 : k]!.value;
    const median = (at(Math.floor(n / 2)) + at(Math.floor((n - 1) / 2))) / 2;
    return sorted[i]!.value - median;
  };
}

function cues(rows: AudienceRow[], format: AudienceFormat) {
  const watchGap = peers(rows, ({ metrics: m }) =>
    (format === 'short' ? m.engagedViews ?? 0 : m.views) >= 30 ? m.averageViewedBps : null);
  const clickGap = peers(rows, ({ metrics: m }) => (m.impressions ?? 0) >= 100 ? m.ctrBps : null);
  const reachGap = peers(rows, ({ metrics: m }) => m.impressions);
  const startGap = peers(rows, ({ metrics: m }) =>
    m.views >= 30 && m.engagedViews !== null ? m.engagedViews * 10000 / m.views : null);
  for (const row of rows) {
    const watch = watchGap(row);
    const clicks = clickGap(row);
    const start = startGap(row);
    const reach = reachGap(row);
    const issue = (focus: string, detail: string) => Object.assign(row, { focus, detail });
    const gap = (delta: number) => (Math.abs(delta) / 100).toFixed(1) + ' percentage points below the peer median';
    if (watch !== null && watch <= -500) {
      issue('Review pacing', 'Average percentage viewed is ' + gap(watch) + '. Check the largest dips against the timeline.');
    } else if (start !== null && start <= -500) {
      issue('Review the opening', 'Engaged views per start are ' + gap(start) + '. Compare the first few seconds.');
    } else if (clicks !== null && clicks <= -100) {
      issue('Review packaging', 'Impression click-through is ' + gap(clicks) + '. Compare the title and thumbnail.');
    } else if (reach !== null && reach < 0 && clicks !== null && clicks >= 0 && watch !== null && watch >= 0) {
      issue('Check reach', 'Fewer impressions than peers despite comparable click-through and viewing depth. Review traffic sources.');
    } else if (watch === null && clicks === null && start === null) {
      issue('Collect data', 'Need enough views or impressions and three comparable uploads at the same age.');
    } else {
      issue('Review timeline', 'No large gap in the comparable rates. Inspect the timeline for local changes.');
    }
  }
}

function caveats(m: AudienceMetrics, format: AudienceFormat) {
  if (!m.uploads) return ['No observations for this format and age.'];
  const warnings: string[] = [];
  const check = (count: number, metric: string) => {
    if (count < m.uploads) warnings.push(metric + ' covers ' + count + ' of ' + m.uploads + ' uploads.');
  };
  check(m.coverage.watch, 'Watch time');
  check(m.coverage.average, format === 'short' ? 'Average duration based on engaged views' : 'Average duration');
  if (format === 'episode' || m.coverage.impressions) check(m.coverage.ctr, 'Impression-weighted click-through');
  check(m.coverage.subscribers, 'Net subscriber change');
  check(m.coverage.cost, 'Matched cost and watch time');
  if (format === 'short') check(m.coverage.links, 'Direct link evidence');
  return warnings;
}

/** Exact cumulative checkpoints in one validated workbook. A later export
 * cannot substitute for missing early history. The clock is frozen at asOf. */
export function analyseAudience(book: AudienceBook, ageHours: AudienceAge, format: AudienceFormat): AudienceReport {
  if (!audienceAges.includes(ageHours) || (format !== 'short' && format !== 'episode')) {
    throw new RangeError('Select a supported upload age and format.');
  }
  const rows: AudienceRow[] = [];
  const reminders: AudienceReminder[] = [];
  const asOf = Date.parse(book.asOf);
  for (const video of book.videos) {
    if (video.format !== format) continue;
    const due = Date.parse(video.publishedAt) + ageHours * 3600_000;
    const snapshot = video.snapshots.find(s => s.ageHours === ageHours);
    if (snapshot && due <= asOf) {
      rows.push({ video, snapshot, metrics: audienceMetrics(video, snapshot), focus: '', detail: '' });
    } else {
      reminders.push({
        videoId: video.id, title: video.title, ageHours,
        dueAt: new Date(due).toISOString(), status: due <= asOf ? 'due' : 'upcoming',
      });
    }
  }
  rows.sort((a, b) => b.metrics.views - a.metrics.views || a.video.id.localeCompare(b.video.id));
  reminders.sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.videoId.localeCompare(b.videoId));
  const missing = reminders.filter(r => r.status === 'due').length;
  cues(rows, format);
  const metrics = aggregate(rows);
  return {
    ageHours, format, rows, metrics, reminders, missing, upcoming: reminders.length - missing,
    warnings: caveats(metrics, format),
  };
}
