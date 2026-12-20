import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { boardScript, type BoardEpisode, type StudioBoard, type StudioKit } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import type { AppContainer } from './container.ts';
import { episodePanel, episodePictureInput } from './order-episode-rehearsal.ts';
import { inspectOrderMedia } from './order-media-qa.ts';
import { renderRehearsal } from './order-rehearsal.ts';

const db = useTestDatabase();
const kit: StudioKit = { name: 'Harbour', audience: '', tone: '', look: 'paper', voice: 'warm', color: '#20aa88' };
const episode: BoardEpisode = {
  minutes: 1, structure: 'anthology', parts: [
    { title: 'Sea <waves> & tide', synopsis: 'Private opening', seconds: 13 },
    { title: 'Rock pools', synopsis: 'Private middle', seconds: 22 },
    { title: 'At the lighthouse', synopsis: 'Private ending', seconds: 25 },
  ],
};
const shot = { visual: 'Private prompt', narration: 'Private trailer', caption: '', host: false, shot: 'auto', motion: 'auto' } as const;
const board: StudioBoard = {
  version: 1, mode: 'auto', approved: 0, research: 'Private research', title: 'Tides', outro: '', lettering: 'auto',
  style: 'coast', host: null, accent: 'auto', speed: 'natural', format: 'youtube', captions: 'plain', transition: 'cut',
  score: 'auto', mix: 30, sfx: 'off', scenes: [shot, shot, shot], episode,
};

it('typesets each title as text without printing the synopsis', async () => {
  const film = { ...episode, parts: episode.parts.map(p => ({ ...p, host: null })), color: kit.color, width: 720, height: 1280, version: 1 };
  const first = await episodePanel(film, 0);
  const parts = structuredClone(film.parts);
  expect(first.equals(await episodePanel({ ...film, parts: parts.map(p => ({ ...p, style: 'noir' })) }, 0))).toBe(false);
  parts[0]!.synopsis = 'Different private synopsis';
  expect(first.equals(await episodePanel({ ...film, parts }, 0))).toBe(true);
  parts[0]!.title = '<i>Sea</i>';
  expect(first.equals(await episodePanel({ ...film, parts }, 0))).toBe(false);
  await expect(episodePanel({ ...film, color: 'url(file:///unsafe)' }, 0)).rejects.toThrow(/colour/);
});

it('projects only safe camera data and shows the chosen framing on the private still', async () => {
  const directed = structuredClone(board);
  const first = directed.episode!.parts[0]!;
  Object.assign(first, { shot: 'wide', motion: 'still', host: true, narration: 'Private script', style: 'noir' });
  directed.host = { name: 'Private host', face: 'tan', hair: 'crop', hairColor: 'ink', outfit: 'jacket', glasses: true, color: '#211342' };
  const picture = () => episodePictureInput(directed, kit.color, 1);
  expect(picture()).toMatchObject({ width: 1280, height: 720 });
  expect(picture().parts[0]).toMatchObject({ shot: 'wide', motion: 'still', style: 'noir', host: { color: '#211342' } });
  expect(JSON.stringify(picture())).not.toContain('Private');
  const wide = await episodePanel(picture(), 0);
  first.shot = 'detail';
  const detail = await episodePanel(picture(), 0);
  expect(wide.equals(detail)).toBe(false);
  first.synopsis = 'Changed synopsis';
  first.narration = 'Changed script';
  directed.host.name = 'Another name';
  expect(detail.equals(await episodePanel(picture(), 0))).toBe(true);
  first.host = false;
  expect(detail.equals(await episodePanel(picture(), 0))).toBe(false);
  first.motion = 'bad filter' as 'push';
  expect(picture).toThrow();
});

/** The last preceding frame must match its own chapter's loop. The very
 * next frame should match the start of the incoming loop, even mid-cycle. */
async function checkCuts(bytes: Uint8Array) {
  const dir = await mkdtemp(join(tmpdir(), 'episode-test-'));
  try {
    await writeFile(join(dir, 'film.mp4'), bytes);
    const frames = [0, 23, 13 * 24 - 1, 13 * 24, 15 * 24 - 1, 17 * 24, 35 * 24 - 1, 35 * 24, 39 * 24];
    const { stdout } = await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1', '-i', 'film.mp4', '-an',
      '-vf', `select='${frames.map(n => `eq(n,${n})`).join('+')}'`, '-fps_mode', 'passthrough', '-f', 'framecrc', '-',
    ], { cwd: dir, timeout: 60_000 });
    const checks = stdout.trim().split('\n').filter(row => !row.startsWith('#')).map(row => row.split(',')[5]?.trim());
    expect(checks).toHaveLength(frames.length);
    expect(new Set([checks[0], checks[3], checks[7]]).size).toBe(3);
    expect(checks[2]).toBe(checks[1]);
    // Inspect the artwork alone. Ignore the moving rehearsal marker, title
    // and progress rail. Locked camera must stay put as both moves travel.
    const { stdout: framesRaw } = await promisify(execFile)(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1', '-i', 'film.mp4', '-an',
      '-vf', 'select=eq(n\\,0)+eq(n\\,48)+eq(n\\,312)+eq(n\\,360)+eq(n\\,840)+eq(n\\,888),crop=448:252:742:224,scale=96:54',
      '-fps_mode', 'passthrough', '-pix_fmt', 'gray', '-f', 'rawvideo', '-',
    ], { cwd: dir, timeout: 60_000, encoding: 'buffer' });
    const size = 96 * 54;
    expect(framesRaw).toHaveLength(size * 6);
    function difference(index: number) {
      const offset = index * 2 * size;
      let sum = 0;
      for (let i = offset; i < offset + size; i++) sum += Math.abs(framesRaw[i]! - framesRaw[i + size]!);
      return sum / size;
    }
    expect(difference(0)).toBeGreaterThan(2);
    expect(difference(1)).toBeGreaterThan(2);
    expect(difference(2)).toBeLessThan(1);
    expect(checks[3]).toBe(checks[5]);
    expect(checks[6]).toBe(checks[4]);
    expect(checks[7]).toBe(checks[8]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it.each([['youtube', 1280, 720], ['shorts', 720, 1280]] as const)(
  'times a full %s anthology to its running order and passes independent media QA',
  { timeout: 120_000 }, async (format, width, height) => {
    const c = { db, providers: createProviders(ALL_MOCK) } as AppContainer;
    const member = await db.studioMember.create({ data: { role: 'CLIENT', name: 'Demo', email: 'episode@example.test', passwordHash: 'unused' } });
    const directed = structuredClone(board);
    directed.format = format;
    const [opening, middle, ending] = directed.episode!.parts;
    Object.assign(opening!, { shot: 'detail', motion: 'push' });
    Object.assign(middle!, { shot: 'medium', motion: 'pan', style: 'noir' });
    Object.assign(ending!, { shot: 'wide', motion: 'still' });
    const order = await db.billingOrder.create({ data: {
      memberId: member.id, kind: 'EPISODE', targetSeconds: 60, style: 'Coast', brief: 'Private brief',
      creative: { kit, board: directed, script: boardScript(directed) },
      revisionNotes: 'Private revision', sceneEdits: [{ second: 44, note: 'Private scene edit' }],
    } });
    const run = randomUUID();
    const signal = new AbortController().signal;
    await expect(renderRehearsal(c, { ...order, kind: 'SAMPLE', targetSeconds: 30 }, 1, run, signal)).rejects.toThrow(/Invalid/);
    await expect(renderRehearsal(c, { ...order, targetSeconds: 61 }, 1, run, signal)).rejects.toThrow(/Invalid/);
    expect(await db.mediaAsset.count()).toBe(0);
    const file = await renderRehearsal(c, order, 1, run, signal);
    const qa = await inspectOrderMedia(c.providers.storage, { ...file, size: Number(file.sizeBytes) }, 60, signal);
    expect(qa).toMatchObject({ width, height });
    expect(Math.abs(qa.durationMs - 60_000)).toBeLessThan(60);
    expect(await db.mediaAsset.findUniqueOrThrow({ where: { id: file.assetId } })).toMatchObject({
      width, height, durationMs: 60_000, isMock: true, provider: 'order-rehearsal',
    });
    expect(Number(file.sizeBytes)).toBeLessThan(2 * 1024 * 1024);
    if (format === 'youtube') await checkCuts(await c.providers.storage.get(file.key));
    expect(await renderRehearsal(c, order, 1, run, signal)).toEqual(file);
    expect(await db.mediaAsset.count()).toBe(1);
    expect(await db.providerCall.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });
