import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALL_MOCK, ProviderError, createProviders, type AIProvider, type ObjectGenerationRequest, type ObjectGenerationResult } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { useTestDatabase } from '../../../../test/helpers.ts';
import { BENCH_SHOTS, runLookBench } from './look.ts';

/**
 * The look benchmark kept working: the fixed 20-second Tulip-shaped fixture
 * with MOCK images and storage and a scripted vision model (every picture
 * passes its QA; the look judge scores every scene 7), a real Remotion render
 * at 320×180 and real ffmpeg frame sampling. No paid call.
 */

const db = useTestDatabase();
const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);

class ScriptedJudge implements AIProvider {
  readonly info = { kind: 'AI' as const, name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS' as const, usdPerUnit: 1e-7 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: 5e-7 }] };
  tasks: string[] = [];
  images = 0;
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    this.tasks.push(req.task);
    this.images += req.messages[0]?.images?.length ?? 0;
    const user = req.messages.map((m) => m.content).join('\n');
    const object =
      req.task === 'animation.look-judge'
        ? { scenes: [...user.matchAll(/^- (SH\d+)/gm)].map((m) => ({ id: m[1]!, styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] })) }
        : req.task === 'animation.set-surfaces'
          ? { floorY: 0.9, surfaces: [{ label: 'a table', y: 0.7, x0: 0.3, x1: 0.7 }] }
          : { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, issues: [] };
    return { object: req.schema.parse(object), meta: { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS', quantity: 3000 }, { unit: 'OUTPUT_TOKENS', quantity: 100 }] } };
  }
}

describe('the look benchmark (MOCK images, scripted vision)', () => {
  it('renders the fixed fixture, judges it and writes frames, the contact sheet and the scores', { timeout: 600_000 }, async () => {
    const ai = new ScriptedJudge();
    const outDir = await mkdtemp(join(tmpdir(), 'bench-look-test-'));
    try {
      const r = await runLookBench({ db, providers: { ...createProviders(ALL_MOCK), ai }, outDir, width: 320, height: 180, concurrency: 2, ...(browserExecutable ? { browserExecutable } : {}) });
      expect(r.judged).toBe(true);
      expect(r.ok).toBe(true);
      expect(r.scenes.map((s) => s.id)).toEqual(BENCH_SHOTS.map((s) => s.key));
      // The florist group is cast as single people; every picture passed its QA.
      expect(r.cast.filter((c) => c.kind === 'character').map((c) => c.key)).toEqual(expect.arrayContaining(['the-florists-of-the-tavern-colleges-1', 'thijs']));
      expect(r.cast.every((c) => c.status === 'APPROVED')).toBe(true);
      expect(ai.tasks.filter((t) => t === 'animation.look-judge')).toHaveLength(2);
      const files = await readdir(outDir);
      expect(files).toEqual(expect.arrayContaining(['scores.json', 'contact-sheet.png', 'silent.mp4', 'spec.json', 'frames']));
      expect(await readdir(join(outDir, 'frames'))).toHaveLength(BENCH_SHOTS.length * 2);
      const scores = JSON.parse(await readFile(join(outDir, 'scores.json'), 'utf8')) as { scenes: unknown[]; plan: { characters: unknown[] } };
      expect(scores.scenes).toHaveLength(BENCH_SHOTS.length);
      // The legend and the "no people" shots are staged, never text cards.
      const spec = JSON.parse(await readFile(join(outDir, 'spec.json'), 'utf8')) as { scenes: { id: string; template: string; params: { pops?: { text: string }[] } }[] };
      expect(spec.scenes.find((s) => s.id === 'SH002')).toMatchObject({ template: 'stage' });
      // No words are drawn on the picture by default (the captions carry them).
      expect(spec.scenes.find((s) => s.id === 'SH002')!.params.pops ?? []).toEqual([]);
      expect(spec.scenes.find((s) => s.id === 'SH003')!.params.pops ?? []).toEqual([]);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
