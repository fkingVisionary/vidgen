import type { CallProvider } from '@docengine/animation';
import { brandRole, costumeLibrary, generatedCostumeKey, registerGeneratedCostume, type CostumeEntry } from '@docengine/channel';
import { THUMBNAIL_COSTUMES, roundUsd, type ChannelThumbnail, type ThumbnailCostume } from '@docengine/core';
import type { Database } from '@docengine/database';
import type { AIProvider, ImageProvider, StorageProvider } from '@docengine/providers';
import { readBrandSvg } from './brand-art.ts';
import { COSTUME_SCORE_KEYS, EPISODE_COSTUME_CAP_USD, designCostume, type CostumeCandidate, type CostumeDesigner, type CostumeDesignResult, type CostumeExample } from './costume-maker.ts';
import { COSTUME_NAMES, COSTUME_TOPICS } from './figure.ts';

/**
 * A thumbnail's costume (COSTUME-2): designed for the episode, or the closest library piece. The glue the Packager and
 * the Sample page's Costume preview share.
 *
 * - The Packager writes a costume design for the episode (`costumeDesign`: the costume, its setting and period) and
 *   picks the closest library piece (`costume`) as the fallback, from the library's current pieces (costumeOffers:
 *   approved and awaiting the owner, never the removed ones).
 * - The design is made by the channel's designers (profile.thumbnail.costumes: drawn, painted, both, or library only),
 *   judged, and the best above the bar is registered in the library, awaiting the owner, and worn.
 * - No design clears the bar (or it could not run): the fallback library piece is worn, and the package's notes say
 *   why. No fallback either: no costume. A costume below the bar is never shown.
 */

/** A costume as the Packager is offered it. */
export interface CostumeOffer {
  key: string;
  /** What it is and what it says (a hand-made piece's topics; a generated piece's name). */
  about: string;
  origin: 'hand-made' | 'generated';
  status: 'approved' | 'awaiting-owner';
}

const isHandMade = (key: string): key is ThumbnailCostume => (THUMBNAIL_COSTUMES as readonly string[]).includes(key);
const offerOf = (e: Pick<CostumeEntry, 'key' | 'origin' | 'name' | 'status'>): CostumeOffer => ({
  key: e.key,
  about: isHandMade(e.key) ? COSTUME_TOPICS[e.key] : `${e.name ?? e.key.replace(/^gen-/, '').replace(/-/g, ' ')} (designed for an earlier episode)`,
  origin: e.origin,
  status: e.status === 'approved' ? 'approved' : 'awaiting-owner',
});

/** The hand-made library as offers (a prompt made without a channel's registry: the default and the tests). */
export const HAND_MADE_OFFERS: readonly CostumeOffer[] = THUMBNAIL_COSTUMES.map((key) => offerOf({ key, origin: 'hand-made', name: null, status: 'approved' }));

/** At most this many generated pieces are offered as fallbacks (the newest approved first, then the newest awaiting). */
const MAX_GENERATED_OFFERS = 20;

/** The channel's library as the Packager is offered it: hand-made and designed pieces, approved or awaiting the owner, never a removed one. */
export async function costumeOffers(db: Database, channelId: string): Promise<CostumeOffer[]> {
  const live = (await costumeLibrary(db, channelId)).filter((e) => e.status !== 'removed');
  const generated = live.filter((e) => e.origin === 'generated').reverse();
  const picked = [...generated.filter((e) => e.status === 'approved'), ...generated.filter((e) => e.status !== 'approved')].slice(0, MAX_GENERATED_OFFERS);
  return [...live.filter((e) => e.origin === 'hand-made'), ...picked].map(offerOf);
}

/**
 * The hand-made costumes the drawing model is shown as examples: six that between them show every layer (antennae
 * over and under, a front piece) and both modern and historic pieces, small enough to keep the prompt's price down.
 */
export const EXAMPLE_COSTUMES: readonly ThumbnailCostume[] = ['detective-fedora', 'captain-cap', 'lab-goggles', 'baseball-cap', 'miner-helmet', 'viking-helmet'];

/** Which designers a channel's setting runs (absent: drawn, the recommended default). */
export function costumeDesigners(thumbnail: Pick<ChannelThumbnail, 'costumes'>): CostumeDesigner[] {
  const s = thumbnail.costumes ?? 'drawn';
  return s === 'library' ? [] : s === 'both' ? ['drawn', 'painted'] : [s];
}

/** A candidate as the package and the preview record it. */
export interface CostumeCandidateRecord {
  label: string;
  designer: CostumeDesigner;
  round: 'first' | 'improved';
  scores: Record<string, number> | null;
  score: number | null;
  clean: boolean | null;
  passed: boolean;
  problems: string[];
  notes: string[];
  costUsd: number;
}

export const candidateRecord = (c: CostumeCandidate): CostumeCandidateRecord => ({
  label: c.label,
  designer: c.designer,
  round: c.round,
  scores: c.verdict ? Object.fromEntries(COSTUME_SCORE_KEYS.map((k) => [k, c.verdict!.scores[k]])) : null,
  score: c.score,
  clean: c.verdict?.clean ?? null,
  passed: c.passed,
  problems: c.problems.slice(0, 4),
  notes: c.verdict?.notes ?? [],
  costUsd: c.costUsd,
});

/** How a thumbnail's costume was found or made, as the package records it. */
export interface CostumeRecord {
  /** The design the Packager asked for (null: none). */
  design: { name: string; setting: string | null } | null;
  /** The library piece it named as the fallback (null: none). */
  fallback: string | null;
  /** The costume worn (its key); null: none. */
  key: string | null;
  source: 'designed' | 'library' | 'none';
  designers: CostumeDesigner[];
  costUsd: number;
  capUsd: number;
  estimateUsd: number | null;
  providerCallIds: string[];
  candidates: CostumeCandidateRecord[];
  /** The pick's label (designed only). */
  winner: string | null;
  mock: boolean;
  /** What was done, or why there is no design, in words. */
  note: string | null;
}

export interface CostumeChoice {
  /** The costume's SVG text (null: none). */
  svg: string | null;
  key: string | null;
  record: CostumeRecord;
  /** The design's full result (null: none was tried). */
  design: CostumeDesignResult | null;
}

export interface CostumeServiceDeps {
  db: Database;
  storage: StorageProvider;
  ai: Pick<AIProvider, 'info' | 'generateObject'>;
  image: Pick<ImageProvider, 'info' | 'defaults' | 'estimateCostUsd' | 'generate'> | null;
  /** The ledger the design's calls go to (the episode's frame project). */
  call: CallProvider;
  models: { draw?: string; judge?: string; paint?: string };
}

/** The heads a design is judged on and the examples it is drawn from, from the channel's registry (a reason: none). */
export async function designInputs(db: Database, storage: StorageProvider, channelId: string): Promise<{ heads: { shocked: string; neutral: string }; examples: CostumeExample[] } | { reason: string }> {
  const heads = { shocked: '', neutral: '' };
  for (const e of ['shocked', 'neutral'] as const) {
    const h = await readBrandSvg(db, storage, channelId, brandRole.mascotHead(e), `"${e}" head`);
    if ('reason' in h) return { reason: `A costume design needs the presenter's heads: ${h.reason}` };
    heads[e] = h.svg;
  }
  const examples: CostumeExample[] = [];
  for (const key of EXAMPLE_COSTUMES) {
    const f = await readBrandSvg(db, storage, channelId, brandRole.costume(key), `"${key}" costume`, true);
    if ('svg' in f) examples.push({ key, name: COSTUME_NAMES[key], svg: f.svg });
  }
  return { heads, examples };
}

/**
 * The costume a big-reaction thumbnail wears: the episode's design when one clears the bar (registered in the library,
 * awaiting the owner), else the fallback library piece, else none, with why. Never throws on a costume that cannot be had.
 */
export async function costumeForThumbnail(
  deps: CostumeServiceDeps,
  channelId: string,
  ask: { design: { name: string; setting?: string | null } | null; fallback: string | null; theme: string | null; requestedFor: string; designers: CostumeDesigner[]; capUsd?: number; seed?: number },
): Promise<CostumeChoice> {
  const cap = ask.capUsd ?? EPISODE_COSTUME_CAP_USD;
  const library = await costumeLibrary(deps.db, channelId);
  const design = ask.design?.name.trim() ? { name: ask.design.name.trim(), setting: ask.design.setting?.trim() || null } : null;
  const record: CostumeRecord = { design, fallback: ask.fallback, key: null, source: 'none', designers: ask.designers, costUsd: 0, capUsd: cap, estimateUsd: null, providerCallIds: [], candidates: [], winner: null, mock: false, note: null };
  const notes: string[] = [];
  let designed: CostumeDesignResult | null = null;
  if (design && ask.designers.length) {
    const inputs = await designInputs(deps.db, deps.storage, channelId);
    if ('reason' in inputs) notes.push(inputs.reason);
    else {
      const key = generatedCostumeKey(design.name, library);
      designed = await designCostume({ ...deps, ...inputs }, { name: design.name, setting: design.setting, theme: ask.theme, key }, { designers: ask.designers, capUsd: cap, ...(ask.seed !== undefined ? { seed: ask.seed } : {}) });
      Object.assign(record, { costUsd: designed.costUsd, estimateUsd: designed.estimateUsd, providerCallIds: designed.providerCallIds, candidates: designed.candidates.map(candidateRecord), mock: designed.mock });
      const w = designed.winner;
      if (designed.status === 'made' && w?.svg) {
        try {
          const entry = await registerGeneratedCostume(deps.db, deps.storage, channelId, {
            key,
            name: design.name,
            svg: w.svg,
            topic: ask.theme,
            providerCallIds: designed.providerCallIds,
            costUsd: designed.costUsd,
            judgeNotes: w.verdict?.notes ?? [],
            requestedFor: ask.requestedFor,
            mock: designed.mock,
            generator: w.designer,
            scores: w.verdict ? { ...w.verdict.scores, mean: w.score ?? 0 } : null,
            brief: { name: design.name, setting: design.setting, theme: ask.theme },
          });
          const file = await readBrandSvg(deps.db, deps.storage, channelId, entry.role, `"${entry.key}" costume`, true);
          const svg = 'svg' in file ? file.svg : w.svg;
          return { svg, key: entry.key, design: designed, record: { ...record, key: entry.key, source: 'designed', winner: w.label, note: `${designed.reason}; $${designed.costUsd.toFixed(3)} of its $${cap.toFixed(2)} cap; saved to the library awaiting the owner` } };
        } catch (err) {
          notes.push(`The design passed but could not be saved (${(err instanceof Error ? err.message : String(err)).slice(0, 200)})`);
        }
      } else notes.push(designed.reason);
    }
  } else if (design) notes.push('The channel designs no costumes (its setting: the library only)');
  // The fallback: the library piece the Packager named, if the library has it and the owner has not removed it.
  const entry = ask.fallback ? library.find((e) => e.key === ask.fallback) : undefined;
  if (ask.fallback && !entry) notes.push(`The library has no costume "${ask.fallback}"`);
  else if (entry?.status === 'removed') notes.push(`The owner removed the costume "${entry.key}": it is never drawn again`);
  else if (entry) {
    const file = await readBrandSvg(deps.db, deps.storage, channelId, entry.role, `"${entry.key}" costume`, true);
    if ('svg' in file) return { svg: file.svg, key: entry.key, design: designed, record: { ...record, key: entry.key, source: 'library', note: [...notes, `the library's ${entry.key} instead`].join('; ') } };
    notes.push(file.reason);
  }
  return { svg: null, key: null, design: designed, record: { ...record, costUsd: roundUsd(record.costUsd), note: [...notes, 'drawn without a costume'].join('; ') } };
}
