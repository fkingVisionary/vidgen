import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The cut-out cartoon look's approved style anchors: the figure (a Dutch
 * merchant) and the set (a tavern) of the approved prototype, the hand every
 * cast picture of the look is drawn in. They are the owner's own drawings.
 * History & Economics (the placeholder name Say What? had, SW-015) was seeded
 * with them, and Say What? adopts them with the cartoon look (SW-021): each
 * channel's seed imports them into its own library.
 */
const ANCHOR_DIR = 'modules/animation/assets/history-economics';

/**
 * Where an anchor file is: beside this source file (development, tests), else under the working directory (the
 * bundled API runs from /app in the image, which copies modules/animation/assets).
 */
function anchorFile(name: string): string {
  const candidates = [fileURLToPath(new URL(`../../assets/history-economics/${name}`, import.meta.url)), join(process.cwd(), ANCHOR_DIR, name), join(process.cwd(), '../..', ANCHOR_DIR, name)];
  return candidates.find((c) => existsSync(c)) ?? candidates[0]!;
}

export const CARTOON_ANCHOR_FILES = {
  character: anchorFile('character-anchor.png'),
  set: anchorFile('set-anchor.png'),
} as const;
