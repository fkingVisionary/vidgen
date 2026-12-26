import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, LookReviewReport, NewChannelGuideContent, lookTiersLine, type LookSceneScore } from '@docengine/core';
import type { StageContext } from '@docengine/pipeline';
import { ProviderError } from '@docengine/providers';
import { StepCheckpoint } from '@docengine/story/shared';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { directReviewSteps, redirectStep } from './direct-review.ts';
import {
  ArtDirectionOutput,
  CAST_PLAN_LIMITS,
  CAST_PLAN_LIMITS_LINE,
  castReviewPrompt,
  checkCastPlan,
  derivedCastPlan,
} from './direction.ts';
import {
  STEPS_AFTER_STAGING,
  UNJUDGED_NAMED,
  artDirectorAsks,
  castPlanContext,
  castPlanCorrection,
  forRound,
  hadAfterAll,
  lookCheck,
  propReviewed,
  restageRound,
  roundAsks,
  runStep,
  runSteps,
  savedPastRuns,
  schemaCorrection,
  setAskedAgain,
  shareInBatch,
  stepsAfterRound,
  storedFilmOf,
  unjudgedScenes,
  type LookAsked,
} from './job.ts';
import { batches, scoreOf, type LookScene } from './look.ts';

/**
 * The render job's side of an audit before three new stories are rendered for the first time (KI-905 to KI-908): the
 * decisions of its private steps, each as the pure function the step calls.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const f = SAY_WHAT_FIXTURE;
const empty = { characters: [], props: [], sets: [] };
const ctxPlan = { shots: f.shots, subjects: f.subjects, cast: empty, visual: visualPolicy(sayWhat.profile), people: true };

describe('the art director is asked again before its cast is thrown away (KI-905)', () => {
  const set = (n: number, shots: string[] = []) => ({ key: `place-${n}`, name: `Place ${n}`, description: 'an empty market square with a stone well', reuse: false, shots });
  const designed: ArtDirectionOutput = {
    period: 'Strasbourg, 1518',
    characters: [{ key: 'the-shrine-priest', name: 'The shrine priest', subjectKey: 'CS07', alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a round-faced man of about fifty, clean-shaven', costume: 'a long white linen surplice over a black cassock, a black skullcap, black shoes', features: 'kind tired eyes, a silver cross on a cord', role: 'the priest at the shrine', genericFigure: null }],
    props: [],
    sets: [{ key: 'the-shrine', name: 'The shrine', description: 'a small stone chapel with a carved wooden saint', reuse: false, shots: f.shots.map((s) => s.key) }],
    unseen: [],
    notes: [],
  };
  const tooManySets = { ...designed, sets: Array.from({ length: CAST_PLAN_LIMITS.sets + 1 }, (_, n) => set(n)) };
  /** The first ask's words, in the place of the art direction prompt. */
  const PROMPT = 'TITLE: The dancing plague\nDesign the cast of this video.';
  /**
   * The art director as the render asks it (artDirectorAsks, the function the job's step calls) and as the provider
   * answers: an answer that does not parse is thrown in the provider's words. `asks`: the words of each call and which
   * ask it was told it is; `did`: the ceiling's checks and the calls, in the order they were made.
   */
  const director = (answers: readonly unknown[], budget: readonly boolean[] = [true, true]) => {
    const asks: { said: string; attempt: number }[] = [];
    const did: string[] = [];
    let checks = 0;
    return {
      asks,
      did,
      checked: () => checks,
      run: () =>
        artDirectorAsks<ArtDirectionOutput>({
          content: PROMPT,
          fits: async () => {
            did.push('ceiling');
            return budget[checks++] ?? false;
          },
          refused: 'the art director call (≈ $0.400) would pass the ceiling: the cast plan is derived',
          call: async (said, attempt) => {
            did.push('call');
            asks.push({ said, attempt });
            const answered = answers[asks.length - 1];
            if (answered instanceof Error) throw answered;
            const parsed = ArtDirectionOutput.safeParse(answered);
            if (!parsed.success) throw new ProviderError('anthropic', `animation.art-direction: output did not match ArtDirection (${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')})`, true);
            return parsed.data;
          },
        }),
    };
  };

  it('a first answer over a list limit and a second valid one: the designed plan is used, and exactly two calls are made', async () => {
    const d = director([tooManySets, designed]);
    const saved = await d.run();
    expect(d.asks).toHaveLength(2);
    expect(d.checked()).toBe(2);
    // The ceiling is asked before each of the two asks, never once for both.
    expect(d.did).toEqual(['ceiling', 'call', 'ceiling', 'call']);
    // The first ask is the prompt as it was; the second is the same prompt, then the errors of the first answer, what
    // to send back, and the lists' limits.
    expect(d.asks[0]).toEqual({ said: PROMPT, attempt: 1 });
    expect(d.asks[1]!.attempt).toBe(2);
    const [prompt, ...correction] = d.asks[1]!.said.split('\n\n');
    expect(prompt).toBe(PROMPT);
    const note = correction.join('\n\n');
    expect(note).toMatch(/^YOUR PREVIOUS ANSWER WAS REJECTED by validation: \[anthropic\] animation\.art-direction: output did not match ArtDirection \(sets: /);
    expect(note.endsWith(`\n${CAST_PLAN_LIMITS_LINE}`)).toBe(true);
    // The note is the art director's own (review): it asks for the cast plan again, not for "the same staging" with
    // the choreographer's rule about word references, which a cast plan has none of.
    expect(note).toContain('Return the same cast plan with that problem put right and nothing else changed, as one JSON object of the same shape');
    expect(note).not.toMatch(/staging|word reference|w12/);
    // What the step saves is the designed answer with no note, as a first answer that passed.
    expect(saved).toEqual({ output: designed, note: null });
    const plan = checkCastPlan(saved.output!, ctxPlan);
    expect(plan.source).toBe('ai');
    expect(plan.sets.map((s) => s.key)).toContain('the-shrine');
    expect(plan.characters.map((c) => c.key)).toContain('the-shrine-priest');
  });

  it('two answers that do not match: the plan is derived, after two calls and no third', async () => {
    const d = director([tooManySets, tooManySets, designed], [true, true, true]);
    const saved = await d.run();
    expect(d.asks).toHaveLength(2);
    expect(d.did).toEqual(['ceiling', 'call', 'ceiling', 'call']);
    expect(saved.output).toBeNull();
    expect(saved.note).toMatch(/^the art director's answer did not match its schema twice \(\[anthropic\] animation\.art-direction: output did not match ArtDirection .*\): the cast plan is derived$/);
    expect(derivedCastPlan({ ...ctxPlan, period: f.period }).source).toBe('derived');
  });

  it('the ceiling refuses the second ask: the plan is derived after one call', async () => {
    const d = director([tooManySets, designed], [true, false]);
    const saved = await d.run();
    expect(d.asks).toHaveLength(1);
    expect(d.checked()).toBe(2);
    expect(d.did).toEqual(['ceiling', 'call', 'ceiling']);
    expect(saved.output).toBeNull();
    expect(saved.note).toMatch(/^the art director's answer did not match its schema \(.*\) and asking again would pass the ceiling: the cast plan is derived$/);
  });

  it('the ceiling refuses the first ask: no call, and the reason as it was', async () => {
    const d = director([designed], [false]);
    expect(await d.run()).toEqual({ output: null, note: 'the art director call (≈ $0.400) would pass the ceiling: the cast plan is derived' });
    expect(d.asks).toHaveLength(0);
    expect(d.did).toEqual(['ceiling']);
  });

  it('the note of the second ask is the art director\'s own, and the choreographer\'s is as it was (review)', () => {
    expect(castPlanCorrection('sets: Too big: expected array to have <=12 items')).toBe(
      `YOUR PREVIOUS ANSWER WAS REJECTED by validation: sets: Too big: expected array to have <=12 items. Return the same cast plan with that problem put right and nothing else changed, as one JSON object of the same shape, with every field exactly as the schema defines it.\n${CAST_PLAN_LIMITS_LINE}`,
    );
    // A long error is cut, as the choreographer's is.
    expect(castPlanCorrection('x'.repeat(5000))).toContain(`validation: ${'x'.repeat(1500)}. Return`);
    expect(schemaCorrection('scenes.0.words.0: expected string')).toBe(
      'YOUR PREVIOUS ANSWER WAS REJECTED by validation: scenes.0.words.0: expected string. Return the same staging with every field exactly as the schema defines it (a word reference is a plain string id such as "w12", never an object).',
    );
  });

  it('an answer that is not JSON at all is asked again too (KI-904); a call refused for good derives at once; a passing failure is thrown for the job\'s retry', async () => {
    const notJson = director([new ProviderError('anthropic', 'animation.art-direction: structured output was not valid JSON', true), designed]);
    expect(await notJson.run()).toEqual({ output: designed, note: null });
    expect(notJson.asks).toHaveLength(2);
    const refusal = director([new ProviderError('anthropic', 'animation.art-direction: declined (refusal)', false), designed]);
    expect(await refusal.run()).toEqual({ output: null, note: 'the art director call failed ([anthropic] animation.art-direction: declined (refusal)): the cast plan is derived' });
    expect(refusal.asks).toHaveLength(1);
    const overloaded = director([new ProviderError('anthropic', 'animation.art-direction: HTTP 529: overloaded', true), designed]);
    await expect(overloaded.run()).rejects.toThrow(/HTTP 529/);
    expect(overloaded.asks).toHaveLength(1);
    // And one that fails so after a first mismatch: thrown, nothing saved, so the next attempt asks from the start.
    const later = director([tooManySets, new ProviderError('anthropic', 'animation.art-direction: HTTP 529: overloaded', true)]);
    await expect(later.run()).rejects.toThrow(/HTTP 529/);
    expect(later.asks).toHaveLength(2);
  });

  it('a set may list every shot of a story told in one room, and the limits are said in words', () => {
    const shots = (n: number) => Array.from({ length: n }, (_, i) => `SH${String(i + 1).padStart(3, '0')}`);
    // Story 1 has 107 shots: one room for most of them was over the old limit of 60.
    expect(ArtDirectionOutput.safeParse({ ...designed, sets: [set(1, shots(107))] }).success).toBe(true);
    expect(ArtDirectionOutput.safeParse({ ...designed, sets: [set(1, shots(CAST_PLAN_LIMITS.setShots))] }).success).toBe(true);
    expect(ArtDirectionOutput.safeParse({ ...designed, sets: [set(1, shots(CAST_PLAN_LIMITS.setShots + 1))] }).success).toBe(false);
    expect(CAST_PLAN_LIMITS).toEqual({ characters: 16, alsoPlays: 12, props: 16, sets: 12, setShots: 400, unseen: 12, notes: 10 });
    expect(CAST_PLAN_LIMITS_LINE).toContain('at most 16 characters (each with at most 12 alsoPlays), 16 props, 12 sets (each listing at most 400 shot keys), 12 unseen and 10 notes');
    // The plan code makes from an answer keeps only the story's own shots, however many a set lists.
    const plan = checkCastPlan({ ...designed, sets: [{ ...designed.sets[0]!, shots: [...shots(107), ...f.shots.map((s) => s.key)] }] }, ctxPlan);
    const known = new Set(f.shots.map((s) => s.key));
    expect(plan.sets.flatMap((s) => s.shots).every((k) => known.has(k))).toBe(true);
  });
});

describe('the plan is checked against the words spoken over its shots (KI-981)', () => {
  const [first, ...rest] = f.shots;
  // The narrator says it over the shot, and neither its must-show nor its stressed words do.
  const objects = [{ name: 'Crowbar', basis: 'INVENTED' as const, claimKeys: [] }];
  const heard = { ...first!, emphasis: [], spec: { ...first!.spec, mustShow: [], objects } };
  const said = ['the', 'crowbar', 'bends'].map((text, i) => {
    const startMs = first!.startMs + i * 300;
    return { id: `w${i}`, text, startMs, endMs: startMs + 200 };
  });
  const inputs = (words: typeof said) => ({
    shots: [heard, ...rest],
    subjects: f.subjects,
    words,
    guide: { content: sayWhat },
  });
  const answer: ArtDirectionOutput = { period: f.period, characters: [], props: [], sets: [], unseen: [], notes: [] };
  const TAG = 's0a1b2c';

  it('a thing only the narrator names is drawn for a new story, in the plan as answered and as derived', () => {
    const cast = { ...empty, keys: { tag: TAG, guarded: true } };
    const [spoken, silent] = [castPlanContext(inputs(said), cast), castPlanContext(inputs([]), cast)];
    const keys = (p: ReturnType<typeof checkCastPlan>) => p.props.map((x) => x.key);
    expect(keys(checkCastPlan(answer, spoken))).toContain(`crowbar-${TAG}`);
    expect(keys(checkCastPlan(answer, silent))).not.toContain(`crowbar-${TAG}`);
    expect(keys(derivedCastPlan({ ...spoken, period: f.period }))).toContain(`crowbar-${TAG}`);
  });

  it("story 1's plan is the same to the letter with the words and without them", () => {
    for (const keys of [undefined, { tag: TAG, guarded: false }]) {
      const cast = { ...empty, ...(keys ? { keys } : {}) };
      const [spoken, silent] = [castPlanContext(inputs(said), cast), castPlanContext(inputs([]), cast)];
      expect(checkCastPlan(answer, spoken)).toEqual(checkCastPlan(answer, silent));
      const { period } = f;
      expect(derivedCastPlan({ ...spoken, period })).toEqual(derivedCastPlan({ ...silent, period }));
    }
  });

  it('the rest is what the plan was checked against before: the look and the staging rules of the channel', () => {
    const { words, ...before } = castPlanContext(inputs(said), empty);
    expect(words).toEqual(said);
    expect(before).toEqual({ ...ctxPlan, shots: inputs(said).shots, staged: true });
  });
});

describe('a thing drawn again as its owner asked is not taken back by our own words (KI-980)', () => {
  const crowbar = { name: 'The crowbar', description: 'a long black steel crowbar' };
  const NOTE = 'it should be a sledgehammer,\n not a crowbar';

  it('the cast review is told what they said, after what it was called', () => {
    const told = propReviewed('crowbar', crowbar, NOTE);
    const content = castReviewPrompt({ period: 'today', items: [], anchored: false, props: [told] });
    expect(content.split('\n').at(-1)).toBe(
      '- prop crowbar: The crowbar: a long black steel crowbar. Drawn again for its owner, who said ' +
        '"it should be a sledgehammer, not a crowbar": where that asks for another thing, it is that thing',
    );
    const jet = { name: 'Bell 206 JetRanger', description: 'white with a blue stripe' };
    const cut = propReviewed('jet', jet, 'the tail is cut off');
    expect(cut.name).toMatch(/^Bell 206 JetRanger \(a helicopter\): white with a blue stripe\. Drawn again for /);
  });

  it('one nobody asked about is told as it was', () => {
    expect(propReviewed('crowbar', crowbar, null)).toEqual({ key: 'crowbar', ...crowbar, drawnAs: null });
    const jet = { name: 'Bell 206 JetRanger', description: 'white with a blue stripe' };
    expect(propReviewed('jet', jet, null)).toEqual({ key: 'jet', ...jet, drawnAs: 'helicopter' });
    expect(propReviewed('gone', null, null)).toEqual({ key: 'gone', name: 'gone', description: '', drawnAs: null });
  });
});

describe('the cast is asked for on every pass, and paid for once (KI-906)', () => {
  it('a set the asset QA rejected in this render is not asked of the library again on a later pass', () => {
    // The library gives a rejected set one more bounded round each time it is asked (up to three pictures and checks).
    const rejected = new Map<string, { attempts: number; reasons: string[] }>();
    let rounds = 0;
    const pass = (key: string) => {
      if (!setAskedAgain(rejected, key)) return;
      rounds += 1;
      rejected.set(key, { attempts: 3, reasons: ['shows a street, not the quay'] });
    };
    // The first pass, a set gone back to its picture, a place after a change, and three re-staging rounds.
    for (let n = 0; n < 6; n++) pass('the-quay');
    expect(rounds).toBe(1);
    // Another set, not rejected, is still asked for.
    expect(setAskedAgain(rejected, 'the-hangar')).toBe(true);
    expect(setAskedAgain(rejected, 'the-quay')).toBe(false);
  });

  it('an item a later pass draws is taken off the missing cast: the same kind and key, and no other', () => {
    const missing = [
      { kind: 'prop', key: 'police-car', reason: 'the image provider kept failing (HTTP 503)' },
      { kind: 'character', key: 'the-pilot', reason: 'failed the asset QA after its regenerations' },
      { kind: 'pose', key: 'the-pilot/waving', reason: 'over the render\'s ceiling of $40' },
      { kind: 'set', key: 'police-car', reason: 'not an approved library item and not requested' },
    ];
    const held = missing;
    hadAfterAll(missing, 'prop', 'police-car');
    // In place: whoever holds the list (the staging checks, the report) reads the same one.
    expect(held).toBe(missing);
    expect(missing.map((m) => `${m.kind}:${m.key}`)).toEqual(['character:the-pilot', 'pose:the-pilot/waving', 'set:police-car']);
    // A person drawn after all does not bring back a pose that is still missing, and one never missing changes nothing.
    hadAfterAll(missing, 'character', 'the-pilot');
    hadAfterAll(missing, 'prop', 'red-shoes');
    expect(missing.map((m) => `${m.kind}:${m.key}`)).toEqual(['pose:the-pilot/waving', 'set:police-car']);
  });
});

describe('a saved re-staging run is read for its round\'s shots, whichever run each now falls in (KI-907, review)', () => {
  const scene = (shotKey: string, set = 'the-quay') => ({ shotKey, set });
  const answer = (keys: string[], set?: string) => ({ scenes: keys.map((k) => scene(k, set)), newCast: { characters: [] as string[] } });
  type Answer = ReturnType<typeof answer>;
  const blank: Answer = { scenes: [], newCast: { characters: [] } };
  const sh = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `SH${String(from + i).padStart(3, '0')}`);
  const AE = sh(1, 5);
  const FJ = sh(6, 10);
  /** A round's shots cut into runs as the job cuts them. */
  const runsOf = (shots: string[]) => Array.from({ length: Math.ceil(shots.length / 5) }, (_, i) => shots.slice(i * 5, i * 5 + 5));
  /** A round read from what its runs saved: each run's answer as its round reads it, in order. */
  const read = (shots: string[], saved: readonly (Answer | null)[]) => {
    const round = restageRound<Answer['scenes'][number]>(shots);
    return runsOf(shots).map((run, i) => forRound(round, run, saved[i] ?? null, blank));
  };
  const keys = (outputs: readonly (Answer | null)[]) => outputs.map((o) => o?.scenes.map((s) => s.shotKey) ?? null);

  it('a round whose shots did not move is read as it was: each run its own scenes, and the answer itself where all are taken', () => {
    const one = answer(AE);
    const two = answer(FJ);
    const got = read([...AE, ...FJ], [one, two]);
    expect(got[0]).toBe(one);
    expect(got[1]).toBe(two);
    // A run given no round is read for its own shots alone, as before: no scene of any other shot is taken.
    const alone = (run: string[], saved: Answer | null) => forRound(restageRound<Answer['scenes'][number]>(run), run, saved, blank);
    expect(alone(AE, one)).toBe(one);
    expect(alone(['SH004', 'SH005', 'SH006'], one)).toEqual({ scenes: [scene('SH004'), scene('SH005')], newCast: { characters: [] } });
    expect(alone(FJ, one)?.scenes).toEqual([]);
    expect(alone(FJ, null)).toBeNull();
  });

  it('the list shifted by one shot after a restart: every saved scene is kept, in the run its shot now falls in', () => {
    // Before the restart the round staged SH002 to SH009 again: SH002 to SH006 in run 1, SH007 to SH009 in run 2.
    const saved = [answer(sh(2, 6)), answer(sh(7, 9))];
    // Carried on, SH001 breaks a rule too: every shot sits one place on, and SH006 is now run 2's.
    const later = read(sh(1, 9), saved);
    expect(runsOf(sh(1, 9))).toEqual([sh(1, 5), sh(6, 9)]);
    expect(keys(later)).toEqual([sh(2, 5), ['SH007', 'SH008', 'SH009', 'SH006']]);
    // Each shot the round stages again and an earlier attempt staged has its scene, once. (Read for its own run's
    // shots alone, SH006 was in neither run's answer: it kept the staging the round was there to put right.)
    expect(keys(later).flat().sort()).toEqual(sh(2, 9));
    // The other way: SH002 no longer breaks a rule, and SH007 is now run 1's, whose saved answer has nothing for it.
    const earlier = read(sh(3, 9), saved);
    expect(runsOf(sh(3, 9))).toEqual([sh(3, 7), sh(8, 9)]);
    expect(keys(earlier)).toEqual([sh(3, 6), sh(7, 9)]);
    // Run 2's answer is taken whole: the answer itself.
    expect(earlier[1]).toBe(saved[1]);
    // SH002 is no shot of the round now: its scene is left out, as a scene of any shot outside the round is.
    expect(keys(earlier).flat()).not.toContain('SH002');
  });

  it('a shot has one scene: its own run\'s where that run gives one, else the first another run gave', () => {
    const mine = scene('SH006', 'the-hangar');
    const first = { ...answer(AE), scenes: [...answer(AE).scenes, scene('SH006', 'the-quay')] };
    const second = { ...answer([]), scenes: [mine, scene('SH007'), scene('SH002', 'the-bridge')] };
    const got = read(sh(1, 7), [first, second]);
    // Run 1's scene for SH006 waits for run 2, which has its own; run 2's scene for SH002 is not taken over run 1's.
    expect(got[0]).toEqual(answer(AE));
    expect(got[1]?.scenes).toEqual([mine, scene('SH007')]);
    // Run 2 gives none for SH006 (its call was not made): the scene run 1 saved for it is taken, in an answer of its
    // own.
    const unasked = read(sh(1, 7), [first, null]);
    expect(unasked[1]).toEqual({ scenes: [scene('SH006', 'the-quay')], newCast: { characters: [] } });
    // And a run with no answer and no scene from another run has none.
    expect(read(sh(1, 7), [answer(AE), null])[1]).toBeNull();
  });

  const fakeCtx = () => {
    const kept = { checkpoint: null as unknown, writes: 0 };
    const ctx = {
      job: { id: 'job-1', type: 'ANIMATION_RENDER' },
      db: { job: { findUnique: async () => ({ checkpoint: kept.checkpoint }), update: async (a: { data: { checkpoint: unknown } }) => { kept.checkpoint = JSON.parse(JSON.stringify(a.data.checkpoint)); kept.writes += 1; } } },
    } as unknown as StageContext;
    return { ctx, kept };
  };
  /** A story of 40 shots: the round may have eight runs; the render's steps after it follow (the job's own order). */
  const STORY = 40;
  const ROUND = runSteps('precheck', STORY);
  const LATER = stepsAfterRound('precheck', STORY);
  const AFTER = ['look.1', 'redraw.1', 'render', 'mix'];
  const order = ['direct', ...ROUND, ...LATER];
  const Called = z.object({ output: z.object({ scenes: z.array(z.object({ shotKey: z.string(), set: z.string() })), newCast: z.object({ characters: z.array(z.string()) }) }).nullable(), note: z.string().nullable() });
  const Look = z.object({ scored: z.number() });
  const died = new Error('the worker died');
  /**
   * One attempt of a job as it steps a re-staging round (RenderRun's roundAnswers, with the real checkpoint): the art
   * direction; the round's runs, each read where it is saved, asked where roundAsks allows it and left unasked where it
   * does not; what earlier attempts saved past them; then the steps after the round. `paid`: the model calls this
   * attempt made. `staged`: each shot the round has a scene for, with the attempt that staged it. `dies`: the attempt
   * stops before this step.
   */
  const attempt = async (ctx: StageContext, name: string, shots: string[], o: { dies?: string; direct?: boolean } = {}) => {
    const steps = new StepCheckpoint<string>(ctx, order, 'v1');
    await steps.load();
    const paid: string[] = [];
    const run = async () => {
      // `direct: false`: the art direction no longer reads as saved, and is worked out afresh by this attempt.
      await steps.step('direct', z.object({ ok: z.literal(o.direct ?? true) }), async () => ({ ok: o.direct ?? true }));
      const round = restageRound<Answer['scenes'][number]>(shots);
      const runs = runsOf(shots).map((keys, i) => ({ step: runStep('precheck', i), shots: keys }));
      const asks = await roundAsks(steps, Called, runs, { round: ROUND, later: LATER });
      const outputs: (Answer | null)[] = [];
      for (const r of runs) {
        const how = asks.get(r.step);
        if (how === 'later' || how === 'held') {
          outputs.push(forRound(round, r.shots, null, blank));
          continue;
        }
        const saved = await steps.step(r.step, Called, async () => {
          if (o.dies === r.step) throw died;
          paid.push(`${r.step}: ${r.shots.join(' ')}`);
          return { output: answer(r.shots, name), note: null };
        });
        outputs.push(forRound(round, r.shots, saved.output, blank));
      }
      for (const { value } of await savedPastRuns(steps, ROUND.slice(runs.length), Called)) outputs.push(forRound(round, [], value.output, blank));
      const scenes = outputs.flatMap((x) => x?.scenes ?? []);
      for (const later of AFTER) {
        if (o.dies === later) throw died;
        await steps.step(later, Look, async () => {
          paid.push(later);
          return { scored: shots.length };
        });
      }
      return { asks: Object.fromEntries(asks), scenes };
    };
    const done = await run().catch((err: unknown) => {
      if (err !== died) throw err;
      return null;
    });
    const scenes = done?.scenes ?? [];
    // No scene is put on a wrong shot: each is of a shot of the round, and a shot has one.
    expect(scenes.every((sc) => shots.includes(sc.shotKey))).toBe(true);
    expect(new Set(scenes.map((sc) => sc.shotKey)).size).toBe(scenes.length);
    return { paid, asks: done?.asks ?? null, staged: Object.fromEntries(scenes.map((sc) => [sc.shotKey, sc.set] as const).sort(([a], [b]) => a.localeCompare(b))) };
  };
  const stagedBy = (name: string, shots: string[]) => Object.fromEntries(shots.map((k) => [k, name] as const));
  /** What is saved, step by step: a later attempt that pays for nothing and drops nothing leaves it exactly so. */
  const savedOf = (kept: { checkpoint: unknown }) => JSON.stringify((kept.checkpoint as { steps: Record<string, unknown> }).steps);
  /**
   * An attempt that saved its round for `first` and every step after it, then the job carried on (a restart, or the
   * owner's Retry, which copies the saved steps) with the round's list now `second`. It must pay for nothing and drop
   * nothing: the checkpoint is not written at all.
   */
  const carriedOn = async (first: string[], second: string[]) => {
    const { ctx, kept } = fakeCtx();
    const one = await attempt(ctx, 'attempt-1', first);
    expect(one.paid).toEqual([...runsOf(first).map((keys, i) => `${runStep('precheck', i)}: ${keys.join(' ')}`), ...AFTER]);
    const before = { saved: savedOf(kept), writes: kept.writes };
    const two = await attempt(ctx, 'attempt-2', second);
    expect(two.paid).toEqual([]);
    expect(savedOf(kept)).toBe(before.saved);
    expect(kept.writes).toBe(before.writes);
    return two;
  };

  it("the render's steps after each round are the checkpoint's own order", () => {
    const text = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'job.ts'), 'utf8');
    // The order the render's checkpoint is made with, as its code lists it: a round by the name of its runs.
    const line = text.split('\n').find((l) => l.trimStart().startsWith('const stepOrder = ['))!;
    const named = [...line.matchAll(/'([a-z0-9.]+)'|directReviewSteps\(|\bprechecks2\b|\bprechecks\b/g)].map((m) => m[1] ?? (m[0] === 'prechecks' ? 'precheck' : m[0] === 'prechecks2' ? 'precheck2' : 'redirect'));
    expect(named.slice(0, named.indexOf('redirect'))).toEqual(['direct', 'take']);
    expect(named.slice(named.indexOf('redirect'))).toEqual([...STEPS_AFTER_STAGING]);
    expect(text).toContain("const prechecks = staging ? runSteps('precheck', inputs.shots.length) : [];");
    expect(text).toContain("const prechecks2 = staging ? runSteps('precheck2', inputs.shots.length) : [];");
    // The director's steps end with its runs sent back, named as a round's runs are.
    const review = directReviewSteps(107, 5);
    const sentBack = review.filter((s) => s.startsWith('redirect'));
    expect(sentBack).toEqual(runSteps('redirect', 107).slice(0, sentBack.length));
    expect(review.slice(-sentBack.length)).toEqual(sentBack.map((_, i) => redirectStep(i)));
    expect(sentBack.length).toBeGreaterThan(1);
    // After a round: every run of the rounds that follow it, and the steps between them.
    expect(stepsAfterRound('restage', 12)).toEqual(['look.2', 'redraw.2', 'render', 'mix']);
    expect(stepsAfterRound('precheck', 12)).toEqual(['precheck2', 'precheck2.2', 'precheck2.3', 'look.1', 'redraw.1', 'restage', 'restage.2', 'restage.3', 'look.2', 'redraw.2', 'render', 'mix']);
    expect(stepsAfterRound('redirect', 3).slice(0, 4)).toEqual(['kept', 'review', 'maps', 'ownset']);
    // Every round of the render is read through the one rule, and a saved answer is read as it was saved.
    expect(text.match(/await this\.roundAnswers\('?[a-z]+'?, runs, round, inputs, title, plan\)/g)).toHaveLength(3);
    expect(text.match(/this\.stageInBatch\(/g)).toHaveLength(2);
    expect(text).not.toMatch(/savedAs\.refine\(/);
  });

  it('carried on with the same shots, or one shot fewer: nothing is asked, nothing is dropped, every saved scene of the round is kept', async () => {
    // (A) The same list.
    expect((await carriedOn(sh(1, 12), sh(1, 12))).staged).toEqual(stagedBy('attempt-1', sh(1, 12)));
    // (B) One shot fewer at the front: every other shot sits one place back, some in another run.
    expect((await carriedOn(sh(1, 12), sh(2, 12))).staged).toEqual(stagedBy('attempt-1', sh(2, 12)));
    // (G) Fewer runs than were saved: what the runs it no longer has saved is read too.
    expect((await carriedOn(sh(1, 12), ['SH003', 'SH011', 'SH012'])).staged).toEqual(stagedBy('attempt-1', ['SH003', 'SH011', 'SH012']));
  });

  it('carried on with a shot more: the saved runs are read, the new shot keeps the staging it has, and no run is asked', async () => {
    // (C) One more at the front, still three runs: SH000 has no saved scene and is not asked for.
    const c = await carriedOn(sh(1, 11), ['SH000', ...sh(1, 11)]);
    expect(c.staged).toEqual(stagedBy('attempt-1', sh(1, 11)));
    expect(c.asks).toEqual({ precheck: 'saved', 'precheck.2': 'saved', 'precheck.3': 'saved' });
    // (D) One more at the front, and the round needs a run more than was saved: that run is of SH010, whose scene the
    // second run saved. It was asked and paid for again, and its save dropped the look review, the redraw, the
    // render and the mix.
    const d = await carriedOn(sh(1, 10), ['SH000', ...sh(1, 10)]);
    expect(d.asks).toEqual({ precheck: 'saved', 'precheck.2': 'saved', 'precheck.3': 'later' });
    expect(d.staged).toEqual(stagedBy('attempt-1', sh(1, 10)));
    // (H) One more in the middle: the same, and SH011's scene is taken from the second run's saved answer.
    const h = await carriedOn([...sh(1, 5), ...sh(7, 11)], sh(1, 11));
    expect(h.asks).toEqual({ precheck: 'saved', 'precheck.2': 'saved', 'precheck.3': 'later' });
    expect(h.staged).toEqual(stagedBy('attempt-1', [...sh(1, 5), ...sh(7, 11)]));
    // (F) Five new shots before the one that was staged again: the saved run is read for it, and nothing is asked.
    const f = await carriedOn(['SH006'], sh(1, 6));
    expect(f.asks).toEqual({ precheck: 'saved', 'precheck.2': 'later' });
    expect(f.staged).toEqual({ SH006: 'attempt-1' });
  });

  it('carried on with other shots altogether: the saved answer stands, and no scene of it is put on another shot', async () => {
    // (E) The saved run holds nothing for today's round. It was asked again (paid), and its save dropped every step
    // saved after it. It stands: the round's shots keep the staging they have.
    const e = await carriedOn(['SH001', 'SH002'], ['SH007', 'SH008']);
    expect(e.asks).toEqual({ precheck: 'saved' });
    expect(e.staged).toEqual({});
    // And a round that had no run at all before, in a job that went on past it: not asked either.
    const none = await carriedOn([], sh(1, 3));
    expect(none.asks).toEqual({ precheck: 'later' });
    expect(none.staged).toEqual({});
  });

  it('a run whose shots all have a saved scene is not asked, though nothing is saved after the round yet', async () => {
    const { ctx, kept } = fakeCtx();
    // The first attempt staged SH001 to SH010 again in two runs and stopped before the look review.
    expect((await attempt(ctx, 'attempt-1', sh(1, 10), { dies: 'look.1' })).paid).toEqual(['precheck: SH001 SH002 SH003 SH004 SH005', 'precheck.2: SH006 SH007 SH008 SH009 SH010']);
    const saved = savedOf(kept);
    // Carried on with a shot more at the front, the third run is of SH010 alone: its scene is saved.
    const two = await attempt(ctx, 'attempt-2', ['SH000', ...sh(1, 10)], { dies: 'look.1' });
    expect(two.paid).toEqual([]);
    expect(savedOf(kept)).toBe(saved);
    const three = await attempt(ctx, 'attempt-3', ['SH000', ...sh(1, 10)]);
    expect(three.asks).toEqual({ precheck: 'saved', 'precheck.2': 'saved', 'precheck.3': 'held' });
    expect(three.paid).toEqual(AFTER);
    expect(three.staged).toEqual(stagedBy('attempt-1', sh(1, 10)));
  });

  it('a new shot at the end of a round the job went on past is not asked: its run would drop every step saved after it', async () => {
    const grown = await carriedOn(sh(1, 5), sh(1, 6));
    expect(grown.asks).toEqual({ precheck: 'saved', 'precheck.2': 'later' });
    expect(grown.staged).toEqual(stagedBy('attempt-1', sh(1, 5)));
  });

  it('a run is asked as it always was where nothing is lost by it: a first pass, a round stopped half way, a new shot with nothing saved after it', async () => {
    // A first pass asks every run (carriedOn's first attempt), whatever is asked of the checkpoint first.
    const fresh = fakeCtx();
    expect((await attempt(fresh.ctx, 'attempt-1', sh(1, 7))).asks).toEqual({ precheck: 'ask', 'precheck.2': 'ask' });
    // Stopped in its second run: carried on, the first is read and the second asked.
    const half = fakeCtx();
    expect((await attempt(half.ctx, 'attempt-1', sh(1, 10), { dies: 'precheck.2' })).paid).toEqual(['precheck: SH001 SH002 SH003 SH004 SH005']);
    const rest = await attempt(half.ctx, 'attempt-2', sh(1, 10));
    expect(rest.asks).toEqual({ precheck: 'saved', 'precheck.2': 'ask' });
    expect(rest.paid).toEqual(['precheck.2: SH006 SH007 SH008 SH009 SH010', ...AFTER]);
    expect(rest.staged).toEqual({ ...stagedBy('attempt-1', sh(1, 5)), ...stagedBy('attempt-2', sh(6, 10)) });
    // Stopped after the round with nothing saved after it, and a shot more at the end: its run is asked (nothing
    // paid for is dropped by it), the saved run is not.
    const open = fakeCtx();
    await attempt(open.ctx, 'attempt-1', sh(1, 5), { dies: 'look.1' });
    const more = await attempt(open.ctx, 'attempt-2', sh(1, 6));
    expect(more.asks).toEqual({ precheck: 'saved', 'precheck.2': 'ask' });
    expect(more.paid).toEqual(['precheck.2: SH006', ...AFTER]);
    // An attempt that worked an earlier step out afresh carries nothing on: every run is asked, as a first pass.
    const again = await attempt(open.ctx, 'attempt-3', sh(1, 6), { direct: false });
    expect(again.asks).toEqual({ precheck: 'ask', 'precheck.2': 'ask' });
    expect(again.paid).toEqual(['precheck: SH001 SH002 SH003 SH004 SH005', 'precheck.2: SH006', ...AFTER]);
  });

  it('a round with fewer runs than it had: what a run it no longer has saved is still read, and never asked for', async () => {
    const { ctx, kept } = fakeCtx();
    await attempt(ctx, 'attempt-1', sh(1, 6));
    const writes = kept.writes;
    const before = JSON.stringify(kept.checkpoint);
    // SH001 is put right: the round is one run of SH002 to SH006, and SH006's scene is under run 2's step.
    expect(await attempt(ctx, 'attempt-2', sh(2, 6))).toMatchObject({ paid: [], staged: stagedBy('attempt-1', sh(2, 6)) });
    // Read only: nothing was saved or dropped.
    expect(kept.writes).toBe(writes);
    expect(JSON.stringify(kept.checkpoint)).toBe(before);
    // A step is passed over, not asked for, when it is not saved, when it no longer reads as it was saved, and when a
    // step before it was worked out afresh (the job is no longer carrying on from what was saved).
    const steps = new StepCheckpoint<string>(ctx, order, 'v1');
    await steps.load();
    expect((await savedPastRuns(steps, ['precheck.3'], Called)).map((x) => x.step)).toEqual([]);
    expect((await savedPastRuns(steps, ['precheck.2'], Called.refine(() => false))).map((x) => x.step)).toEqual([]);
    expect((await savedPastRuns(steps, ['precheck.2', 'precheck.3'], Called)).map((x) => x.step)).toEqual(['precheck.2']);
    await steps.step('direct', z.object({ ok: z.literal(false) }), async () => ({ ok: false as const }));
    expect((await savedPastRuns(steps, ['precheck.2'], Called)).map((x) => x.step)).toEqual([]);
  });
});

describe('the finished film is stored once (KI-907)', () => {
  const film = (o: Partial<{ id: string; storageKey: string; mimeType: string; provider: string | null; checksumSha256: string | null; metadata: unknown }> = {}) => ({ id: 'asset-1', storageKey: 'projects/p/video_clip/asset-1.mp4', mimeType: 'video/mp4', provider: 'remotion', checksumSha256: 'abc', metadata: { renderId: 'render-1', storyboardVersion: 3, attributions: [] }, ...o });

  it('the film an earlier attempt of this render stored, byte for byte, is found', () => {
    expect(storedFilmOf([film({ id: 'other', metadata: { renderId: 'render-0' } }), film()], 'render-1', 'abc')?.id).toBe('asset-1');
  });

  it('anything else is stored as before: other bytes, another render\'s film, a row that names no render, another maker\'s clip', () => {
    expect(storedFilmOf([film()], 'render-1', 'def')).toBeNull();
    expect(storedFilmOf([film()], 'render-2', 'abc')).toBeNull();
    expect(storedFilmOf([film({ metadata: {} }), film({ metadata: null }), film({ checksumSha256: null })], 'render-1', 'abc')).toBeNull();
    expect(storedFilmOf([film({ provider: 'order-rehearsal' }), film({ mimeType: 'video/webm' })], 'render-1', 'abc')).toBeNull();
    expect(storedFilmOf([], 'render-1', 'abc')).toBeNull();
  });
});

describe('the scenes the look review never scored are named (KI-908)', () => {
  const THRESHOLD = 6;
  const scenes: LookScene[] = Array.from({ length: 10 }, (_, i) => ({ id: `SH${String(i + 1).padStart(3, '0')}`, shotKey: `SH${String(i + 1).padStart(3, '0')}`, startMs: i * 4000, endMs: (i + 1) * 4000, brief: 'the brief' }));
  const asked: LookAsked[] = scenes.map((s) => ({ id: s.id, shotKey: s.shotKey }));
  const marks = (n: number) => ({ styleMatch: n, legibility: n, composition: n, onBrief: n, physics: n, issues: [] as string[] });
  /** A look as the job runs it: the batches in turn; one refused only a note, a scene with no answer only a note. */
  const round = (asking: readonly LookScene[], o: { refused?: number; silent?: string[]; mark?: (id: string) => number } = {}) => {
    const scores: LookSceneScore[] = [];
    const notes: string[] = [];
    batches([...asking]).forEach((batch, n) => {
      if (n === o.refused) {
        notes.push(`${batch.map((b) => b.id).join(', ')}: not judged (the call would pass the render's ceiling less what it keeps for its fixes)`);
        return;
      }
      for (const sc of batch) {
        const score = scoreOf(sc, o.silent?.includes(sc.id) ? undefined : { id: sc.id, ...marks(o.mark?.(sc.id) ?? 8) }, THRESHOLD);
        if (score) scores.push(score);
        else notes.push(`${sc.id}: the judge gave no score`);
      }
    });
    return { asked: asking.map((s) => ({ id: s.id, shotKey: s.shotKey })), scores, notes };
  };
  const report = (rounds: ReturnType<typeof round>[]): LookReviewReport => {
    const kept = rounds[0]!.scores.map((x) => rounds[1]?.scores.find((y) => y.id === x.id) ?? x);
    return LookReviewReport.parse({ ran: true, threshold: THRESHOLD, rounds: rounds.length, scenes: kept, ok: kept.every((x) => x.ok), notes: rounds.flatMap((r) => r.notes), unjudged: unjudgedScenes(rounds) });
  };

  it('a batch the ceiling refuses: its scenes are listed, and the check is not ok though every judged scene passed', () => {
    const first = round(scenes, { refused: 1 });
    const look = report([first]);
    expect(first.scores).toHaveLength(6);
    expect(look.ok).toBe(true);
    expect(look.unjudged).toEqual(asked.slice(4, 8));
    expect(lookCheck(look, false)).toEqual({ name: 'look', ok: false, detail: 'every judged scene scores 6+ of 10; 4 scene(s) were not judged: SH005, SH006, SH007, SH008' });
  });

  it('every asked scene scored: unjudged is empty and the check is as it was', () => {
    const passed = report([round(scenes)]);
    expect(passed.unjudged).toEqual([]);
    expect(lookCheck(passed, false)).toEqual({ name: 'look', ok: true, detail: 'every judged scene scores 6+ of 10' });
    const under = report([round(scenes, { mark: (id) => (id === 'SH003' ? 2 : 8) })]);
    expect(under.unjudged).toEqual([]);
    expect(lookCheck(under, false)).toEqual({ name: 'look', ok: false, detail: lookTiersLine(under.scenes, THRESHOLD) });
    // A report written before the field has none: read as it was.
    const { unjudged: _none, ...before } = passed;
    expect(LookReviewReport.safeParse(before).success).toBe(true);
    expect(lookCheck(before, false)).toEqual({ name: 'look', ok: true, detail: 'every judged scene scores 6+ of 10' });
  });

  it('across the rounds: a scene the second look scores is judged; one neither scored stays listed; under the bar and unjudged are both said', () => {
    // The first look loses a batch and one scene of another; the second is asked about two of them and scores one.
    const first = round(scenes, { refused: 0, silent: ['SH010'], mark: (id) => (id === 'SH006' ? 2 : 8) });
    const second = round(scenes.filter((s) => ['SH001', 'SH002'].includes(s.id)), { silent: ['SH002'] });
    expect(unjudgedScenes([first, second])).toEqual([asked[1], asked[2], asked[3], asked[9]]);
    // A second look that scored nothing at all (null) changes nothing of the first's.
    expect(unjudgedScenes([first, null])).toEqual([asked[0], asked[1], asked[2], asked[3], asked[9]]);
    const look = report([first, second]);
    const check = lookCheck(look, false);
    expect(check.ok).toBe(false);
    expect(check.detail).toBe(`${lookTiersLine(look.scenes, THRESHOLD)}; 4 scene(s) were not judged: SH002, SH003, SH004, SH010`);
  });

  it('many unjudged: the first eight by shot key, the rest counted; a scene with no shot key by its id', () => {
    const many: LookAsked[] = [{ id: 'card-1', shotKey: null }, ...Array.from({ length: 79 }, (_, i) => ({ id: `sc-${i}`, shotKey: `SH${String(i + 1).padStart(3, '0')}` }))];
    const look: LookReviewReport = { ran: true, threshold: THRESHOLD, rounds: 1, scenes: [], ok: true, notes: [], unjudged: many };
    expect(UNJUDGED_NAMED).toBe(8);
    expect(lookCheck(look, false).detail).toBe('every judged scene scores 6+ of 10; 80 scene(s) were not judged: card-1, SH001, SH002, SH003, SH004, SH005, SH006, SH007 and 72 more');
  });

  it('a review that did not run is said as it was, with no unjudged list', () => {
    const notRun: LookReviewReport = { ran: false, threshold: THRESHOLD, rounds: 0, scenes: [], ok: true, notes: ['not run: the look judge call could not be made (over the ceiling or it failed)'] };
    expect(lookCheck(notRun, false)).toEqual({ name: 'look', ok: false, detail: 'not run: the look judge call could not be made (over the ceiling or it failed)' });
    expect(lookCheck({ ...notRun, notes: ['not run: the AI provider is MOCK (no vision)'] }, true)).toEqual({ name: 'look', ok: true, detail: 'not run: the AI provider is MOCK (no vision)' });
  });
});

describe("a round of re-staging that does not fit whole at the batch's price (KI-962)", () => {
  /** A round of calls at `each` list price, with `left` US$ under the ceiling; `asked`: what the ceiling was asked. */
  const round = async (calls: number, left: number, each: number | null = 0.15) => {
    const asked: (number | null)[] = [];
    const share = await shareInBatch({ estimates: Array.from({ length: calls }, () => each), priceFactor: 0.5, maxUsd: 25, fits: async (usd) => (asked.push(usd), usd !== null && usd <= left + 1e-9) });
    return { ...share, asked };
  };

  it('goes whole where it fits, with nothing said, and the ceiling is asked once', async () => {
    expect(await round(8, 0.6)).toEqual({ sent: 8, note: null, asked: [0.6] });
    expect(await round(1, 0.075)).toEqual({ sent: 1, note: null, asked: [0.075] });
    expect(await round(0, 1)).toMatchObject({ sent: 0, note: null });
  });

  it('else goes as far as the ceiling allows: every number of calls that could fit is the one sent', async () => {
    for (const calls of [2, 3, 7, 8]) for (let fit = 1; fit < calls; fit++) expect((await round(calls, fit * 0.075 + 0.01)).sent, `${fit} of ${calls}`).toBe(fit);
    // US$0.31 left: four calls at the batch's price, where two at the full price were asked before.
    expect((await round(8, 0.31)).note).toBe("4 of 8 choreographer calls sent as one batch: at the batch price (≈ $0.600) all of them would pass the render's ceiling of $25; the others are asked one by one, as far as it allows");
  });

  it('sends none where not even one fits, or a call has no price, and says why', async () => {
    expect(await round(3, 0.07)).toMatchObject({ sent: 0, note: "3 choreographer call(s) not sent as one batch: at the batch price (≈ $0.225) they would pass the render's ceiling of $25; asked one by one" });
    expect(await round(3, 5, null)).toMatchObject({ sent: 0, note: '3 choreographer call(s) not sent as one batch: they have no price; asked one by one' });
  });
});
