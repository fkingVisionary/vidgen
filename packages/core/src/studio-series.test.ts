import { describe, expect, it } from 'vitest';
import {
  seriesDates, seriesDueDate, seriesForecast, seriesIdeas, seriesKey,
  type SeriesProfile, type SeriesSlot,
} from './studio-series.ts';

const profile: SeriesProfile = {
  name: 'The Observatory', niche: 'Southern constellations', series: '', continuity: 'Bring a telescope.',
  kit: { name: 'Night', tone: 'Gentle', audience: 'Students', look: 'paper', voice: 'warm', color: '#223344' },
  cadence: 'weekly', firstDate: '2026-12-19', monthlyCents: 4_000, shortsPerEpisode: 6,
};

describe('series calendar', () => {
  it('keeps the original weekday and the three-day offset across batches', () => {
    const twice = { ...profile, cadence: 'twice-weekly' as const };
    expect(seriesDates(profile, '2026-09-15')).toEqual(['2026-12-19', '2026-12-26', '2027-01-02', '2027-01-09']);
    const first = seriesDates(twice, '2026-12-22');
    expect(first).toEqual(['2026-12-22', '2026-12-26', '2026-12-29', '2027-01-02',
      '2027-01-05', '2027-01-09', '2027-01-12', '2027-01-16']);
    expect(seriesDates(twice, seriesDueDate(first.at(-1)!, 1))[0]).toBe('2027-01-19');
  });

  it('clamps short months without drifting from the original day', () => {
    const monthly = { ...profile, cadence: 'monthly' as const, firstDate: '2027-01-31' };
    for (const [start, expected] of [
      ['2026-12-14', '2027-01-31'], ['2027-02-01', '2027-02-28'], ['2027-02-28', '2027-02-28'],
      ['2027-03-01', '2027-03-31'], ['2028-02-01', '2028-02-29'], ['2028-12-31', '2028-12-31'],
    ] as const) expect(seriesDates(monthly, start)).toEqual([expected]);
    expect(seriesDates({ ...monthly, firstDate: '2027-04-03' }, '2027-12-04')).toEqual(['2028-01-03']);
  });

  it('calculates dates independently of daylight savings and rejects rollover dates', () => {
    expect(seriesDueDate('2028-02-28', 2)).toBe('2028-03-01');
    expect(seriesDueDate('2026-03-08', 365)).toBe('2027-03-08');
    expect(seriesDueDate('2026-11-01', 1)).toBe('2026-11-02');
    for (const date of ['', '0000-12-01', '2026-04-31', '2027-02-29', '2026-05-03T01:00:00Z', '2026-12-2']) {
      expect(seriesDates(profile, date)).toEqual([]);
      expect(seriesDates({ ...profile, firstDate: date }, '2026-06-01')).toEqual([]);
      expect(seriesDueDate(date, 1)).toBe('');
    }
    for (const offset of [-1, 0.5, Infinity, NaN]) expect(seriesDueDate('2026-12-19', offset)).toBe('');
  });
});

describe('private channel topic planning', () => {
  it('normalises formatting and Unicode consistently while keeping words and numbers distinct', () => {
    expect(seriesKey('  Earth’s  ＭＯＯＮ—Part 2!? ')).toBe(seriesKey("Earth's moon, part 2"));
    expect(seriesKey('Café\u200b')).toBe(seriesKey('cafe\u0301'));
    expect(seriesKey('星空！')).toBe('星空');
    expect(seriesKey('इतिहास')).toBe('इतिहास');
    expect(seriesKey('🌌 ‼️')).toBe('');
    expect(seriesKey('Part 1')).not.toBe(seriesKey('Part 2'));
    expect(seriesKey('Now here')).not.toBe(seriesKey('Nowhere'));
  });

  it('proposes distinct, editable angles without feeding previous order text or private notes into titles', () => {
    const first = seriesIdeas(profile, [], 8);
    expect(first).toHaveLength(8);
    expect(seriesIdeas(profile, [], 8)).toEqual(first);
    const used = first.map(topic => topic.toUpperCase() + '!!');
    const next = seriesIdeas(profile, [...used, 'Unrelated buyer draft'], 8);
    expect(next).toHaveLength(8);
    expect(new Set([...used, ...next].map(seriesKey)).size).toBe(16);
    for (const idea of [...first, ...next]) {
      expect(idea).toContain(profile.niche);
      expect(idea).not.toMatch(/telescope|Unrelated buyer draft/);
    }
    expect(seriesIdeas({ ...profile, niche: '' }, [], 8)).toEqual([]);
    expect(seriesIdeas(profile, [], 13)).toHaveLength(12);
    expect(seriesIdeas(profile, [], -1)).toEqual([]);
  });

  it('prioritises a preferred structure, rotates through subjects and safely handles replacement characters', () => {
    const mystery: SeriesProfile = {
      ...profile, niche: 'The $& symbol, zodiac signs, tides',
      direction: { structure: 'mystery', pace: 'auto', characters: '', visuals: '', narration: '', avoid: [] },
    };
    const ideas = seriesIdeas(mystery, [], 8);
    expect(ideas[0]).toBe('What is still unexplained about The $& symbol?');
    expect(ideas[1]).toContain('zodiac signs');
    expect(ideas[2]).toContain('tides');
    expect(seriesIdeas({ ...mystery, series: 'Voyager' }, [], 8)).not.toEqual(ideas);
  });
});

describe('series forecast', () => {
  it('splits proposals by quote month, keeps holds at full value and excludes skips and unrelated history', () => {
    const slot = (date: string, state: SeriesSlot['state'], estimateCents: number): SeriesSlot => ({
      id: date, date, topic: 'A previous idea', orderId: null, sequence: 1, state, estimateCents, dueDate: date, note: null,
    });
    const existing = [
      slot('2026-11-03', 'QUOTED', 8_000), slot('2026-12-13', 'PLANNED', 1_000),
      slot('2026-12-14', 'HELD', 1_000), slot('2026-12-17', 'SKIPPED', 7_000), slot('2027-01-01', 'QUOTED', 3_001),
    ];
    const planned = ['2027-01-02', '2026-12-26', '2026-12-19'].map(date => ({ date, topic: 'New idea ' + date }));
    expect(seriesForecast(planned, profile, 1_000, existing)).toEqual([
      { month: '2026-12', existingCents: 2_000, plannedCents: 2_000, remainingCents: 0, overBudget: false },
      { month: '2027-01', existingCents: 3_001, plannedCents: 1_000, remainingCents: -1, overBudget: true },
    ]);
    expect(seriesForecast([], profile, 1_000, existing)).toEqual([]);
    expect(seriesForecast(planned, { ...profile, shortsPerEpisode: 0 }, 1_000)).toEqual(seriesForecast(planned, profile, 1_000));
  });
});
