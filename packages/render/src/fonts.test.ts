import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARTOON_RENDER_STYLE, DEFAULT_RENDER_STYLE, RenderStylePack } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BUNDLED_FONTS, FontUnavailableError, bundledFaces, isGenericFamily, styleFontFamilies } from './fonts.ts';

/** The fonts a render style may ask for, and the files the renderer ships for them. */

const here = dirname(fileURLToPath(import.meta.url));
const fontsDir = join(here, '..', 'fonts');

const brand = RenderStylePack.parse({
  ...CARTOON_RENDER_STYLE,
  name: 'Brand test',
  fonts: { display: '"Bebas Neue", sans-serif', body: 'Montserrat, sans-serif', caption: "'Montserrat', Arial, sans-serif" },
});

describe('the fonts a style pack asks for', () => {
  it('are the first family of each role, once each', () => {
    expect(styleFontFamilies(CARTOON_RENDER_STYLE)).toEqual([{ family: 'DejaVu Sans', roles: ['display', 'body', 'caption'] }]);
    expect(styleFontFamilies(DEFAULT_RENDER_STYLE)).toEqual([
      { family: 'DejaVu Serif', roles: ['display', 'body'] },
      { family: 'DejaVu Sans', roles: ['caption'] },
    ]);
    expect(styleFontFamilies(brand)).toEqual([
      { family: 'Bebas Neue', roles: ['display'] },
      { family: 'Montserrat', roles: ['body', 'caption'] },
    ]);
  });

  it('tells generic, bundled and other families apart', () => {
    expect(isGenericFamily('sans-serif')).toBe(true);
    expect(isGenericFamily(' Serif ')).toBe(true);
    expect(isGenericFamily('Montserrat')).toBe(false);
    expect(bundledFaces('bebas neue').map((f) => f.file)).toEqual(['BebasNeue-Regular.ttf']);
    expect(bundledFaces('Montserrat').map((f) => f.style)).toEqual(['normal', 'italic']);
    expect(bundledFaces('DejaVu Sans')).toEqual([]);
  });

  it('names what is missing and how to fix it', () => {
    const err = new FontUnavailableError('No Such Family', ['display', 'caption'], 'Brand test');
    expect(err.message).toBe(
      'The render style "Brand test" asks for the font family "No Such Family" (display, caption), which is not available: it is neither bundled with the renderer (Bebas Neue, Montserrat) nor installed on this machine. Install it, bundle it (packages/render/fonts) or name another family.',
    );
  });
});

describe('the bundled font files', () => {
  it('are TrueType files next to their licences, each loaded by the compositions', () => {
    const files = readdirSync(fontsDir);
    const loader = readFileSync(join(here, 'compositions', 'fonts.ts'), 'utf8');
    for (const f of BUNDLED_FONTS) {
      expect(files).toContain(f.file);
      expect([...readFileSync(join(fontsDir, f.file)).subarray(0, 4)]).toEqual([0, 1, 0, 0]);
      expect(loader).toContain(`'../../fonts/${f.file}'`);
      expect(loader).toContain(`'${f.file}':`);
    }
    expect(readFileSync(join(fontsDir, 'OFL-BebasNeue.txt'), 'utf8')).toMatch(/SIL Open Font License, Version 1\.1/);
    expect(readFileSync(join(fontsDir, 'OFL-Montserrat.txt'), 'utf8')).toMatch(/SIL Open Font License, Version 1\.1/);
    expect(readFileSync(join(fontsDir, 'README.md'), 'utf8')).toMatch(/SIL Open Font License 1\.1/);
  });
});
