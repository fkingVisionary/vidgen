import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NARRATOR_REST_FACE, NewChannelGuideContent, RenderSpec, RenderStageParams, presenterMascotFilesIn, type ChannelNarrator, type PresenterBeat, type RenderNarrator } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { spritesOf } from './motion.ts';
import { narrate, planNarrator, SENTENCE_FACES, sentenceEnds, sentenceFace, withSentenceFaces } from './narrator.ts';
import { planScenes } from './plan.ts';
import { assembleSpec, sentencesOf, timelineCaptionWords, type SpecScene } from './spec.ts';
import type { CastIndex, StageWord } from './types.ts';

/**
 * The living narrator, planned (SW-031): the narration's sentences on the
 * video's timeline (from the words as the script writes them), his face at
 * rest following each sentence's emotion, and the sentence ends the renderer
 * settles him at. Without the profile's narrator.motion 'living' the track and
 * the spec are what they were.
 */

const NARRATOR: ChannelNarrator = { targetCoverage: 0.75, minCoverage: 0.6, height: 0.42, maxAwayMs: 15_000 };
const LIVING: ChannelNarrator = { ...NARRATOR, motion: 'living' };

describe('the sentences', () => {
  const w = (text: string, startMs: number) => ({ text, startMs, endMs: startMs + 300 });

  it('end at a full stop, a question or an exclamation mark (closing quotes kept), and a last one may end without a mark', () => {
    expect(sentencesOf([w('Later', 0), w('tales', 400), w('said', 800), w('so.', 1200), w('The', 2000), w('records?', 2400), w('"Never!"', 3000), w('And', 4000), w('then', 4400)])).toEqual([
      { startMs: 0, endMs: 1500, mark: '.' },
      { startMs: 2000, endMs: 2700, mark: '?' },
      { startMs: 3000, endMs: 3300, mark: '!' },
      { startMs: 4000, endMs: 4700, mark: null },
    ]);
    expect(sentencesOf([])).toEqual([]);
    expect(sentenceEnds(sentencesOf([w('One.', 0), w('Two', 400), w('three', 800)]))).toEqual([300]);
  });

  it("are on the assembled spec's timeline, from the written words", () => {
    const words: StageWord[] = [
      { id: 'w0', text: 'Fifteen', startMs: 0, endMs: 300 },
      { id: 'w1', text: 'died', startMs: 400, endMs: 700, written: 'died.' },
      { id: 'w2', text: 'Really', startMs: 900, endMs: 1200, written: 'Really?' },
    ];
    const scenes: SpecScene[] = [{ id: 's1', shotKey: null, startMs: 0, endMs: 1500, template: 'motion', params: { kind: 'title', text: 'x' } }];
    const a = assembleSpec({ scenes, shots: [], words, title: { text: 'T', subtitle: null }, width: 1280, height: 720, titleMs: 1000 });
    // The spec's caption words are these words; the assembled spec itself is as it was (no new field: the goldens).
    expect(timelineCaptionWords(words, a.offsetMs, a.spec.durationMs)).toEqual(a.spec.captions!.words);
    expect(Object.keys(a).sort()).toEqual(['cueScenes', 'offsetMs', 'spec', 'timelineWords']);
    expect(sentencesOf(timelineCaptionWords(words, a.offsetMs, a.spec.durationMs))).toEqual([
      { startMs: 1000, endMs: 1700, mark: '.' },
      { startMs: 1900, endMs: 2200, mark: '?' },
    ]);
  });
});

describe('a face for each sentence', () => {
  it("follows the line's emotion with an existing face that talks; a neutral question is skeptical, never a grin in a somber story", () => {
    expect(Object.values(SENTENCE_FACES).every((f) => f === 'rest' || ['excited', 'shocked', 'thinking', 'investigating', 'skeptical', 'default'].includes(f))).toBe(true);
    expect(sentenceFace('CURIOUS', '.', 'default')).toBe('investigating');
    expect(sentenceFace('SOMBER', '.', 'default')).toBe('thinking');
    expect(sentenceFace('NEUTRAL', '.', 'default')).toBe('default');
    expect(sentenceFace('NEUTRAL', '?', 'default')).toBe('skeptical');
    expect(sentenceFace('NEUTRAL', '!', 'default')).toBe('excited');
    expect(sentenceFace('NEUTRAL', '!', NARRATOR_REST_FACE.somber)).toBe('thinking');
    expect(sentenceFace(null, null, 'default')).toBe('default');
  });

  it('changes only while he is at rest, in the pause between two sentences; a reaction is never touched', () => {
    const track: PresenterBeat[] = [
      { fromMs: 0, expression: 'default', pose: 'front' },
      { fromMs: 4000, expression: 'shocked', pose: 'shocked' },
      { fromMs: 6500, expression: 'default', pose: 'front' },
    ];
    const sentences = [
      { startMs: 500, endMs: 2000, mark: '.' as const, emotion: 'NEUTRAL' as const },
      { startMs: 2400, endMs: 3600, mark: '?' as const, emotion: 'NEUTRAL' as const },
      { startMs: 3900, endMs: 6000, mark: '.' as const, emotion: 'TENSE' as const },
      { startMs: 6600, endMs: 8000, mark: '.' as const, emotion: 'SOMBER' as const },
    ];
    const out = withSentenceFaces(track, sentences, 'default');
    expect(out.find((b) => b.expression === 'shocked')).toEqual({ fromMs: 4000, expression: 'shocked', pose: 'shocked' });
    // The question's face from the middle of the pause before it; back at rest after the reaction, the face of the sentence then heard (SOMBER).
    expect(out.map((b) => [b.fromMs, b.expression])).toEqual([
      [0, 'default'],
      [2200, 'skeptical'],
      [4000, 'shocked'],
      [6500, 'thinking'],
    ]);
    expect(out.every((b, i) => i === 0 || b.fromMs > out[i - 1]!.fromMs)).toBe(true);
    expect(withSentenceFaces(track, [], 'default')).toEqual(track);
  });
});

describe('narrate: the Say What? fixture with a living narrator', () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const f = SAY_WHAT_FIXTURE;
  const empty: CastIndex = { characters: [], props: [], sets: [] };
  const castPlan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(sayWhat.profile) });
  const planned = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat, cast: empty, plan: castPlan }, f.direction ? [f.direction] : []);
  const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((x) => (x ? spritesOf(RenderStageParams.parse(x)) : []))));
  const maxHold = sayWhat.pacing.maxStaticHoldMs;
  // The fixture's words as the script writes them: a sentence ends every eighth word, every third one a question.
  const words: StageWord[] = f.words.map((w, i) => (i % 8 === 7 ? { ...w, written: `${w.text}${i % 3 === 0 ? '?' : '.'}` } : w));
  const assemble = (scenes: readonly SpecScene[], narrator?: RenderNarrator) => assembleSpec({ scenes, shots: f.shots, words, title: f.title, width: 1280, height: 720, titleMs: 1000, ...(narrator ? { narrator } : {}) });
  const run = (narrator: ChannelNarrator) => {
    const built = buildScenes({ planned: planned.scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold, motion: 'cartoon', narrator: { height: narrator.height } });
    return narrate({ final: built.final, stills: built.stills, reports: built.reports, corners: built.corners!, assemble, shots: f.shots, narrator, files: presenterMascotFilesIn('mascot'), words, envelope: null, maxHold, motion: 'cartoon' });
  };

  it('carries the sentence ends on the spec, and his face follows the sentences between reactions', () => {
    const still = run(NARRATOR);
    const living = run(LIVING);
    const spec = RenderSpec.parse(JSON.parse(JSON.stringify(living.assembled.spec)));
    const ends = spec.narrator!.motion!.sentenceEndsMs;
    const first = assemble(living.final);
    expect(ends).toEqual(sentenceEnds(sentencesOf(timelineCaptionWords(words, first.offsetMs, first.spec.durationMs))));
    expect(ends.length).toBe(words.filter((w) => w.written).length);
    // The same windows, reactions and scenes; more face changes, each reaction's beat kept.
    expect(living.plan.windows).toEqual(still.plan.windows);
    expect(living.plan.reactions).toEqual(still.plan.reactions);
    expect(living.final).toEqual(still.final);
    expect(living.plan.track.length).toBeGreaterThan(still.plan.track.length);
    for (const b of still.plan.track.filter((x) => x.pose !== 'front')) expect(living.plan.track).toContainEqual(b);
    expect(new Set(living.plan.track.map((b) => b.expression)).size).toBeGreaterThan(new Set(still.plan.track.map((b) => b.expression)).size);
  });

  it('without living motion the narrator is exactly as before: no motion on the spec, the same track', () => {
    const still = run(NARRATOR);
    expect(still.assembled.spec.narrator!.motion).toBeUndefined();
    const again = planNarrator({ scenes: still.assembled.spec.scenes, durationMs: still.assembled.spec.durationMs, shots: f.shots, narrator: NARRATOR });
    const withNoSentences = planNarrator({ scenes: still.assembled.spec.scenes, durationMs: still.assembled.spec.durationMs, shots: f.shots, narrator: NARRATOR, sentences: [] });
    expect(withNoSentences.track).toEqual(again.track);
  });
});
