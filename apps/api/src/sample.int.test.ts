import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SAY_WHAT_CAPTION_LOOK, SAY_WHAT_CHANNEL } from '@docengine/channel';
import { SOUND_PREVIEW_CAP_USD, createAnimationRenderStage, getEffectiveGuide, seedAnimationLibrary, seedSayWhat, type SampleView, type SoundPreviewView } from '@docengine/animation';
import { HISTORY_ECONOMICS_CHANNEL, honestyLabelsOf } from '@docengine/core';
import { TITLE_PREVIEW_CAP_USD, createEpisodeFrameRenderStage } from '@docengine/episode-media';
import { EVENT, JobRunner, PostgresJobQueue, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, ProviderError, buildAssetKey, createProviders, fileStorage, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';
import type { TitlePreviewView } from './title-preview.ts';

/**
 * A channel's sample through its routes (SAMPLE-1), on MOCK voice and storage, a scripted AI that is not MOCK (so the
 * real ANIMATION_RENDER stage runs it) and priced fake images: the 202, the progress line while it runs, the finished
 * video streamed with ranges, the narrator in it, its captions, its spend inside the cap and labelled in the ledger;
 * one sample at a time, a double tap starting one, the 409 while any render runs, a cap above the server's limit
 * refused. No paid call is made.
 *
 * SAMPLE_OUT_DIR (optional, for a person looking at it): the run renders at 1280×720 and writes the video and the
 * page's three readings (before, running, done) there.
 */

const db = useTestDatabase();
const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const OUT = process.env.SAMPLE_OUT_DIR;
const VOICE = { model: 'test-voice-model', outputFormat: 'mp3_44100_128' };

/** Up to four heard words around the i-th, as the choreographer quotes them for an effect's cue (SOUND-3). */
const cueAt = (heard: readonly { text: string }[], i: number) =>
  heard
    .slice(Math.max(0, Math.min(i, heard.length - 1) - 2), Math.min(i, heard.length - 1) + 2)
    .map((h) => h.text)
    .join(' ') || 'the dancers';

/** The vision model the picture checks and the look judge are asked for (ANIMATION_QA_MODEL), as a deployment sets one. */
const VISION_MODEL = 'fake-vision';

/**
 * The animation's calls scripted (every picture passes, every set has a floor, the look judge scores every scene 8),
 * priced in two tiers as a deployment's are (KI-903): the staging model's price for a call that names no model, and a
 * small vision model's for the picture checks. With one price for every call a five-shot sample's estimate, which counts
 * a check for each of the 45 pictures it may draw, passed its own $3 limit and the sample was refused before the tap.
 */
class SampleAI implements AIProvider {
  readonly info: AIProvider['info'] = {
    kind: 'AI',
    name: 'fake-ai',
    mock: false,
    rates: [
      { provider: 'fake-ai', unit: 'INPUT_TOKENS', usdPerUnit: 3e-6 },
      { provider: 'fake-ai', unit: 'OUTPUT_TOKENS', usdPerUnit: 1.5e-5 },
      { provider: 'fake-ai', model: VISION_MODEL, unit: 'INPUT_TOKENS', usdPerUnit: 1e-7 },
      { provider: 'fake-ai', model: VISION_MODEL, unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-7 },
    ],
  };
  tasks: string[] = [];

  async generateText(): Promise<never> {
    throw new ProviderError('fake-ai', 'a sample makes no text call', false);
  }

  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.tasks.push(req.task);
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: req.model ?? 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Strasbourg, 1518',
        characters: [{ key: 'dancer', name: 'A dancing woman', subjectKey: null, alsoPlays: [], basis: 'GENERIC', reuse: false, description: 'a thin woman in her thirties', costume: 'a plain grey kirtle, a white apron and a linen coif', features: 'a long nose and wide tired eyes', role: 'the first dancer', genericFigure: null }],
        props: [{ key: 'red-shoes', name: 'Red shoes', description: 'a pair of plain red leather shoes', reuse: false, sizeVsPerson: 0.1 }],
        sets: [{ key: 'strasbourg-street', name: 'Street', description: 'a narrow street of timber-framed houses', reuse: false, shots: [first] }],
        unseen: [],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] });
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.92, surfaces: [] });
    if (req.task === 'animation.look-judge') return answer({ scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    if (req.task !== 'animation.choreograph') throw new ProviderError('fake-ai', `unexpected task ${req.task}`, false);
    // Asked for the sound (a channel with sound effects): the street's ambience and the dancers' feet on the cobbles.
    const sound = (req.system ?? '').includes('THE SOUND\n');
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => {
      const heard = [.../words heard \(id text\): ([^\n]*)/.exec(m[2]!)?.[1]?.matchAll(/\b(w\d+) (\S+)/g) ?? []].map((w) => ({ id: w[1]!, text: w[2]! }));
      return { key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]), heard };
    });
    // Pops off (Say What?'s guide v6, SW-031): its answer schema has no pops field, so the scene leaves them out.
    const popsOff = (req.system ?? '').includes('NO WORDS ON THE PICTURE: the answer has no pops');
    return answer({
      scenes: shots.map((shot) => {
        const w = (i: number) => shot.words[Math.min(shot.words.length - 1, i)]!;
        return {
          shotKey: shot.key,
          set: 'strasbourg-street',
          colour: '#e9d3a8',
          actors: [{ id: 'dancer', character: 'dancer', subjectKey: null, x: 0.42, height: 0.62, flip: false, enter: { at: w(0), from: 'none' }, exit: null, poses: [{ at: w(3), pose: 'point' }], talk: [], hops: [w(2), w(5)], sizeGag: false }],
          props: [{ id: 'shoes', prop: 'red-shoes', height: 0.1, keys: [{ at: w(1), x: 0.6, y: -0.2, rotation: 0 }, { at: w(4), x: 0.62, y: 0.62, rotation: 90 }], arc: 60, landing: 'bounce', placement: 'moves' }],
          ...(popsOff ? {} : { pops: [{ at: w(4), until: null, text: '!', x: 0.3, y: 0.3, size: 110, colour: null, rotation: -8 }] }),
          shapes: [],
          camera: [],
          // SOUND-3: the stamping quotes the words it sits on (its cue), as the sound paragraph asks.
          ...(sound ? { sound: { ambience: 'a crowded street in a late medieval town, murmuring onlookers', effects: [{ cue: cueAt(shot.heard, 4), what: 'bare feet stamping on cobbles', at: shot.heard[Math.min(shot.heard.length - 1, 4)]?.id ?? w(4), length: 'short' as const }] } } : {}),
        };
      }),
      newCast: { characters: [], poses: [{ character: 'dancer', pose: 'point', description: null }], props: [], sets: [] },
    });
  }
}

/** The MOCK image provider's pictures, charged like a real one. */
class PricedImages implements ImageProvider {
  private readonly inner = createProviders(ALL_MOCK).image;
  readonly info: ImageProvider['info'];
  readonly defaults: ImageProvider['defaults'] = { model: 'fake' };
  constructor(private readonly usd: number) {
    this.info = { kind: 'IMAGE', name: 'fake-images', mock: false, rates: [{ provider: 'fake-images', model: 'fake', unit: 'IMAGES', usdPerUnit: usd }] };
  }
  estimateCostUsd() {
    return { usd: this.usd, source: 'the test price' };
  }
  check() {
    return this.inner.check();
  }
  async generate(req: ImageRequest): Promise<ImageResult> {
    const r = await this.inner.generate(req);
    return { ...r, costUsd: this.usd, meta: { provider: 'fake-images', model: 'fake', mock: false, usage: [{ unit: 'IMAGES', quantity: 1 }], actualCostUsd: this.usd } };
  }
}

let open: { app: FastifyInstance; c: AppContainer }[] = [];
afterEach(async () => {
  for (const { app, c } of open) {
    await app.close();
    await c.close();
  }
  open = [];
});

async function start(o: { mockAI?: boolean; lane?: 'production' } = {}) {
  // Sounds shared across videos (SFX_REUSE_ACROSS_VIDEOS): the setting reaches a sample's render as it does a storyboard's.
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ANIMATION_MAX_COST_USD: '5', ANIMATION_QA_MODEL: VISION_MODEL, SFX_REUSE_ACROSS_VIDEOS: 'true', WORKER_LANE: o.lane });
  const base = createProviders(ALL_MOCK);
  const ai = new SampleAI();
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: { ...base, ...(o.mockAI ? {} : { ai, image: new PricedImages(0.02) }) } });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, headers?: Record<string, string>) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), ...(headers ? { headers } : {}) });
  const view = async (ref: string) => {
    const res = await call('GET', `/api/channels/${ref}/sample`);
    expect(res.statusCode).toBe(200);
    return res.json<SampleView>();
  };
  // The worker's render stage at a small size (the container's renders full HD); the sample's narration is its own.
  const size = OUT ? { width: 1280, height: 720 } : { width: 640, height: 360 };
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects: c.projects,
    providers: c.providers,
    handlers: { ...createMockStageHandlers(), ANIMATION_RENDER: createAnimationRenderStage({ ...size, concurrency: 2, narrationAudio: (id) => c.voice.assemblyAudio(id), sfxReuseAcrossVideos: env.SFX_REUSE_ACROSS_VIDEOS, qaModel: VISION_MODEL, ...(browserExecutable ? { browserExecutable } : {}) }) },
    retryBaseDelayMs: 0,
  });
  return { c, ai, call, view, runner };
}

const dump = async (name: string, data: unknown) => {
  if (!OUT) return;
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, name), typeof data === 'string' || data instanceof Uint8Array ? data : JSON.stringify(data, null, 2));
};

describe("a channel's sample, through its routes (MOCK voice, storage and images, a scripted AI)", () => {
  it('preview lane admits one sample beside a render only with a healthy dedicated worker', { timeout: 120_000 }, async () => {
    const s = await start({ lane: 'production' });
    const seeded = await seedSayWhat(db, s.c.providers.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(seeded.reason);
    const ref = SAY_WHAT_CHANNEL.slug;
    const request = (maxCostUsd = 5) => s.call('POST', `/api/channels/${ref}/sample`, { maxCostUsd });
    const film = await s.c.projects.createProject({ ...tulipInput, title: 'Unreleased production' }, 'test');
    const render = await db.job.create({ data: { projectId: film.id, type: 'ANIMATION_RENDER', phaseSeq: 0, input: { storyboardId: 'full' } } });
    expect(await s.c.queue.claim('film')).toMatchObject({ id: render.id });
    expect((await request()).json()).toMatchObject({ error: 'BLOCKED', message: expect.stringMatching(/offline/) });
    await db.studioHeartbeat.create({ data: { id: 'preview:1', role: 'preview', startedAt: new Date(0), seenAt: new Date(0) } });
    expect((await s.view(ref)).refused).toMatch(/offline/);
    await db.studioHeartbeat.update({ where: { id: 'preview:1' }, data: { seenAt: new Date() } });
    const view = await s.view(ref);
    expect([null, 'OVER_CAP']).toContain(view.refusedCode);
    expect(view.sample).toBeNull();
    expect(JSON.stringify(view)).not.toContain(film.title);
    expect((await request(0.01)).json()).toMatchObject({ error: 'OVER_CAP' });
    const taps = await Promise.all([request(), request()]);
    expect(taps.map((t) => t.statusCode).sort()).toEqual([202, 409]);
    expect(taps.find((t) => t.statusCode === 409)!.json()).toMatchObject({ error: 'SAMPLE_RUNNING' });
    expect(taps.map((t) => t.body).join('')).not.toContain(film.title);
    expect(await s.c.queue.claim('film')).toBeNull();
    const claimed = await new PostgresJobQueue(db, 'preview').claim('preview');
    expect(claimed).toMatchObject({ type: 'ANIMATION_RENDER', input: { sample: { channelId: seeded.channelId } } });
    expect(await db.job.findUnique({ where: { id: render.id } })).toMatchObject({ lockedBy: 'film', attempts: 1, status: 'RUNNING' });
    expect(await db.providerCall.count()).toBe(0);
  });

  it('202, its progress while it runs, then DONE with a streamed video, the narrator, captions and a spend inside the cap; one at a time; a double tap starts one', { timeout: 900_000 }, async () => {
    const s = await start();
    const seeded = await seedSayWhat(db, s.c.providers.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const guidesBefore = await db.channelStyleGuide.count({ where: { channelId: seeded.channelId } });
    const ref = SAY_WHAT_CHANNEL.slug;

    // Before the tap: the cap ($3, at most the server's $5), the estimate by provider, nothing in the way, no sample yet.
    const before = await s.view(ref);
    await dump('view-before.json', before);
    expect(before).toMatchObject({ channel: { slug: ref }, cap: { defaultUsd: 3, maxUsd: 5 }, refused: null, refusedCode: null, sample: null, mock: { ai: false, image: false, voice: true, storage: true } });
    const e = before.estimate!;
    expect(e).toMatchObject({ fixture: 'dancing-plague', story: 'The Dancing Plague', narrator: true, shots: 5, usd: { voice: 0 } });
    expect(e.usd.ai).toBeGreaterThan(0);
    expect(e.usd.images).toBeGreaterThan(0);
    expect(e.usd.total).toBeGreaterThan(0);
    expect(e.usd.total).toBeLessThanOrEqual(3);
    expect(e.characters).toBeGreaterThan(250);
    expect(e.notes).toContain(`MOCK voice: placeholder audio in place of ${e.voice}`);

    // A double tap: one sample starts (202), the other tap is told one is already being made (409).
    const taps = await Promise.all([s.call('POST', `/api/channels/${ref}/sample`, {}), s.call('POST', `/api/channels/${ref}/sample`, {})]);
    expect(taps.map((t) => t.statusCode).sort()).toEqual([202, 409]);
    const started = taps.find((t) => t.statusCode === 202)!.json<SampleView>();
    expect(taps.find((t) => t.statusCode === 409)!.json()).toEqual({ error: 'SAMPLE_RUNNING', message: 'A sample is already being made. Wait for it to finish: one sample at a time.' });
    expect(started.sample).toMatchObject({ status: 'QUEUED', fixture: 'dancing-plague', story: 'The Dancing Plague', maxCostUsd: 3, requestedBy: 'dashboard', spentUsd: 0, result: null, error: null });
    expect(started.sample!.estimateUsd).toBeCloseTo(e.usd.total!, 6);
    expect(started).toMatchObject({ refused: 'A sample is already being made. Wait for it to finish: one sample at a time.', refusedCode: 'SAMPLE_RUNNING' });
    const jobs = await db.job.findMany({ where: { type: 'ANIMATION_RENDER' } });
    expect(jobs).toHaveLength(1);
    const sampleId = started.sample!.id;

    // One at a time: a later tap is refused while it is queued.
    const third = await s.call('POST', `/api/channels/${ref}/sample`, { maxCostUsd: 2 });
    expect(third.statusCode).toBe(409);
    expect(third.json()).toMatchObject({ error: 'SAMPLE_RUNNING' });

    // The sample's project: archived from the start, in the channel, pinned to no guide version, marked a sample.
    const project = await db.project.findUniqueOrThrow({ where: { id: jobs[0]!.projectId } });
    expect(project).toMatchObject({ channelId: seeded.channelId, channelGuideId: null, slug: `sample-${ref}`, title: 'The Dancing Plague', workingTitle: 'A 30-second sample', metadata: { sample: { channelId: seeded.channelId } } });
    expect(project.archivedAt).not.toBeNull();

    // The worker runs it; meanwhile the page reads its progress line.
    let running: SampleView | null = null;
    let finished = false;
    const drained = s.runner.drain().finally(() => (finished = true));
    const seen = new Set<string>();
    while (!finished) {
      const v = await s.view(ref);
      if (v.sample?.status === 'RUNNING' && v.sample.progress) {
        seen.add(v.sample.progress.message);
        // Kept for the page's picture: a reading in the middle of the render, else the first one with a line.
        if (!running || (/^Rendering: [4-6]0%/.test(v.sample.progress.message) && !/^Rendering: [4-6]0%/.test(running.sample!.progress!.message))) running = v;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    await drained;
    expect(running, `progress seen: ${[...seen].join(' | ')}`).not.toBeNull();
    await dump('view-running.json', running);
    expect(running!.sample).toMatchObject({ status: 'RUNNING', result: null });
    // Every line it said, in order: the sample and its voice, the narration made, then the render's own lines.
    const lines = (await db.projectEvent.findMany({ where: { jobId: jobs[0]!.id, type: EVENT.JOB_PROGRESS }, orderBy: { createdAt: 'asc' } })).map((x) => x.message);
    expect(lines[0]).toMatch(/^A sample of say-what \(guide v\d+\): "The Dancing Plague", narrated with .+ \(MOCK voice: placeholder audio\); cap \$3$/);
    // The sample reads the channel's newest guide, whose honesty labels are spoken since SW-039: no "A later tale" tag.
    const newest = await getEffectiveGuide(db, seeded.channelId);
    expect(lines[0]).toContain(`(guide v${newest.version})`);
    expect(honestyLabelsOf(newest.content.profile)).toBe('spoken');
    expect(lines.findIndex((m) => /^Narrating the sample with .+: take 1 of \d+ \(\d+ characters\)$/.test(m))).toBeGreaterThan(0);
    expect(lines).toContainEqual(expect.stringMatching(/^Narration made: \d+\.\d s in \d+ take\(s\), \d+ characters$/));
    expect(lines).toContainEqual(expect.stringMatching(/^Choreographing section /));
    expect(lines).toContainEqual(expect.stringMatching(/^Rendering: \d+%/));

    const done = await s.view(ref);
    await dump('view-done.json', done);
    const job = await db.job.findUniqueOrThrow({ where: { id: jobs[0]!.id } });
    expect(job.error).toBeNull();
    expect(job.status).toBe('SUCCEEDED');
    const sample = done.sample!;
    expect(sample).toMatchObject({ id: sampleId, status: 'DONE', error: null });
    expect(sample.progress!.message).toMatch(/^animation render summary: the sample → /);
    const r = sample.result!;
    expect(r.videoUrl).toBe(`/api/media/${r.assetId}`);
    expect(r.durationSec).toBeGreaterThan(10);
    expect(r.durationSec).toBeLessThan(40);

    // The narrator in the spec, on screen over his floor; the look scores; the captions; the music (none: no track).
    expect(job.result).toMatchObject({ sampleId, narrator: true, assetId: r.assetId });
    expect(r.narrator).not.toBeNull();
    expect(r.narrator!.coverage).toBeGreaterThanOrEqual(r.narrator!.min);
    expect(r.narrator!.ok).toBe(true);
    expect(r.look).toMatchObject({ ran: true, ok: true });
    expect(r.look.scenes.length).toBeGreaterThan(0);
    expect(r.captions).not.toBeNull();
    expect(r.captions!.words).toBeGreaterThan(40);
    // Drawn in the channel's caption look (SW-041): what the owner judges on the sample is what an episode burns in.
    expect(r.captions).toMatchObject({ style: 'bold', look: SAY_WHAT_CAPTION_LOOK });
    expect(r.music.played).toBe(e.eligibleTracks > 0);
    expect(r.checks.find((c) => c.name === 'presenter')).toMatchObject({ ok: true });
    expect(r.checks.find((c) => c.name === 'probe')).toMatchObject({ ok: true });
    // The channel's sound effects (its guide has them): placed, mixed under the rule, measured; the sounds kept in the shared library.
    expect(r.checks.find((c) => c.name === 'sfx-levels')).toMatchObject({ ok: true, detail: expect.stringMatching(/^\d+ effect\(s\) keep the rule: /) });
    expect(r.checks.find((c) => c.name === 'sfx')).toMatchObject({ ok: true, detail: expect.stringMatching(/\d+ generated, \d+ reused/) });
    const sfx = (job.result as { report: { sfx?: { generated: number; placed: unknown[]; beds: number; spots: number } } }).report.sfx!;
    expect(sfx.generated).toBeGreaterThan(0);
    expect(sfx.placed.length).toBeGreaterThan(0);
    const sounds = await db.mediaAsset.findMany({ where: { kind: { in: ['AMBIENCE', 'SFX'] } } });
    expect(sounds.length).toBe(sfx.generated);
    expect(sounds.every((a) => a.projectId === null && a.channelId === null && (a.metadata as { reuse?: string; sfxRender?: string }).reuse === 'across-videos' && (a.metadata as { sfxRender?: string }).sfxRender === sampleId)).toBe(true);

    // The spend: inside the cap, by provider, every call of the job labelled a sample in the ledger (the voice's included).
    expect(r.costs.ceilingUsd).toBe(3);
    expect(r.costs.spentUsd).toBeGreaterThan(0);
    expect(r.costs.spentUsd).toBeLessThanOrEqual(3);
    expect(sample.spentUsd).toBe(r.costs.spentUsd);
    expect(r.costs.aiUsd).toBeGreaterThan(0);
    expect(r.costs.imagesUsd).toBeGreaterThan(0);
    const calls = await db.providerCall.findMany({ where: { jobId: job.id } });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((x) => (x.request as { sample?: string } | null)?.sample === sampleId)).toBe(true);
    expect(new Set(calls.map((x) => x.kind))).toEqual(new Set(['VOICE', 'AI', 'IMAGE']));
    // The voice provider's calls: the narration's, then the sound effects' (in the same spend and cap).
    expect(new Set(calls.filter((x) => x.kind === 'VOICE').map((x) => x.operation))).toEqual(new Set(['generateNarration', 'soundEffect']));
    expect(s.ai.tasks).toContain('animation.choreograph');
    expect(s.ai.tasks).toContain('animation.look-judge');

    // The video streams with byte ranges.
    const head = await s.call('GET', r.videoUrl, undefined, { range: 'bytes=0-99' });
    expect(head.statusCode).toBe(206);
    expect(head.headers['content-type']).toMatch(/^video\/mp4/);
    expect(head.headers['content-range']).toMatch(/^bytes 0-99\/\d+$/);
    expect(head.rawPayload.length).toBe(100);
    if (OUT) await dump('sample.mp4', (await s.call('GET', r.videoUrl)).rawPayload);
    await dump('job-result.json', job.result);

    // No storyboard render row; the asset is the sample's; the channel's guide untouched.
    expect(await db.animationRender.count()).toBe(0);
    expect(await db.mediaAsset.findUniqueOrThrow({ where: { id: r.assetId } })).toMatchObject({ kind: 'VIDEO_CLIP', projectId: project.id, metadata: { sampleId, sample: { fixture: 'dancing-plague' } } });
    expect(await db.channelStyleGuide.count({ where: { channelId: seeded.channelId } })).toBe(guidesBefore);

    // Not a video of the channel: on no board (Making, Home and Needs-you), not in the films list.
    for (const url of ['/api/productions', '/api/inbox', '/api/projects']) {
      const res = await s.call('GET', url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body.includes(project.id), url).toBe(false);
    }

    // Done: the next one may start (and the page says nothing is in the way).
    expect(done.refused).toBeNull();

    // SOUND-3: the sample kept what its sound was planned from, each effect with the words it illustrates (its cue).
    const kept = (job.result as { sound?: { narrationAssetId: string; answers: Record<string, { effects: { cue: string }[] }>; words: unknown[] } }).sound!;
    expect(kept.narrationAssetId).toEqual(expect.any(String));
    expect(kept.words.length).toBeGreaterThan(40);
    expect(Object.values(kept.answers).flatMap((a) => a.effects).every((e) => e.cue.length > 0)).toBe(true);

    // The sound preview: before the tap, the sample it remixes, the cue list it would play, its estimate under its cap.
    const sp = `/api/channels/${ref}/sound-preview`;
    const spBefore = (await s.call('GET', sp)).json<SoundPreviewView>();
    await dump('sound-preview-before.json', spBefore);
    expect(spBefore).toMatchObject({ capUsd: SOUND_PREVIEW_CAP_USD, sample: { id: sampleId }, refused: null, refusedCode: null, preview: null, mock: { voice: true, storage: true } });
    expect(SOUND_PREVIEW_CAP_USD).toBe(0.5);
    expect(spBefore.estimateUsd).toBe(0);
    const planned = spBefore.planned!.cues;
    expect(planned.filter((x) => x.kind === 'bed').length).toBeGreaterThan(0);
    // Each effect on its words, quiet under the talking: a spot under the words 20 dB under the voice, in a pause 16; a bed 26.
    for (const x of planned) {
      if (x.kind === 'bed') expect(x.aimDb).toBe(26);
      else expect(x).toMatchObject({ aimDb: x.underSpeech ? 20 : 16, cue: expect.any(String), words: x.underSpeech ? expect.stringMatching(/\S/) : '' });
    }
    // A cap above its limit is a 400; a double tap starts one (202) and the other is told one is being made (409).
    expect((await s.call('POST', sp, { maxCostUsd: 1 })).statusCode).toBe(400);
    const spTaps = await Promise.all([s.call('POST', sp, {}), s.call('POST', sp, {})]);
    expect(spTaps.map((t) => t.statusCode).sort()).toEqual([202, 409]);
    expect(spTaps.find((t) => t.statusCode === 409)!.json()).toMatchObject({ error: 'PREVIEW_RUNNING' });
    const spStarted = spTaps.find((t) => t.statusCode === 202)!.json<SoundPreviewView>();
    expect(spStarted.preview).toMatchObject({ status: 'QUEUED', sampleId, maxCostUsd: 0.5, estimateUsd: 0, requestedBy: 'dashboard' });
    // A sample waits while it is made (and says why).
    const blocked = await s.call('POST', `/api/channels/${ref}/sample`, {});
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toEqual({ error: 'RENDER_RUNNING', message: 'A sound preview is being made right now. A sample waits until it is done: try again in a moment.' });
    await s.runner.drain();
    const spDone = (await s.call('GET', sp)).json<SoundPreviewView>();
    await dump('sound-preview-done.json', spDone);
    const pj = await db.job.findUniqueOrThrow({ where: { id: spDone.preview!.jobId } });
    expect(pj.error).toBeNull();
    expect(spDone.preview).toMatchObject({ status: 'DONE', error: null, spentUsd: 0 });
    const pr = spDone.preview!.result!;
    expect(pr.audioUrl).toBe(`/api/media/${pr.assetId}`);
    expect(pr.durationSec).toBeCloseTo(r.durationSec, 0);
    // The sample's own sounds (the same library, the same keys): none made twice, nothing paid.
    expect(pr.sounds).toMatchObject({ generated: 0, missing: [] });
    expect(pr.sounds.reused).toBeGreaterThan(0);
    expect(await db.mediaAsset.count({ where: { kind: { in: ['AMBIENCE', 'SFX'] } } })).toBe(sfx.generated);
    expect(await db.providerCall.count({ where: { jobId: pj.id } })).toBe(0);
    // The cue list: what played, each at its level (measured in the mix, within the rule's 2 dB), the mix's levels kept.
    expect(pr.cues.length).toBeGreaterThan(0);
    expect(pr.cues.every((x) => planned.some((p) => p.id === x.id && p.aimDb === x.aimDb && p.cue === x.cue))).toBe(true);
    expect(pr.levelsOk).toBe(true);
    for (const x of pr.cues.filter((c) => c.kind !== 'bed' && c.measuredDb !== null)) expect(Math.abs(x.measuredDb! - x.aimDb)).toBeLessThanOrEqual(2);
    expect(pr.mock).toBe(true);
    // The audio plays on the page: an m4a streamed with byte ranges.
    const audio = await s.call('GET', pr.audioUrl, undefined, { range: 'bytes=0-99' });
    expect(audio.statusCode).toBe(206);
    expect(audio.headers['content-type']).toMatch(/^audio\/mp4/);
    expect(await db.mediaAsset.findUniqueOrThrow({ where: { id: pr.assetId } })).toMatchObject({ kind: 'RENDER', mimeType: 'audio/mp4', projectId: project.id, metadata: { sampleId } });
    if (OUT) await dump('sound-preview-placeholder-tones-timing-only.m4a', (await s.call('GET', pr.audioUrl)).rawPayload);
    // The sample is still the newest sample on its page; nothing is in the way now.
    expect((await s.view(ref)).sample).toMatchObject({ id: sampleId, status: 'DONE' });
    expect(spDone.refused).toBeNull();
  });

  it('is refused (409) while any render runs, beyond the server limit (400), over its cap, on a paused channel, and where the render engine is a stand-in', { timeout: 120_000 }, async () => {
    const s = await start();
    const seeded = await seedSayWhat(db, s.c.providers.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const ref = SAY_WHAT_CHANNEL.slug;
    const post = (body: unknown = {}) => s.call('POST', `/api/channels/${ref}/sample`, body);

    // A cap above ANIMATION_MAX_COST_USD ($5 here).
    const above = await post({ maxCostUsd: 6 });
    expect(above.statusCode).toBe(400);
    expect(above.json()).toEqual({ error: 'CAP_ABOVE_LIMIT', message: "A sample may spend at most $5 (the server's limit for any one video): choose $5 or less." });
    expect((await post({ maxCostUsd: 'lots' })).statusCode).toBe(400);

    // A story's render queued, then running: the tap waits for it.
    const film = await s.c.projects.createProject(tulipInput, 'test');
    const render = await db.job.create({ data: { projectId: film.id, type: 'ANIMATION_RENDER', phaseSeq: 0, input: { renderId: '0190a1b2-0000-7000-8000-00000000000a', storyboardId: '0190a1b2-0000-7000-8000-00000000000b', version: 1, maxCostUsd: 3 } } });
    const message = `"${film.title}" is being rendered right now. A sample waits until no video is rendering, so it never slows real work down: try again once it is done.`;
    for (const status of ['QUEUED', 'RUNNING'] as const) {
      await db.job.update({ where: { id: render.id }, data: { status } });
      const res = await post();
      expect(res.statusCode, status).toBe(409);
      expect(res.json()).toEqual({ error: 'RENDER_RUNNING', message });
      expect(await s.view(ref)).toMatchObject({ refused: message, refusedCode: 'RENDER_RUNNING' });
    }
    await db.job.update({ where: { id: render.id }, data: { status: 'SUCCEEDED' } });
    // An episode's frames or its assembly: the same.
    for (const type of ['EPISODE_FRAME_RENDER', 'EPISODE_ASSEMBLE'] as const) {
      const ep = await db.job.create({ data: { projectId: film.id, type, phaseSeq: 0, input: {} } });
      const res = await post();
      expect(res.statusCode, type).toBe(409);
      expect(res.json()).toMatchObject({ error: 'RENDER_RUNNING', message: expect.stringMatching(/^An episode is being put together right now/) });
      await db.job.update({ where: { id: ep.id }, data: { status: 'CANCELLED' } });
    }

    // A cap below the estimate.
    const low = await post({ maxCostUsd: 0.01 });
    expect(low.statusCode).toBe(409);
    expect(low.json()).toMatchObject({ error: 'OVER_CAP', message: expect.stringMatching(/^This sample is expected to cost about \$\d+\.\d\d, more than the \$0\.01 limit: raise the limit \(up to \$5\)\.$/) });

    // A paused channel makes nothing, a sample included.
    await db.channel.update({ where: { id: seeded.channelId }, data: { status: 'PAUSED' } });
    const paused = await post();
    expect(paused.statusCode).toBe(409);
    expect(paused.json().message).toMatch(/is paused: nothing is made for it, a sample included/);
    await db.channel.update({ where: { id: seeded.channelId }, data: { status: 'ACTIVE' } });

    // Nothing was queued by any refused tap.
    expect(await db.job.count({ where: { type: 'ANIMATION_RENDER' } })).toBe(1);

    // A channel whose guide has no narrator: its sample is Tulip Mania, without him.
    await seedAnimationLibrary(db);
    const plain = await s.view(HISTORY_ECONOMICS_CHANNEL.slug);
    expect(plain.estimate).toMatchObject({ fixture: 'tulip-mania', story: 'Tulip Mania', narrator: false });

    // A server whose animation engine is the MOCK stand-in.
    const m = await start({ mockAI: true });
    const stand = await m.call('POST', `/api/channels/${ref}/sample`, {});
    expect(stand.statusCode).toBe(409);
    expect(stand.json().message).toBe('Samples need the real animation engine, and this server runs it as a stand-in (no AI provider is configured).');
  });
});

// ── The title intro preview (SW-033) ─────────────────────────────────────────

/** The API with the episode stages on (or off), MOCK providers, and a runner whose frame render draws for real at a small size. */
async function startPreview(o: { episodes?: boolean } = {}) {
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ANIMATION_MAX_COST_USD: '5', ...(o.episodes === false ? {} : { EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model' }) });
  const c = createContainer(env, pino({ level: 'silent' }), { db, providers: createProviders(ALL_MOCK) });
  const app = await buildApp(c);
  open.push({ app, c });
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, headers?: Record<string, string>) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }), ...(headers ? { headers } : {}) });
  const runner = new JobRunner({
    db,
    queue: new PostgresJobQueue(db),
    projects: c.projects,
    providers: c.providers,
    handlers: {
      ...createMockStageHandlers(),
      EPISODE_FRAME_RENDER: createEpisodeFrameRenderStage({ narrationAudio: async () => Promise.reject(new Error('a preview reads no assembly')), width: 640, height: 360, concurrency: 2, ...(browserExecutable ? { browserExecutable } : {}) }),
    },
    retryBaseDelayMs: 0,
  });
  return { c, call, runner };
}

/** Two people who can run (walk and cheer approved) and a coin purse in the channel's library, drawn as flat shapes. */
async function seedLibraryCast(storage: Parameters<typeof fileStorage>[0], channelId: string) {
  const dir = await mkdtemp(join(tmpdir(), 'title-preview-cast-'));
  try {
    const guide = await db.channelStyleGuide.findFirstOrThrow({ where: { channelId }, orderBy: { version: 'desc' } });
    const sprite = async (name: string, colour: string, size: string) => {
      const file = join(dir, `${name}.png`);
      await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=${size}`, '-frames:v', '1', file]);
      const bytes = new Uint8Array(await readFile(file));
      const id = randomUUID();
      const storageKey = buildAssetKey({ projectId: channelId, kind: 'IMAGE', assetId: id, ext: 'png' });
      await fileStorage(storage).putFile(storageKey, file, { contentType: 'image/png' });
      await db.mediaAsset.create({ data: { id, channelId, kind: 'IMAGE', storageKey, mimeType: 'image/png', sizeBytes: BigInt(bytes.byteLength), checksumSha256: createHash('sha256').update(bytes).digest('hex'), provider: 'test', isMock: true } });
      return id;
    };
    for (const [key, name, colour] of [['banker', 'A banker', 'navy'], ['clerk', 'A clerk', 'brown']] as const) {
      const base = await sprite(`${key}-base`, colour, '120x300');
      const person = await db.castCharacter.create({ data: { channelId, key, name, description: name, role: 'person', basis: 'GENERIC', likenessRule: 'none', styleGuideId: guide.id, prompt: name, seed: 1, baseAssetId: base, baseOriginalAssetId: base, bbox: { x: 0, y: 0, width: 120, height: 300 }, status: 'APPROVED' } });
      for (const pose of ['walk', 'cheer']) {
        const a = await sprite(`${key}-${pose}`, colour, '120x300');
        await db.castPose.create({ data: { characterId: person.id, poseKey: pose, description: pose, prompt: pose, seed: 1, spriteAssetId: a, originalAssetId: a, bbox: { x: 0, y: 0, width: 120, height: 300 }, status: 'APPROVED' } });
      }
    }
    const purse = await sprite('purse', 'goldenrod', '120x120');
    await db.castProp.create({ data: { channelId, key: 'coin-purse', name: 'A coin purse', description: 'a leather coin purse', styleGuideId: guide.id, prompt: 'purse', seed: 1, spriteAssetId: purse, originalAssetId: purse, bbox: { x: 0, y: 0, width: 120, height: 120 }, status: 'APPROVED' } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a channel's title intro preview, through its routes (MOCK voice and storage, the frame render stage drawing for real)", () => {
  it('shows its cost before the tap; 202, one at a time, then DONE with a 3-5 s flash of the library cast and its sounds, inside its cap; refused where episodes are off', { timeout: 300_000 }, async () => {
    const s = await startPreview();
    const seeded = await seedSayWhat(db, s.c.providers.storage, { voice: VOICE });
    if (seeded.skipped) throw new Error(`The say-what seed was skipped: ${seeded.reason}`);
    const ref = SAY_WHAT_CHANNEL.slug;
    await seedLibraryCast(s.c.providers.storage, seeded.channelId);
    await db.channelTopicIdeas.create({ data: { channelId: seeded.channelId, topics: ['Money that stopped working', 'Lost cities'], generatedAt: new Date() } });
    const url = `/api/channels/${ref}/title-preview`;
    const title = 'The Money That Stopped Working';

    // Before the tap: the estimate for the typed title (MOCK: nothing to pay), the topic ideas, the library's people, its cap.
    const before = await s.call('GET', `${url}?title=${encodeURIComponent(title)}`);
    expect(before.statusCode).toBe(200);
    const v0 = before.json<TitlePreviewView>();
    expect(v0).toMatchObject({ capUsd: TITLE_PREVIEW_CAP_USD, maxChars: 80, refused: null, preview: null, topics: ['Money that stopped working', 'Lost cities'], cast: { people: 2, props: 1 }, estimate: { title, usd: { voice: 0, sounds: 0, total: 0 } } });
    expect(v0.estimate!.characters).toBeGreaterThanOrEqual(title.length);

    // A title that is empty or too long, or a cap above the preview's own: 400, nothing queued.
    expect((await s.call('POST', url, { title: '  ' })).json()).toMatchObject({ error: 'BAD_TITLE' });
    expect((await s.call('POST', url, { title: 'x'.repeat(81) })).statusCode).toBe(400);
    expect((await s.call('POST', url, { title, maxCostUsd: 0.6 })).json()).toMatchObject({ error: 'CAP_ABOVE_LIMIT' });
    expect(await db.job.count({ where: { type: 'EPISODE_FRAME_RENDER' } })).toBe(0);

    // The tap: queued on the channel's sample project; a second tap, and a sample, wait for it.
    const tap = await s.call('POST', url, { title });
    expect(tap.statusCode).toBe(202);
    const started = tap.json<TitlePreviewView>();
    expect(started.preview).toMatchObject({ status: 'QUEUED', title, maxCostUsd: TITLE_PREVIEW_CAP_USD, estimateUsd: 0, spentUsd: 0, result: null });
    expect(started.refusedCode).toBe('PREVIEW_RUNNING');
    expect((await s.call('POST', url, { title: 'Lost cities' })).json()).toMatchObject({ error: 'PREVIEW_RUNNING' });
    expect((await s.call('POST', `/api/channels/${ref}/sample`, {})).statusCode).toBe(409);
    const job = await db.job.findFirstOrThrow({ where: { type: 'EPISODE_FRAME_RENDER' } });
    const project = await db.project.findUniqueOrThrow({ where: { id: job.projectId } });
    expect(project).toMatchObject({ channelId: seeded.channelId, slug: `sample-${ref}`, metadata: { sample: { channelId: seeded.channelId } } });
    expect(project.archivedAt).not.toBeNull();

    // The worker draws it.
    await s.runner.drain();
    const done = (await s.call('GET', url)).json<TitlePreviewView>();
    const finished = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(finished.error).toBeNull();
    expect(done.preview).toMatchObject({ status: 'DONE', title, error: null });
    const r = done.preview!.result!;
    expect(r.durationSec).toBeGreaterThanOrEqual(3);
    expect(r.durationSec).toBeLessThanOrEqual(5);
    expect(r.theme.key).toBe('money');
    expect(r.characters.sort()).toEqual(['A banker', 'A clerk']);
    expect(r.props).toEqual(['A coin purse']);
    expect(r.sounds.placed).toBeGreaterThanOrEqual(2);
    expect(r.sounds).toMatchObject({ missing: 0, levelsOk: true });
    // Its words are the title's, landing in time order; its people stand in the theme's pose and run off.
    const report = (finished.result as { report: { words: { text: string; atMs: number }[]; runOffMs: number } }).report;
    expect(report.words.map((w) => w.text)).toEqual(title.split(' '));
    expect(report.words.map((w) => w.atMs)).toEqual([...report.words.map((w) => w.atMs)].sort((a, b) => a - b));
    expect(report.runOffMs).toBeGreaterThan(report.words.at(-1)!.atMs);
    // Its spend: the title's narration and the sounds, through the ledger, inside its cap.
    const calls = await db.providerCall.findMany({ where: { jobId: job.id } });
    expect(new Set(calls.map((x) => x.operation))).toEqual(new Set(['generateNarration', 'soundEffect']));
    expect(done.preview!.spentUsd).toBeLessThanOrEqual(TITLE_PREVIEW_CAP_USD);
    // The video streams with byte ranges; the asset is the sample project's.
    const head = await s.call('GET', r.videoUrl, undefined, { range: 'bytes=0-99' });
    expect(head.statusCode).toBe(206);
    expect(head.headers['content-type']).toMatch(/^video\/mp4/);
    expect(await db.mediaAsset.findUniqueOrThrow({ where: { id: r.assetId } })).toMatchObject({ kind: 'VIDEO_CLIP', projectId: project.id, width: 640, height: 360 });
    if (OUT) await dump('title-preview.mp4', (await s.call('GET', r.videoUrl)).rawPayload);
    expect(done.refused).toBeNull();

    // A server that does not run the episode stages: the page says so, and a tap is refused.
    const off = await startPreview({ episodes: false });
    const offView = (await off.call('GET', url)).json<TitlePreviewView>();
    expect(offView).toMatchObject({ refusedCode: 'BLOCKED', refused: expect.stringMatching(/episode stages/) });
    expect((await off.call('POST', url, { title })).statusCode).toBe(409);
  });
});
