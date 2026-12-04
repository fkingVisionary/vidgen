import { PROGRESS_UNITS, PROGRESS_UNIT_DEFINITIONS, SEED_DURATIONS, seedDuration, unitMeasuredFrom, type DurationRowView, type DurationScope } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { DURATION_CACHE_MS, DURATION_MIN_SAMPLES, DURATION_WINDOW_DAYS, ProgressDurations, toUnitDurations, unitDurationViews } from './durations.ts';
import type { ProgressDb } from './loader.ts';

/**
 * The fallback chain from a channel's own measurements to the seeds, and the cache in front of the measurement. No
 * database: the rows are written out, and the cache is given a client that counts what it is asked.
 */

const CHANNEL_A = '11111111-1111-4111-8111-111111111111';
const CHANNEL_B = '22222222-2222-4222-8222-222222222222';

const row = (type: string, scope: DurationScope, samples: number, p50Sec: number, o: { kind?: string; channelId?: string } = {}): DurationRowView => ({
  type,
  scope,
  kind: scope === 'TYPE' ? null : (o.kind ?? 'FILM'),
  channelId: scope === 'CHANNEL' ? (o.channelId ?? CHANNEL_A) : null,
  samples,
  p25Sec: p50Sec * 0.8,
  p50Sec,
  p75Sec: p50Sec * 1.25,
  p90Sec: p50Sec * 1.6,
});

const of = (views: ReturnType<typeof unitDurationViews>, unit: (typeof PROGRESS_UNITS)[number]) => views.find((v) => v.unit === unit)!;

describe('where a unit’s expected time comes from', () => {
  it('is the seed, marked as a seed, when nothing is measured', () => {
    const views = unitDurationViews([], 'FILM', CHANNEL_A);
    expect(views.map((v) => v.unit)).toEqual([...PROGRESS_UNITS]);
    for (const v of views) {
      const def = PROGRESS_UNIT_DEFINITIONS[v.unit];
      expect(v, v.unit).toEqual({ unit: v.unit, measuredFrom: unitMeasuredFrom(v.unit), seedSec: def.seedSec, seedSource: def.seedSource, ...seedDuration(def.seedSec), source: 'SEED', scope: null, samples: 0 });
      expect(v.basis).toBe('SEEDED');
    }
    expect(toUnitDurations(views)).toEqual(SEED_DURATIONS);
  });

  it('takes the channel’s own runs first, then every film’s, then every project’s, the first with three runs', () => {
    const rows = [
      // RESEARCH: this channel has three runs of its own.
      row('RESEARCH', 'CHANNEL', 3, 200),
      row('RESEARCH', 'KIND', 9, 400),
      row('RESEARCH', 'TYPE', 12, 500),
      // SCRIPT: this channel has two, so every film's are used.
      row('SCRIPT', 'CHANNEL', 2, 100),
      row('SCRIPT', 'KIND', 5, 300),
      row('SCRIPT', 'TYPE', 8, 600),
      // VISUAL_PLAN (the storyboard): films have two between them, so every project's are used (episode stories plan storyboards too).
      row('VISUAL_PLAN', 'CHANNEL', 1, 50),
      row('VISUAL_PLAN', 'KIND', 2, 60),
      row('VISUAL_PLAN', 'TYPE', 7, 90),
      // STORY_MINING: two runs anywhere, so the seed stays.
      row('STORY_MINING', 'CHANNEL', 2, 10),
      row('STORY_MINING', 'KIND', 2, 10),
      row('STORY_MINING', 'TYPE', 2, 10),
      // The Judge's call at a gate is measured the same way.
      row('JUDGE:SCRIPT', 'KIND', 4, 30),
    ];
    const views = unitDurationViews(rows, 'FILM', CHANNEL_A);

    expect(of(views, 'RESEARCH')).toMatchObject({ source: 'MEASURED', basis: 'MEASURED', scope: 'CHANNEL', samples: 3, lowSec: 160, midSec: 200, highSec: 250, slowSec: 320, measuredFrom: 'RESEARCH' });
    expect(of(views, 'SCRIPT')).toMatchObject({ source: 'MEASURED', scope: 'KIND', samples: 5, midSec: 300 });
    expect(of(views, 'STORYBOARD')).toMatchObject({ source: 'MEASURED', scope: 'TYPE', samples: 7, midSec: 90, measuredFrom: 'VISUAL_PLAN' });
    expect(of(views, 'MINING')).toMatchObject({ source: 'SEED', basis: 'SEEDED', scope: null, samples: 0, midSec: PROGRESS_UNIT_DEFINITIONS.MINING.seedSec });
    expect(of(views, 'SCRIPT_GATE')).toMatchObject({ source: 'MEASURED', scope: 'KIND', samples: 4, midSec: 30, measuredFrom: 'JUDGE:SCRIPT' });
    // A measured unit still shows its seed beside it.
    expect(of(views, 'RESEARCH').seedSec).toBe(PROGRESS_UNIT_DEFINITIONS.RESEARCH.seedSec);

    // Another channel, and a film in no channel, have no runs of their own: every film's.
    for (const channelId of [CHANNEL_B, null]) {
      const others = unitDurationViews(rows, 'FILM', channelId);
      expect(of(others, 'RESEARCH'), String(channelId)).toMatchObject({ source: 'MEASURED', scope: 'KIND', samples: 9, midSec: 400 });
      expect(of(others, 'SCRIPT')).toMatchObject({ scope: 'KIND', midSec: 300 });
    }
  });

  it('never reads another channel’s or another kind’s row as its own', () => {
    const rows = [row('RESEARCH', 'CHANNEL', 5, 200, { channelId: CHANNEL_B }), row('RESEARCH', 'CHANNEL', 5, 900, { kind: 'EPISODE_STORY' }), row('RESEARCH', 'KIND', 5, 700, { kind: 'EPISODE_STORY' }), row('RESEARCH', 'TYPE', 10, 450)];
    // A film of channel A: channel B's films and channel A's episode stories are not its own; the overall figure is.
    expect(of(unitDurationViews(rows, 'FILM', CHANNEL_A), 'RESEARCH')).toMatchObject({ scope: 'TYPE', samples: 10, midSec: 450 });
    expect(of(unitDurationViews(rows, 'EPISODE_STORY', CHANNEL_A), 'RESEARCH')).toMatchObject({ scope: 'CHANNEL', midSec: 900 });
    expect(of(unitDurationViews(rows, 'EPISODE_STORY', CHANNEL_B), 'RESEARCH')).toMatchObject({ scope: 'KIND', midSec: 700 });
  });

  it('takes the number of runs needed as given', () => {
    const rows = [row('RESEARCH', 'CHANNEL', 1, 200), row('RESEARCH', 'TYPE', 2, 300)];
    expect(of(unitDurationViews(rows, 'FILM', CHANNEL_A), 'RESEARCH').source).toBe('SEED');
    expect(of(unitDurationViews(rows, 'FILM', CHANNEL_A, 2), 'RESEARCH')).toMatchObject({ scope: 'TYPE', midSec: 300 });
    expect(of(unitDurationViews(rows, 'FILM', CHANNEL_A, 1), 'RESEARCH')).toMatchObject({ scope: 'CHANNEL', midSec: 200 });
    expect(DURATION_MIN_SAMPLES).toBe(3);
  });

  it('keeps packaging and the upload as seeds whatever is measured: nothing times them', () => {
    const unmeasured = PROGRESS_UNITS.filter((u) => unitMeasuredFrom(u) === null);
    expect(unmeasured).toEqual(['PACKAGE', 'UPLOAD']);
    const rows = [row('PACKAGE', 'TYPE', 50, 5), row('UPLOAD', 'TYPE', 50, 5)];
    for (const unit of unmeasured) expect(of(unitDurationViews(rows, 'FILM', null), unit).source, unit).toBe('SEED');
  });

  it('keeps a measured range in order and never zero', () => {
    const odd: DurationRowView = { type: 'RESEARCH', scope: 'TYPE', kind: null, channelId: null, samples: 3, p25Sec: 0.2, p50Sec: 0.4, p75Sec: 61.6, p90Sec: 61.4 };
    const v = of(unitDurationViews([odd], 'FILM', null), 'RESEARCH');
    expect(v).toMatchObject({ lowSec: 1, midSec: 1, highSec: 62, slowSec: 62 });
  });

  it('gives deriveProgress every unit', () => {
    const durations = toUnitDurations(unitDurationViews([row('RESEARCH', 'TYPE', 3, 200)], 'FILM', null));
    expect(Object.keys(durations).sort()).toEqual([...PROGRESS_UNITS].sort());
    expect(durations.RESEARCH).toEqual({ lowSec: 160, midSec: 200, highSec: 250, slowSec: 320, basis: 'MEASURED' });
    expect(durations.SCRIPT).toEqual(SEED_DURATIONS.SCRIPT);
  });
});

describe('the cache in front of the measurement', () => {
  /** A client that answers the grouped statement with `rows` and counts how often it is asked. */
  function fake(rows: () => unknown[] | Promise<unknown[]>) {
    let asked = 0;
    const db = { $queryRaw: async () => (asked++, rows()) } as unknown as ProgressDb;
    return { db, asked: () => asked };
  }
  const measured = [
    { type: 'RESEARCH', kind: 'FILM', channel_id: CHANNEL_A, all_kinds: 0, all_channels: 0, samples: 4, run_s: [175, 250, 325, 370] },
    { type: 'RESEARCH', kind: 'FILM', channel_id: null, all_kinds: 0, all_channels: 1, samples: 4, run_s: [175, 250, 325, 370] },
    { type: 'RESEARCH', kind: null, channel_id: null, all_kinds: 1, all_channels: 1, samples: 4, run_s: [175, 250, 325, 370] },
  ];

  it('measures once, then answers from memory for ten minutes', async () => {
    let now = new Date('2026-12-02T12:00:00.000Z');
    const f = fake(() => measured);
    const durations = new ProgressDurations(f.db, { now: () => now });

    expect((await durations.unitsFor(CHANNEL_A)).RESEARCH).toEqual({ lowSec: 175, midSec: 250, highSec: 325, slowSec: 370, basis: 'MEASURED' });
    await durations.unitsFor(null);
    await durations.view(null);
    expect(f.asked()).toBe(1);

    now = new Date(now.getTime() + DURATION_CACHE_MS - 1);
    await durations.unitsFor(CHANNEL_B);
    expect(f.asked()).toBe(1);

    now = new Date(now.getTime() + 1);
    await durations.unitsFor(CHANNEL_B);
    expect(f.asked()).toBe(2);

    durations.forget();
    await durations.unitsFor(CHANNEL_B);
    expect(f.asked()).toBe(3);
  });

  it('reads the grouped rows as channel, kind and overall rows', async () => {
    const at = new Date('2026-12-02T12:00:00.000Z');
    const durations = new ProgressDurations(fake(() => measured).db, { now: () => at });
    const view = await durations.view({ id: CHANNEL_A, slug: 'alpha', name: 'Alpha' });
    expect(view.rows).toEqual([
      { type: 'RESEARCH', scope: 'CHANNEL', kind: 'FILM', channelId: CHANNEL_A, samples: 4, p25Sec: 175, p50Sec: 250, p75Sec: 325, p90Sec: 370 },
      { type: 'RESEARCH', scope: 'KIND', kind: 'FILM', channelId: null, samples: 4, p25Sec: 175, p50Sec: 250, p75Sec: 325, p90Sec: 370 },
      { type: 'RESEARCH', scope: 'TYPE', kind: null, channelId: null, samples: 4, p25Sec: 175, p50Sec: 250, p75Sec: 325, p90Sec: 370 },
    ]);
    expect(view).toMatchObject({ computedAt: at.toISOString(), cachedForSec: 600, minSamples: DURATION_MIN_SAMPLES, windowDays: DURATION_WINDOW_DAYS, channel: { id: CHANNEL_A, slug: 'alpha', name: 'Alpha' } });
    expect(view.units.find((u) => u.unit === 'RESEARCH')).toMatchObject({ source: 'MEASURED', scope: 'CHANNEL', samples: 4 });
    expect(view.units.filter((u) => u.source === 'SEED')).toHaveLength(PROGRESS_UNITS.length - 1);
  });

  it('measures once for everyone who asks at the same moment', async () => {
    let release!: (rows: unknown[]) => void;
    const f = fake(() => new Promise<unknown[]>((resolve) => (release = resolve)));
    const durations = new ProgressDurations(f.db);
    const all = Promise.all([durations.unitsFor(CHANNEL_A), durations.unitsFor(CHANNEL_B), durations.view(null)]);
    await Promise.resolve();
    release(measured);
    const [a, b] = await all;
    expect(f.asked()).toBe(1);
    expect(a.RESEARCH.basis).toBe('MEASURED');
    expect(b.RESEARCH.midSec).toBe(250);
  });

  it('does not keep a failed measurement', async () => {
    let fail = true;
    const f = fake(() => {
      if (fail) throw new Error('connection lost');
      return measured;
    });
    const durations = new ProgressDurations(f.db);
    await expect(durations.unitsFor(CHANNEL_A)).rejects.toThrow('connection lost');
    fail = false;
    expect((await durations.unitsFor(CHANNEL_A)).RESEARCH.basis).toBe('MEASURED');
    expect(f.asked()).toBe(2);
  });
});
