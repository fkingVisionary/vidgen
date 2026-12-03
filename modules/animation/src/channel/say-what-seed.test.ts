import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAY_WHAT_BRAND_FILES } from '@docengine/channel';
import { afterEach, describe, expect, it } from 'vitest';
import { brandRoot } from './say-what-seed.ts';

/** Where the Say What? seed reads the brand files from when it is given no root (the API's seed gives its own). */

const REPO = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const PROBE = SAY_WHAT_BRAND_FILES[0]!.path;
const made: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('brandRoot', () => {
  it("finds the repository from this module's own folder, whatever the working directory", () => {
    expect(brandRoot()).toBe(REPO);
    expect(brandRoot([join(REPO, 'modules/animation/src/channel')])).toBe(REPO);
  });

  it("walks up from each start: the API's bundle in an image laid out under /app finds the image's root", () => {
    const image = scratch('say-what-image-');
    mkdirSync(join(image, dirname(PROBE)), { recursive: true });
    writeFileSync(join(image, PROBE), '<svg viewBox="0 0 1 1"/>');
    mkdirSync(join(image, 'apps/api/dist'), { recursive: true });
    expect(brandRoot([join(image, 'apps/api/dist')])).toBe(image);
    // A start that leads nowhere is passed over for the next.
    expect(brandRoot([scratch('say-what-elsewhere-'), join(image, 'apps/api/dist')])).toBe(image);
  });

  it('names the file it looked for and every folder it looked in when none has it', () => {
    const nowhere = join(scratch('say-what-nowhere-'), 'apps/api/dist');
    const looked: string[] = [];
    for (let dir = nowhere; ; dir = dirname(dir)) {
      looked.push(dir);
      if (dirname(dir) === dir) break;
    }
    expect(looked.slice(-1)).toEqual(['/']);
    expect(() => brandRoot([nowhere])).toThrow(`The Say What? brand files are not here: looked for ${PROBE} in ${looked.join(', ')}`);
  });
});
