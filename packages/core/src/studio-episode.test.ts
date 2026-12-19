import { describe, expect, it } from 'vitest';
import {
  compareEpisodes, episodeDemo, episodeTemplate, maxEpisodeBytes, parseEpisodeJson, parseEpisodeRun, scoreEpisode,
} from './studio-episode.ts';

// Test-only stand-in for the structure of an inspected master. No release,
// external media, clock, queue, storage or live editor is involved.
function observed(version = 'cut-1') {
  const run = episodeDemo('candidate');
  run.source = 'measured';
  run.episodeId = 'test-series';
  run.version = version;
  run.revision = null;
  run.reviewer = 'Independent reader';
  run.media!.sha256 = 'a'.repeat(64);
  run.stories.forEach((s, i) => { s.sha256 = (i + 1).toString().repeat(64); });
  return run;
}

describe('full episode evidence', () => {
  it('models five stories in 30 minutes, without elevating a demo or a blank plan to a release', () => {
    const plan = episodeTemplate();
    expect(plan.stories.map(s => s.startMs)).toEqual([0, 360_000, 720_000, 1080_000, 1440_000]);
    expect(scoreEpisode(plan)).toMatchObject({ eligible: false, status: 'REVIEW', metrics: { observed: 0, maxDriftMs: null } });
    const base = episodeDemo('baseline');
    const cut = episodeDemo('candidate');
    const report = compareEpisodes(base, cut, ['story-3']);
    expect(report.baseline).toMatchObject({ eligible: false, status: 'FAIL' });
    expect(report.candidate).toMatchObject({ eligible: false, status: 'PASS', metrics: { observed: 20, planned: 20 } });
    expect(report.candidate.stories.at(-1)!.endMs).toBe(1_800_000);
    expect(report).toMatchObject({ improved: ['story-3'], changed: ['story-3'], regressed: [], unexpected: [] });
    cut.source = 'measured';
    cut.revision = null;
    expect(scoreEpisode(cut)).toMatchObject({ eligible: false, status: 'FAIL' });
  });

  it('flags modifications outside the authorised story, even when timing and looks pass', () => {
    const base = episodeDemo('baseline');
    const cut = episodeDemo('candidate');
    expect(scoreEpisode(cut)).toMatchObject({ status: 'REVIEW' });
    expect(compareEpisodes(base, cut).unexpected).toEqual(['story-3']);
    expect(compareEpisodes(base, cut).candidate.status).toBe('FAIL');
    expect(compareEpisodes(base, episodeDemo('regression'), ['story-3'])).toMatchObject({
      improved: ['story-3'], regressed: ['story-5'], unexpected: ['story-5'],
    });
    cut.stories[4]!.sha256 = 'e'.repeat(64);
    const denied = compareEpisodes(base, cut, ['story-3']);
    expect(denied.candidate.findings).toEqual([expect.objectContaining({ storyId: 'story-5', check: 'isolation' })]);
    expect(() => compareEpisodes(base, { ...cut, allowed: ['story-5'] })).toThrow();
    expect(() => compareEpisodes(base, cut, ['story-8'])).toThrow();
    expect(() => compareEpisodes(base, cut, ['story-3', 'story-3'])).toThrow();
  });

  it('anchors revisions to prior bytes, planned reference checks and matching source', () => {
    const base = observed();
    const cut = observed('cut-2');
    cut.revision = { version: base.version, sha256: base.media!.sha256 };
    expect(compareEpisodes(base, cut).candidate).toMatchObject({ status: 'PASS', eligible: true });
    cut.stories[2]!.sha256 = 'f'.repeat(64);
    expect(compareEpisodes(base, cut, ['story-3']).candidate.status).toBe('FAIL');
    cut.media!.sha256 = 'd'.repeat(64);
    expect(compareEpisodes(base, cut, ['story-3']).candidate.eligible).toBe(true);
    cut.revision.sha256 = 'b'.repeat(64);
    expect(() => compareEpisodes(base, cut)).toThrow(/different baseline/);
    cut.revision = null;
    cut.stories[1]!.appearances.pop();
    expect(() => compareEpisodes(base, cut)).toThrow(/approved episode/);
    expect(() => compareEpisodes(base, episodeDemo('candidate'))).toThrow(/approved episode/);
    expect(() => compareEpisodes(base, base)).toThrow(/different version/);
  });

  it('requires a second look when a correction changes the notes but leaves the same story bytes', () => {
    const base = observed();
    base.stories[2]!.appearances[1]!.observed = 'purple coat';
    const candidate = observed('cut-2');
    const report = compareEpisodes(base, candidate, ['story-3']);
    expect(report.candidate).toMatchObject({ eligible: false, status: 'REVIEW' });
    expect(report.candidate.findings[0]).toMatchObject({ check: 'evidence', storyId: 'story-3' });
    candidate.episodeId = 'fixture-harbour';
    expect(scoreEpisode(candidate).eligible).toBe(false);
  });

  it('isolates story-scoped looks while carrying episode references across long gaps', () => {
    const cut = observed();
    for (const s of cut.stories) {
      s.appearances.push({
        character: 'Guide', atMs: s.startMs + 3000, scope: 'story', expected: s.id, observed: s.id,
      });
    }
    expect(scoreEpisode(cut).eligible).toBe(true);
    const returning = cut.stories.at(-1)!.appearances[3]!;
    returning.observed = 'different coat';
    expect(scoreEpisode(cut).findings).toEqual([expect.objectContaining({
      storyId: 'story-5', atMs: 1_770_000, check: 'continuity', status: 'FAIL',
    })]);
    returning.expected = 'different coat';
    expect(() => scoreEpisode(cut)).toThrow(/Conflicting/);
    returning.scope = 'story';
    expect(() => scoreEpisode(cut)).toThrow(/consistent scope/);
  });

  it('checks observed cuts independently of embedded chapter offsets, titles and total count', () => {
    const cut = observed();
    const s = cut.stories[1]!;
    s.chapterMs = s.cutMs = s.startMs + 501;
    expect(scoreEpisode(cut).stories[1]).toMatchObject({ status: 'FAIL', cutErrorMs: 501, chapterErrorMs: 0 });
    s.cutMs = s.startMs;
    expect(scoreEpisode(cut).status).toBe('REVIEW');
    s.chapterMs = s.startMs + 1001;
    expect(scoreEpisode(cut).status).toBe('FAIL');
    s.chapterMs = s.startMs;
    s.chapterTitle = 'A different story';
    expect(scoreEpisode(cut).status).toBe('FAIL');
    s.chapterTitle = s.title;
    cut.media!.chapterCount++;
    expect(scoreEpisode(cut).status).toBe('FAIL');
  });

  it('separates packet alignment from cumulative content drift even when endpoints appear valid', () => {
    const cut = observed();
    const first = cut.stories[0]!;
    const last = cut.stories.at(-1)!;
    first.audioCueMs = first.visualCueMs! - 80;
    last.audioCueMs = last.visualCueMs! + 80;
    const report = scoreEpisode(cut);
    expect(report).toMatchObject({ status: 'FAIL', metrics: { maxDriftMs: 80, cumulativeDriftMs: 160 } });
    expect(report.stories.every(s => s.status === 'PASS')).toBe(true);
    first.audioCueMs = first.visualCueMs;
    expect(scoreEpisode(cut).status).toBe('PASS');
    last.audioMs = last.videoMs! - 81;
    expect(scoreEpisode(cut).status).toBe('REVIEW');
    last.audioMs = last.videoMs! - 151;
    expect(scoreEpisode(cut)).toMatchObject({ status: 'FAIL', metrics: { maxDriftMs: 151 } });
  });

  it('does not infer perfect coverage from missing cues, sparse observations or missing bytes', () => {
    const cut = observed();
    const first = cut.stories[0]!;
    first.appearances[2]!.observed = null;
    first.audioCueMs = null;
    cut.stories[1]!.sha256 = null;
    cut.stories[2]!.appearances.length = 1;
    cut.reviewer = cut.version.toUpperCase();
    const report = scoreEpisode(cut);
    expect(report).toMatchObject({ status: 'REVIEW', eligible: false, metrics: {
      cumulativeDriftMs: null, planned: 17, observed: 16,
    } });
    expect(new Set(report.findings.map(f => f.check))).toEqual(new Set(['sync', 'continuity', 'isolation', 'evidence']));
  });

  it('accepts a shorter complete cut and catches track duration problems', () => {
    const cut = observed();
    cut.stories.length = 2;
    cut.targetMs = 720_000;
    cut.media!.chapterCount = 2;
    cut.media!.durationMs = cut.media!.videoEndMs = cut.media!.audioEndMs = cut.targetMs;
    expect(scoreEpisode(cut).status).toBe('PASS');
    cut.media!.audioEndMs -= 610;
    expect(scoreEpisode(cut).status).toBe('FAIL');
  });

  it('rejects malformed or overlarge files without copying untrusted text into error messages', () => {
    expect(() => parseEpisodeJson('{')).toThrow(/JSON/);
    expect(() => parseEpisodeJson('é'.repeat(maxEpisodeBytes / 2 + 1))).toThrow(/1 MiB/);
    const cut = observed();
    expect(parseEpisodeJson(JSON.stringify(cut))).toEqual(cut);
    expect(() => parseEpisodeRun({ ...cut, 'PRIVATE-ID': true })).toThrow(/^Use a valid studio-episode-v1/);
    cut.stories[1]!.id = cut.stories[0]!.id;
    expect(() => parseEpisodeRun(cut)).toThrow(/unique ID/);
    cut.stories[1]!.id = 'story-2';
    cut.stories[2]!.appearances[0]!.atMs = cut.stories[3]!.startMs;
    expect(() => parseEpisodeRun(cut)).toThrow(/outside/);
  });
});
