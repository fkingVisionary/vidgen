/**
 * `pnpm --filter @docengine/animation bench:look`: the look benchmark
 * (src/bench/look.ts) against the database in DATABASE_URL. MOCK providers
 * unless run with BENCH_REAL=1, which uses the configured providers (paid:
 * cast images, the vision checks and the look judge, capped at
 * BENCH_MAX_COST_USD, default $1). Never run in tests or CI.
 *
 * BENCH_PROFILE picks whose look (history-economics, the default, or
 * say-what); BENCH_FRESH=1 retires the bench channel's cast first (and, for
 * say-what, paints new anchor candidates). In production the bench runs
 * inside the API instead: POST /api/animation/look-bench (routes/bench.ts).
 *
 *   BENCH_REAL=1 BENCH_OUT=/tmp/look pnpm --filter @docengine/animation bench:look
 *   BENCH_PROFILE=say-what BENCH_FRESH=1 pnpm --filter @docengine/animation bench:look
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabase } from '@docengine/database';
import { ALL_MOCK, createProviders, type ProviderSelection } from '@docengine/providers';
import { LOOK_BENCH_PROFILES, runLookBench, type LookBenchProfile } from './look.ts';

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
const profile = (env.BENCH_PROFILE || 'history-economics') as LookBenchProfile;
if (!LOOK_BENCH_PROFILES.includes(profile)) throw new Error(`BENCH_PROFILE must be one of ${LOOK_BENCH_PROFILES.join(', ')} (it is "${profile}")`);
const fresh = env.BENCH_FRESH === '1';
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
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = env.BENCH_OUT ?? join(tmpdir(), `docengine-bench-look-${stamp}`);
const db = createDatabase({ connectionString: url, maxConnections: 2 });
try {
  console.log(`Look benchmark: ${profile}${fresh ? ', fresh' : ''} (${real ? 'REAL providers: paid' : 'MOCK providers'}) → ${outDir}`);
  const r = await runLookBench({
    db,
    providers,
    outDir,
    profile,
    fresh,
    runId: `cli-${stamp}`,
    maxCostUsd: Number(env.BENCH_MAX_COST_USD ?? 1),
    ...(env.ANIMATION_QA_MODEL ? { qaModel: env.ANIMATION_QA_MODEL } : {}),
    ...(env.ANIMATION_LOOK_THRESHOLD ? { threshold: Number(env.ANIMATION_LOOK_THRESHOLD) } : {}),
    ...(env.REMOTION_BROWSER_EXECUTABLE ? { browserExecutable: env.REMOTION_BROWSER_EXECUTABLE } : {}),
  });
  for (const s of r.scenes) console.log(`${s.ok ? 'ok  ' : 'FAIL'} ${s.id}: ${s.score}/10 (style ${s.styleMatch}, legibility ${s.legibility}, composition ${s.composition}, brief ${s.onBrief})${s.issues.length ? ` — ${s.issues.join('; ')}` : ''}`);
  for (const [role, a] of Object.entries(r.anchors)) {
    const tried = a.candidate ? `; this run's candidate not used: ${a.candidate.status}${a.candidate.file ? ` (${a.candidate.file})` : ''}${a.candidate.reasons.length ? ` — ${a.candidate.reasons.join('; ')}` : ''}` : a.reasons.length ? ` — ${a.reasons.join('; ')}` : '';
    console.log(`anchor ${role}: ${a.source}, ${a.status}${a.file ? ` (${a.file})` : ''}${a.costUsd === null ? '' : `, ~$${a.costUsd}`}${tried}`);
  }
  const counts = new Map<string, number>();
  for (const item of r.cast) counts.set(item.status, (counts.get(item.status) ?? 0) + 1);
  console.log(`cast: ${[...counts].map(([status, n]) => `${n} ${status}`).join(', ') || 'none'} (channel ${r.channel}, guide v${r.guideVersion})`);
  for (const n of r.notes) console.log(`note: ${n}`);
  console.log(`${r.judged ? (r.ok ? 'PASS' : 'FAIL') : 'NOT JUDGED'}; ~$${r.spentUsd} estimated; frames, contact sheet, video and scores.json in ${r.outDir}`);
  process.exitCode = r.judged && !r.ok ? 1 : 0;
} finally {
  await db.$disconnect();
}
