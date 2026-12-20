import { AnimationService, createAnimationRenderStage, setProjectChannel } from '@docengine/animation';
import { createDatabase, type Database } from '@docengine/database';
import { createEpisodeAssembleStage, createEpisodeFrameRenderStage, createEpisodeQaStage } from '@docengine/episode-media';
import { Autopilot, EpisodeDirector, EpisodeService, Judge, IdeasScheduler, IdeasService, Packager, PronunciationPass, Publisher, TOPIC_IDEAS_MOCK_FIXTURES, YouTubeClient, createEpisodePitchStage, frameCapUsd, tokenKey } from '@docengine/judge';
import { DecisionReconciler } from '@docengine/learning';
import { JobRunner, NonRetryableError, PostgresJobQueue, ProjectService, createMockStageHandlers, projectHold, type JobQueue, type StageHandler } from '@docengine/pipeline';
import type { HealthView, JobType, VisualCatalog } from '@docengine/core';
import { createProviders, createVisualCatalog, describeProviders, probeStorage, type ProviderSet } from '@docengine/providers';
import { createResearchStage, type ResearchConfig } from '@docengine/research';
import { ScriptEditing, createScriptStage, parseNarrationModes, parseScriptModels, recheckForApproval, type ScriptConfig } from '@docengine/script';
import { createStoryAnglesStage, createStoryArchitectureStage, createStoryMiningStage, type StoryConfig } from '@docengine/story';
import { StoryboardService, createStoryboardStage, parseStoryboardModels, storyboardGate, type StoryboardConfig } from '@docengine/storyboard';
import { VoiceService, createVoiceStage, voiceGate, type VoiceStageConfig } from '@docengine/voice';
import type { Logger } from 'pino';
import { providerSelection, providerSettings, visualPricingSettings, type Env } from './env.ts';
import { publicRehearsal } from './studio-availability.ts';
import { assertStudioBinding } from './studio-binding.ts';
import { requireOrderGuardFor, OrderSpendError } from '@docengine/providers';
import { managed } from './order-budget.ts';
import { toJobView } from './views.ts';

/**
 * Composition root: the only place where concrete implementations are chosen
 * and wired together. Everything else depends on interfaces.
 */
export interface AppContainer {
  env: Env;
  logger: Logger;
  db: Database;
  providers: ProviderSet;
  queue: JobQueue;
  projects: ProjectService;
  runner: JobRunner;
  /** The editor's changes to the script under review. */
  scripts: ScriptEditing;
  /** Narration: voice runs, takes, decisions, pronunciations, profiles. */
  voice: VoiceService;
  /** Storyboards: planning requests, versions, edits, decisions, the visual profile library. */
  storyboards: StoryboardService;
  /** Animated renders of approved storyboard versions: estimates, confirmed renders, their reports. */
  animation: AnimationService;
  /** The Judge: scores a gate's artifact against its rubric (one AI call, or the pre-checks), recorded append-only. */
  judge: Judge;
  /** The L1 autopilot: acts on the Judge's verdicts and starts the next stage (AUTOPILOT_ENABLED; advice only when off). */
  autopilot: Autopilot;
  ideas: IdeasService;
  packager: Packager;
  publisher: Publisher;
  ideasScheduler: IdeasScheduler;
  /** Rebuilds missing owner decision records from the durable facts (LEARNING_LOOP §3.5): 30 s after start, then daily. */
  decisionReconciler: DecisionReconciler;
  /** Anthology episodes: pitching, Gate 1 and the owner's answers to holds (null unless EPISODES_ENABLED). */
  episodes: EpisodeService | null;
  /**
   * The EpisodeDirector (null unless EPISODES_ENABLED): nudged by Gate 1, by a resume, by the Autopilot and by every
   * settled job of an episode's project; its sweep is started only where the job runner runs (runsEpisodeSweep).
   */
  director: EpisodeDirector | null;
  /** The catalog the storyboard's cost forecasts are priced from (published prices, the user's over them); never called. */
  visualCatalog: VisualCatalog;
  /** Stages backed by real implementations (all others are MOCK placeholders). */
  realStages: JobType[];
  /** Background provider health, including periodic storage checks in public production rehearsals. */
  connectivity: ConnectivityCheck;
  close(): Promise<void>;
}

/** The latest connectivity results, as /api/health reports them. */
export type Connectivity = Pick<HealthView, 'storage' | 'storageDetail' | 'voice' | 'voiceDetail'>;

export interface ConnectivityCheck {
  /** Wait for startup checks, then return the latest results. Never rejects. */
  readonly done: Promise<Connectivity>;
  /** The result so far: a real provider reads 'error' ("still running") until its check finishes. */
  current(): Connectivity;
}

/** A provider check that has not answered by then counts as failed. */
export const CONNECTIVITY_TIMEOUT_MS = 15_000;
export const STORAGE_RECHECK_MS = 5 * 60_000;

/** Why visual generation does not run (the hard stop after the storyboard). */
export const VISUAL_GENERATION_HELD = 'Visual generation is the next milestone; it starts only after the storyboard is reviewed and accepted';

/**
 * The hard stop while the storyboard is real: VISUAL_GENERATION and
 * INFOGRAPHIC are refused on enqueue and retry, and a job of either type
 * that reaches the worker anyway (queued before this release) fails here,
 * calling no provider and writing nothing.
 */
export const visualGenerationHeld = (realStages: readonly JobType[], type: JobType): boolean => (type === 'VISUAL_GENERATION' || type === 'INFOGRAPHIC') && realStages.includes('VISUAL_PLAN');

/** A held stage: its job fails at once, non-retryably, with the reason. */
function heldStage(type: JobType): StageHandler {
  return {
    type,
    mock: true,
    run: async () => {
      throw new NonRetryableError(VISUAL_GENERATION_HELD);
    },
  };
}

/**
 * Reaches real storage and the real voice provider at startup:
 * a tiny object written, read back and deleted, then a few KB streamed up
 * and back as the episode files are (`probeStorage`); the configured voice
 * and model looked up. Real image and music providers run their free checks too
 * (Runware: configuration only; ElevenLabs Music: the key); those are logged,
 * not part of /api/health's fields. Never throws and never blocks startup;
 * MOCK providers are not checked. Public production rehearsals recheck S3
 * in the background. Only changes in storage health are logged after startup.
 */
export function startConnectivityCheck(providers: ProviderSet, logger: Logger, secrets: readonly string[] = [],
  env?: Env): ConnectivityCheck & { stop(): void } {
  const { storage, voice, image, music } = providers;
  let result: Connectivity = {
    storage: storage.info.mock ? 'mock' : 'error',
    storageDetail: storage.info.mock ? null : 'Startup check still running',
    voice: voice.info.mock ? 'mock' : 'error',
    voiceDetail: voice.info.mock ? null : 'Startup check still running',
  };
  const clean = (detail: string) => secrets.filter((x) => x.length >= 4).reduce((d, x) => d.split(x).join('[redacted]'), detail).slice(0, 300);
  let stopped = false;
  let refresh: NodeJS.Timeout | undefined;
  const pending = new Map<NodeJS.Timeout, () => void>();
  const bounded = async (check: () => Promise<{ ok: boolean; detail: string }>) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${CONNECTIVITY_TIMEOUT_MS / 1000} s`)), CONNECTIVITY_TIMEOUT_MS);
        timer.unref();
        pending.set(timer, () => reject(new Error('Connectivity check stopped')));
      });
      return await Promise.race([check(), timeout]);
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timer);
      if (timer) pending.delete(timer);
    }
  };
  // The S3 client has its own request timeouts. After our shorter deadline
  // fail closed, ignore late results and let cleanup finish before retrying.
  let probing = false;
  const checkStorage = () => bounded(async () => {
    probing = true;
    try {
      return await probeStorage(storage);
    } finally {
      probing = false;
    }
  });
  async function recheckStorage() {
    if (stopped || probing) return;
    const check = await checkStorage();
    if (stopped) return;
    const previous = result.storage;
    result = { ...result, storage: check.ok ? 'ok' : 'error', storageDetail: clean(check.detail) };
    if (result.storage === previous) return;
    const entry = { storageProvider: storage.info.name, storage: result.storage, storageDetail: result.storageDetail };
    if (check.ok) logger.info(entry, 'storage connectivity restored');
    else logger.warn(entry, 'storage connectivity check failed');
  }
  const startup = (async () => {
    const [s, v, i, m] = await Promise.all([
      storage.info.mock ? null : checkStorage(),
      voice.info.mock ? null : voice.check ? bounded(() => voice.check!()) : { ok: false, detail: `Not checked: the ${voice.info.name} voice provider has no connectivity check` },
      image.info.mock ? null : bounded(() => image.check()),
      music.info.mock ? null : bounded(() => music.check()),
    ]);
    if (stopped) return;
    result = {
      storage: s ? (s.ok ? 'ok' : 'error') : 'mock',
      storageDetail: s ? clean(s.detail) : null,
      voice: v ? (v.ok ? 'ok' : 'error') : 'mock',
      voiceDetail: v ? clean(v.detail) : null,
    };
    if (s || v || i || m) {
      const extra = {
        ...(i ? { imageProvider: image.info.name, image: i.ok ? 'ok' : 'error', imageDetail: clean(i.detail) } : {}),
        ...(m ? { musicProvider: music.info.name, music: m.ok ? 'ok' : 'error', musicDetail: clean(m.detail) } : {}),
      };
      const entry = { storageProvider: storage.info.name, voiceProvider: voice.info.name, voiceModel: voice.defaults.model, ...result, ...extra };
      if (result.storage === 'error' || result.voice === 'error' || i?.ok === false || m?.ok === false) logger.warn(entry, 'connectivity check: a provider is not reachable as configured');
      else logger.info(entry, 'connectivity check passed');
    }
    if (s && env && publicRehearsal(env) && env.STORAGE_PROVIDER === 's3') {
      refresh = setInterval(recheckStorage, STORAGE_RECHECK_MS);
      refresh.unref();
    }
  })();
  return {
    get done() { return startup.then(() => result); },
    current: () => result,
    stop() {
      stopped = true;
      clearInterval(refresh);
      for (const [timer, cancel] of pending) {
        clearTimeout(timer);
        cancel();
      }
    },
  };
}

/**
 * What the job runner calls once a job has settled. A settled job is where a project at L1 moves on: the autopilot
 * looks at it then. Not at a held project (an archived film, or a film of a channel that is paused or archived): the
 * job that was running finished and its result is kept, and nothing follows on its own, the Judge's advice on a
 * finished render included. With anthology episodes on (`director`), a job of an episode's project (its frame or one
 * of its stories) then has its episode's Director look, whatever the project's hold: the Director derives the
 * episode's state from what the job left (a pitch in, research failed, a story's facts). A film never reaches it.
 */
export const nudgeAfterJob =
  (db: Database, autopilot: Pick<Autopilot, 'advance'>, director: Pick<EpisodeDirector, 'advance'> | null = null) =>
  async (job: { projectId: string; type: string; status: string }): Promise<void> => {
    const trigger = `${job.type} ${job.status.toLowerCase()}`;
    if (!(await projectHold(db, job.projectId, 'JUDGE'))) await autopilot.advance(job.projectId, trigger);
    if (!director) return;
    const project = await db.project.findUnique({ where: { id: job.projectId }, select: { episodeId: true } });
    if (project?.episodeId) await director.advance(project.episodeId, trigger);
  };

/**
 * The episode frame render's options from the environment (KI-300): the render concurrency the story renders take
 * (ANIMATION_RENDER_CONCURRENCY, when set) and the look-check model.
 */
export const frameRenderOptions = (env: Pick<Env, 'ANIMATION_RENDER_CONCURRENCY' | 'ANIMATION_QA_MODEL'>): { concurrency?: number; qaModel?: string } => ({
  ...(env.ANIMATION_RENDER_CONCURRENCY ? { concurrency: env.ANIMATION_RENDER_CONCURRENCY } : {}),
  ...(env.ANIMATION_QA_MODEL ? { qaModel: env.ANIMATION_QA_MODEL } : {}),
});

/**
 * Whether this process runs the EpisodeDirector's sweep: only with EPISODES_ENABLED, and only where the job runner
 * runs (the worker always; the API only with WORKER_ENABLED). Elsewhere the Director only answers nudges.
 */
export const runsEpisodeSweep = (env: Pick<Env, 'EPISODES_ENABLED' | 'WORKER_ENABLED'> & Partial<Pick<Env, 'WORKER_LANE'>>, process: 'server' | 'worker'): boolean => env.WORKER_LANE !== 'preview' && env.EPISODES_ENABLED && (process === 'worker' || env.WORKER_ENABLED);

/**
 * The autopilot's look at a project after a person's decision (a gate decision, an approved idea). The same rule as
 * after a job: not at a held project. A rejection or a flag is still taken on one, and nothing follows it on its own
 * (above all not a claim on one of a finished render's attempts at the Judge's advice, which the Judge would refuse).
 * Resolves once the look has started (or was skipped), not when it ends: the caller answers the person without waiting.
 */
export const nudgeAfterDecision =
  (db: Database, autopilot: Pick<Autopilot, 'advance'>, logger: Pick<Logger, 'warn'>) =>
  async (projectId: string, trigger: string): Promise<void> => {
    try {
      if (await projectHold(db, projectId, 'JUDGE')) return;
    } catch (err) {
      logger.warn({ projectId, trigger, err: err instanceof Error ? err.message : String(err) }, 'could not tell whether the project is held: the autopilot does not look');
      return;
    }
    void autopilot.advance(projectId, trigger);
  };

/** Validate the studio before starting any provider probe, queue runner or HTTP route. */
export async function createBoundContainer(env: Env, logger: Logger): Promise<AppContainer> {
  const db = createDatabase({ connectionString: env.DATABASE_URL, maxConnections: env.DATABASE_POOL_SIZE });
  try {
    await assertStudioBinding(db, env);
    const c = createContainer(env, logger, { db });
    const close = c.close;
    c.close = async () => {
      try { await close(); } finally { await db.$disconnect(); }
    };
    return c;
  } catch (error) {
    await db.$disconnect();
    throw error;
  }
}

export function createContainer(
  env: Env,
  logger: Logger,
  overrides: {
    db?: Database;
    providers?: ProviderSet;
    researchConfig?: Partial<ResearchConfig>;
    storyConfig?: Partial<StoryConfig>;
    scriptConfig?: Partial<ScriptConfig>;
    voiceConfig?: Partial<VoiceStageConfig>;
    storyboardConfig?: Partial<Omit<StoryboardConfig, 'catalog'>>;
    /** The publishing client in place of the one built from YOUTUBE_CLIENT_ID (tests only: the episode e2e's scripted platform). */
    youtube?: YouTubeClient;
  } = {},
): AppContainer {
  const db = overrides.db ?? createDatabase({ connectionString: env.DATABASE_URL, maxConnections: env.DATABASE_POOL_SIZE });
  // Fails fast with a clear message if a provider is configured that is not implemented.
  // The MOCK AI answers only with fixtures registered per task: the topic ideas' labelled placeholders (TOPICS-1).
  const providers = overrides.providers ?? createProviders(providerSelection(env), { studioId: env.STUDIO_KIND === 'customer' ? env.STUDIO_ID : undefined, settings: providerSettings(env), aiFixtures: TOPIC_IDEAS_MOCK_FIXTURES });
  const nativeOrders = env.STUDIO_FULFILLMENT === 'native';
  if (nativeOrders) requireOrderGuardFor(providers);
  const queue: JobQueue = new PostgresJobQueue(db, env.WORKER_LANE);
  // Forecasts only: the catalog prices what a storyboard would cost to produce later; nothing in it is ever called.
  const visualCatalog = createVisualCatalog(visualPricingSettings(env));
  const projects = new ProjectService({
    db,
    logger,
    jobMaxAttempts: env.JOB_MAX_ATTEMPTS,
    onJobQueued: (job) => queue.notify(job),
    gateHooks: { VOICE: voiceGate(), STORYBOARD: storyboardGate({ catalog: visualCatalog }) },
    scriptRecheck: recheckForApproval,
    bindChannel: (tx, projectId, channelRef) => setProjectChannel(tx, projectId, channelRef),
  });
  const voice = new VoiceService({ db, projects, providers, config: { confirmCharacters: env.VOICE_CONFIRM_CHARACTERS, maxCharacters: env.VOICE_MAX_CHARACTERS } });
  // Real stages replace MOCK placeholders when the providers they need are real.
  const handlers = createMockStageHandlers();
  if (!providers.ai.info.mock && !providers.research.info.mock) {
    handlers.RESEARCH = createResearchStage({ maxCostUsd: env.RESEARCH_MAX_COST_USD, maxSourcesToRetrieve: env.RESEARCH_MAX_SOURCES, priceModel: env.AI_MODEL, ...overrides.researchConfig });
  }
  if (!providers.ai.info.mock) {
    const story: Partial<StoryConfig> = { maxCostUsd: { mining: env.STORY_MAX_COST_USD, architecture: env.STORY_MAX_COST_USD, angles: env.STORY_MAX_COST_USD }, ...overrides.storyConfig };
    handlers.STORY_MINING = createStoryMiningStage(story);
    handlers.STORY_ARCHITECTURE = createStoryArchitectureStage(story);
    handlers.STORY_ANGLES = createStoryAnglesStage(story);
    handlers.SCRIPT = createScriptStage({ maxCostUsd: env.SCRIPT_MAX_COST_USD, models: parseScriptModels(env.SCRIPT_MODELS), narration: parseNarrationModes(env.SCRIPT_NARRATION_MODES), ...overrides.scriptConfig });
    // Narration needs a real script; with a MOCK voice provider its takes are labelled MOCK (beep and silence).
    handlers.VOICE = createVoiceStage({ maxCharacters: env.VOICE_MAX_CHARACTERS, concurrency: env.VOICE_CONCURRENCY, ...overrides.voiceConfig });
    // The storyboard is planned by the model alone, on the narration's real clock: it generates nothing, so it needs no other real provider.
    const storyboard: Partial<StoryboardConfig> = { maxCostUsd: env.STORYBOARD_MAX_COST_USD, models: parseStoryboardModels(env.STORYBOARD_MODELS), ...overrides.storyboardConfig, catalog: visualCatalog };
    handlers.VISUAL_PLAN = createStoryboardStage('VISUAL_PLAN', storyboard);
    handlers.STORYBOARD_PREVIEW = createStoryboardStage('STORYBOARD_PREVIEW', storyboard);
    // The animated render: the choreographer is the model; images (MOCK or real) and storage come from their slots, the render and mix are local.
    handlers.ANIMATION_RENDER = createAnimationRenderStage({
      narrationAudio: (assemblyId) => voice.assemblyAudio(assemblyId),
      ...(env.ANIMATION_MODEL ? { model: env.ANIMATION_MODEL } : {}),
      priceModel: env.AI_MODEL,
      ...(env.ANIMATION_RENDER_CONCURRENCY ? { concurrency: env.ANIMATION_RENDER_CONCURRENCY } : {}),
      ...(env.ANIMATION_QA_MODEL ? { qaModel: env.ANIMATION_QA_MODEL } : {}),
      ...(env.ANIMATION_GAP_READER_MODEL ? { gapReaderModel: env.ANIMATION_GAP_READER_MODEL } : {}),
      lookThreshold: env.ANIMATION_LOOK_THRESHOLD,
      lookRestage: env.ANIMATION_LOOK_RESTAGE === 'on',
      directReview: env.ANIMATION_DIRECTOR_REVIEW === 'on',
      sfxReuseAcrossVideos: env.SFX_REUSE_ACROSS_VIDEOS,
    });
  }
  // Anthology episodes (EPISODES_ENABLED): the pitch and the episode media stages. Their jobs are queued by the
  // EpisodeDirector alone; with the flag off they keep their MOCK placeholders and nothing queues them.
  if (env.EPISODES_ENABLED) {
    if (!providers.ai.info.mock) handlers.EPISODE_PITCH = createEpisodePitchStage(env.IDEAS_MODEL ? { model: env.IDEAS_MODEL } : {});
    const frameCap = (ctx: { project: { episodeId: string | null } }) => frameCapUsd(db, ctx.project.episodeId!);
    handlers.EPISODE_FRAME_RENDER = createEpisodeFrameRenderStage({ narrationAudio: (assemblyId) => voice.assemblyAudio(assemblyId), frameCapUsd: frameCap, ...frameRenderOptions(env) });
    handlers.EPISODE_ASSEMBLE = createEpisodeAssembleStage({});
    // QA_MODEL is required with EPISODES_ENABLED (parseEnv refuses to start without it).
    handlers.EPISODE_QA = createEpisodeQaStage({ qaModel: env.QA_MODEL!, frameCapUsd: frameCap });
  }
  const realStages = Object.values(handlers).filter((h) => !h.mock).map((h) => h.type);
  for (const type of ['VISUAL_GENERATION', 'INFOGRAPHIC'] as const) if (visualGenerationHeld(realStages, type)) handlers[type] = heldStage(type);
  const storyboards = new StoryboardService({ db, projects, catalog: visualCatalog, realStage: realStages.includes('VISUAL_PLAN'), planningCeilingUsd: overrides.storyboardConfig?.maxCostUsd ?? env.STORYBOARD_MAX_COST_USD, toJobView: toJobView as never });
  const animation = new AnimationService({ db, projects, providers, ceilingUsd: env.ANIMATION_MAX_COST_USD, aiModel: env.ANIMATION_MODEL ?? env.AI_MODEL, realStage: realStages.includes('ANIMATION_RENDER'), ...(env.ANIMATION_QA_MODEL ? { qaModel: env.ANIMATION_QA_MODEL } : {}), directReview: env.ANIMATION_DIRECTOR_REVIEW === 'on' });
  const judge = new Judge({ db, providers, voice, storyboards, logger, ...(env.JUDGE_MODEL ? { model: env.JUDGE_MODEL } : {}) });
  // COSTUME-2: an episode's costume is drawn by the Packager's model and judged by the Judge's (the edit: the channel's image model).
  const costumeModels = { draw: env.PACKAGER_MODEL ?? env.AI_MODEL, judge: env.JUDGE_MODEL ?? env.AI_MODEL };
  const packager = new Packager({ db, providers, logger, costumeModels, ...(env.PACKAGER_MODEL ? { model: env.PACKAGER_MODEL } : {}) });
  const youtube = overrides.youtube ?? (env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET ? new YouTubeClient({ clientId: env.YOUTUBE_CLIENT_ID, clientSecret: env.YOUTUBE_CLIENT_SECRET }) : null);
  const publisher = new Publisher({ db, providers, packager, videoCapUsd: env.STUDIO_MAX_VIDEO_COST_USD, key: tokenKey(env), youtube, logger });
  // Before a member of an anthology episode is narrated, its names are decided in one call (a single film never runs it).
  const pronunciations = new PronunciationPass({ db, providers, voice, logger, ...(env.JUDGE_MODEL ? { model: env.JUDGE_MODEL } : {}) });
  // The EpisodeDirector and the Autopilot nudge each other: the Director is made after the Autopilot, so the
  // Autopilot's nudge reads it late (nothing nudges before the container is returned).
  let director: EpisodeDirector | null = null;
  const autopilot = new Autopilot({
    db,
    projects,
    judge,
    voice,
    storyboards,
    animation,
    packager,
    pronunciations,
    logger,
    ...(env.EPISODES_ENABLED ? { nudgeEpisode: (episodeId: string) => director?.nudge(episodeId) } : {}),
    config: { enabled: env.AUTOPILOT_ENABLED, capUsd: env.STUDIO_MAX_VIDEO_COST_USD, animationCeilingUsd: env.ANIMATION_MAX_COST_USD, nativeOrders },
  });
  const nudgeMember = nudgeAfterDecision(db, autopilot, logger);
  if (env.EPISODES_ENABLED) {
    director = new EpisodeDirector({
      db,
      projects,
      logger,
      nudgeMember: (projectId) => nudgeMember(projectId, "its episode's Director"),
      // A5b2: the EPISODE verdict on the running order, and the frame's script and a story's tighten.
      // A5b3: the FINAL verdict, the package before it, and the services a fix route asks (a story or the frame revised, a story rendered again).
      judge,
      scripts: projects,
      packager,
      fixes: { projects, animation, renderCeilingUsd: env.ANIMATION_MAX_COST_USD },
      videoCeilingUsd: env.STUDIO_MAX_VIDEO_COST_USD,
      // KI-656: with the Autopilot off the owner moves every story on, so the stall watch leaves their waits to them.
      autopilotEnabled: env.AUTOPILOT_ENABLED,
    });
  }
  const episodes = env.EPISODES_ENABLED
    ? new EpisodeService({ db, projects, logger, videoCeilingUsd: env.STUDIO_MAX_VIDEO_COST_USD, onDecided: (episodeId) => director?.nudge(episodeId), publisher, nudgeMember: (projectId) => nudgeMember(projectId, 'its owner reopened it') })
    : null;
  const ideas = new IdeasService({ db, providers, projects, logger, ...(env.IDEAS_MODEL ? { model: env.IDEAS_MODEL } : {}), ...(env.EPISODES_ENABLED ? { episodesEnabled: true } : {}), onStarted: (projectId) => nudgeAfterDecision(db, autopilot, logger)(projectId, 'idea approved') });
  // With episodes on, an anthology channel gets no single-film ideas. It is pitched episodes by the scheduler only with
  // EPISODES_AUTOPITCH (default off: the owner pitches; the scheduler is given no episode service, so it pitches none).
  const autopitch = episodes !== null && env.EPISODES_AUTOPITCH;
  const ideasScheduler = new IdeasScheduler(
    { db, ideas, logger, ...(autopitch && episodes ? { episodes } : {}) },
    {
      enabled: env.AUTOPILOT_ENABLED && (env.IDEAS_AUTOGENERATE || autopitch),
      intervalMs: env.IDEAS_INTERVAL_MINUTES * 60_000,
      minWaiting: env.IDEAS_MIN_WAITING,
      batchSize: 5,
      ...(env.EPISODES_ENABLED ? { episodes: true, ideas: env.IDEAS_AUTOGENERATE } : {}),
    },
  );
  const decisionReconciler = new DecisionReconciler({ db, logger });
  if (nativeOrders) {
    // The order scheduler is the only source of progression in a dedicated
    // production studio. Unlinked jobs never acquire paid provider capabilities.
    for (const handler of Object.values(handlers)) {
      const perform = handler.run.bind(handler);
      handler.run = async ctx => {
        const run = await db.orderProduction.findUnique({ where: { projectId: ctx.project.id } });
        if (!run || run.mode !== 'native' || run.state !== 'RUNNING' || handler.mock) {
          throw new OrderSpendError('This worker only handles authorized orders.');
        }
        return managed({ db, env, providers }, run, { job: ctx.job }, () => perform(ctx));
      };
    }
  }
  const runner = new JobRunner({
    db,
    queue,
    projects,
    handlers,
    providers,
    logger,
    pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    concurrency: env.WORKER_CONCURRENCY,
    lockTimeoutMs: env.JOB_LOCK_TIMEOUT_MS,
    onJobSettled: env.WORKER_LANE === 'preview' || nativeOrders ? undefined : nudgeAfterJob(db, autopilot, director),
  });

  const mocks = describeProviders(providers).filter((p) => p.mock).map((p) => p.kind);
  if (mocks.length > 0) logger.warn({ mockProviders: mocks }, 'MOCK providers active: outputs are placeholders, not real work');
  logger.info({ realStages, mockStages: Object.values(handlers).filter((h) => h.mock).map((h) => h.type) }, 'stage handlers');
  logger.info({ autopilotEnabled: env.AUTOPILOT_ENABLED, videoCapUsd: env.STUDIO_MAX_VIDEO_COST_USD }, env.AUTOPILOT_ENABLED ? 'autopilot on: the Judge decides the stage gates of channels at L1' : 'autopilot off: the Judge only advises');
  // Only the credentials these vendors receive and could echo back; redacting anything else in a public reply would only hint at it.
  const credentials = [env.ELEVENLABS_API_KEY, env.RUNWARE_API_KEY, env.S3_SECRET_ACCESS_KEY, env.S3_ACCESS_KEY_ID];
  const connectivity = startConnectivityCheck(providers, logger, credentials.filter((x): x is string => !!x), env);

  return {
    env,
    logger,
    db,
    providers,
    queue,
    projects,
    runner,
    scripts: new ScriptEditing(db),
    voice,
    storyboards,
    animation,
    judge,
    autopilot,
    ideas,
    ideasScheduler,
    decisionReconciler,
    episodes,
    director,
    packager,
    publisher,
    visualCatalog,
    realStages,
    connectivity,
    async close() {
      // The job runner first, without waiting on the rest (KI-23): a running job is aborted at once and handed back to
      // the queue (no attempt used) well inside the time a shutdown is given, so the next worker resumes it.
      const runnerStopped = runner.stop();
      connectivity.stop();
      ideasScheduler.stop();
      await decisionReconciler.stop();
      director?.stop();
      autopilot.stop();
      publisher.stop();
      await publisher.settled();
      await runnerStopped;
      await ideas.settled();
      await director?.settled();
      await autopilot.settled();
      if (!overrides.db) await db.$disconnect();
    },
  };
}
