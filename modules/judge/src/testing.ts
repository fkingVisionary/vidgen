import { IDEAS_TASK } from './ideas.ts';
import { JUDGE_GATES, type CommissionOutput, type JudgeGate, type JudgeOutput, type RightsScreen } from '@docengine/core';
import type { ObjectGenerationRequest, ObjectGenerationResult } from '@docengine/providers';
import { FakeStoryboardAI } from '@docengine/storyboard/testing';
import { PACKAGE_CHECK_TASK, PACKAGE_TASK, type PackageOutput } from './packaging.ts';
import { judgeTask } from './prompts.ts';
import { PRONUNCIATION_TASK, type PronunciationOutput } from './pronunciation.ts';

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

/** A rights screen with nothing on it. */
export const CLEAR_RIGHTS: RightsScreen = {
  livingPrivatePersons: [],
  minorsIdentified: false,
  activeLitigation: false,
  defamationRisk: 'NONE',
  recentTragedy: false,
  needsThirdPartyMedia: false,
  realPersonLikeness: false,
  policyFlags: [],
  needsCounsel: false,
};

/** A scripted COMMISSION answer: every criterion scored `score` unless `scores` names it (null: left unscored). */
export type ScriptedCommission = Partial<Omit<CommissionOutput, 'scores'>> & { score?: number; scores?: Record<string, number | null> };

/** A full COMMISSION answer for a prompt (no verdict: code decides): every criterion of its prompt scored, a clear rights screen, resolvable. */
export function commissionAnswer(prompt: string, o: ScriptedCommission = {}): CommissionOutput {
  const { score = 9, scores = {}, ...rest } = o;
  return {
    scores: criteriaIn(prompt).flatMap((criterion) => {
      const s = criterion in scores ? scores[criterion]! : score;
      return s === null ? [] : [{ criterion, score: s, reason: `Scored ${s} (test).` }];
    }),
    hardFailures: [],
    rights: CLEAR_RIGHTS,
    resolvable: true,
    moreResearch: '',
    summary: 'The dossier supports the story (test).',
    ...rest,
  };
}

/** The names a pronunciation pass's prompt asks about, in its order. */
export const namesAsked = (prompt: string) => [...prompt.matchAll(/^\d+\. "(.+)" \(/gm)].map((m) => m[1]!);

export class FakeStudioAI extends FakeStoryboardAI {
  /** Answers queued per gate (the next judgement of that gate takes the first). */
  judgements: Partial<Record<JudgeGate, ScriptedJudgement[]>> = {};
  /** COMMISSION answers queued (the next commission takes the first; the default scores every criterion 9). */
  commissions: ScriptedCommission[] = [];
  /** Judge prompts by gate, in call order. */
  judgePrompts: Partial<Record<JudgeGate, string[]>> = {};
  /** Make the next Judge call fail (the model could not answer). */
  judgeDown = false;

  /**
   * The pronunciation pass's answers (§6.6), one per call: an answer, or a function of the names asked. The default
   * answers every name asked as the voice's own reading, 95% sure (approved).
   */
  pronunciations: (PronunciationOutput | ((names: string[]) => PronunciationOutput))[] = [];
  /** The pronunciation pass's prompts, in call order. */
  pronouncePrompts: string[] = [];
  /** Make the next pronunciation pass fail (the model could not answer). */
  pronounceDown = false;
  /** Runs once while the next pronunciation call is out (what a person does meanwhile), before it answers. */
  whilePronouncing: (() => Promise<void>) | null = null;

  /**
   * The Ideas agent's answers, one per batch (the default pitches three distinct ideas). Scores are per criterion
   * key of the channel's commissioning (the default's: interest, evidence, fit, novelty); hardFailures by number.
   */
  ideaBatches: { title: string; scores?: Partial<Record<string, number>>; hardFailures?: number[] }[][] = [];
  /** Ideas prompts in call order. */
  ideasPrompts: string[] = [];
  /** The Ideas agent's instructions (system prompts), in call order. */
  ideasSystems: string[] = [];

  /** The Packager's answer: three titles, the thumbnail's words, a chapter name per chapter given; override fields per test. */
  packageAnswer: Partial<PackageOutput> = {};
  /** The Packager's briefs and instructions, in call order. */
  packagePrompts: string[] = [];
  packageSystems: string[] = [];
  /** The pays-off check: the refs that fail (T1… the titles in order, TH the thumbnail's words), each with why. */
  payOffFailing: Record<string, string> = {};
  /** Make the next pays-off check fail (the model could not answer). */
  payOffDown = false;
  /** The pays-off check's prompts and instructions, in call order. */
  payOffPrompts: string[] = [];
  payOffSystems: string[] = [];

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
    if (req.task === PACKAGE_TASK || req.task === PACKAGE_CHECK_TASK) return this.packaging(req);
    if (req.task === PRONUNCIATION_TASK) {
      this.calls[req.task] = (this.calls[req.task] ?? 0) + 1;
      const user = req.messages.map((m) => m.content).join('\n');
      this.pronouncePrompts.push(user);
      if (this.pronounceDown) {
        this.pronounceDown = false;
        throw new Error('overloaded (test)');
      }
      const names = namesAsked(user);
      const during = this.whilePronouncing;
      this.whilePronouncing = null;
      await during?.();
      const next = this.pronunciations.shift() ?? { terms: names.map((term) => ({ term, method: 'DEFAULT' as const, confidence: 0.95, note: 'An ordinary name of the language (test).' })) };
      return { object: req.schema.parse(typeof next === 'function' ? next(names) : next), meta: { provider: 'fake-ai', model: 'fake-judge', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS', quantity: 300 }] } };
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
    const meta = { provider: 'fake-ai', model: 'fake-judge', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 800 }] };
    if (gate === 'COMMISSION') return { object: req.schema.parse(commissionAnswer(user, this.commissions.shift() ?? {})), meta };
    const scripted = this.judgements[gate]?.shift() ?? {};
    return { object: req.schema.parse(judgeAnswer(user, scripted)), meta };
  }

  private packaging<T>(req: ObjectGenerationRequest<T>): ObjectGenerationResult<T> {
    this.calls[req.task] = (this.calls[req.task] ?? 0) + 1;
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-packager', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 600 }] };
    if (req.task === PACKAGE_CHECK_TASK) {
      this.payOffPrompts.push(user);
      this.payOffSystems.push(req.system ?? '');
      if (this.payOffDown) {
        this.payOffDown = false;
        throw new Error('overloaded (test)');
      }
      const refs = [...user.matchAll(/^- (T\d+|TH) \(/gm)].map((m) => m[1]!);
      const items = refs.map((ref) => (ref in this.payOffFailing ? { ref, paysOff: false, reason: this.payOffFailing[ref]! } : { ref, paysOff: true, reason: 'The narration tells it and answers it (test).' }));
      return { object: req.schema.parse({ items }), meta };
    }
    this.packagePrompts.push(user);
    this.packageSystems.push(req.system ?? '');
    const chapterKeys = [...(user.split('CHAPTERS (sectionKey, start, first words heard):\n')[1] ?? '').matchAll(/^- (\S+) at /gm)].map((m) => m[1]!);
    const answer: PackageOutput = {
      titles: ['The Tulip Crash That Never Happened', 'One Bulb for a Canal House', 'Why the Tulip Buyers Vanished'],
      lead: 'A single tulip bulb once sold for the price of a canal house. Then the buyers stopped coming.',
      summary: 'How a tavern trade in flower futures became a legend of madness, and what the records really show.',
      chapterTitles: chapterKeys.map((sectionKey) => ({ sectionKey, title: `Part ${sectionKey}` })),
      tags: ['tulip mania', 'history'],
      thumbnail: { text: 'IT WAS A SCAM', characterKey: null, poseKey: null, setKey: null, side: 'left' },
      notes: ['A paradox beats a plain statement (test).'],
      ...this.packageAnswer,
    };
    return { object: req.schema.parse(answer), meta };
  }
}
