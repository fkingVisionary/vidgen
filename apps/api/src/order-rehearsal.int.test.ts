import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../test/helpers.ts';
import type { AppContainer } from './container.ts';
import { renderRehearsal } from './order-rehearsal.ts';

const db = useTestDatabase();
const run = promisify(execFile);
const context = () => ({ db, providers: createProviders(ALL_MOCK) }) as AppContainer;
const fixture = async () => {
  const member = await db.studioMember.create({ data: { role: 'CLIENT', name: 'Demo', email: 'demo@example.test', passwordHash: 'unused' } });
  return db.billingOrder.create({ data: {
    memberId: member.id, kind: 'SAMPLE', targetSeconds: 30, style: 'Paper silhouettes & bold colour',
    brief: 'A short story about astronomy, 50% sky. <circle> & </text> %{localtime}',
    revisionNotes: 'Emphasise the light in the sky and soften the clouds.',
  } });
};

describe('local rehearsal', () => {
  it('renders a marked, archived mock asset with continuous motion and sound, and recovers a lost mock object', { timeout: 120_000 }, async () => {
    const order = await fixture();
    const c = context();
    const id = randomUUID();
    const signal = new AbortController().signal;
    const result = await renderRehearsal(c, order, 1, id, signal);
    const stored = await db.mediaAsset.findUniqueOrThrow({ where: { id: result.assetId }, include: { project: true } });
    expect(stored).toMatchObject({
      isMock: true, provider: 'order-rehearsal', kind: 'VIDEO_CLIP', width: 1280, height: 720, mimeType: 'video/mp4',
      durationMs: 30000, metadata: { rehearsal: true, runId: id, orderId: order.id, version: 1 },
      project: { archivedAt: expect.any(Date) },
    });
    expect(await db.animationRender.count()).toBe(0);
    expect(await db.providerCall.count()).toBe(0);
    expect(await db.job.count()).toBe(0);
    const bytes = await c.providers.storage.get(result.key);
    expect(bytes.length).toEqual(Number(result.sizeBytes));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(result.checksum);
    const dir = await mkdtemp(join(tmpdir(), 'qa-rehearsal-'));
    try {
      const path = join(dir, 'check.mp4');
      await writeFile(path, bytes);
      const { stderr } = await run('ffmpeg', [
        '-nostdin', '-hide_banner', '-threads', '1', '-i', path, '-filter_threads', '1',
        '-vf', 'scale=320:180,blackdetect=d=1,freezedetect=n=-60dB:d=6',
        '-af', 'silencedetect=n=-50dB:d=2', '-f', 'null', '-',
      ], { timeout: 30000 });
      expect(stderr).toContain('Video: h264');
      expect(stderr).toContain('Audio: aac');
      expect(stderr).not.toMatch(/black_start|freeze_start|silence_start/);
    } finally { await rm(dir, { recursive: true, force: true }); }
    expect(await renderRehearsal(c, order, 1, id, signal)).toEqual(result);
    expect(await renderRehearsal(context(), order, 1, id, signal)).toEqual(result);
    expect(await db.mediaAsset.count()).toBe(1);
    expect(await db.project.count()).toBe(1);
  });

  it('keeps episode runtime and rejects invalid or cancelled work before starting', { timeout: 60000 }, async () => {
    const order = await fixture();
    const c = context();
    const signal = new AbortController().signal;
    await expect(renderRehearsal(c, { ...order, targetSeconds: 29 }, 1, randomUUID(), signal)).rejects.toThrow(/Invalid/);
    await expect(renderRehearsal(c, { ...order, kind: 'EPISODE', targetSeconds: 7201 }, 1, randomUUID(), signal)).rejects.toThrow(/Invalid/);
    await expect(renderRehearsal(c, order, 1, randomUUID(), AbortSignal.abort())).rejects.toThrow();
    expect(await db.mediaAsset.count()).toBe(0);
    const episode = await renderRehearsal(c, { ...order, kind: 'EPISODE', targetSeconds: 47 }, 2, randomUUID(), signal);
    expect(episode.durationMs).toEqual(47000);
    expect(Number(episode.sizeBytes)).toBeLessThan(3 * 1024 * 1024);
  });
});
