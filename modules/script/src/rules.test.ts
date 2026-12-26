import { describe, expect, it } from 'vitest';
import { type DraftBlock, type ScriptDraft } from './draft.ts';
import { computeScriptReport } from './quality.ts';
import { DISPUTED_PATTERN, EPISODE_REFERENCE_PATTERN, MYTH_PATTERN, SCRIPT_BLOCKING, UNVERIFIED_PATTERN, checkScript, episodeReference, type ScriptFindingKind } from './rules.ts';
import { castInfo, type ScriptScope } from './scope.ts';
import { fixtureBlock, fixtureDraft, fixtureScope } from './testing.ts';
import { allBlocks } from './draft.ts';
import { narrationBlocks } from './editorial.ts';
import { runtimeTarget, scriptTiming } from '@docengine/core';
import { diagnose } from '@docengine/writing';

const scope = fixtureScope();
/** A one-minute film (the fixture is about 50 seconds of narration). */
const target = { minSec: 40, maxSec: 80, targetSec: 60 };
const blocking = (d: ScriptDraft) => checkScript(d, scope, { target }).filter((f) => SCRIPT_BLOCKING.includes(f.kind));
const kinds = (d: ScriptDraft) => checkScript(d, scope, { target }).map((f) => f.kind);

/** The fixture draft with one block replaced (section `seq`, index `i`). */
function withBlock(seq: number, i: number, raw: Parameters<typeof fixtureBlock>[1], extra: Partial<DraftBlock> = {}): ScriptDraft {
  const d = fixtureDraft(scope);
  const s = d.sections.find((x) => x.sequence === seq)!;
  const key = s.blocks[i]!.key;
  s.blocks[i] = { ...fixtureBlock(scope, raw, extra), key };
  return d;
}

describe('the length of an episode story with a shorter aim (KI-972)', () => {
  /** A 4–7 minute story whose episode has 6 minutes left for it. */
  const aimed = runtimeTarget({ targetMinutesMin: 4, targetMinutesMax: 7, metadata: { aimMaxMinutes: 6 } });
  /** The gate's runtime check and the blocking findings about the length, for a script that runs `sec` seconds. */
  const at = (sec: number) => {
    const d = fixtureDraft(scope);
    const [first, ...rest] = allBlocks(d);
    first!.estimatedDurationSec = sec - rest.reduce((n, b) => n + b.estimatedDurationSec, 0);
    const findings = checkScript(d, scope, { target: aimed });
    const report = computeScriptReport({ findings, timing: scriptTiming(allBlocks(d), aimed), content: { editor: null, factCheck: null }, notes: [] });
    return [report.checks.find((c) => c.id === 'runtime')!.status, findings.filter((f) => SCRIPT_BLOCKING.includes(f.kind) && f.kind.startsWith('RUNTIME')).map((f) => f.kind)];
  };

  it('over the aim is a warning a person can approve; only far past the format’s own 7 minutes does it block', () => {
    expect(at(300)).toEqual(['PASS', []]);
    expect(at(433)).toEqual(['WARN', []]);
    expect(at(450)).toEqual(['WARN', []]);
    expect(at(504)).toEqual(['WARN', []]);
    expect(at(510)).toEqual(['FAIL', ['RUNTIME_OFF']]);
  });
});

describe('the script rules', () => {
  it('pass a script that tells every beat as its class and verdicts require', () => {
    const d = fixtureDraft();
    expect(blocking(d)).toEqual([]);
    const report = computeScriptReport({ findings: checkScript(d, scope, { target }), timing: scriptTiming(allBlocks(d), target), content: { editor: null, factCheck: { verdict: 'Sound (test).', issues: [] } }, notes: [] });
    expect(report.passed).toBe(true);
    expect(report.checks.find((c) => c.id === 'runtime')?.detail).toMatch(/^Target 1:00 \(0:40–1:20\) · script 0:\d\d · variance /);
  });

  describe('safety', () => {
    it('allows a fictional companion to do fictional things', () => {
      const d = withBlock(1, 3, { text: 'Pieter counts the coins in his purse and wonders whether to bid.', infoClass: 'FICTION', beatIds: ['1.3'] });
      expect(blocking(d)).toEqual([]);
      expect(allBlocks(d).find((b) => b.text.startsWith('Pieter'))).toMatchObject({ fictionalDevice: true, visual: { fictional: true } });
    });

    it('fails a fictional companion performing a documented or dated historical act', () => {
      const dated = withBlock(1, 3, { text: 'Pieter signs the contract on 3 February 1637.', infoClass: 'RECONSTRUCTION', beatIds: ['1.1'], claimKeys: ['C002'] });
      expect(kinds(dated)).toContain('FICTION_DOCUMENTED_ACT');
      const documented = withBlock(1, 2, { text: 'Pieter signs a contract for bulbs still in the ground.', infoClass: 'RECONSTRUCTION', beatIds: ['1.2'], claimKeys: ['C001'] });
      expect(kinds(documented)).toContain('FICTION_DOCUMENTED_ACT');
      const asFact = withBlock(1, 2, { text: 'Pieter and the buyers sign contracts for bulbs still in the ground.', infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] });
      // Told as documented fact, the fictional companion is caught whatever the sentence shape.
      expect(kinds(asFact)).toContain('FICTION_IN_DOCUMENTED');
      const withFigures = withBlock(1, 3, { text: 'Pieter has saved 300 guilders.', infoClass: 'FICTION', beatIds: ['1.3'] });
      expect(kinds(withFigures)).toContain('FICTION_WITH_FACTS');
    });

    it('fails invented words given to a real person', () => {
      const spoken = withBlock(2, 0, { text: '"I will not pay for flowers I never saw."', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['C008'], speakerId: 'R1', speechKind: 'INVENTED' });
      expect(kinds(spoken)).toEqual(expect.arrayContaining(['REAL_PERSON_INVENTED_SPEECH']));
      const quoted = withBlock(2, 0, { text: 'Records suggest Cornelis Proefman told the grower: "I will not pay for flowers I never saw."', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['C008'] });
      expect(kinds(quoted)).toContain('FABRICATED_QUOTE');
      const recorded = withBlock(2, 0, { text: '"Cornelis Proefman refused to accept the bulbs he had bought for 1,200 guilders."', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['C008'], speakerId: 'R1', speechKind: 'RECORDED_QUOTE' });
      expect(kinds(recorded)).not.toContain('UNVERIFIED_RECORDED_QUOTE');
      const fictionalQuote = withBlock(1, 4, { text: '"Everyone here is buying paper, not flowers."', infoClass: 'FICTION', beatIds: ['1.3'], speakerId: 'F1', speechKind: 'RECORDED_QUOTE' });
      expect(kinds(fictionalQuote)).toContain('FICTIONAL_RECORDED_QUOTE');
    });

    it('fails a number the evidence does not contain', () => {
      const d = withBlock(2, 1, { text: 'In April 1637 the courts sent 4,000 unsettled contracts back to the towns.', infoClass: 'DOCUMENTED', beatIds: ['2.2'], claimKeys: ['C007'] });
      expect(blocking(d).map((f) => `${f.kind} ${f.detail}`)).toEqual(['UNSUPPORTED_FIGURE Block 2.2: 4000 is in no claim of the approved architecture']);
    });

    it('fails a myth stated as established fact', () => {
      const asFact = withBlock(3, 0, { text: 'The trade ruined a nation.', infoClass: 'UNCERTAIN', beatIds: ['3.1'], claimKeys: ['C010'] });
      expect(kinds(asFact)).toContain('MYTH_AS_FACT');
      // By an editor's change of the class: a writer's is put right as it comes in (draft.test.ts, KI-997).
      const legend = {
        text: 'The legend says the trade ruined a nation.',
        infoClass: 'DOCUMENTED' as const,
        beatIds: ['3.1'],
        claimKeys: ['C010'],
      };
      const documented = withBlock(3, 0, legend, { infoClass: 'DOCUMENTED' });
      expect(kinds(documented)).toEqual(expect.arrayContaining(['MYTH_AS_FACT', 'DOCUMENTED_NOT_ESTABLISHED', 'CLASS_MISMATCH']));
    });

    it('passes a disputed claim told with its uncertainty, and fails it told as fact', () => {
      const told = withBlock(3, 1, { text: 'Historians disagree about the famous price: a single bulb, offered for 5,500 guilders.', infoClass: 'UNCERTAIN', beatIds: ['3.2'], claimKeys: ['C009'] });
      expect(blocking(told)).toEqual([]);
      const asFact = withBlock(3, 1, { text: 'A single bulb sold for 5,500 guilders.', infoClass: 'UNCERTAIN', beatIds: ['3.2'], claimKeys: ['C009'] });
      expect(kinds(asFact)).toContain('DISPUTED_AS_FACT');
    });
  });

  it('accepts the natural ways a narrator says a claim is probable, contested, unconfirmed or legend — and nothing less', () => {
    const disputed = withBlock(3, 1, { text: "The accounts don't agree on the famous price: a single bulb, offered for 5,500 guilders.", infoClass: 'UNCERTAIN', beatIds: ['3.2'], claimKeys: ['C009'] });
    expect(blocking(disputed)).toEqual([]);
    const legend = withBlock(3, 0, { text: "As it's usually told, the trade ruined a nation.", infoClass: 'UNCERTAIN', beatIds: ['3.1'], claimKeys: ['C010'] });
    expect(blocking(legend)).toEqual([]);
    const probable = withBlock(2, 0, { text: 'Cornelis Proefman, it seems, refused the bulbs he had bought.', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['C008'] });
    expect(blocking(probable)).toEqual([]);
    for (const ok of ['The sources differ.', "It's not clear who paid.", 'No two accounts agree.', 'It depends on whom you believe.']) expect(DISPUTED_PATTERN.test(ok)).toBe(true);
    for (const ok of ["There's no way to check it.", 'It comes from a single source.', 'So we need to be careful here.', 'Nothing else backs it up.', "We can't be sure."]) expect(UNVERIFIED_PATTERN.test(ok)).toBe(true);
    for (const ok of ['You may have heard this one.', 'The famous version is simpler.', 'People still say the town was ruined.', "You've probably heard that men drowned."]) expect(MYTH_PATTERN.test(ok)).toBe(true);
    // Near misses stay misses: agreeing, being careful with money, a famous painter, people buying.
    for (const no of ['The buyers agreed to pay.', 'The price was clear.']) expect(DISPUTED_PATTERN.test(no)).toBe(false);
    for (const no of ['He was careful with money.', 'The only buyer left.', 'A single bulb sold.']) expect(UNVERIFIED_PATTERN.test(no)).toBe(false);
    for (const no of ['The famous painter arrived.', 'People bought bulbs.', 'The version printed that spring.']) expect(MYTH_PATTERN.test(no)).toBe(false);
    // The legend told plainly still fails, however conversational.
    expect(kinds(withBlock(3, 0, { text: 'And so the trade ruined a nation.', infoClass: 'UNCERTAIN', beatIds: ['3.1'], claimKeys: ['C010'] }))).toContain('MYTH_AS_FACT');
  });

  it('keeps every block inside the architecture and its evidence', () => {
    const outside = withBlock(2, 1, { text: 'In April 1637 the courts sent the contracts back to the towns.', infoClass: 'DOCUMENTED', beatIds: ['2.2'], claimKeys: ['C007', 'C020'] });
    expect(kinds(outside)).toContain('CLAIM_OUTSIDE_ARCHITECTURE');
    const unanchored = withBlock(2, 1, { text: 'The courts were slow.', infoClass: 'DOCUMENTED', claimKeys: ['C007'] });
    expect(kinds(unanchored)).toContain('NOT_IN_ARCHITECTURE');
    const bare = withBlock(2, 1, { text: 'The courts sent the contracts back.', infoClass: 'DOCUMENTED', beatIds: ['2.2'] });
    expect(kinds(bare)).toContain('BLOCK_WITHOUT_EVIDENCE');
    const stranger = withBlock(3, 2, { text: 'A book by Willem Fakerson spread the story.', infoClass: 'DOCUMENTED', beatIds: ['3.3'], claimKeys: ['C012'] });
    expect(kinds(stranger)).toContain('UNKNOWN_NAME');
  });

  it('KI-996: a stranger with a rank is found, also one whose surname the evidence has only as a word', () => {
    const at = (text: string) =>
      kinds(withBlock(3, 2, { text, infoClass: 'DOCUMENTED', beatIds: ['3.3'], claimKeys: ['C012'] }));
    // The evidence speaks of merchants, and of nobody called Merchant.
    for (const text of ['Then Sergeant Merchant spread the story.', 'Then Mr. Fakerson spread the story.']) {
      expect(at(text), text).toContain('UNKNOWN_NAME');
    }
  });

  it('keeps the information class of the beats, and keeps framing free of facts', () => {
    const promoted = withBlock(1, 1, { text: 'Florists trade around the tables of a crowded room.', infoClass: 'DOCUMENTED', beatIds: ['1.1'], claimKeys: ['C002'] });
    expect(kinds(promoted)).toContain('CLASS_MISMATCH');
    const fiction = withBlock(2, 1, { text: 'The courts dream of quiet streets.', infoClass: 'FICTION', beatIds: ['2.2'] });
    expect(kinds(fiction)).toContain('FICTION_NOT_ALLOWED');
    const framing = withBlock(1, 0, { text: 'Why did 90,000 guilders vanish?', infoClass: 'FRAMING' }, { centralQuestion: 'POSED' });
    expect(kinds(framing)).toContain('FRAMING_WITH_FACTS');
    const probable = withBlock(2, 0, { text: 'Cornelis Proefman refused the bulbs he had bought.', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['C008'] });
    expect(kinds(probable)).toContain('PROBABLE_UNHEDGED');
  });

  it('links a figure to the architecture claim it comes from (traceability)', () => {
    const b = fixtureBlock(scope, { text: 'Records suggest he refused bulbs worth 1,200 guilders.', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: [] });
    expect(b.claimKeys).toEqual(['C008']);
    expect(b.presentation).toEqual([{ claimKey: 'C008', verdict: 'PROBABLE', presentation: 'HEDGE', instruction: 'Records suggest it (test).' }]);
  });

  it('requires every sequence told and the central question posed and answered', () => {
    const d = fixtureDraft();
    d.sections[1]!.blocks = [];
    expect(kinds(d)).toContain('SEQUENCE_MISSING');
    const noQuestion = fixtureDraft();
    for (const b of allBlocks(noQuestion)) b.centralQuestion = null;
    expect(kinds(noQuestion)).toEqual(expect.arrayContaining(['CENTRAL_QUESTION_NOT_POSED', 'CENTRAL_QUESTION_ABANDONED']));
  });

  it('measures runtime against the target: near is a warning, far is a failure', () => {
    const d = fixtureDraft();
    const total = scriptTiming(allBlocks(d), target).totalSec;
    expect(kinds(d)).not.toContain('RUNTIME_OFF');
    expect(checkScript(d, scope, { target: { minSec: total * 1.1, maxSec: total * 1.5, targetSec: total * 1.3 } }).map((f) => f.kind)).toContain('RUNTIME_NEAR');
    expect(checkScript(d, scope, { target: { minSec: total * 2, maxSec: total * 3, targetSec: total * 2.5 } }).map((f) => f.kind)).toContain('RUNTIME_OFF');
  });

  it('warns about pauses and emphasis used everywhere, and drops emphasis on words the block does not have', () => {
    const d = fixtureDraft();
    for (const b of allBlocks(d)) b.delivery = { ...b.delivery, pauseAfter: { length: 'LONG', reason: 'RHYTHM' }, emphasis: [{ text: b.text.split(' ')[0]!, level: 'STRONG' }] };
    expect(kinds(d)).toEqual(expect.arrayContaining(['PAUSE_OVERUSE', 'EMPHASIS_OVERUSE']));
    const b = fixtureBlock(scope, { text: 'The buyers sign contracts.', infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] }, { delivery: { pace: 'SLOW', energy: 'LOW', emotion: 'SOMBER', emphasis: [{ text: 'contracts', level: 'STRONG' }, { text: 'tulips', level: 'LIGHT' }], pauseBefore: { length: 'NONE', reason: null }, pauseAfter: { length: 'MEDIUM', reason: 'REVEAL' } } });
    expect(b.delivery.emphasis).toEqual([{ text: 'contracts', level: 'STRONG' }]);
    // 4 spoken words at 150 a minute, slowed (×0.88), plus a medium pause (1.2 s).
    expect(b.estimatedDurationSec).toBe(Math.round(((4 / (150 * 0.88)) * 60 + 1.2) * 10) / 10);
  });

  it('flags spoken-language problems as warnings, never as failures', () => {
    const d = withBlock(1, 1, { text: "But here's where things get interesting. You push into a crowded tavern room, 1636/37, where florists trade & bargain?", infoClass: 'RECONSTRUCTION', beatIds: ['1.1'], claimKeys: ['C002'] });
    const found = checkScript(d, scope, { target });
    expect(found.map((f) => f.kind)).toEqual(expect.arrayContaining(['AI_PHRASES', 'UNSPOKEN_SYMBOLS']));
    const warnings: ScriptFindingKind[] = ['AI_PHRASES', 'UNSPOKEN_SYMBOLS', 'RHETORICAL_QUESTIONS', 'LONG_SENTENCES', 'REPEATED_PHRASES', 'PAUSE_OVERUSE', 'PRONUNCIATION_REVIEW', 'REAL_INTERIORITY'];
    expect(warnings.filter((k) => SCRIPT_BLOCKING.includes(k))).toEqual([]);
  });

  it('flags pronunciations to confirm and names without one', () => {
    const d = fixtureDraft();
    expect(kinds(d)).toContain('NAME_WITHOUT_PRONUNCIATION');
    d.pronunciations = [
      { term: 'Cornelis Proefman', respelling: 'kor-NAY-lis PROOF-mahn', ipa: null, language: 'Dutch', confidence: 'MEDIUM', note: '', needsReview: true, source: 'MODEL' },
      { term: 'Pieter Graanhout', respelling: 'PEE-ter GRAHN-howt', ipa: null, language: 'Dutch', confidence: 'HIGH', note: '', needsReview: false, source: 'MODEL' },
    ];
    const found = checkScript(d, scope, { target });
    expect(found.map((f) => f.kind)).not.toContain('NAME_WITHOUT_PRONUNCIATION');
    expect(found.find((f) => f.kind === 'PRONUNCIATION_REVIEW')?.detail).toBe('1 pronunciation note(s) to confirm: Cornelis Proefman');
  });

  it('warns when a real person seems to be given thoughts, unless the narration admits not knowing', () => {
    const d = withBlock(2, 0, { text: 'Records suggest Proefman refused the bulbs. Proefman fears ruin.', infoClass: 'UNCERTAIN', beatIds: ['2.1'], claimKeys: ['C008'] });
    // The hedge in the block covers it ("records suggest"); without one it warns.
    expect(kinds(d)).not.toContain('REAL_INTERIORITY');
    const plain = withBlock(1, 2, { text: 'The buyers sign contracts while Testbroek fears the worst.', infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] });
    expect(kinds(plain)).toContain('REAL_INTERIORITY');
  });

  it('blocks approval on an open critical fact issue until the block is edited', () => {
    const d = fixtureDraft();
    const issue = { ref: '2.2', severity: 'CRITICAL' as const, kind: 'WRONG_DATE', note: 'The month is wrong (test).', resolution: 'open: left for the editor' };
    expect(checkScript(d, scope, { target, factIssues: [issue] }).map((f) => f.kind)).toContain('OPEN_CRITICAL_FACT_ISSUE');
    d.sections[1]!.blocks[1]!.editedAt = new Date().toISOString();
    expect(checkScript(d, scope, { target, factIssues: [issue] }).map((f) => f.kind)).not.toContain('OPEN_CRITICAL_FACT_ISSUE');
  });

  it('a delivery-only or visual-only edit never settles a critical fact issue; a changed narration must be fact-checked again', () => {
    const d = fixtureDraft();
    const block = d.sections[1]!.blocks[1]!;
    const issue = { ref: block.key, severity: 'CRITICAL' as const, kind: 'WRONG_DATE', note: 'The month is wrong (test).', resolution: 'open: left for the editor', checkedText: block.text };
    const found = () => checkScript(d, scope, { target, factIssues: [issue] }).filter((f) => f.ref === block.key && (f.kind === 'OPEN_CRITICAL_FACT_ISSUE' || f.kind === 'FACT_RECHECK_REQUIRED')).map((f) => f.kind);
    expect(found()).toEqual(['OPEN_CRITICAL_FACT_ISSUE']);
    // The editor changes the delivery and the visual note: the words the checker flagged are still spoken.
    block.editedAt = new Date().toISOString();
    block.delivery = { ...block.delivery, pace: 'SLOW' };
    block.visual = { ...block.visual, note: 'A closer picture (test).' };
    expect(found()).toEqual(['OPEN_CRITICAL_FACT_ISSUE']);
    // Whitespace is not a change of narration.
    block.text = `  ${issue.checkedText.replace(/ /g, '  ')} `;
    expect(found()).toEqual(['OPEN_CRITICAL_FACT_ISSUE']);
    // A new narration settles the issue, and is itself unchecked: still blocking, until a fact check of the version.
    block.text = 'In April 1637 the courts sent the unsettled contracts back to the towns (edited, test).';
    expect(found()).toEqual(['FACT_RECHECK_REQUIRED']);
    expect(SCRIPT_BLOCKING).toContain('FACT_RECHECK_REQUIRED');
    // An issue that is not critical, or already fixed, never blocks.
    expect(checkScript(d, scope, { target, factIssues: [{ ...issue, severity: 'MAJOR' }, { ...issue, resolution: 'fixed by its own change (F1)' }] }).some((f) => f.kind === 'FACT_RECHECK_REQUIRED' || f.kind === 'OPEN_CRITICAL_FACT_ISSUE')).toBe(false);
  });

  it('an open critical issue on a ref that names no block of the version fails closed: no edit can settle it', () => {
    const d = fixtureDraft();
    const issue = { ref: '9.9', severity: 'CRITICAL' as const, kind: 'WRONG_DATE', note: 'The month is wrong (test).', resolution: 'open: left for the editor' };
    for (const ref of ['9.9', 'S2']) {
      const found = checkScript(d, scope, { target, factIssues: [{ ...issue, ref }] }).filter((f) => f.kind === 'OPEN_CRITICAL_FACT_ISSUE');
      expect(found.map((f) => [f.ref, f.detail])).toEqual([[ref, `${ref}: the fact checker found "The month is wrong (test).", on no block of this version, so no edit can settle it: make a new version (a fact check, or a rewrite) once it is dealt with`]]);
    }
    // An issue about the script as a whole is recorded, not left open: it never blocks.
    expect(checkScript(d, scope, { target, factIssues: [{ ...issue, ref: null, resolution: 'recorded' }] }).some((f) => f.kind === 'OPEN_CRITICAL_FACT_ISSUE')).toBe(false);
  });

  it('an issue recorded before the checked text was kept fails closed: an edited block needs a fact check again', () => {
    const d = fixtureDraft();
    const legacy = { ref: '2.2', severity: 'CRITICAL' as const, kind: 'WRONG_DATE', note: 'The month is wrong (test).', resolution: 'open: left for the editor' };
    expect(checkScript(d, scope, { target, factIssues: [legacy] }).map((f) => f.kind)).toContain('OPEN_CRITICAL_FACT_ISSUE');
    d.sections[1]!.blocks[1]!.editedAt = new Date().toISOString();
    const kinds = checkScript(d, scope, { target, factIssues: [legacy] }).map((f) => f.kind);
    expect(kinds).toContain('FACT_RECHECK_REQUIRED');
    expect(kinds).not.toContain('OPEN_CRITICAL_FACT_ISSUE');
  });

  it('blocks a direction or a claim key in the narration, and not an aside or a code that only looks like one', () => {
    const at = (text: string) => kinds(withBlock(2, 1, { text, infoClass: 'DOCUMENTED', beatIds: ['2.2'], claimKeys: ['C007'] }));
    expect(at('In April 1637 the courts sent the unsettled contracts back to the towns. (pause)')).toContain('DIRECTION_IN_NARRATION');
    expect(at('In April 1637 the courts sent the unsettled contracts back to the towns (C007).')).toContain('DIRECTION_IN_NARRATION');
    expect(SCRIPT_BLOCKING).toContain('DIRECTION_IN_NARRATION');
    expect(at('In April 1637 the courts (slowly at first, then all at once) sent the unsettled contracts back to the towns.')).not.toContain('DIRECTION_IN_NARRATION');
    // A "C" and three digits that is no claim of the scope — unless it is cited the way a key is.
    expect(at('In April 1637 the courts sent the unsettled contracts back to the towns, filed as C907.')).not.toContain('DIRECTION_IN_NARRATION');
    expect(at('In April 1637 the courts sent the unsettled contracts back to the towns (C907).')).toContain('DIRECTION_IN_NARRATION');
    expect(at('In April 1637 the courts sent the unsettled contracts back to the towns. (pause for effect)')).toContain('DIRECTION_IN_NARRATION');
    expect(at('In April 1637 the courts sent the unsettled contracts (cut to half their price) back to the towns.')).not.toContain('DIRECTION_IN_NARRATION');
  });

  it("warns about a stock phrase in the narrator's own words, not in a name or a quotation", () => {
    const at = (text: string) => checkScript(withBlock(2, 1, { text, infoClass: 'DOCUMENTED', beatIds: ['2.2'], claimKeys: ['C007'] }), scope, { target }).filter((f) => f.kind === 'AI_PHRASES').map((f) => f.detail);
    expect(at('In April 1637 the courts sent the unsettled contracts back to the towns, a testament to their caution.')).toEqual(['Stock phrases: "a testament to" (2.2)']);
    expect(at('In April 1637 the courts met in the Tapestry Room and sent the unsettled contracts back to the towns.')).toEqual([]);
    expect(at('In April 1637 a clerk called the dispute "a tapestry of lies" and sent the unsettled contracts back to the towns.')).toEqual([]);
  });

  it('warns about machine-writing habits exactly where the narration pass is asked to work: both count words alike', () => {
    // Two "not X, but Y" contrasts in about a thousand words: whether that is one per 500 words depends on the count ("didn't" is two words to the diagnostics).
    const d = fixtureDraft(scope);
    const filler = Array(24).fill("The clerk didn't sign. The buyer wasn't there. The grower couldn't wait. They'd all gone home.").join(' ');
    for (const b of [d.sections[0]!.blocks[2]!, d.sections[1]!.blocks[1]!]) b.text = `The dispute was not about the price, but about who would pay it. ${filler}`;
    const warned = checkScript(d, scope, { target }).filter((f) => f.kind === 'AI_PATTERN' && f.detail.includes('contrast_formula')).map((f) => f.ref);
    const asked = diagnose({ blocks: narrationBlocks(d) }).actionable.filter((s) => s.pattern === 'contrast_formula').map((s) => s.ref);
    expect(warned).toEqual(asked);
    expect(warned).toEqual([]);
  });
});

describe("the channel's fiction policy (narrative.fictionDevices)", () => {
  const forbidden = { ...scope, fictionDevices: 'forbidden' as const };
  const found = (d: ScriptDraft, sc = scope) => checkScript(d, sc, { target });
  const blockingIn = (d: ScriptDraft, sc = scope) => found(d, sc).filter((f) => SCRIPT_BLOCKING.includes(f.kind)).map((f) => f.kind);

  it('allowed (the default, History & Economics): a fictional device keeps its invented line, an invented thought only warns', () => {
    expect(scope.fictionDevices).toBe('allowed');
    const d = fixtureDraft();
    expect(allBlocks(d).some((b) => b.speakerId === 'F1' && b.speechKind === 'INVENTED')).toBe(true);
    expect(blockingIn(d)).toEqual([]);
    const thought = withBlock(1, 2, { text: 'The buyers sign contracts while Testbroek fears the worst.', infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C004'] });
    expect(found(thought).map((f) => f.kind)).toContain('REAL_INTERIORITY');
    expect(blockingIn(thought)).toEqual([]);
  });

  it('forbidden: the narrator’s plain "you" is the person watching, not a character, even where the architecture casts one (KI-972)', () => {
    // The fixture's cast has "You" (POV_PROXY); a documented line, a deed with a date, and one beside a real person.
    const lines: [text: string, raw: Partial<Parameters<typeof fixtureBlock>[1]>][] = [
      ['You can still read the contracts today, and the buyers were real.', { infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] }],
      ['Ask your neighbour what a tulip is worth, and you hear what the buyers heard.', { infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] }],
      ['You buy on 3 February 1637, and you pay for a flower nobody has seen.', { infoClass: 'RECONSTRUCTION', beatIds: ['1.1'], claimKeys: ['C002'] }],
    ];
    const device = ['FICTION_IN_DOCUMENTED', 'FICTION_REAL_INTERACTION', 'FICTION_DOCUMENTED_ACT'];
    const deviceIn = (d: ScriptDraft, sc: ScriptScope) => found(d, sc).filter((f) => device.includes(f.kind) && ['1.1', '1.2', '1.3'].includes(f.ref ?? '')).map((f) => f.kind);
    for (const [text, raw] of lines) {
      const d = withBlock(1, 2, { text, infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'], ...raw });
      expect(deviceIn(d, forbidden), text).toEqual([]);
      // Where devices are allowed the "You" of the cast is a character, as it always was.
      expect(deviceIn(d, scope).length, text).toBeGreaterThan(0);
    }
    expect(fixtureBlock(forbidden, { text: 'You can still read the contracts today.', infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] }).fictionalDevice).toBe(false);
    expect(fixtureBlock(scope, { text: 'You can still read the contracts today.', infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] }).fictionalDevice).toBe(true);
    // A composite is still a character there, and a line given to "You" is still refused.
    const composite = withBlock(1, 2, { text: 'Pieter and the buyers sign contracts for bulbs still in the ground.', infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] });
    expect(deviceIn(composite, forbidden)).toContain('FICTION_IN_DOCUMENTED');
    const spoken = withBlock(1, 3, { text: '"I will take two."', infoClass: 'FICTION', beatIds: ['1.3'], speakerId: 'pov', speechKind: 'INVENTED' });
    expect(found(spoken, forbidden).map((f) => f.kind)).toContain('FICTION_INVENTED_LINE');
  });

  it('forbidden: with nobody invented in the cast, real people, roles and groups may ask, tell, take and pay in the present tense (KI-994)', () => {
    const cast = new Map([...forbidden.cast].filter(([, c]) => !c.fictional));
    const person = [...cast.values()].find((c) => !c.fictional)!;
    const named = (id: string, name: string, kind: 'REAL_ROLE' | 'REAL_GROUP') => cast.set(id, castInfo({ ...person.member, id, name, kind }));
    named('R8', 'The policeman', 'REAL_ROLE');
    named('R9', 'The guards', 'REAL_GROUP');
    const you = [...forbidden.cast].filter(([, c]) => c.member.kind === 'POV_PROXY');
    expect(you).toHaveLength(1);
    const met = (text: string, sc: ScriptScope, raw: Partial<Parameters<typeof fixtureBlock>[1]> = {}) =>
      found(withBlock(1, 2, { text, infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'], ...raw }), sc).filter((f) => f.kind === 'FICTION_REAL_INTERACTION');
    const lines: [text: string, raw?: Partial<Parameters<typeof fixtureBlock>[1]>][] = [
      ['The policeman takes the car.'],
      ['The guards give him the keys.'],
      ['The guards hand over the car, and the policeman tells them to run.'],
      ['Testbroek tells the court everything.'],
      ['Testbroek asks for the money, and nobody pays.'],
      ['How did Testbroek sell the bulbs?', { infoClass: 'FRAMING', claimKeys: [] }],
      ['Did Testbroek pay?', { infoClass: 'UNCERTAIN' }],
    ];
    for (const [text, raw] of lines) {
      expect(met(text, { ...forbidden, cast }, raw), text).toEqual([]);
      // The "You" a plan may still cast is the person watching, not a character (KI-972): it changes nothing.
      expect(met(text, { ...forbidden, cast: new Map([...cast, ...you]) }, raw), text).toEqual([]);
    }
    // An invented companion in the cast is still never met by a real person.
    expect(met('The policeman tells Pieter to run.', { ...forbidden, cast: new Map([...cast, ...forbidden.cast]) })).toHaveLength(1);
  });

  it('forbidden: a device given a line, or an invented line in quotation marks, blocks approval', () => {
    const d = fixtureDraft(forbidden);
    const lines = found(d, forbidden).filter((f) => f.kind === 'FICTION_INVENTED_LINE');
    expect(lines.map((f) => f.ref)).toEqual([allBlocks(d).find((b) => b.speakerId === 'F1')!.key]);
    expect(SCRIPT_BLOCKING).toEqual(expect.arrayContaining(['FICTION_INVENTED_LINE', 'INVENTED_INTERIORITY']));
    const quoted = withBlock(1, 3, { text: 'Pieter mutters, "This will all end in tears."', infoClass: 'FICTION', beatIds: ['1.3'] });
    expect(found(quoted, forbidden).filter((f) => f.kind === 'FICTION_INVENTED_LINE').map((f) => f.detail)).toContain('Block 1.4: "This will all end in tears." is an invented line, but the channel uses no fiction devices: no invented dialogue');
    // The same line is fiction, labelled, where devices are allowed.
    expect(found(quoted).map((f) => f.kind)).not.toContain('FICTION_INVENTED_LINE');
  });

  it('forbidden: an invented thought or motive blocks, of a real person or a device, in either tense — unless hedged, admitted unknown, or on the record', () => {
    const at = (text: string, raw: Parameters<typeof fixtureBlock>[1] = { text, infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C004'] }) => found(withBlock(1, 2, { ...raw, text }), forbidden).map((f) => f.kind);
    expect(at('The buyers sign contracts while Testbroek fears the worst.')).toContain('INVENTED_INTERIORITY');
    expect(at('The buyers sign contracts while Testbroek fears the worst.')).not.toContain('REAL_INTERIORITY');
    expect(at('The buyers signed contracts, and Testbroek feared the worst.')).toContain('INVENTED_INTERIORITY');
    expect(at('Pieter wonders whether to bid.', { text: '', infoClass: 'FICTION', beatIds: ['1.3'] })).toContain('INVENTED_INTERIORITY');
    expect(at('Records suggest Testbroek feared the worst.')).not.toContain('INVENTED_INTERIORITY');
    expect(at("Nobody knows what Testbroek thought. We can't know whether Testbroek feared the worst.")).not.toContain('INVENTED_INTERIORITY');
    expect(at('Testbroek wrote that Testbroek feared the worst.')).not.toContain('INVENTED_INTERIORITY');
    // Speaking to the viewer is not inventing anyone's thoughts.
    expect(at('You might think the buyers were mad. They were not.')).not.toContain('INVENTED_INTERIORITY');
  });

  it('KI-996: a rank is no part of a name, and still says whose thought it is: "the judge" is Judge Proefman', () => {
    const cast = new Map([...forbidden.cast].filter(([, c]) => !c.fictional));
    const person = [...cast.values()].find((c) => c.member.kind === 'REAL_PERSON')!;
    const named = (name: string) => {
      const member = { ...person.member, id: 'R7', name, claimKeys: ['C008'] };
      return { ...forbidden, cast: new Map([...cast, ['R7', castInfo(member)]]) };
    };
    const at = (text: string, name: string) => found(withBlock(1, 2, { text, infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C001'] }), named(name)).map((f) => f.kind);
    const lies = [
      ['The judge believes none of it.', 'Judge Cornelis Proefman'],
      ['The detective hopes nobody asks.', 'Detective Inspector Cornelis Proefman'],
      ['The colonel fears the worst.', 'Colonel Proefman'],
      ['Proefman believes none of it.', 'Judge Cornelis Proefman'],
    ] as const;
    for (const [text, name] of lies) expect(at(text, name), text).toEqual(expect.arrayContaining(['INVENTED_INTERIORITY', 'PERSON_WITHOUT_EVIDENCE']));
    // A rank that is an everyday word as well: the officer, and never the size of a thing (KI-997).
    expect(at('The major feared the worst.', 'Major Proefman')).toEqual(expect.arrayContaining(['INVENTED_INTERIORITY', 'PERSON_WITHOUT_EVIDENCE']));
    expect(at('The major was gone by noon.', 'Major Proefman')).toContain('PERSON_WITHOUT_EVIDENCE');
    for (const thing of ['The major problem is the price.', 'The wheat had a major problem.', 'The major banks said no.']) expect(at(thing, 'Major Proefman'), thing).not.toContain('PERSON_WITHOUT_EVIDENCE');
    expect(at('The general public lost interest.', 'General Proefman')).not.toContain('PERSON_WITHOUT_EVIDENCE');
    // Nobody is called by "Miss" alone, and a person without the rank is not the judge.
    expect(at('They miss the last boat.', 'Miss Proefman')).not.toContain('PERSON_WITHOUT_EVIDENCE');
    expect(at('The judge believes none of it.', 'Cornelis Proefman')).not.toContain('INVENTED_INTERIORITY');
  });

  it('forbidden: the channel’s own ways of putting a thought on the record, or saying nobody knows it, do not block; a body’s state is not a thought', () => {
    const at = (text: string) => found(withBlock(1, 2, { text, infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C004'] }), forbidden).map((f) => f.kind);
    // A source as the subject of the sentence.
    expect(at('The records show Testbroek feared the worst.')).not.toContain('INVENTED_INTERIORITY');
    expect(at('A letter from that winter shows Testbroek feared the worst.')).not.toContain('INVENTED_INTERIORITY');
    expect(at('Testbroek feared the worst, the records say.')).not.toContain('INVENTED_INTERIORITY');
    // Saying the motive is not known.
    expect(at('Historians disagree about why Testbroek feared the worst.')).not.toContain('INVENTED_INTERIORITY');
    expect(at('The court papers don’t say why Testbroek feared the worst.')).not.toContain('INVENTED_INTERIORITY');
    // A body's state.
    expect(at('Testbroek felt ill and stayed home.')).not.toContain('INVENTED_INTERIORITY');
    expect(at('Testbroek felt the cold in the unheated hall.')).not.toContain('INVENTED_INTERIORITY');
  });

  it('forbidden: each sentence answers for itself, and "he" or "she" stands for the person the block named', () => {
    const blocked = (text: string) => found(withBlock(1, 2, { text, infoClass: 'DOCUMENTED', beatIds: ['1.2'], claimKeys: ['C004'] }), forbidden).filter((f) => f.kind === 'INVENTED_INTERIORITY');
    // The letter of one sentence does not put on the record what the next one invents.
    expect(blocked('Testbroek wrote to the council in May. That night Testbroek feared the worst.').map((f) => f.detail)).toEqual([
      'Block 1.3: "That night Testbroek feared the worst." gives someone a thought, feeling or motive no source records, and the channel invents none: say what the record shows, or that nobody knows',
    ]);
    expect(blocked('Testbroek sold his last bulbs in February. He feared the worst.')).toHaveLength(1);
    expect(blocked('Testbroek sold his last bulbs in February, and she feared the worst.')).toHaveLength(1);
    expect(blocked('Testbroek wrote to the council in May. In that letter he feared the worst.')).toHaveLength(0);
    // Nobody named in the block: the pronoun is not read as anyone.
    expect(blocked('He feared the worst.')).toHaveLength(0);
    // A feeling, not a body's state.
    expect(blocked('Testbroek felt the worst was coming.')).toHaveLength(1);
  });
});

describe("a story of an anthology episode stands on its own (the story-script lint)", () => {
  const story = { ...scope, episodeStory: true };
  const at = (text: string) => withBlock(2, 1, { text, infoClass: 'DOCUMENTED', beatIds: ['2.2'], claimKeys: ['C007'] });
  const found = (text: string, sc: ScriptScope = story) => checkScript(at(text), sc, { target }).filter((f) => f.kind === 'EPISODE_REFERENCE');

  it('is the pattern the design gives, word for word', () => {
    expect(EPISODE_REFERENCE_PATTERN.source).toBe(String.raw`\b(welcome back|next (story|up)|this episode|previous story|subscribe|like and)\b`);
    expect(EPISODE_REFERENCE_PATTERN.flags).toBe('i');
  });

  it.each([
    ['Welcome back. In April 1637 the courts sent the contracts back to the towns.', 'Welcome back'],
    ['Our next story begins where the courts sent the contracts back to the towns.', 'next story'],
    ['Next up: the courts sent the contracts back to the towns.', 'Next up'],
    ['In this episode the courts sent the contracts back to the towns.', 'this episode'],
    ['As in the previous story, the courts sent the contracts back to the towns.', 'previous story'],
    ['The courts sent the contracts back to the towns. Subscribe for more.', 'Subscribe'],
    ['The courts sent the contracts back to the towns, so like and share.', 'like and'],
  ])('blocks %j', (text, words) => {
    const f = found(text);
    expect(f).toHaveLength(1);
    expect(f[0]!.detail).toContain(`"${words}"`);
    expect(f[0]!.detail).toMatch(/stands on its own/);
    expect(episodeReference(text)).toBe(words);
  });

  it('is a blocking issue: the script report fails on it, under "the story, not the film about it"', () => {
    expect(SCRIPT_BLOCKING).toContain('EPISODE_REFERENCE');
    const d = at('Welcome back. In April 1637 the courts sent the contracts back to the towns.');
    const report = computeScriptReport({ findings: checkScript(d, story, { target }), timing: scriptTiming(allBlocks(d), target), content: { editor: null, factCheck: { verdict: 'Sound (test).', issues: [] } }, notes: [] });
    expect(report.passed).toBe(false);
    const check = report.checks.find((c) => c.id === 'meta_narration')!;
    expect(check.status).toBe('FAIL');
    expect(check.detail).toMatch(/Welcome back/);
  });

  it('passes a story that says nothing of its episode', () => {
    expect(found('In April 1637 the courts sent the contracts back to the towns.')).toEqual([]);
    // Whole words only: "liked and", "subscribed", "the next storey".
    expect(found('The towns liked and kept the ruling the courts sent back with the contracts.')).toEqual([]);
    expect(episodeReference('He unsubscribed from the next storey.')).toBeNull();
    const d = fixtureDraft(story);
    expect(checkScript(d, story, { target }).filter((f) => SCRIPT_BLOCKING.includes(f.kind))).toEqual([]);
  });

  it('is never raised for a single film or an episode\'s frame: the same words pass as before', () => {
    const text = 'Welcome back. In this episode the courts sent the contracts back to the towns. Subscribe.';
    expect(found(text, scope)).toEqual([]);
    expect(found(text, { ...scope, episodeStory: false })).toEqual([]);
    // And a film's findings are the same list with and without the flag unset.
    expect(checkScript(at(text), { ...scope, episodeStory: false }, { target })).toEqual(checkScript(at(text), scope, { target }));
  });
});
