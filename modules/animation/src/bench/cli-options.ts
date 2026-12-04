import { LOOK_BENCH_PROFILES, type LookBenchProfile } from './look.ts';

/** The look bench CLI's settings (look-cli.ts), from its environment. */
export interface LookCliOptions {
  profile: LookBenchProfile;
  fresh: boolean;
  /** The cap on the run's paid calls (USD): BENCH_MAX_COST_USD, default 1. */
  maxCostUsd: number;
  /** BENCH_REAL=1: the configured providers (paid), else MOCK. */
  real: boolean;
}

const DOLLARS = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * BENCH_PROFILE, BENCH_FRESH, BENCH_MAX_COST_USD and BENCH_REAL, checked: an
 * unknown profile or a cap that is not a plain number of dollars above 0
 * ("3 dollars", "NaN", "Infinity", "0", "-1") is refused before anything
 * runs, never passed on as NaN (which no cap comparison would stop).
 */
export function lookCliOptions(env: Readonly<Record<string, string | undefined>>): LookCliOptions {
  const profile = env.BENCH_PROFILE || 'history-economics';
  if (!(LOOK_BENCH_PROFILES as readonly string[]).includes(profile)) throw new Error(`BENCH_PROFILE must be one of ${LOOK_BENCH_PROFILES.join(', ')} (it is "${profile}")`);
  const raw = env.BENCH_MAX_COST_USD?.trim();
  const maxCostUsd = raw ? Number(raw) : 1;
  if ((raw && !DOLLARS.test(raw)) || !Number.isFinite(maxCostUsd) || maxCostUsd <= 0) throw new Error(`BENCH_MAX_COST_USD must be a number of dollars above 0, such as 1 or 2.5 (it is "${env.BENCH_MAX_COST_USD}")`);
  return { profile: profile as LookBenchProfile, fresh: env.BENCH_FRESH === '1', maxCostUsd, real: env.BENCH_REAL === '1' };
}
