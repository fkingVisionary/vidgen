/**
 * Channel hub views (docs/design/STUDIO_DASHBOARD_AND_CHANNELS.md): what the
 * dashboard shows of a channel beyond its style guide. The first is the brand
 * board: a channel's registered brand set as the owner sees it. The files
 * come from the brand asset registry (the channel's library assets marked
 * `registry: 'brand'`), the palette, the fonts and the tagline from the
 * profile of the channel's newest guide version (the one new work is pinned
 * to).
 *
 * The board is read-only: no route uploads, approves, replaces or deletes a
 * brand file, so an approved identity cannot change from the dashboard.
 */

/** The groups a brand set's files are shown in, in the order the board draws them. */
export const BRAND_GROUP_KEYS = ['logos', 'mascot', 'expressions', 'poses', 'views', 'mouths', 'fonts', 'other'] as const;
export type BrandGroupKey = (typeof BRAND_GROUP_KEYS)[number];

/** A brand file's approval as the registry records it. */
export interface BrandApprovalView {
  /** Approved, or registered while it waits for the owner (never shown as approved art). */
  status: 'approved' | 'awaiting-owner';
  /** Who approved it: the registry records the owner's approvals only. Null while it waits. */
  by: 'owner' | null;
  /** The decision that records the approval ("SW-013"); null when the registry names none. */
  decision: string | null;
  /** The day it was approved (YYYY-MM-DD); null when the registry names none. */
  date: string | null;
}

/** A file's own size: a vector's viewBox (its drawing units), a raster picture's pixels. */
export interface BrandFileSize {
  width: number;
  height: number;
  unit: 'viewBox' | 'px';
}

/** One registered brand file. */
export interface BrandFileView {
  assetId: string;
  /** What the file is, as the registry names it ("mascot.head.shocked"). */
  role: string;
  /** The same in a word or two ("Shocked"). */
  label: string;
  /** The stored asset's kind: VECTOR or FONT today. */
  kind: string;
  mimeType: string;
  /** Where the file itself is served (the media route). */
  url: string;
  /**
   * What to draw in a picture element. A logo with live text is drawn from its outlined copy when the set has one (a
   * browser loads no font inside a picture, so the lettering would appear in the wrong font); every other picture is
   * its own file. Null for a file that is not a picture (a font).
   */
  previewUrl: string | null;
  /** The role of the logo this file is the outlined copy of (lettering as shapes); null for every other file. */
  outlineOf: string | null;
  size: BrandFileSize | null;
  /** A vector's viewBox as registered ("min-x min-y width height"). */
  viewBox: string | null;
  sizeBytes: number | null;
  /** The brand set version the file belongs to. */
  version: number;
  approval: BrandApprovalView;
}

/** A part of a picture, in the picture's own viewBox units. */
export interface BrandRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Files of a group that belong together: the talking mouths of one expression. */
export interface BrandFileSetView {
  /** The expression ("excited"). */
  key: string;
  label: string;
  /**
   * The face the mouths are drawn for: the expression's head, or the mascot's master for its own face. A mouth file
   * holds the mouth alone, so the face is shown beside it.
   */
  face: BrandFileView | null;
  /** The part of `face` to show (the master's screen, which the mouth files share as their viewBox); null: all of it. */
  faceRegion: BrandRegion | null;
  /** The mouths, closed first. */
  files: BrandFileView[];
}

/** The approvals of a group's files, for one line under the group. */
export interface BrandGroupApprovalView {
  approved: number;
  awaitingOwner: number;
  /** The days the approved files were approved on (YYYY-MM-DD), oldest first, each once. */
  dates: string[];
  /** The decisions that record them, each once. */
  decisions: string[];
}

export interface BrandGroupView {
  key: BrandGroupKey;
  label: string;
  /** Every file of the group, in the order to show them. */
  files: BrandFileView[];
  /** The same files in named sets, for a group that has them (the mouths by expression); else empty. */
  sets: BrandFileSetView[];
  approval: BrandGroupApprovalView;
}

export interface BrandColorView {
  /** The colour's key in the profile ("primary-yellow"). */
  token: string;
  /** The same as a name ("Primary yellow"). */
  name: string;
  /** #RRGGBB. */
  hex: string;
}

/** Where a brand font is used. */
export interface BrandFontUseView {
  /** The use's key in the profile ("titles"). */
  key: string;
  label: string;
  /** The weights used there. */
  weights: number[];
}

/** A registered font file and how to load it as a font face. */
export interface BrandFontFileView extends BrandFileView {
  style: 'normal' | 'italic';
  /** The weights the file holds, as a font face states them ("400", or "100 900" for a variable font); null: not known. */
  weightRange: string | null;
}

export interface BrandFontView {
  /** The family as the channel's styles name it ("Bebas Neue"). */
  family: string;
  /** Every weight the channel uses, lightest first. */
  weights: number[];
  uses: BrandFontUseView[];
  licence: string | null;
  /** The family's registered files, upright before italic; empty while none is stored. */
  files: BrandFontFileView[];
}

/** The registered set as a whole. */
export interface BrandSetView {
  name: string;
  version: number;
  files: number;
  approved: number;
  awaitingOwner: number;
}

/** `GET /api/channels/:ref/brand`: the channel's brand board. */
export interface ChannelBrandView {
  channel: { id: string; slug: string; name: string };
  /** The guide version whose profile the tagline, palette and fonts are read from; null: the channel has no guide. */
  guideVersion: number | null;
  /** Null: the channel has no brand set (`groups` is then empty). */
  set: BrandSetView | null;
  tagline: string | null;
  palette: BrandColorView[];
  fonts: BrandFontView[];
  /** The registered files by group; a group with no file is left out. */
  groups: BrandGroupView[];
}
