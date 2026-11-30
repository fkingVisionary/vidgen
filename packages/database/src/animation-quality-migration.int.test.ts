import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CAST_ASSET_STATUSES } from '@docengine/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl } from './testing.ts';

/**
 * The animation quality migration (Revision 2) against rows shaped like
 * production's: two channels with cast items, then this migration. It adds
 * the REJECTED status and the QA / costume columns, retires every cast item
 * of history-economics (made without anchors or QA), leaves other channels'
 * items alone, and is idempotent (a second run changes nothing).
 */

if (existsSync('.env')) process.loadEnvFile('.env');

const MIGRATIONS = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));
const MIGRATION = '20261204100000_animation_quality';

const base = new URL(assertTestDatabaseUrl(process.env.TEST_DATABASE_URL));
const throwaway = new URL(base.toString());
throwaway.pathname = `/${base.pathname.slice(1)}_animq_${process.pid}`;
const url = assertTestDatabaseUrl(throwaway.toString());
const dbName = throwaway.pathname.slice(1);
const id = (n: number) => `01a30f00-0000-7000-8000-${String(n).padStart(12, '0')}`;

function psql(file: string): void {
  const r = spawnSync('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', file], { encoding: 'utf8' });
  if (r.error) throw new Error(`psql could not be run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}`);
}

let admin: pg.Client;
let db: pg.Client;

async function fill(c: pg.Client): Promise<void> {
  for (const [n, slug] of [[1, 'history-economics'], [2, 'other-channel']] as const) {
    const channel = id(n);
    const guide = id(n + 10);
    await c.query(`INSERT INTO "channels" ("id", "slug", "name") VALUES ($1, $2, $2)`, [channel, slug]);
    await c.query(`INSERT INTO "channel_style_guides" ("id", "channel_id", "version", "visual_style", "caption_style", "music_tone", "pacing") VALUES ($1, $2, 1, '{}', '{}', '{}', '{}')`, [guide, channel]);
    const asset = id(n + 20);
    await c.query(`INSERT INTO "media_assets" ("id", "channel_id", "kind", "storage_key", "mime_type") VALUES ($1, $2, 'IMAGE', $3, 'image/png')`, [asset, channel, `library/channels/${channel}/image/a.png`]);
    const character = id(n + 30);
    await c.query(
      `INSERT INTO "cast_characters" ("id", "channel_id", "key", "name", "description", "role", "basis", "likeness_rule", "style_guide_id", "prompt", "seed", "base_asset_id", "base_original_asset_id", "bbox", "status") VALUES ($1, $2, 'thijs', 'Thijs', 'a florist', 'florist', 'FICTION', 'invented', $3, 'p', 1, $4, $4, '{}', 'APPROVED')`,
      [character, channel, guide, asset],
    );
    await c.query(`INSERT INTO "cast_poses" ("id", "character_id", "pose_key", "description", "prompt", "seed", "sprite_asset_id", "original_asset_id", "bbox") VALUES ($1, $2, 'talk', 'talk', 'p', 1, $3, $3, '{}')`, [id(n + 40), character, asset]);
    await c.query(`INSERT INTO "cast_props" ("id", "channel_id", "key", "name", "description", "style_guide_id", "prompt", "seed", "sprite_asset_id", "original_asset_id", "bbox") VALUES ($1, $2, 'clay-pipe', 'Pipe', 'a pipe', $3, 'p', 1, $4, $4, '{}')`, [id(n + 50), channel, guide, asset]);
    await c.query(`INSERT INTO "cast_sets" ("id", "channel_id", "key", "name", "description", "style_guide_id", "prompt", "seed", "image_asset_id", "original_asset_id") VALUES ($1, $2, 'set-tavern', 'Tavern', 'a tavern', $3, 'p', 1, $4, $4)`, [id(n + 60), channel, guide, asset]);
  }
}

beforeAll(async () => {
  admin = new pg.Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  const all = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  expect(all).toContain(MIGRATION);
  for (const dir of all.filter((d) => d < MIGRATION)) psql(`${MIGRATIONS}${dir}/migration.sql`);
  db = new pg.Client({ connectionString: url });
  await db.connect();
  await fill(db);
  psql(`${MIGRATIONS}${MIGRATION}/migration.sql`);
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin?.end();
});

const statuses = async (table: string) => (await db.query<{ slug: string; status: string }>(`SELECT ch."slug", t."status"::text AS status FROM "${table}" t JOIN "channels" ch ON ch."id" = ${table === 'cast_poses' ? '(SELECT c."channel_id" FROM "cast_characters" c WHERE c."id" = t."character_id")' : 't."channel_id"'} ORDER BY 1`)).rows;

describe(`migration ${MIGRATION}`, () => {
  it('adds REJECTED as core declares the statuses', async () => {
    const { rows } = await db.query<{ v: string }>(`SELECT unnest(enum_range(NULL::"CastAssetStatus"))::text AS v`);
    expect(rows.map((r) => r.v)).toEqual([...CAST_ASSET_STATUSES]);
  });

  it('retires every history-economics cast item and only those', async () => {
    for (const t of ['cast_characters', 'cast_poses', 'cast_props', 'cast_sets']) {
      const rows = await statuses(t);
      expect(rows.find((r) => r.slug === 'history-economics')?.status, t).toBe('RETIRED');
      expect(rows.find((r) => r.slug === 'other-channel')?.status, t).not.toBe('RETIRED');
    }
  });

  it('adds the QA and costume columns, null on existing rows, and is idempotent', async () => {
    expect((await db.query(`SELECT "qa", "costume", "features" FROM "cast_characters" LIMIT 1`)).rows[0]).toEqual({ qa: null, costume: null, features: null });
    const before = (await db.query(`SELECT "id", "status", "updated_at" FROM "cast_props" ORDER BY 1`)).rows;
    psql(`${MIGRATIONS}${MIGRATION}/migration.sql`);
    expect((await db.query(`SELECT "id", "status", "updated_at" FROM "cast_props" ORDER BY 1`)).rows).toEqual(before);
  });
});
