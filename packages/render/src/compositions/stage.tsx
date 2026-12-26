import type { RenderStageParams, StageActor, StagePop, StageProp, StageSet, StageShape } from '@docengine/core';
import { type FC, useMemo } from 'react';
import { AbsoluteFill, Img, random, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { Effect } from './effects.tsx';
import { usePreload } from './images.ts';
import { SceneLabel } from './parts.tsx';
import {
  actorBodyAt,
  actorMotionAt,
  cameraAt,
  cameraTransform,
  castGradeOf,
  closingAt,
  facingAt,
  mixColour,
  popWobble,
  poseIndexAt,
  poseShiftOf,
  propAt,
  propMirroredAt,
  ridesShownAt,
  rotationAt,
  shrunkToward,
  STAGE_SPRINGS,
  stageMotionOf,
  swayKeyOf,
  turnAbout,
} from './stage-motion.ts';
import { assetSrc, useTheme } from './theme.tsx';
import { msToFrame } from './timing.ts';

/**
 * The stage: a cut-out cartoon scene, or an illustrated one. A set under a
 * camera; on it shapes, actors and props in zIndex order, pops on top, light
 * effects over all, the scene's label outside the camera. Positions and
 * timing come from the spec; the acting (springs, bob, wobble, squash, hops,
 * arcs, landings) is the same for every scene, as functions of the frame
 * (stage-motion.ts), and the style pack's motion says whether it is the
 * cartoon's or calm.
 */

const INK = '#111111';
const POP_Z = 1000;
const BACKDROP_Z = -1000;

/** ms from the scene start → the scene's frame; and the frame → ms. */
const useSceneMs = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return { frame, fps, ms: (frame * 1000) / fps };
};

const shadow = (u: number, big = true) => (big ? `drop-shadow(0 ${8 * u}px ${6 * u}px rgba(0,0,0,0.35))` : `drop-shadow(0 ${6 * u}px ${5 * u}px rgba(0,0,0,0.3))`);

// ── Set ──────────────────────────────────────────────────────────────────────

const Backdrop: FC<{ set: StageSet }> = ({ set }) => {
  const { ms } = useSceneMs();
  const { width, height } = useTheme();
  if (set.background) {
    const picture = <Img src={assetSrc(set.background)} style={{ position: 'absolute', left: 0, top: 0, width, height, objectFit: 'cover' }} />;
    if (!set.foot) return picture;
    // The picture's plain foot carried down under it (KI-783), a pixel into it so no seam shows.
    return (
      <>
        <div style={{ position: 'absolute', left: 0, top: height - 1, width, height: Math.ceil(set.foot * height) + 1, background: set.colour }} />
        {picture}
      </>
    );
  }
  if (set.pattern !== 'sunburst') return null;
  const side = Math.hypot(width, height) * 1.05;
  const light = mixColour(set.colour, '#ffffff', 0.3);
  return (
    <div
      style={{
        position: 'absolute',
        left: (width - side) / 2,
        top: (height - side) / 2,
        width: side,
        height: side,
        background: `repeating-conic-gradient(from 0deg at 50% 50%, ${light} 0deg 10deg, ${set.colour} 10deg 20deg)`,
        transform: `rotate(${+(ms * 0.0075).toFixed(3)}deg)`,
      }}
    />
  );
};

// ── Shapes ───────────────────────────────────────────────────────────────────

const ShapeBody: FC<{ shape: StageShape; cx: number; cy: number; w: number; h: number; sw: number; frameW: number; frameH: number }> = ({ shape, cx, cy, w, h, sw, frameW, frameH }) => {
  const stroke = sw > 0 ? (shape.stroke ?? INK) : 'none';
  switch (shape.kind) {
    case 'rect':
      return <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx={Math.min(w, h) * 0.08} fill={shape.fill ?? 'none'} stroke={stroke} strokeWidth={sw} />;
    case 'ellipse':
      return <ellipse cx={cx} cy={cy} rx={w / 2} ry={h / 2} fill={shape.fill ?? 'none'} stroke={stroke} strokeWidth={sw} />;
    case 'line':
      return <line x1={cx - w / 2} y1={cy} x2={cx + w / 2} y2={cy} stroke={shape.stroke ?? INK} strokeWidth={Math.max(1, sw)} strokeLinecap="round" />;
    case 'bubble': {
      const fill = shape.fill ?? '#ffffff';
      const rx = w / 2;
      const ry = h / 2;
      const trail = [];
      if (shape.tail) {
        const tx = shape.tail.x * frameW;
        const ty = shape.tail.y * frameH;
        const ang = Math.atan2((ty - cy) / Math.max(ry, 1e-6), (tx - cx) / Math.max(rx, 1e-6));
        const ex = cx + rx * Math.cos(ang);
        const ey = cy + ry * Math.sin(ang);
        const r0 = Math.min(rx, ry);
        for (const [t, r] of [
          [0.3, 0.13],
          [0.6, 0.09],
          [0.88, 0.055],
        ] as const) {
          trail.push(<circle key={t} cx={ex + (tx - ex) * t} cy={ey + (ty - ey) * t} r={r0 * r} fill={fill} stroke={stroke} strokeWidth={sw * 0.8} />);
        }
      }
      return (
        <>
          {trail}
          <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={fill} stroke={stroke} strokeWidth={sw} />
        </>
      );
    }
  }
};

const Shape: FC<{ shape: StageShape }> = ({ shape }) => {
  const { frame, fps, ms } = useSceneMs();
  const { width, height, u, style } = useTheme();
  // Shrinking away once its time is over (KI-983); the turn and the opening go on under it.
  const closing = closingAt(shape, ms);
  if (closing <= 0) return null;
  const appear = shape.atMs > 0 ? spring({ frame: frame - msToFrame(shape.atMs, fps), fps, config: STAGE_SPRINGS[stageMotionOf(style)].appear }) : 1;
  const cx = shape.x * width;
  const cy = shape.y * height;
  // It shrinks into its own middle, or into the point it is given: a close-up's line stays on its circle to the last.
  const to = shape.shrinksTo ?? shape;
  const x = shrunkToward(cx, to.x * width, closing);
  const y = shrunkToward(cy, to.y * height, closing);
  const rot = rotationAt(shape.rotationKeys, ms);
  const sw = (shape.strokeWidth ?? 6) * u;
  return (
    <svg width={width} height={height} style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', zIndex: shape.zIndex, filter: shadow(u, false) }}>
      <g transform={`translate(${x} ${y}) rotate(${+rot.toFixed(3)}) scale(${+(appear * closing).toFixed(5)}) translate(${-cx} ${-cy})`}>
        <ShapeBody shape={shape} cx={cx} cy={cy} w={shape.w * width} h={shape.h * height} sw={sw} frameW={width} frameH={height} />
      </g>
    </svg>
  );
};

// ── Actors ───────────────────────────────────────────────────────────────────

const Actor: FC<{ actor: StageActor; sway: string; startMs: number; filter?: string }> = ({ actor, sway, startMs, filter }) => {
  const { frame, fps, ms } = useSceneMs();
  const { width, height, u, style } = useTheme();
  const motion = stageMotionOf(style);
  // Walking on or off a side, or popping in or out where they stand (the KI-749 check measures walks the same way).
  const moving = actorMotionAt(actor, frame, fps, motion, width, height);
  if (!moving) return null;
  const h = actor.height * height;
  const footX = actor.x * width;
  const footY = actor.y * height;
  const scale = moving.scale;
  // Their sway is the person's own, on the video's clock (KI-983): it runs on through a cut within a place.
  const body = actorBodyAt(actor, ms, random(`sway:${sway}`) * Math.PI * 2, motion, startMs + ms);
  const pose = actor.poses[poseIndexAt(actor.poses, ms)]!;
  // The way it faces now: its flip, turned round at each of its turns so far (KI-740).
  const flip = facingAt(actor, ms);
  // The pose moved sideways so the head stays where the first pose had it (KI-735), mirrored with the actor.
  const shift = poseShiftOf(pose, h, flip);
  const left = footX + shift + moving.dx;
  const top = footY + moving.dy - body.lift * h;
  // One head size whatever the pose does (STAGE-1): a seated or crouching pose is drawn smaller, its feet where they were.
  const ph = h * (pose.scale ?? 1);
  return (
    <div
      style={{
        position: 'absolute',
        left,
        top,
        height: ph,
        zIndex: actor.zIndex,
        transform: `translate(-50%, -100%) rotate(${+body.tilt.toFixed(3)}deg) scale(${+(scale * body.wide).toFixed(5)}, ${+(scale * body.tall).toFixed(5)})`,
        transformOrigin: '50% 100%',
        // The set's light on the person (and their name tag), as on the whole cast.
        ...(filter ? { filter } : {}),
      }}
    >
      <Img src={assetSrc(pose.sprite)} style={{ height: ph, display: 'block', transform: flip ? 'scaleX(-1)' : undefined, filter: shadow(u) }} />
      {actor.label && (
        <div
          style={{
            position: 'absolute',
            // Over the head, which a pose's sideways move keeps in place (KI-735).
            left: shift ? `calc(50% - ${+shift.toFixed(2)}px)` : '50%',
            top: -18 * u,
            transform: 'translate(-50%, -100%)',
            whiteSpace: 'nowrap',
            padding: `${4 * u}px ${14 * u}px`,
            borderRadius: 999,
            background: '#ffffff',
            border: `${4 * u}px solid ${INK}`,
            color: INK,
            fontFamily: style.fonts.display,
            fontWeight: 800,
            fontSize: 30 * u,
          }}
        >
          {actor.label}
        </div>
      )}
    </div>
  );
};

// ── Props ────────────────────────────────────────────────────────────────────

const Prop: FC<{ prop: StageProp; shapes: readonly StageShape[]; filter?: string }> = ({ prop, shapes, filter }) => {
  const { ms } = useSceneMs();
  const { width, height, u, style } = useTheme();
  const st = propAt(prop, ms, stageMotionOf(style));
  if (!st) return null;
  const h = prop.height * height;
  let x = st.x * width;
  let y = st.y * height - st.lift * u - st.bounce * h * st.scale;
  let rotation = st.rotation;
  let closing = 1;
  const host = prop.attachTo !== undefined ? shapes.find((s) => s.id === prop.attachTo) : undefined;
  if (!ridesShownAt(host, ms)) return null;
  if (host) {
    const r = rotationAt(host.rotationKeys, ms);
    ({ x, y } = turnAbout(x, y, host.x * width, host.y * height, r));
    rotation += r;
    // It shrinks away with its shape, toward the shape's middle (KI-983).
    closing = closingAt(host, ms);
    x = shrunkToward(x, host.x * width, closing);
    y = shrunkToward(y, host.y * height, closing);
  }
  const drawn = st.scale * closing;
  return (
    <Img
      src={assetSrc(prop.sprite)}
      style={{
        position: 'absolute',
        left: x,
        top: y,
        height: h,
        zIndex: prop.zIndex,
        // Mirrored where it is drawn facing the other way than it flies (KI-802), turned round at each of its turns.
        transform: `translate(-50%, -50%) rotate(${+rotation.toFixed(3)}deg) scale(${+(drawn * st.squash * (propMirroredAt(prop, ms) ? -1 : 1)).toFixed(5)}, ${+(drawn / st.squash).toFixed(5)})`,
        // A piece of the set (cut from it) casts no shadow, or its cut edges would show on the set; its filter is the
        // set's grade (KI-787). Anything else casts its shadow, then takes the cast's light.
        filter: (prop.piece ? filter : [shadow(u, false), filter].filter(Boolean).join(' ')) || undefined,
      }}
    />
  );
};

// ── Pops ─────────────────────────────────────────────────────────────────────

const Pop: FC<{ pop: StagePop }> = ({ pop }) => {
  const { frame, fps, ms } = useSceneMs();
  const { width, height, u, style } = useTheme();
  const out = closingAt(pop, ms);
  if (out <= 0) return null;
  const motion = stageMotionOf(style);
  const k = spring({ frame: frame - msToFrame(pop.atMs, fps), fps, config: STAGE_SPRINGS[motion].pop });
  const size = pop.size * u;
  return (
    <div
      style={{
        position: 'absolute',
        left: pop.x * width,
        top: pop.y * height,
        zIndex: POP_Z,
        transform: `translate(-50%, -50%) scale(${+(k * out).toFixed(5)}) rotate(${+(pop.rotation + popWobble(frame, motion)).toFixed(3)}deg)`,
        fontFamily: style.fonts.display,
        fontWeight: 900,
        fontSize: size,
        lineHeight: 1,
        color: pop.colour,
        WebkitTextStroke: `${size / 16}px ${INK}`,
        paintOrder: 'stroke fill',
        whiteSpace: 'nowrap',
      }}
    >
      {pop.text}
    </div>
  );
};

// ── Scene ────────────────────────────────────────────────────────────────────

/** `seed` names the scene (its filters, its effects); `startMs`: where it starts on the video's clock (people sway on it). */
export const StageScene: FC<{ params: RenderStageParams; seed: string; startMs: number }> = ({ params, seed, startMs }) => {
  const { ms } = useSceneMs();
  const { width, height } = useTheme();
  const sprites = useMemo(
    () => [...(params.set.background ? [params.set.background] : []), ...params.actors.flatMap((a) => a.poses.map((p) => p.sprite)), ...params.props.map((p) => p.sprite)],
    [params],
  );
  const ready = usePreload(sprites);
  const cam = cameraAt(params.camera.keys, ms);
  const amb = params.set.ambient;
  const ambientId = `ambient-${String(seed).replace(/[^A-Za-z0-9_-]/g, '')}`;
  // A time-of-day grade (keepPops): the set takes it in full, the cast a share of it, so people read at night (STAGE-1).
  const grade = params.set.tint?.keepPops ? castGradeOf(params.set.tint) : null;
  const gradeId = `grade-${String(seed).replace(/[^A-Za-z0-9_-]/g, '')}`;
  const castFilter = [amb ? `url(#${ambientId})` : null, grade ? `url(#${gradeId})` : null].filter(Boolean).join(' ');
  // A piece of the set (KI-787) is the set's own picture: none of the cast's light, the set's grade in full (the
  // multiply it is laid with, as a matrix: 1 - o + o·c), so it is the picture round it.
  const pieceGrade = params.set.tint?.keepPops && params.props.some((p) => p.piece) ? castGradeOf(params.set.tint, 1) : null;
  const pieceGradeId = `piece-${String(seed).replace(/[^A-Za-z0-9_-]/g, '')}`;
  const pieceFilter = pieceGrade ? `url(#${pieceGradeId})` : undefined;
  // A time-of-day grade, and an effect over the frame, covers the picture and the foot it carries down (KI-783).
  const footPx = Math.ceil((params.set.foot ?? 0) * height);
  const graded = { position: 'absolute', left: 0, top: 0, width, height: height + footPx } as const;
  return (
    <AbsoluteFill style={{ background: params.set.colour, overflow: 'hidden' }}>
      {(amb || grade) && (
        <svg width={0} height={0} style={{ position: 'absolute' }} aria-hidden>
          {amb && (
            <filter id={ambientId} colorInterpolationFilters="sRGB">
              <feColorMatrix type="matrix" values={`${amb.r} 0 0 0 0  0 ${amb.g} 0 0 0  0 0 ${amb.b} 0 0  0 0 0 1 0`} />
            </filter>
          )}
          {grade && (
            <filter id={gradeId} colorInterpolationFilters="sRGB">
              <feColorMatrix type="matrix" values={`${grade.r} 0 0 0 0  0 ${grade.g} 0 0 0  0 0 ${grade.b} 0 0  0 0 0 1 0`} />
            </filter>
          )}
          {pieceGrade && (
            <filter id={pieceGradeId} colorInterpolationFilters="sRGB">
              <feColorMatrix type="matrix" values={`${pieceGrade.r} 0 0 0 0  0 ${pieceGrade.g} 0 0 0  0 0 ${pieceGrade.b} 0 0  0 0 0 1 0`} />
            </filter>
          )}
        </svg>
      )}
      {ready && (
        <div style={{ position: 'absolute', left: 0, top: 0, width, height, transform: cameraTransform(cam, width, height), transformOrigin: '50% 50%' }}>
          {/* The world is its own stacking context (zIndex orders the things on stage); effects after it blend over all of it. */}
          <div style={{ position: 'absolute', inset: 0, isolation: 'isolate' }}>
            <div style={{ position: 'absolute', inset: 0, zIndex: BACKDROP_Z }}>
              <Backdrop set={params.set} />
              {params.set.tint?.keepPops && (
                // The time-of-day grade on the set in full (the cast takes a share of it through its filter; comic text none).
                <div style={{ ...graded, background: params.set.tint.colour, opacity: params.set.tint.opacity, mixBlendMode: 'multiply', pointerEvents: 'none' }} />
              )}
            </div>
            {params.shapes.map((s) => (
              <Shape key={s.id} shape={s} />
            ))}
            {/* The cast graded to the set's own light (one colour matrix on each sprite; a piece of the set takes the set's */}
            {/* grade instead, KI-787), ordered inside by zIndex. Graded, the cast is its own stacking context, as it always */}
            {/* was: it sits where its actors would (above the shapes, under the pops). */}
            <div style={{ position: 'absolute', inset: 0, ...(castFilter ? { zIndex: 10 } : {}) }}>
              {params.actors.map((a) => (
                <Actor key={a.id} actor={a} sway={swayKeyOf(a, params.actors)} startMs={startMs} {...(castFilter ? { filter: castFilter } : {})} />
              ))}
              {params.props.map((p) => {
                const filter = p.piece ? pieceFilter : castFilter || undefined;
                return <Prop key={p.id} prop={p} shapes={params.shapes} {...(filter ? { filter } : {})} />;
              })}
            </div>
            {params.pops.map((p, i) => (
              <Pop key={i} pop={p} />
            ))}
          </div>
          {params.set.tint && !params.set.tint.keepPops && (
            // Time of day (night, dusk, candlelight) over the whole stage: sprites are always drawn in flat even light.
            <div style={{ ...graded, background: params.set.tint.colour, opacity: params.set.tint.opacity, mixBlendMode: 'multiply', pointerEvents: 'none' }} />
          )}
          {params.effects.map((e, i) => (
            <Effect key={`${e.kind}${i}`} effect={e} seed={`${seed}:${i}`} foot={footPx} />
          ))}
        </div>
      )}
      {params.label && <SceneLabel text={params.label} tag={params.labelStyle === 'tag'} />}
    </AbsoluteFill>
  );
};
