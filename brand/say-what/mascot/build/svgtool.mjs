// Usage:
//   node svgtool.mjs render <in.svg> <out.png> [width]            -> rasterise an SVG (transparent background)
//   node svgtool.mjs sheet <out.png> <height> <img1> <img2> ...    -> side-by-side sheet of images (PNG/SVG), each scaled to <height>, on #1a1a1a
//   node svgtool.mjs onbg <in.svg|png> <out.png> <hexcolour> [width] -> composite onto a solid background colour
import { readFileSync, writeFileSync } from 'node:fs';
import { sharp } from './lib.mjs';
const [, , cmd, ...a] = process.argv;
const load = async (p, height) => {
  const buf = readFileSync(p);
  let img = p.endsWith('.svg') ? sharp(buf, { density: 300 }) : sharp(buf);
  if (height) img = img.resize({ height: Number(height), fit: 'inside' });
  return img.png().toBuffer();
};
if (cmd === 'render') {
  const [inp, out, width] = a;
  let img = sharp(readFileSync(inp), { density: 300 });
  if (width) img = img.resize({ width: Number(width) });
  writeFileSync(out, await img.png().toBuffer());
  console.log('rendered', out);
} else if (cmd === 'sheet') {
  const [out, height, ...imgs] = a;
  const bufs = await Promise.all(imgs.map((p) => load(p, height)));
  const metas = await Promise.all(bufs.map((b) => sharp(b).metadata()));
  const pad = 20;
  const W = metas.reduce((n, m) => n + (m.width ?? 0) + pad, pad);
  const H = Number(height) + pad * 2;
  let x = pad;
  const layers = bufs.map((b, i) => { const l = { input: b, left: x, top: pad }; x += (metas[i].width ?? 0) + pad; return l; });
  writeFileSync(out, await sharp({ create: { width: W, height: H, channels: 3, background: '#1a1a1a' } }).composite(layers).png().toBuffer());
  console.log('sheet', out, W, H);
} else if (cmd === 'onbg') {
  const [inp, out, colour, width] = a;
  let fg = await load(inp);
  if (width) fg = await sharp(fg).resize({ width: Number(width) }).png().toBuffer();
  const m = await sharp(fg).metadata();
  writeFileSync(out, await sharp({ create: { width: m.width, height: m.height, channels: 3, background: colour } }).composite([{ input: fg }]).png().toBuffer());
  console.log('onbg', out);
} else {
  console.error('unknown command'); process.exit(1);
}
