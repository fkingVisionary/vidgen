import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagingCases } from './staging.ts';

/**
 * Writes history-economics-staging.json from the code as it stands. It was run
 * once, at e1bb416 (before the review fixes of Stage 2B); run it again only for
 * a deliberate change to how the History & Economics channel is staged, cast
 * or priced (and say so in the commit), never to make the golden test pass.
 */
const here = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(here, 'history-economics-staging.json'), `${JSON.stringify(stagingCases(), null, 2)}\n`);
