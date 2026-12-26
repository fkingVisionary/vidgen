import { readdir, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * When a file of the assembly's or the final check's was last written to (null: there is none). Putting the video
 * together says nothing to the database for as long as it takes (half an hour on a busy machine), while the file it
 * writes grows (KI-985).
 *
 * Files only: the assembly also marks its folder as in use once a minute for as long as it runs (KI-932), so by its
 * folders one that hangs would look alive for ever.
 */
export async function lastWritten(dir: string): Promise<Date | null> {
  const names = await readdir(dir, { recursive: true }).catch(() => []);
  // One may be taken away between the two looks.
  const seen = await Promise.all(names.map((n) => stat(resolve(dir, n)).catch(() => null)));
  const times = seen.flatMap((s) => (s?.isFile() ? [s.mtimeMs] : []));
  return times.length ? new Date(Math.max(...times)) : null;
}
