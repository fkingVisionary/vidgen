import { describe, expect, it } from 'vitest';
import {
  anthologyDemo, compareAnthology, maxAnthologyBytes, parseAnthologyCut, parseAnthologyJson, scoreAnthology,
  type AnthologyCut,
} from './studio-anthology.ts';

const allow = ['story-3'];
const part = (cut: AnthologyCut, id: string) => cut.segments.find(s => s.id === id)!;

// Test-only measurements. Never read a production export.
function measured() {
  const { baseline, candidate } = anthologyDemo();
  for (const cut of [baseline, candidate]) {
    cut.source = 'measured';
    cut.episodeId = 'test-episode';
    cut.reviewer = 'Independent observation';
    cut.media.sha256 = (cut === baseline ? 'a' : 'b').repeat(64);
    cut.segments.forEach((s, i) => { s.sha256 = (i + 1).toString(16).repeat(64); });
  }
  part(candidate, 'story-3').sha256 = 'f'.repeat(64);
  candidate.previousSha256 = baseline.media.sha256;
  return { baseline, candidate };
}

function assemble(cut: AnthologyCut) {
  let t = 0;
  for (const s of cut.segments) {
    s.startMs = t;
    s.cutMs = t;
    if (s.chapterTitle) s.chapterMs = t;
    t += s.durationMs;
  }
  cut.media.durationMs = cut.media.audioEndMs = cut.media.videoEndMs = t;
  return cut;
}

describe('anthology verification', () => {
  it('tracks relative evidence through an isolated repair without advancing synthetic cuts', () => {
    const { baseline, candidate } = anthologyDemo();
    const review = compareAnthology(baseline, candidate, allow);
    expect(review.baseline).toMatchObject({ status: 'FAIL', eligible: false, cut: { media: { durationMs: 1800000 } } });
    expect(review.baseline.findings.map(f => f.segmentId)).toEqual(Array(4).fill('story-3'));
    expect(review.candidate).toMatchObject({
      status: 'PASS', eligible: false, metrics: { observed: 32, planned: 32 },
      cut: { media: { durationMs: 1815000 } },
    });
    expect(review.changed).toEqual(allow);
    expect(review.shifted).toEqual(['bridge-3', 'story-4', 'bridge-4', 'story-5', 'conclusion']);
    expect(review.candidate.segments.filter(s => s.shiftMs).every(s => s.shiftMs === 15000 && !s.changed)).toBe(true);
    expect(compareAnthology(baseline, candidate).candidate.status).toBe('FAIL');
    expect(scoreAnthology(candidate)).toMatchObject({ status: 'REVIEW', eligible: false });
    candidate.source = 'measured';
    candidate.previousSha256 = null;
    expect(scoreAnthology(candidate)).toMatchObject({ status: 'FAIL', eligible: false });
  });

  it('allows a complete measured revision, holding a second changed segment or unexplained shift', () => {
    const { baseline, candidate } = measured();
    expect(compareAnthology(baseline, candidate, allow).candidate.eligible).toBe(true);
    const bridge = part(candidate, 'bridge-3');
    const original = bridge.sha256;
    bridge.sha256 = 'e'.repeat(64);
    expect(compareAnthology(baseline, candidate, allow)).toMatchObject({
      unexpected: ['bridge-3'], candidate: { status: 'FAIL', eligible: false },
    });
    bridge.sha256 = original;
    bridge.durationMs += 1000;
    expect(compareAnthology(baseline, assemble(candidate), allow)).toMatchObject({
      unexpected: ['bridge-3'], candidate: { status: 'FAIL' },
    });
    expect(compareAnthology(baseline, candidate, [...allow, 'bridge-3']).candidate.status).toBe('FAIL');
  });

  it('does not mistake a stale marker for an authorised move to the preceding bridge', () => {
    const { baseline, candidate } = measured();
    part(candidate, 'story-3').durationMs -= 5000;
    assemble(candidate);
    const story = part(candidate, 'story-4');
    story.chapterMs = part(baseline, 'story-4').chapterMs;
    expect(story.chapterMs).toBe(part(candidate, 'bridge-3').startMs);
    expect(compareAnthology(baseline, candidate, allow)).toMatchObject({
      unexpected: ['story-4'], candidate: { status: 'FAIL' },
    });
    part(baseline, 'story-4').chapterMs = part(baseline, 'bridge-3').startMs;
    expect(compareAnthology(baseline, candidate, allow).candidate.status).toBe('PASS');
  });

  it('supports six uneven stories, folded bridge chapters and a separate conclusion', () => {
    const { candidate } = measured();
    candidate.previousSha256 = null;
    const sixth = { ...part(candidate, 'story-1') };
    Object.assign(sixth, { id: 'story-6', title: 'Sixth', chapterTitle: 'Sixth', sha256: '1a'.repeat(32) });
    const bridge = { ...part(candidate, 'bridge-1'), id: 'bridge-5', sha256: '1b'.repeat(32) };
    candidate.segments.splice(-1, 0, bridge, sixth);
    const end = candidate.segments.at(-1)!;
    end.chapterTitle = end.title;
    candidate.media.chapterCount = 8;
    assemble(candidate);
    sixth.chapterMs = bridge.startMs;
    expect(scoreAnthology(candidate)).toMatchObject({ status: 'PASS', eligible: true });
    candidate.media.chapterCount--;
    expect(scoreAnthology(candidate).status).toBe('FAIL');
    end.chapterMs = end.chapterTitle = null;
    expect(scoreAnthology(candidate).status).toBe('PASS');
  });

  it('checks the Intro chapter, story title and timestamp against the observed cut', () => {
    const cut = measured().candidate;
    cut.previousSha256 = null;
    const cold = part(cut, 'cold');
    cold.chapterMs = 1;
    expect(scoreAnthology(cut).status).toBe('FAIL');
    cold.chapterMs = 0;
    cold.chapterTitle = 'Cold open';
    expect(scoreAnthology(cut).status).toBe('FAIL');
    cold.chapterTitle = 'Intro';
    const story = part(cut, 'story-2');
    story.chapterMs = story.startMs + 501;
    expect(scoreAnthology(cut).status).toBe('REVIEW');
    story.chapterMs = story.startMs + 1001;
    expect(scoreAnthology(cut).status).toBe('FAIL');
    story.chapterMs = story.startMs;
    story.chapterTitle = 'Wrong story';
    expect(scoreAnthology(cut).status).toBe('FAIL');
    story.chapterTitle = story.title;
    story.cutMs = story.startMs + 501;
    expect(scoreAnthology(cut).status).toBe('FAIL');
  });

  it('checks every framing duration and the 25 to 36 minute runtime separately', () => {
    for (const [id, ms] of [['cold', 5001], ['intro', 14999], ['story-1', 420001], ['bridge-4', 4999], ['conclusion', 90001]] as const) {
      const cut = measured().candidate;
      part(cut, id).durationMs = ms;
      part(cut, id).appearances.forEach((a, i) => { a.atMs = i * 1000; });
      expect(scoreAnthology(assemble(cut)).findings).toContainEqual(
        expect.objectContaining({ segmentId: id, check: 'format', status: 'FAIL' }),
      );
    }
    for (const duration of [240000, 420000]) {
      const cut = measured().candidate;
      for (const s of cut.segments.filter(s => s.kind === 'story')) {
        s.durationMs = duration;
        s.appearances.forEach((a, i) => { a.atMs = i * duration / 4; });
      }
      const result = scoreAnthology(assemble(cut));
      expect(result.status).toBe('FAIL');
      expect(result.findings.some(f => f.check === 'format')).toBe(false);
      expect(result.findings.some(f => f.check === 'runtime')).toBe(true);
    }
  });

  it('requires a reviewer, fingerprints, independent cut and cue observations, and sufficient appearance coverage', () => {
    const { baseline, candidate } = measured();
    candidate.reviewer = null;
    part(baseline, 'story-4').sha256 = null;
    for (const cut of [baseline, candidate]) {
      part(cut, 'story-2').appearances.length = 1;
      part(cut, 'intro').appearances = [];
    }
    part(candidate, 'conclusion').audioCueMs = null;
    part(candidate, 'bridge-1').cutMs = null;
    const report = compareAnthology(baseline, candidate, allow).candidate;
    expect(report).toMatchObject({ status: 'REVIEW', eligible: false, metrics: { cumulativeDriftMs: null } });
    expect(new Set(report.findings.map(f => f.check))).toEqual(new Set(['evidence', 'isolation', 'continuity', 'sync', 'boundary']));
  });

  it('distinguishes cue drift across the episode, track drift and cues outside a segment', () => {
    const cut = measured().candidate;
    cut.previousSha256 = null;
    part(cut, 'cold').audioCueMs = 920;
    part(cut, 'conclusion').audioCueMs = 1080;
    expect(scoreAnthology(cut)).toMatchObject({ status: 'FAIL', metrics: { cumulativeDriftMs: 160, maxDriftMs: 80 } });
    part(cut, 'cold').audioCueMs = 1000;
    expect(scoreAnthology(cut).status).toBe('PASS');
    cut.media.audioEndMs += 151;
    expect(scoreAnthology(cut).status).toBe('FAIL');
    cut.media.audioEndMs -= 151;
    const bridge = part(cut, 'bridge-1');
    bridge.visualCueMs = bridge.audioCueMs = bridge.durationMs;
    expect(scoreAnthology(cut).status).toBe('FAIL');
  });

  it('requires matching lineage, an unmodified reference plan and explicit change approvals', () => {
    const { baseline, candidate } = measured();
    for (const ids of [['missing'], ['story-3', 'story-3']]) {
      expect(() => compareAnthology(baseline, candidate, ids)).toThrow(/authorised/);
    }
    expect(() => compareAnthology(baseline, { ...candidate, episodeId: 'other' })).toThrow(/same episode/);
    expect(() => compareAnthology(baseline, { ...candidate, source: 'demo' })).toThrow(/source/);
    expect(() => compareAnthology(baseline, { ...candidate, version: baseline.version })).toThrow(/different/);
    for (const previousSha256 of [null, '2'.repeat(64), candidate.media.sha256]) {
      expect(compareAnthology(baseline, { ...candidate, previousSha256 }, allow).candidate.status).toBe('FAIL');
    }
    part(candidate, 'story-3').appearances.pop();
    expect(() => compareAnthology(baseline, candidate, allow)).toThrow(/reference/);
  });

  it('keeps character references across segments, allows story-only roles, and questions changed notes on identical bytes', () => {
    const { baseline, candidate } = measured();
    for (const cut of [baseline, candidate]) {
      for (const s of cut.segments.filter(s => s.kind === 'story')) {
        s.appearances.push({ atMs: 400, scope: 'story', character: 'Guest', expected: s.id, observed: s.id });
      }
    }
    const intro = part(baseline, 'intro').appearances[0]!;
    intro.observed = 'blue';
    expect(compareAnthology(baseline, candidate, allow).candidate.status).toBe('REVIEW');
    intro.expected = 'blue';
    expect(() => parseAnthologyCut(baseline)).toThrow(/Conflicting/);
    intro.scope = 'story';
    expect(() => parseAnthologyCut(baseline)).toThrow(/scope/);
    const s = part(candidate, 'story-2');
    s.appearances.push({ ...s.appearances[0]!, character: 'FERN' });
    expect(() => parseAnthologyCut(candidate)).toThrow(/Duplicate/);
  });

  it('rejects missing, duplicated, disconnected, swapped or oversized data without echoing input', () => {
    const cut = anthologyDemo().baseline;
    expect(parseAnthologyJson(JSON.stringify(cut))).toEqual(cut);
    expect(() => parseAnthologyJson('{')).toThrow(/JSON/);
    expect(() => parseAnthologyJson('é'.repeat(maxAnthologyBytes / 2 + 1))).toThrow(/1 MiB/);
    expect(() => parseAnthologyCut({ ...cut, sensitive: true })).toThrow(/^Use the complete/);
    part(cut, 'cold').startMs = 1;
    expect(() => parseAnthologyCut(cut)).toThrow(/gaps/);
    part(cut, 'cold').startMs = 0;
    part(cut, 'intro').id = 'COLD';
    expect(() => parseAnthologyCut(cut)).toThrow(/unique/);
    cut.segments.splice(1, 1);
    expect(() => parseAnthologyCut(cut)).toThrow(/bridge/);
    cut.segments.splice(1, 1);
    expect(() => parseAnthologyCut(cut)).toThrow(/five or six/);
  });
});
