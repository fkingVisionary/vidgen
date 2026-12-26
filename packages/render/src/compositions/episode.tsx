import type { RenderScene, RenderSpec } from '@docengine/core';
import { type FC, type ReactNode, useMemo } from 'react';
import { AbsoluteFill, Sequence, useCurrentFrame } from 'remotion';
import { CaptionLayer } from './caption-layer.tsx';
import { useStyleFonts } from './fonts.ts';
import { ChartScene } from './chart.tsx';
import { ClipScene } from './clip.tsx';
import { DocumentScene } from './document.tsx';
import { MapScene } from './map.tsx';
import { MotionScene } from './motion.tsx';
import { captionBandOf, punchStyle, sceneLabelOf, withoutLabel } from './narrator-modes.ts';
import { NarratorOverlay, type NarratorModesPlan, useNarratorModes } from './narrator-overlay.tsx';
import { PaintedScene } from './painted.tsx';
import { PresenterScene } from './presenter.tsx';
import { StageScene } from './stage.tsx';
import { Grade, Grain, SceneLabel } from './parts.tsx';
import { makeTheme, SceneFramesProvider, ThemeProvider } from './theme.tsx';
import { boundaryShade, type SceneTiming, sceneOpacity, sceneTimings, specFrames } from './timing.ts';
import { TimelineScene } from './timeline.tsx';
import { TitleFlashScene } from './title-flash.tsx';

/** A scene of its template. `startMs`: where its first frame is on the video's clock (a stage's people sway on it). */
const SceneBody: FC<{ scene: RenderScene; startMs: number }> = ({ scene, startMs }) => {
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
      return <StageScene params={scene.params} seed={scene.id} startMs={startMs} />;
    case 'presenter':
      return <PresenterScene params={scene.params} />;
    case 'clip':
      return <ClipScene params={scene.params} />;
    case 'title-flash':
      return <TitleFlashScene params={scene.params} />;
  }
};

/** A scene's transition: its opacity over the background or the scene beneath. */
const Transition: FC<{ timing: SceneTiming; children: ReactNode }> = ({ timing, children }) => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={{ opacity: sceneOpacity(timing, f) }}>{children}</AbsoluteFill>;
};

/** The spec's boundary (§7.7): black over everything, fading in from it and dipping to it. */
const Boundary: FC<{ spec: RenderSpec }> = ({ spec }) => {
  const f = useCurrentFrame();
  if (!spec.boundary) return null;
  const shade = boundaryShade(spec.boundary, specFrames(spec), spec.fps, f);
  return shade > 0 ? <AbsoluteFill style={{ background: '#000', opacity: shade }} /> : null;
};

/** The scenes under a punch (SW-042: the frame punches in toward him, the scenes and he together); without one, as they are. */
const PunchFrame: FC<{ modes: NarratorModesPlan | null; children: ReactNode }> = ({ modes, children }) => (modes?.punches ? <PunchLayer modes={modes}>{children}</PunchLayer> : <>{children}</>);

const PunchLayer: FC<{ modes: NarratorModesPlan; children: ReactNode }> = ({ modes, children }) => {
  const f = useCurrentFrame();
  return <AbsoluteFill style={punchStyle(modes.frames[f])}>{children}</AbsoluteFill>;
};

/**
 * Renders any RenderSpec (its input props): the scenes in order (a later
 * scene above an earlier one, so cross-fades lie on top), the grade, the
 * narrator in his corner (spec.narrator: over the grade, so his colours stay
 * exact, and under the rest, so he fades with the boundary), the captions,
 * the grain and the spec's own boundary fades, in the style pack's fonts
 * (loaded first; a family that cannot be had cancels the render). Silent:
 * audio is mixed and muxed afterwards. With the narrator's modes (SW-042,
 * 16:9 only) every frame's mode is computed once here: a punch scales the
 * scenes with him, the scenes' honesty labels then drawn above it in place
 * (required, never moved or shrunk); the grade, the captions (one band in
 * every mode) and the grain stay where they are. Without modes, every frame
 * exactly as before.
 */
export const Episode: FC<RenderSpec> = (spec) => {
  useStyleFonts(spec.style);
  const timings = useMemo(() => sceneTimings(spec), [spec]);
  const theme = useMemo(() => makeTheme(spec.style, spec.width, spec.height), [spec.style, spec.width, spec.height]);
  // Where the scenes cut: a caption cue never runs across one.
  const cuts = useMemo(() => spec.scenes.slice(1).map((s) => s.startMs), [spec.scenes]);
  // His modes are the 16:9 frame's: a portrait layout keeps him in its own corner (KI-536).
  const modes = useNarratorModes(spec.layout ? undefined : spec.narrator, spec.width, spec.height, captionBandOf(spec));
  const lift = !!modes?.punches;
  return (
    <ThemeProvider value={theme}>
      <AbsoluteFill style={{ background: spec.style.palette.background, overflow: 'hidden' }}>
        <PunchFrame modes={modes}>
          {spec.scenes.map((scene, i) => {
            const timing = timings[i]!;
            return (
              <Sequence key={scene.id} name={scene.id} from={timing.from} durationInFrames={timing.durationInFrames}>
                <SceneFramesProvider value={timing.durationInFrames}>
                  <Transition timing={timing}>
                    <SceneBody scene={lift ? withoutLabel(scene) : scene} startMs={(timing.from * 1000) / spec.fps} />
                  </Transition>
                </SceneFramesProvider>
              </Sequence>
            );
          })}
        </PunchFrame>
        {lift &&
          spec.scenes.map((scene, i) => {
            const label = sceneLabelOf(scene);
            const timing = timings[i]!;
            return label ? (
              <Sequence key={`${scene.id}-label`} name={`${scene.id} label`} from={timing.from} durationInFrames={timing.durationInFrames}>
                <SceneFramesProvider value={timing.durationInFrames}>
                  <Transition timing={timing}>
                    <SceneLabel text={label.text} tag={label.tag} />
                  </Transition>
                </SceneFramesProvider>
              </Sequence>
            ) : null;
          })}
        <Grade />
        <NarratorOverlay narrator={spec.narrator} modes={modes} timings={timings} />
        {spec.captions && <CaptionLayer captions={spec.captions} narrator={spec.narrator} cuts={cuts} />}
        <Grain />
        <Boundary spec={spec} />
      </AbsoluteFill>
    </ThemeProvider>
  );
};
