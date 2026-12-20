#!/usr/bin/env node
/** A disposable, localhost-only customer studio. Never run a release script or read a studio's settings here. */
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkDelivery } from './studio-rehearsal-check.mjs';

const host = '127.0.0.1';
const repo = resolve(import.meta.dirname, '..');
const server = join(repo, 'apps/api/dist/server.js');
const prisma = join(repo, 'packages/database/node_modules/prisma/build/index.js');
const secret = () => randomBytes(24).toString('hex');
const stop = new AbortController();
const { signal } = stop;
const services = [];
const owner = { email: 'owner@example.test', name: 'Studio owner', password: randomBytes(12).toString('base64url') };
const buyer = { email: 'buyer@example.test', name: 'Pilot buyer', password: randomBytes(12).toString('base64url') };

function requireCheck(condition, message) {
  if (!condition) throw new Error(message);
}

async function freePort() {
  const socket = createServer();
  return new Promise((done, fail) => {
    socket.once('error', fail);
    socket.listen(0, host, () => {
      const { port } = socket.address();
      socket.close(() => done(port));
    });
  });
}

async function waitFor(ready, name) {
  for (let i = 0; i < 300; i++) {
    signal.throwIfAborted();
    if (await ready()) return;
    await sleep(150, undefined, { signal });
  }
  throw new Error(name + ' took too long to start.');
}

function service(name, command, args, options) {
  signal.throwIfAborted();
  const child = spawn(command, args, { ...options, stdio: 'ignore', detached: true });
  const done = new Promise(resolve => {
    child.on('error', () => stop.abort(new Error('Could not start ' + name + '.')));
    child.once('close', code => {
      if (!signal.aborted) stop.abort(new Error(name + ' stopped unexpectedly (exit ' + code + '). Check the local build and dependencies.'));
      resolve();
    });
  });
  services.unshift(async () => {
    // SIGINT is fast shutdown in PostgreSQL. Let the API drain its worker first.
    child.kill('SIGINT');
    const timeout = setTimeout(() => child.kill('SIGKILL'), 30_000);
    await done;
    clearTimeout(timeout);
  });
  return child;
}

async function database(dir, options) {
  const pg = join(dir, 'pg');
  const pwfile = join(dir, 'init.password');
  const password = secret();
  const port = await freePort();
  writeFileSync(pwfile, password + '\n', { mode: 0o600 });
  try {
    execFileSync('initdb', ['-D', pg, '--encoding=UTF8', '--locale=C', '--no-sync', '--auth=scram-sha-256',
      '--username=postgres', '--pwfile=' + pwfile], { ...options, stdio: 'ignore', timeout: 120_000 });
  } catch {
    throw new Error('Could not initialise PostgreSQL. Put initdb and postgres on PATH and use a non-root account.');
  }
  rmSync(pwfile);
  const db = service('PostgreSQL', 'postgres', ['-D', pg, '-p', String(port), '-h', host, '-k', '', '-F'], options);
  await waitFor(() => {
    const pid = join(pg, 'postmaster.pid');
    if (!existsSync(pid)) return false;
    const fields = readFileSync(pid, 'utf8').split('\n');
    return Number(fields[0]) === db.pid && Number(fields[3]) === port && fields[7]?.trim() === 'ready';
  }, 'PostgreSQL');

  const url = 'postgresql://postgres:' + password + '@' + host + ':' + port + '/postgres';
  // The normal Prisma config reads the repository .env. Use a separate config with
  // the same schema and migrations, and supply the fresh URL only to this child.
  const config = join(dir, 'prisma.config.mjs');
  const schema = join(repo, 'packages/database/prisma');
  // Keep the database password out of the generated file and process arguments.
  writeFileSync(config, 'export default { ...' + JSON.stringify({
    schema: join(schema, 'schema.prisma'), migrations: { path: join(schema, 'migrations') },
  }) + ', datasource: { url: process.env.DATABASE_URL } };\n');
  try {
    execFileSync(process.execPath, [prisma, 'migrate', 'deploy', '--config', config], {
      ...options, env: { ...options.env, DATABASE_URL: url }, stdio: 'ignore', timeout: 120_000,
    });
  } catch {
    throw new Error('Could not migrate the disposable database. Check the installed Prisma engine and migrations.');
  }
  return url;
}

// Fixed loopback host and port, no proxies or redirects, no cookies shared across roles.
function session(port) {
  let cookie = '', member = '';
  return (path, body, binary = false) => new Promise((resolve, reject) => {
    const req = request({
      host, port, path, method: body ? 'POST' : 'GET', agent: false,
      headers: { cookie, ...(member && path.startsWith('/api/billing') && { 'x-studio-member': member }), ...(body && { 'content-type': 'application/json', 'x-studio-action': '1' }) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    }, async res => {
      try {
        const parts = [];
        for await (const part of res) parts.push(part);
        requireCheck(res.statusCode >= 200 && res.statusCode < 300, path + ' returned HTTP ' + res.statusCode + '.');
        if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0];
        const data = Buffer.concat(parts);
        const result = binary ? data : data.length ? JSON.parse(data) : null;
        if (path === '/api/studio/accept' || path === '/api/studio/session') member = result?.user?.id ?? '';
        resolve(result);
      } catch (err) { reject(err); }
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

// The mobile check gets only the disposable owner login over stdin. Never
// forward browser logs, page contents, traces or invite fragments to CI.
async function mobileCheck(cwd, env, port, id) {
  const executable = process.env.STUDIO_REHEARSAL_CHROMIUM;
  requireCheck(!executable || isAbsolute(executable), 'STUDIO_REHEARSAL_CHROMIUM must be an absolute path.');
  const script = join(repo, 'scripts', 'studio-rehearsal-browser.py');
  const episode = process.env.STUDIO_REHEARSAL_EPISODE === '1';
  const board = !episode && process.env.STUDIO_REHEARSAL_BOARD === '1';
  const child = spawn('python3', ['-I', script], {
    cwd, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...env, STUDIO_REHEARSAL_BOARD: board ? '1' : '0', STUDIO_REHEARSAL_EPISODE: episode ? '1' : '0' },
  });
  const results = {
    2: 'Install Python Playwright and provide a local Chromium executable.',
    3: 'Check the temporary browser workspace and mock providers.',
    4: 'Check mobile application, owner approval and saved brief recovery.',
    5: 'Check stale funding, reservation and credit limits.',
    6: 'Check Chromium MP4 playback, revision retry and delivery.',
    7: 'Check private downloads and cross-tab sign-out.',
    8: 'Check the mobile anthology outline and custom episode request.',
    9: 'Check the blocked owner quote and unspent budget.',
    10: 'Check the two-minute remix, reservation and first preview.',
    11: 'Check the opening frame, artwork revision and second preview.',
    12: 'Check the private narration, read time, cue navigation and third preview.',
    13: 'Check approved captions, private delivery, settlement and sign-out.',
  };
  child.stdin.on('error', () => {}); // Startup failures are reported by close.
  child.stdin.end(JSON.stringify({ port, id, executable, email: owner.email, password: owner.password }));
  let done = false;
  child.stdout.setEncoding('utf8');
  let result = '';
  child.stdout.on('data', data => { result = (result + data).slice(-64); });
  const closed = new Promise(resolve => {
    child.once('error', () => resolve(2));
    child.once('close', code => { done = true; resolve(code); });
  });
  const cancel = () => { if (!done) child.kill('SIGTERM'); };
  const timeout = setTimeout(cancel, 300_000);
  signal.addEventListener('abort', cancel, { once: true });
  const code = await closed;
  clearTimeout(timeout);
  signal.removeEventListener('abort', cancel);
  signal.throwIfAborted();
  const expected = episode ? 'verified episode' : board ? 'verified director' : 'verified';
  requireCheck(code === 0 && result.trim() === expected, results[code] ?? 'Browser rehearsal did not complete.');
  if (episode) {
    console.log('Verified the five-story 30-minute request stayed unfunded and a separate two-minute remix reached private delivery after one artwork and one narration revision.');
    return;
  }
  if (board) console.log('Verified Director approvals, identity reuse, portrait storyboard and draft recovery.');
  console.log('Verified mobile beta, blocked funding, one reservation, revision retry, delivery and cross-tab sign-out.');
}

// Keep these real planning transactions completely separate from customer
// orders, even when the customer workspace itself is a throwaway fixture.
async function enginePlan(dir, cwd, env, input) {
  const engine = join(dir, 'engine');
  const loader = createRequire(join(repo, 'package.json')).resolve('tsx');
  mkdirSync(engine, { mode: 0o700 });
  const url = await database(engine, { cwd, env });
  let result;
  try {
    result = execFileSync(process.execPath, ['--import', loader, join(repo, 'apps/api/src/studio-plan-local.ts')], {
      cwd, env: { ...env, DATABASE_URL: url }, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 60_000, maxBuffer: 2048,
    });
  } catch {
    throw new Error('Planning failed. Check the engine plan, titles and runtime. The test anthology guide accepts 5–6 stories over 25–35 minutes.');
  }
  requireCheck(result === 'FILM' || result === 'ANTHOLOGY', 'Unexpected native planning response.');
  console.log(result === 'FILM' ? 'Verified a native film idea.' : 'Verified a native anthology pitch against the test guide.');
  console.log('No generation jobs or provider calls. The plan is disposable.');
}

async function readPlan() {
  requireCheck(!process.stdin.isTTY, 'Redirect a synthetic engine plan with --engine-plan < engine-plan.json.');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    requireCheck(size <= 16384, 'Engine plan exceeds 16 KiB.');
    chunks.push(chunk);
  }
  requireCheck(size > 0, 'Supply an exported engine plan on stdin.');
  return Buffer.concat(chunks);
}

async function launch(dir, check, beta, browser, engine) {
  // loadEnv() checks the working directory and its grandparent. Both are fresh and private.
  const cwd = join(dir, 'app', 'runtime');
  mkdirSync(cwd, { recursive: true });
  const env = {
    PATH: (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).join(delimiter), HOME: dir, TMPDIR: dir,
    CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1', DO_NOT_TRACK: '1',
  };
  if (engine) return enginePlan(dir, cwd, env, await readPlan());
  for (const tool of ['ffmpeg', 'ffprobe']) {
    try { execFileSync(tool, ['-version'], { env, cwd, stdio: 'ignore', timeout: 5000 }); }
    catch { throw new Error('Install ' + tool + ' on PATH before starting a rehearsal.'); }
  }

  console.log('Preparing a temporary PostgreSQL cluster and local customer studio…');
  const databaseUrl = await database(dir, { cwd, env });
  const port = await freePort();
  const id = 'pilot-' + randomUUID();
  const token = secret();
  const offer = { style: 'Flat cartoon', sampleCents: 1800, episodeCents: 3200, episodeMinutes: 2,
    revisionLimit: process.env.STUDIO_REHEARSAL_EPISODE === '1' ? 2 : 1, deliveryDays: 4 };
  service('Studio API', process.execPath, [server], { cwd, env: {
    ...env, NODE_ENV: 'test', LOG_LEVEL: 'silent', HOST: host, PORT: String(port), DATABASE_URL: databaseUrl,
    STUDIO_ID: id, STUDIO_NAME: 'Local rehearsal', STUDIO_KIND: 'customer', STUDIO_AUTH: 'accounts',
    STUDIO_BOOTSTRAP_EMAIL: owner.email, STUDIO_BOOTSTRAP_TOKEN: token,
    STUDIO_BILLING: 'sandbox', STUDIO_REQUIRE_RIGHTS: 'true', STUDIO_FULFILLMENT: 'rehearsal', STUDIO_PRICING: 'adaptive',
    STUDIO_STOREFRONT: beta ? 'beta' : 'open', STUDIO_PLAN_CAPACITY: '12', STUDIO_PLAN_PROTECTED: '2', STUDIO_PLAN_RECOVERY: '2',
    STUDIO_COST_PER_MINUTE_CENTS: '250',
    STUDIO_STANDARD_OFFER: JSON.stringify(offer), STUDIO_ORDER_LIMIT: '1',
    STUDIO_CALL_CAP_CENTS: '200', STUDIO_ORDER_CAP_CENTS: '500', STUDIO_MONTHLY_CAP_CENTS: '2000',
    STUDIO_REHEARSAL_CENTS_PER_MINUTE: '80', WORKER_ENABLED: 'true', AUTOPILOT_ENABLED: 'false',
    AI_PROVIDER: 'mock', RESEARCH_PROVIDER: 'mock', VOICE_PROVIDER: 'mock', IMAGE_PROVIDER: 'mock',
    MUSIC_PROVIDER: 'mock', VIDEO_PROVIDER: 'mock', RENDER_PROVIDER: 'mock', STORAGE_PROVIDER: 'mock', PUBLISHING_PROVIDER: 'mock',
  } });
  const admin = session(port);
  const client = session(port);
  await waitFor(async () => {
    try { return (await admin('/api/health')).status === 'ok'; }
    catch (err) { if (err.code === 'ECONNREFUSED') return false; throw err; }
  }, 'Studio API');
  const { workspace, mode } = await admin('/api/studio/session');
  requireCheck(mode === 'accounts' && workspace.id === id && workspace.kind === 'customer' && workspace.billing === 'sandbox',
    'Local studio identity did not match. Aborting before setup.');
  requireCheck((await admin('/orders', undefined, true)).includes('<html'), 'Dashboard is unavailable.');
  const accept = (call, account, token) => call('/api/studio/accept', { token, name: account.name, password: account.password });
  await accept(admin, owner, token);
  const health = await admin('/api/health');
  requireCheck(health.worker === 'embedded' && health.providers.length === 9 && health.providers.every(p => p.mock === true),
    'Expected all mock providers and an embedded worker.');
  requireCheck((await admin('/api/billing/orders')).automation === 'rehearsal', 'Unexpected production mode.');
  // The automated beta check starts signed out and earns access via the
  // storefront. Pre-funding or inviting this buyer would bypass those gates.
  if (browser) {
    await mobileCheck(cwd, env, port, id);
    if (process.env.STUDIO_REHEARSAL_EPISODE === '1') {
      const { orders } = await admin('/api/billing/orders?omitScripts=1');
      const episode = orders.find(o => o.targetSeconds === 1800 && o.status === 'REQUESTED')?.creative?.board?.episode;
      requireCheck(episode?.structure === 'anthology', 'No matching synthetic anthology.');
      const { structure, minutes, parts } = episode;
      await enginePlan(dir, cwd, env, JSON.stringify({
        schema: 'studio.plan.v1', structure, minutes, parts: parts.map(({ title, seconds }) => ({ title, seconds })),
      }));
    }
    return;
  }
  if (check && beta) return checkDelivery(client, admin, signal, session(port), true);
  const invite = await admin('/api/studio/invites', { email: buyer.email, role: 'CLIENT' });
  const { user } = await accept(client, buyer, invite.token);
  await admin('/api/billing/sandbox', { memberId: user.id, action: 'TOP_UP', requestId: randomUUID() });
  const wallet = await client('/api/billing');
  requireCheck(wallet.mode === 'sandbox' && wallet.accounts.length === 1 && wallet.accounts[0].availableCents === 5000,
    'Unexpected sandbox funding.');

  if (check) return checkDelivery(client, admin, signal, session(port));
  console.log('\nLocal rehearsal ready at http://' + host + ':' + port + '/orders');
  console.log('Explore the storefront in a signed-out window at http://' + host + ':' + port + '/start');
  console.log('Use separate browser profiles or a private window to try both roles.');
  console.log('Owner  ' + owner.email + '  ' + owner.password);
  console.log('Buyer  ' + buyer.email + '  ' + buyer.password);
  console.log('The buyer has US$50 of test credit. All providers are simulated.');
  console.log('Press Ctrl+C to stop and erase this rehearsal.\n');
  await new Promise(resolve => signal.aborted ? resolve() : signal.addEventListener('abort', resolve, { once: true }));
}

async function main(args) {
  const browser = args.includes('--browser');
  const engine = args.length === 1 && args[0] === '--engine-plan';
  if (!engine && (args.some(arg => !['--check', '--beta', '--browser'].includes(arg)) || args.length !== new Set(args).size ||
      (browser && !(args.includes('--check') && args.includes('--beta'))))) {
    throw new Error('Run node scripts/studio-rehearsal.mjs [--check] [--beta] or --engine-plan < engine-plan.json. Browser checks require --check --beta --browser.');
  }
  requireCheck(existsSync(server) && existsSync(join(repo, 'apps/web/dist/index.html')) && existsSync(prisma),
    'Install dependencies and run pnpm build before starting the local rehearsal.');
  const dir = mkdtempSync(resolve(tmpdir(), 'studio-rehearsal-'));
  const check = engine || args.includes('--check');
  for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    // Stopping the interactive demo is expected. An interrupted check must never pass CI.
    process.on(name, () => stop.abort(check ? new Error('Rehearsal check interrupted by ' + name + '.') : undefined));
  }
  try {
    await launch(dir, check, args.includes('--beta'), browser, engine);
  } catch (err) {
    if (!signal.aborted) throw err;
  } finally {
    stop.abort();
    for (const close of services) await close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    console.log('Temporary studio removed.');
  }
  if (signal.reason.name !== 'AbortError') throw signal.reason;
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
