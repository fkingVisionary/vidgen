import { describe, expect, it } from 'vitest';
import {
  DIRECT_REVIEW_BAR,
  DIRECT_REVIEW_CHARS_PER_SCENE,
  DIRECT_REVIEW_MAX_SHARE,
  DIRECT_REVIEW_MAX_TOKENS,
  DIRECT_REVIEW_PROMPT_VERSION,
  DIRECT_REVIEW_SHOTS_PER_CALL,
  DirectReviewOutput,
  DirectReviewSaved,
  directReviewCalls,
  directReviewOutputTokens,
  directReviewPrompt,
  directReviewSteps,
  directReviewSystemPrompt,
  namesOf,
  redirectStep,
  reviewRuns,
  reviewStep,
  stagingText,
  toRedirect,
  withRedirected,
} from './direct-review.ts';
import type { ChoreographyOutput, SceneOutput } from './schemas.ts';
import type { CastPlan, ShotInput, StageWord } from './types.ts';

/**
 * DIRECT-REVIEW (SW-133, KI-874): the director's reading of the first staging, before anything is drawn. The pure
 * parts: what the director is shown, which scenes are sent back (and how many at most), how their new staging takes the
 * first one's place, and the checkpoint steps the render keeps them under.
 */

/** Ten words, 400 ms each from 1 s: w0 "the" at 1000 … w9 at 4600. */
const TEXT = ['the', 'judge', 'reads', 'the', 'verdict', 'and', 'the', 'court', 'goes', 'quiet'];
const words: StageWord[] = TEXT.map((text, i) => ({ id: `w${i}`, text, startMs: 1000 + i * 400, endMs: 1000 + i * 400 + 350, ...(i === 9 ? { written: 'quiet.' } : {}) }));

const shot = (key: string, startMs = 1000, endMs = 5000, beatTitle: string | null = 'The verdict (test)') => ({ key, startMs, endMs, beatTitle }) as unknown as ShotInput;

function scene(shotKey: string, o: Partial<SceneOutput> = {}): SceneOutput {
  return {
    shotKey,
    set: 'courtroom',
    colour: null,
    actors: [
      { id: 'a1', character: 'judge', subjectKey: null, x: 0.5, height: 0.6, flip: false, enter: { at: 'w0', from: 'none' }, exit: null, poses: [{ at: 'w4', pose: 'gavel' }], talk: [{ from: 'w1', to: 'w4' }], hops: [], sizeGag: false },
      { id: 'a2', character: 'clerk', subjectKey: null, x: 0.8, height: 0.55, flip: true, enter: { at: 'w2', from: 'right' }, exit: { at: 'w8', to: 'right' }, poses: [], talk: [], hops: ['w7'], sizeGag: false },
    ],
    props: [{ id: 'p1', prop: 'gavel', height: 0.1, keys: [{ at: 'w0', x: 0.45, y: 0.7, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests', danger: null }],
    pops: [],
    shapes: [],
    camera: [{ at: 'w4', zoom: 1.4, x: 0.5, y: 0.4, ease: 'snap' }],
    ...o,
  } as SceneOutput;
}

const names = new Map([
  ['judge', 'the judge'],
  ['clerk', 'the court clerk'],
  ['gavel', 'a wooden gavel'],
  ['courtroom', 'the courtroom'],
]);

const answer = (scenes: SceneOutput[], newCast: Partial<ChoreographyOutput['newCast']> = {}): ChoreographyOutput => ({ scenes, newCast: { characters: [], poses: [], props: [], sets: [], ...newCast } });

describe("the director's view of a scene (stagingText, directReviewPrompt)", () => {
  it('names who is on stage, where and when by the words said, the objects and the camera', () => {
    const text = stagingText(scene('SH001'), { shot: shot('SH001'), words, names });
    expect(text.split('\n')).toEqual([
      'set: the courtroom',
      "- the judge (a1) at x 0.50, 0.60 of the picture tall, facing right; there from 'the' (0.0 s); poses: gavel on 'verdict' (1.6 s); talks 'judge' (0.4 s)-'verdict' (1.6 s)",
      "- the court clerk (a2) at x 0.80, 0.55 of the picture tall, facing left; enters from the right on 'reads' (0.8 s); leaves to the right on 'goes' (3.2 s); hops on 'court' (2.8 s)",
      "- object a wooden gavel (rests), 0.10 tall, at (0.45, 0.70) on 'the' (0.0 s)",
      "camera: zoom 1.40 at (0.50, 0.40) snap on 'verdict' (1.6 s)",
    ]);
  });

  it('says an empty scene, a plain colour, a danger and a still camera as such; an unknown key or word as itself', () => {
    const text = stagingText(scene('SH002', { set: null, colour: '#223344', actors: [], props: [{ id: 'p1', prop: 'bomb', height: 0.2, keys: [{ at: 'w99', x: 0.5, y: 0.8, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests', danger: true }], camera: [] }), { shot: shot('SH002'), words, names });
    expect(text.split('\n')).toEqual(['set: a plain colour (#223344)', 'people: nobody', '- object bomb (rests, a danger), 0.20 tall, at (0.50, 0.80) on word w99', 'camera: still, wide']);
  });

  it("gives each scene its length, beat, words as written, the storyboard's brief and its staging, in order", () => {
    const prompt = directReviewPrompt({
      title: 'The verdict (test)',
      shots: [
        { shot: shot('SH001', 1000, 3000), brief: 'The judge reads the verdict | must show: the gavel', scene: scene('SH001') },
        { shot: shot('SH002', 3000, 5000, null), brief: 'The court falls silent', scene: scene('SH002') },
      ],
      words,
      names,
      total: 40,
    });
    expect(prompt).toContain('Story: The verdict (test)\n2 scene(s) of the story\'s 40, in order.');
    expect(prompt).toContain('## SH001 (2.0 s) — The verdict (test)\nWords: "the judge reads the verdict"\nBrief: The judge reads the verdict | must show: the gavel\nStaging:\nset: the courtroom');
    // A shot without a beat title has none; the words are the ones said within it, as the script writes them.
    expect(prompt).toContain('## SH002 (2.0 s)\nWords: "and the court goes quiet."');
    expect(prompt.indexOf('## SH001')).toBeLessThan(prompt.indexOf('## SH002'));
  });

  it("the director's brief: staging only, the 1 to 10 scale and its bar, concrete notes, no words on screen", () => {
    const system = directReviewSystemPrompt();
    expect(system).toMatch(/Score each scene from 1 to 10/);
    expect(system).toMatch(/5-6: generic\. The right people are there but they stand about/);
    expect(system).toMatch(/For each scene under 7, give up to three notes/);
    expect(system).toMatch(/Never ask for words on screen/);
    expect(system).toMatch(/Judge the staging only/);
    expect(DIRECT_REVIEW_BAR).toBe(7);
  });

  it('POINT-1 (KI-881): words pointing at something not on stage score as confusing, and the notes name the object, never a figure', () => {
    const system = directReviewSystemPrompt();
    expect(DIRECT_REVIEW_PROMPT_VERSION).toBe('direct-review-2');
    expect(system).toMatch(/3-4: confusing or wrong\..*what the words point at is not on stage \("look at that billion" with no money in the picture\)/);
    expect(system).toMatch(/Where the words point at something .* name the object of the story that shows it on that word: money as the money itself .*never a written figure\. Never ask for words on screen\./);
  });

  it('names each key by the cast plan, then by a new cast an answer asked for (the plan wins)', () => {
    const plan = { characters: [{ key: 'judge', name: 'Judge Maria Lopez' }], props: [{ key: 'gavel', name: 'gavel' }], sets: [{ key: 'courtroom', name: 'Crown court' }] } as unknown as CastPlan;
    const extra = answer([], { characters: [{ key: 'usher', name: 'the usher' }, { key: 'judge', name: 'not this one' }] as ChoreographyOutput['newCast']['characters'], props: [{ key: 'papers', name: 'a stack of papers' }] as ChoreographyOutput['newCast']['props'] });
    const got = namesOf(plan, [null, extra]);
    expect(Object.fromEntries(got)).toEqual({ judge: 'Judge Maria Lopez', gavel: 'gavel', courtroom: 'Crown court', usher: 'the usher', papers: 'a stack of papers' });
    expect(namesOf(null, []).size).toBe(0);
  });
});

describe('what the director reads in one call, and what its answer may hold', () => {
  it('reads neighbouring scenes in runs of 15', () => {
    const runs = reviewRuns(Array.from({ length: 32 }, (_, i) => i));
    expect(DIRECT_REVIEW_SHOTS_PER_CALL).toBe(15);
    expect(runs.map((r) => r.length)).toEqual([15, 15, 2]);
    expect(runs.flat()).toEqual(Array.from({ length: 32 }, (_, i) => i));
    expect(reviewRuns([])).toEqual([]);
  });

  it('a score from 1 to 10 with at most three notes; the saved read is the scores or why there are none', () => {
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 4, issues: ['the judge faces away from the dock'] }] }).success).toBe(true);
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 11, issues: [] }] }).success).toBe(false);
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 4, issues: ['a', 'b', 'c', 'd'] }] }).success).toBe(false);
    expect(DirectReviewOutput.safeParse({ scenes: [{ shotKey: 'SH001', score: 4, issues: [], extra: 1 }] }).success).toBe(false);
    expect(DirectReviewSaved.parse({ scores: [], note: 'SH001: not read by the director (refused)' })).toEqual({ scores: [], note: 'SH001: not read by the director (refused)' });
  });

  it("prices a call at its scenes' share, between a floor and the answer's ceiling", () => {
    expect(directReviewOutputTokens(1)).toBe(1_500);
    expect(directReviewOutputTokens(15)).toBe(3_750);
    expect(directReviewOutputTokens(1_000)).toBe(DIRECT_REVIEW_MAX_TOKENS);
  });
});

describe('the scenes sent back (toRedirect)', () => {
  const order = ['SH001', 'SH002', 'SH003', 'SH004', 'SH005', 'SH006', 'SH007', 'SH008', 'SH009', 'SH010'];
  const s = (shotKey: string, score: number, issues: string[] = []) => ({ shotKey, score, issues });

  it('sends back the scenes under the bar, the lowest first, at most the share of the staged scenes, in story order', () => {
    const scores = [s('SH001', 8), s('SH002', 3, ['the judge stands in the well']), s('SH003', 6.5, ['nobody reacts to the verdict']), s('SH004', 5, ['three people stand about']), s('SH005', 7), s('SH006', 2, ['nothing the words say is shown'])];
    // 10 staged × 0.3 = 3 at most: the 2, the 3 and the 5; the 6.5 waits.
    expect(toRedirect(scores, order, 10)).toEqual([s('SH002', 3, ['the judge stands in the well']), s('SH004', 5, ['three people stand about']), s('SH006', 2, ['nothing the words say is shown'])]);
    expect(DIRECT_REVIEW_MAX_SHARE).toBe(0.3);
  });

  it('sends back at least one when any is under the bar; none when none is', () => {
    expect(toRedirect([s('SH003', 4, ['x'])], order, 2)).toEqual([s('SH003', 4, ['x'])]);
    expect(toRedirect([s('SH003', 7), s('SH004', 9)], order, 10)).toEqual([]);
    expect(toRedirect([], order, 10)).toEqual([]);
  });

  it('asks a scene without notes to be staged more clearly; a key the story has not is never sent', () => {
    expect(toRedirect([s('SH009', 4), s('SH999', 1, ['x'])], order, 10)).toEqual([s('SH009', 4, ['the director scored the staging 4/10: stage what the words say more clearly'])]);
  });

  it('takes a bar and a share of its own', () => {
    const scores = [s('SH001', 6), s('SH002', 7), s('SH003', 8)];
    expect(toRedirect(scores, order, 10, { bar: 8.5, share: 0.2 }).map((x) => x.shotKey)).toEqual(['SH001', 'SH002']);
  });
});

describe('the new staging in place of the first (withRedirected)', () => {
  const first = [answer([scene('SH001'), scene('SH002')]), null, answer([scene('SH003')])];

  it("replaces the scenes sent back with the re-staging's, drops them from the first answer, adds the re-staging after", () => {
    const re = answer([scene('SH002', { set: 'dock' })], { characters: [{ key: 'usher', name: 'the usher' }] as ChoreographyOutput['newCast']['characters'] });
    const { answers, replaced } = withRedirected(first, [re], new Set(['SH002']));
    expect(replaced).toEqual(['SH002']);
    expect(answers).toHaveLength(4);
    expect(answers[0]!.scenes.map((x) => x.shotKey)).toEqual(['SH001']);
    expect(answers[1]).toBeNull();
    expect(answers[2]).toBe(first[2]);
    expect(answers[3]!.scenes).toEqual([scene('SH002', { set: 'dock' })]);
    expect(answers[3]!.newCast.characters.map((c) => c.key)).toEqual(['usher']);
    // The first answers are not changed in place.
    expect(first[0]!.scenes).toHaveLength(2);
  });

  it('never takes a scene it did not send back; one the re-staging left out keeps its first staging', () => {
    const re = answer([scene('SH001', { set: 'elsewhere' }), scene('SH003', { set: 'dock' })]);
    const { answers, replaced } = withRedirected(first, [re], new Set(['SH002', 'SH003']));
    expect(replaced).toEqual(['SH003']);
    expect(answers[0]).toBe(first[0]);
    expect(answers[2]!.scenes).toEqual([]);
    expect(answers[3]!.scenes.map((x) => [x.shotKey, x.set])).toEqual([['SH003', 'dock']]);
  });

  it('is the first answers as they were when the re-staging answered none of the scenes', () => {
    const { answers, replaced } = withRedirected(first, [answer([scene('SH009')])], new Set(['SH002']));
    expect(replaced).toEqual([]);
    expect(answers).toEqual(first);
  });
});

describe("the review's checkpoint steps (directReviewSteps)", () => {
  it('one read per 15 staged scenes, then the runs of the most it may send back', () => {
    expect(reviewStep(0)).toBe('direct.review');
    expect(reviewStep(2)).toBe('direct.review.3');
    expect(redirectStep(0)).toBe('redirect');
    expect(redirectStep(6)).toBe('redirect.7');
    // Story 1: 107 staged scenes, 8 reads; at most 32 sent back, in 7 runs of 5.
    const steps = directReviewSteps(107, 5);
    expect(steps.filter((x) => x.startsWith('direct.review'))).toHaveLength(8);
    expect(steps.filter((x) => x.startsWith('redirect'))).toEqual(['redirect', 'redirect.2', 'redirect.3', 'redirect.4', 'redirect.5', 'redirect.6', 'redirect.7']);
    expect(steps.indexOf('direct.review.8')).toBeLessThan(steps.indexOf('redirect'));
    expect(directReviewSteps(2, 5)).toEqual(['direct.review', 'redirect']);
  });
});

describe("the director's calls as a render's estimate prices them (directReviewCalls)", () => {
  it('a read per 15 staged scenes, each its scenes long, and the most runs it may send back', () => {
    const sys = directReviewSystemPrompt().length;
    // Story 1: 107 staged scenes, 7 reads of 15 and one of 2; at most 32 sent back, in 7 calls of 5.
    const c = directReviewCalls(107, 5);
    expect(c.reads).toHaveLength(8);
    expect(c.reads[0]).toEqual({ chars: sys + 15 * DIRECT_REVIEW_CHARS_PER_SCENE, outputTokens: directReviewOutputTokens(15) });
    expect(c.reads[7]).toEqual({ chars: sys + 2 * DIRECT_REVIEW_CHARS_PER_SCENE, outputTokens: directReviewOutputTokens(2) });
    expect(c.sentBackCalls).toBe(7);
    // As many calls as the steps the render may save.
    const steps = directReviewSteps(107, 5);
    expect(c.reads.length + c.sentBackCalls).toBe(steps.length);
    expect(directReviewCalls(0, 5)).toEqual({ reads: [], sentBackCalls: 0 });
    expect(directReviewCalls(2, 5).sentBackCalls).toBe(1);
  });
});
