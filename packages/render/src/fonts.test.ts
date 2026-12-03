import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARTOON_RENDER_STYLE, DEFAULT_RENDER_STYLE, RenderStylePack } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BUNDLED_FONTS, FontUnavailableError, PROBE_REFERENCE_FAMILY, bundledFaces, familyHasFace, isGenericFamily, styleFontFamilies } from './fonts.ts';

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

describe('whether a family is installed', () => {
  /**
   * Text widths on a machine: each face it has sets the sample at its own
   * width; a font list is set in its first family the machine has (a generic
   * family is the face the machine maps it to), else in the default face.
   */
  const machine = (faces: Record<string, number>, generic: Record<'monospace' | 'serif' | 'sans-serif', string>) => (font: string) => {
    const list = font.replace(/^72px /, '').split(',').map((x) => x.trim().replace(/^"|"$/g, ''));
    for (const f of list) {
      const face = generic[f as keyof typeof generic] ?? f;
      if (faces[face] !== undefined) return faces[face]!;
    }
    return faces[generic.serif]!;
  };

  it("finds a family that is the machine's only font, where every generic family is that font", () => {
    // The bundled reference face is loaded by the compositions before the probe.
    const only = machine({ 'DejaVu Sans': 100, [PROBE_REFERENCE_FAMILY]: 61 }, { monospace: 'DejaVu Sans', serif: 'DejaVu Sans', 'sans-serif': 'DejaVu Sans' });
    expect(familyHasFace('DejaVu Sans', only)).toBe(true);
    expect(familyHasFace('No Such Family', only)).toBe(false);
  });

  it('finds an installed family and misses one that is not, on a machine with several fonts', () => {
    const full = machine({ 'DejaVu Sans': 100, 'DejaVu Serif': 110, 'DejaVu Sans Mono': 120, [PROBE_REFERENCE_FAMILY]: 61 }, { monospace: 'DejaVu Sans Mono', serif: 'DejaVu Serif', 'sans-serif': 'DejaVu Sans' });
    expect(familyHasFace('DejaVu Serif', full)).toBe(true);
    expect(familyHasFace('DejaVu Sans', full)).toBe(true);
    expect(familyHasFace('Arial', full)).toBe(false);
    expect(bundledFaces(PROBE_REFERENCE_FAMILY).length).toBeGreaterThan(0);
  });
});

describe('the runtime image', () => {
  it('fails its build unless fontconfig lists every family the built-in render styles name and every bundled one', () => {
    const dockerfile = readFileSync(join(here, '..', '..', '..', 'Dockerfile'), 'utf8');
    const checked = /for family in ((?:"[^"]+" ?)+); do/.exec(dockerfile)?.[1]?.match(/"[^"]+"/g)?.map((x) => x.slice(1, -1)) ?? [];
    const named = new Set([...styleFontFamilies(CARTOON_RENDER_STYLE), ...styleFontFamilies(DEFAULT_RENDER_STYLE)].map((x) => x.family).filter((f) => !isGenericFamily(f)));
    for (const f of BUNDLED_FONTS) named.add(f.family);
    expect(named).toEqual(new Set(['DejaVu Sans', 'DejaVu Serif', 'Bebas Neue', 'Montserrat']));
    expect(new Set(checked)).toEqual(named);
    // DejaVu is not bundled: it comes from the image's own font package.
    expect(dockerfile).toMatch(/apt-get install[^\n]* fonts-dejavu-core/);
    expect(dockerfile).toContain('fontconfig does not list the font family $family');
  });
});
