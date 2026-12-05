/**
 * The episode's progress view (V4) on a local run: every provider MOCK (storage in memory), EPISODES_ENABLED on, the
 * job worker and the Autopilot off, so nothing moves, nothing is paid and no key is read. It seeds an episode at each
 * of the four stages test/fixtures/episode-progress.ts builds (each on a channel of its own):
 *
 * - "started":   the stories commissioned by the Director, story 1 researching;
 * - "held":      story 1 scripted, story 2 at its research check with the episode on hold over it, story 3 researching;
 * - "frame":     every story animated (a short stand-in video each, with captions from its narration's words), the
 *                presenter's parts rendering, the runtime checked, two names to check;
 * - "gate2":     the finished video waiting for the owner (Watch and approve).
 *
 * The animated stories and the finished video get stand-in pictures and videos made with ffmpeg, and each story a
 * stand-in spend (a provider call per story, marked local), so the cost section has something to show. Then it serves
 * the API and the built dashboard and prints "READY <json>" with the four episodes' ids.
 *
 *   UI_DATABASE_URL=postgres://…/docengine_dev PORT=3104 tsx scripts/ui/episode-progress-fixture.ts
 *
 * It only adds rows (new channels, episodes and projects): it never drops or empties a database, and it refuses one
 * that is not on this machine.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NarrationTimelineEntry } from '../../packages/core/src/index.ts';
import { buildApp } from '../../apps/api/src/app.ts';
import { createContainer } from '../../apps/api/src/container.ts';
import { parseEnv } from '../../apps/api/src/env.ts';
import { createLogger } from '../../apps/api/src/logger.ts';
import { ALL_MOCK, createProviders } from '../../packages/providers/src/index.ts';
import { frameRenderingStage, gate2Stage, heldStage, startedStage, type ProgressStage } from '../../test/fixtures/episode-progress.ts';

const url = process.env.UI_DATABASE_URL;
if (!url) throw new Error('UI_DATABASE_URL is required (a database on this machine, migrated)');
const host = new URL(url).hostname;
if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error(`UI_DATABASE_URL must be a database on this machine, not ${host}`);
const env = parseEnv({
  DATABASE_URL: url,
  NODE_ENV: 'development',
  LOG_LEVEL: 'warn',
  HOST: '127.0.0.1',
  PORT: process.env.PORT ?? '3104',
  WORKER_ENABLED: 'false',
  AUTOPILOT_ENABLED: 'false',
  IDEAS_AUTOGENERATE: 'false',
  EPISODES_ENABLED: 'true',
  EPISODES_AUTOPITCH: 'false',
  QA_MODEL: 'local-checker',
  DISPLAY_FX_RATE: process.env.DISPLAY_FX_RATE ?? '1.53',
  WEB_DIST_DIR: process.env.WEB_DIST_DIR,
});
const c = createContainer(env, createLogger(env, 'episode-progress-ui'), { providers: createProviders(ALL_MOCK) });
const db = c.db;
const storage = c.providers.storage;

// ── Stand-in pictures and videos (ffmpeg) ────────────────────────────────────

const dir = mkdtempSync(join(tmpdir(), 'episode-progress-ui-'));
const FONT = ['/usr/share/fonts/opentype/inter/Inter-Bold.otf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'].find((f) => existsSync(f)) ?? null;
const text = (words: string, size: number, y: string) => (FONT ? `,drawtext=fontfile=${FONT}:text='${words.replace(/[':\\]/g, '')}':fontcolor=white:fontsize=${size}:x=(w-tw)/2:y=${y}` : '');
function ffmpeg(args: string[], out: string): Buffer {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, join(dir, out)]);
  return readFileSync(join(dir, out));
}
const picture = (name: string, colour: string, title: string) => ffmpeg(['-f', 'lavfi', '-i', `color=c=${colour}:s=640x360`, '-frames:v', '1', '-vf', `null${text(title, 34, '(h-th)/2')}`], `${name}.png`);
const video = (name: string, colour: string, title: string, line: string) =>
  ffmpeg(['-f', 'lavfi', '-i', `color=c=${colour}:s=640x360:d=8:r=24`, '-vf', `null${text(title, 36, '140')}${text(line, 22, '200')}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an'], `${name}.mp4`);

/** Stores bytes at a media asset's key and says what they are. */
async function store(assetId: string, bytes: Buffer, mimeType: string) {
  const a = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
  await storage.put(a.storageKey, bytes, { contentType: mimeType });
  await db.mediaAsset.update({ where: { id: assetId }, data: { mimeType, sizeBytes: BigInt(bytes.byteLength) } });
}

/** A story's picture (an image of its project, as its storyboard's would be). */
async function storyPicture(projectId: string, bytes: Buffer) {
  const key = `local/${projectId}/picture.png`;
  await storage.put(key, bytes, { contentType: 'image/png' });
  await db.mediaAsset.create({ data: { projectId, kind: 'IMAGE', storageKey: key, mimeType: 'image/png', sizeBytes: BigInt(bytes.byteLength), provider: 'local stand-in', isMock: true } });
}

/** The words of a story's narration, timed on its narration's clock (its captions on the page). */
async function narrationWords(projectId: string, sentences: readonly string[]) {
  const assembly = await db.voiceAssembly.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { createdAt: 'desc' } });
  if (!assembly) return;
  let at = 0;
  const timeline = sentences.map((sentence, i) => {
    const words = sentence.split(' ').map((word) => {
      const w = { word, startMs: at, endMs: at + 260 };
      at += 300;
      return w;
    });
    const entry = NarrationTimelineEntry.parse({
      scriptBlock: { id: randomUUID(), key: `B${i + 1}`, sectionKey: 'S1' },
      audioChunk: { id: randomUUID(), index: i, generationId: randomUUID(), generation: 1 },
      startMs: words[0]!.startMs,
      endMs: at,
      durationMs: at - words[0]!.startMs,
      text: sentence,
      words,
      performance: { pace: 'NORMAL', energy: 'MEDIUM', emotion: 'CURIOUS' },
      visualHints: { intent: 'DOCUMENT', priority: 'NORMAL', mustShow: [], fictional: false },
    });
    at += 400;
    return entry;
  });
  await db.voiceAssembly.update({ where: { id: assembly.id }, data: { timeline } });
  await db.voiceRun.update({ where: { id: assembly.runId }, data: { scope: { kind: 'FULL', blockKeys: timeline.map((t) => t.scriptBlock.key) } } });
}

/** A stand-in spend on a project (a provider call marked local), so the cost section has amounts to show. */
const spent = (projectId: string, usd: number) => db.providerCall.create({ data: { projectId, kind: 'AI', provider: 'local', operation: 'stand-in spend', isMock: true, status: 'SUCCEEDED', actualCostUsd: usd, costBasis: 'MOCK', completedAt: new Date() } });

// ── The four stages ──────────────────────────────────────────────────────────

const PILOT = { theme: 'Fixes that backfired', titles: ['The Hanoi rat bounty', "Diocletian's price edict", 'The Kipper- und Wipperzeit'] };
const COLOURS = ['0x1d3b53', '0x5b2a3c', '0x2f4f2a'];
const LINES = [
  ['In 1621 the princes clipped their own coins.', 'Prices rose by the week.'],
  ['In 1574 a town under siege paid in leather.', 'The money could be boiled and eaten.'],
  ['Sweden once paid in plates of copper.', 'One coin weighed nearly twenty kilos.'],
];
const renamed = async (s: ProgressStage, name: string) => {
  const e = await db.episode.findUniqueOrThrow({ where: { id: s.episodeId } });
  await db.channel.update({ where: { id: e.channelId }, data: { name } });
};

const started = await startedStage(db, PILOT);
await renamed(started, 'Say What?');

const held = await heldStage(db, { theme: 'Prices set by law', titles: ['The price of bread in Rome', 'The assignats', 'The price freeze of 1971'] });
await renamed(held, 'Money Mischief');
await spent(held.stories[0]!, 6.85);
await spent(held.stories[1]!, 2.4);
await spent(held.stories[2]!, 0.9);

const frame = await frameRenderingStage(db, { theme: 'Coins that lied', titles: ['The clipped coins', 'The leather money', 'The copper plates of Sweden'] });
await renamed(frame, 'Odd Empires');
const frameTitles = ['The clipped coins', 'The leather money', 'The copper plates of Sweden'];
for (const [i, p] of frame.stories.entries()) {
  await storyPicture(p, picture(`frame-${i}`, COLOURS[i]!, frameTitles[i]!));
  await store(frame.renders[i]!, video(`frame-${i}`, COLOURS[i]!, frameTitles[i]!, `Story ${i + 1}`), 'video/mp4');
  await narrationWords(p, LINES[i]!);
  await spent(p, [11.2, 9.75, 7.1][i]!);
}
await spent(frame.frameProjectId, 1.9);

const gate2 = await gate2Stage(db, storage, PILOT);
await renamed(gate2, 'Say What? Shorts');
for (const [i, p] of gate2.stories.entries()) {
  await storyPicture(p, picture(`gate2-${i}`, COLOURS[i]!, PILOT.titles[i]!));
  await spent(p, [11.2, 9.75, 7.1][i]!);
}
await store(gate2.gate2.cut.assetId, video('gate2-cut', '0x1d3b53', PILOT.theme, 'The finished video'), 'video/mp4');
await spent(gate2.frameProjectId, 3.4);
rmSync(dir, { recursive: true, force: true });

const app = await buildApp(c);
await app.listen({ port: env.PORT, host: env.HOST });
console.log(`READY ${JSON.stringify({ started: started.episodeId, held: held.episodeId, frame: frame.episodeId, gate2: gate2.episodeId })}`);
const stop = async () => {
  await app.close();
  await c.close();
  process.exit(0);
};
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
