import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AUTONOMY_LEVELS, JUDGE_GATES, JUDGE_VERDICTS } from '@docengine/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl } from './testing.ts';

/**
 * The Judge migration (20261203090000) against rows shaped like what
 * production has: a throwaway database migrated to the release before it,
 * given a channel and a project in it, then this migration (in one
 * transaction, as Prisma applies it). It must only add: the three enums, the
 * channel's autonomy level (L0 for every existing channel, so nothing
 * changes until a person switches one) and voice profile (null), and the
 * empty judgements table; every existing value stays as it was.
 */

if (existsSync('.env')) process.loadEnvFile('.env');

const MIGRATIONS = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));
const MIGRATION = '20261203090000_judge_autopilot';
const BEFORE = '20261202090000_animation_renders';

const base = new URL(assertTestDatabaseUrl(process.env.TEST_DATABASE_URL));
const throwaway = new URL(base.toString());
throwaway.pathname = `/${base.pathname.slice(1)}_judge_${process.pid}`;
const url = assertTestDatabaseUrl(throwaway.toString());
const dbName = throwaway.pathname.slice(1);

const id = (n: number) => `01a31000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const CHANNEL = id(1);
const PROJECT = id(2);

function psql(args: string[]): void {
  const r = spawnSync('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', ...args], { encoding: 'utf8' });
  if (r.error) throw new Error(`psql could not be run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}`);
}

const migrationFile = (dir: string) => `${MIGRATIONS}${dir}/migration.sql`;

async function connect(target: string): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: target });
  await c.connect();
  return c;
}

let admin: pg.Client;
let db: pg.Client;
let before: Record<string, string[]>;
let tables: string[];
let tablesAfter: string[];

const listTables = async () => (await db.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.tablename);
const snapshot = async (names: readonly string[]) => {
  const out: Record<string, string[]> = {};
  for (const t of names) out[t] = (await db.query<{ row: string }>(`SELECT to_jsonb(r)::text AS "row" FROM "${t}" r ORDER BY 1`)).rows.map((r) => r.row);
  return out;
};

beforeAll(async () => {
  admin = await connect(base.toString());
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  const all = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  expect(all[all.indexOf(BEFORE) + 1]).toBe(MIGRATION);
  for (const dir of all.filter((d) => d <= BEFORE)) psql(['-f', migrationFile(dir)]);
  db = await connect(url);
  await db.query(`INSERT INTO "channels" ("id", "slug", "name") VALUES ($1, 'history-economics', 'History & Economics')`, [CHANNEL]);
  await db.query(`INSERT INTO "projects" ("id", "slug", "title", "topic", "status", "channel_id", "updated_at") VALUES ($1, 'tulip-mania', 'Tulip Mania', 'Tulips', 'SCRIPT_REVIEW', $2, now())`, [PROJECT, CHANNEL]);
  tables = await listTables();
  before = await snapshot(tables.filter((t) => t !== 'channels'));
  psql(['-f', migrationFile(MIGRATION)]);
  tablesAfter = await listTables();
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin?.end();
});

const enumValues = async (type: string) => (await db.query<{ v: string }>(`SELECT unnest(enum_range(NULL::"${type}"))::text AS v`)).rows.map((r) => r.v);

describe(`migration ${MIGRATION} on existing rows`, () => {
  it('changes no row outside channels and adds only the empty judgements table', async () => {
    expect(await snapshot(tables.filter((t) => t !== 'channels'))).toEqual(before);
    expect(tablesAfter.filter((t) => !tables.includes(t))).toEqual(['judgements']);
    expect((await db.query(`SELECT 1 FROM "judgements"`)).rowCount).toBe(0);
  });

  it('puts every existing channel at L0 with no voice profile, its other values unchanged', async () => {
    const rows = (await db.query(`SELECT slug, name, status::text, autonomy_level::text AS level, voice_profile_family_id FROM "channels"`)).rows;
    expect(rows).toEqual([{ slug: 'history-economics', name: 'History & Economics', status: 'ACTIVE', level: 'L0', voice_profile_family_id: null }]);
  });

  it('adds the enums as core declares them', async () => {
    expect(await enumValues('AutonomyLevel')).toEqual([...AUTONOMY_LEVELS]);
    // ANIMATION came later (20261205120000_judge_animation_gate); the anthology episode's gates and REJECT later still
    // (20261212090000_anthology_enum_values).
    const later: readonly string[] = ['ANIMATION', 'COMMISSION', 'EPISODE', 'EPISODE_FINAL'];
    expect(await enumValues('JudgeGate')).toEqual(JUDGE_GATES.filter((g) => !later.includes(g)));
    expect(await enumValues('JudgeVerdict')).toEqual(JUDGE_VERDICTS.filter((v) => v !== 'REJECT'));
  });

  it('takes a judgement of the project, and enforces its keys', async () => {
    const insert = (projectId: string) =>
      db.query(`INSERT INTO "judgements" ("id", "project_id", "gate", "artifact_kind", "artifact_id", "verdict", "summary", "rubric_version", "rubric", "autonomy_level") VALUES ($1, $2, 'SCRIPT', 'script', $3, 'PASS', 'ok', 'script.1', '{}', 'L1')`, [id(10), projectId, id(11)]);
    await expect(insert(id(99))).rejects.toThrow(/foreign key/);
    await insert(PROJECT);
    expect((await db.query(`SELECT scores, fixes, risks, precheck, advisory FROM "judgements"`)).rows).toEqual([{ scores: [], fixes: [], risks: [], precheck: false, advisory: false }]);
    await db.query(`DELETE FROM "judgements"`);
  });
});
