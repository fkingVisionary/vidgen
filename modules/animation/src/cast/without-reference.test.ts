import { randomUUID } from 'node:crypto';
import { sayWhatGuide } from '@docengine/channel';
import { CARTOON_STYLE_PACK, CAST_QA_MAX_REGENERATIONS, CAST_QA_RECORD_MAX_ATTEMPTS, ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide, type CastQaAttempt } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { EffectiveGuide } from '../channel/service.ts';
import type { CallProvider } from '../ledger.ts';
import { shotsOfPeople } from '../stage/lost-cast.ts';
import type { PlannedScene } from '../stage/plan.ts';
import { CLOTHES_FIRST, STICK_BUILD, characterPrompt } from './prompts.ts';
import { OFF_BRIEF_PREFIX, STYLE_MISMATCH_REASON } from './qa.ts';
import { CastLibrary, CastRejectedError, MANY_SHOTS, UNJUDGED_WITHOUT_REFERENCE, WITHOUT_STYLE_REFERENCE, furtherAttempt, promptStyleOf } from './service.ts';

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

const CHANNEL_ID = '0193f6a0-0000-7000-8000-000000000001';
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

/** Answers the asset QA from a queue of verdicts (the last repeats), recording what it was shown. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  seen: { user: string; labels: string[] }[] = [];
  constructor(public verdicts: Record<string, unknown>[]) {}
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const images = req.messages[0]?.images ?? [];
    this.seen.push({ user: String(req.messages[0]?.content ?? ''), labels: images.map((i) => i.label ?? '') });
    const v = this.verdicts.length > 1 ? this.verdicts.shift()! : this.verdicts[0]!;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...v }), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 6000 }, { unit: 'OUTPUT_TOKENS', quantity: 200 }] } };
  }
}

type Row = Record<string, unknown> & { id: string };

/** The library's rows in memory: only what the cast library reads and writes for characters and poses. */
function memoryDb() {
  const assets = new Map<string, Row>();
  const characters = new Map<string, Row>();
  const poses = new Map<string, Row>();
  const stamp = () => ({ createdAt: new Date(), updatedAt: new Date() });
  const find = (rows: Map<string, Row>, where: Record<string, unknown>): Row | null => {
    if (typeof where.id === 'string') return rows.get(where.id) ?? null;
    // A compound key ({ channelId_key: { channelId, key } }): every one of its fields matches.
    const by = Object.values(where)[0] as Record<string, unknown> | undefined;
    return by ? ([...rows.values()].find((r) => Object.entries(by).every(([k, v]) => r[k] === v)) ?? null) : null;
  };
  const table = (rows: Map<string, Row>, include?: (row: Row) => Row) => ({
    findUnique: async ({ where, include: inc }: { where: Record<string, unknown>; include?: unknown }) => {
      const row = find(rows, where);
      return row && inc && include ? include(row) : row;
    },
    findUniqueOrThrow: async ({ where }: { where: Record<string, unknown> }) => {
      const row = find(rows, where);
      if (!row) throw new Error('no such row');
      return row;
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: randomUUID(), ...stamp(), ...data } as Row;
      rows.set(row.id, row);
      return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = { ...rows.get(where.id)!, ...data, updatedAt: new Date() } as Row;
      rows.set(row.id, row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      let count = 0;
      for (const row of rows.values()) {
        if (!Object.entries(where).every(([k, v]) => row[k] === v)) continue;
        Object.assign(row, data);
        count++;
      }
      return { count };
    },
  });
  const db = {
    channel: { findUnique: async ({ where }: { where: { id?: string } }) => (where.id === CHANNEL_ID ? { id: CHANNEL_ID, slug: 'say-what' } : null) },
    mediaAsset: table(assets),
    castCharacter: table(characters, (row) => ({ ...row, baseOriginalAsset: assets.get(row.baseOriginalAssetId as string)! })),
    castPose: table(poses),
    providerCall: { updateMany: async () => ({ count: 0 }) },
  };
  return { db: db as unknown as Database, assets, characters, poses };
}

/** A simple figure on white, as an anchor is. */
async function anchorPicture(): Promise<Uint8Array> {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#fff"/><circle cx="128" cy="80" r="60" fill="#f4c" stroke="#000" stroke-width="4"/><rect x="118" y="140" width="20" height="90" fill="#69c" stroke="#000" stroke-width="4"/></svg>';
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

interface Ledger {
  slot: string;
  request: Record<string, unknown>;
}

/** One channel's library over the memory db: the channel's guide with its two anchors, the mock pictures, the scripted QA. */
async function library(o: { channel?: 'say-what' | 'history'; verdicts: Record<string, unknown>[]; budget?: (slot: 'image' | 'ai', n: number) => boolean; memory?: Awaited<ReturnType<typeof world>> }) {
  const w = o.memory ?? (await world(o.channel ?? 'say-what'));
  const ai = new ScriptedVision(o.verdicts);
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
  image.generate = (req) => {
    requests.push(req);
    return base.image.generate(req);
  };
  const providers: ProviderSet = { ...base, storage: w.storage, ai, image };
  const ledger: Ledger[] = [];
  const call = (async (slot, _operation, fn, opts) => {
    ledger.push({ slot, request: (opts?.request ?? {}) as Record<string, unknown> });
    return fn();
  }) as CallProvider;
  const asked = { image: 0, ai: 0 };
  const budget = async (slot: 'image' | 'ai') => (o.budget ? o.budget(slot, ++asked[slot]) : true);
  const lib = await CastLibrary.forChannel({ db: w.memory.db, providers, callProvider: call, budget, guide: w.guide, period: 'Stockholm, 2009' }, CHANNEL_ID);
  return { lib, ai, requests, ledger, asked, memory: w.memory, storage: w.storage, guide: w.guide };
}

async function world(channel: 'say-what' | 'history') {
  const memory = memoryDb();
  const storage = new MockStorageProvider();
  const ids = { character: randomUUID(), set: randomUUID() };
  for (const id of [ids.character, ids.set]) {
    const storageKey = `anchors/${id}.png`;
    await storage.put(storageKey, await anchorPicture(), { contentType: 'image/png' });
    await memory.db.mediaAsset.create({ data: { id, storageKey } as never });
  }
  const content = channel === 'say-what' ? ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide())) : historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  const guide: EffectiveGuide = { channelId: CHANNEL_ID, channelSlug: channel, guideId: randomUUID(), version: 3, content: { ...content, visualStyle: { ...content.visualStyle, anchors: ids, modernAnchors: { character: null, set: null } } } };
  return { memory, storage, guide };
}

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
    expect(without.prompt).not.toContain('rejected because');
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

  it('the redraw of an approved person (a marked defect) gets no attempt without the anchor: a failed redraw keeps the approved picture', async () => {
    const t = await library({ verdicts: [{}] });
    const made = await t.lib.ensureCharacter(JUDGE);
    expect(await t.lib.markDefect({ kind: 'character', key: JUDGE.key }, ['two pupils in the left eye'])).toBe(true);
    t.ai.verdicts = [OFF];
    const redrawn = await t.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS });
    expect(redrawn.created).toBe(false);
    expect(redrawn.item.status).toBe('APPROVED');
    expect(redrawn.item.seed).toBe(made.item.seed);
    expect(redrawn.qa!.attempts).toHaveLength(ROUND);
    expect(t.requests).toHaveLength(1 + ROUND);
    for (const r of t.requests) expect(r.referenceImages).toHaveLength(1);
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
    expect(t.requests[ROUND + 1]!.prompt).toContain('The previous attempt was rejected because: has text in it. Avoid that this time');
    expect(imageCalls(t.ledger)[ROUND + 1]).toMatchObject({ path: WITHOUT_STYLE_REFERENCE, beyondRound: `one attempt more for a person in ${MANY_SHOTS} shots` });
  });

  it('a round rejected for anything else: one more with the anchor, told why the last failed; a person in fewer shots gets none', async () => {
    const t = await library({ verdicts: [{ noText: false }, { noText: false }, { noText: false }, {}] });
    const made = await t.lib.ensureCharacter(JUDGE, { shots: MANY_SHOTS + 3 });
    expect(made.item.status).toBe('APPROVED');
    expect(made.qa!.attempts).toHaveLength(ROUND + 1);
    expect(made.qa!.attempts.some((a) => a.withoutStyleReference)).toBe(false);
    expect(t.requests[ROUND]!.referenceImages).toHaveLength(1);
    expect(t.requests[ROUND]!.prompt).toContain('The previous attempt was rejected because: has text in it');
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
