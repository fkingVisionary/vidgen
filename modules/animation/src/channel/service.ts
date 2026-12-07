import { ChannelConfigError, adoptLatestGuide, pinProjectGuide, resolveChannelConfig, type PinOptions } from '@docengine/channel';
import {
  AddGuideRuleInput,
  AddReviewNoteInput,
  CAST_SET_PAINT_SIZE,
  CAST_SPRITE_SIZE,
  ChannelStyleGuideContent,
  CreateChannelInput,
  ERA_MIX_WORDS,
  ScriptStyleKeySchema,
  SetChannelEraInput,
  periodCostumeFor,
  rangeWords,
  SetChannelProfileInput,
  SetModernAnchorsInput,
  SetStyleAnchorsInput,
  channelRefusal,
  statusIndex,
  type ChannelGuideRef,
  type ChannelProfile,
  type ChannelStyleAnchors,
  type EraPolicy,
  type ScriptStyleKey,
  type GuideRule,
  type GuideRuleSource,
} from '@docengine/core';
import type { Channel, ChannelStyleGuide, Database, Prisma, ReviewNote, Tx } from '@docengine/database';
import { ConflictError, NotFoundError, assertChannelAllows, captureFact } from '@docengine/pipeline';
import type { ImageProvider } from '@docengine/providers';
import { CAST_IMPORT_SELECT, isImportedVectorMaster } from '../cast/import.ts';
import { GuideRuleConflictError, guideContent, withRule } from './guide.ts';

/**
 * Channels, their versioned style guides and review notes (R5). A guide
 * version is never edited: adding a rule makes the next version (made under
 * a lock on the channel, so two rules added at once get versions n+1 and
 * n+2, never the same number). A review note is stored as written, then a
 * person turns it into a rule of the channel's guide (status RULED, linked
 * to the rule and the version it was added in) or dismisses it. Every
 * version carries the channel profile, copied forward by each new version
 * (setChannelProfile makes a version with a new one). A project is pinned to
 * the version that was newest when it was put in the channel
 * (@docengine/channel resolves it for every stage).
 */

type Db = Database | Tx;
const isClient = (db: Db): db is Database => '$transaction' in db;
const inTx = <T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> => (isClient(db) ? db.$transaction(fn) : fn(db));
const json = (v: unknown) => v as Prisma.InputJsonValue;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A guide version as a production reads it: the channel's newest, or the version a project is pinned to. */
export interface EffectiveGuide {
  channelId: string;
  channelSlug: string;
  guideId: string;
  version: number;
  content: ChannelStyleGuideContent;
}

const effective = (channel: Pick<Channel, 'id' | 'slug'>, row: ChannelStyleGuide): EffectiveGuide => ({ channelId: channel.id, channelSlug: channel.slug, guideId: row.id, version: row.version, content: guideContent(row) });

async function lockChannel(tx: Tx, channelId: string): Promise<void> {
  await tx.$queryRaw<{ id: string }[]>`SELECT id FROM channels WHERE id = ${channelId}::uuid FOR UPDATE`;
}

/** A channel by id or slug. */
export async function findChannel(db: Db, ref: string): Promise<Channel> {
  const channel = UUID.test(ref) ? await db.channel.findUnique({ where: { id: ref } }) : await db.channel.findUnique({ where: { slug: ref } });
  if (!channel) throw new NotFoundError('Channel', ref);
  return channel;
}

const guideData = (channelId: string, version: number, content: ChannelStyleGuideContent, extra: { note: string | null; basedOnId: string | null; createdBy: string | null }) => ({
  channelId,
  version,
  visualStyle: json(content.visualStyle),
  captionStyle: json(content.captionStyle),
  musicTone: json(content.musicTone),
  pacing: json(content.pacing),
  rules: json(content.rules),
  scriptStyle: content.scriptStyle,
  profile: json(content.profile),
  ...extra,
});

/** The visual profile family a profile names (none: nothing to check): one the storyboard library has and has not archived. */
async function checkVisualFamily(db: Db, familyId: string | null): Promise<void> {
  if (!familyId) return;
  const found = await db.visualProfileFamily.findUnique({ where: { id: familyId }, select: { name: true, archivedAt: true } });
  if (!found) throw new NotFoundError('Visual profile', familyId);
  if (found.archivedAt) throw new ConflictError(`The visual profile "${found.name}" is archived`);
}

/** What only code may say of a new channel: no HTTP route passes it. */
export interface CreateChannelOptions {
  /** An internal channel (a tool's own, as the look bench's): never in the owner's lists, pickers or inbox. */
  internal?: boolean;
}

/**
 * A new channel with its first guide version; the visual profile family its profile names is one the storyboard
 * library has and has not archived. `opts` is the caller's code speaking, never a request body: the input's schema
 * has no `internal` key (an unknown key is dropped), so a person cannot make a channel internal.
 */
export async function createChannel(db: Db, input: CreateChannelInput, actor: string, opts: CreateChannelOptions = {}): Promise<EffectiveGuide> {
  const v = CreateChannelInput.parse(input);
  const taken = () => new ConflictError(`A channel "${v.slug}" already exists`);
  try {
    return await inTx(db, async (tx) => {
      if (await tx.channel.findUnique({ where: { slug: v.slug }, select: { id: true } })) throw taken();
      await checkVisualFamily(tx, v.guide.profile.visual.visualProfileFamilyId);
      const channel = await tx.channel.create({ data: { slug: v.slug, name: v.name, niche: v.niche, ...(opts.internal ? { internal: true } : {}) } });
      const row = await tx.channelStyleGuide.create({ data: guideData(channel.id, 1, v.guide, { note: 'first version', basedOnId: null, createdBy: actor }) });
      return effective(channel, row);
    });
  } catch (err) {
    // The same slug created at once: the check above saw neither, the unique index refuses the second.
    if (isUniqueViolation(err)) throw taken();
    throw err;
  }
}

const isUniqueViolation = (err: unknown): boolean => !!err && typeof err === 'object' && (err as { code?: unknown }).code === 'P2002';

/** The channel's effective guide (its newest version). */
export async function getEffectiveGuide(db: Db, channelRef: string): Promise<EffectiveGuide> {
  const channel = await findChannel(db, channelRef);
  const row = await db.channelStyleGuide.findFirst({ where: { channelId: channel.id }, orderBy: { version: 'desc' } });
  if (!row) throw new ConflictError(`Channel ${channel.slug} has no style guide`);
  return effective(channel, row);
}

/**
 * A project's channel guide: the version it is pinned to, else (a project put
 * in its channel before pinning) the channel's newest; null when the project
 * belongs to no channel. A guide that cannot be resolved is a ConflictError
 * naming why, never "no guide".
 */
export async function projectGuide(db: Db, projectId: string): Promise<EffectiveGuide | null> {
  let config;
  try {
    config = await resolveChannelConfig(db, projectId);
  } catch (err) {
    if (err instanceof ChannelConfigError) throw err.httpStatus === 404 ? new NotFoundError('Project', projectId) : new ConflictError(err.message);
    throw err;
  }
  if (!config.channel) return null;
  if (!config.guide) throw new ConflictError(`Channel ${config.channel.slug} has no style guide`);
  return { channelId: config.channel.id, channelSlug: config.channel.slug, guideId: config.guide.id, version: config.guide.version, content: config.guide.content };
}

/**
 * Whether a project's work has started under its channel: from RESEARCHING on
 * (a FAILED project counts where it failed). Research, the story stages and
 * everything after read the channel's pinned guide version.
 */
const started = (p: { status: Parameters<typeof statusIndex>[0]; failedFromStatus: Parameters<typeof statusIndex>[0] | null }): boolean => {
  const at = p.status === 'FAILED' ? p.failedFromStatus : p.status;
  return at !== null && at !== 'FAILED' && statusIndex(at) > statusIndex('IDEA');
};

/**
 * Puts a project in a channel (or takes it out, with null) and pins it to the
 * channel's newest guide version with that version's default format; returns
 * the version pinned. The same channel again keeps the pin (moving to a newer
 * version is adoptLatestGuide's job; a project put in the channel before
 * pinning is pinned now). Once the project's work has started (it left IDEA),
 * moving it to another channel or out of its channel is refused: its research,
 * story, script and pictures are made under that channel's guide. A project in
 * no channel may be put in one at any stage. `pin` is passed to pinProjectGuide
 * (with anthology episodes on, a single film is refused an anthology format).
 */
export async function setProjectChannel(db: Db, projectId: string, channelRef: string | null, pin: PinOptions = {}): Promise<ChannelGuideRef | null> {
  const channelId = channelRef === null ? null : (await findChannel(db, channelRef)).id;
  return inTx(db, async (tx) => {
    // The project's row lock: its status cannot move past the check below until the channel is set.
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
    if (!locked.length) throw new NotFoundError('Project', projectId);
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, status: true, failedFromStatus: true, channelId: true, channel: { select: { name: true } } } });
    try {
      if (project.channelId === channelId) return await pinProjectGuide(tx, projectId, pin);
      if (project.channel && started(project)) {
        const at = project.status === 'FAILED' ? `failed at ${project.failedFromStatus}` : `at ${project.status}`;
        throw new ConflictError(
          `Project ${project.slug} is ${at}, made under ${project.channel.name}'s guide, so it cannot ${channelId ? 'move to another channel' : 'leave its channel'}: rewind it to IDEA first (or start a new project for the other channel)`,
        );
      }
      // A channel that is paused or archived takes no new project (leaving one, with null, is always allowed).
      if (channelId) await assertChannelAllows(tx, channelId, 'PROJECT_JOIN', { lock: true });
      // The pin and the format belonged to the channel it leaves.
      await tx.project.update({ where: { id: projectId }, data: { channelId, channelGuideId: null, ...(project.channelId ? { format: null } : {}) } });
      return await pinProjectGuide(tx, projectId, pin);
    } catch (err) {
      if (err instanceof ChannelConfigError) throw err.httpStatus === 404 ? new NotFoundError('Project', projectId) : new ConflictError(err.message);
      throw err;
    }
  });
}

/**
 * Makes the next guide version from the newest one, under the channel's lock. Every new version of a guide is made
 * here (a rule, the script style, the profile, the anchors, a note turned into a rule, the seed's rules), so this is
 * where an archived channel refuses one: its guide is frozen until it is brought back. A paused channel takes them.
 */
async function nextVersion(tx: Tx, channelId: string, change: (content: ChannelStyleGuideContent) => { content: ChannelStyleGuideContent; note: string }, actor: string): Promise<EffectiveGuide> {
  await lockChannel(tx, channelId);
  const channel = await tx.channel.findUniqueOrThrow({ where: { id: channelId } });
  const refusal = channelRefusal(channel, 'GUIDE_VERSION');
  if (refusal) throw new ConflictError(refusal);
  const current = await tx.channelStyleGuide.findFirst({ where: { channelId }, orderBy: { version: 'desc' } });
  if (!current) throw new ConflictError(`Channel ${channel.slug} has no style guide`);
  const { content, note } = change(guideContent(current));
  const row = await tx.channelStyleGuide.create({ data: guideData(channelId, current.version + 1, content, { note, basedOnId: current.id, createdBy: actor }) });
  return effective(channel, row);
}

function ruleAdded(input: AddGuideRuleInput, source: GuideRuleSource, at: Date) {
  let made: GuideRule | null = null;
  const change = (content: ChannelStyleGuideContent) => {
    try {
      const r = withRule(content, { ...input, source }, at);
      made = r.rule;
      return { content: r.content, note: `rule ${r.rule.id} added (${source})` };
    } catch (err) {
      if (err instanceof GuideRuleConflictError) throw new ConflictError(err.message);
      throw err;
    }
  };
  return { change, rule: () => made! };
}

/** Adds a rule to a channel's guide: a new guide version. */
export async function addGuideRule(db: Db, channelRef: string, input: AddGuideRuleInput, actor: string, source: GuideRuleSource = 'manual'): Promise<{ guide: EffectiveGuide; rule: GuideRule }> {
  const v = AddGuideRuleInput.parse(input);
  const channel = await findChannel(db, channelRef);
  const added = ruleAdded(v, source, new Date());
  const guide = await inTx(db, (tx) => nextVersion(tx, channel.id, added.change, actor));
  return { guide, rule: added.rule() };
}

/**
 * Replaces a channel's guide content with `content` (a new version), keeping
 * the style anchors it has: a bench channel following the guide it was made
 * from when that guide changes. For bench channels only: it replaces the
 * whole guide (rules, profile, script style) and does not check that the
 * image model has a price, as setChannelProfile does. It is not exported
 * from the package, and nothing else may call it.
 */
export async function setGuideContent(db: Db, channelRef: string, content: ChannelStyleGuideContent, actor: string, note: string): Promise<EffectiveGuide> {
  const v = ChannelStyleGuideContent.parse(content);
  const channel = await findChannel(db, channelRef);
  await checkVisualFamily(db, v.profile.visual.visualProfileFamilyId);
  return inTx(db, (tx) => nextVersion(tx, channel.id, (current) => ({ content: ChannelStyleGuideContent.parse({ ...v, visualStyle: { ...v.visualStyle, anchors: current.visualStyle.anchors, modernAnchors: current.visualStyle.modernAnchors } }), note }), actor));
}

/**
 * Sets the channel's style anchors (Revision 2): approved reference images
 * (image media assets of this channel's library) every cast generation
 * passes along and the vision checks compare against. A new guide version;
 * an anchor omitted is kept, null clears it.
 */
/** The style anchors a guide names: PNG or JPEG image assets of this channel's library. */
async function checkStyleAnchors(db: Db, channel: Pick<Channel, 'id' | 'slug'>, anchors: { character?: string | null | undefined; set?: string | null | undefined }): Promise<void> {
  for (const id of [anchors.character, anchors.set]) {
    if (!id) continue;
    const asset = await db.mediaAsset.findUnique({ where: { id }, select: { kind: true, channelId: true, mimeType: true } });
    if (!asset) throw new NotFoundError('Media asset', id);
    if (asset.kind !== 'IMAGE' || !['image/png', 'image/jpeg'].includes(asset.mimeType)) throw new ConflictError(`Asset ${id} is not a PNG or JPEG image`);
    if (asset.channelId !== channel.id) throw new ConflictError(`Asset ${id} is not in the ${channel.slug} library`);
  }
}

export async function setStyleAnchors(db: Db, channelRef: string, input: SetStyleAnchorsInput, actor: string): Promise<EffectiveGuide> {
  const v = SetStyleAnchorsInput.parse(input);
  const channel = await findChannel(db, channelRef);
  await checkStyleAnchors(db, channel, v);
  return inTx(db, (tx) =>
    nextVersion(
      tx,
      channel.id,
      (content) => {
        const anchors: ChannelStyleAnchors = { character: v.character === undefined ? content.visualStyle.anchors.character : v.character, set: v.set === undefined ? content.visualStyle.anchors.set : v.set };
        return { content: ChannelStyleGuideContent.parse({ ...content, visualStyle: { ...content.visualStyle, anchors } }), note: `style anchors set (character ${anchors.character ?? 'none'}, set ${anchors.set ?? 'none'})` };
      },
      actor,
    ),
  );
}

export interface ModernAnchorsSet {
  guide: EffectiveGuide;
  /** The projects and episodes in progress moved from the version before to this one. */
  projects: number;
  episodes: number;
}

/**
 * The channel's modern anchors (MODERN-1, SW-043): the modern figure and place the owner picked, as a new guide
 * version that differs from the newest only in them. What is being made with the version before (projects not yet
 * approved, episodes not yet approved, and so every member of such an episode) moves to it, so a modern story drawn
 * from now on uses them and the cast items an earlier render rejected are drawn again; nothing else in their guide
 * changes. Each project's move is a project event naming the actor.
 */
export async function setModernAnchors(db: Database, channelRef: string, input: SetModernAnchorsInput, actor: string): Promise<ModernAnchorsSet> {
  const v = SetModernAnchorsInput.parse(input);
  const channel = await findChannel(db, channelRef);
  await checkStyleAnchors(db, channel, v);
  const guide = await inTx(db, (tx) =>
    nextVersion(tx, channel.id, (content) => ({ content: ChannelStyleGuideContent.parse({ ...content, visualStyle: { ...content.visualStyle, modernAnchors: { character: v.character, set: v.set } } }), note: `modern anchors set (figure ${v.character}, place ${v.set}): the stories of the last decades are drawn with them (MODERN-1)` }), actor),
  );
  const row = await db.channelStyleGuide.findUniqueOrThrow({ where: { id: guide.guideId }, select: { basedOnId: true } });
  if (!row.basedOnId) return { guide, projects: 0, episodes: 0 };
  const episodes = await db.episode.updateMany({ where: { channelId: channel.id, channelGuideId: row.basedOnId, status: { notIn: ['APPROVED', 'PUBLISHED', 'REJECTED', 'CANCELLED', 'DENIED'] } }, data: { channelGuideId: guide.guideId } });
  const projects = await db.project.findMany({ where: { channelId: channel.id, channelGuideId: row.basedOnId, status: { notIn: ['APPROVED', 'PUBLISHED'] }, archivedAt: null }, select: { id: true } });
  let moved = 0;
  for (const p of projects) if ((await adoptLatestGuide(db, p.id, actor)).changed) moved++;
  return { guide, projects: moved, episodes: episodes.count };
}

/**
 * The channel's next guide version from a change to its newest one, decided
 * under the channel's lock (null: nothing to change, and no version is
 * made). For a seed's own one-time change to a channel it seeded (Say What?'s
 * look, SW-021): the new content is parsed, and the visual profile family and
 * the style anchors it names are checked as their own setters check them. The
 * earlier versions are never touched. Not exported from the package.
 */
export async function reviseGuide(db: Db, channelRef: string, change: (content: ChannelStyleGuideContent, version: number) => { content: ChannelStyleGuideContent; note: string } | null, actor: string): Promise<EffectiveGuide | null> {
  const channel = await findChannel(db, channelRef);
  return inTx(db, async (tx) => {
    await lockChannel(tx, channel.id);
    const current = await tx.channelStyleGuide.findFirst({ where: { channelId: channel.id }, orderBy: { version: 'desc' } });
    if (!current) throw new ConflictError(`Channel ${channel.slug} has no style guide`);
    const next = change(guideContent(current), current.version);
    if (!next) return null;
    const content = ChannelStyleGuideContent.parse(next.content);
    await checkVisualFamily(tx, content.profile.visual.visualProfileFamilyId);
    await checkStyleAnchors(tx, channel, content.visualStyle.anchors);
    await checkStyleAnchors(tx, channel, content.visualStyle.modernAnchors);
    const row = await tx.channelStyleGuide.create({ data: guideData(channel.id, current.version + 1, content, { note: next.note, basedOnId: current.id, createdBy: actor }) });
    return effective(channel, row);
  });
}

/** Sets how the channel's videos are written (a new guide version; nothing when it is already that style). Videos already scripted keep their script. */
export async function setScriptStyle(db: Db, channelRef: string, style: ScriptStyleKey, actor: string): Promise<EffectiveGuide> {
  const key = ScriptStyleKeySchema.parse(style);
  const channel = await findChannel(db, channelRef);
  const current = await getEffectiveGuide(db, channel.id);
  if (current.content.scriptStyle === key) return current;
  return inTx(db, (tx) => nextVersion(tx, channel.id, (content) => ({ content: ChannelStyleGuideContent.parse({ ...content, scriptStyle: key }), note: `script style set to ${key}` }), actor));
}

/**
 * The channel's story eras (ERA-1, SW-036: a general per-channel setting): its era policy, as a new guide version
 * (null: no setting, and every prompt and check is as it was). The figures' costume follows it: a period costume for
 * history only, the costume of the story's own time and place for any or modern (visual.periodCostume); taking the
 * setting off leaves the costume as it is. Nothing when it is already so. Videos keep the version they are pinned to.
 */
export async function setChannelEra(db: Db, channelRef: string, era: EraPolicy | null, actor: string): Promise<EffectiveGuide> {
  const { era: next } = SetChannelEraInput.parse({ era });
  const channel = await findChannel(db, channelRef);
  const current = await getEffectiveGuide(db, channel.id);
  const profile = current.content.profile;
  const same = JSON.stringify(profile.editorial.commissioning.era ?? null) === JSON.stringify(next) && (next === null || profile.visual.periodCostume === periodCostumeFor(next.mix));
  if (same) return current;
  return inTx(db, (tx) =>
    nextVersion(
      tx,
      channel.id,
      (content) => {
        const { era: _was, ...commissioning } = content.profile.editorial.commissioning;
        const editorial = { ...content.profile.editorial, commissioning: next ? { ...commissioning, era: next } : commissioning };
        const visual = next ? { ...content.profile.visual, periodCostume: periodCostumeFor(next.mix) } : content.profile.visual;
        const years = next?.years ? `, ${rangeWords(next.years)}` : '';
        const note = next ? `story eras: ${ERA_MIX_WORDS[next.mix].toLowerCase()}${years} (the modern band the last ${next.recentYears} years)` : 'story eras: no setting';
        return { content: ChannelStyleGuideContent.parse({ ...content, profile: { ...content.profile, editorial, visual } }), note };
      },
      actor,
    ),
  );
}

/** The media types a brand asset of a role may be: a font file for "font", else a picture or a video. */
const FONT_MIME = ['font/ttf', 'font/otf', 'font/woff', 'font/woff2', 'font/sfnt', 'application/font-sfnt', 'application/x-font-ttf', 'application/x-font-otf', 'application/vnd.ms-opentype'];
const PICTURE_MIME = ['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp', 'video/mp4', 'video/webm'];

export interface ProfileSet {
  guide: EffectiveGuide;
  /** False: the profile was already the channel's (no new version). */
  changed: boolean;
  /** References the channel does not have yet (a presenter not yet in the cast library): allowed, to be made. */
  pending: string[];
}

/** What a profile names that does not hold: each refusal (as the error setChannelProfile throws), and what is pending. */
export interface ProfileReferenceProblems {
  refused: (NotFoundError | ConflictError)[];
  pending: string[];
}

/**
 * Every reference a profile makes, checked against the channel (setChannelProfile's checks, also the Say What? seed's):
 * each brand asset a stored media asset of the channel's library, of a type its role allows; the visual profile family
 * one the storyboard library has and has not archived; the presenter the cast library's item imported from its vector
 * master. A reference that is wrong is refused; one the channel does not have yet (no imported presenter: none, or only
 * a painted row under its key, which never counts, KI-57) is pending. An imported presenter a person rejected or
 * retired is refused. All of them, not only the first.
 */
export async function profileReferenceProblems(db: Db, channel: Pick<Channel, 'id' | 'slug'>, profile: ChannelProfile): Promise<ProfileReferenceProblems> {
  const refused: (NotFoundError | ConflictError)[] = [];
  const pending: string[] = [];
  for (const a of profile.brand.assets) {
    if (!a.assetId) continue;
    const asset = await db.mediaAsset.findUnique({ where: { id: a.assetId }, select: { channelId: true, mimeType: true } });
    if (!asset) refused.push(new NotFoundError('Media asset', a.assetId));
    else if (asset.channelId !== channel.id) refused.push(new ConflictError(`Brand asset ${a.key}: asset ${a.assetId} is not in the ${channel.slug} library`));
    else {
      const allowed = a.role === 'font' ? FONT_MIME : PICTURE_MIME;
      if (!allowed.includes(asset.mimeType)) refused.push(new ConflictError(`Brand asset ${a.key}: a ${a.role} cannot be ${asset.mimeType} (${allowed.join(', ')})`));
    }
  }
  try {
    await checkVisualFamily(db, profile.visual.visualProfileFamilyId);
  } catch (err) {
    if (err instanceof NotFoundError || err instanceof ConflictError) refused.push(err);
    else throw err;
  }
  const presenter = profile.identity.presenter;
  if (presenter) {
    const cast = await db.castCharacter.findUnique({ where: { channelId_key: { channelId: channel.id, key: presenter.castKey } }, select: { status: true, ...CAST_IMPORT_SELECT } });
    if (!cast) pending.push(`the presenter ${presenter.name} (${presenter.castKey}) is not in the ${channel.slug} cast library yet`);
    else if (!isImportedVectorMaster(cast, channel.id)) pending.push(`the presenter ${presenter.name} (${presenter.castKey}) is not in the ${channel.slug} cast library yet: the row under its key was painted, and only the item imported from its vector master counts`);
    else if (cast.status === 'REJECTED' || cast.status === 'RETIRED') refused.push(new ConflictError(`The presenter ${presenter.castKey} was ${cast.status === 'REJECTED' ? 'rejected' : 'retired'} in the ${channel.slug} cast library`));
  }
  return { refused, pending };
}

/** The profile's references as setChannelProfile needs them: the first that does not hold is thrown; what is pending is returned. */
export async function checkProfileReferences(db: Db, channel: Pick<Channel, 'id' | 'slug'>, profile: ChannelProfile): Promise<string[]> {
  const { refused, pending } = await profileReferenceProblems(db, channel, profile);
  if (refused[0]) throw refused[0];
  return pending;
}

/**
 * Sets the channel's profile: a new guide version with the whole profile
 * (its creative fields stated: NewChannelProfile), made under the channel's
 * lock; nothing when it is already the profile. What it names must be the
 * channel's own: each brand asset a stored media asset of this channel's
 * library, of a type its role allows; the visual profile family one the
 * storyboard library has and has not archived; the presenter the channel's
 * cast library item imported from its vector master (none yet, or only a
 * painted row under its key, is reported as pending; one a person rejected
 * or retired is refused); the image model one the image provider has a
 * price for, when the provider is given and real (a picture without a price
 * could not be kept under a render's ceiling; the render's estimate checks
 * it again, against the provider of the day). Projects keep the version they
 * are pinned to.
 */
export async function setChannelProfile(db: Db, channelRef: string, input: SetChannelProfileInput, actor: string, opts: { image?: Pick<ImageProvider, 'info' | 'estimateCostUsd'> } = {}): Promise<ProfileSet> {
  const { profile } = SetChannelProfileInput.parse(input);
  const channel = await findChannel(db, channelRef);
  const pending: string[] = [];
  const model = profile.production.imageModel;
  const image = opts.image;
  if (model && image && !image.info.mock && [CAST_SPRITE_SIZE, CAST_SET_PAINT_SIZE].some((size) => image.estimateCostUsd({ ...size, model }).usd === null)) {
    const priced = [...new Set(image.info.rates.filter((r) => r.unit === 'IMAGES' && r.model).map((r) => r.model!))];
    throw new ConflictError(`The image model "${model}" has no price with the ${image.info.name} image provider${priced.length ? ` (priced: ${priced.join(', ')})` : ''}: the channel's renders could not keep their ceiling. Name a priced model, or none (the provider's default)`);
  }
  pending.push(...(await checkProfileReferences(db, channel, profile)));
  const current = await getEffectiveGuide(db, channel.id);
  if (JSON.stringify(current.content.profile) === JSON.stringify(profile)) return { guide: current, changed: false, pending };
  const guide = await inTx(db, (tx) => nextVersion(tx, channel.id, (content) => ({ content: ChannelStyleGuideContent.parse({ ...content, profile }), note: 'profile set' }), actor));
  return { guide, changed: true, pending };
}

/** Adds rules the guide lacks (by id) in one new version; nothing when it has them all. */
export async function ensureGuideRules(db: Db, channelRef: string, rules: readonly Omit<GuideRule, 'createdAt'>[], actor: string): Promise<EffectiveGuide | null> {
  const channel = await findChannel(db, channelRef);
  const current = await getEffectiveGuide(db, channel.id);
  const missing = rules.filter((r) => !current.content.rules.some((x) => x.id === r.id));
  if (!missing.length) return null;
  const at = new Date().toISOString();
  return inTx(db, (tx) =>
    nextVersion(
      tx,
      channel.id,
      (content) => {
        const add = missing.filter((r) => !content.rules.some((x) => x.id === r.id)).map((r) => ({ ...r, createdAt: at }));
        return { content: ChannelStyleGuideContent.parse({ ...content, rules: [...content.rules, ...add] }), note: `rules ${add.map((r) => r.id).join(', ')} added (${actor})` };
      },
      actor,
    ),
  );
}

/** Stores a person's review note on a render (or anything else) of the channel. */
export async function addReviewNote(db: Db, channelRef: string, input: AddReviewNoteInput, author: string, opts: { capture?: boolean } = {}): Promise<ReviewNote> {
  const v = AddReviewNoteInput.parse(input);
  const channel = await findChannel(db, channelRef);
  const note = await db.reviewNote.create({ data: { channelId: channel.id, projectId: v.projectId, targetKind: v.target.kind, targetRef: v.target.ref, text: v.text, author } });
  // The learning loop's record (docs/design/LEARNING_LOOP.md §3.2), unless the caller records it with the owner's chips (the sample's note).
  if (opts.capture !== false) await captureFact(db, { note: note.id }, { live: true });
  return note;
}

/**
 * Turns an open review note into a rule of its channel's guide (a new
 * version): the rule's text is the note's unless the person rewrote it as a
 * general rule. The note becomes RULED, linked to the rule and version.
 */
export async function convertNoteToRule(db: Db, noteId: string, rule: { area: AddGuideRuleInput['area']; text?: string; id?: string }, actor: string): Promise<{ note: ReviewNote; guide: EffectiveGuide; rule: GuideRule }> {
  return inTx(db, async (tx) => {
    const found = await tx.reviewNote.findUnique({ where: { id: noteId } });
    if (!found) throw new NotFoundError('Review note', noteId);
    await lockChannel(tx, found.channelId);
    const note = await tx.reviewNote.findUniqueOrThrow({ where: { id: noteId } });
    if (note.status !== 'OPEN') throw new ConflictError(`Review note ${noteId} is ${note.status.toLowerCase()}, not open`);
    const input = AddGuideRuleInput.parse({ area: rule.area, text: rule.text ?? note.text, ...(rule.id ? { id: rule.id } : {}) });
    const added = ruleAdded(input, 'review-note', new Date());
    const guide = await nextVersion(tx, note.channelId, added.change, actor);
    const made = added.rule();
    const updated = await tx.reviewNote.update({ where: { id: noteId }, data: { status: 'RULED', ruleId: made.id, guideId: guide.guideId, resolvedBy: actor, resolvedAt: new Date() } });
    await captureFact(tx, { note: noteId }, { live: true });
    return { note: updated, guide, rule: made };
  });
}

/** Closes an open review note without a rule. */
export async function dismissReviewNote(db: Db, noteId: string, actor: string): Promise<ReviewNote> {
  const r = await db.reviewNote.updateMany({ where: { id: noteId, status: 'OPEN' }, data: { status: 'DISMISSED', resolvedBy: actor, resolvedAt: new Date() } });
  if (r.count === 0) {
    const note = await db.reviewNote.findUnique({ where: { id: noteId } });
    if (!note) throw new NotFoundError('Review note', noteId);
    throw new ConflictError(`Review note ${noteId} is ${note.status.toLowerCase()}, not open`);
  }
  await captureFact(db, { note: noteId }, { live: true });
  return db.reviewNote.findUniqueOrThrow({ where: { id: noteId } });
}

/** A channel's review notes, newest first (open ones only by default). */
export function listReviewNotes(db: Db, channelId: string, opts: { all?: boolean } = {}): Promise<ReviewNote[]> {
  return db.reviewNote.findMany({ where: { channelId, ...(opts.all ? {} : { status: 'OPEN' as const }) }, orderBy: { createdAt: 'desc' } });
}
