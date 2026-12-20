import { randomUUID } from 'node:crypto';
import { boardScript, type StudioBoard, type StudioKit } from '@docengine/core';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import type { AppContainer } from './container.ts';
import { boardOverlay } from './order-board-rehearsal.ts';
import { inspectOrderMedia } from './order-media-qa.ts';
import { renderRehearsal } from './order-rehearsal.ts';

const db = useTestDatabase();
const kit: StudioKit = { name: 'Tide lab', audience: '', tone: '', color: '#28bb8f', look: 'paper', voice: 'warm' };
const board: StudioBoard = {
  version: 1, mode: 'director', approved: 7, research: 'Private research', title: 'The tide & sky', outro: 'Next low tide',
  style: 'coast', accent: 'auto', speed: 'natural', format: 'shorts', lettering: 'serif', captions: 'boxed',
  transition: 'dissolve', score: 'auto', mix: 50, sfx: 'off',
  host: { name: 'Lou', face: 'tan', hair: 'wave', hairColor: 'chestnut', outfit: 'jacket', glasses: true, color: '#b24f39' },
  scenes: [
    { visual: 'Private direction', narration: 'Low water', caption: 'A <wave> & sea', host: false, shot: 'wide', motion: 'still' },
    { visual: 'Birds', narration: 'Gulls gather', caption: '', host: true, shot: 'medium', motion: 'pan' },
    { visual: 'A boat', narration: 'The tide returns', caption: 'Home', host: false, shot: 'detail', motion: 'push' },
  ],
};

it('keeps the timed overlay in sync, escapes text and never burns private notes into a clip', () => {
  const film = { kit, board, version: 2, edits: [{ second: 10, note: 'Private edit' }], width: 720, height: 1280 };
  const at = (t: number) => boardOverlay(film, t * 24);
  expect(at(0)).toContain('TEST VIDEO');
  expect(at(0)).toContain('Tide lab');
  expect(at(0)).toContain('The tide &amp; sky');
  expect(at(0)).toContain('A &lt;wave&gt; &amp; sea');
  expect(at(3.5)).not.toContain('The tide');
  expect(at(10)).toContain('Gulls gather');
  expect(at(10)).toContain('REVISION AT 10s');
  expect(at(20)).not.toContain('REVISION');
  expect(at(26)).not.toContain('Next low tide');
  expect(at(26.5)).toContain('Next low tide');
  expect(at(29)).toContain(kit.color);
  expect([at(0), at(10), at(20)].join('')).not.toContain('Private');
  expect(boardOverlay({ ...film, board: { ...board, captions: 'off' } }, 240)).not.toContain('Gulls gather');
  expect(() => boardOverlay({ ...film, kit: { ...kit, color: 'url(file:///unsafe)' } }, 0)).toThrow(/colour/);
});

it.each([
  ['shorts', 'dissolve', 720, 1280], ['youtube', 'wipe', 1280, 720], ['tiktok', 'cut', 720, 1280],
] as const)('releases a bounded %s rehearsal with %s through independent media QA', { timeout: 120_000 },
  async (format, transition, width, height) => {
    const c = { db, providers: createProviders(ALL_MOCK) } as AppContainer;
    const member = await db.studioMember.create({ data: { role: 'CLIENT', name: 'Tide', email: 'tide@example.test', passwordHash: 'unused' } });
    const sample = { ...board, format, transition };
    // Verify progress remains legible across ten-second still shots, even
    // with no caption changes and a light track behind the white playhead.
    if (transition === 'cut') {
      sample.captions = 'off';
      sample.scenes = structuredClone(sample.scenes);
      for (const scene of sample.scenes) scene.motion = 'still';
    }
    const order = await db.billingOrder.create({ data: {
      memberId: member.id, kind: 'SAMPLE', targetSeconds: 30, style: 'Coast', brief: 'How the tides turn',
      creative: { kit: transition === 'cut' ? { ...kit, color: '#ffffff' } : kit, board: sample, script: boardScript(sample) },
    } });
    const id = randomUUID();
    const signal = new AbortController().signal;
    await expect(renderRehearsal(c, { ...order, kind: 'EPISODE' }, 1, id, signal)).rejects.toThrow(/Invalid/);
    const file = await renderRehearsal(c, order, 1, id, signal);
    expect(Number(file.sizeBytes)).toBeLessThan(3 * 1024 * 1024);
    expect(await db.mediaAsset.findUniqueOrThrow({ where: { id: file.assetId } })).toMatchObject({
      width, height, durationMs: 30_000, isMock: true, provider: 'order-rehearsal',
    });
    const qa = await inspectOrderMedia(c.providers.storage, { ...file, size: Number(file.sizeBytes) }, 30, signal);
    expect(qa).toMatchObject({ width, height });
    expect(Math.abs(qa.durationMs - 30_000)).toBeLessThan(60);
    expect(await renderRehearsal(c, order, 1, id, signal)).toEqual(file);
    expect(await db.mediaAsset.count()).toBe(1);
    expect(await db.providerCall.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
  });
