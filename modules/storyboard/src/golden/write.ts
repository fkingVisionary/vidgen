import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goldenCases } from './cases.ts';

/**
 * Writes history-economics.json from the code as it stands. It was run once,
 * before the channel profile reached the storyboard prompts; run it again only
 * for a deliberate change to the History & Economics channel's prompts (and
 * say so in the commit), never to make the golden test pass.
 */
const here = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(here, 'history-economics.json'), `${JSON.stringify(goldenCases(), null, 2)}\n`);
