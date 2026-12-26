import { CARTOON_STYLE_PACK, CAST_QA_MAX_REGENERATIONS, CAST_QA_RECORD_MAX_ATTEMPTS, type CastQaAttempt } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import type { EffectiveGuide } from '../channel/service.ts';
import { shotsOfPeople } from '../stage/lost-cast.ts';
import type { PlannedScene } from '../stage/plan.ts';
import { CLOTHES_FIRST, STICK_BUILD, characterPrompt } from './prompts.ts';
import { OFF_BRIEF_PREFIX, STYLE_MISMATCH_REASON } from './qa.ts';
import { CastRejectedError, MANY_SHOTS, UNJUDGED_WITHOUT_REFERENCE, WITHOUT_STYLE_REFERENCE, furtherAttempt, promptStyleOf } from './service.ts';
import { library, type Ledger } from './testing.ts';

/**
 * A person the asset QA keeps rejecting for the style anchor's clothes (PILOT-FIX-5b). On Say What?, whose modern
 * figure anchor wears a light blue shirt and grey trousers, render 78caa7b7 lost a prosecutor and the appeal court's
 * people asked for in plain suits: every attempt drew the anchor's shirt and trousers, each told why the one before
 * failed. A person whose round the QA rejected as not the brief's person now gets one attempt painted without the
 * anchor as its reference (the look in words, its clothes first), judged by the same QA beside the anchor; a character
 * in many shots one attempt more; a person rejected before in the same words is painted on from its stored round.
 *
 * MOCK pictures and storage, a scripted vision model, an in-memory library (no database).
 */

const JUDGE = {
  key: 'appeal-judge',
  name: 'Appeal judge',
  description: 'a judge of the appeal court, a man in his sixties, stooped',
  role: 'hears the appeal',
  basis: 'GENERIC' as const,
  costume: 'a plain charcoal suit, a white shirt, a grey tie, black shoes',
  features: 'grey stubble, a lined face',
};
const SHIRT = 'a light blue short-sleeved shirt and grey trousers where the brief says a plain charcoal suit';
const OFF: Record<string, unknown> = { offBrief: [SHIRT] };


const anchoredAsk = (guide: EffectiveGuide) => characterPrompt(promptStyleOf(guide, true), JUDGE).prompt;
const imageCalls = (ledger: Ledger[]) => ledger.filter((l) => l.slot === 'image').map((l) => l.request);
const qaCalls = (ledger: Ledger[]) => ledger.filter((l) => l.slot === 'ai').map((l) => l.request);
const ROUND = 1 + CAST_QA_MAX_REGENERATIONS;

describe('a person the QA finds in the style anchor’s clothes gets one attempt without the anchor as its reference (Say What?)', () => {
  it('the round fails for the clothes; the next picture is painted without the anchor, its clothes said first, judged beside the anchor, and kept', async () => {
    const t = await library({ verdicts: [OFF, OFF, OFF, {}] });
    const made = await t.lib.ensureCharacter(JUDGE);
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.attempts.map((a) => [a.passed, a.withoutStyleReference ?? false])).toEqual([
      [false, false],
      [false, false],
      [false, false],
      [true, true],
    ]);
    expect(made.qa!.attempts[0]!.reasons).toEqual([`${OFF_BRIEF_PREFIX}${SHIRT}`]);

    // The round with the anchor as its reference, then one picture with none.
    expect(t.requests).toHaveLength(ROUND + 1);
    for (const r of t.requests.slice(0, ROUND)) expect(r.referenceImages).toHaveLength(1);
    const without = t.requests[ROUND]!;
    expect(without.referenceImages).toBeUndefined();
    expect(new Set(t.requests.map((r) => r.seed)).size).toBe(ROUND + 1);
    // Its look in words: the style pack and the figure's build; its clothes before anything else about the person.
    expect(without.prompt.startsWith(`${CARTOON_STYLE_PACK.promptFragment.trim().replace(/[.,;\s]+$/, '')}. ${CLOTHES_FIRST}: ${JUDGE.costume}; the person: ${JUDGE.description}; distinguishing features: ${JUDGE.features}.`)).toBe(true);
    expect(without.prompt).toContain(`The body is built like this: ${STICK_BUILD}`);
    expect(without.prompt).not.toContain('reference image');
    // Never told the round's reasons: they name the anchor's clothes, which the words must not repeat.
    expect(without.prompt).not.toMatch(/rejected because|This time/);
    expect(without.prompt).not.toContain('light blue');

    // The same QA, with the anchor shown.
    expect(t.ai.seen).toHaveLength(ROUND + 1);
    expect(t.ai.seen[ROUND]!.labels).toEqual(['STYLE ANCHOR', 'CANDIDATE', 'KEYED SPRITE', 'FACE CLOSE-UP', 'BODY CLOSE-UP']);
    expect(t.ai.seen[ROUND]!.user).toBe(t.ai.seen[0]!.user);

    // The ledger says how each picture and check was made.
    expect(imageCalls(t.ledger).map((r) => [r.path, r.referenceImages])).toEqual([
      ['with the style reference', 1],
      ['with the style reference', 1],
      ['with the style reference', 1],
      [WITHOUT_STYLE_REFERENCE, 0],
    ]);
    expect(imageCalls(t.ledger)[ROUND]).toMatchObject({ attempt: ROUND, beyondRound: "the QA found the pictures painted with the style reference not the brief's person" });
    expect(qaCalls(t.ledger).map((r) => r.path)).toEqual(['with the style reference', 'with the style reference', 'with the style reference', WITHOUT_STYLE_REFERENCE]);

    // The row keeps the picture painted without the anchor, and the words it was asked for in (KI-611 compares them).
    expect(made.item.seed).toBe(without.seed);
    expect(made.item.prompt).toBe(anchoredAsk(t.guide));
    expect((await t.lib.ensureCharacter(JUDGE)).created).toBe(false);
    expect(t.requests).toHaveLength(ROUND + 1);
  });

  it('a picture without the anchor that fails too leaves the person rejected, cleanly: the next request in the same words paints nothing', async () => {
    const t = await library({ verdicts: [OFF] });
    const made = await t.lib.ensureCharacter(JUDGE);
    expect(made.item.status).toBe('REJECTED');
    expect(made.qa!.status).toBe('REJECTED');
    expect(made.qa!.attempts).toHaveLength(ROUND + 1);
    expect(made.qa!.attempts.at(-1)).toMatchObject({ passed: false, withoutStyleReference: true, reasons: [`${OFF_BRIEF_PREFIX}${SHIRT}`] });
    expect(t.requests).toHaveLength(ROUND + 1);
    await expect(t.lib.ensureCharacter(JUDGE)).rejects.toBeInstanceOf(CastRejectedError);
    expect(t.requests).toHaveLength(ROUND + 1);
    expect(t.ai.seen).toHaveLength(ROUND + 1);
  });

  it('NS-3: a render asked for after the rejection gives the person one round more, in new pictures, once', async () => {
    const t = await library({ verdicts: [OFF] });
    const first = await t.lib.ensureCharacter(JUDGE);
    expect(first.item.status).toBe('REJECTED');
    const later = new Date(first.item.updatedAt.getTime() + 1);

    // The Retry of the render that rejected them (it was asked for before): nothing is painted.
    const retry = await library({ verdicts: [{}], memory: t, rejectedBefore: new Date(first.item.createdAt.getTime() - 60_000) });
    await expect(retry.lib.ensureCharacter(JUDGE)).rejects.toBeInstanceOf(CastRejectedError);
    expect(retry.requests).toHaveLength(0);

    // A later render whose budget refuses the picture: nothing is painted, and the round is still theirs.
    const broke = await library({ verdicts: [{}], budget: (slot) => slot === 'ai', memory: t, rejectedBefore: later });
    await expect(broke.lib.ensureCharacter(JUDGE)).rejects.toThrow("over the render's ceiling");

    // A later render: a whole round, no picture of the round before it, and the first is told what failed.
    const next = await library({ verdicts: [OFF], memory: t, rejectedBefore: later });
    const again = await next.lib.ensureCharacter(JUDGE);
    expect(again).toMatchObject({ created: true, item: { status: 'REJECTED' }, qa: { status: 'REJECTED', freshRound: true } });
    expect(next.requests).toHaveLength(ROUND + 1);
    const seeds = new Set(t.requests.map((r) => r.seed));
    expect(next.requests.filter((r) => seeds.has(r.seed))).toEqual([]);
    // As how the person is to be, in the words of the request, never the clothes that were wrong (KI-980).
    const who = `${JUDGE.description}; wearing exactly this and nothing else: ${JUDGE.costume}`;
    expect(next.requests[0]!.prompt).toContain(
      `This time: draw the person described: ${who}; with ${JUDGE.features}`,
    );
    expect(next.requests[0]!.prompt).not.toMatch(/rejected because|light blue/);

    // Failed again: they stay out, however often the story is rendered.
    const last = await library({ verdicts: [{}], memory: t, rejectedBefore: new Date(again.item.updatedAt.getTime() + 1) });
    await expect(last.lib.ensureCharacter(JUDGE)).rejects.toBeInstanceOf(CastRejectedError);
    expect(last.requests).toHaveLength(0);
  });

  it('NS-3: the round given again that passes puts the person in the render, and keeps them as any other', async () => {
    const t = await library({ verdicts: [OFF] });
    const first = await t.lib.ensureCharacter(JUDGE);
    const next = await library({ verdicts: [{}], memory: t, rejectedBefore: new Date(first.item.updatedAt.getTime() + 1) });
    const made = await next.lib.ensureCharacter(JUDGE);
    expect(made).toMatchObject({ created: true, item: { status: 'APPROVED' } });
    expect(next.requests).toHaveLength(1);
    expect((await next.lib.ensureCharacter(JUDGE)).created).toBe(false);
    expect(next.requests).toHaveLength(1);
  });

  it('a round rejected for anything but the brief (text, a second figure, a drawing defect) gets no attempt without the anchor', async () => {
    const t = await library({ verdicts: [{ noText: false }, { singleFigure: false }, { drawingDefects: ['a third arm'] }] });
    const made = await t.lib.ensureCharacter(JUDGE);
    expect(made.item.status).toBe('REJECTED');
    expect(made.qa!.attempts).toHaveLength(ROUND);
    expect(made.qa!.attempts.some((a) => a.withoutStyleReference)).toBe(false);
    expect(t.requests).toHaveLength(ROUND);
    for (const r of t.requests) expect(r.referenceImages).toHaveLength(1);
    await expect(t.lib.ensureCharacter(JUDGE)).rejects.toBeInstanceOf(CastRejectedError);
    expect(t.requests).toHaveLength(ROUND);
  });

  it('the drawing style must pass when no reference gave it: a picture without the anchor the QA finds in another style is rejected', async () => {
    const t = await library({ verdicts: [OFF, OFF, OFF, { matchesStyleAnchor: false }] });
    const made = await t.lib.ensureCharacter(JUDGE);
    expect(made.item.status).toBe('REJECTED');
    expect(made.qa!.attempts.at(-1)).toMatchObject({ passed: false, withoutStyleReference: true, reasons: [STYLE_MISMATCH_REASON] });
    // The same answer is advisory for a picture painted with the anchor, as it always was.
    const u = await library({ verdicts: [{ matchesStyleAnchor: false }] });
    expect((await u.lib.ensureCharacter(JUDGE)).item.status).toBe('APPROVED');
  });

  it('a picture without the anchor is never kept unjudged: when its QA cannot be made it fails, and nothing more is painted', async () => {
    // The budget lets the round and its checks through, then the picture without the anchor, and refuses its check.
    const t = await library({ verdicts: [OFF], budget: (slot, n) => slot === 'image' || n <= ROUND });
    const made = await t.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS });
    expect(made.item.status).toBe('REJECTED');
    expect(made.qa!.attempts).toHaveLength(ROUND + 1);
    expect(made.qa!.attempts.at(-1)).toMatchObject({ passed: false, vision: null, withoutStyleReference: true, reasons: [UNJUDGED_WITHOUT_REFERENCE] });
    expect(t.requests).toHaveLength(ROUND + 1);
  });

  it("the render's ceiling is kept: a refused picture without the anchor is not painted, and a later render with room paints it, once", async () => {
    const t = await library({ verdicts: [OFF], budget: (slot, n) => slot === 'ai' || n <= ROUND });
    const made = await t.lib.ensureCharacter(JUDGE);
    expect(made.item.status).toBe('REJECTED');
    expect(made.qa!.attempts).toHaveLength(ROUND);
    expect(made.qa!.attempts.some((a) => a.withoutStyleReference)).toBe(false);
    expect(t.requests).toHaveLength(ROUND);
    expect(t.asked.image).toBe(ROUND + 1);

    // A later render (the same words, the same guide version), whose budget refuses every picture: nothing is painted.
    const broke = await library({ verdicts: [{}], budget: (slot) => slot === 'ai', memory: t });
    await expect(broke.lib.ensureCharacter(JUDGE)).rejects.toThrow("over the render's ceiling");
    expect(broke.requests).toHaveLength(0);

    // One with room goes on from the stored round: the one attempt without the anchor, never the round again.
    const next = await library({ verdicts: [OFF], memory: t });
    const again = await next.lib.ensureCharacter(JUDGE);
    expect(next.requests).toHaveLength(1);
    expect(next.requests[0]!.referenceImages).toBeUndefined();
    expect(again.created).toBe(true);
    expect(again.item.status).toBe('REJECTED');
    expect(again.qa!.attempts).toHaveLength(ROUND + 1);
    expect(again.qa!.attempts.slice(0, ROUND)).toEqual(made.qa!.attempts);
    expect(imageCalls(next.ledger)).toEqual([expect.objectContaining({ attempt: ROUND, path: WITHOUT_STYLE_REFERENCE, referenceImages: 0 })]);

    // Rejected again: the next render in the same words paints nothing.
    const last = await library({ verdicts: [{}], memory: t });
    await expect(last.lib.ensureCharacter(JUDGE)).rejects.toBeInstanceOf(CastRejectedError);
    expect(last.requests).toHaveLength(0);
  });

  it('a person rejected before this attempt existed is painted on from its stored round, and kept when it passes', async () => {
    const t = await library({ verdicts: [OFF] });
    const stored = await t.lib.ensureCharacter(JUDGE);
    // As a row stored before this change: its round of attempts with the anchor, none without it.
    await t.memory.db.castCharacter.update({ where: { id: stored.item.id }, data: { qa: { ...stored.qa!, attempts: stored.qa!.attempts.slice(0, ROUND) } as never } });

    const next = await library({ verdicts: [{}], memory: t });
    const again = await next.lib.ensureCharacter(JUDGE);
    expect(next.requests).toHaveLength(1);
    expect(again.item.status).toBe('APPROVED');
    expect(again.qa!.attempts.map((a) => a.withoutStyleReference ?? false)).toEqual([false, false, false, true]);
    expect(again.item.prompt).toBe(anchoredAsk(t.guide));
  });

  it('the redraw of an approved person whose picture failed a check gets the attempts beyond its round; when none passes it is REJECTED, never used again (FIX-AT-SOURCE, SW-049)', async () => {
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(JUDGE);
    expect(await t.lib.markDefect({ kind: 'character', key: JUDGE.key }, ['two pupils in the left eye'])).toBe(true);
    t.ai.verdicts = [OFF];
    const redrawn = await t.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS });
    expect(redrawn.created).toBe(true);
    expect(redrawn.item).toMatchObject({ id: made.item.id, status: 'REJECTED' });
    expect(redrawn.item.seed).not.toBe(made.item.seed);
    // The round with the anchor, one attempt without it (the brief's clothes), one more for a person in many shots.
    expect(redrawn.qa!.attempts.map((a) => a.withoutStyleReference ?? false)).toEqual([false, false, false, true, true]);
    expect(t.requests).toHaveLength(1 + ROUND + 2);
    expect(t.requests.slice(1, 1 + ROUND).map((r) => r.referenceImages?.length ?? 0)).toEqual([1, 1, 1]);
    expect(t.requests.slice(1 + ROUND).map((r) => r.referenceImages?.length ?? 0)).toEqual([0, 0]);
    // A redraw that passes one of those attempts replaces the picture, approved.
    const u = await library({ verdicts: [{}] });
    const again = await u.lib.ensureCharacter(JUDGE);
    expect(await u.lib.markDefect({ kind: 'character', key: JUDGE.key }, ['a third hand on the hip'])).toBe(true);
    u.ai.verdicts = [OFF, OFF, OFF, {}];
    const fixed = await u.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS });
    expect(fixed).toMatchObject({ created: true, item: { id: again.item.id, status: 'APPROVED' } });
    expect(fixed.qa!.attempts.map((a) => a.passed)).toEqual([false, false, false, true]);
  });

  it('a pose drawn in the anchor’s clothes gets one attempt from its base drawing alone, judged beside the anchor and the base', async () => {
    const t = await library({ verdicts: [{}] });
    const judge = await t.lib.ensureCharacter(JUDGE);
    expect(judge.item.status).toBe('APPROVED');
    t.ai.verdicts = [OFF, OFF, OFF, {}];
    const pose = await t.lib.ensurePose(judge.item.id, 'banging-gavel', { description: 'banging a gavel on the bench' });
    expect(pose.item.status).toBe('APPROVED');
    expect(pose.qa!.attempts.map((a) => a.withoutStyleReference ?? false)).toEqual([false, false, false, true]);
    const painted = t.requests.slice(1);
    for (const r of painted.slice(0, ROUND)) expect(r.referenceImages).toHaveLength(2);
    // The base drawing alone: the anchor (the second reference) is left out, and so are the words about it.
    expect(painted[ROUND]!.referenceImages).toHaveLength(1);
    expect(Buffer.from(painted[ROUND]!.referenceImages![0]! as Uint8Array).equals(Buffer.from(painted[0]!.referenceImages![0]! as Uint8Array))).toBe(true);
    expect(painted[0]!.prompt).toContain('the second reference image shows ONLY the drawing style');
    expect(painted[ROUND]!.prompt).not.toContain('second reference image');
    expect(painted[ROUND]!.prompt.startsWith('the same character as the first reference image')).toBe(true);
    expect(t.ai.seen.at(-1)!.labels).toEqual(['STYLE ANCHOR', 'BASE DRAWING', 'CANDIDATE', 'KEYED SPRITE', 'FACE CLOSE-UP', 'BODY CLOSE-UP']);
  });
});

describe('a character in many shots gets one attempt more (Say What?)', () => {
  it('after the attempt without the anchor: one more without it, told why that one failed', async () => {
    const t = await library({ verdicts: [OFF, OFF, OFF, { noText: false }, {}] });
    const made = await t.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS });
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.attempts.map((a) => a.withoutStyleReference ?? false)).toEqual([false, false, false, true, true]);
    expect(t.requests).toHaveLength(ROUND + 2);
    expect(t.requests[ROUND + 1]!.referenceImages).toBeUndefined();
    expect(t.requests[ROUND + 1]!.prompt).toContain('. This time: draw everything the person wears or holds with a plain, blank surface');
    expect(imageCalls(t.ledger)[ROUND + 1]).toMatchObject({ path: WITHOUT_STYLE_REFERENCE, beyondRound: `one attempt more for a person in ${MANY_SHOTS} shots` });
  });

  it('a round rejected for anything else: one more with the anchor, told why the last failed; a person in fewer shots gets none', async () => {
    const t = await library({ verdicts: [{ noText: false }, { noText: false }, { noText: false }, {}] });
    const made = await t.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS + 3 });
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.attempts).toHaveLength(ROUND + 1);
    expect(made.qa!.attempts.some((a) => a.withoutStyleReference)).toBe(false);
    expect(t.requests[ROUND]!.referenceImages).toHaveLength(1);
    expect(t.requests[ROUND]!.prompt).toContain('. This time: draw everything the person wears or holds with a plain, blank surface');
    expect(imageCalls(t.ledger)[ROUND]).toMatchObject({ path: 'with the style reference', beyondRound: `one attempt more for a person in ${MANY_SHOTS + 3} shots` });

    const u = await library({ verdicts: [{ noText: false }, { noText: false }, { noText: false }, {}] });
    expect((await u.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS - 1 })).item.status).toBe('REJECTED');
    expect(u.requests).toHaveLength(ROUND);
  });

  it('a stored rejection of a character now in many shots is painted on once, then never again in the same words', async () => {
    const t = await library({ verdicts: [{ singleFigure: false }] });
    expect((await t.lib.ensureCharacter(JUDGE, { shots: 2 })).item.status).toBe('REJECTED');
    await expect(t.lib.ensureCharacter(JUDGE, { shots: 2 })).rejects.toBeInstanceOf(CastRejectedError);
    const next = await library({ verdicts: [{ singleFigure: false }], memory: t });
    const again = await next.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS });
    expect(again.item.status).toBe('REJECTED');
    expect(next.requests).toHaveLength(1);
    expect(next.requests[0]!.referenceImages).toHaveLength(1);
    await expect(next.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS })).rejects.toBeInstanceOf(CastRejectedError);
    expect(next.requests).toHaveLength(1);
  });
});

describe('History & Economics is drawn as it always was', () => {
  it('a character rejected in its whole round gets nothing further, whatever its shots, and its ledger has no path', async () => {
    const t = await library({ channel: 'history', verdicts: [{ noText: false }] });
    const made = await t.lib.ensureCharacter(JUDGE, { shots: 40 });
    expect(made.item.status).toBe('REJECTED');
    expect(made.qa!.attempts).toHaveLength(ROUND);
    expect(t.requests).toHaveLength(ROUND);
    for (const r of [...imageCalls(t.ledger), ...qaCalls(t.ledger)]) {
      expect(r).not.toHaveProperty('path');
      expect(r).not.toHaveProperty('beyondRound');
    }
    await expect(t.lib.ensureCharacter(JUDGE, { shots: 40 })).rejects.toBeInstanceOf(CastRejectedError);
    expect(t.requests).toHaveLength(ROUND);
  });
});

describe('furtherAttempt', () => {
  const a = (reasons: string[], o: { passed?: boolean; without?: boolean } = {}): CastQaAttempt => ({ seed: 1, passed: o.passed ?? false, vision: null, keyout: null, reasons, ...(o.without ? { withoutStyleReference: true } : {}) });
  const off = a([`${OFF_BRIEF_PREFIX}${SHIRT}`]);
  const text = a(['has text in it']);
  const without = a(['has text in it'], { without: true });

  it('allows one attempt without the anchor after a round with a picture off its brief, for a character or a pose', () => {
    expect(furtherAttempt([text, text, off], { kind: 'character' })).toBe(WITHOUT_STYLE_REFERENCE);
    expect(furtherAttempt([off, text, text], { kind: 'pose' })).toBe(WITHOUT_STYLE_REFERENCE);
    expect(furtherAttempt([off, off, off, without], { kind: 'character' })).toBeNull();
    expect(furtherAttempt([off, off, off, without], { kind: 'pose' })).toBeNull();
  });

  it('allows a character in many shots one attempt more, made as its last was', () => {
    expect(furtherAttempt([text, text, text], { kind: 'character', shots: MANY_SHOTS })).toBe('with the style reference');
    expect(furtherAttempt([text, text, text], { kind: 'character', shots: MANY_SHOTS - 1 })).toBeNull();
    expect(furtherAttempt([text, text, text], { kind: 'pose', shots: MANY_SHOTS })).toBeNull();
    expect(furtherAttempt([off, off, off, without], { kind: 'character', shots: MANY_SHOTS })).toBe(WITHOUT_STYLE_REFERENCE);
    expect(furtherAttempt([off, off, off, without, without], { kind: 'character', shots: MANY_SHOTS })).toBeNull();
    // The extra attempt with the anchor found the picture off its brief: the attempt without it still follows, and then nothing.
    expect(furtherAttempt([text, text, text, off], { kind: 'character', shots: MANY_SHOTS })).toBe(WITHOUT_STYLE_REFERENCE);
    expect(furtherAttempt([text, text, text, off, without], { kind: 'character', shots: MANY_SHOTS })).toBeNull();
  });

  it('allows nothing after a pass, for a prop or a set, before the round is done (the budget stopped it), or in a full record', () => {
    expect(furtherAttempt([off, off, a([], { passed: true })], { kind: 'character' })).toBeNull();
    expect(furtherAttempt([off, off, off], { kind: 'prop' })).toBeNull();
    expect(furtherAttempt([off, off, off], { kind: 'set' })).toBeNull();
    expect(furtherAttempt([off, off], { kind: 'character', shots: MANY_SHOTS })).toBeNull();
    expect(furtherAttempt([], { kind: 'character' })).toBeNull();
    expect(furtherAttempt(Array.from({ length: CAST_QA_RECORD_MAX_ATTEMPTS }, () => text), { kind: 'character', shots: 99 })).toBeNull();
  });
});

describe('shotsOfPeople', () => {
  it("counts each shot a person's base or any of its poses is asked for in, its simple staging included, once", () => {
    const need = (kind: 'character' | 'pose' | 'set', key: string) =>
      kind === 'pose' ? { kind, key, character: key.split('/')[0]!, pose: key.split('/')[1]!, description: null } : kind === 'set' ? { kind, key, spec: { key, name: key, description: key } } : { kind, key, spec: { ...JUDGE, key } };
    const scene = (id: string, needs: ReturnType<typeof need>[], fallback: ReturnType<typeof need>[] = [], shotKey: string | null = id) => ({ id, shotKey, needs, fallback: fallback.length ? { params: {}, needs: fallback } : null }) as unknown as PlannedScene;
    const shots = shotsOfPeople([
      scene('SH001', [need('character', 'judge'), need('pose', 'judge/sitting'), need('set', 'court')]),
      scene('SH002', [need('pose', 'judge/banging'), need('pose', 'clerk/writing')]),
      scene('SH002b', [need('pose', 'judge/sitting')], [], 'SH002'),
      scene('SH003', [], [need('character', 'judge'), need('character', 'usher')]),
      scene('title', [], [], null),
    ]);
    expect(Object.fromEntries([...shots].map(([k, v]) => [k, [...v]]))).toEqual({ judge: ['SH001', 'SH002', 'SH003'], clerk: ['SH002'], usher: ['SH003'] });
  });
});
