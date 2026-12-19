#!/usr/bin/env node
/** Exercise a cold backup of a synthetic studio. Never accept a source, destination or connection string. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { manifest, seedStudio, snapshot } from './studio-restore-fixtures.mjs';

const migrations = join(import.meta.dirname, '../packages/database/prisma/migrations');
const interrupt = new AbortController();
const { signal } = interrupt;
const host = '127.0.0.1';

function unusedPort() {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once('error', reject);
    listener.listen(0, host, () => {
      const { port } = listener.address();
      listener.close(() => resolve(port));
    });
  });
}

function initialise(data, options, password) {
  const file = join(options.cwd, 'init.password');
  writeFileSync(file, password + '\n', { mode: 0o600, flag: 'wx' });
  try {
    execFileSync('initdb', ['-D', data, '--encoding=UTF8', '--locale=C', '--auth=scram-sha-256',
      '--username=postgres', '--pwfile=' + file], { ...options, timeout: 120_000 });
  } catch {
    throw new Error('Could not initialise a new cluster. Run as a non-root user with matching initdb and postgres on PATH.');
  } finally {
    rmSync(file);
  }
}

async function inspect(location, options, password, restored) {
  const data = join(location, 'db');
  const media = join(location, 'media');
  const port = await unusedPort();
  signal.throwIfAborted();
  const server = spawn('postgres', ['-D', data, '-h', host, '-k', '', '-p', String(port),
    '-c', 'default_transaction_read_only=' + (restored ? 'on' : 'off')], { ...options, detached: true });
  const closed = new Promise(resolve => {
    server.once('error', () => interrupt.abort(new Error('Could not launch the local PostgreSQL server.')));
    server.once('close', resolve);
  });
  const pidFile = join(data, 'postmaster.pid');
  let client;
  try {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      if (server.exitCode !== null || server.signalCode || attempt > 400) throw new Error('Private PostgreSQL server unavailable.');
      if (existsSync(pidFile)) {
        const fields = readFileSync(pidFile, 'utf8').split('\n');
        if (Number(fields[0]) === server.pid && Number(fields[3]) === port && fields[7]?.trim() === 'ready') break;
      }
      await sleep(75, undefined, { signal });
    }
    const { Client } = createRequire(join(import.meta.dirname, '../packages/database/package.json'))('pg');
    client = new Client({ host, port, database: 'postgres', user: 'postgres', password,
      ssl: false, connectionTimeoutMillis: 5000, statement_timeout: 60_000 });
    client.on('error', error => interrupt.abort(error));
    await client.connect();
    const { rows: [identity] } = await client.query(`SELECT current_setting('data_directory') AS dir,
      host(inet_server_addr()) AS host, inet_server_port() AS port, current_setting('transaction_read_only') AS readonly`);
    assert.deepEqual(identity, { dir: data, host, port, readonly: restored ? 'on' : 'off' });
    if (!restored) {
      console.log('Isolated source ready. Applying migration SQL to the disposable cluster.');
      for (const name of readdirSync(migrations).filter(file => /^\d+_/.test(file)).sort()) {
        signal.throwIfAborted();
        await client.query(readFileSync(join(migrations, name, 'migration.sql'), 'utf8'));
      }
      signal.throwIfAborted();
      await seedStudio(client, media);
    }
    return await snapshot(client, media);
  } finally {
    await client?.end().catch(() => {});
    // PostgreSQL SIGINT requests a fast, consistent shutdown. Never copy a live data directory.
    server.kill('SIGINT');
    const timeout = setTimeout(() => server.kill('SIGKILL'), 30_000);
    const status = await closed;
    clearTimeout(timeout);
    assert.ok(status === 0 && !existsSync(pidFile), 'Could not confirm a clean shutdown. Abandoning this drill.');
  }
}

async function run() {
  if (process.argv.length !== 2) throw new Error('Run node scripts/studio-restore.mjs without arguments.');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'studio-drill-'));
  const source = join(dir, 'source'), backup = join(dir, 'backup'), restored = join(dir, 'restored');
  const password = randomBytes(32).toString('hex');
  const env = {
    PATH: (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).join(delimiter), HOME: dir, TMPDIR: dir,
  };
  const options = { env, cwd: dir, stdio: 'ignore' };
  // pg consults several environment variables even with an explicit client config.
  process.env = env;
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(name, () => interrupt.abort(new Error('Restore drill interrupted by ' + name + '.')));
  }
  try {
    mkdirSync(source, { mode: 0o700 });
    initialise(join(source, 'db'), options, password);
    const before = await inspect(source, options, password, false);
    signal.throwIfAborted();
    const files = manifest(source);
    const copy = (from, to) => {
      cpSync(from, to, { recursive: true, force: false, errorOnExist: true });
      assert.deepEqual(manifest(to), files, 'Backup file inventory or checksum mismatch.');
    };
    copy(source, backup);
    rmSync(source, { recursive: true });
    copy(backup, restored);
    console.log('Verified the cold backup and restored files. Checking the independent copy in read-only mode.');
    const after = await inspect(restored, options, password, true);
    assert.deepEqual(after, before, 'Restored studio data differs from the source.');
    assert.deepEqual(manifest(backup), files, 'Backup changed during recovery.');
    signal.throwIfAborted();
    console.log('Verified two brands, held and settled credit, provider exposure, a locked job and checkpoint, emergency stop and both media checksums.');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

run().then(() => console.log('Restore drill passed. Temporary files removed.')).catch(error => {
  console.error((signal.reason ?? error).message);
  process.exitCode = 1;
});
