import { firstFontFamily, type RenderStylePack } from '@docengine/core';

/**
 * The fonts a render may use (pure: shared by the compositions and the
 * runner). A style pack names a CSS font list per role (display, body,
 * caption); the first family of each is the one asked for, the rest are
 * fallbacks. A family asked for must be a generic CSS family, one of the
 * fonts bundled with the renderer (packages/render/fonts, SIL Open Font
 * License 1.1, loaded by the compositions) or a font installed on the
 * machine; any other fails the render before its first frame instead of
 * silently falling back to another face.
 */

export interface BundledFont {
  family: string;
  /** The file in packages/render/fonts. */
  file: string;
  /** A CSS font-weight (a range for a variable font). */
  weight: string;
  style: 'normal' | 'italic';
}

export const BUNDLED_FONTS: readonly BundledFont[] = Object.freeze([
  { family: 'Bebas Neue', file: 'BebasNeue-Regular.ttf', weight: '400', style: 'normal' },
  { family: 'Montserrat', file: 'Montserrat-Variable.ttf', weight: '100 900', style: 'normal' },
  { family: 'Montserrat', file: 'Montserrat-Italic-Variable.ttf', weight: '100 900', style: 'italic' },
]);

/**
 * The bundled family a probe for an installed one also compares against
 * (the compositions load it first): on a machine whose only font is the
 * family asked for, every generic family is that font.
 */
export const PROBE_REFERENCE_FAMILY = 'Bebas Neue';

/**
 * Whether a family has a face, from how text measures (`width` of the sample
 * set in a CSS font shorthand): set in the family with a fallback, it
 * measures differently from the fallback alone, for one of the generic
 * families or the bundled reference family (loaded before the probe). The
 * generic families alone are not enough: a machine whose only font is the
 * family asked for maps every one of them to it, and the family would be
 * reported missing.
 */
export function familyHasFace(family: string, width: (font: string) => number): boolean {
  const quoted = `"${family.replace(/["\\]/g, '\\$&')}"`;
  return ['monospace', 'serif', 'sans-serif', `"${PROBE_REFERENCE_FAMILY}"`].some((g) => width(`72px ${quoted}, ${g}`) !== width(`72px ${g}`));
}

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong']);

/** A generic CSS family (always available: the browser maps it to an installed face). */
export const isGenericFamily = (family: string): boolean => GENERIC.has(family.trim().toLowerCase());

/** The bundled faces of a family (none: not bundled); family names compare without regard to case, as CSS does. */
export const bundledFaces = (family: string): BundledFont[] => BUNDLED_FONTS.filter((f) => f.family.toLowerCase() === family.trim().toLowerCase());

export type FontRole = keyof RenderStylePack['fonts'];

/** The families a style pack asks for (the first of each role's list), each once with the roles that name it. */
export function styleFontFamilies(style: Pick<RenderStylePack, 'fonts'>): { family: string; roles: FontRole[] }[] {
  const out: { family: string; roles: FontRole[] }[] = [];
  for (const role of ['display', 'body', 'caption'] as const) {
    const family = firstFontFamily(style.fonts[role]);
    if (!family) continue;
    const seen = out.find((x) => x.family.toLowerCase() === family.toLowerCase());
    if (seen) seen.roles.push(role);
    else out.push({ family, roles: [role] });
  }
  return out;
}

/** Why a render cannot use a family a style pack asks for. */
export class FontUnavailableError extends Error {
  constructor(
    readonly family: string,
    readonly roles: readonly FontRole[],
    styleName: string,
  ) {
    super(`The render style "${styleName}" asks for the font family "${family}" (${roles.join(', ')}), which is not available: it is neither bundled with the renderer (${[...new Set(BUNDLED_FONTS.map((f) => f.family))].join(', ')}) nor installed on this machine. Install it, bundle it (packages/render/fonts) or name another family.`);
    this.name = 'FontUnavailableError';
  }
}
