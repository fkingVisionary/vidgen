import type { RenderClipParams } from '@docengine/core';
import type { FC } from 'react';
import { AbsoluteFill, OffthreadVideo, useVideoConfig } from 'remotion';
import { LowerThird } from './lower-third.tsx';
import { assetSrc, useSceneFrames, useTheme } from './theme.tsx';
import { msToFrame } from './timing.ts';

/**
 * A clip (§7.8 of the anthology design): a piece of story footage, video
 * only, played from inMs for the scene's length, cover-fitted, under a
 * vignette, with the brand lower third ("COMING UP") on screen for the whole
 * scene, sliding in and out. The clip's own audio is never used: the scene
 * plays under the presenter's narration.
 *
 * The lower third hangs from the frame's left edge, or from its right when
 * the spec has the narrator (SW-024): he stands in the bottom-left corner
 * over the clips, and the bar is never drawn under him.
 *
 * An episode's frame render skips a connective segment by a hash of its data,
 * not of this code. A change here that a viewer could see needs a bump of
 * FRAME_RENDER_VERSION (modules/episode-media/src/presenter-spec.ts), or
 * segments already rendered keep the old picture.
 */
/** The edge the clip's lower third hangs from: the right when the spec has the narrator (his corner is the bottom left), the left otherwise. */
export const clipLowerThirdSide = (narrator: unknown): 'left' | 'right' => (narrator ? 'right' : 'left');

export const ClipScene: FC<{ params: RenderClipParams }> = ({ params }) => {
  // The spec is the composition's input props: its narrator, where it has one.
  const { fps, props } = useVideoConfig();
  const frames = useSceneFrames();
  const { width } = useTheme();
  const v = params.vignette;
  return (
    <AbsoluteFill style={{ background: '#000' }}>
      <OffthreadVideo src={assetSrc(params.video)} trimBefore={msToFrame(params.inMs, fps)} muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      {v > 0 && (
        <AbsoluteFill
          style={{ background: `radial-gradient(ellipse at center, rgba(0,0,0,0) ${Math.round(60 - 18 * v)}%, rgba(0,0,0,${+(0.8 * v).toFixed(3)}) 100%)` }}
        />
      )}
      {params.lowerThird && <LowerThird kicker={params.lowerThird.kicker} title={params.lowerThird.title} inFrame={0} outFrame={frames} side={clipLowerThirdSide(props.narrator)} maxWidth={width * 0.62} bottom={params.lowerThird.bottom} />}
    </AbsoluteFill>
  );
};
