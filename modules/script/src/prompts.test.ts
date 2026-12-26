import { styleBibleText } from '@docengine/writing';
import { describe, expect, it } from 'vitest';
import { NARRATION_CHECKLIST, NO_FICTION_DEVICES, REFINEMENT_CHECKLIST, factCheckSystemPrompt, narrationSystemPrompt, performanceSystemPrompt, plannerSystemPrompt, refineSystemPrompt, rewriteSystemPrompt, scriptEditorSystemPrompt, episodeStoryRules, SOMEBODYS_VIEW, SPOKEN_MARKING, STORY_FACT_CHECK, scriptPromptVersion, withEpisodeStory, withFictionPolicy, withHonestyLabels, writerSystemPrompt } from './prompts.ts';
import { HEDGE_MAX, SOURCES_MAX } from './craft.ts';
import { episodeWriterSystemPrompt } from './episode-prompts.ts';
import { EPISODE_REFERENCE_PATTERN, WORDING } from './rules.ts';

/**
 * Production prompts are generic: they shape every documentary, so no fact,
 * name, place, number or term of any particular one may appear in them
 * (the test documentary's included).
 */
const target = { minSec: 600, maxSec: 900, targetSec: 750 };
const prompts = {
  planner: plannerSystemPrompt(target),
  writer: writerSystemPrompt(target),
  rewrite: rewriteSystemPrompt(target),
  refine: refineSystemPrompt(target),
  editor: scriptEditorSystemPrompt(),
  factCheck: factCheckSystemPrompt(),
  performance: performanceSystemPrompt(),
  narration: narrationSystemPrompt(),
};
const TOPIC = /tulip|bulb|guilder|stuiver|florist|haarlem|amsterdam|alkmaar|holland|dutch|semper|augustus|mackay|switser|thijs|pamphlet|1636|1637/i;

describe('script prompts', () => {
  it('carry no facts of any particular documentary', () => {
    for (const [name, text] of Object.entries(prompts)) expect([name, TOPIC.exec(text)?.[0] ?? null]).toEqual([name, null]);
    expect(REFINEMENT_CHECKLIST.join(' ')).not.toMatch(TOPIC);
    expect(NARRATION_CHECKLIST.join(' ')).not.toMatch(TOPIC);
  });

  it('make the house style the refinement default, complete without any director instructions, ranked under the evidence rules', () => {
    const r = prompts.refine;
    // The system prompt depends only on the runtime target: there is no slot for the director here.
    expect(refineSystemPrompt(target)).toBe(r);
    expect(r).not.toMatch(/director's instructions:|brief:/i);
    expect(r).toContain('These instructions are complete. They are the house style of every refinement and apply in full whether or not the director adds instructions of their own.');
    const ranks = ['1. Evidence and safety (part 1) — non-overridable, by anyone.', '2. The refinement style (part 2) — the defaults of every refinement.', "3. The approved architecture and the script's own constraints (part 3)", '4. What the script editor, the fact checker and the automated checks said', "5. The director's instructions (last in the prompt, if any)"];
    for (const rank of ranks) expect(r).toContain(rank);
    expect(ranks.map((x) => r.indexOf(x))).toEqual([...ranks.map((x) => r.indexOf(x))].sort((a, b) => a - b));
    expect(r).toContain('They never override factual integrity, the architecture, the information classes, the integrity of quotations or the boundaries of fictional characters (1 and 3).');
    // The parts appear in rank order, and part 1 is the draft's own evidence rules.
    const parts = ['PART 1 — EVIDENCE AND SAFETY (non-overridable)', 'PART 2 — THE REFINEMENT STYLE (the defaults)', 'PART 3 — THE STORY IS DECIDED'];
    expect(parts.map((x) => r.indexOf(x)).every((i, n, all) => i > 0 && (n === 0 || i > all[n - 1]!))).toBe(true);
    expect(r.indexOf('THE EVIDENCE BOUNDARY')).toBeGreaterThan(r.indexOf(parts[0]!));
    expect(r.indexOf('THE EVIDENCE BOUNDARY')).toBeLessThan(r.indexOf(parts[1]!));
    for (const rule of ['Earn the turning point', 'Slightly over the range is acceptable only when what remains is strong.', "including any director's instruction you could not follow, and why"]) expect(r).toContain(rule);
  });

  it('ask a refinement to change the telling only, within the same bounds as the draft', () => {
    const r = prompts.refine;
    for (const rule of ['Meta-narration', 'Protect what is strong', 'keptLines', 'No purple prose', 'Trust the viewer', 'Legend as discovery', 'Cut only what is weak', 'No new facts, no new claims, no new people', 'Every block keeps its information class', 'never inside a documented event', 'is a planning midpoint, not a target. Never pad, and never cut fascinating, useful material just to approach a number.'])
      expect(r).toContain(rule);
    expect(r).toContain('The acceptable range is 10:00–15:00');
    // The hard rules are the draft's own.
    expect(r).toContain('THE EVIDENCE BOUNDARY');
    expect(r).toContain('INFORMATION CLASSES');
    expect(r).toContain('REAL PEOPLE');
    expect(prompts.editor).toContain('REFINEMENT CHECKLIST');
    expect(prompts.performance).toContain('it never makes up for it');
  });

  it('teach the story economy the checks enforce — to the writer, a rewrite, the refinement and the script editor', () => {
    const rules = ['STORY ECONOMY', 'Say it once.', 'is a passenger candidate', 'a minor-looking fact a later section relies on is not disposable', 'Introduce a real person by what they do', 'At most one line about the film itself', 'rests on a claim about them', 'Speech, not page', 'Repeat with a purpose, never without', 'A repeated hedge ("historians disagree"), a recurring name or a recurring term is not a callback'];
    for (const name of ['writer', 'rewrite', 'refine', 'editor'] as const) for (const rule of rules) expect([name, rule, prompts[name].includes(rule)]).toEqual([name, rule, true]);
    // Runtime: the weak material goes first, nothing protected goes, and nobody estimates length — it is measured.
    expect(prompts.refine).toContain('Make those cuts first: they cost the story nothing');
    expect(prompts.refine).toContain('Never cut what the plan protects.');
    expect(prompts.refine).toContain('Do not state the word count or the runtime in the changeLog: the system measures them.');
    expect(prompts.writer).toContain('Do not state the word count or the runtime: the system measures them.');
    expect(prompts.editor).toContain('WHEN IT RUNS LONG — only when the prompt gives a cut plan');
    expect(prompts.factCheck).toContain('Start with what the automated rules flag about evidence: PERSON_WITHOUT_EVIDENCE');
    expect(prompts.performance).toContain('Pauses and slower delivery cost time, and the prompt gives your budget');
    expect(prompts.performance).toContain('Never speed delivery up to make room.');
  });

  it('hold every reviewer change to the invariants, one change at a time, evidence before prose', () => {
    for (const name of ['editor', 'factCheck'] as const) {
      expect(prompts[name]).toContain('THE INVARIANTS — no change may weaken them, however much better it reads');
      expect(prompts[name]).toContain('Prefer slightly weaker prose with correct evidence over better prose that blurs the evidence.');
      expect(prompts[name]).toContain('Every change carries its reason, in one sentence.');
      expect(prompts[name]).toContain('Each change is judged on its own');
    }
    expect(prompts.factCheck).toContain('do not undo an accepted change unless it broke the evidence');
    expect(prompts.refine).toContain('Prefer slightly weaker prose with correct evidence over better prose that blurs the evidence.');
    for (const name of ['writer', 'refine', 'editor', 'factCheck'] as const) {
      expect(prompts[name]).toContain('Probability words ("probably", "most likely", "what probably happened") belong to PROBABLE claims only');
      expect(prompts[name]).toContain('what a real person did, said or owned rests on a claim about them that the block cites');
    }
  });

  it('ask the narration pass the human-writer question, and to polish only what the diagnostics flag', () => {
    const n = prompts.narration;
    // The system prompt takes nothing: no slot for a topic, a director or a script.
    expect(narrationSystemPrompt()).toBe(n);
    expect(n).toContain('THE QUESTION THAT DECIDES EVERY CHANGE\nIf a listener heard this as narration in a high-quality historical documentary, would they naturally assume a competent human documentary writer wrote it?');
    // The house style bible, in full, before the evidence rules.
    const bible = styleBibleText();
    expect(bible.length).toBeGreaterThan(500);
    expect(n).toContain(bible);
    expect(n.indexOf(bible)).toBeLessThan(n.indexOf('THE EVIDENCE BOUNDARY'));
    for (const rule of [
      // Only the flagged blocks; everything else is settled, and a second pass finds nothing.
      'Only the blocks the diagnostics list as needing work may change; every other block is settled — leave it exactly as it is.',
      'a second pass over your own work should find nothing to do',
      // Money context only from the list, cited by id.
      'Adds missing context — only from the money context listed in the prompt: never a comparison of your own, never an exchange rate, never a modern conversion.',
      'give its id in moneyContext',
      'the honest line is that the records give no reliable equivalent',
      // Names, quotations, figures, hedges.
      'It never respells or westernises a name.',
      'It never touches a quotation or a speaker\'s line.',
      'the same figures written the same way, the same names spelled the same way, the same claims, the same uncertainty, the same class',
      // Pictures to the visual layer, not the narration.
      'put that description in visualNote',
      // How each edit is judged: the guard's invariants, a polish not a rewrite.
      'every figure kept, every name kept, every hedge kept, every line to keep kept, no new machine habit, money context only from the list, and a polish rather than a rewrite',
      'a block grows by a third at most, unless it gains money context; cutting is always allowed',
      'The lines listed to keep are untouchable.',
      // Code keeps what the pass may not change.
      "does not change a block's claims, beats or class: code keeps them",
    ])
      expect([rule, n.includes(rule)]).toEqual([rule, true]);
    // The same evidence rules as every other writer.
    for (const part of ['THE EVIDENCE BOUNDARY', 'INFORMATION CLASSES', 'REAL PEOPLE', 'THE INVARIANTS — no change may weaken them, however much better it reads']) expect(n).toContain(part);
    expect(n).toContain('Probability words ("probably", "most likely", "what probably happened") belong to PROBABLE claims only');
  });

  it('give the script editor a narration checklist that starts with the human-writer question', () => {
    expect(NARRATION_CHECKLIST[0]).toBe('If you heard this as narration in a high-quality historical documentary, would you naturally assume a competent human documentary writer wrote it?');
    expect(NARRATION_CHECKLIST).toHaveLength(10);
    expect(NARRATION_CHECKLIST.every((q) => q.endsWith('?'))).toBe(true);
    expect(new Set(NARRATION_CHECKLIST).size).toBe(NARRATION_CHECKLIST.length);
    expect(NARRATION_CHECKLIST).toContain('Is every figure, name and hedge of the previous version still there, unchanged?');
    expect(NARRATION_CHECKLIST).toContain('Do sums of money and other numbers arrive with the context the evidence gives, and only that context?');
    expect(NARRATION_CHECKLIST.at(-1)).toBe('Is the script still historically defensible?');
  });

  it('give the script editor thirteen yes-is-good questions', () => {
    expect(REFINEMENT_CHECKLIST).toHaveLength(13);
    expect(REFINEMENT_CHECKLIST.every((q) => q.endsWith('?'))).toBe(true);
    expect(REFINEMENT_CHECKLIST).toContain('Is it free of unnecessary explanations?');
  });
});

describe("the channel's fiction policy in the script prompts", () => {
  it('adds nothing where fiction devices are allowed (History & Economics, no channel): every prompt is unchanged', () => {
    for (const text of Object.values(prompts)) expect(withFictionPolicy(text, 'allowed')).toBe(text);
  });

  it('where they are forbidden, appends the policy after the whole prompt, overriding what allows invented lines', () => {
    const w = withFictionPolicy(prompts.writer, 'forbidden');
    expect(w.startsWith(prompts.writer)).toBe(true);
    expect(w.endsWith(`\n\n${NO_FICTION_DEVICES}`)).toBe(true);
    expect(NO_FICTION_DEVICES).toMatch(/no invented dialogue/);
    expect(NO_FICTION_DEVICES).toMatch(/No invented thoughts, feelings or motives/);
    expect(NO_FICTION_DEVICES).not.toMatch(TOPIC);
  });
});

describe("the channel's spoken honesty marking in the script prompts (SW-039)", () => {
  it("adds nothing where the channel tags (every channel but one that chose 'spoken'): every prompt is unchanged", () => {
    for (const text of Object.values(prompts)) expect(withHonestyLabels(text, 'tag')).toBe(text);
  });

  it("where it is 'spoken', says the words are the only marking and asks for the hedge in the sentence that tells it", () => {
    const w = withHonestyLabels(withFictionPolicy(prompts.writer, 'forbidden'), 'spoken');
    expect(w.startsWith(`${prompts.writer}\n\n${NO_FICTION_DEVICES}`)).toBe(true);
    expect(w.endsWith(`\n\n${SPOKEN_MARKING}`)).toBe(true);
    expect(SPOKEN_MARKING).toMatch(/no label is drawn on screen/);
    expect(SPOKEN_MARKING).toMatch(/The narration is the only marking/);
    expect(SPOKEN_MARKING).toMatch(/in the same sentence that tells it/);
    expect(SPOKEN_MARKING).toMatch(/Never drop a hedge/);
    // KI-974: this channel draws no words, so nothing a block must show may be one.
    expect(SPOKEN_MARKING).toContain('What a block must show is things and people: never labels, cards, stamps, scoreboards, split screens or written figures.');
    expect(SPOKEN_MARKING).not.toMatch(TOPIC);
  });
});

describe("an anthology story's paragraph in the script prompts", () => {
  it('adds nothing for a single film or an episode\'s frame: every prompt is unchanged', () => {
    for (const text of Object.values(prompts)) expect(withEpisodeStory(text, null)).toBe(text);
  });

  it('for a story, appends one paragraph: self-contained, within the format\'s minutes, hook in 20 seconds, payoff in the last 20%', () => {
    const w = withEpisodeStory(prompts.writer, { min: 4, max: 6 });
    expect(w.startsWith(prompts.writer)).toBe(true);
    const added = w.slice(prompts.writer.length);
    expect(added).toBe(`\n\n${episodeStoryRules({ min: 4, max: 6 })}`);
    expect(added).toMatch(/4 to 6 minutes long, and complete in itself/);
    expect(added).toMatch(/within the first 20 seconds/);
    expect(added).toMatch(/payoff comes in the last 20% of the runtime/);
    expect(added).toMatch(/never refers to the episode, to other stories, to a presenter or host, or to the channel/);
    expect(added).not.toMatch(TOPIC);
  });

  it('a story\'s prompts have their own version, raised with their words; a film\'s is what it was (KI-974)', () => {
    expect(scriptPromptVersion(true)).toBe('script-2.0-2026-10-05.2+story-4');
    expect(scriptPromptVersion(false)).toBe('script-2.0-2026-10-05.2');
  });

  it('a story being cut is told the length asked for in minutes and seconds (KI-972)', () => {
    expect(episodeStoryRules({ min: 4, max: 304 / 60 })).toMatch(/^THIS SCRIPT IS ONE STORY OF AN ANTHOLOGY EPISODE — 4:00 to 5:04 long \(minutes and seconds\), and complete in itself\./);
  });

  it('names every phrase the lint blocks, so the writer is told what the rule will refuse', () => {
    const rules = episodeStoryRules({ min: 4, max: 6 });
    for (const phrase of ['welcome back', 'next story', 'next up', 'this episode', 'previous story', 'subscribe', 'like and']) {
      expect(rules).toContain(phrase);
      expect(EPISODE_REFERENCE_PATTERN.test(phrase)).toBe(true);
    }
  });

  it('KI-999: tells the story and does not footnote it, with the limits the check counts by', () => {
    const rules = episodeStoryRules({ min: 4, max: 6 });
    expect([SOURCES_MAX, HEDGE_MAX]).toEqual([4, 5]);
    expect(rules).toContain('At most four sentences of the whole story name a source');
    expect(rules).toContain('none of them more than five times in the story');
    // The honesty stays: a doubt is never dropped to lose a name, and an accusation keeps its source.
    expect(rules).toContain('Never drop a doubt to lose a name');
    expect(rules).toContain('an accusation always keeps the source it comes from');
    // What was said in another language has no exact words in this one (REALTHREE-6).
    expect(rules).toMatch(/What a person said in another language is told as reported speech, close to the source and without quotation marks/);
    expect(rules).toContain(SOMEBODYS_VIEW);
  });

  it("KI-999: a story's fact checker is told of it in its own few lines, not in the writers' paragraph", () => {
    const f = withEpisodeStory(prompts.factCheck, { min: 4, max: 6 }, 'factChecker');
    expect(f).toBe(`${prompts.factCheck}\n\n${STORY_FACT_CHECK}`);
    expect(f).not.toContain('It opens on its own hook');
    expect(f).toContain('do not add the name of a source');
    expect(f).toContain(SOMEBODYS_VIEW);
    expect(STORY_FACT_CHECK).not.toMatch(TOPIC);
    expect(withEpisodeStory(prompts.factCheck, null, 'factChecker')).toBe(prompts.factCheck);
  });

  it('comes before the fiction policy, which still has the last word', () => {
    const w = withFictionPolicy(withEpisodeStory(prompts.writer, { min: 4, max: 6 }), 'forbidden');
    expect(w.endsWith(`\n\n${NO_FICTION_DEVICES}`)).toBe(true);
    expect(w.indexOf('ONE STORY OF AN ANTHOLOGY EPISODE')).toBeGreaterThan(prompts.writer.length - 1);
  });
});

describe('the words of doubt the prompts offer (KI-999)', () => {
  /** The phrases a prompt offers for a verdict: those in quotes on the line, or in the brackets, that name it. */
  const offered = (prompt: string, verdict: keyof typeof WORDING): string[] =>
    [...prompt.matchAll(new RegExp(`${verdict}(?: →| hedged| contested| unconfirmed| told)[^(\n]*\\(([^)]*)\\)`, 'g'))].flatMap((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((q) => q[1]!));
  const sources = { story: episodeStoryRules({ min: 4, max: 6 }), spoken: SPOKEN_MARKING, classes: prompts.writer, presenter: episodeWriterSystemPrompt() };

  it("each passes its verdict's own rule: a writer who uses the words offered is not refused for them", () => {
    const table = Object.entries(sources).flatMap(([name, prompt]) => (['PROBABLE', 'DISPUTED', 'UNVERIFIED', 'MYTH'] as const).flatMap((v) => offered(prompt, v).map((phrase) => ({ name, v, phrase }))));
    // Every prompt offers some, for every verdict it speaks of.
    expect(Object.keys(sources).map((name) => new Set(table.filter((x) => x.name === name).map((x) => x.v)).size)).toEqual([2, 4, 4, 4]);
    expect(table.filter((x) => !WORDING[x.v]!.pattern.test(`This happened, ${x.phrase}, in the spring.`)).map((x) => `${x.name}: ${x.v} "${x.phrase}"`)).toEqual([]);
  });

  it('"probably" is offered for PROBABLE claims alone, and "according to" never comes first', () => {
    for (const prompt of Object.values(sources)) {
      for (const v of ['DISPUTED', 'UNVERIFIED', 'MYTH'] as const) expect(offered(prompt, v).join(' ')).not.toMatch(/probabl|likely/i);
      expect(offered(prompt, 'PROBABLE')[0]).toBe('probably');
    }
    expect(sources.story + sources.spoken).not.toMatch(/\("according to/i);
  });
});
