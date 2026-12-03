// Shared paths, the repository's own sharp, and a small XML well-formedness check for the
// Say What? mascot build, verify and review-sheet scripts in this folder.
//
// sharp is resolved through the workspace package @docengine/animation (which depends on it), so run
// `pnpm install` at the repository root first. No path outside the repository is used.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

export const BUILD = dirname(fileURLToPath(import.meta.url)); // brand/say-what/mascot/build
export const MASCOT = join(BUILD, '..'); //                       brand/say-what/mascot
export const HEADS = join(MASCOT, 'heads');
export const VIEWS = join(MASCOT, 'views');
export const POSES_DIR = join(MASCOT, 'poses');
export const BRAND = join(MASCOT, '..'); //                       brand/say-what
export const LOGO = join(BRAND, 'logo');
export const REFERENCE = join(BRAND, 'reference'); //             the owner's reference pack
export const REVIEW = join(BRAND, 'review'); //                   the JPEG review sheets
export const REPO = join(BRAND, '..', '..');
// Intermediate PNG sheets and tiles go here, never into the repository.
export const SHEETS = process.env.SHEETS_DIR || join(tmpdir(), 'say-what-sheets');

const require = createRequire(join(REPO, 'modules', 'animation', 'package.json'));
export const sharp = require('sharp');

/**
 * Well-formedness check for the hand-authored SVG files: one root element, balanced and correctly
 * nested tags, quoted attributes without duplicates, valid entity references, closed comments.
 * Returns null when the document is well-formed, otherwise a short reason.
 */
export function xmlProblem(src) {
  const ENTITY = /&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);/g;
  const badAmp = (t) => t.replace(ENTITY, '').includes('&');
  const stack = [];
  let roots = 0;
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const text = src.slice(i, lt < 0 ? src.length : lt);
    if (badAmp(text)) return `bad '&' in text near offset ${i}`;
    if (!stack.length && text.trim()) return `text outside the root element near offset ${i}`;
    if (lt < 0) break;
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end < 0) return 'unclosed comment';
      if (src.slice(lt + 4, end).includes('--')) return `'--' inside a comment near offset ${lt}`;
      i = end + 3;
    } else if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt);
      if (end < 0) return 'unclosed processing instruction';
      i = end + 2;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt);
      if (end < 0 || !stack.length) return 'bad CDATA section';
      i = end + 3;
    } else if (src.startsWith('<!', lt)) {
      return `unexpected markup declaration near offset ${lt}`;
    } else if (src[lt + 1] === '/') {
      const m = /^<\/([A-Za-z_][\w.:-]*)\s*>/.exec(src.slice(lt));
      if (!m) return `malformed end tag near offset ${lt}`;
      const open = stack.pop();
      if (open !== m[1]) return `</${m[1]}> closes <${open ?? 'nothing'}> near offset ${lt}`;
      i = lt + m[0].length;
    } else {
      const m = /^<([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/.exec(src.slice(lt));
      if (!m) return `malformed start tag near offset ${lt}`;
      if (!stack.length && ++roots > 1) return 'more than one root element';
      const names = [...m[2].matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*("[^"]*"|'[^']*')/g)];
      const seen = new Set();
      for (const [, name, value] of names) {
        if (seen.has(name)) return `duplicate attribute ${name} on <${m[1]}>`;
        seen.add(name);
        if (badAmp(value)) return `bad '&' in attribute ${name} on <${m[1]}>`;
      }
      if (!m[3]) stack.push(m[1]);
      i = lt + m[0].length;
    }
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  if (roots !== 1) return 'no root element';
  return null;
}
