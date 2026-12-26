import { ProviderError } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CARRIES_PREFIX, CARRIES_RETRY, DEFECT_PREFIX, NOT_ALONE_PREFIX, NOT_ALONE_RETRY, RECHECK_POSES_SAME, RECHECK_SHEET, RECHECK_TASK, RECHECK_VERSION, carryReason, recheckPrompt, recheckReasons, recheckSystemPrompt, toldReasons, type RecheckDrawing } from './qa.ts';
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
const clean = (drawing: string): RecheckDrawing => ({ drawing: drawing as RecheckDrawing['drawing'], otherThings: [], parts: TWO, drawingDefects: [], carries: [], seen: null });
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
    // 1.3 asks a base drawing what it holds (KI-701) and a pose nothing new: a pose checked under 1.2 owes nothing,
    // a base drawing checked under 1.2 owes 1.3, and either checked under 1.1 owes it.
    expect(RECHECK_POSES_SAME).toEqual(['animation-cast-recheck-1.2-2026-12-09']);
    expect(recheckOwed({ recheck: { version: RECHECK_POSES_SAME[0] } }, 'pose')).toBe(false);
    expect(recheckOwed({ recheck: { version: RECHECK_POSES_SAME[0] } }, 'character')).toBe(true);
    expect(recheckOwed({ recheck: { version: RECHECK_POSES_SAME[0] } })).toBe(true);
    expect(recheckOwed({ recheck: { version: RECHECK_POSES_SAME[0] }, lookDefects: [THIRD_HAND] }, 'pose')).toBe(true);
    expect(recheckOwed({ recheck: { version: 'animation-cast-recheck-1.1-2026-12-08' } }, 'pose')).toBe(true);
  });

  it('asks only what the new checks look for, each drawing by its letter, with the look judge’s claims', async () => {
    const { guide } = await library({ verdicts: [{}] });
    const system = recheckSystemPrompt(guide.content);
    expect(system).toContain('never judge its style, its clothes or its build');
    expect(system).toContain('- otherThings:');
    expect(system).toContain('trace each arm from its shoulder to its end');
    expect(system).toContain('a leg left white and unfinished');
    expect(system).toContain('- seen (only for a drawing given a CLAIM, else null)');
    // 1.3 (KI-701): a BASE drawing is asked what it holds or carries, a POSE never.
    expect(system).toContain('a BASE drawing (the person as first drawn, which every pose of them is drawn from) or a POSE');
    expect(system).toContain('- carries (only for a BASE drawing, else []): a BASE drawing holds and carries nothing');
    expect(system).toContain('What the person wears is not an entry');
    expect(system).toContain('[] for every POSE');
    expect(RECHECK_VERSION).toBe('animation-cast-recheck-1.3-2026-12-11');
    expect(recheckPrompt([{ label: 'A', kind: 'character', claims: [] }, { label: 'B', kind: 'pose', claims: [THIRD_HAND, 'two pupils in the left eye'] }])).toBe(
      ['Images: DRAWING A, DRAWING B, each one cut-out person shown on white.', 'BASE drawings: DRAWING A.', 'POSES: DRAWING B.', `CLAIM for DRAWING B: ${THIRD_HAND}; two pupils in the left eye`, 'Return one entry for each of A, B.'].join('\n'),
    );
    expect(recheckPrompt([{ label: 'A', kind: 'pose', claims: [] }, { label: 'B', kind: 'pose', claims: [] }])).toBe(
      ['Images: DRAWING A, DRAWING B, each one cut-out person shown on white.', 'POSES: DRAWING A, DRAWING B.', 'Return one entry for each of A, B.'].join('\n'),
    );
  });

  it('what a base drawing holds or carries fails it (KI-701); a pose may hold what its action needs', () => {
    const boxes = { ...clean('A'), carries: ['two boxes in the arms'] };
    expect(recheckReasons(boxes, [], 'character')).toEqual([`${CARRIES_PREFIX}two boxes in the arms`]);
    expect(recheckReasons(boxes, [], 'pose')).toEqual([]);
    expect(recheckReasons(boxes)).toEqual([]);
    // In the order the redraw is told them: a thing beside the person, the parts, the defects, what it carries, a claim.
    expect(recheckReasons({ ...boxes, otherThings: [HELICOPTER], seen: true }, [THIRD_HAND], 'character')).toEqual([
      `${NOT_ALONE_PREFIX}${HELICOPTER}`,
      `${CARRIES_PREFIX}two boxes in the arms`,
      `${DEFECT_PREFIX}${THIRD_HAND}`,
    ]);
    // Marked as found: the prefix kept, so the redraw is told CARRIES_RETRY and never the boxes.
    expect(recheckMarks([`${CARRIES_PREFIX}two boxes in the arms`, `${DEFECT_PREFIX}${THIRD_HAND}`])).toEqual([`${CARRIES_PREFIX}two boxes in the arms`, THIRD_HAND]);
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
    expect(calls[0]!.user).toBe('Images: DRAWING A, DRAWING B, DRAWING C, DRAWING D, each one cut-out person shown on white.\nBASE drawings: DRAWING A, DRAWING B, DRAWING C, DRAWING D.\nReturn one entry for each of A, B, C, D.');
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
        'BASE drawings: DRAWING A, DRAWING B.',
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

  it('a thing a base drawing holds or carries is told to its redraw as empty hands, never by name (KI-701); a pose is told as before', () => {
    const BOXES = `${CARRIES_PREFIX}two boxes in the arms`;
    expect(carryReason(BOXES)).toBe(true);
    // The asset QA's own words for it (QA 1.10: "carries two boxes"), and the look judge's.
    expect(carryReason(`${DEFECT_PREFIX}carries two boxes`)).toBe(true);
    expect(carryReason('holds a phone to the ear')).toBe(true);
    expect(carryReason(`${DEFECT_PREFIX}${THIRD_HAND}`)).toBe(false);
    expect(carryReason(`${NOT_ALONE_PREFIX}${HELICOPTER}`)).toBe(false);
    expect(toldReasons([BOXES, `${DEFECT_PREFIX}carries two boxes`, 'holds a phone to the ear'], 'character')).toEqual([CARRIES_RETRY]);
    // Whatever it is: a toy helicopter in the hand is told as empty hands, not as a thing beside the person.
    expect(toldReasons([`${CARRIES_PREFIX}a toy helicopter in the right hand`], 'character')).toEqual([CARRIES_RETRY]);
    expect(toldReasons([`${DEFECT_PREFIX}carries two boxes`, `${DEFECT_PREFIX}${THIRD_HAND}`], 'character')).toEqual([CARRIES_RETRY, `${DEFECT_PREFIX}${THIRD_HAND}`]);
    expect(toldReasons([`${DEFECT_PREFIX}carries two boxes`], 'pose')).toEqual([`${DEFECT_PREFIX}carries two boxes`]);
    expect(CARRIES_RETRY).not.toMatch(/box|phone|case/i);
  });

  it('a base drawing approved holding two boxes is asked what it carries and drawn again empty-handed, never told the boxes; its poses are retired (KI-701)', async () => {
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(crew(1));
    await t.lib.ensurePose(made.item.id, 'eyebrows-up', { description: SURPRISED });
    // Checked under 1.2: the base drawing owes 1.3's question, the pose nothing new.
    for (const rows of [t.memory.characters, t.memory.poses]) for (const row of rows.values()) row.qa = { ...(row.qa as Record<string, unknown>), recheck: { version: RECHECK_POSES_SAME[0], passed: true, reasons: [] } };
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), carries: ['two boxes in the arms'] }] }];
    const r = await t.lib.recheck([{ kind: 'character', key: 'crew-1' }, { kind: 'pose', key: 'crew-1/eyebrows-up' }]);
    expect(r.outcomes).toEqual([
      { kind: 'character', key: 'crew-1', status: 'failed', reasons: [`${CARRIES_PREFIX}two boxes in the arms`] },
      { kind: 'pose', key: 'crew-1/eyebrows-up', status: 'skipped', reasons: [] },
    ]);
    expect(rechecks(t.ai.seen)).toHaveLength(1);
    expect(rechecks(t.ai.seen)[0]!.user).toBe('Images: DRAWING A, each one cut-out person shown on white.\nBASE drawings: DRAWING A.\nReturn one entry for each of A.');
    expect(qaOf(t.memory.characters, 'crew-1').lookDefects).toEqual([`${CARRIES_PREFIX}two boxes in the arms`]);

    const painted = t.requests.length;
    const again = await t.lib.ensureCharacter(crew(1));
    expect(again).toMatchObject({ created: true, item: { id: made.item.id, status: 'APPROVED' } });
    const ask = t.requests[painted]!.prompt;
    expect(ask).toContain(`Fix: a drawing defect seen on screen: ${CARRIES_RETRY}`);
    expect(ask).not.toMatch(/box/i);
    expect(again.qa!.reviewNotes.join(' ')).not.toMatch(/box/i);
    expect([...t.memory.poses.values()].map((p) => p.status)).toEqual(['RETIRED']);
    expect(qaOf(t.memory.characters, 'crew-1').lookDefects).toBeUndefined();
    expect(qaOf(t.memory.characters, 'crew-1').recheck).toMatchObject({ version: RECHECK_VERSION, passed: true });
  });

  it('a base drawing marked only for what it carries keeps its picture when no redraw passes: nobody is lost for a thing in the hands, and it is not drawn again for it (KI-701)', async () => {
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(crew(1));
    await t.lib.ensurePose(made.item.id, 'eyebrows-up', { description: SURPRISED });
    unstamped(t.memory.characters, t.memory.poses);
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), carries: ['two boxes in the arms'] }] }];
    expect((await t.lib.recheck([{ kind: 'character', key: 'crew-1' }])).outcomes[0]!.status).toBe('failed');

    // Every redraw comes out holding them again.
    t.ai.verdicts = [{ drawingDefects: ['carries two boxes'] }];
    const painted = t.requests.length;
    const again = await t.lib.ensureCharacter(crew(1));
    expect(t.requests.length).toBeGreaterThan(painted + 1);
    // Each attempt told the hands are empty, never the boxes.
    for (const req of t.requests.slice(painted)) expect(req.prompt).not.toMatch(/box/i);
    expect(t.requests.at(-1)!.prompt).toContain('. This time: draw the person with both hands empty, holding and carrying nothing');
    expect(again).toMatchObject({ created: false, item: { id: made.item.id, status: 'APPROVED', baseAssetId: made.item.baseAssetId } });
    expect(again.qa!.status).toBe('REJECTED');
    // Kept as it was: still approved, its marks cleared and the failure noted; its pose stays.
    expect(rowOf(t.memory.characters, 'crew-1')).toMatchObject({ status: 'APPROVED', baseAssetId: made.item.baseAssetId });
    const qa = qaOf(t.memory.characters, 'crew-1');
    expect(qa.lookDefects).toBeUndefined();
    expect(qa.carryRedraw).toMatchObject({ version: RECHECK_VERSION, passed: false, marks: [`${CARRIES_PREFIX}two boxes in the arms`] });
    expect([...t.memory.poses.values()].map((p) => p.status)).toEqual(['APPROVED']);
    // Not drawn again, nor checked again, under this re-check.
    const n = t.requests.length;
    expect((await t.lib.ensureCharacter(crew(1))).created).toBe(false);
    expect(t.requests).toHaveLength(n);
    expect((await t.lib.recheck([{ kind: 'character', key: 'crew-1' }])).outcomes[0]!.status).toBe('skipped');
  });

  it('a base drawing marked only for a claim its caller keeps (the plan\'s man or woman, SEX-1, KI-842) keeps its picture when no redraw passes; with a defect too it is left out', async () => {
    const SHE = 'the person is a woman, but the drawing does not plainly show one';
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(crew(1));
    await t.lib.ensurePose(made.item.id, 'eyebrows-up', { description: SURPRISED });
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), seen: true }] }];
    expect((await t.lib.recheck([{ kind: 'character', key: 'crew-1' }], { claims: new Map([['crew-1', [SHE]]]) })).outcomes[0]!.status).toBe('failed');
    expect(qaOf(t.memory.characters, 'crew-1').lookDefects).toEqual([SHE]);
    // Every redraw fails its QA: the picture it had is kept, approved, its marks cleared, its pose kept.
    t.ai.verdicts = [{ drawingDefects: [THIRD_HAND] }];
    const painted = t.requests.length;
    const kept = await t.lib.ensureCharacter(crew(1), { keeps: [SHE] });
    expect(t.requests.length).toBeGreaterThan(painted);
    expect(kept).toMatchObject({ created: false, item: { id: made.item.id, status: 'APPROVED', baseAssetId: made.item.baseAssetId } });
    expect(rowOf(t.memory.characters, 'crew-1')).toMatchObject({ status: 'APPROVED', baseAssetId: made.item.baseAssetId });
    expect(qaOf(t.memory.characters, 'crew-1').lookDefects).toBeUndefined();
    expect(qaOf(t.memory.characters, 'crew-1').carryRedraw).toMatchObject({ passed: false, marks: [SHE] });
    expect([...t.memory.poses.values()].map((p) => p.status)).toEqual(['APPROVED']);

    // Not kept without the caller's word, nor with a drawing defect besides.
    const u = await library({ verdicts: [{}] });
    await u.lib.ensureCharacter(crew(1));
    await u.lib.ensureCharacter(crew(2));
    u.ai.rechecks = [{ drawings: [{ ...clean('A'), seen: true }, { ...clean('B'), seen: true, parts: { ...TWO, hands: 3 } }] }];
    const r = await u.lib.recheck([{ kind: 'character', key: 'crew-1' }, { kind: 'character', key: 'crew-2' }], { claims: new Map([['crew-1', [SHE]], ['crew-2', [SHE]]]) });
    expect(r.outcomes.map((o) => o.status)).toEqual(['failed', 'failed']);
    u.ai.verdicts = [{ drawingDefects: [THIRD_HAND] }];
    expect((await u.lib.ensureCharacter(crew(1))).item.status).toBe('REJECTED');
    expect((await u.lib.ensureCharacter(crew(2), { keeps: [SHE] })).item.status).toBe('REJECTED');
  });

  it('a base drawing marked for what it carries and for a drawing defect is left out when no redraw passes, as any defect (SW-049)', async () => {
    const t = await library({ verdicts: [{}] });
    await t.lib.ensureCharacter(crew(1));
    unstamped(t.memory.characters);
    t.ai.rechecks = [{ drawings: [{ ...clean('A'), carries: ['two boxes in the arms'], parts: { ...TWO, hands: 3 } }] }];
    expect((await t.lib.recheck([{ kind: 'character', key: 'crew-1' }])).outcomes[0]!.reasons).toEqual([`${DEFECT_PREFIX}3 hands (one person has two hands)`, `${CARRIES_PREFIX}two boxes in the arms`]);
    t.ai.verdicts = [{ drawingDefects: [THIRD_HAND] }];
    expect((await t.lib.ensureCharacter(crew(1))).item.status).toBe('REJECTED');
    expect(rowOf(t.memory.characters, 'crew-1').status).toBe('REJECTED');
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

    const silent = new ProviderError('fake-vision', 'overloaded', true);
    t.ai.rechecks = [silent];
    const down = await t.lib.recheck(people(2));
    expect(down.outcomes.map((o) => o.status)).toEqual(['unchecked', 'unchecked']);
    expect(stored()).toBe(before);
    // KI-969: that the service did not answer is said, as nothing seen; a refusal and an answer that matches no schema
    // are failures of the check itself.
    expect(down.noAnswer).toBe(silent);
    t.ai.rechecks = [new ProviderError('fake-vision', 'HTTP 400: refused', false, { status: 400 })];
    expect(await t.lib.recheck(people(2))).not.toHaveProperty('noAnswer');
    t.ai.rechecks = [new ProviderError('fake-vision', 'cast-recheck: output did not match the schema', true)];
    expect(await t.lib.recheck(people(2))).not.toHaveProperty('noAnswer');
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

  // KI-969: once the waiting is used up, each call left can still hang for as long as its client lets it.
  it('a service that is down is not asked about every sheet: two without an answer end it', async () => {
    const t = await library({ verdicts: [{}] });
    // Five sheets, three at a time: the second three are not asked about.
    const crews = people(4 * RECHECK_SHEET + 1);
    for (const n of crews.keys()) await t.lib.ensureCharacter(crew(n + 1));
    unstamped(t.memory.characters);
    t.ai.rechecks = [new ProviderError('fake-vision', 'overloaded', true)];
    const r = await t.lib.recheck(crews);
    expect(rechecks(t.ai.seen)).toHaveLength(3);
    expect(r.outcomes.map((o) => `${o.key} ${o.status}`)).toEqual(crews.map((c) => `${c.key} unchecked`));
    expect(r.noAnswer).toMatchObject({ provider: 'fake-vision' });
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
