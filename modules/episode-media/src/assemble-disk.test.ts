import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { NonRetryableError, isRetryable, type StageContext } from '@docengine/pipeline';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEFTOVER_AFTER_MS, createEpisodeAssembleStage, freeDiskBytes, notEnoughDisk, removeLeftovers, type AssembleStep, type EpisodeAssembleDeps } from './assemble.ts';
import { assemblyDiskNeed, masterFor } from './master.ts';

/**
 * The assembly's work directory, step by step (KI-932) and its runs' deadlines (KI-933), with no ffmpeg and no
 * database: every run of the render package is replaced by one that fails when a file it reads is gone, and writes
 * the file it makes. What is in the directory is looked at after each step and when each run starts.
 */

const world = vi.hoisted(() => ({
  /** The work directory of the attempt under test. */
  dir: '',
  /** What the cut burns (null: nothing), and the resolution its guide asks for. */
  burn: null as { key: string; look: unknown; skipRoles: string[] } | null,
  resolution: '2160p' as '1080p' | '2160p',
  /** Segment names whose picture the normaliser re-encodes first. */
  reencodes: [] as string[],
  /** The frames each segment's picture turns out to have (30 a second). */
  frames: 60,
  /** The run that fails (by its name here), and the one that never ends until its signal says so. */
  fails: null as string | null,
  hangs: null as string | null,
  /** Resolved when the hanging run has started. */
  hung: null as (() => void) | null,
  /** The files in the work directory when each run started, by the run's name. */
  seen: {} as Record<string, string[]>,
  signals: [] as AbortSignal[],
}));

/** Every file under the work directory, sorted, as paths from it. */
async function filesIn(dir: string): Promise<string[]> {
  if (!existsSync(dir)) return [];
  const all = await readdir(dir, { recursive: true, withFileTypes: true });
  return all.filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name))).sort();
}

/** One replaced run: it notes what the directory holds, fails if a file it reads is gone, then writes what it makes. */
async function ran(name: string, reads: string[], writes: string[], signal?: AbortSignal): Promise<void> {
  world.seen[name] = await filesIn(world.dir);
  if (signal) world.signals.push(signal);
  for (const file of reads) if (!existsSync(file)) throw new Error(`${name} reads ${relative(world.dir, file)}, which was removed`);
  if (world.fails === name) throw new Error(`${name} failed (test)`);
  if (world.hangs === name) {
    await new Promise<void>((_, rej) => {
      signal!.addEventListener('abort', () => rej(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
      world.hung?.();
    });
  }
  for (const file of writes) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, name);
  }
}

vi.mock('@docengine/render', async (original) => {
  const real = await original<typeof import('@docengine/render')>();
  const piece = (dir: string, name: string) => {
    const sec = world.frames / 30;
    return { ts: join(dir, `${name}.ts`), wav: join(dir, `${name}.wav`), frames: world.frames, samples: sec * 48_000, durationMs: sec * 1000, video: 'copy', reasons: [], audioSec: sec, soundOffsetSec: null, probe: { hasAudio: true, audioDurationSec: sec } };
  };
  return {
    ...real,
    normaliseSegment: async (input: string, dir: string, o: { name: string; signal?: AbortSignal }) => {
      const out = piece(dir, o.name);
      await ran(`normalise ${o.name}`, [input], [...(world.reencodes.includes(o.name) ? [join(dir, `${o.name}.reencoded.mp4`)] : []), out.ts, out.wav], o.signal);
      return out;
    },
    concatFiles: async (entries: { path: string }[], list: string, out: string, signal?: AbortSignal) => {
      await ran(`join ${relative(world.dir, out)}`, entries.map((e) => e.path), [list, out], signal);
      return { out, warnings: [] };
    },
    masterLoudness: async (input: string, out: string, o: { signal?: AbortSignal }) => {
      await ran('loudness', [input], [out], o.signal);
      const loudness = { integratedLufs: -14, truePeakDb: -1.4, lra: 5 };
      return { out, loudness, input: loudness, gainDb: 0, ceilingDb: -1, passes: 1, ok: true, problems: [] };
    },
    burnCaptions: async (a: { input: string; out: string; ass: string; signal?: AbortSignal }) => {
      await ran('burn', [a.input], [a.ass, a.out], a.signal);
      return { events: 1, ms: 1 };
    },
    scalePicture: async (a: { input: string; out: string; signal?: AbortSignal }) => {
      await ran('upscale', [a.input], [a.out], a.signal);
      return { ms: 1 };
    },
    shrinkPicture: async (a: { input: string; out: string; signal?: AbortSignal }) => {
      await ran('shrink', [a.input], [a.out], a.signal);
      return { ms: 1 };
    },
    muxMaster: async (video: string, audio: string, out: string, signal?: AbortSignal) => {
      await ran(`mux ${relative(world.dir, out)}`, [video, audio], [out], signal);
      return out;
    },
    probeVideo: async (file: string, expected?: { width: number; height: number; durationMs: number }, signal?: AbortSignal) => {
      await ran(`probe ${relative(world.dir, file)}`, [file], [], signal);
      return { width: expected?.width ?? 1920, height: expected?.height ?? 1080, durationSec: (expected?.durationMs ?? 2_000) / 1000, hasAudio: true, audioDurationSec: 2, check: { ok: true, problems: [] } };
    },
    countFrames: async (file: string, signal?: AbortSignal) => {
      await ran(`count ${relative(world.dir, file)}`, [file], [], signal);
      return 60;
    },
  };
});

// What the frame project's guide says, without a database behind it.
vi.mock('./caption-burn.ts', async (original) => ({ ...(await original<typeof import('./caption-burn.ts')>()), captionBurnOf: async () => world.burn }));
vi.mock('./master.ts', async (original) => ({ ...(await original<typeof import('./master.ts')>()), masterResolutionFor: async () => world.resolution }));
// A forced re-encode runs ffmpeg through this module's own helper: its last argument is what it writes.
vi.mock('./tools.ts', async (original) => ({
  ...(await original<typeof import('./tools.ts')>()),
  runFfmpeg: async (args: readonly string[], signal?: AbortSignal) => {
    const out = args.at(-1)!;
    const input = args[args.indexOf('-i') + 1]!;
    await ran(`ffmpeg ${relative(world.dir, out)}`, existsSync(input) || input.startsWith('/') ? [input] : [], [out], signal);
    return { stdout: '', stderr: '' };
  },
}));

const GB = 1e9;
const MIN = 60_000;

interface Options {
  /** What each segment's asset records (default: 10 MB and 2 s each). */
  sizeBytes?: number | null;
  durationMs?: number | null;
  reencode?: string[];
  deps?: EpisodeAssembleDeps;
  /** Which attempt of the job this is, of how many (default: the first and only). */
  attempt?: number;
  maxAttempts?: number;
  /** The episode's other cuts, as the database lists them. */
  otherCuts?: string[];
}

/** The directories this file made directly in the temporary directory: each goes after the test, with all in it. */
const roots: string[] = [];
/**
 * A directory for a test, one level down in a directory of its own (review: the tests' roots were made directly in
 * the shared temporary directory, so the name that walks up from one, which a test passes as '..', was the temporary
 * directory itself, with everything any program keeps there). What walks up from this one is still this file's own.
 */
async function testDir(name: string): Promise<string> {
  const own = await mkdtemp(join(tmpdir(), `${name}-`));
  roots.push(own);
  const dir = join(own, 'work');
  await mkdir(dir);
  return dir;
}

/** One cut of two connective segments, ready to assemble, and the job's context. */
async function cutToAssemble(o: Options = {}) {
  const root = await testDir('assemble-disk');
  const ids = { episode: randomUUID(), cut: randomUUID(), frame: randomUUID(), job: randomUUID() };
  const attempt = o.attempt ?? 1;
  world.dir = join(root, ids.cut, ids.job, `a${attempt}`);
  const segments = (['COLD_OPEN', 'INTRO'] as const).map((key) => ({ key, role: key, assetId: randomUUID(), inputHash: `hash-${key}` }));
  const cut = {
    id: ids.cut,
    episodeId: ids.episode,
    version: 1,
    status: 'ASSEMBLING',
    assembleJobId: ids.job,
    orderVersion: 1,
    manifestHash: 'manifest-hash',
    manifest: { assemblerVersion: 'episode-assemble.1', segments, ...(o.reencode ? { reencode: o.reencode } : {}) },
    episode: { id: ids.episode, frameProjectId: ids.frame, settings: {} },
  };
  const fetched: string[] = [];
  const uploaded: string[] = [];
  const cutWrites: Record<string, unknown>[] = [];
  const assets: Record<string, unknown>[] = [];
  const lines: string[] = [];
  const logged: Record<string, unknown>[] = [];
  const steps: Partial<Record<AssembleStep, string[]>> = {};
  const sizeBytes = o.sizeBytes === undefined ? 10e6 : o.sizeBytes;
  const durationMs = o.durationMs === undefined ? 2_000 : o.durationMs;
  const db = {
    episodeCut: {
      findUnique: async () => cut,
      // Asked twice: for a cut that lends its master (none here), and for the episode's cuts (their leftovers).
      findMany: async (a: { where: { manifestHash?: string } }) => (a.where.manifestHash ? [] : [ids.cut, ...(o.otherCuts ?? [])].map((id) => ({ id }))),
      updateMany: async (a: { data: Record<string, unknown> }) => (cutWrites.push(a.data), { count: 1 }),
    },
    episodeSegment: { findMany: async () => segments.map((s) => ({ segmentKey: s.key, narrationOffsetMs: 0, storyProjectId: null })) },
    mediaAsset: {
      findMany: async () => segments.map((s) => ({ id: s.assetId, storageKey: `segments/${s.key}.mp4`, projectId: ids.frame, sizeBytes: sizeBytes === null ? null : BigInt(sizeBytes), durationMs })),
      findUnique: async (a: { where: { id: string } }) => {
        const s = segments.find((x) => x.assetId === a.where.id)!;
        return { metadata: { episodeId: ids.episode, orderVersion: 1, segmentKey: s.key, role: s.role, inputHash: s.inputHash, narrationOffsetMs: 0, words: [{ text: 'Some', startMs: 0, endMs: 300 }, { text: 'words.', startMs: 300, endMs: 700 }] } };
      },
      create: async (a: { data: Record<string, unknown> }) => void assets.push(a.data),
    },
    job: { findUnique: async () => ({ status: 'RUNNING', attempts: attempt }) },
    $transaction: async <T>(run: (tx: unknown) => Promise<T>) => run(db),
  };
  const storage = {
    info: { name: 'test', mock: true },
    getToFile: async (key: string, path: string) => {
      fetched.push(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'a segment');
      return { key, size: 9 };
    },
    putFile: async (key: string, file: string) => {
      if (!existsSync(file)) throw new Error(`The upload reads ${relative(world.dir, file)}, which was removed`);
      uploaded.push(key.split('/').at(-1)!);
    },
    delete: async () => undefined,
  };
  const stop = new AbortController();
  const ctx = {
    job: { id: ids.job, attempts: attempt, maxAttempts: o.maxAttempts ?? 1, languageVersionId: null, input: { episodeId: ids.episode, cutId: ids.cut } },
    project: { id: ids.frame },
    db,
    providers: { storage },
    logger: { warn: (data: Record<string, unknown>, message: string) => void logged.push({ ...data, message }) },
    signal: stop.signal,
    progress: async (message: string) => void lines.push(message),
    usedMockProvider: () => false,
  } as unknown as StageContext;
  const stage = createEpisodeAssembleStage({
    workDir: root,
    onStep: async (step) => void (steps[step] = await filesIn(world.dir)),
    freeBytes: async () => 500 * GB,
    ...o.deps,
  });
  return { root, ids, ctx, stage, stop, steps, fetched, uploaded, cutWrites, assets, lines, logged, run: () => stage.run(ctx) as Promise<Record<string, unknown>> };
}

const made = (o: Options = {}) => cutToAssemble(o);

beforeEach(() => {
  Object.assign(world, { burn: null, resolution: '2160p', reencodes: [], frames: 60, fails: null, hangs: null, hung: null, seen: {}, signals: [] });
});
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const BURN = { key: 'burn-key', look: {}, skipRoles: [] };
const SOURCES = ['src/00-COLD_OPEN.mp4', 'src/01-INTRO.mp4'];
const PIECES = ['norm/00-COLD_OPEN.ts', 'norm/00-COLD_OPEN.wav', 'norm/01-INTRO.ts', 'norm/01-INTRO.wav'];
const LISTS = ['audio.txt', 'video.txt'];

describe("an assembly's work files go as soon as nothing reads them (KI-932)", () => {
  it('a 2160p master with burned captions: each step leaves only what a later step reads, and no run misses a file', async () => {
    world.burn = BURN;
    world.reencodes = ['01-INTRO'];
    const c = await made();
    const result = await c.run();
    expect(result).toMatchObject({ written: true, watch: true });

    expect(c.steps.fetched).toEqual(SOURCES);
    // The fetched files and the re-encoded picture are gone once each segment is brought to the target.
    expect(c.steps.normalised).toEqual(PIECES);
    expect(c.steps.joined).toEqual(['audio.txt', 'audio.wav', 'video.ts', 'video.txt']);
    expect(c.steps.mastered).toEqual(['audio.txt', 'master.m4a', 'video.ts', 'video.txt']);
    // After the muxes: the master, its copy to watch, and small text files.
    expect(c.steps.muxed).toEqual(['audio.txt', 'captions.ass', 'master.mp4', 'video.txt', 'watch.mp4']);
    expect(c.steps.captioned).toEqual(['audio.txt', 'captions.ass', 'captions.srt', 'captions.vtt', 'master.mp4', 'video.txt', 'watch.mp4']);
    expect(c.steps.uploaded).toEqual(c.steps.captioned);
    expect(c.uploaded).toEqual(['master.mp4', 'captions.srt', 'captions.vtt', 'watch.mp4']);
    // The fetched files' directory itself stays to the end (the attempt's own, as the steps are told).
    expect(c.fetched).toHaveLength(2);

    // Between the steps: what the directory held when each run started.
    expect(world.seen['normalise 01-INTRO']).toEqual(['norm/00-COLD_OPEN.ts', 'norm/00-COLD_OPEN.wav', 'src/01-INTRO.mp4']);
    expect(world.seen['join audio.wav']).toEqual(['norm/00-COLD_OPEN.wav', 'norm/01-INTRO.wav', 'video.ts', 'video.txt']);
    expect(world.seen.loudness).toEqual(['audio.txt', 'audio.wav', 'video.ts', 'video.txt']);
    expect(world.seen.burn).toEqual(['audio.txt', 'master.m4a', 'video.ts', 'video.txt']);
    expect(world.seen['mux master.mp4']).toEqual(['audio.txt', 'burned.ts', 'captions.ass', 'master.m4a', 'video.txt']);
    expect(world.seen.shrink).toEqual(['audio.txt', 'burned.ts', 'captions.ass', 'master.m4a', 'master.mp4', 'video.txt']);
    // The master's picture is gone before the copy to watch is muxed.
    expect(world.seen['mux watch.mp4']).toEqual(['audio.txt', 'captions.ass', 'master.m4a', 'master.mp4', 'video.txt', 'watch.ts']);

    // The whole directory goes at the end, as before.
    expect(existsSync(join(c.root, c.ids.cut))).toBe(false);
    expect(c.cutWrites.at(-1)).toMatchObject({ status: 'READY' });
    expect(c.assets).toHaveLength(4);
  });

  it('a master at the segments\' size with nothing burned: the joined picture is the master\'s, kept until the mux', async () => {
    world.resolution = '1080p';
    const c = await made();
    expect(await c.run()).toMatchObject({ written: true, watch: false });
    expect(c.steps.mastered).toEqual(['audio.txt', 'master.m4a', 'video.ts', 'video.txt']);
    expect(world.seen['mux master.mp4']).toEqual(['audio.txt', 'master.m4a', 'video.ts', 'video.txt']);
    expect(c.steps.muxed).toEqual(['audio.txt', 'master.mp4', 'video.txt']);
    expect(c.uploaded).toEqual(['master.mp4', 'captions.srt', 'captions.vtt']);
    expect(world.seen.shrink).toBeUndefined();
  });

  it('a 2160p master with nothing burned: the upscaled picture replaces the joined one', async () => {
    const c = await made();
    expect(await c.run()).toMatchObject({ written: true, watch: true });
    expect(world.seen.upscale).toEqual(['audio.txt', 'master.m4a', 'video.ts', 'video.txt']);
    expect(world.seen['mux master.mp4']).toEqual(['audio.txt', 'master.m4a', 'scaled.ts', 'video.txt']);
    expect(c.steps.muxed).toEqual(['audio.txt', 'master.mp4', 'video.txt', 'watch.mp4']);
  });

  it('a copy to watch that cannot be made leaves the master whole, and its picture is still removed', async () => {
    world.burn = BURN;
    for (const failing of ['shrink', 'mux watch.mp4']) {
      world.fails = failing;
      const c = await made();
      expect(await c.run(), failing).toMatchObject({ written: true, watch: false });
      expect(c.steps.muxed, failing).toEqual(['audio.txt', 'captions.ass', 'master.mp4', 'video.txt']);
      expect(c.uploaded).toEqual(['master.mp4', 'captions.srt', 'captions.vtt']);
      expect(c.lines.some((l) => l.includes(`no copy to watch was made (${failing} failed (test))`))).toBe(true);
    }
  });

  it('a segment the cut re-encodes: its fetched file and its re-encoded picture go once its pieces are made', async () => {
    world.resolution = '1080p';
    const c = await made({ reencode: ['INTRO'] });
    expect(await c.run()).toMatchObject({ written: true, reencoded: ['INTRO'] });
    // The re-encode read the fetched file; the piece was cut from its result, the sound from the fetched file.
    expect(world.seen['ffmpeg norm/01-INTRO.ts']).toEqual(['norm/00-COLD_OPEN.ts', 'norm/00-COLD_OPEN.wav', 'norm/01-INTRO.reencoded.mp4', 'src/01-INTRO.mp4']);
    expect(world.seen['ffmpeg norm/01-INTRO.wav']).toContain('src/01-INTRO.mp4');
    expect(c.steps.normalised).toEqual(PIECES);
  });

  it('a step that fails leaves nothing behind either: the whole directory still goes', async () => {
    world.fails = 'loudness';
    const c = await made();
    await expect(c.run()).rejects.toThrow('loudness failed (test)');
    expect(existsSync(join(c.root, c.ids.cut))).toBe(false);
    expect(c.uploaded).toEqual([]);
  });
});

describe('an assembly the disk cannot hold is refused before anything is fetched (KI-932)', () => {
  // A 32-minute episode of 1.5 GB of segments, mastered at 2160p.
  const episode = { sizeBytes: 0.75 * GB, durationMs: 16 * MIN };
  const need = assemblyDiskNeed({ sourceBytes: [0.75 * GB, 0.75 * GB], durationMs: 32 * MIN, master: masterFor({ width: 1920, height: 1080 } as never, '2160p', 32 * MIN) });

  it('is refused in plain words, with nothing fetched and nothing left on the disk, and the job tries again (review)', async () => {
    const asked: string[] = [];
    const c = await made({ ...episode, maxAttempts: 3, deps: { freeBytes: async (dir) => (asked.push(dir), 1 * GB) } });
    const err = await c.run().then(() => null, (e: unknown) => e);
    expect((err as Error).message).toBe('The server does not have enough free disk space to put this episode together: 1.0 GB free, about 9.5 GB needed.');
    expect((err as Error).message).toBe(notEnoughDisk(1 * GB, need));
    // The work directory's own disk was asked about, before any segment was fetched.
    expect(asked).toEqual([world.dir]);
    expect(c.fetched).toEqual([]);
    expect(world.seen).toEqual({});
    expect(existsSync(join(c.root, c.ids.cut))).toBe(false);
    // A disk can be short for a moment: the refusal is one the job retries, and the cut is not failed while it will.
    expect(err).not.toBeInstanceOf(NonRetryableError);
    expect(isRetryable(err)).toBe(true);
    expect(c.cutWrites).toEqual([]);
  });

  it('fails the cut only at the last try that finds the disk short, and a shortage that has passed assembles (review)', async () => {
    // The second of three tries: still short, still to be tried again.
    const second = await made({ ...episode, attempt: 2, maxAttempts: 3, deps: { freeBytes: async () => 1 * GB } });
    await expect(second.run()).rejects.toThrow(/not have enough free disk space/);
    expect(second.cutWrites).toEqual([]);
    // The last: the tries end (no endless loop), and the cut is failed with the same plain words as its job's error.
    const last = await made({ ...episode, attempt: 3, maxAttempts: 3, deps: { freeBytes: async () => 1 * GB } });
    await expect(last.run()).rejects.toThrow(notEnoughDisk(1 * GB, need));
    expect(last.cutWrites).toEqual([expect.objectContaining({ status: 'FAILED' })]);
    expect(last.lines.at(-1)).toBe('The assembly failed for good: its cut is FAILED');
    expect(last.fetched).toEqual([]);
    // A later try that finds room goes ahead as if nothing had happened.
    const passed = await made({ ...episode, attempt: 2, maxAttempts: 3, deps: { freeBytes: async () => need } });
    expect(await passed.run()).toMatchObject({ written: true });
    expect(passed.cutWrites.at(-1)).toMatchObject({ status: 'READY' });
  });

  it('goes ahead with just enough, and when the file system does not say what is free', async () => {
    for (const free of [need, null]) {
      const c = await made({ ...episode, deps: { freeBytes: async () => free } });
      expect(await c.run(), String(free)).toMatchObject({ written: true });
      expect(c.fetched).toHaveLength(2);
    }
    const short = await made({ ...episode, deps: { freeBytes: async () => need - 1 } });
    await expect(short.run()).rejects.toThrow(/not have enough free disk/);
  });

  it('a file system that reports no size at all is "not known", not "full" (review)', async () => {
    const fs = (blocks: number, bavail: number, bsize: number) => async () => ({ blocks, bavail, bsize });
    expect(await freeDiskBytes('/anywhere', fs(1000, 250, 4096))).toBe(250 * 4096);
    // A real disk with nothing free is full, and says so.
    expect(await freeDiskBytes('/anywhere', fs(1000, 0, 4096))).toBe(0);
    // No blocks at all: the mount does not say. Nothing is refused on it.
    expect(await freeDiskBytes('/anywhere', fs(0, 0, 4096))).toBeNull();
    expect(await freeDiskBytes('/anywhere', fs(0, 0, 0))).toBeNull();
    expect(await freeDiskBytes('/anywhere', async () => Promise.reject(new Error('no such file')))).toBeNull();
    const unmeasured = await made({ ...episode, deps: { freeBytes: (dir) => freeDiskBytes(dir, fs(0, 0, 4096)) } });
    expect(await unmeasured.run()).toMatchObject({ written: true });
  });

  it('asks the real disk by default, and segments that record no size or length refuse nothing', async () => {
    // No freeBytes given: statfs on the work directory (this machine has room for two 10 MB segments).
    const real = await made({ deps: { freeBytes: undefined } as never });
    expect(await real.run()).toMatchObject({ written: true });
    const unknown = await made({ sizeBytes: null, durationMs: null, deps: { freeBytes: async () => 1 } });
    expect(await unknown.run()).toMatchObject({ written: true });
  });
});

describe('what dead attempts left in the work directory is removed before the disk is measured (KI-932, review)', () => {
  const episode = { sizeBytes: 0.75 * GB, durationMs: 16 * MIN };
  const need = assemblyDiskNeed({ sourceBytes: [0.75 * GB, 0.75 * GB], durationMs: 32 * MIN, master: masterFor({ width: 1920, height: 1080 } as never, '2160p', 32 * MIN) });

  /** A work directory an attempt left, with a file in it, last touched so long ago. */
  async function left(dir: string, agoMs: number): Promise<string> {
    await mkdir(join(dir, 'norm'), { recursive: true });
    await writeFile(join(dir, 'video.ts'), 'a joined picture');
    await writeFile(join(dir, 'norm', '00-COLD_OPEN.ts'), 'a piece');
    const at = new Date(Date.now() - agoMs);
    for (const path of [join(dir, 'norm', '00-COLD_OPEN.ts'), join(dir, 'norm'), join(dir, 'video.ts'), dir]) await utimes(path, at, at);
    return dir;
  }

  it('the second try of a job whose first died finds its directory gone, and the room it took', async () => {
    const otherCut = randomUUID();
    const c = await made({ ...episode, attempt: 2, maxAttempts: 3, otherCuts: [otherCut], deps: { freeBytes: async () => (existsSync(dead) || existsSync(older) ? 1 * GB : need) } });
    // The first try's directory (its worker died 20 minutes ago), and one of an earlier cut of the episode.
    const dead = await left(join(c.root, c.ids.cut, c.ids.job, 'a1'), 20 * MIN);
    const older = await left(join(c.root, otherCut, randomUUID(), 'a3'), 3 * 60 * MIN);
    expect(await c.run()).toMatchObject({ written: true });
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(older)).toBe(false);
    expect(c.lines).toContain('Cut v1: 2 work directories left by earlier attempts removed');
    // Nothing is left of either cut, as after any assembly.
    expect(existsSync(join(c.root, c.ids.cut))).toBe(false);
    expect(existsSync(join(c.root, otherCut))).toBe(false);
  });

  it('a directory still in use is never taken for a leftover, nor is anything that is not this episode\'s own', async () => {
    const otherJob = randomUUID();
    const foreignCut = randomUUID();
    const c = await made({ ...episode, attempt: 2, maxAttempts: 3 });
    // Another attempt that is still running: it marked its directory a minute ago, or is writing a file right now.
    const marked = await left(join(c.root, c.ids.cut, otherJob, 'a1'), 3 * 60 * MIN);
    await utimes(marked, new Date(Date.now() - MIN), new Date(Date.now() - MIN));
    const writing = await left(join(c.root, c.ids.cut, otherJob, 'a2'), 3 * 60 * MIN);
    await writeFile(join(writing, 'burned.ts'), 'still growing');
    await utimes(writing, new Date(Date.now() - 3 * 60 * MIN), new Date(Date.now() - 3 * 60 * MIN));
    // One that went quiet just short of the limit.
    const recent = await left(join(c.root, c.ids.cut, otherJob, 'a3'), LEFTOVER_AFTER_MS - MIN);
    // A cut of another episode, a directory by a name this module does not give, and a link out of the work directory.
    const foreign = await left(join(c.root, foreignCut, randomUUID(), 'a1'), 3 * 60 * MIN);
    const named = await left(join(c.root, c.ids.cut, c.ids.job, 'notes'), 3 * 60 * MIN);
    const outside = await testDir('assemble-outside');
    await left(join(outside, 'a9'), 3 * 60 * MIN);
    await symlink(join(outside, 'a9'), join(c.root, c.ids.cut, c.ids.job, 'a9'));
    await symlink(outside, join(c.root, c.ids.cut, 'linked-job'));

    expect(await c.run()).toMatchObject({ written: true });
    for (const kept of [marked, writing, recent, foreign, named, join(outside, 'a9', 'video.ts')]) expect(existsSync(kept), kept).toBe(true);
    expect(c.lines.some((l) => l.includes('left by earlier attempts'))).toBe(false);
    // This attempt's own directory went as it always does; the cut's stays, since others still work in it.
    expect(existsSync(world.dir)).toBe(false);
    expect(existsSync(join(c.root, c.ids.cut))).toBe(true);
  });

  it('removes only directories under the work directory, by the names it is given', async () => {
    // The work directory and one beside it, both in a directory of this test's own: '..' from the first is that one.
    const base = await testDir('assemble-leftovers');
    const root = join(base, 'root');
    const outside = join(base, 'outside');
    await mkdir(root);
    await mkdir(outside);
    expect(dirname(root)).not.toBe(tmpdir());
    const cut = randomUUID();
    const job = randomUUID();
    const current = join(root, cut, job, 'a2');
    await mkdir(current, { recursive: true });
    const old = await left(join(root, cut, job, 'a1'), 20 * MIN);
    const elsewhere = await left(join(outside, cut, job, 'a1'), 20 * MIN);
    // Names that would walk out of the work directory, or that are no id at all, are not followed.
    expect(await removeLeftovers({ workDir: root, cutIds: ['..', '.', '', `../outside/${cut}`, '/etc'], current })).toEqual([]);
    expect(existsSync(elsewhere)).toBe(true);
    expect(existsSync(old)).toBe(true);
    // The current attempt's own directory stays however old it looks.
    await utimes(current, new Date(Date.now() - 60 * MIN), new Date(Date.now() - 60 * MIN));
    expect(await removeLeftovers({ workDir: root, cutIds: [cut, cut], current })).toEqual([old]);
    expect(existsSync(current)).toBe(true);
    expect(existsSync(elsewhere)).toBe(true);
    // A work directory that is not there: nothing to do, and nothing fails.
    expect(await removeLeftovers({ workDir: join(root, 'missing'), cutIds: [cut], current })).toEqual([]);
  });

  it('an earlier try of this same job is a leftover however fresh it looks, and the job goes on with the room it took (review)', async () => {
    const otherJob = randomUUID();
    const c = await made({ ...episode, attempt: 3, maxAttempts: 4, deps: { freeBytes: async () => (existsSync(first) || existsSync(second) ? 1 * GB : need) } });
    // This job's first two tries ended seconds ago (a failed try is made again after 5 and 10 seconds) and left their
    // directories: by their age they are "in use", and the disk stayed short at every try the job had.
    const first = await left(join(c.root, c.ids.cut, c.ids.job, 'a1'), 15_000);
    const second = await left(join(c.root, c.ids.cut, c.ids.job, 'a2'), 0);
    // Not this run's to judge, so kept while fresh: a later try of the job (this run would be the one whose lock was
    // lost), and another job's.
    const later = await left(join(c.root, c.ids.cut, c.ids.job, 'a10'), 0);
    const others = await left(join(c.root, c.ids.cut, otherJob, 'a1'), 0);
    expect(await c.run()).toMatchObject({ written: true });
    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(false);
    expect(c.lines).toContain('Cut v1: 2 work directories left by earlier attempts removed');
    for (const kept of [later, others]) expect(existsSync(kept), kept).toBe(true);
  });

  it('an earlier try is still removed only where every other check lets it be: a real directory of this job, under the work directory (review)', async () => {
    const base = await testDir('assemble-earlier');
    const root = join(base, 'root');
    const outside = join(base, 'outside');
    await mkdir(root);
    const cut = randomUUID();
    const job = randomUUID();
    const otherJob = randomUUID();
    const current = join(root, cut, job, 'a5');
    await mkdir(current, { recursive: true });
    const fresh = await left(join(root, cut, job, 'a1'), 0);
    // A link by an earlier try's name is never entered or removed, and what it points at stays.
    const linked = await left(join(outside, 'a2'), 0);
    await symlink(linked, join(root, cut, job, 'a2'));
    // By number, not by spelling: "a10" comes after "a5". A name this module does not give is no attempt at all.
    const tenth = await left(join(root, cut, job, 'a10'), 0);
    const named = await left(join(root, cut, job, 'a1-notes'), 0);
    // Another job's earlier number, and the same job's under another cut, are not this run's: by their age alone.
    const otherJobs = await left(join(root, cut, otherJob, 'a1'), 0);
    const otherCut = randomUUID();
    const otherCuts = await left(join(root, otherCut, job, 'a1'), 0);
    expect(await removeLeftovers({ workDir: root, cutIds: [cut, otherCut], current })).toEqual([fresh]);
    for (const kept of [current, join(linked, 'video.ts'), join(root, cut, job, 'a2'), tenth, named, otherJobs, otherCuts]) expect(existsSync(kept), kept).toBe(true);
    // The current attempt's directory stays, and so does the job's around it.
    expect(existsSync(dirname(current))).toBe(true);
    // A run that is not in an attempt's directory judges none by its number: everything fresh stays.
    const again = await left(join(root, cut, job, 'a3'), 0);
    expect(await removeLeftovers({ workDir: root, cutIds: [cut], current: join(root, cut, job, 'elsewhere') })).toEqual([]);
    expect(await removeLeftovers({ workDir: root, cutIds: [cut], current: join(root, cut, job) })).toEqual([]);
    expect(existsSync(again)).toBe(true);
    // And once old, the others go by their age as before; the fresh rule never widened what is looked at.
    expect((await removeLeftovers({ workDir: root, cutIds: [cut, otherCut], current, now: Date.now() + LEFTOVER_AFTER_MS + MIN })).sort()).toEqual([again, tenth, otherJobs, otherCuts].sort());
    expect(existsSync(join(linked, 'video.ts'))).toBe(true);
    expect(existsSync(named)).toBe(true);
  });
});

describe("an assembly's runs have a deadline (KI-933)", () => {
  it('every run is given a signal of its own, which follows the job\'s', async () => {
    world.burn = BURN;
    const c = await made();
    await c.run();
    expect(world.signals.length).toBeGreaterThanOrEqual(11);
    expect(world.signals.every((s) => s !== c.ctx.signal && !s.aborted)).toBe(true);
    c.stop.abort();
    expect(world.signals.every((s) => s.aborted)).toBe(true);
  });

  it('a run that never ends is stopped at six times the length it reads (30 minutes at least), an encode of the whole picture at 24 times, and the job says so', async () => {
    // A segment by the length its asset records; the joins, the encodes and the muxes by the length the pieces add up to.
    const cases = [
      { hanging: 'join video.ts', durationMs: 2_000, frames: 60, minutes: 30, step: 'joining the picture', says: 'Joining the picture took more than 30 minutes and was stopped.' },
      // The encodes of the whole picture (review): 24 times an 8-minute episode's length, where six times (48 minutes)
      // stopped a 2160p encode that a small worker was still doing.
      { hanging: 'burn', durationMs: 4 * MIN, frames: 4 * 60 * 30, minutes: 192, step: 'burning in the captions', says: 'Burning in the captions took more than 3 hours and was stopped.' },
      { hanging: 'upscale', burn: false, durationMs: 4 * MIN, frames: 4 * 60 * 30, minutes: 192, step: 'enlarging the picture', says: 'Enlarging the picture took more than 3 hours and was stopped.' },
      // A 32-minute episode's: the six hours at which the render package ends any one run.
      { hanging: 'burn', durationMs: 16 * MIN, frames: 16 * 60 * 30, minutes: 360, step: 'burning in the captions', says: 'Burning in the captions took more than 6 hours and was stopped.' },
      // Every other run is sized as it was.
      { hanging: 'mux master.mp4', durationMs: null, frames: 16 * 60 * 30, minutes: 192, step: 'putting picture and sound together', says: 'Putting picture and sound together took more than 3 hours and was stopped.' },
      { hanging: 'join audio.wav', durationMs: 4 * MIN, frames: 4 * 60 * 30, minutes: 48, step: 'joining the sound', says: 'Joining the sound took more than 48 minutes and was stopped.' },
      { hanging: 'loudness', durationMs: 4 * MIN, frames: 4 * 60 * 30, minutes: 48, step: 'levelling the sound', says: 'Levelling the sound took more than 48 minutes and was stopped.' },
      { hanging: 'probe master.mp4', durationMs: 4 * MIN, frames: 4 * 60 * 30, minutes: 48, step: 'checking the finished video', says: 'Checking the finished video took more than 48 minutes and was stopped.' },
      { hanging: 'normalise 00-COLD_OPEN', durationMs: 16 * MIN, frames: 60, minutes: 96, step: 'getting part 1 of 2 ready', says: 'Getting part 1 of 2 ready took more than 1.5 hours and was stopped.' },
      // A segment whose asset records no length: the default of two hours.
      { hanging: 'normalise 01-INTRO', durationMs: null, frames: 60, minutes: 120, step: 'getting part 2 of 2 ready', says: 'Getting part 2 of 2 ready took more than 2 hours and was stopped.' },
    ];
    for (const { hanging, durationMs, frames, minutes, step, says, burn } of cases) {
      const label = `${hanging} (${minutes} minutes)`;
      world.burn = burn === false ? null : BURN;
      world.frames = frames;
      world.hangs = hanging;
      const reached = new Promise<void>((res) => (world.hung = res));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const c = await made({ durationMs });
      const outcome = c.run().then(() => 'ended', (e: Error) => e.message);
      await reached;
      // A minute before the deadline it still runs.
      await vi.advanceTimersByTimeAsync((minutes - 1) * MIN);
      expect(await Promise.race([outcome, Promise.resolve('running')]), label).toBe('running');
      await vi.advanceTimersByTimeAsync(MIN);
      // Plain words that name the step and no program (review); what a program reads of it is in the log.
      expect(await outcome, label).toBe(says);
      expect(says).not.toMatch(/ffmpeg|ffprobe/i);
      expect(c.logged, label).toEqual([{ cutId: c.ids.cut, attempt: 1, deadline: { code: 'RUN_DEADLINE', tool: 'ffmpeg', timeoutMs: minutes * MIN, step }, message: 'a run of the assembly was stopped at its deadline' }]);
      vi.useRealTimers();
      expect(existsSync(join(c.root, c.ids.cut))).toBe(false);
    }
  });

  it('the copy to watch is an encode of the whole picture too: 24 times its length, and one stopped there costs the copy alone (review)', async () => {
    world.burn = BURN;
    world.frames = 4 * 60 * 30;
    world.hangs = 'shrink';
    const reached = new Promise<void>((res) => (world.hung = res));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const c = await made({ durationMs: 4 * MIN });
    const outcome = c.run().then((r) => r, (e: Error) => e.message);
    await reached;
    // Still running a minute before 24 times the eight minutes (six times would have stopped it at 48).
    await vi.advanceTimersByTimeAsync(191 * MIN);
    expect(await Promise.race([outcome, Promise.resolve('running')])).toBe('running');
    await vi.advanceTimersByTimeAsync(MIN);
    expect(await outcome).toMatchObject({ written: true, watch: false });
    vi.useRealTimers();
    expect(c.lines).toContain('Cut v1: no copy to watch was made (Making the copy to watch on a phone took more than 3 hours and was stopped.): the pages play the 3840×2160 master');
    expect(c.logged).toEqual([{ cutId: c.ids.cut, attempt: 1, deadline: { code: 'RUN_DEADLINE', tool: 'ffmpeg', timeoutMs: 192 * MIN, step: 'making the copy to watch on a phone' }, message: 'a run of the assembly was stopped at its deadline' }]);
    expect(c.uploaded).toEqual(['master.mp4', 'captions.srt', 'captions.vtt']);
  });
});
