import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudioBoard } from '@docengine/core';
import { expect, it } from 'vitest';
import { cueAudio } from './order-cue-audio.ts';

const shot = { visual: '', narration: '', caption: '', host: false, shot: 'auto', motion: 'auto' } as const;
const board: StudioBoard = {
  version: 1, mode: 'auto', approved: 0, title: 'Test', research: '', outro: '', lettering: 'auto', style: 'coast',
  host: null, accent: 'auto', speed: 'natural', format: 'youtube', captions: 'off', transition: 'cut',
  score: 'auto', mix: 30, sfx: 'off', scenes: [shot, shot, shot],
  episode: { structure: 'anthology', minutes: 1, deliveryCaptions: false, parts: [13, 22, 25].map(seconds => ({
    title: 'Title', synopsis: 'Synopsis', seconds, narration: 'Private sample. A second follows now.',
  })) },
};

// Ten-byte ADTS fixture. Store the original loop position and a bell marker
// in each packet so an off-by-one, dropped packet or wrong phase is visible.
const packet = (index: number) => Buffer.from([0xff, 0xf1, 0x58, 0x40, 1, 0x5f, 0xfc, index >> 8, index & 255, 0]);
it.each([375, 376])('keeps a %i-packet chord aligned through every cue and cut', async size => {
  const dir = await mkdtemp(join(tmpdir(), 'cue-packets-'));
  const signal = new AbortController().signal;
  try {
    const sound = Buffer.concat(Array.from({ length: size }, (_, index) => packet(index)));
    await writeFile(join(dir, 'sound.aac'), sound);
    const encode = async (...args: string[]) => {
      expect(args.join(' ')).not.toMatch(/Private|Title|Synopsis/);
      const bank = await readFile(join(dir, 'chord.aac'));
      for (let i = 0; i < bank.length; i += 10) bank[i + 9] = 1;
      await writeFile(join(dir, 'bells.aac'), Buffer.concat([packet(999), bank]));
    };
    const guide = async (indices: number[]) => {
      await cueAudio(dir, board, indices, encode, signal);
      return readFile(join(dir, 'guided.aac'));
    };
    const track = await guide([1]);
    const count = Math.ceil(60 * 24000 / 1024);
    expect(track.length).toBe(count * 10);
    const marked: number[] = [];
    for (let i = 0; i < count; i++) {
      if (track[10 * i + 9]) marked.push(i);
      expect(track.readUInt16BE(i * 10 + 7)).toBe(i % size);
    }
    // Native caption starts are 13s and 14s. The first mark waits for a
    // whole packet inside the part. The second has room for a lead-in.
    expect(marked).toEqual([305, 306, 307, 308, 327, 328, 329, 330]);
    const revised = await guide([2, 1, 1]);
    expect(revised.subarray(0, Math.ceil(35 * 24000 / 1024) * 10)).toEqual(track.subarray(0, Math.ceil(35 * 24000 / 1024) * 10));
    expect(revised.equals(track)).toBe(false);
    expect((await guide([1, 2])).equals(revised)).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('rejects a missing story, empty timing, corrupt packet or cancelled run before encoding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cue-reject-'));
  try {
    const encode = async () => { throw new Error('Unexpected encode'); };
    const signal = new AbortController().signal;
    await expect(cueAudio(dir, board, [3], encode, signal)).rejects.toThrow(/Unknown/);
    const empty = structuredClone(board);
    delete empty.episode!.parts[0]!.narration;
    await expect(cueAudio(dir, empty, [0], encode, signal)).rejects.toThrow(/Missing rehearsal narration/);
    await writeFile(join(dir, 'sound.aac'), packet(0).subarray(0, 9));
    await expect(cueAudio(dir, board, [0], encode, signal)).rejects.toThrow(/packet/);
    await expect(cueAudio(dir, board, [0], encode, AbortSignal.abort())).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
