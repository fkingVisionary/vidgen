import type { RenderTitleFlashParams, TitleFlashActor, TitleFlashProp, TitleFlashWord } from '@docengine/core';
import { type FC, useMemo } from 'react';
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from 'remotion';
import { useBundledFamilies } from './fonts.ts';
import { usePreload } from './images.ts';
import { actorState, fitScale, frameOf, linesOf, propState, shakeAt, stackSizes, wordOrigin, wordState } from './title-flash-motion.ts';
import { assetSrc, useTheme, withAlpha } from './theme.tsx';

/**
 * The title flash (an episode's COLD_OPEN with style TITLE_FLASH, SW-033):
 * the episode's title in huge heavy letters, stacked line by line, each word
 * slamming, popping, sliding or dropping onto the screen as the narrator
 * reads it, over a themed stage (turning rays, or a spotlight pool on a dark
 * floor), with the episode's own people standing in front and a prop or two
 * on the floor; at the end the people run off. Drawn in the brand's title
 * font (a bundled family, loaded here whatever the style pack) and the
 * colours the spec names. The motion is title-flash-motion.ts's.
 *
 * Order, back to front: the stage, the floor, the title, the props, the
 * people (in front, as on a stage).
 *
 * An episode's frame render skips a connective segment by a hash of its data,
 * not of this code. A change here that a viewer could see needs a bump of
 * FRAME_RENDER_VERSION (modules/episode-media/src/presenter-spec.ts).
 */

/** A line's height as a multiple of its font size (Bebas Neue's capitals fill about 0.7 of it). */
export const TITLE_LINE_HEIGHT = 0.86;
/** The space between two words of a line, of the font size. */
export const TITLE_WORD_GAP = 0.3;
/** The outline around each letter, and the hard shadow under it, of the font size. */
export const TITLE_OUTLINE = 0.07;
export const TITLE_SHADOW = 0.06;

let measureCtx: CanvasRenderingContext2D | null = null;
/** A text's advance in px at a 100 px font of the family (a rough guess before the font is loaded). */
const widthAt100 = (text: string, family: string) => {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * 42;
  measureCtx.font = `400 100px ${family.includes('"') || family.includes(',') ? family : `"${family}"`}`;
  return measureCtx.measureText(text).width;
};

/** The first family of a CSS font list, unquoted ("Bebas Neue"). */
const firstFamily = (font: string) => font.split(',')[0]!.trim().replace(/^["']|["']$/g, '');

const Backdrop: FC<{ b: RenderTitleFlashParams['backdrop']; outline: string }> = ({ b, outline }) => {
  const frame = useCurrentFrame();
  const { width, height, u } = useTheme();
  const floorTop = b.floorY * height;
  const side = Math.hypot(width, height) * 1.1;
  return (
    <AbsoluteFill style={{ background: b.colour, overflow: 'hidden' }}>
      {b.kind === 'rays' ? (
        <div
          style={{
            position: 'absolute',
            left: width / 2 - side / 2,
            top: height * 0.42 - side / 2,
            width: side,
            height: side,
            background: `repeating-conic-gradient(from 0deg at 50% 50%, ${b.second} 0deg 9deg, ${b.colour} 9deg 18deg)`,
            transform: `rotate(${+(frame * 0.35).toFixed(3)}deg)`,
          }}
        />
      ) : (
        <>
          {/* A cone of light from above onto a pool on the floor. */}
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width,
              height: floorTop + 0.06 * height,
              background: `linear-gradient(180deg, ${withAlpha(b.second, 0.05)} 0%, ${withAlpha(b.second, 0.22)} 100%)`,
              clipPath: `polygon(42% 0%, 58% 0%, 86% 100%, 14% 100%)`,
            }}
          />
        </>
      )}
      <div style={{ position: 'absolute', left: 0, top: floorTop, width, height: height - floorTop, background: b.floor, borderTop: `${Math.max(2, 6 * u)}px solid ${outline}` }} />
      {b.kind === 'spotlight' && (
        <div
          style={{
            position: 'absolute',
            left: width * 0.14,
            top: floorTop - 0.02 * height,
            width: width * 0.72,
            height: (height - floorTop) * 1.2,
            borderRadius: '50%',
            background: `radial-gradient(ellipse at 50% 40%, ${withAlpha(b.second, 0.55)} 0%, ${withAlpha(b.second, 0.18)} 55%, ${withAlpha(b.second, 0)} 72%)`,
          }}
        />
      )}
    </AbsoluteFill>
  );
};

interface LaidWord {
  word: TitleFlashWord;
  /** Centre of the word (px) and its font size. */
  cx: number;
  cy: number;
  size: number;
  /** Its width (px) at rest. */
  w: number;
  /** A word stands before it on its line: it grows rightward from its left edge, never over that word. */
  after: boolean;
}

/** The words laid out: each line as large as fits the block, the stack centred in it. */
function useLayout(p: RenderTitleFlashParams, ready: boolean): LaidWord[] {
  const { width, height } = useTheme();
  return useMemo(() => {
    const family = firstFamily(p.font);
    const lines = linesOf(p.words);
    const upper = (w: TitleFlashWord) => w.text.toUpperCase();
    const gap = (n: number) => Math.max(0, n - 1) * TITLE_WORD_GAP * 100;
    const at100 = lines.map((idx) => idx.map((i) => (ready ? widthAt100(upper(p.words[i]!), family) : upper(p.words[i]!).length * 42)));
    const lineW = at100.map((ws) => (ws.reduce((s, x) => s + x, 0) + gap(ws.length)) / 100);
    const blockW = p.block.width * width;
    const blockH = (p.block.bottom - p.block.top) * height;
    const sizes = stackSizes(lineW, blockW, blockH, p.block.maxLine * height, TITLE_LINE_HEIGHT);
    const total = sizes.reduce((s, x) => s + x * TITLE_LINE_HEIGHT, 0);
    let y = p.block.top * height + (blockH - total) / 2;
    const out: LaidWord[] = [];
    lines.forEach((idx, li) => {
      const size = sizes[li]!;
      const ws = at100[li]!.map((w) => (w * size) / 100);
      const lw = ws.reduce((s, x) => s + x, 0) + Math.max(0, ws.length - 1) * TITLE_WORD_GAP * size;
      let x = p.block.x * width - lw / 2;
      const cy = y + (size * TITLE_LINE_HEIGHT) / 2;
      idx.forEach((i, k) => {
        out.push({ word: p.words[i]!, cx: x + ws[k]! / 2, cy, size, w: ws[k]!, after: k > 0 });
        x += ws[k]! + TITLE_WORD_GAP * size;
      });
      y += size * TITLE_LINE_HEIGHT;
    });
    return out;
  }, [p, ready, width, height]);
}

const Word: FC<{ laid: LaidWord; family: string; colours: RenderTitleFlashParams['colours'] }> = ({ laid, family, colours }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { width, height } = useTheme();
  const raw = wordState(laid.word, frame, fps, width, height);
  if (!raw.visible) return null;
  // Every word grows from its capitals' top (never over the line above) and, after another word, from its left edge
  // (never over that word), and never past the frame's edges (a slam starts larger than the word).
  const origin = wordOrigin(laid.after);
  const st = { ...raw, scale: Math.min(raw.scale, fitScale({ left: laid.cx - laid.w / 2, top: laid.cy - laid.size / 2, width: laid.w, height: laid.size, ...origin }, width, height)) };
  const text = laid.word.text.toUpperCase();
  const s = laid.size;
  const font = { fontFamily: `"${family}"`, fontWeight: 400, fontSize: s, lineHeight: 1, whiteSpace: 'nowrap' as const, letterSpacing: `${0.01 * s}px` };
  return (
    <div
      style={{
        position: 'absolute',
        left: laid.cx + st.dx,
        top: laid.cy + st.dy,
        transform: `translate(-50%, -50%) scale(${+(st.scale * (1 + st.squash)).toFixed(5)}, ${+(st.scale * (1 - st.squash)).toFixed(5)})`,
        transformOrigin: `${origin.originX * 100}% ${origin.originY * 100}%`,
        opacity: st.opacity,
        filter: `drop-shadow(0 ${+(TITLE_SHADOW * s).toFixed(2)}px 0 ${colours.outline})`,
      }}
    >
      <div style={{ ...font, color: colours.outline, WebkitTextStroke: `${+(2 * TITLE_OUTLINE * s).toFixed(2)}px ${colours.outline}` }}>{text}</div>
      <div style={{ ...font, position: 'absolute', left: 0, top: 0, color: laid.word.accent ? colours.accent : colours.text }}>{text}</div>
    </div>
  );
};

const Actor: FC<{ actor: TitleFlashActor }> = ({ actor }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { width, height, u } = useTheme();
  const st = actorState(actor, frame, fps, width, height, u);
  if (!st.visible) return null;
  const h = actor.height * height;
  return (
    <div
      style={{
        position: 'absolute',
        left: st.x,
        top: st.y,
        height: h,
        zIndex: 30 + actor.zIndex,
        transform: `translate(-50%, -100%) rotate(${+st.tilt.toFixed(3)}deg) scale(${+st.scaleX.toFixed(5)}, ${+st.scaleY.toFixed(5)})`,
        transformOrigin: '50% 100%',
      }}
    >
      <Img
        src={assetSrc(st.pose === 'run' ? actor.run : actor.stand)}
        style={{ height: h, display: 'block', transform: st.flip ? 'scaleX(-1)' : undefined, filter: `drop-shadow(0 ${8 * u}px ${6 * u}px rgba(0,0,0,0.35))` }}
      />
    </div>
  );
};

const Prop: FC<{ prop: TitleFlashProp }> = ({ prop }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { width, height, u } = useTheme();
  const st = propState(prop, frame, fps, height);
  if (!st.visible) return null;
  const h = prop.height * height;
  return (
    <Img
      src={assetSrc(prop.sprite)}
      style={{
        position: 'absolute',
        left: prop.x * width,
        top: prop.y * height + st.dy,
        height: h,
        zIndex: 20,
        transform: `translate(-50%, -100%) scale(${+((1 + st.squash) * (prop.flip ? -1 : 1)).toFixed(5)}, ${+(1 - st.squash).toFixed(5)})`,
        transformOrigin: '50% 100%',
        filter: `drop-shadow(0 ${6 * u}px ${5 * u}px rgba(0,0,0,0.3))`,
      }}
    />
  );
};

/** The title flash scene (see the file comment). */
export const TitleFlashScene: FC<{ params: RenderTitleFlashParams }> = ({ params }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { u } = useTheme();
  const family = firstFamily(params.font);
  const fonts = useBundledFamilies([family]);
  const sprites = useMemo(() => [...params.actors.flatMap((a) => [a.stand, a.run]), ...params.props.map((p) => p.sprite)], [params]);
  const images = usePreload(sprites);
  const laid = useLayout(params, fonts);
  const slams = useMemo(() => params.words.filter((w) => w.entrance === 'slam').map((w) => frameOf(w.atMs, fps)), [params.words, fps]);
  const shake = shakeAt(slams, frame, params.shakePx * u);
  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <AbsoluteFill style={{ transform: `translate(${+shake.x.toFixed(2)}px, ${+shake.y.toFixed(2)}px) scale(1.02)` }}>
        <Backdrop b={params.backdrop} outline={params.colours.outline} />
        <AbsoluteFill style={{ zIndex: 10 }}>{fonts && laid.map((l, i) => <Word key={i} laid={l} family={family} colours={params.colours} />)}</AbsoluteFill>
        {images && (
          <AbsoluteFill style={{ zIndex: 20 }}>
            {params.props.map((p) => (
              <Prop key={p.id} prop={p} />
            ))}
            {params.actors.map((a) => (
              <Actor key={a.id} actor={a} />
            ))}
          </AbsoluteFill>
        )}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
