import { randomUUID } from 'node:crypto';
import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import type { Database } from '@docengine/database';
import { ALL_MOCK, MockStorageProvider, ProviderError, createProviders, type AIProvider, type ImageRequest, type ObjectGenerationRequest, type ObjectGenerationResult, type ProviderSet } from '@docengine/providers';
import sharp from 'sharp';
import type { EffectiveGuide } from '../channel/service.ts';
import type { CallProvider } from '../ledger.ts';
import { RECHECK_TASK } from './qa.ts';
import { CastLibrary } from './service.ts';

/**
 * For tests: one channel's cast library over an in-memory db (no database), MOCK pictures and storage, and a scripted
 * vision model in place of the asset QA and the re-check.
 */

export const CHANNEL_ID = '0193f6a0-0000-7000-8000-000000000001';

/** A re-check's scripted answer: as it is, a ProviderError to throw, or made from the call's image labels and request. */
export type RecheckScript = Record<string, unknown> | ProviderError | ((labels: string[], user: string) => Record<string, unknown> | ProviderError);

/**
 * Answers the asset QA from a queue of verdicts (the last repeats), recording what it was shown. The re-check of
 * approved people (task RECHECK_TASK) is answered from its own queue, `rechecks` (the last repeats), as scripted: no
 * verdict fields are merged into it, and a ProviderError is thrown.
 */
export class ScriptedVision implements AIProvider {
  readonly info: AIProvider['info'] = { kind: 'AI', name: 'fake-vision', mock: false, rates: [{ provider: 'fake-vision', unit: 'INPUT_TOKENS', usdPerUnit: 1e-6 }, { provider: 'fake-vision', unit: 'OUTPUT_TOKENS', usdPerUnit: 5e-6 }] };
  seen: { task: string; user: string; system: string; labels: string[]; images: Uint8Array[] }[] = [];
  constructor(
    public verdicts: Record<string, unknown>[],
    public rechecks: RecheckScript[] = [],
  ) {}
  async generateText(): Promise<never> {
    throw new ProviderError('fake-vision', 'not used', false);
  }
  async generateObject<T>(req: ObjectGenerationRequest<T>): Promise<ObjectGenerationResult<T>> {
    const images = req.messages[0]?.images ?? [];
    const labels = images.map((i) => i.label ?? '');
    const user = String(req.messages[0]?.content ?? '');
    this.seen.push({ task: req.task, user, system: req.system ?? '', labels, images: images.map((i) => i.data as Uint8Array) });
    const meta = { provider: 'fake-vision', model: 'fake', mock: false, usage: [{ unit: 'INPUT_TOKENS' as const, quantity: 6000 }, { unit: 'OUTPUT_TOKENS' as const, quantity: 200 }] };
    if (req.task === RECHECK_TASK) {
      const script = this.rechecks.length > 1 ? this.rechecks.shift()! : this.rechecks[0];
      if (!script) throw new Error('no re-check answer scripted');
      const r = typeof script === 'function' ? script(labels, user) : script;
      if (r instanceof ProviderError) throw r;
      return { object: req.schema.parse(r), meta };
    }
    const v = this.verdicts.length > 1 ? this.verdicts.shift()! : this.verdicts[0]!;
    const pass = { singleFigure: true, fullBody: true, plainWhiteBackground: true, matchesStyleAnchor: true, periodAppropriate: true, noText: true, keyoutClean: true, sameCharacter: true, resemblesPresenter: false, rightPlace: null, matchesProportions: true, drawingDefects: [], parts: null, offBrief: [], otherThings: [], objectDefects: [], issues: [] };
    return { object: req.schema.parse({ ...pass, ...v }), meta };
  }
}

type Row = Record<string, unknown> & { id: string };

/** The library's rows in memory: only what the cast library reads and writes for characters and poses. */
export function memoryDb() {
  const assets = new Map<string, Row>();
  const characters = new Map<string, Row>();
  const poses = new Map<string, Row>();
  const stamp = () => ({ createdAt: new Date(), updatedAt: new Date() });
  const find = (rows: Map<string, Row>, where: Record<string, unknown>): Row | null => {
    if (typeof where.id === 'string') return rows.get(where.id) ?? null;
    // A compound key ({ channelId_key: { channelId, key } }): every one of its fields matches.
    const by = Object.values(where)[0] as Record<string, unknown> | undefined;
    return by ? ([...rows.values()].find((r) => Object.entries(by).every(([k, v]) => r[k] === v)) ?? null) : null;
  };
  const table = (rows: Map<string, Row>, include?: (row: Row) => Row) => ({
    findUnique: async ({ where, include: inc }: { where: Record<string, unknown>; include?: unknown }) => {
      const row = find(rows, where);
      return row && inc && include ? include(row) : row;
    },
    findUniqueOrThrow: async ({ where }: { where: Record<string, unknown> }) => {
      const row = find(rows, where);
      if (!row) throw new Error('no such row');
      return row;
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const row = { id: randomUUID(), ...stamp(), ...data } as Row;
      rows.set(row.id, row);
      return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = { ...rows.get(where.id)!, ...data, updatedAt: new Date() } as Row;
      rows.set(row.id, row);
      return row;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      let count = 0;
      for (const row of rows.values()) {
        if (!Object.entries(where).every(([k, v]) => row[k] === v)) continue;
        Object.assign(row, data);
        count++;
      }
      return { count };
    },
  });
  const db = {
    channel: { findUnique: async ({ where }: { where: { id?: string } }) => (where.id === CHANNEL_ID ? { id: CHANNEL_ID, slug: 'say-what' } : null) },
    mediaAsset: table(assets),
    castCharacter: table(characters, (row) => ({ ...row, baseOriginalAsset: assets.get(row.baseOriginalAssetId as string)!, baseAsset: assets.get(row.baseAssetId as string)! })),
    castPose: table(poses, (row) => ({ ...row, spriteAsset: assets.get(row.spriteAssetId as string)! })),
    providerCall: { updateMany: async () => ({ count: 0 }) },
  };
  return { db: db as unknown as Database, assets, characters, poses };
}

/** A simple figure on white, as an anchor is. */
async function anchorPicture(): Promise<Uint8Array> {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#fff"/><circle cx="128" cy="80" r="60" fill="#f4c" stroke="#000" stroke-width="4"/><rect x="118" y="140" width="20" height="90" fill="#69c" stroke="#000" stroke-width="4"/></svg>';
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

export interface Ledger {
  slot: string;
  request: Record<string, unknown>;
}

/** One channel's library over the memory db: the channel's guide with its two anchors, the mock pictures, the scripted QA. */
export async function library(o: { channel?: 'say-what' | 'history'; verdicts: Record<string, unknown>[]; rechecks?: RecheckScript[]; budget?: (slot: 'image' | 'ai', n: number) => boolean; memory?: Awaited<ReturnType<typeof world>>; rejectedBefore?: Date }) {
  const w = o.memory ?? (await world(o.channel ?? 'say-what'));
  const ai = new ScriptedVision(o.verdicts, o.rechecks ?? []);
  const base = createProviders(ALL_MOCK);
  const requests: ImageRequest[] = [];
  const image = Object.assign(Object.create(Object.getPrototypeOf(base.image)), base.image) as typeof base.image;
  image.generate = (req) => {
    requests.push(req);
    return base.image.generate(req);
  };
  const providers: ProviderSet = { ...base, storage: w.storage, ai, image };
  const ledger: Ledger[] = [];
  const call = (async (slot, _operation, fn, opts) => {
    ledger.push({ slot, request: (opts?.request ?? {}) as Record<string, unknown> });
    return fn();
  }) as CallProvider;
  const asked = { image: 0, ai: 0 };
  const budget = async (slot: 'image' | 'ai') => (o.budget ? o.budget(slot, ++asked[slot]) : true);
  const lib = await CastLibrary.forChannel({ db: w.memory.db, providers, callProvider: call, budget, guide: w.guide, period: 'Stockholm, 2009', ...(o.rejectedBefore ? { rejectedBefore: o.rejectedBefore } : {}) }, CHANNEL_ID);
  return { lib, ai, requests, ledger, asked, memory: w.memory, storage: w.storage, guide: w.guide };
}

/** A channel's guide (version 3) with its two anchors stored, over a fresh memory db. */
export async function world(channel: 'say-what' | 'history') {
  const memory = memoryDb();
  const storage = new MockStorageProvider();
  const ids = { character: randomUUID(), set: randomUUID() };
  for (const id of [ids.character, ids.set]) {
    const storageKey = `anchors/${id}.png`;
    await storage.put(storageKey, await anchorPicture(), { contentType: 'image/png' });
    await memory.db.mediaAsset.create({ data: { id, storageKey } as never });
  }
  const content = channel === 'say-what' ? ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide())) : historyEconomicsGuide('2026-12-01T00:00:00.000Z');
  const guide: EffectiveGuide = { channelId: CHANNEL_ID, channelSlug: channel, guideId: randomUUID(), version: 3, content: { ...content, visualStyle: { ...content.visualStyle, anchors: ids, modernAnchors: { character: null, set: null } } } };
  return { memory, storage, guide };
}
