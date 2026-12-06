import { DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderSpec } from '@docengine/core';
import type { FC } from 'react';
import { Composition } from 'remotion';
import { Episode } from './episode.tsx';
import { EpisodeWithModes } from './narrator-modes.tsx';
import { loadStyleFonts } from './fonts.ts';
import { EPISODE_COMPOSITION_ID, specFrames } from './timing.ts';

/** Studio preview only; a render always passes its spec as input props. */
const PREVIEW: RenderSpec = {
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 3000,
  transitionMs: 400,
  style: DEFAULT_RENDER_STYLE,
  scenes: [
    { id: 'title', shotKey: null, startMs: 0, endMs: 3000, transitionIn: 'dip', transitionOut: 'dip', template: 'motion', params: { kind: 'title', text: 'Render spec', subtitle: 'Preview' } },
  ],
};

/** A spec whose narrator has modes (NARR-2's prototype) is drawn by narrator-modes.tsx; every other spec by episode.tsx, exactly as before. */
const AnyEpisode: FC<RenderSpec> = (spec) => (spec.narrator?.modes ? <EpisodeWithModes {...spec} /> : <Episode {...spec} />);

export const Root: FC = () => (
  <Composition
    id={EPISODE_COMPOSITION_ID}
    component={AnyEpisode}
    defaultProps={PREVIEW}
    durationInFrames={specFrames(PREVIEW)}
    fps={PREVIEW.fps}
    width={PREVIEW.width}
    height={PREVIEW.height}
    calculateMetadata={async ({ props }) => {
      // A font the style pack asks for and the machine cannot give fails the render here, before any frame.
      await loadStyleFonts(props.style);
      return { durationInFrames: specFrames(props), fps: props.fps, width: props.width, height: props.height };
    }}
  />
);
