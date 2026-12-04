import type { BrandFileView, BrandFontFileView, BrandFontView, BrandGroupApprovalView, BrandGroupView, BrandRegion, ChannelBrandView } from '@docengine/core';

/**
 * The brand board's words and arithmetic (components/brand.tsx draws them):
 * the approval line under a group, which logos get a tile, how a picture is
 * cut to a part of itself, and how a registered font file is loaded and
 * sampled. Pure, so a test holds them.
 */

/** "2026-12-03" → "3 December 2026" (in the reader's own date order). An unreadable day is returned as it is. */
export function formatDay(day: string, locale?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The quiet line under a group: who approved its files and when, or how many still wait. Null for a group with no file. */
export function approvalLine(a: BrandGroupApprovalView, locale?: string): string | null {
  const total = a.approved + a.awaitingOwner;
  if (!total) return null;
  if (a.awaitingOwner === total) return "Waiting for the owner's approval";
  if (a.awaitingOwner) return `${a.awaitingOwner} of ${total} waiting for the owner's approval`;
  const last = a.dates[a.dates.length - 1];
  if (!last) return 'Approved by the owner';
  return a.dates.length === 1 ? `Approved by the owner on ${formatDay(last, locale)}` : `Approved by the owner, last on ${formatDay(last, locale)}`;
}

/** The one line that sums the set up, under the section's title. */
export function setLine(view: ChannelBrandView): string | null {
  const s = view.set;
  if (!s) return null;
  const files = `${s.files} file${s.files === 1 ? '' : 's'}`;
  return s.awaitingOwner ? `${files}, ${s.awaitingOwner} waiting for the owner's approval.` : `${files}, all approved.`;
}

/** Whether the board has anything to draw besides the sentence that says there is no brand set. */
export const hasBrand = (view: ChannelBrandView): boolean => !!view.set || !!view.tagline || view.palette.length > 0 || view.fonts.length > 0;

/** The logos that get a tile: each logo once (an outlined copy is what its logo is drawn from, not a logo of its own). */
export function logoTiles(group: BrandGroupView): BrandFileView[] {
  const shown = group.files.filter((f) => f.outlineOf === null && f.previewUrl !== null);
  return shown.length ? shown : group.files.filter((f) => f.previewUrl !== null);
}

/** A wide logo (a wordmark, a lockup) gets the full width, light above dark; a square one sits light beside dark. */
export const isWide = (f: BrandFileView): boolean => !!f.size && f.size.width / f.size.height > 2;

/** "1000 / 1400": a file's own shape, for a tile that keeps it (square when the size is not known). */
export const aspectOf = (f: BrandFileView): string => (f.size ? `${f.size.width} / ${f.size.height}` : '1 / 1');

const viewBoxOf = (viewBox: string | null): BrandRegion | null => {
  const n = viewBox?.trim().split(/[\s,]+/).map(Number) ?? [];
  return n.length === 4 && n.every(Number.isFinite) && n[2]! > 0 && n[3]! > 0 ? { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! } : null;
};

const pct = (v: number) => `${Math.round(v * 10000) / 100}%`;

/**
 * How to place a whole picture inside a box shaped like `region` so that only that part of it shows (the box hides the
 * rest): the picture's width, left and top as percentages of the box. Null when the picture's viewBox is not known.
 */
export function cropPlacement(viewBox: string | null, region: BrandRegion): { aspectRatio: string; width: string; left: string; top: string } | null {
  const whole = viewBoxOf(viewBox);
  if (!whole || region.width <= 0 || region.height <= 0) return null;
  return {
    aspectRatio: `${region.width} / ${region.height}`,
    width: pct(whole.width / region.width),
    left: pct(-(region.x - whole.x) / region.width),
    top: pct(-(region.y - whole.y) / region.height),
  };
}

// ── Fonts ────────────────────────────────────────────────────────────────────

/**
 * A registered font file as a font face: the script form of an @font-face rule (the dashboard's own policy allows no
 * inline style sheet, and allows a font from its own origin). The family is a name of the file's own, so the sample is
 * drawn with the registered file and never with a font of the same name the phone happens to have.
 */
export interface BrandFontFace {
  family: string;
  source: string;
  descriptors: { style: 'normal' | 'italic'; weight?: string; display: 'swap' };
}

export function fontFace(file: BrandFontFileView): BrandFontFace {
  return { family: `brand-${file.assetId}`, source: `url("${file.url}")`, descriptors: { style: file.style, ...(file.weightRange ? { weight: file.weightRange } : {}), display: 'swap' } };
}

const WEIGHT_NAMES: Record<number, string> = { 100: 'Thin', 200: 'Extra light', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semi bold', 700: 'Bold', 800: 'Extra bold', 900: 'Black' };
export const weightName = (weight: number): string => WEIGHT_NAMES[weight] ?? String(weight);

/** Whether a file holds a weight ("400" holds 400; "100 900" holds every weight between). A file that states none holds any. */
function holds(file: BrandFontFileView, weight: number): boolean {
  if (!file.weightRange) return true;
  const [min, max = min] = file.weightRange.split(/\s+/).map(Number);
  return min !== undefined && weight >= min && weight <= max!;
}
/** The weight a file is sampled in when no use names one: regular when the file holds it, else its lightest. */
const ownWeight = (file: BrandFontFileView): number => (holds(file, 400) ? 400 : Number(file.weightRange?.split(/\s+/)[0]) || 400);

/** One sample line: what it shows ("Headlines, extra bold"), and the file and weight it is drawn with. */
export interface FontSample {
  key: string;
  caption: string;
  file: BrandFontFileView;
  weight: number;
}

/**
 * The sample lines of a font family: one for each use and weight the channel states, drawn with the upright file that
 * holds the weight, then one for each italic file. A family with no stated use gets one line per file.
 */
export function fontSamples(font: BrandFontView): FontSample[] {
  const upright = font.files.filter((f) => f.style === 'normal');
  const samples: FontSample[] = [];
  for (const use of font.uses) {
    for (const weight of use.weights) {
      const file = upright.find((f) => holds(f, weight)) ?? font.files.find((f) => holds(f, weight));
      if (file) samples.push({ key: `${use.key}-${weight}`, caption: `${use.label}, ${weightName(weight).toLowerCase()}`, file, weight });
    }
  }
  const used = new Set(samples.map((s) => s.file.assetId));
  for (const file of font.files) {
    if (used.has(file.assetId)) continue;
    const weight = ownWeight(file);
    samples.push({ key: file.assetId, caption: file.style === 'italic' ? 'Italic' : weightName(weight), file, weight });
  }
  return samples;
}

/** The words a font sample draws: the channel's tagline, else its name. */
export const sampleText = (view: ChannelBrandView): string => view.tagline ?? view.channel.name;
