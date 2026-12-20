import { orderMasterReportSchema, type StudioMaster } from '@docengine/core';
import type { BillingDelivery, Tx } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { Bundle, packageTitle, prepareOrderPackage } from './billing-delivery-bundle.ts';
import { Digest, proveMaster, sendMaster, sidecar } from './billing-delivery-bytes.ts';
import type { AppContainer } from './container.ts';
import { studioUser } from './studio-auth.ts';
import { verifyNativeSelection } from './order-native.ts';
import { assetSelect, eligible, unavailable } from './studio-review-delivery.ts';

type Container = Pick<AppContainer, 'db' | 'providers' | 'env'>;
type Master = Omit<StudioMaster, 'kind'> & { kind: 'episode' | 'film' | 'sample' | 'rehearsal' | 'commission' };
const BASE = '/api/billing/orders/:id';
const Id = z.object({ id: z.uuid() });
const Version = Id.extend({ version: z.coerce.number().int().positive().max(2147483647) });
const Selection = z.strictObject({
  kind: z.enum(['film', 'episode', 'sample', 'rehearsal', 'commission']), id: z.uuid(), assetId: z.uuid(),
  sizeBytes: z.string().regex(/^[1-9]\d{0,18}$/), checksum: Digest,
});
type Selection = z.infer<typeof Selection>;
const SampleResult = z.object({ assetId: z.uuid(), sampleId: z.uuid(), report: z.object({ checksPassed: z.literal(true) }) });
const SampleInput = z.object({ renderId: z.uuid(), sample: z.object({ channelId: z.uuid() }) });
const denied = () => new DomainError('Private order access denied.', 403, 'FORBIDDEN');
const attachmentStates = ['IN_PROGRESS', 'REVISION_REQUESTED'];

function actor(c: Container, req: FastifyRequest, ownerOnly = false) {
  const user = studioUser(req);
  if (c.env.STUDIO_AUTH !== 'accounts' || c.env.STUDIO_KIND !== 'customer' || c.env.STUDIO_BILLING === 'off'
    || !user || (user.role !== 'OWNER' && (ownerOnly || user.role !== 'CLIENT'))) throw denied();
  return user.role === 'OWNER' ? undefined : user.id;
}

async function orderFor(db: Tx, id: string, states: string[], memberId?: string) {
  const order = await db.billingOrder.findFirst({
    where: {
      id, ...(memberId ? { memberId } : {}), status: { in: states }, cancelledAt: null,
      member: { active: true, role: 'CLIENT', OR: [{ billingProfile: null }, { billingProfile: { closingAt: null, closedAt: null } }] },
    },
    select: { id: true, kind: true, previewVersion: true, approvedVersion: true, status: true },
  });
  if (!order) throw new NotFoundError('Order', id);
  return order;
}

// Channel samples are archived fixture projects by design. Only successful sample jobs can supply them,
// never a sound preview, a loose media ID or one segment of an episode.
async function samples(db: Tx, jobId?: string): Promise<Master[]> {
  const sampleJob = { type: 'ANIMATION_RENDER', status: 'SUCCEEDED', completedAt: { not: null }, input: { path: ['sample', 'channelId'], string_starts_with: '' } } as const;
  const jobs = await db.job.findMany({
    where: {
      ...sampleJob, ...(jobId ? { id: jobId } : {}), project: { episodeId: null, frameOf: null, channel: { internal: false } },
    },
    select: {
      id: true, input: true, result: true, completedAt: true, projectId: true,
      project: { select: {
        title: true, channel: { select: { name: true, id: true } },
        jobs: { where: sampleJob, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true }, take: 1 },
      } },
    }, take: 100, orderBy: { completedAt: 'desc' },
  });
  const choices = jobs.flatMap((job) => {
    const input = SampleInput.safeParse(job.input);
    const result = SampleResult.safeParse(job.result);
    if (!input.success || !result.success || job.project.jobs[0]?.id !== job.id || job.project.channel?.id !== input.data.sample.channelId
      || input.data.renderId !== result.data.sampleId) return [];
    return [{ job, result: result.data }];
  });
  if (!choices.length) return [];
  const files = await db.mediaAsset.findMany({
    where: { id: { in: choices.map(({ result }) => result.assetId) }, kind: 'VIDEO_CLIP', mimeType: 'video/mp4' },
    select: { ...assetSelect, projectId: true, metadata: true },
  });
  return choices.flatMap(({ job, result }) => {
    const asset = files.find((f) => f.id === result.assetId && f.projectId === job.projectId);
    if (!asset?.durationMs || !asset.sizeBytes || !asset.checksumSha256 || !Digest.safeParse(asset.checksumSha256).success
      || !z.object({ sampleId: z.literal(result.sampleId) }).safeParse(asset.metadata).success) return [];
    return [{
      kind: 'sample', id: job.id, assetId: asset.id, checksum: asset.checksumSha256, sizeBytes: String(asset.sizeBytes), mock: asset.isMock,
      title: job.project.title, version: 1, channel: job.project.channel!.name, durationMs: asset.durationMs, finishedAt: job.completedAt!.toISOString(),
    }];
  });
}

async function candidates(db: Tx, kind: string, only?: Selection) {
  const targets = only ? [{ cutId: only.kind === 'episode' ? only.id : null, renderId: only.kind === 'film' ? only.id : null }] : undefined;
  // Includes eligible masters already approved for studio delivery. Purchases use their own immutable grant.
  const all: Master[] = only?.kind === 'sample' ? [] : [...(await eligible(db, targets)).values()].map((s) => s.master);
  if (kind === 'SAMPLE' && (!only || only.kind === 'sample')) all.push(...await samples(db, only?.id));
  return all.filter((m) => kind === 'SAMPLE' ? m.kind !== 'episode' && Math.abs(m.durationMs - 30_000) <= 5_000
    : kind === 'EPISODE' && m.kind !== 'sample');
}

async function current(db: Tx, orderId: string, kind: string, input: Selection): Promise<Master> {
  // A managed master can never be attached to another client's manual order,
  // even before its first preview has been installed.
  const asset = await db.mediaAsset.findUnique({ where: { id: input.assetId } });
  if (!asset) throw unavailable();
  const run = await db.orderProduction.findFirst({ where: { OR: [
    { assetId: input.assetId }, ...(asset.projectId ? [{ projectId: asset.projectId }] : []),
  ] } });
  if (run && (run.orderId !== orderId || run.assetId !== input.assetId || !['QA', 'REVIEW'].includes(run.state))) throw unavailable();
  if (input.kind === 'rehearsal') {
    const meta = z.object({ rehearsal: z.literal(true), runId: z.uuid(), orderId: z.uuid(), version: z.int() }).safeParse(asset.metadata);
    if (!run || run.mode !== 'rehearsal' || input.id !== run.id || !meta.success || meta.data.runId !== run.id
      || meta.data.orderId !== orderId || meta.data.version !== run.version || asset.provider !== 'order-rehearsal' || !asset.isMock
      || !asset.durationMs || asset.mimeType !== 'video/mp4' || asset.checksumSha256 !== input.checksum || String(asset.sizeBytes) !== input.sizeBytes) throw unavailable();
    return { ...input, title: 'Test video', channel: 'Rehearsal', mock: true, durationMs: asset.durationMs, version: run.version, finishedAt: asset.createdAt.toISOString() };
  }
  if (input.kind === 'commission') {
    const proof = z.object({
      sample: z.literal(true), runId: z.uuid(), orderId: z.uuid(), version: z.int(),
      qa: z.object({ passed: z.literal(true), model: z.string().min(1), checksum: Digest, frames: z.literal(6) }),
    }).safeParse(asset.metadata);
    if (!run || kind !== 'SAMPLE' || run.mode !== 'native' || input.id !== run.id || !proof.success ||
        proof.data.runId !== run.id || proof.data.orderId !== orderId || proof.data.version !== run.version ||
        !run.projectId || asset.projectId !== run.projectId || asset.provider !== 'order-sample' || asset.isMock ||
        !asset.durationMs || Math.abs(asset.durationMs - 30000) > 5000 || asset.kind !== 'VIDEO_CLIP' ||
        asset.mimeType !== 'video/mp4' || asset.checksumSha256 !== input.checksum ||
        proof.data.qa.checksum !== input.checksum || String(asset.sizeBytes) !== input.sizeBytes) throw unavailable();
    return { ...input, title: 'Personalised sample', channel: 'Studio', mock: false, durationMs: asset.durationMs,
      version: run.version, finishedAt: asset.createdAt.toISOString() };
  }
  if (asset.provider === 'order-rehearsal' || asset.provider?.startsWith('order-sample')) throw unavailable();
  if (run) {
    if (input.kind !== 'film' || run.mode !== 'native' || !run.projectId || asset.projectId !== run.projectId || asset.isMock) throw unavailable();
    await verifyNativeSelection(db, run.projectId, input.id);
  }
  const choice = (await candidates(db, kind, input)).find((m) => m.kind === input.kind && m.id === input.id
    && m.assetId === input.assetId && m.checksum === input.checksum && m.sizeBytes === input.sizeBytes);
  if (!choice) throw unavailable();
  return choice;
}

type Prepared = { orderId: string; version: number; bundle: Bundle };

/** Expensive storage work belongs outside the order transaction. No rendering, publishing or customer billing here. */
export async function prepareDelivery(c: Container, orderId: string, body: unknown): Promise<Prepared> {
  const input = Selection.parse(body);
  const order = await orderFor(c.db, orderId, attachmentStates);
  const selected = await current(c.db, order.id, order.kind, input);
  const asset = await c.db.mediaAsset.findUniqueOrThrow({
    where: { id: selected.assetId }, select: { projectId: true, metadata: true, storageKey: true },
  });
  const record = await c.db.billingOrder.findUniqueOrThrow({ where: { id: order.id } });
  const automated = record.fulfillmentMode ? record : undefined;
  const { master, extras } = await prepareOrderPackage(c.db, c.providers.storage, selected, asset, automated);
  const { durationMs, mock } = selected;
  const title = automated ? packageTitle(extras) : selected.title;
  return { orderId, version: (order.previewVersion ?? 0) + 1, bundle: { title, durationMs, mock, master, extras } };
}

/** Called with the order locked. An asset, including an identical re-upload, belongs to one revision only. */
export async function attachDelivery(tx: Tx, orderId: string, body: unknown, prepared: Prepared) {
  const input = Selection.parse(body);
  const order = await orderFor(tx, orderId, attachmentStates);
  const { version, bundle } = prepared;
  const file = bundle.master;
  if (prepared.orderId !== orderId || version !== (order.previewVersion ?? 0) + 1 || file.id !== input.assetId
    || file.checksum !== input.checksum || String(file.size) !== input.sizeBytes) throw unavailable();
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${'delivery/' + file.checksum}, 0))`;
  const claimed = await tx.billingDelivery.findFirst({ where: { OR: [{ assetId: file.id }, { checksum: file.checksum }] }, select: { id: true } });
  if (claimed) throw new ConflictError('This file was already assigned. Choose a new version.');
  await current(tx, order.id, order.kind, input);
  await checkAsset(tx, file);
  await tx.billingDelivery.create({ data: {
    orderId, version, kind: input.kind, sourceId: input.id, assetId: file.id, checksum: file.checksum, sizeBytes: BigInt(file.size),
    snapshot: bundle,
  } });
  return { version };
}

async function checkAsset(db: Tx, file: Bundle['master']) {
  const asset = await db.mediaAsset.findFirst({
    where: { id: file.id, storageKey: file.key, mimeType: 'video/mp4', checksumSha256: file.checksum, sizeBytes: BigInt(file.size) },
    select: { id: true },
  });
  if (!asset) throw unavailable();
}

async function opened(db: Tx, row: BillingDelivery, pendingKind?: string) {
  const { master, ...rest } = Bundle.parse(row.snapshot);
  if (row.assetId !== master.id || row.checksum !== master.checksum || row.sizeBytes !== BigInt(master.size)) throw unavailable();
  await checkAsset(db, master);
  // A completed purchase stays pinned to its approved bytes after later productions supersede it.
  if (pendingKind) await current(db, row.orderId, pendingKind, Selection.parse({
    id: row.sourceId, kind: row.kind, assetId: row.assetId, checksum: row.checksum, sizeBytes: String(row.sizeBytes),
  }));
  return { master, ...rest };
}

// The worker needs the prior checked version while the buyer has no preview
// access. Keep this separate from HTTP resolution and bind both records to
// this order, version and rehearsal production before returning a file key.
export async function previousRehearsal(db: Tx, orderId: string, version: number, seconds: number) {
  const where = { orderId_version: { orderId, version } };
  const row = await db.billingDelivery.findUnique({ where });
  const run = await db.orderProduction.findUnique({ where });
  if (!row || !run || row.kind !== 'rehearsal' || run.state !== 'REVIEW' || run.mode !== 'rehearsal' ||
    run.id !== row.sourceId || run.assetId !== row.assetId || !run.quality ||
    row.sizeBytes <= 0n || row.sizeBytes >= 256n * 1024n * 1024n) throw unavailable();
  const bundle = await opened(db, row, 'EPISODE');
  if (!bundle.mock || bundle.durationMs !== seconds * 1000) throw unavailable();
  return bundle.master;
}

async function resolve(db: Tx, id: string, version: number, preview: boolean, memberId?: string) {
  const order = await orderFor(db, id, preview ? ['IN_REVIEW', 'DELIVERED'] : ['DELIVERED'], memberId);
  const pending = order.status === 'IN_REVIEW';
  if ((pending ? order.previewVersion : order.approvedVersion) !== version) throw new NotFoundError('Order version', String(version));
  const row = await db.billingDelivery.findUnique({ where: { orderId_version: { orderId: id, version } } });
  if (!row) throw unavailable();
  return opened(db, row, pending ? order.kind : undefined);
}

export async function verifyPreview(c: Container, id: string, version: number, memberId: string) {
  const bundle = await resolve(c.db, id, version, true, memberId);
  await proveMaster(c.providers.storage, bundle.master);
  for (const extra of bundle.extras) {
    const f = extra.content;
    if (typeof f !== 'string') await sidecar(c.providers.storage, f.key, f.size, f.checksum);
  }
}

export async function approveDelivery(tx: Tx, id: string, version: number) {
  const order = await orderFor(tx, id, ['IN_REVIEW']);
  if (order.previewVersion !== version) throw unavailable();
  await resolve(tx, id, version, true);
}

export function billingDeliveryRoutes(app: FastifyInstance, c: Container) {
  const { db, providers } = c;
  app.get(BASE + '/masters', async (req, reply) => {
    actor(c, req, true);
    const { id } = Id.parse(req.params);
    const order = await orderFor(db, id, attachmentStates);
    if (await db.orderProduction.count({ where: { orderId: id } })) throw new ConflictError('This order is managed by the production worker.');
    const all = await candidates(db, order.kind);
    const privateFiles = await db.mediaAsset.findMany({ where: {
      id: { in: all.map(m => m.assetId) },
      projectId: { in: (await db.orderProduction.findMany({ where: { projectId: { not: null } }, select: { projectId: true } })).map(row => row.projectId!) },
    }, select: { id: true } });
    const options = all.filter(m => !privateFiles.some(file => file.id === m.assetId));
    const used = await db.billingDelivery.findMany({
      where: { OR: [{ assetId: { in: options.map((m) => m.assetId) } }, { checksum: { in: options.map((m) => m.checksum) } }] },
      select: { assetId: true, checksum: true },
    });
    reply.header('cache-control', 'private, no-store');
    return options.filter((m) => !used.some((u) => u.assetId === m.assetId || u.checksum === m.checksum))
      .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? '')).slice(0, 100);
  });

  // Use the same authorisation and pinned version as the private player.
  // Do not tell a different buyer whether a quality receipt even exists.
  app.get(BASE + '/master-check/:version', async (req, reply) => {
    const memberId = actor(c, req);
    const { id, version } = Version.parse(req.params);
    const { master, mock, durationMs } = await resolve(db, id, version, true, memberId);
    const run = await db.orderProduction.findUnique({ where: { orderId_version: { orderId: id, version } } });
    reply.header('cache-control', 'private, no-store');
    if (!run || !['REVIEW', 'DELIVERED'].includes(run.state) || run.assetId !== master.id ||
      (mock ? run.mode !== 'rehearsal' : run.mode !== 'native')) return { report: null };
    const binding = z.object({ checksum: Digest, sizeBytes: z.int().positive() }).safeParse(run.quality);
    const report = orderMasterReportSchema.safeParse(run.quality);
    if (!binding.success || !report.success || binding.data.checksum !== master.checksum ||
      binding.data.sizeBytes !== master.size || Math.abs(report.data.durationMs - durationMs) > 150) return { report: null };
    // The schema projects only technical measurements, never the checksum,
    // project ID, storage key, provider data, or the raw FFmpeg output.
    return { report: report.data };
  });

  app.get(BASE + '/preview/:version/master', async (req, reply) => {
    const memberId = actor(c, req);
    const { id, version } = Version.parse(req.params);
    const { master } = await resolve(db, id, version, true, memberId);
    reply.header('cache-control', 'private, no-store');
    return sendMaster(req, reply, providers.storage, master);
  });

  app.get(BASE + '/delivery/:version', async (req, reply) => {
    const memberId = actor(c, req);
    const { id, version } = Version.parse(req.params);
    const { title, durationMs, mock, extras } = await resolve(db, id, version, false, memberId);
    reply.header('cache-control', 'private, no-store');
    const files = [{ name: 'master', label: 'MP4 video' }, ...extras.map(({ name, label }) => ({ name, label }))];
    return { title, durationMs, mock, version, files };
  });

  app.get(BASE + '/delivery/:version/:name', async (req, reply) => {
    const memberId = actor(c, req);
    const { id, version, name } = Version.extend({ name: z.string() }).parse(req.params);
    const { master, mock, extras } = await resolve(db, id, version, false, memberId);
    reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff');
    const filename = (mock ? 'mock-' : '') + 'order-' + id + '-v' + version + '-';
    if (name === 'master') return sendMaster(req, reply, providers.storage, master, filename + 'master.mp4');
    const extra = extras.find((f) => f.name === name);
    if (!extra) throw new NotFoundError('Order file', name);
    const f = extra.content;
    const data = typeof f === 'string' ? Buffer.from(f) : (await sidecar(providers.storage, f.key, f.size, f.checksum)).data;
    return reply.type(extra.type).header('content-disposition', 'attachment; filename="' + filename + name + '.' + extra.extension + '"').send(data);
  });
}
