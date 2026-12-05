import { createHash, randomUUID } from 'node:crypto';
import { SAMPLE_BLOCKING_JOBS, findChannel, getEffectiveGuide, libraryCaller } from '@docengine/animation';
import { generatedCostumeKey, costumeLibrary, registerGeneratedCostume } from '@docengine/channel';
import { roundUsd } from '@docengine/core';
import type { Channel, Database, Prisma, Project, Tx } from '@docengine/database';
import {
  COSTUME_BAR,
  COSTUME_DESIGNERS,
  COSTUME_RUBRIC,
  PREVIEW_COSTUME_CAP_USD,
  candidateRecord,
  costumePlan,
  costumePrices,
  designCostume,
  designInputs,
  validateCostumeSvg,
  type CostumeCandidateRecord,
  type CostumeDesigner,
} from '@docengine/judge';
import { ConflictError, DomainError, type ProjectService } from '@docengine/pipeline';
import { buildAssetKey, type ProviderSet } from '@docengine/providers';
import { z } from 'zod';

/**
 * The Costume preview on a channel's Sample page (COSTUME-2): the owner types a topic or a setting (and, if they like,
 * the costume), and the candidates are made with every designer available (drawn and painted), checked by code, scored
 * by the Judge on the rubric, one improved, and shown with their scores, their costs and the one an episode would wear
 * (the best above the bar; none when none clears it). The owner may keep any candidate that passed the checks into the
 * channel's library: it is registered approved ("kept from the Costume preview"), with who kept it and when.
 *
 * This is how real quality is seen: nothing local can judge it. Capped at PREVIEW_COSTUME_CAP_USD (US$0.60) for every
 * call of a preview, priced before each call; recorded in the ledger on the channel's sample project. Made while the
 * request waits (about a minute with real models); one at a time in this process, and not while a sample, a title or
 * thumbnail preview or any render runs (the sample's lock). Refused on a paused or archived channel, and where a real
 * call's files would be kept in memory.
 */

type Db = Database | Tx;

const SAMPLE_LOCK = 'docengine:channel-sample';
const ROLE = 'costume-preview';

export const StartCostumePreviewBody = z.strictObject({
  /** The topic or setting ("the Wall Street crash of 1929"). */
  topic: z.string().trim().min(3, 'Type a topic or a setting').max(160),
  /** The costume, when the owner names it (empty: the designer decides from the topic). */
  costume: z.string().trim().max(100).optional(),
  maxCostUsd: z.number().positive().optional(),
});
export const KeepCostumeBody = z.strictObject({ previewId: z.uuid(), label: z.string().trim().min(1).max(4) });

export type CostumePreviewRefusal = 'BLOCKED' | 'PREVIEW_RUNNING' | 'SAMPLE_RUNNING' | 'OVER_CAP';

export interface CostumePreviewCandidate extends CostumeCandidateRecord {
  /** The sheet the Judge saw (null: it did not pass the checks). */
  sheetUrl: string | null;
  /** The library key it was kept as (null: not kept). */
  kept: string | null;
  canKeep: boolean;
}

export interface CostumePreviewRunView {
  id: string;
  topic: string;
  costume: string | null;
  requestedBy: string;
  createdAt: string;
  spentUsd: number;
  estimateUsd: number | null;
  maxCostUsd: number;
  /** What an episode would wear: the pick's label (null: none cleared the bar, the library piece instead). */
  pick: string | null;
  reason: string;
  unavailable: { designer: CostumeDesigner; reason: string }[];
  mock: boolean;
  candidates: CostumePreviewCandidate[];
}

export interface CostumePreviewView {
  channel: { id: string; slug: string; name: string };
  capUsd: number;
  bar: { min: number; mean: number };
  rubric: Record<string, string>;
  /** Each designer: available, its price before a preview (null: not available or not priced), and why not. */
  designers: { designer: CostumeDesigner; available: boolean; reason: string | null }[];
  estimateUsd: number | null;
  refused: string | null;
  refusedCode: CostumePreviewRefusal | null;
  mock: { ai: boolean; image: boolean; storage: boolean };
  preview: CostumePreviewRunView | null;
}

export interface CostumePreviewDeps {
  db: Database;
  projects: ProjectService;
  providers: ProviderSet;
  /** The drawing's and the Judge's models (the container's configured settings). */
  models: { draw?: string; judge?: string };
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export class CostumePreviewService {
  private running = false;

  constructor(private readonly deps: CostumePreviewDeps) {}

  private sampleProject(db: Db, channelId: string): Promise<Project | null> {
    return db.project.findFirst({ where: { channelId, metadata: { path: ['sample', 'channelId'], equals: channelId } }, orderBy: { createdAt: 'asc' } });
  }

  private async busy(db: Db): Promise<{ code: CostumePreviewRefusal; message: string } | null> {
    if (this.running) return { code: 'PREVIEW_RUNNING', message: 'A costume preview is already being made. Wait for it to finish: one at a time.' };
    const job = await db.job.findFirst({ where: { type: { in: [...SAMPLE_BLOCKING_JOBS] }, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } });
    return job ? { code: 'SAMPLE_RUNNING', message: 'A sample, a preview or a video is being made right now. The costume preview waits until it is done: try again in a moment.' } : null;
  }

  private blocker(channel: Channel): string | null {
    const { providers } = this.deps;
    if (channel.status === 'PAUSED') return `${channel.name} is paused: nothing is made for it, a preview included. Resume the channel first.`;
    if (channel.status === 'ARCHIVED') return `${channel.name} is archived: nothing is made for it.`;
    if ((!providers.ai.info.mock || !providers.image.info.mock) && providers.storage.info.mock) return 'A costume preview with real models needs durable storage, and this server keeps files in memory (they would be lost, and paid for, on a restart).';
    return null;
  }

  /** The designers and the plan's price, for a brief like the one a preview makes. */
  private plan(imageModel: string | null, capUsd: number) {
    const { providers, models } = this.deps;
    const deps = { ai: providers.ai, image: providers.image, models: { ...models, ...(imageModel ? { paint: imageModel } : {}) }, examples: [] };
    const prices = costumePrices(deps, { name: 'a costume', setting: 'a setting', theme: null, key: 'gen-costume' });
    const designers = COSTUME_DESIGNERS.map((designer) => {
      const unit = designer === 'drawn' ? prices.draw : prices.paint;
      return { designer, available: unit !== null, reason: unit === null ? (designer === 'drawn' ? 'the drawing cannot be priced on the configured model' : "the image edit cannot be priced on the channel's image model") : null };
    });
    const plan = costumePlan(prices, designers.filter((d) => d.available).map((d) => d.designer), capUsd, 3);
    return { designers, estimateUsd: plan?.usd ?? null, over: plan ? null : `Not even one candidate per designer fits the $${capUsd.toFixed(2)} cap.` };
  }

  async view(channelRef: string): Promise<CostumePreviewView> {
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const guide = await getEffectiveGuide(db, channel.id);
    const { designers, estimateUsd, over } = this.plan(guide.content.profile.production.imageModel, PREVIEW_COSTUME_CAP_USD);
    const blocked = this.blocker(channel);
    const busy = await this.busy(db);
    const refusal = blocked ? { code: 'BLOCKED' as const, message: blocked } : busy ? busy : over ? { code: 'OVER_CAP' as const, message: over } : null;
    const project = await this.sampleProject(db, channel.id);
    return {
      channel: { id: channel.id, slug: channel.slug, name: channel.name },
      capUsd: PREVIEW_COSTUME_CAP_USD,
      bar: { ...COSTUME_BAR },
      rubric: { ...COSTUME_RUBRIC },
      designers,
      estimateUsd,
      refused: refusal?.message ?? null,
      refusedCode: refusal?.code ?? null,
      mock: { ai: providers.ai.info.mock, image: providers.image.info.mock, storage: providers.storage.info.mock },
      preview: project ? await this.latest(channel.id, project.id) : null,
    };
  }

  /** Makes the candidates with every designer available, while the request waits; the view with the new preview. */
  async start(channelRef: string, raw: unknown, actor: string): Promise<CostumePreviewView> {
    const parsed = StartCostumePreviewBody.safeParse(raw ?? {});
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message ?? 'The request cannot be read', 400, 'BAD_REQUEST');
    const body = parsed.data;
    const capUsd = body.maxCostUsd ?? PREVIEW_COSTUME_CAP_USD;
    if (capUsd > PREVIEW_COSTUME_CAP_USD) throw new DomainError(`A costume preview may spend at most $${PREVIEW_COSTUME_CAP_USD.toFixed(2)}.`, 400, 'CAP_ABOVE_LIMIT');
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const blocked = this.blocker(channel);
    if (blocked) throw new ConflictError(blocked);
    const guide = await getEffectiveGuide(db, channel.id);
    const imageModel = guide.content.profile.production.imageModel;
    const { designers, over } = this.plan(imageModel, capUsd);
    if (over) throw new DomainError(over, 409, 'OVER_CAP');
    const inputs = await designInputs(db, providers.storage, channel.id);
    if ('reason' in inputs) throw new ConflictError(inputs.reason);

    let project: Project;
    try {
      project = await db.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${SAMPLE_LOCK}, 0))`;
          const busy = await this.busy(tx);
          if (busy) throw new DomainError(busy.message, 409, busy.code);
          const made = await this.ensureProject(tx, channel, actor);
          this.running = true;
          return made;
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      this.running = false;
      throw err;
    }
    try {
      const previewId = randomUUID();
      const name = body.costume || `the costume that best says ${body.topic}`;
      const key = generatedCostumeKey(body.costume || body.topic, await costumeLibrary(db, channel.id));
      const r = await designCostume(
        { ai: providers.ai, image: providers.image, call: libraryCaller(db, providers, { projectId: project.id }), models: { ...this.deps.models, ...(imageModel ? { paint: imageModel } : {}) }, ...inputs },
        { name, setting: body.topic, theme: body.topic, key },
        { designers: designers.filter((d) => d.available).map((d) => d.designer), capUsd, seed: Number.parseInt(previewId.slice(0, 8), 16) },
      );
      const isMock = r.mock || providers.storage.info.mock;
      const put = async (kind: 'IMAGE' | 'VECTOR' | 'DOCUMENT', bytes: Uint8Array, mimeType: string, ext: string, metadata: object) => {
        const id = randomUUID();
        const storageKey = buildAssetKey({ projectId: project.id, kind, assetId: id, ext });
        await providers.storage.put(storageKey, bytes, { contentType: mimeType });
        await db.mediaAsset.create({ data: { id, projectId: project.id, kind, storageKey, mimeType, sizeBytes: BigInt(bytes.byteLength), checksumSha256: sha(bytes), provider: 'costume-designer', isMock, metadata: metadata as Prisma.InputJsonValue } });
        return id;
      };
      const candidates: (CostumeCandidateRecord & { sheetAssetId: string | null; svgAssetId: string | null; kept: string | null })[] = [];
      for (const c of r.candidates) {
        const sheetAssetId = c.sheet ? await put('IMAGE', c.sheet, 'image/png', 'png', { role: `${ROLE}-sheet`, previewId, label: c.label }) : null;
        const svgAssetId = c.svg ? await put('VECTOR', new TextEncoder().encode(c.svg), 'image/svg+xml', 'svg', { role: `${ROLE}-file`, previewId, label: c.label, designer: c.designer }) : null;
        candidates.push({ ...candidateRecord(c), sheetAssetId, svgAssetId, kept: null });
      }
      const run = { previewId, topic: body.topic, costume: body.costume ?? null, name, requestedBy: actor, spentUsd: r.costUsd, estimateUsd: r.estimateUsd, capUsd, pick: r.winner?.label ?? null, reason: r.reason, unavailable: r.unavailable, mock: r.mock, providerCallIds: r.providerCallIds, candidates };
      await put('DOCUMENT', new TextEncoder().encode(JSON.stringify(run)), 'application/json', 'json', { role: ROLE, costumePreview: run });
    } finally {
      this.running = false;
    }
    return this.view(channel.id);
  }

  /**
   * The owner keeps a candidate of a preview into the channel's library: registered approved ("kept from the Costume
   * preview"), who kept it and when written on it. Its file is read back by its checksum and checked again first.
   */
  async keep(channelRef: string, raw: unknown, actor: string): Promise<CostumePreviewView> {
    const parsed = KeepCostumeBody.safeParse(raw ?? {});
    if (!parsed.success) throw new DomainError(parsed.error.issues[0]?.message ?? 'The request cannot be read', 400, 'BAD_REQUEST');
    const { previewId, label } = parsed.data;
    const { db, providers } = this.deps;
    const channel = await findChannel(db, channelRef);
    const project = await this.sampleProject(db, channel.id);
    const runRow = project ? await db.mediaAsset.findFirst({ where: { projectId: project.id, AND: [{ metadata: { path: ['role'], equals: ROLE } }, { metadata: { path: ['costumePreview', 'previewId'], equals: previewId } }] } }) : null;
    const run = runRow ? (runRow.metadata as unknown as { costumePreview: RunMeta }).costumePreview : null;
    const candidate = run?.candidates.find((c) => c.label === label) ?? null;
    if (!run || !candidate) throw new DomainError(`No candidate ${label} of that preview (or the preview is not this channel's)`, 404, 'NOT_FOUND');
    if (candidate.kept) throw new ConflictError(`Candidate ${label} is already kept, as ${candidate.kept}`);
    const file = candidate.svgAssetId ? await db.mediaAsset.findUnique({ where: { id: candidate.svgAssetId } }) : null;
    if (!file) throw new ConflictError(`Candidate ${label} did not pass the checks: it cannot be kept`);
    const bytes = await providers.storage.get(file.storageKey);
    if (!bytes || sha(bytes) !== file.checksumSha256) throw new ConflictError(`Candidate ${label}'s file is not the one made (its checksum differs, or it is gone)`);
    const svg = new TextDecoder().decode(bytes);
    const painted = (file.metadata as { designer?: string }).designer === 'painted';
    const v = await validateCostumeSvg(svg, { painted });
    if (!v.ok) throw new ConflictError(`Candidate ${label} no longer passes the checks: ${v.problems.join('; ')}`);
    const name = run.costume || run.topic;
    const key = generatedCostumeKey(name, await costumeLibrary(db, channel.id));
    const entry = await registerGeneratedCostume(db, providers.storage, channel.id, {
      key,
      name,
      svg: svg.replace(/data-costume="[^"]*"/, `data-costume="${key}"`),
      topic: run.topic,
      providerCallIds: run.providerCallIds,
      costUsd: candidate.costUsd,
      judgeNotes: candidate.notes,
      requestedFor: `the Costume preview ${previewId}`,
      mock: file.isMock,
      generator: painted ? 'painted' : 'drawn',
      scores: candidate.scores,
      brief: { topic: run.topic, costume: run.costume },
      keptBy: actor,
    });
    const next = { ...run, candidates: run.candidates.map((c) => (c.label === label ? { ...c, kept: entry.key } : c)) };
    await db.mediaAsset.update({ where: { id: runRow!.id }, data: { metadata: { ...(runRow!.metadata as object), costumePreview: next } as unknown as Prisma.InputJsonValue } });
    return this.view(channel.id);
  }

  private async ensureProject(tx: Tx, channel: Channel, actor: string): Promise<Project> {
    const found = await this.sampleProject(tx, channel.id);
    if (found) return found;
    const made = await this.deps.projects.createProject(
      { title: `${channel.name}: costume preview`, workingTitle: 'A costume preview', topic: `A costume preview of ${channel.name}`, description: `Samples and previews of ${channel.name}, made from the channel page. It is not a video of the channel and needs nothing from you.`, targetMinutesMin: 1, targetMinutesMax: 1 },
      actor,
      { slug: `sample-${channel.slug}`, metadata: { sample: { channelId: channel.id, note: 'Samples and previews of the channel: made from its page, never published, need nothing from the owner' } } },
      tx,
    );
    return tx.project.update({ where: { id: made.id }, data: { channelId: channel.id, archivedAt: new Date() } });
  }

  /** The latest preview of the sample project: its candidates with their sheets, scores and costs, the pick. */
  private async latest(_channelId: string, projectId: string): Promise<CostumePreviewRunView | null> {
    const row = await this.deps.db.mediaAsset.findFirst({ where: { projectId, metadata: { path: ['role'], equals: ROLE } }, orderBy: { createdAt: 'desc' } });
    if (!row) return null;
    const m = (row.metadata as unknown as { costumePreview: RunMeta }).costumePreview;
    return {
      id: m.previewId,
      topic: m.topic,
      costume: m.costume,
      requestedBy: m.requestedBy,
      createdAt: row.createdAt.toISOString(),
      spentUsd: roundUsd(m.spentUsd),
      estimateUsd: m.estimateUsd,
      maxCostUsd: m.capUsd,
      pick: m.pick,
      reason: m.reason,
      unavailable: m.unavailable,
      mock: m.mock,
      candidates: m.candidates.map(({ sheetAssetId, svgAssetId, ...c }) => ({ ...c, sheetUrl: sheetAssetId ? `/api/media/${sheetAssetId}` : null, canKeep: svgAssetId !== null && !c.kept })),
    };
  }
}

/** A preview as its record keeps it. */
interface RunMeta {
  previewId: string;
  topic: string;
  costume: string | null;
  name: string;
  requestedBy: string;
  spentUsd: number;
  estimateUsd: number | null;
  capUsd: number;
  pick: string | null;
  reason: string;
  unavailable: CostumePreviewRunView['unavailable'];
  mock: boolean;
  providerCallIds: string[];
  candidates: (CostumeCandidateRecord & { sheetAssetId: string | null; svgAssetId: string | null; kept: string | null })[];
}
