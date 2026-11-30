import type { RenderEasing, RenderStylePack } from '@docengine/core';
import { createContext, useContext } from 'react';
import { Easing, staticFile } from 'remotion';

/**
 * What every template draws with: the style pack, the frame size and `u`,
 * one design pixel at 1080 on the short side (so a layout made for 1920×1080
 * holds at 1080×1920 and at a 640×360 test size).
 */
export interface Theme {
  style: RenderStylePack;
  width: number;
  height: number;
  portrait: boolean;
  u: number;
}

const ThemeContext = createContext<Theme | null>(null);
export const ThemeProvider = ThemeContext.Provider;

export const makeTheme = (style: RenderStylePack, width: number, height: number): Theme => ({
  style,
  width,
  height,
  portrait: height > width,
  u: Math.min(width, height) / 1080,
});

/** The current scene's length in frames (useVideoConfig() inside a Sequence gives the whole video's). */
const SceneFramesContext = createContext<number | null>(null);
export const SceneFramesProvider = SceneFramesContext.Provider;

export const useSceneFrames = (): number => {
  const d = useContext(SceneFramesContext);
  if (d === null) throw new Error('useSceneFrames outside a scene');
  return d;
};

export const useTheme = (): Theme => {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error('useTheme outside the Episode composition');
  return theme;
};

/** An asset reference as a browser URL: http(s) as is, anything else a file in the public directory. */
export const assetSrc = (ref: string) => (/^https?:\/\//.test(ref) ? ref : staticFile(ref));

/** Images from other origins must be CORS-loaded to be usable as WebGL textures. */
export const isRemote = (ref: string) => /^https?:\/\//.test(ref);

/** A "#rrggbb" colour with an alpha (0..1); "#rrggbbaa" keeps its own alpha scaled. */
export const withAlpha = (hex: string, alpha: number) => {
  const n = parseInt(hex.slice(1, 7), 16);
  const own = hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${+(own * alpha).toFixed(4)})`;
};

export const EASINGS: Record<RenderEasing, (t: number) => number> = {
  linear: (t) => t,
  in: Easing.in(Easing.cubic),
  out: Easing.out(Easing.cubic),
  inOut: Easing.inOut(Easing.sin),
};

export const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;

/** A dark card's background: the surface colour fading into the background. */
export const surfaceGradient = (style: RenderStylePack) => `radial-gradient(ellipse at center, ${style.palette.surface}, ${style.palette.background} 80%)`;
