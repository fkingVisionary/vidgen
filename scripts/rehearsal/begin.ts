/**
 * What run.sh asks before it touches anything (KI-985): is this a rehearsal database, is the word one it knows, and
 * would going on empty an episode that somebody played for hours. It only reads. An answer of no is said in one line
 * and ends with 1.
 *
 *   REHEARSAL_DIR=… node --import tsx scripts/rehearsal/begin.ts all|report|<part>
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** The parts of the way, in the order they are played (journey.ts says what each is). */
export const PART_NAMES = [
  'start',
  'story-1',
  'fix-and-next',
  'story-2',
  'scripts',
  'running-order',
  'stories-3-and-4',
  'presenter-and-assembly',
] as const;
export type PartName = (typeof PART_NAMES)[number];

/** `all`: every part and then the report. `report`: the report of what is kept, with nothing played. */
export const isWanted = (word: string): boolean => ['all', 'report', ...PART_NAMES].includes(word);
export const USAGE = `usage: all | report | ${PART_NAMES.join(' | ')}`;

/**
 * DATABASE_URL from the environment, else from the worktree's .env (no other value of it is used). It is read by the
 * same parser as the migrations' config reads it by (packages/database/prisma.config.ts): the database whose name is
 * checked is the one they change.
 */
export function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = resolve(import.meta.dirname, '../../.env');
  if (!existsSync(file)) throw new Error('DATABASE_URL is not set and there is no .env');
  const url = parseEnv(readFileSync(file, 'utf8')).DATABASE_URL;
  if (!url) throw new Error('.env has no DATABASE_URL');
  return url;
}

/**
 * KI-985: the name of the database a rehearsal may open. It is emptied, seeded and written to for hours, so its name
 * must say that it is one. Only the name is said when it is refused: the address holds a password.
 */
export function rehearsalDatabaseName(url: string): string {
  // An address that cannot be read is not repeated either: the error of new URL() holds all of it.
  if (!URL.canParse(url)) throw new Error('DATABASE_URL is not an address with a database in it');
  const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!name.includes('rehearsal')) {
    throw new Error(`Refusing to open the database "${name}": a rehearsal runs on one with "rehearsal" in its name`);
  }
  return name;
}

/** What run.sh was asked, and what there is. */
export interface Asked {
  want: string;
  dir: string;
  /** A rehearsal is kept in the directory (journey.json). */
  kept: boolean;
  /** REHEARSAL_RESET=1 was given by hand. */
  reset: boolean;
}

/**
 * Why it does not begin (null: it may). A new directory begins a new rehearsal, and that empties the database: with a
 * mistyped directory or word, a pass of several hours was thrown away for a report. So a report never empties
 * anything, and an episode the database holds is only thrown away when REHEARSAL_RESET=1 says so.
 */
export async function refusal(a: Asked, holdsEpisode: () => Promise<boolean>): Promise<string | null> {
  if (!isWanted(a.want)) return `"${a.want}" is no part of the rehearsal. ${USAGE}`;
  if (a.want === 'report') {
    if (a.reset) return 'A report begins nothing again: leave REHEARSAL_RESET out';
    return a.kept ? null : `No rehearsal is kept in ${a.dir}, so there is nothing to report`;
  }
  if (a.kept || a.reset || !(await holdsEpisode())) return null;
  return (
    `The rehearsal database holds an episode, and ${a.dir} is not where it is kept. Set REHEARSAL_DIR to its ` +
    'directory to go on with it, or REHEARSAL_RESET=1 to throw it away and begin again'
  );
}

/** Whether the database holds an episode. One without its tables yet holds none. */
async function holdsEpisode(url: string): Promise<boolean> {
  const { createDatabase } = await import('../../packages/database/src/index.ts');
  const db = createDatabase({ connectionString: url, maxConnections: 1 });
  try {
    const [t] = await db.$queryRaw<{ there: boolean }[]>`SELECT to_regclass('public.episodes') IS NOT NULL AS there`;
    return !!t?.there && (await db.episode.count()) > 0;
  } finally {
    await db.$disconnect();
  }
}

async function main(): Promise<void> {
  const url = databaseUrl();
  const name = rehearsalDatabaseName(url);
  const dir = process.env.REHEARSAL_DIR;
  if (!dir) throw new Error('REHEARSAL_DIR is not set (the directory the run is kept in)');
  const kept = existsSync(resolve(dir, 'journey.json'));
  const reset = process.env.REHEARSAL_RESET === '1';
  const no = await refusal({ want: process.argv[2] ?? 'all', dir, kept, reset }, () => holdsEpisode(url));
  if (no) throw new Error(no);
  console.log(`The rehearsal database is "${name}"`);
}

if (process.argv[1] === import.meta.filename) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
