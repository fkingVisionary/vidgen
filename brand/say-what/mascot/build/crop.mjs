// Crop + upscale helper for studying raster references.
// node crop.mjs <in.png> <out.png> <x> <y> <w> <h> <scale>
import { readFileSync, writeFileSync } from 'node:fs';
import { sharp } from './lib.mjs';
const [, , inp, out, x, y, w, h, scale] = process.argv;
const s = Number(scale || 1);
const buf = await sharp(readFileSync(inp))
  .extract({ left: +x, top: +y, width: +w, height: +h })
  .resize({ width: Math.round(+w * s), kernel: 'lanczos3' })
  .png().toBuffer();
writeFileSync(out, buf);
console.log('crop', out);
