import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { anthologyDemo, type AnthologySegment } from '@docengine/core';
import sharp from 'sharp';
import { anthologyMarker } from './studio-anthology-media.ts';
import { execute } from './studio-episode-media.ts';

// Fixed, local drawing and sound only. Nothing from a supplied file, studio
// or editor can reach the renderer. The light flashes with the cue at t = 1s.
function picture(s: AnthologySegment, i: number, t: number, revised: boolean) {
  const coat = s.id === 'story-3' && !revised ? '#9456dc' : '#ffca38';
  const a = Math.PI * t / 2;
  const sky = ['#fad79a', '#96cee4', '#9bb6da', '#cfb3c9'][i % 4];
  const beam = t === 1 ? '#ffe869' : '#f8f7e7';
  const y = Math.round(5 * Math.sin(a));
  const presenter = `<g transform="translate(80 ${112 + y}) rotate(${4 * Math.cos(a)})" stroke="#173045" stroke-width="2.5">
    <path d="M-43 53Q-44 -1 -16 -2L16 -2Q44 -1 43 53Z" fill="${coat}"/>
    <path d="M-17 6L0 21L17 6M0 21V53" fill="none"/>
    <circle cy="-25" r="28" fill="#efb890"/>
    <path d="M-28 -21Q-21 -20 -20 -35L24 -32Q18 -57 -8 -54Q-33 -50 -28 -21" fill="#453d38"/>
    <path d="M-28 -39Q-43 -57 -20 -61Q0 -74 20 -61Q43 -57 28 -39Z" fill="white"/>
    <path d="M-30 -40H33Q33 -32 21 -32H-29Z" fill="#386586"/>
    <path d="M-8 -23V-19M12 -23V-19M-2 -12Q3 -6 9 -12" stroke-linecap="round" fill="none"/>
  </g>`;
  const lines = Array.from({ length: 9 }, (_, n) => `<path d="M${n * 42 - 12 + Math.round(17 * Math.cos(a + n))} ${137 + n % 3 * 14}h28"/>`).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
    <rect width="320" height="180" fill="${sky}"/>
    <circle cx="${188 + 26 * Math.sin(a)}" cy="68" r="23" fill="#fff5cb"/>
    <path d="M0 111L56 92L97 111L197 89L251 101L298 77L320 94V180H0Z" fill="#507782"/>
    <rect y="121" width="320" height="59" fill="#164a63"/>
    <path d="M219 125L230 61H248L259 125Z" fill="white"/>
    <path d="M225 88H253L255 99H223ZM229 66H249L251 76H227Z" fill="#cf5843"/>
    <path d="M226 61L239 45L253 61Z" fill="#243851"/>
    <path d="M231 62L${142 + Math.round(25 * Math.cos(a))} ${41 + y}V${82 + y}Z" fill="${beam}" opacity="${t === 1 ? 1 : 0.65}"/>
    <g stroke="#77b4c5" stroke-linecap="round" stroke-width="4">${lines}</g>
    ${s.kind === 'cold' ? '' : presenter}
    <rect width="320" height="30" fill="#152e3f"/>
    <g font-family="DejaVu Sans" font-weight="bold">
      <text x="10" y="20" font-size="14" fill="white">${String(i + 1).padStart(2, '0')}  /  ${s.title}</text>
      <text x="310" y="19" text-anchor="end" font-size="9" fill="#ffda74">STUDIO TEST</text>
    </g>
  </svg>`);
}

const rate = 16_000;
async function* samples(segments: AnthologySegment[]) {
  for (const [i, segment] of segments.entries()) {
    const wave = (cue: boolean) => {
      const data = Buffer.alloc(rate * 2);
      for (let j = 0; j < rate; j++) {
        const phase = 2 * Math.PI * j / rate;
        const ping = cue && j < rate / 8 ? 3000 * Math.sin(phase * 880) : 0;
        data.writeInt16LE(Math.round(1300 * Math.sin(phase * (180 + 20 * i)) + ping), j * 2);
      }
      return data;
    };
    const note = wave(false);
    const accent = wave(true);
    for (let n = 0; n < segment.durationMs / 1000; n++) yield n % 4 === 1 ? accent : note;
  }
}

/** Normal profile is small enough for local comparisons. HD exercises the
 * separate buyer delivery inspector. Both use the same timing and cues. */
export async function renderAnthologyFixture(dir: string, revised: boolean, hd = false): Promise<string> {
  const plan = anthologyDemo()[revised ? 'candidate' : 'baseline'];
  await mkdir(dir, { mode: 0o700 });
  const scratch = await mkdtemp(join(dir, 'loops-'));
  const master = join(dir, 'master.mp4');
  const fps = hd ? 2 : 4;
  const flags = ['-nostdin', '-n', '-threads', '1', '-filter_threads', '1'];
  try {
    const list = ['ffconcat version 1.0'];
    const chapters = [';FFMETADATA1', 'comment=' + anthologyMarker];
    const marks = plan.segments.filter(s => s.chapterTitle);
    for (const [i, mark] of marks.entries()) {
      chapters.push('[CHAPTER]', 'TIMEBASE=1/1000', 'START=' + mark.startMs,
        'END=' + (marks[i + 1]?.startMs ?? plan.media.durationMs), 'title=' + mark.chapterTitle);
    }
    for (const [i, segment] of plan.segments.entries()) {
      for (let n = 0; n < 4 * fps; n++) {
        const svg = picture(segment, i, n / fps, revised);
        const png = await sharp(svg, { density: hd ? 288 : 72 }).png().toBuffer();
        await writeFile(join(scratch, i + '-' + n + '.png'), png, { flag: 'wx', mode: 0o600 });
      }
      await execute('ffmpeg', [
        ...flags, '-framerate', String(fps), '-i', join(scratch, i + '-%d.png'),
        '-an', '-c:v', 'libx264', '-threads:v', '1', '-pix_fmt', 'yuv420p', '-crf', '21', '-bf', '0',
        '-tune', 'zerolatency', '-preset', 'veryfast', join(scratch, i + '.mp4'),
      ], () => {});
      for (let left = segment.durationMs / 1000; left > 0; left -= 4) {
        list.push('file ' + i + '.mp4');
        if (left < 4) list.push('outpoint ' + left);
      }
    }
    const concat = join(scratch, 'frames.ffconcat');
    const metadata = join(scratch, 'chapters.ffmeta');
    const pcm = join(scratch, 'audio.raw');
    await writeFile(concat, list.join('\n') + '\n', { flag: 'wx' });
    await writeFile(metadata, chapters.join('\n') + '\n', { flag: 'wx' });
    await pipeline(samples(plan.segments), createWriteStream(pcm, { flags: 'wx', mode: 0o600 }));
    // Lossless ALAC deliberately spans segment boundaries. The 15-second
    // extension offsets all following content by a fraction of an audio packet.
    await execute('ffmpeg', [
      ...flags, '-protocol_whitelist', 'file', '-f', 'concat', '-safe', '1', '-i', concat,
      '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', pcm, '-f', 'ffmetadata', '-i', metadata,
      '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '2', '-map_chapters', '2',
      '-c:v', 'copy', '-c:a', 'alac', '-sample_fmt', 's16p', '-threads:a', '1', master,
    ], () => {});
    return master;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
