import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ASSET_KINDS,
  COMMISSIONING_OUTCOMES,
  COMMISSIONING_STAGES,
  EPISODE_CANDIDATE_STATUSES,
  EPISODE_CUT_STATUSES,
  EPISODE_SEGMENT_ROLES,
  EPISODE_SEGMENT_STATUSES,
  EPISODE_STATUSES,
  JOB_TYPES,
  JUDGE_GATES,
  JUDGE_VERDICTS,
  PROJECT_KINDS,
} from '@docengine/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RAW_SQL_INDEXES, assertTestDatabaseUrl, schemaDrift, withoutRawSqlIndexes } from './testing.ts';

/**
 * The anthology episode migrations (20261212090000: enum values only; 20261212100000: the new tables and columns)
 * against rows shaped like what production has: a throwaway database migrated to the release before them, given a
 * channel with its guide and a film with its job, judgement, approval, QA report, package, publication and asset, then
 * the two migrations (each in one transaction, as Prisma applies them). They must only add: every existing row reads
 * back as it was (the new columns null, every project a FILM), every existing column, index and constraint is as it
 * was, and the six new tables are empty. Then: no drift from schema.prisma (the partial index excluded by name), and
 * that partial index refuses a second open pitch for a channel.
 */

if (existsSync('.env')) process.loadEnvFile('.env');

const MIGRATIONS = fileURLToPath(new URL('../prisma/migrations/', import.meta.url));
const ENUM_VALUES = '20261212090000_anthology_enum_values';
const MIGRATION = '20261212100000_anthology_episodes';
/** The last migration production had before these. */
const BEFORE = '20261211090000_idea_guide_version';

const base = new URL(assertTestDatabaseUrl(process.env.TEST_DATABASE_URL));
const throwaway = new URL(base.toString());
throwaway.pathname = `/${base.pathname.slice(1)}_anthology_${process.pid}`;
const url = assertTestDatabaseUrl(throwaway.toString());
const dbName = throwaway.pathname.slice(1);

const id = (n: number) => `01a41000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const CHANNEL = id(1);
const OTHER_CHANNEL = id(2);
const GUIDE = id(3);
const OTHER_GUIDE = id(4);
const FILM = id(5);
const LOOSE_FILM = id(6);

/** The columns the second migration adds to existing tables (§2.1–§2.4, §2.11). */
const ADDED_COLUMNS: Record<string, string[]> = {
  approvals: ['episode_cut_id'],
  projects: ['archived_at', 'autopilot_lease_owner', 'autopilot_lease_until', 'episode_id', 'kind'],
  publications: ['episode_cut_id'],
  qa_reports: ['episode_cut_id', 'qa_version', 'reviewer_model'],
  video_packages: ['episode_cut_id', 'schedule_proposal'],
};
const NEW_TABLES = ['catalogue_stories', 'commissioning_decisions', 'episode_candidates', 'episode_cuts', 'episode_segments', 'episodes'];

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
let afterEnumValues: Shape;
let after: Shape;

const listTables = async () => (await db.query<{ tablename: string }>(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)).rows.map((r) => r.tablename);
/** Every row of the tables, as JSON text, less the named columns of each. */
const rowsOf = async (tables: readonly string[], less: Record<string, string[]> = {}) => {
  const out: Record<string, string[]> = {};
  for (const t of tables) out[t] = (await db.query<{ row: string }>(`SELECT (to_jsonb(r) - $1::text[])::text AS "row" FROM "${t}" r ORDER BY 1`, [less[t] ?? []])).rows.map((r) => r.row);
  return out;
};
const shape = async (): Promise<Shape> => {
  const tables = await listTables();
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
  const all = readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  // Both sort after every migration before them (docs/DECISIONS.md: a new migration sorts after the newest folder).
  expect(all.slice(all.indexOf(BEFORE) + 1, all.indexOf(BEFORE) + 3)).toEqual([ENUM_VALUES, MIGRATION]);
  for (const dir of all.filter((d) => d <= BEFORE)) psql(['-f', migrationFile(dir)]);
  db = await connect(url);

  // A channel with its guide, a film of it with its work, and a film in no channel.
  const guide = `INSERT INTO "channel_style_guides" ("id", "channel_id", "version", "visual_style", "caption_style", "music_tone", "pacing") VALUES ($1, $2, 1, '{}', '{}', '{}', '{}')`;
  await db.query(`INSERT INTO "channels" ("id", "slug", "name") VALUES ($1, 'say-what', 'Say What?'), ($2, 'history-economics', 'History & Economics')`, [CHANNEL, OTHER_CHANNEL]);
  await db.query(guide, [GUIDE, CHANNEL]);
  await db.query(guide, [OTHER_GUIDE, OTHER_CHANNEL]);
  await db.query(`INSERT INTO "projects" ("id", "slug", "title", "topic", "status", "channel_id", "updated_at") VALUES ($1, 'dyatlov-pass', 'Dyatlov Pass', 'Nine hikers', 'PUBLISHED', $2, now())`, [FILM, CHANNEL]);
  await db.query(`INSERT INTO "projects" ("id", "slug", "title", "topic", "updated_at") VALUES ($1, 'tulip-mania', 'Tulip Mania', 'Tulips', now())`, [LOOSE_FILM]);
  await db.query(`INSERT INTO "jobs" ("id", "project_id", "type", "phase_seq", "updated_at") VALUES ($1, $2, 'ANIMATION_RENDER', 0, now())`, [id(10), FILM]);
  await db.query(
    `INSERT INTO "judgements" ("id", "project_id", "gate", "artifact_kind", "artifact_id", "verdict", "summary", "rubric_version", "rubric", "autonomy_level") VALUES ($1, $2, 'ANIMATION', 'animation_render', $3, 'SEND_BACK', 'Too dark.', 'animation.1', '{}', 'L1')`,
    [id(11), FILM, id(12)],
  );
  await db.query(`INSERT INTO "approvals" ("id", "project_id", "gate", "decision", "project_status", "notes") VALUES ($1, $2, 'FINAL_VIDEO', 'APPROVED', 'QA', 'Ship it.')`, [id(13), FILM]);
  await db.query(`INSERT INTO "qa_reports" ("id", "project_id", "overall_score", "findings") VALUES ($1, $2, 92, '{"warnings": []}')`, [id(14), FILM]);
  await db.query(`INSERT INTO "video_packages" ("id", "project_id", "render_id", "titles", "description", "chapters", "tags") VALUES ($1, $2, $3, '["Dyatlov Pass"]', 'Nine hikers.', '[]', '["mystery"]')`, [id(15), FILM, id(16)]);
  await db.query(`INSERT INTO "publications" ("id", "project_id", "channel_id", "render_id", "title", "approved_by", "status") VALUES ($1, $2, $3, $4, 'Dyatlov Pass', 'owner', 'PUBLISHED')`, [id(17), FILM, CHANNEL, id(16)]);
  await db.query(`INSERT INTO "media_assets" ("id", "kind", "storage_key", "mime_type", "project_id") VALUES ($1, 'OTHER', 'projects/x/notes.txt', 'text/plain', $2), ($3, 'IMAGE', 'projects/x/still.png', 'image/png', $2)`, [id(18), FILM, id(19)]);

  before = await shape();
  psql(['-f', migrationFile(ENUM_VALUES)]);
  afterEnumValues = await shape();
  psql(['-f', migrationFile(MIGRATION)]);
  after = await shape();
}, 120_000);

afterAll(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin?.end();
});

const enumValues = async (type: string) => (await db.query<{ v: string }>(`SELECT unnest(enum_range(NULL::"${type}"))::text AS v`)).rows.map((r) => r.v);

/** Inserts an episode with its frame project, in the order the circular keys need: frame, episode, then the frame's episode_id. */
async function insertEpisode(n: number, channelId: string, guideId: string, status?: string): Promise<string> {
  const episode = id(100 + n);
  const frame = id(200 + n);
  await db.query('BEGIN');
  try {
    await db.query(`INSERT INTO "projects" ("id", "slug", "title", "topic", "kind", "channel_id", "updated_at") VALUES ($1, $2, 'Frame', 'An episode', 'EPISODE_FRAME', $3, now())`, [frame, `episode-frame-${n}`, channelId]);
    await db.query(
      `INSERT INTO "episodes" ("id", "channel_id", "channel_guide_id", "frame_project_id", "status", "stories_target", "story_cap_usd", "episode_cap_usd", "created_by") VALUES ($1, $2, $3, $4, COALESCE($5::"EpisodeStatus", 'PITCHING'), 3, 22, 66, 'owner')`,
      [episode, channelId, guideId, frame, status ?? null],
    );
    await db.query(`UPDATE "projects" SET "episode_id" = $1 WHERE "id" = $2`, [episode, frame]);
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  }
  return episode;
}

describe(`migrations ${ENUM_VALUES} and ${MIGRATION} on existing rows`, () => {
  it('the first adds enum values only: nothing else in the database changes', () => {
    expect(afterEnumValues).toEqual(before);
  });

  it('reads every existing row back as it was, with the new columns null and every project a FILM', async () => {
    const seeded = ['approvals', 'channel_style_guides', 'channels', 'jobs', 'judgements', 'media_assets', 'projects', 'publications', 'qa_reports', 'video_packages'];
    expect(Object.keys(before.rows).filter((t) => before.rows[t]!.length > 0)).toEqual(seeded);
    expect(await rowsOf(before.tables, ADDED_COLUMNS)).toEqual(before.rows);
    const added = async (table: string, key = 'id') =>
      (await db.query(`SELECT ${ADDED_COLUMNS[table]!.map((c) => `"${c}"${c === 'kind' ? '::text' : ''}`).join(', ')} FROM "${table}" ORDER BY "${key}"`)).rows;
    const film = { kind: 'FILM', episode_id: null, archived_at: null, autopilot_lease_owner: null, autopilot_lease_until: null };
    expect(await added('projects')).toEqual([film, film]);
    expect(await added('approvals')).toEqual([{ episode_cut_id: null }]);
    expect(await added('qa_reports')).toEqual([{ episode_cut_id: null, qa_version: null, reviewer_model: null }]);
    expect(await added('video_packages')).toEqual([{ episode_cut_id: null, schedule_proposal: null }]);
    expect(await added('publications')).toEqual([{ episode_cut_id: null }]);
  });

  it('adds only columns, tables, indexes and keys: every existing one is as it was', () => {
    const newColumns = after.columns.filter((c) => !before.columns.includes(c));
    expect(before.columns.filter((c) => !after.columns.includes(c))).toEqual([]);
    const addedTo = (table: string) => newColumns.filter((c) => c.startsWith(`${table} `)).map((c) => c.split(' ')[1]);
    for (const [table, columns] of Object.entries(ADDED_COLUMNS)) expect(addedTo(table).sort(), table).toEqual([...columns].sort());
    expect(newColumns.every((c) => NEW_TABLES.includes(c.split(' ')[0]!) || ADDED_COLUMNS[c.split(' ')[0]!] !== undefined)).toBe(true);
    expect(before.indexes.filter((i) => !after.indexes.includes(i))).toEqual([]);
    // The indexes added to existing tables: the per-cut and per-episode lookups, and one QA report per cut and version.
    const indexedAnew = after.indexes
      .filter((i) => !before.indexes.includes(i))
      .map((i) => /^CREATE (?:UNIQUE )?INDEX (\S+) ON public\.(\S+) /.exec(i)!)
      .filter((m) => before.tables.includes(m[2]!))
      .map((m) => m[1])
      .sort();
    expect(indexedAnew).toEqual(['approvals_episode_cut_id_idx', 'projects_episode_id_idx', 'projects_kind_archived_at_idx', 'publications_episode_cut_id_idx', 'qa_reports_episode_cut_id_qa_version_key', 'video_packages_episode_cut_id_idx']);
    expect(before.constraints.filter((c) => !after.constraints.includes(c))).toEqual([]);
    expect(after.tables.filter((t) => !before.tables.includes(t))).toEqual(NEW_TABLES);
  });

  it('rewrites no existing table: the five it adds columns to keep their storage files', () => {
    for (const t of Object.keys(ADDED_COLUMNS)) expect(after.files[t], t).toBe(before.files[t]);
    expect(Object.fromEntries(before.tables.map((t) => [t, after.files[t]]))).toEqual(before.files);
  });

  it('still deletes an existing film with everything of it (in a transaction rolled back)', async () => {
    const left = async () => {
      const out: Record<string, number> = {};
      for (const t of ['jobs', 'judgements', 'approvals', 'qa_reports', 'video_packages', 'publications', 'media_assets']) {
        out[t] = (await db.query(`SELECT 1 FROM "${t}" WHERE "project_id" = $1`, [FILM])).rowCount ?? 0;
      }
      return out;
    };
    const seeded = await left();
    expect(Object.values(seeded).every((n) => n > 0)).toBe(true);
    await db.query('BEGIN');
    try {
      await expect(db.query(`DELETE FROM "projects" WHERE "id" = $1`, [FILM])).resolves.toMatchObject({ rowCount: 1 });
      expect(Object.values(await left()).every((n) => n === 0)).toBe(true);
    } finally {
      await db.query('ROLLBACK');
    }
    expect(await left()).toEqual(seeded);
  });

  it('creates the six tables empty', async () => {
    for (const t of NEW_TABLES) expect((await db.query(`SELECT 1 FROM "${t}"`)).rowCount, t).toBe(0);
  });

  it('extends and adds the enums as core declares them (VECTOR and FONT before OTHER)', async () => {
    expect(await enumValues('JobType')).toEqual([...JOB_TYPES]);
    expect(await enumValues('JudgeGate')).toEqual([...JUDGE_GATES]);
    expect(await enumValues('JudgeVerdict')).toEqual([...JUDGE_VERDICTS]);
    expect(await enumValues('AssetKind')).toEqual([...ASSET_KINDS]);
    expect((await enumValues('AssetKind')).slice(-3)).toEqual(['VECTOR', 'FONT', 'OTHER']);
    expect(await enumValues('ProjectKind')).toEqual([...PROJECT_KINDS]);
    expect(await enumValues('EpisodeStatus')).toEqual([...EPISODE_STATUSES]);
    expect(await enumValues('EpisodeCandidateStatus')).toEqual([...EPISODE_CANDIDATE_STATUSES]);
    expect(await enumValues('CommissioningStage')).toEqual([...COMMISSIONING_STAGES]);
    expect(await enumValues('CommissioningOutcome')).toEqual([...COMMISSIONING_OUTCOMES]);
    expect(await enumValues('EpisodeSegmentRole')).toEqual([...EPISODE_SEGMENT_ROLES]);
    expect(await enumValues('EpisodeSegmentStatus')).toEqual([...EPISODE_SEGMENT_STATUSES]);
    expect(await enumValues('EpisodeCutStatus')).toEqual([...EPISODE_CUT_STATUSES]);
  });
});

describe('the schema', () => {
  it('leaves the database exactly as schema.prisma describes it, with any later migrations applied (no drift; the partial index excluded by name)', () => {
    const later = readdirSync(MIGRATIONS, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name > MIGRATION)
      .map((d) => d.name)
      .sort();
    for (const dir of later) psql(['-f', migrationFile(dir)]);
    expect(schemaDrift(url)).toEqual([]);
  }, 60_000);

  it('keeps the partial index the schema cannot express, which the drift checks exclude by name and nothing else', async () => {
    expect(RAW_SQL_INDEXES).toEqual(['episodes_one_open_pitch']);
    const defs = (await db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'episodes_one_open_pitch'`)).rows.map((r) => r.indexdef);
    expect(defs).toEqual([`CREATE UNIQUE INDEX episodes_one_open_pitch ON public.episodes USING btree (channel_id) WHERE (status = ANY (ARRAY['PITCHING'::"EpisodeStatus", 'PITCHED'::"EpisodeStatus"]))`]);
    // A diff that would drop it reads as no drift; any other statement still counts.
    expect(withoutRawSqlIndexes('-- DropIndex\nDROP INDEX "episodes_one_open_pitch";\n')).toEqual([]);
    expect(withoutRawSqlIndexes('-- This is an empty migration.\n')).toEqual([]);
    expect(withoutRawSqlIndexes('-- DropIndex\nDROP INDEX "episodes_one_open_pitch";\n\n-- AlterTable\nALTER TABLE "episodes" ADD COLUMN "x" TEXT;\n')).toEqual(['ALTER TABLE "episodes" ADD COLUMN "x" TEXT']);
  });
});

describe('an episode', () => {
  it('is inserted after its frame project, which then points back at it', async () => {
    const episode = await insertEpisode(1, CHANNEL, GUIDE);
    const frame = (await db.query(`SELECT "kind"::text, "episode_id" FROM "projects" WHERE "id" = $1`, [id(201)])).rows[0];
    expect(frame).toEqual({ kind: 'EPISODE_FRAME', episode_id: episode });
    const row = (await db.query(`SELECT "status"::text, "stories_target", "order_version", "settings" FROM "episodes" WHERE "id" = $1`, [episode])).rows[0];
    expect(row).toEqual({ status: 'PITCHING', stories_target: 3, order_version: 0, settings: {} });
    // The frame cannot go while its episode exists, and an episode cannot be inserted before its frame.
    await expect(db.query(`DELETE FROM "projects" WHERE "id" = $1`, [id(201)])).rejects.toMatchObject({ code: '23503', constraint: 'episodes_frame_project_id_fkey' });
    await expect(
      db.query(`INSERT INTO "episodes" ("id", "channel_id", "channel_guide_id", "frame_project_id", "status", "story_cap_usd", "episode_cap_usd", "created_by") VALUES ($1, $2, $3, $4, 'CANCELLED', 22, 110, 'owner')`, [id(150), OTHER_CHANNEL, OTHER_GUIDE, id(999)]),
    ).rejects.toMatchObject({ code: '23503', constraint: 'episodes_frame_project_id_fkey' });
  });

  it('is pitched at most once at a time per channel: the partial index refuses a second open pitch', async () => {
    // Episode 1 (PITCHING) is open on the channel.
    await expect(insertEpisode(2, CHANNEL, GUIDE)).rejects.toMatchObject({ code: '23505', constraint: 'episodes_one_open_pitch' });
    await expect(insertEpisode(3, CHANNEL, GUIDE, 'PITCHED')).rejects.toMatchObject({ code: '23505', constraint: 'episodes_one_open_pitch' });
    await expect(db.query(`UPDATE "episodes" SET "status" = 'PITCHED' WHERE "id" = $1`, [id(101)])).resolves.toMatchObject({ rowCount: 1 });
    // Another channel pitches on its own; an episode past its pitch does not count.
    await insertEpisode(4, OTHER_CHANNEL, OTHER_GUIDE);
    await insertEpisode(5, CHANNEL, GUIDE, 'COMMISSIONING');
    // Once the open pitch is decided, the channel can be pitched again.
    await db.query(`UPDATE "episodes" SET "status" = 'DENIED' WHERE "id" = $1`, [id(101)]);
    await insertEpisode(6, CHANNEL, GUIDE);
    await expect(db.query(`UPDATE "episodes" SET "status" = 'PITCHING' WHERE "id" = $1`, [id(101)])).rejects.toMatchObject({ code: '23505', constraint: 'episodes_one_open_pitch' });
    const open = (await db.query(`SELECT "channel_id", count(*)::int AS n FROM "episodes" WHERE "status" IN ('PITCHING', 'PITCHED') GROUP BY 1 ORDER BY 1`)).rows;
    expect(open).toEqual([
      { channel_id: CHANNEL, n: 1 },
      { channel_id: OTHER_CHANNEL, n: 1 },
    ]);
  });

  it('gets one final QA report per cut and QA version; a film keeps as many reports as it had', async () => {
    const cut = id(300);
    await db.query(`INSERT INTO "episode_cuts" ("id", "episode_id", "version", "order_version", "manifest", "manifest_hash") VALUES ($1, $2, 1, 1, '{}', 'hash-1')`, [cut, id(105)]);
    const report = (n: number, projectId: string, cutId: string | null, qaVersion: string | null) =>
      db.query(`INSERT INTO "qa_reports" ("id", "project_id", "findings", "episode_cut_id", "qa_version", "reviewer_model") VALUES ($1, $2, '{}', $3, $4, 'checker-model')`, [id(n), projectId, cutId, qaVersion]);
    await report(310, id(205), cut, 'episode-qa.1');
    await expect(report(311, id(205), cut, 'episode-qa.1')).rejects.toMatchObject({ code: '23505', constraint: 'qa_reports_episode_cut_id_qa_version_key' });
    await report(312, id(205), cut, 'episode-qa.2');
    // A film's reports name no cut and no version: NULLs are distinct, so the key never refuses one.
    await report(313, FILM, null, null);
    await report(314, FILM, null, null);
    expect((await db.query(`SELECT count(*)::int AS n FROM "qa_reports" WHERE "project_id" = $1`, [FILM])).rows[0]).toEqual({ n: 3 });
  });
});
