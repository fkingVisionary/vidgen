import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { manifest } from './studio-restore-fixtures.mjs';

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'restore-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function drill(t, args = [], interrupt = false) {
  const dir = temporary(t);
  let connections = 0;
  const trap = createServer(socket => { connections++; socket.destroy(); });
  trap.listen(0, '127.0.0.1');
  await once(trap, 'listening');
  t.after(() => trap.close());
  const port = String(trap.address().port);
  const forbidden = 'postgresql://decoy@127.0.0.1:' + port + '/forbidden';
  const child = spawn(process.execPath, [join(import.meta.dirname, 'studio-restore.mjs'), ...args], {
    cwd: dir,
    env: {
      PATH: process.env.PATH, HOME: dir, TMPDIR: dir, DATABASE_URL: forbidden, TEST_DATABASE_URL: forbidden,
      PGHOST: '127.0.0.1', PGPORT: port, PGUSER: 'decoy', PGDATA: dir, PGDATABASE: 'forbidden',
      PGOPTIONS: '-c default_transaction_read_only=on', PGSSLMODE: 'require', NODE_ENV: 'production',
    },
  });
  const timeout = setTimeout(() => child.kill('SIGTERM'), 180_000);
  let stdout = '', stderr = '';
  child.stdout.on('data', part => {
    stdout += part;
    if (interrupt && stdout.includes('Isolated source ready')) {
      child.kill('SIGTERM');
      interrupt = false;
    }
  });
  child.stderr.on('data', part => { stderr += part; });
  const [code] = await once(child, 'close');
  clearTimeout(timeout);
  assert.equal(connections, 0);
  assert.deepEqual(readdirSync(dir), []);
  assert.doesNotMatch(stdout + stderr, /forbidden|decoy|postgresql:\/\//);
  return { code, stdout, stderr };
}

test('recovers two brands, billing, in-flight work and separate media using only private clusters', async t => {
  const result = await drill(t);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /independent copy in read-only mode/);
  assert.match(result.stdout, /two brands.*held and settled.*locked job.*emergency stop.*both media checksums/);
  assert.match(result.stdout, /Restore drill passed/);
});

test('rejects a caller-supplied database or destination before doing any work', async t => {
  for (const arg of ['--database-url=postgresql://invalid', '--destination=decoy-folder']) {
    const result = await drill(t, [arg]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /without arguments/);
    assert.equal(result.stdout, '');
  }
});

test('stops the private server and erases the fixture when interrupted', async t => {
  const result = await drill(t, [], true);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /interrupted by SIGTERM/);
  assert.doesNotMatch(result.stdout, /Restore drill passed/);
});

test('detects a same-size substitution, missing object or link in a backup', t => {
  const dir = temporary(t);
  const file = join(dir, 'coast.bin');
  writeFileSync(file, 'first');
  const initial = manifest(dir);
  writeFileSync(file, 'other');
  assert.notDeepEqual(manifest(dir), initial);
  rmSync(file);
  assert.notDeepEqual(manifest(dir), initial);
  symlinkSync('missing', file);
  assert.throws(() => manifest(dir), /Unexpected link/);
});
