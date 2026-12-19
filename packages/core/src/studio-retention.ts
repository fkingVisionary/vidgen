import type { AudienceSegment, AudienceSnapshot, AudienceVideo, RetentionPoint as Point } from './studio-audience-data.ts';

export type RetentionSegment = AudienceSegment & {
  samples: number;
  entryBps: number | null;
  exitBps: number | null;
  deltaBps: number | null;
  averageBps: number | null;
  coverageBps: number;
};

/** Reasonable interpolation spans for long and short runs, in milliseconds. */
export function retentionGapMs(video: Pick<AudienceVideo, 'durationMs' | 'format'>) {
  return Math.max(500, Math.min(Math.floor(video.durationMs / 20), video.format === 'short' ? 3000 : 30_000));
}

/** Percentages use signed basis points. Rates above 100% are valid when
 * sections receive repeat plays. A curve alone cannot identify the cause.
 * No endpoint is assumed to be 100% or zero. */
export type RetentionMoment = {
  kind: 'dip' | 'spike';
  startMs: number;
  endMs: number;
  deltaBps: number;
  segmentId: string | null;
  segmentIds: string[];
};
export type RetentionReport = {
  hold30Bps: number | null;
  hold30Estimated: boolean;
  averageBps: number | null;
  coverageBps: number;
  segments: RetentionSegment[];
  moments: RetentionMoment[];
  warnings: string[];
  maxGapMs: number;
};

type Reading = { bps: number; estimated: boolean };

function lowerBound(points: readonly Point[], atMs: number) {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid]!.atMs < atMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Binary search a sorted curve. Return direct observations even when the
 * rest of the curve is sparse. Do not bridge holes or extend either tail. */
export function retentionAtMs(points: readonly Point[], atMs: number, maxGapMs: number): Reading | null {
  if (!Number.isFinite(atMs) || atMs < 0 || !Number.isFinite(maxGapMs) || maxGapMs < 0) return null;
  const lo = lowerBound(points, atMs);
  const after = points[lo];
  if (after?.atMs === atMs) return { bps: after.depthBps, estimated: false };
  const before = points[lo - 1];
  if (!before || !after || after.atMs - before.atMs > maxGapMs) return null;
  return { bps: Math.round(interpolate(before, after, atMs)), estimated: true };
}

function interpolate(a: Point, b: Point, atMs: number) {
  return a.depthBps + (b.depthBps - a.depthBps) * ((atMs - a.atMs) / (b.atMs - a.atMs));
}

/** Integrate the actual supported intervals. Weight by elapsed time, so a
 * dense cluster of samples cannot dominate the average. Unknown tails
 * and unsupported gaps add neither area nor time to the denominator. */
function interval(points: readonly Point[], startMs: number, endMs: number, maxGapMs: number) {
  let covered = 0;
  let area = 0;
  for (let i = Math.max(1, lowerBound(points, startMs)); i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (a.atMs >= endMs) break;
    if (b.atMs <= startMs || b.atMs - a.atMs > maxGapMs) continue;
    const start = Math.max(a.atMs, startMs);
    const end = Math.min(b.atMs, endMs);
    covered += end - start;
    area += (end - start) * (interpolate(a, b, start) + interpolate(a, b, end)) / 2;
  }
  return {
    coverageBps: Math.floor(covered * 10_000 / (endMs - startMs)),
    averageBps: covered >= (endMs - startMs) * 0.8 ? Math.round(area / covered) : null,
  };
}

function summarise(s: AudienceSegment, points: readonly Point[], durationMs: number, maxGapMs: number): RetentionSegment {
  const end = s.startMs + s.durationMs;
  // One owner per point. A boundary reading also closes the preceding
  // segment for integration. Two interpolated edges alone are insufficient
  // to describe a short bridge that falls between samples.
  const samples = (end === durationMs ? points.length : lowerBound(points, end)) - lowerBound(points, s.startMs);
  if (!samples) return { ...s, samples, coverageBps: 0, averageBps: null, entryBps: null, exitBps: null, deltaBps: null };
  const data = interval(points, s.startMs, end, maxGapMs);
  const entry = retentionAtMs(points, s.startMs, maxGapMs);
  const exit = retentionAtMs(points, end, maxGapMs);
  const observedEdges = entry && !entry.estimated && exit && !exit.estimated;
  const reliable = observedEdges || samples >= 2;
  const deltaBps = reliable && entry && exit && data.coverageBps === 10_000 ? exit.bps - entry.bps : null;
  return {
    ...s, samples, ...data, entryBps: entry?.bps ?? null, exitBps: exit?.bps ?? null, deltaBps,
    averageBps: reliable ? data.averageBps : null,
  };
}

/** Find the strongest uninterrupted moves in short, observed windows.
 * Do not classify a gradual loss across a missing stretch as a sudden dip.
 * A window spanning a cut gets all candidate segments and no single label. */
function strongest(video: AudienceVideo, points: readonly Point[], maxGapMs: number): RetentionMoment[] {
  const windowMs = video.format === 'short' ? 3000 : 30_000;
  const candidates: Pick<RetentionMoment, 'startMs' | 'endMs' | 'deltaBps'>[] = [];
  let first = 0;
  let direction = 0;
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1]!;
    const current = points[i]!;
    if (current.atMs - previous.atMs > maxGapMs) {
      first = i;
      direction = 0;
      continue;
    }
    const step = Math.sign(current.depthBps - previous.depthBps);
    if (!step) continue;
    if (step !== direction) first = i - 1;
    direction = step;
    while (first < i - 1 && (current.atMs - points[first]!.atMs > windowMs ||
        points[first]!.depthBps === points[first + 1]!.depthBps)) first++;
    const start = points[first]!;
    const deltaBps = current.depthBps - start.depthBps;
    if (Math.abs(deltaBps) >= 500) candidates.push({ startMs: start.atMs, endMs: current.atMs, deltaBps });
  }
  candidates.sort((a, b) => Math.abs(b.deltaBps) - Math.abs(a.deltaBps) || a.startMs - b.startMs);
  const results: RetentionMoment[] = [];
  for (const span of candidates) {
    // Keep both sides of a trough or peak, but avoid repeated notifications for a single move.
    if (results.some(r => r.endMs > span.startMs && r.startMs < span.endMs)) continue;
    const segmentIds = video.segments.filter(s => s.startMs <= span.endMs && s.startMs + s.durationMs > span.startMs)
      .map(s => s.id);
    results.push({ ...span, kind: span.deltaBps < 0 ? 'dip' : 'spike',
      segmentId: segmentIds.length === 1 ? segmentIds[0]! : null, segmentIds });
    if (results.length === 12) break;
  }
  return results;
}

/** Analyse a single validated snapshot from this video's published cut.
 * No averaging across reporting ages, uploads or formats. A deep change
 * describes an observed time range, never a claim about viewer intent. */
export function retentionReport(video: AudienceVideo, snapshot: AudienceSnapshot): RetentionReport {
  const { durationMs } = video;
  const { retention: points } = snapshot;
  const maxGapMs = retentionGapMs(video);
  if (!Number.isSafeInteger(durationMs) || durationMs < 1) throw new Error('Check the published video length.');
  let previous = -1;
  for (const point of points) {
    if (!Number.isSafeInteger(point.atMs) || point.atMs <= previous || point.atMs > durationMs ||
        !Number.isSafeInteger(point.depthBps) || point.depthBps < 0) {
      throw new Error('Check the retention readings and use unique increasing times within the video.');
    }
    previous = point.atMs;
  }
  const hold = durationMs >= 30_000 ? retentionAtMs(points, 30_000, maxGapMs) : null;
  const totals = interval(points, 0, durationMs, maxGapMs);
  const segments = video.segments.map(s => summarise(s, points, durationMs, maxGapMs));
  const moments = strongest(video, points, maxGapMs);
  const warnings: string[] = [];
  if (!points.length) warnings.push('No retention readings at this reporting age.');
  else {
    if (!video.segments.length) warnings.push('No matching timeline. Check the time ranges against the published cut.');
    if (totals.averageBps === null) warnings.push('Less than 80% of the runtime is covered by sufficiently close readings.');
    if (segments.some(s => !s.samples)) warnings.push('Some sections have no direct reading. Leave their retention unknown.');
    if (moments.some(m => m.segmentIds.length > 1)) warnings.push('Some changes span a cut. Review the entire time range.');
    if (points.some(p => p.depthBps > 10_000)) warnings.push('Repeat plays can put retention above 100%.');
    if (durationMs < 30_000) warnings.push('This video ends before the 30-second checkpoint.');
    else if (!hold) warnings.push('There is no supported reading at 30 seconds.');
    else if (hold.estimated) warnings.push('The 30-second figure is interpolated between nearby readings.');
  }
  return { ...totals, maxGapMs, hold30Bps: hold?.bps ?? null, hold30Estimated: hold?.estimated ?? false,
    segments, moments, warnings };
}
