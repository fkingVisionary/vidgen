import { narratorZone, type RenderCaptions, type RenderNarrator } from '@docengine/core';
import { type FC, useMemo } from 'react';
import { Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import { CAPTION_RULES, buildCaptionCues, captionLines, cueAt } from './captions.ts';
import { LookCue } from './caption-look.tsx';
import { clamp, useTheme, withAlpha } from './theme.tsx';

/** The word being spoken at a time: the last one started (held through short gaps). */
const currentIndex = (words: readonly { startMs: number }[], ms: number) => {
  let k = -1;
  words.forEach((w, i) => {
    if (w.startMs <= ms) k = i;
  });
  return k;
};

/**
 * The captions' side inset, a fraction of the frame's width, while the
 * narrator stands in his corner (spec.narrator): his reserved corner's right
 * edge (narratorZone; the larger corner of a narrator with a scale and a
 * bleed, SW-031), kept on both sides so the line stays centred; 0 without
 * him. Each style's own margin stays where it is wider.
 */
export const captionInset = (narrator: Pick<RenderNarrator, 'height' | 'scale' | 'bleed'> | undefined, width: number, height: number): number =>
  narrator ? narratorZone(narrator, width / height).reserved.x1 : 0;

/**
 * Captions on the output timeline. subtitle: a box at the bottom, ≤ 2 lines,
 * words already spoken full, the current one in the accent colour, the rest
 * dim. shorts: a few big words in the lower middle, the current one pops.
 * bold: one line of heavy white words with a thick black outline at the
 * bottom, the words spoken so far in the accent colour, the current one
 * popping a little. A cue breaks at every sentence end and scene cut (`cuts`,
 * the scenes' starts). With the narrator, every style keeps clear of his corner
 * (captionInset) for the whole video, so a line never jumps when he comes or
 * goes.
 */
export const CaptionLayer: FC<{ captions: RenderCaptions; narrator?: Pick<RenderNarrator, 'height' | 'scale' | 'bleed'> | undefined; cuts?: readonly number[] }> = ({ captions, narrator, cuts }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { style, width, height, u } = useTheme();
  const inset = captionInset(narrator, width, height);
  // No cue has words of two scenes (`cuts`: the spec's scene starts). In a look it breaks where it reads best and stays
  // over a short blank, as in the captions burned into an episode; only those are cut with no regard to the scenes.
  const cues = useMemo(() => buildCaptionCues(captions.words, captions.style, cuts, { look: captions.look }), [captions, cuts]);
  const ms = (frame * 1000) / fps;
  const cue = cueAt(cues, ms);
  if (!cue) return null;
  const k = currentIndex(cue.words, ms);
  // The channel's caption look (CAPS-1): its own band, size and colours, whatever the style draws (the style cut the cues).
  if (captions.look) return <LookCue look={captions.look} words={cue.words} spoken={k} />;
  const { palette, fonts } = style;

  if (captions.style === 'shorts') {
    const w = cue.words[k];
    const since = w ? ((ms - w.startMs) * fps) / 1000 : 99;
    const pop = interpolate(since, [0, 6], [1.22, 1], { easing: Easing.out(Easing.back(2)), ...clamp });
    return (
      <div style={{ position: 'absolute', left: width * Math.max(0.05, inset), right: width * Math.max(0.05, inset), top: height * 0.6, textAlign: 'center' }}>
        {cue.words.map((word, i) => (
          <span
            key={i}
            style={{
              display: 'inline-block',
              margin: `0 ${12 * u}px`,
              fontFamily: fonts.caption,
              fontWeight: 800,
              fontSize: 92 * u,
              lineHeight: 1.15,
              color: i === k ? palette.accent : '#ffffff',
              WebkitTextStroke: `${6 * u}px #000`,
              paintOrder: 'stroke fill',
              textShadow: `0 ${6 * u}px ${18 * u}px rgba(0,0,0,0.6)`,
              transform: `scale(${i === k ? pop : 1})`,
              opacity: i <= k ? 1 : 0.85,
            }}
          >
            {word.text}
          </span>
        ))}
      </div>
    );
  }

  if (captions.style === 'bold') {
    const w = cue.words[k];
    const since = w ? ((ms - w.startMs) * fps) / 1000 : 99;
    const pop = interpolate(since, [0, 5], [1.12, 1], { easing: Easing.out(Easing.back(2)), ...clamp });
    return (
      <div style={{ position: 'absolute', left: width * Math.max(0.04, inset), right: width * Math.max(0.04, inset), bottom: 56 * u, textAlign: 'center', fontFamily: fonts.caption, fontWeight: 900, fontSize: 58 * u, lineHeight: 1.2, letterSpacing: u }}>
        {cue.words.map((word, i) => (
          <span key={i}>
            <span
              style={{
                display: 'inline-block',
                color: i <= k ? palette.accent : '#ffffff',
                WebkitTextStroke: `${8 * u}px #111111`,
                paintOrder: 'stroke fill',
                transform: i === k ? `scale(${pop})` : undefined,
              }}
            >
              {word.text}
            </span>{' '}
          </span>
        ))}
      </div>
    );
  }

  const lines = captionLines(cue.words, CAPTION_RULES.subtitle.lineChars);
  let index = 0;
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 64 * u, display: 'flex', justifyContent: 'center' }}>
      <div
        style={{
          background: withAlpha(palette.background, 0.62),
          padding: `${10 * u}px ${26 * u}px`,
          borderRadius: 10 * u,
          fontFamily: fonts.caption,
          fontSize: 44 * u,
          lineHeight: 1.35,
          textAlign: 'center',
          maxWidth: width * Math.min(0.8, 1 - 2 * inset),
        }}
      >
        {lines.map((line, li) => (
          <div key={li}>
            {line.map((word) => {
              const i = index++;
              const colour = i === k ? palette.accent : i < k ? palette.text : withAlpha(palette.text, 0.5);
              return (
                <span key={i} style={{ color: colour }}>
                  {word.text}
                  {' '}
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};
