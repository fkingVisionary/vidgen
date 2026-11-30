import type { RenderTimelineParams } from '@docengine/core';
import type { FC } from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { Heading } from './parts.tsx';
import { clamp, surfaceGradient, useSceneFrames, useTheme } from './theme.tsx';

/** A line drawn across (down, in portrait) the frame; each event appears as the line reaches it. */
export const TimelineScene: FC<{ params: RenderTimelineParams }> = ({ params }) => {
  const f = useCurrentFrame();
  const d = useSceneFrames();
  const { style, width, height, portrait, u } = useTheme();
  const { palette, fonts } = style;
  const n = params.events.length;
  const draw = interpolate(f, [6, Math.max(7, d * 0.65)], [0, 1], { easing: Easing.inOut(Easing.sin), ...clamp });
  const at = (i: number) => (n === 1 ? 0.5 : 0.06 + (0.88 * i) / (n - 1));
  const axis = portrait
    ? { x: width * 0.16, y: height * 0.2, len: height * 0.62 }
    : { x: width * 0.1, y: height * 0.56, len: width * 0.8 };
  const slot = portrait ? axis.len / Math.max(1, n) : (axis.len / Math.max(1, n)) * 0.92;
  return (
    <AbsoluteFill style={{ background: surfaceGradient(style) }}>
      <div
        style={{
          position: 'absolute',
          left: axis.x,
          top: axis.y,
          width: portrait ? 3 * u : axis.len * draw,
          height: portrait ? axis.len * draw : 3 * u,
          background: palette.accent,
        }}
      />
      {params.events.map((e, i) => {
        const pos = at(i);
        const t = interpolate(draw, [pos - 0.02, pos + 0.06], [0, 1], clamp);
        const cx = portrait ? axis.x : axis.x + pos * axis.len;
        const cy = portrait ? axis.y + pos * axis.len : axis.y;
        const r = 9 * u;
        const text = { fontFamily: fonts.body, color: palette.text, fontSize: 26 * u, lineHeight: 1.25 };
        return (
          <div key={i} style={{ opacity: t }}>
            <div style={{ position: 'absolute', left: cx - r, top: cy - r, width: 2 * r, height: 2 * r, borderRadius: r, background: palette.highlight, border: `${2 * u}px solid ${palette.text}` }} />
            {portrait ? (
              <div style={{ position: 'absolute', left: cx + 34 * u, top: cy - 22 * u, width: width - cx - 80 * u, transform: `translateX(${(1 - t) * 20 * u}px)` }}>
                <div style={{ ...text, fontFamily: fonts.display, color: palette.accent, fontSize: 30 * u }}>{e.date}</div>
                <div style={text}>{e.label}</div>
              </div>
            ) : (
              <>
                <div style={{ position: 'absolute', left: cx - slot / 2, width: slot, bottom: height - cy + 24 * u, textAlign: 'center', ...text, fontFamily: fonts.display, color: palette.accent, fontSize: 32 * u }}>
                  {e.date}
                </div>
                <div style={{ position: 'absolute', left: cx - slot / 2, width: slot, top: cy + 26 * u + (1 - t) * 16 * u, textAlign: 'center', ...text }}>{e.label}</div>
              </>
            )}
          </div>
        );
      })}
      <Heading title={params.title} tone="light" />
    </AbsoluteFill>
  );
};
