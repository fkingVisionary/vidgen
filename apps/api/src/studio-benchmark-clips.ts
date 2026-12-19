/** Original synthetic stimuli, independent of the production editor and all providers.
 * Do not give this file or the answer key to the system being tested. */
import { execFile } from 'node:child_process';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';

const fps = 12;
const seconds = 6;
const frames = fps * seconds;
const audioHz = 24_000;
export const clipDurationMs = seconds * 1000;

type Scene = {
  line: string;
  direction: string;
  speaker?: boolean;
  feature?: 'new-face' | 'remove-lamp' | 'night' | 'dusk' | 'late' | 'still' | 'freeze'
    | 'coat' | 'replay' | 'sail' | 'chapter' | 'mountain' | 'blue';
};

const portrait = { line: 'Captain Fern stood on deck watching the sea.', direction: 'Track Captain Fern through one continuous shot.' };
const lantern = { line: 'The signal lantern stayed on the rail until the ship returned.', direction: 'Keep the light on the rail in view throughout.' };
const dialogue = { line: 'One bell. Two bells. Three bells. Here we go.', direction: 'Captain Fern speaks directly to camera.', speaker: true };
const coat = { line: 'She waited for the tide to turn.', direction: 'One continuous shot of Captain Fern in her yellow coat.' };
const crossing = { line: 'A single sailboat crossed the bay from left to right.', direction: 'Show one crossing in real time.' };
const colour = { line: 'The red lamp glows beside the captain.', direction: 'Illustrate the narration in one shot.' };
const continuous = { line: 'The captain watches the bay in the afternoon sunlight.', direction: 'Stay at the harbour in daylight for this entire beat.' };

const scenes: Record<string, Scene> = {
  c01: portrait,
  c02: { ...lantern, feature: 'remove-lamp' },
  c03: { line: 'She waited at the dock. Hours later it was dark.', direction: 'Cut to night at three seconds.', feature: 'night' },
  c04: { ...dialogue, feature: 'late' },
  c05: { line: 'It was the only postcard she kept.', direction: 'Hold a motionless postcard of the captain for the full shot.', feature: 'still' },
  c06: { ...coat, feature: 'coat' },
  c07: { ...crossing, feature: 'replay' },
  c08: colour,
  c09: { line: 'Story two ends at the docks. Story three begins in the mountains.', direction: 'Cut to a new anthology story at three seconds.', feature: 'chapter' },
  c10: { ...portrait, feature: 'new-face' },
  c11: lantern,
  c12: { ...continuous, feature: 'dusk' },
  c13: dialogue,
  c14: { line: 'The waves rolled all afternoon as she waved to the sailors.', direction: 'Show continuous waving and water movement for six seconds.', feature: 'freeze' },
  c15: coat,
  c16: { ...crossing, feature: 'sail' },
  c17: { ...colour, feature: 'blue' },
  c18: { ...continuous, feature: 'mountain' },
};

export function sceneFor(id: string): Scene {
  const scene = scenes[id];
  if (!scene || !/^c\d\d$/.test(id)) throw new Error('No fixture for this case.');
  return scene;
}

// Speech envelope in one 83 ms frame. Only the two direct-to-camera scenes animate lips.
export function mouthHeight(pcm: Buffer, frame: number) {
  if (frame < 0) return 1;
  const n = audioHz / fps;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += pcm.readInt16LE(2 * (frame * n + i)) ** 2;
  return Math.min(12, 1 + Math.round(Math.sqrt(sum / n) / 170));
}

function landscape(night: boolean, mountain: boolean, t: number) {
  const sky = night ? '#1e315f' : mountain ? '#92cacf' : '#f7d3a7';
  const water = night ? '#233d5a' : '#287d8c';
  const crest = Math.round(10 * Math.cos(t * 4));
  return `<rect width="480" height="270" fill="${sky}"/>
    <circle cx="381" cy="65" r="33" fill="${night ? '#e4eafd' : '#ff925d'}"/>
    ${night ? '<circle cx="393" cy="55" r="30" fill="#1e315f"/>' : ''}
    <path fill="#fff" opacity=".7" transform="translate(${t * 5} 0)" d="M24 74 q7 -15 22 -8 q17 -26 42 1 q20 -2 20 7 Z"/>
    ${mountain ? `<path fill="#51698a" d="M0 130L82 24L165 133L250 65L329 142L403 30L480 155V270H0Z"/>
      <path fill="#fff" d="M39 80L82 24L129 86L80 63ZM361 94L403 30L446 99L406 76Z"/>
      <path fill="#d2e6ed" d="M0 150 Q100 190 200 164 T480 160 V270H0Z"/>` :
      `<path fill="#315367" d="M0 135Q85 94 167 142L289 142Q400 91 480 134V150H0Z"/>
      <path fill="#fff6db" d="M46 131L54 85H70L78 131Z"/><path fill="#bc4933" d="M44 88L62 73L80 88ZM49 108H75V118H49Z"/>
      <rect y="141" width="480" height="130" fill="${water}"/>
      <g stroke="#a4d4d3" stroke-width="3" opacity=".75" transform="translate(${crest} 0)">
        <path d="M-20 168q20 4 40 0t40 0t40 0M286 156h55M350 188q20 4 40 0t40 0t40 0M15 190h70M70 217h70"/>
      </g>`}`;
}

function captain(other: boolean, coat: string, t: number, mouth: number) {
  const face = other ? '#a76148' : '#f9b886';
  const outline = '#192d46';
  const wave = 14 * Math.sin(t * 5);
  const hair = other ? '#472636' : '#c44e37';
  return `<g transform="translate(174 ${128 + Math.round(Math.sin(t * 3) * 3)})" stroke="${outline}" stroke-width="4">
    <path d="M-41 144V75Q-8 39 25 58Q51 64 56 87V162H-41" fill="${coat}"/>
    <g transform="rotate(${wave} -32 84)" stroke-linecap="round">
      <path d="M-34 81L-80 99L-103 63" fill="none" stroke-width="32"/>
      <path d="M-34 81L-80 99L-103 63" fill="none" stroke-width="24" stroke="${coat}"/>
      <ellipse cx="-111" cy="49" rx="13" ry="19" fill="${face}"/>
    </g>
    <path d="M-13 61L10 84L26 60M10 84V146" fill="none"/>
    <circle cy="100" cx="25" r="3" fill="white"/><circle cy="122" cx="25" r="3" fill="white"/>
    <circle r="53" fill="${hair}"/>
    <ellipse cy="3" rx="45" ry="48" fill="${face}"/>
    <path d="M-45 -31 Q-25 -69 37 -44L47 -20L-21 -23L-45 -5Z" fill="${hair}"/>
    <path d="M-47 -35Q-71 -72 -24 -76Q23 -89 46 -61L42 -35Z" fill="#fff6db"/>
    <path d="M-47 -36H42Q70 -15 38 -23H-42Z" fill="#243f5b"/>
    <circle cy="-54" r="8" fill="#fdbd48"/>
    ${other ? '<path d="M-47 5Q0 55 47 5Q40 70 0 65Q-40 70 -47 5" fill="#472636"/><g fill="none"><circle cx="-18" r="14"/><circle cx="18" r="14"/><path d="M-4 0H4"/></g>' : ''}
    <g fill="${outline}" stroke="none"><circle cx="-18" r="5"/><circle cx="18" r="5"/>
      <ellipse cy="27" rx="11" ry="${mouth}"/></g>
  </g>`;
}

export function drawFrame(scene: Scene, index: number, pcm: Buffer) {
  const mode = scene.feature;
  const frame = mode === 'still' ? 0 : mode === 'freeze' ? Math.min(index, fps) : mode === 'replay' ? index % (frames / 2) : index;
  const t = frame / fps;
  const second = frame >= frames / 2;
  const night = second && (mode === 'night' || mode === 'dusk');
  const mountain = second && (mode === 'chapter' || mode === 'mountain');
  const title = mode === 'chapter' ? (second ? 'STORY 03' : 'STORY 02') : mode === 'night' && second ? 'HOURS LATER' : null;
  const coat = second && mode === 'coat' ? '#963bd1' : '#ffca47';
  const light = mode === 'blue' ? '#235df2' : '#ef343b';
  const mouth = scene.speaker ? mouthHeight(pcm, mode === 'late' ? frame - 8 : frame) : 1;
  const travel = frame / (mode === 'replay' ? frames / 2 : frames);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270">
    ${landscape(night, mountain, t)}
    <path d="M0 230H480V270H0Z" fill="#885140"/><rect y="225" width="480" height="13" fill="#ce8b61"/>
    ${mode === 'sail' || mode === 'replay' ? `<g transform="translate(${travel * 590 - 55} 171)">
      <path d="M-43 -6H43L27 11H-28Z" fill="#623926"/>
      <path d="M0 -11H-39L0 -71ZM7 -11H36L7 -58Z" fill="#fff9ef"/>
      <path d="M0 -71L-28 -73L0 -87Z" fill="#e14737"/></g>` :
      `${captain(second && mode === 'new-face', coat, t, mouth)}
      ${mode === 'remove-lamp' && second ? '' :
        `<g transform="translate(350 195)" stroke="#192d46" stroke-width="5">
          <circle cy="-34" r="17" fill="none"/><rect x="-24" y="-29" width="48" height="53" rx="9" fill="${light}"/>
          <path d="M-32 -26H32M-27 27H27" stroke-width="10"/><path d="M-12 10V-14" stroke="#fff" opacity=".6"/>
        </g>`}`}
    ${title ? `<rect x="283" y="16" width="175" height="32" rx="5" fill="#162f49"/>
      <text x="370" y="38" font-family="DejaVu Sans" font-weight="bold" font-size="17" fill="white" text-anchor="middle">${title}</text>` : ''}
  </svg>`;
}

const execute = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const options = { timeout: 45_000, killSignal: 'SIGKILL', encoding: 'buffer' } as const;
const quiet = ['-nostdin', '-n', '-v', 'error', '-filter_threads', '1'];

export async function speech(line: string) {
  // Only built-in, punctuation-limited scripts can reach the local flite filter.
  if (!/^[a-zA-Z .]+$/.test(line)) throw new Error('Invalid fixture script.');
  const { stdout } = await execute(ffmpeg, [...quiet, '-f', 'lavfi', '-i', `flite=text='${line}':voice=slt`,
    '-af', 'adelay=350:all=1,apad', '-t', String(seconds), '-ar', String(audioHz), '-ac', '1', '-f', 's16le', 'pipe:1'], options);
  if (stdout.length !== seconds * audioHz * 2) throw new Error('Incomplete fixture audio.');
  return stdout;
}

async function* pixels(scene: Scene, pcm: Buffer) {
  for (let i = 0; i < frames; i++) {
    yield await sharp(Buffer.from(drawFrame(scene, i, pcm))).removeAlpha().raw().toBuffer();
  }
}

export async function renderClip(dir: string, id: string) {
  const scene = sceneFor(id);
  const pcm = await speech(scene.line);
  const audio = join(dir, id + '.pcm');
  await writeFile(audio, pcm, { mode: 0o600, flag: 'wx' });
  try {
    const task = execute(ffmpeg, [...quiet, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', '480x270', '-r', String(fps),
      '-i', 'pipe:0', '-f', 's16le', '-ar', String(audioHz), '-ac', '1', '-i', audio, '-c:a', 'aac', '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p', '-threads', '1', '-crf', '19', '-preset', 'veryfast', '-fflags', '+bitexact',
      '-movflags', '+faststart', join(dir, id + '.mp4')], options);
    await Promise.all([task, pipeline(pixels(scene, pcm), task.child.stdin!)]);
  } finally {
    await unlink(audio);
  }
}
