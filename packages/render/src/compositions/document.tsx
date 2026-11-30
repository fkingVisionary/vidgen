import type { RenderDocumentParams, RenderRegion } from '@docengine/core';
import { type FC, useLayoutEffect } from 'react';
import { AbsoluteFill, Easing, Img, interpolate, useCurrentFrame } from 'remotion';
import { useImages } from './images.ts';
import { SceneLabel } from './parts.tsx';
import { assetSrc, clamp, surfaceGradient, useSceneFrames, useTheme } from './theme.tsx';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The image fitted whole into the frame's middle (a page is never cropped). */
const containRect = (iw: number, ih: number, width: number, height: number): Rect => {
  const bw = width * 0.88;
  const bh = height * 0.8;
  const s = Math.min(bw / iw, bh / ih);
  return { x: (width - iw * s) / 2, y: (height - ih * s) / 2, w: iw * s, h: ih * s };
};

/** A camera framing (scale about the top left, then shift) that fills ~80% of the frame with a rectangle, never showing past the frame's edges. */
const framing = (r: Rect | null, width: number, height: number) => {
  if (!r) return { s: 1, tx: 0, ty: 0 };
  const s = Math.max(1, Math.min(3, (0.8 * width) / r.w, (0.8 * height) / r.h));
  const tx = Math.min(0, Math.max(width - width * s, width / 2 - (r.x + r.w / 2) * s));
  const ty = Math.min(0, Math.max(height - height * s, height / 2 - (r.y + r.h / 2) * s));
  return { s, tx, ty };
};

const regionRect = (r: RenderRegion, page: Rect): Rect => ({ x: page.x + r.x * page.w, y: page.y + r.y * page.h, w: r.w * page.w, h: r.h * page.h });

/** A sourced file, zoomed to each region in turn (or slowly pushed in), with an outline on the region in view. */
const DocumentImage: FC<{ image: string; regions: readonly RenderRegion[] }> = ({ image, regions }) => {
  const f = useCurrentFrame();
  const d = useSceneFrames();
  const { style, width, height, u } = useTheme();
  const { images, release } = useImages([image]);
  useLayoutEffect(() => {
    if (images) release();
  }, [images, release]);
  if (!images) return null;
  const img = images[0]!;
  const page = containRect(img.naturalWidth, img.naturalHeight, width, height);
  const rects = regions.map((r) => regionRect(r, page));
  let cam = { s: interpolate(f, [0, d], [1, 1.08], clamp), tx: 0, ty: 0 };
  let outline: { rect: Rect; opacity: number } | null = null;
  if (rects.length) {
    const slot = d / rects.length;
    const k = Math.min(rects.length - 1, Math.floor(f / slot));
    const local = (f - k * slot) / slot;
    const a = framing(k ? rects[k - 1]! : null, width, height);
    const b = framing(rects[k]!, width, height);
    const t = interpolate(local, [0, 0.4], [0, 1], { easing: Easing.inOut(Easing.cubic), ...clamp });
    cam = { s: a.s + (b.s - a.s) * t, tx: a.tx + (b.tx - a.tx) * t, ty: a.ty + (b.ty - a.ty) * t };
    outline = { rect: rects[k]!, opacity: interpolate(local, [0.35, 0.5], [0, 1], clamp) };
  } else {
    cam.tx = (width - width * cam.s) / 2;
    cam.ty = (height - height * cam.s) / 2;
  }
  return (
    <AbsoluteFill style={{ transform: `translate(${cam.tx}px, ${cam.ty}px) scale(${cam.s})`, transformOrigin: '0 0' }}>
      <Img
        src={assetSrc(image)}
        style={{ position: 'absolute', left: page.x, top: page.y, width: page.w, height: page.h, boxShadow: `0 ${18 * u}px ${40 * u}px rgba(0,0,0,0.6)` }}
      />
      {outline && (
        <div
          style={{
            position: 'absolute',
            left: outline.rect.x,
            top: outline.rect.y,
            width: outline.rect.w,
            height: outline.rect.h,
            border: `${3 * u}px solid ${style.palette.accent}`,
            borderRadius: 4 * u,
            opacity: outline.opacity,
          }}
        />
      )}
    </AbsoluteFill>
  );
};

/** Notes on paper slips, landing one after another down the frame. */
const Notes: FC<{ lines: readonly string[]; beside: boolean }> = ({ lines, beside }) => {
  const f = useCurrentFrame();
  const d = useSceneFrames();
  const { style, width, height, portrait, u } = useTheme();
  const n = lines.length;
  const cardW = beside ? width * 0.3 : portrait ? width * 0.8 : width * 0.34;
  const stepX = beside || portrait ? 0 : Math.min(0.11, 0.45 / n) * width;
  const stepY = Math.min(0.13, 0.55 / n) * height;
  const left0 = beside ? width * 0.64 : portrait ? width * 0.1 : width * 0.16;
  const top0 = beside ? height * 0.24 : height * 0.18;
  return (
    <>
      {lines.map((text, i) => {
        const start = (beside ? d * 0.2 : 6) + i * Math.max(1, Math.floor((d * (beside ? 0.5 : 0.75)) / n));
        const t = interpolate(f, [start, start + 18], [0, 1], { easing: Easing.out(Easing.back(1.4)), ...clamp });
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: left0 + i * stepX,
              top: top0 + i * stepY,
              width: cardW,
              padding: `${26 * u}px ${34 * u}px`,
              background: style.palette.paper,
              boxShadow: `0 ${18 * u}px ${40 * u}px rgba(0,0,0,0.6)`,
              transform: `rotate(${beside ? 0 : -6 + ((i * 4) % 12)}deg) translateY(${(1 - t) * 80 * u}px)`,
              opacity: t,
              fontFamily: style.fonts.body,
              color: style.palette.ink,
              fontSize: 32 * u,
              lineHeight: 1.3,
              fontStyle: 'italic',
              borderLeft: `${6 * u}px solid ${style.palette.accent}`,
            }}
          >
            {text}
          </div>
        );
      })}
    </>
  );
};

/** A document: the sourced file with its regions, or notes on paper; always labelled. */
export const DocumentScene: FC<{ params: RenderDocumentParams }> = ({ params }) => {
  const { style } = useTheme();
  return (
    <AbsoluteFill style={{ background: surfaceGradient(style), overflow: 'hidden' }}>
      {params.image && <DocumentImage image={params.image} regions={params.regions ?? []} />}
      {params.text && <Notes lines={params.text} beside={params.image !== undefined} />}
      <SceneLabel text={params.label} />
    </AbsoluteFill>
  );
};
