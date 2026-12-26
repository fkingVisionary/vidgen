import {
  decodeMouthLevels,
  type PresenterMascotFiles,
  type PresenterPlacement,
  type PresenterPose,
  type PresenterSting,
  type RenderPresenterParams,
} from '@docengine/core';
import { createElement, type FC, Fragment, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, cancelRender, continueRender, delayRender, Img, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { useImages } from './images.ts';
import { LowerThird } from './lower-third.tsx';
import { blinkAt, blinksClearOf, blinkStarts, eyesTransform, shutEyes } from './narrator-motion.ts';
import {
  buildMascotRig,
  type FaceLayer,
  faceTree,
  FIGURE_BOX,
  HALO,
  isElement,
  mascotBox,
  type MascotRig,
  presenterFrame,
  presenterTimeline,
  type PresenterTimeline,
  meanLuma,
  needsHalo,
  rigChanges,
  type RigSquash,
  rigTransforms,
  type SvgNode,
} from './mascot-rig.ts';
import { assetSrc, clamp, useSceneFrames, useTheme } from './theme.tsx';
import { msToFrame } from './timing.ts';

/**
 * The presenter (§7.6 of the anthology design): the channel's mascot in
 * front of an illustrated backdrop, drawn only from its canonical vector set
 * (SW-006) through the rig (mascot-rig.ts), with the brand lower third and
 * the logo sting on the side the presenter leaves free.
 *
 * The SVG files are fetched as text and parsed once per tab; each frame draws
 * one pose, whole, as inline SVG with the rig's transforms on the moving
 * groups, one face, whole, in place of the pose's own #face, and the talking
 * mouth in place of the face's #mouth while the narration speaks. Nothing is
 * ever drawn at partial opacity (NARR-1): a face changes by a blink cut (its
 * eyes shut, the swap on a shut frame, open in the new face) and a pose by a
 * hard swap on the low point of a squash about the soles (RIG_CHANGES).
 *
 * An episode's frame render skips a connective segment by a hash of its data,
 * not of this code. A change here that a viewer could see needs a bump of
 * FRAME_RENDER_VERSION (modules/episode-media/src/presenter-spec.ts), or
 * segments already rendered keep the old picture.
 */

const LOAD_TIMEOUT_MS = 120_000;

// ── Loading the vector set ───────────────────────────────────────────────────

const pathOf = (ref: string) => ref.replace(/[?#].*$/, '');

/** One file of the set as text. Anything but an .svg is refused before it is fetched: the rig never touches a raster. */
const fetchSvg = async (ref: string, what: string): Promise<string> => {
  if (!/\.svg$/i.test(pathOf(ref))) throw new Error(`${what} ("${ref}") is not an SVG file: the presenter draws the mascot only from its vector set`);
  const res = await fetch(assetSrc(ref));
  if (!res.ok) throw new Error(`Could not load ${what} ("${ref}"): HTTP ${res.status}`);
  return res.text();
};

const fetchEach = async <K extends string>(refs: Record<K, string>, what: (k: K) => string): Promise<Record<K, string>> => {
  const entries = await Promise.all((Object.entries(refs) as [K, string][]).map(async ([k, ref]) => [k, await fetchSvg(ref, what(k))] as const));
  return Object.fromEntries(entries) as Record<K, string>;
};

const rigs = new Map<string, Promise<MascotRig>>();

/** The vector set fetched, parsed and checked once per tab (presenter scenes with the same files share it). */
export const loadMascotRig = (files: PresenterMascotFiles): Promise<MascotRig> => {
  const key = JSON.stringify(files);
  let p = rigs.get(key);
  if (!p) {
    p = (async () => {
      const [master, heads, poses, mouths] = await Promise.all([
        fetchSvg(files.master, 'The mascot master'),
        fetchEach(files.heads, (e) => `The head "${e}"`),
        fetchEach(files.poses, (pose) => `The pose "${pose}"`),
        fetchEach(files.mouths, (m) => `The mouth "${m}"`),
      ]);
      return buildMascotRig({ master, heads, poses, mouths });
    })();
    p.catch(() => rigs.delete(key));
    rigs.set(key, p);
  }
  return p;
};

/**
 * The rig, holding the frame (delayRender) from mount until the caller
 * releases it (once the mascot is drawn) or unmounts; a bad file fails the
 * render.
 */
export const useMascotRig = (files: PresenterMascotFiles): { rig: MascotRig | null; release: () => void } => {
  const key = JSON.stringify(files);
  const [handle] = useState(() => delayRender('Loading the mascot vector set', { timeoutInMilliseconds: LOAD_TIMEOUT_MS }));
  const [rig, setRig] = useState<MascotRig | null>(null);
  const released = useRef(false);
  const release = useCallback(() => {
    if (released.current) return;
    released.current = true;
    continueRender(handle);
  }, [handle]);
  useEffect(() => {
    let alive = true;
    loadMascotRig(JSON.parse(key) as PresenterMascotFiles).then(
      (r) => alive && setRig(r),
      (err: unknown) => cancelRender(err instanceof Error ? err : new Error(String(err))),
    );
    return () => {
      alive = false;
    };
  }, [key]);
  useEffect(() => release, [release]);
  return { rig, release };
};

// ── Drawing a parsed SVG tree ────────────────────────────────────────────────

const RENAMED: Record<string, string> = { 'xlink:href': 'href', 'xml:space': 'xmlSpace', class: 'className' };
const DROPPED = new Set(['xmlns', 'xmlns:xlink', 'version']);
const SKIPPED = new Set(['title', 'desc', 'metadata']);

/** An SVG attribute's React prop name (stroke-width → strokeWidth). */
const propName = (k: string) => RENAMED[k] ?? (/^(data|aria)-/.test(k) ? k : k.replace(/[-:]([a-z])/g, (_, c: string) => c.toUpperCase()));

/** An element's attributes as React props, its id and its references moved into the drawing's namespace (inline SVGs share one id space). */
const svgProps = (attrs: Record<string, string>, ns: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (DROPPED.has(k)) continue;
    let value = v;
    if (k === 'id') value = ns + v;
    else if ((k === 'href' || k === 'xlink:href') && v.startsWith('#')) value = `#${ns}${v.slice(1)}`;
    else if (v.includes('url(')) value = v.replace(/url\(\s*#([^)\s]+)\s*\)/g, (_, id: string) => `url(#${ns}${id})`);
    out[propName(k)] = value;
  }
  return out;
};

interface DrawContext {
  ns: string;
  /** The rig's transform for a moving group, by its id in the file. */
  transforms?: Partial<Record<string, string>>;
  /** Drawn in place of the element with id "face". */
  face?: ReactNode;
}

const draw = (node: SvgNode, c: DrawContext, key: string | number): ReactNode => {
  if ('comment' in node) return null;
  if ('text' in node) return node.text;
  if (SKIPPED.has(node.tag)) return null;
  const id = node.attrs.id;
  if (id === 'face' && c.face !== undefined) return <Fragment key={key}>{c.face}</Fragment>;
  const props: Record<string, unknown> = svgProps(node.attrs, c.ns);
  const transform = id ? c.transforms?.[id] : undefined;
  // A moving group carries no transform of its own (buildMascotRig refuses one), so the rig's replaces nothing.
  if (transform) props.transform = transform;
  props.key = key;
  return createElement(node.tag, props, ...node.children.map((child, i) => draw(child, c, i)));
};

/** How far his eyes are shut at a frame: by a change of face or pose (any face), or by the narrator's natural blink. */
interface EyesShut {
  /** A blink cut's or a pose change's closure (RIG_CHANGES): every face shuts its eyes, the excited face's arcs too. */
  change: number;
  /** The living narrator's natural blink (narrator-motion.ts): only faces whose eyes are filled shapes blink. */
  blink?: number | undefined;
}

/**
 * The face: the expression's #face as its file draws it at rest, with the talking mouth in place of its own while the
 * narration speaks (faceTree), and its #eyes shut as far as a change or a blink shuts them; none: the face as before.
 */
const faceNode = (rig: MascotRig, face: FaceLayer, ns: string, shut: EyesShut): ReactNode => {
  const rest = rig.faces[face.expression].group;
  const tree = faceTree(rig, face);
  if (shut.change > 0) {
    const eyes = shutEyes(rest, shut.change);
    if (eyes && 'transform' in eyes) return draw(tree, { ns, transforms: { eyes: eyes.transform } }, 'face');
    if (eyes) return draw({ ...tree, children: tree.children.map((c) => (isElement(c) && c.attrs.id === 'eyes' ? eyes.eyes : c)) }, { ns }, 'face');
  }
  const blink = shut.blink ? eyesTransform(rest, shut.blink) : undefined;
  return draw(tree, blink ? { ns, transforms: { eyes: blink } } : { ns }, 'face');
};

/** A squash about the soles' middle (FIGURE_BOX's, master units), or undefined: none. */
const squashTransform = (s: RigSquash): string | undefined => {
  if (s.x === 1 && s.y === 1) return undefined;
  const cx = (FIGURE_BOX.x0 + FIGURE_BOX.x1) / 2;
  const cy = FIGURE_BOX.y1;
  return `translate(${cx} ${cy}) scale(${+s.x.toFixed(5)} ${+s.y.toFixed(5)}) translate(${-cx} ${-cy})`;
};

// ── The mascot ───────────────────────────────────────────────────────────────

type Box = ReturnType<typeof mascotBox>;

/** The sticker halo (SW-013) as an SVG filter in master units: the figure's alpha grown round, flooded white, under the figure. */
export const HaloFilter: FC<{ id: string }> = ({ id }) => {
  const blur = HALO.widthUnits * HALO.blurOfWidth;
  return (
    <filter id={id} x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
      <feGaussianBlur in="SourceAlpha" stdDeviation={+blur.toFixed(3)} />
      <feComponentTransfer result="grown">
        <feFuncA type="linear" slope={HALO.slope} intercept={+(-HALO.slope * HALO.cut).toFixed(4)} />
      </feComponentTransfer>
      <feFlood floodColor="#FFFFFF" />
      <feComposite in2="grown" operator="in" result="halo" />
      <feMerge>
        <feMergeNode in="halo" />
        <feMergeNode in="SourceGraphic" />
      </feMerge>
    </filter>
  );
};

const PoseDrawing: FC<{
  rig: MascotRig;
  pose: PresenterPose;
  transforms: Record<string, string>;
  face: FaceLayer;
  shut: EyesShut;
  squash: RigSquash;
  ns: string;
  box: Box;
  halo: boolean;
}> = ({ rig, pose, transforms, face, shut, squash, ns, box, halo }) => {
  const root = rig.poses[pose];
  const faceNs = `${ns}f-`;
  const drawing = root.children.map((child, i) => draw(child, { ns, transforms, face: faceNode(rig, face, faceNs, shut) }, i));
  const haloed = halo ? <g filter={`url(#${ns}halo)`}>{drawing}</g> : drawing;
  const squashed = squashTransform(squash);
  return (
    <svg viewBox={root.attrs.viewBox} width={box.width} height={box.height} style={{ position: 'absolute', left: box.left, top: box.top, overflow: 'visible' }}>
      <defs>
        {rig.faceDefs.map((def, i) => draw(def, { ns: faceNs }, i))}
        {halo && <HaloFilter id={`${ns}halo`} />}
      </defs>
      {squashed ? <g transform={squashed}>{haloed}</g> : haloed}
    </svg>
  );
};

/**
 * The mascot at a frame of its timeline, its master canvas in `box` (px): a presenter scene's, and the story's narrator
 * (narrator-overlay.tsx). One pose and one face, whole, at every frame (presenterFrame); a change shuts his eyes and a
 * pose change squashes him. `blink`: how far a natural blink shuts his eyes (the narrator's living motion, which keeps
 * its blinks clear of the changes; absent or 0: open).
 */
export const Mascot: FC<{ rig: MascotRig; tl: PresenterTimeline; frame: number; box: Box; ns: string; halo: boolean; blink?: number }> = ({ rig, tl, frame, box, ns, halo, blink }) => {
  const shown = presenterFrame(tl, frame);
  const t = frame / tl.fps;
  return (
    <AbsoluteFill>
      <PoseDrawing
        rig={rig}
        pose={shown.pose}
        transforms={rigTransforms(rig.pivots, shown.pose, shown.motion, t)}
        face={shown.face}
        shut={{ change: shown.eyes, blink }}
        squash={shown.squash}
        ns={`${ns}${shown.pose}-`}
        box={box}
        halo={halo}
      />
    </AbsoluteFill>
  );
};

// ── Backdrop, sting, layout ──────────────────────────────────────────────────

/**
 * The backdrop, cover-fitted, blurred and darkened once into a canvas (a CSS
 * blur would be filtered again on every frame). It is drawn larger than the
 * frame by three blur radii, so the blur never pulls in transparent edges.
 * Once drawn, it reports its mean luma behind the figure (`behind`, px).
 */
const Backdrop: FC<{ image: string; darken: number; blurPx: number; behind: { x: number; y: number; w: number; h: number }; onLuma: (luma: number) => void }> = ({
  image,
  darken,
  blurPx,
  behind,
  onLuma,
}) => {
  const { width, height, u } = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  const { images, release } = useImages([image]);
  useLayoutEffect(() => {
    const img = images?.[0];
    const ctx = canvas.current?.getContext('2d');
    if (!img || !ctx) return;
    const blur = blurPx * u;
    const pad = Math.ceil(blur * 3);
    const iw = img.naturalWidth || width;
    const ih = img.naturalHeight || height;
    const s = Math.max((width + 2 * pad) / iw, (height + 2 * pad) / ih);
    ctx.clearRect(0, 0, width, height);
    ctx.filter = blur > 0 ? `blur(${blur.toFixed(2)}px)` : 'none';
    ctx.drawImage(img, (width - iw * s) / 2, (height - ih * s) / 2, iw * s, ih * s);
    ctx.filter = 'none';
    if (darken > 0) {
      ctx.fillStyle = `rgba(0,0,0,${darken})`;
      ctx.fillRect(0, 0, width, height);
    }
    const x = Math.max(0, Math.floor(behind.x));
    const y = Math.max(0, Math.floor(behind.y));
    const w = Math.min(width - x, Math.ceil(behind.w));
    const h = Math.min(height - y, Math.ceil(behind.h));
    onLuma(w > 0 && h > 0 ? meanLuma(ctx.getImageData(x, y, w, h).data) : 255);
    release();
  }, [images, release, width, height, u, blurPx, darken, behind.x, behind.y, behind.w, behind.h, onLuma]);
  return <canvas ref={canvas} width={width} height={height} style={{ position: 'absolute', left: 0, top: 0, width, height, background: '#000' }} />;
};

/** The side the lower third and the sting take: away from the presenter (a centred presenter leaves the lower third the left, the sting the right). */
const freeSide = (placement: PresenterPlacement, what: 'lowerThird' | 'sting'): 'left' | 'right' =>
  placement === 'left' ? 'right' : placement === 'right' ? 'left' : what === 'lowerThird' ? 'left' : 'right';

/** The width (px) between the frame's edge on `side` and the figure, less a margin. */
const freeWidth = (box: Box, frameWidth: number, side: 'left' | 'right', margin: number) =>
  Math.max(0, side === 'right' ? frameWidth - (box.left + FIGURE_BOX.x1 * box.unit) - margin : box.left + FIGURE_BOX.x0 * box.unit - margin);

/** The logo sting's timing (frames). */
export const STING = {
  /** logo-in: lands from this frame (after the boundary's fade in), springing to size. */
  landFrom: 5,
  /** logo-out: holds until this frame, then leaves over leaveFrames. */
  holdUntil: 12,
  leaveFrames: 10,
} as const;

const Sting: FC<{ kind: PresenterSting; logo: string; side: 'left' | 'right'; box: Box }> = ({ kind, logo, side, box }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { width, height, u } = useTheme();
  const margin = 56 * u;
  const w = Math.min(width * 0.46, freeWidth(box, width, side, margin) - margin);
  if (w <= 0) return null;
  let scale = 1;
  let opacity = 1;
  let lift = 0;
  let turn = 0;
  if (kind === 'logo-in') {
    const s = spring({ frame: frame - STING.landFrom, fps, config: { damping: 15, mass: 0.6, stiffness: 140 } });
    scale = 0.6 + 0.4 * s;
    turn = -7 * (1 - s);
    lift = 36 * u * (1 - s);
    opacity = interpolate(frame, [STING.landFrom, STING.landFrom + 5], [0, 1], clamp);
  } else {
    const k = interpolate(frame, [STING.holdUntil, STING.holdUntil + STING.leaveFrames], [0, 1], clamp);
    scale = 1 - 0.18 * k * k;
    opacity = 1 - k;
    lift = -24 * u * k * k;
  }
  if (opacity <= 0) return null;
  const left = side === 'right' ? width - margin - w : margin;
  return (
    <Img
      src={assetSrc(logo)}
      style={{
        position: 'absolute',
        left,
        top: height * 0.1,
        width: w,
        height: height * 0.52,
        objectFit: 'contain',
        opacity,
        transform: `translateY(${lift.toFixed(2)}px) rotate(${turn.toFixed(3)}deg) scale(${scale.toFixed(4)})`,
      }}
    />
  );
};

/** A stable id prefix for this scene's inline SVG (React ids carry characters an SVG reference would have to escape). */
const useNamespace = () => `m${useId().replace(/[^A-Za-z0-9]/g, '')}-`;

/**
 * The frames the presenter's blinks start on in his scene (KI-983): the stories' narrator's rule, clear of his own
 * changes of face and pose.
 */
export const presenterBlinks = (tl: Pick<PresenterTimeline, 'beats' | 'frames' | 'fps'>): number[] =>
  blinksClearOf(blinkStarts(tl.frames, tl.fps), rigChanges(tl.beats, tl.frames), tl.fps);

export const PresenterScene: FC<{ params: RenderPresenterParams }> = ({ params }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const frames = useSceneFrames();
  const { width, height, u } = useTheme();
  const { rig, release } = useMascotRig(params.mascot);
  const [halo, setHalo] = useState<boolean | null>(null);
  const onLuma = useCallback((luma: number) => setHalo(needsHalo(luma)), []);
  const ns = useNamespace();
  const levels = useMemo(() => decodeMouthLevels(params.mouth.levels), [params.mouth.levels]);
  const tl = useMemo(() => presenterTimeline(params.track, levels, frames, fps), [params.track, levels, frames, fps]);
  // Between his changes his eyes never shut: through a long ending he stared (HOST-4). Without the flag they stay
  // open, as before.
  const blinks = useMemo(() => (params.blink ? presenterBlinks(tl) : []), [params.blink, tl]);
  const box = mascotBox(width, height, params.placement, params.scale);
  const behind = { x: box.left + FIGURE_BOX.x0 * box.unit, y: box.top + FIGURE_BOX.y0 * box.unit, w: (FIGURE_BOX.x1 - FIGURE_BOX.x0) * box.unit, h: (FIGURE_BOX.y1 - FIGURE_BOX.y0) * box.unit };
  const drawn = rig !== null && halo !== null;
  // The frame is held until the mascot is drawn, with its halo decided from the backdrop.
  useLayoutEffect(() => {
    if (drawn) release();
  }, [drawn, release]);
  const lt = params.lowerThird;
  const ltSide = freeSide(params.placement, 'lowerThird');
  return (
    <AbsoluteFill>
      <Backdrop image={params.backdrop.image} darken={params.backdrop.darken} blurPx={params.backdrop.blurPx} behind={behind} onLuma={onLuma} />
      {drawn && <Mascot rig={rig} tl={tl} frame={frame} box={box} ns={ns} halo={halo} blink={blinkAt({ blinks }, frame)} />}
      {params.sting && params.logo && <Sting kind={params.sting} logo={params.logo} side={freeSide(params.placement, 'sting')} box={box} />}
      {lt && (
        <LowerThird
          kicker={lt.kicker}
          title={lt.title}
          inFrame={msToFrame(lt.fromMs, fps)}
          outFrame={msToFrame(lt.toMs, fps)}
          side={ltSide}
          maxWidth={Math.max(width * 0.3, freeWidth(box, width, ltSide, 40 * u))}
          bottom={lt.bottom}
        />
      )}
    </AbsoluteFill>
  );
};
