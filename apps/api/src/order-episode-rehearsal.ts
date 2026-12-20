import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { episodeStructures, type BoardEpisode, type BoardHost } from '@docengine/core';
import sharp from 'sharp';
import { palettes, presenter } from './order-board-rehearsal.ts';

type Episode = {
  structure: BoardEpisode['structure'];
  parts: (Pick<BoardEpisode['parts'][number], 'title' | 'seconds' | 'style'> & { host?: BoardHost | null })[];
  width: number;
  height: number;
  version: number;
  color: string;
};

const clock = (seconds: number) => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  .map(value => String(value).padStart(2, '0')).join(':');

function geometry({ width, height }: Episode) {
  const portrait = width < height;
  return { x: portrait ? 360 : 966, y: portrait ? 362 : 350, top: portrait ? 678 : 200 };
}

/** Only the public-facing title is typeset. Keep free text out of the SVG,
 * the concat playlist, FFmpeg arguments and the output metadata. */
export async function episodePanel(film: Episode, index: number) {
  const { width, height, structure, version, color, parts } = film;
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Invalid rehearsal colour.');
  const { x, y, top } = geometry(film);
  const part = parts[index]!;
  const [sky, light, middle, ink] = palettes[part.style ?? 'coast'];
  const start = parts.slice(0, index).reduce((sum, item) => sum + item.seconds, 0);
  const position = structure === 'countdown' ? '#' + (parts.length - index) : `PART ${index + 1} / ${parts.length}`;
  const title = part.title.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]/gu, ' ').replace(/\s+/gu, ' ').trim()
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  if (!title) throw new Error('Missing rehearsal title.');
  const text = await sharp({ text: {
    text: `<span foreground="#fffaf2">${title}</span>`, font: 'DejaVu Sans Bold 58', width: 592, wrap: 'word-char', rgba: true,
  } }).resize({ width: 592, height: 272, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  const track = (width - 128 + 8) / parts.length;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="${width}" height="${height}" fill="${ink}"/>
    <rect width="${width}" height="${height}" fill="#081d28" opacity=".62"/>
    <rect width="${width}" height="13" fill="${color}"/>
    <g font-family="DejaVu Sans" font-weight="bold" fill="#fffaf2">
      <text x="64" y="82" font-size="26" fill="#ffbc85">TEST VIDEO</text>
      <text x="${width - 64}" y="82" font-size="22" text-anchor="end">${episodeStructures[structure].toUpperCase()}   /   V${version}</text>
      <g transform="translate(${x} ${y})">
        <circle r="202" fill="${middle}" stroke="${light}" stroke-width="3"/>
        <circle r="160" fill="none" stroke="${sky}" stroke-width="3" stroke-dasharray="3 13"/>
        <circle r="124" fill="${sky}"/>
        ${part.host ? '<g transform="translate(-260 -208)">' + presenter(part.host) + '</g>' :
          '<circle r="87" fill="' + ink + '"/><path d="M-25-45L50 0-25 45Z" fill="#fffaf2"/>'}
      </g>
      <text x="64" y="${top}" font-size="23" fill="#ffbc85">${position}</text>
      <text x="656" y="${top}" font-size="23" text-anchor="end" fill="#bfdbde">${clock(start)} – ${clock(start + part.seconds)}</text>
      <text x="64" y="${height - 107}" font-size="19" fill="#bfdbde">REHEARSAL</text>
      <text x="${width - 64}" y="${height - 107}" font-size="19" text-anchor="end" fill="#bfdbde">SYNTHETIC TEST AUDIO</text>
      ${parts.map((_, i) => `<rect x="${64 + i * track}" y="${height - 74}" width="${track - 8}" height="12" rx="6" fill="${i === index ? '#ffbc85' : '#48646a'}"/>`).join('')}
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).composite([{ input: text, left: 64, top: top + 42 }]).png().toBuffer();
}

/** Encode four seconds once per part, even for a two-hour episode. Reuse
 * the compressed frames in a private file-only playlist. No B-frames means
 * each whole-second outpoint ends on exactly the intended display frame. */
export async function episodePicture(dir: string, film: Episode, signal: AbortSignal, ffmpeg: (...args: string[]) => Promise<void>) {
  const { x, y } = geometry(film);
  const list = ['ffconcat version 1.0'];
  let remainingBytes = 2 * 1024 * 1024;
  await sharp(Buffer.from('<svg width="64" height="64" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="30" fill="#fffaf2"/><circle cx="32" cy="32" r="19" fill="#ed7959"/></svg>'))
    .png().toFile(join(dir, 'marker.png'));
  for (const [index, part] of film.parts.entries()) {
    signal.throwIfAborted();
    await writeFile(join(dir, 'chapter.png'), await episodePanel(film, index));
    const file = `part-${index}.mp4`;
    await ffmpeg('-threads', '1', '-framerate', '1/4', '-i', 'chapter.png', '-threads', '1', '-i', 'marker.png',
      '-filter_complex', `[0:v]fps=24,format=yuv420p[base];[base][1:v]overlay=x=${x - 32}+202*cos(PI*t/2):y=${y - 32}+202*sin(PI*t/2)`,
      '-t', '4', '-an', '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-crf', '24', '-g', '96', '-bf', '0',
      '-pix_fmt', 'yuv420p', '-fs', String(remainingBytes), file);
    remainingBytes -= (await stat(join(dir, file))).size;
    if (remainingBytes <= 0) throw new Error('Rehearsal picture limit reached.');
    for (let at = 0; at < part.seconds; at += 4) {
      const duration = Math.min(4, part.seconds - at);
      list.push('file ' + file, 'outpoint ' + duration, 'duration ' + duration);
    }
  }
  await writeFile(join(dir, 'parts.ffconcat'), list.join('\n') + '\n');
  return ['-protocol_whitelist', 'file', '-safe', '1', '-f', 'concat', '-i', 'parts.ffconcat'];
}
