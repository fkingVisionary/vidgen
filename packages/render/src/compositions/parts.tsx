import type { FC } from 'react';
import { AbsoluteFill, interpolate, random, useCurrentFrame } from 'remotion';
import { clamp, useTheme, withAlpha } from './theme.tsx';

/**
 * Shared pieces. Titles, notes and labels sit in the top-left corner on every
 * template: the bottom of the frame belongs to the captions.
 */

/** The honesty label as a tag: its text size and padding in design px (1080 lines). At 36 it is about 7 pt on a phone held upright, 16 pt held sideways. */
export const LABEL_TAG = { fontSize: 36, padX: 18, padY: 8, radius: 10, backdrop: 0.72 } as const;

/** A scene's honesty label ("Illustration", a fiction label), small and always legible; `tag`: larger, on a dark rounded tag (bright cartoon sets, phones). */
export const SceneLabel: FC<{ text: string; tone?: 'light' | 'dark'; tag?: boolean }> = ({ text, tone = 'light', tag = false }) => {
  const { style, u } = useTheme();
  const f = useCurrentFrame();
  if (tag) {
    return (
      <div
        style={{
          position: 'absolute',
          left: 60 * u,
          top: 46 * u,
          maxWidth: '70%',
          padding: `${LABEL_TAG.padY * u}px ${LABEL_TAG.padX * u}px`,
          borderRadius: LABEL_TAG.radius * u,
          background: withAlpha(style.palette.background, LABEL_TAG.backdrop),
          color: style.palette.text,
          fontFamily: style.fonts.body,
          fontSize: LABEL_TAG.fontSize * u,
          fontWeight: 600,
          lineHeight: 1.15,
          opacity: interpolate(f, [4, 16], [0, 1], clamp),
        }}
      >
        {text}
      </div>
    );
  }
  return (
    <div
      style={{
        position: 'absolute',
        left: 60 * u,
        top: 46 * u,
        maxWidth: '70%',
        color: tone === 'light' ? style.palette.text : style.palette.ink,
        fontFamily: style.fonts.body,
        fontSize: 24 * u,
        fontStyle: 'italic',
        textShadow: tone === 'light' ? `0 ${2 * u}px ${8 * u}px ${withAlpha(style.palette.background, 0.9)}` : 'none',
        opacity: interpolate(f, [4, 16], [0, 0.92], clamp),
      }}
    >
      {text}
    </div>
  );
};

/** A template's heading block: title, then a note in italics underneath. */
export const Heading: FC<{ title?: string; note?: string; tone: 'light' | 'dark' }> = ({ title, note, tone }) => {
  const { style, u } = useTheme();
  const f = useCurrentFrame();
  const colour = tone === 'light' ? style.palette.text : style.palette.ink;
  return (
    <div style={{ position: 'absolute', left: 80 * u, top: 60 * u, right: 80 * u, opacity: interpolate(f, [0, 12], [0, 1], clamp) }}>
      {title && <div style={{ color: colour, fontFamily: style.fonts.display, fontSize: 46 * u, lineHeight: 1.15 }}>{title}</div>}
      {note && (
        <div style={{ color: tone === 'light' ? style.palette.muted : colour, fontFamily: style.fonts.body, fontSize: 24 * u, fontStyle: 'italic', marginTop: 10 * u, opacity: 0.9 }}>
          {note}
        </div>
      )}
    </div>
  );
};

/** Vignette: the always-on grade. */
export const Grade: FC = () => {
  const { style } = useTheme();
  if (style.vignette <= 0) return null;
  return (
    <AbsoluteFill
      style={{ background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 52%, rgba(0,0,0,${+(0.85 * style.vignette).toFixed(3)}) 100%)`, pointerEvents: 'none' }}
    />
  );
};

/** Film grain: a fine pattern that moves every frame (seeded, so renders repeat exactly). */
export const Grain: FC = () => {
  const { style, u } = useTheme();
  const f = useCurrentFrame();
  if (style.grain <= 0) return null;
  const px = Math.max(1, u);
  return (
    <AbsoluteFill
      style={{
        opacity: 0.12 * style.grain,
        mixBlendMode: 'overlay',
        pointerEvents: 'none',
        backgroundImage: `repeating-radial-gradient(circle at ${random(`grain-x${f}`) * 100}% ${random(`grain-y${f}`) * 100}%, #000 0, #fff ${px}px, #000 ${2 * px}px)`,
      }}
    />
  );
};
