import { CAPTION_FONT_METRICS, type CaptionLook, type CaptionLookFont, type RenderCaptionWord } from '@docengine/core';
import { CLAUSE_END, breakCost, leadsToItsName } from './captions.ts';

/**
 * A caption look on a frame (CAPS-1, SW-041), pure: where each line of a cue sits, at what size, with what outline
 * and shadow, and which of its words are spoken. The renderer (caption-look.tsx) and the episode's burn (the ASS
 * file, caption-burn.ts) both lay a cue out with captionLookLayout, so a film, the sample and an episode draw the
 * same words in the same place at the same size.
 *
 * A line's width is estimated from the font's own advance widths (CAPTION_ADVANCES, read from the vendored font at
 * its weight; kerning only narrows a line, so the estimate errs wide). A cue whose widest line, with its outline,
 * would be wider than the band is drawn smaller, all of its lines alike, so no line ever leaves the band.
 */

/** Advance widths (thousandths of the font size) of the characters a caption is likely to hold, and the advance of any other. */
export interface CaptionAdvances {
  chars: string;
  advances: readonly number[];
  fallback: number;
}

const EXTRABOLD_CHARS =
  ' !"#$%&\'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~ ¡¢£¤¥¦§¨©ª«¬­®¯°±²³´µ¶·¸¹º»¼½¾¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþÿ‘’“”–—…€';
const EXTRABOLD_ADVANCES =
  '291,301,462,730,647,897,752,242,369,369,453,609,283,388,283,415,685,405,599,603,700,607,649,632,669,649,283,283,609,609,609,597,1036,786,769,730,826,672,642,770,806,339,557,752,610,954,806,846,737,846,740,647,635,786,766,1184,737,693,679,389,415,389,610,500,600,628,695,603,698,642,406,705,696,313,320,677,313,1045,696,666,695,695,443,547,447,692,620,956,619,620,556,414,314,414,609,291,301,603,681,700,753,314,535,600,775,417,605,609,0,775,600,417,609,430,430,600,695,707,323,600,430,432,605,1050,1050,1050,597,786,786,786,786,786,786,1099,730,672,672,672,672,339,339,339,339,843,806,846,846,846,846,846,609,846,786,786,786,786,693,737,703,628,628,628,628,628,628,999,603,642,642,642,642,313,313,313,313,622,696,666,666,666,666,666,609,666,692,692,692,692,620,695,620,283,283,545,545,500,1000,858,819';

/** Montserrat at weight 800 (the hmtx of packages/render/fonts/captions/Montserrat-ExtraBold.ttf, the variable font's ExtraBold instance). */
export const CAPTION_ADVANCES: Record<CaptionLookFont, CaptionAdvances> = {
  'Montserrat ExtraBold': { chars: EXTRABOLD_CHARS, advances: EXTRABOLD_ADVANCES.split(',').map(Number), fallback: 1050 },
};

const advanceMaps = new Map<CaptionLookFont, Map<string, number>>();
const advanceMap = (font: CaptionLookFont) => {
  let m = advanceMaps.get(font);
  if (!m) {
    const a = CAPTION_ADVANCES[font];
    m = new Map([...a.chars].map((c, i) => [c, a.advances[i]!]));
    advanceMaps.set(font, m);
  }
  return m;
};

/** A text's advance, in font sizes (an em is 1). */
export function textWidthEm(text: string, font: CaptionLookFont): number {
  const m = advanceMap(font);
  const fallback = CAPTION_ADVANCES[font].fallback;
  let w = 0;
  for (const c of text) w += m.get(c) ?? fallback;
  return w / 1000;
}

export interface CaptionLookWord {
  text: string;
  /** The word's index in its cue (the spoken words are those up to the current one). */
  index: number;
  startMs: number;
}

export interface CaptionLookLine {
  words: CaptionLookWord[];
  text: string;
  /** The line's baseline and centre, frame px. */
  baseline: number;
  centre: number;
  /** Its estimated width at the cue's size, outline included (px). */
  width: number;
}

export interface CaptionLookLayout {
  /** The cue's font size, outline reach and shadow offset (px). */
  fontPx: number;
  outlinePx: number;
  shadowPx: number;
  /** 1, or less where the cue's widest line had to be drawn smaller to stay inside the band. */
  fit: number;
  lines: CaptionLookLine[];
  /** The font's CSS family and weight (the browser's), and its family as libass names the static instance. */
  family: string;
  weight: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const joined = (ws: readonly { text: string }[]) => ws.map((w) => w.text).join(' ');

/** What two lines of uneven widths cost, beside a break (breakCost): their difference as a share of the band, squared. */
const UNEVEN_LINES = 4;
/**
 * What a line of one word costs in a caption of three or more (KI-988: "at the helicopter / base."): as much as a line
 * that ends on "the" (breakCost), so that of those two the more even one is drawn, and far less than a split number.
 * Nothing at a comma, where the word alone reads as the voice says it ("Inside, / the explosives").
 */
const LONE_WORD = 2;
/** What it costs to part "Dr." from its name over two lines ("asked Dr. / Snow"): as much as to split a number. */
const FROM_ITS_NAME = 8;

/**
 * A cue's words as the look's lines: one line when it holds at most `lineChars` characters and fits the band at the
 * look's size; else (two lines allowed) split where it reads best among the splits whose two lines fit the band at
 * that size (KI-988): at a comma or a phrase and near the middle, not after "of the" or "Dr." or inside a number, and
 * rather with no word alone on a line. When no split fits, split where the wider of the two lines is narrowest (on a tie, the
 * shorter first line), so the cue is drawn no smaller than it has to be.
 */
export function captionLookLines(look: CaptionLook, words: readonly RenderCaptionWord[], bandEm: number): RenderCaptionWord[][] {
  const em = (ws: readonly RenderCaptionWord[]) => textWidthEm(joined(ws), look.font) + 2 * look.outline;
  if (look.maxLines === 1 || words.length < 2 || (joined(words).length <= look.lineChars && em(words) <= bandEm)) return [[...words]];
  const splits = words.slice(1).map((_, i) => {
    const at = i + 1;
    const [first, second] = [em(words.slice(0, at)), em(words.slice(at))];
    const uneven = UNEVEN_LINES * ((first - second) / bandEm) ** 2;
    const alone = words.length > 2 && (at === 1 || at === words.length - 1) && !CLAUSE_END.test(words[i]!.text);
    const cost = breakCost(words, at) + uneven + (alone ? LONE_WORD : 0) + (leadsToItsName(words, i) ? FROM_ITS_NAME : 0);
    return { at, width: Math.max(first, second), cost };
  });
  const fitting = splits.filter((s) => s.width <= bandEm);
  const least = (of: typeof splits, by: 'cost' | 'width') => of.reduce((a, b) => (b[by] < a[by] - 1e-9 ? b : a));
  const { at } = fitting.length ? least(fitting, 'cost') : least(splits, 'width');
  return [words.slice(0, at), words.slice(at)];
}

/** The lines of a cue as the look draws them on a width × height frame. */
export function captionLookLayout(look: CaptionLook, words: readonly RenderCaptionWord[], width: number, height: number): CaptionLookLayout {
  const metrics = CAPTION_FONT_METRICS[look.font];
  const size = look.size * height;
  const band = (look.band.x1 - look.band.x0) * width;
  let index = 0;
  const lines = captionLookLines(look, words, band / size).map((line) => line.map((w) => ({ text: w.text, index: index++, startMs: w.startMs })));
  const widthAt = (fontPx: number, text: string) => textWidthEm(text, look.font) * fontPx + 2 * look.outline * fontPx;
  const texts = lines.map(joined);
  const widest = Math.max(0, ...texts.map((t) => widthAt(size, t)));
  const fit = widest > band ? Math.floor((band / widest) * 1000) / 1000 : 1;
  const fontPx = round2(size * fit);
  const pitch = look.lineHeight * fontPx;
  const last = look.band.baseline * height;
  const centre = round2(((look.band.x0 + look.band.x1) / 2) * width);
  return {
    fontPx,
    outlinePx: round2(look.outline * fontPx),
    shadowPx: round2(look.shadow * fontPx),
    fit,
    lines: lines.map((l, i) => ({ words: l, text: texts[i]!, baseline: round2(last - (lines.length - 1 - i) * pitch), centre, width: round2(widthAt(fontPx, texts[i]!)) })),
    family: metrics.family,
    weight: metrics.weight,
  };
}
