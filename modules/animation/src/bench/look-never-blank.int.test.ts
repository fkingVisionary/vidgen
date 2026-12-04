import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { NeverBlankError } from '../stage/never-blank.ts';
import { runLookBench, type LookBenchOptions, type LookBenchProgress, type LookBenchResult } from './look.ts';

/**
 * Never blank, in the look bench (the run the first live test was): the
 * Say What? fixture with a scripted vision model that rejects the physician's
 * study as the style anchor's own place, as the live QA did. In a run that is not a mock (a priced image
 * provider) the set is painted three times, each attempt told why the last
 * one failed, and then the run stops before anything is rendered, naming the
 * shot and the reasons; the next run paints it again, told the stored
 * reasons. A mock run carries on and says what would have failed. The same
 * holds for a set that could not be had for any other reason (the provider
 * failed, its place was never checked) and for an insert card whose object
 * failed: Say What?'s places are each story's own, so a shot is never shown
 * in another shot's place. No paid call.
 */

const db = useTestDatabase();
const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const STUDY = 'set-a-physician-s-study';
const CHAPEL = 'set-the-empty-chapel-of-a-saint-s';
const STAGE = 'set-a-wooden-stage-in-the-town';
const CLOG = 'lost-wooden-clog';
const WHY = 'the walls are house fronts copied from the reference street';
/** What the QA's right-place check says in words (the anchors are style only). */
const WRONG_PLACE = "shows the style reference's own place (its room, buildings, furniture or layout) instead of the place described";

/** A vision model that passes every picture but the physician's study (while `rejectStudy`), and scores every scene 7. */
class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-7 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-7 }] };
  rejectStudy = true;
  /** The clog is drawn with a face (a prop's hard failure), every time. */
  rejectClog = false;
  /** The QA does not say whether the wooden stage shows its own place (null). */
  noAnswerForStage = false;
  /** Every task asked for, in order. */
  tasks: string[] = [];
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const user = req.messages.map((m) => m.content).join('\n');
    this.tasks.push(req.task);
    const qa = req.task === 'animation.cast-qa';
    const reject = this.rejectStudy && qa && /physician's study/i.test(user);
    const clog = this.rejectClog && qa && /lost wooden clog/i.test(user);
    const unanswered = this.noAnswerForStage && qa && /A wooden stage in the town square/i.test(user);
    const object =
      req.task === 'animation.look-judge'
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] })) }
        : req.task === 'animation.set-surfaces'
          ? { floorY: 0.9, surfaces: [] }
          : { singleFigure: !clog, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: unanswered ? null : !reject, matchesProportions: true, drawingDefects: [], issues: reject ? [WHY] : clog ? ['the clog has eyes and a mouth'] : [] };
    return { object: req.schema.parse(object), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 3000 }, { unit: 'OUTPUT_TOKENS', quantity: 100 }] } };
  }
}

/** The MOCK image provider recording its prompts; given a price it is a real (not MOCK) provider as far as the run can tell. */
class RecordedImages implements ImageProvider {
  private readonly inner = createProviders(ALL_MOCK).image;
  readonly info: ImageProvider['info'];
  readonly defaults: ImageProvider['defaults'];
  prompts: string[] = [];
  /** Prompts the provider refuses (a failure that a retry would not mend). */
  failOn: RegExp | null = null;
  constructor(private readonly usd: number | null) {
    this.info = usd === null ? this.inner.info : { kind: 'IMAGE', name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES', usdPerUnit: usd }] };
    this.defaults = usd === null ? this.inner.defaults : { model: 'fake' };
  }
  estimateCostUsd(req: { width: number; height: number; model?: string }) {
    return this.usd === null ? this.inner.estimateCostUsd(req) : { usd: this.usd, source: 'the test price' };
  }
  check() {
    return this.inner.check();
  }
  async generate(req: ImageRequest): Promise<ImageResult> {
    this.prompts.push(req.prompt);
    if (this.failOn?.test(req.prompt)) throw new ProviderError('fake-images', 'the picture service refused the request', false);
    const r = await this.inner.generate(req);
    return this.usd === null ? r : { ...r, costUsd: this.usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: this.usd } };
  }
}

/** In-memory storage that is not flagged MOCK: the library is kept between runs, as with real storage. */
function keptStorage(): MockStorageProvider {
  const s = new MockStorageProvider();
  Object.defineProperty(s, 'info', { value: { ...s.info, mock: false } });
  return s;
}

/** One run in a temp dir: its result or its error, and the files it left either way. */
async function bench(providers: ProviderSet, o: Partial<LookBenchOptions> = {}): Promise<{ r: LookBenchResult | null; error: unknown; files: string[]; spec: { scenes: { id: string; params: { set?: { background?: string } } }[] } | null }> {
  const outDir = await mkdtemp(join(tmpdir(), 'bench-never-blank-test-'));
  try {
    let r: LookBenchResult | null = null;
    let error: unknown = null;
    try {
      r = await runLookBench({ db, providers, outDir, profile: 'say-what', width: 320, height: 180, concurrency: 2, ...(browserExecutable ? { browserExecutable } : {}), ...o });
    } catch (err) {
      error = err;
    }
    const files = (await readdir(outDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => relative(outDir, join(e.parentPath, e.name)));
    const spec = files.includes('spec.json') ? JSON.parse(await readFile(join(outDir, 'spec.json'), 'utf8')) : null;
    return { r, error, files, spec };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

const paintedOf = async (runId: string, item: string) => (await db.providerCall.findMany({ where: { kind: 'IMAGE', request: { path: ['lookBench'], equals: runId } }, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }] })).filter((c) => (c.request as { item: string }).item === item);

describe('never blank in the look bench', () => {
  it('a run that is not a mock stops before rendering when a set fails its QA after its bounded repaints, with the reasons; the next run paints it again, told why', { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision();
    const images = new RecordedImages(0.001);
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: images };
    const reports: LookBenchProgress[] = [];

    const one = await bench(providers, { runId: 'blank-1', onProgress: (p) => reports.push(p) });
    expect(one.r).toBeNull();
    expect(one.error).toBeInstanceOf(NeverBlankError);
    const failure = one.error as NeverBlankError;
    expect(failure.shots).toEqual([{ id: 'SH004', shotKey: 'SH004', why: `its set ${STUDY} failed the asset QA after 3 attempt(s), each told what the one before was rejected for (${WRONG_PLACE}; ${WHY})` }]);
    expect(failure.message).toMatch(/^1 shot\(s\) cannot be shown, so nothing was rendered \(a blank card, a placeholder or another shot's place never reaches a video\): SH004: its set /);
    // Bounded: three pictures of the study, the second and third told what the one before was rejected for.
    const study = images.prompts.filter((p) => /physician's study/i.test(p));
    expect(study).toHaveLength(3);
    expect(await paintedOf('blank-1', `set:${STUDY}`)).toHaveLength(3);
    expect(study[0]).not.toContain('rejected because');
    for (const p of study.slice(1)) expect(p).toContain(`The previous attempt was rejected because: ${WRONG_PLACE}; ${WHY}. Avoid that this time`);
    // Nothing was rendered: no spec, no video, no frame. What failed is kept for review, never on the stage.
    expect(one.files.some((f) => f === 'silent.mp4' || f === 'spec.json' || f.startsWith('frames/'))).toBe(false);
    expect(one.files).toContain(`rejected/cast/sets/${STUDY}.png`);
    expect(one.files).not.toContain(`public/cast/sets/${STUDY}.png`);
    expect(one.files).toContain('contact-sheet.png');
    // The run stopped before the surfaces of its good sets were read: only the cast's checks were paid for.
    expect([...new Set(ai.tasks)]).toEqual(['animation.cast-qa']);
    // The run's record keeps the cast and the reason (what the API stores for a failed run).
    const last = reports.at(-1)!;
    expect(last.cast.find((c) => c.key === STUDY)).toEqual({ kind: 'set', key: STUDY, status: 'REJECTED', file: `rejected/cast/sets/${STUDY}.png` });
    expect(last.cast.filter((c) => c.status !== 'APPROVED').map((c) => c.key)).toEqual([STUDY]);
    expect(last.notes).toContain(failure.message);
    expect(await db.castSet.findFirstOrThrow({ where: { key: STUDY } })).toMatchObject({ status: 'REJECTED' });

    // The next run: everything approved is reused; the study alone is painted again, told the stored reasons.
    ai.rejectStudy = false;
    const before = images.prompts.length;
    const two = await bench(providers, { runId: 'blank-2', until: 'cast' });
    expect(two.error).toBeNull();
    expect(images.prompts.slice(before)).toHaveLength(1);
    expect(images.prompts[before]).toMatch(/physician's study/i);
    expect(images.prompts[before]).toContain(`. Fix: ${WRONG_PLACE}; ${WHY}`);
    expect(two.r!.cast.every((c) => c.status === 'APPROVED')).toBe(true);
    expect(two.files).toContain(`public/cast/sets/${STUDY}.png`);
  });

  it("a set the provider failed on, a set whose place was never checked and an insert card whose object failed each fail their shot: none is shown in another shot's place", { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision();
    ai.rejectStudy = false;
    ai.rejectClog = true;
    ai.noAnswerForStage = true;
    const images = new RecordedImages(0.001);
    images.failOn = /chapel of a saint's shrine/i;
    const providers: ProviderSet = { ...createProviders(ALL_MOCK), storage: keptStorage(), ai, image: images };
    const reports: LookBenchProgress[] = [];

    const one = await bench(providers, { runId: 'elsewhere-1', onProgress: (p) => reports.push(p) });
    expect(one.r).toBeNull();
    expect(one.error).toBeInstanceOf(NeverBlankError);
    const elsewhere = "a shot is never shown in another shot's place";
    expect((one.error as NeverBlankError).shots).toEqual([
      { id: 'SH002', shotKey: 'SH002', why: `the object of its insert card (${CLOG}) could not be had (failed the asset QA (not a single figure; the clog has eyes and a mouth)), and ${elsewhere}` },
      { id: 'SH003', shotKey: 'SH003', why: `its set ${CHAPEL} could not be had (the provider failed ([fake-images] the picture service refused the request)), and ${elsewhere}` },
      { id: 'SH005', shotKey: 'SH005', why: `its set ${STAGE} could not be had (its picture was not checked by the asset QA (the check was not made, or did not say whether it shows the right place)), and ${elsewhere}` },
    ]);
    // Nothing was rendered; what was painted is kept for review, apart from the stage.
    expect(one.files.some((f) => f === 'silent.mp4' || f === 'spec.json' || f.startsWith('frames/'))).toBe(false);
    expect(one.files).toContain(`rejected/cast/props/${CLOG}.png`);
    expect(one.files).toContain(`not-used/cast/sets/${STAGE}.png`);
    expect([...new Set(ai.tasks)]).toEqual(['animation.cast-qa']);
    expect(one.files.some((f) => f.startsWith('public/') && (f.includes(STAGE) || f.includes(CLOG) || f.includes(CHAPEL)))).toBe(false);
    const last = reports.at(-1)!;
    expect(last.cast.filter((c) => c.status !== 'APPROVED').map((c) => [c.kind, c.key, c.status])).toEqual(expect.arrayContaining([['set', CHAPEL, 'FAILED'], ['set', STAGE, 'DRAFT'], ['prop', CLOG, 'REJECTED']]));
    expect(last.notes).toContain(`set ${STAGE}: DRAFT, not checked for the place it shows, so it is not used (the next run paints it again)`);
    expect(last.notes).toContain((one.error as NeverBlankError).message);
    // The unchecked stage was painted once (an unanswered check is not a rejection: no repaint in the run).
    expect(images.prompts.filter((p) => /A wooden stage in the town square/i.test(p))).toHaveLength(1);

    // The next run, once the provider and the QA answer: the chapel and the stage are painted again; the clog, rejected
    // under this guide, is not (an object has no forced round), so its shot still fails, alone.
    images.failOn = null;
    ai.noAnswerForStage = false;
    const before = images.prompts.length;
    const two = await bench(providers, { runId: 'elsewhere-2' });
    expect(two.error).toBeInstanceOf(NeverBlankError);
    expect((two.error as NeverBlankError).shots.map((x) => x.id)).toEqual(['SH002']);
    const again = images.prompts.slice(before);
    expect(again.filter((p) => /chapel of a saint's shrine/i.test(p))).toHaveLength(1);
    expect(again.filter((p) => /A wooden stage in the town square/i.test(p))).toHaveLength(1);
    expect(again.filter((p) => /lost wooden clog/i.test(p))).toHaveLength(0);
  });

  it('a mock run carries on (its pictures are placeholders anyway), stands the shot in the nearest set and says what would have failed', { timeout: 120_000 }, async () => {
    const ai = new ScriptedVision();
    const one = await bench({ ...createProviders(ALL_MOCK), ai, image: new RecordedImages(null) }, { runId: 'blank-mock' });
    expect(one.error).toBeNull();
    const r = one.r!;
    expect(r.mock.image).toBe(true);
    expect(r.judged).toBe(true);
    expect(r.cast.find((c) => c.key === STUDY)).toMatchObject({ status: 'REJECTED', file: `rejected/cast/sets/${STUDY}.png` });
    expect(r.notes).toContain(`SH004: in a run that is not a mock this shot would fail and nothing would be rendered: its set ${STUDY} failed the asset QA after 3 attempt(s), each told what the one before was rejected for (${WRONG_PLACE}; ${WHY})`);
    // No bare stage even here: the scene stands in a set, and the rejected picture is never on it.
    const study = one.spec!.scenes.find((s) => s.id === 'SH004')!;
    expect(study.params.set!.background).toMatch(/^cast\/sets\/set-/);
    expect(study.params.set!.background).not.toContain(STUDY);
    expect(r.staging!.find((s) => s.shot === 'SH004')!.set).not.toBe(STUDY);
  });
});
