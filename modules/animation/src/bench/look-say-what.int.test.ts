import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { SAY_WHAT_CHANNEL } from '@docengine/channel';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { LookBenchCapError, SAY_WHAT_BENCH_CHANNEL, SAY_WHAT_BENCH_SHOTS, lookBenchCapRefusal, lookBenchJudgeEstimate, runLookBench, type LookBenchOptions, type LookBenchResult } from './look.ts';

/**
 * The Say What? look bench: the Dancing Plague fixture on its own bench
 * channel, with MOCK images and storage and a scripted vision model (every
 * picture passes its QA, the look judge scores every scene 7), a real
 * Remotion render at 320×180 and real ffmpeg frame sampling. No paid call.
 * The production say-what channel is seeded first and must come out exactly
 * as it went in.
 */

const db = useTestDatabase();
const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

/** A vision model that passes every picture (never the presenter) and scores every scene 7 (USD per input and output token). */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'];
  calls: { task: string; system: string; labels: string[] }[] = [];
  constructor(input = 1e-7, output = 5e-7) {
    this.info = { kind: 'AI' as const, name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS' as const, usdPerUnit: input }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: output }] };
  }
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.calls.push({ task: req.task, system: req.system ?? '', labels: req.messages.flatMap((m) => (m.images ?? []).map((i) => i.label ?? '')) });
    const user = req.messages.map((m) => m.content).join('\n');
    const object =
      req.task === 'animation.look-judge'
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] })) }
        : { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, issues: [] };
    return { object: req.schema.parse(object), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 3000 }, { unit: 'OUTPUT_TOKENS', quantity: 100 }] } };
  }
}

/** The MOCK image provider, recording what it is asked to paint (and, priced, charging for it). */
class RecordedImages implements ImageProvider {
  private readonly inner = createProviders(ALL_MOCK).image;
  readonly info: ImageProvider['info'];
  readonly defaults: ImageProvider['defaults'];
  painted: { prompt: string; references: number }[] = [];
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
    this.painted.push({ prompt: req.prompt, references: req.referenceImages?.length ?? 0 });
    const r = await this.inner.generate(req);
    if (this.usd === null) return r;
    return { ...r, costUsd: this.usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: this.usd } };
  }
}

/** One bench run in a temp dir: its result and the files it wrote. */
async function bench(providers: ProviderSet, o: Partial<LookBenchOptions> = {}): Promise<{ r: LookBenchResult; files: string[]; scores: Record<string, unknown>; spec: { scenes: { id: string; template: string; params: { pops?: unknown[]; actors?: { poses: { sprite: string }[] }[] } }[] } }> {
  const outDir = await mkdtemp(join(tmpdir(), 'bench-say-what-test-'));
  try {
    const r = await runLookBench({ db, providers, outDir, profile: 'say-what', width: 320, height: 180, concurrency: 2, ...(browserExecutable ? { browserExecutable } : {}), ...o });
    const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => relative(outDir, join(e.parentPath, e.name)));
    const scores = JSON.parse(await readFile(join(outDir, 'scores.json'), 'utf8')) as Record<string, unknown>;
    const spec = JSON.parse(await readFile(join(outDir, 'spec.json'), 'utf8'));
    return { r, files, scores, spec };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

/** Everything of a channel a bench run could touch: the channel row, its guide versions, cast and library assets. */
async function channelState(slug: string) {
  const channel = await db.channel.findUniqueOrThrow({ where: { slug } });
  const [guides, characters, props, sets, poses, assets] = await Promise.all([
    db.channelStyleGuide.findMany({ where: { channelId: channel.id }, orderBy: { version: 'asc' } }),
    db.castCharacter.findMany({ where: { channelId: channel.id }, orderBy: { key: 'asc' } }),
    db.castProp.findMany({ where: { channelId: channel.id }, orderBy: { key: 'asc' } }),
    db.castSet.findMany({ where: { channelId: channel.id }, orderBy: { key: 'asc' } }),
    db.castPose.findMany({ where: { character: { channelId: channel.id } }, orderBy: { id: 'asc' } }),
    db.mediaAsset.findMany({ where: { channelId: channel.id }, orderBy: { id: 'asc' } }),
  ]);
  return { channel, guides, characters, props, sets, poses, assets };
}

const ledgerOf = (runId: string) => db.providerCall.findMany({ where: { request: { path: ['lookBench'], equals: runId } }, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }] });

describe('the Say What? look benchmark (MOCK images and storage, scripted vision)', () => {
  it('paints anchor candidates on its own channel only, casts with them, judges every scene and keeps the candidates until fresh', { timeout: 600_000 }, async () => {
    const seeded = await seedSayWhat(db, new MockStorageProvider(), { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const before = await channelState(SAY_WHAT_CHANNEL.slug);
    const ai = new ScriptedVision();
    const images = new RecordedImages();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, image: images };

    // ── Run 1: candidates painted first (no reference), then the cast drawn with them ──
    const one = await bench(providers, { runId: 'run-1' });
    const r = one.r;
    expect(r).toMatchObject({ profile: 'say-what', channel: SAY_WHAT_BENCH_CHANNEL, judged: true, ok: true, mock: { image: true, ai: false, storage: true } });
    expect(r.scenes.map((s) => s.id)).toEqual(SAY_WHAT_BENCH_SHOTS.map((s) => s.key));
    expect(r.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED', file: 'anchor-character.png' });
    expect(r.anchors.set).toMatchObject({ source: 'painted', status: 'APPROVED', file: 'anchor-set.png' });
    expect(images.painted.slice(0, 2).map((p) => p.references)).toEqual([0, 0]);
    expect(images.painted[0]!.prompt).toContain('one single person: an invented townsman of Strasbourg in 1518');
    expect(images.painted[0]!.prompt).toContain('isolated on a plain pure white background');
    expect(images.painted[1]!.prompt).toContain('background scene: A Strasbourg street in 1518');
    // Every cast picture after them is drawn with an anchor as its reference.
    expect(images.painted.length).toBeGreaterThan(2);
    expect(images.painted.slice(2).every((p) => p.references >= 1)).toBe(true);

    // The anchors are the bench channel's (its guide, its library), and no other channel's.
    const benchChannel = await db.channel.findUniqueOrThrow({ where: { slug: SAY_WHAT_BENCH_CHANNEL } });
    expect(benchChannel).toMatchObject({ name: 'Look benchmark (Say What?)', status: 'PAUSED', autonomyLevel: 'L0' });
    const guide = await getEffectiveGuide(db, benchChannel.id);
    expect(guide.version).toBe(2);
    expect(guide.content.visualStyle.anchors).toEqual({ character: r.anchors.character.assetId, set: r.anchors.set.assetId });
    expect(guide.content.visualStyle.promptFragment).toContain('premium illustrated documentary');
    for (const role of ['character', 'set'] as const) {
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: r.anchors[role].assetId! } });
      expect(asset.channelId).toBe(benchChannel.id);
      expect(asset.metadata).toMatchObject({ role: 'style-anchor', anchor: role, candidate: { status: 'APPROVED', run: 'run-1' } });
    }

    // Groups are cast as single people; the presenter is never painted.
    const characters = r.cast.filter((c) => c.kind === 'character').map((c) => c.key);
    expect(characters).toEqual(expect.arrayContaining(['the-seamstress', 'the-dancers-of-strasbourg-1', 'the-dancers-of-strasbourg-2', 'the-town-musician']));
    expect(characters).not.toContain('the-dancers-of-strasbourg');
    const dancers = await db.castCharacter.findMany({ where: { channelId: benchChannel.id, key: { startsWith: 'the-dancers-of-strasbourg' } } });
    expect(dancers.length).toBeGreaterThanOrEqual(2);
    expect(dancers.every((d) => d.description.startsWith('one single'))).toBe(true);
    expect(r.cast.every((c) => c.status === 'APPROVED')).toBe(true);
    expect(r.cast.map((c) => c.key).join(' ')).not.toMatch(/presenter/);
    expect(images.painted.every((p) => !/presenter|mascot|television/i.test(p.prompt))).toBe(true);
    // The QA asked whether a picture could pass for the presenter; the judge saw the anchor.
    expect(ai.calls.some((c) => c.task === 'animation.cast-qa' && c.system.includes('resemblesPresenter'))).toBe(true);
    const judge = ai.calls.filter((c) => c.task === 'animation.look-judge');
    expect(judge).toHaveLength(2);
    expect(judge.every((c) => c.labels[0] === 'STYLE ANCHOR' && c.system.includes('The STYLE ANCHOR image is the approved look'))).toBe(true);

    // Every output is there: the candidates, every cast picture, the sheet, the video, the frames, the spec and the scores.
    expect(one.files).toEqual(expect.arrayContaining(['anchor-character.png', 'anchor-set.png', 'contact-sheet.png', 'silent.mp4', 'spec.json', 'scores.json']));
    expect(one.files.filter((f) => f.startsWith('frames/'))).toHaveLength(SAY_WHAT_BENCH_SHOTS.length * 2);
    for (const c of r.cast) expect(one.files).toContain(c.file);
    expect(one.scores).toMatchObject({ profile: 'say-what', channel: SAY_WHAT_BENCH_CHANNEL, guideVersion: 2, anchors: { character: { source: 'painted' } } });
    // The legend and the "no people" shots are staged, never text cards; the dusk scene has the musician and the seamstress.
    const scene = (id: string) => one.spec.scenes.find((s) => s.id === id)!;
    expect(scene('SH002')).toMatchObject({ template: 'stage' });
    expect(scene('SH002').params.pops ?? []).toEqual([]);
    expect(scene('SH003').params.pops ?? []).toEqual([]);
    expect(scene('SH005').params.actors!.map((a) => a.poses[0]!.sprite).sort()).toEqual(['cast/characters/the-seamstress/base.png', 'cast/characters/the-town-musician/base.png']);

    // Every paid call went through the ledger, tagged with the run.
    const calls = await ledgerOf('run-1');
    expect(calls.filter((c) => c.kind === 'IMAGE')).toHaveLength(images.painted.length);
    expect(calls.filter((c) => c.kind === 'AI')).toHaveLength(ai.calls.length);
    expect((calls[0]!.request as { item: string }).item).toBe('anchor:character:anchor-townsman');

    // ── Run 2: the candidates are reused (no new picture, no new guide version) ──
    const paintedBefore = images.painted.length;
    const two = await bench(providers, { runId: 'run-2' });
    expect(two.r.anchors.character).toMatchObject({ source: 'reused', status: 'APPROVED', assetId: r.anchors.character.assetId, file: 'anchor-character.png' });
    expect(two.r.anchors.set).toMatchObject({ source: 'reused', assetId: r.anchors.set.assetId });
    expect(two.r.guideVersion).toBe(2);
    expect(images.painted.slice(paintedBefore).every((p) => p.references >= 1)).toBe(true);
    expect(two.files).toEqual(expect.arrayContaining(['anchor-character.png', 'anchor-set.png']));
    expect(two.r.judged).toBe(true);

    // ── Run 3, fresh: new candidates (a new guide version), the cast drawn again with them ──
    const paintedBeforeFresh = images.painted.length;
    const three = await bench(providers, { runId: 'run-3', fresh: true });
    expect(three.r.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(three.r.anchors.character.assetId).not.toBe(r.anchors.character.assetId);
    expect(three.r.anchors.set.assetId).not.toBe(r.anchors.set.assetId);
    expect(three.r.guideVersion).toBe(3);
    expect(images.painted.slice(paintedBeforeFresh, paintedBeforeFresh + 2).map((p) => p.references)).toEqual([0, 0]);
    expect(three.r.cast.every((c) => c.status === 'APPROVED')).toBe(true);

    // The production say-what channel is exactly as it was: its row, guide, cast and library.
    expect(await channelState(SAY_WHAT_CHANNEL.slug)).toEqual(before);
    expect((await getEffectiveGuide(db, SAY_WHAT_CHANNEL.slug)).content.visualStyle.anchors).toEqual({ character: null, set: null });
  });

  it('holds the look judge back from the start: at a tight cap the cast stops at what is left, and the run is still judged', { timeout: 300_000 }, async () => {
    // A picture costs $0.001 and a vision check about $0.01, and the judge's estimate is held back: $0.03 is left. The
    // candidates and their checks fit; then the cast's checks do not (its pictures are DRAFT, unchecked), then its
    // pictures do not (OVER_BUDGET); the judge still runs, on what was held back for it.
    const ai = new ScriptedVision(1e-6, 5e-6);
    const price = 0.001;
    const images = new RecordedImages(price);
    const judge = lookBenchJudgeEstimate({ providers: { ai }, profile: 'say-what' }).usd!;
    expect(judge).toBeGreaterThan(0.02);
    const cap = Math.ceil((judge + 0.03) * 1e4) / 1e4;
    const { r } = await bench({ ...createProviders(ALL_MOCK), ai, image: images }, { runId: 'capped', maxCostUsd: cap });
    expect(r.anchors.character).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(r.anchors.set).toMatchObject({ source: 'painted', status: 'APPROVED' });
    expect(ai.calls.map((c) => c.task)).toEqual(['animation.cast-qa', 'animation.cast-qa', 'animation.look-judge', 'animation.look-judge']);
    const statuses = r.cast.map((c) => c.status);
    const first = statuses.indexOf('OVER_BUDGET');
    expect(first).toBeGreaterThan(0);
    expect(statuses.slice(0, first).every((s) => s === 'DRAFT')).toBe(true);
    // Once the cast is refused, nothing more is painted: every item after the first refusal is refused too.
    expect(statuses.slice(first).every((s) => s === 'OVER_BUDGET')).toBe(true);
    expect(images.painted).toHaveLength(2 + first);
    expect(r.notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^the look judge's estimate \(\$[\d.]+\) was held back from the start/),
        expect.stringMatching(new RegExp(`^${first} vision check\\(s\\) of the anchors and cast were not made, so the pictures they were for are DRAFT: OVER_BUDGET`)),
        expect.stringContaining('OVER_BUDGET, not painted'),
      ]),
    );
    expect(r.notes.some((n) => n.includes('not judged'))).toBe(false);
    expect(r.judged).toBe(true);
    expect(r.scenes.map((s) => s.id)).toEqual(SAY_WHAT_BENCH_SHOTS.map((s) => s.key));
    expect(r.spentUsd).toBeLessThanOrEqual(cap);
    // No call past the cap: what the ledger recorded, in order, never passes it.
    const calls = await ledgerOf('capped');
    let total = 0;
    for (const c of calls) {
      total += Number(c.actualCostUsd ?? c.estimatedCostUsd ?? 0);
      expect(total).toBeLessThanOrEqual(cap + 1e-9);
    }
    expect(calls.filter((c) => c.kind === 'IMAGE')).toHaveLength(images.painted.length);
    expect(images.painted.length * price).toBeLessThanOrEqual(cap);
  });

  it("a stop that lands in the look judge's last batch is a stop: the run rejects, and is not recorded as finished", { timeout: 300_000 }, async () => {
    const stop = new AbortController();
    /** Stops the run during the second (the last) look-judge call, and fails it as the AI provider does on an abort. */
    class StoppedInTheLastBatch extends ScriptedVision {
      judgeCalls = 0;
      override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
        if (req.task === 'animation.look-judge' && ++this.judgeCalls === 2) {
          stop.abort(new Error('cancelled by the owner (test)'));
          throw new ProviderError('fake-vision', `${req.task}: aborted`, false);
        }
        return super.generateObject(req);
      }
    }
    const ai = new StoppedInTheLastBatch();
    await expect(bench({ ...createProviders(ALL_MOCK), ai }, { runId: 'stopped-in-the-last-batch', signal: stop.signal })).rejects.toThrow('cancelled by the owner (test)');
    expect(ai.judgeCalls).toBe(2);
  });

  it('refuses up front a cap that cannot cover the look judge: the least cap in the message, nothing done', async () => {
    const ai = new ScriptedVision(1e-6, 5e-6);
    const images = new RecordedImages(0.001);
    const judge = lookBenchJudgeEstimate({ providers: { ai }, profile: 'say-what' }).usd!;
    const minimum = Math.ceil(judge * 100) / 100;
    const outDir = join(tmpdir(), `bench-say-what-refused-${process.pid}`);
    const run = runLookBench({ db, providers: { ...createProviders(ALL_MOCK), ai, image: images }, outDir, profile: 'say-what', runId: 'too-low', maxCostUsd: judge / 2 });
    await expect(run).rejects.toBeInstanceOf(LookBenchCapError);
    await expect(run).rejects.toMatchObject({ minimumUsd: minimum, message: expect.stringContaining(`the cap must be at least $${minimum}`) });
    expect(existsSync(outDir)).toBe(false);
    expect(images.painted).toEqual([]);
    expect(ai.calls).toEqual([]);
    expect(await ledgerOf('too-low')).toEqual([]);
    expect(await db.channel.findUnique({ where: { slug: SAY_WHAT_BENCH_CHANNEL } })).toBeNull();
    // A cap that covers the judge alone is not refused (a run stopped after the cast has no judge to cover).
    expect(lookBenchCapRefusal({ providers: { ai }, profile: 'say-what', maxCostUsd: minimum })).toBeNull();
    expect(lookBenchCapRefusal({ providers: { ai }, profile: 'say-what', maxCostUsd: judge / 2, until: 'cast' })).toBeNull();
  });
});

