import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { CAST_DEFECTS_RULE } from '../stage/look.ts';
import { runLookBench, type LookBenchOptions, type LookBenchResult } from './look.ts';

/**
 * A drawing defect the look judge sees in a cast picture is cleaned by the
 * next run (the Say What? fixture, a scripted vision model, MOCK pictures at
 * a test price). In the second live look test the grey-bearded dancer of
 * SH001 (pose the-dancers-of-strasbourg-1/dancing) had two pupils in one
 * eye. The judge is told which cast pictures are on screen, names the defect
 * by its item, and the item is marked; the next run reuses the approved cast
 * and draws that one picture again, told the defect. A defect it cannot tie
 * to an item is a note with the item it most likely belongs to. No paid call.
 */

const db = useTestDatabase();
const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const DANCER = 'the-dancers-of-strasbourg-1/dancing';
const DEFECT = 'two pupils in one eye';

/** A vision model that passes every picture and scores every scene 8 (Say What?'s pass mark since SW-050); the judge answers the cast defects it is scripted to see. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-7 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-7 }] };
  /** Scene id → what the judge says of its cast. */
  sees: Record<string, { item: string; defect: string }[]> = {};
  judge: { system: string; user: string }[] = [];
  qaCalls = 0;
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const user = req.messages.map((m) => m.content).join('\n');
    if (req.task === 'animation.look-judge') this.judge.push({ system: req.system ?? '', user });
    if (req.task === 'animation.cast-qa') this.qaCalls++;
    const object =
      req.task === 'animation.look-judge'
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [], ...(this.sees[m[1]!] ? { castDefects: this.sees[m[1]!] } : {}) })) }
        : req.task === 'animation.set-surfaces'
          ? { floorY: 0.9, surfaces: [] }
          : { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse(object), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 3000 }, { unit: 'OUTPUT_TOKENS', quantity: 100 }] } };
  }
}

/** The MOCK image provider at a test price (a run that is not a mock), recording its prompts. */
class RecordedImages implements ImageProvider {
  private readonly inner = createProviders(ALL_MOCK).image;
  readonly info: ImageProvider['info'] = { kind: 'IMAGE', name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES', usdPerUnit: 0.001 }] };
  readonly defaults: ImageProvider['defaults'] = { model: 'fake' };
  prompts: string[] = [];
  estimateCostUsd() {
    return { usd: 0.001, source: 'the test price' };
  }
  check() {
    return this.inner.check();
  }
  async generate(req: ImageRequest): Promise<ImageResult> {
    this.prompts.push(req.prompt);
    const r = await this.inner.generate(req);
    return { ...r, costUsd: 0.001, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: 0.001 } };
  }
}

/** In-memory storage that is not flagged MOCK: the library is kept between runs, as with real storage. */
function keptStorage(): MockStorageProvider {
  const s = new MockStorageProvider();
  Object.defineProperty(s, 'info', { value: { ...s.info, mock: false } });
  return s;
}

async function bench(providers: ProviderSet, o: Partial<LookBenchOptions> = {}): Promise<{ r: LookBenchResult; scores: { castDefects?: unknown } }> {
  const outDir = await mkdtemp(join(tmpdir(), 'bench-cast-defects-test-'));
  try {
    const r = await runLookBench({ db, providers, outDir, profile: 'say-what', width: 320, height: 180, concurrency: 2, ...(browserExecutable ? { browserExecutable } : {}), ...o });
    return { r, scores: JSON.parse(await readFile(join(outDir, 'scores.json'), 'utf8')) };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

describe("the look judge's cast defects in the look bench", () => {
  it('the judge names a defect by its cast item, the item is marked, and the next run draws that one picture again, told the defect', { timeout: 240_000 }, async () => {
    const ai = new ScriptedVision();
    const images = new RecordedImages();
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: images };
    // The judge sees the dancer's two pupils (named by its item), and something it cannot tie to an item.
    ai.sees = { SH001: [{ item: `pose ${DANCER}`, defect: DEFECT }], SH004: [{ item: 'the old doctor', defect: 'an extra thumb' }] };

    const one = await bench(providers, { runId: 'defect-1' });
    expect(one.r.judged).toBe(true);
    // The scene is scored as the judge scored it: the defect is not a staging fault.
    expect(one.r.scenes.find((s) => s.id === 'SH001')).toMatchObject({ score: 8, ok: true });
    // The judge was told what a cast defect is, and which cast pictures are on screen in each scene.
    expect(ai.judge.length).toBeGreaterThan(0);
    for (const call of ai.judge) expect(call.system).toContain(CAST_DEFECTS_RULE);
    const lines = ai.judge.flatMap((c) => c.user.split('\n'));
    expect(lines.find((l) => l.startsWith('- SH001'))).toContain(`| cast on screen, left to right: both frames: pose the-seamstress/dancing, pose ${DANCER}, pose the-dancers-of-strasbourg-2/dancing, pose the-dancers-of-strasbourg-3/dancing`);
    expect(lines.find((l) => l.startsWith('- SH004'))).toContain('| cast on screen, left to right: frame 1: pose the-physician/holding-paper; frame 2: pose the-physician/shrugging');
    // Mapped and marked; the run's record and its notes say so.
    expect(one.r.castDefects).toEqual([{ scene: 'SH001', kind: 'pose', key: DANCER, defect: DEFECT, marked: true }]);
    expect(one.scores.castDefects).toEqual(one.r.castDefects);
    expect(one.r.notes).toContain(`SH001: the judge saw a drawing defect in pose ${DANCER} (${DEFECT}): marked, the next run that uses it draws it again, told so`);
    // What could not be mapped is only a note, with the items it most likely belongs to.
    expect(one.r.notes).toContain('SH004: the judge saw a drawing defect ("an extra thumb") in "the old doctor", which is no cast picture on screen in this scene (one of: pose the-physician/holding-paper, pose the-physician/shrugging): nothing was marked');
    const pose = async () => db.castPose.findFirstOrThrow({ where: { poseKey: 'dancing', character: { key: 'the-dancers-of-strasbourg-1' } } });
    const marked = await pose();
    expect(marked).toMatchObject({ status: 'APPROVED', qa: { lookDefects: [DEFECT] } });
    for (const key of ['the-physician']) for (const p of await db.castPose.findMany({ where: { character: { key } } })) expect(p.qa).not.toHaveProperty('lookDefects');

    // The next run reuses the approved cast and draws the marked pose again, and only it, told the defect.
    ai.sees = {};
    const [paintedBefore, checkedBefore] = [images.prompts.length, ai.qaCalls];
    const two = await bench(providers, { runId: 'defect-2' });
    expect(images.prompts.slice(paintedBefore)).toHaveLength(1);
    expect(images.prompts[paintedBefore]).toContain(`. Fix: a drawing defect seen on screen: ${DEFECT}`);
    expect(ai.qaCalls - checkedBefore).toBe(1);
    expect(two.r.notes).toContain(`pose ${DANCER}: drawn again for the drawing defect the look judge saw (${DEFECT})`);
    expect(two.r.cast.every((c) => c.status === 'APPROVED')).toBe(true);
    expect(two.r.castDefects).toEqual([]);
    const cleaned = await pose();
    expect(cleaned).toMatchObject({ id: marked.id, status: 'APPROVED' });
    expect(cleaned.spriteAssetId).not.toBe(marked.spriteAssetId);
    expect(cleaned.qa).not.toHaveProperty('lookDefects');
    expect(cleaned.qa).toMatchObject({ reviewNotes: [`a drawing defect seen on screen: ${DEFECT}`] });
  });
});
