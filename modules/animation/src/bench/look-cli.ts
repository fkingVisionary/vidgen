/**
 * `pnpm --filter @docengine/animation bench:look`: the look benchmark
 * (src/bench/look.ts) against the database in DATABASE_URL. MOCK providers
 * unless run with BENCH_REAL=1, which uses the configured providers (paid:
 * cast images, the vision checks and the look judge, capped at
 * BENCH_MAX_COST_USD, default $1). Never run in tests or CI.
 *
 *   BENCH_REAL=1 BENCH_OUT=/tmp/look pnpm --filter @docengine/animation bench:look
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '@docengine/database';
import { ALL_MOCK, createProviders, type ProviderSelection } from '@docengine/providers';
import { runLookBench } from './look.ts';

for (const f of ['.env', '../../.env']) {
  if (existsSync(f)) {
    process.loadEnvFile(f);
    break;
  }
}

const real = process.env.BENCH_REAL === '1';
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
const env = process.env;
const selection: ProviderSelection = real
  ? { ...ALL_MOCK, ai: env.AI_PROVIDER ?? 'anthropic', image: env.IMAGE_PROVIDER ?? 'runware', storage: env.STORAGE_PROVIDER ?? 'mock' }
  : ALL_MOCK;
const providers = createProviders(selection, {
  settings: {
    anthropic: { model: env.AI_MODEL ?? 'claude-opus-5-5', ...(env.ANTHROPIC_API_KEY ? { apiKey: env.ANTHROPIC_API_KEY } : {}) },
    runware: { model: env.RUNWARE_MODEL ?? 'runware:400@4', ...(env.RUNWARE_API_KEY ? { apiKey: env.RUNWARE_API_KEY } : {}) },
    s3: {
      region: env.S3_REGION ?? 'auto',
      forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
      signedUrlTtlSec: Number(env.S3_SIGNED_URL_TTL_SEC ?? 900),
      ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
      ...(env.S3_BUCKET ? { bucket: env.S3_BUCKET } : {}),
      ...(env.S3_ACCESS_KEY_ID ? { accessKeyId: env.S3_ACCESS_KEY_ID } : {}),
      ...(env.S3_SECRET_ACCESS_KEY ? { secretAccessKey: env.S3_SECRET_ACCESS_KEY } : {}),
    },
  },
});
const outDir = env.BENCH_OUT ?? join(tmpdir(), `docengine-bench-look-${new Date().toISOString().replace(/[:.]/g, '-')}`);
const db = createDatabase({ connectionString: url, maxConnections: 2 });
try {
  console.log(`Look benchmark (${real ? 'REAL providers: paid' : 'MOCK providers'}) → ${outDir}`);
  const r = await runLookBench({
    db,
    providers,
    outDir,
    maxCostUsd: Number(env.BENCH_MAX_COST_USD ?? 1),
    ...(env.ANIMATION_QA_MODEL ? { qaModel: env.ANIMATION_QA_MODEL } : {}),
    ...(env.ANIMATION_LOOK_THRESHOLD ? { threshold: Number(env.ANIMATION_LOOK_THRESHOLD) } : {}),
    ...(env.REMOTION_BROWSER_EXECUTABLE ? { browserExecutable: env.REMOTION_BROWSER_EXECUTABLE } : {}),
  });
  for (const s of r.scenes) console.log(`${s.ok ? 'ok  ' : 'FAIL'} ${s.id}: ${s.score}/10 (style ${s.styleMatch}, legibility ${s.legibility}, composition ${s.composition}, brief ${s.onBrief})${s.issues.length ? ` — ${s.issues.join('; ')}` : ''}`);
  for (const n of r.notes) console.log(`note: ${n}`);
  console.log(`${r.judged ? (r.ok ? 'PASS' : 'FAIL') : 'NOT JUDGED'}; ~$${r.spentUsd} estimated; frames, contact sheet, video and scores.json in ${r.outDir}`);
  process.exitCode = r.judged && !r.ok ? 1 : 0;
} finally {
  await db.$disconnect();
}
