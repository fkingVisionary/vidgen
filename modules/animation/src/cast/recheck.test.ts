import { ProviderError } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { DEFECT_PREFIX, NOT_ALONE_PREFIX, NOT_ALONE_RETRY, RECHECK_SHEET, RECHECK_TASK, RECHECK_VERSION, recheckPrompt, recheckReasons, recheckSystemPrompt, type RecheckDrawing } from './qa.ts';
import { recheckMarks, recheckOwed, type RecheckItem } from './service.ts';
import { library } from './testing.ts';

/**
 * Approved people are checked again before a render uses them (FIX-AT-SOURCE, SW-049). Story 1's third render reused
 * crew drawn with helicopters beside their heads and poses with a third hand: they were approved before the checks that
 * catch them existed (QA 1.9), and an approved picture was reused forever under the checks it was made with. Now each
 * approved person is checked once under the current re-check (four drawings a call: the person alone, the parts counted
 * arm by arm, the drawing defects). What fails is marked and drawn again before any scene uses it, the redraw told only
 * to draw the person alone; a picture painted and passed under QA 1.9 is stamped and never checked again.
 *
 * MOCK pictures and storage, a scripted vision model, an in-memory library (no database).
 */

const CREW = {
  key: 'crew-1',
  name: 'Crew 1',
  description: "one single crew, a man, in his thirties, medium height with broad shoulders, one of the police helicopter crews at Myttinge; Generic crew figures for Stockholm's two police helicopters, standing by their grounded aircraft. No individual is identified.",
  role: 'one of the crew of the grounded police helicopters',
  basis: 'GENERIC' as const,
  costume: 'a dark blue police flight suit',
  features: 'short brown hair',
};
const crew = (n: number) => ({ ...CREW, key: `crew-${n}`, name: `Crew ${n}` });
const SURPRISED = 'eyebrows up in surprise, both hands raised';
const HELICOPTER = 'a small blue helicopter beside the head';
const THIRD_HAND = 'a third hand on the hip';
const TWO = { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 };
const clean = (drawing: string): RecheckDrawing => ({ drawing: drawing as RecheckDrawing['drawing'], otherThings: [], parts: TWO, drawingDefects: [], seen: null });
const people = (n: number): RecheckItem[] => Array.from({ length: n }, (_, i) => ({ kind: 'character', key: `crew-${i + 1}` }));

type Rows = Map<string, Record<string, unknown>>;
/** Approved before the re-check existed: their QA records without its stamp. */
function unstamped(...tables: Rows[]): void {
  for (const rows of tables) {
    for (const row of rows.values()) {
      const { recheck: _gone, ...qa } = row.qa as Record<string, unknown>;
      row.qa = qa;
    }
  }
}
const rowOf = (rows: Rows, key: string, field = 'key') => [...rows.values()].find((r) => r[field] === key)!;
const qaOf = (rows: Rows, key: string, field = 'key') => rowOf(rows, key, field).qa as Record<string, unknown>;
const rechecks = <T extends { task: string }>(seen: T[]): T[] => seen.filter((s) => s.task === RECHECK_TASK);

describe('the re-check of an approved person (FIX-AT-SOURCE, SW-049)', () => {
  it('a drawing that fails names what was found: a thing besides the person, a part too many, a defect; a look judge’s claim only when the drawing shows it', () => {
    expect(recheckReasons(clean('A'))).toEqual([]);
    expect(recheckReasons({ ...clean('A'), otherThings: [HELICOPTER], parts: { ...TWO, hands: 3 }, drawingDefects: ['a leg left white and unfinished'] })).toEqual([
      `${NOT_ALONE_PREFIX}${HELICOPTER}`,
      `${DEFECT_PREFIX}3 hands (one person has two hands)`,
      `${DEFECT_PREFIX}a leg left white and unfinished`,
    ]);
    // A claim counts only where the drawing on its own plainly shows it.
    expect(recheckReasons({ ...clean('A'), seen: true }, [THIRD_HAND])).toEqual([`${DEFECT_PREFIX}${THIRD_HAND}`]);
    expect(recheckReasons({ ...clean('A'), seen: false }, [THIRD_HAND])).toEqual([]);
    expect(recheckReasons({ ...clean('A'), seen: null }, [THIRD_HAND])).toEqual([]);
    expect(recheckReasons({ ...clean('A'), seen: true }, [])).toEqual([]);
  });

  it('its marks are what the redraw is told: a defect in its own words, a thing besides the person kept as such; once each, at most eight', () => {
    expect(recheckMarks([`${NOT_ALONE_PREFIX}${HELICOPTER}`, `${DEFECT_PREFIX}${THIRD_HAND}`, `${DEFECT_PREFIX}${THIRD_HAND}`])).toEqual([`${NOT_ALONE_PREFIX}${HELICOPTER}`, THIRD_HAND]);
    expect(recheckMarks(Array.from({ length: 12 }, (_, i) => `${DEFECT_PREFIX}defect ${i}`))).toHaveLength(8);
  });

  it('owed: never checked under the current version, or marked since', () => {
    expect(recheckOwed({ status: 'APPROVED' })).toBe(true);
    expect(recheckOwed(null)).toBe(true);
    expect(recheckOwed({ recheck: { version: 'animation-cast-recheck-0.9' } })).toBe(true);
    expect(recheckOwed({ recheck: { version: RECHECK_VERSION } })).toBe(false);
    expect(recheckOwed({ recheck: { version: RECHECK_VERSION }, lookDefects: [THIRD_HAND] })).toBe(true);
  });

  it('asks only what the new checks look for, each drawing by its letter, with the look judge’s claims', async () => {
    const { guide } = await library({ verdicts: [{}] });
    const system = recheckSystemPrompt(guide.content);
    expect(system).toContain('never judge its style, its clothes or its build');
    expect(system).toContain('- otherThings:');
    expect(system).toContain('trace each arm from its shoulder to its end');
    expect(system).toContain('a leg left white and unfinished');
    expect(system).toContain('- seen (only for a drawing given a CLAIM, else null)');
    expect(RECHECK_VERSION).toBe('animation-cast-recheck-1.2-2026-12-09');
    expect(recheckPrompt([{ label: 'A', kind: 'character', claims: [] }, { label: 'B', kind: 'pose', claims: [THIRD_HAND, 'two pupils in the left eye'] }])).toBe(
      ['Images: DRAWING A, DRAWING B, each one cut-out person shown on white.', `CLAIM for DRAWING B: ${THIRD_HAND}; two pupils in the left eye`, 'Return one entry for each of A, B.'].join('\n'),
    );
  });

  it('a person painted and passed under the current QA is stamped and never checked again', async () => {
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(crew(1));
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.recheck).toMatchObject({ version: RECHECK_VERSION, passed: true, reasons: [] });
    const pose = await t.lib.ensurePose(made.item.id, 'eyebrows-up', { description: SURPRISED });
    expect(pose.qa!.recheck).toMatchObject({ version: RECHECK_VERSION, passed: true, reasons: [] });
    const r = await t.lib.recheck([{ kind: 'character', key: 'crew-1' }, { kind: 'pose', key: 'crew-1/eyebrows-up' }]);
    expect(r).toEqual({ outcomes: [{ kind: 'character', key: 'crew-1', status: 'skipped', reasons: [] }, { kind: 'pose', key: 'crew-1/eyebrows-up', status: 'skipped', reasons: [] }], costUsd: 0 });
    expect(rechecks(t.ai.seen)).toHaveLength(0);
  });

  it('people approved before it are checked once, four drawings a call, each its keyed sprite on white by its letter; what fails is marked, what passes is stamped', async () => {
    const t = await library({ verdicts: [{}] });
    for (let n = 1; n <= 5; n++) expect((await t.lib.ensureCharacter(crew(n))).item.status).toBe('APPROVED');
    unstamped(t.memory.characters);
    // Two sheets: crew 1-4 (crew 2 drawn with a helicopter by its head, crew 4 with a third hand), then crew 5.
    t.ai.rechecks = [(labels) => (labels.length === RECHECK_SHEET ? { drawings: [clean('A'), { ...clean('B'), otherThings: [HELICOPTER] }, clean('C'), { ...clean('D'), parts: { ...TWO, hands: 3 } }] } : { drawings: [clean('A')] })];
    const r = await t.lib.recheck(people(5));
    expect(r.outcomes).toEqual([
      { kind: 'character', key: 'crew-1', status: 'passed', reasons: [] },
      { kind: 'character', key: 'crew-2', status: 'failed', reasons: [`${NOT_ALONE_PREFIX}${HELICOPTER}`] },
      { kind: 'character', key: 'crew-3', status: 'passed', reasons: [] },
      { kind: 'character', key: 'crew-4', status: 'failed', reasons: [`${DEFECT_PREFIX}3 hands (one person has two hands)`] },
      { kind: 'character', key: 'crew-5', status: 'passed', reasons: [] },
    ]);
    expect(r.costUsd).toBeGreaterThan(0);
    expect(r.costUsd).toBeLessThan(0.05);

    const calls = rechecks(t.ai.seen).sort((a, b) => b.labels.length - a.labels.length);
    expect(calls.map((c) => c.labels)).toEqual([['DRAWING A', 'DRAWING B', 'DRAWING C', 'DRAWING D'], ['DRAWING A']]);
    expect(calls[0]!.user).toBe('Images: DRAWING A, DRAWING B, DRAWING C, DRAWING D, each one cut-out person shown on white.\nReturn one entry for each of A, B, C, D.');
    expect(calls[0]!.system).toBe(recheckSystemPrompt(t.guide.content));
    // Each drawing is the keyed sprite flattened on white: no transparency, a white corner.
    for (const img of calls[0]!.images) {
      const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
      expect(info.channels).toBe(3);
      expect([...data.subarray(0, 3)]).toEqual([255, 255, 255]);
    }
    expect(
      t.ledger
        .filter((l) => l.request.task === RECHECK_TASK)
        .map((l) => l.request.items)
        .sort((a, b) => (b as string[]).length - (a as string[]).length),
    ).toEqual([['character:crew-1', 'character:crew-2', 'character:crew-3', 'character:crew-4'], ['character:crew-5']]);

    // Stored: a passed one stamped; a failed one stamped and marked with what was found, still approved until the
    // next ask draws it again (or leaves it out).
    expect(qaOf(t.memory.characters, 'crew-1')).toMatchObject({ status: 'APPROVED', recheck: { version: RECHECK_VERSION, passed: true, reasons: [] } });
    expect(qaOf(t.memory.characters, 'crew-1').lookDefects).toBeUndefined();
    expect(qaOf(t.memory.characters, 'crew-2')).toMatchObject({ recheck: { version: RECHECK_VERSION, passed: false, reasons: [`${NOT_ALONE_PREFIX}${HELICOPTER}`] }, lookDefects: [`${NOT_ALONE_PREFIX}${HELICOPTER}`] });
    expect(qaOf(t.memory.characters, 'crew-4')).toMatchObject({ recheck: { passed: false }, lookDefects: ['3 hands (one person has two hands)'] });
    expect(rowOf(t.memory.characters, 'crew-2').status).toBe('APPROVED');

    // Checked once: the passed ones are not asked again; the marked ones are, their marks as claims.
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), seen: true }, { ...clean('B'), seen: true }] }];
    const again = await t.lib.recheck(people(5));
    expect(again.outcomes.map((o) => o.status)).toEqual(['skipped', 'failed', 'skipped', 'failed', 'skipped']);
    expect(rechecks(t.ai.seen).at(-1)!.user).toBe(
      [
        'Images: DRAWING A, DRAWING B, each one cut-out person shown on white.',
        `CLAIM for DRAWING A: ${NOT_ALONE_PREFIX}${HELICOPTER}`,
        'CLAIM for DRAWING B: 3 hands (one person has two hands)',
        'Return one entry for each of A, B.',
      ].join('\n'),
    );
  });

  it('a look judge’s claim is checked in the drawing alone: one it does not show is cleared, one it shows marks the drawing', async () => {
    const t = await library({ verdicts: [{}] });
    await t.lib.ensureCharacter(crew(1));
    await t.lib.ensureCharacter(crew(2));
    // Marked by the look judge from the screen, where other people and things stood around the figure.
    expect(await t.lib.markDefect({ kind: 'character', key: 'crew-1' }, ['a helicopter floats beside his face'])).toBe(true);
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), seen: false }] }];
    const cleared = await t.lib.recheck([{ kind: 'character', key: 'crew-1' }]);
    expect(cleared.outcomes).toEqual([{ kind: 'character', key: 'crew-1', status: 'passed', reasons: [] }]);
    expect(rechecks(t.ai.seen).at(-1)!.user).toContain('CLAIM for DRAWING A: a helicopter floats beside his face');
    expect(qaOf(t.memory.characters, 'crew-1').lookDefects).toBeUndefined();
    expect(qaOf(t.memory.characters, 'crew-1').recheck).toMatchObject({ version: RECHECK_VERSION, passed: true });

    // A claim given with the call is asked even of a person checked already; shown, it marks the drawing.
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), seen: true }] }];
    const marked = await t.lib.recheck([{ kind: 'character', key: 'crew-2' }], { claims: new Map([['crew-2', ['a third arm']]]) });
    expect(marked.outcomes).toEqual([{ kind: 'character', key: 'crew-2', status: 'failed', reasons: [`${DEFECT_PREFIX}a third arm`] }]);
    expect(qaOf(t.memory.characters, 'crew-2').lookDefects).toEqual(['a third arm']);
  });

  it('a pose that fails is drawn again by the next ask, told the defect; the new picture passes, is stamped and owes nothing', async () => {
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(crew(1));
    const pose = await t.lib.ensurePose(made.item.id, 'eyebrows-up', { description: SURPRISED });
    unstamped(t.memory.characters, t.memory.poses);
    t.ai.rechecks = [{ drawings: [clean('A'), { ...clean('B'), drawingDefects: [THIRD_HAND] }] }];
    const r = await t.lib.recheck([{ kind: 'character', key: 'crew-1' }, { kind: 'pose', key: 'crew-1/eyebrows-up' }]);
    expect(r.outcomes.map((o) => [o.key, o.status])).toEqual([
      ['crew-1', 'passed'],
      ['crew-1/eyebrows-up', 'failed'],
    ]);
    expect(qaOf(t.memory.poses, 'eyebrows-up', 'poseKey').lookDefects).toEqual([THIRD_HAND]);

    const painted = t.requests.length;
    const again = await t.lib.ensurePose(made.item.id, 'eyebrows-up', { description: SURPRISED });
    expect(again).toMatchObject({ created: true, item: { id: pose.item.id, status: 'APPROVED' } });
    expect(again.item.spriteAssetId).not.toBe(pose.item.spriteAssetId);
    expect(t.requests).toHaveLength(painted + 1);
    expect(t.requests.at(-1)!.prompt).toContain(`Fix: a drawing defect seen on screen: ${THIRD_HAND}`);
    expect(again.qa!.recheck).toMatchObject({ version: RECHECK_VERSION, passed: true });
    expect(qaOf(t.memory.poses, 'eyebrows-up', 'poseKey').lookDefects).toBeUndefined();
    expect((await t.lib.recheck([{ kind: 'pose', key: 'crew-1/eyebrows-up' }])).outcomes[0]!.status).toBe('skipped');
  });

  it('a character drawn with a helicopter is drawn again told only to draw the person alone, never the helicopter; its poses are retired', async () => {
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(crew(1));
    await t.lib.ensurePose(made.item.id, 'eyebrows-up', { description: SURPRISED });
    unstamped(t.memory.characters, t.memory.poses);
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), otherThings: [HELICOPTER] }] }];
    expect((await t.lib.recheck([{ kind: 'character', key: 'crew-1' }])).outcomes[0]!.status).toBe('failed');

    const painted = t.requests.length;
    const checks = t.ai.seen.length;
    const again = await t.lib.ensureCharacter(crew(1));
    expect(again).toMatchObject({ created: true, item: { id: made.item.id, status: 'APPROVED' } });
    const ask = t.requests[painted]!.prompt;
    expect(ask).toContain(`Fix: a drawing defect seen on screen: ${NOT_ALONE_RETRY}`);
    // The brief is the person alone: nothing in the words to draw a helicopter from, nor in the QA's brief.
    expect(ask).not.toMatch(/helicopter|aircraft/i);
    expect(t.ai.seen[checks]!.user).not.toMatch(/helicopter|aircraft/i);
    expect(again.qa!.reviewNotes.join(' ')).not.toMatch(/helicopter/i);
    // Its poses were drawn from the old base: retired, painted again from the new one when asked.
    expect([...t.memory.poses.values()].map((p) => p.status)).toEqual(['RETIRED']);
    expect(qaOf(t.memory.characters, 'crew-1').recheck).toMatchObject({ version: RECHECK_VERSION, passed: true });
  });

  it('no check that can be made, nothing stored: a MOCK AI, the ceiling, a failed call, a drawing the answer left out', async () => {
    let ceiling = false;
    const t = await library({ verdicts: [{}], budget: (slot) => !(ceiling && slot === 'ai') });
    for (let n = 1; n <= 2; n++) await t.lib.ensureCharacter(crew(n));
    unstamped(t.memory.characters);
    const stored = () => JSON.stringify([...t.memory.characters.values()].map((r) => r.qa));
    const before = stored();

    ceiling = true;
    expect((await t.lib.recheck(people(2))).outcomes.map((o) => o.status)).toEqual(['unchecked', 'unchecked']);
    expect(rechecks(t.ai.seen)).toHaveLength(0);
    ceiling = false;

    t.ai.rechecks = [new ProviderError('fake-vision', 'overloaded', true)];
    expect((await t.lib.recheck(people(2))).outcomes.map((o) => o.status)).toEqual(['unchecked', 'unchecked']);
    expect(stored()).toBe(before);

    // An answer without crew 1's drawing: crew 1 unchecked (and still owed), crew 2 stored as found.
    t.ai.rechecks = [{ drawings: [{ ...clean('B'), otherThings: [HELICOPTER] }] }];
    expect((await t.lib.recheck(people(2))).outcomes.map((o) => o.status)).toEqual(['unchecked', 'failed']);
    expect(qaOf(t.memory.characters, 'crew-1').recheck).toBeUndefined();
    expect(recheckOwed(qaOf(t.memory.characters, 'crew-1'))).toBe(true);

    const u = await library({ verdicts: [{}] });
    await u.lib.ensureCharacter(crew(1));
    unstamped(u.memory.characters);
    Object.assign(u.ai, { info: { ...u.ai.info, mock: true } });
    expect((await u.lib.recheck(people(1))).outcomes.map((o) => o.status)).toEqual(['unchecked']);
    expect(rechecks(u.ai.seen)).toHaveLength(0);
    expect(qaOf(u.memory.characters, 'crew-1').recheck).toBeUndefined();
  });

  it('skipped: a person not approved or not in the library, and every person where figures get no figure checks (History & Economics)', async () => {
    const t = await library({ verdicts: [{ singleFigure: false }] });
    expect((await t.lib.ensureCharacter(crew(1))).item.status).toBe('REJECTED');
    const r = await t.lib.recheck([{ kind: 'character', key: 'crew-1' }, { kind: 'character', key: 'nobody' }, { kind: 'pose', key: 'crew-1/eyebrows-up' }]);
    expect(r.outcomes.map((o) => o.status)).toEqual(['skipped', 'skipped', 'skipped']);

    const h = await library({ channel: 'history', verdicts: [{}] });
    const judge = await h.lib.ensureCharacter({ ...CREW, description: 'a Dutch merchant of 1636, stout, in a black doublet' });
    expect(judge.item.status).toBe('APPROVED');
    expect(judge.qa!.recheck).toBeUndefined();
    h.ai.rechecks = [{ drawings: [{ ...clean('A'), otherThings: [HELICOPTER] }] }];
    expect((await h.lib.recheck([{ kind: 'character', key: 'crew-1' }])).outcomes).toEqual([{ kind: 'character', key: 'crew-1', status: 'skipped', reasons: [] }]);
    expect(rechecks(h.ai.seen)).toHaveLength(0);
  });
});
