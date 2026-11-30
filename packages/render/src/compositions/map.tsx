import type { RenderMapParams } from '@docengine/core';
import type { FC } from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { Heading } from './parts.tsx';
import { clamp, useSceneFrames, useTheme, withAlpha } from './theme.tsx';

/** Where a place's relative position (0..1) lands in the frame, inside the heading and caption margins. */
const project = (p: { x: number; y: number }, width: number, height: number) => ({ x: width * (0.12 + 0.76 * p.x), y: height * (0.2 + 0.64 * p.y) });

/** A schematic locator map: a graticule, places by relative position, a pulse on each focus place, a slow push towards the first. */
export const MapScene: FC<{ params: RenderMapParams }> = ({ params }) => {
  const f = useCurrentFrame();
  const d = useSceneFrames();
  const { style, width, height, u } = useTheme();
  const { palette, fonts } = style;
  const places = params.places.map((p) => ({ ...p, at: project(p, width, height) }));
  const hero = places.find((p) => p.focus);
  const origin = hero?.at ?? { x: width / 2, y: height / 2 };
  const z = interpolate(f, [0, d], [1, 1.3], { easing: Easing.inOut(Easing.cubic), ...clamp });
  const pulse = (f % 40) / 40;
  const grid = 8;
  return (
    <AbsoluteFill style={{ background: `radial-gradient(ellipse at 45% 45%, ${palette.paper}, ${withAlpha(palette.paper, 0.75)} 60%, ${palette.muted})` }}>
      <AbsoluteFill style={{ transform: `scale(${z})`, transformOrigin: `${origin.x}px ${origin.y}px` }}>
        <svg width={width} height={height}>
          {Array.from({ length: grid - 1 }, (_, i) => (
            <g key={i} stroke={palette.ink} strokeWidth={u} opacity={0.12}>
              <line x1={((i + 1) * width) / grid} y1={0} x2={((i + 1) * width) / grid} y2={height} />
              <line x1={0} y1={((i + 1) * height) / grid} x2={width} y2={((i + 1) * height) / grid} />
            </g>
          ))}
          {places.map((p, i) => {
            const a = interpolate(f, [8 + i * 6, 20 + i * 6], [0, 1], clamp);
            const r = (p.focus ? 12 : 7) * u;
            const left = p.x > 0.75;
            return (
              <g key={`${p.name}${i}`} opacity={a}>
                <circle cx={p.at.x} cy={p.at.y} r={r} fill={p.focus ? palette.highlight : palette.ink} />
                {p.focus && <circle cx={p.at.x} cy={p.at.y} r={r + 30 * u * pulse} fill="none" stroke={palette.highlight} strokeWidth={3 * u} opacity={1 - pulse} />}
                <text
                  x={p.at.x + (left ? -18 : 18) * u}
                  y={p.at.y + (p.focus ? -18 : 10) * u}
                  textAnchor={left ? 'end' : 'start'}
                  fill={palette.ink}
                  fontFamily={fonts.display}
                  fontSize={(p.focus ? 44 : 30) * u}
                  fontWeight={p.focus ? 700 : 400}
                >
                  {p.name}
                </text>
              </g>
            );
          })}
        </svg>
      </AbsoluteFill>
      <Heading title={params.title} note={params.note} tone="dark" />
    </AbsoluteFill>
  );
};
