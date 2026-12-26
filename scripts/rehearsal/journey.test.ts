import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { OWNER_HOLD_WORDS } from '../../packages/core/src/index.ts';
import type { Memory } from './phone.ts';

/**
 * The driver itself (journey.ts), as run.sh starts it, against a stand-in for the rehearsal server that holds the
 * episode at "Watch story 1" with a budget too small for the other stories (KI-985).
 */
const HELD_AT = '2026-12-26T09:00:00.000Z';
const WATCH = {
  kind: 'first-watch',
  code: 'first-watch',
  sentence: 'Watch “The Rat Hunt”, the first story, finished.',
  choices: [
    { action: 'CONTINUE', label: 'Make the rest', aboutUsd: 13.5, laterUsd: 3.9 },
    { action: 'CHANGE', label: 'Fix this', aboutUsd: null },
  ],
};
/** The hold an owner meets who went on without raising the budget. */
const TOO_SMALL = {
  kind: 'escalation',
  code: 'budget',
  sentence:
    'There is not enough left in this episode’s budget to start “The Clipping Years”. It needs to be at least $94 to ' +
    'start it. To finish the episode, it needs to be about $117 (an estimate of what the whole episode costs).',
  choices: [{ action: 'CONTINUE', label: OWNER_HOLD_WORDS.choice.raiseCap, aboutUsd: 4.5 }],
};
let dir: string;
let server: Server;
let child: ChildProcess | null = null;
/** What the phone sent, in order. */
let sent: string[];
/** The answers to a hold the server refuses before it takes one. */
let refusals: number;
let capUsd: number;
let made: boolean;
let hold: typeof WATCH | typeof TOO_SMALL;
/** The stories that can be asked for next (KI-1008; empty: "Make the rest" alone). */
let next: { key: string; title: string; pitch: string }[];
/** The story asked for alone, once it was. */
let asked: string | null;

const episode = () => ({
  id: 'e1',
  status: 'SCRIPTING',
  frameProjectId: 'f',
  picks: [],
  cost: { spentUsd: 22 },
  firstStory: asked ? { stage: 'WRITING', n: 2 } : { stage: made ? 'REST' : 'WATCH' },
  storyCapUsd: 22,
  openHold: made ? null : { ...hold, details: null, atGate1: false, at: HELD_AT },
  progress: {
    now: { sentence: 'Waiting for you' },
    needsYou: [],
    stories: [],
    frame: null,
    budget: { spentUsd: 22, capUsd, committedUsd: 22, headroomUsd: capUsd - 22, expectedUsd: 116.2, members: [] },
  },
});
const firstStory = () => ({
  stop: 'WATCH',
  heldAt: HELD_AT,
  next,
  story: { projectId: 'p1', title: 'The Rat Hunt' },
  judge: null,
  video: { url: '/video' },
  rest: { stories: 3, spentUsd: 22 },
});

function answer(path: string, body: Record<string, unknown>): unknown {
  switch (path) {
    case 'GET /api/episodes/e1':
      return episode();
    case 'GET /api/episodes/e1/first-story':
      return firstStory();
    case 'GET /api/rehearsal/ledger?episodeId=e1':
      return { usd: 22, unpriced: 0, projects: [], jobs: [], publications: 0 };
    case 'GET /api/rehearsal/moving':
      return { file: null, event: null, call: null, job: null, running: [] };
    case 'GET /api/inbox':
      return { cards: [] };
    case 'POST /api/episodes/e1/cap': {
      const fromUsd = capUsd;
      capUsd = Number(body.capUsd);
      sent.push(`budget ${capUsd}`);
      return { fromUsd, toUsd: capUsd, committedUsd: 22, headroomUsd: capUsd - 22 };
    }
    case 'POST /api/episodes/e1/resume':
      sent.push([body.action, body.candidateKey].filter(Boolean).join(' '));
      if (refusals-- > 0) return null;
      made = true;
      asked = typeof body.candidateKey === 'string' ? body.candidateKey : null;
      return {};
    default:
      return null;
  }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'journey-'));
  sent = [];
  refusals = 0;
  capUsd = 88;
  made = false;
  hold = WATCH;
  next = [];
  asked = null;
  server = createServer((req, res) => {
    let text = '';
    req.on('data', (d) => (text += d));
    req.on('end', () => {
      if (req.url === '/video') {
        res.writeHead(206, { 'content-type': 'video/mp4' }).end('\0\0\0\x18ftypisom');
        return;
      }
      const got = answer(`${req.method} ${req.url}`, text ? JSON.parse(text) : {});
      res.writeHead(got ? 200 : 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify(got ?? { message: 'The server could not take it' }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const kept: Partial<Memory> = { episodeId: 'e1', doneParts: ['start', 'story-1'], fixAsked: 1 };
  await writeFile(join(dir, 'journey.json'), JSON.stringify(kept));
});
afterEach(async () => {
  child?.kill('SIGKILL');
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await rm(dir, { recursive: true, force: true });
});

async function run(): Promise<{ code: number | null; out: string; memory: Memory }> {
  const BASE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const args = ['--import', 'tsx', resolve(import.meta.dirname, 'journey.ts'), 'fix-and-next'];
  const driver = spawn(process.execPath, args, { env: { ...process.env, BASE, REHEARSAL_DIR: dir } });
  child = driver;
  let out = '';
  driver.stdout.on('data', (d) => (out += d));
  driver.stderr.on('data', (d) => (out += d));
  const code = await new Promise<number | null>((done) => driver.on('close', done));
  return { code, out, memory: JSON.parse(await readFile(join(dir, 'journey.json'), 'utf8')) as Memory };
}

const SLOW = { timeout: 120_000 };

it('raises a budget that is too small to the sum the page names, and then makes the rest', SLOW, async () => {
  const r = await run();
  expect(r, r.out).toMatchObject({ code: 0 });
  expect(sent).toEqual(['budget 117', 'CONTINUE']);
  const taps = r.memory.taps.map((t) => t.tapped);
  expect(taps).toEqual([
    '(opened the page)',
    'Change budget',
    'Change budget',
    'Save (New budget, in US dollars: 117)',
    'Make the rest',
    'Yes, go ahead',
  ]);
  expect(r.memory.budget).toEqual([expect.stringMatching(/^before "Make the rest": Budget raised from \$88 to \$117/)]);
  expect(r.memory.taps.at(-1)!.price).toContain('$117, which covers that');
});

it('asks for the third story alone where the page asks which one is next (KI-1008)', SLOW, async () => {
  next = [
    { key: 'K2', title: 'The Emperor', pitch: 'He fixed every price.' },
    { key: 'K3', title: 'The Clipping Years', pitch: 'Everybody cut the coins.' },
  ];
  const r = await run();
  expect(r, r.out).toMatchObject({ code: 0 });
  // There is room for one story: the budget stays as it is.
  expect(sent).toEqual(['CONTINUE K3']);
  expect(r.memory.taps.map((t) => t.tapped)).toEqual([
    '(opened the page)',
    '“The Clipping Years”',
    'Make “The Clipping Years” next',
    'Yes, go ahead',
  ]);
  expect(r.memory.next).toEqual({ key: 'K3', title: 'The Clipping Years', started: [] });
});

it('answers a stop again in the next run where the answer did not get through', SLOW, async () => {
  refusals = 1;
  const first = await run();
  expect(first).toMatchObject({ code: 1, out: expect.stringContaining('The server could not take it') });
  expect(first.memory.stops).toMatchObject([{ code: 'first-watch', since: HELD_AT }]);
  expect(first.memory.stops[0]!.answered).toBeUndefined();

  const second = await run();
  expect(second, second.out).toMatchObject({ code: 0 });
  // The budget is raised once; the stop is one stop, answered now.
  expect(sent).toEqual(['budget 117', 'CONTINUE', 'CONTINUE']);
  expect(second.memory.stops).toMatchObject([{ code: 'first-watch', since: HELD_AT, answered: true }]);
});

it('raises the budget before "Go on" where a hold asks for a bigger one', SLOW, async () => {
  hold = TOO_SMALL;
  const r = await run();
  expect(r, r.out).toMatchObject({ code: 0 });
  expect(sent).toEqual(['budget 117', 'CONTINUE']);
  expect(r.memory.stops).toMatchObject([{ code: 'budget', chosen: hold.choices[0]!.label, answered: true }]);
});
