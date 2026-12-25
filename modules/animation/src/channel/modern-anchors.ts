import { randomBytes } from 'node:crypto';
import { DEFAULT_RECENT_YEARS, SetModernAnchorsInput, roundUsd, type ModernAnchorRole, type ModernAnchorsView, type ModernCandidateMiss, type ModernCandidateView, type ModernDrawResult } from '@docengine/core';
import type { Database, Prisma } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { ProviderError, outOfCredit, stopsTheJob, type ProviderSet } from '@docengine/providers';
import { storeLibraryAsset } from '../assets.ts';
import { benchCap } from '../bench/cap.ts';
import { CastBudgetError, CastLibrary, CastPresenterError, CastUnpricedError, type AnchorCandidateSpec } from '../cast/service.ts';
import { findChannel, getEffectiveGuide, setModernAnchors, type ModernAnchorsSet } from './service.ts';

/**
 * Modern style anchors (MODERN-1, SW-043): a channel whose anchors were drawn
 * for a past period (Say What?'s merchant and tavern) draws a story of the last
 * decades with them as it is told to (a 2009 office came out a candlelit
 * room). The owner asks for modern samples on the channel page: a few people
 * in today's clothes (painted in the channel's own drawing style, with its
 * character anchor as the reference) and a few rooms and streets of today
 * (painted from the style pack's words alone: the set anchor's place reads
 * through any reference made of it). Each goes through the cast's own budget,
 * ledger and QA; the ones that pass (or that no vision check could be made
 * for, marked so) are kept as library images of the channel, and the owner
 * picks one person and one place. That pick is a new guide version
 * (setModernAnchors): a story whose time names a year in the channel's modern
 * band is drawn with them from then on; every other story keeps the channel's
 * anchors.
 */

/** The library images a draw keeps: their metadata role. */
export const MODERN_CANDIDATE_ROLE = 'anchor-candidate';
/** What one draw may spend (USD): six pictures and their checks cost a few cents. */
export const MODERN_DRAW_MAX_COST_USD = 1;
/** The time the candidates' checks judge clothes and objects against. */
export const MODERN_PERIOD = 'the present day (the 2000s to the 2020s)';

type FigureSpec = Extract<AnchorCandidateSpec, { role: 'character' }>;
type PlaceSpec = Extract<AnchorCandidateSpec, { role: 'set' }>;

/** The people a draw paints: invented, ordinary, of today (never a real person, never the presenter). */
export const MODERN_FIGURES: readonly (FigureSpec & { label: string })[] = [
  {
    role: 'character',
    key: 'modern-office-worker',
    name: 'Modern anchor candidate: an office worker',
    label: 'Office worker',
    description: 'an invented office worker of the present day, a man in his forties',
    costume: 'a light blue button-down shirt with the sleeves rolled up, charcoal grey trousers, a brown belt, brown leather shoes',
    features: 'short dark hair, clean-shaven, a friendly face',
  },
  {
    role: 'character',
    key: 'modern-woman-casual',
    name: 'Modern anchor candidate: a woman in everyday clothes',
    label: 'Everyday clothes',
    description: 'an invented woman of the present day in her thirties',
    costume: 'a mustard-yellow knitted jumper, dark blue jeans, white trainers',
    features: 'shoulder-length brown hair, a warm smile',
  },
  {
    role: 'character',
    key: 'modern-man-suit',
    name: 'Modern anchor candidate: a man in a suit',
    label: 'Suit',
    description: 'an invented businessman of the present day in his fifties',
    costume: 'a navy suit jacket over a white open-collared shirt, matching navy trousers, black shoes',
    features: 'short grey hair, rectangular glasses',
  },
];

/** The places a draw paints: rooms and a street of today, empty of people and lettering. */
export const MODERN_PLACES: readonly (PlaceSpec & { label: string })[] = [
  {
    role: 'set',
    key: 'modern-office',
    name: 'Modern anchor candidate: an office',
    label: 'Office',
    description: 'A modern open-plan office: rows of white desks with computer monitors and keyboards, black office chairs, a potted plant, large windows with a city skyline beyond; light: even daylight',
  },
  {
    role: 'set',
    key: 'modern-living-room',
    name: 'Modern anchor candidate: a living room',
    label: 'Living room',
    description: 'A modern living room: a grey sofa with cushions, a low wooden coffee table, a flat-screen television on a cabinet, a window with blinds, a rug on a wooden floor; light: soft afternoon light',
  },
  {
    role: 'set',
    key: 'modern-street',
    name: 'Modern anchor candidate: a city street',
    label: 'City street',
    description: 'A modern city street: glass and concrete office buildings, a wide pavement with trees, parked cars along the kerb, traffic lights at a crossing; light: clear daylight',
  },
];

interface CandidateMeta {
  role: typeof MODERN_CANDIDATE_ROLE;
  era: 'modern';
  anchor: ModernAnchorRole;
  label: string;
  status: 'APPROVED' | 'DRAFT';
  batch: string;
  prompt: string;
  drawnBy: string;
}

const metaOf = (m: unknown): CandidateMeta | null => {
  if (!m || typeof m !== 'object') return null;
  const x = m as Partial<CandidateMeta>;
  if (x.role !== MODERN_CANDIDATE_ROLE || x.era !== 'modern' || (x.anchor !== 'character' && x.anchor !== 'set')) return null;
  return { role: x.role, era: x.era, anchor: x.anchor, label: typeof x.label === 'string' ? x.label : x.anchor, status: x.status === 'DRAFT' ? 'DRAFT' : 'APPROVED', batch: typeof x.batch === 'string' ? x.batch : '', prompt: typeof x.prompt === 'string' ? x.prompt : '', drawnBy: typeof x.drawnBy === 'string' ? x.drawnBy : '' };
};

/** A sample's picture: the media route (GET /api/media/:id serves a library image). */
const candidateUrl = (assetId: string) => `/api/media/${assetId}`;

/** The most candidates the view lists (the newest). */
const VIEW_LIMIT = 60;

/** The channel's modern anchors and the candidates drawn for them. */
export async function modernAnchorsView(db: Database, channelRef: string): Promise<ModernAnchorsView> {
  const channel = await findChannel(db, channelRef);
  const guide = await getEffectiveGuide(db, channel.id);
  const chosen = guide.content.visualStyle.modernAnchors;
  const rows = await db.mediaAsset.findMany({ where: { channelId: channel.id, projectId: null, kind: 'IMAGE', metadata: { path: ['role'], equals: MODERN_CANDIDATE_ROLE } }, orderBy: { createdAt: 'desc' }, take: VIEW_LIMIT });
  const candidates: ModernCandidateView[] = [];
  for (const r of rows) {
    const m = metaOf(r.metadata);
    if (!m) continue;
    candidates.push({ assetId: r.id, url: candidateUrl(r.id), anchor: m.anchor, label: m.label, status: m.status, batch: m.batch, drawnAt: r.createdAt.toISOString(), mock: r.isMock, chosen: chosen[m.anchor] === r.id });
  }
  return {
    channel: { id: channel.id, slug: channel.slug, name: channel.name },
    guideVersion: guide.version,
    hasAnchors: !!guide.content.visualStyle.anchors.character,
    recentYears: guide.content.profile.editorial.commissioning.era?.recentYears ?? DEFAULT_RECENT_YEARS,
    chosen,
    candidates,
  };
}

export interface DrawModernOptions {
  db: Database;
  providers: ProviderSet;
  channelRef: string;
  actor: string;
  /** What the draw may spend (at most MODERN_DRAW_MAX_COST_USD, its default). */
  maxCostUsd?: number;
  /** The vision QA's model (ANIMATION_QA_MODEL). */
  qaModel?: string;
  signal?: AbortSignal;
  /** Called after each picture (kept or missed). */
  onProgress?: (done: number, total: number) => void;
  /** The draw's id (varies the seeds; tags its ledger calls): a fresh one by default. */
  batch?: string;
}

/**
 * Draws a set of modern candidates for the channel: MODERN_FIGURES with the
 * channel's character anchor as their style reference, then MODERN_PLACES from
 * the style pack's words. Refused (409) while the channel has no character
 * anchor. Nothing is chosen: the owner picks.
 */
export async function drawModernCandidates(o: DrawModernOptions): Promise<ModernDrawResult> {
  const { db, providers } = o;
  const max = Math.min(o.maxCostUsd ?? MODERN_DRAW_MAX_COST_USD, MODERN_DRAW_MAX_COST_USD);
  const channel = await findChannel(db, o.channelRef);
  const guide = await getEffectiveGuide(db, channel.id);
  if (!guide.content.visualStyle.anchors.character) throw new ConflictError(`${channel.name} has no style anchors yet: its look comes first, then its modern samples`);
  const batch = o.batch ?? `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(3).toString('hex')}`;
  const cap = benchCap(db, providers, max, batch, 'modernAnchors');
  const lib = await CastLibrary.forChannel({ db, providers, budget: cap.budget, callProvider: cap.call, period: MODERN_PERIOD, guide, ...(o.qaModel ? { qaModel: o.qaModel } : {}), ...(o.signal ? { signal: o.signal } : {}) }, channel.id);
  const specs = [...MODERN_FIGURES, ...MODERN_PLACES];
  const kept: ModernCandidateView[] = [];
  const missed: ModernCandidateMiss[] = [];
  for (const [i, spec] of specs.entries()) {
    o.signal?.throwIfAborted();
    const { label, ...input } = spec;
    try {
      const c = await lib.paintAnchorCandidate(input, { nonce: batch, styleOfAnchor: true });
      if (c.status === 'REJECTED') {
        missed.push({ anchor: input.role, label, status: 'REJECTED', reasons: [...new Set(c.qa.attempts.flatMap((a) => a.reasons))].slice(0, 4) });
      } else {
        const meta: CandidateMeta = { role: MODERN_CANDIDATE_ROLE, era: 'modern', anchor: input.role, label, status: c.status, batch, prompt: c.prompt.prompt, drawnBy: o.actor };
        const asset = await storeLibraryAsset(db, providers.storage, { channelId: channel.id, kind: 'IMAGE', bytes: c.bytes, mimeType: c.mimeType, width: c.width, height: c.height, provider: MODERN_CANDIDATE_ROLE, isMock: c.mock, metadata: meta as unknown as Record<string, unknown> });
        if (c.providerCallId) await db.providerCall.updateMany({ where: { id: c.providerCallId, outputAssetId: null }, data: { outputAssetId: asset.id } });
        kept.push({ assetId: asset.id, url: candidateUrl(asset.id), anchor: input.role, label, status: c.status, batch, drawnAt: asset.createdAt.toISOString(), mock: c.mock, chosen: false });
      }
    } catch (err) {
      if (err instanceof CastBudgetError) missed.push({ anchor: input.role, label, status: 'OVER_BUDGET', reasons: ["not drawn: the draw's cap would be passed"] });
      else if (err instanceof ProviderError || err instanceof CastPresenterError || err instanceof CastUnpricedError) missed.push({ anchor: input.role, label, status: 'FAILED', reasons: [err.message] });
      else throw err;
      // An account with no credit left would fail every sample after this one, each picture bought and none kept: the draw
      // ends here with what it has (KI-967). So would a refused key (KI-969).
      if (stopsTheJob(err, providers)) {
        const why = outOfCredit(err) ? 'is out of credit' : 'refused this system';
        for (const { role, label } of specs.slice(i + 1)) missed.push({ anchor: role, label, status: 'FAILED', reasons: [`not drawn: an account the draw needs ${why}`] });
        o.onProgress?.(specs.length, specs.length);
        break;
      }
    }
    o.onProgress?.(i + 1, specs.length);
  }
  return { batch, kept, missed, spentUsd: roundUsd(cap.spent()) };
}

export interface ModernAnchorsPicked extends ModernAnchorsSet {
  view: ModernAnchorsView;
}

/**
 * The owner's pick: one figure and one place, each a candidate a draw kept for
 * this channel, become its modern anchors (a new guide version; what is being
 * made with the version before moves to it). 404 for an unknown asset, 409 for
 * an asset that is not this channel's candidate of that kind.
 */
export async function pickModernAnchors(db: Database, channelRef: string, input: SetModernAnchorsInput, actor: string): Promise<ModernAnchorsPicked> {
  const v = SetModernAnchorsInput.parse(input);
  const channel = await findChannel(db, channelRef);
  for (const role of ['character', 'set'] as const) {
    const asset = await db.mediaAsset.findUnique({ where: { id: v[role] }, select: { channelId: true, metadata: true } });
    const m = asset ? metaOf(asset.metadata) : null;
    if (!asset || asset.channelId !== channel.id || !m) throw new ConflictError(`${v[role]} is not one of ${channel.name}'s modern samples`);
    if (m.anchor !== role) throw new ConflictError(`${v[role]} is a ${m.anchor === 'set' ? 'place' : 'person'}, not a ${role === 'set' ? 'place' : 'person'}`);
  }
  const current = (await getEffectiveGuide(db, channel.id)).content.visualStyle.modernAnchors;
  if (current.character === v.character && current.set === v.set) throw new ConflictError('These two are already the modern samples');
  const set = await setModernAnchors(db, channel.id, v, actor);
  return { ...set, view: await modernAnchorsView(db, channel.id) };
}

/** Library metadata of a kept candidate (for tests and the seed's checks). */
export const isModernCandidate = (metadata: Prisma.JsonValue | unknown): boolean => metaOf(metadata) !== null;
