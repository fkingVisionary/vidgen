import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl, schemaDrift } from './testing.ts';

/**
 * The channel lifecycle migration (20261213090000) against rows shaped like
 * what production has: a throwaway database migrated to the release before
 * it, given the owner's channels (one paused at L1, as nothing stopped it
 * being) and the look bench's two, then the migration in one transaction, as
 * Prisma applies it. It must only add: every existing row reads back as it
 * was, no table is rewritten, the two bench channels (and only they) are
 * internal, no channel is folded into another, the new table is empty, and
 * the database is exactly what schema.prisma describes.
 */

if (existsSync('.env')) process.loadEnvFile('.env');

const MIGRATIONS = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));
const MIGRATION = '20261213090000_channel_lifecycle';

const base = new URL(assertTestDatabaseUrl(process.env.TEST_DATABASE_URL));
const throwaway = new URL(base.toString());
throwaway.pathname = `/${base.pathname.slice(1)}_lifecycle_${process.pid}`;
const url = assertTestDatabaseUrl(throwaway.toString());
const dbName = throwaway.pathname.slice(1);

const id = (n: number) => `01a51000-0000-7000-8000-${String(n).padStart(12, '0')}`;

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

interface Shape {
  tables: string[];
  rows: Record<string, string[]>;
  columns: string[];
  indexes: string[];
  constraints: string[];
  /** Each table's storage file (pg_class.relfilenode): a rewrite of the table gives it a new one. */
  files: Record<string, string>;
}
let before: Shape;
let after: Shape;
let all: string[];

const ADDED = ['folded_into_id', 'internal'];
const rowsOf = async (tables: readonly string[], less: Record<string, string[]> = {}) => {
  const out: Record<string, string[]> = {};
  for (const t of tables) out[t] = (await db.query<{ row: string }>(`SELECT (to_jsonb(r) - $1::text[])::text AS "row" FROM "${t}" r ORDER BY 1`, [less[t] ?? []])).rows.map((r) => r.row);
  return out;
};
const shape = async (): Promise<Shape> => {
  const tables = (await db.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.tablename);
  const text = async (sql: string) => (await db.query<{ v: string }>(sql)).rows.map((r) => r.v);
  return {
    tables,
    rows: await rowsOf(tables),
    columns: await text(`SELECT concat_ws(' ', table_name, column_name, data_type, udt_name, is_nullable, column_default) AS v FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1`),
    indexes: await text(`SELECT indexdef AS v FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`),
    constraints: await text(`SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS v FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1`),
    files: Object.fromEntries(
      (await db.query<{ relname: string; file: string }>(`SELECT relname, relfilenode::text AS file FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`)).rows.map((r) => [r.relname, r.file]),
    ),
  };
};

beforeAll(async () => {
  admin = await connect(base.toString());
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  all = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const dir of all.filter((d) => d < MIGRATION)) psql(['-f', migrationFile(dir)]);
  db = await connect(url);

  await db.query(
    `INSERT INTO "channels" ("id", "slug", "name", "status", "autonomy_level") VALUES
       ($1, 'history-economics', 'History & Economics', 'ACTIVE', 'L1'),
       ($2, 'say-what', 'Say What?', 'PAUSED', 'L1'),
       ($3, 'look-bench', 'Look benchmark', 'PAUSED', 'L0'),
       ($4, 'look-bench-say-what', 'Look benchmark (Say What?)', 'PAUSED', 'L0'),
       ($5, 'look-bench-notes', 'A channel a person named like the bench', 'ACTIVE', 'L0')`,
    [id(1), id(2), id(3), id(4), id(5)],
  );
  await db.query(`INSERT INTO "channel_style_guides" ("id", "channel_id", "version", "visual_style", "caption_style", "music_tone", "pacing") VALUES ($1, $2, 1, '{}', '{}', '{}', '{}')`, [id(10), id(1)]);
  await db.query(`INSERT INTO "projects" ("id", "slug", "title", "topic", "status", "channel_id", "updated_at") VALUES ($1, 'tulip-mania', 'Tulip Mania', 'Tulips', 'RESEARCH_REVIEW', $2, now())`, [id(20), id(1)]);
  await db.query(`INSERT INTO "jobs" ("id", "project_id", "type", "phase_seq", "updated_at") VALUES ($1, $2, 'RESEARCH', 0, now())`, [id(21), id(20)]);

  before = await shape();
  psql(['-f', migrationFile(MIGRATION)]);
  after = await shape();
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin?.end();
});

describe(`migration ${MIGRATION} on existing rows`, () => {
  it('sorts after every migration before it', () => {
    expect(all.at(-1)! >= MIGRATION).toBe(true);
    expect(all.filter((d) => d < MIGRATION).at(-1)).toBe('20261212100000_anthology_episodes');
  });

  it('reads every existing row back as it was: every status and level kept, nothing deleted', async () => {
    expect(Object.keys(before.rows).filter((t) => before.rows[t]!.length > 0)).toEqual(['channel_style_guides', 'channels', 'jobs', 'projects']);
    expect(await rowsOf(before.tables, { channels: ADDED })).toEqual(before.rows);
  });

  it('marks the look bench’s two channels internal, and only them; no channel is folded into another', async () => {
    const rows = (await db.query<{ slug: string; internal: boolean; folded_into_id: string | null; status: string; autonomy_level: string }>(`SELECT "slug", "internal", "folded_into_id", "status"::text, "autonomy_level"::text FROM "channels" ORDER BY "slug"`)).rows;
    expect(rows).toEqual([
      { slug: 'history-economics', internal: false, folded_into_id: null, status: 'ACTIVE', autonomy_level: 'L1' },
      { slug: 'look-bench', internal: true, folded_into_id: null, status: 'PAUSED', autonomy_level: 'L0' },
      { slug: 'look-bench-notes', internal: false, folded_into_id: null, status: 'ACTIVE', autonomy_level: 'L0' },
      { slug: 'look-bench-say-what', internal: true, folded_into_id: null, status: 'PAUSED', autonomy_level: 'L0' },
      // A channel a person paused before the lifecycle existed keeps its level: the first change of its status sets L0.
      { slug: 'say-what', internal: false, folded_into_id: null, status: 'PAUSED', autonomy_level: 'L1' },
    ]);
  });

  it('only adds: two columns on channels, one table, and rewrites no table', () => {
    expect(after.tables.filter((t) => !before.tables.includes(t))).toEqual(['channel_status_changes']);
    expect(before.tables.filter((t) => !after.tables.includes(t))).toEqual([]);
    expect(after.rows.channel_status_changes).toEqual([]);
    expect(after.columns.filter((c) => !before.columns.includes(c) && !c.startsWith('channel_status_changes '))).toEqual(['channels folded_into_id uuid uuid YES', 'channels internal boolean bool NO false']);
    expect(before.columns.filter((c) => !after.columns.includes(c))).toEqual([]);
    expect(before.indexes.filter((i) => !after.indexes.includes(i))).toEqual([]);
    expect(before.constraints.filter((c) => !after.constraints.includes(c))).toEqual([]);
    expect(after.constraints.filter((c) => !before.constraints.includes(c) && !c.startsWith('channel_status_changes '))).toEqual(['channels channels_folded_into_id_fkey FOREIGN KEY (folded_into_id) REFERENCES channels(id) ON UPDATE CASCADE ON DELETE SET NULL']);
    for (const t of before.tables) expect(after.files[t], t).toBe(before.files[t]);
  });

  it('keeps a status change with its channel, and frees a fold when its target goes', async () => {
    await db.query(`INSERT INTO "channel_status_changes" ("id", "channel_id", "from_status", "to_status", "from_level", "actor", "reason", "folded_into_id") VALUES ($1, $2, 'ACTIVE', 'ARCHIVED', 'L1', 'owner', 'folded', $3)`, [id(30), id(5), id(2)]);
    await db.query(`UPDATE "channels" SET "status" = 'ARCHIVED', "folded_into_id" = $2 WHERE "id" = $1`, [id(5), id(2)]);
    // A channel cannot be folded into one that does not exist.
    await expect(db.query(`UPDATE "channels" SET "folded_into_id" = $2 WHERE "id" = $1`, [id(5), id(99)])).rejects.toThrow(/channels_folded_into_id_fkey/);
    await db.query(`DELETE FROM "channels" WHERE "id" = $1`, [id(2)]);
    expect((await db.query(`SELECT "folded_into_id" FROM "channels" WHERE "id" = $1`, [id(5)])).rows).toEqual([{ folded_into_id: null }]);
    await db.query(`DELETE FROM "channels" WHERE "id" = $1`, [id(5)]);
    expect((await db.query(`SELECT count(*)::int AS n FROM "channel_status_changes"`)).rows).toEqual([{ n: 0 }]);
  });
});

describe('the schema', () => {
  it('leaves the database exactly as schema.prisma describes it, with any later migrations applied (no drift)', () => {
    for (const dir of all.filter((d) => d > MIGRATION)) psql(['-f', migrationFile(dir)]);
    expect(schemaDrift(url)).toEqual([]);
  }, 60_000);
});
