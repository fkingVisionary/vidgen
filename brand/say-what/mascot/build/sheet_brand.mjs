// brand_vs_reference.png: reference crops (left of each pair) next to our renders (right),
// all on the boards' near-black, with labels. This is the logo builder's review sheet (compare.mjs),
// carried over unchanged apart from its paths; the lockups use live text, so Montserrat must be
// installed for a faithful render (see ../../logo/SPEC_BRAND.md section 3).
// node sheet_brand.mjs [out.png]   (default: SHEETS/brand_vs_reference.png)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, LOGO as LOGO_DIR, REFERENCE, SHEETS } from './lib.mjs';
const LOGO = join(REFERENCE, 'logo_system_reference.png');
const APPS = join(REFERENCE, 'brand_applications_reference.png');
const BOARD = join(REFERENCE, 'SAY_WHAT_FINAL_WHITE_SCREEN_BRAND_BOARD.png');
const BG = '#0B0B0E';
const out = process.argv[2] || join(SHEETS, 'brand_vs_reference.png');
mkdirSync(SHEETS, { recursive: true });

const crop = async (p, l, t, w, h, H) => sharp(p).extract({ left: l, top: t, width: w, height: h }).resize({ height: H, kernel: 'lanczos3' }).png().toBuffer();
const ours = async (n, H, w) => {
  const fg = await sharp(readFileSync(join(LOGO_DIR, `${n}.svg`)), { density: 300 }).resize(w ? { width: w } : { height: H }).png().toBuffer();
  const m = await sharp(fg).metadata();
  return sharp({ create: { width: m.width, height: m.height, channels: 3, background: BG } }).composite([{ input: fg }]).png().toBuffer();
};
const stackV = async (bufs, gap) => {
  const ms = await Promise.all(bufs.map((b) => sharp(b).metadata()));
  const W = Math.max(...ms.map((m) => m.width)), H = ms.reduce((s, m) => s + m.height, 0) + gap * (bufs.length - 1);
  let y = 0; const comp = bufs.map((b, i) => { const c = { input: b, left: Math.round((W - ms[i].width) / 2), top: y }; y += ms[i].height + gap; return c; });
  return sharp({ create: { width: W, height: H, channels: 3, background: BG } }).composite(comp).png().toBuffer();
};
const label = (txt, w, size = 26, colour = '#FFD700') => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${size + 14}"><text x="0" y="${size}" font-family="Montserrat" font-weight="800" font-size="${size}" fill="${colour}">${txt}</text></svg>`);

const rows = [
  { title: 'STACKED (PRIMARY): logo_stacked.svg', pairs: [[await crop(LOGO, 30, 28, 265, 112, 330), await ours('logo_stacked', 330)]] },
  { title: 'HORIZONTAL: logo_horizontal.svg', pairs: [[await crop(LOGO, 32, 152, 240, 58, 200), await ours('logo_horizontal', 200)]] },
  { title: 'APP / AVATAR: icon_app.svg  &#183;  MONO / OVERLAY: icon_mono.svg  &#183;  PROFILE ICON: icon_profile.svg', pairs: [
    [await crop(LOGO, 34, 229, 92, 72, 300), await ours('icon_app', 300)],
    [await crop(LOGO, 160, 229, 92, 72, 300), await ours('icon_mono', 300)],
    [await crop(APPS, 1046, 32, 100, 88, 300), await ours('icon_profile', 300)]] },
  { title: 'WORDMARK + TAGLINE: logo_horizontal.svg over wordmark_tagline.svg (hero banner reference)', pairs: [
    [await crop(BOARD, 585, 25, 640, 190, 300), await stackV([await ours('logo_horizontal', 0, 760), await ours('wordmark_tagline', 0, 680)], 10)]] },
];
const pad = 24, gapPair = 16, gapGroup = 56;
const placed = []; let y = pad, W = 0;
for (const r of rows) {
  placed.push({ input: label(r.title, 1500), left: pad, top: y }); y += 44;
  let x = pad, rowH = 0;
  for (const [ref, me] of r.pairs) {
    for (const [i, b] of [ref, me].entries()) {
      const m = await sharp(b).metadata();
      placed.push({ input: label(i ? 'OURS (SVG)' : 'REFERENCE', 400, 18, i ? '#FFFFFF' : '#9AA0A6'), left: x, top: y });
      placed.push({ input: b, left: x, top: y + 28 });
      x += m.width + (i ? gapGroup : gapPair); rowH = Math.max(rowH, m.height + 28);
    }
  }
  W = Math.max(W, x - gapGroup + pad); y += rowH + pad * 1.5;
}
W = Math.max(W, 1500 + 2 * pad);
writeFileSync(out, await sharp({ create: { width: Math.round(W), height: Math.round(y), channels: 3, background: '#1a1a1a' } }).composite(placed.map((p) => ({ ...p, top: Math.round(p.top), left: Math.round(p.left) }))).png().toBuffer());
console.log('compare sheet', out, Math.round(W), Math.round(y));
