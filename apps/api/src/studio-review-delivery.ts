import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudioCutLabel, StudioDeliveryView, StudioMaster, StudioReviewPage } from '@docengine/core';
import type { Prisma, Tx } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import { fileStorage } from '@docengine/providers';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf } from './auth.ts';
import type { AppContainer } from './container.ts';
import { studioUser } from './studio-auth.ts';
import { filmLabel, filmSelect, finished, finishedFilm, label, labelSelect } from './studio-review-versions.ts';

const BASE = '/api/studio/reviews/deliveries';
const Id = z.object({ id: z.uuid() });
const Page = z.object({ before: z.uuid().optional() });
const Approve = z.strictObject({
  id: z.uuid(), kind: z.enum(['episode', 'film']), assetId: z.uuid(),
  checksum: z.string().regex(/^[a-f0-9]{64}$/), sizeBytes: z.string().regex(/^[1-9]\d{0,18}$/),
});
type Container = Pick<AppContainer, 'db' | 'providers' | 'env'>;
type Target = { cutId: string | null; renderId: string | null };
type Source = { master: StudioMaster; key: string };
export const assetSelect = { id: true, storageKey: true, sizeBytes: true, checksumSha256: true, durationMs: true, isMock: true } satisfies Prisma.MediaAssetSelect;
export const unavailable = () => new ConflictError('This master changed or is unavailable. Refresh to check the latest version.');

function authorize(c: Container, req: FastifyRequest, ownerOnly = false) {
  const role = c.env.STUDIO_AUTH === 'legacy' ? 'OWNER' : studioUser(req)?.role;
  if (role !== 'OWNER' && (ownerOnly || role !== 'PRODUCER')) throw new DomainError('Delivery access denied.', 403, 'FORBIDDEN');
  // Basic-auth dashboards also need protection against cross-site form submissions.
  if (!['GET', 'HEAD'].includes(req.method) && (req.headers['x-studio-action'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site')) {
    throw new DomainError('Invalid studio request.', 403, 'FORBIDDEN');
  }
  return actorOf(req);
}

// Storage can be slow. A member removed or demoted during that wait cannot complete the request.
async function recheckMember(db: Tx, req: FastifyRequest) {
  const member = studioUser(req);
  if (member && !(await db.studioMember.findFirst({
    where: { id: member.id, active: true, role: member.role }, select: { id: true },
  }))) throw new DomainError('Delivery access changed.', 403, 'FORBIDDEN');
}

function matches(source: Source | undefined, expected: { assetId: string; checksum: string; sizeBytes: bigint | string }): source is Source {
  const file = source?.master;
  return !!file && file.assetId === expected.assetId && file.checksum === expected.checksum && file.sizeBytes === String(expected.sizeBytes);
}

/** Every approval and download checks the specific version again. Revisions never inherit approval. */
export async function eligible(db: Tx, targets?: Target[]) {
  if (targets?.length === 0) return new Map<string, Source>();
  const cutIds = targets?.flatMap((t) => t.cutId ? [t.cutId] : []);
  const renderIds = targets?.flatMap((t) => t.renderId ? [t.renderId] : []);
  const [cuts, films] = await Promise.all([
    db.episodeCut.findMany({
      where: {
        ...finished, ...(cutIds ? { id: { in: cutIds } } : {}),
        episode: { status: { in: ['AWAITING_APPROVAL', 'APPROVED', 'PUBLISHED'] }, holdReason: null, frame: { archivedAt: null } },
        qaReportId: { not: null }, finalJudgementId: { not: null },
      },
      select: {
        id: true, ...labelSelect, orderVersion: true, qaReportId: true, finalJudgementId: true,
        asset: { select: assetSelect },
        episode: { select: { ...labelSelect.episode.select, orderVersion: true, cuts: { orderBy: { version: 'desc' }, take: 1, select: { id: true } } } },
      },
      orderBy: { finishedAt: 'desc' }, take: 100,
    }),
    db.animationRender.findMany({
      where: { ...finishedFilm, ...(renderIds ? { id: { in: renderIds } } : {}), checksPassed: true },
      select: {
        id: true, ...filmSelect, asset: { select: assetSelect },
        project: { select: { ...filmSelect.project.select, animationRenders: {
          where: { status: 'SUCCEEDED', storyboard: { scope: 'FULL' } }, select: { id: true },
          orderBy: [{ storyboardVersion: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: 1,
        } } },
      },
      orderBy: { finishedAt: 'desc' }, take: 100,
    }),
  ]);
  const [reports, judgements] = await Promise.all([
    db.qaReport.findMany({ where: { id: { in: cuts.map((cut) => cut.qaReportId!) }, hasBlockingErrors: false }, select: { id: true, episodeCutId: true } }),
    db.judgement.findMany({ where: { id: { in: cuts.map((cut) => cut.finalJudgementId!) }, gate: 'EPISODE_FINAL', verdict: 'PASS' }, select: { id: true, artifactId: true } }),
  ]);
  const sources = new Map<string, Source>();
  function include(id: string, asset: Prisma.MediaAssetGetPayload<{ select: typeof assetSelect }> | null, info: StudioCutLabel) {
    if (!asset?.sizeBytes || asset.sizeBytes < 0n || !asset.checksumSha256 || !/^[a-f0-9]{64}$/.test(asset.checksumSha256)) return;
    const master = { ...info, id, assetId: asset.id, checksum: asset.checksumSha256, sizeBytes: String(asset.sizeBytes), mock: asset.isMock };
    sources.set(info.kind + '/' + id, { master, key: asset.storageKey });
  }
  for (const cut of cuts) {
    if (cut.id !== cut.episode.cuts[0]?.id || cut.orderVersion !== cut.episode.orderVersion) continue;
    if (!reports.some((r) => r.id === cut.qaReportId && r.episodeCutId === cut.id)) continue;
    if (!judgements.some((j) => j.id === cut.finalJudgementId && j.artifactId === cut.id)) continue;
    include(cut.id, cut.asset, label(cut));
  }
  for (const film of films) if (film.id === film.project.animationRenders[0]?.id) include(film.id, film.asset, filmLabel(film));
  return sources;
}

const targetKey = (row: Target) => row.cutId ? 'episode/' + row.cutId : 'film/' + row.renderId;

async function approved(db: Tx, id: string) {
  const row = await db.studioDelivery.findFirst({ where: { id, withdrawnAt: null } });
  if (!row) throw new NotFoundError('Delivery', id);
  const source = (await eligible(db, [row])).get(targetKey(row));
  if (!matches(source, row)) throw unavailable();
  return source;
}

export function studioDeliveryRoutes(app: FastifyInstance, c: Container) {
  const { db, providers } = c;
  app.get(BASE + '/options', async (req, reply): Promise<StudioMaster[]> => {
    authorize(c, req, true);
    reply.header('cache-control', 'private, no-store');
    const sources = await eligible(db);
    const items = [...sources.values()].map((s) => s.master);
    const active = await db.studioDelivery.findMany({
      where: { withdrawnAt: null, OR: items.map((m) => m.kind === 'film' ? { renderId: m.id } : { cutId: m.id }) },
      select: { cutId: true, renderId: true },
    });
    const granted = new Set(active.map(targetKey));
    return items.filter((m) => !granted.has(m.kind + '/' + m.id)).sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!)).slice(0, 100);
  });

  app.get(BASE, async (req, reply): Promise<StudioReviewPage<StudioDeliveryView>> => {
    authorize(c, req);
    reply.header('cache-control', 'private, no-store');
    const { before } = Page.parse(req.query);
    const rows = await db.studioDelivery.findMany({
      where: { withdrawnAt: null, ...(before ? { id: { lt: before } } : {}) },
      orderBy: { id: 'desc' }, take: 51, include: { cut: { select: labelSelect }, render: { select: filmSelect } },
    });
    const sources = await eligible(db, rows);
    const items = rows.slice(0, 50).map((row) => {
      const source = sources.get(targetKey(row));
      return {
        id: row.id, ...(row.cut ? label(row.cut) : filmLabel(row.render!)),
        approvedAt: row.approvedAt.toISOString(), sizeBytes: String(row.sizeBytes),
        available: matches(source, row), mock: source?.master.mock ?? false,
      };
    });
    return { items, before: rows.length > 50 ? rows[49]!.id : null };
  });

  app.post(BASE, async (req) => {
    const approvedBy = authorize(c, req, true);
    const input = Approve.parse(req.body);
    const target = input.kind === 'film' ? { renderId: input.id, cutId: null } : { cutId: input.id, renderId: null };
    const source = (await eligible(db, [target])).get(targetKey(target));
    if (!matches(source, input)) throw unavailable();
    const head = await providers.storage.head(source.key).catch(() => null);
    if (!head || String(head.size) !== input.sizeBytes) throw unavailable();
    return db.$transaction(async (tx) => {
      // Serialise only grants for this version. Never hold a database lock while reading storage.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${targetKey(target)}, 0))`;
      const current = (await eligible(tx, [target])).get(targetKey(target));
      if (!matches(current, input) || current.key !== source.key) throw unavailable();
      await recheckMember(tx, req);
      const active = await tx.studioDelivery.findFirst({ where: { ...target, withdrawnAt: null } });
      if (active) {
        if (!matches(current, active)) throw new ConflictError('Withdraw the earlier approval first.');
        return { id: active.id };
      }
      return tx.studioDelivery.create({
        data: { ...target, approvedBy, assetId: input.assetId, checksum: input.checksum, sizeBytes: BigInt(input.sizeBytes) },
        select: { id: true },
      });
    });
  });

  app.delete(BASE + '/:id', async (req, reply) => {
    const withdrawnBy = authorize(c, req, true);
    const { id } = Id.parse(req.params);
    await db.studioDelivery.updateMany({ where: { id, withdrawnAt: null }, data: { withdrawnAt: new Date(), withdrawnBy } });
    return reply.code(204).send();
  });

  // A private export is a single verified attachment. Never point to an unverified raw media URL.
  let downloading = false;
  app.get(BASE + '/:id/master', { exposeHeadRoute: false }, async (req, reply) => {
    authorize(c, req);
    const { id } = Id.parse(req.params);
    const { master, key } = await approved(db, id);
    if (downloading) throw new DomainError('Another master is downloading. Try again shortly.', 429, 'DOWNLOAD_BUSY');
    downloading = true;
    const abort = new AbortController();
    reply.raw.once('close', () => abort.abort());
    let dir: string | undefined;
    let streaming = false;
    const cleanup = async () => {
      if (dir) await rm(dir, { recursive: true, force: true }).catch((err) => req.log.warn({ err }, 'Could not remove private export'));
      downloading = false;
    };
    try {
      // Keep large masters off the JS heap and verify the actual bytes before sending any of them.
      dir = await mkdtemp(join(tmpdir(), 'studio-delivery-'));
      const path = join(dir, 'master.mp4');
      const { signal } = abort;
      await fileStorage(providers.storage).getToFile(key, path, { signal }).catch(() => { throw unavailable(); });
      if (String((await stat(path)).size) !== master.sizeBytes) throw unavailable();
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
      if (hash.digest('hex') !== master.checksum) throw unavailable();
      // A withdrawal, revision or replaced file during staging invalidates this request too.
      const again = await approved(db, id);
      if (again.key !== key || !matches(again, master)) throw unavailable();
      await recheckMember(db, req);
      signal.throwIfAborted();
      const file = createReadStream(path, { signal });
      file.once('close', () => { void cleanup(); });
      streaming = true;
      return reply.header('cache-control', 'private, no-store').header('content-length', master.sizeBytes)
        .header('content-disposition', 'attachment; filename="' + (master.mock ? 'mock-' : '') + master.kind + '-v' + master.version + '-' + id + '.mp4"')
        .type('video/mp4').send(file);
    } finally {
      if (!streaming) await cleanup();
    }
  });
}
