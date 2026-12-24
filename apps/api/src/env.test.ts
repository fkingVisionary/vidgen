import { describe, expect, it } from 'vitest';
import { createProviders } from '@docengine/providers';
import { frameRenderOptions } from './container.ts';
import { sampleModel } from './order-model.ts';
import { EnvError, parseEnv, providerSelection, providerSettings, visualPricingSettings } from './env.ts';

const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db' };

describe('parseEnv', () => {
  it('validates studio headroom, retries, anomaly thresholds and reporting timezone', () => {
    expect(parseEnv(base)).toMatchObject({ STUDIO_REPORT_TIMEZONE: 'Australia/Brisbane', STUDIO_BURST_CAP_CENTS: 0,
      STUDIO_AUTO_RECOVERIES: 2, STUDIO_RESERVED_SLOTS: 0, STUDIO_SPIKE_MIN_CENTS: 100, STUDIO_SPIKE_MULTIPLIER: 3 });
    for (const invalid of [{ STUDIO_REPORT_TIMEZONE: 'Mars/Olympus' }, { STUDIO_RESERVED_SLOTS: '1' },
      { STUDIO_BURST_CAP_CENTS: '-1' }, { STUDIO_SPIKE_MIN_CENTS: '0' }, { STUDIO_SPIKE_MULTIPLIER: '1' },
      { STUDIO_AUTO_RECOVERIES: '6' }]) expect(() => parseEnv({ ...base, ...invalid })).toThrow(EnvError);
    expect(parseEnv({ ...base, STUDIO_ORDER_LIMIT: '3', STUDIO_RESERVED_SLOTS: '1' }).STUDIO_RESERVED_SLOTS).toBe(1);
  });

  it('only enables generation for an explicitly budgeted, dedicated native studio', () => {
    expect(parseEnv(base).STUDIO_FULFILLMENT).toBe('off');
    const customer = {
      ...base, STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts', STUDIO_ID: 'client', STUDIO_BILLING: 'sandbox',
      STUDIO_STANDARD_OFFER: JSON.stringify({ style: 'Illustrated', sampleCents: 1000, episodeCents: 20000, episodeMinutes: 10, revisionLimit: 1, deliveryDays: 7 }),
      STUDIO_FULFILLMENT: 'rehearsal',
    };
    expect(parseEnv(customer).STUDIO_CALL_CAP_CENTS).toBe(0);
    expect(() => parseEnv({ ...customer, IMAGE_PROVIDER: 'runware' })).toThrow('STUDIO_FULFILLMENT');
    const native = {
      ...customer, STUDIO_FULFILLMENT: 'native', STUDIO_ORDER_CHANNEL: 'studio', STUDIO_CALL_CAP_CENTS: '1000',
      STUDIO_ORDER_CAP_CENTS: '4000', STUDIO_MONTHLY_CAP_CENTS: '20000', AI_BATCH: 'off', AUTOPILOT_ENABLED: 'true',
      IDEAS_AUTOGENERATE: 'false', RESEARCH_PROVIDER: 'tavily', AI_PROVIDER: 'anthropic', IMAGE_PROVIDER: 'runware',
      VOICE_PROVIDER: 'elevenlabs', STORAGE_PROVIDER: 's3', JUDGE_MODEL: 'judge', ANIMATION_QA_MODEL: 'vision',
    };
    expect(parseEnv(native).STUDIO_MIN_MARGIN_PERCENT).toBe(50);
    expect(parseEnv(native)).toMatchObject({ STUDIO_PRICING: 'fixed', STUDIO_NATIVE_SAMPLES: false });
    const personal = { ...native, STUDIO_NATIVE_SAMPLES: 'true', ELEVENLABS_VOICE_ID: 'test',
      STUDIO_SAMPLE_MODEL: 'claude-haiku-4-5', ANIMATION_QA_MODEL: 'claude-sonnet-5-5' };
    const env = parseEnv(personal);
    const order = { kind: 'SAMPLE', revisionsUsed: 0, brief: 'Quiet coast', creative: { script: '' } };
    expect(sampleModel(env, order)).toBe('claude-haiku-4-5');
    for (const change of [{ revisionsUsed: 1 }, { brief: 'x'.repeat(801) }, { kind: 'EPISODE' }]) {
      expect(sampleModel(env, { ...order, ...change })).toBe(env.AI_MODEL);
    }
    expect(sampleModel({ ...env, STUDIO_SAMPLE_MODEL: 'claude-fable-5-1' }, order)).toBe(env.AI_MODEL);
    for (const change of [{ ELEVENLABS_VOICE_ID: '' }, { ANIMATION_QA_MODEL: personal.STUDIO_SAMPLE_MODEL }, { STUDIO_SAMPLE_MODEL: 'unpriced' }]) {
      expect(() => parseEnv({ ...personal, ...change })).toThrow(/STUDIO_NATIVE_SAMPLES/);
    }
    expect(() => parseEnv({ ...native, STUDIO_KIND: 'owner' })).toThrow('STUDIO_BILLING');
    for (const invalid of [
      { STUDIO_BILLING: 'stripe_test' }, { STUDIO_BILLING: 'off' }, { STUDIO_STANDARD_OFFER: '' },
      { STUDIO_CALL_CAP_CENTS: '0' }, { STUDIO_ORDER_CAP_CENTS: '0' }, { STUDIO_MONTHLY_CAP_CENTS: '0' },
      { AI_BATCH: 'on' }, { EPISODES_ENABLED: 'true' }, { YOUTUBE_CLIENT_ID: 'disallowed' }, { IDEAS_AUTOGENERATE: 'true' },
    ]) expect(() => parseEnv({ ...native, ...invalid })).toThrow('STUDIO_FULFILLMENT');
  });

  it('defaults to one prepaid slot and manual quotes and rejects incomplete or fractional pricing', () => {
    const env = parseEnv(base);
    expect(env.STUDIO_BILLING).toBe('off');
    expect(env.STUDIO_ORDER_LIMIT).toBe(1);
    expect(env.STUDIO_STANDARD_OFFER).toBeUndefined();
    const offer = { style: 'Flat', sampleCents: 1800, episodeCents: 30000, episodeMinutes: 25, revisionLimit: 1, deliveryDays: 7 };
    expect(parseEnv({ ...base, STUDIO_STANDARD_OFFER: JSON.stringify(offer) }).STUDIO_STANDARD_OFFER).toEqual(offer);
    for (const value of ['{', '{}', JSON.stringify({ ...offer, sampleCents: 0.5 }), JSON.stringify({ ...offer, episodeMinutes: 121 })]) {
      expect(() => parseEnv({ ...base, STUDIO_STANDARD_OFFER: value })).toThrow(/STUDIO_STANDARD_OFFER/);
    }
    expect(() => parseEnv({ ...base, STUDIO_ORDER_LIMIT: '0' })).toThrow(/STUDIO_ORDER_LIMIT/);
  });

  it('uses one shared lane by default and validates the dedicated worker before startup', () => {
    expect(parseEnv(base).WORKER_LANE).toBe('all');
    expect(parseEnv({ ...base, WORKER_LANE: 'production' }).WORKER_LANE).toBe('production');
    expect(() => parseEnv({ ...base, WORKER_LANE: 'typo' })).toThrow(/WORKER_LANE/);
    expect(() => parseEnv({ ...base, WORKER_LANE: 'preview', WORKER_CONCURRENCY: '2' })).toThrow(/WORKER_CONCURRENCY/);
    const preview = { ...base, WORKER_LANE: 'preview', NODE_ENV: 'production', DASHBOARD_PASSWORD: 'a-test-password' };
    expect(() => parseEnv(preview)).toThrow(/STORAGE_PROVIDER/);
    expect(() => parseEnv({ ...preview, STORAGE_PROVIDER: 's3' })).toThrow(/AI_PROVIDER/);
    expect(parseEnv({ ...preview, STORAGE_PROVIDER: 's3', AI_PROVIDER: 'anthropic' }).WORKER_LANE).toBe('preview');
  });

  it('applies defaults, including all-mock providers', () => {
    const env = parseEnv(base);
    expect(env).toMatchObject({ NODE_ENV: 'development', PORT: 3000, WORKER_ENABLED: true, JOB_MAX_ATTEMPTS: 3 });
    expect(Object.values(providerSelection(env))).toEqual(Array(9).fill('mock'));
  });

  it('treats empty values from .env as unset', () => {
    const env = parseEnv({ ...base, PORT: '', DASHBOARD_PASSWORD: '', VOICE_PROVIDER: '' });
    expect(env.PORT).toBe(3000);
    expect(env.DASHBOARD_PASSWORD).toBeUndefined();
    expect(env.VOICE_PROVIDER).toBe('mock');
  });

  it('ANIMATION_RENDER_CONCURRENCY reaches the episode frame render too, as it does the story renders (KI-300)', () => {
    expect(frameRenderOptions(parseEnv({ ...base, ANIMATION_RENDER_CONCURRENCY: '2' }))).toEqual({ concurrency: 2 });
    expect(frameRenderOptions(parseEnv({ ...base, ANIMATION_RENDER_CONCURRENCY: '', ANIMATION_QA_MODEL: 'look-model' }))).toEqual({ qaModel: 'look-model' });
    expect(frameRenderOptions(parseEnv(base))).toEqual({});
  });

  it('asks no gap reader unless ANIMATION_GAP_READER_MODEL names its model (KI-725, SW-065: a paid call, off by default)', () => {
    expect(parseEnv(base).ANIMATION_GAP_READER_MODEL).toBeUndefined();
    expect(parseEnv({ ...base, ANIMATION_GAP_READER_MODEL: '' }).ANIMATION_GAP_READER_MODEL).toBeUndefined();
    // Spaces alone name no model: off.
    expect(parseEnv({ ...base, ANIMATION_GAP_READER_MODEL: '   ' }).ANIMATION_GAP_READER_MODEL).toBeFalsy();
    expect(parseEnv({ ...base, ANIMATION_GAP_READER_MODEL: ' reader-model ' }).ANIMATION_GAP_READER_MODEL).toBe('reader-model');
    // The writing model may read the drawings too: it makes the work either way.
    const env = parseEnv({ ...base, EPISODES_ENABLED: 'true', AI_MODEL: 'maker-model', ANIMATION_GAP_READER_MODEL: 'maker-model', QA_MODEL: 'checker-model' });
    expect([env.ANIMATION_GAP_READER_MODEL, env.QA_MODEL]).toEqual(['maker-model', 'checker-model']);
  });

  it('coerces numbers and booleans', () => {
    const env = parseEnv({ ...base, PORT: '8080', WORKER_ENABLED: 'false', WORKER_CONCURRENCY: '2' });
    expect(env).toMatchObject({ PORT: 8080, WORKER_ENABLED: false, WORKER_CONCURRENCY: 2 });
  });

  it('requires a database URL', () => {
    expect(() => parseEnv({})).toThrow(EnvError);
    expect(() => parseEnv({ DATABASE_URL: 'mysql://x' })).toThrow(/must start with postgres/);
  });

  it('refuses to run in production without a strong dashboard password', () => {
    expect(() => parseEnv({ ...base, NODE_ENV: 'production' })).toThrow(/DASHBOARD_PASSWORD/);
    expect(() => parseEnv({ ...base, NODE_ENV: 'production', DASHBOARD_PASSWORD: 'short' })).toThrow(/DASHBOARD_PASSWORD/);
    expect(parseEnv({ ...base, NODE_ENV: 'production', DASHBOARD_PASSWORD: 'a-long-enough-secret' }).NODE_ENV).toBe('production');
  });
});

describe('the publishing client', () => {
  it('reads YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET', () => {
    const env = parseEnv({ ...base, YOUTUBE_CLIENT_ID: 'id-a', YOUTUBE_CLIENT_SECRET: 'secret-a' });
    expect([env.YOUTUBE_CLIENT_ID, env.YOUTUBE_CLIENT_SECRET]).toEqual(['id-a', 'secret-a']);
  });
  it('takes YT_CLIENT_ID and YT_CLIENT_SECRET when neither YOUTUBE_ name is set (a client shared with another project)', () => {
    const env = parseEnv({ ...base, YT_CLIENT_ID: ' id-b ', YT_CLIENT_SECRET: 'secret-b' });
    expect([env.YOUTUBE_CLIENT_ID, env.YOUTUBE_CLIENT_SECRET]).toEqual(['id-b', 'secret-b']);
  });
  it('never mixes the two pairs: one YOUTUBE_ name set keeps the YT_ names out', () => {
    const env = parseEnv({ ...base, YOUTUBE_CLIENT_ID: 'id-a', YT_CLIENT_ID: 'id-b', YT_CLIENT_SECRET: 'secret-b' });
    expect([env.YOUTUBE_CLIENT_ID, env.YOUTUBE_CLIENT_SECRET]).toEqual(['id-a', undefined]);
  });
  it('leaves publishing off when neither pair is set', () => {
    const env = parseEnv(base);
    expect([env.YOUTUBE_CLIENT_ID, env.YOUTUBE_CLIENT_SECRET]).toEqual([undefined, undefined]);
  });
});

describe('anthology episodes', () => {
  it('are off by default, and need no QA model while off', () => {
    const env = parseEnv(base);
    expect(env.EPISODES_ENABLED).toBe(false);
    expect(env.QA_MODEL).toBeUndefined();
    expect(parseEnv({ ...base, EPISODES_ENABLED: 'false', QA_MODEL: env.AI_MODEL }).QA_MODEL).toBe(env.AI_MODEL);
  });

  it('pitch no episode on their own unless EPISODES_AUTOPITCH is on (default off)', () => {
    expect(parseEnv(base).EPISODES_AUTOPITCH).toBe(false);
    expect(parseEnv({ ...base, EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model' }).EPISODES_AUTOPITCH).toBe(false);
    expect(parseEnv({ ...base, EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model', EPISODES_AUTOPITCH: 'true' }).EPISODES_AUTOPITCH).toBe(true);
  });

  it('refuse to start without a QA model when enabled', () => {
    expect(() => parseEnv({ ...base, EPISODES_ENABLED: 'true' })).toThrow(/QA_MODEL: QA_MODEL is required when EPISODES_ENABLED=true/);
    expect(() => parseEnv({ ...base, EPISODES_ENABLED: 'true', QA_MODEL: '' })).toThrow(/QA_MODEL is required/);
    expect(() => parseEnv({ ...base, EPISODES_ENABLED: 'true', QA_MODEL: '   ' })).toThrow(/QA_MODEL is required/);
  });

  it('refuse to start when the QA model is the model that makes the work (AI_MODEL, its default included)', () => {
    const makers = parseEnv(base).AI_MODEL;
    expect(() => parseEnv({ ...base, EPISODES_ENABLED: 'true', QA_MODEL: makers })).toThrow(/QA_MODEL: QA_MODEL is the same model as AI_MODEL: an episode's final QA runs on a model that makes none of the work/);
    expect(() => parseEnv({ ...base, EPISODES_ENABLED: 'true', AI_MODEL: 'maker-model', QA_MODEL: ' Maker-Model ' })).toThrow(/QA_MODEL is the same model as AI_MODEL:/);
  });

  it('refuse to start when the QA model is any model that makes the work, naming each setting it clashes with', () => {
    const on = { ...base, EPISODES_ENABLED: 'true', AI_MODEL: 'maker-model' };
    expect(() => parseEnv({ ...on, ANIMATION_MODEL: 'stager-model', QA_MODEL: 'stager-model' })).toThrow(/QA_MODEL is the same model as ANIMATION_MODEL:/);
    expect(() => parseEnv({ ...on, ANIMATION_QA_MODEL: 'look-model', QA_MODEL: 'look-model' })).toThrow(/QA_MODEL is the same model as ANIMATION_QA_MODEL:/);
    // The gap reader clears paper out of the drawings: it makes the work too.
    expect(() => parseEnv({ ...on, ANIMATION_GAP_READER_MODEL: 'reader-model', QA_MODEL: 'Reader-Model-20260101' })).toThrow(/QA_MODEL is the same model as ANIMATION_GAP_READER_MODEL:/);
    expect(() => parseEnv({ ...on, SCRIPT_MODELS: 'plan=planner-model, perform=voice-model', QA_MODEL: 'voice-model' })).toThrow(/QA_MODEL is the same model as SCRIPT_MODELS \(perform\):/);
    expect(() => parseEnv({ ...on, STORYBOARD_MODELS: 'shots=shot-model', QA_MODEL: 'shot-model' })).toThrow(/QA_MODEL is the same model as STORYBOARD_MODELS \(shots\):/);
    expect(() => parseEnv({ ...on, ANIMATION_MODEL: 'maker-model', SCRIPT_MODELS: 'write=maker-model', QA_MODEL: 'maker-model' })).toThrow(
      /QA_MODEL is the same model as AI_MODEL, ANIMATION_MODEL, SCRIPT_MODELS \(write\):/,
    );
  });

  it('compare models without case, surrounding spaces or a trailing -YYYYMMDD date', () => {
    const on = { ...base, EPISODES_ENABLED: 'true', AI_MODEL: 'maker-model' };
    expect(() => parseEnv({ ...on, QA_MODEL: 'Maker-Model-20260101' })).toThrow(/QA_MODEL is the same model as AI_MODEL:/);
    expect(() => parseEnv({ ...on, ANIMATION_QA_MODEL: ' Look-Model-20251130 ', QA_MODEL: 'look-model' })).toThrow(/QA_MODEL is the same model as ANIMATION_QA_MODEL:/);
    expect(() => parseEnv({ ...on, STORYBOARD_MODELS: 'repair=Shot-Model-20250101', QA_MODEL: 'shot-model-20260601' })).toThrow(/QA_MODEL is the same model as STORYBOARD_MODELS \(repair\):/);
    // Anything else is another model.
    for (const qa of ['maker-model-2', 'maker-model-v2', 'maker-model-2026', 'maker-model-20260101-preview']) expect(parseEnv({ ...on, QA_MODEL: qa }).QA_MODEL).toBe(qa);
  });

  it('start with a QA model of their own', () => {
    expect(parseEnv({ ...base, EPISODES_ENABLED: 'true', AI_MODEL: 'maker-model', QA_MODEL: 'checker-model' })).toMatchObject({ EPISODES_ENABLED: true, AI_MODEL: 'maker-model', QA_MODEL: 'checker-model' });
    expect(parseEnv({ ...base, EPISODES_ENABLED: 'true', QA_MODEL: 'checker-model' }).EPISODES_ENABLED).toBe(true);
    const all = { ANIMATION_MODEL: 'stager-model', ANIMATION_QA_MODEL: 'look-model', ANIMATION_GAP_READER_MODEL: 'reader-model', SCRIPT_MODELS: 'perform=voice-model', STORYBOARD_MODELS: 'shots=shot-model' };
    expect(parseEnv({ ...base, ...all, EPISODES_ENABLED: 'true', AI_MODEL: 'maker-model', QA_MODEL: 'checker-model' }).QA_MODEL).toBe('checker-model');
  });
});

describe("the look review's re-staging setting (COST-3, KI-632)", () => {
  it('is off unless ANIMATION_LOOK_RESTAGE is on, and refuses other values', () => {
    expect(parseEnv(base).ANIMATION_LOOK_RESTAGE).toBe('off');
    expect(parseEnv({ ...base, ANIMATION_LOOK_RESTAGE: '' }).ANIMATION_LOOK_RESTAGE).toBe('off');
    expect(parseEnv({ ...base, ANIMATION_LOOK_RESTAGE: ' ON ' }).ANIMATION_LOOK_RESTAGE).toBe('on');
    expect(parseEnv({ ...base, ANIMATION_LOOK_RESTAGE: 'off' }).ANIMATION_LOOK_RESTAGE).toBe('off');
    expect(() => parseEnv({ ...base, ANIMATION_LOOK_RESTAGE: 'sometimes' })).toThrow(/ANIMATION_LOOK_RESTAGE/);
  });

  it('keeps each story\'s drawings its own unless ANIMATION_KEY_GUARD is off (KEYGUARD-1, KI-895), and refuses other values', () => {
    expect(parseEnv(base).ANIMATION_KEY_GUARD).toBe('on');
    expect(parseEnv({ ...base, ANIMATION_KEY_GUARD: '' }).ANIMATION_KEY_GUARD).toBe('on');
    expect(parseEnv({ ...base, ANIMATION_KEY_GUARD: ' Off ' }).ANIMATION_KEY_GUARD).toBe('off');
    expect(parseEnv({ ...base, ANIMATION_KEY_GUARD: 'on' }).ANIMATION_KEY_GUARD).toBe('on');
    expect(() => parseEnv({ ...base, ANIMATION_KEY_GUARD: 'no' })).toThrow(/ANIMATION_KEY_GUARD/);
  });

  it('reports on a story\'s kept staging unless ANIMATION_KEEP_STAGING says off or on (STAGEKEEP-1, KI-896), and refuses other values at start-up', () => {
    expect(parseEnv(base).ANIMATION_KEEP_STAGING).toBe('report');
    expect(parseEnv({ ...base, ANIMATION_KEEP_STAGING: '' }).ANIMATION_KEEP_STAGING).toBe('report');
    expect(parseEnv({ ...base, ANIMATION_KEEP_STAGING: ' Off ' }).ANIMATION_KEEP_STAGING).toBe('off');
    expect(parseEnv({ ...base, ANIMATION_KEEP_STAGING: 'report' }).ANIMATION_KEEP_STAGING).toBe('report');
    expect(parseEnv({ ...base, ANIMATION_KEEP_STAGING: 'ON' }).ANIMATION_KEEP_STAGING).toBe('on');
    for (const bad of ['yes', 'true', 'reporting', '1']) expect(() => parseEnv({ ...base, ANIMATION_KEEP_STAGING: bad })).toThrow(/ANIMATION_KEEP_STAGING/);
    // The render to take from on purpose: unset unless it is a render's id.
    expect(parseEnv(base).ANIMATION_KEEP_STAGING_FROM).toBeUndefined();
    expect(parseEnv({ ...base, ANIMATION_KEEP_STAGING_FROM: '' }).ANIMATION_KEEP_STAGING_FROM).toBeUndefined();
    expect(parseEnv({ ...base, ANIMATION_KEEP_STAGING_FROM: ' 3f2b8c1e-5d4a-4b6f-9e7a-1c2d3e4f5a6b ' }).ANIMATION_KEEP_STAGING_FROM).toBe('3f2b8c1e-5d4a-4b6f-9e7a-1c2d3e4f5a6b');
    expect(() => parseEnv({ ...base, ANIMATION_KEEP_STAGING_FROM: 'render-7' })).toThrow(/ANIMATION_KEEP_STAGING_FROM/);
  });

  it('is off unless ANIMATION_DIRECTOR_REVIEW is on (DIRECT-REVIEW), and refuses other values', () => {
    expect(parseEnv(base).ANIMATION_DIRECTOR_REVIEW).toBe('off');
    expect(parseEnv({ ...base, ANIMATION_DIRECTOR_REVIEW: '' }).ANIMATION_DIRECTOR_REVIEW).toBe('off');
    expect(parseEnv({ ...base, ANIMATION_DIRECTOR_REVIEW: ' On ' }).ANIMATION_DIRECTOR_REVIEW).toBe('on');
    expect(() => parseEnv({ ...base, ANIMATION_DIRECTOR_REVIEW: 'yes' })).toThrow(/ANIMATION_DIRECTOR_REVIEW/);
  });
});

describe('the AI batch service setting (SW-044)', () => {
  it('is on unless AI_BATCH is off, and the Anthropic provider has the batch service only when it is on', () => {
    expect(providerSettings(parseEnv(base)).anthropic).toMatchObject({ batch: true });
    expect(providerSettings(parseEnv({ ...base, AI_BATCH: '' })).anthropic).toMatchObject({ batch: true });
    expect(providerSettings(parseEnv({ ...base, AI_BATCH: 'on' })).anthropic).toMatchObject({ batch: true });
    expect(providerSettings(parseEnv({ ...base, AI_BATCH: ' OFF ' })).anthropic).toMatchObject({ batch: false });
    expect(() => parseEnv({ ...base, AI_BATCH: 'sometimes' })).toThrow(/AI_BATCH/);
    const ai = (batch: string) => {
      const env = parseEnv({ ...base, AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'test-key', AI_MODEL: 'house-model', AI_BATCH: batch });
      return createProviders(providerSelection(env), { settings: providerSettings(env) }).ai;
    };
    expect(ai('on').batch?.priceFactor).toBe(0.5);
    expect(ai('off').batch).toBeUndefined();
    // The MOCK AI has none: everything is asked call by call.
    expect(createProviders(providerSelection(parseEnv(base)), { settings: providerSettings(parseEnv(base)) }).ai.batch).toBeUndefined();
  });
});

describe('image and music provider settings', () => {
  it('defaults to MOCK paintings, FLUX.2 [klein] 4B on Runware, and music generation off', () => {
    const env = parseEnv(base);
    expect(providerSelection(env)).toMatchObject({ image: 'mock', music: 'mock' });
    expect([env.RUNWARE_MODEL, env.RUNWARE_API_KEY, env.MUSIC_GENERATION_ENABLED]).toEqual(['runware:400@4', undefined, false]);
    expect(providerSettings(env)).toMatchObject({ runware: { model: 'runware:400@4' }, music: { enabled: false } });
    expect(providerSettings(env).runware).not.toHaveProperty('apiKey');
    expect(createProviders(providerSelection(env), { settings: providerSettings(env) }).music.disabled).toMatch(/MUSIC_GENERATION_ENABLED is not true/);
  });

  it('refuses to start with IMAGE_PROVIDER=runware and no key, and builds Runware with one', () => {
    const env = parseEnv({ ...base, IMAGE_PROVIDER: 'Runware', RUNWARE_API_KEY: '' });
    expect(() => createProviders(providerSelection(env), { settings: providerSettings(env) })).toThrow(/IMAGE_PROVIDER=runware needs RUNWARE_API_KEY/);
    const keyed = parseEnv({ ...base, IMAGE_PROVIDER: 'runware', RUNWARE_API_KEY: 'k', RUNWARE_MODEL: 'runware:101@1' });
    expect(createProviders(providerSelection(keyed), { settings: providerSettings(keyed) }).image).toMatchObject({ info: { name: 'runware', mock: false }, defaults: { model: 'runware:101@1' } });
  });

  it('turns ElevenLabs Music on only with MUSIC_PROVIDER=elevenlabs and MUSIC_GENERATION_ENABLED=true (and then needs the key)', () => {
    const build = (extra: Record<string, string>) => {
      const env = parseEnv({ ...base, ...extra });
      return createProviders(providerSelection(env), { settings: providerSettings(env) }).music;
    };
    expect(build({ MUSIC_PROVIDER: 'elevenlabs' })).toMatchObject({ info: { name: 'mock' }, disabled: expect.stringMatching(/MUSIC_PROVIDER=elevenlabs, but MUSIC_GENERATION_ENABLED is not true/) });
    expect(() => build({ MUSIC_PROVIDER: 'elevenlabs', MUSIC_GENERATION_ENABLED: 'true' })).toThrow(/needs ELEVENLABS_API_KEY/);
    expect(build({ MUSIC_PROVIDER: 'elevenlabs', MUSIC_GENERATION_ENABLED: 'true', ELEVENLABS_API_KEY: 'k' })).toMatchObject({ info: { name: 'elevenlabs', mock: false }, disabled: null });
    expect(() => parseEnv({ ...base, MUSIC_GENERATION_ENABLED: 'perhaps' })).toThrow(/MUSIC_GENERATION_ENABLED/);
  });
});

describe('storyboard and visual pricing settings', () => {
  const stock = JSON.stringify([{ provider: 'stock', checkedAt: '2026-10-07', rates: [{ unit: 'REQUESTS', usdPerUnit: 12 }] }]);

  it('defaults to a $5 planning ceiling, the provider default model and the catalog\'s own prices', () => {
    const env = parseEnv(base);
    expect(env.STORYBOARD_MAX_COST_USD).toBe(5);
    expect([env.STORYBOARD_MODELS, env.VISUAL_PRICE_OVERRIDES, env.ARCHIVAL_USD_PER_ITEM]).toEqual([undefined, undefined, undefined]);
    expect(visualPricingSettings(env)).toEqual({ overrides: [] });
    expect(parseEnv({ ...base, STORYBOARD_MAX_COST_USD: '2.5', STORYBOARD_MODELS: 'shots=some-model' })).toMatchObject({ STORYBOARD_MAX_COST_USD: 2.5, STORYBOARD_MODELS: 'shots=some-model' });
    expect(() => parseEnv({ ...base, STORYBOARD_MAX_COST_USD: '0.1' })).toThrow(/STORYBOARD_MAX_COST_USD/);
  });

  it('refuses a step the storyboard does not have', () => {
    expect(() => parseEnv({ ...base, STORYBOARD_MODELS: 'pictures=some-model' })).toThrow(/  - STORYBOARD_MODELS: "pictures=some-model" is not step=model \(steps: beats, shots, repair\)/);
  });

  it('turns the user\'s prices into overrides named after their setting', () => {
    const env = parseEnv({ ...base, VISUAL_PRICE_OVERRIDES: stock, ARCHIVAL_USD_PER_ITEM: '25@2026-10-07' });
    expect(visualPricingSettings(env).overrides).toEqual([
      { provider: 'stock', checkedAt: '2026-10-07', confidence: 'PLAN_PRICE', rates: [{ unit: 'REQUESTS', usdPerUnit: 12 }], source: 'VISUAL_PRICE_OVERRIDES' },
      expect.objectContaining({ provider: 'archival', checkedAt: '2026-10-07', confidence: 'ASSUMPTION', source: 'ARCHIVAL_USD_PER_ITEM' }),
    ]);
  });

  it('refuses prices the catalog cannot take at startup, naming the setting, rather than ignoring them', () => {
    expect(() => parseEnv({ ...base, VISUAL_PRICE_OVERRIDES: '{not json' })).toThrow(/VISUAL_PRICE_OVERRIDES: VISUAL_PRICE_OVERRIDES is not valid JSON/);
    expect(() => parseEnv({ ...base, VISUAL_PRICE_OVERRIDES: JSON.stringify([{ provider: 'acme-video', checkedAt: '2026-10-07', rates: [{ unit: 'VIDEO_SECONDS', usdPerUnit: 0.1 }] }]) })).toThrow(
      /VISUAL_PRICE_OVERRIDES: VISUAL_PRICE_OVERRIDES sets prices for "acme-video", which is not in the visual catalog/,
    );
    expect(() => parseEnv({ ...base, VISUAL_PRICE_OVERRIDES: JSON.stringify([{ provider: 'stock', checkedAt: '7 Oct', rates: [{ unit: 'REQUESTS', usdPerUnit: 12 }] }]) })).toThrow(/VISUAL_PRICE_OVERRIDES/);
    expect(() => parseEnv({ ...base, ARCHIVAL_USD_PER_ITEM: '25' })).toThrow(/ARCHIVAL_USD_PER_ITEM: ARCHIVAL_USD_PER_ITEM must read "<usd>@<YYYY-MM-DD>"/);
    // Both settings valid on their own, but both pricing archival items.
    const archival = JSON.stringify([{ provider: 'archival', checkedAt: '2026-10-07', rates: [{ unit: 'REQUESTS', usdPerUnit: 30 }] }]);
    expect(() => parseEnv({ ...base, VISUAL_PRICE_OVERRIDES: archival, ARCHIVAL_USD_PER_ITEM: '25@2026-10-07' })).toThrow(/VISUAL_PRICE_OVERRIDES and ARCHIVAL_USD_PER_ITEM both set the prices of "archival"/);
    // Every bad setting is reported, not only the first.
    expect(() => parseEnv({ ...base, VISUAL_PRICE_OVERRIDES: '{not json', ARCHIVAL_USD_PER_ITEM: '25' })).toThrow(/VISUAL_PRICE_OVERRIDES: .*\n.*ARCHIVAL_USD_PER_ITEM: /);
  });
});

describe("the owner's own currency", () => {
  it('is AUD with no rate by default: nothing extra is shown', () => {
    const env = parseEnv(base);
    expect(env.DISPLAY_CURRENCY).toBe('AUD');
    expect(env.DISPLAY_FX_RATE).toBeUndefined();
    expect(parseEnv({ ...base, DISPLAY_FX_RATE: '' }).DISPLAY_FX_RATE).toBeUndefined();
  });

  it('takes a currency code and a plain positive rate, and refuses anything else', () => {
    expect(parseEnv({ ...base, DISPLAY_CURRENCY: ' nzd ', DISPLAY_FX_RATE: '1.7' })).toMatchObject({ DISPLAY_CURRENCY: 'NZD', DISPLAY_FX_RATE: 1.7 });
    expect(() => parseEnv({ ...base, DISPLAY_CURRENCY: 'A$' })).toThrow(/DISPLAY_CURRENCY/);
    expect(() => parseEnv({ ...base, DISPLAY_FX_RATE: '0' })).toThrow(/DISPLAY_FX_RATE/);
    expect(() => parseEnv({ ...base, DISPLAY_FX_RATE: '1,45' })).toThrow(/DISPLAY_FX_RATE/);
  });
});
