import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { episodeCamera, episodeStructures, studioBoardSchema, type BoardEpisode, type BoardHost, type StudioBoard } from '@docengine/core';
import sharp from 'sharp';
import type { PartSource } from './order-part-revision.ts';
import { prepareOpenings } from './studio-opening.ts';
import { episodeTimeline } from './order-episode-engine.ts';
import { palettes, presenter, rehearsalArtwork } from './order-board-rehearsal.ts';

type Episode = {
  structure: BoardEpisode['structure'];
  parts: (Pick<BoardEpisode['parts'][number], 'title' | 'seconds' | 'style' | 'motion' | 'shot'> & { host?: BoardHost | null })[];
  width: number;
  height: number;
  version: number;
  color: string;
};

// Use the same projection for a private still and a watermarked video.
// Deliberately omit script, source text, host name and private instructions.
export function episodePictureInput(board: StudioBoard, color: string, version: number): Episode {
  const { episode, format, host } = studioBoardSchema.parse(board);
  if (!episode || !/^#[a-fA-F0-9]{6}$/.test(color) || !Number.isSafeInteger(version) || version < 1) {
    throw new Error('Invalid episode picture.');
  }
  // Compile the same opening inputs as the private production report. Only
  // validated camera directives, colours and the presenter reach the picture.
  const openings = prepareOpenings(board, color);
  return {
    structure: episode.structure,
    parts: episodeTimeline(episode).map(({ durationMs }, i) => {
      const part = episode.parts[i]!;
      const opening = openings[i]!;
      const { shotType, movement } = opening.shot.spec;
      const shot = shotType === 'CLOSE_UP' ? 'detail' : shotType === 'MEDIUM' ? 'medium' : 'wide';
      const motion = movement.motion === 'PAN' ? 'pan' : movement.motion === 'PUSH_IN' ? 'push' : 'still';
      return {
        title: part.title, seconds: durationMs / 1000, style: opening.style,
        host: opening.host && host ? { ...host, name: '' } : null,
        ...(episodeCamera(part) && { shot, motion }),
      };
    }),
    width: format === 'youtube' ? 1280 : 720, height: format === 'youtube' ? 720 : 1280, color, version,
  };
}

const clock = (seconds: number) => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
  .map(value => String(value).padStart(2, '0')).join(':');

function geometry({ width, height }: Episode) {
  const portrait = width < height;
  return { x: portrait ? 360 : 966, y: portrait ? 362 : 350, top: portrait ? 678 : 200 };
}

// The picture stays inside a reserved rectangle clear of every title and
// watermark. Rasterise at triple resolution for smoother camera motion.
async function sampleShot(film: Episode, index: number) {
  const part = film.parts[index]!;
  const camera = episodeCamera(part);
  if (!camera) return null;
  const { x, y } = geometry(film);
  const [width, height] = film.width < film.height ? [252, 448] as const : [448, 252] as const;
  const left = x - width / 2;
  const top = y - height / 2;
  const svg = rehearsalArtwork(part.style ?? 'coast', film.color, part.host ?? null, 2 * width, 2 * height, index % 3);
  const source = await sharp(Buffer.from(svg)).png().toBuffer();
  const base = camera.shot === 'detail' ? 1.42 : camera.shot === 'medium' ? 1.19 : 1;
  const pan = camera.motion === 'pan';
  const zoom = base * (pan ? 1.2 : 1);
  const cropWidth = Math.floor(3 * width / zoom);
  const cropHeight = Math.floor(3 * height / zoom);
  const first = await sharp(source).extract({
    left: Math.floor((3 * width - cropWidth) / 2 + (pan ? .055 * cropWidth : 0)),
    top: Math.floor((3 * height - cropHeight) / 2), width: cropWidth, height: cropHeight,
  }).resize(width, height).png().toBuffer();
  // Fixed filter fragments only. A four-second cosine curve returns to
  // the opening pose on every loop without a visible snap.
  const travel = '(1-cos(2*PI*on/96))/2';
  const z = camera.motion === 'push' ? base + '*(1+0.14*' + travel + ')' : String(zoom);
  const dx = pan ? '+(0.5-' + travel + ')*0.11*iw/zoom' : '';
  const filter = "[2:v]format=yuv444p,zoompan=z='" + z + "':x='(iw-iw/zoom)/2" + dx + "':y='(ih-ih/zoom)/2':d=96:s=" +
    width + 'x' + height + ':fps=24[shot];[base][shot]overlay=' + left + ':' + top + '[card];' +
    '[card][1:v]overlay=x=' + (x - 32) + '+172*cos(PI*t/2):y=' + (top + height + 10);
  return { source, filter, width, height, overlay: { input: first, left, top } };
}

/** Only the public-facing title is typeset. Keep free text out of the SVG,
 * the concat playlist, FFmpeg arguments and the output metadata. */
export async function episodePanel(film: Episode, index: number) {
  return panel(film, index, await sampleShot(film, index));
}

async function panel(film: Episode, index: number, shot: Awaited<ReturnType<typeof sampleShot>>) {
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
      ${shot ? `<rect x="${shot.overlay.left - 5}" y="${shot.overlay.top - 5}" rx="5" fill="${light}"
        width="${shot.width + 10}" height="${shot.height + 10}"/>` : `<g transform="translate(${x} ${y})">
        <circle r="202" fill="${middle}" stroke="${light}" stroke-width="3"/>
        <circle r="160" fill="none" stroke="${sky}" stroke-width="3" stroke-dasharray="3 13"/>
        <circle r="124" fill="${sky}"/>
        ${part.host ? '<g transform="translate(-260 -208)">' + presenter(part.host) + '</g>' :
          '<circle r="87" fill="' + ink + '"/><path d="M-25-45L50 0-25 45Z" fill="#fffaf2"/>'}
      </g>`}
      <text x="64" y="${top}" font-size="23" fill="#ffbc85">${position}</text>
      <text x="656" y="${top}" font-size="23" text-anchor="end" fill="#bfdbde">${clock(start)} – ${clock(start + part.seconds)}</text>
      <text x="64" y="${height - 107}" font-size="19" fill="#bfdbde">REHEARSAL</text>
      <text x="${width - 64}" y="${height - 107}" font-size="19" text-anchor="end" fill="#bfdbde">SYNTHETIC TEST AUDIO</text>
      ${parts.map((_, i) => `<rect x="${64 + i * track}" y="${height - 74}" width="${track - 8}" height="12" rx="6" fill="${i === index ? '#ffbc85' : '#48646a'}"/>`).join('')}
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).composite([
    { input: text, left: 64, top: top + 42 }, ...(shot ? [shot.overlay] : []),
  ]).png().toBuffer();
}

/** Encode four seconds once per part, even for a two-hour episode. Reuse
 * the compressed frames in a private file-only playlist. No B-frames means
 * each whole-second outpoint ends on exactly the intended display frame. */
export async function episodePicture(dir: string, film: Episode, signal: AbortSignal, ffmpeg: (...args: string[]) => Promise<void>, reuse?: PartSource) {
  const { x, y } = geometry(film);
  const list = ['ffconcat version 1.0'];
  let remainingBytes = 2 * 1024 * 1024;
  await sharp(Buffer.from('<svg width="64" height="64" xmlns="http://www.w3.org/2000/svg"><circle cx="32" cy="32" r="30" fill="#fffaf2"/><circle cx="32" cy="32" r="19" fill="#ed7959"/></svg>'))
    .png().toFile(join(dir, 'marker.png'));
  for (const [index, part] of film.parts.entries()) {
    signal.throwIfAborted();
    const file = `part-${index}.mp4`;
    if (reuse && reuse.index !== index) {
      // Rehearsal parts are loops of 96 frames. Each starts with a keyframe
      // and has at least 10 seconds. Copy one intact loop without decoding
      // or re-encoding it, then use the same whole-second playlist as v1.
      const start = film.parts.slice(0, index).reduce((t, p) => t + p.seconds, 0);
      await ffmpeg('-ss', String(start), '-f', 'mov', '-protocol_whitelist', 'file',
        '-enable_drefs', '0', '-use_absolute_path', '0', '-i', 'previous.mp4',
        '-map', '0:v:0', '-c:v', 'copy', '-an', '-map_metadata', '-1', '-map_chapters', '-1',
        '-frames:v', '96', '-fs', String(remainingBytes), file);
    } else {
      const shot = await sampleShot(film, index);
      await writeFile(join(dir, 'chapter.png'), await panel(film, index, shot));
      if (shot) await writeFile(join(dir, 'shot.png'), shot.source);
      await ffmpeg('-threads', '1', '-framerate', '1/4', '-i', 'chapter.png', '-threads', '1', '-i', 'marker.png',
        ...(shot ? ['-threads', '1', '-i', 'shot.png'] : []),
        '-filter_complex', '[0:v]fps=24,format=yuv420p[base];' + (shot?.filter ??
          `[base][1:v]overlay=x=${x - 32}+202*cos(PI*t/2):y=${y - 32}+202*sin(PI*t/2)`),
        '-t', '4', '-an', '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-crf', '24', '-g', '96', '-bf', '0',
        // A dense skyline can cost more than the whole storage allowance
        // after 1,800 repeats. Leave room for AAC and the container.
        ...(shot ? ['-maxrate', '160k', '-bufsize', '170k'] : []),
        '-pix_fmt', 'yuv420p', '-fs', String(remainingBytes), file);
    }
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
