import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StudioBoard } from '@docengine/core';
import { timedCaptions } from '../../studio-episode-tracks.ts';
import { episodeTimeline } from './order-episode-engine.ts';

// Only accept the local encoder's ADTS format, one mono AAC-LC block of
// 1,024 samples at 24 kHz per packet. Never parse an uploaded audio file.
function packets(data: Buffer) {
  const frames: Buffer[] = [];
  for (let at = 0; at < data.length;) {
    const length = ((data[at + 3]! & 3) << 11) | (data[at + 4]! << 3) | (data[at + 5]! >> 5);
    if (data[at] !== 0xff || data[at + 1] !== 0xf1 || data[at + 2] !== 0x58 ||
        (data[at + 3]! & 0xfc) !== 0x40 || (data[at + 6]! & 3) !== 0 || length <= 7 || at + length > data.length) {
      throw new Error('Invalid rehearsal audio packet.');
    }
    frames.push(data.subarray(at, at + length));
    at += length;
  }
  return frames;
}

type Encode = (...args: string[]) => Promise<void>;

// Encode a bounded bank of 85 ms bell tones over the original test chord.
// Each block of four packets has one packet of padding on each side. A
// 379-packet pass shifts the bell by one packet on every repetition, giving
// a block for every possible start in the chord, even across its loop point.
async function bellBank(dir: string, loop: Buffer[], ffmpeg: Encode, signal: AbortSignal) {
  const pass = Buffer.concat([...loop, ...loop.slice(0, 379 - loop.length)]);
  await writeFile(join(dir, 'chord.aac'), Buffer.concat([pass, pass, pass, pass]), { signal });
  await ffmpeg('-f', 'aac', '-i', 'chord.aac', '-af',
    "aeval='val(0)+0.072*sin(2*PI*880*n/24000)*pow(sin(PI*clip((mod(n,4096)-1024)/2048,0,1)),2)':c=mono,aformat=channel_layouts=mono",
    '-ac', '1', '-c:a', 'aac', '-b:a', '32k', '-threads', '1', '-f', 'adts', 'bells.aac');
  // Drop encoder priming once here. Never insert a delay at a cue or cut.
  const frames = packets(await readFile(join(dir, 'bells.aac'), { signal })).slice(1);
  if (frames.length !== 379 * 4) throw new Error('Rehearsal tone bank changed duration.');
  return loop.map((_, phase) => {
    const start = phase + (phase % 4) * 379;
    return frames.slice(start, start + 4);
  });
}

const packetAt = (ms: number) => ms * 24 / 1024;

// Keep the unmarked AAC packets byte-for-byte, including the overlap needed
// by the decoder at the end of a story. Only cue times reach the soundtrack.
export async function cueAudio(dir: string, board: StudioBoard, indices: readonly number[], ffmpeg: Encode, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!indices.length) return;
  const plan = board.episode;
  if (!plan) throw new Error('Missing rehearsal timeline.');
  const timeline = episodeTimeline(plan);
  const cues = timedCaptions(plan, board.speed, timeline);
  const marked = new Set<number>();
  for (const index of new Set(indices)) {
    const story = timeline[index];
    if (!Number.isInteger(index) || !story) throw new Error('Unknown rehearsal part.');
    const end = story.startMs + story.durationMs;
    const first = Math.ceil(packetAt(story.startMs));
    const last = Math.floor(packetAt(end)) - 5;
    let next = first;
    for (const { startMs } of cues) {
      if (startMs < story.startMs || startMs >= end) continue;
      const at = Math.min(last, Math.max(first, Math.round(packetAt(startMs)) - 1));
      if (at < next) continue; // Coalesce cues closer than the chime itself.
      marked.add(at);
      next = at + 4;
    }
    if (next === first) throw new Error('Missing rehearsal narration cues.');
  }

  const loop = packets(await readFile(join(dir, 'sound.aac'), { signal }));
  // Depending on FFmpeg version the final encoder flush may add one packet.
  if (loop.length !== 375 && loop.length !== 376) throw new Error('Rehearsal chord changed duration.');
  const bells = await bellBank(dir, loop, ffmpeg, signal);
  const count = Math.ceil(packetAt(plan.minutes * 60_000));
  function* chunks() {
    let batch: Buffer[] = [];
    for (let i = 0; i < count;) {
      const phase = i % loop.length;
      if (marked.has(i)) {
        batch.push(...bells[phase]!);
        i += 4;
      } else {
        batch.push(loop[phase]!);
        i++;
      }
      if (batch.length >= 375 || i === count) {
        yield Buffer.concat(batch);
        batch = [];
      }
    }
  }
  await writeFile(join(dir, 'guided.aac'), chunks(), { signal });
}
