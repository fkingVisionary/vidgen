import type { Prisma } from '../../packages/database/src/index.ts';
import type { StageHandler } from '../../packages/pipeline/src/index.ts';
import { FAKE_CLAIMS, FAKE_CONTENT, FAKE_SOURCES } from '../../modules/story/src/testing.ts';
import { createAnimationRenderStage } from '../../modules/animation/src/index.ts';
import { freeDiskBytes } from '../../modules/episode-media/src/assemble.ts';
import {
  createEpisodeAssembleStage,
  createEpisodeFrameRenderStage,
  createEpisodeQaStage,
} from '../../modules/episode-media/src/index.ts';
import { frameCapUsd } from '../../modules/judge/src/index.ts';
import {
  ALL_MOCK,
  createProviders,
  ProviderError,
  type ImageProvider,
  type ImageRequest,
  type ImageResult,
} from '../../packages/providers/src/index.ts';
import { TARGET_STREAM } from '../../packages/render/src/index.ts';
import { frameRenderOptions, type AppContainer } from '../../apps/api/src/container.ts';
import type { Env } from '../../apps/api/src/env.ts';
import { pace, RehearsalMemory } from './faults.ts';

/**
 * The stages the rehearsal runs on scripted content (PILOT-DRY), installed in the running server's job runner in place
 * of the app's handlers. RESEARCH: with the research provider MOCK the app's RESEARCH stage is the MOCK
 * placeholder, which leaves no dossier, so an episode's story cannot reach its COMMISSION gate; and the real research
 * stage needs a real search and a model that reads real pages. The scripted stage leaves what the real one leaves: a
 * dossier IN_REVIEW for the job, its sources and its verified claims (the story tests' Tulip dossier, which the
 * studio's scripted model mines, architects and scripts), so the real Autopilot and Judge take it from there.
 */
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

export const scriptedResearch: StageHandler = {
  type: 'RESEARCH',
  mock: false,
  async run(ctx) {
    const { db, project, job } = ctx;
    await ctx.progress('Scripted research (rehearsal): the test dossier is written as the research stage leaves it');
    await pace(2);
    const sources = new Map<string, string>();
    const tag = job.id.slice(-8);
    for (const s of FAKE_SOURCES) {
      const row = await db.source.create({
        data: { projectId: project.id, sourceType: s.sourceType, title: s.title, author: s.author, url: `https://example.org/rehearsal/${tag}/${s.key}`, normalizedUrl: `https://example.org/rehearsal/${tag}/${s.key}`, domain: 'example.org', citation: `${s.title}. https://example.org/rehearsal/${tag}/${s.key}`, retrievalStatus: s.retrieved ? 'RETRIEVED' : 'FAILED' },
      });
      sources.set(s.key, row.id);
    }
    const version = (await db.researchDossier.count({ where: { projectId: project.id } })) + 1;
    const dossier = await db.researchDossier.create({
      data: {
        projectId: project.id,
        version,
        status: 'IN_REVIEW',
        summary: 'Scripted rehearsal dossier (the story tests’ test dossier).',
        content: json(FAKE_CONTENT),
        qualityReport: json({ passed: true, checks: [{ id: 'claims', status: 'PASS', label: 'Claims', detail: `${FAKE_CLAIMS.length} claims` }], coherenceIssues: [] }),
        qualityPassed: true,
        jobId: job.id,
      },
    });
    for (const [i, c] of FAKE_CLAIMS.entries()) {
      await db.researchClaim.create({
        data: {
          dossierId: dossier.id,
          claimKey: c.key,
          importance: c.importance,
          statement: c.statement,
          claimType: c.claimType,
          verdict: c.verdict,
          confidence: c.confidence,
          popularVersion: c.popularVersion ?? null,
          notes: c.notes ?? null,
          sortOrder: i,
          citations: { create: c.cites.map(([src, quote, stance, verified]) => ({ sourceId: sources.get(src)!, stance: stance ?? 'SUPPORTS', quote, quoteVerified: verified ?? true })) },
        },
      });
    }
    return { scripted: true, dossierId: dossier.id, version, claims: FAKE_CLAIMS.length };
  },
};

/** The rehearsal's picture: big enough for every check of the media, small enough to draw four stories in minutes. */
const SMALL = { width: 640, height: 360 };

/**
 * The free disk as the assembly is to read it. It asks for all that a full-size video of the length may take (7.6 GB
 * for 25 minutes), and the small one was put together in about 0.6 GB: a fifth of what is asked for is plenty.
 */
async function roomForSmall(dir: string): Promise<number | null> {
  const free = await freeDiskBytes(dir);
  return free === null ? null : free * 5;
}

/**
 * KI-985: the app's own media stages, wired as apps/api/src/container.ts wires them, at a small picture size. A story
 * of five minutes at full size takes this machine longer than its three other stories may wait, and the rehearsal is
 * about the owner's path through the episode, not about the pixels.
 */
function smallMediaStages(c: AppContainer, env: Env): Partial<Record<string, StageHandler>> {
  const narrationAudio = (assemblyId: string) => c.voice.assemblyAudio(assemblyId);
  const frameCap = (ctx: { project: { episodeId: string | null } }) => frameCapUsd(c.db, ctx.project.episodeId!);
  const target = { ...TARGET_STREAM.video, ...SMALL };
  return {
    ANIMATION_RENDER: createAnimationRenderStage({
      narrationAudio,
      priceModel: env.AI_MODEL,
      ...frameRenderOptions(env),
      ...(env.ANIMATION_GAP_READER_MODEL ? { gapReaderModel: env.ANIMATION_GAP_READER_MODEL } : {}),
      keyGuard: env.ANIMATION_KEY_GUARD,
      keepStaging: env.ANIMATION_KEEP_STAGING,
      lookThreshold: env.ANIMATION_LOOK_THRESHOLD,
      lookRestage: env.ANIMATION_LOOK_RESTAGE === 'on',
      directReview: env.ANIMATION_DIRECTOR_REVIEW === 'on',
      sfxReuseAcrossVideos: env.SFX_REUSE_ACROSS_VIDEOS,
      ...SMALL,
    }),
    EPISODE_FRAME_RENDER: createEpisodeFrameRenderStage({
      narrationAudio,
      frameCapUsd: frameCap,
      ...frameRenderOptions(env),
      ...SMALL,
    }),
    EPISODE_ASSEMBLE: createEpisodeAssembleStage({ target, freeBytes: roomForSmall }),
    EPISODE_QA: createEpisodeQaStage({ qaModel: env.QA_MODEL!, frameCapUsd: frameCap, target }),
  };
}

/**
 * The app's MOCK pictures, charged as a picture service charges (KI-985): with free pictures the price before a render
 * and the ledger after it left out the largest part of a story's cost.
 */
export const SCRIPTED_IMAGES = 'scripted-images';
const USD_PER_PICTURE = 0.02;

export class ScriptedImages implements ImageProvider {
  private readonly inner = createProviders(ALL_MOCK).image;
  readonly info: ImageProvider['info'] = {
    kind: 'IMAGE',
    name: SCRIPTED_IMAGES,
    mock: false,
    rates: [{ provider: SCRIPTED_IMAGES, unit: 'IMAGES', usdPerUnit: USD_PER_PICTURE }],
  };
  readonly defaults = { model: 'scripted' };

  estimateCostUsd() {
    return { usd: USD_PER_PICTURE, source: 'the rehearsal price' };
  }

  check() {
    return this.inner.check();
  }

  constructor(private readonly memory = new RehearsalMemory()) {}

  async generate(req: ImageRequest): Promise<ImageResult> {
    if (this.memory.faultStands('pictures-down')) {
      throw new ProviderError(SCRIPTED_IMAGES, 'the service does not answer (rehearsal)', true, { status: 503 });
    }
    if (this.memory.faultStands('no-credit')) {
      throw new ProviderError(SCRIPTED_IMAGES, 'the account has no credit left (rehearsal)', false, { status: 402 });
    }
    const r = await this.inner.generate(req);
    const usage = [{ unit: 'IMAGES' as const, quantity: 1 }];
    const meta = { ...r.meta, provider: SCRIPTED_IMAGES, mock: false, usage, actualCostUsd: USD_PER_PICTURE };
    return { ...r, costUsd: USD_PER_PICTURE, meta };
  }
}

/** Puts the scripted stages in the runner's handler table (the runner reads it per job). */
export function installScriptedStages(c: AppContainer, env: Env): void {
  const handlers = (c.runner as unknown as { o: { handlers: Record<string, StageHandler> } }).o.handlers;
  const media = smallMediaStages(c, env);
  Object.assign(handlers, { RESEARCH: scriptedResearch }, media);
  c.logger.warn({ scripted: ['RESEARCH'], small: Object.keys(media) }, 'rehearsal: scripted stages installed');
}
