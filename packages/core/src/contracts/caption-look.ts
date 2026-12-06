import { z } from 'zod';
import { narratorZone, type NarratorBox, type NarratorSize } from './narrator.ts';

/**
 * One caption look (CAPS-1, SW-041; the owner on 2026-12-06: "refine subtitle sizing and positioning with a
 * consistent safe area, ensuring they're clear and readable on mobile"): how a channel's captions look on screen,
 * defined once in its profile (visual.captionLook) and read by both the renderer (a film's or the sample's burned-in
 * captions, RenderCaptions.look) and the episode's burn over its whole cut (EPISODE_ASSEMBLE, libass). The same words
 * are drawn the same way everywhere: the same font, size, outline, shadow and colours, at most two lines, in one band
 * that stays where it is for the whole video.
 *
 * The cut-out look: heavy white words, a thick dark outline and a hard shadow (no box), the words spoken so far in the
 * brand yellow (as the renderer's bold style colours them). Sizes are shares of the frame's height, so a look holds at
 * every 16:9 size. A look is the 16:9 frame's: a Short keeps its own layout (RenderLayout).
 *
 * No UI or video library: core stays browser-safe.
 */

/** The fonts a look may name: each is vendored with the renderer (the browser draws the variable font at its weight) and as a static instance for libass (packages/render/fonts/captions). */
export const CAPTION_LOOK_FONTS = ['Montserrat ExtraBold'] as const;
export type CaptionLookFont = (typeof CAPTION_LOOK_FONTS)[number];

/**
 * The cue rules a look's captions are cut by (SW-031's: CAPTION_RULES' bold, up to 34 characters, a sentence end and a
 * scene cut always break): the film's, the sample's and the episode's burn alike, so the same words make the same cues.
 */
export const CAPTION_LOOK_CUE_STYLE = 'bold' as const;

/**
 * Each look font's CSS family and weight, and its metrics (shares of the font size, from the font file): the capitals'
 * height, the top of its tallest unaccented glyph (`inkTop`: Montserrat's / and \ at 0.842; the dots of i and j reach
 * 0.804, the ascenders 0.742; an accented capital, rare in captions, reaches 0.913), the ascender and descender (hhea,
 * what the browser lays out with; no glyph goes below the descender) and the Windows ascent and descent (what libass
 * sizes and places a line by: an ASS font size is winAscent + winDescent).
 */
export const CAPTION_FONT_METRICS: Record<CaptionLookFont, { family: string; weight: number; capHeight: number; inkTop: number; ascent: number; descent: number; winAscent: number; winDescent: number }> = {
  'Montserrat ExtraBold': { family: 'Montserrat', weight: 800, capHeight: 0.7, inkTop: 0.842, ascent: 0.968, descent: 0.251, winAscent: 1.109, winDescent: 0.453 },
};

/** Where captions may sit (shares of the frame): title-safe at the sides, and no lower than the phone player's controls and progress bar. */
export const CAPTION_SAFE = {
  /** At least this share of the frame's width from each side. */
  side: 0.05,
  /** A line's baseline no lower than this share of the frame's height. */
  baselineMax: 0.9,
  /** The band is at least this share of the frame's width. */
  minWidth: 0.25,
} as const;

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a hex colour such as "#FFD700"');

/** The caption band: every line is centred between x0 and x1 (shares of the frame's width) and never wider; the last line's baseline is `baseline` (a share of its height), the lines above stack up from it. */
export const CaptionBand = z.strictObject({
  x0: z.number().min(CAPTION_SAFE.side).max(0.5),
  x1: z.number().min(0.5).max(1 - CAPTION_SAFE.side),
  baseline: z.number().min(0.5).max(CAPTION_SAFE.baselineMax),
});
export type CaptionBand = z.infer<typeof CaptionBand>;

export const CaptionLook = z
  .strictObject({
    font: z.enum(CAPTION_LOOK_FONTS),
    /** The font size, a share of the frame's height. */
    size: z.number().min(0.03).max(0.12),
    /** The distance between two lines' baselines, of the font size. */
    lineHeight: z.number().min(1).max(1.6),
    /** How far the dark outline reaches out from every letter, of the font size. */
    outline: z.number().min(0).max(0.2),
    /** The hard shadow's offset down and to the right (no blur), of the font size. */
    shadow: z.number().min(0).max(0.2),
    /** text: a word not yet spoken; spoken: the words spoken so far and the current one; outline and shadow: round and under every letter. */
    colours: z.strictObject({ text: Hex, spoken: Hex, outline: Hex, shadow: Hex }),
    /** At most this many lines on screen (a cue longer than one line splits into two balanced lines). */
    maxLines: z.union([z.literal(1), z.literal(2)]),
    /** A cue longer than this many characters is split into two lines; a line still wider than the band is drawn smaller. */
    lineChars: z.number().int().min(10).max(42),
    band: CaptionBand,
  })
  .superRefine((l, ctx) => {
    if (l.band.x1 - l.band.x0 < CAPTION_SAFE.minWidth) ctx.addIssue({ code: 'custom', path: ['band'], message: `The caption band is narrower than ${CAPTION_SAFE.minWidth} of the frame's width` });
    if (captionBlock(l).y0 < 0) ctx.addIssue({ code: 'custom', path: ['band', 'baseline'], message: 'The top line would start above the frame' });
  });
export type CaptionLook = z.infer<typeof CaptionLook>;

/**
 * The most a look's captions can cover (shares of the frame): the band's width, from the top of the top line's tallest
 * glyphs (inkTop) and their outline down to the last line's descenders, outline and shadow. Nothing that must be seen
 * (the narrator's corner, a face, a lower third) may be inside it.
 */
export function captionBlock(look: Pick<CaptionLook, 'font' | 'size' | 'lineHeight' | 'outline' | 'shadow' | 'maxLines' | 'band'>): NarratorBox {
  const m = CAPTION_FONT_METRICS[look.font];
  const top = look.band.baseline - (look.maxLines - 1) * look.lineHeight * look.size - (m.inkTop + look.outline) * look.size;
  const bottom = look.band.baseline + (m.descent + look.outline + look.shadow) * look.size;
  return { x0: look.band.x0, x1: look.band.x1, y0: top, y1: bottom };
}

const meets = (a: NarratorBox, b: NarratorBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Why a look's band is not clear of the narrator's reserved corner (narratorZone: his figure at its largest, his art's
 * reach and the margin) in a frame of `aspect`: empty when it is clear, or when there is no narrator.
 */
export function captionLookIssues(look: CaptionLook, o: { narrator?: NarratorSize | undefined; aspect?: number } = {}): string[] {
  if (!o.narrator) return [];
  const corner = narratorZone(o.narrator, o.aspect ?? 16 / 9).reserved;
  const block = captionBlock(look);
  return meets(block, corner)
    ? [`The caption band (x ${block.x0.toFixed(3)}–${block.x1.toFixed(3)}, y ${block.y0.toFixed(3)}–${block.y1.toFixed(3)}) meets the narrator's corner (x ${corner.x0.toFixed(3)}–${corner.x1.toFixed(3)}, y ${corner.y0.toFixed(3)}–${corner.y1.toFixed(3)})`]
    : [];
}

/** The gap kept between a look's band and a lower third above it (a share of the frame's height). */
export const CAPTION_LIFT_GAP = 0.015;

/**
 * Where a lower third's bar must end (its bottom edge above the frame's, a share of the height) to stay clear of the
 * look's band with two lines on screen: the episode's presenter and cold-open lower thirds sit above the captions.
 */
export const captionLift = (look: CaptionLook): number => Math.ceil((1 - captionBlock(look).y0 + CAPTION_LIFT_GAP) * 1000) / 1000;

/** A stable digest input of a look (keys sorted): what an episode's burn and a preview are keyed on. */
export const captionLookKey = (look: CaptionLook): string => JSON.stringify(look, (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : v));
