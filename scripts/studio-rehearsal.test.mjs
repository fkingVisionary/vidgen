import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const launcher = join(import.meta.dirname, 'studio-rehearsal.mjs');

// Explicit suite, outside the unit test glob. Requires a build, PostgreSQL binaries and FFmpeg.
async function rehearse(t, args, interrupt, input) {
  const home = mkdtempSync(resolve(tmpdir(), 'studio-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  let connections = 0;
  const trap = createServer(socket => { connections++; socket.destroy(); });
  trap.listen(0, '127.0.0.1');
  await once(trap, 'listening');
  t.after(() => trap.close());
  const database = 'postgresql://decoy@127.0.0.1:' + trap.address().port + '/forbidden';
  writeFileSync(join(home, '.env'), 'YOUTUBE_CLIENT_ID=decoy\nDATABASE_URL=' + database + '\n');
  const child = spawn(process.execPath, [launcher, ...args], {
    cwd: home,
    env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: home, DATABASE_URL: database, TEST_DATABASE_URL: database,
      NODE_ENV: 'production', HOST: '0.0.0.0', STUDIO_KIND: 'owner', STUDIO_FULFILLMENT: 'native',
      YOUTUBE_CLIENT_SECRET: 'decoy', STORAGE_PROVIDER: 's3', AI_PROVIDER: 'anthropic', WORKER_ENABLED: 'false',
    },
  });
  if (input !== undefined) child.stdin.end(input);
  const timeout = setTimeout(() => child.kill('SIGTERM'), 240_000);
  const output = [];
  const errors = [];
  child.stderr.on('data', part => errors.push(part));
  child.stdout.on('data', part => {
    output.push(part);
    if (interrupt && Buffer.concat(output).includes(interrupt.after)) {
      child.kill(interrupt.signal);
      interrupt = undefined;
    }
  });
  const [code] = await once(child, 'close');
  clearTimeout(timeout);
  assert.equal(connections, 0);
  assert.deepEqual(readdirSync(home), ['.env']);
  return { code, log: Buffer.concat(output).toString(), errors: Buffer.concat(errors).toString() };
}

test('ignores existing database and provider settings throughout an automated delivery', async t => {
  const result = await rehearse(t, ['--check']);
  assert.equal(result.code, 0, result.errors);
  assert.ok(result.log.includes('The test charge settled once.'));
  assert.ok(result.log.includes('Verified referral attribution'));
  assert.ok(result.log.includes('Verified client isolation'));
  assert.ok(!result.log.includes('private beta approval'));
  assert.ok(!result.log.includes('owner@example.test'));
});

test('runs a private beta from anonymous applications through one paid delivery and client isolation', async t => {
  const result = await rehearse(t, ['--beta', '--check']);
  assert.equal(result.code, 0, result.errors);
  assert.match(result.log, /private beta approval/);
  assert.match(result.log, /exact beta funding/);
  assert.match(result.log, /Verified client isolation/);
  assert.match(result.log, /membership replay/);
  assert.match(result.log, /The test charge settled once/);
  assert.match(result.log, /Temporary studio removed/);
  assert.doesNotMatch(result.log + result.errors, /@example\.test|#invite=|postgresql:|password/i);
});

test('checks a native engine plan without touching configured services or echoing private titles', async t => {
  const input = { schema: 'studio.plan.v1', structure: 'single', minutes: 45, parts: [{ title: 'Fictional pier', seconds: 2700 }] };
  const result = await rehearse(t, ['--engine-plan'], undefined, JSON.stringify(input));
  assert.equal(result.code, 0, result.errors);
  assert.match(result.log, /Verified a native film idea/);
  assert.match(result.log, /No generation jobs or provider calls/);
  assert.doesNotMatch(result.log + result.errors, /Fictional pier|decoy|postgresql:|password/i);
  const invalid = await rehearse(t, ['--engine-plan'], undefined, JSON.stringify({ ...input, capUsd: 1 }));
  assert.equal(invalid.code, 1);
  assert.match(invalid.errors, /Planning failed/);
  assert.doesNotMatch(invalid.log + invalid.errors, /Fictional pier|decoy|postgresql:|password/i);
  const large = await rehearse(t, ['--engine-plan'], undefined, 'x'.repeat(16385));
  assert.equal(large.code, 1);
  assert.match(large.errors, /exceeds 16 KiB/);
});

test('rejects duplicate or unknown options even with both beta and check requested', async t => {
  for (const extra of ['--beta', '--check', '--engine-plan', '--host=0.0.0.0']) {
    const result = await rehearse(t, ['--beta', '--check', extra]);
    assert.equal(result.code, 1);
    assert.match(result.errors, /Run node/);
    assert.equal(result.log, '');
  }
});

test('browser checks require the private automated launcher and cannot target another host', async t => {
  for (const flags of [[], ['--check'], ['--beta'], ['--beta', '--check', '--browser'], ['--beta', '--check', '--url=https://example.test']]) {
    const result = await rehearse(t, ['--browser', ...flags]);
    assert.equal(result.code, 1);
    assert.match(result.errors, /Browser checks require/);
    assert.equal(result.log, '');
  }
});

test('starts two fresh accounts and cleans up both child services on interrupt', async t => {
  const result = await rehearse(t, [], { after: 'Ctrl+C', signal: 'SIGINT' });
  assert.equal(result.code, 0, result.errors);
  assert.ok(result.log.includes('http://127.0.0.1:'));
  assert.ok(result.log.includes('Owner  owner@example.test') && result.log.includes('Buyer  buyer@example.test'));
  assert.ok(result.log.includes('Temporary studio removed.'));
});

test('stopping --check partway through production fails the check and cleans up', async t => {
  const result = await rehearse(t, ['--check'], { after: 'Sandbox funds reserved', signal: 'SIGTERM' });
  assert.equal(result.code, 1);
  assert.match(result.errors, /interrupted by SIGTERM/);
  assert.ok(result.log.includes('Temporary studio removed.'));
  assert.ok(!result.log.includes('The test charge settled once.'));
});

test('rejects an external database option before launching anything', async t => {
  const result = await rehearse(t, ['--database-url=postgresql://127.0.0.1/not-a-test']);
  assert.equal(result.code, 1);
  assert.match(result.errors, /Run node/);
  assert.equal(result.log, '');
});
