// Presentation render: rasterise an SVG at a given width, add the boards' white "sticker" halo
// (raster dilation of the alpha channel) and composite on a background colour.
// The halo is a presentation effect only; it is NOT part of the master SVG.
// node present.mjs <in.svg> <out.png> <width> [bg=#0B0B0E] [haloPx=auto]
import { readFileSync, writeFileSync } from 'node:fs';
import { sharp } from './lib.mjs';
const [, , inp, out, widthArg, bg = '#0B0B0E', haloArg] = process.argv;
const width = Number(widthArg);
const svg = readFileSync(inp, 'utf8');
const vb = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
const density = (72 * width) / vb[2];
const art = await sharp(Buffer.from(svg), { density }).resize({ width }).png().toBuffer();
const { width: w, height: h } = await sharp(art).metadata();
const halo = Number(haloArg || Math.max(2, Math.round(width / 85)));
const pad = halo * 2;
const artPadded = await sharp(art).extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
const blurred = await sharp(artPadded).extractChannel(3).blur(halo * 0.6).png().toBuffer();
const mask = await sharp(blurred).threshold(6).extractChannel(0).toColourspace('b-w').png().toBuffer();
const white = await sharp({ create: { width: w + pad * 2, height: h + pad * 2, channels: 3, background: '#FFFFFF' } }).joinChannel(mask).png().toBuffer();
const outBuf = await sharp({ create: { width: w + pad * 2, height: h + pad * 2, channels: 3, background: bg } })
  .composite([{ input: white }, { input: artPadded }]).png().toBuffer();
writeFileSync(out, outBuf);
console.log('present', out, w + pad * 2, h + pad * 2);
