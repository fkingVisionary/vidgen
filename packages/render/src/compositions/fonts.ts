import type { RenderStylePack } from '@docengine/core';
import { continueRender, delayRender, cancelRender } from 'remotion';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import bebasNeue from '../../fonts/BebasNeue-Regular.ttf';
import montserratItalic from '../../fonts/Montserrat-Italic-Variable.ttf';
import montserrat from '../../fonts/Montserrat-Variable.ttf';
import { FontUnavailableError, PROBE_REFERENCE_FAMILY, bundledFaces, familyHasFace, isGenericFamily, styleFontFamilies, type BundledFont } from '../fonts.ts';

/**
 * The style pack's fonts in the browser: a bundled family (packages/render/
 * fonts) is loaded with the FontFace API from the bundle's own copy of the
 * file; any other family must be installed, or the render fails with
 * FontUnavailableError before its first frame (selectComposition, through
 * calculateMetadata, and every rendering tab through useStyleFonts).
 */

/** The bundled files as the bundle serves them (the bundler emits each one next to the bundle). */
const FONT_URLS: Record<string, string> = {
  'BebasNeue-Regular.ttf': bebasNeue,
  'Montserrat-Variable.ttf': montserrat,
  'Montserrat-Italic-Variable.ttf': montserratItalic,
};

const loading = new Map<string, Promise<void>>();

/** One bundled face, loaded and added to the document once per page. */
function loadFace(f: BundledFont): Promise<void> {
  const key = `${f.family}|${f.file}`;
  let p = loading.get(key);
  if (!p) {
    p = (async () => {
      const url = FONT_URLS[f.file];
      if (!url) throw new Error(`The bundled font file ${f.file} (${f.family}) is not in the render bundle`);
      const face = new FontFace(f.family, `url("${url}") format("truetype")`, { weight: f.weight, style: f.style });
      try {
        await face.load();
      } catch (err) {
        throw new Error(`The bundled font file ${f.file} (${f.family}) could not be loaded: ${err instanceof Error ? err.message : String(err)}`);
      }
      document.fonts.add(face);
    })();
    p.catch(() => loading.delete(key));
    loading.set(key, p);
  }
  return p;
}

const SAMPLE = 'mmmmmmmmmmlli1WQ@#&%ABCxyz';

/** Whether the browser has a face for a family (familyHasFace, measured on a canvas); the bundled reference family must be loaded first. */
export function familyInstalled(family: string): boolean {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return true;
  return familyHasFace(family, (font) => {
    ctx.font = font;
    return ctx.measureText(SAMPLE).width;
  });
}

/** Loads the bundled fonts a style pack asks for; throws FontUnavailableError for a family neither bundled nor installed. */
export async function loadStyleFonts(style: RenderStylePack): Promise<void> {
  for (const { family, roles } of styleFontFamilies(style)) {
    if (isGenericFamily(family)) continue;
    const faces = bundledFaces(family);
    if (faces.length) {
      await Promise.all(faces.map(loadFace));
      continue;
    }
    // The probe compares against the bundled reference face too: a machine whose only font is this family maps every generic family to it.
    await Promise.all(bundledFaces(PROBE_REFERENCE_FAMILY).map(loadFace));
    if (!familyInstalled(family)) throw new FontUnavailableError(family, roles, style.name);
  }
}

/** Holds the frame until the style pack's fonts are loaded; a family that cannot be had cancels the render. */
export function useStyleFonts(style: RenderStylePack): void {
  const [handle] = useState(() => delayRender(`Loading the fonts of the render style "${style.name}"`));
  const released = useRef(false);
  useEffect(() => {
    loadStyleFonts(style).then(
      () => {
        if (released.current) return;
        released.current = true;
        continueRender(handle);
      },
      (err: unknown) => cancelRender(err instanceof Error ? err : new Error(String(err))),
    );
  }, [handle, style]);
}

/** Loads every bundled face of the given families (a template's own brand type, whatever the style pack). */
export async function loadBundledFamilies(families: readonly string[]): Promise<void> {
  for (const family of families) {
    const faces = bundledFaces(family);
    if (!faces.length) throw new Error(`The font family "${family}" is not bundled with the renderer`);
    await Promise.all(faces.map(loadFace));
  }
}

/**
 * Holds the frame until the given bundled families are loaded (a failure
 * cancels the render) and the component has drawn with them. Returns whether
 * they are loaded: text measured before then is measured in a fallback face.
 */
export function useBundledFamilies(families: readonly string[]): boolean {
  const key = families.join('|');
  const [handle] = useState(() => delayRender(`Loading the fonts ${families.join(', ')}`));
  const [ready, setReady] = useState(false);
  const released = useRef(false);
  const release = useCallback(() => {
    if (released.current) return;
    released.current = true;
    continueRender(handle);
  }, [handle]);
  useEffect(() => {
    let alive = true;
    loadBundledFamilies(key.split('|')).then(
      () => alive && setReady(true),
      (err: unknown) => cancelRender(err instanceof Error ? err : new Error(String(err))),
    );
    return () => {
      alive = false;
    };
  }, [key]);
  // Released once the component has drawn with the fonts, or when it goes.
  useLayoutEffect(() => {
    if (ready) release();
  }, [ready, release]);
  useEffect(() => release, [release]);
  return ready;
}
