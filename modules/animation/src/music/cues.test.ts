import { HISTORY_ECONOMICS_SEED_RULES, MusicCue, MusicToneProfile, historyEconomicsGuide, type MusicTone } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { planMusicCues, purposeFromBeat, resolvePurposes, sceneTones, type CueScene, type CueTrack, type CueWord } from './cues.ts';

/**
 * The cue planner on synthetic videos of two genres — a history /
 * economics explainer (the seeded guide: never playful or novelty, a score)
 * and a kids' science channel that allows playful music wall-to-wall — plus
 * a true-crime-shaped one with dark tones.
 */

const history = historyEconomicsGuide('2026-11-30T00:00:00.000Z').musicTone;

/** Words every 400 ms (300 ms long) across [start, end), leaving the given gaps silent. */
function narration(start: number, end: number, gaps: [number, number][] = []): CueWord[] {
  const out: CueWord[] = [];
  for (let t = start; t + 300 <= end; t += 400) if (!gaps.some(([a, b]) => t + 300 > a && t < b)) out.push({ startMs: t, endMs: t + 300 });
  return out;
}

const track = (id: string, tones: MusicTone[], energy: number, durationMs = 180_000, extra: Partial<CueTrack> = {}): CueTrack => ({ id, tones, energy, durationMs, ...extra });

const LIBRARY: CueTrack[] = [
  track('zarathustra', ['dramatic', 'wonder'], 4),
  track('cello-suite', ['serious', 'curious'], 2),
  track('prelude-c', ['curious', 'wonder', 'serious'], 1),
  track('moonlight', ['melancholy', 'serious', 'tense'], 1, 353_000),
  track('valkyries', ['dramatic', 'tense'], 5),
  track('clair-de-lune', ['wonder', 'melancholy'], 1),
  track('grand-opening', ['playful', 'novelty'], 3),
  track('we-shop', ['playful', 'novelty'], 3),
  track('claimed-drama', ['dramatic'], 4, 180_000, { claimStatus: 'CLAIMED' }),
  track('disabled-drama', ['dramatic'], 4, 180_000, { enabled: false }),
];

/** A 3-minute history explainer: title, two sections of dense explanation, a turn, a reveal and an ending. */
const EXPLAINER: CueScene[] = [
  { id: 's1', startMs: 0, endMs: 8000, purpose: 'title' },
  { id: 's2', startMs: 8000, endMs: 30_000, purpose: 'explain', sectionKey: 'a' },
  { id: 's3', startMs: 30_000, endMs: 52_000, purpose: 'explain', sectionKey: 'a' },
  { id: 's4', startMs: 52_000, endMs: 62_000, purpose: 'section-start', sectionKey: 'b' },
  { id: 's5', startMs: 62_000, endMs: 95_000, purpose: 'explain', sectionKey: 'b' },
  { id: 's6', startMs: 95_000, endMs: 108_000, purpose: 'turn', sectionKey: 'b', mood: 'ominous, the market freezes' },
  { id: 's7', startMs: 108_000, endMs: 140_000, purpose: 'explain', sectionKey: 'b' },
  { id: 's8', startMs: 140_000, endMs: 152_000, purpose: 'reveal', sectionKey: 'c' },
  { id: 's9', startMs: 152_000, endMs: 165_000, purpose: 'explain', sectionKey: 'c' },
  { id: 's10', startMs: 165_000, endMs: 180_000, purpose: 'ending', sectionKey: 'c', mood: 'wistful' },
];
const EXPLAINER_WORDS = narration(2000, 178_000, [[0, 2000], [52_000, 54_000]]);

const cuts = (scenes: CueScene[]) => new Set(scenes.flatMap((s) => [s.startMs, s.endMs]));
const inScene = (scenes: CueScene[], ms: number) => scenes.find((s) => s.startMs <= ms && ms < s.endMs)!;

describe('scene purposes and tones', () => {
  it('maps storyboard beat functions to purposes', () => {
    expect(purposeFromBeat(['COLD_OPEN', 'STAKES'])).toBe('cold-open');
    expect(purposeFromBeat(['ORIENTATION', 'TURN'])).toBe('turn');
    expect(purposeFromBeat(['CONSEQUENCE'])).toBe('emotional');
    expect(purposeFromBeat(['INVESTIGATION'])).toBe('explain');
    expect(purposeFromBeat([])).toBeNull();
  });

  it('derives purposes from position and sections when the storyboard gives none', () => {
    const scenes: CueScene[] = [
      { id: 'a', startMs: 0, endMs: 1000, sectionKey: 'x' },
      { id: 'b', startMs: 1000, endMs: 2000, sectionKey: 'x' },
      { id: 'c', startMs: 2000, endMs: 3000, sectionKey: 'y' },
      { id: 'd', startMs: 3000, endMs: 4000, sectionKey: 'y', purpose: 'turn' },
      { id: 'e', startMs: 4000, endMs: 5000, sectionKey: 'y' },
    ];
    expect(resolvePurposes(scenes)).toEqual(['title', 'explain', 'section-start', 'turn', 'ending']);
  });

  it('never wants a tone the profile bans, and prefers the mood’s tone', () => {
    expect(sceneTones('title', null, history)).not.toContain('playful');
    expect(sceneTones('reveal', null, history)).not.toContain('novelty');
    expect(sceneTones('explain', 'a tense standoff', history)[0]).toBe('tense');
    expect(sceneTones('explain', 'silly and comic', history)).not.toContain('playful');
  });
});

describe('history explainer (score, never playful)', () => {
  const plan = planMusicCues({ scenes: EXPLAINER, words: EXPLAINER_WORDS, profile: history, tracks: LIBRARY });

  it('produces valid cues, each starting and ending on a scene cut', () => {
    expect(plan.cues.length).toBeGreaterThanOrEqual(4);
    const c = cuts(EXPLAINER);
    for (const cue of plan.cues) {
      expect(MusicCue.safeParse(cue).success).toBe(true);
      expect(c.has(cue.startMs), `cue start ${cue.startMs}`).toBe(true);
      expect(c.has(cue.endMs), `cue end ${cue.endMs}`).toBe(true);
      expect(cue.fadeInMs + cue.fadeOutMs).toBeLessThanOrEqual(cue.endMs - cue.startMs);
    }
    // In order, never overlapping.
    for (let i = 1; i < plan.cues.length; i++) expect(plan.cues[i]!.startMs).toBeGreaterThanOrEqual(plan.cues[i - 1]!.endMs);
  });

  it('scores the title, section change, turn, reveal and ending; dense explanation stays dry', () => {
    const scored = new Set(plan.cues.flatMap((c) => EXPLAINER.filter((s) => s.startMs >= c.startMs && s.endMs <= c.endMs).map((s) => s.id)));
    for (const id of ['s1', 's4', 's6', 's8', 's10']) expect(scored, id).toContain(id);
    for (const id of ['s2', 's3', 's5', 's7']) expect(scored, id).not.toContain(id);
    expect(plan.coverage).toBeLessThan(0.6);
    expect(plan.coverage).toBeGreaterThan(0.2);
  });

  it('opens with a feature cue and uses only tracks the guide allows', () => {
    const first = plan.cues[0]!;
    expect(first.startMs).toBe(0);
    expect(first.role).toBe('feature');
    expect(first.tone).toBe('dramatic');
    expect(first.trackId).toBe('zarathustra');
    for (const cue of plan.cues) {
      expect(['grand-opening', 'we-shop', 'claimed-drama', 'disabled-drama']).not.toContain(cue.trackId);
      expect(history.allowedTones).toContain(cue.tone);
    }
    expect(inScene(EXPLAINER, plan.cues.find((c) => c.tone === 'tense' || c.tone === 'dark')!.startMs).id).toBe('s6');
    expect(plan.cues.at(-1)!.tone).toBe('melancholy');
  });

  it('beds sit under speech; levels follow the guide', () => {
    expect(plan.cues.some((c) => c.role === 'bed')).toBe(true);
    expect(plan.levels).toEqual({ bedDbBelowVoice: 20, featureDbBelowVoice: 8 });
  });

  it('is deterministic', () => {
    const again = planMusicCues({ scenes: [...EXPLAINER].reverse(), words: [...EXPLAINER_WORDS].reverse(), profile: history, tracks: [...LIBRARY].reverse() });
    expect(again).toEqual(plan);
  });

  it('drops the least important cues to stay a score', () => {
    const tight = planMusicCues({ scenes: EXPLAINER, words: EXPLAINER_WORDS, profile: history, tracks: LIBRARY, options: { maxCoverage: 0.15 } });
    expect(tight.coverage).toBeLessThanOrEqual(0.15 + 1e-9);
    expect(tight.cues[0]!.startMs).toBe(0); // the title survives
    expect(tight.notes.some((n) => n.startsWith('dropped'))).toBe(true);
  });

  it('leaves a scene dry and says why when no eligible track has its tones', () => {
    const onlyPlayful = planMusicCues({ scenes: EXPLAINER, words: EXPLAINER_WORDS, profile: history, tracks: LIBRARY.filter((t) => t.tones.includes('playful')) });
    expect(onlyPlayful.cues).toEqual([]);
    expect(onlyPlayful.notes.some((n) => n.includes('no eligible track'))).toBe(true);
  });

  it('a short track ends its cue on the last cut it reaches', () => {
    const short = [track('blue-danube', ['dramatic', 'wonder'], 2, 42_000)];
    const scenes: CueScene[] = [
      { id: 'a', startMs: 0, endMs: 20_000, purpose: 'title' },
      { id: 'b', startMs: 20_000, endMs: 40_000, purpose: 'explain' },
      { id: 'c', startMs: 40_000, endMs: 60_000, purpose: 'explain' },
      { id: 'd', startMs: 60_000, endMs: 200_000, purpose: 'explain' },
    ];
    const p = planMusicCues({ scenes, words: [], profile: history, tracks: short, options: { maxCoverage: 1, minCueMs: 60_000 } });
    expect(p.cues[0]!.startMs).toBe(0);
    expect(p.cues[0]!.endMs).toBe(40_000);
  });
});

describe('kids science channel (playful allowed, wall-to-wall)', () => {
  const profile = MusicToneProfile.parse({ allowedTones: ['playful', 'curious', 'uplifting', 'wonder'], bannedTones: ['dark', 'tense'], wallToWall: true, underSpeechDbBelowVoice: 18, betweenSpeechDbBelowVoice: 6 });
  const scenes: CueScene[] = [
    { id: 'k1', startMs: 0, endMs: 5000, purpose: 'title' },
    { id: 'k2', startMs: 5000, endMs: 25_000, purpose: 'explain' },
    { id: 'k3', startMs: 25_000, endMs: 45_000, purpose: 'explain' },
    { id: 'k4', startMs: 45_000, endMs: 55_000, purpose: 'reveal' },
    { id: 'k5', startMs: 55_000, endMs: 70_000, purpose: 'explain', mood: 'tense countdown' },
    { id: 'k6', startMs: 70_000, endMs: 80_000, purpose: 'ending' },
  ];
  const plan = planMusicCues({ scenes, words: narration(0, 80_000), profile, tracks: LIBRARY });

  it('covers the whole video with music, on cuts', () => {
    expect(plan.coverage).toBe(1);
    expect(plan.cues[0]!.startMs).toBe(0);
    expect(plan.cues.at(-1)!.endMs).toBe(80_000);
    for (let i = 1; i < plan.cues.length; i++) expect(plan.cues[i]!.startMs).toBe(plan.cues[i - 1]!.endMs);
  });

  it('uses playful tracks and never a banned tone', () => {
    expect(plan.cues.some((c) => c.tone === 'playful')).toBe(true);
    for (const c of plan.cues) {
      expect(['dark', 'tense']).not.toContain(c.tone);
      expect(['moonlight', 'valkyries']).not.toContain(c.trackId); // they carry a banned tone
    }
    expect(plan.levels).toEqual({ bedDbBelowVoice: 18, featureDbBelowVoice: 6 });
  });

  it('continues a reused track where it left off', () => {
    const byTrack = new Map<string, number[]>();
    for (const c of plan.cues) byTrack.set(c.trackId, [...(byTrack.get(c.trackId) ?? []), c.offsetMs]);
    for (const offsets of byTrack.values()) for (let i = 1; i < offsets.length; i++) expect(offsets[i]).toBeGreaterThan(offsets[i - 1]!);
  });
});

describe('true crime (dark tones, a score)', () => {
  const profile = MusicToneProfile.parse({ allowedTones: ['dark', 'tense', 'serious', 'melancholy'], bannedTones: ['playful', 'novelty', 'uplifting'] });
  const tracks = [track('drone', ['dark', 'tense'], 2), track('pulse', ['tense'], 4), track('elegy', ['melancholy', 'serious'], 1)];
  const scenes: CueScene[] = [
    { id: 'c1', startMs: 0, endMs: 12_000, purpose: 'cold-open' },
    { id: 'c2', startMs: 12_000, endMs: 60_000, purpose: 'explain' },
    { id: 'c3', startMs: 60_000, endMs: 75_000, purpose: 'tension' },
    { id: 'c4', startMs: 75_000, endMs: 120_000, purpose: 'explain' },
    { id: 'c5', startMs: 120_000, endMs: 132_000, purpose: 'emotional' },
  ];
  it('opens tense, scores tension and the emotional close, keeps explanation dry', () => {
    const plan = planMusicCues({ scenes, words: narration(0, 132_000, [[0, 6000]]), profile, tracks });
    expect(plan.cues.map((c) => [c.startMs, c.endMs, c.tone])).toEqual([
      [0, 12_000, 'tense'],
      [60_000, 75_000, 'tense'],
      [120_000, 132_000, 'melancholy'],
    ]);
    expect(plan.cues[0]!.role).toBe('feature');
    expect(plan.cues[2]!.trackId).toBe('elegy');
  });
});

describe('the seeded history guide', () => {
  it('carries the two review-note rules', () => {
    const g = historyEconomicsGuide('2026-11-30T00:00:00.000Z');
    expect(g.rules.map((r) => r.id)).toEqual(HISTORY_ECONOMICS_SEED_RULES.map((r) => r.id));
    expect(g.musicTone.bannedTones).toEqual(['playful', 'novelty']);
    expect(g.visualStyle.bannedLooks).toEqual(['photoreal', 'oil painting', '3D render']);
  });
});
