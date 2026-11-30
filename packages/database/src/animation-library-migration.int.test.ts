import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CAST_ASSET_STATUSES, CAST_BASES, CHANNEL_STATUSES, MUSIC_CLAIM_STATUSES, MUSIC_SOURCES, MUSIC_TONES, REVIEW_NOTE_STATUSES } from '@docengine/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl } from './testing.ts';

/**
 * The animation library migration (20261201090000) against rows shaped like
 * what production has: a throwaway database migrated to the release before
 * it, given a project, a language version, a media asset and a provider
 * call, then this migration. It must only add: every existing value stays
 * as it was, projects and media assets gain a null channel_id, and
 * media_assets.project_id may now be null (a library asset) while existing
 * rows keep theirs.
 */

if (existsSync('.env')) process.loadEnvFile('.env');

const MIGRATIONS = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));
const MIGRATION = '20261201090000_animation_library';
/** The last migration before this one. */
const BEFORE = '20261130100000_image_music_providers';

const base = new URL(assertTestDatabaseUrl(process.env.TEST_DATABASE_URL));
const throwaway = new URL(base.toString());
throwaway.pathname = `/${base.pathname.slice(1)}_animation_${process.pid}`;
const url = assertTestDatabaseUrl(throwaway.toString());
const dbName = throwaway.pathname.slice(1);

const id = (n: number) => `01a20f00-0000-7000-8000-${String(n).padStart(12, '0')}`;
const PROJECT = id(1);
const LANGUAGE_VERSION = id(2);
const ASSET = id(3);
const CALL = id(4);

const ADDED: Record<string, string[]> = { projects: ['channel_id'], media_assets: ['channel_id'] };
const NEW_TABLES = ['cast_characters', 'cast_poses', 'cast_props', 'cast_sets', 'channel_style_guides', 'channels', 'music_tracks', 'review_notes'];

function psql(args: string[]): string {
  const r = spawnSync('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', ...args], { encoding: 'utf8' });
  if (r.error) throw new Error(`psql could not be run: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}`);
  return r.stdout;
}

const migrationFile = (dir: string) => `${MIGRATIONS}${dir}/migration.sql`;

async function connect(target: string): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: target });
  await c.connect();
  return c;
}

async function snapshot(c: pg.Client, tables: readonly string[]): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const t of tables) {
    const minus = (ADDED[t] ?? []).map((col) => ` - '${col}'`).join('');
    const { rows } = await c.query<{ row: string }>(`SELECT (to_jsonb(r)${minus})::text AS "row" FROM "${t}" r ORDER BY 1`);
    out[t] = rows.map((r) => r.row);
  }
  return out;
}

async function fill(c: pg.Client): Promise<void> {
  const at = '2026-11-30T12:00:00Z';
  await c.query(`INSERT INTO "projects" ("id", "slug", "title", "topic", "status", "updated_at") VALUES ($1, 'tulip-mania', 'Tulip Mania', 'Tulips', 'STORYBOARD_APPROVED', $2)`, [PROJECT, at]);
  await c.query(`INSERT INTO "language_versions" ("id", "project_id", "language", "updated_at") VALUES ($1, $2, 'en', $3)`, [LANGUAGE_VERSION, PROJECT, at]);
  await c.query(`INSERT INTO "media_assets" ("id", "project_id", "language_version_id", "kind", "storage_key", "mime_type", "size_bytes", "duration_ms") VALUES ($1, $2, $3, 'NARRATION_AUDIO', 'projects/x/en/narration_audio/a.wav', 'audio/wav', 1000, 2000)`, [ASSET, PROJECT, LANGUAGE_VERSION]);
  await c.query(`INSERT INTO "provider_calls" ("id", "project_id", "kind", "provider", "operation", "status", "output_asset_id") VALUES ($1, $2, 'IMAGE', 'mock', 'image.generate', 'SUCCEEDED', $3)`, [CALL, PROJECT, ASSET]);
}

let admin: pg.Client;
let db: pg.Client;
let before: Record<string, string[]>;
let after: Record<string, string[]>;
let tables: string[];
let tablesAfter: string[];

beforeAll(async () => {
  admin = await connect(base.toString());
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  const all = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  const earlier = all.filter((d) => d <= BEFORE);
  expect(earlier.at(-1)).toBe(BEFORE);
  expect(all[all.indexOf(BEFORE) + 1]).toBe(MIGRATION);
  for (const dir of earlier) psql(['-f', migrationFile(dir)]);
  db = await connect(url);
  await fill(db);
  const listTables = async () => (await db.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.tablename);
  tables = await listTables();
  before = await snapshot(db, tables);
  psql(['-f', migrationFile(MIGRATION)]);
  after = await snapshot(db, tables);
  tablesAfter = await listTables();
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin?.end();
});

const enumValues = async (type: string) => (await db.query<{ v: string }>(`SELECT unnest(enum_range(NULL::"${type}"))::text AS v`)).rows.map((r) => r.v);

describe(`migration ${MIGRATION} on existing rows`, () => {
  it('changes no value that was there', () => {
    expect(before.projects).toHaveLength(1);
    expect(before.media_assets).toHaveLength(1);
    for (const t of tables) expect(after[t], t).toEqual(before[t]);
  });

  it('adds only the new tables, empty (the channel is seeded by code)', async () => {
    expect(tablesAfter.filter((t) => !tables.includes(t))).toEqual(NEW_TABLES);
    for (const t of NEW_TABLES) expect((await db.query(`SELECT 1 FROM "${t}"`)).rowCount, t).toBe(0);
  });

  it('gives existing projects and assets no channel, and keeps the asset its project', async () => {
    expect((await db.query(`SELECT "channel_id" FROM "projects"`)).rows).toEqual([{ channel_id: null }]);
    expect((await db.query(`SELECT "channel_id", "project_id" FROM "media_assets"`)).rows).toEqual([{ channel_id: null, project_id: PROJECT }]);
  });

  it('creates the enums exactly as core declares them', async () => {
    expect(await enumValues('ChannelStatus')).toEqual([...CHANNEL_STATUSES]);
    expect(await enumValues('ReviewNoteStatus')).toEqual([...REVIEW_NOTE_STATUSES]);
    expect(await enumValues('CastBasis')).toEqual([...CAST_BASES]);
    // REJECTED came later (20261204100000_animation_quality).
    expect(await enumValues('CastAssetStatus')).toEqual(CAST_ASSET_STATUSES.filter((s) => s !== 'REJECTED'));
    expect(await enumValues('MusicSource')).toEqual([...MUSIC_SOURCES]);
    expect(await enumValues('MusicTone')).toEqual([...MUSIC_TONES]);
    expect(await enumValues('MusicClaimStatus')).toEqual([...MUSIC_CLAIM_STATUSES]);
  });

  it('allows a library asset (no project), links a project to a channel, and enforces the keys and checks', async () => {
    const channel = id(10);
    const guide = id(11);
    await db.query(`INSERT INTO "channels" ("id", "slug", "name") VALUES ($1, 'history-economics', 'History & Economics')`, [channel]);
    await db.query(`INSERT INTO "channel_style_guides" ("id", "channel_id", "version", "visual_style", "caption_style", "music_tone", "pacing") VALUES ($1, $2, 1, '{}', '{}', '{}', '{}')`, [guide, channel]);
    await expect(db.query(`INSERT INTO "channel_style_guides" ("id", "channel_id", "version", "visual_style", "caption_style", "music_tone", "pacing") VALUES ($1, $2, 1, '{}', '{}', '{}', '{}')`, [id(12), channel])).rejects.toThrow(/unique/i);
    await db.query(`UPDATE "projects" SET "channel_id" = $1`, [channel]);
    await db.query(`INSERT INTO "media_assets" ("id", "channel_id", "kind", "storage_key", "mime_type") VALUES ($1, $2, 'IMAGE', 'library/channels/c/image/s.png', 'image/png')`, [id(13), channel]);
    await db.query(`INSERT INTO "media_assets" ("id", "kind", "storage_key", "mime_type") VALUES ($1, 'MUSIC', 'library/music/m.wav', 'audio/wav')`, [id(14)]);
    const track = (n: number, energy: number, key: string | null) =>
      db.query(`INSERT INTO "music_tracks" ("id", "source", "source_key", "title", "licence", "tones", "energy", "instrumentation", "duration_ms", "asset_id") VALUES ($1, 'EMPORIUM', $2, 'Clair de Lune', 'free', ARRAY['wonder','melancholy']::"MusicTone"[], $3, ARRAY['piano'], 319000, $4)`, [id(n), key, energy, id(14)]);
    await expect(track(20, 9, 'emporium:x')).rejects.toThrow(/music_tracks_energy_check/);
    await track(21, 1, 'emporium:clair-de-lune');
    await expect(track(22, 1, 'emporium:other')).rejects.toThrow(/unique/i); // one track per asset
    // A channel with library assets cannot be deleted (archive it instead); its project survives either way.
    await expect(db.query(`DELETE FROM "channels" WHERE "id" = $1`, [channel])).rejects.toThrow(/foreign key/i);
  });
});
