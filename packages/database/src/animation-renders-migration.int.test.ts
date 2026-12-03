import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ANIMATION_RENDER_STATUSES, EPISODE_JOB_TYPES, JOB_TYPES } from '@docengine/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl } from './testing.ts';

/**
 * The animated-render migration (20261202090000) against rows shaped like
 * what production has: a throwaway database migrated to the release before
 * it, given a project with a job, then this migration (in one transaction,
 * as Prisma applies it). It must only add: the ANIMATION_RENDER job type
 * (after STORYBOARD_PREVIEW, as core declares it), the render status enum
 * and the empty animation_renders table; every existing row stays as it was.
 */

if (existsSync('.env')) process.loadEnvFile('.env');

const MIGRATIONS = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));
const MIGRATION = '20261202090000_animation_renders';
const BEFORE = '20261201090000_animation_library';

const base = new URL(assertTestDatabaseUrl(process.env.TEST_DATABASE_URL));
const throwaway = new URL(base.toString());
throwaway.pathname = `/${base.pathname.slice(1)}_renders_${process.pid}`;
const url = assertTestDatabaseUrl(throwaway.toString());
const dbName = throwaway.pathname.slice(1);

const id = (n: number) => `01a21000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const PROJECT = id(1);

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
  await db.query(`INSERT INTO "projects" ("id", "slug", "title", "topic", "status", "updated_at") VALUES ($1, 'tulip-mania', 'Tulip Mania', 'Tulips', 'STORYBOARD_APPROVED', now())`, [PROJECT]);
  await db.query(`INSERT INTO "jobs" ("id", "project_id", "type", "phase_seq", "updated_at") VALUES ($1, $2, 'STORYBOARD_PREVIEW', 0, now())`, [id(2), PROJECT]);
  tables = await listTables();
  before = await snapshot(tables);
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
  it('changes no value that was there and adds only the empty animation_renders table', async () => {
    expect(await snapshot(tables)).toEqual(before);
    expect(tablesAfter.filter((t) => !tables.includes(t))).toEqual(['animation_renders']);
    expect((await db.query(`SELECT 1 FROM "animation_renders"`)).rowCount).toBe(0);
  });

  it('adds ANIMATION_RENDER where core declares it, and the render statuses', async () => {
    // The anthology episode's jobs came later (20261212090000_anthology_enum_values).
    expect(await enumValues('JobType')).toEqual(JOB_TYPES.filter((t) => !(EPISODE_JOB_TYPES as readonly string[]).includes(t)));
    expect(await enumValues('AnimationRenderStatus')).toEqual([...ANIMATION_RENDER_STATUSES]);
  });

  it('takes a render row of an ANIMATION_RENDER job, and enforces its keys', async () => {
    const job = id(3);
    await db.query(`INSERT INTO "jobs" ("id", "project_id", "type", "phase_seq", "updated_at") VALUES ($1, $2, 'ANIMATION_RENDER', 0, now())`, [job, PROJECT]);
    await expect(db.query(`INSERT INTO "animation_renders" ("id", "project_id", "storyboard_id", "storyboard_version", "job_id", "max_cost_usd") VALUES ($1, $2, $3, 1, $4, 3)`, [id(4), PROJECT, id(99), job])).rejects.toThrow(/foreign key/);
    await db.query(`DELETE FROM "jobs" WHERE "id" = $1`, [job]);
  });
});
