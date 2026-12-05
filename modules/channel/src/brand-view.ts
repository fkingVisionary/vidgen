import {
  BRAND_GROUP_KEYS,
  MOUTH_STATES,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_POSE_FILES,
  PRESENTER_SPEAKING_EXPRESSIONS,
  type BrandApprovalView,
  type BrandFileSetView,
  type BrandFileVersionView,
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
import { BRAND_REGISTRY, isBrandRegistryAsset } from './brand.ts';
import { notFound } from './errors.ts';
import { guideContent } from './guide.ts';

/**
 * The brand board's view (GET /api/channels/:ref/brand): a channel's
 * registered brand files in the groups the dashboard draws, each with its
 * approval record, and the palette, fonts and tagline of the channel's newest
 * guide version. Read-only: it reads the registry and the profile and writes
 * nothing.
 *
 * A role is shown as its newest version the owner approved. A newer version
 * that still waits is carried beside it, never in its place; a role with no
 * approved version is its newest waiting one, and says so. The files have
 * approval records; the tagline, palette and fonts' uses do not (they are the
 * profile's), so the view names the guide version they come from.
 *
 * `brandView` is pure (a unit test holds it); `channelBrandView` reads what it
 * needs. A file's group, label and order come from its role and from the
 * order the profile names its assets in, so a second channel's set needs no
 * table here.
 */

type Db = Database | Tx;

/**
 * One registered version of a brand file with the provenance the registry keeps (the stages' reader,
 * channelBrandAssets, leaves it out and keeps the newest version only).
 */
export interface BrandRecord {
  assetId: string;
  role: string;
  kind: string;
  /** The content type the media route serves it with. */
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
  /** A topic costume's origin and, for a generated one, its name (COSTUME-2); hand-made for every other file. */
  origin?: 'hand-made' | 'generated';
  name?: string | null;
}

export interface BrandViewInput {
  channel: { id: string; slug: string; name: string };
  /** The channel's newest guide version and its profile; null: the channel has no guide. */
  guide: { version: number; profile: ChannelProfile } | null;
  /** Every registered version of every role. Of one role and one set version, the later in the list is the newer. */
  records: readonly BrandRecord[];
}

/** A media library row as the media route's rule reads it. */
export interface BrandAssetRow {
  kind: string;
  mimeType: string;
  channelId: string | null;
  projectId: string | null;
  metadata: unknown;
}
/** The media route's rule (apps/api, servedMediaType): the content type a row is served with, or null when it is refused. */
export type ServedAs = (row: BrandAssetRow) => string | null;

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Every registered version of the channel's brand files, oldest row first, with its provenance. A row is listed only
 * when it is a registry row (isBrandRegistryAsset) that the media route serves (`servedAs`): the board never names a
 * file whose URL is refused by rule.
 */
export async function channelBrandRecords(db: Db, channelId: string, servedAs: ServedAs): Promise<BrandRecord[]> {
  const rows = await db.mediaAsset.findMany({
    where: { channelId, projectId: null, metadata: { path: ['registry'], equals: BRAND_REGISTRY } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, channelId: true, projectId: true, kind: true, mimeType: true, sizeBytes: true, width: true, height: true, metadata: true },
  });
  return rows.flatMap((row) => {
    const type = isBrandRegistryAsset(row) ? servedAs(row) : null;
    if (type === null) return [];
    const m = record(row.metadata);
    // A costume the owner removed (COSTUME-2) is never drawn again and not shown: it stays registered so its name is not drawn again.
    if (m.approval === 'removed') return [];
    return [
      {
        assetId: row.id,
        role: m.role as string,
        kind: row.kind,
        mimeType: type,
        width: row.width,
        height: row.height,
        sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
        version: typeof m.version === 'number' ? m.version : 1,
        brandSet: text(m.brandSet),
        approval: m.approval === 'approved' ? ('approved' as const) : ('awaiting-owner' as const),
        approvedBy: text(m.approvedBy),
        viewBox: text(m.viewBox),
        licence: text(m.licence),
        origin: m.origin === 'generated' ? ('generated' as const) : ('hand-made' as const),
        name: text(m.name),
      },
    ];
  });
}

/**
 * The brand board of a channel (by id): its registry and the profile of its newest guide version. `servedAs` is the
 * media route's own rule. An unknown channel is a 404.
 */
export async function channelBrandView(db: Db, channelId: string, servedAs: ServedAs): Promise<ChannelBrandView> {
  const channel = await db.channel.findUnique({ where: { id: channelId }, select: { id: true, slug: true, name: true } });
  if (!channel) throw notFound('Channel', channelId);
  const row = await db.channelStyleGuide.findFirst({ where: { channelId }, orderBy: { version: 'desc' } });
  return brandView({ channel, guide: row ? { version: row.version, profile: guideContent(row).profile } : null, records: await channelBrandRecords(db, channelId, servedAs) });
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
  costumes: 'Thumbnail costumes',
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
  if (r.role.startsWith('costume.')) return 'costumes';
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
  if (r.origin === 'generated' && r.name) return r.name[0]!.toUpperCase() + r.name.slice(1);
  const outlined = after(r.role, OUTLINED);
  if (outlined) return `${logoLabel(outlined)}, outlined`;
  for (const prefix of ['logo.', 'mascot.head.', 'mascot.pose.', 'mascot.view.', 'costume.']) {
    const name = after(r.role, prefix);
    if (name) return prefix === 'logo.' ? logoLabel(name) : words(name);
  }
  return words(r.role);
}

// ── Files ────────────────────────────────────────────────────────────────────

/** Whether "YYYY-MM-DD" is a day of the calendar: it must read back as itself ("2026-13-45" and "2026-02-30" do not). */
function realDay(day: string): boolean {
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/**
 * The registry's approval note read: "<decision> (<YYYY-MM-DD>)". A note in another form, or with a day that is not
 * one, is kept whole as the decision, with no date: it is shown as it was written, never as a date it does not state.
 * `by` is always the owner: the registry records the owner's decisions only, and holds the decision's id, not a name.
 */
function approvalOf(r: BrandRecord): BrandApprovalView {
  if (r.approval !== 'approved') return { status: 'awaiting-owner', by: null, decision: null, date: null };
  const m = r.approvedBy ? /^(.*?)\s*\((\d{4}-\d{2}-\d{2})\)$/.exec(r.approvedBy) : null;
  const day = m && realDay(m[2]!) ? m[2]! : null;
  return { status: 'approved', by: 'owner', decision: day ? m![1] || null : r.approvedBy, date: day };
}

const mediaUrl = (assetId: string) => `/api/media/${assetId}`;

function regionOf(viewBox: string | null): BrandRegion | null {
  const n = viewBox?.trim().split(/[\s,]+/).map(Number) ?? [];
  if (n.length !== 4 || n.some((v) => !Number.isFinite(v)) || n[2]! <= 0 || n[3]! <= 0) return null;
  return { x: n[0]!, y: n[1]!, width: n[2]!, height: n[3]! };
}
const contains = (outer: BrandRegion, inner: BrandRegion) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/** The approvals of files and of the newer versions that wait beside them: every registered file the board counts. */
function approvalsOf(files: readonly BrandFileView[]): BrandGroupApprovalView {
  const all: BrandFileVersionView[] = files.flatMap((f) => (f.waiting ? [f, f.waiting] : [f]));
  const approved = all.filter((f) => f.approval.status === 'approved');
  const each = (pick: (f: BrandFileVersionView) => string | null) => [...new Set(approved.flatMap((f) => pick(f) ?? []))];
  return {
    approved: approved.length,
    awaitingOwner: all.length - approved.length,
    dates: each((f) => f.approval.date).sort(),
    decisions: each((f) => f.approval.decision),
    notes: each((f) => (f.approval.date === null ? f.approval.decision : null)),
  };
}

const indexIn = (list: readonly string[], key: string | null) => {
  const i = key === null ? -1 : list.indexOf(key);
  return i < 0 ? list.length : i;
};

// ── The view ─────────────────────────────────────────────────────────────────

/** A role as the board shows it: its newest approved version (its newest of all while none is approved), and a newer one that waits. */
interface Shown {
  role: string;
  shown: BrandRecord;
  waiting: BrandRecord | null;
}

/** Each role's versions read: oldest set version first, and of one version in the order given. */
function shownByRole(records: readonly BrandRecord[]): Map<string, Shown> {
  const versions = new Map<string, BrandRecord[]>();
  for (const r of records) versions.set(r.role, [...(versions.get(r.role) ?? []), r]);
  const roles = new Map<string, Shown>();
  for (const [role, list] of versions) {
    const oldestFirst = list.map((r, i) => ({ r, i })).sort((a, b) => a.r.version - b.r.version || a.i - b.i).map((x) => x.r);
    const newest = oldestFirst[oldestFirst.length - 1]!;
    const approved = [...oldestFirst].reverse().find((r) => r.approval === 'approved') ?? null;
    roles.set(role, { role, shown: approved ?? newest, waiting: approved && newest !== approved ? newest : null });
  }
  return roles;
}

/** The brand board from the registry's records and the newest guide's profile. No records: no brand set, and no group. */
export function brandView({ channel, guide, records }: BrandViewInput): ChannelBrandView {
  const profile = guide?.profile ?? null;
  const roles = shownByRole(records);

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
  const ordered = [...roles.values()].sort((a, b) => namedAt(a.shown) - namedAt(b.shown) || rigOrder(a.shown) - rigOrder(b.shown) || a.role.localeCompare(b.role));

  const isPicture = (r: BrandRecord) => r.mimeType.startsWith('image/');
  /** One version of a file. `twin` is the outlined copy a logo is drawn from: only one with the same approval. */
  const versionOf = (r: BrandRecord, twin: BrandRecord | null | undefined): BrandFileVersionView => {
    const outlined = after(r.role, OUTLINED);
    return {
      assetId: r.assetId,
      role: r.role,
      label: labelOf(r),
      kind: r.kind,
      mimeType: r.mimeType,
      url: mediaUrl(r.assetId),
      previewUrl: isPicture(r) ? mediaUrl(twin && twin.approval === r.approval && isPicture(twin) ? twin.assetId : r.assetId) : null,
      outlineOf: outlined ? `logo.${outlined}` : null,
      size: r.width && r.height ? { width: r.width, height: r.height, unit: r.kind === 'VECTOR' ? 'viewBox' : 'px' } : null,
      viewBox: r.viewBox,
      sizeBytes: r.sizeBytes,
      version: r.version,
      approval: approvalOf(r),
      ...(groupOf(r) === 'costumes' ? { costume: { key: r.role.slice('costume.'.length), origin: r.origin ?? 'hand-made', name: r.name ?? null } } : {}),
    };
  };
  const fileOf = ({ role, shown, waiting }: Shown): BrandFileView => {
    // A logo is drawn from its outlined copy: the approved logo from the approved copy, a waiting one from a waiting copy.
    const logo = role.startsWith('logo.') && !role.startsWith(OUTLINED) ? after(role, 'logo.') : null;
    const twin = logo ? roles.get(`${OUTLINED}${logo}`) : undefined;
    return { ...versionOf(shown, twin?.shown), waiting: waiting ? versionOf(waiting, twin?.waiting) : null };
  };
  const files = new Map(ordered.map((r) => [r.role, fileOf(r)]));
  const fileAt = (role: string) => files.get(role) ?? null;

  /** The mouths by expression, each beside the face they are drawn for. */
  const mouthSets = (group: readonly Shown[]): BrandFileSetView[] => {
    const sets = new Map<string, BrandFileView[]>();
    for (const r of group) {
      const key = mouthOf(r.role)?.expression ?? '';
      sets.set(key, [...(sets.get(key) ?? []), files.get(r.role)!]);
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
    const group = ordered.filter((r) => groupOf(r.shown) === key);
    if (!group.length) return [];
    const groupFiles = group.map((r) => files.get(r.role)!);
    return [{ key, label: GROUP_LABELS[key], files: groupFiles, sets: key === 'mouths' ? mouthSets(group) : [], approval: approvalsOf(groupFiles) }];
  });

  const all = [...files.values()];
  const approval = approvalsOf(all);
  const approvedVersions = ordered.filter((r) => r.shown.approval === 'approved').map((r) => r.shown.version);
  const setVersion = Math.max(...(approvedVersions.length ? approvedVersions : ordered.map((r) => r.shown.version)));
  const setName = ordered.find((r) => r.shown.brandSet)?.shown.brandSet ?? channel.slug;
  return {
    channel: { id: channel.id, slug: channel.slug, name: channel.name },
    guideVersion: guide?.version ?? null,
    set: ordered.length ? { name: setName, version: setVersion, files: approval.approved + approval.awaitingOwner, ...approval } : null,
    tagline: profile?.identity.tagline ?? null,
    palette: (profile?.brand.colors ?? []).map((c) => ({ token: c.token, name: words(c.token), hex: c.hex.toUpperCase() })),
    fonts: fontsOf(profile, ordered.filter((r) => groupOf(r.shown) === 'fonts').map((r) => r.shown), files),
    groups,
  };
}

/**
 * The brand fonts by family: what the profile says of each (where it is used and in which weights) with its
 * registered files (`records`: the version of each the board shows), found by the asset the profile names for it or
 * by the family in the file's role. A registered font file of a family the profile does not name is listed after
 * them, on its own.
 */
function fontsOf(profile: ChannelProfile | null, records: readonly BrandRecord[], files: ReadonlyMap<string, BrandFileView>): BrandFontView[] {
  const fontFile = (r: BrandRecord): BrandFontFileView => {
    const f = fontOf(r.role);
    return { ...files.get(r.role)!, style: f.style, weightRange: f.weightRange };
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
