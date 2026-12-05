import { estimateCost, roundUsd } from '@docengine/core';
import type { CallProvider } from '@docengine/animation';
import { priceCall } from '@docengine/pipeline';
import type { AIProvider, ImageProvider } from '@docengine/providers';
import sharp, { type OverlayOptions } from 'sharp';
import { z } from 'zod';
import { cutPaintedCostume, renderHeadForPaint, KEY_COLOUR, PAINT_SIZE, type HeadRender, type IdentityCheck } from './costume-paint.ts';
import { HEAD_ANCHOR, MAX_COSTUME_BYTES, validateCostumeSvg } from './costumes.ts';
import { figureSvg, rasterFigure } from './figure.ts';

/**
 * Every episode's own costume (COSTUME-2): designed for its theme, setting and period, to a high quality every time.
 *
 * 1. CANDIDATES: about three per designer, each a different direction (the most iconic version; one with a detail of
 *    the setting and period; the boldest silhouette). Two designers, a channel setting (profile.thumbnail.costumes):
 *    - drawn: a model writes the costume as SVG to the head's anchor (HEAD_ANCHOR), the hand-made costumes as examples;
 *    - painted: the image provider edits a high-resolution render of his head on a flat key colour to add the costume
 *      (the render as its reference image); code checks he stayed identical and cuts the costume out (costume-paint).
 * 2. CODE: every candidate passes the validator (validateCostumeSvg: parses, in bounds, no text, external reference or
 *    script, a size limit, the face clear below the brow line; a painted one: the identity check first).
 * 3. THE JUDGE: one vision call sees every candidate on the shocked and neutral heads, at full size and in a 168×94
 *    phone thumbnail, and scores each 1-10 on the RUBRIC (on-model; reads as the thing at 168×94; fits the episode's
 *    theme and period; craft and polish; leaves the face alone), says whether it is clean, and gives notes.
 * 4. ONE IMPROVEMENT ROUND: the best is made again with the Judge's notes and judged again.
 * 5. THE PICK: the best that clears the BAR (clean, every score at least 6, their mean at least 7.5). None clears it:
 *    no design, and the caller uses the closest library piece. A costume below the bar is never shown.
 *
 * Money: every call is priced before it is made and the whole design is capped (EPISODE_COSTUME_CAP_USD for an
 * episode, PREVIEW_COSTUME_CAP_USD for the Sample page's preview). The plan is priced first (candidates × calls, the
 * Judge, the improvement and its judging) and shrinks to fit the cap; a call that cannot be priced is never made. Every
 * call goes through the caller's ledger. The models are the caller's configured settings (undefined: the provider's
 * default, priced at its dearest rate); this module names none.
 */

export const COSTUME_DRAW_TASK = 'studio.costume.draw';
export const COSTUME_PAINT_TASK = 'studio.costume.paint';
export const COSTUME_JUDGE_TASK = 'studio.costume.judge';
export const COSTUME_DRAW_PROMPT_VERSION = 'costume-draw-2.0-2026-12-06';
export const COSTUME_PAINT_PROMPT_VERSION = 'costume-paint-1.0-2026-12-06';
export const COSTUME_JUDGE_PROMPT_VERSION = 'costume-judge-2.0-2026-12-06';
/** The most an episode's costume may cost, every call of it, in US$. */
export const EPISODE_COSTUME_CAP_USD = 0.4;
/** The most one Costume preview on the Sample page may cost (both designers' candidates), in US$. */
export const PREVIEW_COSTUME_CAP_USD = 0.6;
/** Candidates per designer (fewer when the cap cannot carry them). */
export const COSTUME_CANDIDATES = 3;
const DRAW_MAX_TOKENS = 2000;
const JUDGE_MAX_TOKENS = 1200;
/** The phone thumbnail the Judge sees the costume at (YouTube's list size), and the head's share of its height. */
export const PHONE_SIZE = { width: 168, height: 94, headShare: 0.695 } as const;

export const COSTUME_DESIGNERS = ['drawn', 'painted'] as const;
export type CostumeDesigner = (typeof COSTUME_DESIGNERS)[number];

/** The Judge's rubric: each scored 1-10. */
export const COSTUME_RUBRIC = {
  onModel: 'on-model: thick black outlines like his own, flat cel fills with one darker shade at most, bold simple shapes; drawn by the same hand as the mascot',
  readsAtPhoneSize: `reads as the thing asked for at ${PHONE_SIZE.width}×${PHONE_SIZE.height}: a viewer would name it at a glance in the phone thumbnail`,
  fitsTheme: "fits the episode's theme, setting and period (the right era, place and trade: not a generic hat)",
  craft: 'craft and polish: clean shapes, good proportions on his head, sits right (not floating, not crooked unless meant), no stray marks',
  faceClear: 'leaves the face alone: eyes, brows and mouth fully visible and uncrowded, antennae still show, the costume does not swamp the head',
} as const;
export type CostumeScoreKey = keyof typeof COSTUME_RUBRIC;
export const COSTUME_SCORE_KEYS = Object.keys(COSTUME_RUBRIC) as CostumeScoreKey[];
/** The bar a costume must clear to be shown: clean, every score at least `min`, their mean at least `mean`. */
export const COSTUME_BAR = { min: 6, mean: 7.5 } as const;

export const CostumeDrawOutput = z
  .object({
    antennae: z.enum(['over', 'under']),
    /** The whole SVG file. */
    svg: z.string().min(40).max(MAX_COSTUME_BYTES),
    /** A line on what was drawn (for the owner). */
    notes: z.string().max(300).default(''),
  })
  .strict();
export type CostumeDrawOutput = z.infer<typeof CostumeDrawOutput>;

const Score = z.coerce.number().min(1).max(10);
export const CostumeJudgeOutput = z
  .object({
    candidates: z
      .array(
        z
          .object({
            label: z.string().trim().min(1).max(4),
            scores: z.object({ onModel: Score, readsAtPhoneSize: Score, fitsTheme: Score, craft: Score, faceClear: Score }).strict(),
            /** No text, logo, insignia, brand, national, ethnic or religious dress, nothing mocking a group. */
            clean: z.boolean(),
            notes: z.preprocess((v) => (Array.isArray(v) ? v.slice(0, 5) : v), z.array(z.string().max(240)).max(5)),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict();
export type CostumeJudgeOutput = z.infer<typeof CostumeJudgeOutput>;
export type CostumeVerdict = CostumeJudgeOutput['candidates'][number];

/** A hand-made costume shown to the drawing model as an example. */
export interface CostumeExample {
  key: string;
  name: string;
  svg: string;
}

/** What the costume is for: the Packager's brief (or the owner's words on the Sample page). */
export interface CostumeBrief {
  /** The costume, named ("a 1920s air-mail pilot's leather helmet with goggles"). */
  name: string;
  /** Where and when the story is set ("the US air mail, 1920s"). */
  setting?: string | null;
  /** The episode's theme or the thumbnail's subject. */
  theme?: string | null;
  /** Its key in the library ("gen-1920s-air-mail-pilots-leather-helmet"). */
  key: string;
}

export interface CostumeDesignDeps {
  ai: Pick<AIProvider, 'info' | 'generateObject'>;
  /** The image provider (the painted designer's edit); null: the painted designer is not available. */
  image: Pick<ImageProvider, 'info' | 'defaults' | 'estimateCostUsd' | 'generate'> | null;
  /** The ledger the calls are recorded in (the episode's frame project, or the preview's sample project). */
  call: CallProvider;
  /** The configured models: the drawing's (the Packager's), the Judge's vision model, the image edit's; undefined: the provider's default. */
  models: { draw?: string; judge?: string; paint?: string };
  examples: readonly CostumeExample[];
  /** The shocked and neutral head files' SVG text (the approved brand set). */
  heads: { shocked: string; neutral: string };
}

export interface CostumeDesignOptions {
  designers: readonly CostumeDesigner[];
  capUsd: number;
  /** Candidates per designer (COSTUME_CANDIDATES). */
  candidates?: number;
  /** A seed for the painted edits (stable per request). */
  seed?: number;
}

/** One candidate: what was made, what code said, what the Judge said. */
export interface CostumeCandidate {
  label: string;
  designer: CostumeDesigner;
  /** 'improved': the improvement round's remake of the best. */
  round: 'first' | 'improved';
  direction: string;
  svg: string | null;
  /** Code's refusals (empty: it passed code). */
  problems: string[];
  identity: IdentityCheck | null;
  verdict: CostumeVerdict | null;
  /** The mean of the Judge's scores (null: not judged). */
  score: number | null;
  passed: boolean;
  costUsd: number;
  providerCallIds: string[];
  /** The sheet the Judge saw (PNG). */
  sheet: Uint8Array | null;
  notes: string;
}

export interface CostumeDesignResult {
  status: 'made' | 'none';
  /** The pick (status 'made'). */
  winner: CostumeCandidate | null;
  candidates: CostumeCandidate[];
  /** Why there is none, or what the pick is, in words. */
  reason: string;
  costUsd: number;
  /** The plan's price before any call. */
  estimateUsd: number | null;
  capUsd: number;
  providerCallIds: string[];
  mock: boolean;
  /** The designers that could not run, and why. */
  unavailable: { designer: CostumeDesigner; reason: string }[];
}

// ── The prompts ──────────────────────────────────────────────────────────────

const a = HEAD_ANCHOR;

/** The three directions the candidates take, one each. */
export const COSTUME_DIRECTIONS = [
  'the most iconic version: the one shape everybody knows',
  "a version with one telling detail of the story's setting and period (a material, a badge-shape without marks, an accessory)",
  'the boldest, simplest silhouette, a little oversized, made to read at phone size',
] as const;

/** The drawing's instructions: the head's anchor, the layers, the style, what is never drawn, and the examples. */
export function costumeDrawSystemPrompt(examples: readonly CostumeExample[]): string {
  return [
    `You design costume pieces for a cartoon channel's mascot to wear in YouTube thumbnails: each episode gets its own, made for its theme, setting and period, so that a viewer knows the video's topic in half a second. The mascot has a retro television set for a head: a yellow casing, a white screen with a black-ink face, two short antennae with round yellow tips. The style is bold cel animation: thick black outlines, flat fills, at most one darker shade and one small white glint per part. Your pieces must look drawn by the same hand as the examples, and be as good.`,
    `THE HEAD (your SVG uses the mascot master's units as they are)
- viewBox "0 0 ${a.viewBox.width} ${a.viewBox.height}". The casing is the rounded box x ${a.casing.x0}-${a.casing.x1}, y ${a.casing.y0}-${a.casing.y1}; a hat sits on its top edge, near (${a.crown.x}, ${a.crown.y}).
- The screen (the face) is x ${a.screen.x0}-${a.screen.x1}, y ${a.screen.y0}-${a.screen.y1}: it sits right of the casing's middle (the casing's side panel with its vents is on the left, x ${a.casing.x0}-${a.screen.x0}).
- The brow line is y ${a.browLineY}. Below it, inside the screen, nothing is drawn: the brows, eyes and mouth are there. A brim may dip to y ${a.featureLineY} at the screen's top corners only. Pieces at the sides (ear cups, flaps, something hanging) stay left of x ${a.screen.x0 - 5} or right of x ${a.screen.x1 + 5}.
- The antennae: a stalk from (${a.antennae[0].base.x}, ${a.antennae[0].base.y}) to a round tip at (${a.antennae[0].tip.x}, ${a.antennae[0].tip.y}), and one from (${a.antennae[1].base.x}, ${a.antennae[1].base.y}) to (${a.antennae[1].tip.x}, ${a.antennae[1].tip.y}); each tip's radius with its outline is ${a.antennae[0].r}.
- All ink stays inside x ${a.bounds.x0}-${a.bounds.x1}, y ${a.bounds.y0}-${a.bounds.y1}.`,
    `LAYERS
- <g id="costume">: drawn over the casing.
- data-antennae on the root <svg>: "over" draws the antennae again over the costume, so they come through it (most hats); "under" leaves them behind it (goggles or a mask pushed up on the forehead): then never hide the antenna tips.
- Optional <g id="costume-front">: drawn over the antennae (a cap's bill or a visor in front of the stalks).
- A transform on these groups may turn the piece a few degrees about (500 290) or scale it about (500 300).`,
    `STYLE
- Outline: stroke "${a.outline.color}" stroke-width ${a.outline.width} with stroke-linejoin "round" on every outer shape; detail lines 8-14 wide.
- Fills: flat hex colours only. One darker shade per part (a flat shape on one side), a small white glint at most.
- Palette: the brand's ink ${a.outline.color}, white #FFFFFF, red #E53935, yellow #FFD700 (the casing is yellow: a yellow piece vanishes on it), and the object's own colours, saturated and bright.
- The object's most recognisable silhouette, seen from the front, in bold simple shapes that read at phone size; a little bigger than life on the head reads better (a hat about x 230-770 wide).
- Right for its period and place: the shape, material and details of that time and trade.`,
    `NEVER: text, letters, numbers or writing of any kind (a badge, label or card is blank, or has plain bars); a real organisation's insignia, badge or logo; a brand; national, ethnic or religious dress; anything that mocks a group of people; another channel's character.`,
    `THE FILE: only the elements svg, g, path, circle, ellipse, rect, polygon, polyline, line and title; only the attributes xmlns, viewBox, data-costume, data-antennae, id, transform, d, cx, cy, r, rx, ry, x, y, width, height, points, x1, y1, x2, y2, fill, fill-rule, stroke, stroke-width, stroke-linecap, stroke-linejoin. No style, class, href, url(), defs, gradient, pattern, filter, opacity, script or text. Under ${Math.floor(MAX_COSTUME_BYTES / 1000)} KB.`,
    `ANSWER: antennae ("over" or "under", the same as the file's data-antennae), svg (the whole file), notes (one line on what you drew).`,
    `EXAMPLES: the channel's own hand-made costumes, the bar for quality.\n${examples.map((e) => `--- ${e.key} (${e.name}) ---\n${e.svg.trim()}`).join('\n')}`,
  ].join('\n\n');
}

const briefLines = (b: CostumeBrief) =>
  [`The costume: ${b.name.trim()}.`, b.setting ? `The setting and period: ${b.setting.trim().slice(0, 200)}.` : null, b.theme ? `The episode: ${b.theme.trim().slice(0, 300)}.` : null].filter(Boolean).join('\n');

export function costumeDrawPrompt(b: CostumeBrief, direction: string, improve: { svg: string; notes: readonly string[] } | null = null): string {
  return [
    briefLines(b),
    `Your direction: ${direction}.`,
    `data-costume="${b.key}".`,
    improve ? `Improve this drawing of it. The Judge's notes, fix every one and keep what works:\n${improve.notes.map((n) => `- ${n}`).join('\n')}\nThe drawing:\n${improve.svg.trim()}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The image edit's instruction: add the costume, change nothing else. */
export function costumePaintPrompt(b: CostumeBrief, direction: string, notes: readonly string[] = []): string {
  return [
    `Edit the reference image: put ${b.name.trim()} on the cartoon TV-head mascot's head.`,
    b.setting ? `It belongs to ${b.setting.trim().slice(0, 160)}.` : null,
    `Direction: ${direction}.`,
    'Keep the mascot exactly as he is: the same yellow TV casing, white screen, face, antennae, black outlines, colours, position and size; do not redraw or move him. Nothing covers his screen or face.',
    'Draw the costume in the same flat cartoon style: thick black outlines, flat bright colours, one darker shade, no gradients, no texture, no shadows.',
    `Keep the background the same flat pure magenta (${KEY_COLOUR.hex}) everywhere. No text, letters, logos, insignia or brands.`,
    notes.length ? `Fix: ${notes.join('; ')}.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}

export function costumeJudgeSystemPrompt(): string {
  return [
    `You are the Judge of a cartoon channel's look. Costume pieces were designed for the channel's mascot (a yellow retro-television head with a face on its white screen and two antennae with round tips) to wear in one episode's YouTube thumbnail, to say the episode's topic, setting and period in half a second. Only one that clears a high bar is shown.`,
    `Each image is one candidate's sheet, labelled: at the top, the costume on the shocked and on the neutral head at full size; at the bottom, the same heads as they are in a ${PHONE_SIZE.width}×${PHONE_SIZE.height} phone thumbnail, enlarged three times with hard pixels.`,
    `Score every candidate 1-10 on each, strictly (7: good enough to publish; 9: as good as the best hand-made piece; 4: clearly wrong):
${COSTUME_SCORE_KEYS.map((k) => `- ${k}: ${COSTUME_RUBRIC[k]}.`).join('\n')}
clean: false if it has text, letters or numbers, a logo, insignia or brand, national, ethnic or religious dress, or mocks a group.
notes: the concrete fixes that would raise its scores (shapes, sizes, colours, places), at most five.
Answer for every candidate, by its label.`,
  ].join('\n\n');
}

export const costumeJudgePrompt = (b: CostumeBrief, labels: readonly string[]) => `${briefLines(b)}\nThe candidates: ${labels.join(', ')}.`;

// ── The sheet the Judge sees ─────────────────────────────────────────────────

const label = (text: string, width: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="30"><text x="${width / 2}" y="21" text-anchor="middle" font-family="Montserrat, sans-serif" font-weight="700" font-size="17" fill="#FFFFFF">${text}</text></svg>`);

/** The sheet's size (pricing counts its pixels). */
export const SHEET_SIZE = { width: Math.max(720, 2 * 3 * PHONE_SIZE.width) + 60, height: 30 + 360 + 20 + 30 + 3 * PHONE_SIZE.height + 20 } as const;

/**
 * The costume on the shocked and neutral heads at full size (360 px), and as in a 168×94 phone thumbnail (the head
 * 69.5% of its height, as big-reaction draws it) enlarged ×3 with hard pixels: one PNG, titled when a title is given.
 */
export async function costumeSheet(costumeSvg: string, heads: { shocked: string; neutral: string }, title?: string): Promise<Uint8Array> {
  const FULL = 360;
  const small = { w: PHONE_SIZE.width * 3, h: PHONE_SIZE.height * 3 };
  const top = title ? 34 : 0;
  const tiles: OverlayOptions[] = [];
  if (title) tiles.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET_SIZE.width}" height="34"><text x="20" y="25" font-family="Montserrat, sans-serif" font-weight="800" font-size="20" fill="#FFD700">${title.replace(/[<>&"]/g, '')}</text></svg>`), left: 0, top: 0 });
  for (const [i, [name, svg]] of Object.entries(heads).entries()) {
    const worn = figureSvg({ base: svg, costume: costumeSvg });
    const big = await rasterFigure(worn, FULL / 600);
    tiles.push({ input: label(`${name}, full size`, FULL), left: 20 + i * (FULL + 20), top });
    tiles.push({ input: big.png, left: 20 + i * (FULL + 20), top: top + 30 });
    // The head file's 600 units hold the head (antenna tips to the casing's bottom: master 93-755, i.e. 54-477 of the file).
    const headPx = PHONE_SIZE.height * PHONE_SIZE.headShare;
    const perUnit = headPx / ((755 - 93) * 0.64);
    const fig = await rasterFigure(worn, perUnit);
    const frame = await sharp({ create: { width: PHONE_SIZE.width, height: PHONE_SIZE.height, channels: 4, background: '#3A5A7A' } })
      .composite([{ input: fig.png, left: Math.round(PHONE_SIZE.width * 0.54 - fig.width / 2), top: Math.round(PHONE_SIZE.height - (477 / 600) * fig.height - 1) }])
      .png()
      .toBuffer();
    const enlarged = await sharp(frame).resize(small.w, small.h, { kernel: 'nearest' }).png().toBuffer();
    tiles.push({ input: label(`${name}, ${PHONE_SIZE.width}×${PHONE_SIZE.height} (×3)`, small.w), left: 20 + i * (small.w + 20), top: top + 30 + FULL + 20 });
    tiles.push({ input: enlarged, left: 20 + i * (small.w + 20), top: top + 30 + FULL + 20 + 30 });
  }
  return new Uint8Array(await sharp({ create: { width: SHEET_SIZE.width, height: SHEET_SIZE.height + top, channels: 3, background: '#5A6270' } }).composite(tiles).png().toBuffer());
}

// ── Pricing ──────────────────────────────────────────────────────────────────

/** Tokens a text is counted as before the call (SVG numbers tokenise densely: three characters a token). */
const textTokens = (s: string) => Math.ceil(s.length / 3);
/** An image's input tokens (its pixels over 750, as the vision models count them). */
const imageTokens = (w: number, h: number) => Math.ceil((w * h) / 750);

/** The price of one call before it is made: its input and its most output, on its model (null: it cannot be priced). */
export function aiCallPriceUsd(info: AIProvider['info'], model: string | undefined, tokens: { input: number; output: number }): number | null {
  if (info.mock) return 0;
  if (model !== undefined) {
    const p = estimateCost(info.name, model, [
      { unit: 'INPUT_TOKENS', quantity: Math.max(1, tokens.input) },
      { unit: 'OUTPUT_TOKENS', quantity: Math.max(1, tokens.output) },
    ], info.rates);
    return p.unpriced.length ? null : roundUsd(p.costUsd);
  }
  const dearest = (unit: 'INPUT_TOKENS' | 'OUTPUT_TOKENS') => info.rates.filter((r) => r.provider === info.name && r.unit === unit).sort((x, y) => y.usdPerUnit - x.usdPerUnit)[0];
  const input = dearest('INPUT_TOKENS');
  const output = dearest('OUTPUT_TOKENS');
  if (!input || !output) return null;
  return roundUsd(tokens.input * input.usdPerUnit + tokens.output * output.usdPerUnit);
}

/** What a design's calls cost before they are made (null: that call cannot be priced). */
export interface CostumePrices {
  draw: number | null;
  /** An improvement carries the drawing it improves: priced with MAX_COSTUME_BYTES of it. */
  improveDraw: number | null;
  /** One image edit. */
  paint: number | null;
  /** The Judge over n sheets. */
  judge: (n: number) => number | null;
}

export function costumePrices(deps: Pick<CostumeDesignDeps, 'ai' | 'image' | 'models' | 'examples'>, b: CostumeBrief): CostumePrices {
  const system = costumeDrawSystemPrompt(deps.examples);
  const ask = textTokens(system + costumeDrawPrompt(b, COSTUME_DIRECTIONS[1]));
  const draw = aiCallPriceUsd(deps.ai.info, deps.models.draw, { input: ask, output: DRAW_MAX_TOKENS });
  const improveDraw = aiCallPriceUsd(deps.ai.info, deps.models.draw, { input: ask + Math.ceil(MAX_COSTUME_BYTES / 3) + 200, output: DRAW_MAX_TOKENS });
  const paint = !deps.image ? null : deps.image.info.mock ? 0 : deps.image.estimateCostUsd({ width: PAINT_SIZE, height: PAINT_SIZE, ...(deps.models.paint ? { model: deps.models.paint } : {}) }).usd;
  const judgeText = textTokens(costumeJudgeSystemPrompt() + costumeJudgePrompt(b, ['A', 'B', 'C', 'D', 'E', 'F']));
  const judge = (n: number) => aiCallPriceUsd(deps.ai.info, deps.models.judge, { input: judgeText + n * imageTokens(SHEET_SIZE.width, SHEET_SIZE.height + 34), output: Math.min(JUDGE_MAX_TOKENS, 250 * n + 100) });
  return { draw, improveDraw, paint, judge };
}

/** The plan: candidates per designer and its price, the most that fits the cap (null: not even one candidate fits). */
export function costumePlan(prices: CostumePrices, designers: readonly CostumeDesigner[], capUsd: number, perDesigner: number): { counts: Record<CostumeDesigner, number>; usd: number } | null {
  const unit = (d: CostumeDesigner) => (d === 'drawn' ? prices.draw : prices.paint);
  const improve = (d: CostumeDesigner) => (d === 'drawn' ? prices.improveDraw : prices.paint);
  const usable = designers.filter((d) => unit(d) !== null && improve(d) !== null);
  if (!usable.length) return null;
  for (let n = perDesigner; n >= 1; n--) {
    const j1 = prices.judge(usable.length * n);
    const j2 = prices.judge(1);
    if (j1 === null || j2 === null) return null;
    const usd = usable.reduce((s, d) => s + n * unit(d)!, 0) + j1 + Math.max(...usable.map((d) => improve(d)!)) + j2;
    if (usd <= capUsd + 1e-9) return { counts: Object.fromEntries(COSTUME_DESIGNERS.map((d) => [d, usable.includes(d) ? n : 0])) as Record<CostumeDesigner, number>, usd: roundUsd(usd) };
  }
  return null;
}

// ── The designer ─────────────────────────────────────────────────────────────

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);
export const verdictMean = (v: CostumeVerdict) => Math.round((COSTUME_SCORE_KEYS.reduce((s, k) => s + v.scores[k], 0) / COSTUME_SCORE_KEYS.length) * 100) / 100;
/** Clears the bar: clean, every score at least COSTUME_BAR.min, their mean at least COSTUME_BAR.mean. */
export const clearsBar = (v: CostumeVerdict) => v.clean && COSTUME_SCORE_KEYS.every((k) => v.scores[k] >= COSTUME_BAR.min) && verdictMean(v) >= COSTUME_BAR.mean;

/** The drawing as the file the library keeps: its root says its key and its antennae as the answer said them. */
function normalised(out: CostumeDrawOutput, key: string): string {
  let svg = out.svg.trim();
  svg = svg.replace(/<svg\b([^>]*)>/, (_m, attrs: string) => {
    let s = attrs.replace(/\sdata-costume="[^"]*"/, '').replace(/\sdata-antennae="[^"]*"/, '');
    if (!/\sxmlns=/.test(s)) s = ` xmlns="http://www.w3.org/2000/svg"${s}`;
    return `<svg${s} data-costume="${key}" data-antennae="${out.antennae}">`;
  });
  return svg.startsWith('<?xml') ? svg : `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`;
}

/** Designs the episode's costume (see the module's comment). Never throws: no design is a result with why. */
export async function designCostume(deps: CostumeDesignDeps, brief: CostumeBrief, opts: CostumeDesignOptions): Promise<CostumeDesignResult> {
  const cap = opts.capUsd;
  const candidates: CostumeCandidate[] = [];
  const callIds: string[] = [];
  const unavailable: CostumeDesignResult['unavailable'] = [];
  let spent = 0;
  let mock = deps.ai.info.mock;
  const prices = costumePrices(deps, brief);
  const designers = opts.designers.filter((d) => {
    const why =
      d === 'painted' && !deps.image
        ? 'no image provider is configured'
        : d === 'painted' && prices.paint === null
          ? "the image edit cannot be priced on the channel's image model, so it is never bought"
          : d === 'drawn' && (prices.draw === null || prices.improveDraw === null)
            ? 'the drawing cannot be priced on the configured model, so it is never made'
            : null;
    if (why) unavailable.push({ designer: d, reason: why });
    return !why;
  });
  const plan = designers.length ? costumePlan(prices, designers, cap, opts.candidates ?? COSTUME_CANDIDATES) : null;
  const result = (status: 'made' | 'none', winner: CostumeCandidate | null, reason: string): CostumeDesignResult => ({ status, winner, candidates, reason, costUsd: roundUsd(spent), estimateUsd: plan?.usd ?? null, capUsd: cap, providerCallIds: callIds, mock, unavailable });
  if (!designers.length) return result('none', null, `No designer can run (${unavailable.map((u) => `${u.designer}: ${u.reason}`).join('; ') || 'none chosen'})`);
  if (!plan) return result('none', null, `Not even one candidate and its judging fit the $${cap.toFixed(2)} cap, or the Judge cannot be priced: no design`);
  /** Reserves a call's price against the cap before it is made (false: it would pass the cap, and is not made). */
  const reserve = (usd: number) => {
    if (spent + usd > cap + 1e-9) return false;
    spent += usd;
    return true;
  };
  /** Settles a reserved call at what the ledger priced it. */
  const settle = (reserved: number, meta: Parameters<typeof priceCall>[0]) => {
    const p = priceCall(meta, deps.ai.info.rates);
    mock = mock || meta.mock;
    spent += (p.actualCostUsd ?? p.estimatedCostUsd ?? reserved) - reserved;
  };
  const labels = 'ABCDEFGH';
  const newCandidate = (designer: CostumeDesigner, round: CostumeCandidate['round'], direction: string): CostumeCandidate => {
    const c: CostumeCandidate = { label: labels[candidates.length] ?? String(candidates.length + 1), designer, round, direction, svg: null, problems: [], identity: null, verdict: null, score: null, passed: false, costUsd: 0, providerCallIds: [], sheet: null, notes: '' };
    candidates.push(c);
    return c;
  };
  let master: Promise<HeadRender> | null = null;
  const masterRender = () => (master ??= renderHeadForPaint(deps.heads.shocked));
  const system = costumeDrawSystemPrompt(deps.examples);

  const draw = async (c: CostumeCandidate, improve: { svg: string; notes: readonly string[] } | null) => {
    const price = (improve ? prices.improveDraw : prices.draw)!;
    if (!reserve(price)) return void c.problems.push('not drawn: it would pass the cap');
    let recorded: string | null = null;
    let cost = price;
    try {
      const r = await deps.call(
        'ai',
        'generateObject',
        () =>
          deps.ai.generateObject({
            task: COSTUME_DRAW_TASK,
            schema: CostumeDrawOutput,
            schemaName: 'CostumeDrawing',
            system,
            cacheSystemPrompt: true,
            messages: [{ role: 'user', content: costumeDrawPrompt(brief, c.direction, improve) }],
            effort: 'low',
            maxTokens: DRAW_MAX_TOKENS,
            ...(deps.models.draw ? { model: deps.models.draw } : {}),
          }),
        { request: { task: COSTUME_DRAW_TASK, promptVersion: COSTUME_DRAW_PROMPT_VERSION, costume: brief.key, name: brief.name, candidate: c.label, round: c.round, estimateUsd: price, capUsd: cap }, summarize: (x) => ({ antennae: x.object.antennae, bytes: x.object.svg.length }), onRecorded: (id) => (recorded = id) },
      );
      const before = spent;
      settle(price, r.meta);
      cost = price + spent - before;
      c.notes = r.object.notes;
      const svg = normalised(r.object, brief.key);
      const v = await validateCostumeSvg(svg);
      if (v.ok) c.svg = svg;
      else c.problems.push(...v.problems);
    } catch (err) {
      c.problems.push(`the drawing could not be made (${errText(err)})`);
    } finally {
      if (recorded) (c.providerCallIds.push(recorded), callIds.push(recorded));
      c.costUsd = roundUsd(c.costUsd + cost);
    }
  };

  const paint = async (c: CostumeCandidate, notes: readonly string[], seed: number) => {
    const image = deps.image!;
    const price = prices.paint!;
    if (!reserve(price)) return void c.problems.push('not painted: it would pass the cap');
    let recorded: string | null = null;
    let cost = price;
    try {
      const head = await masterRender();
      const prompt = costumePaintPrompt(brief, c.direction, notes);
      const r = await deps.call('image', 'image.generate', () => image.generate({ prompt, width: PAINT_SIZE, height: PAINT_SIZE, seed, referenceImages: [head.keyed], ...(deps.models.paint ? { model: deps.models.paint } : {}) }), {
        request: { task: COSTUME_PAINT_TASK, promptVersion: COSTUME_PAINT_PROMPT_VERSION, costume: brief.key, name: brief.name, candidate: c.label, round: c.round, prompt, width: PAINT_SIZE, height: PAINT_SIZE, seed, model: deps.models.paint ?? image.defaults.model, estimateUsd: price, capUsd: cap },
        summarize: (x) => ({ width: x.width, height: x.height, seed: x.seed, costUsd: x.costUsd, notes: x.notes }),
        onRecorded: (id) => (recorded = id),
      });
      mock = mock || r.meta.mock;
      if (r.costUsd !== null) {
        spent += r.costUsd - price;
        cost = r.costUsd;
      }
      const cut = await cutPaintedCostume(head, r.bytes, brief.key, brief.name);
      c.identity = cut.identity;
      if (!cut.svg) c.problems.push(...cut.problems);
      else {
        const v = await validateCostumeSvg(cut.svg, { painted: true });
        if (v.ok) c.svg = cut.svg;
        else c.problems.push(...v.problems);
      }
    } catch (err) {
      c.problems.push(`the edit could not be made (${errText(err)})`);
    } finally {
      if (recorded) (c.providerCallIds.push(recorded), callIds.push(recorded));
      c.costUsd = roundUsd(c.costUsd + cost);
    }
  };

  /** One Judge call over the candidates with a drawing; false: the Judge could not be had (none of them is judged). */
  const judge = async (group: CostumeCandidate[]): Promise<boolean> => {
    for (const c of group.filter((x) => x.svg)) {
      try {
        c.sheet = await costumeSheet(c.svg!, deps.heads, c.label);
      } catch (err) {
        c.problems.push(`it could not be drawn on the heads (${errText(err)})`);
        c.svg = null;
      }
    }
    const shown = group.filter((c) => c.svg && c.sheet);
    if (!shown.length) return true;
    const price = prices.judge(shown.length);
    if (price === null || !reserve(price)) {
      for (const c of shown) c.problems.push('not judged: the Judge would pass the cap');
      return false;
    }
    let recorded: string | null = null;
    try {
      const r = await deps.call(
        'ai',
        'generateObject',
        () =>
          deps.ai.generateObject({
            task: COSTUME_JUDGE_TASK,
            schema: CostumeJudgeOutput,
            schemaName: 'CostumeJudgement',
            system: costumeJudgeSystemPrompt(),
            messages: [{ role: 'user', content: costumeJudgePrompt(brief, shown.map((c) => c.label)), images: shown.map((c) => ({ mimeType: 'image/png' as const, data: c.sheet!, label: c.label })) }],
            effort: 'low',
            maxTokens: JUDGE_MAX_TOKENS,
            ...(deps.models.judge ? { model: deps.models.judge } : {}),
          }),
        { request: { task: COSTUME_JUDGE_TASK, promptVersion: COSTUME_JUDGE_PROMPT_VERSION, costume: brief.key, candidates: shown.map((c) => c.label), estimateUsd: price, capUsd: cap }, summarize: (x) => ({ candidates: x.object.candidates.map((v) => ({ label: v.label, scores: v.scores, clean: v.clean })) }), onRecorded: (id) => (recorded = id) },
      );
      const before = spent;
      settle(price, r.meta);
      const share = (price + spent - before) / shown.length;
      for (const c of shown) {
        c.costUsd = roundUsd(c.costUsd + share);
        const v = r.object.candidates.find((x) => x.label.trim().toUpperCase() === c.label);
        if (!v) {
          c.problems.push('the Judge did not score it');
          continue;
        }
        c.verdict = v;
        c.score = verdictMean(v);
        c.passed = clearsBar(v);
      }
      return true;
    } catch (err) {
      for (const c of shown) c.problems.push(`the Judge could not look at it (${errText(err)})`);
      return false;
    } finally {
      if (recorded) callIds.push(recorded);
    }
  };

  // 1. The candidates, every designer's at once.
  const seed = opts.seed ?? 1;
  const first: Promise<void>[] = [];
  for (const d of designers) {
    for (let i = 0; i < plan.counts[d]; i++) {
      const c = newCandidate(d, 'first', COSTUME_DIRECTIONS[i % COSTUME_DIRECTIONS.length]!);
      first.push(d === 'drawn' ? draw(c, null) : paint(c, [], seed + i));
    }
  }
  await Promise.all(first);
  // 2-3. Code has checked each; the Judge scores them all at once.
  const firstRound = [...candidates];
  if (!(await judge(firstRound))) return result('none', null, 'The Judge could not look at the candidates: none is shown');
  const ranked = (cs: CostumeCandidate[]) => cs.filter((c) => c.verdict && c.verdict.clean && c.svg).sort((x, y) => y.score! - x.score!);
  const best = ranked(firstRound)[0] ?? null;
  // 4. One improvement round on the best, with the Judge's notes.
  if (best && best.verdict!.notes.length) {
    const again = newCandidate(best.designer, 'improved', best.direction);
    if (best.designer === 'drawn') await draw(again, { svg: best.svg!, notes: best.verdict!.notes });
    else await paint(again, best.verdict!.notes, seed + 100);
    if (again.svg) await judge([again]);
  }
  // 5. The pick: the best above the bar.
  const pick = ranked(candidates).find((c) => c.passed) ?? null;
  if (pick) return result('made', pick, `${pick.label} (${pick.designer}${pick.round === 'improved' ? ', improved' : ''}) scored ${pick.score!.toFixed(1)}, above the bar (every score ${COSTUME_BAR.min}+, mean ${COSTUME_BAR.mean}+)`);
  const top = ranked(candidates)[0];
  const judged = candidates.filter((c) => c.verdict).length;
  return result(
    'none',
    null,
    top
      ? `No candidate cleared the bar (every score ${COSTUME_BAR.min}+, mean ${COSTUME_BAR.mean}+): the best, ${top.label} (${top.designer}), scored ${top.score!.toFixed(1)}`
      : judged
        ? 'No candidate the Judge saw was clean'
        : `No candidate passed the checks (${[...new Set(candidates.flatMap((c) => c.problems))].slice(0, 4).join('; ').slice(0, 300)})`,
  );
}
