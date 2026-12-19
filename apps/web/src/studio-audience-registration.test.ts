import {
  anthologyDemo, audienceTemplate, type AudienceBook,
} from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { addObservation, registerFromForm } from './studio-audience-registration.tsx';

function form(values: Record<string, string | undefined>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) data.set(key, value);
  return data;
}

const fields = {
  format: 'episode', upload: 'pilot', title: '  The crossing  ', publishedAt: '2026-12-01T10:00:00+10:00',
  master: 'A'.repeat(64), runtime: '1815.125', cost: '153.50', opening: '  Title flash  ', thumbnail: 'Portrait',
};
const empty: AudienceBook = { ...audienceTemplate('harbour', '2026-12-19T00:00:00Z'), source: 'demo' };
const episode = () => registerFromForm(empty, form(fields));
const intake = (values: Record<string, string | undefined>) => form({ window: '168', views: '550', ...values });

describe('manual audience registration', () => {
  it('normalises a publication timestamp, millisecond duration, exact cents and feature labels', () => {
    expect(episode().videos).toEqual([{
      id: 'pilot', format: 'episode', title: 'The crossing', publishedAt: '2026-12-01T00:00:00.000Z',
      masterSha256: 'a'.repeat(64), durationMs: 1_815_125, costCents: 15350, parentId: null,
      features: { opening: 'Title flash', thumbnail: 'Portrait' }, snapshots: [], segments: [],
    }]);
    expect(empty.videos).toEqual([]);
    expect(registerFromForm(empty, form({ ...fields, cost: '0' })).videos[0]!.costCents).toBe(0);
    expect(registerFromForm(empty, form({ ...fields, cost: '' })).videos[0]!.costCents).toBeNull();
  });

  it('can use an inspection for the exact master, retaining segment timings without private review notes', () => {
    const { candidate } = anthologyDemo();
    const inspection = JSON.stringify(candidate);
    const row = { ...fields, runtime: '', master: '' };
    const video = registerFromForm(empty, form(row), inspection).videos[0]!;
    expect(video.masterSha256).toBe(candidate.media.sha256);
    expect(video.durationMs).toBe(candidate.media.durationMs);
    expect(video.segments).toEqual(candidate.segments.map(({ id, kind, title, startMs, durationMs }) =>
      ({ id, kind, title, startMs, durationMs })));
    expect(JSON.stringify(video)).not.toMatch(/observed|reviewer|appearances|audioCueMs/);
    for (const mismatch of [{ format: 'short' }, { runtime: '1800' }, { master: fields.master }]) {
      expect(() => registerFromForm(empty, form({ ...row, ...mismatch }), inspection)).toThrow();
    }
    expect(() => registerFromForm({ ...empty, source: 'measured' }, form(row), inspection)).toThrow();
  });

  it('rejects ambiguous amounts, excessive precision, invalid dates and duplicate or unknown identities', () => {
    for (const invalid of [{ cost: '5.123' }, { cost: '1e2' }, { cost: '-1' }, { cost: '1,234' },
      { runtime: '0' }, { runtime: '42.0005' }, { publishedAt: 'tomorrow' }, { publishedAt: '2026-12-20T18:00Z' }]) {
      expect(() => registerFromForm(empty, form({ ...fields, ...invalid }))).toThrow();
    }
    expect(() => registerFromForm(episode(), form(fields))).toThrow();
    expect(() => registerFromForm(empty, form({ ...fields, format: 'short', parentId: 'absent' }))).toThrow();
  });

  it('combines a metric row with percentage and fractional-second retention points without overwriting', () => {
    const book = episode();
    const values = intake({ impressions: '4000', ctrPercent: '6.25', watchSeconds: '300000', subscribers: '-3',
      curve: '0, 103.5%\r\n  15.125 92.01 \n\n30,88%' });
    const saved = addObservation(book, book.videos[0]!, values);
    expect(book.videos[0]!.snapshots).toEqual([]);
    expect(saved.videos[0]!.snapshots).toMatchObject([{
      ageHours: 168, views: 550, impressions: 4000, ctrBps: 625, subscribers: -3, watchSeconds: 300000,
      engagedViews: null, linkShown: null, linkClicks: null,
      retention: [{ atMs: 0, depthBps: 10350 }, { atMs: 15125, depthBps: 9201 }, { atMs: 30000, depthBps: 8800 }],
    }]);
    expect(addObservation(saved, saved.videos[0]!, values)).toEqual(saved);
    expect(() => addObservation(saved, saved.videos[0]!, intake({ views: '551' }))).toThrow();
    expect(() => addObservation(saved, saved.videos[0]!, intake({ curve: '30,87%' }))).toThrow();
  });

  it('accepts link counts on a child Short and refuses attribution or engagement outside the denominators', () => {
    const book = registerFromForm(episode(), form({
      ...fields, upload: 'clip', format: 'short', master: 'b'.repeat(64), runtime: '38', parentId: 'pilot',
    }));
    const video = book.videos[1]!;
    const values = { engagedViews: '315', linkShown: '128', linkClicks: '8' };
    const saved = addObservation(book, video, intake(values));
    expect(saved.videos[1]!.snapshots).toMatchObject([{ engagedViews: 315, linkShown: 128, linkClicks: 8 }]);
    expect(saved.videos[0]!.snapshots).toEqual([]);
    for (const bad of [{ linkClicks: '129' }, { engagedViews: '551' }, { curve: '38.001,90' }]) {
      expect(() => addObservation(book, video, intake({ ...values, ...bad }))).toThrow();
    }
    expect(() => addObservation(book, book.videos[0]!, intake({ linkShown: '2', linkClicks: '1' }))).toThrow();
  });

  it('refuses premature windows, invalid curves and conflicting measurements as a whole', () => {
    const book = episode();
    for (const bad of [{ window: '720' }, { window: '12' }, { views: '1e4' }, { impressions: '5,000' },
      { curve: '0,100\nbad' }, { curve: '0,100\n0,99' }, { curve: '0,84.123%' }, { curve: '30.0001,65' }]) {
      expect(() => addObservation(book, book.videos[0]!, intake(bad))).toThrow();
    }
    expect(book.videos[0]!.snapshots).toEqual([]);
  });
});
