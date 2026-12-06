import { type FC, useMemo } from 'react';
import { Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { useBundledFamilies } from './fonts.ts';
import { useTheme } from './theme.tsx';

/**
 * The brand lower third (§7.6 of the anthology design): a near-black bar
 * anchored to one edge of the frame, a red rule along its top, the kicker in
 * Montserrat ExtraBold over the title in Bebas Neue yellow. It slides in from
 * its edge over 12 frames and back out over 12. The fonts are the vendored
 * brand fonts (SW-007), loaded here whatever the style pack. Sizes are design
 * px (1/1080 of the frame's short side).
 *
 * An episode's frame render skips a connective segment by a hash of its data,
 * not of this code. A change here that a viewer could see needs a bump of
 * FRAME_RENDER_VERSION (modules/episode-media/src/presenter-spec.ts), or
 * segments already rendered keep the old picture.
 */
export const LOWER_THIRD = {
  slideFrames: 12,
  bar: '#0B0B0E',
  rule: '#E53935',
  ruleU: 6,
  kicker: { family: 'Montserrat', weight: 800, sizeU: 30, colour: '#FFFFFF', tracking: 0.14 },
  title: { family: 'Bebas Neue', sizeU: 84, minSizeU: 50, colour: '#FFD700', tracking: 0.02 },
  /** The bar's bottom edge above the frame's. */
  bottomU: 96,
  /** The text's inset from the anchored edge, and the bar's run past the text at its free end. */
  edgePadU: 96,
  endPadU: 56,
  padTopU: 22,
  padBottomU: 16,
} as const;

const BRAND_FAMILIES = [LOWER_THIRD.kicker.family, LOWER_THIRD.title.family];

let measureCtx: CanvasRenderingContext2D | null = null;

/** A line's advance in px (letter spacing included). */
const textWidth = (text: string, font: string, trackingPx: number) => {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 0.5 * parseFloat(font.split(' ').find((p) => p.endsWith('px')) ?? '0');
  measureCtx.font = font;
  return measureCtx.measureText(text).width + trackingPx * [...text].length;
};

export interface LowerThirdProps {
  kicker: string;
  title: string;
  /** The frame it starts sliding in, and the frame by which it is out (scene frames). */
  inFrame: number;
  outFrame: number;
  /** The edge the bar hangs from. */
  side: 'left' | 'right';
  /** The widest the bar may grow (px); a long title shrinks to fit, then wraps. */
  maxWidth: number;
  /** The bar's bottom edge above the frame's, a share of its height (burned-in captions below it); absent: bottomU. */
  bottom?: number | undefined;
}

export const LowerThird: FC<LowerThirdProps> = ({ kicker, title, inFrame, outFrame, side, maxWidth, bottom }) => {
  const frame = useCurrentFrame();
  const { height } = useVideoConfig();
  const { u } = useTheme();
  const ready = useBundledFamilies(BRAND_FAMILIES);
  const L = LOWER_THIRD;
  const kickerText = kicker.toUpperCase();

  // The title's size: the largest from sizeU down to minSizeU at which the longer line fits.
  const layout = useMemo(() => {
    const room = Math.max(0, maxWidth - (L.edgePadU + L.endPadU) * u);
    const kickerFont = `${L.kicker.weight} ${L.kicker.sizeU * u}px "${L.kicker.family}"`;
    const kickerW = ready ? textWidth(kickerText, kickerFont, L.kicker.tracking * L.kicker.sizeU * u) : 0;
    const titleAt = (size: number) => (ready ? textWidth(title, `400 ${size}px "${L.title.family}"`, L.title.tracking * size) : 0);
    let size = L.title.sizeU * u;
    const full = titleAt(size);
    if (full > room && full > 0) size = Math.max(L.title.minSizeU * u, (size * room) / full);
    const titleW = Math.min(room, titleAt(size));
    const textW = Math.min(room, Math.max(kickerW, titleW));
    return { size, width: Math.ceil(textW + (L.edgePadU + L.endPadU) * u) };
  }, [ready, maxWidth, u, kickerText, title, L]);

  const slideIn = interpolate(frame, [inFrame, inFrame + L.slideFrames], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.out(Easing.cubic) });
  const slideOut = interpolate(frame, [outFrame - L.slideFrames, outFrame], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.in(Easing.cubic) });
  const shown = Math.min(slideIn, 1 - slideOut);
  if (frame < inFrame || frame >= outFrame || shown <= 0) return null;

  const offset = (1 - shown) * (layout.width + 8 * u) * (side === 'left' ? -1 : 1);
  return (
    <div
      style={{
        position: 'absolute',
        bottom: bottom === undefined ? L.bottomU * u : bottom * height,
        [side]: 0,
        width: layout.width,
        transform: `translateX(${offset.toFixed(2)}px)`,
        background: L.bar,
        borderTop: `${L.ruleU * u}px solid ${L.rule}`,
        boxSizing: 'border-box',
        padding: `${L.padTopU * u}px ${(side === 'left' ? L.endPadU : L.edgePadU) * u}px ${L.padBottomU * u}px ${(side === 'left' ? L.edgePadU : L.endPadU) * u}px`,
        textAlign: side,
      }}
    >
      <div
        style={{
          fontFamily: `"${L.kicker.family}", sans-serif`,
          fontWeight: L.kicker.weight,
          fontSize: L.kicker.sizeU * u,
          lineHeight: 1.2,
          letterSpacing: `${L.kicker.tracking}em`,
          color: L.kicker.colour,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {kickerText}
      </div>
      <div
        style={{
          fontFamily: `"${L.title.family}", sans-serif`,
          fontWeight: 400,
          fontSize: layout.size,
          lineHeight: 1.02,
          letterSpacing: `${L.title.tracking}em`,
          color: L.title.colour,
          marginTop: 4 * u,
          overflowWrap: 'break-word',
        }}
      >
        {title}
      </div>
    </div>
  );
};
