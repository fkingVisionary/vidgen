import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { SAY_WHAT_CHANNEL, SAY_WHAT_NARRATOR, SAY_WHAT_NARRATOR_FRAMING, SAY_WHAT_NARRATOR_LIVING, SAY_WHAT_NARRATOR_MODES, resolveChannelConfig } from '@docengine/channel';
import { AnimationRenderReport, CARTOON_STYLE_PACK, type ChannelNarrator, NARRATOR_AWAY_REASONS, PRESENTER_HEAD_EXPRESSIONS, PRESENTER_MOUTH_KEYS, PRESENTER_POSE_FILES, RenderSpec, RenderStageParams, SCOPE_END, decodeMouthLevels, narratorTally, narratorZone, presenterMascotFilesIn } from '@docengine/core';
import { JobRunner, PostgresJobQueue, ProjectService, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { specFrames } from '@docengine/render';
import { createScriptStage } from '@docengine/script';
import { createStoryArchitectureStage, createStoryMiningStage } from '@docengine/story';
import { seedFakeDossier } from '@docengine/story/testing';
import { StoryboardService, createStoryboardStage, storyboardGate } from '@docengine/storyboard';
import { FakeStoryboardAI, acmeCatalog, cutPointsIn, fakeBeats } from '@docengine/storyboard/testing';
import { VoiceService, createVoiceStage, voiceGate } from '@docengine/voice';
import { describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../../test/helpers.ts';
import { seedSayWhat } from '../channel/say-what-seed.ts';
import { getEffectiveGuide, setProjectChannel } from '../channel/service.ts';
import { NARRATOR_DIR, createAnimationRenderStage } from '../stage/job.ts';
import { NARRATOR_LOOK_BLEED, narratorLookLine } from '../stage/look.ts';
import { NeverBlankError } from '../stage/never-blank.ts';
import type { ChoreographyOutput } from '../stage/schemas.ts';
import { AnimationService } from '../stage/service.ts';
import { LookBenchCapError, SAY_WHAT_BENCH_CHANNEL, SAY_WHAT_BENCH_SHOTS, lookBenchCapRefusal, lookBenchJudgeEstimate, runLookBench, type LookBenchOptions, type LookBenchProgress, type LookBenchResult } from './look.ts';

/**
 * The Say What? look bench: the Dancing Plague fixture on its own bench
 * channel in the channel's cut-out cartoon look, with the cartoon look's
 * approved anchor files, the fixture's direction (since SW-031: the story's
 * people in every shot, a pose for what each does, no words on the picture),
 * MOCK images and storage and a scripted vision
 * model (every picture passes its QA, every set has a low step to rest things
 * on, the look judge scores every scene 8, Say What?'s pass mark since SW-050), a real Remotion render at 320×180
 * and real ffmpeg frame sampling. No paid call. The production say-what
 * channel is seeded first and must come out exactly as it went in.
 *
 * The narrator on screen (SW-024, PRES-6): the bench channel follows the
 * channel's guide, so its judge is told he is intended, but the bench builds
 * its video itself and does not draw him (KNOWN_ISSUES KI-241). His run is
 * the last test here: a Say What? story through the animation render job,
 * on the channel's guide as the seed made it (no override), judged by a mock
 * look judge.
 */

const db = useTestDatabase();

/** The look judge's line for the guide's narrator, as lookSystemPrompt writes it (his corner as the guide draws him, KI-393). */
const lookLineOf = (n: ChannelNarrator) => `- ${narratorLookLine(n)}${n.bleed ? ` ${NARRATOR_LOOK_BLEED}` : ''}`;

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

/** A vision model that passes every picture (never the presenter) and scores every scene 8 (Say What?'s pass mark since SW-050) (USD per input and output token). */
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
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) }
        : req.task === 'animation.set-surfaces'
          ? { floorY: 0.9, surfaces: [{ label: 'a low stone step', y: 0.8, x0: 0.3, x1: 0.7 }] }
          : { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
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
  it("draws the fixture in the channel's cartoon look with its approved anchors, paints a pose for what each person does, and stages the story's people in every shot with no words on the picture (SW-031)", { timeout: 300_000 }, async () => {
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
    expect(guide.content.profile.visual).toMatchObject({ medium: 'cut-out cartoon', lighting: 'flat-even', shading: 'none', presence: 'presenter-only', narrator: SAY_WHAT_NARRATOR });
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
    // The later tale's teller and listeners and the shrine's priest are the story's people too (SW-031: people in every shot).
    expect(keys('character')).toEqual([
      'the-dancers-of-strasbourg-1',
      'the-dancers-of-strasbourg-2',
      'the-dancers-of-strasbourg-3',
      'the-listeners-at-the-market-1',
      'the-listeners-at-the-market-2',
      'the-listeners-at-the-market-3',
      'the-pamphlet-seller',
      'the-physician',
      'the-seamstress',
      'the-shrine-priest',
      'the-town-musician',
    ]);
    expect(keys('pose')).toEqual([
      'the-dancers-of-strasbourg-1/dancing',
      'the-dancers-of-strasbourg-1/taking-shoes',
      'the-dancers-of-strasbourg-1/worn-out',
      'the-dancers-of-strasbourg-2/dancing',
      'the-dancers-of-strasbourg-2/worn-out',
      'the-dancers-of-strasbourg-3/dancing',
      'the-dancers-of-strasbourg-3/worn-out',
      'the-listeners-at-the-market-1/gasping',
      'the-listeners-at-the-market-1/listening',
      'the-listeners-at-the-market-2/gasping',
      'the-listeners-at-the-market-2/listening',
      'the-listeners-at-the-market-3/doubtful',
      'the-listeners-at-the-market-3/listening',
      'the-pamphlet-seller/arms-wide',
      'the-pamphlet-seller/telling-tale',
      'the-physician/holding-paper',
      'the-physician/shrugging',
      'the-seamstress/dancing',
      'the-seamstress/exhausted',
      'the-shrine-priest/blessing',
      'the-shrine-priest/holding-out-shoes',
      'the-town-musician/playing-fiddle',
      'the-town-musician/wiping-brow',
    ]);
    // The red shoes are held in the priest's pose: no object stands alone.
    expect(keys('prop')).toEqual([]);
    // Five places, five sets: every shot shows its people in their place (no insert card).
    expect(keys('set')).toEqual(['set-a-market-corner-of-a-later', 'set-a-physician-s-study', 'set-a-town-square-of-half-timbered-houses', 'set-a-wooden-stage-in-the-town', 'set-the-chapel-of-a-saint-s-shrine']);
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
    // Since SW-031 an empty shot is told through its people (no insert card), and floating words are a defect.
    expect(judge.every((c) => !c.system.includes('sunburst insert card') && c.system.includes('- FLOATING WORDS are a defect on this channel'))).toBe(true);
    // The channel's guide has the narrator on screen, so the judge is told he is intended, in his corner as the guide
    // draws him (narratorLookLine, KI-393); the bench's own video does not draw him (KI-241): his look is judged on a
    // story render through the job (the last test).
    expect(judge.every((c) => c.system.includes(lookLineOf(guide.content.profile.visual.narrator!)))).toBe(true);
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
      ['SH002', 'choreography', 'set-a-market-corner-of-a-later'],
      ['SH003', 'choreography', 'set-the-chapel-of-a-saint-s-shrine'],
      ['SH004', 'choreography', 'set-a-physician-s-study'],
      ['SH005', 'choreography', 'set-a-wooden-stage-in-the-town'],
    ]);
    // People in every shot, and no words on the picture: no pops, no bubbles.
    for (const s of r.staging!) expect([s.shot, s.actors.length > 0, s.pops, s.shapes]).toEqual([s.shot, true, [], []]);
    expect(staged('SH001').actors.map((a) => [a.character, a.poses])).toEqual([
      ['the-seamstress', ['dancing', 'exhausted']],
      ['the-dancers-of-strasbourg-1', ['dancing']],
      ['the-dancers-of-strasbourg-2', ['dancing']],
      ['the-dancers-of-strasbourg-3', ['dancing']],
    ]);
    // The later tale, told: the pamphlet seller tells it to listeners, who gasp at it; one doubts it.
    expect(staged('SH002').actors.map((a) => [a.character, a.poses])).toEqual([
      ['the-pamphlet-seller', ['telling-tale', 'arms-wide']],
      ['the-listeners-at-the-market-1', ['listening', 'gasping']],
      ['the-listeners-at-the-market-2', ['listening', 'gasping']],
      ['the-listeners-at-the-market-3', ['listening', 'doubtful']],
    ]);
    // The worn-out dancers at the shrine as the priest holds out the red shoes.
    expect(staged('SH003').actors.map((a) => [a.character, a.poses])).toEqual([
      ['the-shrine-priest', ['holding-out-shoes', 'blessing']],
      ['the-dancers-of-strasbourg-1', ['worn-out', 'taking-shoes']],
      ['the-dancers-of-strasbourg-2', ['worn-out']],
      ['the-dancers-of-strasbourg-3', ['worn-out']],
    ]);
    expect(staged('SH003').props).toEqual([]);
    // The physician holds up his paper, then shrugs: no thought bubble with his diagnosis in it.
    expect(staged('SH004')).toMatchObject({ actors: [{ character: 'the-physician', poses: ['holding-paper', 'shrugging'] }], props: [] });
    expect(staged('SH005')).toMatchObject({ actors: [{ character: 'the-town-musician', poses: ['playing-fiddle', 'wiping-brow'] }, { character: 'the-seamstress', poses: ['dancing', 'exhausted'] }] });
    // The prop precheck ran in the build and caught nothing: no object hangs over a place, none is larger than a prop can be.
    expect([...r.notes, ...r.staging!.flatMap((s) => s.notes)].filter((n) => /left out: it would hang|made smaller and set down/.test(n))).toEqual([]);
    expect(one.staging).toEqual(JSON.parse(JSON.stringify(r.staging)));
    // The spec that was rendered is that staging, with the channel's own render look and no bare stage.
    const scene = (id: string) => one.spec.scenes.find((s) => s.id === id)!;
    for (const id of ['SH001', 'SH002', 'SH003', 'SH004', 'SH005']) {
      expect(scene(id).template, id).toBe('stage');
      expect(scene(id).params.set!.background, id).toMatch(/^cast\/sets\/set-/);
      expect(scene(id).params.pops, id).toEqual([]);
    }
    expect(one.spec.style).toEqual(JSON.parse(JSON.stringify(guide.content.profile.visual.render)));
    expect(one.spec).not.toHaveProperty('narrator');
    expect(one.spec.style.motion ?? 'cartoon').toBe('cartoon');
    // One surfaces reading per set, kept on the set (the anchor's tavern is style only: never a stand-in set, so never read).
    expect(ai.calls.filter((c) => c.task === 'animation.set-surfaces')).toHaveLength(5);
    expect(one.files).not.toContain('public/cast/anchor/set.png');
    // Each set was asked for as its own place, with the anchor as a style swatch, and checked for being that place.
    const sets = images.painted.filter((p) => p.prompt.startsWith('background scene of ONE place: '));
    expect(sets).toHaveLength(5);
    expect(sets.every((p) => p.references === 1 && p.prompt.includes('The reference image is a DIFFERENT place, given ONLY for its drawing style'))).toBe(true);
    expect(ai.calls.some((c) => c.task === 'animation.cast-qa' && c.system.includes('- rightPlace (SETS ONLY, else null)'))).toBe(true);
    // The reading records the picture it was read from (KI-788) and what else the scripted answer gave: no stretch of
    // floor for its people (KI-694), no other floors (KI-781), no solid things (KI-709).
    const chapel = await db.castSet.findFirstOrThrow({ where: { channelId: benchChannel.id, key: 'set-the-chapel-of-a-saint-s-shrine' }, include: { imageAsset: true } });
    expect(chapel.surfaces).toEqual({ floorY: 0.9, surfaces: [{ label: 'a low stone step', y: 0.8, x0: 0.3, x1: 0.7 }], keepClear: [], floors: [], solids: [], stand: null, from: chapel.imageAsset.storageKey }); // the cartoon's reading also maps painted vehicles (STAGE-1b): none here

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
    // A picture costs $0.001 and a set's vision check is estimated at about $0.013 (its QA asks about the objects drawn
    // wrong since QA 1.12), and the judge's estimate is held back: $0.018 is left (two pictures and one check, not two).
    // The first set and its check fit; then the checks do not (pictures DRAFT, unchecked), then the pictures do not
    // (OVER_BUDGET; a pose whose character was never painted is MISSING). Say What?'s places are each story's own
    // (since SW-031 every shot has its set: no insert card), so the shots whose set was not painted and checked fail
    // the run, with the reason; nothing is rendered, and what was held back for the judge is not spent.
    const ai = new ScriptedVision(1e-6, 5e-6);
    const price = 0.001;
    const images = new RecordedImages(price);
    const judge = lookBenchJudgeEstimate({ providers: { ai }, profile: 'say-what' }).usd!;
    expect(judge).toBeGreaterThan(0.02);
    const cap = Math.ceil((judge + 0.018) * 1e4) / 1e4;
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
    // The shots that cannot be shown: each one whose own set is not painted and checked.
    const statusOf = (kind: string, key: string) => r.cast.find((c) => c.kind === kind && c.key === key)?.status ?? 'MISSING';
    const setOf: Record<string, string> = { SH001: 'set-a-town-square-of-half-timbered-houses', SH002: 'set-a-market-corner-of-a-later', SH003: 'set-the-chapel-of-a-saint-s-shrine', SH004: 'set-a-physician-s-study', SH005: 'set-a-wooden-stage-in-the-town' };
    const expected = SAY_WHAT_BENCH_SHOTS.map((x) => x.key).filter((id) => statusOf('set', setOf[id]!) !== 'APPROVED');
    expect(expected.length).toBeGreaterThan(0);
    const shots = (failure as NeverBlankError).shots;
    expect(shots.map((x) => x.id)).toEqual(expected);
    for (const shot of shots) expect(shot.why).toMatch(/could not be had \(.+\), and a shot is never shown in another shot's place$/);
    expect(shots.some((x) => x.why.includes(`over the run's cap of $${cap}`))).toBe(true);
    expect(shots.filter((x) => statusOf('set', setOf[x.id]!) === 'DRAFT').every((x) => x.why.includes('its picture was not checked by the asset QA'))).toBe(true);
    expect(shots.some((x) => statusOf('set', setOf[x.id]!) === 'DRAFT')).toBe(true);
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


/**
 * The mock judge's run with the narrator on: the storyboard's planning calls and the animation's calls scripted (every
 * picture passes, every set has a floor, the look judge scores every scene 8 and finds nothing in his way), the
 * choreographer standing a trader in his corner with a pop low in it and a punch-in towards it (as one that ignored
 * the prompt's sentence would), so the code that keeps his corner clear has work to do.
 */
class NarratorRunAI extends FakeStoryboardAI {
  animationCalls: { task: string; system: string }[] = [];
  /** FIX-AT-SOURCE: the first look sees this drawing defect in the first scene's first cast picture (null: none). */
  defect: string | null = null;
  /** The cast pictures the look judge named a defect in ("pose bulb-trader/point"). */
  named: string[] = [];
  /** The re-check's user messages (each drawing's claims are in them). */
  rechecks: string[] = [];
  private looks = 0;

  override async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    if (!req.task.startsWith('animation.')) return super.generateObject(req);
    this.animationCalls.push({ task: req.task, system: req.system ?? '' });
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Haarlem, 1637',
        characters: [{ key: 'bulb-trader', name: 'A bulb trader', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a plump middle-aged man', costume: 'a brown coat, a white falling collar, brown breeches and a tall black hat', features: 'a forked beard and red cheeks', role: 'an anonymous trader', genericFigure: null }],
        props: [{ key: 'tulip-bulb', name: 'Tulip bulb', description: 'a single brown tulip bulb with a pale tip', reuse: false, sizeVsPerson: 0.12 }],
        sets: [{ key: 'quay-at-dusk', name: 'Quay', description: 'an empty canal quay with brick houses', reuse: false, shots: [first] }],
        unseen: [],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] });
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.95, surfaces: [] });
    // The re-check of a person's picture on its own: what it was told it has, it has (and nothing else).
    if (req.task === 'animation.cast-recheck') {
      this.rechecks.push(user);
      const labels = (req.messages[0]?.images ?? []).map((i) => (i.label ?? '').replace('DRAWING ', ''));
      return answer({ drawings: labels.map((drawing) => ({ drawing, otherThings: [], parts: { heads: 1, arms: 2, hands: 2, legs: 2, eyes: 2 }, drawingDefects: [], carries: [], seen: user.includes(`CLAIM for DRAWING ${drawing}:`) ? true : null })) });
    }
    if (req.task === 'animation.look-judge') {
      const first = this.looks++ === 0 && this.defect;
      return answer({
        scenes: [...user.matchAll(/^- (SH\d+)[^\n]*/gm)].map((m, i) => {
          const item = first && i === 0 ? /\b((?:pose|character) bulb-trader[^,;\s]*)/.exec(m[0])?.[1] : undefined;
          if (item) this.named.push(item);
          return { id: m[1]!, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [], ...(item ? { castDefects: [{ item, defect: this.defect }] } : {}) };
        }),
      });
    }
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
    const out: ChoreographyOutput = {
      scenes: shots.map((shot) => {
        const w = (i: number) => shot.words[Math.min(shot.words.length - 1, i)]!;
        return {
          shotKey: shot.key,
          set: 'quay-at-dusk',
          colour: '#f2d9a6',
          actors: [{ id: 'trader', character: 'bulb-trader', subjectKey: null, x: 0.16, height: 0.6, flip: false, enter: { at: w(0), from: 'none' }, exit: null, poses: [{ at: w(3), pose: 'point' }], talk: [{ from: w(1), to: w(5) }], hops: [w(6)], sizeGag: false }],
          props: [{ id: 'bulb', prop: 'tulip-bulb', height: 0.12, keys: [{ at: w(2), x: 0.6, y: -0.2, rotation: 0 }, { at: w(4), x: 0.62, y: 0.62, rotation: 90 }], arc: 60, landing: 'bounce', placement: 'moves' }],
          pops: [{ at: w(4), until: null, text: '!', x: 0.1, y: 0.8, size: 120, colour: null, rotation: -8 }],
          shapes: [],
          camera: [{ at: w(7), zoom: 1.3, x: 0.08, y: 0.05, ease: 'snap' }],
        };
      }),
      newCast: { characters: [], poses: [{ character: 'bulb-trader', pose: 'point', description: null }], props: [], sets: [] },
    };
    // Pops off (Say What?'s guide v6, SW-031): its answer schema has no pops field, so the scenes leave them out.
    if ((req.system ?? '').includes('NO WORDS ON THE PICTURE: the answer has no pops')) return answer({ ...out, scenes: out.scenes.map(({ pops: _pops, ...scene }) => scene) });
    return answer(out);
  }
}

/** Two beats: up to the first block's end, then to the end of the scope (two shots, one per beat). */
function twoBeats(prompt: string) {
  const all = fakeBeats(prompt);
  const ids = cutPointsIn(prompt);
  const firstEnd = ids.find((id) => id.endsWith(':end') && id !== ids[ids.length - 1]) ?? ids[Math.floor(ids.length / 2)]!;
  const [a] = all.beats;
  return { beats: [{ ...a!, from: ids[0]!, to: firstEnd }, { ...a!, from: firstEnd, to: SCOPE_END, title: 'The rest (test)' }], subjects: [] };
}

/**
 * A two-shot Say What? story (a 20-second opening audition, MOCK voice) through the render job on the channel's own
 * guide, as the seed makes it: the render's report and spec, and what the seed made.
 */
async function sayWhatStory(ai: NarratorRunAI) {
  ai.beats = twoBeats;
  const providers: ProviderSet = { ...createProviders(ALL_MOCK), ai };
  const catalog = acmeCatalog();
  const projects = new ProjectService({ db, gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog }) } });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: 3000, maxCharacters: 40_000 } });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects,
    providers,
    handlers: {
      ...createMockStageHandlers(),
      STORY_MINING: createStoryMiningStage(),
      STORY_ARCHITECTURE: createStoryArchitectureStage(),
      SCRIPT: createScriptStage(),
      VOICE: createVoiceStage({ concurrency: 2 }),
      STORYBOARD_PREVIEW: createStoryboardStage('STORYBOARD_PREVIEW', { catalog }),
      ANIMATION_RENDER: createAnimationRenderStage({ width: 640, height: 360, concurrency: 2, narrationAudio: (id) => voice.assemblyAudio(id), ...(browserExecutable ? { browserExecutable } : {}) }),
    },
    retryBaseDelayMs: 0,
  });
  const storyboards = new StoryboardService({ db, projects, catalog, realStage: true, planningCeilingUsd: 5, toJobView: (j) => j });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: 3, realStage: true });

  // Say What? as the seed makes it now: the narrator in its profile, nothing changed by the test.
  const seeded = await seedSayWhat(db, providers.storage, { voice: VOICE });
  if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
  const channelGuide = await getEffectiveGuide(db, seeded.channelId);
  // Guide v6 (SW-031): living, the lively mouth, bigger and a bit off the screen; and his modes (SW-042).
  expect(channelGuide.content.profile.visual.narrator).toEqual({ ...SAY_WHAT_NARRATOR, ...SAY_WHAT_NARRATOR_LIVING, modes: SAY_WHAT_NARRATOR_MODES });
  const guidesBefore = await db.channelStyleGuide.count({ where: { channelId: seeded.channelId } });

  // A two-shot storyboard of a 20-second opening audition (MOCK voice), then the project put in the channel (pinned to
  // its newest guide version, the one the seed made).
  const p = await projects.createProject({ ...tulipInput, targetMinutesMin: 2, targetMinutesMax: 4 }, 'test');
  await db.project.update({ where: { id: p.id }, data: { status: 'RESEARCH_COMPLETE', phaseSeq: 2 } });
  await seedFakeDossier(db, p.id);
  await projects.enqueueJob(p.id, { type: 'STORY_MINING' }, 'editor');
  await runner.drain();
  const pack = await db.storyPack.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  const six = ['The Semper Augustus price', 'The ruin that never happened', 'Proefman in court', 'The tavern colleges', 'Striped tulips', 'The courts step back'];
  await db.storyCandidate.updateMany({ where: { packId: pack.id }, data: { selected: false } });
  await db.storyCandidate.updateMany({ where: { packId: pack.id, title: { in: six } }, data: { selected: true } });
  ai.architectOptions = { secondsPerSequence: 30, composite: { name: 'Pieter Graanhout' } };
  await projects.enqueueJob(p.id, { type: 'STORY_ARCHITECTURE' }, 'editor');
  await runner.drain();
  await projects.recordApproval(p.id, { gate: 'STORY', decision: 'APPROVED' }, 'editor');
  await projects.generateScript(p.id, {}, 'editor');
  await runner.drain();
  await projects.recordApproval(p.id, { gate: 'SCRIPT', decision: 'APPROVED' }, 'editor');
  const { run: number } = await voice.createRun(p.id, { scope: { kind: 'AUDITION', seconds: 20 } }, 'editor');
  await runner.drain();
  const run = await db.voiceRun.findUniqueOrThrow({ where: { projectId_number: { projectId: p.id, number } } });
  await storyboards.generate(p.id, { narration: { runId: run.id }, selectionRevision: 0, confirm: true }, 'editor');
  await runner.drain();
  const board = await db.storyboard.findFirstOrThrow({ where: { projectId: p.id }, orderBy: { version: 'desc' } });
  await db.storyboard.update({ where: { id: board.id }, data: { status: 'APPROVED', decidedBy: 'editor', decidedAt: new Date() } });
  await setProjectChannel(db, p.id, seeded.channelId);
  expect(await resolveChannelConfig(db, p.id)).toMatchObject({ pinned: true, guide: { version: channelGuide.version }, profile: { visual: { narrator: SAY_WHAT_NARRATOR } } });

  const { render, job } = await animation.render(p.id, { storyboardId: board.id, version: board.version, confirm: true, maxCostUsd: 2 }, 'editor');
  await runner.drain();
  const done = await db.job.findUniqueOrThrow({ where: { id: job.id } });
  expect(done.error).toBeNull();
  expect(done.status).toBe('SUCCEEDED');
  const row = await db.animationRender.findUniqueOrThrow({ where: { id: render.id } });
  const spec = RenderSpec.parse(row.spec);
  const report = AnimationRenderReport.parse((await animation.get(render.id)).report);
  return { report, spec, seeded, channelGuide, guidesBefore };
}

describe("the narrator on: a Say What? story through the render job, on the channel's own guide (MOCK images, storage and voice, a mock look judge)", () => {
  it('draws him from the guide the seed made (no override): spec.narrator, report.presenter and the presenter check; the judge is told he is intended and finds nothing', { timeout: 900_000 }, async () => {
    const ai = new NarratorRunAI();
    const { report, spec, seeded, channelGuide, guidesBefore } = await sayWhatStory(ai);

    // spec.narrator: the profile's height, his whole vector set in the render's mascot folder, a mouth level a frame.
    const narrator = spec.narrator!;
    expect(narrator).toBeDefined();
    expect(narrator.height).toBe(SAY_WHAT_NARRATOR.height);
    expect({ scale: narrator.scale, bleed: narrator.bleed }).toEqual(SAY_WHAT_NARRATOR_FRAMING);
    expect(narrator.files).toEqual(presenterMascotFilesIn(NARRATOR_DIR));
    expect(decodeMouthLevels(narrator.mouth.levels).length).toBe(specFrames(spec));
    expect(narrator.windows.length).toBeGreaterThan(0);
    // The title card is a required step-aside; every window switches at a cut.
    const cuts = new Set([0, spec.durationMs, ...spec.scenes.slice(1).map((x) => x.startMs)]);
    for (const w of narrator.windows) expect([cuts.has(w.fromMs), cuts.has(w.toMs)]).toEqual([true, true]);
    expect(narrator.windows.some((w) => w.fromMs < spec.scenes[0]!.endMs)).toBe(false);

    // report.presenter: the channel's numbers, the tally of the spec's windows, no overlap, the mouth measured.
    const pr = report.presenter!;
    const tally = narratorTally(narrator.windows, spec.durationMs);
    expect(pr).toMatchObject({ target: SAY_WHAT_NARRATOR.targetCoverage, min: SAY_WHAT_NARRATOR.minCoverage, onMs: tally.onMs, awayMs: tally.awayMs, longestAwayMs: tally.longestAwayMs, overlaps: 0 });
    expect(pr.coverage).toBeCloseTo(tally.coverage, 3);
    expect(Object.keys(pr.away).sort()).toEqual([...NARRATOR_AWAY_REASONS].sort());
    expect(Object.values(pr.away).reduce((a, b) => a + b, 0)).toBe(pr.awayMs);
    expect(pr.longestAwayMs).toBeLessThanOrEqual(SAY_WHAT_NARRATOR.maxAwayMs);
    expect(typeof pr.mouthOffFrames).toBe('number');
    // The 'presenter' check: on screen over his floor, his corner clear.
    const check = report.checks.find((c) => c.name === 'presenter')!;
    expect(check).toMatchObject({ ok: pr.coverage >= pr.min && pr.overlaps === 0 });
    expect(check.detail).toMatch(/^on screen \d+% of the story \(target 75%, floor 60%\); .*0 overlap\(s\)/);
    // His whole vector set was fetched from the registry the seed filled.
    const mascot = (report.publicFiles ?? []).filter((f) => f.path.startsWith(`${NARRATOR_DIR}/`));
    expect(mascot).toHaveLength(1 + PRESENTER_HEAD_EXPRESSIONS.length + PRESENTER_POSE_FILES.length + PRESENTER_MOUTH_KEYS.length);
    // The trader the choreographer stood in his corner stands clear of his larger corner wherever he is on screen.
    const on = (x: { startMs: number; endMs: number }) => narrator.windows.some((w) => w.fromMs <= x.startMs && w.toMs >= x.endMs);
    const corner = narratorZone(narrator, spec.width / spec.height).reserved;
    expect(corner.x1).toBeCloseTo(0.242, 3);
    for (const x of spec.scenes.filter((y) => y.template === 'stage' && on(y))) expect(RenderStageParams.parse(x.params).actors[0]!.x, x.id).toBeGreaterThan(corner.x1);

    // The mock judge: told he is intended (and how to name him in the way), it scored every scene and found nothing,
    // so the render ran once (no NARRATOR: step-aside, no second render).
    const looks = ai.animationCalls.filter((c) => c.task === 'animation.look-judge');
    expect(looks.length).toBeGreaterThan(0);
    expect(looks.every((c) => c.system.includes(lookLineOf(channelGuide.content.profile.visual.narrator!)))).toBe(true);
    expect(report.look).toMatchObject({ ran: true, rounds: 1 });
    expect(Object.keys(report.stepsMs)).not.toContain('render.2');
    expect(pr.away.look).toBe(0);
    // The choreographer was told to keep his corner free.
    expect(ai.animationCalls.filter((c) => c.task === 'animation.choreograph').every((c) => c.system.includes('right of x 0.33'))).toBe(true);
    // Nothing of the channel's guide was changed to get here.
    expect(await db.channelStyleGuide.count({ where: { channelId: seeded.channelId } })).toBe(guidesBefore);
  });

  it("FIX-AT-SOURCE (SW-049): a drawing defect the look judge sees on the stills is checked on the picture alone, drawn again before the video, its scenes looked at once more, and the video rendered once", { timeout: 900_000 }, async () => {
    const ai = new NarratorRunAI();
    ai.defect = 'a helicopter drawn beside him';
    const { report, seeded } = await sayWhatStory(ai);
    // The first look named a picture of the trader in the first scene; the re-check was told what was seen, and saw it.
    expect(ai.named).toHaveLength(1);
    const item = ai.named[0]!;
    const [kind, key] = item.split(' ') as ['pose' | 'character', string];
    expect(ai.rechecks).toHaveLength(1);
    expect(ai.rechecks[0]).toContain(ai.defect);
    expect(report.castRecheck).toMatchObject({ checked: 1, unchecked: 0, failed: [{ kind, key }] });
    // Drawn again in this render, told so; every scene that showed it looked at again before the video.
    const notes = report.look!.notes.join('\n');
    expect(notes).toContain(`the judge saw a drawing defect in ${item} (${ai.defect}): drawn again before the video, told so`);
    expect(report.newCast.filter((c) => c.kind === kind && c.key === key)).toHaveLength(2);
    expect(report.look).toMatchObject({ ran: true, rounds: 2, ok: true });
    expect(ai.animationCalls.filter((c) => c.task === 'animation.look-judge').length).toBeGreaterThanOrEqual(2);
    // The video was rendered once, after the fixes.
    expect(Object.keys(report.stepsMs)).toEqual(expect.arrayContaining(['look', 'render', 'mix']));
    expect(Object.keys(report.stepsMs)).not.toContain('render.2');
    // The library keeps the new picture, unmarked and checked under the current re-check.
    const character = await db.castCharacter.findFirstOrThrow({ where: { channelId: seeded.channelId, key: key.split('/')[0]! } });
    const row = kind === 'pose' ? await db.castPose.findFirstOrThrow({ where: { characterId: character.id, poseKey: key.split('/')[1]! } }) : character;
    expect(row.status).toBe('APPROVED');
    expect(row.qa).not.toHaveProperty('lookDefects');
  });
});
