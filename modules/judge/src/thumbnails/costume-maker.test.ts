import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SAY_WHAT_COSTUME_FILES, brandRole, sayWhatBrandFile } from '@docengine/channel';
import type { CallProvider } from '@docengine/animation';
import type { CallMeta, ImageRequest, ImageResult, ObjectGenerationRequest, ProviderInfo } from '@docengine/providers';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { costumeDesigners } from './costume-service.ts';
import {
  COSTUME_BAR,
  COSTUME_DRAW_TASK,
  COSTUME_JUDGE_TASK,
  EPISODE_COSTUME_CAP_USD,
  PREVIEW_COSTUME_CAP_USD,
  clearsBar,
  costumeDrawSystemPrompt,
  costumePlan,
  costumePrices,
  designCostume,
  type CostumeBrief,
  type CostumeDesignDeps,
  type CostumeJudgeOutput,
} from './costume-maker.ts';
import { KEY_COLOUR, PAINT_SIZE } from './costume-paint.ts';
import { figureSvg, rasterFigure } from './figure.ts';

/**
 * COSTUME-2: every episode's own costume, designed to a bar. Every answer here is MOCK: a scripted stand-in for the
 * drawing model, the Judge and the image edit (hand-written SVG and the hand-made pieces in place of a model's work).
 * Nothing is called and nothing is paid.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`, 'utf8');
const heads = { shocked: read(sayWhatBrandFile(brandRole.mascotHead('shocked')).path), neutral: read(sayWhatBrandFile(brandRole.mascotHead('neutral')).path) };
const handMade = (c: string) => read(SAY_WHAT_COSTUME_FILES.find((f) => f.role === brandRole.costume(c))!.path);
const examples = ['detective-fedora', 'captain-cap'].map((key) => ({ key, name: key, svg: handMade(key) }));
const brief: CostumeBrief = { name: "a 1920s air-mail pilot's leather helmet", setting: 'the US air mail, 1920s', theme: 'The pilots who flew the mail at night', key: 'gen-1920s-air-mail-pilots-leather-helmet' };

/** MOCK: a hand-made piece's body as a drawing model's answer (it passes the checks). */
const drawing = (c: string) => ({ antennae: /data-antennae="under"/.test(handMade(c)) ? 'under' : 'over', svg: handMade(c), notes: `MOCK: the hand-made ${c} standing in for a drawing` });
/** MOCK: a drawing that fails the checks (words on it). */
const badDrawing = { antennae: 'over', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1400" data-antennae="over"><g id="costume"><text x="500" y="200">MAIL</text></g></svg>', notes: 'MOCK: refused' };
const scores = (n: number) => ({ onModel: n, readsAtPhoneSize: n, fitsTheme: n, craft: n, faceClear: n });
const verdicts = (labels: string[], score: (l: string) => number, notes: string[] = ['MOCK: make the goggles bigger']): CostumeJudgeOutput => ({ candidates: labels.map((label) => ({ label, scores: scores(score(label)), clean: true, notes })) });

const RATES = [
  { provider: 'scripted', model: 'draw-model', unit: 'INPUT_TOKENS' as const, usdPerUnit: 3e-6, source: 'test' },
  { provider: 'scripted', model: 'draw-model', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: 15e-6, source: 'test' },
];

/** MOCK: a scripted AI: each task answers from its own queue, in order; every request is kept. */
function scriptedAi(script: Record<string, unknown[]>, opts: { mock?: boolean } = {}) {
  const asked: ObjectGenerationRequest<unknown>[] = [];
  const info: ProviderInfo = { kind: 'AI', name: opts.mock === false ? 'scripted' : 'mock', mock: opts.mock !== false, rates: RATES };
  return {
    asked,
    ai: {
      info,
      async generateObject<T>(req: ObjectGenerationRequest<T>) {
        asked.push(req as ObjectGenerationRequest<unknown>);
        const next = script[req.task]?.shift();
        if (next === undefined) throw new Error(`MOCK: no scripted answer for ${req.task}`);
        if (next instanceof Error) throw next;
        const meta: CallMeta = { provider: info.name, model: req.model ?? 'draw-model', mock: info.mock, usage: [{ unit: 'INPUT_TOKENS', quantity: 1000 }, { unit: 'OUTPUT_TOKENS', quantity: 500 }] };
        return { object: req.schema.parse(next), meta };
      },
    },
  };
}

/** A ledger that records nothing: each call gets an id. */
function ledger() {
  const calls: { slot: string; op: string; request: unknown }[] = [];
  const call = (async (slot: string, op: string, fn: () => Promise<unknown>, opts: { request?: unknown; onRecorded?: (id: string) => void } = {}) => {
    calls.push({ slot, op, request: opts.request });
    opts.onRecorded?.(`call-${calls.length}`);
    return fn();
  }) as unknown as CallProvider;
  return { calls, call };
}

/** MOCK: an image edit that puts a hand-made piece on the head it was sent (or moves him, when `drift`). */
function scriptedImage(piece: string, opts: { drift?: boolean; priced?: boolean } = {}) {
  const sent: ImageRequest[] = [];
  return {
    sent,
    image: {
      info: { kind: 'IMAGE' as const, name: 'mock', mock: true, rates: [] },
      defaults: { model: 'edit-model' },
      estimateCostUsd: () => ({ usd: opts.priced === false ? null : 0.002, source: 'test' }),
      async generate(req: ImageRequest): Promise<ImageResult> {
        sent.push(req);
        const worn = await rasterFigure(figureSvg({ base: heads.shocked, costume: handMade(piece) }), PAINT_SIZE / 600);
        let img = sharp(worn.png).flatten({ background: KEY_COLOUR.hex });
        // He drifted: 8 px to the right.
        if (opts.drift) img = sharp(await sharp(await img.png().toBuffer()).extend({ left: 8, background: KEY_COLOUR.hex }).png().toBuffer()).extract({ left: 0, top: 0, width: PAINT_SIZE, height: PAINT_SIZE });
        const bytes = new Uint8Array(await img.png().toBuffer());
        return { bytes, mimeType: 'image/png', width: PAINT_SIZE, height: PAINT_SIZE, seed: req.seed, costUsd: null, notes: [], meta: { provider: 'mock', mock: true, usage: [{ unit: 'IMAGES', quantity: 1 }] } };
      },
    },
  };
}

const deps = (ai: CostumeDesignDeps['ai'], call: CallProvider, image: CostumeDesignDeps['image'] = null, models: CostumeDesignDeps['models'] = {}): CostumeDesignDeps => ({ ai, image, call, models, examples, heads });

describe('the costume designer (COSTUME-2, MOCK answers only)', () => {
  it('draws three candidates, has them judged at once, improves the best with its notes, and picks the best above the bar', async () => {
    const { ai, asked } = scriptedAi({
      [COSTUME_DRAW_TASK]: [drawing('captain-cap'), drawing('detective-fedora'), drawing('miner-helmet'), drawing('detective-fedora')],
      [COSTUME_JUDGE_TASK]: [verdicts(['A', 'B', 'C'], (l) => ({ A: 6, B: 8, C: 5 })[l]!), verdicts(['D'], () => 9, [])],
    });
    const { call, calls } = ledger();
    const r = await designCostume(deps(ai, call), brief, { designers: ['drawn'], capUsd: EPISODE_COSTUME_CAP_USD });
    expect(r.status).toBe('made');
    expect(r.candidates.map((c) => [c.label, c.round, c.score])).toEqual([['A', 'first', 6], ['B', 'first', 8], ['C', 'first', 5], ['D', 'improved', 9]]);
    expect(r.winner?.label).toBe('D');
    // One Judge call saw the three sheets; the improvement carried the best's drawing and the Judge's notes.
    const judged = asked.filter((q) => q.task === COSTUME_JUDGE_TASK);
    expect(judged[0]!.messages[0]!.images?.map((i) => i.label)).toEqual(['A', 'B', 'C']);
    const improve = asked.filter((q) => q.task === COSTUME_DRAW_TASK)[3]!.messages[0]!.content;
    expect(improve).toContain('MOCK: make the goggles bigger');
    expect(improve).toContain('fedora-band-glint');
    expect(calls.map((c) => c.op)).toEqual(['generateObject', 'generateObject', 'generateObject', 'generateObject', 'generateObject', 'generateObject']);
    expect(r.providerCallIds).toHaveLength(6);
    expect(r.mock).toBe(true);
  });

  it('never shows a costume below the bar: none clears it, so there is no design (the caller wears the library piece)', async () => {
    const { ai } = scriptedAi({
      [COSTUME_DRAW_TASK]: [drawing('captain-cap'), drawing('detective-fedora'), drawing('miner-helmet'), drawing('detective-fedora')],
      [COSTUME_JUDGE_TASK]: [verdicts(['A', 'B', 'C'], () => 7), verdicts(['D'], () => 7)],
    });
    const r = await designCostume(deps(ai, ledger().call), brief, { designers: ['drawn'], capUsd: EPISODE_COSTUME_CAP_USD });
    expect(r.status).toBe('none');
    expect(r.winner).toBeNull();
    expect(r.reason).toMatch(/No candidate cleared the bar .* scored 7\.0/);
    // The bar: every score at least 6 and a mean of 7.5; a 9 with one 5 fails, an unclean 10 fails.
    expect(clearsBar({ label: 'A', scores: { ...scores(9), faceClear: 5 }, clean: true, notes: [] })).toBe(false);
    expect(clearsBar({ label: 'A', scores: scores(10), clean: false, notes: [] })).toBe(false);
    expect(clearsBar({ label: 'A', scores: { ...scores(8), craft: 6 }, clean: true, notes: [] })).toBe(true);
    expect(COSTUME_BAR).toEqual({ min: 6, mean: 7.5 });
  });

  it('refuses a drawing the checks refuse (it is never judged), and judges the rest', async () => {
    const { ai, asked } = scriptedAi({
      [COSTUME_DRAW_TASK]: [badDrawing, drawing('detective-fedora'), badDrawing],
      [COSTUME_JUDGE_TASK]: [verdicts(['B'], () => 8, [])],
    });
    const r = await designCostume(deps(ai, ledger().call), brief, { designers: ['drawn'], capUsd: EPISODE_COSTUME_CAP_USD });
    expect(r.status).toBe('made');
    expect(r.winner?.label).toBe('B');
    expect(r.candidates[0]!.problems.join(' ')).toMatch(/text/);
    expect(asked.filter((q) => q.task === COSTUME_JUDGE_TASK)[0]!.messages[0]!.images?.map((i) => i.label)).toEqual(['B']);
    // No notes: no improvement round.
    expect(r.candidates).toHaveLength(3);
  });

  it('gives up when the Judge cannot be had: nothing unjudged is shown', async () => {
    const { ai } = scriptedAi({ [COSTUME_DRAW_TASK]: [drawing('captain-cap'), drawing('detective-fedora'), drawing('miner-helmet')], [COSTUME_JUDGE_TASK]: [new Error('MOCK: the Judge is down')] });
    const r = await designCostume(deps(ai, ledger().call), brief, { designers: ['drawn'], capUsd: EPISODE_COSTUME_CAP_USD });
    expect(r).toMatchObject({ status: 'none', winner: null });
    expect(r.reason).toMatch(/Judge could not look/);
  });

  it('prices the plan before any call and shrinks it to the cap; a plan that cannot fit or be priced makes no call', () => {
    const priced = deps(scriptedAi({}, { mock: false }).ai, ledger().call, null, { draw: 'draw-model', judge: 'draw-model' });
    const p = costumePrices(priced, brief);
    expect(p.draw).toBeGreaterThan(0);
    const full = costumePlan(p, ['drawn'], EPISODE_COSTUME_CAP_USD, 3)!;
    expect(full.counts.drawn).toBe(3);
    expect(full.usd).toBeLessThanOrEqual(EPISODE_COSTUME_CAP_USD);
    // A cap that carries one candidate and its judging, not three.
    const one = p.draw! + p.judge(1)! + p.improveDraw! + p.judge(1)!;
    expect(costumePlan(p, ['drawn'], one + 0.001, 3)!.counts.drawn).toBe(1);
    expect(costumePlan(p, ['drawn'], one - 0.001, 3)).toBeNull();
    // A model with no price is never called.
    const unpriced = costumePrices(deps(scriptedAi({}, { mock: false }).ai, ledger().call, null, { draw: 'unknown-model' }), brief);
    expect(unpriced.draw).toBeNull();
  });

  it('makes no call at all when the cap cannot carry one candidate, and records nothing', async () => {
    const { ai, asked } = scriptedAi({ [COSTUME_DRAW_TASK]: [drawing('captain-cap')] }, { mock: false });
    const { call, calls } = ledger();
    const r = await designCostume(deps(ai, call, null, { draw: 'draw-model', judge: 'draw-model' }), brief, { designers: ['drawn'], capUsd: 0.01 });
    expect(r.status).toBe('none');
    expect(r.reason).toMatch(/cap/);
    expect(asked).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('keeps the spend under the cap with real prices (the default plan fits the episode cap and the preview cap)', async () => {
    const { ai } = scriptedAi({ [COSTUME_DRAW_TASK]: [drawing('captain-cap'), drawing('detective-fedora'), drawing('miner-helmet'), drawing('captain-cap')], [COSTUME_JUDGE_TASK]: [verdicts(['A', 'B', 'C'], () => 8), verdicts(['D'], () => 8)] }, { mock: false });
    const r = await designCostume(deps(ai, ledger().call, null, { draw: 'draw-model', judge: 'draw-model' }), brief, { designers: ['drawn'], capUsd: EPISODE_COSTUME_CAP_USD });
    expect(r.status).toBe('made');
    expect(r.costUsd).toBeGreaterThan(0);
    expect(r.costUsd).toBeLessThanOrEqual(EPISODE_COSTUME_CAP_USD);
    expect(r.estimateUsd).toBeLessThanOrEqual(EPISODE_COSTUME_CAP_USD);
    expect(PREVIEW_COSTUME_CAP_USD).toBe(0.6);
  });

  it('paints candidates by editing his head on the key colour, checks he stayed identical, and cuts the costume out', async () => {
    const { ai, asked } = scriptedAi({ [COSTUME_JUDGE_TASK]: [verdicts(['A', 'B'], (l) => (l === 'A' ? 8 : 7), []) ] });
    const { image, sent } = scriptedImage('cowboy-hat');
    const r = await designCostume(deps(ai, ledger().call, image), brief, { designers: ['painted'], capUsd: EPISODE_COSTUME_CAP_USD, candidates: 2 });
    expect(sent).toHaveLength(2);
    expect(sent[0]!.referenceImages).toHaveLength(1);
    expect(sent[0]!.prompt).toMatch(/Keep the mascot exactly as he is/);
    expect(r.candidates.map((c) => c.identity?.ok)).toEqual([true, true]);
    expect(r.status).toBe('made');
    expect(r.winner?.svg).toMatch(/<image [^>]*href="data:image\/png;base64,/);
    expect(asked.filter((q) => q.task === COSTUME_JUDGE_TASK)).toHaveLength(1);
  });

  it('refuses a painted candidate whose head drifted from the master (never judged, never shown)', async () => {
    const { ai, asked } = scriptedAi({});
    const { image } = scriptedImage('cowboy-hat', { drift: true });
    const r = await designCostume(deps(ai, ledger().call, image), brief, { designers: ['painted'], capUsd: EPISODE_COSTUME_CAP_USD, candidates: 1 });
    expect(r.status).toBe('none');
    expect(r.candidates[0]!.identity?.ok).toBe(false);
    expect(r.candidates[0]!.problems.join(' ')).toMatch(/he changed/);
    expect(asked).toHaveLength(0);
  });

  it('says why a designer cannot run: no image provider, or an edit with no price', async () => {
    const { ai } = scriptedAi({});
    const none = await designCostume(deps(ai, ledger().call, null), brief, { designers: ['painted'], capUsd: EPISODE_COSTUME_CAP_USD });
    expect(none.unavailable).toEqual([{ designer: 'painted', reason: 'no image provider is configured' }]);
    const unpriced = scriptedImage('cowboy-hat', { priced: false });
    const r = await designCostume(deps({ ...ai, info: { ...ai.info, mock: false } }, ledger().call, { ...unpriced.image, info: { ...unpriced.image.info, mock: false } }), brief, { designers: ['painted'], capUsd: EPISODE_COSTUME_CAP_USD });
    expect(r.unavailable[0]?.reason).toMatch(/cannot be priced/);
    expect(unpriced.sent).toHaveLength(0);
  });

  it('reads the channel setting: drawn by default, both, painted, or the library only', () => {
    expect(costumeDesigners({})).toEqual(['drawn']);
    expect(costumeDesigners({ costumes: 'both' })).toEqual(['drawn', 'painted']);
    expect(costumeDesigners({ costumes: 'painted' })).toEqual(['painted']);
    expect(costumeDesigners({ costumes: 'library' })).toEqual([]);
  });

  it("the drawing's instructions give the anchor, the layers, the never-list and the examples, and name no model", () => {
    const system = costumeDrawSystemPrompt(examples);
    for (const words of ['brow line is y 345', 'costume-front', 'NEVER: text', "national, ethnic or religious dress", 'EXAMPLES', 'detective-fedora']) expect(system).toContain(words);
  });
});
