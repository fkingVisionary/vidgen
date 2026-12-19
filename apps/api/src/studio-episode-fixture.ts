import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { episodeTemplate, type EpisodeStory } from '@docengine/core';
import sharp from 'sharp';
import { execute, marker } from './studio-episode-media.ts';

// Entirely local vector test media. Only the fixed built-in plan can reach
// the renderer, never the chapter names, paths or references from a JSON file.
export function fixturePlan(baseline?: string) {
  const plan = episodeTemplate();
  plan.source = 'demo';
  plan.episodeId = 'fixture-harbour';
  plan.version = baseline ? 'cut-2' : 'cut-1';
  if (baseline) plan.revision = { version: 'cut-1', sha256: baseline };
  return plan;
}

function coat(i: number, revised: boolean) {
  return !revised && i === 2 ? 'purple coat' : 'yellow coat';
}

export function fixtureObservation(story: EpisodeStory, i: number, revised: boolean) {
  return {
    cutMs: story.startMs, audioCueMs: story.startMs, visualCueMs: story.startMs,
    appearances: story.appearances.map(a => ({ atMs: a.atMs, character: a.character, observed: coat(i, revised) })),
  };
}

const skies = ['#ffdfac', '#bed7fc', '#f6b6ab', '#bde1dd', '#98a5e6'];

// Fern rocks in her boat opposite a moving beacon. Four-second cycles
// make a complete 30-minute decode cheap without generating 10,800 stills.
function frame(i: number, title: string, n: number, revised: boolean) {
  const a = 2 * Math.PI * n / 24;
  const yellow = coat(i, revised) === 'yellow coat';
  const sparks = Array.from({ length: 8 }, (_, k) =>
    `<path d="M${k * 50 - 22 + Math.round(Math.cos(a + k) * 9)} ${129 + k % 3 * 13}h19"/>`).join('');
  const background = [
    '<path d="M211 124L219 73H236L244 124Z" fill="#fff"/><path d="M213 74L228 61L242 74ZM216 89H239V99H216Z" fill="#de5f4d"/>',
    '<path d="M196 93H269L254 110H205Z" fill="#954453"/><path d="M230 44L230 90H203ZM235 62L235 90H252Z" fill="white"/>',
    '<path d="M162 114L225 39L296 114Z" fill="#537087"/><path d="M198 71L225 39L251 68L222 58Z" fill="white"/>',
    '<path d="M169 111Q217 56 263 111M215 111V53M248 111V78" fill="none" stroke="#d07660" stroke-width="6"/>',
    '<path d="M171 111V82H209V111H215V64H248V111H253V85H278V111Z" fill="#405378"/><path d="M211 65L231 50L253 65Z" fill="#ff9d78"/>',
  ];
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">
    <rect width="320" height="180" fill="${skies[i]}"/>
    <circle cx="${266 - i * 12}" cy="57" r="19" fill="#fffbce"/>
    <path d="M0 93Q52 65 111 99T261 93T320 89V125H0Z" fill="#628594"/>
    ${background[i]}
    <path d="M0 110H320V180H0Z" fill="#196b83"/>
    <g stroke="#a5ded9" stroke-width="3" stroke-linecap="round">${sparks}</g>
    <g transform="translate(86 ${97 + 4 * Math.sin(a)}) rotate(${4 * Math.cos(a)})" stroke="#132944" stroke-width="3" stroke-linejoin="round">
      <path d="M-32 38Q-35 6 0 6Q35 6 32 38Z" fill="${yellow ? '#ffcf33' : '#8f51dc'}"/>
      <path d="M-14 14L0 26L14 14M0 26V36" fill="none"/>
      <circle cy="-7" r="23" fill="#f3ad83"/>
      <path d="M-23 -12Q-24 4 -17 9L-22 7Z" fill="#162c4e"/>
      <path d="M-24 -18Q-39 -35 -17 -39Q0 -47 17 -39Q39 -35 24 -18Z" fill="white"/>
      <path d="M-24 -18H27Q34 -13 23 -12H-24Z" fill="#1c496a"/>
      <circle cy="-29" r="5" fill="#ffce3d"/>
      <path d="M-7 -4V-1M9 -4V-1M-3 6Q0 9 4 6" fill="none" stroke-linecap="round"/>
      <path d="M-66 33L72 33L49 56H-44Z" fill="#e97461"/>
      <path d="M-63 38H67" stroke="white"/>
    </g>
    <rect width="320" height="28" fill="#132944"/>
    <g font-family="DejaVu Sans" font-weight="bold" fill="white">
      <text x="10" y="19" font-size="14">0${i + 1}  /  ${title}</text>
      <text x="309" y="18" text-anchor="end" font-size="10" fill="#ffdd71">SYNTHETIC TEST</text>
    </g>
  </svg>`);
}

export async function renderFixture(dir: string, revised: boolean) {
  const plan = fixturePlan();
  const scratch = await mkdtemp(join(dir, 'loops-'));
  const mp4 = join(dir, 'master.mp4');
  const head = ['-hide_banner', '-nostdin', '-n', '-threads', '1', '-filter_threads', '1'];
  try {
    const list = ['ffconcat version 1.0'];
    const chapters = [';FFMETADATA1', 'comment=' + marker];
    for (const [i, story] of plan.stories.entries()) {
      for (let n = 0; n < 24; n++) {
        const png = await sharp(frame(i, story.title, n, revised)).png().toBuffer();
        await writeFile(join(scratch, `${i}-${n}.png`), png, { flag: 'wx', mode: 0o600 });
      }
      await execute('ffmpeg', [
        ...head, '-framerate', '6', '-i', join(scratch, i + '-%d.png'),
        '-an', '-c:v', 'libx264', '-threads:v', '1', '-pix_fmt', 'yuv420p', '-crf', '18',
        '-tune', 'zerolatency', '-preset', 'veryfast', join(scratch, i + '.mp4'),
      ], () => {});
      for (let cycle = 0; cycle < 90; cycle++) list.push(`file ${i}.mp4`);
      chapters.push('[CHAPTER]', 'TIMEBASE=1/1000', 'START=' + story.startMs, 'END=' + (story.startMs + 360_000), 'title=' + story.title);
    }
    const concat = join(scratch, 'sequence.ffconcat');
    const metadata = join(scratch, 'chapters.ffmeta');
    await writeFile(concat, list.join('\n') + '\n', { flag: 'wx' });
    await writeFile(metadata, chapters.join('\n') + '\n', { flag: 'wx' });
    // Each cut has a distinct tone and short synchronisation pip.
    const tones = 'aevalsrc=0.028*sin(2*PI*(190+30*floor(t/360))*t)+0.14*sin(2*PI*880*t)*lt(mod(t\\,360)\\,0.2):s=16000:d=1800';
    await execute('ffmpeg', [
      ...head, '-protocol_whitelist', 'file', '-f', 'concat', '-safe', '1', '-i', concat,
      '-f', 'lavfi', '-i', tones, '-f', 'ffmetadata', '-i', metadata,
      '-map', '0:v:0', '-map', '1:a:0', '-map_metadata', '2', '-map_chapters', '2',
      '-c:v', 'copy', '-c:a', 'aac', '-threads:a', '1', '-b:a', '24k', mp4,
    ], () => {});
    return mp4;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
