import { scriptStyleProfile } from '@docengine/core';
import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { ProviderError, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { CostCeiling, CostCeilingError, StepCheckpoint } from '@docengine/story/shared';
import { describe, expect, it } from 'vitest';
import { askBeats, askRepair, askShots, halves, partWords, tooLong, type Asking } from './asking.ts';
import { DEFAULT_STORYBOARD_CONFIG, storyboardSteps } from './config.ts';
import type { DraftBeat, StoryboardDraft, StoryboardFacts } from './draft.ts';
import { resolveBeats, resolveShots, sortShots } from './normalize.ts';
import type { ShotsOutput, SubjectOutput } from './schemas.ts';
import { FakeStoryboardAI, domainFilm, fakeBeats, fakeShot } from './testing.ts';

/**
 * A planning answer cut off at the output limit (NS-6): the call is asked once more as two halves, inside the job's
 * ceiling, and the two answers joined are the storyboard the one answer would have been; nothing answered is asked
 * again, by this attempt or by a retry; a half cut off too stops the job with a sentence its owner can act on. A
 * scripted planner stands in for the model, the job's row and ledger are held in memory, the checkpoint and the
 * ceiling are the real ones. Nothing is sent anywhere.
 */

type Kind = 'beats' | 'shots' | 'repair';

/** A scripted planner whose answer is cut off when one call asks for more than `limit` blocks (beats) or beats (shots, repair). */
class LimitedAI extends FakeStoryboardAI {
  limit: Partial<Record<Kind, number>> = {};
  /** What each call was asked to plan, in the order asked: the blocks of a beats brief, the beats of a shots or repair brief. */
  asked: { kind: Kind; of: string[] }[] = [];
  constructor() {
    super();
    // A shot over each beat the brief names, on the beat's own range (the default answer knows only the last beats call).
    this.shots = (prompt): ShotsOutput => ({ shots: [...prompt.matchAll(/^- (VB\d+) "[^"]*" (\S+) → (\S+): plan as/gm)].map((m) => fakeShot(m[1]!, { from: m[2]!, to: m[3]! })), beats: [] });
  }

  of(kind: Kind) {
    return this.asked.filter((x) => x.kind === kind).map((x) => x.of.join(' '));
  }

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const user = req.messages.map((m) => m.content).join('\n');
    const kind = req.task.split('.')[1] as Kind;
    const named = (re: RegExp) => user.match(re)![1]!.split(', ');
    const of = kind === 'beats' ? [...user.matchAll(/^### Block (\S+)/gm)].map((m) => m[1]!) : named(kind === 'shots' ? /Plan the shots of ([^:]+):/ : /Return replacement shots for ([^:]+):/);
    this.asked.push({ kind, of });
    // The provider's own words for an answer that ran into the output limit, billed all the same.
    if (of.length > (this.limit[kind] ?? Infinity)) throw new ProviderError('acme', `${req.task}: output truncated at max_tokens=${req.maxTokens}`, false, { meta: { provider: 'acme', model: 'fake-model', mock: false, usage: [{ unit: 'OUTPUT_TOKENS', quantity: req.maxTokens ?? 0 }] } });
    return super.generateObject(req);
  }
}

/**
 * A scripted planner whose next answers to a kind of call do not match what was asked for, as the provider says it, and
 * what each call was told after its brief about the answer before it (KI-998).
 */
class SlippingAI extends LimitedAI {
  slips: Partial<Record<Kind, number>> = {};
  /** What the calls of a kind fail with. */
  failure = (task: string) => new ProviderError('acme', `${task}: output did not match S (shots.3.shotType: Invalid option)`, true, { meta: { provider: 'acme', model: 'fake-model', mock: false, usage: [{ unit: 'OUTPUT_TOKENS', quantity: 100 }] } });
  told: { kind: Kind; again: string | null }[] = [];

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const kind = req.task.split('.')[1] as Kind;
    const [, again = null] = req.messages.at(-1)!.content.split('\n\nYOUR PREVIOUS ANSWER');
    this.told.push({ kind, again });
    const left = this.slips[kind] ?? 0;
    if (left <= 0) return super.generateObject(req);
    this.slips[kind] = left - 1;
    throw this.failure(req.task);
  }

  asksOf(kind: Kind) {
    return this.told.filter((x) => x.kind === kind).map((x) => x.again);
  }
}

/** What every call costs in these tests, answered or cut off. */
const CALL_USD = 1;

/** A job's row and ledger in memory: its saved progress, and what its calls have cost. */
function job(ai: FakeStoryboardAI, checkpoint: unknown = null) {
  const state = { checkpoint, spentUsd: 0 };
  const progress: string[] = [];
  const ctx = {
    job: { id: 'job-1', type: 'VISUAL_PLAN' },
    signal: new AbortController().signal,
    providers: { ai },
    progress: async (message: string) => {
      progress.push(message);
    },
    // The ledger bills a call that is answered, and one that fails with usage (a cut-off answer).
    callProvider: async (_slot: string, _operation: string, fn: () => Promise<unknown>) => {
      try {
        const result = await fn();
        state.spentUsd += CALL_USD;
        return result;
      } catch (err) {
        if (err instanceof ProviderError && err.meta) state.spentUsd += CALL_USD;
        throw err;
      }
    },
    db: {
      job: {
        findUnique: async () => ({ checkpoint: state.checkpoint }),
        update: async ({ data }: { data: { checkpoint: unknown } }) => {
          state.checkpoint = structuredClone(data.checkpoint);
        },
      },
      $queryRaw: async () => [{ spent: String(state.spentUsd) }],
      // What a try leaves for the next one that is no work done (StepCheckpoint.leave).
      $executeRaw: async (_sql: TemplateStringsArray, checkpoint: string) => {
        state.checkpoint = JSON.parse(checkpoint);
      },
    },
  } as unknown as StageContext;
  return { ctx, state, progress };
}

const sequencesOf = (facts: StoryboardFacts) => [...new Set(facts.spine.blocks.map((b) => b.sequence))];
const sectionOf = (facts: StoryboardFacts, b: DraftBeat) => facts.spine.block(facts.spine.words[facts.spine.point(b.narration.from)!.position]!.blockKey)!.sequence;

/**
 * One attempt of a planning job, as the stage runs it: the beats, then each section's shots, resolved by the same code.
 * `checkpoint`: the progress an earlier attempt saved (a retry inherits it); `maxUsd`: the job's ceiling; `steps`: the
 * steps the job declares (default: today's).
 */
async function attempt(ai: FakeStoryboardAI, facts: StoryboardFacts, o: { checkpoint?: unknown; maxUsd?: number; batched?: boolean; steps?: string[] } = {}) {
  const j = job(ai, o.checkpoint ?? null);
  const sequences = sequencesOf(facts);
  const batched = o.batched ?? false;
  const steps = new StepCheckpoint<string>(j.ctx, o.steps ?? storyboardSteps(sequences, batched), 'prompts (test)');
  expect(await steps.load()).toBe(true);
  const ceiling = new CostCeiling(j.ctx, o.maxUsd ?? 100, 'Storyboard planning');
  const asking: Asking = { ctx: j.ctx, cfg: DEFAULT_STORYBOARD_CONFIG, steps, check: () => ceiling.check(), style: scriptStyleProfile(null), people: false, promptVersion: 'prompts (test)', models: {} };
  const notes: string[] = [];
  const plan = async (): Promise<StoryboardDraft> => {
    const out = await askBeats(asking, facts, { title: 'Corvel (test)', system: 'Plan the beats (test).', sequences, batched, candidates: [], owner: {}, notes });
    const { beats, subjects } = resolveBeats(out, facts, notes);
    let draft: StoryboardDraft = { approach: 'C', beats, shots: [], subjects, normalization: notes };
    for (const n of sequences) {
      const section = beats.filter((b) => sectionOf(facts, b) === n);
      const shots = await askShots(asking, facts, { title: 'Corvel (test)', system: 'Plan the shots (test).', section: n, beats: section, draft, candidates: [], owner: {}, replan: undefined, cache: sequences.length > 1 });
      draft = { ...draft, shots: sortShots([...draft.shots, ...resolveShots(shots.shots, section, draft, facts, notes).shots], facts.spine) };
    }
    return draft;
  };
  const result = await plan().then(
    (draft) => ({ draft, error: null }),
    (error: unknown) => ({ draft: null, error: error as Error }),
  );
  return { ...result, asking, notes, progress: j.progress, checkpoint: () => j.state.checkpoint as { steps: Record<string, unknown>; left?: Record<string, unknown> }, spentUsd: () => j.state.spentUsd };
}

/** The film of these tests: three sections, the first of several blocks. */
const film = () => domainFilm('history').facts;
const blocksOf = (facts: StoryboardFacts, n: number) => facts.spine.blocks.filter((b) => b.sequence === n).map((b) => b.key);

describe('a planning answer cut off at the output limit', () => {
  it('splits what a call plans at the middle, the order kept; one thing cannot be split', () => {
    expect(halves(['a', 'b', 'c', 'd'])).toEqual([['a', 'b'], ['c', 'd']]);
    expect(halves(['a', 'b', 'c'])).toEqual([['a', 'b'], ['c']]);
    expect(halves(['a'])).toBeNull();
    expect(halves([])).toBeNull();
  });

  it('asks a cut-off section again once, as two halves, and the storyboard is the one the single answer would have been', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const first = whole.draft!.beats.filter((b) => sectionOf(facts, b) === 1).map((b) => b.key);
    expect(first.length).toBeGreaterThanOrEqual(3);

    const ai = new LimitedAI();
    // Section 1 has more beats than one answer holds; half of them fit.
    ai.limit.shots = first.length - 1;
    const split = await attempt(ai, facts);
    expect(split.error).toBeNull();
    const [a, b] = halves(first)!;
    const rest = sequencesOf(facts).slice(1).map((n) => whole.draft!.beats.filter((x) => sectionOf(facts, x) === n).map((x) => x.key).join(' '));
    // The section whole (cut off), its first half, its second half, then every other section once.
    expect(ai.of('shots')).toEqual([first.join(' '), a.join(' '), b.join(' '), ...rest]);
    expect(ai.of('beats')).toHaveLength(1);
    // Beats and shots, their keys and their ranges: the same storyboard as from the one answer.
    expect(split.draft).toEqual(whole.draft);
    expect(split.draft!.shots.map((s) => s.key)).toEqual(whole.draft!.shots.map((s) => s.key));
    expect(split.notes).toEqual(whole.notes);
    // The cut-off call is saved as cut off, each half as an answer; the halves' models are the version's record.
    const steps = split.checkpoint().steps;
    expect(steps['shots.1']).toEqual({ cutOff: true });
    expect(Object.keys(steps)).toEqual(['beats', 'shots.1', 'shots.1.a', 'shots.1.b', 'shots.2', 'shots.3']);
    expect(split.asking.models).toMatchObject({ beats: 'fake-model', 'shots.1.a': 'fake-model', 'shots.1.b': 'fake-model', 'shots.2': 'fake-model' });
    expect(split.asking.models['shots.1']).toBeUndefined();
    expect(split.progress).toContain(`Planning the shots of section 1 (${first.join(', ')}): the answer was cut off at its length limit`);
    expect(split.progress).toContain(`Planning the first half of the shots of section 1 (${a.join(', ')}) (a model call)`);
  });

  it('asks a cut-off beats call again as the two halves of its blocks: the same beats, keyed in clock order', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const ai = new LimitedAI();
    const blocks = facts.spine.blocks.map((b) => b.key);
    ai.limit.beats = blocks.length - 1;
    const split = await attempt(ai, facts);
    expect(split.error).toBeNull();
    const [a, b] = halves(blocks)!;
    expect(ai.of('beats')).toEqual([blocks.join(' '), a.join(' '), b.join(' ')]);
    expect(split.draft).toEqual(whole.draft);
    expect(split.draft!.beats.map((x) => x.key)).toEqual(whole.draft!.beats.map((x) => x.key));
    expect(split.checkpoint().steps.beats).toEqual({ cutOff: true });

    // One call per section on a long scope: the section cut off is halved, the others are asked once.
    const long = new LimitedAI();
    const one = blocksOf(facts, 1);
    long.limit.beats = one.length - 1;
    const sections = await attempt(long, facts, { batched: true });
    expect(sections.error).toBeNull();
    const [a1, b1] = halves(one)!;
    expect(long.of('beats')).toEqual([one.join(' '), a1.join(' '), b1.join(' '), ...sequencesOf(facts).slice(1).map((n) => blocksOf(facts, n).join(' '))]);
    expect(sections.draft!.beats).toEqual(whole.draft!.beats);
    // A half's brief holds its own blocks and names its own range; nothing else of the task changes. (The briefs kept are those answered.)
    const [firstHalf, secondHalf, next] = long.prompts['storyboard.beats']!;
    const middle = `${a1.at(-1)}:end`;
    expect(firstHalf).toContain(`# Task\nPlan the visual beats from ⟨start⟩ to ${middle} (this part of section 1 only): every word in exactly one beat, beats in order, each from and to a cut point above.`);
    expect(secondHalf).toContain(`# Task\nPlan the visual beats from ${middle} to ${one.at(-1)}:end (this part of section 1 only): every word in exactly one beat, beats in order, each from and to a cut point above.`);
    expect([...secondHalf!.matchAll(/^### Block (\S+)/gm)].map((m) => m[1])).toEqual(b1);
    expect(next).toMatch(/\(section 2 only\): every word in exactly one beat/);
  });

  it('tells the second half of a beats call the subjects the first half proposed, and keeps each key\'s first subject', async () => {
    const facts = film();
    const blocks = facts.spine.blocks.map((b) => b.key);
    const [a, b] = halves(blocks)!;
    const place = (key: string, name: string): SubjectOutput => ({ key, kind: 'LOCATION', castId: null, anonymous: false, name, description: `${name} (test).`, era: null, location: null, approximateAge: null, clothing: null, physicalDescription: null, visualIdentity: { palette: [], silhouette: null, props: [] }, designDetails: [], rules: [], claimKeys: [] });
    const ai = new LimitedAI();
    ai.limit.beats = blocks.length - 1;
    // The first half proposes the harbour; the second names it again under its key, and adds the council hall.
    ai.beats = (prompt) => ({ ...fakeBeats(prompt), subjects: prompt.includes(`### Block ${a[0]} `) ? [place('CS01', 'The harbour')] : [place('CS01', 'The harbour'), place('CS02', 'The council hall')] });
    const split = await attempt(ai, facts);
    expect(split.error).toBeNull();
    const [firstHalf, secondHalf] = ai.prompts['storyboard.beats']!;
    expect(firstHalf).not.toMatch(/Keep these keys for the same subjects/);
    expect(secondHalf).toMatch(/- CS01 The harbour \(LOCATION; RECONSTRUCTION\): The harbour \(test\)\.\nKeep these keys for the same subjects; number new ones after them\./);
    expect([...secondHalf!.matchAll(/^### Block (\S+)/gm)].map((m) => m[1])).toEqual(b);
    expect(split.draft!.subjects.map((s) => `${s.key} ${s.spec.name}`)).toEqual(['CS01 The harbour', 'CS02 The council hall']);
    expect(split.notes).toEqual([]);
  });

  it('asks nothing again that was answered: not in the attempt, and not in a retry that inherits its saved progress', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const first = whole.draft!.beats.filter((b) => sectionOf(facts, b) === 1).map((b) => b.key);
    const [a, b] = halves(first)!;

    // An attempt stopped after the first half: the beats, the cut-off and that half are what it saved.
    const ai = new LimitedAI();
    ai.limit.shots = first.length - 1;
    const stopped = await attempt(ai, facts);
    expect(stopped.error).toBeNull();
    const saved = structuredClone(stopped.checkpoint());
    delete saved.steps['shots.1.b'];
    delete saved.steps['shots.2'];
    delete saved.steps['shots.3'];

    // The retry: no beats call, not the call that was cut off, not the first half. The second half, then the rest.
    const again = new LimitedAI();
    again.limit.shots = first.length - 1;
    const retry = await attempt(again, facts, { checkpoint: saved });
    expect(retry.error).toBeNull();
    expect(again.of('beats')).toEqual([]);
    expect(again.of('shots')[0]).toBe(b.join(' '));
    expect(again.of('shots')).not.toContain(first.join(' '));
    expect(again.of('shots')).not.toContain(a.join(' '));
    expect(again.asked).toHaveLength(1 + sequencesOf(facts).length - 1);
    expect(retry.draft).toEqual(whole.draft);
    expect(retry.progress).toContain(`Planning the shots of section 1 (${first.join(', ')}): the answer of an earlier attempt was cut off at its length limit, so the same call is not made again (no model call)`);
  });

  it('carries on a job that failed before the halves existed: its saved calls are reused, the one that was cut off is asked once more, then as halves', async () => {
    const facts = film();
    const sequences = sequencesOf(facts);
    const whole = await attempt(new LimitedAI(), facts);
    // Saved under the steps as they were declared before: the beats and section 1's shots answered, section 2's call failed.
    const before = await attempt(new LimitedAI(), facts, { steps: ['beats', ...sequences.map((n) => `shots.${n}`), 'repair'] });
    const saved = structuredClone(before.checkpoint());
    delete saved.steps['shots.2'];
    delete saved.steps['shots.3'];
    expect(Object.keys(saved.steps)).toEqual(['beats', 'shots.1']);

    const second = whole.draft!.beats.filter((b) => sectionOf(facts, b) === 2).map((b) => b.key);
    expect(second.length).toBeGreaterThanOrEqual(2);
    const ai = new LimitedAI();
    ai.limit.shots = second.length - 1;
    // Section 1 has more beats than the limit too: its saved answer is not asked for again, so the limit never meets it.
    const resumed = await attempt(ai, facts, { checkpoint: saved });
    expect(resumed.error).toBeNull();
    const [a, b] = halves(second)!;
    expect(ai.of('beats')).toEqual([]);
    expect(ai.of('shots').slice(0, 3)).toEqual([second.join(' '), a.join(' '), b.join(' ')]);
    expect(ai.asked).toHaveLength(3 + sequences.length - 2);
    expect(resumed.draft).toEqual(whole.draft);
  });

  it('stops with a sentence the owner can act on when a half is cut off too, and a retry pays for nothing', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const first = whole.draft!.beats.filter((b) => sectionOf(facts, b) === 1).map((b) => b.key);
    const ai = new LimitedAI();
    ai.limit.shots = 0;
    const failed = await attempt(ai, facts);
    expect(failed.error).toBeInstanceOf(NonRetryableError);
    expect(failed.error!.message).toBe('Section 1 of the script is too long to plan in one go: the answer was cut off, and again when the section was asked in two halves. Shorten that section, then plan the storyboard again.');
    // The whole, then the first half: the second half is not asked once the first is cut off.
    expect(ai.of('shots')).toEqual([first.join(' '), halves(first)![0].join(' ')]);
    expect(failed.checkpoint().steps).toMatchObject({ 'shots.1': { cutOff: true }, 'shots.1.a': { cutOff: true } });
    expect(failed.spentUsd()).toBe(3 * CALL_USD);

    // A retry of the job inherits what was saved: it asks nothing, pays nothing and says the same.
    const again = new LimitedAI();
    again.limit.shots = 0;
    const retry = await attempt(again, facts, { checkpoint: failed.checkpoint() });
    expect(retry.error!.message).toBe(failed.error!.message);
    expect(again.asked).toEqual([]);
    expect(retry.spentUsd()).toBe(0);

    // The sentence names no step, limit or setting, and fits the 200 characters a card shows of a failure.
    for (const sentence of [tooLong(partWords(12, true), true), tooLong(partWords(12, true), false), tooLong(partWords(null, true), true), tooLong(partWords(null, false), true), tooLong(partWords(null, false), false)].map((e) => e.message)) {
      expect(sentence).not.toMatch(/max_tokens|truncated|token|\[|\]|[A-Z]{3,}|shots\.\d|beats\.\d/);
      expect(sentence.length).toBeLessThanOrEqual(200);
      expect(sentence).not.toMatch(/\n/);
    }
    expect(tooLong(partWords(null, true), true).message).toBe('The script is too long to plan in one go: the answer was cut off, and again when the script was asked in two halves. Shorten the script, then plan the storyboard again.');
    expect(tooLong(partWords(2, true), false).message).toBe('Section 2 of the script is too long to plan in one go: the answer was cut off, and the section cannot be asked in smaller parts. Shorten that section, then plan the storyboard again.');
  });

  it('keeps the halves inside the job\'s ceiling: a call that does not fit is not made, and what was saved is kept for the retry', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const first = whole.draft!.beats.filter((b) => sectionOf(facts, b) === 1).map((b) => b.key);
    const ai = new LimitedAI();
    ai.limit.shots = first.length - 1;
    // The beats call and the cut-off call are billed: $2 spent, over a ceiling of $1.50 before the first half.
    const stopped = await attempt(ai, facts, { maxUsd: 1.5 });
    expect(stopped.error).toBeInstanceOf(CostCeilingError);
    expect(stopped.error!.message).toBe('Storyboard planning stopped: estimated spend $2.00 exceeds the per-job ceiling of $1.5');
    expect(ai.of('shots')).toEqual([first.join(' ')]);
    expect(stopped.spentUsd()).toBe(2 * CALL_USD);
    expect(Object.keys(stopped.checkpoint().steps)).toEqual(['beats', 'shots.1']);

    // With one call of room left the first half is made, and the second is stopped before it is paid for.
    const tight = new LimitedAI();
    tight.limit.shots = first.length - 1;
    const half = await attempt(tight, facts, { maxUsd: 2.5 });
    expect(half.error).toBeInstanceOf(CostCeilingError);
    expect(tight.of('shots')).toEqual([first.join(' '), halves(first)![0].join(' ')]);
    expect(Object.keys(half.checkpoint().steps)).toEqual(['beats', 'shots.1', 'shots.1.a']);
  });

  it('halves a repair that is cut off; a half cut off too leaves its beats as they are and the job goes on', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const draft = whole.draft!;
    const beats = draft.beats.slice(0, 3);
    const repairOf = (prompt: string) => ({ beats: prompt.match(/Return replacement shots for ([^:]+):/)![1]!.split(', ').map((key) => ({ beatKey: key, shots: [fakeShot(key, draft.beats.find((b) => b.key === key)!.narration)] })) });
    const run = async (limit: number) => {
      const ai = new LimitedAI();
      ai.repair = repairOf;
      ai.limit.repair = limit;
      const j = job(ai);
      const steps = new StepCheckpoint<string>(j.ctx, storyboardSteps(sequencesOf(facts), false), 'prompts (test)');
      await steps.load();
      const notes: string[] = [];
      const asking: Asking = { ctx: j.ctx, cfg: DEFAULT_STORYBOARD_CONFIG, steps, check: async () => {}, style: scriptStyleProfile(null), people: false, promptVersion: 'prompts (test)', models: {} };
      const out = await askRepair(asking, facts, { title: 'Corvel (test)', system: 'Repair (test).', beats, draft, findings: [], partition: [], lost: [], owner: {}, what: `a repair of ${beats.map((b) => b.key).join(', ')}`, notes });
      return { ai, out, notes, steps: (j.state.checkpoint as { steps: Record<string, unknown> }).steps };
    };
    const split = await run(2);
    expect(split.ai.of('repair')).toEqual(['VB01 VB02 VB03', 'VB01 VB02', 'VB03']);
    expect(split.out.beats.map((b) => b.beatKey)).toEqual(['VB01', 'VB02', 'VB03']);
    expect(split.notes).toEqual([]);

    const partly = await run(1);
    expect(partly.ai.of('repair')).toEqual(['VB01 VB02 VB03', 'VB01 VB02', 'VB03']);
    expect(partly.out.beats.map((b) => b.beatKey)).toEqual(['VB03']);
    expect(partly.notes).toEqual(['repair of VB01, VB02: the answer was cut off at its length limit, as one call and again as a half of it; these beats keep their shots as they were']);
    expect(partly.steps).toMatchObject({ repair: { cutOff: true }, 'repair.a': { cutOff: true } });
  });

  it("on a channel with staging rules, tells each half its own lost shots, and both the owner's notes (KI-977)", async () => {
    const facts: StoryboardFacts = { ...film(), people: true };
    const beats = (await attempt(new LimitedAI(), facts)).draft!.beats.slice(0, 3);
    const draft: StoryboardDraft = { approach: 'C', beats, shots: [], subjects: [], normalization: [] };
    const lost = ['VB01', 'VB03'].map((beatKey) => ({ beatKey, from: '⟨start⟩', to: '1.1:end', description: `The lost moment of ${beatKey} (test).` }));
    const ai = new LimitedAI();
    ai.limit = { repair: 2 };
    ai.repair = () => ({ beats: [] });
    const j = job(ai);
    const steps = new StepCheckpoint<string>(j.ctx, storyboardSteps(sequencesOf(facts), false), 'prompts (test)');
    await steps.load();
    const asking: Asking = { ctx: j.ctx, cfg: DEFAULT_STORYBOARD_CONFIG, steps, check: async () => {}, style: scriptStyleProfile(null), people: false, promptVersion: 'prompts (test)', models: {} };
    await askRepair(asking, facts, { title: 'Corvel (test)', system: 'Repair (test).', beats, draft, findings: [], partition: [], lost, owner: { ownerNotes: ['Bigger crowds (test).'] }, what: 'a repair (test)', notes: [] });
    const told = ai.prompts['storyboard.repair']!.map((x) => [/The lost moment of VB01/.test(x), /The lost moment of VB03/.test(x), x.includes('- Bigger crowds (test).')]);
    expect(told.slice(-2)).toEqual([[true, false, true], [false, true, true]]);
  });
});

describe('a planning answer that does not match what was asked for (KI-998)', () => {
  it('is asked for once more at once, told what was wrong, and the storyboard is the one a right answer gives', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const ai = new SlippingAI();
    ai.slips = { beats: 1, shots: 1 };
    const run = await attempt(ai, facts);
    expect(run.error).toBeNull();
    expect(run.draft).toEqual(whole.draft);
    expect(ai.asksOf('beats')).toEqual([null, expect.stringContaining('storyboard.beats: output did not match S (shots.3.shotType: Invalid option)')]);
    // The first section's shots, asked twice; every other section once, and told nothing of it.
    const sections = sequencesOf(facts).length;
    expect(ai.asksOf('shots')).toEqual([null, expect.stringContaining('shots.3.shotType'), ...Array.from({ length: sections - 1 }, () => null)]);
    expect(run.spentUsd()).toBe(whole.spentUsd() + 2);
    expect(run.progress.filter((x) => /asked for once more/.test(x))).toHaveLength(2);
    // Saved as any other answer: a retry asks for nothing.
    const later = new SlippingAI();
    expect((await attempt(later, facts, { checkpoint: run.checkpoint() })).draft).toEqual(whole.draft);
    expect(later.told).toEqual([]);
  });

  it('fails the try, as before, when the second answer is wrong too: nothing is saved for that call', async () => {
    const ai = new SlippingAI();
    ai.slips = { shots: 2 };
    const run = await attempt(ai, film());
    expect(run.error).toMatchObject({ retryable: true, message: expect.stringMatching(/output did not match S/) });
    expect(ai.asksOf('shots')).toHaveLength(2);
    expect(Object.keys(run.checkpoint().steps)).toEqual(['beats']);
  });

  it('tells the job\'s next try what was wrong, with its first call and its only one: a slip that stays costs four calls, not six', async () => {
    const facts = film();
    const whole = await attempt(new LimitedAI(), facts);
    const ai = new SlippingAI();
    ai.slips = { shots: 4 };
    const calls: number[] = [];
    let saved: unknown;
    let run!: Awaited<ReturnType<typeof attempt>>;
    for (let n = 1; n <= 3; n++) {
      run = await attempt(ai, facts, { checkpoint: saved });
      expect(run.error).toMatchObject({ retryable: true, message: expect.stringMatching(/output did not match S/) });
      calls.push(ai.asksOf('shots').length);
      saved = structuredClone(run.checkpoint());
    }
    expect(calls).toEqual([2, 3, 4]);
    expect(ai.asksOf('shots')).toEqual([null, ...Array.from({ length: 3 }, () => expect.stringContaining('shots.3.shotType'))]);
    expect(run.progress).toContainEqual(expect.stringMatching(/^Planning the shots of section 1 .*: the answer of the last attempt did not have the form asked for; asked again, told what was wrong \(a model call\)$/));
    // A Retry of the job carries it on too. Answered, nothing of it is left, and the other sections are told nothing.
    const later = new SlippingAI();
    const retry = await attempt(later, facts, { checkpoint: saved });
    expect(retry.draft).toEqual(whole.draft);
    const others = sequencesOf(facts).length - 1;
    expect(later.asksOf('shots')).toEqual([expect.stringContaining('shots.3.shotType'), ...Array.from({ length: others }, () => null)]);
    expect(retry.checkpoint().left).toEqual({ 'mismatch.shots.1': null });
  });

  it('stays inside the job\'s ceiling: no second ask where it is reached, and a Retry with more to spend is told', async () => {
    const ai = new SlippingAI();
    ai.slips = { beats: 1 };
    const run = await attempt(ai, film(), { maxUsd: CALL_USD / 2 });
    expect(run.error).toBeInstanceOf(CostCeilingError);
    expect(ai.asksOf('beats')).toHaveLength(1);
    const retry = await attempt(ai, film(), { checkpoint: run.checkpoint() });
    expect(retry.error).toBeNull();
    expect(ai.asksOf('beats')).toEqual([null, expect.stringContaining('shots.3.shotType')]);
  });

  it('leaves a service that does not answer to the job\'s own retry', async () => {
    const ai = new SlippingAI();
    ai.slips = { beats: 1 };
    ai.failure = (task) => new ProviderError('acme', `${task}: HTTP 529 overloaded`, true, { status: 529 });
    expect((await attempt(ai, film())).error).toMatchObject({ retryable: true, status: 529 });
    expect(ai.asksOf('beats')).toEqual([null]);
  });
});
