import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { EditorManifest, EditorTicket } from './order-editor-contract.ts';

/** An editor substitute that only produces a synthetic 60-second test pattern.
 * The caller owns the fresh directory. No production or customer inputs. */
export async function renderEditorFixture(dir: string) {
  const ticket: EditorTicket = {
    schema: 'studio.editor.v1', workspaceId: 'editor-test', channelSlug: 'test-pattern',
    orderId: randomUUID(), orderVersion: 1, productionId: randomUUID(),
    projectId: randomUUID(), storyboardId: randomUUID(), storyboardVersion: 1,
    renderId: randomUUID(), assetId: randomUUID(), targetSeconds: 60,
  };
  const save = (path: string, data: unknown) => writeFile(path, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const ticketPath = join(dir, 'ticket.json');
  const manifestPath = join(dir, 'manifest.json');
  const mp4Path = join(dir, 'master.mp4');
  await save(ticketPath, ticket);
  await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    '-nostdin', '-n', '-v', 'error', '-filter_threads', '1',
    '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=4:d=60',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=60', '-c:a', 'aac',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '1', '-crf', '32',
    '-metadata', 'comment=LOCAL EDITOR TEST ' + ticket.renderId, '-movflags', '+faststart', mp4Path,
  ], { timeout: 90_000, killSignal: 'SIGKILL' });
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(mp4Path)) digest.update(chunk);
  const manifest: EditorManifest = {
    ticket, checksPassed: true, contentType: 'video/mp4', sizeBytes: (await stat(mp4Path)).size,
    checksumSha256: digest.digest('hex'), durationMs: ticket.targetSeconds * 1000,
  };
  await save(manifestPath, manifest);
  return { ticketPath, manifestPath, mp4Path };
}
