import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkEditorExport } from './order-editor-contract.ts';
import { renderEditorFixture } from './order-editor-fixture.ts';
import { MediaFailure } from './order-media-qa.ts';

async function check(ticket: string, manifest: string, video: string) {
  const { measured } = await checkEditorExport(ticket, manifest, video);
  console.log(JSON.stringify({ schema: 'studio.editor.v1', mediaQA: 'passed', ...measured }));
}

async function main(args: string[]) {
  if (args.length === 3 && args.every(arg => arg && !arg.startsWith('-'))) {
    return check(args[0]!, args[1]!, args[2]!);
  }
  const demo = args.length === 1 && args[0] === '--demo';
  if (!demo && !(args.length === 2 && args[0] === '--fixture' && args[1])) {
    throw new MediaFailure('Specify --demo, --fixture NEW_DIRECTORY or TICKET.json MANIFEST.json MASTER.mp4.');
  }
  const dir = demo ? await mkdtemp(join(tmpdir(), 'studio-editor-')) : resolve(args[1]!);
  if (!demo) await mkdir(dir, { mode: 0o700 });
  try {
    const paths = await renderEditorFixture(dir);
    await check(paths.ticketPath, paths.manifestPath, paths.mp4Path);
  } finally {
    if (demo) await rm(dir, { recursive: true, force: true });
  }
}

// Do not echo raw manifests, customer paths or decoder output.
main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof MediaFailure ? error.message : 'Offline check failed. Verify local files, compatible JSON and media tools.');
  process.exitCode = 1;
});
