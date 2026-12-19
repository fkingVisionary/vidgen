import {
  audienceFeatures, type AudienceAge, type AudienceBook, type AudienceFeature, type AudienceFormat,
  type AudienceVideo,
} from './studio-audience-data.ts';
import { audienceMetrics } from './studio-audience-metrics.ts';
import { retentionAtMs, retentionGapMs } from './studio-retention.ts';

type Metric = 'ctrBps' | 'hold30Bps' | 'averageViewedBps';
export type LearningArm = {
  label: string; medianBps: number | null; ids: string[]; total: number; coverageBps: number; samples: number;
};
export type ChannelLearning = {
  id: string; feature: AudienceFeature; ageHours: AudienceAge; format: AudienceFormat;
  metric: Metric; status: 'TEST' | 'COLLECT' | 'INCONCLUSIVE';
  variant: LearningArm; comparator: LearningArm;
  /** Variant minus comparator. Positive favours the variant. */
  deltaBps: number | null; thresholdBps: number;
  /** Smallest gap in the original direction after dropping any one source,
   * including all its Shorts on both sides. Negative means the sign flipped. */
  robustBps: number | null;
  reasons: string[]; nextTest: string;
};

const featureNames = { opening: 'opening', pace: 'pace', titleStyle: 'title style', thumbnail: 'thumbnail' };
const metricNames = {
  hold30Bps: '30-second retention', ctrBps: 'impression click-through rate', averageViewedBps: 'average percentage viewed',
};
const lexical = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const numeric = (a: number, b: number) => a - b;
const canonical = (label: string) => label.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase();

function metricFor(feature: AudienceFeature, format: AudienceFormat): Metric {
  if (feature === 'titleStyle' || feature === 'thumbnail') return 'ctrBps';
  if (feature === 'opening' && format === 'episode') return 'hold30Bps';
  return 'averageViewedBps';
}

// Fixed before looking at the results. These are conservative screening
// rules for proposed tests, never statistical significance or causal impact.
function observation(video: AudienceVideo, age: AudienceAge, metric: Metric) {
  const snapshot = video.snapshots.find(s => s.ageHours === age);
  if (!snapshot) return null;
  if (metric === 'ctrBps') {
    if ((snapshot.impressions ?? 0) < 500 || snapshot.ctrBps === null) return null;
    return { bps: snapshot.ctrBps, estimated: false };
  }
  if ((video.format === 'short' ? snapshot.engagedViews ?? 0 : snapshot.views) < 100) return null;
  if (metric === 'hold30Bps') {
    if (video.durationMs < 30_000) return null;
    return retentionAtMs(snapshot.retention, 30_000, retentionGapMs(video));
  }
  const value = audienceMetrics(video, snapshot).averageViewedBps;
  return value === null ? null : { bps: value, estimated: false };
}

// The caller supplies a sorted set. Removing an element only shifts the two
// middle indices. The check stays linear after sorting even on a large channel.
function middle(values: number[], skip = -1): number | null {
  const count = values.length - Number(skip >= 0);
  if (!count) return null;
  const read = (n: number) => values[n + Number(skip >= 0 && n >= skip)]!;
  return Math.round((read(Math.floor((count - 1) / 2)) + read(Math.floor(count / 2))) / 2);
}

function arm(label: string, videos: AudienceVideo[], age: AudienceAge, metric: Metric) {
  const sources = new Map<string, { observations: number[]; durations: number[] }>();
  const contributors: AudienceVideo[] = [];
  let estimated = 0;
  for (const video of videos) {
    const sample = observation(video, age, metric);
    if (!sample) continue;
    const key = video.parentId ?? video.id;
    const list = sources.get(key) ?? { observations: [], durations: [] };
    list.observations.push(sample.bps);
    list.durations.push(video.durationMs);
    sources.set(key, list);
    contributors.push(video);
    if (sample.estimated) estimated++;
  }
  // One source, one vote. Repeated Shorts and a viral upload should not
  // turn a single creative decision into multiple independent observations.
  const units = Array.from(sources, ([key, list]) => ({
    key, value: middle(list.observations.sort(numeric))!, duration: middle(list.durations.sort(numeric))!,
  }))
    .sort((a, b) => a.value - b.value || lexical(a.key, b.key));
  const values = units.map(u => u.value);
  const indices = new Map(units.map((u, i) => [u.key, i]));
  const summary: LearningArm = {
    label, ids: contributors.map(v => v.id).sort(lexical), samples: units.length,
    total: videos.length, coverageBps: videos.length ? Math.round(10_000 * contributors.length / videos.length) : 0,
    medianBps: middle(values),
  };
  return { contributors, estimated, indices, summary, values, duration: middle(units.map(u => u.duration).sort(numeric)) };
}
type Arm = ReturnType<typeof arm>;

function weakest(a: Arm, b: Arm, delta: number | null) {
  if (delta === null || !delta || a.values.length < 2 || b.values.length < 2) return null;
  let gap = Infinity;
  for (const id of new Set([...a.indices.keys(), ...b.indices.keys()])) {
    const diff = middle(a.values, a.indices.get(id))! - middle(b.values, b.indices.get(id))!;
    gap = Math.min(gap, diff * Math.sign(delta));
  }
  return gap;
}

function coupled(a: AudienceVideo[], b: AudienceVideo[], tested: AudienceFeature) {
  return audienceFeatures.filter(f => {
    if (f === tested || ![...a, ...b].every(v => v.features[f])) return false;
    const labels = new Set(a.map(v => canonical(v.features[f]!)));
    return b.every(v => !labels.has(canonical(v.features[f]!)));
  });
}

function compare(
  book: AudienceBook, feature: AudienceFeature, ageHours: AudienceAge, format: AudienceFormat, metric: Metric,
  left: Arm, right: Arm, enoughLabels: boolean,
): ChannelLearning {
  const variant = left.summary;
  const comparator = right.summary;
  const thresholdBps = metric === 'ctrBps' ? 50 : 300;
  const deltaBps = variant.medianBps === null || comparator.medianBps === null ? null
    : variant.medianBps - comparator.medianBps;
  const robustBps = weakest(left, right, deltaBps);
  const reasons: string[] = [];
  const unit = format === 'short' ? 'independent Short sources' : 'episodes';
  const minimum = metric === 'ctrBps' ? '500 impressions' : format === 'short' ? '100 engaged views' : '100 views';
  if (!enoughLabels) reasons.push('Label at least two thirds of eligible uploads for this comparison.');
  if (variant.samples < 3 || comparator.samples < 3) {
    reasons.push('Each label needs at least three ' + unit + '. Count uploads with ' + minimum + ' and the selected metric.');
  }
  if ([variant, comparator].some(s => s.ids.length * 3 < s.total * 2)) {
    reasons.push('Fewer than two thirds of the uploads for a label have enough usable data at this age.');
  }
  let status: ChannelLearning['status'] = 'COLLECT';
  if (!reasons.length) {
    status = 'INCONCLUSIVE';
    const others = coupled(left.contributors, right.contributors, feature);
    if (others.length) {
      reasons.push('The groups also differ in ' + others.map(f => featureNames[f]).join(' and ') + '. Isolate one choice at a time.');
    }
    const a = left.duration!;
    const b = right.duration!;
    if (Math.max(a, b) > Math.min(a, b) * 1.25) {
      reasons.push('Typical running times differ by more than 25%. Compare uploads of similar length.');
    }
    if (deltaBps === null || Math.abs(deltaBps) < thresholdBps) {
      reasons.push('The median gap is below the practical threshold.');
    } else if (robustBps === null || robustBps < thresholdBps) {
      reasons.push('Removing one source can reverse the result or bring it below the practical threshold.');
    }
    if (!reasons.length) {
      status = 'TEST';
      reasons.push('The gap survives removing any one source. Topic, release timing and audience mix may still explain it.');
    }
  }
  if (left.estimated || right.estimated) reasons.push('Some 30-second readings use interpolation between nearby measurements.');
  const labels = '“' + variant.label + '” and “' + comparator.label + '”';
  const period = ageHours === 1 ? 'one hour' : ageHours === 24 ? '24 hours' : ageHours / 24 + ' days';
  const nextTest = status === 'COLLECT'
    ? 'Build a comparable sample for ' + labels + '. Record ' + metricNames[metric] + ' at ' + period + '.'
    : 'Alternate ' + labels + ' across six comparable ' + (format === 'short' ? 'Shorts from distinct sources' : 'episodes') +
      '. Vary only the ' + featureNames[feature] + '. Compare ' + metricNames[metric] + ' after ' + period + '.';
  return {
    id: JSON.stringify([book.source, book.channelId, format, ageHours, feature, canonical(variant.label), canonical(comparator.label)]),
    feature, ageHours, format, metric, status, variant, comparator, deltaBps, thresholdBps, robustBps, reasons, nextTest,
  };
}

/** Accept one validated single-channel workbook. Every video votes at most
 * once at the exact requested age. A missing older measurement never borrows
 * a later cumulative reading. Include missing readings in the coverage base. */
export function channelLearnings(book: AudienceBook, ageHours: AudienceAge, format: AudienceFormat): ChannelLearning[] {
  const latest = Date.parse(book.asOf) - ageHours * 3_600_000;
  const eligible = book.videos.filter(v => v.format === format && Date.parse(v.publishedAt) <= latest);
  const rows: ChannelLearning[] = [];
  for (const feature of audienceFeatures) {
    const groups = new Map<string, { label: string; videos: AudienceVideo[]; sources: Set<string> }>();
    let labelled = 0;
    for (const video of eligible) {
      const label = video.features[feature];
      if (!label) continue;
      const key = canonical(label);
      const group = groups.get(key) ?? { label, videos: [], sources: new Set<string>() };
      if (label < group.label) group.label = label;
      group.videos.push(video);
      group.sources.add(video.parentId ?? video.id);
      groups.set(key, group);
      labelled++;
    }
    if (groups.size < 2) continue;
    // Select labels by representation, never by how good their results look.
    const sorted = [...groups.entries()].sort(([keyA, a], [keyB, b]) =>
      b.sources.size - a.sources.size || lexical(keyA, keyB));
    const metric = metricFor(feature, format);
    const [reference, ...variants] = sorted.slice(0, 4).map(([, g]) => arm(g.label, g.videos, ageHours, metric));
    for (const variant of variants) {
      rows.push(compare(book, feature, ageHours, format, metric, variant, reference!, labelled * 3 >= eligible.length * 2));
    }
  }
  return rows;
}

export type AudienceFollowup = {
  version: number; feature: AudienceFeature; metric: Metric; variant: string; comparator: string;
  ageHours: AudienceAge; format: AudienceFormat; cutoff: string;
  status: 'COLLECTING' | 'REPEATED' | 'REVERSED' | 'UNCLEAR';
  variantCount: number; comparatorCount: number; baselineBps: number; deltaBps: number | null; explanation: string;
};

/** Evaluate the original contrast on subsequent uploads only. Re-ranking
 * labels after seeing results could swap the arms or hide a reversal. */
export function audienceFollowups(book: AudienceBook, ageHours: AudienceAge, format: AudienceFormat): AudienceFollowup[] {
  const latest = new Map(book.decisions.map(d => [d.learningId, d]));
  const byId = new Map(book.videos.map(v => [v.id, v]));
  const limit = Date.parse(book.asOf) - ageHours * 3_600_000;
  const results: AudienceFollowup[] = [];
  for (const d of latest.values()) {
    if (d.action !== 'test' || d.format !== format || d.ageHours !== ageHours) continue;
    const cutoff = Date.parse(d.cutoff);
    const feature = d.feature;
    const metric = metricFor(feature, format);
    const variant: string = JSON.parse(d.learningId)[5];
    const comparator: string = JSON.parse(d.learningId)[6];
    const baselineBps: number = JSON.parse(d.evidence)[10];
    const newer = book.videos.filter(v => v.format === format && Date.parse(v.publishedAt) > cutoff &&
      Date.parse(v.publishedAt) <= limit && (!v.parentId || Date.parse(byId.get(v.parentId)!.publishedAt) > cutoff));
    const side = (label: string) => arm(label, newer.filter(v => canonical(v.features[feature] ?? '') === label), ageHours, metric);
    const a = side(variant);
    const b = side(comparator);
    const enoughLabels = newer.filter(v => !!v.features[feature]).length * 3 >= newer.length * 2;
    const trial = compare(book, feature, ageHours, format, metric, a, b, enoughLabels);
    const status = trial.status === 'COLLECT' ? 'COLLECTING' : trial.status !== 'TEST' ? 'UNCLEAR'
      : Math.sign(trial.deltaBps!) === Math.sign(baselineBps) ? 'REPEATED' : 'REVERSED';
    const explanation = status === 'REPEATED' ? 'Later uploads show the same direction. The comparison remains observational.'
      : status === 'REVERSED' ? 'Later uploads favour the opposite choice. Reconsider this test before using it again.'
      : trial.reasons[0]!;
    results.push({ version: d.version, feature, metric, variant, comparator, ageHours, format, cutoff: d.cutoff, status,
      variantCount: a.summary.samples, comparatorCount: b.summary.samples, baselineBps, deltaBps: trial.deltaBps, explanation });
  }
  return results.sort((a, b) => b.version - a.version);
}
