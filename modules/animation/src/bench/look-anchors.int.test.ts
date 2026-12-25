import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent } from '@docengine/core';
import { MODERN_FIGURES, MODERN_PLACES, drawModernCandidates } from '../channel/modern-anchors.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { getEffectiveGuide, setGuideContent } from '../channel/service.ts';
import { LookBenchCapError, SAY_WHAT_BENCH_CHANNEL, guideContentHash, runLookBench, type LookBenchOptions, type LookBenchProgress, type LookBenchResult } from './look.ts';

/**
 * The bench's anchor candidates and cap across runs, stopped after the cast
 * (no render, no judge: `until: 'cast'`): the flow of a channel whose anchors
 * are not approved yet (`anchorSource: 'candidates'`), on the Say What? bench
 * channel. (Say What? itself now has approved anchors, the cartoon look's:
 * its own bench run is look-say-what.int.test.ts.) The storage keeps the library
 * between runs as production storage does (in memory, but not flagged MOCK,
 * so the bench does not redraw everything each run). MOCK pictures, a
 * scripted vision model; no paid call.
 */

const db = useTestDatabase();

/** A vision model that passes every picture unless told to reject (or to fail on) a prompt; no price when `input` is null. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'];
  calls: { task: string; user: string }[] = [];
  rejectIf: (user: string) => boolean = () => false;
  throwIf: (user: string) => boolean = () => false;
  /** An account with no credit left, from the check of the picture this says yes to. */
  creditIf: (user: string) => boolean = () => false;
  constructor(input: number | null = 1e-7, output = 5e-7) {
    this.info = { kind: 'AI' as const, name: 'fake-vision', mock: false, rates: input === null ? [] : [{ provider: 'fake-vision', unit: 'INPUT_TOKENS' as const, usdPerUnit: input }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: output }] };
  }
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const user = req.messages.map((m) => m.content).join('\n');
    this.calls.push({ task: req.task, user });
    if (req.task !== 'animation.look-judge' && this.throwIf(user)) throw new ProviderError('fake-vision', 'scripted vision failure', true);
    if (this.creditIf(user)) throw new ProviderError('fake-vision', 'no credit left (test)', false, { status: 402 });
    const reject = req.task !== 'animation.look-judge' && this.rejectIf(user);
    const object =
      req.task === 'animation.look-judge'
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] })) }
        : { singleFigure: !reject, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: reject ? ['scripted: two figures'] : [] };
    return { object: req.schema.parse(object), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 3000 }, { unit: 'OUTPUT_TOKENS', quantity: 100 }] } };
  }
}

/** The MOCK image provider, recording what it paints; priced (not MOCK) when given a price (and reporting `actual` as its cost), failing on a prompt when told to. */
class RecordedImages implements ImageProvider {
  private readonly inner = createProviders(ALL_MOCK).image;
  readonly info: ImageProvider['info'];
  readonly defaults: ImageProvider['defaults'];
  painted: { prompt: string; references: number }[] = [];
  failIf: (prompt: string) => boolean = () => false;
  /** A crash that is not a provider error (the run fails). */
  crashIf: (prompt: string) => boolean = () => false;
  /** The provider error a failing call reports (a server stop reports "cancelled"). */
  failWith = 'scripted image failure';
  constructor(
    private readonly usd: number | null = null,
    private readonly actual: number | null = usd,
  ) {
    this.info = usd === null ? this.inner.info : { kind: 'IMAGE' as const, name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES' as const, usdPerUnit: usd }] };
    this.defaults = usd === null ? this.inner.defaults : { model: 'fake' };
  }
  estimateCostUsd(req: { width: number; height: number; model?: string }) {
    return this.usd === null ? this.inner.estimateCostUsd(req) : { usd: this.usd, source: 'the test price' };
  }
  check() {
    return this.inner.check();
  }
  async generate(req: ImageRequest): Promise<ImageResult> {
    if (this.failIf(req.prompt)) throw new ProviderError('fake-images', this.failWith, true);
    if (this.crashIf(req.prompt)) throw new Error('scripted crash');
    this.painted.push({ prompt: req.prompt, references: req.referenceImages?.length ?? 0 });
    const r = await this.inner.generate(req);
    if (this.usd === null) return r;
    return { ...r, costUsd: this.actual ?? this.usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: this.actual ?? this.usd } };
  }
}

/** In-memory storage that is not flagged MOCK: the bench keeps the library between runs, as with real storage. */
function keptStorage(): MockStorageProvider {
  const s = new MockStorageProvider();
  Object.defineProperty(s, 'info', { value: { ...s.info, mock: false } });
  return s;
}

/** In the character candidate's prompts only (its picture and its check), and in the set candidate's only. */
const TOWNSMAN = 'invented townsman';
const STREET = 'cobbled lane';

/** One run up to the cast, in a temp dir: its result and the files it wrote. */
async function bench(providers: ProviderSet, o: Partial<LookBenchOptions> = {}): Promise<LookBenchResult & { files: string[] }> {
  const outDir = await mkdtemp(join(tmpdir(), 'bench-anchors-test-'));
  try {
    const r = await runLookBench({ db, providers, outDir, profile: 'say-what', anchorSource: 'candidates', until: 'cast', ...o });
    const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => relative(outDir, join(e.parentPath, e.name)));
    return { ...r, files };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

const benchGuide = async () => {
  const g = await getEffectiveGuide(db, SAY_WHAT_BENCH_CHANNEL);
  return { version: g.version, anchors: g.content.visualStyle.anchors };
};
const ledgerOf = (runId: string) => db.providerCall.findMany({ where: { request: { path: ['lookBench'], equals: runId } }, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }] });
const paintedItems = async (runId: string) => (await ledgerOf(runId)).filter((c) => c.kind === 'IMAGE').map((c) => (c.request as { item: string }).item);

describe('the bench anchor candidates across runs (until the cast)', () => {
  it('never redraws the cast while a candidate keeps failing: the guide and the cast stay as they were', { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision();
    ai.rejectIf = (user) => user.includes(TOWNSMAN);
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: new RecordedImages() };

    const one = await bench(providers, { runId: 'rejected-1' });
    expect(one.anchors.set).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(one.anchors.character.assetId).toBeNull();
    const g1 = await benchGuide();
    expect(g1).toEqual({ version: 2, anchors: { character: null, set: one.anchors.set.assetId } });
    expect((await paintedItems('rejected-1')).some((i) => !i.startsWith('anchor:'))).toBe(true);
    // Its cost is every attempt's (three pictures, three checks) as the cap counted them (each check at its estimate,
    // or its recorded cost when higher): at least what the ledger recorded for all three, not the last picture's.
    const rows = await ledgerOf('rejected-1');
    const own = rows.slice(0, rows.findIndex((c) => c.kind === 'IMAGE' && (c.request as { item: string }).item.startsWith('anchor:set:')));
    expect(own.map((c) => c.kind)).toEqual(['IMAGE', 'AI', 'IMAGE', 'AI', 'IMAGE', 'AI']);
    const recorded = own.reduce((n, c) => n + Number(c.actualCostUsd ?? c.estimatedCostUsd ?? 0), 0);
    expect(recorded).toBeGreaterThan(0);
    expect(one.anchors.character.costUsd).toBeGreaterThanOrEqual(recorded - 1e-9);
    expect(one.anchors.character.candidate).toMatchObject({ status: 'REJECTED', file: 'anchor-character-not-used.png' });

    // The character candidate fails again: it is all that is painted; no new version, the cast reused as it is.
    const two = await bench(providers, { runId: 'rejected-2' });
    expect(two.anchors.character.assetId).toBeNull();
    expect(two.anchors.set).toMatchObject({ source: 'reused', assetId: one.anchors.set.assetId });
    expect(await benchGuide()).toEqual(g1);
    const painted = await paintedItems('rejected-2');
    expect(painted.length).toBeGreaterThan(0);
    expect(painted.every((i) => i === 'anchor:character:anchor-townsman')).toBe(true);
    expect(two.cast.map((c) => [c.key, c.status])).toEqual(one.cast.map((c) => [c.key, 'APPROVED']));
  });

  it('keeps a good anchor when a fresh candidate is FAILED (a server stop among them), REJECTED or OVER_BUDGET: the candidate is never set', { timeout: 180_000 }, async () => {
    const ai = new ScriptedVision();
    const images = new RecordedImages();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: images };
    const one = await bench(providers, { runId: 'kept-1' });
    expect(one.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(one.anchors.set).toMatchObject({ source: 'painted', status: 'APPROVED' });
    const g1 = await benchGuide();
    expect(g1).toEqual({ version: 2, anchors: { character: one.anchors.character.assetId, set: one.anchors.set.assetId } });
    const kept = (r: LookBenchResult, role: 'character' | 'set') => expect(r.anchors[role]).toMatchObject({ source: 'reused', status: 'APPROVED', assetId: one.anchors[role].assetId, file: `anchor-${role}.png` });

    // Fresh: the figure's picture call fails as a server stop reports it ("cancelled"), the street fails its QA.
    images.failIf = (p) => p.includes(TOWNSMAN);
    images.failWith = 'image.generate: cancelled';
    ai.rejectIf = (u) => u.includes(STREET);
    const two = await bench(providers, { runId: 'kept-2', fresh: true });
    kept(two, 'character');
    kept(two, 'set');
    expect(two.anchors.character.candidate).toEqual({ status: 'FAILED', file: null, reasons: ['[fake-images] image.generate: cancelled'] });
    expect(two.anchors.set.candidate).toMatchObject({ status: 'REJECTED', file: 'anchor-set-not-used.png', reasons: expect.arrayContaining(['has people in it']) });
    expect(two.files).toEqual(expect.arrayContaining(['anchor-character.png', 'anchor-set.png', 'anchor-set-not-used.png']));
    expect(two.notes).toEqual(
      expect.arrayContaining([
        'anchor candidate character: FAILED ([fake-images] image.generate: cancelled): not used, the character anchor set before is kept',
        expect.stringMatching(/^anchor candidate set: REJECTED by its QA \(.*has people in it.*\): not used, the set anchor set before is kept$/),
      ]),
    );
    expect(await benchGuide()).toEqual(g1);
    // The cast is drawn with the anchors it had (fresh retires it: drawn again).
    expect(two.cast.every((c) => c.status === 'APPROVED')).toBe(true);

    // Fresh, at a dollar a picture under a cap of 50 cents: neither candidate is painted, both anchors stay.
    const dear = new RecordedImages(1);
    const three = await bench({ ...providers, image: dear }, { runId: 'kept-3', fresh: true, maxCostUsd: 0.5 });
    kept(three, 'character');
    kept(three, 'set');
    expect(three.anchors.character.candidate).toMatchObject({ status: 'OVER_BUDGET', file: null });
    expect(three.anchors.set.candidate).toMatchObject({ status: 'OVER_BUDGET', file: null });
    expect(dear.painted).toEqual([]);
    expect(await benchGuide()).toEqual(g1);
  });

  it('a server stop while a fresh candidate is painted changes nothing: the run stops, the guide keeps its anchors', { timeout: 120_000 }, async () => {
    const images = new RecordedImages();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai: new ScriptedVision(), image: images };
    await bench(providers, { runId: 'stop-1' });
    const g1 = await benchGuide();
    expect(g1.anchors.character).not.toBeNull();
    const stop = new AbortController();
    images.failWith = 'image.generate: cancelled';
    images.failIf = (p) => {
      if (!p.includes(TOWNSMAN)) return false;
      stop.abort(new Error('the server stopped'));
      return true;
    };
    await expect(bench(providers, { runId: 'stop-2', fresh: true, signal: stop.signal })).rejects.toThrow('the server stopped');
    expect(await benchGuide()).toEqual(g1);
    expect(await paintedItems('stop-2')).toEqual(['anchor:character:anchor-townsman']);
  });

  it('never sets a candidate whose vision check was not made (DRAFT: refused by the cap, or failed); the next run paints it again', { timeout: 180_000 }, async () => {
    const storage = keptStorage();
    const draftOf = (why: string) => ({ source: 'none', status: 'NONE', assetId: null, candidate: { status: 'DRAFT', file: expect.stringMatching(/^anchor-(character|set)-not-used\.png$/), reasons: [why], prompt: expect.any(String) } });

    // Each picture fits the cap, its check does not: both candidates are DRAFT, neither is set (the guide stays v1).
    const tight = await bench({ ...createProviders(ALL_MOCK), storage, ai: new ScriptedVision(1e-6, 5e-6), image: new RecordedImages(0.001) }, { runId: 'draft-1', maxCostUsd: 0.005 });
    const refused = "its vision check was not made: the run's cap would be passed";
    expect(tight.anchors).toMatchObject({ character: draftOf(refused), set: draftOf(refused) });
    expect(tight.files).toEqual(expect.arrayContaining(['anchor-character-not-used.png', 'anchor-set-not-used.png']));
    expect(tight.files).not.toContain('anchor-character.png');
    expect(tight.notes).toContain(`anchor candidate character: DRAFT, ${refused}: not used, the cast is drawn without a character anchor`);
    expect(await benchGuide()).toEqual({ version: 1, anchors: { character: null, set: null } });

    // The figure's check fails (a provider error): DRAFT, not set; the street passes and is set. The candidates' checks come before the cast's.
    const ai = new ScriptedVision();
    ai.throwIf = (u) => u.includes(TOWNSMAN);
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage, ai, image: new RecordedImages() };
    const one = await bench(providers, { runId: 'draft-2' });
    expect(one.anchors.character).toMatchObject(draftOf('its vision check failed ([fake-vision] scripted vision failure)'));
    expect(one.anchors.set).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(await benchGuide()).toEqual({ version: 2, anchors: { character: null, set: one.anchors.set.assetId } });
    const rows = await ledgerOf('draft-2');
    const firstCast = rows.findIndex((r) => r.kind === 'IMAGE' && !(r.request as { item: string }).item.startsWith('anchor:'));
    expect(firstCast).toBeGreaterThan(0);
    expect(rows.slice(0, firstCast).map((r) => [r.kind, r.status])).toEqual([
      ['IMAGE', 'SUCCEEDED'],
      ['AI', 'FAILED'],
      ['IMAGE', 'SUCCEEDED'],
      ['AI', 'SUCCEEDED'],
    ]);

    // The check works again: the figure is painted again, checked, and set.
    ai.throwIf = () => false;
    const two = await bench(providers, { runId: 'draft-3' });
    expect(two.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(two.anchors.set).toMatchObject({ source: 'reused', assetId: one.anchors.set.assetId });
    expect(await benchGuide()).toEqual({ version: 3, anchors: { character: two.anchors.character.assetId, set: one.anchors.set.assetId } });
  });

  it('never reuses an anchor that was set unchecked (DRAFT): it is painted again, and dropped when the new candidate fails', { timeout: 180_000 }, async () => {
    const ai = new ScriptedVision();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: new RecordedImages() };
    const one = await bench(providers, { runId: 'unchecked-1' });
    const asDraft = async (assetId: string | null) => {
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId! } });
      const meta = asset.metadata as { candidate: Record<string, unknown> };
      await db.mediaAsset.update({ where: { id: asset.id }, data: { metadata: { ...meta, candidate: { ...meta.candidate, status: 'DRAFT' } } } });
    };
    // An anchor set before this rule, never checked.
    await asDraft(one.anchors.character.assetId);
    const two = await bench(providers, { runId: 'unchecked-2' });
    expect(two.notes).toContain('anchor candidate character: the one set before was never checked (DRAFT): painted again, never used unchecked');
    expect(two.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(two.anchors.character.assetId).not.toBe(one.anchors.character.assetId);
    expect(two.anchors.set).toMatchObject({ source: 'reused', assetId: one.anchors.set.assetId });
    expect(await benchGuide()).toEqual({ version: 3, anchors: { character: two.anchors.character.assetId, set: one.anchors.set.assetId } });

    // Unchecked again, and this time the new candidate is rejected: the unchecked anchor is dropped, not kept.
    await asDraft(two.anchors.character.assetId);
    ai.rejectIf = (u) => u.includes(TOWNSMAN);
    const three = await bench(providers, { runId: 'unchecked-3' });
    expect(three.anchors.character).toMatchObject({ source: 'none', status: 'NONE', assetId: null, candidate: { status: 'REJECTED' } });
    expect(await benchGuide()).toEqual({ version: 4, anchors: { character: null, set: one.anchors.set.assetId } });
  });

  it('paints nothing again while the anchors are unchanged (storage that keeps the library): the same guide, the same cast', { timeout: 120_000 }, async () => {
    const images = new RecordedImages();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai: new ScriptedVision(), image: images };
    const one = await bench(providers, { runId: 'same-1' });
    const g1 = await benchGuide();
    const painted = images.painted.length;
    expect(painted).toBeGreaterThan(2);
    const two = await bench(providers, { runId: 'same-2' });
    expect(images.painted.length).toBe(painted);
    expect(await paintedItems('same-2')).toEqual([]);
    expect(await benchGuide()).toEqual(g1);
    expect(two.anchors.character).toMatchObject({ source: 'reused', assetId: one.anchors.character.assetId, costUsd: 0 });
    expect(two.anchors.set).toMatchObject({ source: 'reused', assetId: one.anchors.set.assetId, costUsd: 0 });
    expect(two.cast).toEqual(one.cast);
    expect(two.spentUsd).toBe(0);
  });

  it('counts the recorded cost when it is higher than the estimate: the cap stops the run at what was really spent', { timeout: 120_000 }, async () => {
    // Each picture is estimated at $0.001 but costs $0.004 (MOCK AI: no checks). Counting estimates, $0.02 would buy 20.
    const images = new RecordedImages(0.001, 0.004);
    const cap = 0.02;
    const r = await bench({ ...createProviders(ALL_MOCK), storage: keptStorage(), image: images }, { runId: 'dearer', maxCostUsd: cap });
    expect(images.painted).toHaveLength(5);
    expect(r.spentUsd).toBe(0.02);
    expect(r.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED', costUsd: 0.004 });
    expect(r.cast.filter((c) => c.status === 'OVER_BUDGET').length).toBeGreaterThan(0);
    const calls = await ledgerOf('dearer');
    expect(calls.map((c) => Number(c.actualCostUsd))).toEqual([0.004, 0.004, 0.004, 0.004, 0.004]);
    let total = 0;
    for (const c of calls) {
      total += Number(c.actualCostUsd ?? c.estimatedCostUsd ?? 0);
      expect(total).toBeLessThanOrEqual(cap + 1e-9);
    }
  });

  it('never makes an AI call that has no price: the checks are not made (DRAFT, never an anchor), and a run that would be judged is refused', { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision(null);
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: new RecordedImages() };
    const r = await bench(providers, { runId: 'unpriced-1' });
    expect(ai.calls).toEqual([]);
    expect((await ledgerOf('unpriced-1')).filter((c) => c.kind === 'AI')).toEqual([]);
    for (const role of ['character', 'set'] as const) expect(r.anchors[role]).toMatchObject({ source: 'none', assetId: null, candidate: { status: 'DRAFT', reasons: ['its vision check has no price, so it was not made'] } });
    expect(r.cast.every((c) => c.status === 'DRAFT')).toBe(true);
    expect(r.notes).toEqual(expect.arrayContaining([expect.stringMatching(/vision check\(s\) of the anchors and cast were not made, so the pictures they were for are DRAFT: a check has no price/)]));
    expect(await benchGuide()).toEqual({ version: 1, anchors: { character: null, set: null } });

    // A whole run (its judge unpriced too) is refused before anything is done.
    const outDir = join(tmpdir(), `bench-anchors-unpriced-${process.pid}`);
    const run = runLookBench({ db, providers, outDir, profile: 'say-what', anchorSource: 'candidates', runId: 'unpriced-2' });
    await expect(run).rejects.toBeInstanceOf(LookBenchCapError);
    await expect(run).rejects.toMatchObject({ minimumUsd: null, message: expect.stringContaining('The look judge has no price') });
    expect(await ledgerOf('unpriced-2')).toEqual([]);
  });

  it('a cast item whose call failed is FAILED; one whose vision check failed is DRAFT, with a note', { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision();
    ai.throwIf = (u) => u.includes('young seamstress');
    const images = new RecordedImages();
    images.failIf = (p) => p.includes('hired by the town');
    const r = await bench({ ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: images }, { runId: 'cast-failures' });
    const item = (key: string) => r.cast.find((c) => c.kind === 'character' && c.key === key);
    expect(item('the-town-musician')).toEqual({ kind: 'character', key: 'the-town-musician', status: 'FAILED' });
    expect(r.notes).toContain('character the-town-musician: FAILED ([fake-images] scripted image failure)');
    expect(item('the-seamstress')).toMatchObject({ status: 'DRAFT', file: 'public/cast/characters/the-seamstress/base.png' });
    expect(r.notes).toContain('character the-seamstress: DRAFT, its vision check failed ([fake-vision] scripted vision failure)');
    // Nothing else failed: the anchors were checked and set.
    expect(r.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(r.cast.filter((c) => c.status === 'REJECTED')).toEqual([]);
  });

  it('an AI account out of credit ends the run at the first check it cannot answer: no picture after it is bought (KI-967)', { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision();
    ai.creditIf = (u) => u.includes('hired by the town');
    const images = new RecordedImages(0.001);
    await expect(bench({ ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: images }, { runId: 'no-credit' })).rejects.toThrow('no credit left (test)');
    const musician = images.painted.findIndex((p) => p.prompt.includes('hired by the town'));
    expect(musician).toBeGreaterThan(0);
    expect(images.painted).toHaveLength(musician + 1);
  });

  it('a draw of modern samples ends at the check an account out of credit cannot answer: what it has stays, the rest is not bought (KI-967)', { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision();
    const images = new RecordedImages(0.001);
    const providers = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: images };
    const seeded = await seedSayWhat(db, providers.storage, { voice: { model: 'test-voice-model', outputFormat: 'mp3_44100_128' } });
    expect(seeded.skipped).toBe(false);
    let checks = 0;
    ai.creditIf = () => ++checks > 1;
    const progress: string[] = [];
    const r = await drawModernCandidates({ db, providers, channelRef: 'say-what', actor: 'test', onProgress: (done, total) => progress.push(`${done}/${total}`) });
    const all = MODERN_FIGURES.length + MODERN_PLACES.length;
    expect([r.kept.length, r.missed.length, images.painted.length]).toEqual([1, all - 1, 2]);
    expect(r.missed[0]!.reasons).toEqual([expect.stringContaining('no credit left (test)')]);
    expect(r.missed.slice(1).every((m) => m.reasons[0] === 'not drawn: an account the draw needs is out of credit')).toBe(true);
    expect(progress).toEqual([`1/${all}`, `${all}/${all}`]);
  });

  it('a run that fails reports what it knew: its anchors, the cast so far and its spend', { timeout: 120_000 }, async () => {
    const images = new RecordedImages(0.001);
    images.crashIf = (p) => p.includes('hired by the town');
    const reports: LookBenchProgress[] = [];
    await expect(bench({ ...createProviders(ALL_MOCK), storage: keptStorage(), ai: new ScriptedVision(), image: images }, { runId: 'crash', onProgress: (p) => reports.push(p) })).rejects.toThrow('scripted crash');
    // After the anchors, then once more as it failed.
    expect(reports).toHaveLength(2);
    expect(reports[0]!.cast).toEqual([]);
    const last = reports[1]!;
    expect(last).toMatchObject({ channel: SAY_WHAT_BENCH_CHANNEL, guideVersion: 2, anchors: { character: { source: 'painted', status: 'APPROVED' }, set: { source: 'painted', status: 'APPROVED' } } });
    expect(last.cast.length).toBeGreaterThan(0);
    expect(last.cast.every((c) => c.status === 'APPROVED')).toBe(true);
    expect(last.cast.some((c) => c.key === 'the-town-musician')).toBe(false);
    const recorded = (await ledgerOf('crash')).reduce((n, c) => n + Number(c.actualCostUsd ?? c.estimatedCostUsd ?? 0), 0);
    expect(last.spentUsd).toBeGreaterThanOrEqual(recorded - 1e-6);
    expect(last.spentUsd).toBeGreaterThan(images.painted.length * 0.001 - 1e-9);
  });

  it("follows the channel's guide when it changes: a new bench version keeping the anchors, the cast drawn again; no change, no version", { timeout: 180_000 }, async () => {
    const images = new RecordedImages();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai: new ScriptedVision(), image: images };
    const one = await bench(providers, { runId: 'follow-1' });
    const g1 = await getEffectiveGuide(db, SAY_WHAT_BENCH_CHANNEL);
    const wanted = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
    expect(guideContentHash(g1.content)).toBe(guideContentHash(wanted));
    // The bench guide drifts from the channel's (as when the channel's guide changes in code).
    await setGuideContent(db, SAY_WHAT_BENCH_CHANNEL, { ...g1.content, visualStyle: { ...g1.content.visualStyle, promptFragment: 'an older look' } }, 'test', 'drift');
    const painted = images.painted.length;
    const two = await bench(providers, { runId: 'follow-2' });
    const g2 = await getEffectiveGuide(db, SAY_WHAT_BENCH_CHANNEL);
    expect(g2.version).toBe(g1.version + 2);
    expect(guideContentHash(g2.content)).toBe(guideContentHash(wanted));
    expect(g2.content.visualStyle.anchors).toEqual(g1.content.visualStyle.anchors);
    expect(two.notes).toContain(`the channel's guide changed since the bench channel's v${g1.version + 1}: the bench follows it (v${g2.version}, its anchors kept) and draws the cast again`);
    expect(two.anchors.character).toMatchObject({ source: 'reused', assetId: one.anchors.character.assetId });
    // The cast is drawn again (not the anchors).
    expect(images.painted.length).toBeGreaterThan(painted);
    expect((await paintedItems('follow-2')).some((i) => i.startsWith('anchor:'))).toBe(false);
    // Nothing changed since: no new version, nothing painted.
    const three = await bench(providers, { runId: 'follow-3' });
    expect((await getEffectiveGuide(db, SAY_WHAT_BENCH_CHANNEL)).version).toBe(g2.version);
    expect(await paintedItems('follow-3')).toEqual([]);
    expect(three.notes.some((n) => n.includes("the channel's guide changed"))).toBe(false);
  });
});
