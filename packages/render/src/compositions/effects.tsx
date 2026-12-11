import type { RenderEffect } from '@docengine/core';
import type { CSSProperties, FC, ReactNode } from 'react';
import { AbsoluteFill, random, useCurrentFrame } from 'remotion';
import { useTheme } from './theme.tsx';

/**
 * Living layers over a painting. All motion is a function of the frame and a
 * seed (the scene and layer), so every frame renders the same every time and
 * in any order. Counts scale with the frame's area, sizes with `u`.
 *
 * A stage set may carry its picture's plain foot down below the frame's box
 * (StageSet.foot, KI-783; `foot`, px): a layer over the whole frame covers it
 * too, so the camera looking down there shows no seam at the picture's edge.
 */

/** What a layer over the whole frame covers: the frame, and the foot its set carries down below it (px). */
const Cover: FC<{ foot: number; style: CSSProperties; children?: ReactNode }> = ({ foot, style, children }) => {
  const { width, height } = useTheme();
  if (foot <= 0) return <AbsoluteFill style={style}>{children}</AbsoluteFill>;
  return <div style={{ position: 'absolute', left: 0, top: 0, width, height: height + foot, ...style }}>{children}</div>;
};

/** A point's height in the frame (a share) as a share of the frame and its carried-down foot (px). */
const withinCover = (y: number, height: number, foot: number) => (foot > 0 ? (y * height) / (height + foot) : y);

type ParticleKind = 'dust' | 'snow' | 'embers';

const PARTICLES: Record<ParticleKind, { base: number; per: number; colour: string }> = {
  dust: { base: 20, per: 80, colour: '#ffe6b0' },
  snow: { base: 40, per: 200, colour: '#f4f6ff' },
  embers: { base: 12, per: 60, colour: '#ffb45a' },
};

const wrap = (v: number, span: number) => ((v % span) + span) % span;

/** Cartoon snow: flat white flakes with a thin dark outline, no blur (the stage look). */
const CartoonSnow: FC<{ intensity: number; seed: string; foot: number }> = ({ intensity, seed, foot }) => {
  const f = useCurrentFrame();
  const { width, height, u } = useTheme();
  const n = Math.round((30 + 120 * intensity) * ((width * height) / (1920 * 1080)) ** 0.5);
  const spanX = width + 40 * u;
  const spanY = height + foot + 40 * u;
  return (
    <Cover foot={foot} style={{ pointerEvents: 'none' }}>
      {Array.from({ length: n }, (_, i) => {
        const r = (k: string) => random(`${seed}:csnow:${k}:${i}`);
        const size = (7 + r('s') * 5) * u;
        const x = wrap(r('x') * spanX + Math.sin(f / 30 + i) * 20 * u, spanX) - 20 * u;
        const y = wrap(r('y') * spanY + f * (1.5 + r('v') * 2) * u, spanY) - 20 * u;
        return (
          <div
            key={i}
            style={{ position: 'absolute', left: x, top: y, width: size, height: size, borderRadius: size, background: '#ffffff', border: `${Math.max(1, 2 * u)}px solid rgba(17,17,17,0.27)`, boxSizing: 'border-box' }}
          />
        );
      })}
    </Cover>
  );
};

/** Cartoon candlelight: a flat warm glow added on top (screen), never darkening the set. */
const CartoonGlow: FC<{ intensity: number; x: number; y: number; foot: number }> = ({ intensity, x, y, foot }) => {
  const f = useCurrentFrame();
  const { height } = useTheme();
  const o = (0.25 + 0.1 * Math.sin(f / 2.7) + 0.06 * Math.sin(f / 1.3)) * (0.5 + intensity);
  return (
    <Cover
      foot={foot}
      style={{ pointerEvents: 'none', mixBlendMode: 'screen', background: `radial-gradient(circle at ${x * 100}% ${withinCover(y, height, foot) * 100}%, rgba(255,200,120,${+o.toFixed(4)}), rgba(0,0,0,0) 45%)` }}
    />
  );
};

const Particles: FC<{ kind: ParticleKind; intensity: number; seed: string; foot: number }> = ({ kind, intensity, seed, foot }) => {
  const f = useCurrentFrame();
  const { width, height, u } = useTheme();
  const spec = PARTICLES[kind];
  const n = Math.round((spec.base + spec.per * intensity) * ((width * height) / (1920 * 1080)) ** 0.5);
  const spanX = width + 80 * u;
  const spanY = height + foot + 100 * u;
  return (
    <Cover foot={foot} style={{ pointerEvents: 'none' }}>
      {Array.from({ length: n }, (_, i) => {
        const r = (k: string) => random(`${seed}:${kind}:${k}:${i}`);
        const size = (kind === 'snow' ? 2 + r('s') * 4 : 1.5 + r('s') * 2.5) * u;
        const vy = (kind === 'snow' ? 0.8 + r('v') * 1.5 : kind === 'embers' ? -0.4 - r('v') : -0.1 + r('v') * 0.2) * u;
        const vx = (kind === 'snow' ? Math.sin(f / 40 + i) * 0.6 : (r('h') - 0.5) * 0.4) * u;
        const x = wrap(r('x') * spanX + f * vx, spanX) - 40 * u;
        const y = wrap(r('y') * spanY + f * vy, spanY) - 50 * u;
        const o =
          kind === 'dust'
            ? 0.15 + 0.45 * Math.abs(Math.sin(f / 25 + i * 1.7))
            : kind === 'embers'
              ? 0.65 * Math.abs(Math.sin(f / 9 + i))
              : 0.55 + 0.2 * intensity;
        return (
          <div
            key={i}
            style={{ position: 'absolute', left: x, top: y, width: size, height: size, borderRadius: size, background: spec.colour, opacity: o, filter: `blur(${size / 3}px)` }}
          />
        );
      })}
    </Cover>
  );
};

const Rain: FC<{ intensity: number; seed: string; foot: number }> = ({ intensity, seed, foot }) => {
  const f = useCurrentFrame();
  const { width, height, u } = useTheme();
  const n = Math.round((60 + 240 * intensity) * ((width * height) / (1920 * 1080)) ** 0.5);
  return (
    <Cover foot={foot} style={{ pointerEvents: 'none', background: `rgba(40,50,60,${0.12 * intensity})` }}>
      {Array.from({ length: n }, (_, i) => {
        const r = (k: string) => random(`${seed}:rain:${k}:${i}`);
        const len = (30 + r('l') * 40) * u;
        const speed = (28 + r('v') * 18) * u;
        const x = wrap(r('x') * (width + 200 * u) - f * speed * 0.2, width + 200 * u) - 100 * u;
        const y = wrap(r('y') * (height + foot + len) + f * speed, height + foot + len) - len;
        return (
          <div
            key={i}
            style={{ position: 'absolute', left: x, top: y, width: 1.5 * u, height: len, background: 'rgba(210,220,235,0.9)', opacity: 0.2 + 0.3 * intensity, transform: 'rotate(12deg)' }}
          />
        );
      })}
    </Cover>
  );
};

/** Drifting bands: fog lies across the frame, smoke rises from the bottom. */
const Haze: FC<{ kind: 'fog' | 'smoke'; intensity: number; seed: string }> = ({ kind, intensity, seed }) => {
  const f = useCurrentFrame();
  const { width, height } = useTheme();
  const tint = kind === 'fog' ? '220,225,230' : '150,140,130';
  return (
    <AbsoluteFill style={{ opacity: 0.12 + 0.45 * intensity, pointerEvents: 'none' }}>
      {[0, 1, 2].map((i) => {
        const phase = random(`${seed}:${kind}:${i}`);
        const w = width * 0.75;
        const left = wrap(f * (0.4 + i * 0.25) * (width / 1920) + phase * width * 1.25, width * 1.25) - w * 0.5;
        const top = kind === 'fog' ? height * (0.28 + i * 0.17) : height * (0.85 - wrap(f * 0.0015 * (1 + i * 0.4) + phase, 1) * 0.9);
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left,
              top,
              width: w,
              height: height * 0.4,
              borderRadius: '50%',
              background: `radial-gradient(ellipse, rgba(${tint},0.55), rgba(${tint},0) 70%)`,
              filter: `blur(${height * 0.028}px)`,
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};

/** Candlelight: warm light that breathes and flickers around a point. */
const Candle: FC<{ intensity: number; x: number; y: number; seed: string; foot: number }> = ({ intensity, x, y, seed, foot }) => {
  const f = useCurrentFrame();
  const { height } = useTheme();
  const flick = 0.75 + 0.12 * Math.sin(f / 3.1) + 0.08 * Math.sin(f / 1.7 + 1) + 0.05 * (random(`${seed}:candle:${Math.floor(f / 2)}`) - 0.5);
  return (
    <Cover
      foot={foot}
      style={{
        mixBlendMode: 'soft-light',
        pointerEvents: 'none',
        opacity: flick * (0.4 + 0.6 * intensity),
        background: `radial-gradient(circle at ${x * 100}% ${withinCover(y, height, foot) * 100}%, rgba(255,190,110,0.9), rgba(255,140,60,0.25) 25%, rgba(0,0,0,0.35) 70%)`,
      }}
    />
  );
};

/** Water: light streaks shimmering below the waterline. */
const Water: FC<{ intensity: number; waterline: number; seed: string; foot: number }> = ({ intensity, waterline, seed, foot }) => {
  const f = useCurrentFrame();
  const { width, height, u } = useTheme();
  const top = height * waterline;
  const n = Math.round(18 + 40 * intensity);
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, top, bottom: -foot, mixBlendMode: 'screen', pointerEvents: 'none', overflow: 'hidden' }}>
      {Array.from({ length: n }, (_, i) => {
        const r = (k: string) => random(`${seed}:water:${k}:${i}`);
        const depth = r('y');
        const w = (60 + r('w') * 160) * u * (0.6 + depth);
        const x = r('x') * width + Math.sin(f / (14 + r('p') * 10) + i) * 20 * u;
        const o = (0.08 + 0.22 * intensity) * Math.abs(Math.sin(f / (6 + r('t') * 6) + i * 2.1));
        return (
          <div
            key={i}
            style={{ position: 'absolute', left: x - w / 2, top: depth * (height - top), width: w, height: 2.5 * u * (0.6 + depth), borderRadius: 3 * u, background: 'rgb(255,240,215)', opacity: o, filter: `blur(${u}px)` }}
          />
        );
      })}
    </div>
  );
};

/** An effect over the frame; `foot` (px): how far below the frame's box its set's picture is carried down (KI-783). */
export const Effect: FC<{ effect: RenderEffect; seed: string; foot?: number }> = ({ effect, seed, foot = 0 }) => {
  const { kind, intensity, position } = effect;
  const cartoon = effect.variant === 'cartoon';
  switch (kind) {
    case 'snow':
      return cartoon ? <CartoonSnow intensity={intensity} seed={seed} foot={foot} /> : <Particles kind={kind} intensity={intensity} seed={seed} foot={foot} />;
    case 'dust':
    case 'embers':
      return <Particles kind={kind} intensity={intensity} seed={seed} foot={foot} />;
    case 'rain':
      return <Rain intensity={intensity} seed={seed} foot={foot} />;
    case 'fog':
    case 'smoke':
      // Its drifting bands are drawn whole wherever they reach, below the frame's box too.
      return <Haze kind={kind} intensity={intensity} seed={seed} />;
    case 'candle':
      if (cartoon) return <CartoonGlow intensity={intensity} x={position?.x ?? 0.5} y={position?.y ?? 0.45} foot={foot} />;
      return <Candle intensity={intensity} x={position?.x ?? 0.5} y={position?.y ?? 0.45} seed={seed} foot={foot} />;
    case 'water':
      return <Water intensity={intensity} waterline={position?.y ?? 0.62} seed={seed} foot={foot} />;
  }
};
