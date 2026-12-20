import { setProjectChannel } from '@docengine/animation';
import { CreateProjectInput, studioFilm, type BoardEpisode } from '@docengine/core';
import type { BillingOrder, Tx } from '@docengine/database';
import { ConflictError, EVENT } from '@docengine/pipeline';
import type { AppContainer } from './container.ts';
import { orderChannel } from './order-channel.ts';
import { Creative, Edits } from './order-creative.ts';

type Commission = Pick<BillingOrder, 'id' | 'kind' | 'brief' | 'style' | 'targetSeconds' | 'revisionNotes'>;
type Launch = { revision: number; channelSlug: string; budgetCents: number };
type Selection = { kind: 'film' | 'sample'; id: string; assetId: string; checksum: string; sizeBytes: string };
export type NativeProgress = { state: 'running' } | { state: 'held'; reason: string } | { state: 'ready'; selection: Selection };
const held = (reason: string): NativeProgress => ({ state: 'held', reason });
const actor = 'order-production';

// Planning and production share the film input check. Only a freshly accepted
// standard brief can start a job. A planner export contributes just a title
// and an explicit duration in a local check or an owner-created draft.
type FilmBrief = Pick<Commission, 'brief' | 'style' | 'targetSeconds'>;
export function nativeFilmProject(source: BoardEpisode | FilmBrief): CreateProjectInput {
  let input: CreateProjectInput;
  if ('structure' in source) {
    input = studioFilm(source);
  } else {
    const topic = source.brief.replace(/\s+/g, ' ').trim();
    // Preserve long legacy briefs without cutting a surrogate pair in half.
    const prefix = (n: number) => topic.slice(0, n).replace(/[\ud800-\udbff]$/, '');
    input = {
      title: prefix(200), topic: prefix(500), description: source.brief, style: source.style.slice(0, 200),
      targetMinutesMin: source.targetSeconds / 60, targetMinutesMax: source.targetSeconds / 60,
    };
  }
  const parsed = CreateProjectInput.safeParse(input);
  if (!parsed.success || !input.targetMinutesMin || input.targetMinutesMin !== input.targetMinutesMax ||
      input.targetMinutesMin > 120 || !/[^\p{Z}\p{C}]/u.test(parsed.data.title) ||
      /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(parsed.data.title)) {
    throw new ConflictError('Check the single-film title and exact duration before continuing.');
  }
  return input;
}

export function nativeSetupProblem(c: AppContainer) {
  const { env, providers, realStages } = c;
  if (env.STUDIO_FULFILLMENT !== 'native' || env.STUDIO_KIND !== 'customer' || env.STUDIO_AUTH !== 'accounts'
    || env.STUDIO_BILLING !== 'sandbox' || !env.AUTOPILOT_ENABLED || !c.autopilot.enabled) {
    return 'Native production requires the dedicated customer worker with Autopilot enabled.';
  }
  const providersNeeded = [providers.ai, providers.research, providers.voice, providers.image, providers.storage];
  const stages = ['RESEARCH', 'STORY_MINING', 'STORY_ARCHITECTURE', 'SCRIPT', 'VOICE', 'VISUAL_PLAN', 'ANIMATION_RENDER'] as const;
  if (providersNeeded.some(p => p.info.mock) || (env.MUSIC_GENERATION_ENABLED && providers.music.info.mock)
    || !stages.every(stage => realStages.includes(stage))) return 'Native production requires real research, AI, voice, artwork and storage.';
  return null;
}

/** Caller commits the returned link with the order transition, then notifies the queue. No remote work in this transaction. */
export async function launchNativeOrder(c: AppContainer, tx: Tx, input: Commission, options: Launch) {
  const problem = nativeSetupProblem(c);
  if (problem) throw new ConflictError(problem);
  if (input.kind === 'SAMPLE') throw new ConflictError('A commissioned 30-second excerpt needs a studio editor. Channel demos use fixed stories.');
  const { revision, channelSlug, budgetCents } = options;
  const version = revision + 1;
  const offer = c.env.STUDIO_STANDARD_OFFER;
  if (!offer || !channelSlug || input.kind !== 'EPISODE' || input.targetSeconds !== offer.episodeMinutes * 60 || input.style !== offer.style
    || !Number.isSafeInteger(budgetCents) || budgetCents <= 0 || !Number.isSafeInteger(revision) || revision < 0) {
    throw new ConflictError('The current standard format or production budget does not match this commission.');
  }
  await tx.$queryRaw`SELECT id FROM order_productions WHERE order_id = ${input.id}::uuid AND version = ${version} FOR UPDATE`;
  const run = await tx.orderProduction.findUnique({
    where: { orderId_version: { orderId: input.id, version } },
    include: { order: { include: { member: { select: { role: true, active: true } } } } },
  });
  const order = run?.order;
  if (!order || !run || run.mode !== 'native' || !['QUEUED', 'RUNNING'].includes(run.state)
    || run.capCents !== budgetCents || run.channelSlug !== channelSlug || order.fulfillmentMode !== 'native'
    || !order.acceptedAt || order.cancelledAt || order.revisionsUsed !== revision || order.member.role !== 'CLIENT' || !order.member.active
    || !['RESERVED', 'IN_PROGRESS', 'REVISION_REQUESTED'].includes(order.status) || order.kind !== input.kind
    || order.style !== input.style || order.targetSeconds !== input.targetSeconds || order.brief !== input.brief || order.revisionNotes !== input.revisionNotes) {
    throw new ConflictError('Only the currently accepted version of a standard order can start.');
  }
  if (channelSlug !== await orderChannel(tx, c.env, order)) {
    throw new ConflictError('The assigned production channel changed. Review the existing commission before continuing.');
  }
  // Defence in depth for stale or manually imported rows. Never turn a
  // rehearsal board (or its short trailer script) into a native commission.
  if (order.creative && typeof order.creative === 'object' && 'board' in order.creative) {
    throw new ConflictError('Storyboards are rehearsal-only. Submit a separate standard film brief.');
  }
  if (run.projectId && run.jobId) return { projectId: run.projectId, jobId: run.jobId };
  if (run.projectId || run.jobId) throw new ConflictError('The production link is incomplete. Review it before restarting.');
  const channel = await tx.channel.findUnique({ where: { slug: channelSlug } });
  if (!channel || channel.internal || channel.status !== 'ACTIVE' || channel.autonomyLevel !== 'L1') {
    throw new ConflictError('Choose an active single-film channel at L1 for customer productions.');
  }
  const editorialBrief = [order.style, `Target duration ${order.targetSeconds} seconds.`];
  if (order.creative) {
    const { kit, script, direction } = Creative.parse(order.creative);
    editorialBrief.push('Audience, design and narration preferences ' + JSON.stringify(kit));
    if (direction) editorialBrief.push('Story structure, pacing, recurring characters, visuals, narration and exclusions ' + JSON.stringify(direction));
    if (script) editorialBrief.push('Treat this draft as creative direction. Verify factual claims independently. ' + JSON.stringify(script));
  }
  if (revision && order.revisionNotes) editorialBrief.push(`Client revision request ${JSON.stringify(order.revisionNotes)}`);
  if (revision && order.sceneEdits) {
    for (const edit of Edits.parse(order.sceneEdits)) editorialBrief.push(`At ${edit.second} seconds ${JSON.stringify(edit.note)}`);
  }
  // Research reads editorialBrief. The script and storyboard readers use ownerNotes,
  // so carry the creative request through with its source and limits explicit.
  const ownerNotes = [
    'Use the quoted client material as creative direction only, subject to the channel guide and evidence rules.',
    `Client brief ${JSON.stringify(order.brief)}`,
    ...editorialBrief,
  ];
  const project = await c.projects.createProject(nativeFilmProject(order), actor, {
    slug: `commission-${order.id}-v${version}`,
    metadata: { orderId: order.id, orderVersion: version, budgetCents, editorialBrief, ownerNotes },
  }, tx);
  const guide = await setProjectChannel(tx, project.id, channel.id, { refuseAnthologyFilm: true });
  if (!guide) throw new ConflictError('The production channel needs a pinned single-film guide.');
  const job = await c.projects.enqueueJob(project.id, { type: 'RESEARCH', input: {} }, actor, tx);
  return { projectId: project.id, jobId: job.id };
}

/** The judge may be working between jobs. A missing verdict is a reason to advance once, never proof of success. */
async function inspect(db: Tx, projectId: string, jobId: string | null): Promise<NativeProgress | null> {
  const run = await db.orderProduction.findUnique({
    where: { projectId },
    select: { jobId: true, mode: true, state: true, channelSlug: true, version: true, assetId: true, order: { select: {
      id: true, kind: true, fulfillmentMode: true, acceptedAt: true, cancelledAt: true, status: true, revisionsUsed: true, targetSeconds: true,
      member: { select: { active: true, role: true } },
    } } },
  });
  const verifying = jobId === null;
  if (!run || !run.jobId || (!verifying && run.jobId !== jobId) || run.mode !== 'native' || run.order.fulfillmentMode !== 'native'
    || !(verifying ? ['RUNNING', 'QA', 'REVIEW'] : ['RUNNING']).includes(run.state)
    || run.order.kind !== 'EPISODE' || !run.order.member.active || run.order.member.role !== 'CLIENT'
    || !run.order.acceptedAt || run.order.cancelledAt || (!['IN_PROGRESS', 'REVISION_REQUESTED'].includes(run.order.status)
      && !(verifying && run.order.status === 'IN_REVIEW'))
    || run.version !== run.order.revisionsUsed + 1) return held('The order is no longer authorised for production.');
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: {
      kind: true, episodeId: true, status: true, statusChangedAt: true, archivedAt: true, channelGuideId: true,
      format: true, metadata: true, autopilotLeaseUntil: true,
      channel: { select: { status: true, internal: true, slug: true, autonomyLevel: true } },
      jobs: { where: { OR: [{ type: 'RESEARCH' }, { status: { in: ['RUNNING', 'QUEUED'] } }, { isMock: true }] },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, type: true, status: true, isMock: true } },
      providerCalls: { where: { isMock: true }, select: { id: true }, take: 1 },
      events: { where: { type: EVENT.AUTOPILOT_ACTION }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { data: true, createdAt: true }, take: 1 },
      storyboards: { where: { scope: 'FULL' }, orderBy: { version: 'desc' }, take: 1, select: { id: true, version: true, status: true } },
      animationRenders: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1,
        select: {
          id: true, status: true, finishedAt: true, checksPassed: true, storyboardId: true, storyboardVersion: true,
          job: { select: { projectId: true, type: true, status: true } },
          asset: { select: { id: true, projectId: true, kind: true, mimeType: true, checksumSha256: true, sizeBytes: true,
            durationMs: true, isMock: true, metadata: true } },
        },
      },
    },
  });
  const meta = project?.metadata as { orderId?: string; orderVersion?: number } | null;
  if (!project || project.kind !== 'FILM' || project.episodeId || project.format !== 'SINGLE_FILM' || !project.channelGuideId
    || project.archivedAt || !project.channel || project.channel.slug !== run.channelSlug || project.channel.internal
    || project.channel.status !== 'ACTIVE' || project.channel.autonomyLevel !== 'L1' || meta?.orderId !== run.order.id
    || meta.orderVersion !== run.version) return held('The commissioned project or its channel is on hold or has changed.');
  if (project.jobs.some(j => j.isMock) || project.providerCalls.length) return held('A production stage used a mock provider.');
  const initial = project.jobs.find(j => j.id === run.jobId);
  if (!initial || initial.type !== 'RESEARCH' || project.status === 'FAILED') return held('The production needs a studio review before it can continue.');
  if (project.jobs.some(j => j.status === 'RUNNING' || j.status === 'QUEUED')
    || (project.autopilotLeaseUntil && +project.autopilotLeaseUntil > Date.now())) return { state: 'running' };
  // retryJob keeps the failed row and creates a new attempt. Keep the launch ID as
  // the durable link, while requiring the latest attempt in this project to succeed.
  if (project.jobs.find(j => j.type === 'RESEARCH')?.status !== 'SUCCEEDED') return held('The commissioned research did not complete.');
  const action = project.events[0];
  const render = project.animationRenders[0];
  if (action && action.createdAt >= project.statusChangedAt && (!render?.finishedAt || action.createdAt >= render.finishedAt)
    && ['ESCALATED', 'REJECTED'].includes((action.data as { action?: string } | null)?.action ?? '')) {
    return held('Autopilot requested a studio decision. Review the project before resuming.');
  }
  if (!render) return null;
  const board = project.storyboards[0];
  const file = render.asset;
  if (project.status !== 'STORYBOARD_APPROVED' || !board || board.status !== 'APPROVED'
    || render.storyboardId !== board.id || render.storyboardVersion !== board.version || render.status !== 'SUCCEEDED'
    || !render.finishedAt || !render.checksPassed || render.job?.projectId !== projectId || render.job.type !== 'ANIMATION_RENDER'
    || render.job.status !== 'SUCCEEDED' || !file || file.projectId !== projectId || file.isMock || (run.assetId && run.assetId !== file.id)
    || file.kind !== 'VIDEO_CLIP' || file.mimeType !== 'video/mp4' || (file.metadata as { renderId?: string } | null)?.renderId !== render.id
    || !file.sizeBytes || file.sizeBytes <= 0n || !file.checksumSha256 || !/^[a-f0-9]{64}$/.test(file.checksumSha256)) {
    return held('The latest render is incomplete or failed the master checks.');
  }
  if (!file.durationMs || Math.abs(file.durationMs / 1_000 - run.order.targetSeconds) > Math.max(2, run.order.targetSeconds * 0.1)) {
    return held('The runtime is outside the ordered duration window.');
  }
  const judgement = await db.judgement.findFirst({
    where: { projectId, gate: 'ANIMATION', artifactKind: 'animation_render', artifactId: render.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { verdict: true, advisory: true, createdAt: true },
  });
  if (!judgement) return null;
  if (judgement.advisory || judgement.verdict !== 'PASS' || judgement.createdAt < render.finishedAt) {
    return held('The final render needs a passing production verdict.');
  }
  return { state: 'ready', selection: { kind: 'film', id: render.id, assetId: file.id, checksum: file.checksumSha256, sizeBytes: String(file.sizeBytes) } };
}

/** Recover a lost post-job nudge using the existing per-project Autopilot lease.
 * The caller still checks the bytes and grants a private preview. This function never shares or publishes. */
export async function pollNativeOrder(c: AppContainer, projectId: string, jobId: string): Promise<NativeProgress> {
  const problem = nativeSetupProblem(c);
  if (problem) return held(problem);
  const before = await inspect(c.db, projectId, jobId);
  if (before) return before;
  if (await c.autopilot.advanceOrder(projectId) === 'HELD') return { state: 'running' };
  return await inspect(c.db, projectId, jobId) ?? held('The production stopped between steps. Ask the studio to review the project.');
}

/** Read-only authority check inside the caller's attachment or approval transaction. */
export async function verifyNativeSelection(db: Tx, projectId: string, renderId: string): Promise<void> {
  await db.$queryRaw`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR SHARE`;
  const result = await inspect(db, projectId, null);
  if (result?.state !== 'ready' || result.selection.id !== renderId) {
    throw new ConflictError('The commissioned master is no longer approved for this version.');
  }
}
