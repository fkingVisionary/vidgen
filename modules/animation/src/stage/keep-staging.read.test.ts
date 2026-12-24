import { describe, expect, it } from 'vitest';
import { KEPT_UNREADABLE, STAGE_KEEP_VERSION, emptyTake, keptCallsOf, keptStagingKey, keptStagingOfRenderKey, loadKeptStaging, loadKeptStagingOfRender, readKeptStaging, readKeptStagingOfRender, takeKept, type KeptStaging } from './keep-staging.ts';

/**
 * STAGEKEEP-1 (KI-896): a story's kept staging that is there and cannot be used is said as that, never as a story with
 * nothing kept yet. A render reads the file through readKeptStaging and gives KEPT_UNREADABLE as its reason; the detail
 * goes to the log.
 */
const FILE: KeptStaging = {
  version: STAGE_KEEP_VERSION,
  projectId: 'project-1',
  renderId: 'render-a',
  storyboardVersion: 1,
  guide: { id: 'guide-1', version: 3 },
  basis: { key: 'basis', parts: { title: 'The trial' } },
  extras: [],
  shots: {},
  savedAt: '2026-12-23T00:00:00.000Z',
};

const storageOf = (objects: Record<string, string>) => ({
  head: async (key: string) => (key in objects ? ({ key } as never) : null),
  get: async (key: string) => new TextEncoder().encode(objects[key]!),
});
const KEY = keptStagingKey('project-1');

describe("reading a story's kept staging (STAGEKEEP-1, KI-896)", () => {
  it("a named render's copy that cannot be read is said as that, never as a render with none kept", async () => {
    const down = { head: async () => { throw new Error('storage down'); }, get: async () => { throw new Error('unused'); } };
    const OF = keptStagingOfRenderKey('project-1', 'render-a');
    expect(await readKeptStagingOfRender(down as never, 'project-1', 'render-a')).toEqual({ file: null, problem: 'the storage did not answer: storage down' });
    expect(await readKeptStagingOfRender(storageOf({ [OF]: JSON.stringify(FILE).slice(0, 40) }) as never, 'project-1', 'render-a')).toEqual({ file: null, problem: 'the file is cut off or is not JSON' });
    expect(await readKeptStagingOfRender(storageOf({}) as never, 'project-1', 'render-a')).toEqual({ file: null, problem: null });
    expect(await readKeptStagingOfRender(storageOf({ [keptStagingOfRenderKey('project-1', 'render-b')]: JSON.stringify(FILE) }) as never, 'project-1', 'render-b')).toEqual({ file: null, problem: null });
    expect(await readKeptStagingOfRender(storageOf({ [OF]: JSON.stringify(FILE) }) as never, 'project-1', 'render-a')).toEqual({ file: FILE, problem: null });
    expect(await loadKeptStagingOfRender(down as never, 'project-1', 'render-a')).toBeNull();
  });

  it('nothing kept yet is no file and no problem; a good file is read as it was written', async () => {
    expect(await readKeptStaging(storageOf({}) as never, 'project-1')).toEqual({ file: null, problem: null });
    expect(await readKeptStaging(storageOf({ [KEY]: JSON.stringify(FILE) }) as never, 'project-1')).toEqual({ file: FILE, problem: null });
  });

  it('a file that is there and cannot be used is no file, with what was wrong with it', async () => {
    const read = (body: string) => readKeptStaging(storageOf({ [KEY]: body }) as never, 'project-1');
    // Cut off mid-write, or not JSON at all: said without a word of the file's own text.
    const cut = await read(JSON.stringify(FILE).slice(0, 40));
    expect(cut).toEqual({ file: null, problem: 'the file is cut off or is not JSON' });
    expect(await read('not json')).toEqual(cut);
    // Another format's (older or newer), or another shape.
    expect(await read(JSON.stringify({ ...FILE, version: STAGE_KEEP_VERSION + 1 }))).toEqual({ file: null, problem: 'the file is not a kept staging this version reads' });
    expect(await read(JSON.stringify({ version: STAGE_KEEP_VERSION, projectId: 'project-1' }))).toEqual({ file: null, problem: 'the file is not a kept staging this version reads' });
    // Another story's file under this story's key.
    expect(await read(JSON.stringify({ ...FILE, projectId: 'project-2' }))).toEqual({ file: null, problem: "the file is another story's" });
  });

  it('a storage that does not answer is no file, with its message cut short; nothing is thrown', async () => {
    const down = { head: async () => { throw new Error(`the storage is down ${'x'.repeat(500)}`); }, get: async () => { throw new Error('unused'); } };
    const read = await readKeptStaging(down as never, 'project-1');
    expect(read.file).toBeNull();
    expect(read.problem).toMatch(/^the storage did not answer: the storage is down x+$/);
    expect(read.problem!.length).toBeLessThanOrEqual('the storage did not answer: '.length + 200);
    // The file is there and its bytes cannot be had.
    const half = { head: async () => ({ key: KEY }) as never, get: async () => { throw new Error('timed out'); } };
    expect(await readKeptStaging(half as never, 'project-1')).toEqual({ file: null, problem: 'the storage did not answer: timed out' });
    // The older reader keeps its answer: null for every one of these.
    expect(await loadKeptStaging(down as never, 'project-1')).toBeNull();
    expect(await loadKeptStaging(storageOf({ [KEY]: 'not json' }) as never, 'project-1')).toBeNull();
  });

  it("the render's reason for an unreadable file is its own, takes nothing in either mode, and leaves the first staging's calls as given", () => {
    expect(KEPT_UNREADABLE).toBe('the kept staging could not be read: all staged');
    for (const mode of ['report', 'on'] as const) {
      const take = takeKept({ mode, fresh: false, file: null, stale: KEPT_UNREADABLE, basis: FILE.basis, shots: [{ key: 'SH001', id: 'a' }], sent: { all: false, shots: new Map() } as never, plan: { characters: [], props: [], sets: [] } as never, cast: { characters: [], props: [], sets: [] } as never, scene: null as never, popsOff: false, keys: null });
      expect([take.mode, take.wouldKeep, take.why, take.taken, take.reserve]).toEqual([mode, 0, [KEPT_UNREADABLE], {}, {}]);
      expect(take.why).not.toContain('the story has no kept staging yet: all staged');
    }
    const calls = [{ section: 'one', shots: [{ key: 'SH001' }] as never, fixes: new Map([['SH001', ['closer']]]) }];
    expect(keptCallsOf(calls, emptyTake('on', 1, KEPT_UNREADABLE), { '*': ['livelier'] })).toBe(calls);
  });
});
