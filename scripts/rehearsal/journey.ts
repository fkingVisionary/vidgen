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
  const p = e.progress ?? {};
  return {
    status: e.status,
    // What the phone's page shows first (EpisodePage's Following reads the progress model): the now sentence, what
    // needs the owner, and each story's step and what it is doing.
    page: p.now ? `${p.now.sentence}${p.now.more ? ` · ${p.now.more}` : ''}` : null,
    pageNeeds: (p.needsYou ?? []).map((n: any) => `${n.title}: ${n.detail ?? ''}`),
    pageStories: (p.stories ?? []).map((x: any) => `${x.n} ${x.step}: ${x.doing} (${x.state})`),
    pageFrame: p.frame ? `${p.frame.doing ?? p.frame.state ?? ''}` : null,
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

/**
 * The ideas' era spread as the owner reads the dropdown: each label's years (a year, a decade "2010s", a century "17th
 * century", BC/AD), modern from 1976 on (ERA-1's 50 years); a label with no year is "unlabelled". A rough reading for
 * the report; the app's own check is eraSpread (modules/judge).
 */
function spreadOf(topics: string[], eras: Record<string, string>) {
  const yearOf = (label: string): number | null => {
    const l = label.toLowerCase();
    const c = /(\d{1,2})(?:st|nd|rd|th) century(\s*bc)?/.exec(l);
    if (c) return (Number(c[1]) - 1) * 100 + 50 * (c[2] ? -1 : 1);
    const y = /(\d{1,4})s?\s*(bc|bce)?/.exec(l);
    if (y) return Number(y[1]) * (y[2] ? -1 : 1);
    if (/present|today|now/.test(l)) return 2026;
    return null;
  };
  let modern = 0;
  let historic = 0;
  const unlabelled: string[] = [];
  for (const t of topics) {
    const e = eras[t];
    const y = e ? yearOf(e) : null;
    if (y === null) unlabelled.push(t);
    else if (y >= 1976) modern++;
    else historic++;
  }
  return { topics: topics.length, labelled: topics.length - unlabelled.length, modern, historic, unlabelled };
}

/** The "Why?" row after a decision (LEARN-0): the owner taps chips, as WhyRow sends them. */
async function why(ref: { id: string; ask: boolean; kind: string } | null | undefined, tags: string[], reason?: string): Promise<void> {
  log('why-row', { ref });
  if (!ref) return;
  const r = await call('PATCH', `/api/decisions/${ref.id}/reason`, { tags, ...(reason ? { reason } : {}) });
  log('why-answered', { status: r.status, body: r.json });
}

async function decisions(episodeId: string): Promise<void> {
  const r = await call('GET', `/api/decisions?episodeId=${episodeId}`);
  const all = await call('GET', '/api/decisions');
  const rows = (r.json?.decisions ?? r.json?.items ?? r.json ?? []) as any[];
  log('decisions', { status: r.status, filtered: Array.isArray(rows) ? rows.length : null, body: Array.isArray(rows) ? rows.map((d: any) => ({ id: d.id, kind: d.kind, stage: d.stage, episodeId: d.episodeId, agreement: d.agreement, reasonTags: d.reasonTags, reasonText: d.reasonText ?? d.reason, reasonAsked: d.reasonAsked, sourceKey: d.sourceKey, mock: d.mock })) : r.json, allStatus: all.status, allCount: Array.isArray(all.json?.decisions ?? all.json?.items ?? all.json) ? (all.json?.decisions ?? all.json?.items ?? all.json).length : all.json });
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

  // "Fresh ideas" (ERA-1): the sheet's button makes a new set now; each topic shows its era beside it.
  const fresh = await call('POST', `/api/channels/${CHANNEL}/topic-ideas`, {});
  log('fresh-ideas', { status: fresh.status, body: fresh.json, spread: spreadOf(fresh.json?.topics ?? [], fresh.json?.eras ?? {}) });
  r = await call('GET', `/api/channels/${CHANNEL}/episodes/readiness`);
  log('readiness-ideas', { topicIdeas: r.json.topicIdeas, spread: spreadOf(r.json.topicIdeas?.topics ?? [], r.json.topicIdeas?.eras ?? {}) });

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
    log('pick', { candidates: (e.candidates ?? []).map((c: any) => `${c.candidateKey} ${c.title} named=${c.named ?? '-'} ${c.status}`), picks: e.picks, named: e.named });
    const decided = await call('POST', `/api/episodes/${id}/decision`, { decision: 'APPROVE' });
    log('start-gate1', { status: decided.status, body: decided.json });
    // The Gate 1 "Why?" row, answered once (LEARN-0), then the record as GET /api/decisions shows it.
    await why(decided.json?.ownerDecision, ['makes-me-curious', 'fresh-story']);
    await decisions(id);
    console.log(`EPISODE ${id}`);
    return;
  }
  if (cmd === 'watch') {
    if (!arg) throw new Error('watch needs the episode id');
    // THROUGH_HOLDS=1: a hold is logged and the watch goes on (the owner answers it from elsewhere).
    await watch(arg, (x) => x.status === 'AWAITING_APPROVAL' || x.status === 'PUBLISHED' || x.status === 'CANCELLED', { stallMs: Number(process.env.STALL_MS ?? 25 * 60_000), stopOnHold: process.env.THROUGH_HOLDS !== '1' });
    return;
  }
  if (cmd === 'decisions') {
    if (!arg) throw new Error('decisions needs the episode id');
    await decisions(arg);
    return;
  }
  throw new Error('usage: journey.ts start | watch <episodeId> | decisions <episodeId>');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
