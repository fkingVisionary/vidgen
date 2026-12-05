import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SAY_WHAT_CHANNEL } from '@docengine/channel';
import { createAnimationRenderStage, seedAnimationLibrary, seedSayWhat, type SampleView } from '@docengine/animation';
import { HISTORY_ECONOMICS_CHANNEL } from '@docengine/core';
import { EVENT, JobRunner, PostgresJobQueue, createMockStageHandlers } from '@docengine/pipeline';
import { ALL_MOCK, ProviderError, createProviders, type AIProvider, type ImageProvider, type ImageRequest, type ImageResult, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { tulipInput, useTestDatabase } from '../../../test/helpers.ts';
import { buildApp } from './app.ts';
import { createContainer, type AppContainer } from './container.ts';
import { parseEnv } from './env.ts';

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

/** The animation's calls scripted (every picture passes, every set has a floor, the look judge scores every scene 8), priced like a real model. */
class SampleAI implements AIProvider {
  readonly info: AIProvider['info'] = {
    kind: 'AI',
    name: 'fake-ai',
    mock: false,
    rates: [
      { provider: 'fake-ai', unit: 'INPUT_TOKENS', usdPerUnit: 3e-6 },
      { provider: 'fake-ai', unit: 'OUTPUT_TOKENS', usdPerUnit: 1.5e-5 },
    ],
  };
  tasks: string[] = [];

  async generateText(): Promise<never> {
    throw new ProviderError('fake-ai', 'a sample makes no text call', false);
  }

  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.tasks.push(req.task);
    const user = req.messages.map((m) => m.content).join('\n');
    const meta = { provider: 'fake-ai', model: 'fake-model', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: Math.round(user.length / 4) }, { unit: 'OUTPUT_TOKENS' as const, quantity: 2_000 }] };
    const answer = (object: unknown) => ({ object: req.schema.parse(object), meta });
    if (req.task === 'animation.art-direction') {
      const first = /^- (SH\d+):/m.exec(user)![1]!;
      return answer({
        period: 'Strasbourg, 1518',
        characters: [{ key: 'dancer', name: 'A dancing woman', subjectKey: null, basis: 'GENERIC', reuse: false, description: 'a thin woman in her thirties', costume: 'a plain grey kirtle, a white apron and a linen coif', features: 'a long nose and wide tired eyes', role: 'the first dancer', genericFigure: null }],
        props: [{ key: 'red-shoes', name: 'Red shoes', description: 'a pair of plain red leather shoes', reuse: false, sizeVsPerson: 0.1 }],
        sets: [{ key: 'strasbourg-street', name: 'Street', description: 'a narrow street of timber-framed houses', reuse: false, shots: [first] }],
        notes: [],
      });
    }
    if (req.task === 'animation.cast-qa') return answer({ singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, resemblesPresenter: false, rightPlace: true, matchesProportions: true, drawingDefects: [], issues: [] });
    if (req.task === 'animation.cast-review') return answer({ consistent: true, distinguishable: true, periodAppropriate: true, flagged: [], notes: [] });
    if (req.task === 'animation.set-surfaces') return answer({ floorY: 0.92, surfaces: [] });
    if (req.task === 'animation.look-judge') return answer({ scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 8, legibility: 8, composition: 8, onBrief: 8, physics: 8, issues: [] })) });
    if (req.task !== 'animation.choreograph') throw new ProviderError('fake-ai', `unexpected task ${req.task}`, false);
    // Asked for the sound (a channel with sound effects): the street's ambience and the dancers' feet on the cobbles.
    const sound = (req.system ?? '').includes('THE SOUND\n');
    const shots = [...user.matchAll(/^SHOT (SH\d+)[^\n]*\n([\s\S]*?)(?=^SHOT |(?![\s\S]))/gm)].map((m) => ({ key: m[1]!, words: [...m[2]!.matchAll(/\bw\d+\b/g)].map((w) => w[0]) }));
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
          ...(sound ? { sound: { ambience: 'a crowded street in a late medieval town, murmuring onlookers', effects: [{ what: 'bare feet stamping on cobbles', at: w(4), length: 'short' as const }] } } : {}),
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

async function start(o: { mockAI?: boolean } = {}) {
  // Sounds shared across videos (SFX_REUSE_ACROSS_VIDEOS): the setting reaches a sample's render as it does a storyboard's.
  const env = parseEnv({ DATABASE_URL: process.env.TEST_DATABASE_URL!, NODE_ENV: 'test', LOG_LEVEL: 'silent', WEB_DIST_DIR: '/nonexistent', ANIMATION_MAX_COST_USD: '5', SFX_REUSE_ACROSS_VIDEOS: 'true' });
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
    handlers: { ...createMockStageHandlers(), ANIMATION_RENDER: createAnimationRenderStage({ ...size, concurrency: 2, narrationAudio: (id) => c.voice.assemblyAudio(id), sfxReuseAcrossVideos: env.SFX_REUSE_ACROSS_VIDEOS, ...(browserExecutable ? { browserExecutable } : {}) }) },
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
