import { IDEAS_TASK } from './ideas.ts';
import { JUDGE_GATES, type JudgeGate, type JudgeOutput } from '@docengine/core';
import type { ObjectGenerationRequest, ObjectGenerationResult } from '@docengine/providers';
import { FakeStoryboardAI } from '@docengine/storyboard/testing';
import { judgeTask } from './prompts.ts';

/**
 * A scripted AI for the studio's tests: every stage's planning calls (it
 * extends the storyboard fake, which extends the script and story fakes)
 * and the Judge's. The Judge answers PASS with every criterion of the
 * rubric in its prompt scored 8, unless a scripted answer is queued for
 * that gate (consumed in order). Never a paid call.
 */

/** The commissioning criterion keys an Ideas system prompt lists under SCORE HONESTLY. */
export function criterionKeysIn(system: string): string[] {
  const block = system.split('SCORE HONESTLY')[1]?.split('\nFlag risks:')[0] ?? '';
  return [...block.matchAll(/^- ([a-z0-9][a-z0-9-]*): /gm)].map((m) => m[1]!);
}

/** The criterion ids a Judge prompt lists. */
export const criteriaIn = (prompt: string) => [...prompt.matchAll(/^- ([a-z0-9][a-z0-9-]*) \(weight /gm)].map((m) => m[1]!);

/** A full answer for a prompt: every criterion scored `score`. */
export function judgeAnswer(prompt: string, o: Partial<JudgeOutput> & { score?: number } = {}): JudgeOutput {
  const { score = 8, ...rest } = o;
  return {
    verdict: 'PASS',
    summary: 'Meets the rubric (test).',
    scores: criteriaIn(prompt).map((criterion) => ({ criterion, score, reason: `Scored ${score} (test).` })),
    fixes: [],
    risks: [],
    ...rest,
  };
}

export type ScriptedJudgement = Partial<JudgeOutput> & { score?: number };

export class FakeStudioAI extends FakeStoryboardAI {
  /** Answers queued per gate (the next judgement of that gate takes the first). */
  judgements: Partial<Record<JudgeGate, ScriptedJudgement[]>> = {};
  /** Judge prompts by gate, in call order. */
  judgePrompts: Partial<Record<JudgeGate, string[]>> = {};
  /** Make the next Judge call fail (the model could not answer). */
  judgeDown = false;

  /**
   * The Ideas agent's answers, one per batch (the default pitches three distinct ideas). Scores are per criterion
   * key of the channel's commissioning (the default's: interest, evidence, fit, novelty); hardFailures by number.
   */
  ideaBatches: { title: string; scores?: Partial<Record<string, number>>; hardFailures?: number[] }[][] = [];
  /** Ideas prompts in call order. */
  ideasPrompts: string[] = [];
  /** The Ideas agent's instructions (system prompts), in call order. */
  ideasSystems: string[] = [];

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (req.task === IDEAS_TASK) {
      const user = req.messages.map((m) => m.content).join('\n');
      this.ideasPrompts.push(user);
      this.calls[req.task] = (this.calls[req.task] ?? 0) + 1;
      const titles = this.ideaBatches.shift() ?? [{ title: 'The Mississippi Bubble' }, { title: 'The Great Stink of London' }, { title: 'When Holland Banned Coffee' }];
      // The criteria and hard failures the agent was told (its system prompt): the default four score as they always did.
      const system = req.system ?? '';
      this.ideasSystems.push(system);
      const keys = criterionKeysIn(system);
      const defaults = keys.length === 4 && ['interest', 'evidence', 'fit', 'novelty'].every((k) => keys.includes(k));
      const hard = system.includes('\nHARD FAILURES (');
      const scoresOf = (i: number) => (defaults || !keys.length ? { interest: 7 + (i % 2), evidence: 7, fit: 8, novelty: 6 } : Object.fromEntries(keys.map((k, n) => [k, n === 0 ? 7 + (i % 2) : 7])));
      const ideas = titles.map((t, i) => ({
        title: t.title,
        hook: `A hook for ${t.title} that a viewer feels at once.`,
        premise: `What the video about ${t.title} tells, in one paragraph of story.`,
        angle: 'The angle that makes it this channel\'s video.',
        whyNow: null,
        thumbnail: 'A worried merchant and a pile of coins',
        evidenceNotes: 'Well documented in the period records and by modern historians.',
        risks: [],
        scores: { ...scoresOf(i), ...t.scores },
        ...(hard ? { hardFailures: t.hardFailures ?? [] } : {}),
      }));
      return { object: req.schema.parse({ ideas }), meta: { provider: 'fake-ai', model: 'fake-ideas', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS', quantity: 1500 }] } };
    }
    const gate = JUDGE_GATES.find((g) => judgeTask(g) === req.task);
    if (!gate) return super.generateObject(req);
    this.calls[req.task] = (this.calls[req.task] ?? 0) + 1;
    const user = req.messages.map((m) => m.content).join('\n');
    (this.judgePrompts[gate] ??= []).push(user);
    if (this.judgeDown) {
      this.judgeDown = false;
      throw new Error('overloaded (test)');
    }
    const scripted = this.judgements[gate]?.shift() ?? {};
    return {
      object: req.schema.parse(judgeAnswer(user, scripted)),
      meta: { provider: 'fake-ai', model: 'fake-judge', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS', quantity: 800 }] },
    };
  }
}
