import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { VisualCatalogError, createVisualCatalog, parseArchivalUsdPerItem, parseVisualPriceOverrides, type ProviderSettings, type VisualPricingSettings } from '@docengine/providers';
import { parseScriptModels } from '@docengine/script';
import { parseStoryboardModels } from '@docengine/storyboard';
import { z } from 'zod';

/** Treat empty strings (e.g. `KEY=` in .env) as unset. */
const opt = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema);

const ProviderName = opt(z.string().trim().toLowerCase().default('mock'));

const SeriesChannels = z.string().transform((value, ctx) => {
  try { return JSON.parse(value) as unknown; }
  catch {
    ctx.addIssue({ code: 'custom', message: 'Expected a JSON mapping of profile IDs to studio channel slugs.' });
    return z.NEVER;
  }
}).pipe(z.record(z.uuid().toLowerCase(), z.string().regex(/^[a-z0-9][a-z0-9-]{0,100}$/)));

const StandardOffer = z.string().transform((value, ctx) => {
  try { return JSON.parse(value) as unknown; }
  catch {
    ctx.addIssue({ code: 'custom', message: 'Expected a JSON object describing the studio format.' });
    return z.NEVER;
  }
}).pipe(z.strictObject({
  style: z.string().trim().min(1).max(500).refine(value => !value.includes('\0')),
  sampleCents: z.int().positive().max(9_999_999),
  episodeCents: z.int().positive().max(9_999_999),
  episodeMinutes: z.int().min(1).max(120),
  revisionLimit: z.int().min(0).max(50),
  deliveryDays: z.int().min(1).max(365),
}));

/** The settings that hold the user's visual prices; each becomes the source of the rates it sets. */
const PRICE_SETTINGS = ['VISUAL_PRICE_OVERRIDES', 'ARCHIVAL_USD_PER_ITEM'] as const;
type PriceSetting = (typeof PRICE_SETTINGS)[number];

/** A setting's error message without the setting's name in front (the issue's path already names it). */
const unprefixed = (message: string, key: string) => (message.startsWith(`${key}: `) ? message.slice(key.length + 2) : message);

/** A model as compared for independence: lowercased and trimmed, without a trailing -YYYYMMDD date (a dated snapshot is the same model). */
export const modelKey = (model: string): string => model.trim().toLowerCase().replace(/-\d{8}$/, '');

/** The settings that name a model that makes the work (a per-step list names one model per step). */
const CREATOR_MODEL_SETTINGS = ['AI_MODEL', 'ANIMATION_MODEL', 'ANIMATION_QA_MODEL', 'ANIMATION_GAP_READER_MODEL', 'SCRIPT_MODELS', 'STORYBOARD_MODELS'] as const;

/** Every model that makes the work, with the setting that names it ("SCRIPT_MODELS (perform)" for a step's). */
function creatorModels(env: Partial<Record<(typeof CREATOR_MODEL_SETTINGS)[number], string>>): { setting: string; model: string }[] {
  const out: { setting: string; model: string }[] = [];
  for (const setting of ['AI_MODEL', 'ANIMATION_MODEL', 'ANIMATION_QA_MODEL', 'ANIMATION_GAP_READER_MODEL'] as const) {
    const model = env[setting];
    if (model) out.push({ setting, model });
  }
  const steps = (setting: 'SCRIPT_MODELS' | 'STORYBOARD_MODELS', parse: (spec: string | undefined) => Partial<Record<string, string>>) => {
    try {
      for (const [step, model] of Object.entries(parse(env[setting]))) if (model) out.push({ setting: `${setting} (${step})`, model });
    } catch {
      // A malformed list is refused where it is read.
    }
  };
  steps('SCRIPT_MODELS', parseScriptModels);
  steps('STORYBOARD_MODELS', parseStoryboardModels);
  return out;
}

export const EnvSchema = z
  .object({
    NODE_ENV: opt(z.enum(['development', 'test', 'production']).default('development')),
    PORT: opt(z.coerce.number().int().min(1).max(65_535).default(3000)),
    HOST: opt(z.string().default('0.0.0.0')),
    LOG_LEVEL: opt(z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info')),

    DATABASE_URL: z
      .string({ error: 'DATABASE_URL is required (PostgreSQL connection string)' })
      .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must start with postgres:// or postgresql://'),
    DATABASE_POOL_SIZE: opt(z.coerce.number().int().min(1).max(100).default(10)),

    DASHBOARD_USER: opt(z.string().min(1).default('admin')),
    DASHBOARD_PASSWORD: opt(z.string().optional()),

    // One private database per studio. No request can override its routing.
    // Billing is optional and confined to test funds in dedicated customer studios.
    STUDIO_BILLING: opt(z.enum(['off', 'sandbox', 'stripe_test']).default('off')),
    STUDIO_STANDARD_OFFER: opt(StandardOffer.optional()),
    STUDIO_STOREFRONT: opt(z.enum(['closed', 'beta', 'open']).default('closed')),
    STUDIO_PLAN_CAPACITY: opt(z.coerce.number().int().min(0).max(10000).default(0)),
    STUDIO_PLAN_PROTECTED: opt(z.coerce.number().int().min(0).max(10000).default(0)),
    STUDIO_PLAN_RECOVERY: opt(z.coerce.number().int().min(0).max(10000).default(0)),
    STUDIO_PLAN_GRACE_DAYS: opt(z.coerce.number().int().min(0).max(31).default(7)),
    STUDIO_RESERVED_SLOTS: opt(z.coerce.number().int().min(0).max(999).default(0)),
    STUDIO_PROVIDER_STOP: opt(z.enum(['true','false']).default('false').transform(x => x === 'true')),
    STUDIO_AUTO_RECOVERIES: opt(z.coerce.number().int().min(0).max(5).default(2)),
    STUDIO_REPORT_TIMEZONE: opt(z.string().max(80).refine(zone => {
      if (zone !== 'UTC' && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+$/.test(zone)) return false;
      try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
    }, 'Choose an IANA time zone such as Australia/Brisbane.').default('Australia/Brisbane')),
    STUDIO_BURST_CAP_CENTS: opt(z.coerce.number().int().min(0).max(99_999_999).default(0)),
    STUDIO_SPIKE_MULTIPLIER: opt(z.coerce.number().int().min(2).max(100).default(3)),
    STUDIO_SPIKE_MIN_CENTS: opt(z.coerce.number().int().min(1).max(9_999_999).default(100)),
    STUDIO_ORDER_LIMIT: opt(z.coerce.number().int().min(1).max(1000).default(1)),
    STUDIO_FULFILLMENT: opt(z.enum(['off', 'rehearsal', 'native']).default('off')),
    STUDIO_PRICING: opt(z.enum(['fixed', 'adaptive']).default('fixed')),
    STUDIO_COST_PER_MINUTE_CENTS: opt(z.coerce.number().int().min(1).max(9_999_999).default(667)),
    STUDIO_REVISION_BUFFER_PERCENT: opt(z.coerce.number().int().min(0).max(500).default(20)),
    STUDIO_MAX_ORDER_CALLS: opt(z.coerce.number().int().min(1).max(100_000).default(4_000)),
    STUDIO_MAX_STAGE_CALLS: opt(z.coerce.number().int().min(1).max(100_000).default(2_000)),
    STUDIO_REQUIRE_RIGHTS: opt(z.enum(['true','false']).default('false').transform(x => x === 'true')),
    STUDIO_RETENTION_DAYS: opt(z.coerce.number().int().min(0).max(3650).refine(v => v === 0 || v >= 30).default(0)),
    STUDIO_NATIVE_SAMPLES: opt(z.enum(['true','false']).default('false').transform(x => x === 'true')),
    STUDIO_SAMPLE_MODEL: opt(z.string().trim().min(1).max(100).optional()),
    STUDIO_SERIES_CHANNELS: opt(SeriesChannels.optional()),
    STUDIO_ORDER_CHANNEL: opt(z.string().regex(/^[a-z0-9][a-z0-9-]{0,100}$/).optional()),
    STUDIO_CALL_CAP_CENTS: opt(z.coerce.number().int().min(0).max(9_999_999).default(0)),
    STUDIO_ORDER_CAP_CENTS: opt(z.coerce.number().int().min(0).max(9_999_999).default(0)),
    STUDIO_MONTHLY_CAP_CENTS: opt(z.coerce.number().int().min(0).max(99_999_999).default(0)),
    STUDIO_MIN_MARGIN_PERCENT: opt(z.coerce.number().int().min(0).max(100).default(50)),
    STUDIO_OVERHEAD_CENTS: opt(z.coerce.number().int().min(0).max(9_999_999).default(0)),
    STUDIO_REHEARSAL_CENTS_PER_MINUTE: opt(z.coerce.number().int().min(0).max(99999).default(0)),
    STUDIO_PUBLIC_URL: opt(z.url().optional()),
    STRIPE_TEST_SECRET_KEY: opt(z.string().regex(/^sk_test_[a-zA-Z0-9]+$/).optional()),
    STRIPE_TEST_WEBHOOK_SECRET: opt(z.string().regex(/^whsec_[a-zA-Z0-9_]+$/).optional()),
    STRIPE_TEST_TOPUP_PRICE_ID: opt(z.string().regex(/^price_[a-zA-Z0-9_]+$/).optional()),
    STRIPE_TEST_MONTHLY_PRICE_ID: opt(z.string().regex(/^price_[a-zA-Z0-9_]+$/).optional()),
    STRIPE_TEST_TOPUP_CENTS: opt(z.coerce.number().int().min(50).max(99_999_999).optional()),
    STRIPE_TEST_MONTHLY_CENTS: opt(z.coerce.number().int().min(50).max(99_999_999).optional()),
    STUDIO_KIND: opt(z.enum(['owner', 'customer']).default('owner')),
    STUDIO_ID: opt(z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).default('owner')),
    STUDIO_NAME: opt(z.string().trim().min(1).max(80).default('Studio')),
    STUDIO_AUTH: opt(z.enum(['legacy', 'accounts']).default('legacy')),
    STUDIO_BOOTSTRAP_EMAIL: opt(z.email().max(254).toLowerCase().optional()),
    STUDIO_BOOTSTRAP_TOKEN: opt(z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).optional()),

    WORKER_ENABLED: opt(z.stringbool().default(true)),
    // Split mode: API and regular workers use production, a standalone sample worker uses preview.
    WORKER_LANE: opt(z.enum(['all', 'production', 'preview']).default('all')),
    WORKER_POLL_INTERVAL_MS: opt(z.coerce.number().int().min(50).default(1_000)),
    WORKER_CONCURRENCY: opt(z.coerce.number().int().min(1).max(16).default(1)),
    JOB_MAX_ATTEMPTS: opt(z.coerce.number().int().min(1).max(10).default(3)),
    JOB_LOCK_TIMEOUT_MS: opt(z.coerce.number().int().min(10_000).default(900_000)),

    AI_PROVIDER: ProviderName,
    RESEARCH_PROVIDER: ProviderName,
    VOICE_PROVIDER: ProviderName,
    VIDEO_PROVIDER: ProviderName,
    STORAGE_PROVIDER: ProviderName,
    RENDER_PROVIDER: ProviderName,
    PUBLISHING_PROVIDER: ProviderName,
    /** Paintings for the animated render: mock (default) or runware. */
    IMAGE_PROVIDER: ProviderName,
    /** Generated music beds: mock (default) or elevenlabs; either way off unless MUSIC_GENERATION_ENABLED=true. */
    MUSIC_PROVIDER: ProviderName,

    // Anthropic (AI_PROVIDER=anthropic)
    ANTHROPIC_API_KEY: opt(z.string().optional()),
    AI_MODEL: opt(z.string().default('claude-opus-5-5')),
    /** The research reads and the render's staging through the batch service at half price (SW-044); off asks them call by call. */
    AI_BATCH: opt(z.string().trim().toLowerCase().pipe(z.enum(['on', 'off'])).default('on')),
    // Tavily (RESEARCH_PROVIDER=tavily)
    TAVILY_API_KEY: opt(z.string().optional()),
    TAVILY_ACCESS_MODE: opt(z.enum(['api-key', 'keyless']).default('api-key')),
    /** $/credit for cost estimates: pay-as-you-go 0.008; monthly plans 0.005–0.0075. */
    TAVILY_USD_PER_CREDIT: opt(z.coerce.number().min(0).max(1).default(0.008)),

    // ElevenLabs (VOICE_PROVIDER=elevenlabs)
    ELEVENLABS_API_KEY: opt(z.string().optional()),
    /** Default voice for new voice profiles (chosen per profile; never hard-coded). */
    ELEVENLABS_VOICE_ID: opt(z.string().trim().optional()),
    /** Production default: Eleven v4. No automatic fallback to another model. */
    ELEVENLABS_MODEL_ID: opt(z.string().trim().default('eleven_v4')),
    ELEVENLABS_OUTPUT_FORMAT: opt(z.string().trim().regex(/^(mp3_\d+_\d+|pcm_\d+|wav_\d+)$/, 'use an mp3_*, wav_* or pcm_* output format').default('mp3_44100_128')),
    /** Optional: your plan's price per 1,000 characters (defaults to ElevenLabs' documented API list price per model). */
    ELEVENLABS_USD_PER_1K_CHARS: opt(z.coerce.number().min(0).max(10).optional()),
    // Runware (IMAGE_PROVIDER=runware)
    RUNWARE_API_KEY: opt(z.string().optional()),
    /** Default painting model: FLUX.2 [klein] 4B. */
    RUNWARE_MODEL: opt(z.string().trim().default('runware:400@4')),
    /** Music generation is paid and off by default: the music library comes first (ElevenLabs Music uses ELEVENLABS_API_KEY). */
    MUSIC_GENERATION_ENABLED: opt(z.stringbool().default(false)),
    // S3-compatible storage (STORAGE_PROVIDER=s3): a Railway bucket, Cloudflare R2, AWS S3…
    S3_ENDPOINT: opt(z.url().optional()),
    S3_REGION: opt(z.string().default('auto')),
    S3_BUCKET: opt(z.string().optional()),
    S3_ACCESS_KEY_ID: opt(z.string().optional()),
    S3_SECRET_ACCESS_KEY: opt(z.string().optional()),
    S3_FORCE_PATH_STYLE: opt(z.stringbool().default(false)),
    S3_SIGNED_URL_TTL_SEC: opt(z.coerce.number().int().min(60).max(604_800).default(3600)),

    // Voice stage
    /** Above this many characters a voice run or regeneration needs an explicit confirmation. */
    VOICE_CONFIRM_CHARACTERS: opt(z.coerce.number().int().min(100).max(200_000).default(3_000)),
    /** Hard ceiling on the characters one voice job may send (a full documentary is ~15,000–25,000). */
    VOICE_MAX_CHARACTERS: opt(z.coerce.number().int().min(500).max(500_000).default(40_000)),
    /** Takes generated at the same time within one job. */
    VOICE_CONCURRENCY: opt(z.coerce.number().int().min(1).max(5).default(2)),

    // Research stage
    /** Hard ceiling on one research run's estimated provider spend (USD). */
    RESEARCH_MAX_COST_USD: opt(z.coerce.number().min(0.5).max(500).default(40)),
    /** Upper bound of sources retrieved and read per run. */
    RESEARCH_MAX_SOURCES: opt(z.coerce.number().int().min(5).max(120).default(45)),

    // Story stage
    /** Hard ceiling on one story-mining or story-architecture job's estimated provider spend (USD). */
    STORY_MAX_COST_USD: opt(z.coerce.number().min(0.5).max(200).default(15)),

    // Script stage
    /** Hard ceiling on one script job's estimated provider spend (USD): a draft, a revision or a section rewrite. */
    SCRIPT_MAX_COST_USD: opt(z.coerce.number().min(0.5).max(200).default(15)),
    /** Optional per-step model overrides, e.g. "perform=<model id>" (steps: plan, write, narrate, edit, factCheck, perform). Unset steps use AI_MODEL. */
    SCRIPT_MODELS: opt(z.string().max(500).optional()),
    /** Writing Engine 2: the modes the Human Narration Pass runs in — "all" (the default), "none" (only a narration pass on its own), or a list such as "DRAFT,REFINEMENT". */
    SCRIPT_NARRATION_MODES: opt(z.string().max(200).optional()),

    // Storyboard stage (plans what is on screen; generates nothing)
    /** Hard ceiling on one storyboard job's estimated planning spend (USD): its model calls only, never the visuals it forecasts. */
    STORYBOARD_MAX_COST_USD: opt(z.coerce.number().min(0.5).max(200).default(5)),
    /** Optional per-step model overrides, e.g. "shots=<model id>" (steps: beats, shots, repair). Unset steps use AI_MODEL. */
    STORYBOARD_MODELS: opt(z.string().max(500).optional()),
    /**
     * Optional: your plan's visual prices for the storyboard's forecasts, as JSON
     * [{provider, checkedAt: "YYYY-MM-DD", confidence?: "PLAN_PRICE" | "ASSUMPTION", note?, rates: [{model?, unit, usdPerUnit}]}].
     * An entry replaces that provider's whole price list: a model it leaves out is unpriced (never $0).
     */
    VISUAL_PRICE_OVERRIDES: opt(z.string().max(20_000).optional()),
    /** Optional: an assumed licence price per archival item and the day it was set, "<usd>@<YYYY-MM-DD>" (unset: archival items are unpriced). */
    ARCHIVAL_USD_PER_ITEM: opt(z.string().max(50).optional()),

    // Animated render (Animation Engine Phase 1: an approved storyboard → a cut-out cartoon MP4)
    /** Ceiling on one render's spend (USD): its choreographer calls and the cast images the library lacks. A request above it is refused. */
    ANIMATION_MAX_COST_USD: opt(z.coerce.number().min(0.1).max(50).default(3)),
    /** Optional model for the choreographer's calls (unset: AI_MODEL). */
    ANIMATION_MODEL: opt(z.string().trim().max(100).optional()),
    /** Remotion browser tabs rendering at once (unset: the CPU count). */
    ANIMATION_RENDER_CONCURRENCY: opt(z.coerce.number().int().min(1).max(32).optional()),
    /** Optional cheaper vision model for the asset QA, the contact-sheet review and the look judge (unset: AI_MODEL). */
    ANIMATION_QA_MODEL: opt(z.string().trim().max(100).optional()),
    /**
     * Optional (KI-725, SW-065): the vision model a render asks about the white its local tests leave in a drawing (the
     * gap reader: paper seen through the drawing is cleared, a white thing is kept). Paid, once per drawing, and never
     * more than 15% of a render's ceiling in one render. Unset (the default): nobody is asked and that white stays.
     */
    ANIMATION_GAP_READER_MODEL: opt(z.string().trim().max(100).optional()),
    /**
     * Optional (KEEP-1, KI-886): the finished render (its id) whose people, places and things its story's next render
     * keeps, where the story has no kept cast yet. Unset (the default), or a render of another story: the story's last
     * finished render. Once a render has kept the story's cast, the kept cast is taken and this is not read.
     */
    ANIMATION_KEEP_CAST_FROM: opt(z.string().trim().uuid().optional()),
    /**
     * Each story keeps its own drawings (KEYGUARD-1, KI-895). On (the default: nothing has to be set), a new story files
     * every drawing under a key that ends in its own tag, and never uses or repaints a drawing of another story; a story
     * made before the tags keeps its plain keys. Only `off` turns it off: a drawing in the channel's library is then
     * found by its key alone, as before.
     */
    ANIMATION_KEY_GUARD: opt(z.string().trim().toLowerCase().pipe(z.enum(['on', 'off'])).default('on')),
    /**
     * A story's staging is kept between its renders (STAGEKEEP-1, KI-896). `report` (the default: nothing has to be
     * set): a finished render keeps what it settled on for each shot, and the next one says how many shots it would
     * take from that, while every shot is still staged by the choreographer as before. `on`: those shots are taken
     * with no model call, and only a shot told something new is staged. `off`: nothing is kept, read or said (a job
     * carried on with Retry keeps the take an earlier attempt of it saved).
     */
    ANIMATION_KEEP_STAGING: opt(z.string().trim().toLowerCase().pipe(z.enum(['off', 'report', 'on'])).default('report')),
    /**
     * Optional (STAGEKEEP-1, KI-896): the render (its id) whose kept staging that render's own story takes on purpose
     * in its next render, whatever its last finished render is. It is one setting for every story and names a render
     * of one of them: a render of any other story reads its own kept staging, as with nothing set (and so does every
     * story where the id is of no render). Unset (the default): only the staging of the story's last finished render
     * is taken. Where the named render has no kept copy, nothing is taken: every shot of its story is staged.
     */
    ANIMATION_KEEP_STAGING_FROM: opt(z.string().trim().uuid().optional()),
    /** A rendered scene whose lowest look score (0–10) is under this is re-staged once (default 6). */
    ANIMATION_LOOK_THRESHOLD: opt(z.coerce.number().min(0).max(10).default(6)),
    /**
     * The look review's re-staging (COST-3, KI-632): `on` re-stages the scenes it scores under the pass mark once, draws
     * their new pictures and judges them again. Off (the default): it lifted no score in story 1's fifth render.
     */
    ANIMATION_LOOK_RESTAGE: opt(z.string().trim().toLowerCase().pipe(z.enum(['on', 'off'])).default('off')),
    /**
     * The director's review (DIRECT-REVIEW, SW-133, KI-874): `on` has a director read the first staging of every scene
     * (text only, before anything is drawn) and send the weakest back to the choreographer once with its notes. Off (the
     * default) until the owner approves its cost.
     */
    ANIMATION_DIRECTOR_REVIEW: opt(z.string().trim().toLowerCase().pipe(z.enum(['on', 'off'])).default('off')),
    /**
     * Sound effects (SW-030): a sound one render generated is reused by every later video (the shared library). Off (the
     * default) until the owner confirms that keeping them is within the provider's terms (KNOWN_ISSUES KI-322): each
     * render generates its own, reused within that video only.
     */
    SFX_REUSE_ACROSS_VIDEOS: opt(z.stringbool().default(false)),
    /**
     * The render-speed probe (OPS-1, routes/ops.ts) once at startup: when set (10–120 seconds of video), the web process
     * starts one probe about 90 s after it starts, unless a render or assembly job runs, and logs its numbers
     * ("render probe finished"). For measuring the production instance without a dashboard sign-in; unset it after.
     */
    RENDER_PROBE_AT_BOOT_SECONDS: opt(z.coerce.number().int().min(10).max(120).optional()),
    /** The look bench (POST /api/animation/look-bench): a run still going after this many minutes is stopped and recorded INTERRUPTED (default 45). */
    LOOK_BENCH_MAX_MINUTES: opt(z.coerce.number().positive().max(1440).default(45)),

    // Studio: the Judge and the L1 autopilot (STUDIO_PLAN §3–§4, §7)
    /** The kill switch: false (default), the Judge only advises (judgements recorded and shown) and nothing is approved, sent back or started for a channel at L1. */
    AUTOPILOT_ENABLED: opt(z.stringbool().default(false)),
    /** The per-video budget across all stages (USD): before the autopilot starts a paid step, spent-so-far (the ledger) + the step's estimate must stay within it, or it escalates. */
    STUDIO_MAX_VIDEO_COST_USD: opt(z.coerce.number().min(0.5).max(500).default(15)),
    /** Optional model for the Judge's calls (unset: AI_MODEL). */
    JUDGE_MODEL: opt(z.string().trim().max(100).optional()),
    // Publishing (STUDIO_PLAN §1): a Google Cloud OAuth client with the YouTube Data API v3 (and YouTube Analytics API)
    // enabled, its consent screen in production (in "Testing" sign-ins die after 7 days), redirect URI
    // <the dashboard's URL>/api/oauth/youtube/callback. Unset: publishing is off. Also read as YT_CLIENT_ID and
    // YT_CLIENT_SECRET when neither of these is set (parseEnv).
    YOUTUBE_CLIENT_ID: opt(z.string().trim().optional()),
    YOUTUBE_CLIENT_SECRET: opt(z.string().trim().optional()),
    /** 32 bytes, base64: seals the publishing accounts' refresh tokens (unset: derived from DASHBOARD_PASSWORD). */
    TOKEN_ENCRYPTION_KEY: opt(z.string().trim().optional()),
    /** Optional model for the Packager (titles, description, thumbnail; unset: AI_MODEL). */
    PACKAGER_MODEL: opt(z.string().trim().max(100).optional()),
    /** Optional model for the Ideas agent (unset: AI_MODEL). */
    IDEAS_MODEL: opt(z.string().trim().max(100).optional()),
    /** Keep each autonomous channel's ideas topped up (only with AUTOPILOT_ENABLED, only channels above L0). */
    IDEAS_AUTOGENERATE: opt(z.stringbool().default(true)),
    /** How often the ideas scheduler looks (minutes). */
    IDEAS_INTERVAL_MINUTES: opt(z.coerce.number().int().min(5).max(10_080).default(360)),
    /** A channel with fewer ideas waiting than this gets a new batch. */
    IDEAS_MIN_WAITING: opt(z.coerce.number().int().min(1).max(20).default(3)),

    // Anthology episodes (docs/design/ANTHOLOGY_EPISODES.md §12.3)
    /** The feature flag: false (default), no episode is pitched, the episode routes answer 404 and no project is an episode's. */
    EPISODES_ENABLED: opt(z.stringbool().default(false)),
    /**
     * The ideas scheduler pitches episodes on its own (only with EPISODES_ENABLED and AUTOPILOT_ENABLED): each ACTIVE
     * anthology channel above L0 with no episode being pitched or waiting for Gate 1 is pitched one (the format's story
     * count, no brief). False (default): only the owner pitches an episode. Anthology channels get no single-film ideas
     * either way.
     */
    EPISODES_AUTOPITCH: opt(z.stringbool().default(false)),
    /** The model of an episode's independent final QA (its vision review): required with EPISODES_ENABLED, and never a model that makes the work. */
    QA_MODEL: opt(z.string().trim().max(100).optional()),

    // The owner's own currency (SW-028, E14). Every cost is kept and capped in US dollars; the dashboard shows "about
    // A$X" beside each US-dollar amount, labelled approximate, when a rate is set. Neither is a secret: the dashboard
    // reads both from GET /api/display.
    /** The currency the approximate amount is shown in: an ISO 4217 code (default AUD, shown as A$). */
    DISPLAY_CURRENCY: opt(
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{3}$/, 'a three-letter currency code, such as AUD')
        .default('AUD'),
    ),
    /** How many of DISPLAY_CURRENCY one US dollar buys, a plain number (1.53). Unset (default): nothing extra is shown. Set by hand; nothing fetches it. */
    DISPLAY_FX_RATE: opt(z.coerce.number().positive().max(100_000).optional()),

    /** Directory of the built dashboard. Defaults to apps/web/dist. */
    WEB_DIST_DIR: opt(z.string().optional()),
    /** Set by Railway on deploys; shown on /api/health. */
    RAILWAY_GIT_COMMIT_SHA: opt(z.string().optional()),
  })
  .superRefine((env, ctx) => {
    if (env.WORKER_LANE === 'preview' && env.WORKER_CONCURRENCY !== 1) {
      ctx.addIssue({ code: 'custom', path: ['WORKER_CONCURRENCY'], message: 'The preview worker requires WORKER_CONCURRENCY=1' });
    }
    if (env.NODE_ENV === 'production' && env.WORKER_LANE !== 'all' && env.STORAGE_PROVIDER === 'mock') {
      ctx.addIssue({ code: 'custom', path: ['STORAGE_PROVIDER'], message: 'Separate production and preview processes require shared durable storage' });
    }
    if (env.NODE_ENV === 'production' && env.WORKER_LANE === 'preview' && env.AI_PROVIDER === 'mock') {
      ctx.addIssue({ code: 'custom', path: ['AI_PROVIDER'], message: 'The preview worker requires the real animation renderer' });
    }
    if (env.STUDIO_BILLING !== 'off' && (env.STUDIO_KIND !== 'customer' || env.STUDIO_AUTH !== 'accounts')) {
      ctx.addIssue({ code: 'custom', path: ['STUDIO_BILLING'], message: 'Billing requires a dedicated customer studio using individual accounts.' });
    }
    if (env.STUDIO_STOREFRONT !== 'closed' && (env.STUDIO_BILLING !== 'sandbox' || env.STUDIO_FULFILLMENT !== 'rehearsal' ||
      env.STUDIO_KIND !== 'customer' || env.STUDIO_AUTH !== 'accounts' || !env.STUDIO_STANDARD_OFFER)) {
      ctx.addIssue({ code: 'custom', path: ['STUDIO_STOREFRONT'], message: 'The storefront requires an isolated customer rehearsal with accounts, sandbox billing and a standard offer.' });
    }
    if (env.STUDIO_RESERVED_SLOTS >= env.STUDIO_ORDER_LIMIT) {
      ctx.addIssue({ code: 'custom', path: ['STUDIO_RESERVED_SLOTS'], message: 'Leave at least one customer slot within STUDIO_ORDER_LIMIT.' });
    }
    if (env.STUDIO_NATIVE_SAMPLES && (env.STUDIO_FULFILLMENT !== 'native' || !env.ELEVENLABS_VOICE_ID)) {
      ctx.addIssue({ code: 'custom', path: ['STUDIO_NATIVE_SAMPLES'], message: 'Personalised samples require the native studio and a configured narration voice.' });
    }
    if (env.STUDIO_NATIVE_SAMPLES) {
      const priced = ['claude-opus-5-5','claude-opus-5','claude-opus-4-8','claude-sonnet-5-5','claude-haiku-4-5','claude-fable-5-1'];
      if (!priced.includes(env.AI_MODEL) || !priced.includes(env.ANIMATION_QA_MODEL ?? '') ||
        (env.STUDIO_SAMPLE_MODEL && !priced.includes(env.STUDIO_SAMPLE_MODEL)) ||
        [env.AI_MODEL, env.STUDIO_SAMPLE_MODEL].includes(env.ANIMATION_QA_MODEL)) {
        ctx.addIssue({ code: 'custom', path: ['STUDIO_NATIVE_SAMPLES'], message: 'Samples require supported planner models and a separate priced visual reviewer.' });
      }
    }
    if (env.STUDIO_FULFILLMENT !== 'off') {
      const fail = (message: string) => ctx.addIssue({ code: 'custom', path: ['STUDIO_FULFILLMENT'], message });
      if (env.STUDIO_BILLING === 'off' || !env.STUDIO_STANDARD_OFFER) fail('Configure customer billing and a standard offer first.');
      if (env.YOUTUBE_CLIENT_ID || env.YOUTUBE_CLIENT_SECRET || env.PUBLISHING_PROVIDER !== 'mock') fail('Order automation cannot publish or use publishing credentials.');
      if (env.STUDIO_FULFILLMENT === 'native') {
        if (env.STUDIO_BILLING !== 'sandbox') fail('Native production requires owner-issued sandbox funds. Stripe test payments cannot fund paid work.');
        if (!env.STUDIO_CALL_CAP_CENTS || !env.STUDIO_ORDER_CAP_CENTS || !env.STUDIO_MONTHLY_CAP_CENTS) fail('Set positive call, order and monthly limits in USD cents.');
        if (!env.STUDIO_ORDER_CHANNEL || !env.AUTOPILOT_ENABLED || env.IDEAS_AUTOGENERATE || env.EPISODES_ENABLED || env.AI_BATCH !== 'off') {
          fail('Select an order channel, enable the single-film autopilot and disable ideas, anthology episodes and AI batches.');
        }
        if (env.AI_PROVIDER !== 'anthropic' || env.RESEARCH_PROVIDER !== 'tavily' || env.VOICE_PROVIDER !== 'elevenlabs'
            || env.IMAGE_PROVIDER !== 'runware' || env.STORAGE_PROVIDER !== 's3' || !env.ANIMATION_QA_MODEL || !env.JUDGE_MODEL) {
          fail('Native orders require supported production providers, durable storage, a look check and an explicit Judge.');
        }
      } else if ([env.AI_PROVIDER, env.RESEARCH_PROVIDER, env.VOICE_PROVIDER, env.IMAGE_PROVIDER, env.MUSIC_PROVIDER, env.VIDEO_PROVIDER, env.RENDER_PROVIDER]
        .some(name => name !== 'mock') || env.AUTOPILOT_ENABLED || env.MUSIC_GENERATION_ENABLED) {
        fail('Rehearsals require mock generation providers and a disabled autopilot.');
      }
    }
    if (env.STUDIO_BILLING === 'stripe_test') {
      const required = ['STUDIO_PUBLIC_URL', 'STRIPE_TEST_SECRET_KEY', 'STRIPE_TEST_WEBHOOK_SECRET', 'STRIPE_TEST_TOPUP_PRICE_ID',
        'STRIPE_TEST_MONTHLY_PRICE_ID', 'STRIPE_TEST_TOPUP_CENTS', 'STRIPE_TEST_MONTHLY_CENTS'] as const;
      for (const key of required) if (!env[key]) ctx.addIssue({ code: 'custom', path: [key], message: 'Required in Stripe test mode' });
      if (env.STRIPE_TEST_TOPUP_PRICE_ID === env.STRIPE_TEST_MONTHLY_PRICE_ID) {
        ctx.addIssue({ code: 'custom', path: ['STRIPE_TEST_MONTHLY_PRICE_ID'], message: 'Monthly and one-time prices must differ.' });
      }
      if (env.STUDIO_PUBLIC_URL) {
        const url = URL.parse(env.STUDIO_PUBLIC_URL);
        const local = env.NODE_ENV !== 'production' && url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (!url || (!local && url.protocol !== 'https:') || url.origin !== env.STUDIO_PUBLIC_URL) {
          ctx.addIssue({ code: 'custom', path: ['STUDIO_PUBLIC_URL'], message: 'Use an HTTPS origin without credentials, paths or a trailing slash.' });
        }
      }
    }
    if (env.STUDIO_KIND === 'customer' && (env.STUDIO_ID === 'owner' || env.STUDIO_AUTH !== 'accounts')) {
      ctx.addIssue({ code: 'custom', path: ['STUDIO_ID'], message: 'Customer studios require a unique STUDIO_ID and STUDIO_AUTH=accounts' });
    }
    if (!!env.STUDIO_BOOTSTRAP_EMAIL !== !!env.STUDIO_BOOTSTRAP_TOKEN || (env.STUDIO_AUTH === 'legacy' && env.STUDIO_BOOTSTRAP_EMAIL)) {
      ctx.addIssue({ code: 'custom', path: ['STUDIO_AUTH'], message: 'Set both bootstrap values together, in accounts mode only' });
    }
    // Existing installations may already have tokens protected by the legacy password.
    // Never fall back to the local development key for a connected account.
    if (env.STUDIO_AUTH === 'accounts' && env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET
      && !env.TOKEN_ENCRYPTION_KEY && (env.STUDIO_KIND === 'customer' || (env.DASHBOARD_PASSWORD?.length ?? 0) < 12)) {
      ctx.addIssue({ code: 'custom', path: ['TOKEN_ENCRYPTION_KEY'], message: 'Publishing with studio accounts requires a private token key. Retain the original key on existing owner studios.' });
    }
    if (env.STUDIO_AUTH === 'legacy' && env.NODE_ENV === 'production' && (!env.DASHBOARD_PASSWORD || env.DASHBOARD_PASSWORD.length < 12)) {
      ctx.addIssue({
        code: 'custom',
        path: ['DASHBOARD_PASSWORD'],
        message: 'DASHBOARD_PASSWORD (at least 12 characters) is required in production: the dashboard can start paid generation jobs',
      });
    }
    try {
      parseStoryboardModels(env.STORYBOARD_MODELS);
    } catch (err) {
      ctx.addIssue({ code: 'custom', path: ['STORYBOARD_MODELS'], message: unprefixed(err instanceof Error ? err.message : String(err), 'STORYBOARD_MODELS') });
    }
    // The visual prices are checked against the catalog now, each setting on its own, then together (both may price one provider).
    const pricing = PRICE_SETTINGS.filter((key) => env[key] !== undefined);
    const priced = (keys: readonly PriceSetting[]) => {
      try {
        createVisualCatalog(visualPricingSettings(Object.fromEntries(keys.map((key) => [key, env[key]]))));
        return true;
      } catch (err) {
        if (!(err instanceof VisualCatalogError)) throw err;
        ctx.addIssue({ code: 'custom', path: [keys[0]!], message: unprefixed(err.message, keys[0]!) });
        return false;
      }
    };
    if (pricing.map((key) => priced([key])).every(Boolean) && pricing.length > 1) priced(pricing);
    // An episode's final QA is independent of the work it checks: its review runs on a model of its own, never on a
    // model that made any of the work.
    if (env.EPISODES_ENABLED) {
      if (!env.QA_MODEL) {
        ctx.addIssue({ code: 'custom', path: ['QA_MODEL'], message: "QA_MODEL is required when EPISODES_ENABLED=true: an episode's final QA runs on a model of its own" });
      } else {
        const qa = modelKey(env.QA_MODEL);
        const clashes = creatorModels(env).filter((c) => modelKey(c.model) === qa);
        if (clashes.length > 0) {
          ctx.addIssue({
            code: 'custom',
            path: ['QA_MODEL'],
            message: `QA_MODEL is the same model as ${clashes.map((c) => c.setting).join(', ')}: an episode's final QA runs on a model that makes none of the work (${CREATOR_MODEL_SETTINGS.join(', ')})`,
          });
        }
      }
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export class EnvError extends Error {
  constructor(issues: z.core.$ZodIssue[]) {
    super(`Invalid environment configuration:\n${issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`);
    this.name = 'EnvError';
  }
}

/**
 * The publishing client is also accepted as YT_CLIENT_ID / YT_CLIENT_SECRET (a Google OAuth client shared with another
 * project keeps that project's names). Taken as a pair, and only when neither YOUTUBE_ name is set, so the two halves
 * of one client are never mixed with another's.
 */
function withAliases(source: Record<string, string | undefined>): Record<string, string | undefined> {
  const set = (v: string | undefined) => v !== undefined && v.trim() !== '';
  if (set(source.YOUTUBE_CLIENT_ID) || set(source.YOUTUBE_CLIENT_SECRET)) return source;
  if (!set(source.YT_CLIENT_ID) && !set(source.YT_CLIENT_SECRET)) return source;
  return { ...source, YOUTUBE_CLIENT_ID: source.YT_CLIENT_ID, YOUTUBE_CLIENT_SECRET: source.YT_CLIENT_SECRET };
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = EnvSchema.safeParse(withAliases(source));
  if (!result.success) throw new EnvError(result.error.issues);
  return result.data;
}

/**
 * Loads the repository-root .env in local development (existing variables
 * always win), then validates. Railway injects variables directly.
 */
export function loadEnv(): Env {
  for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
      break;
    }
  }
  return parseEnv(process.env);
}

/** Typed provider configuration (credentials stay server-side). */
export function providerSettings(env: Env): ProviderSettings {
  return {
    anthropic: { model: env.AI_MODEL, batch: env.AI_BATCH === 'on', ...(env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {}) },
    tavily: {
      keyless: env.TAVILY_ACCESS_MODE === 'keyless',
      usdPerCredit: env.TAVILY_USD_PER_CREDIT,
      ...(env.TAVILY_API_KEY && env.TAVILY_ACCESS_MODE !== 'keyless' ? { apiKey: env.TAVILY_API_KEY } : {}),
    },
    elevenlabs: {
      model: env.ELEVENLABS_MODEL_ID,
      outputFormat: env.ELEVENLABS_OUTPUT_FORMAT,
      ...(env.ELEVENLABS_API_KEY ? { apiKey: env.ELEVENLABS_API_KEY } : {}),
      ...(env.ELEVENLABS_VOICE_ID ? { voiceId: env.ELEVENLABS_VOICE_ID } : {}),
      ...(env.ELEVENLABS_USD_PER_1K_CHARS !== undefined ? { usdPer1kChars: env.ELEVENLABS_USD_PER_1K_CHARS } : {}),
    },
    runware: { model: env.RUNWARE_MODEL, ...(env.RUNWARE_API_KEY ? { apiKey: env.RUNWARE_API_KEY } : {}) },
    music: { enabled: env.MUSIC_GENERATION_ENABLED },
    s3: {
      region: env.S3_REGION,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      signedUrlTtlSec: env.S3_SIGNED_URL_TTL_SEC,
      ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
      ...(env.S3_BUCKET ? { bucket: env.S3_BUCKET } : {}),
      ...(env.S3_ACCESS_KEY_ID ? { accessKeyId: env.S3_ACCESS_KEY_ID } : {}),
      ...(env.S3_SECRET_ACCESS_KEY ? { secretAccessKey: env.S3_SECRET_ACCESS_KEY } : {}),
    },
  };
}

/**
 * The user's visual prices for the storyboard's cost forecasts: plan prices
 * per provider and the assumed archival licence price. Without them the
 * catalog's own published prices apply, and what has none is unpriced
 * (never $0). The catalog is never called and buys nothing.
 */
export function visualPricingSettings(env: Partial<Record<PriceSetting, string>>): VisualPricingSettings {
  return {
    overrides: [
      ...(env.VISUAL_PRICE_OVERRIDES ? parseVisualPriceOverrides(env.VISUAL_PRICE_OVERRIDES, 'VISUAL_PRICE_OVERRIDES') : []),
      ...(env.ARCHIVAL_USD_PER_ITEM ? [parseArchivalUsdPerItem(env.ARCHIVAL_USD_PER_ITEM, 'ARCHIVAL_USD_PER_ITEM')] : []),
    ],
  };
}

export function providerSelection(env: Env) {
  return {
    ai: env.AI_PROVIDER,
    research: env.RESEARCH_PROVIDER,
    voice: env.VOICE_PROVIDER,
    video: env.VIDEO_PROVIDER,
    storage: env.STORAGE_PROVIDER,
    render: env.RENDER_PROVIDER,
    publishing: env.PUBLISHING_PROVIDER,
    image: env.IMAGE_PROVIDER,
    music: env.MUSIC_PROVIDER,
  };
}
