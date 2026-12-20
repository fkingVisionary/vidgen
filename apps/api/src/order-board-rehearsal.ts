import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boardCaption, type BoardHost, type BoardStyle, type SceneEdit, type StudioBoard, type StudioKit } from '@docengine/core';
import sharp from 'sharp';

type Film = {
  board: StudioBoard;
  kit: StudioKit;
  version: number;
  edits: SceneEdit[];
  width: number;
  height: number;
};

export const palettes: Record<BoardStyle, [string, string, string, string]> = {
  coast: ['#f7dcc0', '#ff946b', '#328c94', '#12384a'],
  woodcut: ['#f4e2b9', '#c9472f', '#537b70', '#143b40'],
  blueprint: ['#123c63', '#c7eff3', '#3576a2', '#184978'],
  noir: ['#9b4858', '#fbc65e', '#71334d', '#15192a'],
  paper: ['#f8d89c', '#fffbde', '#bd755b', '#123d42'],
  pastel: ['#acdbe3', '#fff0bb', '#e8a6aa', '#9672a5'],
  desert: ['#f7c288', '#ffefa5', '#cc623f', '#683943'],
  botanical: ['#e2eabf', '#ffb860', '#659d75', '#143f3e'],
  orbit: ['#14263a', '#fff1d2', '#345069', '#112033'],
  neon: ['#29164a', '#ff4bad', '#7e38bb', '#1c193b'],
  monochrome: ['#e3e1de', '#faf7ee', '#909598', '#1b1e23'],
  sunset: ['#eb796f', '#ffd579', '#844f66', '#183341'],
};

// All colours entering SVG attributes are strictly hex. User-authored text is
// rendered separately and never reaches the image paths, filter graph or argv.
function hex(value: string) {
  if (!/^#[a-f0-9]{6}$/i.test(value)) throw new Error('Invalid rehearsal colour.');
  return value;
}

export function presenter(host: BoardHost) {
  const tone = { amber: '#e59f65', tan: '#b4724c', umber: '#814833', rose: '#f0ba9a' }[host.face];
  const hair = { ink: '#1e2431', chestnut: '#703a2b', gold: '#e4a747', silver: '#d7d9d3' }[host.hairColor];
  return `<g transform="translate(260 260)" stroke="#192130" stroke-width="2" stroke-linejoin="round">
    <path d="M-75 15Q-72-62 0-60Q72-62 75 15Z" fill="${hex(host.color)}"/>
    <path d="${host.outfit === 'jacket' ? 'M-24-55L0 3L24-55Z' : host.outfit === 'shirt' ?
      'M-21-56L-29-34 0-45 29-34 21-56Z' : 'M-54-23H54V-15H-54Z'}" fill="#fff2da" stroke="none"/>
    <rect x="-14" y="-88" width="28" height="44" rx="14" fill="${tone}"/>
    <rect x="-37" y="-151" width="74" height="88" rx="36" fill="${tone}"/>
    ${host.hair === 'bare' ? '' : `<path fill="${hair}" d="M-37-106Q-51-159 0-159T37-106L28-132${host.hair === 'wave' ?
      'Q-10-104-29-132' : host.hair === 'crop' ? 'H-29' : 'q-10 17-19 0t-19 0t-19 0'}Z"/>`}
    <circle cx="-15" cy="-104" r="3"/><circle cx="15" cy="-104" r="3"/>
    ${host.glasses ? '<g fill="none"><circle cx="-15" cy="-104" r="12"/><circle cx="15" cy="-104" r="12"/><path d="M-3-104h6"/></g>' : ''}
    <path d="M-10-84Q0-75 10-84" fill="none"/></g>`;
}

// Original, lightweight vector stand-ins. No image provider or remote assets.
export function rehearsalArtwork(style: BoardStyle, color: string, host: BoardHost | null, width: number, height: number, index: number) {
  const [sky, light, mid, ink] = palettes[style];
  const colour = hex(color);
  const sun = 202 + index * 31;
  const city = ['blueprint', 'noir', 'monochrome'].includes(style);
  const orbit = style === 'orbit';
  const horizon = orbit ? `<g transform="rotate(-22 240 134)">
    <circle cx="240" cy="134" r="84" fill="${colour}"/><path d="M240 50a84 84 0 0 1 0 168q94-83 0-168" fill="${mid}"/>
    <ellipse cx="240" cy="134" rx="164" ry="36" fill="none" stroke="${light}" stroke-width="5"/></g>` :
    city ? Array.from({ length: 19 }, (_, i) => {
      const h = 60 + (i * 37 + index * 29) % 100;
      return `<rect x="${i * 26}" y="${233 - h}" width="25" height="${h}" fill="${ink}" stroke="${mid}"/>
        <path d="M${i * 26 + 8} ${244 - h}v${h - 24}m9 0v-${h - 24}" stroke="${light}" stroke-width="4" stroke-dasharray="5 6"/>`;
    }).join('') + `<path d="M0 221H480V270H0Z" fill="${ink}" stroke="${colour}" stroke-width="5"/>` :
    `<path d="M0 139L81 57 173 148 196 115 266 166 338 94 404 132 480 77V270H0Z" fill="${mid}"/>
    <path d="M0 177Q96 118 212 182T480 151V270H0Z" fill="${colour}"/>
    <path d="M0 179Q116 190 222 213T480 152V270H0Z" fill="${ink}"/>
    <path d="M0 188Q104 194 218 221T480 163M0 201Q104 210 218 238T480 186" fill="none" stroke="${light}" opacity=".5" stroke-width="2"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * 1.5}" height="${height * 1.5}" viewBox="0 0 480 270" preserveAspectRatio="xMidYMid slice">
    <rect width="480" height="270" fill="${sky}"/>
    <circle cx="${sun}" cy="90" r="54" fill="${light}"/>
    ${[60, 68, 76, 84].map((y, i) => `<path d="M${sun - 88 - i * 12} ${y}h${180 + i * 18}" stroke="${sky}" stroke-width="${i + 1}"/>`).join('')}
    <g transform="${index === 1 ? 'translate(480 0) scale(-1 1)' : index === 2 ? 'translate(-72 -45) scale(1.3)' : 'translate(0 0)'}">${horizon}</g>
    ${host ? presenter(host) : ''}
  </svg>`;
}

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Wrap by approximate glyph width. Fixed line heights, a minimum font size and
// a clipped safe area keep even unusually wide titles out of the test labels.
function rows(value: string, width: number, size: number) {
  const text = value.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]/gu, ' ').replace(/\s+/gu, ' ').trim();
  const result: string[] = [];
  const chars = Array.from(text);
  while (chars.length) {
    let n = 0, space = 0, used = 0;
    for (const letter of chars) {
      used += /[a-z0-9 ,.]/.test(letter) ? .67 : /[A-Z]/.test(letter) ? .83 : 1.08;
      if (used * size > width) break;
      if (letter === ' ') space = n + 1;
      n++;
    }
    result.push(escape(chars.splice(0, n < chars.length && space > n / 2 ? space : Math.max(1, n)).join('').trim()));
  }
  return result;
}

export function boardOverlay({ board, kit, version, edits, width, height }: Film, frame: number) {
  const at = frame / 24;
  const index = Math.floor(at / 10);
  const caption = board.captions === 'off' ? '' : boardCaption(board.scenes[index]!, at - index * 10);
  const heading = at < 3.5 ? board.title : at >= 26.5 ? board.outro : '';
  const color = hex(kit.color);
  const letter = { auto: 'DejaVu Sans', bold: 'DejaVu Sans', serif: 'DejaVu Serif', mono: 'DejaVu Sans Mono' }[board.lettering];
  const titleSize = heading.length > 36 ? 39 : 52;
  const title = rows(heading, width - 172, titleSize);
  const words = rows(caption, width - 152, 34);
  const capY = height - 112 - words.length * 45;
  const revision = edits.find(edit => Math.floor(edit.second / 10) === index);
  // Revisions mark the relevant scene without printing private notes, visual
  // prompts, research, identifiers or contact information on the review MP4.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <g font-family="DejaVu Sans" font-weight="bold" fill="#fffaf2">
    <rect width="${width}" height="69" fill="#122636"/>
    <rect width="12" height="69" fill="${color}"/>
    <text x="36" y="44" font-size="24" fill="#ffbc85">TEST VIDEO</text>
    <text x="${width - 36}" y="44" font-size="21" text-anchor="end">SCENE 0${index + 1} / 03   •   V${version}</text>
    <clipPath id="safe"><rect x="40" y="85" width="${width - 80}" height="${height - 185}"/></clipPath>
    <g clip-path="url(#safe)">
    ${title.length ? `<rect x="42" y="108" width="${width - 84}" height="${92 + title.length * (titleSize + 8)}" fill="#122636" opacity=".9" rx="12"/>
      <rect x="42" y="108" width="12" height="${92 + title.length * (titleSize + 8)}" fill="${color}"/>
      <text x="78" y="151" font-size="22">${rows(kit.name, width - 166, 22)[0] ?? ''}</text>
      ${title.map((line, i) => `<text x="78" y="${164 + titleSize + i * (titleSize + 8)}" font-size="${titleSize}" font-family="${letter}">${line}</text>`).join('')}` : ''}
    ${words.length && board.captions !== 'plain' ? `<rect x="42" y="${capY - 13}" width="${width - 84}" height="${words.length * 45 + 24}" fill="${board.captions === 'highlight' ? '#ffdf97' : '#122636'}" rx="10"/>` : ''}
    ${words.map((line, i) => `<text x="${width / 2}" y="${capY + i * 45 + 33}" font-size="34" text-anchor="middle"
      fill="${board.captions === 'highlight' ? '#102b35' : '#fffaf2'}" ${board.captions === 'plain' ? 'stroke="#102b35" stroke-width="2" paint-order="stroke"' : ''}>${line}</text>`).join('')}
    </g>
    <rect y="${height - 83}" width="${width}" height="83" fill="#122636"/>
    <text x="36" y="${height - 46}" font-size="19">SYNTHETIC TEST AUDIO</text>
    <text x="${width - 36}" y="${height - 46}" font-size="19" text-anchor="end">${revision ? 'REVISION AT ' + revision.second + 's' : 'LOCAL REHEARSAL'}</text>
    <rect x="36" y="${height - 27}" width="${width - 72}" height="8" rx="4" fill="${color}"/>
    </g></svg>`;
}

async function prepareFrames(dir: string, film: Film, signal: AbortSignal) {
  const png = async (name: string, svg: string) => {
    signal.throwIfAborted();
    await sharp(Buffer.from(svg)).png().toFile(join(dir, name));
  };
  const { board, kit, width, height } = film;
  for (let i = 0; i < 3; i++) {
    const host = board.scenes[i]!.host ? board.host : null;
    await png('art-' + i + '.png', rehearsalArtwork(board.style, kit.color, host, width, height, i));
  }
  // A prominent progress handle keeps a still shot visibly advancing even
  // on a phone. Its contrast is independent of the chosen brand colour.
  await png('marker.png', `<svg width="80" height="36" xmlns="http://www.w3.org/2000/svg">
    <rect width="80" height="36" rx="18" fill="#fffaf2"/>
    <path d="M35 9L49 18 35 27Z" fill="#122636"/></svg>`);
  // Rasterise only when a caption, heading or scene changes. The local list
  // contains only generated filenames and bounded durations, no customer data.
  const list = ['ffconcat version 1.0'];
  let prior = '', start = 0;
  for (let frame = 0; frame <= 720; frame++) {
    const svg = frame === 720 ? '' : boardOverlay(film, frame);
    if (svg === prior) continue;
    if (prior) {
      await png(`overlay-${start}.png`, prior);
      list.push(`file overlay-${start}.png`, `duration ${((frame - start) / 24).toFixed(6)}`);
    }
    prior = svg;
    start = frame;
  }
  await writeFile(join(dir, 'overlays.ffconcat'), list.join('\n') + '\n');
}

export async function boardPicture(dir: string, film: Film, signal: AbortSignal) {
  await prepareFrames(dir, film, signal);
  const { board, width, height } = film;
  // Three ten-second cameras. Hold the incoming frame for 17 frames under
  // each transition so the new camera starts exactly on its scene boundary.
  const blend = board.transition !== 'cut';
  const graph = board.scenes.map(({ shot, motion }, index) => {
    const base = shot === 'detail' ? 1.42 : shot === 'medium' ? 1.19 : 1;
    const move = motion === 'auto' ? (index === 1 ? 'pan' : 'push') : motion;
    const zoom = move === 'pan' ? '1.14' : move === 'push' ? '1+0.14*on/240' : '1';
    const x = move === 'pan' ? '(0.5-on/240)*0.11*iw/zoom' : '0';
    const hold = blend && index ? ',tpad=start=17:start_mode=clone' : '';
    return `[${index}:v]format=yuv444p,zoompan=z='${base}*(${zoom})':x='(iw-iw/zoom)/2+${x}':y='(ih-ih/zoom)/2':d=240:s=${width}x${height}:fps=24${hold}[s${index}]`;
  });
  if (blend) {
    const transition = board.transition === 'wipe' ? 'wiperight' : 'fade';
    graph.push(`[s0][s1]xfade=transition=${transition}:duration=0.708333:offset=9.291667[pair]`,
      `[pair][s2]xfade=transition=${transition}:duration=0.708333:offset=19.291667[film]`);
  } else graph.push('[s0][s1][s2]concat=n=3:v=1:a=0[film]');
  graph.push('[film]format=yuv420p[base]', '[3:v]settb=1/24[labels]', '[base][labels]overlay=0:0[marked]',
    `[marked][4:v]overlay=x=4+${width - 88}*t/30:y=${height - 41}`);
  return [
    ...[0, 1, 2].flatMap(i => ['-threads', '1', '-i', `art-${i}.png`]),
    '-threads', '1', '-protocol_whitelist', 'file', '-safe', '1', '-f', 'concat', '-i', 'overlays.ffconcat',
    '-threads', '1', '-i', 'marker.png', '-filter_complex', graph.join(';'), '-t', '30',
  ];
}
