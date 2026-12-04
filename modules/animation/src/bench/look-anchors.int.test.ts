import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { SAY_WHAT_BENCH_CHANNEL, runLookBench, type LookBenchOptions, type LookBenchResult } from './look.ts';

/**
 * The Say What? bench's anchors and cap across runs, stopped after the cast
 * (no render, no judge: `until: 'cast'`). The storage keeps the library
 * between runs as production storage does (in memory, but not flagged MOCK,
 * so the bench does not redraw everything each run). MOCK pictures, a
 * scripted vision model; no paid call.
 */

const db = useTestDatabase();

/** A vision model that passes every picture unless told to reject (or to fail on) a prompt. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'];
  calls: { task: string; user: string }[] = [];
  rejectIf: (user: string) => boolean = () => false;
  throwIf: (user: string) => boolean = () => false;
  constructor(input = 1e-7, output = 5e-7) {
    this.info = { kind: 'AI' as const, name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS' as const, usdPerUnit: input }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: output }] };
  }
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const user = req.messages.map((m) => m.content).join('\n');
    this.calls.push({ task: req.task, user });
    if (req.task !== 'animation.look-judge' && this.throwIf(user)) throw new ProviderError('fake-vision', 'scripted vision failure', true);
    const reject = req.task !== 'animation.look-judge' && this.rejectIf(user);
    const object =
      req.task === 'animation.look-judge'
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] })) }
        : { singleFigure: !reject, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, issues: reject ? ['scripted: two figures'] : [] };
    return { object: req.schema.parse(object), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 3000 }, { unit: 'OUTPUT_TOKENS', quantity: 100 }] } };
  }
}

/** The MOCK image provider, recording what it paints; priced (not MOCK) when given a price, failing on a prompt when told to. */
class RecordedImages implements ImageProvider {
  private readonly inner = createProviders(ALL_MOCK).image;
  readonly info: ImageProvider['info'];
  readonly defaults: ImageProvider['defaults'];
  painted: { prompt: string; references: number }[] = [];
  failIf: (prompt: string) => boolean = () => false;
  constructor(private readonly usd: number | null = null) {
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
    if (this.failIf(req.prompt)) throw new ProviderError('fake-images', 'scripted image failure', true);
    this.painted.push({ prompt: req.prompt, references: req.referenceImages?.length ?? 0 });
    const r = await this.inner.generate(req);
    if (this.usd === null) return r;
    return { ...r, costUsd: this.usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: this.usd } };
  }
}

/** In-memory storage that is not flagged MOCK: the bench keeps the library between runs, as with real storage. */
function keptStorage(): MockStorageProvider {
  const s = new MockStorageProvider();
  Object.defineProperty(s, 'info', { value: { ...s.info, mock: false } });
  return s;
}

const TOWNSMAN = 'invented townsman';

/** One run up to the cast, in a temp dir: its result and the files it wrote. */
async function bench(providers: ProviderSet, o: Partial<LookBenchOptions> = {}): Promise<LookBenchResult & { files: string[] }> {
  const outDir = await mkdtemp(join(tmpdir(), 'bench-anchors-test-'));
  try {
    const r = await runLookBench({ db, providers, outDir, profile: 'say-what', until: 'cast', ...o });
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

describe('the Say What? bench anchors across runs (until the cast)', () => {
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
});
