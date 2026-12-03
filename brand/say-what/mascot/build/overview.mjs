// overview.png: the consistency QA overview of the whole set, eight labelled rows:
//   1 master + turnaround views, 2 expression heads, 3 poses (all on white);
//   4-5 the logo and icon assets on near-black (the mono icon on grey);
//   6-8 everything at 64 px wide, enlarged x5 nearest-neighbour, on near-black and on white.
// Each row is laid out like `svgtool.mjs sheet` (20 px padding on #1a1a1a), then scaled to the sheet width.
// node overview.mjs [out.png]   (default: SHEETS/overview.png)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, MASCOT, HEADS, VIEWS, POSES_DIR, LOGO, SHEETS } from './lib.mjs';

const out = process.argv[2] || join(SHEETS, 'overview.png');
mkdirSync(SHEETS, { recursive: true });
const BG = '#1a1a1a', DARK = '#0B0B0E', WHITE = '#FFFFFF', GREY = '#6B6F78';
const WIDTH = 2400, MARGIN = 25, PAD = 20, LABEL = 40, GAP = 40;

const FRONT = join(MASCOT, 'mascot_front.svg');
const VIEW = ['mascot_three_quarter', 'mascot_side', 'mascot_back'].map((n) => join(VIEWS, `${n}.svg`));
const HEAD = ['neutral', 'thinking', 'shocked', 'excited', 'skeptical', 'investigating'].map((n) => join(HEADS, `head_${n}.svg`));
const POSE = ['presenting', 'shrug_laugh', 'reading_question', 'investigating', 'shocked'].map((n) => join(POSES_DIR, `pose_${n}.svg`));
const logo = (n) => join(LOGO, `${n}.svg`);

const flatten = async (art, bg) => {
  const m = await sharp(art).metadata();
  return sharp({ create: { width: m.width, height: m.height, channels: 3, background: bg } }).composite([{ input: art }]).png().toBuffer();
};
// An SVG rasterised to a given height, flattened on bg.
async function tile(svgPath, height, bg) {
  const s = readFileSync(svgPath, 'utf8');
  const [, , vw, vh] = s.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  const w = Math.round((height * vw) / vh);
  return flatten(await sharp(Buffer.from(s), { density: (72 * w) / vw }).resize({ width: w }).png().toBuffer(), bg);
}
// A 64 px wide render, flattened on bg, enlarged x5 nearest-neighbour.
async function px64(svgPath, bg) {
  const small = await sharp(readFileSync(svgPath), { density: 300 }).resize({ width: 64 }).png().toBuffer();
  const m = await sharp(small).metadata();
  return sharp(await flatten(small, bg)).resize({ width: m.width * 5, kernel: 'nearest' }).png().toBuffer();
}
// Tiles side by side, top-aligned, PAD around and between, on BG.
async function row(bufs) {
  const ms = await Promise.all(bufs.map((b) => sharp(b).metadata()));
  const W = ms.reduce((n, m) => n + m.width + PAD, PAD), H = Math.max(...ms.map((m) => m.height)) + 2 * PAD;
  let x = PAD;
  const comp = bufs.map((b, i) => { const c = { input: b, left: x, top: PAD }; x += ms[i].width + PAD; return c; });
  return sharp({ create: { width: W, height: H, channels: 3, background: BG } }).composite(comp).png().toBuffer();
}

const sections = [
  ['1 Master front + turnaround views: front | three-quarter | side | back (on white)',
    await row(await Promise.all([FRONT, ...VIEW].map((p) => tile(p, 700, WHITE))))],
  ['2 Expression heads: neutral | thinking | shocked | excited | skeptical | investigating (on white)',
    await row(await Promise.all(HEAD.map((p) => tile(p, 420, WHITE))))],
  ['3 Poses: presenting | shrug-laugh | reading-question | investigating | shocked (on white)',
    await row(await Promise.all(POSE.map((p) => tile(p, 700, WHITE))))],
  ['4 Brand: app icon | profile icon | mono icon (on grey) | stacked logo (live text) | stacked logo (outlined) - on #0B0B0E',
    await row([await tile(logo('icon_app'), 300, DARK), await tile(logo('icon_profile'), 300, DARK), await tile(logo('icon_mono'), 300, GREY),
      await tile(logo('logo_stacked'), 300, DARK), await tile(logo('outlined/logo_stacked'), 300, DARK)])],
  ['5 Brand: horizontal logo | tagline (on #0B0B0E)',
    await row([await tile(logo('logo_horizontal'), 160, DARK), await tile(logo('wordmark_tagline'), 160, DARK)])],
  ['6 64 px wide, enlarged x5 nearest-neighbour, on #0B0B0E: master, 3/4, side, back, 5 poses',
    await row(await Promise.all([FRONT, ...VIEW, ...POSE].map((p) => px64(p, DARK))))],
  ['7 64 px wide, x5 nearest, on #0B0B0E: 6 heads, app, profile, mono',
    await row(await Promise.all([...HEAD, logo('icon_app'), logo('icon_profile'), logo('icon_mono')].map((p) => px64(p, DARK))))],
  ['8 64 px wide, x5 nearest, on white: master, views, poses',
    await row(await Promise.all([FRONT, ...VIEW, ...POSE].map((p) => px64(p, WHITE))))],
];

const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const text = (x, y, size, weight, fill, t) => `<text x="${x}" y="${y}" font-family="Inter" font-weight="${weight}" font-size="${size}" fill="${fill}">${esc(t)}</text>`;
const inner = WIDTH - 2 * MARGIN;
const comps = [];
const texts = [text(MARGIN, 57, 34, 700, '#F2F2F2', 'Say What? mascot set - consistency QA overview (renders of brand/say-what via mascot/build/overview.mjs)')];
let y = 94;
for (const [label, img] of sections) {
  texts.push(text(MARGIN, y + 26, 26, 600, '#FFD700', label));
  const scaled = await sharp(img).resize({ width: inner }).png().toBuffer();
  const m = await sharp(scaled).metadata();
  comps.push({ input: scaled, left: MARGIN, top: y + LABEL });
  y += LABEL + m.height + GAP;
}
const H = y - GAP + 48;
comps.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${H}">${texts.join('')}</svg>`), left: 0, top: 0 });
writeFileSync(out, await sharp({ create: { width: WIDTH, height: H, channels: 3, background: BG } }).composite(comps).png().toBuffer());
console.log('overview', out, WIDTH, H);
