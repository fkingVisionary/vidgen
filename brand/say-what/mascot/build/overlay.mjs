// Onion-skin overlay: align an SVG render to a raster reference by matching a box
// (e.g. the TV casing's outer contour) and blend the two, so proportion drift is visible.
// node overlay.mjs <ref.png> <refBox x,y,w,h> <in.svg> <svgBox x,y,w,h> <out.png> [scale=8] [pad=…]
//   refBox: casing box in reference pixels; svgBox: same box in SVG user units.
//   Output: three panels — reference (upscaled), overlay (ref 50% + svg 50%), svg — all aligned.
import { readFileSync, writeFileSync } from 'node:fs';
import { sharp } from './lib.mjs';
const [, , refPath, refBoxS, svgPath, svgBoxS, out, scaleS = '8', padS] = process.argv;
const [rx, ry, rw, rh] = refBoxS.split(',').map(Number);
const [sx, sy, sw, sh] = svgBoxS.split(',').map(Number);
const S = Number(scale(scaleS));
function scale(v) { return v; }
const pad = padS ? padS.split(',').map(Number) : [rw * 0.6, rh * 0.45, rw * 0.6, rh * 1.6]; // left, top, right, bottom in ref px
// crop window in reference pixels
const cx0 = Math.max(0, Math.round(rx - pad[0])), cy0 = Math.max(0, Math.round(ry - pad[1]));
const meta = await sharp(refPath).metadata();
const cx1 = Math.min(meta.width, Math.round(rx + rw + pad[2])), cy1 = Math.min(meta.height, Math.round(ry + rh + pad[3]));
const W = (cx1 - cx0) * S, H = (cy1 - cy0) * S;
const ref = await sharp(refPath).extract({ left: cx0, top: cy0, width: cx1 - cx0, height: cy1 - cy0 })
  .resize({ width: W, height: H, kernel: 'lanczos3' }).removeAlpha().png().toBuffer();
// svg scale so that svgBox width maps onto refBox width * S
const k = (rw * S) / sw;
const svg = readFileSync(svgPath, 'utf8');
const vb = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
const renderW = Math.round(vb[2] * k);
const art = await sharp(Buffer.from(svg), { density: 72 * k }).resize({ width: renderW }).png().toBuffer();
const am = await sharp(art).metadata();
// position: svg box left/top -> ref box left/top
let left = Math.round((rx - cx0) * S - sx * k), top = Math.round((ry - cy0) * S - sy * k);
// crop the art to the canvas
const ex = { left: Math.max(0, -left), top: Math.max(0, -top) };
ex.width = Math.min(am.width - ex.left, W - Math.max(0, left));
ex.height = Math.min(am.height - ex.top, H - Math.max(0, top));
const artC = await sharp(art).extract(ex).png().toBuffer();
const L = Math.max(0, left), T = Math.max(0, top);
const svgOnDark = await sharp({ create: { width: W, height: H, channels: 3, background: '#0B0B0E' } })
  .composite([{ input: artC, left: L, top: T }]).png().toBuffer();
// 50/50 blend: put svg at 50% alpha over the reference
const half = await sharp(artC).ensureAlpha().linear([1, 1, 1, 0.55], [0, 0, 0, 0]).png().toBuffer();
const blend = await sharp(ref).composite([{ input: half, left: L, top: T }]).png().toBuffer();
const gap = 16;
const sheet = await sharp({ create: { width: W * 3 + gap * 4, height: H + gap * 2, channels: 3, background: '#2a2a2a' } })
  .composite([{ input: ref, left: gap, top: gap }, { input: blend, left: W + gap * 2, top: gap }, { input: svgOnDark, left: W * 2 + gap * 3, top: gap }])
  .png().toBuffer();
writeFileSync(out, sheet);
console.log('overlay', out, W * 3 + gap * 4, H + gap * 2, 'k=', k.toFixed(4));
