import { type ScriptStyleProfile, type StoryboardInputs, type StoryboardQaFinding } from '@docengine/core';
import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { ProviderError, askedAgain, isOutputCutOff, isSchemaMismatch } from '@docengine/providers';
import type { StepCheckpoint } from '@docengine/story/shared';
import { z } from 'zod';
import { halfSteps, stepKind, type StoryboardConfig } from './config.ts';
import type { DraftBeat, DraftShot, DraftSubject, StoryboardDraft, StoryboardFacts } from './draft.ts';
import { addSectionSubjects, type LostShot } from './normalize.ts';
import { sentPrompt } from './prompts.ts';
import { beatsPrompt, repairPrompt, shotsPrompt } from './render.ts';
import { BeatsOutput, RepairOutput, ShotsOutput, type SubjectOutput } from './schemas.ts';
import type { SpineBlock } from './spine.ts';

/**
 * The storyboard job's paid planning calls (§2.11 S2, S4, S6), one at a time: each through the ledger, its answer saved
 * as a step of the job's checkpoint with the model that served it, so a retry never pays for it again.
 *
 * An answer cut off at the output limit is no answer, is billed all the same, and would be cut off again if the same
 * thing were asked again. So the cut-off is what the step saves (no retry makes that call again), and what the call
 * was to plan is asked once more as two halves, split at the middle with the order kept: steps "<step>.a" and
 * "<step>.b", each behind the job's cost ceiling like every paid call. The two answers joined are the answer the one
 * call would have given: beats and shots get their keys from code after the join, in clock order. A half that is cut
 * off too is saved as cut off as well, and stops the job with a sentence its owner can act on; the repair, which a
 * version can do without, goes on without that half instead.
 */

/** A model call's output as checkpointed: with the model that served it, so a resumed job records it too. */
const Called = <T>(schema: z.ZodType<T>) => z.object({ output: schema, model: z.string() }) as unknown as z.ZodType<{ output: T; model: string }>;

/** A call whose answer was cut off, as checkpointed in place of its output: the same call is not made (or paid) again. */
const CutOffMark = z.object({ cutOff: z.literal(true) });

/** What a call gives when its answer was cut off at the output limit. */
export const CUT_OFF = Symbol('the answer was cut off at the output limit');

/** The two halves of what a call plans, split at the middle with the order kept; null when there is nothing to split. */
export function halves<P>(part: readonly P[]): [P[], P[]] | null {
  if (part.length < 2) return null;
  const middle = Math.ceil(part.length / 2);
  return [part.slice(0, middle), part.slice(middle)];
}

/** What a planning call needs of its job. */
export interface Asking {
  ctx: Pick<StageContext, 'progress' | 'callProvider' | 'providers' | 'signal'>;
  cfg: Pick<StoryboardConfig, 'effort' | 'maxTokens' | 'models'>;
  steps: StepCheckpoint<string>;
  /** The job's cost ceiling: checked before every paid call, each half of a cut-off one included. */
  check: () => Promise<void>;
  style: ScriptStyleProfile;
  /** Whether the channel asks for people in every shot: every call is then told, last, what its stage draws. */
  people: boolean;
  promptVersion: string;
  /** The model that served each step (as the provider reported it, or as checkpointed). */
  models: Record<string, string>;
}

/** A kind of planning call: what is asked for, and how its answer is summed up in the ledger. */
export interface Question<T> {
  task: string;
  schema: z.ZodType<T>;
  schemaName: string;
  system: string;
  summarize: (x: T) => Record<string, unknown>;
  /** The job sends this system prompt again, one call after another: the provider caches it (COST-1; headers only). */
  cache?: boolean;
}

/**
 * One model call through the ledger, checkpointed with the model that served it; the call, or its reuse, reported as
 * progress. An answer cut off at the output limit is checkpointed as cut off, and CUT_OFF is what the call gives, now
 * and to every retry of the job.
 *
 * KI-998: an answer that does not match its schema is asked for once more at once, told what was wrong with it, behind
 * the job's cost ceiling. The job's next try asked the same question blind, for the same price, and could get the same
 * slip. Twice wrong fails the try, as one wrong answer did; what was wrong is left beside the saved steps, so the next
 * try, or a Retry of the job, says it with its first call, and makes no second one.
 */
export async function askStep<T>(a: Asking, step: string, q: Question<T>, content: string, what: string = step): Promise<T | typeof CUT_OFF> {
  const { ctx, cfg } = a;
  const kind = stepKind(step);
  // What was wrong with the last answer to this step, for the next call. No work done: the job gets no try back for it.
  const slip = `mismatch.${step}`;
  const lastSlip = () => a.steps.left(slip, z.string());
  const remember = (why: string | null) => a.steps.leave(slip, why, { done: false });
  let called = false;
  const saved = await a.steps.step<{ output: T; model: string } | { cutOff: true }>(step, z.union([Called(q.schema), CutOffMark]), async () => {
    called = true;
    const known = lastSlip();
    const again = 'the answer did not have the form asked for, so it is asked for once more, told what was wrong';
    const last = 'the answer of the last attempt did not have the form asked for; asked again, told what was wrong';
    const asks = known === null ? `Planning ${what} (a model call)` : `Planning ${what}: ${last} (a model call)`;
    await ctx.progress(asks, { step, ...(known === null ? {} : { again: true }) });
    const ask = (correction: string | null) =>
      ctx.callProvider(
        'ai',
        'generateObject',
        () =>
          ctx.providers.ai.generateObject({
            task: q.task,
            schema: q.schema,
            schemaName: q.schemaName,
            system: sentPrompt(q.system, a.style, a.people),
            ...(q.cache ? { cacheSystemPrompt: true } : {}),
            messages: [{ role: 'user', content: correction ? `${content}\n\n${correction}` : content }],
            effort: cfg.effort[kind],
            maxTokens: cfg.maxTokens[kind],
            ...(cfg.models[kind] ? { model: cfg.models[kind] } : {}),
            signal: ctx.signal,
          }),
        {
          request: { task: q.task, step, promptVersion: a.promptVersion, ...(correction ? { attempt: 2 } : {}) },
          summarize: (x) => q.summarize(x.object),
        },
      );
    try {
      const before = async (why: string) => {
        await remember(why);
        await a.check();
        await ctx.progress(`Planning ${what}: ${again} (a model call)`, { step, again: true, why: why.slice(0, 500) });
      };
      const r = await askedAgain(ask, before, known);
      return { output: r.object, model: r.meta.model ?? 'the provider default' };
    } catch (err) {
      if (err instanceof ProviderError && isSchemaMismatch(err)) await remember(err.message);
      // The ledger has the call, failed and billed. Saved as cut off, it is the one call no retry makes again.
      if (!isOutputCutOff(err)) throw err;
      return { cutOff: true as const };
    }
  });
  // After the answer is saved: it is paid for, and what was wrong with the one before it is settled.
  if (lastSlip() !== null) await remember(null);
  if ('cutOff' in saved) {
    await ctx.progress(called ? `Planning ${what}: the answer was cut off at its length limit` : `Planning ${what}: the answer of an earlier attempt was cut off at its length limit, so the same call is not made again (no model call)`, { step, cutOff: true, ...(called ? {} : { reused: true }) });
    return CUT_OFF;
  }
  if (!called) await ctx.progress(`Planning ${what}: the saved answer of an earlier attempt is reused (no model call)`, { step, reused: true });
  a.models[step] = saved.model;
  return saved.output;
}

/** Which half of a cut-off call is asked. */
export type Half = 'first' | 'second';

/**
 * A call, asked whole; when that answer is cut off, asked once more as two halves and the two answers joined. The
 * ceiling is checked before each of the calls. `cutOffAgain` is what a half cut off too comes to (or the whole, when
 * there is nothing to halve): an error thrown, or what stands in for the answer that is missing.
 */
export async function askHalved<P, T>(
  a: Asking,
  o: {
    step: string;
    question: Question<T>;
    /** What the call plans, in order (blocks for the beats, beats for the shots and the repair). */
    part: readonly P[];
    /** The brief of a part; `first` is the first half's answer when the second half is briefed. */
    content: (part: readonly P[], half: Half | null, first: T | null) => string;
    /** The call in words, for the activity log ("the shots of section 2 (VB05, VB06)"). */
    what: (part: readonly P[], half: Half | null) => string;
    join: (first: T, second: T, parts: readonly [readonly P[], readonly P[]]) => T;
    cutOffAgain: (halved: boolean, part: readonly P[]) => T;
  },
): Promise<T> {
  await a.check();
  const whole = await askStep(a, o.step, o.question, o.content(o.part, null, null), o.what(o.part, null));
  if (whole !== CUT_OFF) return whole;
  const parts = halves(o.part);
  if (!parts) return o.cutOffAgain(false, o.part);
  const [a1, b1] = halfSteps(o.step);
  const half = async (step: string, which: Half, first: T | null): Promise<T> => {
    const part = which === 'first' ? parts[0] : parts[1];
    await a.check();
    const out = await askStep(a, step, o.question, o.content(part, which, first), o.what(part, which));
    return out === CUT_OFF ? o.cutOffAgain(true, part) : out;
  };
  const first = await half(a1, 'first', null);
  return o.join(first, await half(b1, 'second', first), parts);
}

/** What was to be planned, as the sentence a job stops with names it. */
export interface PartWords {
  /** "Section 3 of the script". */
  name: string;
  /** The same, said again ("the section"). */
  again: string;
  /** What its owner can do, a sentence ("Shorten that section, then plan the storyboard again."). */
  remedy: string;
}

/** The words for a section of the script, or for the whole of what a job plans (all of the script, or the part previewed). */
export function partWords(section: number | null, whole: boolean): PartWords {
  if (section !== null) return { name: `Section ${section} of the script`, again: 'the section', remedy: 'Shorten that section, then plan the storyboard again.' };
  return whole
    ? { name: 'The script', again: 'the script', remedy: 'Shorten the script, then plan the storyboard again.' }
    : { name: 'This part of the script', again: 'this part', remedy: 'Plan a shorter part, or shorten this part of the script.' };
}

/**
 * What a job stops with when the answer for a part was cut off as one call and again as a half of it (or could not be
 * halved): what happened and what its owner can do, in one line. It is read on a phone as it is, so it names no step,
 * limit or setting, and stays under the 200 characters the "needs you" cards show of a failure.
 */
export function tooLong(p: PartWords, halved: boolean): NonRetryableError {
  return new NonRetryableError(`${p.name} is too long to plan in one go: the answer was cut off, and ${halved ? `again when ${p.again} was asked in two halves` : `${p.again} cannot be asked in smaller parts`}. ${p.remedy}`);
}

/** The subjects proposed so far, as a beats brief lists them. */
const proposed = (subjects: readonly SubjectOutput[]): DraftSubject[] =>
  subjects.map((s) => ({ key: s.key, spec: { ...s, castKind: null, basis: 'RECONSTRUCTION' as const, referenceAsset: { required: false, status: 'MISSING' as const, note: '' } } })) as DraftSubject[];

/**
 * S2: the beats call, or one per section on a long scope (each told the subjects proposed before it). A call cut off
 * is asked again as the two halves of its blocks, the second told the subjects the first proposed, as a section is
 * told those of the sections before it; no beat then runs across the middle, as none runs across two sections.
 */
export async function askBeats(
  a: Asking,
  facts: StoryboardFacts,
  o: { title: string; system: string; sequences: readonly number[]; batched: boolean; candidates: StoryboardInputs['candidates']; owner: { ownerNotes?: string[] }; notes: string[] },
): Promise<BeatsOutput> {
  const question: Question<BeatsOutput> = { task: 'storyboard.beats', schema: BeatsOutput, schemaName: 'StoryboardBeats', system: o.system, summarize: (x) => ({ beats: x.beats.length, subjects: x.subjects.length }), cache: o.batched && o.sequences.length > 1 };
  const ask = (step: string, sequence: number | undefined, held: readonly SubjectOutput[], what: string) => {
    const told = (first: BeatsOutput | null, section: number) => {
      const subjects = [...held];
      if (first) addSectionSubjects(subjects, first.subjects, section, []);
      return proposed(subjects);
    };
    return askHalved<SpineBlock, BeatsOutput>(a, {
      step,
      question,
      part: facts.spine.blocks.filter((b) => sequence === undefined || b.sequence === sequence),
      content: (part, half, first) => {
        const subjects = told(first, part[0]!.sequence);
        // Whole, the brief is the one it always was: the scope's (no subjects named), or the section's.
        return beatsPrompt(facts, { title: o.title, ...(sequence !== undefined ? { sequence, subjects } : subjects.length ? { subjects } : {}), ...(half ? { blocks: part.map((b) => b.key) } : {}), candidates: o.candidates, ...o.owner });
      },
      what: (_part, half) => (half ? `the ${half} half of ${what}` : what),
      join: (first, second, parts) => {
        const subjects = [...first.subjects];
        addSectionSubjects(subjects, second.subjects, parts[1][0]!.sequence, o.notes);
        return { beats: [...first.beats, ...second.beats], subjects };
      },
      cutOffAgain: (halved) => {
        throw tooLong(partWords(sequence ?? null, facts.scopeKind === 'FULL'), halved);
      },
    });
  };
  if (!o.batched) return ask('beats', undefined, [], 'the visual beats');
  const all: BeatsOutput = { beats: [], subjects: [] };
  for (const n of o.sequences) {
    const out = await ask(`beats.${n}`, n, all.subjects, `the visual beats of section ${n}`);
    all.beats.push(...out.beats);
    // KI-926: a key an earlier section holds keeps its subject; the notes say when this section meant another.
    addSectionSubjects(all.subjects, out.subjects, n, o.notes);
  }
  return all;
}

/**
 * A re-plan of beats: the editor's instructions, the shots being replaced, and every shot of the version they come from
 * (those beside a beat are shown with it).
 */
export interface Replan {
  instructions: string | undefined;
  current: readonly DraftShot[];
  all: readonly DraftShot[];
}

/**
 * S4: the shots call of one section, for the beats given that start in it. Cut off, it is asked again for the first
 * half of those beats and for the second; each beat is tiled by its own shots, so the two answers are one answer.
 */
export function askShots(
  a: Asking,
  facts: StoryboardFacts,
  o: { title: string; system: string; section: number; beats: readonly DraftBeat[]; draft: Pick<StoryboardDraft, 'subjects' | 'approach'>; candidates: StoryboardInputs['candidates']; owner: { ownerNotes?: string[] }; replan: Replan | undefined; cache: boolean },
): Promise<ShotsOutput> {
  const { replan } = o;
  return askHalved<DraftBeat, ShotsOutput>(a, {
    step: `shots.${o.section}`,
    question: { task: 'storyboard.shots', schema: ShotsOutput, schemaName: 'StoryboardShots', system: o.system, summarize: (x) => ({ shots: x.shots.length, beats: x.beats.length }), cache: o.cache },
    part: o.beats,
    content: (part) =>
      shotsPrompt(facts, { title: o.title, beats: part, subjects: o.draft.subjects, approach: o.draft.approach, candidates: o.candidates, ...o.owner, ...(replan?.instructions ? { instructions: replan.instructions } : {}), ...(replan ? { current: replan.current.filter((s) => part.some((b) => b.key === s.beatKey)), all: replan.all } : {}) }),
    what: (part, half) => `the ${half ? `${half} half of the ` : ''}shots of section ${o.section} (${part.map((b) => b.key).join(', ')})`,
    join: (first, second) => ({ shots: [...first.shots, ...second.shots], beats: [...first.beats, ...second.beats] }),
    cutOffAgain: (halved) => {
      // A re-plan asks for the beats its editor named, not for the section: fewer of them is what fits.
      throw tooLong(replan ? { name: `What is being re-planned in section ${o.section}`, again: 'it', remedy: 'Re-plan fewer beats of that section at a time.' } : partWords(o.section, true), halved);
    },
  });
}

/**
 * S6: the repair call, for these beats. Cut off, it is asked again for each half of them (a beat's replacement is its
 * own). A half cut off too is not repaired: its beats keep the shots they have, the record says so, and the version is
 * saved for review with what the checks found, as it is when the repair returns nothing it can keep.
 */
export function askRepair(
  a: Asking,
  facts: StoryboardFacts,
  o: { title: string; system: string; beats: readonly DraftBeat[]; draft: Pick<StoryboardDraft, 'shots' | 'subjects' | 'approach'>; findings: readonly StoryboardQaFinding[]; partition: readonly string[]; lost: readonly LostShot[]; owner: { ownerNotes?: string[] }; what: string; notes: string[] },
): Promise<RepairOutput> {
  return askHalved<DraftBeat, RepairOutput>(a, {
    step: 'repair',
    question: { task: 'storyboard.repair', schema: RepairOutput, schemaName: 'StoryboardRepair', system: o.system, summarize: (x) => ({ beats: x.beats.length, shots: x.beats.reduce((s, b) => s + b.shots.length, 0) }) },
    part: o.beats,
    content: (part) => repairPrompt(facts, { title: o.title, beats: part, shots: o.draft.shots, subjects: o.draft.subjects, approach: o.draft.approach, findings: o.findings, partition: o.partition, lost: o.lost, ...o.owner }),
    what: (part, half) => (half ? `a repair of ${part.map((b) => b.key).join(', ')} (the ${half} half)` : o.what),
    join: (first, second) => ({ beats: [...first.beats, ...second.beats] }),
    cutOffAgain: (halved, part) => {
      o.notes.push(`repair of ${part.map((b) => b.key).join(', ')}: the answer was cut off at its length limit${halved ? ', as one call and again as a half of it' : ''}; these beats keep their shots as they were`);
      return { beats: [] };
    },
  });
}
