import type { RenderChartParams } from '@docengine/core';
import type { FC } from 'react';
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from 'remotion';
import { Heading } from './parts.tsx';
import { clamp, surfaceGradient, useSceneFrames, useTheme } from './theme.tsx';

const TICKS = 4;
const fmt = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 0 });

/** Which x labels fit: all up to `max`, else every k-th and the last (dropping one too close to it). */
const labelled = (n: number, max: number) => {
  const every = n <= max ? 1 : Math.ceil(n / max);
  return (i: number) => i === n - 1 || (i % every === 0 && n - 1 - i >= every / 2);
};

/**
 * A line drawn left to right or bars grown one by one. A data chart shows its
 * values axis and its source note; an illustrative shape shows no numbers,
 * only its label.
 */
export const ChartScene: FC<{ params: RenderChartParams }> = ({ params }) => {
  const f = useCurrentFrame();
  const d = useSceneFrames();
  const { style, width, height, portrait, u } = useTheme();
  const { palette, fonts } = style;
  const pts = params.series.points;
  const ys = pts.map((p) => p.y);
  const lo = Math.min(0, ...ys);
  const hi = Math.max(...ys) === lo ? lo + 1 : Math.max(...ys);
  const ox = width * 0.16;
  const W = width * 0.68;
  const oy = height * 0.74;
  const H = height * 0.42;
  const sy = (v: number) => oy - ((v - lo) / (hi - lo)) * H;
  const n = pts.length;
  const bars = params.kind === 'bar';
  const sx = (i: number) => (bars ? ox + ((i + 0.5) * W) / n : ox + (i * W) / (n - 1));
  const draw = interpolate(f, [8, Math.max(9, d - 20)], [0, 1], { easing: Easing.inOut(Easing.cubic), ...clamp });
  const showLabel = labelled(n, portrait ? 4 : 10);
  const note = [params.series.label, params.illustrative ? params.label : params.sourceNote].filter(Boolean).join(' · ');
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(i)},${sy(p.y)}`).join(' ');
  return (
    <AbsoluteFill style={{ background: surfaceGradient(style) }}>
      <svg width={width} height={height}>
        <line x1={ox} y1={sy(lo)} x2={ox + W} y2={sy(lo)} stroke={palette.muted} strokeWidth={2 * u} />
        <line x1={ox} y1={oy} x2={ox} y2={oy - H - 20 * u} stroke={palette.muted} strokeWidth={2 * u} />
        {!params.illustrative &&
          Array.from({ length: TICKS }, (_, k) => {
            const v = lo + ((k + 1) * (hi - lo)) / TICKS;
            return (
              <g key={k}>
                <line x1={ox} y1={sy(v)} x2={ox + W} y2={sy(v)} stroke={palette.muted} strokeWidth={u} opacity={0.25} />
                <text x={ox - 14 * u} y={sy(v) + 8 * u} textAnchor="end" fill={palette.muted} fontFamily={fonts.body} fontSize={22 * u}>
                  {fmt(v)}
                </text>
              </g>
            );
          })}
        {pts.map((p, i) =>
          showLabel(i) ? (
            <text key={i} x={sx(i)} y={oy + 44 * u} textAnchor={bars ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} fill={palette.text} fontFamily={fonts.body} fontSize={26 * u}>
              {p.x}
            </text>
          ) : null,
        )}
        {bars ? (
          pts.map((p, i) => {
            const t = interpolate(draw * n - i, [0, 1], [0, 1], { easing: Easing.out(Easing.cubic), ...clamp });
            const top = sy(lo + (p.y - lo) * t);
            const base = sy(Math.max(lo, 0));
            const bw = (W / n) * 0.6;
            return <rect key={i} x={sx(i) - bw / 2} y={Math.min(top, base)} width={bw} height={Math.abs(base - top)} fill={palette.accent} />;
          })
        ) : (
          <path d={path} fill="none" stroke={palette.accent} strokeWidth={7 * u} strokeLinejoin="round" strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - draw} />
        )}
      </svg>
      <Heading title={params.title} note={note} tone="light" />
    </AbsoluteFill>
  );
};
