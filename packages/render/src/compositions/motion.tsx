import type { RenderMotionParams } from '@docengine/core';
import type { FC } from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { clamp, surfaceGradient, useSceneFrames, useTheme } from './theme.tsx';

/** Shrinks a display size so a line of text fits the width (a rough glyph width of 0.6 em). */
const fitSize = (size: number, text: string, maxWidth: number, spacing = 0) => Math.min(size, maxWidth / Math.max(1, text.length * (0.6 + spacing / size)));

const TitleCard: FC<{ params: RenderMotionParams }> = ({ params }) => {
  const f = useCurrentFrame();
  const { style, width, u } = useTheme();
  const { palette, fonts } = style;
  const spacing = interpolate(f, [0, 60], [40, 14], clamp) * u;
  const size = fitSize(120 * u, params.text, width * 0.86, 40 * u);
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
      <div style={{ color: palette.text, fontFamily: fonts.display, fontSize: size, letterSpacing: spacing, textShadow: `0 ${6 * u}px ${30 * u}px #000`, maxWidth: '90%' }}>
        {params.text}
      </div>
      <div style={{ width: interpolate(f, [8, 40], [0, Math.min(520 * u, width * 0.6)], clamp), height: 2 * u, background: palette.accent, margin: `${24 * u}px 0` }} />
      {params.subtitle && (
        <div style={{ color: palette.muted, fontFamily: fonts.display, fontSize: 40 * u, fontStyle: 'italic', opacity: interpolate(f, [20, 40], [0, 1], clamp), maxWidth: '86%' }}>
          {params.subtitle}
        </div>
      )}
    </AbsoluteFill>
  );
};

const Chapter: FC<{ params: RenderMotionParams }> = ({ params }) => {
  const f = useCurrentFrame();
  const { style, width, u } = useTheme();
  const { palette, fonts } = style;
  const rise = interpolate(f, [0, 24], [1, 0], { easing: Easing.out(Easing.cubic), ...clamp });
  return (
    <AbsoluteFill style={{ justifyContent: 'center', paddingLeft: width * 0.12, paddingRight: width * 0.12 }}>
      {params.subtitle && (
        <div style={{ color: palette.accent, fontFamily: fonts.body, fontSize: 30 * u, letterSpacing: 8 * u, textTransform: 'uppercase', opacity: interpolate(f, [0, 14], [0, 1], clamp) }}>
          {params.subtitle}
        </div>
      )}
      <div
        style={{
          color: palette.text,
          fontFamily: fonts.display,
          fontSize: fitSize(96 * u, params.text, width * 0.76 * 2),
          lineHeight: 1.1,
          marginTop: 14 * u,
          opacity: 1 - rise,
          transform: `translateY(${rise * 30 * u}px)`,
          textShadow: `0 ${6 * u}px ${30 * u}px #000`,
        }}
      >
        {params.text}
      </div>
      <div style={{ width: interpolate(f, [10, 44], [0, width * 0.3], { easing: Easing.out(Easing.cubic), ...clamp }), height: 2 * u, background: palette.accent, marginTop: 28 * u }} />
    </AbsoluteFill>
  );
};

/** Words in one by one over the first half, then a slow breath. */
const Kinetic: FC<{ params: RenderMotionParams }> = ({ params }) => {
  const f = useCurrentFrame();
  const d = useSceneFrames();
  const { style, u } = useTheme();
  const { palette, fonts } = style;
  const words = params.text.split(/\s+/);
  const step = Math.max(2, Math.min(8, Math.floor((d * 0.5) / words.length)));
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
      <div style={{ maxWidth: '80%', transform: `scale(${interpolate(f, [0, d], [0.97, 1.03])})` }}>
        <div style={{ color: palette.text, fontFamily: fonts.display, fontSize: 84 * u, fontStyle: 'italic', lineHeight: 1.2, textShadow: `0 ${6 * u}px ${30 * u}px #000` }}>
          {words.map((w, i) => {
            const t = interpolate(f, [i * step, i * step + 10], [0, 1], { easing: Easing.out(Easing.cubic), ...clamp });
            return (
              <span key={i} style={{ display: 'inline-block', opacity: t, transform: `translateY(${(1 - t) * 24 * u}px)`, marginRight: '0.28em' }}>
                {w}
              </span>
            );
          })}
        </div>
        {params.subtitle && (
          <div style={{ color: palette.muted, fontFamily: fonts.body, fontSize: 34 * u, fontStyle: 'italic', marginTop: 20 * u, opacity: interpolate(f, [words.length * step, words.length * step + 12], [0, 1], clamp) }}>
            {params.subtitle}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};

export const MotionScene: FC<{ params: RenderMotionParams }> = ({ params }) => {
  const { style } = useTheme();
  return (
    <AbsoluteFill style={{ background: surfaceGradient(style) }}>
      {params.kind === 'title' ? <TitleCard params={params} /> : params.kind === 'chapter' ? <Chapter params={params} /> : <Kinetic params={params} />}
    </AbsoluteFill>
  );
};
