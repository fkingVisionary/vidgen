import {
  BRAND_GROUP_KEYS,
  MOUTH_STATES,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_POSE_FILES,
  PRESENTER_SPEAKING_EXPRESSIONS,
  type BrandApprovalView,
  type BrandFileSetView,
  type BrandFileView,
  type BrandFontFileView,
  type BrandFontView,
  type BrandGroupApprovalView,
  type BrandGroupKey,
  type BrandGroupView,
  type BrandRegion,
  type ChannelBrandView,
  type ChannelProfile,
} from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { brandRole } from './brand-roles.ts';
import { channelBrandAssets } from './brand.ts';
import { notFound } from './errors.ts';
import { guideContent } from './guide.ts';

/**
 * The brand board's view (GET /api/channels/:ref/brand): a channel's
 * registered brand files in the groups the dashboard draws, each with its
 * approval record, and the palette, fonts and tagline of the channel's newest
 * guide version. Read-only: it reads the registry and the profile and writes
 * nothing.
 *
 * `brandView` is pure (a unit test holds it); `channelBrandView` reads what it
 * needs. A file's group, label and order come from its role and from the
 * order the profile names its assets in, so a second channel's set needs no
 * table here.
 */

type Db = Database | Tx;

/** A registered brand file with the provenance the registry keeps (the stages' reader, channelBrandAssets, leaves it out). */
export interface BrandRecord {
  assetId: string;
  role: string;
  kind: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  version: number;
  /** The brand set the file belongs to (null: the row names none). */
  brandSet: string | null;
  /** Approved only when the row says so: a row that says nothing is not shown as approved. */
  approval: 'approved' | 'awaiting-owner';
  /** The registry's approval note, "<decision> (<YYYY-MM-DD>)". */
  approvedBy: string | null;
  viewBox: string | null;
  licence: string | null;
}

export interface BrandViewInput {
  channel: { id: string; slug: string; name: string };
  /** The channel's newest guide version and its profile; null: the channel has no guide. */
  guide: { version: number; profile: ChannelProfile } | null;
  records: readonly BrandRecord[];
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The channel's registered brand files (the newest of each role, as channelBrandAssets chooses them) with their provenance. */
export async function channelBrandRecords(db: Db, channelId: string): Promise<BrandRecord[]> {
  const registry = [...(await channelBrandAssets(db, channelId)).values()];
  if (!registry.length) return [];
  const rows = await db.mediaAsset.findMany({ where: { id: { in: registry.map((a) => a.assetId) } }, select: { id: true, metadata: true } });
  const metadata = new Map(rows.map((r) => [r.id, record(r.metadata)]));
  return registry.map((a) => {
    const m = metadata.get(a.assetId) ?? {};
    return {
      assetId: a.assetId,
      role: a.role,
      kind: a.kind,
      mimeType: a.mimeType,
      width: a.width,
      height: a.height,
      sizeBytes: a.sizeBytes,
      version: a.version,
      brandSet: text(m.brandSet),
      approval: m.approval === 'approved' ? 'approved' : 'awaiting-owner',
      approvedBy: text(m.approvedBy),
      viewBox: text(m.viewBox),
      licence: text(m.licence),
    };
  });
}

/** The brand board of a channel (by id): its registry and the profile of its newest guide version. An unknown channel is a 404. */
export async function channelBrandView(db: Db, channelId: string): Promise<ChannelBrandView> {
  const channel = await db.channel.findUnique({ where: { id: channelId }, select: { id: true, slug: true, name: true } });
  if (!channel) throw notFound('Channel', channelId);
  const row = await db.channelStyleGuide.findFirst({ where: { channelId }, orderBy: { version: 'desc' } });
  return brandView({ channel, guide: row ? { version: row.version, profile: guideContent(row).profile } : null, records: await channelBrandRecords(db, channelId) });
}

// ── Words ────────────────────────────────────────────────────────────────────

/** "reading_question" → "Reading question". */
const words = (key: string): string => {
  const s = key.replace(/[._-]+/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : key;
};
/** "bebas-neue" → "Bebas Neue". */
const titled = (slug: string): string => slug.split('-').filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');
const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
/** "icon_app" → "App icon"; "wordmark_tagline" → "Wordmark tagline". */
const logoLabel = (name: string): string => (name.startsWith('icon_') && name.length > 5 ? `${words(name.slice(5))} icon` : words(name));

const MOUTH_STATE_LABELS: Record<string, string> = { closed: 'Closed', half: 'Half open', open: 'Open' };
const GROUP_LABELS: Record<BrandGroupKey, string> = {
  logos: 'Logo',
  mascot: 'Mascot',
  expressions: 'Expressions',
  poses: 'Poses',
  views: 'Other views',
  mouths: 'Talking mouths',
  fonts: 'Fonts',
  other: 'Other files',
};

// ── Roles ────────────────────────────────────────────────────────────────────

const OUTLINED = 'logo.outlined.';
/** The mascot's own face (the master's), which has mouths and no head file of its own (PRESENTER_EXPRESSIONS' first). */
const MASTER_FACE = 'default';

const after = (role: string, prefix: string): string | null => (role.startsWith(prefix) && role.length > prefix.length ? role.slice(prefix.length) : null);

function groupOf(r: BrandRecord): BrandGroupKey {
  if (r.kind === 'FONT' || r.role.startsWith('font.')) return 'fonts';
  if (r.role.startsWith('logo.')) return 'logos';
  if (r.role === brandRole.mascotMaster) return 'mascot';
  if (r.role.startsWith('mascot.head.')) return 'expressions';
  if (r.role.startsWith('mascot.pose.')) return 'poses';
  if (r.role.startsWith('mascot.view.')) return 'views';
  if (r.role.startsWith('mascot.mouth.')) return 'mouths';
  return 'other';
}

/** A mouth role's expression and state ("mascot.mouth.excited_half" → excited, half); null for another role. */
function mouthOf(role: string): { expression: string; state: string } | null {
  const key = after(role, 'mascot.mouth.');
  const cut = key?.lastIndexOf('_') ?? -1;
  if (!key || cut <= 0 || cut === key.length - 1) return null;
  return { expression: key.slice(0, cut), state: key.slice(cut + 1) };
}

/** A font role's family, style and weights ("font.montserrat-italic-100-900" → montserrat, italic, "100 900"). */
function fontOf(role: string): { slug: string; style: 'normal' | 'italic'; weightRange: string | null; weightLabel: string | null } {
  const name = after(role, 'font.') ?? role;
  const m = /^(.+?)-(\d{3})(?:-(\d{3}))?$/.exec(name);
  const family = m ? m[1]! : name;
  const italic = family.endsWith('-italic') && family.length > 7;
  return {
    slug: italic ? family.slice(0, -7) : family,
    style: italic ? 'italic' : 'normal',
    weightRange: m ? (m[3] ? `${m[2]} ${m[3]}` : m[2]!) : null,
    weightLabel: m ? (m[3] ? `${m[2]}–${m[3]}` : m[2]!) : null,
  };
}

function labelOf(r: BrandRecord): string {
  const mouth = mouthOf(r.role);
  if (mouth) return MOUTH_STATE_LABELS[mouth.state] ?? words(mouth.state);
  if (groupOf(r) === 'fonts') {
    const f = fontOf(r.role);
    return [titled(f.slug), f.style === 'italic' ? 'Italic' : null, f.weightLabel].filter(Boolean).join(' ');
  }
  if (r.role === brandRole.mascotMaster) return 'Front';
  const outlined = after(r.role, OUTLINED);
  if (outlined) return `${logoLabel(outlined)}, outlined`;
  for (const prefix of ['logo.', 'mascot.head.', 'mascot.pose.', 'mascot.view.']) {
    const name = after(r.role, prefix);
    if (name) return prefix === 'logo.' ? logoLabel(name) : words(name);
  }
  return words(r.role);
}

// ── Files ────────────────────────────────────────────────────────────────────

/** The registry's approval note read: "<decision> (<YYYY-MM-DD>)"; a note in another form is kept whole as the decision. */
function approvalOf(r: BrandRecord): BrandApprovalView {
  if (r.approval !== 'approved') return { status: 'awaiting-owner', by: null, decision: null, date: null };
  const m = r.approvedBy ? /^(.*?)\s*\((\d{4}-\d{2}-\d{2})\)$/.exec(r.approvedBy) : null;
  return { status: 'approved', by: 'owner', decision: m ? m[1] || null : r.approvedBy, date: m ? m[2]! : null };
}

const mediaUrl = (assetId: string) => `/api/media/${assetId}`;

function regionOf(viewBox: string | null): BrandRegion | null {
  const n = viewBox?.trim().split(/[\s,]+/).map(Number) ?? [];
  if (n.length !== 4 || n.some((v) => !Number.isFinite(v)) || n[2]! <= 0 || n[3]! <= 0) return null;
  return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! };
}
const contains = (outer: BrandRegion, inner: BrandRegion) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

function approvalsOf(files: readonly BrandFileView[]): BrandGroupApprovalView {
  const approved = files.filter((f) => f.approval.status === 'approved');
  const each = (pick: (f: BrandFileView) => string | null) => [...new Set(approved.flatMap((f) => pick(f) ?? []))];
  return { approved: approved.length, awaitingOwner: files.length - approved.length, dates: each((f) => f.approval.date).sort(), decisions: each((f) => f.approval.decision) };
}

const indexIn = (list: readonly string[], key: string | null) => {
  const i = key === null ? -1 : list.indexOf(key);
  return i < 0 ? list.length : i;
};

// ── The view ─────────────────────────────────────────────────────────────────

/** The brand board from the registry's records and the newest guide's profile. No records: no brand set, and no group. */
export function brandView({ channel, guide, records }: BrandViewInput): ChannelBrandView {
  const profile = guide?.profile ?? null;
  const byRole = new Map(records.map((r) => [r.role, r]));

  // The order to show a group's files in: as the profile names its assets, then the presenter rig's own order, then by role.
  const named = new Map<string, number>();
  profile?.brand.assets.forEach((a, i) => {
    if (a.assetId && !named.has(a.assetId)) named.set(a.assetId, i);
  });
  const rigOrder = (r: BrandRecord): number => {
    const mouth = mouthOf(r.role);
    if (mouth) return indexIn(PRESENTER_SPEAKING_EXPRESSIONS, mouth.expression) * 10 + indexIn(MOUTH_STATES, mouth.state);
    return Math.min(indexIn(PRESENTER_HEAD_EXPRESSIONS, after(r.role, 'mascot.head.')), indexIn(PRESENTER_POSE_FILES, after(r.role, 'mascot.pose.')));
  };
  const namedAt = (r: BrandRecord) => named.get(r.assetId) ?? Number.MAX_SAFE_INTEGER;
  const ordered = [...records].sort((a, b) => namedAt(a) - namedAt(b) || rigOrder(a) - rigOrder(b) || a.role.localeCompare(b.role));

  const fileOf = (r: BrandRecord): BrandFileView => {
    const picture = r.mimeType.startsWith('image/');
    // A logo is drawn from its outlined copy, when the set has one with the same approval.
    const logo = r.role.startsWith('logo.') && !r.role.startsWith(OUTLINED) ? after(r.role, 'logo.') : null;
    const twin = logo ? byRole.get(`${OUTLINED}${logo}`) : undefined;
    const outlined = after(r.role, OUTLINED);
    return {
      assetId: r.assetId,
      role: r.role,
      label: labelOf(r),
      kind: r.kind,
      mimeType: r.mimeType,
      url: mediaUrl(r.assetId),
      previewUrl: picture ? mediaUrl(twin && twin.approval === r.approval && twin.mimeType.startsWith('image/') ? twin.assetId : r.assetId) : null,
      outlineOf: outlined ? `logo.${outlined}` : null,
      size: r.width && r.height ? { width: r.width, height: r.height, unit: r.kind === 'VECTOR' ? 'viewBox' : 'px' } : null,
      viewBox: r.viewBox,
      sizeBytes: r.sizeBytes,
      version: r.version,
      approval: approvalOf(r),
    };
  };
  const files = new Map(ordered.map((r) => [r.assetId, fileOf(r)]));
  const fileAt = (role: string) => {
    const r = byRole.get(role);
    return r ? files.get(r.assetId)! : null;
  };

  /** The mouths by expression, each beside the face they are drawn for. */
  const mouthSets = (group: readonly BrandRecord[]): BrandFileSetView[] => {
    const sets = new Map<string, BrandFileView[]>();
    for (const r of group) {
      const mouth = mouthOf(r.role);
      const key = mouth?.expression ?? '';
      sets.set(key, [...(sets.get(key) ?? []), files.get(r.assetId)!]);
    }
    return [...sets].map(([key, mouths]) => {
      const head = key ? fileAt(`mascot.head.${key}`) : null;
      const master = key === MASTER_FACE ? fileAt(brandRole.mascotMaster) : null;
      // The mouth files' viewBox is the screen's box in the master's units: the part of the master to show beside them.
      const screen = regionOf(mouths[0]!.viewBox);
      const whole = regionOf(master?.viewBox ?? null);
      return { key: key || 'other', label: key ? words(key) : 'Other', face: head ?? master, faceRegion: !head && master && screen && whole && contains(whole, screen) ? screen : null, files: mouths };
    });
  };

  const groups: BrandGroupView[] = BRAND_GROUP_KEYS.flatMap((key) => {
    const group = ordered.filter((r) => groupOf(r) === key);
    if (!group.length) return [];
    const groupFiles = group.map((r) => files.get(r.assetId)!);
    return [{ key, label: GROUP_LABELS[key], files: groupFiles, sets: key === 'mouths' ? mouthSets(group) : [], approval: approvalsOf(groupFiles) }];
  });

  const all = [...files.values()];
  const approved = all.filter((f) => f.approval.status === 'approved').length;
  const setName = records.find((r) => r.brandSet)?.brandSet ?? channel.slug;
  return {
    channel: { id: channel.id, slug: channel.slug, name: channel.name },
    guideVersion: guide?.version ?? null,
    set: records.length ? { name: setName, version: Math.max(...records.map((r) => r.version)), files: all.length, approved, awaitingOwner: all.length - approved } : null,
    tagline: profile?.identity.tagline ?? null,
    palette: (profile?.brand.colors ?? []).map((c) => ({ token: c.token, name: words(c.token), hex: c.hex.toUpperCase() })),
    fonts: fontsOf(profile, ordered.filter((r) => groupOf(r) === 'fonts'), files),
    groups,
  };
}

/**
 * The brand fonts by family: what the profile says of each (where it is used and in which weights) with its
 * registered files, found by the asset the profile names for it or by the family in the file's role. A registered
 * font file of a family the profile does not name is listed after them, on its own.
 */
function fontsOf(profile: ChannelProfile | null, records: readonly BrandRecord[], files: ReadonlyMap<string, BrandFileView>): BrandFontView[] {
  const fontFile = (r: BrandRecord): BrandFontFileView => {
    const f = fontOf(r.role);
    return { ...files.get(r.assetId)!, style: f.style, weightRange: f.weightRange };
  };
  const sorted = (list: BrandFontFileView[]) => list.sort((a, b) => Number(a.style === 'italic') - Number(b.style === 'italic') || a.role.localeCompare(b.role));
  const assetOfKey = new Map((profile?.brand.assets ?? []).flatMap((a) => (a.assetId ? [[a.key, a.assetId] as const] : [])));
  const taken = new Set<string>();
  const families = new Map<string, BrandFontView>();
  for (const f of profile?.brand.fonts ?? []) {
    const family = families.get(f.family) ?? { family: f.family, weights: [], uses: [], licence: f.licence, files: [] };
    families.set(f.family, family);
    family.uses.push({ key: f.role, label: words(f.role), weights: [...f.weights].sort((a, b) => a - b) });
    family.weights = [...new Set([...family.weights, ...f.weights])].sort((a, b) => a - b);
    const namedAsset = f.assetKey ? assetOfKey.get(f.assetKey) : undefined;
    for (const r of records) {
      if (taken.has(r.assetId) || (r.assetId !== namedAsset && fontOf(r.role).slug !== slugOf(f.family))) continue;
      family.files.push(fontFile(r));
      taken.add(r.assetId);
    }
  }
  for (const r of records) {
    if (taken.has(r.assetId)) continue;
    const name = titled(fontOf(r.role).slug) || words(r.role);
    const family = families.get(name) ?? { family: name, weights: [], uses: [], licence: r.licence, files: [] };
    families.set(name, family);
    family.files.push(fontFile(r));
    taken.add(r.assetId);
  }
  return [...families.values()].map((f) => ({ ...f, files: sorted(f.files) }));
}
