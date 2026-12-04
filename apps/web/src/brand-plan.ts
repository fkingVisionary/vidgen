import type { BrandFileVersionView, BrandFileView, BrandFontFileView, BrandFontView, BrandGroupApprovalView, BrandGroupKey, BrandGroupView, BrandRegion, ChannelBrandView } from '@docengine/core';

/**
 * The brand board's words and arithmetic (components/brand.tsx draws them):
 * the sentence that sums the files up, the approval line under a group, which
 * files get a tile and which tile is marked as waiting, what a tile says when
 * its picture did not load, how a picture is cut to a part of itself, how a
 * registered font file is loaded and sampled, and whether the reader left the
 * board open. Pure, so a test holds them.
 *
 * The words speak of approval for files only: the registry records one for
 * each. The tagline, colours and fonts' uses are read from a style guide
 * version and say so (sourceLine).
 */

/**
 * "2026-12-03" → "3 December 2026" (in the reader's own date order). Anything that is not a day of the calendar
 * ("2026-13-45", "2026-02-30") is returned as it is, never as the day it would roll over to.
 */
export function formatDay(day: string, locale?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) return day;
  return date.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The mark on the tile of a file the owner has not approved, and the words for it in a sentence. */
export const WAITING_MARK = 'Waiting for your approval';

/** "approved by the owner on 3 December 2026": who approved the approved files and when; a note with no readable day is shown as written. */
function approvedWords(a: BrandGroupApprovalView, locale?: string): string {
  const last = a.dates[a.dates.length - 1];
  const notes = a.notes.join('; ');
  if (!last) return notes ? `approved by the owner (${notes})` : 'approved by the owner';
  const when = a.dates.length === 1 ? `approved by the owner on ${formatDay(last, locale)}` : `approved by the owner, last on ${formatDay(last, locale)}`;
  return notes ? `${when} (also recorded: ${notes})` : when;
}
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The quiet line under a group: who approved its files and when, and how many wait. It never says "approved" of a
 * file that waits. Null for a group with no file.
 */
export function approvalLine(a: BrandGroupApprovalView, locale?: string): string | null {
  const total = a.approved + a.awaitingOwner;
  if (!total) return null;
  if (!a.approved) return WAITING_MARK;
  if (!a.awaitingOwner) return upperFirst(approvedWords(a, locale));
  return `${a.approved} ${approvedWords(a, locale)}, ${a.awaitingOwner} waiting for your approval`;
}

/** The one sentence that sums the set up. It speaks of the files only, and counts the ones that wait. */
export function setLine(view: ChannelBrandView, locale?: string): string | null {
  const s = view.set;
  if (!s) return null;
  const files = plural(s.files, 'file');
  if (!s.approved) return s.files === 1 ? `${files}, waiting for your approval.` : `${files}, all waiting for your approval.`;
  if (!s.awaitingOwner) return s.files === 1 ? `${files}, ${approvedWords(s, locale)}.` : `${files}, all ${approvedWords(s, locale)}.`;
  return `${files}: ${s.approved} ${approvedWords(s, locale)}, ${s.awaitingOwner} waiting for your approval.`;
}

/** Where the tagline, the colours and the fonts' uses come from: a style guide version, not an approved file. */
export const sourceLine = (view: ChannelBrandView): string | null => (view.guideVersion === null ? null : `From style guide v${view.guideVersion}`);

/** Whether the board has anything to draw besides the sentence that says there is no brand set. */
export const hasBrand = (view: ChannelBrandView): boolean => !!view.set || !!view.tagline || view.palette.length > 0 || view.fonts.length > 0;

// ── Tiles ────────────────────────────────────────────────────────────────────

/** One tile: a version of a file, its caption, and whether it carries the waiting mark. */
export interface BrandTile {
  key: string;
  file: BrandFileVersionView;
  caption: string;
  waiting: boolean;
}

/**
 * The tiles of a list of files: each file as the view gives it (the approved version of its role), and straight after
 * it the newer version that waits, when the view carries one. A tile is marked exactly when its own file is not
 * approved; the page decides nothing.
 */
export function tilesOf(files: readonly BrandFileView[]): BrandTile[] {
  return files.flatMap((f) => {
    const own: BrandTile = { key: f.assetId, file: f, caption: f.label, waiting: f.approval.status !== 'approved' };
    return f.waiting ? [own, { key: f.waiting.assetId, file: f.waiting, caption: `${f.waiting.label}, new version`, waiting: true }] : [own];
  });
}

/** How many registered files a group holds: the approved ones and the ones that wait. The groups' counts add up to the set's. */
export const fileCount = (group: BrandGroupView): number => group.approval.approved + group.approval.awaitingOwner;
/** "9 files": a group's count, said as what it counts. */
export const filesLabel = (group: BrandGroupView): string => plural(fileCount(group), 'file');

/** What a tile says in place of a picture that did not load. */
export const PICTURE_FAILED = 'This picture could not be loaded';
/** That line with its colour: light words on the dark tile, dark words on every other, so it reads on both. */
export function failedPicture(dark: boolean): { text: string; className: string } {
  return { text: PICTURE_FAILED, className: dark ? 'text-stone-200' : 'text-stone-700' };
}

// ── The fold ─────────────────────────────────────────────────────────────────

/** Where a viewer's own browser remembers that they left the whole brand open. */
export const BRAND_OPEN_KEY = 'docengine.brand.open';

/** Whether the viewer left the board open. Folded when nothing is remembered, and when the browser's storage cannot be read. */
export function readBrandOpen(storage: () => Pick<Storage, 'getItem'>): boolean {
  try {
    return storage().getItem(BRAND_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers it. A browser that refuses (private mode, storage off or full) is left alone: the fold still works for the visit. */
export function writeBrandOpen(storage: () => Pick<Storage, 'setItem'>, open: boolean): void {
  try {
    storage().setItem(BRAND_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Nothing to do: the page works without it.
  }
}

/** A group of the view by its key. */
export const groupOf = (view: ChannelBrandView, key: BrandGroupKey): BrandGroupView | null => view.groups.find((g) => g.key === key) ?? null;

/** Whether there is more to unfold than the summary shows. */
export const hasMore = (view: ChannelBrandView): boolean => view.groups.length > 0 || view.palette.length > 0 || view.fonts.length > 0;

/** The logos that get a tile: each logo once (an outlined copy is what its logo is drawn from, not a logo of its own). */
export function logoTiles(group: BrandGroupView): BrandFileView[] {
  const shown = group.files.filter((f) => f.outlineOf === null && f.previewUrl !== null);
  return shown.length ? shown : group.files.filter((f) => f.previewUrl !== null);
}

/** The logo the folded summary shows: the first one the set names. */
export const primaryLogo = (view: ChannelBrandView): BrandFileView | null => {
  const logos = groupOf(view, 'logos');
  return logos ? (logoTiles(logos)[0] ?? null) : null;
};

/**
 * Why the logo tiles are fewer than the group's files, so a reader who adds the counts up reaches the set's total:
 * "6 logos in 9 files: 3 are copies with the letters drawn as shapes." Null when every file has a tile.
 */
export function logoNote(group: BrandGroupView): string | null {
  const shown = logoTiles(group);
  const copies = fileCount(group) - tilesOf(shown).length;
  if (copies <= 0) return null;
  const waiting = shown.filter((f) => f.waiting).length;
  const why = [`${copies} ${copies === 1 ? 'is a copy' : 'are copies'} with the letters drawn as shapes`, ...(waiting ? [`${waiting} ${waiting === 1 ? 'is a new version' : 'are new versions'} waiting for your approval`] : [])];
  return `${plural(shown.length, 'logo')} in ${filesLabel(group)}: ${why.join(', ')}.`;
}

/** "2 fonts in 3 files.": the same for the fonts, when a family has more than one file. Null when they match. */
export function fontNote(view: ChannelBrandView): string | null {
  const group = groupOf(view, 'fonts');
  if (!group || !view.fonts.length || view.fonts.length === fileCount(group)) return null;
  return `${plural(view.fonts.length, 'font')} in ${filesLabel(group)}.`;
}

/** A wide logo (a wordmark, a lockup) gets the full width, light above dark; a square one sits light beside dark. */
export const isWide = (f: BrandFileVersionView): boolean => !!f.size && f.size.width / f.size.height > 2;

/** "1000 / 1400": a file's own shape, for a tile that keeps it (square when the size is not known). */
export const aspectOf = (f: BrandFileVersionView): string => (f.size ? `${f.size.width} / ${f.size.height}` : '1 / 1');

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
