import { narratorBleeds, type NarratorSize, type PresenterPose, type RenderNarrator, type RenderScene, type RenderSpec } from '@docengine/core';
import { type FC, type ReactNode, useId, useLayoutEffect, useMemo } from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame, useVideoConfig } from 'remotion';
import { CaptionLayer } from './caption-layer.tsx';
import { ChartScene } from './chart.tsx';
import { ClipScene } from './clip.tsx';
import { DocumentScene } from './document.tsx';
import { useStyleFonts } from './fonts.ts';
import { MapScene } from './map.tsx';
import { FIGURE_BOX, NO_SQUASH, presenterFrame } from './mascot-rig.ts';
import { MotionScene } from './motion.tsx';
import { type ModeFrame, modeFrames, modeLimits, zoomedCanvas } from './narrator-modes.ts';
import { blinkAt, bodyLimits, bodyOrigin, narratorBody } from './narrator-motion.ts';
import { type NarratorCanvas, narratorBox, narratorLife, narratorShown, narratorTimeline, narratorWindowFrames } from './narrator-overlay.tsx';
import { PaintedScene } from './painted.tsx';
import { Grade, Grain, SceneLabel } from './parts.tsx';
import { Mascot, PresenterScene, useMascotRig } from './presenter.tsx';
import { StageScene } from './stage.tsx';
import { makeTheme, SceneFramesProvider, ThemeProvider, useTheme } from './theme.tsx';
import { boundaryShade, type SceneTiming, sceneOpacity, sceneTimings, specFrames } from './timing.ts';
import { TimelineScene } from './timeline.tsx';
import { TitleFlashScene } from './title-flash.tsx';

/**
 * A story render with the narrator's modes (NARR-2, a prototype for the owner to choose from:
 * docs/design/NARRATOR_MODES.md): drawn only for a spec whose narrator has `modes` (root.tsx picks it), so every other
 * spec is drawn by episode.tsx exactly as before. It is episode.tsx's composition (the scenes, the grade, the
 * narrator, the captions, the grain, the boundary) with two differences:
 * - the narrator is drawn by NarratorModes: in his corner, or in a moment's mode (narrator-modes.ts), changing size and
 *   place by a squash, a cut, a rise or a drop, never a fade;
 * - a punch scales the scenes and him together toward his corner; the grade, the captions (one fixed band in every
 *   mode), the scenes' honesty labels (lifted out of the scenes: required, never moved or shrunk) and the grain stay
 *   where they are.
 * The build folds this into episode.tsx and narrator-overlay.tsx (with a FRAME_RENDER_VERSION look) once the Shorts
 * changes to those files have merged.
 */

const SceneBody: FC<{ scene: RenderScene }> = ({ scene }) => {
  switch (scene.template) {
    case 'painted':
      return <PaintedScene params={scene.params} seed={scene.id} />;
    case 'map':
      return <MapScene params={scene.params} />;
    case 'document':
      return <DocumentScene params={scene.params} />;
    case 'chart':
      return <ChartScene params={scene.params} />;
    case 'timeline':
      return <TimelineScene params={scene.params} />;
    case 'motion':
      return <MotionScene params={scene.params} />;
    case 'stage':
      return <StageScene params={scene.params} seed={scene.id} />;
    case 'presenter':
      return <PresenterScene params={scene.params} />;
    case 'clip':
      return <ClipScene params={scene.params} />;
    case 'title-flash':
      return <TitleFlashScene params={scene.params} />;
  }
};

const Transition: FC<{ timing: SceneTiming; children: ReactNode }> = ({ timing, children }) => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={{ opacity: sceneOpacity(timing, f) }}>{children}</AbsoluteFill>;
};

const Boundary: FC<{ spec: RenderSpec }> = ({ spec }) => {
  const f = useCurrentFrame();
  if (!spec.boundary) return null;
  const shade = boundaryShade(spec.boundary, specFrames(spec), spec.fps, f);
  return shade > 0 ? <AbsoluteFill style={{ background: '#000', opacity: shade }} /> : null;
};

/** The poses his track shows over frames from .. to − 1 (the moment's size gives way to the widest). */
const posesOver = (beats: readonly { from: number; pose: PresenterPose }[], from: number, to: number): PresenterPose[] => {
  const out = new Set<PresenterPose>();
  beats.forEach((b, i) => {
    const end = beats[i + 1]?.from ?? Infinity;
    if (b.from < to && end > from) out.add(b.pose);
  });
  return [...out];
};

/** Every frame's mode for a spec's narrator (computed once). */
const useModes = (narrator: RenderNarrator) => {
  const { fps, durationInFrames } = useVideoConfig();
  const { width, height } = useTheme();
  return useMemo(() => {
    const windows = narratorWindowFrames(narrator.windows, fps);
    const tl = narratorTimeline(narrator, windows, durationInFrames, fps);
    const corner = narratorBox(narrator, width, height);
    const frames = modeFrames({ modes: narrator.modes!, windows, corner, width, height, fps, frames: durationInFrames, posesIn: (from, to) => posesOver(tl.beats, from, to) });
    return { windows, tl, corner, frames };
  }, [narrator, fps, durationInFrames, width, height]);
};

/** The punch's transform of what it scales (the scenes and the narrator), or none. */
const punchStyle = (m: ModeFrame | undefined) => (m?.zoom ? { transform: `translate(0px, ${m.zoom.dy.toFixed(2)}px) scale(${m.zoom.z.toFixed(4)})`, transformOrigin: `${m.zoom.x.toFixed(2)}px ${m.zoom.y.toFixed(2)}px` } : undefined);

const useNamespace = () => `nm${useId().replace(/[^A-Za-z0-9]/g, '')}-`;

/** The narrator in his corner or in a moment's mode, at the current frame. */
const NarratorModesFigure: FC<{ narrator: RenderNarrator; modes: ReturnType<typeof useModes> }> = ({ narrator, modes }) => {
  const frame = useCurrentFrame();
  const { width, height } = useTheme();
  const { rig, release } = useMascotRig(narrator.files);
  const ns = useNamespace();
  const { windows, tl, corner, frames } = modes;
  const size: NarratorSize = narrator;
  const life = useMemo(() => (narrator.motion ? narratorLife(narrator.motion, tl) : null), [narrator.motion, tl]);
  const cornerLimits = useMemo(() => (life ? bodyLimits(corner, size, width, height) : null), [life, corner, size, width, height]);
  useLayoutEffect(() => {
    if (rig) release();
  }, [rig, release]);
  const shown = narratorShown(windows, corner, frame, narratorBleeds(size));
  if (!rig || !shown) return null;
  const m = frames[frame] ?? { kind: 'corner' as const, box: corner, squash: NO_SQUASH, eyes: 0, dy: 0 };
  // With modes, he comes and goes by a rise and a drop (modes.returns), a cut or a squash: never by a fade or a slide.
  const pops = narrator.modes?.returns === 'pop';
  const box: NarratorCanvas = m.box;
  const rigSquash = presenterFrame(tl, frame).squash;
  const body = life && cornerLimits ? narratorBody(life, tl, frame, modeLimits(cornerLimits, corner, box), m.box === corner ? rigSquash : undefined) : { deg: 0, y: 0 };
  // His own squash for a change of size and place, unless the rig is squashing him for a pose change on the same frames.
  const sq = rigSquash.x === 1 && rigSquash.y === 1 ? m.squash : NO_SQUASH;
  const o = bodyOrigin(box);
  const dx = pops ? 0 : shown.dx;
  const opacity = pops || shown.opacity === undefined ? undefined : shown.opacity;
  const blink = Math.max(life ? blinkAt(life, frame) : 0, m.eyes);
  return (
    <AbsoluteFill style={punchStyle(m)}>
      <AbsoluteFill
        style={{
          transform: `translate(${dx.toFixed(2)}px, ${(body.y + m.dy).toFixed(2)}px) rotate(${body.deg.toFixed(3)}deg) scale(${sq.x.toFixed(4)}, ${sq.y.toFixed(4)})`,
          transformOrigin: `${o.x.toFixed(2)}px ${o.y.toFixed(2)}px`,
          ...(opacity === undefined ? {} : { opacity }),
        }}
      >
        <Mascot rig={rig} tl={tl} frame={frame} box={box} ns={ns} halo={shown.halo} {...(blink > 0 ? { blink } : {})} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

/** The scenes, scaled with a punch. */
const PunchFrame: FC<{ modes: ReturnType<typeof useModes>; children: ReactNode }> = ({ modes, children }) => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={punchStyle(modes.frames[frame])}>{children}</AbsoluteFill>;
};

const WithModes: FC<{ spec: RenderSpec; narrator: RenderNarrator; scenes: ReactNode; labels: ReactNode }> = ({ spec, narrator, scenes, labels }) => {
  const modes = useModes(narrator);
  const cuts = useMemo(() => spec.scenes.slice(1).map((s) => s.startMs), [spec.scenes]);
  return (
    <>
      <PunchFrame modes={modes}>{scenes}</PunchFrame>
      {labels}
      <Grade />
      <NarratorModesFigure narrator={narrator} modes={modes} />
      {spec.captions && <CaptionLayer captions={spec.captions} narrator={narrator} cuts={cuts} />}
    </>
  );
};

/** The figure box's soles (px) of a canvas: where a squash pivots (exported for the tests). */
export const solesOf = (box: NarratorCanvas) => ({ x: box.left + ((FIGURE_BOX.x0 + FIGURE_BOX.x1) / 2) * box.unit, y: box.top + FIGURE_BOX.y1 * box.unit });

/** A canvas under a punch (exported for the tests and the checks): the frame's zoom applied to his canvas. */
export const punchedBox = (m: ModeFrame): NarratorCanvas => (m.zoom ? zoomedCanvas(m.box, m.zoom.z, m.zoom.x, m.zoom.y) : m.box);

/** A scene's honesty label (the stage's and the painted scene's corner tag), drawn by the scene itself; null: none. */
export const sceneLabelOf = (scene: RenderScene): { text: string; tag: boolean } | null => {
  if (scene.template === 'stage' && scene.params.label) return { text: scene.params.label, tag: scene.params.labelStyle === 'tag' };
  if (scene.template === 'painted' && scene.params.label) return { text: scene.params.label, tag: false };
  return null;
};

/** The scene without the label sceneLabelOf reads (drawn on top of the punch instead, in the same place). */
const withoutLabel = (scene: RenderScene): RenderScene => {
  if (!sceneLabelOf(scene)) return scene;
  const { label: _label, labelStyle: _style, ...params } = scene.params as { label?: string; labelStyle?: string };
  return { ...scene, params } as RenderScene;
};

/** Renders a RenderSpec whose narrator has modes (see the file's comment). */
export const EpisodeWithModes: FC<RenderSpec> = (spec) => {
  useStyleFonts(spec.style);
  const timings = useMemo(() => sceneTimings(spec), [spec]);
  const theme = useMemo(() => makeTheme(spec.style, spec.width, spec.height), [spec.style, spec.width, spec.height]);
  const lift = Boolean(spec.narrator?.modes);
  const inSequence = (scene: RenderScene, i: number, body: ReactNode) => {
    const timing = timings[i]!;
    return (
      <Sequence key={scene.id} name={scene.id} from={timing.from} durationInFrames={timing.durationInFrames}>
        <SceneFramesProvider value={timing.durationInFrames}>
          <Transition timing={timing}>{body}</Transition>
        </SceneFramesProvider>
      </Sequence>
    );
  };
  const scenes = spec.scenes.map((scene, i) => inSequence(scene, i, <SceneBody scene={lift ? withoutLabel(scene) : scene} />));
  const labels = lift
    ? spec.scenes.map((scene, i) => {
        const label = sceneLabelOf(scene);
        return label ? inSequence(scene, i, <AbsoluteFill><SceneLabel text={label.text} tag={label.tag} /></AbsoluteFill>) : null;
      })
    : null;
  return (
    <ThemeProvider value={theme}>
      <AbsoluteFill style={{ background: spec.style.palette.background, overflow: 'hidden' }}>
        {spec.narrator?.modes ? (
          <WithModes spec={spec} narrator={spec.narrator} scenes={scenes} labels={labels} />
        ) : (
          <>
            {scenes}
            <Grade />
          </>
        )}
        <Grain />
        <Boundary spec={spec} />
      </AbsoluteFill>
    </ThemeProvider>
  );
};
