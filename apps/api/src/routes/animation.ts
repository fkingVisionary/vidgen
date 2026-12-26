import {
  ScriptStyleKeySchema,
  SetChannelEraInput,
  AddGuideRuleInput,
  CastRedrawInput,
  CreateChannelInput,
  GUIDE_RULE_AREAS,
  GuideRuleId,
  HIDDEN_ARCHIVED_HEADER,
  HIDDEN_INTERNAL_HEADER,
  ImportTrackInput,
  RenderAgainRequest,
  SetChannelProfileInput,
  StoryLookChoice,
  aimWords,
  ownerFixes,
  type AnimationEstimateView,
  type AnimationRenderSummaryView,
  type RenderAgainView,
} from '@docengine/core';
import {
  DownloadRefusedError,
  EMPORIUM_ALBUM_NAMES,
  EMPORIUM_PAGE,
  EMPORIUM_TRACKS,
  MAX_TRACK_BYTES,
  TrackImportError,
  addGuideRule,
  askRedraw,
  askedOf,
  channelListFilter,
  createChannel,
  setChannelEra,
  setChannelProfile,
  setScriptStyle,
  addReviewNote,
  convertNoteToRule,
  dismissReviewNote,
  emporiumBytes,
  emporiumFileName,
  emporiumImport,
  findChannel,
  getEffectiveGuide,
  importTrack,
  listReviewNotes,
  setProjectChannel,
  trackEligible,
  triedOf,
} from '@docengine/animation';
import { adoptLatestGuide, isBrandRegistryAsset, projectGuideStatus } from '@docengine/channel';
import { projectCaps, scenesOf, withRenderCap, type ProjectCaps } from '@docengine/judge';
import { APPROVED_WHOLE_BOARD, type MusicTrack, type Prisma, type ReviewNote } from '@docengine/database';
import { ConflictError, DomainError, NotFoundError } from '@docengine/pipeline';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth.ts';
import type { AppContainer } from '../container.ts';
import { sendStored } from '../media.ts';
import { findProject, toJobView } from '../views.ts';

const ProjectParams = z.object({ id: z.string().trim().min(1).max(100) });
const IdParams = z.object({ id: z.uuid() });
const ChannelParams = z.object({ ref: z.string().trim().min(1).max(100) });
const EstimateQuery = z.object({ storyboardId: z.uuid().optional(), v: z.coerce.number().int().min(1).optional() });
const AgainQuery = z.object({ render: z.uuid().optional() });
const LookBody = z.object({ look: StoryLookChoice.nullable() }).strict();
const NoteBody = z.object({ text: z.string().trim().min(1).max(4000) }).strict();
const RuleBody = z.object({ area: z.enum(GUIDE_RULE_AREAS), text: z.string().trim().min(1).max(1000).optional(), id: GuideRuleId.optional() }).strict();
const ChannelBody = z.object({ channel: z.string().trim().min(1).max(100).nullable() }).strict();
const TracksQuery = z.object({ channel: z.string().trim().min(1).max(100).optional() });
/** The licence fields and tags of an uploaded track: JSON in the `meta` query parameter (the body is the audio). */
const UploadQuery = z.object({ meta: z.string().min(2).max(20_000) });

/** Media the dashboard plays or shows same-origin: renders, cast sprites and sets, music. */
const SERVED_KINDS = new Set(['VIDEO_CLIP', 'IMAGE', 'MUSIC', 'RENDER']);

/** A cut's two caption files, by the type each is stored with: the column of the cut that names it. */
const CAPTION_COLUMN: Readonly<Record<string, 'vttAssetId' | 'srtAssetId'>> = { 'text/vtt': 'vttAssetId', 'application/x-subrip': 'srtAssetId' };

/**
 * The two kinds a channel's brand files are stored as, and the one type each is served with. They are served only for
 * a registered brand file (isBrandRegistryAsset: the mascot's vector set, the logos, the brand fonts, which come from
 * the image at seed time); any other vector or font asset stays a 404, as does one stored with another type.
 */
const SVG_TYPE = 'image/svg+xml';
const FONT_TYPES = new Set(['font/ttf', 'font/otf', 'font/woff', 'font/woff2']);
const brandFileType = (asset: { kind: string; mimeType: string; channelId: string | null; projectId: string | null; metadata: unknown }): string | null => {
  const type = asset.mimeType.split(';')[0]!.trim().toLowerCase();
  const allowed = asset.kind === 'VECTOR' ? type === SVG_TYPE : asset.kind === 'FONT' ? FONT_TYPES.has(type) : false;
  return allowed && isBrandRegistryAsset(asset) ? type : null;
};
/**
 * The media route's one rule: the content type an asset is served with, or null when the route refuses it. The route
 * answers by it and the brand board lists by it (routes/brand.ts), so the board names no file this route refuses.
 */
export const servedMediaType = (asset: { kind: string; mimeType: string; channelId: string | null; projectId: string | null; metadata: unknown }): string | null =>
  SERVED_KINDS.has(asset.kind) ? asset.mimeType : brandFileType(asset);
/**
 * What an SVG is served with, in place of the dashboard's policy: opened on its own it is a document, and this lets it
 * load nothing, run nothing (the sandbox) and keep only its own inline styles. In a picture element a browser runs no
 * script either way.
 */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

const trackView = (t: MusicTrack, eligible: boolean | null) => ({
  id: t.id,
  source: t.source,
  sourceKey: t.sourceKey,
  title: t.title,
  artist: t.artist,
  licence: t.licence,
  attribution: t.attribution,
  originUrl: t.originUrl,
  tones: t.tones,
  energy: t.energy,
  instrumentation: t.instrumentation,
  durationMs: t.durationMs,
  loudnessLufs: t.loudnessLufs,
  enabled: t.enabled,
  claimStatus: t.claimStatus,
  assetId: t.assetId,
  url: `/api/media/${t.assetId}`,
  eligible,
  createdAt: t.createdAt.toISOString(),
});

const noteView = (n: ReviewNote) => ({
  id: n.id,
  channelId: n.channelId,
  projectId: n.projectId,
  target: { kind: n.targetKind, ref: n.targetRef },
  text: n.text,
  author: n.author,
  status: n.status,
  ruleId: n.ruleId,
  guideId: n.guideId,
  resolvedBy: n.resolvedBy,
  resolvedAt: n.resolvedAt?.toISOString() ?? null,
  createdAt: n.createdAt.toISOString(),
});

interface EmporiumProgress {
  running: boolean;
  total: number;
  done: number;
  imported: number;
  skipped: number;
  /** The tracks whose download the Emporium's site refused (a bot check answers a server, not a browser). */
  refused: number;
  failed: { key: string; error: string; refused: boolean }[];
  current: string | null;
  /** Why the import stopped before the end (null: it went through the list). */
  stopped: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  startedBy: string | null;
}

/** After this many refused downloads in a row the import stops: the site is refusing the server, and asking again only annoys it. */
const REFUSALS_BEFORE_STOP = 3;

/**
 * The animated render and its library: the estimate of a render of an
 * approved storyboard version, a confirmed render (a paid side job that
 * never moves the project), a project's renders and one render's report;
 * the channel a project belongs to; a channel's style guide, its rules and
 * the review notes that become rules (or are dismissed); the music library
 * (list, a raw audio upload with its licence fields, the Emporium's tracks
 * with their fields for the upload's pick list, the Emporium import)
 * and the cast library; and the media route that serves renders, sprites,
 * sets and tracks same-origin with Range requests.
 */
export async function animationRoutes(app: FastifyInstance, c: AppContainer): Promise<void> {
  const requireProject = async (raw: unknown) => {
    const { id } = ProjectParams.parse(raw);
    const project = await findProject(c.db, id);
    if (!project) throw new NotFoundError('Project', id);
    return project;
  };

  // ── Renders ────────────────────────────────────────────────────────────────

  /** The project's caps: its channel's profile within the platform's ceilings (one that cannot be read refuses: a ChannelConfigError). */
  const capsOf = (projectId: string): Promise<ProjectCaps> => projectCaps(c.db, projectId, { videoUsd: c.env.STUDIO_MAX_VIDEO_COST_USD, animationUsd: c.env.ANIMATION_MAX_COST_USD });

  /** What a render of an approved version would cost (default: the newest approved version), and what would refuse it now. */
  app.get('/api/projects/:id/animation/estimate', async (req): Promise<AnimationEstimateView> => {
    const project = await requireProject(req.params);
    const q = EstimateQuery.parse(req.query ?? {});
    // KI-927: the default is the whole film's version, the one the Autopilot renders; a preview only when named.
    const storyboardId = q.storyboardId ?? (await c.db.storyboard.findFirst({ where: { projectId: project.id, ...APPROVED_WHOLE_BOARD }, orderBy: { version: 'desc' }, select: { id: true } }))?.id;
    if (!storyboardId) throw new ConflictError('The project has no approved storyboard version to render');
    // The channel's cap per render, when lower than the platform's, is the ceiling the form offers and the one a render is held to.
    return withRenderCap(await c.animation.estimate(project.id, storyboardId, q.v), await capsOf(project.id));
  });

  /** NS-2: the look the owner chooses for the story before its first render (null: its time and place decide). */
  app.put('/api/projects/:id/animation/look', async (req) => {
    const project = await requireProject(req.params);
    const { look } = LookBody.parse(req.body ?? {});
    const actor = actorOf(req);
    const chosen = await c.animation.chooseLook(project.id, look, actor);
    req.log.info({ actor, projectId: project.id, look: chosen }, 'story look chosen');
    return { projectId: project.id, look: chosen };
  });

  /**
   * The finished render the owner's words are about: the one named, else the newest of the approved storyboard (the one
   * an episode asks about), else the newest (null: none is finished).
   */
  const watchedRender = async (projectId: string, id: string | undefined): Promise<{ id: string; storyboardId: string } | null> => {
    const newest = (more: Prisma.AnimationRenderWhereInput) =>
      c.db.animationRender.findFirst({
        where: { projectId, status: 'SUCCEEDED', assetId: { not: null }, ...more },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, storyboardId: true },
      });
    if (!id) return (await newest({ storyboard: APPROVED_WHOLE_BOARD })) ?? newest({});
    const named = await newest({ id });
    if (!named) throw new NotFoundError('Finished render', id);
    return named;
  };

  /**
   * KI-984: what a "Fix this" says before it is sent: the finished video with its scenes (`?render=`: another than the
   * newest), what the render again costs and may spend where an episode's budget pays for it, and what the episode does
   * with a new video. It reads only.
   */
  app.get('/api/projects/:id/animation/again', async (req): Promise<RenderAgainView> => {
    const project = await requireProject(req.params);
    const { render } = AgainQuery.parse(req.query ?? {});
    const watched = await watchedRender(project.id, render);
    const fixes = { animation: c.animation, renderCeilingUsd: c.env.ANIMATION_MAX_COST_USD };
    const room = (await c.episodes?.renderAgainRoom(project.id, fixes)) ?? { aboutUsd: null, limitUsd: null, shortUsd: 0, blocked: null };
    return {
      projectId: project.id,
      watched: watched ? { renderId: watched.id, storyboardId: watched.storyboardId, scenes: await scenesOf(c.db, watched.id) } : null,
      ...room,
      episode: (await c.episodes?.videoInEpisode(project.id)) ?? null,
    };
  });

  /**
   * Render an approved version (confirmed, with the most it may spend): 202 with the render and its job. KI-984: with
   * the owner's words on a finished video, they are its fixes (each time and scene they name with its key), and a note
   * on that video; and where the episode has a video of the story, it can be told to use the new one instead. All of
   * it goes with the render's job in one transaction, or none of it does.
   */
  app.post('/api/projects/:id/animation/renders', async (req, reply) => {
    const project = await requireProject(req.params);
    const { words, watchedRenderId, useInEpisode, ...input } = RenderAgainRequest.parse(req.body ?? {});
    const caps = await capsOf(project.id);
    if (caps.animation === 'channel' && input.maxCostUsd > caps.animationUsd) {
      // KI-937: as the owner reads it, in the words of the render's own refusals (RENDER_COST_REFUSALS): no
      // setting's name.
      const money = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);
      throw new ConflictError(`The limit set for this render (${money(input.maxCostUsd)}) is more than the most one render may cost on this channel (${money(caps.animationUsd)}): set it to ${money(caps.animationUsd)} or less`);
    }
    const actor = actorOf(req);
    const watched = words ? await watchedRender(project.id, watchedRenderId) : null;
    if (words && !watched) throw new ConflictError('There is no finished video here for the note to be about yet. Ask for the render without a note');
    // A time and a scene are told with their key only to a render of the same storyboard: another version's are others.
    const scenes = watched?.storyboardId === input.storyboardId ? await scenesOf(c.db, watched.id) : [];
    const { episodes } = c;
    if (useInEpisode && !episodes) throw new ConflictError('Episodes are switched off here, so no episode takes the new video. Nothing was started');
    const { channelId } = project;
    const r = await c.animation.render(project.id, input, actor, {
      ...(words && watched ? { fixes: ownerFixes(aimWords(words, scenes).words) } : {}),
      ...(useInEpisode && episodes ? { before: (tx) => episodes.useNewVideo(tx, project.id, actor) } : {}),
      ...(words && watched && channelId
        ? { after: async (tx) => void (await addReviewNote(tx, channelId, { target: { kind: 'render', ref: watched.id }, text: words, projectId: project.id }, actor)) }
        : {}),
    });
    const how = { fixes: !!words, useInEpisode: !!useInEpisode };
    req.log.info({ actor, projectId: project.id, renderId: r.render.id, storyboardId: input.storyboardId, version: input.version, estimateUsd: r.render.estimateUsd, maxCostUsd: input.maxCostUsd, ...how }, 'animated render requested');
    return reply.code(202).send({ render: r.render, job: toJobView(r.job) });
  });

  /** The project's newest renders, each without its report (the one render shown is read by its id, below). */
  app.get('/api/projects/:id/animation/renders', async (req): Promise<AnimationRenderSummaryView[]> => {
    const project = await requireProject(req.params);
    return c.animation.list(project.id);
  });

  /** One render with its report (and its spec on request: ?spec=true). */
  app.get('/api/animation/renders/:id', async (req) => {
    const { id } = IdParams.parse(req.params);
    const view = await c.animation.get(id);
    const q = z.object({ spec: z.enum(['true', 'false']).optional() }).parse(req.query ?? {});
    if (q.spec !== 'true') return view;
    const row = await c.db.animationRender.findUniqueOrThrow({ where: { id }, select: { spec: true } });
    return { ...view, spec: row.spec };
  });

  /** A person's review note on a render: stored on the project's channel, to become a rule or be dismissed. */
  app.post('/api/animation/renders/:id/notes', async (req, reply) => {
    const { id } = IdParams.parse(req.params);
    const { text } = NoteBody.parse(req.body ?? {});
    const render = await c.db.animationRender.findUnique({ where: { id }, select: { projectId: true, project: { select: { channelId: true } } } });
    if (!render) throw new NotFoundError('Animated render', id);
    if (!render.project.channelId) throw new ConflictError('The project belongs to no channel: a review note becomes a rule of a channel');
    const note = await addReviewNote(c.db, render.project.channelId, { target: { kind: 'render', ref: id }, text, projectId: render.projectId }, actorOf(req));
    return reply.code(201).send(noteView(note));
  });

  app.post('/api/review-notes/:id/rule', async (req) => {
    const { id } = IdParams.parse(req.params);
    const body = RuleBody.parse(req.body ?? {});
    const actor = actorOf(req);
    const r = await convertNoteToRule(c.db, id, { area: body.area, ...(body.text ? { text: body.text } : {}), ...(body.id ? { id: body.id } : {}) }, actor);
    req.log.info({ actor, noteId: id, ruleId: r.rule.id, channelId: r.guide.channelId, guideVersion: r.guide.version }, 'review note made a rule');
    return { note: noteView(r.note), rule: r.rule, guide: r.guide };
  });

  app.post('/api/review-notes/:id/dismiss', async (req) => {
    const { id } = IdParams.parse(req.params);
    return noteView(await dismissReviewNote(c.db, id, actorOf(req)));
  });

  // ── Channels ─────────────────────────────────────────────────────────────

  /**
   * Put the project in a channel (its guide, cast and music profile), or take it out (null). The project is pinned to
   * the channel's newest guide version; once it has a script it cannot move to another channel or leave its own (409).
   */
  app.put('/api/projects/:id/channel', async (req) => {
    const project = await requireProject(req.params);
    const { channel } = ChannelBody.parse(req.body ?? {});
    const actor = actorOf(req);
    const guide = await setProjectChannel(c.db, project.id, channel);
    const now = await c.db.project.findUniqueOrThrow({ where: { id: project.id }, select: { channel: { select: { id: true, slug: true, name: true } } } });
    req.log.info({ actor, projectId: project.id, channel: now.channel?.slug ?? null, guideVersion: guide?.version ?? null }, 'project channel set');
    return { projectId: project.id, channel: now.channel, guide };
  });

  /** The project's channel guide versions: the one it is pinned to, the one its stages read, the channel's newest. */
  app.get('/api/projects/:id/channel-guide', async (req) => projectGuideStatus(c.db, (await requireProject(req.params)).id));

  /** Move the project to its channel's newest guide version (the only way a pinned project's guide changes). */
  app.post('/api/projects/:id/channel-guide/adopt', async (req) => {
    const project = await requireProject(req.params);
    const actor = actorOf(req);
    const adopted = await adoptLatestGuide(c.db, project.id, actor);
    req.log.info({ actor, projectId: project.id, from: adopted.previous?.version ?? null, to: adopted.guide.version, changed: adopted.changed }, 'channel guide adopted');
    return projectGuideStatus(c.db, project.id);
  });

  /**
   * The owner's channels: not archived, not internal. `?include=archived,internal` adds each kind; the two headers
   * count what the list left out (the body stays the array it was).
   */
  app.get('/api/channels', async (req, reply) => {
    const { where, hidden } = await channelListFilter(c.db, req.query);
    void reply.header(HIDDEN_ARCHIVED_HEADER, String(hidden.archived)).header(HIDDEN_INTERNAL_HEADER, String(hidden.internal));
    const channels = await c.db.channel.findMany({ where, orderBy: { name: 'asc' }, include: { guides: { orderBy: { version: 'desc' }, take: 1, select: { version: true } }, _count: { select: { projects: true, characters: true } } } });
    return channels.map((ch) => ({ id: ch.id, slug: ch.slug, name: ch.name, niche: ch.niche, status: ch.status, internal: ch.internal, autonomyLevel: ch.autonomyLevel, voiceProfileFamilyId: ch.voiceProfileFamilyId, targetMinutesMin: ch.targetMinutesMin, targetMinutesMax: ch.targetMinutesMax, guideVersion: ch.guides[0]?.version ?? null, projects: ch._count.projects, characters: ch._count.characters }));
  });

  /**
   * A new channel: its slug, name and niche, and its first guide version — the profile with every creative field
   * stated (NewChannelProfile: never inherited from History & Economics), validated. 201 with the effective guide.
   */
  app.post('/api/channels', async (req, reply) => {
    const input = CreateChannelInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const created = await createChannel(c.db, input, actor);
    req.log.info({ actor, channelId: created.channelId, slug: input.slug, guideVersion: created.version }, 'channel created');
    return reply.code(201).send(created);
  });

  /** A channel's effective style guide (its newest version) with its rules. */
  app.get('/api/channels/:ref/guide', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    return getEffectiveGuide(c.db, ref);
  });

  /** A rule written directly into the guide: a new guide version. */
  app.post('/api/channels/:ref/guide/rules', async (req, reply) => {
    const { ref } = ChannelParams.parse(req.params);
    const input = AddGuideRuleInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const r = await addGuideRule(c.db, ref, input, actor);
    req.log.info({ actor, channelId: r.guide.channelId, ruleId: r.rule.id, guideVersion: r.guide.version }, 'guide rule added');
    return reply.code(201).send(r);
  });

  /** How the channel's videos are written (a new guide version). Videos already scripted keep their script; the next ones follow it. */
  app.put('/api/channels/:ref/guide/script-style', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const { style } = z.object({ style: ScriptStyleKeySchema }).strict().parse(req.body ?? {});
    const actor = actorOf(req);
    const guide = await setScriptStyle(c.db, ref, style, actor);
    req.log.info({ actor, channelId: guide.channelId, style, guideVersion: guide.version }, 'channel script style set');
    return guide;
  });

  /**
   * The channel's story eras (ERA-1): its era policy, a new guide version (null: no setting). The figures' costume
   * follows it. Videos keep the version they are pinned to; the next ideas and pitches read it.
   */
  app.put('/api/channels/:ref/guide/era', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const { era } = SetChannelEraInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const guide = await setChannelEra(c.db, ref, era, actor);
    req.log.info({ actor, channelId: guide.channelId, era, guideVersion: guide.version }, 'channel story eras set');
    return guide;
  });

  /**
   * The channel's profile (a new guide version with the whole profile; its creative fields are stated, never inherited).
   * Videos keep the version they are pinned to. `pending` lists what the profile names that the channel does not have yet.
   */
  app.put('/api/channels/:ref/profile', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const input = SetChannelProfileInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const r = await setChannelProfile(c.db, ref, input, actor, { image: c.providers.image });
    req.log.info({ actor, channelId: r.guide.channelId, guideVersion: r.guide.version, changed: r.changed, pending: r.pending.length }, 'channel profile set');
    return r;
  });

  app.get('/api/channels/:ref/review-notes', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const q = z.object({ all: z.enum(['true', 'false']).optional() }).parse(req.query ?? {});
    const channel = await findChannel(c.db, ref);
    return (await listReviewNotes(c.db, channel.id, { all: q.all === 'true' })).map(noteView);
  });

  /**
   * A drawing asked for again (KI-966): the next render that uses it draws it once more, told the note (null: keep it
   * after all). Nothing is drawn or paid for here, and the render's price counts it before it is confirmed.
   */
  app.post('/api/channels/:ref/cast/redraw', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const input = CastRedrawInput.parse(req.body ?? {});
    const actor = actorOf(req);
    const r = await askRedraw(c.db, ref, input, actor);
    req.log.info({ actor, channel: ref, kind: input.kind, drawing: input.id, asked: input.note !== null }, 'cast drawing asked for again');
    return r;
  });

  /** The channel's cast library: characters with their poses, props and sets, each with its sprite's media URL. */
  app.get('/api/channels/:ref/cast', async (req) => {
    const { ref } = ChannelParams.parse(req.params);
    const channel = await findChannel(c.db, ref);
    const [characters, props, sets] = await Promise.all([
      c.db.castCharacter.findMany({ where: { channelId: channel.id }, orderBy: { key: 'asc' }, include: { poses: { orderBy: { createdAt: 'asc' } } } }),
      c.db.castProp.findMany({ where: { channelId: channel.id }, orderBy: { key: 'asc' } }),
      c.db.castSet.findMany({ where: { channelId: channel.id }, orderBy: { key: 'asc' } }),
    ]);
    const url = (id: string) => `/api/media/${id}`;
    const usd = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    // KI-966: what its owner asked of a drawing, and what came of the last time (without who asked).
    const redraw = (qa: unknown) => {
      const [asked, tried] = [askedOf(qa), triedOf(qa)];
      return { redraw: { asked: asked && { note: asked.note, at: asked.at }, tried: tried && { note: tried.note, at: tried.at, drawn: tried.drawn, ...(tried.refused ? { refused: true } : {}) } } };
    };
    return {
      channel: { id: channel.id, slug: channel.slug, name: channel.name },
      characters: characters.map((ch) => ({
        id: ch.id,
        key: ch.key,
        name: ch.name,
        description: ch.description,
        role: ch.role,
        basis: ch.basis,
        likenessRule: ch.likenessRule,
        nameLabel: ch.nameLabel,
        genericFigure: ch.genericFigure,
        status: ch.status,
        costUsd: usd(ch.costUsd),
        spriteUrl: url(ch.baseAssetId),
        ...redraw(ch.qa),
        poses: ch.poses.map((p) => ({ id: p.id, poseKey: p.poseKey, description: p.description, status: p.status, costUsd: usd(p.costUsd), spriteUrl: url(p.spriteAssetId), ...redraw(p.qa) })),
      })),
      props: props.map((p) => ({ id: p.id, key: p.key, name: p.name, description: p.description, status: p.status, costUsd: usd(p.costUsd), spriteUrl: url(p.spriteAssetId), ...redraw(p.qa) })),
      sets: sets.map((s) => ({ id: s.id, key: s.key, name: s.name, description: s.description, status: s.status, costUsd: usd(s.costUsd), imageUrl: url(s.imageAssetId), ...redraw(s.qa) })),
    };
  });

  // ── Music library ────────────────────────────────────────────────────────

  /** Every library track (with ?channel=ref: whether that channel's tone profile allows it). */
  app.get('/api/music/tracks', async (req) => {
    const q = TracksQuery.parse(req.query ?? {});
    const profile = q.channel ? (await getEffectiveGuide(c.db, q.channel)).content.musicTone : null;
    const tracks = await c.db.musicTrack.findMany({ orderBy: [{ title: 'asc' }, { id: 'asc' }] });
    return tracks.map((t) => trackView(t, profile ? trackEligible(t, profile) : null));
  });

  // The upload's body is the audio file itself (WAV, MP3, FLAC or Ogg; measured with ffmpeg on import).
  app.addContentTypeParser(/^audio\/[a-z0-9.+-]+$/i, { parseAs: 'buffer', bodyLimit: MAX_TRACK_BYTES }, (_req, body, done) => done(null, body));

  /** Import one track: the raw audio as the body, its licence fields and tags as JSON in ?meta= (ImportTrackInput). */
  app.post('/api/music/tracks', { bodyLimit: MAX_TRACK_BYTES }, async (req, reply) => {
    const type = String(req.headers['content-type'] ?? '');
    if (!/^audio\//i.test(type)) throw new DomainError('Upload the audio file itself as the body, with an audio/* content type (WAV, MP3, FLAC or Ogg)', 415, 'UNSUPPORTED_MEDIA_TYPE');
    const { meta } = UploadQuery.parse(req.query ?? {});
    let raw: unknown;
    try {
      raw = JSON.parse(meta);
    } catch {
      throw new DomainError('?meta= must be JSON: the track\'s licence fields and tags', 400, 'BAD_REQUEST');
    }
    const input = ImportTrackInput.parse(raw);
    const body = req.body as Buffer;
    const actor = actorOf(req);
    try {
      const r = await importTrack({ db: c.db, storage: c.providers.storage }, { bytes: new Uint8Array(body) }, input, actor);
      req.log.info({ actor, trackId: r.track.id, created: r.created, title: r.track.title, source: r.track.source, bytes: body.length }, 'music track imported');
      return reply.code(r.created ? 201 : 200).send({ track: trackView(r.track, null), created: r.created });
    } catch (err) {
      if (err instanceof TrackImportError) throw new DomainError(err.message, 422, 'INVALID_AUDIO');
      throw err;
    }
  });

  // The Emporium import runs in the API process, one at a time, its progress read back by polling.
  const emporium: EmporiumProgress = { running: false, total: 0, done: 0, imported: 0, skipped: 0, refused: 0, failed: [], current: null, stopped: null, startedAt: null, finishedAt: null, startedBy: null };

  app.get('/api/music/emporium/import', async () => emporium);

  /**
   * The Emporium's tracks for the upload's pick list (SOUND-2): each with the import's fields (title, artist, licence,
   * credit line, tags) to prefill, its file's name and estimated size, whether it is already in the library and (with
   * ?channel=ref) whether that channel's tone profile allows it.
   */
  app.get('/api/music/emporium/tracks', async (req) => {
    const q = TracksQuery.parse(req.query ?? {});
    const profile = q.channel ? (await getEffectiveGuide(c.db, q.channel)).content.musicTone : null;
    const keys = EMPORIUM_TRACKS.map((t) => `emporium:${t.key}`);
    const have = new Set((await c.db.musicTrack.findMany({ where: { sourceKey: { in: keys } }, select: { sourceKey: true } })).map((t) => t.sourceKey));
    return {
      page: EMPORIUM_PAGE,
      maxTrackBytes: MAX_TRACK_BYTES,
      tracks: EMPORIUM_TRACKS.map((t) => {
        const fields = emporiumImport(t);
        return {
          key: t.key,
          title: fields.title,
          album: EMPORIUM_ALBUM_NAMES[t.album],
          listed: t.listed,
          url: t.url,
          fileName: emporiumFileName(t),
          estimatedBytes: emporiumBytes(t),
          inLibrary: have.has(fields.sourceKey ?? ''),
          eligible: profile ? trackEligible({ enabled: true, claimStatus: 'NONE', tones: t.tones }, profile) : null,
          fields,
        };
      }),
    };
  });

  /** Download and import the Emporium's free WAVs (idempotent: tracks already imported are skipped). Refused on MOCK storage. */
  app.post('/api/music/emporium/import', async (req, reply) => {
    if (c.providers.storage.info.mock) throw new ConflictError('The music files need real storage: MOCK storage is in memory and would be emptied by a restart (set STORAGE_PROVIDER=s3)');
    if (emporium.running) throw new ConflictError(`The Emporium import is already running (${emporium.done} of ${emporium.total})`);
    const q = z.object({ only: z.string().max(2000).optional() }).parse(req.query ?? {});
    const only = (q.only ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const tracks = only.length ? EMPORIUM_TRACKS.filter((t) => only.includes(t.key)) : EMPORIUM_TRACKS;
    const actor = actorOf(req);
    Object.assign(emporium, { running: true, total: tracks.length, done: 0, imported: 0, skipped: 0, refused: 0, failed: [], current: null, stopped: null, startedAt: new Date().toISOString(), finishedAt: null, startedBy: actor });
    req.log.info({ actor, tracks: tracks.length }, 'emporium import started');
    void (async () => {
      let refusedInARow = 0;
      for (const t of tracks) {
        emporium.current = t.key;
        try {
          const r = await importTrack({ db: c.db, storage: c.providers.storage }, { url: t.url }, emporiumImport(t), `emporium:${actor}`);
          if (r.created) emporium.imported++;
          else emporium.skipped++;
          refusedInARow = 0;
        } catch (err) {
          const refused = err instanceof DownloadRefusedError;
          emporium.failed.push({ key: t.key, error: err instanceof Error ? err.message : String(err), refused });
          if (refused) emporium.refused++;
          refusedInARow = refused ? refusedInARow + 1 : 0;
        }
        emporium.done++;
        if (refusedInARow >= REFUSALS_BEFORE_STOP && emporium.done < emporium.total) {
          emporium.stopped = `the site refused the server's download ${refusedInARow} times in a row`;
          break;
        }
      }
      Object.assign(emporium, { running: false, current: null, finishedAt: new Date().toISOString() });
      c.logger.info({ imported: emporium.imported, skipped: emporium.skipped, refused: emporium.refused, failed: emporium.failed.length, stopped: emporium.stopped }, 'emporium import finished');
    })();
    return reply.code(202).send(emporium);
  });

  // ── Media ──────────────────────────────────────────────────────────────────

  /**
   * After the app's own header hook, which sets the dashboard's policy on every response: an SVG from this route
   * carries the locked-down policy instead (whichever branch below served it), and is never sniffed as anything else.
   */
  const lockDownSvg = async (_req: FastifyRequest, reply: FastifyReply) => {
    if (String(reply.getHeader('content-type') ?? '').toLowerCase().startsWith(SVG_TYPE)) reply.header('content-security-policy', SVG_CSP).header('x-content-type-options', 'nosniff');
  };

  /**
   * The type a caption file is served with, or null when the route refuses it: a SUBTITLE asset is served only as the
   * sidecar of a cut whose master the route serves (the VTT the cut names as its VTT, typed text/vtt, or the SRT it
   * names as its SRT, typed application/x-subrip, as assembly stores them). Any other subtitle stays a 404.
   */
  const captionType = async (asset: { id: string; kind: string; mimeType: string }): Promise<string | null> => {
    if (asset.kind !== 'SUBTITLE') return null;
    const type = asset.mimeType.split(';')[0]!.trim().toLowerCase();
    const column = CAPTION_COLUMN[type];
    if (!column) return null;
    const cut = await c.db.episodeCut.findFirst({ where: column === 'vttAssetId' ? { vttAssetId: asset.id } : { srtAssetId: asset.id }, select: { asset: true } });
    return cut?.asset && servedMediaType(cut.asset) !== null ? type : null;
  };

  /**
   * A render's MP4, a cast sprite or set, a library track, a registered brand file (a vector or a font), or a cut's
   * captions, streamed from storage with byte ranges (sendStored): a phone seeks a long master without the API ever
   * holding it. GET and HEAD (a HEAD reads no byte).
   */
  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/media/:id',
    onSend: lockDownSvg,
    handler: async (req, reply) => {
      const { id } = IdParams.parse(req.params);
      const asset = await c.db.mediaAsset.findUnique({ where: { id } });
      const type = asset ? (servedMediaType(asset) ?? (await captionType(asset))) : null;
      if (!asset || type === null) throw new NotFoundError('Media', id);
      return sendStored(req, reply, c.providers.storage, asset.storageKey, type, {
        mock: asset.isMock,
        missing: (err) => new ConflictError(`The file is not in storage (${err instanceof Error ? err.message : String(err)})${c.providers.storage.info.mock ? ': MOCK storage is in memory and was emptied by a restart' : ''}`),
      });
    },
  });
}
