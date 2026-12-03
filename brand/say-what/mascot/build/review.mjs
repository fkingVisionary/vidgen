// Re-render the review sheets in brand/say-what/review/ from the current SVGs:
//   master_vs_reference, expressions_vs_reference (sheets.mjs), views_vs_reference (sheet_views.mjs),
//   poses_vs_reference (sheet_poses.mjs), brand_vs_reference (sheet_brand.mjs), overview (overview.mjs),
//   and mouths (sheet_mouths.mjs, the talking mouths; it writes its own JPEG).
// The full-size PNGs (and the extra legibility sheets heads_64, master_on_dark, master_64) stay in
// SHEETS (lib.mjs); the review folder gets JPEGs at most 1800 px wide, quality 82, on #1a1a1a.
// node review.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sharp, BUILD, SHEETS, REVIEW } from './lib.mjs';

mkdirSync(SHEETS, { recursive: true });
for (const script of ['sheets.mjs', 'sheet_views.mjs', 'sheet_poses.mjs', 'sheet_brand.mjs', 'overview.mjs', 'sheet_mouths.mjs']) {
  console.log(execFileSync('node', [script], { cwd: BUILD, stdio: ['ignore', 'pipe', 'inherit'] }).toString().trim());
}
for (const name of ['master_vs_reference', 'expressions_vs_reference', 'views_vs_reference', 'poses_vs_reference', 'brand_vs_reference', 'overview']) {
  const info = await sharp(join(SHEETS, `${name}.png`)).resize({ width: 1800, withoutEnlargement: true })
    .flatten({ background: '#1a1a1a' }).jpeg({ quality: 82, mozjpeg: true }).toFile(join(REVIEW, `${name}.jpg`));
  console.log(`review/${name}.jpg ${info.width}x${info.height} ${(info.size / 1024).toFixed(0)} KB`);
}
