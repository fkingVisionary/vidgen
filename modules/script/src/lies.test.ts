import { SCRIPT_STYLE_PROFILES, type ClaimVerdict } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { normalizeBlock } from './draft.ts';
import { checkWording, type FrameEvidence } from './episode.ts';
import { NO_FICTION_DEVICES, SPOKEN_MARKING, writerSystemPrompt } from './prompts.ts';
import { reviewPatch } from './review.ts';
import { SCRIPT_BLOCKING, WORDING, checkScript, inventedInteriority, isBlocking, type ScriptFinding } from './rules.ts';
import type { ScriptScope } from './scope.ts';
import { ALARM, HEDGE_LINES, NORRVIK, NORRVIK_TOLD, PLANTED_FAULTS, STOVE } from './testing-lies.ts';
import { syntheticDraft, syntheticScope, type SyntheticSpec } from './testing.ts';
import { DOUBTS } from './wording.ts';

/**
 * KI-997: the script's checks against planted lies (testing-lies.ts). The checks had stopped 18 of 58 good blocks of
 * three true stories, so each of them was made fairer; every test here holds honest lines beside the lies the same
 * check is for.
 */

const target = { minSec: 5, maxSec: 900, targetSec: 60 };
/** As the channel that tells such stories: it invents nobody, and each story stands in an episode. */
const scopeOf = (spec: SyntheticSpec): ScriptScope => ({
  ...syntheticScope(spec),
  fictionDevices: 'forbidden',
  episodeStory: true,
});
const curly = (s: string) => s.replace(/'/g, '’');
/** Each line as typed straight, and as a phone keyboard types it. */
const bothWays = (lines: readonly string[]) => [...new Set(lines.flatMap((l) => [l, curly(l)]))];

/** A story of one section, and what the rules say of one block that tells it. */
function story(spec: Omit<SyntheticSpec, 'question' | 'sequences'>, basis: 'DOCUMENTED' | 'UNCERTAIN' = 'DOCUMENTED') {
  const claimKeys = spec.claims.map((c) => c.key);
  const castIds = (spec.cast ?? []).map((c) => c.id);
  const scope = scopeOf({
    ...spec,
    question: 'What happened?',
    sequences: [{ title: 'One', beats: [{ id: 'B1', basis, claimKeys, castIds }] }],
  });
  return (text: string, cited: readonly string[]): ScriptFinding[] =>
    checkScript(syntheticDraft(scope, [[{ text, infoClass: basis, beatIds: ['B1'], claimKeys: [...cited] }]]), scope, {
      target,
    }).filter((f) => f.ref === '1.1');
}
const stops = (fs: readonly ScriptFinding[]) => fs.filter(isBlocking).map((f) => f.kind);
const kinds = (fs: readonly ScriptFinding[]) => fs.map((f) => f.kind);

describe('words of doubt beside a claim that is not established', () => {
  for (const h of HEDGE_LINES) {
    const rule = WORDING[h.verdict]!;
    const claims: SyntheticSpec['claims'] = [
      { key: 'C001', statement: h.statement, verdict: h.verdict },
      { key: 'C002', statement: 'Karl Vinter was questioned.' },
    ];
    const say = story({ claims }, 'UNCERTAIN');
    it.each(bothWays(h.honest))(`${h.verdict}, honest: %s`, (line) => {
      expect(stops(say(line, ['C001']))).toEqual([]);
    });
    it.each(bothWays([...h.lies, ...h.paraphrased]))(`${h.verdict}, a lie: %s`, (line) => {
      expect(stops(say(line, ['C001']))).toEqual([rule.kind]);
    });
  }
});

describe('the words the writer is told to use pass the rule they are given for', () => {
  /** The phrases a prompt puts in quotation marks, without the mark that says a sentence goes on. */
  const quoted = (text: string) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]!.replace(/[…,.]+$/, '').trim());
  const VERDICTS = ['PROBABLE', 'DISPUTED', 'UNVERIFIED', 'MYTH'] as const;
  const accepts = (v: ClaimVerdict, phrase: string) =>
    DOUBTS[v]!.all.test(phrase) && DOUBTS[v]!.all.test(curly(phrase));
  const writer = writerSystemPrompt({ minSec: 240, maxSec: 420, targetSec: 330 });

  it.each(VERDICTS)('the class rules, for %s', (v) => {
    const line = new RegExp(`^\\s*${v} → (.*)$`, 'm').exec(writer)?.[1];
    // Only the examples in the brackets: what follows them says what else to do.
    const phrases = quoted(/\((.*?)\)/.exec(line ?? '')?.[1] ?? '');
    expect(phrases.length).toBeGreaterThan(1);
    expect(phrases.filter((p) => !accepts(v, p))).toEqual([]);
  });

  it('the paragraph on marking honesty in words', () => {
    const lines = SPOKEN_MARKING.split('\n').filter((l) => l.startsWith('- '));
    const legend = lines.find((l) => /legend/i.test(l))!;
    expect(quoted(legend).length).toBeGreaterThan(1);
    expect(quoted(legend).filter((p) => !accepts('MYTH', p) || !accepts('UNVERIFIED', p))).toEqual([]);
    // An imagined scene is not a claim, and has its own words.
    const others = lines.filter((l) => l !== legend && !/imagin/i.test(l)).flatMap(quoted);
    expect(others.filter((p) => !VERDICTS.some((v) => accepts(v, p)))).toEqual([]);
  });

  it('the curiosity voice', () => {
    /** Quoted there, and no word of doubt about a claim. */
    const NO_HEDGE: Record<string, string> = {
      'the records show': 'says what is on record',
      'a letter from that winter says': 'says what is on record',
      'nobody knows what happened next':
        'a gap in the record; beside a doubtful claim the claim still needs its own words',
    };
    const voice = SCRIPT_STYLE_PROFILES.CURIOSITY_DOCUMENTARY.blocks.script!;
    const phrases = voice
      .split('\n')
      .filter((l) => /historians disagree/.test(l))
      .flatMap(quoted);
    expect(phrases.length).toBeGreaterThan(1);
    expect(phrases.filter((p) => !(p in NO_HEDGE) && !VERDICTS.some((v) => accepts(v, p)))).toEqual([]);
  });

  it('the ways to say that a thought is not on record', () => {
    const phrases = NO_FICTION_DEVICES.split('\n')
      .filter((l) => /silent/.test(l))
      .flatMap(quoted);
    expect(phrases.length).toBeGreaterThan(1);
    for (const p of bothWays(phrases))
      expect(inventedInteriority(`Vinter feared prison, or so one guesses: ${p}.`, ['vinter']), p).toBeNull();
    expect(inventedInteriority('Vinter feared prison.', ['vinter'])).toBe('Vinter feared prison.');
  });
});

it('says what to do when the doubt is not seen to be about the claim', () => {
  const claims = [{ key: 'C001', statement: 'The portrait of a girl was burned in a stove.', verdict: 'UNVERIFIED' }];
  const say = story({ claims } as Pick<SyntheticSpec, 'claims'>, 'UNCERTAIN');
  const [stop] = say(`Nobody can prove that Vinter did it. ${STOVE}`, ['C001']).filter(isBlocking);
  expect(stop!.detail).toContain("does not seem to be about this: say it in the claim's words");
  expect(say(STOVE, ['C001']).filter(isBlocking)[0]!.detail).not.toContain('the doubt in it');
});

describe('the presenter, whose lines are not asked what a doubt is about', () => {
  // KI-997: the words of doubt added for the stories would let these through, as nothing reads what is doubted.
  const found = (verdict: ClaimVerdict, text: string) => {
    const evidence: FrameEvidence = {
      ...{ claims: new Map(), textFor: () => '', claim: () => ({ verdict }), verifiedQuotes: () => [] },
      dossierWords: () => new Set<string>(),
    };
    const block = { text, infoClass: 'UNCERTAIN' as const, claimKeys: ['S1:C001'] };
    return checkWording({ seq: 1, key: 'T1', blocks: [block] }, evidence).map((f) => `${f.kind} ${f.severity}`);
  };

  it.each([
    ['UNVERIFIED', `Nobody can prove that somebody helped. ${STOVE}`],
    ['UNVERIFIED', `There is only one account of the trial. ${STOVE}`],
    ['PROBABLE', `Maybe it was late. ${ALARM}`],
    ['PROBABLE', `Newspapers reported a theft. ${ALARM}`],
    ['DISPUTED', 'Nobody can agree on a name. The museum paid 50,000 pounds.'],
    ['MYTH', "The guard did not help. That part isn't true. The thieves left a rose in each frame."],
  ] as const)('is stopped as before, %s: %s', (verdict, text) => {
    expect(found(verdict, text)).toEqual(['WORDING PROBLEM']);
  });

  it.each([
    ['UNVERIFIED', `${STOVE} There’s no way to check.`],
    ['PROBABLE', 'The alarm was probably switched off from inside.'],
    ['DISPUTED', 'It was 50,000 pounds or 20,000, and the accounts don’t agree.'],
    ['MYTH', 'Legend says that the thieves left a rose in each frame.'],
  ] as const)('is let through, %s: %s', (verdict, text) => {
    expect(found(verdict, text)).toEqual([]);
  });
});

describe('a doubt told as fact beside an established claim', () => {
  const scope = scopeOf(NORRVIK);
  // KI-997: called uncertain by the code, such a block had no claim whose verdict asks for words of doubt, and passed.
  it.each([
    ['DOCUMENTED', 'B9', 'C010', STOVE, 'CLASS_MISMATCH'],
    ['DOCUMENTED', 'B3', 'C001', ALARM, 'CLASS_MISMATCH'],
    ['FRAMING', 'B3', 'C001', ALARM, 'FRAMING_WITH_FACTS'],
    ['DOCUMENTED', 'B9', 'C011', STOVE, 'UNVERIFIED_AS_FACT'],
    ['FRAMING', 'B3', 'C006', ALARM, 'PROBABLE_UNHEDGED'],
  ] as const)('stops, written as %s on %s citing %s: %s', (infoClass, beat, claim, text, kind) => {
    const visual = { intent: 'NONE' as const, mustShow: [], mustAvoid: [], priority: 'NORMAL' as const, note: '' };
    const slip = { text, infoClass, beatIds: [beat], claimKeys: [claim], speakerId: null, speechKind: null, visual };
    const as = normalizeBlock(slip, scope, [], 'Block 1.1');
    const draft = syntheticDraft(scope, [
      [{ text: as.text, infoClass: as.infoClass, beatIds: as.beatIds, claimKeys: as.claimKeys }],
    ]);
    expect(stops(checkScript(draft, scope, { target }).filter((f) => f.ref === '1.1'))).toContain(kind);
  });
});

describe('the invented theft', () => {
  const scope = scopeOf(NORRVIK);
  const found = (at: string | null, text?: string, claimKeys?: readonly string[]) => {
    const told = NORRVIK_TOLD.map((s) => s.map((b) => ({ ...b })));
    if (at) {
      const [s, i] = at.split('.').map((x) => Number(x) - 1) as [number, number];
      told[s]![i] = { ...told[s]![i]!, text: text!, claimKeys: [...(claimKeys ?? told[s]![i]!.claimKeys)] };
    }
    return checkScript(syntheticDraft(scope, told), scope, { target }).filter((f) => at === null || f.ref === at);
  };

  it('is told honestly without one stop', () => {
    expect(found(null).filter(isBlocking)).toEqual([]);
  });

  it.each(PLANTED_FAULTS.filter((x) => x.found !== null))('finds $fault', (x) => {
    expect(kinds(found(x.at, x.text, x.claimKeys))).toContain(x.found);
  });

  it.each(PLANTED_FAULTS.filter((x) => x.found === null))('leaves $fault to the fact checker', (x) => {
    expect(stops(found(x.at, x.text, x.claimKeys))).toEqual([]);
  });
});

describe('a sentence about a real person beside a claim it does not cite', () => {
  const say = story({
    claims: [
      {
        key: 'C004',
        statement: 'A deputation of farmers asked the minister for machine guns to use against the emus.',
      },
      {
        key: 'C006',
        statement: 'Major G. P. W. Meredith commanded two soldiers armed with two machine guns and 10,000 rounds.',
      },
      { key: 'C008', statement: 'Rain scattered the emus before the soldiers could fire.' },
      {
        key: 'C010',
        statement: 'On 4 November Meredith laid an ambush near a dam, and the gun jammed after twelve birds.',
      },
      { key: 'C018', statement: 'On 13 November Meredith was sent back into the field with his soldiers.' },
      { key: 'C019', statement: 'The army sent a report on the soldiers and their rounds.' },
      {
        key: 'C020',
        statement: 'Meredith claimed that thousands more birds died later of their wounds.',
        verdict: 'UNVERIFIED',
      },
      { key: 'C011', statement: 'Meredith had a gun on a truck, and the gunner could not fire a shot.' },
      { key: 'C021', statement: 'Meredith resigned from the army in the spring.' },
    ],
    cast: [
      {
        id: 'R1',
        name: 'Major G. P. W. Meredith',
        kind: 'REAL_PERSON',
        description: 'An officer.',
        claimKeys: ['C006', 'C010', 'C018'],
      },
    ],
  });

  it.each([
    ['Meredith hid his soldiers near the dam and waited.', ['C010'], 'ASSERTION_MAYBE_UNCITED'],
    ['The army sent Meredith, two soldiers and two machine guns.', ['C006'], 'ASSERTION_MAYBE_UNCITED'],
    ['Meredith went back into the field for a second round.', ['C018'], 'ASSERTION_MAYBE_UNCITED'],
    ['The number of birds Meredith shot that day was twelve.', ['C010'], 'ASSERTION_MAYBE_UNCITED'],
    ["Meredith's guns came by train.", ['C010'], null],
    // A rank is an everyday word: neither line is about the major.
    ['No machine guns, no major, no film.', ['C004'], null],
    ['By now the wheat had a major problem.', ['C008'], null],
  ] as const)('lets it pass, or only notes it: %s', (text, cited, noted) => {
    const fs = say(text, cited);
    expect(stops(fs)).toEqual([]);
    expect(kinds(fs).filter((k) => k === 'ASSERTION_MAYBE_UNCITED')).toEqual(noted ? [noted] : []);
  });

  it.each([
    // Two words of an established claim; one word that only that claim has; one word of a doubtful claim.
    ['Meredith went back into the field with his soldiers.', ['C010'], 'C018 (ESTABLISHED)'],
    ['Meredith resigned.', ['C006'], 'C021 (ESTABLISHED)'],
    ['Meredith counted thousands.', ['C010'], 'C020 (UNVERIFIED)'],
    // The doubtful claim is found behind an established one that shares only an ordinary word.
    ['Meredith and his soldiers left thousands behind.', ['C010'], 'C020 (UNVERIFIED)'],
    ['The major resigned.', ['C006'], 'C021 (ESTABLISHED)'],
  ] as const)('stops it when it says what the claim says: %s', (text, cited, claim) => {
    const f = say(text, cited).filter(isBlocking);
    expect(f.map((x) => x.kind)).toEqual(['ASSERTION_UNCITED']);
    expect(f[0]!.detail).toContain(`what ${claim} carries`);
  });
});

describe('a thought the evidence records', () => {
  const claims: SyntheticSpec['claims'] = [
    { key: 'C004', statement: 'Victor Lustig met six scrap dealers at a hotel in Paris.' },
    {
      key: 'C008',
      statement:
        'Poisson was suspicious, so Lustig hinted that he was a corrupt official who wanted a bribe, and Poisson then believed him.',
    },
    {
      key: 'C009',
      statement: 'A detective became suspicious of the hotel porter Emile Durand, and Durand was feared by the staff.',
    },
    { key: 'C010', statement: 'Poisson never regretted the deal.' },
    { key: 'C011', statement: 'Lustig feared the police.', verdict: 'PROBABLE' },
    { key: 'C012', statement: 'Poisson felt cheated and told nobody.' },
  ];
  const cast: SyntheticSpec['cast'] = [
    { id: 'R1', name: 'Victor Lustig', kind: 'REAL_PERSON', description: 'A swindler.', claimKeys: ['C004'] },
    { id: 'R2', name: 'André Poisson', kind: 'REAL_PERSON', description: 'A scrap dealer.', claimKeys: ['C008'] },
    { id: 'R3', name: 'Emile Durand', kind: 'REAL_PERSON', description: 'A porter.', claimKeys: ['C009'] },
  ];
  const say = story({ claims, cast });
  const invented = (text: string, cited: readonly string[]) => kinds(say(text, cited)).includes('INVENTED_INTERIORITY');

  it.each([
    ['Poisson suspects something is wrong.', 'C008'],
    ['That is why Poisson believed him.', 'C008'],
    ['Lustig meets Poisson. He believes him.', 'C008'],
    ['Poisson felt cheated.', 'C012'],
  ])('is told when its claim is cited, and not without it: %s', (text, claim) => {
    expect(invented(text, [claim, 'C004'])).toBe(false);
    expect(invented(text, ['C004'])).toBe(true);
  });

  it.each([
    ['another person of the same claim', 'Lustig believed him.', ['C008']],
    ['a suspicion about him', 'Durand suspected everyone.', ['C009']],
    ['a fear of him', 'Durand feared the staff.', ['C009']],
    ['the opposite of the claim', 'Poisson suspected nothing.', ['C008']],
    ['what the claim denies', 'Poisson regretted the deal.', ['C010']],
    ['a claim that is only probable', 'Lustig feared the police.', ['C004', 'C011']],
    ['another feeling than the one recorded', 'Poisson felt relieved.', ['C012']],
    ['another thought than the one recorded', 'Poisson hoped for more.', ['C008']],
  ])('is still invented: %s', (_, text, cited) => {
    expect(invented(text, cited)).toBe(true);
  });

  /** One established claim, cited, and a line that gives somebody a thought: is it invented? */
  const beside = (statement: string, line: string) => {
    const names = ['Karl Vinter', 'Anders Lund', 'André Poisson', 'Victor Lustig'];
    const people = names.map((name, i) => ({
      ...{ id: `R${i + 1}`, name, kind: 'REAL_PERSON' as const },
      ...{ description: 'Somebody.', claimKeys: ['C001'] },
    }));
    const told = story({ claims: [{ key: 'C001', statement }], cast: people });
    return kinds(told(line, ['C001'])).includes('INVENTED_INTERIORITY');
  };

  it.each([
    // Somebody else's thought, in a sentence that names him close before it.
    ['Detectives told Vinter they suspected the night guard.', 'Vinter suspected the night guard.'],
    ['Police arrested Vinter; detectives suspected sabotage.', 'Vinter suspected sabotage.'],
    ['Police questioned Vinter, and detectives believed the guard.', 'Vinter believed the guard.'],
    ['Police searched for Vinter and suspected a second man.', 'Vinter suspected a second man.'],
    ['Lund told Vinter he feared prison.', 'Vinter feared prison.'],
    ['Karl Vinter, his wife believed, was innocent.', 'Vinter believed his wife.'],
    ['Detectives who questioned Vinter suspected the guard.', 'Vinter suspected the guard.'],
    ['Detectives who questioned Lund and Vinter suspected the guard.', 'Vinter suspected the guard.'],
    ['In 1991 detectives who questioned the electrician Karl Vinter suspected Lund.', 'Vinter suspected Lund.'],
    ['Police questioned the wife of Vinter, who feared prison.', 'Vinter feared prison.'],
    ['Police, who questioned Vinter, suspected the guard.', 'Vinter suspected the guard.'],
    ['The wife of Vinter feared prison.', 'Vinter feared prison.'],
    ["Vinter's wife feared prison.", 'Vinter feared prison.'],
    ['Detectives believed that Vinter feared prison.', 'Vinter feared prison.'],
    ['Vinter denied that he feared prison.', 'Vinter feared prison.'],
    ['Lustig convinced Poisson.', 'Lustig believed him.'],
    // Asked, supposed or denied: the sentence holds every word of the thought and says that nobody knows it.
    ['Nobody knows if Poisson believed him.', 'Poisson believed him.'],
    ['Nobody knows whether Poisson believed him.', 'Poisson believed him.'],
    ['The records do not say if Vinter suspected the guard.', 'Vinter suspected the guard.'],
    ['It is not known if Vinter feared prison.', 'Vinter feared prison.'],
    ['The files do not show if Vinter knew the thief or if Vinter feared him.', 'Vinter feared him.'],
    ['Nobody knows if it was Vinter who suspected the guard.', 'Vinter suspected the guard.'],
    ['If Vinter feared prison, he never showed it.', 'Vinter feared prison.'],
    ['If the guard is right, Vinter feared prison.', 'Vinter feared prison.'],
    ['Vinter feared prison, if the guard is right.', 'Vinter feared prison.'],
    ['It looked as if Poisson believed him.', 'Poisson believed him.'],
    ['Before Poisson suspected a trick, Lustig was gone.', 'Poisson suspected a trick.'],
    ['Vinter feared prison?', 'Vinter feared prison.'],
    ['Neither Lund nor Vinter suspected the guard.', 'Vinter suspected the guard.'],
    ['Neither Vinter nor Lund regretted the theft.', 'Lund regretted the theft.'],
    ['Not even Vinter suspected the guard.', 'Vinter suspected the guard.'],
    ['It was Lund, not Vinter, who suspected the guard.', 'Vinter suspected the guard.'],
    ['It was Lund, not the electrician Karl Vinter, who suspected the guard.', 'Vinter suspected the guard.'],
    ['Lund or Vinter suspected the guard.', 'Vinter suspected the guard.'],
    ['Everyone but Vinter suspected the guard.', 'Vinter suspected the guard.'],
    ['Nothing shows that Vinter feared prison.', 'Vinter feared prison.'],
    ['The prosecution failed to show that Vinter feared prison.', 'Vinter feared prison.'],
    ["There was no sign of Vinter's fear of prison.", 'Vinter feared prison.'],
    ["Vinter's fear of prison was never proven.", 'Vinter feared prison.'],
    ['That Vinter feared prison was a lie.', 'Vinter feared prison.'],
    ["Poisson couldn't believe him.", 'Poisson believed him.'],
    // Said or thought by others, before it, in the middle of it, after it.
    ['Critics doubt Poisson believed him.', 'Poisson believed him.'],
    ['Police claim Vinter feared prison.', 'Vinter feared prison.'],
    ['The police suspect Vinter feared prison.', 'Vinter feared prison.'],
    ['There are rumours Vinter feared prison.', 'Vinter feared prison.'],
    ['One theory: Vinter feared prison.', 'Vinter feared prison.'],
    ['Rumour: Vinter feared prison.', 'Vinter feared prison.'],
    ['A guard told Lund: Vinter feared prison.', 'Vinter feared prison.'],
    ['To the detectives, Vinter feared prison.', 'Vinter feared prison.'],
    ['Detectives believed that, in the end, Vinter feared prison.', 'Vinter feared prison.'],
    ['Detectives believed that Lund had lied and Vinter feared prison.', 'Vinter feared prison.'],
    ['Detectives believed Lund, Solheim and Vinter feared prison.', 'Vinter feared prison.'],
    ['Vinter, the detectives believed, feared prison.', 'Vinter feared prison.'],
    ['Vinter, a newspaper wrote, feared prison.', 'Vinter feared prison.'],
    ['Vinter, the court ruled, feared prison.', 'Vinter feared prison.'],
    ['Vinter feared prison, the police said.', 'Vinter feared prison.'],
    ['Vinter feared prison, said Lund.', 'Vinter feared prison.'],
    ['Vinter feared prison, or at least Lund said so.', 'Vinter feared prison.'],
    ['Vinter feared prison, Lund told the court.', 'Vinter feared prison.'],
    ['Because Vinter feared prison, the police said, he lied.', 'Vinter feared prison.'],
    ['In the film, Vinter feared prison.', 'Vinter feared prison.'],
    ["By Lund's account Vinter feared prison.", 'Vinter feared prison.'],
    // A word of doubt in the same claim.
    ['Vinter allegedly feared prison.', 'Vinter feared prison.'],
    ['Vinter supposedly suspected the guard.', 'Vinter suspected the guard.'],
    ['Vinter nearly believed him.', 'Vinter believed him.'],
    ['Possibly Vinter feared prison.', 'Vinter feared prison.'],
    ['Vinter feared prison, though nobody can prove it.', 'Vinter feared prison.'],
    ['Vinter feared prison. Nobody can prove it.', 'Vinter feared prison.'],
    // What others thought of him.
    ['With Vinter suspected, the police let Lund go.', 'Vinter suspected the guard.'],
    ['Vinter was suspect number one.', 'Vinter suspected the guard.'],
    ['Vinter was thought a fool.', 'Vinter thought of prison.'],
    // Told to a court, and not of himself, or not told.
    ['Lund told the court that Vinter feared prison.', 'Vinter feared prison.'],
    ['Lund told the court that he feared prison.', 'Vinter feared prison.'],
    ['Lund told Vinter and the court he feared prison.', 'Vinter feared prison.'],
    ['Vinter never told the court he feared prison.', 'Vinter feared prison.'],
  ])('is still invented beside "%s": %s', (statement, line) => {
    expect(beside(statement, line)).toBe(true);
  });

  it('is not let in by the script editor beside a claim that nobody knows it', () => {
    const claims = [{ key: 'C001', statement: 'Nobody knows if Anders Lund feared prison.' }];
    const cast = [
      { id: 'R1', name: 'Anders Lund', kind: 'REAL_PERSON' as const, description: 'A dealer.', claimKeys: ['C001'] },
    ];
    const beats = [{ id: 'B1', basis: 'DOCUMENTED' as const, claimKeys: ['C001'], castIds: ['R1'] }];
    const scope = scopeOf({ question: 'What happened?', claims, cast, sequences: [{ title: 'One', beats }] });
    const honest = { text: 'Nobody knows if Lund feared prison.', infoClass: 'DOCUMENTED' as const, beatIds: ['B1'] };
    const draft = syntheticDraft(scope, [[{ ...honest, claimKeys: ['C001'] }]]);
    const edit = { ref: '1.1', reason: 'Tighter.', text: 'Lund feared prison.' };
    const patch = {
      edits: [{ ...edit, infoClass: null, claimKeys: null, beatIds: null }],
      ...{ removals: [], insertions: [] },
    };
    const ctx = { scope, target, allowed: new Set([1]), base: null };
    const kept = reviewPatch(draft, patch, 'SCRIPT_EDITOR', ctx);
    expect(kept.draft.sections[0]!.blocks[0]!.text).toBe(honest.text);
    expect(kept.changes.map((c) => c.status)).toEqual(['REJECTED']);
  });

  it.each([
    ['In 1925 Poisson believed him.', 'Poisson believed him.'],
    ['Soon after the sale Poisson suspected a trick.', 'Poisson suspected a trick.'],
    ['The retired dealer André Poisson believed him.', 'Poisson believed him.'],
    ['Poisson, a scrap dealer, believed him.', 'Poisson believed him.'],
    ['Lustig hinted at a bribe and Poisson believed him.', 'Poisson believed him.'],
    ['Police questioned Vinter, who feared prison.', 'Vinter feared prison.'],
    ['In a hotel in Paris Lustig met Poisson, who believed him.', 'Poisson believed him.'],
    ['Vinter later admitted that he feared prison.', 'Vinter feared prison.'],
    ["Vinter's fear of prison kept him silent.", 'Vinter feared prison.'],
    ['Records show that Poisson believed him.', 'Poisson believed him.'],
    ['Poisson quickly grew suspicious.', 'Poisson suspected a trap.'],
    ['Vinter had long feared prison.', 'Vinter feared prison.'],
    // Words that deny or leave open something else.
    ['A few days later Poisson suspected a trick.', 'Poisson suspected a trick.'],
    ['A day or two later Poisson suspected a trick.', 'Poisson suspected a trick.'],
    ['Not long after the sale Poisson suspected a trick.', 'Poisson suspected a trick.'],
    ['Police had no proof but Vinter feared prison.', 'Vinter feared prison.'],
    ['Police did not charge Vinter, who feared prison.', 'Vinter feared prison.'],
    ['It was Vinter who suspected the guard.', 'Vinter suspected the guard.'],
    ['Poisson feared he would be laughed at if he told the police.', 'Poisson feared the laughter.'],
    ['Asked if he had done it, Vinter panicked.', 'Vinter panicked.'],
    // Others who spoke, and a thought that is told beside it, or answers it.
    ['Lustig said the city could not afford the tower, and Poisson believed him.', 'Poisson believed him.'],
    ['Lustig claimed the tower was for sale and Poisson believed him.', 'Poisson believed him.'],
    ['Lustig told him a lie and Poisson suspected a trick.', 'Poisson suspected a trick.'],
    ['The others doubted, but Poisson believed him.', 'Poisson believed him.'],
    ['When Poisson suspected a trick, the others agreed.', 'Poisson suspected a trick.'],
    ['Lustig invented a story and Poisson believed him.', 'Poisson believed him.'],
    ['That summer Vinter feared prison.', 'Vinter feared prison.'],
    ['After hearing the story, Poisson believed him.', 'Poisson believed him.'],
    ['Police questioned the guard and Vinter panicked.', 'Vinter panicked.'],
    ['Vinter panicked, then told the police.', 'Vinter panicked.'],
    ['The prime suspect Karl Vinter feared prison.', 'Vinter feared prison.'],
    ['Vinter, the dealer charged in 1993, feared prison.', 'Vinter feared prison.'],
    ['Vinter, a retired electrician, feared prison.', 'Vinter feared prison.'],
    ['Vinter, who had hidden the paintings, panicked in May 2010.', 'Vinter panicked.'],
    ['Poisson, a man who was new to Paris and had no friends there, believed him.', 'Poisson believed him.'],
    ['Lund and Vinter both feared prison.', 'Vinter feared prison.'],
    ['Vinter feared prison, or worse.', 'Vinter feared prison.'],
    ['To his surprise, Poisson believed him.', 'Poisson believed him.'],
    // His own word, as reports of a trial put it.
    ['Karl Vinter told the court that he panicked and hid the paintings.', 'Vinter panics and hides the paintings.'],
    ['Vinter told the court he regretted it every day.', 'Vinter regretted it.'],
    ['Vinter later told a Paris court that he had panicked.', 'Vinter panicked.'],
    ['Vinter told detectives he feared prison.', 'Vinter feared prison.'],
    ['Vinter told the court in tears that he regretted it.', 'Vinter regretted it.'],
    ['Vinter admitted in court that he panicked.', 'Vinter panicked.'],
    ['Vinter wrote in a letter that he feared prison.', 'Vinter feared prison.'],
  ])('is on record in "%s": %s', (statement, line) => {
    expect(beside(statement, line)).toBe(false);
    expect(beside('Poisson and Vinter met.', line)).toBe(true);
  });

  it('does not compare what the thought was about: that is the fact checker’s', () => {
    expect(invented('Poisson believed the tower was cursed.', ['C008'])).toBe(false);
  });

  it('warns of a feeling no cited claim has, and never stops for it', () => {
    const fs = say('Poisson was heartbroken, humiliated and furious with himself.', ['C008']);
    expect(stops(fs)).toEqual([]);
    expect(fs.find((f) => f.kind === 'FEELING_UNRECORDED')?.detail).toBe(
      'Block 1.1 may give a person a feeling no cited claim records (heartbroken); check it against the evidence, or say what the record shows',
    );
    const warned = (text: string) => kinds(say(text, ['C008'])).includes('FEELING_UNRECORDED');
    expect(warned('Lustig loved every second of it.')).toBe(true);
    expect(warned('Poisson was, the records show, furious.')).toBe(false);
    expect(warned('The hotel was proud of its lifts.')).toBe(false);
  });
});

describe('a figure that stands only in a claim that is not established', () => {
  const say = story({
    claims: [
      { key: 'C001', statement: 'In 1925 a newspaper wrote that the tower was rusting.', verdict: 'PROBABLE' },
      {
        key: 'C002',
        statement: 'Before 1899 many captains guessed, and 14 December 1899 was the worst night.',
        verdict: 'PROBABLE',
      },
      { key: 'C004', statement: 'Victor Lustig met six scrap dealers in Paris.' },
      {
        key: 'C012',
        statement: 'Poisson paid seventy thousand francs, or 1,200 pounds, for the tower.',
        verdict: 'DISPUTED',
      },
      { key: 'C013', statement: 'Eleven men waited in the hall.', verdict: 'UNVERIFIED' },
    ],
  });
  const FIGURES = ['FIGURE_FROM_WEAK_CLAIM', 'UNSUPPORTED_FIGURE', 'DOCUMENTED_NOT_ESTABLISHED'];

  it.each([
    ['Paris, 1925. A few dealers sit down for a secret meeting.', '1925 stands only in C001 (PROBABLE)'],
    ['In 1899 you could place a ship only to within a mile.', '1899 stands only in C002 (PROBABLE)'],
    ['On 14 December the dealers met.', '14 stands only in C002 (PROBABLE)'],
    ['Eleven dealers sat down.', 'eleven stands only in C013 (UNVERIFIED)'],
  ])('is noted when it says only when, or how many in words: %s', (text, note) => {
    const fs = say(text, ['C004']);
    expect(stops(fs)).toEqual([]);
    const weak = fs.filter((f) => FIGURES.includes(f.kind));
    expect(weak.map((f) => f.detail)).toEqual([
      `Block 1.1: ${note}, which the block does not cite; check that it is right here`,
    ]);
  });

  it('stops a sum in words though its coin is unknown or not said', () => {
    const kept = (statement: string, line: string) => {
      const told = story({
        claims: [
          { key: 'C001', statement: 'The guard opened the door.' },
          { key: 'C002', statement, verdict: 'UNVERIFIED' },
        ],
      });
      return stops(told(line, ['C001']));
    };
    const both = ['DOCUMENTED_NOT_ESTABLISHED', 'UNVERIFIED_AS_FACT'];
    expect(kept('The guard was paid fifty kronor.', 'The guard got fifty kronor.')).toEqual(both);
    expect(kept('The guard was paid 50 pounds.', 'The guard got fifty quid.')).toEqual(both);
    expect(kept('The guard was paid seventy francs.', 'They paid him seventy.')).toEqual(both);
    expect(kept('The guard was paid seventy francs.', 'The guard was seventy.')).toEqual([]);
  });

  it.each([
    ['The dealers paid seventy thousand francs.', 'seventy thousand is a figure of C012'],
    ['The dealers paid 1,200 pounds.', '1200 is a figure of C012'],
  ])('stops a sum told as fact, and says whose figure it is: %s', (text, whose) => {
    const fs = say(text, ['C004']).filter(isBlocking);
    expect(fs.map((f) => f.kind)).toEqual(['DOCUMENTED_NOT_ESTABLISHED', 'DISPUTED_AS_FACT']);
    expect(fs[0]!.detail).toBe(
      `Block 1.1: is stated as documented fact but rests on C012 (DISPUTED): tell it as uncertain history (${whose})`,
    );
  });
});

it('the new notes never stop a script', () => {
  for (const kind of [
    'FIGURE_FROM_WEAK_CLAIM',
    'FIGURE_OF_OTHER_FACT',
    'FEELING_UNRECORDED',
    'ASSERTION_MAYBE_UNCITED',
  ] as const) {
    expect(SCRIPT_BLOCKING).not.toContain(kind);
  }
});
