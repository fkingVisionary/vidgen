import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '@docengine/database';
import { S3StorageProvider } from '@docengine/providers';
import { EMPORIUM_TRACKS, emporiumImport, listedMs } from './emporium.ts';
import { importTrack } from './library.ts';

/**
 * `pnpm --filter @docengine/animation import:emporium` — downloads the
 * Emporium's WAVs (only when a person runs it; never in tests) into the
 * music library of the database at EMPORIUM_DATABASE_URL (else
 * DATABASE_URL), storing the files in the S3 bucket configured by the S3_*
 * variables (in-memory MOCK storage is refused: the rows would point at
 * nothing after the script exits). Idempotent: a track already imported
 * (same source key) is skipped without downloading. EMPORIUM_ONLY=key,key
 * limits the run to some tracks.
 */

async function main() {
  const rootEnv = fileURLToPath(new URL('../../../../.env', import.meta.url));
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
  const url = process.env.EMPORIUM_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) throw new Error('Set EMPORIUM_DATABASE_URL (or DATABASE_URL) to the database to import into');
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
  if (!S3_ENDPOINT || !S3_BUCKET || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) throw new Error('The music files need real storage: set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');
  const storage = new S3StorageProvider({
    endpoint: S3_ENDPOINT,
    region: process.env.S3_REGION || 'auto',
    bucket: S3_BUCKET,
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    signedUrlTtlSec: 3600,
  });
  const only = (process.env.EMPORIUM_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const tracks = only.length ? EMPORIUM_TRACKS.filter((t) => only.includes(t.key)) : EMPORIUM_TRACKS;
  const db = createDatabase({ connectionString: url, maxConnections: 2 });
  let failed = 0;
  try {
    for (const t of tracks) {
      try {
        const { track, created } = await importTrack({ db, storage }, { url: t.url }, emporiumImport(t), 'import:emporium');
        const drift = Math.abs(track.durationMs - listedMs(t));
        console.log(`${created ? 'imported' : 'already in the library'}: ${track.title} — ${(track.durationMs / 1000).toFixed(1)} s, ${track.loudnessLufs ?? '?'} LUFS, tones ${track.tones.join('/')}${drift > 2000 ? ` (the page lists ${t.listed})` : ''}`);
      } catch (err) {
        failed++;
        console.error(`FAILED: ${t.title}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    await db.$disconnect();
  }
  console.log(`${tracks.length - failed} of ${tracks.length} tracks in the library`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
