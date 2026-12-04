import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { SAY_WHAT_CHANNEL } from '@docengine/channel';
import { CARTOON_STYLE_PACK } from '@docengine/core';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { getEffectiveGuide } from '../channel/service.ts';
import { NeverBlankError } from '../stage/never-blank.ts';
import { LookBenchCapError, SAY_WHAT_BENCH_CHANNEL, SAY_WHAT_BENCH_SHOTS, lookBenchCapRefusal, lookBenchJudgeEstimate, runLookBench, type LookBenchOptions, type LookBenchProgress, type LookBenchResult } from './look.ts';

/**
 * The Say What? look bench: the Dancing Plague fixture on its own bench
 * channel in the channel's cut-out cartoon look, with the cartoon look's
 * approved anchor files, the fixture's direction (poses, pops, a thought
 * bubble, an insert card), MOCK images and storage and a scripted vision
 * model (every picture passes its QA, every set has a low step to rest things
 * on, the look judge scores every scene 7), a real Remotion render at 320×180
 * and real ffmpeg frame sampling. No paid call. The production say-what
 * channel is seeded first and must come out exactly as it went in.
 */

const db = useTestDatabase();
const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

/** A vision model that passes every picture (never the presenter) and scores every scene 7 (USD per input and output token). */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'];
  calls: { task: string; system: string; user: string; labels: string[] }[] = [];
  constructor(input = 1e-7, output = 5e-7) {
    this.info = { kind: 'AI' as const, name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS' as const, usdPerUnit: input }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: output }] };
  }
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const user = req.messages.map((m) => m.content).join('\n');
    this.calls.push({ task: req.task, system: req.system ?? '', user, labels: req.messages.flatMap((m) => (m.images ?? []).map((i) => i.label ?? '')) });
    const object =
      req.task === 'animation.look-judge'
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] })) }
        : req.task === 'animation.set-surfaces'
          ? { floorY: 0.9, surfaces: [{ label: 'a low stone step', y: 0.8, x0: 0.3, x1: 0.7 }] }
          : { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], issues: [] };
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
async function bench(providers: ProviderSet, o: Partial<LookBenchOptions> = {}): Promise<{ r: LookBenchResult; files: string[]; scores: Record<string, unknown>; staging: unknown; spec: { style: Record<string, unknown>; scenes: { id: string; template: string; params: { set?: { background?: string }; pops?: unknown[]; actors?: { poses: { sprite: string }[] }[] } }[] } }> {
  const outDir = await mkdtemp(join(tmpdir(), 'bench-say-what-test-'));
  try {
    const r = await runLookBench({ db, providers, outDir, profile: 'say-what', width: 320, height: 180, concurrency: 2, ...(browserExecutable ? { browserExecutable } : {}), ...o });
    const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => relative(outDir, join(e.parentPath, e.name)));
    // A run stopped after the cast renders nothing: no spec, no staging, no scores.
    const json = async (name: string) => (files.includes(name) ? JSON.parse(await readFile(join(outDir, name), 'utf8')) : null);
    return { r, files, scores: await json('scores.json'), staging: await json('staging.json'), spec: await json('spec.json') };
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
  it("draws the fixture in the channel's cartoon look with its approved anchors, paints a pose for what each person does, and stages the pops, the insert card and the resting shoes", { timeout: 300_000 }, async () => {
    const seeded = await seedSayWhat(db, new MockStorageProvider(), { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const before = await channelState(SAY_WHAT_CHANNEL.slug);
    const ai = new ScriptedVision();
    const images = new RecordedImages();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai, image: images };

    const one = await bench(providers, { runId: 'run-1' });
    const r = one.r;
    expect(r).toMatchObject({ profile: 'say-what', channel: SAY_WHAT_BENCH_CHANNEL, judged: true, ok: true, guideVersion: 2, mock: { image: true, ai: false, storage: true } });
    expect(r.scenes.map((s) => s.id)).toEqual(SAY_WHAT_BENCH_SHOTS.map((s) => s.key));
    expect(r.notes.filter((n) => n.startsWith('plan: '))).toEqual([]);

    // ── The look and the anchors: the channel's own (the cut-out cartoon), never a candidate, never a staging option ──
    expect(r.anchors.character).toMatchObject({ source: 'approved', status: 'APPROVED', file: 'anchor-character.png', costUsd: null });
    expect(r.anchors.set).toMatchObject({ source: 'approved', status: 'APPROVED', file: 'anchor-set.png', costUsd: null });
    const benchChannel = await db.channel.findUniqueOrThrow({ where: { slug: SAY_WHAT_BENCH_CHANNEL } });
    expect(benchChannel).toMatchObject({ name: 'Look benchmark (Say What?)', status: 'PAUSED', autonomyLevel: 'L0' });
    const guide = await getEffectiveGuide(db, benchChannel.id);
    expect(guide.version).toBe(2);
    expect(guide.content.visualStyle.anchors).toEqual({ character: r.anchors.character.assetId, set: r.anchors.set.assetId });
    expect(guide.content.visualStyle.promptFragment).toBe(CARTOON_STYLE_PACK.promptFragment);
    expect(guide.content.profile.visual).toMatchObject({ medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none', presence: 'presenter-only' });
    // The anchors are the production channel's own drawings, byte for byte.
    const production = await getEffectiveGuide(db, SAY_WHAT_CHANNEL.slug);
    for (const role of ['character', 'set'] as const) {
      const [mine, theirs] = await Promise.all([r.anchors[role].assetId!, production.content.visualStyle.anchors[role]!].map((id) => db.mediaAsset.findUniqueOrThrow({ where: { id } })));
      expect(mine!.channelId).toBe(benchChannel.id);
      expect(mine!.checksumSha256).toBe(theirs!.checksumSha256);
    }
    // Nothing is painted without an anchor (no candidate), and every prompt opens with the cartoon look.
    expect(images.painted.length).toBe(r.cast.length);
    expect(images.painted.every((p) => p.references >= 1)).toBe(true);
    expect(images.painted.every((p) => p.prompt.includes('giant round heads') || p.prompt.includes('cartoon'))).toBe(true);
    expect(images.painted.some((p) => /graphic.novel|cinematic|dramatic/i.test(p.prompt))).toBe(false);

    // ── The cast: groups as single people, the presenter never painted, a pose for what each person does ──
    const keys = (kind: string) => r.cast.filter((c) => c.kind === kind).map((c) => c.key).sort();
    expect(keys('character')).toEqual(['the-dancers-of-strasbourg-1', 'the-dancers-of-strasbourg-2', 'the-dancers-of-strasbourg-3', 'the-physician', 'the-seamstress', 'the-town-musician']);
    expect(keys('pose')).toEqual([
      'the-dancers-of-strasbourg-1/dancing',
      'the-dancers-of-strasbourg-2/dancing',
      'the-dancers-of-strasbourg-3/dancing',
      'the-physician/holding-paper',
      'the-physician/shrugging',
      'the-seamstress/dancing',
      'the-seamstress/exhausted',
      'the-town-musician/playing-fiddle',
      'the-town-musician/wiping-brow',
    ]);
    expect(keys('prop')).toEqual(['lost-wooden-clog', 'pair-of-small-red-shoes']);
    // Four places, four sets (the legend's insert card needs none).
    expect(keys('set')).toEqual(['set-a-physician-s-study', 'set-a-town-square-of-half-timbered-houses', 'set-a-wooden-stage-in-the-town', 'set-the-empty-chapel-of-a-saint-s']);
    expect(r.cast.every((c) => c.status === 'APPROVED')).toBe(true);
    expect(r.cast.map((c) => c.key).join(' ')).not.toMatch(/presenter/);
    expect(images.painted.every((p) => !/presenter|mascot|television/i.test(p.prompt))).toBe(true);
    // Each pose was painted by the pose painter from its character's base drawing (and the anchor), as its scene asked.
    const fiddle = images.painted.find((p) => p.prompt.includes('sawing at a fiddle tucked under his chin'))!;
    expect(fiddle.references).toBe(2);
    expect(fiddle.prompt).toContain('the same character as the first reference image');
    const poses = await db.castPose.findMany({ where: { character: { channelId: benchChannel.id }, status: 'APPROVED' }, include: { character: true } });
    expect(poses.map((p) => `${p.character.key}/${p.poseKey}`).sort()).toEqual(keys('pose'));
    expect(poses.find((p) => p.poseKey === 'holding-paper')!.description).toBe('holding a small sheet of paper up in both hands, squinting at it through his spectacles, one eyebrow raised');
    // The QA asked whether a picture could pass for the presenter; the judge saw the anchor.
    expect(ai.calls.some((c) => c.task === 'animation.cast-qa' && c.system.includes('resemblesPresenter'))).toBe(true);
    const judge = ai.calls.filter((c) => c.task === 'animation.look-judge');
    expect(judge).toHaveLength(2);
    expect(judge.every((c) => c.labels[0] === 'STYLE ANCHOR' && c.system.includes('The STYLE ANCHOR image is the approved look'))).toBe(true);
    expect(judge.every((c) => c.system.includes('sunburst insert card'))).toBe(true);
    // The judge is told what is the channel's own doing: the honesty label is required, and which scenes are graded for a time of day.
    expect(judge.every((c) => c.system.includes('- THE CORNER LABEL: ') && c.system.includes('It is REQUIRED: never ask to remove, move, shrink or restyle it, never call it a watermark'))).toBe(true);
    expect(judge.every((c) => c.system.includes('- TIME OF DAY: '))).toBe(true);
    const briefs = judge.flatMap((c) => c.user.split('\n')).filter((l) => /^- SH\d+/.test(l));
    expect(briefs.map((l) => [l.slice(2, 7), / \| time of day: (\w+) \(a colour grade over the scene\)/.exec(l)?.[1] ?? null])).toEqual([['SH001', null], ['SH002', null], ['SH003', 'night'], ['SH004', null], ['SH005', 'dusk']]);
    // A figure's QA is shown its face enlarged; a set's and an object's are not.
    const qa = ai.calls.filter((c) => c.task === 'animation.cast-qa');
    expect(qa.filter((c) => c.labels.includes('FACE CLOSE-UP'))).toHaveLength(keys('character').length + keys('pose').length);
    expect(qa.every((c) => c.labels.includes('FACE CLOSE-UP') === /^ITEM: a (character|pose) /.test(c.user))).toBe(true);

    // ── The files: the anchors, every cast picture (the poses among them), the sheet, the staging, the video ──
    expect(one.files).toEqual(expect.arrayContaining(['anchor-character.png', 'anchor-set.png', 'contact-sheet.png', 'silent.mp4', 'spec.json', 'staging.json', 'scores.json']));
    expect(one.files.filter((f) => f.startsWith('frames/'))).toHaveLength(SAY_WHAT_BENCH_SHOTS.length * 2);
    for (const c of r.cast) expect(one.files).toContain(c.file);
    expect(one.files).toEqual(expect.arrayContaining(['public/cast/characters/the-town-musician/playing-fiddle.png', 'public/cast/characters/the-seamstress/dancing.png', 'public/cast/characters/the-physician/holding-paper.png']));
    expect(one.files.some((f) => f.startsWith('rejected/') || f.includes('not-used'))).toBe(false);
    expect(one.scores).toMatchObject({ profile: 'say-what', channel: SAY_WHAT_BENCH_CHANNEL, guideVersion: 2, anchors: { character: { source: 'approved' } } });

    // ── The staging, as rendered: poses, devices, and where each object sits ──
    const staged = (id: string) => r.staging!.find((s) => s.shot === id)!;
    expect(r.staging!.map((s) => [s.shot, s.source, s.set])).toEqual([
      ['SH001', 'choreography', 'set-a-town-square-of-half-timbered-houses'],
      ['SH002', 'choreography', 'insert card'],
      ['SH003', 'choreography', 'set-the-empty-chapel-of-a-saint-s'],
      ['SH004', 'choreography', 'set-a-physician-s-study'],
      ['SH005', 'choreography', 'set-a-wooden-stage-in-the-town'],
    ]);
    expect(staged('SH001').actors.map((a) => [a.character, a.poses])).toEqual([
      ['the-seamstress', ['dancing', 'exhausted']],
      ['the-dancers-of-strasbourg-1', ['dancing']],
      ['the-dancers-of-strasbourg-2', ['dancing']],
      ['the-dancers-of-strasbourg-3', ['dancing']],
    ]);
    expect(staged('SH001').pops).toEqual(['STRASBOURG, 1518', '!!']);
    // The clog is shown large on its card, never over a street.
    expect(staged('SH002')).toMatchObject({ actors: [], props: [{ prop: 'lost-wooden-clog', height: 0.44, x: 0.5, y: 0.44, placement: 'rests' }], pops: ['THE LEGEND SAYS…', '15 A DAY?', '?'] });
    // The shoes rest on the step the set has (their bottom on its top edge), under a "?" (nobody is there to think: no bubble).
    expect(staged('SH003')).toMatchObject({ actors: [], props: [{ prop: 'pair-of-small-red-shoes', height: 0.11, x: 0.5, y: 0.745, placement: 'rests' }], pops: ['?'], shapes: [] });
    // The one thought bubble is the physician's, with his diagnosis in it.
    expect(staged('SH004')).toMatchObject({ actors: [{ character: 'the-physician', poses: ['holding-paper', 'shrugging'] }], props: [], pops: ['HOT BLOOD?', '!!'], shapes: ['bubble'] });
    expect(staged('SH005')).toMatchObject({ actors: [{ character: 'the-town-musician', poses: ['playing-fiddle', 'wiping-brow'] }, { character: 'the-seamstress', poses: ['dancing', 'exhausted'] }], pops: ['STILL DANCING!'] });
    // The prop precheck ran in the build and caught nothing: no object hangs over a place, none is larger than a prop can be.
    expect([...r.notes, ...r.staging!.flatMap((s) => s.notes)].filter((n) => /left out: it would hang|made smaller and set down/.test(n))).toEqual([]);
    expect(one.staging).toEqual(JSON.parse(JSON.stringify(r.staging)));
    // The spec that was rendered is that staging, with the channel's own render look and no bare stage.
    const scene = (id: string) => one.spec.scenes.find((s) => s.id === id)!;
    expect(scene('SH002')).toMatchObject({ template: 'stage', params: { set: { colour: '#f6c453', pattern: 'sunburst' }, actors: [] } });
    expect(scene('SH002').params.set!.background).toBeUndefined();
    for (const id of ['SH001', 'SH003', 'SH004', 'SH005']) expect(scene(id).params.set!.background, id).toMatch(/^cast\/sets\/set-/);
    expect(one.spec.style).toEqual(JSON.parse(JSON.stringify(guide.content.profile.visual.render)));
    expect(one.spec.style.motion ?? 'cartoon').toBe('cartoon');
    // One surfaces reading per set, kept on the set (the anchor's tavern is style only: never a stand-in set, so never read).
    expect(ai.calls.filter((c) => c.task === 'animation.set-surfaces')).toHaveLength(4);
    expect(one.files).not.toContain('public/cast/anchor/set.png');
    // Each set was asked for as its own place, with the anchor as a style swatch, and checked for being that place.
    const sets = images.painted.filter((p) => p.prompt.startsWith('background scene of ONE place: '));
    expect(sets).toHaveLength(4);
    expect(sets.every((p) => p.references === 1 && p.prompt.includes('The reference image is a DIFFERENT place, given ONLY for its drawing style'))).toBe(true);
    expect(ai.calls.some((c) => c.task === 'animation.cast-qa' && c.system.includes('- rightPlace (SETS ONLY, else null)'))).toBe(true);
    expect((await db.castSet.findFirstOrThrow({ where: { channelId: benchChannel.id, key: 'set-the-empty-chapel-of-a-saint-s' } })).surfaces).toEqual({ floorY: 0.9, surfaces: [{ label: 'a low stone step', y: 0.8, x0: 0.3, x1: 0.7 }] });

    // Every paid call went through the ledger, tagged with the run: the sets first, then people, poses and objects.
    const calls = await ledgerOf('run-1');
    expect(calls.filter((c) => c.kind === 'IMAGE')).toHaveLength(images.painted.length);
    expect(calls.filter((c) => c.kind === 'AI')).toHaveLength(ai.calls.length);
    expect((calls[0]!.request as { item: string }).item).toMatch(/^set:set-/);

    // ── A second run (to the cast): the same anchors and guide, no new version, no candidate ──
    const two = await bench(providers, { runId: 'run-2', until: 'cast' });
    expect(two.r.anchors.character).toMatchObject({ source: 'approved', assetId: r.anchors.character.assetId, file: 'anchor-character.png' });
    expect(two.r.anchors.set).toMatchObject({ source: 'approved', assetId: r.anchors.set.assetId });
    expect(two.r.guideVersion).toBe(2);
    expect(two.r.cast.map((c) => [c.kind, c.key, c.status])).toEqual(r.cast.map((c) => [c.kind, c.key, 'APPROVED']));
    expect((await ledgerOf('run-2')).some((c) => (c.request as { item?: string }).item?.startsWith('anchor:'))).toBe(false);

    // The production say-what channel is exactly as it was: its row, guide, cast and library.
    expect(await channelState(SAY_WHAT_CHANNEL.slug)).toEqual(before);
  });

  it("holds the look judge back from the start; at a tight cap the cast stops at what is left, and the run stops before rendering: a shot whose set could not be paid for is never shown in another shot's place", { timeout: 300_000 }, async () => {
    // A picture costs $0.001 and a vision check about $0.01, and the judge's estimate is held back: $0.03 is left.
    // The first sets and their checks fit; then the checks do not (pictures DRAFT, unchecked), then the pictures do
    // not (OVER_BUDGET; a pose whose character was never painted is MISSING). Say What?'s places are each story's
    // own, so the shots whose set was not painted and checked fail the run, with the reason; nothing is rendered,
    // and what was held back for the judge is not spent.
    const ai = new ScriptedVision(1e-6, 5e-6);
    const price = 0.001;
    const images = new RecordedImages(price);
    const judge = lookBenchJudgeEstimate({ providers: { ai }, profile: 'say-what' }).usd!;
    expect(judge).toBeGreaterThan(0.02);
    const cap = Math.ceil((judge + 0.03) * 1e4) / 1e4;
    const reports: LookBenchProgress[] = [];
    const failure = await bench({ ...createProviders(ALL_MOCK), ai, image: images }, { runId: 'capped', maxCostUsd: cap, onProgress: (p) => reports.push(p) }).then(
      () => null,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(NeverBlankError);
    const r = reports.at(-1)!;
    expect(r.anchors!.character).toMatchObject({ source: 'approved', status: 'APPROVED' });
    const tasks = ai.calls.map((c) => c.task);
    const checks = tasks.filter((t) => t === 'animation.cast-qa').length;
    expect(checks).toBeGreaterThan(0);
    // Only the cast was checked: no surfaces call, and the judge was never asked (nothing was rendered).
    expect(tasks).toEqual(Array.from({ length: checks }, () => 'animation.cast-qa'));
    const statuses = r.cast.map((c) => c.status);
    const draft = statuses.indexOf('DRAFT');
    const first = statuses.indexOf('OVER_BUDGET');
    expect(draft).toBe(checks);
    expect(first).toBeGreaterThan(draft);
    expect(statuses.slice(0, draft).every((s) => s === 'APPROVED')).toBe(true);
    expect(statuses.slice(draft, first).every((s) => s === 'DRAFT')).toBe(true);
    // Once the cast is refused, nothing more is painted: every item after the first refusal is refused too.
    expect(statuses.slice(first).every((s) => s === 'OVER_BUDGET' || s === 'MISSING')).toBe(true);
    expect(images.painted).toHaveLength(first);
    // The shots that cannot be shown: each one whose own set is not painted and checked, and the insert card without its clog.
    const statusOf = (kind: string, key: string) => r.cast.find((c) => c.kind === kind && c.key === key)?.status ?? 'MISSING';
    const setOf: Record<string, string> = { SH001: 'set-a-town-square-of-half-timbered-houses', SH003: 'set-the-empty-chapel-of-a-saint-s', SH004: 'set-a-physician-s-study', SH005: 'set-a-wooden-stage-in-the-town' };
    const expected = SAY_WHAT_BENCH_SHOTS.map((x) => x.key).filter((id) => (id === 'SH002' ? !['APPROVED', 'DRAFT'].includes(statusOf('prop', 'lost-wooden-clog')) : statusOf('set', setOf[id]!) !== 'APPROVED'));
    expect(expected.length).toBeGreaterThan(0);
    const shots = (failure as NeverBlankError).shots;
    expect(shots.map((x) => x.id)).toEqual(expected);
    for (const shot of shots) expect(shot.why).toMatch(/could not be had \(.+\), and a shot is never shown in another shot's place$/);
    expect(shots.some((x) => x.why.includes(`over the run's cap of $${cap}`))).toBe(true);
    expect(shots.filter((x) => x.id !== 'SH002' && statusOf('set', setOf[x.id]!) === 'DRAFT').every((x) => x.why.includes('its picture was not checked by the asset QA'))).toBe(true);
    expect(r.notes).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^the look judge's estimate \(\$[\d.]+\) was held back from the start/),
        expect.stringMatching(/vision check\(s\) of the anchors and cast were not made, so the pictures they were for are DRAFT: OVER_BUDGET/),
        expect.stringContaining('OVER_BUDGET, not painted'),
        (failure as NeverBlankError).message,
      ]),
    );
    // What was held back for the judge was not spent on the cast.
    expect(r.spentUsd).toBeLessThanOrEqual(cap - judge + 1e-9);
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

