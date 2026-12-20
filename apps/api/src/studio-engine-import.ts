import { createHash } from 'node:crypto';
import { channelConfigById } from '@docengine/channel';
import {
  EPISODE_ESCALATED, EpisodeEscalatedData, holdReasonOf, parseStudioEnginePlan, scaledEpisodeCapUsd,
  scaledRuntimeWindow, studioEnginePlan, studioPitch, type StudioEngineDestination, type StudioEnginePreview,
} from '@docengine/core';
import type { Prisma, Tx } from '@docengine/database';
import { ConflictError, DomainError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppContainer } from './container.ts';
import { nativeFilmProject } from './order-native.ts';
import { studioUser } from './studio-auth.ts';

const request = z.strictObject({
  plan: z.unknown(), channelId: z.uuid().toLowerCase(), capCents: z.int().min(100).max(100_000).optional(),
});
const confirmed = request.extend({ digest: z.string().regex(/^[a-f0-9]{64}$/), confirm: z.literal(true) });
const invalid = () => new DomainError('Use a titles-only engine plan and a supported production limit.', 400, 'INVALID_PLAN');
const forbidden = () => new DomainError('Sign in as the current studio owner to continue.', 403, 'FORBIDDEN');
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function destination(projectId: string, episodeId: string | null): StudioEngineDestination {
  return episodeId ? { kind: 'anthology', id: episodeId, href: '/episodes/' + episodeId }
    : { kind: 'film', id: projectId, href: '/projects/' + projectId };
}

// The owner accepts a portable outline, never authority from a customer order.
// Resume uses this same check inside the transaction releasing the Director.
export async function requireEngineOwner(tx: Tx, c: AppContainer, req: FastifyRequest) {
  const user = studioUser(req);
  const { env } = c;
  if (user?.role !== 'OWNER' || env.STUDIO_AUTH !== 'accounts' || env.STUDIO_KIND !== 'owner' ||
    env.STUDIO_BILLING !== 'off' || env.STUDIO_STOREFRONT !== 'closed' || env.STUDIO_FULFILLMENT !== 'off') throw forbidden();
  const owner = await tx.$queryRaw<{ id: string }[]>`
    SELECT m.id FROM studio_members m, studio_binding b
    WHERE m.id = ${user.id}::uuid AND m.active AND m.role = 'OWNER'
      AND b.slot = 1 AND b.kind = 'owner' AND b.accounts AND b.workspace_id = ${env.STUDIO_ID}
      AND b.billing_mode IS NULL AND b.fulfillment_mode IS NULL
    FOR SHARE OF m, b`;
  if (!owner.length) throw forbidden();
  return user.id;
}

function readPlan(payload: unknown) {
  try { return parseStudioEnginePlan(payload); } catch { throw invalid(); }
}

async function review(tx: Tx, c: AppContainer, owner: string, input: z.infer<typeof request>, lock: boolean) {
  const { channelId, capCents } = input;
  const episode = readPlan(input.plan);
  const plan = studioEnginePlan(episode);
  const anthology = plan.structure === 'anthology';
  if (anthology !== (capCents !== undefined)) throw invalid();
  if (anthology && !c.episodes) throw new ConflictError('Enable anthology episodes in this owner studio before importing a series.');
  // Serialize simultaneous imports, including different caps for the same
  // file. A caller that waited here sees the winner's receipt on the next read.
  if (lock) await tx.$queryRaw`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
  const channel = await tx.channel.findUnique({ where: { id: channelId }, select: { id: true, name: true, internal: true, status: true } });
  if (!channel || channel.internal || channel.status !== 'ACTIVE') throw new ConflictError('Choose an active production channel.');
  const { guide, profile, format } = await channelConfigById(tx, channelId);
  if (!guide || anthology !== (format.key === 'ANTHOLOGY')) {
    throw new ConflictError('Choose a channel with a current guide that matches the format of the plan.');
  }
  const planKey = hash([channelId, plan]);
  const receipt = await tx.studioEngineImport.findUnique({
    where: { planKey }, select: { digest: true, project: { select: { id: true, episodeId: true } } },
  });
  const existing = receipt ? destination(receipt.project.id, receipt.project.episodeId) : null;
  let effective: number | null = null;
  if (anthology) {
    const count = plan.parts.length;
    if (!format.stories || count > format.stories.max) throw new ConflictError('This story count exceeds the channel guide.');
    const range = scaledRuntimeWindow(format, count);
    if (plan.minutes < range.min || plan.minutes > range.max) throw new ConflictError(`Choose a runtime of ${range.min} to ${range.max} minutes for this story count.`);
    const ceiling = scaledEpisodeCapUsd(profile.production.episodeCapUsd, format, count, capCents! / 100);
    if (!ceiling || ceiling < 1) throw new ConflictError('Review the episode budget in this channel’s guide.');
    effective = Math.round(ceiling * 100);
    if (!existing && await tx.episode.count({ where: { channelId, status: { in: ['PITCHING', 'PITCHED'] } } })) {
      throw new ConflictError('Decide the open pitch on this channel before importing another one.');
    }
  } else {
    nativeFilmProject(episode);
  }
  // Bind a confirmation to this owner, guide, exact timing, and both the
  // submitted and effective limits. An order price never sets a budget.
  const digest = hash(['engine-plan.v1', c.env.STUDIO_ID, owner, planKey, channel.name, guide.id, guide.version, capCents ?? null, effective]);
  if (lock && receipt && receipt.digest !== digest) {
    throw new ConflictError('This plan was imported under different settings. Check the existing draft.');
  }
  const preview: StudioEnginePreview = {
    digest, plan, channel: { id: channelId, name: channel.name, guideVersion: guide.version }, capCents: effective, existing,
  };
  return { preview, episode, planKey, guideId: guide.id, language: profile.identity.language };
}

async function createDraft(tx: Tx, c: AppContainer, owner: string, input: z.infer<typeof confirmed>) {
  const { preview, episode, planKey, guideId, language } = await review(tx, c, owner, input, true);
  if (preview.digest !== input.digest) throw new ConflictError('The plan, owner or channel settings changed. Review the plan again.');
  if (preview.existing) return preview.existing;
  const actor = 'member:' + owner;
  const seconds = preview.plan.parts.map(part => part.seconds);
  let projectId: string;
  let episodeId: string | null = null;
  if (preview.plan.structure === 'single') {
    const film = await c.projects.createProject({ ...nativeFilmProject(episode), masterLanguage: language }, actor, {
      channelId: input.channelId, channelGuideId: guideId,
    }, tx);
    projectId = film.id;
  } else {
    const pitch = await c.episodes!.pitch(input.channelId, actor, {
      ...studioPitch(episode, input.capCents!),
      brief: 'Requested story durations in seconds, in the supplied order: ' + seconds.join(', ') + '.',
    }, tx);
    if (pitch.channelGuideId !== guideId || Math.round(pitch.episodeCapUsd * 100) !== preview.capCents) {
      throw new ConflictError('The episode settings changed. Review the plan again.');
    }
    episodeId = pitch.id;
    projectId = pitch.frameProjectId;
    // A normal pitch is runnable as soon as it commits. Pin this one behind
    // an explicit owner decision before the scheduler can see it.
    const message = 'Review the imported titles and budget before starting paid discovery.';
    const event = await tx.projectEvent.create({ data: {
      projectId, type: EPISODE_ESCALATED, message,
      data: EpisodeEscalatedData.parse({
        episodeId, status: 'PITCHING', kind: 'pitch', code: 'engine-plan', key: 'engine-plan:' + planKey,
        message, choices: [{ action: 'CONTINUE', label: 'Start discovery' }],
      }) as Prisma.InputJsonValue,
    } });
    await tx.episode.update({ where: { id: episodeId }, data: { holdReason: holdReasonOf('pitch', message), heldAt: event.createdAt } });
  }
  await tx.studioEngineImport.create({ data: { planKey, digest: preview.digest, projectId, seconds } });
  return destination(projectId, episodeId);
}

export function registerEngineImport(app: FastifyInstance, c: AppContainer) {
  for (const step of ['preview', 'import'] as const) {
    app.post('/api/studio/engine-plan/' + step, { bodyLimit: 16_384 }, async req => {
      const user = studioUser(req);
      if (user?.role !== 'OWNER' || req.headers['x-studio-member'] !== user.id) throw forbidden();
      return c.db.$transaction(async tx => {
        const owner = await requireEngineOwner(tx, c, req);
        if (step === 'preview') return (await review(tx, c, owner, request.parse(req.body), false)).preview;
        return createDraft(tx, c, owner, confirmed.parse(req.body));
      });
    });
  }
}
