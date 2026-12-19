import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { StorageProvider } from '@docengine/providers';
import sharp from 'sharp';
import { type FileProof, sidecar } from './billing-delivery-bytes.ts';
import { unavailable } from './studio-review-delivery.ts';

const run = promisify(execFile);

// Rehearsal frames contain private editorial notes. The downloadable cover must never reproduce those pixels.
const rehearsal = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <rect width="1280" height="720" fill="#102B35"/>
  <g fill="none" stroke-width="3"><circle cx="972" cy="357" r="258" stroke="#31545C"/>
    <circle cx="972" cy="357" r="203" stroke="#EFC86C"/><circle cx="972" cy="357" r="142" stroke="#4C7377"/></g>
  <circle cx="1114" cy="212" r="34" fill="#E46B49" stroke="#FAF7F1" stroke-width="10"/>
  <path d="M930 278L1054 357L930 436Z" fill="#F9F6EE"/>
  <g font-family="DejaVu Sans" font-weight="bold" fill="#F9F6EE">
    <rect x="78" y="94" width="259" height="59" rx="12" fill="#FFBC85"/>
    <text x="102" y="134" font-size="31" fill="#102B35">TEST VIDEO</text>
    <text x="72" y="335" font-size="87">Playback</text><text x="72" y="438" font-size="87">rehearsal</text>
  </g>
  <g fill="#43636B"><rect x="78" y="604" width="267" height="10" rx="5" fill="#FFA582"/>
    <rect x="362" y="604" width="267" height="10" rx="5"/><rect x="646" y="604" width="267" height="10" rx="5"/>
    <rect x="930" y="604" width="267" height="10" rx="5"/></g>
</svg>`);

async function frame(path: string, durationMs: number) {
  const { stdout } = await run(process.env.FFMPEG_PATH ?? 'ffmpeg', [
    '-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode',
    '-f', 'mov', '-protocol_whitelist', 'file', '-enable_drefs', '0', '-use_absolute_path', '0',
    '-ss', (durationMs * 0.00035).toFixed(3), '-threads', '1', '-i', path, '-map', '0:v:0', '-an', '-sn',
    '-filter_threads', '1', '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,thumbnail=12',
    '-frames:v', '1', '-map_metadata', '-1', '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
  ], { encoding: 'buffer', timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024 });
  if (!stdout.length) throw unavailable();
  return stdout;
}

/** A private, content-addressed sidecar, never registered as a raw media asset or given a public URL. */
export async function orderThumbnail(storage: StorageProvider, orderId: string, assetId: string, durationMs: number, path?: string): Promise<FileProof> {
  try {
    const image = path ? await frame(path, durationMs) : rehearsal;
    const png = await sharp(image).removeAlpha().png({ palette: true, colours: 256, effort: 3 }).toBuffer();
    const checksum = createHash('sha256').update(png).digest('hex');
    const key = 'orders/' + orderId + '/' + assetId + '/thumbnail-' + checksum + '.png';
    const digest = createHash('sha256').update(key).digest('hex');
    const id = [digest.slice(0, 8), digest.slice(8, 12), '8' + digest.slice(13, 16), 'a' + digest.slice(17, 20), digest.slice(20, 32)].join('-');
    if (!(await storage.head(key))) await storage.put(key, png, { contentType: 'image/png' });
    await sidecar(storage, key, png.length, checksum);
    return { id, key, size: png.length, checksum };
  } catch {
    throw unavailable();
  }
}
