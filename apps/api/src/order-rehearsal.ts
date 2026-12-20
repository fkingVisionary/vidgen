import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { BillingOrder, MediaAsset, Tx } from '@docengine/database';
import { buildAssetKey, fileStorage } from '@docengine/providers';
import sharp from 'sharp';
import type { AppContainer } from './container.ts';
import { saveMaster } from './order-media-qa.ts';
import { revisedBoard, type PartSource } from './order-part-revision.ts';
import { previousRehearsal } from './billing-delivery.ts';
import { cueAudio } from './order-cue-audio.ts';
import { boardPicture } from './order-board-rehearsal.ts';
import { Creative, Edits } from './order-creative.ts';
import { episodePicture, episodePictureInput } from './order-episode-rehearsal.ts';

const run = promisify(execFile);
const MAX_BYTES = 256 * 1024 * 1024;
const pendingUploads = new WeakMap<object, number>();
const PROVIDER = 'order-rehearsal';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// Only text nodes ever contain customer data. No interpolation into commands,
// filter graphs, paths, font names, links, markup or SVG attributes.
function lines(value: string) {
  const text = value.slice(0, 5000).normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\uFFFE\uFFFF]/gu, ' ').replace(/\s+/gu, ' ').trim();
  const rows: string[] = [];
  let remaining = Array.from(text);
  for (let i = 0; i < 5 && remaining.length; i++) {
    const width = 30;
    const split = remaining.slice(0, width).lastIndexOf(' ');
    const count = remaining.length > width && split > 16 ? split : width;
    const row = remaining.slice(0, count).join('').trim();
    remaining = remaining.slice(count);
    rows.push((row + (i === 4 && remaining.length ? '…' : '')).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
  }
  return rows;
}

async function panels(dir: string, order: BillingOrder, version: number, signal: AbortSignal) {
  const brief = order.brief.trim();
  const creative = order.creative && Creative.parse(order.creative);
  const edits = order.sceneEdits && Edits.parse(order.sceneEdits);
  const instructions = [order.revisionNotes, ...(edits || []).map(edit => edit.second + 's • ' + edit.note)].filter(Boolean).join(' ');
  const scenes = [
    ['Opening', brief, '#FFA582'],
    ['Visual style', creative ? [creative.kit.name, creative.kit.look, creative.kit.voice, order.style].filter(Boolean).join(' • ') : order.style, '#9CC9FF'],
    ['Story beat', (creative && creative.script) || brief.slice(Math.max(0, brief.length - 135)), '#EFC86C'],
    instructions
      ? ['Revision notes', instructions, '#A8E0B9']
      : ['Playback check', 'Check the moving marker and test tones before reviewing the production cut.', '#A8E0B9'],
  ] as const;
  const illustrations = [
    '<circle cx="975" cy="340" r="54"/><path d="M850 410 L920 350 L965 388 L1020 326 L1100 410 Z" fill="#123C45" stroke="#F9F6EE" stroke-width="5"/>',
    '<circle cx="940" cy="325" r="63"/><rect x="961" y="330" width="97" height="97" rx="18" fill="#ED8F70"/><path d="M879 416 L941 315 L1004 416 Z" fill="#F9F6EE"/>',
    [55, 99, 145, 74, 167, 117, 63].map((h, j) => `<rect x="${880 + j * 29}" y="${350 - h / 2}" width="16" height="${h}" rx="8"/>`).join(''),
    '<rect x="878" y="289" width="194" height="122" rx="18" fill="none" stroke="#F9F6EE" stroke-width="6"/><path d="M950 317 L1008 350 L950 383 Z"/>',
  ];
  for (const [i, [heading, copy, colour]] of scenes.entries()) {
    signal.throwIfAborted();
    const text = lines(copy).map((line, j) => `<text x="76" y="${298 + j * 52}" font-size="33">${line}</text>`).join('');
    const svg = `<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
      <rect width="1280" height="720" fill="#102B35"/>
      <g font-family="DejaVu Sans" fill="#F9F6EE">
        <rect x="72" y="55" rx="10" width="218" height="54" fill="#FFBC85"/>
        <text x="89" y="91" font-size="27" font-weight="bold" fill="#102B35">TEST VIDEO</text>
        <text x="318" y="91" font-size="23" fill="#B6D4D5">LOCAL REHEARSAL</text>
        <text x="1204" y="91" font-size="23" text-anchor="end">${order.kind}   /   V${version}</text>
        <text x="74" y="225" font-size="55" font-weight="bold" fill="${colour}">${heading}</text>
        <clipPath id="copy"><rect x="72" y="240" width="653" height="295"/></clipPath>
        <g clip-path="url(#copy)">${text}</g>
        <circle cx="975" cy="350" r="194" fill="#123C45" stroke="${colour}" stroke-width="3"/>
        <circle cx="975" cy="350" r="142" fill="none" stroke="#42616B" stroke-width="2"/>
        <g fill="${creative ? creative.kit.color : colour}">${illustrations[i]}</g>
        <text x="74" y="607" font-size="21" fill="#B6D4D5">STORYBOARD    0${i + 1}    /    04</text>
        <text x="1204" y="607" font-size="21" text-anchor="end" fill="#B6D4D5">SYNTHETIC TEST AUDIO</text>
        ${scenes.map((_, j) => `<rect x="${74 + 286 * j}" y="637" width="272" height="7" rx="3" fill="${i === j ? colour : '#43636B'}"/>`).join('')}
      </g></svg>`;
    await sharp(Buffer.from(svg)).png().toFile(join(dir, `panel-${i}.png`));
  }
  await sharp(Buffer.from('<svg width="68" height="68" xmlns="http://www.w3.org/2000/svg"><circle cx="34" cy="34" r="32" fill="#FCFAEF"/><circle cx="34" cy="34" r="21" fill="#E46B49"/></svg>')).png().toFile(join(dir, 'marker.png'));
}

// Resolve every source, price input and timing from the order and its
// last checked private master. The buyer cannot supply an asset or duration.
export async function planRehearsal(db: Tx, order: BillingOrder, version: number) {
  if (!order.revisionsUsed || order.kind !== 'EPISODE' || !order.creative) return {};
  const board = Creative.parse(order.creative).board;
  if (!board?.episode) return {};
  if (version !== order.revisionsUsed + 1 || order.fulfillmentMode !== 'rehearsal') throw new Error('Invalid rehearsal history.');
  const { partRevision, scriptRevision, guides } = await revisedBoard(db, order, board);
  const edit = partRevision ?? scriptRevision;
  if (!edit) return { board, guides };
  const kind = scriptRevision ? 'narration' : partRevision?.style ? 'artwork' : 'camera';
  const master = await previousRehearsal(db, order.id, version - 1, order.targetSeconds);
  const reuse: PartSource = { kind, index: edit.index, seconds: board.episode.parts[edit.index]!.seconds, master };
  return { board, guides, reuse };
}

/** Board samples play once. Legacy pictures and test audio loop independently
 * during muxing so AAC priming can never shift a later picture interval. */
async function encode(dir: string, seconds: number, signal: AbortSignal, board?: Parameters<typeof boardPicture>[1],
  reuse?: PartSource, guides?: number[]) {
  const ffmpeg = async (...args: string[]) => {
    signal.throwIfAborted();
    await run(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-hide_banner', '-nostdin', '-loglevel', 'error', '-filter_complex_threads', '1', '-filter_threads', '1', ...args],
      { cwd: dir, signal, timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 });
  };
  let videoInput: string[];
  if (board?.board.episode) {
    const input = episodePictureInput(board.board, board.kit.color, board.version);
    // Compile the revised openings for validation, but a script edit must
    // preserve every video packet, including the prior picture's version label.
    videoInput = reuse?.kind === 'narration'
      ? ['-f', 'mov', '-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0', '-i', 'previous.mp4']
      : await episodePicture(dir, input, signal, ffmpeg, reuse);
  } else {
    const picture = board ? await boardPicture(dir, board, signal) : [
      '-threads', '1', '-framerate', '1/4', '-i', 'panel-%d.png', '-threads', '1', '-i', 'marker.png',
      '-filter_complex', '[0:v]fps=24,format=yuv420p[base];[base][1:v]overlay=x=941+194*cos(PI*t/4):y=316+194*sin(PI*t/4)',
      '-t', '16',
    ];
    await ffmpeg(...picture, '-an', '-c:v', 'libx264', '-threads', '1', '-preset', 'veryfast', '-crf', '24', '-g', '96', '-bf', '0',
      '-pix_fmt', 'yuv420p', '-fs', '2097152', 'picture.mp4');
    videoInput = [...(board ? [] : ['-stream_loop', '-1']), '-i', 'picture.mp4'];
  }
  // Quiet, gently modulated A3 / E4 / A4 chord. 375 AAC frames at 24 kHz = 16 seconds.
  await ffmpeg('-f', 'lavfi', '-i', 'aevalsrc=(0.032*sin(440*PI*t)+0.018*sin(660*PI*t)+0.009*sin(880*PI*t))*(0.8+0.2*cos(PI*t/2)):s=24000:d=16',
    '-af', 'afade=t=in:d=0.08,afade=t=out:st=15.84:d=0.1', '-c:a', 'aac', '-b:a', '32k', '-threads', '1', '-frames:a', '375', '-f', 'adts', 'sound.aac');
  // Use the native caption clock for revised cue starts, even after a later
  // artwork revision. No words are spoken or embedded in the rehearsal clip.
  const guided = !!guides?.length && !!board?.board.episode;
  if (guided) await cueAudio(dir, board.board, guides, ffmpeg, signal);
  await ffmpeg(...videoInput, ...(guided ? ['-i', 'guided.aac'] : ['-stream_loop', '-1', '-i', 'sound.aac']),
    '-map', '0:v:0', '-map', '1:a:0', '-t', String(seconds), '-c', 'copy', '-bsf:a', 'aac_adtstoasc',
    // Picture labels can predate the timing guide. Label the actual preview
    // in players even when two different rewrites have identical cue times.
    ...(guided ? ['-map_metadata', '-1', '-map_chapters', '-1', '-metadata', 'title=Rehearsal timing guide v' + board.version] : []),
    '-fs', String(MAX_BYTES), '-movflags', '+faststart', 'test.mp4');
  const { stdout } = await run(process.env.FFPROBE_PATH ?? 'ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,duration,width,height,nb_frames', '-of', 'json', 'test.mp4'],
    { cwd: dir, signal, timeout: 15_000, maxBuffer: 8192 });
  const { streams } = JSON.parse(stdout) as { streams: { codec_type: string; duration: string; width?: number; height?: number; nb_frames?: string }[] };
  const video = streams.find(stream => stream.codec_type === 'video');
  if (board && (video?.width !== board.width || video.height !== board.height || Number(video.nb_frames) !== seconds * 24)) {
    throw new Error('Rehearsal frame check failed.');
  }
  for (const type of ['video', 'audio']) {
    const length = Number(streams.find(stream => stream.codec_type === type)?.duration);
    if (!Number.isFinite(length) || Math.abs(length - seconds) > 0.06) throw new Error('Rehearsal duration check failed.');
  }
  return join(dir, 'test.mp4');
}

function result(asset: MediaAsset) {
  if (!asset.checksumSha256 || !asset.sizeBytes || !asset.durationMs || !asset.isMock || asset.provider !== PROVIDER) {
    throw new Error('Invalid rehearsal asset.');
  }
  return { assetId: asset.id, checksum: asset.checksumSha256, sizeBytes: String(asset.sizeBytes), key: asset.storageKey, durationMs: asset.durationMs };
}

/** No pipeline jobs, render approvals or external generation calls. */
export async function renderRehearsal(c: AppContainer, order: BillingOrder, version: number, runId: string, signal: AbortSignal,
  plan: Awaited<ReturnType<typeof planRehearsal>> = {}) {
  signal.throwIfAborted();
  const seconds = order.targetSeconds;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 7200 || !Number.isSafeInteger(version) || version < 1 ||
      !(order.kind === 'EPISODE' || (order.kind === 'SAMPLE' && seconds === 30)) || !runId) throw new Error('Invalid rehearsal request.');
  const creative = order.creative ? Creative.parse(order.creative) : undefined;
  const { reuse } = plan;
  if (creative && plan.board) creative.board = plan.board;
  const episode = creative?.board?.episode;
  if (reuse && (!episode || episode.parts[reuse.index]?.seconds !== reuse.seconds || version < 2)) {
    throw new Error('Invalid rehearsal revision.');
  }
  if (creative?.board && (episode ? order.kind !== 'EPISODE' || seconds !== episode.minutes * 60 : order.kind !== 'SAMPLE')) {
    throw new Error('Invalid rehearsal request.');
  }
  const portrait = creative?.board && creative.board.format !== 'youtube';
  const dimensions = portrait ? { width: 720, height: 1280 } : { width: 1280, height: 720 };
  const storage = fileStorage(c.providers.storage);
  const fingerprint = sha256(JSON.stringify([order.id, order.kind, order.brief, order.style, order.revisionNotes, seconds, version, runId,
    ...(order.creative || order.sceneEdits ? [order.creative, order.sceneEdits] : []),
    ...(plan.board ? [plan.board, reuse?.index, reuse?.master.checksum] : []),
    ...(plan.guides ? [plan.guides] : [])]));
  const slug = 'test-video-' + fingerprint.slice(0, 40);
  const prior = await c.db.project.findUnique({ where: { slug }, select: { id: true, archivedAt: true, metadata: true } });
  if (prior && (!prior.archivedAt || (prior.metadata as { fingerprint?: string } | null)?.fingerprint !== fingerprint)) throw new Error('Rehearsal project mismatch.');
  const existing = prior && await c.db.mediaAsset.findFirst({ where: { projectId: prior.id, provider: PROVIDER, isMock: true } });
  if (existing && (await storage.head(existing.storageKey))?.size === Number(existing.sizeBytes)) return result(existing);
  const dir = await mkdtemp(join(tmpdir(), 'order-rehearsal-'));
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
    const board = creative?.board ? {
      ...dimensions, board: creative.board, kit: creative.kit, version,
      edits: order.sceneEdits ? Edits.parse(order.sceneEdits) : [],
    } : undefined;
    if (!board) await panels(dir, order, version, bounded);
    if (reuse) await saveMaster(storage, reuse.master, join(dir, 'previous.mp4'), bounded);
    const file = await encode(dir, seconds, bounded, board, reuse, plan.guides);
    const { size } = await stat(file);
    if (size <= 0 || size >= MAX_BYTES) throw new Error('Rehearsal exceeds the 256 MiB storage limit.');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file, { signal: bounded })) hash.update(chunk);
    const checksum = hash.digest('hex');
    if (existing && existing.checksumSha256 !== checksum) throw new Error('Cannot overwrite a different rehearsal on recovery.');
    const metadata = { rehearsal: true, orderId: order.id, version, runId, fingerprint };
    const project = prior ?? await c.db.project.upsert({
      where: { slug }, update: {},
      create: { slug, title: 'Test video • rehearsal', topic: 'Local order rehearsal', archivedAt: new Date(), metadata },
    });
    // A crash between the object PUT and the database insert must not
    // produce a second key or a second asset on retry (UUIDv8, SHA-256).
    const assetId = existing?.id ?? [fingerprint.slice(0, 8), fingerprint.slice(8, 12),
      '8' + fingerprint.slice(13, 16), 'a' + fingerprint.slice(17, 20), fingerprint.slice(20, 32)].join('-');
    const key = existing?.storageKey ?? buildAssetKey({ projectId: project.id, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
    bounded.throwIfAborted();
    // The mock retains every uploaded clip in memory. Reserve space across
    // overlapping uploads too, without listing a durable object store.
    if (storage.info.mock) {
      const held = (await storage.list('projects/')).reduce((n, item) => item.key === key ? n : n + item.size, 0);
      const pending = pendingUploads.get(storage) ?? 0;
      if (held + pending + size > MAX_BYTES) throw new Error('Mock storage reached its 256 MiB rehearsal limit.');
      pendingUploads.set(storage, pending + size);
    }
    try {
      const saved = await storage.putFile(key, file, { contentType: 'video/mp4', metadata: { sha256: checksum }, signal: bounded });
      if (saved.size !== size) throw new Error('Incomplete rehearsal upload.');
    } finally {
      if (storage.info.mock) pendingUploads.set(storage, (pendingUploads.get(storage) ?? size) - size);
    }
    if (existing) return result(existing);
    const asset = await c.db.mediaAsset.upsert({ where: { id: assetId }, update: {}, create: {
      id: assetId, projectId: project.id, kind: 'VIDEO_CLIP', mimeType: 'video/mp4', provider: PROVIDER, isMock: true,
      storageKey: key, sizeBytes: BigInt(size), checksumSha256: checksum, durationMs: seconds * 1000, ...dimensions, metadata,
    } });
    if (asset.checksumSha256 !== checksum || asset.storageKey !== key) throw new Error('Rehearsal identity mismatch.');
    return result(asset);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
