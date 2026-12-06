import type { CaptionLook, RenderCaptionWord } from '@docengine/core';
import { type FC, Fragment } from 'react';
import { captionLookLayout } from './caption-look.ts';
import { useBundledFamilies } from './fonts.ts';
import { useTheme } from './theme.tsx';

/**
 * One cue in the channel's caption look (CAPS-1, SW-041): each line where captionLookLayout puts it (the same place the
 * episode's burn puts it), heavy white words with the words spoken so far and the current one (`spoken`: its index in
 * the cue) in the look's spoken colour, a thick outline with round joins (as libass strokes one) and a hard shadow
 * under the whole line (the line again, outline and all, offset down and right). No box and no pop: what libass can
 * draw too. Drawn as SVG text so a line stands exactly on its baseline. The look's font is a bundled family, loaded
 * here whatever the style pack names.
 */
export const LookCue: FC<{ look: CaptionLook; words: readonly RenderCaptionWord[]; spoken: number }> = ({ look, words, spoken }) => {
  const { width, height } = useTheme();
  const layout = captionLookLayout(look, words, width, height);
  useBundledFamilies([layout.family]);
  const { colours } = look;
  const text = { fontFamily: `"${layout.family}"`, fontWeight: layout.weight, fontSize: layout.fontPx, textAnchor: 'middle' as const, strokeLinejoin: 'round' as const, strokeWidth: 2 * layout.outlinePx, paintOrder: 'stroke' };
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ position: 'absolute', left: 0, top: 0 }}>
      {layout.lines.map((line, li) => (
        <Fragment key={li}>
          {layout.shadowPx > 0 && (
            <text x={line.centre + layout.shadowPx} y={line.baseline + layout.shadowPx} {...text} fill={colours.shadow} stroke={colours.shadow} xmlSpace="preserve">
              {line.text}
            </text>
          )}
          <text x={line.centre} y={line.baseline} {...text} stroke={colours.outline} xmlSpace="preserve">
            {line.words.map((w, i) => (
              <tspan key={w.index} fill={w.index <= spoken ? colours.spoken : colours.text}>
                {i ? ` ${w.text}` : w.text}
              </tspan>
            ))}
          </text>
        </Fragment>
      ))}
    </svg>
  );
};
