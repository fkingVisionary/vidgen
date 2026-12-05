/**
 * The owner's journey over HTTP, as the dashboard drives it (PILOT-DRY), against a running rehearsal server
 * (server.ts). Every request is one the web app sends (apps/web/src/api.ts); nothing is written to the database.
 *
 *   start:   health (every slot MOCK but a scripted AI), New video's readiness (the topic ideas), the channel set to L1
 *            as its page does, the readiness again (the warning gone), "Find stories" with the topic and the three
 *            named stories, then the episode's page until it is PITCHED; Start (Gate 1) with the owner's picks.
 *   watch:   the episode's page every few seconds, until it waits at Gate 2, holds for the owner, or stalls.
 *
 * Each change of what the owner sees (the status, the "now" sentence, the hold's card, the stop on the rail, a lane,
 * the cost against the cap, a Needs-you card) is one line of JSON in $REHEARSAL_DIR/journey.jsonl, with the time.
 *
 *   BASE=http://127.0.0.1:3471 REHEARSAL_DIR=… pnpm exec tsx scripts/rehearsal/journey.ts start|watch [episodeId]
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const BASE = process.env.BASE ?? 'http://127.0.0.1:3471';
const DIR = process.env.REHEARSAL_DIR ?? '.';
const LOG = resolve(DIR, 'journey.jsonl');
const CHANNEL = 'say-what';
const TOPIC = 'Money that stopped working';
const NAMED = ['Hanoi rat bounty, 1902', 'Diocletian’s price edict, 301 AD', 'Kipper- und Wipperzeit, 1620s'];
const t0 = Date.now();

async function call<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${BASE}${path}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  return { status: res.status, json };
}

function log(kind: string, data: Record<string, unknown>): void {
  const line = { at: new Date().toISOString(), t: Math.round((Date.now() - t0) / 1000), kind, ...data };
  appendFileSync(LOG, `${JSON.stringify(line)}\n`);
  console.log(JSON.stringify(line).slice(0, 1200));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the owner sees of the episode, reduced to what changes. */
function seen(e: any) {
  const j = e.journey ?? {};
  return {
    status: e.status,
    now: j.now?.sentence ?? null,
    more: j.now?.more ?? null,
    stop: j.stop ?? null,
    stops: (j.stops ?? []).map((s: any) => `${s.stop}:${s.state}${s.percent ? `:${s.percent}` : ''}`).join(' '),
    lanes: (j.lanes ?? []).map((l: any) => `${l.title ?? l.key}=${l.state ?? ''}${l.sentence ? `(${l.sentence})` : ''}`),
    hold: e.openHold ? { kind: e.openHold.kind, code: e.openHold.code, sentence: e.openHold.sentence, choices: (e.openHold.choices ?? []).map((c: any) => `${c.action}${c.aboutUsd != null ? ` ~$${c.aboutUsd}` : ''}: ${c.label}`) } : null,
    waiting: e.waiting ?? null,
    cost: e.cost ? `$${e.cost.spentUsd} of $${e.cost.capUsd} (committed ${e.cost.committedUsd ?? '-'}, expected ${e.cost.expectedTotalUsd ?? '-'})${e.cost.over ? ' OVER' : ''}` : null,
    cuts: (e.cuts ?? []).map((c: any) => `v${c.version}:${c.status}`),
  };
}

async function inboxCards(): Promise<string[]> {
  const r = await call('GET', '/api/inbox');
  return (r.json?.cards ?? []).filter((c: any) => c.production?.kind === 'EPISODE' || c.episode).map((c: any) => `${c.kind}: ${c.label ?? ''} — ${c.sentence ?? ''}${c.detail ? ` (${c.detail})` : ''}`);
}

async function start(): Promise<string> {
  writeFileSync(LOG, '');
  const health = await call('GET', '/api/health');
  const notMock = (health.json.providers ?? []).filter((p: any) => !p.mock).map((p: any) => `${p.kind}:${p.name}`);
  log('health', { mockMode: health.json.mockMode, notMock, realStages: health.json.realStages, episodes: health.json.episodes });
  const scripted = new Set(['AI:fake-ai', 'VOICE:scripted-voice', 'STORAGE:rehearsal-disk']);
  if (notMock.some((p: string) => !scripted.has(p))) throw new Error(`A provider other than the rehearsal's scripted ones is not MOCK: ${notMock.join(', ')}`);

  let r = await call('GET', `/api/channels/${CHANNEL}/episodes/readiness`);
  for (let i = 0; i < 20 && r.json?.topicIdeas?.making; i++) {
    await sleep(1500);
    r = await call('GET', `/api/channels/${CHANNEL}/episodes/readiness`);
  }
  log('readiness', { ready: r.json.ready, refusal: r.json.refusal, autonomy: r.json.autonomy, counts: r.json.counts, connection: r.json.connection, topicIdeas: r.json.topicIdeas });

  const l1 = await call('PUT', `/api/channels/${CHANNEL}/autonomy`, { level: 'L1' });
  log('autonomy', { status: l1.status, body: l1.json });
  r = await call('GET', `/api/channels/${CHANNEL}/episodes/readiness`);
  log('readiness', { ready: r.json.ready, autonomy: r.json.autonomy, three: r.json.counts?.find((c: any) => c.stories === 3) });

  const pitched = await call('POST', `/api/channels/${CHANNEL}/episodes/pitch`, { stories: 3, suggest: 6, topic: TOPIC, named: NAMED });
  log('find-stories', { status: pitched.status, body: pitched.json });
  if (pitched.status !== 201) throw new Error('Find stories was refused');
  return pitched.json.id as string;
}

/** Watches the episode's page until `until` says so, it holds, or nothing has changed for `stallMs`. */
async function watch(id: string, until: (e: any) => boolean, o: { stallMs?: number; everyMs?: number; stopOnHold?: boolean } = {}): Promise<any> {
  const stallMs = o.stallMs ?? 20 * 60_000;
  let last = '';
  let lastCards = '';
  let lastHold = '';
  let changed = Date.now();
  let away = 0;
  for (;;) {
    // A server restart (rehearsed): the page cannot be reached for a while, as the phone finds it; the watch goes on.
    const r = await call('GET', `/api/episodes/${id}`).catch((err: unknown) => ({ status: 0, json: { error: String(err) } }));
    if (r.status === 0) {
      if (!away) log('unreachable', { error: r.json.error });
      away ||= Date.now();
      await sleep(2000);
      continue;
    }
    if (away) {
      log('reachable-again', { afterMs: Date.now() - away });
      away = 0;
    }
    if (r.status !== 200) {
      log('episode-read-failed', { status: r.status, body: r.json });
      await sleep(5000);
      continue;
    }
    const s = seen(r.json);
    const key = JSON.stringify(s);
    if (key !== last) {
      log('episode', s);
      last = key;
      changed = Date.now();
    }
    const cards = await inboxCards().catch(() => JSON.parse(lastCards || '[]') as string[]);
    if (JSON.stringify(cards) !== lastCards) {
      log('needs-you', { cards });
      lastCards = JSON.stringify(cards);
    }
    if (until(r.json)) return r.json;
    if (r.json.openHold && JSON.stringify(r.json.openHold) !== lastHold) {
      lastHold = JSON.stringify(r.json.openHold);
      log('held', { hold: r.json.openHold });
      if (o.stopOnHold !== false) return r.json;
    }
    if (!r.json.openHold) lastHold = '';
    if (Date.now() - changed > stallMs) {
      log('stalled', { forMs: Date.now() - changed });
      return r.json;
    }
    await sleep(o.everyMs ?? 4000);
  }
}

async function main(): Promise<void> {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'start') {
    const id = await start();
    const e = await watch(id, (x) => x.status === 'PITCHED' && !x.openHold, { stallMs: 5 * 60_000 });
    if (e.status !== 'PITCHED' || e.openHold) return;
    log('pick', { candidates: (e.candidates ?? []).map((c: any) => `${c.key} ${c.title} named=${c.named ?? '-'} ${c.status}`), picks: e.picks, named: e.named });
    const decided = await call('POST', `/api/episodes/${id}/decision`, { decision: 'APPROVE' });
    log('start-gate1', { status: decided.status, body: decided.json });
    console.log(`EPISODE ${id}`);
    return;
  }
  if (cmd === 'watch') {
    if (!arg) throw new Error('watch needs the episode id');
    // THROUGH_HOLDS=1: a hold is logged and the watch goes on (the owner answers it from elsewhere).
    await watch(arg, (x) => x.status === 'AWAITING_APPROVAL' || x.status === 'PUBLISHED' || x.status === 'CANCELLED', { stallMs: Number(process.env.STALL_MS ?? 25 * 60_000), stopOnHold: process.env.THROUGH_HOLDS !== '1' });
    return;
  }
  throw new Error('usage: journey.ts start | watch <episodeId>');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
